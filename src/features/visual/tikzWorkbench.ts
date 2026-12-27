import { bridge } from '../../bridge/nativeBridge';
import { openAuthenticPdfTask, renderPdfPageToCanvas } from '../../pdf/pdfViewer';
import { renderMonoSvg } from '../../ui/icons';
import { escHtml, mountModal, qs, selectSegment } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { completeTikzPicture, parseExistingTikz, reviseTikz, type TikzScene } from './tikzSource';
import { curveArguments } from './tikzMath';
export { parseExistingTikz, type TikzScene } from './tikzSource';

const TIKZ_ICONS = {
  point: renderMonoSvg('<circle cx="8" cy="8" r="2"/><path d="M8 2v2m0 8v2M2 8h2m8 0h2"/>'),
  segment: renderMonoSvg('<circle cx="3.3" cy="12.2" r="1.5"/><circle cx="12.7" cy="3.8" r="1.5"/><path d="m4.5 11.2 7-6.3"/>'),
  circle: renderMonoSvg('<circle cx="8" cy="8" r="5.6"/>'),
  curve: renderMonoSvg('<path d="M2 12.5C5.4 12.5 4.3 3.5 8 3.5s2.6 8.8 6 8.8"/>'),
  pointOnCurve: renderMonoSvg('<path d="M2 12.3c2.8 0 3.6-1.7 5.1-3.4m2-2.1C10.7 5 11.5 3.7 14 3.7"/><circle cx="8.1" cy="7.9" r="1.55"/>'),
  tangent: renderMonoSvg('<path d="M2 5.8h12M2.5 12.5Q5 5.8 8 5.8t5.5 6.7"/>'),
  intersect: renderMonoSvg('<path d="m2.5 3 4.25 3.85m2.5 2.3L13.5 13m0-10L9.25 6.85m-2.5 2.3L2.5 13"/><circle cx="8" cy="8" r="1.65"/>'),
  undo: renderMonoSvg('<path d="M6.1 3.2 2.4 6.7l3.7 3.4M2.8 6.7h6.5a3.7 3.7 0 0 1 0 7.4H7.5"/>'),
};

export type TikzDashStyle = 'solid' | 'dashed' | 'dotted' | 'custom';
export interface TikzPoint { id: string; name: string; x: number; y: number; z?: number; label: string; labelDx: number; labelDy: number; onCurveId?: string; curveParam?: number; isReadOnly?: boolean; constructedSource?: string; }
export interface TikzPathObj {
  id: string; kind: 'segment' | 'circle' | 'ellipse' | 'bezier' | 'func' | 'param' | 'tangent';
  fromId?: string; toId?: string; cx?: number; cy?: number; r?: number; rx?: number; ry?: number;
  c1x?: number; c1y?: number; c2x?: number; c2y?: number; expr?: string; tMin?: number; tMax?: number;
  arrow?: 'none' | '->' | '<->'; dash: TikzDashStyle; customDash?: string; dashPhase?: string;
  tangentCurveId?: string; tangentParam?: number; tangentExternalPtId?: string; tangentBranch?: 0 | 1;
}
const fmtNum = (n: number) => Number(n.toFixed(3)).toString();


function evalCurve(p: TikzPathObj, t: number): { x: number; y: number } {
  if (p.kind === 'circle') { const a = (t * Math.PI) / 180; return { x: (p.cx || 0) + (p.r || 1) * Math.cos(a), y: (p.cy || 0) + (p.r || 1) * Math.sin(a) }; }
  if (p.kind === 'ellipse') { const a = (t * Math.PI) / 180; return { x: (p.cx || 0) + (p.rx || 2) * Math.cos(a), y: (p.cy || 0) + (p.ry || 1) * Math.sin(a) }; }
  if (p.kind === 'func') return { x: t, y: curveArguments(p)[0]?.at(t) ?? NaN };
  if (p.kind === 'param') { const [ex, ey] = curveArguments(p); return { x: ex?.at(t) ?? NaN, y: ey?.at(t) ?? NaN }; }
  return { x: 0, y: 0 };
}

function samplePathPolyline(scene: TikzScene, p: TikzPathObj): { x: number; y: number }[] {
  const pts: { x: number; y: number }[] = [];
  if (p.kind === 'segment') {
    const a = scene.points.find((q) => q.id === p.fromId), b = scene.points.find((q) => q.id === p.toId);
    return a && b ? [{ x: a.x, y: a.y }, { x: b.x, y: b.y }] : [];
  }
  if (p.kind === 'circle' || p.kind === 'ellipse') { for (let a = 0; a <= 360; a += 6) pts.push(evalCurve(p, a)); return pts; }
  if (p.kind === 'bezier') {
    const a = scene.points.find((q) => q.id === p.fromId), b = scene.points.find((q) => q.id === p.toId);
    if (!a || !b) return [];
    const c1x = p.c1x ?? (a.x + b.x) / 2, c1y = p.c1y ?? a.y + 1.2, c2x = p.c2x ?? (a.x + b.x) / 2, c2y = p.c2y ?? b.y + 1.2;
    for (let i = 0; i <= 40; i++) { const t = i / 40, u = 1 - t; pts.push({ x: u ** 3 * a.x + 3 * u ** 2 * t * c1x + 3 * u * t ** 2 * c2x + t ** 3 * b.x, y: u ** 3 * a.y + 3 * u ** 2 * t * c1y + 3 * u * t ** 2 * c2y + t ** 3 * b.y }); }
    return pts;
  }
  if (p.kind === 'func' || p.kind === 'param') {
    const t0 = p.tMin ?? (p.kind === 'param' ? 0 : -2), t1 = p.tMax ?? (p.kind === 'param' ? 6.283 : 2);
    for (let i = 0; i <= 80; i++) { const v = evalCurve(p, t0 + ((t1 - t0) * i) / 80); if (Number.isFinite(v.x) && Number.isFinite(v.y)) pts.push(v); }
  }
  return pts;
}

