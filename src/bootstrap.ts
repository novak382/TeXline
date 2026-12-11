import './styles/theme.css';
import { bridge, AppInitPayload } from './bridge/nativeBridge';

async function bootstrap(): Promise<void> {
  const mode = new URLSearchParams(window.location.search).get('mode') || 'editor';
  const init = bridge.isNative ? await bridge.invoke<AppInitPayload>('app.init') : null;
  if (mode === 'pdf' || init?.role === 'pdf') {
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
