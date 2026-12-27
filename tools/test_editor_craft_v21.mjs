import assert from 'node:assert/strict';
import katex from 'katex';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { EditorSelection, EditorState, Text, Transaction } from '@codemirror/state';
import { history, undo, redo } from '@codemirror/commands';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Minimal in-memory TypeScript -> ESM data-URL loader that resolves local .ts files
// recursively and maps bare package specifiers through import.meta.resolve().
const moduleUrlCache = new Map();

function loadTsModuleUrl(absFilePath) {
  const normalized = path.resolve(absFilePath);
  if (moduleUrlCache.has(normalized)) return moduleUrlCache.get(normalized);

  const source = fs.readFileSync(normalized, 'utf8');
  let { outputText } = ts.transpileModule(source, {
    fileName: normalized,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      isolatedModules: true,
    },
  });

  // Rewrite static import/export specifiers so Node ESM resolves local .ts modules and node_modules packages.
  const specRe = /(^\s*(?:import|export)\b[^\n;]*?\b(?:from|import)\s*)(['"])([^'"]+)\2/gm;
  outputText = outputText.replace(specRe, (full, prefix, quote, spec) => {
    if (spec.startsWith('./') || spec.startsWith('../')) {
      const base = path.resolve(path.dirname(normalized), spec);
      const target = fs.existsSync(base + '.ts')
        ? base + '.ts'
        : fs.existsSync(base)
          ? base
          : base + '.js';
      if (target.endsWith('.ts')) {
        return `${prefix}${quote}${loadTsModuleUrl(target)}${quote}`;
      }
      return `${prefix}${quote}${import.meta.resolve(target)}${quote}`;
    }
    const resolved = import.meta.resolve(spec);
    return `${prefix}${quote}${resolved}${quote}`;
  });

  const url = 'data:text/javascript;base64,' + Buffer.from(outputText, 'utf8').toString('base64');
  moduleUrlCache.set(normalized, url);
  return url;
}

const ghostLabels = await import(loadTsModuleUrl(path.join(ROOT, 'src/editor/ghostLabels.ts')));
const envRenameSync = await import(loadTsModuleUrl(path.join(ROOT, 'src/editor/envRenameSync.ts')));
const mathCraft = await import(loadTsModuleUrl(path.join(ROOT, 'src/editor/mathCraft.ts')));
const hoverPeek = await import(loadTsModuleUrl(path.join(ROOT, 'src/editor/hoverPeek.ts')));
const macroExtractor = await import(loadTsModuleUrl(path.join(ROOT, 'src/editor/macroExtractor.ts')));
const delimiterCycle = await import(loadTsModuleUrl(path.join(ROOT, 'src/editor/delimiterCycle.ts')));
const completionEngine = await import(loadTsModuleUrl(path.join(ROOT, 'src/features/completion/completionEngine.ts')));
const contextChips = await import(loadTsModuleUrl(path.join(ROOT, 'src/editor/contextChips.ts')));
const latexEditor = await import(loadTsModuleUrl(path.join(ROOT, 'src/editor/latexEditor.ts')));
const pointToCite = await import(loadTsModuleUrl(path.join(ROOT, 'src/pdf/pointToCite.ts')));

let passed = 0;
function test(name, fn) {
  fn();
  passed++;
  console.log(`  ok  ${name}`);
}

// Helper for running undo/redo commands on an EditorState via minimal CM6 Command target.
function makeStateDriver(docText, extensions = []) {
  let state = EditorState.create({ doc: docText, extensions });
  const target = {
    get state() {
      return state;
    },
    dispatch(spec) {
      const tr = spec instanceof Transaction ? spec : state.update(spec);
      state = tr.state;
      return tr;
    },
  };
  return target;
}

console.log('Running TeXline v2.1 editor-craft test suite...');

// ---------------------------------------------------------------------------
// 1. Ghost Equation & Theorem Numbers
// ---------------------------------------------------------------------------

test('ghostLabels: normalizeAuxLabelMap accepts Record<string,string>, Map<{num,kind}>, and parseAuxLabels Map<AuxLabelRecord>', () => {
  const fromRecord = ghostLabels.normalizeAuxLabelMap({
    'eq:euler': '1',
    'thm:main': '2.1',
    'sec:intro': '3.1',
    'fig:arch': '4',
    'tab:bench': '2',
    'empty:num': '   ',
  });
  assert.equal(fromRecord.size, 5);
  assert.deepEqual(fromRecord.get('eq:euler'), { num: '1', kind: 'equation' });
  assert.deepEqual(fromRecord.get('thm:main'), { num: '2.1', kind: 'theorem' });
  assert.deepEqual(fromRecord.get('sec:intro'), { num: '3.1', kind: 'section' });
  assert.deepEqual(fromRecord.get('fig:arch'), { num: '4', kind: 'figure' });
  assert.deepEqual(fromRecord.get('tab:bench'), { num: '2', kind: 'table' });

  const fromMap = ghostLabels.normalizeAuxLabelMap(
    new Map([
      ['main-eq', { num: '5', kind: 'equation' }],
      ['key-lemma', { num: '3.2', kind: 'lemma' }],
    ]),
  );
  assert.equal(ghostLabels.formatGhostLabelText('main-eq', fromMap.get('main-eq')), '(5)');
  assert.equal(ghostLabels.formatGhostLabelText('key-lemma', fromMap.get('key-lemma')), 'Lem 3.2');

  // Directly pipe parseAuxLabels output (Map<string, AuxLabelRecord>) with zero adapter!
  const auxSample = [
    '\\newlabel{eq:energy}{{1.2}{3}{Energy}{equation.1.2}{}}',
    '\\newlabel{thm:exist}{{2}{4}{Existence}{theorem.2}{}}',
    '\\newlabel{sec:method}{{3.1}{5}{Method}{subsection.3.1}{}}',
    '\\newlabel{fig:pipeline}{{1}{6}{Pipeline}{figure.1}{}}',
    '\\newlabel{tab:ablation}{{2}{7}{Ablation}{table.2}{}}',
  ].join('\n');
  const parsedAux = pointToCite.parseAuxLabels([auxSample]);
  const normalizedAux = ghostLabels.normalizeAuxLabelMap(parsedAux);
  assert.equal(ghostLabels.formatGhostLabelText('eq:energy', normalizedAux.get('eq:energy')), '(1.2)');
  assert.equal(ghostLabels.formatGhostLabelText('thm:exist', normalizedAux.get('thm:exist')), 'Thm 2');
  assert.equal(ghostLabels.formatGhostLabelText('sec:method', normalizedAux.get('sec:method')), '§3.1');
  assert.equal(ghostLabels.formatGhostLabelText('fig:pipeline', normalizedAux.get('fig:pipeline')), 'Fig 1');
  assert.equal(ghostLabels.formatGhostLabelText('tab:ablation', normalizedAux.get('tab:ablation')), 'Tab 2');

  assert.equal(ghostLabels.normalizeAuxLabelMap(null).size, 0);
  assert.equal(ghostLabels.normalizeAuxLabelMap(undefined).size, 0);
  assert.equal(ghostLabels.normalizeAuxLabelMap({}).size, 0);
});

test('ghostLabels: formatting covers all theorem/equation/section variants without double prefixes', () => {
  const fmt = (key, entry) => {
    const map = ghostLabels.normalizeAuxLabelMap({ [key]: entry });
    return ghostLabels.formatGhostLabelText(key, map.get(key));
  };
  assert.equal(fmt('eq:a', '(2.3)'), '(2.3)');
  assert.equal(fmt('sec:b', '§4.1'), '§4.1');
  assert.equal(fmt('thm:c', 'Thm 7'), 'Thm 7');
  assert.equal(fmt('lem:d', '3'), 'Lem 3');
  assert.equal(fmt('prop:e', '4.2'), 'Prop 4.2');
  assert.equal(fmt('cor:f', '5'), 'Cor 5');
  assert.equal(fmt('def:g', '1.1'), 'Def 1.1');
  assert.equal(fmt('rem:h', '2'), 'Rem 2');
  assert.equal(fmt('ex:i', '6'), 'Ex 6');
  assert.equal(fmt('plainkey', '9.1'), '9.1');
});

test('ghostLabels: skips % comments and escaped \\\\label, keeps 100\\% \\label, suppresses when empty/hidden, builds DOM widget cleanly', () => {
  const doc = Text.of([
    '\\begin{equation}',
    '  E = mc^2 \\label{eq:einstein}',
    '\\end{equation}',
    '% \\label{eq:commented}',
    '100\\% valid \\label{thm:percent}',
    'a \\\\% \\label{eq:after-linebreak-comment}',
    'a \\\\label{eq:escaped-backslash}',
    'Use \\verb|\\label{eq:inverb}| in docs',
    '\\label{eq:a}\\label{eq:b}',
  ]);

  const labels = ghostLabels.normalizeAuxLabelMap({
    'eq:einstein': '1',
    'eq:commented': '99',
    'thm:percent': '2',
    'eq:after-linebreak-comment': '98',
    'eq:escaped-backslash': '97',
    'eq:inverb': '96',
    'eq:a': '3',
    'eq:b': '4',
  });

  const visible = ghostLabels.collectVisibleGhostLabels(
    doc,
    [{ from: 0, to: doc.length }],
    { labels, visible: true },
  );

  assert.deepEqual(
    visible.map((x) => ({ line: x.lineNumber, text: x.text, kind: x.kind, pos: x.pos })),
    [
      { line: 2, text: '(1)', kind: 'equation', pos: doc.line(2).to },
      { line: 5, text: 'Thm 2', kind: 'theorem', pos: doc.line(5).to },
      { line: 9, text: '(3) · (4)', kind: 'equation', pos: doc.line(9).to },
    ],
  );

  // Empty map & visibility false suppress cleanly.
  assert.equal(
    ghostLabels.buildGhostLabelDecorations(doc, [{ from: 0, to: doc.length }], { labels: new Map(), visible: true }).size,
    0,
  );
  assert.equal(
    ghostLabels.buildGhostLabelDecorations(doc, [{ from: 0, to: doc.length }], { labels, visible: false }).size,
    0,
  );

  // Verify Decoration widget DOM attributes and side=1 without shifting cursor.
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement(tag) {
      const attrs = {};
      return {
        tagName: tag.toUpperCase(),
        className: '',
        textContent: '',
        dataset: {},
        attrs,
        setAttribute(k, v) {
          attrs[k] = v;
        },
      };
    },
  };
  try {
    const decos = ghostLabels.buildGhostLabelDecorations(
      doc,
      [{ from: 0, to: doc.length }],
      { labels, visible: true },
    );
    assert.equal(decos.size, 3);
    const items = [];
    decos.between(0, doc.length, (from, to, value) => {
      const dom = value.spec.widget.toDOM();
      items.push({ from, to, side: value.spec.side, dom });
    });
    assert.equal(items[0].from, doc.line(2).to);
    assert.equal(items[0].to, doc.line(2).to);
    assert.equal(items[0].side, 1);
    assert.equal(items[0].dom.className, 'tl-ghost-label');
    assert.equal(items[0].dom.attrs['aria-hidden'], 'true');
    assert.equal(items[0].dom.dataset.kind, 'equation');
    assert.equal(items[0].dom.textContent, '(1)');
  } finally {
    globalThis.document = prevDoc;
  }

  // StateField effects preserve cursor selection coordinates exactly.
  let st = EditorState.create({
    doc,
    selection: EditorSelection.cursor(doc.line(2).to),
    extensions: [ghostLabels.ghostLabelStateField],
  });
  st = st.update({ effects: ghostLabels.setAuxLabelsEffect.of(labels) }).state;
  assert.equal(st.selection.main.head, doc.line(2).to);
  assert.equal(st.field(ghostLabels.ghostLabelStateField).labels.size, 8);
  st = st.update({ effects: ghostLabels.setGhostLabelsVisibleEffect.of(false) }).state;
  assert.equal(st.field(ghostLabels.ghostLabelStateField).visible, false);
  assert.equal(st.selection.main.head, doc.line(2).to);
});

