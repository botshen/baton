use crate::env::{build_child_env, read_binary_version, resolve_binary, user_home_dir};
use crate::jsonl::read_next_lf_line;
use crate::mcp_bridge::ensure_pi_extension_script;
use crate::process::{spawn_supervised_process, ProcessGroupHandle};
use crate::stream_tracker::{classify_tool_risk, normalize_tool_name, TurnStreamTracker};
use base64::Engine as _;
use baton_protocol::{
    async_trait, now_ms, AgentCatalogEntry, AgentCategory, AgentDriver, AgentProtocol,
    ApprovalDecision, ApprovalRequest, DriverEvent, DriverEventTx, ModelInfo, PromptAttachment,
    PromptInput, ProtocolError, RunningAgentSession, RuntimeMode, SessionLaunchConfig,
    SessionStatus, ToolStatus, UsageStats,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

static PI_MODELS_CACHE: OnceLock<Mutex<Option<(Instant, Vec<ModelInfo>)>>> = OnceLock::new();
const PI_MODELS_TTL: Duration = Duration::from_secs(300);

#[derive(Debug, Clone)]
pub struct PiRpcDriver {
    binary_override: Option<PathBuf>,
    load_baton_extension: bool,
}

impl Default for PiRpcDriver {
    fn default() -> Self {
        Self::new()
    }
}

impl PiRpcDriver {
    pub fn new() -> Self {
        Self {
            binary_override: None,
            load_baton_extension: true,
        }
    }

    pub fn with_binary(binary_path: impl Into<PathBuf>, load_baton_extension: bool) -> Self {
        Self {
            binary_override: Some(binary_path.into()),
            load_baton_extension,
        }
    }

    fn resolve_pi_binary(&self) -> Option<PathBuf> {
        if let Some(ref custom) = self.binary_override {
            return custom.exists().then(|| custom.clone());
        }
        resolve_binary("pi")
    }
}

fn check_pi_auth_status() -> String {
    let dir = std::env::var("PI_CODING_AGENT_DIR")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| user_home_dir().join(".pi").join("agent"));
    let auth_path = dir.join("auth.json");
    if let Ok(raw) = std::fs::read_to_string(&auth_path) {
        if let Ok(Value::Object(map)) = serde_json::from_str::<Value>(&raw) {
            if map.keys().any(|k| !k.starts_with("agent:")) {
                return "Signed in (~/.pi/agent/auth.json)".to_string();
            }
        }
    }
    if dir.exists() {
        return "CLI ready".to_string();
    }
    "Installed (run `pi` to configure)".to_string()
}

fn parse_pi_models_payload(data: &Value) -> Vec<ModelInfo> {
    let Some(arr) = data.get("models").and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut models = Vec::new();
    for m in arr {
        let Some(id) = m.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
            continue;
        };
        let name = m
            .get("name")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(id)
            .to_string();
        let provider = m
            .get("provider")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("pi")
            .to_string();
        let supports_reasoning = m.get("reasoning").and_then(Value::as_bool).unwrap_or(false);
        let supports_images = m
            .get("input")
            .and_then(Value::as_array)
            .map(|inputs| inputs.iter().any(|x| x.as_str() == Some("image")))
            .unwrap_or(false);
        models.push(ModelInfo {
            id: id.to_string(),
            name,
            provider,
            supports_reasoning,
            supports_images,
        });
    }

    // Prioritize verified non-CPA models (`mlamp/deepseek-v4.1-flash`, `mlamp/glm-5.3-flash`)
    // ahead of unrouted `cpa/*` entries so default model selection succeeds on first prompt.
    models.sort_by_key(|m| {
        if m.id == "mlamp/deepseek-v4.1-flash" {
            0usize
        } else if m.id == "mlamp/glm-5.3-flash" {
            1usize
        } else if m.id.starts_with("cpa/") {
            3usize
        } else {
            2usize
        }
    });

    models
}

