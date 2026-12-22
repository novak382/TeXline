import type { NativeBridge, ProjectEntry } from './nativeBridge';
import { joinPlatformPath } from './platform';
import { createModalShell } from '../ui/dom';
import { t } from '../ui/i18n';

// The selected path belongs to the desktop, even when the UI runs in Safari.
export async function pickRemoteFile(bridge: NativeBridge, root: string, save: boolean, name: string) {
  const files = await bridge.invoke<ProjectEntry[]>('project.listFiles', { dir: root });
  return new Promise<{ path: string; exclusive?: boolean }>(resolve => {
    const modal = createModalShell({
      title: save ? t('remote.saveAs') : t('welcomeOpenFile'),
      bodyHtml: '<input class="settings-search" style="width:100%"><div role="status"></div><div class="remote-files"></div>',
      footerHtml: '<button class="btn-subtle" data-close></button>' + (save ? '<button class="btn-save"></button>' : ''),
      onClose: () => resolve({ path: '' }),
    });
    const input = modal.body.querySelector('input')!;
    const status = modal.body.querySelector<HTMLElement>('[role=status]')!;
    const list = modal.body.querySelector<HTMLElement>('.remote-files')!;
    const finish = (path: string) => { resolve({ path, exclusive: save }); modal.close(); };
    modal.footer.querySelector('button')!.textContent = t('setCancel');
    input.placeholder = save ? t('remote.fileNameInProject') : t('remote.searchFiles');
    input.value = save ? name : '';
    const render = () => {
      status.textContent = '';
      list.replaceChildren();
      for (const file of files) {
        if (file.isDir || !/\.(tex|bib|sty|cls|ltx|txt|md|json|bst|def|cfg)$/i.test(file.name)) continue;
        if (!save && !file.relPath.toLowerCase().includes(input.value.trim().toLowerCase())) continue;
        const button = document.createElement('button');
        button.className = 'sidebar-item';
        button.textContent = file.relPath;
        button.onclick = () => {
          if (save) { input.value = file.relPath; input.focus(); }
          else finish(file.fullPath);
        };
        list.appendChild(button);
      }
      if (!list.childElementCount && !save) status.textContent = t('remote.noMatchingFiles');
    };
    if (save) {
      const submit = modal.footer.querySelector<HTMLButtonElement>('.btn-save')!;
      submit.textContent = t('menuSave');
      submit.onclick = async () => {
        const rel = input.value.trim().replace(/\\/g, '/');
        if (rel.includes(':') || rel.split('/').some(p => !p || p === '.' || p === '..')) {
          status.textContent = t('remote.enterARelativePath');
          return;
        }
        const path = joinPlatformPath(root, rel);
        const stat = await bridge.invoke<{ exists: boolean }>('file.stat', { path }).catch(() => null);
        if (!stat || stat.exists) {
          status.textContent = stat ? t('remote.fileExistsChooseA') : t('remote.cannotCheckPath');
          return;
        }
        finish(path);
      };
    }
    input.oninput = render;
    render();
    input.focus();
    input.select();
  });
}
