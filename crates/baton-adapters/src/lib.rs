pub mod acp;
pub mod cli_drivers;
pub mod env;
pub mod jsonl;
pub mod mcp_bridge;
pub mod pi;
pub mod process;
pub mod stream_tracker;

pub use acp::{AcpAgentDriver, AcpPreset, CustomAcpAgentConfig};
pub use cli_drivers::{ClaudeCliDriver, CodexCliDriver, CursorCliDriver};
pub use env::{
    apply_enriched_path_to_process, build_child_env, compute_enriched_path, enrich_gui_path,
    resolve_binary, resolve_binary_in_path,
};
pub use jsonl::{read_next_lf_line, LfLineSplitter};
pub use pi::PiRpcDriver;
pub use process::{spawn_supervised_process, ProcessGroupHandle, SpawnedAgentProcess};

use baton_protocol::{
    AgentCatalogEntry, AgentDriver, DriverEventTx, FakeAgentDriver, ProtocolError,
    RunningAgentSession, SessionLaunchConfig,
};
use futures::future::join_all;
use std::collections::HashMap;
use std::sync::Arc;

/// Returns all built-in coding agent drivers in featured display order:
/// 1. `antigravity` (`Antigravity (AGY)` — ACP)
/// 2. `pi` (`Pi` — JSONL RPC)
/// 3. `claude` (`Claude Code` — stream-json CLI)
/// 4. `codex` (`Codex` — exec JSONL CLI)
/// 5. `cursor` (`Cursor` — stream-json CLI)
/// 6. `devin` (`Devin` — ACP)
/// 7. `gemini` (`Gemini CLI` — ACP)
/// 8. `copilot` (`GitHub Copilot` — ACP)
/// 9. `goose` (`Goose` — ACP)
/// 10. `kimi` (`Kimi CLI` — ACP)
/// 11. `qwen` (`Qwen Code` — ACP)
pub fn default_drivers() -> Vec<Arc<dyn AgentDriver>> {
    apply_enriched_path_to_process();
    vec![
        Arc::new(AcpAgentDriver::antigravity()),
        Arc::new(PiRpcDriver::new()),
        Arc::new(ClaudeCliDriver::new()),
        Arc::new(CodexCliDriver::new()),
        Arc::new(CursorCliDriver::new()),
        Arc::new(AcpAgentDriver::devin()),
        Arc::new(AcpAgentDriver::gemini()),
        Arc::new(AcpAgentDriver::copilot()),
        Arc::new(AcpAgentDriver::goose()),
        Arc::new(AcpAgentDriver::kimi()),
        Arc::new(AcpAgentDriver::qwen()),
    ]
}

/// Returns `default_drivers()` plus Baton's deterministic `FakeAgentDriver` (`id: "fake"`).
pub fn default_drivers_with_fake() -> Vec<Arc<dyn AgentDriver>> {
    let mut list = default_drivers();
    list.push(Arc::new(FakeAgentDriver::new()));
    list
}

/// Concurrent catalog & session launcher registry for `baton-daemon`.
#[derive(Clone, Default)]
pub struct AdapterRegistry {
    ordered: Vec<Arc<dyn AgentDriver>>,
    by_id: HashMap<String, Arc<dyn AgentDriver>>,
}

impl AdapterRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Creates a registry populated with all real drivers (`antigravity`, `pi`, `claude`, `codex`, `cursor`, ACP presets).
    pub fn new_default() -> Self {
        let mut reg = Self::new();
        for driver in default_drivers() {
            reg.register(driver);
        }
        reg
    }

    /// Creates a registry populated with all real drivers plus `FakeAgentDriver` (`id: "fake"`).
    pub fn new_default_with_fake() -> Self {
        let mut reg = Self::new();
        for driver in default_drivers_with_fake() {
            reg.register(driver);
        }
        reg
    }

    pub fn register(&mut self, driver: Arc<dyn AgentDriver>) {
        let id = driver.id().to_string();
        if let Some(pos) = self.ordered.iter().position(|d| d.id() == id) {
            self.ordered[pos] = driver.clone();
        } else {
            self.ordered.push(driver.clone());
        }
        self.by_id.insert(id, driver);
    }

    pub fn register_custom_acp(&mut self, cfg: CustomAcpAgentConfig) {
        self.register(Arc::new(AcpAgentDriver::custom(cfg)));
    }

    pub fn get(&self, agent_id: &str) -> Option<Arc<dyn AgentDriver>> {
        self.by_id.get(agent_id).cloned()
    }

    pub fn drivers(&self) -> &[Arc<dyn AgentDriver>] {
        &self.ordered
    }

    /// Probes all registered drivers concurrently in display order.
    pub async fn probe_all(&self) -> Vec<AgentCatalogEntry> {
        let futs = self.ordered.iter().map(|d| {
            let driver = d.clone();
            async move {
                match driver.probe().await {
                    Ok(entry) => entry,
                    Err(e) => AgentCatalogEntry {
                        id: driver.id().to_string(),
                        name: driver.id().to_string(),
                        available: false,
                        status_text: format!("Probe error: {e}"),
                        ..Default::default()
                    },
                }
            }
        });
        join_all(futs).await
    }

    pub async fn start_session(
        &self,
        config: SessionLaunchConfig,
        event_tx: DriverEventTx,
    ) -> Result<Box<dyn RunningAgentSession>, ProtocolError> {
        let driver = self.get(&config.agent_id).ok_or_else(|| {
            ProtocolError::Unavailable(format!("unknown agent driver `{}`", config.agent_id))
        })?;
        driver.start_session(config, event_tx).await
    }
}
