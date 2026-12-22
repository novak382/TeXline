import { bridge } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import { type Lang, t, tr } from '../../ui/i18n';
import { CompletionMode, UserSnippet, validateUserSnippet } from '../completion/completionEngine';

export interface SnippetPack {
  id: string;
  name: string;
  description?: string;
  enabledGlobal: boolean;
  snippets: UserSnippet[];
}

export type ProjectPackOverride = 'enable' | 'disable';

export interface SnippetPackStoreData {
  version: 1;
  packs: SnippetPack[];
  projectOverrides: Record<string, Record<string, ProjectPackOverride>>;
}

export function getBuiltinSnippetPacks(lang?: Lang): SnippetPack[] {
  const en = lang ? lang === 'en' : t('snipPack.en') === 'en';
  return [
    {
      id: 'builtin-math-core',
      name: tr(en ? 'en' : 'zh', 'snipPack.mathTheoremsEquations'),
      description: tr(en ? 'en' : 'zh', 'snipPack.theoremsPropositionsProofsAligned'),
      enabledGlobal: true,
      snippets: [
        { prefix: 'thm', body: '\\begin{theorem}[${1:Title}]\\label{thm:${2:key}}\n  $3\n\\end{theorem}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.theorem') },
        { prefix: 'lem', body: '\\begin{lemma}\\label{lem:${1:key}}\n  $2\n\\end{lemma}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.lemma') },
        { prefix: 'prop', body: '\\begin{proposition}\\label{prop:${1:key}}\n  $2\n\\end{proposition}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.proposition') },
        { prefix: 'cor', body: '\\begin{corollary}\\label{cor:${1:key}}\n  $2\n\\end{corollary}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.corollary') },
        { prefix: 'defn', body: '\\begin{definition}[${1:Term}]\\label{def:${2:key}}\n  $3\n\\end{definition}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.definition') },
        { prefix: 'rem', body: '\\begin{remark}\\label{rem:${1:key}}\n  $2\n\\end{remark}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.remark') },
        { prefix: 'pf', body: '\\begin{proof}\n  $1\n\\end{proof}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.proof') },
        { prefix: 'eq', body: '\\begin{equation}\\label{eq:${1:key}}\n  $2\n\\end{equation}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.numberedEquation') },
        { prefix: 'ali', body: '\\begin{align}\\label{eq:${1:key}}\n  $2 &= $3\n\\end{align}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.alignedEquations') },
        { prefix: 'alis', body: '\\begin{align*}\n  $1 &= $2 \\\\\n  &= $3\n\\end{align*}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.unnumberedAlign') },
        { prefix: 'pmat', body: '\\begin{pmatrix}\n  ${1:a} & ${2:b} \\\\\n  ${3:c} & ${4:d}\n\\end{pmatrix}$0', description: tr(en ? 'en' : 'zh', 'snipPack.parenthesizedMatrix') },
        { prefix: 'bmat', body: '\\begin{bmatrix}\n  ${1:a} & ${2:b} \\\\\n  ${3:c} & ${4:d}\n\\end{bmatrix}$0', description: tr(en ? 'en' : 'zh', 'snipPack.bracketedMatrix') },
        { prefix: 'cases', body: '\\begin{cases}\n  ${1:x}, & \\text{if } ${2:x > 0}, \\\\\n  ${3:0}, & \\text{otherwise}.\n\\end{cases}$0', description: tr(en ? 'en' : 'zh', 'snipPack.piecewiseCases') },
        { prefix: 'norm', body: '\\left\\| ${1:${TM_SELECTED_TEXT}} \\right\\|_{${2:2}}$0', description: tr(en ? 'en' : 'zh', 'snipPack.norm') },
        { prefix: 'ip', body: '\\langle ${1:u}, ${2:v} \\rangle$0', description: tr(en ? 'en' : 'zh', 'snipPack.innerProduct') },
        { prefix: 'expv', body: '\\mathbb{E}\\left[ ${1:X} \\right]$0', description: tr(en ? 'en' : 'zh', 'snipPack.expectation') },
        { prefix: 'prob', body: '\\mathbb{P}\\left( ${1:A} \\right)$0', description: tr(en ? 'en' : 'zh', 'snipPack.probability') },
      ],
    },
    {
      id: 'builtin-physics-q',
      name: tr(en ? 'en' : 'zh', 'snipPack.physicsQuantumNotation'),
      description: tr(en ? 'en' : 'zh', 'snipPack.diracBraKetCommutators'),
      enabledGlobal: false,
      snippets: [
        { prefix: 'bra', body: '\\langle ${1:\\psi} |$0', description: tr(en ? 'en' : 'zh', 'snipPack.braVector') },
        { prefix: 'ket', body: '| ${1:\\psi} \\rangle$0', description: tr(en ? 'en' : 'zh', 'snipPack.ketVector') },
        { prefix: 'braket', body: '\\langle ${1:\\phi} | ${2:\\psi} \\rangle$0', description: tr(en ? 'en' : 'zh', 'snipPack.braKetInnerProduct') },
        { prefix: 'ketbra', body: '| ${1:\\psi} \\rangle\\langle ${2:\\phi} |$0', description: tr(en ? 'en' : 'zh', 'snipPack.outerProductKetBra') },
        { prefix: 'comm', body: '\\left[ ${1:A}, ${2:B} \\right]$0', description: tr(en ? 'en' : 'zh', 'snipPack.commutator') },
        { prefix: 'pdv', body: '\\frac{\\partial ${1:f}}{\\partial ${2:x}}$0', description: tr(en ? 'en' : 'zh', 'snipPack.partialDerivative') },
        { prefix: 'dv', body: '\\frac{\\mathrm{d}${1:y}}{\\mathrm{d}${2:x}}$0', description: tr(en ? 'en' : 'zh', 'snipPack.totalDerivative') },
        { prefix: 'eval', body: '\\left. ${1:${TM_SELECTED_TEXT}} \\right|_{${2:0}}^{${3:1}}$0', description: tr(en ? 'en' : 'zh', 'snipPack.evaluationBar') },
      ],
    },
    {
      id: 'builtin-paper-fig',
      name: tr(en ? 'en' : 'zh', 'snipPack.figuresBooktabsTables'),
      description: tr(en ? 'en' : 'zh', 'snipPack.singleFigureTwoColumn'),
      enabledGlobal: true,
      snippets: [
        { prefix: 'fig', body: '\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=${1:0.78}\\linewidth]{${2:figures/fig1}}\n  \\caption{${3:Caption}}\n  \\label{fig:${4:key}}\n\\end{figure}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.figure') },
        { prefix: 'subfig', body: '\\begin{figure}[htbp]\n  \\centering\n  \\begin{subfigure}{0.48\\linewidth}\n    \\includegraphics[width=\\linewidth]{${1:figures/a}}\n    \\caption{${2:Sub A}}\n  \\end{subfigure}\\hfill\n  \\begin{subfigure}{0.48\\linewidth}\n    \\includegraphics[width=\\linewidth]{${3:figures/b}}\n    \\caption{${4:Sub B}}\n  \\end{subfigure}\n  \\caption{${5:Main caption}}\n  \\label{fig:${6:key}}\n\\end{figure}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.twoSubfigures') },
        { prefix: 'tbl', body: '\\begin{table}[htbp]\n  \\centering\n  \\caption{${1:Table title}}\n  \\label{tab:${2:key}}\n  \\begin{tabular}{${3:lcc}}\n    \\toprule\n    ${4:Method} & ${5:Metric 1} & ${6:Metric 2} \\\\\n    \\midrule\n    $7 \\\\\n    \\bottomrule\n  \\end{tabular}\n\\end{table}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.booktabsTable') },
        { prefix: 'tblw', body: '\\begin{table*}[t]\n  \\centering\n  \\caption{${1:Wide table title}}\n  \\label{tab:${2:key}}\n  \\begin{tabular}{${3:lcccc}}\n    \\toprule\n    ${4:Method} & ${5:M1} & ${6:M2} & ${7:M3} & ${8:M4} \\\\\n    \\midrule\n    $9 \\\\\n    \\bottomrule\n  \\end{tabular}\n\\end{table*}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.twoColumnSpanningTable') },
      ],
    },
    {
      id: 'builtin-tikz-plots',
      name: tr(en ? 'en' : 'zh', 'snipPack.tikzPgfplots'),
      description: tr(en ? 'en' : 'zh', 'snipPack.tikzDiagramsCommutativeDiagrams'),
      enabledGlobal: false,
      snippets: [
        { prefix: 'tikz', body: '\\begin{tikzpicture}[>=stealth, thick]\n  $1\n\\end{tikzpicture}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.tikzPicture') },
        { prefix: 'tikzcd', body: '\\begin{tikzcd}\n  ${1:A} \\arrow[r, "${2:f}"] \\arrow[d, "${3:g}"\'] & ${4:B} \\arrow[d, "${5:h}"] \\\\\n  ${6:C} \\arrow[r, "${7:k}"\'] & ${8:D}\n\\end{tikzcd}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.commutativeDiagramTikzCd') },
        { prefix: 'taxis', body: '\\begin{tikzpicture}\n  \\begin{axis}[\n    width=${1:0.82}\\linewidth,\n    height=${2:5.6cm},\n    xlabel={${3:x}},\n    ylabel={${4:y}},\n    grid=major,\n  ]\n    \\addplot+[thick] coordinates {${5:(0,0) (1,1)}};\n  \\end{axis}\n\\end{tikzpicture}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.pgfplotsAxisChart') },
        { prefix: 'tnode', body: '\\node[${1:draw, rounded corners}] (${2:n1}) at (${3:0,0}) {${4:Label}};$0', description: tr(en ? 'en' : 'zh', 'snipPack.tikzNode') },
        { prefix: 'tdraw', body: '\\draw[${1:->, thick}] (${2:a}) -- node[${3:above}] {${4:label}} (${5:b});$0', description: tr(en ? 'en' : 'zh', 'snipPack.tikzLabeledArrow') },
        { prefix: 'tscope', body: '\\begin{scope}[shift={(${1:0,0})}]\n  $2\n\\end{scope}\n$0', description: tr(en ? 'en' : 'zh', 'snipPack.tikzShiftedScope') },
      ],
    },
  ];
}

