<div align="center">
  <img src="assets/icon.png" alt="Baton Logo" width="96" height="96" />

  # Baton

  **基于 Rust 原生构建的本地编程智能体桌面控制面 —— 统一编排 Antigravity (AGY)、Pi、Claude Code、Codex、Cursor 与 ACP 生态。**

  <p>
    <a href="README.md">English</a> · <strong>简体中文</strong>
  </p>

  <p>
    <a href="https://github.com/botshen/baton/releases/latest"><img src="https://img.shields.io/github/v/release/botshen/baton?style=flat-square&label=macOS%20Release&color=2563EB" alt="Latest Release" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-334155?style=flat-square" alt="MIT License" /></a>
    <a href="docs/ARCHITECTURE.md"><img src="https://img.shields.io/badge/Architecture-Rust%20%2B%20Tauri%20v2-0F172A?style=flat-square" alt="Architecture" /></a>
    <a href="docs/DESIGN.md"><img src="https://img.shields.io/badge/Design-Obsidian%20%26%20Paper-475569?style=flat-square" alt="Design System" /></a>
  </p>

  <p>
    <a href="https://github.com/botshen/baton/releases/latest">下载 macOS 安装包 (<code>.dmg</code>)</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="docs/ARCHITECTURE.md">技术架构</a> ·
    <a href="docs/DESIGN.md">设计规范</a>
  </p>
</div>

---

<p align="center">
  <img src="assets/screenshots/launchpad.png" alt="Baton 启动台 —— 自动发现本机 Antigravity (AGY) 与 Pi 等编程引擎" width="100%" />
</p>

**Baton** 将本机安装的多种 AI 编程 CLI 统一收敛到一个克制、高对比度的 macOS 原生工作台与异步 Rust 守护进程中。告别零散的终端标签页、相互覆盖的工作区文件与割裂的协议格式：Baton 为每个会话提供独立的 Git Worktree 隔离分支、实时流式思维链与工具调用轨迹、人机协同（HITL）权限审批门禁、跨分支实时**冲突雷达（Conflict Radar）**、行级 Diff 评审、自动化测试验证、带权限上限约束的 MCP 子智能体编排，以及 macOS 原生麦克风语音听写（`⌘⇧M`）。

---

## 核心特性

- **统一异步 Rust 守护进程（`tokio` + `axum` + SQLite WAL + JSONL 事件溯源）**
  纯本地运行于 `127.0.0.1:19420`，零云端中转。将不同智能体的异构输出归一化为严格单调递增的 `DaemonEnvelope` 事件流，底层结合 SQLite WAL 元数据存储（`~/.baton/baton.db`）、追加写会话日志（`~/.baton/sessions/<id>.jsonl`）以及支持断线补齐的 WebSocket 广播（`/api/v1/ws?since_seq=N`）。
- **一等公民级 AGY、Pi 与多协议驱动适配**
  原生支持 **Antigravity (`agy`)**（ACP stdio JSON-RPC 2.0 协议与 `agy models` 实时模型发现）、**Pi (`pi --mode rpc`)**（双向 JSONL RPC 与运行中实时 `steer` 纠偏）、**Claude Code**、**Codex**、**Cursor**，并内置 **ACP 生态预设**（Devin、Gemini CLI、GitHub Copilot、Goose、Kimi CLI、Qwen Code 及自定义 ACP 引擎），自动补全 Finder 冷启动下的用户态 `PATH`。
