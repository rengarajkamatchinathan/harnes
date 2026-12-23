//! Projects, artifacts, memory, blobs (02 §6.9) and `session.search` / `session.export`
//! (02 §6.2), served from the store and the runtime's hubs. None of these need the
//! driver lease (read-only or not session-bound, 02 §5).

use std::sync::Arc;

use genie_core::TaskScope;
use genie_core::config::ConfigHub;
use genie_core::runtime::artifacts::{ArtifactHub, SaveError};
use genie_core::runtime::attachments::Attachments;
use genie_core::runtime::memory_ctl::MemoryControl;
use genie_core::runtime::projects::{ProjectError, ProjectsConfig, ProjectsHub, embedder_from_env};
use genie_core::runtime::{ModelResolver, RuntimeBuilder};
use genie_protocol::api::project::{
    ArtifactCard, ArtifactGetResult, ArtifactListResult, ArtifactRecentResult, ArtifactSavedResult,
    ArtifactSummary, FileIdResult, MemoryItem, MemoryListResult, MemoryPreviewResult,
    MemoryPreviewScope, MemoryState, ProjectFileInfo, ProjectFileListResult, ProjectIdResult,
    ProjectInfo, ProjectListResult,
};
use genie_protocol::api::session::{
    ExportFormat, ExportResult, SearchHit, SearchResult, SearchScope,
};
use genie_protocol::common::Empty;
use genie_protocol::event::MemoryChanged;
use genie_protocol::event::{ArtifactVersioned, SessionEvent};
use genie_protocol::methods::{self as m, Method};
use genie_protocol::{ErrorKind, Request, RpcError};
use serde::Serialize;
use serde_json::{Value, json};

use crate::services::{Services, not_implemented};

/// Exports larger than this are returned as a blob.
pub const EXPORT_INLINE_MAX: usize = 1024 * 1024;

const ARTIFACTS_KEY: &str = "artifacts.enabled";

/// Artifacts are allowed by policy and not switched off in the user's settings.
fn artifacts_on(hub: &ConfigHub) -> bool {
    let policy_off = hub.policy().bool(ARTIFACTS_KEY) == Some(false);
    let user_off = hub.value(None, ARTIFACTS_KEY).and_then(|v| v.as_bool()) == Some(false);
    !policy_off && !user_off
}

/// Follow `artifacts.enabled` in settings and policy for the life of the engine.
fn watch_artifacts_setting(hub: Arc<ConfigHub>, artifacts: Arc<ArtifactHub>, root: &TaskScope) {
    use genie_core::config::HubEvent;
    use tokio::sync::broadcast::error::RecvError;
    let mut rx = hub.subscribe();
    root.child("artifacts-setting")
        .spawn_cancellable(async move {
            loop {
                match rx.recv().await {
                    Ok(HubEvent::Config { keys, .. } | HubEvent::Policy { keys }) => {
                        if keys.is_empty()
                            || keys.iter().any(|k| k == ARTIFACTS_KEY || k == "artifacts")
                        {
                            artifacts.set_enabled(artifacts_on(&hub));
                        }
                    }
                    Ok(_) => {}
                    // Missed events: just re-read the current value.
                    Err(RecvError::Lagged(_)) => artifacts.set_enabled(artifacts_on(&hub)),
                    Err(RecvError::Closed) => break,
                }
            }
        });
}