export const BUILTIN_SNIPPET_PACKS: SnippetPack[] = getBuiltinSnippetPacks('zh');

export function normalizeProjectDirKey(docDir: string): string {
  return docDir.trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
}

function sanitizePackId(raw: string, fallbackName: string): string {
  const clean = (raw || fallbackName || 'pack').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  return clean || `pack-${Date.now().toString(36)}`;
}

function normalizeSnippetList(rawList: unknown[]): UserSnippet[] {
  const out: UserSnippet[] = [];
  const seen = new Set<string>();
  for (const it of rawList) {
    if (!it || typeof it !== 'object') continue;
    const rec = it as Record<string, unknown>;
    const prefixes = Array.isArray(rec.prefix)
      ? rec.prefix.filter((p): p is string => typeof p === 'string')
      : typeof rec.prefix === 'string' ? [rec.prefix] : [];
    const body = Array.isArray(rec.body)
      ? rec.body.filter((l): l is string => typeof l === 'string').join('\n')
      : typeof rec.body === 'string' ? rec.body : '';
    const desc = typeof rec.description === 'string' ? rec.description.trim().slice(0, 80) : '';
    for (const p of prefixes) {
      const cand: UserSnippet = { prefix: p.trim(), body, description: desc };
      if (!validateUserSnippet(cand, seen)) {
        seen.add(cand.prefix);
        out.push(cand);
        if (out.length >= 128) return out;
      }
    }
  }
  return out;
}

