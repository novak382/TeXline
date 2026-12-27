import { highlightTree } from '@lezer/highlight';
import { bridge } from '../../bridge/nativeBridge';
import { joinPlatformPath, normalizePathForCompare } from '../../bridge/platform';
import { latexStreamLanguage, texlineHighlightStyle } from '../../editor/latexLanguage';
import { mountModal, qs, selectSegment } from '../../ui/dom';
import { getCurrentLang, t, tr } from '../../ui/i18n';

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  files: { relPath: string; content: string }[];
  entryFile: string;
  isCustom?: boolean;
}

// The 2022-07-05 edition of usrguide.tex, distributed with TeX Live.
const SAMPLE_BIB = `@manual{latex-authors,
  author = {{LaTeX Project Team}},
  title  = {{LaTeX} for authors --- current version},
  year   = {2022},
  note   = {2022-07-05}
}
`;

export function isSafeTemplateRelPath(relPath: string): boolean {
  if (typeof relPath !== 'string') return false;
  const trimmed = relPath.trim();
  if (!trimmed || trimmed.length > 200) return false;
  if (/^[a-zA-Z]:/.test(trimmed) || trimmed.startsWith('/') || trimmed.startsWith('\\')) return false;
  if (/[\0-\x1f\x7f<>:"|?*]/.test(trimmed)) return false;
  const parts = trimmed.split(/[\\/]+/);
  return parts.every((seg) => Boolean(seg) && !/[. ]$/.test(seg) && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(seg));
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
    const entryName = rec.entryFile.trim();
    const entryMatches = files.some((f) => f.relPath === entryName);
    valid.push({
      id: rec.id.trim(),
      name: rec.name.trim(),
      description: typeof rec.description === 'string' ? rec.description : '',
      entryFile: entryMatches ? entryName : files[0].relPath,
      files,
      isCustom: true,
    });
  }
  return valid;
}

export function getBuiltinTemplates(lang = getCurrentLang()): ProjectTemplate[] {
  const en = lang === 'en';
  const text = (zh: string, english: string) => en ? english : zh;
  const template = (
    id: string, name: string, description: string, source: string,
    entryFile = 'main.tex', extras: ProjectTemplate['files'] = [],
  ): ProjectTemplate => ({
    id, name, description, entryFile,
    files: [{ relPath: entryFile, content: source }, ...extras],
  });
  const references = () => ({ relPath: 'references.bib', content: SAMPLE_BIB });
  const article = (
    title: string, body: string, packages = '', english = en, twoColumn = false,
  ) => String.raw`% !TEX program = ${english ? 'pdflatex' : 'xelatex'}
\documentclass[${twoColumn ? '10pt,twocolumn' : '11pt,a4paper'}]{${english ? 'article' : 'ctexart'}}
\usepackage[margin=${twoColumn ? '0.75in,columnsep=0.25in' : '1in'}]{geometry}
${english ? '\\usepackage[T1]{fontenc}\n' : ''}\usepackage{graphicx,booktabs}
${packages ? packages + '\n' : ''}\usepackage[hidelinks]{hyperref}

\title{${title}}
\author{${english ? 'Author Name' : '作者姓名'}}
\date{}

\begin{document}
\maketitle
${body}
\end{document}
`;
  const paper = (english: boolean) => template(
    english ? 'research-article' : 'zh-ctexart',
    tr(lang, english ? 'templates.research' : 'templates.chinesePaperCtexart'),
    (english ? 'article · ' : 'ctexart · ') + tr(lang, 'templates.description.article'),
    article(english ? 'Article Title' : '论文标题', String.raw`
\begin{abstract}
  ${english ? 'Abstract text' : '摘要内容'}
\end{abstract}

\section{${english ? 'Introduction' : '引言'}}\label{sec:intro}

\section{${english ? 'Analysis' : '分析'}}\label{sec:analysis}

\section{${english ? 'Conclusion' : '结论'}}\label{sec:conclusion}

% \bibliographystyle{plain}
% \bibliography{references}`, '', english),
    'main.tex', [references()],
  );
  const comparison = String.raw`\begin{table}[htbp]
  \centering
  \caption{${text('样本概况', 'Sample characteristics')}}
  \label{tab:sample}
  \begin{tabular}{lcc}
    \toprule
    ${text('组别 & 数量 & 单位', 'Group & Count & Unit')} \\
    \midrule
    A & --- & --- \\
    B & --- & --- \\
    \bottomrule
  \end{tabular}
\end{table}`;

  return [
    paper(en), paper(!en),
    template('empirical', tr(lang, 'templates.empirical'), tr(lang, 'templates.description.empirical'),
      article(text('研究标题', 'Study Title'), String.raw`
\section{${text('研究问题', 'Research question')}}

\section{${text('材料与方法', 'Materials and methods')}}\label{sec:methods}
${text('样本概况见表', 'Sample characteristics are given in Table')}~\ref{tab:sample}${en ? '.' : ''}

${comparison}

\section{${text('结果', 'Results')}}
${text('观测结果见图', 'Observations are shown in Figure')}~\ref{fig:observations}${en ? '.' : ''}

\begin{figure}[htbp]
  \centering
  \IfFileExists{observations.pdf}
    {\includegraphics[width=0.72\linewidth]{observations.pdf}}
    {\fbox{\parbox[c][3cm][c]{0.72\linewidth}{\centering\texttt{observations.pdf}}}}
  \caption{${text('观测结果', 'Observations')}}
  \label{fig:observations}
\end{figure}

\section{${text('讨论', 'Discussion')}}

\section*{${text('数据可用性', 'Data availability')}}`)),
    template('humanities', tr(lang, 'templates.humanities'), tr(lang, 'templates.description.humanities'),
      article(text('论文标题', 'Essay Title'), String.raw`
\section{${text('研究背景', 'Historical context')}}\label{sec:context}
${text('史料与版本', 'Primary source and edition')}\footnote{${text('馆藏、索引号及页码', 'Collection, shelf mark and page number')}}${en ? '.' : ''}

\section{${text('文本细读', 'Close reading')}}\label{sec:reading}
\begin{quote}
  ${text('引文', 'Passage')}
\end{quote}

\section{${text('讨论', 'Discussion')}}
${text('参见第~\\ref{sec:context}~节', 'See Section~\\ref{sec:context}.')}`)),
    template('literature-review', tr(lang, 'templates.review'), tr(lang, 'templates.description.review'),
      article(text('综述标题', 'Review Title'), String.raw`
\section{${text('范围与筛选标准', 'Scope and selection criteria')}}\label{sec:scope}

\section{${text('主题综合', 'Thematic synthesis')}}
${text('文档命令与环境的定义见作者指南', 'The author guide covers the definition of document commands and environments')}~\cite{latex-authors}${en ? '.' : ''}

\section{${text('研究局限与展望', 'Limitations and outlook')}}

\bibliographystyle{plain}
\bibliography{references}`),
      'main.tex', [references()]),
    template('algorithm', tr(lang, 'templates.algorithm'), tr(lang, 'templates.description.algorithm'),
      article(text('算法设计', 'Algorithm Design'), String.raw`
\section{${text('问题描述', 'Problem statement')}}
${text('算法~\\ref{alg:count}~统计序列中非空记录的数量', 'Algorithm~\\ref{alg:count} counts nonempty records in a sequence.')}

\begin{algorithm}[htbp]
  \caption{${text('统计非空记录', 'Count nonempty records')}}
  \label{alg:count}
  \begin{algorithmic}[1]
    \Require ${text('记录序列', 'Sequence of records')} $S$
    \State $n \gets 0$
    \ForAll{$x \in S$}
      \If{$x \ne \emptyset$}
        \State $n \gets n + 1$
      \EndIf
    \EndFor
    \State \Return $n$
  \end{algorithmic}
\end{algorithm}

\section{${text('复杂度分析', 'Complexity analysis')}}`, '\\usepackage{algorithm,algpseudocode}')),
    template('ams-article', tr(lang, 'templates.amsMathArticleAmsart'),
      'amsart · amsmath / amsthm / mathtools', String.raw`% !TEX program = pdflatex
\documentclass[11pt,reqno]{amsart}
\usepackage[margin=1in]{geometry}
\usepackage[T1]{fontenc}
\usepackage{amsmath,amssymb,amsthm,mathtools}
\usepackage{booktabs,microtype}
\usepackage[hidelinks]{hyperref}

\numberwithin{equation}{section}

\theoremstyle{plain}
\newtheorem{theorem}{Theorem}[section]
\newtheorem{lemma}[theorem]{Lemma}
\newtheorem{proposition}[theorem]{Proposition}
\newtheorem{corollary}[theorem]{Corollary}

\theoremstyle{definition}
\newtheorem{definition}[theorem]{Definition}
\newtheorem{example}[theorem]{Example}

\theoremstyle{remark}
\newtheorem{remark}[theorem]{Remark}

\title{Paper Title}
\author{Author Name}
\address{Department, Institution}
\email{author@example.edu}
\date{\today}

\begin{document}

\begin{abstract}
  Abstract text
\end{abstract}

\maketitle

\section{Introduction}

\section{Main results}
\begin{theorem}\label{thm:sum}
  For every positive integer $n$,
  \begin{equation}\label{eq:sum}
    \sum_{j=1}^{n} j = \frac{n(n+1)}{2}.
  \end{equation}
\end{theorem}

\begin{proof}
  Add the sum to its reversal. Each of the $n$ pairs sums to $n+1$.
  Dividing by two gives~\eqref{eq:sum}.
\end{proof}

% \bibliographystyle{amsplain}
% \bibliography{references}
\end{document}
`, 'main.tex', [references()]),
    template('twocol-conf', tr(lang, 'templates.twoColumnConferencePaper'),
      'twocolumn · booktabs / graphicx / hyperref',
      article(text('会议论文标题', 'Conference Paper Title'), String.raw`
\begin{abstract}
  ${text('摘要内容', 'Abstract text')}
\end{abstract}

\input{sections/intro}

\section{${text('方法', 'Methods')}}

\section{${text('结果', 'Results')}}
${comparison}

\section{${text('结论', 'Conclusion')}}

% \bibliographystyle{plain}
% \bibliography{references}`, '', en, true), 'main.tex', [
        { relPath: 'sections/intro.tex', content: `\\section{${text('引言', 'Introduction')}}\\label{sec:intro}\n` },
        references(),
      ]),
    template('tech-note', tr(lang, 'templates.technicalNote'), tr(lang, 'templates.articleCompactLayoutListings'),
      article(text('技术笔记', 'Technical Note'), String.raw`
\section{${text('环境', 'Environment')}}
Python 3

\section{${text('复现步骤', 'Reproduction steps')}}
\begin{lstlisting}[language=Python,caption={Record count},label={lst:count}]
records = ["A", "", "B"]
print(sum(bool(record) for record in records))
\end{lstlisting}

\section{${text('输出', 'Output')}}
${text('代码~\\ref{lst:count}~输出', 'Listing~\\ref{lst:count} prints')} \texttt{2}${en ? '.' : ''}`,
      '\\usepackage{listings}'), 'note.tex'),
    template('beamer-minimal', tr(lang, 'templates.beamerMinimalistDeck16'),
      tr(lang, 'templates.beamer169Minimalist'), String.raw`% !TEX program = ${en ? 'pdflatex' : 'xelatex'}
\documentclass[aspectratio=169,11pt]{${en ? 'beamer' : 'ctexbeamer'}}
\setbeamertemplate{navigation symbols}{}
\setbeamertemplate{footline}[frame number]
\setbeamercolor{structure}{fg=black!85}
\setbeamercolor{frametitle}{fg=black!90}
\usepackage{booktabs}

\title{${text('学术报告标题', 'Presentation Title')}}
\subtitle{${text('副标题', 'Subtitle')}}
\author{${text('报告人', 'Speaker Name')}}
\institute{${text('研究机构', 'Institution')}}
\date{\today}

\begin{document}
\begin{frame}[plain]
  \titlepage
\end{frame}

\section{${text('研究背景', 'Background')}}
\begin{frame}{${text('研究问题', 'Research question')}}
  \begin{itemize}
    \item<1-> ${text('背景', 'Context')}
    \item<2-> ${text('问题', 'Question')}
    \item<3-> ${text('方法', 'Approach')}
  \end{itemize}
  \note{${text('讲者备注', 'Speaker notes')}}
\end{frame}

\section{${text('研究发现', 'Findings')}}
\begin{frame}{${text('结果与讨论', 'Results and discussion')}}
  \begin{block}{${text('主要发现', 'Key finding')}}
    ${text('证据与解释', 'Evidence and interpretation')}
  \end{block}
\end{frame}
\end{document}
`, 'slides.tex'),
  ];
}

// Use the editor's tokenizer and theme without creating a second CodeMirror view.
function previewTemplateFile(pre: HTMLElement, file: ProjectTemplate['files'][number]): void {
  const src = file.content;
  pre.scrollTo(0, 0);
  if (!file.relPath.endsWith('.tex') || src.length > 8192) {
    pre.textContent = src;
    return;
  }
  const fragment = document.createDocumentFragment();
  let offset = 0;
  highlightTree(latexStreamLanguage.parser.parse(src), texlineHighlightStyle, (from, to, classes) => {
    if (from > offset) fragment.append(src.slice(offset, from));
    const token = document.createElement('span');
    token.className = classes;
    token.textContent = src.slice(from, to);
    fragment.appendChild(token);
    offset = to;
  });
  fragment.append(src.slice(offset));
  pre.replaceChildren(fragment);
}

export function openTemplatesModal(onOpenCreated: (entryPath: string) => void): void {
  const builtins = getBuiltinTemplates();
  let customTemplates: ProjectTemplate[] = [];
  let selectedId = builtins[0].id;
  let previewFileIdx = 0;

  const modal = mountModal({
    boxStyle: 'width:740px;height:520px',
    html: `
      <div class="wb-header"><strong class="wb-header-title" id="tpl-dlg-title">${t('setStartTemplate')}</strong><div class="wb-toolbar"><button class="btn-subtle" id="tpl-import">${t('templates.import')}</button></div></div>
      <div class="wb-split list-detail">
        <div style="isolation:isolate;border-right:1px solid var(--border);background:var(--bg-chrome);padding:8px;display:flex;flex-direction:column;gap:2px" id="tpl-list"></div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px" id="tpl-detail"></div>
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

  const render = (focusSelection = false) => {
    listEl.textContent = '';
    for (const t of all()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `settings-rail-btn${t.id === selectedId ? ' active' : ''}`;
      b.textContent = t.name;
      b.style.flexShrink = '0';
      b.setAttribute('aria-pressed', String(t.id === selectedId));
      b.addEventListener('click', () => {
        if (t.id === selectedId) return;
        listEl.querySelector('.active')?.setAttribute('aria-pressed', 'false');
        b.setAttribute('aria-pressed', 'true');
        selectSegment(b);
        selectedId = t.id;
        previewFileIdx = 0;
        statusEl.textContent = '';
        renderDetail(t);
      });
      listEl.appendChild(b);
      if (focusSelection && t.id === selectedId) b.focus();
    }

    renderDetail(all().find((t) => t.id === selectedId) || builtins[0]);
  };

  const renderDetail = (cur: ProjectTemplate) => {
    const safeIdx = Math.max(0, Math.min(previewFileIdx, cur.files.length - 1));
    detailEl.textContent = '';

    const titleEl = document.createElement('div');
    titleEl.style.cssText = 'font-size:14px;font-weight:600';
    titleEl.textContent = cur.name;

    const descEl = document.createElement('div');
    descEl.style.cssText = 'font-size:12.5px;color:var(--ink-secondary)';
    descEl.textContent = cur.description;

    detailEl.append(titleEl, descEl);
    const filesWrap = document.createElement('div');
    filesWrap.className = 'seg-control';
    filesWrap.style.cssText = 'align-self:flex-start;flex-wrap:wrap;height:auto;max-width:100%';
    filesWrap.setAttribute('role', 'group');
    filesWrap.setAttribute('aria-label', t('templates.files', { count: cur.files.length }));
    cur.files.forEach((f, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = idx === safeIdx ? 'active' : '';
      btn.style.cssText = 'padding:4px 8px;font-size:12px;font-family:var(--editor-font);max-width:100%;overflow-wrap:anywhere';
      btn.setAttribute('aria-pressed', String(idx === safeIdx));
      btn.textContent = f.relPath;
      btn.addEventListener('click', () => {
        if (idx === previewFileIdx) return;
        filesWrap.querySelector('.active')?.setAttribute('aria-pressed', 'false');
        selectSegment(btn);
        btn.setAttribute('aria-pressed', 'true');
        previewFileIdx = idx;
        previewTemplateFile(pre, f);
      });
      filesWrap.appendChild(btn);
    });

    const pre = document.createElement('pre');
    pre.className = 'wb-code-preview';
    pre.style.cssText = 'margin-top:4px;flex:1 1 auto;min-height:140px;overflow:auto';
    if (cur.files.length > 1) detailEl.appendChild(filesWrap);
    previewTemplateFile(pre, cur.files[safeIdx]);
    detailEl.appendChild(pre);
  };

  render();
  const readCustom = () => bridge.invoke<{ exists: boolean; data: unknown; sha256?: string; status?: string }>(
    'store.readJson', { relPath: 'templates.json' },
  );
  const loadCustom = readCustom()
    .then((r) => {
      if (!r?.exists) return;
      customTemplates = sanitizeCustomTemplates(r.data);
      if (customTemplates.length && modal.box.isConnected) render(listEl.contains(document.activeElement));
    })
    .catch(() => {});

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
    await loadCustom;
    try {
      // Append to the latest store without rewriting unrelated or unrecognized entries.
      const current = await readCustom();
      const previous = current.exists ? current.data : [];
      if (!Array.isArray(previous) || current.status === 'parse_error' || current.status === 'io_error') {
        statusEl.textContent = t('templates.saveFailed');
        return;
      }
      const data = [...previous, tpl];
      const saved = await bridge.invoke<{ ok?: boolean }>('store.writeJson', {
        relPath: 'templates.json', data, expectedSha256: current.exists ? current.sha256 : '__ABSENT__',
      });
      if (saved?.ok === false) {
        statusEl.textContent = t('templates.saveFailed');
        return;
      }
      customTemplates = sanitizeCustomTemplates(data);
    } catch {
      statusEl.textContent = t('templates.saveFailed');
      return;
    }
    statusEl.textContent = '';
    selectedId = tpl.id;
    previewFileIdx = 0;
    render(true);
  });

  qs(modal.box, '#tpl-create').addEventListener('click', async () => {
    const cur = all().find((t) => t.id === selectedId);
    if (!cur || !cur.files.length) return;
    const folder = await bridge.invoke<{ path: string }>('file.pickFolder', {
      title: t('templates.selectNewProjectFolder'),
    }).catch(() => ({ path: '' }));
    if (!folder?.path) return;

    const targets = new Set<string>();
    for (const f of cur.files) {
      const key = normalizePathForCompare(joinPlatformPath(folder.path, f.relPath));
      if (!isSafeTemplateRelPath(f.relPath) || targets.has(key)) {
        statusEl.textContent = t('templates.invalidTemplateFilePath', { relPath: f.relPath });
        return;
      }
      targets.add(key);
    }
    if (!isSafeTemplateRelPath(cur.entryFile)) {
      statusEl.textContent = t('templates.invalidEntryFilePath', { entryFile: cur.entryFile });
      return;
    }

    try {
      const paths = cur.files.map(f => joinPlatformPath(folder.path, f.relPath));
      // Avoid creating a partial project when a later file (e.g. references.bib) exists.
      // Native file.create still enforces exclusive creation after this preflight.
      for (let i = 0; i < paths.length; i += 96) {
        const batch = paths.slice(i, i + 96);
        const stats = await bridge.invoke<{ exists: boolean }[]>('file.statMany', { paths: batch });
        if (!Array.isArray(stats) || stats.length !== batch.length) {
          statusEl.textContent = t('templates.failedToCreateProject');
          return;
        }
        const conflict = stats.findIndex(s => s.exists);
        if (conflict >= 0) {
          statusEl.textContent = t('templates.fileExists', { relPath: cur.files[i + conflict].relPath });
          return;
        }
      }
      for (const [i, f] of cur.files.entries()) {
        const dst = paths[i];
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

    const entry = joinPlatformPath(folder.path, cur.entryFile);
    statusEl.textContent = `${t('templates.createdProject')}${entry}`;
    modal.close();
    onOpenCreated(entry);
  });

  qs(modal.box, '#tpl-close').addEventListener('click', modal.close);
}
