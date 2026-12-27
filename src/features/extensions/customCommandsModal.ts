import { bridge, CustomCommandSpec } from '../../bridge/nativeBridge';
import { createModalShell, escHtml } from '../../ui/dom';
import { type Lang, tr } from '../../ui/i18n';
import { filterOutput } from './sourceRewrite';

export interface CustomCommandRunContext {
  filePath: string;
  docDir: string;
  selectionText: string;
  docText: string;
  onReplaceSelection: (text: string) => boolean | void | Promise<boolean>;
  onReplaceDocument: (text: string) => boolean | void | Promise<boolean>;
  current?: () => boolean;
  onToast: (msg: string) => void;
  lang: Lang;
}

function reviewFilter(name: string, lang: Lang, source: string, output: string): Promise<boolean> {
  return new Promise(resolve => {
    let accepted = false;
    const modal = createModalShell({
      title: name, width: 694,
      bodyHtml: `<div style="display:flex;gap:12px">${(['before', 'after'] as const).map(id =>
        `<label style="flex:1;min-width:0;color:var(--ink-muted)">${tr(lang, `sourceEdit.${id}`)}
          <textarea class="settings-search" readonly spellcheck="false" style="display:block;width:100%;height:38vh;resize:none;padding:10px;margin-top:6px;font:12px/1.65 var(--font-mono-geist)"></textarea></label>`
      ).join('')}</div>`,
      footerHtml: `<button class="btn-subtle" data-close>${tr(lang, 'setCancel')}</button>
                   <button class="btn-save">${tr(lang, 'sourceEdit.apply')}</button>`,
      onClose() { resolve(accepted); },
    });
    const [left, right] = modal.body.querySelectorAll('textarea');
    left.value = source;
    right.value = output;
    let start = 0;
    while (start < Math.min(source.length, output.length) && source[start] === output[start]) start++;
    for (const input of [left, right]) {
      input.setSelectionRange(start, start + 1);
      input.focus({ preventScroll: true });
    }
    modal.footer.querySelector<HTMLButtonElement>('.btn-save')!.onclick = () => {
      accepted = true;
      modal.close();
    };
  });
}

