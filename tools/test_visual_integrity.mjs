// Run in an isolated project copy. node tools/test_visual_integrity.mjs [--tex]
// No user manuscripts, scripts or shell escape. Expected mutations are literal.
import assert from 'node:assert/strict';
import {readFileSync, writeFileSync, mkdtempSync, mkdirSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createRequire} from 'node:module';
import {resolve, join} from 'node:path';
import {tmpdir} from 'node:os';
import ts from 'typescript';

const native = createRequire(import.meta.url);
const { EditorSelection, EditorState, Transaction } = native('@codemirror/state');
const {history, isolateHistory, undo, redo} = native('@codemirror/commands');
const src = f => readFileSync(new URL('../src/' + f + '.ts', import.meta.url), 'utf8');
const root = new URL('../src/', import.meta.url);
const modules = new Map();
function compile(text, require) {
  const out = ts.transpileModule(text, {
    compilerOptions: { target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS },
  }).outputText;
  const exports = {};
  // Only load the application's own TypeScript. TeX inputs remain untrusted data.
  Function('require', 'exports', out)(require, exports);
  return exports;
}
for (const [file, value] of Object.entries({
  'ui/dom': {}, 'ui/icons': {renderMonoSvg: () => ''}, 'ui/i18n': { t: key => key },
  'bridge/nativeBridge': {}, 'pdf/pdfViewer': {}, 'editor/mathPreview': {},
})) modules.set(new URL(file, root).href, value);
function load(url) {
  if (modules.has(url.href)) return modules.get(url.href);
  assert.ok(url.href.startsWith(root.href));
  const value = compile(readFileSync(new URL(url.href + '.ts'), 'utf8'),
    id => id.startsWith('.') ? load(new URL(id, url)) : native(id));
  modules.set(url.href, value);
  return value;
}
const visual = f => load(new URL('features/visual/' + f, root));
const formula = visual('formulaSource'), editor = visual('formulaEditor');
const figure = visual('figureSource'), tikz = visual('tikzWorkbench');
const {completeTikzPicture} = visual('tikzSource');
const {parseCurveExpression} = visual('tikzMath');
const {visualTarget} = visual('visualTarget');
const {sourceBytes, sourceBreaks, sourceBytesExtension} = load(new URL('editor/sourceBytes',root));
const tex = String.raw;

