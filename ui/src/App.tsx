import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { DiffReviewDrawer } from './components/DiffReviewDrawer';
import { EmptyLaunchpad } from './components/EmptyLaunchpad';
import { isChatWorkspacePath, LeftSidebar } from './components/LeftSidebar';
import {
  CommandPaletteModal,
  ForkSessionModal,
  MultiAgentCompareModal,
  type PaletteCommand,
} from './components/Modals';
import { SessionPane } from './components/SessionPane';
import { SettingsModal, type SettingsSection } from './components/SettingsModal';
import { TitlebarChrome } from './components/TitlebarChrome';
import {
  hasActiveWallpaper,
  PaneVeil,
  WALLPAPER_PRESETS,
  WallpaperUnderlay,
} from './components/WallpaperLayer';
import {
  BatonDaemonClient,
  connectDaemonSocket,
  type ConnectionState,
} from './lib/daemonClient';
import { setCurrentLanguage, tr } from './lib/i18n';
import {
  loadPrefs,
  resolveEffectiveTheme,
  savePrefs,
  SIDEBAR_DEFAULT_WIDTH,
  type UserPrefs,
} from './lib/prefs';
import {
  buildLocalVerificationResult,
  INITIAL_AGENTS,
  INITIAL_APPROVALS,
  INITIAL_CONFLICTS,
  INITIAL_DIFFS,
  INITIAL_SESSIONS,
  INITIAL_TRANSCRIPTS,
  INITIAL_WORKSPACES,
} from './lib/sandboxData';
import {
  fetchTauriDaemonInfo,
  isTauriRuntime,
  pickNativeFolder,
  tauriListen,
} from './lib/tauri';
import {
  appendDictatedText,
  VoiceDictationController,
} from './lib/voiceController';
import type {
  AgentCatalogEntry,
  ApprovalDecision,
  ApprovalRequest,
  CompareTarget,
  ConflictEntry,
  DaemonEnvelope,
  ReviewComment,
  RuntimeMode,
  SessionDiff,
  SessionSummary,
  TranscriptItem,
  VerificationResult,
  WorkspaceEntry,
} from './types/protocol';

type InitialUrlScene = 'empty' | 'active' | 'compare' | 'review' | 'settings';

const LIVE_DEFAULT_WORKSPACES: WorkspaceEntry[] = [INITIAL_WORKSPACES[0]];

function isTransientActiveStatus(status: SessionSummary['status']): boolean {
  return status === 'starting' || status === 'running';
}

function chooseFresherSession(
  existing: SessionSummary,
  incoming: SessionSummary,
  source: 'ws' | 'http'
): SessionSummary {
  if (source === 'ws') {
    return incoming.updatedAt >= existing.updatedAt ? incoming : existing;
  }
  if (incoming.updatedAt < existing.updatedAt) {
    return existing;
  }
  if (
    !isTransientActiveStatus(existing.status) &&
    isTransientActiveStatus(incoming.status)
  ) {
    return existing;
  }
  return incoming;
}

function mergeSessionsById(
  existing: SessionSummary[],
  incoming: SessionSummary[],
  source: 'ws' | 'http' = 'http'
): SessionSummary[] {
  const map = new Map<string, SessionSummary>();
  for (const s of existing) {
    const prev = map.get(s.id);
    map.set(s.id, prev ? chooseFresherSession(prev, s, source) : s);
  }
  for (const inc of incoming) {
    const prev = map.get(inc.id);
    map.set(inc.id, prev ? chooseFresherSession(prev, inc, source) : inc);
  }
  return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
}

function sortAndFilterAgents(
  rawAgents: AgentCatalogEntry[],
  allowFake: boolean
): AgentCatalogEntry[] {
  const filtered = allowFake
    ? rawAgents
    : rawAgents.filter((a) => a.protocol !== 'fake' && a.id !== 'fake');
  return [...filtered].sort((a, b) => {
    const rank = (ag: AgentCatalogEntry) => {
      if (ag.id === 'antigravity') return 0;
      if (ag.id === 'pi') return 1;
      if (ag.available) return 2;
      return 3;
    };
    return rank(a) - rank(b);
  });
}

function readInitialUrlParams(): {
  scene: InitialUrlScene | null;
  themeOverride: 'dark' | 'light' | null;
  langOverride: 'zh' | 'en' | null;
  wallpaperOverride: UserPrefs['wallpaperPreset'] | null;
} {
  if (typeof window === 'undefined') {
    return { scene: null, themeOverride: null, langOverride: null, wallpaperOverride: null };
  }
  const params = new URLSearchParams(window.location.search);
  const rawState = (params.get('state') || params.get('scene') || '').toLowerCase();
  const rawTheme = (params.get('theme') || '').toLowerCase();
  const rawLang = (params.get('lang') || '').toLowerCase();
  const rawWp = (params.get('wallpaper') || '').toLowerCase();
  const scene: InitialUrlScene | null =
    rawState === 'empty' ||
    rawState === 'active' ||
    rawState === 'compare' ||
    rawState === 'review' ||
    rawState === 'settings'
      ? (rawState as InitialUrlScene)
      : null;
  const themeOverride =
    rawTheme === 'light' ? 'light' : rawTheme === 'dark' ? 'dark' : null;
  const langOverride = rawLang === 'en' ? 'en' : rawLang === 'zh' ? 'zh' : null;
  const wallpaperOverride =
    rawWp === 'mist' || rawWp === 'sakura' || rawWp === 'dusk' || rawWp === 'aurora' || rawWp === 'none'
      ? (rawWp as UserPrefs['wallpaperPreset'])
      : null;
  return { scene, themeOverride, langOverride, wallpaperOverride };
}

