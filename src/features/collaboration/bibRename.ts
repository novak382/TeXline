import { isolateHistory, undo } from '@codemirror/commands';
import { Transaction, type Text } from '@codemirror/state';
import { bridge } from '../../bridge/nativeBridge';
import { dirnamePath, IS_WINDOWS, IS_MACOS } from '../../bridge/platform';
import type { OpenBuffer } from '../../main';
import type { EditorBufferSnapshot, LatexEditorController } from '../../editor/latexEditor';
import { reviewStateField } from '../../editor/reviewExtension';
import { createModalShell, escHtml, qs } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { checkKey, planBibRename, RenameBlocked, slashPath, verifyRenamedSource, type RenamePlan } from './bibRenamePlan';

interface RenameHost {
  root: string;
  active: string;
  buffers: OpenBuffer[];
  editor: LatexEditorController;
  current(): boolean;
  currentSha(): string;
  create(): OpenBuffer;
  stage(tabs: Prepared[], removed: OpenBuffer[]): void;
}
interface Source {
  path: string;
  sha256: string;
  bom: boolean;
  mtime: number;
  buffer?: OpenBuffer;
  doc?: Text;
  version?: number;
}
interface Prepared {
  buffer: OpenBuffer;
  fresh: boolean;
  before: EditorBufferSnapshot;
  tx: Transaction;
}

