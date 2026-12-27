// Independent source literals, actual CM6 history and disk-separator state.
// The bridge below has no write method. No personal project is opened.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import ts from 'typescript';
const require = createRequire(import.meta.url);
const { EditorState } = require('@codemirror/state');
const { history, undo, redo } = require('@codemirror/commands');
const bridge = { isNative: true };
let ok = 0;
const check = (label, fn) => Promise.resolve().then(fn).then(() => { console.log('PASS', label); ok++; });
function load(path, deps = {}) {
  const file = 'src/features/' + path + '.ts';
  const source = readFileSync(file, 'utf8');
  const result = {};
  const { outputText } = ts.transpileModule(source, { compilerOptions: {
    target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
  } });
  const common = {
    '../../bridge/nativeBridge': { bridge },
    '../../bridge/platform': { IS_WINDOWS: true, dirnamePath: s => s.slice(0, s.lastIndexOf('/')) },
    '../../ui/i18n': { t: k => k, tr: (_, k) => k },
    '../../ui/dom': {},
    '../../editor/reviewExtension': { reviewStateField: {} },
  };
  Function('exports', 'require', outputText)(result, id => deps[id] ?? common[id] ?? require(id));
  return result;
}
const scan = load('paperMap/texScan');
const mask = load('collaboration/bibRenameScan', { '../paperMap/texScan': scan });
const plan = load('collaboration/bibRenamePlan', {
  '../paperMap/texScan': scan, './bibEntry': load('collaboration/bibEntry'), './bibRenameScan': mask,
});
const labels = load('extensions/labelRefactor', {
  '../paperMap/texScan': scan, '../collaboration/bibRenameScan': mask,
});
const project = load('extensions/labelProject', {
  '../paperMap/texScan': scan, './labelRefactor': labels, '../collaboration/bibRenamePlan': plan,
});
const dialog = load('extensions/labelDialog', {
  '../collaboration/bibRename': load('collaboration/bibRename', { './bibRenamePlan': plan }),
  '../collaboration/bibRenamePlan': plan, './labelProject': project, './labelRefactor': labels,
});
const sourceRanges = load('../editor/sourceRanges');
const rewrite = load('extensions/sourceRewrite', { '../../editor/sourceRanges': sourceRanges });
const title = load('extensions/sectionTitle', {
  '../paperMap/texScan': scan, './sourceRewrite': rewrite, '../../editor/sourceRanges': sourceRanges,
});
const format = load('lsp/latexFormatter');
const bytes = load('../editor/sourceBytes');
function snapshot(raw) {
  const state = EditorState.create({ doc: raw, extensions: [history(), bytes.sourceBytesExtension(raw)] });
  return { state, savedDoc:state.doc, currentVersion:0 };
}
const rawBytes = state => bytes.sourceBytes(state.doc, state.field(bytes.sourceBreaks));
function step(state, command) {
  let updated;
  assert.ok(command({ state, dispatch: tr => { updated = tr.state; } }));
  return updated;
}
function reversible(raw, edits, expected) {
  const { state } = snapshot(raw);
  const checked = sourceRanges.checkedSourceEdits(state.doc, edits);
  assert.ok(checked?.length > 0);
  const next = state.update({changes: checked.map(e => ({from:e.from,to:e.to,insert:e.replacement}))}).state;
  assert.equal(rawBytes(next), expected);
  const original = step(next, undo);
  assert.equal(rawBytes(original), raw);
  assert.equal(rawBytes(step(original, redo)), expected);
}
const root = 'C:/paper/main.tex', ch = 'C:/paper/子 章节/ch.1.tex', sup = 'C:/paper/sup.tex';
const paper = name => ({
  [root]: `\\newcommand{\\prior}{\\Autoref{${name}}} % \\ref{old}\n\\begin{document}\r\n\\inputfrom{子 章节/}{ch.1.tex}\n\\input sup\n\\end{document} \\ref{old}\r\n`,
  [ch]: `% !TeX root = ../main.tex\r\n\\section[短]{A \\textbf{B}}\\label{${name}}\n\\verb|\\ref{old}| \\string\\ref{old} \\detokenize{\\ref{old}}\r\n`,
  [sup]: `\\iffalse\\ref{old}\\fi \\ref[{[See]}]{${name}} \\crefrange{${name}}{old2}\n\\hyperref[${name}]{\\eqref{${name}}}\r\n`,
});
const draft = 'Draft 🕊️ \\cref{b,old}\n';

