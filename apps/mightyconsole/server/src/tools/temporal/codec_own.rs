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

use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use super::client::{self, TemporalClient};
use super::{TOOL, codec};
use crate::core::Hub;
use crate::core::stored::ServedCodec;

/// How often the served profiles are compared with the stored ones.
const EVERY: Duration = Duration::from_secs(2);

/// What to close and what to open: `have` and `want` map a profile id to its stamp.
fn plan(
    have: &HashMap<String, String>,
    want: &HashMap<String, String>,
) -> (Vec<String>, Vec<String>) {
    let close = have
        .iter()
        .filter(|(id, stamp)| want.get(*id) != Some(stamp))
        .map(|(id, _)| id.clone())
        .collect();
    let open = want
        .iter()
        .filter(|(id, stamp)| have.get(*id) != Some(stamp))
        .map(|(id, _)| id.clone())
        .collect();
    (close, open)
}

async fn open(hub: &Hub, served: ServedCodec) -> Option<(String, String, Arc<TemporalClient>)> {
    let ServedCodec {
        id,
        stamp,
        mut resolved,
    } = served;
    let via = hub.via(TOOL, resolved.route.take()).ok()?;
    let profile = serde_json::from_value(resolved.profile).ok()?;
    let client = client::connect_via(&profile, via).await.ok()?;
    Some((id, stamp, Arc::new(client)))
}

/// One comparison; `own` is what is open now (id → stamp and client).
async fn reconcile(hub: &Hub, own: &mut HashMap<String, (String, Arc<TemporalClient>)>) {
    // A store that does not answer leaves what is open as it is.
    let Ok(served) = hub.codec_served().await else {
        return;
    };
    let want: HashMap<String, String> = served
        .iter()
        .map(|s| (s.id.clone(), s.stamp.clone()))
        .collect();
    let have = own
        .iter()
        .map(|(id, (stamp, _))| (id.clone(), stamp.clone()))
        .collect();
    let (close, to_open) = plan(&have, &want);
    for id in close {
        own.remove(&id);
        codec::unserve(&id);
    }
    for served in served.into_iter().filter(|s| to_open.contains(&s.id)) {
        if let Some((id, stamp, client)) = open(hub, served).await {
            codec::register_own(&id, &client);
            own.insert(id, (stamp, client));
        }
    }
}

/// Compares the stored profiles with the open clients every 2 s; the clients close with the task.
pub fn spawn(hub: Arc<Hub>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut own = HashMap::new();
        let mut tick = tokio::time::interval(EVERY);
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        loop {
            tick.tick().await;
            reconcile(&hub, &mut own).await;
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

    #[test]
    fn a_profile_is_opened_followed_and_closed() {
        let none = m(&[]);
        // Served with no person connected: opened.
        assert_eq!(
            plan(&none, &m(&[("a", "1")])),
            (vec![], vec!["a".to_owned()])
        );
        // Unchanged: left alone.
        assert_eq!(plan(&m(&[("a", "1")]), &m(&[("a", "1")])), (vec![], vec![]));
        // Changed: closed and opened again.
        assert_eq!(
            plan(&m(&[("a", "1")]), &m(&[("a", "2")])),
            (vec!["a".to_owned()], vec!["a".to_owned()])
        );
        // Deleted, or the switch turned off: closed.
        assert_eq!(
            plan(&m(&[("a", "1")]), &none),
            (vec!["a".to_owned()], vec![])
        );
    }
}
