import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ChevronRight,
  Columns2,
  Folder,
  FolderOpen,
  GitFork,
  Github,
  MessageSquare,
  PanelLeft,
  Pencil,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react';
import { tr, type AppLanguage } from '../lib/i18n';
import type { MascotCoatId } from '../lib/prefs';
import type { AgentCatalogEntry, SessionSummary, WorkspaceEntry } from '../types/protocol';
import { AgentLogo, engineDisplayName, RowStatusMark } from './EngineIdentity';
import { Mascot } from './Mascot';

export const CHAT_WORKSPACE_NAME = '__baton_chat__';

export function isChatWorkspacePath(path: string): boolean {
  const normalized = path.replace(/\/+$/, '');
  return normalized.endsWith('/.baton/chat') || normalized === '~/.baton/chat';
}

interface LeftSidebarProps {
  open: boolean;
  width: number;
  onWidthChange: (next: number) => void;
  onResetWidth: () => void;
  onCollapse: () => void;
  hasWallpaper: boolean;
  lang: AppLanguage;
  mascotCoat: MascotCoatId;
  agents: AgentCatalogEntry[];
  workspaces: WorkspaceEntry[];
  sessions: SessionSummary[];
  archivedIds: Set<string>;
  activeSessionId: string | null;
  activeWorkspacePath: string;
  collapsedGroups: Record<string, boolean>;
  collapsedWorkspaces: Record<string, boolean>;
  onToggleGroup: (groupId: string) => void;
  onToggleWorkspace: (path: string) => void;
  onNewSession: (opts?: { workspacePath?: string; newTab?: boolean; chat?: boolean }) => void;
  onAddWorkspace: () => void;
  onSelectSession: (sessionId: string, opts?: { newTab?: boolean }) => void;
  onOpenInSplit: (sessionId: string) => void;
  onRenameSession: (sessionId: string, newTitle: string) => void;
  onForkSession: (sessionId: string) => void;
  onToggleArchiveSession: (sessionId: string) => void;
  onDeleteSession: (sessionId: string) => void;
  onOpenSettings: () => void;
  settingsOpen: boolean;
}

interface ContextMenuState {
  sessionId: string;
  x: number;
  y: number;
}

