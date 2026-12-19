import { bridge } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import { L, type Lang } from '../../ui/i18n';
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
  const en = lang ? lang === 'en' : L('zh', 'en') === 'en';
  return [
    {
      id: 'builtin-math-core',
      name: en ? 'Math Theorems & Equations' : '数学定理与公式',
      description: en ? 'Theorems, propositions, proofs, aligned equations, matrices, and probability' : '定理/命题/引理/证明、联立方程、矩阵与概率期望',
      enabledGlobal: true,
      snippets: [
        { prefix: 'thm', body: '\\begin{theorem}[${1:Title}]\\label{thm:${2:key}}\n  $3\n\\end{theorem}\n$0', description: en ? 'Theorem' : '定理环境' },
        { prefix: 'lem', body: '\\begin{lemma}\\label{lem:${1:key}}\n  $2\n\\end{lemma}\n$0', description: en ? 'Lemma' : '引理环境' },
        { prefix: 'prop', body: '\\begin{proposition}\\label{prop:${1:key}}\n  $2\n\\end{proposition}\n$0', description: en ? 'Proposition' : '命题环境' },
        { prefix: 'cor', body: '\\begin{corollary}\\label{cor:${1:key}}\n  $2\n\\end{corollary}\n$0', description: en ? 'Corollary' : '推论环境' },
        { prefix: 'defn', body: '\\begin{definition}[${1:Term}]\\label{def:${2:key}}\n  $3\n\\end{definition}\n$0', description: en ? 'Definition' : '定义环境' },
        { prefix: 'rem', body: '\\begin{remark}\\label{rem:${1:key}}\n  $2\n\\end{remark}\n$0', description: en ? 'Remark' : '注记环境' },
        { prefix: 'pf', body: '\\begin{proof}\n  $1\n\\end{proof}\n$0', description: en ? 'Proof' : '证明环境' },
        { prefix: 'eq', body: '\\begin{equation}\\label{eq:${1:key}}\n  $2\n\\end{equation}\n$0', description: en ? 'Numbered equation' : '编号公式' },
        { prefix: 'ali', body: '\\begin{align}\\label{eq:${1:key}}\n  $2 &= $3\n\\end{align}\n$0', description: en ? 'Aligned equations' : '编号联立方程' },
        { prefix: 'alis', body: '\\begin{align*}\n  $1 &= $2 \\\\\n  &= $3\n\\end{align*}\n$0', description: en ? 'Unnumbered align*' : '无编号多行公式' },
        { prefix: 'pmat', body: '\\begin{pmatrix}\n  ${1:a} & ${2:b} \\\\\n  ${3:c} & ${4:d}\n\\end{pmatrix}$0', description: en ? 'Parenthesized matrix' : '圆括号矩阵' },
        { prefix: 'bmat', body: '\\begin{bmatrix}\n  ${1:a} & ${2:b} \\\\\n  ${3:c} & ${4:d}\n\\end{bmatrix}$0', description: en ? 'Bracketed matrix' : '方括号矩阵' },
        { prefix: 'cases', body: '\\begin{cases}\n  ${1:x}, & \\text{if } ${2:x > 0}, \\\\\n  ${3:0}, & \\text{otherwise}.\n\\end{cases}$0', description: en ? 'Piecewise cases' : '分段函数' },
        { prefix: 'norm', body: '\\left\\| ${1:${TM_SELECTED_TEXT}} \\right\\|_{${2:2}}$0', description: en ? 'Norm' : '范数' },
        { prefix: 'ip', body: '\\langle ${1:u}, ${2:v} \\rangle$0', description: en ? 'Inner product' : '内积' },
        { prefix: 'expv', body: '\\mathbb{E}\\left[ ${1:X} \\right]$0', description: en ? 'Expectation' : '数学期望' },
        { prefix: 'prob', body: '\\mathbb{P}\\left( ${1:A} \\right)$0', description: en ? 'Probability' : '概率记号' },
      ],
    },
    {
      id: 'builtin-physics-q',
      name: en ? 'Physics & Quantum Notation' : '物理与量子记号',
      description: en ? 'Dirac bra-ket, commutators, partial/total derivatives, and evaluation bars' : '狄拉克记号、对易子、偏导、全导与求值竖线',
      enabledGlobal: false,
      snippets: [
        { prefix: 'bra', body: '\\langle ${1:\\psi} |$0', description: en ? 'Bra vector' : '左矢 bra' },
        { prefix: 'ket', body: '| ${1:\\psi} \\rangle$0', description: en ? 'Ket vector' : '右矢 ket' },
        { prefix: 'braket', body: '\\langle ${1:\\phi} | ${2:\\psi} \\rangle$0', description: en ? 'Bra-ket inner product' : '内积 braket' },
        { prefix: 'ketbra', body: '| ${1:\\psi} \\rangle\\langle ${2:\\phi} |$0', description: en ? 'Outer product ket-bra' : '外积 ket-bra' },
        { prefix: 'comm', body: '\\left[ ${1:A}, ${2:B} \\right]$0', description: en ? 'Commutator' : '对易子' },
        { prefix: 'pdv', body: '\\frac{\\partial ${1:f}}{\\partial ${2:x}}$0', description: en ? 'Partial derivative' : '一阶偏导' },
        { prefix: 'dv', body: '\\frac{\\mathrm{d}${1:y}}{\\mathrm{d}${2:x}}$0', description: en ? 'Total derivative' : '全导数' },
        { prefix: 'eval', body: '\\left. ${1:${TM_SELECTED_TEXT}} \\right|_{${2:0}}^{${3:1}}$0', description: en ? 'Evaluation bar' : '上下限求值' },
      ],
    },
    {
      id: 'builtin-paper-fig',
      name: en ? 'Figures & Booktabs Tables' : '插图与三线表',
      description: en ? 'Single figure, two-column subfigures, and booktabs tables' : '单图、双子图与单双栏三线表',
      enabledGlobal: true,
      snippets: [
        { prefix: 'fig', body: '\\begin{figure}[htbp]\n  \\centering\n  \\includegraphics[width=${1:0.78}\\linewidth]{${2:figures/fig1}}\n  \\caption{${3:Caption}}\n  \\label{fig:${4:key}}\n\\end{figure}\n$0', description: en ? 'Figure' : '单图环境' },
        { prefix: 'subfig', body: '\\begin{figure}[htbp]\n  \\centering\n  \\begin{subfigure}{0.48\\linewidth}\n    \\includegraphics[width=\\linewidth]{${1:figures/a}}\n    \\caption{${2:Sub A}}\n  \\end{subfigure}\\hfill\n  \\begin{subfigure}{0.48\\linewidth}\n    \\includegraphics[width=\\linewidth]{${3:figures/b}}\n    \\caption{${4:Sub B}}\n  \\end{subfigure}\n  \\caption{${5:Main caption}}\n  \\label{fig:${6:key}}\n\\end{figure}\n$0', description: en ? 'Two subfigures' : '双子图环境' },
        { prefix: 'tbl', body: '\\begin{table}[htbp]\n  \\centering\n  \\caption{${1:Table title}}\n  \\label{tab:${2:key}}\n  \\begin{tabular}{${3:lcc}}\n    \\toprule\n    ${4:Method} & ${5:Metric 1} & ${6:Metric 2} \\\\\n    \\midrule\n    $7 \\\\\n    \\bottomrule\n  \\end{tabular}\n\\end{table}\n$0', description: en ? 'Booktabs table' : 'booktabs 三线表' },
        { prefix: 'tblw', body: '\\begin{table*}[t]\n  \\centering\n  \\caption{${1:Wide table title}}\n  \\label{tab:${2:key}}\n  \\begin{tabular}{${3:lcccc}}\n    \\toprule\n    ${4:Method} & ${5:M1} & ${6:M2} & ${7:M3} & ${8:M4} \\\\\n    \\midrule\n    $9 \\\\\n    \\bottomrule\n  \\end{tabular}\n\\end{table*}\n$0', description: en ? 'Two-column spanning table*' : '跨栏三线表' },
      ],
    },
    {
      id: 'builtin-tikz-plots',
      name: en ? 'TikZ & PGFPlots' : 'TikZ 与绘图',
      description: en ? 'TikZ diagrams, commutative diagrams, PGFPlots axes, nodes, and arrows' : 'TikZ 图形、交换图、PGFPlots 坐标系与节点连线',
      enabledGlobal: false,
      snippets: [
        { prefix: 'tikz', body: '\\begin{tikzpicture}[>=stealth, thick]\n  $1\n\\end{tikzpicture}\n$0', description: en ? 'TikZ picture' : 'TikZ 画布' },
        { prefix: 'tikzcd', body: '\\begin{tikzcd}\n  ${1:A} \\arrow[r, "${2:f}"] \\arrow[d, "${3:g}"\'] & ${4:B} \\arrow[d, "${5:h}"] \\\\\n  ${6:C} \\arrow[r, "${7:k}"\'] & ${8:D}\n\\end{tikzcd}\n$0', description: en ? 'Commutative diagram (tikz-cd)' : 'tikz-cd 交换图' },
        { prefix: 'taxis', body: '\\begin{tikzpicture}\n  \\begin{axis}[\n    width=${1:0.82}\\linewidth,\n    height=${2:5.6cm},\n    xlabel={${3:x}},\n    ylabel={${4:y}},\n    grid=major,\n  ]\n    \\addplot+[thick] coordinates {${5:(0,0) (1,1)}};\n  \\end{axis}\n\\end{tikzpicture}\n$0', description: en ? 'PGFPlots axis chart' : 'PGFPlots 坐标图' },
        { prefix: 'tnode', body: '\\node[${1:draw, rounded corners}] (${2:n1}) at (${3:0,0}) {${4:Label}};$0', description: en ? 'TikZ node' : 'TikZ 节点' },
        { prefix: 'tdraw', body: '\\draw[${1:->, thick}] (${2:a}) -- node[${3:above}] {${4:label}} (${5:b});$0', description: en ? 'TikZ labeled arrow' : 'TikZ 带标注箭头' },
        { prefix: 'tscope', body: '\\begin{scope}[shift={(${1:0,0})}]\n  $2\n\\end{scope}\n$0', description: en ? 'TikZ shifted scope' : 'TikZ 局部作用域' },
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

export function parseImportedSnippetPackJson(rawJson: string, fallbackName = L('导入片段包', 'Imported Pack')): { ok: boolean; packs: SnippetPack[]; error?: string } {
  let parsed: any;
  try { parsed = JSON.parse(stripJsoncComments(rawJson)); } catch { return { ok: false, packs: [], error: L('JSON 解析失败', 'Invalid JSON') }; }
  if (!parsed || typeof parsed !== 'object') return { ok: false, packs: [], error: L('格式无效', 'Invalid format') };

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
  if (!packs.length) return { ok: false, packs: [], error: L('未识别到有效的代码片段条目', 'No valid snippet entries found') };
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
      const name = typeof p.name === 'string' && p.name.trim() ? p.name.trim().slice(0, 60) : L('片段包', 'Snippet Pack');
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
  const parsed = parseImportedSnippetPackJson(res.content, L('项目共享片段', 'Project Snippets'));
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
    title: en ? 'Snippet Packs' : '代码片段包',
    width: 620,
    bodyHtml: `
      ${opts.completionMode === 'off' ? `<div id="sp-comp-warn" class="ext-cmd-row" style="margin-bottom:10px;background:var(--bg-subtle)">
        <span style="font-size:12px;color:var(--ink-secondary)">${en ? 'Completion is off' : '智能补全已关闭'}</span>
        <button type="button" class="btn-subtle" id="sp-enable-comp" style="height:24px;padding:0 10px;font-size:11.6px">${en ? 'Enable Manual (Alt+/)' : '切为手动补全 (Alt+/)'}</button>
      </div>` : ''}
      <div id="sp-local-banner" style="display:none;margin-bottom:8px"></div>
      <div id="sp-list" style="display:flex;flex-direction:column;gap:7px;max-height:290px;overflow-y:auto;margin-bottom:12px"></div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
        <select id="sp-builtin-sel" class="settings-select" style="flex:1 1 200px">
          ${builtinPacks.map((p) => `<option value="${escHtml(p.id)}">${escHtml(p.name)} (${p.snippets.length})</option>`).join('')}
        </select>
        <button type="button" class="btn-subtle" id="sp-add-builtin" disabled>${en ? 'Add Built-In Pack' : '导入内置包'}</button>
        <button type="button" class="btn-subtle" id="sp-import-json" disabled>${en ? 'Import .json…' : '导入 .json…'}</button>
      </div>
      <div id="sp-err" style="font-size:12px;color:var(--accent-danger);margin-top:6px;min-height:16px"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${en ? 'Cancel' : '取消'}</button>
      <button type="button" class="btn-save" id="sp-save" disabled>${en ? 'Save' : '保存'}</button>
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
      listEl.innerHTML = `<div style="color:var(--ink-muted);font-size:12.2px;padding:10px 2px">${en ? 'Loading snippet packs…' : '正在读取代码片段包…'}</div>`;
      return;
    }
    if (localPacks.length) {
      const totalLocal = localPacks.reduce((s, p) => s + p.snippets.length, 0);
      localBanner.style.display = 'block';
      localBanner.innerHTML = `<div class="ext-cmd-row" style="background:var(--bg-subtle)"><div class="ext-row-meta"><span class="ext-row-title">.texline-snippets.json · ${escHtml(localPacks.map((p) => p.name).join(' / '))}</span><span class="ext-row-sub">${en ? `${totalLocal} project-shared snippet(s) active` : `已自动加载当前项目共享片段（${totalLocal} 条）`}</span></div></div>`;
    }
    if (!store.packs.length) {
      listEl.innerHTML = `<div style="color:var(--ink-muted);font-size:12.2px;padding:10px 2px">${en ? 'No snippet packs imported' : '暂无代码片段包'}</div>`;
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
            <span>${en ? 'Global' : '全局'}</span>
          </label>
          <select class="settings-select" style="width:104px;height:25px;font-size:11.5px" data-proj="${idx}" ${dirKey ? '' : 'disabled'}>
            <option value="inherit"${ov === 'inherit' ? ' selected' : ''}>${en ? 'Follow Global' : '跟随全局'}</option>
            <option value="enable"${ov === 'enable' ? ' selected' : ''}>${en ? 'On Here' : '本项目启用'}</option>
            <option value="disable"${ov === 'disable' ? ' selected' : ''}>${en ? 'Off Here' : '本项目禁用'}</option>
          </select>
          <button type="button" class="btn-subtle" style="height:25px;padding:0 8px;font-size:11.5px" data-exp="${idx}">${en ? 'Export' : '导出'}</button>
          <button type="button" class="btn-link-muted" data-del="${idx}">${en ? 'Remove' : '移除'}</button>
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
      opts.onToast(wr?.ok ? (en ? 'Exported snippet pack' : '已导出代码片段包') : (en ? 'Export failed' : '导出失败'));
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
      errEl.textContent = en ? 'Pack already imported' : '该内置片段包已在列表中';
      return;
    }
    if (store.packs.length >= 32) { errEl.textContent = en ? 'Maximum 32 packs reached' : '最多导入 32 个片段包'; return; }
    store.packs.push({ ...tpl, snippets: tpl.snippets.map((s) => ({ ...s })) });
    render();
  });

  importBtn.addEventListener('click', async () => {
    if (!loaded || !bridge.isNative) return;
    errEl.textContent = '';
    const picked = await bridge.invoke<{ path?: string }>('file.openDialog').catch(() => null);
    if (!picked?.path) return;
    const rd = await bridge.invoke<{ content?: string }>('file.read', { path: picked.path }).catch(() => null);
    if (!rd?.content) { errEl.textContent = en ? 'Failed reading file' : '读取片段包文件失败'; return; }
    const stem = (picked.path.split(/[\\/]/).pop() || 'snippets').replace(/\.(json|code-snippets)$/i, '');
    const parsed = parseImportedSnippetPackJson(rd.content, stem);
    if (!parsed.ok) { errEl.textContent = parsed.error || (en ? 'Invalid snippet pack' : '片段包格式无效'); return; }
    for (const np of parsed.packs) {
      if (store.packs.length >= 32) { errEl.textContent = en ? 'Maximum 32 packs reached' : '最多导入 32 个片段包'; break; }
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
      errEl.textContent = en ? 'Failed saving snippet packs' : '保存失败，文件已变动或超出上限';
      saveBtn.disabled = false;
      return;
    }
    opts.onChanged(store);
    opts.onToast(en ? 'Saved snippet packs' : '已保存代码片段包');
    close();
  });

  render();
  void Promise.all([loadSnippetPackStore(), loadProjectLocalSnippetPacks(opts.docDir)]).then(([res, lp]) => {
    if (!body.isConnected) return;
    if (!res.ok) {
      errEl.textContent = en ? 'Failed reading snippet-packs.json; saving disabled to prevent overwrite' : '读取片段包配置失败，已阻止覆盖保存';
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
