//! Files for request bodies (DOC-30 §3.16, OQ 27, OQ 68): `api.uploads.*` takes a file in 4 MiB
//! parts, as `nats.obj` uploads do, onto the server's disk under its data folder. A file belongs
//! to the session and the connection that uploaded it, is removed after an hour without use, and
//! is never kept in a saved request: a send streams it from disk.
//!
//! Limits: 100 MiB a file and 256 MiB a person, counted from `start` (the size given then is
//! reserved, so uploads started together cannot pass it).

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, Instant};

use ambidex::{Ctx, rpc};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use tokio::io::AsyncWriteExt as _;
use ts_rs::TS;

use super::{TOOL, conn};
use crate::core::{Empty, Hub, ToolError, ToolResult, random_id};

/// One part at most.
pub const PART_BYTES: usize = 4 * 1024 * 1024;
/// One file at most (OQ 27).
pub const MAX_FILE: u64 = 100 * 1024 * 1024;
/// One person's files at most, over all their sessions and APIs (OQ 27).
pub const MAX_PERSON: u64 = 256 * 1024 * 1024;
/// A file unused this long is removed (OQ 27).
pub const IDLE: Duration = Duration::from_secs(60 * 60);
/// The folder under the server's data folder.
const FOLDER: &str = "api-uploads";

/// A finished file a send may stream.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ready {
    pub path: PathBuf,
    pub name: String,
    pub media_type: String,
    pub size: u64,
}

struct Slot {
    session: String,
    conn_id: String,
    person: String,
    file: Ready,
    state: tokio::sync::Mutex<State>,
}

/// The file goes with its slot: when the last holder lets it go.
impl Drop for Slot {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.file.path);
    }
}

struct State {
    out: Option<tokio::fs::File>,
    received: u64,
    next_index: u32,
    sha: Sha256,
    last_used: Instant,
    done: bool,
}

/// Every upload of the server.
pub struct Uploads {
    idle: Duration,
    max_person: u64,
    /// Set once the folder is emptied; the lock makes two first uploads empty it once.
    dir: Mutex<Option<PathBuf>>,
    map: Mutex<HashMap<String, Arc<Slot>>>,
}

