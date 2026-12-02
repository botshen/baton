import type { RuntimeMode } from '../types/protocol';
import type { AppLanguage } from './i18n';

export type AppearanceMode = 'system' | 'light' | 'dark';
export type SendBehavior = 'steer' | 'queue';
export type WallpaperPresetId = 'none' | 'mist' | 'dusk' | 'sakura' | 'aurora' | 'custom';

export type MascotCoatId =
  | 'ghost'
  | 'cow'
  | 'calico'
  | 'ginger'
  | 'black'
  | 'blue'
  | 'siamese'
  | 'shiba'
  | 'husky'
  | 'border'
  | 'shepherd'
  | 'golden'
  | 'rottweiler'
  | 'dalmatian';

export interface UserPrefs {
  appearance: AppearanceMode;
  language: AppLanguage;
  sidebarOpen: boolean;
  sidebarWidth: number;
  collapsedGroups: Record<string, boolean>;
  collapsedWorkspaces: Record<string, boolean>;
  mascotCoat: MascotCoatId;
  wallpaperPreset: WallpaperPresetId;
  wallpaperCustomDataUrl: string;
  defaultWorktree: boolean;
  preferredRuntimeMode: RuntimeMode;
  sendBehavior: SendBehavior;
  voiceLocale: 'zh-CN' | 'en-US';
  uiFontSize: number;
  readingFontSize: number;
  codeFontSize: number;
  archivedSessionIds: string[];
}

export const SIDEBAR_DEFAULT_WIDTH = 264;
export const SIDEBAR_MIN_WIDTH = 216;
export const SIDEBAR_MAX_WIDTH = 380;

export const DEFAULT_PREFS: UserPrefs = {
  appearance: 'dark',
  language: 'zh',
  sidebarOpen: true,
  sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
  collapsedGroups: {},
  collapsedWorkspaces: {},
  mascotCoat: 'ghost',
  wallpaperPreset: 'none',
  wallpaperCustomDataUrl: '',
  defaultWorktree: false,
  preferredRuntimeMode: 'approval-required',
  sendBehavior: 'steer',
  voiceLocale: 'zh-CN',
  uiFontSize: 13,
  readingFontSize: 14,
  codeFontSize: 12,
  archivedSessionIds: [],
};

const STORAGE_KEY = 'baton.prefs.v2';

export function loadPrefs(): UserPrefs {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Partial<UserPrefs>;
    return {
      ...DEFAULT_PREFS,
      ...parsed,
      sidebarWidth: Math.max(
        SIDEBAR_MIN_WIDTH,
        Math.min(SIDEBAR_MAX_WIDTH, parsed.sidebarWidth ?? SIDEBAR_DEFAULT_WIDTH)
      ),
      collapsedGroups: parsed.collapsedGroups ?? {},
      collapsedWorkspaces: parsed.collapsedWorkspaces ?? {},
      archivedSessionIds: Array.isArray(parsed.archivedSessionIds)
        ? parsed.archivedSessionIds
        : [],
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

export function savePrefs(prefs: UserPrefs): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore quota errors on large custom wallpapers
  }
}

export function resolveEffectiveTheme(mode: AppearanceMode): 'dark' | 'light' {
  if (mode === 'light' || mode === 'dark') return mode;
  if (typeof window !== 'undefined' && window.matchMedia) {
    return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
  }
  return 'dark';
}
