// Run from an isolated copy of TeXline. The reference spans are handwritten.
// This suite targets the pure parsers + production controller with in-memory CM.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import { EditorState } from '@codemirror/state';
import { history, undo, redo, isolateHistory } from '@codemirror/commands';

const i18n = { getCurrentLang: () => 'zh', t: name => name, tr: (_, name) => name };
const modules = { '../../ui/i18n': i18n };
function load(name) {
  const source = fs.readFileSync('src/features/beamer/' + name + '.ts', 'utf8');
  const out = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  }}).outputText;
  const exp = modules['./' + name] = {};
  Function('exports', 'require', out)(exp, spec => modules[spec] || {});
  return exp;
}
modules['../paperMap/texScan'] = load('../paperMap/texScan');
const bp = load('beamerParser'), ov = load('overlayWorkbench');
const { BeamerModeController } = load('beamerMode');
const raw = String.raw;
const checks = [];
function check(label, fn) {
  try { fn(); checks.push({ label, pass: true }); }
  catch (error) { checks.push({ label, pass: false, detail: error.message.slice(0, 820) }); }
}
const frame = body => '\\begin{frame}\n' + body + '\n\\end{frame}';
const fields = (src, patch) => bp.applyBeamerDocMeta(src, { ...bp.extractBeamerDocMeta(src), ...patch });
const overlay = (src, step, index = 0) => {
  const items = ov.parseOverlayItems(src);
  items[index].startStep = step;
  return ov.rebuildFrameWithOverlays(src, items, new Set([items[index].lineIndex]));
};

const deck = raw`\documentclass[aspectratio = 169,other={x]}]{beamer}
\newcommand{\demo}{\title{Example}}
% \title{placeholder}
\title  % project
[short {]}]{   标题 \textbf{甲}   }
\author[短]{  Lab \& Co.  }
\begin{document}
\begin{frame}
\frametitle<2->[short {]}]{A \textbf{B}}
\note<2->[item]{   讲义 \emph{节}  }
\end{frame}
\end{document}`;
check('settings · untouched', () => assert.equal(fields(deck, {}), deck));
check('settings · literal title with commented and nested option', () =>
  assert.equal(bp.extractBeamerDocMeta(deck).title, raw`标题 \textbf{甲}`));
check('settings · macro definition and all surrounding trivia survive', () =>
  assert.equal(fields(deck, { title: '新题' }), deck.replace(raw`标题 \textbf{甲}`, '新题')));
check('settings · retain leading/trailing spaces inside group', () =>
  assert.equal(fields(deck, { author: '乙' }), deck.replace(raw`Lab \& Co.`, '乙')));
check('settings · only aspect ratio digits', () =>
  assert.equal(fields(deck, { aspectRatio: '43' }), deck.replace('169', '43')));
check('settings · duplicate commands block ambiguous edit', () => {
  const src = deck.replace('\\begin{document}', '\\author{Else}\n\\begin{document}');
  assert.equal(fields(src, { author: 'someone' }), src);
});
check('settings · unbalanced replacement rejected', () =>
  assert.equal(fields(deck, { author: 'Lab}' }), deck));
check('settings · inserted command cannot redirect second patch', () =>
  assert.equal(fields(deck, { title: '\\author{X}', author: 'Y' }), deck));
check('settings · commented aspect ratio ignored', () => {
  const src = deck.replace('aspectratio = 169,other={x]}', '% aspectratio=43\n aspectratio = 1610');
  assert.equal(fields(src, { aspectRatio: '169' }), src.replace('1610', '169'));
});
const slide = frame(raw`\frametitle<2->[short {]}]{A \textbf{B}}
\note<2->[item]{   讲义 \emph{节}  }`);
check('title · nested option and body', () =>
  assert.equal(bp.updateFrameTitleInSource(slide, '标题'), slide.replace(raw`A \textbf{B}`, '标题')));
check('title · empty untouched title stays absent', () =>
  assert.equal(bp.updateFrameTitleInSource(frame('Body'), ''), frame('Body')));
check('title · unbalanced title rejected', () =>
  assert.equal(bp.updateFrameTitleInSource(slide, '失配{'), slide));
check('title · avoid truncating literal code', () => {
  const src = frame(raw`\frametitle{A \verb|%}| B}`);
  assert.equal(bp.updateFrameTitleInSource(src, bp.editableFrameTitle(src)), src);
});
check('notes · keep spaces and overlay syntax', () =>
  assert.equal(bp.updateFrameNotesInSource(slide, '新讲义'), slide.replace(raw`讲义 \emph{节}`, '新讲义')));
