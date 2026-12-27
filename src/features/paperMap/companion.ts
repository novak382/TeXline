import { bridge } from '../../bridge/nativeBridge';
import { sameCursor } from './cursor';
import type { PaperGraph, PaperLang, PaperLevel, PaperNode } from './types';

export interface Position { file: string; line: number; col: number }
export type Display = { rootPath: string; pdfPath: string };
export type MapState = { id: string; level: PaperLevel; pinned: boolean; revision: number };
export type MapFrame = { graph: PaperGraph; cursor: Position; compiled?: Display; lang: PaperLang;
  revision: number; id?: string; level?: PaperLevel; probe?: boolean };
export type Outgoing =
  | { type: 'snapshot'; frame: MapFrame }
  | { type: 'cursor'; cursor: Position }
  | { type: 'dismiss' | 'unavailable' | 'dirty' }
  | { type: 'notice'; reason: 'space' | 'display' | 'missing' }
  | { type: 'probe'; selector: string };
export type Incoming =
  | { type: 'ready' | 'tile' }
  | { type: 'state'; state: MapState }
  | { type: 'dock' | 'source' | 'pdf' | 'near'; revision: number; id: string; level?: PaperLevel };

interface Owner {
  cursor(): Position;
  lang(): PaperLang;
  build(): Display | undefined;
  graph(signal: AbortSignal): Promise<PaperGraph>;
  reveal(node: PaperNode, mode: 'source' | 'pdf' | 'near', root: string): Promise<void>;
  dock(id: string, level: PaperLevel): void;
  tile(): Promise<'space' | 'display' | 'missing' | undefined>;
  closed(): void;
  fail(): void;
  verify: boolean;
}

// One editor is authoritative. The map can request a known node by its
// revision and ID, never a path or a line supplied by another WebView.
export class Companion {
  private generation = 0;
  private revision = 0;
  private ready = false;
  private disposed = false;
  private opening?: Promise<boolean>;
  private wait = 0;
  private timer = 0;
  private frame = 0;
  private pending?: AbortController;
  private root = '';
  private lastCursor?: Position;
  private pick?: { id?: string; level?: PaperLevel };
  private locations = new Map<string, PaperNode>();
  private cites = new Map<string, { filePath: string; line: number; column?: number }>();
  private listeners: (() => void)[];
  state?: MapState;
  constructor(private owner: Owner) {
    this.listeners = [
      bridge.on('map.closed', e => { if (e.generation === this.generation) this.dispose(); }),
      bridge.on('map.message', e => {
        if (this.disposed || this.generation && this.generation !== e.generation) return;
        let msg: Incoming;
        try { msg = JSON.parse(e.payload); } catch { return; }
        if (!this.generation && msg?.type === 'ready') this.generation = e.generation;
        if (this.generation === e.generation) void this.receive(msg).catch(() => owner.fail());
      }),
    ];
  }

  open(id?: string, level?: PaperLevel) {
    this.pick = { id, level };
    if (this.opening) return this.opening;
    this.opening = this.start().finally(() => { this.opening = undefined; });
    return this.opening;
  }

  private async start() {
    try {
      const win = await bridge.invoke('window.openMap', { focus: true });
      if (this.disposed) return false;
      if (!win.ok || !win.generation) throw Error('Map unavailable');
      this.generation = win.generation;
      if (win.ready || this.ready) {
        this.ready = true;
        await this.refresh();
      } else {
        this.wait = window.setTimeout(() => {
          if (!this.ready && !this.disposed) { this.owner.fail(); this.dispose(true); }
        }, 16000);
      }
      return !this.disposed;
    } catch {
      this.owner.fail();
      this.dispose(true);
      return false;
    }
  }

  private async send(data: Outgoing) {
    if (this.disposed || !this.ready) return false;
    try {
      const { ok } = await bridge.invoke('window.mapMessage', { generation: this.generation, payload: JSON.stringify(data) });
      return ok;
    } catch { return false; }
  }

