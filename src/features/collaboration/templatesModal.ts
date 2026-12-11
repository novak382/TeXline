import { bridge } from '../../bridge/nativeBridge';
import { escHtml, mountModal, qs } from '../../ui/dom';
import { L, isEnUi } from '../../ui/i18n';

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  files: { relPath: string; content: string }[];
  entryFile: string;
  isCustom?: boolean;
}

function getBuiltinTemplates(): ProjectTemplate[] {
  const en = isEnUi();
  return [
    {
      id: 'en-article', name: en ? 'Research Paper (article)' : '英文学术论文 (article)', description: 'amsmath / amsthm / natbib', entryFile: 'main.tex',
      files: [
        { relPath: 'main.tex', content: `% !TEX program = pdflatex\n\\documentclass[11pt]{article}\n\\usepackage[margin=1in]{geometry}\n\\usepackage{amsmath,amssymb,amsthm,booktabs,hyperref}\n\n\\newtheorem{theorem}{Theorem}[section]\n\\newtheorem{lemma}[theorem]{Lemma}\n\n\\title{Paper Title}\n\\author{Author Name}\n\\date{}\n\n\\begin{document}\n\\maketitle\n\n\\input{sections/intro}\n\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}\n` },
        { relPath: 'sections/intro.tex', content: `\\section{Introduction}\nWrite introduction here.\n` },
        { relPath: 'references.bib', content: `% Bibliography\n` },
      ],
    },
    {
      id: 'zh-article', name: en ? 'Chinese Paper (ctexart)' : '中文学术论文 (ctexart)', description: 'ctexart + amsmath / amsthm', entryFile: 'main.tex',
      files: [
        { relPath: 'main.tex', content: `% !TEX program = xelatex\n\\documentclass[11pt]{ctexart}\n\\usepackage[margin=1in]{geometry}\n\\usepackage{amsmath,amssymb,amsthm,booktabs}\n\n\\newtheorem{theorem}{定理}\n\\newtheorem{lemma}[theorem]{引理}\n\\newtheorem{definition}{定义}\n\n\\title{论文标题}\n\\author{作者姓名}\n\\date{\\today}\n\n\\begin{document}\n\\maketitle\n\n\\begin{abstract}\n在此撰写摘要。\n\\end{abstract}\n\n\\section{引言}\n正文内容。\n\n\\section{主要结果}\n\\begin{theorem}\\label{thm:main}\n核心定理陈述。\n\\end{theorem}\n\\begin{proof}\n证明思路。\n\\end{proof}\n\n\\end{document}\n` },
        { relPath: 'references.bib', content: `% BibTeX 文献库\n` },
      ],
    },
    {
      id: 'beamer-deck', name: en ? 'Beamer Slides (16:9)' : 'Beamer 幻灯片 (16:9)', description: en ? 'beamer 16:9' : 'ctexbeamer 16:9', entryFile: 'slides.tex',
      files: [
        { relPath: 'slides.tex', content: en
          ? `% !TEX program = pdflatex\n\\documentclass[aspectratio=169]{beamer}\n\\usetheme{default}\n\\usepackage{amsmath,amssymb}\n\n\\title{Presentation Title}\n\\subtitle{Subtitle}\n\\author{Speaker}\n\\institute{Institution}\n\\date{\\today}\n\n\\begin{document}\n\n\\begin{frame}\n  \\titlepage\n\\end{frame}\n\n\\section{Motivation}\n\\begin{frame}{Problem Setup}\n  \\begin{itemize}\n    \\item<1-> Background\n    \\item<2-> Core challenge\n    \\item<3-> Main contribution\n  \\end{itemize}\n  \\note{Add speaker notes here.}\n\\end{frame}\n\n\\section{Main Theorem}\n\\begin{frame}{Key Result}\n  \\begin{theorem}\n    Under regularity conditions, the error decays at rate $O(n^{-1/2})$.\n  \\end{theorem}\n\\end{frame}\n\n\\end{document}\n`
          : `% !TEX program = xelatex\n\\documentclass[aspectratio=169]{ctexbeamer}\n\\usetheme{default}\n\\usepackage{amsmath,amssymb}\n\n\\title{学术报告标题}\n\\subtitle{副标题}\n\\author{报告人}\n\\institute{研究机构}\n\\date{\\today}\n\n\\begin{document}\n\n\\begin{frame}\n  \\titlepage\n\\end{frame}\n\n\\section{研究背景}\n\\begin{frame}{问题动机}\n  \\begin{itemize}\n    \\item<1-> 核心背景一\n    \\item<2-> 核心背景二\n    \\item<3-> 主要贡献\n  \\end{itemize}\n  \\note{在这里写讲者备注。}\n\\end{frame}\n\n\\section{主要定理}\n\\begin{frame}{核心结果}\n  \\begin{theorem}\n    满足正则条件时，误差以 $O(n^{-1/2})$ 速率收敛。\n  \\end{theorem}\n\\end{frame}\n\n\\end{document}\n` },
      ],
    },
  ];
}

