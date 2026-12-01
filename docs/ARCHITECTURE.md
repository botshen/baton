# Baton Technical Architecture

Baton is a Rust-native desktop control plane and multi-agent orchestrator that unifies heterogeneous local coding CLIs — **Antigravity (AGY)**, **Pi**, **Claude Code**, **Codex**, **Cursor**, and **Agent Client Protocol (ACP)** engines — behind one deterministic event-sourced daemon, isolated Git worktrees, a permission-clamped MCP server, and a native macOS workspace (`Baton.app`).

For visual tokens, workspace ergonomics, and interaction specifications, see [docs/DESIGN.md](DESIGN.md).

---

## 1. System Topology

Baton decouples UI rendering from process supervision so running agent sessions survive window reloads, support both desktop (`Baton.app`) and headless CLI (`baton`) workflows, and stream real-time deltas over a single sequenced WebSocket bus.

```mermaid
flowchart TB
    subgraph Desktop["macOS Desktop Client (Baton.app)"]
        UI["React 19 + TypeScript Workspace UI"]
        Tauri["Tauri v2 Native Shell & Tray Supervisor"]
        Voice["baton-voice Swift Helper (AVAudioEngine + SFSpeechRecognizer)"]
    end

    CLI["baton CLI (daemon | status | agents | sessions | mcp-stdio)"]

    subgraph Daemon["baton-daemon (Tokio + Axum on 127.0.0.1:19420)"]
        HTTP["REST API (/api/v1/*) + Sequenced WebSocket (/api/v1/ws)"]
        MCP["Scoped MCP Server (/mcp/:session_token)"]
        Mgr["SessionManager & Conflict Radar"]
        Git["Git Worktree, Diff, Review & Verify Engine"]
        Store["SQLite WAL Metadata + Append-Only JSONL Logs (~/.baton/)"]
    end

    subgraph Adapters["baton-adapters (Multi-Protocol Process Supervisor)"]
        AGY["Antigravity (AGY) Driver (ACP JSON-RPC 2.0)"]
        Pi["Pi Driver (pi --mode rpc JSONL)"]
        StreamCLI["Claude Code / Codex / Cursor Drivers (Stream JSONL)"]
        ACPPresets["ACP Presets & Custom Drivers (Devin, Gemini, Copilot, Goose, Kimi, Qwen)"]
    end

    subgraph Repo["Target Git Repository"]
        WT1[".baton/worktrees/sess-a (branch: baton/sessa)"]
        WT2[".baton/worktrees/sess-b (branch: baton/sessb)"]
    end

    UI <-->|"REST + WS (?since_seq)"| HTTP
    UI <-->|"Tauri IPC"| Tauri
    Tauri <-->|"NDJSON stdio"| Voice
    Tauri -->|"Auto-spawn & healthcheck"| HTTP
    CLI <-->|"REST / JSON-RPC"| HTTP
    CLI <-->|"MCP stdio bridge"| MCP

    HTTP --> Mgr
    MCP -->|"clamp_child_mode()"| Mgr
    Mgr --> Store
    Mgr --> Git
    Mgr --> Adapters

    AGY --> WT1
    Pi --> WT2
    StreamCLI --> WT1
    ACPPresets --> WT2
    AGY -.->|"Sub-agent MCP tool calls"| MCP
    Pi -.->|"Sub-agent MCP tool calls"| MCP
```

### Crate & Directory Boundaries

