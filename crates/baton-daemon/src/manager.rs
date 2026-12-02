use crate::config::{enriched_path, DaemonConfig};
use crate::git::{
    cleanup_session_worktree, compute_session_diff, compute_workspace_conflicts,
    create_session_worktree, inspect_workspace_git, merge_session_worktree, MergeResult,
};
use crate::store::{DaemonStore, StoredSessionMeta};
use crate::voice::VoiceController;
use anyhow::{anyhow, Result};
use baton_protocol::{
    clamp_optional_child_mode, now_ms, AgentCatalogEntry, AgentDriver, ApprovalDecision,
    ApprovalRequest, ConflictEntry, DaemonEnvelope, DaemonEvent, DriverEvent, McpServerEndpoint,
    PromptAttachment, PromptInput, RunningAgentSession, RuntimeMode, SessionDiff,
    SessionLaunchConfig, SessionStatus, SessionSummary, ToolStatus, TranscriptItem,
    TranscriptKind, TranscriptRole, UsageStats, VerificationCommandResult, VerificationResult,
    WorkspaceEntry,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tokio::process::Command;
use tokio::sync::{broadcast, mpsc, Mutex, Notify, RwLock};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateSessionParams {
    pub title: Option<String>,
    pub agent_id: String,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    #[serde(default)]
    pub runtime_mode: RuntimeMode,
    pub workspace_path: String,
    #[serde(default)]
    pub use_worktree: bool,
    pub parent_session_id: Option<String>,
    pub system_prompt: Option<String>,
    pub initial_prompt: Option<String>,
    #[serde(default)]
    pub compare_group_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareTargetSpec {
    pub agent_id: String,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub runtime_mode: Option<RuntimeMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareSessionsParams {
    pub prompt: String,
    pub workspace_path: String,
    pub targets: Vec<CompareTargetSpec>,
    #[serde(default = "default_true")]
    pub use_worktree: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForkSessionParams {
    pub up_to_item_id: Option<String>,
    pub target_agent_id: String,
    pub target_model_id: Option<String>,
    pub title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDetail {
    pub session: SessionSummary,
    pub messages: Vec<TranscriptItem>,
    pub pending_approvals: Vec<ApprovalRequest>,
}

struct ActiveSessionHandle {
    runner: Arc<dyn RunningAgentSession>,
    turn_done: Arc<Notify>,
}

pub struct DaemonState {
    pub config: DaemonConfig,
    pub bound_port: AtomicU16,
    pub started_at: Instant,
    pub master_mcp_token: String,
    pub store: Arc<DaemonStore>,
    drivers: RwLock<Vec<Arc<dyn AgentDriver>>>,
    catalog_cache: RwLock<Vec<AgentCatalogEntry>>,
    probe_lock: Mutex<()>,
    active_sessions: Mutex<HashMap<String, ActiveSessionHandle>>,
    pub event_tx: broadcast::Sender<DaemonEnvelope>,
    pub voice: Arc<VoiceController>,
}

impl DaemonState {
    pub fn new(config: DaemonConfig, drivers: Vec<Arc<dyn AgentDriver>>) -> Result<Arc<Self>> {
        let store = Arc::new(DaemonStore::open(&config.data_dir)?);
        let (event_tx, _) = broadcast::channel(2048);

        let store_for_voice = store.clone();
        let tx_for_voice = event_tx.clone();
        let voice = Arc::new(VoiceController::new(
            config.voice_bin.clone(),
            Arc::new(move |ev| {
                if let Ok(env) = store_for_voice.record_event(ev) {
                    let _ = tx_for_voice.send(env);
                }
            }),
        ));

        let master_mcp_token = std::env::var("BATON_MCP_TOKEN")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| format!("baton-{}", uuid::Uuid::new_v4()));

        Ok(Arc::new(Self {
            bound_port: AtomicU16::new(config.port),
            config,
            started_at: Instant::now(),
            master_mcp_token,
            store,
            drivers: RwLock::new(drivers),
            catalog_cache: RwLock::new(Vec::new()),
            probe_lock: Mutex::new(()),
            active_sessions: Mutex::new(HashMap::new()),
            event_tx,
            voice,
        }))
    }

    pub fn set_bound_port(&self, port: u16) {
        self.bound_port.store(port, Ordering::SeqCst);
    }

    pub fn current_port(&self) -> u16 {
        self.bound_port.load(Ordering::SeqCst)
    }

    pub fn publish_event(&self, event: DaemonEvent) -> Option<DaemonEnvelope> {
        match self.store.record_event(event) {
            Ok(env) => {
                let _ = self.event_tx.send(env.clone());
                Some(env)
            }
            Err(err) => {
                tracing::warn!("failed to record daemon event: {err}");
                None
            }
        }
    }

    pub async fn active_session_count(&self) -> usize {
        self.active_sessions.lock().await.len()
    }

    // ── Agents ──────────────────────────────────────────────────────────────

    async fn probe_agents_locked(&self) -> Vec<AgentCatalogEntry> {
        let drivers = self.drivers.read().await.clone();
        let futs = drivers.into_iter().map(|drv| async move {
            match drv.probe().await {
                Ok(entry) => entry,
                Err(err) => AgentCatalogEntry {
                    id: drv.id().to_string(),
                    name: drv.id().to_string(),
                    available: false,
                    status_text: err.to_string(),
                    ..Default::default()
                },
            }
        });
        let entries = futures::future::join_all(futs).await;
        *self.catalog_cache.write().await = entries.clone();
        entries
    }

    pub async fn probe_agents(&self) -> Vec<AgentCatalogEntry> {
        let _guard = self.probe_lock.lock().await;
        self.probe_agents_locked().await
    }

    pub async fn list_agents(&self) -> Vec<AgentCatalogEntry> {
        let cached = self.catalog_cache.read().await.clone();
        if !cached.is_empty() {
            return cached;
        }
        let _guard = self.probe_lock.lock().await;
        let cached = self.catalog_cache.read().await.clone();
        if !cached.is_empty() {
            return cached;
        }
        self.probe_agents_locked().await
    }

    async fn find_driver(&self, agent_id: &str) -> Option<Arc<dyn AgentDriver>> {
        let drivers = self.drivers.read().await;
        drivers.iter().find(|d| d.id() == agent_id).cloned()
    }

    // ── Workspaces ──────────────────────────────────────────────────────────

    pub fn normalize_workspace_path(raw: &str) -> PathBuf {
        let trimmed = raw.trim();
        let expanded = if let Some(rest) = trimmed.strip_prefix("~/") {
            let home = std::env::var("HOME").unwrap_or_else(|_| "/Users/bot".to_string());
            PathBuf::from(home).join(rest)
        } else {
            PathBuf::from(trimmed)
        };
        std::fs::canonicalize(&expanded).unwrap_or(expanded)
    }

    pub async fn add_workspace(&self, raw_path: &str) -> Result<WorkspaceEntry> {
        let path_buf = Self::normalize_workspace_path(raw_path);
        if !path_buf.exists() {
            tokio::fs::create_dir_all(&path_buf).await?;
        }
        let path_buf = std::fs::canonicalize(&path_buf).unwrap_or(path_buf);
        let path_str = path_buf.to_string_lossy().to_string();
        let name = path_buf
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("workspace")
            .to_string();
        let id = format!("ws-{}", uuid::Uuid::new_v4());
        let last_opened = self.store.upsert_workspace(&id, &name, &path_str)?;
        let (is_git, branch, dirty) = inspect_workspace_git(&path_buf).await;
        Ok(DaemonStore::hydrate_workspace_entry(
            id,
            name,
            path_str,
            is_git,
            branch,
            dirty,
            last_opened,
        ))
    }

    pub async fn list_workspaces(&self) -> Result<Vec<WorkspaceEntry>> {
        let rows = self.store.list_raw_workspaces()?;
        let mut out = Vec::with_capacity(rows.len());
        for (id, name, path, last_opened_at) in rows {
            let (is_git, branch, dirty) = inspect_workspace_git(Path::new(&path)).await;
            out.push(DaemonStore::hydrate_workspace_entry(
                id,
                name,
                path,
                is_git,
                branch,
                dirty,
                last_opened_at,
            ));
        }
        Ok(out)
    }

    // ── Sessions ────────────────────────────────────────────────────────────

    pub fn list_sessions(&self) -> Result<Vec<SessionSummary>> {
        self.store.list_sessions()
    }

    pub fn get_session_detail(&self, session_id: &str) -> Result<SessionDetail> {
        let meta = self
            .store
            .get_session_meta(session_id)?
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;
        let messages = self.store.list_transcript_items(session_id)?;
        let pending_approvals = self.store.list_pending_approvals(session_id)?;
        Ok(SessionDetail {
            session: meta.summary,
            messages,
            pending_approvals,
        })
    }

    pub async fn rename_session(&self, session_id: &str, title: String) -> Result<SessionSummary> {
        let trimmed = title.trim();
        if trimmed.is_empty() {
            return Err(anyhow!("title cannot be empty"));
        }
        let mut meta = self
            .store
            .get_session_meta(session_id)?
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;
        meta.summary.title = trimmed.to_string();
        meta.summary.updated_at = now_ms();
        self.store.update_session_summary(&meta.summary)?;
        self.publish_event(DaemonEvent::SessionUpsert {
            session: meta.summary.clone(),
        });
        Ok(meta.summary)
    }

    pub async fn create_session(
        self: &Arc<Self>,
        params: CreateSessionParams,
    ) -> Result<SessionDetail> {
        if self.find_driver(&params.agent_id).await.is_none() {
            return Err(anyhow!("unknown agent driver: {}", params.agent_id));
        }

        // Enforce permission ceiling if parent_session_id is provided
        let effective_mode = if let Some(ref parent_id) = params.parent_session_id {
            if let Some(parent_meta) = self.store.get_session_meta(parent_id)? {
                clamp_optional_child_mode(
                    parent_meta.summary.runtime_mode,
                    Some(params.runtime_mode),
                )
            } else {
                params.runtime_mode
            }
        } else {
            params.runtime_mode
        };

        let ws = self.add_workspace(&params.workspace_path).await?;
        let session_id = format!("sess-{}", uuid::Uuid::new_v4());
        let mcp_token = format!("mcp-{}", uuid::Uuid::new_v4());

        let worktree_info = if params.use_worktree {
            create_session_worktree(
                Path::new(&ws.path),
                &self.config.data_dir,
                &session_id,
                None,
            )
            .await?
        } else {
            None
        };

        let title = params
            .title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .or_else(|| {
                params.initial_prompt.as_deref().map(|p| {
                    let clean = p.lines().next().unwrap_or(p).trim();
                    let truncated: String = clean.chars().take(48).collect();
                    if truncated.is_empty() {
                        format!("{} session", params.agent_id)
                    } else {
                        truncated
                    }
                })
            })
            .unwrap_or_else(|| format!("{} · {}", params.agent_id, ws.name));

        let ts = now_ms();
        let summary = SessionSummary {
            id: session_id.clone(),
            title,
            agent_id: params.agent_id.clone(),
            model_id: params.model_id.clone(),
            effort: params.effort.clone(),
            runtime_mode: effective_mode,
            status: SessionStatus::Idle,
            workspace_path: ws.path.clone(),
            worktree_path: worktree_info
                .as_ref()
                .map(|w| w.worktree_path.to_string_lossy().to_string()),
            branch: worktree_info
                .as_ref()
                .map(|w| w.branch.clone())
                .or(ws.branch.clone()),
            base_branch: worktree_info
                .as_ref()
                .map(|w| w.base_branch.clone())
                .or(ws.branch.clone()),
            use_worktree: worktree_info.is_some(),
            parent_session_id: params.parent_session_id.clone(),
            forked_from_session_id: None,
            forked_up_to_item_id: None,
            compare_group_id: params.compare_group_id.clone(),
            pending_approval_count: 0,
            unread: false,
            last_error: None,
            created_at: ts,
            updated_at: ts,
            usage: UsageStats::default(),
        };

        let meta = StoredSessionMeta {
            summary: summary.clone(),
            system_prompt: params.system_prompt.clone(),
            resume_token: None,
            mcp_token,
        };
        self.store.insert_session(&meta)?;
        self.publish_event(DaemonEvent::SessionUpsert {
            session: summary.clone(),
        });

        // If spawned under a parent session, emit an inline Subagent Delegation card in parent transcript
        if let Some(ref parent_id) = params.parent_session_id {
            let sub_item = TranscriptItem {
                id: format!("sub-{}", uuid::Uuid::new_v4()),
                session_id: parent_id.clone(),
                turn_id: None,
                role: TranscriptRole::Assistant,
                kind: TranscriptKind::Subagent,
                text: format!(
                    "Delegated to `{}` ({}) — {}",
                    summary.agent_id,
                    summary.runtime_mode.as_str(),
                    summary.title
                ),
                tool_name: Some("session_start".to_string()),
                tool_args: Some(serde_json::json!({
                    "childSessionId": summary.id,
                    "agentId": summary.agent_id,
                    "runtimeMode": summary.runtime_mode,
                    "worktree": summary.use_worktree,
                })),
                tool_status: Some(ToolStatus::Completed),
                tool_output: None,
                child_session_id: Some(summary.id.clone()),
                streaming: false,
                created_at: now_ms(),
                usage: None,
            };
            let _ = self.store.upsert_transcript_item(&sub_item);
            self.publish_event(DaemonEvent::TranscriptUpsert {
                session_id: parent_id.clone(),
                item: sub_item,
            });
        }

        if let Some(initial) = params
            .initial_prompt
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            self.send_message(&session_id, initial.to_string(), vec![], false)
                .await?;
        }

        self.get_session_detail(&session_id)
    }

    pub async fn compare_sessions(
        self: &Arc<Self>,
        params: CompareSessionsParams,
    ) -> Result<Vec<SessionSummary>> {
        if params.targets.is_empty() {
            return Err(anyhow!("compare requires at least one target agent"));
        }
        let compare_group_id = format!("cmp-{}", uuid::Uuid::new_v4());
        let mut futs = Vec::with_capacity(params.targets.len());

        for target in params.targets {
            let state = self.clone();
            let prompt = params.prompt.clone();
            let ws_path = params.workspace_path.clone();
            let group_id = compare_group_id.clone();
            let use_wt = params.use_worktree;
            futs.push(async move {
                let short_prompt: String = prompt
                    .lines()
                    .next()
                    .unwrap_or(&prompt)
                    .chars()
                    .take(36)
                    .collect();
                let detail = state
                    .create_session(CreateSessionParams {
                        title: Some(format!("[{}] {}", target.agent_id, short_prompt)),
                        agent_id: target.agent_id,
                        model_id: target.model_id,
                        effort: target.effort,
                        runtime_mode: target
                            .runtime_mode
                            .unwrap_or(RuntimeMode::AutoAcceptEdits),
                        workspace_path: ws_path,
                        use_worktree: use_wt,
                        parent_session_id: None,
                        system_prompt: None,
                        initial_prompt: Some(prompt),
                        compare_group_id: Some(group_id),
                    })
                    .await?;
                Ok::<SessionSummary, anyhow::Error>(detail.session)
            });
        }

        let results = futures::future::join_all(futs).await;
        let mut summaries = Vec::new();
        for res in results {
            summaries.push(res?);
        }
        Ok(summaries)
    }

    async fn ensure_running_handle(
        self: &Arc<Self>,
        session_id: &str,
    ) -> Result<ActiveSessionHandle> {
        {
            let guard = self.active_sessions.lock().await;
            if let Some(existing) = guard.get(session_id) {
                return Ok(ActiveSessionHandle {
                    runner: existing.runner.clone(),
                    turn_done: existing.turn_done.clone(),
                });
            }
        }

        let meta = self
            .store
            .get_session_meta(session_id)?
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;

        let driver = self
            .find_driver(&meta.summary.agent_id)
            .await
            .ok_or_else(|| anyhow!("driver not registered: {}", meta.summary.agent_id))?;

        let cwd = meta
            .summary
            .worktree_path
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(&meta.summary.workspace_path));
        if !cwd.exists() {
            tokio::fs::create_dir_all(&cwd).await?;
        }

        let port = self.current_port();
        let mcp_url = format!("http://127.0.0.1:{port}/mcp/{}", meta.mcp_token);
        let stdio_command = self
            .config
            .baton_cli_bin
            .as_ref()
            .map(|p| p.to_string_lossy().to_string());
        let stdio_args = if stdio_command.is_some() {
            vec![
                "mcp-stdio".to_string(),
                "--token".to_string(),
                meta.mcp_token.clone(),
                "--port".to_string(),
                port.to_string(),
            ]
        } else {
            Vec::new()
        };

        let mut env = HashMap::new();
        env.insert("PATH".to_string(), enriched_path());
        env.insert("BATON_MCP_URL".to_string(), mcp_url.clone());
        env.insert("BATON_MCP_TOKEN".to_string(), meta.mcp_token.clone());
        env.insert("BATON_SESSION_ID".to_string(), session_id.to_string());

        let launch_cfg = SessionLaunchConfig {
            session_id: session_id.to_string(),
            agent_id: meta.summary.agent_id.clone(),
            model_id: meta.summary.model_id.clone(),
            effort: meta.summary.effort.clone(),
            runtime_mode: meta.summary.runtime_mode,
            cwd,
            system_prompt: meta.system_prompt.clone(),
            resume_token: meta.resume_token.clone(),
            mcp_server: Some(McpServerEndpoint {
                name: "baton".to_string(),
                url: mcp_url,
                bearer_token: Some(meta.mcp_token.clone()),
                stdio_command,
                stdio_args,
            }),
            env,
        };

        let (tx, rx) = mpsc::unbounded_channel();
        let boxed = driver.start_session(launch_cfg, tx).await?;
        let runner: Arc<dyn RunningAgentSession> = Arc::from(boxed);
        let turn_done = Arc::new(Notify::new());

        {
            let mut guard = self.active_sessions.lock().await;
            guard.insert(
                session_id.to_string(),
                ActiveSessionHandle {
                    runner: runner.clone(),
                    turn_done: turn_done.clone(),
                },
            );
        }

        self.spawn_driver_event_consumer(session_id.to_string(), rx, turn_done.clone());

        Ok(ActiveSessionHandle { runner, turn_done })
    }

    fn spawn_driver_event_consumer(
        self: &Arc<Self>,
        session_id: String,
        mut rx: mpsc::UnboundedReceiver<DriverEvent>,
        turn_done: Arc<Notify>,
    ) {
        let state = self.clone();
        tokio::spawn(async move {
            while let Some(ev) = rx.recv().await {
                state
                    .handle_driver_event(&session_id, ev, &turn_done)
                    .await;
            }
            // Channel closed -> remove active handle and settle status if still running
            let _ = state.active_sessions.lock().await.remove(&session_id);
            if let Ok(Some(mut meta)) = state.store.get_session_meta(&session_id) {
                if matches!(
                    meta.summary.status,
                    SessionStatus::Running | SessionStatus::Starting
                ) {
                    meta.summary.status = SessionStatus::Idle;
                    meta.summary.updated_at = now_ms();
                    let _ = state.store.update_session_summary(&meta.summary);
                    state.publish_event(DaemonEvent::SessionUpsert {
                        session: meta.summary,
                    });
                }
            }
            turn_done.notify_waiters();
        });
    }

    async fn handle_driver_event(
        self: &Arc<Self>,
        session_id: &str,
        ev: DriverEvent,
        turn_done: &Arc<Notify>,
    ) {
        match ev {
            DriverEvent::StatusChanged { status, message } => {
                if let Ok(Some(mut meta)) = self.store.get_session_meta(session_id) {
                    meta.summary.status = status;
                    if status == SessionStatus::Error {
                        meta.summary.last_error = message;
                    }
                    meta.summary.updated_at = now_ms();
                    let _ = self.store.update_session_summary(&meta.summary);
                    self.publish_event(DaemonEvent::SessionUpsert {
                        session: meta.summary.clone(),
                    });
                    if matches!(
                        status,
                        SessionStatus::Idle | SessionStatus::Error | SessionStatus::Stopped
                    ) {
                        turn_done.notify_waiters();
                    }
                }
            }
            DriverEvent::ResumeToken { token } => {
                let _ = self.store.update_resume_token(session_id, &token);
            }
            DriverEvent::TranscriptUpsert { mut item } => {
                item.session_id = session_id.to_string();
                let _ = self.store.upsert_transcript_item(&item);
                self.publish_event(DaemonEvent::TranscriptUpsert {
                    session_id: session_id.to_string(),
                    item,
                });
            }
            DriverEvent::TranscriptDelta {
                item_id,
                turn_id,
                role,
                kind,
                delta,
            } => {
                let existed = self
                    .store
                    .get_transcript_item(&item_id)
                    .ok()
                    .flatten()
                    .is_some();
                if let Ok(updated) = self.store.append_transcript_delta(
                    session_id,
                    &item_id,
                    turn_id.as_deref(),
                    role,
                    kind,
                    &delta,
                ) {
                    if !existed {
                        let mut initial_shell = updated.clone();
                        initial_shell.text.clear();
                        self.publish_event(DaemonEvent::TranscriptUpsert {
                            session_id: session_id.to_string(),
                            item: initial_shell,
                        });
                    }
                    self.publish_event(DaemonEvent::TranscriptDelta {
                        session_id: session_id.to_string(),
                        item_id,
                        turn_id,
                        role,
                        kind,
                        delta,
                    });
                }
            }
            DriverEvent::TranscriptCompleted { item_id, usage } => {
                if let Ok(Some(item)) = self.store.complete_transcript_item(&item_id, usage) {
                    self.publish_event(DaemonEvent::TranscriptUpsert {
                        session_id: session_id.to_string(),
                        item,
                    });
                }
            }
            DriverEvent::ToolCallStarted {
                item_id,
                turn_id,
                tool_name,
                tool_args,
            } => {
                let item = TranscriptItem {
                    id: item_id,
                    session_id: session_id.to_string(),
                    turn_id,
                    role: TranscriptRole::Tool,
                    kind: TranscriptKind::ToolCall,
                    text: format!("Running `{tool_name}`"),
                    tool_name: Some(tool_name),
                    tool_args,
                    tool_status: Some(ToolStatus::Running),
                    tool_output: None,
                    child_session_id: None,
                    streaming: true,
                    created_at: now_ms(),
                    usage: None,
                };
                let _ = self.store.upsert_transcript_item(&item);
                self.publish_event(DaemonEvent::TranscriptUpsert {
                    session_id: session_id.to_string(),
                    item,
                });
            }
            DriverEvent::ToolCallUpdated {
                item_id,
                status,
                output,
            } => {
                let mut item = self
                    .store
                    .get_transcript_item(&item_id)
                    .ok()
                    .flatten()
                    .unwrap_or_else(|| TranscriptItem {
                        id: item_id.clone(),
                        session_id: session_id.to_string(),
                        role: TranscriptRole::Tool,
                        kind: TranscriptKind::ToolCall,
                        created_at: now_ms(),
                        ..Default::default()
                    });
                item.tool_status = Some(status);
                if output.is_some() {
                    item.tool_output = output;
                }
                let label_name = item
                    .tool_name
                    .clone()
                    .unwrap_or_else(|| "tool".to_string());
                if item.text.is_empty()
                    || item.text.starts_with("Running ")
                    || item.text.starts_with("Awaiting approval for ")
                {
                    item.text = match status {
                        ToolStatus::Running => format!("Running `{label_name}`"),
                        ToolStatus::PendingApproval => {
                            format!("Awaiting approval for `{label_name}`")
                        }
                        ToolStatus::Completed => format!("Ran `{label_name}`"),
                        ToolStatus::Error => format!("Failed `{label_name}`"),
                        ToolStatus::Denied => format!("Denied `{label_name}`"),
                    };
                }
                item.streaming =
                    matches!(status, ToolStatus::Running | ToolStatus::PendingApproval);
                let _ = self.store.upsert_transcript_item(&item);
                self.publish_event(DaemonEvent::TranscriptUpsert {
                    session_id: session_id.to_string(),
                    item,
                });
            }
            DriverEvent::ApprovalRequested { mut approval } => {
                approval.session_id = session_id.to_string();
                let _ = self.store.insert_approval(&approval);
                self.publish_event(DaemonEvent::ApprovalRequested {
                    session_id: session_id.to_string(),
                    approval,
                });
                if let Ok(Some(mut meta)) = self.store.get_session_meta(session_id) {
                    meta.summary.status = SessionStatus::WaitingApproval;
                    meta.summary.updated_at = now_ms();
                    let _ = self.store.update_session_summary(&meta.summary);
                    if let Ok(Some(fresh)) = self.store.get_session_meta(session_id) {
                        self.publish_event(DaemonEvent::SessionUpsert {
                            session: fresh.summary,
                        });
                    }
                }
            }
            DriverEvent::UsageUpdated { usage } => {
                if let Ok(Some(mut meta)) = self.store.get_session_meta(session_id) {
                    meta.summary.usage.accumulate(&usage);
                    meta.summary.updated_at = now_ms();
                    let _ = self.store.update_session_summary(&meta.summary);
                    self.publish_event(DaemonEvent::SessionUpsert {
                        session: meta.summary,
                    });
                }
            }
            DriverEvent::TurnCompleted { .. } => {
                // Ensure any streaming items in this session are marked finalized
                if let Ok(items) = self.store.list_transcript_items(session_id) {
                    for mut it in items {
                        if it.streaming {
                            it.streaming = false;
                            if it.kind == TranscriptKind::ToolCall
                                && it.tool_status == Some(ToolStatus::Running)
                            {
                                it.tool_status = Some(ToolStatus::Completed);
                                if it.text.starts_with("Running ") {
                                    let label = it.tool_name.as_deref().unwrap_or("tool");
                                    it.text = format!("Ran `{label}`");
                                }
                            }
                            let _ = self.store.upsert_transcript_item(&it);
                            self.publish_event(DaemonEvent::TranscriptUpsert {
                                session_id: session_id.to_string(),
                                item: it,
                            });
                        }
                    }
                }
                let mut ws_path_to_check = None;
                if let Ok(Some(mut meta)) = self.store.get_session_meta(session_id) {
                    meta.summary.status = SessionStatus::Idle;
                    meta.summary.unread = true;
                    meta.summary.updated_at = now_ms();
                    let _ = self.store.update_session_summary(&meta.summary);
                    if meta.summary.use_worktree {
                        ws_path_to_check = Some(meta.summary.workspace_path.clone());
                    }
                    self.publish_event(DaemonEvent::SessionUpsert {
                        session: meta.summary,
                    });
                }
                turn_done.notify_waiters();
                if let Some(ws_path) = ws_path_to_check {
                    self.refresh_conflicts_for_workspace(&ws_path).await;
                }
            }
            DriverEvent::Error { message, fatal } => {
                let err_item = TranscriptItem {
                    id: format!("err-{}", uuid::Uuid::new_v4()),
                    session_id: session_id.to_string(),
                    turn_id: None,
                    role: TranscriptRole::System,
                    kind: TranscriptKind::Error,
                    text: message.clone(),
                    tool_name: None,
                    tool_args: None,
                    tool_status: None,
                    tool_output: None,
                    child_session_id: None,
                    streaming: false,
                    created_at: now_ms(),
                    usage: None,
                };
                let _ = self.store.upsert_transcript_item(&err_item);
                self.publish_event(DaemonEvent::TranscriptUpsert {
                    session_id: session_id.to_string(),
                    item: err_item,
                });
                if let Ok(Some(mut meta)) = self.store.get_session_meta(session_id) {
                    meta.summary.last_error = Some(message);
                    if fatal {
                        meta.summary.status = SessionStatus::Error;
                    } else if meta.summary.status == SessionStatus::Running {
                        meta.summary.status = SessionStatus::Idle;
                    }
                    meta.summary.updated_at = now_ms();
                    let _ = self.store.update_session_summary(&meta.summary);
                    self.publish_event(DaemonEvent::SessionUpsert {
                        session: meta.summary,
                    });
                }
                turn_done.notify_waiters();
            }
            DriverEvent::Exited { exit_code } => {
                let _ = self.active_sessions.lock().await.remove(session_id);
                if let Ok(Some(mut meta)) = self.store.get_session_meta(session_id) {
                    if exit_code.unwrap_or(0) != 0 && meta.summary.status == SessionStatus::Running
                    {
                        meta.summary.status = SessionStatus::Error;
                        meta.summary.last_error =
                            Some(format!("Agent process exited with code {:?}", exit_code));
                    } else if meta.summary.status == SessionStatus::Running {
                        meta.summary.status = SessionStatus::Idle;
                    }
                    meta.summary.updated_at = now_ms();
                    let _ = self.store.update_session_summary(&meta.summary);
                    self.publish_event(DaemonEvent::SessionUpsert {
                        session: meta.summary,
                    });
                }
                turn_done.notify_waiters();
            }
        }
    }

    pub async fn send_message(
        self: &Arc<Self>,
        session_id: &str,
        text: String,
        attachments: Vec<PromptAttachment>,
        steer: bool,
    ) -> Result<(String, TranscriptItem, Arc<Notify>)> {
        let handle = self.ensure_running_handle(session_id).await?;
        let turn_id = format!("turn-{}", uuid::Uuid::new_v4());

        let user_item = TranscriptItem {
            id: format!("usr-{}", uuid::Uuid::new_v4()),
            session_id: session_id.to_string(),
            turn_id: Some(turn_id.clone()),
            role: TranscriptRole::User,
            kind: TranscriptKind::Message,
            text: text.clone(),
            tool_name: None,
            tool_args: None,
            tool_status: None,
            tool_output: None,
            child_session_id: None,
            streaming: false,
            created_at: now_ms(),
            usage: None,
        };
        self.store.upsert_transcript_item(&user_item)?;
        self.publish_event(DaemonEvent::TranscriptUpsert {
            session_id: session_id.to_string(),
            item: user_item.clone(),
        });

        if let Some(mut meta) = self.store.get_session_meta(session_id)? {
            meta.summary.status = SessionStatus::Running;
            meta.summary.unread = false;
            meta.summary.last_error = None;
            meta.summary.updated_at = now_ms();
            self.store.update_session_summary(&meta.summary)?;
            self.publish_event(DaemonEvent::SessionUpsert {
                session: meta.summary,
            });
        }

        let runner = handle.runner.clone();
        let state = self.clone();
        let sid = session_id.to_string();
        let prompt_input = PromptInput {
            turn_id: turn_id.clone(),
            text,
            attachments,
            steer,
        };
        let done_notify = handle.turn_done.clone();
        let done_for_err = done_notify.clone();

        tokio::spawn(async move {
            if let Err(err) = runner.send_prompt(prompt_input).await {
                state
                    .handle_driver_event(
                        &sid,
                        DriverEvent::Error {
                            message: err.to_string(),
                            fatal: false,
                        },
                        &done_for_err,
                    )
                    .await;
            }
        });

        Ok((turn_id, user_item, done_notify))
    }

    pub async fn stop_session(&self, session_id: &str, force: bool) -> Result<SessionSummary> {
        let maybe_handle = {
            let mut guard = self.active_sessions.lock().await;
            if force {
                guard.remove(session_id)
            } else {
                guard.get(session_id).map(|h| ActiveSessionHandle {
                    runner: h.runner.clone(),
                    turn_done: h.turn_done.clone(),
                })
            }
        };

        if let Some(h) = maybe_handle {
            let _ = h.runner.stop(force).await;
            h.turn_done.notify_waiters();
        }

        let mut meta = self
            .store
            .get_session_meta(session_id)?
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;
        meta.summary.status = if force {
            SessionStatus::Stopped
        } else {
            SessionStatus::Idle
        };
        meta.summary.updated_at = now_ms();
        self.store.update_session_summary(&meta.summary)?;
        self.publish_event(DaemonEvent::SessionUpsert {
            session: meta.summary.clone(),
        });
        Ok(meta.summary)
    }

    pub async fn resolve_approval(
        &self,
        session_id: &str,
        approval_id: &str,
        decision: ApprovalDecision,
        reason: Option<String>,
    ) -> Result<()> {
        let updated =
            self.store
                .resolve_approval(approval_id, decision, reason.as_deref())?;
        if !updated {
            return Err(anyhow!("approval not found or already resolved: {approval_id}"));
        }

        let maybe_runner = {
            let guard = self.active_sessions.lock().await;
            guard.get(session_id).map(|h| h.runner.clone())
        };
        if let Some(runner) = maybe_runner {
            runner
                .resolve_approval(approval_id, decision, reason.clone())
                .await?;
        }

        self.publish_event(DaemonEvent::ApprovalResolved {
            session_id: session_id.to_string(),
            approval_id: approval_id.to_string(),
            decision,
            reason,
        });

        if let Some(mut meta) = self.store.get_session_meta(session_id)? {
            if meta.summary.pending_approval_count == 0
                && meta.summary.status == SessionStatus::WaitingApproval
            {
                meta.summary.status = SessionStatus::Running;
                meta.summary.updated_at = now_ms();
                self.store.update_session_summary(&meta.summary)?;
            }
            if let Some(fresh) = self.store.get_session_meta(session_id)? {
                self.publish_event(DaemonEvent::SessionUpsert {
                    session: fresh.summary,
                });
            }
        }
        Ok(())
    }

    pub async fn delete_session(
        &self,
        session_id: &str,
        cleanup_worktree: bool,
    ) -> Result<()> {
        let meta = self
            .store
            .get_session_meta(session_id)?
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;

        if let Some(handle) = self.active_sessions.lock().await.remove(session_id) {
            let _ = handle.runner.stop(true).await;
            handle.turn_done.notify_waiters();
        }

        if cleanup_worktree && meta.summary.use_worktree {
            cleanup_session_worktree(
                Path::new(&meta.summary.workspace_path),
                meta.summary.worktree_path.as_deref().map(Path::new),
                meta.summary.branch.as_deref(),
            )
            .await;
        }

        self.store.delete_session(session_id)?;
        self.publish_event(DaemonEvent::SessionDeleted {
            session_id: session_id.to_string(),
        });

        if meta.summary.use_worktree {
            self.refresh_conflicts_for_workspace(&meta.summary.workspace_path)
                .await;
        }
        Ok(())
    }

    // ── Event-Sourced Session Fork & Context Handoff ────────────────────────

    pub async fn fork_session(
        self: &Arc<Self>,
        source_session_id: &str,
        params: ForkSessionParams,
    ) -> Result<SessionSummary> {
        let source_meta = self
            .store
            .get_session_meta(source_session_id)?
            .ok_or_else(|| anyhow!("source session not found: {source_session_id}"))?;

        if self.find_driver(&params.target_agent_id).await.is_none() {
            return Err(anyhow!(
                "unknown target agent driver: {}",
                params.target_agent_id
            ));
        }

        let all_items = self.store.list_transcript_items(source_session_id)?;
        let sliced_items: Vec<TranscriptItem> = if let Some(ref up_to) = params.up_to_item_id {
            let mut acc = Vec::new();
            let mut found = false;
            for item in all_items {
                let is_match = item.id == *up_to;
                acc.push(item);
                if is_match {
                    found = true;
                    break;
                }
            }
            if !found {
                return Err(anyhow!("transcript item `{up_to}` not found in source session"));
            }
            acc
        } else {
            all_items
        };

        let handoff_summary =
            build_context_handoff_summary(&source_meta.summary, &sliced_items);

        let combined_system_prompt = match &source_meta.system_prompt {
            Some(existing) if !existing.trim().is_empty() => {
                format!("{existing}\n\n{handoff_summary}")
            }
            _ => handoff_summary.clone(),
        };

        let new_session_id = format!("sess-{}", uuid::Uuid::new_v4());
        let mcp_token = format!("mcp-{}", uuid::Uuid::new_v4());

        let source_cwd = source_meta
            .summary
            .worktree_path
            .as_deref()
            .map(PathBuf::from);
        let worktree_info = if source_meta.summary.use_worktree {
            create_session_worktree(
                Path::new(&source_meta.summary.workspace_path),
                &self.config.data_dir,
                &new_session_id,
                source_cwd.as_deref(),
            )
            .await?
        } else {
            None
        };

        // Copy uncommitted modified/untracked files from source worktree into forked worktree
        if let (Some(src_wt), Some(dst_wt)) = (
            source_cwd.as_deref(),
            worktree_info.as_ref().map(|w| w.worktree_path.as_path()),
        ) {
            if let Ok(diff) = compute_session_diff(&source_meta.summary).await {
                for f in diff.files {
                    let src_file = src_wt.join(&f.path);
                    let dst_file = dst_wt.join(&f.path);
                    if src_file.is_file() {
                        if let Some(parent) = dst_file.parent() {
                            let _ = tokio::fs::create_dir_all(parent).await;
                        }
                        let _ = tokio::fs::copy(&src_file, &dst_file).await;
                    }
                }
            }
        }

        let ts = now_ms();
        let fork_title = params.title.unwrap_or_else(|| {
            format!(
                "Fork ({}) · {}",
                params.target_agent_id, source_meta.summary.title
            )
        });

        let forked_summary = SessionSummary {
            id: new_session_id.clone(),
            title: fork_title,
            agent_id: params.target_agent_id.clone(),
            model_id: params.target_model_id.clone(),
            effort: source_meta.summary.effort.clone(),
            runtime_mode: source_meta.summary.runtime_mode,
            status: SessionStatus::Idle,
            workspace_path: source_meta.summary.workspace_path.clone(),
            worktree_path: worktree_info
                .as_ref()
                .map(|w| w.worktree_path.to_string_lossy().to_string()),
            branch: worktree_info
                .as_ref()
                .map(|w| w.branch.clone())
                .or(source_meta.summary.branch.clone()),
            base_branch: worktree_info
                .as_ref()
                .map(|w| w.base_branch.clone())
                .or(source_meta.summary.base_branch.clone()),
            use_worktree: worktree_info.is_some(),
            parent_session_id: source_meta.summary.parent_session_id.clone(),
            forked_from_session_id: Some(source_session_id.to_string()),
            forked_up_to_item_id: params.up_to_item_id.clone(),
            compare_group_id: None,
            pending_approval_count: 0,
            unread: false,
            last_error: None,
            created_at: ts,
            updated_at: ts,
            usage: UsageStats::default(),
        };

        self.store.insert_session(&StoredSessionMeta {
            summary: forked_summary.clone(),
            system_prompt: Some(combined_system_prompt),
            resume_token: None,
            mcp_token,
        })?;

        // Event-sourced replay of prior transcript items into forked session
        for mut old_item in sliced_items {
            old_item.id = format!("fork-{}", uuid::Uuid::new_v4());
            old_item.session_id = new_session_id.clone();
            old_item.streaming = false;
            self.store.upsert_transcript_item(&old_item)?;
        }

        let marker_item = TranscriptItem {
            id: format!("sys-{}", uuid::Uuid::new_v4()),
            session_id: new_session_id.clone(),
            turn_id: None,
            role: TranscriptRole::System,
            kind: TranscriptKind::Message,
            text: format!(
                "Forked conversation from `{}` (`{}` → `{}`) with structured context handoff.",
                source_meta.summary.title,
                source_meta.summary.agent_id,
                params.target_agent_id
            ),
            tool_name: None,
            tool_args: None,
            tool_status: None,
            tool_output: Some(handoff_summary),
            child_session_id: None,
            streaming: false,
            created_at: now_ms(),
            usage: None,
        };
        self.store.upsert_transcript_item(&marker_item)?;

        self.publish_event(DaemonEvent::SessionUpsert {
            session: forked_summary.clone(),
        });

        Ok(forked_summary)
    }

    // ── Diff, Review, Verify, Merge & Conflict Radar ────────────────────────

    pub async fn session_diff(&self, session_id: &str) -> Result<SessionDiff> {
        let meta = self
            .store
            .get_session_meta(session_id)?
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;
        compute_session_diff(&meta.summary).await
    }

    pub async fn submit_review(
        self: &Arc<Self>,
        session_id: &str,
        comments: Vec<baton_protocol::ReviewComment>,
        summary_note: Option<String>,
    ) -> Result<TranscriptItem> {
        if comments.is_empty() && summary_note.as_deref().unwrap_or("").trim().is_empty() {
            return Err(anyhow!("review must contain at least one comment or summary"));
        }

        let diff = self.session_diff(session_id).await.ok();
        let mut formatted = String::from(
            "Please address the following code review comments in the current workspace:\n\n",
        );
        if let Some(note) = summary_note.as_deref().filter(|s| !s.trim().is_empty()) {
            formatted.push_str(&format!("Overall review summary: {note}\n\n"));
        }

        for (idx, c) in comments.iter().enumerate() {
            formatted.push_str(&format!(
                "{}. `{}:{}` — {}\n",
                idx + 1,
                c.file_path,
                c.line,
                c.body.trim()
            ));
            let ctx = c.hunk_context.clone().or_else(|| {
                diff.as_ref().and_then(|d| {
                    d.files
                        .iter()
                        .find(|f| f.path == c.file_path)
                        .and_then(|f| {
                            f.hunks.iter().find(|h| {
                                c.line >= h.new_start
                                    && c.line <= h.new_start + h.new_lines.max(1)
                            })
                        })
                        .map(|h| {
                            let mut snippet = format!("{}\n", h.header);
                            for l in h.lines.iter().take(12) {
                                let prefix = match l.kind {
                                    baton_protocol::DiffLineKind::Add => '+',
                                    baton_protocol::DiffLineKind::Del => '-',
                                    baton_protocol::DiffLineKind::Context => ' ',
                                };
                                snippet.push(prefix);
                                snippet.push_str(&l.content);
                                snippet.push('\n');
                            }
                            snippet
                        })
                })
            });
            if let Some(snippet) = ctx {
                formatted.push_str("```diff\n");
                formatted.push_str(snippet.trim_end());
                formatted.push_str("\n```\n");
            }
        }

        let review_item = TranscriptItem {
            id: format!("rev-{}", uuid::Uuid::new_v4()),
            session_id: session_id.to_string(),
            turn_id: None,
            role: TranscriptRole::User,
            kind: TranscriptKind::Review,
            text: formatted.clone(),
            tool_name: Some("code_review".to_string()),
            tool_args: Some(serde_json::to_value(&comments)?),
            tool_status: Some(ToolStatus::Completed),
            tool_output: None,
            child_session_id: None,
            streaming: false,
            created_at: now_ms(),
            usage: None,
        };
        self.store.upsert_transcript_item(&review_item)?;
        self.publish_event(DaemonEvent::TranscriptUpsert {
            session_id: session_id.to_string(),
            item: review_item.clone(),
        });

        // Dispatch prompt to the session's running agent
        let handle = self.ensure_running_handle(session_id).await?;
        let turn_id = format!("turn-{}", uuid::Uuid::new_v4());
        if let Some(mut meta) = self.store.get_session_meta(session_id)? {
            meta.summary.status = SessionStatus::Running;
            meta.summary.updated_at = now_ms();
            self.store.update_session_summary(&meta.summary)?;
            self.publish_event(DaemonEvent::SessionUpsert {
                session: meta.summary,
            });
        }

        let runner = handle.runner.clone();
        let state = self.clone();
        let sid = session_id.to_string();
        let done = handle.turn_done.clone();
        tokio::spawn(async move {
            if let Err(err) = runner
                .send_prompt(PromptInput {
                    turn_id,
                    text: formatted,
                    attachments: vec![],
                    steer: false,
                })
                .await
            {
                state
                    .handle_driver_event(
                        &sid,
                        DriverEvent::Error {
                            message: err.to_string(),
                            fatal: false,
                        },
                        &done,
                    )
                    .await;
            }
        });

        Ok(review_item)
    }

    pub async fn verify_session(
        &self,
        session_id: &str,
        explicit_commands: Option<Vec<String>>,
    ) -> Result<VerificationResult> {
        let meta = self
            .store
            .get_session_meta(session_id)?
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;

        let cwd = meta
            .summary
            .worktree_path
            .as_deref()
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from(&meta.summary.workspace_path));

        let commands = match explicit_commands {
            Some(cmds) if !cmds.is_empty() => cmds,
            _ => detect_verification_commands(&cwd).await,
        };

        let start = Instant::now();
        let mut cmd_results = Vec::with_capacity(commands.len());
        let mut combined_stdout = String::new();
        let mut combined_stderr = String::new();
        let mut overall_passed = true;
        let mut last_exit = 0;
        let path_env = enriched_path();

        for cmd_str in &commands {
            let cmd_start = Instant::now();
            let res = tokio::time::timeout(
                std::time::Duration::from_secs(120),
                Command::new("zsh")
                    .arg("-c")
                    .arg(cmd_str)
                    .current_dir(&cwd)
                    .env("PATH", &path_env)
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .output(),
            )
            .await;

            let (code, stdout, stderr) = match res {
                Ok(Ok(output)) => (
                    output.status.code().unwrap_or(-1),
                    String::from_utf8_lossy(&output.stdout).to_string(),
                    String::from_utf8_lossy(&output.stderr).to_string(),
                ),
                Ok(Err(e)) => (-1, String::new(), format!("Failed to spawn `{cmd_str}`: {e}")),
                Err(_) => (124, String::new(), format!("Command `{cmd_str}` timed out")),
            };

            let passed = code == 0;
            if !passed {
                overall_passed = false;
                last_exit = code;
            }
            if !stdout.is_empty() {
                combined_stdout.push_str(&format!("$ {cmd_str}\n{stdout}\n"));
            }
            if !stderr.is_empty() {
                combined_stderr.push_str(&format!("$ {cmd_str}\n{stderr}\n"));
            }

            cmd_results.push(VerificationCommandResult {
                command: cmd_str.clone(),
                exit_code: code,
                passed,
                stdout,
                stderr,
                duration_ms: cmd_start.elapsed().as_millis() as u64,
            });
        }

        let total_ms = start.elapsed().as_millis() as u64;
        let summary = if overall_passed {
            format!(
                "Verification passed ({} check{} in {}ms): {}",
                cmd_results.len(),
                if cmd_results.len() == 1 { "" } else { "s" },
                total_ms,
                commands.join(", ")
            )
        } else {
            format!(
                "Verification failed (exit {last_exit} in {total_ms}ms): {}",
                commands.join(", ")
            )
        };

        let ver_id = format!("ver-{}", uuid::Uuid::new_v4());
        let result = VerificationResult {
            id: ver_id.clone(),
            session_id: session_id.to_string(),
            passed: overall_passed,
            summary: summary.clone(),
            commands: cmd_results,
            stdout: combined_stdout.clone(),
            stderr: combined_stderr.clone(),
            exit_code: if overall_passed { 0 } else { last_exit },
            duration_ms: total_ms,
            created_at: now_ms(),
        };

        let combined_out = format!("{}\n{}", combined_stdout.trim(), combined_stderr.trim())
            .trim()
            .to_string();
        let item = TranscriptItem {
            id: ver_id,
            session_id: session_id.to_string(),
            turn_id: None,
            role: TranscriptRole::System,
            kind: TranscriptKind::Verification,
            text: summary,
            tool_name: Some(commands.join(" && ")),
            tool_args: None,
            tool_status: Some(if overall_passed {
                ToolStatus::Completed
            } else {
                ToolStatus::Error
            }),
            tool_output: if combined_out.is_empty() {
                None
            } else {
                Some(combined_out)
            },
            child_session_id: None,
            streaming: false,
            created_at: result.created_at,
            usage: None,
        };
        self.store.upsert_transcript_item(&item)?;
        self.publish_event(DaemonEvent::TranscriptUpsert {
            session_id: session_id.to_string(),
            item,
        });

        Ok(result)
    }

    pub async fn merge_session(&self, session_id: &str) -> Result<MergeResult> {
        let meta = self
            .store
            .get_session_meta(session_id)?
            .ok_or_else(|| anyhow!("session not found: {session_id}"))?;
        let res = merge_session_worktree(&meta.summary).await?;
        self.refresh_conflicts_for_workspace(&meta.summary.workspace_path)
            .await;
        Ok(res)
    }

    pub async fn get_conflicts(&self, workspace_path: Option<&str>) -> Result<Vec<ConflictEntry>> {
        let sessions = self.store.list_sessions()?;
        if let Some(ws) = workspace_path.filter(|s| !s.trim().is_empty()) {
            let norm = Self::normalize_workspace_path(ws)
                .to_string_lossy()
                .to_string();
            return Ok(compute_workspace_conflicts(&norm, &sessions).await);
        }

        let mut ws_paths: Vec<String> = sessions
            .iter()
            .map(|s| s.workspace_path.clone())
            .collect();
        ws_paths.sort();
        ws_paths.dedup();

        let mut all = Vec::new();
        for ws in ws_paths {
            let mut entries = compute_workspace_conflicts(&ws, &sessions).await;
            all.append(&mut entries);
        }
        Ok(all)
    }

    pub async fn refresh_conflicts_for_workspace(&self, workspace_path: &str) {
        if let Ok(sessions) = self.store.list_sessions() {
            let conflicts = compute_workspace_conflicts(workspace_path, &sessions).await;
            self.publish_event(DaemonEvent::ConflictsUpdated {
                workspace_path: workspace_path.to_string(),
                conflicts,
            });
        }
    }
}

fn build_context_handoff_summary(
    source: &SessionSummary,
    items: &[TranscriptItem],
) -> String {
    let mut out = format!(
        "## Baton Session Fork Handoff\n- Source Session: `{}` (`{}`)\n- Source Engine: `{}`\n- Workspace: `{}`\n\n### Prior Conversation Summary\n",
        source.title, source.id, source.agent_id, source.workspace_path
    );
    for item in items.iter().take(40) {
        match item.kind {
            TranscriptKind::Message | TranscriptKind::Review => {
                let role_label = match item.role {
                    TranscriptRole::User => "User",
                    TranscriptRole::Assistant => "Assistant",
                    TranscriptRole::System => "System",
                    TranscriptRole::Tool => "Tool",
                };
                let snippet: String = item.text.chars().take(600).collect();
                out.push_str(&format!("- **{role_label}**: {}\n", snippet.trim()));
            }
            TranscriptKind::ToolCall => {
                if let Some(ref tool) = item.tool_name {
                    out.push_str(&format!(
                        "- **Tool `{tool}`**: status={:?}\n",
                        item.tool_status
                    ));
                }
            }
            TranscriptKind::Verification => {
                out.push_str(&format!("- **Verification**: {}\n", item.text.trim()));
            }
            _ => {}
        }
    }
    out
}

async fn detect_verification_commands(cwd: &Path) -> Vec<String> {
    if cwd.join("Cargo.toml").exists() {
        return vec!["cargo check".to_string()];
    }
    let pkg_json = cwd.join("package.json");
    if pkg_json.exists() {
        let runner = if cwd.join("pnpm-lock.yaml").exists() {
            "pnpm"
        } else if cwd.join("bun.lockb").exists() || cwd.join("bun.lock").exists() {
            "bun run"
        } else if cwd.join("yarn.lock").exists() {
            "yarn"
        } else {
            "npm run"
        };
        if let Ok(raw) = tokio::fs::read_to_string(&pkg_json).await {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
                if let Some(scripts) = val.get("scripts").and_then(|s| s.as_object()) {
                    let mut cmds = Vec::new();
                    if scripts.contains_key("typecheck") {
                        cmds.push(format!("{runner} typecheck"));
                    } else if scripts.contains_key("check") {
                        cmds.push(format!("{runner} check"));
                    }
                    if scripts.contains_key("test") {
                        cmds.push(format!("{runner} test"));
                    } else if cmds.is_empty() && scripts.contains_key("build") {
                        cmds.push(format!("{runner} build"));
                    }
                    if !cmds.is_empty() {
                        return cmds;
                    }
                }
            }
        }
    }
    if cwd.join("pyproject.toml").exists() || cwd.join("pytest.ini").exists() {
        return vec!["pytest".to_string()];
    }
    vec!["git status --short".to_string()]
}