function computePolylineIntersections(a: { x: number; y: number }[], b: { x: number; y: number }[]): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  for (let i = 0; i < a.length - 1; i++) for (let j = 0; j < b.length - 1; j++) {
    const p1 = a[i], p2 = a[i + 1], p3 = b[j], p4 = b[j + 1];
    const den = (p1.x - p2.x) * (p3.y - p4.y) - (p1.y - p2.y) * (p3.x - p4.x);
    if (Math.abs(den) < 1e-8) continue;
    const t = ((p1.x - p3.x) * (p3.y - p4.y) - (p1.y - p3.y) * (p3.x - p4.x)) / den;
    const u = -((p1.x - p2.x) * (p1.y - p3.y) - (p1.y - p2.y) * (p1.x - p3.x)) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) {
      const ix = p1.x + t * (p2.x - p1.x), iy = p1.y + t * (p2.y - p1.y);
      if (!out.some((o) => Math.hypot(o.x - ix, o.y - iy) < 0.08)) out.push({ x: ix, y: iy });
    }
  }
  return out;
}

function computeExternalTangents(ext: { x: number; y: number }, curve: TikzPathObj): { x: number; y: number; param: number }[] {
  if (curve.kind === 'circle' || curve.kind === 'ellipse') {
    const cx = curve.cx || 0, cy = curve.cy || 0, rx = curve.kind === 'circle' ? (curve.r || 1) : (curve.rx || 2), ry = curve.kind === 'circle' ? (curve.r || 1) : (curve.ry || 1);
    const dx = (ext.x - cx) / rx, dy = (ext.y - cy) / ry, d2 = dx * dx + dy * dy;
    if (d2 <= 1.0001) return [];
    const base = Math.atan2(dy, dx), delta = Math.acos(1 / Math.sqrt(d2));
    return [base + delta, base - delta].map((ang) => ({ x: cx + rx * Math.cos(ang), y: cy + ry * Math.sin(ang), param: (ang * 180) / Math.PI }));
  }
  if (curve.kind === 'func' || curve.kind === 'param') {
    const t0 = curve.tMin ?? -2, t1 = curve.tMax ?? 2, roots: { x: number; y: number; param: number }[] = [];
    const crossAt = (t: number) => { const p = evalCurve(curve, t), pm = evalCurve(curve, t - 1e-4), pp = evalCurve(curve, t + 1e-4); return (p.x - ext.x) * (pp.y - pm.y) - (p.y - ext.y) * (pp.x - pm.x); };
    let prevT = t0, prevV = crossAt(t0);
    for (let i = 1; i <= 160; i++) {
      const curT = t0 + ((t1 - t0) * i) / 160, curV = crossAt(curT);
      if (Number.isFinite(prevV) && Number.isFinite(curV) && prevV * curV <= 0) {
        let a = prevT, b = curT, va = prevV;
        for (let k = 0; k < 24; k++) { const mid = (a + b) / 2, vm = crossAt(mid); if (va * vm <= 0) b = mid; else { a = mid; va = vm; } }
        const rt = (a + b) / 2, pt = evalCurve(curve, rt);
        if (!roots.some((r) => Math.hypot(r.x - pt.x, r.y - pt.y) < 0.08)) roots.push({ x: pt.x, y: pt.y, param: rt });
      }
      prevT = curT; prevV = curV;
    }
    return roots.slice(0, 2);
  }
  return [];
}

function projectPoint(scene: TikzScene, pt: TikzPoint) {
  if (!scene.is3d || pt.z == null) return { x: pt.x, y: pt.y };
  const az = (scene.projAz * Math.PI) / 180, el = (scene.projEl * Math.PI) / 180;
  return { x: pt.x * Math.cos(az) - pt.y * Math.sin(az), y: (pt.x * Math.sin(az) + pt.y * Math.cos(az)) * Math.sin(el) + pt.z * Math.cos(el) };
}

