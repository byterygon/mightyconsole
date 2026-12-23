//! Connecting with a stored profile (DOC-25 §3.4.7): `<tool>.connect { profileId }` and
//! `<tool>.test { draft, basedOn? }`. The tools ask the [`Hub`] for the profile they connect
//! with; the Hub asks the profile store ([`StoredProfiles`], set at start), which checks who may
//! use the profile, opens its secrets and builds the tool's connect profile. A secret reaches the
//! tool's client and nothing else: no answer, log line or audit entry holds one.
//!
//! No connect takes a profile or a secret from the browser: the one place a secret arrives in a
//! call is a draft's, in `<tool>.test` (and `temporal.testCodec`), redacted, for that call only.

use std::collections::BTreeMap;
use std::fmt;
use std::sync::Arc;

use ambidex::Ctx;
use schemars::JsonSchema;
use security_types::{Principal, TargetRef};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use ts_rs::TS;

use super::{Hub, ToolError, ToolErrorKind};

/// A tool's connect profile, built from a stored or draft record with its secrets, and the
/// target the connection acts on.
pub struct Resolved {
    /// The tool's connect profile as JSON (secrets included): deserialized by the tool at once.
    pub profile: Value,
    pub target: TargetRef,
    /// The route the profile connects through (DOC-23), with its secrets; `None` for Direct.
    pub route: Option<super::route::ResolvedRoute>,
}

/// A profile the codec endpoint serves with the server's own client.
pub struct ServedCodec {
    pub id: String,
    /// Changes when anything the connection is built from changes (fields, secrets, hops).
    pub stamp: String,
    pub resolved: Resolved,
}

impl fmt::Debug for Resolved {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Resolved")
            .field("profile", &"<redacted>")
            .field("target", &self.target)
            .field("route", &self.route.as_ref().map(|r| &r.name))
            .finish()
    }
}

/// The profile store, as the tools see it.
pub trait StoredProfiles: Send + Sync {
    /// The connect profile of the stored profile `profile_id` of `tool`, which `p` may use.
    fn connect(&self, p: &Principal, tool: &str, profile_id: &str) -> Result<Resolved, ToolError>;

    /// What [`StoredProfiles::connect`] gives now, as a digest: another one when the profile, its
    /// secrets or a hop changed.
    fn stamp(&self, p: &Principal, tool: &str, profile_id: &str) -> Result<String, ToolError>;

    /// The connect profile of a draft (Test connection of the profile form), its missing
    /// secrets filled from `based_on` when `p` may edit it and the draft's target fields equal
    /// the stored ones (§3.4.8).
    fn test(
        &self,
        p: &Principal,
        tool: &str,
        draft: TestDraft,
        based_on: Option<&str>,
    ) -> Result<Resolved, ToolError>;

    /// The Schema Registry (`schemaRegistry` and its secrets, as the connect profile has it) of
    /// the stored profile `profile_id`, which `p` may use, as [`Resolved::profile`] beside the
    /// connection's route; `None` when it has none.
    fn registry(&self, p: &Principal, profile_id: &str) -> Result<Option<Resolved>, ToolError>;

    /// Whether `p` may edit the stored profile `profile_id` (an editor of an API deletes its
    /// samples, DOC-30 §3.6).
    fn may_edit(&self, p: &Principal, profile_id: &str) -> Result<bool, ToolError>;

    /// Whether `p` may read the stored profile `profile_id`.
    fn may_read(&self, p: &Principal, profile_id: &str) -> Result<bool, ToolError>;

    /// Whether `p` holds `perm` on `target`, as a call would be decided (its own personal
    /// profile, a workspace's, its roles): a tool's question that one procedure permission cannot
    /// answer (a Databases session is read only without `db.write`, DOC-33).
    fn permits(&self, p: &Principal, perm: &str, target: &TargetRef) -> bool;

    /// The API `profile_id` as the background check fetches its spec, with no person behind it
    /// (DOC-30 §3.17.6, OQ 70): only an API reached directly, with only the secrets a spec fetch
    /// uses. `None` for another tool, an API with a Reached from, or one gone.
    fn api_for_sync(&self, profile_id: &str) -> Result<Option<(Value, TargetRef)>, ToolError>;

