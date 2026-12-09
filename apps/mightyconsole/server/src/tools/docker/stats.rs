//! `docker.containers.stats` (Mightyconsole spec §10.4 "Stats", §10.6): a running container's
//! samples, one a second, as `jsonl` [`StatsSample`] lines. Docker pushes them whether or not the
//! client reads, so the stream is push-only (spec §2.5): the latest sample replaces one not sent
//! yet, and the replaced ones are counted as dropped.
//!
//! Each sample is read as `docker stats` reads it: CPU as the share of the host's CPUs used since
//! the previous sample (100 % is one CPU), memory without the page cache (`inactive_file`, or
//! `total_inactive_file` on cgroup v1), network and block I/O as totals since the start (the UI
//! makes rates of them).
//!
//! `docker.stats.watch` (DOC-21 Open question 114, TSK-244): every running container of the host
//! or of one Compose project, one [`StatsFrame`] every 2 s from Docker's one-shot stats. The
//! server keeps each container's previous reading for CPU and the rates. At most
//! [`WATCH_CAP`] containers, the busiest first.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use ambidex::{BinarySink, Ctx, rpc};
use futures_util::stream::{self, StreamExt};
use http_body_util::BodyExt;
use hyper::Method;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::containers::{ContainerRow, PROJECT_LABEL, container_ref, container_row};
use super::stream::{LineSplitter, ended, read_error};
use super::{DockerClient, TOOL};
use crate::core::{Empty, Hub, ToolError, ToolErrorKind, ToolResult};

/// The longest stats line read; Docker's are a few kilobytes.
const MAX_STATS_LINE: usize = 1024 * 1024;

/// A PID limit at or above this is "no limit" (cgroup v2's `max`).
const NO_PIDS_LIMIT: u64 = 1 << 62;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContainersStatsInput {
    pub conn_id: String,
    pub id: String,
    pub stream_id: String,
}

/// One line of `docker.containers.stats` (`jsonl`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StatsSample {
    /// When Docker read it, Unix milliseconds.
    pub time_ms: u64,
    /// The share of the host's CPUs since the previous sample: 100 is one whole CPU. Absent on
    /// the first sample (no previous one).
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub cpu_percent: Option<f64>,
    pub online_cpus: u32,
    /// Memory in use without the page cache, bytes.
    pub memory_used: u64,
    /// The container's limit, or the host's memory without one.
    pub memory_limit: u64,
    /// Totals since the container started, over every network.
    pub rx_bytes: u64,
    pub tx_bytes: u64,
    /// Totals since the container started.
    pub block_read: u64,
    pub block_write: u64,
    pub pids: u64,
    /// Absent when there is no limit.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub pids_limit: Option<u64>,
}

#[derive(Debug, Clone, Serialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContainersStatsSummary {
    pub samples: u64,
    /// Samples replaced by a newer one before the client asked for them.
    pub dropped: u64,
}

fn u64_at(value: &Value, pointer: &str) -> Option<u64> {
    value.pointer(pointer).and_then(Value::as_u64)
}

