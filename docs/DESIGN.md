# Baton Design System & Workspace Specification

Baton is a native-grade macOS multi-agent coding orchestrator for running **Antigravity (AGY)**, **Pi**, Claude Code, Codex, Cursor, and ACP-compatible engines side-by-side across isolated Git worktrees, complete with MCP sub-agent delegation, human-in-the-loop permission gates, native macOS/WebAudio voice dictation, live conflict detection, and line-level diff review.

---

## 1. Design Philosophy: Precision Monochrome Conductor

Baton follows a high-craft desktop workspace aesthetic inspired by **Linear**, **Zed**, and **pipi**:

- **Quiet Chrome, Sharp Signal**: Structural surfaces use near-monochrome cool obsidian (`#0B0D10`–`#151921`) in dark mode and crisp architectural paper (`#ECEEF2`–`#FFFFFF`) in light mode. Accent color stays under 8% of viewport area so live agent status, pending tool approvals, diff hunks, and worktree file conflicts register instantaneously.
- **Unboxed Reading Flow**: Assistant prose renders directly on the stage canvas without repetitive bubble/card wrappers. Bounded containers are reserved strictly for discrete interactive objects: Engine Launch Cards, Collapsible Tool & Thinking Traces, Sub-Agent Delegation Cards, Inline Approval Gates, Composer, and Diff File Blocks.
- **Zero AI Clichés**: No purple/indigo gradients, no glowing neon borders, no gradient text, no robot/sparkle/wand icons, no fake macOS window dots, and no decorative `4px` colored side stripes.

---

## 2. Information Loops (`问题 → 依据 → 动作`)

