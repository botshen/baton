use crate::manager::{CreateSessionParams, DaemonState};
use crate::store::StoredSessionMeta;
use baton_protocol::{clamp_optional_child_mode, RuntimeMode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::Arc;

#[derive(Debug, Deserialize)]
pub struct JsonRpcRequest {
    pub jsonrpc: Option<String>,
    #[serde(default)]
    pub id: Option<Value>,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcResponse {
    pub jsonrpc: &'static str,
    pub id: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<JsonRpcError>,
}

#[derive(Debug, Serialize)]
pub struct JsonRpcError {
    pub code: i32,
    pub message: String,
}

impl JsonRpcResponse {
    fn ok(id: Value, result: Value) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: Some(result),
            error: None,
        }
    }

    fn err(id: Value, code: i32, message: impl Into<String>) -> Self {
        Self {
            jsonrpc: "2.0",
            id,
            result: None,
            error: Some(JsonRpcError {
                code,
                message: message.into(),
            }),
        }
    }
}

pub async fn handle_mcp_rpc(
    state: &Arc<DaemonState>,
    token: &str,
    req: JsonRpcRequest,
) -> Option<JsonRpcResponse> {
    let parent_meta: Option<StoredSessionMeta> = if token == state.master_mcp_token {
        None
    } else {
        match state.store.get_session_by_mcp_token(token) {
            Ok(Some(meta)) => Some(meta),
            _ => {
                let id = req.id.unwrap_or(Value::Null);
                return Some(JsonRpcResponse::err(
                    id,
                    -32001,
                    "Invalid or unknown Baton MCP session token",
                ));
            }
        }
    };

    // JSON-RPC notifications omit `id` and must not receive a response body.
    let Some(id) = req.id else {
        return None;
    };

    match req.method.as_str() {
        "initialize" => {
            let client_ver = req
                .params
                .get("protocolVersion")
                .and_then(|v| v.as_str())
                .unwrap_or("2024-11-05");
            Some(JsonRpcResponse::ok(
                id,
                json!({
                    "protocolVersion": client_ver,
                    "capabilities": {
                        "tools": { "listChanged": false }
                    },
                    "serverInfo": {
                        "name": "baton-orchestrator",
                        "version": env!("CARGO_PKG_VERSION")
                    }
                }),
            ))
        }
        "ping" => Some(JsonRpcResponse::ok(id, json!({}))),
        "tools/list" => Some(JsonRpcResponse::ok(
            id,
            json!({
                "tools": mcp_tool_definitions()
            }),
        )),
        "tools/call" => {
            let Some(tool_name) = req.params.get("name").and_then(|n| n.as_str()) else {
                return Some(JsonRpcResponse::err(
                    id,
                    -32602,
                    "Missing `name` in tools/call params",
                ));
            };
            let args = req
                .params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));

            match execute_mcp_tool(state, parent_meta.as_ref(), tool_name, args).await {
                Ok(val) => {
                    let pretty = serde_json::to_string_pretty(&val).unwrap_or_default();
                    Some(JsonRpcResponse::ok(
                        id,
                        json!({
                            "content": [
                                {
                                    "type": "text",
                                    "text": pretty
                                }
                            ],
                            "structuredContent": val,
                            "isError": false
                        }),
                    ))
                }
                Err(err) => Some(JsonRpcResponse::ok(
                    id,
                    json!({
                        "content": [
                            {
                                "type": "text",
                                "text": format!("Error: {err}")
                            }
                        ],
                        "isError": true
                    }),
                )),
            }
        }
        other => Some(JsonRpcResponse::err(
            id,
            -32601,
            format!("Method not found: {other}"),
        )),
    }
}

