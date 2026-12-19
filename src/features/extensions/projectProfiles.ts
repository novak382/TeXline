import { joinPlatformPath } from '../../bridge/platform';
import { bridge, AppSettings } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import { type Lang, tr } from '../../ui/i18n';

export interface ProjectBuildProfile {
  name: string;
  root: string;
  engine: AppSettings['preferredEngine'];
}

export interface ProjectProfileManifest {
  version: number;
  defaultProfile?: string;
  profiles: ProjectBuildProfile[];
}

const VALID_ENGINES = new Set(['auto', 'xelatex', 'pdflatex', 'lualatex', 'latexmk']);

export async function loadProjectProfiles(docDir: string): Promise<ProjectProfileManifest | null> {
  if (!bridge.isNative || !docDir) return null;
  const manifestPath = joinPlatformPath(docDir, '.texline.json');
  const st = await bridge.invoke<{ exists: boolean }>('file.stat', { path: manifestPath }).catch(() => ({ exists: false }));
  if (!st?.exists) return null;
  const rd = await bridge.invoke<{ content?: string }>('file.read', { path: manifestPath }).catch(() => null);
  if (!rd?.content) return null;
  try {
    const raw = JSON.parse(rd.content);
    const list = Array.isArray(raw?.profiles) ? raw.profiles : [];
    const profiles: ProjectBuildProfile[] = [];
    for (const p of list) {
      if (!p || typeof p.name !== 'string' || typeof p.root !== 'string') continue;
      const name = p.name.trim(), root = p.root.trim();
      if (!name || !root || root.includes('..') || root.includes(':')) continue;
      const engine = VALID_ENGINES.has(p.engine) ? p.engine : 'auto';
      profiles.push({ name, root, engine });
    }
    return { version: 1, defaultProfile: typeof raw?.defaultProfile === 'string' ? raw.defaultProfile : profiles[0]?.name, profiles };
  } catch {
    return null;
  }
}

export function resolveProfileRootPath(docDir: string, rootRel: string): string {
  return joinPlatformPath(docDir, rootRel);
}