    /// The Temporal profiles that serve as a codec endpoint and may be opened with no person
    /// behind it (TSK-146, DOC-25 OQ 9): shared and workspace ones, as `connect` builds them.
    fn codec_served(&self) -> Result<Vec<ServedCodec>, ToolError>;

    /// The Schema Registry of a draft of `tool`, filled as [`StoredProfiles::test`] fills it,
    /// with the draft's route.
    fn test_registry(
        &self,
        p: &Principal,
        tool: &str,
        draft: TestDraft,
        based_on: Option<&str>,
    ) -> Result<Resolved, ToolError>;
}

/// The profile form's draft, for `<tool>.test`.
#[derive(Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TestDraft {
    /// The profile's name as typed; "draft" when empty.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub name: Option<String>,
    /// The record's `fields` (DOC-21 §4.2), without secrets.
    #[ts(type = "unknown")]
    pub fields: Value,
    #[serde(default)]
    #[ts(optional = nullable, type = "unknown")]
    pub extras: Option<Value>,
    /// The secrets typed in the form, by field path: used for this call only, never stored,
    /// logged or audited. `{}` when none was typed.
    pub secrets: BTreeMap<String, String>,
    /// The form's Reached from (DOC-29); left out, the stored one (or the route) decides.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub line: Option<crate::profiles::lines::LineInput>,
}

impl fmt::Debug for TestDraft {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TestDraft")
            .field("name", &self.name)
            .field("fields", &self.fields)
            .field("secrets", &self.secrets.keys().collect::<Vec<_>>())
            .finish_non_exhaustive()
    }
}

/// Input of every `<tool>.test`.
#[derive(Debug, Clone, Serialize, Deserialize, TS, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ToolTestInput {
    pub draft: TestDraft,
    /// The stored profile the form edits, whose secrets fill those the draft leaves empty.
    #[serde(default)]
    #[ts(optional = nullable)]
    pub based_on: Option<String>,
}

fn no_store(tool: &str) -> ToolError {
    ToolError::new(
        ToolErrorKind::Remote,
        tool,
        "this server keeps no profiles (the codegen router)",
    )
}

async fn blocking<T: Send + 'static>(
    tool: &str,
    work: impl FnOnce() -> Result<T, ToolError> + Send + 'static,
) -> Result<T, ToolError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|e| ToolError::new(ToolErrorKind::Remote, tool, e.to_string()))?
}

/// A tool that does not connect through routes yet refuses a profile that names one: it never
/// connects Direct instead (DOC-23 (v)).
fn direct_only(tool: &str, resolved: &Resolved) -> Result<(), ToolError> {
    match &resolved.route {
        None => Ok(()),
        Some(route) => Err(ToolError::invalid(
            tool,
            "routeId",
            format!(
                "{tool} does not connect through routes yet: choose Direct instead of route {}",
                route.name
            ),
        )),
    }
}

fn parse<T: DeserializeOwned>(tool: &str, resolved: Resolved) -> Result<(T, TargetRef), ToolError> {
    let target = resolved.target;
    // serde's message can quote the value it stopped at, which may be a secret: none is kept.
    let profile = serde_json::from_value(resolved.profile).map_err(|_| {
        ToolError::invalid(
            tool,
            "profileId",
            format!(
                "the profile's fields do not read as a {tool} profile: open it and save it again"
            ),
        )
    })?;
    Ok((profile, target))
}

impl Hub {
    /// Sets the profile store (once, at start). The Hub keeps a weak reference: the store holds
    /// the Hub, and the server owns both.
    pub fn set_stored_profiles(&self, profiles: &Arc<dyn StoredProfiles>) {
        let _ = self.profiles.set(Arc::downgrade(profiles));
    }

    fn stored_profiles(&self, tool: &str) -> Result<Arc<dyn StoredProfiles>, ToolError> {
        self.profiles
            .get()
            .and_then(std::sync::Weak::upgrade)
            .ok_or_else(|| no_store(tool))
    }

