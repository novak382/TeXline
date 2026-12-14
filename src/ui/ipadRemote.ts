import { IS_MACOS } from '../bridge/platform';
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
  const t = (zh: string, english: string) => en ? english : zh;
  const control = (op: string, params = {}) => bridge.invoke<State>('ipad.control', { op, ...params });
  const errors: Record<string, string> = {
    access: t('请授权文稿所在的项目文件夹', 'Allow access to the project folder'),
    node: IS_MACOS ? t('请安装 Node.js 24 或更高版本', 'Install Node.js 24 or later') : t('请使用内置运行时的完整包，或安装 Node.js 24 及以上版本', 'Use the full ZIP or install Node.js 24 or later'),
    missing: t('缺少联动组件，请检查 apple/companion 目录', 'Check the app’s apple/companion folder'),
    network: t('网络已变化，请在更多选项中选择地址', 'Choose an available address under More Options'),
    file: t('请选择已保存的 TeX 或 PDF 文件', 'Choose a saved TeX or PDF file'),
    folder: IS_MACOS ? t('请选择独立的项目文件夹，避开主目录和符号链接', 'Select a project folder outside symlinks and home roots') : t('请选择独立的项目文件夹，避开盘符根目录和目录联接', 'Use a project folder outside drive roots and junctions'),
    port: t('请先停止其他联动会话', 'Stop the other sharing session first'),
    expired: t('配对已失效，请重新扫码', 'Pair again to reconnect'),
    forget: t('未能删除已保存的配对', 'Could not remove pairing'),
    failed: t('联动中断，请检查网络和 Node.js 24', 'Check the network and Node.js 24'),
  };
  let file = initial, saved = false, generation = 0, version = 0, connecting = false;
  const { box, close } = createModalShell({
    title: t('iOS 联动', 'iOS Remote'), width: 416,
    onClose: () => { version++; clearCode(); unsubscribe(); },
    bodyHtml: `<div id="ipad-remote">
      <div id="ipr-file"></div>
      <div id="ipr-config">
        <div class="ipr-muted" id="ipr-folder"></div>
        <div id="ipr-scope">${t('配对后可读写此文件夹并编译，明文连接仅限可信网络','Pairing allows edits and compilation in this folder. Use a trusted network only, traffic is unencrypted.')}</div>
        <div id="ipr-cache" hidden>${t('私有缓存项目需发布 PDF 才能刷新','Publish cached PDFs to refresh on iOS')}</div>
        <details id="ipr-more">
          <summary>${t('更多选项','More Options')}</summary>
          <div class="ipr-row"><button class="btn-subtle" id="ipr-pick">${t('换文件','Choose File')}</button>
            <select class="settings-select" id="ipr-host" aria-label="${t('网络地址','Network address')}"></select>
          </div>
          <div class="ipr-row"><button class="btn-subtle" id="ipr-once">${t('仅本次共享','Share Once')}</button>
            <button class="btn-subtle" id="ipr-forget" hidden>${t('忘记上次配对','Forget Pairing')}</button></div>
        </details>
      </div>
      <div id="ipr-pair" hidden>
        <strong id="ipr-count"></strong>
        <div id="ipr-code" hidden><img alt="Pair QR" draggable="false"></div>
        <div id="ipr-hint" class="ipr-muted"></div>
        <div class="ipr-row" id="ipr-links">
          <button class="btn-subtle" id="ipr-qr"></button>
          <button class="btn-subtle" id="ipr-copy">${t('复制配对链接','Copy Pairing Link')}</button>
        </div>
        <input id="ipr-link" aria-label="Pair URI" readonly hidden>
      </div>
      <div role="status" id="ipr-note" hidden></div>
    </div>`,
    footerHtml: `<button class="btn-subtle" data-close>${t('关闭','Close')}</button>
      <button class="btn-subtle" id="ipr-stop" hidden>${t('停止共享','Stop Sharing')}</button>
      <button class="btn-save" id="ipr-only" hidden>${t('仅显示 PDF','PDF Only')}</button>
      <button class="btn-save" id="ipr-start" disabled>${t('连接 iOS 设备','Connect iOS device')}</button>`,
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
    get('qr').textContent = t('重新扫码','Show QR Code');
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
    get('count').textContent = t('用 TeXline Remote 扫码','Scan with TeXline Remote');
    get('qr').textContent = t('隐藏二维码','Hide QR Code');
  }
  function fileInfo() {
    const slash = Math.max(file.lastIndexOf('\\'), file.lastIndexOf('/'));
    get('file').textContent = file.slice(slash + 1) || t('选择要共享的文稿','Choose a document');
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
    note(s.saveFailed ? t('未能记住配对，本次仍可使用','Connected for this session only') :
      s.phase === 'starting' ? t('正在连接','Connecting') : '');
    if (s.phase !== 'ready') return;
    get('count').textContent = s.clients ? t('已连接','Connected') : t('等待设备连接','Waiting for device');
    get('hint').textContent = s.clients ? t('在 TeXline Remote 中打开文稿','Open your document in TeXline Remote') :
      s.saved ? t('打开 TeXline Remote，未连接时可重新扫码','Open TeXline Remote or scan again') :
      t('在 TeXline Remote 中点「连接」','Tap Connect in TeXline Remote');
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
      host.replaceChildren(...s.hosts.map(ip => new Option(ip === '127.0.0.1' ? t('仅本机测试','Local test only') : ip, ip)));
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
    note(s.error ? errors[s.error] || errors.failed : localOnly ? t('仅本机测试，连接局域网后可配对','Local test only, join a LAN to pair') : '');
    start.textContent = !valid ? t('选择文件','Choose File') : saved ? t('重新连接','Reconnect') : t('配对并记住','Pair & Remember');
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
    if (dirty(file)) return note(t('请先保存本机改动','Save local edits first'));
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
    else { clearCode(); get('count').textContent = t('等待设备连接','Waiting for device'); }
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
    try { await navigator.clipboard.writeText(uri); note(t('配对链接已复制','Pairing link copied')); }
    catch { link.value = uri; link.hidden = false; link.select(); note(IS_MACOS ? t('按 ⌘C 复制链接','Press ⌘C to copy') : t('按 Ctrl+C 复制链接','Press Ctrl+C to copy')); }
  };
  const status = await control('status');
  if (version || !box.isConnected) return;
  if (status.phase) active(status); else await idle(status, quick);
}