| Component | Path | Key Responsibilities |
| --- | --- | --- |
| **`baton-protocol`** | `crates/baton-protocol` | Zero-IO canonical types, `RuntimeMode` lattice & `clamp_child_mode()`, `DaemonEnvelope`/`DaemonEvent`, `AgentDriver` & `RunningAgentSession` traits, deterministic `FakeAgentDriver`. |
| **`baton-adapters`** | `crates/baton-adapters` | Process-group supervision, macOS GUI `PATH` enrichment, LF-safe JSONL framing, singleflight catalog probing, and concrete drivers for AGY, Pi, Claude Code, Codex, Cursor, and ACP. |
| **`baton-daemon`** | `crates/baton-daemon` | Axum REST + WebSocket server, `SessionManager`, SQLite WAL persistence (`~/.baton/baton.db`), per-session JSONL event logs (`~/.baton/sessions/<id>.jsonl`), Git worktree lifecycle, Conflict Radar, `/mcp/:token` orchestrator, and daemon voice bridge. |
| **`baton-cli`** | `crates/baton-cli` | `baton` binary providing `daemon`, `status`, `agents [--probe]`, `sessions`, and `mcp-stdio` JSON-RPC 2.0 transport bridging. |
| **`baton-desktop`** | `src-tauri` | Tauri v2 macOS overlay window, menu-bar tray icon, cold-Finder `baton-daemon` lifecycle supervision, native folder picker, and `baton-voice` IPC streaming. |
| **`baton-ui`** | `ui` | React 19 + TypeScript + Tailwind v4 desktop control plane supporting Split Compare (`⌘\`), Diff/Review/Verify drawer (`⌘D`), Command Palette (`⌘K`), and Obsidian Dark / Paper Light themes. |
| **`baton-voice`** | `macos-helper` | Standalone Swift binary compiled against `AVFoundation`, `Speech`, and `CoreAudio` with embedded `Info.plist` privacy usage descriptions. |

---

## 2. Canonical Event State Machine & Dual Persistence

Every coding CLI emits wildly different wire formats (ACP JSON-RPC `session/update` notifications, Pi `message_update`/`tool_execution_*` events, Claude `stream-json` chunks, Codex JSONL items). `baton-adapters` normalizes all of them into `DriverEvent`, which `baton-daemon` reduces into a single monotonic stream of `DaemonEnvelope { seq, timestamp, event }`.

```mermaid
stateDiagram-v2
    [*] --> Starting: POST /api/v1/sessions
    Starting --> Running: Driver initialized & prompt dispatched
    Running --> WaitingApproval: DriverEvent::ApprovalRequested
    WaitingApproval --> Running: POST /approvals/:id (Allow / AllowSession)
    WaitingApproval --> Idle: POST /approvals/:id (Deny + turn ends)
    Running --> Idle: DriverEvent::TurnCompleted
    Idle --> Running: POST /api/v1/sessions/:id/messages
    Running --> Stopped: POST /stop or process exit
    Idle --> Stopped: POST /stop
    Starting --> Error: DriverEvent::Error (fatal)
    Running --> Error: DriverEvent::Error (fatal)
```

### Dual Storage Strategy (`~/.baton/`)

1. **SQLite (`WAL` mode, `rusqlite` bundled)** — `~/.baton/baton.db`:
   - Stores indexed `workspaces`, `sessions` metadata (`status`, `runtime_mode`, `worktree_path`, `branch`, `parent_session_id`, `compare_group_id`, `mcp_token`, `usage`), `pending_approvals`, and a bounded ring buffer of sequenced `DaemonEnvelope` rows for instant WebSocket catch-up.
2. **Append-Only Session Logs (JSONL)** — `~/.baton/sessions/<session-id>.jsonl`:
   - Records every normalized transcript upsert, tool execution trace, verification report, and review thread in chronological order.
   - Enables **lossless cross-engine Session Fork / Handoff** (`POST /api/v1/sessions/:id/fork`): Baton slices the source session's transcript up to `upToItemId`, materializes a structured handoff context, and boots a new session on any target engine (for example, forking an **Antigravity** exploration turn into **Pi** or **Claude Code**).
3. **Gapless WebSocket Replay (`/api/v1/ws?since_seq=N`)**:
   - Every `DaemonEnvelope` carries a monotonically increasing `seq: u64`. Reconnecting clients pass their last seen `since_seq` and immediately receive missed envelopes before switching to the live `tokio::sync::broadcast` stream.

---

## 3. MCP Multi-Agent Orchestration & Permission Ceiling

Baton embeds a native JSON-RPC 2.0 **Model Context Protocol (MCP)** server directly inside `baton-daemon` (`POST /mcp/:session_token`), paired with a stdio bridge (`baton mcp-stdio --token <TOKEN>`) for agents that only consume stdio MCP servers.

When Baton launches a parent session, it injects a unique capability token (`mcp_token`) scoped to that session. The parent agent can discover local engines, spawn delegated sub-agents in isolated Git worktrees, steer them, and inspect their diffs using 7 built-in tools:

- `agents_list` — Discover installed engines, versions, and model catalogs.
- `workspaces_list` — Inspect registered repositories, active branches, and dirty file counts.
- `sessions_list` — Query active or child sessions (`parentSessionId`, `workspacePath`).
- `session_start` — Spawn a child coding-agent session (optionally blocking via `waitForTurn`).
- `session_send` — Send follow-up instructions or mid-turn `steer` nudges to a session.
- `session_read` — Read transcript items, pending approvals, and optional unified Git `diff`.
- `session_stop` — Cancel the active turn or terminate a child session.

### Strict `RuntimeMode` Permission Ceiling

To prevent confused-deputy privilege escalation in multi-agent trees, Baton enforces a mathematical permission lattice in `baton_protocol::clamp_child_mode`:

```mermaid
flowchart LR
    subgraph Lattice["RuntimeMode Privilege Lattice"]
        R0["Rank 0: approval-required"] --> R1["Rank 1: auto-accept-edits"]
        R1 --> R2["Rank 2: full-access"]
    end

    Parent["Parent Session (mode = M_p)"] -->|"MCP tools/call: session_start(requested = M_r)"| Clamp["effective = min(M_p, M_r)"]
    Clamp --> Child["Child Session (never exceeds M_p)"]
```

If a parent session running under `approval-required` attempts to spawn a sub-agent requesting `full-access`, `baton-daemon` deterministically clamps the child session to `approval-required` and records `"clampedPermissionCeiling": true` in the MCP response.

---

## 4. Git Worktree Isolation, Conflict Radar, Review & Verify

Running multiple coding agents in the same working directory causes immediate index locks and overwritten edits. Baton solves this with first-class Git worktree isolation and proactive conflict analysis.

```mermaid
flowchart LR
    Prompt["Compare / Parallel Prompt"] --> WT_A["Worktree A (.baton/worktrees/sess-a -> baton/sessa)"]
    Prompt --> WT_B["Worktree B (.baton/worktrees/sess-b -> baton/sessb)"]

    WT_A --> DiffA["Structured Hunk Parser (DiffFile / LineRange)"]
    WT_B --> DiffB["Structured Hunk Parser (DiffFile / LineRange)"]

    DiffA & DiffB --> Radar["Conflict Radar (Pairwise File & LineRange Intersection)"]
    Radar -->|"Same file, disjoint lines"| Warn["Severity: Warning"]
    Radar -->|"Overlapping line ranges"| Crit["Severity: Conflict (WS conflicts.updated)"]

    DiffA --> Review["Inline Line Review -> Structured Agent Prompt"]
    DiffA --> Verify["Automated Verify Runner (cargo test / pnpm build / etc.)"]
    Verify -->|"Exit Code 0"| Merge["Fast-Forward / 3-Way Worktree Merge"]
```

1. **Isolated Worktrees**: When `useWorktree: true` (default for Compare and MCP `session_start`), `crates/baton-daemon/src/git.rs` provisions `.baton/worktrees/<session-id>` on branch `baton/<short-id>` off the workspace's current `HEAD`.
2. **Live Conflict Radar (`GET /api/v1/conflicts` & `conflicts.updated`)**: Baton parses `git diff` unified hunk headers (`@@ -old_start,old_lines +new_start,new_lines @@`) across all active worktrees in the same repository:
   - **`Warning`**: Two active sessions modify the same file in non-overlapping line ranges.
   - **`Conflict`**: `LineRange::intersection` detects overlapping modified line ranges (`start_a <= end_b && start_b <= end_a`), surfacing exact colliding line numbers in the top titlebar badge before merge.
3. **Line-Level Diff Review (`POST /api/v1/sessions/:id/review`)**: Clicking any diff line in the right drawer attaches a `ReviewComment { filePath, line, hunkContext, body }`. Submitting a review formats all anchored comments with surrounding diff context and dispatches a follow-up turn to the session's agent.
4. **Automated Verification (`POST /api/v1/sessions/:id/verify`) & Merge (`POST /api/v1/sessions/:id/merge`)**: Executes custom or auto-detected project checks (`Cargo.toml` -> `cargo test`, `package.json` -> test/build scripts), records `VerificationResult` (`exitCode`, `stdout`, `stderr`, `durationMs`) in the session transcript, and merges verified changes cleanly back into the base branch.

---

## 5. Native macOS Voice Dictation Pipeline (`⌘⇧M`)

WebViews inside desktop shells often suffer from flaky microphone permission prompts or missing speech recognition engines. Baton ships `macos-helper/baton-voice.swift`, compiled to a standalone Mach-O arm64 binary with an embedded `__TEXT,__info_plist` section.

```mermaid
sequenceDiagram
    participant User
    participant UI as Composer UI (⌘⇧M)
    participant Shell as Tauri Shell / Daemon
    participant Helper as baton-voice (Swift)

    User->>UI: Press Mic / ⌘⇧M
    UI->>Shell: voice_start(locale: "zh-CN" | "en-US")
    Shell->>Helper: Spawn `baton-voice --listen --locale ...`
    Helper-->>Shell: {"type":"ready","device":"MacBook Pro Microphone"}
    loop Real-Time Audio & Speech Stream (~20 Hz)
        Helper-->>Shell: {"type":"level","rms":0.38}
        Helper-->>Shell: {"type":"partial","text":"Refactor auth middleware"}
        Shell-->>UI: Tauri event / WS `voice.transcript`
        UI->>UI: Render 16-bar RMS meter & non-destructive draft preview
    end
    User->>UI: Stop Dictation (⌘⇧M)
    UI->>Shell: voice_stop()
    Shell->>Helper: Write "stop\n" to stdin
    Helper-->>Shell: {"type":"final","text":"Refactor auth middleware and add tests"}
    Shell-->>UI: Commit dictated text cleanly to Composer draft
```

---

## 6. Deterministic Multi-Tier Test Architecture

Baton is engineered so every protocol edge case, permission gate, and Git worktree operation can be verified deterministically in milliseconds without network calls or paid LLM tokens, complemented by live local-CLI smoke tests:

1. **Protocol Invariants (`crates/baton-protocol`)**: Unit-tests `RuntimeMode` rank ordering, `clamp_child_mode` privilege ceilings, `LineRange` overlap math, and `FakeAgentDriver` scripted scenarios (`approval`, `edit:<file>`, `error`, normal streaming).
2. **Adapter Wire Simulations (`crates/baton-adapters/tests/mock_drivers.rs`)**: Spawns executable mock Node.js processes speaking real ACP JSON-RPC 2.0 (`initialize`, `session/new`, `session/prompt`, `session/update`, `session/request_permission`), Pi RPC JSONL, Claude `stream-json`, Codex JSONL, and Cursor JSONL — verifying `\n`-only framing (preserving `\r` progress bars), tool call lifecycle correlation, and concurrent HITL approval unblocking.
3. **Full Daemon Integration Suite (`crates/baton-daemon/tests/integration_tests.rs`)**: Boots ephemeral `baton-daemon` instances over real TCP/WebSocket ports against temporary Git repositories to test SQLite WAL persistence, JSONL recovery, `?since_seq` WebSocket replay, parallel worktree Compare, live `ConflictSeverity::Conflict` detection, line review dispatch, `Verify` execution, worktree `Merge`, cross-engine `Fork`, MCP permission clamping, and mock `baton-voice` streaming.
4. **Live Engine Verification (`crates/baton-adapters/tests/live_smoke.rs`)**: Exercises real cold-start concurrent `probe_all()` singleflight deduplication and live bidirectional prompt turns against installed **Antigravity (`agy`)** and **Pi (`pi`)** binaries.