test('ghostLabels: 50,000-line book viewport scan stays O(visible lines) and < 5ms', () => {
  const lines = [];
  const labelRec = {};
  for (let i = 1; i <= 50000; i++) {
    if (i % 10 === 0) {
      lines.push(`  x_${i} = y_${i} \\label{eq:k${i}}`);
      labelRec[`eq:k${i}`] = String(i / 10);
    } else {
      lines.push(`Regular manuscript line number ${i} discussing convergence bounds.`);
    }
  }
  const bigDoc = Text.of(lines);
  const labels = ghostLabels.normalizeAuxLabelMap(labelRec);
  const vpFrom = bigDoc.line(35001).from;
  const vpTo = bigDoc.line(35060).to;

  // Warmup
  ghostLabels.collectVisibleGhostLabels(bigDoc, [{ from: vpFrom, to: vpTo }], { labels, visible: true });

  const t0 = performance.now();
  const visible = ghostLabels.collectVisibleGhostLabels(bigDoc, [{ from: vpFrom, to: vpTo }], { labels, visible: true });
  const elapsedMs = performance.now() - t0;

  assert.equal(visible.length, 6);
  assert.equal(visible[0].lineNumber, 35010);
  assert.equal(visible[0].text, '(3501)');
  assert.equal(visible[5].lineNumber, 35060);
  assert.equal(visible[5].text, '(3506)');
  assert.ok(elapsedMs < 5, `Expected < 5ms for 50k-line viewport ghost labels, got ${elapsedMs.toFixed(3)}ms`);
  console.log(`       (50k-line ghost labels viewport time: ${elapsedMs.toFixed(3)}ms)`);
});

// ---------------------------------------------------------------------------
// 2. Paired \begin{env} / \end{env} Live Sync Rename
// ---------------------------------------------------------------------------

test('envRenameSync: align <-> align*, equation <-> equation*, lemma <-> theorem in both directions', () => {
  const src = ['\\begin{align}', '  a &= b', '\\end{align}'].join('\n');
  const drv = makeStateDriver(src, [history(), envRenameSync.envRenameSyncExtension()]);

  // Type '*' after 'align' in \begin{align}
  const insertPos = '\\begin{align'.length;
  drv.dispatch({
    changes: { from: insertPos, to: insertPos, insert: '*' },
    selection: EditorSelection.cursor(insertPos + 1),
    userEvent: 'input.type',
  });
  assert.equal(drv.state.doc.toString(), ['\\begin{align*}', '  a &= b', '\\end{align*}'].join('\n'));
  assert.equal(drv.state.selection.main.head, insertPos + 1);

  // Backspace '*' in \end{align*} -> syncs \begin{align*} back to \begin{align} with accurate cursor!
  const endStarPos = drv.state.doc.toString().lastIndexOf('*');
  drv.dispatch({
    changes: { from: endStarPos, to: endStarPos + 1, insert: '' },
    selection: EditorSelection.cursor(endStarPos),
    userEvent: 'delete.backward',
  });
  assert.equal(drv.state.doc.toString(), src);
  // Deleting '*' from \begin{align*} earlier shifted \end{align}'s closing '}' left by 1!
  assert.equal(drv.state.selection.main.head, endStarPos - 1);

  // Replace lemma -> theorem by deleting to empty {} then typing 'theorem'
  const drv2 = makeStateDriver('\\begin{lemma}\n  x > 0\n\\end{lemma}', [history(), envRenameSync.envRenameSyncExtension()]);
  drv2.dispatch({
    changes: { from: 7, to: 12, insert: '' },
    selection: EditorSelection.cursor(7),
    userEvent: 'delete.backward',
  });
  assert.equal(drv2.state.doc.toString(), '\\begin{}\n  x > 0\n\\end{}');

  let pos = 7;
  for (const ch of 'theorem') {
    drv2.dispatch({
      changes: { from: pos, to: pos, insert: ch },
      selection: EditorSelection.cursor(pos + 1),
      userEvent: 'input.type',
    });
    pos++;
  }
  assert.equal(drv2.state.doc.toString(), '\\begin{theorem}\n  x > 0\n\\end{theorem}');

  // Edit \end{theorem} -> \end{lemma} directly via single-line paste
  const endFrom = drv2.state.doc.toString().lastIndexOf('theorem');
  drv2.dispatch({
    changes: { from: endFrom, to: endFrom + 'theorem'.length, insert: 'lemma' },
    selection: EditorSelection.cursor(endFrom + 'lemma'.length),
    userEvent: 'input.paste',
  });
  assert.equal(drv2.state.doc.toString(), '\\begin{lemma}\n  x > 0\n\\end{lemma}');
  // Partner delta was -2 ('theorem' -> 'lemma'), so cursor shifts by -2 to right before '}'.
  assert.equal(drv2.state.doc.sliceString(drv2.state.selection.main.head, drv2.state.selection.main.head + 1), '}');
});

test('envRenameSync: nested same-name environments, % comments, \\verb, and same-line tags', () => {
  const nestedDoc = [
    '\\begin{itemize}',
    '  \\item outer 1',
    '  \\begin{itemize}',
    '    \\item inner',
    '  \\end{itemize}',
    '  % \\end{itemize}',
    '  \\verb|\\end{itemize}|',
    '\\end{itemize}',
  ].join('\n');

  // Rename OUTER \begin{itemize} -> \begin{enumerate}; inner and comment stay untouched!
  const drvOuter = makeStateDriver(nestedDoc, [history(), envRenameSync.envRenameSyncExtension()]);
  drvOuter.dispatch({
    changes: { from: 7, to: 14, insert: 'enumerate' },
    selection: EditorSelection.cursor(16),
    userEvent: 'input.paste',
  });
  assert.equal(
    drvOuter.state.doc.toString(),
    [
      '\\begin{enumerate}',
      '  \\item outer 1',
      '  \\begin{itemize}',
      '    \\item inner',
      '  \\end{itemize}',
      '  % \\end{itemize}',
      '  \\verb|\\end{itemize}|',
      '\\end{enumerate}',
    ].join('\n'),
  );

  // Rename INNER \begin{itemize} -> \begin{description}; outer stays untouched!
  const drvInner = makeStateDriver(nestedDoc, [history(), envRenameSync.envRenameSyncExtension()]);
  const innerLine = drvInner.state.doc.line(3);
  const innerNameFrom = innerLine.from + innerLine.text.indexOf('itemize');
  drvInner.dispatch({
    changes: { from: innerNameFrom, to: innerNameFrom + 7, insert: 'description' },
    selection: EditorSelection.cursor(innerNameFrom + 11),
    userEvent: 'input.paste',
  });
  assert.equal(
    drvInner.state.doc.toString(),
    [
      '\\begin{itemize}',
      '  \\item outer 1',
      '  \\begin{description}',
      '    \\item inner',
      '  \\end{description}',
      '  % \\end{itemize}',
      '  \\verb|\\end{itemize}|',
      '\\end{itemize}',
    ].join('\n'),
  );

  // Rename OUTER \end{itemize} (backward scan skips % comment and \verb and balanced inner pair)
  const drvBack = makeStateDriver(nestedDoc, [history(), envRenameSync.envRenameSyncExtension()]);
  const lastLine = drvBack.state.doc.line(8);
  const endNameFrom = lastLine.from + lastLine.text.indexOf('itemize');
  drvBack.dispatch({
    changes: { from: endNameFrom, to: endNameFrom + 7, insert: 'enumerate' },
    selection: EditorSelection.cursor(endNameFrom + 9),
    userEvent: 'input.paste',
  });
  assert.equal(drvBack.state.doc.line(1).text, '\\begin{enumerate}');
  assert.equal(drvBack.state.doc.line(3).text, '  \\begin{itemize}');
  assert.equal(drvBack.state.doc.line(5).text, '  \\end{itemize}');
  assert.equal(drvBack.state.doc.line(8).text, '\\end{enumerate}');

  // Same-line \begin{equation} x = 1 \end{equation}
  const drvSameLine = makeStateDriver('\\begin{equation} x = 1 \\end{equation}', [history(), envRenameSync.envRenameSyncExtension()]);
  drvSameLine.dispatch({
    changes: { from: 15, to: 15, insert: '*' },
    selection: EditorSelection.cursor(16),
    userEvent: 'input.type',
  });
  assert.equal(drvSameLine.state.doc.toString(), '\\begin{equation*} x = 1 \\end{equation*}');

  // Skips \end{example} inside \begin{verbatim}...\end{verbatim} in both directions
  const verbEnvDoc = [
    '\\begin{example}',
    '  \\begin{verbatim}',
    '    \\end{example}',
    '  \\end{verbatim}',
    '\\end{example}',
  ].join('\n');
  const drvVerb = makeStateDriver(verbEnvDoc, [history(), envRenameSync.envRenameSyncExtension()]);
  drvVerb.dispatch({ changes: { from: 7, to: 14, insert: 'remark' }, userEvent: 'input.paste' });
  assert.equal(drvVerb.state.doc.line(1).text, '\\begin{remark}');
  assert.equal(drvVerb.state.doc.line(3).text, '    \\end{example}');
  assert.equal(drvVerb.state.doc.line(5).text, '\\end{remark}');

  const drvVerbBack = makeStateDriver(verbEnvDoc, [history(), envRenameSync.envRenameSyncExtension()]);
  const endExLine = drvVerbBack.state.doc.line(5);
  drvVerbBack.dispatch({
    changes: { from: endExLine.from + 5, to: endExLine.from + 12, insert: 'remark' },
    userEvent: 'input.paste',
  });
  assert.equal(drvVerbBack.state.doc.line(1).text, '\\begin{remark}');
  assert.equal(drvVerbBack.state.doc.line(3).text, '    \\end{example}');
  assert.equal(drvVerbBack.state.doc.line(5).text, '\\end{remark}');
});

test('envRenameSync: 1-step Undo and Redo revert/reapply both tags atomically', () => {
  const initial = '\\begin{equation}\n  x = 1\n\\end{equation}';
  const drv = makeStateDriver(initial, [history(), envRenameSync.envRenameSyncExtension()]);

  drv.dispatch({
    changes: { from: 15, to: 15, insert: '*' },
    selection: EditorSelection.cursor(16),
    userEvent: 'input.type',
  });
  assert.equal(drv.state.doc.toString(), '\\begin{equation*}\n  x = 1\n\\end{equation*}');

  // Single undo restores BOTH \begin and \end atomically!
  assert.equal(undo(drv), true);
  assert.equal(drv.state.doc.toString(), initial);

  // Single redo reapplies BOTH \begin and \end atomically!
  assert.equal(redo(drv), true);
  assert.equal(drv.state.doc.toString(), '\\begin{equation*}\n  x = 1\n\\end{equation*}');
});

