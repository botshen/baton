use crate::env::{
    build_child_env, read_binary_version, resolve_binary, user_home_dir, AGY_AMBIENT_ENV_KEYS,
};
use crate::jsonl::read_next_lf_line;
use crate::mcp_bridge::resolve_mcp_stdio;
use crate::process::{spawn_supervised_process, ProcessGroupHandle};
use crate::stream_tracker::{
    classify_tool_risk, is_edit_or_readonly_tool, normalize_tool_name, TurnStreamTracker,
};
use base64::Engine as _;
use baton_protocol::{
    async_trait, now_ms, AgentCatalogEntry, AgentCategory, AgentDriver, AgentProtocol,
    ApprovalDecision, ApprovalRequest, DriverEvent, DriverEventTx, ModelInfo, PromptAttachment,
    PromptInput, ProtocolError, RunningAgentSession, RuntimeMode, SessionLaunchConfig,
    SessionStatus, ToolStatus, UsageStats,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{oneshot, Mutex, Notify};
use uuid::Uuid;

static AGY_MODELS_CACHE: OnceLock<Mutex<Option<(Instant, Vec<ModelInfo>)>>> = OnceLock::new();
const AGY_MODELS_TTL: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomAcpAgentConfig {
    pub id: String,
    pub name: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: HashMap<String, String>,
    pub default_model: Option<String>,
}

#[derive(Debug, Clone)]
pub struct AcpPreset {
    pub id: String,
    pub name: String,
    pub binary: String,
    pub fallback_binaries: Vec<String>,
    pub args: Vec<String>,
    pub env_var: Option<String>,
    pub config_dir: Option<PathBuf>,
    pub category: AgentCategory,
    pub supports_resume: bool,
    pub binary_override: Option<PathBuf>,
    pub custom_env: HashMap<String, String>,
}

#[derive(Debug, Clone)]
pub struct AcpAgentDriver {
    preset: AcpPreset,
}

impl AcpAgentDriver {
    /// Featured Antigravity (`agy acp`) driver.
    pub fn antigravity() -> Self {
        Self {
            preset: AcpPreset {
                id: "antigravity".to_string(),
                name: "Antigravity (AGY)".to_string(),
                binary: "agy".to_string(),
                fallback_binaries: vec!["agy_acp_server".to_string()],
                args: vec!["acp".to_string()],
                env_var: None,
                config_dir: Some(user_home_dir().join(".gemini").join("antigravity-cli")),
                category: AgentCategory::Featured,
                supports_resume: true,
                binary_override: None,
                custom_env: HashMap::new(),
            },
        }
    }

    /// Antigravity driver configured with `--process-per-session`.
    pub fn antigravity_process_per_session() -> Self {
        let mut d = Self::antigravity();
        d.preset.args.push("--process-per-session".to_string());
        d
    }

    pub fn devin() -> Self {
        Self {
            preset: AcpPreset {
                id: "devin".to_string(),
                name: "Devin".to_string(),
                binary: "devin".to_string(),
                fallback_binaries: Vec::new(),
                args: vec!["acp".to_string()],
                env_var: Some("DEVIN_API_KEY".to_string()),
                config_dir: Some(user_home_dir().join(".devin")),
                category: AgentCategory::Featured,
                supports_resume: true,
                binary_override: None,
                custom_env: HashMap::new(),
            },
        }
    }

    pub fn gemini() -> Self {
        Self {
            preset: AcpPreset {
                id: "gemini".to_string(),
                name: "Gemini CLI".to_string(),
                binary: "gemini".to_string(),
                fallback_binaries: Vec::new(),
                args: vec!["--experimental-acp".to_string()],
                env_var: Some("GEMINI_API_KEY".to_string()),
                config_dir: Some(user_home_dir().join(".gemini")),
                category: AgentCategory::Acp,
                supports_resume: false,
                binary_override: None,
                custom_env: HashMap::new(),
            },
        }
    }

    pub fn copilot() -> Self {
        Self {
            preset: AcpPreset {
                id: "copilot".to_string(),
                name: "GitHub Copilot".to_string(),
                binary: "copilot".to_string(),
                fallback_binaries: Vec::new(),
                args: vec!["--acp".to_string()],
                env_var: Some("COPILOT_GITHUB_TOKEN".to_string()),
                config_dir: Some(user_home_dir().join(".copilot")),
                category: AgentCategory::Acp,
                supports_resume: false,
                binary_override: None,
                custom_env: HashMap::new(),
            },
        }
    }

    pub fn goose() -> Self {
        Self {
            preset: AcpPreset {
                id: "goose".to_string(),
                name: "Goose".to_string(),
                binary: "goose".to_string(),
                fallback_binaries: Vec::new(),
                args: vec!["acp".to_string()],
                env_var: None,
                config_dir: Some(user_home_dir().join(".config").join("goose")),
                category: AgentCategory::Acp,
                supports_resume: false,
                binary_override: None,
                custom_env: HashMap::new(),
            },
        }
    }

    pub fn kimi() -> Self {
        Self {
            preset: AcpPreset {
                id: "kimi".to_string(),
                name: "Kimi CLI".to_string(),
                binary: "kimi".to_string(),
                fallback_binaries: Vec::new(),
                args: vec!["acp".to_string()],
                env_var: Some("MOONSHOT_API_KEY".to_string()),
                config_dir: Some(user_home_dir().join(".kimi")),
                category: AgentCategory::Acp,
                supports_resume: false,
                binary_override: None,
                custom_env: HashMap::new(),
            },
        }
    }

    pub fn qwen() -> Self {
        Self {
            preset: AcpPreset {
                id: "qwen".to_string(),
                name: "Qwen Code".to_string(),
                binary: "qwen".to_string(),
                fallback_binaries: Vec::new(),
                args: vec!["--acp".to_string()],
                env_var: Some("DASHSCOPE_API_KEY".to_string()),
                config_dir: Some(user_home_dir().join(".qwen")),
                category: AgentCategory::Acp,
                supports_resume: false,
                binary_override: None,
                custom_env: HashMap::new(),
            },
        }
    }

    pub fn custom(cfg: CustomAcpAgentConfig) -> Self {
        Self {
            preset: AcpPreset {
                id: cfg.id,
                name: cfg.name,
                binary: cfg.command,
                fallback_binaries: Vec::new(),
                args: cfg.args,
                env_var: None,
                config_dir: None,
                category: AgentCategory::Custom,
                supports_resume: false,
                binary_override: None,
                custom_env: cfg.env,
            },
        }
    }

    pub fn with_binary(mut self, binary_path: impl Into<PathBuf>, args: Vec<String>) -> Self {
        self.preset.binary_override = Some(binary_path.into());
        self.preset.args = args;
        self
    }

    fn resolve_binary_path(&self) -> Option<PathBuf> {
        if let Some(ref custom) = self.preset.binary_override {
            return custom.exists().then(|| custom.clone());
        }
        if let Some(found) = resolve_binary(&self.preset.binary) {
            return Some(found);
        }
        for alt in &self.preset.fallback_binaries {
            if let Some(found) = resolve_binary(alt) {
                return Some(found);
            }
        }
        None
    }

    fn check_auth_status(&self) -> String {
        if self.preset.id == "antigravity" {
            let cli_home = std::env::var("ANTIGRAVITY_CLI_HOME")
                .ok()
                .filter(|s| !s.trim().is_empty())
                .map(PathBuf::from)
                .unwrap_or_else(|| user_home_dir().join(".gemini").join("antigravity-cli"));
            let markers = [
                "oauth_creds.json",
                "google_accounts.json",
                "credentials.json",
                "auth.json",
                "token.json",
                "state.json",
                "brain",
            ];
            if markers.iter().any(|m| cli_home.join(m).exists())
                || user_home_dir()
                    .join(".gemini")
                    .join("oauth_creds.json")
                    .exists()
            {
                return "Signed in".to_string();
            }
            return "ACP ready".to_string();
        }
        if let Some(ref var) = self.preset.env_var {
            if std::env::var(var).ok().filter(|v| !v.is_empty()).is_some() {
                return format!("{var} in env");
            }
        }
        if let Some(ref dir) = self.preset.config_dir {
            if dir.exists() {
                return "Signed in".to_string();
            }
        }
        "ACP ready".to_string()
    }
}

async fn run_agy_models_cli(bin: &Path) -> Vec<ModelInfo> {
    let env = build_child_env(&HashMap::new(), AGY_AMBIENT_ENV_KEYS);
    let mut cmd = Command::new(bin);
    cmd.arg("models")
        .envs(&env)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);

    let mut models = Vec::new();
    if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(12), cmd.output()).await {
        let stdout = String::from_utf8_lossy(&out.stdout);
        for line in stdout.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with("Fetching ") {
                continue;
            }
            if let Some((id_raw, name_raw)) = trimmed.split_once('\t') {
                let id = id_raw.trim();
                let name = name_raw.trim();
                if !id.is_empty() {
                    models.push(ModelInfo {
                        id: id.to_string(),
                        name: if name.is_empty() {
                            id.to_string()
                        } else {
                            name.to_string()
                        },
                        provider: "antigravity".to_string(),
                        supports_reasoning: true,
                        supports_images: true,
                    });
                }
            }
        }
    }
    models
}

