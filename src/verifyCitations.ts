// Invoked only by the private --verify-dir driver on a disposable fixture.
import { bridge } from './bridge/nativeBridge';
import type { TeXlineAppInstance } from './main';

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
async function until(test: () => unknown, label: string) {
  const end = performance.now() + 8000;
  while (!test()) {
    if (performance.now() > end) throw Error('Timeout ' + label);
    await wait(40);
  }
}

export async function verifyCitations(app: TeXlineAppInstance, dir: string) {
  const editor = app.editor, view = editor.view, folder = dir.replace(/[\\/]+$/, '') + '\\';
  const checks: Record<string, boolean> = {}, errors: string[] = [], edits: Record<string, string> = {};
  const check = (key: string, ok: unknown) => { checks[key] = !!ok; if (!ok) errors.push(key); };
  const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  const shot = (name: string) => bridge.invoke('debug.capturePng', { path: folder + name + '.png', target: 'editor' });
  const read = async (name: string) => (await bridge.invoke<{content: string; hasBom: boolean}>('file.read', { path: folder + name }));
  const signal = async (name: string) => bridge.invoke('debug.writeText', { path: folder + name + '.json', text:'true' });
  const awaitContent = async (expected: string) => {
    const end = performance.now() + 12000;
    while ((await read('papers.bib')).content !== expected) {
      if (performance.now() > end) throw Error('Independent library writer unavailable');
      await wait(75);
    }
  };
  const open = async (name: string) => {
    if (!await app.openFileByPath(folder + name)) throw Error('Could not open ' + name);
    await app.refreshArticleAndSymbols();
    await wait(250);
  };
  const roundTrip = (name: string, original: string, expected: string) => {
    edits[name] = editor.getText();
    check(name + '.exact', editor.getText() === expected);
    editor.undo(); check(name + '.undo', editor.getText() === original && !editor.isDirty());
    editor.redo(); check(name + '.redo', editor.getText() === expected && editor.isDirty());
    editor.undo(); check(name + '.clean', editor.getText() === original && !editor.isDirty());
  };
  const bubble = async (needle: string) => {
    const anchor = editor.getText().indexOf(needle) + 1;
    if (anchor <= 0) throw Error(needle);
    editor.jumpToLine(view.state.doc.lineAt(anchor).number);
    view.dispatch({ selection: { anchor }, scrollIntoView: true });
    editor.focus(); await wait(370);
    const rect = view.coordsAtPos(anchor);
    if (!rect) throw Error('Outside viewport');
    view.contentDOM.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true,
      clientX: rect.left, clientY: (rect.top + rect.bottom) / 2, detail: 1 }));
    await until(() => q('.ci-apply'), 'citation bubble ' + needle);
    await wait(310);
  };
  const set = (selector: string, value: string) => {
    const input = q<HTMLInputElement | HTMLSelectElement>(selector);
    input.focus(); input.value = value;
    input.dispatchEvent(new Event(input instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }));
  };
  const manager = async () => {
    await app.openBibliography();
    await until(() => q('.bib-f'), 'manager data');
    await wait(340);
  };
  const active = () => !!q('.modal-backdrop.visible .bib-window');
  const close = async () => {
    if (active()) q('#bib-close').click();
    await until(() => !q('.bib-window'), 'manager disposal');
  };
  const unlock = async () => {
    await until(() => !q('.bib-window')?.inert, 'write completion'); await wait(200);
  };
  const title = '.bib-f[data-field=title]';
  const fail = (e: PromiseRejectionEvent) => errors.push(String(e.reason));
  window.addEventListener('unhandledrejection', fail);
  try {
    if (app.currentFilePath.toLowerCase() !== (folder + 'citation-notebook.tex').toLowerCase() ||
        !editor.getText().startsWith('% citation-reliability-fixture')) throw Error('Unexpected private fixture');
    app.settings.autoCompileMode = 'manual';
    await bridge.invoke('window.setBounds', { target:'editor', x:60, y:55, width:1400, height:920, maximized:false, animate:false });
    await app.refreshArticleAndSymbols();
    await open('survey.tex');
    const chapter = editor.getText();
    await bubble('alpha');
    const options = [...q<HTMLSelectElement>('.ci-form').options].map(v => v.value);
    check('natbib.root', options.includes('citep') && !options.includes('parencite'));
    check('natbib.noop', q<HTMLButtonElement>('.ci-apply').disabled);
    set('.ci-form', 'citep');
    set('.ci-note', 'pp. 14–16');
    q('.ci-add').click();
    set('.ci-search', 'beta');
    q('.ci-results button').click();
    await wait(320);
    await shot('natbib');
    q('.ci-apply').click();
    roundTrip('natbib', chapter, chapter.replace('\\cite{alpha}', '\\citep[pp.~14--16]{alpha,beta}'));
    const before = await read('papers.bib');
    await manager();
    check('manager.libraries', q<HTMLSelectElement>('#bib-source').options.length === 2);
    check('manager.macros', q<HTMLInputElement>('.bib-f[data-field=journal]').readOnly);
    check('manager.noop', q('#bib-save-fields').hidden);
    set(title, 'Updated {A {nested}} group');
    await shot('metadata');
    q('#bib-save-fields').click(); await unlock();
    const changed = await read('papers.bib');
    edits.bibliography = changed.content;
    check('manager.exact', before.hasBom && changed.hasBom && changed.content === before.content.replace('Trial {A {nested}} group','Updated {A {nested}} group'));
    check('manager.applied', !q('#bib-undo').hidden);
    for (const step of ['undo','redo','restore']) {
      q('#bib-undo').click(); await unlock();
      const actual = await read('papers.bib');
      check('manager.' + step, actual.hasBom && actual.content === (step === 'redo' ? changed.content : before.content));
    }
    await close();
    const position = chapter.indexOf('Supplementary');
    view.dispatch({ selection: { anchor: position } });
    await manager();
    q('.bib-entry input').click();
    const picker = q<HTMLSelectElement>('#bib-source');
    set('#bib-source', picker.options[1].value);
    await until(() => q('.bib-card strong')?.textContent === 'beta', 'secondary library');
    q('.bib-entry input').click();
    set('#bib-form', 'citet');
    await wait(320);
    await shot('selection');
    q('#bib-insert-cite').click();
    await until(() => !active(), 'insertion');
    roundTrip('combined', chapter, chapter.replace('Supplementary', '\\citet{alpha,beta}Supplementary'));
    await close();

    // The driver replaces the file independently after the edit starts.
    await manager();
    set(title, 'Stale update');
    await signal('citation-race');
    const external = before.content.replace('Local field notes', 'External notes');
    await awaitContent(external);
    q('#bib-save-fields').click();
    await unlock();
    check('race.blocked', (await read('papers.bib')).content === external && !q('#bib-discard').hidden &&
      !!q('#bib-status')?.textContent && q<HTMLInputElement>(title).value === 'Stale update');
    await shot('conflict');
    q('#bib-discard').click(); await close();
    await signal('citation-restore');
    await awaitContent(before.content);
    check('race.restored', (await read('papers.bib')).hasBom);

    // No file writes for unsaved, conflicting or ambiguous bibliographies.
    await open('more.bib');
    const library = editor.getText();
    editor.replaceRangeAtomic(0, library.length, library.replace('beta', 'alpha').replace('River banks', 'Unpublished'));
    await manager();
    check('dirty.visible', q<HTMLInputElement>(title).value === 'Unpublished');
    check('dirty.readonly', q<HTMLInputElement>(title).readOnly);
    await close();
    await open('survey.tex');
    await manager();
    q('#bib-insert-cite').click(); await unlock();
    check('dirty.duplicate', active() && !!q('#bib-status')?.textContent?.includes('alpha') && editor.getText() === chapter);
    await shot('duplicate');
    await close();
    await open('more.bib');
    editor.undo();
    check('dirty.restored', editor.getText() === library && !editor.isDirty());
    await open('biber-root.tex');
    await open('volumes.tex');
    const volumes = editor.getText();
    await bubble('beta');
    check('volumes.group', q<HTMLInputElement>('.ci-pre').value === 'see' &&
      q<HTMLInputElement>('.ci-note').value === 'pp. 40–45' && q<HTMLSelectElement>('.ci-form').disabled);
    set('.ci-pre', 'also');
    set('.ci-note', 'pp. 32–35');
    await wait(330); await shot('volumes');
    q('.ci-apply').click();
    roundTrip('volume', volumes, volumes.replace('[see]{3}[pp.~40--45]', '[also]{3}[pp.~32--35]'));
    await wait(400);
    check('disposed', !q('.bib-window,.citation-bubble,[data-edit-citation]'));
  } catch (e) {
    errors.push(String(e));
    const status = q('#bib-status')?.textContent;
    if (status) errors.push(status);
    await shot('failed').catch(() => {});
  } finally {
    window.removeEventListener('unhandledrejection', fail);
    try {
      await bridge.invoke('debug.writeText', { path: folder + 'citations.json', text: JSON.stringify({ checks, errors, edits }) });
    } finally { await bridge.invoke('window.close'); }
  }
}
