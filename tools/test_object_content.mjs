import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

// Run against the actual TypeScript without bundling or starting a WebView.
function load(file, dependencies = {}) {
  const source = readFileSync(new URL('../src/features/paperMap/' + file + '.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const mod = {};
  Function('exports', 'require', outputText)(mod, path => {
    assert.ok(Object.hasOwn(dependencies, path), 'unexpected dependency ' + path);
    return dependencies[path];
  });
  return mod;
}

const model = load('objectModel', { './texScan': load('texScan') });
const images = load('objectImages');
const i18n = load('../../ui/i18n', {
  './locales/zh-CN': load('../../ui/locales/zh-CN'),
  './locales/en': load('../../ui/locales/en'),
});
const previewKeys = locale => Object.keys(locale.messages).filter(k => k.startsWith('map.preview.')).sort();
const zh = previewKeys(i18n.LOCALE_REGISTRY['zh-CN']);
assert.deepEqual(zh, previewKeys(i18n.LOCALE_REGISTRY.en));
for (const key of zh) {
  const vars = lang => [...i18n.tr(lang, key).matchAll(/\{\w+\}/g)].map(m => m[0]).sort();
  assert.deepEqual(vars('zh'), vars('en'));
  assert.ok(!i18n.tr('zh', key).includes('。'));
}
const { previewTable, codeExcerpt, algorithmExcerpt, plainTex, noteText, literalGraphics } = model;
const tex = String.raw;
const tab = previewTable(tex`\begin{table}\caption{Sample}\begin{tabularx}{\linewidth}{l*{2}{r}}
  \toprule Site & \multicolumn{2}{c}{Land cover (\%)} \\ \cmidrule(lr){2-3}
  A\&B & 13.1 & 24.2 \\[2pt] % invisible 9 & 10 \\
  中文 & $x_{i}$ & \textbf{4} \\ \midrule
  C & 9 & 10 \tabularnewline \bottomrule \end{tabularx}\end{table}`, 3, 3);
assert.equal(tab.rows.length, 3);
assert.equal(tab.more, true);
assert.equal(tab.header, true);
assert.equal(tab.wide, false);
assert.equal(tab.rows[0][1].columns, 2);
assert.equal(tab.rows[0][1].align, 'center');
assert.equal(plainTex(tab.rows[0][1].text), 'Land cover (%)');
assert.equal(plainTex(tab.rows[1][0].text), 'A&B');
assert.equal(tab.rows[1][2].align, 'right');
assert.equal(tab.rows[2][1].text, '$x_{i}$');
assert.equal(plainTex(tab.rows[2][2].text), '4');
const weights = model.columnWeights(previewTable(tex`\begin{tabular}{lrr}Site&Trees&Canopy (\%)\\A&128&87.4\end{tabular}`, 4, 4));
assert.ok(weights[2] / weights.reduce((a, b) => a + b, 0) > .44);
assert.equal(previewTable(tex`\begin{tblr}{colspec={lrr},hlines}A & 5 & 6\end{tblr}`, 3, 3).rows[0][2].align, 'right');
assert.equal(previewTable(tex`\begin{tabular}{ll}A&B\end{tabular}`, 3, 1).wide, true);
assert.equal(previewTable(tex`\begin{tabular}{l`, 5, 4), null);
assert.equal(previewTable(tex`\begin{longtable}{l}Site\\\endfirsthead Site\\\endhead 中文\\\end{longtable}`, 4, 4).rows[1][0].text, '中文');
assert.deepEqual(codeExcerpt(tex`\begin{lstlisting}[language=R]
{x}
  if(a < b) { x <- a %/% b }
\end{lstlisting}`), ['{x}', '  if(a < b) { x <- a %/% b }']);
assert.deepEqual(codeExcerpt(tex`\begin{minted}[linenos]{python}
a = "<b>"
\end{minted}`), ['a = "<b>"']);
const algo = algorithmExcerpt(tex`\begin{algorithm}\caption{Example}\begin{algorithmic}[1]
\State $n \gets 0$
\For{$i=1\ldots N$}
 \If{$x_i>0$} \State $n \gets n+1$ \EndIf
\EndFor
\State \Return $n$
\end{algorithmic}\end{algorithm}`);
assert.deepEqual(algo.map(row => row.keyword), ['', 'For', 'If', '', 'EndIf', 'EndFor', 'Return']);
assert.deepEqual(algo.map(row => row.indent), [0, 0, 1, 2, 1, 0, 0]);
assert.equal(plainTex(noteText(tex`ref\footnote[2]{保留 \emph{带括号} 和 \{ \} \%} end`)), '保留 带括号 和 { } %');
assert.equal(plainTex(tex`\href{https://example.org}{Data} in \cite{studyA,studyB}`), 'Data in [studyA,studyB]');
assert.equal(model.excerptText(tex`\begin{theorem}[Name]Let $A_{12}=0$.\end{theorem}`), 'Let $A_{12}=0$.');
assert.deepEqual(literalGraphics(tex`\includegraphics[width=.4\linewidth]{a} % \includegraphics{hidden}
\includegraphics{b}\includegraphics{a}`), ['a', 'b']);

const { imageChoices, bitmapInfo } = images;
for (const name of ['C:/outside.png', '//host/share.png', '../x.png', 'x/../y.jpg', 'x\\..\\y.png', 'x.png:secret',
  'https://example.org/x.jpg', 'f%2fx.jpg', 'NUL.png', 'COM1/x.png', 'aux.jpeg', 'user.exe', '.git/a.jpg',
  'a/./file.png', 'x.tex', 'x.pdf.', '\\path/x.pdf', '{root}/x.png']) {
  assert.deepEqual(imageChoices(name, ['figs']), [], name);
}
assert.deepEqual(imageChoices('./森林.png', ['figs/', '../unsafe/', '/abs/', 'figs/'], 'chapters'),
  ['森林.png', 'figs/森林.png', 'chapters/森林.png']);
assert.deepEqual(imageChoices('a', []), ['a.pdf', 'a.png', 'a.jpg', 'a.jpeg']);
const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000140000000b4', 'hex');
assert.deepEqual(bitmapInfo(png), { mime: 'image/png', width: 320, height: 180 });
assert.equal(bitmapInfo(Buffer.concat([png.subarray(0, 16), Buffer.alloc(8, 255)])), null);
assert.equal(bitmapInfo(Buffer.alloc(1)), null);
const jpeg = Buffer.from('ffd8ffe0000600000000ffc0000b0801000200000000000000', 'hex');
assert.deepEqual(bitmapInfo(jpeg), { mime: 'image/jpeg', width: 512, height: 256 });

const reads = [], waiting = [];
const bridge = {
  transport: 'webview2',
  invoke: (method, args) => {
    assert.equal(method, 'collab.readFileBase64');
    reads.push(args);
    return new Promise(resolve => waiting.push(() => resolve({ ok: true, size: png.length, bytesBase64: png.toString('base64') })));
  },
};
const media = load('objectMedia', {
  '../../ui/i18n': i18n,
  '../../bridge/nativeBridge': { bridge },
  '../../bridge/platform': load('../../bridge/platform'),
  './objectImages': images,
});
const { mountObjectContent } = load('objectContent', {
  '../../ui/applePaper': { nativePaper:false }, './objectContent.css': {}, './objectMedia': media, './objectModel': model, '../../ui/i18n': i18n,
  './nodeLabel': load('nodeLabel', { '../../ui/i18n': i18n }),
});
class Element {
  children = [];
  style = { setProperty() {} };
  dataset = {};
  classList = { add() {} };
  constructor(tag) { this.tag = tag; }
  get textContent() { return this.children.map(item => item.textContent ?? item).join(''); }
  set textContent(value) { this.children = [value]; }
  append(item) { this.children.push(item); if (item instanceof Element) item.parent = this; }
  prepend(item) { item.parent && item.remove(); this.children.unshift(item); item.parent = this; }
  replaceChildren(item) { this.children = []; this.append(item); }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  querySelectorAll(tag) {
    return this.children.flatMap(item => item instanceof Element ?
      (item.tag === tag ? [item] : item.querySelectorAll(tag)) : []);
  }
  setAttribute(key, value) { this[key] = value; }
  getContext() { return { drawImage() {} }; }
}
globalThis.window = { devicePixelRatio: 2 };
globalThis.document = { createElement: tag => new Element(tag) };
let closed = 0;
globalThis.createImageBitmap = async () => ({ width: 320, height: 180, close() { closed++; } });
const host = new Element('main'), controller = new AbortController();
const opts = { signal: controller.signal, mode: 'focus', lang: 'en', rootPath: 'C:/paper/paper.tex', width: 160, height: 90 };
const figure = { kind: 'figure', filePath: 'C:/paper/chapters/a.tex', images: ['foo.png', 'bar.png'] };
const remove = mountObjectContent(host, figure, opts);
assert.deepEqual(reads, [{ docDir: 'C:/paper', relPath: 'foo.png' }, { docDir: 'C:/paper', relPath: 'bar.png' }]);
assert.equal(host.textContent, 'foo.pngbar.png');
for (let i = 0; i < 1000; i++) mountObjectContent(host, figure, opts)();
assert.equal(reads.length, 2);
for (const release of waiting.splice(0)) release();
await new Promise(resolve => setImmediate(resolve));
const canvases = host.querySelectorAll('canvas');
assert.equal(canvases.length, 2);
assert.equal(canvases[0]['aria-label'], 'Image foo.png');
assert.equal(closed, 2);
assert.equal(reads.length, 2);
assert.equal(canvases[0].width, 160);
remove();
assert.ok(canvases.every(el => el.width === 0 && el.height === 0));
assert.equal(host.children.length, 0);
mountObjectContent(host, figure, opts);
controller.abort();
for (const release of waiting.splice(0)) release();
await new Promise(resolve => setImmediate(resolve));
assert.equal(closed, 2);
assert.equal(host.children.length, 0);
mountObjectContent(host, figure, opts);
assert.equal(host.children.length, 0);
const peek = { ...opts, signal: new AbortController().signal, mode: 'peek' };
const clearRef = mountObjectContent(host, { kind: 'reference', title: '《园冶》', bib: { author: '计成', year: '明' } }, peek);
assert.equal(host.textContent, '《园冶》计成 · 明');
clearRef();
const clearFoot = mountObjectContent(host, { kind: 'footnote', snippet: tex`\footnote{<img src=x>}` }, peek);
assert.equal(host.textContent, '<img src=x>');
assert.deepEqual(host.querySelectorAll('img'), []);
clearFoot();
assert.equal(host.children.length, 0);
for (const lang of ['zh', 'en']) {
  const dispose = mountObjectContent(host, {
    kind: 'algorithm', snippet: tex`\If{active}\Return{原稿}\EndIf`,
  }, { ...peek, lang });
  assert.deepEqual(host.querySelectorAll('strong').map(element => element.textContent.trim()),
    lang === 'zh' ? ['如果', '返回', '结束判断'] : ['if', 'return', 'end if']);
  assert.match(host.textContent, /active.*原稿/);
  dispose();
  const clearTable = mountObjectContent(host, { kind: 'table', snippet: tex`\begin{tabular}{ll}A&B\\C&D\\E&F\end{tabular}` },
    { ...peek, height: 48, lang });
  assert.equal(host.querySelectorAll('table')[0]['aria-description'], lang === 'zh' ? '部分行未显示' : 'Additional rows omitted');
  clearTable();
}
console.log('Object previews passed: table, code, algorithm, bibliography, footnotes, literal assets, 1,000 rapid remounts, cancellation and canvas disposal,', zh.length, 'bilingual messages.');