/// Discovers real Antigravity models via `agy models` with an async `tokio::sync::Mutex`
/// singleflight guard, bounded 12s timeout, and 5-minute TTL cache so concurrent cold-start
/// `probe()` calls share a single `agy models` invocation without racing.
async fn discover_agy_models(bin: &Path, use_cache: bool) -> Vec<ModelInfo> {
    if !use_cache {
        return run_agy_models_cli(bin).await;
    }

    let cache = AGY_MODELS_CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock().await;
    if let Some((at, ref models)) = *guard {
        if at.elapsed() < AGY_MODELS_TTL && !models.is_empty() {
            return models.clone();
        }
    }

    let models = run_agy_models_cli(bin).await;
    if !models.is_empty() {
        *guard = Some((Instant::now(), models.clone()));
    }
    models
}

#[async_trait]
impl AgentDriver for AcpAgentDriver {
    fn id(&self) -> &str {
        &self.preset.id
    }

    async fn probe(&self) -> Result<AgentCatalogEntry, ProtocolError> {
        let Some(bin) = self.resolve_binary_path() else {
            return Ok(AgentCatalogEntry {
                id: self.preset.id.clone(),
                name: self.preset.name.clone(),
                protocol: AgentProtocol::Acp,
                binary: self.preset.binary.clone(),
                binary_path: None,
                available: false,
                status_text: format!("Not installed (`{}` not found on PATH)", self.preset.binary),
                version: None,
                models: vec![ModelInfo {
                    id: "default".to_string(),
                    name: format!("{} Default", self.preset.name),
                    provider: self.preset.id.clone(),
                    supports_reasoning: true,
                    supports_images: true,
                }],
                supported_modes: RuntimeMode::all(),
                supports_resume: self.preset.supports_resume,
                supports_worktree: true,
                category: self.preset.category,
            });
        };

        let bin_name = bin
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let is_agy_server = bin_name == "agy_acp_server";
        let use_cache = self.preset.binary_override.is_none();

        let (version, mut models) = if self.preset.id == "antigravity" && !is_agy_server {
            tokio::join!(
                read_binary_version(&bin, &["--version"]),
                discover_agy_models(&bin, use_cache)
            )
        } else {
            let v = if is_agy_server {
                None
            } else {
                read_binary_version(&bin, &["--version"]).await
            };
            (v, Vec::new())
        };

        if models.is_empty() {
            models.push(ModelInfo {
                id: "default".to_string(),
                name: format!("{} Default", self.preset.name),
                provider: self.preset.id.clone(),
                supports_reasoning: true,
                supports_images: true,
            });
        }

        let auth = self.check_auth_status();
        let status_text = match &version {
            Some(v) => format!("{auth} · {v}"),
            None => auth,
        };

        Ok(AgentCatalogEntry {
            id: self.preset.id.clone(),
            name: self.preset.name.clone(),
            protocol: AgentProtocol::Acp,
            binary: self.preset.binary.clone(),
            binary_path: Some(bin.to_string_lossy().to_string()),
            available: true,
            status_text,
            version,
            models,
            supported_modes: RuntimeMode::all(),
            supports_resume: self.preset.supports_resume,
            supports_worktree: true,
            category: self.preset.category,
        })
    }

