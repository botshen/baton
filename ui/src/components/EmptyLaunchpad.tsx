import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Columns2,
  Folder,
  FolderOpen,
  GitBranch,
  MessageSquare,
} from 'lucide-react';
import { tr, type AppLanguage } from '../lib/i18n';
import type { MascotCoatId, SendBehavior } from '../lib/prefs';
import { isTauriRuntime, pickNativeFolder } from '../lib/tauri';
import type { AgentCatalogEntry, RuntimeMode, WorkspaceEntry } from '../types/protocol';
import { Composer } from './Composer';
import { isChatWorkspacePath } from './LeftSidebar';
import { Mascot } from './Mascot';

interface EmptyLaunchpadProps {
  lang: AppLanguage;
  hasWallpaper: boolean;
  mascotCoat: MascotCoatId;
  agents: AgentCatalogEntry[];
  workspaces: WorkspaceEntry[];
  selectedAgentId: string;
  onSelectAgent: (agentId: string) => void;
  selectedModelId: string;
  onSelectModel: (modelId: string) => void;
  selectedEffort: string;
  onSelectEffort: (effort: string) => void;
  runtimeMode: RuntimeMode;
  onChangeRuntimeMode: (mode: RuntimeMode) => void;
  workspacePath: string;
  onChangeWorkspacePath: (path: string) => void;
  onRegisterWorkspace: (path: string) => void;
  useWorktree: boolean;
  onToggleWorktree: () => void;
  draft: string;
  onDraftChange: (v: string) => void;
  onLaunchSession: () => void;
  isLaunching: boolean;
  launchError: string | null;
  onOpenCompareModal: () => void;
  onOpenAgentSettings: () => void;
  onSlashCommand: (cmdId: string) => void;
  sendBehavior: SendBehavior;
  onChangeSendBehavior: (mode: SendBehavior) => void;
  // Voice props
  voiceActive: boolean;
  voiceDeviceLabel: string;
  voiceBars: number[];
  voicePartial: string;
  voiceLocale: 'zh-CN' | 'en-US';
  voiceError: string | null;
  onToggleVoice: () => void;
  onToggleVoiceLocale: () => void;
  onDismissVoiceError: () => void;
}

/**
 * Pixel-aligned pipi Hero Welcome Stage (`views/Chat.tsx` HERO layout):
 * - Optical 9:11 vertical balance (sits just above mathematical center).
 * - Mascot (88px) + single crisp headline ("今天要做什么？") above the floating Composer.
 * - Quiet single-line underlined project switcher ("baton ⌄") directly underneath.
 * - Zero engine grids, zero form boxes, zero sample prompt chips.
 */
