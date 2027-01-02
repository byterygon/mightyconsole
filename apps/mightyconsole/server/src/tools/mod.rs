//! The tools built into the server (Mightyconsole spec §2.2, "The tool contract").
//!
//! A tool is one module, `tools/<tool>/`, exposing one `#[rpc::router(namespace = "<tool>")]`
//! API (dotted sub-namespaces such as `nats.kv` are allowed) and nothing else. It uses
//! [`crate::core`] (live handles, terminals, stream progress, [`ToolError`]) and its own
//! libraries, never another tool. Its procedures:
//!
//! - `<tool>.connect { profileId }` (mutation, Read, audited) opens the tool's client from a
//!   stored profile, its secrets opened on the server ([`crate::core::stored`],
//!   [`crate::profiles::connect`]), and returns a `connId` ([`Hub::insert_for`]);
//!   `<tool>.disconnect { connId }` (mutation, Read) releases it, idempotently ([`Hub::remove`]).
//! - `<tool>.test { draft, basedOn? }` (mutation, Read, audited): Test connection of the profile
//!   form; `draft.secrets` is redacted and used for that call only.
//! - A tool's secret fields and the target fields guarding them are in
//!   [`crate::profiles::spec`]; it never takes a secret from the browser otherwise.
//! - Every other procedure names the `connId` and gets the handle with [`Hub::get`], or
//!   [`Hub::busy`] for a stream, so that the idle sweep leaves it alone while the stream runs.
//! - Streams select on the handle's token, so releasing the handle ends them.
//! - Names are `<tool>.<area>.<verb>`; live streams declare `timeout_max = "12h"`; every
//!   procedure is hidden from agents (the default); inputs holding secrets are in `redact`.
//!
//! [`ToolError`]: crate::core::ToolError
//! [`Hub::insert_for`]: crate::core::Hub::insert_for
//! [`Hub::remove`]: crate::core::Hub::remove
//! [`Hub::get`]: crate::core::Hub::get
//! [`Hub::busy`]: crate::core::Hub::busy

pub mod api;
pub mod db;
pub mod docker;
pub mod echo;
pub mod k8s;
pub mod kafka;
pub mod langgraph;
pub mod nats;
pub mod rabbitmq;
pub mod temporal;

use std::sync::Arc;

use ambidex::{RegistryError, Router};

use crate::api::ToolInfo;
use crate::core::Hub;

/// Every built-in tool, in the order of the UI's tool rail.
pub fn infos() -> Vec<ToolInfo> {
    vec![
        ToolInfo {
            id: echo::TOOL.into(),
            version: env!("CARGO_PKG_VERSION").into(),
        },
        ToolInfo {
            id: nats::TOOL.into(),
            version: nats::LIBRARY.into(),
        },
        ToolInfo {
            id: kafka::TOOL.into(),
            version: kafka::LIBRARY.into(),
        },
        ToolInfo {
            id: rabbitmq::TOOL.into(),
            version: rabbitmq::LIBRARY.into(),
        },
        ToolInfo {
            id: docker::TOOL.into(),
            // Docker over SSH (spec §10.7).
            version: "russh 0.65".into(),
        },
        ToolInfo {
            id: k8s::TOOL.into(),
            version: k8s::LIBRARY.into(),
        },
        ToolInfo {
            id: langgraph::TOOL.into(),
            // The LangGraph Server API through hyper (spec §11.5).
            version: "hyper 1.12".into(),
        },
        ToolInfo {
            id: api::TOOL.into(),
            // HTTP through hyper (DOC-30 §3.8.2).
            version: "hyper 1.12".into(),
        },
        ToolInfo {
            id: temporal::TOOL.into(),
            version: env!("CARGO_PKG_VERSION").into(),
        },
        ToolInfo {
            id: db::TOOL.into(),
            version: env!("CARGO_PKG_VERSION").into(),
        },
    ]
}

