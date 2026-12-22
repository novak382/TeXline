#!/usr/bin/env node
/**
 * TeXline Desktop Remote Companion Server (zero external npm dependencies)
 * Runs on Windows, macOS, or Linux with Node.js 20+ to power:
 *   1. Native iPadOS TeXline Remote (`apple/iPadOS`) via authenticated WebSocket + HTTP `/api/pdf`
 *   2. Direct iPad Safari preview via built `dist/` served over LAN / Tailscale
 *
 * Usage:
 *   node apple/companion/server.mjs --root <workspaceDir> [--host 127.0.0.1] [--port 17921] [--token <secret>]
 */

import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_DIST_DIR = path.resolve(__dirname, '..', '..', 'dist');
const APP_VERSION = (() => {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf8'));
    if (typeof pkg?.version === 'string' && pkg.version.trim()) return pkg.version.trim();
  } catch {}
  return '0.0.0-dev';
})();

const WS_MAGIC = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.bcmap': 'application/octet-stream',
  '.pfb': 'application/octet-stream',
  '.pdf': 'application/pdf',
};

function sha256Hex(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function timingSafeTokenEqual(a, b) {
  if (!a || !b) return false;
  const ba = Buffer.from(String(a), 'utf8');
  const bb = Buffer.from(String(b), 'utf8');
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function extractAuthToken(req, urlObj) {
  const qp = urlObj.searchParams.get('token');
  if (qp) return qp;
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return '';
}

// ---------------------------------------------------------------------------
// Minimal RFC 6455 WebSocket Framing (text + ping/pong + close)
// ---------------------------------------------------------------------------

function encodeWsFrame(opcode, payloadBuf) {
  const len = payloadBuf.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payloadBuf]);
}

class WsClient {
  constructor(socket, onMessage, onClose) {
    this.socket = socket;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.fragmentChunks = [];
    this.fragmentBytes = 0;
    this.watches = new Map();

    socket.on('data', (chunk) => this.handleData(chunk));
    socket.on('close', () => this.markClosed());
    socket.on('error', () => this.markClosed());
  }

  markClosed() {
    if (this.closed) return;
    this.closed = true;
    for (const release of this.watches.values()) release();
    this.watches.clear();
    this.onClose(this);
  }

  sendJson(obj) {
    if (this.closed || this.socket.destroyed) return;
    const buf = Buffer.from(JSON.stringify(obj), 'utf8');
    this.socket.write(encodeWsFrame(0x1, buf));
  }

  close(code = 1000) {
    if (this.closed || this.socket.destroyed) return;
    const body = Buffer.alloc(2);
    body.writeUInt16BE(code, 0);
    this.socket.write(encodeWsFrame(0x8, body));
    this.socket.end();
    this.markClosed();
  }