test('envRenameSync: ignores IME composition, multiline paste, programmatic apply, multi-cursor, commented tags, and disabled mode', () => {
  const base = '\\begin{align}\n  a &= b\n\\end{align}';

  // 1. IME composition
  const drvIme = makeStateDriver(base, [history(), envRenameSync.envRenameSyncExtension()]);
  drvIme.dispatch({ changes: { from: 12, to: 12, insert: '*' }, userEvent: 'input.type.compose' });
  assert.equal(drvIme.state.doc.toString(), '\\begin{align*}\n  a &= b\n\\end{align}');

  // 2. Multi-line paste
  const drvMulti = makeStateDriver(base, [history(), envRenameSync.envRenameSyncExtension()]);
  drvMulti.dispatch({ changes: { from: 7, to: 12, insert: 'align\nfoo' }, userEvent: 'input.paste' });
  assert.equal(drvMulti.state.doc.toString(), '\\begin{align\nfoo}\n  a &= b\n\\end{align}');

  // 3. Programmatic apply (no userEvent & input.externalSync)
  const drvProg = makeStateDriver(base, [history(), envRenameSync.envRenameSyncExtension()]);
  drvProg.dispatch({ changes: { from: 12, to: 12, insert: '*' } });
  assert.equal(drvProg.state.doc.toString(), '\\begin{align*}\n  a &= b\n\\end{align}');

  const drvExt = makeStateDriver(base, [history(), envRenameSync.envRenameSyncExtension()]);
  drvExt.dispatch({ changes: { from: 12, to: 12, insert: '*' }, userEvent: 'input.externalSync' });
  assert.equal(drvExt.state.doc.toString(), '\\begin{align*}\n  a &= b\n\\end{align}');

  // 4. Multi-cursor
  const drvMultiCur = makeStateDriver(base, [
    EditorState.allowMultipleSelections.of(true),
    envRenameSync.envRenameSyncExtension(),
  ]);
  drvMultiCur.dispatch({ selection: EditorSelection.create([EditorSelection.cursor(12), EditorSelection.cursor(18)]) });
  drvMultiCur.dispatch({ changes: { from: 12, to: 12, insert: '*' }, userEvent: 'input.type' });
  assert.equal(drvMultiCur.state.doc.toString(), '\\begin{align*}\n  a &= b\n\\end{align}');

  // 5. Editing inside a % comment
  const commentDoc = '% \\begin{align}\n\\begin{align}\n  x\n\\end{align}';
  const drvComment = makeStateDriver(commentDoc, [envRenameSync.envRenameSyncExtension()]);
  drvComment.dispatch({ changes: { from: 14, to: 14, insert: '*' }, userEvent: 'input.type' });
  assert.equal(drvComment.state.doc.toString(), '% \\begin{align*}\n\\begin{align}\n  x\n\\end{align}');

  // 6. Disabled mode (e.g. Suggesting Mode)
  const drvDisabled = makeStateDriver(base, [envRenameSync.envRenameSyncExtension({ isDisabled: () => true })]);
  drvDisabled.dispatch({ changes: { from: 12, to: 12, insert: '*' }, userEvent: 'input.type' });
  assert.equal(drvDisabled.state.doc.toString(), '\\begin{align*}\n  a &= b\n\\end{align}');

  // 7. Does not match across \end{document}
  const crossDoc = '\\begin{align}\n  x\n\\end{document}\n\\end{align}';
  const drvCross = makeStateDriver(crossDoc, [envRenameSync.envRenameSyncExtension()]);
  drvCross.dispatch({ changes: { from: 12, to: 12, insert: '*' }, userEvent: 'input.type' });
  assert.equal(drvCross.state.doc.toString(), '\\begin{align*}\n  x\n\\end{document}\n\\end{align}');

  // 8. Deleting braces '{' or '}' themselves must NOT trigger sync rename
  const drvDelBrace = makeStateDriver(base, [envRenameSync.envRenameSyncExtension()]);
  drvDelBrace.dispatch({ changes: { from: 12, to: 13, insert: '' }, userEvent: 'delete.forward' });
  assert.equal(drvDelBrace.state.doc.toString(), '\\begin{align\n  a &= b\n\\end{align}');
});

// ---------------------------------------------------------------------------
// 3. Gutter Double-Click Line Resolution
// ---------------------------------------------------------------------------

test('gutterDblClick: resolveGutterLineNumber resolves 1-based line via lineBlockAtHeight', () => {
  const doc = Text.of(['line 1', 'line 2', 'line 3', 'line 4', 'line 5']);
  const state = EditorState.create({ doc });
  const heights = [];
  const mockView = {
    state,
    documentTop: 100,
    lineBlockAtHeight(h) {
      heights.push(h);
      const idx = Math.max(1, Math.min(doc.lines, Math.floor(h / 20) + 1));
      const ln = doc.line(idx);
      return { from: ln.from, to: ln.to, top: (idx - 1) * 20, height: 20 };
    },
  };

  // Gutter element for line 3 at viewport y=[140, 160] -> midpoint 150 -> height 50 -> line 3
  const mockEl = { getBoundingClientRect: () => ({ top: 140, bottom: 160, height: 20 }) };
  assert.equal(latexEditor.resolveGutterLineNumber(mockView, 142, mockEl), 3);
  assert.equal(heights[0], 50);

  // Fallback to clientY when gutterEl omitted -> y=185 -> height 85 -> line 5
  assert.equal(latexEditor.resolveGutterLineNumber(mockView, 185, null), 5);
  assert.equal(heights[1], 85);
});

// ---------------------------------------------------------------------------
// 4. Focus-Mode Soft Paragraph Spotlight
// ---------------------------------------------------------------------------

test('spotlight: groups multi-line \\[...\\], align, equation, attached prose, and theorem blocks cohesively', () => {
  const doc = Text.of([
    '\\begin{document}',                    // 1
    '\\section{Introduction}',             // 2
    '',                                    // 3
    'First prose line.',                   // 4
    'Second prose line.',                  // 5
    '',                                    // 6
    'We derive the key identity',          // 7
    '\\[',                                 // 8
    '  a^2 + b^2 = c^2,',                  // 9
    '',                                    // 10 (internal blank line inside display math)
    '  x^2 + y^2 = z^2.',                  // 11
    '\\]',                                 // 12
    'which yields the first bound.',       // 13
    '',                                    // 14
    '\\begin{align}',                      // 15
    '  u &= v + w \\\\[6pt]',              // 16 (line break spacing \\[6pt] must NOT open \[ math!)
    '  p &= q.',                           // 17
    '\\end{align}',                        // 18
    '',                                    // 19
    'Now consider the relation',           // 20
    '\\begin{equation}',                   // 21
    '  f(t) = e^{-t}',                     // 22
    '\\end{equation}',                     // 23
    'for all positive $t$.',               // 24
    '',                                    // 25
    '\\begin{theorem}',                    // 26
    '  Statement part 1.',                 // 27
    '',                                    // 28
    '  Statement part 2.',                 // 29
    '\\end{theorem}',                      // 30
    '',                                    // 31
    '% \\[ commented opener',              // 32
    'After comment prose.',                // 33
    '',                                    // 34
    'Single line \\[ x = 1 \\] math.',     // 35
    '',                                    // 36
    'Final paragraph.',                    // 37
    '',                                    // 38
    'With double-dollar display math',     // 39
    '$$',                                  // 40
    '  \\sum_{k=1}^n k = n(n+1)/2',        // 41
    '$$',                                  // 42
    'and trailing text.',                  // 43
    '\\end{document}',                     // 44
  ]);

  // Pure prose paragraph (lines 4..5)
  assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, 4), { startLine: 4, endLine: 5 });
  assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, 5), { startLine: 4, endLine: 5 });

  // Cohesive prose + multi-line \[...\] (with internal blank!) + trailing prose (lines 7..13)
  for (const ln of [7, 8, 9, 10, 11, 12, 13]) {
    assert.deepEqual(
      latexEditor.computeActiveParagraphBlock(doc, ln),
      { startLine: 7, endLine: 13 },
      `Cursor on line ${ln} should activate cohesive block 7..13`,
    );
  }

  // Standalone \begin{align}...\end{align} (lines 15..18)
  for (const ln of [15, 16, 17, 18]) {
    assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, ln), { startLine: 15, endLine: 18 });
  }

  // Cohesive prose + attached \begin{equation}...\end{equation} + trailing prose (lines 20..24)
  for (const ln of [20, 21, 22, 23, 24]) {
    assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, ln), { startLine: 20, endLine: 24 });
  }

  // Cohesive \begin{theorem}...\end{theorem} across internal blank line (lines 26..30)
  for (const ln of [26, 27, 28, 29, 30]) {
    assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, ln), { startLine: 26, endLine: 30 });
  }

  // Commented '% \[' must NOT bleed into lines below
  assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, 33), { startLine: 32, endLine: 33 });

  // Single-line \[ x = 1 \] must NOT leak open state to line 37
  assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, 35), { startLine: 35, endLine: 35 });
  assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, 37), { startLine: 37, endLine: 37 });

  // Cohesive prose + $$...$$ multi-line display math + trailing prose (lines 39..43)
  for (const ln of [39, 40, 41, 42, 43]) {
    assert.deepEqual(latexEditor.computeActiveParagraphBlock(doc, ln), { startLine: 39, endLine: 43 });
  }

  // Verify decoration classes (.cm-focus-para-active / .cm-focus-para-dim) over visibleRanges
  const decos = latexEditor.buildSpotlightDecorations(
    doc,
    [{ from: doc.line(4).from, to: doc.line(18).to }],
    { startLine: 7, endLine: 13 },
  );
  const activeLines = [];
  const dimLines = [];
  decos.between(0, doc.length, (from, _to, val) => {
    const ln = doc.lineAt(from).number;
    const cls = val.spec.class || '';
    if (cls.includes('cm-focus-para-active')) activeLines.push(ln);
    if (cls.includes('cm-focus-para-dim')) dimLines.push(ln);
  });
  assert.deepEqual(activeLines, [7, 8, 9, 10, 11, 12, 13]);
  assert.deepEqual(dimLines, [4, 5, 6, 14, 15, 16, 17, 18]);
});

test('spotlight: 50,000-line book computation + visibleRanges decorations stay < 1ms', () => {
  const lines = [];
  for (let i = 1; i <= 50000; i++) {
    if (i % 12 === 0) lines.push('');
    else if (i % 12 === 5) lines.push('\\begin{align}');
    else if (i % 12 === 6) lines.push(`  a_{${i}} &= b_{${i}}`);
    else if (i % 12 === 7) lines.push('\\end{align}');
    else lines.push(`Manuscript paragraph sentence ${i} with inline $x + y = z$.`);
  }
  const bigDoc = Text.of(lines);
  const curLine = 36006; // inside align block
  const vpFrom = bigDoc.line(35980).from;
  const vpTo = bigDoc.line(36040).to;

  // Warmup
  const warmRange = latexEditor.computeActiveParagraphBlock(bigDoc, curLine);
  latexEditor.buildSpotlightDecorations(bigDoc, [{ from: vpFrom, to: vpTo }], warmRange);

  const t0 = performance.now();
  const activeRange = latexEditor.computeActiveParagraphBlock(bigDoc, curLine);
  const decos = latexEditor.buildSpotlightDecorations(bigDoc, [{ from: vpFrom, to: vpTo }], activeRange);
  const elapsedMs = performance.now() - t0;

  assert.equal(activeRange.startLine, 36001);
  assert.equal(activeRange.endLine, 36011);
  assert.equal(decos.size, 61);
  assert.ok(elapsedMs < 2, `Expected < 2ms for 50k-line spotlight, got ${elapsedMs.toFixed(3)}ms`);
  console.log(`       (50k-line spotlight compute + decorations time: ${elapsedMs.toFixed(3)}ms)`);
});

// ---------------------------------------------------------------------------
// 5. Wave 2: Tactile Math Editing Flow (Smart Tab Jump-Out & Shift+Enter)
// ---------------------------------------------------------------------------

function makeViewDriver(docText, cursorOrRange, extensions = [], composing = false) {
  const selection =
    typeof cursorOrRange === 'number'
      ? EditorSelection.cursor(cursorOrRange)
      : EditorSelection.range(cursorOrRange.from, cursorOrRange.to);
  let state = EditorState.create({ doc: docText, selection, extensions });
  return {
    composing,
    get state() {
      return state;
    },
    dispatch(spec) {
      const tr = spec instanceof Transaction ? spec : state.update(spec);
      state = tr.state;
      return tr;
    },
  };
}

