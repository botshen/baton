import type { WallpaperPresetId } from '../lib/prefs';

export const WALLPAPER_PRESETS: Array<{
  id: WallpaperPresetId;
  nameEn: string;
  nameZh: string;
  previewCss: string;
}> = [
  {
    id: 'none',
    nameEn: 'None',
    nameZh: '无壁纸',
    previewCss: 'var(--background)',
  },
  {
    id: 'mist',
    nameEn: 'Slate Mist',
    nameZh: '青岚薄雾',
    previewCss:
      'radial-gradient(110% 90% at 18% 12%, rgba(99, 134, 245, 0.34), transparent 56%), radial-gradient(95% 85% at 84% 24%, rgba(79, 142, 179, 0.3), transparent 58%), radial-gradient(85% 90% at 52% 88%, rgba(124, 98, 224, 0.22), transparent 60%)',
  },
  {
    id: 'sakura',
    nameEn: 'Blossom Dusk',
    nameZh: '春樱微光',
    previewCss:
      'radial-gradient(95% 85% at 28% 18%, rgba(235, 138, 168, 0.34), transparent 56%), radial-gradient(85% 85% at 78% 22%, rgba(120, 185, 128, 0.28), transparent 56%), radial-gradient(100% 90% at 50% 85%, rgba(67, 97, 238, 0.22), transparent 62%)',
  },
  {
    id: 'dusk',
    nameEn: 'Amber Horizon',
    nameZh: '落日地平线',
    previewCss:
      'radial-gradient(100% 85% at 24% 20%, rgba(234, 152, 92, 0.32), transparent 58%), radial-gradient(90% 80% at 80% 30%, rgba(182, 108, 148, 0.26), transparent 58%), radial-gradient(100% 90% at 50% 90%, rgba(56, 86, 178, 0.26), transparent 62%)',
  },
  {
    id: 'aurora',
    nameEn: 'Nordic Aurora',
    nameZh: '极夜极光',
    previewCss:
      'radial-gradient(95% 80% at 20% 20%, rgba(56, 189, 154, 0.28), transparent 56%), radial-gradient(90% 85% at 76% 18%, rgba(67, 97, 238, 0.32), transparent 58%), radial-gradient(95% 85% at 48% 85%, rgba(125, 102, 225, 0.22), transparent 60%)',
  },
];

export function hasActiveWallpaper(preset: WallpaperPresetId, customDataUrl: string): boolean {
  if (preset === 'none') return false;
  if (preset === 'custom') return Boolean(customDataUrl);
  return true;
}

/**
 * Full-window wallpaper underlay laid once behind sidebar and main pane,
 * matching pipi's WallpaperUnderlay + PaneVeil composition.
 */
export function WallpaperUnderlay({
  preset,
  customDataUrl,
}: {
  preset: WallpaperPresetId;
  customDataUrl: string;
}) {
  if (!hasActiveWallpaper(preset, customDataUrl)) return null;

  if (preset === 'custom' && customDataUrl) {
    return (
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-0 bg-cover bg-center transition-opacity duration-300"
        style={{ backgroundImage: `url("${customDataUrl}")` }}
      />
    );
  }

  const found = WALLPAPER_PRESETS.find((p) => p.id === preset);
  if (!found) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 transition-opacity duration-300"
      style={{
        backgroundColor: 'var(--background)',
        backgroundImage: found.previewCss,
      }}
    />
  );
}

/**
 * Pane veil over the wallpaper: preserves atmosphere on the Hero welcome stage
 * and gently transitions to solid page background while reading conversations.
 */
export function PaneVeil({
  active,
  reading,
}: {
  active: boolean;
  reading: boolean;
}) {
  if (!active) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-0 transition-opacity duration-200"
      style={{
        background: reading
          ? 'linear-gradient(to bottom, color-mix(in oklch, var(--background) 82%, transparent) 0%, var(--background) 220px, var(--background) 100%)'
          : 'linear-gradient(to bottom, color-mix(in oklch, var(--background) 52%, transparent) 0%, color-mix(in oklch, var(--background) 34%, transparent) 44%, color-mix(in oklch, var(--background) 78%, transparent) 84%, color-mix(in oklch, var(--background) 92%, transparent) 100%)',
        backdropFilter: reading ? 'blur(20px) saturate(160%)' : undefined,
        WebkitBackdropFilter: reading ? 'blur(20px) saturate(160%)' : undefined,
      }}
    />
  );
}
