use baton_protocol::ProtocolError;
use std::collections::HashMap;
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;
use tokio::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command};

/// Guard that places a spawned child into its own Unix process group (`pgid == pid`)
/// and ensures the entire process group is reaped on termination or `Drop` so no
/// orphan `agy`, `pi`, `node`, or tool subprocesses ever leak.
#[derive(Debug, Clone)]
pub struct ProcessGroupHandle {
    pgid: Option<i32>,
    reaped: Arc<AtomicBool>,
}

impl ProcessGroupHandle {
    pub fn pid(&self) -> Option<u32> {
        self.pgid.map(|p| p as u32)
    }

    pub fn mark_reaped(&self) {
        self.reaped.store(true, Ordering::SeqCst);
    }

    /// Sends a Unix signal to the entire process group (`-pgid`).
    pub fn send_group_signal(&self, signal: i32) {
        #[cfg(unix)]
        if let Some(pgid) = self.pgid {
            if pgid > 0 && !self.reaped.load(Ordering::SeqCst) {
                unsafe {
                    let _ = libc::kill(-pgid, signal);
                }
            }
        }
        #[cfg(not(unix))]
        let _ = signal;
    }

    pub fn sigterm_group(&self) {
        #[cfg(unix)]
        self.send_group_signal(libc::SIGTERM);
    }

    pub fn sigkill_group(&self) {
        #[cfg(unix)]
        self.send_group_signal(libc::SIGKILL);
        self.reaped.store(true, Ordering::SeqCst);
    }

    /// Gracefully sends `SIGTERM` to the process group, waits `grace`, and escalates to `SIGKILL`.
    pub async fn terminate_gracefully(&self, grace: Duration) {
        if self.reaped.load(Ordering::SeqCst) {
            return;
        }
        self.sigterm_group();
        if grace.is_zero() {
            self.sigkill_group();
            return;
        }
        let step = Duration::from_millis(40);
        let mut elapsed = Duration::ZERO;
        while elapsed < grace {
            if !self.is_alive() {
                self.mark_reaped();
                return;
            }
            tokio::time::sleep(step).await;
            elapsed += step;
        }
        self.sigkill_group();
    }

    pub fn is_alive(&self) -> bool {
        #[cfg(unix)]
        if let Some(pgid) = self.pgid {
            if pgid > 0 {
                let rc = unsafe { libc::kill(-pgid, 0) };
                return rc == 0;
            }
        }
        false
    }
}

impl Drop for ProcessGroupHandle {
    fn drop(&mut self) {
        // Only kill when the last Arc reference drops without having been marked reaped.
        if Arc::strong_count(&self.reaped) == 1 && !self.reaped.load(Ordering::SeqCst) {
            #[cfg(unix)]
            if let Some(pgid) = self.pgid {
                if pgid > 0 {
                    unsafe {
                        let _ = libc::kill(-pgid, libc::SIGKILL);
                    }
                }
            }
            self.reaped.store(true, Ordering::SeqCst);
        }
    }
}

pub struct SpawnedAgentProcess {
    pub child: Child,
    pub stdin: ChildStdin,
    pub stdout: ChildStdout,
    pub stderr: ChildStderr,
    pub group: ProcessGroupHandle,
}

/// Spawns a child binary in `cwd` with `env`, isolated in its own Unix process group (`pgid == pid`)
/// and configured with `kill_on_drop(true)`.
pub fn spawn_supervised_process(
    bin: &Path,
    args: &[String],
    cwd: &Path,
    env: &HashMap<String, String>,
) -> Result<SpawnedAgentProcess, ProtocolError> {
    let mut cmd = Command::new(bin);
    cmd.args(args)
        .current_dir(cwd)
        .env_clear()
        .envs(env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    #[cfg(unix)]
    {
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(|e| {
        ProtocolError::Process(format!(
            "failed to spawn `{}` (cwd `{}`): {e}",
            bin.display(),
            cwd.display()
        ))
    })?;

    let pgid = child.id().and_then(|id| i32::try_from(id).ok());
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| ProtocolError::Process("missing child stdin".to_string()))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| ProtocolError::Process("missing child stdout".to_string()))?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| ProtocolError::Process("missing child stderr".to_string()))?;

    Ok(SpawnedAgentProcess {
        child,
        stdin,
        stdout,
        stderr,
        group: ProcessGroupHandle {
            pgid,
            reaped: Arc::new(AtomicBool::new(false)),
        },
    })
}
