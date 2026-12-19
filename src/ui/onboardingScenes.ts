import { formatBooktabsLatex } from '../features/visual/tableEditor';
import { escHtml } from './dom';
import { type Lang, type MessageKey, tr } from './i18n';
import { CORE_ICON_BODY, type CoreIconName, playIcon } from './icons';

export type OnboardingSceneId = 'workspace' | 'ai' | 'sync' | 'tables' | 'beamer' | 'focus';

// On first run the editor has not necessarily requested the bundled Computer Modern fonts yet.
if (typeof document !== 'undefined') {
  void import('katex/dist/katex.min.css').catch(() => { /* System serif fallback remains readable offline. */ });
}

type SceneKey = Extract<MessageKey, `obScene.${string}`>;
type Anchor = 'start' | 'middle' | 'end';

function rect(x: number, y: number, w: number, h: number, radius: number, cls: string): string {
  return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${radius}" class="ob-v-${cls}"/>`;
}

function rule(x1: number, y1: number, x2: number, y2: number): string {
  return `<path d="M${x1} ${y1}L${x2} ${y2}" class="ob-v-hairline"/>`;
}

function text(x: number, y: number, value: string, size = 12.6, cls = 'ink', anchor: Anchor = 'start'): string {
  return `<text x="${x}" y="${y}" text-anchor="${anchor}" font-size="${size}" class="ob-v-${cls}">${escHtml(value)}</text>`;
}

function icon(name: CoreIconName, cx: number, cy: number, size = 16, tone = 'secondary'): string {
  return `<g class="ob-v-${tone}" transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${size / 16})">
    <g fill="none" stroke="currentColor" stroke-width="1.45" stroke-linecap="round" stroke-linejoin="round">${CORE_ICON_BODY[name]}</g>
  </g>`;
}

function button(x: number, y: number, width: number, caption: string, primary = false): string {
  return rect(x, y, width, 28, 7, primary ? 'ink' : 'button') +
    text(x + width / 2, y + 18.5, caption, 12.3, primary ? 'inverse' : 'medium', 'middle');
}

function sheet(x: number, width: number, fill = 'canvas'): string {
  return rect(x, 38, width, 562, 14, `${fill} ob-v-sheet`);
}

const PLAY_BODY = playIcon.replace(/^<svg[^>]*>|<\/svg>$/g, '');

function chrome(lang: Lang, slides: boolean, sidebar: boolean): string {
  return `<g class="ob-v-chrome">
    ${rect(0, 0, 1120, 36, 0, 'chrome')}
    ${sidebar ? rect(10, 4, 28, 28, 7, 'active') : ''}
    ${icon('sidebar', 24, 18, 16, sidebar ? 'ink' : 'secondary')}
    ${icon('doc', 56, 18)}
    ${text(70, 22.5, tr(lang, slides ? 'obScene.bmDeck' : 'obScene.wsFile'), 12.6, 'medium')}
    ${icon('chevron', 138, 18, 12, 'muted')}
    ${rule(154.5, 10, 154.5, 26)}
    ${text(177, 22.5, tr(lang, slides ? 'obScene.bmSingle' : 'obScene.full'), 12.6, 'ink', 'middle')}
    ${icon('chevron', 199, 18, 12, 'muted')}
    ${icon('search', 232, 18)}
    <g class="ob-v-play" transform="translate(925 12) scale(0.75)">${PLAY_BODY}</g>
    ${rect(947, 4, 28, 28, 7, 'active')}
    ${icon('dualPane', 961, 18, 16, 'dual')}
    ${icon('more', 991, 18)}
    ${rule(1007.5, 10, 1007.5, 26)}
    <g class="ob-v-controls" stroke-width="1.25" transform="translate(1019.75 12.75)">
      <path transform="scale(.875)" d="M2 6h8"/>
      <rect transform="translate(32 0) scale(.875)" x="2.2" y="2.2" width="7.6" height="7.6" rx=".8"/>
      <path transform="translate(64 0) scale(.875)" d="M2.5 2.5l7 7m0-7-7 7"/>
    </g>
  </g>`;
}

function status(lang: Lang, sync: boolean): string {
  return `<g class="ob-v-status">
    ${rect(0, 606, 1120, 24, 0, 'chrome')}
    ${text(14, 622, tr(lang, sync ? 'obScene.syncStatus' : 'obScene.compiled'), 11.6, 'secondary')}
    ${text(964, 622, tr(lang, 'obScene.ai'), 11.4, 'secondary', 'middle')}
    ${rule(983.5, 613, 983.5, 623)}
    ${text(1010, 622, tr(lang, 'obScene.auto'), 11.4, 'secondary', 'middle')}
    ${rule(1036.5, 613, 1036.5, 623)}
    ${text(1106, 622, tr(lang, 'obScene.line'), 11.4, 'secondary', 'end')}
  </g>`;
}

