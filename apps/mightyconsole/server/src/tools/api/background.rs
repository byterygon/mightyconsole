//! The background check (DOC-30 §3.17.6): every 15 minutes the server syncs the spec, and the
//! gRPC and GraphQL schemas (DOC-41 §5.1), of every API
//! someone opened in the last 14 days, as `system:api-sync` with the spec link's credential,
//! audited as `api.spec.sync` (trigger `background`). A version that breaks callers is announced
//! as a sync on open is.
//!
//! With no person behind it, it reaches only the APIs with no Reached from, and opens only what
//! fetching the spec needs (OQ 70, [`crate::core::Hub::api_for_sync`]). One API at a time, and an
//! API synced or tried lately is left alone (`super::is_fresh`).

use std::sync::Arc;
use std::time::Duration;

use security_types::{Principal, PrincipalKind, SessionId, TenantId};

use super::{
    ConnectApiProfile, OPENED_WINDOW_MS, Recorded, TOOL, announce, stale, sync, sync_schema,
};
use crate::core::Hub;
use crate::core::route::Via;

/// How often the check runs.
pub const EVERY: Duration = Duration::from_secs(15 * 60);
/// The longest one API's sync may take, as `api.spec.sync`'s default deadline.
const SYNC_DEADLINE: Duration = Duration::from_secs(120);
/// Who the check is in the audit log.
pub const PRINCIPAL: &str = "system:api-sync";

/// Runs the check once at `now` (Unix ms); returns how many APIs it synced.
pub async fn check_due(hub: &Arc<Hub>, now: u64) -> usize {
    let Some(store) = hub.store() else {
        return 0;
    };
    let since = now.saturating_sub(OPENED_WINDOW_MS);
    let ids = {
        let store = Arc::clone(&store);
        tokio::task::spawn_blocking(move || store.api_opened_profiles(since)).await
    };
    let Ok(Ok(ids)) = ids else {
        return 0;
    };
    let mut synced = 0;
    for id in ids {
        let Ok(Some((profile, target))) = hub
            .api_for_sync::<ConnectApiProfile>(TOOL, id.clone())
            .await
        else {
            continue;
        };
        let profile = Arc::new(profile);
        let found = {
            let (store, id, profile) = (Arc::clone(&store), id.clone(), Arc::clone(&profile));
            tokio::task::spawn_blocking(move || stale(&store, &id, &profile, now)).await
        };
        let (spec, schemas) = found.unwrap_or_default();
        let recorded = || Recorded {
            principal: principal(),
            target: target.clone(),
            parent: String::new(),
        };
        if spec {
            let work = sync::sync(
                Arc::clone(&store),
                &id,
                &profile,
                Via::Direct,
                PRINCIPAL,
                false,
            );
            let done = tokio::time::timeout(SYNC_DEADLINE, work)
                .await
                .unwrap_or_else(|_| {
                    Err(crate::core::ToolError::new(
                        crate::core::ToolErrorKind::Remote,
                        TOOL,
                        "the sync took more than 2 minutes",
                    ))
                });
            recorded().write(hub, None, &id, done.as_ref());
            if let Ok(out) = &done {
                synced += 1;
                announce(hub, Arc::clone(&store), id.clone(), out).await;
            }
        }
        // Each has a deadline of its own.
        for kind in schemas {
            let (store, id) = (Arc::clone(&store), id.clone());
            let done = sync_schema(kind, hub, store, id, &profile, Via::Direct, recorded()).await;
            synced += usize::from(done);
        }
    }
    synced
}

/// Empties every trash of what is past its time and runs [`check_due`], every [`EVERY`], the first time one interval after start.
pub fn spawn(hub: Arc<Hub>) -> tokio::task::JoinHandle<()> {
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(EVERY);
        // A run longer than the interval is not followed by the ones it missed at once.
        tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        tick.tick().await;
        loop {
            tick.tick().await;
            let now = security_types::unix_now_ms();
            if let Some(store) = hub.store() {
                // A failed sweep runs again at the next tick; a list leaves out the old rows anyway.
                let _ = tokio::task::spawn_blocking(move || store.sweep_api_trash(now)).await;
            }
            check_due(&hub, now).await;
        }
    })
}

fn principal() -> Principal {
    Principal {
        kind: PrincipalKind::System,
        id: PRINCIPAL.to_owned(),
        tenant: TenantId::new("default"),
        on_behalf_of: None,
        roles: Vec::new(),
        session: SessionId::new("-"),
    }
}