    async fn start_session(
        &self,
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
    ) -> Result<Box<dyn RunningAgentSession>, ProtocolError> {
        let bin = self.resolve_binary_path().ok_or_else(|| {
            ProtocolError::Unavailable(format!("`{}` executable not found", self.preset.binary))
        })?;

        let mut merged_env = self.preset.custom_env.clone();
        for (k, v) in &config.env {
            merged_env.insert(k.clone(), v.clone());
        }
        let strip: &[&str] = if self.preset.id == "antigravity" {
            AGY_AMBIENT_ENV_KEYS
        } else {
            &[]
        };
        let env = build_child_env(&merged_env, strip);

        let bin_name = bin
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or_default();
        let mut args = if self.preset.id == "antigravity" && bin_name == "agy_acp_server" {
            Vec::new()
        } else {
            self.preset.args.clone()
        };

        if self.preset.id == "antigravity" && config.runtime_mode == RuntimeMode::FullAccess {
            if !args.iter().any(|a| a == "--dangerously-skip-permissions") {
                args.push("--dangerously-skip-permissions".to_string());
            }
        }

        tokio::fs::create_dir_all(&config.cwd).await.ok();
        let spawned = spawn_supervised_process(&bin, &args, &config.cwd, &env)?;
        let session =
            AcpRunningSession::attach(self.preset.id.clone(), config, event_tx, spawned).await?;
        Ok(Box::new(session))
    }
}

#[derive(Debug, Clone, Default)]
struct CachedAcpToolInfo {
    title: Option<String>,
    kind: Option<String>,
    raw_input: Option<Value>,
}

struct PendingAcpPermission {
    rpc_id: Value,
    raw_tool_call_id: Option<String>,
    allow_once_id: String,
    allow_always_id: String,
    reject_once_id: Option<String>,
}

#[derive(Debug, Clone, Default)]
struct AcpCapabilities {
    supports_images: bool,
    spec_model_ids: Vec<String>,
    model_config_id: Option<String>,
    model_config_values: Vec<String>,
    effort_config_id: Option<String>,
    effort_config_values: Vec<String>,
    mode_config_id: Option<String>,
    available_modes: Vec<String>,
}

struct AcpSharedState {
    pending_rpc: HashMap<u64, oneshot::Sender<Result<Value, (i64, String)>>>,
    approvals: HashMap<String, PendingAcpPermission>,
    recent_tools: HashMap<String, CachedAcpToolInfo>,
    active_tracker: Option<TurnStreamTracker>,
    acp_session_id: Option<String>,
    caps: AcpCapabilities,
    prompt_applied_system_prompt: bool,
}

struct AcpRunningSession {
    preset_id: String,
    config: SessionLaunchConfig,
    event_tx: DriverEventTx,
    stdin: Arc<Mutex<tokio::process::ChildStdin>>,
    state: Arc<Mutex<AcpSharedState>>,
    prompt_gate: Arc<Mutex<()>>,
    cancel_notify: Arc<Notify>,
    group: ProcessGroupHandle,
    next_rpc_id: AtomicU64,
    allow_session_all: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
}

