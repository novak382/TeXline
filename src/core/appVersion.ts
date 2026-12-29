declare const __APP_VERSION__: string | undefined;
declare const __BUILD_ID__: string | undefined;
export const BUILD_ID = typeof __BUILD_ID__ === 'string' ? __BUILD_ID__ : '';

/**
 * Single source of truth for the TeXline application version on the frontend.
 * Injected at build time from `package.json` via Vite `define.__APP_VERSION__`.
 */
export const APP_VERSION: string =
  typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim().length > 0
    ? __APP_VERSION__.trim()
    : (((globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.npm_package_version) || '0.0.0-dev');