await check('literal labels and example masks', async () => {
  for (const [file,text] of Object.entries(paper('old'))) {
    const hits = labels.findLabelOccurrencesInText(text, 'old', file, file);
    assert.equal(hits.length, file === sup ? 4 : 1);
    assert.equal(labels.applyOccurrencesToText(text, hits, 'new', 'old'), paper('new')[file]);
    assert.equal(labels.applyOccurrencesToText(text, hits, 'old', 'old'), text);
    assert.equal(labels.applyOccurrencesToText('!'+text, hits, 'new', 'old'), null);
  }
  for (const raw of ['\\label{old}\\label{old}', '\\label{old}\\def\\see#1{\\ref{#1}}',
    '\\label{old}\\foo{old}', '\\label{old}\\input{\\chapterName}', '\\label{old}\\input{../other}',
    '\\label{old}\\cref{old,{wrong}}', '\\label{old}\\input main', '\\label{old}\\includeonly{ch}\\include{unreadable}',
    '\\label{old}\\myref[custom]{old}', '\\label{old}\\customref{a,old}', '\\label{old}\\begin{frame}[label=old]\\end{frame}']) {
    await assert.rejects(() => project.labelProject(root, 'old', async file => {
      if (file !== root) throw Error('unreadable');
      return '\\documentclass{article}\n'+raw;
    }),raw);
  }
  await assert.rejects(() => project.labelProject(ch, 'old', async () => '\\section{Child}\\label{old}'));
});
for (const mode of ['apply', 'diskChanged', 'tabChanged', 'generationChanged', 'publishFailure', 'closed', 'duplicate']) {
  await check('project labels · '+mode, async () => {
    const disk = paper('old'), expected = paper('next');
    const active = { filePath:root, id:'root' };
    const tab = { filePath:ch, id:'child', lastKnownSha256:'same', stateSnap:snapshot(disk[ch]+draft) };
    const editor = {
      live:snapshot(disk[root]), captureBufferState:()=>editor.live,
      restoreBufferState: prior => {editor.live=prior;},
      createBufferSnapshot:snapshot,
      view:{
        get state(){return editor.live.state;},
        dispatch(tx){editor.live={ ...editor.live,state:tx.state,currentVersion:editor.live.currentVersion+1 };},
      },
      getDocVersion:()=>editor.live.currentVersion,
    };
    let changed = false, closed = false, calls = 0;
    const host = {editor,root,active:'root',buffers:[active,tab],create:()=>({id:'sup'}),
      current:()=>!changed,currentSha:()=>'same', stage(){ if (mode==='publishFailure') throw Error('publish'); }};
    bridge.invoke = async (operation, { path, renameProjectDir }) => {
      assert.equal(operation,'file.read');
      assert.equal(renameProjectDir, 'C:\\paper');
      const content = disk[path.replaceAll('\\','/')];
      assert.equal(typeof content, 'string');
      if (++calls===6) {
        if (mode === 'generationChanged') changed = true;
        if (mode === 'tabChanged') tab.stateSnap = snapshot('modified');
        if (mode === 'closed') closed = true;
      }
      return {ok:true,content,sha256:calls===6 && mode==='diskChanged'?'changed':'same',hasBom:true};
    };
    const session = await dialog.scanProjectLabels(host, 'old', () => !closed);
    assert.equal(session.plan.count,7);
    if (mode!=='apply') await assert.rejects(()=>session.apply(mode==='duplicate'?'old2':'next'));
    else {
      const batch = await session.apply('next');
      assert.equal(host.buffers.length,3);
      assert.equal(rawBytes(editor.view.state),expected[root]);
      assert.equal(rawBytes(tab.stateSnap.state),expected[ch]+draft.replace('b,old','b,next'));
      const fresh = host.buffers[2];
      assert.equal(fresh.lastKnownHasBom,true);
      assert.equal(rawBytes(fresh.stateSnap.state),expected[sup]);
      assert.equal(rawBytes(step(step(fresh.stateSnap.state,undo),redo)), expected[sup]);
      session.undo(batch);
    }
    assert.equal(host.buffers.length,2);
    assert.equal(rawBytes(editor.view.state),disk[root]);
    assert.equal(rawBytes(tab.stateSnap.state),mode==='tabChanged'?'modified':disk[ch]+draft);
    assert.deepEqual(disk,paper('old'));
  });
}

