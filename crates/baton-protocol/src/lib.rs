pub use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use tokio::sync::{mpsc, oneshot, Mutex};

pub fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

#[derive(Debug, thiserror::Error)]
pub enum ProtocolError {
    #[error("agent unavailable: {0}")]
    Unavailable(String),
    #[error("invalid configuration: {0}")]
    InvalidConfig(String),
    #[error("process error: {0}")]
    Process(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
    #[error("session stopped")]
    Stopped,
    #[error("approval not found: {0}")]
    ApprovalNotFound(String),
    #[error("{0}")]
    Other(String),
}

// ── Runtime Permission Mode & Ceiling ───────────────────────────────────────

#[derive(
    Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, Default,
)]
pub enum RuntimeMode {
    #[default]
    #[serde(
        rename = "approval-required",
        alias = "approval_required",
        alias = "approvalRequired"
    )]
    ApprovalRequired,
    #[serde(
        rename = "auto-accept-edits",
        alias = "auto_accept_edits",
        alias = "autoAcceptEdits"
    )]
    AutoAcceptEdits,
    #[serde(rename = "full-access", alias = "full_access", alias = "fullAccess")]
    FullAccess,
}

impl RuntimeMode {
    pub fn rank(self) -> u8 {
        match self {
            RuntimeMode::ApprovalRequired => 0,
            RuntimeMode::AutoAcceptEdits => 1,
            RuntimeMode::FullAccess => 2,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            RuntimeMode::ApprovalRequired => "approval-required",
            RuntimeMode::AutoAcceptEdits => "auto-accept-edits",
            RuntimeMode::FullAccess => "full-access",
        }
    }

    pub fn all() -> Vec<RuntimeMode> {
        vec![
            RuntimeMode::ApprovalRequired,
            RuntimeMode::AutoAcceptEdits,
            RuntimeMode::FullAccess,
        ]
    }
}

/// Enforces the permission ceiling: a child session can never exceed its parent's `RuntimeMode`.
pub fn clamp_child_mode(parent: RuntimeMode, requested: RuntimeMode) -> RuntimeMode {
    if requested.rank() <= parent.rank() {
        requested
    } else {
        parent
    }
}

pub fn clamp_optional_child_mode(
    parent: RuntimeMode,
    requested: Option<RuntimeMode>,
) -> RuntimeMode {
    match requested {
        Some(req) => clamp_child_mode(parent, req),
        None => parent,
    }
}