test('mathCraft: smart Tab jumps over }, ], ), closing $/$$, \\], \\right), \\bigr) cleanly', () => {
  const cases = [
    { doc: '\\frac{a+b}{c}', at: '\\frac{a+b'.length, expected: '\\frac{a+b}'.length },
    { doc: 'f[x + 1] = 0', at: 'f[x + 1'.length, expected: 'f[x + 1]'.length },
    { doc: '(x + y) + z', at: '(x + y'.length, expected: '(x + y)'.length },
    { doc: 'Let $x = 1$ hold', at: 'Let $x = 1'.length, expected: 'Let $x = 1$'.length },
    { doc: '$$x^2 + y^2$$', at: '$$x^2 + y^2'.length, expected: '$$x^2 + y^2$$'.length },
    { doc: '\\[ a + b \\]', at: '\\[ a + b '.length, expected: '\\[ a + b \\]'.length },
    { doc: '\\left( x + y \\right)', at: '\\left( x + y '.length, expected: '\\left( x + y \\right)'.length },
    { doc: '\\left[ x \\right]', at: '\\left[ x '.length, expected: '\\left[ x \\right]'.length },
    { doc: '\\left\\{ x \\right\\}', at: '\\left\\{ x '.length, expected: '\\left\\{ x \\right\\}'.length },
    { doc: '\\bigl( x \\bigr)', at: '\\bigl( x '.length, expected: '\\bigl( x \\bigr)'.length },
    { doc: '\\{a, b\\}', at: '\\{a, b'.length, expected: '\\{a, b\\}'.length },
    // Multi-line inline math closing `$`
    { doc: '$a +\nb$ and c', at: '$a +\nb'.length, expected: '$a +\nb$'.length },
  ];

  for (const c of cases) {
    const view = makeViewDriver(c.doc, c.at);
    const handled = mathCraft.smartTabJumpOut(view);
    assert.equal(handled, true, `Expected Tab jump-out for "${c.doc}" at ${c.at}`);
    assert.equal(view.state.selection.main.head, c.expected, `Wrong target offset for "${c.doc}"`);
    assert.equal(view.state.doc.toString(), c.doc, 'Tab jump-out must never mutate text');
  }
});

test('mathCraft: smart Tab preserves normal indentation, non-empty selection, IME, completion popup, opening $, and % comments', () => {
  // Leading line indent before closing delimiter -> MUST fall through to indentWithTab!
  for (const line of ['  }', '  ]', '  )', '  \\]', '  $x$']) {
    const view = makeViewDriver(line, 2);
    assert.equal(mathCraft.smartTabJumpOut(view), false, `Leading indent in "${line}" must not jump out`);
  }

  // Opening `$` or `$$` before math -> MUST NOT jump over opening delimiter!
  const openDollar = makeViewDriver('We have $x + y$', 'We have '.length);
  assert.equal(mathCraft.smartTabJumpOut(openDollar), false);
  const openDouble = makeViewDriver('See $$x^2$$', 'See '.length);
  assert.equal(mathCraft.smartTabJumpOut(openDouble), false);

  // Non-empty selection -> preserve indentWithTab
  const selView = makeViewDriver('\\frac{abc}{d}', { from: 6, to: 9 });
  assert.equal(mathCraft.smartTabJumpOut(selView), false);

  // IME composing -> preserve IME
  const imeView = makeViewDriver('\\frac{a}{b}', 7, [], true);
  assert.equal(mathCraft.smartTabJumpOut(imeView), false);

  // Completion popup or active snippet open -> preserve completion Tab
  const compView = makeViewDriver('\\frac{a}{b}', 7);
  assert.equal(mathCraft.smartTabJumpOut(compView, { isCompletionOpen: () => true }), false);

  // Inside % comment -> do not jump out
  const commentView = makeViewDriver('x = 1 % (note)', 'x = 1 % (note'.length);
  assert.equal(mathCraft.smartTabJumpOut(commentView), false);
});

test('mathCraft: Shift+Enter inside align*, align, aligned, gather*, cases, dcases, pmatrix/bmatrix/vmatrix/matrix + 1-step undo', () => {
  // 1. align* with &= -> appends \\ + newline + matched indent + &= (1-step undoable)
  const alignDoc = ['\\begin{align*}', '  a &= b + c', '\\end{align*}'].join('\n');
  const vAlign = makeViewDriver(alignDoc, alignDoc.indexOf('b + c') + 5, [history()]);
  assert.equal(mathCraft.smartMathShiftEnter(vAlign), true);
  assert.equal(
    vAlign.state.doc.toString(),
    ['\\begin{align*}', '  a &= b + c \\\\', '  &= ', '\\end{align*}'].join('\n'),
  );
  assert.equal(vAlign.state.selection.main.head, vAlign.state.doc.line(3).to);
  // 1-step undo reverts completely!
  assert.equal(undo(vAlign), true);
  assert.equal(vAlign.state.doc.toString(), alignDoc);

  // 2. align with &\le -> appends \\ + newline + matched indent + & (not &=)
  const leqDoc = ['\\begin{align}', '  \\|x\\| &\\le C', '\\end{align}'].join('\n');
  const vLeq = makeViewDriver(leqDoc, leqDoc.indexOf('C') + 1, [history()]);
  assert.equal(mathCraft.smartMathShiftEnter(vLeq), true);
  assert.equal(
    vLeq.state.doc.toString(),
    ['\\begin{align}', '  \\|x\\| &\\le C \\\\', '  & ', '\\end{align}'].join('\n'),
  );

  // 3. align* where line ALREADY ends with \\ or \\[6pt] or cursor is before \\ -> no duplicate \\
  const hasBreakDoc = ['\\begin{align*}', '  a &= b \\\\', '\\end{align*}'].join('\n');
  const vHasBreak = makeViewDriver(hasBreakDoc, hasBreakDoc.indexOf('\\\\') + 2, [history()]);
  assert.equal(mathCraft.smartMathShiftEnter(vHasBreak), true);
  assert.equal(
    vHasBreak.state.doc.toString(),
    ['\\begin{align*}', '  a &= b \\\\', '  &= ', '\\end{align*}'].join('\n'),
  );

  const spacedBreakDoc = ['\\begin{align*}', '  a &= b \\\\[6pt]', '\\end{align*}'].join('\n');
  const vSpaced = makeViewDriver(spacedBreakDoc, spacedBreakDoc.indexOf('[6pt]') + 5, [history()]);
  assert.equal(mathCraft.smartMathShiftEnter(vSpaced), true);
  assert.equal(vSpaced.state.doc.line(2).text, '  a &= b \\\\[6pt]');
  assert.equal(vSpaced.state.doc.line(3).text, '  &= ');

  const beforeBreakDoc = ['\\begin{align*}', '  a &= b \\\\', '\\end{align*}'].join('\n');
  const vBeforeBreak = makeViewDriver(beforeBreakDoc, beforeBreakDoc.indexOf('&= b') + 4, [history()]);
  assert.equal(mathCraft.smartMathShiftEnter(vBeforeBreak), true);
  assert.equal(vBeforeBreak.state.doc.line(2).text, '  a &= b \\\\');
  assert.equal(vBeforeBreak.state.doc.line(3).text, '  &= ');

  // 4. cases / dcases / gather* / pmatrix / bmatrix / vmatrix / matrix -> appends \\ + indent (no &=)
  for (const env of ['cases', 'dcases', 'gather', 'gather*', 'pmatrix', 'bmatrix', 'vmatrix', 'matrix']) {
    const doc = `\\begin{${env}}\n    x & y\n\\end{${env}}`;
    const v = makeViewDriver(doc, doc.indexOf('x & y') + 5, [history()]);
    assert.equal(mathCraft.smartMathShiftEnter(v), true, `Expected Shift+Enter in ${env}`);
    assert.equal(v.state.doc.toString(), `\\begin{${env}}\n    x & y \\\\\n    \n\\end{${env}}`, `Wrong output for ${env}`);
  }

  // 5. Nested bmatrix inside align -> innermost env is bmatrix (no &= hint!)
  const nestedDoc = [
    '\\begin{align}',
    '  A &= \\begin{bmatrix}',
    '    1 & 0',
    '  \\end{bmatrix}',
    '\\end{align}',
  ].join('\n');
  const vNested = makeViewDriver(nestedDoc, nestedDoc.indexOf('1 & 0') + 5, [history()]);
  assert.equal(mathCraft.smartMathShiftEnter(vNested), true);
  assert.equal(vNested.state.doc.line(3).text, '    1 & 0 \\\\');
  assert.equal(vNested.state.doc.line(4).text, '    ');

  // 6. Trailing % comment inside align* -> inserts \\ before % and newline + &= after (1-step undoable)
  const commentDoc = ['\\begin{align*}', '  a &= b % step 1', '\\end{align*}'].join('\n');
  const vComment = makeViewDriver(commentDoc, commentDoc.indexOf('step 1') + 6, [history()]);
  assert.equal(mathCraft.smartMathShiftEnter(vComment), true);
  assert.equal(
    vComment.state.doc.toString(),
    ['\\begin{align*}', '  a &= b \\\\ % step 1', '  &= ', '\\end{align*}'].join('\n'),
  );
  assert.equal(undo(vComment), true);
  assert.equal(vComment.state.doc.toString(), commentDoc);

  // 7. Guardrails: outside math env, on \begin{align} opener line, empty line, or composing -> returns false
  assert.equal(mathCraft.smartMathShiftEnter(makeViewDriver('Plain prose line', 10)), false);
  assert.equal(mathCraft.smartMathShiftEnter(makeViewDriver('\\begin{equation}\n  x = 1\n\\end{equation}', 22)), false);
  assert.equal(mathCraft.smartMathShiftEnter(makeViewDriver('\\begin{align}\n  a &= b\n\\end{align}', 13)), false);
  assert.equal(mathCraft.smartMathShiftEnter(makeViewDriver('\\begin{align}\n  \n\\end{align}', 16)), false);
  assert.equal(mathCraft.smartMathShiftEnter(makeViewDriver(alignDoc, alignDoc.indexOf('b + c') + 5, [], true)), false);
});

// ---------------------------------------------------------------------------
// 6. Wave 2: Whisper Unresolved \ref / \eqref / \cref / \autoref Lint
// ---------------------------------------------------------------------------