/// Mounts every tool's API on `router`.
pub fn mount(
    router: &Router,
    hub: &Arc<Hub>,
    api_sign_ins: &Arc<api::sign_in::SignIns>,
) -> Result<(), RegistryError> {
    router.mount(echo::EchoApi(Arc::clone(hub)))?;
    router.mount(echo::EchoMessagesApi(Arc::clone(hub)))?;
    router.mount(crate::vaults::login::VaultsApi(Arc::clone(hub)))?;
    router.mount(crate::vaults::login::VaultLoginApi(Arc::clone(hub)))?;
    nats::mount(router, hub)?;
    kafka::mount(router, hub)?;
    rabbitmq::mount(router, hub)?;
    docker::mount(router, hub)?;
    k8s::mount(router, hub)?;
    langgraph::mount(router, hub)?;
    router.mount(api::ApiApi(Arc::clone(hub)))?;
    router.mount(api::ApiSpecApi(Arc::clone(hub)))?;
    router.mount(api::requests::ApiRequestsApi(Arc::clone(hub)))?;
    router.mount(api::arrange::ApiArrangeApi(Arc::clone(hub)))?;
    router.mount(api::arrange::ApiTrashApi(Arc::clone(hub)))?;
    router.mount(api::search::ApiSearchApi(Arc::clone(hub)))?;
    router.mount(api::replace::ApiReplaceApi(Arc::clone(hub)))?;
    router.mount(api::transfer::procedures::ApiTransferApi(Arc::clone(hub)))?;
    router.mount(api::prefs::ApiPrefsApi(Arc::clone(hub)))?;
    router.mount(api::cookies::ApiCookiesApi(Arc::clone(hub)))?;
    router.mount(api::history::ApiHistoryApi(Arc::clone(hub)))?;
    router.mount(api::drift::ApiDriftApi(Arc::clone(hub)))?;
    let uploads = Arc::new(api::uploads::Uploads::new(
        api::uploads::IDLE,
        api::uploads::MAX_PERSON,
    ));
    router.mount(api::uploads::ApiUploadsApi::new(
        Arc::clone(hub),
        Arc::clone(&uploads),
    ))?;
    router.mount(api::schema::ApiSchemaApi::new(
        Arc::clone(hub),
        Arc::clone(&uploads),
    ))?;
    router.mount(api::wsdl::ApiWsdlApi::new(
        Arc::clone(hub),
        Arc::clone(&uploads),
    ))?;
    router.mount(api::runs::ApiRunsApi::new(
        Arc::clone(hub),
        Arc::clone(&uploads),
    ))?;
    router.mount(api::send::ApiSendApi(Arc::clone(hub), Arc::clone(&uploads)))?;
    router.mount(api::live::ApiLiveApi(Arc::clone(hub), uploads))?;
    router.mount(api::send::ApiResponseApi(Arc::clone(hub)))?;
    router.mount(api::mine_secrets::ApiMineSecretsApi(Arc::clone(hub)))?;
    router.mount(api::mine_certificate::ApiMineCertificateApi(Arc::clone(
        hub,
    )))?;
    router.mount(api::mine_schemes::ApiMineSchemesApi(Arc::clone(hub)))?;
    router.mount(api::variables_api::ApiVariablesApi(Arc::clone(hub)))?;
    router.mount(api::variables_api::ApiMyVariablesApi(Arc::clone(hub)))?;
    router.mount(api::sign_in::ApiSignInApi(
        Arc::clone(hub),
        Arc::clone(api_sign_ins),
    ))?;
    router.mount(api::sign_in::ApiTokensApi(Arc::clone(hub)))?;
    router.mount(api::samples::ApiSamplesApi(Arc::clone(hub)))?;
    router.mount(temporal::TemporalApi(Arc::clone(hub)))?;
    router.mount(temporal::TemporalNamespacesApi(Arc::clone(hub)))?;
    router.mount(temporal::TemporalWorkflowsApi(Arc::clone(hub)))?;
    router.mount(temporal::TemporalSchedulesApi(Arc::clone(hub)))?;
    router.mount(temporal::TemporalTaskQueuesApi(Arc::clone(hub)))?;
    router.mount(temporal::TemporalWorkersApi(Arc::clone(hub)))?;
    router.mount(temporal::TemporalActivitiesApi(Arc::clone(hub)))?;
    router.mount(temporal::TemporalPayloadApi(Arc::clone(hub)))?;
    router.mount(db::DbApi(Arc::clone(hub)))?;
    router.mount(db::sessions::DbSessionsApi(Arc::clone(hub)))?;
    router.mount(db::schema::DbSchemaApi(Arc::clone(hub)))?;
    router.mount(db::query::DbQueryApi(Arc::clone(hub)))?;
    router.mount(db::query::DbExplainApi(Arc::clone(hub)))?;
    router.mount(db::introspect::DbMapApi(Arc::clone(hub)))?;
    router.mount(db::perf::DbPerfApi(Arc::clone(hub)))?;
    router.mount(db::snapshots::DbSnapshotsApi(Arc::clone(hub)))?;
    Ok(())
}
