import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const code = readFileSync(new URL('../src/features/paperMap/layout.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(code, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
});
const exports = {};
Function('exports', outputText)(exports);
const { layoutScene, mapTitle, mapFontSize } = exports;
let seed = 739391;
const next = max => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) % max;
function sample(count, panels, long) {
  const nodes = [], edges = [];
  const add = (id, kind, title, parent, props = {}) => {
    const n = { id, kind, title, startLine: 137, parentId: parent?.id, ...props };
    nodes.push(n);
    if (parent) edges.push({ from: parent.id, to: n.id, kind: 'contains', origin: 'structural' });
    return n;
  };
  const link = (a, b) => edges.push({ from: a.id, to: b.id, kind: b.kind === 'reference' ? 'cite' : 'ref', origin: 'explicit' });
  const root = add('d', 'document', '江南园林与历史生态学');
  const ref = (title, id) => add('b' + id, 'reference', title, root, { env: 'book', bib: { author: '计成' } });
  const book = ref(long ? '江南园林建造与水系变迁的历史地理研究' : '园冶', 0);
  const a = ref(long ? '江南名园与城市水系演进' : '长物志', 1);
  const b = ref('闲情偶寄', 2);
  const names = ['造园观', '借景', '叠山理水', '历史与研究区域'];
  for (let i = 0; i < count; ++i) {
    const s = add('s' + i, 'section', long ? '湿地中的物种多样性观测与文献讨论' : names[i % names.length], root);
    const f = add('f' + i, 'figure', long ? 'Canopy cover at a range of survey locations in an urban forest' : 'Canopy cover', s,
      { images: Array.from({ length: panels }, () => 'plot.png') });
    const t = add('t' + i, 'table', 'Analysis', s);
    const u = add('u' + i, 'theorem', 'Uniform convergence', s, { mathTex: 'x' });
    link(s, book);
    if (i !== 1) link(s, a);
    if (i !== 0) link(s, b);
    link(u, s);
    link(u, t);
    link(t, f);
    link(f, u);
  }
  return { nodes, edges };
}

let tested = 0;
function check(graph, id, level, w, h, page = 0) {
  const selected = graph.nodes.find(n => n.id === id);
  const plan = layoutScene(graph, selected, level, w, h, page);
  const desc = [id, level, w, h, page, graph.nodes.length].join(' ');
  assert.equal(plan.focus.node, selected);
  assert.equal(plan.items.length, new Set(plan.items.map(i => i.node.id)).size, desc);
  const main = plan.wires.filter(wire => wire.primary);
  assert.equal(main.length, 1);
  assert.ok(main[0].path.startsWith('M' + plan.origin.x + ' ' + plan.origin.y + ' h13'));
  assert.ok(plan.items.length <= 21 && plan.items.filter(i => i.media).length <= 4);
  for (const [i, r] of plan.items.entries()) {
    assert.ok(r.x >= 0 && r.y >= 0 && r.w > 0 && r.h > 0 &&
      r.x + r.w <= w && r.y + r.h <= h - 26, desc + ' outside ' + JSON.stringify(r));
    for (const b of plan.items.slice(i + 1)) {
      if (r.x + r.w <= b.x || b.x + b.w <= r.x || r.y + r.h <= b.y || b.y + b.h <= r.y) continue;
      assert.fail(desc + ' overlap ' + JSON.stringify([r, b]));
    }
  }
  for (const wire of plan.wires) {
    assert.ok(!/NaN|Infinity|undefined/.test(wire.path), desc);
    if (level !== 'overview' && plan.items.length > 1) assert.ok(graph.edges.includes(wire.edge));
  }
  tested++;
  return plan;
}

const garden = sample(3, 2, false);
for (const width of [660, 880, 1200, 1530, 2560]) {
  const p = check(garden, 'b0', 'relations', width, 720);
  const peers = p.items.filter(i => i.role === 'context');
  assert.equal(peers.length, 2);
  for (const n of peers) {
    const label = mapTitle(n.node, false);
    assert.ok(label === '《长物志》' || label === '《闲情偶寄》');
    assert.ok(n.w >= label.length * mapFontSize(width) * .89);
    assert.equal(p.wires.filter(wire => wire.edge?.to === n.node.id).length, 2);
  }
  assert.deepEqual(p, layoutScene(garden, p.focus.node, 'relations', width, 720, 0));
}

