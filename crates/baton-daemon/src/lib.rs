pub mod config;
pub mod git;
pub mod http;
pub mod manager;
pub mod mcp;
pub mod store;
pub mod voice;

use anyhow::Result;
use baton_protocol::AgentDriver;
use config::{apply_enriched_path, DaemonConfig};
use http::build_router;
use manager::DaemonState;
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::net::TcpListener;
use tokio::task::JoinHandle;

pub fn version() -> &'static str {
    env!("CARGO_PKG_VERSION")
}

pub fn default_drivers() -> Vec<Arc<dyn AgentDriver>> {
    let mut drivers = baton_adapters::default_drivers();
    if matches!(
        std::env::var("BATON_ENABLE_FAKE_AGENT").ok().as_deref(),
        Some("1" | "true" | "TRUE")
    ) {
        drivers.push(Arc::new(baton_protocol::FakeAgentDriver::new()));
    }
    drivers
}

pub async fn start_daemon(
    config: DaemonConfig,
    drivers: Vec<Arc<dyn AgentDriver>>,
) -> Result<(SocketAddr, Arc<DaemonState>, JoinHandle<Result<()>>)> {
    apply_enriched_path();
    let state = DaemonState::new(config.clone(), drivers)?;
    let listener = TcpListener::bind((config.host, config.port)).await?;
    let addr = listener.local_addr()?;
    state.set_bound_port(addr.port());

    let warmup_state = state.clone();
    tokio::spawn(async move {
        let _ = warmup_state.probe_agents().await;
    });

    let router = build_router(state.clone());
    let handle = tokio::spawn(async move {
        axum::serve(listener, router).await?;
        Ok(())
    });

    Ok((addr, state, handle))
}

pub async fn run_daemon_until_shutdown(config: DaemonConfig) -> Result<()> {
    let (addr, _state, handle) = start_daemon(config, default_drivers()).await?;
    tracing::info!("baton-daemon listening on http://{addr}");

    tokio::select! {
        res = handle => {
            res??;
        }
        _ = tokio::signal::ctrl_c() => {
            tracing::info!("baton-daemon shutting down");
        }
    }
    Ok(())
}
