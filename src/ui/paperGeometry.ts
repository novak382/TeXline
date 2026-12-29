// Keep the geometry of the shared layout. No label, path on disk or TeX text
// crosses this channel. An unsupported SVG instruction keeps the web renderer.
export function cubicPath(path: string, left: number, top: number): number[] | undefined {
  if (!path || path.length > 1400 || !Number.isFinite(left + top)) return;
  const tokens = path.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|[^\s,]/g);
  if (!tokens || tokens.length > 90 || tokens[0] !== 'M') return;
  let i = 1;
  const px = () => Number(tokens[i++]) + left, py = () => Number(tokens[i++]) + top;
  let x = px(), y = py();
  const out = [x, y];
  while (i < tokens.length) {
    const op = tokens[i++];
    if (op === 'C') {
      out.push(px(), py(), px(), py(), x = px(), y = py());
    } else {
      const startX = x, startY = y;
      if (op === 'h') x += Number(tokens[i++]);
      else if (op === 'H') x = px();
      else if (op === 'V') y = py();
      else return;
      out.push(startX, startY, x, y, x, y);
    }
  }
  return out.length >= 8 && out.every(n => Number.isFinite(n) && Math.abs(n) <= 32768) ? out : undefined;
}



export interface Stroke {
  points: number[];
  primary: boolean;
  spine?: boolean;
  tone: number;
  dashed: boolean;
  radius?: number;
}

// Send only visible paths, in the same CSS-pixel coordinates as the selected
// element. Geometry is sent once on relayout, never on an animation tick.
export function paperStrokes(svg: SVGSVGElement) {
  const { left, top } = svg.getBoundingClientRect();
  const lines: Stroke[] = [];
  for (const el of svg.children) {
    if (lines.length >= 128) return;
    const tone = el.classList.contains('pm-strong') ? 0 : el.classList.contains('pm-light') ? 1 : 2;
    if (el instanceof SVGPathElement) {
      const points = cubicPath(el.getAttribute('d') || '', left, top);
      if (!points) return;
      lines.push({ points, tone, spine: el.hasAttribute('data-pm-spine'), primary: el.hasAttribute('data-pm-link'), dashed: el.hasAttribute('stroke-dasharray') });
    } else if (el instanceof SVGCircleElement) {
      lines.push({ points: [left + el.cx.baseVal.value, top + el.cy.baseVal.value], tone,
        primary: false, dashed: false, radius: el.r.baseVal.value });
    } else return;
  }
  return lines;
}
