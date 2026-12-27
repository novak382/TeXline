import './styles/theme.css';
import { bridge, AppInitPayload } from './bridge/nativeBridge';

async function bootstrap(): Promise<void> {
  // Paint the native color before waiting for the host or loading an editor bundle.
  const appearance = window.__TEXLINE_APPEARANCE__;
  if (appearance) {
    const dark = appearance === 'dark' || (appearance === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.classList.toggle('theme-dark', dark);
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
  }
  const mode = new URLSearchParams(window.location.search).get('mode') || 'editor';
  const display = mode === 'pdf' && bridge.transport === 'remote-ws';
  const init = bridge.isNative ? await bridge.invoke<AppInitPayload>('app.init', display ? { display } : {}) : null;
  if (display) {
    document.documentElement.classList.add('companion-display');
    document.title = 'TeXline · PDF';
    bridge.on('remote.connectionState', (ev: {connected?: boolean}) => {
      if (ev.connected) window.location.reload();
      else document.title = 'TeXline · PDF · 已断开';
    });
  }
  if (init?.role === 'map') {
    const { bootMapWindow } = await import('./features/paperMap/mapWindow');
    await bootMapWindow(init);
  } else if (mode === 'pdf' || init?.role === 'pdf') {
    void import('./ui/liquidGlass').then((m) => m.initLiquidGlassMotion()).catch(() => {});
    const { PdfWindowApp } = await import('./ui/pdfWindow');
    const pdfApp = new PdfWindowApp();
    if (init) await pdfApp.boot(init);
  } else {
    const { bootEditorApp } = await import('./main');
    await bootEditorApp(init);
  }
}

void bootstrap();