async fn run_pi_models_rpc(bin: &Path) -> Vec<ModelInfo> {
    let env = build_child_env(&HashMap::new(), &[]);
    let cwd = std::env::temp_dir();
    let args = vec!["--mode".to_string(), "rpc".to_string(), "--no-session".to_string()];
    let Ok(mut proc) = spawn_supervised_process(bin, &args, &cwd, &env) else {
        return Vec::new();
    };

    let group = proc.group.clone();
    let probe_fut = async {
        let req = "{\"id\":\"probe_models\",\"type\":\"get_available_models\"}\n";
        proc.stdin.write_all(req.as_bytes()).await.ok()?;
        proc.stdin.flush().await.ok()?;
        let mut reader = BufReader::new(proc.stdout);
        let mut scratch = Vec::with_capacity(4096);
        while let Ok(Some(line)) = read_next_lf_line(&mut reader, &mut scratch).await {
            let Ok(val) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if val.get("type").and_then(Value::as_str) == Some("response")
                && val.get("id").and_then(Value::as_str) == Some("probe_models")
            {
                if val.get("success").and_then(Value::as_bool) == Some(true) {
                    if let Some(data) = val.get("data") {
                        return Some(parse_pi_models_payload(data));
                    }
                }
                return None;
            }
        }
        None
    };

    let models = tokio::time::timeout(Duration::from_secs(12), probe_fut)
        .await
        .ok()
        .flatten()
        .unwrap_or_default();

    group.terminate_gracefully(Duration::from_millis(150)).await;
    let _ = proc.child.wait().await;
    models
}

async fn probe_pi_models_live(bin: &Path, use_cache: bool) -> Vec<ModelInfo> {
    if !use_cache {
        return run_pi_models_rpc(bin).await;
    }

    let cache = PI_MODELS_CACHE.get_or_init(|| Mutex::new(None));
    let mut guard = cache.lock().await;
    if let Some((at, ref models)) = *guard {
        if at.elapsed() < PI_MODELS_TTL && !models.is_empty() {
            return models.clone();
        }
    }

    let models = run_pi_models_rpc(bin).await;
    if !models.is_empty() {
        *guard = Some((Instant::now(), models.clone()));
    }
    models
}

#[async_trait]
impl AgentDriver for PiRpcDriver {
    fn id(&self) -> &str {
        "pi"
    }

    async fn probe(&self) -> Result<AgentCatalogEntry, ProtocolError> {
        let Some(bin) = self.resolve_pi_binary() else {
            return Ok(AgentCatalogEntry {
                id: "pi".to_string(),
                name: "Pi".to_string(),
                protocol: AgentProtocol::Rpc,
                binary: "pi".to_string(),
                binary_path: None,
                available: false,
                status_text: "Not installed (`pi` not found on PATH)".to_string(),
                version: None,
                models: Vec::new(),
                supported_modes: RuntimeMode::all(),
                supports_resume: true,
                supports_worktree: true,
                category: AgentCategory::Featured,
            });
        };

        let use_cache = self.binary_override.is_none();
        let (version, mut models) = tokio::join!(
            read_binary_version(&bin, &["--version"]),
            probe_pi_models_live(&bin, use_cache)
        );
        if models.is_empty() {
            models.push(ModelInfo {
                id: "default".to_string(),
                name: "Pi Default".to_string(),
                provider: "pi".to_string(),
                supports_reasoning: true,
                supports_images: true,
            });
        }
        let auth = check_pi_auth_status();
        let status_text = match &version {
            Some(v) => format!("{auth} · {v}"),
            None => auth,
        };

        Ok(AgentCatalogEntry {
            id: "pi".to_string(),
            name: "Pi".to_string(),
            protocol: AgentProtocol::Rpc,
            binary: "pi".to_string(),
            binary_path: Some(bin.to_string_lossy().to_string()),
            available: true,
            status_text,
            version,
            models,
            supported_modes: RuntimeMode::all(),
            supports_resume: true,
            supports_worktree: true,
            category: AgentCategory::Featured,
        })
    }

