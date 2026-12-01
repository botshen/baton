use anyhow::{Context, Result};
use baton_daemon::{config::DaemonConfig, run_daemon_until_shutdown};
use baton_protocol::{AgentCatalogEntry, SessionSummary};
use clap::{Parser, Subcommand};
use std::net::IpAddr;
use std::path::PathBuf;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

#[derive(Debug, Parser)]
#[command(name = "baton", version, about = "Baton multi-agent coding orchestrator CLI")]
struct Cli {
    #[arg(long, global = true, env = "BATON_PORT", default_value_t = 19420)]
    port: u16,

    #[arg(long, global = true, default_value = "127.0.0.1")]
    host: IpAddr,

    #[arg(long, global = true)]
    json: bool,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Start the Baton HTTP + WebSocket + MCP orchestrator daemon
    Daemon {
        #[arg(long, env = "BATON_DATA_DIR")]
        data_dir: Option<PathBuf>,
    },
    /// Show Baton daemon health and runtime status
    Status,
    /// List or re-probe discovered local coding agents
    Agents {
        #[arg(long)]
        probe: bool,
    },
    /// List sessions managed by Baton daemon
    Sessions,
    /// Run a JSON-RPC 2.0 MCP stdio bridge forwarding to Baton's HTTP MCP server
    McpStdio {
        #[arg(long, env = "BATON_MCP_TOKEN")]
        token: String,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let base_url = format!("http://{}:{}", cli.host, cli.port);

    match cli.command {
        Commands::Daemon { data_dir } => {
            tracing_subscriber::fmt()
                .with_env_filter(
                    tracing_subscriber::EnvFilter::try_from_default_env()
                        .unwrap_or_else(|_| "baton_daemon=info,info".into()),
                )
                .init();
            let mut cfg = DaemonConfig::default();
            cfg.host = cli.host;
            cfg.port = cli.port;
            if let Some(dir) = data_dir {
                cfg.data_dir = dir;
            }
            run_daemon_until_shutdown(cfg).await?;
        }
        Commands::Status => {
            let client = reqwest::Client::new();
            let resp: serde_json::Value = client
                .get(format!("{base_url}/api/v1/health"))
                .send()
                .await
                .with_context(|| format!("failed to connect to baton-daemon at {base_url}"))?
                .error_for_status()?
                .json()
                .await?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&resp)?);
            } else {
                println!(
                    "Baton Daemon: ONLINE ({base_url})\n  version:         {}\n  pid:             {}\n  active sessions: {}\n  latest seq:      {}",
                    resp.get("version").and_then(|v| v.as_str()).unwrap_or("?"),
                    resp.get("pid").and_then(|v| v.as_u64()).unwrap_or(0),
                    resp.get("activeSessions").and_then(|v| v.as_u64()).unwrap_or(0),
                    resp.get("latestSeq").and_then(|v| v.as_u64()).unwrap_or(0),
                );
            }
        }
        Commands::Agents { probe } => {
            let client = reqwest::Client::new();
            let req = if probe {
                client
                    .post(format!("{base_url}/api/v1/agents/probe"))
                    .json(&serde_json::json!({}))
            } else {
                client.get(format!("{base_url}/api/v1/agents"))
            };
            let raw: serde_json::Value = req.send().await?.error_for_status()?.json().await?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&raw)?);
            } else {
                let entries: Vec<AgentCatalogEntry> = raw
                    .get("agents")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .unwrap_or_default();
                println!(
                    "{:<16} {:<24} {:<8} {:<10} {}",
                    "ID", "NAME", "PROTO", "READY", "MODELS / STATUS"
                );
                for a in entries {
                    let ready = if a.available { "yes" } else { "no" };
                    let detail = if !a.models.is_empty() {
                        format!("{} models ({})", a.models.len(), a.status_text)
                    } else {
                        a.status_text
                    };
                    println!(
                        "{:<16} {:<24} {:<8} {:<10} {}",
                        a.id,
                        a.name,
                        serde_json::to_string(&a.protocol)
                            .unwrap_or_default()
                            .trim_matches('"'),
                        ready,
                        detail
                    );
                }
            }
        }
        Commands::Sessions => {
            let client = reqwest::Client::new();
            let raw: serde_json::Value = client
                .get(format!("{base_url}/api/v1/sessions"))
                .send()
                .await?
                .error_for_status()?
                .json()
                .await?;
            if cli.json {
                println!("{}", serde_json::to_string_pretty(&raw)?);
            } else {
                let sessions: Vec<SessionSummary> = raw
                    .get("sessions")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .unwrap_or_default();
                if sessions.is_empty() {
                    println!("No sessions.");
                } else {
                    println!(
                        "{:<20} {:<14} {:<16} {:<20} {}",
                        "ID", "AGENT", "STATUS", "MODE", "TITLE"
                    );
                    for s in sessions {
                        let short_id: String = s.id.chars().take(18).collect();
                        println!(
                            "{:<20} {:<14} {:<16} {:<20} {}",
                            short_id,
                            s.agent_id,
                            s.status.as_str(),
                            s.runtime_mode.as_str(),
                            s.title
                        );
                    }
                }
            }
        }
        Commands::McpStdio { token } => {
            run_mcp_stdio(&base_url, &token).await?;
        }
    }

    Ok(())
}

async fn run_mcp_stdio(base_url: &str, token: &str) -> Result<()> {
    let endpoint = format!("{base_url}/mcp/{token}");
    let client = reqwest::Client::new();
    let stdin = tokio::io::stdin();
    let mut stdout = tokio::io::stdout();
    let mut reader = BufReader::new(stdin);
    let mut buf = Vec::new();

    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf).await?;
        if n == 0 {
            break;
        }
        let line = String::from_utf8_lossy(&buf);
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let Ok(payload) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            let err_resp = serde_json::json!({
                "jsonrpc": "2.0",
                "id": null,
                "error": { "code": -32700, "message": "Parse error" }
            });
            let out = serde_json::to_string(&err_resp)?;
            stdout.write_all(out.as_bytes()).await?;
            stdout.write_all(b"\n").await?;
            stdout.flush().await?;
            continue;
        };

        let is_notification = payload.get("id").is_none();

        match client.post(&endpoint).json(&payload).send().await {
            Ok(resp) => {
                if resp.status() == reqwest::StatusCode::NO_CONTENT || is_notification {
                    continue;
                }
                let text = resp.text().await.unwrap_or_default();
                let clean = text.trim();
                if !clean.is_empty() {
                    // Normalize to single-line JSON for MCP stdio framing
                    let compact = serde_json::from_str::<serde_json::Value>(clean)
                        .and_then(|v| serde_json::to_string(&v))
                        .unwrap_or_else(|_| clean.replace('\n', " "));
                    stdout.write_all(compact.as_bytes()).await?;
                    stdout.write_all(b"\n").await?;
                    stdout.flush().await?;
                }
            }
            Err(err) => {
                if !is_notification {
                    let id = payload.get("id").cloned().unwrap_or(serde_json::Value::Null);
                    let err_resp = serde_json::json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": {
                            "code": -32000,
                            "message": format!("Failed to reach Baton daemon at {endpoint}: {err}")
                        }
                    });
                    let out = serde_json::to_string(&err_resp)?;
                    stdout.write_all(out.as_bytes()).await?;
                    stdout.write_all(b"\n").await?;
                    stdout.flush().await?;
                }
            }
        }
    }

    Ok(())
}
