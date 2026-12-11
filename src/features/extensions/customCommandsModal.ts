import { bridge, CustomCommandSpec } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import type { Lang } from '../../ui/i18n';

export interface CustomCommandRunContext {
  filePath: string;
  docDir: string;
  selectionText: string;
  docText: string;
  onReplaceSelection: (text: string) => boolean | void;
  onReplaceDocument: (text: string) => boolean | void;
  onToast: (msg: string) => void;
  lang: Lang;
}

export async function runCustomCommandSpec(spec: CustomCommandSpec, ctx: CustomCommandRunContext): Promise<boolean> {
  const en = ctx.lang === 'en';
  if (!bridge.isNative) return false;
  const sub = (a: string) => a.replace(/\{(file|dir|root)\}/g, (_, k: string) =>
    k === 'dir' ? (ctx.docDir || '') : (ctx.filePath || ''));
  const args = (spec.args || []).map(sub);
  const stdin = spec.scope === 'selection' ? ctx.selectionText : spec.scope === 'document' ? ctx.docText : '';
  if (spec.scope === 'selection' && !ctx.selectionText) {
    ctx.onToast(en ? 'Select text before running a selection filter' : '请先选中文本再运行选区滤镜');
    return false;
  }
  type CmdRes = { ok?: boolean; exitCode?: number; stdout?: string; stdoutUtf8Valid?: boolean; stderr?: string; error?: string };
  const res: CmdRes = await bridge.invoke<CmdRes>('tool.runCustomCommand', {
    executable: spec.executable,
    args,
    workDir: ctx.docDir || '',
    stdin,
    timeoutMs: 20000,
  }).catch((e): CmdRes => ({ ok: false, error: String(e) }));

  if (!res?.ok || (typeof res.exitCode === 'number' && res.exitCode !== 0)) {
    ctx.onToast(res?.stderr?.trim() || res?.error || (en ? 'Custom command failed' : '自定义命令执行失败'));
    return false;
  }
  if (spec.replaceOutput) {
    if (res.stdoutUtf8Valid === false || typeof res.stdout !== 'string') {
      ctx.onToast(en ? 'Output is not valid UTF-8; replacement aborted' : '命令输出不是有效 UTF-8 编码，已阻止替换源码');
      return false;
    }
    const applied = spec.scope === 'selection'
      ? ctx.onReplaceSelection(res.stdout)
      : spec.scope === 'document'
        ? ctx.onReplaceDocument(res.stdout)
        : true;
    if (applied === false) return false;
    ctx.onToast(en ? `Applied: ${spec.name}` : `已应用：${spec.name}`);
  } else {
    const outPreview = (res.stdout || '').trim().split(/\r?\n/).find((l) => l.trim().length > 0)?.slice(0, 96);
    ctx.onToast(outPreview ? `${spec.name}${en ? ': ' : '：'}${outPreview}` : (en ? `Finished: ${spec.name}` : `已完成：${spec.name}`));
  }
  return true;
}