    async fn start_session(
        &self,
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
    ) -> Result<Box<dyn RunningAgentSession>, ProtocolError> {
        let bin = self
            .resolve_pi_binary()
            .ok_or_else(|| ProtocolError::Unavailable("`pi` executable not found".to_string()))?;

        let mut extra_env = config.env.clone();
        extra_env.insert(
            "BATON_RUNTIME_MODE".to_string(),
            config.runtime_mode.as_str().to_string(),
        );
        if let Some(ref mcp) = config.mcp_server {
            if !mcp.url.is_empty() {
                extra_env.insert("BATON_MCP_URL".to_string(), mcp.url.clone());
            }
            if let Some(ref tok) = mcp.bearer_token {
                extra_env.insert("BATON_MCP_TOKEN".to_string(), tok.clone());
            }
        }
        let env = build_child_env(&extra_env, &[]);

        let mut args = vec!["--mode".to_string(), "rpc".to_string()];
        if let Some(ref resume) = config.resume_token {
            let trimmed = resume.trim();
            if !trimmed.is_empty() {
                args.push("--session".to_string());
                args.push(trimmed.to_string());
            }
        }
        if let Some(ref sys) = config.system_prompt {
            let trimmed = sys.trim();
            if !trimmed.is_empty() {
                args.push("--append-system-prompt".to_string());
                args.push(trimmed.to_string());
            }
        }
        if self.load_baton_extension {
            if let Some(ext_path) = ensure_pi_extension_script() {
                args.push("--extension".to_string());
                args.push(ext_path.to_string_lossy().to_string());
            }
        }

        tokio::fs::create_dir_all(&config.cwd).await.ok();
        let spawned = spawn_supervised_process(&bin, &args, &config.cwd, &env)?;

        let session = PiRunningSession::attach(config, event_tx, spawned).await?;
        Ok(Box::new(session))
    }
}

struct PendingPiDialog {
    ui_request_id: String,
    method: String,
    options: Vec<String>,
}

struct ActiveTurnContext {
    tracker: TurnStreamTracker,
    prompt_text: String,
    images: Vec<Value>,
    retried_failover: bool,
    tried_models: Vec<String>,
    pending_error: Option<String>,
}

struct PiSharedState {
    pending_rpc: HashMap<String, oneshot::Sender<Result<Value, String>>>,
    approvals: HashMap<String, PendingPiDialog>,
    available_models: Vec<ModelInfo>,
    current_model: Option<(String, String)>,
    active_turn: Option<ActiveTurnContext>,
}

struct PiRunningSession {
    config: SessionLaunchConfig,
    event_tx: DriverEventTx,
    stdin: Arc<Mutex<tokio::process::ChildStdin>>,
    state: Arc<Mutex<PiSharedState>>,
    group: ProcessGroupHandle,
    next_id: AtomicU64,
    allow_session_all: Arc<AtomicBool>,
    stopped: Arc<AtomicBool>,
}

