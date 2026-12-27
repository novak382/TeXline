import type { LatexEditorController } from '../../editor/latexEditor';
import type { BibPeekEntry } from '../../editor/hoverPeek';
import { getCurrentLang, onLangChange, t, type MessageKey } from '../../ui/i18n';
import { attachPreviewGlass } from '../../ui/liquidGlass';
import { bibFamilies } from '../collaboration/bibEntry';
import { citationTargetAt, citationForms, citationWithoutPages, rewriteCitation, validCitationKey } from './citationSource';
import './citationBubble.css';

function make<K extends keyof HTMLElementTagNameMap>(tag: K, cls = '', text = '') {
  const el = document.createElement(tag);
  el.className = cls;
  if (text) el.textContent = text;
  return el;
}
function label(el: HTMLElement, key: MessageKey, values?: Record<string, string>) {
  el.title = t(key, values);
  el.setAttribute('aria-label', el.title);
}
function icon(kind: 'apply' | 'remove' | 'add', key?: string) {
  const el = make('button', 'ci-' + kind);
  el.type = 'button';
  label(el, kind === 'apply' ? 'citation.apply' : kind === 'add' ? 'citation.add' : 'citation.remove', { key: key ?? '' });
  const path = kind === 'apply' ? 'M4 12l5 5L20 6' : kind === 'add' ? 'M5 12h14M12 5v14' : 'M6 6l12 12M6 18 18 6';
  el.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${path}"/></svg>`;
  return el;
}

function author(entry: BibPeekEntry) {
  if (!entry.author) return entry.title || entry.key;
  const names = bibFamilies(entry.author);
  if (names.length > 2) return t('citation.more', { author: names[0] });
  if (names.length === 2) return t('citation.pair', { first: names[0], last: names[1] });
  return names[0] || entry.key;
}