const normalized = (s: string) => s.replace(/\r\n?/g, '\n');
const local = (s: string) => IS_WINDOWS ? s.replace(/\//g, '\\') : s;
function fileError(err: unknown, dir: string) {
  if (!(err instanceof RenameBlocked)) return t('bib.rename.unreadable');
  const message = t(`bib.rename.${err.reason}`);
  if (!err.filePath) return message;
  const name = err.filePath.slice(dir.length).replace(/^\//, '');
  return message + ' · ' + name + (err.line ? ':' + err.line + ':' + err.column : '');
}

async function readSource(file: string, dir: string) {
  const data = await bridge.invoke<{ ok?: boolean; sha256?: string; hasBom?: boolean; stat?: {mtimeMs?: number}; content?: string }>(
    'file.read', { path: local(file), renameProjectDir: local(dir) });
  if (!data.ok || !data.sha256 || typeof data.content !== 'string' || /[\0\ufffd]/u.test(data.content)) throw new RenameBlocked('unreadable');
  return { path: file, sha256: data.sha256, mtime: data.stat?.mtimeMs || 0, bom: !!data.hasBom, text: data.content };
}

function inspectTab(host: RenameHost, path: string, sha256: string) {
  const tabs = host.buffers.filter(b => slashPath(b.filePath).toLowerCase() === path.toLowerCase());
  if (!tabs.length) return {};
  const buffer = tabs[0], active = buffer.id === host.active;
  const doc = active ? host.editor.view.state.doc : buffer.stateSnap?.state.doc;
  if (!doc || tabs.length > 1 || slashPath(buffer.filePath) !== path || buffer.dirtyExtState ||
      sha256 !== (active ? host.currentSha() : buffer.lastKnownSha256)) throw new RenameBlocked('changed');
  return { buffer, doc, version: active ? host.editor.getDocVersion?.() : buffer.stateSnap?.currentVersion };
}

function validateTabs(host: RenameHost, scanned: Map<string, Source>) {
  if (!host.current()) throw new RenameBlocked('changed');
  if (![...scanned.values()].some(source => source.buffer?.id === host.active)) throw new RenameBlocked('root');
  for (const [file, prior] of scanned) {
    const tab = inspectTab(host, file, prior.sha256);
    if (tab.buffer !== prior.buffer || tab.doc !== prior.doc || tab.version !== prior.version) throw new RenameBlocked('changed');
  }
}

interface TextTarget {
  filePath: string;
  text: string;
  spans: { from: number; to: number; line?: number; column?: number }[];
}

function prepare<T extends TextTarget>(
  host: RenameHost, scanned: Map<string, Source>, plan: { targets: T[] }, from: string, replacement: string,
  fresh: Map<string, EditorBufferSnapshot>, verify: (file: T, text: string, from: string, to: string) => void,
) {
  return plan.targets.map(file => {
    const src = scanned.get(file.filePath);
    if (!src || !file.spans.length) throw new RenameBlocked('changed');
    const buffer = src.buffer || host.create();
    if (!src.buffer) {
      buffer.filePath = local(src.path);
      buffer.lastKnownHasBom = src.bom;
      buffer.lastKnownSha256 = src.sha256;
      buffer.lastKnownMtime = src.mtime;
    }
    const before = buffer.id === host.active ? host.editor.captureBufferState() :
      src.buffer ? buffer.stateSnap : fresh.get(file.filePath);
    if (!before) throw new RenameBlocked('changed');
    const { state } = before;
    if (state.readOnly || state.field(reviewStateField, false)?.suggestingMode || state.doc.toString() !== file.text) {
      throw new RenameBlocked('changed');
    }
    let previous = 0;
    const changes = file.spans.map(span => {
      if (span.from < previous || span.to > file.text.length || file.text.slice(span.from, span.to) !== from)
        throw new RenameBlocked('changed');
      previous = span.to;
      return { from: span.from, to: span.to, insert: replacement };
    });
    const tx = state.update({ changes, annotations: [Transaction.userEvent.of('input.renameCitation'), isolateHistory.of('full')] });
    if (!tx.newDoc.eq(state.changes(changes).apply(state.doc))) throw new RenameBlocked('changed');
    verify(file, tx.newDoc.toString(), from, replacement);
    // Verify the actual CodeMirror history, including extension filters.
    // No tab can publish unless all files can be undone in one step.
    let reversible = false;
    undo({ state: tx.state, dispatch: inverse => { reversible = inverse.newDoc.eq(state.doc); } });
    if (!reversible) throw new RenameBlocked('changed');
    return { buffer, fresh: !src.buffer, before, tx };
  });
}

// Apply one isolated undo group per file. There is no asynchronous boundary
// during publication and file.write is never called by the rename command.
function publish(host: RenameHost, batch: Prepared[], reverse: boolean) {
  if (!host.current()) throw new RenameBlocked('changed');
  const active = batch.find(item => item.buffer.id === host.active);
  const tabs = host.buffers.slice();
  const stash = batch.map(({buffer}) => ({ buffer, stateSnap: buffer.stateSnap, dirty: buffer.dirtySinceCompile }));
  const removed: OpenBuffer[] = [];
  try {
    for (const item of batch) {
      if (item === active) continue;
      const { buffer, tx, before, fresh } = item;
      if (reverse && fresh) {
        host.buffers.splice(host.buffers.indexOf(buffer), 1);
        removed.push(buffer);
      } else {
        if (fresh) host.buffers.push(buffer);
        buffer.stateSnap = { ...before, state: tx.state, currentVersion: before.currentVersion + 1 };
        buffer.dirtySinceCompile = true;
      }
    }
    if (active) {
      host.editor.view.dispatch(active.tx);
      if (host.editor.view.state.doc !== active.tx.newDoc) throw new RenameBlocked('changed');
    }
    host.stage(batch.filter(item => !removed.includes(item.buffer)), removed);
  } catch (err) {
    host.buffers.splice(0, host.buffers.length, ...tabs);
    for (const old of stash) {
      old.buffer.stateSnap = old.stateSnap;
      old.buffer.dirtySinceCompile = old.dirty;
    }
    if (active && host.editor.view.state !== active.tx.startState) host.editor.restoreBufferState(active.before);
    throw err;
  }
}

function reverseBatch(host: RenameHost, batch: Prepared[], scanned: Map<string, Source>) {
  if (!host.current()) throw new RenameBlocked('changed');
  const reversed = batch.map(item => {
    const {buffer, tx} = item;
    const path = slashPath(buffer.filePath);
    const prior = scanned.get(path);
    if (!prior || inspectTab(host, path, prior.sha256).buffer !== buffer) throw new RenameBlocked('changed');
    const before = buffer.id === host.active ? host.editor.captureBufferState() : buffer.stateSnap;
    if (before?.state.doc !== tx.newDoc || before.savedDoc !== item.before.savedDoc ||
        (buffer.id !== host.active && before.currentVersion !== item.before.currentVersion + 1)) {
      throw new RenameBlocked('changed');
    }
    let inverse: Transaction | undefined;
    undo({ state: before.state, dispatch: tr => { inverse = tr; } });
    if (!inverse || !inverse.newDoc.eq(item.before.state.doc)) throw new RenameBlocked('changed');
    void inverse.state;
    return { ...item, before, tx: inverse };
  });
  publish(host, reversed, true);
}

export {
  publish as publishRenameBatch, reverseBatch as reverseRenameBatch,
  inspectTab as inspectRenameTab, validateTabs as validateRenameTabs,
  readSource as readRenameSource, prepare as prepareRename, preview as previewRename,
  type RenameHost, type Source as RenameSource, type Prepared as PreparedRename,
};

// The complete diff is accessible, but an expanded file only renders one
// page at a time. All excerpts come from the reviewed snapshot, never disk.
function preview(list: HTMLElement, plan: { targets: TextTarget[] }, dir: string, input: HTMLInputElement) {
  const size = 12;
  let visible: HTMLElement[] = [];
  const update = () => { for (const el of visible) el.textContent = input.value; };
  for (const file of plan.targets) {
    const row = document.createElement('details'), title = document.createElement('summary');
    const body = document.createElement('div');
    row.name = 'br-preview';
    title.style.cssText = 'cursor:pointer;padding:6px 1px;overflow-wrap:anywhere';
    title.textContent = file.filePath.slice(dir.length).replace(/^\//, '') + ' · ' + file.spans.length;
    row.append(title, body);
    let start = 0;
    const draw = () => {
      body.textContent = '';
      if (!row.open) return;
      visible = [];
      const stop = Math.min(start + size, file.spans.length);
      if (file.spans.length > size) {
        const controls = document.createElement('div');
        controls.style.cssText = 'display:flex;align-items:center;gap:6px;color:var(--ink-muted);font-size:12px';
        const step = (offset: number, label: 'overlay.previous' | 'overlay.next', disabled: boolean) => {
          const button = document.createElement('button');
          button.className = 'btn-subtle';
          button.type = 'button';
          button.disabled = disabled;
          button.ariaLabel = t(label);
          button.textContent = offset > 0 ? '›' : '‹';
          button.onclick = () => { start += offset; draw(); };
          return button;
        };
        controls.append(step(-size, 'overlay.previous', !start), start + 1 + '–' + stop + ' / ' + file.spans.length,
          step(size, 'overlay.next', stop === file.spans.length));
        body.append(controls);
      }
      for (let i = start; i < stop; i++) {
        const { from, to, line, column } = file.spans[i];
        const sample = document.createElement('div'), position = document.createElement('span');
        const removed = document.createElement('del'), added = document.createElement('ins');
        sample.style.cssText = 'font:12px/1.65 var(--font-mono-geist);white-space:pre-wrap;overflow-wrap:anywhere;padding:2px 1px';
        position.style.color = removed.style.color = 'var(--ink-muted)';
        added.style.cssText = 'text-decoration:none;color:var(--accent,#2563eb)';
        position.textContent = line ? line + (column ? ':' + column : '') + '  ' : '';
        removed.textContent = file.text.slice(from, to);
        visible.push(added);
        const left = file.text.slice(Math.max(0, from - 36), from).split('\n').at(-1)!;
        const right = file.text.slice(to, to + 32).split('\n')[0];
        sample.append(position, left, removed, ' → ', added, right);
        body.append(sample);
      }
      update();
    };
    row.ontoggle = draw;
    list.append(row);
    if (file === plan.targets[0]) row.open = true;
  }
  return update;
}

export function renameBibliographyKey(host: RenameHost, bibPath: string, from: string, expectedBib: string): Promise<boolean> {
  const root = slashPath(host.root), selected = slashPath(bibPath), dir = dirnamePath(root);
  const scanned = new Map<string, Source>();
  return new Promise(resolve => {
    let done = false, busy = false, plan: RenamePlan | undefined, batch: Prepared[] | undefined;
    let refresh: (() => void) | undefined;
    const modal = createModalShell({
      title: t('bib.rename.title'),
      width: 440,
      bodyHtml: `<div style="display:flex;align-items:center;gap:10px"><code style="overflow-wrap:anywhere;max-width:43%;font:13px var(--font-mono-geist)">${escHtml(from)}</code>
        <span aria-hidden="true">→</span>
        <input id="br-key" class="settings-search" spellcheck="false" autocomplete="off" maxlength="192"
          aria-label="${t('bib.rename.new')}" placeholder="${t('bib.rename.new')}" style="min-width:0;flex:1;padding-inline:10px;font:13px var(--font-mono-geist)"></div>
        <div id="br-list" style="overflow:auto;max-height:32vh;margin-top:12px"></div>
        <div id="br-status" role="status" style="color:var(--ink-muted);font-size:12px;margin-top:8px">${t('bib.rename.scan')}</div>`,
      footerHtml: `<button class="btn-subtle" id="br-cancel">${t('timeline.cancel')}</button>
        <button class="btn-save" disabled id="br-ok">${t('bib.rename.apply')}</button>`,
      onClose: () => {
        scanned.clear();
        refresh = plan = batch = undefined;
        resolve(done);
      },
    });
    modal.backdrop.style.alignItems = 'center';
    modal.backdrop.style.paddingTop = '0';
    modal.box.setAttribute('aria-label', t('bib.rename.title'));
    const input = qs<HTMLInputElement>(modal.box, '#br-key');
    const list = qs(modal.box, '#br-list');
    const status = qs(modal.box, '#br-status');
    const cancel = qs<HTMLButtonElement>(modal.box, '#br-cancel');
    const ok = qs<HTMLButtonElement>(modal.box, '#br-ok');
    const summary = () => t('bib.rename.summary', { n: plan!.targets.length, count: plan!.count });
    const validate = () => {
      if (!plan || busy || done) return;
      refresh?.();
      ok.disabled = true;
      status.textContent = summary();
      if (!input.value) return;
      try {
        checkKey(plan, from, input.value);
        ok.disabled = false;
      } catch (err) { status.textContent = fileError(err, dir); }
    };
    const current = () => {
      if (!modal.isOpen() || !host.current()) throw new RenameBlocked('changed');
    };
    const load = async () => {
      if (!IS_WINDOWS && !IS_MACOS) throw new RenameBlocked('unreadable');
      plan = await planBibRename(root, selected, from, async path => {
        current();
        const {text, ...source} = await readSource(path, dir);
        const tab = inspectTab(host, path, source.sha256);
        const value = tab.doc?.toString() ?? normalized(text);
        if (path === selected && value !== normalized(expectedBib)) throw new RenameBlocked('changed');
        scanned.set(path, { ...source, ...tab });
        return { filePath: path, text: value };
      });
      current();
      validateTabs(host, scanned);
      refresh = preview(list, plan, dir, input);
      validate();
    };

    input.focus();
    input.oninput = validate;
    input.onkeydown = e => {
      if (e.key === 'Enter' && !e.isComposing && !e.repeat) { e.preventDefault(); ok.click(); }
    };
    cancel.onclick = () => {
      if (!batch) { modal.close(); return; }
      try {
        reverseBatch(host, batch, scanned);
        done = false;
        modal.close();
      } catch (err) {
        cancel.disabled = true;
        status.textContent = fileError(err, dir);
      }
    };
    ok.onclick = async () => {
      if (done) { modal.close(); return; }
      if (!plan || busy) return;
      const to = input.value;
      input.disabled = ok.disabled = busy = true;
      try {
        checkKey(plan, from, to);
        status.textContent = t('bib.rename.scan');
        const fresh = new Map<string, EditorBufferSnapshot>();
        const targets = new Set(plan.targets.map(file => file.filePath));
        for (const [file, prior] of scanned) {
          current();
          const disk = await readSource(file, dir);
          current();
          if (disk.sha256 !== prior.sha256) throw new RenameBlocked('changed');
          // Initialize line-ending metadata from raw bytes; do not feed the
          // LF-normalized scan into a freshly opened tab.
          if (!prior.buffer && targets.has(file)) fresh.set(file, host.editor.createBufferSnapshot(disk.text));
        }
        current();
        validateTabs(host, scanned);
        const prepared = prepare(host, scanned, plan, from, to, fresh, verifyRenamedSource);
        validateTabs(host, scanned);
        publish(host, prepared, false);
        batch = prepared;
        done = true;
        status.textContent = t('bib.rename.applied', { n: batch.length });
        cancel.textContent = t('bib.rename.undo');
        ok.textContent = t('bib.rename.done');
        ok.disabled = false;
        ok.focus();
      } catch (err) { status.textContent = fileError(err, dir); }
    };
    void load().catch(err => {
      plan = undefined;
      input.disabled = true;
      status.textContent = fileError(err, dir);
    });
  });
}