impl AcpRunningSession {
    async fn attach(
        preset_id: String,
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
        mut spawned: crate::process::SpawnedAgentProcess,
    ) -> Result<Self, ProtocolError> {
        let stdin = Arc::new(Mutex::new(spawned.stdin));
        let state = Arc::new(Mutex::new(AcpSharedState {
            pending_rpc: HashMap::new(),
            approvals: HashMap::new(),
            recent_tools: HashMap::new(),
            active_tracker: None,
            acp_session_id: None,
            caps: AcpCapabilities::default(),
            prompt_applied_system_prompt: false,
        }));
        let allow_session_all = Arc::new(AtomicBool::new(
            config.runtime_mode == RuntimeMode::FullAccess,
        ));
        let stopped = Arc::new(AtomicBool::new(false));
        let cancel_notify = Arc::new(Notify::new());
        let stderr_buf = Arc::new(Mutex::new(String::new()));

        let stderr_clone = stderr_buf.clone();
        let mut stderr = spawned.stderr;
        tokio::spawn(async move {
            let mut reader = BufReader::new(&mut stderr);
            let mut scratch = Vec::with_capacity(1024);
            while let Ok(Some(line)) = read_next_lf_line(&mut reader, &mut scratch).await {
                let mut g = stderr_clone.lock().await;
                if g.len() > 6000 {
                    let cut = g.len() - 4000;
                    let safe = g
                        .char_indices()
                        .find(|(idx, _)| *idx >= cut)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    g.drain(..safe);
                }
                g.push_str(&line);
                g.push('\n');
            }
        });

        let state_reader = state.clone();
        let stdin_reader = stdin.clone();
        let event_tx_reader = event_tx.clone();
        let session_id_reader = config.session_id.clone();
        let runtime_mode = config.runtime_mode;
        let allow_session_reader = allow_session_all.clone();
        let mut stdout = spawned.stdout;
        tokio::spawn(async move {
            let mut reader = BufReader::new(&mut stdout);
            let mut scratch = Vec::with_capacity(8192);
            while let Ok(Some(line)) = read_next_lf_line(&mut reader, &mut scratch).await {
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                handle_acp_frame(
                    msg,
                    &session_id_reader,
                    runtime_mode,
                    &allow_session_reader,
                    &state_reader,
                    &stdin_reader,
                    &event_tx_reader,
                )
                .await;
            }
        });

        let state_exit = state.clone();
        let event_tx_exit = event_tx.clone();
        let group_exit = spawned.group.clone();
        let stopped_exit = stopped.clone();
        let stderr_exit = stderr_buf.clone();
        tokio::spawn(async move {
            let status = spawned.child.wait().await;
            group_exit.mark_reaped();
            let code = status.ok().and_then(|s| s.code());
            let stderr_tail = stderr_exit.lock().await.trim().to_string();

            let mut st = state_exit.lock().await;
            for (_, tx) in st.pending_rpc.drain() {
                let detail = if stderr_tail.is_empty() {
                    format!("ACP agent exited (code {code:?})")
                } else {
                    format!("ACP agent exited (code {code:?}): {stderr_tail}")
                };
                let _ = tx.send(Err((-32099, detail)));
            }
            if let Some(tracker) = st.active_tracker.take() {
                if stopped_exit.load(Ordering::SeqCst) {
                    tracker.abort_turn(Some("Session stopped".to_string()));
                } else {
                    let detail = if stderr_tail.is_empty() {
                        format!("ACP agent exited unexpectedly (code {code:?})")
                    } else {
                        format!("ACP agent exited (code {code:?}): {stderr_tail}")
                    };
                    tracker.fail_turn(detail, true);
                }
            }
            let _ = event_tx_exit.send(DriverEvent::Exited { exit_code: code });
        });

        let session = Self {
            preset_id,
            config,
            event_tx: event_tx.clone(),
            stdin,
            state,
            prompt_gate: Arc::new(Mutex::new(())),
            cancel_notify,
            group: spawned.group,
            next_rpc_id: AtomicU64::new(1),
            allow_session_all,
            stopped,
        };

        session.negotiate_acp().await?;
        let _ = event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Idle,
            message: None,
        });
        Ok(session)
    }

    async fn rpc_request(
        &self,
        method: &str,
        params: Value,
        timeout_ms: Option<u64>,
    ) -> Result<Value, ProtocolError> {
        let id = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);
        let (tx, rx) = oneshot::channel();
        {
            let mut st = self.state.lock().await;
            st.pending_rpc.insert(id, tx);
        }

        let frame = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        if let Err(e) = write_json_line(&self.stdin, &frame).await {
            self.state.lock().await.pending_rpc.remove(&id);
            return Err(e);
        }

        let received = if let Some(ms) = timeout_ms {
            match tokio::time::timeout(Duration::from_millis(ms), rx).await {
                Ok(res) => res,
                Err(_) => {
                    self.state.lock().await.pending_rpc.remove(&id);
                    return Err(ProtocolError::Process(format!(
                        "ACP `{method}` timed out after {ms}ms"
                    )));
                }
            }
        } else {
            rx.await
        };

        match received {
            Ok(Ok(val)) => Ok(val),
            Ok(Err((code, msg))) => Err(ProtocolError::Process(format!(
                "ACP `{method}` error ({code}): {msg}"
            ))),
            Err(_) => Err(ProtocolError::Process(format!(
                "ACP agent exited while awaiting `{method}`"
            ))),
        }
    }

    async fn rpc_notify(&self, method: &str, params: Value) -> Result<(), ProtocolError> {
        let frame = json!({
            "jsonrpc": "2.0",
            "method": method,
            "params": params,
        });
        write_json_line(&self.stdin, &frame).await
    }

    async fn negotiate_acp(&self) -> Result<(), ProtocolError> {
        let client_info = json!({ "name": "baton", "version": "0.1.0" });
        let init_res = self
            .rpc_request(
                "initialize",
                json!({
                    "protocolVersion": 1,
                    "info": client_info,
                    "clientInfo": client_info,
                    "capabilities": {},
                    "clientCapabilities": {
                        "fs": { "readTextFile": false, "writeTextFile": false },
                        "terminal": false,
                    }
                }),
                Some(20_000),
            )
            .await?;

        let supports_load = init_res
            .pointer("/agentCapabilities/loadSession")
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let supports_resume = init_res
            .pointer("/agentCapabilities/sessionCapabilities/resume")
            .is_some();
        let supports_images = init_res
            .pointer("/agentCapabilities/promptCapabilities/image")
            .and_then(Value::as_bool)
            .or_else(|| {
                init_res
                    .pointer("/capabilities/session/prompt/image")
                    .and_then(Value::as_bool)
            })
            .unwrap_or(true);

        let mcp_servers = self
            .config
            .mcp_server
            .as_ref()
            .and_then(resolve_mcp_stdio)
            .map(|m| {
                vec![json!({
                    "name": m.name,
                    "command": m.command,
                    "args": m.args,
                    "env": m.env.into_iter().map(|(name, value)| json!({ "name": name, "value": value })).collect::<Vec<_>>(),
                })]
            })
            .unwrap_or_default();

        let cwd_str = self.config.cwd.to_string_lossy().to_string();
        let mut sess_res: Option<Value> = None;

        if let Some(ref resume_id) = self
            .config
            .resume_token
            .as_ref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
        {
            if supports_resume {
                sess_res = self
                    .rpc_request(
                        "session/resume",
                        json!({
                            "sessionId": resume_id,
                            "cwd": cwd_str,
                            "mcpServers": mcp_servers,
                        }),
                        Some(20_000),
                    )
                    .await
                    .ok();
            } else if supports_load {
                sess_res = self
                    .rpc_request(
                        "session/load",
                        json!({
                            "sessionId": resume_id,
                            "cwd": cwd_str,
                            "mcpServers": mcp_servers,
                        }),
                        Some(20_000),
                    )
                    .await
                    .ok();
            }
        }

        let sess = match sess_res {
            Some(s) => s,
            None => {
                let mut new_params = json!({
                    "cwd": cwd_str,
                    "mcpServers": mcp_servers,
                });
                if self.preset_id == "antigravity" {
                    if let Some(ref sp) = self.config.system_prompt {
                        let trimmed = sp.trim();
                        if !trimmed.is_empty() {
                            new_params["_meta"] = json!({
                                "antigravity": {
                                    "systemPrompt": { "append": trimmed }
                                }
                            });
                            self.state.lock().await.prompt_applied_system_prompt = true;
                        }
                    }
                }
                self.rpc_request("session/new", new_params, Some(25_000))
                    .await?
            }
        };

        let acp_sid = sess
            .get("sessionId")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.config.session_id)
            .to_string();

        let _ = self.event_tx.send(DriverEvent::ResumeToken {
            token: acp_sid.clone(),
        });

        let caps = parse_acp_session_capabilities(&sess, supports_images);
        {
            let mut st = self.state.lock().await;
            st.acp_session_id = Some(acp_sid.clone());
            st.caps = caps.clone();
        }

        self.apply_mode_model_effort(&acp_sid, &caps).await;
        Ok(())
    }

    async fn apply_mode_model_effort(&self, acp_sid: &str, caps: &AcpCapabilities) {
        // 1. RuntimeMode -> ACP mode
        let preferred_modes: &[&str] = match self.config.runtime_mode {
            RuntimeMode::FullAccess => &["bypass", "full-access", "yolo", "bypassPermissions", "auto"],
            RuntimeMode::AutoAcceptEdits => &["accept-edits", "acceptEdits", "auto-accept-edits", "smart"],
            RuntimeMode::ApprovalRequired => &["approval-required", "default", "prompt", "manual"],
        };
        if let Some(mode_id) = preferred_modes
            .iter()
            .find(|wanted| caps.available_modes.iter().any(|m| m == **wanted))
        {
            if caps.mode_config_id.is_some() && self.preset_id != "antigravity" {
                let cid = caps.mode_config_id.clone().unwrap();
                let _ = self
                    .rpc_request(
                        "session/set_config_option",
                        json!({ "sessionId": acp_sid, "configId": cid, "value": mode_id }),
                        Some(8_000),
                    )
                    .await;
            } else {
                let _ = self
                    .rpc_request(
                        "session/set_mode",
                        json!({ "sessionId": acp_sid, "modeId": mode_id }),
                        Some(8_000),
                    )
                    .await;
            }
        }

        // 2. Model & Effort
        let mut derived_effort: Option<String> = self
            .config
            .effort
            .as_ref()
            .map(|e| e.trim().to_lowercase())
            .filter(|e| !e.is_empty() && e != "off");

        if let Some(wanted_model) = self
            .config
            .model_id
            .as_deref()
            .map(str::trim)
            .filter(|m| !m.is_empty() && *m != "default")
        {
            if caps.spec_model_ids.iter().any(|m| m == wanted_model) {
                let _ = self
                    .rpc_request(
                        "session/set_model",
                        json!({ "sessionId": acp_sid, "modelId": wanted_model }),
                        Some(8_000),
                    )
                    .await;
            } else if let Some(ref model_cfg_id) = caps.model_config_id {
                let (family, suffix_effort) = split_model_effort_suffix(wanted_model);
                let target_val = if caps.model_config_values.iter().any(|v| v == wanted_model) {
                    Some(wanted_model.to_string())
                } else if caps.model_config_values.iter().any(|v| v == family) {
                    if derived_effort.is_none() {
                        derived_effort = suffix_effort.map(ToString::to_string);
                    }
                    Some(family.to_string())
                } else {
                    None
                };

                if let Some(val) = target_val {
                    let _ = self
                        .rpc_request(
                            "session/set_config_option",
                            json!({ "sessionId": acp_sid, "configId": model_cfg_id, "value": val }),
                            Some(8_000),
                        )
                        .await;
                } else {
                    let _ = self
                        .rpc_request(
                            "session/set_model",
                            json!({ "sessionId": acp_sid, "modelId": wanted_model }),
                            Some(8_000),
                        )
                        .await;
                }
            } else {
                let _ = self
                    .rpc_request(
                        "session/set_model",
                        json!({ "sessionId": acp_sid, "modelId": wanted_model }),
                        Some(8_000),
                    )
                    .await;
            }
        }

        if let (Some(ref effort_cfg_id), Some(ref eff)) = (&caps.effort_config_id, &derived_effort) {
            let chosen = if caps.effort_config_values.iter().any(|v| v == eff) {
                Some(eff.clone())
            } else if eff == "max" && caps.effort_config_values.iter().any(|v| v == "xhigh") {
                Some("xhigh".to_string())
            } else if eff == "max" && caps.effort_config_values.iter().any(|v| v == "high") {
                Some("high".to_string())
            } else {
                None
            };
            if let Some(val) = chosen {
                let _ = self
                    .rpc_request(
                        "session/set_config_option",
                        json!({ "sessionId": acp_sid, "configId": effort_cfg_id, "value": val }),
                        Some(8_000),
                    )
                    .await;
            }
        }
    }
}

