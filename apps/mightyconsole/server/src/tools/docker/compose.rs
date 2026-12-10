//! `docker.compose.*` (DOC-21 §10.5, Open questions 115, 116, 118, 119; TSK-245): the host's
//! Compose projects, Down, Clean up and the projects the server remembers. Everything goes
//! through the Docker API by the label `com.docker.compose.project`, so it works on every
//! connection kind (SSH, socket, TCP); no command runs on the host.
//!
//! - **Down** (`docker compose down` without options): stops and removes the project's
//!   containers, then the networks labelled with it. Volumes and images stay. Before anything is
//!   removed the server remembers the project (its labels and the images its containers used):
//!   once the containers are gone, nothing on the host names it. If that record cannot be
//!   written, Down removes nothing.
//! - **Clean up**: what carries the project's label (stopped containers, volumes, networks,
//!   built images) or was an image of its containers (now, or remembered), when nothing uses it.
//!   A preview first ([`plan`], a Read query of its own, as Kafka's offsets reset, Open question
//!   111 a), then the run with the items the person kept ticked. The run computes the plan again
//!   and removes only what is in it then: an item the client names that is not (another
//!   project's, the host's, or one a container now uses) is refused, never removed. Never a prune
//!   of the whole host.
//! - Both are Destructive (`docker.destroy`) with DOC-25's typed confirmation of the project's
//!   name (`authz::confirm::SUBJECTS`), and the audit entry names what was removed.
//! - **Forget** (`docker.write`) drops a remembered project.

use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use std::time::Duration;

use ambidex::{BinarySink, Ctx, rpc};
use hyper::Method;
use schemars::JsonSchema;
use security_types::ProfileTarget;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use ts_rs::TS;

use super::containers::{
    CONFIG_FILES_LABEL, ContainerRow, ENV_FILE_LABEL, PROJECT_LABEL, SERVICE_LABEL,
    WORKING_DIR_LABEL, container_row, each, labels, non_empty, strings, text,
};
use super::events::{ComposeProject, projects};
use super::resources::{MAX_ITEMS, image_ref, name_ref, volume_sizes};
use super::{DockerClient, DockerConnIdInput, TOOL};
use crate::audit::Note;
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult};
use crate::store::compose::RememberedProject;

/// How long Down gives each container to stop before Docker kills it (`docker compose down`).
pub const STOP_TIMEOUT_SEC: u32 = 10;

/// The longest project name taken.
pub const MAX_PROJECT_CHARS: usize = 255;

// ---- Wire types -------------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeProjectInput {
    pub conn_id: String,
    pub project: String,
}

/// What happened to one container, volume, network or image.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeItemResult {
    /// A container's or network's id, a volume's name, an image's id.
    pub id: String,
    /// A container's, volume's or network's name; an image's first tag (empty when it has none).
    pub name: String,
    /// Bytes, when known.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size: Option<u64>,
    /// Why it was not removed: Docker's reason, or why it is not the project's to remove; absent
    /// when it was removed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
    /// Containers that use it, when that is why it stayed.
    pub used_by: Vec<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeDownOutput {
    pub containers: Vec<ComposeItemResult>,
    pub networks: Vec<ComposeItemResult>,
    /// The project's volumes, which Down keeps.
    pub volumes_kept: Vec<String>,
    /// Where the project came from, as remembered before anything was removed.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub working_dir: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub config_files: Option<String>,
}

/// Why an item is the project's.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum CleanupBy {
    /// It carries `com.docker.compose.project`.
    Label,
    /// One of the project's containers was made from it (an image carries no Compose label).
    Container,
    /// The server remembered it as an image of the project's containers.
    Remembered,
}

/// One thing Clean up would remove, or keeps.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CleanupItem {
    /// A container's or network's id, a volume's name, an image's id.
    pub id: String,
    /// A container's, volume's or network's name; an image's first tag (empty when it has none).
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub size: Option<u64>,
    /// A container's status line (`Exited (0) 2 days ago`).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub status: Option<String>,
    /// An image's tags.
    pub tags: Vec<String>,
    /// A volume without a name of its own, an image without a tag.
    pub anonymous: bool,
    pub by: CleanupBy,
    /// Containers outside the clean up that use it: it is kept, and cannot be ticked.
    pub kept_by: Vec<String>,
}

/// How many of the project's items its running containers use: counted, not listed.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CleanupInUse {
    pub volumes: u32,
    pub images: u32,
    pub networks: u32,
}

/// `docker.compose.cleanupPreview`: what Clean up would remove, each kind by name.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CleanupPlan {
    pub containers: Vec<CleanupItem>,
    pub volumes: Vec<CleanupItem>,
    pub networks: Vec<CleanupItem>,
    pub images: Vec<CleanupItem>,
    pub in_use: CleanupInUse,
    /// The project's containers that are not stopped (running, restarting, paused).
    pub running: u32,
}

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeCleanupInput {
    pub conn_id: String,
    pub project: String,
    /// The ids, names and image ids of the preview that stay ticked.
    pub containers: Vec<String>,
    pub volumes: Vec<String>,
    pub networks: Vec<String>,
    pub images: Vec<String>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComposeCleanupOutput {
    pub containers: Vec<ComposeItemResult>,
    pub volumes: Vec<ComposeItemResult>,
    pub networks: Vec<ComposeItemResult>,
    pub images: Vec<ComposeItemResult>,
    /// The sizes of what was removed, added up (an image's shared layers counted with it).
    pub freed: u64,
}

// ---- Reading Docker's answers -----------------------------------------------------------------

/// A Compose project's name as Compose makes it: lower-case letters, digits, `_` and `-`,
/// starting with a letter or a digit.
pub fn project_name<'a>(field: &str, value: &'a str) -> Result<&'a str, ToolError> {
    let ok = !value.is_empty()
        && value.len() <= MAX_PROJECT_CHARS
        && value
            .bytes()
            .next()
            .is_some_and(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
        && value
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'_' | b'-'));
    if ok {
        Ok(value)
    } else {
        Err(ToolError::invalid(
            TOOL,
            field,
            "a Compose project name: lower-case letters, digits, '_' and '-'",
        ))
    }
}