  handleData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.buffer.length >= 2) {
      const b0 = this.buffer[0];
      const b1 = this.buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this.buffer.length < 4) return;
        payloadLen = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buffer.length < 10) return;
        payloadLen = Number(this.buffer.readBigUInt64BE(2));
        offset = 10;
      }

      if (!masked || (b0 & 0x70) || ![0, 1, 2, 8, 9, 10].includes(opcode)
          || (opcode >= 8 && (!fin || payloadLen > 125))
          || (opcode < 8 && (opcode === 0) !== Boolean(this.fragmentChunks.length))) return this.close(1002);
      if (payloadLen + this.fragmentBytes > 16 * 1024 * 1024 || this.fragmentChunks.length > 4096) return this.close(1009);
      const maskLen = 4;
      if (this.buffer.length < offset + maskLen + payloadLen) return;

      let payload = this.buffer.subarray(offset + maskLen, offset + maskLen + payloadLen);
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }

      this.buffer = this.buffer.subarray(offset + maskLen + payloadLen);

      if (opcode === 0x8) {
        this.close(1000);
        return;
      }
      if (opcode === 0x9) {
        this.socket.write(encodeWsFrame(0xA, payload));
        continue;
      }
      if (opcode === 0xA) continue;

      if (opcode === 0x1 || opcode === 0x2 || opcode === 0x0) {
        this.fragmentBytes += payload.length;
        this.fragmentChunks.push(payload);
        if (fin) {
          const full = Buffer.concat(this.fragmentChunks).toString('utf8');
          this.fragmentChunks = [];
          this.fragmentBytes = 0;
          this.onMessage(this, full);
        }
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Tool Probing & Workspace Guard
// ---------------------------------------------------------------------------

function commandExists(cmd) {
  if (process.platform === 'win32') {
    for (const entry of (process.env.PATH || '').split(path.delimiter)) {
      const dir = entry.replace(/^"|"$/g, '');
      if (!path.isAbsolute(dir)) continue;
      const exe = path.join(dir, cmd + '.exe');
      try { if (fs.statSync(exe).isFile()) return exe; } catch { /* unavailable PATH entry */ }
    }
    return '';
  }
  const probe = 'which';
  const res = spawnSync(probe, [cmd], { encoding: 'utf8', windowsHide: true });
  if (res.status === 0 && (res.stdout || '').trim()) {
    return res.stdout.trim().split(/\r?\n/)[0].trim();
  }
  return '';
}

function detectTexTools() {
  return {
    pdflatex: Boolean(commandExists('pdflatex')),
    xelatex: Boolean(commandExists('xelatex')),
    lualatex: Boolean(commandExists('lualatex')),
    latexmk: Boolean(commandExists('latexmk')),
    synctex: Boolean(commandExists('synctex')),
  };
}

function resolveRealRoot(dir) {
  const abs = path.resolve(dir);
  try {
    return fs.realpathSync(abs);
  } catch {
    return abs;
  }
}

function normalizeForPrefix(p) {
  const norm = path.resolve(p);
  return process.platform === 'win32' ? norm.toLowerCase() : norm;
}

function isInsideRoot(candidatePath, realRoot) {
  if (!candidatePath) return false;
  const resolved = path.resolve(candidatePath);
  let realCand = resolved;
  if (fs.existsSync(resolved)) {
    try {
      realCand = fs.realpathSync(resolved);
    } catch {
      return false;
    }
  } else {
    // Walk up to nearest existing parent so symlinks along parent directories cannot escape root.
    let probe = path.dirname(resolved);
    const tail = [path.basename(resolved)];
    while (probe && !fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      tail.unshift(path.basename(probe));
      probe = parent;
    }
    try {
      const realParent = fs.existsSync(probe) ? fs.realpathSync(probe) : probe;
      realCand = path.join(realParent, ...tail);
    } catch {
      return false;
    }
  }
  const rootCmp = normalizeForPrefix(realRoot);
  const candCmp = normalizeForPrefix(realCand);
  const sep = path.sep;
  return candCmp === rootCmp || candCmp.startsWith(rootCmp.endsWith(sep) ? rootCmp : rootCmp + sep);
}

// ---------------------------------------------------------------------------
// Compile Phase Mapping & latexmk Inline Line Parser (v2.1 Parity)
// ---------------------------------------------------------------------------

export function mapCompilePhase(rawPhase, engine = 'pdflatex', pass = 1) {
  const safeEngine = typeof engine === 'string' && engine ? engine : 'pdflatex';
  if (rawPhase === 'bibtex' || rawPhase === 'biber') {
    return {
      compiling: true,
      phase: 'bib',
      rawPhase,
      pass: Math.max(1, Number(pass) || 1),
      tool: rawPhase,
      engine: safeEngine,
    };
  }
  if (rawPhase === 'sync') {
    return {
      compiling: true,
      phase: 'sync',
      rawPhase: 'sync',
      pass: Math.max(1, Number(pass) || 1),
      tool: 'synctex',
      engine: safeEngine,
    };
  }
  const texMatch = /^tex(\d+)$/.exec(String(rawPhase || ''));
  if (texMatch) {
    const n = Math.max(1, Number(texMatch[1]) || Number(pass) || 1);
    return {
      compiling: true,
      phase: n <= 1 ? 'pass1' : 'pass2',
      rawPhase: `tex${Math.min(4, n)}`,
      pass: n,
      tool: safeEngine,
      engine: safeEngine,
    };
  }
  return {
    compiling: true,
    phase: 'pass1',
    rawPhase: 'tex1',
    pass: Math.max(1, Number(pass) || 1),
    tool: safeEngine,
    engine: safeEngine,
  };
}

export function parseLatexmkPhaseLine(line) {
  if (typeof line !== 'string' || !line) return null;
  const runMatch = /Run number\s+(\d+)\s+of rule\s+'([^']+)'/i.exec(line);
  if (runMatch) {
    const n = Math.max(1, Number(runMatch[1]) || 1);
    const rule = runMatch[2].toLowerCase();
    if (rule.includes('biber')) return { rawPhase: 'biber', pass: n, bibTool: 'biber' };
    if (rule.includes('bibtex')) return { rawPhase: 'bibtex', pass: n, bibTool: 'bibtex' };
    if (/(?:pdf|xe|lua)latex|^latex$/.test(rule)) {
      return { rawPhase: `tex${Math.min(4, n)}`, pass: n, bibTool: '' };
    }
  }
  const runningMatch = /Running\s+'(biber|bibtex)\b/i.exec(line);
  if (runningMatch) {
    const tool = runningMatch[1].toLowerCase();
    return { rawPhase: tool, pass: 1, bibTool: tool };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Companion Server Factory
// ---------------------------------------------------------------------------

export function createCompanionServer(options = {}) {
  const host = options.host || '127.0.0.1';
  const port = options.port ?? 17921;
  const token = options.token || crypto.randomBytes(24).toString('base64url');
  const workspaceRoot = fs.realpathSync(options.root || process.cwd());
  if (!fs.statSync(workspaceRoot).isDirectory()) throw new Error('workspace root must be a directory');
  const allowAnyPath = Boolean(options.allowAnyPath);
  const distDir = resolveRealRoot(options.distDir || DEFAULT_DIST_DIR);
  const initialFile = options.initialFile ? assertAllowedPath(options.initialFile) : '';

  const clients = new Set();
  let displayedPdf = '';
  let activeEditor = null;
  // The managed desktop display is a local sink, never a network RPC target.
  const desktop = options.onDisplay ? {
    display: true, close() {},
    sendJson({ event, data }) { options.onDisplay(event, data); },
  } : null;
  if (desktop) clients.add(desktop);
  function connectionChanged() {
    options.onConnections?.(clients.size - (desktop ? 1 : 0));
  }

  function showOnDesktop(pdf, owner) {
    const file = assertAllowedPath(pdf);
    if (path.extname(file).toLowerCase() !== '.pdf' || !fs.statSync(file, { throwIfNoEntry: false })?.isFile())
      throw new Error('missing PDF');
    displayedPdf = file;
    activeEditor = owner;
    for (const peer of clients) {
      if (peer.display && peer !== owner) peer.sendJson({event:'pdf.load',data:{pdfPath:file,title:path.basename(file)}});
    }
  }

  const stateDir = assertAllowedPath(path.join(workspaceRoot, '.texline-companion'));
  const settingsFile = assertAllowedPath(path.join(stateDir, 'settings.json'));
  let persistedSettings = {
    windowLayoutMode: 'single',
    singleWindowPdfVisible: true,
  };
  try {
    if (fs.existsSync(settingsFile)) {
      persistedSettings = { ...persistedSettings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
    }
  } catch { /* ignore */ }

  let activeCompileChild = null;
  let compileCancelled = false;
  let compileOwner = null;
  let preview;
  function stopPreview(release = true) {
    if (!preview) return;
    preview.child?.kill();
    preview.child = null;
    if (release) {
      for (const dir of preview.retained) fs.rmSync(dir, { recursive: true, force: true });
      preview = null;
    }
  }

  function assertAllowedPath(rawPath) {
    if (typeof rawPath !== 'string' || !rawPath) throw new Error('missing path');
    if (process.platform === 'win32' && (rawPath.slice(path.parse(rawPath).root.length).includes(':') ||
        /^(?:\\\\|\/\/)[?.][\\/]/.test(rawPath))) throw new Error('invalid Windows path');
    if (process.platform === 'win32' && rawPath.split(/[\\/]/).some(
      part => part !== '.' && part !== '..' && /[ .]$/.test(part))) throw new Error('invalid Windows path');
    const resolved = path.isAbsolute(rawPath) ? path.resolve(rawPath) : path.resolve(workspaceRoot, rawPath);
    if (!allowAnyPath && !isInsideRoot(resolved, workspaceRoot)) {
      throw new Error('path outside workspace root');
    }
    return resolved;
  }

  function mutablePath(rawPath) {
    const file = assertAllowedPath(rawPath);
    if (normalizeForPrefix(file) === normalizeForPrefix(workspaceRoot)) throw new Error('cannot modify workspace root');
    return file;
  }

  // Stage in the same directory. Check the disk revision after flushing, just before commit.
  function atomicWrite(file, bytes, expected = '') {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    const tmp = path.join(dir, '.texline-tmp-' + crypto.randomUUID());
    try {
      fs.writeFileSync(tmp, bytes, { flag: 'wx', flush: true });
      assertAllowedPath(file);
      if (expected && expected !== '__ABSENT__') {
        const current = fs.existsSync(file) ? sha256Hex(fs.readFileSync(file)) : '';
        if (current !== expected) return { ok: false, conflict: true, currentSha256: current };
      }
      if (expected === '__ABSENT__') {
        try { fs.linkSync(tmp, file); }
        catch (err) {
          if (err.code !== 'EEXIST') throw err;
          const current = fs.existsSync(file) ? sha256Hex(fs.readFileSync(file)) : '';
          return { ok: false, conflict: true, currentSha256: current };
        }
      } else {
        fs.renameSync(tmp, file);
      }
      const stat = { exists: true, size: bytes.length, mtimeMs: fs.statSync(file).mtimeMs };
      return { ok: true, path: file, sha256: sha256Hex(bytes), stat, ...stat };
    } finally {
      fs.rmSync(tmp, { force: true });
    }
  }

  function storePath(params) {
    const rel = params.relPath ?? (params.key ? params.key + '.json' : '');
    if (typeof rel !== 'string' || !/^(?:[\w.-]+\/)*[\w.-]+\.json$/.test(rel)
        || rel.split('/').some(part => /^\.+$/.test(part))) throw new Error('invalid store path');
    return assertAllowedPath(path.join(stateDir, 'store', rel));
  }

  function broadcastEvent(event, data) {
    for (const c of clients) {
      c.sendJson({ event, data });
    }
  }

  function runProcess(cmd, args, cwd, onChunk) {
    return new Promise((resolve) => {
      const env = { ...process.env };
      if (cmd === 'bibtex') {
        for (const key of ['BIBINPUTS', 'BSTINPUTS']) env[key] = path.dirname(cwd) + path.delimiter + (env[key] || '');
      }
      // Resolve by absolute PATH before entering a writable document folder.
      const executable = process.platform === 'win32' ? commandExists(cmd) : cmd;
      if (!executable) return resolve({ exitCode: 127, output: cmd + ' unavailable' });
      const child = spawn(executable, args, { cwd, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let combined = '';
      const syncOutput = cmd === 'synctex' ? [] : null;
      if (onChunk) activeCompileChild = child;
      child.stdout?.on('data', (d) => {
        if (syncOutput) { syncOutput.push(d); return; }
        const s = d.toString('utf8');
        combined += s;
        if (onChunk) onChunk(s);
      });
      child.stderr?.on('data', (d) => {
        const s = d.toString('utf8');
        combined += s;
        if (onChunk) onChunk(s);
      });
      child.on('error', (err) => {
        if (activeCompileChild === child) activeCompileChild = null;
        resolve({ exitCode: -1, output: combined + '\n' + err.message });
      });
      child.on('close', (code) => {
        if (activeCompileChild === child) activeCompileChild = null;
        if (syncOutput) {
          const bytes = Buffer.concat(syncOutput);
          combined = bytes.toString('utf8');
          // TeX Live on Windows may use the active ANSI code page for file names.
          // Accept a decoding only when it points to the requested PDF.
          if (process.platform === 'win32') {
            const pdf = args.at(-1).replace(/^\d+:[^:]+:[^:]+:/, '');
            for (const codec of ['utf-8', 'gb18030', 'big5', 'shift_jis', 'windows-1252']) {
              try {
                const output = new TextDecoder(codec, { fatal: true }).decode(bytes);
                const name = output.match(/^Output:(.+)$/m)?.[1].trim();
                if (name && normalizeForPrefix(path.resolve(cwd, name)) === normalizeForPrefix(pdf)) {
                  combined = output;
                  break;
                }
              } catch { /* try the next encoding */ }
            }
          }
        }
        resolve({ exitCode: code ?? -1, output: combined });
      });
    });
  }

  function parseDiagnostics(log, defaultFile) {
    const out = [];
    const errRe = /^\s*(.+?\.(?:tex|sty|cls|bib|bbl|aux)):(\d+):\s*(.+)$/;
    for (const line of log.split(/\r?\n/)) {
      if (out.length >= 80) break;
      const m = errRe.exec(line);
      if (m) {
        out.push({ file: m[1], line: Number(m[2]) || 1, severity: 'error', message: m[3] });
      } else if (line.includes('LaTeX Warning:')) {
        out.push({ file: defaultFile, line: 1, severity: 'warning', message: line.trim() });
      }
    }
    return out;
  }

  function readAuxLabelsData(params = {}) {
    const rootPath = params.rootPath ? assertAllowedPath(params.rootPath) : '';
    const pdfPath = params.pdfPath ? assertAllowedPath(params.pdfPath) : '';
    const docDir = params.docDir ? assertAllowedPath(params.docDir) : '';
    const ref = rootPath || pdfPath;
    if (!ref) return { ok: false, auxDir: '', auxTexts: [] };
    const stem = path.basename(ref, path.extname(ref));
    const candidates = [];
    const seenCandidates = new Set();
    const pushCandidate = (p) => {
      if (!p) return;
      const key = normalizeForPrefix(p);
      if (seenCandidates.has(key)) return;
      seenCandidates.add(key);
      candidates.push(p);
    };
    if (pdfPath) pushCandidate(path.join(path.dirname(pdfPath), `${stem}.aux`));
    if (docDir) {
      pushCandidate(path.join(docDir, '.texline-cache', `${stem}.aux`));
      pushCandidate(path.join(docDir, `${stem}.aux`));
    }
    if (rootPath) {
      pushCandidate(path.join(path.dirname(rootPath), '.texline-cache', `${stem}.aux`));
      pushCandidate(path.join(path.dirname(rootPath), `${stem}.aux`));
    }
    let best = '';
    let bestMtime = -1;
    for (const c of candidates) {
      if (!isInsideRoot(c, workspaceRoot) || !fs.existsSync(c)) continue;
      const st = fs.lstatSync(c);
      if (!st.isFile() || st.isSymbolicLink()) continue;
      if (st.mtimeMs >= bestMtime) {
        bestMtime = st.mtimeMs;
        best = c;
      }
    }
    if (!best) return { ok: false, auxDir: '', auxTexts: [] };

    const auxDir = fs.realpathSync(path.dirname(best));
    const visited = new Set();
    const auxTexts = [];
    let totalBytes = 0;
    const maxFiles = 24;
    const maxBytes = 2 * 1024 * 1024;

    function loadAux(fp, depth) {
      if (depth > 3 || visited.size >= maxFiles || totalBytes >= maxBytes) return;
      if (!fs.existsSync(fp)) return;
      const lst = fs.lstatSync(fp);
      if (!lst.isFile() || lst.isSymbolicLink()) return;
      const real = fs.realpathSync(fp);
      if (!isInsideRoot(real, auxDir)) return;
      const key = normalizeForPrefix(real);
      if (visited.has(key)) return;
      visited.add(key);
      if (totalBytes + lst.size > maxBytes || path.extname(real).toLowerCase() !== '.aux') return;
      const buf = fs.readFileSync(real);
      if (totalBytes + buf.length > maxBytes) return;
      totalBytes += buf.length;
      const text = buf.toString('utf8');
      auxTexts.push(text);
      const re = /\\@input\{([^}]+)\}/g;
      let m;
      while ((m = re.exec(text)) !== null) {
        const rel = m[1].trim();
        if (!rel || rel.includes('..') || path.isAbsolute(rel)) continue;
        loadAux(path.join(auxDir, rel), depth + 1);
      }
    }

    loadAux(best, 0);
    return { ok: auxTexts.length > 0, auxDir, auxTexts };
  }

  function emitAuxUpdate(targetClient, params, broadcastToEditors = false) {
    try {
      const aux = readAuxLabelsData(params);
      if (!aux.ok) return '';
      const sig = sha256Hex(Buffer.from(aux.auxTexts.join('\0'), 'utf8'));
      const payload = {
        rootPath: params.rootPath || '',
        pdfPath: params.pdfPath || '',
        auxDir: aux.auxDir,
        auxTexts: aux.auxTexts,
      };
      if (broadcastToEditors) {
        for (const peer of clients) {
          if (!peer.display) peer.sendJson({ event: 'tex.auxUpdated', data: payload });
        }
      } else if (targetClient && !targetClient.display) {
        targetClient.sendJson({ event: 'tex.auxUpdated', data: payload });
      }
      return sig;
    } catch {
      return '';
    }
  }

  function detectAutoEngine(requested, texPath) {
    if (requested && requested !== 'auto') return requested;
    try {
      const txt = fs.readFileSync(texPath, 'utf8');
      if (/\b(?:luatex|luatexja|luacode|directlua|lualatex)\b/.test(txt)) return 'lualatex';
      if (/\b(?:ctex\w*|xeCJK|fontspec)\b/.test(txt)) return 'xelatex';
    } catch { /* ignore */ }
    return 'pdflatex';
  }

  // -------------------------------------------------------------------------
  // RPC Implementations
  // -------------------------------------------------------------------------

  async function handleRpc(method, params = {}, client) {
    const emit = (event, data) => client.sendJson({ event, data });
    switch (method) {
      case 'app.init': {
        let initFile = initialFile;
        if (!initFile) {
          try {
            const firstTex = fs.readdirSync(workspaceRoot).find((n) => n.toLowerCase().endsWith('.tex'));
            if (firstTex) initFile = path.join(workspaceRoot, firstTex);
          } catch { /* ignore */ }
        }
        client.display = params.display === true;
        const direct = /\.pdf$/i.test(initFile);
        const candidate = client.display && displayedPdf ? displayedPdf : direct ? initFile : initFile.replace(/\.tex$/i, '.pdf');
        const ready = (client.display || direct) && /\.pdf$/i.test(candidate) &&
          fs.statSync(assertAllowedPath(candidate), { throwIfNoEntry: false })?.isFile();
        if (direct) initFile = '';
        return {
          version: APP_VERSION,
          role: client.display ? 'pdf' : 'editor',
          initialFile: initFile,
          rememberPairing: options.remember !== false,
          workspaceRoot,
          activePdfPath: ready ? candidate : '',
          activePdfTitle: ready ? path.basename(candidate) : 'PDF',
          maximized: true,
          fullscreen: false,
          dpiScale: 2,
          allowCapture: false,
          verifyDir: '',
          texTools: detectTexTools(),
          settings: { ...persistedSettings, windowLayoutMode: 'single' },
        };
      }

      case 'settings.save': {
        const patch = params.__patch || params.patch || params.settings || params;
        const next = { ...persistedSettings, ...patch, windowLayoutMode: 'single' };
        atomicWrite(assertAllowedPath(settingsFile), Buffer.from(JSON.stringify(next, null, 2)));
        persistedSettings = next;
        broadcastEvent('settings.updated', persistedSettings);
        return { ok: true };
      }

      case 'file.read': {
        const filePath = assertAllowedPath(params.path);
        const buf = fs.readFileSync(filePath);
        const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
        const content = new TextDecoder('utf-8', { fatal: true }).decode(buf);
        const pdf = path.join(path.dirname(filePath), path.parse(filePath).name + '.pdf');
        const st = fs.statSync(filePath);
        return {
          ok: true,
          path: filePath,
          content,
          sha256: sha256Hex(buf),
          hasBom,
          stat: { exists: true, size: buf.length, mtimeMs: st.mtimeMs },
          existingPdf: isInsideRoot(pdf, workspaceRoot) && fs.statSync(pdf, { throwIfNoEntry: false })?.isFile() ? pdf : '',
          size: buf.length,
          mtimeMs: st.mtimeMs,
        };
      }

      case 'file.write': {
        const filePath = mutablePath(params.path);
        if (typeof params.content !== 'string') throw new Error('missing content');
        const expectedSha = params.expectedSha256 || (/\.tex$/i.test(filePath) ? '__ABSENT__' : '');
        const hasBom = params.preserveBom ?? params.hasBom;
        return atomicWrite(filePath, Buffer.from((hasBom ? '\uFEFF' : '') + params.content), expectedSha);
      }

      case 'file.stat': {
        const filePath = assertAllowedPath(params.path);
        if (!fs.existsSync(filePath)) return { exists: false };
        const st = fs.statSync(filePath);
        return { exists: true, isDir: st.isDirectory(), mtimeMs: st.mtimeMs, size: st.size };
      }

      case 'file.statMany': {
        const paths = Array.isArray(params.paths) ? params.paths : [];
        if (paths.length > 96) throw new Error('invalid file metadata request');
        return paths.map(p => {
          try {
            const st = fs.statSync(assertAllowedPath(p));
            return { exists: true, isDir: st.isDirectory(), mtimeMs: st.mtimeMs, size: st.size };
          } catch {
            return { exists: false };
          }
        });
      }

      case 'file.create': {
        const filePath = assertAllowedPath(params.path);
        if (fs.existsSync(filePath)) return { ok: false, error: 'already exists' };
        if (params.isDir) {
          fs.mkdirSync(filePath, { recursive: true });
          return { ok: true, path: filePath };
        }
        return handleRpc('file.write', { path: filePath, content: params.content ?? '', expectedSha256: '__ABSENT__' });
      }

      case 'file.copy': {
        const src = assertAllowedPath(params.srcPath || params.src || params.from);
        const dst = mutablePath(params.dstPath || params.dst || params.to);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        if (fs.existsSync(dst)) return { ok: false, error: 'destination exists' };
        fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
        return { ok: true, path: dst };
      }

      case 'file.delete': {
        const filePath = mutablePath(params.path);
        if (!fs.lstatSync(filePath).isFile()) return { ok: false, error: 'only individual files can be removed' };
        const archive = assertAllowedPath(path.join(stateDir, 'trash', crypto.randomUUID(), path.basename(filePath)));
        fs.mkdirSync(path.dirname(archive), { recursive: true });
        fs.renameSync(filePath, archive);
        return { ok: true, trashed: true, archivedPath: archive };
      }

      case 'file.renameMove': {
        const from = mutablePath(params.from || params.oldPath);
        const to = mutablePath(params.to || params.newPath);
        if (fs.existsSync(to)) return { ok: false, error: 'destination exists' };
        fs.mkdirSync(path.dirname(to), { recursive: true });
        fs.renameSync(from, to);
        return { ok: true, path: to };
      }

      case 'file.isDropboxPath':
        return { isDropbox: false, isSync: false, provider: '', rootDir: '' };

      case 'file.listConflictCopies':
        return { ok: true, files: [] };

      case 'file.watch':
      case 'pdf.watch': {
        client.watches.get(method)?.();
        client.watches.delete(method);
        if (!params.path) return { ok: true };
        const target = mutablePath(params.path);
        const event = method === 'file.watch' ? 'file.externalChanged' : 'pdf.externalChanged';
        const targetDir = path.dirname(target);
        const targetStem = path.basename(target, path.extname(target));
        const auxFilename = `${targetStem}.aux`;
        const auxDirectPath = path.join(targetDir, auxFilename);
        const cacheDirPath = path.join(targetDir, '.texline-cache');
        const auxCachePath = path.join(cacheDirPath, auxFilename);
        const auxParams = method === 'file.watch'
          ? { rootPath: target, docDir: targetDir }
          : { pdfPath: target, docDir: targetDir };
        // A parent subscription catches atomic replacement and recreation.
        // macOS can also deliver file events via kqueue when FSEvents is unavailable.
        // FSEvents may deliver buffered changes from before subscription.
        // Compare inode and nanosecond timestamps only when notified.
        const revision = () => {
          try {
            const s = fs.lstatSync(target, { bigint: true });
            return [s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(':');
          } catch (err) { return err.code; }
        };
        const computeAuxSig = () => {
          try {
            const aux = readAuxLabelsData(auxParams);
            return aux.ok ? sha256Hex(Buffer.from(aux.auxTexts.join('\0'), 'utf8')) : '';
          } catch { return ''; }
        };
        let last = revision();
        let lastAuxSig = client.display ? '' : computeAuxSig();
        let parent, file, cacheWatcher, timer, auxTimer, closed = false;
        const notifyAux = () => {
          if (closed || client.display) return;
          clearTimeout(auxTimer);
          auxTimer = setTimeout(() => {
            if (closed || client.display) return;
            try {
              const aux = readAuxLabelsData(auxParams);
              if (!aux.ok) return;
              const sig = sha256Hex(Buffer.from(aux.auxTexts.join('\0'), 'utf8'));
              if (sig === lastAuxSig) return;
              lastAuxSig = sig;
              emit('tex.auxUpdated', {
                rootPath: auxParams.rootPath || '',
                pdfPath: auxParams.pdfPath || '',
                auxDir: aux.auxDir,
                auxTexts: aux.auxTexts,
              });
            } catch { /* ignore transient aux writes */ }
          }, 120);
        };
        const attachFile = () => {
          if (closed || file || process.platform !== 'darwin') return;
          try {
            assertAllowedPath(target);
            if (!fs.statSync(target, { throwIfNoEntry: false })?.isFile()) return;
            const current = fs.watch(target, type => {
              if (type === 'rename') {
                current.close();
                if (file === current) file = undefined;
              }
              notify();
            });
            file = current;
            current.on('error', () => {
              current.close();
              if (file === current) file = undefined;
            });
          } catch { /* A missing file can still be created or replaced later */ }
        };
        const attachCacheAuxWatch = () => {
          if (closed || cacheWatcher || client.display || method !== 'file.watch' || !/\.tex$/i.test(target)) return;
          try {
            const st = fs.lstatSync(cacheDirPath, { throwIfNoEntry: false });
            if (!st?.isDirectory() || st.isSymbolicLink() || !isInsideRoot(cacheDirPath, workspaceRoot)) return;
            const watcher = fs.watch(cacheDirPath, (_ev, filename) => {
              if (filename && normalizeForPrefix(path.join(cacheDirPath, filename.toString())).normalize()
                  !== normalizeForPrefix(auxCachePath).normalize()) return;
              notifyAux();
            });
            cacheWatcher = watcher;
            watcher.on('error', () => { watcher.close(); if (cacheWatcher === watcher) cacheWatcher = undefined; });
          } catch { /* optional cache watcher */ }
        };
        const notify = () => {
          if (closed) return;
          clearTimeout(timer);
          timer = setTimeout(() => {
            if (closed) return;
            const next = revision();
            if (next === last) return;
            last = next;
            file?.close();
            file = undefined;
            attachFile();
            emit(event, { path: target });
            if (method === 'pdf.watch') notifyAux();
          }, 120);
        };
        const release = () => {
          closed = true;
          clearTimeout(timer);
          clearTimeout(auxTimer);
          parent?.close();
          file?.close();
          cacheWatcher?.close();
        };
        attachFile();
        attachCacheAuxWatch();
        try {
          parent = fs.watch(targetDir, (_ev, filename) => {
            if (!filename) {
              notify();
              if (method === 'file.watch' && /\.tex$/i.test(target)) notifyAux();
              return;
            }
            const changed = normalizeForPrefix(path.join(targetDir, filename.toString())).normalize();
            if (changed === normalizeForPrefix(target).normalize()) {
              notify();
              return;
            }
            if (method === 'file.watch' && /\.tex$/i.test(target)) {
              if (changed === normalizeForPrefix(auxDirectPath).normalize()) {
                notifyAux();
              } else if (changed === normalizeForPrefix(cacheDirPath).normalize()) {
                attachCacheAuxWatch();
                notifyAux();
              }
            }
          });
          parent.on('error', () => { parent.close(); parent = undefined; });
        } catch (err) {
          if (!file) throw err;
        }
        client.watches.set(method, release);
        // Let libuv register kqueue before acknowledging the subscription.
        if (file) await new Promise(resolve => setImmediate(() => setImmediate(resolve)));
        return { ok: true };
      }

      case 'project.listFiles': {
        const dir = assertAllowedPath(params.docDir || params.rootDir || params.dir || workspaceRoot);
        const maxDepth = Math.max(1, Math.min(6, Number(params.maxDepth) || 4));
        const ignored = new Set(['.git', '.texline-cache', '.texline-companion', 'node_modules', '.DS_Store']);
        const entries = [];
        function walk(cur, relPrefix, depth) {
          if (depth > maxDepth || entries.length >= 500) return;
          const items = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
          for (const it of items) {
            if (entries.length >= 500) break;
            if (it.isSymbolicLink() || ignored.has(it.name)) continue;
            const full = path.join(cur, it.name);
            const rel = relPrefix ? `${relPrefix}/${it.name}` : it.name;
            entries.push({ name: it.name, relPath: rel, fullPath: full, isDir: it.isDirectory(), depth });
            if (it.isDirectory() && depth < maxDepth) walk(full, rel, depth + 1);
          }
        }
        walk(dir, '', 0);
        return entries;
      }

      case 'project.listFigures': {
        const dir = assertAllowedPath(params.docDir || params.rootDir || params.dir || workspaceRoot);
        const exts = new Set(['.png', '.jpg', '.jpeg', '.pdf', '.eps', '.svg', '.webp']);
        const figures = [];
        function walk(cur, relPrefix, depth) {
          if (depth > 5 || figures.length >= 250) return;
          for (const it of fs.readdirSync(cur, { withFileTypes: true })) {
            if (figures.length >= 250) break;
            if (it.isSymbolicLink() || it.name === '.git' || it.name === '.texline-cache' || it.name === '.texline-companion') continue;
            const full = path.join(cur, it.name);
            const rel = relPrefix ? `${relPrefix}/${it.name}` : it.name;
            if (it.isDirectory()) walk(full, rel, depth + 1);
            else if (exts.has(path.extname(it.name).toLowerCase())) {
              figures.push({ name: it.name, relPath: rel, fullPath: full });
            }
          }
        }
        walk(dir, '', 0);
        return { ok: true, files: figures.map(f => f.relPath) };
      }

      case 'project.readLocalSnippets': {
        const dir = assertAllowedPath(params.docDir || params.rootDir || params.dir || workspaceRoot);
        const fp = assertAllowedPath(path.join(dir, '.texline-snippets.json'));
        const st = fs.lstatSync(fp, { throwIfNoEntry: false });
        if (!st) return { ok: true, exists: false, content: '' };
        if (!st.isFile() || st.size > 512 * 1024) return { ok: false, exists: true };
        return { ok: true, exists: true, content: new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(fp)) };
      }

      case 'store.readJson': {
        const fp = storePath(params);
        if (!fs.existsSync(fp)) return { ok: true, exists: false, status: 'missing', data: null };
        const buf = fs.readFileSync(fp);
        try {
          return { ok: true, exists: true, status: 'ok', sha256: sha256Hex(buf), data: JSON.parse(buf.toString('utf8')) };
        } catch {
          return { ok: false, exists: true, status: 'parse_error', data: null };
        }
      }

      case 'store.writeJson': {
        const bytes = Buffer.from(JSON.stringify(params.data ?? params.value ?? {}));
        const result = atomicWrite(storePath(params), bytes, params.expectedSha256);
        if (result.conflict) throw new Error('store revision conflict');
        return result;
      }

      case 'tex.diagnoseEnv':
        return {
          ok: true, platform: process.platform, texTools: detectTexTools(), workspaceRoot,
          tools: ['pdflatex', 'xelatex', 'lualatex', 'latexmk', 'bibtex', 'biber', 'synctex'].map(name => {
            const file = commandExists(name);
            return { name, found: Boolean(file), path: file, version: '' };
          }),
        };

      case 'tex.preview.prepare': {
        if (compileOwner || client.display || (preview && preview.owner !== client)) return { ok: false };
        const root = mutablePath(params.filePath);
        const { preamble, generation, slides } = params;
        if (!/\.tex$/i.test(root) || !fs.statSync(root).isFile() || typeof preamble !== 'string' ||
            !preamble || preamble.length > 524288 || !Number.isSafeInteger(generation)) return { ok: false };
        const engine = detectAutoEngine(params.engine, root);
        if (!['pdflatex', 'xelatex', 'lualatex'].includes(engine)) return { ok: false };
        const exe = commandExists(engine);
        if (!exe) return { ok: false };
        const hash = sha256Hex(Buffer.from(['v22', exe, preamble].join('\0')));
        if (preview?.hash !== hash || preview?.root !== root || preview?.generation !== generation) {
          stopPreview();
          preview = { owner: client, root, preamble, slides, generation, hash, exe, retained: [], revision: -1 };
        }
        const info = { ok: true, preambleHash: hash, generation, ready: false };
        emit('tex.preview.ready', info);
        return info;
      }
      case 'tex.preview.cancel':
      case 'tex.preview.release':
        if (preview?.owner === client) stopPreview(method.endsWith('release'));
        return { ok: true };

      case 'tex.preview.request': {
        const ctx = preview;
        const { generation, revision, preambleHash, source } = params;
        if (compileOwner || !ctx || ctx.owner !== client || generation !== ctx.generation || preambleHash !== ctx.hash ||
            !Number.isSafeInteger(revision) || revision <= ctx.revision || typeof source !== 'string' ||
            !source || source.length > 262144) return { ok: false };
        stopPreview(false);
        ctx.revision = revision;
        const parent = path.dirname(ctx.root);
        const dir = mutablePath(path.join(parent, '.texline-cache', 'v22', 'previews', crypto.randomUUID()));
        fs.mkdirSync(dir, { recursive: true });
        let body = ctx.slides ? '\\begin{frame}\n$x^2$\n\\end{frame}\n' : '\\pagestyle{empty}$x^2$\n';
        body += '\\clearpage\n';
        for (const [name, value] of Object.entries(params.counters || {})) {
          if (/^[a-zA-Z]{1,32}$/.test(name) && Number.isInteger(value) && value >= 0 && value < 10000000)
            body += '\\ifcsname c@' + name + '\\endcsname\\setcounter{' + name + '}{' + value + '}\\fi\n';
        }
        fs.writeFileSync(path.join(dir, 'driver.tex'), ctx.preamble + '\n\\begin{document}\n' + body +
          source + '\n\\par\\clearpage\n\\end{document}\n', { flag: 'wx' });
        const start = Date.now();
        const child = spawn(ctx.exe, ['-no-shell-escape', '-interaction=nonstopmode', '-halt-on-error', '-synctex=0', 'driver.tex'],
          { cwd: dir, env: { ...process.env, openout_any: 'p', TEXINPUTS: ['.', parent, ''].join(path.delimiter) },
            windowsHide: true, stdio: 'ignore' });
        ctx.child = child;
        const timer = setTimeout(() => child.kill(), 15000);
        child.on('error', () => {}); // close follows both spawn errors and normal termination
        child.once('close', code => {
          clearTimeout(timer);
          const dispose = () => fs.rmSync(dir, { recursive: true, force: true });
          if (preview !== ctx || child !== ctx.child) return dispose();
          ctx.child = null;
          const pdfPath = path.join(dir, 'driver.pdf');
          let ok = false;
          try {
            const pdf = fs.readFileSync(assertAllowedPath(pdfPath));
            ok = code === 0 && pdf.subarray(0, 5).toString() === '%PDF-' && pdf.subarray(-64).includes('%%EOF');
          } catch { /* no complete PDF */ }
          if (ok) {
            ctx.retained.push(dir);
            if (ctx.retained.length > 32) fs.rmSync(ctx.retained.shift(), { recursive: true, force: true });
          } else dispose();
          emit('tex.preview.done', { generation, revision, preambleHash, outcome: ok ? 'ok' : 'miss',
            pdfPath: ok ? pdfPath : '', previewPage: 2, readyHit: false, workerReadyMs: 0,
            executionMs: Date.now() - start, finalTailMs: 0 });
        });
        return { ok: true };
      }

      case 'tex.stop': {
        if (compileOwner !== client) return { ok: false };
        compileCancelled = true;
        if (activeCompileChild) {
          try { activeCompileChild.kill('SIGTERM'); } catch { /* ignore */ }
        }
        return { ok: true };
      }

      case 'tex.cleanCache': {
        if (compileOwner) return { ok: false, error: 'compile in progress' };
        const dir = params.docDir ? assertAllowedPath(params.docDir) : path.dirname(mutablePath(params.rootPath || params.path));
        const cacheDir = mutablePath(path.join(dir, '.texline-cache'));
        if (fs.lstatSync(cacheDir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('invalid cache directory');
        fs.rmSync(cacheDir, { recursive: true, force: true });
        return { ok: true, removed: [cacheDir] };
      }

      case 'tex.compile': {
        if (compileOwner) return { started: false };
        const rootPath = mutablePath(params.filePath || params.rootPath || params.path);
        const docDir = path.dirname(rootPath);
        const fileName = path.basename(rootPath);
        const stem = path.parse(fileName).name;
        if (!/\.tex$/i.test(fileName) || /^[-\\]/.test(fileName) || !fs.statSync(rootPath).isFile()) throw new Error('invalid TeX file');
        if (params.projectDir && !isInsideRoot(rootPath, fs.realpathSync(assertAllowedPath(params.projectDir)))) {
          throw new Error('profile root escapes project directory');
        }
        const engine = detectAutoEngine(params.engine || 'auto', rootPath);
        if (!['pdflatex', 'xelatex', 'lualatex', 'latexmk'].includes(engine)) throw new Error('unsupported TeX engine');
        const cacheDir = mutablePath(path.join(docDir, '.texline-cache'));
        if (fs.lstatSync(cacheDir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('invalid cache directory');
        fs.mkdirSync(cacheDir, { recursive: true });
        const startMs = Date.now();
        compileCancelled = false;
        stopPreview();
        compileOwner = client;
        let emittedIdle = false;
        const emitCompilePeers = (evName, payload) => {
          emit(evName, payload);
          for (const peer of clients) {
            if (peer.display && peer !== client) peer.sendJson({ event: evName, data: payload });
          }
        };
        const emitIdleState = () => {
          if (emittedIdle) return;
          emittedIdle = true;
          emitCompilePeers('compile.state', { compiling: false });
        };
        try {
          let lastEmittedPhaseKey = '';
          const phase = (name, passNum = 1) => {
            const info = mapCompilePhase(name, engine, passNum);
            const key = `${info.rawPhase}:${info.pass}`;
            if (key === lastEmittedPhaseKey) return;
            lastEmittedPhaseKey = key;
            emitCompilePeers('compile.state', {
              compiling: true,
              phase: info.rawPhase,
              stage: info.phase,
              pass: info.pass,
              tool: info.tool,
              engine,
              rootPath,
            });
            emitCompilePeers('compile.phase', {
              ...info,
              rootPath,
            });
          };
          phase('tex1', 1);

          if (!commandExists(engine)) {
            const done = {
              ok: false, cancelled: false, exitCode: 127, durationMs: 0,
              engine, rootPath, pdfPath: '', log: `TeX engine not found: ${engine}`,
              diagnostics: [], passes: 0, bibTool: '', cacheDir,
            };
            emitIdleState();
            emit('compile.done', done);
            return { started: true, ...done };
          }

          let combinedLog = '', finalLog = '';
          let exitCode = 0;
          let passes = 0;
          let bibTool = '';
          let latexmkRemainder = '';
          const onChunk = (chunk) => {
            emit('compile.log', { chunk });
            if (engine === 'latexmk' && chunk) {
              const parts = (latexmkRemainder + chunk).split(/\r?\n/);
              latexmkRemainder = parts.pop() || '';
              for (const line of parts) {
                const parsed = parseLatexmkPhaseLine(line);
                if (!parsed) continue;
                if (parsed.bibTool) bibTool = parsed.bibTool;
                if (parsed.rawPhase.startsWith('tex')) passes = Math.max(passes, parsed.pass);
                phase(parsed.rawPhase, parsed.pass);
              }
            }
          };

          const baseArgs = ['-no-shell-escape', '-synctex=1', '-interaction=nonstopmode', '-file-line-error', `-output-directory=${cacheDir}`, fileName];
          if (engine === 'latexmk') {
            const r = await runProcess('latexmk', ['-norc', '-pdf', '-no-shell-escape', '-synctex=1', '-interaction=nonstopmode', '-file-line-error', `-outdir=${cacheDir}`, fileName], docDir, onChunk);
            if (latexmkRemainder) {
              const parsed = parseLatexmkPhaseLine(latexmkRemainder);
              if (parsed) {
                if (parsed.bibTool) bibTool = parsed.bibTool;
                if (parsed.rawPhase.startsWith('tex')) passes = Math.max(passes, parsed.pass);
                phase(parsed.rawPhase, parsed.pass);
              }
            }
            finalLog = r.output; combinedLog += finalLog;
            exitCode = r.exitCode;
            passes = Math.max(1, passes);
          } else {
            const r1 = await runProcess(engine, baseArgs, docDir, onChunk);
            finalLog = r1.output; combinedLog += finalLog;
            exitCode = r1.exitCode;
            passes = 1;

            const auxPath = assertAllowedPath(path.join(cacheDir, stem + '.aux'));
            const bcfPath = path.join(cacheDir, `${stem}.bcf`);
            const auxText = fs.existsSync(auxPath) ? fs.readFileSync(auxPath, 'utf8') : '';

            if (exitCode === 0 && !compileCancelled) {
              if (fs.existsSync(bcfPath) && commandExists('biber')) {
                bibTool = 'biber';
                phase(bibTool, 1);
                const br = await runProcess('biber', ['--input-directory', cacheDir, '--output-directory', cacheDir, stem], docDir, onChunk);
                finalLog = br.output; combinedLog += finalLog;
                exitCode = br.exitCode;
              } else if (auxText.includes('\\bibdata{') && commandExists('bibtex')) {
                bibTool = 'bibtex';
                phase(bibTool, 1);
                const br = await runProcess('bibtex', [stem], cacheDir, onChunk);
                finalLog = br.output; combinedLog += finalLog;
                exitCode = br.exitCode;
              }
              const needsRerun = Boolean(bibTool)
                || r1.output.includes('Rerun to get cross-references right')
                || r1.output.includes('Label(s) may have changed');
              if (needsRerun && exitCode === 0 && !compileCancelled) {
                phase('tex2', 2);
                const r2 = await runProcess(engine, baseArgs, docDir, onChunk);
                finalLog = r2.output; combinedLog += finalLog;
                exitCode = r2.exitCode;
                passes += 1;
                if (exitCode === 0 && !compileCancelled && (bibTool || r2.output.includes('Rerun to get cross-references right'))) {
                  phase('tex3', 3);
                  const r3 = await runProcess(engine, baseArgs, docDir, onChunk);
                  finalLog = r3.output; combinedLog += finalLog;
                  exitCode = r3.exitCode;
                  passes += 1;
                }
              }
            }
          }

          const cachePdf = assertAllowedPath(path.join(cacheDir, stem + '.pdf'));
          const outPdf = mutablePath(path.join(docDir, stem + '.pdf'));
          let activePdf = '';
          if (!compileCancelled && exitCode === 0 && fs.existsSync(cachePdf) && !combinedLog.includes('No pages of output.')) {
            phase('sync', Math.max(1, passes));
            activePdf = cachePdf;
            if (params.writeBack ?? !params.isolateCache) {
              atomicWrite(outPdf, fs.readFileSync(cachePdf));
              activePdf = outPdf;
              const cacheSync = assertAllowedPath(path.join(cacheDir, stem + '.synctex.gz'));
              if ((params.includeSynctex ?? true) && fs.existsSync(cacheSync)) {
                atomicWrite(mutablePath(path.join(docDir, stem + '.synctex.gz')), fs.readFileSync(cacheSync));
              }
            }
          }

          const done = {
            ok: !compileCancelled && exitCode === 0 && Boolean(activePdf),
            cancelled: compileCancelled,
            exitCode,
            durationMs: Date.now() - startMs,
            engine,
            rootPath,
            pdfPath: activePdf,
            localPdfPath: cachePdf,
            syncPdfPath: outPdf,
            cacheDir,
            wroteBack: activePdf === outPdf,
            log: combinedLog,
            diagnostics: parseDiagnostics(finalLog, rootPath),
            passes,
            bibTool,
          };
          if (done.ok && activePdf) showOnDesktop(activePdf, client);
          emitIdleState();
          emit('compile.done', done);
          if (done.ok) {
            emitAuxUpdate(client, { rootPath, pdfPath: activePdf, docDir }, true);
          }
          return { started: true, ...done };
        } finally {
          compileOwner = null;
          emitIdleState();
        }
      }

      case 'tex.readAuxLabels':
        return readAuxLabelsData(params);

      case 'synctex.forward': {
        const texPath = assertAllowedPath(params.texPath || params.file);
        const pdfPath = assertAllowedPath(params.pdfPath);
        const line = Math.max(1, Number(params.line) || 1);
        const col = Math.max(0, Number(params.col) || 0);
        if (!commandExists('synctex')) return { ok: false, error: 'synctex not found' };
        const res = await runProcess('synctex', ['view', '-i', `${line}:${col}:${texPath}`, '-o', pdfPath], path.dirname(pdfPath));
        let page = 0, x = 0, y = 0, w = 0, h = 0;
        for (const raw of res.output.split(/\r?\n/)) {
          const s = raw.trim();
          if (s.startsWith('Page:') && !page) page = Number(s.slice(5).trim()) || 0;
          else if (s.startsWith('h:') && !x) x = Number(s.slice(2).trim()) || 0;
          else if (s.startsWith('v:') && !y) y = Number(s.slice(2).trim()) || 0;
          else if (s.startsWith('W:') && !w) w = Number(s.slice(2).trim()) || 0;
          else if (s.startsWith('H:') && !h) h = Number(s.slice(2).trim()) || 0;
        }
        return page > 0 ? { ok: true, page, x, y, w, h } : { ok: false, error: 'no synctex match' };
      }

      case 'synctex.inverse': {
        const pdfPath = assertAllowedPath(params.pdfPath);
        const page = Math.max(1, Number(params.page) || 1);
        const x = Number(params.x) || 0;
        const y = Number(params.y) || 0;
        if (!commandExists('synctex')) return { ok: false, error: 'synctex not found' };
        const res = await runProcess('synctex', ['edit', '-o', `${page}:${x}:${y}:${pdfPath}`], path.dirname(pdfPath));
        let file = '', line = 0, col = 0;
        for (const raw of res.output.split(/\r?\n/)) {
          const s = raw.trim();
          if (s.startsWith('Input:') && !file) file = s.slice(6).trim();
          else if (s.startsWith('Line:') && !line) line = Number(s.slice(5).trim()) || 0;
          else if (s.startsWith('Column:') && !col) col = Number(s.slice(7).trim()) || 0;
        }
        if (file) {
          const dir = params.fallbackDocDir ? assertAllowedPath(params.fallbackDocDir) : path.dirname(pdfPath);
          file = assertAllowedPath(path.resolve(dir, file));
          if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) file = '';
        }
        return file && line > 0 ? { ok: true, file, line, col: Math.max(0, col) } : { ok: false, error: 'no synctex inverse match' };
      }

      case 'git.run':
        // Remote clients cannot submit arbitrary Git arguments to the desktop.
        return { ok: false, exitCode: 1, stdout: '', stderr: 'Remote Git is disabled' };

      case 'display.present': {
        showOnDesktop(params.path, client);
        return { ok: true, displays: [...clients].filter(c => c.display).length };
      }
      case 'display.forward': {
        if (activeEditor !== client || displayedPdf !== assertAllowedPath(params.path))
          showOnDesktop(params.path, client);
        let delivered = 0;
        for (const peer of clients) if (peer.display && peer !== client) {
          peer.sendJson({event:'pdf.highlightSync',data:{page:params.page,x:params.x,y:params.y,w:params.w,h:params.h}});
          delivered++;
        }
        return { delivered };
      }
      case 'window.pdfForwardSync':
        emit('pdf.highlightSync', params);
        return { ok: true };
      case 'window.editorInverseSync':
        if (client.display && activeEditor && clients.has(activeEditor)) {
          if (params.file) assertAllowedPath(params.file);
          activeEditor.sendJson({event:'editor.inverseSync',data:params});
        } else emit('editor.inverseSync', params);
        return { ok: true };
      case 'window.editorPointToCite':
        emit('editor.pointToCite', params);
        return { ok: true };
      case 'window.pdfCiteResult':
        emit('pdf.citeResult', params);
        return { ok: true };
      case 'window.notifyPdfStale':
        emit('pdf.stale', params);
        return { ok: true };
      case 'window.pdfReportState':
        emit('pdf.stateChanged', params);
        return { ok: true };

      default:
        if (method.startsWith('window.')) return { ok: true };
        throw new Error(`Unsupported companion RPC: ${method}`);
    }
  }

  // -------------------------------------------------------------------------
  // HTTP Server + WebSocket Upgrade
  // -------------------------------------------------------------------------

  function streamFile(file, res, range) {
    const stream = fs.createReadStream(file, range);
    stream.on('error', () => res.destroy());
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  }

  const server = http.createServer((req, res) => {
    let urlObj;
    try { urlObj = new URL(req.url || '/', 'http://localhost'); }
    catch { res.writeHead(400).end(); return; }
    res.setHeader('Referrer-Policy', 'no-referrer');

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type, Range');
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    if (urlObj.pathname === '/api/health') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: true, version: APP_VERSION, platform: process.platform }));
      return;
    }

    // Review copies are explicit uploads, never a write to the source path.
    if (urlObj.pathname === '/api/review' || urlObj.pathname === '/api/review/inbox') {
      const inbox = urlObj.pathname === '/api/review/inbox';
      const reject = status => res.writeHead(status, { 'Connection': 'close' }).end();
      if (req.method !== 'POST') return reject(405);
      if (!timingSafeTokenEqual(extractAuthToken(req, urlObj), token)) return reject(401);
      if (req.headers['content-type'] !== 'application/pdf') return reject(415);
      const length = Number(req.headers['content-length']);
      if (!Number.isSafeInteger(length) || length <= 0 || length > 64 * 1024 * 1024) return reject(413);
      const digest = req.headers['x-texline-source'];
      if (!/^[a-f0-9]{64}$/.test(digest || '')) return reject(400);
      let source;
      if (!inbox || urlObj.searchParams.has('path')) {
        try { source = mutablePath(urlObj.searchParams.get('path')); }
        catch { return reject(403); }
        if (path.extname(source).toLowerCase() !== '.pdf') return reject(403);
      }
      const bodyHash = req.headers['x-texline-content'];
      const label = urlObj.searchParams.get('name') || '';
      if (inbox && (!/^[a-f0-9]{64}$/.test(bodyHash || '') ||
          !label || label.length > 160 || /[\\/\x00-\x1f]/u.test(label))) return reject(400);
      const chunks = [];
      req.on('error', () => res.destroy());
      req.on('data', chunk => chunks.push(chunk));
      req.on('end', () => {
        const bytes = Buffer.concat(chunks);
        if (bytes.length !== length || !bytes.subarray(0, 5).equals(Buffer.from('%PDF-')) ||
            !bytes.subarray(-1024).includes('%%EOF')) return reject(400);
        try {
          if ((inbox || bodyHash !== undefined) && sha256Hex(bytes) !== bodyHash) return reject(400);
          if (source) {
            const st = fs.statSync(mutablePath(source), { throwIfNoEntry: false });
            if (!st?.isFile() || st.size > 64 * 1024 * 1024 || sha256Hex(fs.readFileSync(source)) !== digest) return reject(409);
          }
          if (inbox) {
            // Only one server-chosen folder. Never follow a symlink or replace any file.
            const inboxDir = path.join(workspaceRoot, 'TeXline Reviews');
            const entry = fs.lstatSync(inboxDir, { throwIfNoEntry: false });
            if (entry && (!entry.isDirectory() || entry.isSymbolicLink())) return reject(403);
            const stem = Array.from(label.replace(/\.pdf$/i, '').replace(/[^\p{L}\p{N} _-]/gu, '_')).slice(0, 44).join('').trim() || 'PDF';
            const name = stem + '-review-' + bodyHash.slice(0, 20) + '.pdf';
            const file = path.join(inboxDir, name);
            const existing = fs.lstatSync(file, { throwIfNoEntry: false });
            if (existing) {
              if (!existing.isFile() || existing.isSymbolicLink() || existing.size !== length ||
                  sha256Hex(fs.readFileSync(mutablePath(file))) !== bodyHash) return reject(409);
            } else if (!atomicWrite(mutablePath(file), bytes, '__ABSENT__').ok) return reject(409);
            res.writeHead(existing ? 200 : 201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify({ name, sha256: bodyHash }));
            if (!existing) options.onReview?.(name, true);
            return;
          }
          const dir = path.dirname(source);
          const destDir = path.basename(dir) === '.texline-cache' ? path.dirname(dir) : dir;
          const name = path.parse(source).name + '-review-' + crypto.randomUUID().slice(0, 8) + '.pdf';
          const result = atomicWrite(mutablePath(path.join(destDir, name)), bytes, '__ABSENT__');
          if (!result.ok) return reject(409);
          res.writeHead(201, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
          res.end(JSON.stringify({ name, sha256: result.sha256 }));
          options.onReview?.(name, false);
        } catch { reject(500); }
      });
      return;
    }

    if (urlObj.pathname === '/api/pdf') {
      const provided = extractAuthToken(req, urlObj);
      if (!timingSafeTokenEqual(provided, token)) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'unauthorized' }));
        return;
      }
      const rawPath = urlObj.searchParams.get('path') || '';
      let pdfPath;
      try {
        pdfPath = assertAllowedPath(rawPath);
      } catch (err) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: err.message }));
        return;
      }
      const st = fs.statSync(pdfPath, { throwIfNoEntry: false });
      if (path.extname(pdfPath).toLowerCase() !== '.pdf' || !st?.isFile()) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'pdf not found' }));
        return;
      }

      const total = st.size;
      const rangeHeader = req.headers.range;
      if (rangeHeader && /^bytes=\d*-\d*$/.test(rangeHeader)) {
        const [startRaw, endRaw] = rangeHeader.replace('bytes=', '').split('-');
        const start = startRaw ? Number(startRaw) : Math.max(0, total - Number(endRaw));
        const end = startRaw && endRaw ? Math.min(Number(endRaw), total - 1) : total - 1;
        if (start >= total || end < start) {
          res.writeHead(416, { 'Content-Range': `bytes */${total}` });
          res.end();
          return;
        }
        res.writeHead(206, {
          'Content-Type': 'application/pdf',
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${start}-${end}/${total}`,
          'Content-Length': String(end - start + 1),
          'Cache-Control': 'no-store',
        });
        streamFile(pdfPath, res, { start, end });
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'application/pdf',
        'Accept-Ranges': 'bytes',
        'Content-Length': String(total),
        'Cache-Control': 'no-store',
      });
      streamFile(pdfPath, res);
      return;
    }

    // Serve built dist/ for direct Safari iPadOS preview.
    if (fs.existsSync(distDir)) {
      const rel = urlObj.pathname === '/' ? 'index.html' : urlObj.pathname.replace(/^\/+/, '');
      const candidate = path.resolve(distDir, rel);
      if (isInsideRoot(candidate, distDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
        const ext = path.extname(candidate).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME_TYPES[ext] || 'application/octet-stream' });
        streamFile(candidate, res);
        return;
      }
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not Found');
  });

  server.on('upgrade', (req, socket) => {
    let urlObj;
    try { urlObj = new URL(req.url || '/', 'http://localhost'); }
    catch { socket.destroy(); return; }
    if (req.headers.origin && req.headers.origin !== 'http://' + req.headers.host && req.headers.origin !== 'https://' + req.headers.host) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    if (urlObj.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
      socket.destroy();
      return;
    }
    const provided = extractAuthToken(req, urlObj);
    if (!timingSafeTokenEqual(provided, token)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    const wsKey = req.headers['sec-websocket-key'];
    if (!wsKey) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(wsKey + WS_MAGIC).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n'
      + 'Upgrade: websocket\r\n'
      + 'Connection: Upgrade\r\n'
      + `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );

    const client = new WsClient(
      socket,
      async (ws, rawText) => {
        let msg;
        try {
          msg = JSON.parse(rawText);
        } catch {
          return;
        }
        const { id, method, params } = msg || {};
        if (typeof id !== 'number' || typeof method !== 'string') return;
        try {
          const result = await handleRpc(method, params || {}, ws);
          ws.sendJson({ id, result });
        } catch (err) {
          ws.sendJson({ id, error: err instanceof Error ? err.message : String(err) });
        }
      },
      (ws) => { if (preview?.owner === ws) stopPreview(); clients.delete(ws); if (activeEditor === ws) activeEditor = null; connectionChanged(); }
    );
    clients.add(client);
    connectionChanged();
  });

  return {
    token,
    workspaceRoot,
    async inverse({ pdfPath, page, x, y }) {
      const owner = activeEditor;
      if (!desktop || !owner || displayedPdf !== pdfPath) return false;
      const match = await handleRpc('synctex.inverse', { pdfPath, page, x, y }, desktop);
      if (!match.ok || activeEditor !== owner || displayedPdf !== pdfPath) return false;
      await handleRpc('window.editorInverseSync', match, desktop);
      return true;
    },
    async start() {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          resolve();
        });
      });
      const addr = server.address();
      const boundPort = typeof addr === 'object' && addr ? addr.port : port;
      return { host, port: boundPort, token, workspaceRoot };
    },
    async stop() {
      if (compileOwner) await handleRpc('tex.stop', {}, compileOwner);
      for (const c of clients) c.close(1001);
      clients.clear();
      await new Promise((resolve) => server.close(() => resolve()));
    },
  };
}