| Surface | Question Answered | Evidence Shown | Direct Action |
| --- | --- | --- | --- |
| **Titlebar & Tab Strip** | Which sessions are active, and are parallel worktrees colliding? | Active session tabs with live status dots, daemon health dot, Conflict Radar badge (`2 files`) | Switch/close tabs (`⌘T`/`⌘W`), toggle Split Compare (`⌘\`), inspect conflicts, open Diff drawer (`⌘D`) |
| **Installed Engine Bar** | Which local coding CLIs are ready on this Mac right now? | Bespoke engine mark (**AGY**, **Pi**, Claude, Codex, Cursor, ACP), version/protocol, availability dot | One-click `Probe` refresh (`POST /api/v1/agents/probe`) or click engine to start session |
| **Workspace Session Tree** | What is running per repo, and did an agent spawn sub-agents or pause for approval? | Repo folder groups, indented MCP child sessions, branch badge (`wt/...`), `Approval` / `Running` indicator | Jump to parent/child session, fork, stop, or clean up worktree |
| **Main Conversation Stage** | What is the agent thinking, executing, and proposing? | Unboxed Markdown, syntax code blocks, collapsible `Thinking` & `Tool Call` traces, HITL risk preview | `Allow Once` / `Allow for Session` / `Deny`, jump to delegated child session, or `Fork / Handoff` to another engine |
| **Voice-Enabled Composer** | How do I steer, queue, or dictate prompts in Chinese & English? | Auto-growing draft, live 16-bar audio meter, partial speech preview, runtime permission pill | Send (`Enter`), `Steer` / `Queue` mid-run, `Stop`, dictate via mic (`⌘⇧M`), run `/slash` commands |
| **Diff, Review & Verify Drawer** | What exact lines changed, do tests pass, and is it safe to merge? | Unified/split hunks, `+ins / -del` tabular stats, inline review threads, verification stdout/stderr | Click any line to comment, `Send Review to Agent`, `Verify`, `Merge Worktree` |

---

## 3. Design Tokens

### 3.1 Color Roles (WCAG AA `>= 4.5:1` Text Contrast Verified)

| Token | Obsidian Dark (Default) | Paper Light | Role |
| --- | --- | --- | --- |
| `--bg-app` | `#0B0D10` | `#F3F4F7` | Root window & titlebar chrome |
| `--bg-sidebar` | `#101318` | `#EBEEF3` | Left workspace & engine navigation rail |
| `--bg-stage` | `#0E1015` | `#FAFBFD` | Primary reading & conversation stage |
| `--bg-elevated` | `#151921` | `#FFFFFF` | Composer, active cards, modals, diff blocks |
| `--bg-subtle` | `#1B202B` | `#E3E7EE` | Hover state, segmented control track, code header |
| `--text-primary` | `#F3F5F8` (`16.8:1`) | `#0F172A` (`16.5:1`) | Primary prose, headings, active labels |
| `--text-secondary` | `#A3ABB8` (`7.9:1`) | `#475569` (`7.2:1`) | Descriptions, secondary controls, file directories |
| `--text-muted` | `#848D9C` (`5.2:1`) | `#5B6678` (`5.4:1`) | Timestamps, shortcuts, line numbers, quiet metadata |
| `--border-subtle` | `rgba(255, 255, 255, 0.08)` | `rgba(15, 23, 42, 0.09)` | `1px` structural hairlines |
| `--border-strong` | `rgba(255, 255, 255, 0.16)` | `rgba(15, 23, 42, 0.18)` | Active input & selected card perimeter |
| `--accent-primary` | `#2563EB` | `#1D4ED8` | Primary CTA (`>= 5.17:1` with white), focus ring |
| `--accent-text` | `#60A5FA` | `#1E40AF` | High-contrast accent labels & active pills |
| `--status-success` | `#34D399` | `#065F46` | Engine ready, diff addition, verification passed (`>= 5.8:1` on subtle chrome) |
| `--status-warning` | `#FBBF24` | `#78350F` | HITL approval required, parallel file overlap |
| `--status-danger` | `#F87171` | `#991B1B` | Error, deny, line-range conflict, diff deletion |

### 3.2 Typography & Numeric Discipline

- **Display / Stage Headings**: `"Instrument Sans", "SF Pro Display", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif` — `24px` (`1.28` line-height, `-0.02em` tracking, weight `600`).
- **UI & Prose**: `"Inter", "SF Pro Text", -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif` — `14px` body (`1.65` line-height for multi-line prose, max width `72ch`), `13px` compact workspace rows (`1.45` line-height).
- **Code, Diffs & Paths**: `"JetBrains Mono", "SF Mono", ui-monospace, Menlo, monospace` — `13px` (`1.55` line-height).
- **Tabular Figures**: `font-variant-numeric: tabular-nums` enforced across token counts, `+ins / -del` counters, diff line numbers, audio timers, and durations.

### 3.3 Spatial Rhythm & Concentric Geometry

- **Window Layout**:
  - Top Titlebar: `44px` fixed height, `76px` left inset on macOS Overlay mode (`data-tauri-drag-region`) so real native traffic lights sit cleanly with zero custom window-dot chrome.
  - Left Sidebar: `260px` collapsible (`⌘B`).
  - Center Stage: flexible `1fr` (`min-width: 0`), splits `50% / 50%` in Compare View (`⌘\`).
  - Right Diff & Review Drawer: `460px` (`⌘D`), docked beside the stage without obscuring the active composer.
- **Concentric Corner Radii**:
  - Outer Composer / Modal Dialog: `12px` (`p-3` / `12px` padding)
  - Engine Cards / Approval Gates / Diff File Containers: `10px`
  - Buttons / Segmented Controls / Inputs: `7px`
  - Inline Branch & Status Pills / `<kbd>` Keycaps: `5px`

---

## 4. Interaction, Voice & Motion Specifications

### 4.1 Real Multi-Transport Microphone Dictation (`⌘⇧M`)
The composer microphone button supports three coordinated runtime paths without losing existing composer text:
1. **Tauri Native Helper**: Invokes `voice_start` / `voice_stop` IPC backed by `macos-helper/bin/baton-voice` (`AVAudioEngine` RMS levels + `SFSpeechRecognizer` `zh-CN` / `en-US`).
2. **Daemon Voice Stream**: Calls `POST /api/v1/voice/start` & `/stop` and consumes real-time `voice.transcript` + RMS events over `/api/v1/ws`.
3. **Browser WebAudio + SpeechRecognition**: Acquires `navigator.mediaDevices.getUserMedia({ audio: true })` for live 16-bar `AnalyserNode` waveform visualization plus `SpeechRecognition` / `webkitSpeechRecognition` continuous partial/final transcription when running in Chrome/Chromium.

### 4.2 Keyboard Shortcuts
- `⌘N`: New Session launchpad
- `⌘⇧O`: Multi-Agent Compare modal (e.g. **Antigravity (AGY)** + **Pi** in parallel worktrees)
- `⌘B`: Toggle Left Sidebar
- `⌘D`: Toggle Right Git Diff & Review Drawer
- `⌘\`: Toggle Side-by-Side Split / Compare View
- `⌘T` / `⌘W`: New Session Tab / Close Active Tab
- `⌘⇧M`: Start / Stop Microphone Voice Dictation
- `⌘K`: Open Command Palette (sessions, engines, workspace actions, verification)
- `⌘⇧L`: Switch Obsidian Dark / Paper Light theme

### 4.3 Quiet Workspace Motion
- **Press Feedback**: `80ms` tactile scale (`0.985`) with stable control dimensions (never shifts neighboring layout).
- **Segmented & Tab Indicator**: `180ms cubic-bezier(0.2, 0, 0, 1)` sliding highlight.
- **Drawer & Collapsible Traces**: `220ms cubic-bezier(0.16, 1, 0.3, 1)` directional transition preserving underlying scroll offset and returning focus on `Escape`.
- **Reduced Motion**: `@media (prefers-reduced-motion: reduce)` disables all transforms and pulse animations immediately while keeping every status indicator legible.
