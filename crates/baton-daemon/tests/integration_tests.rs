use baton_daemon::{config::DaemonConfig, manager::DaemonState, start_daemon};
use baton_protocol::{
    AgentDriver, ApprovalDecision, ConflictSeverity, DaemonEnvelope, DaemonEvent, FakeAgentDriver,
    SessionDiff, SessionStatus, SessionSummary, VerificationResult, VoiceEventKind, VoiceStatus,
};
use futures::StreamExt;
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::process::Command;

struct TestHarness {
    addr: SocketAddr,
    base_url: String,
    ws_url: String,
    temp_root: PathBuf,
    state: Arc<DaemonState>,
    client: reqwest::Client,
    handle: tokio::task::JoinHandle<anyhow::Result<()>>,
}

impl TestHarness {
    async fn start_with_voice(voice_bin: Option<PathBuf>) -> Self {
        let temp_root = std::env::temp_dir().join(format!("baton-it-{}", uuid::Uuid::new_v4()));
        tokio::fs::create_dir_all(&temp_root).await.unwrap();
        let data_dir = temp_root.join("data");

        let mut cfg = DaemonConfig::default();
        cfg.port = 0;
        cfg.data_dir = data_dir;
        if let Some(vb) = voice_bin {
            cfg.voice_bin = vb;
        }

        let drivers: Vec<Arc<dyn AgentDriver>> = vec![
            Arc::new(FakeAgentDriver::new()),
            Arc::new(FakeAgentDriver::with_identity("fake-b", "Fake Engine B")),
        ];

        let (addr, state, handle) = start_daemon(cfg, drivers).await.unwrap();
        let base_url = format!("http://{addr}");
        let ws_url = format!("ws://{addr}/api/v1/ws");

        Self {
            addr,
            base_url,
            ws_url,
            temp_root,
            state,
            client: reqwest::Client::new(),
            handle,
        }
    }

    async fn start() -> Self {
        Self::start_with_voice(None).await
    }

    async fn create_git_repo(&self, name: &str) -> PathBuf {
        let repo = self.temp_root.join(name);
        tokio::fs::create_dir_all(repo.join("src")).await.unwrap();
        tokio::fs::write(
            repo.join("src/lib.rs"),
            "pub fn alpha() -> i32 {\n    1\n}\n\npub fn beta() -> i32 {\n    2\n}\n\npub fn gamma() -> i32 {\n    3\n}\n",
        )
        .await
        .unwrap();

        let status = Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(["init", "-b", "main"])
            .status()
            .await
            .unwrap();
        assert!(status.success());

        let _ = Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args(["add", "-A"])
            .status()
            .await
            .unwrap();

        let commit = Command::new("git")
            .arg("-C")
            .arg(&repo)
            .args([
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@local",
                "commit",
                "-m",
                "Initial repo commit",
            ])
            .status()
            .await
            .unwrap();
        assert!(commit.success());
        std::fs::canonicalize(&repo).unwrap_or(repo)
    }

    async fn wait_session_status(&self, session_id: &str, expected: SessionStatus) -> Value {
        for _ in 0..80 {
            let resp: Value = self
                .client
                .get(format!("{}/api/v1/sessions/{session_id}", self.base_url))
                .send()
                .await
                .unwrap()
                .json()
                .await
                .unwrap();
            let status: SessionStatus =
                serde_json::from_value(resp["session"]["status"].clone()).unwrap();
            if status == expected {
                return resp;
            }
            tokio::time::sleep(std::time::Duration::from_millis(30)).await;
        }
        panic!("timed out waiting for session {session_id} to reach {expected:?}");
    }
}

impl Drop for TestHarness {
    fn drop(&mut self) {
        self.handle.abort();
        let _ = std::fs::remove_dir_all(&self.temp_root);
    }
}

