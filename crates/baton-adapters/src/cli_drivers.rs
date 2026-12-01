use crate::env::{build_child_env, read_binary_version, resolve_binary, user_home_dir};
use crate::jsonl::read_next_lf_line;
use crate::mcp_bridge::resolve_mcp_stdio;
use crate::process::{spawn_supervised_process, ProcessGroupHandle};
use crate::stream_tracker::TurnStreamTracker;
use base64::Engine as _;
use baton_protocol::{
    async_trait, AgentCatalogEntry, AgentCategory, AgentDriver, AgentProtocol, ApprovalDecision,
    DriverEvent, DriverEventTx, ModelInfo, PromptAttachment, PromptInput, ProtocolError,
    RunningAgentSession, RuntimeMode, SessionLaunchConfig, SessionStatus, ToolStatus, UsageStats,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncWriteExt, BufReader};
use tokio::sync::{Mutex, Notify};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum CliFlavor {
    Claude,
    Codex,
    Cursor,
}

#[derive(Debug, Clone)]
pub struct ClaudeCliDriver {
    binary_override: Option<PathBuf>,
}

impl Default for ClaudeCliDriver {
    fn default() -> Self {
        Self::new()
    }
}

impl ClaudeCliDriver {
    pub fn new() -> Self {
        Self {
            binary_override: None,
        }
    }

