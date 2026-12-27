import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';
import * as language from '@codemirror/language';
import * as state from '@codemirror/state';
import * as view from '@codemirror/view';
import * as common from '@lezer/common';
import * as highlight from '@lezer/highlight';

const deps = { '@codemirror/language': language, '@codemirror/state': state, '@codemirror/view': view,
  '@lezer/common': common, '@lezer/highlight': highlight };
const code = ts.transpileModule(fs.readFileSync('src/editor/latexLanguage.ts', 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText;
const mod = {};
Function('exports', 'require', code)(mod, key => deps[key]);
const { latexStreamLanguage, texlineHighlightStyle, highlightVisibleTex, editorHighlight } = mod;
assert.equal(editorHighlight(1), editorHighlight(1048575));
assert.notEqual(editorHighlight(1), editorHighlight(1048576));
let count = 0, spans = 0, seed = 14159265;
const next = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % n);
const times = [[], []];
const quantiles = samples => {
  samples.sort((a, b) => a - b);
  return [.5, .95, .99, 1].map(q => +samples[Math.ceil(samples.length * q) - 1].toFixed(3));
};

function check(tree, a, b, timed = false) {
  const original = [], clipped = [];
  const start = performance.now();
  highlight.highlightTree(tree, texlineHighlightStyle, (i, j, s) => original.push([i, j, s]), a, b);
  const mid = performance.now();
  highlightVisibleTex(tree, a, b, (i, j, s) => clipped.push([i, j, s]));
  if (timed) {
    times[0].push(mid - start);
    times[1].push(performance.now() - mid);
  }
  assert.deepEqual(clipped, original, 'Visible markup mismatch at ' + [a, b]);
  spans += original.length;
  ++count;
  return clipped;
}

// Explicit expected classes are independent from both traversal paths.
const small = latexStreamLanguage.parser.parse('$x$ % a');
assert.deepEqual(check(small, 0, 7), [
  [0, 1, 'tl-tok-code tl-tok-delim'], [1, 2, 'tl-tok-code tl-tok-mathvar'],
  [2, 3, 'tl-tok-code tl-tok-delim'], [4, 7, 'tl-tok-comment'],
]);
const cases = ['\\section{长标题}', '\\begin{align}', 'a &= \\widehat{\\lambda} + 2 \\label{谱} \\\\',
  'b &= \\text{估计} \\tag{2}', '\\end{align}', '\\newcommand{\\ZZ}[1]{\\mathbf{#1}}',
  '\\% price \\$ \\ref{谱} 调整 \\citep[23]{甲,乙}', '% citation \\cite{inactive}', '🌱 数学 $a+b$',
  '\\begin{array}{rl}', 'X & Y \\\\', '\\end{array}', '', '$$x=\\sum_{i=1}^k i', ' + y$$'];
const mixed = Array.from({ length: 2400 }, (_, i) => cases[i % cases.length]).join('\n');
for (const text of [mixed, '% ' + '界'.repeat(24000) + '\n' + mixed, mixed + '\\' + 'A'.repeat(36000)]) {
  const tree = latexStreamLanguage.parser.parse(text);
  const before = tree.toString();
  for (let i = 0; i < 140; i++) {
    const a = next(text.length), b = Math.min(text.length, a + next(1800));
    check(tree, a, b);
  }
  for (const pos of [0, 512, 8192, text.length - 1, text.length]) {
    check(tree, Math.max(0, pos - 1), Math.min(pos + 1, text.length));
  }
  assert.equal(tree.toString(), before, 'Parser tree was modified');
}

// Lezer can reuse fragments after a local edit. Compare on the resulting
// mixed tree, including changes that alter the math state beyond the edit.
let text = mixed, tree = latexStreamLanguage.parser.parse(text);
for (let i = 0; i < 45; ++i) {
  const from = next(text.length), to = Math.min(text.length, from + next(15)), insert = cases[next(cases.length)];
  const fragments = common.TreeFragment.applyChanges(common.TreeFragment.addTree(tree),
    [{ fromA: from, toA: to, fromB: from, toB: from + insert.length }]);
  text = text.slice(0, from) + insert + text.slice(to);
  tree = latexStreamLanguage.parser.parse(text, fragments);
  check(tree, Math.max(0, from - 1024), Math.min(text.length, from + 1024));
}
const big = Array.from({ length: 100000 }, (_, i) => i % 400 === 0 ? '\\section{章 ' + i + '}' :
  '第 ' + i + ' 行中文稿件，考虑实对称矩阵 $A=Q\\Lambda Q^\\top$ 的谱分解').join('\n');
const large = latexStreamLanguage.parser.parse(big);
for (let i = 0; i < 100; i++) {
  const a = next(big.length - 2048);
  check(large, a, a + 2048, true);
}
console.log(JSON.stringify({ count, spans, seed: 14159265, largeViewportSamples: times[0].length,
  originalP50P95P99MaxMs: quantiles(times[0]), clippedP50P95P99MaxMs: quantiles(times[1]) }));