function stripJsoncComments(raw: string): string {
  let out = '', inStr = false, esc = false;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i], next = raw[i + 1];
    if (inStr) {
      out += ch;
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; out += ch; continue; }
    if (ch === '/' && next === '/') { while (i < raw.length && raw[i] !== '\n') i++; out += '\n'; continue; }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < raw.length && !(raw[i] === '*' && raw[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += ch;
  }
  return out.replace(/,\s*([}\]])/g, '$1');
}

export function parseImportedSnippetPackJson(rawJson: string, fallbackName = t('snipPack.importedPack')): { ok: boolean; packs: SnippetPack[]; error?: string } {
  let parsed: any;
  try { parsed = JSON.parse(stripJsoncComments(rawJson)); } catch { return { ok: false, packs: [], error: t('snipPack.invalidJson') }; }
  if (!parsed || typeof parsed !== 'object') return { ok: false, packs: [], error: t('snipPack.invalidFormat') };

  const packs: SnippetPack[] = [];
  if (Array.isArray(parsed)) {
    const snippets = normalizeSnippetList(parsed);
    if (snippets.length) packs.push({ id: sanitizePackId('', fallbackName), name: fallbackName.slice(0, 60), enabledGlobal: true, snippets });
  } else if (Array.isArray(parsed.packs)) {
    for (const p of parsed.packs.slice(0, 32)) {
      if (!p || typeof p !== 'object' || !Array.isArray(p.snippets)) continue;
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 60) : fallbackName;
      const snippets = normalizeSnippetList(p.snippets);
      if (snippets.length) {
        packs.push({
          id: sanitizePackId(typeof p.id === 'string' ? p.id : '', name),
          name,
          description: typeof p.description === 'string' ? p.description.trim().slice(0, 100) : undefined,
          enabledGlobal: p.enabledGlobal !== false,
          snippets,
        });
      }
    }
  } else if (Array.isArray(parsed.snippets)) {
    const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 60) : fallbackName;
    const snippets = normalizeSnippetList(parsed.snippets);
    if (snippets.length) {
      packs.push({
        id: sanitizePackId(typeof parsed.id === 'string' ? parsed.id : '', name),
        name,
        description: typeof parsed.description === 'string' ? parsed.description.trim().slice(0, 100) : undefined,
        enabledGlobal: parsed.enabledGlobal !== false,
        snippets,
      });
    }
  } else {
    // Support VS Code .code-snippets object map: { "Label": { prefix, body, description } }
    const entries: unknown[] = [];
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v === 'object' && ('prefix' in (v as any)) && ('body' in (v as any))) {
        const rec = v as Record<string, unknown>;
        entries.push({ prefix: rec.prefix, body: rec.body, description: typeof rec.description === 'string' ? rec.description : k });
      }
    }
    const snippets = normalizeSnippetList(entries);
    if (snippets.length) {
      packs.push({ id: sanitizePackId('', fallbackName), name: fallbackName.slice(0, 60), enabledGlobal: true, snippets });
    }
  }
  if (!packs.length) return { ok: false, packs: [], error: t('snipPack.noValidSnippetEntries') };
  return { ok: true, packs };
}

