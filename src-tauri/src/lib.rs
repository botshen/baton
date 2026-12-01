use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpStream;
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Notify;

const DEFAULT_DAEMON_PORT: u16 = 19420;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DaemonInfoPayload {
    pub url: String,
    pub ws_url: String,
    pub port: u16,
    pub healthy: bool,
    pub managed_by_shell: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStatusPayload {
    pub ok: bool,
    pub active: bool,
    pub listening: bool,
    pub available: bool,
    pub has_input_device: bool,
    pub device: String,
    pub locale: String,
    pub rms: f64,
    pub level: f64,
    pub partial_text: String,
    pub final_text: String,
    pub text: String,
    pub mic_permission: String,
    pub speech_permission: String,
    pub speech_available: bool,
    pub supports_on_device: bool,
    pub error: Option<String>,
}

impl Default for VoiceStatusPayload {
    fn default() -> Self {
        Self {
            ok: true,
            active: false,
            listening: false,
            available: false,
            has_input_device: false,
            device: String::new(),
            locale: "zh-CN".to_string(),
            rms: 0.0,
            level: 0.0,
            partial_text: String::new(),
            final_text: String::new(),
            text: String::new(),
            mic_permission: "notDetermined".to_string(),
            speech_permission: "notDetermined".to_string(),
            speech_available: true,
            supports_on_device: true,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VoiceStreamEvent {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub rms: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub partial: bool,
    pub is_final: bool,
    pub active: bool,
}

struct ActiveVoiceSession {
    session_seq: u64,
    stdin: Option<ChildStdin>,
    child: Option<Child>,
    done_notify: Arc<Notify>,
}

struct DaemonControl {
    healthy: bool,
    managed_by_shell: bool,
    spawning: bool,
    child: Option< std::process::Child >,
}

pub struct ShellState {
    pub enriched_path: String,
    pub daemon_port: u16,
    pub daemon_url: String,
    pub daemon_ws_url: String,
    daemon: Mutex<DaemonControl>,
    voice_status: Mutex<VoiceStatusPayload>,
    voice_checked_once: Mutex<bool>,
    active_voice: Mutex<Option<ActiveVoiceSession>>,
    voice_seq: AtomicU64,
}

impl ShellState {
    pub fn new(enriched_path: String) -> Self {
        let port = std::env::var("BATON_PORT")
            .ok()
            .and_then(|v| v.parse::<u16>().ok())
            .unwrap_or(DEFAULT_DAEMON_PORT);

        let daemon_url = std::env::var("BATON_DAEMON_URL")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| format!("http://127.0.0.1:{}", port));

        let daemon_ws_url = if let Some(rest) = daemon_url.strip_prefix("https://") {
            format!("wss://{}/api/v1/ws", rest.trim_end_matches('/'))
        } else if let Some(rest) = daemon_url.strip_prefix("http://") {
            format!("ws://{}/api/v1/ws", rest.trim_end_matches('/'))
        } else {
            format!("ws://127.0.0.1:{}/api/v1/ws", port)
        };

        Self {
            enriched_path,
            daemon_port: port,
            daemon_url,
            daemon_ws_url,
            daemon: Mutex::new(DaemonControl {
                healthy: false,
                managed_by_shell: false,
                spawning: false,
                child: None,
            }),
            voice_status: Mutex::new(VoiceStatusPayload::default()),
            voice_checked_once: Mutex::new(false),
            active_voice: Mutex::new(None),
            voice_seq: AtomicU64::new(1),
        }
    }

    pub fn shutdown_children(&self) {
        if let Ok(mut guard) = self.active_voice.lock() {
            if let Some(mut active) = guard.take() {
                drop(active.stdin.take());
                if let Some(mut child) = active.child.take() {
                    let _ = child.start_kill();
                }
            }
        }
        if let Ok(mut daemon) = self.daemon.lock() {
            if daemon.managed_by_shell {
                if let Some(mut child) = daemon.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
            }
        }
    }
}

/// Enrich macOS GUI PATH so spawned daemons and CLI coding agents (`agy`, `pi`, `node`, `claude`, `codex`)
/// resolve identically whether launched from Terminal or Finder (`Baton.app`).
pub fn enrich_gui_path() -> String {
    let home = std::env::var("HOME").unwrap_or_else(|_| "/Users/bot".to_string());
    let current_path = std::env::var("PATH").unwrap_or_default();

    // Query login zsh PATH with a strict 2.5s timeout so a slow shell profile never blocks launch
    let shell_path = {
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let out = std::process::Command::new("/bin/zsh")
                .args(["-lic", "printf \"%s\" \"$PATH\""])
                .stdin(Stdio::null())
                .stderr(Stdio::null())
                .output();
            if let Ok(output) = out {
                if output.status.success() {
                    let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
                    let _ = tx.send(s);
                }
            }
        });
        rx.recv_timeout(Duration::from_millis(2500)).unwrap_or_default()
    };

    let mut ordered: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();

    let mut push_dir = |dir: String| {
        let trimmed = dir.trim();
        if trimmed.is_empty() {
            return;
        }
        if seen.insert(trimmed.to_string()) {
            ordered.push(trimmed.to_string());
        }
    };

    for entry in shell_path.split(':') {
        push_dir(entry.to_string());
    }

    let fixed_candidates = [
        "/Users/bot/.local/bin".to_string(),
        "/Users/bot/.node_modules/bin".to_string(),
        format!("{}/.local/bin", home),
        format!("{}/.node_modules/bin", home),
        "/opt/homebrew/bin".to_string(),
        "/opt/homebrew/sbin".to_string(),
        "/usr/local/bin".to_string(),
        format!("{}/.cargo/bin", home),
        format!("{}/.bun/bin", home),
        format!("{}/.local/share/fnm/aliases/default/bin", home),
    ];
    for candidate in fixed_candidates {
        push_dir(candidate);
    }

    // Scan fnm & nvm node bin directories if present so `#!/usr/bin/env node` always resolves
    let nvm_versions = Path::new(&home).join(".nvm/versions/node");
    if let Ok(entries) = std::fs::read_dir(&nvm_versions) {
        let mut bins: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path().join("bin"))
            .filter(|p| p.is_dir())
            .collect();
        bins.sort();
        bins.reverse();
        for bin in bins {
            push_dir(bin.to_string_lossy().to_string());
        }
    }

    for entry in current_path.split(':') {
        push_dir(entry.to_string());
    }

    for sys in ["/usr/bin", "/bin", "/usr/sbin", "/sbin"] {
        push_dir(sys.to_string());
    }

    ordered.join(":")
}