impl PiRunningSession {
    async fn attach(
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
        mut spawned: crate::process::SpawnedAgentProcess,
    ) -> Result<Self, ProtocolError> {
        let stdin = Arc::new(Mutex::new(spawned.stdin));
        let state = Arc::new(Mutex::new(PiSharedState {
            pending_rpc: HashMap::new(),
            approvals: HashMap::new(),
            available_models: Vec::new(),
            current_model: None,
            active_turn: None,
        }));
        let allow_session_all = Arc::new(AtomicBool::new(
            config.runtime_mode == RuntimeMode::FullAccess,
        ));
        let stopped = Arc::new(AtomicBool::new(false));
        let stderr_buf = Arc::new(Mutex::new(String::new()));

        // Stderr drain task
        let stderr_clone = stderr_buf.clone();
        let mut stderr = spawned.stderr;
        tokio::spawn(async move {
            let mut reader = BufReader::new(&mut stderr);
            let mut scratch = Vec::with_capacity(1024);
            while let Ok(Some(line)) = read_next_lf_line(&mut reader, &mut scratch).await {
                let mut g = stderr_clone.lock().await;
                if g.len() > 6000 {
                    let drain_to = g.len() - 4000;
                    let safe = g
                        .char_indices()
                        .find(|(idx, _)| *idx >= drain_to)
                        .map(|(idx, _)| idx)
                        .unwrap_or(0);
                    g.drain(..safe);
                }
                g.push_str(&line);
                g.push('\n');
            }
        });

        // Stdout JSONL protocol reader task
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
                let Ok(rec) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                handle_pi_record(
                    rec,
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

        // Child exit monitor task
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
                let msg = if stderr_tail.is_empty() {
                    format!("Pi exited (code {code:?})")
                } else {
                    format!("Pi exited (code {code:?}): {stderr_tail}")
                };
                let _ = tx.send(Err(msg));
            }
            if let Some(active) = st.active_turn.take() {
                if stopped_exit.load(Ordering::SeqCst) {
                    active.tracker.abort_turn(Some("Session stopped".to_string()));
                } else {
                    let err_msg = if stderr_tail.is_empty() {
                        format!("Pi process exited unexpectedly (code {code:?})")
                    } else {
                        format!("Pi process exited (code {code:?}): {stderr_tail}")
                    };
                    active.tracker.fail_turn(err_msg, true);
                }
            }
            let _ = event_tx_exit.send(DriverEvent::Exited { exit_code: code });
        });

        let session = Self {
            config,
            event_tx: event_tx.clone(),
            stdin,
            state,
            group: spawned.group,
            next_id: AtomicU64::new(1),
            allow_session_all,
            stopped,
        };

        session.negotiate_startup().await?;
        let _ = event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Idle,
            message: None,
        });
        Ok(session)
    }

    async fn rpc_call(&self, cmd_type: &str, extra: Value, timeout_ms: u64) -> Result<Value, ProtocolError> {
        let req_id = format!("b{}", self.next_id.fetch_add(1, Ordering::SeqCst));
        let (tx, rx) = oneshot::channel();
        {
            let mut st = self.state.lock().await;
            st.pending_rpc.insert(req_id.clone(), tx);
        }

        let mut payload = match extra {
            Value::Object(map) => map,
            _ => serde_json::Map::new(),
        };
        payload.insert("id".to_string(), Value::String(req_id.clone()));
        payload.insert("type".to_string(), Value::String(cmd_type.to_string()));
        let raw = format!("{}\n", Value::Object(payload));

        if let Err(e) = write_stdin_line(&self.stdin, &raw).await {
            self.state.lock().await.pending_rpc.remove(&req_id);
            return Err(e);
        }

        match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
            Ok(Ok(Ok(data))) => Ok(data),
            Ok(Ok(Err(err_msg))) => Err(ProtocolError::Process(format!(
                "Pi `{cmd_type}` failed: {err_msg}"
            ))),
            Ok(Err(_)) => Err(ProtocolError::Process(format!(
                "Pi exited while awaiting `{cmd_type}`"
            ))),
            Err(_) => {
                self.state.lock().await.pending_rpc.remove(&req_id);
                Err(ProtocolError::Process(format!(
                    "Pi `{cmd_type}` timed out after {timeout_ms}ms"
                )))
            }
        }
    }

    async fn negotiate_startup(&self) -> Result<(), ProtocolError> {
        let models_res = self.rpc_call("get_available_models", json!({}), 8000).await.ok();
        let discovered = models_res
            .as_ref()
            .map(parse_pi_models_payload)
            .unwrap_or_default();

        let state_res = self.rpc_call("get_state", json!({}), 8000).await?;
        let current_state_model = state_res
            .get("model")
            .and_then(|m| {
                let id = m.get("id")?.as_str()?.to_string();
                let provider = m
                    .get("provider")
                    .and_then(Value::as_str)
                    .unwrap_or("pi")
                    .to_string();
                Some((provider, id))
            });

        if let Some(resume_tok) = state_res
            .get("sessionFile")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                state_res
                    .get("sessionId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
            })
        {
            let _ = self.event_tx.send(DriverEvent::ResumeToken {
                token: resume_tok.to_string(),
            });
        }

        {
            let mut st = self.state.lock().await;
            st.available_models = discovered.clone();
            st.current_model = current_state_model.clone();
        }

        // Apply model selection (explicit or smart default if state defaulted to unrouted `cpa/*`).
        if let Some(wanted) = self
            .config
            .model_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty() && *s != "default")
        {
            if let Some(matched) = match_pi_model(&discovered, wanted) {
                if self
                    .rpc_call(
                        "set_model",
                        json!({ "provider": matched.provider, "modelId": matched.id }),
                        6000,
                    )
                    .await
                    .is_ok()
                {
                    self.state.lock().await.current_model =
                        Some((matched.provider.clone(), matched.id.clone()));
                }
            } else if let Some((prov, mid)) = wanted.split_once('/') {
                // Could be `<provider>/<modelId>` or a model id itself containing `/` (like `mlamp/deepseek-v4.1-flash`).
                let _ = self
                    .rpc_call(
                        "set_model",
                        json!({ "provider": prov, "modelId": mid }),
                        6000,
                    )
                    .await;
            }
        } else if let Some((_, ref cur_id)) = current_state_model {
            if cur_id.starts_with("cpa/") {
                if let Some(preferred) = discovered.first().filter(|m| !m.id.starts_with("cpa/")) {
                    if self
                        .rpc_call(
                            "set_model",
                            json!({ "provider": preferred.provider, "modelId": preferred.id }),
                            6000,
                        )
                        .await
                        .is_ok()
                    {
                        self.state.lock().await.current_model =
                            Some((preferred.provider.clone(), preferred.id.clone()));
                    }
                }
            }
        }

        if let Some(effort) = self
            .config
            .effort
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let level = normalize_pi_thinking_level(effort);
            let _ = self
                .rpc_call("set_thinking_level", json!({ "level": level }), 5000)
                .await;
        }

        Ok(())
    }
}