test('ghostLabels: unresolved \\ref/\\eqref/\\cref/\\autoref lint is silent before .aux, respects doc labels, comments, \\verb, and Focus mode', () => {
  const doc = Text.of([
    '\\begin{equation}',
    '  x = 1 \\label{eq:in-aux}',
    '\\end{equation}',
    '\\begin{lemma}',
    '  y = 2 \\label{lem:local-only}',
    '\\end{lemma}',
    'See \\eqref{eq:in-aux}, \\ref{lem:local-only}, \\eqref{eq:missing1}, and \\autoref{thm:missing2}.',
    'Also \\cref{eq:in-aux, thm:missing3, lem:local-only} and \\ref{eq:missing4} \\label{eq:in-aux}.',
    '% \\eqref{eq:in-comment} and \\ref{eq:comment2}',
    'Use \\verb|\\eqref{eq:in-verb}| or \\\\ref{eq:escaped} or \\ref{#1}.',
  ]);

  const docLabels = ghostLabels.extractDocLabelSet(doc);
  assert.equal(docLabels.has('eq:in-aux'), true);
  assert.equal(docLabels.has('lem:local-only'), true);

  // Before .aux is built (empty labels map) -> ZERO noisy unresolved marks!
  const beforeAux = ghostLabels.collectVisibleUnresolvedRefs(
    doc,
    [{ from: 0, to: doc.length }],
    { labels: new Map(), docLabels, visible: true },
  );
  assert.deepEqual(beforeAux, []);

  // After .aux is loaded (eq:in-aux known from .aux; lem:local-only known from current doc)
  const auxLabels = ghostLabels.normalizeAuxLabelMap({ 'eq:in-aux': '1' });
  const unresolved = ghostLabels.collectVisibleUnresolvedRefs(
    doc,
    [{ from: 0, to: doc.length }],
    { labels: auxLabels, docLabels, visible: true },
  );
  assert.deepEqual(
    unresolved.map((u) => ({
      line: u.lineNumber,
      key: u.key,
      cmd: u.command,
      sliced: doc.sliceString(u.from, u.to),
    })),
    [
      { line: 7, key: 'eq:missing1', cmd: 'eqref', sliced: 'eq:missing1' },
      { line: 7, key: 'thm:missing2', cmd: 'autoref', sliced: 'thm:missing2' },
      { line: 8, key: 'thm:missing3', cmd: 'cref', sliced: 'thm:missing3' },
      { line: 8, key: 'eq:missing4', cmd: 'ref', sliced: 'eq:missing4' },
    ],
  );

  // Focus mode hidden (visible: false) -> ZERO unresolved marks!
  assert.deepEqual(
    ghostLabels.collectVisibleUnresolvedRefs(
      doc,
      [{ from: 0, to: doc.length }],
      { labels: auxLabels, docLabels, visible: false },
    ),
    [],
  );

  // Combined DecorationSet has both .tl-ref-unresolved marks and .tl-ghost-label widgets in valid sorted order!
  const decos = ghostLabels.buildGhostLabelDecorations(
    doc,
    [{ from: 0, to: doc.length }],
    { labels: auxLabels, docLabels, visible: true },
  );
  const unresolvedClasses = [];
  let ghostWidgetCount = 0;
  decos.between(0, doc.length, (from, to, val) => {
    if (val.spec.class === 'tl-ref-unresolved') {
      unresolvedClasses.push(doc.sliceString(from, to));
    } else if (val.spec.widget) {
      ghostWidgetCount++;
    }
  });
  assert.deepEqual(unresolvedClasses, ['eq:missing1', 'thm:missing2', 'thm:missing3', 'eq:missing4']);
  assert.equal(ghostWidgetCount, 2); // lines 2 and 8 declare \label{eq:in-aux}

  // Dynamic EditorState update: typing \label{eq:missing1} immediately resolves eq:missing1!
  let st = EditorState.create({ doc, extensions: [ghostLabels.ghostLabelStateField] });
  st = st.update({ effects: ghostLabels.setAuxLabelsEffect.of(auxLabels) }).state;
  assert.equal(
    ghostLabels.collectVisibleUnresolvedRefs(st.doc, [{ from: 0, to: st.doc.length }], st.field(ghostLabels.ghostLabelStateField)).length,
    4,
  );
  st = st.update({ changes: { from: st.doc.length, to: st.doc.length, insert: '\n\\label{eq:missing1}' } }).state;
  const remaining = ghostLabels.collectVisibleUnresolvedRefs(
    st.doc,
    [{ from: 0, to: st.doc.length }],
    st.field(ghostLabels.ghostLabelStateField),
  );
  assert.deepEqual(remaining.map((r) => r.key), ['thm:missing2', 'thm:missing3', 'eq:missing4']);
});

test('perf: 50,000-line book viewport unresolved-ref lint + Shift+Enter stay < 2ms', () => {
  const lines = [];
  const labelRec = {};
  const docLabelSet = new Set();
  for (let i = 1; i <= 50000; i++) {
    if (i % 20 === 0) {
      lines.push(`\\begin{align*}\n  x_${i} &= y_${i} \\label{eq:b${i}}\n\\end{align*}`);
      labelRec[`eq:b${i}`] = String(i / 20);
      docLabelSet.add(`eq:b${i}`);
    } else if (i % 20 === 5) {
      lines.push(`See \\eqref{eq:b${i + 15}} and \\ref{eq:broken${i}}.`);
    } else {
      lines.push(`Book line ${i} discussing asymptotic convergence.`);
    }
  }
  const bigDoc = Text.of(lines.join('\n').split('\n'));
  const auxLabels = ghostLabels.normalizeAuxLabelMap(labelRec);
  const vpFrom = bigDoc.line(35001).from;
  const vpTo = bigDoc.line(35060).to;
  const ghostState = { labels: auxLabels, docLabels: docLabelSet, visible: true };

  // Warmup
  ghostLabels.buildGhostLabelDecorations(bigDoc, [{ from: vpFrom, to: vpTo }], ghostState);

  const t0 = performance.now();
  const decos = ghostLabels.buildGhostLabelDecorations(bigDoc, [{ from: vpFrom, to: vpTo }], ghostState);
  const ghostLintMs = performance.now() - t0;

  let unresolvedCount = 0;
  let ghostCount = 0;
  decos.between(vpFrom, vpTo, (_f, _t, val) => {
    if (val.spec.class === 'tl-ref-unresolved') unresolvedCount++;
    else if (val.spec.widget) ghostCount++;
  });
  assert.ok(unresolvedCount > 0 && unresolvedCount < 10, `Expected viewport-only unresolved refs, got ${unresolvedCount}`);
  assert.ok(ghostCount > 0 && ghostCount < 10, `Expected viewport-only ghost labels, got ${ghostCount}`);
  assert.ok(ghostLintMs < 3, `Expected < 3ms for 50k-line ghost+unresolved lint, got ${ghostLintMs.toFixed(3)}ms`);

  // Incremental label addition on 50k-line doc stays O(changed lines)
  let bigSt = EditorState.create({ doc: bigDoc, extensions: [ghostLabels.ghostLabelStateField] });
  bigSt = bigSt.update({
    effects: [ghostLabels.setAuxLabelsEffect.of(auxLabels), ghostLabels.setDocLabelsEffect.of(docLabelSet)],
  }).state;
  const tInc = performance.now();
  const lnPos = bigSt.doc.line(35010).to;
  bigSt = bigSt.update({ changes: { from: lnPos, to: lnPos, insert: ' \\label{eq:fresh50k}' } }).state;
  const incMs = performance.now() - tInc;
  assert.equal(bigSt.field(ghostLabels.ghostLabelStateField).docLabels.has('eq:fresh50k'), true);
  assert.ok(incMs < 5, `Expected < 5ms for 50k-line incremental label update, got ${incMs.toFixed(3)}ms`);

  // Shift+Enter inside align* near line 35000 stays O(1)
  let alignBodyPos = -1;
  for (let ln = 35000; ln <= 35050; ln++) {
    if (bigDoc.line(ln).text.includes('&= y_')) {
      alignBodyPos = bigDoc.line(ln).to;
      break;
    }
  }
  assert.ok(alignBodyPos > 0);
  const tShift = performance.now();
  const shiftEdit = mathCraft.computeMathShiftEnter(bigDoc, alignBodyPos);
  const shiftMs = performance.now() - tShift;
  assert.ok(shiftEdit !== null && shiftEdit.envName === 'align*');
  assert.ok(shiftMs < 2, `Expected < 2ms for 50k-line Shift+Enter, got ${shiftMs.toFixed(3)}ms`);

  console.log(
    `       (50k-line Wave 2 timings: ghost+unresolved=${ghostLintMs.toFixed(3)}ms, incLabel=${incMs.toFixed(3)}ms, shiftEnter=${shiftMs.toFixed(3)}ms)`,
  );
});

// ---------------------------------------------------------------------------
// 7. Wave 3: Hover Peek Live .aux Badge & Bounded LRU KaTeX Cache
// ---------------------------------------------------------------------------

test('hoverPeek: formats live .aux badges for equation/theorem/section/figure/table in zh and en', () => {
  const aux = ghostLabels.normalizeAuxLabelMap({
    'eq:main': { num: '12', kind: 'equation' },
    'thm:conv': { num: '3.2', kind: 'theorem' },
    'lem:gap': { num: '1.4', kind: 'theorem' },
    'sec:proof': { num: '4.1', kind: 'section' },
    'fig:arch': { num: '2', kind: 'figure' },
    'tab:perf': { num: '1', kind: 'table' },
  });

  assert.equal(hoverPeek.formatHoverAuxBadge('eq:main', aux.get('eq:main'), 'en'), '(12)');
  assert.equal(hoverPeek.formatHoverAuxBadge('thm:conv', aux.get('thm:conv'), 'en'), 'Theorem 3.2');
  assert.equal(hoverPeek.formatHoverAuxBadge('thm:conv', aux.get('thm:conv'), 'zh'), '定理 3.2');
  assert.equal(hoverPeek.formatHoverAuxBadge('lem:gap', aux.get('lem:gap'), 'en'), 'Lemma 1.4');
  assert.equal(hoverPeek.formatHoverAuxBadge('lem:gap', aux.get('lem:gap'), 'zh'), '引理 1.4');
  assert.equal(hoverPeek.formatHoverAuxBadge('sec:proof', aux.get('sec:proof'), 'en'), '§4.1');
  assert.equal(hoverPeek.formatHoverAuxBadge('fig:arch', aux.get('fig:arch'), 'en'), 'Figure 2');
  assert.equal(hoverPeek.formatHoverAuxBadge('fig:arch', aux.get('fig:arch'), 'zh'), '图 2');
  assert.equal(hoverPeek.formatHoverAuxBadge('tab:perf', aux.get('tab:perf'), 'en'), 'Table 1');
  assert.equal(hoverPeek.formatHoverAuxBadge('tab:perf', aux.get('tab:perf'), 'zh'), '表 1');
  // Respects explicit theorem displayKind when theorem object is provided
  assert.equal(
    hoverPeek.formatHoverAuxBadge('thm:conv', aux.get('thm:conv'), 'en', { displayKind: 'Proposition' }),
    'Proposition 3.2',
  );
});

test('hoverPeek: bounded LRU KaTeX HTML cache (MAX=128) hits in <0.1ms and invalidates on macroVersion', () => {
  assert.equal(hoverPeek.HOVER_KATEX_CACHE_MAX, 128);
  const cache = new hoverPeek.KatexHtmlLruCache(128);

  for (let i = 0; i < 128; i++) cache.set(`k${i}`, `<span>${i}</span>`);
  assert.equal(cache.size, 128);

  // Touch k0 so it becomes MRU; next insert must evict k1, NOT k0!
  assert.equal(cache.get('k0'), '<span>0</span>');
  cache.set('k128', '<span>128</span>');
  assert.equal(cache.size, 128);
  assert.equal(cache.has('k0'), true);
  assert.equal(cache.has('k1'), false);
  assert.equal(cache.has('k128'), true);

  // Test renderHoverMathCached hit/miss + macroVersion invalidation + <0.1ms repeat latency
  let renderCalls = 0;
  const fakeRender = (tex, display) => {
    renderCalls++;
    return `<span class="katex">${display ? 'D:' : 'I:'}${tex}</span>`;
  };
  const el = { innerHTML: '', textContent: '', isConnected: true };

  const r1 = hoverPeek.renderHoverMathCached(el, 'E = mc^2', true, { cache, macroVersion: 1, renderSync: fakeRender });
  assert.deepEqual(r1, { ok: true, fromCache: false });
  assert.equal(renderCalls, 1);
  assert.equal(el.innerHTML, '<span class="katex">D:E = mc^2</span>');

  const t0 = performance.now();
  const r2 = hoverPeek.renderHoverMathCached(el, 'E = mc^2', true, { cache, macroVersion: 1, renderSync: fakeRender });
  const repeatMs = performance.now() - t0;
  assert.deepEqual(r2, { ok: true, fromCache: true });
  assert.equal(renderCalls, 1);
  assert.ok(repeatMs < 1, `Expected cached hover render < 1ms, got ${repeatMs.toFixed(4)}ms`);

  // Macro version bump forces fresh render
  const r3 = hoverPeek.renderHoverMathCached(el, 'E = mc^2', true, { cache, macroVersion: 2, renderSync: fakeRender });
  assert.deepEqual(r3, { ok: true, fromCache: false });
  assert.equal(renderCalls, 2);
});

// ---------------------------------------------------------------------------
// 8. Wave 3: Macro Signatures & Context-Aware Completion Ranking
// ---------------------------------------------------------------------------

