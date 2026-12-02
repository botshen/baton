# Baton Design System (`v0.2.0`)

Baton is a quiet, precise macOS-native desktop control surface for local coding agents — pixel-aligned with the restraint, layout geometry, and keyboard habits of [pipi](https://github.com/blueberrycongee/pipi). The interface stays near-monochrome so the conversation carries the screen; cobalt blue (`--brand: #4361EE`) appears only on the active send button, active focus rings, selected toggles, unread dots, and primary call-to-action controls.

---

## Core Principles

1. **Content first.** Assistant replies render as unboxed Markdown prose directly on `--background`. Only the user's message (a quiet right-aligned `--secondary` bubble) and machine output (sunken `--sunken` code / tool output blocks) receive containers.
2. **One accent, spent rarely.** Cobalt blue (`#4361EE`) marks the primary action, caret, unread indicator, and active selection border — never decorative gradients or competing chrome.
3. **Calm hierarchy, zero duplicate controls.** Engine management lives in **Settings → 智能体** and the composer's borderless inline Engine picker — never as a duplicated card grid competing with the prompt box.
4. **Contextual chrome only.** Worktree branch pills, Diff stats, Conflict Radar alerts, and parent-session back links appear only when active or non-zero. At rest, the window holds only the sidebar, tab strip, mascot + headline, floating composer, and single underlined project switcher.
5. **Obsidian / pipi tab ownership.** Plain click in the sidebar navigates inside the current tab (or focuses its existing tab); `⌘`-click, middle-click, `+`, or `⌘T` opens a new tab. Closing a tab never stops or deletes a running agent.

---

## Color System (`ui/src/index.css`)

Cool slate-blue OKLCH neutral ramp (`hue 262`) paired with cobalt `#4361EE` brand accent, tuned to meet `WCAG AA >= 4.5:1` contrast across both **Dark** and **Light** appearances:

| Token | Dark (`[data-theme="dark"]`) | Light (`[data-theme="light"]`) | Role |
| --- | --- | --- | --- |
| `--background` | `oklch(0.184 0.007 262)` | `oklch(1 0 0)` | Main pane canvas |
| `--sidebar` | `oklch(0.148 0.006 262)` | `oklch(0.958 0.004 262)` | Full-height left sidebar |
| `--card` | `oklch(0.218 0.008 262)` | `oklch(1 0 0)` | Composer surface, approval cards |
| `--popover` | `oklch(0.236 0.009 262)` | `oklch(1 0 0)` | Pickers, context menus, command palette |
| `--secondary` | `oklch(0.258 0.009 262)` | `oklch(0.962 0.004 262)` | User message bubble, quiet buttons |
| `--sunken` | `oklch(0.156 0.006 262)` | `oklch(0.974 0.003 262)` | Code blocks, expanded tool logs |
| `--foreground` | `oklch(0.915 0.005 262)` | `oklch(0.185 0.012 262)` | Primary text |
| `--muted-foreground` | `oklch(0.71 0.011 262)` | `oklch(0.44 0.012 262)` | Secondary text, inactive tabs/rows |
| `--subtle` | `oklch(0.64 0.01 262)` | `oklch(0.49 0.012 262)` | Captions, metadata, effort labels |
| `--brand` | `#4361EE` | `#4361EE` | Primary CTA, unread dot, active ring |
| `--scrim` | `oklch(0 0 0 / 50%)` | `oklch(0.2 0.02 262 / 28%)` | Floating modal backdrop (never blurred) |

---

## Layout & Spatial Proportions

- **Window**: Full-height two-column split (`1280×820` default, `titleBarStyle: "Overlay"`, `hiddenTitle: true`).
- **Left Sidebar (`264px` default, drag-resizable `216–380px`, `⌘B` to toggle)**:
  - Top `44px` strip hosts macOS traffic lights (`x: 16..76`) on the left and a single `28×28` collapse button on the right.
  - Quiet `32px` ghost `✎ 新会话` row (`⌘N`).
  - Collapsible `工作区` (folders with hover `+` + built-in `💬 闲聊` non-repo chat folder) and `最近` flat `28px` single-line session rows (`14px` borderless `AgentLogo` + title + trailing status mark).
  - Quiet footer with `⚙` Settings (`⌘,`) on the left and GitHub icon on the right.
- **Right Main Pane**:
  - `44px` `TabBar`: browser/Obsidian-style `28px` tab pills + `+` (`⌘T`), and minimal contextual controls at the far right (`← 父会话`, `⎇ worktree +N -M`, `⚠ N 冲突` only when > 0, subtle Diff & Split toggles).
  - **Hero Empty Stage (`9:11` vertical balance)**: `88px` animated Mascot + `20px` semibold headline (`今天要做什么？`) + centered floating `max-w-[720px]` `rounded-[22px]` composer with photographic shadow (`--shadow-composer`) + single quiet underlined workspace switcher (`📁 baton ⌄`) underneath.
  - **Reading Stage (`max-w-[720px]`)**: right-aligned `rounded-[16px]` user bubbles, auto-folded turn process line (`用时 … ›` + `0.5px` hairline), unboxed Markdown prose, quiet bottom icon actions, inline HITL approval card, `36px` `ActivityLine` with `22px` mascot, and docked floating composer.

---

## Mascot & Voice Dictation

- **Mascot (`ui/src/components/Mascot.tsx`)**: Minimalist 64×50 line-art companion with 14 selectable cat & dog coats (`小白`、`奶牛猫`、`三花`、`橘猫`、`黑猫`、`蓝猫`、`暹罗`、`柴犬`、`哈士奇`、`边牧`、`德牧`、`金毛`、`罗威纳`、`斑点狗`) and reactive moods (`idle`、`think`、`work`、`write`、`happy`、`error`、`sleep`).
- **Native Microphone Dictation (`⌘⇧M`)**: Quiet `24×24` mic icon inside the composer's right action strip; when active, raises a translucent top tray from behind the composer showing live `MacBook Pro麦克风` RMS waveform bars, `中文 / EN` toggle, and live partial transcription without popping redundant browser prompts.
