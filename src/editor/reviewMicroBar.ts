import type { EditorView } from '@codemirror/view';
import { tr, type Lang } from '../ui/i18n';

export interface ReviewTarget {
  id: string; from: number; to: number; anchored: boolean;
  item: { oldText: string; replacement: string };
}

export function isCurrentReviewRange(text: string, shown: ReviewTarget, live?: ReviewTarget): boolean {
  return !!live && shown.anchored && live.anchored && shown.id === live.id &&
    shown.from === live.from && shown.to === live.to && shown.from >= 0 && shown.to >= shown.from &&
    shown.to <= text.length && shown.item.oldText === live.item.oldText &&
    shown.item.replacement === live.item.replacement && text.slice(shown.from, shown.to) === shown.item.oldText;
}

export class ReviewMicroBar {
  private el = document.createElement('div');
  private events?: AbortController;
  private frame = 0;
  constructor(private pane: HTMLElement, private view: EditorView) {
    this.el.className = 'review-micro-bar';
    this.el.hidden = true;
    this.el.onmousedown = ev => ev.preventDefault();
    pane.append(this.el);
  }

  hide(): boolean {
    if (this.el.hidden && !this.events) return false;
    const visible = !this.el.hidden;
    this.events?.abort();
    this.events = undefined;
    cancelAnimationFrame(this.frame);
    this.el.hidden = true;
    this.el.replaceChildren();
    return visible;
  }

  show(lang: Lang, target: ReviewTarget, index: number, total: number, actions: {
    navigate: (dir: 1 | -1) => void;
    resolve: (action: 'accept' | 'reject') => void;
    details: () => void;
  }): void {
    this.hide();
    if (!target.anchored || this.pane.closest('.focus-mode')) return;
    const doc = this.view.state.doc;
    const apple = !!(window as Window & { __TEXLINE_PAPER__?: boolean }).__TEXLINE_PAPER__;
    if (target.from < 0 || target.to > doc.length || target.to < target.from) return;
    if (apple && (target.to - target.from !== target.item.oldText.length ||
        doc.sliceString(target.from, target.to) !== target.item.oldText)) return;
    const bar = this.el;
    const button = (text: string, run: () => void, title = text) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = text;
      b.title = title;
      b.onclick = run;
      bar.append(b);
    };
    const comparison = document.createElement('div');
    comparison.className = 'review-comparison';
    for (const [tag, text] of [['del', target.item.oldText], ['ins', target.item.replacement]]) {
      if (!text) continue;
      const line = document.createElement(tag);
      line.textContent = text.length > 360 ? text.slice(0, 360) + '…' : text;
      comparison.append(line);
    }
    bar.append(comparison);
    bar.append(index + ' / ' + total);
    button('↑', () => actions.navigate(-1), tr(lang, 'review.previousEditAlt'));
    button('↓', () => actions.navigate(1), tr(lang, 'review.nextEditAlt'));
    bar.append('·');
    button('✓ ' + tr(lang, 'review.accept'), () => actions.resolve('accept'));
    button('× ' + tr(lang, 'review.reject'), () => actions.resolve('reject'));
    bar.append('·');
    button(tr(lang, 'review.details'), actions.details);
    let leader: SVGSVGElement | undefined;
    const clearLeader = () => { leader?.remove(); leader = undefined; };
    const place = () => {
      if (doc !== this.view.state.doc || target.from > doc.length || this.pane.closest('.focus-mode')) return void this.hide();
      const pos = this.view.coordsAtPos(target.from);
      const rect = this.pane.getBoundingClientRect();
      if (!pos || pos.bottom < rect.top || pos.top > rect.bottom) return void this.hide();
      bar.hidden = false;
      const end = this.view.coordsAtPos(target.to);
      const line = this.view.state.doc.lineAt(target.from);
      const tail = this.view.coordsAtPos(line.to);
      // Mixed-script glyph runs have different ascent. Test for the same
      // visual line by overlap instead of comparing tops at fractional DPI.
      const margin = rect.width >= 740 && end && tail && target.to <= line.to &&
        Math.max(pos.top, end.top, tail.top) < Math.min(pos.bottom, end.bottom, tail.bottom) &&
        Math.max(pos.right, end.right, tail.right) + 336 < rect.right;
      bar.classList.toggle('in-margin', !!margin);
      const left = margin ? rect.width - bar.offsetWidth - 16 : Math.min(pos.left - rect.left, rect.width - bar.offsetWidth - 5);
      const minTop = Math.max(5, (document.getElementById('chrome-top')?.getBoundingClientRect().bottom ?? 0) - rect.top + 5);
      const above = pos.top - rect.top - bar.offsetHeight - 5;
      const top = margin ? pos.top - rect.top - 6 : above >= minTop ? above : pos.bottom - rect.top + 5;
      bar.style.left = Math.max(5, left) + 'px';
      const placedTop = Math.max(minTop, Math.min(top, rect.height - bar.offsetHeight - 5));
      bar.style.top = placedTop + 'px';
      if (!apple || !margin || !end || end.right < pos.left || tail.right < end.right || end.bottom > rect.bottom ||
          end.bottom < rect.top + minTop || pos.left < rect.left || end.right >= rect.left + left) return clearLeader();
      // An explicit, verified hunk only. Underline the exact source extent
      // and stay below the rest of this line before entering the margin.
      const x = pos.left - rect.left, y = end.bottom - rect.top - 1;
      const w = left - x, h = placedTop + 19 - y, a = Math.max(0, tail.right - pos.left);
      if (a >= w) return clearLeader();
      if (!leader) {
        leader = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        leader.setAttribute('aria-hidden', 'true');
        leader.style.cssText = 'position:absolute;overflow:visible;pointer-events:none;z-index:84;height:1px;width:1px';
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', 'var(--accent-cool)');
        path.setAttribute('stroke-width', '1');
        path.setAttribute('opacity', '.44');
        const mark = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        mark.setAttribute('stroke', 'var(--accent-cool)');
        mark.setAttribute('stroke-width', '1.6');
        leader.append(path, mark);
        this.pane.append(leader);
      }
      leader.style.left = x + 'px';
      leader.style.top = y + 'px';
      const mid = (a + w) / 2;
      const extent = end.right - pos.left;
      leader.firstElementChild!.setAttribute('d', `M${extent} 0 H${a} C${mid} 0 ${mid} ${h} ${w} ${h}`);
      leader.lastElementChild!.setAttribute('d', `M0 0 H${extent}`);
    };
    const schedule = () => { cancelAnimationFrame(this.frame); this.frame = requestAnimationFrame(place); };
    const { signal } = this.events = new AbortController();
    signal.addEventListener('abort', clearLeader, { once: true });
    this.view.scrollDOM.addEventListener('scroll', schedule, { signal, passive: true });
    window.addEventListener('resize', schedule, { signal });
    document.addEventListener('pointerdown', ev => {
      if (!bar.contains(ev.target as Node)) this.hide();
    }, { signal, capture: true });
    schedule();
  }
}
