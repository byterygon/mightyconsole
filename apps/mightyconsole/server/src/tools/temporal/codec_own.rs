//! The codec endpoint's own clients (TSK-146, DOC-25 Open question 9): for every shared or
//! workspace Temporal profile with "Serve as a codec endpoint" on, the server opens and keeps its
//! own client, with the stored profile's secrets, through its route and the outbound policy. No
//! person has to be connected. It follows the profile: reopened when anything the connection is
//! built from changes, closed when the profile is deleted or the switch goes off.
//!
//! A personal profile is not opened here (its secrets are its owner's): it keeps being served
//! through its owner's connection (DOC-25 Open question 28 (c)).
//!
//! Who may use the endpoint is unchanged: Temporal decides with the caller's own token. The
//! server's credentials never stand in for it (see [`super::codec`]).

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use tokio::task::{AbortHandle, JoinSet};

use super::client::{self, TemporalClient};
use super::{TOOL, codec};
use crate::core::Hub;
use crate::core::stored::ServedCodec;

/// How often the served profiles are compared with the stored ones.
const EVERY: Duration = Duration::from_secs(2);
/// The longest wait between two attempts to connect one profile.
const MAX_WAIT: Duration = Duration::from_secs(60);

/// The wait after the `fails`th failure in a row: 2 s, doubling, up to [`MAX_WAIT`]. A login
/// through an SSH hop must not be tried every 2 s for ever.
fn wait_after(fails: u32) -> Duration {
    EVERY
        .saturating_mul(1u32 << fails.saturating_sub(1).min(6))
        .min(MAX_WAIT)
}

type Done<T> = (String, String, Option<Arc<T>>);

/// What is open, what is being opened and what failed, per profile id. A close never waits for a
/// connect: connects run in their own tasks and a result nobody wants any more is dropped.
struct Opener<T> {
    /// id → stamp it was opened with, and the client.
    own: HashMap<String, (String, Arc<T>)>,
    /// id → stamp being connected, and how to stop it.
    pending: HashMap<String, (String, AbortHandle)>,
    /// id → stamp, failures in a row, not before.
    failed: HashMap<String, (String, u32, Instant)>,
    /// What is wanted now: id → stamp.
    want: HashMap<String, String>,
    /// The connects; dropped (and so stopped) with the opener.
    tasks: JoinSet<Done<T>>,
}

impl<T: Send + Sync + 'static> Opener<T> {
    fn new() -> Self {
        Opener {
            own: HashMap::new(),
            pending: HashMap::new(),
            failed: HashMap::new(),
            want: HashMap::new(),
            tasks: JoinSet::new(),
        }
    }

    /// The stored profiles now (id, stamp): the ids to stop serving, and those to start
    /// connecting. Never waits.
    fn apply(&mut self, want: HashMap<String, String>, now: Instant) -> (Vec<String>, Vec<String>) {
        self.want = want;
        let stale = |have: &str, id: &String, want: &HashMap<String, String>| {
            want.get(id).map(String::as_str) != Some(have)
        };
        let mut closed = Vec::new();
        let want = &self.want;
        self.own.retain(|id, (stamp, _)| {
            let keep = !stale(stamp, id, want);
            if !keep {
                closed.push(id.clone());
            }
            keep
        });
        self.pending.retain(|id, (stamp, handle)| {
            let keep = !stale(stamp, id, want);
            if !keep {
                handle.abort();
            }
            keep
        });
        self.failed
            .retain(|id, (stamp, ..)| !stale(stamp, id, want));
        let to_open = self
            .want
            .iter()
            .filter(|(id, stamp)| {
                self.own.get(*id).is_none_or(|(s, _)| s != *stamp)
                    && self.pending.get(*id).is_none_or(|(s, _)| s != *stamp)
                    && self.failed.get(*id).is_none_or(|(.., at)| *at <= now)
            })
            .map(|(id, _)| id.clone())
            .collect();
        (closed, to_open)
    }

    /// Runs a connect for `id` as wanted at `stamp`.
    fn start(
        &mut self,
        id: String,
        stamp: String,
        connect: impl Future<Output = Option<Arc<T>>> + Send + 'static,
    ) {
        let (task_id, task_stamp) = (id.clone(), stamp.clone());
        let handle = self
            .tasks
            .spawn(async move { (task_id, task_stamp, connect.await) });
        self.pending.insert(id, (stamp, handle));
    }

    /// A connect ended: the client when it is still wanted, `None` when it failed (tried again
    /// after a longer wait) or nobody wants it any more.
    fn finish(&mut self, (id, stamp, client): Done<T>, now: Instant) -> Option<Arc<T>> {
        if self.pending.get(&id).is_some_and(|(s, _)| *s == stamp) {
            self.pending.remove(&id);
        }
        if self.want.get(&id) != Some(&stamp) {
            return None;
        }
        match client {
            Some(client) => {
                self.failed.remove(&id);
                self.own.insert(id, (stamp, Arc::clone(&client)));
                Some(client)
            }
            None => {
                let fails = self.failed.get(&id).map_or(0, |(_, n, _)| *n) + 1;
                self.failed
                    .insert(id, (stamp, fails, now + wait_after(fails)));
                None
            }
        }
    }
}