const matrix = tex`\begin{pmatrix}
  1 & 2 \\% \label{fake}
    [3pt]3 & 4
\end{pmatrix}`;
const align = tex`\begin{align}
   s &= \sqrt{2} \label{eq:s}\\*[2pt]
   b &= 7 \tag*{\textbf{B}} \label{eq:b}
\end{align}`;
const cases = tex`\begin{cases} z_1 & z_1 \ge 0 \\[1ex] 0 & \text{otherwise}\end{cases}`;
const subfig = tex`\begin{figure*}[t] % two panels
  \begin{subfigure}[t]{.70\linewidth}
    \includegraphics[trim=1 0 2 0,clip,width=\linewidth]{example-image-a}
    \caption[AAA]{Effect of \emph{A} and $T_{1}$}\label{fig:a}
  \end{subfigure}\hfill
  \begin{subfigure}[b]{.25\linewidth}
    \includegraphics[width=.95\linewidth]{example-image-b}
    \caption{Second panel}\label{fig:b}
  \end{subfigure}
  \caption[Short]{Panel \textbf{comparison}}\label{fig:both}
\end{figure*}`;
const drawing = tex`\begin{tikzpicture}[scale=.82]
  % diagram \coordinate (A) at (90,3);
  \coordinate (A) at (-1.230078, 0.70);
  \coordinate (B) at (1, -1);
  \node[xshift=8pt, yshift=5pt] at (A) {$A_{1}$};
  \draw[->, dashed, blue] (A) -- (B);
  \draw[thin] (0, 0) circle (1.2010);
\end{tikzpicture}`;
const modulesUnderTest = [
  ['Formula', matrix, '3 &', '8 &', 1,0,'8'],
  ['Formula', align, '= 7', '= 9', 1,1,'= 9'],
  ['Formula', cases, '0 &', '2 &', 1,0,'2'],
  ['Figure', subfig, 'Second panel', 'Second panel revised', p => p.entries[1].caption = 'Second panel revised'],
  ['Figure', subfig, 'example-image-b', 'example-image-c', p => p.entries[1].srcPath = 'example-image-c'],
  ['Figure', subfig, '1 0 2 0', '3bp 0 2bp 0', p => p.entries[0].trim = '3bp 0 2bp 0'],
  ['Figure', subfig, '.70\\linewidth', '.66\\linewidth', p => p.entries[0].width = '.66\\linewidth'],
  ['Tikz', drawing, '-1.230078', '-1.375', s => s.points[0].x = -1.375],
  ['Tikz', drawing, 'A_{1}', 'C_{2}', s => s.points[0].label = 'C_{2}'],
  ['Tikz', drawing, '1.2010', '1.25', s => s.paths[1].r = 1.25],
];
function patch([kind, raw, before, after, change, col, value]) {
  const target = raw.replace(before, after);
  assert.notEqual(raw, target);
  if (kind === 'Formula') {
    const {env,rows} = formula.parseExistingFormulaEnv(raw);
    assert.deepEqual(formula.planFormula(env, rows, true).changes, []);
    assert.equal(formula.buildFormulaLatex(env, rows, true), raw);
    rows[change][col] = value;
    const result = formula.planFormula(env, rows, false);
    assert.equal(result.latex, target);
    assert.equal(result.changes.length, 1);
    return [result.latex, result.changes];
  }
  const visual = kind === 'Figure'
    ? [figure.parseExistingFigureEnv, figure.buildMultiFigureLatex]
    : [tikz.parseExistingTikz, tikz.generateTikzSource];
  const parsed = visual[0](raw);
  assert.ok(!parsed.readOnly);
  assert.equal(visual[1](parsed), raw);
  change(parsed);
  assert.equal(visual[1](parsed), target);
  return [target];
}
for (const test of modulesUnderTest) {
  patch(test);
  patch(test.map(x => typeof x === 'string' ? x.replaceAll('\n','\r\n') : x));
}
for (const value of ['[0,1]','[a,b]','*[8pt]','*[3pt]x','[1pt]']) {
  const raw = tex`\begin{cases}x&y\\ ${value} & d\end{cases}`;
  const {env,rows} = formula.parseExistingFormulaEnv(raw);
  assert.equal(rows[1][0],value);
  rows[1][0]='z';
  assert.equal(formula.buildFormulaLatex(env,rows,false),raw.replace(value,'z'));
}
const spaced = formula.parseExistingFormulaEnv(tex`\begin{cases}x&y\\ [3pt] F_0 & d\end{cases}`);
assert.equal(formula.formulaStructure(spaced.rows).prefixes[1],'[3pt]');
for (const [prefix,suffix] of [
  [tex`\begin{verbatim}`,'\n'+tex`\end{verbatim}`],
  [tex`\begin{minted}{tex}`,'\n'+tex`\end{minted}`],
  [tex`\iffalse`, tex`\fi`],
]) {
  const head = prefix + '\n实例'.repeat(40000)+'\n';
  const doc = EditorState.create({doc:head + matrix + suffix}).doc;
  assert.equal(editor.formulaIsActive(doc, head.length, head.length + matrix.length), false);
}
assert.equal(figure.isFigureSourceRange('\\' + subfig, 1), false);
assert.equal(figure.isFigureSourceRange('\\\\' + subfig, 2), true);
for (const unsupported of [
  drawing.replace('scale=.82', 'xscale=-2'),
  drawing.replace('(1, -1)', '(2cm, 2cm)'), drawing.replace('(B)', '(A)'),
  drawing.replace('\\coordinate (A) at (-1.', '\\def\\cmd{}\\coordinate (A) at (-1.'),
  drawing.replace('\\node', '\\node[fill=red]'),
  tex`\begin{tikzpicture}\begin{axis}\addplot coordinates {(1,2)(2,1)};\end{axis}\end{tikzpicture}`,
  tex`\begin{tikzpicture}\foreach \x in {1,...,100} \draw (\x,0) -- (\x,1);\end{tikzpicture}`,
  drawing.repeat(2), '% '+drawing, drawing.slice(0,-1), '',
]) {
  const scene = tikz.parseExistingTikz(unsupported);
  assert.ok(scene.readOnly, unsupported);
  assert.equal(tikz.generateTikzSource(scene), unsupported);
  scene.showGrid = true;
  assert.throws(() => tikz.generateTikzSource(scene));
}
for (const bad of ['clip=false','viewport={0 0 120 30}','clip={false}','bb=1 2 3 4']) {
  const layout = figure.parseExistingFigureEnv(subfig.replace('width=.95',bad+',width=.95'));
  assert.ok(layout.entries[1].cropLocked);
  layout.entries[1].trim = '0 0 1 2';
  assert.throws(() => figure.buildMultiFigureLatex(layout), figure.FigureEditError);
}
for (const bad of ['0 1 2', 'one two three four','3.4pt 0 0 0,clip=false']) {
  const layout = figure.parseExistingFigureEnv(subfig);
  layout.entries[0].trim = bad;
  assert.throws(() => figure.buildMultiFigureLatex(layout), figure.FigureEditError);
}
for (const bad of ['x()','x^', 'globalThis.x', '1 ; x', 'x++', 'exp('.repeat(130)+'x'+')'.repeat(130)]) {
  assert.equal(parseCurveExpression(bad, 'x'), undefined);
}
assert.ok(Math.abs(parseCurveExpression('sin(pi*x)+x^2', 'x').at(.5)-1.25) < 1e-13);
assert.equal(parseCurveExpression('-x^2', 'x').at(-3), -9);
assert.equal(completeTikzPicture(drawing + drawing), false);
assert.equal(completeTikzPicture(drawing.replace('\\end{tikzpicture}', '\\\\end{tikzpicture}')), false);
const constructed = {
  points: [{id: 'p', name:'Z', x:0, y:0, label:'Z', labelDx: 8, labelDy: 8,
    constructedSource:tex`\path [name intersections={of=c1 and c2, by={Z}}];`}],
  paths:[{id:'c1',kind:'circle',cx:0,cy:0,r:1,dash:'solid'}, {id:'c2',kind:'circle',cx:1,cy:0,r:1,dash:'solid'},
    {id:'f',kind:'func',expr:'0.5*sin(x)+x^2/8',dash:'dashed'}],
  is3d:false, showGrid:false, projAz:0, projEl:0,
};
const generated = tikz.generateTikzSource(constructed);
assert.ok(generated.indexOf('name intersections') > generated.indexOf('name path=c2'));
assert.match(generated, /sin\(deg\(/);
console.log('Visual source cases OK (10 minimal fields × LF/CRLF, long listings, locked structures, crop conflicts, arithmetic)');

// Production event handlers and editor transaction implementation. The modal
// factory is intercepted at its boundary, with no DOM or filesystem involved.
function method(file, name) {
  const re = new RegExp('^  (?:(?:private|public) )?(?:async )?' + name + '\\([^]*?^  \\}', 'm');
  const match = re.exec(src(file));
  assert.ok(match, name);
  return match[0];
}
const methods = ['canEditSource','visualGuard','applyOrInsert','openFormulaEditor','openFigureEditor','openTikzEditor'];
let modal;
const record = options => { modal = options; return true; };
const classes = compile(
  'import { Transaction, EditorSelection } from "@codemirror/state";\n'+
  'import { isolateHistory } from "@codemirror/commands";\n'+
  'import { visualTarget } from "./features/visual/visualTarget";\n'+
  'const tr = (_, key) => key;\n'+
  'export class App {\n'+methods.map(name => method('main', name)).join('\n')+'\n}\n'+
  'export class Editor {\n'+method('editor/latexEditor','replaceRangeAtomic')+'\n}',
  id => ({
    './features/visual/formulaEditor': {...editor, openFormulaWorkbench: record},
    './features/visual/figureLayout': {...figure, openMultiFigureWorkbench: record},
    './features/visual/tikzWorkbench': {...tikz, openTikzWorkbench: record},
    './features/visual/visualTarget': {visualTarget},
  })[id] ?? native(id));
let transactionCount = 0;
for (const test of modulesUnderTest) {
  const [kind, raw] = test;
  const [expected, changes] = patch(test);
  for (const stale of ['live','buffer','generation','conflict','changed','version']) {
    const app = new classes.App();
    const pre = '中文实验\n\\begin{document}\n', post = '\n\\end{document}';
    const doc = pre + raw + post;
    let k = 0;
    const disk = doc.replace(/\n/g, () => ['\n','\r\n','\r'][k++ % 3]);
    const bytes = () => sourceBytes(view.state.doc, view.state.field(sourceBreaks));
    const ex = {from:pre.length, to:pre.length + raw.length, raw};
    const view = {
      state: EditorState.create({doc, extensions:[history(),sourceBytesExtension(disk)]}),
      dispatch(change) {
        const txn = change instanceof Transaction ? change : view.state.update(change);
        view.state = txn.state;
        if (txn.docChanged) { app.version++; app.writes++; }
      },
      focus() {},
    };
    Object.assign(app, {
      activeBufferId:'active', docGeneration:1, version:1, writes:0, settings:{preferredEngine:'xelatex'},
      currentFilePath:'C:/synthetic/main.tex', getDocDir:()=> 'C:/synthetic',
      figureTexHost:()=>undefined, showToast:()=>{},
      editor:Object.assign(new classes.Editor(), {view,getDocVersion:()=>app.version,isSuggestingMode:()=>false}),
    });
    modal = undefined;
    await app['open'+kind+'Editor'](ex);
    assert.ok(modal, kind);
    modal.onApply(raw, []);
    assert.equal(app.writes, 0, kind);
    assert.equal(bytes(),disk);
    if (stale==='buffer') app.activeBufferId='other';
    if (stale==='generation') app.docGeneration++;
    if (stale==='conflict') app.dirtyExtState=true;
    if (stale==='version') app.version++;
    if (stale==='changed') view.state = view.state.update({changes:{from:0, insert:'X'}}).state;
    const before = view.state.doc.toString();
    modal.onApply(expected, changes);
    if (stale !== 'live') {
      assert.equal(app.writes, 0, kind + ':' + stale);
      assert.equal(view.state.doc.toString(), before);
    } else {
      assert.equal(app.writes, 1, kind);
      assert.equal(view.state.doc.toString(), pre+expected+post);
      assert.equal(bytes(), disk.replace(test[2], test[3]));
      assert.ok(undo(view)); assert.equal(view.state.doc.toString(), doc);
      assert.equal(bytes(), disk);
      assert.ok(redo(view)); assert.equal(view.state.doc.toString(), pre+expected+post);
      assert.equal(bytes(), disk.replace(test[2], test[3]));
    }
    transactionCount++;
  }
}
console.log('CodeMirror transactions, undo/redo and stale callbacks OK:', transactionCount);

let seed = 92837;
function random(n) { seed = (Math.imul(seed,1664525)+1013904223) >>> 0; return seed % n; }
for (let i=0; i<180; i++) {
  const gap = [' ', '\t', ' \r\n ', ''][random(4)];
  const n = random(8)+1;
  const text = tex`\text{`+'{'.repeat(n)+'样本🧪 '+ i + tex` \& 系数` + '}'.repeat(n+1);
  const mark = '% α' + i + ' \\begin{quote} & not a cell\r\n';
  const env = ['cases','bmatrix','aligned'][random(3)];
  const source = tex`\begin{${env}}${gap}0 & q \\${mark} ${gap}[2pt]${gap}${text}${gap}& 3\end{${env}}`;
  const {rows} = formula.parseExistingFormulaEnv(source);
  assert.equal(formula.buildFormulaLatex(env, rows, true), source);
  assert.equal(rows[1][0], text);
  rows[1][0] = 'c';
  assert.equal(formula.buildFormulaLatex(env, rows, false), source.replace(text,'c'));
  const figureInput = subfig.replace('Second panel',text).replace('\\hfill','\\hfill'+mark+gap);
  const fig = figure.parseExistingFigureEnv(figureInput);
  assert.equal(figure.buildMultiFigureLatex(fig), figureInput);
  fig.entries[1].caption='b';
  assert.equal(figure.buildMultiFigureLatex(fig), figureInput.replace(text,'b'));
  const graphInput = drawing.replace('% diagram', mark+gap+'% diagram').replace('-1.230078', '-.' + (i+1) + '000');
  const pic = tikz.parseExistingTikz(graphInput);
  assert.equal(tikz.generateTikzSource(pic), graphInput);
  pic.points[0].x=2.5;
  assert.equal(tikz.generateTikzSource(pic), graphInput.replace('-.'+(i+1)+'000','2.5'));
}
console.log('Seed 92837, 180 metamorphic variations per module OK');

// Synthetic control events exercise the real TikZ handlers and cancellation.
// These are lifecycle checks, not WebView2 or physical-pointer coverage.
{
  const hooks = new Set(), bindings = new Set(), requests = [], waiting = [];
  const fake = () => ({style:{}, value:'', disabled:false, querySelectorAll:()=>[], replaceChildren(){}, addEventListener(){}});
  const widgets = new Map();
  const get = key => {
    if (!widgets.has(key)) widgets.set(key, fake());
    return widgets.get(key);
  };
  const oldWindow = globalThis.window;
  globalThis.window = {addEventListener(_, cb){hooks.add(cb);},removeEventListener(_, cb){hooks.delete(cb);}};
  Object.assign(modules.get(new URL('ui/dom',root).href), {
    mountModal({onClose}) {
      widgets.clear();
      let open = true;
      return { box:{...fake(),querySelector:get}, isOpen:()=>open, close(){open=false;onClose();} };
    },
    qs:(_,selector)=>get(selector), selectSegment(){}, escHtml:str=>str,
  });
  Object.assign(modules.get(new URL('bridge/nativeBridge',root).href), {bridge:{
    on(_,handler){bindings.add(handler);return ()=>bindings.delete(handler);},
    invoke(event, args) {
      assert.equal(event,'tex.compileSnippet');
      requests.push(args.texSource);
      return new Promise(resolve => waiting.push(resolve));
    },
  }});
  let applied = '', live = true;
  const open = raw => tikz.openTikzWorkbench({existingSource:raw, workDir:'',engine:'xelatex',current:()=>live,onApply:s=>applied=s});
  const tick = () => new Promise(resolve => setImmediate(resolve));
  try {
    open(drawing.replace('\\coordinate (A) at (-1.', '\\opaque\\coordinate (A) at (-1.'));
    assert.ok(get('#tk-src').readOnly);
    assert.equal(get('#tk-apply').style.display,'none');
    get('#tk-cancel').onclick();
    open(drawing);
    assert.equal(get('#tk-src').value,drawing);
    get('#tk-apply').onclick();
    assert.equal(applied,'');
    open(drawing);
    get('#tk-tab-source').onclick();
    const manual = drawing.replace('blue','red');
    get('#tk-src').value = manual;
    get('#tk-src').oninput();
    assert.ok(get('#tk-tab-canvas').disabled);
    get('#tk-tab-pdf').onclick();
    assert.equal(requests.length,1);
    assert.ok(requests[0].includes(manual));
    for(let i=0;i<40;i++){
      get('#tk-tab-source').onclick();
      get('#tk-tab-pdf').onclick();
    }
    assert.equal(requests.length,1);
    waiting.shift()({ok:false});
    await tick();
    assert.equal(requests.length,2);
    get('#tk-apply').onclick();
    assert.equal(applied,manual);
    waiting.shift()({ok:false});
    await tick();
    open(drawing);
    get('#tk-tab-source').onclick();
    get('#tk-src').value = manual.slice(0,-2);
    get('#tk-src').oninput();
    assert.ok(get('#tk-apply').disabled);
    get('#tk-src').value = drawing;
    get('#tk-src').oninput();
    assert.ok(!get('#tk-apply').disabled);
    live = false; applied = '';
    get('#tk-apply').onclick();
    assert.equal(applied,'');
    assert.ok(get('#tk-apply').disabled);
    get('#tk-cancel').onclick();
    assert.equal(hooks.size,0);
    assert.equal(bindings.size,0);
  } finally {
    if (oldWindow) globalThis.window = oldWindow;
    else delete globalThis.window;
  }
  console.log('Synthetic TikZ controls: 40 tab switches, 2 snippet jobs, manual edits retained, 0 live hooks');
}

if (process.argv.includes('--tex')) {
  const dir=mkdtempSync(join(tmpdir(),'texline-visual-'));
  const environment = {...process.env, TEXMFVAR:join(dir,'var'), TEXMFCONFIG:join(dir,'config')};
  mkdirSync(environment.TEXMFVAR); mkdirSync(environment.TEXMFCONFIG);
  console.log('Isolated TeX results:',dir);
  const document = (matrix, align, drawing, figure, cases) => tex`\pdfinfoomitdate=1
\pdftrailerid{}
\pdfsuppressptexinfo=15
\documentclass{article}
\usepackage{amsmath,graphicx,subcaption,tikz}
\usetikzlibrary{intersections}
\begin{document}
\[${matrix}\qquad ${cases}\]
${align}
${drawing}

${generated}
${figure}
\end{document}
`;
  const fields = [modulesUnderTest[0],modulesUnderTest[1],modulesUnderTest[7],modulesUnderTest[3],modulesUnderTest[2]];
  function run(name, source) {
    const file = resolve(dir, name+'.tex');
    writeFileSync(file, source);
    const cmd = spawnSync('pdflatex',['-no-shell-escape','-halt-on-error','-file-line-error','-interaction=nonstopmode','-synctex=1',name+'.tex'],
      {cwd:dir, env:environment, encoding:'utf8',timeout:45000,windowsHide:true});
    assert.equal(cmd.status,0,cmd.stdout?.slice(-1400));
    const text = spawnSync('pdftotext',['-layout',name+'.pdf','-'], {cwd:dir,env:environment,encoding:'utf8',windowsHide:true});
    assert.equal(text.status,0,text.stderr);
    const aux = readFileSync(resolve(dir,name+'.aux'),'utf8');
    for(const label of ['eq:s','eq:b','fig:a','fig:b','fig:both']) assert.ok(aux.includes('\\newlabel{'+label+'}'),label);
    const pdf = readFileSync(resolve(dir,name+'.pdf'));
    const digest = createHash('sha256').update(pdf).digest('hex');
    console.log(name,pdf.length,digest);
    return {aux:aux.split('\n').filter(l => l.startsWith('\\newlabel{')),digest,text:text.stdout};
  }
  const original = document(...fields.map(c=>c[1]));
  const roundtrip = document(...fields.map(([kind,raw])=>{
    if(kind==='Formula'){const p=formula.parseExistingFormulaEnv(raw);return formula.buildFormulaLatex(p.env,p.rows,true);}
    if(kind==='Figure')return figure.buildMultiFigureLatex(figure.parseExistingFigureEnv(raw));
    return tikz.generateTikzSource(tikz.parseExistingTikz(raw));
  }));
  assert.equal(roundtrip, original);
  const a = run('original',original);
  const b = run('roundtrip',roundtrip);
  assert.deepEqual(a,b);
  const c = run('edited',document(...fields.map(f => patch(f)[0])));
  assert.deepEqual(a.aux,c.aux); assert.notEqual(c.digest,a.digest);
  assert.match(a.text,/3\s+4/); assert.match(c.text,/8\s+4/);
  // pdfTeX may hyphenate the narrow subcaption across lines ("re-\nvised").
  assert.match(c.text.replace(/-\r?\n\s+/g,''),/Second panel\s+revised/);
  assert.match(a.text,/b\s*=\s*7/); assert.match(c.text,/b\s*=\s*9/);
  console.log('pdfLaTeX no-op SHA-256, five aux labels and edited PDF text OK');
}