check('notes · insertion cannot close frame', () =>
  assert.equal(bp.updateFrameNotesInSource(slide, '\\end{frame}'), slide));
check('notes · ignore definitions and source literals', () => {
  const src = frame(raw`\newcommand{\X}{\note{hidden}}
\verb|\note{ignored}|
\detokenize{\note{example}}
\note<2->% keep
[item]{Shown}`);
  assert.deepEqual(bp.parseBeamerFrames(src)[0].notes, ['Shown']);
  assert.equal(bp.updateFrameNotesInSource(src, '新'), src.replace('Shown', '新'));
});
check('notes · adjacent paragraphs not flattened across overlay notes', () => {
  const src = frame('\\note{A\n\nB}\n\\note<2>{C}');
  assert.equal(bp.updateFrameNotesInSource(src, 'A\n\nD'), src);
});
const list = raw`\begin{itemize}
  \item[{\emph{a]b}}]<3-> 正文 % keep
  \pause
  \item<2,4> question
\end{itemize}`;
check('overlay · unchanged round-trip preserves pauses and unsupported specs', () =>
  assert.equal(ov.rebuildFrameWithOverlays(list, ov.parseOverlayItems(list)), list));
check('overlay · only spec inside post-label overlay', () =>
  assert.equal(overlay(list, 5), list.replace('<3->', '<5->')));
check('overlay · spaces before optional overlay', () => {
  const src = list.replace(raw`[{\emph{a]b}}]<3->`, '  <3->');
  assert.equal(overlay(src, 5), src.replace('<3->', '<5->'));
});
check('overlay · unsupported discontinuous spec preserved', () => assert.equal(overlay(list, 5, 1), list));
check('overlay · avoid stale line offsets', () => {
  const items = ov.parseOverlayItems(list);
  items[0].startStep = 4;
  const src = list.replace('正文', '改写');
  assert.equal(ov.rebuildFrameWithOverlays(src, items, new Set([1])), src);
});
check('overlay · source examples excluded', () => {
  const src = raw`\newcommand{\example}{
  \item<2-> Do not edit
}
\begin{lstlisting}
  \item No
\end{lstlisting}
\begin{enumerate}
  \item Yes
\end{enumerate}`;
  assert.equal(ov.parseOverlayItems(src).length, 1);
});
check('frame · macro definitions and literal commands do not create slides', () => {
  const src = raw`\begin{document}
\def\example{\frame{not shown}}
\string\frame{literal}
\frame{real}
\end{document}`;
  assert.deepEqual(bp.parseBeamerFrames(src).map(f => f.rawSource), ['\\frame{real}']);
});



check('settings · conditional title cannot be silently replaced as top-level setting', () => {
  const src = deck.replace('\\title  % project', '\\ifx\\flag\\enabled\n\\title  % project').replace('\\author[短]', '\\fi\n\\author[短]');
  assert.equal(fields(src, { title: 'X' }), src);
});
check('notes · code within custom inactive branch requires source editing', () => {
  const src = frame('\\ifx\\flag\\enabled\n\\note{A}\\fi');
  assert.equal(bp.updateFrameNotesInSource(src, 'B'), src);
});
check('notes · replacement cannot introduce a title', () => {
  const src = frame('\\note{A}');
  assert.equal(bp.updateFrameNotesInSource(src, '\\frametitle{X}'), src);
});
check('title · a new title may not alter note structure', () => {
  const src = frame('A');
  assert.equal(bp.updateFrameTitleInSource(src, '\\note{X}'), src);
});
check('overlay · a raw command after verb cannot become writable', () => {
  const src = '\\begin{itemize}\n\\verb|demo|\\item<2-> Bad\n\\end{itemize}';
  assert.equal(ov.parseOverlayItems(src).filter(item => !item.target.readOnly).length, 0);
});
check('overlay · editing a field in dynamic branches is rejected', () => {
  const src = '\\begin{itemize}\n\\ifx\\flag\\enabled\n\\item<2-> A\n\\fi\n\\end{itemize}';
  assert.equal(overlay(src, 3), src);
});
check('overlay · spec after a masked literal must remain intact', () => {
  const src = '\\begin{itemize}\n\\item \\verb|<|<3-> Midline example\n\\end{itemize}';
  assert.equal(overlay(src, 4), src);
});
check('settings · clears a class option neither inside a macro nor in a comment', () => {
  const src = deck.replace('aspectratio = 169,other={x]}', 'other={aspectratio=43,x]},aspectratio  =  169');
  assert.equal(fields(src, { aspectRatio: '1610' }), src.replace('169', '1610'));
});
check('settings · comments within metadata survive or abort', () => {
  const src = deck.replace('Lab \\& Co.', 'Lab % data source\n\\& Co.');
  assert.equal(fields(src, { author: 'X' }), src);
});
check('title · malformed optional command never creates a second title', () => {
  const src = frame('\\frametitle[short{a} X');
  assert.equal(bp.updateFrameTitleInSource(src, 'A'), src);
});
check('overlay · not a list item outside bullet lists', () => {
  const src = raw`\begin{thebibliography}{1}
\item<2-> bibliography item
\end{thebibliography}`;
  assert.equal(ov.parseOverlayItems(src).filter(item => !item.target.readOnly).length, 0);
});

