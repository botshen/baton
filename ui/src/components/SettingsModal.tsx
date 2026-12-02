import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  Command,
  Cpu,
  Image as ImageIcon,
  Info,
  Layers,
  Mic,
  RefreshCw,
  Sliders,
  X,
  Zap,
} from 'lucide-react';
import { formatCost, formatTokens, tr, type AppLanguage } from '../lib/i18n';
import type {
  AppearanceMode,
  MascotCoatId,
  SendBehavior,
  UserPrefs,
  WallpaperPresetId,
} from '../lib/prefs';
import type { AgentCatalogEntry, RuntimeMode, SessionSummary } from '../types/protocol';
import { AgentLogo, engineDisplayName, runtimeModeInfo } from './EngineIdentity';
import { MASCOT_COATS, Mascot } from './Mascot';
import { WALLPAPER_PRESETS } from './WallpaperLayer';

export type SettingsSection =
  | 'general'
  | 'agents'
  | 'sessions'
  | 'usage'
  | 'shortcuts'
  | 'about';

interface SettingsModalProps {
  open: boolean;
  initialSection?: SettingsSection;
  onClose: () => void;
  prefs: UserPrefs;
  onUpdatePrefs: (patch: Partial<UserPrefs>) => void;
  agents: AgentCatalogEntry[];
  probingAgents: boolean;
  onProbeAgents: () => void;
  sessions: SessionSummary[];
  daemonUrl: string;
  daemonConnected: boolean;
  voiceDeviceLabel: string;
  onTestVoice: () => void;
}