for (const w of [320, 360, 398, 440, 490, 510, 600]) {
  const p = check(garden, 'f1', 'overview', w, 810);
  assert.ok(p.wires.some(wire => wire.spine && wire.path.includes(' V')));
  assert.ok(p.dots.every(dot => dot.x > p.focus.x + p.focus.w));
  assert.ok(p.focus.media > 40);
}

// Check the full Bézier path, not just the anchor. A branch arriving at
// its chapter must clear both lines of a wrapped section heading.
function avoidHeading(p) {
  const headings = p.items.filter(i => i.role === 'heading');
  for (const wire of p.wires) {
    if (wire.spine) continue;
    const segments = wire.path.split(' C');
    const [sx, sy] = segments.shift().slice(1).split(' ').map(Number);
    let x = sx + (wire.primary ? 13 : 0), y = sy;
    for (const segment of segments) {
      const [x1,y1,x2,y2,x3,y3] = segment.split(' ').map(Number);
      for (let i = 0; i <= 32; i++) {
        const t = i / 32, s = 1 - t;
        const cubic = (a,b,c,d) => s**3 * a + 3*s*s*t*b + 3*s*t*t*c + t**3*d;
        const u = cubic(x,x1,x2,x3), v = cubic(y,y1,y2,y3);
        for (const head of headings) {
          if (head.x < u && u < head.x + head.w && head.y < v && v < head.y + head.h) {
            assert.fail(JSON.stringify({ x: u, y: v, head, wire, w: p.width, h: p.height }));
          }
        }
      }
      x = x3; y = y3;
    }
  }
}
for (const w of [768, 1100, 1240, 1536]) {
  const p = check(garden, 'f1', 'overview', w, 700);
  const active = p.dots.find(d => d.joint);
  const main = p.wires.find(wire => wire.primary);
  assert.ok(main.path.endsWith(' ' + active.x + ' ' + active.y));
  assert.ok(main.from === 'f1' && main.to === 's1');
  assert.ok(p.wires.filter(wire => !wire.spine).every(wire => wire.from && wire.to));
}
const dense = sample(8, 9, true);
for (const w of [420, 600, 660, 840, 1090, 1200, 1530, 2180]) {
  for (const h of [236, 316, 382, 546, 710, 868]) {
    for (const id of ['s0', 'f0', 'f1', 'f2', 'f3', 't7']) {
      const p = check(dense, id, 'overview', w, h);
      if (p.wires[0].path.includes(' H')) avoidHeading(p);
    }
  }
}
assert.ok(check(garden, 'f1', 'overview', 682, 316).focus.media > 0);
assert.ok(check(dense, 'f2', 'relations', 1300, 710).focus.media > 200);
const survey = sample(4, 2, false);
survey.nodes = survey.nodes.filter(n => ['section', 'figure', 'document'].includes(n.kind));
const surveyPlan = check(survey, 'f2', 'overview', 1330, 700);
const axis = surveyPlan.dots.find(p => p.joint).y;
const pictures = surveyPlan.items.filter(n => n.node.kind === 'figure');
assert.equal(pictures.length, 4);
assert.equal(pictures.filter(n => n.y < axis).length, 2);
assert.ok(pictures.find(n => n.node.id === 'f3').y > axis);
for (let i = 0; i < 120; ++i) {
  const graph = sample(1 + next(20), 1 + next(9), i % 2);
  for (let j = 0; j < 192; ++j) {
    const current = graph.nodes[next(graph.nodes.length)];
    check(graph, current.id, ['relations', 'overview', 'source'][j % 3],
      250 + next(j % 2 ? 420 : 1720), 170 + next(940), next(9) - 4);
  }
}
console.log('Paper Map layout, titles, narrow windows and evidence:', tested, 'scenes');