check('settings · long initial license cannot hide beamer class', () => {
  assert.equal(bp.isBeamerDocument('% header\n'.repeat(3000) + deck), true);
});
check('frame · nested option label is not the slide label', () => {
  const src = raw`\begin{frame}[environment={label=hidden},label={main}]{Title}Body\end{frame}`;
  assert.equal(bp.parseBeamerFrames(src)[0].frameLabel, 'main');
});
check('frame · dynamic label is protected from copying', () => {
  const src = raw`\begin{frame}[label=\slideKey]{Title}Body\end{frame}`;
  assert.equal(bp.parseBeamerFrames(src)[0].hasExplicitLabel, true);
});
check('title · malformed frame options require source editing', () => {
  const src = raw`\begin{frame}[unknown {Title}Body\end{frame}`;
  assert.equal(bp.updateFrameTitleInSource(src, 'X'), src);
});
check('notes · malformed frame options require source editing', () => {
  const src = raw`\begin{frame}[label={id} missing bracket]Body\end{frame}`.replace(']', '');
  assert.equal(bp.updateFrameNotesInSource(src, 'X'), src);
});
check('notes · refuse to convert an unbalanced source frame', () => {
  const src = frame('oops {');
  assert.equal(bp.updateFrameNotesInSource(src, 'Y'), src);
});
check('title · nested labels protected if title replaced', () => {
  const src = raw`\begin{frame}{A \label{fig:a}}Body\end{frame}`;
  assert.equal(bp.updateFrameTitleInSource(src, 'X'), src);
});

// Production controller field writeback + real CM6 transactions. The
// rendering/bridge layer isn't used in this headless test.
function mockController(initial) {
  const view = { state: EditorState.create({ doc: initial, extensions: [history()] }) };
  view.dispatch = patch => { view.state = patch.startState ? patch.state : view.state.update(patch).state; };
  const live = { file: 'deck.tex', version: 71, generation: 9, editable: true };
  const edits = [], toasts = [];
  const hooks = {
    getFilePath: () => live.file, getVersion: () => live.version, getGeneration: () => live.generation,
    getText: () => view.state.doc.toString(), canEdit: () => live.editable, showToast: message => toasts.push(message),
    replaceRangeAtomic: (from, to, insert) => {
      edits.push({ from, to, insert });
      view.dispatch({ changes: { from, to, insert }, annotations: isolateHistory.of('full') });
      live.version++;
    },
  };
  const ctrl = Object.assign(Object.create(BeamerModeController.prototype), {
    hooks, session: 4, active: true, parsedVersion: live.version, frames: bp.parseBeamerFrames(initial),
    activeFrameIdx: 0, previewEl: { querySelector: () => null }, refreshFrames() {},
  });
  return { view, live, ctrl, text: hooks.getText, edits, toasts };
}

