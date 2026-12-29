// Only reached by a private --verify-dir host. All edits go through the
// production DOM handlers, then through real CodeMirror undo and redo.
import { bridge } from './bridge/nativeBridge';
import type { TeXlineAppInstance } from './main';

const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const visible = (selector: string) => document.querySelector<HTMLElement>(selector)?.getClientRects().length;
async function until(test: () => unknown, message: string, limit = 6000) {
  const end = performance.now() + limit;
  while (!test()) {
    if (performance.now() > end) throw Error('Timeout ' + message);
    await sleep(40);
  }
}

const edits = [
  { name: 'table', before: '84.9', after: '85.7', apply: '#tb-apply' },
  { name: 'figure', before: 'Canopy cover', after: 'Canopy cover by site', apply: '#fig-apply' },
  { name: 'matrix', before: '0.72', after: '0.81', apply: '#fm-apply' },
  { name: 'citation', before: 'pp.~32--35', after: 'pp.~44--49', apply: '.ci-apply' },
];

export async function verifyFidelity(app: TeXlineAppInstance, dir: string) {
  const editor = app.editor, view = editor.view, original = editor.getText();
  const staticBackdrops = new Set(document.querySelectorAll('.modal-backdrop'));
  const folder = dir.replace(/[\\/]+$/, '') + '\\';
  const report = { checks: {} as Record<string, boolean>, errors: [] as string[],
    details: {} as Record<string, unknown>, frames: [] as number[], dpi: devicePixelRatio };
  const write = (name: string, data: unknown) => bridge.invoke('debug.writeText', {
    path: folder + name + '.json', text: JSON.stringify(data),
  });
  const shot = (name: string) => bridge.invoke('debug.capturePng', { path: folder + name + '.png', target: 'editor' });
  const record = !!(await bridge.invoke('file.read', { path: folder + 'RECORD.json' }).catch(() => null))?.content;
  let recording = false;
  const capture = async () => {
    if (!recording) return;
    const time = performance.now();
    await shot('frames\\' + report.frames.length);
    report.frames.push(time);
  };
  const check = (name: string, value: unknown) => {
    report.checks[name] = !!value;
    if (!value) report.errors.push(name);
  };
  const onError = (e: ErrorEvent) => report.errors.push(e.message);
  const onReject = (e: PromiseRejectionEvent) => report.errors.push(String(e.reason));
  const escape = () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  const cleanup = async () => {
    if (visible('.citation-bubble') || visible('.modal-backdrop.visible')) escape();
    await until(() => !visible('.citation-bubble') && !visible('.modal-backdrop.visible'), 'dialog release');
    if (editor.getText() !== original) editor.undo();
    await sleep(180);
    if (editor.getText() !== original) throw Error('Undo did not restore the original fixture');
  };
  const choose = async (needle: string) => {
    const start = editor.getText().indexOf(needle);
    if (start === -1) throw Error('Missing fixture target ' + needle);
    const anchor = start + 1;
    editor.jumpToLine(view.state.doc.lineAt(anchor).number);
    view.dispatch({ selection: { anchor }, scrollIntoView: true });
    editor.focus();
    await sleep(450);
    return anchor;
  };
  async function open(spec: (typeof edits)[number], target = spec.before) {
    const anchor = await choose(target);
    await capture();
    if (spec.name === 'citation') {
      const rect = view.coordsAtPos(anchor);
      if (!rect) throw Error('Citation out of view');
      view.contentDOM.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true,
        clientX: rect.left, clientY: (rect.top + rect.bottom) / 2, detail: 1 }));
    } else await app.editObjectAtCursor();
    await until(() => visible(spec.apply), spec.name);
    await capture();
    await sleep(340);
    const inputs = [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      '.modal-backdrop.visible .wb-cell-table input,.modal-backdrop.visible #fig-mcap,.citation-bubble .ci-note')];
    const input = inputs.find(el => el.value === (spec.name === 'citation' ? 'pp. 32–35' : spec.before));
    if (!input || input.readOnly || !input.getClientRects().length) {
      report.details[spec.name + 'Inputs'] = inputs.map(el => el.value);
      throw Error('Missing editable input ' + spec.name);
    }
    const apply = document.querySelector<HTMLButtonElement>(spec.apply)!;
    return { apply, input };
  }
  function set(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
    input.focus();
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  }
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onReject);
  try {
    if (!original.startsWith('% texline-fidelity-fixture') || !app.currentFilePath.endsWith('\\canopy-fidelity.tex')) {
      throw Error('Unexpected fixture');
    }
    app.settings.autoCompileMode = 'manual';
    app.settings.reduceMotion = false;
    app.settings.language = 'zh';
    app.applyLanguageUi();
    app.applySettingsToDom();
    await bridge.invoke('window.setBounds', { target: 'editor', x: 32, y: 34, width: 1780, height: 1140,
      maximized: false, animate: false });
    if (app.settings.showOutline) app.toggleSidebar();
    await app.setWindowLayoutMode('single', false);
    await app.refreshArticleAndSymbols();
    await until(() => app.embeddedPdf?.getCurrentViewSummary().totalPages, 'fixture PDF', 18000);
    await sleep(460);
    await shot('original');
    const dockGlass = document.querySelector('#emb-pdf-dock > .bubble-glass');
    const dockId = dockGlass && getComputedStyle(dockGlass).backdropFilter.match(/tl-lg-lens-\d+/)?.[0];
    check('pdf.refraction', !!dockId && !!document.getElementById(dockId)?.querySelector('feDisplacementMap'));
    check('pristine', !editor.isDirty() && editor.getText() === original);
    for (const spec of edits) {
      const { name, before, after } = spec;
      try {
        const version = editor.getDocVersion();
        const initial = await open(spec);
        if (name === 'citation') {
          const names = [...document.querySelectorAll('.ci-row')].map(row => row.textContent);
          report.details.names = names;
          check('citation.metadata', names.length === 2 && names[0]?.includes('Smith') &&
            names[1]?.includes('Jones') && names[1]?.includes('Wang') && names[1]?.includes('2022'));
          check('citation.noOpDisabled', initial.apply.disabled);
          initial.apply.click();
          escape();
        } else {
          check(name + '.enabled', !initial.apply.disabled);
          if (name === 'figure') {
            await until(() => [...document.querySelectorAll<HTMLImageElement>('.fig-thumb img')]
              .filter(img => img.naturalWidth > 0).length === 2, 'both figure thumbnails');
          }
          initial.apply.click();
        }
        await sleep(310);
        const untouched = editor.getText() === original && !editor.isDirty() && version === editor.getDocVersion();
        check(name + '.noOp', untouched);
        if (!untouched) await write(name + '-noop-failure', { original, actual: editor.getText() });
        await cleanup();
        recording = record;
        const edit = await open(spec);
        await capture();
        if (name === 'table') check('table.cursorCell', document.activeElement === edit.input);
        if (name === 'table') check('table.nested', document.querySelector<HTMLInputElement>('#tb-cap')?.value === 'Two samples of \\textbf{canopy} cover');
        if (name === 'citation') check('citation.form', document.querySelector<HTMLSelectElement>('.ci-form')?.value === 'parencite');
        const glassId = () => {
          const box = edit.apply.closest('.workbench-box');
          return box && getComputedStyle(box).backdropFilter.match(/tl-lg-lens-\d+/)?.[0];
        };
        if (name !== 'citation') {
          const id = glassId();
          check(name + '.refraction', !!id && document.getElementById(id)?.querySelectorAll('feDisplacementMap').length === 1);
        }
        await shot(name);
        if (name === 'table') {
          const theme = document.documentElement.classList;
          const dark = theme.contains('theme-dark');
          const old = glassId();
          try {
            theme.toggle('theme-dark', !dark);
            await sleep(390);
            await shot(dark ? 'table-light' : 'table-dark');
            check('table.themeRefresh', !!old && !!glassId() && old !== glassId() && !document.getElementById(old));
          } finally {
            theme.toggle('theme-dark', dark);
            await sleep(390);
          }
        }
        await capture();
        const visibleText = name === 'citation' ? 'pp. 44–49' : after;
        if (recording) {
          const prefix = name === 'figure' ? before.length : name === 'citation' ? 4 : name === 'matrix' ? 2 : 1;
          for (let i = prefix; i < visibleText.length; i++) {
            set(edit.input, visibleText.slice(0, i));
            await capture();
            await sleep(75);
          }
        }
        set(edit.input, visibleText);
        await sleep(340);
        await capture();
        if (name === 'table') {
          const detail = document.querySelector<HTMLDetailsElement>('.tb-detail')!;
          check('table.lens', !!visible('.tb-lens'));
          check('table.collapsed', !detail.open && !visible('#tb-code-preview'));
          check('table.delta', edit.input.classList.contains('tb-dirty') &&
            document.querySelector('.tb-delta')?.textContent === before + ' → ' + after);
          detail.open = true;
          await sleep(120);
          check('table.sourceDiff', document.querySelector('#tb-code-preview mark')?.textContent === after);
          detail.open = false;
          await sleep(100);
          check('table.release', !document.querySelector('#tb-code-preview')?.childNodes.length);
        }
        if (name === 'figure') {
          const thumb = document.querySelector('.fig-thumb img');
          const cards = document.querySelectorAll<HTMLButtonElement>('.fig-card');
          cards[1].click(); cards[0].click();
          check('figure.reuse', !!thumb && thumb === document.querySelector('.fig-thumb img'));
          const range = document.querySelector<HTMLInputElement>('#fig-sel-panel input[type=range]')!;
          const change = (value:string) => { range.value=value; range.dispatchEvent(new Event('input',{bubbles:true})); };
          change('0.64');
          check('figure.slide', document.querySelector<HTMLInputElement>('#fs-width')?.value === '0.64\\linewidth');
          change('0.70');
          check('figure.widthRestore', document.querySelector<HTMLInputElement>('#fs-width')?.value === '0.70\\linewidth');
        }
        await shot(name + '-edited');
        if (name === 'figure') {
          const drag = (a: number,b: number) => {
            const dataTransfer = new DataTransfer();
            const cards = document.querySelectorAll<HTMLButtonElement>('.fig-card');
            cards[a].dispatchEvent(new DragEvent('dragstart',{dataTransfer,bubbles:true}));
            cards[b].dispatchEvent(new DragEvent('drop',{dataTransfer,bubbles:true}));
          };
          drag(0,1);
          check('figure.order',document.querySelector('.fig-cap')?.textContent === 'Valley');
          drag(1,0);
          check('figure.orderRestore',document.querySelector('.fig-cap')?.textContent === 'Ridge');
        }
        check(name + '.editEnabled', !edit.apply.disabled);
        const lastGlass = glassId();
        edit.apply.click();
        await capture();
        await sleep(360);
        await capture();
        if (name !== 'citation') check(name + '.lensReleased', !!lastGlass && !document.getElementById(lastGlass));
        const edited = editor.getText(), expected = original.replace(before, after);
        await write(name + '-source', { edited });
        check(name + '.exact', edited === expected && editor.isDirty());
        await shot(name + '-applied');
        await capture();
        recording = false;
        if (edited === original) throw Error('No edit applied');
        editor.undo();
        check(name + '.undo', editor.getText() === original && !editor.isDirty());
        editor.redo();
        check(name + '.redo', editor.getText() === expected && editor.isDirty());
        editor.undo();
        check(name + '.undoAgain', editor.getText() === original && !editor.isDirty());
      } catch (err) {
        recording = false;
        report.errors.push(name + ' ' + String(err));
        await shot(name + '-failure');
      }
      await cleanup();
    }
    const figure = edits[1];
    try {
      await open(figure);
      const texStart = performance.now();
      document.querySelector<HTMLButtonElement>('#fig-tex')!.click();
      // Preserve the original performance gate even if the product eventually
      // returns a valid preview. Observe a late preview until its own timeout.
      await until(() => visible('#fig-tex-view canvas') || performance.now() - texStart >= 26000,
        'compiled figure latency', 27000);
      check('figure.under26s', visible('#fig-tex-view canvas') && performance.now() - texStart <= 26000);
      if (!visible('#fig-tex-view canvas')) await shot('figure-preview-late');
      await until(() => visible('#fig-tex-view canvas'), 'compiled figure', 85000);
      report.details.figureTexMs = Math.round(performance.now() - texStart);
      const canvas = document.querySelector<HTMLCanvasElement>('#fig-tex-view canvas')!;
      check('figure.tex', canvas.width > 100 && canvas.height > 40);
      await sleep(380);
      await shot('figure-tex');
      escape();
      await sleep(360);
      check('figure.released', !canvas.width && !canvas.height && !canvas.isConnected);
    } catch (err) {
      report.errors.push(String(err));
      report.details.preview = document.querySelector('#fig-tex-view')?.textContent;
      await shot('figure-tex-failure');
    }
    await cleanup();

    // The Python probe changes the file on disk while each dialog is alive.
    // No test hook invokes sync, invalidates the modal or changes its guard.
    for (const spec of edits) {
      const { name, after } = spec;
      try {
        const { input, apply } = await open(spec);
        set(input, after);
        await sleep(130);
        check(name + '.beforeRace', !apply.disabled);
        await write('race-' + name, { ready: true });
        const external = '% external ' + name + '\n' + original;
        await until(() => editor.getText() === external, 'external reload ' + name, 10000);
        apply.click();
        await sleep(240);
        check(name + '.external', editor.getText() === external && !editor.isDirty());
        if (visible('.modal-backdrop.visible') || visible('.citation-bubble')) escape();
        await write('restore-' + name, { ready: true });
        await until(() => editor.getText() === original && !editor.isDirty(), 'disk restore ' + name, 10000);
        check(name + '.restored', !editor.isDirty());
      } catch (err) {
        report.errors.push(String(err));
        await shot(name + '-race-failed');
        break;
      }
    }
    check('main.pristine', editor.getText() === original && !editor.isDirty());
    if (!await app.openFileByPath(folder + 'field-notes.tex')) throw Error('Could not open child');
    await app.refreshArticleAndSymbols();
    const chapter = editor.getText();
    const cite = edits[3];
    const plain = await open(cite);
    const form = document.querySelector<HTMLSelectElement>('.ci-form')!;
    const names = [...form.options].map(option => option.value);
    report.details.chapterForms = names;
    check('chapter.biblatex', form.value === 'cite' && names.includes('parencite') && !names.includes('citep'));
    form.value = 'parencite';
    form.dispatchEvent(new Event('change', { bubbles: true }));
    await sleep(300);
    await shot('chapter');
    plain.apply.click();
    check('chapter.command', editor.getText() === chapter.replace('\\cite[', '\\parencite['));
    if (editor.getText() !== chapter) editor.undo();
    check('chapter.undo', editor.getText() === chapter && !editor.isDirty());
    if (visible('.citation-bubble')) escape();
    const group = await open(cite, 'jones2022');
    set(group.input, 'pp. 40–41');
    await sleep(300);
    report.details.groupNote = { visible: group.input.clientWidth, full: group.input.scrollWidth, left: group.input.scrollLeft };
    check('chapter.noteVisible', group.input.scrollLeft === 0 && group.input.scrollWidth <= group.input.clientWidth);
    await shot('chapter-group');
    group.apply.click();
    const edited = chapter.replace('[pp.~32--35]{jones2022}', '[pp.~40--41]{jones2022}');
    check('chapter.group', edited !== chapter && editor.getText() === edited);
    if (editor.getText() !== chapter) editor.undo();
    check('chapter.groupUndo', editor.getText() === chapter && !editor.isDirty());
    if (visible('.citation-bubble')) escape();
    if (!await app.openFileByPath(folder + 'canopy-fidelity.tex')) throw Error('Could not return to main');
    await sleep(500);
    check('released', !document.querySelector('.modal-backdrop.visible,.citation-bubble,[data-edit-citation]') &&
      [...document.querySelectorAll('.modal-backdrop')].every(element => staticBackdrops.has(element)));
    // Only exercise the private synthetic document after the original fidelity checks.
    await until(() => app.embeddedPdf?.getCurrentViewSummary().totalPages, 'lens PDF', 18000);
    const lens = (node: Element) => {
      const id = getComputedStyle(node).backdropFilter.match(/tl-lg-lens-\d+/)?.[0];
      return id ? document.getElementById(id) : null;
    };
    const single = (node: Element) => lens(node)?.querySelectorAll('feDisplacementMap').length === 1;
    const box = (node: Element) => {
      const b = node.getBoundingClientRect();
      return [b.x,b.y,b.width,b.height].map(Math.round);
    };
    const pane = app.embeddedPdf!;
    if ('report' in pane) throw new Error('This WebView PDF test requires compatibility mode');
    const findText = () => Array.from(document.querySelectorAll('#emb-pdf-scroll .pdf-text-layer span'))
      .find(e => /two sites|Canopy structure/i.test(e.textContent || ''));
    await until(findText,'selectable text');
    const range = document.createRange();
    range.selectNodeContents(findText()!);
    const selection = window.getSelection()!;
    selection.removeAllRanges();
    selection.addRange(range);
    pane['inspectTextSelection']();
    const pill = document.getElementById('emb-pdf-sel-pill')!;
    await sleep(350);
    const pickFilter = lens(pill);
    check('glass.selection', single(pill) && pill.classList.contains('visible') && !!pickFilter?.querySelector('feGaussianBlur'));
    report.details.selectionBox = box(pill);
    await shot('lens-pdf');
    selection.removeAllRanges();
    pane['hideSelectionPill']();
    await sleep(220);
    check('glass.selectionRelease', !!pickFilter && !pickFilter.isConnected);

    const ann = pane['annManager'];
    const note = await ann.addAnnotation({page:1, xPt:90, yPt:100, wPt:45, hPt:14, sourceLine:9,
      sourceFile:app.currentFilePath, excerpt:'matched stands', comment:'Check sampling interval'});
    const seg = document.getElementById('emb-ann-seg')!;
    const orig = document.getElementById('emb-ann-orig')!, annotated = document.getElementById('emb-ann-view')!;
    await sleep(350);
    const annFilter = lens(seg);
    check('glass.switch', !!note && single(seg) && orig.getAttribute('aria-pressed') === 'true');
    report.details.switchBox = box(seg);
    await shot('lens-original');
    annotated.click();
    check('glass.pending', orig.getAttribute('aria-pressed') === 'true');
    await until(() => ann.getViewMode() === 'annotated', 'annotated PDF', 40000);
    await sleep(430);
    check('glass.annotated', annotated.getAttribute('aria-pressed') === 'true' && lens(seg) === annFilter &&
      new DOMMatrix(getComputedStyle(seg,'::after').transform).m41 > 30);
    await shot('lens-annotated');
    orig.click();
    await until(() => ann.getViewMode() === 'original', 'original PDF', 15000);
    await sleep(300);
    check('glass.original', orig.getAttribute('aria-pressed') === 'true' && annotated.getAttribute('aria-pressed') === 'false');
    if (note) await ann.deleteAnnotation(note.id);
    await sleep(220);
    check('glass.switchRelease', !!annFilter && !annFilter.isConnected);

    const pos = original.indexOf('84.9');
    view.dispatch({selection:{anchor:pos},scrollIntoView:true});
    await sleep(280);
    app.contextChips.update(view,false,true);
    app.agentOptics?.update({active:true,phase:'editing',clientName:'Codex',line:23});
    await sleep(460);
    const chip = document.querySelector('.ambient-chip-bar.visible .ambient-chip-btn');
    const pilot = document.getElementById('ai-pilot-capsule');
    const chipFilter = chip && lens(chip), pilotFilter = pilot && lens(pilot);
    check('glass.chip', !!chip && single(chip));
    check('glass.pilot', !!pilot && single(pilot) && !pilot.querySelector('.ai-pilot-needle')?.getAnimations().some(a=>a.playState==='running'));
    if (chip && pilot) report.details.actions = [box(chip),box(pilot)];
    await shot('lens-actions');
    app.contextChips.hide();
    app.agentOptics?.clearImmediate();
    await sleep(240);
    check('glass.actionsRelease', !!chipFilter && !chipFilter.isConnected && !!pilotFilter && !pilotFilter.isConnected);

    const theme = document.documentElement.classList, dark = theme.contains('theme-dark');
    const caps = [...document.querySelectorAll('.focus-topbar .focus-capsule')];
    try {
      app.setFocusMode(true);
      await sleep(360);
      app.setFocusBarVisible(true);
      await sleep(420);
      check('glass.focus', caps.length === 3 && caps.every(single) &&
        [caps[0],caps[2]].every(c=>!lens(c)?.querySelector('feGaussianBlur')));
      check('glass.title', caps[1]?.classList.contains('focus-island-pill') &&
        Number(lens(caps[1])?.querySelector('feGaussianBlur')?.getAttribute('stdDeviation')) >= 3 &&
        getComputedStyle(caps[1]).backgroundImage.includes('linear-gradient'));
      report.details.caps = caps.map(box);
      await shot('lens-focus');
      theme.toggle('theme-dark',!dark);
      await sleep(400);
      await shot('lens-focus-alt');
      const ids = caps.map(lens);
      app.setFocusBarVisible(false);
      await sleep(350);
      check('glass.focusRelease', ids.every(item=>!!item && !item.isConnected) && caps.every(c=>getComputedStyle(c).opacity==='0'));
      theme.add('reduce-motion');
      app.setFocusBarVisible(true);
      await sleep(240);
      check('glass.reduce', caps.every(c=>!lens(c)));
    } finally {
      theme.remove('reduce-motion');
      theme.toggle('theme-dark',dark);
      app.setFocusMode(false);
    }
    check('completed', editor.getText() === original && !editor.isDirty());
  } catch (err) {
    report.errors.push(String(err));
    await shot('failed').catch(() => {});
  } finally {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onReject);
    try { await write('fidelity', report); }
    finally { await bridge.invoke('window.close'); }
  }
}