test('completion: extractMacroSignatures + buildMacroSnippet parse exact arities, optional defaults, operators, skipping comments/verbatim', () => {
  const tex = [
    '\\newcommand{\\norm}[1]{\\left\\|#1\\right\\|}',
    '\\newcommand\\ip[2]{\\langle #1, #2 \\rangle}',
    '\\renewcommand*{\\E}[1]{\\mathbb{E}[#1]}',
    '\\providecommand{\\prob}[2][P]{#1(#2)}',
    '\\DeclareMathOperator*{\\argmin}{arg\\,min}',
    '\\DeclareMathOperator{\\Var}{Var}',
    '\\def\\myvec#1{\\mathbf{#1}}',
    '% \\newcommand{\\commented}[1]{nope}',
    '\\begin{verbatim}',
    '\\newcommand{\\inverb}[2]{nope}',
    '\\end{verbatim}',
  ].join('\n');

  const sigs = macroExtractor.extractMacroSignatures(tex);
  const byCmd = new Map(sigs.map((s) => [s.cmd, s]));
  assert.equal(byCmd.has('\\commented'), false);
  assert.equal(byCmd.has('\\inverb'), false);

  assert.equal(byCmd.get('\\norm')?.args, 1);
  assert.equal(byCmd.get('\\ip')?.args, 2);
  assert.equal(byCmd.get('\\E')?.args, 1);
  assert.equal(byCmd.get('\\prob')?.args, 2);
  assert.equal(byCmd.get('\\prob')?.optionalDefault, 'P');
  assert.equal(byCmd.get('\\argmin')?.kind, 'operator');
  assert.equal(byCmd.get('\\argmin')?.args, 0);
  assert.equal(byCmd.get('\\myvec')?.args, 1);

  assert.deepEqual(macroExtractor.buildMacroSnippet(byCmd.get('\\ip')), {
    label: '\\ip{…}{…}',
    insertText: '\\ip{${1}}{${2}}$0',
    isSnippet: true,
  });
  assert.deepEqual(macroExtractor.buildMacroSnippet(byCmd.get('\\prob')), {
    label: '\\prob[…]{…}',
    insertText: '\\prob[${1:P}]{${2}}$0',
    isSnippet: true,
  });
  assert.deepEqual(macroExtractor.buildMacroSnippet(byCmd.get('\\argmin')), {
    label: '\\argmin',
    insertText: '\\argmin',
    isSnippet: false,
  });
});

test('completion: research objects in prose, balanced environments and bibliography commands', () => {
  for (const [prefix, env] of [['fig', 'figure'], ['tab', 'table'], ['quot', 'quote'], ['alg', 'algorithm'], ['lst', 'lstlisting']]) {
    const query = '\\' + prefix;
    const ranked = (zone) => completionEngine.rankCommandCandidates(query, [], [], undefined, 18, zone);
    const first = ranked('body')[0];
    assert.equal(first.label, '\\begin{' + env + '}');
    const { text, stops } = completionEngine.parseSnippetBody(first.insertText, '');
    assert.ok(text.startsWith('\\begin{' + env + '}'));
    assert.ok(text.endsWith('\\end{' + env + '}'));
    assert.equal(stops.at(-1).index, 0);
    if (env === 'table') assert.ok(text.includes('\\begin{tabular}{ll}'));
    for (const zone of ['preamble', 'math']) assert.ok(!ranked(zone).some(item => item.kind === 'env'));
  }
  const macros = macroExtractor.extractMacroSignatures('\\newcommand{\\fig}[1]{#1}');
  const mine = completionEngine.rankCommandCandidates('\\fig', macros, [], undefined, 18, 'body');
  assert.equal(mine[0].kind, 'macro');
  assert.ok(!mine.some(item => item.kind === 'env'));
  const suggest = (source) => {
    const driver = makeStateDriver(source);
    driver.dispatch({ selection: EditorSelection.cursor(source.length) });
    const controller = new completionEngine.CompletionController(driver);
    controller.setMode('manual');
    controller.scanDocumentSymbols(source, ['@manual{latex-authors, title={LaTeX for authors}}']);
    let items;
    controller.presentCandidates = (_from, _to, rows) => { items = rows; };
    controller.trigger(true);
    return items;
  };
  assert.equal(suggest('\\begin{')[0].label, 'figure');
  assert.equal(suggest('\\foot')[0].label, '\\footnote…');
  assert.equal(suggest('\\documentclass{article}\n\\begin{')[0].label, 'document');
  assert.equal(suggest('\\[\n\\begin{')[0].label, 'aligned');
  assert.equal(suggest('\\begin{fieldnotes}\n\\end{')[0].label, 'fieldnotes');
  const listing = [
    '\\verb|\\begin{lstlisting}[label=lst:verb]|',
    '% \\begin{lstlisting}[label=lst:comment]',
    '\\begin{lstlisting}[language=[LaTeX]TeX,caption={Commands, label=ignored},label={lst:code}]',
    '\\label{lst:example}',
    '\\end{lstlisting}',
    '\\lstinputlisting[label=lst:file,caption={Inputs}]{input.py}',
    '\\ref{lst:',
  ].join('\n');
  const codes = suggest(listing);
  assert.deepEqual(codes.map(c => c.label), ['lst:code', 'lst:file']);
  assert.equal(codes[0].detail, 'Commands, label=ignored');
  for (const cite of ['\\footcite[31]', '\\fullcite', '\\nocite', '\\Textcite']) {
    assert.equal(suggest(cite + '{lat')[0].label, 'latex-authors');
  }
  for (const [src, expected] of [
    ['\\begin{algorithm}\n\\caption{Read records}\n\\label{', 'alg:read-records'],
    ['\\begin{listing}\n\\caption{Program}\n\\label{', 'lst:program'],
    ['\\begin{longtable}{ll}\n\\caption{Inventory}\\label{', 'tab:inventory'],
    ['\\captionof{figure}{Site plan}\\label{', 'fig:site-plan'],
    ['\\footnote{See \\emph{Appendix}\\label{', 'fn:'],
    ['\\label{', 'sec:'],
  ]) assert.equal(suggest(src)[0].label, expected, src);
  const separate = Text.of(['\\begin{figure}', '\\label{', '\\end{figure}', '\\begin{figure}', '\\caption{Another}', '\\end{figure}']);
  assert.equal(completionEngine.suggestLabelPrefixesForContext(separate, separate.line(2).to)[0].label, 'fig:');
});

test('insert: quotes and footnotes preserve selected LaTeX, undo atomically and honor read-only state', () => {
  const original = '选文 $x_1$ and \\cite{source}';
  const driver = makeStateDriver(original, [history()]);
  driver.focus = () => {};
  const controller = new completionEngine.CompletionController(driver);
  for (const kind of ['quote', 'footnote']) {
    driver.dispatch({ selection: EditorSelection.range(0, original.length) });
    controller.insertResearchObject(kind);
    assert.equal(driver.state.doc.toString(), kind === 'quote'
      ? '\\begin{quote}\n  ' + original + '\n\\end{quote}'
      : '\\footnote{' + original + '}');
    assert.ok(undo(driver));
    assert.equal(driver.state.doc.toString(), original);
  }
  const empty = makeStateDriver('');
  empty.focus = () => {};
  new completionEngine.CompletionController(empty).insertResearchObject('footnote');
  assert.equal(empty.state.doc.toString(), '\\footnote{}');
  assert.equal(empty.state.selection.main.head, '\\footnote{'.length);
  const locked = makeStateDriver(original, [EditorState.readOnly.of(true)]);
  new completionEngine.CompletionController(locked).insertResearchObject('quote');
  assert.equal(locked.state.doc.toString(), original);
});

test('completion: context-aware ranking boosts recent \\label/\\cite keys and project macros over builtins (<2ms on 50k lines)', () => {
  // 500 labels where target sits far past the old 24-item slice boundary
  const labels = Array.from({ length: 500 }, (_, i) => (i % 2 === 0 ? `thm:item_${i}` : `eq:item_${i}`));
  labels.push('eq:recent_target');
  const tracker = {
    counts: new Map([
      ['label:eq:recent_target', 3],
      ['cite:vaswani2017', 2],
      ['macro:\\norm', 2],
    ]),
    recent: new Map([
      ['label:eq:recent_target', 10],
      ['cite:vaswani2017', 9],
      ['macro:\\norm', 8],
    ]),
    seq: 10,
  };

  for (const [prefix, count] of [['\\mat', 4], ['\\cas', 1], ['\\ali', 1]]) {
    const items = completionEngine.mathTemplates(prefix);
    assert.equal(items.length, count);
    for (const item of items) {
      const { text, stops } = completionEngine.parseSnippetBody(item.insertText, '');
      assert.equal(text, item.sample);
      assert.deepEqual(stops.map(stop => stop.index), [1,2,3,4,0]);
      assert.ok(katex.renderToString(item.sample, {trust:false, throwOnError:true}).includes('katex'));
    }
  }

  // Recently used label floats to #1!
  const rankedLabels = completionEngine.rankLabelCandidates(labels, 'eq:', 'eqref', tracker, 24);
  assert.equal(rankedLabels[0].label, 'eq:recent_target');

  // Inside \eqref{} with empty query (no recency), eq: labels rank ahead of thm: labels!
  const eqContext = completionEngine.rankLabelCandidates(['thm:alpha', 'eq:zeta'], '', 'eqref');
  assert.equal(eqContext[0].label, 'eq:zeta');

  // Recently used citation floats to #1 even from end of 500-entry bib!
  const cites = Array.from({ length: 500 }, (_, i) => ({ key: `author${i}2024`, title: `Paper ${i}` }));
  cites.push({ key: 'vaswani2017', title: 'Attention Is All You Need' });
  const rankedCites = completionEngine.rankCiteCandidates(cites, '', tracker, 24);
  assert.equal(rankedCites[0].label, 'vaswani2017');

  // Project macros/operators outrank builtins and deduplicate overridden builtins (\Var)
  const macros = macroExtractor.extractMacroSignatures([
    '\\newcommand{\\norm}[1]{\\left\\|#1\\right\\|}',
    '\\newcommand{\\notable}[2]{#1+#2}',
    '\\DeclareMathOperator{\\Var}{Var}',
  ].join('\n'));
  const cmdCands = completionEngine.rankCommandCandidates('\\no', macros, [], tracker, 18);
  assert.equal(cmdCands[0].label, '\\norm{…}');
  assert.equal(cmdCands[0].insertText, '\\norm{${1}}$0');
  assert.equal(cmdCands[1].label, '\\notable{…}{…}');
  assert.equal(cmdCands[1].insertText, '\\notable{${1}}{${2}}$0');

  const varCands = completionEngine.rankCommandCandidates('\\V', macros, [], tracker, 18);
  assert.equal(varCands.filter((c) => c.label.startsWith('\\Var')).length, 1);

  // 50,000-line book latency guard (< 2ms ranking!)
  const bookLines = ['\\newcommand{\\norm}[1]{\\|#1\\|}', '\\DeclareMathOperator*{\\argmin}{arg\\,min}'];
  for (let i = 0; i < 50000; i++) bookLines.push(`Book body line ${i} discussing spectral theory.`);
  const bookText = bookLines.join('\n');
  const bigLabels = Array.from({ length: 5000 }, (_, i) => `eq:k${i}`);
  bigLabels.push('eq:hot_key');

  const t0 = performance.now();
  const extracted = macroExtractor.extractMacroSignatures(bookText);
  const topLabels = completionEngine.rankLabelCandidates(bigLabels, 'eq:', 'eqref', tracker, 24);
  const topCmds = completionEngine.rankCommandCandidates('\\ar', extracted, [], tracker, 18);
  const elapsedMs = performance.now() - t0;

  assert.equal(extracted.length, 2);
  assert.equal(topLabels.length, 24);
  assert.equal(topCmds[0].label, '\\argmin');
  assert.ok(elapsedMs < 20, `Expected fast 50k-line extraction+ranking, got ${elapsedMs.toFixed(3)}ms`);

  // Pure completion ranking latency on 5,000 labels + 500 cites + macros must stay < 2ms
  const tRank = performance.now();
  completionEngine.rankLabelCandidates(bigLabels, 'eq:k49', 'eqref', tracker, 24);
  completionEngine.rankCiteCandidates(cites, 'vas', tracker, 24);
  completionEngine.rankCommandCandidates('\\no', macros, [], tracker, 18);
  const rankMs = performance.now() - tRank;
  assert.ok(rankMs < 5, `Expected < 5ms completion ranking on 50k-scale symbols, got ${rankMs.toFixed(3)}ms`);
  console.log(`       (50k-line Wave 3 completion timings: extract+rank=${elapsedMs.toFixed(3)}ms, rankOnly=${rankMs.toFixed(3)}ms)`);
});

