import { bridge } from '../../bridge/nativeBridge';
import { IS_WINDOWS, joinPlatformPath } from '../../bridge/platform';
import { mountModal, qs, selectSegment } from '../../ui/dom';
import { t } from '../../ui/i18n';
import { computeLineDiffHunks, buildMergedFromHunks, HunkChoice } from './hunkDiff';
import { escHtml } from './reviewModel';
import { formatLikeDisk } from '../../editor/sourceBytes';
import { validSourceText } from '../../editor/sourceRanges';

interface GitFileStatus { xy: string; path: string; staged: boolean; unstaged: boolean; conflict: boolean; }
interface DiffHunk { header: string; lines: string[]; rawPatch: string; }

function parsePorcelainZ(raw: string): GitFileStatus[] {
  const out: GitFileStatus[] = [];
  const entries = raw.split('\0');
  for (let i = 0; i < entries.length; i++) {
    const rec = entries[i];
    if (rec.length < 4) continue;
    const xy = rec.slice(0, 2);
    const path = rec.slice(3);
    if (xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') i++;
    out.push({ xy, path, staged: xy[0] !== ' ' && xy[0] !== '?', unstaged: xy[1] !== ' ', conflict: xy === 'UU' || xy === 'AA' || xy === 'DD' || xy.includes('U') });
  }
  return out;
}

function parseDiffHunks(diffText: string): { fileHeader: string; hunks: DiffHunk[] } {
  const headerLines: string[] = [];
  const hunks: DiffHunk[] = [];
  let cur: { header: string; lines: string[] } | null = null;
  for (const l of diffText.split('\n')) {
    if (l.startsWith('@@ ')) { if (cur) hunks.push({ ...cur, rawPatch: '' }); cur = { header: l, lines: [] }; }
    else if (!cur) headerLines.push(l);
    else cur.lines.push(l);
  }
  if (cur) hunks.push({ ...cur, rawPatch: '' });
  const fileHeader = headerLines.join('\n') + '\n';
  for (const h of hunks) h.rawPatch = `${fileHeader}${h.header}\n${h.lines.join('\n')}\n`;
  return { fileHeader, hunks };
}

export function openGitCollaborationModal(opts: {
  workDir: string;
  hasUnsavedEdits: (repoRoot?: string) => boolean;
  onAfterCheckoutOrMerge: () => void;
}): void {
  let activeTab: 'changes' | 'history' | 'branches' | 'merge' = 'changes';
  let files: GitFileStatus[] = [];
  let selectedFile = '';
  let repoRoot = opts.workDir;
  let renderSeq = 0;

  const modal = mountModal({
    boxStyle: 'width:948px;height:648px',
    html: `
      <div class="wb-header">
        <div style="display:flex;align-items:center;gap:12px">
          <strong class="wb-header-title" id="gt-dlg-title">${t('git.sourceControlGit')}</strong>
          <div class="seg-control" role="tablist" aria-label="${t('git.gitViews')}">
            <button type="button" class="active" id="gt-changes">${t('git.changes')}</button>
            <button type="button" id="gt-history">${t('review.history')}</button>
            <button type="button" id="gt-branches">${t('git.branches')}</button>
            <button type="button" id="gt-merge">${t('git.mergeConflicts')}</button>
          </div>
        </div>
        <div class="wb-toolbar">
          <button class="btn-subtle" id="gt-fetch">${t('git.fetch')}</button>
          <button class="btn-subtle" id="gt-pull">${t('review.pull')}</button>
          <button class="btn-subtle" id="gt-push">${t('review.push')}</button>
          <button class="btn-subtle" id="gt-stash">${t('git.stash')}</button>
        </div>
      </div>
      <div class="workbench-body" id="gt-body"></div>
      <div class="workbench-foot">
        <span id="gt-status" style="font-size:12px;color:var(--ink-secondary)"></span>
        <div style="display:flex;gap:8px">
          <button class="btn-subtle" id="gt-refresh">${t('agent.refresh')}</button>
          <button class="btn-subtle" id="gt-close">${t('diagClose')}</button>
        </div>
      </div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'gt-dlg-title');
  const bodyEl = qs(modal.box, '#gt-body');
  const statusEl = qs(modal.box, '#gt-status');

  const git = (args: string[], stdin = '', cwd = repoRoot) =>
    bridge.invoke<{ ok: boolean; exitCode: number; stdout: string; stdoutUtf8Valid?: boolean; stderr: string }>('git.run', { workDir: cwd, args, stdin });

  const loadStatus = async (seq: number): Promise<boolean> => {
    const topR = await git(['rev-parse', '--show-toplevel'], '', opts.workDir);
    if (seq !== renderSeq || !modal.isOpen()) return false;
    const rawRoot = topR.ok && topR.stdout.trim() ? topR.stdout.trim() : '';
    repoRoot = rawRoot ? (IS_WINDOWS ? rawRoot.replace(/\//g, '\\') : rawRoot) : opts.workDir;
    const r = await git(['status', '--porcelain=v1', '-z', '-uall']);
    if (seq !== renderSeq || !modal.isOpen()) return false;
    if (!r.ok) {
      bodyEl.innerHTML = `<div style="padding:28px;display:flex;flex-direction:column;gap:12px">
        <div style="font-size:13.5px;font-weight:600">${t('git.notAGitRepository')}</div>
        <div style="font-size:12.5px;color:var(--ink-secondary)">${escHtml(r.stderr || '')}</div>
        <div><button class="btn-save" id="gt-init-repo">${t('git.initializeRepository')}</button></div></div>`;
      bodyEl.querySelector('#gt-init-repo')?.addEventListener('click', async () => {
        const ir = await git(['init'], '', opts.workDir);
        statusEl.textContent = ir.ok ? t('git.initializedGitRepository') : ir.stderr;
        if (ir.ok) renderActiveTab();
      });
      return false;
    }
    files = parsePorcelainZ(r.stdout);
    if (!selectedFile || !files.some((f) => f.path === selectedFile)) selectedFile = files[0]?.path || '';
    return true;
  };

  const renderChanges = async (seq: number) => {
    if (!(await loadStatus(seq))) return;
    bodyEl.innerHTML = `
      <div style="width:276px;border-right:1px solid var(--border);display:flex;flex-direction:column;background:var(--bg-sidebar)">
        <div style="padding:8px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:6px">
          <textarea id="gt-msg" placeholder="${t('git.message')}" style="width:100%;height:58px;border:1px solid var(--border-strong);border-radius:6px;padding:6px;font-size:12.5px;background:var(--bg-canvas);color:var(--ink-primary);resize:none;outline:none"></textarea>
          <button class="btn-save" id="gt-commit">${t('git.commit')}</button>
        </div>
        <div id="gt-file-list" style="flex:1;overflow-y:auto;padding:6px"></div>
      </div>
      <div style="flex:1;overflow:auto;padding:12px;background:var(--bg-canvas);color:var(--ink-primary)" id="gt-diff-pane"></div>`;
    const listEl = qs(bodyEl, '#gt-file-list');
    const diffPane = qs(bodyEl, '#gt-diff-pane');

    if (!files.length) {
      listEl.innerHTML = `<div style="padding:12px;font-size:12px;color:var(--ink-muted)">${t('git.noChanges')}</div>`;
      diffPane.innerHTML = `<div style="padding:20px;font-size:12.5px;color:var(--ink-muted)">${t('git.noDiff')}</div>`;
    } else {
      for (const f of files) {
        const row = document.createElement('div');
        row.className = `sidebar-item${f.path === selectedFile ? ' active' : ''}`;
        row.style.cssText = 'display:flex;align-items:center;gap:8px;padding:5px 8px';
        row.innerHTML = `
          <input type="checkbox" ${f.staged ? 'checked' : ''} style="flex-shrink:0" />
          <div style="flex:1;min-width:0" title="${escHtml(f.path)}">
            <div style="font-size:12.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(f.path.split('/').pop() || f.path)}</div>
            <div style="font-size:11px;color:var(--ink-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(f.path)}</div>
          </div>
          <span style="font-family:var(--editor-font);font-size:11px;color:${f.conflict ? 'var(--accent-danger)' : 'var(--ink-muted)'}">${escHtml(f.xy.trim())}</span>`;
        row.querySelector('input')!.addEventListener('change', async (ev) => {
          ev.stopPropagation();
          const ar = await git((ev.target as HTMLInputElement).checked ? ['add', '--', f.path] : ['reset', 'HEAD', '--', f.path]);
          if (!ar.ok) statusEl.textContent = ar.stderr || t('git.operationFailed');
          renderActiveTab();
        });
        row.addEventListener('click', () => { selectedFile = f.path; renderActiveTab(); });
        listEl.appendChild(row);
      }
      if (selectedFile) {
        const dr = await git(['diff', '--', selectedFile]);
        const rawDiff = dr.stdout.trim() ? dr.stdout : (await git(['diff', '--cached', '--', selectedFile])).stdout;
        if (seq !== renderSeq || activeTab !== 'changes' || !bodyEl.contains(diffPane)) return;
        if (!rawDiff.trim()) {
          diffPane.innerHTML = `<div style="font-size:12.5px;color:var(--ink-muted)">${t('git.newFileOrNo', { v0: escHtml(selectedFile) })}</div>`;
        } else {
          diffPane.innerHTML = '';
          parseDiffHunks(rawDiff).hunks.forEach((h, idx) => {
            const card = document.createElement('div');
            card.className = 'git-hunk-card';
            card.innerHTML = `
              <div class="git-hunk-head">
                <span style="font-family:var(--editor-font);font-size:11.5px;color:var(--ink-muted)">${escHtml(h.header)}</span>
                <button class="btn-subtle" style="height:22px;font-size:11.5px">${t('git.stageHunk', { v0: idx + 1 })}</button>
              </div>
              <pre class="git-hunk-pre">${h.lines.map((ln) => `<span class="${ln.startsWith('+') ? 'diff-add' : ln.startsWith('-') ? 'diff-del' : ''}">${escHtml(ln)}</span>`).join('\n')}</pre>`;
            card.querySelector('button')!.addEventListener('click', async () => {
              const ap = await git(['apply', '--cached', '--unidiff-zero', '-'], h.rawPatch);
              statusEl.textContent = ap.ok ? t('git.stagedHunk', { v0: idx + 1 }) : t('git.failedToStageHunk', { stderr: ap.stderr });
              if (ap.ok) renderActiveTab();
            });
            diffPane.appendChild(card);
          });
        }
      }
    }
    bodyEl.querySelector('#gt-commit')?.addEventListener('click', async () => {
      if (opts.hasUnsavedEdits()) { statusEl.textContent = t('git.savePendingEditsBefore'); return; }
      const msg = (bodyEl.querySelector('#gt-msg') as HTMLTextAreaElement | null)?.value.trim() || '';
      if (!msg) { statusEl.textContent = t('git.enterACommitMessage'); return; }
      const cr = await git(['commit', '-m', msg]);
      statusEl.textContent = cr.ok ? t('git.committed') : t('git.commitFailed', { stdout: cr.stderr || cr.stdout });
      if (cr.ok) renderActiveTab();
    });
  };

  const renderHistory = async (seq: number) => {
    const r = await git(['log', '-n', '40', '--pretty=format:%h\t%ad\t%an\t%s', '--date=short']);
    if (seq !== renderSeq || !modal.isOpen()) return;
    bodyEl.innerHTML = `<div style="flex:1;overflow:auto;padding:12px" id="gt-hist-list"></div>`;
    const list = qs(bodyEl, '#gt-hist-list');
    if (!r.ok || !r.stdout.trim()) { list.textContent = t('git.noCommitHistory'); return; }
    list.innerHTML = r.stdout.trim().split('\n').map((line) => {
      const [hash, date, author, subj] = line.split('\t');
      return `<div style="display:flex;gap:12px;padding:7px 8px;border-bottom:1px solid var(--border);font-size:12.5px">
        <span style="font-family:var(--editor-font);color:var(--ink-muted)">${escHtml(hash || '')}</span>
        <span style="flex:1">${escHtml(subj || '')}</span>
        <span style="color:var(--ink-muted)">${escHtml(author || '')} · ${escHtml(date || '')}</span></div>`;
    }).join('');
  };

  const renderBranches = async (seq: number) => {
    const r = await git(['branch', '--format=%(HEAD)\t%(refname:short)']);
    if (seq !== renderSeq || !modal.isOpen()) return;
    bodyEl.innerHTML = `<div style="flex:1;padding:16px;display:flex;flex-direction:column;gap:10px;overflow:auto">
      <div style="display:flex;gap:8px"><input class="settings-search" id="gb-new" placeholder="${t('git.newBranchName')}" /><button class="btn-save" id="gb-create">${t('git.createSwitch')}</button></div>
      <div id="gb-list"></div></div>`;
    const list = qs(bodyEl, '#gb-list');
    for (const line of r.stdout.replace(/\r/g, '').split('\n').filter((l) => l.includes('\t'))) {
      const tab = line.indexOf('\t');
      const name = line.slice(tab + 1).trim();
      if (!name) continue;
      const isCur = line.slice(0, tab).trim() === '*';
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;align-items:center;justify-content:space-between;padding:7px 10px;border-bottom:1px solid var(--border)';
      row.innerHTML = `<span style="font-weight:${isCur ? '600' : '400'}">${isCur ? '✓ ' : ''}${escHtml(name)}</span>${isCur ? `<span style="font-size:12px;color:var(--ink-muted)">${t('git.current')}</span>` : `<button class="btn-subtle" style="height:24px;font-size:12px">${t('git.switch')}</button>`}`;
      row.querySelector('button')?.addEventListener('click', async () => {
        if (opts.hasUnsavedEdits(repoRoot)) { statusEl.textContent = t('git.savePendingEditsBefore2'); return; }
        if (name.startsWith('-')) { statusEl.textContent = t('git.invalidBranchName'); return; }
        const sw = await git(['switch', name]);
        statusEl.textContent = sw.ok ? t('git.switchedTo', { name }) : sw.stderr;
        if (sw.ok) { opts.onAfterCheckoutOrMerge(); renderActiveTab(); }
      });
      list.appendChild(row);
    }
    qs(bodyEl, '#gb-create').addEventListener('click', async () => {
      const name = qs<HTMLInputElement>(bodyEl, '#gb-new').value.trim();
      if (!name || name.startsWith('-')) return;
      if (opts.hasUnsavedEdits(repoRoot)) { statusEl.textContent = t('git.savePendingEditsBefore3'); return; }
      const sw = await git(['checkout', '-b', name]);
      statusEl.textContent = sw.ok ? t('git.createdAndSwitchedTo', { name }) : sw.stderr;
      if (sw.ok) renderActiveTab();
    });
  };

  const renderMerge = async (seq: number) => {
    if (!(await loadStatus(seq))) return;
    const conflicts = files.filter((f) => f.conflict);
    if (!conflicts.length) { bodyEl.innerHTML = `<div style="padding:24px;font-size:13px;color:var(--ink-muted)">${t('git.noMergeConflicts')}</div>`; return; }
    const target = conflicts[0].path;
    const isBinaryExt = /\.(png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|tar|exe|dll|woff2?|ttf|otf|eps)$/i.test(target);
    if (isBinaryExt) {
      bodyEl.innerHTML = `<div style="padding:24px;font-size:13px;color:var(--ink-secondary)">${t('git.binaryConflictCodeCode', { v0: escHtml(target) })}</div>`;
      return;
    }
    const fullPath = joinPlatformPath(repoRoot, target);
    const [baseR, oursR, theirsR, workFileR] = await Promise.all([
      git(['show', `:1:${target}`]), git(['show', `:2:${target}`]), git(['show', `:3:${target}`]),
      bridge.invoke<{ content: string; sha256?: string; hasBom?: boolean }>('file.read', { path: fullPath }).catch(() => null),
    ]);
    if (seq !== renderSeq || !modal.isOpen()) return;
    if (!workFileR?.sha256 || !/^[a-f0-9]{64}$/i.test(workFileR.sha256)) {
      bodyEl.textContent = t('git.fileChangedOnDisk');
      return;
    }
    if ([baseR, oursR, theirsR].some(r => r.stdoutUtf8Valid === false || !validSourceText(r.stdout)) ||
        !validSourceText(workFileR.content)) {
      bodyEl.innerHTML = `<div style="padding:24px;font-size:13px;color:var(--ink-secondary)">${t('git.nonTextFileCode', { v0: escHtml(target) })}</div>`;
      return;
    }
    // Git returns the blob with its leading signature, file.read separates it.
    // Only the working tree decides whether the resolved file carries a BOM.
    for (const result of [baseR, oursR, theirsR]) result.stdout = result.stdout.replace(/^\uFEFF/, '');
    const workingSha = workFileR.sha256;
    const isDeleteModify = !oursR.ok || !theirsR.ok;
    const taStyle = 'border:1px solid var(--border);border-radius:6px;padding:6px;font-family:var(--editor-font);font-size:11.5px;background:var(--bg-sidebar);color:var(--ink-primary)';
    bodyEl.innerHTML = `<div style="flex:1;padding:12px;display:flex;flex-direction:column;gap:8px;min-height:0">
      <div style="display:flex;align-items:center;justify-content:space-between">
        <strong>${t('git.mergeConflict')}${escHtml(target)}</strong>
        <div style="display:flex;gap:6px">
          <button class="btn-subtle" id="gm-ours" ${!oursR.ok ? 'disabled' : ''}>${t('git.acceptCurrent')}</button>
          <button class="btn-subtle" id="gm-theirs" ${!theirsR.ok ? 'disabled' : ''}>${t('git.acceptIncoming')}</button>
          <button class="btn-subtle" id="gm-both" ${isDeleteModify ? 'disabled' : ''}>${t('git.acceptBoth')}</button>
          <button class="btn-save" id="gm-save">${t('git.completeMerge')}</button>
        </div>
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;height:190px">
        <textarea id="gm-base-ta" readonly style="${taStyle}"></textarea>
        <textarea id="gm-ours-ta" readonly style="${taStyle}"></textarea>
        <textarea id="gm-theirs-ta" readonly style="${taStyle}"></textarea>
      </div>
      <div style="font-size:12px;color:var(--ink-muted)">${t('git.mergedResult')}</div>
      <textarea id="gm-result" style="flex:1;border:1px solid var(--border-strong);border-radius:6px;padding:8px;font-family:var(--editor-font);font-size:12.5px;background:var(--bg-canvas);color:var(--ink-primary)"></textarea>
    </div>`;
    qs<HTMLTextAreaElement>(bodyEl, '#gm-base-ta').value = baseR.ok ? baseR.stdout : t('git.noCommonBase');
    qs<HTMLTextAreaElement>(bodyEl, '#gm-ours-ta').value = oursR.ok ? oursR.stdout : t('git.deletedOrUnreadableIn');
    qs<HTMLTextAreaElement>(bodyEl, '#gm-theirs-ta').value = theirsR.ok ? theirsR.stdout : t('git.deletedOrUnreadableIn2');
    const resTa = qs<HTMLTextAreaElement>(bodyEl, '#gm-result');
    resTa.value = workFileR.content;
    const save = qs(bodyEl, '#gm-save') as HTMLButtonElement;
    let saving = false;
    save.disabled = true;
    const choose = (content: string) => {
      if (saving) return;
      resTa.value = content;
      save.disabled = !validSourceText(content);
    };
    resTa.addEventListener('input', () => { save.disabled = saving || !validSourceText(resTa.value); });

    qs(bodyEl, '#gm-ours').addEventListener('click', () => { if (oursR.ok) choose(oursR.stdout); });
    qs(bodyEl, '#gm-theirs').addEventListener('click', () => { if (theirsR.ok) choose(theirsR.stdout); });
    qs(bodyEl, '#gm-both').addEventListener('click', () => {
      if (isDeleteModify) return;
      const sum = computeLineDiffHunks(oursR.stdout, theirsR.stdout, 0);
      choose(buildMergedFromHunks(sum, new Map(sum.hunks.map((h) => [h.id, 'both' as HunkChoice]))));
    });
    save.addEventListener('click', async () => {
      const current = () => seq === renderSeq && modal.isOpen();
      if (save.disabled || saving || !current() || !validSourceText(resTa.value)) return;
      if (opts.hasUnsavedEdits(repoRoot)) { statusEl.textContent = t('git.saveOrDiscardPending'); return; }
      saving = save.disabled = true;
      resTa.readOnly = true;
      const content = formatLikeDisk(workFileR.content, resTa.value);
      const wr: { ok?: boolean; conflict?: boolean; sha256?: string } | null = content === workFileR.content
        ? { ok: true, sha256: workingSha }
        : await bridge.invoke<{ ok?: boolean; conflict?: boolean; sha256?: string }>('file.write', {
        path: fullPath, content, expectedSha256: workingSha, preserveBom: Boolean(workFileR.hasBom),
      }).catch(() => null);
      if (wr?.conflict) { statusEl.textContent = t('git.fileChangedOnDisk'); return; }
      if (!wr?.ok || !wr.sha256) {
        statusEl.textContent = t('git.failedWritingMergedFile', { target });
        saving = save.disabled = false;
        resTa.readOnly = false;
        return;
      }
      if (!current()) return;
      const latest = await bridge.invoke<{ sha256?: string }>('file.read', { path: fullPath }).catch(() => null);
      if (!current()) return;
      if (opts.hasUnsavedEdits(repoRoot) || latest?.sha256 !== wr.sha256) {
        statusEl.textContent = t('git.fileChangedOnDisk');
        return;
      }
      const addR = await git(['add', '--', target]);
      if (!addR.ok) { statusEl.textContent = t('git.stageFailed', { stdout: addR.stderr || addR.stdout }); return; }
      statusEl.textContent = t('git.resolvedAndStaged', { target });
      opts.onAfterCheckoutOrMerge();
      renderActiveTab();
    });
  };

  const renderActiveTab = () => {
    const seq = ++renderSeq;
    selectSegment(qs(modal.box, `#gt-${activeTab}`));
    if (activeTab === 'changes') void renderChanges(seq);
    else if (activeTab === 'history') void renderHistory(seq);
    else if (activeTab === 'branches') void renderBranches(seq);
    else void renderMerge(seq);
  };

  (['changes', 'history', 'branches', 'merge'] as const).forEach((t) =>
    qs(modal.box, `#gt-${t}`).addEventListener('click', () => { activeTab = t; renderActiveTab(); })
  );
  qs(modal.box, '#gt-refresh').addEventListener('click', renderActiveTab);
  qs(modal.box, '#gt-fetch').addEventListener('click', async () => { const r = await git(['fetch']); statusEl.textContent = r.ok ? t('git.fetchedRemoteUpdates') : r.stderr; });
  qs(modal.box, '#gt-push').addEventListener('click', async () => { const r = await git(['push']); statusEl.textContent = r.ok ? t('git.pushed') : r.stderr; });
  for (const [id, args, okMsg, dirtyMsg] of [
    ['#gt-pull', ['pull', '--no-rebase'], t('git.pulled'), t('git.savePendingEditsBefore4')],
    ['#gt-stash', ['stash', 'push'], t('git.stashedChanges'), t('git.savePendingEditsBefore5')],
  ] as const) {
    qs(modal.box, id).addEventListener('click', async () => {
      if (opts.hasUnsavedEdits(repoRoot)) { statusEl.textContent = dirtyMsg; return; }
      const r = await git([...args]);
      statusEl.textContent = r.ok ? okMsg : r.stderr;
      if (r.ok) opts.onAfterCheckoutOrMerge();
      renderActiveTab();
    });
  }
  qs(modal.box, '#gt-close').addEventListener('click', modal.close);
  renderActiveTab();
}

export function openExternalMergeModal(opts: {
  fileName: string;
  currentText: string;
  diskText: string;
  mode?: 'conflict' | 'review-synced';
  onJumpToLine?: (line: number) => void;
  onApplyMerged: (text: string) => void;
}): void {
  const isReview = opts.mode === 'review-synced';
  const summary = computeLineDiffHunks(opts.currentText, opts.diskText, 2);
  // A conflict has two independently modified inputs. Require an explicit
  // choice for every hunk, including hunks left off screen in a long paper.
  const choices = new Map<number, HunkChoice>();
  if (isReview) for (const h of summary.hunks) choices.set(h.id, 'next');

  const modal = mountModal({
    boxStyle: 'width:920px;height:620px',
    html: `
      <div class="wb-header">
        <div style="display:flex;align-items:center;gap:10px;min-width:0">
          <strong class="wb-header-title" id="em-dlg-title">${isReview ? t('git.externalChanges') : t('git.mergeChanges')} · ${escHtml(opts.fileName)}</strong>
          <span class="diff-stat-tag" id="em-stat-tag">+${summary.addedLines} / −${summary.removedLines}</span>
        </div>
        <div class="wb-toolbar">
          <button class="btn-subtle" id="em-use-disk">${isReview ? t('git.keepAll') : t('git.acceptAllExternal')}</button>
          <button class="btn-subtle" id="em-use-cur">${isReview ? t('git.revertAll') : t('git.keepAllLocal')}</button>
        </div>
      </div>
      <div class="workbench-body em-hunk-scroll" id="em-hunk-list"></div>
      <div class="workbench-foot" style="justify-content:flex-end">
        <div style="display:flex;gap:8px">
          <button class="btn-subtle" id="em-cancel">${t('diagClose')}</button>
          <button class="btn-save" id="em-apply">${isReview ? t('beamer.apply') : t('git.applyMerge')}</button>
        </div>
      </div>`,
  });
  modal.box.setAttribute('aria-labelledby', 'em-dlg-title');
  const listEl = qs(modal.box, '#em-hunk-list');
  const lineHtml = (lines: string[], cls: string, sig: string) =>
    lines.map((l) => `<div class="hunk-line ${cls}"><span class="hunk-sig">${sig}</span><span>${escHtml(l) || ' '}</span></div>`).join('');

  const apply = qs(modal.box, '#em-apply') as HTMLButtonElement;
  const renderHunks = () => {
    apply.disabled = choices.size !== summary.hunks.length;
    if (!summary.hunks.length) { listEl.innerHTML = `<div style="padding:36px;text-align:center;color:var(--ink-muted);font-size:13px">${t('git.noDifferences')}</div>`; return; }
    listEl.innerHTML = summary.hunks.map((h) => {
      const ch = choices.get(h.id);
      return `<div class="hunk-card" data-hid="${h.id}">
        <div class="hunk-card-head">
          <button type="button" class="hunk-loc-btn" data-jump="${h.nextStart}">${t('git.changeLine', { id: h.id, nextStart: h.nextStart, count: h.removed.length, count2: h.added.length })}</button>
          <div class="hunk-choice-seg" role="group">
            <button type="button" class="hunk-seg-btn${ch === 'next' ? ' active' : ''}" data-hid="${h.id}" data-ch="next">${isReview ? t('git.keep') : t('git.external')}</button>
            <button type="button" class="hunk-seg-btn${ch === 'base' ? ' active' : ''}" data-hid="${h.id}" data-ch="base">${isReview ? t('git.revert') : t('git.local')}</button>
            ${isReview ? '' : `<button type="button" class="hunk-seg-btn${ch === 'both' ? ' active' : ''}" data-hid="${h.id}" data-ch="both">${t('git.both')}</button>`}
          </div>
        </div>
        <div class="hunk-code">${lineHtml(h.beforeContext, 'is-ctx', ' ')}${lineHtml(h.removed, `is-del${ch === 'next' ? ' is-dim' : ''}`, '−')}${lineHtml(h.added, `is-add${ch === 'base' ? ' is-dim' : ''}`, '+')}${lineHtml(h.afterContext, 'is-ctx', ' ')}</div>
      </div>`;
    }).join('');
    listEl.querySelectorAll<HTMLButtonElement>('.hunk-seg-btn').forEach((b) => b.addEventListener('click', () => { choices.set(Number(b.dataset.hid), b.dataset.ch as HunkChoice); renderHunks(); }));
    listEl.querySelectorAll<HTMLButtonElement>('.hunk-loc-btn').forEach((b) => b.addEventListener('click', () => opts.onJumpToLine?.(Number(b.dataset.jump || '1'))));
  };

  qs(modal.box, '#em-use-disk').addEventListener('click', () => { summary.hunks.forEach((h) => choices.set(h.id, 'next')); renderHunks(); });
  qs(modal.box, '#em-use-cur').addEventListener('click', () => { summary.hunks.forEach((h) => choices.set(h.id, 'base')); renderHunks(); });
  qs(modal.box, '#em-cancel').addEventListener('click', modal.close);
  apply.addEventListener('click', () => {
    if (apply.disabled || choices.size !== summary.hunks.length) return;
    apply.disabled = true;
    opts.onApplyMerged(buildMergedFromHunks(summary, choices));
    modal.close();
  });
  renderHunks();
}
