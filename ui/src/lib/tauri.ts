export function isTauriRuntime(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(window.__TAURI_INTERNALS__ || window.__TAURI__);
}

export function isMacDesktop(): boolean {
  if (typeof navigator === 'undefined') return true;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
}

export async function tauriInvoke<T = unknown>(
  cmd: string,
  args?: Record<string, unknown>
): Promise<T> {
  if (typeof window === 'undefined') {
    throw new Error('Window unavailable');
  }
  if (window.__TAURI__?.core?.invoke) {
    return window.__TAURI__.core.invoke<T>(cmd, args);
  }
  if (window.__TAURI_INTERNALS__?.invoke) {
    return window.__TAURI_INTERNALS__.invoke<T>(cmd, args);
  }
  throw new Error('Tauri runtime not available');
}

export async function tauriListen<T = unknown>(
  eventName: string,
  callback: (payload: T) => void
): Promise<() => void> {
  if (typeof window !== 'undefined' && window.__TAURI__?.event?.listen) {
    return window.__TAURI__.event.listen<T>(eventName, (evt) => {
      callback(evt.payload);
    });
  }
  return () => {};
}

export async function pickNativeFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  try {
    const result = await tauriInvoke<string | { path?: string } | null>('pick_folder');
    if (!result) return null;
    if (typeof result === 'string') return result.trim() || null;
    if (typeof result === 'object' && typeof result.path === 'string') {
      return result.path.trim() || null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fetchTauriDaemonInfo(): Promise<{
  url: string;
  healthy: boolean;
} | null> {
  if (!isTauriRuntime()) return null;
  try {
    const info = await tauriInvoke<{ url?: string; healthy?: boolean }>('daemon_info');
    if (info && typeof info.url === 'string') {
      return { url: info.url, healthy: Boolean(info.healthy) };
    }
    return null;
  } catch {
    return null;
  }
}
