import './askCodex.css';
import { monoIcon } from '../ui/icons';
import { syncLiquidGlassElement, detachLiquidGlassElement } from '../ui/liquidGlass';
import { tr } from '../ui/i18n';

interface AskOptions {
  name: string;
  page: number;
  text?: string;
  png?: Blob;
  t: (key: string) => string;
  closed: () => void;
}

const partSize = 192 * 1024;
const maxBytes = 8 * 1024 * 1024;
function encode(bytes: Uint8Array): string {
  let plain = '';
  for (let i = 0; i < bytes.length; i += 8192)
    plain += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(plain);
}

export function openCodex({ name, page, text = '', png, t, closed }: AskOptions): () => void {
  const win = window.chrome?.webview as (EventTarget & { postMessage(message: string): void }) | undefined;
  const local = (k: string) => t('readerAsk.' + k);
  const tooBig = png ? png.size > maxBytes || png.size < 33 || png.type !== 'image/png'
    : text.length > 65536 || new TextEncoder().encode(text).length > 65536;
  const dlg = document.createElement('dialog');
  const previously = document.activeElement;
  dlg.id = 'reader-ask';
  dlg.className = 'reader-ask-dialog pdf-sel-pill visible';
  dlg.classList.toggle('night', !!document.querySelector('#reader.night'));
  dlg.setAttribute('aria-labelledby', 'reader-ask-heading');
  dlg.setAttribute('aria-describedby', 'reader-ask-summary');
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, content?: string) => {
    const el = document.createElement(tag);
    if (content) el.textContent = content;
    parent.append(el);
    return el;
  };
  function button(parent: HTMLElement, action: string, title: string) {
    const el = make('button', parent, title);
    el.type = 'button';
    el.dataset.ask = action;
    el.title = title;
    el.setAttribute('aria-label', title);
    return el;
  }
  const head = make('header', dlg);
  make('span', head, String(page) + '_');
  make('strong', head, local('title')).id = 'reader-ask-heading';
  const label = make('bdi', head, name);
  label.title = name;
  const close = button(head, 'close', t('reader.close'));
  close.innerHTML = monoIcon('close');

  const preview = make('section', dlg);
  let previewUrl = '';
  if (png) {
    const img = make('img', preview);
    if (png.type === 'image/png') {
      previewUrl = URL.createObjectURL(png);
      img.src = previewUrl;
    }
    img.alt = local('preview');
  } else {
    const excerpt = make('p', preview, tooBig ? text.slice(0, 4096) + '…' : text);
    excerpt.dir = 'auto';
  }
  const prompt = make('textarea', dlg);
  prompt.rows = 2;
  prompt.maxLength = 3000;
  prompt.dataset.ask = 'question';
  prompt.dir = 'auto';
  prompt.value = local(png ? 'explainImage' : 'question');
  prompt.placeholder = local('placeholder');
  prompt.setAttribute('aria-label', prompt.placeholder);
  const answer = make('article', dlg);
  answer.hidden = true;
  answer.dir = 'auto';
  answer.tabIndex = 0;
  const disclosure = local(tooBig ? 'limit' : png ? 'photo' : 'caption');
  make('div', dlg, disclosure).id = 'reader-ask-summary';
  const summary = make('output', dlg);
  summary.setAttribute('role', 'status');
  const actions = make('footer', dlg);
  const copy = button(actions, 'copy', local('copy'));
  const copyAnswer = button(actions, 'copyAnswer', local('copyAnswer'));
  copyAnswer.hidden = true;
  const cancel = button(actions, 'cancel', local('cancel'));
  const send = button(actions, 'send', local('send'));
  const empty = () => !prompt.value.trim() || tooBig || (!png && !text.trim());
  let id = '', at = 0, disposed = false, timer = 0;
  function phase(message = '') {
    summary.textContent = message;
    cancel.hidden = !id;
    send.hidden = !!id;
    send.disabled = empty();
    prompt.readOnly = !!id;
    answer.hidden = !answer.textContent;
    copyAnswer.hidden = answer.hidden;
    dlg.classList.toggle('waiting', !!id);
  }
  function end(message: string) {
    window.clearTimeout(timer);
    id = '';
    phase(message);
  }
  function cancelRequest(message = local('cancelled')) {
    const old = id;
    end(message);
    if (old) {
      try { win?.postMessage('ask:' + JSON.stringify({id:old, op:'cancel'})); }
      catch { /* host is closing */ }
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelRequest();
    win?.removeEventListener?.('message', onMessage);
    window.removeEventListener('pagehide', dispose);
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    dlg.close();
    dlg.remove();
    detachLiquidGlassElement(dlg);
    if (previously instanceof HTMLElement && previously.isConnected) previously.focus({preventScroll:true});
    closed();
  }
  const post = (payload: object) => win!.postMessage('ask:' + JSON.stringify({id,...payload}));
  async function step() {
    const token = id;
    try {
      if (png && at < png.size) {
        const end = Math.min(at + partSize, png.size);
        const bytes = new Uint8Array(await png.slice(at,end).arrayBuffer());
        if (token !== id || disposed) return;
        at = end;
        post({op:'chunk',data:encode(bytes)});
      } else post({op:'send'});
    } catch {
      if (token === id) cancelRequest(local('failed'));
    }
  }
  function onMessage(e: Event) {
    const msg = (e as MessageEvent).data;
    if (disposed || !id || msg?.reader !== 'answer' || msg.id !== id) return;
    if (msg.status === 'next') { void step(); return; }
    if (msg.status === 'ok' && typeof msg.answer === 'string' && msg.answer.trim()) {
      answer.textContent = msg.answer;
      end('');
      answer.scrollTop = 0;
      answer.focus({preventScroll:true});
    } else end(local(['busy','timeout','limit','unavailable'].includes(msg.status) ? msg.status : 'failed'));
  }
  send.onclick = (e) => {
    if (!e.isTrusted || id || disposed || empty()) return;
    if (!win) { phase(local('unavailable')); return; }
    id = crypto.randomUUID();
    at = 0;
    answer.textContent = '';
    phase(local('wait'));
    cancel.focus({preventScroll:true});
    timer = window.setTimeout(() => cancelRequest(local('timeout')), 165000);
    try {
      // Metadata is displayed locally only. Neither the source path nor file
      // name is passed to the CLI, even when a citation accompanies copying.
      post({op:'begin', question:prompt.value.trim(), bytes:png?.size ?? 0, text:png ? '' : text});
    } catch { cancelRequest(local('failed')); }
  };
  function copyToClipboard(action: () => Promise<void>) {
    const handle = (key:string) => {
      if (!id && !disposed) summary.textContent = t(key);
    };
    try { action().then(() => handle('readerWeb.copied'), () => handle('readerWeb.clipboardFailed')); }
    catch { handle('readerWeb.clipboardFailed'); }
  }
  copy.onclick = () => copyToClipboard(() => {
    if (png) return navigator.clipboard.write([new ClipboardItem({'image/png':png})]);
    const cite = tr(document.documentElement.lang.startsWith('en') ? 'en' : 'zh',
      'readerWeb.reference', {name,pages:String(page)});
    return navigator.clipboard.writeText(text + '\n\n' + cite);
  });
  copyAnswer.onclick = () => copyToClipboard(() => navigator.clipboard.writeText(answer.textContent ?? ''));
  prompt.oninput = () => phase();
  cancel.onclick = () => { cancelRequest(); prompt.focus(); };
  close.onclick = dispose;
  dlg.oncancel = (ev) => { ev.preventDefault(); if (id) cancelRequest(); else dispose(); };
  dlg.onkeydown = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape' && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (id) { cancelRequest(); prompt.focus(); }
      else dispose();
    }
  };
  dlg.onkeyup = e => e.stopPropagation();
  phase();
  document.body.append(dlg);
  win?.addEventListener('message', onMessage);
  window.addEventListener('pagehide', dispose);
  dlg.showModal();
  prompt.focus({preventScroll:true});
  prompt.select();
  syncLiquidGlassElement(dlg);
  return dispose;
}
