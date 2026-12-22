import { bridge } from '../../bridge/nativeBridge';
import { mountModal, qs } from '../../ui/dom';
import { getCurrentLang, t, tr } from '../../ui/i18n';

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
  const en = lang ? lang === 'en' : getCurrentLang() === 'en';
  return [
    {
      id: 'ams-article',
      name: tr(en ? 'en' : 'zh', 'templates.amsMathArticleAmsart'),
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
      name: tr(en ? 'en' : 'zh', 'templates.chinesePaperCtexart'),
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
      name: tr(en ? 'en' : 'zh', 'templates.beamerMinimalistDeck16'),
      description: tr(en ? 'en' : 'zh', 'templates.beamer169Minimalist'),
      entryFile: 'slides.tex',
      files: [
        {
          relPath: 'slides.tex',
          content: (en ? "% !TEX program = pdflatex\n\\documentclass[aspectratio=169,11pt]{beamer}\n\\usetheme{default}\n\\usecolortheme{default}\n\\setbeamertemplate{navigation symbols}{}\n\\setbeamertemplate{footline}[frame number]\n\\setbeamercolor{structure}{fg=black!85}\n\\setbeamercolor{frametitle}{fg=black!90}\n\\usepackage{amsmath,amssymb,booktabs}\n\n\\title{Presentation Title}\n\\subtitle{Subtitle}\n\\author{Speaker Name}\n\\institute{Institution}\n\\date{\\today}\n\n\\begin{document}\n\n\\begin{frame}[plain]\n  \\titlepage\n\\end{frame}\n\n\\section{Motivation}\n\\begin{frame}{Problem Setup}\n  \\begin{itemize}\n    \\item<1-> Background and open question\n    \\item<2-> Key technical bottleneck\n    \\item<3-> Main contribution\n  \\end{itemize}\n  \\note{Add speaker notes here.}\n\\end{frame}\n\n\\section{Main Theorem}\n\\begin{frame}{Key Result}\n  \\begin{theorem}\n    Under regularity conditions, the error decays at rate $O(n^{-1/2})$.\n  \\end{theorem}\n  \\medskip\n  \\begin{table}\n    \\centering\n    \\begin{tabular}{lcc}\n      \\toprule\n      Method & Rate & Runtime \\\\\n      \\midrule\n      Baseline & $O(n^{-1/4})$ & $O(n^2)$ \\\\\n      Ours & $O(n^{-1/2})$ & $O(n \\log n)$ \\\\\n      \\bottomrule\n    \\end{tabular}\n  \\end{table}\n\\end{frame}\n\n\\end{document}\n" : "% !TEX program = xelatex\n\\documentclass[aspectratio=169,11pt]{ctexbeamer}\n\\usetheme{default}\n\\usecolortheme{default}\n\\setbeamertemplate{navigation symbols}{}\n\\setbeamertemplate{footline}[frame number]\n\\setbeamercolor{structure}{fg=black!85}\n\\setbeamercolor{frametitle}{fg=black!90}\n\\usepackage{amsmath,amssymb,booktabs}\n\n\\title{学术报告标题}\n\\subtitle{副标题}\n\\author{报告人}\n\\institute{研究机构}\n\\date{\\today}\n\n\\begin{document}\n\n\\begin{frame}[plain]\n  \\titlepage\n\\end{frame}\n\n\\section{研究背景}\n\\begin{frame}{问题动机}\n  \\begin{itemize}\n    \\item<1-> 研究背景与核心问题\n    \\item<2-> 现有方法的关键瓶颈\n    \\item<3-> 本文主要贡献\n  \\end{itemize}\n  \\note{在此记录讲者备注}\n\\end{frame}\n\n\\section{主要定理}\n\\begin{frame}{核心结果}\n  \\begin{theorem}\n    满足正则条件时，误差以 $O(n^{-1/2})$ 速率收敛\n  \\end{theorem}\n  \\medskip\n  \\begin{table}\n    \\centering\n    \\begin{tabular}{lcc}\n      \\toprule\n      方法 & 收敛速率 & 复杂度 \\\\\n      \\midrule\n      基线方法 & $O(n^{-1/4})$ & $O(n^2)$ \\\\\n      本文方法 & $O(n^{-1/2})$ & $O(n \\log n)$ \\\\\n      \\bottomrule\n    \\end{tabular}\n  \\end{table}\n\\end{frame}\n\n\\end{document}\n"),
        },
      ],
    },
    {
      id: 'twocol-conf',
      name: tr(en ? 'en' : 'zh', 'templates.twoColumnConferencePaper'),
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
      name: tr(en ? 'en' : 'zh', 'templates.technicalNote'),
      description: tr(en ? 'en' : 'zh', 'templates.articleCompactLayoutListings'),
      entryFile: 'note.tex',
      files: [
        {
          relPath: 'note.tex',
          content: (en ? "% !TEX program = pdflatex\n\\documentclass[11pt]{article}\n\\usepackage[margin=0.85in]{geometry}\n\\usepackage[T1]{fontenc}\n\\usepackage{amsmath,amssymb,amsthm,booktabs,listings,microtype}\n\\usepackage[hidelinks]{hyperref}\n\n\\lstset{basicstyle=\\ttfamily\\small,frame=single,breaklines=true}\n\n\\title{Technical Note Title}\n\\author{Author Name}\n\\date{\\today}\n\n\\begin{document}\n\\maketitle\n\n\\section{Setup}\nOutline assumptions, notation, and target objective.\n\n\\section{Derivation}\n\\begin{align*}\n  g(x) &= \\int_0^x f(t)\\,dt \\\\\n  g'(x) &= f(x)\n\\end{align*}\n\n\\section{Reference Implementation}\n\\begin{lstlisting}[language=Python]\ndef solve(x):\n    return x * x\n\\end{lstlisting}\n\n\\end{document}\n" : "% !TEX program = xelatex\n\\documentclass[11pt,a4paper]{ctexart}\n\\usepackage[margin=0.85in]{geometry}\n\\usepackage{amsmath,amssymb,amsthm,booktabs,listings}\n\\usepackage[hidelinks]{hyperref}\n\n\\lstset{basicstyle=\\ttfamily\\small,frame=single,breaklines=true}\n\n\\title{技术笔记标题}\n\\author{作者姓名}\n\\date{\\today}\n\n\\begin{document}\n\\maketitle\n\n\\section{问题设定}\n记录核心假设、符号约定与待验证目标\n\n\\section{关键推导}\n\\begin{align*}\n  g(x) &= \\int_0^x f(t)\\,dt \\\\\n  g'(x) &= f(x)\n\\end{align*}\n\n\\section{参考实现}\n\\begin{lstlisting}[language=Python]\ndef solve(x):\n    return x * x\n\\end{lstlisting}\n\n\\end{document}\n"),
        },
      ],
    },
  ];
}