/// A sample from one object of `GET /containers/{id}/stats?stream=1`; `None` for a sample with
/// no read time (a stopped container's empty one).
pub fn sample(value: &Value) -> Option<StatsSample> {
    let read = value.get("read").and_then(Value::as_str)?;
    let at = time::OffsetDateTime::parse(read, &time::format_description::well_known::Rfc3339)
        .ok()
        .filter(|t| t.year() > 1)?;
    let time_ms = u64::try_from(at.unix_timestamp_nanos() / 1_000_000).unwrap_or(0);

    let online_cpus = u64_at(value, "/cpu_stats/online_cpus")
        .or_else(|| {
            value
                .pointer("/cpu_stats/cpu_usage/percpu_usage")
                .and_then(Value::as_array)
                .map(|a| a.len() as u64)
        })
        .filter(|n| *n > 0)
        .unwrap_or(1);
    let cpu_total = u64_at(value, "/cpu_stats/cpu_usage/total_usage");
    let cpu_before = u64_at(value, "/precpu_stats/cpu_usage/total_usage");
    let system = u64_at(value, "/cpu_stats/system_cpu_usage");
    let system_before = u64_at(value, "/precpu_stats/system_cpu_usage");
    let cpu_percent = match (cpu_total, cpu_before, system, system_before) {
        (Some(total), Some(before), Some(sys), Some(sys_before))
            if sys > sys_before && before > 0 =>
        {
            let cpu_delta = total.saturating_sub(before) as f64;
            let system_delta = (sys - sys_before) as f64;
            Some(cpu_delta / system_delta * online_cpus as f64 * 100.0)
        }
        _ => None,
    };

    let usage = u64_at(value, "/memory_stats/usage").unwrap_or(0);
    let cache = u64_at(value, "/memory_stats/stats/inactive_file")
        .or_else(|| u64_at(value, "/memory_stats/stats/total_inactive_file"))
        .unwrap_or(0);
    let (rx_bytes, tx_bytes) = value
        .get("networks")
        .and_then(Value::as_object)
        .into_iter()
        .flatten()
        .fold((0u64, 0u64), |(rx, tx), (_, n)| {
            (
                rx + n.get("rx_bytes").and_then(Value::as_u64).unwrap_or(0),
                tx + n.get("tx_bytes").and_then(Value::as_u64).unwrap_or(0),
            )
        });
    let (block_read, block_write) = value
        .pointer("/blkio_stats/io_service_bytes_recursive")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .fold((0u64, 0u64), |(r, w), entry| {
            let n = entry.get("value").and_then(Value::as_u64).unwrap_or(0);
            match entry
                .get("op")
                .and_then(Value::as_str)
                .map(str::to_ascii_lowercase)
                .as_deref()
            {
                Some("read") => (r + n, w),
                Some("write") => (r, w + n),
                _ => (r, w),
            }
        });
    Some(StatsSample {
        time_ms,
        cpu_percent,
        online_cpus: u32::try_from(online_cpus).unwrap_or(u32::MAX),
        memory_used: usage.saturating_sub(cache),
        memory_limit: u64_at(value, "/memory_stats/limit").unwrap_or(0),
        rx_bytes,
        tx_bytes,
        block_read,
        block_write,
        pids: u64_at(value, "/pids_stats/current").unwrap_or(0),
        pids_limit: u64_at(value, "/pids_stats/limit").filter(|n| *n > 0 && *n < NO_PIDS_LIMIT),
    })
}

/// `docker.containers.stats`: see the module docs.
pub async fn run(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    input: ContainersStatsInput,
    sink: &BinarySink,
) -> ToolResult<ContainersStatsSummary> {
    let session = ctx.session().id.clone();
    let id = container_ref("id", &input.id)?.to_owned();
    let claim = hub.claim_stream(&session, TOOL, &input.stream_id)?;
    let (handle, _busy) = hub.busy::<DockerClient>(&session, TOOL, &input.conn_id)?;
    let engine = &handle.value.engine;
    let inspect: Value = engine
        .get(&format!("/containers/{id}/json"), "container")
        .await?;
    if inspect.pointer("/State/Running").and_then(Value::as_bool) != Some(true) {
        return Err(ToolError::new(
            ToolErrorKind::Conflict,
            TOOL,
            format!("{id} is not running: it has no stats"),
        )
        .into());
    }
    let mut body = engine
        .stream(
            Method::GET,
            &format!("/containers/{id}/stats?stream=1"),
            "container",
        )
        .await?;
    let progress = hub.progress(&session, claim.stream_id());
    let mut splitter = LineSplitter::default();
    let mut pending: Option<Vec<u8>> = None;
    let (mut samples, mut dropped) = (0u64, 0u64);
    loop {
        tokio::select! {
            biased;
            () = handle.token.cancelled() => return Err(ended()),
            () = ctx.cancelled() => return Err(ended()),
            ready = sink.ready(), if pending.is_some() => {
                ready?;
                let chunk = pending.take().expect("checked by the guard");
                progress.matched(1, chunk.len() as u64);
                sink.send(chunk).await?;
                samples += 1;
            }
            frame = body.frame() => match frame {
                None => break,
                Some(Err(e)) => return Err(read_error(e).into()),
                Some(Ok(frame)) => {
                    let Ok(data) = frame.into_data() else { continue };
                    splitter.push(&data, MAX_STATS_LINE, |raw| {
                        let Some(line) = serde_json::from_slice::<Value>(raw).ok().as_ref().and_then(sample) else {
                            return;
                        };
                        progress.scanned(1);
                        if pending.is_some() {
                            dropped += 1;
                            progress.dropped(1);
                        }
                        let mut chunk = serde_json::to_vec(&line).expect("a sample serializes");
                        chunk.push(b'\n');
                        pending = Some(chunk);
                    });
                }
            },
        }
    }
    // The container stopped: its last sample still goes out.
    if let Some(chunk) = pending {
        sink.send(chunk).await?;
        samples += 1;
    }
    Ok(ContainersStatsSummary { samples, dropped })
}

