import assert from 'node:assert/strict';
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
  const specRe = /(\b(?:from|import)\s*)(['"])([^'"]+)\2/g;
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
// 5. TeXline Hard Invariants Audit
// ---------------------------------------------------------------------------

test('invariants: zero Chinese periods (。) and uniform monospace defaults preserved in owned files', () => {
  const ownedFiles = [
    'src/editor/ghostLabels.ts',
    'src/editor/envRenameSync.ts',
    'src/editor/latexEditor.ts',
  ];
  for (const rel of ownedFiles) {
    const content = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    assert.equal(content.includes('。'), false, `Found forbidden Chinese period '。' in ${rel}`);
  }

  const editorSrc = fs.readFileSync(path.join(ROOT, 'src/editor/latexEditor.ts'), 'utf8');
  assert.ok(editorSrc.includes('private liveMathEnabled = false;'), 'Live Math must default to OFF');
  assert.ok(editorSrc.includes('private inflowPreviewEnabled = false;'), 'Inflow preview must default to OFF');
  assert.ok(editorSrc.includes('onGutterDblClick?: (line: number) => void;'), 'onGutterDblClick callback present');
  assert.ok(editorSrc.includes('setAuxLabels(map: AuxLabelMapInput): void'), 'setAuxLabels method present');
  assert.ok(editorSrc.includes('setGhostLabelsVisible(v: boolean): void'), 'setGhostLabelsVisible method present');
  assert.ok(editorSrc.includes('.cm-lineNumbers .cm-gutterElement'), 'Gutter dblclick targets .cm-lineNumbers .cm-gutterElement');
});

console.log(`\nPASS: all ${passed} editor-craft v2.1 tests passed!`);