export function generateTikzSource(scene: TikzScene): string {
  const revised = reviseTikz(scene);
  if (revised !== undefined) return revised;
  const lines = [`\\begin{tikzpicture}${scene.is3d ? '[line cap=round, line join=round]' : '[scale=1, line cap=round, line join=round]'}`];
  if (scene.showGrid) lines.push('  \\draw[very thin, gray!25] (-3,-2) grid (3,2);');
  const emitPoint = (pt: TikzPoint) => {
    if (!Number.isFinite(pt.x + pt.y + (pt.z ?? 0))) throw Error('Invalid point');
    lines.push(pt.constructedSource ? `  ${pt.constructedSource}` : scene.is3d && pt.z != null ? `  \\coordinate (${pt.name}) at (${fmtNum(pt.x)}, ${fmtNum(pt.y)}, ${fmtNum(pt.z)});` : `  \\coordinate (${pt.name}) at (${fmtNum(pt.x)}, ${fmtNum(pt.y)});`);
    lines.push(`  \\fill (${pt.name}) circle (1.6pt);`);
    if (pt.label) lines.push(`  \\node${pt.labelDx || pt.labelDy ? `[xshift=${fmtNum(pt.labelDx)}pt, yshift=${fmtNum(pt.labelDy)}pt]` : ''} at (${pt.name}) {$${pt.label}$};`);
  };
  // Declare intersections only after both named paths, before any subsequent
  // segment that consumes them. Plain drawings do not require intersections.
  const pending = new Map<TikzPoint, string[]>();
  const named = new Set<string>(), drawn = new Set<string>();
  for (const pt of scene.points) {
    if (!pt.constructedSource) { emitPoint(pt); continue; }
    const deps = /of=([a-zA-Z0-9_-]+) and ([a-zA-Z0-9_-]+),/.exec(pt.constructedSource);
    if (!deps) throw Error('Invalid intersection');
    pending.set(pt, [deps[1], deps[2]]);
    named.add(deps[1]); named.add(deps[2]);
  }
  for (const p of scene.paths) {
    if (p.kind === 'circle' && p.r !== undefined && (!Number.isFinite(p.r) || p.r <= 0)) throw Error('Invalid circle radius');
    if (p.kind === 'tangent' && !scene.paths.some(q => q.id === p.tangentCurveId)) throw Error('Missing tangent target');
    if ((p.kind === 'segment' || p.kind === 'bezier') &&
        (!scene.points.some(q => q.id === p.fromId) || !scene.points.some(q => q.id === p.toId))) throw Error('Missing point');
    const sp: string[] = [];
    if (p.arrow && p.arrow !== 'none') sp.push(p.arrow);
    if (p.dash === 'dashed' || p.dash === 'dotted') sp.push(p.dash);
    else if (p.dash === 'custom' && p.customDash) { sp.push(`dash pattern=${p.customDash}`); if (p.dashPhase) sp.push(`dash phase=${p.dashPhase}`); }
    if (named.has(p.id)) sp.push(`name path=${p.id}`);
    const st = sp.length ? `[${sp.join(', ')}]` : '';
    const ptBy = (id?: string) => scene.points.find((q) => q.id === id);
    if (p.kind === 'segment') { const a = ptBy(p.fromId), b = ptBy(p.toId); if (a && b) lines.push(`  \\draw${st} (${a.name}) -- (${b.name});`); }
    else if (p.kind === 'circle') lines.push(`  \\draw${st} (${fmtNum(p.cx || 0)}, ${fmtNum(p.cy || 0)}) circle (${fmtNum(p.r || 1)});`);
    else if (p.kind === 'ellipse') lines.push(`  \\draw${st} (${fmtNum(p.cx || 0)}, ${fmtNum(p.cy || 0)}) ellipse (${fmtNum(p.rx || 2)} and ${fmtNum(p.ry || 1)});`);
    else if (p.kind === 'bezier') { const a = ptBy(p.fromId), b = ptBy(p.toId); if (a && b) lines.push(`  \\draw${st} (${a.name}) .. controls (${fmtNum(p.c1x ?? 0)}, ${fmtNum(p.c1y ?? 1)}) and (${fmtNum(p.c2x ?? 1)}, ${fmtNum(p.c2y ?? 1)}) .. (${b.name});`); }
    else if (p.kind === 'func' || p.kind === 'param') {
      const pair = p.kind === 'param', [a,b] = curveArguments(p);
      if (!a || (pair && !b)) throw Error('Invalid curve');
      const coordinates = pair ? `{${a.pgf}}, {${b!.pgf}}` : `\\x, {${a.pgf}}`;
      lines.push(`  \\draw${st} plot[domain=${fmtNum(p.tMin ?? (pair ? 0 : -2))}:${fmtNum(p.tMax ?? (pair ? 6.283 : 2))}, samples=60] (${coordinates});`);
    }
    else if (p.kind === 'tangent' && p.tangentCurveId) {
      const c = scene.paths.find((q) => q.id === p.tangentCurveId);
      if (c) {
        const t = p.tangentParam ?? 0, pt = evalCurve(c, t), p1 = evalCurve(c, t - 1e-4), p2 = evalCurve(c, t + 1e-4);
        const vx = p2.x - p1.x, vy = p2.y - p1.y, len = Math.hypot(vx, vy) || 1, ux = (vx / len) * 1.4, uy = (vy / len) * 1.4;
        lines.push(`  \\draw${st} (${fmtNum(pt.x - ux)}, ${fmtNum(pt.y - uy)}) -- (${fmtNum(pt.x + ux)}, ${fmtNum(pt.y + uy)});`);
      }
    }
    drawn.add(p.id);
    for (const [pt, deps] of pending) if (deps.every(id => drawn.has(id))) {
      emitPoint(pt);
      pending.delete(pt);
    }
  }
  if (pending.size) throw Error('Missing intersection path');
  lines.push('\\end{tikzpicture}\n');
  const result = lines.join('\n');
  if (!completeTikzPicture(result)) throw Error('Invalid picture');
  return result;
}


// The native snippet target is reused. Never race a previous invocation still
// finishing after its window closed with a newer request for that same file.
let previewBusy = false;
let nextPreview: (() => void) | undefined;

