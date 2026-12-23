//! Schema, table and column introspection from `pg_catalog`.
//!
//! Names are always bound as parameters, never spliced into SQL. Operators, functions and types are
//! named with `pg_catalog`: a database's owner may put a schema with others before it in the
//! `search_path`, and this runs with the login's rights. With `schema = None`, tables
//! and columns resolve like an unqualified name: through the session's `search_path`
//! (`pg_table_is_visible`). The table listing then leaves out `pg_catalog` and
//! `information_schema`, which are always on the path.

use std::sync::Arc;
use std::time::Duration;

use bytes::BytesMut;
use db_driver::{ColumnInfo, DbError, QueryError, TableInfo};
use fallible_iterator::FallibleIterator;
use postgres_protocol::message::backend::Message;
use postgres_protocol::message::frontend;

use crate::conn::{PROGRAM_LIMIT_EXCEEDED, Shared, busy};
use crate::error::{Diagnostic, invalid_query};
use crate::stream::bind_text;

/// Bound on one introspection call; the contract gives these calls no deadline of their own.
const INTROSPECTION_TIMEOUT: Duration = Duration::from_secs(30);

/// Bound on what one introspection call keeps in memory: the rows are the server's, and collected
/// before they are returned.
const MAX_KEPT_BYTES: usize = 256 << 20;

/// Relation kinds listed as tables, and their names in [`TableInfo::kind`].
const RELKINDS: &str =
    r#"OPERATOR(pg_catalog.=) ANY (ARRAY['r', 'p', 'v', 'm', 'f']::pg_catalog."char"[])"#;

fn kind_name(relkind: &str) -> &'static str {
    match relkind {
        "r" => "table",
        "p" => "partitioned table",
        "v" => "view",
        "m" => "materialized view",
        "f" => "foreign table",
        _ => "other",
    }
}

pub(crate) async fn schemas(shared: &Arc<Shared>) -> Result<Vec<String>, DbError> {
    let rows = query(
        shared,
        "SELECT nspname FROM pg_catalog.pg_namespace \
         WHERE nspname OPERATOR(pg_catalog.!~) '^pg_(toast|temp_|toast_temp_)' ORDER BY nspname",
        &[],
    )
    .await?;
    rows.into_iter().map(|mut r| text(&mut r, 0)).collect()
}

pub(crate) async fn tables(
    shared: &Arc<Shared>,
    schema: Option<&str>,
) -> Result<Vec<TableInfo>, DbError> {
    let base = format!(
        "SELECT n.nspname, c.relname, c.relkind::pg_catalog.text \
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace \
         WHERE c.relkind {RELKINDS} AND "
    );
    let rows = match schema {
        Some(schema) => {
            let sql = base + "n.nspname OPERATOR(pg_catalog.=) $1 ORDER BY c.relname";
            query(shared, &sql, &[schema]).await?
        }
        None => {
            let sql = base
                + "pg_catalog.pg_table_is_visible(c.oid) \
                   AND n.nspname OPERATOR(pg_catalog.<>) ALL (ARRAY['pg_catalog', 'information_schema']::pg_catalog.name[]) \
                   ORDER BY n.nspname, c.relname";
            query(shared, &sql, &[]).await?
        }
    };
    rows.into_iter()
        .map(|mut r| {
            Ok(TableInfo {
                schema: Some(text(&mut r, 0)?),
                name: text(&mut r, 1)?,
                kind: kind_name(&text(&mut r, 2)?).to_owned(),
            })
        })
        .collect()
}

