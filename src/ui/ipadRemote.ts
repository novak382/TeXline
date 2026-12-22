import { IS_MACOS } from '../bridge/platform';
import { tr } from './i18n';
import { bridge } from '../bridge/nativeBridge';
import { createModalShell, qs } from './dom';

interface State {
  phase?: 'starting' | 'ready';
  hosts?: string[];
  file?: string;
  host?: string;
  clients?: number;
  pdf?: string;
  saved?: boolean;
  saveFailed?: boolean;
  hasPair?: boolean;
  error?: string;
}

export async function openIpadRemote(en: boolean, initial: string, privateCache: boolean,
  dirty: (path: string) => boolean, quick = false) {
  if (document.getElementById('ipad-remote')) return;
  const control = (op: string, params = {}) => bridge.invoke<State>('ipad.control', { op, ...params });
  const errors: Record<string, string> = {
    access: tr(en ? 'en' : 'zh', 'ipad.allowAccessToThe'),
    node: IS_MACOS ? tr(en ? 'en' : 'zh', 'ipad.installNodeJs24') : tr(en ? 'en' : 'zh', 'ipad.reinstallTexlineToRestore'),
    missing: tr(en ? 'en' : 'zh', 'ipad.checkTheAppS'),
    network: tr(en ? 'en' : 'zh', 'ipad.chooseAnAvailableAddress'),
    file: tr(en ? 'en' : 'zh', 'ipad.chooseASavedTex'),
    folder: IS_MACOS ? tr(en ? 'en' : 'zh', 'ipad.selectAProjectFolder') : tr(en ? 'en' : 'zh', 'ipad.useAProjectFolder'),
    port: tr(en ? 'en' : 'zh', 'ipad.stopTheOtherSharing'),
    expired: tr(en ? 'en' : 'zh', 'ipad.pairAgainToReconnect'),
    forget: tr(en ? 'en' : 'zh', 'ipad.couldNotRemovePairing'),
    failed: tr(en ? 'en' : 'zh', 'ipad.checkTheNetworkAnd'),
  };
  let file = initial, saved = false, generation = 0, version = 0, connecting = false;
  const { box, close } = createModalShell({
    title: tr(en ? 'en' : 'zh', 'app.iosRemote2'), width: 416,
    onClose: () => { version++; clearCode(); unsubscribe(); },
    bodyHtml: `<div id="ipad-remote">
      <div id="ipr-file"></div>
      <div id="ipr-config">
        <div class="ipr-muted" id="ipr-folder"></div>
        <div id="ipr-scope">${tr(en ? 'en' : 'zh', 'ipad.pairingAllowsEditsAnd')}</div>
        <div id="ipr-cache" hidden>${tr(en ? 'en' : 'zh', 'ipad.publishCachedPdfsTo')}</div>
        <details id="ipr-more">
          <summary>${tr(en ? 'en' : 'zh', 'ipad.moreOptions')}</summary>
          <div class="ipr-row"><button class="btn-subtle" id="ipr-pick">${tr(en ? 'en' : 'zh', 'ipad.chooseFile')}</button>
            <select class="settings-select" id="ipr-host" aria-label="${tr(en ? 'en' : 'zh', 'ipad.networkAddress')}"></select>
          </div>
          <div class="ipr-row"><button class="btn-subtle" id="ipr-once">${tr(en ? 'en' : 'zh', 'ipad.shareOnce')}</button>
            <button class="btn-subtle" id="ipr-forget" hidden>${tr(en ? 'en' : 'zh', 'ipad.forgetPairing')}</button></div>
        </details>
      </div>
      <div id="ipr-pair" hidden>
        <strong id="ipr-count"></strong>
        <div id="ipr-code" hidden><img alt="Pair QR" draggable="false"></div>
        <div id="ipr-hint" class="ipr-muted"></div>
        <div class="ipr-row" id="ipr-links">
          <button class="btn-subtle" id="ipr-qr"></button>
          <button class="btn-subtle" id="ipr-copy">${tr(en ? 'en' : 'zh', 'ipad.copyPairingLink')}</button>
        </div>
        <input id="ipr-link" aria-label="Pair URI" readonly hidden>
      </div>
      <div role="status" id="ipr-note" hidden></div>
    </div>`,
    footerHtml: `<button class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'diagClose')}</button>
      <button class="btn-subtle" id="ipr-stop" hidden>${tr(en ? 'en' : 'zh', 'ipad.stopSharing')}</button>
      <button class="btn-save" id="ipr-only" hidden>${tr(en ? 'en' : 'zh', 'ipad.pdfOnly')}</button>
      <button class="btn-save" id="ipr-start" disabled>${tr(en ? 'en' : 'zh', 'ipad.connectIosDevice')}</button>`,
  });
  box.classList.add('ipad-remote-dialog');
  const get = <T extends HTMLElement = HTMLElement>(key: string) => qs<T>(box, '#ipr-' + key);
  const host = get<HTMLSelectElement>('host'), link = get<HTMLInputElement>('link');
  const start = get<HTMLButtonElement>('start'), once = get<HTMLButtonElement>('once');
  const image = qs<HTMLImageElement>(box, '#ipr-code img');
  const note = (msg: string) => { get('note').hidden = !msg; get('note').textContent = msg; };
  const pair = () => bridge.invoke<{uri: string}>('ipad.control', { op: 'pair' });
  function clearCode() {
    generation++;
    get('code').hidden = link.hidden = true;
    image.removeAttribute('src');
    link.value = '';
    get('qr').textContent = tr(en ? 'en' : 'zh', 'ipad.showQrCode');
  }
  async function showCode() {
    const request = ++generation;
    const [{ default: qrcode }, { uri }] = await Promise.all([import('qrcode-generator'), pair()]);
    if (!uri || !box.isConnected || request !== generation) return;
    const qr = qrcode(0, 'M');
    qr.addData(uri);
    qr.make();
    image.src = qr.createDataURL(5, 20);
    get('code').hidden = false;
    get('count').textContent = tr(en ? 'en' : 'zh', 'ipad.scanWithTexlineRemote');
    get('qr').textContent = tr(en ? 'en' : 'zh', 'ipad.hideQrCode');
  }
  function fileInfo() {
    const slash = Math.max(file.lastIndexOf('\\'), file.lastIndexOf('/'));
    get('file').textContent = file.slice(slash + 1) || tr(en ? 'en' : 'zh', 'ipad.chooseADocument');
    get('folder').textContent = file.slice(0, Math.max(slash, 0));
    get('cache').hidden = !privateCache || file !== initial;
  }
  function active(s: State) {
    file = s.file || file;
    fileInfo();
    start.hidden = get('config').hidden = true;
    get('stop').hidden = false;
    get('pair').hidden = s.phase !== 'ready';
    get('links').hidden = !!s.clients;
    get('only').hidden = !(s.clients && s.pdf);
    note(s.saveFailed ? tr(en ? 'en' : 'zh', 'ipad.connectedForThisSession') :
      s.phase === 'starting' ? tr(en ? 'en' : 'zh', 'ipad.connecting') : '');
    if (s.phase !== 'ready') return;
    get('count').textContent = s.clients ? tr(en ? 'en' : 'zh', 'agent.connected') : tr(en ? 'en' : 'zh', 'ipad.waitingForDevice');
    get('hint').textContent = s.clients ? tr(en ? 'en' : 'zh', 'ipad.openYourDocumentIn') :
      s.saved ? tr(en ? 'en' : 'zh', 'ipad.openTexlineRemoteOr') :
      tr(en ? 'en' : 'zh', 'ipad.tapConnectInTexline');
    if (s.clients) {
      clearCode();
      if (connecting && !s.saveFailed) { connecting = false; close(); }
    } else if (!s.saved && connecting && !image.hasAttribute('src')) {
      void showCode();
    }
  }
  async function idle(s: State, auto = false) {
    const seq = ++version;
    connecting = false;
    if (!box.isConnected) return;
    clearCode();
    if (s.hosts) {
      const previous = host.value;
      host.replaceChildren(...s.hosts.map(ip => new Option(ip === '127.0.0.1' ? tr(en ? 'en' : 'zh', 'ipad.localTestOnly') : ip, ip)));
      if (s.hosts.includes(previous)) host.value = previous;
    }
    get('pair').hidden = get('only').hidden = get('stop').hidden = true;
    start.hidden = get('config').hidden = false;
    start.disabled = once.disabled = true;
    fileInfo();
    const check = await control('status', { file, host: host.value });
    if (seq !== version || !box.isConnected) return;
    if (check.phase) return active(check);
    saved = !!check.saved;
    get('forget').hidden = !check.hasPair;
    const valid = /\.(tex|pdf)$/i.test(file);
    const localOnly = host.value === '127.0.0.1' && host.options.length === 1;
    note(s.error ? errors[s.error] || errors.failed : localOnly ? tr(en ? 'en' : 'zh', 'ipad.localTestOnlyJoin') : '');
    start.textContent = !valid ? tr(en ? 'en' : 'zh', 'ipad.chooseFile2') : saved ? tr(en ? 'en' : 'zh', 'ipad.reconnect') : tr(en ? 'en' : 'zh', 'ipad.pairRemember');
    start.disabled = !host.value;
    once.disabled = !valid || !host.value;
    if (auto && valid && saved && !s.error) await connect(true);
  }
  async function choose() {
    const res = await bridge.invoke<{path: string}>('file.openDialog', { ipad: true });
    if (res.path) { file = res.path; await idle({}); }
  }
  async function connect(remember: boolean) {
    if (connecting || start.disabled) return;
    if (!/\.(tex|pdf)$/i.test(file)) return choose();
    if (dirty(file)) return note(tr(en ? 'en' : 'zh', 'ipad.saveLocalEditsFirst'));
    connecting = true;
    start.disabled = once.disabled = true;
    const seq = ++version;
    const s = await control('start', { file, host: host.value, display: /\.tex$/i.test(file), remember, resume: remember && saved });
    if (seq !== version || !box.isConnected) return;
    if (s.phase) active(s); else await idle(s);
  }
  const unsubscribe = bridge.on('ipad.state', (s: State) => {
    version++;
    if (s.phase) active(s); else if (s.error) void control('status').then(idleState => idle({ ...idleState, error: s.error }));
  });
  get('qr').onclick = () => {
    if (get('code').hidden) void showCode();
    else { clearCode(); get('count').textContent = tr(en ? 'en' : 'zh', 'ipad.waitingForDevice'); }
  };
  host.onchange = () => void idle({});
  get('pick').onclick = choose;
  start.onclick = () => connect(true);
  once.onclick = () => connect(false);
  get('forget').onclick = async () => idle(await control('forget'));
  get('stop').onclick = async () => idle(await control('stop'));
  get('only').onclick = () => { close(); void control('only'); };
  get('copy').onclick = async () => {
    const seq = generation;
    const { uri } = await pair();
    if (!uri || !box.isConnected || seq !== generation) return;
    try { await navigator.clipboard.writeText(uri); note(tr(en ? 'en' : 'zh', 'ipad.pairingLinkCopied')); }
    catch { link.value = uri; link.hidden = false; link.select(); note(IS_MACOS ? tr(en ? 'en' : 'zh', 'ipad.pressCToCopy') : tr(en ? 'en' : 'zh', 'ipad.pressCtrlCTo')); }
  };
  const status = await control('status');
  if (version || !box.isConnected) return;
  if (status.phase) active(status); else await idle(status, quick);
}
