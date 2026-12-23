//! The operator's basemaps (DOC-33 Open question 8): MBTiles files in the `basemaps` folder of the
//! data directory, listed (`db.map.basemaps`), described (`db.map.basemap`) and read a tile at a
//! time (`db.map.basemapTile`).
//!
//! - **No path from the browser.** A name is looked up in a new listing of the folder, and only
//!   regular files are in it: no folder, no symbolic link.
//! - **The file is not trusted.** An MBTiles file is an SQLite database, and its `tiles` may be a
//!   view or have generated columns, so opening one runs what its author wrote. It is opened read
//!   only and immutable for one read; a file whose schema gives a function an argument is refused,
//!   and its views may join tables and nothing else (no function, recursion or virtual table);
//!   a value is at most `MAX_VALUE`, a read `MAX_READ` long, SQLite's memory `MAX_MEMORY`, and
//!   `MAX_OPEN` files are open at a time.
//! - **What leaves.** A tile is sent only if it starts like one. No error has SQLite's own text,
//!   which may name the file's place on the server.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use rusqlite::hooks::{AuthAction, AuthContext, Authorization};
use rusqlite::limits::Limit;
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags, OptionalExtension as _, Row};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use tokio::sync::Semaphore;
use ts_rs::TS;

use super::TOOL;
use crate::core::{Hub, ToolError, ToolErrorKind};

/// The folder in the data directory.
pub const FOLDER: &str = "basemaps";
/// A tile, or the metadata's JSON.
const MAX_VALUE: i32 = 4 * 1024 * 1024;
const MAX_READ: Duration = Duration::from_secs(5);
/// For all the files open at a time: the server uses SQLite for nothing else.
const MAX_MEMORY: u32 = 64 * 1024 * 1024;
const MAX_OPEN: usize = 4;
const MAX_FILES: usize = 500;
/// As the browser reads of a PMTiles file.
const MAX_ZOOM: u8 = 24;
const MAX_LAYERS: usize = 64;
const MAX_NAME: usize = 200;

