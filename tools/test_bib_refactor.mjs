import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import ts from 'typescript';

const require = createRequire(import.meta.url);
function load(name, deps = {}) {
  const source = readFileSync('src/features/' + name + '.ts', 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
  } });
  const module = {};
  Function('exports', 'require', outputText)(module, id => deps[id] ?? require(id));
  return module;
}
const scan = load('paperMap/texScan');
const plan = load('collaboration/bibRenamePlan', {
  '../paperMap/texScan': scan, './bibEntry': load('collaboration/bibEntry'),
  './bibRenameScan': load('collaboration/bibRenameScan', { '../paperMap/texScan': scan }),
});
const { planBibRename, verifyRenamedSource, checkKey, RenameBlocked } = plan;
const tex = String.raw;
const root = 'C:/x/main.tex', bib = 'C:/x/lib.bib';
const book = key => `@article{${key},\n title={Old},\n author={A},\n year={2020}\n}`;
const library = book('old');
const files = source => ({ [root]: source, [bib]: library });
const inspect = db => planBibRename(root, bib, 'old', async filePath => {
  if (!Object.hasOwn(db, filePath)) throw new RenameBlocked('unreadable');
  return { filePath, text: db[filePath] };
});

async function apply(source, expected, key = 'new') {
  const db = typeof source === 'string' ? files(source) : source;
  if (typeof expected === 'string') expected = { [root]: expected, [bib]: book(key) };
  const result = await inspect(db);
  checkKey(result, 'old', key);
  const actual = { ...db };
  for (const file of result.targets) {
    let next = '', at = 0;
    for (const span of file.spans) {
      assert.ok(at <= span.from && span.to === span.from + 3);
      assert.equal(file.text.slice(span.from, span.to), 'old');
      assert.equal(span.line, file.text.slice(0, span.from).split('\n').length);
      assert.equal(span.column, span.from - file.text.lastIndexOf('\n', span.from - 1));
      next += file.text.slice(at, span.from) + key;
      at = span.to;
    }
    next += file.text.slice(at);
    actual[file.filePath] = next;
    verifyRenamedSource(file, next, 'old', key);
    assert.throws(() => verifyRenamedSource(file, next + '!', 'old', key), /changed/);
  }
  // All expected strings are handwritten fixtures, never produced by a
  // second call to the rename scanner. Compare every character in every file.
  assert.deepEqual(actual, expected);
  return { actual, result };
}

const macro = key => tex`\newcommand{\prior}{\cite{${key}}}
\prior{} and \cite{${key}}`;
await apply(macro('old'), macro('new'));
await apply(tex`\newcommand{\prior}{\cite{old}}\prior{}`, tex`\newcommand{\prior}{\cite{new}}\prior{}`);

