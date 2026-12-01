# Contributing to Baton

Thank you for your interest in contributing to **Baton**! Baton is built as a modular Rust workspace paired with a React 19 + TypeScript frontend, a Tauri v2 desktop shell, and a native Swift macOS audio/speech helper.

---

## Prerequisites

- **macOS 14.0+** (Apple Silicon recommended for native `baton-voice` helper & `Baton.app` bundle; core `baton-daemon` and `baton` CLI are standard async Rust)
- **Xcode Command Line Tools** (`xcode-select --install` — provides `swiftc`, `git`, and Apple frameworks)
- **Rust 1.80+** (`rustup update stable`)
- **Node.js 22+** and **pnpm 9/10+**

---

## Repository Structure

| Path | Responsibility |
| --- | --- |
| `crates/baton-protocol` | Canonical data model, `RuntimeMode` permission ceiling, `DaemonEvent` WebSocket schema, `AgentDriver` trait, and `FakeAgentDriver` |
| `crates/baton-adapters` | Multi-protocol drivers for **Antigravity (AGY)** (ACP), **Pi** (JSONL RPC), **Claude Code**, **Codex**, **Cursor**, and ACP presets |
| `crates/baton-daemon` | Async `tokio` + `axum` HTTP/WebSocket/MCP server, SQLite WAL store, JSONL event log, Git worktree manager, and Conflict Radar |
| `crates/baton-cli` | `baton` command-line client (`daemon`, `status`, `agents`, `sessions`, `mcp-stdio`) |
| `ui` | React 19 + TypeScript + Tailwind v4 desktop workspace UI (Obsidian Dark & Paper Light themes) |
| `src-tauri` | Tauri v2 macOS shell (`Baton.app`), system tray, daemon supervisor, and `baton-voice` IPC bridge |
| `macos-helper` | Native Swift `AVAudioEngine` + `SFSpeechRecognizer` microphone dictation helper (`baton-voice`) |
| `docs` | [ARCHITECTURE.md](docs/ARCHITECTURE.md) and [DESIGN.md](docs/DESIGN.md) |

---

## Local Development Workflow

### 1. Build the macOS Voice Helper

```bash
./macos-helper/build.sh
./macos-helper/bin/baton-voice --check
```

### 2. Run the Rust Daemon & CLI

```bash
# Build workspace binaries
cargo build --workspace

# Start Baton daemon on http://127.0.0.1:19420
cargo run -p baton-cli -- daemon

# In another terminal, inspect daemon health and discovered local coding CLIs
cargo run -p baton-cli -- status
cargo run -p baton-cli -- agents --probe
```

### 3. Develop the Frontend UI

```bash
pnpm --dir ui install
pnpm --dir ui dev
```

Vite serves the UI at `http://localhost:5173` and connects automatically to `baton-daemon` on `127.0.0.1:19420` (with graceful sandbox fallback when offline).

### 4. Build the Native `Baton.app` Bundle

```bash
./macos-helper/build.sh
cargo build --workspace --release
pnpm --dir ui build
cargo build --release --manifest-path src-tauri/Cargo.toml
```

---

## Running Tests

Baton separates **deterministic offline tests** (fast, zero external API keys or proprietary CLIs required — run on every CI push) from **live local-CLI smoke tests** (which exercise real installed `agy`, `pi`, `claude`, `codex`, and `cursor` binaries).

### Deterministic Test Suite (CI Default)

```bash
# Protocol & permission ceiling unit tests
cargo test -p baton-protocol

# Adapter unit tests & mock Node.js ACP/RPC/CLI protocol simulations
cargo test -p baton-adapters --lib
cargo test -p baton-adapters --test mock_drivers

# Full HTTP + WebSocket + SQLite WAL + Git Worktree + Conflict Radar + MCP + Mock Voice integration suite
cargo test -p baton-daemon -- --skip test_default_drivers_discover_real_agy_and_pi_over_rest

# Frontend TypeScript & production bundle verification
pnpm --dir ui typecheck
pnpm --dir ui build
```

### Live Local-Agent Smoke Tests (Optional)

If you have `agy` (Antigravity) and `pi` installed and authenticated locally:

```bash
cargo test --workspace
```

---

## Adding a New Coding Agent Driver

1. Implement `baton_protocol::AgentDriver` and `baton_protocol::RunningAgentSession` in `crates/baton-adapters/src/` (or add an `AcpPreset` in `crates/baton-adapters/src/acp.rs` if the agent speaks standard ACP stdio JSON-RPC 2.0).
2. Register the driver in `default_drivers()` in `crates/baton-adapters/src/lib.rs`.
3. Add a deterministic mock script test in `crates/baton-adapters/tests/mock_drivers.rs` covering streaming deltas, tool call status transitions, and human-in-the-loop approval resolution.
4. Add bespoke engine badge metadata in `ui/src/components/EngineIdentity.tsx` if needed, following the monochrome/accent budget in [docs/DESIGN.md](docs/DESIGN.md).

---

## Design & Code Quality Guidelines

- **Rust**: Zero compiler warnings (`cargo check --workspace --all-targets`), structured error propagation (`thiserror` in protocol/libraries, `anyhow` in daemon/CLI binaries), and clean process-group cleanup (`kill_on_drop` / process group signals) so child agent processes never leak.
- **UI & UX**: Read [docs/DESIGN.md](docs/DESIGN.md) before modifying `ui/src/`. Maintain WCAG AA (`>= 4.5:1`) contrast in both **Obsidian Dark** and **Paper Light** themes, enforce `tabular-nums` on metrics/counters, and avoid decorative gradients or boxed-bubble clutter.

---

## License

By contributing to Baton, you agree that your contributions will be licensed under the [MIT License](LICENSE).
