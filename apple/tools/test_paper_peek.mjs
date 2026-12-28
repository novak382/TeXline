import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const cache = new Map();
function load(name, base = new URL('../../src/features/paperMap/', import.meta.url)) {
  const file = new URL(name + '.ts', base);
  if (!cache.has(file.href)) {
    const code = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
    const exports = {};
    cache.set(file.href, exports);
    Function('exports', 'require', code)(exports, path => load(path, file));
  }
  return cache.get(file.href);
}
const { buildPaperGraph } = load('graph');
const { objectHit, resolveObjectHit } = load('contextHit');
const { peekLinks, peekPath } = load('contextLinks');
const file = '/workspace/main.tex';
const text = String.raw`\documentclass{article}
\begin{document}
\section{Overview}
See \eqref{eq:right} and \parencite[31]{Smith}.
\begin{align}
x &= 1 \label{eq:left} \\
y &= 2 \label{eq:right}
\end{align}
\bibliography{sources}
\end{document}`;
const graph = buildPaperGraph({ rootPath: file, files: [{filePath: file, text}], lang: 'zh',
  bibFiles: [{filePath: '/workspace/sources.bib', text: '@article{Smith,title={计量研究},year={2020}}'}] });
const source = text.split('\n');
const hit = objectHit(source[3], source[3].indexOf('right'));
const target = resolveObjectHit(graph, file, 4, hit, true);
assert.equal(target.startLine, 7);
assert.equal(resolveObjectHit(graph, file, 4, hit), undefined, 'preserve non-Apple math hover');
assert.equal(resolveObjectHit(graph, file, 7, objectHit(source[6], source[6].indexOf('right')), true), target);
assert.equal(resolveObjectHit({...graph, nodes:[...graph.nodes,{...target,id:'other'}]}, file, 4, hit, true), null);
const bib = resolveObjectHit(graph, file, 4, objectHit(source[3], source[3].indexOf('Smith')), true);
assert.equal(bib.key, 'Smith');
graph.edges.push({from:target.id,to:bib.id,origin:'inferred',kind:'related',line:7,filePath:file});
const links = peekLinks(graph, target.id, 'en');
assert.equal(links.length, 1, 'exclude structural, inferred and shared citations');
assert.deepEqual(links[0], {incoming:true, filePath:file, line:4, text:'Overview'});
const section = graph.nodes.find(n => n.title === 'Overview');
assert.deepEqual(peekLinks(graph, section.id, 'zh').map(e => e.line).sort(), [1,7]);
for (let i = 0; i < 2000; i++) {
  graph.nodes.push({...section, id:String(i)});
  graph.edges.push({ from:String(i), to:target.id, kind:'ref', origin:'explicit', filePath:file, line:i+5 });
}
assert.equal(peekLinks(graph,target.id,'en').length, 3);
const card = {left:100,right:400,top:170,bottom:310};
const jump = {left:340,right:380,top:180,bottom:204};
for (const top of [146,313]) for (const right of [150,398,413]) {
  const d = peekPath(card,jump,{left:118,right,top,bottom:top+20});
  assert.ok(d.startsWith('M269 27') && d.endsWith(`${right-100} ${top+19-170} h-22`));
  assert.equal(d.split('M').length, 2);
}
assert.equal(peekPath(card,jump,card), '');
console.log('PASS Apple peek labels, rows, citations, explicit evidence, bounded links and continuous Line');