/// Wire artifacts, memory state, projects/retrieval, attachments and chat search into the
/// runtime and the method table. Policy: `artifacts.enabled`, `memory.enabled`,
/// `chatSearch.enabled` set to `false` turn the feature off (D28, D31, D38).
pub(crate) fn wire(
    mut rb: RuntimeBuilder,
    services: &mut Services,
    store: Option<&Arc<genie_store::Store>>,
    models: &Arc<dyn ModelResolver>,
    root: &TaskScope,
    hub: Option<&Arc<ConfigHub>>,
) -> RuntimeBuilder {
    let off = |key: &str| hub.is_some_and(|h| h.policy().bool(key) == Some(false));
    let memory = MemoryControl::new(store.cloned());
    memory.set_allowed(!off("memory.enabled"));
    let artifacts = ArtifactHub::new(store.cloned());
    // Artifacts: on unless managed policy OR the user's own setting (Settings → Artifacts) turns
    // them off; re-checked whenever either changes, so the switch applies from the next turn.
    if let Some(h) = hub {
        artifacts.set_enabled(artifacts_on(h));
        watch_artifacts_setting(h.clone(), artifacts.clone(), root);
    }
    rb = rb
        .memory_control(memory.clone())
        .artifacts(artifacts.clone());
    if let Some(store) = store {
        let projects = ProjectsHub::new(
            store.clone(),
            models.clone(),
            embedder_from_env(),
            root.child("indexing"),
            ProjectsConfig::default(),
        );
        rb = rb
            .projects(projects.clone())
            .attachments(Attachments::new(store.clone()));
        if !off("chatSearch.enabled") {
            rb = rb.chat_search(store.clone());
        }
        services.projects = Some(projects);
    }
    services.artifacts = Some(artifacts);
    services.memory_ctl = Some(memory);
    rb
}

fn to_result<T: Serialize>(v: &T) -> Result<Value, RpcError> {
    serde_json::to_value(v).map_err(|e| RpcError::internal(e.to_string()))
}

fn params<M: Method>(r: &Request) -> Result<M::Params, RpcError> {
    let v = if r.params.is_null() {
        json!({})
    } else {
        r.params.clone()
    };
    serde_json::from_value(v).map_err(|e| RpcError::invalid_params(e.to_string()))
}

fn store_err(e: genie_store::StoreError) -> RpcError {
    match e {
        genie_store::StoreError::NotFound(what) => {
            RpcError::new(ErrorKind::NotFound, format!("{what} not found"))
        }
        genie_store::StoreError::Invalid(msg) => RpcError::invalid_params(msg),
        other => {
            tracing::error!(error = %other, "store error");
            RpcError::new(ErrorKind::InternalError, "storage error")
        }
    }
}

fn project_err(e: ProjectError) -> RpcError {
    match e {
        ProjectError::NotFound(w) => RpcError::new(ErrorKind::NotFound, format!("{w} not found")),
        ProjectError::Invalid(m) => RpcError::invalid_params(m),
        ProjectError::Capacity(m) => {
            RpcError::invalid_params(m).with_data(json!({ "reason": "capacity" }))
        }
        ProjectError::Store(m) => {
            tracing::error!(error = %m, "project store error");
            RpcError::new(ErrorKind::InternalError, "storage error")
        }
    }
}

fn not_found(what: &str) -> RpcError {
    RpcError::new(ErrorKind::NotFound, format!("{what} not found"))
}

fn save_rpc(e: SaveError, missing: &str) -> RpcError {
    match e {
        SaveError::Invalid(m) => RpcError::invalid_params(m),
        SaveError::NotFound => not_found(missing),
        SaveError::Conflict(m) => RpcError::new(ErrorKind::Conflict, m),
        SaveError::Defect(d) => d.to_rpc(),
    }
}

/// After `artifact.create` / `artifact.save`: publish `artifact.versioned` (author
/// `user`) on the session, so every open view of it refreshes.
pub(crate) fn artifact_saved(
    state: &crate::server::DaemonState,
    svc: &Services,
    r: &Request,
    res: &Value,
) {
    let name = r.method.as_str();
    if name != m::ArtifactCreate::NAME && name != m::ArtifactSave::NAME {
        return;
    }
    let (Some(id), Some(n)) = (
        res.get("artifact_id").and_then(Value::as_str),
        res.get("n").and_then(Value::as_u64),
    ) else {
        return;
    };
    let Some(hub) = svc.artifacts.as_ref() else {
        return;
    };
    let Ok(Some((meta, v))) = hub.get(id, u32::try_from(n).unwrap_or(0)) else {
        return;
    };
    let event = SessionEvent::ArtifactVersioned(ArtifactVersioned {
        artifact_id: meta.id,
        n: v.n,
        message_id: v.message_id.unwrap_or_default(),
        artifact_type: meta.ty,
        title: meta.title,
        author: Some("user".into()),
    });
    match state.engine().session(&meta.session_id) {
        Ok(h) => {
            if let Err(e) = h.publish_wire(event) {
                tracing::warn!(error = %e, "artifact.versioned not published");
            }
        }
        Err(d) => tracing::warn!(incident_id = %d.incident_id, "artifact.versioned: no session"),
    }
}

