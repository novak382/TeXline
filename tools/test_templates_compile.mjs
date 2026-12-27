// Run in an isolated copy with TeX Live installed. Each project has its own output directory.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const built = await build({
  entryPoints: [fileURLToPath(new URL('../src/features/collaboration/templatesModal.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', platform: 'node', target: 'node22',
});
const tplMod = await import('data:text/javascript;base64,' + Buffer.from(built.outputFiles[0].contents).toString('base64'));
const root = fs.mkdtempSync(path.join(tmpdir(), 'texline-templates-'));
try {
  for (const lang of ['zh', 'en']) for (const template of tplMod.getBuiltinTemplates(lang)) {
    const cwd = path.join(root, lang, template.id);
    for (const f of template.files) {
      const target = path.join(cwd, f.relPath);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, f.content);
    }
    const job = path.parse(template.entryFile).name;
    const src = fs.readFileSync(path.join(cwd, template.entryFile), 'utf8');
    const engine = /^% !TEX program = (pdflatex|xelatex|lualatex)/.exec(src)[1];
    const options = { cwd, encoding: 'utf8', windowsHide: true, timeout: 90000 };
    const latex = () => execFileSync(engine, [
      '-no-shell-escape', '-halt-on-error', '-interaction=nonstopmode', '-file-line-error', template.entryFile,
    ], options);
    console.log('  Compiling', lang, template.id, engine);
    latex();
    if (/^\\bibliography\{/m.test(src)) {
      execFileSync('bibtex', [job], options);
      latex();
    }
    latex();
    const log = fs.readFileSync(path.join(cwd, job + '.log'), 'utf8');
    assert.doesNotMatch(log, /undefined (?:references|citations)|Missing character:|Overfull \\[hv]box/i);
    assert.ok(fs.statSync(path.join(cwd, job + '.pdf')).size > 0);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
console.log('PASS  All localized TeXline templates compiled with resolved references');