async fn execute_mcp_tool(
    state: &Arc<DaemonState>,
    parent: Option<&StoredSessionMeta>,
    tool_name: &str,
    args: Value,
) -> anyhow::Result<Value> {
    match tool_name {
        "agents_list" => {
            let agents = state.list_agents().await;
            Ok(json!({ "agents": agents }))
        }
        "workspaces_list" => {
            let workspaces = state.list_workspaces().await?;
            Ok(json!({ "workspaces": workspaces }))
        }
        "sessions_list" => {
            let ws_filter = args.get("workspacePath").and_then(|v| v.as_str());
            let parent_filter = args.get("parentSessionId").and_then(|v| v.as_str());
            let mut sessions = state.list_sessions()?;
            if let Some(ws) = ws_filter {
                sessions.retain(|s| s.workspace_path == ws);
            }
            if let Some(pid) = parent_filter {
                sessions.retain(|s| s.parent_session_id.as_deref() == Some(pid));
            }
            Ok(json!({ "sessions": sessions }))
        }
        "session_start" => {
            let agent_id = args
                .get("agentId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("`agentId` is required"))?
                .to_string();

            let workspace_path = args
                .get("workspacePath")
                .and_then(|v| v.as_str())
                .map(ToString::to_string)
                .or_else(|| parent.map(|p| p.summary.workspace_path.clone()))
                .ok_or_else(|| anyhow::anyhow!("`workspacePath` is required"))?;

            let requested_mode: Option<RuntimeMode> = args
                .get("runtimeMode")
                .and_then(|v| serde_json::from_value(v.clone()).ok());

            let effective_mode = if let Some(p) = parent {
                clamp_optional_child_mode(p.summary.runtime_mode, requested_mode)
            } else {
                requested_mode.unwrap_or(RuntimeMode::ApprovalRequired)
            };

            let clamped = requested_mode
                .map(|req| req != effective_mode)
                .unwrap_or(false);

            let use_worktree = args
                .get("useWorktree")
                .and_then(|v| v.as_bool())
                .unwrap_or(true);
            let wait_for_turn = args
                .get("waitForTurn")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let timeout_ms = args
                .get("timeoutMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(30_000);

            let initial_prompt = args
                .get("initialPrompt")
                .or_else(|| args.get("prompt"))
                .and_then(|v| v.as_str())
                .map(ToString::to_string);

            // Create session first without initial_prompt if we need to await `turn_done` cleanly
            let mut detail = state
                .create_session(CreateSessionParams {
                    title: args
                        .get("title")
                        .and_then(|v| v.as_str())
                        .map(ToString::to_string),
                    agent_id,
                    model_id: args
                        .get("modelId")
                        .and_then(|v| v.as_str())
                        .map(ToString::to_string),
                    effort: args
                        .get("effort")
                        .and_then(|v| v.as_str())
                        .map(ToString::to_string),
                    runtime_mode: effective_mode,
                    workspace_path,
                    use_worktree,
                    parent_session_id: parent.map(|p| p.summary.id.clone()),
                    system_prompt: args
                        .get("systemPrompt")
                        .and_then(|v| v.as_str())
                        .map(ToString::to_string),
                    initial_prompt: None,
                    compare_group_id: None,
                })
                .await?;

            if let Some(prompt) = initial_prompt.filter(|s| !s.trim().is_empty()) {
                let (_, _, notify) = state
                    .send_message(&detail.session.id, prompt, vec![], false)
                    .await?;
                if wait_for_turn {
                    let _ = tokio::time::timeout(
                        std::time::Duration::from_millis(timeout_ms),
                        notify.notified(),
                    )
                    .await;
                }
                detail = state.get_session_detail(&detail.session.id)?;
            }

            Ok(json!({
                "session": detail.session,
                "clampedPermissionCeiling": clamped,
                "messages": detail.messages,
                "pendingApprovals": detail.pending_approvals
            }))
        }
        "session_send" => {
            let session_id = args
                .get("sessionId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("`sessionId` is required"))?;
            let text = args
                .get("text")
                .or_else(|| args.get("prompt"))
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("`text` is required"))?
                .to_string();
            let steer = args
                .get("steer")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let wait_for_turn = args
                .get("waitForTurn")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let timeout_ms = args
                .get("timeoutMs")
                .and_then(|v| v.as_u64())
                .unwrap_or(30_000);

            let (turn_id, _, notify) = state
                .send_message(session_id, text, vec![], steer)
                .await?;
            if wait_for_turn {
                let _ = tokio::time::timeout(
                    std::time::Duration::from_millis(timeout_ms),
                    notify.notified(),
                )
                .await;
            }
            let detail = state.get_session_detail(session_id)?;
            Ok(json!({
                "turnId": turn_id,
                "session": detail.session,
                "messages": detail.messages,
                "pendingApprovals": detail.pending_approvals
            }))
        }
        "session_read" => {
            let session_id = args
                .get("sessionId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("`sessionId` is required"))?;
            let include_diff = args
                .get("includeDiff")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let limit = args.get("limit").and_then(|v| v.as_u64());

            let mut detail = state.get_session_detail(session_id)?;
            if let Some(lim) = limit {
                let lim = lim as usize;
                if detail.messages.len() > lim {
                    detail.messages = detail.messages.split_off(detail.messages.len() - lim);
                }
            }
            let diff = if include_diff {
                state.session_diff(session_id).await.ok()
            } else {
                None
            };

            Ok(json!({
                "session": detail.session,
                "messages": detail.messages,
                "pendingApprovals": detail.pending_approvals,
                "diff": diff
            }))
        }
        "session_stop" => {
            let session_id = args
                .get("sessionId")
                .and_then(|v| v.as_str())
                .ok_or_else(|| anyhow::anyhow!("`sessionId` is required"))?;
            let force = args
                .get("force")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            let summary = state.stop_session(session_id, force).await?;
            Ok(json!({ "session": summary }))
        }
        other => Err(anyhow::anyhow!("Unknown MCP tool: {other}")),
    }
}

fn mcp_tool_definitions() -> Value {
    json!([
        {
            "name": "agents_list",
            "description": "List coding agents discovered by Baton (AGY, Pi, Claude, Codex, Cursor, ACP) along with availability and models.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "workspaces_list",
            "description": "List workspaces registered in Baton with Git branch and dirty file status.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        },
        {
            "name": "sessions_list",
            "description": "List Baton sessions, optionally filtered by workspacePath or parentSessionId.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "workspacePath": { "type": "string" },
                    "parentSessionId": { "type": "string" }
                }
            }
        },
        {
            "name": "session_start",
            "description": "Spawn a delegated child coding-agent session (optionally in an isolated Git worktree). Child runtimeMode is clamped to the caller's permission ceiling.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "agentId": { "type": "string", "description": "Target engine id (e.g. antigravity, pi, claude, codex, fake)" },
                    "title": { "type": "string" },
                    "modelId": { "type": "string" },
                    "effort": { "type": "string" },
                    "runtimeMode": { "type": "string", "enum": ["approval-required", "auto-accept-edits", "full-access"] },
                    "workspacePath": { "type": "string" },
                    "useWorktree": { "type": "boolean" },
                    "systemPrompt": { "type": "string" },
                    "initialPrompt": { "type": "string" },
                    "waitForTurn": { "type": "boolean" },
                    "timeoutMs": { "type": "integer" }
                },
                "required": ["agentId"]
            }
        },
        {
            "name": "session_send",
            "description": "Send a follow-up prompt or mid-run steering instruction to an existing Baton session.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionId": { "type": "string" },
                    "text": { "type": "string" },
                    "steer": { "type": "boolean" },
                    "waitForTurn": { "type": "boolean" },
                    "timeoutMs": { "type": "integer" }
                },
                "required": ["sessionId", "text"]
            }
        },
        {
            "name": "session_read",
            "description": "Read a session's status, transcript messages, pending HITL approvals, and optional git diff.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionId": { "type": "string" },
                    "includeDiff": { "type": "boolean" },
                    "limit": { "type": "integer" }
                },
                "required": ["sessionId"]
            }
        },
        {
            "name": "session_stop",
            "description": "Cancel the current turn or force-stop a Baton session.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "sessionId": { "type": "string" },
                    "force": { "type": "boolean" }
                },
                "required": ["sessionId"]
            }
        }
    ])
}
