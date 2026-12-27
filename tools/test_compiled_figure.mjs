import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import { gzipSync } from 'node:zlib';

function load(file, imports = {}) {
  const code = readFileSync(new URL('../src/' + file + '.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(code, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = {};
  Function('exports', 'require', outputText)(mod, spec => {
    assert.ok(Object.hasOwn(imports, spec), 'unexpected import: ' + spec);
    return imports[spec];
  });
  return mod;
}

const platform = load('bridge/platform');
const boxes = load('features/paperMap/compiledBox', { '../../bridge/platform': platform });
let provider;
function installTestProvider(bridge, openAuthenticPdfTask, resolve, host = platform) {
  const compiled = load('features/paperMap/compiledFigure', {
    '../../bridge/nativeBridge': { bridge },
    '../../bridge/platform': host,
    './compiledBox': boxes,
    './objectImages': load('features/paperMap/objectImages'),
    './objectContent': { setCompiledFigureProvider(p) { provider = p; return () => { provider = undefined; }; } },
    '../../pdf/pdfViewer': { openAuthenticPdfTask },
  });
  return compiled.installCompiledFigures(resolve);
}

const rootPath = 'C:\\lab\\main.tex';
const pdfPath = 'C:\\lab\\.texline-cache\\main.pdf';
const snippet = String.raw`\begin{figure}
\centering
\begin{tikzpicture}
\draw (0,0) -- (1,2);
\end{tikzpicture}
\caption{A}
\end{figure}`;
const node = { kind: 'figure', env: 'figure', snippet, filePath: rootPath, startLine: 7, endLine: 13 };
const index = `SyncTeX Version:1
Input:1:C:/lab/./main.tex
Input:2:C:/lab/chapter/main.tex
Output:pdf
Magnification:1000
Unit:1
X Offset:0
Y Offset:0
Content:
{1
[1,13:8799518,18456238:22609920,7241902,0
(1,11:16335799,16887015:7537358,5672679,0
(1,11:16335799,16887015:773345,294567,0
)
)
]
[2,13:8799518,18456238:22609920,7241902,0
]
}1
Postamble:
Count:9
Post scriptum:
`;
const gzip = gzipSync(index);
const locate = (text, info = node) => boxes.locateTypesetBox(new TextEncoder().encode(text), false,
  info, rootPath, new AbortController().signal);
const bounds = await locate(index);
assert.equal(bounds.page, 1);
assert.deepEqual([bounds.x, bounds.y, bounds.width, bounds.height].map(Math.round), [248, 170, 115, 86]);
assert.deepEqual(await locate(index.replaceAll('\n', '\r\n')), bounds);
const input = Buffer.from(index.replace('C:/lab/./main.tex','C:/lab/#/ch.01.tex'));
const cp936 = Buffer.concat([input.subarray(0, input.indexOf('#')), Buffer.from('c2dbcec4', 'hex'),
  input.subarray(input.indexOf('#') + 1)]);
for (const compressed of [false, true]) {
  assert.deepEqual(await boxes.locateTypesetBox(compressed ? gzipSync(cp936) : cp936, compressed,
    { ...node, filePath: 'C:/lab/论文/ch.01.tex' }, rootPath, new AbortController().signal), bounds);
}
assert.equal(await locate(index.replace('Input:2:', 'Input:1:')), undefined);
assert.equal(Math.round((await locate(index, { ...node, filePath: 'C:/lab/chapter/main.tex' })).width), 344);
assert.equal(await locate(index, { ...node, filePath: 'C:/other/main.tex' }), undefined);
assert.equal(await locate(index, { ...node, startLine: 14, endLine: 19 }), undefined);
assert.equal(await locate(index.replace('Magnification:1000', 'Magnification:1200')), undefined);
assert.equal(await locate(index.replace('X Offset:0', 'X Offset:1')), undefined);
assert.equal(await locate(index.split('Postamble:')[0]), undefined);
assert.equal(await locate(index.replace('}1', '}1\n{2\n(1,11:100,100:2400000,3900000,0\n)\n}2')), undefined);
assert.equal(await locate(index.replace('C:/lab/chapter/', 'C:/lab/')), undefined);
assert.equal(await locate(index.replace('Postamble:', 'x'.repeat(10_000) + '\nPostamble:')), undefined);
const signal = new AbortController();
signal.abort();
await assert.rejects(boxes.locateTypesetBox(gzip, true, node, rootPath, signal.signal), { name: 'AbortError' });
assert.deepEqual(await boxes.locateTypesetBox(gzip, true, node, rootPath, new AbortController().signal), bounds);

let reads = 0, opens = 0, closes = 0, modified = 100, version = 150, syncOffset = 0, pdfSize = 1024;
const bridge = {
  transport: 'webview2',
  async invoke(method, { paths, docDir, relPath }) {
    if (method === 'file.statMany') {
      assert.equal(paths[2], pdfPath);
      assert.equal(paths[3], 'C:\\lab\\.texline-cache\\main.synctex.gz');
      return paths.map((_, i) => ({ exists: i !== 4, mtimeMs: i < 2 ? modified : version + (i === 3 ? syncOffset : 0),
        size: i === 2 ? pdfSize : gzip.length }));
    }
    assert.equal(method, 'collab.readFileBase64');
    assert.equal(docDir, 'C:\\lab\\.texline-cache');
    assert.equal(relPath, 'main.synctex.gz');
    reads++;
    return { ok: true, bytesBase64: gzip.toString('base64'), size: gzip.length };
  },
};

globalThis.window = { devicePixelRatio: 2 };
const created = [];
globalThis.document = { createElement(tag) {
  assert.equal(tag, 'canvas');
  const canvas = { dataset: {}, getContext() {
    return { getImageData: () => ({ data: new Uint8Array(100) }) };
  } };
  created.push(canvas);
  return canvas;
} };
let onRender = () => {}, cancelled = 0;
const page = {
  userUnit: 1,
  getViewport({scale}) { return { width: 612 * scale, height: 790 * scale, viewBox: [0, 0, 612, 790], rotation: 0 }; },
  render({ transform }) {
    assert.ok(transform[4] < 0 && transform[5] < 0);
    return { promise: Promise.resolve().then(() => onRender()), cancel: () => cancelled++ };
  },
};
const open = () => {
  opens++;
  return { destroy: async () => { closes++; }, promise: Promise.resolve({ numPages: 1, getPage: async () => page }) };
};
const ctrl = new AbortController();
const opts = { signal: ctrl.signal, rootPath, mode: 'satellite', width: 310, height: 230 };
let generation = 20;
const uninstall = installTestProvider(bridge, open, () => ({rootPath, pdfPath, sourceGeneration: String(generation)}));
assert.equal(await provider(node, { ...opts, rootPath: 'C:/elsewhere/main.tex' }), undefined);
assert.equal(await provider({ ...node, filePath: 'C:/lab/../external.tex' }, opts), undefined);
modified = 500;
assert.equal(await provider(node, opts), undefined);
modified = 100;
syncOffset = -60;
assert.equal(await provider(node, opts), undefined);
syncOffset = 0;
pdfSize = 40 * 1024 * 1024;
assert.equal(await provider(node, opts), undefined);
assert.equal(reads, 0);
pdfSize = 4096;
const result = await Promise.all([provider(node, opts), provider(node, opts)]);
assert.ok(result.every(canvas => canvas.dataset.compiled === 'synctex' && canvas.width * canvas.height < 90_000));
assert.deepEqual([reads, opens, closes], [1, 1, 1]);
onRender = () => modified++;
assert.equal(await provider(node, opts), undefined, 'source changed even though mtime predates output');
assert.equal(created.at(-1).width, 0);
onRender = () => generation++;
assert.equal(await provider(node, opts), undefined, 'reopened document at same path');
assert.equal(created.at(-1).height, 0);
const before = reads;
assert.equal(await provider({...node, images:['image']}, opts), undefined, 'ambiguous extensions');
assert.equal(await provider({...node, images:['../external.png']}, opts), undefined, 'outside root');
assert.equal(before, reads);
onRender = () => version++;
assert.equal(await provider(node, opts), undefined);
assert.equal(created.at(-1).width, 0);
onRender = () => ctrl.abort();
await assert.rejects(provider(node, opts), { name: 'AbortError' });
assert.equal(cancelled, 1);
assert.equal(created.at(-1).height, 0);
assert.equal(closes, opens);
uninstall();
assert.equal(provider, undefined);
// POSIX paths must stay case-sensitive even when the paired volume is on a Mac.
const macRoot = '/Users/测试/论文 + 1/Main.tex';
const macPdf = '/Users/测试/论文 + 1/.texline-cache/Main.pdf';
const macData = gzipSync(index.replace('C:/lab/./main.tex', './Main.tex').replace('C:/lab/chapter/main.tex', './main.tex'));
const apple = {
  transport: 'webkit',
  async invoke(method, { paths, docDir, relPath }) {
    if (method === 'file.statMany') {
      assert.equal(paths[2], macPdf);
      assert.equal(paths[5], '/Users/测试/论文 + 1/图1.png');
      return paths.map((_, i) => ({ exists: i !== 4, mtimeMs: i === 2 || i === 3 ? 200 : 100,
        size: i === 2 ? 1024 : macData.length }));
    }
    assert.equal(method, 'collab.readFileBase64');
    assert.equal(docDir, '/Users/测试/论文 + 1/.texline-cache');
    assert.equal(relPath, 'Main.synctex.gz');
    return { ok: true, bytesBase64: macData.toString('base64'), size: macData.length };
  },
};
const closeMac = installTestProvider(apple, open, () => ({rootPath: macRoot, pdfPath: macPdf}),
  { ...platform, IS_MACOS: true });
onRender = () => {};
const macOptions = { ...opts, rootPath: macRoot, signal: new AbortController().signal };
const macNode = { ...node, filePath: macRoot, images: ['图1.png'] };
const crop = await provider(macNode, macOptions);
assert.equal(crop?.dataset.compiled, 'synctex');
assert.equal(Math.round(+crop.dataset.bounds.split(',')[2]), 115);
assert.equal(await provider({...macNode, filePath: macRoot.replace('Main', 'MAIN')}, macOptions), undefined);
closeMac();
assert.equal(opens, closes);
console.log('PASS: Mac WebKit asset paths, case-sensitive SyncTeX targets and PDF disposal');
console.log('Compiled artwork: exact tagged SyncTeX boxes, gzip, stale builds, bounds, two shared consumers, cancellation and disposal passed');