// ---------------------------------------------------------------------------
// CLI Entrypoint
// ---------------------------------------------------------------------------

function detectLanIp() {
  const nets = os.networkInterfaces();
  for (const entries of Object.values(nets)) {
    for (const net of entries || []) {
      if (net.family === 'IPv4' && !net.internal) return net.address;
    }
  }
  return '127.0.0.1';
}

function parseCliArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--root' && argv[i + 1]) opts.root = argv[++i];
    else if (a === '--host' && argv[i + 1]) opts.host = argv[++i];
    else if (a === '--display') opts.display = true;
    else if (a === '--lan') opts.host = '0.0.0.0';
    else if (a === '--port' && argv[i + 1]) opts.port = Number(argv[++i]);
    else if (a === '--token' && argv[i + 1]) opts.token = argv[++i];
    else if (a === '--file' && argv[i + 1]) opts.initialFile = argv[++i];
    else if (a === '--allow-any-path') opts.allowAnyPath = true;
  }
  return opts;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const opts = parseCliArgs(process.argv.slice(2));
  const srv = createCompanionServer(opts);
  srv.start().then(({ host, port, token, workspaceRoot }) => {
    const connectHost = host === '0.0.0.0' ? detectLanIp() : host;
    const pairUri = `texline://pair?host=${encodeURIComponent(connectHost)}&port=${port}&token=${encodeURIComponent(token)}&tls=0`;
    const safariUrl = `http://${connectHost}:${port}/?platform=ipados&remoteWs=${encodeURIComponent(`ws://${connectHost}:${port}/ws`)}&remoteHttp=${encodeURIComponent(`http://${connectHost}:${port}`)}&token=${encodeURIComponent(token)}`;
    const displayUrl = `http://${connectHost}:${port}/?mode=pdf#key=${encodeURIComponent(token)}`;
    console.log('TeXline Remote Companion started');
    console.log(`  Workspace : ${workspaceRoot}`);
    console.log(`  Listen    : ${host}:${port}`);
    console.log(`  Pair URI  : ${pairUri}`);
    console.log(`  iPad Web  : ${safariUrl}`);
    console.log(`  PDF Screen: ${displayUrl}`);
    if (opts.display) {
      const [command, args] = process.platform === 'darwin' ? ['open', [displayUrl]]
        : process.platform === 'win32' ? ['rundll32.exe', ['url.dll,FileProtocolHandler', displayUrl]]
        : ['xdg-open', [displayUrl]];
      spawn(command, args, { stdio: 'ignore', windowsHide: true }).on('error', () => console.warn('Open the PDF Screen link in a browser'));
    }
  }).catch((err) => {
    console.error('Failed to start companion:', err);
    process.exit(1);
  });
}
