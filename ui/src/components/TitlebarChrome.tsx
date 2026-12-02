import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Columns2,
  FileDiff,
  GitBranch,
  PanelLeft,
  Pencil,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react';
import type { ConnectionState } from '../lib/daemonClient';
import { tr, type AppLanguage } from '../lib/i18n';
import { isMacDesktop, isTauriRuntime } from '../lib/tauri';
import type { ConflictEntry, DiffStats, SessionSummary } from '../types/protocol';
import { AgentLogo, engineShortLabel, RowStatusMark } from './EngineIdentity';

interface TitlebarChromeProps {
  lang: AppLanguage;
  hasWallpaper: boolean;
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
  openTabs: string[];
  activeTabId: string;
  sessionsById: Map<string, SessionSummary>;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onNewSession: (newTab?: boolean) => void;
  splitMode: boolean;
  onToggleSplitMode: () => void;
  diffDrawerOpen: boolean;
  onToggleDiffDrawer: () => void;
  activeDiffStats?: DiffStats | null;
  conflicts: ConflictEntry[];
  onOpenConflictCompare: (conflict: ConflictEntry) => void;
  connectionState: ConnectionState;
  onReconnectDaemon: () => void;
}

/**
 * Right-pane 44px TabBar aligned pixel-for-pixel with pipi's `views/TabBar.tsx`:
 * - When sidebar is collapsed on macOS Tauri, leaves 76px inset for traffic lights
 *   followed by quiet Show Sidebar & New Session buttons.
 * - Clean Obsidian-style tab pills + `+` button.
 * - Far right stays ultra quiet: ONLY contextual pills (parent back link, worktree
 *   branch when active, Conflict Radar ONLY when conflicts > 0, subtle Diff & Split toggles).
 */
