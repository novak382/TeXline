import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { test } from 'node:test';
import ts from 'typescript';

const url = (path, imports = {}) => {
  const text = readFileSync(new URL('../src/features/' + path + '.ts', import.meta.url), 'utf8');
  let js = ts.transpileModule(text, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText;
  for (const [spec, target] of Object.entries(imports)) js = js.replaceAll(spec, target);
  return 'data:text/javascript;base64,' + Buffer.from(js).toString('base64');
};
const { parseExistingFigureEnv: parse, buildMultiFigureLatex: write, FigureEditError, isFigureSourceRange } =
  await import(url('visual/figureSource', { '../paperMap/texScan': url('paperMap/texScan') }));

const original = String.raw`
  \begin{figure*}[t]  % float
  \centering
  % \includegraphics[width=.2\linewidth]{unused}
  \begin{subfigure}[b]{0.7\linewidth}
    \includegraphics[width=\linewidth,trim = 1pt 0 2pt 0 ,clip,angle=0]{figures/a}
    \caption[Left]{Left \emph{panel} and $\alpha_1$} % caption
    \label{fig:left}
  \end{subfigure}\hfill
  \begin{subfigure}[t]{0.25\textwidth}
    \centering
    \includegraphics*[width=.95\linewidth]{figures/b.png}
    \caption{右图 \% 说明}
    \label{fig:right}
  \end{subfigure}
  \caption[Abbrev.]{Two panels \cite{smith}}
  \label{fig:both}
  \end{figure*}
`;
const single = String.raw`\begin{figure}[b]\includegraphics{assets/C.pdf}\end{figure}`;

test('the editor rejects figure-like code in comments, listings and macro definitions', () => {
  for (const prefix of ['% ', '\\begin{verbatim}\n', '\\begin{lstlisting}\n', '\\newcommand{\\example}{', '\\iffalse\n']) {
    assert.equal(isFigureSourceRange(prefix + single, prefix.length), false, prefix);
  }
  const prefix = '% Figure markup\n\\begin{document}\n';
  assert.equal(isFigureSourceRange(prefix + original, prefix.length), true);
  assert.equal(isFigureSourceRange(prefix + single, prefix.length), true);
});

test('unchanged legacy build call preserves all characters including CRLF and Unicode', () => {
  for (const raw of [original, original.replaceAll('\n','\r\n'), single,
      original.replaceAll('subfigure','minipage'),
      original.replace('\\hfill','\\\\[3pt]'),
      original.replace('0.7\\linewidth','\\dimexpr\\linewidth/2-1em\\relax'),
      original.replace('0.25\\textwidth','0.25\\textwidth % width\n').replace('% width\n','')]) {
    const p = parse(raw);
    assert.equal(p.readOnly, false);
    assert.equal(write(p), raw);
    const { entries, mainCaption, mainLabel } = p;
    assert.equal(write({ entries, mainCaption, mainLabel, columns: 2, uniformWidth: .48 }), raw);
  }
  const { entries } = parse(original);
  assert.deepEqual(entries.map(e => [e.width, e.label]), [['0.7\\linewidth','fig:left'], ['0.25\\textwidth','fig:right']]);
});

test('edits touch only the indicated fields, including nested captions, optional titles and labels', () => {
  const p = parse(original);
  p.entries[0].caption = 'Changed {panel}';
  assert.equal(write(p), original.replace('Left \\emph{panel} and $\\alpha_1$', 'Changed {panel}'));
  p.entries[1].width = '.225\\columnwidth';
  p.entries[1].label = 'fig:b';
  p.mainLabel = 'fig:new';
  p.mainCaption = 'A \\textbf{pair}';
  assert.equal(write(p), original
    .replace('Left \\emph{panel} and $\\alpha_1$', 'Changed {panel}')
    .replace('0.25\\textwidth', '.225\\columnwidth')
    .replace('fig:right', 'fig:b').replace('fig:both', 'fig:new')
    .replace('Two panels \\cite{smith}', p.mainCaption));
});

test('editing graphics options retains neighboring keys and wrappers', () => {
  const p = parse(original);
  p.entries[0].trim = '3mm 0 3mm 0';
  assert.equal(write(p), original.replace('1pt 0 2pt 0', p.entries[0].trim));
  p.entries[0].trim = '';
  assert.equal(write(p), original.replace(',trim = 1pt 0 2pt 0 ', ''));
  const f = parse(single);
  Object.assign(f.entries[0], { width: '.9\\linewidth', trim: '1 2 3 4' });
  assert.equal(write(f), single.replace('{assets', '[width=.9\\linewidth,trim=1 2 3 4,clip]{assets'));
  const alreadyClipped = parse(single.replace('{assets', '[angle=45,clip]{assets'));
  alreadyClipped.entries[0].trim = '2 4 6 8';
  assert.equal(write(alreadyClipped), single.replace('{assets','[angle=45,clip,trim=2 4 6 8]{assets'));
  f.mainCaption = 'New caption';
  f.mainLabel = 'fig:new';
  const r = parse(write(f));
  assert.equal(r.mainCaption, f.mainCaption);
  assert.equal(r.mainLabel, f.mainLabel);
});

test('reordering moves intact panels including individual labels and alignment', () => {
  const p = parse(original);
  const blocks = original.match(/\\begin\{subfigure\}[^]*?\\end\{subfigure\}/g);
  p.entries.reverse();
  assert.equal(write(p), original.replace(blocks[0], '@@').replace(blocks[1], blocks[0]).replace('@@', blocks[1]));
  p.entries.reverse();
  assert.equal(write(p), original);
  p.entries.push({ srcPath: 'figures/3.pdf', caption: 'Three', label: 'fig:three', trim: '', needsImport: false });
  assert.ok(write(p).includes('\\label{fig:three}'));
  p.entries.splice(1, 1);
  assert.deepEqual(parse(write(p)).entries.map(e => e.label), ['fig:left','fig:three']);
  p.reflowColumns = 1;
  assert.ok(write(p).includes('\\par\\medskip'));
});

test('bare images keep their enclosing float and do not acquire a subcaption dependency', () => {
  const p = parse(single);
  p.entries.push({ srcPath:'assets/D.pdf', caption:'', trim:'', needsImport:false });
  const next = write(p);
  assert.ok(!next.includes('subfigure'));
  assert.ok(next.startsWith(single.split('\\end')[0]));
  assert.equal(parse(next).entries[1].srcPath, 'assets/D.pdf');
  const middleLabel = original.replace('\\hfill','\\label{between}').replace('\\label{fig:both}', '');
  const blocked = parse(middleLabel);
  assert.equal(blocked.canReorder, false);
  blocked.entries.reverse();
  assert.throws(() => write(blocked), FigureEditError);
});

test('complex, ambiguous and incomplete figures are never reconstructed', () => {
  for (const raw of [
    '', 'raw', original + single, original.slice(0, -11),
    single.replace('graphics','graphics[trim=4,trim=3]'),
    single.replace('graphics','graphics[trim=4'),
    single.replace('includegraphics','custom'),
    original.replace('Left \\emph{panel}', 'Left \\label{nested}'),
    original.replace('Left \\emph{panel}', 'Left % comment\n panel'),
    original.replace('\\end{subfigure}', '\\includegraphics{other}\\end{subfigure}'),
    original.replace('\\hfill', '\\begin{tikzpicture}\\end{tikzpicture}'),
    original.replace('\\centering','\\ifdefined\\foo\\centering\\fi'),
    original.replace('\\centering', '\\newcommand{\\xx}{\\caption{Foo}}\\centering'),
    '\\begin{figure}' + 'x'.repeat(200000),
  ]) {
    const p = parse(raw);
    assert.equal(p.readOnly, true);
    assert.equal(write(p), raw);
    p.mainLabel = 'invalid:edit';
    assert.throws(() => write(p), FigureEditError);
  }
  const p = parse(original.replace('\\hfill', '\\hspace{4pt}% custom spacer'));
  assert.equal(p.readOnly, false);
  assert.equal(p.canReflow, false);
  p.entries.pop();
  assert.throws(() => write(p), FigureEditError);
  const q = parse(original);
  q.entries[0].caption = '}} \\label{injection}';
  assert.throws(() => write(q), FigureEditError);
  const r = parse(original);
  r.entries[0] = q.entries[0];
  assert.throws(() => write(r), FigureEditError);
});

test('generated source stays editable over repeated round trips', () => {
  const start = performance.now();
  for (let i = 0; i < 600; i++) {
    const n = i % 24 + 1;
    const entries = Array.from({length:n}, (_, j) => ({
      srcPath: 'img-' + j + '.png', caption: '第 ' + j + ' 图', label: 'fig:' + j, trim: '', needsImport: false,
    }));
    const tex = write({ entries, columns: i % 4 + 1, mainLabel: 'fig:layout', mainCaption: '总图' });
    const p = parse(tex);
    assert.equal(p.readOnly, false);
    assert.equal(write(p), tex);
    p.entries[n-1].caption = '最后一图';
    assert.equal(write(p), tex.replace(entries[n-1].caption, '最后一图'));
  }
  console.log('600 parses, round trips and single-caption edits (ms)', (performance.now()-start).toFixed(2));
});
