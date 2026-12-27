import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import ts from 'typescript';

// Run the production geometry without a DOM, editor, or active manuscript.
const source = readFileSync(new URL('../src/features/paperMap/layout.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const exports = {};
Function('exports', outputText)(exports);
const { layoutScene } = exports;

function makeGraph(size, sections = true) {
  const root = { kind: 'document', id: 'root' };
  const book = { kind: 'reference', id: 'book', bib: { year: 1597 }, parentId: root.id };
  const nodes = [root, book], edges = [];
  for (let i = 0; i < size; i++) {
    const id = String(i);
    nodes.push({ id, kind: sections ? 'section' : 'object', parentId: root.id },
      { id: 'f' + id, kind: 'figure', parentId: id, images: [id + '.png'] },
      { id: 't' + id, kind: 'table', parentId: id },
      { id: 'e' + id, kind: 'equation', parentId: id, mathTex: 'x' });
    edges.push({ from: id, to: 'book', kind: 'cite', origin: 'explicit' },
      { from: id, to: 'f' + id, kind: 'ref', origin: 'explicit' },
      { from: 'e' + id, to: 'f' + id, kind: 'ref', origin: 'explicit' });
  }
  for (const node of nodes.slice(1)) {
    edges.push({ from: node.parentId, to: node.id, kind: 'contains', origin: 'structural' });
  }
  return { nodes, edges };
}

let cases = 0;
function check(graph, current, level, width, height, page) {
  const tag = [current.id, level, width, height, page].join(' ');
  const p = layoutScene(graph, current, level, width, height, page);
  assert.ok(p.page >= 0 && p.page < p.pages, tag);
  assert.equal(p.focus.node, current);
  assert.equal(p.items.filter(item => item.role === 'focus').length, 1);
  assert.equal(p.items.length, new Set(p.items.map(item => item.node.id)).size, tag);
  assert.ok(p.items.length <= 21 && p.items.filter(item => item.media).length <= 4, tag);
  for (const [i, a] of p.items.entries()) {
    assert.ok(a.x >= 0 && a.y >= 0 && a.w > 0 && a.h > 0 &&
      a.x + a.w <= width && a.y + a.h <= height - 26, tag + ' out of bounds ' + JSON.stringify(a));
    for (const b of p.items.slice(i + 1)) {
      if (a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y) continue;
      assert.fail(tag + ' overlap ' + JSON.stringify([a, b]));
    }
  }
  const selected = p.wires.filter(w => w.primary);
  if (p.wires.length) {
    assert.equal(selected.length, 1);
    assert.ok(selected[0].path.startsWith('M' + p.origin.x + ' ' + p.origin.y + ' h13'));
  }
  if (level !== 'overview' && p.items.length > 1) for (const wire of p.wires) {
    assert.ok(graph.edges.includes(wire.edge), 'every relationship has evidence');
  }
  cases++;
  return p;
}

for (const graph of [makeGraph(1), makeGraph(13), makeGraph(4, false)]) {
  for (const w of [258, 290, 416, 420, 570, 659, 660, 842, 1067, 1480, 1920]) {
    for (const h of [170, 220, 236, 258, 330, 460, 590, 900]) {
      for (const level of ['overview', 'relations', 'source']) {
        for (const id of ['root', 'book', '0', 'f0', 't0', 'e0', 'f8']) {
          const node = graph.nodes.find(n => n.id === id);
          if (!node) continue;
          for (const page of [0, 1, -1]) check(graph, node, level, w, h, page);
        }
      }
    }
  }
}

const chain = makeGraph(4);
const proof = { kind: 'theorem', id: 'theorem', mathTex: 'x', parentId: '2' };
chain.nodes.push(proof);
for (const [from, to] of [[proof.id, '0'], [proof.id, '1'], ['f2', proof.id], ['t2', proof.id]]) {
  chain.edges.push({ from, to, kind: 'ref', origin: 'explicit' });
}
for (const height of [170, 284, 415, 652, 887]) {
  const wide = check(chain, proof, 'relations', 1210, height, 0);
  if (height > 400) {
    assert.equal(wide.items.length, 7);
    assert.equal(wide.dots.filter(d => d.x < wide.focus.x).length, 4);
  }
}
const otherBook = { kind: 'reference', id: 'book2', title: '文献' };
chain.nodes.push(otherBook);
for (const id of ['0', '3']) chain.edges.push({ from: id, to: otherBook.id, kind: 'cite', origin: 'explicit' });
const circle = check(chain, chain.nodes[1], 'relations', 1340, 750, 0);
assert.equal(circle.wires.filter(w => w.edge.to === otherBook.id).length, 2);
assert.equal(circle.items.filter(item => item.node === otherBook).length, 1);
const lone = { kind: 'document', id: 'root' };
check({ nodes: [lone], edges: [] }, lone, 'relations', 850, 430, 0);

const stress = makeGraph(256);
const book = stress.nodes[1];
const all = new Set();
const tick = performance.now();
let pages = 0;
do {
  const p = check(stress, book, 'relations', 1400, 700, pages++);
  for (const item of p.items.filter(item => item.role === 'neighbor')) all.add(item.node.id);
  if (pages === p.pages) break;
} while (pages < 300);
assert.equal(all.size, 256);
assert.ok(!all.has('root'));
console.log({ cases, nodes: stress.nodes.length, pages, ms: Math.round(performance.now() - tick) });