// ---- docker.stats.watch -----------------------------------------------------------------------

/// How often the watch reads every container (Open question 114).
pub const WATCH_EVERY: Duration = Duration::from_secs(2);

/// The most containers one frame shows, the busiest first.
pub const WATCH_CAP: usize = 50;

/// Over the cap, every container is read on the first two ticks and on every this-many-th, so
/// the busiest are found again; the other ticks read the [`WATCH_CAP`] busiest only.
const RANK_EVERY: u64 = 15;

/// How many one-shot reads run at once.
const READS_AT_ONCE: usize = 16;

/// How many names of stopped containers a frame lists.
const NOT_RUNNING_NAMES: usize = 20;

/// The longest name filter.
const MAX_NAME_FILTER: usize = 256;

#[derive(Debug, Clone, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StatsWatchInput {
    pub conn_id: String,
    pub stream_id: String,
    /// Only this Compose project's containers; the whole host when absent.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub project: Option<String>,
    /// Only containers whose name holds this text (any case), applied before the cap.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub name: Option<String>,
}

/// A container's usage now: CPU and the rates over the time since its previous reading.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StatsNow {
    /// 100 is one whole CPU, as `docker stats` reads it.
    pub cpu_percent: f64,
    /// Memory in use without the page cache, bytes.
    pub memory_used: u64,
    /// The container's own memory limit; absent without one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub memory_limit: Option<u64>,
    /// Bytes a second.
    pub rx_rate: f64,
    pub tx_rate: f64,
    pub read_rate: f64,
    pub write_rate: f64,
    pub pids: u64,
}

/// A container of a [`StatsFrame`].
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StatsRow {
    pub id: String,
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub project: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub service: Option<String>,
    /// `running`, `paused` or `restarting`.
    pub state: String,
    /// Absent until the container has two readings, and for a restarting one.
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub sample: Option<StatsNow>,
}

/// One line of `docker.stats.watch` (`jsonl`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StatsFrame {
    /// When the readings were asked for, Unix milliseconds.
    pub time_ms: u64,
    /// The host's CPUs and memory (bytes), for the shares of the totals.
    pub cpus: u32,
    pub memory_total: u64,
    /// Running (or paused) containers in scope, before the name filter.
    pub running: u32,
    /// Those the name filter keeps; over [`WATCH_CAP`], `containers` holds the busiest.
    pub matched: u32,
    /// Containers in scope that do not run (exited, created, dead), and the first names.
    pub not_running: u32,
    pub not_running_names: Vec<String>,
    /// The sampled containers, the busiest first, then the restarting ones.
    pub containers: Vec<StatsRow>,
}

/// A container's counters at one time, from a one-shot stats answer.
#[derive(Debug, Clone, PartialEq)]
pub struct Reading {
    pub sample: StatsSample,
    /// The container's CPU time and the host's, nanoseconds (all CPUs).
    pub cpu_total: u64,
    pub system: u64,
}

/// A [`Reading`] of `GET /containers/{id}/stats?stream=false&one-shot=true`; `None` for a
/// container with nothing to read.
pub fn reading(value: &Value) -> Option<Reading> {
    Some(Reading {
        sample: sample(value)?,
        cpu_total: u64_at(value, "/cpu_stats/cpu_usage/total_usage")?,
        system: u64_at(value, "/cpu_stats/system_cpu_usage").unwrap_or(0),
    })
}