    /// Whether the caller may edit the stored profile `profile_id`.
    pub async fn may_edit_profile(
        &self,
        ctx: &Ctx,
        tool: &'static str,
        profile_id: String,
    ) -> Result<bool, ToolError> {
        let store = self.stored_profiles(tool)?;
        let p = ctx.principal().clone();
        blocking(tool, move || store.may_edit(&p, &profile_id)).await
    }

    /// [`StoredProfiles::permits`] for the caller, decided now: a role change applies from the
    /// next question.
    pub async fn permits(
        &self,
        ctx: &Ctx,
        tool: &'static str,
        perm: &'static str,
        target: &TargetRef,
    ) -> Result<bool, ToolError> {
        let store = self.stored_profiles(tool)?;
        let p = ctx.principal().clone();
        let target = target.clone();
        blocking(tool, move || Ok(store.permits(&p, perm, &target))).await
    }

    /// [`StoredProfiles::codec_served`]. In-process only.
    pub async fn codec_served(&self) -> Result<Vec<ServedCodec>, ToolError> {
        let store = self.stored_profiles("temporal")?;
        blocking("temporal", move || store.codec_served()).await
    }

    /// [`StoredProfiles::api_for_sync`], built into the tool's connect profile. In-process only:
    /// no procedure reaches it.
    pub async fn api_for_sync<T: DeserializeOwned + Send + 'static>(
        &self,
        tool: &'static str,
        profile_id: String,
    ) -> Result<Option<(T, TargetRef)>, ToolError> {
        let store = self.stored_profiles(tool)?;
        let found = blocking(tool, move || store.api_for_sync(&profile_id)).await?;
        found
            .map(|(profile, target)| {
                parse(
                    tool,
                    Resolved {
                        profile,
                        target,
                        route: None,
                    },
                )
            })
            .transpose()
    }

    /// Sends `event` to the sessions whose principal passes `also` and may read the stored
    /// profile `profile_id`.
    pub async fn publish_to_readers(
        self: &Arc<Self>,
        tool: &'static str,
        profile_id: String,
        event: crate::core::AppEvent,
        also: impl Fn(&Principal) -> bool + Send + 'static,
    ) -> Result<(), ToolError> {
        let store = self.stored_profiles(tool)?;
        let hub = Arc::clone(self);
        blocking(tool, move || {
            hub.publish_where(&event, |p| {
                also(p) && store.may_read(p, &profile_id).unwrap_or(false)
            });
            Ok(())
        })
        .await
    }

    /// The stored profile a `<tool>.connect` names, built into the tool's connect profile, with
    /// the target the handle acts on.
    pub async fn connect_profile<T: DeserializeOwned + Send + 'static>(
        &self,
        ctx: &Ctx,
        tool: &'static str,
        profile_id: String,
    ) -> Result<(T, TargetRef), ToolError> {
        let store = self.stored_profiles(tool)?;
        let p = ctx.principal().clone();
        let resolved = blocking(tool, move || store.connect(&p, tool, &profile_id)).await?;
        direct_only(tool, &resolved)?;
        parse(tool, resolved)
    }

    /// [`Hub::connect_profile`] for a tool that connects through routes: the profile and how its
    /// connections go out.
    pub async fn connect_profile_via<T: DeserializeOwned + Send + 'static>(
        &self,
        ctx: &Ctx,
        tool: &'static str,
        profile_id: String,
    ) -> Result<(T, TargetRef, super::route::Via), ToolError> {
        let store = self.stored_profiles(tool)?;
        let p = ctx.principal().clone();
        let mut resolved = blocking(tool, move || store.connect(&p, tool, &profile_id)).await?;
        let via = self.via(tool, resolved.route.take())?;
        let (profile, target) = parse(tool, resolved)?;
        Ok((profile, target, via))
    }

    /// [`StoredProfiles::stamp`] for the caller.
    pub async fn profile_stamp(
        &self,
        ctx: &Ctx,
        tool: &'static str,
        profile_id: String,
    ) -> Result<String, ToolError> {
        let store = self.stored_profiles(tool)?;
        let p = ctx.principal().clone();
        blocking(tool, move || store.stamp(&p, tool, &profile_id)).await
    }

    /// [`Hub::test_profile`] for a tool that connects through routes.
    pub async fn test_profile_via<T: DeserializeOwned + Send + 'static>(
        &self,
        ctx: &Ctx,
        tool: &'static str,
        input: ToolTestInput,
    ) -> Result<(T, TargetRef, super::route::Via), ToolError> {
        let store = self.stored_profiles(tool)?;
        let p = ctx.principal().clone();
        let mut resolved = blocking(tool, move || {
            store.test(&p, tool, input.draft, input.based_on.as_deref())
        })
        .await?;
        let via = self.via(tool, resolved.route.take())?;
        let (profile, target) = parse(tool, resolved)?;
        Ok((profile, target, via))
    }

    /// How a connection of `tool` goes out through `route` (Direct without one).
    pub fn via(
        &self,
        tool: &str,
        route: Option<super::route::ResolvedRoute>,
    ) -> Result<super::route::Via, ToolError> {
        Ok(match route {
            None => super::route::Via::Direct,
            Some(route) => {
                super::route::Via::Route(Arc::new(route.routed(tool, self.session_pool().clone())?))
            }
        })
    }

    /// The draft profile of a `<tool>.test`, with the target the test acts on.
    pub async fn test_profile<T: DeserializeOwned + Send + 'static>(
        &self,
        ctx: &Ctx,
        tool: &'static str,
        input: ToolTestInput,
    ) -> Result<(T, TargetRef), ToolError> {
        let store = self.stored_profiles(tool)?;
        let p = ctx.principal().clone();
        let resolved = blocking(tool, move || {
            store.test(&p, tool, input.draft, input.based_on.as_deref())
        })
        .await?;
        direct_only(tool, &resolved)?;
        parse(tool, resolved)
    }
}