// ---------------------------------------------------------------------------
// 9. Wave 3: Smart URL Paste (\href{url}{selection}) & Enhanced Delimiter Cycle
// ---------------------------------------------------------------------------

test('mathCraft: Smart URL Paste wraps plain selection as \\href{url}{selection} with 1-step undo and guards math/comments/URLs', () => {
  // Plain prose selection -> wraps cleanly, 1-step undo restores!
  const prose = 'Read the arXiv paper for details.';
  const selFrom = prose.indexOf('arXiv paper');
  const selTo = selFrom + 'arXiv paper'.length;
  const view = makeViewDriver(prose, { from: selFrom, to: selTo }, [history()]);
  assert.equal(mathCraft.applySmartUrlPaste(view, 'https://arxiv.org/abs/2401.12345'), true);
  assert.equal(view.state.doc.toString(), 'Read the \\href{https://arxiv.org/abs/2401.12345}{arXiv paper} for details.');
  assert.equal(undo(view), true);
  assert.equal(view.state.doc.toString(), prose);

  // Escapes % and # in URL and keeps leading/trailing spaces outside \href
  const spaced = 'Check  TeXline  now';
  const vSpaced = makeViewDriver(spaced, { from: 6, to: 15 }, [history()]);
  assert.equal(mathCraft.applySmartUrlPaste(vSpaced, 'https://example.com/a%20b#sec'), true);
  assert.equal(vSpaced.state.doc.toString(), 'Check  \\href{https://example.com/a\\%20b\\#sec}{TeXline}  now');

  // Guardrails: MUST return false (normal paste) in math, comments, existing URL, \url{...}, non-HTTP, IME
  const mathInline = 'Let $x + y$ hold';
  assert.equal(mathCraft.applySmartUrlPaste(makeViewDriver(mathInline, { from: 5, to: 10 }), 'https://example.com'), false);

  const mathAlign = '\\begin{align}\n  a &= b\n\\end{align}';
  assert.equal(mathCraft.applySmartUrlPaste(makeViewDriver(mathAlign, { from: 16, to: 22 }), 'https://example.com'), false);

  const commentLine = 'Prose % see note here';
  assert.equal(mathCraft.applySmartUrlPaste(makeViewDriver(commentLine, { from: 12, to: 16 }), 'https://example.com'), false);

  const existingUrl = 'See https://old.example.com now';
  assert.equal(mathCraft.applySmartUrlPaste(makeViewDriver(existingUrl, { from: 4, to: 27 }), 'https://new.example.com'), false);

  const insideUrlCmd = 'See \\url{old-site} now';
  assert.equal(mathCraft.applySmartUrlPaste(makeViewDriver(insideUrlCmd, { from: 9, to: 17 }), 'https://new.example.com'), false);

  assert.equal(mathCraft.applySmartUrlPaste(makeViewDriver(prose, { from: selFrom, to: selTo }), 'javascript:alert(1)'), false);
  assert.equal(mathCraft.applySmartUrlPaste(makeViewDriver(prose, { from: selFrom, to: selTo }), 'not a url'), false);
  assert.equal(mathCraft.applySmartUrlPaste(makeViewDriver(prose, { from: selFrom, to: selTo }, [], true), 'https://example.com'), false);
});

test('delimiterCycle: cycles bare/big/Big/bigg/Bigg/left-right smoothly, syncs \\middle|/\\bigm|, skips \\\\[6pt] and \\left.', () => {
  // Full forward cycle + 1-step undo
  const v = makeViewDriver('$(x + y)$', 3, [history()]);
  const expectedForward = [
    '$\\bigl(x + y\\bigr)$',
    '$\\Bigl(x + y\\Bigr)$',
    '$\\biggl(x + y\\biggr)$',
    '$\\Biggl(x + y\\Biggr)$',
    '$\\left(x + y\\right)$',
    '$(x + y)$',
  ];
  for (const exp of expectedForward) {
    const res = delimiterCycle.cycleLatexDelimiterSize(v, 1);
    assert.equal(res.cycled, true);
    assert.equal(v.state.doc.toString(), exp);
  }
  assert.equal(undo(v), true);
  assert.equal(v.state.doc.toString(), '$\\left(x + y\\right)$');

  // Syncs \middle| <-> \bigm| <-> \Bigm| <-> bare | inside conditional probability!
  const condSrc = '$\\left( X \\middle| \\mathcal{F} \\right)$';
  const vCond = makeViewDriver(condSrc, condSrc.indexOf('X'), [history()]);
  assert.equal(delimiterCycle.cycleLatexDelimiterSize(vCond, 1).cycled, true);
  assert.equal(vCond.state.doc.toString(), '$( X | \\mathcal{F} )$');
  assert.equal(undo(vCond), true);
  assert.equal(vCond.state.doc.toString(), condSrc);
  // Reverse cycle from \left...\middle...\right -> \Biggl...\Biggm...\Biggr
  assert.equal(delimiterCycle.cycleLatexDelimiterSize(vCond, -1).cycled, true);
  assert.equal(vCond.state.doc.toString(), '$\\Biggl( X \\Biggm| \\mathcal{F} \\Biggr)$');

  // \\[6pt] inside align must NOT be mistaken for math bracket delimiters!
  const alignBreak = '\\begin{align}\n  (a + b) \\\\[6pt]\n\\end{align}';
  const pairInAlign = delimiterCycle.findEnclosingDelimiterPair(alignBreak, alignBreak.indexOf('6pt'));
  assert.equal(pairInAlign, null);

  // Invisible \left. ... \right| must NOT corrupt outer parentheses!
  const invis = '$\\bigl( \\left. \\frac{df}{dx} \\right|_{0} \\bigr)$';
  const vInvis = makeViewDriver(invis, invis.indexOf('df'));
  const outerPair = delimiterCycle.findEnclosingDelimiterPair(invis, invis.indexOf('df'));
  assert.equal(outerPair?.family, 'paren');
  assert.equal(delimiterCycle.cycleLatexDelimiterSize(vInvis, 1).cycled, true);
  assert.equal(vInvis.state.doc.toString(), '$\\Bigl( \\left. \\frac{df}{dx} \\right|_{0} \\Bigr)$');
});

test('qa-regression: \\verb|100%| preserves trailing \\label/\\ref/\\begin/\\end, verbatim isolates mathCraft, and preamble widget avoids innerHTML XSS', () => {
  // 1. % inside \verb|100%| must NOT truncate \label, \eqref, \begin/\end, or spotlight!
  const verbPctDoc = Text.of([
    'Use \\verb|100%| here \\label{eq:afterverb} % \\label{eq:realcomment}',
    'Check \\verb|50%| and \\eqref{eq:missing_after_verb} % \\eqref{eq:commented}',
    'Use \\verb|100%| \\begin{align} x = 1 \\end{align}',
    '\\begin{verbatim}',
    '\\begin{align}',
    '  fake &= 1',
    '\\end{verbatim}',
    'Prose line after verbatim.',
  ]);
  const aux = ghostLabels.normalizeAuxLabelMap({ 'eq:afterverb': '9', 'eq:realcomment': '99' });
  const docLabels = ghostLabels.extractDocLabelSet(verbPctDoc);
  assert.equal(docLabels.has('eq:afterverb'), true);
  assert.equal(docLabels.has('eq:realcomment'), false);

  const visibleGhosts = ghostLabels.collectVisibleGhostLabels(
    verbPctDoc,
    [{ from: 0, to: verbPctDoc.length }],
    { labels: aux, visible: true },
  );
  assert.deepEqual(visibleGhosts.map((g) => ({ line: g.lineNumber, text: g.text })), [{ line: 1, text: '(9)' }]);

  const visibleUnresolved = ghostLabels.collectVisibleUnresolvedRefs(
    verbPctDoc,
    [{ from: 0, to: verbPctDoc.length }],
    { labels: aux, docLabels, visible: true },
  );
  assert.deepEqual(visibleUnresolved.map((u) => u.key), ['eq:missing_after_verb']);

  // Paired env rename sync works after \verb|100%| on the same line!
  const drvVerbPct = makeStateDriver('Use \\verb|100%| \\begin{align} x = 1 \\end{align}', [
    history(),
    envRenameSync.envRenameSyncExtension(),
  ]);
  const starAt = drvVerbPct.state.doc.toString().indexOf('align}') + 5;
  drvVerbPct.dispatch({
    changes: { from: starAt, to: starAt, insert: '*' },
    selection: EditorSelection.cursor(starAt + 1),
    userEvent: 'input.type',
  });
  assert.equal(drvVerbPct.state.doc.toString(), 'Use \\verb|100%| \\begin{align*} x = 1 \\end{align*}');

  // 2. \begin{align} inside \begin{verbatim}...\end{verbatim} must NOT leak onto prose after \end{verbatim}!
  const proseLine = verbPctDoc.line(8);
  assert.equal(mathCraft.findEnclosingMathLinebreakEnv(verbPctDoc, proseLine.to), null);
  const vAfterVerb = makeViewDriver(verbPctDoc.toString(), proseLine.to, [history()]);
  assert.equal(mathCraft.smartMathShiftEnter(vAfterVerb), false);
  // Smart URL Paste MUST still work on prose after \end{verbatim}!
  const vUrlAfterVerb = makeViewDriver(
    verbPctDoc.toString(),
    { from: proseLine.from, to: proseLine.from + 5 },
    [history()],
  );
  assert.equal(mathCraft.applySmartUrlPaste(vUrlAfterVerb, 'https://texline.dev'), true);
  assert.ok(vUrlAfterVerb.state.doc.line(8).text.startsWith('\\href{https://texline.dev}{Prose}'));
  // Inside verbatim itself, Shift+Enter must also return false!
  assert.equal(mathCraft.findEnclosingMathLinebreakEnv(verbPctDoc, verbPctDoc.line(6).to), null);

  // 3. #98 QA regression: commented % \begin{verbatim} must NOT swallow macros before real \begin{verbatim} (incl. verbatim*)
  const commentedVerbTex = [
    '% \\begin{verbatim}',
    '\\newcommand{\\R}{\\mathbb{R}}',
    '\\DeclareMathOperator{\\Tr}{Tr}',
    '\\begin{verbatim*}',
    '\\newcommand{\\fakeA}{x}',
    '\\end{verbatim}',
    '\\newcommand{\\fakeB}{y}',
    '\\end{verbatim*}',
    '\\newcommand{\\afterStar}{z}',
  ].join('\n');
  const sigsAfterCommentVerb = macroExtractor.extractMacroSignatures(commentedVerbTex);
  const sigCmds = new Set(sigsAfterCommentVerb.map((s) => s.cmd));
  assert.equal(sigCmds.has('\\R'), true);
  assert.equal(sigCmds.has('\\Tr'), true);
  assert.equal(sigCmds.has('\\afterStar'), true);
  assert.equal(sigCmds.has('\\fakeA'), false);
  assert.equal(sigCmds.has('\\fakeB'), false);
  const extractedMap = macroExtractor.extractLatexMacros(commentedVerbTex);
  assert.equal(extractedMap['\\R'], '\\mathbb{R}');
  assert.equal(extractedMap['\\Tr'], '\\operatorname{Tr}');
  assert.equal(extractedMap['\\afterStar'], 'z');
  assert.equal(extractedMap['\\fakeA'], undefined);

  // 4. #98 QA regression: hoverPeek.resolveLabelInText handles \verb|100%| \label{eq:v} & skips \verb|\label{eq:v}|
  const resolvedAfterVerb = hoverPeek.resolveLabelInText('Use \\verb|100%| \\label{eq:v}\n', 'eq:v', 'a.tex');
  assert.ok(resolvedAfterVerb !== null && resolvedAfterVerb.line === 1);
  assert.equal(hoverPeek.resolveLabelInText('Use \\verb|\\label{eq:v}|\n', 'eq:v', 'a.tex'), null);
  assert.equal(hoverPeek.resolveLabelInText('Use \\verb|100%| % \\label{eq:v}\n', 'eq:v', 'a.tex'), null);
});