const declarations = key => tex`\newcommand*{\sourceA}[2][pp.~2--4]{#2~\citep*[#1]{${key},oldest}}
\renewcommand\sourceB[1]{\footnote{#1 \citet[see][p.~33]{${key}}}}
\providecommand{\citeEarlier}{\nocite{${key}}}
\DeclareRobustCommand{\prior}{\textcite{${key}}}
\def\priorA#1{\cite[#1]{${key}}}
\gdef\priorB{\cite{${key}}}
\NewDocumentCommand{\D}{m}{\cite{${key}}}
\newenvironment{edition}{\cite{${key}}}{\cite{${key}}}
\newcommand{\only}[1]{% \cite{old}
  \parencite[
  {see }#1][pp.~32--35]{${key},jones2022}}
\newif\ifdraft \drafttrue
\ifdraft \cite{${key}}\else \cite{${key}}\fi
\ifdefined\ifdraft \cite{${key}}\fi
\iftrue\cite{${key}}\else\cite{old}\fi
\iffalse\cite{old}\else\cite{${key}}\fi
\iffalse\iftrue\cite{old}\fi\fi
\label{old}\ref{old}
\citeEarlier \cite{old:2,old-1,old.3,olders}
\end{document}
\cite{old}`;
await apply(declarations('old'), declarations('research:李2027'), 'research:李2027');
const literals = key => tex`% \cite{old} \input{missing}
\string\cite{old} \string \cite{old}
\detokenize{\cite{old} \ref{old}}
\verb|\cite{old}| \verb*+\cite{old}+
\lstinline[language=TeX]!\cite{old}!
\mintinline{tex}{\cite{old}}
\begin{verbatim}
\input{missing}\cite{old}
\end{verbatim}
\begin{lstlisting}[caption={Example from \cite{${key}}}]
\cite{old}
\end{lstlisting}
\begin{minted}[linenos]{latex}
% \cite{old}
\cite{old} \input{missing}
\end{minted}
\begin{comment}\cite{old}\end{comment}
\url{https://example.invalid/old}
\\cite{old}
\% \cite{${key}} % \cite{old}
\cite[{\cite{${key}}}][see {p.~\ref{old}}]{${key}}
\cite{A,%
  ${key},older}
\defbibentryset{sample}{${key},other}\cite{sample}
\addtocategory{old}{${key},secondary}
\textcites(pre)(post)[see][3]{${key}}[p.~3]{${key},third}
\parencites[see][xx]{${key}}{second}
\citealp{${key}}\citealt{${key}}\citeyearpar{${key}}
\footcite{${key}}\autocite{${key}}\footfullcite{${key}}
\citefield{${key}}{old}\defcitealias{${key}}{old}\citetalias{${key}}
\pvolcite{old}[pp.~2--4]{${key}}
\volcites{old}[p.3]{${key}}{12}{${key}}
\nocite{*,${key}}
\cite <2->[p.~8]{${key}}`;
await apply(literals('old'), literals('new'));
const predicates = key => tex`\ifentryseen{${key}}{\cite{${key}}}{old}
\ifentryinbib{${key}}{yes}{no}
\ifentrycategory{${key}}{old}{true}{false}
\ifentrykeyword{${key}}{old}{true}{false}
\ifentrytype{old}{type}{not type}`;
await apply(predicates('old'), predicates('new'));
await assert.rejects(inspect(files(tex`\ifentryseen{\chosen}{yes}{no}`)), /complex/);
const sectionBibs = key => ({
  [root]: tex`\addbibresource{lib.bib}\input{chapter}`,
  [bib]: book(key),
  'C:/x/chapter.tex': tex`\begin{refsection}[extra.bib, 文 献.bib]\cite{${key}}\end{refsection}
\newrefsection[thesis.bib] \refsection[rare.bib] \endrefsection
\addbibresource{history,2026.bib}`,
  'C:/x/extra.bib': `@inbook{part,crossref={${key}}}`,
  'C:/x/文 献.bib': `@book{part2,xref={${key}}}`,
  'C:/x/thesis.bib': `@book{t,related={${key}}}`,
  'C:/x/rare.bib': `@book{r,xdata={${key}}}`,
  'C:/x/history,2026.bib': `@book{h,related={${key}}}`,
});
await apply(sectionBibs('old'), sectionBibs('new'));
await assert.rejects(inspect(files(tex`\addbibresource{lib.bib}\newrefsection[missing.bib]`)), /unreadable/);
await assert.rejects(inspect(files(tex`\newrefsection[\chosen.bib]`)), /complex/);
await assert.rejects(inspect(files(tex`\begin{refsection}[archive]\end{refsection}`)), /complex/);
await assert.rejects(inspect(files(tex`\addbibresource[label=lib.bib]{lib.bib}\newrefsection[lib.bib]`)), /complex/);
await assert.rejects(inspect(files(tex`\newrefsection[lib.bib]\addbibresource[label=lib.bib]{lib.bib}`)), /complex/);
console.log('PASS BibLaTeX entry predicates, secondary refsection resources and ambiguous aliases');
console.log('PASS literal definitions, nested notes, prefix exclusions, typed cite forms, inactive branches and verbatim controls');

const chapter = key => tex`% !TeX root = ../main.tex
\cite{${key}}
\subinputfrom{内 页/}{分析.v1.tex}`;
const multiLibrary = key => tex`@string{old = "Old"}
@comment{ @article{old,title={Text}} }
@collection{other,
 title={Unaffected {old}}, crossref={${key}}, xref="${key}",
 related={third, ${key}}, xdata={${key},older}, entryset="older,${key}", ids={legacy}
}`;
const project = key => ({
  [root]: tex`\includeonly{one}
\newcommand{\loader}{\input{chapters/a}}\loader
\inputfrom{文 献/}{main.v1.tex}
\include{two}
\input "part 1.tex"
\subfile{annex/part}
\bibliography{lib,refs/extra}`,
  [bib]: book(key),
  'C:/x/refs/extra.bib': multiLibrary(key),
  'C:/x/chapters/a.tex': tex`\cite{${key}} \input{chapters/a}`,
  'C:/x/文 献/main.v1.tex': chapter(key),
  'C:/x/文 献/内 页/分析.v1.tex': tex`\newcommand{\prior}{\cite{${key}}}`,
  'C:/x/two.tex': tex`\cite{${key}}`,
  'C:/x/part 1.tex': tex`\cite{${key}}`,
  'C:/x/annex/part.tex': tex`\input{nested}`,
  'C:/x/annex/nested.tex': tex`\citeauthor*{${key}}`,
  'C:/x/unrelated.tex': tex`\cite{old}`,
});
const multiple = await apply(project('old'), project('new'));
assert.throws(() => checkKey(multiple.result, 'old', 'legacy'), /duplicate/);
assert.throws(() => checkKey(multiple.result, 'old', 'THIRD'), /duplicate/);
console.log('PASS two bibliography files, literal dependency graph, includeonly, cycle, aliases and independent nested paths');