impl Uploads {
    pub fn new(idle: Duration, max_person: u64) -> Uploads {
        Uploads {
            idle,
            max_person,
            dir: Mutex::default(),
            map: Mutex::default(),
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Arc<Slot>>> {
        self.map.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The folder, emptied the first time this process uses it: what a crash left goes.
    fn dir(&self, hub: &Hub) -> Result<PathBuf, ToolError> {
        let mut dir = self.dir.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(dir) = dir.as_ref() {
            return Ok(dir.clone());
        }
        let store = hub.store().ok_or_else(|| {
            ToolError::new(
                crate::core::ToolErrorKind::Remote,
                TOOL,
                "this server keeps no files",
            )
        })?;
        let data = store.path().parent().unwrap_or(Path::new(".")).to_owned();
        let path = data.join(FOLDER);
        let failed = |e: std::io::Error| {
            ToolError::new(
                crate::core::ToolErrorKind::Remote,
                TOOL,
                format!("the server cannot keep files: {e}"),
            )
        };
        if path.exists() {
            std::fs::remove_dir_all(&path).map_err(failed)?;
        }
        crate::store::create_private_dir(&path).map_err(failed)?;
        *dir = Some(path.clone());
        Ok(path)
    }

    /// The upload `id` of this session and connection.
    fn slot(&self, ctx: &Ctx, conn_id: &str, id: &str) -> Result<Arc<Slot>, ToolError> {
        self.lock()
            .get(id)
            .filter(|s| s.session == ctx.session().id && s.conn_id == conn_id)
            .cloned()
            .ok_or_else(|| ended("uploadId"))
    }

    fn forget(&self, id: &str) {
        self.lock().remove(id);
    }

    /// The finished file `id` for a send of this session and connection; its idle time starts
    /// again.
    pub async fn ready(&self, ctx: &Ctx, conn_id: &str, id: &str) -> Result<Ready, ToolError> {
        let slot = self.slot(ctx, conn_id, id)?;
        let mut state = slot.state.lock().await;
        if !state.done {
            return Err(ToolError::invalid(
                TOOL,
                "uploadId",
                format!("{} is still uploading", slot.file.name),
            ));
        }
        state.last_used = Instant::now();
        Ok(slot.file.clone())
    }
}

fn ended(field: &str) -> ToolError {
    let mut e = ToolError::not_found(
        TOOL,
        "upload",
        "the file is no longer on the server: choose it again",
    );
    e.field = Some(field.to_owned());
    e
}

/// Removes the upload once it has no use for the idle time.
fn expire(uploads: Weak<Uploads>, id: String, idle: Duration) {
    tokio::spawn(async move {
        loop {
            tokio::time::sleep((idle / 4).max(Duration::from_millis(10))).await;
            let Some(all) = uploads.upgrade() else { return };
            let Some(slot) = all.lock().get(&id).cloned() else {
                return;
            };
            // A part being written holds the lock: the upload is in use.
            let Ok(state) = slot.state.try_lock() else {
                continue;
            };
            if state.last_used.elapsed() >= idle {
                drop(state);
                all.forget(&id);
                return;
            }
        }
    });
}

/// A file name for a part's `filename=`: no quotes, backslashes or line ends.
pub fn safe_name(name: &str) -> String {
    name.replace(['"', '\\', '\r', '\n'], "_")
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiUploadStartInput {
    pub conn_id: String,
    pub file_name: String,
    pub size: u64,
    /// `application/octet-stream` when left out.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub media_type: Option<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiUploadStartOutput {
    pub upload_id: String,
    pub part_bytes: u32,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiUploadPartInput {
    pub conn_id: String,
    pub upload_id: String,
    /// 0, 1, 2… in order.
    pub index: u32,
    /// The part's bytes in base64, at most `partBytes`.
    pub data: String,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiUploadPartOutput {
    pub received: u64,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiUploadFinishInput {
    pub conn_id: String,
    pub upload_id: String,
    /// The file's SHA-256 in hex: checked when given.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub sha256: Option<String>,
}

/// What a body names: `ApiFileRef`'s fields.
#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiUploadFinishOutput {
    pub upload_id: String,
    pub file_name: String,
    pub size: u64,
    pub media_type: String,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ApiUploadIdInput {
    pub conn_id: String,
    pub upload_id: String,
}

/// `api.uploads.*`. They need `api.write`: a file only feeds a body that writes (OQ 68).
pub struct ApiUploadsApi {
    hub: Arc<Hub>,
    uploads: Arc<Uploads>,
}

impl ApiUploadsApi {
    pub fn new(hub: Arc<Hub>, uploads: Arc<Uploads>) -> ApiUploadsApi {
        ApiUploadsApi { hub, uploads }
    }
}

#[rpc::router(namespace = "api.uploads")]
impl ApiUploadsApi {
    /// Starts an upload of `size` bytes; the parts follow with `part`.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write)]
    async fn start(
        &self,
        ctx: Ctx,
        input: ApiUploadStartInput,
    ) -> ToolResult<ApiUploadStartOutput> {
        conn(&self.hub, &ctx, &input.conn_id)?;
        let name = input.file_name.trim();
        if name.is_empty() || name.len() > 255 || name.chars().any(char::is_control) {
            return Err(ToolError::invalid(
                TOOL,
                "fileName",
                "a file name of 1 to 255 bytes, no control characters",
            )
            .into());
        }
        if input.size > MAX_FILE {
            return Err(ToolError::invalid(
                TOOL,
                "size",
                format!("{} MiB a file at most", MAX_FILE >> 20),
            )
            .into());
        }
        let media_type = input
            .media_type
            .filter(|m| !m.trim().is_empty())
            .unwrap_or_else(|| "application/octet-stream".into());
        super::build::check_value("mediaType", &media_type).map_err(super::send::refused)?;
        let dir = self.uploads.dir(&self.hub)?;
        let upload_id = random_id();
        let path = dir.join(&upload_id);
        let person = ctx.principal().id.clone();
        let slot = Arc::new(Slot {
            session: ctx.session().id.clone(),
            conn_id: input.conn_id.clone(),
            person: person.clone(),
            file: Ready {
                path: path.clone(),
                name: name.to_owned(),
                media_type,
                size: input.size,
            },
            state: tokio::sync::Mutex::new(State {
                out: None,
                received: 0,
                next_index: 0,
                sha: Sha256::new(),
                last_used: Instant::now(),
                done: false,
            }),
        });
        {
            let mut map = self.uploads.lock();
            let held: u64 = map
                .values()
                .filter(|s| s.person == person)
                .map(|s| s.file.size)
                .sum();
            if held + input.size > self.uploads.max_person {
                return Err(ToolError::new(
                    crate::core::ToolErrorKind::Conflict,
                    TOOL,
                    format!(
                        "your files on the server would pass {} MiB: remove one from a request \
                         or wait for it to go",
                        self.uploads.max_person >> 20
                    ),
                )
                .into());
            }
            map.insert(upload_id.clone(), Arc::clone(&slot));
        }
        let mut open = tokio::fs::OpenOptions::new();
        open.write(true).create_new(true);
        #[cfg(unix)]
        open.mode(0o600);
        match open.open(&path).await {
            Ok(file) => slot.state.lock().await.out = Some(file),
            Err(e) => {
                self.uploads.forget(&upload_id);
                return Err(ToolError::new(
                    crate::core::ToolErrorKind::Remote,
                    TOOL,
                    format!("the server cannot keep the file: {e}"),
                )
                .into());
            }
        }
        expire(
            Arc::downgrade(&self.uploads),
            upload_id.clone(),
            self.uploads.idle,
        );
        Ok(ApiUploadStartOutput {
            upload_id,
            part_bytes: PART_BYTES as u32,
        })
    }

    /// Writes one part, in order. A failed write ends the upload.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write)]
    async fn part(&self, ctx: Ctx, input: ApiUploadPartInput) -> ToolResult<ApiUploadPartOutput> {
        let slot = self.uploads.slot(&ctx, &input.conn_id, &input.upload_id)?;
        let mut state = slot.state.lock().await;
        state.last_used = Instant::now();
        if state.done {
            return Err(ToolError::invalid(TOOL, "uploadId", "the upload is finished").into());
        }
        if input.index != state.next_index {
            return Err(ToolError::invalid(
                TOOL,
                "index",
                format!("part {} comes next, not {}", state.next_index, input.index),
            )
            .into());
        }
        let data = BASE64
            .decode(input.data.as_bytes())
            .map_err(|e| ToolError::invalid(TOOL, "data", format!("not valid base64: {e}")))?;
        if data.is_empty() || data.len() > PART_BYTES {
            return Err(ToolError::invalid(
                TOOL,
                "data",
                format!("a part is 1 byte to {PART_BYTES} bytes"),
            )
            .into());
        }
        if state.received + data.len() as u64 > slot.file.size {
            return Err(ToolError::invalid(
                TOOL,
                "data",
                format!(
                    "the parts pass the size given at the start ({} bytes)",
                    slot.file.size
                ),
            )
            .into());
        }
        let Some(out) = state.out.as_mut() else {
            return Err(ended("uploadId").into());
        };
        if let Err(e) = out.write_all(&data).await {
            drop(state);
            self.uploads.forget(&input.upload_id);
            return Err(ToolError::new(
                crate::core::ToolErrorKind::Remote,
                TOOL,
                format!("the server cannot keep the file: {e}"),
            )
            .into());
        }
        state.sha.update(&data);
        state.received += data.len() as u64;
        state.next_index += 1;
        Ok(ApiUploadPartOutput {
            received: state.received,
        })
    }

    /// Ends the upload once every byte is in; the file is then ready for a send.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write)]
    async fn finish(
        &self,
        ctx: Ctx,
        input: ApiUploadFinishInput,
    ) -> ToolResult<ApiUploadFinishOutput> {
        let slot = self.uploads.slot(&ctx, &input.conn_id, &input.upload_id)?;
        let mut state = slot.state.lock().await;
        state.last_used = Instant::now();
        if !state.done {
            if state.received != slot.file.size {
                return Err(ToolError::invalid(
                    TOOL,
                    "uploadId",
                    format!("{} of {} bytes arrived", state.received, slot.file.size),
                )
                .into());
            }
            if let Some(expected) = input.sha256.as_deref().filter(|s| !s.trim().is_empty()) {
                let hex: String = state
                    .sha
                    .clone()
                    .finalize()
                    .iter()
                    .map(|b| format!("{b:02x}"))
                    .collect();
                if !expected.trim().eq_ignore_ascii_case(&hex) {
                    drop(state);
                    self.uploads.forget(&input.upload_id);
                    return Err(ToolError::invalid(
                        TOOL,
                        "sha256",
                        "the bytes received do not have this SHA-256; the file was removed",
                    )
                    .into());
                }
            }
            if let Some(mut out) = state.out.take()
                && let Err(e) = out.flush().await
            {
                drop(state);
                self.uploads.forget(&input.upload_id);
                return Err(ToolError::new(
                    crate::core::ToolErrorKind::Remote,
                    TOOL,
                    format!("the server cannot keep the file: {e}"),
                )
                .into());
            }
            state.done = true;
        }
        Ok(ApiUploadFinishOutput {
            upload_id: input.upload_id,
            file_name: slot.file.name.clone(),
            size: slot.file.size,
            media_type: slot.file.media_type.clone(),
        })
    }

    /// Removes the file, finished or not.
    #[rpc::mutation(perm = "api.write", risk = Risk::Write)]
    async fn abort(&self, ctx: Ctx, input: ApiUploadIdInput) -> ToolResult<Empty> {
        if self
            .uploads
            .slot(&ctx, &input.conn_id, &input.upload_id)
            .is_ok()
        {
            self.uploads.forget(&input.upload_id);
        }
        Ok(Empty {})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_name_cannot_add_a_part_header() {
        assert_eq!(
            safe_name("a\"b\\c\r\nContent-Type: x"),
            "a_b_c__Content-Type: x"
        );
    }
}