/// Usage between two readings of one container; `None` when no time passed between them.
pub fn usage(before: &Reading, now: &Reading, memory_total: u64) -> Option<StatsNow> {
    let seconds = now.sample.time_ms.checked_sub(before.sample.time_ms)? as f64 / 1000.0;
    if seconds <= 0.0 {
        return None;
    }
    let system = now.system.saturating_sub(before.system);
    let cpu_percent = if system == 0 {
        0.0
    } else {
        now.cpu_total.saturating_sub(before.cpu_total) as f64 / system as f64
            * f64::from(now.sample.online_cpus)
            * 100.0
    };
    // A counter that went back (the container restarted) counts from zero.
    let rate = |a: u64, b: u64| b.saturating_sub(a) as f64 / seconds;
    let (b, n) = (&before.sample, &now.sample);
    // Without a limit Docker reports the host's memory as the limit.
    let limit = n.memory_limit;
    Some(StatsNow {
        cpu_percent,
        memory_used: n.memory_used,
        memory_limit: (limit > 0 && (memory_total == 0 || limit < memory_total)).then_some(limit),
        rx_rate: rate(b.rx_bytes, n.rx_bytes),
        tx_rate: rate(b.tx_bytes, n.tx_bytes),
        read_rate: rate(b.block_read, n.block_read),
        write_rate: rate(b.block_write, n.block_write),
        pids: n.pids,
    })
}

/// What a watch remembers between ticks.
#[derive(Debug)]
pub struct Watch {
    pub cpus: u32,
    pub memory_total: u64,
    pub project: Option<String>,
    /// Lower case.
    pub name: Option<String>,
    tick: u64,
    /// By container id (a container made again under the same name starts over).
    last: HashMap<String, (Reading, Option<StatsNow>)>,
}

fn sampled(state: &str) -> bool {
    matches!(state, "running" | "paused")
}

impl Watch {
    pub fn new(
        cpus: u32,
        memory_total: u64,
        project: Option<String>,
        name: Option<String>,
    ) -> Self {
        Watch {
            cpus,
            memory_total,
            project,
            name: name.map(|n| n.to_lowercase()),
            tick: 0,
            last: HashMap::new(),
        }
    }

    fn in_scope(&self, row: &ContainerRow) -> bool {
        self.project.is_none() || row.project == self.project
    }

    fn named(&self, row: &ContainerRow) -> bool {
        self.name
            .as_deref()
            .is_none_or(|n| row.name.to_lowercase().contains(n))
    }

    fn cpu_of(&self, id: &str) -> f64 {
        self.last
            .get(id)
            .and_then(|(_, now)| now.as_ref())
            .map_or(-1.0, |now| now.cpu_percent)
    }