export function openTikzWorkbench(opts: { existingSource?: string; workDir: string; engine: string; current?: () => boolean; onApply: (latex: string) => void }): void {
  const existing = opts.existingSource !== undefined;
  const scene: TikzScene = existing ? parseExistingTikz(opts.existingSource!) : {
    points: [{ id: 'pt_1', name: 'A', x: -1.6, y: -0.6, label: 'A', labelDx: -10, labelDy: -10 }, { id: 'pt_2', name: 'B', x: 1.6, y: 0.8, label: 'B', labelDx: 10, labelDy: 8 }],
    paths: [{ id: 'p_1', kind: 'segment', fromId: 'pt_1', toId: 'pt_2', arrow: '->', dash: 'solid' }, { id: 'p_2', kind: 'circle', cx: 0, cy: 0, r: 1.2, dash: 'dashed' }],
    is3d: false, projAz: 35, projEl: 25, showGrid: true,
  };
  let selectedPtId: string | null = null, selectedPathId: string | null = null, activeTab: 'canvas' | 'source' | 'pdf' = 'canvas', statusHint = '';
  let dragMode: null | { kind: 'point' | 'label'; id: string; startX: number; startY: number; origX: number; origY: number } = null;
  const undoStack: string[] = [];
  const pushUndo = () => { undoStack.push(JSON.stringify(scene)); if (undoStack.length > 40) undoStack.shift(); };
  let cancelPreview = () => {};
  const listeners: (() => void)[] = [];
  let rendered = '', manual = false, valid = true;

  const onMove = (ev: MouseEvent) => {
    if (!dragMode) return;
    const pt = scene.points.find((q) => q.id === dragMode!.id); if (!pt) return;
    if (dragMode.kind === 'label') { const u = clientToSvg(ev.clientX, ev.clientY); pt.labelDx = dragMode.origX + (u.sx - dragMode.startX); pt.labelDy = dragMode.origY - (u.sy - dragMode.startY); }
    else if (pt.onCurveId) {
      const pos = fromSvg(ev.clientX, ev.clientY), c = scene.paths.find((p) => p.id === pt.onCurveId);
      if (c && (c.kind === 'circle' || c.kind === 'ellipse')) pt.curveParam = (Math.atan2(pos.y - (c.cy || 0), pos.x - (c.cx || 0)) * 180) / Math.PI;
      else if (c) pt.curveParam = Math.max(c.tMin ?? -2, Math.min(c.tMax ?? 2, pos.x));
    } else { const pos = fromSvg(ev.clientX, ev.clientY); pt.x = Math.round(pos.x * 20) / 20; pt.y = Math.round(pos.y * 20) / 20; }
    renderCanvas();
  };
  const onUp = () => { if (dragMode) renderInspector(); dragMode = null; };
  window.addEventListener('mousemove', onMove); window.addEventListener('mouseup', onUp);

  const { box, close, isOpen } = mountModal({
    boxStyle: 'width:948px;height:664px',
    onClose: () => {
      cancelPreview();
      for (const off of listeners) off();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    },
    html: `<div class="workbench-head"><strong style="font-size:13.2px;font-weight:600;color:var(--ink-primary)">${t('tikz.tikzDrawing')}</strong><div class="seg-control" role="tablist"><button type="button" class="active" id="tk-tab-canvas">${t('tikz.canvas')}</button><button type="button" id="tk-tab-source">${t('pdfSourceBtn')}</button><button type="button" id="tk-tab-pdf">${t('tikz.preview')}</button></div></div>
      <div class="workbench-subbar"><div class="studio-dock">
        <button class="studio-tool-btn" id="tk-add-pt">${TIKZ_ICONS.point}<span>${t('tikz.point')}</span></button><button class="studio-tool-btn" id="tk-add-seg">${TIKZ_ICONS.segment}<span>${t('tikz.segment')}</span></button><button class="studio-tool-btn" id="tk-add-circ">${TIKZ_ICONS.circle}<span>${t('tikz.circle')}</span></button><button class="studio-tool-btn" id="tk-add-func">${TIKZ_ICONS.curve}<span>${t('tikz.curve')}</span></button><span class="studio-dock-sep" aria-hidden="true"></span>
        <button class="studio-tool-btn" id="tk-const-curvept">${TIKZ_ICONS.pointOnCurve}<span>${t('tikz.onCurve')}</span></button><button class="studio-tool-btn" id="tk-const-tan">${TIKZ_ICONS.tangent}<span>${t('tikz.tangent')}</span></button><button class="studio-tool-btn" id="tk-const-int">${TIKZ_ICONS.intersect}<span>${t('tikz.intersect')}</span></button><span class="studio-dock-sep" aria-hidden="true"></span>
        <button class="studio-tool-btn" id="tk-undo">${TIKZ_ICONS.undo}<span>${t('menuUndo')}</span></button>
      </div></div>
      <div class="workbench-body"><div class="workbench-preview" style="padding:14px;position:relative"><svg id="tk-svg" viewBox="-260 -190 520 380" style="width:100%;height:100%;background:#ffffff;border-radius:9px;box-shadow:var(--shadow-card);cursor:crosshair"></svg><div id="tk-coord-badge" class="tk-coord-badge">x 0.00 · y 0.00</div><textarea id="tk-src" style="display:none;width:100%;height:100%;border:1px solid var(--border);border-radius:9px;padding:12px;background:var(--bg-sidebar);font-family:var(--editor-font);font-size:13px;resize:none;outline:none"></textarea><div id="tk-pdf-box" style="display:none;width:100%;height:100%;overflow:auto;align-items:center;justify-content:center;background:#ffffff;border-radius:9px;box-shadow:var(--shadow-card)"></div></div><div class="workbench-inspector" id="tk-insp"></div></div>
      <div class="workbench-foot"><span id="tk-status" style="font-size:12px;color:var(--ink-secondary)"></span><div style="display:flex;gap:8px"><button class="btn-subtle" id="tk-cancel">${t('setCancel')}</button><button class="btn-save" id="tk-apply">${t('beamer.apply')}</button></div></div>`,
  });

  const svgEl = box.querySelector('#tk-svg') as SVGSVGElement, coordBadge = qs(box, '#tk-coord-badge'), srcEl = qs<HTMLTextAreaElement>(box, '#tk-src'), pdfBox = qs(box, '#tk-pdf-box'), inspEl = qs(box, '#tk-insp'), statusEl = qs(box, '#tk-status');
  const apply = qs<HTMLButtonElement>(box, '#tk-apply');
  const canvasTab = qs<HTMLButtonElement>(box, '#tk-tab-canvas');
  const pdfTab = qs<HTMLButtonElement>(box, '#tk-tab-pdf');
  const toolbar = qs(box, '.workbench-subbar');
  const current = () => isOpen() && (opts.current?.() ?? true);
  qs(box, '#tk-cancel').onclick = close;
  if (scene.readOnly) {
    for (const el of [canvasTab, pdfTab, svgEl, coordBadge, toolbar, inspEl, apply]) el.style.display = 'none';
    selectSegment(qs(box, '#tk-tab-source'));
    srcEl.readOnly = true;
    srcEl.style.display = '';
    srcEl.value = opts.existingSource!;
    statusEl.textContent = t('tikz.sourceOnly');
    return;
  }
  if (existing) {
    for (const el of toolbar.querySelectorAll<HTMLElement>('button:not(#tk-undo), .studio-dock-sep')) el.style.display = 'none';
  }
  const check = () => {
    const stale = !current();
    apply.disabled = !valid || stale;
    pdfTab.disabled = apply.disabled || activeTab === 'pdf';
    canvasTab.disabled = manual;
    statusEl.textContent = stale ? t('tikz.stale') : !valid ? t('tikz.invalid') : statusHint;
    qs<HTMLButtonElement>(box, '#tk-undo').disabled = !undoStack.length;
  };
  const SCALE = 58, toSvg = (x: number, y: number) => ({ sx: x * SCALE, sy: -y * SCALE });
  const clientToSvg = (cx: number, cy: number) => {
    const ctm = svgEl.getScreenCTM();
    if (ctm && typeof DOMPoint !== 'undefined') { const p = new DOMPoint(cx, cy).matrixTransform(ctm.inverse()); return { sx: p.x, sy: p.y }; }
    const r = svgEl.getBoundingClientRect(); return { sx: ((cx - r.left) / r.width) * 520 - 260, sy: ((cy - r.top) / r.height) * 380 - 190 };
  };
  const fromSvg = (cx: number, cy: number) => { const u = clientToSvg(cx, cy); return { x: u.sx / SCALE, y: -u.sy / SCALE }; };

  const renderCanvas = () => {
    for (const pt of scene.points) if (pt.onCurveId && pt.curveParam != null) { const c = scene.paths.find((p) => p.id === pt.onCurveId); if (c) Object.assign(pt, evalCurve(c, pt.curveParam)); }
    const pitch = SCALE / 4;
    let html = `<defs><marker id="tk-arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 1.5 L 10 5 L 0 8.5 z" fill="#1c1917"/></marker>${scene.showGrid ? `<pattern id="tk-dots" width="${pitch}" height="${pitch}" patternUnits="userSpaceOnUse"><circle cx="${(pitch / 2).toFixed(2)}" cy="${(pitch / 2).toFixed(2)}" r="0.95" fill="rgba(28,25,23,0.24)"/></pattern>` : ''}</defs>`;
    if (scene.showGrid) html += `<g pointer-events="none"><rect x="-260" y="-190" width="520" height="380" fill="url(#tk-dots)"/><line x1="-260" y1="0" x2="260" y2="0" stroke="rgba(28,25,23,0.13)" stroke-width="0.9"/><line x1="0" y1="-190" x2="0" y2="190" stroke="rgba(28,25,23,0.13)" stroke-width="0.9"/></g>`;
    for (const p of scene.paths) {
      const sel = p.id === selectedPathId, stroke = sel ? '#c2410c' : '#18181b', sw = sel ? 2.2 : 1.5;
      const dash = p.dash === 'dashed' ? 'stroke-dasharray="6 4"' : p.dash === 'dotted' ? 'stroke-dasharray="2 3"' : p.dash === 'custom' ? 'stroke-dasharray="8 3 2 3"' : '';
      const mkE = p.arrow === '->' || p.arrow === '<->' ? 'marker-end="url(#tk-arr)"' : '', mkS = p.arrow === '<->' ? 'marker-start="url(#tk-arr)"' : '';
      if (p.kind === 'tangent' && p.tangentCurveId) {
        const c = scene.paths.find((q) => q.id === p.tangentCurveId);
        if (c) {
          const t = p.tangentParam ?? 0, pt = evalCurve(c, t), p1 = evalCurve(c, t - 1e-4), p2 = evalCurve(c, t + 1e-4);
          const vx = p2.x - p1.x, vy = p2.y - p1.y, len = Math.hypot(vx, vy) || 1;
          const a = toSvg(pt.x - (vx / len) * 1.4, pt.y - (vy / len) * 1.4), b = toSvg(pt.x + (vx / len) * 1.4, pt.y + (vy / len) * 1.4);
          html += `<line data-path="${p.id}" x1="${a.sx}" y1="${a.sy}" x2="${b.sx}" y2="${b.sy}" stroke="${stroke}" stroke-width="${sw}" ${dash}/>`;
        }
      } else {
        const poly = samplePathPolyline(scene, p);
        if (poly.length >= 2) html += `<polyline data-path="${p.id}" points="${poly.map((q) => { const s = toSvg(q.x, q.y); return `${s.sx.toFixed(1)},${s.sy.toFixed(1)}`; }).join(' ')}" fill="none" stroke="${stroke}" stroke-width="${sw}" ${dash} ${mkS} ${mkE}/>`;
      }
    }
    for (const pt of scene.points) {
      const pr = projectPoint(scene, pt), s = toSvg(pr.x, pr.y), sel = pt.id === selectedPtId;
      html += `<circle data-pt="${pt.id}" cx="${s.sx}" cy="${s.sy}" r="${sel ? 5.5 : 4}" fill="${sel ? '#c2410c' : '#18181b'}" style="cursor:move"/>`;
      if (pt.label) html += `<text data-lbl="${pt.id}" x="${s.sx + pt.labelDx}" y="${s.sy - pt.labelDy}" font-size="13" font-family="KaTeX_Math, serif" font-style="italic" fill="${sel ? '#c2410c' : '#18181b'}" style="cursor:grab;user-select:none">${escHtml(pt.label)}</text>`;
    }
    svgEl.innerHTML = html;
    try { rendered = generateTikzSource(scene); valid = true; }
    catch { valid = false; }
    srcEl.value = rendered;
    srcEl.readOnly = !valid;
    check();
  };

  const renderInspector = () => {
    inspEl.innerHTML = `<div class="settings-section"><div class="settings-group-title">${t('tikz.canvasProjection')}</div><div class="settings-card"><div class="settings-card-row"><label class="toggle-row"><span>${t('tikz.showGrid')}</span><input type="checkbox" id="tki-grid" ${scene.showGrid ? 'checked' : ''} /></label></div><div class="settings-card-row"><label class="toggle-row"><span>${t('tikz.3dXyzProjection')}</span><input type="checkbox" id="tki-3d" ${scene.is3d ? 'checked' : ''} /></label></div></div></div>`;
    qs<HTMLInputElement>(inspEl, '#tki-grid').onchange = (e) => { scene.showGrid = (e.target as HTMLInputElement).checked; renderCanvas(); };
    qs<HTMLInputElement>(inspEl, '#tki-3d').onchange = (e) => { scene.is3d = (e.target as HTMLInputElement).checked; renderCanvas(); renderInspector(); };
    if (existing) qs(inspEl, '.settings-section').style.display = 'none';
    const pt = selectedPtId ? scene.points.find((q) => q.id === selectedPtId) : null;
    const pa = !pt && selectedPathId ? scene.paths.find((q) => q.id === selectedPathId) : null;
    if (pt) {
      const sec = document.createElement('div'); sec.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:10px';
      sec.innerHTML = `
        <div class="settings-group-title">${t('tikz.point2')}${escHtml(pt.name)}</div>
        <div class="settings-field-row">
          <span class="settings-field-label" style="width:58px;flex-basis:58px">${t('tikz.label')}</span>
          <input class="settings-search" id="pt-lbl" value="${escHtml(pt.label)}" />
        </div>
        <div class="settings-field-row">
          <span class="settings-field-label" style="width:58px;flex-basis:58px">X / Y</span>
          <input type="number" step="0.2" class="settings-num" id="pt-x" value="${fmtNum(pt.x)}" ${pt.isReadOnly ? 'disabled' : ''} />
          <input type="number" step="0.2" class="settings-num" id="pt-y" value="${fmtNum(pt.y)}" ${pt.isReadOnly ? 'disabled' : ''} />
        </div>
        ${scene.is3d ? `<div class="settings-field-row"><span class="settings-field-label" style="width:58px;flex-basis:58px">Z</span><input type="number" step="0.2" class="settings-num" id="pt-z" value="${fmtNum(pt.z ?? 0)}" /></div>` : ''}
        ${pt.onCurveId ? `<div class="settings-field-row"><span class="settings-field-label" style="width:58px;flex-basis:58px">${t('tikz.param')}</span><input type="number" step="5" class="settings-num" id="pt-t" value="${fmtNum(pt.curveParam ?? 0)}" /></div>` : ''}
        <button class="btn-subtle" id="pt-del" style="color:var(--accent-danger)">${t('tikz.deletePoint')}</button>`;
      if (existing) {
        if (!pt.label) qs(sec, '#pt-lbl').parentElement!.style.display = 'none';
        qs(sec, '#pt-del').style.display = 'none';
      }
      qs<HTMLInputElement>(sec, '#pt-lbl').oninput = (e) => { pt.label = (e.target as HTMLInputElement).value; renderCanvas(); };
      for (const axis of ['x', 'y'] as const) {
        const field = qs<HTMLInputElement>(sec, '#pt-' + axis);
        field.value = String(pt[axis]);
        field.oninput = () => { pt[axis] = field.valueAsNumber; renderCanvas(); };
      }
      sec.querySelector<HTMLInputElement>('#pt-z')?.addEventListener('input', (e) => { pt.z = parseFloat((e.target as HTMLInputElement).value) || 0; renderCanvas(); });
      sec.querySelector<HTMLInputElement>('#pt-t')?.addEventListener('input', (e) => { pt.curveParam = parseFloat((e.target as HTMLInputElement).value) || 0; renderCanvas(); });
      qs(sec, '#pt-del').onclick = () => { pushUndo(); scene.points = scene.points.filter((q) => q.id !== pt.id); scene.paths = scene.paths.filter((p) => p.fromId !== pt.id && p.toId !== pt.id); selectedPtId = null; renderCanvas(); renderInspector(); };
      inspEl.appendChild(sec);
    } else if (pa && (!existing || pa.kind === 'circle')) {
      const sec = document.createElement('div'); sec.style.cssText = 'display:flex;flex-direction:column;gap:8px;margin-top:10px';
      sec.innerHTML = `
        <div class="settings-group-title">${t('tikz.path')} (${escHtml(pa.kind)})</div>
        <div class="settings-field-row">
          <span class="settings-field-label" style="width:58px;flex-basis:58px">${t('tikz.stroke')}</span>
          <select class="settings-select" id="pa-dash">
            <option value="solid" ${pa.dash === 'solid' ? 'selected' : ''}>${t('tikz.solid')}</option>
            <option value="dashed" ${pa.dash === 'dashed' ? 'selected' : ''}>${t('tikz.dashed')}</option>
            <option value="dotted" ${pa.dash === 'dotted' ? 'selected' : ''}>${t('tikz.dotted')}</option>
            <option value="custom" ${pa.dash === 'custom' ? 'selected' : ''}>${t('tikz.customDash')}</option>
          </select>
        </div>
        ${pa.dash === 'custom' ? `<div class="settings-field-row"><span class="settings-field-label" style="width:58px;flex-basis:58px">${t('tikz.pattern')}</span><input class="settings-search" id="pa-cdash" value="${escHtml(pa.customDash || 'on 4pt off 2pt')}" /></div>` : ''}
        ${pa.kind === 'circle' ? `<div class="settings-field-row"><span class="settings-field-label" style="width:58px;flex-basis:58px">${t('tikz.radius')}</span><input type="number" step="0.1" class="settings-num" id="pa-r" value="${pa.r ?? 1}" /></div>` : ''}
        ${pa.kind === 'func' || pa.kind === 'param' ? `<div class="settings-field-row"><span class="settings-field-label" style="width:58px;flex-basis:58px">${t('tikz.expr')}</span><input class="settings-search" id="pa-expr" value="${escHtml(pa.expr || '')}" /></div>` : ''}
        <button class="btn-subtle" id="pa-del" style="color:var(--accent-danger)">${t('tikz.deletePath')}</button>`;
      qs<HTMLSelectElement>(sec, '#pa-dash').onchange = (e) => { pa.dash = (e.target as HTMLSelectElement).value as TikzDashStyle; renderCanvas(); renderInspector(); };
      sec.querySelector<HTMLInputElement>('#pa-cdash')?.addEventListener('input', (e) => { pa.customDash = (e.target as HTMLInputElement).value; renderCanvas(); });
      if (existing) {
        qs(sec, '#pa-dash').parentElement!.style.display = 'none';
        qs(sec, '#pa-del').style.display = 'none';
      }
      sec.querySelector<HTMLInputElement>('#pa-r')?.addEventListener('input', (e) => { pa.r = (e.target as HTMLInputElement).valueAsNumber; renderCanvas(); });
      sec.querySelector<HTMLInputElement>('#pa-expr')?.addEventListener('input', (e) => { pa.expr = (e.target as HTMLInputElement).value; renderCanvas(); });
      qs(sec, '#pa-del').onclick = () => { pushUndo(); scene.paths = scene.paths.filter((q) => q.id !== pa.id); selectedPathId = null; renderCanvas(); renderInspector(); };
      inspEl.appendChild(sec);
    }
  };

  inspEl.addEventListener('focusin', ev => {
    if (ev.target instanceof HTMLInputElement && ev.target.type !== 'checkbox') pushUndo();
  });
  svgEl.addEventListener('mousemove', (ev) => { const p = fromSvg(ev.clientX, ev.clientY); coordBadge.textContent = `x ${p.x.toFixed(2)} · y ${p.y.toFixed(2)}`; });
  svgEl.addEventListener('mousedown', (ev) => {
    const t = ev.target as Element, lblId = t.getAttribute('data-lbl'), ptId = t.getAttribute('data-pt'), pathId = t.getAttribute('data-path');
    if (existing && lblId) { selectedPtId = lblId; selectedPathId = null; renderInspector(); return; }
    if (lblId) { const pt = scene.points.find((q) => q.id === lblId); if (!pt) return; pushUndo(); selectedPtId = pt.id; selectedPathId = null; const u = clientToSvg(ev.clientX, ev.clientY); dragMode = { kind: 'label', id: pt.id, startX: u.sx, startY: u.sy, origX: pt.labelDx, origY: pt.labelDy }; }
    else if (ptId) { const pt = scene.points.find((q) => q.id === ptId); if (!pt) return; pushUndo(); selectedPtId = pt.id; selectedPathId = null; if (!pt.isReadOnly) dragMode = { kind: 'point', id: pt.id, startX: ev.clientX, startY: ev.clientY, origX: pt.x, origY: pt.y }; }
    else if (pathId) { selectedPathId = pathId; selectedPtId = null; } else return;
    renderCanvas(); renderInspector();
  });

  const nextName = () => {
    const used = new Set(scene.points.map(p => p.name));
    for (let i = 0; ; i++) {
      const name = String.fromCharCode(65 + i % 26) + (i >= 26 ? Math.floor(i / 26) : '');
      if (!used.has(name)) return name;
    }
  };
  const curve = (p: TikzPathObj) => p.kind === 'circle' || p.kind === 'ellipse' || p.kind === 'func' || p.kind === 'param';
  const pickCurve = () => scene.paths.find(p => p.id === selectedPathId && curve(p)) || scene.paths.find(curve);
  qs(box, '#tk-add-pt').onclick = () => { pushUndo(); const name = nextName(), pt: TikzPoint = { id: `pt_${Date.now()}`, name, x: 0.4 * (scene.points.length % 4), y: 0.5, z: scene.is3d ? 0.5 : undefined, label: name, labelDx: 8, labelDy: 8 }; scene.points.push(pt); selectedPtId = pt.id; selectedPathId = null; renderCanvas(); renderInspector(); };
  qs(box, '#tk-add-seg').onclick = () => { if (scene.points.length < 2) { statusHint = t('tikz.createAtLeastTwo'); renderCanvas(); return; } pushUndo(); const p: TikzPathObj = { id: `p_${Date.now()}`, kind: 'segment', fromId: scene.points[scene.points.length - 2].id, toId: scene.points[scene.points.length - 1].id, arrow: 'none', dash: 'solid' }; scene.paths.push(p); selectedPathId = p.id; selectedPtId = null; renderCanvas(); renderInspector(); };
  qs(box, '#tk-add-circ').onclick = () => { pushUndo(); const p: TikzPathObj = { id: `p_${Date.now()}`, kind: 'circle', cx: 0, cy: 0, r: 1.4, dash: 'solid' }; scene.paths.push(p); selectedPathId = p.id; selectedPtId = null; renderCanvas(); renderInspector(); };
  qs(box, '#tk-add-func').onclick = () => { pushUndo(); const p: TikzPathObj = { id: `p_${Date.now()}`, kind: 'func', expr: '0.35*x^2 - 0.8', tMin: -2.5, tMax: 2.5, dash: 'solid' }; scene.paths.push(p); selectedPathId = p.id; selectedPtId = null; renderCanvas(); renderInspector(); };
  qs(box, '#tk-const-curvept').onclick = () => { const c = pickCurve(); if (!c) { statusHint = t('tikz.addACircleOr'); renderCanvas(); return; } pushUndo(); const name = nextName(), param = c.kind === 'circle' || c.kind === 'ellipse' ? 45 : 0.8, pos = evalCurve(c, param); const pt: TikzPoint = { id: `pt_${Date.now()}`, name, x: pos.x, y: pos.y, label: name, labelDx: 8, labelDy: 8, onCurveId: c.id, curveParam: param }; scene.points.push(pt); selectedPtId = pt.id; selectedPathId = null; statusHint = t('tikz.createdPointOn', { id: c.id, name }); renderCanvas(); renderInspector(); };
  qs(box, '#tk-const-tan').onclick = () => {
    const ext = selectedPtId ? scene.points.find((q) => q.id === selectedPtId) : null, c = pickCurve();
    if (!c) { statusHint = t('tikz.addACurveOr'); renderCanvas(); return; }
    if (ext && !ext.onCurveId) {
      const cands = computeExternalTangents(ext, c); if (!cands.length) { statusHint = t('tikz.pointIsInsideCurve'); renderCanvas(); return; }
      pushUndo(); const name = nextName(), pt: TikzPoint = { id: `pt_${Date.now()}`, name, x: cands[0].x, y: cands[0].y, label: name, labelDx: 8, labelDy: 8, isReadOnly: true };
      scene.points.push(pt); scene.paths.push({ id: `p_${Date.now()}_t`, kind: 'segment', fromId: ext.id, toId: pt.id, dash: 'solid', tangentCurveId: c.id, tangentExternalPtId: ext.id });
      statusHint = t('tikz.constructedTangentFrom', { name: ext.name, name2: name });
    } else { pushUndo(); const param = ext?.curveParam ?? (c.kind === 'circle' || c.kind === 'ellipse' ? 45 : 0.8); scene.paths.push({ id: `p_${Date.now()}_t`, kind: 'tangent', dash: 'solid', tangentCurveId: c.id, tangentParam: param }); statusHint = t('tikz.constructedTangentT', { v0: fmtNum(param) }); }
    renderCanvas(); renderInspector();
  };
  qs(box, '#tk-const-int').onclick = () => {
    if (scene.paths.length < 2) { statusHint = t('tikz.needAtLeastTwo'); renderCanvas(); return; }
    const pA = scene.paths[scene.paths.length - 2], pB = scene.paths[scene.paths.length - 1], hits = computePolylineIntersections(samplePathPolyline(scene, pA), samplePathPolyline(scene, pB));
    if (!hits.length) { statusHint = t('tikz.noIntersectionFoundIn'); renderCanvas(); return; }
    pushUndo(); const name = nextName();
    scene.points.push({ id: `pt_${Date.now()}`, name, x: hits[0].x, y: hits[0].y, label: name, labelDx: 8, labelDy: 8, isReadOnly: true, constructedSource: `\\path [name intersections={of=${pA.id} and ${pB.id}, by={${name}}}];` });
    statusHint = t('tikz.constructedIntersection', { name }); renderCanvas(); renderInspector();
  };
  qs(box, '#tk-undo').onclick = () => { const prev = undoStack.pop(); if (prev) { Object.assign(scene, JSON.parse(prev)); renderCanvas(); renderInspector(); } };

  srcEl.oninput = () => {
    manual = srcEl.value !== rendered.replace(/\r\n?/g, '\n');
    valid = completeTikzPicture(srcEl.value);
    check();
  };
  const source = () => manual ? srcEl.value : rendered;
  const setTab = (tab: 'canvas' | 'source' | 'pdf') => {
    if (tab === 'canvas' && manual || tab === 'pdf' && (!current() || !valid)) { check(); return; }
    cancelPreview();
    dragMode = null;
    activeTab = tab;
    selectSegment(qs(box, `#tk-tab-${tab}`));
    toolbar.inert = inspEl.inert = tab !== 'canvas';
    svgEl.style.display = coordBadge.style.display = tab === 'canvas' ? '' : 'none';
    srcEl.style.display = tab === 'source' ? '' : 'none';
    pdfBox.style.display = tab === 'pdf' ? 'flex' : 'none';
    check();
    if (tab !== 'pdf') return;

    const latex = source();
    const task = new AbortController();
    const active = () => !task.signal.aborted && current() && source() === latex;
    let shown: HTMLCanvasElement | undefined;
    cancelPreview = () => {
      task.abort();
      if (nextPreview === start) nextPreview = undefined;
      if (shown) shown.width = shown.height = 0;
      shown = undefined;
      pdfBox.replaceChildren();
      cancelPreview = () => {};
    };
    pdfBox.textContent = t('tikz.compilingTikzPreview');
    const run = async () => {
      if (!active()) return;
      const res = await bridge.invoke<{ ok: boolean; pdfPath?: string }>('tex.compileSnippet', {
        workDir: opts.workDir, engine: opts.engine, jobTag: 'tikz_preview', baseName: 'tikz_prev',
        texSource: `\\documentclass[tikz,border=6pt]{standalone}\n\\usetikzlibrary{calc,intersections}\n\\begin{document}\n${latex}\n\\end{document}\n`,
      });
      if (!active()) return;
      if (!res?.ok || !res.pdfPath) throw Error('TikZ compilation failed');
      const job = openAuthenticPdfTask(res.pdfPath);
      let destroyed: Promise<void> | undefined;
      const release = () => { destroyed ??= job.destroy().catch(() => {}); };
      task.signal.addEventListener('abort', release, { once: true });
      try {
        const pdf = await job.promise;
        if (!active()) return;
        const page = await pdf.getPage(1);
        if (!active()) return;
        const cv = await renderPdfPageToCanvas(page, 1.8, task.signal);
        if (!active()) { cv.width = cv.height = 0; return; }
        shown = cv;
        pdfBox.replaceChildren(cv);
      } finally {
        task.signal.removeEventListener('abort', release);
        release();
        await destroyed;
      }
    };
    const start = () => {
      previewBusy = true;
      void run().catch(() => {
        if (active()) pdfBox.textContent = t('tikz.tikzPreviewFailedCheck');
      }).finally(() => {
        previewBusy = false;
        if (!task.signal.aborted && isOpen() && !current()) setTab('source');
        const next = nextPreview;
        nextPreview = undefined;
        next?.();
      });
    };
    if (previewBusy) nextPreview = start;
    else start();
  };
  const invalidate = () => {
    if (!isOpen()) return;
    if (activeTab === 'pdf') setTab('source');
    check();
  };
  listeners.push(bridge.on('file.externalChanged', invalidate), bridge.on('file.conflictDetected', invalidate));
  canvasTab.onclick = () => setTab('canvas');
  qs(box, '#tk-tab-source').onclick = () => setTab('source');
  pdfTab.onclick = () => setTab('pdf');
  apply.onclick = () => {
    if (!valid || !current()) { check(); return; }
    const latex = source();
    if (!completeTikzPicture(latex)) { valid = false; check(); return; }
    if (latex !== opts.existingSource) opts.onApply(latex);
    close();
  };
  renderCanvas(); renderInspector();
}