export function TitlebarChrome({
  lang,
  hasWallpaper,
  sidebarOpen,
  onToggleSidebar,
  openTabs,
  activeTabId,
  sessionsById,
  onSelectTab,
  onCloseTab,
  onNewSession,
  splitMode,
  onToggleSplitMode,
  diffDrawerOpen,
  onToggleDiffDrawer,
  activeDiffStats,
  conflicts,
  onOpenConflictCompare,
  connectionState,
  onReconnectDaemon,
}: TitlebarChromeProps) {
  const [conflictMenuOpen, setConflictMenuOpen] = useState(false);
  const conflictRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!conflictMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (conflictRef.current && !conflictRef.current.contains(e.target as Node)) {
        setConflictMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setConflictMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [conflictMenuOpen]);

  const macTrafficInset = !sidebarOpen && isTauriRuntime() && isMacDesktop();
  const activeSession = activeTabId.startsWith('new') ? undefined : sessionsById.get(activeTabId);
  const parentSession = activeSession?.parentSessionId
    ? sessionsById.get(activeSession.parentSessionId)
    : undefined;
  const hasHardConflict = conflicts.some((c) => c.severity === 'conflict');
  const hasDiffChanges =
    activeDiffStats && (activeDiffStats.additions > 0 || activeDiffStats.deletions > 0);
  const showChrome = !hasWallpaper || Boolean(activeSession) || splitMode;

  return (
    <header
      data-tauri-drag-region
      style={{ paddingLeft: macTrafficInset ? 78 : 12 }}
      className={`relative z-20 flex h-[44px] w-full shrink-0 items-center justify-between gap-2 pr-2.5 select-none ${
        showChrome ? 'header-glass' : 'bg-transparent'
      }`}
    >
      {/* Left: Collapsed-sidebar actions + Tab pills + New Tab (+) */}
      <div className="flex min-w-0 flex-1 items-center gap-1" data-tauri-drag-region>
        {!sidebarOpen && (
          <div className="mr-1 flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={onToggleSidebar}
              title={tr('Show sidebar (⌘B)', '显示侧边栏 (⌘B)', lang)}
              aria-label={tr('Show sidebar', '显示侧边栏', lang)}
              className="press-feedback flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              <PanelLeft className="h-[15px] w-[15px]" strokeWidth={1.65} />
            </button>
            <button
              type="button"
              onClick={() => onNewSession(false)}
              title={tr('New session (⌘N)', '新会话 (⌘N)', lang)}
              aria-label={tr('New session', '新会话', lang)}
              className="press-feedback flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
            >
              <Pencil className="h-[14px] w-[14px]" strokeWidth={1.65} />
            </button>
          </div>
        )}

        {/* Tab Strip */}
        <div
          role="tablist"
          data-tauri-drag-region
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
        >
          {openTabs.map((tabId) => {
            const isDraft = tabId.startsWith('new');
            const session = isDraft ? undefined : sessionsById.get(tabId);
            const active = tabId === activeTabId;
            const label = isDraft
              ? tr('New session', '新会话', lang)
              : session?.title?.trim() || tr('New session', '新会话', lang);

            return (
              <div
                key={tabId}
                role="tab"
                aria-selected={active}
                onClick={() => onSelectTab(tabId)}
                onDoubleClick={() => {
                  if (openTabs.length > 1) onCloseTab(tabId);
                }}
                onAuxClick={(e) => {
                  if (e.button === 1 && openTabs.length > 1) {
                    e.preventDefault();
                    onCloseTab(tabId);
                  }
                }}
                className={`group relative flex h-[28px] max-w-[210px] min-w-[96px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[8px] border-[0.5px] pl-2 pr-1.5 text-[12px] press-feedback ${
                  active
                    ? 'border-[var(--hairline)] bg-[var(--muted)]/85 font-medium text-[var(--foreground)] dark:bg-[var(--card)]'
                    : 'border-transparent text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]'
                }`}
              >
                {session ? (
                  <span className={active ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'}>
                    <AgentLogo agentId={session.agentId} size={13} />
                  </span>
                ) : (
                  <Pencil className="h-3 w-3 shrink-0 text-[var(--subtle)]" strokeWidth={1.65} />
                )}

                <span className="min-w-0 flex-1 truncate">{label}</span>

                {session && (
                  <RowStatusMark
                    status={session.status}
                    unread={session.unread && !active}
                    pendingApprovals={session.pendingApprovalCount}
                  />
                )}

                {openTabs.length > 1 && (
                  <button
                    type="button"
                    aria-label={tr('Close tab', '关闭标签页', lang)}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCloseTab(tabId);
                    }}
                    className={`flex h-4 w-4 shrink-0 items-center justify-center rounded transition-opacity hover:bg-[var(--accent)] ${
                      active
                        ? 'opacity-55 hover:opacity-100'
                        : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <X className="h-3 w-3 text-[var(--muted-foreground)]" strokeWidth={1.8} />
                  </button>
                )}
              </div>
            );
          })}

          <button
            type="button"
            onClick={() => onNewSession(true)}
            title={tr('New tab (⌘T)', '新建标签页 (⌘T)', lang)}
            aria-label={tr('New tab', '新建标签页', lang)}
            className="press-feedback flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          >
            <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      {/* Right: Strictly contextual controls — quiet by default */}
      <div className="flex shrink-0 items-center gap-1">
        {/* Only show daemon reconnect pill when NOT connected cleanly */}
        {connectionState !== 'connected' && (
          <button
            type="button"
            onClick={onReconnectDaemon}
            title={tr('Reconnect local daemon', '重新连接本地守护进程', lang)}
            className="press-feedback flex h-6 items-center gap-1.5 rounded-[6px] bg-[var(--muted)] px-2 text-[11px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                connectionState === 'offline'
                  ? 'bg-[var(--destructive)]'
                  : 'animate-pulse bg-[var(--warning)]'
              }`}
            />
            <span>
              {connectionState === 'offline'
                ? tr('Offline', '未连接', lang)
                : tr('Connecting', '连接中', lang)}
            </span>
            <RefreshCw className="h-2.5 w-2.5 opacity-70" />
          </button>
        )}

        {/* Parent session back pill */}
        {parentSession && (
          <button
            type="button"
            onClick={() => onSelectTab(parentSession.id)}
            title={tr(`Back to ${parentSession.title}`, `回到 ${parentSession.title}`, lang)}
            className="press-feedback flex h-6 max-w-[140px] items-center gap-1 rounded-[6px] bg-[var(--muted)] px-1.5 text-[11px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          >
            <ArrowLeft className="h-3 w-3 shrink-0" strokeWidth={1.7} />
            <span className="truncate">{parentSession.title}</span>
          </button>
        )}

        {/* Conflict Radar: COMPLETELY HIDDEN when 0 conflicts */}
        {conflicts.length > 0 && (
          <div className="relative" ref={conflictRef}>
            <button
              type="button"
              onClick={() => setConflictMenuOpen((v) => !v)}
              className={`press-feedback flex h-6 items-center gap-1 rounded-[6px] px-2 text-[11px] font-medium ${
                hasHardConflict
                  ? 'bg-[var(--destructive)]/12 text-[var(--destructive)]'
                  : 'bg-[var(--warning)]/14 text-[var(--warning)]'
              }`}
            >
              <AlertTriangle className="h-3 w-3 shrink-0" strokeWidth={1.85} />
              <span className="tabular-nums">
                {lang === 'zh'
                  ? `${conflicts.length} 冲突`
                  : `${conflicts.length} ${conflicts.length === 1 ? 'conflict' : 'conflicts'}`}
              </span>
            </button>

            {conflictMenuOpen && (
              <div className="popup-surface animate-popup-in absolute right-0 top-8 z-50 w-[320px] rounded-[12px] p-2.5">
                <div className="mb-2 flex items-center justify-between px-1">
                  <span className="text-[12px] font-medium text-[var(--foreground)]">
                    {tr('Worktree Conflict Radar', '工作树冲突雷达', lang)}
                  </span>
                  <span className="text-[11px] text-[var(--subtle)]">
                    {lang === 'zh'
                      ? `${conflicts.length} 个重叠文件`
                      : `${conflicts.length} overlapping`}
                  </span>
                </div>
                <div className="max-h-60 space-y-1.5 overflow-y-auto">
                  {conflicts.map((c) => (
                    <div
                      key={`${c.workspacePath}:${c.filePath}`}
                      className="rounded-[8px] border border-[var(--border)] bg-[var(--background)]/70 p-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-mono text-[11.5px] text-[var(--foreground)]">
                          {c.filePath}
                        </span>
                        {c.overlappingLines[0] && (
                          <span className="shrink-0 font-mono text-[10.5px] text-[var(--destructive)]">
                            L{c.overlappingLines[0].start}–L{c.overlappingLines[0].end}
                          </span>
                        )}
                      </div>
                      <div className="mt-1.5 space-y-1">
                        {c.sessions.map((ref) => (
                          <div
                            key={ref.sessionId}
                            className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted-foreground)]"
                          >
                            <span className="flex min-w-0 items-center gap-1.5">
                              <AgentLogo agentId={ref.agentId} size={11} />
                              <span className="shrink-0 font-medium text-[var(--foreground)]">
                                {engineShortLabel(ref.agentId)}
                              </span>
                              <span className="truncate">{ref.sessionTitle}</span>
                            </span>
                            {ref.branch && (
                              <span className="shrink-0 font-mono text-[10px] text-[var(--subtle)]">
                                {ref.branch}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          onOpenConflictCompare(c);
                          setConflictMenuOpen(false);
                        }}
                        className="press-feedback mt-2 flex h-6 w-full items-center justify-center rounded-[6px] bg-[var(--brand)] text-[11.5px] font-medium text-[var(--brand-foreground)] hover:opacity-90"
                      >
                        {tr('Compare Side-by-Side', '分屏对比查看', lang)}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Active session worktree branch chip (clicks open Diff drawer) */}
        {activeSession?.branch && (
          <button
            type="button"
            onClick={onToggleDiffDrawer}
            title={tr('Open Worktree Diff & Review (⌘D)', '查看工作树 Diff 与评审 (⌘D)', lang)}
            className={`press-feedback flex h-6 max-w-[170px] items-center gap-1.5 rounded-[6px] px-2 font-mono text-[11px] ${
              diffDrawerOpen
                ? 'bg-[var(--brand-soft)] text-[var(--brand-text)]'
                : 'bg-[var(--muted)] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]'
            }`}
          >
            <GitBranch className="h-3 w-3 shrink-0" strokeWidth={1.7} />
            <span className="truncate">{activeSession.branch}</span>
            {hasDiffChanges && activeDiffStats && (
              <span className="flex shrink-0 items-center gap-1 tabular-nums text-[10.5px]">
                <span className="text-[var(--success)]">+{activeDiffStats.additions}</span>
                <span className="text-[var(--destructive)]">-{activeDiffStats.deletions}</span>
              </span>
            )}
          </button>
        )}

        {/* Subtle Diff toggle when active session has no worktree chip */}
        {activeSession && !activeSession.branch && (
          <button
            type="button"
            onClick={onToggleDiffDrawer}
            title={tr('Toggle Diff & Review (⌘D)', '切换变更评审抽屉 (⌘D)', lang)}
            aria-label={tr('Diff & Review', '变更评审', lang)}
            className={`press-feedback flex h-7 items-center gap-1 rounded-[6px] px-1.5 text-[11px] ${
              diffDrawerOpen
                ? 'bg-[var(--accent)] text-[var(--foreground)]'
                : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]'
            }`}
          >
            <FileDiff className="h-[15px] w-[15px]" strokeWidth={1.65} />
            {hasDiffChanges && activeDiffStats && (
              <span className="font-mono tabular-nums text-[10.5px]">
                <span className="text-[var(--success)]">+{activeDiffStats.additions}</span>{' '}
                <span className="text-[var(--destructive)]">-{activeDiffStats.deletions}</span>
              </span>
            )}
          </button>
        )}

        {/* Quiet Split view toggle icon at far right (matches pip-zh-dark.png) */}
        <button
          type="button"
          onClick={onToggleSplitMode}
          title={tr('Toggle Split View (⌘\\)', '切换分屏对比 (⌘\\)', lang)}
          aria-label={tr('Split View', '分屏对比', lang)}
          className={`press-feedback flex h-7 w-7 items-center justify-center rounded-[6px] ${
            splitMode
              ? 'bg-[var(--accent)] text-[var(--foreground)]'
              : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]'
          }`}
        >
          <Columns2 className="h-[15px] w-[15px]" strokeWidth={1.65} />
        </button>
      </div>
    </header>
  );
}
