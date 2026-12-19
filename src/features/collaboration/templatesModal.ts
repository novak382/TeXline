import { bridge } from '../../bridge/nativeBridge';
import { mountModal, qs } from '../../ui/dom';
import { L, isEnUi } from '../../ui/i18n';

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  files: { relPath: string; content: string }[];
  entryFile: string;
  isCustom?: boolean;
}

const SAMPLE_BIB = `@article{example2025,
  author  = {Author, First and Author, Second},
  title   = {Sample Reference Title},
  journal = {Journal of Mathematical Research},
  year    = {2025},
  volume  = {42},
  pages   = {1--18}
}
`;

export function isSafeTemplateRelPath(relPath: string): boolean {
  if (typeof relPath !== 'string') return false;
  const trimmed = relPath.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  if (/[\0-\x1f\x7f<>:"|?*]/.test(trimmed)) return false;
  const parts = trimmed.split(/[\\/]+/);
  return parts.length > 0 && parts.every((seg) => Boolean(seg) && seg !== '.' && seg !== '..');
}

export function sanitizeCustomTemplates(raw: unknown): ProjectTemplate[] {
  if (!Array.isArray(raw)) return [];
  const valid: ProjectTemplate[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id.trim()) continue;
    if (typeof rec.name !== 'string' || !rec.name.trim()) continue;
    if (typeof rec.entryFile !== 'string' || !isSafeTemplateRelPath(rec.entryFile)) continue;
    if (!Array.isArray(rec.files)) continue;
    const files: { relPath: string; content: string }[] = [];
    for (const f of rec.files) {
      if (!f || typeof f !== 'object') continue;
      const fr = f as Record<string, unknown>;
      if (typeof fr.relPath !== 'string' || !isSafeTemplateRelPath(fr.relPath)) continue;
      if (typeof fr.content !== 'string') continue;
      files.push({ relPath: fr.relPath.trim(), content: fr.content });
    }
    if (!files.length) continue;
    const entryMatches = files.some((f) => f.relPath === rec.entryFile);
    valid.push({
      id: rec.id.trim(),
      name: rec.name.trim(),
      description: typeof rec.description === 'string' ? rec.description : '',
      entryFile: entryMatches ? rec.entryFile.trim() : files[0].relPath,
      files,
      isCustom: true,
    });
  }
  return valid;
}

export function getBuiltinTemplates(lang?: 'zh' | 'en'): ProjectTemplate[] {
  const en = lang ? lang === 'en' : isEnUi();
  return [
    {
      id: 'ams-article',
      name: en ? 'AMS Math Article (amsart)' : 'AMS 数学论文 (amsart)',
      description: 'amsart · amsmath / amsthm / mathtools',
      entryFile: 'main.tex',
      files: [
        {
          relPath: 'main.tex',
          content: `% !TEX program = pdflatex
\\documentclass[11pt,reqno]{amsart}
\\usepackage[margin=1in]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage{amsmath,amssymb,amsthm,mathtools}
\\usepackage{booktabs,microtype}
\\usepackage[hidelinks]{hyperref}

\\numberwithin{equation}{section}

\\theoremstyle{plain}
\\newtheorem{theorem}{Theorem}[section]
\\newtheorem{lemma}[theorem]{Lemma}
\\newtheorem{proposition}[theorem]{Proposition}
\\newtheorem{corollary}[theorem]{Corollary}

\\theoremstyle{definition}
\\newtheorem{definition}[theorem]{Definition}
\\newtheorem{example}[theorem]{Example}

\\theoremstyle{remark}
\\newtheorem{remark}[theorem]{Remark}

\\title{Paper Title}
\\author{Author Name}
\\address{Department, Institution}
\\email{author@example.edu}
\\date{\\today}

\\begin{document}

\\begin{abstract}
  Concise summary of the main theorem and proof strategy.
\\end{abstract}

\\maketitle

\\section{Introduction}
We study the problem formulated in~\\cite{example2025}.

\\section{Main Results}
\\begin{theorem}\\label{thm:main}
  Under regularity assumptions, the estimator satisfies
  \\begin{equation}\\label{eq:rate}
    \\|\\hat{\\theta}_n - \\theta^\\star\\|_2 \\le C n^{-1/2}.
  \\end{equation}
\\end{theorem}

\\begin{proof}
  Apply concentration to obtain~\\eqref{eq:rate}.
\\end{proof}

\\bibliographystyle{amsplain}
\\bibliography{references}
\\end{document}
`,
        },
        { relPath: 'references.bib', content: SAMPLE_BIB },
      ],
    },
    {
      id: 'zh-ctexart',
      name: en ? 'Chinese Paper (ctexart)' : '中文学术论文 (ctexart)',
      description: 'ctexart · xelatex / amsmath / amsthm',
      entryFile: 'main.tex',
      files: [
        {
          relPath: 'main.tex',
          content: `% !TEX program = xelatex
\\documentclass[11pt,a4paper]{ctexart}
\\usepackage[margin=1in]{geometry}
\\usepackage{amsmath,amssymb,amsthm,mathtools,booktabs,graphicx}
\\usepackage[hidelinks]{hyperref}

\\numberwithin{equation}{section}

\\newtheorem{theorem}{定理}[section]
\\newtheorem{lemma}[theorem]{引理}
\\newtheorem{definition}{定义}[section]
\\newtheorem{remark}{注}[section]

\\title{论文标题}
\\author{作者姓名}
\\date{\\today}

\\begin{document}
\\maketitle

\\begin{abstract}
  研究背景、核心方法与主要结论概述
\\end{abstract}

\\section{引言}
考虑文献~\\cite{example2025} 中的基本设定

\\section{主要结果}
\\begin{theorem}\\label{thm:main}
  在正则条件下，估计量满足
  \\begin{align}
    \\|\\hat{\\theta}_n - \\theta^\\star\\|_2 &\\le C n^{-1/2}
  \\end{align}
\\end{theorem}

\\begin{proof}
  由集中不等式即可得到上述估计
\\end{proof}

\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`,
        },
        { relPath: 'references.bib', content: SAMPLE_BIB },
      ],
    },
    {
      id: 'beamer-minimal',
      name: en ? 'Beamer Minimalist Deck (16:9)' : 'Beamer 极简幻灯片 (16:9)',
      description: en ? 'beamer 16:9 · minimalist layout' : 'ctexbeamer 16:9 · 极简版式',
      entryFile: 'slides.tex',
      files: [
        {
          relPath: 'slides.tex',
          content: en
            ? `% !TEX program = pdflatex
\\documentclass[aspectratio=169,11pt]{beamer}
\\usetheme{default}
\\usecolortheme{default}
\\setbeamertemplate{navigation symbols}{}
\\setbeamertemplate{footline}[frame number]
\\setbeamercolor{structure}{fg=black!85}
\\setbeamercolor{frametitle}{fg=black!90}
\\usepackage{amsmath,amssymb,booktabs}

\\title{Presentation Title}
\\subtitle{Subtitle}
\\author{Speaker Name}
\\institute{Institution}
\\date{\\today}

\\begin{document}

\\begin{frame}[plain]
  \\titlepage
\\end{frame}

\\section{Motivation}
\\begin{frame}{Problem Setup}
  \\begin{itemize}
    \\item<1-> Background and open question
    \\item<2-> Key technical bottleneck
    \\item<3-> Main contribution
  \\end{itemize}
  \\note{Add speaker notes here.}
\\end{frame}

\\section{Main Theorem}
\\begin{frame}{Key Result}
  \\begin{theorem}
    Under regularity conditions, the error decays at rate $O(n^{-1/2})$.
  \\end{theorem}
  \\medskip
  \\begin{table}
    \\centering
    \\begin{tabular}{lcc}
      \\toprule
      Method & Rate & Runtime \\\\
      \\midrule
      Baseline & $O(n^{-1/4})$ & $O(n^2)$ \\\\
      Ours & $O(n^{-1/2})$ & $O(n \\log n)$ \\\\
      \\bottomrule
    \\end{tabular}
  \\end{table}
\\end{frame}

\\end{document}
`
            : `% !TEX program = xelatex
\\documentclass[aspectratio=169,11pt]{ctexbeamer}
\\usetheme{default}
\\usecolortheme{default}
\\setbeamertemplate{navigation symbols}{}
\\setbeamertemplate{footline}[frame number]
\\setbeamercolor{structure}{fg=black!85}
\\setbeamercolor{frametitle}{fg=black!90}
\\usepackage{amsmath,amssymb,booktabs}

\\title{学术报告标题}
\\subtitle{副标题}
\\author{报告人}
\\institute{研究机构}
\\date{\\today}

\\begin{document}

\\begin{frame}[plain]
  \\titlepage
\\end{frame}

\\section{研究背景}
\\begin{frame}{问题动机}
  \\begin{itemize}
    \\item<1-> 研究背景与核心问题
    \\item<2-> 现有方法的关键瓶颈
    \\item<3-> 本文主要贡献
  \\end{itemize}
  \\note{在此记录讲者备注}
\\end{frame}

\\section{主要定理}
\\begin{frame}{核心结果}
  \\begin{theorem}
    满足正则条件时，误差以 $O(n^{-1/2})$ 速率收敛
  \\end{theorem}
  \\medskip
  \\begin{table}
    \\centering
    \\begin{tabular}{lcc}
      \\toprule
      方法 & 收敛速率 & 复杂度 \\\\
      \\midrule
      基线方法 & $O(n^{-1/4})$ & $O(n^2)$ \\\\
      本文方法 & $O(n^{-1/2})$ & $O(n \\log n)$ \\\\
      \\bottomrule
    \\end{tabular}
  \\end{table}
\\end{frame}

\\end{document}
`,
        },
      ],
    },
    {
      id: 'twocol-conf',
      name: en ? 'Two-Column Conference Paper' : '双栏会议论文 (twocolumn)',
      description: 'twocolumn · booktabs / graphicx / hyperref',
      entryFile: 'main.tex',
      files: [
        {
          relPath: 'main.tex',
          content: `% !TEX program = pdflatex
\\documentclass[10pt,twocolumn]{article}
\\usepackage[margin=0.75in,columnsep=0.25in]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage{amsmath,amssymb,amsthm,booktabs,graphicx,microtype}
\\usepackage[hidelinks]{hyperref}

\\title{Conference Paper Title}
\\author{First Author \\and Second Author}
\\date{}

\\begin{document}
\\maketitle

\\begin{abstract}
  Brief abstract summarizing problem, method, and empirical results.
\\end{abstract}

\\input{sections/intro}

\\section{Method}
\\begin{align}
  \\mathcal{L}(\\theta) &= \\frac{1}{n} \\sum_{i=1}^n \\ell(f_\\theta(x_i), y_i)
\\end{align}

\\section{Experiments}
\\begin{table}[t]
  \\centering
  \\caption{Benchmark comparison.}
  \\label{tab:main}
  \\begin{tabular}{lcc}
    \\toprule
    Model & Accuracy & Latency \\\\
    \\midrule
    Baseline & 84.2 & 12.4 ms \\\\
    Proposed & 89.6 & 8.1 ms \\\\
    \\bottomrule
  \\end{tabular}
\\end{table}

\\bibliographystyle{plain}
\\bibliography{references}
\\end{document}
`,
        },
        {
          relPath: 'sections/intro.tex',
          content: `\\section{Introduction}
State the motivation and key findings with citation~\\cite{example2025}.
`,
        },
        { relPath: 'references.bib', content: SAMPLE_BIB },
      ],
    },
    {
      id: 'tech-note',
      name: en ? 'Technical Note' : '技术笔记 (article)',
      description: en ? 'article · compact layout / listings' : 'article · 紧凑版面 / 推导与代码',
      entryFile: 'note.tex',
      files: [
        {
          relPath: 'note.tex',
          content: en
            ? `% !TEX program = pdflatex
\\documentclass[11pt]{article}
\\usepackage[margin=0.85in]{geometry}
\\usepackage[T1]{fontenc}
\\usepackage{amsmath,amssymb,amsthm,booktabs,listings,microtype}
\\usepackage[hidelinks]{hyperref}

\\lstset{basicstyle=\\ttfamily\\small,frame=single,breaklines=true}

\\title{Technical Note Title}
\\author{Author Name}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{Setup}
Outline assumptions, notation, and target objective.

\\section{Derivation}
\\begin{align*}
  g(x) &= \\int_0^x f(t)\\,dt \\\\
  g'(x) &= f(x)
\\end{align*}

\\section{Reference Implementation}
\\begin{lstlisting}[language=Python]
def solve(x):
    return x * x
\\end{lstlisting}

\\end{document}
`
            : `% !TEX program = xelatex
\\documentclass[11pt,a4paper]{ctexart}
\\usepackage[margin=0.85in]{geometry}
\\usepackage{amsmath,amssymb,amsthm,booktabs,listings}
\\usepackage[hidelinks]{hyperref}

\\lstset{basicstyle=\\ttfamily\\small,frame=single,breaklines=true}

\\title{技术笔记标题}
\\author{作者姓名}
\\date{\\today}

\\begin{document}
\\maketitle

\\section{问题设定}
记录核心假设、符号约定与待验证目标

\\section{关键推导}
\\begin{align*}
  g(x) &= \\int_0^x f(t)\\,dt \\\\
  g'(x) &= f(x)
\\end{align*}

\\section{参考实现}
\\begin{lstlisting}[language=Python]
def solve(x):
    return x * x
\\end{lstlisting}

\\end{document}
`,
        },
      ],
    },
  ];
}

export function openTemplatesModal(onOpenCreated: (entryPath: string) => void): void {
  const builtins = getBuiltinTemplates();
  let customTemplates: ProjectTemplate[] = [];
  let selectedId = (isEnUi() ? builtins[0] : builtins[1]).id;
  let previewFileIdx = 0;

  const modal = mountModal({
    boxStyle: 'width:740px;height:520px',
    html: `
      <div class="wb-header"><strong class="wb-header-title" id="tpl-dlg-title">${L('模板', 'Templates')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="tpl-import">${L('导入模板…', 'Import…')}</button></div></div>
      <div class="wb-split list-detail">
        <div style="border-right:1px solid var(--border);background:var(--bg-chrome);padding:8px;display:flex;flex-direction:column;gap:2px" id="tpl-list"></div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;background:#ffffff" id="tpl-detail"></div>
      </div>
      <div class="workbench-foot">
        <span id="tpl-status" style="font-size:12px;color:var(--ink-muted)"></span>
        <div style="display:flex;gap:8px"><button class="btn-subtle" id="tpl-close">${L('关闭', 'Close')}</button><button class="btn-save" id="tpl-create">${L('创建项目…', 'Create Project…')}</button></div>
      </div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'tpl-dlg-title');
  const listEl = qs(modal.box, '#tpl-list');
  const detailEl = qs(modal.box, '#tpl-detail');
  const statusEl = qs(modal.box, '#tpl-status');
  const all = () => [...builtins, ...customTemplates];

  const render = () => {
    listEl.textContent = '';
    for (const t of all()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `settings-rail-btn${t.id === selectedId ? ' active' : ''}`;
      b.textContent = t.name;
      b.addEventListener('click', () => {
        selectedId = t.id;
        previewFileIdx = 0;
        render();
      });
      listEl.appendChild(b);
    }

    const cur = all().find((t) => t.id === selectedId) || builtins[0];
    const safeIdx = Math.max(0, Math.min(previewFileIdx, cur.files.length - 1));
    detailEl.textContent = '';

    const titleEl = document.createElement('div');
    titleEl.style.cssText = 'font-size:14px;font-weight:600';
    titleEl.textContent = cur.name;

    const descEl = document.createElement('div');
    descEl.style.cssText = 'font-size:12.5px;color:var(--ink-secondary)';
    descEl.textContent = cur.description;

    const groupTitle = document.createElement('div');
    groupTitle.className = 'settings-group-title';
    groupTitle.textContent = L(`包含文件 (${cur.files.length})`, `Files (${cur.files.length})`);

    const filesWrap = document.createElement('div');
    filesWrap.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;font-family:var(--editor-font);font-size:12px';
    cur.files.forEach((f, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `btn-subtle${idx === safeIdx ? ' active' : ''}`;
      btn.style.cssText = 'padding:2px 8px;font-size:12px;font-family:var(--editor-font)';
      btn.textContent = f.relPath;
      btn.addEventListener('click', () => {
        previewFileIdx = idx;
        render();
      });
      filesWrap.appendChild(btn);
    });

    const pre = document.createElement('pre');
    pre.className = 'wb-code-preview';
    pre.style.cssText = 'margin-top:4px;flex:1 1 auto;min-height:180px;max-height:240px;overflow:auto';
    pre.textContent = cur.files[safeIdx]?.content ?? '';

    detailEl.append(titleEl, descEl, groupTitle, filesWrap, pre);
  };

  bridge.invoke<{ exists: boolean; data: unknown }>('store.readJson', { relPath: 'templates.json' })
    .then((r) => {
      if (r?.exists) customTemplates = sanitizeCustomTemplates(r.data);
      render();
    })
    .catch(render);

  qs(modal.box, '#tpl-import').addEventListener('click', async () => {
    const picked = await bridge.invoke<{ path: string }>('file.openDialog').catch(() => ({ path: '' }));
    if (!picked?.path) return;
    const rd = await bridge.invoke<{ content: string }>('file.read', { path: picked.path }).catch(() => null);
    if (!rd || typeof rd.content !== 'string') {
      statusEl.textContent = L('无法读取所选模板文件', 'Could not read selected template file');
      return;
    }
    const rawBase = picked.path.split(/[\\/]/).pop() || 'template.tex';
    const base = isSafeTemplateRelPath(rawBase) ? rawBase : 'template.tex';
    const tpl: ProjectTemplate = {
      id: `custom_${Date.now()}`,
      name: `${L('自定义：', 'Custom: ')}${base}`,
      description: `${L('导入自 ', 'Imported from ')}${picked.path}`,
      entryFile: base,
      files: [{ relPath: base, content: rd.content }],
      isCustom: true,
    };
    customTemplates.push(tpl);
    selectedId = tpl.id;
    previewFileIdx = 0;
    await bridge.invoke('store.writeJson', { relPath: 'templates.json', data: customTemplates }).catch(() => {});
    render();
  });

  qs(modal.box, '#tpl-create').addEventListener('click', async () => {
    const cur = all().find((t) => t.id === selectedId);
    if (!cur || !cur.files.length) return;
    const folder = await bridge.invoke<{ path: string }>('file.pickFolder', {
      title: L('选择新项目保存文件夹', 'Select New Project Folder'),
    }).catch(() => ({ path: '' }));
    if (!folder?.path) return;

    for (const f of cur.files) {
      if (!isSafeTemplateRelPath(f.relPath)) {
        statusEl.textContent = L(`模板文件路径无效：${f.relPath}`, `Invalid template file path: ${f.relPath}`);
        return;
      }
    }
    if (!isSafeTemplateRelPath(cur.entryFile)) {
      statusEl.textContent = L(`入口文件路径无效：${cur.entryFile}`, `Invalid entry file path: ${cur.entryFile}`);
      return;
    }

    try {
      for (const f of cur.files) {
        const dst = `${folder.path}\\${f.relPath.replace(/\//g, '\\')}`;
        const created = await bridge.invoke<{ ok?: boolean; error?: string }>('file.create', { path: dst, content: f.content });
        if (created && created.ok === false) {
          statusEl.textContent = created.error || L(`创建文件失败：${f.relPath}`, `Failed to create file: ${f.relPath}`);
          return;
        }
      }
    } catch {
      statusEl.textContent = L('创建项目文件失败', 'Failed to create project files');
      return;
    }

    const entry = `${folder.path}\\${cur.entryFile.replace(/\//g, '\\')}`;
    statusEl.textContent = `${L('已创建项目：', 'Created project: ')}${entry}`;
    modal.close();
    onOpenCreated(entry);
  });

  qs(modal.box, '#tpl-close').addEventListener('click', modal.close);
}