    pub fn with_binary(path: impl Into<PathBuf>) -> Self {
        Self {
            binary_override: Some(path.into()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CodexCliDriver {
    binary_override: Option<PathBuf>,
}

impl Default for CodexCliDriver {
    fn default() -> Self {
        Self::new()
    }
}

impl CodexCliDriver {
    pub fn new() -> Self {
        Self {
            binary_override: None,
        }
    }

    pub fn with_binary(path: impl Into<PathBuf>) -> Self {
        Self {
            binary_override: Some(path.into()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct CursorCliDriver {
    binary_override: Option<PathBuf>,
}

impl Default for CursorCliDriver {
    fn default() -> Self {
        Self::new()
    }
}

impl CursorCliDriver {
    pub fn new() -> Self {
        Self {
            binary_override: None,
        }
    }

    pub fn with_binary(path: impl Into<PathBuf>) -> Self {
        Self {
            binary_override: Some(path.into()),
        }
    }
}

fn resolve_cli_bin(override_path: &Option<PathBuf>, name: &str) -> Option<PathBuf> {
    if let Some(ref p) = override_path {
        return p.exists().then(|| p.clone());
    }
    resolve_binary(name)
}

#[async_trait]
impl AgentDriver for ClaudeCliDriver {
    fn id(&self) -> &str {
        "claude"
    }

    async fn probe(&self) -> Result<AgentCatalogEntry, ProtocolError> {
        let models = vec![
            ModelInfo {
                id: "default".to_string(),
                name: "Claude Code Default".to_string(),
                provider: "claude".to_string(),
                supports_reasoning: true,
                supports_images: true,
            },
            ModelInfo {
                id: "sonnet".to_string(),
                name: "Claude Sonnet".to_string(),
                provider: "claude".to_string(),
                supports_reasoning: true,
                supports_images: true,
            },
            ModelInfo {
                id: "opus".to_string(),
                name: "Claude Opus".to_string(),
                provider: "claude".to_string(),
                supports_reasoning: true,
                supports_images: true,
            },
        ];

        let Some(bin) = resolve_cli_bin(&self.binary_override, "claude") else {
            return Ok(AgentCatalogEntry {
                id: "claude".to_string(),
                name: "Claude Code".to_string(),
                protocol: AgentProtocol::Cli,
                binary: "claude".to_string(),
                binary_path: None,
                available: false,
                status_text: "Not installed (`claude` not found on PATH)".to_string(),
                version: None,
                models,
                supported_modes: RuntimeMode::all(),
                supports_resume: true,
                supports_worktree: true,
                category: AgentCategory::Featured,
            });
        };

        let version = read_binary_version(&bin, &["--version"]).await;
        let home = user_home_dir();
        let auth = if std::env::var("ANTHROPIC_API_KEY")
            .ok()
            .filter(|v| !v.is_empty())
            .is_some()
        {
            "ANTHROPIC_API_KEY in env"
        } else if home.join(".claude").exists() || home.join(".claude.json").exists() {
            "Signed in"
        } else {
            "CLI ready"
        };
        let status_text = match &version {
            Some(v) => format!("{auth} · {v}"),
            None => auth.to_string(),
        };

        Ok(AgentCatalogEntry {
            id: "claude".to_string(),
            name: "Claude Code".to_string(),
            protocol: AgentProtocol::Cli,
            binary: "claude".to_string(),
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
        let bin = resolve_cli_bin(&self.binary_override, "claude")
            .ok_or_else(|| ProtocolError::Unavailable("`claude` executable not found".to_string()))?;
        let session = CliRunningSession::new(CliFlavor::Claude, bin, config, event_tx);
        Ok(Box::new(session))
    }
}

#[async_trait]
impl AgentDriver for CodexCliDriver {
    fn id(&self) -> &str {
        "codex"
    }

    async fn probe(&self) -> Result<AgentCatalogEntry, ProtocolError> {
        let models = vec![
            ModelInfo {
                id: "default".to_string(),
                name: "Codex Default".to_string(),
                provider: "codex".to_string(),
                supports_reasoning: true,
                supports_images: false,
            },
            ModelInfo {
                id: "gpt-5-codex".to_string(),
                name: "GPT-5 Codex".to_string(),
                provider: "codex".to_string(),
                supports_reasoning: true,
                supports_images: false,
            },
        ];

        let Some(bin) = resolve_cli_bin(&self.binary_override, "codex") else {
            return Ok(AgentCatalogEntry {
                id: "codex".to_string(),
                name: "Codex".to_string(),
                protocol: AgentProtocol::Cli,
                binary: "codex".to_string(),
                binary_path: None,
                available: false,
                status_text: "Not installed (`codex` not found on PATH)".to_string(),
                version: None,
                models,
                supported_modes: RuntimeMode::all(),
                supports_resume: true,
                supports_worktree: true,
                category: AgentCategory::Featured,
            });
        };

        let version = read_binary_version(&bin, &["--version"]).await;
        let codex_home = std::env::var("CODEX_HOME")
            .ok()
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| user_home_dir().join(".codex"));
        let auth = if std::env::var("OPENAI_API_KEY")
            .ok()
            .filter(|v| !v.is_empty())
            .is_some()
        {
            "OPENAI_API_KEY in env"
        } else if codex_home.join("auth.json").exists() {
            "Signed in (~/.codex/auth.json)"
        } else if codex_home.exists() {
            "CLI ready"
        } else {
            "Installed"
        };
        let status_text = match &version {
            Some(v) => format!("{auth} · {v}"),
            None => auth.to_string(),
        };

        Ok(AgentCatalogEntry {
            id: "codex".to_string(),
            name: "Codex".to_string(),
            protocol: AgentProtocol::Cli,
            binary: "codex".to_string(),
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
        let bin = resolve_cli_bin(&self.binary_override, "codex")
            .ok_or_else(|| ProtocolError::Unavailable("`codex` executable not found".to_string()))?;
        let session = CliRunningSession::new(CliFlavor::Codex, bin, config, event_tx);
        Ok(Box::new(session))
    }
}

#[async_trait]
impl AgentDriver for CursorCliDriver {
    fn id(&self) -> &str {
        "cursor"
    }

    async fn probe(&self) -> Result<AgentCatalogEntry, ProtocolError> {
        let models = vec![ModelInfo {
            id: "default".to_string(),
            name: "Cursor Default".to_string(),
            provider: "cursor".to_string(),
            supports_reasoning: true,
            supports_images: false,
        }];
        let supported_modes = vec![RuntimeMode::ApprovalRequired, RuntimeMode::FullAccess];

        let Some(bin) = resolve_cli_bin(&self.binary_override, "cursor-agent") else {
            return Ok(AgentCatalogEntry {
                id: "cursor".to_string(),
                name: "Cursor".to_string(),
                protocol: AgentProtocol::Cli,
                binary: "cursor-agent".to_string(),
                binary_path: None,
                available: false,
                status_text: "Not installed (`cursor-agent` not found on PATH)".to_string(),
                version: None,
                models,
                supported_modes,
                supports_resume: false,
                supports_worktree: true,
                category: AgentCategory::Featured,
            });
        };

        let version = read_binary_version(&bin, &["--version"]).await;
        let auth = if std::env::var("CURSOR_API_KEY")
            .ok()
            .filter(|v| !v.is_empty())
            .is_some()
        {
            "CURSOR_API_KEY in env"
        } else if user_home_dir().join(".cursor").exists() {
            "Signed in"
        } else {
            "CLI ready"
        };
        let status_text = match &version {
            Some(v) => format!("{auth} · {v}"),
            None => auth.to_string(),
        };

        Ok(AgentCatalogEntry {
            id: "cursor".to_string(),
            name: "Cursor".to_string(),
            protocol: AgentProtocol::Cli,
            binary: "cursor-agent".to_string(),
            binary_path: Some(bin.to_string_lossy().to_string()),
            available: true,
            status_text,
            version,
            models,
            supported_modes,
            supports_resume: false,
            supports_worktree: true,
            category: AgentCategory::Featured,
        })
    }

    async fn start_session(
        &self,
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
    ) -> Result<Box<dyn RunningAgentSession>, ProtocolError> {
        let bin = resolve_cli_bin(&self.binary_override, "cursor-agent").ok_or_else(|| {
            ProtocolError::Unavailable("`cursor-agent` executable not found".to_string())
        })?;
        let session = CliRunningSession::new(CliFlavor::Cursor, bin, config, event_tx);
        Ok(Box::new(session))
    }
}

struct CliTurnRuntime {
    native_thread_id: Option<String>,
    active_group: Option<ProcessGroupHandle>,
}

struct CliRunningSession {
    flavor: CliFlavor,
    bin: PathBuf,
    config: SessionLaunchConfig,
    event_tx: DriverEventTx,
    runtime: Arc<Mutex<CliTurnRuntime>>,
    turn_gate: Arc<Mutex<()>>,
    cancel_notify: Arc<Notify>,
    stopped: Arc<AtomicBool>,
}

impl CliRunningSession {
    fn new(
        flavor: CliFlavor,
        bin: PathBuf,
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
    ) -> Self {
        let initial_thread = config
            .resume_token
            .as_ref()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let _ = event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Idle,
            message: None,
        });
        Self {
            flavor,
            bin,
            config,
            event_tx,
            runtime: Arc::new(Mutex::new(CliTurnRuntime {
                native_thread_id: initial_thread,
                active_group: None,
            })),
            turn_gate: Arc::new(Mutex::new(())),
            cancel_notify: Arc::new(Notify::new()),
            stopped: Arc::new(AtomicBool::new(false)),
        }
    }
}

fn build_claude_args_and_stdin(
    config: &SessionLaunchConfig,
    native_thread_id: Option<&str>,
    prompt_text: &str,
    attachments: &[PromptAttachment],
) -> (Vec<String>, String) {
    let perm = match config.runtime_mode {
        RuntimeMode::ApprovalRequired => "default",
        RuntimeMode::AutoAcceptEdits => "acceptEdits",
        RuntimeMode::FullAccess => "bypassPermissions",
    };
    let mut args = vec![
        "-p".to_string(),
        "--verbose".to_string(),
        "--output-format".to_string(),
        "stream-json".to_string(),
        "--input-format".to_string(),
        "stream-json".to_string(),
        "--include-partial-messages".to_string(),
        "--permission-mode".to_string(),
        perm.to_string(),
    ];
    if perm == "bypassPermissions" {
        args.push("--allow-dangerously-skip-permissions".to_string());
    }
    if let Some(m) = config
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty() && *m != "default")
    {
        args.push("--model".to_string());
        args.push(m.to_string());
    }
    if let Some(eff) = config
        .effort
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty() && *e != "off")
    {
        args.push("--effort".to_string());
        args.push(eff.to_string());
    }
    if let Some(tid) = native_thread_id {
        args.push("--resume".to_string());
        args.push(tid.to_string());
    }
    if let Some(ref sp) = config.system_prompt {
        let trimmed = sp.trim();
        if !trimmed.is_empty() {
            args.push("--append-system-prompt".to_string());
            args.push(trimmed.to_string());
        }
    }
    if let Some(mcp) = config.mcp_server.as_ref().and_then(resolve_mcp_stdio) {
        let env_map: HashMap<String, String> = mcp.env.into_iter().collect();
        let mcp_cfg = json!({
            "mcpServers": {
                mcp.name: {
                    "command": mcp.command,
                    "args": mcp.args,
                    "env": env_map,
                }
            }
        });
        args.push("--mcp-config".to_string());
        args.push(mcp_cfg.to_string());
    }

    let mut content = Vec::new();
    if !prompt_text.is_empty() {
        content.push(json!({ "type": "text", "text": prompt_text }));
    }
    for att in attachments {
        if !att.mime_type.starts_with("image/") {
            continue;
        }
        let b64 = att.data.clone().or_else(|| {
            att.path
                .as_ref()
                .and_then(|p| std::fs::read(p).ok())
                .map(|b| base64::engine::general_purpose::STANDARD.encode(b))
        });
        if let Some(data) = b64 {
            content.push(json!({
                "type": "image",
                "source": {
                    "type": "base64",
                    "media_type": att.mime_type,
                    "data": data,
                }
            }));
        }
    }
    let payload = format!(
        "{}\n",
        json!({
            "type": "user",
            "message": {
                "role": "user",
                "content": content,
            }
        })
    );
    (args, payload)
}

fn build_codex_args(
    config: &SessionLaunchConfig,
    native_thread_id: Option<&str>,
    prompt_text: &str,
) -> Vec<String> {
    let mut args = vec!["exec".to_string()];
    if let Some(tid) = native_thread_id {
        args.push("resume".to_string());
        args.push(tid.to_string());
    }
    args.push("--json".to_string());
    args.push("--skip-git-repo-check".to_string());

    if let Some(m) = config
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty() && *m != "default")
    {
        args.push("-m".to_string());
        args.push(m.to_string());
    }
    if let Some(eff) = config
        .effort
        .as_deref()
        .map(str::trim)
        .filter(|e| !e.is_empty() && *e != "off")
    {
        let mapped = match eff {
            "minimal" => "low",
            "xhigh" | "max" => "high",
            other => other,
        };
        args.push("-c".to_string());
        args.push(format!("model_reasoning_effort=\"{mapped}\""));
    }
    match config.runtime_mode {
        RuntimeMode::FullAccess => {
            args.push("--dangerously-bypass-approvals-and-sandbox".to_string());
        }
        RuntimeMode::AutoAcceptEdits => {
            args.push("-s".to_string());
            args.push("workspace-write".to_string());
        }
        RuntimeMode::ApprovalRequired => {
            args.push("-s".to_string());
            args.push("read-only".to_string());
        }
    }

    if let Some(mcp) = config.mcp_server.as_ref().and_then(resolve_mcp_stdio) {
        let name = mcp.name;
        args.push("-c".to_string());
        args.push(format!(
            "mcp_servers.{name}.command={}",
            serde_json::to_string(&mcp.command).unwrap_or_default()
        ));
        args.push("-c".to_string());
        args.push(format!(
            "mcp_servers.{name}.args={}",
            serde_json::to_string(&mcp.args).unwrap_or_default()
        ));
        for (k, v) in mcp.env {
            args.push("-c".to_string());
            args.push(format!(
                "mcp_servers.{name}.env.{k}={}",
                serde_json::to_string(&v).unwrap_or_default()
            ));
        }
    }

    let final_prompt = match config.system_prompt.as_deref().map(str::trim) {
        Some(sp) if !sp.is_empty() && native_thread_id.is_none() => {
            format!("<system_instructions>\n{sp}\n</system_instructions>\n\n{prompt_text}")
        }
        _ => prompt_text.to_string(),
    };
    args.push(final_prompt);
    args
}

fn build_cursor_args(config: &SessionLaunchConfig, prompt_text: &str) -> Vec<String> {
    let mut args = vec![
        "-p".to_string(),
        "--output-format".to_string(),
        "stream-json".to_string(),
    ];
    if let Some(m) = config
        .model_id
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty() && *m != "default")
    {
        args.push("--model".to_string());
        args.push(m.to_string());
    }
    if config.runtime_mode == RuntimeMode::FullAccess {
        args.push("-f".to_string());
    }
    let final_prompt = match config.system_prompt.as_deref().map(str::trim) {
        Some(sp) if !sp.is_empty() => {
            format!("<system_instructions>\n{sp}\n</system_instructions>\n\n{prompt_text}")
        }
        _ => prompt_text.to_string(),
    };
    args.push(final_prompt);
    args
}

#[async_trait]
impl RunningAgentSession for CliRunningSession {
    async fn send_prompt(&self, input: PromptInput) -> Result<(), ProtocolError> {
        if self.stopped.load(Ordering::SeqCst) {
            return Err(ProtocolError::Stopped);
        }

        // If `steer` is requested while an active CLI child is running, interrupt it so
        // the resumed thread picks up the steering prompt immediately.
        if input.steer && self.turn_gate.try_lock().is_err() {
            if let Some(ref g) = self.runtime.lock().await.active_group {
                g.sigterm_group();
            }
            self.cancel_notify.notify_waiters();
        }

        let turn_gate = self.turn_gate.clone();
        let runtime = self.runtime.clone();
        let cancel_notify = self.cancel_notify.clone();
        let stopped = self.stopped.clone();
        let flavor = self.flavor;
        let bin = self.bin.clone();
        let config = self.config.clone();
        let event_tx = self.event_tx.clone();

        tokio::spawn(async move {
            let _guard = turn_gate.lock().await;
            if stopped.load(Ordering::SeqCst) {
                return;
            }

            let native_tid = runtime.lock().await.native_thread_id.clone();
            let (args, stdin_payload) = match flavor {
                CliFlavor::Claude => {
                    let (a, s) = build_claude_args_and_stdin(
                        &config,
                        native_tid.as_deref(),
                        &input.text,
                        &input.attachments,
                    );
                    (a, Some(s))
                }
                CliFlavor::Codex => (
                    build_codex_args(&config, native_tid.as_deref(), &input.text),
                    None,
                ),
                CliFlavor::Cursor => (build_cursor_args(&config, &input.text), None),
            };

            let env = build_child_env(&config.env, &[]);
            tokio::fs::create_dir_all(&config.cwd).await.ok();
            let mut tracker = TurnStreamTracker::new(
                config.session_id.clone(),
                Some(input.turn_id.clone()),
                event_tx.clone(),
            );

            let mut spawned = match spawn_supervised_process(&bin, &args, &config.cwd, &env) {
                Ok(s) => s,
                Err(e) => {
                    tracker.fail_turn(e.to_string(), true);
                    return;
                }
            };

            {
                let mut rt = runtime.lock().await;
                rt.active_group = Some(spawned.group.clone());
            }

            if let Some(payload) = stdin_payload {
                let _ = spawned.stdin.write_all(payload.as_bytes()).await;
                let _ = spawned.stdin.shutdown().await;
            }
            drop(spawned.stdin);

            let stderr_buf = Arc::new(Mutex::new(String::new()));
            let stderr_clone = stderr_buf.clone();
            let mut stderr = spawned.stderr;
            tokio::spawn(async move {
                let mut r = BufReader::new(&mut stderr);
                let mut sc = Vec::with_capacity(1024);
                while let Ok(Some(line)) = read_next_lf_line(&mut r, &mut sc).await {
                    let mut g = stderr_clone.lock().await;
                    if g.len() < 6000 {
                        g.push_str(&line);
                        g.push('\n');
                    }
                }
            });

            let mut reader = BufReader::new(&mut spawned.stdout);
            let mut scratch = Vec::with_capacity(8192);
            let mut codex_cumulative_text = String::new();
            let mut turn_error: Option<String> = None;
            let mut cancelled = false;

            loop {
                let next_line = tokio::select! {
                    res = read_next_lf_line(&mut reader, &mut scratch) => res,
                    _ = cancel_notify.notified() => {
                        cancelled = true;
                        spawned.group.terminate_gracefully(Duration::from_millis(300)).await;
                        break;
                    }
                };

                let Ok(Some(line)) = next_line else {
                    break;
                };
                let Ok(rec) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };

                match flavor {
                    CliFlavor::Claude => {
                        if let Some(sid) = rec
                            .get("session_id")
                            .and_then(Value::as_str)
                            .filter(|s| !s.is_empty())
                        {
                            let mut rt = runtime.lock().await;
                            if rt.native_thread_id.as_deref() != Some(sid) {
                                rt.native_thread_id = Some(sid.to_string());
                                let _ = event_tx.send(DriverEvent::ResumeToken {
                                    token: sid.to_string(),
                                });
                            }
                        }
                        let rtype = rec.get("type").and_then(Value::as_str).unwrap_or("");
                        if rtype == "stream_event" {
                            if rec.pointer("/event/type").and_then(Value::as_str)
                                == Some("content_block_delta")
                            {
                                let dtype = rec
                                    .pointer("/event/delta/type")
                                    .and_then(Value::as_str)
                                    .unwrap_or("");
                                if dtype == "text_delta" {
                                    if let Some(t) =
                                        rec.pointer("/event/delta/text").and_then(Value::as_str)
                                    {
                                        tracker.push_text_delta(t);
                                    }
                                } else if dtype == "thinking_delta" {
                                    if let Some(th) = rec
                                        .pointer("/event/delta/thinking")
                                        .and_then(Value::as_str)
                                    {
                                        tracker.push_thinking_delta(th);
                                    }
                                }
                            }
                        } else if rtype == "assistant" {
                            if let Some(arr) =
                                rec.pointer("/message/content").and_then(Value::as_array)
                            {
                                for b in arr {
                                    let btype =
                                        b.get("type").and_then(Value::as_str).unwrap_or("");
                                    if btype == "tool_use" {
                                        if let (Some(id), Some(name)) = (
                                            b.get("id").and_then(Value::as_str),
                                            b.get("name").and_then(Value::as_str),
                                        ) {
                                            tracker.start_tool_call(
                                                id,
                                                name,
                                                b.get("input").cloned(),
                                            );
                                        }
                                    } else if btype == "thinking" && !tracker.has_emitted_thinking()
                                    {
                                        if let Some(th) =
                                            b.get("thinking").and_then(Value::as_str)
                                        {
                                            tracker.push_thinking_delta(th);
                                        }
                                    } else if btype == "text" && !tracker.has_emitted_text() {
                                        if let Some(t) = b.get("text").and_then(Value::as_str) {
                                            tracker.push_text_delta(t);
                                        }
                                    }
                                }
                            }
                        } else if rtype == "user" {
                            if let Some(arr) =
                                rec.pointer("/message/content").and_then(Value::as_array)
                            {
                                for b in arr {
                                    if b.get("type").and_then(Value::as_str) == Some("tool_result")
                                    {
                                        if let Some(tid) =
                                            b.get("tool_use_id").and_then(Value::as_str)
                                        {
                                            let is_err = b
                                                .get("is_error")
                                                .and_then(Value::as_bool)
                                                .unwrap_or(false);
                                            let out = b.get("content").map(|c| {
                                                c.as_str()
                                                    .map(ToString::to_string)
                                                    .unwrap_or_else(|| c.to_string())
                                            });
                                            tracker.update_tool_call(
                                                tid,
                                                "tool",
                                                if is_err {
                                                    ToolStatus::Error
                                                } else {
                                                    ToolStatus::Completed
                                                },
                                                out,
                                            );
                                        }
                                    }
                                }
                            }
                        } else if rtype == "result" {
                            let in_tok = rec
                                .pointer("/usage/input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let out_tok = rec
                                .pointer("/usage/output_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let cache_tok = rec
                                .pointer("/usage/cache_read_input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let cost = rec
                                .get("total_cost_usd")
                                .and_then(Value::as_f64)
                                .unwrap_or(0.0);
                            tracker.set_turn_usage(UsageStats {
                                input_tokens: in_tok,
                                output_tokens: out_tok,
                                cache_read_tokens: cache_tok,
                                cost_usd: cost,
                            });
                            let is_err = rec
                                .get("is_error")
                                .and_then(Value::as_bool)
                                .unwrap_or(false);
                            if is_err {
                                turn_error = Some(
                                    rec.get("result")
                                        .and_then(Value::as_str)
                                        .unwrap_or("Claude Code turn failed")
                                        .to_string(),
                                );
                            } else if !tracker.has_emitted_text() {
                                if let Some(r_str) = rec.get("result").and_then(Value::as_str) {
                                    tracker.push_text_delta(r_str);
                                }
                            }
                        }
                    }
                    CliFlavor::Codex => {
                        let rtype = rec.get("type").and_then(Value::as_str).unwrap_or("");
                        if rtype == "thread.started" {
                            if let Some(tid) = rec
                                .get("thread_id")
                                .and_then(Value::as_str)
                                .filter(|s| !s.is_empty())
                            {
                                let mut rt = runtime.lock().await;
                                rt.native_thread_id = Some(tid.to_string());
                                let _ = event_tx.send(DriverEvent::ResumeToken {
                                    token: tid.to_string(),
                                });
                            }
                        } else if matches!(
                            rtype,
                            "item.started" | "item.updated" | "item.completed"
                        ) {
                            if let Some(item) = rec.get("item") {
                                let itype =
                                    item.get("type").and_then(Value::as_str).unwrap_or("");
                                let iid = item
                                    .get("id")
                                    .and_then(Value::as_str)
                                    .unwrap_or("codex_item");
                                if itype == "reasoning" && rtype == "item.completed" {
                                    if let Some(t) = item.get("text").and_then(Value::as_str) {
                                        tracker.push_thinking_delta(t);
                                    }
                                } else if itype == "agent_message" {
                                    if let Some(full) = item.get("text").and_then(Value::as_str) {
                                        let delta = if let Some(rest) =
                                            full.strip_prefix(&codex_cumulative_text)
                                        {
                                            rest.to_string()
                                        } else {
                                            full.to_string()
                                        };
                                        codex_cumulative_text = full.to_string();
                                        tracker.push_text_delta(&delta);
                                    }
                                } else if itype == "command_execution" {
                                    let cmd_str =
                                        item.get("command").and_then(Value::as_str).unwrap_or("");
                                    tracker.start_tool_call(
                                        iid,
                                        "bash",
                                        Some(json!({ "command": cmd_str })),
                                    );
                                    if rtype == "item.completed" {
                                        let code = item
                                            .get("exit_code")
                                            .and_then(Value::as_i64)
                                            .unwrap_or(0);
                                        let out = item
                                            .get("aggregated_output")
                                            .and_then(Value::as_str)
                                            .map(ToString::to_string);
                                        tracker.update_tool_call(
                                            iid,
                                            "bash",
                                            if code == 0 {
                                                ToolStatus::Completed
                                            } else {
                                                ToolStatus::Error
                                            },
                                            out,
                                        );
                                    }
                                } else if itype == "file_change" {
                                    tracker.start_tool_call(iid, "edit_file", item.get("changes").cloned());
                                    if rtype == "item.completed" {
                                        tracker.update_tool_call(
                                            iid,
                                            "edit_file",
                                            ToolStatus::Completed,
                                            None,
                                        );
                                    }
                                } else if itype == "mcp_tool_call" {
                                    let tname =
                                        item.get("tool").and_then(Value::as_str).unwrap_or("mcp");
                                    tracker.start_tool_call(
                                        iid,
                                        tname,
                                        item.get("arguments").cloned(),
                                    );
                                    if rtype == "item.completed" {
                                        let is_err = item.get("error").is_some();
                                        let out = item
                                            .get("error")
                                            .or_else(|| item.get("result"))
                                            .map(|v| v.to_string());
                                        tracker.update_tool_call(
                                            iid,
                                            tname,
                                            if is_err {
                                                ToolStatus::Error
                                            } else {
                                                ToolStatus::Completed
                                            },
                                            out,
                                        );
                                    }
                                }
                            }
                        } else if rtype == "turn.completed" {
                            let input_tok = rec
                                .pointer("/usage/input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let cached_tok = rec
                                .pointer("/usage/cached_input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let output_tok = rec
                                .pointer("/usage/output_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            tracker.set_turn_usage(UsageStats {
                                input_tokens: input_tok.saturating_sub(cached_tok),
                                output_tokens: output_tok,
                                cache_read_tokens: cached_tok.min(input_tok),
                                cost_usd: 0.0,
                            });
                        } else if rtype == "turn.failed" || rtype == "error" {
                            let msg = rec
                                .pointer("/error/message")
                                .or_else(|| rec.get("message"))
                                .and_then(Value::as_str)
                                .unwrap_or("Codex turn failed")
                                .to_string();
                            turn_error = Some(msg);
                        }
                    }
                    CliFlavor::Cursor => {
                        let rtype = rec.get("type").and_then(Value::as_str).unwrap_or("");
                        if rtype == "assistant" {
                            if let Some(arr) =
                                rec.pointer("/message/content").and_then(Value::as_array)
                            {
                                for b in arr {
                                    if b.get("type").and_then(Value::as_str) == Some("text") {
                                        if let Some(t) = b.get("text").and_then(Value::as_str) {
                                            tracker.push_text_delta(t);
                                        }
                                    }
                                }
                            }
                        } else if rtype == "tool_call" {
                            if let Some(cid) = rec.get("call_id").and_then(Value::as_str) {
                                let sub = rec.get("subtype").and_then(Value::as_str).unwrap_or("");
                                let tname =
                                    rec.get("name").and_then(Value::as_str).unwrap_or("tool");
                                if sub == "started" {
                                    tracker.start_tool_call(cid, tname, rec.get("args").cloned());
                                } else if sub == "completed" {
                                    let is_err = rec
                                        .get("is_error")
                                        .and_then(Value::as_bool)
                                        .unwrap_or(false);
                                    let out = rec
                                        .get("output")
                                        .and_then(Value::as_str)
                                        .map(ToString::to_string);
                                    tracker.update_tool_call(
                                        cid,
                                        tname,
                                        if is_err {
                                            ToolStatus::Error
                                        } else {
                                            ToolStatus::Completed
                                        },
                                        out,
                                    );
                                }
                            }
                        } else if rtype == "result" {
                            let in_tok = rec
                                .pointer("/usage/inputTokens")
                                .or_else(|| rec.pointer("/usage/input_tokens"))
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let out_tok = rec
                                .pointer("/usage/outputTokens")
                                .or_else(|| rec.pointer("/usage/output_tokens"))
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            let cache_tok = rec
                                .pointer("/usage/cacheReadTokens")
                                .or_else(|| rec.pointer("/usage/cache_read_input_tokens"))
                                .and_then(Value::as_u64)
                                .unwrap_or(0);
                            tracker.set_turn_usage(UsageStats {
                                input_tokens: in_tok,
                                output_tokens: out_tok,
                                cache_read_tokens: cache_tok,
                                cost_usd: 0.0,
                            });
                        }
                    }
                }
            }

            let exit_status = spawned.child.wait().await;
            spawned.group.mark_reaped();
            runtime.lock().await.active_group = None;

            if cancelled || stopped.load(Ordering::SeqCst) {
                tracker.abort_turn(Some("Cancelled".to_string()));
                return;
            }

            if let Some(err) = turn_error {
                tracker.fail_turn(err, false);
                return;
            }

            let exit_code = exit_status.ok().and_then(|s| s.code()).unwrap_or(1);
            if exit_code != 0 && !tracker.has_emitted_text() {
                let stderr_tail = stderr_buf.lock().await.trim().to_string();
                let msg = if stderr_tail.is_empty() {
                    format!("CLI exited with code {exit_code}")
                } else {
                    stderr_tail
                };
                tracker.fail_turn(msg, false);
            } else {
                tracker.complete_turn();
            }
        });

        Ok(())
    }

    async fn resolve_approval(
        &self,
        approval_id: &str,
        _decision: ApprovalDecision,
        _reason: Option<String>,
    ) -> Result<(), ProtocolError> {
        Err(ProtocolError::ApprovalNotFound(approval_id.to_string()))
    }

    async fn stop(&self, force: bool) -> Result<(), ProtocolError> {
        if force {
            self.stopped.store(true, Ordering::SeqCst);
        }
        self.cancel_notify.notify_waiters();
        let active_group = self.runtime.lock().await.active_group.take();
        if let Some(g) = active_group {
            g.terminate_gracefully(Duration::from_millis(400)).await;
        }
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