fn info(p: genie_store::projects::Project) -> ProjectInfo {
    ProjectInfo {
        project_id: p.id,
        name: p.name,
        instructions: p.instructions.unwrap_or_default(),
        starred: p.starred,
    }
}

fn memory_item(m: genie_store::memory::Memory) -> MemoryItem {
    let stale = genie_store::memory::is_stale(&m, genie_store::util::now_ms());
    MemoryItem {
        memory_id: m.id,
        scope: m.scope,
        text: m.text,
        updated_at: ts(m.updated),
        created_at: Some(ts(m.created)),
        last_used_at: m.last_used.map(ts),
        source_session: m.source_session,
        title: Some(m.title),
        uses: Some(u32::try_from(m.uses).unwrap_or(u32::MAX)),
        stale: Some(stale),
        pinned: Some(m.pinned),
    }
}

fn ts(ms: i64) -> String {
    genie_protocol::rfc3339_ms(u64::try_from(ms).unwrap_or(0))
}

/// `project.file.list`: the project's knowledge files, oldest first.
fn project_files(store: &genie_store::Store, project_id: &str) -> Result<Value, RpcError> {
    let files = store
        .read(|c| {
            if genie_store::projects::get(c, project_id)?.is_none() {
                return Err(genie_store::StoreError::NotFound("project".into()));
            }
            genie_store::projects::files(c, project_id)
        })
        .map_err(store_err)?;
    let files = files
        .into_iter()
        .map(|f| {
            let size = f
                .blob_id
                .as_deref()
                .and_then(|b| store.blob_row(b).ok().flatten())
                .map(|b| b.size);
            ProjectFileInfo {
                file_id: f.id,
                name: f.name,
                mime: f.mime,
                blob_id: f.blob_id,
                tokens: f.tokens.and_then(|t| u64::try_from(t).ok()),
                size,
                added_at: genie_protocol::rfc3339_ms(u64::try_from(f.added).unwrap_or(0)),
            }
        })
        .collect();
    to_result(&ProjectFileListResult { files })
}

/// Handle the method if it is one of ours.
/// The scope of the memory a `memory.update/delete` names, read before the change.
pub(crate) fn memory_scope(svc: &Services, r: &Request) -> Option<String> {
    let name = r.method.as_str();
    if name != m::MemoryUpdate::NAME
        && name != m::MemoryDelete::NAME
        && name != m::MemorySetPinned::NAME
    {
        return None;
    }
    let id = r.params.get("memory_id")?.as_str()?;
    let store = svc.store.as_ref()?;
    store
        .read(|c| genie_store::memory::get(c, id))
        .ok()
        .flatten()
        .map(|m| m.scope)
}