fn match_pi_model<'a>(models: &'a [ModelInfo], wanted: &str) -> Option<&'a ModelInfo> {
    models
        .iter()
        .find(|m| m.id == wanted || format!("{}/{}", m.provider, m.id) == wanted)
}

fn normalize_pi_thinking_level(raw: &str) -> &'static str {
    match raw.to_lowercase().as_str() {
        "off" | "none" => "off",
        "minimal" => "minimal",
        "low" => "low",
        "medium" => "medium",
        "high" => "high",
        "xhigh" | "extra" => "xhigh",
        "max" => "max",
        _ => "medium",
    }
}

async fn write_stdin_line(
    stdin: &Arc<Mutex<tokio::process::ChildStdin>>,
    line: &str,
) -> Result<(), ProtocolError> {
    let mut guard = stdin.lock().await;
    guard
        .write_all(line.as_bytes())
        .await
        .map_err(|e| ProtocolError::Process(format!("failed writing to Pi stdin: {e}")))?;
    guard
        .flush()
        .await
        .map_err(|e| ProtocolError::Process(format!("failed flushing Pi stdin: {e}")))?;
    Ok(())
}

fn encode_prompt_images(attachments: &[PromptAttachment]) -> Vec<Value> {
    let mut out = Vec::new();
    for att in attachments {
        if !att.mime_type.starts_with("image/") {
            continue;
        }
        let b64 = if let Some(ref d) = att.data {
            let trimmed = d.trim();
            if trimmed.is_empty() {
                None
            } else if let Some((_, after_comma)) = trimmed.split_once(";base64,") {
                Some(after_comma.to_string())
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
            out.push(json!({
                "type": "image",
                "data": data,
                "mimeType": att.mime_type,
            }));
        }
    }
    out
}

fn extract_pi_usage(u: &Value) -> Option<UsageStats> {
    let obj = u.as_object()?;
    let input_tokens = obj.get("input").and_then(Value::as_u64).unwrap_or(0);
    let output_tokens = obj.get("output").and_then(Value::as_u64).unwrap_or(0);
    let cache_read_tokens = obj.get("cacheRead").and_then(Value::as_u64).unwrap_or(0);
    let cost_usd = obj
        .get("cost")
        .and_then(|c| c.get("total"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0);
    if input_tokens == 0 && output_tokens == 0 && cache_read_tokens == 0 && cost_usd == 0.0 {
        None
    } else {
        Some(UsageStats {
            input_tokens,
            output_tokens,
            cache_read_tokens,
            cost_usd,
        })
    }
}

fn extract_pi_tool_output(result: Option<&Value>) -> Option<String> {
    let res = result?;
    if let Some(s) = res.as_str() {
        return Some(s.to_string());
    }
    if let Some(arr) = res.get("content").and_then(Value::as_array) {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(t) = item.get("text").and_then(Value::as_str) {
                if !t.is_empty() {
                    parts.push(t);
                }
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n"));
        }
    }
    Some(res.to_string())
}

fn is_gateway_model_unrouted_error(err: &str) -> bool {
    err.contains("model_not_found") || err.contains("无可用渠道")
}

async fn handle_pi_record(
    rec: Value,
    session_id: &str,
    runtime_mode: RuntimeMode,
    allow_session_all: &Arc<AtomicBool>,
    state: &Arc<Mutex<PiSharedState>>,
    stdin: &Arc<Mutex<tokio::process::ChildStdin>>,
    event_tx: &DriverEventTx,
) {
    let Some(rec_type) = rec.get("type").and_then(Value::as_str) else {
        return;
    };

    match rec_type {
        "response" => {
            if let Some(id) = rec.get("id").and_then(Value::as_str) {
                let waiter = state.lock().await.pending_rpc.remove(id);
                if let Some(tx) = waiter {
                    let ok = rec.get("success").and_then(Value::as_bool).unwrap_or(false);
                    if ok {
                        let data = rec.get("data").cloned().unwrap_or(Value::Null);
                        let _ = tx.send(Ok(data));
                    } else {
                        let err = rec
                            .get("error")
                            .and_then(Value::as_str)
                            .unwrap_or("Pi RPC command failed")
                            .to_string();
                        let _ = tx.send(Err(err));
                    }
                }
            }
        }
        "extension_ui_request" => {
            let Some(ui_id) = rec.get("id").and_then(Value::as_str) else {
                return;
            };
            let method = rec.get("method").and_then(Value::as_str).unwrap_or("");
            if !matches!(method, "confirm" | "select" | "input" | "editor" | "form") {
                // Passive status/widget/title notifications from extensions require no response.
                return;
            }

            let options: Vec<String> = rec
                .get("options")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(ToString::to_string)
                        .collect()
                })
                .unwrap_or_default();

            if runtime_mode == RuntimeMode::FullAccess || allow_session_all.load(Ordering::SeqCst) {
                let reply = build_pi_ui_reply(ui_id, method, &options, true);
                let _ = write_stdin_line(stdin, &format!("{reply}\n")).await;
                return;
            }

            let title = rec
                .get("title")
                .and_then(Value::as_str)
                .unwrap_or("Allow Pi action?")
                .to_string();
            let message = rec
                .get("message")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let tool_guess = title
                .strip_prefix("Allow ")
                .and_then(|s| s.strip_suffix('?'))
                .map(normalize_tool_name)
                .unwrap_or_else(|| "tool".to_string());
            let risk = classify_tool_risk(&tool_guess, &message);

            let approval_id = format!("appr-{}", Uuid::new_v4());
            {
                let mut st = state.lock().await;
                st.approvals.insert(
                    approval_id.clone(),
                    PendingPiDialog {
                        ui_request_id: ui_id.to_string(),
                        method: method.to_string(),
                        options,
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
                    tool_name: tool_guess,
                    title,
                    description: "Pi requested interactive confirmation before executing tool."
                        .to_string(),
                    input_preview: message,
                    risk,
                    created_at: now_ms(),
                },
            });
        }
        "message_update" => {
            let Some(ame) = rec.get("assistantMessageEvent") else {
                return;
            };
            let sub_type = ame.get("type").and_then(Value::as_str).unwrap_or("");
            let mut st = state.lock().await;
            let Some(ref mut turn) = st.active_turn else {
                return;
            };
            match sub_type {
                "thinking_delta" => {
                    if let Some(d) = ame.get("delta").and_then(Value::as_str) {
                        turn.tracker.push_thinking_delta(d);
                    }
                }
                "thinking_end" => {
                    turn.tracker.close_thinking();
                }
                "text_delta" => {
                    if let Some(d) = ame.get("delta").and_then(Value::as_str) {
                        turn.tracker.push_text_delta(d);
                    }
                }
                "text_end" => {
                    turn.tracker.close_message(None);
                }
                _ => {}
            }
        }
        "tool_execution_start" => {
            let call_id = rec
                .get("toolCallId")
                .and_then(Value::as_str)
                .unwrap_or("tool");
            let tool_name = rec
                .get("toolName")
                .and_then(Value::as_str)
                .unwrap_or("tool");
            let args = rec.get("args").cloned();
            let mut st = state.lock().await;
            if let Some(ref mut turn) = st.active_turn {
                turn.tracker.start_tool_call(call_id, tool_name, args);
            }
        }
        "tool_execution_end" => {
            let call_id = rec
                .get("toolCallId")
                .and_then(Value::as_str)
                .unwrap_or("tool");
            let tool_name = rec
                .get("toolName")
                .and_then(Value::as_str)
                .unwrap_or("tool");
            let is_error = rec
                .get("isError")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let output = extract_pi_tool_output(rec.get("result"));
            let status = if is_error {
                ToolStatus::Error
            } else {
                ToolStatus::Completed
            };
            let mut st = state.lock().await;
            if let Some(ref mut turn) = st.active_turn {
                turn.tracker
                    .update_tool_call(call_id, tool_name, status, output);
            }
        }
        "message_end" => {
            let Some(msg) = rec.get("message") else {
                return;
            };
            if msg.get("role").and_then(Value::as_str) != Some("assistant") {
                return;
            }
            let mut st = state.lock().await;
            let Some(ref mut turn) = st.active_turn else {
                return;
            };
            if let Some(u) = msg.get("usage").and_then(extract_pi_usage) {
                turn.tracker.add_usage(u);
            }
            // Backfill non-streamed text blocks if no deltas arrived
            if !turn.tracker.has_emitted_text() {
                if let Some(arr) = msg.get("content").and_then(Value::as_array) {
                    for b in arr {
                        if b.get("type").and_then(Value::as_str) == Some("text") {
                            if let Some(t) = b.get("text").and_then(Value::as_str) {
                                turn.tracker.push_text_delta(t);
                            }
                        }
                    }
                }
            }
            if msg.get("stopReason").and_then(Value::as_str) == Some("error") {
                if let Some(err_msg) = msg.get("errorMessage").and_then(Value::as_str) {
                    if !err_msg.trim().is_empty() {
                        turn.pending_error = Some(err_msg.to_string());
                    }
                }
            }
        }
        "agent_end" | "agent_settled" => {
            let mut failover_cmd: Option<(String, String, String, Vec<Value>)> = None;
            {
                let mut st = state.lock().await;
                if let Some(mut active) = st.active_turn.take() {
                    if let Some(ref err_msg) = active.pending_error {
                        if !active.retried_failover
                            && !active.tracker.has_any_activity()
                            && is_gateway_model_unrouted_error(err_msg)
                        {
                            let cur_id = st
                                .current_model
                                .as_ref()
                                .map(|(_, id)| id.clone())
                                .unwrap_or_default();
                            active.tried_models.push(cur_id);
                            if let Some(next_model) = st
                                .available_models
                                .iter()
                                .find(|m| !active.tried_models.contains(&m.id))
                                .cloned()
                            {
                                active.retried_failover = true;
                                active.pending_error = None;
                                st.current_model =
                                    Some((next_model.provider.clone(), next_model.id.clone()));
                                failover_cmd = Some((
                                    next_model.provider,
                                    next_model.id,
                                    active.prompt_text.clone(),
                                    active.images.clone(),
                                ));
                                st.active_turn = Some(active);
                            } else {
                                active.tracker.fail_turn(err_msg.clone(), false);
                            }
                        } else {
                            active.tracker.fail_turn(err_msg.clone(), false);
                        }
                    } else if rec.get("aborted").and_then(Value::as_bool) == Some(true) {
                        active.tracker.abort_turn(Some("Aborted".to_string()));
                    } else {
                        active.tracker.complete_turn();
                    }
                }
            }

            if let Some((provider, model_id, prompt_text, images)) = failover_cmd {
                let set_cmd = json!({
                    "id": format!("failover_set_{}", Uuid::new_v4()),
                    "type": "set_model",
                    "provider": provider,
                    "modelId": model_id,
                });
                let prompt_cmd = json!({
                    "id": format!("failover_prompt_{}", Uuid::new_v4()),
                    "type": "prompt",
                    "message": prompt_text,
                    "images": images,
                });
                let _ = write_stdin_line(stdin, &format!("{set_cmd}\n{prompt_cmd}\n")).await;
            }
        }
        _ => {}
    }
}