/// `?filters={"label":["com.docker.compose.project=<project>"]}`, URL-encoded.
pub fn label_filter(project: &str) -> String {
    let filters = json!({ "label": [format!("{PROJECT_LABEL}={project}")] }).to_string();
    let encoded: String = url::form_urlencoded::byte_serialize(filters.as_bytes()).collect();
    format!("?filters={encoded}")
}

/// What the server remembers of each project in `rows` (its time is set by the store).
pub fn observe(rows: &[ContainerRow]) -> Vec<RememberedProject> {
    let mut by: BTreeMap<&str, (RememberedProject, HashSet<&str>)> = BTreeMap::new();
    for row in rows {
        // Only a name Compose makes: anything else could never be forgotten or confirmed.
        let Some(project) = row
            .project
            .as_deref()
            .filter(|p| project_name("project", p).is_ok())
        else {
            continue;
        };
        let (r, services) = by.entry(project).or_insert_with(|| {
            (
                RememberedProject {
                    project: project.to_owned(),
                    ..RememberedProject::default()
                },
                HashSet::new(),
            )
        });
        let label = |key: &str| row.labels.get(key).filter(|v| !v.is_empty()).cloned();
        r.working_dir = r.working_dir.take().or_else(|| label(WORKING_DIR_LABEL));
        r.config_files = r.config_files.take().or_else(|| label(CONFIG_FILES_LABEL));
        r.env_files = r.env_files.take().or_else(|| label(ENV_FILE_LABEL));
        if !row.image_id.is_empty() && !r.image_ids.contains(&row.image_id) {
            r.image_ids.push(row.image_id.clone());
        }
        r.containers += 1;
        if let Some(service) = row.labels.get(SERVICE_LABEL) {
            services.insert(service);
        }
    }
    by.into_values()
        .map(|(mut r, services)| {
            r.services = u32::try_from(services.len()).unwrap_or(u32::MAX);
            r
        })
        .collect()
}

/// The live projects of the host with the remembered ones that have no container left (Down).
pub fn with_remembered(
    mut live: Vec<ComposeProject>,
    remembered: Vec<RememberedProject>,
) -> Vec<ComposeProject> {
    for r in remembered {
        if let Some(p) = live.iter_mut().find(|p| p.project == r.project) {
            p.last_seen_ms = Some(r.last_seen_ms);
            continue;
        }
        live.push(ComposeProject {
            project: r.project,
            working_dir: r.working_dir,
            config_files: r.config_files,
            env_files: r.env_files,
            services: Vec::new(),
            down: true,
            last_seen_ms: Some(r.last_seen_ms),
            last_containers: Some(r.containers),
            last_services: Some(r.services),
        });
    }
    live.sort_by(|a, b| a.project.cmp(&b.project));
    live
}

fn is_stopped(state: &str) -> bool {
    matches!(state, "exited" | "created" | "dead")
}

fn container_name(c: &Value) -> String {
    strings(c.get("Names"))
        .first()
        .map(|n| n.trim_start_matches('/').to_owned())
        .unwrap_or_else(|| text(c, "Id"))
}

/// A container that uses something: whether it is one of the project's own that keep running.
struct User {
    name: String,
    project_running: bool,
}

#[derive(Default)]
struct Users {
    images: HashMap<String, Vec<User>>,
    volumes: HashMap<String, Vec<User>>,
    networks: HashMap<String, Vec<User>>,
}

enum Place {
    /// A running container of the project uses it: counted, not listed.
    InUse,
    Kept(Vec<String>),
    Free,
}

fn place(users: Option<&Vec<User>>) -> Place {
    let users = users.map(Vec::as_slice).unwrap_or_default();
    if users.iter().any(|u| u.project_running) {
        return Place::InUse;
    }
    let mut names: Vec<String> = users.iter().map(|u| u.name.clone()).collect();
    names.sort();
    names.dedup();
    if names.is_empty() {
        Place::Free
    } else {
        Place::Kept(names)
    }
}

/// The host as Clean up reads it: every container (stopped ones too), volume, network and image.
pub struct Host<'a> {
    pub containers: &'a [Value],
    pub volumes: &'a [Value],
    pub networks: &'a [Value],
    pub images: &'a [Value],
    pub volume_sizes: &'a HashMap<String, u64>,
}

fn of_project(item: &Value, project: &str) -> bool {
    labels(item.get("Labels"))
        .get(PROJECT_LABEL)
        .is_some_and(|p| p == project)
}

fn anonymous_volume(name: &str) -> bool {
    name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit())
}