fn find_executable_in_path(binary_name: &str, path_env: &str) -> Option<PathBuf> {
    for dir in path_env.split(':') {
        if dir.is_empty() {
            continue;
        }
        let candidate = Path::new(dir).join(binary_name);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn find_voice_binary(app: Option<&AppHandle>, enriched_path: &str) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("BATON_VOICE_BIN") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }

    if let Some(handle) = app {
        if let Ok(res_dir) = handle.path().resource_dir() {
            for rel in ["bin/baton-voice", "baton-voice", "../macos-helper/bin/baton-voice"] {
                let candidate = res_dir.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            for rel in [
                "baton-voice",
                "../Resources/bin/baton-voice",
                "../../macos-helper/bin/baton-voice",
                "../../../macos-helper/bin/baton-voice",
            ] {
                let candidate = parent.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    let workspace_helper = PathBuf::from("/Users/bot/code/baton/macos-helper/bin/baton-voice");
    if workspace_helper.is_file() {
        return Some(workspace_helper);
    }

    let manifest_rel = Path::new(env!("CARGO_MANIFEST_DIR")).join("../macos-helper/bin/baton-voice");
    if manifest_rel.is_file() {
        return Some(manifest_rel);
    }

    find_executable_in_path("baton-voice", enriched_path)
}

pub fn find_daemon_binary(app: Option<&AppHandle>, enriched_path: &str) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("BATON_DAEMON_BIN") {
        let p = PathBuf::from(explicit);
        if p.is_file() {
            return Some(p);
        }
    }

    if let Some(handle) = app {
        if let Ok(res_dir) = handle.path().resource_dir() {
            for rel in ["bin/baton-daemon", "baton-daemon"] {
                let candidate = res_dir.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() {
            for rel in [
                "baton-daemon",
                "../Resources/bin/baton-daemon",
                "../../../target/release/baton-daemon",
                "../../../target/debug/baton-daemon",
            ] {
                let candidate = parent.join(rel);
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }

    for fixed in [
        "/Users/bot/code/baton/target/release/baton-daemon",
        "/Users/bot/code/baton/target/debug/baton-daemon",
    ] {
        let p = PathBuf::from(fixed);
        if p.is_file() {
            return Some(p);
        }
    }

    let manifest_dir = Path::new(env!("CARGO_MANIFEST_DIR"));
    for rel in ["../target/release/baton-daemon", "../target/debug/baton-daemon"] {
        let p = manifest_dir.join(rel);
        if p.is_file() {
            return Some(p);
        }
    }

    find_executable_in_path("baton-daemon", enriched_path)
}

pub async fn check_daemon_health(port: u16) -> bool {
    let addr = format!("127.0.0.1:{}", port);
    let connect_fut = TcpStream::connect(&addr);
    let mut stream = match tokio::time::timeout(Duration::from_millis(600), connect_fut).await {
        Ok(Ok(s)) => s,
        _ => return false,
    };

    let req = format!(
        "GET /api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
        port
    );
    if tokio::time::timeout(Duration::from_millis(500), stream.write_all(req.as_bytes()))
        .await
        .is_err()
    {
        return false;
    }

    let mut buf = [0u8; 256];
    match tokio::time::timeout(Duration::from_millis(600), stream.read(&mut buf)).await {
        Ok(Ok(n)) if n > 0 => {
            let head = String::from_utf8_lossy(&buf[..n]);
            head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200")
        }
        _ => false,
    }
}

async fn ensure_daemon_running(app: &AppHandle, state: &Arc<ShellState>) -> DaemonInfoPayload {
    if check_daemon_health(state.daemon_port).await {
        let managed = {
            let mut guard = state.daemon.lock().unwrap();
            guard.healthy = true;
            guard.managed_by_shell
        };
        return DaemonInfoPayload {
            url: state.daemon_url.clone(),
            ws_url: state.daemon_ws_url.clone(),
            port: state.daemon_port,
            healthy: true,
            managed_by_shell: managed,
        };
    }

    let should_spawn = {
        let mut guard = state.daemon.lock().unwrap();
        // Reap exited child if any
        if let Some(child) = guard.child.as_mut() {
            if let Ok(Some(_)) = child.try_wait() {
                guard.child = None;
                guard.managed_by_shell = false;
            }
        }
        if guard.spawning || guard.child.is_some() {
            false
        } else {
            guard.spawning = true;
            true
        }
    };

    if should_spawn {
        if let Some(daemon_bin) = find_daemon_binary(Some(app), &state.enriched_path) {
            let mut cmd = std::process::Command::new(&daemon_bin);
            cmd.env("PATH", &state.enriched_path)
                .env("BATON_PORT", state.daemon_port.to_string())
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::inherit());

            if let Some(voice_bin) = find_voice_binary(Some(app), &state.enriched_path) {
                cmd.env("BATON_VOICE_BIN", voice_bin);
            }

            match cmd.spawn() {
                Ok(child) => {
                    let mut guard = state.daemon.lock().unwrap();
                    guard.child = Some(child);
                    guard.managed_by_shell = true;
                    guard.spawning = false;
                }
                Err(_) => {
                    let mut guard = state.daemon.lock().unwrap();
                    guard.spawning = false;
                }
            }

            // Wait up to 4s for freshly spawned daemon to listen on /api/v1/health
            for _ in 0..20 {
                tokio::time::sleep(Duration::from_millis(200)).await;
                if check_daemon_health(state.daemon_port).await {
                    break;
                }
            }
        } else {
            let mut guard = state.daemon.lock().unwrap();
            guard.spawning = false;
        }
    }

    let healthy = check_daemon_health(state.daemon_port).await;
    let managed = {
        let mut guard = state.daemon.lock().unwrap();
        guard.healthy = healthy;
        guard.managed_by_shell
    };

    let payload = DaemonInfoPayload {
        url: state.daemon_url.clone(),
        ws_url: state.daemon_ws_url.clone(),
        port: state.daemon_port,
        healthy,
        managed_by_shell: managed,
    };
    let _ = app.emit("baton://daemon-status", &payload);
    payload
}

pub fn apply_voice_ndjson_line(
    line: &str,
    status: &mut VoiceStatusPayload,
) -> Option<VoiceStreamEvent> {
    let val: serde_json::Value = serde_json::from_str(line.trim()).ok()?;
    let event_type = val.get("type")?.as_str()?.to_string();

    match event_type.as_str() {
        "ready" => {
            let device = val
                .get("device")
                .and_then(|v| v.as_str())
                .unwrap_or("Default Microphone")
                .to_string();
            status.ok = true;
            status.available = true;
            status.has_input_device = true;
            status.active = true;
            status.listening = true;
            status.device = device.clone();
            status.error = None;
            Some(VoiceStreamEvent {
                event_type,
                device: Some(device),
                rms: None,
                level: None,
                text: None,
                message: None,
                partial: false,
                is_final: false,
                active: true,
            })
        }
        "level" => {
            let rms = val
                .get("rms")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0)
                .clamp(0.0, 1.0);
            status.rms = rms;
            status.level = rms;
            Some(VoiceStreamEvent {
                event_type,
                device: None,
                rms: Some(rms),
                level: Some(rms),
                text: None,
                message: None,
                partial: false,
                is_final: false,
                active: status.active,
            })
        }
        "partial" => {
            let text = val
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            status.partial_text = text.clone();
            status.text = text.clone();
            Some(VoiceStreamEvent {
                event_type,
                device: None,
                rms: None,
                level: None,
                text: Some(text),
                message: None,
                partial: true,
                is_final: false,
                active: true,
            })
        }
        "final" => {
            let text = val
                .get("text")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            status.final_text = text.clone();
            status.text = text.clone();
            status.active = false;
            status.listening = false;
            status.rms = 0.0;
            status.level = 0.0;
            Some(VoiceStreamEvent {
                event_type,
                device: None,
                rms: Some(0.0),
                level: Some(0.0),
                text: Some(text),
                message: None,
                partial: false,
                is_final: true,
                active: false,
            })
        }
        "error" => {
            let message = val
                .get("message")
                .and_then(|v| v.as_str())
                .unwrap_or("Voice helper error")
                .to_string();
            status.ok = false;
            status.active = false;
            status.listening = false;
            status.rms = 0.0;
            status.level = 0.0;
            status.error = Some(message.clone());
            Some(VoiceStreamEvent {
                event_type,
                device: None,
                rms: None,
                level: None,
                text: None,
                message: Some(message),
                partial: false,
                is_final: false,
                active: false,
            })
        }
        _ => None,
    }
}

async fn refresh_voice_hardware_check(app: &AppHandle, state: &Arc<ShellState>) {
    let Some(voice_bin) = find_voice_binary(Some(app), &state.enriched_path) else {
        let mut st = state.voice_status.lock().unwrap();
        st.ok = false;
        st.available = false;
        st.error = Some("baton-voice helper binary not found".to_string());
        return;
    };

    let out = Command::new(&voice_bin)
        .arg("--check")
        .env("PATH", &state.enriched_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .output()
        .await;

    if let Ok(output) = out {
        let text = String::from_utf8_lossy(&output.stdout);
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(text.trim()) {
            let mut st = state.voice_status.lock().unwrap();
            st.ok = val.get("ok").and_then(|v| v.as_bool()).unwrap_or(true);
            st.available = val
                .get("available")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            st.has_input_device = val
                .get("hasInputDevice")
                .and_then(|v| v.as_bool())
                .unwrap_or(st.available);
            if let Some(dev) = val.get("device").and_then(|v| v.as_str()) {
                st.device = dev.to_string();
            }
            if let Some(loc) = val.get("locale").and_then(|v| v.as_str()) {
                st.locale = loc.to_string();
            }
            if let Some(mp) = val.get("micPermission").and_then(|v| v.as_str()) {
                st.mic_permission = mp.to_string();
            }
            if let Some(sp) = val.get("speechPermission").and_then(|v| v.as_str()) {
                st.speech_permission = sp.to_string();
            }
            if let Some(sa) = val.get("speechAvailable").and_then(|v| v.as_bool()) {
                st.speech_available = sa;
            }
            if let Some(od) = val.get("supportsOnDevice").and_then(|v| v.as_bool()) {
                st.supports_on_device = od;
            }
            *state.voice_checked_once.lock().unwrap() = true;
        }
    }
}

async fn stop_active_voice_internal(state: &Arc<ShellState>) -> VoiceStatusPayload {
    let extracted = {
        let mut guard = state.active_voice.lock().unwrap();
        guard.as_mut().map(|s| (s.stdin.take(), s.done_notify.clone()))
    };

    if let Some((maybe_stdin, done_notify)) = extracted {
        let notified = done_notify.notified();
        if let Some(mut stdin) = maybe_stdin {
            let _ = stdin.write_all(b"stop\n").await;
            let _ = stdin.flush().await;
            drop(stdin);
        }

        if tokio::time::timeout(Duration::from_millis(750), notified)
            .await
            .is_err()
        {
            let maybe_child = {
                let mut guard = state.active_voice.lock().unwrap();
                guard.take().and_then(|mut s| s.child.take())
            };
            if let Some(mut child) = maybe_child {
                let _ = child.kill().await;
            }
        }
    }

    let mut st = state.voice_status.lock().unwrap();
    st.active = false;
    st.listening = false;
    st.rms = 0.0;
    st.level = 0.0;
    st.clone()
}

#[tauri::command]
async fn daemon_info(
    app: AppHandle,
    state: State<'_, Arc<ShellState>>,
) -> Result<DaemonInfoPayload, String> {
    Ok(ensure_daemon_running(&app, state.inner()).await)
}

#[tauri::command]
async fn pick_folder(initial_path: Option<String>) -> Result<Option<String>, String> {
    if std::env::var("BATON_FOLDER_PICKER").ok().as_deref() == Some("osascript") {
        return pick_folder_osascript(initial_path).await;
    }

    let mut dialog = rfd::AsyncFileDialog::new().set_title("Select Workspace Folder");
    if let Some(ref init) = initial_path {
        let p = Path::new(init);
        if p.is_dir() {
            dialog = dialog.set_directory(p);
        }
    }

    match dialog.pick_folder().await {
        Some(folder) => Ok(Some(folder.path().to_string_lossy().to_string())),
        None => Ok(None),
    }
}

async fn pick_folder_osascript(initial_path: Option<String>) -> Result<Option<String>, String> {
    let script = if let Some(init) = initial_path.filter(|p| Path::new(p).is_dir()) {
        let escaped = init.replace('\\', "\\\\").replace('"', "\\\"");
        format!(
            "POSIX path of (choose folder with prompt \"Select Workspace Folder\" default location (POSIX file \"{}\"))",
            escaped
        )
    } else {
        "POSIX path of (choose folder with prompt \"Select Workspace Folder\")".to_string()
    };

    let out = Command::new("/usr/bin/osascript")
        .args(["-e", &script])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .output()
        .await
        .map_err(|e| format!("Failed to invoke macOS folder chooser: {}", e))?;

    if !out.status.success() {
        // User cancelled (-128)
        return Ok(None);
    }

    let chosen = String::from_utf8_lossy(&out.stdout)
        .trim()
        .trim_end_matches('/')
        .to_string();
    if chosen.is_empty() {
        Ok(None)
    } else {
        Ok(Some(chosen))
    }
}

#[tauri::command]
async fn voice_start(
    app: AppHandle,
    state: State<'_, Arc<ShellState>>,
    locale: Option<String>,
) -> Result<VoiceStatusPayload, String> {
    let shell = state.inner().clone();

    // Stop any previous active session cleanly before starting a fresh tap
    let has_running = shell.active_voice.lock().unwrap().is_some();
    if has_running {
        let _ = stop_active_voice_internal(&shell).await;
    }

    let voice_bin = find_voice_binary(Some(&app), &shell.enriched_path)
        .ok_or_else(|| "baton-voice helper binary not found in macos-helper/bin or app bundle".to_string())?;

    let chosen_locale = locale
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "zh-CN".to_string());

    {
        let mut st = shell.voice_status.lock().unwrap();
        st.ok = true;
        st.active = true;
        st.listening = true;
        st.locale = chosen_locale.clone();
        st.rms = 0.0;
        st.level = 0.0;
        st.partial_text.clear();
        st.final_text.clear();
        st.text.clear();
        st.error = None;
    }

    let mut child = Command::new(&voice_bin)
        .args(["--locale", &chosen_locale])
        .env("PATH", &shell.enriched_path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true)
        .spawn()
        .map_err(|e| format!("Failed to start baton-voice: {}", e))?;

    let stdin = child.stdin.take();
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Failed to capture baton-voice stdout".to_string())?;

    let seq = shell.voice_seq.fetch_add(1, Ordering::SeqCst);
    let done_notify = Arc::new(Notify::new());

    {
        let mut guard = shell.active_voice.lock().unwrap();
        *guard = Some(ActiveVoiceSession {
            session_seq: seq,
            stdin,
            child: Some(child),
            done_notify: done_notify.clone(),
        });
    }

    let app_clone = app.clone();
    let shell_clone = shell.clone();
    tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let maybe_evt = {
                let mut st = shell_clone.voice_status.lock().unwrap();
                apply_voice_ndjson_line(&line, &mut st)
            };
            if let Some(evt) = maybe_evt {
                let _ = app_clone.emit("baton://voice-event", &evt);
            }
        }

        let maybe_child = {
            let mut st = shell_clone.voice_status.lock().unwrap();
            st.active = false;
            st.listening = false;
            st.rms = 0.0;
            st.level = 0.0;

            let mut guard = shell_clone.active_voice.lock().unwrap();
            if guard.as_ref().map(|s| s.session_seq) == Some(seq) {
                guard.take().and_then(|mut s| s.child.take())
            } else {
                None
            }
        };
        if let Some(mut c) = maybe_child {
            let _ = c.wait().await;
        }
        done_notify.notify_waiters();
    });

    // Give AVAudioEngine ~80ms to emit `ready` with the hardware microphone name
    tokio::time::sleep(Duration::from_millis(80)).await;

    let snapshot = shell.voice_status.lock().unwrap().clone();
    Ok(snapshot)
}

#[tauri::command]
async fn voice_stop(state: State<'_, Arc<ShellState>>) -> Result<VoiceStatusPayload, String> {
    Ok(stop_active_voice_internal(state.inner()).await)
}

#[tauri::command]
async fn voice_status(
    app: AppHandle,
    state: State<'_, Arc<ShellState>>,
) -> Result<VoiceStatusPayload, String> {
    let shell = state.inner().clone();
    let checked = *shell.voice_checked_once.lock().unwrap();
    let active = shell.active_voice.lock().unwrap().is_some();
    if !checked && !active {
        refresh_voice_hardware_check(&app, &shell).await;
    }
    let snapshot = shell.voice_status.lock().unwrap().clone();
    Ok(snapshot)
}

fn show_and_focus_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn setup_tray(app: &AppHandle, state: Arc<ShellState>) -> tauri::Result<()> {
    let show_item = MenuItem::with_id(app, "show", "Show Baton", true, None::<&str>)?;
    let new_session_item =
        MenuItem::with_id(app, "new_session", "New Session", true, Some("CmdOrCtrl+N"))?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit Baton", true, Some("CmdOrCtrl+Q"))?;

    let menu = Menu::with_items(app, &[&show_item, &new_session_item, &sep, &quit_item])?;
    let tray_icon = Image::from_bytes(include_bytes!("../icons/tray-icon.png"))?;

    TrayIconBuilder::with_id("baton-tray")
        .icon_templated(tray_icon)
        .tooltip("Baton — Agent Orchestration Workspace")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .on_menu_event(move |app_handle, event| match event.id().as_ref() {
            "show" => {
                show_and_focus_main_window(app_handle);
            }
            "new_session" => {
                show_and_focus_main_window(app_handle);
                let _ = app_handle.emit("baton://new-session", serde_json::json!({}));
                let _ = app_handle.emit("tray:new-session", serde_json::json!({}));
                if let Some(win) = app_handle.get_webview_window("main") {
                    let _ = win.eval("window.dispatchEvent(new CustomEvent('baton:new-session'));");
                }
            }
            "quit" => {
                state.shutdown_children();
                app_handle.exit(0);
            }
            _ => {}
        })
        .build(app)?;

    Ok(())
}

pub fn run() {
    let enriched_path = enrich_gui_path();
    // Set process PATH early on main thread before spawning worker tasks
    std::env::set_var("PATH", &enriched_path);

    let shell_state = Arc::new(ShellState::new(enriched_path));
    let daemon_url_for_page = shell_state.daemon_url.clone();
    let setup_state = shell_state.clone();
    let exit_state = shell_state.clone();

    let app = tauri::Builder::default()
        .manage(shell_state)
        .on_page_load(move |webview, _payload| {
            let js = format!("window.__BATON_DAEMON_URL__ = {:?};", daemon_url_for_page);
            let _ = webview.eval(&js);
        })
        .setup(move |app| {
            let handle = app.handle().clone();
            let _ = setup_tray(&handle, setup_state.clone());

            let bg_handle = handle.clone();
            let bg_state = setup_state.clone();
            tauri::async_runtime::spawn(async move {
                refresh_voice_hardware_check(&bg_handle, &bg_state).await;
                let _ = ensure_daemon_running(&bg_handle, &bg_state).await;

                let mut ticker = tokio::time::interval(Duration::from_secs(4));
                loop {
                    ticker.tick().await;
                    let _ = ensure_daemon_running(&bg_handle, &bg_state).await;
                }
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            daemon_info,
            pick_folder,
            voice_start,
            voice_stop,
            voice_status,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Baton Tauri application");

    app.run(move |app_handle, event| match event {
        #[cfg(target_os = "macos")]
        RunEvent::Reopen {
            has_visible_windows,
            ..
        } => {
            if !has_visible_windows {
                show_and_focus_main_window(app_handle);
            }
        }
        RunEvent::Exit => {
            exit_state.shutdown_children();
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_enrich_gui_path_contains_agent_dirs() {
        let p = enrich_gui_path();
        let parts: Vec<&str> = p.split(':').collect();
        assert!(parts.contains(&"/Users/bot/.local/bin"));
        assert!(parts.contains(&"/Users/bot/.node_modules/bin"));
        assert!(parts.contains(&"/opt/homebrew/bin"));
    }

    #[test]
    fn test_voice_binary_resolution() {
        let p = enrich_gui_path();
        let bin = find_voice_binary(None, &p);
        assert!(bin.is_some(), "Expected baton-voice binary to resolve");
    }

    #[test]
    fn test_apply_voice_ndjson_lifecycle() {
        let mut status = VoiceStatusPayload::default();

        let evt = apply_voice_ndjson_line(
            r#"{"type":"ready","device":"MacBook Pro麦克风"}"#,
            &mut status,
        )
        .unwrap();
        assert_eq!(evt.event_type, "ready");
        assert!(status.active);
        assert_eq!(status.device, "MacBook Pro麦克风");

        let evt = apply_voice_ndjson_line(r#"{"type":"level","rms":0.42}"#, &mut status).unwrap();
        assert_eq!(evt.event_type, "level");
        assert!((status.rms - 0.42).abs() < 1e-6);

        let evt = apply_voice_ndjson_line(r#"{"type":"partial","text":"你好世界"}"#, &mut status)
            .unwrap();
        assert!(evt.partial);
        assert_eq!(status.partial_text, "你好世界");

        let evt = apply_voice_ndjson_line(
            r#"{"type":"final","text":"你好世界 Baton"}"#,
            &mut status,
        )
        .unwrap();
        assert!(evt.is_final);
        assert!(!status.active);
        assert_eq!(status.final_text, "你好世界 Baton");
        assert_eq!(status.text, "你好世界 Baton");
    }
}