fn split_model_effort_suffix(model_id: &str) -> (&str, Option<&str>) {
    for suffix in ["minimal", "low", "medium", "high", "xhigh", "max"] {
        if let Some(prefix) = model_id.strip_suffix(&format!("-{suffix}")) {
            if !prefix.is_empty() {
                return (prefix, Some(suffix));
            }
        }
    }
    (model_id, None)
}

fn parse_acp_session_capabilities(
    sess: &Value,
    supports_images: bool,
) -> AcpCapabilities {
    let mut caps = AcpCapabilities {
        supports_images,
        ..Default::default()
    };

    if let Some(arr) = sess
        .pointer("/models/availableModels")
        .and_then(Value::as_array)
        .or_else(|| sess.get("models").and_then(Value::as_array))
    {
        for m in arr {
            if let Some(id) = m
                .get("modelId")
                .or_else(|| m.get("id"))
                .and_then(Value::as_str)
            {
                caps.spec_model_ids.push(id.to_string());
            }
        }
    }

    if let Some(arr) = sess
        .pointer("/modes/availableModes")
        .and_then(Value::as_array)
    {
        for m in arr {
            if let Some(id) = m.get("id").and_then(Value::as_str) {
                caps.available_modes.push(id.to_string());
            }
        }
    }

    if let Some(opts) = sess.get("configOptions").and_then(Value::as_array) {
        for opt in opts {
            let id = opt.get("id").and_then(Value::as_str).unwrap_or("");
            let cat = opt.get("category").and_then(Value::as_str).unwrap_or("");
            let values = collect_acp_option_values(opt);
            if cat == "model" || id == "model" {
                caps.model_config_id = Some(id.to_string());
                caps.model_config_values = values;
            } else if cat == "thought_level" || id == "reasoning_effort" || id == "thought_level" {
                caps.effort_config_id = Some(id.to_string());
                caps.effort_config_values = values;
            } else if cat == "mode" || id == "mode" {
                caps.mode_config_id = Some(id.to_string());
                if caps.available_modes.is_empty() {
                    caps.available_modes = values;
                }
            }
        }
    }

    caps
}

fn collect_acp_option_values(opt: &Value) -> Vec<String> {
    let mut out = Vec::new();
    let Some(entries) = opt.get("options").and_then(Value::as_array) else {
        return out;
    };
    for entry in entries {
        if let Some(grouped) = entry.get("options").and_then(Value::as_array) {
            for inner in grouped {
                if let Some(v) = inner.get("value").and_then(Value::as_str) {
                    out.push(v.to_string());
                }
            }
        } else if let Some(v) = entry.get("value").and_then(Value::as_str) {
            out.push(v.to_string());
        }
    }
    out
}

async fn write_json_line(
    stdin: &Arc<Mutex<tokio::process::ChildStdin>>,
    payload: &Value,
) -> Result<(), ProtocolError> {
    let raw = format!("{payload}\n");
    let mut guard = stdin.lock().await;
    guard
        .write_all(raw.as_bytes())
        .await
        .map_err(|e| ProtocolError::Process(format!("failed writing to ACP stdin: {e}")))?;
    guard
        .flush()
        .await
        .map_err(|e| ProtocolError::Process(format!("failed flushing ACP stdin: {e}")))?;
    Ok(())
}