export async function runCustomCommandSpec(spec: CustomCommandSpec, ctx: CustomCommandRunContext): Promise<boolean> {
  const en = ctx.lang === 'en';
  if (!bridge.isNative) return false;
  const sub = (a: string) => a.replace(/\{(file|dir|root)\}/g, (_, k: string) =>
    k === 'dir' ? (ctx.docDir || '') : (ctx.filePath || ''));
  const args = (spec.args || []).map(sub);
  const stdin = spec.scope === 'selection' ? ctx.selectionText : spec.scope === 'document' ? ctx.docText : '';
  if (spec.scope === 'selection' && !ctx.selectionText) {
    ctx.onToast(tr(en ? 'en' : 'zh', 'customCmd.selectTextBeforeRunning'));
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
    ctx.onToast(res?.stderr?.trim() || res?.error || (tr(en ? 'en' : 'zh', 'customCmd.customCommandFailed')));
    return false;
  }
  if (spec.replaceOutput && (spec.scope === 'selection' || spec.scope === 'document')) {
    if (res.stdoutUtf8Valid === false || typeof res.stdout !== 'string') {
      ctx.onToast(tr(en ? 'en' : 'zh', 'customCmd.outputIsNotValid'));
      return false;
    }
    const output = filterOutput(stdin, res.stdout);
    if (output === null) { ctx.onToast(tr(ctx.lang, 'sourceEdit.invalidOutput')); return false; }
    if (output === stdin) { ctx.onToast(tr(ctx.lang, 'customCmd.finished', { name: spec.name })); return true; }
    if (ctx.current && !ctx.current()) return false;
    if (!await reviewFilter(spec.name, ctx.lang, stdin, output)) return false;
    if (ctx.current && !ctx.current()) return false;
    const applied = spec.scope === 'selection'
      ? await ctx.onReplaceSelection(output)
      : await ctx.onReplaceDocument(output);
    if (applied === false) return false;
    ctx.onToast(tr(en ? 'en' : 'zh', 'customCmd.applied', { name: spec.name }));
  } else {
    const outPreview = (res.stdout || '').trim().split(/\r?\n/).find((l) => l.trim().length > 0)?.slice(0, 96);
    ctx.onToast(outPreview ? `${spec.name}${tr(en ? 'en' : 'zh', 'customCmd.text')}${outPreview}` : (tr(en ? 'en' : 'zh', 'customCmd.finished', { name: spec.name })));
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
    title: tr(en ? 'en' : 'zh', 'customCmd.customCommandsTextFilters'),
    width: 600,
    bodyHtml: `
      <div id="cc-list" style="display:flex;flex-direction:column;gap:6px;margin-bottom:12px;max-height:220px;overflow-y:auto"></div>
      <div style="display:grid;grid-template-columns:1fr 1.3fr;gap:8px;margin-bottom:8px">
        <input id="cc-name" class="settings-num" style="width:100%;text-align:left" placeholder="${tr(en ? 'en' : 'zh', 'customCmd.commandName')}" />
        <input id="cc-exe" class="settings-num" style="width:100%;text-align:left" placeholder="python.exe" />
      </div>
      <div style="display:grid;grid-template-columns:1.5fr 116px auto;gap:8px;align-items:center;margin-bottom:8px">
        <input id="cc-args" class="settings-num" style="width:100%;text-align:left" placeholder="${tr(en ? 'en' : 'zh', 'customCmd.args')}" />
        <select id="cc-scope" class="settings-select" style="width:100%">
          <option value="file">${tr(en ? 'en' : 'zh', 'customCmd.file')}</option>
          <option value="selection">${tr(en ? 'en' : 'zh', 'customCmd.selection')}</option>
          <option value="document">${tr(en ? 'en' : 'zh', 'customCmd.fullDoc')}</option>
        </select>
        <button type="button" class="btn-subtle" id="cc-add">${tr(en ? 'en' : 'zh', 'bib.add')}</button>
      </div>
      <label class="toggle-row" style="font-size:12.2px"><span>${tr(en ? 'en' : 'zh', 'customCmd.replaceSourceWithStdout')}</span><input type="checkbox" id="cc-replace" /></label>
      <div id="cc-err" style="font-size:12px;color:var(--accent-danger);margin-top:6px;min-height:16px"></div>
    `,
    footerHtml: `
      <button type="button" class="btn-subtle" id="cc-preset" style="margin-right:auto">${tr(en ? 'en' : 'zh', 'customCmd.addExamples')}</button>
      <button type="button" class="btn-subtle" data-close>${tr(en ? 'en' : 'zh', 'setCancel')}</button>
      <button type="button" class="btn-save" id="cc-save">${tr(en ? 'en' : 'zh', 'menuSave')}</button>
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
      listEl.innerHTML = `<div style="color:var(--ink-muted);font-size:12.2px;padding:6px 2px">${tr(en ? 'en' : 'zh', 'customCmd.noCustomCommands')}</div>`;
      return;
    }
    listEl.innerHTML = items.map((c, idx) => `
      <div class="ext-cmd-row">
        <div class="ext-row-meta">
          <span class="ext-row-title">${escHtml(c.name)}</span>
          <span class="ext-row-sub">${escHtml(c.executable)} ${escHtml(c.args.join(' '))} · ${escHtml(c.scope)}${c.replaceOutput ? (tr(en ? 'en' : 'zh', 'customCmd.replace')) : ''}</span>
        </div>
        <div class="ext-row-actions">
          <button type="button" class="btn-subtle" data-run="${idx}">${tr(en ? 'en' : 'zh', 'customCmd.run')}</button>
          <button type="button" class="btn-link-muted" data-del="${idx}">${tr(en ? 'en' : 'zh', 'annot.delete')}</button>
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
    if (quote) return { ok: false, args: [], error: tr(en ? 'en' : 'zh', 'customCmd.unclosedQuoteInArguments') };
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
        name: tr(en ? 'en' : 'zh', 'customCmd.trimTrailingSpacesSelection'),
        executable: 'python',
        args: ['-X', 'utf8', '-c', 'import re, sys; sys.stdin.reconfigure(encoding="utf-8", newline=""); sys.stdout.reconfigure(encoding="utf-8", newline=""); sys.stdout.write(re.sub(r"[ \\t]+(?=\\r?\\n|$)", "", sys.stdin.read()))'],
        scope: 'selection',
        replaceOutput: true,
      },
      {
        id: 'preset-texcount',
        name: tr(en ? 'en' : 'zh', 'customCmd.runTexcountOnFile'),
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