export function LeftSidebar({
  open,
  width,
  onWidthChange,
  onResetWidth,
  onCollapse,
  hasWallpaper,
  lang,
  mascotCoat,
  agents,
  workspaces,
  sessions,
  archivedIds,
  activeSessionId,
  activeWorkspacePath,
  collapsedGroups,
  collapsedWorkspaces,
  onToggleGroup,
  onToggleWorkspace,
  onNewSession,
  onAddWorkspace,
  onSelectSession,
  onOpenInSplit,
  onRenameSession,
  onForkSession,
  onToggleArchiveSession,
  onDeleteSession,
  onOpenSettings,
  settingsOpen,
}: LeftSidebarProps) {
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [draggingSash, setDraggingSash] = useState(false);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const dragStartRef = useRef<{ x: number; width: number } | null>(null);

  const agentById = useMemo(
    () => new Map(agents.map((a) => [a.id, a])),
    [agents]
  );

  // Close context menu on outside click / Escape
  useEffect(() => {
    if (!ctxMenu) return;
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  // Drag resize sash
  useEffect(() => {
    if (!draggingSash) return;
    const onMove = (e: MouseEvent) => {
      if (!dragStartRef.current) return;
      const next = dragStartRef.current.width + (e.clientX - dragStartRef.current.x);
      if (next < 160) {
        setDraggingSash(false);
        dragStartRef.current = null;
        onCollapse();
        return;
      }
      onWidthChange(Math.max(216, Math.min(380, next)));
    };
    const onUp = () => {
      setDraggingSash(false);
      dragStartRef.current = null;
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, [draggingSash, onCollapse, onWidthChange]);

  const activeSessions = useMemo(
    () => sessions.filter((s) => !archivedIds.has(s.id)),
    [sessions, archivedIds]
  );
  const archivedSessions = useMemo(
    () => sessions.filter((s) => archivedIds.has(s.id)),
    [sessions, archivedIds]
  );

  const projectWorkspaces = useMemo(
    () => workspaces.filter((w) => !isChatWorkspacePath(w.path)),
    [workspaces]
  );

  const chatSessions = useMemo(
    () => activeSessions.filter((s) => isChatWorkspacePath(s.workspacePath)),
    [activeSessions]
  );

  const sessionsByWorkspace = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const s of activeSessions) {
      if (isChatWorkspacePath(s.workspacePath)) continue;
      const arr = map.get(s.workspacePath) ?? [];
      arr.push(s);
      map.set(s.workspacePath, arr);
    }
    return map;
  }, [activeSessions]);

  const childrenByParent = useMemo(() => {
    const map = new Map<string, SessionSummary[]>();
    for (const s of activeSessions) {
      if (s.parentSessionId) {
        const arr = map.get(s.parentSessionId) ?? [];
        arr.push(s);
        map.set(s.parentSessionId, arr);
      }
    }
    return map;
  }, [activeSessions]);

  // All non-child recent sessions sorted by updatedAt desc
  const recentRoots = useMemo(() => {
    const idSet = new Set(activeSessions.map((s) => s.id));
    return [...activeSessions]
      .filter((s) => !s.parentSessionId || !idSet.has(s.parentSessionId))
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }, [activeSessions]);

  const isEmptyWorkspace =
    activeSessions.length === 0 && archivedSessions.length === 0 && projectWorkspaces.length <= 1;

  const commitRename = (sessionId: string) => {
    const next = renameDraft.trim();
    if (next) {
      onRenameSession(sessionId, next);
    }
    setRenamingId(null);
    setRenameDraft('');
  };

  const renderSessionRow = (
    session: SessionSummary,
    opts: { indentPx?: number; keyPrefix: string }
  ) => {
    const isActive = activeSessionId === session.id;
    const isEditing = renamingId === session.id;
    const ag = agentById.get(session.agentId);
    const available = ag ? ag.available : true;
    const engName = engineDisplayName(session.agentId, ag?.name);
    const title = session.title?.trim() || tr('New session', '新会话', lang);
    const tooltip = `${engName}${session.branch ? ` · ${session.branch}` : ''}`;

    return (
      <div
        key={`${opts.keyPrefix}:${session.id}`}
        onContextMenu={(e) => {
          e.preventDefault();
          setCtxMenu({ sessionId: session.id, x: e.clientX, y: e.clientY });
        }}
        onAuxClick={(e) => {
          if (e.button === 1) {
            e.preventDefault();
            onSelectSession(session.id, { newTab: true });
          }
        }}
        onClick={(e) => {
          if (isEditing) return;
          const newTab = e.metaKey || e.ctrlKey;
          onSelectSession(session.id, { newTab });
        }}
        onDoubleClick={() => {
          setRenamingId(session.id);
          setRenameDraft(title);
        }}
        title={tooltip}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !isEditing) {
            onSelectSession(session.id, { newTab: e.metaKey || e.ctrlKey });
          }
        }}
        style={{ paddingLeft: opts.indentPx ?? 10 }}
        className={`group relative flex h-[28px] w-full items-center gap-2 rounded-[6px] pr-2 text-left press-feedback ${
          isActive
            ? 'bg-[var(--sidebar-accent)] font-medium text-[var(--sidebar-foreground)]'
            : 'text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)]'
        }`}
      >
        <span className="flex h-4 w-4 shrink-0 items-center justify-center">
          <AgentLogo agentId={session.agentId} size={14} available={available} />
        </span>

        {isEditing ? (
          <input
            autoFocus
            value={renameDraft}
            onChange={(e) => setRenameDraft(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onBlur={() => commitRename(session.id)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') commitRename(session.id);
              if (e.key === 'Escape') {
                setRenamingId(null);
                setRenameDraft('');
              }
            }}
            className="h-[22px] min-w-0 flex-1 rounded bg-[var(--background)] px-1.5 text-[12.5px] text-[var(--foreground)] outline-none ring-1 ring-[var(--ring)]"
          />
        ) : (
          <span className="min-w-0 flex-1 truncate text-[13px] leading-[1.35]">
            {title}
          </span>
        )}

        <span className="flex h-5 w-4 shrink-0 items-center justify-center">
          <RowStatusMark
            status={session.status}
            unread={session.unread && !isActive}
            pendingApprovals={session.pendingApprovalCount}
          />
        </span>
      </div>
    );
  };

  if (!open) return null;

  const workspacesCollapsed = Boolean(collapsedGroups.workspaces);
  const recentsCollapsed = Boolean(collapsedGroups.recents);
  const archivedCollapsed = collapsedGroups.archived !== false;

  const ctxSession = ctxMenu ? sessions.find((s) => s.id === ctxMenu.sessionId) : null;

  return (
    <aside
      style={{ width }}
      className={`relative z-20 flex h-full shrink-0 flex-col border-r border-[var(--sidebar-border)] select-none ${
        hasWallpaper
          ? 'bg-[color-mix(in_oklch,var(--sidebar)_66%,transparent)] sidebar-glass'
          : 'bg-[var(--sidebar)]'
      }`}
    >
      {/* Top 44px strip: macOS traffic lights sit on the left; ONLY hide-sidebar icon on the right */}
      <div
        data-tauri-drag-region
        className="flex h-[44px] shrink-0 items-center justify-end pr-2.5 pl-[78px]"
      >
        <button
          type="button"
          onClick={onCollapse}
          title={tr('Hide sidebar (⌘B)', '隐藏侧边栏 (⌘B)', lang)}
          aria-label={tr('Hide sidebar', '隐藏侧边栏', lang)}
          className="press-feedback flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)]"
        >
          <PanelLeft className="h-[15px] w-[15px]" strokeWidth={1.65} />
        </button>
      </div>

      {/* Primary quiet action row: ✎ 新会话 (exact pipi Sidebar.tsx:2333) */}
      <div className="shrink-0 px-2 pb-2">
        <button
          type="button"
          onClick={(e) => onNewSession({ newTab: e.metaKey || e.ctrlKey })}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              onNewSession({ newTab: true });
            }
          }}
          title={tr('New session (⌘N)', '新会话 (⌘N)', lang)}
          className="press-feedback flex h-8 w-full items-center gap-2 rounded-[6px] px-2.5 text-[13px] text-[var(--sidebar-foreground)] hover:bg-[var(--sidebar-accent)]"
        >
          <Pencil className="h-[14px] w-[14px] shrink-0 text-[var(--muted-foreground)]" strokeWidth={1.65} />
          <span className="truncate">{tr('New session', '新会话', lang)}</span>
        </button>
      </div>

      {/* Scrollable Tree: 工作区 + 最近 + 已归档 */}
      <div className="relative flex-1 overflow-y-auto px-2 pb-2">
        {/* Workspaces group */}
        <div className="mb-4">
          <div className="group flex h-6 items-center justify-between px-2">
            <button
              type="button"
              onClick={() => onToggleGroup('workspaces')}
              className="flex min-w-0 items-center gap-1 text-[11.5px] font-medium text-[var(--subtle)] transition-colors hover:text-[var(--muted-foreground)]"
            >
              <span>{tr('Workspaces', '工作区', lang)}</span>
              <span className="tabular-nums text-[11px] opacity-80">
                {projectWorkspaces.length + 1}
              </span>
              <ChevronRight
                className={`h-3 w-3 transition-transform duration-150 ${
                  workspacesCollapsed ? '' : 'rotate-90'
                }`}
                strokeWidth={1.8}
              />
            </button>
            <button
              type="button"
              onClick={onAddWorkspace}
              title={tr('Add project folder (⌘O)', '添加项目文件夹 (⌘O)', lang)}
              className="press-feedback flex h-5 w-5 items-center justify-center rounded text-[var(--subtle)] opacity-0 transition-opacity hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)] group-hover:opacity-100 focus-visible:opacity-100"
            >
              <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
            </button>
          </div>

          {!workspacesCollapsed && (
            <div className="mt-1 space-y-0.5">
              {projectWorkspaces.map((ws) => {
                const wsSessions = sessionsByWorkspace.get(ws.path) ?? [];
                const wsRootSessions = wsSessions.filter(
                  (s) => !s.parentSessionId || !wsSessions.some((p) => p.id === s.parentSessionId)
                );
                const wsCollapsed = Boolean(collapsedWorkspaces[ws.path]);
                const isSelectedWs = activeWorkspacePath === ws.path && !activeSessionId;

                return (
                  <div key={ws.path} className="space-y-0.5">
                    <div
                      className={`group flex h-[28px] items-center gap-1.5 rounded-[6px] px-2.5 press-feedback ${
                        isSelectedWs
                          ? 'bg-[var(--sidebar-accent)] text-[var(--sidebar-foreground)]'
                          : 'text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => onToggleWorkspace(ws.path)}
                        title={ws.path}
                        className="flex min-w-0 flex-1 items-center gap-2 text-left"
                      >
                        {wsCollapsed ? (
                          <Folder className="h-[14px] w-[14px] shrink-0 text-[var(--subtle)]" strokeWidth={1.6} />
                        ) : (
                          <FolderOpen className="h-[14px] w-[14px] shrink-0 text-[var(--subtle)]" strokeWidth={1.6} />
                        )}
                        <span className="truncate text-[13px]">{ws.name}</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onNewSession({ workspacePath: ws.path, newTab: e.metaKey || e.ctrlKey });
                        }}
                        title={tr(`New session in ${ws.name}`, `在 ${ws.name} 新建会话`, lang)}
                        className="press-feedback flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--subtle)] opacity-0 hover:bg-[var(--accent)] hover:text-[var(--foreground)] group-hover:opacity-100 focus-visible:opacity-100"
                      >
                        <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                      </button>
                    </div>

                    {!wsCollapsed && wsRootSessions.length > 0 && (
                      <div className="space-y-0.5">
                        {wsRootSessions.map((sess) => {
                          const kids = childrenByParent.get(sess.id) ?? [];
                          return (
                            <React.Fragment key={`ws:${sess.id}`}>
                              {renderSessionRow(sess, { indentPx: 24, keyPrefix: 'ws' })}
                              {kids.map((kid) =>
                                renderSessionRow(kid, { indentPx: 38, keyPrefix: 'ws-kid' })
                              )}
                            </React.Fragment>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Built-in 闲聊 (Chat without git repo — exact pipi habit) */}
              <div className="space-y-0.5">
                <div
                  className={`group flex h-[28px] items-center gap-1.5 rounded-[6px] px-2.5 press-feedback ${
                    isChatWorkspacePath(activeWorkspacePath) && !activeSessionId
                      ? 'bg-[var(--sidebar-accent)] text-[var(--sidebar-foreground)]'
                      : 'text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => onNewSession({ chat: true })}
                    className="flex min-w-0 flex-1 items-center gap-2 text-left"
                  >
                    <MessageSquare className="h-[14px] w-[14px] shrink-0 text-[var(--subtle)]" strokeWidth={1.6} />
                    <span className="truncate text-[13px]">{tr('Chat', '闲聊', lang)}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onNewSession({ chat: true, newTab: e.metaKey || e.ctrlKey });
                    }}
                    title={tr('New chat', '新建闲聊', lang)}
                    className="press-feedback flex h-5 w-5 shrink-0 items-center justify-center rounded text-[var(--subtle)] opacity-0 hover:bg-[var(--accent)] hover:text-[var(--foreground)] group-hover:opacity-100 focus-visible:opacity-100"
                  >
                    <Plus className="h-3.5 w-3.5" strokeWidth={1.75} />
                  </button>
                </div>
                {chatSessions.length > 0 && (
                  <div className="space-y-0.5">
                    {chatSessions.map((sess) =>
                      renderSessionRow(sess, { indentPx: 24, keyPrefix: 'chat' })
                    )}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Recent group (最近) */}
        {recentRoots.length > 0 && (
          <div className="mb-4">
            <div className="group flex h-6 items-center justify-between px-2">
              <button
                type="button"
                onClick={() => onToggleGroup('recents')}
                className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--subtle)] transition-colors hover:text-[var(--muted-foreground)]"
              >
                <span>{tr('Recent', '最近', lang)}</span>
                {recentsCollapsed && (
                  <ChevronRight className="h-3 w-3" strokeWidth={1.8} />
                )}
              </button>
              <button
                type="button"
                onClick={() => onNewSession()}
                title={tr('New session (⌘N)', '新会话 (⌘N)', lang)}
                className="press-feedback flex h-5 w-5 items-center justify-center rounded text-[var(--subtle)] opacity-0 transition-opacity hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)] group-hover:opacity-100 focus-visible:opacity-100"
              >
                <Pencil className="h-3 w-3" strokeWidth={1.7} />
              </button>
            </div>

            {!recentsCollapsed && (
              <div className="mt-1 space-y-0.5">
                {recentRoots.map((sess) => {
                  const kids = childrenByParent.get(sess.id) ?? [];
                  return (
                    <React.Fragment key={`rec:${sess.id}`}>
                      {renderSessionRow(sess, { indentPx: 10, keyPrefix: 'rec' })}
                      {kids.map((kid) =>
                        renderSessionRow(kid, { indentPx: 24, keyPrefix: 'rec-kid' })
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* Archived group (only shown when archived sessions exist) */}
        {archivedSessions.length > 0 && (
          <div className="mb-2">
            <div className="flex h-6 items-center justify-between px-2">
              <button
                type="button"
                onClick={() => onToggleGroup('archived')}
                className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--subtle)] transition-colors hover:text-[var(--muted-foreground)]"
              >
                <span>{tr('Archived', '已归档', lang)}</span>
                <span className="tabular-nums text-[11px] opacity-80">
                  {archivedSessions.length}
                </span>
                <ChevronRight
                  className={`h-3 w-3 transition-transform duration-150 ${
                    archivedCollapsed ? '' : 'rotate-90'
                  }`}
                  strokeWidth={1.8}
                />
              </button>
            </div>
            {!archivedCollapsed && (
              <div className="mt-1 space-y-0.5 opacity-75">
                {archivedSessions.map((sess) =>
                  renderSessionRow(sess, { indentPx: 10, keyPrefix: 'arch' })
                )}
              </div>
            )}
          </div>
        )}

        {/* Quiet empty single-folder mascot (exact pipi Sidebar.tsx:2262) */}
        {isEmptyWorkspace && (
          <div className="pointer-events-none flex flex-col items-center justify-center gap-2.5 px-6 pt-16 text-center opacity-80">
            <Mascot size={40} coat={mascotCoat} mood="sleep" still />
            <span className="text-[12px] text-[var(--subtle)]">
              {tr('No sessions here yet.', '此文件夹暂无会话。', lang)}
            </span>
          </div>
        )}
      </div>

      {/* Sidebar Footer: quiet Settings gear (left) & GitHub link (right) */}
      <div className="shrink-0 px-2.5 py-2">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={onOpenSettings}
            title={tr('Settings (⌘,)', '设置 (⌘,)', lang)}
            aria-label={tr('Settings', '设置', lang)}
            className={`press-feedback flex h-7 w-7 items-center justify-center rounded-[6px] ${
              settingsOpen
                ? 'bg-[var(--sidebar-accent)] text-[var(--sidebar-foreground)]'
                : 'text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)]'
            }`}
          >
            <Settings className="h-[15px] w-[15px]" strokeWidth={1.65} />
          </button>

          <a
            href="https://github.com/botshen/baton"
            target="_blank"
            rel="noreferrer"
            title={tr('Baton on GitHub', 'GitHub 上的 Baton', lang)}
            aria-label="GitHub"
            className="press-feedback flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)]"
          >
            <Github className="h-[15px] w-[15px]" strokeWidth={1.65} />
          </a>
        </div>
      </div>

      {/* Drag-to-resize sidebar sash */}
      <div
        role="separator"
        aria-orientation="vertical"
        onMouseDown={(e) => {
          e.preventDefault();
          dragStartRef.current = { x: e.clientX, width };
          setDraggingSash(true);
        }}
        onDoubleClick={onResetWidth}
        className="group absolute inset-y-0 -right-1 z-30 w-2 cursor-col-resize"
      >
        <div
          className={`mx-auto h-full w-[1.5px] transition-opacity duration-150 ${
            draggingSash
              ? 'bg-[var(--brand)]/50 opacity-100'
              : 'bg-[var(--foreground)]/15 opacity-0 group-hover:opacity-100'
          }`}
        />
      </div>

      {/* Session Context Menu */}
      {ctxMenu && ctxSession && (
        <div
          ref={ctxMenuRef}
          style={{
            left: Math.min(ctxMenu.x, window.innerWidth - 210),
            top: Math.min(ctxMenu.y, window.innerHeight - 220),
          }}
          className="popup-surface animate-popup-in fixed z-50 w-48 rounded-[10px] p-1 text-[12.5px]"
        >
          <button
            type="button"
            onClick={() => {
              onSelectSession(ctxSession.id, { newTab: true });
              setCtxMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-[var(--foreground)] hover:bg-[var(--accent)]"
          >
            <Plus className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span>{tr('Open in New Tab', '在新标签页中打开', lang)}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onOpenInSplit(ctxSession.id);
              setCtxMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-[var(--foreground)] hover:bg-[var(--accent)]"
          >
            <Columns2 className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span>{tr('Open in Split View', '在分屏中打开', lang)}</span>
          </button>
          <div className="my-1 h-px bg-[var(--border)]" />
          <button
            type="button"
            onClick={() => {
              setRenamingId(ctxSession.id);
              setRenameDraft(ctxSession.title || tr('New session', '新会话', lang));
              setCtxMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-[var(--foreground)] hover:bg-[var(--accent)]"
          >
            <Pencil className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span>{tr('Rename', '重命名', lang)}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onForkSession(ctxSession.id);
              setCtxMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-[var(--foreground)] hover:bg-[var(--accent)]"
          >
            <GitFork className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span>{tr('Fork / Handoff…', '分叉 / 切换引擎…', lang)}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              onToggleArchiveSession(ctxSession.id);
              setCtxMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-[var(--foreground)] hover:bg-[var(--accent)]"
          >
            <Archive className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
            <span>
              {archivedIds.has(ctxSession.id)
                ? tr('Unarchive', '取消归档', lang)
                : tr('Archive', '归档', lang)}
            </span>
          </button>
          <div className="my-1 h-px bg-[var(--border)]" />
          <button
            type="button"
            onClick={() => {
              onDeleteSession(ctxSession.id);
              setCtxMenu(null);
            }}
            className="flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-[var(--destructive)] hover:bg-[var(--accent)]"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>{tr('Delete', '删除会话', lang)}</span>
          </button>
        </div>
      )}
    </aside>
  );
}
