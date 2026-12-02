<div align="center">
  <img src="assets/icon.png" alt="Baton Logo" width="96" height="96" />

  # Baton

  **A Rust-native desktop control plane for orchestrating local coding agents — Antigravity (AGY), Pi, Claude Code, Codex, Cursor & ACP.**

  <p>
    <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
  </p>

  <p>
    <a href="https://github.com/botshen/baton/releases/latest"><img src="https://img.shields.io/github/v/release/botshen/baton?style=flat-square&label=macOS%20Release&color=2563EB" alt="Latest Release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-334155?style=flat-square" alt="MIT License" /></a>
    <a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/Architecture-Rust%20%2B%20Tauri%20v2-0F172A?style=flat-square" alt="Architecture" /></a>
    <a href="docs/DESIGN.md"><img src="https://img.shields.io/badge/Design-Obsidian%20%26%20Paper-475569?style=flat-square" alt="Design System" /></a>
  </p>

  <p>
    <a href="https://github.com/botshen/baton/releases/latest">Download for macOS (<code>.dmg</code>)</a> ·
    <a href="#quickstart">Quickstart</a> ·
    <a href="docs/ARCHITECTURE.md">Architecture</a> ·
    <a href="docs/DESIGN.md">Design System</a>
  </p>
</div>

---

<p align="center">
  <img src="assets/screenshots/launchpad.png" alt="Baton Launchpad — Discovering Antigravity (AGY) and Pi engines on macOS" width="100%" />
</p>

**Baton** conducts multiple local AI coding CLIs from one fast, monochrome-first macOS workspace and headless Rust daemon. Instead of juggling scattered terminal tabs, conflicting working trees, and incompatible agent protocols, Baton gives every session an isolated Git worktree, real-time streaming transcripts, human-in-the-loop tool approval gates, a live cross-worktree **Conflict Radar**, line-level diff review, automated verification, MCP sub-agent delegation, and native macOS microphone dictation (`⌘⇧M`).

---

## Highlights

- **Unified Async Rust Daemon (`tokio` + `axum` + SQLite WAL + JSONL Event Sourcing)**
  Runs locally on `127.0.0.1:19420` with zero cloud relay. Normalizes heterogeneous agent streams into monotonic `DaemonEnvelope` events backed by SQLite WAL metadata (`~/.baton/baton.db`), append-only session logs (`~/.baton/sessions/<id>.jsonl`), and gapless WebSocket replay (`/api/v1/ws?since_seq=N`).
- **First-Class AGY, Pi & Multi-Protocol Drivers**
  Speaks native ACP stdio JSON-RPC 2.0 to **Antigravity (`agy`)** (with live `agy models` discovery), native JSONL RPC to **Pi (`pi --mode rpc`)**, structured streaming JSONL to **Claude Code**, **Codex**, and **Cursor**, plus built-in **ACP presets** (Devin, Gemini CLI, GitHub Copilot, Goose, Kimi CLI, Qwen Code, and custom ACP binaries) — complete with cold Finder `PATH` enrichment.