    /// `rows` the busiest first (the last known CPU), then by name.
    fn ranked<'a>(&self, mut rows: Vec<&'a ContainerRow>) -> Vec<&'a ContainerRow> {
        rows.sort_by(|a, b| {
            self.cpu_of(&b.id)
                .total_cmp(&self.cpu_of(&a.id))
                .then_with(|| a.name.cmp(&b.name))
        });
        rows
    }

    /// The containers of `rows` this tick reads.
    pub fn to_read<'a>(&self, rows: &'a [ContainerRow]) -> Vec<&'a ContainerRow> {
        let eligible: Vec<&ContainerRow> = rows
            .iter()
            .filter(|r| self.in_scope(r) && sampled(&r.state) && self.named(r))
            .collect();
        if eligible.len() <= WATCH_CAP || self.tick < 2 || self.tick.is_multiple_of(RANK_EVERY) {
            return eligible;
        }
        let mut busiest = self.ranked(eligible);
        busiest.truncate(WATCH_CAP);
        busiest
    }

    /// Takes this tick's readings (by container id) and makes the frame.
    pub fn frame(
        &mut self,
        time_ms: u64,
        rows: &[ContainerRow],
        readings: HashMap<String, Reading>,
    ) -> StatsFrame {
        self.tick += 1;
        let scope: Vec<&ContainerRow> = rows.iter().filter(|r| self.in_scope(r)).collect();
        let mut fresh: HashMap<String, StatsNow> = HashMap::new();
        for (id, now) in readings {
            let usage = self
                .last
                .get(&id)
                .and_then(|(before, _)| usage(before, &now, self.memory_total));
            if let Some(u) = &usage {
                fresh.insert(id.clone(), u.clone());
            }
            // A reading without a usage keeps the last known CPU for the ranking.
            let kept = usage.or_else(|| self.last.get(&id).and_then(|(_, u)| u.clone()));
            self.last.insert(id, (now, kept));
        }
        self.last.retain(|id, _| scope.iter().any(|r| &r.id == id));

        let running = scope.iter().filter(|r| sampled(&r.state)).count();
        let read: Vec<&ContainerRow> = scope
            .iter()
            .copied()
            .filter(|r| sampled(&r.state) && self.named(r))
            .collect();
        let matched = read.len();
        // Over the cap, a tick that read only the busiest shows exactly those.
        let mut shown = self.ranked(read);
        shown.truncate(WATCH_CAP);
        let mut restarting: Vec<&ContainerRow> = scope
            .iter()
            .copied()
            .filter(|r| r.state == "restarting" && self.named(r))
            .collect();
        restarting.sort_by(|a, b| a.name.cmp(&b.name));
        let mut stopped: Vec<&str> = scope
            .iter()
            .filter(|r| !sampled(&r.state) && r.state != "restarting")
            .map(|r| r.name.as_str())
            .collect();
        stopped.sort_unstable();
        let row = |r: &ContainerRow, sample: Option<StatsNow>| StatsRow {
            id: r.id.clone(),
            name: r.name.clone(),
            project: r.project.clone(),
            service: r.service.clone(),
            state: r.state.clone(),
            sample,
        };
        let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
        StatsFrame {
            time_ms,
            cpus: self.cpus,
            memory_total: self.memory_total,
            running: count(running),
            matched: count(matched),
            not_running: count(stopped.len()),
            not_running_names: stopped
                .iter()
                .take(NOT_RUNNING_NAMES)
                .map(|n| (*n).to_owned())
                .collect(),
            containers: shown
                .into_iter()
                .map(|r| row(r, fresh.get(&r.id).cloned()))
                .chain(restarting.into_iter().map(|r| row(r, None)))
                .collect(),
        }
    }
}

/// The containers of the watch's scope (every one, stopped too).
async fn listed(
    client: &DockerClient,
    project: Option<&str>,
) -> Result<Vec<ContainerRow>, ToolError> {
    let filter = project.map_or_else(String::new, |p| {
        let filters = serde_json::json!({ "label": [format!("{PROJECT_LABEL}={p}")] }).to_string();
        let encoded: String = url::form_urlencoded::byte_serialize(filters.as_bytes()).collect();
        format!("&filters={encoded}")
    });
    let items: Vec<Value> = client
        .engine
        .get(&format!("/containers/json?all=1{filter}"), "engine")
        .await?;
    Ok(items.iter().map(container_row).collect())
}

/// One one-shot reading; `None` for a container that stopped meanwhile.
async fn read_one(client: &DockerClient, id: String) -> Option<(String, Reading)> {
    let path = format!("/containers/{id}/stats?stream=false&one-shot=true");
    let value: Value = client.engine.get(&path, "container").await.ok()?;
    reading(&value).map(|r| (id, r))
}

/// One-shot readings of `rows`, a few at a time, by container id.
async fn read_all(client: &DockerClient, rows: &[&ContainerRow]) -> HashMap<String, Reading> {
    let ids: Vec<String> = rows.iter().map(|r| r.id.clone()).collect();
    let read: Vec<Option<(String, Reading)>> = stream::iter(ids)
        .map(|id| read_one(client, id))
        .buffer_unordered(READS_AT_ONCE)
        .collect()
        .await;
    read.into_iter().flatten().collect()
}

fn now_ms() -> u64 {
    u64::try_from(time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000).unwrap_or(0)
}

