// Isolated --verify-dir only. The Python harness owns every input file.
import type { TeXlineAppInstance } from './main';
import { bridge } from './bridge/nativeBridge';
import { sourceBreaks, sourceBytes } from './editor/sourceBytes';

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function verifyBibRename(app: TeXlineAppInstance, dir: string) {
  const folder = dir.replace(/[\\/]+$/, '') + '\\';
  const root = 'bib-rename-fixture.tex', child = 'methods.tex', extra = 'appendix.tex', bib = 'references.bib';
  const files = [root, child, extra, bib];
  const checks: Record<string, boolean> = {}, errors: string[] = [];
  const snapshots: Record<string, Record<string, string>> = {};
  const previews: Record<string, string[]> = {};
  const check = (name: string, ok: unknown) => { checks[name] = !!ok; if (!ok) errors.push(name); };
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const shot = async (name: string) => {
    await sleep(260);
    await bridge.invoke('debug.capturePng', { target: 'editor', path: folder + name + '.png' });
  };
  const until = async (test: () => boolean, label: string) => {
    const end = performance.now() + 18000;
    while (!test()) {
      if (performance.now() > end) throw Error(label + ' · ' + (q('#br-status')?.textContent || ''));
      await sleep(45);
    }
  };
  const buffer = (name: string) => app.openBuffers.find(b => b.filePath === folder + name);
  const state = (name: string) => {
    const b = buffer(name);
    return b?.id === app.activeBufferId ? app.editor.view.state : b?.stateSnap?.state;
  };
  const snapshot = (label: string) => {
    const entries: Record<string, string> = {};
    for (const name of files) {
      const s = state(name);
      if (s) entries[name] = sourceBytes(s.doc, s.field(sourceBreaks));
    }
    snapshots[label] = entries;
  };
  const read = async (name: string) => (await bridge.invoke<{ content: string; sha256: string }>('file.read', { path: folder + name }));
  const setKey = (value: string) => {
    const input = q<HTMLInputElement>('#br-key');
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  try {
    app.settings.autoCompileMode = 'manual';
    const initial = new Map<string, { content: string; sha256: string }>();
    for (const name of files) initial.set(name, await read(name));
    const unchanged = async (label: string) => {
      for (const name of files) check(label + '.' + name, (await read(name)).sha256 === initial.get(name)!.sha256);
    };
    const original = app.activeBufferId;
    if (!await app.openFileByPath(folder + child)) throw Error('Open child');
    const draft = '% 未保存的补记\n\\cite{river2020}\n';
    app.editor.view.dispatch({ changes: { from: 0, insert: draft } });
    check('dirtyChild', app.editor.isDirty());
    await app.switchToBuffer(original);
    await until(() => app.currentFilePath === folder + root && !app.isCompiling, 'Activate main');
    check('inactiveDraft', state(child)?.doc.toString().startsWith(draft));
    check('unopened', !buffer(extra) && !buffer(bib));
    snapshot('before');
    const interaction = app.renameBibliographyKey(folder + bib, 'river2020', initial.get(bib)!.content);
    await until(() => !!q('#br-key'), 'Open rename');
    setKey('river2025');
    await until(() => !q<HTMLButtonElement>('#br-ok')?.disabled && !!q('#br-list details'), 'Load plan');
    setKey('existing');
    check('duplicateBlocked', q<HTMLButtonElement>('#br-ok').disabled);
    setKey('river2025');
    check('validEnabled', !q<HTMLButtonElement>('#br-ok').disabled);
    const rows = Array.from(document.querySelectorAll<HTMLDetailsElement>('#br-list details'));
    check('allFiles', rows.length === files.length);
    for (const row of rows) {
      const title = row.querySelector('summary')!;
      const name = title.textContent!.split(' · ')[0];
      if (!row.open) title.click();
      await until(() => row.open && !!row.querySelector('ins'), 'Expand ' + name);
      const lines: string[] = [];
      previews[name] = lines;
      for (let page = 0; page < 4; page++) {
        const changes = Array.from(row.querySelectorAll('ins'));
        for (const el of changes) lines.push(el.parentElement!.textContent!);
        check(name + '.diff.' + page, changes.every(el => el.textContent === 'river2025' &&
          el.parentElement!.querySelector('del')?.textContent === 'river2020'));
        if (name === root && page === 0) await shot('bib-rename-preview');
        if (name === child && page === 0) await shot('bib-rename-paged');
        const next = Array.from(row.querySelectorAll('button')).at(-1);
        if (!next || next.disabled) break;
        next.click();
      }
      check(name + '.count', lines.length === Number(title.textContent!.split(' · ')[1]));
    }
    check('macroShown', previews[root]?.some(line => line.includes('\\prior') && line.includes('\\cite')));
    check('paged', previews[child]?.length === 14 && new Set(previews[child]).size === 14);
    check('previewNoWrites', !buffer(extra) && !buffer(bib) && !app.editor.isDirty());
    await unchanged('previewDisk');
    q('#br-ok').click();
    await until(() => !!buffer(bib) && app.editor.isDirty() && !q<HTMLButtonElement>('#br-ok').disabled, 'Publish');
    snapshot('after');
    check('macroEdited', app.editor.getText().includes('\\newcommand{\\prior}{\\cite{river2025}}'));
    check('preservedLiteral', app.editor.getText().includes('\\string\\cite{river2020}'));
    check('inactiveDraftEdited', state(child)?.doc.toString().startsWith(draft.replace('river2020', 'river2025')));
    check('freshBom', buffer(bib)?.lastKnownHasBom);
    check('fourDirty', files.every(name => !!buffer(name) && app['isBufferDirty'](buffer(name)!)));
    await unchanged('appliedDisk');
    await shot('bib-rename-applied');
    q('#br-cancel').click();
    await until(() => !q('#br-key'), 'Batch undo');
    check('undoResult', !(await interaction));
    snapshot('undo');
    check('exactUndo', JSON.stringify(snapshots.before) === JSON.stringify(snapshots.undo));
    check('freshRemoved', !buffer(extra) && !buffer(bib));
    check('dirtyPreserved', !app.editor.isDirty() && !!buffer(child) && app['isBufferDirty'](buffer(child)!));
    await unchanged('undoDisk');
    await shot('bib-rename-undo');
    await app.switchToBuffer(buffer(child)!.id);
    app.editor.undo();
    check('childHistory', !app.editor.isDirty());
    await app.switchToBuffer(original);
    check('clean', files.every(name => !buffer(name) || !app['isBufferDirty'](buffer(name)!)));
  } catch (err) {
    errors.push(String(err));
    snapshot('failure');
    await shot('bib-rename-failure').catch(() => {});
  } finally {
    try {
      await bridge.invoke('debug.writeText', { path: folder + 'bib-rename.json',
        text: JSON.stringify({ checks, errors, snapshots, previews, status: q('#br-status')?.textContent }, null, 2) });
    } finally { await bridge.invoke('window.close'); }
  }
}