export function App() {
  const urlInit = useMemo(readInitialUrlParams, []);
  const [prefs, setPrefs] = useState<UserPrefs>(() => {
    const loaded = loadPrefs();
    return {
      ...loaded,
      appearance: urlInit.themeOverride ?? loaded.appearance,
      language: urlInit.langOverride ?? loaded.language,
      wallpaperPreset: urlInit.wallpaperOverride ?? loaded.wallpaperPreset,
    };
  });

  const updatePrefs = useCallback((patch: Partial<UserPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      savePrefs(next);
      return next;
    });
  }, []);

  const lang = prefs.language;
  setCurrentLanguage(lang);

  const effectiveTheme = resolveEffectiveTheme(prefs.appearance);
  const wallpaperOn = hasActiveWallpaper(
    prefs.wallpaperPreset,
    prefs.wallpaperCustomDataUrl
  );

  // Sync theme & font sizes to document root
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', effectiveTheme);
    document.documentElement.style.setProperty('--font-ui', `${prefs.uiFontSize}px`);
    document.documentElement.style.setProperty('--font-reading', `${prefs.readingFontSize}px`);
    document.documentElement.style.setProperty('--font-code', `${prefs.codeFontSize}px`);
  }, [effectiveTheme, prefs.uiFontSize, prefs.readingFontSize, prefs.codeFontSize]);

  // Listen to OS theme change when appearance === 'system'
  const [, setSystemTick] = useState(0);
  useEffect(() => {
    if (prefs.appearance !== 'system' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => setSystemTick((t) => t + 1);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, [prefs.appearance]);

  const [splitMode, setSplitMode] = useState(urlInit.scene === 'compare');
  const [diffDrawerOpen, setDiffDrawerOpen] = useState(urlInit.scene === 'review');
  const [settingsOpen, setSettingsOpen] = useState(urlInit.scene === 'settings');
  const [settingsSection, setSettingsSection] = useState<SettingsSection>('general');

  const [connectionState, setConnectionState] = useState<ConnectionState>('connecting');
  const daemonOnlineRef = useRef(false);
  const lastSeqRef = useRef(0);
  const clientRef = useRef(new BatonDaemonClient());

  // Core Workspace Data
  const [agents, setAgents] = useState<AgentCatalogEntry[]>(() =>
    sortAndFilterAgents(INITIAL_AGENTS, false)
  );
  const [probingAgents, setProbingAgents] = useState(false);
  const [workspaces, setWorkspaces] = useState<WorkspaceEntry[]>(() =>
    urlInit.scene ? INITIAL_WORKSPACES : LIVE_DEFAULT_WORKSPACES
  );
  const [sessions, setSessions] = useState<SessionSummary[]>(() =>
    urlInit.scene ? INITIAL_SESSIONS : []
  );
  const [transcriptsBySession, setTranscriptsBySession] = useState<
    Record<string, TranscriptItem[]>
  >(() => (urlInit.scene ? INITIAL_TRANSCRIPTS : {}));
  const [approvalsBySession, setApprovalsBySession] = useState<
    Record<string, ApprovalRequest[]>
  >(() => (urlInit.scene ? INITIAL_APPROVALS : {}));
  const [diffsBySession, setDiffsBySession] = useState<Record<string, SessionDiff>>(() =>
    urlInit.scene ? INITIAL_DIFFS : {}
  );
  const [conflicts, setConflicts] = useState<ConflictEntry[]>(() =>
    urlInit.scene ? INITIAL_CONFLICTS : []
  );
  const [reviewCommentsBySession, setReviewCommentsBySession] = useState<
    Record<string, ReviewComment[]>
  >({});
  const [verificationBySession, setVerificationBySession] = useState<
    Record<string, VerificationResult>
  >({});

  // Tab Strip (Obsidian / pipi tab model)
  const initialTabs = useMemo(() => {
    if (urlInit.scene === 'active' || urlInit.scene === 'review') {
      return ['ses-agy-mcp', 'ses-pi-mcp'];
    }
    if (urlInit.scene === 'compare') {
      return ['ses-agy-mcp', 'ses-pi-mcp'];
    }
    return ['new'];
  }, [urlInit.scene]);

  const [openTabs, setOpenTabs] = useState<string[]>(initialTabs);
  const [activeTabId, setActiveTabId] = useState<string>(initialTabs[0]);
  const [secondarySessionId, setSecondarySessionId] = useState<string | null>(
    urlInit.scene === 'compare' ? 'ses-pi-mcp' : null
  );

  // Launchpad / Draft state
  const [selectedAgentId, setSelectedAgentId] = useState<string>('antigravity');
  const [selectedModelId, setSelectedModelId] = useState<string>('');
  const [selectedEffort, setSelectedEffort] = useState<string>('high');
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(prefs.preferredRuntimeMode);
  const [workspacePath, setWorkspacePath] = useState<string>('/Users/bot/code/baton');
  const [useWorktree, setUseWorktree] = useState<boolean>(prefs.defaultWorktree);
  const [launchDraft, setLaunchDraft] = useState<string>('');
  const [isLaunching, setIsLaunching] = useState(false);
  const [launchError, setLaunchError] = useState<string | null>(null);
  const [draftsBySession, setDraftsBySession] = useState<Record<string, string>>({});

  // Diff / Verify / Merge loading states
  const [loadingDiff, setLoadingDiff] = useState(false);
  const [submittingReview, setSubmittingReview] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [merging, setMerging] = useState(false);
  const [mergeStatus, setMergeStatus] = useState<string | null>(null);

  // Modals
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [compareModalOpen, setCompareModalOpen] = useState(false);
  const [forkModalTarget, setForkModalTarget] = useState<{
    sessionId: string;
    upToItemId?: string;
  } | null>(null);

  // Voice Dictation State
  const [voiceActive, setVoiceActive] = useState(false);
  const [voiceDeviceLabel, setVoiceDeviceLabel] = useState('MacBook Pro麦克风');
  const [voiceBars, setVoiceBars] = useState<number[]>(() =>
    Array.from({ length: 16 }, () => 0.1)
  );
  const [voicePartial, setVoicePartial] = useState('');
  const [voiceError, setVoiceError] = useState<string | null>(null);

  const activeTabRef = useRef(activeTabId);
  activeTabRef.current = activeTabId;

  const archivedSet = useMemo(
    () => new Set(prefs.archivedSessionIds),
    [prefs.archivedSessionIds]
  );

  const sessionsById = useMemo(() => {
    const map = new Map<string, SessionSummary>();
    for (const s of sessions) {
      map.set(s.id, s);
    }
    return map;
  }, [sessions]);

  const activeSession = activeTabId.startsWith('new')
    ? null
    : sessionsById.get(activeTabId) ?? null;

  const secondarySession = useMemo(() => {
    if (!splitMode) return null;
    if (secondarySessionId && sessionsById.has(secondarySessionId)) {
      return sessionsById.get(secondarySessionId) ?? null;
    }
    const other = sessions.find((s) => s.id !== activeSession?.id && !archivedSet.has(s.id));
    return other ?? null;
  }, [splitMode, secondarySessionId, sessionsById, sessions, activeSession?.id, archivedSet]);

  const inspectTargetSession = activeSession ?? secondarySession;

  // Ensure selectedModelId stays valid whenever selectedAgentId or agents change
  useEffect(() => {
    const ag = agents.find((a) => a.id === selectedAgentId) ?? agents.find((a) => a.available) ?? agents[0];
    if (!ag) return;
    if (ag.id !== selectedAgentId && !agents.some((a) => a.id === selectedAgentId && a.available)) {
      setSelectedAgentId(ag.id);
    }
    if (ag.models.length > 0 && !ag.models.some((m) => m.id === selectedModelId)) {
      setSelectedModelId(ag.models[0].id);
    }
  }, [agents, selectedAgentId, selectedModelId]);

  // Voice Dictation Controller
  const voiceControllerRef = useRef<VoiceDictationController | null>(null);
  if (!voiceControllerRef.current) {
    voiceControllerRef.current = new VoiceDictationController(
      clientRef.current,
      () => daemonOnlineRef.current,
      {
        onStateChange: (active, deviceLabel) => {
          setVoiceActive(active);
          if (deviceLabel) setVoiceDeviceLabel(deviceLabel);
        },
        onBarsChange: (bars) => setVoiceBars(bars),
        onPartialTranscript: (partial) => setVoicePartial(partial),
        onFinalTranscript: (chunk) => {
          const curTab = activeTabRef.current;
          if (curTab.startsWith('new')) {
            setLaunchDraft((prev) => appendDictatedText(prev, chunk));
          } else {
            setDraftsBySession((prev) => ({
              ...prev,
              [curTab]: appendDictatedText(prev[curTab] || '', chunk),
            }));
          }
        },
        onError: (msg) => setVoiceError(msg),
      }
    );
  }

  useEffect(() => {
    voiceControllerRef.current?.setLocale(prefs.voiceLocale);
  }, [prefs.voiceLocale]);

  const handleToggleVoice = useCallback(() => {
    setVoiceError(null);
    void voiceControllerRef.current?.toggle();
  }, []);

  const handleToggleVoiceLocale = useCallback(() => {
    const next = prefs.voiceLocale === 'zh-CN' ? 'en-US' : 'zh-CN';
    updatePrefs({ voiceLocale: next });
    voiceControllerRef.current?.setLocale(next);
  }, [prefs.voiceLocale, updatePrefs]);

  // Refresh diff helper
  const refreshSessionDiffOnly = useCallback(async (sessionId: string) => {
    if (!daemonOnlineRef.current) return;
    setLoadingDiff(true);
    try {
      const diff = await clientRef.current.getSessionDiff(sessionId);
      setDiffsBySession((prev) => ({ ...prev, [sessionId]: diff }));
      const conflictList = await clientRef.current.getConflicts().catch(() => null);
      if (conflictList) setConflicts(conflictList);
    } catch {
      // Ignore non-git directories cleanly
    } finally {
      setLoadingDiff(false);
    }
  }, []);

  const fetchSessionDetailsAndDiff = useCallback(
    async (sessionId: string) => {
      if (!daemonOnlineRef.current) return;
      try {
        const detail = await clientRef.current.getSession(sessionId);
        setSessions((prev) => mergeSessionsById(prev, [detail.session], 'http'));
        setTranscriptsBySession((prev) => ({
          ...prev,
          [sessionId]: detail.messages,
        }));
        setApprovalsBySession((prev) => ({
          ...prev,
          [sessionId]: detail.pendingApprovals,
        }));
        void refreshSessionDiffOnly(sessionId);
      } catch {
        // Ignore transient fetch errors
      }
    },
    [refreshSessionDiffOnly]
  );

  // Daemon Event Stream Handler
  const handleDaemonEnvelope = useCallback(
    (envelope: DaemonEnvelope) => {
      if (envelope.seq > lastSeqRef.current) {
        lastSeqRef.current = envelope.seq;
      }
      const ev = envelope.event;
      if (ev.type === 'session.upsert') {
        setSessions((prev) => mergeSessionsById(prev, [ev.session], 'ws'));
        if (
          (ev.session.status === 'idle' || ev.session.status === 'waiting_approval') &&
          (ev.session.id === activeTabRef.current || ev.session.id === secondarySessionId)
        ) {
          void refreshSessionDiffOnly(ev.session.id);
        }
      } else if (ev.type === 'session.deleted') {
        setSessions((prev) => prev.filter((s) => s.id !== ev.sessionId));
        setOpenTabs((prev) => {
          const next = prev.filter((id) => id !== ev.sessionId);
          return next.length > 0 ? next : ['new'];
        });
        if (activeTabRef.current === ev.sessionId) {
          setActiveTabId('new');
        }
      } else if (ev.type === 'transcript.upsert') {
        setTranscriptsBySession((prev) => {
          const list = prev[ev.sessionId] ?? [];
          const idx = list.findIndex((item) => item.id === ev.item.id);
          const next =
            idx >= 0
              ? [...list.slice(0, idx), ev.item, ...list.slice(idx + 1)]
              : [...list, ev.item];
          return { ...prev, [ev.sessionId]: next };
        });
        if (
          ev.item.kind === 'tool_call' &&
          ev.item.toolStatus === 'completed' &&
          (ev.sessionId === activeTabRef.current || ev.sessionId === secondarySessionId)
        ) {
          void refreshSessionDiffOnly(ev.sessionId);
        }
      } else if (ev.type === 'transcript.delta') {
        setTranscriptsBySession((prev) => {
          const list = prev[ev.sessionId] ?? [];
          const idx = list.findIndex((item) => item.id === ev.itemId);
          if (idx >= 0) {
            const existing = list[idx];
            const updated: TranscriptItem = {
              ...existing,
              text: existing.text + ev.delta,
              streaming: true,
            };
            return {
              ...prev,
              [ev.sessionId]: [...list.slice(0, idx), updated, ...list.slice(idx + 1)],
            };
          }
          const created: TranscriptItem = {
            id: ev.itemId,
            sessionId: ev.sessionId,
            turnId: ev.turnId ?? null,
            role: ev.role,
            kind: ev.kind,
            text: ev.delta,
            streaming: true,
            createdAt: envelope.timestamp || Date.now(),
          };
          return { ...prev, [ev.sessionId]: [...list, created] };
        });
      } else if (ev.type === 'approval.requested') {
        setApprovalsBySession((prev) => {
          const list = prev[ev.sessionId] ?? [];
          if (list.some((a) => a.id === ev.approval.id)) return prev;
          return { ...prev, [ev.sessionId]: [...list, ev.approval] };
        });
      } else if (ev.type === 'approval.resolved') {
        setApprovalsBySession((prev) => ({
          ...prev,
          [ev.sessionId]: (prev[ev.sessionId] ?? []).filter((a) => a.id !== ev.approvalId),
        }));
      } else if (ev.type === 'conflicts.updated') {
        setConflicts(ev.conflicts);
      } else if (ev.type === 'voice.transcript') {
        voiceControllerRef.current?.handleExternalVoiceEvent(ev);
      }
    },
    [refreshSessionDiffOnly, secondarySessionId]
  );

  // Hydrate initial state from live baton-daemon
  const hydrateFromDaemon = useCallback(async () => {
    if (urlInit.scene) {
      setConnectionState('connected');
      return;
    }
    try {
      const tauriInfo = await fetchTauriDaemonInfo();
      if (tauriInfo?.url) {
        clientRef.current.setUrl(tauriInfo.url);
      }
      const health = await clientRef.current.health();
      if (!health.ok) return;
      daemonOnlineRef.current = true;
      setConnectionState('connected');

      const [agentList, wsList, sessionList, conflictList, voiceStatus] = await Promise.all([
        clientRef.current.listAgents().catch(() => null),
        clientRef.current.listWorkspaces().catch(() => null),
        clientRef.current.listSessions().catch(() => null),
        clientRef.current.getConflicts().catch(() => null),
        clientRef.current.voiceStatus().catch(() => null),
      ]);

      if (agentList && agentList.length > 0) {
        setAgents(sortAndFilterAgents(agentList, false));
      }
      if (wsList && wsList.length > 0) {
        setWorkspaces(wsList);
        const firstReal = wsList.find((w) => !isChatWorkspacePath(w.path));
        if (firstReal) setWorkspacePath(firstReal.path);
      } else {
        setWorkspaces(LIVE_DEFAULT_WORKSPACES);
      }
      if (sessionList) {
        setSessions((prev) => mergeSessionsById(prev, sessionList, 'http'));
      }
      if (conflictList) {
        setConflicts(conflictList);
      }
      if (voiceStatus?.device) {
        setVoiceDeviceLabel(voiceStatus.device);
      }
    } catch {
      daemonOnlineRef.current = false;
      setConnectionState('offline');
    }
  }, [urlInit.scene]);

  useEffect(() => {
    void hydrateFromDaemon();
    if (urlInit.scene) return;

    const cleanupWs = connectDaemonSocket({
      baseUrl: clientRef.current.getUrl(),
      getLastSeq: () => lastSeqRef.current,
      onStatusChange: (state) => {
        setConnectionState(state);
        daemonOnlineRef.current = state === 'connected';
        if (state === 'connected') {
          void hydrateFromDaemon();
        }
      },
      onEvent: handleDaemonEnvelope,
    });

    // Tray "New Session" event from Tauri
    let unlistenTray: (() => void) | null = null;
    if (isTauriRuntime()) {
      void tauriListen('baton://new-session', () => {
        setActiveTabId('new');
        setOpenTabs((prev) => (prev.includes('new') ? prev : [...prev, 'new']));
      }).then((fn) => {
        unlistenTray = fn;
      });
    }

    return () => {
      cleanupWs();
      unlistenTray?.();
    };
  }, [hydrateFromDaemon, handleDaemonEnvelope, urlInit.scene]);

  // Load details & diff when active or secondary session changes
  useEffect(() => {
    if (activeSession) {
      void fetchSessionDetailsAndDiff(activeSession.id);
    }
  }, [activeSession?.id, fetchSessionDetailsAndDiff]);

  useEffect(() => {
    if (splitMode && secondarySession) {
      void fetchSessionDetailsAndDiff(secondarySession.id);
    }
  }, [splitMode, secondarySession?.id, fetchSessionDetailsAndDiff]);

  // Auto-refresh diff when opening drawer
  useEffect(() => {
    if (diffDrawerOpen && inspectTargetSession) {
      void refreshSessionDiffOnly(inspectTargetSession.id);
    }
  }, [diffDrawerOpen, inspectTargetSession?.id, refreshSessionDiffOnly]);

  // ── Obsidian / pipi Tab Operations ──────────────────────────────────────
  const openSessionInTabs = useCallback(
    (sessionId: string, opts?: { newTab?: boolean }) => {
      setSettingsOpen(false);
      // Clear unread badge locally
      setSessions((prev) =>
        prev.map((s) => (s.id === sessionId ? { ...s, unread: false } : s))
      );

      setOpenTabs((prev) => {
        if (prev.includes(sessionId)) {
          return prev;
        }
        if (opts?.newTab) {
          return [...prev, sessionId];
        }
        // Obsidian / pipi rule: plain click replaces current tab in-place
        const idx = prev.indexOf(activeTabRef.current);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = sessionId;
          return next;
        }
        return [...prev, sessionId];
      });
      setActiveTabId(sessionId);
    },
    []
  );

  const openNewSession = useCallback(
    (opts?: { workspacePath?: string; newTab?: boolean; chat?: boolean }) => {
      setSettingsOpen(false);
      setLaunchError(null);
      if (opts?.chat) {
        setWorkspacePath('~/.baton/chat');
        setUseWorktree(false);
      } else if (opts?.workspacePath) {
        setWorkspacePath(opts.workspacePath);
      } else if (isChatWorkspacePath(workspacePath)) {
        const lastProject = workspaces.find((w) => !isChatWorkspacePath(w.path));
        if (lastProject) setWorkspacePath(lastProject.path);
      }

      if (opts?.newTab) {
        const draftTabId = openTabs.includes('new')
          ? `new-${Date.now().toString(36)}`
          : 'new';
        setOpenTabs((prev) => [...prev, draftTabId]);
        setActiveTabId(draftTabId);
        return;
      }

      setOpenTabs((prev) => {
        if (prev.includes('new')) return prev;
        const idx = prev.indexOf(activeTabRef.current);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = 'new';
          return next;
        }
        return ['new', ...prev];
      });
      setActiveTabId('new');
    },
    [openTabs, workspacePath, workspaces]
  );

  const closeTab = useCallback(
    (tabId: string) => {
      setOpenTabs((prev) => {
        if (prev.length <= 1) return ['new'];
        const idx = prev.indexOf(tabId);
        const next = prev.filter((id) => id !== tabId);
        if (activeTabRef.current === tabId) {
          const fallback = next[Math.min(idx, next.length - 1)] ?? next[0] ?? 'new';
          setActiveTabId(fallback);
        }
        return next;
      });
    },
    []
  );

  const cycleTab = useCallback(
    (delta: number) => {
      if (openTabs.length <= 1) return;
      const idx = openTabs.indexOf(activeTabId);
      const next = (idx + delta + openTabs.length) % openTabs.length;
      setActiveTabId(openTabs[next]);
    },
    [openTabs, activeTabId]
  );

  // ── Core Actions ────────────────────────────────────────────────────────
  const handleProbeAgents = useCallback(async () => {
    if (!daemonOnlineRef.current) return;
    setProbingAgents(true);
    try {
      const fresh = await clientRef.current.probeAgents();
      setAgents(sortAndFilterAgents(fresh, false));
    } catch {
      // Ignore
    } finally {
      setProbingAgents(false);
    }
  }, []);

  const handleRegisterWorkspace = useCallback(async (path: string) => {
    const clean = path.trim();
    if (!clean) return;
    if (daemonOnlineRef.current) {
      try {
        const ws = await clientRef.current.addWorkspace(clean);
        setWorkspaces((prev) => [ws, ...prev.filter((w) => w.path !== ws.path)]);
        setWorkspacePath(ws.path);
        return;
      } catch {
        // Fall through
      }
    }
    const name = clean.split('/').filter(Boolean).pop() || 'workspace';
    setWorkspaces((prev) => [
      {
        id: `ws-${Date.now()}`,
        name,
        path: clean,
        isGitRepo: !isChatWorkspacePath(clean),
        dirtyFiles: 0,
        lastOpenedAt: Date.now(),
      },
      ...prev.filter((w) => w.path !== clean),
    ]);
    setWorkspacePath(clean);
  }, []);

  const handleAddWorkspaceFromSidebar = useCallback(async () => {
    if (isTauriRuntime()) {
      const picked = await pickNativeFolder();
      if (picked) {
        await handleRegisterWorkspace(picked);
      }
      return;
    }
    const typed = window.prompt(
      tr('Enter local project folder path:', '输入本地项目文件夹路径：', lang),
      '/Users/bot/code/'
    );
    if (typed?.trim()) {
      await handleRegisterWorkspace(typed.trim());
    }
  }, [handleRegisterWorkspace, lang]);

  const handleLaunchSession = useCallback(async () => {
    const text = launchDraft.trim();
    if (!text || isLaunching) return;
    setIsLaunching(true);
    setLaunchError(null);
    const isChat = isChatWorkspacePath(workspacePath);
    try {
      if (daemonOnlineRef.current) {
        const detail = await clientRef.current.createSession({
          agentId: selectedAgentId,
          modelId: selectedModelId || undefined,
          effort: selectedEffort || undefined,
          runtimeMode,
          workspacePath,
          useWorktree: isChat ? false : useWorktree,
          initialPrompt: text,
        });
        setSessions((prev) => mergeSessionsById(prev, [detail.session], 'http'));
        if (detail.messages.length > 0) {
          setTranscriptsBySession((prev) => ({
            ...prev,
            [detail.session.id]: detail.messages,
          }));
        }
        setLaunchDraft('');
        openSessionInTabs(detail.session.id, { newTab: false });
      } else {
        setLaunchError(
          tr(
            'Local daemon is offline. Start baton-daemon or click Reconnect.',
            '本地守护进程未连接，请先启动 baton-daemon 或点击重连。',
            lang
          )
        );
      }
    } catch (err) {
      setLaunchError(err instanceof Error ? err.message : String(err));
    } finally {
      setIsLaunching(false);
    }
  }, [
    launchDraft,
    isLaunching,
    workspacePath,
    selectedAgentId,
    selectedModelId,
    selectedEffort,
    runtimeMode,
    useWorktree,
    openSessionInTabs,
    lang,
  ]);

  const handleSendMessage = useCallback(
    async (sessionId: string, text: string, steer: boolean) => {
      const clean = text.trim();
      if (!clean) return;
      setDraftsBySession((prev) => ({ ...prev, [sessionId]: '' }));
      if (!daemonOnlineRef.current) return;
      try {
        await clientRef.current.sendMessage(sessionId, clean, steer);
      } catch {
        setDraftsBySession((prev) => ({ ...prev, [sessionId]: clean }));
      }
    },
    []
  );

  const handleStopSession = useCallback(async (sessionId: string, force: boolean) => {
    if (!daemonOnlineRef.current) return;
    await clientRef.current.stopSession(sessionId, force).catch(() => {});
  }, []);

  const handleResolveApproval = useCallback(
    async (sessionId: string, approvalId: string, decision: ApprovalDecision) => {
      setApprovalsBySession((prev) => ({
        ...prev,
        [sessionId]: (prev[sessionId] ?? []).filter((a) => a.id !== approvalId),
      }));
      if (!daemonOnlineRef.current) return;
      await clientRef.current.resolveApproval(sessionId, approvalId, decision).catch(() => {});
    },
    []
  );

  const handleDispatchCompare = useCallback(
    async (req: {
      prompt: string;
      workspacePath: string;
      targets: CompareTarget[];
      useWorktree: boolean;
    }) => {
      if (!daemonOnlineRef.current) return;
      const spawned = await clientRef.current.compareSessions(req);
      if (spawned.length > 0) {
        setSessions((prev) => mergeSessionsById(prev, spawned, 'http'));
        openSessionInTabs(spawned[0].id, { newTab: false });
        if (spawned[1]) {
          setSecondarySessionId(spawned[1].id);
          setSplitMode(true);
        }
      }
    },
    [openSessionInTabs]
  );

  const handleConfirmFork = useCallback(
    async (targetAgentId: string, targetModelId: string | undefined, title: string) => {
      if (!forkModalTarget || !daemonOnlineRef.current) return;
      const forked = await clientRef.current.forkSession(forkModalTarget.sessionId, {
        upToItemId: forkModalTarget.upToItemId,
        targetAgentId,
        targetModelId,
        title,
      });
      setSessions((prev) => mergeSessionsById(prev, [forked], 'http'));
      openSessionInTabs(forked.id, { newTab: true });
    },
    [forkModalTarget, openSessionInTabs]
  );

  const handleRenameSession = useCallback(async (sessionId: string, newTitle: string) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === sessionId ? { ...s, title: newTitle } : s))
    );
    if (!daemonOnlineRef.current) return;
    await clientRef.current.renameSession(sessionId, newTitle).catch(() => {});
  }, []);

  const handleDeleteSession = useCallback(async (sessionId: string) => {
    setSessions((prev) => prev.filter((s) => s.id !== sessionId));
    closeTab(sessionId);
    if (!daemonOnlineRef.current) return;
    await clientRef.current.deleteSession(sessionId, true).catch(() => {});
  }, [closeTab]);

  const handleToggleArchiveSession = useCallback(
    (sessionId: string) => {
      const next = archivedSet.has(sessionId)
        ? prefs.archivedSessionIds.filter((id) => id !== sessionId)
        : [...prefs.archivedSessionIds, sessionId];
      updatePrefs({ archivedSessionIds: next });
    },
    [archivedSet, prefs.archivedSessionIds, updatePrefs]
  );

  const handleRunVerify = useCallback(async () => {
    if (!inspectTargetSession) return;
    setVerifying(true);
    try {
      if (daemonOnlineRef.current) {
        const res = await clientRef.current.verifySession(inspectTargetSession.id);
        setVerificationBySession((prev) => ({
          ...prev,
          [inspectTargetSession.id]: res,
        }));
      } else {
        setVerificationBySession((prev) => ({
          ...prev,
          [inspectTargetSession.id]: buildLocalVerificationResult(inspectTargetSession.id),
        }));
      }
    } finally {
      setVerifying(false);
    }
  }, [inspectTargetSession]);

  const handleSubmitReview = useCallback(async () => {
    if (!inspectTargetSession) return;
    const comments = reviewCommentsBySession[inspectTargetSession.id] ?? [];
    if (comments.length === 0) return;
    setSubmittingReview(true);
    try {
      if (daemonOnlineRef.current) {
        await clientRef.current.submitReview(inspectTargetSession.id, comments);
      }
      setReviewCommentsBySession((prev) => ({
        ...prev,
        [inspectTargetSession.id]: [],
      }));
    } finally {
      setSubmittingReview(false);
    }
  }, [inspectTargetSession, reviewCommentsBySession]);

  const handleMergeWorktree = useCallback(async () => {
    if (!inspectTargetSession || !daemonOnlineRef.current) return;
    setMerging(true);
    setMergeStatus(null);
    try {
      const res = await clientRef.current.mergeSession(inspectTargetSession.id);
      setMergeStatus(
        res.message ||
          (res.ok ? tr('Merged cleanly', '合并成功', lang) : tr('Merge failed', '合并失败', lang))
      );
      void refreshSessionDiffOnly(inspectTargetSession.id);
    } catch (err) {
      setMergeStatus(err instanceof Error ? err.message : String(err));
    } finally {
      setMerging(false);
    }
  }, [inspectTargetSession, lang, refreshSessionDiffOnly]);

  const handleSlashCommand = useCallback(
    (cmdId: string) => {
      if (cmdId === 'new' || cmdId === 'clear') {
        openNewSession({ newTab: false });
      } else if (cmdId === 'compare') {
        setCompareModalOpen(true);
      } else if (cmdId === 'fork' && activeSession) {
        setForkModalTarget({ sessionId: activeSession.id });
      } else if (cmdId === 'diff') {
        setDiffDrawerOpen((v) => !v);
      } else if (cmdId === 'verify') {
        setDiffDrawerOpen(true);
        void handleRunVerify();
      } else if (cmdId === 'worktree') {
        setUseWorktree((v) => !v);
      } else if (cmdId === 'settings') {
        setSettingsSection('general');
        setSettingsOpen(true);
      }
    },
    [activeSession, handleRunVerify, openNewSession]
  );

  // ── Exact pipi Keyboard Shortcuts ───────────────────────────────────────
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      const key = e.key.toLowerCase();

      if (key === 'b' && !e.shiftKey) {
        e.preventDefault();
        updatePrefs({ sidebarOpen: !prefs.sidebarOpen });
      } else if (key === 'k' && !e.shiftKey) {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      } else if (key === ',' && !e.shiftKey) {
        e.preventDefault();
        setSettingsSection('general');
        setSettingsOpen((v) => !v);
      } else if (key === 'n' && !e.shiftKey) {
        e.preventDefault();
        openNewSession({ newTab: false });
      } else if (key === 't' && !e.shiftKey) {
        e.preventDefault();
        openNewSession({ newTab: true });
      } else if (key === 'w' && !e.shiftKey) {
        if (openTabs.length > 1) {
          e.preventDefault();
          closeTab(activeTabId);
        }
      } else if (e.shiftKey && key === ']') {
        e.preventDefault();
        cycleTab(1);
      } else if (e.shiftKey && key === '[') {
        e.preventDefault();
        cycleTab(-1);
      } else if (e.shiftKey && key === 'o') {
        e.preventDefault();
        setCompareModalOpen((v) => !v);
      } else if (key === 'o' && !e.shiftKey) {
        e.preventDefault();
        void handleAddWorkspaceFromSidebar();
      } else if (key === '\\') {
        e.preventDefault();
        setSplitMode((v) => !v);
      } else if (key === 'd' && !e.shiftKey) {
        e.preventDefault();
        setDiffDrawerOpen((v) => !v);
      } else if (e.shiftKey && key === 'm') {
        e.preventDefault();
        handleToggleVoice();
      } else if (key === 'u' && !e.shiftKey) {
        e.preventDefault();
        const ids = WALLPAPER_PRESETS.map((w) => w.id);
        const curIdx = ids.indexOf(prefs.wallpaperPreset);
        const nextPreset = ids[(curIdx + 1) % ids.length];
        updatePrefs({ wallpaperPreset: nextPreset });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    prefs.sidebarOpen,
    prefs.wallpaperPreset,
    openTabs.length,
    activeTabId,
    updatePrefs,
    openNewSession,
    closeTab,
    cycleTab,
    handleAddWorkspaceFromSidebar,
    handleToggleVoice,
  ]);

  // Command Palette Entries
  const paletteCommands: PaletteCommand[] = useMemo(
    () => [
      {
        id: 'new-session',
        label: tr('New Session', '新建会话', lang),
        group: tr('Session', '会话', lang),
        shortcut: '⌘N',
        onExecute: () => openNewSession({ newTab: false }),
      },
      {
        id: 'compare',
        label: tr('Compare Multiple Agents (AGY + Pi)', '多智能体并行对比 (AGY + Pi)', lang),
        group: tr('Orchestration', '编排', lang),
        shortcut: '⌘⇧O',
        onExecute: () => setCompareModalOpen(true),
      },
      {
        id: 'voice',
        label: tr('Toggle Voice Microphone Dictation', '开始 / 停止麦克风语音输入', lang),
        group: tr('Input', '输入', lang),
        shortcut: '⌘⇧M',
        onExecute: handleToggleVoice,
      },
      {
        id: 'diff',
        label: tr('Toggle Worktree Diff & Review Drawer', '打开 / 收起变更评审抽屉', lang),
        group: tr('Review', '评审', lang),
        shortcut: '⌘D',
        onExecute: () => setDiffDrawerOpen((v) => !v),
      },
      {
        id: 'split',
        label: tr('Toggle Split View', '切换分屏对比', lang),
        group: tr('Layout', '视图', lang),
        shortcut: '⌘\\',
        onExecute: () => setSplitMode((v) => !v),
      },
      {
        id: 'theme',
        label:
          effectiveTheme === 'dark'
            ? tr('Switch to Light Theme', '切换至浅色主题', lang)
            : tr('Switch to Dark Theme', '切换至深色主题', lang),
        group: tr('Appearance', '外观', lang),
        onExecute: () =>
          updatePrefs({ appearance: effectiveTheme === 'dark' ? 'light' : 'dark' }),
      },
      {
        id: 'probe',
        label: tr('Re-probe Installed Agents', '重新探测本机智能体', lang),
        group: tr('Agents', '智能体', lang),
        onExecute: () => void handleProbeAgents(),
      },
      {
        id: 'settings',
        label: tr('Open Settings', '打开设置', lang),
        group: tr('App', '应用', lang),
        shortcut: '⌘,',
        onExecute: () => {
          setSettingsSection('general');
          setSettingsOpen(true);
        },
      },
    ],
    [lang, effectiveTheme, openNewSession, handleToggleVoice, updatePrefs, handleProbeAgents]
  );

  const activeDiff = inspectTargetSession ? diffsBySession[inspectTargetSession.id] ?? null : null;

  return (
    <div className="relative flex h-screen w-screen overflow-hidden bg-[var(--background)] text-[var(--foreground)]">
      {/* Full-window wallpaper underlay (single surface under both sidebar and pane) */}
      <WallpaperUnderlay
        preset={prefs.wallpaperPreset}
        customDataUrl={prefs.wallpaperCustomDataUrl}
      />

      {/* Full-height Left Sidebar hosting macOS traffic lights at top */}
      <LeftSidebar
        open={prefs.sidebarOpen}
        width={prefs.sidebarWidth}
        onWidthChange={(sidebarWidth) => updatePrefs({ sidebarWidth })}
        onResetWidth={() => updatePrefs({ sidebarWidth: SIDEBAR_DEFAULT_WIDTH })}
        onCollapse={() => updatePrefs({ sidebarOpen: false })}
        hasWallpaper={wallpaperOn}
        lang={lang}
        mascotCoat={prefs.mascotCoat}
        agents={agents}
        workspaces={workspaces}
        sessions={sessions}
        archivedIds={archivedSet}
        activeSessionId={activeSession?.id ?? null}
        activeWorkspacePath={workspacePath}
        collapsedGroups={prefs.collapsedGroups}
        collapsedWorkspaces={prefs.collapsedWorkspaces}
        onToggleGroup={(groupId) =>
          updatePrefs({
            collapsedGroups: {
              ...prefs.collapsedGroups,
              [groupId]: !prefs.collapsedGroups[groupId],
            },
          })
        }
        onToggleWorkspace={(path) =>
          updatePrefs({
            collapsedWorkspaces: {
              ...prefs.collapsedWorkspaces,
              [path]: !prefs.collapsedWorkspaces[path],
            },
          })
        }
        onNewSession={openNewSession}
        onAddWorkspace={() => void handleAddWorkspaceFromSidebar()}
        onSelectSession={openSessionInTabs}
        onOpenInSplit={(sessionId) => {
          setSecondarySessionId(sessionId);
          setSplitMode(true);
        }}
        onRenameSession={(id, title) => void handleRenameSession(id, title)}
        onForkSession={(sessionId) => setForkModalTarget({ sessionId })}
        onToggleArchiveSession={handleToggleArchiveSession}
        onDeleteSession={(id) => void handleDeleteSession(id)}
        onOpenSettings={() => {
          setSettingsSection('general');
          setSettingsOpen((v) => !v);
        }}
        settingsOpen={settingsOpen}
      />

      {/* Right Main Pane */}
      <main className="relative z-10 flex min-w-0 flex-1 flex-col overflow-hidden">
        <PaneVeil active={wallpaperOn} reading={Boolean(activeSession)} />

        {/* Right-Pane 44px Tab Strip */}
        <TitlebarChrome
          lang={lang}
          hasWallpaper={wallpaperOn}
          sidebarOpen={prefs.sidebarOpen}
          onToggleSidebar={() => updatePrefs({ sidebarOpen: !prefs.sidebarOpen })}
          openTabs={openTabs}
          activeTabId={activeTabId}
          sessionsById={sessionsById}
          onSelectTab={(tabId) => {
            setSettingsOpen(false);
            setActiveTabId(tabId);
          }}
          onCloseTab={closeTab}
          onNewSession={(newTab) => openNewSession({ newTab })}
          splitMode={splitMode}
          onToggleSplitMode={() => setSplitMode((v) => !v)}
          diffDrawerOpen={diffDrawerOpen}
          onToggleDiffDrawer={() => setDiffDrawerOpen((v) => !v)}
          activeDiffStats={activeDiff?.stats ?? null}
          conflicts={conflicts}
          onOpenConflictCompare={(conflict) => {
            if (conflict.sessions[0]) openSessionInTabs(conflict.sessions[0].sessionId);
            if (conflict.sessions[1]) {
              setSecondarySessionId(conflict.sessions[1].sessionId);
              setSplitMode(true);
            }
          }}
          connectionState={connectionState}
          onReconnectDaemon={() => void hydrateFromDaemon()}
        />

        {/* Workspace Content Area: Primary Pane + Optional Split Pane + Optional Diff Drawer */}
        <div className="relative z-10 flex min-h-0 flex-1 overflow-hidden">
          <div className="flex min-w-0 flex-1 overflow-hidden">
            {activeSession ? (
              <SessionPane
                lang={lang}
                mascotCoat={prefs.mascotCoat}
                session={activeSession}
                agents={agents}
                messages={transcriptsBySession[activeSession.id] ?? []}
                pendingApprovals={approvalsBySession[activeSession.id] ?? []}
                sessionsById={sessionsById}
                draft={draftsBySession[activeSession.id] ?? ''}
                onDraftChange={(val) =>
                  setDraftsBySession((prev) => ({ ...prev, [activeSession.id]: val }))
                }
                onSendMessage={(id, text, steer) => void handleSendMessage(id, text, steer)}
                onStopSession={(id, force) => void handleStopSession(id, force)}
                onResolveApproval={(sid, aid, dec) => void handleResolveApproval(sid, aid, dec)}
                onOpenForkModal={(sid, upToItemId) => setForkModalTarget({ sessionId: sid, upToItemId })}
                onJumpToSession={(sid) => openSessionInTabs(sid, { newTab: false })}
                onOpenDiffForSession={(sid) => {
                  if (sid !== activeSession.id) openSessionInTabs(sid);
                  setDiffDrawerOpen(true);
                }}
                onSlashCommand={handleSlashCommand}
                onOpenAgentSettings={() => {
                  setSettingsSection('agents');
                  setSettingsOpen(true);
                }}
                sendBehavior={prefs.sendBehavior}
                onChangeSendBehavior={(sendBehavior) => updatePrefs({ sendBehavior })}
                voiceActive={voiceActive}
                voiceDeviceLabel={voiceDeviceLabel}
                voiceBars={voiceBars}
                voicePartial={voicePartial}
                voiceLocale={prefs.voiceLocale}
                voiceError={voiceError}
                onToggleVoice={handleToggleVoice}
                onToggleVoiceLocale={handleToggleVoiceLocale}
                onDismissVoiceError={() => setVoiceError(null)}
              />
            ) : (
              <EmptyLaunchpad
                lang={lang}
                hasWallpaper={wallpaperOn}
                mascotCoat={prefs.mascotCoat}
                agents={agents}
                workspaces={workspaces}
                selectedAgentId={selectedAgentId}
                onSelectAgent={(id) => {
                  setSelectedAgentId(id);
                  const ag = agents.find((a) => a.id === id);
                  if (ag?.models[0]) setSelectedModelId(ag.models[0].id);
                }}
                selectedModelId={selectedModelId}
                onSelectModel={setSelectedModelId}
                selectedEffort={selectedEffort}
                onSelectEffort={setSelectedEffort}
                runtimeMode={runtimeMode}
                onChangeRuntimeMode={setRuntimeMode}
                workspacePath={workspacePath}
                onChangeWorkspacePath={setWorkspacePath}
                onRegisterWorkspace={(p) => void handleRegisterWorkspace(p)}
                useWorktree={useWorktree}
                onToggleWorktree={() => setUseWorktree((v) => !v)}
                draft={launchDraft}
                onDraftChange={setLaunchDraft}
                onLaunchSession={() => void handleLaunchSession()}
                isLaunching={isLaunching}
                launchError={launchError}
                onOpenCompareModal={() => setCompareModalOpen(true)}
                onOpenAgentSettings={() => {
                  setSettingsSection('agents');
                  setSettingsOpen(true);
                }}
                onSlashCommand={handleSlashCommand}
                sendBehavior={prefs.sendBehavior}
                onChangeSendBehavior={(sendBehavior) => updatePrefs({ sendBehavior })}
                voiceActive={voiceActive}
                voiceDeviceLabel={voiceDeviceLabel}
                voiceBars={voiceBars}
                voicePartial={voicePartial}
                voiceLocale={prefs.voiceLocale}
                voiceError={voiceError}
                onToggleVoice={handleToggleVoice}
                onToggleVoiceLocale={handleToggleVoiceLocale}
                onDismissVoiceError={() => setVoiceError(null)}
              />
            )}

            {/* Split Compare Secondary Pane */}
            {splitMode && secondarySession && (
              <div className="flex min-w-0 flex-1 border-l border-[var(--border)]">
                <SessionPane
                  lang={lang}
                  mascotCoat={prefs.mascotCoat}
                  session={secondarySession}
                  agents={agents}
                  messages={transcriptsBySession[secondarySession.id] ?? []}
                  pendingApprovals={approvalsBySession[secondarySession.id] ?? []}
                  sessionsById={sessionsById}
                  isSecondary
                  onCloseSplit={() => setSplitMode(false)}
                  draft={draftsBySession[secondarySession.id] ?? ''}
                  onDraftChange={(val) =>
                    setDraftsBySession((prev) => ({
                      ...prev,
                      [secondarySession.id]: val,
                    }))
                  }
                  onSendMessage={(id, text, steer) => void handleSendMessage(id, text, steer)}
                  onStopSession={(id, force) => void handleStopSession(id, force)}
                  onResolveApproval={(sid, aid, dec) => void handleResolveApproval(sid, aid, dec)}
                  onOpenForkModal={(sid, upToItemId) => setForkModalTarget({ sessionId: sid, upToItemId })}
                  onJumpToSession={(sid) => openSessionInTabs(sid, { newTab: false })}
                  onOpenDiffForSession={(sid) => {
                    openSessionInTabs(sid);
                    setDiffDrawerOpen(true);
                  }}
                  onSlashCommand={handleSlashCommand}
                  onOpenAgentSettings={() => {
                    setSettingsSection('agents');
                    setSettingsOpen(true);
                  }}
                  sendBehavior={prefs.sendBehavior}
                  onChangeSendBehavior={(sendBehavior) => updatePrefs({ sendBehavior })}
                  voiceActive={voiceActive}
                  voiceDeviceLabel={voiceDeviceLabel}
                  voiceBars={voiceBars}
                  voicePartial={voicePartial}
                  voiceLocale={prefs.voiceLocale}
                  voiceError={voiceError}
                  onToggleVoice={handleToggleVoice}
                  onToggleVoiceLocale={handleToggleVoiceLocale}
                  onDismissVoiceError={() => setVoiceError(null)}
                />
              </div>
            )}
          </div>

          {/* Right Collapsible Diff & Review Drawer */}
          {diffDrawerOpen && inspectTargetSession && (
            <DiffReviewDrawer
              session={inspectTargetSession}
              diff={activeDiff}
              loadingDiff={loadingDiff}
              onRefreshDiff={() => void refreshSessionDiffOnly(inspectTargetSession.id)}
              comments={reviewCommentsBySession[inspectTargetSession.id] ?? []}
              onAddComment={(c) =>
                setReviewCommentsBySession((prev) => ({
                  ...prev,
                  [inspectTargetSession.id]: [
                    ...(prev[inspectTargetSession.id] ?? []),
                    c,
                  ],
                }))
              }
              onRemoveComment={(id) =>
                setReviewCommentsBySession((prev) => ({
                  ...prev,
                  [inspectTargetSession.id]: (
                    prev[inspectTargetSession.id] ?? []
                  ).filter((c) => c.id !== id),
                }))
              }
              submittingReview={submittingReview}
              onSubmitReview={() => void handleSubmitReview()}
              verifying={verifying}
              verification={verificationBySession[inspectTargetSession.id] ?? null}
              onRunVerify={() => void handleRunVerify()}
              merging={merging}
              mergeStatus={mergeStatus}
              onMergeWorktree={() => void handleMergeWorktree()}
              onClose={() => setDiffDrawerOpen(false)}
            />
          )}
        </div>
      </main>

      {/* Centered FloatingLayer Settings Sheet */}
      <SettingsModal
        open={settingsOpen}
        initialSection={settingsSection}
        onClose={() => setSettingsOpen(false)}
        prefs={prefs}
        onUpdatePrefs={updatePrefs}
        agents={agents}
        probingAgents={probingAgents}
        onProbeAgents={() => void handleProbeAgents()}
        sessions={sessions}
        daemonUrl={clientRef.current.getUrl()}
        daemonConnected={connectionState === 'connected'}
        voiceDeviceLabel={voiceDeviceLabel}
        onTestVoice={handleToggleVoice}
      />

      {/* Command Palette (⌘K) */}
      <CommandPaletteModal
        open={paletteOpen}
        lang={lang}
        commands={paletteCommands}
        sessions={sessions}
        onSelectSession={(sid) => openSessionInTabs(sid)}
        onClose={() => setPaletteOpen(false)}
      />

      {/* Multi-Agent Compare Modal (⌘⇧O) */}
      <MultiAgentCompareModal
        open={compareModalOpen}
        lang={lang}
        agents={agents}
        workspaces={workspaces}
        defaultWorkspace={workspacePath}
        onDispatch={handleDispatchCompare}
        onClose={() => setCompareModalOpen(false)}
      />

      {/* Fork & Handoff Modal */}
      <ForkSessionModal
        open={Boolean(forkModalTarget)}
        lang={lang}
        sourceSession={
          forkModalTarget ? sessionsById.get(forkModalTarget.sessionId) ?? null : null
        }
        agents={agents}
        onConfirm={(agentId, modelId, title) => void handleConfirmFork(agentId, modelId, title)}
        onClose={() => setForkModalTarget(null)}
      />
    </div>
  );
}

export default App;