- **并行 Git Worktree 对比执行与实时冲突雷达（`⌘⇧O` / `⌘\`）**
  将同一研发任务并发派发给 **AGY + Pi**（或任意多智能体组合），每个会话自动检出独立的 `.baton/worktrees/<session-id>` 分支。Baton 实时解析各活跃分支的 Git Diff Hunk 行号区间，在合并前精准预警同文件改动与行级重叠冲突（`Warning` / `Conflict`）。
- **行级 Diff 代码评审、自动化验证与一键合并（`⌘D`）**
  在会话右侧直接检视工作区文件增删细节，点击任意代码行添加带上下文的行级评审意见并一键发回给智能体迭代；运行自动化构建/测试命令（`Verify`），验证通过后安全合并回主分支。
- **内置本地 MCP 多智能体编排器与严格权限上限（Permission Ceiling）**
  每个会话自动获得作用域隔离的本地 MCP 端点（`/mcp/:session_token` 与 `baton mcp-stdio`），内置 7 个编排工具（`agents_list`、`workspaces_list`、`sessions_list`、`session_start`、`session_send`、`session_read`、`session_stop`）。父会话派生子智能体时，底层通过 `clamp_child_mode(parent, requested)` 强制执行权限晶格上限（`approval-required < auto-accept-edits < full-access`），彻底杜绝子智能体越权。
- **跨引擎事件溯源会话分叉与交接（Fork / Handoff）**
  支持在任意历史消息节点分叉会话（`POST /api/v1/sessions/:id/fork`），将完整结构化上下文无缝移交至另一款引擎继续执行（例如：用 **Antigravity** 完成架构探索后，一键 Fork 给 **Pi** 执行代码落地）。
- **macOS 原生低延迟语音听写（`⌘⇧M`）**
  内置基于 Swift 原生编译的 `baton-voice` 助手（调用 `AVAudioEngine` + `SFSpeechRecognizer` + `CoreAudio`），在输入框内提供 16 段实时音频 RMS 电平波形与中英（`zh-CN` / `en-US`）流式增量/终态识别，无浏览器权限弹窗干扰。

---

## 界面导览

### 1. 极简对话视图与深浅双主题（`⌘,` / `⌘U`）
对齐 `pipi` 的极简布局与克制色彩：右侧无边框 Markdown 正文、自动折叠的耗时与工具轨迹、内联审批卡片、浮动圆角输入框与 14 款猫狗吉祥物外观：

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/screenshots/chat-dark.png" />
  <img src="assets/screenshots/chat-light.png" alt="Baton 极简对话界面与无边框 Markdown 排版" width="100%" />
</picture>

### 2. 并行 Git Worktree 分屏对比与实时冲突雷达（`⌘⇧O` / `⌘\`）
在独立 Git Worktree 分支中同屏并行运行 **Antigravity (AGY)** 与 **Pi**，顶部 **Conflict Radar** 仅在检测到重叠改动时静默浮现并预警行级冲突：

<p align="center">
  <img src="assets/screenshots/compare-conflict-radar.png" alt="AGY 与 Pi 并行分屏对比及 Conflict Radar 冲突检测" width="100%" />
</p>

### 3. 行级 Diff 评审、智能体返修与自动化验证（`⌘D`）
右侧抽屉直接审阅工作树变更，点击任意代码行添加批注回传智能体定点修改，并一键运行验证与合并：

<p align="center">
  <img src="assets/screenshots/diff-review-verify.png" alt="Worktree 行级 Diff 评审与自动化验证" width="100%" />
</p>

### 4. 浮动设置面板、自定义壁纸与 14 款猫狗换装（`⌘,`）
支持主题/中英语言切换、新对话背景壁纸、14 款猫狗吉祥物换装、本机智能体探测与 Mac 原生麦克风听写（`⌘⇧M`）：

<p align="center">
  <img src="assets/screenshots/settings.png" alt="Baton 浮动设置面板：外观、壁纸与 14 款猫狗换装" width="100%" />
</p>

---

## 支持的编程智能体引擎

| 引擎名称 | ID | 通信协议 | 探测二进制 | 核心能力支持 |
| --- | --- | --- | --- | --- |
| **Antigravity (AGY)** | `antigravity` | ACP JSON-RPC 2.0 (`agy acp`) | `agy` | 实时发现 20+ 模型列表、流式思维链与工具调用轨迹、HITL 权限审批、MCP 子智能体编排、Worktree 隔离 |
| **Pi** | `pi` | 双向 JSONL RPC (`pi --mode rpc`) | `pi` | 实时模型目录、运行中 `steer` 转向、流式增量与工具状态、MCP 编排、Worktree 隔离 |
| **Claude Code** | `claude` | Stream JSONL (`--output-format stream-json`) | `claude` | 多轮会话续接、工具轨迹追踪、权限模式映射、Worktree 隔离 |
| **Codex** | `codex` | Exec JSONL (`codex exec --json`) | `codex` | 沙箱与审批策略映射、命令与文件变更追踪、Worktree 隔离 |
| **Cursor** | `cursor` | Stream JSONL (`cursor-agent`) | `cursor-agent` | 多轮流式会话、Worktree 隔离 |
| **ACP 兼容生态** | `devin`、`gemini`、`copilot`、`goose`、`kimi`、`qwen` 及自定义 | 标准 ACP stdio JSON-RPC 2.0 | 对应 CLI | 即插即用会话生命周期管理、权限审批桥接与模型切换 |

---

## 快速开始

### 方式一：直接下载 macOS 应用（`Baton.app`）

1. 前往 [**GitHub Releases**](https://github.com/botshen/baton/releases/latest) 下载 **`Baton_0.2.0_macos_arm64.dmg`**（或 `.app.zip`）。
2. 打开 `.dmg` 镜像，将 **`Baton.app`** 拖入 **`/Applications`**（应用程序目录）。
3. 首次启动开源自签名构建如遇 macOS Gatekeeper 提示，可执行一次隔离属性清理后直接打开：
   ```bash
   xattr -cr /Applications/Baton.app
   open -a Baton
   ```
4. `Baton.app` 启动后会自动拉起内置的 `baton-daemon`（`127.0.0.1:19420`），补全终端环境变量并自动扫描本机已安装的 `agy`、`pi`、`claude`、`codex`、`cursor` 等智能体。

### 方式二：从源码编译构建

**环境要求：** macOS 14+（Apple Silicon）、Xcode Command Line Tools（提供 `swiftc`）、Rust 1.80+、Node.js 22+ 与 `pnpm`。

```bash
git clone https://github.com/botshen/baton.git
cd baton