export function editCitation(editor: LatexEditorController, pos: number, entries: BibPeekEntry[], current: () => boolean, rootTex?: string) {
  const view = editor.view, anchor = view.coordsAtPos(pos);
  if (!anchor || view.dom.hasAttribute('data-edit-citation') || editor.getDocLength() > 16_000_000) return;
  const source = editor.getText();
  const cite = citationTargetAt(source, pos);
  if (!cite || !current()) return;
  const version = editor.getDocVersion(), keys = cite.keys.slice();
  const byKey = new Map<string, BibPeekEntry | null>();
  for (const entry of entries) byKey.set(entry.key, byKey.has(entry.key) ? null : entry);
  const root = make('div', 'citation-bubble');
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', t('citation.edit'));
  const rows = make('div', 'ci-rows'), search = make('input', 'ci-search');
  const results = make('div', 'ci-results'), query = make('div', 'ci-query');
  search.type = 'search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  label(search, 'citation.search');
  search.placeholder = search.title;
  query.append(search, results);
  query.hidden = true;
  const controls = make('div', 'ci-controls');
  const pre = make('input', 'ci-pre');
  label(pre, 'citation.prenote');
  pre.placeholder = pre.title;
  pre.autocomplete = 'off';
  pre.spellcheck = false;
  pre.value = cite.prenote;
  pre.readOnly = cite.preReadOnly;
  const add = icon('add'), apply = icon('apply'), note = make('input', 'ci-note');
  label(note, 'citation.pages');
  note.placeholder = note.title;
  note.autocomplete = 'off';
  note.spellcheck = false;
  note.value = cite.pages;
  note.readOnly = cite.noteReadOnly;
  const form = make('select', 'ci-form');
  label(form, 'citation.form');
  const part = cite.count > 1 ? t('citation.part', { index: String(cite.index + 1), total: String(cite.count) }) : '';
  for (const f of citationForms(rootTex ?? source, getCurrentLang(), cite.command)) {
    if (f.value !== cite.command && citationWithoutPages(f.value) && cite.notes.length) continue;
    const opt = make('option', '', f.label + (part ? ' · ' + (cite.index + 1) + '/' + cite.count : ''));
    opt.value = f.value;
    opt.title = '\\' + f.value;
    form.append(opt);
  }
  form.value = cite.command;
  form.disabled = form.length === 1;
  if (part) form.title = part;
  const formField = make('div', 'ci-select');
  formField.append(form);
  controls.append(add);
  if (cite.pre) controls.append(pre);
  controls.append(note, formField, apply);
  root.append(make('div', 'ci-glass'), rows, query, controls);

  const abort = new AbortController(), signal = abort.signal;
  let release: (() => void) | undefined, frame = 0;
  const isCurrent = () => !signal.aborted && current() && version === editor.getDocVersion();
  const stopLang = onLangChange(() => dismiss());
  const size = new ResizeObserver(place);
  const changes = new MutationObserver(() => { if (!isCurrent()) dismiss(); });
  function dismiss(focus = false) {
    if (signal.aborted) return;
    abort.abort();
    stopLang();
    size.disconnect();
    changes.disconnect();
    cancelAnimationFrame(frame);
    release?.();
    root.remove();
    delete view.dom.dataset.editCitation;
    if (focus) editor.focus();
  }
  function place() {
    if (!isCurrent()) return dismiss();
    const width = root.offsetWidth, height = root.offsetHeight;
    const x = Math.min(innerWidth - width - 12, Math.max(12, anchor!.left - width / 2));
    const below = innerHeight - anchor!.bottom, above = anchor!.top;
    const flip = below < height + 24 && above > below;
    const y = flip ? above - height - 10 : anchor!.bottom + 10;
    root.style.top = Math.max(8, Math.min(innerHeight - height - 8, y)) + 'px';
    root.style.left = x + 'px';
    root.style.transformOrigin = (anchor!.left - x) + 'px ' + (flip ? '100%' : '0');
    cancelAnimationFrame(frame);
    release?.();
    release = undefined;
    if (!document.documentElement.classList.contains('reduce-motion') && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      frame = requestAnimationFrame(() => {
        if (!signal.aborted) release = attachPreviewGlass(root, document.documentElement.classList.contains('theme-dark'));
      });
    }
  }

  function next() {
    return rewriteCitation(cite!, keys, form.value, cite!.noteReadOnly ? cite!.pages : note.value,
      cite!.preReadOnly ? cite!.prenote : pre.value);
  }
  function refresh() {
    note.hidden = !cite!.post && !note.value && citationWithoutPages(form.value);
    const replacement = next();
    apply.disabled = !replacement || replacement === cite!.source;
    note.setAttribute('aria-invalid', String(!!keys.length && !replacement));
    label(apply, !replacement ? 'citation.bad' : 'citation.apply');
  }
  function save() {
    if (!isCurrent()) return dismiss();
    const replacement = next();
    if (!replacement || apply.disabled || replacement === cite!.source) return;
    dismiss();
    editor.applyBatchEditsAtomic([{
      from: cite!.from, to: cite!.to, expectedOriginal: cite!.source, replacement,
    }], version);
  }
  function showSearch(show: boolean) {
    query.hidden = !show;
    add.setAttribute('aria-expanded', String(show));
    search.value = '';
    results.replaceChildren();
    if (show) { suggest(); search.focus({ preventScroll: true }); }
  }
  function select(key: string) {
    if (keys.includes(key) || !validCitationKey(key)) return;
    keys.push(key);
    showSearch(false);
    render();
    rows.scrollTop = rows.scrollHeight;
    add.focus({ preventScroll: true });
  }
  function suggest() {
    const q = search.value.trim(), lower = q.toLowerCase();
    const seen = new Set(keys);
    results.replaceChildren();
    const offer = (key: string, text: string, extra: string) => {
      const option = make('button');
      option.type = 'button';
      option.title = [key, text, extra].filter(Boolean).join(' · ');
      option.append(make('span', '', text), make('small', '', extra));
      option.onclick = () => select(key);
      results.append(option);
      seen.add(key);
    };
    for (const entry of entries) {
      if (!byKey.get(entry.key) || seen.has(entry.key) || !validCitationKey(entry.key)) continue;
      if (lower && ![entry.key, entry.author, entry.year, entry.title].some(s => s.toLowerCase().includes(lower))) continue;
      offer(entry.key, entry.title || entry.key, [entry.key, entry.year].filter(Boolean).join(' · '));
      if (results.childElementCount === 5) break;
    }
    if (q && !results.childElementCount && validCitationKey(q) && !seen.has(q) && !byKey.has(q)) {
      offer(q, t('citation.useKey', { key: q }), '');
    }
  }
  function render() {
    rows.replaceChildren();
    for (const key of keys) {
      const row = make('div', 'ci-row'), entry = byKey.get(key);
      row.title = entry === null ? t('bib.manager.duplicateKey', { key }) : [entry?.title, key].filter(Boolean).join(' · ');
      const remove = icon('remove', key);
      remove.onclick = () => {
        keys.splice(keys.indexOf(key), 1);
        render();
        if (!keys.length || !query.hidden) showSearch(true);
        else add.focus({ preventScroll: true });
      };
      row.append(make('span', '', entry ? author(entry) : key), make('time', '', entry?.year || ''), remove);
      rows.append(row);
    }
    add.disabled = keys.length >= 128;
    refresh();
  }
  add.onclick = () => showSearch(query.hidden);
  apply.onclick = save;
  pre.oninput = note.oninput = form.onchange = refresh;
  search.oninput = suggest;
  render();

  editor.dismissObjectPeek();
  view.dom.dataset.editCitation = '';
  document.body.append(root);
  place();
  size.observe(root);
  changes.observe(view.contentDOM, { subtree: true, childList: true, characterData: true });
  const shell = view.dom.closest('#shell');
  if (shell) changes.observe(shell, { attributes: true, attributeFilter: ['class'] });
  const close = () => dismiss();
  window.addEventListener('pagehide', close, { signal });
  window.addEventListener('resize', close, { signal });
  view.scrollDOM.addEventListener('scroll', close, { signal, passive: true });
  window.addEventListener('pointerdown', e => {
    if (!root.contains(e.target as Node)) dismiss();
  }, { capture: true, signal });
  window.addEventListener('focusin', e => {
    if (!root.contains(e.target as Node) && !view.dom.contains(e.target as Node)) dismiss();
  }, { capture: true, signal });
  window.addEventListener('keydown', e => {
    if (!isCurrent()) return dismiss();
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!query.hidden) { showSearch(false); add.focus(); }
      else dismiss(true);
      return;
    }
    if (!root.contains(e.target as Node)) {
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        if (note.hidden) add.focus();
        else { note.focus(); note.select(); }
      } else dismiss();
      return;
    }
    if (e.key === 'F11' || (e.ctrlKey && e.key === 'Tab')) return dismiss();
    if (e.target === search && (e.key === 'ArrowDown' || e.key === 'Enter')) {
      e.preventDefault();
      const result = results.querySelector('button');
      if (e.key === 'Enter') result?.click();
      else result?.focus();
    } else if (results.contains(e.target as Node) && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault();
      const target = e.target as HTMLElement;
      const adjacent = e.key === 'ArrowDown' ? target.nextElementSibling : target.previousElementSibling ?? search;
      (adjacent as HTMLElement | null)?.focus();
    } else if ((e.target === note || e.target === pre) && e.key === 'Enter') {
      e.preventDefault();
      save();
    }
  }, { signal, capture: true });
  root.addEventListener('keydown', event => event.stopPropagation(), { signal });
}
