//! The table map (DOC-19 §5.3, DOC-33 §4, TSK-74): `db.map.openTable`, `tile`, `row` and
//! `closeTable`. A table's geometry column as vector tiles that PostGIS makes (`ST_AsMVT` over
//! `ST_TileEnvelope`, PostGIS 3.0 or later).
//!
//! - **Its own sessions.** Each open map has [`SESSIONS`] of its own, READ ONLY whatever the
//!   caller's role, so tiles never wait in the schema tree's session nor hold it up. Opening them
//!   releases the password, so `openTable` is always audited, as `db.sessions.open` is.
//! - **Names.** Schema, table and column are looked up in the catalogue, then quoted: a tile call
//!   carries only the map's id and three numbers. PostgreSQL's own privileges and row security
//!   decide what is read.
//! - **`search_path` is not trusted.** A database's owner may put a schema before `pg_catalog`, so
//!   every function, type and operator here is named with its schema: `pg_catalog`, or the one the
//!   PostGIS extension is installed in. PostGIS itself reads `spatial_ref_sys` with a bare `=`, so
//!   a statement that transforms puts `pg_catalog` first for itself (`Layer::safe_path`).
//! - **PostGIS itself does not stop.** A timeout or a cancel waits for the function that runs, so
//!   none here takes more than a time in proportion to a shape's vertices, which are bounded: no
//!   `ST_AsMVTGeom`, no other that makes a shape valid, and `ST_ClipByBox2D` only of a polygon that
//!   crosses the edge a bounded number of times.
//! - **Bounds.** Shapes, vertices and bytes of a tile, the time of a statement, the maps of a
//!   connection and the calls that wait for one. A tile that leaves shapes out says so (`full`).
//! - **Nobody waits for a tile that is not wanted**: when its call ends, its statement is cancelled.
//! - **No row data in errors.** A message of PostGIS or of a view's function may quote a value, so
//!   none is passed on: `table_error` has the SQLSTATE and words of its own.

use std::collections::HashMap;
use std::sync::Arc;

use base64::Engine as _;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, OwnedSemaphorePermit, Semaphore};
use tokio_util::sync::CancellationToken;
use ts_rs::TS;

use super::introspect::{
    BrowserSession, DbPostgisKind, identifier, literal, rows_wanted, unreadable,
};
use super::{TIMED_OUT, TOOL};
use crate::core::{RemoteError, ToolError, ToolErrorKind, random_id};

/// Database sessions of one open map: this many tiles are made at a time.
pub const SESSIONS: usize = 2;
/// Open maps of one connection, each with [`SESSIONS`] of its own (Uy Son, 2026-12-23).
pub const MAX_OPEN: usize = 4;
/// Calls that wait for, or have, a session of one map.
const MAX_WAITING: usize = 64;
/// One statement, at most.
const DEADLINE_MS: u64 = 10_000;
/// The deepest zoom; the browser enlarges its tiles beyond.
pub const MAX_ZOOM: u8 = 22;
/// Shapes of one tile.
pub const MAX_SHAPES: usize = 10_000;
/// Vertices of one shape in a tile: what the browser's check takes (`basemap.ts`).
const MAX_SHAPE_VERTICES: usize = 65_536;
/// Vertices of a stored shape. PostGIS looks at a cancel or a timeout between two of its functions,
/// not within one, and each takes a time in proportion to these.
const MAX_ROW_VERTICES: usize = 1_048_576;
/// The same of one with arcs, each of which becomes up to 128 lines.
const MAX_ARC_VERTICES: usize = 65_536;
/// Times a polygon crosses its tile's edge: cutting it takes the square of this.
const MAX_CROSSINGS: usize = 4_096;
/// Eight bytes for a vertex and the key's own: what the shapes of one tile may add up to.
const MAX_TILE_WEIGHT: usize = 2 * 1024 * 1024;
/// Rows looked at to learn a column's SRID, and where its shapes are.
const SAMPLE: usize = 1_000;
/// The popup's values and the length of one.
const MAX_FIELDS: usize = 30;
const MAX_VALUE: usize = 200;
/// A primary key's text.
const MAX_KEY_BYTES: usize = 16 * 1024;
/// Half the side of the world in EPSG:3857.
const EARTH: f64 = 20_037_508.342_789_244;

// ---- What goes over the wire ----

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapOpenTableInput {
    pub conn_id: String,
    pub schema: String,
    pub table: String,
    /// The geometry or geography column; the table's first one when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub column: Option<String>,
}

/// Why a table cannot be drawn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbMapTableProblem {
    /// The database has no PostGIS.
    NoPostgis,
    /// PostGIS is older than 3.0.
    OldPostgis,
    /// The table has no geometry or geography column.
    NoColumn,
    /// The shapes have no SRID, so their place is not known.
    NoSrid,
}