const unsafe = [
  tex`\newcommand{\wrap}[1]{\cite{#1}}\wrap{old}`,
  tex`\def\getter#1{\cite{#1}}`,
  tex`\let\mine=\cite\mine{old}`,
  tex`\DeclareCiteCommand{\bookref}{}{}{}{}\bookref{old}`,
  tex`\customcite[old]{chapter}{old}`, tex`\customcite{chapter}{old}`,
  tex`\csname cite\endcsname{old}`, tex`\cite{ol\relax d}`,
  tex`\endinput \cite{old}`, tex`\newcommand{\bad}{\endinput}`,
  tex`\ifdefined\skipchapter\endinput
\fi
\cite{old}`, tex`\ifdefined\skipchapter\end{document}\fi
\cite{old}`,
  tex`\def\loader#1{\input{#1}}`, tex`\cite{ol%comment
d}`, tex`\cite{\detokenize{old}}`,
  tex`\verb|\cite{old}`, tex`\begin{minted}{tex}\cite{old}`,
  tex`\begin{lstlisting}[escapeinside={(*}{*)}]\cite{old}\end{lstlisting}`,
  tex`\ifdraft \cite{\dynamic} \else \cite{old}\fi`,
  tex`\addbibresource{\file.bib}`, tex`\subinputfrom{../}{other}`,
  tex`\cite{primary,*old,*other}`, tex`\cite{[prefix]old,*[a][b]another}`,
  tex`\unless\iffalse\cite{old}\fi`,
  tex`\ci^^74e{old}`,
  tex`\newcommand{\code}[1]{\detokenize{#1}}\code{\cite{old}}`,
  tex`\DefineVerbatimEnvironment{example}{Verbatim}{}
\begin{example}\cite{old}\end{example}`,
  tex`\begin{lstlisting}[caption={\string\cite{old}}]
\end{lstlisting}`,
];
for (const source of unsafe) {
  const db = files('% review\n' + source);
  await assert.rejects(inspect(db), e => {
    assert.equal(e.reason, 'complex', source);
    assert.equal(e.filePath, root, source);
    assert.ok(e.line >= 2 && e.column >= 1, source);
    return true;
  }, source);
}
for (const [extra, reason] of [
  ['@article{d,ids={old}}', 'ambiguous'], ['@article{d,crossref=base}', 'complex'],
  ['@article{d,xref="ol" # "d"}', 'complex'], ['@article{d,title={\\citet{old}}}', 'complex'],
  ['@article{old,title={Dup}}', 'ambiguous'], ['@article{d,related={old,\\extra}}', 'complex'],
  ['@custom_type{d,crossref={old}}', 'complex'],
]) await assert.rejects(inspect({ ...files(macro('old')), [bib]: library + '\n' + extra }), new RegExp(reason));
await assert.rejects(inspect(files('% ! TeX root = book.tex\n\\cite{old}')), /root/);
await assert.rejects(inspect(files('\\documentclass[../main.tex]{subfiles}\n\\cite{old}')), /root/);
await assert.rejects(inspect(files(tex`\newcommand{\loader}{\input{missing}}\loader`)), /unreadable/);
await assert.rejects(inspect({ ...project('old'), 'C:/x/refs/extra.bib':book('old') }), /ambiguous/);
console.log('PASS blocked unsafe inputs with locations, unresolved includes, duplicate keys, aliases and ambiguous BibTeX metadata');

const corpus = key => {
  const db = files('');
  db[root] = '\\addbibresource{lib.bib}\n';
  db[bib] = book(key);
  for (let i = 0; i < 4000; i++) db[bib] += `\n@book{n${i},title={Study {${i}}},crossref={${key}}}`;
  for (let i = 0; i < 100; i++) {
    db[root] += `\\include{chapters/c${i}}\n`;
    db[`C:/x/chapters/c${i}.tex`] = tex`\newcommand{\source}{\cite{${key},n${i}}}
\source \citet*{${key}} % \cite{old}`;
  }
  return db;
};
const started = performance.now();
const large = await inspect(corpus('old'));
assert.equal(large.count, 4201);
assert.equal(large.targets.length, 101);
const expected = corpus('new');
for (const file of large.targets) verifyRenamedSource(file, expected[file.filePath], 'old', 'new');
console.log('PASS 100 chapters, 4001 entries, 4201 edits verified in memory', Math.round(performance.now() - started), 'ms');

