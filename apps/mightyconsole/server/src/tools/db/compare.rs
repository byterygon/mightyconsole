//! `db.compare` (DOC-19 §2, DOC-33 §4, TSK-66): what differs between two schemas, each read live
//! or taken from a snapshot. The answer has no words of its own: the two models and which tables,
//! columns, constraints and indexes differ, matched by name; the screen writes the rest.
//!
//! The call names a live connection (`connId`), which the authorizer checks as any other. That
//! says nothing about the two sides, so each is checked here: a live side must be this login
//! session's and one the caller may read now, a snapshot must be the caller's own and of a
//! connection they may read now ([`super::snapshots`]).

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use ambidex::Ctx;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::introspect::{DbSchemaModel, DbTableModel, DbTableRef, model, too_large};
use super::{DbConnection, READ, TOOL, snapshots};
use crate::core::{Hub, ToolError};

/// A comparison's answer, at most: the frame limit (16 MiB) and room for the envelope.
const MAX_OUTPUT_BYTES: usize = 15 * 1024 * 1024;

/// One side of a comparison.
#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum DbCompareSource {
    /// A schema as it is now, on a live connection.
    Live { conn_id: String, schema: String },
    /// One of my snapshots.
    Snapshot { id: String },
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbCompareInput {
    /// A live connection of this session.
    pub conn_id: String,
    pub from: DbCompareSource,
    pub to: DbCompareSource,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbChange {
    /// Only in `to`.
    Added,
    /// Only in `from`.
    Removed,
    Changed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbObjectKind {
    /// Changed: another kind, other tables it is a partition of or inherits from, another
    /// partition key or bound.
    Table,
    Column,
    Constraint,
    Index,
}

/// One thing that differs. An added or removed table is one difference, not one per column.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbDifference {
    pub change: DbChange,
    pub kind: DbObjectKind,
    pub table: String,
    /// The table's own name when `kind` is `table`.
    pub name: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbComparison {
    pub from: DbSchemaModel,
    pub to: DbSchemaModel,
    /// By table; in a table: the table, its columns, constraints and indexes, each by name.
    pub differences: Vec<DbDifference>,
}

/// What of a table's own differs, without its schema's name: a partition of a table of its own
/// schema reads the same in another schema. The order it inherits in does not count.
fn table_of<'a>(model: &'a DbSchemaModel, t: &'a DbTableModel) -> impl PartialEq + use<'a> {
    let other = |t: &'a DbTableRef| {
        let schema = (t.schema != model.schema).then_some(t.schema.as_str());
        (schema, t.name.as_str())
    };
    (
        t.kind.as_str(),
        t.partition_of.as_ref().map(other),
        &t.partition_bound,
        &t.partition_key,
        t.inherits.iter().map(other).collect::<BTreeSet<_>>(),
    )
}

/// Things of both sides by name, with what each side has under it.
fn paired<'a, V>(
    from: impl Iterator<Item = (&'a str, V)>,
    to: impl Iterator<Item = (&'a str, V)>,
) -> BTreeMap<&'a str, (Option<V>, Option<V>)> {
    let mut out: BTreeMap<&str, (Option<V>, Option<V>)> = BTreeMap::new();
    for (name, v) in from {
        out.entry(name).or_insert((None, None)).0 = Some(v);
    }
    for (name, v) in to {
        out.entry(name).or_insert((None, None)).1 = Some(v);
    }
    out
}

/// The change of each thing that is on one side only, or whose value differs.
fn changes<'a, V: PartialEq>(
    from: impl Iterator<Item = (&'a str, V)>,
    to: impl Iterator<Item = (&'a str, V)>,
) -> impl Iterator<Item = (DbChange, &'a str)> {
    paired(from, to)
        .into_iter()
        .filter_map(|(name, side)| match side {
            (None, _) => Some((DbChange::Added, name)),
            (_, None) => Some((DbChange::Removed, name)),
            (a, b) if a != b => Some((DbChange::Changed, name)),
            _ => None,
        })
}

/// The differences from `from` to `to`. The order of a table's columns does not count.
pub fn differences(from: &DbSchemaModel, to: &DbSchemaModel) -> Vec<DbDifference> {
    fn tables(m: &DbSchemaModel) -> impl Iterator<Item = (&str, &DbTableModel)> {
        m.tables.iter().map(|t| (t.name.as_str(), t))
    }
    fn columns(t: &DbTableModel) -> impl Iterator<Item = (&str, impl PartialEq)> {
        let columns = t.columns.iter();
        columns.map(|c| (c.name.as_str(), (&c.type_name, c.nullable, &c.clause)))
    }
    // A definition holds the columns and the other side, bare when it is in the same schema.
    fn constraints(t: &DbTableModel) -> impl Iterator<Item = (&str, impl PartialEq)> {
        let constraints = t.constraints.iter();
        constraints.map(|c| (c.name.as_str(), (c.kind, &c.definition)))
    }
    fn indexes(t: &DbTableModel) -> impl Iterator<Item = (&str, impl PartialEq)> {
        let indexes = t.indexes.iter();
        indexes.map(|i| (i.name.as_str(), (i.unique, &i.definition)))
    }
    let mut out = Vec::new();
    for (table, side) in paired(tables(from), tables(to)) {
        let mut add = |change, kind, name: &str| {
            out.push(DbDifference {
                change,
                kind,
                table: table.to_owned(),
                name: name.to_owned(),
            });
        };
        let (a, b) = match side {
            (Some(a), Some(b)) => (a, b),
            (None, _) => {
                add(DbChange::Added, DbObjectKind::Table, table);
                continue;
            }
            (_, None) => {
                add(DbChange::Removed, DbObjectKind::Table, table);
                continue;
            }
        };
        if table_of(from, a) != table_of(to, b) {
            add(DbChange::Changed, DbObjectKind::Table, table);
        }
        for (change, name) in changes(columns(a), columns(b)) {
            add(change, DbObjectKind::Column, name);
        }
        for (change, name) in changes(constraints(a), constraints(b)) {
            add(change, DbObjectKind::Constraint, name);
        }
        for (change, name) in changes(indexes(a), indexes(b)) {
            add(change, DbObjectKind::Index, name);
        }
    }
    out
}

/// A side's model, after its own check.
async fn side(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    source: DbCompareSource,
) -> Result<DbSchemaModel, ToolError> {
    match source {
        DbCompareSource::Live { conn_id, schema } => {
            let session = &ctx.session().id;
            let handle = hub.get::<DbConnection>(session, TOOL, &conn_id)?;
            let gone = || ToolError::not_found(TOOL, "connection", "no such connection");
            let (_, target) = hub.handle_target(session, &conn_id).ok_or_else(gone)?;
            if !hub.permits(ctx, TOOL, READ, &target).await? {
                return Err(gone());
            }
            model(&handle.value, &schema).await
        }
        DbCompareSource::Snapshot { id } => snapshots::model(hub, ctx, &id).await,
    }
}

/// `db.compare`.
pub async fn compare(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    input: DbCompareInput,
) -> Result<DbComparison, ToolError> {
    // The connection of the call is live, as for every other procedure of the tool.
    hub.get::<DbConnection>(&ctx.session().id, TOOL, &input.conn_id)?;
    let from = side(hub, ctx, input.from).await?;
    let to = side(hub, ctx, input.to).await?;
    let differences = differences(&from, &to);
    let out = DbComparison {
        from,
        to,
        differences,
    };
    fits(&out)?;
    Ok(out)
}

/// Refuses an answer that would not fit a frame.
fn fits(out: &DbComparison) -> Result<(), ToolError> {
    let size = serde_json::to_vec(out).map_or(usize::MAX, |v| v.len());
    if size > MAX_OUTPUT_BYTES {
        return Err(too_large("compare smaller schemas"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::introspect::*;
    use super::*;

    fn column(name: &str, type_name: &str) -> DbColumnModel {
        DbColumnModel {
            name: name.into(),
            type_name: type_name.into(),
            nullable: true,
            clause: None,
        }
    }

    fn table(name: &str) -> DbTableModel {
        DbTableModel {
            name: name.into(),
            kind: "table".into(),
            partition_of: None,
            partition_bound: None,
            partition_key: None,
            inherits: vec![],
            columns: vec![column("id", "integer"), column("at", "date")],
            constraints: vec![DbConstraintModel {
                name: "pk".into(),
                kind: DbConstraintKind::PrimaryKey,
                columns: vec!["id".into()],
                definition: "PRIMARY KEY (id)".into(),
                references: None,
            }],
            indexes: vec![DbIndexModel {
                name: "ix".into(),
                unique: false,
                definition: "btree (at)".into(),
            }],
        }
    }

    fn schema(name: &str, tables: Vec<DbTableModel>) -> DbSchemaModel {
        DbSchemaModel {
            schema: name.into(),
            tables,
        }
    }

    fn found(from: &DbSchemaModel, to: &DbSchemaModel) -> Vec<String> {
        differences(from, to)
            .iter()
            .map(|d| format!("{:?} {:?} {}.{}", d.change, d.kind, d.table, d.name))
            .collect()
    }

    #[test]
    fn the_same_tables_in_another_schema_do_not_differ() {
        let part = |schema: &str| DbTableModel {
            partition_of: Some(DbTableRef {
                schema: schema.into(),
                name: "t".into(),
            }),
            ..table("t1")
        };
        let mut moved = part("b");
        // Another order of the columns is no difference.
        moved.columns.reverse();
        let a = schema("a", vec![table("t"), part("a")]);
        assert_eq!(found(&a, &schema("b", vec![table("t"), moved])), [""; 0]);
        // A partition of a table of a third schema is.
        assert_eq!(
            found(&a, &schema("b", vec![table("t"), part("c")])),
            ["Changed Table t1.t1"]
        );
    }

    #[test]
    fn a_table_s_partitioning_and_parents_count() {
        let parent = |schema: &str, name: &str| DbTableRef {
            schema: schema.into(),
            name: name.into(),
        };
        let own = |change: fn(&mut DbTableModel)| {
            let mut t = table("t");
            t.inherits = vec![parent("a", "p"), parent("z", "q")];
            change(&mut t);
            schema("a", vec![t])
        };
        let from = own(|_| {});
        for change in [
            (|t| t.partition_bound = Some("DEFAULT".into())) as fn(&mut DbTableModel),
            |t| t.partition_key = Some("RANGE (at)".into()),
            |t| t.inherits.truncate(1),
            |t| t.inherits[1].schema = "y".into(),
        ] {
            assert_eq!(found(&from, &own(change)), ["Changed Table t.t"]);
        }
        assert_eq!(found(&from, &own(|t| t.inherits.reverse())), [""; 0]);
        // The parent of its own schema is the same one in another schema.
        let mut moved = own(|t| t.inherits[0].schema = "b".into());
        moved.schema = "b".into();
        assert_eq!(found(&from, &moved), [""; 0]);
    }

    #[test]
    fn each_difference_is_found_once_with_its_direction() {
        let mut changed = table("t");
        changed.kind = "partitioned table".into();
        changed.columns[0].nullable = false;
        changed.columns[1] = column("At", "date");
        changed.constraints[0].definition = "PRIMARY KEY (at)".into();
        changed.indexes[0].unique = true;
        let from = schema("a", vec![table("gone"), table("t")]);
        let to = schema("a", vec![table("new"), changed]);
        assert_eq!(
            found(&from, &to),
            [
                "Removed Table gone.gone",
                "Added Table new.new",
                "Changed Table t.t",
                "Added Column t.At",
                "Removed Column t.at",
                "Changed Column t.id",
                "Changed Constraint t.pk",
                "Changed Index t.ix",
            ]
        );
        let back: Vec<_> = found(&to, &from);
        assert!(
            back.contains(&"Added Table gone.gone".to_owned()),
            "{back:?}"
        );
        assert!(back.contains(&"Added Column t.at".to_owned()), "{back:?}");
        assert_eq!(back.len(), 8);
    }

    #[test]
    fn an_answer_that_would_not_fit_a_frame_is_refused() {
        let out = |bytes: usize| {
            let mut t = table("t");
            t.constraints[0].definition = "x".repeat(bytes);
            DbComparison {
                from: schema("a", vec![t]),
                to: schema("a", vec![]),
                differences: vec![],
            }
        };
        assert!(fits(&out(MAX_OUTPUT_BYTES - 1024)).is_ok());
        let e = fits(&out(MAX_OUTPUT_BYTES)).unwrap_err();
        assert_eq!(e.remote.unwrap().code, "54000");
    }

    #[test]
    fn a_default_and_a_type_count() {
        let mut to = table("t");
        to.columns[0].clause = Some("DEFAULT 1".into());
        to.columns[1].type_name = "text".into();
        assert_eq!(
            found(&schema("a", vec![table("t")]), &schema("a", vec![to])),
            ["Changed Column t.at", "Changed Column t.id"]
        );
    }
}