function Segmented<T extends string>({
  value,
  options,
  onChange,
}: {
  value: T;
  options: Array<{ id: T; label: string }>;
  onChange: (val: T) => void;
}) {
  return (
    <div className="inline-flex rounded-[8px] bg-[var(--muted)] p-0.5">
      {options.map((opt) => {
        const active = opt.id === value;
        return (
          <button
            key={opt.id}
            type="button"
            onClick={() => onChange(opt.id)}
            className={`press-feedback rounded-[6px] px-2.5 py-1 text-[12px] ${
              active
                ? 'bg-[var(--card)] font-medium text-[var(--foreground)] shadow-xs'
                : 'text-[var(--muted-foreground)] hover:text-[var(--foreground)]'
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

function SettingGroup({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="px-1 text-[12px] text-[var(--subtle)]">{title}</div>
      <div className="divide-y divide-[var(--border)] overflow-hidden rounded-[12px] border-[0.5px] border-[var(--border)] bg-[var(--muted)]/45">
        {children}
      </div>
    </div>
  );
}

function SettingRow({
  label,
  help,
  children,
}: {
  label: string;
  help?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0 flex-1">
        <div className="text-[13px] font-medium text-[var(--foreground)]">{label}</div>
        {help && (
          <div className="mt-0.5 text-[12px] leading-[1.45] text-[var(--subtle)]">
            {help}
          </div>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

function ToggleSwitch({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onChange(!checked)}
      className={`press-feedback h-5 w-9 rounded-full p-0.5 transition-colors ${
        checked ? 'bg-[var(--brand)]' : 'bg-[var(--input)]'
      }`}
    >
      <span
        className={`block h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${
          checked ? 'translate-x-4' : 'translate-x-0'
        }`}
      />
    </button>
  );
}

/**
 * FloatingLayer Settings Sheet aligned pixel-for-pixel with pipi's `settings-zh-dark.png`.
 */
export function SettingsModal({
  open,
  initialSection = 'general',
  onClose,
  prefs,
  onUpdatePrefs,
  agents,
  probingAgents,
  onProbeAgents,
  sessions,
  daemonUrl,
  daemonConnected,
  voiceDeviceLabel,
  onTestVoice,
}: SettingsModalProps) {
  const [section, setSection] = useState<SettingsSection>(initialSection);
  const [expandedAgentId, setExpandedAgentId] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const lang: AppLanguage = prefs.language;

  useEffect(() => {
    if (open) setSection(initialSection);
  }, [open, initialSection]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const usageSummary = useMemo(() => {
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let cost = 0;
    const byAgent = new Map<
      string,
      { agentId: string; sessions: number; input: number; output: number; cost: number }
    >();
    for (const s of sessions) {
      input += s.usage.inputTokens;
      output += s.usage.outputTokens;
      cacheRead += s.usage.cacheReadTokens;
      cost += s.usage.costUsd;
      const entry = byAgent.get(s.agentId) ?? {
        agentId: s.agentId,
        sessions: 0,
        input: 0,
        output: 0,
        cost: 0,
      };
      entry.sessions += 1;
      entry.input += s.usage.inputTokens;
      entry.output += s.usage.outputTokens;
      entry.cost += s.usage.costUsd;
      byAgent.set(s.agentId, entry);
    }
    return {
      input,
      output,
      cacheRead,
      cost,
      byAgent: Array.from(byAgent.values()).sort((a, b) => b.input + b.output - (a.input + a.output)),
    };
  }, [sessions]);

  if (!open) return null;

  const navItems: Array<{
    id: SettingsSection;
    label: string;
    icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  }> = [
    { id: 'general', label: tr('General', '常规', lang), icon: Sliders },
    { id: 'agents', label: tr('Agents', '智能体', lang), icon: Cpu },
    { id: 'sessions', label: tr('Sessions', '会话', lang), icon: Layers },
    { id: 'usage', label: tr('Usage', '用量', lang), icon: Zap },
    { id: 'shortcuts', label: tr('Shortcuts', '快捷键', lang), icon: Command },
    { id: 'about', label: tr('About', '关于', lang), icon: Info },
  ];

  const cats = MASCOT_COATS.filter((c) => c.species === 'cat');
  const dogs = MASCOT_COATS.filter((c) => c.species === 'dog');

  const handleWallpaperFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        onUpdatePrefs({
          wallpaperPreset: 'custom',
          wallpaperCustomDataUrl: reader.result,
        });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  return (
    <div
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-[var(--scrim)] p-6"
    >
      <div className="animate-popup-in flex h-[min(620px,calc(100vh-48px))] w-[min(860px,calc(100vw-48px))] overflow-hidden rounded-[16px] border-[0.5px] border-[var(--hairline)] bg-[var(--background)] shadow-[var(--shadow-popover)]">
        {/* Left Navigation Column (exact pipi settings-zh-dark.png) */}
        <nav className="flex w-[192px] shrink-0 flex-col border-r border-[var(--sidebar-border)] bg-[var(--sidebar)] p-3 select-none">
          <div className="mb-2 px-2.5 pt-1 text-[11.5px] font-medium text-[var(--subtle)]">
            {tr('Settings', '设置', lang)}
          </div>
          <div className="space-y-0.5">
            {navItems.map((item) => {
              const IconComp = item.icon;
              const active = section === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setSection(item.id)}
                  className={`press-feedback flex h-8 w-full items-center gap-2.5 rounded-[7px] px-2.5 text-[13px] ${
                    active
                      ? 'bg-[var(--sidebar-accent)] font-medium text-[var(--sidebar-foreground)]'
                      : 'text-[var(--muted-foreground)] hover:bg-[var(--sidebar-accent)] hover:text-[var(--sidebar-foreground)]'
                  }`}
                >
                  <IconComp className="h-[14px] w-[14px] shrink-0" strokeWidth={1.65} />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </div>
        </nav>

        {/* Right Detail Pane */}
        <div className="relative flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--background)]">
          <button
            type="button"
            onClick={onClose}
            aria-label={tr('Close settings', '关闭设置', lang)}
            className="press-feedback absolute right-4 top-4 z-10 flex h-7 w-7 items-center justify-center rounded-[6px] text-[var(--subtle)] hover:bg-[var(--accent)] hover:text-[var(--foreground)]"
          >
            <X className="h-4 w-4" />
          </button>

          <div className="flex-1 overflow-y-auto px-8 pb-10 pt-6">
            <div className="mx-auto max-w-[600px] space-y-6">
              {/* ── GENERAL ───────────────────────────────────────────── */}
              {section === 'general' && (
                <>
                  <h2 className="text-[18px] font-semibold tracking-tight text-[var(--foreground)]">
                    {tr('General', '常规', lang)}
                  </h2>

                  <SettingGroup title={tr('Appearance', '外观', lang)}>
                    <SettingRow label={tr('Theme', '主题', lang)}>
                      <Segmented<AppearanceMode>
                        value={prefs.appearance}
                        onChange={(appearance) => onUpdatePrefs({ appearance })}
                        options={[
                          { id: 'system', label: tr('System', '跟随系统', lang) },
                          { id: 'light', label: tr('Light', '浅色', lang) },
                          { id: 'dark', label: tr('Dark', '深色', lang) },
                        ]}
                      />
                    </SettingRow>

                    <SettingRow label={tr('Language', '语言', lang)}>
                      <Segmented<AppLanguage>
                        value={prefs.language}
                        onChange={(language) => onUpdatePrefs({ language })}
                        options={[
                          { id: 'en', label: 'English' },
                          { id: 'zh', label: '简体中文' },
                        ]}
                      />
                    </SettingRow>

                    <SettingRow
                      label={tr('New session wallpaper', '新对话背景', lang)}
                      help={tr(
                        'Subtle atmosphere behind the empty welcome stage (⌘U to cycle).',
                        '在开始新对话前的空白欢迎页显示背景壁纸（随时按 ⌘U 切换）。',
                        lang
                      )}
                    >
                      <div className="flex items-center gap-1.5">
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept="image/*"
                          onChange={handleWallpaperFile}
                          className="hidden"
                        />
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="press-feedback inline-flex h-7 items-center gap-1.5 rounded-[7px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-2.5 text-[12px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                        >
                          <ImageIcon className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                          <span>{tr('Choose image', '选择图片', lang)}</span>
                        </button>
                      </div>
                    </SettingRow>

                    <div className="px-4 py-3">
                      <div className="grid grid-cols-5 gap-2">
                        {WALLPAPER_PRESETS.map((wp) => {
                          const active = prefs.wallpaperPreset === wp.id;
                          return (
                            <button
                              key={wp.id}
                              type="button"
                              onClick={() =>
                                onUpdatePrefs({ wallpaperPreset: wp.id as WallpaperPresetId })
                              }
                              className={`press-feedback flex flex-col items-center gap-1.5 rounded-[9px] border p-1.5 text-[11px] ${
                                active
                                  ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--foreground)]'
                                  : 'border-[var(--border)] bg-[var(--card)]/50 text-[var(--muted-foreground)] hover:border-[var(--hairline-hover)]'
                              }`}
                            >
                              <span
                                className="h-7 w-full rounded-[5px] border-[0.5px] border-[var(--hairline)]"
                                style={{
                                  backgroundColor: 'var(--background)',
                                  backgroundImage: wp.id === 'none' ? undefined : wp.previewCss,
                                }}
                              />
                              <span className="truncate">
                                {lang === 'zh' ? wp.nameZh : wp.nameEn}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </SettingGroup>

                  {/* Mascot 14-Coat Picker (exact match to pipi settings-zh-dark.png!) */}
                  <SettingGroup title={tr('Mascot', '吉祥物外观', lang)}>
                    <div className="space-y-4 px-4 py-4">
                      <div>
                        <div className="mb-2 text-[11.5px] text-[var(--subtle)]">
                          {tr('Cats', '猫', lang)}
                        </div>
                        <div className="grid grid-cols-7 gap-1.5">
                          {cats.map((c) => {
                            const selected = prefs.mascotCoat === c.id;
                            return (
                              <button
                                key={c.id}
                                type="button"
                                onClick={() =>
                                  onUpdatePrefs({ mascotCoat: c.id as MascotCoatId })
                                }
                                className={`press-feedback flex flex-col items-center gap-1.5 rounded-[10px] border p-2 ${
                                  selected
                                    ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--foreground)]'
                                    : 'border-transparent text-[var(--muted-foreground)] hover:bg-[var(--accent)]'
                                }`}
                              >
                                <Mascot
                                  size={38}
                                  coat={c.id}
                                  mood={selected ? 'happy' : 'idle'}
                                  still={!selected}
                                />
                                <span className="text-[11px]">
                                  {lang === 'zh' ? c.nameZh : c.nameEn}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div>
                        <div className="mb-2 text-[11.5px] text-[var(--subtle)]">
                          {tr('Dogs', '狗', lang)}
                        </div>
                        <div className="grid grid-cols-7 gap-1.5">
                          {dogs.map((d) => {
                            const selected = prefs.mascotCoat === d.id;
                            return (
                              <button
                                key={d.id}
                                type="button"
                                onClick={() =>
                                  onUpdatePrefs({ mascotCoat: d.id as MascotCoatId })
                                }
                                className={`press-feedback flex flex-col items-center gap-1.5 rounded-[10px] border p-2 ${
                                  selected
                                    ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--foreground)]'
                                    : 'border-transparent text-[var(--muted-foreground)] hover:bg-[var(--accent)]'
                                }`}
                              >
                                <Mascot
                                  size={38}
                                  coat={d.id}
                                  mood={selected ? 'happy' : 'idle'}
                                  still={!selected}
                                />
                                <span className="text-[11px]">
                                  {lang === 'zh' ? d.nameZh : d.nameEn}
                                </span>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    </div>
                  </SettingGroup>

                  <SettingGroup title={tr('Voice & Microphone', '语音与麦克风', lang)}>
                    <SettingRow
                      label={tr('Input device', '本机麦克风', lang)}
                      help={voiceDeviceLabel}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onTestVoice();
                        }}
                        className="press-feedback inline-flex h-7 items-center gap-1.5 rounded-[7px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-2.5 text-[12px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                      >
                        <Mic className="h-3.5 w-3.5 text-[var(--muted-foreground)]" />
                        <span>{tr('Dictate (⌘⇧M)', '语音听写 (⌘⇧M)', lang)}</span>
                      </button>
                    </SettingRow>
                    <SettingRow label={tr('Recognition language', '识别语言', lang)}>
                      <Segmented<'zh-CN' | 'en-US'>
                        value={prefs.voiceLocale}
                        onChange={(voiceLocale) => onUpdatePrefs({ voiceLocale })}
                        options={[
                          { id: 'zh-CN', label: '中文 (zh-CN)' },
                          { id: 'en-US', label: 'English (en-US)' },
                        ]}
                      />
                    </SettingRow>
                  </SettingGroup>
                </>
              )}

              {/* ── AGENTS ────────────────────────────────────────────── */}
              {section === 'agents' && (
                <>
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <h2 className="text-[18px] font-semibold tracking-tight text-[var(--foreground)]">
                        {tr('Agents', '智能体', lang)}
                      </h2>
                      <p className="mt-1 text-[12.5px] text-[var(--muted-foreground)]">
                        {tr(
                          'Baton discovers installed CLIs directly from your local environment and keeps your existing auth and subscriptions.',
                          'Baton 自动发现本机已安装的编码智能体 CLI，原样复用你的登录态、订阅与模型配置。',
                          lang
                        )}
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={probingAgents}
                      onClick={onProbeAgents}
                      className="press-feedback inline-flex h-7 shrink-0 items-center gap-1.5 rounded-[7px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-2.5 text-[12px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${probingAgents ? 'animate-spin' : ''}`}
                      />
                      <span>{tr('Re-probe', '重新探测', lang)}</span>
                    </button>
                  </div>

                  <SettingGroup title={tr('Detected & Preset Engines', '已探测与内置预设', lang)}>
                    {agents.map((ag) => {
                      const expanded = expandedAgentId === ag.id;
                      return (
                        <div key={ag.id}>
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAgentId((cur) => (cur === ag.id ? null : ag.id))
                            }
                            className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-[var(--accent)]/60"
                          >
                            <span
                              className={`h-2 w-2 shrink-0 rounded-full ${
                                ag.available ? 'bg-[var(--success)]' : 'bg-[var(--input)]'
                              }`}
                            />
                            <AgentLogo agentId={ag.id} size={15} available={ag.available} />
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-[13px] font-medium text-[var(--foreground)]">
                                  {engineDisplayName(ag.id, ag.name)}
                                </span>
                                <span className="font-mono text-[10.5px] uppercase text-[var(--subtle)]">
                                  {ag.protocol}
                                </span>
                                {ag.version && (
                                  <span className="font-mono text-[10.5px] text-[var(--subtle)]">
                                    {ag.version}
                                  </span>
                                )}
                              </div>
                              <div className="truncate font-mono text-[11px] text-[var(--subtle)]">
                                {ag.binaryPath || ag.statusText}
                              </div>
                            </div>
                            <span className="shrink-0 text-[11.5px] text-[var(--muted-foreground)]">
                              {ag.available
                                ? lang === 'zh'
                                  ? `${ag.models.length} 个模型`
                                  : `${ag.models.length} models`
                                : tr('Not installed', '未安装', lang)}
                            </span>
                            <ChevronRight
                              className={`h-3.5 w-3.5 shrink-0 text-[var(--subtle)] transition-transform ${
                                expanded ? 'rotate-90' : ''
                              }`}
                            />
                          </button>

                          {expanded && (
                            <div className="border-t border-[var(--border)] bg-[var(--sunken)]/70 px-4 py-3 text-[12px]">
                              <div className="mb-2 flex items-center justify-between text-[11px] text-[var(--subtle)]">
                                <span>
                                  {tr('Binary', '可执行文件', lang)}:{' '}
                                  <code className="font-mono text-[var(--foreground)]">
                                    {ag.binaryPath || ag.binary}
                                  </code>
                                </span>
                                <span>
                                  {ag.supportsResume
                                    ? tr('Resume supported', '支持会话恢复', lang)
                                    : tr('Stateless turn', '单轮驱动', lang)}
                                </span>
                              </div>
                              {ag.models.length > 0 ? (
                                <div className="flex flex-wrap gap-1.5">
                                  {ag.models.map((m) => (
                                    <span
                                      key={m.id}
                                      className="rounded-[5px] border-[0.5px] border-[var(--border)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]"
                                    >
                                      {m.name}
                                    </span>
                                  ))}
                                </div>
                              ) : (
                                <div className="text-[11.5px] text-[var(--subtle)]">
                                  {tr('No models reported yet.', '暂未发现模型列表。', lang)}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </SettingGroup>
                </>
              )}

              {/* ── SESSIONS & ORCHESTRATION ──────────────────────────── */}
              {section === 'sessions' && (
                <>
                  <h2 className="text-[18px] font-semibold tracking-tight text-[var(--foreground)]">
                    {tr('Sessions & Worktrees', '会话与工作树', lang)}
                  </h2>

                  <SettingGroup title={tr('Defaults', '默认行为', lang)}>
                    <SettingRow
                      label={tr('Isolate new sessions in Git Worktree', '新会话默认启用 Git Worktree 隔离', lang)}
                      help={tr(
                        'Automatically creates a clean branch under ~/.baton/worktrees so parallel agents never overwrite each other.',
                        '为每个并行会话自动创建独立分支与工作树，防止多智能体互相覆盖修改。',
                        lang
                      )}
                    >
                      <ToggleSwitch
                        checked={prefs.defaultWorktree}
                        onChange={(defaultWorktree) => onUpdatePrefs({ defaultWorktree })}
                      />
                    </SettingRow>

                    <SettingRow
                      label={tr('Default permission mode', '默认运行权限', lang)}
                      help={runtimeModeInfo(prefs.preferredRuntimeMode, lang).desc}
                    >
                      <Segmented<RuntimeMode>
                        value={prefs.preferredRuntimeMode}
                        onChange={(preferredRuntimeMode) =>
                          onUpdatePrefs({ preferredRuntimeMode })
                        }
                        options={[
                          { id: 'approval-required', label: tr('Ask', '审批', lang) },
                          { id: 'auto-accept-edits', label: tr('Auto edits', '自动编辑', lang) },
                          { id: 'full-access', label: tr('Full', '完全', lang) },
                        ]}
                      />
                    </SettingRow>

                    <SettingRow
                      label={tr('Mid-run Enter behavior', '运行中发送行为', lang)}
                      help={tr(
                        'Choose whether sending mid-run steers immediately or queues after completion.',
                        '决定智能体运行时按 Enter 是立即打断纠偏还是排队等待。',
                        lang
                      )}
                    >
                      <Segmented<SendBehavior>
                        value={prefs.sendBehavior}
                        onChange={(sendBehavior) => onUpdatePrefs({ sendBehavior })}
                        options={[
                          { id: 'steer', label: tr('Steer', '打断发送', lang) },
                          { id: 'queue', label: tr('Queue', '排队发送', lang) },
                        ]}
                      />
                    </SettingRow>
                  </SettingGroup>

                  <SettingGroup title={tr('Local Daemon & MCP', '本地守护进程与 MCP 编排', lang)}>
                    <SettingRow label={tr('Daemon endpoint', '守护进程地址', lang)}>
                      <span className="inline-flex items-center gap-2 font-mono text-[12px] text-[var(--muted-foreground)]">
                        <span
                          className={`h-2 w-2 rounded-full ${
                            daemonConnected ? 'bg-[var(--success)]' : 'bg-[var(--destructive)]'
                          }`}
                        />
                        {daemonUrl}
                      </span>
                    </SettingRow>
                    <SettingRow
                      label={tr('MCP orchestrator tools', '内置 MCP 编排工具', lang)}
                      help={tr(
                        'Every session receives scoped token access with strict child permission ceilings.',
                        '每个会话均自动注入独立令牌的本地 MCP 端点，子会话权限严格不超过父会话上限。',
                        lang
                      )}
                    >
                      <span className="font-mono text-[11.5px] text-[var(--subtle)]">
                        7 tools active
                      </span>
                    </SettingRow>
                  </SettingGroup>
                </>
              )}

              {/* ── USAGE ─────────────────────────────────────────────── */}
              {section === 'usage' && (
                <>
                  <h2 className="text-[18px] font-semibold tracking-tight text-[var(--foreground)]">
                    {tr('Usage', '用量', lang)}
                  </h2>

                  <SettingGroup title={tr('Reported Engine Totals', '引擎真实回报汇总', lang)}>
                    <div className="grid grid-cols-3 divide-x divide-[var(--border)]">
                      <div className="p-4">
                        <div className="text-[11.5px] text-[var(--subtle)]">
                          {tr('Input tokens', '输入 Tokens', lang)}
                        </div>
                        <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-[var(--foreground)]">
                          {formatTokens(usageSummary.input)}
                        </div>
                      </div>
                      <div className="p-4">
                        <div className="text-[11.5px] text-[var(--subtle)]">
                          {tr('Output tokens', '输出 Tokens', lang)}
                        </div>
                        <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-[var(--foreground)]">
                          {formatTokens(usageSummary.output)}
                        </div>
                      </div>
                      <div className="p-4">
                        <div className="text-[11.5px] text-[var(--subtle)]">
                          {tr('Reported cost', '已汇报费用', lang)}
                        </div>
                        <div className="mt-1 font-mono text-[18px] font-semibold tabular-nums text-[var(--foreground)]">
                          {formatCost(usageSummary.cost)}
                        </div>
                      </div>
                    </div>
                  </SettingGroup>

                  {usageSummary.byAgent.length > 0 && (
                    <SettingGroup title={tr('By Agent', '按智能体统计', lang)}>
                      {usageSummary.byAgent.map((row) => (
                        <div
                          key={row.agentId}
                          className="flex items-center justify-between px-4 py-2.5 text-[12.5px]"
                        >
                          <div className="flex items-center gap-2.5">
                            <AgentLogo agentId={row.agentId} size={14} />
                            <span className="font-medium text-[var(--foreground)]">
                              {engineDisplayName(row.agentId)}
                            </span>
                            <span className="text-[11.5px] text-[var(--subtle)]">
                              {row.sessions} {tr('sessions', '个会话', lang)}
                            </span>
                          </div>
                          <div className="flex items-center gap-4 font-mono text-[12px] tabular-nums text-[var(--muted-foreground)]">
                            <span>{formatTokens(row.input + row.output)} tok</span>
                            <span>{formatCost(row.cost)}</span>
                          </div>
                        </div>
                      ))}
                    </SettingGroup>
                  )}
                </>
              )}

              {/* ── SHORTCUTS ─────────────────────────────────────────── */}
              {section === 'shortcuts' && (
                <>
                  <h2 className="text-[18px] font-semibold tracking-tight text-[var(--foreground)]">
                    {tr('Shortcuts', '快捷键', lang)}
                  </h2>

                  <SettingGroup title={tr('Navigation & Sessions', '导航与会话（对齐 pipi 习惯）', lang)}>
                    {[
                      [tr('New session in current tab', '在当前标签页新建会话', lang), '⌘N'],
                      [tr('New tab', '新建标签页', lang), '⌘T'],
                      [tr('Close tab', '关闭当前标签页', lang), '⌘W'],
                      [tr('Previous / Next tab', '切换上/下一个标签页', lang), '⌘⇧[ / ⌘⇧]'],
                      [tr('Open in new tab (sidebar)', '侧边栏在新标签页打开', lang), '⌘ + 点击 / 中键'],
                      [tr('Toggle sidebar', '显示 / 隐藏侧边栏', lang), '⌘B'],
                      [tr('Command palette', '命令面板', lang), '⌘K'],
                      [tr('Multi-agent compare (AGY + Pi)', '多智能体并行对比', lang), '⌘⇧O'],
                      [tr('Toggle split view', '开启 / 关闭分屏', lang), '⌘\\'],
                      [tr('Toggle Worktree Diff & Review', '打开 / 收起变更评审抽屉', lang), '⌘D'],
                      [tr('Voice microphone dictation', '开始 / 停止麦克风语音输入', lang), '⌘⇧M'],
                      [tr('Cycle welcome wallpaper', '随机切换新对话壁纸', lang), '⌘U'],
                      [tr('Settings', '打开设置', lang), '⌘,'],
                    ].map(([label, keys]) => (
                      <div
                        key={label}
                        className="flex items-center justify-between px-4 py-2.5 text-[12.5px]"
                      >
                        <span className="text-[var(--foreground)]">{label}</span>
                        <kbd className="rounded-[5px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-2 py-0.5 font-mono text-[11px] text-[var(--muted-foreground)]">
                          {keys}
                        </kbd>
                      </div>
                    ))}
                  </SettingGroup>
                </>
              )}

              {/* ── ABOUT ─────────────────────────────────────────────── */}
              {section === 'about' && (
                <div className="flex flex-col items-center gap-4 pt-8 text-center">
                  <Mascot size={88} coat={prefs.mascotCoat} mood="idle" />
                  <div>
                    <div className="text-[20px] font-semibold tracking-tight text-[var(--foreground)]">
                      Baton
                    </div>
                    <div className="mt-1 text-[12.5px] text-[var(--muted-foreground)]">
                      v0.2.0 · Rust + Tauri v2 · MIT License
                    </div>
                  </div>
                  <p className="max-w-sm text-[12.5px] leading-relaxed text-[var(--subtle)]">
                    {tr(
                      'A quiet, Rust-native desktop control plane for orchestrating local coding agents (Antigravity, Pi, Claude Code, Codex, Cursor & ACP).',
                      '为本地编码智能体打造的 Rust 原生桌面控制台，统一编排 Antigravity (AGY)、Pi、Claude Code、Codex 与 ACP 生态。',
                      lang
                    )}
                  </p>
                  <a
                    href="https://github.com/botshen/baton"
                    target="_blank"
                    rel="noreferrer"
                    className="press-feedback inline-flex h-8 items-center gap-2 rounded-[8px] border-[0.5px] border-[var(--hairline)] bg-[var(--card)] px-3.5 text-[12.5px] text-[var(--foreground)] hover:bg-[var(--accent)]"
                  >
                    <span>github.com/botshen/baton</span>
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