export function openProjectProfilesModal(opts: {
  lang: Lang;
  docDir: string;
  activeRelFile: string;
  currentEngine: AppSettings['preferredEngine'];
  activeProfileName: string;
  onActivateProfile: (prof: ProjectBuildProfile) => void;
}): void {
  const en = opts.lang === 'en';
  let manifest: ProjectProfileManifest = { version: 1, profiles: [] };

  const { body, footer, close } = createModalShell({
    title: tr(en ? 'en' : 'zh', 'profile.projectProfilesTexlineJson'),
    width: 540,
    bodyHtml: `
      <div id="pp-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px"></div>
      <div style="display:grid;grid-template-columns:1fr 1.2fr 110px auto;gap:6px;align-items:center">
        <input id="pp-name" class="settings-num" style="width:100%;text-align:left" placeholder="${tr(en ? 'en' : 'zh', 'profile.profileName')}" />
        <input id="pp-root" class="settings-num" style="width:100%;text-align:left" placeholder="main.tex" value="${escHtml(opts.activeRelFile || 'main.tex')}" />
        <select id="pp-eng" class="settings-select" style="width:100%">
          <option value="auto">${tr(en ? 'en' : 'zh', 'engineAuto')}</option>
          <option value="xelatex">XeLaTeX</option>
          <option value="pdflatex">pdfLaTeX</option>
          <option value="lualatex">LuaLaTeX</option>
          <option value="latexmk">Latexmk</option>
        </select>
        <button type="button" class="btn-subtle" id="pp-add">${tr(en ? 'en' : 'zh', 'bib.add')}</button>
      </div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'setCancel')}</button>
      <button type="button" class="btn-save" id="pp-save">${tr(en ? 'en' : 'zh', 'profile.saveTexlineJson')}</button>
    `,
  });

  const listEl = body.querySelector<HTMLElement>('#pp-list')!;
  const nameInp = body.querySelector<HTMLInputElement>('#pp-name')!;
  const rootInp = body.querySelector<HTMLInputElement>('#pp-root')!;
  const engSel = body.querySelector<HTMLSelectElement>('#pp-eng')!;
  const addBtn = body.querySelector<HTMLButtonElement>('#pp-add')!;
  const saveBtn = footer.querySelector<HTMLButtonElement>('#pp-save')!;
  engSel.value = opts.currentEngine || 'auto';
  addBtn.disabled = true;
  saveBtn.disabled = true;
  let loadedSha = '__ABSENT__';
  let loaded = false;

  const render = () => {
    if (!loaded) {
      listEl.innerHTML = `<div style="color:var(--ink-muted);font-size:12.2px;padding:8px 2px">${tr(en ? 'en' : 'zh', 'profile.loadingTexlineJson')}</div>`;
      return;
    }
    if (!manifest.profiles.length) {
      listEl.innerHTML = `<div style="color:var(--ink-muted);font-size:12.2px;padding:8px 2px">${tr(en ? 'en' : 'zh', 'profile.noProfiles')}</div>`;
      return;
    }
    listEl.innerHTML = manifest.profiles.map((p, idx) => `
      <div class="ext-cmd-row">
        <div class="ext-row-meta">
          <span class="ext-row-title">${escHtml(p.name)}${p.name === opts.activeProfileName ? (tr(en ? 'en' : 'zh', 'profile.active')) : ''}</span>
          <span class="ext-row-sub">${escHtml(p.root)} · ${escHtml(p.engine)}</span>
        </div>
        <div class="ext-row-actions">
          <button type="button" class="btn-subtle" data-use="${idx}">${tr(en ? 'en' : 'zh', 'profile.use')}</button>
          <button type="button" class="btn-link-muted" data-del="${idx}">${tr(en ? 'en' : 'zh', 'profile.remove')}</button>
        </div>
      </div>
    `).join('');
    listEl.querySelectorAll<HTMLButtonElement>('[data-use]').forEach((b: HTMLButtonElement) => b.addEventListener('click', () => {
      const prof = manifest.profiles[parseInt(b.dataset.use || '-1', 10)];
      if (prof) { opts.onActivateProfile(prof); close(); }
    }));
    listEl.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b: HTMLButtonElement) => b.addEventListener('click', () => {
      const idx = parseInt(b.dataset.del || '-1', 10);
      if (idx >= 0) { manifest.profiles.splice(idx, 1); render(); }
    }));
  };

  addBtn.addEventListener('click', () => {
    if (!loaded) return;
    const name = nameInp.value.trim(), root = rootInp.value.trim();
    if (!name || !root || root.includes('..') || root.includes(':')) return;
    manifest.profiles = manifest.profiles.filter((p) => p.name !== name);
    manifest.profiles.push({ name, root, engine: engSel.value as AppSettings['preferredEngine'] });
    nameInp.value = '';
    render();
  });

  saveBtn.addEventListener('click', async () => {
    if (!loaded || !opts.docDir) return;
    saveBtn.disabled = true;
    const p = joinPlatformPath(opts.docDir, '.texline.json');
    manifest.defaultProfile = manifest.profiles[0]?.name || '';
    type WrRes = { ok?: boolean; conflict?: boolean; error?: string };
    const wr: WrRes = await bridge.invoke<WrRes>('file.write', {
      path: p,
      content: JSON.stringify(manifest, null, 2) + '\n',
      expectedSha256: loadedSha,
    }).catch((e): WrRes => ({ ok: false, error: String(e) }));
    if (!wr?.ok) {
      listEl.insertAdjacentHTML('afterbegin', `<div style="color:var(--accent-danger);font-size:12px;margin-bottom:6px">${escHtml(wr?.conflict ? (tr(en ? 'en' : 'zh', 'profile.texlineJsonChangedExternally')) : (wr?.error || (tr(en ? 'en' : 'zh', 'profile.failedToSaveTexline'))))}</div>`);
      saveBtn.disabled = false;
      return;
    }
    if (manifest.profiles.length) opts.onActivateProfile(manifest.profiles[0]);
    close();
  });

  render();
  void (async () => {
    if (bridge.isNative && opts.docDir) {
      const p = joinPlatformPath(opts.docDir, '.texline.json');
      const st = await bridge.invoke<{ exists: boolean }>('file.stat', { path: p }).catch(() => ({ exists: false }));
      if (st?.exists) {
        const rd = await bridge.invoke<{ content?: string; sha256?: string }>('file.read', { path: p }).catch(() => null);
        if (rd?.sha256) loadedSha = rd.sha256;
        if (rd?.content) {
          const parsed = await loadProjectProfiles(opts.docDir);
          if (parsed) manifest = parsed;
        }
      }
    }
    loaded = true;
    addBtn.disabled = false;
    saveBtn.disabled = false;
    render();
  })();
}
