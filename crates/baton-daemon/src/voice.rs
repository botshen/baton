use anyhow::{anyhow, Result};
use baton_protocol::{DaemonEvent, VoiceEventKind, VoiceStatus};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::Mutex;

struct ActiveVoiceProcess {
    child: Child,
    stdin: Option<ChildStdin>,
}

pub struct VoiceController {
    voice_bin: PathBuf,
    status: Arc<Mutex<VoiceStatus>>,
    probed: Arc<Mutex<bool>>,
    process: Arc<Mutex<Option<ActiveVoiceProcess>>>,
    emit_event: Arc<dyn Fn(DaemonEvent) + Send + Sync>,
}

impl VoiceController {
    pub fn new(
        voice_bin: PathBuf,
        emit_event: Arc<dyn Fn(DaemonEvent) + Send + Sync>,
    ) -> Self {
        Self {
            voice_bin,
            status: Arc::new(Mutex::new(VoiceStatus::default())),
            probed: Arc::new(Mutex::new(false)),
            process: Arc::new(Mutex::new(None)),
            emit_event,
        }
    }

    pub async fn check_hardware(&self) -> VoiceStatus {
        if !self.voice_bin.exists() {
            let mut st = self.status.lock().await;
            st.available = false;
            st.last_error = Some(format!(
                "Voice helper binary not found at {}",
                self.voice_bin.display()
            ));
            return st.clone();
        }

        let res = tokio::time::timeout(
            std::time::Duration::from_secs(4),
            Command::new(&self.voice_bin).arg("--check").output(),
        )
        .await;

        let mut st = self.status.lock().await;
        match res {
            Ok(Ok(out)) => {
                let stdout = String::from_utf8_lossy(&out.stdout);
                if let Some(first_line) = stdout.lines().find(|l| !l.trim().is_empty()) {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(first_line) {
                        st.available = v
                            .get("available")
                            .and_then(|b| b.as_bool())
                            .or_else(|| v.get("ok").and_then(|b| b.as_bool()))
                            .unwrap_or(out.status.success());
                        if let Some(dev) = v.get("device").and_then(|d| d.as_str()) {
                            st.device = Some(dev.to_string());
                        }
                        if let Some(loc) = v.get("locale").and_then(|d| d.as_str()) {
                            st.locale = loc.to_string();
                        }
                        st.last_error = v
                            .get("error")
                            .or_else(|| v.get("message"))
                            .and_then(|m| m.as_str())
                            .map(ToString::to_string);
                    } else {
                        st.available = out.status.success();
                    }
                } else {
                    st.available = out.status.success();
                }
            }
            Ok(Err(e)) => {
                st.available = false;
                st.last_error = Some(format!("Failed to invoke baton-voice: {e}"));
            }
            Err(_) => {
                st.available = false;
                st.last_error = Some("baton-voice --check timed out".to_string());
            }
        }
        *self.probed.lock().await = true;
        st.clone()
    }

    pub async fn get_status(&self) -> VoiceStatus {
        let already_probed = *self.probed.lock().await;
        if !already_probed {
            return self.check_hardware().await;
        }
        self.status.lock().await.clone()
    }

    pub async fn start(&self, locale: Option<String>) -> Result<VoiceStatus> {
        {
            let proc_guard = self.process.lock().await;
            if proc_guard.is_some() {
                return Ok(self.status.lock().await.clone());
            }
        }

        if !self.voice_bin.exists() {
            return Err(anyhow!(
                "Voice helper binary not found at {}",
                self.voice_bin.display()
            ));
        }

        let target_locale = locale.unwrap_or_else(|| "zh-CN".to_string());
        let mut cmd = Command::new(&self.voice_bin);
        cmd.arg("--locale")
            .arg(&target_locale)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        let mut child = cmd.spawn()?;
        let stdin = child.stdin.take();
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| anyhow!("failed to capture baton-voice stdout"))?;

        {
            let mut st = self.status.lock().await;
            st.active = true;
            st.available = true;
            st.locale = target_locale;
            st.rms_level = 0.0;
            st.partial_text.clear();
            st.final_text.clear();
            st.last_error = None;
        }

        *self.process.lock().await = Some(ActiveVoiceProcess { child, stdin });

