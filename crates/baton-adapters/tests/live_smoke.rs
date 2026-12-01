use baton_adapters::{AdapterRegistry, AcpAgentDriver, PiRpcDriver};
use baton_protocol::{
    AgentDriver, DriverEvent, PromptInput, RuntimeMode, SessionLaunchConfig, TranscriptKind,
};
use std::collections::HashMap;
use std::time::Duration;
use tokio::sync::mpsc;
use uuid::Uuid;

#[tokio::test]
async fn live_probe_discovers_agy_pi_claude_codex_cursor_with_real_models() {
    let registry = AdapterRegistry::new_default();
    // Fire 4 concurrent cold-start probes to verify singleflight deduplication & 12s timeout!
    let (catalog, c2, c3, c4) = tokio::join!(
        registry.probe_all(),
        registry.probe_all(),
        registry.probe_all(),
        registry.probe_all()
    );
    for cat in [&catalog, &c2, &c3, &c4] {
        let agy_entry = cat.iter().find(|e| e.id == "antigravity").unwrap();
        assert!(
            agy_entry.models.len() >= 5,
            "concurrent cold-start probe must never fall back to 1 default model, got: {:?}",
            agy_entry.models
        );
    }

    let agy = catalog
        .iter()
        .find(|e| e.id == "antigravity")
        .expect("antigravity entry present");
    assert!(agy.available, "agy must be available: {:?}", agy);
    assert!(
        agy.models.len() >= 5,
        "agy should report real models from `agy models`, got: {:?}",
        agy.models
    );
    assert!(
        agy.models.iter().any(|m| m.id.contains("gemini") || m.id.contains("claude")),
        "agy models should include real Gemini/Claude models: {:?}",
        agy.models
    );

    let pi = catalog
        .iter()
        .find(|e| e.id == "pi")
        .expect("pi entry present");
    assert!(pi.available, "pi must be available: {:?}", pi);
    assert!(
        !pi.models.is_empty(),
        "pi should report real models from `get_available_models`"
    );

    for installed_id in ["claude", "codex", "cursor"] {
        let entry = catalog
            .iter()
            .find(|e| e.id == installed_id)
            .unwrap_or_else(|| panic!("{installed_id} entry missing"));
        assert!(
            entry.available,
            "installed CLI `{installed_id}` should be available: {:?}",
            entry
        );
    }
}

#[tokio::test]
async fn live_roundtrip_prompt_against_real_agy_and_real_pi() {
    let tmp_agy = std::env::temp_dir().join(format!("baton-live-agy-{}", Uuid::new_v4()));
    let tmp_pi = std::env::temp_dir().join(format!("baton-live-pi-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&tmp_agy).unwrap();
    std::fs::create_dir_all(&tmp_pi).unwrap();

    // Run AGY and Pi live round-trips concurrently!
    let agy_fut = async {
        let driver = AcpAgentDriver::antigravity();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let session = driver
            .start_session(
                SessionLaunchConfig {
                    session_id: "live-agy-1".to_string(),
                    agent_id: "antigravity".to_string(),
                    model_id: None,
                    effort: Some("low".to_string()),
                    runtime_mode: RuntimeMode::FullAccess,
                    cwd: tmp_agy.clone(),
                    system_prompt: None,
                    resume_token: None,
                    mcp_server: None,
                    env: HashMap::new(),
                },
                tx,
            )
            .await
            .expect("start real AGY session");

        session
            .send_prompt(PromptInput {
                turn_id: "turn-agy-1".to_string(),
                text: "Reply with the single word BATON_AGY_OK and do not call any tools."
                    .to_string(),
                attachments: vec![],
                steer: false,
            })
            .await
            .expect("send prompt to real AGY");

        let mut text = String::new();
        let mut completed = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(45);
        while tokio::time::Instant::now() < deadline {
            if let Ok(Some(ev)) = tokio::time::timeout(Duration::from_secs(30), rx.recv()).await {
                match ev {
                    DriverEvent::TranscriptDelta {
                        kind: TranscriptKind::Message,
                        delta,
                        ..
                    } => text.push_str(&delta),
                    DriverEvent::TurnCompleted { .. } => {
                        completed = true;
                        break;
                    }
                    DriverEvent::Error { message, .. } => {
                        panic!("AGY live prompt errored: {message}");
                    }
                    _ => {}
                }
            }
        }
        session.stop(true).await.unwrap();
        assert!(completed, "AGY turn did not complete");
        assert!(
            text.contains("BATON_AGY_OK"),
            "Expected BATON_AGY_OK from AGY, got: {text:?}"
        );
    };

    let pi_fut = async {
        let driver = PiRpcDriver::new();
        let (tx, mut rx) = mpsc::unbounded_channel();
        let session = driver
            .start_session(
                SessionLaunchConfig {
                    session_id: "live-pi-1".to_string(),
                    agent_id: "pi".to_string(),
                    model_id: None,
                    effort: Some("low".to_string()),
                    runtime_mode: RuntimeMode::FullAccess,
                    cwd: tmp_pi.clone(),
                    system_prompt: None,
                    resume_token: None,
                    mcp_server: None,
                    env: HashMap::new(),
                },
                tx,
            )
            .await
            .expect("start real Pi session");

        session
            .send_prompt(PromptInput {
                turn_id: "turn-pi-1".to_string(),
                text: "Reply with the single word BATON_PI_OK and do not call any tools."
                    .to_string(),
                attachments: vec![],
                steer: false,
            })
            .await
            .expect("send prompt to real Pi");

        let mut text = String::new();
        let mut completed = false;
        let deadline = tokio::time::Instant::now() + Duration::from_secs(45);
        while tokio::time::Instant::now() < deadline {
            if let Ok(Some(ev)) = tokio::time::timeout(Duration::from_secs(30), rx.recv()).await {
                match ev {
                    DriverEvent::TranscriptDelta {
                        kind: TranscriptKind::Message,
                        delta,
                        ..
                    } => text.push_str(&delta),
                    DriverEvent::TurnCompleted { .. } => {
                        completed = true;
                        break;
                    }
                    DriverEvent::Error { message, .. } => {
                        panic!("Pi live prompt errored: {message}");
                    }
                    _ => {}
                }
            }
        }
        session.stop(true).await.unwrap();
        assert!(completed, "Pi turn did not complete");
        assert!(
            text.contains("BATON_PI_OK"),
            "Expected BATON_PI_OK from Pi, got: {text:?}"
        );
    };

    tokio::join!(agy_fut, pi_fut);

    let _ = std::fs::remove_dir_all(&tmp_agy);
    let _ = std::fs::remove_dir_all(&tmp_pi);
}