export function resolveActivePackSnippets(
  store: SnippetPackStoreData,
  docDir: string,
  localProjectPacks?: SnippetPack[] | SnippetPack | null,
): UserSnippet[] {
  const dirKey = docDir ? normalizeProjectDirKey(docDir) : '';
  const overrides = dirKey ? (store.projectOverrides[dirKey] || {}) : {};
  const result: UserSnippet[] = [];
  const seen = new Set<string>();

  const pushPack = (pack: SnippetPack) => {
    for (const s of pack.snippets) {
      if (seen.has(s.prefix)) continue;
      seen.add(s.prefix);
      result.push({
        prefix: s.prefix,
        body: s.body,
        description: s.description ? `${s.description} · ${pack.name}` : pack.name,
      });
    }
  };

  // Project-local .texline-snippets.json packs take precedence over global packs
  const localList = Array.isArray(localProjectPacks) ? localProjectPacks : (localProjectPacks ? [localProjectPacks] : []);
  for (const lp of localList) if (lp?.snippets.length) pushPack(lp);

  for (const pack of store.packs) {
    const ov = overrides[pack.id];
    const active = ov === 'enable' ? true : ov === 'disable' ? false : pack.enabledGlobal;
    if (active) pushPack(pack);
  }
  return result;
}

export async function loadSnippetPackStore(): Promise<{ ok: boolean; data: SnippetPackStoreData; sha256: string }> {
  const empty: SnippetPackStoreData = { version: 1, packs: [], projectOverrides: {} };
  if (!bridge.isNative) return { ok: true, data: empty, sha256: '__ABSENT__' };
  try {
    const res = await bridge.invoke<{ exists: boolean; status?: string; sha256?: string; data: any }>('store.readJson', { relPath: 'snippet-packs.json' });
    if (res?.status === 'missing' || (!res?.status && !res?.exists)) return { ok: true, data: empty, sha256: '__ABSENT__' };
    if (res?.status === 'io_error' || res?.status === 'parse_error' || !res?.data || typeof res.data !== 'object') {
      return { ok: false, data: empty, sha256: '' };
    }
    const rawPacks = Array.isArray(res.data.packs) ? res.data.packs : [];
    const packs: SnippetPack[] = [];
    for (const p of rawPacks.slice(0, 32)) {
      if (!p || typeof p !== 'object' || !Array.isArray(p.snippets)) continue;
      const snippets = normalizeSnippetList(p.snippets);
      if (!snippets.length) continue;
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 60) : t('snipPack.snippetPack');
      packs.push({
        id: sanitizePackId(typeof p.id === 'string' ? p.id : '', name),
        name,
        description: typeof p.description === 'string' ? p.description.trim().slice(0, 100) : undefined,
        enabledGlobal: p.enabledGlobal !== false,
        snippets,
      });
    }
    const projectOverrides: Record<string, Record<string, ProjectPackOverride>> = {};
    if (res.data.projectOverrides && typeof res.data.projectOverrides === 'object') {
      for (const [dir, map] of Object.entries(res.data.projectOverrides)) {
        if (!map || typeof map !== 'object') continue;
        const cleanMap: Record<string, ProjectPackOverride> = {};
        for (const [pid, val] of Object.entries(map as Record<string, unknown>)) {
          if (val === 'enable' || val === 'disable') cleanMap[pid] = val;
        }
        if (Object.keys(cleanMap).length) projectOverrides[normalizeProjectDirKey(dir)] = cleanMap;
      }
    }
    return { ok: true, data: { version: 1, packs, projectOverrides }, sha256: res.sha256 || '' };
  } catch {
    return { ok: false, data: empty, sha256: '' };
  }
}