const ops = [
  ['settings', 'Lab \\& Co.', 'Q', () => fields(deck, { author: 'Q' })],
  ['title', 'A \\textbf{B}', '新', () => bp.updateFrameTitleInSource(slide, '新')],
  ['notes', '讲义 \\emph{节}', '新🌿', () => bp.updateFrameNotesInSource(slide, '新🌿')],
  ['overlay', '3', '5', () => overlay(list, 5)],
];
for (const [kind, old, replacement, edit] of ops) {
  const scope = kind === 'settings' ? deck : kind === 'overlay' ? list : slide;
  const prefix = '% 👩‍🔬\n', initial = prefix + scope + '\n% tail';
  const next = initial.replace(old, replacement);
  const start = initial.indexOf(old), end = start + old.length;
  check(kind + ' · exact changed CM range + 1-step undo and redo', () => {
    const { view, ctrl, edits, text } = mockController(initial);
    assert.equal(ctrl.replaceField(ctrl.editStamp(), prefix.length, scope, scope), true);
    assert.equal(ctrl.replaceField(ctrl.editStamp(), prefix.length, scope, edit()), true);
    assert.deepEqual(edits, [{ from: start, to: end, insert: replacement }]);
    assert.equal(text(), next);
    assert.ok(undo(view));
    assert.equal(text(), initial);
    assert.equal(undo(view), false);
    assert.ok(redo(view));
    assert.equal(text(), next);
  });
  check(kind + ' · refuse stale writes after reload, conflict, file change, wrong range or exit', () => {
    for (const stale of ['version', 'generation', 'file', 'conflict', 'session', 'exit', 'range']) {
      const { ctrl, live, edits, text } = mockController(initial);
      const stamp = ctrl.editStamp();
      if (stale === 'generation') live.generation++;
      if (stale === 'version') live.version++;
      if (stale === 'file') live.file = 'other.tex';
      if (stale === 'conflict') live.editable = false;
      if (stale === 'session') ctrl.session++;
      if (stale === 'exit') ctrl.active = false;
      assert.equal(ctrl.replaceField(stamp, prefix.length + Number(stale === 'range'), scope, edit()), false, stale);
      assert.equal(edits.length, 0);
      assert.equal(text(), initial);
    }
  });
}
check('notes · commit rejects same raw slide after unrelated document change', () => {
  const { ctrl, text, live } = mockController(deck);
  ctrl.notesStamp = ctrl.editStamp();
  ctrl.notesBase = ctrl.frames[0];
  ctrl.notesDraft = '新备注';
  live.version++;
  assert.equal(ctrl.commitNotesDraftIfNeeded(), false);
  assert.equal(text(), deck);
  assert.equal(ctrl.notesDraft, '新备注');
});
check('reorder · moving across external notes does not strand them', () => {
  const src = frame('A') + '\n\\note{note A}\n' + frame('B');
  const result = bp.moveBeamerFrameInSource(src, 0, 1);
  assert.equal(result.ok, false);
  assert.equal(result.text, src);
});
check('copy · label with spaces still blocks duplication', () =>
  assert.equal(bp.parseBeamerFrames(frame('\\label % comment\n  {x}'))[0].hasExplicitLabel, true));
check('slide · no destructive split on nested declarations or following comment', () => {
  const slide = frame('\\newcommand{\\example}{\\end{frame}}\\relax\n\\string\\end{frame}');
  assert.equal(bp.parseBeamerFrames(slide)[0].rawSource, slide);
});


