#!/usr/bin/env node
/**
 * Real End-to-End verification of `apple/companion/server.mjs` on Windows (or macOS/Linux):
 *   1. Unauthorized WebSocket & HTTP `/api/pdf` rejected with 401
 *   2. Path traversal outside `--root` blocked with explicit error / 403
 *   3. Authenticated WebSocket `app.init` + `file.write` (`__ABSENT__`) + SHA-256 conflict guard + `file.read`
 *   4. Real `pdflatex` compilation producing real `.pdf`, `.aux`, `.synctex.gz`
 *   5. `tex.readAuxLabels` returning real `\newlabel` entries
 *   6. `synctex.forward` and `synctex.inverse` round-trip on the compiled PDF
 *   7. HTTP `/api/pdf` full `%PDF-` payload + HTTP `206 Partial Content` Range slicing
 *   8. Editor payloads, stale saves, per-client events and failed build write-back
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { createCompanionServer, mapCompilePhase, parseLatexmkPhaseLine } from '../companion/server.mjs';

let passed = 0;
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  [PASS] ${name}`);
    });
}

class RpcWsClient {
  constructor(url) {
    this.url = url;
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.addEventListener('open', () => resolve(), { once: true });
      ws.addEventListener('error', (err) => reject(err), { once: true });
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (typeof msg.id === 'number' && this.pending.has(msg.id)) {
          const { resolve: res, reject: rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error));
          else res(msg.result);
        } else if (msg.event) {
          this.events.push(msg);
        }
      });
    });
  }

  call(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('RPC timeout: ' + method));
      }, 60000);
      this.pending.set(id, {
        resolve: result => { clearTimeout(timer); resolve(result); },
        reject: err => { clearTimeout(timer); reject(err); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    this.ws?.close();
  }
}

async function main() {
  const tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'TeXline 测试 + ')));
  const token = 'test-token-256bit-companion-verify';
  const srv = createCompanionServer({ host: '127.0.0.1', port: 0, token, root: tmpRoot });
  const info = await srv.start().catch(error => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    throw error;
  });
  const baseHttp = `http://127.0.0.1:${info.port}`;
  const baseWs = `ws://127.0.0.1:${info.port}/ws`;

  console.log(info.port ? `Running Companion E2E against ${baseHttp}` : 'Companion protocol test using in-memory streams');

  try {
    await check('v2.1 compile.phase mapping and latexmk inline phase parser match cross-platform schema', async () => {
      assert.deepEqual(mapCompilePhase('tex1', 'xelatex', 1), {
        compiling: true, phase: 'pass1', rawPhase: 'tex1', pass: 1, tool: 'xelatex', engine: 'xelatex',
      });
      assert.deepEqual(mapCompilePhase('bibtex', 'pdflatex', 1), {
        compiling: true, phase: 'bib', rawPhase: 'bibtex', pass: 1, tool: 'bibtex', engine: 'pdflatex',
      });
      assert.deepEqual(mapCompilePhase('biber', 'xelatex', 1), {
        compiling: true, phase: 'bib', rawPhase: 'biber', pass: 1, tool: 'biber', engine: 'xelatex',
      });
      assert.deepEqual(mapCompilePhase('tex2', 'pdflatex', 2), {
        compiling: true, phase: 'pass2', rawPhase: 'tex2', pass: 2, tool: 'pdflatex', engine: 'pdflatex',
      });
      assert.deepEqual(mapCompilePhase('sync', 'pdflatex', 3), {
        compiling: true, phase: 'sync', rawPhase: 'sync', pass: 3, tool: 'synctex', engine: 'pdflatex',
      });
      assert.deepEqual(parseLatexmkPhaseLine("Run number 2 of rule 'pdflatex'"), { rawPhase: 'tex2', pass: 2, bibTool: '' });
      assert.deepEqual(parseLatexmkPhaseLine("Run number 3 of rule 'xelatex'"), { rawPhase: 'tex3', pass: 3, bibTool: '' });
      assert.deepEqual(parseLatexmkPhaseLine("Running 'biber paper'"), { rawPhase: 'biber', pass: 1, bibTool: 'biber' });
      assert.deepEqual(parseLatexmkPhaseLine("Running 'bibtex paper'"), { rawPhase: 'bibtex', pass: 1, bibTool: 'bibtex' });
      assert.equal(parseLatexmkPhaseLine('Output written on paper.pdf (1 page).'), null);
    });

    await check('Health endpoint returns 200 OK', async () => {
      const r = await fetch(`${baseHttp}/api/health`);
      assert.equal(r.status, 200);
      const data = await r.json();
      assert.equal(data.ok, true);
    });

    await check('Safari bootstrap serves index and the bundled ES module', async () => {
      const page = await fetch(baseHttp + '/?platform=ipados');
      const entry = (await page.text()).match(/<script[^>]+src="([^"]+\.js)"/);
      assert.ok(entry);
      const script = await fetch(new URL(entry[1], baseHttp));
      assert.equal(script.status, 200);
      assert.match(script.headers.get('content-type'), /javascript/);
    });

    await check('Unauthorized HTTP /api/pdf rejected with 401', async () => {
      const r = await fetch(`${baseHttp}/api/pdf?path=paper.pdf&token=wrong`);
      assert.equal(r.status, 401);
    });

    await check('Unauthorized WebSocket handshake rejected', async () => {
      await assert.rejects(async () => {
        const bad = new RpcWsClient(`${baseWs}?token=wrong`);
        await bad.connect();
      });
    });

    const client = new RpcWsClient(`${baseWs}?token=${encodeURIComponent(token)}`);
    await client.connect();

    try {
      let texTools;
      await check('Authenticated app.init enforces single-window layout and reports TeX tools', async () => {
        const pkgVersion = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
        const init = await client.call('app.init');
        assert.equal(init.version, pkgVersion);
        await assert.rejects(client.call('ipad.control', { op: 'status' }), /Unsupported companion RPC/);
        assert.equal(init.workspaceRoot, tmpRoot);
        assert.equal(init.settings.windowLayoutMode, 'single');
        assert.equal(typeof init.texTools.pdflatex, 'boolean');
        texTools = init.texTools;
      });

      const texPath = path.join(tmpRoot, 'paper.tex');
      const sampleTex = [
        '\\documentclass{article}',
        '\\begin{document}',
        '\\section{Spectral Gap}\\label{sec:gap}',
        'Consider the non-backtracking bound:',
        '\\begin{equation}\\label{eq:ihara}',
        '\\det(I - u B) = (1 - u^2)^{m-n} \\det(I - u A + u^2(D - I)).',
        '\\end{equation}',
        'By Equation~\\ref{eq:ihara} in Section~\\ref{sec:gap}, the estimate holds.',
        '\\end{document}',
        '',
      ].join('\n');

      let firstSha = '';
      await check('file.write (__ABSENT__) + SHA-256 conflict rejection + file.read round-trip', async () => {
        const w1 = await client.call('file.write', { path: texPath, content: sampleTex, expectedSha256: '__ABSENT__' });
        assert.equal(w1.ok, true);
        assert.ok(w1.sha256 && w1.sha256.length === 64);
        firstSha = w1.sha256;

        // Writing again with __ABSENT__ must report conflict
        const wConflict1 = await client.call('file.write', { path: texPath, content: 'overwrite', expectedSha256: '__ABSENT__' });
        assert.equal(wConflict1.ok, false);
        assert.equal(wConflict1.conflict, true);

        // Writing with stale SHA must report conflict
        const wConflict2 = await client.call('file.write', { path: texPath, content: 'overwrite', expectedSha256: '0'.repeat(64) });
        assert.equal(wConflict2.ok, false);
        assert.equal(wConflict2.conflict, true);
        assert.equal(wConflict2.currentSha256, firstSha);

        const rd = await client.call('file.read', { path: texPath });
        assert.equal(rd.ok, true);
        assert.equal(rd.sha256, firstSha);
        assert.equal(rd.content, sampleTex);
      });

      await check('Path traversal outside workspace root is blocked on WS and HTTP', async () => {
        if (process.platform === 'win32') {
          for (const suffix of ['.', ':extra']) {
            await assert.rejects(() => client.call('file.write', { path: texPath + suffix, content:'no' }), /invalid Windows path/);
          }
          assert.equal(fs.readFileSync(texPath,'utf8'), sampleTex);
        }
        const outside = path.resolve(tmpRoot, '..', 'outside-secret.tex');
        await assert.rejects(() => client.call('file.read', { path: outside }), /outside workspace root/);
        const r = await fetch(`${baseHttp}/api/pdf?path=${encodeURIComponent(outside)}&token=${encodeURIComponent(token)}`);
        assert.equal(r.status, 403);
      });

      await check('project.listFiles discovers paper.tex cleanly', async () => {
        const list = await client.call('project.listFiles', { dir: tmpRoot });
        assert.ok(Array.isArray(list));
        assert.ok(list.some((e) => e.relPath === 'paper.tex'));
      });

      await check('Editor read/write metadata, UTF-8 BOM, stat order, deleted and unguarded revisions', async () => {
        const file = path.join(tmpRoot, '附录 + 1.tex');
        const wr = await client.call('file.write', { path: file, content: '中文', preserveBom: true, expectedSha256: '__ABSENT__' });
        assert.equal(wr.stat.size, 9);
        const rd = await client.call('file.read', { path: file });
        assert.equal(rd.content, '中文');
        assert.equal(rd.hasBom, true);
        assert.equal(rd.stat.mtimeMs, wr.stat.mtimeMs);
        const stats = await client.call('file.statMany', { paths: [file, 'missing.tex', file] });
        assert.deepEqual(stats.map(s => s.exists), [true, false, true]);
        assert.equal((await client.call('file.write', { path: file, content: 'no' })).conflict, true);
        fs.unlinkSync(file);
        assert.equal((await client.call('file.write', { path: file, content: 'no', expectedSha256: wr.sha256 })).conflict, true);
        assert.ok(!fs.existsSync(file));
        assert.ok(!fs.readdirSync(tmpRoot).some(f => f.startsWith('.texline-tmp-')));
      });

      await check('Project snippets, figures, exclusive copy and revision-checked JSON store', async () => {
        const relPath = 'research-annotations/sample.json';
        const payload = { relPath, data: { page: 1 }, expectedSha256: '__ABSENT__' };
        await client.call('store.writeJson', payload);
        const rd = await client.call('store.readJson', { relPath });
        assert.deepEqual(rd.data, payload.data);
        assert.equal(rd.sha256.length, 64);
        await assert.rejects(client.call('store.writeJson', payload), /conflict/);
        const fp = path.join(tmpRoot, '.texline-snippets.json');
        fs.writeFileSync(fp, '[]');
        assert.equal((await client.call('project.readLocalSnippets', { docDir: tmpRoot })).content, '[]');
        fs.writeFileSync(path.join(tmpRoot, 'fig.png'), 'test');
        assert.deepEqual((await client.call('project.listFigures', { docDir: tmpRoot })).files, ['fig.png']);
        const args = { srcPath: texPath, dstPath: path.join(tmpRoot, 'copy.tex') };
        assert.ok((await client.call('file.copy', args)).ok);
        assert.equal((await client.call('file.copy', args)).ok, false);
        await assert.rejects(client.call('tex.compile', { filePath: texPath, engine: 'unknown' }), /unsupported/);
      });

      await check('Watch subscriptions belong to their WebSocket', async () => {
        const peer = new RpcWsClient(baseWs + '?token=' + token);
        await peer.connect();
        try {
          await client.call('file.watch', { path: texPath });
          await peer.call('file.watch', { path: 'copy.tex' });
          const expectChange = async edit => {
            const start = client.events.length;
            edit();
            const changed = () => client.events.slice(start).some(e => e.event === 'file.externalChanged' && e.data.path === texPath);
            for (let i = 0; i < 40 && !changed(); i++) await new Promise(r => setTimeout(r, 50));
            assert.ok(changed(), 'missing file change event');
          };
          await expectChange(() => fs.writeFileSync(texPath, sampleTex + '% edited'));
          await expectChange(() => {
            fs.writeFileSync(texPath + '.tmp', sampleTex + '% replaced');
            fs.renameSync(texPath + '.tmp', texPath);
          });
          await expectChange(() => fs.writeFileSync(texPath, sampleTex));
          assert.ok(!peer.events.some(e => e.event === 'file.externalChanged'));
          await client.call('file.watch', { path: '' });
        } finally { peer.close(); }
      });

      await check('Reconnection refuses stale saves and restores the file watch', async () => {
        const other = new RpcWsClient(`${baseWs}?token=${encodeURIComponent(token)}`);
        await other.connect();
        try {
          const old = await other.call('file.read', { path: texPath });
          const updated = await client.call('file.write', { path: texPath, content: sampleTex + '% new', expectedSha256: old.sha256 });
          assert.equal(updated.ok, true);
          await other.call('file.watch', { path: texPath });
          const stale = await other.call('file.write', { path: texPath, content: 'draft', expectedSha256: old.sha256 });
          assert.equal(stale.conflict, true);
          assert.equal((await other.call('file.read', { path: texPath })).sha256, updated.sha256);
          assert.ok((await client.call('file.write', { path: texPath, content: sampleTex, expectedSha256: updated.sha256 })).ok);
          for (let i = 0; i < 40 && !other.events.length; i++) await new Promise(r => setTimeout(r, 50));
          assert.ok(other.events.some(e => e.event === 'file.externalChanged' && e.data.path === texPath));
        } finally { other.close(); }
      });

      await check('Removal archives individual files and refuses the workspace root', async () => {
        const removed = await client.call('file.delete', { path: 'copy.tex' });
        assert.equal(removed.trashed, true);
        assert.equal(fs.readFileSync(removed.archivedPath, 'utf8'), sampleTex);
        await assert.rejects(client.call('file.delete', { path: tmpRoot }), /workspace root/);
      });

      if (texTools.pdflatex) {
        let compiledPdf = '';
        await check('Real pdflatex tex.compile produces PDF + streams compile events', async () => {
          const res = await client.call('tex.compile', { filePath: texPath, projectDir: tmpRoot, engine: 'pdflatex', writeBack: true, isolateCache: false, includeSynctex: true });
          assert.equal(res.ok, true, `compile failed: ${res.log}`);
          assert.ok(res.pdfPath && fs.existsSync(res.pdfPath));
          assert.equal(res.started, true);
          assert.ok(res.passes >= 1);
          assert.ok(client.events.some(e => e.event === 'compile.state' && e.data.compiling === true && e.data.stage === 'pass1'));
          assert.equal(client.events.filter(e => e.event === 'compile.state').at(-1).data.compiling, false);
          const phases = client.events.filter(e => e.event === 'compile.phase').map(e => e.data.phase);
          assert.ok(phases.includes('pass1'), `missing pass1 compile.phase: ${JSON.stringify(phases)}`);
          assert.ok(phases.includes('sync'), `missing sync compile.phase: ${JSON.stringify(phases)}`);
          assert.ok(client.events.some(e => e.event === 'tex.auxUpdated' && Array.isArray(e.data.auxTexts) && e.data.auxTexts.join('\n').includes('\\newlabel{eq:ihara}')), 'missing tex.auxUpdated event after compile');
          const lastIdleIdx = client.events.findLastIndex(e => e.event === 'compile.state' && e.data.compiling === false);
          const lastDoneIdx = client.events.findLastIndex(e => e.event === 'compile.done');
          assert.ok(lastIdleIdx >= 0 && lastDoneIdx > lastIdleIdx, 'compile.state(false) should precede compile.done');
          assert.equal((await client.call('file.read', { path: texPath })).existingPdf, res.pdfPath);
          assert.ok(client.events.some((e) => e.event === 'compile.done'));
          compiledPdf = res.pdfPath;
          const screen = new RpcWsClient(`${baseWs}?token=${encodeURIComponent(token)}`);
          await screen.connect();
          try {
            const state = await screen.call('app.init', {display:true});
            assert.equal(state.role, 'pdf');
            assert.equal(state.activePdfPath, compiledPdf);
            assert.equal((await client.call('display.present',{path:compiledPdf})).displays,1);
            assert.equal((await client.call('display.forward',{path:compiledPdf,page:1,x:50,y:80})).delivered,1);
            await screen.call('window.editorInverseSync',{file:texPath,line:6});
            await screen.call('pdf.watch',{path:compiledPdf});
            assert.ok(screen.events.some(e=>e.event==='pdf.highlightSync'));
            const repeated = await client.call('tex.compile',{filePath:texPath,engine:'pdflatex',writeBack:true,includeSynctex:true});
            assert.ok(repeated.ok);
            for(let i=0;i<40 && !screen.events.some(e=>e.event==='pdf.externalChanged');i++) await new Promise(r=>setTimeout(r,80));
            assert.ok(screen.events.some(e=>e.event==='pdf.externalChanged'));
            assert.ok(screen.events.some(e=>e.event==='compile.phase' && e.data.phase==='pass1'));
            assert.ok(screen.events.some(e=>e.event==='compile.state' && e.data.compiling===false));
            assert.ok(!screen.events.some(e=>e.event==='tex.auxUpdated'));
            assert.ok(screen.events.filter(e=>e.event==='pdf.load' && e.data.pdfPath===compiledPdf).length>=2);
            assert.ok(client.events.some(e=>e.event==='editor.inverseSync' && e.data.line===6));
            assert.ok(!screen.events.some(e=>e.event==='compile.log'));
            console.log('PASS separate screen, repeat compile refresh, compile.phase, filesystem events, forward and inverse routing');
          } finally { screen.close(); }
        });

        await check('tex.readAuxLabels extracts real \\newlabel entries (sec:gap, eq:ihara)', async () => {
          const aux = await client.call('tex.readAuxLabels', { docDir: tmpRoot, pdfPath: compiledPdf });
          assert.equal(aux.ok, true);
          const joined = aux.auxTexts.join('\n');
          assert.ok(joined.includes('\\newlabel{sec:gap}'), 'missing sec:gap in aux');
          assert.ok(joined.includes('\\newlabel{eq:ihara}'), 'missing eq:ihara in aux');
        });

        await check('External .aux update forwards tex.auxUpdated over companion watch stream without polling', async () => {
          await client.call('file.watch', { path: texPath });
          const start = client.events.length;
          const directAux = path.join(tmpRoot, 'paper.aux');
          fs.writeFileSync(directAux, '\\relax\n\\newlabel{eq:external}{{9}{1}}\n', 'utf8');
          const gotAux = () => client.events.slice(start).some(
            e => e.event === 'tex.auxUpdated' && Array.isArray(e.data.auxTexts) && e.data.auxTexts.join('\n').includes('\\newlabel{eq:external}')
          );
          for (let i = 0; i < 40 && !gotAux(); i++) await new Promise(r => setTimeout(r, 50));
          assert.ok(gotAux(), 'missing tex.auxUpdated event on external .aux change');
          assert.ok(!client.events.slice(start).some(e => e.event === 'file.externalChanged'), 'aux write should not emit file.externalChanged for .tex');
          fs.rmSync(directAux, { force: true });
          await client.call('file.watch', { path: '' });
        });

        if (texTools.synctex) {
          await check('synctex.forward and synctex.inverse round-trip against real PDF', async () => {
            const fwd = await client.call('synctex.forward', { texPath, pdfPath: compiledPdf, line: 6, col: 0 });
            assert.equal(fwd.ok, true, `synctex forward failed: ${JSON.stringify(fwd)}`);
            assert.equal(fwd.page, 1);

            const inv = await client.call('synctex.inverse', { pdfPath: compiledPdf, page: fwd.page, x: fwd.x, y: fwd.y });
            assert.equal(inv.ok, true, `synctex inverse failed: ${JSON.stringify(inv)}`);
            assert.equal(path.resolve(inv.file).toLowerCase(), path.resolve(texPath).toLowerCase());
            assert.ok(inv.line >= 1 && inv.line <= 10 && inv.col >= 0);
          });
        }

        await check('HTTP /api/pdf serves valid %PDF- bytes and supports HTTP 206 Partial Content Range', async () => {
          const fullRes = await fetch(`${baseHttp}/api/pdf?path=${encodeURIComponent(compiledPdf)}&token=${encodeURIComponent(token)}`);
          assert.equal(fullRes.status, 200);
          assert.equal(fullRes.headers.get('content-type'), 'application/pdf');
          assert.equal(fullRes.headers.get('accept-ranges'), 'bytes');
          const direct = createCompanionServer({root:tmpRoot, initialFile:compiledPdf, port:0});
          const info = await direct.start();
          const reader = new RpcWsClient('ws://127.0.0.1:' + info.port + '/ws?token=' + info.token);
          try {
            await reader.connect();
            const state = await reader.call('app.init', {});
            assert.equal(state.initialFile, '');
            assert.equal(state.activePdfPath, compiledPdf);
          } finally { reader.close(); await direct.stop(); }
          console.log('PASS direct PDF entry without opening a source file');
          const fullBuf = Buffer.from(await fullRes.arrayBuffer());
          assert.equal(fullBuf.subarray(0, 5).toString('ascii'), '%PDF-');
          const sourceHash = createHash('sha256').update(fullBuf).digest('hex');
          const review = (file = compiledPdf, sha = sourceHash, auth = token, body = fullBuf) =>
            fetch(`${baseHttp}/api/review?path=${encodeURIComponent(file)}`, {
              method: 'POST', headers: { Authorization: 'Bearer ' + auth, 'Content-Type': 'application/pdf', 'X-TeXline-Source': sha }, body
            });
          assert.equal((await review(compiledPdf, sourceHash, 'bad')).status, 401);
          assert.equal((await review('../outside.pdf')).status, 403);
          assert.equal((await review(texPath)).status, 403);
          assert.equal((await review(compiledPdf, sourceHash, token, 'invalid')).status, 400);
          assert.equal((await review(compiledPdf, '0'.repeat(64))).status, 409);
          const invalidBody = await fetch(baseHttp + '/api/review?path=' + encodeURIComponent(compiledPdf), {
            method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/pdf',
              'X-TeXline-Source': sourceHash, 'X-TeXline-Content': '0'.repeat(64) }, body: fullBuf
          });
          assert.equal(invalidBody.status, 400);
          const upload = await review();
          assert.equal(upload.status, 201);
          const copy = await upload.json();
          assert.match(copy.name, /-review-[a-f0-9]{8}\.pdf$/);
          assert.equal(copy.sha256, sourceHash);
          assert.deepEqual(fs.readFileSync(path.join(tmpRoot, copy.name)), fullBuf);
          assert.deepEqual(fs.readFileSync(compiledPdf), fullBuf);
          console.log('PASS guarded review upload and unchanged original');
          const inbox = (name='本地 + article.pdf',hash=sourceHash,key=token,origin='') =>
            fetch(`${baseHttp}/api/review/inbox?name=${encodeURIComponent(name)}${origin}`, {
              method:'POST', headers:{Authorization: 'Bearer ' + key, 'Content-Type': 'application/pdf',
              'X-TeXline-Source':sourceHash, 'X-TeXline-Content':hash}, body:fullBuf
            });
          assert.equal((await inbox('bad.pdf',sourceHash,'bad')).status,401);
          assert.equal((await inbox('../outside.pdf')).status,400);
          assert.equal((await inbox('bad.pdf','0'.repeat(64))).status,400);
          assert.equal((await inbox('missing.pdf',sourceHash,token,'&path=missing.pdf')).status,409);
          const inboxDir=path.join(tmpRoot,'TeXline Reviews');
          assert.ok(!fs.existsSync(inboxDir));
          const first = await inbox();
          assert.equal(first.status,201);
          const savedName=(await first.json()).name;
          assert.match(savedName,/^本地 _ article-review-[0-9a-f]{20}\.pdf$/);
          assert.equal((await inbox()).status,200);
          const stored=path.join(inboxDir,savedName);
          assert.deepEqual(fs.readFileSync(stored), fullBuf);
          assert.deepEqual(fs.readdirSync(inboxDir),[savedName]);
          fs.writeFileSync(stored,'desktop change');
          assert.equal((await inbox()).status,409);
          assert.equal(fs.readFileSync(stored,'utf8'),'desktop change');
          {
            fs.renameSync(inboxDir, inboxDir+'-moved');
            fs.symlinkSync(inboxDir+'-moved', inboxDir, process.platform === 'win32' ? 'junction' : 'dir');
            assert.equal((await inbox('second.pdf')).status,403);
            fs.unlinkSync(inboxDir);
            fs.renameSync(inboxDir+'-moved',inboxDir);
          }
          console.log('PASS local inbox authentication, source conflict, digest, containment, retry and no replacement');

          const rangeRes = await fetch(`${baseHttp}/api/pdf?path=${encodeURIComponent(compiledPdf)}&token=${encodeURIComponent(token)}`, {
            headers: { Range: 'bytes=0-15' },
          });
          assert.equal(rangeRes.status, 206);
          assert.equal(rangeRes.headers.get('content-range'), `bytes 0-15/${fullBuf.length}`);
          const sliceBuf = Buffer.from(await rangeRes.arrayBuffer());
          assert.equal(sliceBuf.length, 16);
          const suffix = await fetch(baseHttp + '/api/pdf?path=paper.pdf', { headers: { Authorization: 'Bearer ' + token, Range: 'bytes=-10' } });
          assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), fullBuf.subarray(-10));
          assert.equal(sliceBuf.subarray(0, 5).toString('ascii'), '%PDF-');
        });
        await check('BibTeX reads the project bibliography from the isolated build directory', async () => {
          const filePath = path.join(tmpRoot, 'refs.tex');
          fs.writeFileSync(path.join(tmpRoot, 'refs.bib'), '@book{sample,author={A. Author},title={Sample},publisher={Press},year={2026}}');
          fs.writeFileSync(filePath, [
            '\\documentclass{article}', '\\begin{document}', 'Example~\\cite{sample}.',
            '\\bibliographystyle{plain}', '\\bibliography{refs}', '\\end{document}', '',
          ].join('\n'));
          const bibEventStart = client.events.length;
          const res = await client.call('tex.compile', { filePath, engine: 'pdflatex', writeBack: false });
          assert.ok(res.ok, res.log);
          if (!res.bibTool) {
            assert.match(res.log, /undefined/i);
            console.log('  [SKIP] BibTeX not found');
            return;
          }
          assert.equal(res.bibTool, 'bibtex');
          assert.equal(res.passes, 3);
          const bibPhases = client.events.slice(bibEventStart).filter(e => e.event === 'compile.phase').map(e => e.data.phase);
          assert.deepEqual(bibPhases, ['pass1', 'bib', 'pass2', 'pass2', 'sync']);
          assert.ok(!res.diagnostics.some(d => /undefined/i.test(d.message)));
          assert.match(fs.readFileSync(path.join(res.cacheDir, 'refs.bbl'), 'utf8'), /\\bibitem\{sample\}/);
          assert.ok(!fs.existsSync(path.join(tmpRoot, 'refs.aux')));
        });
        await check('Cache-only compilation, failed compilation and cache cleanup preserve the published PDF', async () => {
          const args = { filePath: texPath, engine: 'pdflatex' };
          const original = fs.readFileSync(compiledPdf);
          const sync = fs.readFileSync(path.join(tmpRoot, 'paper.synctex.gz'));
          fs.writeFileSync(texPath, sampleTex.replace('Gap', 'Other'));
          const local = await client.call('tex.compile', { ...args, writeBack: false });
          assert.ok(local.ok && !local.wroteBack && local.pdfPath === local.localPdfPath);
          fs.writeFileSync(texPath, sampleTex.replace('Gap', '\\undefinedTexlineCommand'));
          const failed = await client.call('tex.compile', args);
          assert.ok(!failed.ok && !failed.wroteBack && !failed.pdfPath);
          assert.ok((await client.call('tex.cleanCache', { docDir: tmpRoot })).ok);
          assert.ok(!fs.existsSync(local.pdfPath));
          assert.deepEqual(fs.readFileSync(compiledPdf), original);
          assert.deepEqual(fs.readFileSync(path.join(tmpRoot, 'paper.synctex.gz')), sync);
        });
      } else {
        console.log('  [SKIP] pdflatex not on PATH — skipped live TeX compile sub-checks');
      }
    } finally {
      client.close();
    }
  } finally {
    await srv.stop();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  console.log(`\nCompanion E2E complete: ${passed} checks passed`);
}

main().catch((err) => {
  console.error('Companion E2E FAILED:', err);
  process.exit(1);
});
