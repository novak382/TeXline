// Native --verify-dir run only. History writes go through the normal editor lifecycle.
import { undo } from '@codemirror/commands';
import { bridge } from './bridge/nativeBridge';
import { TimelineStore, timelineStore } from './features/collaboration/timelineStore';
import { DraftRecovery } from './features/collaboration/draftRecovery';
import { tr } from './ui/i18n';
import type { TeXlineAppInstance } from './main';

interface Scenario {
  mode: 'write' | 'read';
  versions: string[];
  edits: string[];
  reading: string;
  partial: string;
  external: string;
  study?: string;
}

const sleep = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));
const query = (selector: string) => document.querySelector<HTMLElement>(selector);
const visible = (selector: string) => !!query(selector)?.getClientRects().length;
const pin = () => query('#pinned-ref-drawer.visible #pinned-ref-label')?.textContent === 'thm:rayleigh';
const lineOf = (text: string, phrase: string) => text.split('\n').findIndex(line => line.startsWith(phrase)) + 1;
const panel = '.paper-timeline.visible';
const ready = panel + ' .pt-panel[aria-busy="false"]';
const control = (name: string) => panel + ' [data-pt="' + name + '"]';
const bubble = (name: string) => '.research-resume [data-resume="' + name + '"]';

async function until(check: () => boolean | Promise<boolean>, reason: string, timeout = 8000) {
  const end = performance.now() + timeout;
  while (!await check()) {
    if (performance.now() > end) throw Error('Timed out: ' + reason);
    await sleep(40);
  }
}

async function click(selector: string) {
  await until(() => visible(selector) && !query(selector)?.matches(':disabled'), selector);
  query(selector)!.click();
}

// Delay only a reply, not the actual Win32 file write. Replace the picker
// with a fixed path in this session's disposable verification directory.
async function verifySaveAttribution(app: TeXlineAppInstance, path: (name: string) => string,
  check: (name: string, ok: boolean) => void) {
  const part = path('part.tex'), copy = path('part-copy.tex'), seed = path('seed.tex');
  const original = '\\section{Original}\n', saved = '\\section{Saved}\n', renamed = '\\section{Renamed}\n';
  const local = '\\section{Local}\n', external = '\\section{External}\n';
  const ed = app.editor, edit = (value: string) => ed.replaceRangeAtomic(0, ed.getDocLength(), value);
  const savedInvoke = bridge.invoke, invoke = savedInvoke.bind(bridge);
  const latest = async (file: string) => {
    const row = await timelineStore.latest(file);
    return row ? await timelineStore.read(file, row.id) : null;
  };
  let release!: () => void, held = false, race = false;
  const gate = new Promise<void>(resolve => { release = resolve; });
  try {
    check('attributionOpen', await app.openFileByPath(part) && ed.getText() === original);
    await until(async () => (await latest(part)) === original, 'part history');
    bridge.invoke = (async (method: Parameters<typeof bridge.invoke>[0], params: Record<string, unknown> = {}) => {
      if (method === 'file.saveDialog') return { path: copy, exclusive: true };
      if (method === 'file.write' && params.path === part && !held) {
        const reply = await invoke(method, params);
        held = true;
        await gate;
        return reply;
      }
      if (method === 'file.write' && params.path === copy && race) {
        race = false;
        const reply = await invoke(method, { ...params, content: external });
        if (!reply.ok) throw Error('external fixture write failed');
      }
      return invoke(method, params);
    }) as typeof bridge.invoke;
    edit(saved);
    const saving = app.saveCurrentFile(true);
    await until(() => held, 'hold write reply');
    check('switchDuringSave', await app.openFileByPath(seed) && ed.getText().startsWith('% TeXline continuity fixture'));
    release();
    await saving;
    await until(async () => (await latest(part)) === saved, 'saved inactive tab');
    check('saveAttribution', (await latest(seed)) !== saved && (await invoke('file.read', {path: part})).content === saved &&
      await app.openFileByPath(part) && !ed.isDirty() && ed.getText() === saved);
    edit(renamed);
    check('saveAsCopy', await app.saveFileAs() && app.currentFilePath === copy);
    await until(async () => (await latest(copy)) === renamed, 'save-as history');
    check('saveAsAttribution', await latest(part) === saved && (await timelineStore.list(copy)).length === 1);
    edit(local);
    race = true;
    check('saveConflict', !await app.saveCurrentFile(true) && !race && ed.isDirty() && ed.getText() === local &&
      (await invoke('file.read', {path: copy})).content === external && await latest(copy) === renamed);
    const watched = path('part-race.tex');
    check('restoreConflictOpen', await app.openFileByPath(watched) && ed.getText() === original);
    await until(async () => (await latest(watched)) === original, 'race history');
    // Hold off watcher notifications to reproduce the gap between an
    // external disk write and the editor receiving its first notification.
    await invoke('file.watch', { path: '' });
    edit(local);
    await app.openPaperTimeline();
    await until(() => visible(ready), 'race timeline');
    await click(control('more'));
    await click(control('all'));
    const before = await invoke('file.read', { path: watched });
    if (!before.sha256 || !(await invoke('file.write', {
      path: watched, content: external, expectedSha256: before.sha256,
    })).ok) throw Error('race fixture write failed');
    await click(control('confirm'));
    await until(() => !visible(panel) || visible(control('content') + '.pt-message'), 'race restore blocked');
    check('restoreConflict', ed.getText() === local && ed.isDirty() &&
      (await invoke('file.read', {path: watched})).content === external && await latest(watched) === original);
  } finally {
    release();
    bridge.invoke = savedInvoke;
  }
}