export function EmptyLaunchpad({
  lang,
  hasWallpaper,
  mascotCoat,
  agents,
  workspaces,
  selectedAgentId,
  onSelectAgent,
  selectedModelId,
  onSelectModel,
  selectedEffort,
  onSelectEffort,
  runtimeMode,
  onChangeRuntimeMode,
  workspacePath,
  onChangeWorkspacePath,
  onRegisterWorkspace,
  useWorktree,
  onToggleWorktree,
  draft,
  onDraftChange,
  onLaunchSession,
  isLaunching,
  launchError,
  onOpenCompareModal,
  onOpenAgentSettings,
  onSlashCommand,
  sendBehavior,
  onChangeSendBehavior,
  voiceActive,
  voiceDeviceLabel,
  voiceBars,
  voicePartial,
  voiceLocale,
  voiceError,
  onToggleVoice,
  onToggleVoiceLocale,
  onDismissVoiceError,
}: EmptyLaunchpadProps) {
  const [projectMenuOpen, setProjectMenuOpen] = useState(false);
  const projectMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!projectMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (projectMenuRef.current && !projectMenuRef.current.contains(e.target as Node)) {
        setProjectMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setProjectMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [projectMenuOpen]);

  const isChat = isChatWorkspacePath(workspacePath);
  const currentWs = workspaces.find((w) => w.path === workspacePath);
  const projectLabel = isChat
    ? tr('Chat', '闲聊', lang)
    : currentWs?.name || workspacePath.split('/').filter(Boolean).pop() || 'baton';

  const projectWorkspaces = workspaces.filter((w) => !isChatWorkspacePath(w.path));

  const handleBrowseFolder = async () => {
    setProjectMenuOpen(false);
    if (isTauriRuntime()) {
      const picked = await pickNativeFolder();
      if (picked) {
        onChangeWorkspacePath(picked);
        onRegisterWorkspace(picked);
      }
      return;
    }
    const typed = window.prompt(
      tr('Enter local project folder path:', '输入本地项目文件夹路径：', lang),
      workspacePath
    );
    if (typed?.trim()) {
      onChangeWorkspacePath(typed.trim());
      onRegisterWorkspace(typed.trim());
    }
  };

  return (
    <div className="relative z-10 flex h-full w-full flex-col px-6">
      {/* Optical 9:11 vertical rhythm (matches pipi DESIGN.md line 229) */}
      <div className="flex-[9] min-h-[28px]" />

      <div className="mx-auto flex w-full max-w-[720px] flex-col items-center">
        {/* Mascot + Headline anchored directly above the composer */}
        <div className="mb-6 flex flex-col items-center gap-4">
          <Mascot
            size={88}
            coat={mascotCoat}
            mood={isLaunching ? 'work' : 'idle'}
          />
          <h1 className="text-center text-[20px] font-semibold tracking-tight text-[var(--foreground)]">
            {isLaunching
              ? tr('Starting session…', '正在启动会话…', lang)
              : tr('What are we building?', '今天要做什么？', lang)}
          </h1>
        </div>

        {/* Centered Floating Composer */}
        <Composer
          lang={lang}
          draft={draft}
          onDraftChange={onDraftChange}
          onSend={() => onLaunchSession()}
          onStop={() => {}}
          isRunning={false}
          isLaunching={isLaunching}
          agents={agents}
          selectedAgentId={selectedAgentId}
          onSelectAgent={onSelectAgent}
          selectedModelId={selectedModelId}
          onSelectModel={onSelectModel}
          selectedEffort={selectedEffort}
          onSelectEffort={onSelectEffort}
          runtimeMode={runtimeMode}
          onChangeRuntimeMode={onChangeRuntimeMode}
          useWorktree={useWorktree}
          onToggleWorktree={onToggleWorktree}
          showWorktreeToggle={!isChat}
          sendBehavior={sendBehavior}
          onChangeSendBehavior={onChangeSendBehavior}
          onSlashCommand={onSlashCommand}
          onOpenAgentSettings={onOpenAgentSettings}
          voiceActive={voiceActive}
          voiceDeviceLabel={voiceDeviceLabel}
          voiceBars={voiceBars}
          voicePartial={voicePartial}
          voiceLocale={voiceLocale}
          voiceError={voiceError}
          onToggleVoice={onToggleVoice}
          onToggleVoiceLocale={onToggleVoiceLocale}
          onDismissVoiceError={onDismissVoiceError}
          launchError={launchError}
          autoFocus
        />

        {/* Quiet Single-Line Project Switcher Directly Underneath (exact pipi WelcomeProject) */}
        <div ref={projectMenuRef} className="relative mt-3.5 flex items-center justify-center">
          <button
            type="button"
            onClick={() => setProjectMenuOpen((v) => !v)}
            className={`press-feedback inline-flex items-center gap-1.5 text-[12.5px] transition-colors ${
              hasWallpaper
                ? 'rounded-full border-[0.5px] border-[var(--hairline)] bg-[var(--card)]/78 px-3 py-1 text-[var(--foreground)] backdrop-blur-xl hover:bg-[var(--card)]/92'
                : 'px-2 py-0.5 text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
            }`}
          >
            {isChat ? (
              <MessageSquare className="h-3.5 w-3.5 text-[var(--subtle)]" strokeWidth={1.65} />
            ) : (
              <Folder className="h-3.5 w-3.5 text-[var(--subtle)]" strokeWidth={1.65} />
            )}
            <span className={hasWallpaper ? '' : 'underline decoration-[var(--hairline-hover)] underline-offset-4'}>
              {projectLabel}
            </span>
            {!isChat && useWorktree && (
              <span className="inline-flex items-center gap-0.5 text-[11px] text-[var(--brand-text)]">
                · <GitBranch className="h-3 w-3" /> worktree
              </span>
            )}
            <ChevronDown className="h-3 w-3 opacity-70" />
          </button>

          {projectMenuOpen && (
            <div className="popup-surface animate-popup-in absolute top-9 z-50 w-64 rounded-[12px] p-1 text-left">
              <div className="px-2 pb-1 pt-1 text-[11px] font-medium text-[var(--subtle)]">
                {tr('Project workspace', '工作区', lang)}
              </div>
              <div className="max-h-48 overflow-y-auto">
                {projectWorkspaces.map((ws) => {
                  const sel = ws.path === workspacePath;
                  return (
                    <button
                      key={ws.path}
                      type="button"
                      onClick={() => {
                        onChangeWorkspacePath(ws.path);
                        setProjectMenuOpen(false);
                      }}
                      title={ws.path}
                      className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-[12.5px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                    >
                      <Folder className="h-3.5 w-3.5 shrink-0 text-[var(--subtle)]" />
                      <span className="min-w-0 flex-1 truncate">{ws.name}</span>
                      {sel && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--brand-text)]" />}
                    </button>
                  );
                })}
                <button
                  type="button"
                  onClick={() => {
                    onChangeWorkspacePath('~/.baton/chat');
                    setProjectMenuOpen(false);
                  }}
                  className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-[12.5px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                >
                  <MessageSquare className="h-3.5 w-3.5 shrink-0 text-[var(--subtle)]" />
                  <span className="min-w-0 flex-1 truncate">
                    {tr('Chat (no repository)', '闲聊（不绑定项目）', lang)}
                  </span>
                  {isChat && <Check className="h-3.5 w-3.5 shrink-0 text-[var(--brand-text)]" />}
                </button>
              </div>

              <div className="my-1 h-px bg-[var(--border)]" />

              {!isChat && (
                <button
                  type="button"
                  onClick={onToggleWorktree}
                  className="flex h-8 w-full items-center justify-between gap-2 rounded-[7px] px-2 text-[12px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                >
                  <span className="flex items-center gap-2">
                    <GitBranch className="h-3.5 w-3.5 text-[var(--subtle)]" />
                    <span>{tr('Isolate in Git Worktree', 'Git Worktree 分支隔离', lang)}</span>
                  </span>
                  <span
                    className={`h-3.5 w-6 rounded-full p-0.5 transition-colors ${
                      useWorktree ? 'bg-[var(--brand)]' : 'bg-[var(--input)]'
                    }`}
                  >
                    <span
                      className={`block h-2.5 w-2.5 rounded-full bg-white transition-transform ${
                        useWorktree ? 'translate-x-2.5' : 'translate-x-0'
                      }`}
                    />
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => void handleBrowseFolder()}
                className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-[12px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <FolderOpen className="h-3.5 w-3.5" />
                <span>{tr('Choose folder…', '选择其他文件夹…', lang)}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setProjectMenuOpen(false);
                  onOpenCompareModal();
                }}
                className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-[12px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <Columns2 className="h-3.5 w-3.5" />
                <span className="flex-1 truncate">{tr('Compare multiple agents…', '多智能体并行对比…', lang)}</span>
                <span className="font-mono text-[10px] text-[var(--subtle)]">⌘⇧O</span>
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="flex-[11] min-h-[32px]" />
    </div>
  );
}
