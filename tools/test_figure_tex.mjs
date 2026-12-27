// Run in an isolated copy with node tools/test_figure_tex.mjs
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const {outputFiles} = await build({
  entryPoints: ['src/features/visual/figureTex.ts'], platform: 'node',
  bundle: true, format: 'esm', write: false, external: ['*/pdfViewer', '*/pdfPreviewLens'],
});
const {figureJob} = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const pre = [
  '\\PassOptionsToPackage{table}{xcolor}', '\\documentclass[twocolumn]{article}',
  '\\usepackage{graphicx,subcaption}', '\\graphicspath{{figs/}}',
  '\\newcommand{\\ResearchCaption}{Data}', '',
].join('\n');
const raw = [
  '\\begin{figure*}[t]',
  '  \\begin{subfigure}{.7\\linewidth}\\includegraphics{a}\\caption{A}\\label{fig:a}\\end{subfigure}%',
  '  \\begin{subfigure}{.25\\linewidth}\\includegraphics{b}\\caption{B}\\label{fig:b}\\end{subfigure}',
  '  \\caption{\\ResearchCaption}\\label{fig:main}',
  '\\end{figure*}',
].join('\n');
const root = 'C:\\project\\main.tex', part = 'C:\\project\\data\\part.tex';
const ctx = {
  path: part, current: () => true, from: 1300,
  buffer: file => file === part ? '% !TEX root = ../main.tex\n% !TeX program = XeLaTeX\n' : file === root ? pre + '\\begin{document}\n' : undefined,
  profile: async () => null, engine: 'auto',
};
const actual = await figureJob(ctx, raw);
assert.equal(actual.preamble, pre);
assert.equal(actual.filePath, root);
assert.equal(actual.source, raw);
assert.equal(actual.engine, 'xelatex');

const withProfile = await figureJob({ ...ctx, profile: async () => ({rootPath: root, engine: 'pdflatex'}) }, raw);
assert.equal(withProfile.engine, 'pdflatex');
assert.equal(withProfile.filePath, root);
const zh = await figureJob({ ...ctx, engine: 'latexmk', path: root, buffer: () => '\\documentclass{ctexart}\n\\begin{document}' }, raw);
assert.equal(zh.engine, 'xelatex');
const prior = pre + '\\begin{document}\n' + raw + '\n%\\begin{figure}\\caption{Fake}\\end{figure}\n';
const single = await figureJob({ ...ctx, path: root, buffer: () => prior + raw, from: prior.length }, raw);
assert.equal(single.counters.figure, 1);
assert.equal(single.source, raw);
const prefix = pre + '\\begin{document}\n\\setcounter{figure}{4}\n\\begin{verbatim}\n' + raw + '\n\\end{verbatim}\n' + raw;
const explicit = await figureJob({ ...ctx, path: root, buffer: () => prefix, from: prefix.length }, raw);
assert.equal(explicit.counters.figure, 5);
const malformed = pre + '\\begin{document}\n' + '\\begin{figure}\n'.repeat(20000);
const incomplete = await figureJob({ ...ctx, path: root, buffer: () => malformed, from: malformed.length }, raw);
assert.equal(incomplete.counters.figure, undefined);
assert.equal(await figureJob({ ...ctx, current: () => false }, raw), undefined);
let valid = true;
assert.equal(await figureJob({ ...ctx, profile: async () => { valid = false; return null; }, current: () => valid }, raw), undefined);
for (const danger of ['\\openout', '\\directlua', '\\write18', '\\begin{filecontents}']) {
  assert.equal(await figureJob(ctx, raw.replace('\\ResearchCaption', danger)), undefined);
  assert.equal(await figureJob({ ...ctx, path: root, buffer: () => danger + '\n' + prior }, raw), undefined);
}
assert.equal(await figureJob({ ...ctx, path: root, buffer: () => 'Only content' }, raw), undefined);
await assert.rejects(figureJob({ ...ctx, buffer: () => '% !TEX root = //server/bad.tex' }, raw), /Unsafe root/);
console.log('Figure TeX snapshot, project profile, magic root, stale and unsafe requests OK');