/// What Clean up of `project` would remove on `host`, and what it keeps (DOC-21 Open question
/// 115): the project's stopped containers; its labelled volumes and networks; its built images
/// and the images of its containers, now or `remembered`. An item a running container of the
/// project uses is counted, not listed; one any other container uses (outside the stopped
/// containers removed) is listed as kept.
pub fn plan(project: &str, host: &Host<'_>, remembered: &[String]) -> CleanupPlan {
    let mut out = CleanupPlan::default();
    let mine: Vec<&Value> = host
        .containers
        .iter()
        .filter(|c| of_project(c, project))
        .collect();
    let removed: HashSet<String> = mine
        .iter()
        .filter(|c| is_stopped(&text(c, "State")))
        .map(|c| text(c, "Id"))
        .collect();
    let mut users = Users::default();
    for c in host.containers {
        if removed.contains(&text(c, "Id")) {
            continue;
        }
        let user = || User {
            name: container_name(c),
            project_running: of_project(c, project),
        };
        if let Some(image) = non_empty(c, "ImageID") {
            users.images.entry(image).or_default().push(user());
        }
        for m in c
            .get("Mounts")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
        {
            if text(m, "Type") == "volume"
                && let Some(volume) = non_empty(m, "Name")
            {
                users.volumes.entry(volume).or_default().push(user());
            }
        }
        let networks = c
            .pointer("/NetworkSettings/Networks")
            .and_then(Value::as_object);
        for (name, n) in networks.into_iter().flatten() {
            users.networks.entry(name.clone()).or_default().push(user());
            if let Some(id) = non_empty(n, "NetworkID") {
                users.networks.entry(id).or_default().push(user());
            }
        }
    }
    let item = |id: String, name: String, by: CleanupBy| CleanupItem {
        id,
        name,
        size: None,
        status: None,
        tags: Vec::new(),
        anonymous: false,
        by,
        kept_by: Vec::new(),
    };

    for c in &mine {
        let state = text(c, "State");
        if is_stopped(&state) {
            out.containers.push(CleanupItem {
                status: non_empty(c, "Status"),
                ..item(text(c, "Id"), container_name(c), CleanupBy::Label)
            });
        } else {
            out.running += 1;
        }
    }

    for v in host.volumes.iter().filter(|v| of_project(v, project)) {
        let name = text(v, "Name");
        let row = CleanupItem {
            size: host.volume_sizes.get(&name).copied(),
            anonymous: anonymous_volume(&name),
            ..item(name.clone(), name.clone(), CleanupBy::Label)
        };
        match place(users.volumes.get(&name)) {
            Place::InUse => out.in_use.volumes += 1,
            Place::Kept(names) => out.volumes.push(CleanupItem {
                kept_by: names,
                ..row
            }),
            Place::Free => out.volumes.push(row),
        }
    }

    for n in host.networks.iter().filter(|n| of_project(n, project)) {
        let (id, name) = (text(n, "Id"), text(n, "Name"));
        let mut in_use = false;
        let mut kept = Vec::new();
        for key in [&id, &name] {
            match place(users.networks.get(key)) {
                Place::InUse => in_use = true,
                Place::Kept(names) => kept.extend(names),
                Place::Free => {}
            }
        }
        if in_use {
            out.in_use.networks += 1;
            continue;
        }
        kept.sort();
        kept.dedup();
        out.networks.push(CleanupItem {
            kept_by: kept,
            ..item(id, name, CleanupBy::Label)
        });
    }

    let of_containers: HashSet<String> = mine
        .iter()
        .filter_map(|c| non_empty(c, "ImageID"))
        .collect();
    for i in host.images {
        let id = text(i, "Id");
        let by = if of_project(i, project) {
            CleanupBy::Label
        } else if of_containers.contains(&id) {
            CleanupBy::Container
        } else if remembered.contains(&id) {
            CleanupBy::Remembered
        } else {
            continue;
        };
        let tags: Vec<String> = strings(i.get("RepoTags"))
            .into_iter()
            .filter(|t| !t.starts_with("<none>"))
            .collect();
        let row = CleanupItem {
            size: i.get("Size").and_then(Value::as_u64),
            anonymous: tags.is_empty(),
            name: tags.first().cloned().unwrap_or_default(),
            tags,
            ..item(id.clone(), String::new(), by)
        };
        match place(users.images.get(&id)) {
            Place::InUse => out.in_use.images += 1,
            Place::Kept(names) => out.images.push(CleanupItem {
                kept_by: names,
                ..row
            }),
            Place::Free => out.images.push(row),
        }
    }

    for list in [
        &mut out.containers,
        &mut out.volumes,
        &mut out.networks,
        &mut out.images,
    ] {
        list.sort_by(|a, b| (&a.name, &a.id).cmp(&(&b.name, &b.id)));
    }
    out
}

/// The items of `planned` that `requested` names and Clean up may remove; the others come back
/// as refusals, never removed.
pub fn pick<'a>(
    project: &str,
    planned: &'a [CleanupItem],
    requested: &[String],
) -> (Vec<&'a CleanupItem>, Vec<ComposeItemResult>) {
    let mut go = Vec::new();
    let mut refused = Vec::new();
    let mut seen = HashSet::new();
    for id in requested {
        if !seen.insert(id.as_str()) {
            continue;
        }
        match planned.iter().find(|i| &i.id == id) {
            Some(i) if i.kept_by.is_empty() => go.push(i),
            Some(i) => refused.push(ComposeItemResult {
                id: i.id.clone(),
                name: i.name.clone(),
                size: i.size,
                error: Some(format!("kept: {} uses it", i.kept_by.join(", "))),
                used_by: i.kept_by.clone(),
            }),
            None => refused.push(ComposeItemResult {
                id: id.clone(),
                name: String::new(),
                size: None,
                error: Some(format!(
                    "not part of {project}'s clean up: it does not carry the project's label, \
                     or a running container of the project uses it"
                )),
                used_by: Vec::new(),
            }),
        }
    }
    (go, refused)
}

/// The audit fields for removed names (DOC-21 Open question 119): their names while they fit in
/// one value, and always their count.
fn name_notes(
    notes: &mut Vec<Note>,
    key: &'static str,
    count_key: &'static str,
    done: &[ComposeItemResult],
) {
    let names: Vec<&str> = done
        .iter()
        .filter(|r| r.error.is_none())
        .map(|r| {
            if r.name.is_empty() {
                r.id.as_str()
            } else {
                r.name.as_str()
            }
        })
        .collect();
    let text = names.join(",");
    if !names.is_empty() && text.len() <= security_types::AuditDetail::MAX_VALUE_BYTES {
        notes.push((key, text));
    }
    notes.push((count_key, names.len().to_string()));
}

