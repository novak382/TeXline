import { bridge, Diagnostic, ProjectEntry } from '../../bridge/nativeBridge';
import type { ArticleStructure } from '../article/articleManager';

export interface LspCompletionCandidate {
  label: string;
  detail: string;
  insertText: string;
  kind: 'command' | 'env' | 'label' | 'cite' | 'macro';
}

export interface DefinitionTarget { filePath: string; line: number; col?: number; }

export function filePathToLspUri(filePath: string): string {
  const encoded = filePath.replace(/\\/g, '/').split('/').map((seg, i) => (i === 0 && /^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg))).join('/');
  return encoded.startsWith('/') ? `file://${encoded}` : `file:///${encoded}`;
}

export function lspUriToFilePath(uri: string): string {
  if (!uri || !uri.toLowerCase().startsWith('file://')) return '';
  let body = uri.replace(/^file:\/\//i, '');
  if (/^\/[a-zA-Z](?:%3A|:)/i.test(body)) body = body.slice(1);
  try { body = decodeURIComponent(body); } catch { /* keep raw */ }
  return body.replace(/\//g, '\\');
}

export class TexlabClient {
  private available: boolean | null = null;
  private running = false;
  private startGen = 0;
  private startPromise: Promise<boolean> | null = null;
  private openDocs = new Map<string, number>();
  private changeTimers = new Map<string, number>();
  private unsub: (() => void) | null = null;
  private onDiagnosticsCb: ((filePath: string, diags: Diagnostic[]) => void) | null = null;

  public setDiagnosticsHandler(cb: (filePath: string, diags: Diagnostic[]) => void): void { this.onDiagnosticsCb = cb; }
  public isRunning(): boolean { return this.running; }

  public async shutdown(): Promise<void> {
    this.startGen++;
    this.running = false;
    this.startPromise = null;
    for (const t of this.changeTimers.values()) window.clearTimeout(t);
    this.changeTimers.clear();
    const prevUris = Array.from(this.openDocs.keys());
    this.openDocs.clear();
    if (this.onDiagnosticsCb) {
      for (const u of prevUris) {
        const fp = lspUriToFilePath(u);
        if (fp) this.onDiagnosticsCb(fp, []);
      }
    }
    if (bridge.isNative) await bridge.invoke('lsp.shutdown').catch(() => {});
  }

  public async probeStatus(): Promise<{ available: boolean; running: boolean; path: string }> {
    if (!bridge.isNative) return { available: false, running: false, path: '' };
    const st = await bridge.invoke<{ available?: boolean; running?: boolean; path?: string }>('lsp.status').catch(() => ({ available: false, running: false, path: '' }));
    this.available = Boolean(st?.available);
    this.running = Boolean(st?.running);
    return { available: this.available, running: this.running, path: st?.path || '' };
  }

  public async ensureReady(rootDir: string): Promise<boolean> {
    if (!bridge.isNative || this.available === false) return false;
    if (this.running) return true;
    if (this.startPromise) return this.startPromise;
    const gen = ++this.startGen;
    this.startPromise = (async () => {
      if (!(await this.probeStatus()).available || gen !== this.startGen) return false;
      if (!this.unsub) this.unsub = bridge.on('lsp.event', (msg: any) => this.handleServerEvent(msg));
      const r = await bridge.invoke<{ ok?: boolean; available?: boolean; running?: boolean }>('lsp.ensureStarted', { rootDir }).catch(() => null);
      if (gen !== this.startGen) {
        if (r?.running) bridge.invoke('lsp.shutdown').catch(() => {});
        return false;
      }
      this.available = Boolean(r?.available);
      this.running = Boolean(r?.ok && r?.running);
      return this.running;
    })();
    try { return await this.startPromise; } finally { if (gen === this.startGen) this.startPromise = null; }
  }

  private handleServerEvent(msg: any): void {
    if (msg?.method !== 'textDocument/publishDiagnostics' || !this.onDiagnosticsCb) return;
    const filePath = lspUriToFilePath(String(msg.params?.uri || ''));
    if (!filePath) return;
    const diags: Diagnostic[] = [];
    for (const d of (Array.isArray(msg.params?.diagnostics) ? msg.params.diagnostics : []).slice(0, 60)) {
      const message = String(d?.message || '').trim();
      if (message) diags.push({ file: filePath, line: (typeof d?.range?.start?.line === 'number' ? d.range.start.line : 0) + 1, severity: d?.severity === 1 ? 'error' : 'warning', message });
    }
    this.onDiagnosticsCb(filePath, diags);
  }

  private notify(method: string, params: Record<string, unknown>): void {
    bridge.invoke('lsp.notify', { method, params }).catch(() => {});
  }

  private posRequest(filePath: string, method: string, line0: number, char0: number, timeoutMs: number): Promise<any> {
    if (!this.running || !filePath) return Promise.resolve(null);
    const uri = filePathToLspUri(filePath);
    if (!this.openDocs.has(uri)) return Promise.resolve(null);
    return bridge.invoke<{ ok?: boolean; result?: any }>('lsp.request', {
      method, params: { textDocument: { uri }, position: { line: line0, character: char0 } }, timeoutMs,
    }).then((r) => (r?.ok ? r.result : null)).catch(() => null);
  }

  public async didOpen(filePath: string, text: string): Promise<void> {
    if (!filePath || !/\.(tex|bib|sty|cls)$/i.test(filePath)) return;
    if (!(await this.ensureReady(filePath.replace(/[\\/][^\\/]+$/, '')))) return;
    const uri = filePathToLspUri(filePath);
    if (this.openDocs.has(uri)) { this.didChangeImmediate(filePath, text); return; }
    this.openDocs.set(uri, 1);
    this.notify('textDocument/didOpen', { textDocument: { uri, languageId: filePath.toLowerCase().endsWith('.bib') ? 'bibtex' : 'latex', version: 1, text } });
  }

  public didChange(filePath: string, textOrGetter: string | (() => string)): void {
    if (!this.running || !filePath) return;
    const uri = filePathToLspUri(filePath);
    const prev = this.changeTimers.get(uri);
    if (prev) window.clearTimeout(prev);
    this.changeTimers.set(uri, window.setTimeout(() => {
      this.changeTimers.delete(uri);
      if (!this.running) return;
      const text = typeof textOrGetter === 'function' ? textOrGetter() : textOrGetter;
      this.didChangeImmediate(filePath, text);
    }, 220));
  }

  private didChangeImmediate(filePath: string, text: string): void {
    if (!this.running || !filePath) return;
    const uri = filePathToLspUri(filePath);
    const version = (this.openDocs.get(uri) || 0) + 1;
    this.openDocs.set(uri, version);
    this.notify('textDocument/didChange', { textDocument: { uri, version }, contentChanges: [{ text }] });
  }

  public didSave(filePath: string): void {
    if (!this.running || !filePath) return;
    const uri = filePathToLspUri(filePath);
    if (this.openDocs.has(uri)) this.notify('textDocument/didSave', { textDocument: { uri } });
  }

  public didClose(filePath: string): void {
    if (!this.running || !filePath) return;
    const uri = filePathToLspUri(filePath);
    const timer = this.changeTimers.get(uri);
    if (timer) { window.clearTimeout(timer); this.changeTimers.delete(uri); }
    if (this.openDocs.delete(uri)) this.notify('textDocument/didClose', { textDocument: { uri } });
  }

  public async requestCompletions(filePath: string, line0: number, char0: number): Promise<LspCompletionCandidate[]> {
    const res = await this.posRequest(filePath, 'textDocument/completion', line0, char0, 1200);
    const items = Array.isArray(res) ? res : Array.isArray(res?.items) ? res.items : [];
    const out: LspCompletionCandidate[] = [];
    for (const it of items.slice(0, 20)) {
      const label = String(it?.label || '').trim();
      if (!label) continue;
      const kind: LspCompletionCandidate['kind'] = it?.kind === 18 ? 'label' : (it?.kind === 14 || it?.kind === 15) ? 'env' : 'command';
      out.push({ label, detail: String(it?.detail || 'texlab'), insertText: String(it?.textEdit?.newText || it?.insertText || label), kind });
    }
    return out;
  }

  public async requestDefinition(filePath: string, line0: number, char0: number): Promise<DefinitionTarget | null> {
    const res = await this.posRequest(filePath, 'textDocument/definition', line0, char0, 1800);
    const first = Array.isArray(res) ? res[0] : res;
    const targetPath = lspUriToFilePath(String(first?.targetUri || first?.uri || ''));
    if (!targetPath) return null;
    const range = first?.targetSelectionRange || first?.targetRange || first?.range;
    return { filePath: targetPath, line: (typeof range?.start?.line === 'number' ? range.start.line : 0) + 1, col: typeof range?.start?.character === 'number' ? range.start.character : 0 };
  }

  public async requestHover(filePath: string, line0: number, char0: number): Promise<string | null> {
    const c = (await this.posRequest(filePath, 'textDocument/hover', line0, char0, 1200))?.contents;
    if (!c) return null;
    if (typeof c === 'string') return c.trim() || null;
    if (typeof c.value === 'string') return c.value.trim() || null;
    if (Array.isArray(c)) return c.map((x) => (typeof x === 'string' ? x : typeof x?.value === 'string' ? x.value : '')).filter(Boolean).join('\n').trim() || null;
    return null;
  }
}

export async function resolveBuiltinLatexDefinition(opts: {
  text: string;
  lineText: string;
  col: number;
  currentFilePath: string;
  articleStruct: ArticleStructure | null;
  projectEntries: ProjectEntry[];
}): Promise<DefinitionTarget | null> {
  const { text, lineText, col, currentFilePath, articleStruct, projectEntries } = opts;
  const matchAtCol = (re: RegExp): RegExpExecArray | null => {
    for (const m of lineText.matchAll(re)) if (m.index !== undefined && col >= m.index && col <= m.index + m[0].length) return m as RegExpExecArray;
    return null;
  };
  const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  const refM = matchAtCol(/\\(?:ref|eqref|autoref|cref|Cref|pageref)\{([^}]+)\}/g);
  if (refM) {
    const label = refM[1].trim(), needle = `\\label{${label}}`;
    const thm = articleStruct?.theorems.find((t) => t.label === label);
    if (thm) return { filePath: thm.filePath || currentFilePath, line: thm.startLine };
    const idx = text.indexOf(needle);
    if (idx >= 0) return { filePath: currentFilePath, line: text.slice(0, idx).split('\n').length };
    for (const e of projectEntries) {
      if (e.isDir || !e.fullPath.toLowerCase().endsWith('.tex') || e.fullPath.toLowerCase() === currentFilePath.toLowerCase()) continue;
      const rd = await bridge.invoke<{ content?: string }>('file.read', { path: e.fullPath }).catch(() => null);
      const hit = rd?.content ? rd.content.indexOf(needle) : -1;
      if (hit >= 0) return { filePath: e.fullPath, line: rd!.content!.slice(0, hit).split('\n').length };
    }
    return null;
  }

  const inpM = matchAtCol(/\\(?:input|include|subfile)\{([^}]+)\}/g);
  if (inpM) {
    const raw = inpM[1].trim().replace(/\\/g, '/').replace(/^\.\//, '');
    const targetRel = raw.toLowerCase().endsWith('.tex') ? raw : `${raw}.tex`;
    const hit = projectEntries.find((e) => !e.isDir && e.relPath.replace(/\\/g, '/').toLowerCase() === targetRel.toLowerCase());
    if (hit) return { filePath: hit.fullPath, line: 1 };
    if (currentFilePath) {
      const joined = `${currentFilePath.replace(/[\\/][^\\/]+$/, '')}\\${targetRel.replace(/\//g, '\\')}`;
      if ((await bridge.invoke<{ exists?: boolean }>('file.stat', { path: joined }).catch(() => null))?.exists) return { filePath: joined, line: 1 };
    }
    return null;
  }

  const citeM = matchAtCol(/\\cite[a-zA-Z]*\*?(?:\[[^\]]*\])*\{([^}]+)\}/g);
  if (citeM) {
    let targetKey = citeM[1].split(',')[0]?.trim() || '', scan = citeM.index + citeM[0].indexOf('{') + 1;
    for (const seg of citeM[1].split(',')) {
      if (col >= scan && col <= scan + seg.length) { targetKey = seg.trim(); break; }
      scan += seg.length + 1;
    }
    if (!targetKey) return null;
    const bibRe = new RegExp(`@[a-zA-Z]+\\s*\\{\\s*${escRe(targetKey)}\\s*,`, 'i');
    for (const e of projectEntries) {
      if (e.isDir || !e.fullPath.toLowerCase().endsWith('.bib')) continue;
      const rd = await bridge.invoke<{ content?: string }>('file.read', { path: e.fullPath }).catch(() => null);
      const bm = rd?.content ? bibRe.exec(rd.content) : null;
      if (bm) return { filePath: e.fullPath, line: rd!.content!.slice(0, bm.index).split('\n').length };
    }
    return null;
  }

  const cmdM = matchAtCol(/\\[a-zA-Z@]+/g);
  if (cmdM) {
    const ce = escRe(cmdM[0]);
    const dm = new RegExp(`\\\\(?:re|provide)?newcommand\\*?\\s*\\{?${ce}\\}?|\\\\DeclareMathOperator\\*?\\s*\\{${ce}\\}|\\\\def\\s*${ce}\\b`).exec(text);
    if (dm) return { filePath: currentFilePath, line: text.slice(0, dm.index).split('\n').length };
  }
  return null;
}
