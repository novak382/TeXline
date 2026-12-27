import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

function load(file, deps = {}) {
  const result = ts.transpileModule(fs.readFileSync('src/' + file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const out = {};
  Function('exports', 'require', result.outputText)(out, id => {
    assert.ok(Object.hasOwn(deps, id), 'Unexpected dependency ' + id);
    return deps[id];
  });
  return out;
}

const schema = load('core/settingsSchema.ts');
const zh = load('ui/locales/zh-CN.ts').zhCN;
const en = load('ui/locales/en.ts').en;
const i18n = { tr: (lang, key) => (lang === 'zh' ? zh : en)[key] };
const model = load('core/menuPreferences.ts');
const commands = load('core/commandRegistry.ts', { '../ui/i18n': i18n, './menuPreferences': model });
const menu = load('core/menuBuilder.ts', { '../ui/i18n': i18n, './commandRegistry': commands });
const { getMenuSlotCommands, menuExtras, buildPaletteCommands, dispatchGlobalKeydown, COMMAND_BY_ID } = commands;
const { setMenuVisible, menuVisible, menuDefault, resetMenu, MENUS, SLIDE_ACTIONS, CONTEXT_LABELS } = model;
const calls = [];
const ctx = {
  lang: 'zh', isMac: false, isIpados: false, isBeamerActive: true, supportsIpadSharing: false,
  isExtEnabled: () => false, hasPendingReviewHunks: () => false, isModalVisible: () => false,
  isPaletteVisible: () => false, isEditorComposing: () => false,
  settings: schema.buildDefaultSettings(), openFindOrPdfFind: () => calls.push('find'),
  openTikzEditor: () => calls.push('tikz'), runSlideAction: id => calls.push(id),
  runClipboardAction: id => calls.push(id), openSettings: id => calls.push(id),
};
const id = name => COMMAND_BY_ID.get(name);
const ids = slot => getMenuSlotCommands(slot, ctx).map(cmd => cmd.id);
const palette = () => buildPaletteCommands(ctx);
const set = (slot, name, visible) => {
  ctx.settings.menuVisibility = setMenuVisible(ctx.settings.menuVisibility, slot, id(name), visible);
};
const prefs = () => ctx.settings.menuVisibility;
const available = name => palette().find(item => item.id === name);
assert.deepEqual(prefs(), {});
assert.deepEqual(schema.sanitizeSettings({menuVisibility: {
  'context:tikz': false, 'slides:slide.delete': true, 'edit:undo': 'yes', 'insert:': true,
  'bad:abc': true, 'edit:__proto__': true, ['slides:' + 'a'.repeat(65)]: true,
}}).menuVisibility, {'context:tikz':false,'slides:slide.delete':true});
for (const key of [...Object.values(CONTEXT_LABELS), ...Object.values(model.SLIDE_LABELS),
  ...Object.values(model.MENU_LABELS), ...Object.keys(zh).filter(k => k.startsWith('menus.'))]) {
  assert.ok(zh[key] && en[key], key);
  assert.ok(!zh[key].includes('。'));
}
for (const name of [...Object.keys(CONTEXT_LABELS), ...SLIDE_ACTIONS]) assert.ok(id(name)?.run, name);
const original = JSON.stringify(palette().map(c => c.id));
set('edit', 'find', false);
set('context', 'find', true);
set('insert', 'tikz', false);
set('slides', 'slide.rename', false);
set('context', 'edit.copy', false);
assert.ok(!ids('edit').includes('find') && !ids('insert').includes('tikz'));
assert.equal(menuVisible(prefs(), 'context', id('tikz')), true);
assert.equal(menuVisible(prefs(), 'slides', id('slide.rename')), false);
assert.equal(JSON.stringify(palette().map(c => c.id)), original);
available('tikz').run();
available('slide.rename').run();
available('edit.copy').run();
dispatchGlobalKeydown({ key: 'f', ctrlKey: true, preventDefault() {} }, ctx);
assert.deepEqual(calls, ['tikz', 'slide.rename', 'copy', 'find']);
ctx.isBeamerActive = false;
assert.ok(!available('slide.rename'));
set('insert', 'slide.rename', true);
assert.ok(!ids('insert').includes('slide.rename'));
ctx.isBeamerActive = true;
assert.ok(ids('insert').includes('slide.rename'));
set('slides', 'bib', true);
assert.deepEqual(menuExtras('slides', ctx).map(c => c.id), ['bib']);
set('slides', 'bib', false);
assert.ok(!Object.hasOwn(prefs(), 'slides:bib'));
ctx.settings.menuVisibility = resetMenu(prefs(), 'insert');
assert.ok(ids('insert').includes('tikz') && !ids('insert').includes('slide.rename'));
assert.equal(prefs()['edit:find'], false);

globalThis.window = { innerHeight: 640, innerWidth: 880 };
const buttons = [];
const pop = { classList:{add(){}},style:{},get childElementCount(){return buttons.length},append(b){buttons.push(b)} };
const ui = {mkMenuBtn: (label, shortcut, run) => ({label,run}), mkSep: () => ({separator:true}), closePopovers(){}};
const show = options => {
  buttons.length = 0;
  menu.renderContextMenuPopover(pop,{host:ctx,lang:'zh', x:20, y:20, ...options},ui);
  assert.ok(!buttons[0].separator && !buttons.at(-1).separator);
  assert.ok(!buttons.some((b,i) => b.separator && buttons[i+1]?.separator));
  return buttons.map(b => b.label);
};
let labels = show({visualEnvKind:'tikz', hasSelection:true});
assert.ok(labels.includes(zh.ctxEditTikz) && !labels.includes(zh.ctxCopy));
assert.ok(labels.includes(zh.menuFindReplace));
set('context', 'tikz', false);
assert.ok(!show({visualEnvKind:'tikz'}).includes(zh.ctxEditTikz));
for (const name of Object.keys(CONTEXT_LABELS)) set('context',name,false);
set('context','find',false);
assert.deepEqual(show({hasSelection:true}), [zh['menus.customize']]);
buttons[0].run();
assert.equal(calls.at(-1), 'shortcuts');

const t0 = performance.now();
let iterations = 0;
for (let round = 0; round < 25; round++) {
  const state = {};
  for (const cmd of commands.COMMAND_REGISTRY.filter(model.configurable)) {
    for (const slot of MENUS) {
      const enabled = menuDefault(slot, cmd);
      const edited = setMenuVisible(state, slot, cmd, !enabled);
      assert.equal(menuVisible(edited,slot,cmd),!enabled);
      assert.deepEqual(setMenuVisible(edited,slot,cmd,enabled), state);
      iterations++;
    }
  }
}
console.log('Personal menus: 4 independent slots, palette/shortcut retention, scope reset, i18n, empty fallback,',iterations,'round trips in',Math.round(performance.now()-t0),'ms');
