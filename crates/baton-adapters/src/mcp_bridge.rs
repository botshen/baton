use crate::env::{resolve_binary, user_home_dir};
use baton_protocol::McpServerEndpoint;
use std::fs;
use std::path::PathBuf;

const BATON_MCP_STDIO_MJS: &str = r#"// Auto-generated Baton stdio-to-HTTP MCP bridge
const endpoint = process.env.BATON_MCP_URL || "";
const token = process.env.BATON_MCP_TOKEN || "";

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buf += chunk;
  let nl = buf.indexOf("\n");
  while (nl !== -1) {
    const line = buf.slice(0, nl).replace(/\r$/, "");
    buf = buf.slice(nl + 1);
    if (line.trim()) {
      void forward(line);
    }
    nl = buf.indexOf("\n");
  }
});

async function forward(rawLine) {
  let msg;
  try {
    msg = JSON.parse(rawLine);
  } catch {
    return;
  }
  if (msg.id === undefined) return;
  try {
    const headers = { "content-type": "application/json" };
    if (token) headers["authorization"] = `Bearer ${token}`;
    const res = await fetch(endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(msg),
    });
    const text = await res.text();
    if (text.trim()) {
      process.stdout.write(`${text.trim()}\n`);
    }
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: msg.id,
        error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
      })}\n`,
    );
  }
}
"#;

const BATON_PI_EXTENSION_MJS: &str = r#"// Auto-generated Baton Pi extension: enforces RuntimeMode HITL approvals & bridges Baton MCP tools.
const READ_ONLY_TOOLS = new Set([
  "read",
  "grep",
  "find",
  "ls",
  "agents_list",
  "workspaces_list",
  "sessions_list",
  "session_read",
  "session_diff",
]);
const FILE_CHANGE_TOOLS = new Set(["edit", "write"]);

let currentRuntimeMode = process.env.BATON_RUNTIME_MODE || "full-access";
const endpoint = process.env.BATON_MCP_URL || "";
const bearerToken = process.env.BATON_MCP_TOKEN || "";

function toolInputSummary(input) {
  try {
    return JSON.stringify(input, null, 2).slice(0, 2500);
  } catch {
    return String(input).slice(0, 2500);
  }
}

async function callDaemon(method, params, signal) {
  const headers = { "content-type": "application/json" };
  if (bearerToken) headers["authorization"] = `Bearer ${bearerToken}`;
  const res = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: Date.now(), method, params }),
    signal,
  });
  const body = await res.json();
  if (body.error) throw new Error(body.error.message || `Baton MCP ${method} failed`);
  return body.result;
}

export default async function batonPiExtension(pi) {
  pi.registerCommand("baton-runtime-mode", {
    description: "Update Baton runtime permission mode",
    handler: async (args) => {
      const next = String(args || "").trim();
      if (next === "approval-required" || next === "auto-accept-edits" || next === "full-access") {
        currentRuntimeMode = next;
      }
    },
  });

  pi.on("tool_call", async (event, ctx) => {
    if (currentRuntimeMode === "full-access") return;
    if (READ_ONLY_TOOLS.has(event.toolName)) return;
    if (currentRuntimeMode === "auto-accept-edits" && FILE_CHANGE_TOOLS.has(event.toolName)) return;
    const approved = await ctx.ui.confirm(`Allow ${event.toolName}?`, toolInputSummary(event.input), { signal: ctx.signal });
    if (!approved) {
      return { block: true, reason: `${event.toolName} was denied by user in Baton.` };
    }
  });

  if (!endpoint) return;

  let tools = [];
  try {
    const listed = await callDaemon("tools/list", {});
    tools = listed?.tools ?? [];
  } catch {
    return;
  }

  for (const tool of tools) {
    pi.registerTool({
      name: tool.name,
      label: tool.name,
      description: tool.description || tool.name,
      parameters: tool.inputSchema ?? tool.parameters ?? { type: "object", properties: {} },
      async execute(_toolCallId, params, signal) {
        const result = await callDaemon("tools/call", { name: tool.name, arguments: params || {} }, signal);
        return {
          content: result?.content || [{ type: "text", text: JSON.stringify(result) }],
          details: result?.structuredContent,
          ...(result?.isError ? { isError: true } : {}),
        };
      },
    });
  }
}
"#;

#[derive(Debug, Clone)]
pub struct ResolvedMcpStdio {
    pub name: String,
    pub command: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
}

fn runtime_support_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("BATON_HOME") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed).join("runtime");
        }
    }
    user_home_dir().join(".baton").join("runtime")
}

fn write_if_changed(path: &PathBuf, content: &str) -> std::io::Result<()> {
    if let Ok(existing) = fs::read_to_string(path) {
        if existing == content {
            return Ok(());
        }
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp.{}", std::process::id()));
    fs::write(&tmp, content)?;
    fs::rename(&tmp, path)?;
    Ok(())
}

/// Resolves a stdio MCP command spec from `McpServerEndpoint` — either using its explicit
/// `stdio_command` or auto-generating `~/.baton/runtime/baton-mcp-stdio.mjs` backed by `node`.
pub fn resolve_mcp_stdio(endpoint: &McpServerEndpoint) -> Option<ResolvedMcpStdio> {
    let name = if endpoint.name.trim().is_empty() {
        "baton".to_string()
    } else {
        endpoint.name.clone()
    };

    let mut env = Vec::new();
    if !endpoint.url.is_empty() {
        env.push(("BATON_MCP_URL".to_string(), endpoint.url.clone()));
    }
    if let Some(ref token) = endpoint.bearer_token {
        env.push(("BATON_MCP_TOKEN".to_string(), token.clone()));
    }

    if let Some(ref cmd) = endpoint.stdio_command {
        if !cmd.trim().is_empty() {
            return Some(ResolvedMcpStdio {
                name,
                command: cmd.clone(),
                args: endpoint.stdio_args.clone(),
                env,
            });
        }
    }

    if endpoint.url.trim().is_empty() {
        return None;
    }

    let node_bin = resolve_binary("node")?;
    let script_path = runtime_support_dir().join("baton-mcp-stdio.mjs");
    write_if_changed(&script_path, BATON_MCP_STDIO_MJS).ok()?;

    Some(ResolvedMcpStdio {
        name,
        command: node_bin.to_string_lossy().to_string(),
        args: vec![script_path.to_string_lossy().to_string()],
        env,
    })
}

/// Ensures `~/.baton/runtime/baton-pi-extension.mjs` exists so `pi --mode rpc` sessions
/// enforce Baton `RuntimeMode` HITL approvals and mirror Baton MCP tools.
pub fn ensure_pi_extension_script() -> Option<PathBuf> {
    let script_path = runtime_support_dir().join("baton-pi-extension.mjs");
    write_if_changed(&script_path, BATON_PI_EXTENSION_MJS).ok()?;
    Some(script_path)
}
