use baton_adapters::{
    AcpAgentDriver, ClaudeCliDriver, CodexCliDriver, CursorCliDriver, PiRpcDriver,
};
use baton_protocol::{
    AgentDriver, ApprovalDecision, DriverEvent, PromptInput, RuntimeMode, SessionLaunchConfig,
    SessionStatus, ToolStatus, TranscriptKind,
};
use std::collections::HashMap;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::time::Duration;
use tokio::sync::mpsc;
use uuid::Uuid;

fn write_executable_script(dir: &PathBuf, name: &str, body: &str) -> PathBuf {
    std::fs::create_dir_all(dir).unwrap();
    let path = dir.join(name);
    std::fs::write(&path, body).unwrap();
    let mut perms = std::fs::metadata(&path).unwrap().permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&path, perms).unwrap();
    path
}

#[tokio::test]
async fn mock_acp_driver_streams_deltas_and_bridges_hitl_approvals() {
    let tmp = std::env::temp_dir().join(format!("baton-mock-acp-{}", Uuid::new_v4()));
    let mock_script = write_executable_script(
        &tmp,
        "mock-acp.mjs",
        r#"#!/usr/bin/env node
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl).replace(/\r$/, "");
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    handle(msg);
  }
});

let pendingPromptId = null;

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

function handle(msg) {
  if (msg.method === "initialize") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
        agentInfo: { name: "Mock ACP", version: "1.0.0" }
      }
    });
  } else if (msg.method === "session/new") {
    send({
      jsonrpc: "2.0",
      id: msg.id,
      result: {
        sessionId: "acp-sess-123",
        models: { availableModels: [{ modelId: "mock-model-high", name: "Mock Model High" }] },
        modes: { currentModeId: "default", availableModes: [{ id: "default" }, { id: "accept-edits" }, { id: "auto" }] }
      }
    });
  } else if (msg.method === "session/set_mode" || msg.method === "session/set_model" || msg.method === "session/set_config_option") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "session/prompt") {
    pendingPromptId = msg.id;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp-sess-123",
        update: { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "Planning edit..." } }
      }
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: {
        sessionId: "acp-sess-123",
        update: {
          sessionUpdate: "tool_call",
          toolCallId: "tc_1",
          title: "Run bash",
          kind: "execute",
          rawInput: { command: "echo hi" },
          status: "pending"
        }
      }
    });
    send({
      jsonrpc: "2.0",
      id: 99,
      method: "session/request_permission",
      params: {
        sessionId: "acp-sess-123",
        toolCall: { toolCallId: "tc_1", title: "Run bash", kind: "execute", rawInput: { command: "echo hi" } },
        options: [
          { optionId: "opt_allow_once", name: "Allow once", kind: "allow_once" },
          { optionId: "opt_reject", name: "Reject", kind: "reject_once" }
        ]
      }
    });
  } else if (msg.id === 99 && msg.result) {
    const selected = msg.result.outcome?.optionId;
    if (selected === "opt_allow_once") {
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "acp-sess-123",
          update: {
            sessionUpdate: "tool_call_update",
            toolCallId: "tc_1",
            status: "completed",
            content: [{ type: "text", text: "hi\n" }]
          }
        }
      });
      // Include U+2028 inside JSON string to verify strict LF-only splitting!
      send({
        jsonrpc: "2.0",
        method: "session/update",
        params: {
          sessionId: "acp-sess-123",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hello\u2028World!" } }
        }
      });
      send({
        jsonrpc: "2.0",
        id: pendingPromptId,
        result: {
          stopReason: "end_turn",
          usage: { inputTokens: 120, outputTokens: 30, cachedReadTokens: 20, totalTokens: 150 }
        }
      });
    }
  }
}
"#,
    );

    let driver = AcpAgentDriver::antigravity().with_binary(&mock_script, vec![]);
    let (tx, mut rx) = mpsc::unbounded_channel();

    let session = driver
        .start_session(
            SessionLaunchConfig {
                session_id: "s-acp".to_string(),
                agent_id: "antigravity".to_string(),
                model_id: Some("mock-model-high".to_string()),
                effort: Some("high".to_string()),
                runtime_mode: RuntimeMode::ApprovalRequired,
                cwd: tmp.clone(),
                system_prompt: Some("Be concise.".to_string()),
                resume_token: None,
                mcp_server: None,
                env: HashMap::new(),
            },
            tx,
        )
        .await
        .unwrap();

    session
        .send_prompt(PromptInput {
            turn_id: "turn-1".to_string(),
            text: "Say hello".to_string(),
            attachments: vec![],
            steer: false,
        })
        .await
        .unwrap();

    let mut resume_tok = None;
    let mut text_collected = String::new();
    let mut thinking_collected = String::new();
    let mut saw_approval = false;
    let mut saw_tool_completed = false;
    let mut final_usage = None;

    let deadline = tokio::time::Instant::now() + Duration::from_secs(10);
    while tokio::time::Instant::now() < deadline {
        let ev = tokio::time::timeout(Duration::from_secs(5), rx.recv())
            .await
            .unwrap()
            .unwrap();
        match ev {
            DriverEvent::ResumeToken { token } => resume_tok = Some(token),
            DriverEvent::TranscriptDelta { kind, delta, .. } => match kind {
                TranscriptKind::Thinking => thinking_collected.push_str(&delta),
                TranscriptKind::Message => text_collected.push_str(&delta),
                _ => {}
            },
            DriverEvent::ApprovalRequested { approval } => {
                saw_approval = true;
                session
                    .resolve_approval(&approval.id, ApprovalDecision::Allow, None)
                    .await
                    .unwrap();
            }
            DriverEvent::ToolCallUpdated { status, .. } => {
                if status == ToolStatus::Completed {
                    saw_tool_completed = true;
                }
            }
            DriverEvent::TurnCompleted { usage, .. } => {
                final_usage = usage;
                break;
            }
            _ => {}
        }
    }

    assert_eq!(resume_tok.as_deref(), Some("acp-sess-123"));
    assert_eq!(thinking_collected, "Planning edit...");
    assert!(saw_approval);
    assert!(saw_tool_completed);
    assert_eq!(text_collected, "Hello\u{2028}World!");
    let u = final_usage.expect("expected usage stats");
    assert_eq!(u.input_tokens, 100);
    assert_eq!(u.cache_read_tokens, 20);
    assert_eq!(u.output_tokens, 30);

    session.stop(true).await.unwrap();
    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn mock_pi_rpc_driver_streams_and_handles_failover_and_approval() {
    let tmp = std::env::temp_dir().join(format!("baton-mock-pi-{}", Uuid::new_v4()));
    let mock_script = write_executable_script(
        &tmp,
        "mock-pi.mjs",
        r#"#!/usr/bin/env node
let buf = "";
let currentModel = { provider: "gw", id: "cpa/broken" };

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", chunk => {
  buf += chunk;
  let nl;
  while ((nl = buf.indexOf("\n")) !== -1) {
    const line = buf.slice(0, nl).replace(/\r$/, "");
    buf = buf.slice(nl + 1);
    if (!line.trim()) continue;
    const cmd = JSON.parse(line);
    if (cmd.type === "extension_ui_response") {
      if (cmd.confirmed) {
        send({ type: "message_update", assistantMessageEvent: { type: "text_start", contentIndex: 0 } });
        send({ type: "message_update", assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "Approved Pi Reply" } });
        send({ type: "message_update", assistantMessageEvent: { type: "text_end", contentIndex: 0, content: "Approved Pi Reply" } });
        send({
          type: "message_end",
          message: {
            role: "assistant",
            content: [{ type: "text", text: "Approved Pi Reply" }],
            stopReason: "stop",
            usage: { input: 50, output: 12, cacheRead: 5, cost: { total: 0.002 } }
          }
        });
        send({ type: "agent_settled", aborted: false });
      }
      continue;
    }
    if (cmd.type === "get_available_models") {
      send({
        id: cmd.id,
        type: "response",
        command: "get_available_models",
        success: true,
        data: {
          models: [
            { id: "cpa/broken", name: "Broken", provider: "gw", reasoning: true, input: ["text"] },
            { id: "mlamp/deepseek-v4.1-flash", name: "Working", provider: "gw", reasoning: true, input: ["text", "image"] }
          ]
        }
      });
    } else if (cmd.type === "get_state") {
      send({
        id: cmd.id,
        type: "response",
        command: "get_state",
        success: true,
        data: { model: currentModel, sessionId: "pi-sess-42", thinkingLevel: "medium" }
      });
    } else if (cmd.type === "set_model") {
      currentModel = { provider: cmd.provider, id: cmd.modelId };
      send({ id: cmd.id, type: "response", command: "set_model", success: true, data: currentModel });
    } else if (cmd.type === "set_thinking_level") {
      send({ id: cmd.id, type: "response", command: "set_thinking_level", success: true });
    } else if (cmd.type === "prompt") {
      send({ id: cmd.id, type: "response", command: "prompt", success: true, data: { disposition: "started" } });
      // Passive widget noise should be ignored cleanly
      send({ type: "extension_ui_request", id: "w1", method: "setWidget", widgetKey: "status" });
      // Interactive confirm should trigger ApprovalRequested!
      send({ type: "extension_ui_request", id: "confirm_1", method: "confirm", title: "Allow bash?", message: "ls -la" });
    } else if (cmd.type === "abort") {
      send({ id: cmd.id, type: "response", command: "abort", success: true });
    }
  }
});
"#,
    );

    let driver = PiRpcDriver::with_binary(&mock_script, false);
    let catalog = driver.probe().await.unwrap();
    assert!(catalog.available);
    assert_eq!(catalog.models[0].id, "mlamp/deepseek-v4.1-flash");

    let (tx, mut rx) = mpsc::unbounded_channel();
    let session = driver
        .start_session(
            SessionLaunchConfig {
                session_id: "s-pi".to_string(),
                agent_id: "pi".to_string(),
                model_id: None,
                effort: Some("high".to_string()),
                runtime_mode: RuntimeMode::ApprovalRequired,
                cwd: tmp.clone(),
                system_prompt: None,
                resume_token: None,
                mcp_server: None,
                env: HashMap::new(),
            },
            tx,
        )
        .await
        .unwrap();

    session
        .send_prompt(PromptInput {
            turn_id: "t-pi-1".to_string(),
            text: "Run ls".to_string(),
            attachments: vec![],
            steer: false,
        })
        .await
        .unwrap();

    let mut reply = String::new();
    let mut approved = false;
    let mut turn_done = false;
    while let Some(ev) = tokio::time::timeout(Duration::from_secs(5), rx.recv())
        .await
        .unwrap()
    {
        match ev {
            DriverEvent::ApprovalRequested { approval } => {
                approved = true;
                assert_eq!(approval.tool_name, "bash");
                session
                    .resolve_approval(&approval.id, ApprovalDecision::Allow, None)
                    .await
                    .unwrap();
            }
            DriverEvent::TranscriptDelta {
                kind: TranscriptKind::Message,
                delta,
                ..
            } => {
                reply.push_str(&delta);
            }
            DriverEvent::TurnCompleted { usage, .. } => {
                let u = usage.unwrap();
                assert_eq!(u.input_tokens, 50);
                assert_eq!(u.output_tokens, 12);
                turn_done = true;
                break;
            }
            _ => {}
        }
    }

    assert!(approved);
    assert!(turn_done);
    assert_eq!(reply, "Approved Pi Reply");

    session.stop(true).await.unwrap();
    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn mock_cli_drivers_claude_codex_cursor_stream_cleanly() {
    let tmp = std::env::temp_dir().join(format!("baton-mock-cli-{}", Uuid::new_v4()));

    // 1. Mock Claude
    let claude_bin = write_executable_script(
        &tmp,
        "mock-claude.mjs",
        r#"#!/usr/bin/env node
process.stdin.resume();
process.stdin.on("end", () => {
  const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
  out({ session_id: "claude-thread-1", type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Claude OK" } } });
  out({ session_id: "claude-thread-1", type: "result", is_error: false, usage: { input_tokens: 10, output_tokens: 4, cache_read_input_tokens: 2 }, total_cost_usd: 0.001 });
});
"#,
    );
    let claude = ClaudeCliDriver::with_binary(&claude_bin);
    let (tx, mut rx) = mpsc::unbounded_channel();
    let sess = claude
        .start_session(
            SessionLaunchConfig {
                session_id: "sc".to_string(),
                agent_id: "claude".to_string(),
                model_id: None,
                effort: None,
                runtime_mode: RuntimeMode::FullAccess,
                cwd: tmp.clone(),
                system_prompt: None,
                resume_token: None,
                mcp_server: None,
                env: HashMap::new(),
            },
            tx,
        )
        .await
        .unwrap();
    sess.send_prompt(PromptInput {
        turn_id: "tc1".to_string(),
        text: "hi".to_string(),
        attachments: vec![],
        steer: false,
    })
    .await
    .unwrap();
    let mut claude_text = String::new();
    while let Some(ev) = rx.recv().await {
        match ev {
            DriverEvent::TranscriptDelta { delta, .. } => claude_text.push_str(&delta),
            DriverEvent::TurnCompleted { .. } => break,
            _ => {}
        }
    }
    assert_eq!(claude_text, "Claude OK");

    // 2. Mock Codex
    let codex_bin = write_executable_script(
        &tmp,
        "mock-codex.mjs",
        r#"#!/usr/bin/env node
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
out({ type: "thread.started", thread_id: "codex-thread-9" });
out({ type: "item.updated", item: { id: "m1", type: "agent_message", text: "Codex " } });
out({ type: "item.completed", item: { id: "m1", type: "agent_message", text: "Codex OK" } });
out({ type: "turn.completed", usage: { input_tokens: 25, cached_input_tokens: 5, output_tokens: 6 } });
"#,
    );
    let codex = CodexCliDriver::with_binary(&codex_bin);
    let (tx2, mut rx2) = mpsc::unbounded_channel();
    let sess2 = codex
        .start_session(
            SessionLaunchConfig {
                session_id: "sx".to_string(),
                agent_id: "codex".to_string(),
                model_id: None,
                effort: None,
                runtime_mode: RuntimeMode::FullAccess,
                cwd: tmp.clone(),
                system_prompt: None,
                resume_token: None,
                mcp_server: None,
                env: HashMap::new(),
            },
            tx2,
        )
        .await
        .unwrap();
    sess2
        .send_prompt(PromptInput {
            turn_id: "tx1".to_string(),
            text: "hi".to_string(),
            attachments: vec![],
            steer: false,
        })
        .await
        .unwrap();
    let mut codex_text = String::new();
    while let Some(ev) = rx2.recv().await {
        match ev {
            DriverEvent::TranscriptDelta { delta, .. } => codex_text.push_str(&delta),
            DriverEvent::TurnCompleted { .. } => break,
            _ => {}
        }
    }
    assert_eq!(codex_text, "Codex OK");

    // 3. Mock Cursor
    let cursor_bin = write_executable_script(
        &tmp,
        "mock-cursor.mjs",
        r#"#!/usr/bin/env node
const out = (o) => process.stdout.write(JSON.stringify(o) + "\n");
out({ type: "assistant", message: { content: [{ type: "text", text: "Cursor OK" }] } });
out({ type: "result", usage: { inputTokens: 8, outputTokens: 3 } });
"#,
    );
    let cursor = CursorCliDriver::with_binary(&cursor_bin);
    let (tx3, mut rx3) = mpsc::unbounded_channel();
    let sess3 = cursor
        .start_session(
            SessionLaunchConfig {
                session_id: "su".to_string(),
                agent_id: "cursor".to_string(),
                model_id: None,
                effort: None,
                runtime_mode: RuntimeMode::FullAccess,
                cwd: tmp.clone(),
                system_prompt: None,
                resume_token: None,
                mcp_server: Some(baton_protocol::McpServerEndpoint::default()),
                env: HashMap::new(),
            },
            tx3,
        )
        .await
        .unwrap();
    sess3
        .send_prompt(PromptInput {
            turn_id: "tu1".to_string(),
            text: "hi".to_string(),
            attachments: vec![],
            steer: false,
        })
        .await
        .unwrap();
    let mut cursor_text = String::new();
    let mut saw_idle = false;
    while let Some(ev) = rx3.recv().await {
        match ev {
            DriverEvent::TranscriptDelta { delta, .. } => cursor_text.push_str(&delta),
            DriverEvent::StatusChanged {
                status: SessionStatus::Idle,
                ..
            } => {
                if !cursor_text.is_empty() {
                    saw_idle = true;
                    break;
                }
            }
            _ => {}
        }
    }
    assert_eq!(cursor_text, "Cursor OK");
    assert!(saw_idle);

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn process_group_cleanup_reaps_spawned_grandchild_processes() {
    let tmp = std::env::temp_dir().join(format!("baton-pgid-test-{}", Uuid::new_v4()));
    let pid_file = tmp.join("grandchild.pid");
    let script = write_executable_script(
        &tmp,
        "spawner.sh",
        &format!(
            "#!/bin/sh\nsleep 60 &\necho $! > \"{}\"\nsleep 60\n",
            pid_file.display()
        ),
    );

    let env = baton_adapters::build_child_env(&HashMap::new(), &[]);
    let mut spawned =
        baton_adapters::spawn_supervised_process(&script, &[], &tmp, &env).unwrap();

    // Wait for grandchild PID file to appear
    let mut grandchild_pid: Option<i32> = None;
    for _ in 0..30 {
        if let Ok(raw) = std::fs::read_to_string(&pid_file) {
            if let Ok(pid) = raw.trim().parse::<i32>() {
                grandchild_pid = Some(pid);
                break;
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    let gpid = grandchild_pid.expect("grandchild pid recorded");
    assert_eq!(unsafe { libc::kill(gpid, 0) }, 0, "grandchild should be alive");

    spawned
        .group
        .terminate_gracefully(Duration::from_millis(150))
        .await;
    let _ = spawned.child.wait().await;
    tokio::time::sleep(Duration::from_millis(80)).await;

    let alive_after = unsafe { libc::kill(gpid, 0) == 0 };
    assert!(
        !alive_after,
        "grandchild process {gpid} should be reaped with process group"
    );

    let _ = std::fs::remove_dir_all(&tmp);
}