fn build_pi_ui_reply(ui_id: &str, method: &str, options: &[String], allow: bool) -> Value {
    if !allow {
        return match method {
            "confirm" => json!({ "type": "extension_ui_response", "id": ui_id, "confirmed": false }),
            _ => json!({ "type": "extension_ui_response", "id": ui_id, "cancelled": true }),
        };
    }
    match method {
        "confirm" => json!({ "type": "extension_ui_response", "id": ui_id, "confirmed": true }),
        "select" => {
            if let Some(first) = options.first() {
                json!({ "type": "extension_ui_response", "id": ui_id, "value": first })
            } else {
                json!({ "type": "extension_ui_response", "id": ui_id, "cancelled": true })
            }
        }
        _ => json!({ "type": "extension_ui_response", "id": ui_id, "value": "" }),
    }
}

#[async_trait]
impl RunningAgentSession for PiRunningSession {
    async fn send_prompt(&self, input: PromptInput) -> Result<(), ProtocolError> {
        if self.stopped.load(Ordering::SeqCst) {
            return Err(ProtocolError::Stopped);
        }

        let images = encode_prompt_images(&input.attachments);
        let is_active = {
            let mut st = self.state.lock().await;
            if st.active_turn.is_some() {
                true
            } else {
                st.active_turn = Some(ActiveTurnContext {
                    tracker: TurnStreamTracker::new(
                        self.config.session_id.clone(),
                        Some(input.turn_id.clone()),
                        self.event_tx.clone(),
                    ),
                    prompt_text: input.text.clone(),
                    images: images.clone(),
                    retried_failover: false,
                    tried_models: Vec::new(),
                    pending_error: None,
                });
                false
            }
        };

        let cmd_type = if is_active && input.steer {
            "steer"
        } else {
            "prompt"
        };
        let mut payload = serde_json::Map::new();
        payload.insert("message".to_string(), Value::String(input.text));
        if !images.is_empty() {
            payload.insert("images".to_string(), Value::Array(images));
        }

        self.rpc_call(cmd_type, Value::Object(payload), 10_000).await?;
        Ok(())
    }