// ---- Procedures -------------------------------------------------------------------------------

fn client(hub: &Hub, ctx: &Ctx, conn_id: &str) -> Result<Arc<DockerClient>, ToolError> {
    Ok(hub
        .get::<DockerClient>(&ctx.session().id, TOOL, conn_id)?
        .value)
}

/// The stored connection (profile) a handle was opened with: the key of what is remembered.
fn connection_of(hub: &Hub, ctx: &Ctx, conn_id: &str) -> Option<String> {
    let (_, target) = hub.handle_target(&ctx.session().id, conn_id)?;
    ProfileTarget::of(&target).map(|p| p.profile.to_owned())
}

async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ambidex_axum::accounts::StoreError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| e.to_string())
        .and_then(|r| r.map_err(|e| e.0))
        .map_err(|e| {
            ToolError::new(
                ToolErrorKind::Remote,
                TOOL,
                format!("the server's store did not answer: {e}"),
            )
        })
}

/// The image ids remembered for `project` on the handle's connection; none without a store.
async fn remembered_images(hub: &Hub, ctx: &Ctx, conn_id: &str, project: &str) -> Vec<String> {
    let (Some(store), Some(conn)) = (hub.store(), connection_of(hub, ctx, conn_id)) else {
        return Vec::new();
    };
    let project = project.to_owned();
    blocking(move || store.compose_projects(&conn))
        .await
        .unwrap_or_default()
        .into_iter()
        .find(|r| r.project == project)
        .map(|r| r.image_ids)
        .unwrap_or_default()
}

async fn host_for_cleanup(
    client: &DockerClient,
) -> Result<
    (
        Vec<Value>,
        Vec<Value>,
        Vec<Value>,
        Vec<Value>,
        HashMap<String, u64>,
    ),
    ToolError,
> {
    let (containers, volumes, networks, images, df) = tokio::join!(
        client
            .engine
            .get::<Vec<Value>>("/containers/json?all=1", "engine"),
        client.engine.get::<Value>("/volumes", "engine"),
        client.engine.get::<Vec<Value>>("/networks", "engine"),
        client.engine.get::<Vec<Value>>("/images/json", "engine"),
        client
            .engine
            .get::<Value>("/system/df?type=volume", "engine"),
    );
    let volumes = volumes?
        .get("Volumes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let sizes = df.map(|df| volume_sizes(&df)).unwrap_or_default();
    Ok((containers?, volumes, networks?, images?, sizes))
}

fn result_of(item: &CleanupItem, error: Option<String>) -> ComposeItemResult {
    ComposeItemResult {
        id: item.id.clone(),
        name: item.name.clone(),
        size: item.size,
        error,
        used_by: Vec::new(),
    }
}

/// The items whose id may go into a path; each other one gets a refusal in `results`.
fn sendable<'a>(
    items: Vec<&'a CleanupItem>,
    results: &mut Vec<ComposeItemResult>,
    ok: impl Fn(&str) -> bool,
) -> Vec<&'a CleanupItem> {
    let (go, not): (Vec<_>, Vec<_>) = items.into_iter().partition(|i| ok(&i.id));
    results.extend(not.into_iter().map(|i| {
        result_of(
            i,
            Some(format!(
                "{} is not a name this server sends to Docker",
                i.id
            )),
        )
    }));
    go
}

/// Removes `items` with `DELETE <path(id)>`, all at once; one result each.
async fn remove_each(
    client: &DockerClient,
    items: &[&CleanupItem],
    path: impl Fn(&str) -> String,
    resource: &str,
) -> Vec<ComposeItemResult> {
    let ids: Vec<&str> = items.iter().map(|i| i.id.as_str()).collect();
    let done = each(
        client,
        &ids,
        Method::DELETE,
        path,
        resource,
        Duration::from_secs(90),
    )
    .await;
    items
        .iter()
        .zip(done)
        .map(|(i, r)| result_of(i, r.error))
        .collect()
}

/// The containers a network has attached, by name (why Docker refused to remove it).
async fn attached(client: &DockerClient, id: &str) -> Vec<String> {
    let Ok(n) = client
        .engine
        .get::<Value>(&format!("/networks/{id}"), "network")
        .await
    else {
        return Vec::new();
    };
    let mut names: Vec<String> = n
        .get("Containers")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .filter_map(|(_, c)| non_empty(c, "Name"))
        .collect();
    names.sort();
    names
}

pub struct DockerComposeApi(pub Arc<Hub>);

#[rpc::router(namespace = "docker.compose")]
impl DockerComposeApi {
    /// The Compose projects of the host's containers, stopped ones too, and the remembered ones
    /// with no container left (`down`). Listing remembers the projects seen (DOC-21 Open
    /// question 118); when the server's store cannot, the list answers without them.
    #[rpc::query(perm = "docker.read", risk = Risk::Read)]
    async fn projects(
        &self,
        ctx: Ctx,
        input: DockerConnIdInput,
    ) -> ToolResult<Vec<ComposeProject>> {
        let client = client(&self.0, &ctx, &input.conn_id)?;
        let rows = super::containers::list(&client, true).await?;
        let live = projects(&rows);
        let (Some(store), Some(conn)) =
            (self.0.store(), connection_of(&self.0, &ctx, &input.conn_id))
        else {
            return Ok(live);
        };
        let seen = observe(&rows);
        let now = self.0.clock().now_unix_ms();
        let remembered = blocking(move || {
            store.remember_compose(&conn, &seen, now)?;
            store.compose_projects(&conn)
        })
        .await
        .unwrap_or_default();
        Ok(with_remembered(live, remembered))
    }

