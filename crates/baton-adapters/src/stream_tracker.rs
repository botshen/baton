use baton_protocol::{
    now_ms, ApprovalRisk, DriverEvent, DriverEventTx, SessionStatus, ToolStatus, TranscriptItem,
    TranscriptKind, TranscriptRole, UsageStats,
};
use std::collections::HashMap;
use uuid::Uuid;

pub fn normalize_tool_name(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return "tool".to_string();
    }
    // Strip ACP display prefixes like "Run ", "Running ", "Call ", etc.
    let stripped = [
        "Running ",
        "Run ",
        "Calling ",
        "Call ",
        "Using ",
        "Use ",
        "Executing ",
        "Execute ",
    ]
    .iter()
    .find_map(|p| trimmed.strip_prefix(p))
    .unwrap_or(trimmed)
    .trim_end_matches('?')
    .trim();

    match stripped {
        "Bash" | "shell" | "command_execution" | "execute_command" | "run_command" => {
            "bash".to_string()
        }
        "Read" | "read_file" => "read_file".to_string(),
        "Write" | "write_file" => "write_file".to_string(),
        "Edit" | "MultiEdit" | "edit_file" | "file_change" => "edit_file".to_string(),
        "Grep" | "grep_search" => "grep".to_string(),
        "Glob" | "find_by_name" => "find".to_string(),
        "LS" | "list_dir" => "ls".to_string(),
        other => other.to_string(),
    }
}

pub fn classify_tool_risk(tool_name: &str, preview: &str) -> ApprovalRisk {
    let norm = normalize_tool_name(tool_name);
    let lower_preview = preview.to_lowercase();
    if norm == "bash" || norm == "execute" {
        if lower_preview.contains("rm -rf")
            || lower_preview.contains("git push")
            || lower_preview.contains("sudo ")
            || lower_preview.contains("git reset --hard")
        {
            return ApprovalRisk::High;
        }
        return ApprovalRisk::Medium;
    }
    if matches!(
        norm.as_str(),
        "read_file" | "read" | "grep" | "find" | "ls"
    ) {
        return ApprovalRisk::Low;
    }
    ApprovalRisk::Medium
}

pub fn is_edit_or_readonly_tool(tool_name: &str, raw_kind: Option<&str>) -> bool {
    if let Some(k) = raw_kind {
        let kl = k.to_lowercase();
        if matches!(
            kl.as_str(),
            "edit" | "write" | "read" | "search" | "grep" | "find" | "ls"
        ) {
            return true;
        }
    }
    let norm = normalize_tool_name(tool_name);
    matches!(
        norm.as_str(),
        "read_file" | "read" | "write_file" | "write" | "edit_file" | "edit" | "grep" | "find" | "ls"
    )
}

/// Manages open thinking, message, and tool-call transcript items for one turn so every
/// driver (`Pi`, `ACP`, `Claude`, `Codex`, `Cursor`) emits an identical, clean `DriverEvent` stream.
pub struct TurnStreamTracker {
    session_id: String,
    turn_id: Option<String>,
    event_tx: DriverEventTx,
    open_thinking_id: Option<String>,
    open_message_id: Option<String>,
    last_message_id: Option<String>,
    has_emitted_text: bool,
    has_emitted_thinking: bool,
    tool_items: HashMap<String, String>,
    accumulated_usage: UsageStats,
    has_usage: bool,
}