check('controller · frame settings and overlay callbacks revalidate the live document generation', () => {
  const item = frame('\\begin{itemize}\n\\item<2-> 第一项\n\\end{itemize}');
  const src = deck.replace(slide, item);
  assert.ok(src.includes(item));
  const controls = {}, meta = bp.extractBeamerDocMeta(src);
  const keys = ['title', 'subtitle', 'author', 'institute', 'date', 'theme', 'colorTheme', 'aspectRatio'];
  ['title', 'sub', 'auth', 'inst', 'date', 'theme', 'color', 'ar'].forEach((field, i) => {
    const id = 'bm-m-' + field;
    controls[id] = { id, value: meta[keys[i]] };
  });
  const inputList = Object.values(controls);
  controls['bm-m-apply'] = {}; controls['bm-m-cancel'] = {};
  modules['../../ui/dom'] = {
    escHtml: s => s, qs: (_, selector) => controls[selector.slice(1)],
    mountModal: () => ({ box: { querySelectorAll: () => inputList }, close: () => {} }),
  };
  const mode = load('beamerMode').BeamerModeController;
  const previous = ov.openOverlayWorkbench;
  let opts;
  ov.openOverlayWorkbench = captured => { opts = captured; return { invalidate() {}, close() {} }; };
  try {
    for (const field of ['author', 'overlay']) for (const stale of [true, false]) {
      const { ctrl, live, view, text, edits } = mockController(src);
      Object.setPrototypeOf(ctrl, mode.prototype);
      ctrl.hooks.getEngine = () => 'xelatex';
      if (field === 'overlay') ctrl.openOverlayForActiveFrame();
      else {
        controls['bm-m-auth'].value = meta.author;
        ctrl.openDocSettingsModal();
        controls['bm-m-auth'].value = '机构乙';
      }
      if (stale) live.generation++;
      if (field === 'overlay') assert.equal(opts.onApply(overlay(item, 5)), !stale);
      else controls['bm-m-apply'].onclick();
      const expected = field === 'author' ? src.replace('Lab \\& Co.', '机构乙') : src.replace('<2-> 第一项', '<5-> 第一项');
      assert.equal(edits.length, stale ? 0 : 1);
      assert.equal(text(), stale ? src : expected);
      if (!stale) {
        assert.ok(undo(view)); assert.equal(text(), src);
        assert.ok(redo(view)); assert.equal(text(), expected);
      }
    }
  } finally { ov.openOverlayWorkbench = previous; }
});
check('controller · pending note commit preserves its envelope and undoes in one step', () => {
  const { ctrl, view, text, edits } = mockController(deck);
  ctrl.notesStamp = ctrl.editStamp();
  ctrl.notesBase = ctrl.frames[0];
  ctrl.notesDraft = '只改这段';
  assert.ok(ctrl.commitNotesDraftIfNeeded());
  const expected = deck.replace('讲义 \\emph{节}', '只改这段');
  assert.equal(text(), expected);
  assert.equal(edits.length, 1);
  assert.ok(undo(view)); assert.equal(text(), deck);
  assert.ok(redo(view)); assert.equal(text(), expected);
});
check('controller · inline title rename does not trim or flatten unchanged multiline titles', () => {
  const src = frame('\\frametitle{  A\n B  }正文');
  const previous = globalThis.document;
  const input = { focus() {}, select() {}, set value(v) { this.val = v.replace(/[\r\n]/g, ''); }, get value() { return this.val; } };
  globalThis.document = { createElement: () => input };
  try {
    for (const operation of ['unchanged', 'edit', 'stale']) {
      const { ctrl, live, view, edits, text } = mockController(src);
      ctrl.rowElements = new Map([[0, { querySelector: () => ({ replaceWith() {} }) }]]);
      ctrl.startInlineRename(0);
      if (operation !== 'unchanged') input.value = 'C';
      if (operation === 'stale') live.generation++;
      input.onkeydown({ key: 'Enter', stopPropagation() {}, preventDefault() {} });
      assert.equal(edits.length, operation === 'edit' ? 1 : 0);
      const expected = src.replace('A\n B', 'C');
      assert.equal(text(), operation === 'edit' ? expected : src);
      if (operation === 'edit') {
        assert.ok(undo(view)); assert.equal(text(), src);
        assert.ok(redo(view)); assert.equal(text(), expected);
      }
    }
  } finally { globalThis.document = previous; }
});
check('controller · dynamic frame labels are not silently detached from a replay', () => {
  const src = raw`\begin{frame}[label=\slideKey]{T}Body\end{frame}
\againframe{\slideKey}`;
  const { ctrl, edits, text } = mockController(src);
  ctrl.selectedIndices = new Set([0]);
  ctrl.rowElements = new Map([[0, {}]]);
  ctrl.selectFrame = () => {};
  ctrl.editSelected('delete');
  assert.equal(edits.length, 0);
  assert.equal(text(), src);
});

check('reorder · cannot move a replay before its definition', () => {
  const src = raw`\begin{frame}[label=a]{T}Body\end{frame}
\againframe{a}`;
  assert.equal(bp.moveBeamerFrameInSource(src, 1, -1).text, src);
});