export async function saveSnippetPackStore(data: SnippetPackStoreData, expectedSha256?: string): Promise<boolean> {
  if (!bridge.isNative) return true;
  if (JSON.stringify(data).length > 1800000) return false;
  try {
    await bridge.invoke('store.writeJson', { relPath: 'snippet-packs.json', data, expectedSha256: expectedSha256 || '' });
    return true;
  } catch {
    return false;
  }
}

export async function loadProjectLocalSnippetPacks(docDir: string): Promise<SnippetPack[]> {
  if (!bridge.isNative || !docDir) return [];
  const res = await bridge.invoke<{ exists?: boolean; ok?: boolean; content?: string }>('project.readLocalSnippets', { docDir }).catch(() => null);
  if (!res?.exists || !res?.ok || !res.content) return [];
  const parsed = parseImportedSnippetPackJson(res.content, t('snipPack.projectSnippets'));
  return parsed.ok ? parsed.packs : [];
}

export function openSnippetPacksModal(opts: {
  lang: Lang;
  docDir: string;
  completionMode: CompletionMode;
  onEnableManualCompletion: () => void;
  onChanged: (store: SnippetPackStoreData) => void;
  onToast: (msg: string) => void;
}): void {
  const en = opts.lang === 'en';
  const builtinPacks = getBuiltinSnippetPacks(opts.lang);
  const dirKey = opts.docDir ? normalizeProjectDirKey(opts.docDir) : '';
  let store: SnippetPackStoreData = { version: 1, packs: [], projectOverrides: {} };
  let loadedSha = '__ABSENT__';
  let localPacks: SnippetPack[] = [];
  let loaded = false;

  const { body, footer, close } = createModalShell({
    title: tr(en ? 'en' : 'zh', 'snipPack.snippetPacks'),
    width: 620,
    bodyHtml: `
      ${opts.completionMode === 'off' ? `<div id="sp-comp-warn" class="ext-cmd-row" style="margin-bottom:10px;background:var(--bg-subtle)">
        <span style="font-size:12px;color:var(--ink-secondary)">${tr(en ? 'en' : 'zh', 'snipPack.completionIsOff')}</span>
        <button type="button" class="btn-subtle" id="sp-enable-comp" style="height:24px;padding:0 10px;font-size:11.6px">${tr(en ? 'en' : 'zh', 'snipPack.enableManualAlt')}</button>
      </div>` : ''}
      <div id="sp-local-banner" style="display:none;margin-bottom:8px"></div>
      <div id="sp-list" style="display:flex;flex-direction:column;gap:7px;max-height:290px;overflow-y:auto;margin-bottom:12px"></div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <select id="sp-builtin-sel" class="settings-select" style="flex:1 1 200px">
          ${builtinPacks.map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)} (${p.snippets.length})</option>`).join('')}
        </select>
        <button type="button" class="btn-subtle" id="sp-add-builtin" disabled>${tr(en ? 'en' : 'zh', 'snipPack.addBuiltInPack')}</button>
        <button type="button" class="btn-subtle" id="sp-import-json" disabled>${tr(en ? 'en' : 'zh', 'snipPack.importJson')}</button>
      </div>
      <div id="sp-err" style="font-size:12px;color:var(--accent-danger);margin-top:6px;min-height:16px"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'setCancel')}</button>
      <button type="button" class="btn-save" id="sp-save" disabled>${tr(en ? 'en' : 'zh', 'menuSave')}</button>
    `,
  });

  const listEl = body.querySelector<HTMLElement>('#sp-list')!;
  const localBanner = body.querySelector<HTMLElement>('#sp-local-banner')!;
  const builtinSel = body.querySelector<HTMLSelectElement>('#sp-builtin-sel')!;
  const addBuiltinBtn = body.querySelector<HTMLButtonElement>('#sp-add-builtin')!;
  const importBtn = body.querySelector<HTMLButtonElement>('#sp-import-json')!;
  const errEl = body.querySelector<HTMLElement>('#sp-err')!;
  const saveBtn = footer.querySelector<HTMLButtonElement>('#sp-save')!;

  body.querySelector('#sp-enable-comp')?.addEventListener('click', () => {
    opts.onEnableManualCompletion();
    body.querySelector('#sp-comp-warn')?.remove();
  });

  const getProjOverride = (packId: string): 'inherit' | ProjectPackOverride =>
    (dirKey && store.projectOverrides[dirKey]?.[packId]) || 'inherit';

  const setProjOverride = (packId: string, val: 'inherit' | ProjectPackOverride) => {
    if (!dirKey) return;
    const map = { ...(store.projectOverrides[dirKey] || {}) };
    if (val === 'inherit') delete map[packId];
    else map[packId] = val;
    if (Object.keys(map).length) store.projectOverrides[dirKey] = map;
    else delete store.projectOverrides[dirKey];
  };

  const render = () => {
    if (!loaded) {
      listEl.innerHTML = `<div style="color:var(--ink-muted);font-size:12.2px;padding:10px 2px">${tr(en ? 'en' : 'zh', 'snipPack.loadingSnippetPacks')}</div>`;
      return;
    }
    if (localPacks.length) {
      const totalLocal = localPacks.reduce((s, p) => s + p.snippets.length, 0);
      localBanner.style.display = 'block';
      localBanner.innerHTML = `<div class="ext-cmd-row" style="background:var(--bg-subtle)"><div class="ext-row-meta"><span class="ext-row-title">.texline-snippets.json · ${escHtml(localPacks.map((p) => p.name).join(' / '))}</span><span class="ext-row-sub">${tr(en ? 'en' : 'zh', 'snipPack.projectSharedSnippetS', { totalLocal })}</span></div></div>`;
    }
    if (!store.packs.length) {
      listEl.innerHTML = `<div style="color:var(--ink-muted);font-size:12.2px;padding:10px 2px">${tr(en ? 'en' : 'zh', 'snipPack.noSnippetPacksImported')}</div>`;
      return;
    }
    listEl.innerHTML = store.packs.map((p, idx) => {
      const ov = getProjOverride(p.id);
      const preview = p.snippets.slice(0, 5).map((s) => s.prefix).join(', ');
      return `<div class="ext-cmd-row">
        <div class="ext-row-meta">
          <span class="ext-row-title">${escHtml(p.name)} <span style="font-weight:400;color:var(--ink-muted);font-size:11.5px">(${p.snippets.length})</span></span>
          <span class="ext-row-sub">${escHtml(p.description || preview)}</span>
        </div>
        <div class="ext-row-actions">
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.6px;color:var(--ink-secondary);cursor:pointer">
            <input type="checkbox" data-glob="${idx}" ${p.enabledGlobal ? 'checked' : ''} />
            <span>${tr(en ? 'en' : 'zh', 'snipPack.global')}</span>
          </label>
          <select class="settings-select" style="width:104px;height:25px;font-size:11.5px" data-proj="${idx}" ${dirKey ? '' : 'disabled'}>
            <option value="inherit"${ov === 'inherit' ? ' selected' : ''}>${tr(en ? 'en' : 'zh', 'snipPack.followGlobal')}</option>
            <option value="enable"${ov === 'enable' ? ' selected' : ''}>${tr(en ? 'en' : 'zh', 'snipPack.onHere')}</option>
            <option value="disable"${ov === 'disable' ? ' selected' : ''}>${tr(en ? 'en' : 'zh', 'snipPack.offHere')}</option>
          </select>
          <button type="button" class="btn-subtle" style="height:25px;padding:0 8px;font-size:11.5px" data-exp="${idx}">${tr(en ? 'en' : 'zh', 'beamer.export')}</button>
          <button type="button" class="btn-link-muted" data-del="${idx}">${tr(en ? 'en' : 'zh', 'profile.remove')}</button>
        </div>
      </div>`;
    }).join('');

    listEl.querySelectorAll<HTMLInputElement>('[data-glob]').forEach((inp) => inp.addEventListener('change', () => {
      const p = store.packs[parseInt(inp.dataset.glob || '-1', 10)];
      if (p) p.enabledGlobal = inp.checked;
    }));
    listEl.querySelectorAll<HTMLSelectElement>('[data-proj]').forEach((sel) => sel.addEventListener('change', () => {
      const p = store.packs[parseInt(sel.dataset.proj || '-1', 10)];
      if (p) setProjOverride(p.id, sel.value as 'inherit' | ProjectPackOverride);
    }));
    listEl.querySelectorAll<HTMLButtonElement>('[data-exp]').forEach((b) => b.addEventListener('click', async () => {
      const p = store.packs[parseInt(b.dataset.exp || '-1', 10)];
      if (!p || !bridge.isNative) return;
      const picked = await bridge.invoke<{ path?: string }>('file.saveDialog', { defaultName: `${p.id}.json` }).catch(() => null);
      if (!picked?.path) return;
      const existing = await bridge.invoke<{ sha256?: string }>('file.read', { path: picked.path }).catch(() => null);
      const wr = await bridge.invoke<{ ok?: boolean }>('file.write', {
        path: picked.path,
        content: JSON.stringify({ id: p.id, name: p.name, description: p.description, snippets: p.snippets }, null, 2) + '\n',
        expectedSha256: existing?.sha256 || '__ABSENT__',
      }).catch(() => null);
      opts.onToast(wr?.ok ? (tr(en ? 'en' : 'zh', 'snipPack.exportedSnippetPack')) : (tr(en ? 'en' : 'zh', 'snipPack.exportFailed')));
    }));
    listEl.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) => b.addEventListener('click', () => {
      const idx = parseInt(b.dataset.del || '-1', 10);
      if (idx < 0) return;
      const removed = store.packs.splice(idx, 1)[0];
      if (removed) {
        for (const map of Object.values(store.projectOverrides)) delete map[removed.id];
      }
      render();
    }));
  };

  addBuiltinBtn.addEventListener('click', () => {
    if (!loaded) return;
    errEl.textContent = '';
    const tpl = builtinPacks.find((p) => p.id === builtinSel.value);
    if (!tpl) return;
    if (store.packs.some((p) => p.id === tpl.id)) {
      errEl.textContent = tr(en ? 'en' : 'zh', 'snipPack.packAlreadyImported');
      return;
    }
    if (store.packs.length >= 32) { errEl.textContent = tr(en ? 'en' : 'zh', 'snipPack.maximum32PacksReached'); return; }
    store.packs.push({ ...tpl, snippets: tpl.snippets.map((s) => ({ ...s })) });
    render();
  });

  importBtn.addEventListener('click', async () => {
    if (!loaded || !bridge.isNative) return;
    errEl.textContent = '';
    const picked = await bridge.invoke<{ path?: string }>('file.openDialog').catch(() => null);
    if (!picked?.path) return;
    const rd = await bridge.invoke<{ content?: string }>('file.read', { path: picked.path }).catch(() => null);
    if (!rd?.content) { errEl.textContent = tr(en ? 'en' : 'zh', 'snipPack.failedReadingFile'); return; }
    const stem = (picked.path.split(/[\\/]/).pop() || 'snippets').replace(/\.(json|code-snippets)$/i, '');
    const parsed = parseImportedSnippetPackJson(rd.content, stem);
    if (!parsed.ok) { errEl.textContent = parsed.error || (tr(en ? 'en' : 'zh', 'snipPack.invalidSnippetPack')); return; }
    for (const np of parsed.packs) {
      if (store.packs.length >= 32) { errEl.textContent = tr(en ? 'en' : 'zh', 'snipPack.maximum32PacksReached'); break; }
      let uid = np.id, seq = 2;
      while (store.packs.some((x) => x.id === uid)) uid = `${np.id}-${seq++}`;
      store.packs.push({ ...np, id: uid });
    }
    render();
  });

  saveBtn.addEventListener('click', async () => {
    if (!loaded) return;
    saveBtn.disabled = true;
    const ok = await saveSnippetPackStore(store, loadedSha);
    if (!ok) {
      errEl.textContent = tr(en ? 'en' : 'zh', 'snipPack.failedSavingSnippetPacks');
      saveBtn.disabled = false;
      return;
    }
    opts.onChanged(store);
    opts.onToast(tr(en ? 'en' : 'zh', 'snipPack.savedSnippetPacks'));
    close();
  });

  render();
  void Promise.all([loadSnippetPackStore(), loadProjectLocalSnippetPacks(opts.docDir)]).then(([res, lp]) => {
    if (!body.isConnected) return;
    if (!res.ok) {
      errEl.textContent = tr(en ? 'en' : 'zh', 'snipPack.failedReadingSnippetPacks');
      return;
    }
    store = res.data;
    loadedSha = res.sha256;
    localPacks = lp;
    loaded = true;
    addBuiltinBtn.disabled = false;
    importBtn.disabled = false;
    saveBtn.disabled = false;
    render();
  });
}