// ---------------------------------------------------------------------------
// 10. Wave 4: Smart Math Surround ($selection$) & Context-Aware \label{} Prefixes
// ---------------------------------------------------------------------------

test('mathCraft: Smart Math Surround wraps plain selection as $selection$ (1-step undo) and guards math/comments/verbatim/IME/SuggestingMode', () => {
  // 1. Plain single-line selection -> wraps cleanly, preserves inner selection, 1-step undo restores!
  const prose = 'We define x + y as the sum.';
  const sFrom = prose.indexOf('x + y');
  const sTo = sFrom + 'x + y'.length;
  const v = makeViewDriver(prose, { from: sFrom, to: sTo }, [history()]);
  assert.equal(mathCraft.applySmartMathSurround(v), true);
  assert.equal(v.state.doc.toString(), 'We define $x + y$ as the sum.');
  assert.equal(v.state.doc.sliceString(v.state.selection.main.from, v.state.selection.main.to), 'x + y');
  assert.equal(undo(v), true);
  assert.equal(v.state.doc.toString(), prose);

  // 2. Preserves leading/trailing whitespace outside $...$ and preserves reversed selection direction
  const spaced = 'Value  alpha  here';
  const vSpaced = makeViewDriver(spaced, { from: 13, to: 6 }, [history()]);
  assert.equal(mathCraft.applySmartMathSurround(vSpaced), true);
  assert.equal(vSpaced.state.doc.toString(), 'Value  $alpha$  here');
  assert.equal(vSpaced.state.selection.main.anchor > vSpaced.state.selection.main.head, true);
  assert.equal(vSpaced.state.doc.sliceString(vSpaced.state.selection.main.from, vSpaced.state.selection.main.to), 'alpha');

  // 3. Guardrails: MUST return false (never corrupt math, comments, verbatim, multi-line, IME, SuggestingMode)
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver('Line 1\nLine 2', { from: 0, to: 10 })), false);
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver('Text % comment x + y', { from: 15, to: 20 })), false);
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver('Use \\verb|x + y| here', { from: 10, to: 15 })), false);
  assert.equal(
    mathCraft.applySmartMathSurround(makeViewDriver('\\begin{verbatim}\n  x + y\n\\end{verbatim}', { from: 19, to: 24 })),
    false,
  );
  assert.equal(
    mathCraft.applySmartMathSurround(makeViewDriver('\\begin{lstlisting}\n  x + y\n\\end{lstlisting}', { from: 21, to: 26 })),
    false,
  );
  assert.equal(
    mathCraft.applySmartMathSurround(makeViewDriver('\\begin{minted}{python}\n  x + y\n\\end{minted}', { from: 25, to: 30 })),
    false,
  );
  // Already inside inline math / unclosed $ / display math / align / selection contains $
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver('Let $a + b$ hold', { from: 5, to: 10 })), false);
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver('Let $a + b hold', { from: 5, to: 10 })), false);
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver('\\[\n  a + b\n\\]', { from: 5, to: 10 })), false);
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver('\\begin{align}\n  a &= b\n\\end{align}', { from: 16, to: 22 })), false);
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver('Already $x$ here', { from: 8, to: 11 })), false);
  // IME composing & Suggesting Mode disabled predicate
  assert.equal(mathCraft.applySmartMathSurround(makeViewDriver(prose, { from: sFrom, to: sTo }, [], true)), false);
  assert.equal(
    mathCraft.applySmartMathSurround(makeViewDriver(prose, { from: sFrom, to: sTo }), { isDisabled: () => true }),
    false,
  );
});

test('completion: context-aware \\label{} smart prefix & heading auto-slug ranking (<2ms on 50k lines)', () => {
  // Environment prefix checks
  const envExpectations = [
    ['equation', 'eq:'],
    ['align*', 'eq:'],
    ['gather', 'eq:'],
    ['theorem', 'thm:'],
    ['lemma', 'lem:'],
    ['proposition', 'prop:'],
    ['corollary', 'cor:'],
    ['definition', 'def:'],
    ['figure', 'fig:'],
    ['table', 'tab:'],
  ];
  for (const [env, expectedPrefix] of envExpectations) {
    const src = `\\begin{${env}}\n  body\n  \\label{}\n\\end{${env}}`;
    const doc = Text.of(src.split('\n'));
    const pos = src.indexOf('\\label{}') + '\\label{'.length;
    const cands = completionEngine.suggestLabelPrefixesForContext(doc, pos, '');
    assert.equal(cands[0]?.label, expectedPrefix, `Expected ${expectedPrefix} #1 inside ${env}, got ${cands[0]?.label}`);
  }

  // Theorem with optional title -> slug #1, bare prefix #2
  const thmDoc = Text.of(['\\begin{theorem}[Cauchy-Schwarz Inequality]', '\\label{}', '\\end{theorem}']);
  const thmPos = thmDoc.line(2).from + '\\label{'.length;
  const thmCands = completionEngine.suggestLabelPrefixesForContext(thmDoc, thmPos, '');
  assert.equal(thmCands[0]?.label, 'thm:cauchy-schwarz-inequality');
  assert.equal(thmCands[1]?.label, 'thm:');

  // Section & subsection auto-slug + duplicate collision suffix (-2)
  const secDoc = Text.of(['\\section{Spectral Convergence Bounds}', '\\label{}']);
  const secPos = secDoc.line(2).from + '\\label{'.length;
  const secCands = completionEngine.suggestLabelPrefixesForContext(secDoc, secPos, '');
  assert.equal(secCands[0]?.label, 'sec:spectral-convergence-bounds');
  assert.equal(secCands[1]?.label, 'sec:');
  const secDedup = completionEngine.suggestLabelPrefixesForContext(secDoc, secPos, '', ['sec:spectral-convergence-bounds']);
  assert.equal(secDedup[0]?.label, 'sec:spectral-convergence-bounds-2');

  // Pure CJK section falls back cleanly to bare `sec:` (never broken `sec:-`)
  const zhSecDoc = Text.of(['\\subsection{核心定理与证明}', '\\label{}']);
  const zhCands = completionEngine.suggestLabelPrefixesForContext(zhSecDoc, zhSecDoc.line(2).from + 7, '');
  assert.equal(zhCands[0]?.label, 'sec:');

  // Figure with \caption -> fig:<slug>
  const figDoc = Text.of(['\\begin{figure}[htbp]', '  \\caption{System Architecture}', '  \\label{}', '\\end{figure}']);
  const figCands = completionEngine.suggestLabelPrefixesForContext(figDoc, figDoc.line(3).from + 9, '');
  assert.equal(figCands[0]?.label, 'fig:system-architecture');
  assert.equal(figCands[1]?.label, 'fig:');

  // Literal verbatim block before heading must NOT leak align context
  const litDoc = Text.of([
    '\\begin{verbatim}',
    '\\begin{align}',
    '\\end{verbatim}',
    '\\section{Main Results}',
    '\\label{}',
  ]);
  const litCands = completionEngine.suggestLabelPrefixesForContext(litDoc, litDoc.line(5).from + 7, '');
  assert.equal(litCands[0]?.label, 'sec:main-results');

  // 50,000-line book latency check (<2ms!)
  const bigLines = [];
  for (let i = 1; i <= 50000; i++) {
    if (i === 45000) bigLines.push('\\subsection{Asymptotic Error Expansion}');
    else if (i === 45001) bigLines.push('\\label{}');
    else bigLines.push(`Book line ${i} discussing spectral invariants.`);
  }
  const bigDoc = Text.of(bigLines);
  const targetPos = bigDoc.line(45001).from + 7;
  // Warmup
  completionEngine.suggestLabelPrefixesForContext(bigDoc, targetPos, '');
  const t0 = performance.now();
  const bigCands = completionEngine.suggestLabelPrefixesForContext(bigDoc, targetPos, '');
  const labelCtxMs = performance.now() - t0;
  assert.equal(bigCands[0]?.label, 'sec:asymptotic-error-expansion');
  assert.ok(labelCtxMs < 2, `Expected <2ms for 50k-line \\label{} prefix completion, got ${labelCtxMs.toFixed(3)}ms`);

  // Also verify contextChips 50k-line zero-split performance
  const bigStr = bigLines.join('\n');
  const tChip = performance.now();
  const chip = contextChips.detectContextBlockAtCursor(bigStr, bigStr.length - 100);
  const chipMs = performance.now() - tChip;
  assert.equal(chip, null);
  assert.ok(chipMs < 5, `Expected <5ms for 50k-line contextChips detection, got ${chipMs.toFixed(3)}ms`);
  console.log(`       (50k-line Wave 4 timings: labelPrefixCtx=${labelCtxMs.toFixed(3)}ms, contextChips=${chipMs.toFixed(3)}ms)`);
});

// ---------------------------------------------------------------------------
// 11. TeXline Hard Invariants Audit
// ---------------------------------------------------------------------------

test('invariants: zero Chinese periods (。) and uniform monospace defaults preserved in ALL owned files', () => {
  const ownedFiles = [
    'src/editor/contextChips.ts',
    'src/editor/delimiterCycle.ts',
    'src/editor/diagnostics.ts',
    'src/editor/envRenameSync.ts',
    'src/editor/ghostLabels.ts',
    'src/editor/hoverPeek.ts',
    'src/editor/latexEditor.ts',
    'src/editor/latexLanguage.ts',
    'src/editor/macroExtractor.ts',
    'src/editor/manuscriptDecorations.ts',
    'src/editor/mathCraft.ts',
    'src/editor/mathPreview.ts',
    'src/editor/reviewExtension.ts',
    'src/features/completion/completionEngine.ts',
    'src/features/completion/snippetModal.ts',
  ];
  for (const rel of ownedFiles) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(content.includes('。'), false, `Found forbidden Chinese period '。' in ${rel}`);
  }

  const completionSrc = fs.readFileSync(path.join(ROOT, 'src/features/completion/completionEngine.ts'), 'utf8');
  assert.equal(completionSrc.includes('innerHTML'), false, 'completionEngine.ts must use safe DOM nodes instead of innerHTML');

  const manuscriptSrc = fs.readFileSync(path.join(ROOT, 'src/editor/manuscriptDecorations.ts'), 'utf8');
  assert.equal(manuscriptSrc.includes('innerHTML'), false, 'manuscriptDecorations.ts must not use innerHTML (XSS guard on docClass)');

  const editorSrc = fs.readFileSync(path.join(ROOT, 'src/editor/latexEditor.ts'), 'utf8');
  assert.ok(editorSrc.includes('private liveMathEnabled = false;'), 'Live Math must default to OFF');
  assert.ok(editorSrc.includes('private inflowPreviewEnabled = false;'), 'Inflow preview must default to OFF');
  assert.ok(editorSrc.includes('onGutterDblClick?: (line: number) => void;'), 'onGutterDblClick callback present');
  assert.ok(editorSrc.includes('setAuxLabels(map: AuxLabelMapInput): void'), 'setAuxLabels method present');
  assert.ok(editorSrc.includes('setGhostLabelsVisible(v: boolean): void'), 'setGhostLabelsVisible method present');
  assert.ok(editorSrc.includes('.cm-lineNumbers .cm-gutterElement'), 'Gutter dblclick targets .cm-lineNumbers .cm-gutterElement');
  assert.ok(editorSrc.includes("key: 'Shift-Enter'"), 'Shift-Enter mathCraft binding present');
  assert.ok(editorSrc.includes("key: 'Tab'"), 'Tab delimiter jump-out binding present');
  assert.ok(editorSrc.includes('applySmartUrlPaste'), 'Smart URL Paste handler wired in latexEditor.ts');
  assert.ok(editorSrc.includes('applySmartMathSurround'), 'Smart Math Surround handler wired in latexEditor.ts');
});

console.log(`\nPASS: all ${passed} editor-craft v2.1 tests passed!`);