// These variants test lexical robustness only. They aren't additional papers.
const seed = 0x5550137;
let rand = seed;
const pick = (array) => array[(rand = (Math.imul(rand, 1664525) + 1013904223) >>> 0) % array.length];
const count = 192;
check('generated · comments, optional groups, CRLF, Unicode and nested macros', () => {
  for (let i = 0; i < count; ++i) {
    const line = pick(['\n', '\r\n']);
    const sep = pick([' ', '\t', '  ', ' % unbalanced } ] {' + line]);
    const pad = pick([' ', '  ', '\t']);
    let value = pick(['单位', '𝛿', 'count \\%', '⚛', 'A \\& B', '\\{x\\}', 'मानक']);
    for (let j = 0; j < i % 6; ++j) value = pick(['\\textbf', '\\smash', '\\emph']) + '{' + value + '}';
    const content = '{' + pad + value + pad + '}';
    const spec = pick(['[a]', '[{]}]', '[{A \\emph{X}}]', '']);
    const item = '\\item' + spec + '<3-> Main';
    const src = ['\\begin{frame}', '\\frametitle<2->' + sep + spec + content, '\\begin{itemize}', item,
      '\\end{itemize}', '\\note' + sep + '<2->' + spec + content, '\\end{frame}'].join(line);
    const replacement = '新 \\textbf{v' + i + '}';
    assert.equal(bp.updateFrameTitleInSource(src, bp.editableFrameTitle(src)), src);
    assert.equal(bp.updateFrameTitleInSource(src, replacement), src.replace(value, replacement));
    assert.equal(bp.updateFrameNotesInSource(src, value), src);
    assert.equal(bp.updateFrameNotesInSource(src, replacement), src.slice(0, src.lastIndexOf(value)) + replacement + src.slice(src.lastIndexOf(value) + value.length));
    assert.equal(overlay(src, 5), src.replace('<3->', '<5->'));
    const pre = ['\\documentclass{beamer}', '\\author' + sep + spec + content, '\\begin{document}', src, '\\end{document}'].join(line);
    assert.equal(fields(pre, {}), pre);
    assert.equal(fields(pre, { author: replacement }), pre.replace(value, replacement));
  }
});

const failures = checks.filter(t => !t.pass);
console.log(JSON.stringify({ seed, generatedVariants: count, passed: checks.length - failures.length, total: checks.length, failures }, null, 2));
if (failures.length) process.exitCode = 1;