// ── Agent Catalog & Models ──────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AgentProtocol {
    Rpc,
    Acp,
    #[default]
    Cli,
    Fake,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum AgentCategory {
    #[default]
    Featured,
    Acp,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ModelInfo {
    pub id: String,
    pub name: String,
    pub provider: String,
    #[serde(default)]
    pub supports_reasoning: bool,
    #[serde(default)]
    pub supports_images: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct AgentCatalogEntry {
    pub id: String,
    pub name: String,
    pub protocol: AgentProtocol,
    pub binary: String,
    pub binary_path: Option<String>,
    pub available: bool,
    pub status_text: String,
    pub version: Option<String>,
    #[serde(default)]
    pub models: Vec<ModelInfo>,
    #[serde(default)]
    pub supported_modes: Vec<RuntimeMode>,
    #[serde(default)]
    pub supports_resume: bool,
    #[serde(default)]
    pub supports_worktree: bool,
    pub category: AgentCategory,
}

// ── Workspaces & Sessions ───────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceEntry {
    pub id: String,
    pub name: String,
    pub path: String,
    pub is_git_repo: bool,
    pub branch: Option<String>,
    pub dirty_files: usize,
    pub last_opened_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SessionStatus {
    #[default]
    Idle,
    Starting,
    Running,
    WaitingApproval,
    Error,
    Stopped,
}

impl SessionStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            SessionStatus::Idle => "idle",
            SessionStatus::Starting => "starting",
            SessionStatus::Running => "running",
            SessionStatus::WaitingApproval => "waiting_approval",
            SessionStatus::Error => "error",
            SessionStatus::Stopped => "stopped",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UsageStats {
    #[serde(default)]
    pub input_tokens: u64,
    #[serde(default)]
    pub output_tokens: u64,
    #[serde(default)]
    pub cache_read_tokens: u64,
    #[serde(default)]
    pub cost_usd: f64,
}

impl UsageStats {
    pub fn accumulate(&mut self, other: &UsageStats) {
        self.input_tokens = self.input_tokens.saturating_add(other.input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(other.output_tokens);
        self.cache_read_tokens = self.cache_read_tokens.saturating_add(other.cache_read_tokens);
        self.cost_usd += other.cost_usd;
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSummary {
    pub id: String,
    pub title: String,
    pub agent_id: String,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub runtime_mode: RuntimeMode,
    pub status: SessionStatus,
    pub workspace_path: String,
    pub worktree_path: Option<String>,
    pub branch: Option<String>,
    pub base_branch: Option<String>,
    #[serde(default)]
    pub use_worktree: bool,
    pub parent_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_from_session_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub forked_up_to_item_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub compare_group_id: Option<String>,
    #[serde(default)]
    pub pending_approval_count: usize,
    #[serde(default)]
    pub unread: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub usage: UsageStats,
}

// ── Transcript & HITL Approvals ─────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TranscriptRole {
    User,
    #[default]
    Assistant,
    System,
    Tool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TranscriptKind {
    #[default]
    Message,
    Thinking,
    ToolCall,
    Subagent,
    Verification,
    Review,
    Error,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ToolStatus {
    #[default]
    Running,
    Completed,
    Error,
    #[serde(alias = "waiting_approval", alias = "pending")]
    PendingApproval,
    Denied,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct TranscriptItem {
    pub id: String,
    #[serde(default)]
    pub session_id: String,
    pub turn_id: Option<String>,
    pub role: TranscriptRole,
    pub kind: TranscriptKind,
    pub text: String,
    pub tool_name: Option<String>,
    pub tool_args: Option<serde_json::Value>,
    pub tool_status: Option<ToolStatus>,
    pub tool_output: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub child_session_id: Option<String>,
    #[serde(default)]
    pub streaming: bool,
    pub created_at: i64,
    pub usage: Option<UsageStats>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum ApprovalRisk {
    Low,
    #[default]
    Medium,
    High,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalRequest {
    pub id: String,
    pub session_id: String,
    pub tool_name: String,
    pub title: String,
    pub description: String,
    pub input_preview: String,
    pub risk: ApprovalRisk,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ApprovalDecision {
    #[serde(alias = "allow_once", alias = "allowOnce")]
    Allow,
    #[serde(alias = "allowSession")]
    AllowSession,
    Deny,
}

// ── Diff, Review, Verification, Conflict Radar & Voice ──────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffLineKind {
    Context,
    Add,
    Del,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine {
    pub kind: DiffLineKind,
    pub old_line: Option<u32>,
    pub new_line: Option<u32>,
    pub content: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffHunk {
    pub header: String,
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<DiffLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DiffFileStatus {
    Added,
    Modified,
    Deleted,
    Renamed,
    Untracked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: DiffFileStatus,
    pub additions: usize,
    pub deletions: usize,
    pub patch: String,
    pub hunks: Vec<DiffHunk>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct DiffStats {
    pub files_changed: usize,
    pub additions: usize,
    pub deletions: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionDiff {
    pub session_id: String,
    pub workspace_path: String,
    pub branch: Option<String>,
    pub files: Vec<DiffFile>,
    pub stats: DiffStats,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewComment {
    #[serde(default)]
    pub id: Option<String>,
    #[serde(alias = "path")]
    pub file_path: String,
    pub line: u32,
    #[serde(default)]
    pub old_line: Option<u32>,
    #[serde(default)]
    pub side: Option<String>,
    #[serde(alias = "comment", alias = "text")]
    pub body: String,
    #[serde(default)]
    pub hunk_context: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationCommandResult {
    pub command: String,
    pub exit_code: i32,
    pub passed: bool,
    pub stdout: String,
    pub stderr: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerificationResult {
    pub id: String,
    pub session_id: String,
    pub passed: bool,
    pub summary: String,
    pub commands: Vec<VerificationCommandResult>,
    pub stdout: String,
    pub stderr: String,
    pub exit_code: i32,
    pub duration_ms: u64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LineRange {
    pub start: u32,
    pub end: u32,
}

impl LineRange {
    pub fn overlaps(self, other: LineRange) -> bool {
        self.start <= other.end && other.start <= self.end
    }

    pub fn intersection(self, other: LineRange) -> Option<LineRange> {
        let start = self.start.max(other.start);
        let end = self.end.min(other.end);
        if start <= end {
            Some(LineRange { start, end })
        } else {
            None
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictSessionRef {
    pub session_id: String,
    pub session_title: String,
    pub agent_id: String,
    pub branch: Option<String>,
    pub ranges: Vec<LineRange>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ConflictSeverity {
    Warning,
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConflictEntry {
    pub workspace_path: String,
    pub file_path: String,
    pub severity: ConflictSeverity,
    pub overlapping_lines: Vec<LineRange>,
    pub sessions: Vec<ConflictSessionRef>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatus {
    pub active: bool,
    pub available: bool,
    pub device: Option<String>,
    pub locale: String,
    pub rms_level: f32,
    pub partial_text: String,
    pub final_text: String,
    pub last_error: Option<String>,
}

impl Default for VoiceStatus {
    fn default() -> Self {
        Self {
            active: false,
            available: false,
            device: None,
            locale: "zh-CN".to_string(),
            rms_level: 0.0,
            partial_text: String::new(),
            final_text: String::new(),
            last_error: None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VoiceEventKind {
    Ready,
    Level,
    Partial,
    Final,
    Stopped,
    Error,
}

// ── WebSocket Daemon Broadcast Events ───────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum DaemonEvent {
    #[serde(rename = "session.upsert")]
    #[serde(rename_all = "camelCase")]
    SessionUpsert { session: SessionSummary },

    #[serde(rename = "session.deleted")]
    #[serde(rename_all = "camelCase")]
    SessionDeleted { session_id: String },

    #[serde(rename = "transcript.upsert")]
    #[serde(rename_all = "camelCase")]
    TranscriptUpsert {
        session_id: String,
        item: TranscriptItem,
    },

    #[serde(rename = "transcript.delta")]
    #[serde(rename_all = "camelCase")]
    TranscriptDelta {
        session_id: String,
        item_id: String,
        turn_id: Option<String>,
        role: TranscriptRole,
        kind: TranscriptKind,
        delta: String,
    },

    #[serde(rename = "approval.requested")]
    #[serde(rename_all = "camelCase")]
    ApprovalRequested {
        session_id: String,
        approval: ApprovalRequest,
    },

    #[serde(rename = "approval.resolved")]
    #[serde(rename_all = "camelCase")]
    ApprovalResolved {
        session_id: String,
        approval_id: String,
        decision: ApprovalDecision,
        reason: Option<String>,
    },

    #[serde(rename = "conflicts.updated")]
    #[serde(rename_all = "camelCase")]
    ConflictsUpdated {
        workspace_path: String,
        conflicts: Vec<ConflictEntry>,
    },

    #[serde(rename = "voice.transcript")]
    #[serde(rename_all = "camelCase")]
    VoiceTranscript {
        kind: VoiceEventKind,
        text: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        rms: Option<f32>,
        #[serde(skip_serializing_if = "Option::is_none")]
        device: Option<String>,
        #[serde(skip_serializing_if = "Option::is_none")]
        message: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonEnvelope {
    pub seq: u64,
    pub timestamp: i64,
    pub event: DaemonEvent,
}

// ── Agent Driver Traits & Events ────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct McpServerEndpoint {
    pub name: String,
    pub url: String,
    pub bearer_token: Option<String>,
    pub stdio_command: Option<String>,
    #[serde(default)]
    pub stdio_args: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PromptAttachment {
    pub name: String,
    pub mime_type: String,
    pub data: Option<String>,
    pub path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct PromptInput {
    pub turn_id: String,
    pub text: String,
    #[serde(default)]
    pub attachments: Vec<PromptAttachment>,
    #[serde(default)]
    pub steer: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionLaunchConfig {
    pub session_id: String,
    pub agent_id: String,
    pub model_id: Option<String>,
    pub effort: Option<String>,
    pub runtime_mode: RuntimeMode,
    pub cwd: PathBuf,
    pub system_prompt: Option<String>,
    pub resume_token: Option<String>,
    pub mcp_server: Option<McpServerEndpoint>,
    #[serde(default)]
    pub env: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum DriverEvent {
    StatusChanged {
        status: SessionStatus,
        message: Option<String>,
    },
    ResumeToken {
        token: String,
    },
    TranscriptUpsert {
        item: TranscriptItem,
    },
    TranscriptDelta {
        item_id: String,
        turn_id: Option<String>,
        role: TranscriptRole,
        kind: TranscriptKind,
        delta: String,
    },
    TranscriptCompleted {
        item_id: String,
        usage: Option<UsageStats>,
    },
    ToolCallStarted {
        item_id: String,
        turn_id: Option<String>,
        tool_name: String,
        tool_args: Option<serde_json::Value>,
    },
    ToolCallUpdated {
        item_id: String,
        status: ToolStatus,
        output: Option<String>,
    },
    ApprovalRequested {
        approval: ApprovalRequest,
    },
    UsageUpdated {
        usage: UsageStats,
    },
    TurnCompleted {
        turn_id: Option<String>,
        usage: Option<UsageStats>,
    },
    Error {
        message: String,
        fatal: bool,
    },
    Exited {
        exit_code: Option<i32>,
    },
}

pub type DriverEventTx = mpsc::UnboundedSender<DriverEvent>;
pub type DriverEventRx = mpsc::UnboundedReceiver<DriverEvent>;

#[async_trait]
pub trait AgentDriver: Send + Sync {
    fn id(&self) -> &str;

    async fn probe(&self) -> Result<AgentCatalogEntry, ProtocolError>;

    async fn start_session(
        &self,
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
    ) -> Result<Box<dyn RunningAgentSession>, ProtocolError>;
}

/// Methods take `&self` so `resolve_approval` and `stop` can be called concurrently
/// while a prompt turn is active.
#[async_trait]
pub trait RunningAgentSession: Send + Sync {
    async fn send_prompt(&self, input: PromptInput) -> Result<(), ProtocolError>;

    async fn resolve_approval(
        &self,
        approval_id: &str,
        decision: ApprovalDecision,
        reason: Option<String>,
    ) -> Result<(), ProtocolError>;

    async fn stop(&self, force: bool) -> Result<(), ProtocolError>;
}

// ── Deterministic FakeAgentDriver (Tests & Demo Mode) ───────────────────────

#[derive(Debug, Clone)]
pub struct FakeAgentDriver {
    id: String,
    name: String,
}

impl Default for FakeAgentDriver {
    fn default() -> Self {
        Self::new()
    }
}

impl FakeAgentDriver {
    pub fn new() -> Self {
        Self {
            id: "fake".to_string(),
            name: "Fake Deterministic Agent".to_string(),
        }
    }

    pub fn with_identity(id: impl Into<String>, name: impl Into<String>) -> Self {
        Self {
            id: id.into(),
            name: name.into(),
        }
    }
}

#[async_trait]
impl AgentDriver for FakeAgentDriver {
    fn id(&self) -> &str {
        &self.id
    }

    async fn probe(&self) -> Result<AgentCatalogEntry, ProtocolError> {
        Ok(AgentCatalogEntry {
            id: self.id.clone(),
            name: self.name.clone(),
            protocol: AgentProtocol::Fake,
            binary: "fake-agent".to_string(),
            binary_path: Some("/builtin/fake-agent".to_string()),
            available: true,
            status_text: "Ready (deterministic test driver)".to_string(),
            version: Some("0.1.0".to_string()),
            models: vec![
                ModelInfo {
                    id: "fake-fast".to_string(),
                    name: "Fake Fast".to_string(),
                    provider: "baton".to_string(),
                    supports_reasoning: false,
                    supports_images: true,
                },
                ModelInfo {
                    id: "fake-reasoning".to_string(),
                    name: "Fake Reasoning".to_string(),
                    provider: "baton".to_string(),
                    supports_reasoning: true,
                    supports_images: true,
                },
            ],
            supported_modes: RuntimeMode::all(),
            supports_resume: true,
            supports_worktree: true,
            category: AgentCategory::Custom,
        })
    }

    async fn start_session(
        &self,
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
    ) -> Result<Box<dyn RunningAgentSession>, ProtocolError> {
        let _ = event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Idle,
            message: None,
        });
        Ok(Box::new(FakeRunningSession {
            config,
            event_tx,
            approvals: Arc::new(Mutex::new(HashMap::new())),
            allow_session_tools: Arc::new(AtomicBool::new(false)),
            stopped: Arc::new(AtomicBool::new(false)),
            cancel_notify: Arc::new(tokio::sync::Notify::new()),
        }))
    }
}

struct PendingFakeApproval {
    tx: oneshot::Sender<(ApprovalDecision, Option<String>)>,
}

struct FakeRunningSession {
    config: SessionLaunchConfig,
    event_tx: DriverEventTx,
    approvals: Arc<Mutex<HashMap<String, PendingFakeApproval>>>,
    allow_session_tools: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
    cancel_notify: Arc<tokio::sync::Notify>,
}

/// Optional directive `[write:rel/path.txt:file contents]` for deterministic git/worktree tests.
fn extract_write_directive(text: &str) -> Option<(String, String)> {
    let start = text.find("[write:")?;
    let rest = &text[start + "[write:".len()..];
    let end = rest.find(']')?;
    let inner = &rest[..end];
    let (path, content) = inner.split_once(':')?;
    Some((path.trim().to_string(), content.replace("\\n", "\n")))
}

#[async_trait]
impl RunningAgentSession for FakeRunningSession {
    async fn send_prompt(&self, input: PromptInput) -> Result<(), ProtocolError> {
        if self.stopped.load(Ordering::SeqCst) {
            return Err(ProtocolError::Stopped);
        }

        let config = self.config.clone();
        let event_tx = self.event_tx.clone();
        let approvals = self.approvals.clone();
        let allow_session_tools = self.allow_session_tools.clone();
        let stopped = self.stopped.clone();
        let cancel_notify = self.cancel_notify.clone();

        tokio::spawn(async move {
            let turn_id = Some(input.turn_id.clone());
            let _ = event_tx.send(DriverEvent::StatusChanged {
                status: SessionStatus::Running,
                message: None,
            });

            // Emit deterministic thinking trace
            let think_id = format!("think-{}", uuid::Uuid::new_v4());
            let _ = event_tx.send(DriverEvent::TranscriptUpsert {
                item: TranscriptItem {
                    id: think_id.clone(),
                    session_id: config.session_id.clone(),
                    turn_id: turn_id.clone(),
                    role: TranscriptRole::Assistant,
                    kind: TranscriptKind::Thinking,
                    text: String::new(),
                    tool_name: None,
                    tool_args: None,
                    tool_status: None,
                    tool_output: None,
                    child_session_id: None,
                    streaming: true,
                    created_at: now_ms(),
                    usage: None,
                },
            });
            let _ = event_tx.send(DriverEvent::TranscriptDelta {
                item_id: think_id.clone(),
                turn_id: turn_id.clone(),
                role: TranscriptRole::Assistant,
                kind: TranscriptKind::Thinking,
                delta: format!("Analyzing prompt for `{}`...", config.agent_id),
            });
            let _ = event_tx.send(DriverEvent::TranscriptCompleted {
                item_id: think_id,
                usage: None,
            });

            if input.text.contains("[slow]") {
                tokio::select! {
                    _ = tokio::time::sleep(std::time::Duration::from_secs(5)) => {}
                    _ = cancel_notify.notified() => {
                        let _ = event_tx.send(DriverEvent::StatusChanged {
                            status: SessionStatus::Idle,
                            message: Some("Cancelled".to_string()),
                        });
                        return;
                    }
                }
            }

            let write_directive = extract_write_directive(&input.text);
            let needs_approval = input.text.contains("[approval]")
                || (write_directive.is_some()
                    && config.runtime_mode == RuntimeMode::ApprovalRequired);

            let mut approved = true;
            let mut denial_reason: Option<String> = None;

            if needs_approval && !allow_session_tools.load(Ordering::SeqCst) {
                let tool_item_id = format!("tool-{}", uuid::Uuid::new_v4());
                let approval_id = format!("appr-{}", uuid::Uuid::new_v4());
                let tool_name = if write_directive.is_some() {
                    "write_file"
                } else {
                    "bash"
                };

                let _ = event_tx.send(DriverEvent::ToolCallStarted {
                    item_id: tool_item_id.clone(),
                    turn_id: turn_id.clone(),
                    tool_name: tool_name.to_string(),
                    tool_args: Some(serde_json::json!({ "prompt": input.text })),
                });
                let _ = event_tx.send(DriverEvent::ToolCallUpdated {
                    item_id: tool_item_id.clone(),
                    status: ToolStatus::PendingApproval,
                    output: None,
                });

                let (tx, rx) = oneshot::channel();
                approvals
                    .lock()
                    .await
                    .insert(approval_id.clone(), PendingFakeApproval { tx });

                let _ = event_tx.send(DriverEvent::StatusChanged {
                    status: SessionStatus::WaitingApproval,
                    message: Some("Waiting for approval".to_string()),
                });
                let _ = event_tx.send(DriverEvent::ApprovalRequested {
                    approval: ApprovalRequest {
                        id: approval_id.clone(),
                        session_id: config.session_id.clone(),
                        tool_name: tool_name.to_string(),
                        title: format!("Allow `{tool_name}` execution?"),
                        description: "Deterministic fake driver requested tool approval."
                            .to_string(),
                        input_preview: input.text.clone(),
                        risk: ApprovalRisk::Medium,
                        created_at: now_ms(),
                    },
                });

                let decision = tokio::select! {
                    res = rx => res.ok(),
                    _ = cancel_notify.notified() => None,
                };

                let _ = approvals.lock().await.remove(&approval_id);

                match decision {
                    Some((ApprovalDecision::Allow, _)) => {
                        let _ = event_tx.send(DriverEvent::ToolCallUpdated {
                            item_id: tool_item_id,
                            status: ToolStatus::Completed,
                            output: Some("Approved once and executed.".to_string()),
                        });
                    }
                    Some((ApprovalDecision::AllowSession, _)) => {
                        allow_session_tools.store(true, Ordering::SeqCst);
                        let _ = event_tx.send(DriverEvent::ToolCallUpdated {
                            item_id: tool_item_id,
                            status: ToolStatus::Completed,
                            output: Some("Approved for session and executed.".to_string()),
                        });
                    }
                    Some((ApprovalDecision::Deny, reason)) => {
                        approved = false;
                        denial_reason = reason;
                        let _ = event_tx.send(DriverEvent::ToolCallUpdated {
                            item_id: tool_item_id,
                            status: ToolStatus::Denied,
                            output: Some(
                                denial_reason
                                    .clone()
                                    .unwrap_or_else(|| "Denied by user.".to_string()),
                            ),
                        });
                    }
                    None => {
                        let _ = event_tx.send(DriverEvent::StatusChanged {
                            status: SessionStatus::Stopped,
                            message: Some("Stopped while awaiting approval".to_string()),
                        });
                        return;
                    }
                }

                let _ = event_tx.send(DriverEvent::StatusChanged {
                    status: SessionStatus::Running,
                    message: None,
                });
            }

            if stopped.load(Ordering::SeqCst) {
                return;
            }

            let mut file_note = String::new();
            if approved {
                if let Some((rel_path, content)) = write_directive {
                    let full_path = config.cwd.join(&rel_path);
                    if let Some(parent) = full_path.parent() {
                        let _ = tokio::fs::create_dir_all(parent).await;
                    }
                    if tokio::fs::write(&full_path, content).await.is_ok() {
                        file_note = format!(" Wrote `{rel_path}`.");
                    }
                }
            }

            let msg_id = format!("msg-{}", uuid::Uuid::new_v4());
            let _ = event_tx.send(DriverEvent::TranscriptUpsert {
                item: TranscriptItem {
                    id: msg_id.clone(),
                    session_id: config.session_id.clone(),
                    turn_id: turn_id.clone(),
                    role: TranscriptRole::Assistant,
                    kind: TranscriptKind::Message,
                    text: String::new(),
                    tool_name: None,
                    tool_args: None,
                    tool_status: None,
                    tool_output: None,
                    child_session_id: None,
                    streaming: true,
                    created_at: now_ms(),
                    usage: None,
                },
            });

            let response_text = if approved {
                format!(
                    "[{}] Completed: {}{}",
                    config.model_id.as_deref().unwrap_or(&config.agent_id),
                    input.text,
                    file_note
                )
            } else {
                format!(
                    "[{}] Action denied: {}",
                    config.agent_id,
                    denial_reason.unwrap_or_else(|| "User rejected approval".to_string())
                )
            };

            let mid = response_text.char_indices().nth(response_text.chars().count() / 2).map(|(i, _)| i).unwrap_or(response_text.len());
            let (part1, part2) = response_text.split_at(mid);
            for chunk in [part1, part2] {
                if !chunk.is_empty() {
                    let _ = event_tx.send(DriverEvent::TranscriptDelta {
                        item_id: msg_id.clone(),
                        turn_id: turn_id.clone(),
                        role: TranscriptRole::Assistant,
                        kind: TranscriptKind::Message,
                        delta: chunk.to_string(),
                    });
                    tokio::time::sleep(std::time::Duration::from_millis(10)).await;
                }
            }

            let usage = UsageStats {
                input_tokens: (input.text.len() as u64).max(1),
                output_tokens: (response_text.len() as u64).max(1),
                cache_read_tokens: 0,
                cost_usd: 0.0001,
            };

            let _ = event_tx.send(DriverEvent::TranscriptCompleted {
                item_id: msg_id,
                usage: Some(usage.clone()),
            });
            let _ = event_tx.send(DriverEvent::UsageUpdated {
                usage: usage.clone(),
            });
            let _ = event_tx.send(DriverEvent::TurnCompleted {
                turn_id,
                usage: Some(usage),
            });
            let _ = event_tx.send(DriverEvent::StatusChanged {
                status: SessionStatus::Idle,
                message: None,
            });
        });

        Ok(())
    }

    async fn resolve_approval(
        &self,
        approval_id: &str,
        decision: ApprovalDecision,
        reason: Option<String>,
    ) -> Result<(), ProtocolError> {
        let pending = self
            .approvals
            .lock()
            .await
            .remove(approval_id)
            .ok_or_else(|| ProtocolError::ApprovalNotFound(approval_id.to_string()))?;
        let _ = pending.tx.send((decision, reason));
        Ok(())
    }

    async fn stop(&self, force: bool) -> Result<(), ProtocolError> {
        if force {
            self.stopped.store(true, Ordering::SeqCst);
        }
        self.cancel_notify.notify_waiters();
        let _ = self.event_tx.send(DriverEvent::StatusChanged {
            status: if force {
                SessionStatus::Stopped
            } else {
                SessionStatus::Idle
            },
            message: Some("Stopped".to_string()),
        });
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn runtime_mode_rank_and_clamping() {
        assert_eq!(RuntimeMode::ApprovalRequired.rank(), 0);
        assert_eq!(RuntimeMode::AutoAcceptEdits.rank(), 1);
        assert_eq!(RuntimeMode::FullAccess.rank(), 2);

        assert_eq!(
            clamp_child_mode(RuntimeMode::ApprovalRequired, RuntimeMode::FullAccess),
            RuntimeMode::ApprovalRequired
        );
        assert_eq!(
            clamp_child_mode(RuntimeMode::AutoAcceptEdits, RuntimeMode::FullAccess),
            RuntimeMode::AutoAcceptEdits
        );
        assert_eq!(
            clamp_child_mode(RuntimeMode::FullAccess, RuntimeMode::AutoAcceptEdits),
            RuntimeMode::AutoAcceptEdits
        );

        let json = serde_json::to_string(&RuntimeMode::AutoAcceptEdits).unwrap();
        assert_eq!(json, "\"auto-accept-edits\"");
        let parsed: RuntimeMode = serde_json::from_str("\"approval-required\"").unwrap();
        assert_eq!(parsed, RuntimeMode::ApprovalRequired);
    }

    #[test]
    fn daemon_event_dot_tag_serialization() {
        let env = DaemonEnvelope {
            seq: 42,
            timestamp: 1700000000000,
            event: DaemonEvent::SessionDeleted {
                session_id: "sess-1".to_string(),
            },
        };
        let v = serde_json::to_value(&env).unwrap();
        assert_eq!(v["seq"], 42);
        assert_eq!(v["event"]["type"], "session.deleted");
        assert_eq!(v["event"]["sessionId"], "sess-1");
    }

    #[tokio::test]
    async fn fake_driver_streams_and_handles_approval() {
        let driver = FakeAgentDriver::new();
        let catalog = driver.probe().await.unwrap();
        assert!(catalog.available);

        let (tx, mut rx) = mpsc::unbounded_channel();
        let tmp = std::env::temp_dir().join(format!("baton-fake-test-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&tmp).await.unwrap();

        let session = driver
            .start_session(
                SessionLaunchConfig {
                    session_id: "s1".to_string(),
                    agent_id: "fake".to_string(),
                    model_id: Some("fake-fast".to_string()),
                    effort: None,
                    runtime_mode: RuntimeMode::ApprovalRequired,
                    cwd: tmp.clone(),
                    system_prompt: None,
                    resume_token: None,
                    mcp_server: None,
                    env: HashMap::new(),
                },
                tx,
            )
            .await
            .unwrap();

        session
            .send_prompt(PromptInput {
                turn_id: "t1".to_string(),
                text: "Please [write:note.txt:hello world]".to_string(),
                attachments: vec![],
                steer: false,
            })
            .await
            .unwrap();

        let mut completed = false;
        while let Some(ev) = rx.recv().await {
            match ev {
                DriverEvent::ApprovalRequested { approval } => {
                    session
                        .resolve_approval(&approval.id, ApprovalDecision::Allow, None)
                        .await
                        .unwrap();
                }
                DriverEvent::TurnCompleted { .. } => {
                    completed = true;
                    break;
                }
                _ => {}
            }
        }
        assert!(completed);
        let written = tokio::fs::read_to_string(tmp.join("note.txt")).await.unwrap();
        assert_eq!(written, "hello world");
        let _ = tokio::fs::remove_dir_all(&tmp).await;
    }
}