/// `memory.changed` on the workspace feed after a successful `memory.*` change (D31).
/// `memory.reset` reports `memory_id: "*"` with op `delete`.
pub(crate) fn memory_changed(
    state: &crate::server::DaemonState,
    r: &Request,
    scope_before: Option<String>,
) {
    let name = r.method.as_str();
    let id = || {
        r.params
            .get("memory_id")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let note = if name == m::MemoryUpdate::NAME || name == m::MemorySetPinned::NAME {
        MemoryChanged {
            memory_id: id(),
            op: "update".into(),
            scope: scope_before.unwrap_or_default(),
        }
    } else if name == m::MemoryDelete::NAME {
        MemoryChanged {
            memory_id: id(),
            op: "delete".into(),
            scope: scope_before.unwrap_or_default(),
        }
    } else if name == m::MemoryReset::NAME {
        MemoryChanged {
            memory_id: "*".into(),
            op: "delete".into(),
            scope: r
                .params
                .get("scope")
                .and_then(Value::as_str)
                .unwrap_or("all")
                .to_string(),
        }
    } else {
        return;
    };
    state.workspace_send(m::MemoryChangedNote::NAME, &note);
}

pub(crate) fn dispatch(svc: &Services, r: &Request) -> Option<Result<Value, RpcError>> {
    let name = r.method.as_str();
    let known = [
        m::ProjectList::NAME,
        m::ProjectCreate::NAME,
        m::ProjectUpdate::NAME,
        m::ProjectDelete::NAME,
        m::ProjectFileAdd::NAME,
        m::ProjectFileRemove::NAME,
        m::ProjectFileList::NAME,
        m::ProjectIndexStatus::NAME,
        m::ArtifactList::NAME,
        m::ArtifactGet::NAME,
        m::ArtifactRecent::NAME,
        m::ArtifactCreate::NAME,
        m::ArtifactSave::NAME,
        m::MemoryList::NAME,
        m::MemoryUpdate::NAME,
        m::MemoryDelete::NAME,
        m::MemorySetState::NAME,
        m::MemoryReset::NAME,
        m::MemoryPreview::NAME,
        m::MemorySetPinned::NAME,
        m::BlobPutBegin::NAME,
        m::BlobPutChunk::NAME,
        m::BlobPutEnd::NAME,
        m::BlobPutPath::NAME,
        m::BlobGet::NAME,
        m::SessionSearch::NAME,
        m::SessionExport::NAME,
    ];
    if !known.contains(&name) {
        return None;
    }
    let Some(store) = svc.store.clone() else {
        return Some(Err(not_implemented(name)));
    };
    let projects = || svc.projects.clone().ok_or_else(|| not_implemented(name));
    let res = match name {
        n if n == m::ProjectList::NAME => store
            .read(genie_store::projects::list)
            .map_err(store_err)
            .and_then(|v| {
                to_result(&ProjectListResult {
                    projects: v.into_iter().map(info).collect(),
                })
            }),
        n if n == m::ProjectCreate::NAME => params::<m::ProjectCreate>(r).and_then(|p| {
            if p.name.trim().is_empty() {
                return Err(RpcError::invalid_params("name is empty"));
            }
            let instr = Some(p.instructions.as_str()).filter(|s| !s.trim().is_empty());
            let pr = store
                .write(|tx| genie_store::projects::create(tx, p.name.trim(), instr))
                .map_err(store_err)?;
            to_result(&ProjectIdResult { project_id: pr.id })
        }),
        n if n == m::ProjectUpdate::NAME => params::<m::ProjectUpdate>(r).and_then(|p| {
            store
                .write(|tx| {
                    let cur = genie_store::projects::get(tx, &p.project_id)?
                        .ok_or_else(|| genie_store::StoreError::NotFound("project".into()))?;
                    let name = p.name.clone().unwrap_or(cur.name);
                    let instructions = match &p.instructions {
                        Some(s) if s.trim().is_empty() => None,
                        Some(s) => Some(s.clone()),
                        None => cur.instructions,
                    };
                    genie_store::projects::update(
                        tx,
                        &p.project_id,
                        &name,
                        instructions.as_deref(),
                        cur.settings.as_ref(),
                        p.starred.unwrap_or(cur.starred),
                    )
                })
                .map_err(store_err)?;
            to_result(&Empty {})
        }),
        n if n == m::ProjectDelete::NAME => params::<m::ProjectDelete>(r).and_then(|p| {
            if !store
                .write(|tx| genie_store::projects::delete(tx, &p.project_id))
                .map_err(store_err)?
            {
                return Err(not_found("project"));
            }
            to_result(&Empty {})
        }),
        n if n == m::ProjectFileAdd::NAME => params::<m::ProjectFileAdd>(r).and_then(|p| {
            let f = projects()?
                .add_file(&p.project_id, &p.blob_id, &p.name)
                .map_err(project_err)?;
            to_result(&FileIdResult { file_id: f.id })
        }),
        n if n == m::ProjectFileRemove::NAME => params::<m::ProjectFileRemove>(r).and_then(|p| {
            projects()?
                .remove_file(&p.project_id, &p.file_id)
                .map_err(project_err)?;
            to_result(&Empty {})
        }),
        n if n == m::ProjectFileList::NAME => {
            params::<m::ProjectFileList>(r).and_then(|p| project_files(&store, &p.project_id))
        }
        n if n == m::ProjectIndexStatus::NAME => params::<m::ProjectIndexStatus>(r)
            .and_then(|p| to_result(&projects()?.status(&p.project_id).map_err(project_err)?)),

        n if n == m::ArtifactList::NAME => params::<m::ArtifactList>(r).and_then(|p| {
            let hub = svc.artifacts.clone().ok_or_else(|| not_implemented(name))?;
            let items = hub
                .list(&p.session_id, p.leaf_id.as_deref())
                .map_err(|e| e.to_rpc())?;
            to_result(&ArtifactListResult {
                artifacts: items
                    .into_iter()
                    .map(|(a, ns)| ArtifactSummary {
                        artifact_id: a.id,
                        artifact_type: a.ty,
                        title: a.title,
                        versions: ns,
                    })
                    .collect(),
            })
        }),
        n if n == m::ArtifactGet::NAME => params::<m::ArtifactGet>(r).and_then(|p| {
            let hub = svc.artifacts.clone().ok_or_else(|| not_implemented(name))?;
            let (a, v) = hub
                .get(&p.artifact_id, p.n)
                .map_err(|e| e.to_rpc())?
                .ok_or_else(|| not_found("artifact version"))?;
            to_result(&ArtifactGetResult {
                artifact_type: a.ty,
                title: a.title,
                content: v.content,
                blob_id: v.blob_id,
            })
        }),
        n if n == m::ArtifactCreate::NAME => params::<m::ArtifactCreate>(r).and_then(|p| {
            let hub = svc.artifacts.clone().ok_or_else(|| not_implemented(name))?;
            let title = if p.title.trim().is_empty() {
                "Untitled"
            } else {
                p.title.trim()
            };
            let (meta, n) = hub
                .create_by_user(&p.session_id, &p.artifact_type, title, p.content.as_deref())
                .map_err(|e| save_rpc(e, "session"))?;
            to_result(&ArtifactSavedResult {
                artifact_id: meta.id,
                n,
            })
        }),
        n if n == m::ArtifactSave::NAME => params::<m::ArtifactSave>(r).and_then(|p| {
            let hub = svc.artifacts.clone().ok_or_else(|| not_implemented(name))?;
            let (meta, n) = hub
                .save_user(&p.artifact_id, p.base_n, &p.content)
                .map_err(|e| save_rpc(e, "artifact"))?;
            to_result(&ArtifactSavedResult {
                artifact_id: meta.id,
                n,
            })
        }),
        n if n == m::ArtifactRecent::NAME => params::<m::ArtifactRecent>(r).and_then(|p| {
            let limit = p.limit.unwrap_or(60).clamp(1, 200);
            let offset = p.offset.unwrap_or(0);
            let rows = store
                .read(|c| genie_store::artifacts::recent(c, p.query.as_deref(), limit, offset))
                .map_err(store_err)?;
            to_result(&ArtifactRecentResult {
                artifacts: rows
                    .into_iter()
                    .map(|row| ArtifactCard {
                        title: row.artifact.title.unwrap_or_default(),
                        artifact_id: row.artifact.id,
                        session_id: row.artifact.session_id,
                        session_title: row.session_title,
                        artifact_type: row.artifact.ty,
                        latest_n: u32::try_from(row.latest_n).unwrap_or(0),
                        created: row.artifact.created,
                        updated: row.updated,
                    })
                    .collect(),
            })
        }),

        n if n == m::MemoryList::NAME => params::<m::MemoryList>(r).and_then(|p| {
            let v = match p.scope.as_deref() {
                Some(s) => store.read(|c| genie_store::memory::list(c, s)),
                None => store.read(genie_store::memory::all),
            }
            .map_err(store_err)?;
            to_result(&MemoryListResult {
                items: v.into_iter().map(memory_item).collect(),
            })
        }),
        n if n == m::MemoryUpdate::NAME => params::<m::MemoryUpdate>(r).and_then(|p| {
            if p.text.trim().is_empty() {
                return Err(RpcError::invalid_params("text is empty"));
            }
            if p.title
                .as_deref()
                .is_some_and(|t| t.trim().chars().count() > genie_store::memory::TITLE_MAX)
            {
                return Err(RpcError::invalid_params(
                    "title is longer than 120 characters",
                ));
            }
            if p.text.trim().len() > genie_store::memory::TEXT_MAX_BYTES {
                return Err(RpcError::invalid_params("text is longer than 2048 bytes"));
            }
            store
                .write(|tx| {
                    genie_store::memory::update(
                        tx,
                        &p.memory_id,
                        p.title.as_deref(),
                        Some(p.text.trim()),
                    )
                })
                .map_err(store_err)?;
            to_result(&Empty {})
        }),
        n if n == m::MemoryDelete::NAME => params::<m::MemoryDelete>(r).and_then(|p| {
            if !store
                .write(|tx| genie_store::memory::delete(tx, &p.memory_id))
                .map_err(store_err)?
            {
                return Err(not_found("memory"));
            }
            to_result(&Empty {})
        }),
        n if n == m::MemorySetState::NAME => params::<m::MemorySetState>(r).and_then(|p| {
            let ctl = svc
                .memory_ctl
                .clone()
                .ok_or_else(|| not_implemented(name))?;
            let on = match p.state {
                MemoryState::On => true,
                MemoryState::Paused => false,
                MemoryState::Unknown => {
                    return Err(RpcError::invalid_params("state must be on or paused"));
                }
            };
            ctl.set_on(on)
                .map_err(|e| RpcError::new(ErrorKind::InternalError, e))?;
            to_result(&Empty {})
        }),
        n if n == m::MemoryPreview::NAME => params::<m::MemoryPreview>(r).and_then(|p| {
            let ctl = svc
                .memory_ctl
                .clone()
                .ok_or_else(|| not_implemented(name))?;
            let project = p.project_id.as_deref().filter(|s| !s.is_empty());
            to_result(&MemoryPreviewResult {
                state: if ctl.user_state_on() {
                    MemoryState::On
                } else {
                    MemoryState::Paused
                },
                allowed: ctl.is_allowed(),
                cap_bytes: u32::try_from(genie_core::runtime::memory_ctl::PROMPT_BYTES)
                    .unwrap_or(u32::MAX),
                scopes: ctl
                    .index(project)
                    .into_iter()
                    .map(|s| MemoryPreviewScope {
                        scope: s.scope,
                        label: s.label.to_string(),
                        text: s.source.map(|x| x.text).unwrap_or_default(),
                        included: s.included,
                        total: u32::try_from(s.total).unwrap_or(u32::MAX),
                        stale: u32::try_from(s.stale).unwrap_or(u32::MAX),
                        bytes: u32::try_from(s.bytes).unwrap_or(u32::MAX),
                    })
                    .collect(),
            })
        }),
        n if n == m::MemorySetPinned::NAME => params::<m::MemorySetPinned>(r).and_then(|p| {
            store
                .write(|tx| genie_store::memory::set_pinned(tx, &p.memory_id, p.pinned))
                .map_err(store_err)?;
            to_result(&Empty {})
        }),
        n if n == m::MemoryReset::NAME => params::<m::MemoryReset>(r).and_then(|p| {
            store
                .write(|tx| genie_store::memory::reset(tx, p.scope.as_deref()))
                .map_err(store_err)?;
            to_result(&Empty {})
        }),

        n if n == m::BlobPutBegin::NAME => {
            params::<m::BlobPutBegin>(r).and_then(|p| to_result(&svc.uploads.begin(&p)?))
        }
        n if n == m::BlobPutChunk::NAME => params::<m::BlobPutChunk>(r).and_then(|p| {
            svc.uploads.chunk(&p)?;
            to_result(&Empty {})
        }),
        n if n == m::BlobPutEnd::NAME => params::<m::BlobPutEnd>(r)
            .and_then(|p| to_result(&svc.uploads.end(&store, &p.upload_id)?)),
        n if n == m::BlobPutPath::NAME => params::<m::BlobPutPath>(r)
            .and_then(|p| to_result(&crate::blobs::put_path(&store, &p)?)),
        n if n == m::BlobGet::NAME => {
            params::<m::BlobGet>(r).and_then(|p| to_result(&crate::blobs::get(&store, &p)?))
        }

        n if n == m::SessionSearch::NAME => {
            params::<m::SessionSearch>(r).and_then(|p| session_search(svc, &store, p))
        }
        n if n == m::SessionExport::NAME => {
            params::<m::SessionExport>(r).and_then(|p| session_export(svc, &store, &p))
        }
        _ => return None,
    };
    Some(res)
}

fn incognito(svc: &Services, session_id: &str) -> bool {
    svc.runtime
        .as_ref()
        .and_then(|rt| rt.settings.settings(session_id))
        .is_some_and(|s| s.incognito)
}

/// `session.search` (02 §6.2): sidebar search over `message_fts` (titles and text).
fn session_search(
    svc: &Services,
    store: &genie_store::Store,
    p: genie_protocol::api::session::SearchParams,
) -> Result<Value, RpcError> {
    use genie_store::search::Scope;
    let scope = match (p.scope, p.project_id) {
        (Some(SearchScope::Project), Some(pid)) => Scope::Project(pid),
        (Some(SearchScope::Project), None) => {
            return Err(RpcError::invalid_params("scope `project` needs project_id"));
        }
        (Some(SearchScope::Unknown), _) => {
            return Err(RpcError::invalid_params("scope must be all or project"));
        }
        (_, Some(pid)) => Scope::Project(pid),
        _ => Scope::All,
    };
    let hits = store
        .read(|c| genie_store::search::chat_search(c, &p.query, &scope, 50))
        .map_err(store_err)?;
    to_result(&SearchResult {
        hits: hits
            .into_iter()
            .filter(|h| !incognito(svc, &h.session_id))
            .map(|h| SearchHit {
                session_id: h.session_id,
                // Title matches carry no message.
                message_id: h.message_id.unwrap_or_default(),
                snippet: h.snippet,
            })
            .collect(),
    })
}

/// `session.export` (04 §9): JSON `{info, messages, parts, artifacts}` or Markdown;
/// inline text up to 1 MiB, a blob above. Policy `export.allowed: false` refuses.
fn session_export(
    svc: &Services,
    store: &genie_store::Store,
    p: &genie_protocol::api::session::ExportParams,
) -> Result<Value, RpcError> {
    if let Some(h) = &svc.hub
        && h.policy().bool("export.allowed") == Some(false)
    {
        return Err(RpcError::new(
            ErrorKind::PolicyBlocked,
            "Export is turned off by your organization's policy",
        ));
    }
    if incognito(svc, &p.session_id) {
        return Err(not_found("session"));
    }
    let text = match p.format {
        ExportFormat::Json => {
            let v = store
                .read(|c| genie_store::export::session_json(c, &p.session_id, p.sanitize))
                .map_err(store_err)?;
            serde_json::to_string_pretty(&v).map_err(|e| RpcError::internal(e.to_string()))?
        }
        ExportFormat::Markdown => store
            .read(|c| genie_store::export::session_markdown(c, &p.session_id))
            .map_err(store_err)?,
        ExportFormat::Unknown => {
            return Err(RpcError::invalid_params("format must be json or markdown"));
        }
    };
    if text.len() > EXPORT_INLINE_MAX {
        let mime = match p.format {
            ExportFormat::Json => "application/json",
            _ => "text/markdown",
        };
        let id = store
            .put_blob(text.as_bytes(), Some(mime))
            .map_err(store_err)?;
        return to_result(&ExportResult {
            blob_id: Some(id),
            text: None,
        });
    }
    to_result(&ExportResult {
        blob_id: None,
        text: Some(text),
    })
}

#[cfg(test)]
mod artifacts_setting_tests {
    use super::*;
    use genie_protocol::common::ConfigScope;

    #[tokio::test]
    async fn user_setting_turns_artifacts_off_and_back_on_live() {
        let dir = tempfile::tempdir().unwrap();
        let hub = Arc::new(
            ConfigHub::new(
                dir.path().to_path_buf(),
                dir.path().join("trust.json"),
                None,
            )
            .unwrap(),
        );
        assert!(artifacts_on(&hub), "on by default");

        let artifacts = ArtifactHub::new(None);
        let root = TaskScope::root();
        watch_artifacts_setting(hub.clone(), artifacts.clone(), &root);
        let settle = || async {
            for _ in 0..50 {
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        };

        hub.set(ARTIFACTS_KEY, Value::Bool(false), ConfigScope::User, None)
            .unwrap();
        settle().await;
        assert!(!artifacts_on(&hub));
        assert!(
            !artifacts.enabled(),
            "the running engine follows the setting"
        );

        hub.set(ARTIFACTS_KEY, Value::Bool(true), ConfigScope::User, None)
            .unwrap();
        settle().await;
        assert!(artifacts.enabled());
    }
}
