#!/usr/bin/env node
/**
 * Language-agnostic black-box RPC contract vector runner.
 *
 * Executes every vector in `protocol/contract_vectors.json` against:
 *   - Default: local in-process `apple/companion/server.mjs`
 *   - Optional: `--ws-url ws://127.0.0.1:<port>/ws?token=<tok> --root <dir>`
 *     to run the exact same contract vectors against Win32 native Winsock2 or
 *     macOS native Network.framework Companion servers.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanionServer } from '../apple/companion/server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'protocol/contract_vectors.json'), 'utf8'));

class WsRpcClient {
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
          if (msg.error) rej(new Error(String(msg.error)));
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
        reject(new Error(`RPC timeout: ${method}`));
      }, 45000);
      this.pending.set(id, {
        resolve: (r) => { clearTimeout(timer); resolve(r); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  waitForEvent(eventName, timeoutMs = 45000) {
    const existing = this.events.find((e) => e.event === eventName);
    if (existing) return Promise.resolve(existing.data);
    return new Promise((resolve, reject) => {
      const start = Date.now();
      const iv = setInterval(() => {
        const hit = this.events.find((e) => e.event === eventName);
        if (hit) { clearInterval(iv); resolve(hit.data); }
        else if (Date.now() - start > timeoutMs) { clearInterval(iv); reject(new Error(`Timeout waiting for event ${eventName}`)); }
      }, 50);
    });
  }
  close() { this.ws?.close(); }
}

function subst(obj, vars) {
  if (typeof obj === 'string') {
    let s = obj;
    for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{{${k}}}`, v);
    return s;
  }
  if (Array.isArray(obj)) return obj.map((x) => subst(x, vars));
  if (obj && typeof obj === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(obj)) out[k] = subst(v, vars);
    return out;
  }
  return obj;
}

function parseCliArgs() {
  const args = process.argv.slice(2);
  let wsUrl = '';
  let root = '';
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--ws-url' && args[i + 1]) wsUrl = args[++i];
    else if (args[i] === '--root' && args[i + 1]) root = args[++i];
  }
  return { wsUrl, root };
}

async function main() {
  const cli = parseCliArgs();
  let ownedServer = null;
  let tmpRoot = cli.root;
  let wsUrl = cli.wsUrl;

  if (!wsUrl) {
    tmpRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'texline-rpc-vectors-')));
    const token = 'contract-vector-token-0123456789abcdef';
    ownedServer = createCompanionServer({ host: '127.0.0.1', port: 0, token, root: tmpRoot });
    const info = await ownedServer.start();
    wsUrl = `ws://127.0.0.1:${info.port}/ws?token=${encodeURIComponent(token)}`;
  }

  const outsidePath = path.join(os.tmpdir(), 'texline-outside-forbidden.tex');
  const vars = { ROOT: tmpRoot, OUTSIDE_ABS: outsidePath };
  const client = new WsRpcClient(wsUrl);
  let passed = 0;
  const runVec = async (id, fn) => {
    await fn();
    passed++;
    console.log(`  [PASS] ${id}`);
  };

  console.log(`=== TeXline Black-Box RPC Contract Vectors (${spec.vectors.length} vectors) ===`);
  try {
    await client.connect();
    let sha1 = '';
    let sha2 = '';
    let texTools = {};

    for (const vec of spec.vectors) {
      if (vec.id === 'v1_app_init_version_and_workspace') {
        await runVec(vec.id, async () => {
          const res = await client.call(vec.method, subst(vec.params, vars));
          for (const k of vec.expect.requiredKeys) assert.ok(k in res, `Missing key ${k} in app.init`);
          if (vec.expect.versionMatchesPackageJson) {
            assert.equal(res.version, pkg.version, `app.init version ${res.version} !== package.json ${pkg.version}`);
          }
          texTools = res.texTools || {};
        });
      } else if (vec.id === 'v2_atomic_create_absent') {
        await runVec(vec.id, async () => {
          const res = await client.call(vec.method, subst(vec.params, vars));
          assert.equal(res.ok, vec.expect.ok);
          assert.equal(typeof res.sha256, 'string');
          assert.equal(res.sha256.length, vec.expect.sha256Length);
          sha1 = res.sha256;
        });
      } else if (vec.id === 'v3_absent_conflict_preserves_disk') {
        await runVec(vec.id, async () => {
          const p = subst(vec.params, vars);
          const before = fs.readFileSync(p.path, 'utf8');
          const res = await client.call(vec.method, p);
          assert.equal(res.ok, false);
          assert.equal(res.conflict, true);
          assert.equal(res.currentSha256, sha1);
          assert.equal(fs.readFileSync(p.path, 'utf8'), before, 'Disk content must remain intact on conflict');
        });
      } else if (vec.id === 'v4_cas_write_and_stale_rejection') {
        await runVec(vec.id, async () => {
          const step1 = vec.steps[0];
          const p1 = subst(step1.params, { ...vars, PREV_SHA: sha1 });
          const r1 = await client.call(step1.method, p1);
          assert.equal(r1.ok, true);
          assert.notEqual(r1.sha256, sha1);
          sha2 = r1.sha256;
          const afterGood = fs.readFileSync(p1.path, 'utf8');

          const step2 = vec.steps[1];
          const p2 = subst(step2.params, { ...vars, STALE_SHA: sha1 });
          const r2 = await client.call(step2.method, p2);
          assert.equal(r2.ok, false);
          assert.equal(r2.conflict, true);
          assert.equal(r2.currentSha256, sha2);
          assert.equal(fs.readFileSync(p2.path, 'utf8'), afterGood, 'Disk content must remain intact on stale CAS write');
        });
      } else if (vec.id === 'v5_path_traversal_refusal') {
        await runVec(vec.id, async () => {
          for (const c of vec.cases) {
            let rejected = false;
            try {
              const r = await client.call(c.method, subst(c.params, vars));
              if (r && r.ok === false) rejected = true;
            } catch {
              rejected = true;
            }
            assert.equal(rejected, true, `Path traversal case ${c.method} (${JSON.stringify(c.params)}) must be rejected`);
          }
          assert.equal(fs.existsSync(outsidePath), false, 'Outside file must never be created');
        });
      } else if (vec.id === 'v6_local_only_security_isolation') {
        await runVec(vec.id, async () => {
          for (const f of vec.forbiddenRemoteMethods) {
            let rejected = false;
            try {
              await client.call(f.method, subst(f.params, vars));
            } catch {
              rejected = true;
            }
            assert.equal(rejected, true, `Local-only RPC ${f.method} must be rejected on remote Companion`);
          }
          for (const stub of vec.disabledStubs) {
            const r = await client.call(stub.method, subst(stub.params, vars));
            assert.equal(r.ok, stub.expect.ok);
            assert.equal(r.exitCode, stub.expect.exitCode);
            assert.equal(r.stderr, stub.expect.stderr);
          }
        });
      } else if (vec.id === 'v7_compile_aux_synctex_semantics') {
        await runVec(vec.id, async () => {
          const texFile = subst(vec.texFile, vars);
          client.events.length = 0;
          const started = await client.call('tex.compile', {
            filePath: texFile,
            engine: vec.engine,
            isolateCache: true,
            enableSynctex: true,
          });
          assert.equal(started.started, true);
          const done = await client.waitForEvent('compile.done', 45000);
          const seenEvents = new Set(client.events.map((e) => e.event));
          for (const reqEv of vec.expect.requiredEvents) {
            assert.ok(seenEvents.has(reqEv), `Missing compile event ${reqEv}; saw ${[...seenEvents].join(', ')}`);
          }
          if (texTools.pdflatex) {
            assert.equal(done.ok, true, `pdflatex compile failed: ${done.log?.slice(-300)}`);
            assert.ok(done.pdfPath && fs.existsSync(done.pdfPath), 'Compiled PDF missing');
            const aux = await client.call('tex.readAuxLabels', { rootPath: texFile, isolateCache: true });
            assert.equal(aux.ok, true);
            assert.ok((aux.auxTexts || []).join('\n').includes(vec.expect.auxContainsLabel), 'Expected label in .aux');
            if (texTools.synctex) {
              const fwd = await client.call('synctex.forward', {
                texPath: texFile,
                pdfPath: done.pdfPath,
                line: vec.expect.synctexForwardLine,
                col: 0,
              });
              assert.equal(fwd.ok, true, `synctex.forward failed: ${JSON.stringify(fwd)}`);
              assert.ok(fwd.page >= 1);
              const inv = await client.call('synctex.inverse', {
                pdfPath: done.pdfPath,
                page: fwd.page,
                x: fwd.x,
                y: fwd.y,
                fallbackDocDir: tmpRoot,
              });
              assert.equal(inv.ok, true, `synctex.inverse failed: ${JSON.stringify(inv)}`);
              assert.ok(inv.line >= 1);
            }
          }
        });
      }
    }
    console.log(`\nSummary: PASS=${passed}/${spec.vectors.length} FAIL=0`);
  } finally {
    client.close();
    if (ownedServer) {
      await ownedServer.stop();
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }
}

main().catch((err) => {
  console.error('CONTRACT VECTORS FAILED:', err);
  process.exit(1);
});