export function openTemplatesModal(onOpenCreated: (entryPath: string) => void): void {
  const builtins = getBuiltinTemplates();
  let customTemplates: ProjectTemplate[] = [];
  let selectedId = (getCurrentLang() === 'en' ? builtins[0] : builtins[1]).id;
  let previewFileIdx = 0;

  const modal = mountModal({
    boxStyle: 'width:740px;height:520px',
    html: `
      <div class="wb-header"><strong class="wb-header-title" id="tpl-dlg-title">${t('setStartTemplate')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="tpl-import">${t('templates.import')}</button></div></div>
      <div class="wb-split list-detail">
        <div style="border-right:1px solid var(--border);background:var(--bg-chrome);padding:8px;display:flex;flex-direction:column;gap:2px" id="tpl-list"></div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;background:#ffffff" id="tpl-detail"></div>
      </div>
      <div class="workbench-foot">
        <span id="tpl-status" style="font-size:12px;color:var(--ink-muted)"></span>
        <div style="display:flex;gap:8px"><button class="btn-subtle" id="tpl-close">${t('diagClose')}</button><button class="btn-save" id="tpl-create">${t('templates.createProject')}</button></div>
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
    groupTitle.textContent = t('templates.files', { count: cur.files.length });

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
      statusEl.textContent = t('templates.couldNotReadSelected');
      return;
    }
    const rawBase = picked.path.split(/[\\/]/).pop() || 'template.tex';
    const base = isSafeTemplateRelPath(rawBase) ? rawBase : 'template.tex';
    const tpl: ProjectTemplate = {
      id: `custom_${Date.now()}`,
      name: `${t('templates.custom')}${base}`,
      description: `${t('templates.importedFrom')}${picked.path}`,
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
      title: t('templates.selectNewProjectFolder'),
    }).catch(() => ({ path: '' }));
    if (!folder?.path) return;

    for (const f of cur.files) {
      if (!isSafeTemplateRelPath(f.relPath)) {
        statusEl.textContent = t('templates.invalidTemplateFilePath', { relPath: f.relPath });
        return;
      }
    }
    if (!isSafeTemplateRelPath(cur.entryFile)) {
      statusEl.textContent = t('templates.invalidEntryFilePath', { entryFile: cur.entryFile });
      return;
    }

    try {
      for (const f of cur.files) {
        const dst = `${folder.path}\\${f.relPath.replace(/\//g, '\\')}`;
        const created = await bridge.invoke<{ ok?: boolean; error?: string }>('file.create', { path: dst, content: f.content });
        if (created && created.ok === false) {
          statusEl.textContent = created.error || t('templates.failedToCreateFile', { relPath: f.relPath });
          return;
        }
      }
    } catch {
      statusEl.textContent = t('templates.failedToCreateProject');
      return;
    }

    const entry = `${folder.path}\\${cur.entryFile.replace(/\//g, '\\')}`;
    statusEl.textContent = `${t('templates.createdProject')}${entry}`;
    modal.close();
    onOpenCreated(entry);
  });

  qs(modal.box, '#tpl-close').addEventListener('click', modal.close);
}
