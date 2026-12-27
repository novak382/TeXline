import type { EditorView } from '@codemirror/view';
import type { CompileDoneEvent } from '../bridge/nativeBridge';

type Cue = 'start' | 'built' | 'error' | 'jump' | 'back' | 'accept' | 'undo';

// Diagnostics from included files must not light up an unrelated line in
// the active editor. Resolve a relative filename against the compile root.
export function errorLine(ev: CompileDoneEvent, path: string): number | undefined {
  const normalize = (p: string) => p.replace(/\\/g, '/').toLowerCase();
  const current = normalize(path), root = normalize(ev.rootPath || path);
  const base = root.slice(0, root.lastIndexOf('/') + 1);
  return ev.diagnostics?.find(d => {
    if (d.severity !== 'error' || d.line < 1) return false;
    if (!d.file) return current === root;
    const file = normalize(d.file);
    return current === (/^(?:[a-z]:|\/)/.test(file) ? file : base + file.replace(/^\.\//, ''));
  })?.line;
}

// A single temporary attribute on an already-mounted line number. Never add
// a CodeMirror transaction, scan source text, or retain an old editor state.
export class LineMotion {
  private timer = 0;
  private frame = 0;
  private marker?: HTMLElement;
  private target = '';
  private ray?: HTMLElement;
  private started = -1;

  constructor(private readonly view: EditorView) {}

  private enabled(): boolean {
    const { dom } = this.view;
    return dom.isConnected && !document.hidden && !this.view.compositionStarted &&
      !dom.closest('.focus-mode, .no-hl-line, .reduce-motion, .has-ai-pilot, .has-synctex-pulse') &&
      !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  cancel(): void {
    this.started = -1;
    if (this.frame) window.cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.clearMark();
  }

  private clearMark(): void {
    if (this.timer) window.clearTimeout(this.timer);
    this.timer = 0;
    if (this.marker) delete this.marker.dataset.lineMotion;
    this.marker = undefined;
    this.target = '';
    this.ray?.remove();
    this.ray = undefined;
  }

  begin(): void {
    this.cancel();
    if (!this.enabled()) return;
    this.started = performance.now();
    this.timer = window.setTimeout(() => { this.timer = 0; this.show('start'); }, 180);
  }

  finish(ev: CompileDoneEvent, unchanged: boolean, file: string): void {
    if (this.started < 0) return; // A newer jump, edit or buffer switch took precedence.
    const elapsed = performance.now() - this.started;
    this.cancel();
    if (!unchanged || ev.cancelled || elapsed < 180) return;
    if (ev.ok && ev.pdfPath) this.show('built');
    else {
      const line = errorLine(ev, file);
      if (line) this.show('error', line);
    }
  }

  cue(kind: 'jump' | 'back' | 'accept' | 'undo', line?: number): void {
    this.cancel();
    this.show(kind, line);
  }

  // The old gutter row may be recycled in the same dispatch as the jump.
  // Keep only its small stroke for the departure, never a cloned editor row.
  depart(back: boolean): void {
    if (!this.enabled()) return;
    const host = this.view.dom.parentElement;
    const row = host?.querySelector<HTMLElement>('.cm-lineNumbers .cm-activeLineGutter');
    if (!host || !row || !host.animate) return;
    const pos = row.getBoundingClientRect(), area = host.getBoundingClientRect();
    if (!pos.width || pos.bottom < area.top || pos.top > area.bottom) return;
    const css = getComputedStyle(row, '::before');
    if (css.display === 'none' || css.content === 'none' || css.opacity === '0') return;
    const mark = document.createElement('span');
    mark.setAttribute('aria-hidden', 'true');
    mark.className = 'reading-depart';
    mark.style.left = (pos.left - area.left + parseFloat(css.left)) + 'px';
    mark.style.top = (pos.top - area.top + parseFloat(css.top)) + 'px';
    mark.style.transformOrigin = back ? 'right' : 'left';
    host.querySelector('.reading-depart')?.remove();
    host.append(mark);
    const a = mark.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)', opacity: .12 }],
      { duration: 116, easing: 'cubic-bezier(.28,0,.24,1)', fill: 'both' });
    a.oncancel = a.onfinish = () => mark.remove();
  }

  // A jump scrolls its own line into view. Keep the mark on the moving
  // gutter, but never on a recycled row or at obsolete PDF coordinates.
  onViewportChange(): void {
    if (this.marker && (this.ray || !this.marker.isConnected || this.marker.textContent !== this.target)) this.clearMark();
  }

  private show(kind: Cue, line?: number): void {
    if (!this.enabled()) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0;
      if (!this.enabled()) return;
      const view = this.view, doc = view.state.doc;
      const target = String(line ?? doc.lineAt(view.state.selection.main.head).number);
      const rows = view.dom.querySelectorAll<HTMLElement>('.cm-lineNumbers .cm-gutterElement');
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        if (row.textContent !== target || row.style.visibility === 'hidden') continue;
        if (kind === 'built') this.flight(row);
        this.marker = row;
        this.target = target;
        row.dataset.lineMotion = kind;
        // Also clean up when animationend is suppressed by a settings change.
        this.timer = window.setTimeout(() => this.clearMark(), 540);
        break;
      }
    });
  }

  // Only the embedded PDF has a known on-screen destination. The short
  // stroke fades into the divider without drawing over the PDF itself.
  private flight(row: HTMLElement): void {
    const pane = this.view.dom.closest<HTMLElement>('.single-window-mode.single-pdf-open .editor-pane');
    if (!pane) return;
    const bar = row.getBoundingClientRect(), bounds = pane.getBoundingClientRect();
    const top = bar.top - bounds.top + parseFloat(getComputedStyle(row).lineHeight) / 2 + 5;
    const left = bar.right - bounds.left + 13;
    if (!(top > 0 && top < bounds.height && left > 0 && left < bounds.width)) return;
    const ray = document.createElement('span');
    ray.className = 'line-flight';
    ray.setAttribute('aria-hidden', 'true');
    ray.style.left = left + 'px';
    ray.style.top = top + 'px';
    ray.style.setProperty('--line-travel', (bounds.width - left) + 'px');
    pane.append(ray);
    this.ray = ray;
  }
}
