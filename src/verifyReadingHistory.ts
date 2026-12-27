// Run only in an isolated --verify-dir using tools/verify_reading_history.py.
import { bridge } from './bridge/nativeBridge';
import type { TeXlineAppInstance } from './main';

const delay = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function verifyReadingHistory(app: TeXlineAppInstance, dir: string) {
  const folder = dir.replace(/[\\/]+$/, '') + '\\', ed = app.editor;
  const checks: Record<string, boolean> = {}, data: Record<string, unknown> = {};
  const errors: string[] = [];
  const check = (name: string, ok: unknown) => { checks[name] = Boolean(ok); if (!ok) errors.push(name); };
  const shot = (name: string) => bridge.invoke('debug.capturePng', {target: 'editor', path: folder + name + '.png'});
  const until = async (test: () => boolean, msg: string, ms = 6500) => {
    const end = performance.now() + ms;
    while (!test()) { if (performance.now() > end) throw Error(msg); await delay(45); }
  };
  const move = async (delta: -1 | 1) => {
    ed.focus();
    const event = new KeyboardEvent('keydown', {key: delta < 0 ? 'ArrowLeft' : 'ArrowRight',
      altKey: true, bubbles: true, cancelable: true});
    ed.view.contentDOM.dispatchEvent(event);
    if (!event.defaultPrevented) throw Error('History shortcut was not consumed');
    await until(() => !app['reading']?.busy, 'History did not settle', 20000);
    await delay(410);
  };
  const line = () => ed.getCurrentLineCol().line;
  const cursorVisible = () => {
    const box = ed.view.coordsAtPos(ed.view.state.selection.main.head);
    const viewport = ed.view.scrollDOM.getBoundingClientRect();
    return !!box && box.top >= viewport.top && box.bottom <= viewport.bottom;
  };
  const original = ed.getText();
  try {
    if (!original.startsWith('% reading-history-fixture') || !app.currentFilePath.endsWith('reading-fixture.tex'))
      throw Error('Isolated fixture required');
    app.settings.autoCompileMode = 'manual';
    app.settings.reduceMotion = false;
    app.applySettingsToDom();
    await bridge.invoke('window.setBounds', {target:'editor',x:60,y:55,width:1660,height:1000,maximized:false,animate:false});
    await delay(420);
    await app.refreshArticleAndSymbols();
    const section = ed.getHeadings().find(s => s.title === 'Proofs')!;
    const lemma = app.articleStruct!.theorems.find(t => t.label === 'lem:bound')!;
    const file = app.currentFilePath, view = ed.view, secLine = section.line + 42;
    await app.pinTheoremObject(lemma);
    app.setSectionScope(section);
    ed.jumpToLine(secLine);
    const pos = view.state.doc.line(secLine);
    view.dispatch({selection:{anchor:pos.from+10, head:pos.from+2}});
    await delay(510);
    const scroll = ed.getScrollTop();
    data.before = {scroll, line: line(), section: section.title, anchor:pos.from+10, head:pos.from+2};
    await shot('before');
    const hit = await app.gotoDefinitionAtCursor(original.indexOf('ref{lem:bound}') + 6);
    check('definition', hit && line() === lemma.startLine && !app.scopedHeading);
    await delay(380);
    app.pinnedRef?.close();
    await move(-1);
    const selection = view.state.selection.main;
    data.after = {scroll: ed.getScrollTop(), line:line(), section:app.scopedHeading?.title, anchor:selection.anchor, head:selection.head};
    check('section', app.scopedHeading?.title === section.title);
    check('reverseSelection', selection.head === pos.from+2 && selection.anchor === pos.from+10);
    check('scroll', scroll > 0 && Math.abs(ed.getScrollTop()-scroll)<2);
    check('pin', app.pinnedRef?.getTarget()?.label === lemma.label);
    await shot('back');
    await move(1);
    check('forward', line() === lemma.startLine && !app.scopedHeading && !app.pinnedRef?.isOpen());
    const graph = await app.getPaperGraph();
    const target = graph.nodes.find(n => n.kind === 'section' && n.title === section.title);
    if (!target) throw Error('Missing section');
    await app.openPaperMap(target.id, 'relations');
    await delay(440);
    document.querySelector<HTMLElement>('.paper-map [data-pm-action="source"]')?.click();
    await delay(330);
    check('mapJump', line() === section.line && !document.querySelector('.paper-map'));
    await move(-1);
    check('mapBack', line() === lemma.startLine);
    const external = folder + 'external.tex';
    await app['followReadingSource'](external, 21);
    check('external', app.currentFilePath === external && line() === 21);
    await move(-1);
    check('crossBack', app.currentFilePath === file && line() === lemma.startLine);
    await move(1);
    check('crossForward', app.currentFilePath === external && line() === 21);
    await move(-1);
    await app['followReadingSource']('', secLine);
    const before = ed.getText(), insertion = '% Unsaved edit\n';
    view.dispatch({ changes: {from:0, insert:insertion} });
    await move(-1);
    check('editedLine', line() === lemma.startLine + 1 && ed.isDirty() && ed.getText() === insertion + before);
    await move(1);
    check('editedForward', line() === secLine + 1 && ed.isDirty());
    ed.undo();
    check('singleUndo', ed.getText() === before && !ed.isDirty());
    await app['followReadingSource']('', lemma.startLine);
    await app.setWindowLayoutMode('single', false);
    const result = await app.compileCurrentFile(false, 'pdflatex');
    check('compiled', !!result?.ok);
    await until(() => !!app.embeddedPdf?.getReadingCenter(app.currentPdfPath), 'No embedded PDF', 16000);
    const pdf = app.embeddedPdf!, pdfPath = app.currentPdfPath;
    await pdf.restoreReadingCenter(pdfPath, {page:2,x:.61,y:.34,fit:'actual',scale:1.55});
    await delay(450);
    const start = pdf.getReadingCenter(pdfPath)!;
    const ok = await app.triggerForwardSync({line:secLine,col:0});
    await delay(420);
    const end = pdf.getReadingCenter(pdfPath)!;
    check('pdfJump', ok && end.page !== start.page);
    await pdf.restoreReadingCenter(pdfPath, {...end, fit:'actual',scale:1.10});
    await delay(360);
    await move(-1);
    const back = pdf.getReadingCenter(pdfPath)!;
    check('pdfCenter', back.page === start.page && Math.hypot(start.x-back.x, start.y-back.y)<.004 && back.scale === start.scale);
    await shot('pdf-back');
    await move(1);
    const fwd = pdf.getReadingCenter(pdfPath)!;
    check('pdfForward', fwd.page === end.page && Math.abs(fwd.scale-1.10)<.002);
    data.pdf = {start,end,back,fwd};
    data.built = app['localBuiltPdfPath'];
    await app.setWindowLayoutMode('dual', false);
    await app.openSeparatePdfWindow(false);
    await delay(1300);
    data.window = await bridge.invoke('window.getBounds', {target:'pdf'});
    await bridge.invoke('debug.capturePng', {target:'pdf', path:folder+'dual.png'}).catch(() => {});
    await until(() => !!app['readingPdf']?.center, 'No second-window PDF center', 16000);
    await bridge.invoke('window.pdfRestoreState', {pdfPath, pdfCenter: start});
    await until(() => app['readingPdf']?.center.page === start.page, 'Second-window PDF restore');
    await delay(400);
    const twin = app['readingPdf']?.center;
    await app.triggerForwardSync({line: secLine, col: 0, focusPdf:false});
    await until(() => app['readingPdf']?.center.page !== start.page, 'Second-window PDF forward');
    await move(-1);
    await delay(540);
    const returned = app['readingPdf']?.center;
    check('dualPdf', returned && twin && returned.page === twin.page && returned.scale === twin.scale &&
      Math.hypot(twin.x-returned.x, twin.y-returned.y)<.004);
    data.dual = {twin, returned};
    await bridge.invoke('window.closePdf');
    check('unchanged', ed.getText() === original && !ed.isDirty());
    app.settings.reduceMotion = true;
    app.applySettingsToDom();
    await app['followReadingSource']('', secLine);
    await delay(50);
    check('reducedMotion', !document.querySelector('.reading-depart,[data-line-motion]'));
    await move(-1);
    check('released', !document.querySelector('.reading-depart,[data-line-motion]'));

    // Freeze the old sentence in a new appendix and rewrite it in place.
    // Every mutation stays inside the private, never-saved editor buffer.
    const oldRow = view.state.doc.line(secLine);
    const newRow = 'Revised argument using the same bound.\\par';
    const rewritten = (original.slice(0, oldRow.from) + newRow + original.slice(oldRow.to))
      .replace('\\end{document}', '\\appendix\n\\section{Prior argument}\n' + oldRow.text + '\n\\end{document}');
    ed.setCursorPosition(secLine, 4);
    await app['followReadingSource']('', lemma.startLine);
    ed.replaceRangeAtomic(0, original.length, rewritten, 0);
    await move(-1);
    check('rewriteContext', line() === secLine && view.state.doc.line(line()).text === newRow &&
      ed.getCurrentLineCol().col === 4 && ed.getText() === rewritten);
    check('rewriteVisible', cursorVisible());
    await shot('rewrite-back');
    ed.undo();
    check('rewriteUndo', ed.getText() === original && !ed.isDirty());

    ed.setCursorPosition(secLine, 0);
    await app['followReadingSource']('', lemma.startLine);
    ed.replaceRangeAtomic(oldRow.from, oldRow.from, '% 前言\n'.repeat(300), 0);
    await move(-1);
    check('insertAtAnchor', line() === secLine + 300 && view.state.doc.line(line()).text === oldRow.text &&
      ed.getCurrentLineCol().col === 0);
    check('insertVisible', cursorVisible());
    data.insert = { scroll: ed.getScrollTop(), line: line(), box: view.coordsAtPos(view.state.selection.main.head),
      viewport: view.scrollDOM.getBoundingClientRect().toJSON() };
    await shot('insert-back');
    ed.undo();
    check('insertUndo', ed.getText() === original && !ed.isDirty());

    await app.refreshArticleAndSymbols();
    await app.pinTheoremObject(lemma);
    ed.setCursorPosition(secLine, 1);
    await app['followReadingSource']('', lemma.startLine);
    const label = original.indexOf('\\label{lem:bound}');
    if (label < 0) throw Error('Missing pin fixture');
    ed.replaceRangeAtomic(label, label + '\\label{lem:bound}'.length, '\\label{lem:revised}', 0);
    await move(-1);
    check('deletedPin', line() === secLine && !app.pinnedRef?.isOpen());
    ed.undo();
    check('pinUndo', ed.getText() === original && !ed.isDirty());

    // Exercise the editor-to-Win32 subscription, not just the file.watch RPC.
    const child = folder + 'probe-open.tex', second = folder + 'probe-omitted.tex';
    const write = (path: string, text: string) => bridge.invoke('debug.writeText', { path, text });
    await write(child, '\\section{Old heading}\\label{sec:old}\n');
    await write(second, '\\section{Excluded appendix}\\label{sec:app}\n');
    const draft = '\\documentclass{book}\n\\includeonly{probe-open}\n\\begin{document}\n' +
      '\\include{probe-open}\n\\include{probe-omitted}\n\\end{document}\n';
    ed.replaceRangeAtomic(0, ed.getDocLength(), draft, 0);
    await app.refreshArticleAndSymbols();
    const project = await app.getPaperGraph();
    const compile = await app.getPaperGraph(undefined, undefined, 'compile');
    const selected = project.nodes.find(n => n.label === 'sec:old');
    check('projectAndCompile', !!selected && project.nodes.some(n => n.label === 'sec:app') &&
      compile.nodes.some(n => n.label === 'sec:old') && !compile.nodes.some(n => n.label === 'sec:app') &&
      compile.coverage?.excludedFiles.length);
    await app.openPaperMap(selected?.id, 'overview');
    await until(() => !!document.querySelector('.paper-map')?.textContent?.includes('Old heading'), 'Old chapter missing');
    await delay(520);
    await shot('map-before-child');
    await write(child, '\\section{Revised methods}\\label{sec:new}\n');
    await until(() => !!document.querySelector('.paper-map')?.textContent?.includes('Revised methods'),
      'External subfile edit did not reach the map', 8500);
    await delay(520);
    await shot('map-after-child');
    const fresh = await app.getPaperGraph();
    check('updatedChild', !fresh.nodes.some(n => n.label === 'sec:old') &&
      fresh.nodes.some(n => n.label === 'sec:new') && ed.getText() === draft);
    app.closePaperMap();
    await until(() => !document.querySelector('.paper-map'), 'Map not closed');
    check('unsubscribed', !app['watchingPaper']);
    ed.undo();
    check('draftPreserved', ed.getText() === original && !ed.isDirty());

  } catch (e) {
    errors.push(String(e));
    data.actual = { mode:app.settings.windowLayoutMode, current:app.currentPdfPath, remote:app['readingPdf'],
      status:app['lastReportedPdfState'] };
    await shot('reading-failure').catch(() => {});
  } finally {
    try {
      await bridge.invoke('debug.writeText', {path:folder + 'reading-history.json', text:JSON.stringify({checks,errors,data}, null, 2)});
    } finally { await bridge.invoke('window.close'); }
  }
}