const samples = process.argv.indexOf('--texlive-samples');
if (samples >= 0) {
  // Read just the cited example lines. Never compile or follow includes in
  // an external template. The accompanying test bibliography is synthetic.
  const dir = process.argv[samples + 1];
  for (const [relative, lineNo, key, merged] of [
    ['revtex/sample/aps/apssamp.tex', 227, 'epr', true],
    ['revtex/sample/aps/apssamp.tex', 228, 'epr', false],
    ['achemso/achemso-demo.tex', 183, 'Arduengo1992', true],
  ]) {
    const line = readFileSync(join(dir, relative), 'utf8').split(/\r?\n/)[lineNo - 1];
    assert.ok(line.includes('\\cite{') && line.includes(key), 'expect TeX Live 2023 example line');
    const job = planBibRename(root, bib, key, async filePath => ({ filePath, text: filePath === root ? line : book(key) }));
    if (merged) await assert.rejects(job, error => error.reason === 'complex' && error.filePath === root);
    else {
      const result = await job;
      assert.equal(result.count, 2);
      assert.equal(result.targets[0].spans[0].from, line.indexOf(key));
      verifyRenamedSource(result.targets[0], line.replace(key, 'replacement'), key, 'replacement');
    }
    console.log('PASS TeX Live 2023 source excerpt', relative, lineNo, merged ? 'merged key refused' : 'literal key verified');
  }
}

if (process.argv.includes('--compile')) {
  // Explicit opt-in only. Use a disposable test copy, a unique private area,
  // project-owned synthetic content, no shell escape and no user TeX trees.
  const scratch = mkdtempSync(join(process.cwd(), 'bib-refactor-'));
  console.log('TeX test output', scratch);
  const env = { ...process.env, LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C' };
  for (const name of ['TEXMFHOME','TEXMFCONFIG','TEXMFVAR','TEXMFCACHE','TEMP','TMP']) {
    mkdirSync(env[name] = join(scratch, name));
  }
  const run = (dir, program, ...args) => {
    const proc = spawnSync(program, args, { cwd: dir, env, timeout: 180000, windowsHide: true, encoding: 'utf8' });
    if (proc.status !== 0) throw Error(program + ': ' + (proc.error ?? '') +
      '\n' + proc.stdout?.slice(-2000) + '\n' + proc.stderr?.slice(-1000));
  };
  for (const engine of ['bibtex', 'biber']) {
    let rendered;
    const fixture = key => ({
      [root]: '\\documentclass{article}\n' + (engine === 'bibtex'
        ? '\\usepackage{natbib}' : '\\usepackage[backend=biber]{biblatex}\\addbibresource{lib.bib}') +
        `\n\\newcommand{\\prior}{\\cite{${key}}}\n\\begin{document}\n\\prior{} \\input{part}\n` +
        (engine === 'bibtex' ? '\\bibliographystyle{plainnat}\\bibliography{lib}' : '\\printbibliography') + '\n\\end{document}\n',
      [bib]: `@article{${key},title={A controlled test},author={Example, A.},journal={Journal},year={2020}}\n`,
      'C:/x/part.tex': (engine === 'bibtex' ? '\\citep' : '\\parencite') + `[see][pp.~32--35]{${key}}\n`,
    });
    const before = fixture('old');
    const { actual: after } = await apply(before, fixture('new'));
    for (const [key, db] of [['old', before], ['new', after]]) {
      const dir = join(scratch, engine + '-' + key);
      mkdirSync(dir);
      for (const [file, text] of Object.entries(db)) writeFileSync(join(dir, file.slice(5)), text);
      const latex = () => run(dir, 'pdflatex', '-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', 'main.tex');
      latex();
      run(dir, engine, 'main');
      latex();
      latex();
      const read = ext => readFileSync(join(dir, 'main.' + ext), 'utf8');
      assert.doesNotMatch(read('log'), /undefined (?:references|citations)|Citation .* undefined/i);
      const aux = read('aux');
      const marker = (engine === 'bibtex' ? '\\citation{' : '\\abx@aux@cite{0}{') + key + '}';
      assert.equal(aux.split(marker).length - 1, 2, 'one macro and one chapter citation');
      assert.ok(!aux.includes('{' + (key === 'new' ? 'old' : 'new') + '}'));
      assert.ok(read('bbl').includes('{' + key + '}'));
      assert.ok(read('pdf').startsWith('%PDF'));
      run(dir, 'pdftotext', '-enc', 'UTF-8', 'main.pdf', 'main.txt');
      assert.match(read('txt'), /A controlled test/);
      if (key === 'old') rendered = read('txt');
      else assert.equal(read('txt'), rendered, 'visible PDF text changed after key rename');
      console.log('PASS real TeX', engine, key, 'two citations, bbl, PDF text and clean citation log');
    }
  }
}