const recheck = process.argv.includes('--recheck');
if (process.argv.includes('--tex') || recheck) {
  const { createHash } = await import('node:crypto');
  const { spawnSync } = await import('node:child_process');
  const path = await import('node:path');
  const destination = process.argv[process.argv.indexOf(recheck ? '--recheck' : '--tex') + 1];
  assert.ok(destination && fs.existsSync(destination) === recheck, 'Use --tex NEW_DIRECTORY or --recheck EXISTING_DIRECTORY');
  const work = path.resolve(destination);
  if (!recheck) fs.mkdirSync(work);
  // This test never compiles a user-supplied source or reads a current project.
  const env = { ...process.env, TEXMFCONFIG: path.join(work, 'cfg'), TEXMFVAR: path.join(work, 'var'),
    TEXMFHOME: path.join(work, 'home'), TEXINPUTS: '.;', TEXMFOUTPUT: work };
  const run = (exe, args) => {
    const { status, stdout, stderr } = spawnSync(exe, args, { cwd: work, env, encoding: 'utf8', windowsHide: true, timeout: 90000 });
    assert.equal(status, 0, exe + ' ' + (stderr + stdout).slice(-800));
    return stdout;
  };
  const sha = text => createHash('sha256').update(text).digest('hex');
  const fixture = raw`% UTF-8 / CRLF
\documentclass[aspectratio=169,fontset=fandol]{ctexbeamer}
\setbeameroption{show notes}
\setbeamertemplate{navigation symbols}{}
\newcommand{\demo}{\title{unused}}
\title[报告]{光谱分析}
\author[A]{  研究组甲  }
\date{}
\begin{document}
\begin{frame}
\titlepage
\end{frame}
\begin{frame}
\frametitle<1->[谱]{估计\textbf{误差}}
\begin{itemize}
  \item<1-> 样本 A: 37.14
  \item<2-> 误差 B: 5.29 % keep
\end{itemize}
\note<2>{   讲解第二步   }
\end{frame}
\end{document}
`.replaceAll('\n', '\r\n');
  const frame2 = fixture.slice(fixture.lastIndexOf('\\begin{frame}'), fixture.lastIndexOf('\\end{frame}') + '\\end{frame}'.length);
  const variants = {
    baseline: fixture,
    unchanged: fields(fixture, {}).replace(frame2, bp.updateFrameNotesInSource(
      bp.updateFrameTitleInSource(ov.rebuildFrameWithOverlays(frame2, ov.parseOverlayItems(frame2)), bp.editableFrameTitle(frame2)),
      '讲解第二步')),
    title: fixture.replace(frame2, bp.updateFrameTitleInSource(frame2, '置信区间')),
    author: fields(fixture, { author: '研究组乙' }),
    notes: fixture.replace(frame2, bp.updateFrameNotesInSource(frame2, '讲解末步')),
    overlay: fixture.replace(frame2, overlay(frame2, 3, 1)),
  };
  const expected = {
    baseline: fixture, unchanged: fixture, title: fixture.replace('估计\\textbf{误差}', '置信区间'),
    author: fixture.replace('研究组甲', '研究组乙'), notes: fixture.replace('讲解第二步', '讲解末步'),
    overlay: fixture.replace('<2->', '<3->'),
  };
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const prior = recheck && JSON.parse(fs.readFileSync(path.join(work, 'manifest.json'), 'utf8'));
  const report = { engine: recheck ? prior.engine : run('xelatex', ['--version']).split('\n')[0].trim(), samples: {} };
  for (const name of ['baseline', 'overlay', 'unchanged', 'title', 'author', 'notes']) {
    const tex = variants[name];
    const bytes = Buffer.from(tex);
    assert.equal(tex, expected[name]);
    const main = name + '.tex';
    let elapsedMs = null;
    if (!recheck) {
      fs.writeFileSync(path.join(work, main), bytes, { flag: 'wx' });
      const start = performance.now();
      for (let pass = 0; pass < 2; ++pass) run('xelatex', ['-no-shell-escape', '-halt-on-error', '-file-line-error',
        '-interaction=nonstopmode', '-synctex=1', main]);
      elapsedMs = Math.round(performance.now() - start);
    }
    assert.deepEqual(fs.readFileSync(path.join(work, main)), bytes);
    const task = getDocument({
      data: new Uint8Array(fs.readFileSync(path.join(work, name + '.pdf'))), useSystemFonts: false,
      cMapUrl: path.resolve('node_modules/pdfjs-dist/cmaps') + '/', cMapPacked: true,
    });
    let pages = [];
    try {
      const doc = await task.promise;
      for (let i = 1; i <= doc.numPages; i++) {
        const page = await doc.getPage(i);
        const content = await page.getTextContent();
        pages.push(content.items.map(item => item.str || '').join(''));
      }
    } finally { await task.destroy(); }
    const pdfText = pages.join('\f');
    pages = pages.map(p => p.replace(/\s+/g, ''));

    const nav = fs.readFileSync(path.join(work, name + '.nav'), 'utf8');
    const ranges = Array.from(nav.matchAll(/\\beamer@framepages\s*\{(\d+)\}\{(\d+)\}/g), m => [Number(m[1]), Number(m[2])]);
    const data = { sha256: sha(bytes), pdfTextSHA: sha(pdfText), pages, ranges, elapsedMs };
    report.samples[name] = data;
    if (recheck) {
      assert.equal(prior.samples[name].sha256, data.sha256);
      assert.equal(prior.samples[name].pdfTextSHA, data.pdfTextSHA);
      assert.deepEqual(prior.samples[name].ranges, data.ranges);
    } else fs.writeFileSync(path.join(work, 'manifest.json'), JSON.stringify(report, null, 2));
    assert.ok(pages[0].includes(name === 'author' ? '研究组乙' : '研究组甲'), pages.join(' | '));
    assert.ok(pages[1].includes(name === 'title' ? '置信区间' : '估计误差'), pages.join(' | '));
    assert.ok(pages[1].includes('37.14') && !pages[1].includes('5.29'), pages.join(' | '));
    assert.ok(pages.some(p => p.includes(name === 'notes' ? '讲解末步' : '讲解第二步')), pages.join(' | '));
    assert.equal(pages.findIndex(p => p.includes('5.29')), name === 'overlay' ? 4 : 2);
    assert.equal(pages.length, name === 'overlay' ? 5 : 4);
    // Beamer excludes notes *after* the final slide step from framepages.
    assert.deepEqual(ranges, [[1, 1], [2, name === 'overlay' ? 5 : 3]]);
    if (name === 'unchanged') {
      assert.equal(data.sha256, report.samples.baseline.sha256);
      assert.equal(data.pdfTextSHA, report.samples.baseline.pdfTextSHA);
    }
  }
  console.log('TeX fidelity · six synthetic variants · ' + (recheck ? 'verified against previous artifacts' : 'two passes each') +
    ' · source bytes, PDF text and .nav verified');
}
