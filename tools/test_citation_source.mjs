import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const modules = new Map();
const load = mod => {
  if (modules.has(mod)) return modules.get(mod);
  const file = new URL('../src/' + mod + '.ts', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  Function('exports', 'require', outputText)(exports, path => load({
    '../../ui/i18n': 'ui/i18n', '../paperMap/texScan': 'features/paperMap/texScan',
    './locales/zh-CN': 'ui/locales/zh-CN', './locales/en': 'ui/locales/en',
  }[path]));
  modules.set(mod, exports);
  return exports;
};
const { citationForms, buildCitation, citationAt, rewriteCitation } = load('features/citation/citationSource');
const raw = String.raw;
const parse = s => citationAt(s, s.indexOf('cite') + 1);
const sample = raw`\parencite[pp.~32--35]{smith2020,jones2022}`;
const original = parse(sample);
assert.deepEqual(original.keys, ['smith2020', 'jones2022']);
assert.equal(original.pages, 'pp. 32–35');
assert.equal(rewriteCitation(original, original.keys, original.command, original.pages), sample);
assert.equal(rewriteCitation(original, ['jones2022','b'], 'textcite', 'pp. 34–37'), raw`\textcite[pp.~34--37]{jones2022,b}`);
assert.equal(rewriteCitation(original, ['jones2022'], 'parencite', ''), raw`\parencite{jones2022}`);
const pre = raw`\citep*  [see {\S 3}] [pp.~31--53]
  { X,  b:c ,
    Y }`;
const c = parse(pre);
assert.equal(rewriteCitation(c, c.keys, c.command, c.pages), pre);
assert.equal(rewriteCitation(c, c.keys, c.command, ''), pre.replace('pp.~31--53', ''));
assert.equal(rewriteCitation(c, ['X', 'Y'], c.command, c.pages), pre.replace(',  b:c', ''));
const post = raw`\cite [\S 17]  {a,b}`;
const frozen = parse(post);
assert.equal(frozen.noteReadOnly, true);
assert.equal(rewriteCitation(frozen, ['b'], 'cite', frozen.pages), post.replace('a,b', 'b'));
assert.equal(rewriteCitation(frozen, ['b'], 'cite', '4'), null);
assert.equal(citationAt('文献 ' + sample + '。', sample.length + 3), null);
assert.equal(citationAt('文献 ' + sample + '。', 4).from, 3);
for (const s of [
  raw`% \cite{a}`, raw`\\cite{a}`, raw`\verb|\cite{a}|`,
  raw`\begin{minted}{tex}\cite{a}\end{minted}`,
  raw`\newcommand{\q}{\cite{a}}`, raw`\iffalse\cite{a}\fi`, raw`\cite{key,\b}`,
  raw`\textcites{a}{b}`, raw`\nocite{*}`, raw`\cite{a,,c}`, raw`\parencite[\x{a}{b}]{{a}}`,
  raw`\cite[bad{]{q}`, raw`\cite[1][2][3]{a}`, raw`\cite{a,a}`, raw`\cite{foo`,
  raw`\cite{foo% comment
  ,bar}`,
]) assert.equal(parse(s), null, s);
for (const s of [
  raw`\string\cite{a}`, raw`\noexpand  \cite{a}`, raw`\detokenize{A \cite{a}}`,
  raw`\path{\cite{a}}`, raw`\href{\cite{a}}{Title}`, raw`\url{\cite{a}}`, raw`\cite{*}`,
]) assert.equal(parse(s), null, s);
assert.equal(parse(raw`\href{url}{See \cite{a}}`).source, raw`\cite{a}`);
for (const keys of [[], [''], ['a','a'], ['a}'], ['a%'], ['a,b'], [raw`\b`], ['a b']]) {
  assert.equal(buildCitation(keys, 'cite'), null);
  assert.equal(rewriteCitation(c, keys, 'cite', '3'), null);
}
for (const note of ['1]', '[2', '%', '\n', 'a}', raw`\input{b}`, 'a'.repeat(513)]) {
  assert.equal(buildCitation(['a'], 'cite', note), null);
  assert.equal(rewriteCitation(c, ['a'], 'cite', note), null);
}
assert.equal(buildCitation(['a'], 'toString'), null);
assert.equal(buildCitation(['a', 'b'], 'textcite', 'pp. 32–35'), raw`\textcite[pp.~32--35]{a,b}`);
assert.equal(buildCitation(['甲', '李_2022-3'], 'citep'), raw`\citep{甲,李_2022-3}`);
assert.equal(citationForms(raw`% \usepackage{biblatex}`, 'en')[0].value, 'cite');
assert.equal(citationForms(raw`\RequirePackage[round]{natbib,amsmath}`, 'en')[0].value, 'citep');
assert.equal(citationForms(raw`\usepackage[style=apa]{biblatex}`, 'en')[0].label, 'Parenthetical');
assert.equal(citationForms(raw`\begin{document}\usepackage{natbib}`, 'zh')[0].value, 'cite');
assert.equal(citationForms('', 'zh', 'textcite').find(c => c.value === 'parencite').label, '括号引用');
assert.equal(citationForms('', 'zh', 'citep*')[0].value, 'citep*');
for (let i = 1; i < 500; i++) {
  const n = (i % 7) + 1;
  const body = Array.from({ length: n }, (_, j) => ' '.repeat(i % (j + 2)) + 'k' + j + '\t'.repeat(j % 3)).join(',');
  const source = raw`\citep` + (i % 2 ? '*' : '') + ' '.repeat(i % 3) + '[cf.][pp.~12--15]{' + body + '}';
  const parsed = parse(source);
  assert.equal(rewriteCitation(parsed, parsed.keys, parsed.command, parsed.pages), source);
}
const big = 'text before\r\n'.repeat(100_000) + sample;
const t0 = performance.now();
assert.equal(citationAt(big, big.length - 5).source, sample);
console.log('Citation round trips 499, source preservation, package detection, malformed & hidden input rejection passed');
console.log('100k-line click (in memory)', (performance.now() - t0).toFixed(2), 'ms');