export function openCustomCommandsModal(opts: {
  lang: Lang;
  commands: CustomCommandSpec[];
  onSave: (next: CustomCommandSpec[]) => void;
  onRunNow: (spec: CustomCommandSpec) => Promise<boolean>;
}): void {
  const en = opts.lang === 'en';
  const items = opts.commands.map((c) => ({ ...c, args: c.args.slice() }));

  const { body, footer, close } = createModalShell({
    title: en ? 'Custom Commands & Text Filters' : '自定义外部命令与文本滤镜',
    width: 600,
    bodyHtml: `
      <div id="cc-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;max-height:220px;overflow-y:auto"></div>
      <div style="display:grid;grid-template-columns:1fr 1.3fr;gap:8px;margin-bottom:8px">
        <input id="cc-name" class="settings-num" style="width:100%;text-align:left" placeholder="${en ? 'Command name' : '命令名称'}" />
        <input id="cc-exe" class="settings-num" style="width:100%;text-align:left" placeholder="python.exe" />
      </div>
      <div style="display:grid;grid-template-columns:1.5fr 116px auto;gap:8px;align-items:center;margin-bottom:8px">
        <input id="cc-args" class="settings-num" style="width:100%;text-align:left" placeholder="${en ? 'Args (space-separated, {file} {dir})' : '参数（空格分隔，支持 {file} {dir}）'}" />
        <select id="cc-scope" class="settings-select" style="width:100%">
          <option value="file">${en ? 'File' : '当前文件'}</option>
          <option value="selection">${en ? 'Selection' : '选区滤镜'}</option>
          <option value="document">${en ? 'Full Doc' : '全文滤镜'}</option>
        </select>
        <button type="button" class="btn-subtle" id="cc-add">${en ? 'Add' : '添加'}</button>
      </div>
      <label class="toggle-row" style="font-size:12.2px"><span>${en ? 'Replace source with stdout (1-step undo)' : '用标准输出替换源码（支持一步撤销）'}</span><input type="checkbox" id="cc-replace" /></label>
      <div id="cc-err" style="font-size:12px;color:var(--accent-danger);margin-top:6px;min-height:16px"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" id="cc-preset" style="margin-right:auto">${en ? 'Add Examples' : '填入常用示例'}</button>
      <button type="button" class="btn-subtle" data-close>${en ? 'Cancel' : '取消'}</button>
      <button type="button" class="btn-save" id="cc-save">${en ? 'Save' : '保存'}</button>
    `,
  });

  const listEl = body.querySelector<HTMLElement>('#cc-list')!;
  const nameInp = body.querySelector<HTMLInputElement>('#cc-name')!;
  const exeInp = body.querySelector<HTMLInputElement>('#cc-exe')!;
  const argsInp = body.querySelector<HTMLInputElement>('#cc-args')!;
  const scopeSel = body.querySelector<HTMLSelectElement>('#cc-scope')!;
  const repChk = body.querySelector<HTMLInputElement>('#cc-replace')!;

  const render = () => {
    if (!items.length) {
      listEl.innerHTML = `<div style="color:var(--ink-muted);font-size:12.2px;padding:6px 2px">${en ? 'No custom commands registered' : '尚未登记自定义命令'}</div>`;
      return;
    }
    listEl.innerHTML = items.map((c, idx) => `
      <div class="ext-cmd-row">
        <div class="ext-row-meta">
          <span class="ext-row-title">${escHtml(c.name)}</span>
          <span class="ext-row-sub">${escHtml(c.executable)} ${escHtml(c.args.join(' '))} · ${escHtml(c.scope)}${c.replaceOutput ? (en ? ' · replace' : ' · 替换') : ''}</span>
        </div>
        <div class="ext-row-actions">
          <button type="button" class="btn-subtle" data-run="${idx}">${en ? 'Run' : '运行'}</button>
          <button type="button" class="btn-link-muted" data-del="${idx}">${en ? 'Delete' : '删除'}</button>
        </div>
      </div>
    `).join('');
    listEl.querySelectorAll<HTMLButtonElement>('[data-run]').forEach((b: HTMLButtonElement) => b.addEventListener('click', () => {
      const c = items[parseInt(b.dataset.run || '-1', 10)];
      if (c) void opts.onRunNow(c);
    }));
    listEl.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b: HTMLButtonElement) => b.addEventListener('click', () => {
      const idx = parseInt(b.dataset.del || '-1', 10);
      if (idx >= 0) { items.splice(idx, 1); render(); }
    }));
  };

  const splitQuotedArgs = (raw: string): { ok: boolean; args: string[]; error?: string } => {
    const out: string[] = [];
    let cur = '', quote: '"' | "'" | '' = '', started = false;
    for (let i = 0; i < raw.length; i++) {
      const ch = raw[i];
      if (quote) {
        if (ch === quote) quote = '';
        else if (ch === '\\' && quote === '"' && i + 1 < raw.length && raw[i + 1] === '"') { cur += '"'; i++; }
        else cur += ch;
      } else if (ch === '"' || ch === "'") {
        quote = ch; started = true;
      } else if (/\s/.test(ch)) {
        if (started) { out.push(cur); cur = ''; started = false; }
      } else {
        cur += ch; started = true;
      }
    }
    if (quote) return { ok: false, args: [], error: en ? 'Unclosed quote in arguments' : '参数中存在未闭合的引号' };
    if (started) out.push(cur);
    return { ok: true, args: out };
  };

  const errEl = body.querySelector<HTMLElement>('#cc-err')!;
  body.querySelector('#cc-add')!.addEventListener('click', () => {
    errEl.textContent = '';
    const name = nameInp.value.trim(), executable = exeInp.value.trim();
    if (!name || !executable) return;
    const parsedArgs = splitQuotedArgs(argsInp.value.trim());
    if (!parsedArgs.ok) { errEl.textContent = parsedArgs.error || ''; return; }
    const args = parsedArgs.args;
    items.push({
      id: `cmd-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name, executable, args,
      scope: scopeSel.value as CustomCommandSpec['scope'],
      replaceOutput: repChk.checked,
    });
    nameInp.value = ''; exeInp.value = ''; argsInp.value = ''; repChk.checked = false;
    render();
  });

  footer.querySelector('#cc-preset')!.addEventListener('click', () => {
    const samples: CustomCommandSpec[] = [
      {
        id: 'preset-trim-ws',
        name: en ? 'Trim trailing spaces (Selection)' : '去除选区行尾空格',
        executable: 'python',
        args: ['-X', 'utf8', '-c', 'import re, sys; sys.stdin.reconfigure(encoding="utf-8", newline=""); sys.stdout.reconfigure(encoding="utf-8", newline=""); sys.stdout.write(re.sub(r"[ \\t]+(?=\\r?\\n|$)", "", sys.stdin.read()))'],
        scope: 'selection',
        replaceOutput: true,
      },
      {
        id: 'preset-texcount',
        name: en ? 'Run texcount on file' : '用 texcount 统计当前文件',
        executable: 'texcount',
        args: ['-brief', '{file}'],
        scope: 'file',
        replaceOutput: false,
      },
    ];
    const names = new Set(items.map((x) => x.name));
    for (const s of samples) if (!names.has(s.name)) items.push(s);
    render();
  });

  footer.querySelector('#cc-save')!.addEventListener('click', () => {
    opts.onSave(items);
    close();
  });
  render();
}
