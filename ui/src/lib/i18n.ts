export type AppLanguage = 'zh' | 'en';

let currentLanguage: AppLanguage = 'zh';

export function setCurrentLanguage(lang: AppLanguage): void {
  currentLanguage = lang;
}

export function getCurrentLanguage(): AppLanguage {
  return currentLanguage;
}

/**
 * Lightweight bilingual helper aligned with pipi's `tr(en, zh)` convention.
 */
export function tr(en: string, zh: string, lang: AppLanguage = currentLanguage): string {
  return lang === 'zh' ? zh : en;
}

export function formatDuration(ms: number, lang: AppLanguage = currentLanguage): string {
  const totalSec = Math.max(1, Math.round(ms / 1000));
  if (totalSec < 60) {
    return lang === 'zh' ? `${totalSec} 秒` : `${totalSec}s`;
  }
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (lang === 'zh') {
    return secs > 0 ? `${mins} 分 ${secs} 秒` : `${mins} 分`;
  }
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function formatCost(usd: number): string {
  if (usd <= 0) return '$0.00';
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}
