import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUp,
  Check,
  ChevronDown,
  GitBranch,
  Mic,
  MicOff,
  Search,
  Settings,
  Square,
} from 'lucide-react';
import { tr, type AppLanguage } from '../lib/i18n';
import type { SendBehavior } from '../lib/prefs';
import type { AgentCatalogEntry, RuntimeMode } from '../types/protocol';
import { AgentLogo, engineDisplayName, runtimeModeInfo } from './EngineIdentity';

export interface SlashCommandDef {
  id: string;
  command: string;
  titleEn: string;
  titleZh: string;
  descEn: string;
  descZh: string;
}

const SLASH_COMMANDS: SlashCommandDef[] = [
  {
    id: 'new',
    command: '/new',
    titleEn: 'New session',
    titleZh: '新建会话',
    descEn: 'Start a fresh session in the current tab',
    descZh: '在当前标签页开启一个全新会话',
  },
  {
    id: 'compare',
    command: '/compare',
    titleEn: 'Compare agents',
    titleZh: '多智能体对比',
    descEn: 'Dispatch one prompt to AGY + Pi in isolated worktrees',
    descZh: '将同一需求并发派发给 AGY 与 Pi 并行对比',
  },
  {
    id: 'fork',
    command: '/fork',
    titleEn: 'Fork / Handoff',
    titleZh: '分叉与引擎交接',
    descEn: 'Branch current conversation to another agent engine',
    descZh: '保留上下文并切换至另一款编码引擎继续',
  },
  {
    id: 'diff',
    command: '/diff',
    titleEn: 'Worktree Diff',
    titleZh: '工作树变更评审',
    descEn: 'Toggle right diff & line-comment review drawer',
    descZh: '展开或收起右侧 Diff 与行级批注面板',
  },
  {
    id: 'verify',
    command: '/verify',
    titleEn: 'Run verification',
    titleZh: '运行验证命令',
    descEn: 'Run build/test checks in the active workspace',
    descZh: '在当前工作区或工作树执行构建与单测检查',
  },
  {
    id: 'worktree',
    command: '/worktree',
    titleEn: 'Toggle Git Worktree',
    titleZh: '切换 Worktree 隔离',
    descEn: 'Enable or disable isolated Git branch per session',
    descZh: '开启或关闭新会话的 Git Worktree 分支隔离',
  },
  {
    id: 'settings',
    command: '/settings',
    titleEn: 'Settings',
    titleZh: '打开设置',
    descEn: 'Appearance, installed agents, voice & shortcuts',
    descZh: '外观、智能体管理、麦克风语音与快捷键',
  },
];

const EFFORT_LEVELS = [
  { id: 'low', en: 'Low', zh: 'Low' },
  { id: 'medium', en: 'Medium', zh: 'Medium' },
  { id: 'high', en: 'High', zh: 'High' },
  { id: 'xhigh', en: 'XHigh', zh: 'XHigh' },
  { id: 'max', en: 'Max', zh: 'Max' },
];

const RUNTIME_MODES: RuntimeMode[] = [
  'approval-required',
  'auto-accept-edits',
  'full-access',
];

type OpenPopover = 'agent' | 'model' | 'effort' | 'permission' | 'sendMode' | null;

interface ComposerProps {
  lang: AppLanguage;
  draft: string;
  onDraftChange: (val: string) => void;
  onSend: (steer: boolean) => void;
  onStop: (force: boolean) => void;
  isRunning: boolean;
  isLaunching?: boolean;
  disabled?: boolean;
  /** Session-bound mode locks direct engine swap and offers Fork instead */
  sessionLocked?: boolean;
  agents: AgentCatalogEntry[];
  selectedAgentId: string;
  onSelectAgent?: (agentId: string) => void;
  selectedModelId: string;
  onSelectModel?: (modelId: string) => void;
  selectedEffort: string;
  onSelectEffort?: (effort: string) => void;
  runtimeMode: RuntimeMode;
  onChangeRuntimeMode?: (mode: RuntimeMode) => void;
  useWorktree?: boolean;
  onToggleWorktree?: () => void;
  showWorktreeToggle?: boolean;
  sendBehavior: SendBehavior;
  onChangeSendBehavior: (mode: SendBehavior) => void;
  onSlashCommand: (cmdId: string) => void;
  onOpenAgentSettings: () => void;
  onForkFromEnginePicker?: () => void;
  // Voice dictation
  voiceActive: boolean;
  voiceDeviceLabel: string;
  voiceBars: number[];
  voicePartial: string;
  voiceLocale: 'zh-CN' | 'en-US';
  voiceError: string | null;
  onToggleVoice: () => void;
  onToggleVoiceLocale: () => void;
  onDismissVoiceError: () => void;
  launchError?: string | null;
  autoFocus?: boolean;
}

