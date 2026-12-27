export type TeXlinePlatform = 'windows' | 'macos' | 'ipados' | 'web';

export interface RemoteCompanionConfig {
  wsUrl: string;
  httpBase: string;
  token: string;
}

declare global {
  interface Window {
    __TEXLINE_APPEARANCE__?: 'system' | 'light' | 'dark';
    __TEXLINE_STORE__?: boolean;
    __TEXLINE_PLATFORM__?: TeXlinePlatform;
    __TEXLINE_REMOTE__?: RemoteCompanionConfig;
    __TEXLINE_NATIVE_GLASS__?: boolean;
    __texlineNativeReceive?: (msg: unknown) => void;
    webkit?: {
      messageHandlers?: {
        texline?: { postMessage: (msg: unknown) => void };
      };
    };
  }
}

export function detectPlatform(): TeXlinePlatform {
  if (typeof window === 'undefined') return 'web';
  if (window.__TEXLINE_PLATFORM__) return window.__TEXLINE_PLATFORM__;
  if (window.chrome?.webview) return 'windows';

  try {
    const qp = new URLSearchParams(window.location.search).get('platform');
    if (qp === 'macos' || qp === 'ipados' || qp === 'windows' || qp === 'web') return qp;
  } catch { /* ignore */ }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const plat = typeof navigator !== 'undefined' ? (navigator.platform || '') : '';
  const touchPts = typeof navigator !== 'undefined' ? (navigator.maxTouchPoints || 0) : 0;

  if (/iPad/i.test(ua) || (/Macintosh/i.test(ua) && touchPts > 1)) return 'ipados';
  if (/Mac/i.test(plat) || /Macintosh|Mac OS X/i.test(ua)) return 'macos';
  if (/Win/i.test(plat) || /Windows/i.test(ua)) return 'windows';
  return 'web';
}

export const CURRENT_PLATFORM: TeXlinePlatform = detectPlatform();
export const IS_WINDOWS = CURRENT_PLATFORM === 'windows';
export const IS_MACOS = CURRENT_PLATFORM === 'macos';
export const IS_IPADOS = CURRENT_PLATFORM === 'ipados';
export const IS_APPLE = IS_MACOS || IS_IPADOS;

export function isWebKitEngine(): boolean {
  if (typeof navigator === 'undefined') return false;
  if (IS_APPLE) return true;
  const ua = navigator.userAgent || '';
  return /AppleWebKit/i.test(ua) && !/Chrome|Chromium|Edg/i.test(ua);
}

export function getRemoteCompanionConfig(): RemoteCompanionConfig | null {
  if (typeof window === 'undefined') return null;
  if (window.__TEXLINE_REMOTE__?.wsUrl) return window.__TEXLINE_REMOTE__;
  try {
    const sp = new URLSearchParams(window.location.search);
    if (sp.get('mode') === 'pdf' && /^https?:$/.test(window.location.protocol)) {
      const key = new URLSearchParams(window.location.hash.slice(1)).get('key');
      if (key) return { wsUrl: window.location.origin.replace(/^http/, 'ws') + '/ws', httpBase: window.location.origin, token: key };
    }
    const wsUrl = sp.get('remoteWs') || '';
    const token = sp.get('token') || '';
    if (!wsUrl) return null;
    const httpBase = sp.get('remoteHttp') || wsUrl.replace(/^ws(s?):/i, 'http$1:').replace(/\/ws\/?$/i, '');
    return { wsUrl, httpBase, token };
  } catch {
    return null;
  }
}

export function applyPlatformDomClasses(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.classList.toggle('platform-windows', IS_WINDOWS);
  root.classList.toggle('platform-macos', IS_MACOS);
  root.classList.toggle('platform-ipados', IS_IPADOS);
  root.classList.toggle('platform-apple', IS_APPLE);
  root.classList.toggle('apple-webkit', isWebKitEngine());
  if (typeof window !== 'undefined' && window.__TEXLINE_NATIVE_GLASS__) {
    root.classList.add('apple-native-glass');
  }
}

export function formatShortcutForPlatform(shortcut: string, platform: TeXlinePlatform = CURRENT_PLATFORM): string {
  if (!shortcut || platform === 'windows' || platform === 'web') return shortcut;
  return shortcut
    .replace(/\bCtrl\+/g, '⌘')
    .replace(/\bShift\+/g, '⇧')
    .replace(/\bAlt\+/g, '⌥')
    .replace(/\bAlt\b/g, '⌥')
    .replace(/\bEnter\b/g, '↩')
    .replace(/\bBackspace\b/g, '⌫')
    .replace(/\bDelete\b/g, '⌦')
    .replace(/\bEsc\b/g, '⎋');
}

export function pathSep(platform: TeXlinePlatform = CURRENT_PLATFORM): '\\' | '/' {
  return platform === 'windows' ? '\\' : '/';
}

export function joinPlatformPath(base: string, ...parts: string[]): string {
  const sep = base.includes('\\') && !base.startsWith('/') ? '\\' : (base.startsWith('/') ? '/' : pathSep());
  let out = base.replace(/[\\/]+$/, '') || (base.startsWith('/') ? '/' : '');
  for (const part of parts) {
    const clean = part.replace(/^[\\/]+/, '').replace(/[\\/]+$/, '');
    if (!clean) continue;
    out += (out && !out.endsWith(sep) ? sep : '') + clean.replace(/[\\/]+/g, sep);
  }
  return out;
}

export function dirnamePath(filePath: string): string {
  if (!filePath) return '';
  const idx = Math.max(filePath.lastIndexOf('/'), filePath.lastIndexOf('\\'));
  if (idx < 0) return '';
  if (idx === 0) return '/';
  if (idx === 2 && /^[A-Za-z]:/.test(filePath)) return filePath.slice(0, 3);
  return filePath.slice(0, idx);
}

export function basenamePath(filePath: string): string {
  if (!filePath) return '';
  const clean = filePath.replace(/[\\/]+$/, '');
  const idx = Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\'));
  return idx >= 0 ? clean.slice(idx + 1) : clean;
}

export function normalizePathForCompare(filePath: string): string {
  // A POSIX project can live on case-sensitive APFS, including a paired Mac.
  if (filePath.startsWith('/') && !filePath.startsWith('//')) return filePath;
  return filePath.replace(/\\/g, '/').toLowerCase();
}

export function buildPdfResourceUrl(filePath: string, preview = false): string {
  const ts = Date.now();
  const remote = getRemoteCompanionConfig();
  if (remote) {
    const base = remote.httpBase.replace(/\/+$/, '');
    const tok = remote.token ? `&token=${encodeURIComponent(remote.token)}` : '';
    return `${base}/api/pdf?path=${encodeURIComponent(filePath)}&t=${ts}${tok}`;
  }
  if (IS_APPLE && typeof window !== 'undefined' && window.webkit?.messageHandlers?.texline) {
    return `texline-pdf://file?path=${encodeURIComponent(filePath)}&t=${ts}`;
  }
  return `https://texline.pdf/${preview ? 'preview' : 'file'}?path=${encodeURIComponent(filePath)}&t=${ts}`;
}

export function getMaxHydratedPdfPages(platform: TeXlinePlatform = CURRENT_PLATFORM): number {
  return platform === 'ipados' ? 6 : 16;
}