/// Columns in table order. A missing table is an error (`42P01`), not an empty list, because a
/// table can have no columns.
pub(crate) async fn columns(
    shared: &Arc<Shared>,
    schema: Option<&str>,
    table: &str,
) -> Result<Vec<ColumnInfo>, DbError> {
    let base = format!(
        "SELECT a.attname, pg_catalog.format_type(a.atttypid, a.atttypmod), \
                (NOT a.attnotnull)::pg_catalog.text \
         FROM pg_catalog.pg_class c \
         JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) c.relnamespace \
         LEFT JOIN pg_catalog.pg_attribute a \
                ON a.attrelid OPERATOR(pg_catalog.=) c.oid AND a.attnum OPERATOR(pg_catalog.>) 0 AND NOT a.attisdropped \
         WHERE c.relkind {RELKINDS} AND c.relname OPERATOR(pg_catalog.=) $1 AND "
    );
    let rows = match schema {
        Some(schema) => {
            let sql = base + "n.nspname OPERATOR(pg_catalog.=) $2 ORDER BY a.attnum";
            query(shared, &sql, &[table, schema]).await?
        }
        None => {
            let sql = base + "pg_catalog.pg_table_is_visible(c.oid) ORDER BY a.attnum";
            query(shared, &sql, &[table]).await?
        }
    };
    if rows.is_empty() {
        return Err(invalid_query("relation does not exist", "42P01"));
    }
    rows.into_iter()
        // The LEFT JOIN yields one all-null row for a table without columns.
        .filter(|r| r.first().is_some_and(Option::is_some))
        .map(|mut r| {
            Ok(ColumnInfo {
                name: text(&mut r, 0)?,
                type_name: text(&mut r, 1)?,
                nullable: text(&mut r, 2)? == "true",
            })
        })
        .collect()
}

fn text(row: &mut [Option<String>], i: usize) -> Result<String, DbError> {
    row.get_mut(i)
        .and_then(Option::take)
        .ok_or(DbError::ConnectionLost)
}

fn catalogue_too_large() -> DbError {
    DbError::DatabaseError(QueryError {
        message: format!(
            "the catalogue listing is larger than the limit of {} MiB; nothing of it was kept",
            MAX_KEPT_BYTES >> 20
        ),
        position: None,
        sqlstate: Some(PROGRAM_LIMIT_EXCEEDED.into()),
        vendor_code: None,
        object: None,
    })
}

/// Runs one catalog query (text parameters and results) when no operation is live, inside a
/// rolled-back read-only transaction in read-only mode.
async fn query(
    shared: &Arc<Shared>,
    sql: &str,
    params: &[&str],
) -> Result<Vec<Vec<Option<String>>>, DbError> {
    if shared.is_busy() {
        return Err(busy());
    }
    let begin = shared.access.begin();
    let mut session = tokio::time::timeout(INTROSPECTION_TIMEOUT, shared.acquire(None))
        .await
        .map_err(|_| DbError::Timeout)??;
    let work = async {
        session.settle(shared).await?;
        let mut buf = BytesMut::new();
        if let Some(begin) = begin {
            frontend::query(begin, &mut buf).map_err(|_| DbError::Internal)?;
        }
        frontend::parse("", sql, params.iter().map(|_| 25), &mut buf)
            .map_err(|_| DbError::Internal)?;
        bind_text(params, &mut buf)?;
        frontend::execute("", 0, &mut buf).map_err(|_| DbError::Internal)?;
        frontend::sync(&mut buf);
        session.send(&buf, 1 + usize::from(begin.is_some())).await?;

        let mut rows = Vec::new();
        let mut kept = 0;
        let mut error = None;
        while session.pending > 0 {
            match session.read().await? {
                Message::DataRow(row) => {
                    let mut values = Vec::new();
                    let mut ranges = row.ranges();
                    while let Some(range) = ranges.next().map_err(|_| DbError::ConnectionLost)? {
                        values.push(match range {
                            None => None,
                            Some(r) => Some(
                                String::from_utf8(row.buffer()[r].to_vec())
                                    .map_err(|_| DbError::ConnectionLost)?,
                            ),
                        });
                    }
                    // The bytes received, and what holding each value costs even when it is null.
                    kept += row.buffer().len()
                        + size_of::<Vec<Option<String>>>()
                        + values.len() * size_of::<Option<String>>();
                    if kept > MAX_KEPT_BYTES {
                        drop(std::mem::take(&mut rows));
                        session.settle(shared).await?;
                        return Err(catalogue_too_large());
                    }
                    rows.push(values);
                }
                Message::ErrorResponse(body) => {
                    error.get_or_insert(Diagnostic::parse(body.fields()).into_db_error());
                }
                Message::ReadyForQuery(body) => {
                    session.pending -= 1;
                    session.status = body.status();
                }
                _ => {}
            }
        }
        session.settle(shared).await?;
        error.map_or(Ok(rows), Err)
    };
    match tokio::time::timeout(INTROSPECTION_TIMEOUT, work).await {
        Ok(result) => result,
        Err(_) => {
            // The query is still marked in flight: cancel and drain it now.
            let _ = session.settle(shared).await;
            Err(DbError::Timeout)
        }
    }
}