await check('balanced section edits and Unicode variants · 80', async () => {
  let seed = 192337;
  const choose = options => options[(seed = Math.imul(seed,1664525) + 1013904223 >>> 0) % options.length];
  for (let i=0;i<80;i++) {
    const command=choose(['section','section*','subsection','chapter','paragraph']);
    const indent=choose(['','\t','   ']), content=choose(['DNA','😀','酸碱','xyz']);
    const heading=indent+'\\'+command+'[short {A]B}]% note }\n{  甲 \\textbf{'+content+'} \\cite[p. 1]{Doe} % inside\n β\\label{sec:a}  }';
    const prefix='\\begin{verbatim}\n\\section{example}\n\\end{verbatim}\n';
    const source=prefix+heading+'% unchanged\n', start=prefix.length;
    assert.equal(title.sectionTitleAt(source,source.indexOf('\\section')),undefined);
    const target=title.sectionTitleAt(source,start);
    assert.ok(target);
    assert.deepEqual(title.titleEdits(source,start,target,target.source),[]);
    assert.equal(title.titleEdits(source,start,target,'Overwritten'),undefined);
    assert.equal(title.titleEdits(source,start,target,target.source.replace('sec:a','sec:b')),undefined);
    assert.equal(title.titleEdits(source,start,target,'} broken {'),undefined);
    assert.equal(title.titleEdits('\n'+source,start,target,'Title'),undefined);
    const edits=title.titleEdits(source,start,target,target.source.replace(content,'实验🧬'));
    assert.equal(edits.length,1);
    assert.equal(edits[0].expectedOriginal,content);
    reversible(source,edits,source.replace(content,'实验🧬'));
  }
});
await check('formatter rejects content loss, changing comments or verbatim', async () => {
  for(const [source,output] of [
    ['\\begin{lstlisting}\n x = 1\n\\end{lstlisting}', '\\begin{lstlisting}\n    x = 1\n\\end{lstlisting}'],
    ['\\begin\n{lstlisting}\n  f()\n\\end{lstlisting}', '\\begin\n{lstlisting}\nf()\n\\end{lstlisting}'],
    ['\\begin% gap\n{minted}{python}\n  f()\n\\end{minted}', '\\begin% gap\n{minted}{python}\nf()\n\\end{minted}'],
    ['\\documentclass{article}\n\\begin{document}\nabc\n\\end{document}', ''],
    ['甲乙 % 数据 45','甲乙 % 数据 43'], ['x=1.0','x=1'], ['foo bar','foobar'], ['\\verb|a & b|','\\verb|a  & b|'],
    ['\\begin{center}\n　正文\n\\end{center}','\\begin{center}\n  正文\n\\end{center}'],
  ]) {
    bridge.invoke=async()=>({ok:true,formatted:output,usedExternal:true});
    const result=await format.formatLatexSource('.',source,2);
    assert.equal(result.changed,false);
    assert.equal(result.blocked,true);
    assert.equal(result.formatted,source);
  }
  const input='\\begin{theorem}\r\n　中文\ntext\r\\end{theorem}';
  const expected='\\begin{theorem}\r\n 　中文\n text\r\\end{theorem}';
  const lf=s=>s.replace(/\r\n?/g,'\n');
  const output=format.formatLatexBuiltin(lf(input),1);
  assert.equal(output,lf(expected));
  assert.ok(format.preservesFormatContent(lf(input),output));
  reversible(input,rewrite.sourceRewrites(lf(input),output),expected);
});
await check('custom filters · read-only until reviewed, reject invalid output and stale disk', async () => {
  let button, modal, toast, applied;
  const command=load('extensions/customCommandsModal', {
    './sourceRewrite':rewrite,
    '../../ui/dom': { createModalShell(opts){
      const el=()=>({ setSelectionRange(){}, focus(){} });
      button={};
      modal={body:{querySelectorAll:()=>[el(),el()]}, footer:{querySelector:()=>button},close:opts.onClose};
      return modal;
    } },
  });
  const invoke=async (stdout, current=()=>true)=>{
    toast=applied=button=modal=undefined;
    bridge.invoke=async()=>({ok:true,stdout,stdoutUtf8Valid:true});
    return command.runCustomCommandSpec({name:'demo',replaceOutput:true,scope:'document'},
      {docText:'abc\n',lang:'en',onToast:m=>{toast=m;},onReplaceDocument:s=>{applied=s;},current});
  };
  for (const output of ['', ' ', '\u0000','abc\uFFFD','\uD800','\uFEFFabc']) {
    assert.equal(await invoke(output),false);
    assert.equal(applied,undefined);
    assert.equal(toast,'sourceEdit.invalidOutput');
  }
  assert.ok(await invoke('abc\r\n'));
  assert.equal(applied,undefined);
  for(const mode of ['accept','reject','stale']) {
    let live = true;
    const result = invoke('a🧬c\n',()=>live);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(applied,undefined);
    if(mode==='stale')live=false;
    if(mode==='reject')modal.close();
    else button.onclick();
    assert.equal(await result,mode==='accept');
    assert.equal(applied,mode==='accept'?'a🧬c\n':undefined);
  }
  reversible('abc\n',rewrite.sourceRewrites('abc\n','a🧬c\n'),'a🧬c\n');
  bridge.invoke=async()=>({sha256:'updated'});
  assert.equal(await rewrite.diskMatches(root,'before',()=>true),false);
  assert.equal(await rewrite.diskMatches(root,'updated',()=>false),false);
  assert.equal(await rewrite.diskMatches(root,'updated',()=>true),true);
});
console.log(ok,'doctoral edit groups passed');
