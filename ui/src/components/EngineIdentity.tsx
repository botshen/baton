import React from 'react';
import { AlertCircle, Clock, Shield, ShieldCheck, Zap } from 'lucide-react';
import type { RuntimeMode, SessionStatus } from '../types/protocol';
import { tr, type AppLanguage } from '../lib/i18n';

/**
 * Quiet, borderless 14px engine vector marks — exact pipi philosophy:
 * brand colors live ONLY on installed/available agent marks; unavailable marks
 * stay quiet monochrome. Zero surrounding card boxes.
 */
export function AgentLogo({
  agentId,
  size = 14,
  available = true,
  className = '',
}: {
  agentId: string;
  size?: number;
  available?: boolean;
  className?: string;
}) {
  const id = agentId.toLowerCase();
  const mutedColor = 'var(--subtle)';

  // Antigravity (AGY) — tri-color arch wash
  if (id.includes('antigravity') || id === 'agy') {
    const gradId = React.useId();
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <defs>
          <linearGradient id={gradId} x1="2" y1="14" x2="14" y2="2" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--agent-antigravity-a)" />
            <stop offset="50%" stopColor="var(--agent-antigravity-b)" />
            <stop offset="100%" stopColor="var(--agent-antigravity-c)" />
          </linearGradient>
        </defs>
        <path
          d="M3.2 13.2C5.2 6.8 6.8 2.6 8 2.6C9.2 2.6 10.8 6.8 12.8 13.2"
          stroke={available ? `url(#${gradId})` : mutedColor}
          strokeWidth="2.1"
          strokeLinecap="round"
        />
        <path
          d="M5.2 10.2C7 9.4 9 9.4 10.8 10.2"
          stroke={available ? `url(#${gradId})` : mutedColor}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Pi — iconic 3-color pixel glyph
  if (id === 'pi' || id.startsWith('pi-')) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <rect x="2.2" y="3" width="11.6" height="2.6" rx="0.6" fill={available ? 'var(--pi-coral)' : mutedColor} />
        <rect x="4" y="5.6" width="2.7" height="7.4" rx="0.6" fill={available ? 'var(--pi-blue)' : mutedColor} />
        <rect x="9.3" y="5.6" width="2.7" height="5.6" rx="0.6" fill={available ? 'var(--pi-yellow)' : mutedColor} />
        <rect x="11.3" y="10.4" width="2.4" height="2.6" rx="0.6" fill={available ? 'var(--pi-yellow)' : mutedColor} />
      </svg>
    );
  }

  // Claude Code — warm clay starburst
  if (id.includes('claude')) {
    const color = available ? 'var(--agent-claude)' : mutedColor;
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <path
          d="M8 2V14M2 8H14M3.75 3.75L12.25 12.25M12.25 3.75L3.75 12.25"
          stroke={color}
          strokeWidth="1.6"
          strokeLinecap="round"
        />
      </svg>
    );
  }

  // Codex / OpenAI — monochrome geometric knot
  if (id.includes('codex') || id.includes('openai')) {
    const color = available ? 'var(--foreground)' : mutedColor;
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <polygon
          points="8,2.2 13,5.1 13,10.9 8,13.8 3,10.9 3,5.1"
          stroke={color}
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
        <circle cx="8" cy="8" r="1.9" stroke={color} strokeWidth="1.3" />
      </svg>
    );
  }

  // Cursor — monochrome prism cursor
  if (id.includes('cursor')) {
    const color = available ? 'var(--foreground)' : mutedColor;
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <path
          d="M3.5 2.5L13 7.5L8.2 9L6.5 13.5L3.5 2.5Z"
          stroke={color}
          strokeWidth="1.45"
          strokeLinejoin="round"
        />
      </svg>
    );
  }

  // Gemini — gradient four-point spark
  if (id.includes('gemini')) {
    const gradId = React.useId();
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <defs>
          <linearGradient id={gradId} x1="2" y1="2" x2="14" y2="14" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="var(--agent-gemini-a)" />
            <stop offset="50%" stopColor="var(--agent-gemini-b)" />
            <stop offset="100%" stopColor="var(--agent-gemini-c)" />
          </linearGradient>
        </defs>
        <path
          d="M8 1.8C8.4 5.5 10.5 7.6 14.2 8C10.5 8.4 8.4 10.5 8 14.2C7.6 10.5 5.5 8.4 1.8 8C5.5 7.6 7.6 5.5 8 1.8Z"
          fill={available ? `url(#${gradId})` : mutedColor}
        />
      </svg>
    );
  }

  // Qwen — purple polygon
  if (id.includes('qwen')) {
    const color = available ? 'var(--agent-qwen)' : mutedColor;
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={`shrink-0 ${className}`}>
        <path d="M8 2.2L13.2 5.2V10.8L8 13.8L2.8 10.8V5.2L8 2.2Z" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
        <path d="M8 5.2L10.8 8L8 10.8L5.2 8L8 5.2Z" fill={color} />
      </svg>
    );
  }

  // Devin — monochrome twin nodes
  if (id.includes('devin')) {
    const color = available ? 'var(--foreground)' : mutedColor;
    return (
      <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={`shrink-0 ${className}`}>
        <circle cx="5.2" cy="8" r="2.2" stroke={color} strokeWidth="1.45" />
        <circle cx="11.2" cy="5" r="1.8" stroke={color} strokeWidth="1.45" />
        <circle cx="11.2" cy="11" r="1.8" stroke={color} strokeWidth="1.45" />
        <path d="M7.2 7.1L9.5 5.8M7.2 8.9L9.5 10.2" stroke={color} strokeWidth="1.35" />
      </svg>
    );
  }

  // Generic ACP / Other engines — clean monochrome node ring
  const fallbackColor = available ? 'var(--muted-foreground)' : mutedColor;
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true" className={`shrink-0 ${className}`}>
      <circle cx="8" cy="8" r="5.2" stroke={fallbackColor} strokeWidth="1.45" />
      <circle cx="8" cy="8" r="1.6" fill={fallbackColor} />
    </svg>
  );
}