# 1. 编译原生 macOS 麦克风与语音识别助手 (AVAudioEngine + SFSpeechRecognizer)
./macos-helper/build.sh

# 2. 以 Release 模式编译 Rust 工作空间 (baton-daemon 与 baton CLI)
cargo build --release

# 3. 安装依赖并构建 React 19 + TypeScript 前端工作台
pnpm --dir ui install
pnpm --dir ui build

# 4. 编译打包 Tauri v2 原生桌面端 (Baton.app)
cargo build --release --manifest-path src-tauri/Cargo.toml
```

### 命令行与独立守护进程模式（`baton` CLI）

除桌面端外，也可以单独启动后台守护进程并通过 `baton` CLI 查询状态或桥接 MCP：

```bash
# 启动 HTTP + WebSocket + MCP 守护进程（默认监听 127.0.0.1:19420）
./target/release/baton daemon

# 查看守护进程健康状态、PID、活跃会话数与最新事件序号
./target/release/baton status

# 重新探测本机已安装的编程智能体与可用模型列表
./target/release/baton agents --probe

# 列出所有工作区下的会话及运行状态
./target/release/baton sessions

# 将 stdio MCP 客户端桥接至 Baton 的作用域隔离 MCP 服务
./target/release/baton mcp-stdio --token <BATON_MCP_TOKEN>
```

---

## 常用快捷键

| 快捷键 | 功能说明 |
| --- | --- |
| `⌘N` | 打开新建会话启动台 |
| `⌘⇧O` | 发起多智能体并行 Worktree 对比（如 **AGY + Pi**） |
| `⌘\` | 切换 50/50 左右分屏对比视图 |
| `⌘D` | 展开 / 收起右侧 Git Diff、行级评审与自动验证抽屉 |
| `⌘B` | 展开 / 收起左侧工作区与引擎导航栏 |
| `⌘⇧M` | 开启 / 停止原生麦克风语音听写 |
| `⌘K` | 唤起全局命令面板（Command Palette） |
| `⌘T` / `⌘W` | 新建会话标签页 / 关闭当前标签页 |
| `⌘⇧L` | 一键切换 **Obsidian Dark** / **Paper Light** 主题 |

---

## 技术文档

- [**技术架构详解 (`docs/ARCHITECTURE.md`)**](docs/ARCHITECTURE.md) —— 系统拓扑、统一事件状态机、SQLite WAL + JSONL 双重持久化、MCP 权限晶格上限（`RuntimeMode`）、Git Worktree 冲突雷达、Swift 原生语音管线与分层确定性测试体系。
- [**设计系统与工作台规范 (`docs/DESIGN.md`)**](docs/DESIGN.md) —— Precision Monochrome Conductor 设计哲学、WCAG AA 色彩语义令牌、排版标尺与核心信息闭环。
- [**贡献指南 (`CONTRIBUTING.md`)**](CONTRIBUTING.md) —— 本地联调指南、离线确定性测试与实机冒烟测试命令、新增智能体驱动开发流程。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源发布。Copyright (c) 2026 Xin shen (`botshen`).