impl Hub {
    /// The Schema Registry of the stored profile the handle `conn_id` was opened with (DOC-25
    /// §3.4.7: `messaging.registry.set` takes no secret), and how its connections go out (the
    /// connection's path); `None` when the profile has none.
    pub async fn stored_registry<T: DeserializeOwned + Send + 'static>(
        &self,
        ctx: &Ctx,
        conn_id: &str,
    ) -> Result<Option<(T, super::route::Via)>, ToolError> {
        const SYSTEM: &str = "messaging";
        let session = &ctx.session().id;
        let (_, target) = self
            .handle_target(session, conn_id)
            .ok_or_else(|| ToolError::connection_gone(SYSTEM))?;
        let id = security_types::ProfileTarget::of(&target)
            .map(|t| t.profile.to_owned())
            .ok_or_else(|| {
                ToolError::invalid(SYSTEM, "connId", "this connection has no stored profile")
            })?;
        let store = self.stored_profiles(SYSTEM)?;
        let p = ctx.principal().clone();
        let found = blocking(SYSTEM, move || store.registry(&p, &id)).await?;
        found
            .map(|resolved| {
                let via = self.via(SYSTEM, resolved.route)?;
                let registry = serde_json::from_value(resolved.profile).map_err(|_| {
                    ToolError::invalid(
                        SYSTEM,
                        "connId",
                        "the profile's Schema Registry does not read",
                    )
                })?;
                Ok((registry, via))
            })
            .transpose()
    }

    /// The Schema Registry of a profile form's draft (`messaging.registry.test`), and how its
    /// connections go out (the draft's path).
    pub async fn draft_registry<T: DeserializeOwned + Send + 'static>(
        &self,
        ctx: &Ctx,
        tool: String,
        input: ToolTestInput,
    ) -> Result<(T, super::route::Via), ToolError> {
        const SYSTEM: &str = "messaging";
        let store = self.stored_profiles(SYSTEM)?;
        let p = ctx.principal().clone();
        let resolved = blocking(SYSTEM, move || {
            store.test_registry(&p, &tool, input.draft, input.based_on.as_deref())
        })
        .await?;
        let registry = serde_json::from_value(resolved.profile).map_err(|_| {
            ToolError::invalid(
                SYSTEM,
                "draft",
                "the draft has no Schema Registry: give its URL",
            )
        })?;
        Ok((registry, self.via(SYSTEM, resolved.route)?))
    }
}