#[derive(Debug, Clone, Default, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapTable {
    /// What `tile`, `row` and `closeTable` name it by; absent with a `problem`.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub map_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub problem: Option<DbMapTableProblem>,
    /// The PostGIS extension's version.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub postgis: Option<String>,
    /// The table's geometry and geography columns.
    pub columns: Vec<String>,
    /// The one that is drawn.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub column: Option<String>,
    /// The SRID of the shapes that are drawn.
    pub srid: i32,
    /// The column declares no SRID: `srid` is the commonest of the first rows, and rows with
    /// another one are not drawn.
    pub srid_from_rows: bool,
    /// The primary key's columns: a shape carries their values as `k0`, `k1`, …; empty without one.
    pub key: Vec<String>,
    /// No row has a shape.
    pub empty: bool,
    /// About where the shapes are: west, south, east, north.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub bounds: Option<Vec<f64>>,
    pub max_zoom: u8,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapTileInput {
    pub conn_id: String,
    pub map_id: String,
    pub z: u8,
    pub x: u32,
    pub y: u32,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapTileSummary {
    pub bytes: u32,
    /// Shapes in the tile.
    pub shapes: u32,
    /// The table has more shapes here than the tile holds.
    pub full: bool,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapRowInput {
    pub conn_id: String,
    pub map_id: String,
    /// The shape's `k0`, `k1`, ….
    pub key: Vec<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapField {
    pub name: String,
    /// The value as text, at most 200 characters and one more; absent for NULL.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub value: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapRow {
    /// The row's first 30 columns that are no shapes.
    pub fields: Vec<DbMapField>,
    /// How many others there are.
    pub more: u32,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbMapCloseTableInput {
    pub conn_id: String,
    pub map_id: String,
}

// ---- An open map ----

pub(super) type Sessions = [Arc<Mutex<Box<dyn db_driver::Connection>>>; SESSIONS];

/// What the tiles of one column are made with; every name in it is quoted SQL.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Layer {
    /// The schema PostGIS is installed in.
    gis: String,
    table: String,
    column: String,
    geography: bool,
    srid: i32,
    srid_from_rows: bool,
    /// Coordinates are degrees from Greenwich, as in 4326, on whatever datum.
    degrees: bool,
    key: Vec<String>,
    /// The columns of the popup, by name.
    fields: Vec<String>,
    more: u32,
}

pub struct OpenTable {
    sessions: Sessions,
    waiting: Semaphore,
    layer: Layer,
    /// Cancelled when the map is closed: its tiles hold the sessions no longer.
    pub(super) closed: CancellationToken,
}

/// The open maps of a connection, each with its place among the [`MAX_OPEN`].
pub struct Maps {
    open: std::sync::Mutex<HashMap<String, (Arc<OpenTable>, OwnedSemaphorePermit)>>,
    room: Arc<Semaphore>,
}

impl Default for Maps {
    fn default() -> Self {
        let room = Arc::new(Semaphore::new(MAX_OPEN));
        let open = std::sync::Mutex::default();
        Self { open, room }
    }
}

/// The error of a statement over the person's table: PostgreSQL's words may have a value of a row
/// in them, so they stay here.
fn table_error(e: ToolError) -> ToolError {
    let code = match &e.remote {
        Some(remote) => remote.code.clone(),
        // The deadline is this statement's timeout, whoever counts it.
        None if e.message == TIMED_OUT => "57014".to_owned(),
        // The driver's own: the session is lost.
        None => return e,
    };
    let (kind, message) = match code.as_str() {
        "42501" => (
            ToolErrorKind::Forbidden,
            "the database does not let this login read the table",
        ),
        "42P01" | "42703" | "3F000" => (
            ToolErrorKind::NotFound,
            "the table or the column does not exist any more",
        ),
        "57014" => (
            ToolErrorKind::Connect,
            "the database took too long, or cancelled the statement",
        ),
        "54000" => (ToolErrorKind::Remote, "the answer is too large"),
        _ => (
            ToolErrorKind::Remote,
            "the database could not make this part of the map",
        ),
    };
    ToolError::new(kind, TOOL, message).with_remote(RemoteError {
        code,
        name: None,
        detail: None,
    })
}

/// The operator `name` of PostgreSQL itself.
fn op(name: &str) -> String {
    format!("OPERATOR(pg_catalog.{name})")
}

async fn free(sessions: &Sessions) -> BrowserSession {
    let [a, b] = sessions;
    tokio::select! {
        s = Arc::clone(a).lock_owned() => s,
        s = Arc::clone(b).lock_owned() => s,
    }
}

async fn ask<T: serde::de::DeserializeOwned + Send + 'static>(
    sessions: &Sessions,
    sql: String,
) -> Result<Vec<T>, ToolError> {
    rows_wanted(free(sessions).await, sql, "zoom in", DEADLINE_MS).await
}

// ---- Opening ----

#[derive(Deserialize)]
struct Extension {
    version: String,
    schema: String,
}

const EXTENSION: &str = "\
SELECT pg_catalog.json_build_object('version', e.extversion, 'schema', n.nspname)::pg_catalog.text \
FROM pg_catalog.pg_extension e JOIN pg_catalog.pg_namespace n ON n.oid OPERATOR(pg_catalog.=) e.extnamespace \
WHERE e.extname OPERATOR(pg_catalog.=) 'postgis'::pg_catalog.name";

#[derive(Deserialize)]
struct Column {
    name: String,
    /// The login may read it.
    may: bool,
    kind: Option<DbPostgisKind>,
    srid: i32,
}

#[derive(Deserialize)]
struct Facts {
    columns: Vec<Column>,
    key: Vec<String>,
}

/// The table's columns and its primary key, as one JSON text; no row when there is no such table.
fn facts_sql(gis: &str, schema: &str, table: &str) -> Result<String, ToolError> {
    let of_type = |name: &str| -> Result<String, ToolError> {
        let ty = literal("schema", &format!("{gis}.{name}"))?;
        Ok(format!(
            "a.atttypid {} {ty}::pg_catalog.regtype::pg_catalog.oid",
            op("=")
        ))
    };
    let (geometry, geography) = (of_type("geometry")?, of_type("geography")?);
    let (schema, table) = (literal("schema", schema)?, literal("table", table)?);
    let eq = op("=");
    Ok(format!(
        "SELECT pg_catalog.json_build_object( \
           'columns', COALESCE((SELECT pg_catalog.json_agg(pg_catalog.json_build_object( \
               'name', a.attname, \
               'may', pg_catalog.has_column_privilege(c.oid, a.attnum, 'SELECT'), \
               'kind', CASE WHEN {geometry} THEN 'geometry' WHEN {geography} THEN 'geography' END, \
               'srid', CASE WHEN {geometry} OR {geography} THEN {gis}.postgis_typmod_srid(a.atttypmod) ELSE 0 END) \
               ORDER BY a.attnum) \
             FROM pg_catalog.pg_attribute a \
             WHERE a.attrelid {eq} c.oid AND a.attnum {gt} 0::pg_catalog.int2 AND NOT a.attisdropped), '[]'), \
           'key', COALESCE((SELECT pg_catalog.json_agg(a.attname ORDER BY u.n) \
             FROM pg_catalog.pg_constraint k \
             CROSS JOIN LATERAL pg_catalog.unnest(k.conkey) WITH ORDINALITY u(num, n) \
             JOIN pg_catalog.pg_attribute a ON a.attrelid {eq} c.oid AND a.attnum {eq} u.num \
             WHERE k.conrelid {eq} c.oid AND k.contype {eq} 'p'::pg_catalog.\"char\"), '[]'))::pg_catalog.text \
         FROM pg_catalog.pg_class c \
         JOIN pg_catalog.pg_namespace n ON n.oid {eq} c.relnamespace \
         WHERE c.relkind {eq} ANY ('{{r,p,v,m,f}}'::pg_catalog.\"char\"[]) \
           AND n.nspname::pg_catalog.text {eq} {schema}::pg_catalog.text \
           AND c.relname::pg_catalog.text {eq} {table}::pg_catalog.text",
        gt = op(">"),
    ))
}

impl Layer {
    /// Puts `pg_catalog` before the login's own `search_path` until the statement's transaction
    /// ends, and PostGIS's schema, which `ST_EstimatedExtent` looks for, after it. The rest stays:
    /// a view's functions may need it.
    fn safe_path(&self) -> String {
        let own = "pg_catalog.current_setting('search_path')";
        // A quoted name holds no NUL.
        let gis = literal("schema", &self.gis).unwrap_or_default();
        format!(
            "pg_catalog.set_config('search_path', pg_catalog.concat_ws(', ', 'pg_catalog', \
             CASE WHEN pg_catalog.length({own}) {} 0 THEN {own} END, {gis}), true)",
            op(">")
        )
    }

    /// The column as a geometry.
    fn geometry(&self) -> String {
        let Self { gis, column, .. } = self;
        if self.geography {
            format!("t.{column}::{gis}.geometry")
        } else {
            format!("t.{column}")
        }
    }

    /// The column in points, lines and polygons, all that a tile holds: arcs as short lines, the
    /// faces of a TIN or a polyhedral surface as polygons. A triangle is stored as it came, so one
    /// that is no closed ring is left out: it would fail the tile.
    ///
    /// Never `ST_Dump` on a collection: nested more than 32 deep it fails, and deeper it breaks the
    /// stack of the server's process, which ends every session of the server (PostGIS 3.5.2).
    /// So a collection is made flat here. Of a mixed one each tile draws what it has of the highest
    /// kind: beside a surface neither lines, arcs nor points.
    ///
    /// `ST_CurveToLine` fails on an empty curved polygon, so the parts of a multi-surface go one by one.
    /// shortcut: a TIN or triangle in a collection is not drawn, until PostGIS extracts them.
    /// shortcut: an empty curved polygon in a collection still fails its tiles, until PostGIS takes it.
    fn drawable(&self) -> String {
        let (gis, shape, eq) = (&self.gis, self.geometry(), op("="));
        let some = |shape: &str| format!("NOT {gis}.ST_IsEmpty({shape})");
        format!(
            "CASE WHEN {gis}.ST_GeometryType({shape}) {eq} 'ST_GeometryCollection'::pg_catalog.text \
             THEN (SELECT {gis}.ST_Collect(p.p) FROM (SELECT {gis}.ST_CurveToLine({shape}) AS g OFFSET 0) c, \
               pg_catalog.unnest(ARRAY[{gis}.ST_CollectionExtract(c.g, 1), {gis}.ST_CollectionExtract(c.g, 2), \
                 {gis}.ST_CollectionExtract(c.g, 3)]) p WHERE {}) \
             WHEN {gis}.ST_GeometryType({shape}) {eq} ANY \
               ('{{ST_Triangle,ST_Tin,ST_PolyhedralSurface}}'::pg_catalog.text[]) \
             THEN (SELECT {gis}.ST_Collect(CASE WHEN {gis}.ST_GeometryType(d.geom) {eq} 'ST_Polygon'::pg_catalog.text THEN d.geom \
                 WHEN {gis}.ST_NPoints(d.geom) {eq} 4 AND {gis}.ST_IsClosed({gis}.ST_ExteriorRing(d.geom)) \
                 THEN {gis}.ST_MakePolygon({gis}.ST_ExteriorRing(d.geom)) END) \
               FROM {gis}.ST_Dump({shape}) d WHERE {}) \
             WHEN {gis}.ST_GeometryType({shape}) {eq} ANY ('{{ST_MultiSurface,ST_MultiCurve}}'::pg_catalog.text[]) \
             THEN (SELECT {gis}.ST_Collect({gis}.ST_CurveToLine(d.geom)) FROM {gis}.ST_Dump({shape}) d WHERE {}) \
             ELSE {gis}.ST_CurveToLine({shape}) END",
            some("p.p"),
            some("d.geom"),
            some("d.geom"),
        )
    }

    /// Whether the column's SRID counts in degrees from Greenwich.
    fn degrees_sql(&self) -> String {
        let (eq, gt) = (op("="), op(">"));
        let at = |text: &str| format!("pg_catalog.strpos(s.srtext, '{text}')");
        format!(
            "SELECT pg_catalog.to_json({} {eq} 1 AND {} {gt} 0 AND {} {gt} 0)::pg_catalog.text \
             FROM {}.spatial_ref_sys s WHERE s.srid {eq} {}",
            at("GEOG"),
            at("UNIT[\"degree\""),
            at("PRIMEM[\"Greenwich\""),
            self.gis,
            self.srid
        )
    }

    /// How many of the first rows have a shape, and their SRIDs, the commonest first.
    fn sample_sql(&self) -> String {
        let Self { gis, table, .. } = self;
        let shape = self.geometry();
        format!(
            "WITH s AS MATERIALIZED (SELECT {gis}.ST_SRID({shape}) AS srid FROM {table} t \
               WHERE t.{column} IS NOT NULL LIMIT {SAMPLE}) \
             SELECT pg_catalog.json_build_array(g.srid, g.n)::pg_catalog.text \
             FROM (SELECT s.srid, pg_catalog.count(*) AS n FROM s GROUP BY s.srid) g ORDER BY g.n DESC, g.srid",
            column = self.column,
        )
    }

    /// Where the shapes are, in degrees: `extent` is a `box2d` in the column's SRID.
    fn bounds_sql(&self, extent: &str) -> String {
        let gis = &self.gis;
        // A datum's shift is too small to see here, and a row past a pole would fail a transform.
        let srid = if self.degrees { 4326 } else { self.srid };
        format!(
            "WITH b AS MATERIALIZED ( \
               SELECT {gis}.ST_Transform({gis}.ST_SetSRID(({extent})::{gis}.geometry, {srid}), 4326) AS g \
               WHERE (SELECT {}) IS NOT NULL \
             ) SELECT pg_catalog.json_build_array({gis}.ST_XMin(b.g), {gis}.ST_YMin(b.g), {gis}.ST_XMax(b.g), {gis}.ST_YMax(b.g))::pg_catalog.text \
             FROM b WHERE b.g IS NOT NULL",
            self.safe_path()
        )
    }

    /// The extent of the first rows.
    fn sampled_extent(&self) -> String {
        let Self { gis, table, .. } = self;
        format!(
            "SELECT {gis}.ST_Extent(s.g) FROM (SELECT {} AS g FROM {table} t WHERE t.{} IS NOT NULL{} LIMIT {SAMPLE}) s",
            self.geometry(),
            self.column,
            self.only_srid(),
        )
    }

    /// Without a declared SRID each row has its own.
    fn only_srid(&self) -> String {
        if !self.srid_from_rows {
            return String::new();
        }
        let (gis, eq) = (&self.gis, op("="));
        format!(" AND {gis}.ST_SRID({}) {eq} {}", self.geometry(), self.srid)
    }

    /// The shape `from`.g cut to `area`, `to`.g; `to`.torn when it crosses the area's edge too often
    /// to be cut in a bounded time, and is left out.
    fn cut(&self, from: &str, to: &str, area: &str) -> String {
        let (gis, most) = (&self.gis, op("<="));
        let clip = |shape: &str| format!("{gis}.ST_ClipByBox2D({shape}, {area}::{gis}.box2d)");
        let few = format!("{gis}.ST_NPoints({from}.g) {most} {MAX_CROSSINGS}");
        format!(
            " CROSS JOIN LATERAL ( \
               SELECT {whole} AS g, {from}.torn WHERE {few} \
               UNION ALL SELECT q.g, {from}.torn OR q.torn FROM ( \
                 SELECT {gis}.ST_Collect(CASE WHEN p.inside THEN p.g WHEN p.easy THEN {part} END) AS g, \
                   pg_catalog.bool_or(NOT p.easy) AS torn \
                 FROM (SELECT d.g, d.inside, d.inside OR {gis}.ST_Dimension(d.g) {less} 2 \
                     OR {gis}.ST_NPoints(d.g) {most} {MAX_CROSSINGS} \
                     OR {gis}.ST_NumGeometries({rings}) {most} {MAX_CROSSINGS} AS easy \
                   FROM (SELECT e.g, {area} OPERATOR({gis}.~) e.g AS inside FROM ( \
                     SELECT {gis}.ST_CollectionExtract({from}.g, 1) AS g \
                     UNION ALL SELECT {gis}.ST_CollectionExtract({from}.g, 2) \
                     UNION ALL SELECT f.geom FROM {gis}.ST_Dump({gis}.ST_CollectionExtract({from}.g, 3)) f) e \
                     WHERE NOT {gis}.ST_IsEmpty(e.g)) d OFFSET 0) p \
               ) q WHERE ({few}) IS NOT TRUE) {to}",
            whole = clip(&format!("{from}.g")),
            part = clip("p.g"),
            less = op("<"),
            rings = clip(&format!(
                "(SELECT {gis}.ST_Collect({gis}.ST_ExteriorRing(r.geom)) FROM {gis}.ST_DumpRings(d.g) r)"
            )),
        )
    }

    /// The one statement of a tile. `indexed` finds the shapes through the column's own index;
    /// without it each is transformed first, for a tile whose edge the column's coordinate system
    /// cannot hold (the far side of the world of a national grid).
    ///
    /// - Not `ST_AsMVTGeom`: it makes each polygon valid, which for one row that crosses itself takes
    ///   minutes that neither a timeout nor a cancel ends. A tile needs no valid polygons.
    /// - `ST_CollectionExtract` comes before `ST_SnapToGrid`: it drops empty parts, and one in a
    ///   multipolygon breaks the server's process there, which ends every session (PostGIS 3.0.3).
    /// - Shapes smaller than half a pixel become a point, or a table of houses would be empty from
    ///   afar.
    /// - From afar a datum's shift is within the margin, so any degrees are taken for the tile's own.
    /// - A shape in degrees is cut to the tile (and a margin) before it is transformed: EPSG:3857
    ///   has no poles.
    fn tile_sql(&self, z: u8, x: u32, y: u32, indexed: bool) -> String {
        let Self { gis, table, .. } = self;
        let width = 2.0 * EARTH / f64::from(1u32 << z);
        let (west, north) = (f64::from(x) * width - EARTH, EARTH - f64::from(y) * width);
        // What a tile keeps around it, so that the edge of a cut is never seen.
        let around = |margin: f64| {
            [
                west - margin,
                north - width - margin,
                west + width + margin,
                north + margin,
            ]
        };
        let area = around(width / 64.0);
        let n8 = |v: f64| format!("'{v}'::pg_catalog.float8");
        let rect = |[w, s, e, n]: [f64; 4], srid: i32| {
            format!(
                "{gis}.ST_MakeEnvelope({}, {}, {}, {}, {srid})",
                n8(w),
                n8(s),
                n8(e),
                n8(n)
            )
        };
        let lon = |x: f64| x / EARTH * 180.0;
        let lat = |y: f64| {
            (y / EARTH * std::f64::consts::PI)
                .sinh()
                .atan()
                .to_degrees()
        };
        let degrees = [lon(area[0]), lat(area[1]), lon(area[2]), lat(area[3])];
        let overlaps = format!("OPERATOR({gis}.&&)");
        let web = |from: &str, to: &str| {
            format!(
                " CROSS JOIN LATERAL (SELECT {gis}.ST_Transform({from}.g, 3857) AS g, {from}.torn OFFSET 0) {to}"
            )
        };
        let last = rect(area, 3857);
        let most = op("<=");
        let raw = self.geometry();
        let points = format!("{gis}.ST_NPoints({raw}) {most}");
        let fits = format!(
            "({points} {MAX_ROW_VERTICES} AND ({points} {MAX_ARC_VERTICES} OR NOT {gis}.ST_HasArc({raw})))"
        );
        // From `a`, the whole shape, to `d`, what the tile has of it in EPSG:3857.
        let (steps, mut found) = if self.srid == 3857 {
            let found = format!("{} {overlaps} {last}", self.geometry());
            (self.cut("a", "d", &last), found)
        } else if self.srid == 4326 || (self.degrees && !indexed) {
            let area = rect(degrees, self.srid);
            let mut found = format!("{} {overlaps} {area}", self.geometry());
            // A geography's index is over the globe, where an area over half of it has no inside.
            if self.geography && self.srid == 4326 && z >= 3 {
                let [w, s, e, n] = degrees;
                let area = rect([w.max(-180.0), s, e.min(180.0), n], 4326);
                let step = (e - w) / 16.0;
                found += &format!(
                    " AND t.{} {overlaps} {gis}.ST_Segmentize({area}, {})::{gis}.geography",
                    self.column,
                    n8(step)
                );
            }
            (self.cut("a", "b", &area) + &web("b", "d"), found)
        } else if indexed {
            // Its edges are curves here, so twice the margin, and cut again after.
            let world = around(width / 32.0).map(|v| v.clamp(-EARTH, EARTH));
            // Its SRID waits for the path, or the planner would transform a constant before that.
            let area = format!(
                "(SELECT {gis}.ST_Transform({gis}.ST_Segmentize({gis}.ST_SetSRID({}, \
                   CASE WHEN {} IS NULL THEN 0 ELSE 3857 END), {}), {}))",
                rect(world, 3857),
                self.safe_path(),
                n8(width / 16.0),
                self.srid
            );
            let found = format!("{} {overlaps} {area}", self.geometry());
            let steps = self.cut("a", "b", &area) + &web("b", "c") + &self.cut("c", "d", &last);
            (steps, found)
        } else {
            // A row too big to draw is not transformed, which no timeout ends: it counts as found.
            let found = format!(
                "CASE WHEN {fits} THEN {gis}.ST_Transform({raw}, 3857) {overlaps} {last} ELSE NOT {fits} END"
            );
            (web("a", "c") + &self.cut("c", "d", &last), found)
        };
        found += &self.only_srid();
        let keys: Vec<String> = (0..self.key.len()).map(|i| format!("k{i}")).collect();
        let named =
            |prefix: &str| -> String { keys.iter().map(|k| format!(", {prefix}{k}")).collect() };
        let read: String = self
            .key
            .iter()
            .zip(&keys)
            .map(|(column, k)| format!(", t.{column}::pg_catalog.text AS {k}"))
            .collect();
        let (add, times, minus, less) = (op("+"), op("*"), op("-"), op("<"));
        let bytes: String = keys
            .iter()
            .map(|k| format!(" {add} pg_catalog.octet_length(c.{k})"))
            .collect();
        // Not `ST_Centroid`, which fails on a coordinate that is no number (GEOS 3.7).
        let middle = |max: &str, min: &str| {
            format!(
                "({gis}.{max}(h.g) {add} {gis}.{min}(h.g)) {times} {}",
                n8(0.5)
            )
        };
        let small = |max: &str, min: &str| {
            format!(
                "({gis}.{max}(h.g) {minus} {gis}.{min}(h.g)) {less} {}",
                n8(width / 1024.0)
            )
        };
        format!(
            "WITH h AS MATERIALIZED ( \
               SELECT d.g, d.torn{read} FROM {table} t \
               CROSS JOIN LATERAL (SELECT CASE WHEN {fits} THEN {shape} END AS g, NOT {fits} AS torn OFFSET 0) a{steps} \
               WHERE (SELECT {path}) IS NOT NULL AND {found} LIMIT {hits} \
             ), c AS ( \
               SELECT CASE WHEN h.torn IS NOT TRUE AND NOT {gis}.ST_IsEmpty(v.g) \
                 THEN {gis}.ST_ForcePolygonCCW(v.g) END AS geom, h.torn{of_h} \
               FROM h CROSS JOIN LATERAL (SELECT {gis}.ST_SnapToGrid({gis}.ST_TransScale( \
                 CASE WHEN {narrow} AND {low} THEN {gis}.ST_MakePoint({mid_x}, {mid_y}) \
                   ELSE {gis}.ST_CollectionExtract(h.g, {gis}.ST_Dimension(h.g) {add} 1) END, \
                 {left}, {top}, {scale}, {flip}), {unit}) AS g OFFSET 0) v \
             ), w AS MATERIALIZED ( \
               SELECT c.*, {gis}.ST_NPoints(c.geom) AS n, pg_catalog.sum(CASE \
                 WHEN {gis}.ST_NPoints(c.geom) {most} {MAX_SHAPE_VERTICES} \
                 THEN {gis}.ST_NPoints(c.geom) {times} 8{bytes} ELSE 0 END) OVER (ROWS UNBOUNDED PRECEDING) AS weight \
               FROM c WHERE c.geom IS NOT NULL OR c.torn \
             ), k AS MATERIALIZED ( \
               SELECT w.geom{of_w} FROM w \
               WHERE w.n {most} {MAX_SHAPE_VERTICES} AND w.weight {most} {MAX_TILE_WEIGHT}::pg_catalog.numeric \
             ) SELECT pg_catalog.json_build_object( \
               'hits', (SELECT pg_catalog.count(*) FROM h), \
               'left', (SELECT pg_catalog.count(*) FROM w) {minus} (SELECT pg_catalog.count(*) FROM k), \
               'shapes', (SELECT pg_catalog.count(*) FROM k), \
               'tile', (SELECT pg_catalog.encode({gis}.ST_AsMVT(k.*, 'shapes', 4096, 'geom'), 'base64') FROM k) \
             )::pg_catalog.text",
            path = self.safe_path(),
            shape = self.drawable(),
            left = n8(-west),
            top = n8(-north),
            scale = n8(4096.0 / width),
            flip = n8(-4096.0 / width),
            unit = n8(1.0),
            hits = MAX_SHAPES + 1,
            narrow = small("ST_XMax", "ST_XMin"),
            low = small("ST_YMax", "ST_YMin"),
            mid_x = middle("ST_XMax", "ST_XMin"),
            mid_y = middle("ST_YMax", "ST_YMin"),
            of_h = named("h."),
            of_w = named("w."),
        )
    }

    /// The popup's values of the row with this key: two rows, when an inherited table repeats it.
    fn row_sql(&self, key: &[String]) -> Result<String, ToolError> {
        let of = self
            .key
            .iter()
            .zip(key)
            .map(|(column, value)| Ok(format!("t.{column} {} {}", op("="), literal("key", value)?)))
            .collect::<Result<Vec<_>, ToolError>>()?
            .join(" AND ");
        let values = self
            .fields
            .iter()
            .map(|name| {
                let name = identifier(name);
                format!(
                    "pg_catalog.left(t.{name}::pg_catalog.text, {})",
                    MAX_VALUE + 1
                )
            })
            .collect::<Vec<_>>()
            .join(", ");
        Ok(format!(
            "SELECT pg_catalog.json_build_array({values})::pg_catalog.text FROM {} t WHERE {of} LIMIT 2",
            self.table
        ))
    }
}

/// What the browser is told of the table, and the map when it can be drawn.
pub(super) async fn open(
    sessions: Sessions,
    input: &DbMapOpenTableInput,
) -> Result<(DbMapTable, Option<OpenTable>), ToolError> {
    let mut out = DbMapTable {
        max_zoom: MAX_ZOOM,
        ..DbMapTable::default()
    };
    let cannot = |out: DbMapTable, problem| {
        let problem = Some(problem);
        Ok((DbMapTable { problem, ..out }, None))
    };
    let Some(postgis) = ask::<Extension>(&sessions, EXTENSION.into()).await?.pop() else {
        return cannot(out, DbMapTableProblem::NoPostgis);
    };
    let major = postgis
        .version
        .split('.')
        .next()
        .and_then(|v| v.parse().ok());
    out.postgis = Some(postgis.version);
    if major.is_none_or(|v: u32| v < 3) {
        return cannot(out, DbMapTableProblem::OldPostgis);
    }
    let gis = identifier(&postgis.schema);
    let sql = facts_sql(&gis, &input.schema, &input.table)?;
    let Some(facts) = ask::<Facts>(&sessions, sql).await?.pop() else {
        return Err(ToolError::not_found(TOOL, "table", "no such table"));
    };
    let shapes = || facts.columns.iter().filter(|c| c.kind.is_some());
    out.columns = shapes().map(|c| c.name.clone()).collect();
    let column = match &input.column {
        Some(name) => shapes()
            .find(|c| c.name == *name)
            .ok_or_else(|| ToolError::not_found(TOOL, "column", "no such geometry column"))?,
        None => match shapes().find(|c| c.may).or_else(|| shapes().next()) {
            Some(column) => column,
            None => return cannot(out, DbMapTableProblem::NoColumn),
        },
    };
    if !column.may {
        return Err(ToolError::new(
            ToolErrorKind::Forbidden,
            TOOL,
            "the database does not let this login read the column",
        ));
    }
    out.column = Some(column.name.clone());
    let may = |name: &str| facts.columns.iter().any(|c| c.name == name && c.may);
    if facts.key.iter().all(|k| may(k)) {
        out.key = facts.key.clone();
    }
    let fields: Vec<_> = facts
        .columns
        .iter()
        .filter(|c| c.may && c.kind.is_none())
        .map(|c| c.name.clone())
        .collect();
    let geography = column.kind == Some(DbPostgisKind::Geography);
    let mut layer = Layer {
        table: format!("{}.{}", identifier(&input.schema), identifier(&input.table)),
        column: identifier(&column.name),
        geography,
        srid: column.srid,
        srid_from_rows: false,
        degrees: false,
        key: out.key.iter().map(|k| identifier(k)).collect(),
        more: fields.len().saturating_sub(MAX_FIELDS) as u32,
        fields: fields.into_iter().take(MAX_FIELDS).collect(),
        gis,
    };
    let srids: Vec<(i32, u32)> = ask(&sessions, layer.sample_sql())
        .await
        .map_err(table_error)?;
    out.empty = srids.is_empty();
    if layer.srid == 0 {
        layer.srid_from_rows = true;
        layer.srid = srids.iter().map(|s| s.0).find(|s| *s != 0).unwrap_or(0);
        if layer.srid == 0 && !out.empty {
            return cannot(out, DbMapTableProblem::NoSrid);
        }
    }
    layer.degrees = match layer.srid {
        4326 => true,
        0 | 3857 => false,
        // Without an answer its shapes are transformed whole from afar, as a projection's are.
        _ => ask::<bool>(&sessions, layer.degrees_sql())
            .await
            .is_ok_and(|found| found == [true]),
    };
    (out.srid, out.srid_from_rows) = (layer.srid, layer.srid_from_rows);
    if !out.empty {
        out.bounds = bounds(
            &sessions,
            &layer,
            [&input.schema, &input.table, &column.name],
        )
        .await;
    }
    let map = OpenTable {
        sessions,
        waiting: Semaphore::new(MAX_WAITING),
        layer,
        closed: CancellationToken::new(),
    };
    Ok((out, Some(map)))
}

/// About where the shapes are: by the statistics, else by the first rows. The map opens without it.
async fn bounds(sessions: &Sessions, layer: &Layer, names: [&str; 3]) -> Option<Vec<f64>> {
    let mut extents = Vec::new();
    // PostGIS puts quotes around the names without looking inside them, and has the statistics of
    // a geography in another space.
    if !layer.geography && !layer.srid_from_rows && !names.iter().any(|n| n.contains('"')) {
        let names: Result<Vec<_>, _> = names.iter().map(|n| literal("name", n)).collect();
        extents.push(format!(
            "{}.ST_EstimatedExtent({}::pg_catalog.text)",
            layer.gis,
            names.ok()?.join("::pg_catalog.text, ")
        ));
    }
    extents.push(layer.sampled_extent());
    for extent in extents {
        let found: Result<Vec<[f64; 4]>, _> = ask(sessions, layer.bounds_sql(&extent)).await;
        if let Some([w, s, e, n]) = found.ok().and_then(|mut f| f.pop()) {
            let (w, e) = (w.clamp(-180.0, 180.0), e.clamp(-180.0, 180.0));
            return Some(vec![w, s.clamp(-85.0, 85.0), e, n.clamp(-85.0, 85.0)]);
        }
    }
    None
}

// ---- Asking an open map ----

pub(super) struct Tile {
    pub data: Vec<u8>,
    pub shapes: u32,
    pub full: bool,
}

impl OpenTable {
    fn turn(&self) -> Result<tokio::sync::SemaphorePermit<'_>, ToolError> {
        self.waiting.try_acquire().map_err(|_| {
            ToolError::new(
                ToolErrorKind::Conflict,
                TOOL,
                "too many parts of this map are asked for at once",
            )
            .retryable(true)
        })
    }

    pub(super) async fn tile(&self, z: u8, x: u32, y: u32) -> Result<Tile, ToolError> {
        #[derive(Deserialize)]
        struct Made {
            hits: usize,
            left: u32,
            shapes: u32,
            tile: Option<String>,
        }
        if z > MAX_ZOOM {
            let words = format!("0 to {MAX_ZOOM}");
            return Err(ToolError::invalid(TOOL, "z", words));
        }
        if let Some((field, _)) = [("x", x), ("y", y)].iter().find(|(_, n)| *n >= 1 << z) {
            return Err(ToolError::invalid(TOOL, field, "no such tile at this zoom"));
        }
        let _turn = self.turn()?;
        let layer = &self.layer;
        if layer.srid == 0 {
            // The table had no shape when the map opened.
            return Ok(Tile {
                data: Vec::new(),
                shapes: 0,
                full: false,
            });
        }
        let own = matches!(layer.srid, 3857 | 4326);
        // From afar a projected area may be torn, and its box is then not around it.
        let indexed = own || z >= 5;
        let mut made = ask::<Made>(&self.sessions, layer.tile_sql(z, x, y, indexed)).await;
        if !own && indexed && matches!(&made, Err(e) if outside_its_srid(e)) {
            made = ask(&self.sessions, layer.tile_sql(z, x, y, false)).await;
        }
        let made = made.map_err(table_error)?.pop().ok_or_else(unreadable)?;
        let text: String = made.tile.unwrap_or_default().split_whitespace().collect();
        let data = base64::engine::general_purpose::STANDARD
            .decode(text)
            .map_err(|_| unreadable())?;
        Ok(Tile {
            data,
            shapes: made.shapes,
            full: made.hits > MAX_SHAPES || made.left > 0,
        })
    }

    pub(super) async fn row(&self, key: &[String]) -> Result<DbMapRow, ToolError> {
        let layer = &self.layer;
        if key.iter().map(String::len).sum::<usize>() > MAX_KEY_BYTES {
            let words = "this row's primary key is longer than 16 KiB, so its other columns cannot be looked up";
            return Err(ToolError::invalid(TOOL, "key", words));
        }
        if key.is_empty() || key.len() != layer.key.len() {
            let words = "one value for each column of the primary key";
            return Err(ToolError::invalid(TOOL, "key", words));
        }
        let _turn = self.turn()?;
        let mut rows: Vec<Vec<Option<String>>> = ask(&self.sessions, layer.row_sql(key)?)
            .await
            .map_err(table_error)?;
        if rows.len() > 1 {
            return Err(ToolError::new(
                ToolErrorKind::Conflict,
                TOOL,
                "more than one row has this key",
            ));
        }
        let values = rows
            .pop()
            .ok_or_else(|| ToolError::not_found(TOOL, "row", "the row does not exist any more"))?;
        let names = layer.fields.iter().cloned();
        Ok(DbMapRow {
            fields: names
                .zip(values)
                .map(|(name, value)| DbMapField { name, value })
                .collect(),
            more: layer.more,
        })
    }
}

/// PostGIS could not transform something: `XX000`, as for its other internal errors.
fn outside_its_srid(e: &ToolError) -> bool {
    e.remote.as_ref().is_some_and(|r| r.code == "XX000")
}

impl Maps {
    fn open(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<String, (Arc<OpenTable>, OwnedSemaphorePermit)>> {
        self.open.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The place of one more map, taken before its sessions open.
    pub(super) fn place(&self) -> Result<OwnedSemaphorePermit, ToolError> {
        Arc::clone(&self.room).try_acquire_owned().map_err(|_| {
            let words = format!("a connection keeps at most {MAX_OPEN} table maps open");
            ToolError::new(ToolErrorKind::Conflict, TOOL, words)
        })
    }

    pub(super) fn keep(&self, map: OpenTable, place: OwnedSemaphorePermit) -> String {
        let id = format!("dbm_{}", random_id());
        self.open().insert(id.clone(), (Arc::new(map), place));
        id
    }

    pub(super) fn get(&self, id: &str) -> Result<Arc<OpenTable>, ToolError> {
        let open = self.open();
        let found = open.get(id).map(|(map, _)| Arc::clone(map));
        found.ok_or_else(closed)
    }

    pub(super) fn close(&self, id: &str) {
        if let Some((map, _)) = self.open().remove(id) {
            map.closed.cancel();
        }
    }
}

pub(super) fn closed() -> ToolError {
    ToolError::not_found(TOOL, "map", "the map is closed: open it again")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn layer(srid: i32, geography: bool) -> Layer {
        Layer {
            gis: "\"g\"".into(),
            table: "\"s\".\"t\"".into(),
            column: "\"c\"".into(),
            geography,
            srid,
            srid_from_rows: srid == 25832,
            degrees: matches!(srid, 4326 | 4269),
            key: vec!["\"id\"".into(), "\"n\"".into()],
            fields: vec!["id".into()],
            more: 0,
        }
    }

    /// Every operator is written with its schema: a bare one is looked up in the `search_path`.
    #[test]
    fn no_statement_has_a_bare_operator_function_or_type() {
        let mut all = vec![
            EXTENSION.to_owned(),
            facts_sql("\"g\"", "it's", "t\\").unwrap(),
        ];
        for (srid, geography) in [
            (3857, false),
            (4326, false),
            (4326, true),
            (4269, false),
            (25832, false),
        ] {
            let l = layer(srid, geography);
            all.push(l.sample_sql());
            all.push(l.degrees_sql());
            all.push(l.bounds_sql(&l.sampled_extent()));
            all.push(l.row_sql(&["1".into(), "x' OR 1 = 1".into()]).unwrap());
            for (z, indexed) in [(0, true), (0, false), (12, true)] {
                all.push(l.tile_sql(z, 0, 0, indexed));
            }
        }
        for sql in all {
            // Without the literals, the quoted names and the qualified operators.
            let mut bare = String::new();
            for (i, part) in sql.replace("''", "").split('\'').enumerate() {
                if i % 2 == 0 {
                    bare.push_str(part);
                }
            }
            for name in ["=", ">", "<", "<=", "+", "-", "*", "&&", "~"] {
                for schema in ["pg_catalog", "\"g\""] {
                    bare = bare.replace(&format!("OPERATOR({schema}.{name})"), "");
                }
            }
            bare = bare.replace("count(*)", "").replace(".*", "");
            assert!(
                !bare.contains(['=', '<', '>', '+', '-', '*', '&', '|', '~']),
                "{bare}"
            );
            for (at, _) in bare.match_indices("::") {
                let ty = &bare[at + 2..];
                assert!(
                    ty.starts_with("pg_catalog.") || ty.starts_with("\"g\"."),
                    "{ty}"
                );
            }
            for (at, _) in bare.match_indices('(') {
                let before = bare[..at].trim_end();
                let word: String = before
                    .chars()
                    .rev()
                    .take_while(|c| c.is_alphanumeric() || "_.\"".contains(*c))
                    .collect();
                let word: String = word.chars().rev().collect();
                let keyword = [
                    "",
                    "AS",
                    "FROM",
                    "COALESCE",
                    "AND",
                    "WHEN",
                    "THEN",
                    "LATERAL",
                    "OR",
                    "NOT",
                    "ANY",
                    "MATERIALIZED",
                    "OVER",
                    "u",
                    "WHERE",
                    "SELECT",
                ];
                assert!(
                    word.contains('.') || keyword.contains(&&*word),
                    "{word} in {bare}"
                );
            }
        }
    }

    #[test]
    fn a_message_of_the_database_is_not_passed_on() {
        let e = ToolError::new(ToolErrorKind::Remote, TOOL, "invalid value: \"secret\"");
        let e = table_error(e.with_remote(RemoteError {
            code: "22P02".into(),
            name: None,
            detail: Some("secret".into()),
        }));
        assert!(!format!("{e:?}").contains("secret"));
        assert_eq!(e.remote.unwrap().code, "22P02");
    }
}