        let status_ref = self.status.clone();
        let process_ref = self.process.clone();
        let emit = self.emit_event.clone();

        tokio::spawn(async move {
            let mut reader = BufReader::new(stdout);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                let Ok(n) = reader.read_until(b'\n', &mut buf).await else {
                    break;
                };
                if n == 0 {
                    break;
                }
                let line = String::from_utf8_lossy(&buf);
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(v) = serde_json::from_str::<serde_json::Value>(trimmed) else {
                    continue;
                };
                let ev_type = v.get("type").and_then(|t| t.as_str()).unwrap_or("");
                match ev_type {
                    "ready" => {
                        let dev = v
                            .get("device")
                            .and_then(|d| d.as_str())
                            .map(ToString::to_string);
                        {
                            let mut st = status_ref.lock().await;
                            st.active = true;
                            st.available = true;
                            if dev.is_some() {
                                st.device = dev.clone();
                            }
                        }
                        emit(DaemonEvent::VoiceTranscript {
                            kind: VoiceEventKind::Ready,
                            text: String::new(),
                            rms: None,
                            device: dev,
                            message: None,
                        });
                    }
                    "level" => {
                        let rms = v.get("rms").and_then(|r| r.as_f64()).unwrap_or(0.0) as f32;
                        let partial = {
                            let mut st = status_ref.lock().await;
                            st.rms_level = rms;
                            st.partial_text.clone()
                        };
                        emit(DaemonEvent::VoiceTranscript {
                            kind: VoiceEventKind::Level,
                            text: partial,
                            rms: Some(rms),
                            device: None,
                            message: None,
                        });
                    }
                    "partial" => {
                        let text = v
                            .get("text")
                            .and_then(|t| t.as_str())
                            .unwrap_or("")
                            .to_string();
                        {
                            let mut st = status_ref.lock().await;
                            st.partial_text = text.clone();
                        }
                        emit(DaemonEvent::VoiceTranscript {
                            kind: VoiceEventKind::Partial,
                            text,
                            rms: None,
                            device: None,
                            message: None,
                        });
                    }
                    "final" => {
                        let text = v
                            .get("text")
                            .and_then(|t| t.as_str())
                            .unwrap_or("")
                            .to_string();
                        {
                            let mut st = status_ref.lock().await;
                            st.final_text = text.clone();
                            st.partial_text.clear();
                        }
                        emit(DaemonEvent::VoiceTranscript {
                            kind: VoiceEventKind::Final,
                            text,
                            rms: None,
                            device: None,
                            message: None,
                        });
                    }
                    "error" => {
                        let msg = v
                            .get("message")
                            .and_then(|m| m.as_str())
                            .unwrap_or("Voice recognition error")
                            .to_string();
                        {
                            let mut st = status_ref.lock().await;
                            st.last_error = Some(msg.clone());
                        }
                        emit(DaemonEvent::VoiceTranscript {
                            kind: VoiceEventKind::Error,
                            text: String::new(),
                            rms: None,
                            device: None,
                            message: Some(msg),
                        });
                    }
                    _ => {}
                }
            }

            {
                let mut st = status_ref.lock().await;
                st.active = false;
                st.rms_level = 0.0;
            }
            let _ = process_ref.lock().await.take();
        });

        Ok(self.status.lock().await.clone())
    }

    pub async fn stop(&self) -> Result<VoiceStatus> {
        let active_proc = self.process.lock().await.take();
        if let Some(mut proc) = active_proc {
            if let Some(mut stdin) = proc.stdin.take() {
                let _ = stdin.write_all(b"stop\n").await;
                let _ = stdin.flush().await;
            }
            let wait_res =
                tokio::time::timeout(std::time::Duration::from_millis(1200), proc.child.wait())
                    .await;
            if wait_res.is_err() {
                let _ = proc.child.kill().await;
            }
        }

        let final_text = {
            let mut st = self.status.lock().await;
            st.active = false;
            st.rms_level = 0.0;
            st.final_text.clone()
        };

        (self.emit_event)(DaemonEvent::VoiceTranscript {
            kind: VoiceEventKind::Stopped,
            text: final_text,
            rms: Some(0.0),
            device: None,
            message: None,
        });

        Ok(self.status.lock().await.clone())
    }
}