- **Parallel Git Worktree Compare & Live Conflict Radar (`⌘⇧O` / `⌘\`)**
  Dispatch the same task to **AGY + Pi** (or any N-agent combination) concurrently in isolated `.baton/worktrees/<session-id>` branches. Baton continuously parses unified diff hunks across active worktrees and flags overlapping file & line-range collisions (`Warning` vs `Conflict`) before you merge.
- **Line-Level Diff Review, Automated Verification & One-Click Merge (`⌘D`)**
  Inspect structured file diffs alongside the conversation, click any line to attach contextual review comments sent straight back to the agent, run project test/build checks (`Verify`), and merge verified worktree branches cleanly.
- **Built-In Local MCP Orchestrator with Strict Permission Ceiling**
  Every session gets a capability-scoped MCP server (`/mcp/:session_token` & `baton mcp-stdio`) exposing 7 orchestration tools (`agents_list`, `workspaces_list`, `sessions_list`, `session_start`, `session_send`, `session_read`, `session_stop`). Delegated child sessions are mathematically clamped via `clamp_child_mode(parent, requested)` (`approval-required < auto-accept-edits < full-access`) so sub-agents can never escalate privileges.
- **Cross-Engine Session Fork & Handoff**
  Slice any session at any turn (`POST /api/v1/sessions/:id/fork`) and hand off full structured conversation context from one coding agent to another (e.g., architect in **Antigravity**, fork implementation into **Pi**).
- **Native macOS Microphone Voice Dictation (`⌘⇧M`)**
  Ships a compiled Swift helper (`baton-voice` powered by `AVAudioEngine`, `SFSpeechRecognizer`, and `CoreAudio`) delivering 16-bar real-time RMS metering and low-latency `zh-CN` / `en-US` partial & final transcription directly inside the composer.

---

## Product Tour

### 1. Calm Unboxed Conversation in Dark & Light Themes
Pixel-aligned with `pipi`'s restraint and layout ergonomics — unboxed Markdown prose, auto-folded process traces, inline HITL approvals, borderless inline engine/model pickers, and a floating glass composer:

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/chat-dark.png" />
  <img src="assets/screenshots/chat-light.png" alt="Baton unboxed conversation view in dark and light themes" width="100%" />
</picture>

### 2. Parallel Git Worktree Split Compare & Live Conflict Radar (`⌘⇧O` / `⌘\`)
Run **Antigravity (AGY)** and **Pi** side-by-side on isolated Git worktree branches while the contextual **Conflict Radar** stays invisible at rest and alerts immediately when edits overlap:

<p align="center">
  <img src="assets/screenshots/compare-conflict-radar.png" alt="Live AGY and Pi Split Compare with Conflict Radar" width="100%" />
</p>

### 3. Line-Level Diff Review, Agent Dispatch & Automated Verification (`⌘D`)
Inspect per-file `+ins / -del` hunks alongside the conversation, click any line to attach contextual review notes sent straight back to the agent, verify, and merge:

<p align="center">
  <img src="assets/screenshots/diff-review-verify.png" alt="Worktree Diff Review and Automated Verification" width="100%" />
</p>

### 4. Floating Settings Sheet, Wallpapers & 14 Mascot Coats (`⌘,`)
Switch themes, languages (`English / 简体中文`), welcome wallpapers (`⌘U`), 14 cat & dog mascot coats, probed local CLIs, and native macOS microphone dictation (`⌘⇧M`):

<p align="center">
  <img src="assets/screenshots/settings.png" alt="Baton Floating Settings Sheet with Appearance, Wallpapers, and 14 Mascot Coats" width="100%" />
</p>

---

## Supported Coding Agents

| Engine | ID | Wire Protocol | Binary Probed | Capabilities |
| --- | --- | --- | --- | --- |
| **Antigravity (AGY)** | `antigravity` | ACP JSON-RPC 2.0 (`agy acp`) | `agy` | Live 20+ model catalog, streaming thought/tool traces, HITL permissions, MCP delegation, worktree isolation |
| **Pi** | `pi` | Bidirectional JSONL RPC (`pi --mode rpc`) | `pi` | Live model catalog, mid-run `steer`, streaming deltas & tool execution, MCP delegation, worktree isolation |
| **Claude Code** | `claude` | Stream JSONL (`--output-format stream-json`) | `claude` | Multi-turn resume, tool traces, runtime permission modes, worktree isolation |
| **Codex** | `codex` | Exec JSONL (`codex exec --json`) | `codex` | Sandbox/approval mapping, structured command & file-change traces, worktree isolation |
| **Cursor** | `cursor` | Stream JSONL (`cursor-agent`) | `cursor-agent` | Multi-turn streaming sessions, worktree isolation |
| **ACP Ecosystem** | `devin`, `gemini`, `copilot`, `goose`, `kimi`, `qwen`, custom | Standard ACP stdio JSON-RPC 2.0 | Respective CLI | Plug-and-play session lifecycle, permission bridging, and model selection |

---

## Quickstart

### Option 1: Download macOS App (`Baton.app`)

1. Download **`Baton_0.2.0_macos_arm64.dmg`** (or `.app.zip`) from [**GitHub Releases**](https://github.com/botshen/baton/releases/latest).
2. Open the `.dmg` and drag **`Baton.app`** into **`/Applications`**.
3. If macOS Gatekeeper prompts on first launch (open-source ad-hoc signature), clear the quarantine attribute once:
   ```bash
   xattr -cr /Applications/Baton.app
   open -a Baton
   ```
4. `Baton.app` automatically starts its bundled `baton-daemon` (`127.0.0.1:19420`), enriches your shell `PATH`, and probes installed coding CLIs (`agy`, `pi`, `claude`, `codex`, `cursor`, etc.).

### Option 2: Build from Source

**Prerequisites:** macOS 14+ (Apple Silicon), Xcode Command Line Tools (`swiftc`), Rust 1.80+, Node.js 22+, and `pnpm`.

```bash
git clone https://github.com/botshen/baton.git
cd baton

# 1. Compile native macOS microphone & speech helper (AVAudioEngine + SFSpeechRecognizer)
./macos-helper/build.sh

# 2. Build Rust workspace (baton-daemon + baton CLI) in release mode
cargo build --release

# 3. Install & build the React 19 + TypeScript workspace UI
pnpm --dir ui install
pnpm --dir ui build

# 4. Build & bundle the native Tauri v2 macOS app (Baton.app)
cargo build --release --manifest-path src-tauri/Cargo.toml
```

### Headless Daemon & CLI Usage

You can also run `baton-daemon` standalone from any terminal and inspect or bridge MCP sessions via `baton`:

```bash
# Start the HTTP + WebSocket + MCP daemon (defaults to 127.0.0.1:19420)
./target/release/baton daemon

# Check daemon health, PID, active session count, and event sequence
./target/release/baton status

# Probe local coding CLIs and list discovered models
./target/release/baton agents --probe

# List all tracked sessions across workspaces
./target/release/baton sessions

# Bridge stdio MCP clients to Baton's capability-scoped MCP server
./target/release/baton mcp-stdio --token <BATON_MCP_TOKEN>
```

---

## Keyboard Shortcuts

| Shortcut | Action |
| --- | --- |
| `⌘N` | Open New Session launchpad |
| `⌘⇧O` | Launch Multi-Agent Parallel Worktree Compare (e.g., **AGY + Pi**) |
| `⌘\` | Toggle 50/50 Side-by-Side Split Compare view |
| `⌘D` | Toggle Right Git Worktree Diff, Review & Verify drawer |
| `⌘B` | Toggle Left Workspace & Engine sidebar |
| `⌘⇧M` | Start / Stop Microphone Voice Dictation |
| `⌘K` | Open Command Palette |
| `⌘T` / `⌘W` | New Session Tab / Close Active Tab |
| `⌘⇧L` | Switch between **Obsidian Dark** and **Paper Light** themes |

---

## Documentation

- [**Technical Architecture (`docs/ARCHITECTURE.md`)**](docs/ARCHITECTURE.md) — System topology, canonical event state machine, SQLite WAL + JSONL persistence, MCP permission ceiling (`RuntimeMode`), Git worktree Conflict Radar, native Swift voice pipeline, and multi-tier test suite.
- [**Design System & Workspace Spec (`docs/DESIGN.md`)**](docs/DESIGN.md) — Precision Monochrome Conductor philosophy, WCAG AA color tokens, typography, spatial geometry, and interaction loops.
- [**Contributing Guide (`CONTRIBUTING.md`)**](CONTRIBUTING.md) — Local development workflow, offline vs. live test suites, and how to add new agent drivers.

---

## License

Released under the [MIT License](LICENSE). Copyright (c) 2026 Xin shen (`botshen`).