async fn open(hub: Arc<Hub>, served: ServedCodec) -> Option<Arc<TemporalClient>> {
    let mut resolved = served.resolved;
    let via = hub.via(TOOL, resolved.route.take()).ok()?;
    let profile = serde_json::from_value(resolved.profile).ok()?;
    client::connect_via(&profile, via).await.ok().map(Arc::new)
}

/// The stored profiles against the open clients, every 2 s; the clients and the connects in
/// progress end with the task.
pub fn spawn(hub: Arc<Hub>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut opener = Opener::new();
        let mut tick = tokio::time::interval(EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tokio::select! {
                _ = tick.tick() => {
                    // A store that does not answer leaves things as they are.
                    let Ok(served) = hub.codec_served().await else { continue };
                    let want: HashMap<_, _> =
                        served.iter().map(|s| (s.id.clone(), s.stamp.clone())).collect();
                    // A person's connection serves personal profiles only.
                    codec::manage(want.keys().cloned().collect::<HashSet<_>>());
                    let (closed, to_open) = opener.apply(want, Instant::now());
                    for id in closed {
                        codec::unserve(&id);
                    }
                    for s in served.into_iter().filter(|s| to_open.contains(&s.id)) {
                        let (id, stamp) = (s.id.clone(), s.stamp.clone());
                        opener.start(id, stamp, open(Arc::clone(&hub), s));
                    }
                }
                Some(done) = opener.tasks.join_next(), if !opener.tasks.is_empty() => {
                    if let Ok(done) = done {
                        let id = done.0.clone();
                        if let Some(client) = opener.finish(done, Instant::now()) {
                            codec::register_own(&id, &client);
                        }
                    }
                }
            }
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn m(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
            .collect()
    }

    fn done(id: &str, stamp: &str, ok: bool) -> Done<u8> {
        (id.into(), stamp.into(), ok.then(|| Arc::new(1)))
    }

    #[tokio::test]
    async fn a_profile_is_opened_followed_and_closed() {
        let now = Instant::now();
        let mut o = Opener::<u8>::new();
        // Served with no person connected: opened.
        assert_eq!(
            o.apply(m(&[("a", "1")]), now),
            (vec![], vec!["a".to_owned()])
        );
        assert!(o.finish(done("a", "1", true), now).is_some());
        // Unchanged: left alone.
        assert_eq!(o.apply(m(&[("a", "1")]), now), (vec![], vec![]));
        // Changed: closed, opened again.
        assert_eq!(
            o.apply(m(&[("a", "2")]), now),
            (vec!["a".to_owned()], vec!["a".to_owned()])
        );
        // The switch off or a delete: closed.
        assert!(o.finish(done("a", "2", true), now).is_some());
        assert_eq!(o.apply(m(&[]), now), (vec!["a".to_owned()], vec![]));
    }

    #[tokio::test]
    async fn a_connect_that_hangs_does_not_delay_a_close_and_a_late_result_is_dropped() {
        let now = Instant::now();
        let mut o = Opener::<u8>::new();
        // "a" is open; "b" hangs.
        o.apply(m(&[("a", "1"), ("b", "1")]), now);
        o.finish(done("a", "1", true), now);
        o.start("b".into(), "1".into(), std::future::pending());
        // "a" is deleted while "b" is still connecting: the close is at once.
        let (closed, to_open) = o.apply(m(&[("b", "1")]), now);
        assert_eq!((closed, to_open), (vec!["a".to_owned()], vec![]));
        // "b" changed: the attempt at the old stamp is stopped, a new one is wanted.
        let (_, to_open) = o.apply(m(&[("b", "2")]), now);
        assert_eq!(to_open, vec!["b".to_owned()]);
        assert!(o.pending.is_empty());
        // A result for the old stamp that arrives anyway is dropped; the profile gone, too.
        assert!(o.finish(done("b", "1", true), now).is_none());
        assert!(o.own.is_empty());
        o.apply(m(&[]), now);
        assert!(o.finish(done("b", "2", true), now).is_none());
        assert!(o.own.is_empty());
    }

    #[tokio::test]
    async fn a_failing_profile_waits_longer_each_time_and_starts_over_when_it_changes() {
        let waits: Vec<u64> = (1..=8).map(|n| wait_after(n).as_secs()).collect();
        assert_eq!(waits, [2, 4, 8, 16, 32, 60, 60, 60]);
        let now = Instant::now();
        let mut o = Opener::<u8>::new();
        o.apply(m(&[("a", "1")]), now);
        o.finish(done("a", "1", false), now);
        // Not before the wait is over.
        assert!(
            o.apply(m(&[("a", "1")]), now + Duration::from_secs(1))
                .1
                .is_empty()
        );
        assert_eq!(
            o.apply(m(&[("a", "1")]), now + Duration::from_secs(2))
                .1
                .len(),
            1
        );
        o.finish(done("a", "1", false), now + Duration::from_secs(2));
        assert!(
            o.apply(m(&[("a", "1")]), now + Duration::from_secs(5))
                .1
                .is_empty()
        );
        // A change of the profile is tried at once.
        assert_eq!(
            o.apply(m(&[("a", "2")]), now + Duration::from_secs(5))
                .1
                .len(),
            1
        );
    }
}