    /// `docker compose down`: remembers the project, then stops (10 s each) and removes its
    /// containers, then removes the networks labelled with it. Volumes and images stay. One
    /// result per container and network, with Docker's reason when it refused.
    #[rpc::mutation(
        perm = "docker.destroy",
        risk = Risk::Destructive,
        timeout_default = "5m"
    )]
    async fn down(&self, ctx: Ctx, input: ComposeProjectInput) -> ToolResult<ComposeDownOutput> {
        let client = client(&self.0, &ctx, &input.conn_id)?;
        let project = project_name("project", &input.project)?;
        let filter = label_filter(project);
        let (containers_path, networks_path, volumes_path) = (
            format!("/containers/json?all=1&{}", &filter[1..]),
            format!("/networks{filter}"),
            format!("/volumes{filter}"),
        );
        let (containers, networks, volumes) = tokio::try_join!(
            client.engine.get::<Vec<Value>>(&containers_path, "engine"),
            client.engine.get::<Vec<Value>>(&networks_path, "engine"),
            client.engine.get::<Value>(&volumes_path, "engine"),
        )?;
        // Docker's filter is trusted no further than the label itself.
        let rows: Vec<ContainerRow> = containers
            .iter()
            .filter(|c| of_project(c, project))
            .map(container_row)
            .collect();
        let networks: Vec<&Value> = networks.iter().filter(|n| of_project(n, project)).collect();
        if rows.is_empty() && networks.is_empty() {
            return Err(ToolError::not_found(
                TOOL,
                "project",
                format!("no container or network on this host carries the project {project}"),
            )
            .into());
        }

        // Remember first: once the containers are gone, nothing on the host names the project.
        let seen = observe(&rows);
        let remembered = seen.first().cloned();
        if !seen.is_empty() {
            let store = self.0.store().ok_or_else(|| {
                ToolError::new(ToolErrorKind::Remote, TOOL, "this server keeps no store")
            })?;
            let conn = connection_of(&self.0, &ctx, &input.conn_id)
                .ok_or_else(|| ToolError::connection_gone(TOOL))?;
            let now = self.0.clock().now_unix_ms();
            blocking(move || store.remember_compose(&conn, &seen, now))
                .await
                .map_err(|e| {
                    ToolError::new(
                        ToolErrorKind::Remote,
                        TOOL,
                        format!("{}; nothing was removed", e.message),
                    )
                })?;
        }

        let ids: Vec<&str> = rows.iter().map(|r| r.id.as_str()).collect();
        let stop_limit = Duration::from_secs(u64::from(STOP_TIMEOUT_SEC) + 30);
        let stopped = each(
            &client,
            &ids,
            Method::POST,
            |id| format!("/containers/{id}/stop?t={STOP_TIMEOUT_SEC}"),
            "container",
            stop_limit,
        )
        .await;
        let mut results: Vec<ComposeItemResult> = Vec::with_capacity(rows.len());
        let mut to_remove: Vec<&str> = Vec::new();
        for (row, s) in rows.iter().zip(&stopped) {
            match &s.error {
                None => to_remove.push(row.id.as_str()),
                Some(e) => results.push(ComposeItemResult {
                    id: row.id.clone(),
                    name: row.name.clone(),
                    size: None,
                    error: Some(e.clone()),
                    used_by: Vec::new(),
                }),
            }
        }
        // `force` only for one that restarted meanwhile; `v=0` keeps the anonymous volumes, as
        // Compose does without `--volumes`.
        let removed = each(
            &client,
            &to_remove,
            Method::DELETE,
            |id| format!("/containers/{id}?v=0&force=1"),
            "container",
            Duration::from_secs(60),
        )
        .await;
        for r in removed {
            let name = rows
                .iter()
                .find(|row| row.id == r.id)
                .map(|row| row.name.clone())
                .unwrap_or_default();
            results.push(ComposeItemResult {
                id: r.id,
                name,
                size: None,
                error: r.error,
                used_by: Vec::new(),
            });
        }
        results.sort_by(|a, b| a.name.cmp(&b.name));

        let mut network_results = Vec::with_capacity(networks.len());
        for n in networks {
            let (id, name) = (text(n, "Id"), text(n, "Name"));
            let Ok(id_ref) = name_ref("id", &id, "network") else {
                continue;
            };
            let error = client
                .engine
                .act(
                    Method::DELETE,
                    &format!("/networks/{id_ref}"),
                    "network",
                    Duration::from_secs(60),
                )
                .await
                .err()
                .map(|e| e.message);
            let used_by = if error.is_some() {
                attached(&client, id_ref).await
            } else {
                Vec::new()
            };
            network_results.push(ComposeItemResult {
                id,
                name,
                size: None,
                error,
                used_by,
            });
        }

        let mut volumes_kept: Vec<String> = volumes
            .get("Volumes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter(|v| of_project(v, project))
            .map(|v| text(v, "Name"))
            .collect();
        volumes_kept.sort();

        let mut notes: Vec<Note> = vec![("project", project.to_owned())];
        name_notes(&mut notes, "containers", "containers_count", &results);
        name_notes(&mut notes, "networks", "networks_count", &network_results);
        self.0.audit_notes().add(&ctx, notes);

        Ok(ComposeDownOutput {
            containers: results,
            networks: network_results,
            volumes_kept,
            working_dir: remembered.as_ref().and_then(|r| r.working_dir.clone()),
            config_files: remembered.and_then(|r| r.config_files),
        })
    }

    /// What Clean up of the project would remove, and what it keeps and why: its stopped
    /// containers, its volumes and networks, its built images and the images its containers
    /// used, when nothing running uses them. Removes nothing.
    #[rpc::query(
        name = "cleanupPreview",
        perm = "docker.read",
        risk = Risk::Read,
        timeout_default = "2m"
    )]
    async fn cleanup_preview(
        &self,
        ctx: Ctx,
        input: ComposeProjectInput,
    ) -> ToolResult<CleanupPlan> {
        let client = client(&self.0, &ctx, &input.conn_id)?;
        let project = project_name("project", &input.project)?;
        let remembered = remembered_images(&self.0, &ctx, &input.conn_id, project).await;
        let (containers, volumes, networks, images, sizes) = host_for_cleanup(&client).await?;
        Ok(plan(
            project,
            &Host {
                containers: &containers,
                volumes: &volumes,
                networks: &networks,
                images: &images,
                volume_sizes: &sizes,
            },
            &remembered,
        ))
    }

    /// Removes what the preview listed and the person kept ticked: stopped containers, then
    /// volumes, networks and images. The plan is computed again first; an item not in it now
    /// is refused and stays. One result per item.
    #[rpc::mutation(
        perm = "docker.destroy",
        risk = Risk::Destructive,
        timeout_default = "5m"
    )]
    async fn cleanup(
        &self,
        ctx: Ctx,
        input: ComposeCleanupInput,
    ) -> ToolResult<ComposeCleanupOutput> {
        let client = client(&self.0, &ctx, &input.conn_id)?;
        let project = project_name("project", &input.project)?;
        let total = input.containers.len()
            + input.volumes.len()
            + input.networks.len()
            + input.images.len();
        if total == 0 {
            return Err(
                ToolError::invalid(TOOL, "project", "tick at least one item to remove").into(),
            );
        }
        if total > MAX_ITEMS {
            return Err(ToolError::invalid(
                TOOL,
                "project",
                format!("at most {MAX_ITEMS} items at once"),
            )
            .into());
        }
        let remembered = remembered_images(&self.0, &ctx, &input.conn_id, project).await;
        let (containers, volumes, networks, images, sizes) = host_for_cleanup(&client).await?;
        let planned = plan(
            project,
            &Host {
                containers: &containers,
                volumes: &volumes,
                networks: &networks,
                images: &images,
                volume_sizes: &sizes,
            },
            &remembered,
        );

        // Stopped containers first: a volume, network or image they use goes after them.
        let (go, mut container_results) = pick(project, &planned.containers, &input.containers);
        let go = sendable(go, &mut container_results, |id| {
            !id.is_empty() && id.bytes().all(|b| b.is_ascii_hexdigit())
        });
        container_results.extend(
            remove_each(
                &client,
                &go,
                |id| format!("/containers/{id}?v=0"),
                "container",
            )
            .await,
        );

        let (go, mut volume_results) = pick(project, &planned.volumes, &input.volumes);
        let go = sendable(go, &mut volume_results, |id| {
            name_ref("volumes", id, "volume").is_ok()
        });
        volume_results
            .extend(remove_each(&client, &go, |name| format!("/volumes/{name}"), "volume").await);

        let (go, mut network_results) = pick(project, &planned.networks, &input.networks);
        let go = sendable(go, &mut network_results, |id| {
            name_ref("networks", id, "network").is_ok()
        });
        network_results
            .extend(remove_each(&client, &go, |id| format!("/networks/{id}"), "network").await);

        // An image goes by its tags, the last one removing it, so another repository's tag is
        // never forced off; an untagged one by its id. Without `force`, Docker refuses one a
        // container started meanwhile uses.
        let (go, mut image_results) = pick(project, &planned.images, &input.images);
        for i in go {
            let refs: Vec<&str> = if i.tags.is_empty() {
                vec![i.id.as_str()]
            } else {
                i.tags.iter().map(String::as_str).collect()
            };
            let mut error = None;
            for r in refs {
                let Ok(r) = image_ref("images", r) else {
                    error = Some(format!("{r} is not an image reference this server sends"));
                    break;
                };
                if let Err(e) = client
                    .engine
                    .call::<Value>(Method::DELETE, &format!("/images/{r}"), None, "image")
                    .await
                {
                    error = Some(e.message);
                    break;
                }
            }
            image_results.push(result_of(i, error));
        }

        let freed = [
            &container_results,
            &volume_results,
            &network_results,
            &image_results,
        ]
        .into_iter()
        .flatten()
        .filter(|r| r.error.is_none())
        .filter_map(|r| r.size)
        .sum();
        let mut notes: Vec<Note> = vec![("project", project.to_owned())];
        name_notes(
            &mut notes,
            "containers",
            "containers_count",
            &container_results,
        );
        name_notes(&mut notes, "volumes", "volumes_count", &volume_results);
        name_notes(&mut notes, "networks", "networks_count", &network_results);
        name_notes(&mut notes, "images", "images_count", &image_results);
        self.0.audit_notes().add(&ctx, notes);

        Ok(ComposeCleanupOutput {
            containers: container_results,
            volumes: volume_results,
            networks: network_results,
            images: image_results,
            freed,
        })
    }

    /// The values, the checks and the command of Up (DOC-21 Open question 117; see
    /// [`super::compose_up`]): what the dialog shows. The checks run commands on the host (`docker
    /// compose version`, `test -f`), so this needs `docker.compose.up` too. Over SSH only.
    #[rpc::query(
        name = "upCheck",
        perm = "docker.compose.up",
        risk = Risk::Read,
        audit = "always",
        timeout_default = "2m"
    )]
    async fn up_check(
        &self,
        ctx: Ctx,
        input: ComposeProjectInput,
    ) -> ToolResult<super::compose_up::ComposeUpCheck> {
        super::compose_up::up_check(&self.0, &ctx, &input.conn_id, &input.project).await
    }

    /// `docker --host … compose up --detach --no-build` on the host as the SSH login, after the
    /// checks again, with
    /// its output as `jsonl` lines ([`super::compose_up::ComposeUpLine`]). The command goes on
    /// when the call ends; the server waits for it at most 30 minutes (Open question 119).
    #[rpc::stream(
        perm = "docker.compose.up",
        risk = Risk::Write,
        timeout_default = "31m",
        timeout_max = "31m"
    )]
    async fn up(
        &self,
        ctx: Ctx,
        input: super::compose_up::ComposeUpInput,
        sink: BinarySink,
    ) -> ToolResult<super::compose_up::ComposeUpSummary> {
        super::compose_up::up(&self.0, &ctx, input, &sink).await
    }

    /// Forgets a remembered project: it leaves the tree once no container carries its label.
    #[rpc::mutation(perm = "docker.write", risk = Risk::Write)]
    async fn forget(&self, ctx: Ctx, input: ComposeProjectInput) -> ToolResult<Empty> {
        let project = project_name("project", &input.project)?.to_owned();
        // The handle must be live: it names the connection.
        client(&self.0, &ctx, &input.conn_id)?;
        let store = self.0.store().ok_or_else(|| {
            ToolError::new(ToolErrorKind::Remote, TOOL, "this server keeps no store")
        })?;
        let conn = connection_of(&self.0, &ctx, &input.conn_id)
            .ok_or_else(|| ToolError::connection_gone(TOOL))?;
        self.0
            .audit_notes()
            .add(&ctx, vec![("project", project.clone())]);
        blocking(move || store.forget_compose(&conn, &project)).await?;
        Ok(Empty {})
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn c(
        id: &str,
        name: &str,
        project: Option<&str>,
        state: &str,
        image: &str,
        volumes: &[&str],
        networks: &[&str],
    ) -> Value {
        let mut labels = serde_json::Map::new();
        if let Some(p) = project {
            labels.insert(PROJECT_LABEL.into(), p.into());
            labels.insert(
                SERVICE_LABEL.into(),
                name.split('-').nth(1).unwrap_or("x").into(),
            );
            labels.insert(WORKING_DIR_LABEL.into(), "/srv/shop".into());
        }
        let mounts: Vec<Value> = volumes
            .iter()
            .map(|v| json!({ "Type": "volume", "Name": v }))
            .collect();
        let nets: serde_json::Map<String, Value> = networks
            .iter()
            .map(|n| ((*n).to_owned(), json!({ "NetworkID": format!("id-{n}") })))
            .collect();
        json!({ "Id": id, "Names": [format!("/{name}")], "State": state, "Status": format!("{state} now"),
                "ImageID": image, "Labels": labels, "Mounts": mounts, "NetworkSettings": { "Networks": nets } })
    }

    fn labelled(name: &str, project: &str) -> Value {
        json!({ "Name": name, "Id": format!("id-{name}"), "Labels": { PROJECT_LABEL: project } })
    }

    fn image(id: &str, tags: &[&str], project: Option<&str>) -> Value {
        let labels = project.map_or(json!({}), |p| json!({ PROJECT_LABEL: p }));
        json!({ "Id": id, "RepoTags": tags, "Size": 100, "Labels": labels })
    }

    /// A project `shop` after Down of most of it: a stopped one-off, a running api, and the
    /// host's own `registry-cache` attached to the project's network.
    fn host() -> (Vec<Value>, Vec<Value>, Vec<Value>, Vec<Value>) {
        let containers = vec![
            c(
                "c1",
                "shop-api-run-1",
                Some("shop"),
                "exited",
                "sha256:old",
                &["scratch"],
                &["shop_default"],
            ),
            c(
                "c2",
                "shop-api-1",
                Some("shop"),
                "running",
                "sha256:api",
                &["shop_pgdata"],
                &["shop_default"],
            ),
            c(
                "c3",
                "registry-cache",
                None,
                "running",
                "sha256:reg",
                &[],
                &["shop_back"],
            ),
            c(
                "c4",
                "migrate-7f3a",
                None,
                "exited",
                "sha256:shared",
                &["shop_uploads"],
                &[],
            ),
            c(
                "c5",
                "other-db-1",
                Some("other"),
                "running",
                "sha256:pg",
                &["other_data"],
                &["other_default"],
            ),
        ];
        let volumes = vec![
            labelled("shop_pgdata", "shop"),
            labelled("shop_uploads", "shop"),
            labelled("scratch", "shop"),
            labelled("other_data", "other"),
            json!({ "Name": "loose", "Labels": null }),
        ];
        let networks = vec![
            labelled("shop_default", "shop"),
            labelled("shop_back", "shop"),
            labelled("other_default", "other"),
        ];
        let images = vec![
            image("sha256:old", &["shop/api:2.3"], None),
            image("sha256:api", &["shop/api:2.4"], None),
            image("sha256:built", &[], Some("shop")),
            image("sha256:shared", &["shop/tools:1"], None),
            image("sha256:pg", &["postgres:17"], None),
            image("sha256:gone-before", &["shop/api:2.2"], None),
        ];
        (containers, volumes, networks, images)
    }

    fn planned(remembered: &[&str]) -> CleanupPlan {
        let (containers, volumes, networks, images) = host();
        let sizes = HashMap::from([("shop_pgdata".to_owned(), 2048u64)]);
        let remembered: Vec<String> = remembered.iter().map(|s| (*s).to_owned()).collect();
        plan(
            "shop",
            &Host {
                containers: &containers,
                volumes: &volumes,
                networks: &networks,
                images: &images,
                volume_sizes: &sizes,
            },
            &remembered,
        )
    }

    fn names(items: &[CleanupItem]) -> Vec<(&str, Vec<String>)> {
        items
            .iter()
            .map(|i| {
                (
                    if i.name.is_empty() {
                        i.id.as_str()
                    } else {
                        i.name.as_str()
                    },
                    i.kept_by.clone(),
                )
            })
            .collect()
    }

    #[test]
    fn clean_up_takes_only_what_the_project_leaves() {
        let p = planned(&["sha256:gone-before", "sha256:shared"]);
        assert_eq!(p.running, 1);
        assert_eq!(names(&p.containers), [("shop-api-run-1", vec![])]);
        // shop_pgdata: the running api mounts it, so it is counted, not listed.
        // shop_uploads: migrate-7f3a (not the project's) mounts it: kept, with the reason.
        // scratch: only the stopped one-off, which goes first.
        assert_eq!(
            names(&p.volumes),
            [
                ("scratch", vec![]),
                ("shop_uploads", vec!["migrate-7f3a".to_owned()])
            ]
        );
        // shop_default: the running api is attached; shop_back: registry-cache is.
        assert_eq!(
            names(&p.networks),
            [("shop_back", vec!["registry-cache".to_owned()])]
        );
        assert_eq!(
            p.in_use,
            CleanupInUse {
                volumes: 1,
                images: 1,
                networks: 1
            }
        );
        let by: Vec<(&str, CleanupBy, bool)> = p
            .images
            .iter()
            .map(|i| (i.id.as_str(), i.by, i.kept_by.is_empty()))
            .collect();
        assert_eq!(
            by,
            [
                ("sha256:built", CleanupBy::Label, true),
                ("sha256:gone-before", CleanupBy::Remembered, true),
                ("sha256:old", CleanupBy::Container, true),
                ("sha256:shared", CleanupBy::Remembered, false),
            ]
        );
        // Another project's and the host's own things never appear.
        let all: Vec<&str> = [&p.containers, &p.volumes, &p.networks, &p.images]
            .into_iter()
            .flatten()
            .map(|i| i.id.as_str())
            .collect();
        for other in [
            "c5",
            "other_data",
            "loose",
            "id-other_default",
            "sha256:pg",
            "sha256:reg",
            "c3",
        ] {
            assert!(!all.contains(&other), "{other}");
        }
    }

    #[test]
    fn the_run_refuses_what_the_plan_does_not_hold() {
        let p = planned(&[]);
        // The client names a volume a running container uses, one another container uses, the
        // host's own volume, and one twice.
        let asked: Vec<String> = ["shop_pgdata", "shop_uploads", "loose", "scratch", "scratch"]
            .iter()
            .map(|s| (*s).to_owned())
            .collect();
        let (go, refused) = pick("shop", &p.volumes, &asked);
        assert_eq!(
            go.iter().map(|i| i.id.as_str()).collect::<Vec<_>>(),
            ["scratch"]
        );
        let why: Vec<(&str, &str)> = refused
            .iter()
            .map(|r| (r.id.as_str(), r.error.as_deref().unwrap_or_default()))
            .collect();
        assert_eq!(why.len(), 3);
        assert!(why[0].0 == "shop_pgdata" && why[0].1.starts_with("not part of shop's clean up"));
        assert_eq!(why[1], ("shop_uploads", "kept: migrate-7f3a uses it"));
        assert!(why[2].0 == "loose" && why[2].1.starts_with("not part of"));
    }

    #[test]
    fn project_names_are_compose_s() {
        for ok in ["shop", "a1", "my_app-2", "0x"] {
            assert!(project_name("project", ok).is_ok(), "{ok}");
        }
        for bad in ["", "Shop", "-a", "_a", "a b", "a/b", "a=b", "a\nb", "a.b"] {
            assert!(project_name("project", bad).is_err(), "{bad:?}");
        }
        assert_eq!(
            label_filter("shop"),
            "?filters=%7B%22label%22%3A%5B%22com.docker.compose.project%3Dshop%22%5D%7D"
        );
    }

    #[test]
    fn listing_remembers_and_shows_projects_that_are_down() {
        let (containers, ..) = host();
        let rows: Vec<ContainerRow> = containers.iter().map(container_row).collect();
        let seen = observe(&rows);
        let shop = seen.iter().find(|r| r.project == "shop").unwrap();
        assert_eq!(shop.containers, 2);
        assert_eq!(shop.image_ids, ["sha256:old", "sha256:api"]);
        assert_eq!(shop.working_dir.as_deref(), Some("/srv/shop"));
        let gone = RememberedProject {
            project: "billing".into(),
            config_files: Some("/opt/billing/compose.yaml".into()),
            last_seen_ms: 7,
            containers: 3,
            services: 2,
            ..RememberedProject::default()
        };
        let listed = with_remembered(projects(&rows), vec![gone, shop.clone()]);
        let names: Vec<(&str, bool)> = listed
            .iter()
            .map(|p| (p.project.as_str(), p.down))
            .collect();
        assert_eq!(
            names,
            [("billing", true), ("other", false), ("shop", false)]
        );
        assert_eq!(listed[0].last_containers, Some(3));
        assert!(listed[0].services.is_empty());
    }

    #[test]
    fn the_audit_names_what_went() {
        let ok = |name: &str| ComposeItemResult {
            id: format!("id-{name}"),
            name: name.into(),
            size: None,
            error: None,
            used_by: vec![],
        };
        let mut failed = ok("shop_default");
        failed.error = Some("has active endpoints".into());
        let mut notes = Vec::new();
        name_notes(
            &mut notes,
            "networks",
            "networks_count",
            &[ok("shop_back"), failed],
        );
        let mut untagged = ok("");
        untagged.id = "sha256:x".into();
        name_notes(&mut notes, "images", "images_count", &[untagged]);
        assert_eq!(
            notes,
            [
                ("networks", "shop_back".to_owned()),
                ("networks_count", "1".to_owned()),
                ("images", "sha256:x".to_owned()),
                ("images_count", "1".to_owned()),
            ]
        );
    }
}
