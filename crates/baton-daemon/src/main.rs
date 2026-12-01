use anyhow::Result;
use baton_daemon::{config::DaemonConfig, run_daemon_until_shutdown};
use clap::Parser;
use std::net::IpAddr;
use std::path::PathBuf;

#[derive(Debug, Parser)]
#[command(name = "baton-daemon", about = "Baton multi-agent orchestrator daemon")]
struct Args {
    #[arg(long, env = "BATON_HOST", default_value = "127.0.0.1")]
    host: IpAddr,

    #[arg(long, short = 'p', env = "BATON_PORT", default_value_t = 19420)]
    port: u16,

    #[arg(long, env = "BATON_DATA_DIR")]
    data_dir: Option<PathBuf>,
}

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| "baton_daemon=info,info".into()),
        )
        .init();

    let args = Args::parse();
    let mut cfg = DaemonConfig::default();
    cfg.host = args.host;
    cfg.port = args.port;
    if let Some(dir) = args.data_dir {
        cfg.data_dir = dir;
    }

    run_daemon_until_shutdown(cfg).await
}