static OPEN: Semaphore = Semaphore::const_new(MAX_OPEN);

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbBasemapFile {
    pub name: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbBasemapList {
    /// By name, at most 500.
    pub files: Vec<DbBasemapFile>,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbBasemapInput {
    pub conn_id: String,
    /// One of `db.map.basemaps`' names.
    pub name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum DbBasemapKind {
    Vector,
    Raster,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbBasemap {
    pub kind: DbBasemapKind,
    pub min_zoom: u8,
    pub max_zoom: u8,
    /// West, south, east, north in degrees.
    pub bounds: Vec<f64>,
    /// The vector layers the file lists, at most 64.
    pub layers: Vec<String>,
    /// As the file has it: often HTML, not to be shown as such.
    pub attribution: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbBasemapTileInput {
    pub conn_id: String,
    /// One of `db.map.basemaps`' names.
    pub name: String,
    pub z: u8,
    /// From the west.
    pub x: u32,
    /// From the north, as in a web map (the file itself counts from the south).
    pub y: u32,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DbBasemapTileSummary {
    /// 0: the file has no such tile.
    pub bytes: u32,
}

fn unreadable() -> ToolError {
    ToolError::invalid(
        TOOL,
        "name",
        "the file is not an MBTiles file that can be read",
    )
}

/// The folder's `.mbtiles` files; none when there is no folder.
fn files(folder: &Path) -> Vec<DbBasemapFile> {
    let Ok(entries) = std::fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut files: Vec<_> = entries
        .take(20 * MAX_FILES)
        .filter_map(|entry| {
            let entry = entry.ok()?;
            let name = entry.file_name().into_string().ok()?;
            // Not followed: a symbolic link is not a file here.
            let meta = entry.metadata().ok()?;
            let shown = name.ends_with(".mbtiles")
                && name.len() <= MAX_NAME
                && !name.chars().any(char::is_control);
            (shown && meta.is_file()).then_some(DbBasemapFile {
                name,
                bytes: meta.len(),
            })
        })
        .collect();
    files.sort_by(|a, b| a.name.cmp(&b.name));
    files.truncate(MAX_FILES);
    files
}

/// Opens a listed file for one read.
fn open(folder: &Path, name: &str) -> Result<Connection, ToolError> {
    let missing = || ToolError::not_found(TOOL, "basemap", "there is no such basemap file");
    let file = files(folder)
        .into_iter()
        .find(|f| f.name == name)
        .ok_or_else(missing)?;
    // NO_FOLLOW refuses a link anywhere in the path: the data directory may be behind one.
    let path = folder
        .canonicalize()
        .map_err(|_| missing())?
        .join(file.name);
    let mut uri = url::Url::from_file_path(path).map_err(|()| missing())?;
    uri.set_query(Some("immutable=1"));
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY
        | OpenFlags::SQLITE_OPEN_URI
        | OpenFlags::SQLITE_OPEN_NO_MUTEX
        | OpenFlags::SQLITE_OPEN_NOFOLLOW;
    bounded(uri.as_str(), flags, MAX_READ).map_err(|_| unreadable())
}

fn bounded(uri: &str, flags: OpenFlags, time: Duration) -> rusqlite::Result<Connection> {
    let mut db = Connection::open_with_flags(uri, flags)?;
    let end = Instant::now() + time;
    db.progress_handler(100, Some(move || Instant::now() > end))?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, MAX_VALUE)?;
    db.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0)?;
    // One call of a function (`instr` on two long texts) can outlast any time limit, and SQLite
    // asks no authorizer about a generated column's. So the schema, which is read after this, does
    // not parse with a call that has an argument; LIKE and `->` are such calls.
    db.set_limit(Limit::SQLITE_LIMIT_FUNCTION_ARG, 0)?;
    db.execute_batch(&format!(
        "PRAGMA hard_heap_limit = {MAX_MEMORY}; PRAGMA trusted_schema = OFF; \
         PRAGMA temp_store = MEMORY; PRAGMA mmap_size = 0; PRAGMA cell_size_check = ON;"
    ))?;
    // The tables and views as SQLite parsed them: what a row of `sqlite_schema` says it holds is
    // the file's own word. A virtual table's module would read what the file's author wrote, also
    // one no schema names (`json_each`).
    db.authorizer(Some(|context: AuthContext<'_>| match context.action {
        AuthAction::Select
        | AuthAction::Pragma {
            pragma_name: "table_list",
            ..
        } => Authorization::Allow,
        _ => Authorization::Deny,
    }))?;
    let mut own = HashSet::new();
    db.pragma_query(None, "table_list", |row| {
        if matches!(row.get::<_, String>("type")?.as_str(), "table" | "view") {
            own.insert(row.get::<_, String>("name")?);
        }
        Ok(())
    })?;
    db.authorizer(Some(move |context: AuthContext<'_>| match context.action {
        AuthAction::Select => Authorization::Allow,
        AuthAction::Read { table_name, .. } if own.contains(table_name) => Authorization::Allow,
        _ => Authorization::Deny,
    }))?;
    Ok(db)
}

/// A metadata value: text, though some writers keep the zooms as numbers.
fn text(row: &Row<'_>, column: usize) -> rusqlite::Result<String> {
    Ok(match row.get_ref(column)? {
        ValueRef::Text(t) => String::from_utf8_lossy(t).into_owned(),
        ValueRef::Integer(n) => n.to_string(),
        ValueRef::Real(n) => n.to_string(),
        ValueRef::Null | ValueRef::Blob(_) => String::new(),
    })
}

fn describe(db: &Connection) -> Result<DbBasemap, ToolError> {
    #[derive(Default, Deserialize)]
    struct Json {
        #[serde(default)]
        vector_layers: Vec<Layer>,
    }
    #[derive(Deserialize)]
    struct Layer {
        id: String,
    }

    let value = |name: &str| {
        db.query_row(
            "SELECT value FROM metadata WHERE name = ?1 LIMIT 1",
            [name],
            |row| text(row, 0),
        )
        .optional()
        .map_err(|_| unreadable())
    };
    let zoom = |name: &str, sql: &str| match value(name)? {
        Some(text) => text.trim().parse::<u8>().map_err(|_| unreadable()),
        None => db
            .query_row(sql, [], |row| row.get(0))
            .map_err(|_| unreadable()),
    };
    let kind = match value("format")?.as_deref() {
        Some("pbf") => DbBasemapKind::Vector,
        Some("png" | "jpg" | "jpeg" | "webp") => DbBasemapKind::Raster,
        Some(_) => {
            return Err(ToolError::invalid(
                TOOL,
                "format",
                "the file has a kind of tile the map cannot read",
            ));
        }
        None => return Err(unreadable()),
    };
    let min_zoom = zoom(
        "minzoom",
        "SELECT zoom_level FROM tiles ORDER BY zoom_level LIMIT 1",
    )?;
    let max_zoom = zoom(
        "maxzoom",
        "SELECT zoom_level FROM tiles ORDER BY zoom_level DESC LIMIT 1",
    )?;
    let bounds = match value("bounds")? {
        None => vec![-180.0, -85.0, 180.0, 85.0],
        Some(text) => text
            .split(',')
            .map(|n| n.trim().parse::<f64>())
            .collect::<Result<Vec<_>, _>>()
            .map_err(|_| unreadable())?,
    };
    let on_the_globe = matches!(bounds[..], [w, s, e, n]
        if -180.0 <= w && w < e && e <= 180.0 && -90.0 <= s && s < n && n <= 90.0);
    if min_zoom > max_zoom || max_zoom > MAX_ZOOM || !on_the_globe {
        return Err(unreadable());
    }
    let json: Json = match value("json")? {
        Some(text) => serde_json::from_str(&text).map_err(|_| unreadable())?,
        None => Json::default(),
    };
    let mut layers: Vec<String> = Vec::new();
    for Layer { id } in json.vector_layers.into_iter().take(MAX_LAYERS) {
        if id.len() <= MAX_NAME && !layers.contains(&id) {
            layers.push(id);
        }
    }
    let attribution = value("attribution")?.unwrap_or_default();
    Ok(DbBasemap {
        kind,
        min_zoom,
        max_zoom,
        bounds,
        layers,
        attribution: attribution.chars().take(2000).collect(),
    })
}

/// Whether bytes start as a vector tile (gzip, or a layer), a PNG, a JPEG or a WebP. The browser
/// checks the rest, as it does a PMTiles file's.
pub(super) fn is_tile(data: &[u8]) -> bool {
    matches!(
        data,
        [0x1f, 0x8b, ..]
            | [0x1a, ..]
            | [0x89, b'P', b'N', b'G', ..]
            | [0xff, 0xd8, ..]
            | [
                b'R',
                b'I',
                b'F',
                b'F',
                _,
                _,
                _,
                _,
                b'W',
                b'E',
                b'B',
                b'P',
                ..
            ]
    )
}

fn read_tile(db: &Connection, z: u8, x: u32, y: u32) -> Result<Option<Vec<u8>>, ToolError> {
    let side = 1u32 << z;
    let found = db
        .query_row(
            "SELECT tile_data FROM tiles WHERE zoom_level = ?1 AND tile_column = ?2 \
             AND tile_row = ?3 LIMIT 1",
            (z, x, side - 1 - y),
            |row| row.get::<_, Option<Vec<u8>>>(0),
        )
        .optional()
        .map_err(|_| unreadable())?
        .flatten()
        .filter(|data| !data.is_empty());
    match found {
        Some(data) if !is_tile(&data) => Err(unreadable()),
        found => Ok(found),
    }
}

/// Runs `read` off the async threads, a few at a time.
async fn blocking<T: Send + 'static>(
    hub: &Arc<Hub>,
    read: impl FnOnce(PathBuf) -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    let failed = || ToolError::new(ToolErrorKind::Remote, TOOL, "the basemap could not be read");
    let folder = hub.data_dir().ok_or_else(failed)?.join(FOLDER);
    let permit = OPEN.acquire().await.map_err(|_| failed())?;
    tokio::task::spawn_blocking(move || {
        // Held until the read ends, also when the call is cancelled before.
        let _permit = permit;
        read(folder)
    })
    .await
    .map_err(|_| failed())?
}

pub async fn list(hub: &Arc<Hub>) -> Result<DbBasemapList, ToolError> {
    blocking(hub, |folder| {
        Ok(DbBasemapList {
            files: files(&folder),
        })
    })
    .await
}

pub async fn basemap(hub: &Arc<Hub>, name: String) -> Result<DbBasemap, ToolError> {
    blocking(hub, move |folder| describe(&open(&folder, &name)?)).await
}

/// One tile's bytes as the file has them, gzip or not; `None` where it has none.
pub async fn tile(hub: &Arc<Hub>, input: DbBasemapTileInput) -> Result<Option<Vec<u8>>, ToolError> {
    let DbBasemapTileInput { name, z, x, y, .. } = input;
    if z > MAX_ZOOM || x >> z != 0 || y >> z != 0 {
        return Err(ToolError::invalid(TOOL, "z", "there is no such tile"));
    }
    blocking(hub, move |folder| {
        read_tile(&open(&folder, &name)?, z, x, y)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n tile";

    /// A folder with one file made by `sql`.
    fn folder(name: &str, sql: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let db = Connection::open(dir.path().join(name)).unwrap();
        db.execute_batch(sql).unwrap();
        dir
    }

    fn mbtiles(metadata: &str, tiles: &str) -> String {
        format!(
            "CREATE TABLE metadata (name text, value text); INSERT INTO metadata VALUES {metadata}; {tiles}"
        )
    }

    const TILES: &str = "CREATE TABLE tiles (zoom_level int, tile_column int, tile_row int, tile_data blob);
        INSERT INTO tiles VALUES (1, 0, 1, x'89504e470d0a1a0a2074696c65'), (1, 1, 1, x'3c68746d6c3e'), (1, 0, 0, x'');";

    #[test]
    fn a_file_is_described_and_its_tiles_count_from_the_north() {
        // A name that means something in a URI is only a name.
        let name = "a b%2e?mode=rwc#é.mbtiles";
        let dir = folder(
            name,
            &mbtiles(
                "('format', 'pbf'), ('bounds', '5.9, 45.8,10.5,47.8'), ('attribution', '<b>OSM</b>'), \
                 ('json', '{\"vector_layers\": [{\"id\": \"water\"}, {\"id\": \"water\"}, {\"id\": \"roads\", \"fields\": {}}]}')",
                TILES,
            ),
        );
        let db = open(dir.path(), name).unwrap();
        let info = describe(&db).unwrap();
        assert_eq!(info.kind, DbBasemapKind::Vector);
        // No zooms in the metadata: the tiles' own.
        assert_eq!((info.min_zoom, info.max_zoom), (1, 1));
        assert_eq!(info.bounds, [5.9, 45.8, 10.5, 47.8]);
        assert_eq!(info.layers, ["water", "roads"]);
        assert_eq!(info.attribution, "<b>OSM</b>");
        assert_eq!(read_tile(&db, 1, 0, 0).unwrap().unwrap(), &PNG[..13]);
        // An empty one and one that is not there.
        assert!(read_tile(&db, 1, 0, 1).unwrap().is_none());
        assert!(read_tile(&db, 0, 0, 0).unwrap().is_none());
        // What is not a tile does not leave the server.
        assert!(read_tile(&db, 1, 1, 0).is_err());
        assert!(db.execute("DELETE FROM tiles", []).is_err());
    }

    #[test]
    fn a_name_reaches_only_a_regular_file_of_the_folder() {
        let root = folder("secret.mbtiles", TILES);
        let maps = root.path().join(FOLDER);
        assert!(files(&maps).is_empty());
        std::fs::create_dir(&maps).unwrap();
        std::fs::create_dir(maps.join("folder.mbtiles")).unwrap();
        std::fs::write(maps.join("notes.txt"), "x").unwrap();
        std::fs::write(maps.join("not-a-database.mbtiles"), "x".repeat(5000)).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(
            root.path().join("secret.mbtiles"),
            maps.join("link.mbtiles"),
        )
        .unwrap();
        let names: Vec<_> = files(&maps).into_iter().map(|f| f.name).collect();
        assert_eq!(names, ["not-a-database.mbtiles"]);
        let absolute = root.path().join("secret.mbtiles");
        for name in [
            "../secret.mbtiles",
            absolute.to_str().unwrap(),
            "./not-a-database.mbtiles",
            "not-a-database.mbtiles\0",
            "link.mbtiles",
            "folder.mbtiles",
            "notes.txt",
            "",
        ] {
            let refused = open(&maps, name).unwrap_err();
            assert_eq!(refused.kind, ToolErrorKind::NotFound, "{name:?}");
        }
        let damaged = open(&maps, "not-a-database.mbtiles").unwrap_err();
        assert_eq!(damaged.kind, ToolErrorKind::Invalid);
        assert!(!damaged.message.contains('/'), "{}", damaged.message);
    }

    #[test]
    fn a_view_may_join_and_do_nothing_else() {
        // As the usual writers share equal tiles.
        let joined = "CREATE TABLE map (zoom_level int, tile_column int, tile_row int, tile_id text);
            CREATE TABLE images (tile_id text, tile_data blob);
            INSERT INTO map VALUES (0, 0, 0, 'a'); INSERT INTO images VALUES ('a', x'1a00');
            CREATE VIEW tiles AS SELECT zoom_level, tile_column, tile_row, tile_data FROM map JOIN images ON images.tile_id = map.tile_id; ANALYZE;";
        let dir = folder("a.mbtiles", joined);
        let db = open(dir.path(), "a.mbtiles").unwrap();
        assert_eq!(read_tile(&db, 0, 0, 0).unwrap().unwrap(), [0x1a, 0]);

        let row = "0 AS zoom_level, 0 AS tile_column, 0 AS tile_row";
        for body in [
            format!("SELECT {row}, zeroblob(1000000000) AS tile_data"),
            format!("SELECT {row}, load_extension('x') AS tile_data"),
            format!(
                "WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r) SELECT {row}, x'1a' AS tile_data FROM r WHERE n < 0"
            ),
            // No argument, so only the authorizer refuses it.
            format!("SELECT {row}, x'1a' AS tile_data FROM (SELECT count(*) FROM map)"),
            format!("SELECT {row}, x'1a' AS tile_data FROM json_each('[1]')"),
            format!("SELECT {row}, x'1a' AS tile_data FROM pragma_module_list"),
        ] {
            assert!(
                refused(&format!(
                    "CREATE TABLE map (n int); CREATE VIEW tiles AS {body};"
                )),
                "{body}"
            );
        }
        assert!(refused(
            "CREATE VIRTUAL TABLE tiles USING fts5(zoom_level, tile_column, tile_row, tile_data);"
        ));
    }

    /// Whether a file made by `sql` gives no tile, at its opening or when it is read.
    fn refused(sql: &str) -> bool {
        let dir = folder("a.mbtiles", sql);
        open(dir.path(), "a.mbtiles")
            .and_then(|db| read_tile(&db, 0, 0, 0))
            .is_err()
    }

    #[test]
    fn a_generated_column_calls_no_function() {
        // SQLite does not ask the authorizer about these: `instr` alone took 21 s on 1 MB. The
        // column comes after the row, or the INSERT would compute it here.
        for call in [
            "instr(a, b)",
            "replace(a, 'a', b)",
            "hex(a)",
            "a LIKE b",
            "a -> b",
        ] {
            let sql = format!(
                "CREATE TABLE tiles (zoom_level int, tile_column int, tile_row int, a text, b text);
                 INSERT INTO tiles
                   VALUES (0, 0, 0, replace(hex(zeroblob(500000)), '0', 'a'), replace(hex(zeroblob(200000)), '0', 'a') || 'b');
                 ALTER TABLE tiles ADD COLUMN tile_data blob GENERATED ALWAYS AS ({call});"
            );
            let dir = folder("a.mbtiles", &sql);
            let start = Instant::now();
            assert!(open(dir.path(), "a.mbtiles").is_err(), "{call}");
            assert!(start.elapsed() < Duration::from_secs(2), "{call}");
        }
    }

    #[test]
    fn a_long_read_and_a_large_tile_are_refused() {
        let many = "CREATE TABLE t (n int); INSERT INTO t WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 1000) SELECT n FROM r;
            CREATE VIEW tiles AS SELECT 0 AS zoom_level, 0 AS tile_column, a.n + b.n + c.n + d.n AS tile_row, x'1a' AS tile_data FROM t a, t b, t c, t d;";
        let dir = folder("a.mbtiles", many);
        let path = dir.path().join("a.mbtiles");
        let start = Instant::now();
        let db = bounded(
            path.to_str().unwrap(),
            OpenFlags::SQLITE_OPEN_READ_ONLY,
            Duration::from_millis(200),
        )
        .unwrap();
        assert!(read_tile(&db, 0, 0, 0).is_err());
        assert!(start.elapsed() < Duration::from_secs(5));

        let dir = folder(
            "a.mbtiles",
            &TILES.replace("x''", &format!("zeroblob({})", MAX_VALUE + 1)),
        );
        let db = open(dir.path(), "a.mbtiles").unwrap();
        assert!(read_tile(&db, 1, 0, 1).is_err());
        assert!(read_tile(&db, 1, 0, 0).is_ok());
    }

    #[test]
    fn a_file_with_false_metadata_is_refused() {
        for (metadata, field) in [
            ("('name', 'x')", "name"),
            ("('format', 'gif')", "format"),
            (
                "('format', 'png'), ('minzoom', '3'), ('maxzoom', '2')",
                "name",
            ),
            ("('format', 'png'), ('maxzoom', '60')", "name"),
            ("('format', 'png'), ('bounds', '0,0,NaN,1')", "name"),
            ("('format', 'png'), ('bounds', '0,0,1')", "name"),
            ("('format', 'pbf'), ('json', '[')", "name"),
        ] {
            let dir = folder("a.mbtiles", &mbtiles(metadata, TILES));
            let e = describe(&open(dir.path(), "a.mbtiles").unwrap()).unwrap_err();
            assert_eq!(e.field.as_deref(), Some(field), "{metadata}");
        }
    }
}