function desktop(lang: Lang, id: OnboardingSceneId): string {
  return rect(0, 0, 1120, 630, 0, 'chrome') +
    chrome(lang, id === 'beamer', id === 'workspace' || id === 'beamer') +
    status(lang, id === 'sync');
}

// These fixed excerpts only use a subset of the editor's TeX tokens. Keep each
// line in one text run so spaces, label offsets and the caret share the same grid.
function highlight(lines: string[]): string[] {
  const tokens = /\\(?:begin|end)\{\w+\}|\\(?:[a-zA-Z]+|.)|%.*|\$|\d+(?:\.\d+)?|[{}[\]&^_~]|[^\\%$\d{}[\]&^_~]+/g;
  let mathMode = false;
  return lines.map(line => (line.match(tokens) ?? []).map(part => {
    const value = escHtml(part);
    const span = (kind: string, content = value) => `<tspan class="ob-v-tex-${kind}">${content}</tspan>`;
    if (part.startsWith('%')) return span('comment');
    if (part === '$' || part === '\\[' || part === '\\]') {
      mathMode = part === '$' ? !mathMode : part === '\\[';
      return span('delim');
    }
    if (/^\\(begin|end)\{/.test(part)) {
      if (/\{(equation|align)\}/.test(part)) mathMode = part.startsWith('\\begin');
      const brace = value.indexOf('{');
      return span('env', value.slice(0, brace)) + span('op', '{') +
        span('env', value.slice(brace + 1, -1)) + span('op', '}');
    }
    if (part === '\\section') return span('sec');
    if (/^\\(label|eqref|ref)$/.test(part)) return span('ref');
    if (/^\\(documentclass|usepackage|newtheorem)$/.test(part)) return span('preamble');
    if (part.startsWith('\\')) return span('macro');
    if (/^[{}[\]&^_~]$/.test(part)) return span('op');
    if (mathMode && /^\d/.test(part)) return span('num');
    return value;
  }).join(''));
}

function caret(x: number, baseline: number): string {
  return rect(x, baseline - 14, 1.5, 18, .75, 'tex-ink ob-anim-caret');
}

interface CodeOptions {
  first?: number;
  active?: number;
  size?: number;
  step?: number;
  ghosts?: Record<number, string>;
  cursor?: number;
  replacement?: { line: number; render: (x: number, y: number, size: number) => string };
}

// Geist Mono has a 600-unit advance on its 1000-unit em.
function source(x: number, top: number, lines: string[], opts: CodeOptions = {}): string {
  const { first, active, size = 14, step = 23, ghosts, cursor, replacement } = opts;
  const rows = highlight(lines);
  return `<g class="ob-v-code" font-size="${size}">` + rows.map((row, i) => {
    const n = (first ?? 1) + i;
    const y = top + step * i;
    const gutter = first === undefined ? '' :
      text(x - 16, y, String(n), 11.8, n === active ? 'current' : 'tex-comment-number', 'end') +
      (n === active ? rect(x - 41, y - 9, 2, 8, 1, 'tick') : '');
    if (replacement?.line === n) return gutter + replacement.render(x, y, size);
    const ghost = ghosts?.[n];
    const suffix = ghost ? `<tspan dx="12" class="ob-v-ghost">${escHtml(ghost)}</tspan>` : '';
    const blink = cursor === n ? caret(x + lines[i].trimStart().length * size * .6 + 1, y) : '';
    return `${gutter}<text x="${x}" y="${y}" class="ob-v-tex-ink">${row}${suffix}</text>${blink}`;
  }).join('') + '</g>';
}

// KaTeX_Main keeps fences, digits and operators upright. Only variables use the math italic face.
const variable = (v: string) => `<tspan class="ob-v-variable">${v}</tspan>`;
const sub = (v: string) => `<tspan font-size="72%" baseline-shift="-.24em">${v}</tspan>`;
const sup = (v: string) => `<tspan font-size="72%" baseline-shift=".54em">${v}</tspan>`;
const lambdaB = `${variable('λ')}${sub('2')}(${variable('B')})`;
const spectralBound = `|${lambdaB}| ≤ (${variable('d')} − 1)${sup('1/2')}`;
const quadratic = `${variable('z')}${sup('2')} − ${variable('μ')}${variable('z')} + (${variable('d')} − 1) = 0`;

function math(x: number, y: number, formula: string, size = 17): string {
  return `<text x="${x}" y="${y}" text-anchor="middle" class="ob-v-math" font-size="${size}">${formula}</text>`;
}

function dock(lang: Lang, cx: number): string {
  return `<g transform="translate(${cx - 163} 550)">
    ${rect(0, 0, 326, 36, 18, 'dock')}
    ${icon('arrowLeft', 20, 18, 13.5)}
    ${rule(39.5, 10, 39.5, 26)}
    ${icon('back', 59, 18, 13.5, 'muted')}
    ${text(94, 22.5, tr(lang, 'obScene.page'), 12, 'secondary', 'middle')}
    ${icon('chevronRight', 129, 18, 13.5, 'muted')}
    ${rule(148.5, 10, 148.5, 26)}
    ${text(177, 22.5, tr(lang, 'obScene.zoom'), 12, 'medium', 'middle')}
    ${rule(206.5, 10, 206.5, 26)}
    ${icon('search', 225, 18, 13.5)}
    <path d="M222 17h4" class="ob-v-controls"/>
    ${icon('loupe', 252, 18, 13.5)}
    ${icon('pdf', 279, 18, 13.5)}
    ${icon('more', 306, 18, 13.5)}
  </g>`;
}

function outline(lang: Lang): string {
  const tabs = ['obScene.outline', 'obScene.theorems', 'obScene.files', 'obScene.labels'] as const;
  const centers = lang === 'en' ? [26, 65, 99, 134] : [25, 62, 99, 136];
  return `<g>
    ${rect(7, 44, 38, 24, 7, 'active')}
    ${tabs.map((key, i) => text(centers[i], 60, tr(lang, key), lang === 'en' ? 10.4 : 11.5,
      i ? 'secondary' : 'medium', 'middle')).join('')}
    ${icon('search', 171, 56, 13)}
    ${text(19, 96, tr(lang, 'obScene.preamble'), 12.2, 'secondary')}
    ${text(19, 128, tr(lang, 'obScene.setup'), 12.2, 'secondary')}
    ${text(172, 128, '1', 11.4, 'muted', 'end')}
    ${rect(8, 140, 172, 30, 8, 'selected')}
    ${rect(12, 147, 2, 16, 1, 'accent')}
    ${text(19, 159, tr(lang, 'obScene.bound'), 12.2, 'medium')}
    ${text(172, 159, '2', 11.4, 'secondary', 'end')}
  </g>`;
}

const boundLine = '  |\\lambda_2(B)| \\le (d-1)^{1/2}.';
const setupLines = (lang: Lang) => [
  `\\section{${tr(lang, 'obScene.setup')}}`,
  'Let $G$ be a connected, nonbipartite,',
  '$d$-regular graph with $d \\ge 3$.',
  'For each adjacency eigenvalue $\\mu$, solve',
  '\\begin{equation}\\label{eq:roots}',
  '  z^2 - \\mu z + (d-1) = 0.',
  '\\end{equation}',
  '',
  `\\section{${tr(lang, 'obScene.bound')}}`,
  '% Order the eigenvalues of B by modulus.',
  '\\begin{theorem}\\label{thm:bound}',
  'If $G$ is Ramanujan, then',
  '\\begin{equation}\\label{eq:bound}',
  boundLine,
  '\\end{equation}',
  '\\end{theorem}',
];

const proofLines = [
  '\\begin{proof}',
  'For $\\mu \\ne d$, the discriminant in',
  '\\eqref{eq:roots} is nonpositive.',
  'Both roots have modulus $(d-1)^{1/2}$.',
  'The remaining roots are $\\pm 1$ and $d-1$.',
  '\\end{proof}',
];

function booktabs(): string {
  const values = [['5', '4', '2'], ['10', '9', '3']];
  return `<g class="ob-v-booktabs">
    <path d="M-140 435H140M-140 522H140" stroke-width="1.2"/>
    <path d="M-140 464H140" stroke-width=".65"/>
    ${math(-96, 454, variable('d'), 14)}
    ${math(0, 454, `${variable('ρ')}(${variable('B')})`, 14)}
    ${math(96, 454, `|${lambdaB}|`, 14)}
    ${values.map((row, r) => row.map((s, c) => math((c - 1) * 96, 484 + 21 * r, s, 14)).join('')).join('')}
  </g>`;
}

function pdf(lang: Lang, x: number, width: number, syncHit: boolean): string {
  const cx = x + width / 2;
  return `${sheet(x, width, 'paper')}
    <g transform="translate(${cx} 0)" class="ob-v-typeset">
      ${text(0, 85, tr(lang, 'obScene.paperTitle'), 22, 'roman', 'middle')}
      ${text(-188, 126, `1   ${tr(lang, 'obScene.setup')}`, 16.5, 'bold')}
      <text x="-188" y="153">Let ${variable('G')} be a connected, nonbipartite, ${variable('d')}-regular graph with</text>
      <text x="-188" y="173">${variable('d')} ≥ 3. For each adjacency eigenvalue ${variable('μ')}, solve</text>
      ${math(0, 206, quadratic + '.')}
      ${text(188, 206, tr(lang, 'obScene.eqOne'), 14, 'roman', 'end')}
      ${text(-188, 247, `2   ${tr(lang, 'obScene.bound')}`, 16.5, 'bold')}
      ${syncHit ? `<g class="ob-anim-sync">
        ${rect(-202, 265, 404, 74, 4, 'wash')}
        ${rect(-202, 265, 2, 74, 1, 'accent')}
      </g>` : ''}
      <text x="-188" y="290"><tspan font-weight="700">${escHtml(tr(lang, 'obScene.theorem'))}.</tspan><tspan dx="7" font-style="italic">If G is Ramanujan, then</tspan></text>
      ${math(0, 319, spectralBound + '.')}
      ${text(188, 319, tr(lang, 'obScene.eqTwo'), 14, 'roman', 'end')}
      <text x="-188" y="365"><tspan font-style="italic">Proof.</tspan> For ${variable('μ')} ≠ ${variable('d')}, the discriminant in (1) is nonpositive.</text>
      <text x="-188" y="385">Both roots have modulus (${variable('d')} − 1)${sup('1/2')}. The remaining roots</text>
      <text x="-188" y="405">are ±1 and ${variable('d')} − 1.</text>
      <path d="M179 396h9v9h-9z" stroke="currentColor" fill="none"/>
      ${booktabs()}
    </g>
    ${dock(lang, cx)}`;
}

function workspace(lang: Lang): string {
  const lines = [...setupLines(lang), '', ...proofLines];
  return `${outline(lang)}
    ${sheet(192, 454)}
    ${rect(228, 278, 416, 92, 3, 'wash ob-anim-sync')}
    ${source(236, 64, lines, {
      first: 8, size: 13.4, active: 18, cursor: 18,
      ghosts: { 12: tr(lang, 'obScene.eqOne'), 18: tr(lang, 'obScene.ghostThm'), 20: tr(lang, 'obScene.eqTwo') },
    })}
    ${pdf(lang, 656, 454, true)}`;
}

const deleted = '+ o_{\\mathbb{P}}(1)';
const inserted = '+ O_{\\mathbb{P}}(n^{-1/3})';
const estimate = '$\\lambda_2(B) \\le b ';

function inlineChange(x: number, y: number, size: number): string {
  const [prefix] = highlight([estimate]);
  const [suffix] = highlight(['$.']);
  const insertSize = size * .94;
  const left = x + estimate.length * size * .6;
  const right = left + deleted.length * size * .6 + 13;
  const end = right + inserted.length * insertSize * .6 + 13;
  return `<g class="ob-v-tex-ink">
    ${rect(x - 9, y - 12, 2, 15, 1, 'review')}
    <text x="${x}" y="${y}">${prefix}</text>
    ${rect(left, y - 15, right - left - 3, 20, 3, 'del-bg')}
    ${rect(left, y - 15, 2, 20, 0, 'del-edge')}
    ${text(left + 6, y, deleted, size, 'del ob-v-strike')}
    ${rect(right, y - 15, end - right - 1, 20, 3, 'add-bg ob-anim-update')}
    ${rect(right, y - 15, 2, 20, 0, 'add-edge')}
    ${text(right + 7, y, inserted, insertSize, 'add')}
    <text x="${end}" y="${y}">${suffix}</text>
  </g>`;
}

function miniDiff(lang: Lang): string {
  const w = lang === 'en' ? 104 : 66;
  return `<g>
    ${rect(716, 309, 380, 86, 8, 'outline')}
    ${text(726, 331, tr(lang, 'obScene.aiPending'), 11.4, 'secondary')}
    ${rect(1086 - w, 315.5, w, 23, 6, 'review-button ob-anim-review')}
    ${text(1086 - w / 2, 331, tr(lang, 'obScene.aiReview'), 11.2, 'medium', 'middle')}
    ${rule(716, 345.5, 1096, 345.5)}
    <g class="ob-v-code ob-v-mini">
      ${rect(717, 350, 378, 19, 0, 'del-bg ob-anim-diff')}
      ${rect(717, 369, 378, 19, 0, 'add-bg ob-anim-diff')}
      ${text(727, 364, '−', 11.3, 'del')}
      ${text(743, 364, deleted, 11.3, 'del')}
      ${text(727, 383, '+', 11.3, 'add')}
      ${text(743, 383, inserted, 11.3, 'add')}
    </g>
  </g>`;
}

function agentDrawer(lang: Lang): string {
  const promptX = lang === 'en' ? 769 : 804;
  const formula = `${lambdaB} ≤ ${variable('b')} + ${variable('O')}${sub('ℙ')}(${variable('n')}${sup('−1/3')})`;
  return `${sheet(702, 408, 'drawer')}
    ${text(717, 62, tr(lang, 'obScene.aiHeader'), 13.4, 'bold')}
    ${text(953, 61, tr(lang, 'obScene.aiNew'), 11.4, 'muted', 'end')}
    ${rect(965, 45, 44, 24, 6, 'hover')}
    ${text(987, 61, tr(lang, 'obScene.aiChat'), 11.8, 'medium', 'middle')}
    ${text(1040, 61, tr(lang, 'obScene.aiModels'), 11.8, 'muted', 'middle')}
    ${icon('close', 1086, 57)}
    ${rule(702, 76.5, 1110, 76.5)}
    <circle cx="720" cy="90" r="2.5" fill="#16a34a"/>
    ${text(729, 94, tr(lang, 'obScene.aiEngine'), 11.4, 'secondary')}
    ${text(1095, 94, tr(lang, 'obScene.aiScope'), 11, 'muted', 'end')}
    ${rule(702, 104.5, 1110, 104.5)}

    ${rect(promptX, 120, 1096 - promptX, 36, 8, 'prompt')}
    ${text(promptX + 11, 142.5, tr(lang, 'obScene.aiPrompt'))}
    ${text(716, 185, tr(lang, 'obScene.aiReply'), 12.8)}
    ${text(716, 206, tr(lang, 'obScene.aiReplyNext'), 12.8)}
    ${math(906, 248, formula, 19)}
    ${text(716, 286, tr(lang, 'obScene.aiDetail'), 12.8)}
    ${miniDiff(lang)}

    ${rule(702, 499.5, 1110, 499.5)}
    ${text(718, 523, tr(lang, 'obScene.aiAsk'), 12.6, 'muted')}
    ${button(1037, 560, 59, tr(lang, 'obScene.aiSend'), true)}`;
}

function ai(lang: Lang): string {
  const lines = [
    '\\section{Eigenvalue Perturbations}',
    'Let $A$ and $B$ be real symmetric matrices of order $n$.',
    'Write $\\lambda_j$ for the $j$th largest eigenvalue.',
    '',
    '% Control the perturbation in operator norm.',
    '\\begin{theorem}\\label{thm:perturbation}',
    'Suppose $\\lambda_2(A) \\le b$ and',
    '\\begin{equation}\\label{eq:rate}',
    '  \\|B-A\\|_2 = O_{\\mathbb{P}}(n^{-1/3}).',
    '\\end{equation}',
    'Then',
    estimate + deleted + '$.',
    '\\end{theorem}',
    '',
    '\\begin{proof}',
    "By Weyl's inequality,",
    '\\[',
    '  |\\lambda_2(B) - \\lambda_2(A)| \\le \\|B-A\\|_2.',
    '\\]',
    'Apply \\eqref{eq:rate} and use $\\lambda_2(A) \\le b$.',
    '\\end{proof}',
  ];
  return sheet(10, 682) + source(58, 67, lines, {
    first: 7, active: 18, ghosts: { 12: tr(lang, 'obScene.ghostThm'), 14: tr(lang, 'obScene.eqOne') },
    replacement: { line: 18, render: inlineChange },
  }) + agentDrawer(lang);
}

function externalBanner(lang: Lang): string {
  return `<g>
    <path d="M10 52q0-14 14-14h514q14 0 14 14v25H10z" class="ob-v-banner"/>
    ${text(24, 62, tr(lang, 'obScene.syncBanner'), 11.7, 'banner-ink')}
    ${text(269, 62, tr(lang, 'obScene.syncMerge'), 11.4, 'banner-ink', 'middle')}
    ${text(371, 62, tr(lang, 'obScene.syncKeep'), 11.4, 'secondary', 'middle')}
    ${text(486, 62, tr(lang, 'obScene.syncDisk'), 11.4, 'medium', 'middle')}
    ${rule(10, 77.5, 552, 77.5)}
  </g>`;
}

function hunk(lang: Lang): string {
  return `<g>
    ${rect(26, 260, 510, 132, 11, 'button')}
    <path d="M27 271q0-10 10-10h488q10 0 10 10v28H27z" class="ob-v-chrome"/>
    ${text(40, 284, tr(lang, 'obScene.syncLocation'), 11.8, 'secondary')}
    ${rect(336, 267, 190, 26, 4, 'segment')}
    ${rect(338.5, 269.5, 92, 21, 3, 'button ob-anim-choice')}
    ${text(384.5, 284, tr(lang, 'obScene.syncKeep'), 11.3, 'medium', 'middle')}
    ${text(477.5, 284, tr(lang, 'obScene.syncExternal'), 11.3, 'medium', 'middle')}
    ${rule(26, 299.5, 536, 299.5)}
    <g class="ob-v-code">
      ${text(58, 316, '\\begin{equation}\\label{eq:bound}', 12, 'muted')}
      ${rect(27, 323, 508, 22, 0, 'del-bg')}
      ${rect(27, 323, 2, 22, 0, 'del-edge')}
      ${text(38, 338, '−', 12, 'del')}
      ${text(58, 338, '  |\\lambda_2(B)| \\le d-1.', 12, 'del')}
      ${rect(27, 345, 508, 22, 0, 'add-bg')}
      ${rect(27, 345, 2, 22, 0, 'add-edge')}
      ${text(38, 360, '+', 12, 'add')}
      ${text(58, 360, boundLine, 12, 'add')}
      ${text(58, 382, '\\end{equation}', 12, 'muted')}
    </g>
  </g>`;
}

function sync(lang: Lang): string {
  return sheet(10, 542) + externalBanner(lang) +
    source(54, 105, setupLines(lang).slice(12 - 8, 20 - 8), {
      first: 12, active: 18, step: 20, size: 13.2,
      ghosts: { 12: tr(lang, 'obScene.eqOne'), 18: tr(lang, 'obScene.ghostThm') },
    }) + hunk(lang) +
    source(54, 418, ['\\end{theorem}', '', ...proofLines], { first: 23, step: 22, size: 13.2 }) +
    pdf(lang, 562, 548, false);
}

function tableInspector(lang: Lang, caption: string, label: string): string {
  const options = [
    'obScene.tabBooktabs', 'obScene.tabHeader', 'obScene.tabWrapper', 'obScene.tabEscape', 'obScene.tabScols',
  ] as const;
  const fields = ['obScene.tabCaption', 'obScene.tabLabel'] as const;
  const columns = ['obScene.tabLeft', 'obScene.tabDecimal', 'obScene.tabDecimal'] as const;
  return `<g>
    ${rect(722, 99, 264, 185, 11, 'panel')}
    ${text(735, 121, tr(lang, 'obScene.tabOptions'), 11.4, 'section')}
    ${options.map((key, i) => {
      const cy = 143.5 + i * 29;
      return text(735, cy + 4.5, tr(lang, key)) +
        rect(939, cy - 9.5, 34, 19, 9.5, 'accent') + rect(956, cy - 7.5, 15, 15, 7.5, 'paper');
    }).join('')}
    ${rect(722, 294, 264, 126, 11, 'panel')}
    ${text(735, 317, tr(lang, 'obScene.tabFields'), 11.4, 'section')}
    ${fields.map((key, i) => {
      const y = 330 + i * 39;
      return text(735, y + 19.5, tr(lang, key), 12.4, 'secondary') +
        rect(798, y, 175, 30, 9, 'button') + text(808, y + 19.5, i ? label : caption, 12.4);
    }).join('')}
    ${rect(722, 430, 264, 78, 11, 'panel')}
    ${text(735, 453, tr(lang, 'obScene.tabAlignment'), 11.4, 'section')}
    ${columns.map((key, i) => rect(735 + 45 * i, 468, 40, 26, 7, 'button') +
      text(755 + 45 * i, 485, tr(lang, key), 12.3, i ? 'accent' : 'medium', 'middle')).join('')}
  </g>`;
}

function tableGrid(rows: string[][], latex: string[]): string {
  const proposed = latex.findIndex(line => line.trimStart().startsWith(rows[2][0]));
  return `<g>
    ${rect(136, 101, 556, 108, 8, 'button')}
    <path d="M137 109q0-7 7-7h540q7 0 7 7v28H137z" class="ob-v-chrome"/>
    ${rule(136, 137.5, 692, 137.5)}
    ${rule(136, 173.5, 692, 173.5)}
    ${rule(324.5, 101, 324.5, 209)}
    ${rule(508.5, 101, 508.5, 209)}
    ${rect(325, 174, 182, 34, 3, 'cell ob-anim-table-cell')}
    ${rows.map((row, r) => row.map((s, c) =>
      text([145, 499, 683][c], 124 + r * 36, s, 13, r ? 'ink' : 'bold', c ? 'end' : 'start')
    ).join('')).join('')}
    ${rect(136, 221, 556, 297, 11, 'panel')}
    ${rect(137, 232 + proposed * 21, 554, 21, 0, 'wash ob-anim-table-row')}
    <g class="ob-v-code">${latex.map((line, i) => text(149, 247 + i * 21, line, 12.6)).join('')}</g>
  </g>`;
}

function tables(lang: Lang): string {
  const rows = [
    [tr(lang, 'obScene.tabColMethod'), tr(lang, 'obScene.tabColAcc'), tr(lang, 'obScene.tabColTime')],
    [tr(lang, 'obScene.tabRowBase'), '91.4', '2.1'],
    [tr(lang, 'obScene.tabRowOurs'), '95.8', '1.4'],
  ];
  const caption = tr(lang, 'obScene.tabCaptionValue');
  const label = tr(lang, 'obScene.tabLabelValue');
  const latex = formatBooktabsLatex({
    rows, caption, label, aligns: ['l', 'S', 'S'], siunitx: true, hasHeader: true, alignColumns: false,
  }).trimEnd().split('\n');
  const toolbar = [
    [518, 68, 'obScene.tabPaste'], [606, 64, 'obScene.tabAddRow'], [675, 64, 'obScene.tabDeleteRow'],
    [759, 62, 'obScene.tabAddCol'], [826, 62, 'obScene.tabDeleteCol'], [908, 78, 'obScene.tabUndo'],
  ] as const;
  const manuscript = [
    '\\section{Classification}', 'We report accuracy and running time on the test set.',
    'Both classifiers use the same split.', '', ...latex, '',
    'Table~\\ref{tab:results} compares the two methods.', 'Accuracy improves by $4.4$ percentage points.',
    'The proposed method also reduces running time.', '', '\\end{document}',
  ];
  return `<g class="ob-v-backdrop">
    ${sheet(10, 1100)}
    ${source(54, 64, manuscript, { first: 8, active: 18 })}
    ${rect(0, 0, 1120, 630, 0, 'scrim')}
  </g>
  <g>
    ${rect(120, 40, 880, 550, 18, 'workbench')}
    ${text(134, 67, tr(lang, 'obScene.tabTitle'), 13.4, 'bold')}
    ${toolbar.map(([x, w, key]) => button(x, 48, w, tr(lang, key))).join('')}
    ${[596.5, 749.5, 898.5].map(x => rule(x, 54, x, 70)).join('')}
    ${rect(120, 85, 588, 458, 0, 'gallery')}
    ${rule(120, 84.5, 1000, 84.5)}
    ${rule(708.5, 85, 708.5, 543)}
    ${tableGrid(rows, latex)}
    ${tableInspector(lang, caption, label)}
    ${rule(120, 543.5, 1000, 543.5)}
    ${button(828, 553, 76, tr(lang, 'obScene.tabCancel'))}
    ${button(912, 553, 74, tr(lang, 'obScene.tabApply'), true)}
  </g>`;
}

function frameList(lang: Lang): string {
  const frames = ['obScene.bmSlide1', 'obScene.bmSlide2', 'obScene.bmSlide3',
    'obScene.bmSlide4', 'obScene.bmSlide5'] as const;
  return `<g>
    ${rect(9, 44, 64, 28, 7, 'button')}
    ${icon('plus', 21, 58, 13, 'ink')}
    ${text(49, 62, tr(lang, 'obScene.bmNew'), 11.5, 'medium', 'middle')}
    ${rect(78, 44, 76, 28, 7, 'button')}
    ${icon('grid', 89, 58, 12, 'ink')}
    ${text(124, 62, tr(lang, 'obScene.bmOverview'), 11, 'medium', 'middle')}
    ${rect(159, 44, 28, 28, 7, 'button')}
    ${icon('exit', 173, 58)}
    ${rect(9, 78, 178, 28, 8, 'segment')}
    ${rect(11, 80, 51, 24, 6, 'selected')}
    ${text(36, 96, tr(lang, 'obScene.bmSingle'), 11.6, 'medium', 'middle')}
    ${text(98, 96, tr(lang, 'obScene.preamble'), 11.6, 'secondary', 'middle')}
    ${text(161, 96, tr(lang, 'obScene.full'), 11.6, 'secondary', 'middle')}
    ${rect(9, 112, 112, 28, 7, 'button')}
    ${text(18, 130, tr(lang, 'obScene.bmFilter'), 12, 'muted')}
    ${rect(126, 112, 61, 28, 7, 'button')}
    ${text(136, 130, tr(lang, 'obScene.bmAll'), 11.8)}
    ${icon('chevron', 175, 126, 12)}
    ${rule(0, 147.5, 196, 147.5)}
    ${frames.map((key, i) => {
      const top = 154 + i * 33;
      return (i === 2 ? rect(8, top, 180, 30, 7, 'active') + rect(12, top + 7, 2, 16, 1, 'ink') : '') +
        text(20, top + 19.5, String(i + 1).padStart(2, '0'), 11.4, 'muted') +
        text(46, top + 19, tr(lang, key), 12.2, i === 2 ? 'medium' : 'secondary');
    }).join('')}
    ${rule(0, 562.5, 196, 562.5)}
    ${button(9, 570, 178, tr(lang, 'obScene.bmSettings'))}
  </g>`;
}

function slidePreview(lang: Lang): string {
  const hypothesis = escHtml(tr(lang, 'obScene.bmPoint1')).replace('\n', ' ').replace('$d$', variable('d'));
  return `${sheet(626, 484, 'chrome')}
    ${text(638, 60.5, tr(lang, 'obScene.bmPdf'), 12.4, 'medium')}
    ${text(1093, 60, tr(lang, 'obScene.bmExpand'), 12, 'secondary', 'end')}
    ${rect(626, 74, 484, 374, 0, 'gallery')}
    ${rule(626, 74.5, 1110, 74.5)}
    ${rect(644, 135, 448, 252, 2, 'paper ob-v-slide')}
    <g class="ob-v-slide-type">
      ${text(666, 173, tr(lang, 'obScene.bmTitle'), 21, 'slide-title')}
      <path d="M667 206l6 4-6 4z" class="ob-v-slide-title"/>
      <text x="684" y="215" font-size="14.2">${hypothesis}</text>
      <g class="ob-anim-beamer">
        <path d="M667 235l6 4-6 4z" class="ob-v-slide-title"/>
        ${text(684, 244, tr(lang, 'obScene.bmPoint2'), 14.2, 'slide-text')}
        ${text(666, 286, tr(lang, 'obScene.bmBlock'), 16, 'slide-title')}
        ${math(868, 331, spectralBound + '.', 21)}
      </g>
    </g>
    ${rule(626, 448.5, 1110, 448.5)}
    ${icon('arrowLeft', 648, 466, 15)}
    ${text(699, 470, tr(lang, 'obScene.bmPage'), 12, 'secondary', 'middle')}
    ${icon('arrowRight', 750, 466, 15)}
    ${text(933, 470, tr(lang, 'obScene.bmOverlays'), 12, 'secondary', 'middle')}
    ${rect(972, 454, 52, 24, 7, 'active')}
    ${text(998, 470, tr(lang, 'obScene.bmNotes'), 12, 'medium', 'middle')}
    ${text(1064, 470, tr(lang, 'obScene.bmExport'), 12, 'secondary', 'middle')}
    <path d="M626 484h484v102q0 14-14 14H640q-14 0-14-14z" class="ob-v-canvas"/>
    ${rule(626, 484.5, 1110, 484.5)}
    ${rect(634, 492, 468, 100, 7, 'button')}
    ${text(644, 514, tr(lang, 'obScene.bmNoteText'), 12.5)}
  `;
}

function beamer(lang: Lang): string {
  const lines = [
    `\\begin{frame}{${tr(lang, 'obScene.bmTitle')}}`,
    '  \\label{fr:bound}',
    '  % Reveal the assumptions in two steps.',
    '  \\begin{itemize}',
    ...tr(lang, 'obScene.bmPoint1').split('\n').map((part, i) => (i ? '      ' : '    \\item<1-> ') + part),
    '    \\item<2-> ' + tr(lang, 'obScene.bmPoint2'),
    '  \\end{itemize}',
    '',
    `  \\begin{block}{${tr(lang, 'obScene.bmBlock')}}`,
    '    \\[',
    `    ${boundLine}`,
    '    \\]',
    '  \\end{block}',
    '\\end{frame}',
  ];
  return frameList(lang) + sheet(204, 412) +
    source(248, 65, lines, { first: 7, active: 18, size: 13.4, step: 23 }) + slidePreview(lang);
}

function focus(): string {
  const before = [
    '\\documentclass{article}',
    '\\usepackage{amsmath,amsthm}',
    '\\newtheorem{theorem}{Theorem}',
    '\\begin{document}',
    '',
    '\\section{The nonbacktracking operator}',
    'Let $G$ be a simple graph with $n$ vertices and $m$ edges.',
    'Write $A$ for its adjacency matrix and $D$ for its diagonal degree matrix.',
    '',
    '\\begin{theorem}[Ihara--Bass]',
    'The nonbacktracking matrix $B$ on the directed edges of $G$ satisfies',
  ];
  const equation = [
    '\\begin{equation}\\label{eq:ihara}',
    '\\det(I-uB) = (1-u^2)^{m-n} \\det\\!\\left(I-uA+u^2(D-I)\\right).',
    '\\end{equation}',
  ];
  const after = [
    '\\end{theorem}',
    '',
    '% Specialize the determinant to a regular graph.',
    'For a $d$-regular graph with adjacency eigenvalues $\\mu_1,\\ldots,\\mu_n$,',
    '\\begin{align}',
    '  D &= dI, \\\\',
    '  \\det(I-uA+u^2(D-I)) &= \\prod_{j=1}^n \\left(1-u\\mu_j+(d-1)u^2\\right).',
    '\\end{align}',
    '',
    '\\end{document}',
  ];
  const column = { size: 13.4, step: 23 };
  return `${rect(0, 0, 1120, 630, 0, 'focus-bg')}
    <g class="ob-v-focus-code">
      <g opacity="0.28">${source(216, 34, before, column)}</g>
      <g opacity="1">${source(216, 295, equation, { ...column, cursor: 2 })}</g>
      <g opacity="0.28">${source(216, 378, after, column)}</g>
    </g>`;
}

const scenes: Record<OnboardingSceneId, [SceneKey, (lang: Lang) => string]> = {
  workspace: ['obScene.wsAria', workspace],
  ai: ['obScene.aiAria', ai],
  sync: ['obScene.syncAria', sync],
  tables: ['obScene.tabAria', tables],
  beamer: ['obScene.bmAria', beamer],
  focus: ['obScene.fcAria', focus],
};

export function renderOnboardingSceneSvg(sceneId: OnboardingSceneId, lang: Lang): string {
  const [aria, render] = scenes[sceneId];
  const quiet = sceneId === 'focus';
  return `<svg class="ob-svg-scene ob-scene-${sceneId} ob-v-${quiet ? 'focus' : 'window'}" viewBox="0 0 1120 630" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${escHtml(tr(lang, aria))}">
    ${quiet ? '' : desktop(lang, sceneId)}
    ${render(lang)}
  </svg>`;
}