/**
 * Pixel-aligned pipi floating composer (`rounded-[22px]`, 92px rest height,
 * borderless inline Engine | Model | Effort pickers on left, quiet Worktree / Mic /
 * Shield / circular Send capsule on right).
 */
export function Composer({
  lang,
  draft,
  onDraftChange,
  onSend,
  onStop,
  isRunning,
  isLaunching = false,
  disabled = false,
  sessionLocked = false,
  agents,
  selectedAgentId,
  onSelectAgent,
  selectedModelId,
  onSelectModel,
  selectedEffort,
  onSelectEffort,
  runtimeMode,
  onChangeRuntimeMode,
  useWorktree = false,
  onToggleWorktree,
  showWorktreeToggle = false,
  sendBehavior,
  onChangeSendBehavior,
  onSlashCommand,
  onOpenAgentSettings,
  onForkFromEnginePicker,
  voiceActive,
  voiceDeviceLabel,
  voiceBars,
  voicePartial,
  voiceLocale,
  voiceError,
  onToggleVoice,
  onToggleVoiceLocale,
  onDismissVoiceError,
  launchError,
  autoFocus = false,
}: ComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [openPopover, setOpenPopover] = useState<OpenPopover>(null);
  const [modelQuery, setModelQuery] = useState('');
  const [showUnavailableAgents, setShowUnavailableAgents] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [stoppingOnce, setStoppingOnce] = useState(false);

  const selectedAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? agents[0],
    [agents, selectedAgentId]
  );
  const availableAgents = useMemo(() => agents.filter((a) => a.available), [agents]);
  const unavailableAgents = useMemo(() => agents.filter((a) => !a.available), [agents]);

  const activeModel = useMemo(() => {
    const models = selectedAgent?.models ?? [];
    return models.find((m) => m.id === selectedModelId) ?? models[0];
  }, [selectedAgent, selectedModelId]);

  const filteredModels = useMemo(() => {
    const models = selectedAgent?.models ?? [];
    const q = modelQuery.trim().toLowerCase();
    if (!q) return models;
    return models.filter(
      (m) =>
        m.name.toLowerCase().includes(q) ||
        m.id.toLowerCase().includes(q) ||
        m.provider.toLowerCase().includes(q)
    );
  }, [selectedAgent, modelQuery]);

  // Reset stop state when run stops
  useEffect(() => {
    if (!isRunning) setStoppingOnce(false);
  }, [isRunning]);

  // Auto-focus when requested
  useEffect(() => {
    if (autoFocus) {
      textareaRef.current?.focus();
    }
  }, [autoFocus]);

  // Auto-grow textarea cleanly up to 200px
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(30, Math.min(el.scrollHeight, 200))}px`;
  }, [draft]);

  // Close popovers on outside click / Escape
  useEffect(() => {
    if (!openPopover) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpenPopover(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenPopover(null);
        textareaRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [openPopover]);

  // Slash command matching (supports `/`, and Chinese IME `、` / `／` just like pipi!)
  const slashQuery = useMemo(() => {
    const t = draft.trimStart();
    if (!/^[\/、／]/.test(t) || t.includes('\n') || t.includes(' ')) return null;
    return t.slice(1).toLowerCase();
  }, [draft]);

  const matchedSlash = useMemo(() => {
    if (slashQuery === null) return [];
    return SLASH_COMMANDS.filter(
      (cmd) =>
        cmd.id.includes(slashQuery) ||
        cmd.titleEn.toLowerCase().includes(slashQuery) ||
        cmd.titleZh.includes(slashQuery)
    );
  }, [slashQuery]);

  const showSlashMenu = slashQuery !== null && matchedSlash.length > 0;

  useEffect(() => {
    setSlashIndex(0);
  }, [slashQuery]);

  const trimmed = draft.trim();
  const hasText = trimmed.length > 0;
  const showStop = isRunning && (!hasText || stoppingOnce);
  const canSubmit = !disabled && !isLaunching && hasText;
  const engName = engineDisplayName(selectedAgent?.id ?? selectedAgentId, selectedAgent?.name);
  const modeMeta = runtimeModeInfo(runtimeMode, lang);
  const ModeIcon = modeMeta.icon;

  const placeholder = isRunning
    ? tr(`Steer ${engName}…`, `引导 ${engName}…`, lang)
    : tr(`Ask ${engName}…`, `问问 ${engName}…`, lang);

  const handleSubmit = (overrideQueue?: boolean) => {
    if (!canSubmit) return;
    if (showSlashMenu) {
      const picked = matchedSlash[slashIndex] ?? matchedSlash[0];
      if (picked) {
        onDraftChange('');
        onSlashCommand(picked.id);
        return;
      }
    }
    const steer = isRunning ? (overrideQueue ? false : sendBehavior === 'steer') : false;
    onSend(steer);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Never intercept while IME composition is active (critical for Chinese input!)
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;

    if (showSlashMenu) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSlashIndex((i) => (i + 1) % matchedSlash.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSlashIndex((i) => (i - 1 + matchedSlash.length) % matchedSlash.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        const picked = matchedSlash[slashIndex] ?? matchedSlash[0];
        if (picked) {
          onDraftChange('');
          onSlashCommand(picked.id);
        }
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        onDraftChange('');
        return;
      }
    }

    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e.metaKey || e.ctrlKey);
    }
  };

  return (
    <div ref={rootRef} className="pointer-events-auto relative mx-auto w-full max-w-[720px]">
      {/* Slash Command Popover */}
      {showSlashMenu && (
        <div className="popup-surface animate-popup-in absolute bottom-full left-0 right-0 z-40 mb-2 overflow-hidden rounded-[12px] p-1">
          {matchedSlash.map((cmd, idx) => (
            <button
              key={cmd.id}
              type="button"
              onMouseEnter={() => setSlashIndex(idx)}
              onClick={() => {
                onDraftChange('');
                onSlashCommand(cmd.id);
                textareaRef.current?.focus();
              }}
              className={`flex w-full items-center justify-between gap-3 rounded-[8px] px-2.5 py-1.5 text-left transition-colors ${
                idx === slashIndex
                  ? 'bg-[var(--accent)] text-[var(--foreground)]'
                  : 'text-[var(--muted-foreground)] hover:bg-[var(--accent)]'
              }`}
            >
              <div className="flex min-w-0 items-center gap-2">
                <span className="font-mono text-[12px] font-medium text-[var(--foreground)]">
                  {cmd.command}
                </span>
                <span className="truncate text-[12px] text-[var(--subtle)]">
                  {lang === 'zh' ? cmd.descZh : cmd.descEn}
                </span>
              </div>
              <span className="shrink-0 text-[11px] text-[var(--subtle)]">
                {lang === 'zh' ? cmd.titleZh : cmd.titleEn}
              </span>
            </button>
          ))}
        </div>
      )}

      {/* Voice Listening Tray (rises cleanly from behind top edge ONLY while dictating) */}
      {(voiceActive || voiceError || launchError) && (
        <div className="mx-4 -mb-2 flex items-center justify-between gap-3 rounded-t-[16px] border-[0.5px] border-b-0 border-[var(--hairline)] bg-[var(--card)]/92 px-3.5 py-2 backdrop-blur-xl">
          {voiceActive ? (
            <>
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-[var(--brand)]" />
                <span className="shrink-0 text-[12px] font-medium text-[var(--foreground)]">
                  {tr('Listening…', '正在聆听…', lang)}
                </span>
                <span className="truncate text-[11.5px] text-[var(--subtle)]">
                  {voicePartial || voiceDeviceLabel}
                </span>
                <div className="ml-auto flex h-4 shrink-0 items-center gap-[2px]" aria-hidden="true">
                  {voiceBars.map((val, idx) => (
                    <span
                      key={idx}
                      style={{ height: `${Math.max(20, Math.round(val * 100))}%` }}
                      className="w-[2px] rounded-full bg-[var(--brand-text)]/80 transition-[height] duration-75"
                    />
                  ))}
                </div>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={onToggleVoiceLocale}
                  className="rounded-[5px] bg-[var(--muted)] px-1.5 py-0.5 text-[11px] text-[var(--muted-foreground)] hover:text-[var(--foreground)]"
                >
                  {voiceLocale === 'zh-CN' ? '中文' : 'EN'}
                </button>
                <button
                  type="button"
                  onClick={onToggleVoice}
                  className="rounded-[6px] bg-[var(--brand)] px-2 py-0.5 text-[11px] font-medium text-[var(--brand-foreground)] hover:opacity-90"
                >
                  {tr('Done', '完成', lang)}
                </button>
              </div>
            </>
          ) : (
            <div className="flex w-full items-center justify-between gap-2 text-[12px] text-[var(--destructive)]">
              <span className="truncate">{voiceError || launchError}</span>
              {voiceError && (
                <button
                  type="button"
                  onClick={onDismissVoiceError}
                  className="shrink-0 text-[11px] text-[var(--subtle)] hover:text-[var(--foreground)]"
                >
                  {tr('Dismiss', '关闭', lang)}
                </button>
              )}
            </div>
          )}
        </div>
      )}

      {/* Main Composer Card (exact pipi rounded-[22px] + photographic shadow) */}
      <div className="composer-surface relative rounded-[22px]">
        <textarea
          ref={textareaRef}
          rows={1}
          value={draft}
          disabled={disabled}
          onChange={(e) => onDraftChange(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          style={{ fontSize: 'var(--font-reading)' }}
          className="block max-h-[200px] min-h-[46px] w-full resize-none bg-transparent px-4 pb-1 pt-3.5 leading-[1.57] text-[var(--foreground)] placeholder:text-[var(--subtle)] outline-none"
        />

        {/* Compact Bottom Toolbar (exact pipi layout) */}
        <div className="flex items-center justify-between gap-2 pb-2 pl-2.5 pr-2 pt-1.5">
          {/* Left: Borderless Inline Engine | Model | Effort Chips */}
          <div className="flex min-w-0 flex-1 items-center gap-0.5">
            {/* Engine Picker Trigger */}
            <div className="relative">
              <button
                type="button"
                onClick={() =>
                  setOpenPopover((p) => (p === 'agent' ? null : 'agent'))
                }
                title={tr('Switch coding engine', '切换编码智能体', lang)}
                className="press-feedback flex h-6 items-center gap-1.5 rounded-[6px] px-2 text-[12px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <AgentLogo
                  agentId={selectedAgent?.id ?? selectedAgentId}
                  size={14}
                  available={selectedAgent?.available ?? true}
                />
                <span className="max-w-[110px] truncate font-medium text-[var(--foreground)]">
                  {engName}
                </span>
              </button>

              {openPopover === 'agent' && (
                <div className="popup-surface animate-popup-in absolute bottom-8 left-0 z-50 w-64 rounded-[12px] p-1">
                  <div className="px-2 pb-1 pt-1 text-[11px] font-medium text-[var(--subtle)]">
                    {sessionLocked
                      ? tr('Session Engine', '当前会话引擎', lang)
                      : tr('Coding Agents', '选择智能体', lang)}
                  </div>
                  <div className="max-h-64 overflow-y-auto">
                    {availableAgents.map((ag) => {
                      const isSel = ag.id === selectedAgentId;
                      return (
                        <button
                          key={ag.id}
                          type="button"
                          onClick={() => {
                            setOpenPopover(null);
                            if (sessionLocked && !isSel && onForkFromEnginePicker) {
                              onForkFromEnginePicker();
                            } else if (!sessionLocked && onSelectAgent) {
                              onSelectAgent(ag.id);
                            }
                          }}
                          className="flex h-8 w-full items-center gap-2 rounded-[7px] px-2 text-left text-[12.5px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                        >
                          <AgentLogo agentId={ag.id} size={14} available />
                          <span className="min-w-0 flex-1 truncate">
                            {engineDisplayName(ag.id, ag.name)}
                          </span>
                          <span className="shrink-0 text-[11px] text-[var(--subtle)]">
                            {ag.models.length > 0
                              ? `${ag.models.length}`
                              : ag.protocol.toUpperCase()}
                          </span>
                          <span className="flex w-4 shrink-0 items-center justify-center">
                            {isSel && <Check className="h-3.5 w-3.5 text-[var(--brand-text)]" />}
                          </span>
                        </button>
                      );
                    })}

                    {unavailableAgents.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => setShowUnavailableAgents((v) => !v)}
                          className="mt-0.5 flex h-7 w-full items-center justify-between rounded-[6px] px-2 text-[11px] text-[var(--subtle)] hover:bg-[var(--accent)] hover:text-[var(--muted-foreground)]"
                        >
                          <span>
                            {lang === 'zh'
                              ? `${unavailableAgents.length} 个未安装预设`
                              : `${unavailableAgents.length} not installed`}
                          </span>
                          <ChevronDown
                            className={`h-3 w-3 transition-transform ${
                              showUnavailableAgents ? 'rotate-180' : ''
                            }`}
                          />
                        </button>
                        {showUnavailableAgents &&
                          unavailableAgents.map((ag) => (
                            <div
                              key={ag.id}
                              className="flex h-7 items-center gap-2 px-2 text-[12px] text-[var(--subtle)] opacity-75"
                            >
                              <AgentLogo agentId={ag.id} size={13} available={false} />
                              <span className="min-w-0 flex-1 truncate">
                                {engineDisplayName(ag.id, ag.name)}
                              </span>
                              <span className="text-[10.5px]">
                                {tr('Not found', '未安装', lang)}
                              </span>
                            </div>
                          ))}
                      </>
                    )}
                  </div>
                  <div className="my-1 h-px bg-[var(--border)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setOpenPopover(null);
                      onOpenAgentSettings();
                    }}
                    className="flex h-7 w-full items-center gap-2 rounded-[6px] px-2 text-[12px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                  >
                    <Settings className="h-3.5 w-3.5" />
                    <span>{tr('Manage agents…', '在设置中管理智能体…', lang)}</span>
                  </button>
                </div>
              )}
            </div>

            {/* Subtle 0.5px divider (exact pipi Composer.tsx:1575) */}
            <div className="mx-0.5 h-3 w-[0.5px] shrink-0 bg-[var(--hairline-hover)]" />

            {/* Model Picker Trigger */}
            <div className="relative min-w-0">
              <button
                type="button"
                disabled={sessionLocked && !onSelectModel}
                onClick={() => {
                  setModelQuery('');
                  setOpenPopover((p) => (p === 'model' ? null : 'model'));
                }}
                title={activeModel?.name || selectedModelId || tr('Select model', '选择模型', lang)}
                className="press-feedback flex h-6 max-w-[230px] items-center gap-1 rounded-[6px] px-2 text-[12px] text-[var(--muted-foreground)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
              >
                <span className="truncate">
                  {activeModel?.name || selectedModelId || tr('Default model', '默认模型', lang)}
                </span>
              </button>

              {openPopover === 'model' && (
                <div className="popup-surface animate-popup-in absolute bottom-8 left-0 z-50 w-72 rounded-[12px] p-1.5">
                  {(selectedAgent?.models.length ?? 0) > 6 && (
                    <div className="mb-1.5 flex items-center gap-1.5 rounded-[7px] border-[0.5px] border-[var(--hairline)] bg-[var(--background)]/75 px-2 py-1">
                      <Search className="h-3.5 w-3.5 text-[var(--subtle)]" />
                      <input
                        autoFocus
                        value={modelQuery}
                        onChange={(e) => setModelQuery(e.target.value)}
                        placeholder={tr('Filter models…', '搜索模型…', lang)}
                        className="w-full bg-transparent text-[12px] text-[var(--foreground)] placeholder:text-[var(--subtle)] outline-none"
                      />
                    </div>
                  )}
                  <div className="max-h-64 overflow-y-auto">
                    {filteredModels.map((m) => {
                      const isSel = m.id === (activeModel?.id ?? selectedModelId);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() => {
                            onSelectModel?.(m.id);
                            setOpenPopover(null);
                          }}
                          className="flex min-h-[30px] w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1 text-left text-[12.5px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="truncate">{m.name}</div>
                            {m.name !== m.id && (
                              <div className="truncate font-mono text-[10.5px] text-[var(--subtle)]">
                                {m.id}
                              </div>
                            )}
                          </div>
                          <span className="flex w-4 shrink-0 items-center justify-center">
                            {isSel && <Check className="h-3.5 w-3.5 text-[var(--brand-text)]" />}
                          </span>
                        </button>
                      );
                    })}
                    {filteredModels.length === 0 && (
                      <div className="px-2 py-3 text-center text-[12px] text-[var(--subtle)]">
                        {tr('No matching models', '没有匹配的模型', lang)}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Effort / Thinking Level Trigger (only when reasoning supported) */}
            {(activeModel?.supportsReasoning ?? true) && (
              <div className="relative">
                <button
                  type="button"
                  onClick={() =>
                    setOpenPopover((p) => (p === 'effort' ? null : 'effort'))
                  }
                  title={tr('Reasoning effort', '思考深度', lang)}
                  className="press-feedback flex h-6 items-center rounded-[6px] px-1.5 text-[12px] text-[var(--subtle)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
                >
                  <span>
                    {EFFORT_LEVELS.find((e) => e.id === selectedEffort)?.en ?? 'High'}
                  </span>
                </button>

                {openPopover === 'effort' && (
                  <div className="popup-surface animate-popup-in absolute bottom-8 left-0 z-50 w-36 rounded-[10px] p-1">
                    {EFFORT_LEVELS.map((lvl) => (
                      <button
                        key={lvl.id}
                        type="button"
                        onClick={() => {
                          onSelectEffort?.(lvl.id);
                          setOpenPopover(null);
                        }}
                        className="flex h-7 w-full items-center justify-between rounded-[6px] px-2 text-[12px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                      >
                        <span>{lvl.en}</span>
                        {lvl.id === selectedEffort && (
                          <Check className="h-3.5 w-3.5 text-[var(--brand-text)]" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Right: Quiet Worktree / Voice Mic / Permission Shield / Send Capsule */}
          <div className="flex shrink-0 items-center gap-1">
            {showWorktreeToggle && onToggleWorktree && (
              <button
                type="button"
                onClick={onToggleWorktree}
                title={
                  useWorktree
                    ? tr('Git Worktree isolation: ON', 'Git Worktree 分支隔离：已开启', lang)
                    : tr('Git Worktree isolation: OFF', 'Git Worktree 分支隔离：已关闭', lang)
                }
                aria-label={tr('Toggle Git Worktree isolation', '切换 Git Worktree 隔离', lang)}
                className={`press-feedback flex h-6 w-6 items-center justify-center rounded-[6px] ${
                  useWorktree
                    ? 'bg-[var(--brand-soft)] text-[var(--brand-text)]'
                    : 'text-[var(--subtle)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]'
                }`}
              >
                <GitBranch className="h-[14px] w-[14px]" strokeWidth={1.7} />
              </button>
            )}

            {/* Native Mac Microphone Voice Button */}
            <button
              type="button"
              onClick={onToggleVoice}
              title={
                voiceActive
                  ? tr('Stop voice dictation (⌘⇧M)', '停止语音输入 (⌘⇧M)', lang)
                  : tr('Voice dictation (⌘⇧M)', '麦克风语音输入 (⌘⇧M)', lang)
              }
              aria-label={tr('Voice dictation', '麦克风语音输入', lang)}
              className={`press-feedback flex h-6 w-6 items-center justify-center rounded-[6px] ${
                voiceActive
                  ? 'bg-[var(--brand-soft)] text-[var(--brand-text)]'
                  : 'text-[var(--subtle)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]'
              }`}
            >
              {voiceActive ? (
                <MicOff className="h-[14px] w-[14px]" strokeWidth={1.75} />
              ) : (
                <Mic className="h-[14px] w-[14px]" strokeWidth={1.7} />
              )}
            </button>

            {/* Permission Shield Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() =>
                  setOpenPopover((p) => (p === 'permission' ? null : 'permission'))
                }
                title={modeMeta.label}
                aria-label={modeMeta.label}
                className={`press-feedback flex h-6 w-6 items-center justify-center rounded-[6px] hover:bg-[var(--accent)] ${modeMeta.tone}`}
              >
                <ModeIcon className="h-[14px] w-[14px]" strokeWidth={1.7} />
              </button>

              {openPopover === 'permission' && (
                <div className="popup-surface animate-popup-in absolute bottom-8 right-0 z-50 w-64 rounded-[12px] p-1">
                  <div className="px-2 pb-1 pt-1 text-[11px] font-medium text-[var(--subtle)]">
                    {tr('Runtime permission', '运行权限', lang)}
                  </div>
                  {RUNTIME_MODES.map((m) => {
                    const info = runtimeModeInfo(m, lang);
                    const IconComp = info.icon;
                    return (
                      <button
                        key={m}
                        type="button"
                        onClick={() => {
                          onChangeRuntimeMode?.(m);
                          setOpenPopover(null);
                        }}
                        className="flex w-full items-start gap-2 rounded-[7px] px-2 py-1.5 text-left hover:bg-[var(--accent)]"
                      >
                        <IconComp className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${info.tone}`} />
                        <div className="min-w-0 flex-1">
                          <div className="text-[12.5px] text-[var(--foreground)]">{info.label}</div>
                          <div className="text-[11px] text-[var(--subtle)]">{info.desc}</div>
                        </div>
                        <span className="mt-0.5 flex w-4 shrink-0 items-center justify-center">
                          {m === runtimeMode && (
                            <Check className="h-3.5 w-3.5 text-[var(--brand-text)]" />
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Send / Stop Circular Action (exact pipi Composer.tsx:1334-1399) */}
            {showStop ? (
              <button
                type="button"
                onClick={() => {
                  if (stoppingOnce) {
                    onStop(true);
                  } else {
                    setStoppingOnce(true);
                    onStop(false);
                  }
                }}
                title={
                  stoppingOnce
                    ? tr('Click again to force stop', '再次点击强制终止', lang)
                    : tr('Stop (Esc)', '停止 (Esc)', lang)
                }
                aria-label={tr('Stop', '停止', lang)}
                className={`press-feedback ml-0.5 flex h-7 w-7 items-center justify-center rounded-full ${
                  stoppingOnce
                    ? 'bg-[var(--destructive)] text-[var(--destructive-foreground)]'
                    : 'bg-[var(--foreground)] text-[var(--background)]'
                }`}
              >
                <Square className="h-2.5 w-2.5 fill-current" />
              </button>
            ) : isRunning ? (
              <div className="relative ml-0.5 flex h-7 items-stretch rounded-full bg-[var(--brand)] text-[var(--brand-foreground)]">
                <button
                  type="button"
                  disabled={!canSubmit}
                  onClick={() => handleSubmit(false)}
                  title={
                    sendBehavior === 'queue'
                      ? tr('Queue follow-up', '排队发送', lang)
                      : tr('Interrupt & steer', '打断发送', lang)
                  }
                  className="press-feedback flex w-7 items-center justify-center rounded-l-full hover:opacity-90"
                >
                  <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.2} />
                </button>
                <div className="my-1.5 w-px bg-white/25" />
                <button
                  type="button"
                  onClick={() =>
                    setOpenPopover((p) => (p === 'sendMode' ? null : 'sendMode'))
                  }
                  aria-label={tr('Send options', '发送选项', lang)}
                  className="press-feedback flex w-5 items-center justify-center rounded-r-full hover:opacity-90"
                >
                  <ChevronDown className="h-3 w-3" strokeWidth={2} />
                </button>

                {openPopover === 'sendMode' && (
                  <div className="popup-surface animate-popup-in absolute bottom-9 right-0 z-50 w-56 rounded-[12px] p-1 text-left">
                    {(
                      [
                        {
                          id: 'steer' as const,
                          label: tr('Interrupt & send', '打断发送', lang),
                          hint: tr('Sent at the run’s next step', '在本轮的下一步发送', lang),
                        },
                        {
                          id: 'queue' as const,
                          label: tr('Queue', '排队发送', lang),
                          hint: tr('Send after the run finishes', '本轮结束后再发送', lang),
                        },
                      ] as const
                    ).map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          onChangeSendBehavior(opt.id);
                          setOpenPopover(null);
                        }}
                        className="flex w-full items-center justify-between gap-2 rounded-[7px] px-2 py-1.5 hover:bg-[var(--accent)]"
                      >
                        <div className="min-w-0">
                          <div className="text-[12.5px] text-[var(--foreground)]">{opt.label}</div>
                          <div className="text-[11px] text-[var(--subtle)]">{opt.hint}</div>
                        </div>
                        {sendBehavior === opt.id && (
                          <Check className="h-3.5 w-3.5 shrink-0 text-[var(--brand-text)]" />
                        )}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <button
                type="button"
                disabled={!canSubmit}
                onClick={() => handleSubmit(false)}
                title={tr('Send (Enter)', '发送 (Enter)', lang)}
                aria-label={tr('Send', '发送', lang)}
                className={`press-feedback ml-0.5 flex h-7 w-7 items-center justify-center rounded-full ${
                  canSubmit
                    ? 'bg-[var(--brand)] text-[var(--brand-foreground)] shadow-sm hover:opacity-90'
                    : 'bg-[var(--muted)] text-[var(--subtle)]'
                }`}
              >
                <ArrowUp className="h-3.5 w-3.5" strokeWidth={2.2} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