/// `docker.stats.watch`: see the module docs. A frame waits for the client's credit; while it
/// waits, Docker is not read (a hidden view costs the host nothing).
pub async fn watch(
    hub: &Arc<Hub>,
    ctx: &Ctx,
    input: StatsWatchInput,
    sink: &BinarySink,
) -> ToolResult<Empty> {
    let session = ctx.session().id.clone();
    let project = input.project.filter(|p| !p.is_empty());
    let name = input
        .name
        .map(|n| n.trim().to_owned())
        .filter(|n| !n.is_empty());
    if name.as_ref().is_some_and(|n| n.len() > MAX_NAME_FILTER) {
        return Err(ToolError::invalid(TOOL, "name", "the name filter is too long").into());
    }
    let claim = hub.claim_stream(&session, TOOL, &input.stream_id)?;
    let (handle, _busy) = hub.busy::<DockerClient>(&session, TOOL, &input.conn_id)?;
    let client = &*handle.value;
    let info: Value = client.engine.get("/info", "engine").await?;
    let mut watch = Watch::new(
        u32::try_from(u64_at(&info, "/NCPU").unwrap_or(0)).unwrap_or(u32::MAX),
        u64_at(&info, "/MemTotal").unwrap_or(0),
        project,
        name,
    );
    let progress = hub.progress(&session, claim.stream_id());
    let mut every = tokio::time::interval(WATCH_EVERY);
    every.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut pending: Option<Vec<u8>> = None;
    loop {
        tokio::select! {
            biased;
            () = handle.token.cancelled() => return Err(ended()),
            () = ctx.cancelled() => return Err(ended()),
            ready = sink.ready(), if pending.is_some() => {
                ready?;
                let chunk = pending.take().expect("checked by the guard");
                progress.matched(1, chunk.len() as u64);
                sink.send(chunk).await?;
            }
            _ = every.tick(), if pending.is_none() => {
                let time_ms = now_ms();
                let rows = tokio::select! {
                    biased;
                    () = handle.token.cancelled() => return Err(ended()),
                    () = ctx.cancelled() => return Err(ended()),
                    rows = listed(client, watch.project.as_deref()) => rows?,
                };
                let to_read = watch.to_read(&rows);
                let readings = tokio::select! {
                    biased;
                    () = handle.token.cancelled() => return Err(ended()),
                    () = ctx.cancelled() => return Err(ended()),
                    readings = read_all(client, &to_read) => readings,
                };
                let frame = watch.frame(time_ms, &rows, readings);
                progress.scanned(1);
                let mut chunk = serde_json::to_vec(&frame).expect("a frame serializes");
                chunk.push(b'\n');
                pending = Some(chunk);
            }
        }
    }
}

pub struct DockerStatsApi(pub Arc<Hub>);

