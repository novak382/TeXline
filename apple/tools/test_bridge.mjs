// Run the production bridge without launching a browser or accessing any user profile.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function moduleUrl(file, imports = {}) {
  const source = fs.readFileSync(new URL('../../src/bridge/' + file, import.meta.url), 'utf8');
  let { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
  });
  for (const [specifier, url] of Object.entries(imports)) outputText = outputText.replace(specifier, url);
  return 'data:text/javascript;base64,' + Buffer.from(outputText).toString('base64');
}

const sockets = [];
let reconnect;
class Socket extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 0;
  sent = [];
  constructor() { super(); sockets.push(this); }
  send(data) { this.sent.push(JSON.parse(data)); }
  open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
}

globalThis.WebSocket = Socket;
globalThis.window = {
  __TEXLINE_PLATFORM__: 'ipados',
  __TEXLINE_REMOTE__: { wsUrl: 'ws://localhost/ws', httpBase: 'http://localhost', token: 'test' },
  setTimeout: fn => { reconnect = fn; return 1; },
  clearTimeout: () => {},
};
const platform = moduleUrl('platform.ts');
const { normalizePathForCompare, joinPlatformPath, buildPdfResourceUrl, formatShortcutForPlatform } = await import(platform);
assert.notEqual(normalizePathForCompare('/文稿/A.tex'), normalizePathForCompare('/文稿/a.tex'));
assert.equal(normalizePathForCompare('D:\\Doc\\A.tex'), normalizePathForCompare('D:/doc/a.tex'));
assert.equal(joinPlatformPath('/', 'dir', 'paper.tex'), '/dir/paper.tex');
assert.equal(joinPlatformPath('/Users/test', 'a\\b.tex'), '/Users/test/a/b.tex');
assert.equal(joinPlatformPath('C:\\test', 'a/b.tex'), 'C:\\test\\a\\b.tex');
assert.equal(formatShortcutForPlatform('Ctrl+Shift+S'), '⌘⇧S');
const pdf = new URL(buildPdfResourceUrl('/稿件/a+b.pdf'));
assert.equal(pdf.searchParams.get('path'), '/稿件/a+b.pdf');
assert.equal(pdf.searchParams.get('token'), 'test');

const i18n = moduleUrl('../ui/i18n.ts', {
  './locales/zh-CN': moduleUrl('../ui/locales/zh-CN.ts'),
  './locales/en': moduleUrl('../ui/locales/en.ts'),
});
const { bridge, NativeBridge } = await import(moduleUrl('nativeBridge.ts', {
  './platform': platform, '../ui/i18n': i18n, '../core/settingsSchema': moduleUrl('../core/settingsSchema.ts'),
}));
const init = bridge.invoke('app.init');
assert.equal(sockets[0].sent.length, 0);
sockets[0].open();
assert.equal(sockets[0].sent[0].id, 1);
sockets[0].dispatchEvent(new MessageEvent('message', { data: '{"id":1,"result":{"role":"editor"}}' }));
assert.equal((await init).role, 'editor');
const inflight = bridge.invoke('file.write', { content: 'first' });
sockets[0].close();
await assert.rejects(inflight, /disconnected/);
await assert.rejects(bridge.invoke('file.write', { content: 'offline' }), /disconnected/);
reconnect();
await assert.rejects(bridge.invoke('file.write', { content: 'connecting' }), /disconnected/);
sockets[1].open();
assert.deepEqual(sockets[1].sent, []);

delete window.__TEXLINE_REMOTE__;
window.webkit = { messageHandlers: { texline: { postMessage: m => {
  window.__texlineNativeReceive({ id: m.id, result: m.method });
} } } };
const native = new NativeBridge();
assert.equal(native.transport, 'webkit');
assert.equal(await native.invoke('app.init'), 'app.init');
assert.equal(new URL(buildPdfResourceUrl('/test.pdf')).protocol, 'texline-pdf:');
console.log('PASS: desktop paths, shortcuts, PDF URLs, WebKit request 1 and no save replay after reconnect');