    async fn resolve_approval(
        &self,
        approval_id: &str,
        decision: ApprovalDecision,
        _reason: Option<String>,
    ) -> Result<(), ProtocolError> {
        let dialog = self
            .state
            .lock()
            .await
            .approvals
            .remove(approval_id)
            .ok_or_else(|| ProtocolError::ApprovalNotFound(approval_id.to_string()))?;

        if decision == ApprovalDecision::AllowSession {
            self.allow_session_all.store(true, Ordering::SeqCst);
        }
        let allow = matches!(decision, ApprovalDecision::Allow | ApprovalDecision::AllowSession);
        let reply = build_pi_ui_reply(&dialog.ui_request_id, &dialog.method, &dialog.options, allow);
        write_stdin_line(&self.stdin, &format!("{reply}\n")).await?;

        let _ = self.event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Running,
            message: None,
        });
        Ok(())
    }

    async fn stop(&self, force: bool) -> Result<(), ProtocolError> {
        if force {
            self.stopped.store(true, Ordering::SeqCst);
            self.group
                .terminate_gracefully(Duration::from_millis(500))
                .await;
            let mut st = self.state.lock().await;
            st.approvals.clear();
            if let Some(active) = st.active_turn.take() {
                active.tracker.abort_turn(Some("Stopped".to_string()));
            }
            let _ = self.event_tx.send(DriverEvent::StatusChanged {
                status: SessionStatus::Stopped,
                message: Some("Stopped".to_string()),
            });
            return Ok(());
        }

        let _ = self.rpc_call("abort", json!({}), 3000).await;
        let mut st = self.state.lock().await;
        if let Some(active) = st.active_turn.take() {
            active.tracker.abort_turn(Some("Cancelled".to_string()));
        }
        Ok(())
    }
}