#[rpc::router(namespace = "docker.stats")]
impl DockerStatsApi {
    /// Every running container of the host, or of one Compose project, as `jsonl` frames
    /// ([`StatsFrame`]) every 2 s until the stream is stopped: CPU (100 % is one CPU), memory and
    /// its limit, network and block I/O a second, PIDs. At most 50 containers, the busiest first.
    #[rpc::stream(perm = "docker.read", risk = Risk::Read, timeout_max = "12h")]
    async fn watch(&self, ctx: Ctx, input: StatsWatchInput, sink: BinarySink) -> ToolResult<Empty> {
        watch(&self.0, &ctx, input, &sink).await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_sample_reads_as_docker_stats_does() {
        let s = sample(&json!({
            "read": "2026-11-20T08:00:01.5Z",
            "cpu_stats": { "cpu_usage": { "total_usage": 3_000_000_000u64 }, "system_cpu_usage": 20_000_000_000u64, "online_cpus": 4 },
            "precpu_stats": { "cpu_usage": { "total_usage": 2_000_000_000u64 }, "system_cpu_usage": 10_000_000_000u64 },
            "memory_stats": { "usage": 500_000_000u64, "limit": 1_073_741_824u64, "stats": { "inactive_file": 100_000_000u64 } },
            "networks": { "eth0": { "rx_bytes": 1000, "tx_bytes": 300 }, "eth1": { "rx_bytes": 24, "tx_bytes": 0 } },
            "blkio_stats": { "io_service_bytes_recursive": [
                { "op": "read", "value": 4096 }, { "op": "write", "value": 8192 }, { "op": "Read", "value": 1 }, { "op": "Total", "value": 9 }
            ] },
            "pids_stats": { "current": 23, "limit": 18_446_744_073_709_551_615u64 },
        }))
        .unwrap();
        assert_eq!(s.time_ms, 1_795_161_601_500);
        // 1 s of CPU over 10 s of the host's 4 CPUs: 40 % (100 % is one CPU).
        assert_eq!(s.cpu_percent, Some(40.0));
        assert_eq!(s.memory_used, 400_000_000);
        assert_eq!((s.rx_bytes, s.tx_bytes), (1024, 300));
        assert_eq!((s.block_read, s.block_write), (4097, 8192));
        assert_eq!((s.pids, s.pids_limit), (23, None));
        // cgroup v1's name for the cache; the first sample has no CPU share.
        let s = sample(&json!({
            "read": "2026-11-20T08:00:01Z",
            "cpu_stats": { "cpu_usage": { "total_usage": 5, "percpu_usage": [1, 2] }, "system_cpu_usage": 10 },
            "precpu_stats": { "cpu_usage": { "total_usage": 0 } },
            "memory_stats": { "usage": 10, "stats": { "total_inactive_file": 4 } },
            "pids_stats": { "current": 1, "limit": 100 },
        }))
        .unwrap();
        assert_eq!(s.cpu_percent, None);
        assert_eq!(s.online_cpus, 2);
        assert_eq!(s.memory_used, 6);
        assert_eq!(s.pids_limit, Some(100));
        // A stopped container's empty sample.
        assert!(sample(&json!({ "read": "0001-01-01T00:00:00Z" })).is_none());
    }

    /// A one-shot answer: `cpu` and `system` nanoseconds, network and block totals, at `second`.
    fn one_shot(second: u32, cpu: u64, system: u64, bytes: u64, limit: u64) -> Value {
        json!({
            "read": format!("2026-11-20T08:00:{second:02}Z"),
            "cpu_stats": { "cpu_usage": { "total_usage": cpu }, "system_cpu_usage": system, "online_cpus": 4 },
            "precpu_stats": { "cpu_usage": { "total_usage": 0 } },
            "memory_stats": { "usage": 300, "limit": limit, "stats": { "inactive_file": 100 } },
            "networks": { "eth0": { "rx_bytes": bytes, "tx_bytes": bytes / 2 } },
            "blkio_stats": { "io_service_bytes_recursive": [{ "op": "read", "value": bytes }, { "op": "write", "value": 0 }] },
            "pids_stats": { "current": 7 },
        })
    }

    #[test]
    fn usage_comes_from_two_one_shot_readings() {
        let before = reading(&one_shot(0, 1_000, 10_000, 1_000, 512)).unwrap();
        let now = reading(&one_shot(2, 3_000, 20_000, 5_000, 512)).unwrap();
        let u = usage(&before, &now, 4096).unwrap();
        // 2000 ns of the container over 10000 ns of the host's 4 CPUs: 80 % (100 % is one CPU).
        assert_eq!(u.cpu_percent, 80.0);
        assert_eq!(u.memory_used, 200);
        assert_eq!(u.memory_limit, Some(512));
        assert_eq!(
            (u.rx_rate, u.tx_rate, u.read_rate, u.write_rate),
            (2000.0, 1000.0, 2000.0, 0.0)
        );
        assert_eq!(u.pids, 7);
        // Without a limit Docker gives the host's memory: no limit. No time between: no usage.
        let unlimited = reading(&one_shot(2, 3_000, 20_000, 5_000, 4096)).unwrap();
        assert_eq!(usage(&before, &unlimited, 4096).unwrap().memory_limit, None);
        assert!(usage(&now, &now, 4096).is_none());
        // A restart sets the counters back: the rates count from zero, not below it.
        let restarted = reading(&one_shot(4, 10, 30_000, 10, 512)).unwrap();
        let u = usage(&now, &restarted, 4096).unwrap();
        assert_eq!((u.cpu_percent, u.rx_rate), (0.0, 0.0));
    }

    fn row(name: &str, project: Option<&str>, state: &str) -> ContainerRow {
        let mut labels = serde_json::Map::new();
        if let Some(p) = project {
            labels.insert(PROJECT_LABEL.into(), p.into());
            labels.insert("com.docker.compose.service".into(), "svc".into());
        }
        container_row(
            &json!({ "Id": format!("id-{name}"), "Names": [format!("/{name}")], "State": state, "Labels": labels }),
        )
    }

    /// Readings of `rows` at `second`, each container's CPU time `cpu(name)` per second.
    fn readings(
        rows: &[&ContainerRow],
        second: u32,
        cpu: impl Fn(&str) -> u64,
    ) -> HashMap<String, Reading> {
        rows.iter()
            .map(|r| {
                let total = cpu(&r.name) * u64::from(second);
                (
                    r.id.clone(),
                    reading(&one_shot(second, total, u64::from(second) * 4_000, 0, 0)).unwrap(),
                )
            })
            .collect()
    }

    #[test]
    fn a_frame_keeps_to_its_scope_and_waits_for_two_readings() {
        let rows = vec![
            row("shop-web-1", Some("shop"), "running"),
            row("shop-worker-1", Some("shop"), "restarting"),
            row("shop-old-1", Some("shop"), "exited"),
            row("registry", None, "running"),
            row("lonely", None, "created"),
        ];
        let cpu = |n: &str| if n == "registry" { 2000 } else { 1000 };
        let mut w = Watch::new(4, 0, None, None);
        let read = w.to_read(&rows);
        assert_eq!(
            read.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(),
            ["shop-web-1", "registry"]
        );
        let first = w.frame(1, &rows, readings(&read, 1, cpu));
        // Rows are known, numbers wait for a second reading; the restarting one comes last.
        assert_eq!(
            first
                .containers
                .iter()
                .map(|r| (r.name.as_str(), r.sample.is_some()))
                .collect::<Vec<_>>(),
            [
                ("registry", false),
                ("shop-web-1", false),
                ("shop-worker-1", false)
            ]
        );
        assert_eq!((first.running, first.matched, first.not_running), (2, 2, 2));
        assert_eq!(first.not_running_names, ["lonely", "shop-old-1"]);
        let read = w.to_read(&rows);
        let second = w.frame(2, &rows, readings(&read, 3, cpu));
        // registry: 2000 ns a second over 4000 ns of 4 CPUs = 200 %.
        assert_eq!(second.containers[0].name, "registry");
        assert_eq!(
            second.containers[0].sample.as_ref().unwrap().cpu_percent,
            200.0
        );
        assert_eq!(
            second.containers[1].sample.as_ref().unwrap().cpu_percent,
            100.0
        );

        // A project's watch, with a name filter.
        let mut w = Watch::new(4, 0, Some("shop".into()), Some("WEB".into()));
        let read = w.to_read(&rows);
        let frame = w.frame(1, &rows, readings(&read, 1, |_| 1));
        assert_eq!(
            frame
                .containers
                .iter()
                .map(|r| r.name.as_str())
                .collect::<Vec<_>>(),
            ["shop-web-1"]
        );
        assert_eq!((frame.running, frame.matched, frame.not_running), (1, 1, 1));
    }

    #[test]
    fn over_the_cap_the_busiest_are_found_then_read_alone() {
        // 60 containers; c-NN uses NN ms of CPU a second.
        let rows: Vec<ContainerRow> = (0..60)
            .map(|i| row(&format!("c-{i:02}"), None, "running"))
            .collect();
        let cpu = |name: &str| name[2..].parse::<u64>().unwrap() * 10;
        let mut w = Watch::new(4, 0, None, None);
        // The first two ticks read every one: the second finds the busiest.
        for second in [1, 2] {
            let read = w.to_read(&rows);
            assert_eq!(read.len(), 60);
            let frame = w.frame(u64::from(second), &rows, readings(&read, second, cpu));
            assert_eq!(frame.containers.len(), WATCH_CAP);
            assert_eq!((frame.running, frame.matched), (60, 60));
        }
        // Then only the 50 busiest, until the next full round.
        let read = w.to_read(&rows);
        assert_eq!(read.len(), WATCH_CAP);
        assert!(read.iter().all(|r| cpu(&r.name) >= 100), "{read:?}");
        let frame = w.frame(3, &rows, readings(&read, 3, cpu));
        assert_eq!(frame.containers[0].name, "c-59");
        assert_eq!(frame.containers[49].name, "c-10");
        assert!(frame.containers.iter().all(|r| r.sample.is_some()));
        for tick in 3..RANK_EVERY {
            assert_eq!(w.to_read(&rows).len(), WATCH_CAP, "tick {tick}");
            let read = w.to_read(&rows);
            let _ = w.frame(
                tick,
                &rows,
                readings(&read, u32::try_from(tick).unwrap() + 1, cpu),
            );
        }
        assert_eq!(w.to_read(&rows).len(), 60);
    }
}
