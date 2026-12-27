import { bridge, DEFAULT_SETTINGS, type AppInitPayload } from '../../bridge/nativeBridge';
import { tr, setCurrentLang } from '../../ui/i18n';
import { applyAppearanceToDocument } from '../../ui/appearanceRuntime';
import { PaperMapController } from './controller';
import { installCompiledFigures } from './compiledFigure';
import type { Display, Incoming, MapFrame, Outgoing } from './companion';
import './mapWindow.css';

export async function bootMapWindow(init: AppInitPayload) {
  const settings = { ...DEFAULT_SETTINGS, ...init.settings };
  const app = document.getElementById('app')!;
  app.innerHTML = `<div id="shell" class="pm-window">
    <header class="chrome-top">
      <div id="titlebar-drag" class="titlebar-drag"><strong></strong><span></span></div>
      <div class="win-controls">
        <button class="win-btn" id="win-min"><svg viewBox="0 0 12 12"><path d="M2 6h8"/></svg></button>
        <button class="win-btn" id="win-max"><svg viewBox="0 0 12 12"><rect x="2" y="2" width="8" height="8" rx="1"/></svg></button>
        <button class="win-btn close" id="win-close"><svg viewBox="0 0 12 12"><path d="M2 2l8 8M10 2l-8 8"/></svg></button>
      </div>
    </header>
    <main><div id="editor-host" hidden></div><span class="pm-notice" role="status"></span></main>
    <div id="top-resize-strip"></div>
  </div>`;
  const shell = document.getElementById('shell')!;
  const heading = document.getElementById('titlebar-drag')!;
  const name = heading.querySelector('span')!;
  const min = document.getElementById('win-min')!;
  const max = document.getElementById('win-max')!;
  const exit = document.getElementById('win-close')!;
  const notice = shell.querySelector<HTMLElement>('.pm-notice')!;
  const send = (data: Incoming) => bridge.invoke('window.mapMessage', { payload: JSON.stringify(data) }).catch(() => null);
  const close = () => { void bridge.invoke('window.closeMap').catch(() => {}); };
  let controller: PaperMapController | undefined;
  let revision = 0, maximized = init.maximized, timer = 0, probe = false;
  let lang: 'en' | 'zh' = settings.language === 'en' ? 'en' : 'zh';
  let cursor = { file: '', line: 1, col: 0 }, compiled: Display | undefined;
  const release = installCompiledFigures(() => compiled);
  function theme() {
    setCurrentLang(lang);
    applyAppearanceToDocument(settings, shell);
    shell.classList.toggle('reduce-motion', !!settings.reduceMotion);
    document.title = heading.querySelector('strong')!.textContent = tr(lang, 'map.open');
    min.title = tr(lang, 'map.flow.minimize');
    max.title = tr(lang, maximized ? 'app.restore' : 'app.maximize');
    exit.title = tr(lang, 'map.flow.close');
    for (const el of [min, max, exit]) el.setAttribute('aria-label', el.title);
  }
  theme();
  min.onclick = () => void bridge.invoke('window.minimize');
  max.onclick = heading.ondblclick = () => void bridge.invoke('window.toggleMaximize');
  exit.onclick = close;
  heading.onmousedown = e => { if (!e.button && e.detail === 1) void bridge.invoke('window.startDrag'); };
  document.getElementById('top-resize-strip')!.onmousedown = e => {
    if (!e.button) void bridge.invoke('window.startResize', { edge: 'top' });
  };
  bridge.on('window.state', state => { maximized = !!state.maximized; theme(); });
  bridge.on('settings.updated', data => { Object.assign(settings, data); theme(); });
  const note = (text: string) => {
    window.clearTimeout(timer);
    notice.textContent = text;
    if (text) timer = window.setTimeout(() => { notice.textContent = ''; }, 3000);
  };
  const clear = () => {
    const old = controller;
    controller = undefined;
    old?.dispose();
    name.textContent = '';
    compiled = undefined;
  };
  function render(frame: MapFrame) {
    if (frame.revision <= revision) return;
    if (lang !== frame.lang) { clear(); lang = frame.lang; theme(); }
    const { graph, id, level } = frame;
    cursor = frame.cursor;
    compiled = frame.compiled;
    probe = !!frame.probe;
    revision = frame.revision;
    name.textContent = graph.rootPath.split(/[\\/]/).pop() ?? '';
    note('');
    if (!graph.nodes.length) { clear(); note(tr(lang, 'map.flow.empty')); return; }
    if (controller) { controller.updateGraph(graph, id, level); return; }
    const view = new PaperMapController(graph, {
      lang, companion: true, cursor: () => cursor, measure() {}, dismissPreview() {},
      onClose: () => { if (view === controller) close(); },
      refresh: async () => { throw Error('Use editor snapshot'); },
      onFail: () => note(tr(lang, 'map.unavailable')),
      reveal: async (node, type) => { await send({ type, id: node.id, revision }); },
      transfer: (node, level) => void send({ type: 'dock', id: node.id, level, revision }),
      tile: () => void send({ type: 'tile' }),
      changed: (node, level, pinned) => void send({ type: 'state', state: { id: node.id, level, revision, pinned } }),
    });
    controller = view;
    view.open(id, level ?? 'overview');
  }
  bridge.on('map.message', ev => {
    const msg: Outgoing = JSON.parse(ev.payload);
    switch (msg.type) {
      case 'snapshot': render(msg.frame); break;
      case 'cursor': cursor = msg.cursor; controller?.follow(); break;
      case 'dirty': compiled = undefined; controller?.markStale(); break;
      case 'dismiss': clear(); break;
      case 'unavailable': clear(); note(tr(lang, 'map.unavailable')); break;
      case 'notice': note(tr(lang, `map.flow.${msg.reason}`)); break;
      case 'probe':
        if (probe) shell.querySelector<HTMLButtonElement>('.paper-map button' + msg.selector)?.click();
        break;
    }
  });
  window.addEventListener('pagehide', () => { clearTimeout(timer); clear(); release(); }, { once: true });
  await send({ type: 'ready' });
}