fn parse_acp_prompt_usage(u: Option<&Value>) -> Option<UsageStats> {
    let obj = u?.as_object()?;
    let input_raw = obj.get("inputTokens").and_then(Value::as_u64).unwrap_or(0);
    let output_raw = obj.get("outputTokens").and_then(Value::as_u64).unwrap_or(0);
    let cache_read = obj
        .get("cachedReadTokens")
        .or_else(|| obj.get("cacheReadTokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let thought = obj
        .get("thoughtTokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let total = obj.get("totalTokens").and_then(Value::as_u64).unwrap_or(0);

    let cache_inside_input = if total > 0 {
        total < input_raw + output_raw + cache_read
    } else {
        cache_read <= input_raw
    };
    let input_tokens = if cache_inside_input {
        input_raw.saturating_sub(cache_read)
    } else {
        input_raw
    };
    let output_tokens = if thought > 0 && total == input_raw + output_raw + thought {
        output_raw + thought
    } else {
        output_raw
    };

    if input_tokens == 0 && output_tokens == 0 && cache_read == 0 {
        None
    } else {
        Some(UsageStats {
            input_tokens,
            output_tokens,
            cache_read_tokens: cache_read,
            cost_usd: 0.0,
        })
    }
}

fn extract_acp_tool_output(u: &Value) -> Option<String> {
    let mut parts: Vec<String> = Vec::new();
    let push_item = |item: &Value, parts: &mut Vec<String>| {
        if let Some(s) = item.as_str() {
            if !s.is_empty() {
                parts.push(s.to_string());
            }
            return;
        }
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
        if kind == "text" {
            if let Some(t) = item.get("text").and_then(Value::as_str) {
                if !t.is_empty() {
                    parts.push(t.to_string());
                }
            }
        } else if kind == "content" {
            if let Some(t) = item.pointer("/content/text").and_then(Value::as_str) {
                if !t.is_empty() {
                    parts.push(t.to_string());
                }
            }
        } else if kind == "diff" {
            let path = item.get("path").and_then(Value::as_str).unwrap_or("file");
            parts.push(format!("Updated {path}"));
        }
    };

    if let Some(content) = u.get("content") {
        if let Some(arr) = content.as_array() {
            for item in arr {
                push_item(item, &mut parts);
            }
        } else {
            push_item(content, &mut parts);
        }
    }
    if parts.is_empty() {
        if let Some(raw_out) = u.get("rawOutput") {
            if let Some(s) = raw_out.as_str() {
                if !s.is_empty() {
                    return Some(s.to_string());
                }
            } else if !raw_out.is_null() {
                return Some(raw_out.to_string());
            }
        }
        None
    } else {
        Some(parts.join("\n"))
    }
}

fn extract_acp_chunk_text(content: Option<&Value>) -> String {
    let Some(c) = content else {
        return String::new();
    };
    if let Some(s) = c.as_str() {
        return s.to_string();
    }
    if let Some(arr) = c.as_array() {
        let mut out = String::new();
        for item in arr {
            if let Some(s) = item.as_str() {
                out.push_str(s);
            } else if let Some(t) = item.get("text").and_then(Value::as_str) {
                out.push_str(t);
            }
        }
        return out;
    }
    c.get("text")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string()
}

fn is_transient_acp_retry_banner(text: &str) -> bool {
    let trimmed = text.trim();
    trimmed.starts_with('⚠') && trimmed.contains("API error (attempt")
}

async fn handle_acp_frame(
    msg: Value,
    session_id: &str,
    runtime_mode: RuntimeMode,
    allow_session_all: &Arc<AtomicBool>,
    state: &Arc<Mutex<AcpSharedState>>,
    stdin: &Arc<Mutex<tokio::process::ChildStdin>>,
    event_tx: &DriverEventTx,
) {
    // 1. Response to an outbound request from us
    if let Some(id_num) = msg.get("id").and_then(Value::as_u64) {
        if msg.get("result").is_some() || msg.get("error").is_some() {
            let waiter = state.lock().await.pending_rpc.remove(&id_num);
            if let Some(tx) = waiter {
                if let Some(err) = msg.get("error") {
                    let code = err.get("code").and_then(Value::as_i64).unwrap_or(-32000);
                    let message = err
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("ACP error")
                        .to_string();
                    let _ = tx.send(Err((code, message)));
                } else {
                    let res = msg.get("result").cloned().unwrap_or(Value::Null);
                    let _ = tx.send(Ok(res));
                }
            }
            return;
        }
    }

    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    match method {
        "session/update" => {
            let is_replay = msg
                .pointer("/params/_meta/isReplay")
                .and_then(Value::as_bool)
                .or_else(|| {
                    msg.pointer("/params/update/_meta/isReplay")
                        .and_then(Value::as_bool)
                })
                .unwrap_or(false);
            if is_replay {
                return;
            }
            let Some(u) = msg.pointer("/params/update") else {
                return;
            };
            let kind = u
                .get("sessionUpdate")
                .or_else(|| u.get("type"))
                .and_then(Value::as_str)
                .unwrap_or("");

            let mut st = state.lock().await;
            match kind {
                "agent_thought_chunk" => {
                    let delta = extract_acp_chunk_text(u.get("content"));
                    if let Some(ref mut tracker) = st.active_tracker {
                        tracker.push_thinking_delta(&delta);
                    }
                }
                "agent_message_chunk" => {
                    let delta = extract_acp_chunk_text(u.get("content"));
                    if !delta.is_empty() && !is_transient_acp_retry_banner(&delta) {
                        if let Some(ref mut tracker) = st.active_tracker {
                            tracker.push_text_delta(&delta);
                        }
                    }
                }
                "tool_call" => {
                    let call_id = u
                        .get("toolCallId")
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_string();
                    let title = u
                        .get("name")
                        .or_else(|| u.get("title"))
                        .or_else(|| u.get("kind"))
                        .and_then(Value::as_str)
                        .unwrap_or("tool")
                        .to_string();
                    let raw_kind = u.get("kind").and_then(Value::as_str).map(ToString::to_string);
                    let raw_input = u.get("rawInput").cloned();
                    st.recent_tools.insert(
                        call_id.clone(),
                        CachedAcpToolInfo {
                            title: Some(title.clone()),
                            kind: raw_kind,
                            raw_input: raw_input.clone(),
                        },
                    );
                    if let Some(ref mut tracker) = st.active_tracker {
                        tracker.start_tool_call(&call_id, &title, raw_input);
                        let status_str = u.get("status").and_then(Value::as_str).unwrap_or("");
                        if status_str == "completed" || status_str == "failed" {
                            let st_enum = if status_str == "failed" {
                                ToolStatus::Error
                            } else {
                                ToolStatus::Completed
                            };
                            tracker.update_tool_call(
                                &call_id,
                                &title,
                                st_enum,
                                extract_acp_tool_output(u),
                            );
                        }
                    }
                }
                "tool_call_update" => {
                    let Some(call_id) = u.get("toolCallId").and_then(Value::as_str) else {
                        return;
                    };
                    let cached = st.recent_tools.get(call_id).cloned().unwrap_or_default();
                    let merged_title = u
                        .get("name")
                        .or_else(|| u.get("title"))
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                        .or(cached.title)
                        .unwrap_or_else(|| "tool".to_string());
                    let merged_kind = u
                        .get("kind")
                        .and_then(Value::as_str)
                        .map(ToString::to_string)
                        .or(cached.kind);
                    let merged_input = u.get("rawInput").cloned().or(cached.raw_input);
                    st.recent_tools.insert(
                        call_id.to_string(),
                        CachedAcpToolInfo {
                            title: Some(merged_title.clone()),
                            kind: merged_kind,
                            raw_input: merged_input,
                        },
                    );

                    let status_str = u.get("status").and_then(Value::as_str).unwrap_or("");
                    if status_str == "completed" || status_str == "failed" {
                        let st_enum = if status_str == "failed" {
                            ToolStatus::Error
                        } else {
                            ToolStatus::Completed
                        };
                        if let Some(ref mut tracker) = st.active_tracker {
                            tracker.update_tool_call(
                                call_id,
                                &merged_title,
                                st_enum,
                                extract_acp_tool_output(u),
                            );
                        }
                    }
                }
                _ => {}
            }
        }
        "session/request_permission" => {
            let Some(rpc_id) = msg.get("id").cloned() else {
                return;
            };
            let tc = msg.pointer("/params/toolCall").cloned().unwrap_or(Value::Null);
            let raw_call_id = tc
                .get("toolCallId")
                .and_then(Value::as_str)
                .map(ToString::to_string);

            let cached = {
                let st = state.lock().await;
                raw_call_id
                    .as_deref()
                    .and_then(|id| st.recent_tools.get(id).cloned())
                    .unwrap_or_default()
            };

            let title = tc
                .get("title")
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .or(cached.title)
                .unwrap_or_else(|| "Allow tool execution?".to_string());
            let raw_kind = tc
                .get("kind")
                .and_then(Value::as_str)
                .map(ToString::to_string)
                .or(cached.kind);
            let raw_input = tc.get("rawInput").cloned().or(cached.raw_input);

            let opts = msg
                .pointer("/params/options")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let pick_option = |prefix: &str| -> Option<String> {
                opts.iter()
                    .find(|o| {
                        o.get("kind")
                            .and_then(Value::as_str)
                            .map(|k| k == prefix || k.starts_with(prefix))
                            .unwrap_or(false)
                    })
                    .and_then(|o| o.get("optionId").and_then(Value::as_str))
                    .map(ToString::to_string)
            };
            let fallback_first = opts
                .first()
                .and_then(|o| o.get("optionId").and_then(Value::as_str))
                .unwrap_or("allow")
                .to_string();

            let allow_once_id = pick_option("allow_once")
                .or_else(|| pick_option("allow"))
                .unwrap_or_else(|| fallback_first.clone());
            let allow_always_id = pick_option("allow_always")
                .or_else(|| pick_option("allow_session"))
                .unwrap_or_else(|| allow_once_id.clone());
            let reject_once_id = pick_option("reject_once").or_else(|| pick_option("reject"));

            let tool_name = normalize_tool_name(&title);
            let auto_approve = runtime_mode == RuntimeMode::FullAccess
                || allow_session_all.load(Ordering::SeqCst)
                || (runtime_mode == RuntimeMode::AutoAcceptEdits
                    && is_edit_or_readonly_tool(&tool_name, raw_kind.as_deref()));

            if auto_approve {
                let reply = json!({
                    "jsonrpc": "2.0",
                    "id": rpc_id,
                    "result": {
                        "outcome": {
                            "outcome": "selected",
                            "optionId": allow_once_id,
                        }
                    }
                });
                let _ = write_json_line(stdin, &reply).await;
                return;
            }

            let preview = raw_input
                .as_ref()
                .map(|v| serde_json::to_string_pretty(v).unwrap_or_else(|_| v.to_string()))
                .unwrap_or_default()
                .chars()
                .take(1500)
                .collect::<String>();
            let risk = classify_tool_risk(&tool_name, &preview);
            let approval_id = format!("appr-{}", Uuid::new_v4());

            {
                let mut st = state.lock().await;
                if let (Some(ref cid), Some(ref mut tracker)) = (&raw_call_id, &mut st.active_tracker) {
                    tracker.update_tool_call(cid, &tool_name, ToolStatus::PendingApproval, None);
                }
                st.approvals.insert(
                    approval_id.clone(),
                    PendingAcpPermission {
                        rpc_id,
                        raw_tool_call_id: raw_call_id,
                        allow_once_id,
                        allow_always_id,
                        reject_once_id,
                    },
                );
            }

            let _ = event_tx.send(DriverEvent::StatusChanged {
                status: SessionStatus::WaitingApproval,
                message: Some(title.clone()),
            });
            let _ = event_tx.send(DriverEvent::ApprovalRequested {
                approval: ApprovalRequest {
                    id: approval_id,
                    session_id: session_id.to_string(),
                    tool_name,
                    title,
                    description: "ACP agent requested permission to execute action.".to_string(),
                    input_preview: preview,
                    risk,
                    created_at: now_ms(),
                },
            });
        }
        _ => {
            // Answer any unimplemented server->client JSON-RPC request cleanly so the peer never hangs.
            if let Some(rpc_id) = msg.get("id").cloned() {
                if !method.is_empty() {
                    let reply = json!({
                        "jsonrpc": "2.0",
                        "id": rpc_id,
                        "error": {
                            "code": -32601,
                            "message": format!("Method not implemented: {method}"),
                        }
                    });
                    let _ = write_json_line(stdin, &reply).await;
                }
            }
        }
    }
}

fn encode_acp_attachments(attachments: &[PromptAttachment], supports_images: bool) -> Vec<Value> {
    if !supports_images {
        return Vec::new();
    }
    let mut blocks = Vec::new();
    for att in attachments {
        if !att.mime_type.starts_with("image/") {
            continue;
        }
        let b64 = if let Some(ref d) = att.data {
            let trimmed = d.trim();
            if trimmed.is_empty() {
                None
            } else if let Some((_, b)) = trimmed.split_once(";base64,") {
                Some(b.to_string())
            } else {
                Some(trimmed.to_string())
            }
        } else if let Some(ref p) = att.path {
            std::fs::read(p)
                .ok()
                .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes))
        } else {
            None
        };
        if let Some(data) = b64 {
            blocks.push(json!({
                "type": "image",
                "data": data,
                "mimeType": att.mime_type,
            }));
        }
    }
    blocks
}

#[async_trait]
impl RunningAgentSession for AcpRunningSession {
    async fn send_prompt(&self, input: PromptInput) -> Result<(), ProtocolError> {
        if self.stopped.load(Ordering::SeqCst) {
            return Err(ProtocolError::Stopped);
        }

        let acp_sid = self
            .state
            .lock()
            .await
            .acp_session_id
            .clone()
            .ok_or_else(|| ProtocolError::Process("ACP session is not negotiated".to_string()))?;

        // If `steer` is requested while another prompt holds `prompt_gate`, politely send `session/cancel`
        // so the in-flight prompt finishes immediately and yields `prompt_gate` to this turn!
        if input.steer && self.prompt_gate.try_lock().is_err() {
            let _ = self
                .rpc_notify("session/cancel", json!({ "sessionId": acp_sid.clone() }))
                .await;
            self.cancel_notify.notify_waiters();
        }

        let prompt_gate = self.prompt_gate.clone();
        let state = self.state.clone();
        let stdin = self.stdin.clone();
        let event_tx = self.event_tx.clone();
        let cancel_notify = self.cancel_notify.clone();
        let stopped = self.stopped.clone();
        let session_id = self.config.session_id.clone();
        let system_prompt = self.config.system_prompt.clone();
        let next_id_val = self.next_rpc_id.fetch_add(1, Ordering::SeqCst);

        tokio::spawn(async move {
            let _guard = prompt_gate.lock().await;
            if stopped.load(Ordering::SeqCst) {
                return;
            }

            let (supports_images, prepend_sys) = {
                let mut st = state.lock().await;
                let prepend = if !st.prompt_applied_system_prompt {
                    st.prompt_applied_system_prompt = true;
                    system_prompt
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string)
                } else {
                    None
                };
                st.active_tracker = Some(TurnStreamTracker::new(
                    session_id.clone(),
                    Some(input.turn_id.clone()),
                    event_tx.clone(),
                ));
                (st.caps.supports_images, prepend)
            };

            let effective_text = match prepend_sys {
                Some(sys) => format!("<system_instructions>\n{sys}\n</system_instructions>\n\n{}", input.text),
                None => input.text.clone(),
            };

            let mut prompt_blocks = vec![json!({ "type": "text", "text": effective_text })];
            prompt_blocks.extend(encode_acp_attachments(&input.attachments, supports_images));

            let (tx, rx) = oneshot::channel();
            {
                let mut st = state.lock().await;
                st.pending_rpc.insert(next_id_val, tx);
            }

            let frame = json!({
                "jsonrpc": "2.0",
                "id": next_id_val,
                "method": "session/prompt",
                "params": {
                    "sessionId": acp_sid,
                    "prompt": prompt_blocks,
                }
            });

            if let Err(e) = write_json_line(&stdin, &frame).await {
                let mut st = state.lock().await;
                st.pending_rpc.remove(&next_id_val);
                if let Some(tracker) = st.active_tracker.take() {
                    tracker.fail_turn(e.to_string(), false);
                }
                return;
            }

            let outcome = tokio::select! {
                res = rx => Some(res),
                _ = cancel_notify.notified() => None,
            };

            let mut st = state.lock().await;
            let Some(mut tracker) = st.active_tracker.take() else {
                return;
            };

            match outcome {
                Some(Ok(Ok(res))) => {
                    if let Some(usage) = parse_acp_prompt_usage(res.get("usage")) {
                        tracker.set_turn_usage(usage);
                    }
                    let stop_reason = res
                        .get("stopReason")
                        .and_then(Value::as_str)
                        .unwrap_or("end_turn");
                    if stop_reason == "cancelled" {
                        tracker.abort_turn(Some("Cancelled".to_string()));
                    } else {
                        tracker.complete_turn();
                    }
                }
                Some(Ok(Err((code, msg)))) => {
                    tracker.fail_turn(format!("ACP prompt failed ({code}): {msg}"), false);
                }
                Some(Err(_)) => {
                    tracker.fail_turn("ACP peer exited during prompt".to_string(), true);
                }
                None => {
                    st.pending_rpc.remove(&next_id_val);
                    tracker.abort_turn(Some("Cancelled".to_string()));
                }
            }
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
            .state
            .lock()
            .await
            .approvals
            .remove(approval_id)
            .ok_or_else(|| ProtocolError::ApprovalNotFound(approval_id.to_string()))?;

        if decision == ApprovalDecision::AllowSession {
            self.allow_session_all.store(true, Ordering::SeqCst);
        }

        let outcome = match decision {
            ApprovalDecision::Allow => json!({
                "outcome": "selected",
                "optionId": pending.allow_once_id,
            }),
            ApprovalDecision::AllowSession => json!({
                "outcome": "selected",
                "optionId": pending.allow_always_id,
            }),
            ApprovalDecision::Deny => match pending.reject_once_id {
                Some(ref rej_id) => json!({
                    "outcome": "selected",
                    "optionId": rej_id,
                }),
                None => json!({ "outcome": "cancelled" }),
            },
        };

        if decision == ApprovalDecision::Deny {
            let mut st = self.state.lock().await;
            if let (Some(ref cid), Some(ref mut tracker)) =
                (&pending.raw_tool_call_id, &mut st.active_tracker)
            {
                tracker.update_tool_call(
                    cid,
                    "tool",
                    ToolStatus::Denied,
                    Some(reason.unwrap_or_else(|| "Denied by user.".to_string())),
                );
            }
        }

        let reply = json!({
            "jsonrpc": "2.0",
            "id": pending.rpc_id,
            "result": { "outcome": outcome },
        });
        write_json_line(&self.stdin, &reply).await?;

        let _ = self.event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Running,
            message: None,
        });
        Ok(())
    }

    async fn stop(&self, force: bool) -> Result<(), ProtocolError> {
        let acp_sid = self.state.lock().await.acp_session_id.clone();
        if let Some(ref sid) = acp_sid {
            let _ = self
                .rpc_notify("session/cancel", json!({ "sessionId": sid }))
                .await;
        }
        self.cancel_notify.notify_waiters();

        // Cancel any outstanding permission requests cleanly
        let pending_approvals: Vec<PendingAcpPermission> = {
            let mut st = self.state.lock().await;
            st.approvals.drain().map(|(_, v)| v).collect()
        };
        for p in pending_approvals {
            let reply = json!({
                "jsonrpc": "2.0",
                "id": p.rpc_id,
                "result": { "outcome": { "outcome": "cancelled" } },
            });
            let _ = write_json_line(&self.stdin, &reply).await;
        }

        if force {
            self.stopped.store(true, Ordering::SeqCst);
            self.group
                .terminate_gracefully(Duration::from_millis(500))
                .await;
            let mut st = self.state.lock().await;
            if let Some(tracker) = st.active_tracker.take() {
                tracker.abort_turn(Some("Stopped".to_string()));
            }
            let _ = self.event_tx.send(DriverEvent::StatusChanged {
                status: SessionStatus::Stopped,
                message: Some("Stopped".to_string()),
            });
        }
        Ok(())
    }
}