/** Backwards-compatible alias */
export const EngineMark = AgentLogo;

export function engineDisplayName(agentId: string, fallbackName?: string): string {
  const id = agentId.toLowerCase();
  if (id.includes('antigravity') || id === 'agy') return 'Antigravity';
  if (id === 'pi' || id.startsWith('pi-')) return 'Pi';
  if (id.includes('claude')) return 'Claude Code';
  if (id.includes('codex')) return 'Codex';
  if (id.includes('cursor')) return 'Cursor';
  if (id.includes('devin')) return 'Devin';
  if (id.includes('gemini')) return 'Gemini';
  if (id.includes('copilot')) return 'Copilot';
  if (id.includes('kimi')) return 'Kimi';
  if (id.includes('qwen')) return 'Qwen';
  if (id.includes('goose')) return 'Goose';
  return fallbackName || agentId;
}

export function engineShortLabel(agentId: string): string {
  const id = agentId.toLowerCase();
  if (id.includes('antigravity') || id === 'agy') return 'AGY';
  if (id === 'pi' || id.startsWith('pi-')) return 'Pi';
  if (id.includes('claude')) return 'Claude';
  if (id.includes('codex')) return 'Codex';
  if (id.includes('cursor')) return 'Cursor';
  if (id.includes('devin')) return 'Devin';
  return agentId.slice(0, 6);
}

/** Neutral 3x3 dot-matrix spinner matching pipi's DotMatrixSpinner for running user sessions. */
export function DotMatrixSpinner({ size = 14 }: { size?: number }) {
  const dots = [
    { cx: 3, cy: 3, d: 0 },
    { cx: 7, cy: 3, d: 1 },
    { cx: 11, cy: 3, d: 2 },
    { cx: 11, cy: 7, d: 3 },
    { cx: 11, cy: 11, d: 4 },
    { cx: 7, cy: 11, d: 5 },
    { cx: 3, cy: 11, d: 6 },
    { cx: 3, cy: 7, d: 7 },
  ];
  return (
    <svg width={size} height={size} viewBox="0 0 14 14" fill="none" aria-hidden="true" className="shrink-0">
      {dots.map((dot, idx) => (
        <circle
          key={idx}
          cx={dot.cx}
          cy={dot.cy}
          r="1.15"
          fill="var(--muted-foreground)"
          style={{
            animation: 'dot-spinner 720ms linear infinite',
            animationDelay: `${dot.d * 90}ms`,
          }}
        />
      ))}
    </svg>
  );
}

/** Quiet trailing status slot for sidebar rows and tab pills (exact pipi rule). */
export function RowStatusMark({
  status,
  unread,
  pendingApprovals = 0,
}: {
  status: SessionStatus;
  unread?: boolean;
  pendingApprovals?: number;
}) {
  if (status === 'waiting_approval' || pendingApprovals > 0) {
    return <Clock className="h-3 w-3 shrink-0 text-[var(--warning)]" strokeWidth={2} />;
  }
  if (status === 'running' || status === 'starting') {
    return <DotMatrixSpinner size={13} />;
  }
  if (status === 'error') {
    return <AlertCircle className="h-3 w-3 shrink-0 text-[var(--destructive)]" strokeWidth={2} />;
  }
  if (unread) {
    return <span className="h-[5.5px] w-[5.5px] shrink-0 rounded-full bg-[var(--brand)]" />;
  }
  return null;
}

export function runtimeModeInfo(mode: RuntimeMode, lang: AppLanguage) {
  if (mode === 'approval-required') {
    return {
      label: tr('Approval required', '需要审批', lang),
      short: tr('Ask', '审批', lang),
      desc: tr('Confirm commands and edits before running', '执行命令或编辑前先确认', lang),
      icon: ShieldCheck,
      tone: 'text-[var(--muted-foreground)]',
    };
  }
  if (mode === 'auto-accept-edits') {
    return {
      label: tr('Auto-accept edits', '自动接受编辑', lang),
      short: tr('Auto edits', '自动编辑', lang),
      desc: tr('Accept file edits automatically; ask before shell commands', '自动放行文件修改，终端命令仍需确认', lang),
      icon: Shield,
      tone: 'text-[var(--brand-text)]',
    };
  }
  return {
    label: tr('Full access', '完全权限', lang),
    short: tr('Full', '完全', lang),
    desc: tr('Run edits and tools without interruption', '不弹审批直接执行编辑与工具', lang),
    icon: Zap,
    tone: 'text-[var(--warning)]',
  };
}