  async probe(selector: string) {
    if (this.owner.verify) return this.send({ type: 'probe', selector });
    return false;
  }
  private async receive(msg: Incoming) {
    if (msg.type === 'ready') {
      clearTimeout(this.wait);
      if (!this.ready) { this.ready = true; await this.refresh(); }
    } else if (msg.type === 'state') {
      if (msg.state.revision === this.revision && this.locations.has(msg.state.id)) this.state = msg.state;
    } else if (msg.type === 'tile') {
      const reason = await this.owner.tile();
      if (reason) await this.send({ type: 'notice', reason });
    } else if ('id' in msg && msg.revision === this.revision && !this.pending && !this.timer) {
      let node = this.locations.get(msg.id);
      if (!node) return;
      if (msg.type === 'dock') {
        this.dispose(true);
        this.owner.dock(msg.id, msg.level ?? 'relations');
        return;
      }
      if (msg.type === 'pdf' && /\.bib$/i.test(node.filePath)) {
        const cite = this.cites.get(msg.id);
        if (!cite) return this.owner.fail();
        node = { ...node, filePath: cite.filePath, startLine: cite.line, startColumn: cite.column };
      }
      if (msg.type === 'source' || msg.type === 'near' || msg.type === 'pdf')
        await this.owner.reveal(node, msg.type, this.root);
    }
  }

  follow() {
    if (!this.ready || this.frame || this.pending || this.timer) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.disposed || this.pending || this.timer) return;
      const cursor = this.owner.cursor();
      if (sameCursor(this.lastCursor, cursor)) return;
      this.lastCursor = cursor;
      void this.send({ type: 'cursor', cursor });
    });
  }

  private clearSnapshot() {
    this.state = undefined;
    this.locations.clear();
    this.cites.clear();
  }

  invalidate(switched = false) {
    if (!this.ready || this.disposed) return;
    if (!this.timer || switched) void this.send({ type: switched ? 'dismiss' : 'dirty' });
    this.pick = undefined;
    this.clearSnapshot();
    clearTimeout(this.timer);
    this.pending?.abort();
    this.timer = window.setTimeout(() => void this.refresh(), switched ? 115 : 420);
  }

  private async refresh() {
    clearTimeout(this.timer);
    this.timer = 0;
    this.pending?.abort();
    const request = this.pending = new AbortController();
    try {
      const graph = await this.owner.graph(request.signal);
      if (request.signal.aborted) return;
      this.clearSnapshot();
      for (const { id, kind, title, filePath, startLine, startColumn, endLine } of graph.nodes) {
        this.locations.set(id, { id, kind, title, filePath, startLine, startColumn, endLine });
      }
      for (const edge of graph.edges) {
        if (edge.kind === 'cite' && edge.origin === 'explicit' && !this.cites.has(edge.to))
          this.cites.set(edge.to, { filePath: edge.filePath, line: edge.line, column: edge.column });
      }
      this.root = graph.rootPath;
      const cursor = this.lastCursor = this.owner.cursor();
      const frame: MapFrame = { graph, cursor, lang: this.owner.lang(), compiled: this.owner.build(),
        probe: this.owner.verify, revision: ++this.revision, ...this.pick };
      this.pick = undefined;
      if (!await this.send({ type: 'snapshot', frame })) throw Error('Map delivery failed');
    } catch (err) {
      if (request.signal.aborted) return;
      if (err instanceof DOMException && err.name === 'AbortError') this.invalidate();
      else { this.clearSnapshot(); await this.send({ type: 'unavailable' }); this.owner.fail(); }
    } finally {
      if (this.pending === request) {
        this.pending = undefined;
        // Cursor traffic is coalesced during publication. Catch a move between
        // serialising the snapshot and receiving its Win32 acknowledgement.
        if (!request.signal.aborted && this.locations.size && !sameCursor(this.lastCursor, this.owner.cursor()))
          this.follow();
      }
    }
  }

  dispose(close = false) {
    if (this.disposed) return;
    this.disposed = true;
    if (close && (this.generation || this.opening)) void bridge.invoke('window.closeMap', this.generation ? { generation: this.generation } : {}).catch(() => {});
    this.pending?.abort();
    clearTimeout(this.timer);
    clearTimeout(this.wait);
    cancelAnimationFrame(this.frame);
    this.clearSnapshot();
    this.listeners.splice(0).forEach(stop => stop());
    this.owner.closed();
  }
}
