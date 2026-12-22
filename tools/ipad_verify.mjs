// Only substituted into the disposable copy by ipad_bench.py.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const channel = window.chrome.webview;
let next = 9100000;
const pending = new Map();
const rpc = (method, params = {}) => new Promise(resolve => {
  const id = next++;
  pending.set(id, resolve);
  channel.postMessage({id, method, params});
});
channel.addEventListener('message', e => {
  const m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
  if (pending.has(m.id)) { pending.get(m.id)(m.result); pending.delete(m.id); }
});

async function until(fn, label) {
  for (let i = 0; i < 200; i++) {
    if (await fn()) return;
    await sleep(100);
  }
  throw Error(label);
}
export async function runVerificationSuite(app, dir) {
  const report = {ok:false,ports:[],checks:[]};
  const path = name => dir + '\\' + name;
  const exists = async name => !!(await rpc('file.read', {path:path(name)}))?.content;
  const control = op => rpc('ipad.control', {op});
  const el = name => document.getElementById('ipr-' + name);
  const status = () => document.getElementById('status-ipad-btn');
  const hidden = () => getComputedStyle(status()).display === 'none';
  const open = () => app.getCommands().find(cmd => cmd.id === 'ipad-remote').run();
  const shortcut = () => window.dispatchEvent(new KeyboardEvent('keydown', {
    key:'i', ctrlKey:true, altKey:true, cancelable:true, bubbles:true,
  }));
  const dismiss = () => document.querySelector('#ipad-remote').closest('.workbench-box').querySelector('[data-close]').click();
  const idle = () => el('start') && !el('start').disabled && !el('start').hidden;
  const ready = async () => {
    await until(async () => (await control('status')).phase === 'ready', 'ready');
    const {uri} = await control('pair');
    if (!uri.startsWith('texline://pair?host=127.0.0.1&port=17921&token=')) throw Error('pair');
    if (report.ports.length < 2) {
      await rpc('debug.writeText', {path:path('pair_uri.txt'), text:uri});
    }
    report.ports.push(17921);
    return uri;
  };
  const saved = (file = path('cycle.tex'), host = '127.0.0.1') => rpc('ipad.control',{op:'status', file, host}).then(s => s.saved);
  async function stop() {
    el('stop').click();
    await until(idle, 'stop');
    if ((await control('pair')).uri || !hidden()) throw Error('secret or status');
    report.checks.push('stop');
  }
  try {
    if (!hidden()) throw Error('idle indicator');
    const state = await control('status');
    report.preferredAddress = state.preferredAddress;
    if (state.phase || state.hasPair) throw Error('unexpected prior state');
    shortcut();
    await until(idle, 'shortcut');
    if (el('more').open || el('host').value !== '127.0.0.1' || !el('stop').hidden) throw Error('idle controls');
    el('start').click();
    const original = await ready();
    await until(() => el('code')?.querySelector('img').naturalWidth > 100, 'automatic QR');
    if (!hidden()) throw Error('premature indicator');
    await rpc('debug.writeText',{path:path('scanned'),text:'ok'});
    await until(() => !hidden() && !el('host'), 'auto close');
    report.checks.push('shortcut','auto QR','connected status');
    await until(() => exists('watching'), 'watch');
    for (let i = 1; i <= 2; i++) {
      if (!(await app.compileCurrentFile(false))?.ok) throw Error('native compile');
      await until(() => exists('refresh' + i), 'refresh' + i);
      report.checks.push('refresh' + i);
    }
    status().click();
    await until(() => el('stop') && !el('stop').hidden, 'manage');
    await stop();
    if (!await saved() || await saved(path('other.tex')) || await saved(path('cycle.tex'),'127.0.0.2')) throw Error('scope');
    report.checks.push('per-file and host binding');
    dismiss();
    shortcut();
    if (await ready() !== original) throw Error('resume token');
    await until(() => !hidden() && !el('host'), 'quick resume');
    report.checks.push('one shortcut reconnect');
    status().click();
    await until(() => el('stop') && !el('stop').hidden, 'manage again');
    await until(() => exists('uploaded'), 'remote save, compile, reviews');
    await until(() => !el('only').hidden, 'native display');
    await until(async () => (await rpc('window.getBounds',{target:'pdf'}))?.open, 'pdf window');
    await until(() => exists('inverse'), 'native PDF forward and inverse');
    report.checks.push('reviews', 'dual window', 'sync');
    el('only').click();
    await until(() => exists('only'), 'PDF only');
    report.checks.push('PDF only');
    await rpc('window.focusEditor');
    app.getCommands().find(cmd => cmd.id === 'ipad-remote').run();
    await until(() => el('stop') && !el('stop').hidden, 'resume');
    await stop();
    el('more').open = true;
    el('forget').click();
    await until(async () => !(await control('status')).hasPair && idle() && el('forget').hidden, 'forget');
    if (await saved()) throw Error('not forgotten');
    el('once').click();
    if (await ready() === original) throw Error('session rotation');
    await until(() => el('code')?.querySelector('img').naturalWidth > 100, 'fresh QR');
    el('qr').click();
    if (!el('code').hidden || el('code').querySelector('img').hasAttribute('src')) throw Error('hide QR');
    if ((await control('status')).saved) throw Error('unexpected persist');
    report.checks.push('forget', 'temporary', 'QR hidden');
    report.ok = true;
  } catch (e) { report.error = e.message; report.note = el('note')?.textContent; }
  await rpc('debug.writeText',{path:path('result.json'), text:JSON.stringify(report)});
  await rpc('window.close');
}

if (location.search.includes('mode=pdf')) {
  // Exercise the PDF WebView's real host route once the first page is drawn.
  let file;
  channel.addEventListener('message', async e => {
    const m = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
    if (m.event === 'pdf.load') file = m.data.pdfPath;
    if (m.result?.activePdfPath) file = m.result.activePdfPath;
    const box = m.event === 'pdf.highlightSync' ? m.data : m.result?.pendingForwardSync;
    if (!box || !file) return;
    await until(() => Array.from(document.querySelectorAll('canvas')).some(c => c.width > 300 && c.height > 300), 'canvas');
    await rpc('synctex.inverse',{pdfPath:file,page:box.page,x:box.x,y:box.y});
  });
}