#[tokio::test]
async fn test_session_lifecycle_sqlite_and_jsonl_persistence() {
    let h = TestHarness::start().await;

    // 1. Health check
    let health: Value = h
        .client
        .get(format!("{}/api/v1/health", h.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["ok"], true);
    assert_eq!(health["port"], h.addr.port());

    // 2. Agent catalog probe
    let agents: Value = h
        .client
        .post(format!("{}/api/v1/agents/probe", h.base_url))
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(agents["agents"].as_array().unwrap().len() >= 2);

    // 3. Create workspace & session with initial prompt
    let ws_dir = h.create_git_repo("demo-ws").await;
    let create_resp: Value = h
        .client
        .post(format!("{}/api/v1/sessions", h.base_url))
        .json(&json!({
            "title": "Lifecycle Check",
            "agentId": "fake",
            "modelId": "fake-reasoning",
            "runtimeMode": "auto-accept-edits",
            "workspacePath": ws_dir.to_string_lossy(),
            "useWorktree": false,
            "initialPrompt": "Explain architecture"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();

    let session_id = create_resp["session"]["id"].as_str().unwrap().to_string();
    let settled = h.wait_session_status(&session_id, SessionStatus::Idle).await;
    let messages = settled["messages"].as_array().unwrap();
    assert!(messages.len() >= 3, "expected user + thinking + assistant items");
    assert!(messages
        .iter()
        .any(|m| m["role"] == "assistant" && m["text"].as_str().unwrap_or("").contains("Explain architecture")));

    // 4. Verify append-only JSONL session log on disk
    let jsonl_path = h
        .state
        .config
        .data_dir
        .join("sessions")
        .join(format!("{session_id}.jsonl"));
    let jsonl_raw = tokio::fs::read_to_string(&jsonl_path).await.unwrap();
    let line_count = jsonl_raw.lines().count();
    assert!(line_count >= 4, "expected streamed envelopes appended to JSONL");
}

#[tokio::test]
async fn test_websocket_reconnect_approval_replay() {
    let h = TestHarness::start().await;
    let ws_dir = h.create_git_repo("appr-ws").await;

    // Connect WS #1
    let (mut ws1, _) = tokio_tungstenite::connect_async(&h.ws_url).await.unwrap();

    // Create session in `approval-required` mode
    let created: Value = h
        .client
        .post(format!("{}/api/v1/sessions", h.base_url))
        .json(&json!({
            "title": "HITL Replay Test",
            "agentId": "fake",
            "runtimeMode": "approval-required",
            "workspacePath": ws_dir.to_string_lossy(),
            "useWorktree": false
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let session_id = created["session"]["id"].as_str().unwrap().to_string();

    // Read initial session.upsert event on WS #1 to capture `last_seq`, then disconnect WS #1!
    let first_frame = tokio::time::timeout(std::time::Duration::from_secs(3), ws1.next())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let env1: DaemonEnvelope = serde_json::from_str(first_frame.to_text().unwrap()).unwrap();
    let last_seq = env1.seq;
    drop(ws1);

    // While WS client is offline, send a prompt that triggers HITL tool approval
    h.client
        .post(format!("{}/api/v1/sessions/{session_id}/messages", h.base_url))
        .json(&json!({
            "text": "Write gated file [write:gated.txt:approved payload]",
            "attachments": [],
            "steer": false
        }))
        .send()
        .await
        .unwrap();

    let waiting = h
        .wait_session_status(&session_id, SessionStatus::WaitingApproval)
        .await;
    assert_eq!(waiting["pendingApprovals"].as_array().unwrap().len(), 1);

    // Reconnect WS #2 with `?since=<last_seq>` and verify `approval.requested` is replayed!
    let reconnect_url = format!("{}?since={last_seq}", h.ws_url);
    let (mut ws2, _) = tokio_tungstenite::connect_async(&reconnect_url)
        .await
        .unwrap();

    let mut replayed_approval_id = None;
    for _ in 0..15 {
        let msg = tokio::time::timeout(std::time::Duration::from_secs(3), ws2.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let env: DaemonEnvelope = serde_json::from_str(msg.to_text().unwrap()).unwrap();
        assert!(env.seq > last_seq);
        if let DaemonEvent::ApprovalRequested { approval, .. } = env.event {
            replayed_approval_id = Some(approval.id);
            break;
        }
    }
    let approval_id = replayed_approval_id.expect("expected approval.requested to replay over WS");

    // Resolve approval via REST and verify turn finishes & writes file
    let resolve_resp = h
        .client
        .post(format!(
            "{}/api/v1/sessions/{session_id}/approvals/{approval_id}",
            h.base_url
        ))
        .json(&json!({ "decision": ApprovalDecision::Allow }))
        .send()
        .await
        .unwrap();
    assert!(resolve_resp.status().is_success());

    let finished = h.wait_session_status(&session_id, SessionStatus::Idle).await;
    assert!(finished["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["kind"] == "tool_call" && m["text"] == "Ran `write_file`"));
    let written = tokio::fs::read_to_string(ws_dir.join("gated.txt"))
        .await
        .unwrap();
    assert_eq!(written, "approved payload");
}

#[tokio::test]
async fn test_parallel_worktree_compare_diff_conflict_radar_review_verify_and_merge() {
    let h = TestHarness::start().await;
    let repo = h.create_git_repo("radar-repo").await;

    // Dispatch parallel compare across `fake` and `fake-b` in isolated git worktrees,
    // both editing overlapping lines in `src/lib.rs`!
    let cmp_resp: Value = h
        .client
        .post(format!("{}/api/v1/sessions/compare", h.base_url))
        .json(&json!({
            "prompt": "Update alpha [write:src/lib.rs:pub fn alpha() -> i32 {\\n    100\\n}\\n]",
            "workspacePath": repo.to_string_lossy(),
            "useWorktree": true,
            "targets": [
                { "agentId": "fake", "runtimeMode": "full-access" },
                { "agentId": "fake-b", "runtimeMode": "full-access" }
            ]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();

    let sessions: Vec<SessionSummary> =
        serde_json::from_value(cmp_resp["sessions"].clone()).unwrap();
    assert_eq!(sessions.len(), 2);
    assert!(sessions[0].use_worktree && sessions[1].use_worktree);
    assert_ne!(sessions[0].worktree_path, sessions[1].worktree_path);

    h.wait_session_status(&sessions[0].id, SessionStatus::Idle)
        .await;
    h.wait_session_status(&sessions[1].id, SessionStatus::Idle)
        .await;

    // 1. Check structured git diff on session 0
    let diff: SessionDiff = h
        .client
        .get(format!("{}/api/v1/sessions/{}/diff", h.base_url, sessions[0].id))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(diff.stats.files_changed, 1);
    assert_eq!(diff.files[0].path, "src/lib.rs");
    assert!(!diff.files[0].hunks.is_empty());

    // 2. Check Live Conflict Radar across parallel worktrees
    let conflicts_val: Value = h
        .client
        .get(format!(
            "{}/api/v1/conflicts?workspacePath={}",
            h.base_url,
            repo.to_string_lossy()
        ))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let conflicts: Vec<baton_protocol::ConflictEntry> =
        serde_json::from_value(conflicts_val["conflicts"].clone()).unwrap();
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0].file_path, "src/lib.rs");
    assert_eq!(conflicts[0].severity, ConflictSeverity::Conflict);
    assert!(!conflicts[0].overlapping_lines.is_empty());
    assert_eq!(conflicts[0].sessions.len(), 2);

    // 3. Submit line-level review comment to session 0
    let rev_resp = h
        .client
        .post(format!(
            "{}/api/v1/sessions/{}/review",
            h.base_url, sessions[0].id
        ))
        .json(&json!({
            "comments": [
                {
                    "filePath": "src/lib.rs",
                    "line": 2,
                    "body": "Use 42 instead [write:src/lib.rs:pub fn alpha() -> i32 {\\n    42\\n}\\n]"
                }
            ],
            "summary": "Adjust return constant"
        }))
        .send()
        .await
        .unwrap();
    assert!(rev_resp.status().is_success());
    h.wait_session_status(&sessions[0].id, SessionStatus::Idle)
        .await;

    // 4. Run verification command in session 0 worktree
    let ver: VerificationResult = h
        .client
        .post(format!(
            "{}/api/v1/sessions/{}/verify",
            h.base_url, sessions[0].id
        ))
        .json(&json!({
            "commands": ["grep -q 42 src/lib.rs"]
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(ver.passed);
    assert_eq!(ver.exit_code, 0);

    // 5. Merge session 0 worktree back into base workspace
    let merge_resp: Value = h
        .client
        .post(format!(
            "{}/api/v1/sessions/{}/merge",
            h.base_url, sessions[0].id
        ))
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(merge_resp["merged"], true);
    let merged_content = tokio::fs::read_to_string(repo.join("src/lib.rs"))
        .await
        .unwrap();
    assert!(merged_content.contains("42"));

    // 6. Delete session 1 with `?cleanupWorktree=true`
    let wt1_path = PathBuf::from(sessions[1].worktree_path.clone().unwrap());
    assert!(wt1_path.exists());
    let del_resp = h
        .client
        .delete(format!(
            "{}/api/v1/sessions/{}?cleanupWorktree=true",
            h.base_url, sessions[1].id
        ))
        .send()
        .await
        .unwrap();
    assert!(del_resp.status().is_success());
    assert!(!wt1_path.exists());
}

#[tokio::test]
async fn test_event_sourced_session_fork_and_handoff() {
    let h = TestHarness::start().await;
    let repo = h.create_git_repo("fork-repo").await;

    let created: Value = h
        .client
        .post(format!("{}/api/v1/sessions", h.base_url))
        .json(&json!({
            "title": "Original Session",
            "agentId": "fake",
            "runtimeMode": "full-access",
            "workspacePath": repo.to_string_lossy(),
            "useWorktree": true,
            "initialPrompt": "Turn 1 [write:draft.md:hello fork]"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let src_id = created["session"]["id"].as_str().unwrap().to_string();
    let settled1 = h.wait_session_status(&src_id, SessionStatus::Idle).await;

    let turn1_last_item_id = settled1["messages"]
        .as_array()
        .unwrap()
        .last()
        .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    // Send a second turn on source session that should NOT be included when forking up to turn 1
    h.client
        .post(format!("{}/api/v1/sessions/{src_id}/messages", h.base_url))
        .json(&json!({ "text": "Turn 2 excluded from fork" }))
        .send()
        .await
        .unwrap();
    h.wait_session_status(&src_id, SessionStatus::Idle).await;

    // Fork from turn 1 onto `fake-b`
    let forked: SessionSummary = h
        .client
        .post(format!("{}/api/v1/sessions/{src_id}/fork", h.base_url))
        .json(&json!({
            "upToItemId": turn1_last_item_id,
            "targetAgentId": "fake-b",
            "title": "Forked onto Fake-B"
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();

    assert_eq!(forked.agent_id, "fake-b");
    assert_eq!(forked.forked_from_session_id.as_deref(), Some(src_id.as_str()));
    assert_eq!(
        forked.forked_up_to_item_id.as_deref(),
        Some(turn1_last_item_id.as_str())
    );

    let fork_detail: Value = h
        .client
        .get(format!("{}/api/v1/sessions/{}", h.base_url, forked.id))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let fork_msgs = fork_detail["messages"].as_array().unwrap();
    assert!(fork_msgs
        .iter()
        .all(|m| !m["text"].as_str().unwrap_or("").contains("Turn 2 excluded")));
    assert!(fork_msgs
        .iter()
        .any(|m| m["role"] == "system" && m["text"].as_str().unwrap_or("").contains("Forked conversation")));

    // Verify uncommitted file `draft.md` carried over to forked worktree
    let fork_wt = PathBuf::from(forked.worktree_path.unwrap());
    assert_eq!(
        tokio::fs::read_to_string(fork_wt.join("draft.md"))
            .await
            .unwrap(),
        "hello fork"
    );
}

#[tokio::test]
async fn test_mcp_orchestrator_and_permission_ceiling() {
    let h = TestHarness::start().await;
    let repo = h.create_git_repo("mcp-repo").await;

    // Create parent session restricted to `approval-required`
    let parent_resp: Value = h
        .client
        .post(format!("{}/api/v1/sessions", h.base_url))
        .json(&json!({
            "title": "Parent Orchestrator",
            "agentId": "fake",
            "runtimeMode": "approval-required",
            "workspacePath": repo.to_string_lossy(),
            "useWorktree": false
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let parent_id = parent_resp["session"]["id"].as_str().unwrap().to_string();
    let parent_meta = h.state.store.get_session_meta(&parent_id).unwrap().unwrap();
    let mcp_url = format!("{}/mcp/{}", h.base_url, parent_meta.mcp_token);

    // 1. MCP `initialize`
    let init_resp: Value = h
        .client
        .post(&mcp_url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2024-11-05" }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        init_resp["result"]["serverInfo"]["name"],
        "baton-orchestrator"
    );

    // 2. MCP `tools/list`
    let list_resp: Value = h
        .client
        .post(&mcp_url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {}
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    let tools = list_resp["result"]["tools"].as_array().unwrap();
    assert_eq!(tools.len(), 7);

    // 3. MCP `tools/call` -> `session_start` attempting privilege escalation (`full-access`)
    let start_resp: Value = h
        .client
        .post(&mcp_url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "session_start",
                "arguments": {
                    "agentId": "fake-b",
                    "title": "Delegated Subagent",
                    "runtimeMode": "full-access",
                    "useWorktree": true,
                    "initialPrompt": "Subtask check",
                    "waitForTurn": true
                }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();

    let structured = &start_resp["result"]["structuredContent"];
    assert_eq!(structured["clampedPermissionCeiling"], true);
    assert_eq!(structured["session"]["runtimeMode"], "approval-required");
    assert_eq!(structured["session"]["parentSessionId"], parent_id);
    let child_id = structured["session"]["id"].as_str().unwrap().to_string();

    // Verify parent transcript received an inline Subagent Delegation card
    let parent_detail: Value = h
        .client
        .get(format!("{}/api/v1/sessions/{parent_id}", h.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(parent_detail["messages"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["kind"] == "subagent" && m["childSessionId"] == child_id));

    // 4. MCP `session_read` & `session_stop`
    let read_resp: Value = h
        .client
        .post(&mcp_url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "session_read",
                "arguments": { "sessionId": child_id, "includeDiff": true }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(read_resp["result"]["isError"], false);

    let stop_resp: Value = h
        .client
        .post(&mcp_url)
        .json(&json!({
            "jsonrpc": "2.0",
            "id": 5,
            "method": "tools/call",
            "params": {
                "name": "session_stop",
                "arguments": { "sessionId": child_id, "force": true }
            }
        }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(
        stop_resp["result"]["structuredContent"]["session"]["status"],
        "stopped"
    );
}

#[tokio::test]
async fn test_voice_helper_streaming_over_websocket() {
    let mock_dir = std::env::temp_dir().join(format!("baton-voice-mock-{}", uuid::Uuid::new_v4()));
    tokio::fs::create_dir_all(&mock_dir).await.unwrap();
    let script_path = mock_dir.join("mock-baton-voice");

    let script = r#"#!/bin/sh
if [ "$1" = "--check" ]; then
  echo '{"type":"status","ok":true,"available":true,"device":"Mock Studio Mic","locale":"zh-CN"}'
  exit 0
fi
echo '{"type":"ready","device":"Mock Studio Mic"}'
echo '{"type":"level","rms":0.42}'
echo '{"type":"partial","text":"帮我重构"}'
read line
echo '{"type":"final","text":"帮我重构认证模块"}'
exit 0
"#;
    tokio::fs::write(&script_path, script).await.unwrap();
    let mut perms = tokio::fs::metadata(&script_path).await.unwrap().permissions();
    perms.set_mode(0o755);
    tokio::fs::set_permissions(&script_path, perms)
        .await
        .unwrap();

    let h = TestHarness::start_with_voice(Some(script_path)).await;
    let (mut ws, _) = tokio_tungstenite::connect_async(&h.ws_url).await.unwrap();

    let st: VoiceStatus = h
        .client
        .get(format!("{}/api/v1/voice/status", h.base_url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(st.available);
    assert_eq!(st.device.as_deref(), Some("Mock Studio Mic"));

    let started: VoiceStatus = h
        .client
        .post(format!("{}/api/v1/voice/start", h.base_url))
        .json(&json!({ "locale": "zh-CN" }))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(started.active);

    let mut saw_partial = false;
    for _ in 0..10 {
        let msg = tokio::time::timeout(std::time::Duration::from_secs(3), ws.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        let env: DaemonEnvelope = serde_json::from_str(msg.to_text().unwrap()).unwrap();
        if let DaemonEvent::VoiceTranscript { kind, text, .. } = env.event {
            if kind == VoiceEventKind::Partial && text == "帮我重构" {
                saw_partial = true;
                break;
            }
        }
    }
    assert!(saw_partial);

    let stopped: VoiceStatus = h
        .client
        .post(format!("{}/api/v1/voice/stop", h.base_url))
        .json(&json!({}))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert!(!stopped.active);
    assert_eq!(stopped.final_text, "帮我重构认证模块");

    let _ = tokio::fs::remove_dir_all(&mock_dir).await;
}

#[tokio::test]
async fn test_default_drivers_discover_real_agy_and_pi_over_rest() {
    let temp_root = std::env::temp_dir().join(format!("baton-live-cat-{}", uuid::Uuid::new_v4()));
    tokio::fs::create_dir_all(&temp_root).await.unwrap();
    let mut cfg = DaemonConfig::default();
    cfg.port = 0;
    cfg.data_dir = temp_root.join("data");

    let (addr, _state, handle) = start_daemon(cfg, baton_daemon::default_drivers())
        .await
        .unwrap();
    let client = reqwest::Client::new();
    // Hit GET /api/v1/agents concurrently right on cold startup to verify singleflight probe_lock
    let url = format!("http://{addr}/api/v1/agents");
    let (r1, r2) = tokio::join!(client.get(&url).send(), client.get(&url).send());
    let resp: Value = r1.unwrap().json().await.unwrap();
    let _resp2: Value = r2.unwrap().json().await.unwrap();

    let agents: Vec<baton_protocol::AgentCatalogEntry> =
        serde_json::from_value(resp["agents"].clone()).unwrap();

    assert!(
        agents.iter().all(|a| a.id != "fake"),
        "FakeAgentDriver should be hidden by default"
    );

    let agy = agents
        .iter()
        .find(|a| a.id == "antigravity")
        .expect("expected antigravity in catalog");
    assert!(agy.available, "expected AGY available: {:?}", agy);
    assert!(!agy.models.is_empty(), "expected AGY models discovered");

    let pi = agents
        .iter()
        .find(|a| a.id == "pi")
        .expect("expected pi in catalog");
    assert!(pi.available, "expected Pi available: {:?}", pi);
    assert!(!pi.models.is_empty(), "expected Pi models discovered");

    handle.abort();
    let _ = tokio::fs::remove_dir_all(&temp_root).await;
}