export async function verifyContinuityStage(app: TeXlineAppInstance, dir: string, cfg: Scenario): Promise<void> {
  const path = (file: string) => dir.replace(/[\\/]+$/, '') + '\\' + file;
  const file = path('rayleigh.tex'), ed = app.editor;
  const disk = async () => (await bridge.invoke('file.read', { path: file })).content;
  const same = (expected: string) => app.currentFilePath.toLowerCase() === expected.toLowerCase();
  const cursorVisible = () => {
    const rect = ed.view.coordsAtPos(ed.view.state.selection.main.head);
    const pane = ed.view.scrollDOM.getBoundingClientRect();
    return !!rect && rect.top >= pane.top && rect.bottom <= pane.bottom &&
      rect.left >= pane.left && rect.right <= pane.right;
  };
  const { versions, edits, reading, external, partial } = cfg;
  const mode = cfg.mode === 'write' ? 'write' : 'read';
  const checks: Record<string, boolean> = {};
  const details: Record<string, unknown> = {};
  const errors: string[] = [];
  const error = (e: ErrorEvent) => errors.push(e.message);
  const rejected = (e: PromiseRejectionEvent) => errors.push(String(e.reason));
  window.addEventListener('error', error);
  window.addEventListener('unhandledrejection', rejected);
  const check = (name: string, ok: boolean) => {
    checks[name] = ok;
    if (!ok) throw Error(name);
  };
  const capture = async (name: string) => {
    await document.fonts.ready;
    // WebView2 may start the first composited frame late on a hidden desktop.
    await sleep(350);
    const surfaces = document.querySelectorAll('.research-resume, #pinned-ref-drawer, .pt-panel');
    const motions = [...surfaces].flatMap(node => node.getAnimations()).map(a => a.finished);
    await Promise.race([Promise.allSettled(motions), sleep(1500)]);
    await sleep(120);
    await bridge.invoke('debug.capturePng', { target: 'editor', path: path('stage-' + name + '.png') });
  };
  const history = async (expected: string[]) => {
    await until(async () => (await timelineStore.list(file)).length >= expected.length, 'history capture');
    const entries = (await timelineStore.list(file)).reverse();
    details.sources = entries.map(entry => entry.source);
    const text = await Promise.all(entries.map(entry => timelineStore.read(file, entry.id)));
    return text.length === expected.length && text.every((s, i) => s === expected[i]);
  };
  try {
    check('seed', same(path('seed.tex')) && ed.getText().startsWith('% TeXline continuity fixture\n'));
    const initial = mode === 'write' ? versions[0] : external;
    check('fixture', mode === cfg.mode && versions.length === 3 && initial.includes('\\label{thm:rayleigh}') &&
      await disk() === initial);
    await app.enableStageVerification();
    app.settings.autoCompileMode = 'manual';
    check('open', await app.openFileByPath(file) && same(file) && ed.getText() === initial && !ed.isDirty());
    const column = 4;
    const readLine = lineOf(versions[2], reading);
    if (mode === 'write') {
      for (let i = 1; i < versions.length; i++) {
        const from = ed.getText().indexOf(edits[i - 1]);
        check('beforeSave' + i, from >= 0 && same(file) && await disk() === versions[i - 1]);
        ed.view.dispatch({
          changes: { from, to: from + edits[i - 1].length, insert: edits[i] },
          selection: { anchor: from + edits[i].length }, userEvent: 'input.type',
        });
        check('save' + i, ed.isDirty() && ed.getText() === versions[i] && await app.saveCurrentFile() &&
          !ed.isDirty() && await disk() === versions[i]);
      }
      check('threeVersions', await history(versions));
      if (cfg.study) {
        const study = path('study.tex');
        check('studyCapture', (await bridge.invoke('file.read', { path: study })).content === cfg.study &&
          !!await timelineStore.record(study, cfg.study, 'save'));
      }
      ed.setCursorPosition(readLine, column);
      await app.captureWorkspaceStateNow(true);
      check('reopen', await app.closeBuffer() && same(path('seed.tex')) && await app.openFileByPath(file) && same(file));
      await click(bubble('edit'));
      await until(() => ed.getCurrentLineCol().line === lineOf(versions[2], edits[2]), 'last edit');
      check('editJump', !ed.isDirty() && ed.getText() === versions[2]);
      const theorem = app.articleStruct?.theorems.find(t => t.label === 'thm:rayleigh');
      if (!theorem) throw Error('Missing theorem');
      await app.pinTheoremObject(theorem);
      await until(pin, 'theorem pin');
      check('pinned', pin());
      ed.jumpToLine(readLine);
      ed.setCursorPosition(readLine, column);
      await capture('pinned');
      await app.captureWorkspaceStateNow(true);
      details.cursor = ed.getCurrentLineCol();
      check('readingPosition', readLine > 0 && ed.getCurrentLineCol().line === readLine &&
        ed.getCurrentLineCol().col === column && !ed.isDirty() && await disk() === versions[2]);
    } else {
      await until(() => visible(bubble('changes')), 'external change action');
      await capture('resume');
      details.cursor = ed.getCurrentLineCol();
      details.resume = query('.research-resume')?.innerText;
      check('resume', visible(bubble('edit')) && visible(bubble('changes')));
      check('shiftedCursor', ed.getCurrentLineCol().line === readLine + 3 && ed.getCurrentLineCol().col === column);
      check('visibleCursor', cursorVisible());
      check('shiftedEdit', Number(query(bubble('edit') + ' span')?.textContent) === lineOf(external, edits[2]));
      check('pinRestored', pin());
      await click(bubble('changes'));
      await until(() => visible(ready), 'timeline from resume');
      check('resumeDismissed', !visible('.research-resume'));
      check('history', await history([...versions, external]) && (await timelineStore.latest(file))?.source === 'external');
      const openTimeline = async () => {
        await app.openPaperTimeline();
        await until(() => visible(ready), 'reopen history');
      };
      const move = async (n: number) => {
        const slider = query(control('slider')) as HTMLInputElement;
        slider.value = String(n);
        slider.dispatchEvent(new Event('input', { bubbles: true }));
        slider.dispatchEvent(new Event('change', { bubbles: true }));
        await until(() => visible(ready) && slider.valueAsNumber === n, 'timeline version ' + n);
      };
      await move(0);
      await click(control('next'));
      await until(() => !!query(control('past'))?.textContent?.includes(edits[0]), 'oldest revision');
      await move(versions.length - 1);
      await until(() => !!query(control('content'))?.textContent?.includes('mathtools'), 'previous revision');
      check('slider', !ed.isDirty() && ed.getText() === external && await disk() === external);
      await click(control('next'));
      await until(() => !!query(control('content'))?.textContent?.includes('下界'), 'second difference');
      await capture('timeline');
      await click(control('more'));
      await click(control('full'));
      await until(() => visible(control('content') + '.pt-compare'), 'expanded comparison');
      await capture('comparison');
      check('comparison', visible(control('now') + ' .pt-mark') && visible(control('past') + ' .pt-mark'));
      await click(control('restore'));
      await until(() => !visible(panel), 'close after restoring one change');
      await capture('restored');
      check('partialRestore', same(file) && ed.isDirty() && ed.getText() === partial);
      check('visibleRestore', ed.getCurrentLineCol().line === lineOf(partial, '下界') && cursorVisible());
      check('unchangedDisk', await disk() === external);
      check('undo', undo(ed.view) && ed.getText() === external && !ed.isDirty());
      await openTimeline();
      await move(versions.length - 1);
      const row = [...document.querySelectorAll(control('now') + ' .cm-line')]
        .find(el => el.textContent === '\\usepackage{bm}');
      if (!row) throw Error('Missing preamble hunk');
      const selection = window.getSelection()!, range = document.createRange();
      range.selectNodeContents(row);
      selection.removeAllRanges();
      selection.addRange(range);
      await click(control('restore'));
      await click(control('confirm'));
      await until(() => !visible(panel), 'close after restoring a selected line');
      check('selectedLine', ed.getText() === external.replace('\\usepackage{bm}\n', '') && ed.isDirty() &&
        await disk() === external && undo(ed.view) && ed.getText() === external && !ed.isDirty());
      await openTimeline();
      await move(0);
      await click(control('more'));
      await click(control('all'));
      check('confirmEntire', visible(control('confirm')) && ed.getText() === external && !ed.isDirty());
      await click(control('confirm'));
      await until(() => !visible(panel), 'close after restoring entire revision');
      check('entireRestore', ed.isDirty() && ed.getText() === versions[0] && await disk() === external);
      check('entireUndo', undo(ed.view) && ed.getText() === external && !ed.isDirty());
      await openTimeline();
      document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await until(() => !visible(panel), 'close timeline with Escape');
      check('escape', !ed.isDirty() && ed.getText() === external);
      if (cfg.study) {
        // Exercise the actual modal, including a revision different from the
        // unsaved document. The disk copy never changes in this entire phase.
        const full = async () => {
          await openTimeline();
          await move(0);
          await click(control('more'));
          await click(control('all'));
        };
        const insert = '% unsaved notes\n';
        ed.replaceRangeAtomic(0, 0, insert);
        await full();
        await click(control('confirm'));
        await until(() => !visible(panel), 'restore over unsaved buffer');
        check('dirtyRestore', ed.getText() === versions[0] && await disk() === external);
        check('dirtyUndo', undo(ed.view) && ed.getText() === insert + external && ed.isDirty() &&
          undo(ed.view) && ed.getText() === external && !ed.isDirty());
        await full();
        ed.replaceRangeAtomic(0, 0, insert);
        await click(control('confirm'));
        await until(() => visible(control('content') + '.pt-message'), 'stale buffer notice');
        check('staleRestore', ed.getText() === insert + external && ed.isDirty() && await disk() === external);
        await click(control('close'));
        check('staleUndo', undo(ed.view) && ed.getText() === external && !ed.isDirty());

        // Two independent clients of the same private WebView IndexedDB.
        const peer = new TimelineStore();
        const shared = path('concurrent.tex');
        await Promise.all([timelineStore.record(shared, 'initial', 'save'), peer.clear(shared)]);
        check('firstClear', !(await peer.list(shared)).length);
        await Promise.all([timelineStore.record(shared, 'one', 'save'), peer.record(shared, 'two', 'agent')]);
        const records = await peer.list(shared);
        check('raceStores', records.length === 2 && await peer.read(shared, records[0].id) === 'two' &&
          await timelineStore.read(shared, records[1].id) === 'one');
        await timelineStore.record(shared, 'three', 'save');
        const rejected = await peer.clear(shared, records).then(() => false, () => true);
        check('staleClear', rejected && (await peer.list(shared)).length === 3);
        await peer.clear(shared);

        const clients = Array.from({length: 3}, () => new DraftRecovery(() => errors.push('draft failed')));
        try {
          const [author, reviewer, stale] = clients;
          const stage = async (journal: DraftRecovery, text: string) => {
            journal.stage('overlap', 'a.tex', ed.view.state.toText(text));
            await journal.flush();
          };
          await stage(author, 'initial');
          await reviewer.list();
          await stale.list();
          await stage(author, 'author');
          await stage(reviewer, 'reviewer');
          const texts = async () => (await author.list()).map(r => r.text).sort().join(',');
          check('draftFork', await texts() === 'author,reviewer');
          await stale.forget(['overlap']);
          await stage(reviewer, 'updated');
          check('draftStaleDelete', await texts() === 'author,updated');
          await author.forget(['overlap']);
          await reviewer.forget(['overlap']);
        } finally { for (const c of clients) c.dispose(); }

        // Switch between revisions while a real XeLaTeX job is starting.
        await openTimeline();
        await click(control('pdf'));
        await until(() => visible('.tl-history-pdf-panel'), 'history job started');
        const slider = query(control('slider')) as HTMLInputElement;
        for (let i = 0; i < 32; ++i) {
          slider.value = String(i % 3);
          slider.dispatchEvent(new Event('input', { bubbles: true }));
        }
        await until(() => visible('.tl-history-pdf-sheet canvas'), 'XeLaTeX history preview', 60_000);
        const canvas = document.querySelector<HTMLCanvasElement>('.tl-history-pdf-sheet canvas')!;
        check('previewCanvas', canvas.width > 0 && canvas.height > 0 && slider.valueAsNumber === 1 &&
          query('.tl-history-pdf-note')?.title === tr(app.settings.language, 'timeline.pdfHint'));
        await capture('pdf');
        await click(control('source'));
        await until(() => !canvas.isConnected && !canvas.width && !canvas.height, 'release PDF surface');
        check('previewRelease', !query('.tl-history-pdf-panel') && ed.getText() === external);
        await click(control('close'));

        // Only the selected root source comes from history. Check extracted
        // text against the separately changed chapter and bibliography.
        const study = path('study.tex'), row = await timelineStore.latest(study);
        const texSource = row && await timelineStore.read(study, row.id);
        check('historicalStudy', texSource === cfg.study &&
          (await bridge.invoke('file.read', { path: study })).content?.includes('Current manuscript') === true);
        const preview = { filePath: study, texSource: texSource!, engine: 'pdflatex', ticket: crypto.randomUUID() };
        const pending = bridge.invoke('tex.historyPreview', preview);
        await bridge.invoke('tex.historyCancel', {ticket: preview.ticket});
        const cancelled = await pending;
        check('previewCancel', !cancelled.ok && cancelled.error === 'cancelled');
        preview.ticket = crypto.randomUUID();
        const result = await bridge.invoke('tex.historyPreview', preview);
        try {
          if (!result.pdfPath || !result.ok) throw Error(result.error || 'study preview');
          const { openAuthenticPdfTask } = await import('./pdf/pdfViewer');
          const task = openAuthenticPdfTask(result.pdfPath);
          try {
            const doc = await task.promise, page = await doc.getPage(1);
            const text = (await page.getTextContent()).items.map(i => 'str' in i ? i.str : '').join(' ').replace(/\s+/g, ' ');
            details.study = { text, unresolved: result.unresolved };
            check('previewBoundaries', !!result.unresolved && text.includes('Historical manuscript') &&
              text.includes('Current chapter') && text.includes('Current bibliography') && !text.includes('Historical chapter'));
          } finally { await task.destroy(); }
        } finally { await bridge.invoke('tex.historyCancel', {ticket: preview.ticket}); }

        await full();
        await peer.clear(file);
        await click(control('confirm'));
        await until(() => visible(control('content') + '.pt-message'), 'revision cleared by peer');
        check('clearedDuringRestore', ed.getText() === external && !ed.isDirty() && await disk() === external);
        await click(control('close'));
        for (const text of [...versions, external]) await timelineStore.record(file, text, 'save');
      }
      await openTimeline();
      await click(control('more'));
      await click(control('clear'));
      await until(() => visible(control('confirm')), 'delete confirmation');
      const count = (await timelineStore.list(file)).length;
      await click(control('cancel'));
      check('confirmClear', count >= 4 && !visible(control('confirm')) && (await timelineStore.list(file)).length === count);
      await click(control('more'));
      await click(control('clear'));
      await click(control('confirm'));
      await until(async () => !visible(panel) && (await timelineStore.list(file)).length === 0, 'empty history');
      check('cleared', same(file) && ed.getText() === external && !ed.isDirty() && await disk() === external);
      app.settings.localTimeline = false;
      check('reopenDisabled', await app.closeBuffer() && await app.openFileByPath(file) && same(file));
      await app.openPaperTimeline();
      check('disabled', !visible(panel) && !(await timelineStore.list(file)).length && await disk() === external);
      if (cfg.study) {
        app.settings.localTimeline = true;
        await verifySaveAttribution(app, path, check);
      }
    }
  } catch (e) {
    errors.push(String(e));
    details.cursor = ed.getCurrentLineCol();
    details.timeline = query(panel)?.innerText.slice(0, 400);
    await capture(mode + '-failure').catch(() => {});
  } finally {
    window.removeEventListener('error', error);
    window.removeEventListener('unhandledrejection', rejected);
    try {
      await bridge.invoke('debug.writeText', { path: path('stage-' + mode + '.json'), text: JSON.stringify({ checks, errors, details }) });
    } finally { await bridge.invoke('window.close'); }
  }
}