impl TurnStreamTracker {
    pub fn new(session_id: String, turn_id: Option<String>, event_tx: DriverEventTx) -> Self {
        let _ = event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Running,
            message: None,
        });
        Self {
            session_id,
            turn_id,
            event_tx,
            open_thinking_id: None,
            open_message_id: None,
            last_message_id: None,
            has_emitted_text: false,
            has_emitted_thinking: false,
            tool_items: HashMap::new(),
            accumulated_usage: UsageStats::default(),
            has_usage: false,
        }
    }

    pub fn has_emitted_text(&self) -> bool {
        self.has_emitted_text
    }

    pub fn has_emitted_thinking(&self) -> bool {
        self.has_emitted_thinking
    }

    pub fn has_any_activity(&self) -> bool {
        self.has_emitted_text || self.has_emitted_thinking || !self.tool_items.is_empty()
    }

    pub fn close_thinking(&mut self) {
        if let Some(item_id) = self.open_thinking_id.take() {
            let _ = self.event_tx.send(DriverEvent::TranscriptCompleted {
                item_id,
                usage: None,
            });
        }
    }

    pub fn close_message(&mut self, attach_usage: Option<UsageStats>) {
        if let Some(item_id) = self.open_message_id.take() {
            let _ = self.event_tx.send(DriverEvent::TranscriptCompleted {
                item_id,
                usage: attach_usage,
            });
        }
    }

    pub fn push_thinking_delta(&mut self, delta: &str) {
        if delta.is_empty() {
            return;
        }
        self.close_message(None);
        let item_id = match self.open_thinking_id.clone() {
            Some(id) => id,
            None => {
                let id = format!("think-{}", Uuid::new_v4());
                let _ = self.event_tx.send(DriverEvent::TranscriptUpsert {
                    item: TranscriptItem {
                        id: id.clone(),
                        session_id: self.session_id.clone(),
                        turn_id: self.turn_id.clone(),
                        role: TranscriptRole::Assistant,
                        kind: TranscriptKind::Thinking,
                        text: String::new(),
                        tool_name: None,
                        tool_args: None,
                        tool_status: None,
                        tool_output: None,
                        child_session_id: None,
                        streaming: true,
                        created_at: now_ms(),
                        usage: None,
                    },
                });
                self.open_thinking_id = Some(id.clone());
                id
            }
        };
        self.has_emitted_thinking = true;
        let _ = self.event_tx.send(DriverEvent::TranscriptDelta {
            item_id,
            turn_id: self.turn_id.clone(),
            role: TranscriptRole::Assistant,
            kind: TranscriptKind::Thinking,
            delta: delta.to_string(),
        });
    }

    pub fn push_text_delta(&mut self, delta: &str) {
        if delta.is_empty() {
            return;
        }
        self.close_thinking();
        let item_id = match self.open_message_id.clone() {
            Some(id) => id,
            None => {
                let id = format!("msg-{}", Uuid::new_v4());
                let _ = self.event_tx.send(DriverEvent::TranscriptUpsert {
                    item: TranscriptItem {
                        id: id.clone(),
                        session_id: self.session_id.clone(),
                        turn_id: self.turn_id.clone(),
                        role: TranscriptRole::Assistant,
                        kind: TranscriptKind::Message,
                        text: String::new(),
                        tool_name: None,
                        tool_args: None,
                        tool_status: None,
                        tool_output: None,
                        child_session_id: None,
                        streaming: true,
                        created_at: now_ms(),
                        usage: None,
                    },
                });
                self.open_message_id = Some(id.clone());
                self.last_message_id = Some(id.clone());
                id
            }
        };
        self.has_emitted_text = true;
        let _ = self.event_tx.send(DriverEvent::TranscriptDelta {
            item_id,
            turn_id: self.turn_id.clone(),
            role: TranscriptRole::Assistant,
            kind: TranscriptKind::Message,
            delta: delta.to_string(),
        });
    }

    pub fn start_tool_call(
        &mut self,
        raw_call_id: &str,
        raw_name: &str,
        args: Option<serde_json::Value>,
    ) -> String {
        if let Some(existing) = self.tool_items.get(raw_call_id) {
            return existing.clone();
        }
        self.close_thinking();
        self.close_message(None);
        let item_id = format!("tool-{}", Uuid::new_v4());
        let tool_name = normalize_tool_name(raw_name);
        self.tool_items
            .insert(raw_call_id.to_string(), item_id.clone());
        let _ = self.event_tx.send(DriverEvent::ToolCallStarted {
            item_id: item_id.clone(),
            turn_id: self.turn_id.clone(),
            tool_name,
            tool_args: args,
        });
        item_id
    }

    pub fn update_tool_call(
        &mut self,
        raw_call_id: &str,
        fallback_name: &str,
        status: ToolStatus,
        output: Option<String>,
    ) {
        let item_id = match self.tool_items.get(raw_call_id).cloned() {
            Some(id) => id,
            None => self.start_tool_call(raw_call_id, fallback_name, None),
        };
        let _ = self.event_tx.send(DriverEvent::ToolCallUpdated {
            item_id,
            status,
            output,
        });
    }

    pub fn tool_item_id(&self, raw_call_id: &str) -> Option<String> {
        self.tool_items.get(raw_call_id).cloned()
    }

    pub fn add_usage(&mut self, usage: UsageStats) {
        if usage.input_tokens > 0
            || usage.output_tokens > 0
            || usage.cache_read_tokens > 0
            || usage.cost_usd > 0.0
        {
            self.accumulated_usage.accumulate(&usage);
            self.has_usage = true;
        }
    }

    pub fn set_turn_usage(&mut self, usage: UsageStats) {
        if usage.input_tokens > 0
            || usage.output_tokens > 0
            || usage.cache_read_tokens > 0
            || usage.cost_usd > 0.0
        {
            self.accumulated_usage = usage;
            self.has_usage = true;
        }
    }

    pub fn complete_turn(mut self) {
        self.close_thinking();
        let final_usage = self.has_usage.then(|| self.accumulated_usage.clone());
        self.close_message(final_usage.clone());
        if let Some(ref u) = final_usage {
            let _ = self
                .event_tx
                .send(DriverEvent::UsageUpdated { usage: u.clone() });
        }
        let _ = self.event_tx.send(DriverEvent::TurnCompleted {
            turn_id: self.turn_id.take(),
            usage: final_usage,
        });
        let _ = self.event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Idle,
            message: None,
        });
    }

    pub fn abort_turn(mut self, message: Option<String>) {
        self.close_thinking();
        self.close_message(None);
        let _ = self.event_tx.send(DriverEvent::TurnCompleted {
            turn_id: self.turn_id.take(),
            usage: self.has_usage.then(|| self.accumulated_usage.clone()),
        });
        let _ = self.event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Idle,
            message: Some(message.unwrap_or_else(|| "Cancelled".to_string())),
        });
    }

    pub fn fail_turn(mut self, error_message: String, fatal: bool) {
        self.close_thinking();
        self.close_message(None);
        let _ = self.event_tx.send(DriverEvent::Error {
            message: error_message.clone(),
            fatal,
        });
        let _ = self.event_tx.send(DriverEvent::TurnCompleted {
            turn_id: self.turn_id.take(),
            usage: self.has_usage.then(|| self.accumulated_usage.clone()),
        });
        let _ = self.event_tx.send(DriverEvent::StatusChanged {
            status: SessionStatus::Error,
            message: Some(error_message),
        });
    }
}