export function openTemplatesModal(onOpenCreated: (entryPath: string) => void): void {
  const builtins = getBuiltinTemplates();
  let customTemplates: ProjectTemplate[] = [];
  let selectedId = (isEnUi() ? builtins[0] : builtins[1]).id;

  const modal = mountModal({
    boxStyle: 'width:720px;height:520px',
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
  const listEl = qs(modal.box, '#tpl-list'), detailEl = qs(modal.box, '#tpl-detail'), statusEl = qs(modal.box, '#tpl-status');
  const all = () => [...builtins, ...customTemplates];

  const render = () => {
    listEl.innerHTML = '';
    for (const t of all()) {
      const b = document.createElement('button');
      b.className = `settings-rail-btn${t.id === selectedId ? ' active' : ''}`;
      b.textContent = t.name;
      b.addEventListener('click', () => { selectedId = t.id; render(); });
      listEl.appendChild(b);
    }
    const cur = all().find((t) => t.id === selectedId) || builtins[0];
    detailEl.innerHTML = `
      <div style="font-size:14px;font-weight:600">${escHtml(cur.name)}</div>
      <div style="font-size:12.5px;color:var(--ink-secondary)">${escHtml(cur.description)}</div>
      <div class="settings-group-title">${L(`包含文件（${cur.files.length} 个）`, `Files (${cur.files.length})`)}</div>
      <div style="font-family:var(--editor-font);font-size:12px;color:var(--ink-secondary)">${cur.files.map((f) => `• ${escHtml(f.relPath)}`).join('<br/>')}</div>
      <pre class="wb-code-preview" style="margin-top:8px;max-height:220px;overflow:auto">${escHtml(cur.files[0].content)}</pre>`;
  };

  bridge.invoke<{ exists: boolean; data: ProjectTemplate[] }>('store.readJson', { relPath: 'templates.json' })
    .then((r) => { if (r?.exists && Array.isArray(r.data)) customTemplates = r.data; render(); })
    .catch(render);

  qs(modal.box, '#tpl-import').addEventListener('click', async () => {
    const picked = await bridge.invoke<{ path: string }>('file.openDialog').catch(() => ({ path: '' }));
    if (!picked?.path) return;
    const rd = await bridge.invoke<{ content: string }>('file.read', { path: picked.path }).catch(() => null);
    if (!rd?.content) return;
    const base = picked.path.split(/[\\/]/).pop() || 'template.tex';
    const tpl: ProjectTemplate = { id: `custom_${Date.now()}`, name: `${L('自定义：', 'Custom: ')}${base}`, description: `${L('导入自 ', 'Imported from ')}${picked.path}`, entryFile: base, files: [{ relPath: base, content: rd.content }], isCustom: true };
    customTemplates.push(tpl); selectedId = tpl.id;
    await bridge.invoke('store.writeJson', { relPath: 'templates.json', data: customTemplates }).catch(() => {});
    render();
  });

  qs(modal.box, '#tpl-create').addEventListener('click', async () => {
    const cur = all().find((t) => t.id === selectedId);
    if (!cur) return;
    const folder = await bridge.invoke<{ path: string }>('file.pickFolder', { title: L('选择新项目保存文件夹', 'Select New Project Folder') }).catch(() => ({ path: '' }));
    if (!folder?.path) return;
    for (const f of cur.files) await bridge.invoke('file.create', { path: `${folder.path}\\${f.relPath.replace(/\//g, '\\')}`, content: f.content });
    const entry = `${folder.path}\\${cur.entryFile.replace(/\//g, '\\')}`;
    statusEl.textContent = `${L('已创建项目：', 'Created project: ')}${entry}`;
    modal.close();
    onOpenCreated(entry);
  });
  qs(modal.box, '#tpl-close').addEventListener('click', modal.close);
}
