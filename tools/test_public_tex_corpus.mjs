// Optional, pinned TeX Live 2023 corpus, independent from synthetic fixtures.
// node tools/test_public_tex_corpus.mjs [--compile] [--edits] [--strict] > report.json
// No network, no package installers, no document scripts, no user project access.
// The manifest lists ALL permitted inputs, including assets. Its manually
// annotated locations have the format kind:line[:label][@relative-file].
// refs / cites use [source line, key, optional relative file]. Distinct groups
// require separately navigable targets even when TeX groups them visually.
// edits use [kind, start line, end line, old value, new value, optional file].
// editable lists start lines that must complete an edit and a full undo/redo.
import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, relative, isAbsolute, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const cases = JSON.parse(readFileSync(new URL('./public_tex_live_2023.json', import.meta.url)));
const compile = process.argv.includes('--compile');
const edits = process.argv.includes('--edits');
const strict = process.argv.includes('--strict');
const win = process.platform === 'win32';
const root = fileURLToPath(new URL('../', import.meta.url));
const sha = bytes => createHash('sha256').update(bytes).digest();
const scratch = mkdtempSync(join(realpathSync(tmpdir()), 'texline-public-tl-'));
const env = { ...process.env, openin_any: 'p', openout_any: 'p', shell_escape: 'f', MKTEXPK: '0', MKTEXFMT: '0' };
for (const key of ['TEXMFHOME', 'TEXMFVAR', 'TEXMFCONFIG', 'TEXMFCACHE']) {
  env[key] = join(scratch, key);
  mkdirSync(env[key]);
}
for (const key of ['TEXINPUTS', 'BIBINPUTS', 'BSTINPUTS', 'TEXMFOUTPUT']) delete env[key];

const corpus = [];
const inside = (parent, file) => {
  const path = relative(parent, file);
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep);
};
function readCorpus(doc, entry) {
  const dir = dirname(join(doc, entry.root));
  const files = new Map();
  const hash = createHash('sha256');
  for (const name of [basename(entry.root), ...(entry.assets || [])]) {
    const path = realpathSync(join(dir, name));
    if (!inside(doc, path)) throw Error('File outside the installed documentation tree');
    const bytes = readFileSync(path);
    hash.update(name).update(sha(bytes));
    files.set(name, bytes);
  }
  if (hash.digest('hex') !== entry.sha256) throw Error('Different edition or modified inputs');
  return files;
}

async function loadApp() {
  // Keep the real project walk, label/aux parser and graph loader. Replace only
  // native I/O and translations. Every file access must hit the in-memory copy.
  const result = await build({
    stdin: { contents: [
      "export {analyzeArticleStructure} from './src/features/article/articleManager';",
      "export {loadPaperGraph} from './src/features/paperMap/load';",
      "export {parseAuxLabels} from './src/pdf/pointToCite';",
      ...(edits ? ['table','formula','figure'].map(name => "export * from './src/features/visual/"+name+"Source';") : []),
    ].join('\n'), resolveDir: root },
    plugins: [{ name: 'offline', setup(builder) {
      builder.onResolve({ filter: /\/(nativeBridge|ui\/i18n)$/ }, () => ({ path: 'stub', namespace: 'offline' }));
      builder.onLoad({ filter: /.*/, namespace: 'offline' }, () => ({ contents:
        "export const bridge={isNative:false,invoke:async()=>{throw Error('Offline')}};export const getCurrentLang=()=>'en';export const t=key=>key;export const tr=(lang,key)=>key;" }));
    } }],
    bundle: true, write: false, platform: 'node', format: 'esm', target: 'node22',
  });
  return import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'));
}

// Isolated source-model and CodeMirror transaction checks. The applications of
// the changes below exist only in memory. The original TeX engines always see
// the unmodified package files. These checks do not drive a WebView.
async function checkEdits(app, entry, files, result, test) {
  const { EditorState } = await import('@codemirror/state');
  const { history, undo, redo } = await import('@codemirror/commands');
  result.edits = [];
  for (const [kind,start,end,before,after,name=basename(entry.root)] of entry.edits) {
    const full = files.get(name).toString('utf8');
    const lines = full.split('\n');
    const source = lines.slice(start-1,end).join('\n');
    const first = source.indexOf('\\begin{'), close = source.lastIndexOf('\\end{');
    const raw = source.slice(first,source.indexOf('}',close)+1);
    const where = name + ':' + start;
    test(first >= 0 && close > first && !!raw && (!before || raw.indexOf(before) >= 0 && raw.indexOf(before) === raw.lastIndexOf(before)), where + ' anchor');
    const record = { kind, where, start, mode:'readonly' };
    result.edits.push(record);
    let noop, patched, expected;
    if (kind === 'table') {
      const m = app.parseTableSource(raw);
      record.mode = m.mode;
      noop = app.patchTableSource(m,[])?.latex;
      const from = raw.indexOf(before), edit = {from,to:from+before.length,insert:after};
      const plan = app.patchTableSource(m,[edit]);
      if (!app.canEditTable(m)) test(!plan,where+' readonly write');
      else {
        test(plan?.changes.length === 1,where+' missing table edit');
        patched = plan?.latex;
      }
    } else if (kind === 'formula') {
      const m = app.parseExistingFormulaEnv(raw);
      if (!m) {record.mode='source'; continue;}
      noop = app.planFormula(m.env,m.rows,false)?.latex;
      const rows = m.rows.map(row => row.map(value => value.replace(before,after)));
      const plan = app.planFormula(m.env,rows,false,m.rows);
      if (plan) {
        record.mode = 'limited';
        test(plan.changes.length===1,where+' formula edit');
        patched = plan.latex;
      }
    } else {
      const m = app.parseExistingFigureEnv(raw);
      noop = app.buildMultiFigureLatex(m);
      if (!m.readOnly && m.mainCaption) {
        record.mode = 'limited';
        const next = m.mainCaption+' 2';
        patched = app.buildMultiFigureLatex({...m, mainCaption:next});
        const caption = '\\caption{'+m.mainCaption+'}';
        expected = raw.replace(caption,'\\caption{'+next+'}');
        test(expected !== raw,where+' caption location');
      }
    }
    test(noop===raw,where+' noop');
    record.noop = noop===raw;
    if (patched === undefined) continue;
    expected ??= raw.replace(before,after);
    test(patched===expected && expected!==raw,where+' unexpected source change');
    // AMS repeats a real cases block verbatim in its example. Use the exact
    // annotated source position, never a substring search for the object.
    const offset = lines.slice(0,start-1).reduce((n,line)=>n+line.length+1,0)+first;
    const next = full.slice(0,offset)+expected+full.slice(offset+raw.length);
    test(full.slice(offset,offset+raw.length)===raw,where+' source target');
    const separator=full.includes('\r\n')?'\r\n':'\n';
    let state=EditorState.create({doc:full,extensions:[history(),EditorState.lineSeparator.of(separator)]});
    const dispatch=tr=>{state=tr.state;};
    const from = state.doc.line(start).from+first;
    const to = from+raw.split(separator).join('\n').length;
    dispatch(state.update({changes:{from,to,insert:patched}}));
    test(state.sliceDoc()===next,where+' document');
    const restored=undo({state,dispatch}) && Buffer.from(state.sliceDoc()).equals(files.get(name));
    const reapplied=redo({state,dispatch}) && state.sliceDoc()===next;
    test(restored && reapplied,where+' undo/redo');
    record.roundtrip=restored && reapplied && patched===expected;
  }
  for (const line of entry.editable) {
    test(result.edits.some(r => r.start === line && r.roundtrip), 'required edit lost at ' + line);
  }
}

async function inspect(app, entry, files, aux, result) {
  const path = name => '/public/' + entry.id + '/' + (name || basename(entry.root));
  const sources = new Map([...files].filter(([name]) => /\.(?:tex|bib)$/i.test(name))
    .map(([name, bytes]) => [path(name), bytes.toString(entry.encoding || 'utf8')]));
  const rootPath = path(), read = name => sources.get(name);
  const article = await app.analyzeArticleStructure(rootPath, read(rootPath), async name => read(name) ?? null, {transient:true});
  const graph = await app.loadPaperGraph({ rootPath, active: rootPath, lang: 'en',
    current: () => true, cached: read, readBuffer: () => undefined, aux: app.parseAuxLabels(aux) });
  result.nodes = graph.nodes.length;
  result.edges = graph.edges.length;
  result.truncated = graph.truncated;
  result.unresolved = graph.unresolved.map(r => [r.line, r.key, r.reason]);
  result.coverage = graph.coverage?.issues;
  result.files = article.files.length;
  const test = (value, id) => {
    result.checks++;
    if (!value) result.failures.push(id);
  };
  const expected = [...sources.keys()].filter(name => name.endsWith('.tex'));
  if (edits && entry.edits) await checkEdits(app, entry, files, result, test);
  test(!graph.truncated, 'incomplete graph');
  test(!graph.unresolved.length, 'unresolved references');
  test(article.files.length === expected.length, 'wrong number of source files');
  for (const name of expected) {
    test(article.files.includes(name), 'outline missing ' + name);
    if (graph.coverage) test(graph.coverage.files.includes(name), 'coverage missing ' + name);
  }
  const ids = new Map(graph.nodes.map(n => [n.id, n]));
  const find = key => graph.nodes.filter(n => n.labels?.includes(key));
  const at = (name, line) => read(path(name))?.split('\n')[line - 1];
  result.points = [];
  for (const marker of entry.points) {
    const [head, file] = marker.split('@');
    const [kind, index, ...tail] = head.split(':');
    const label = tail.join(':'), line = Number(index);
    const raw = at(file, line);
    test(raw && (!label || raw.includes(label)), 'manual annotation disagrees with file ' + marker);
    const matches = (label ? find(label) : graph.nodes).filter(n => n.kind === kind && n.filePath === path(file)
      && (label ? n.startLine <= line && n.endLine >= line : n.startLine === line));
    test(matches.length === 1, marker + ' got ' + (label ? find(label).map(n => n.kind + ':' + n.startLine).join(',') : matches.length));
    const n = matches[0];
    const location = n?.labelSites?.find(a => a.key === label);
    if (location) test(location.line === line, 'label position ' + marker);
    result.points.push([marker, n?.startLine, n?.endLine, location?.number ?? n?.number, location?.page ?? n?.page]);
  }
  for (const keys of entry.distinct || []) {
    const targets = keys.map(key => find(key)[0]?.id);
    test(targets.every(Boolean) && new Set(targets).size === keys.length, 'merged or missing ' + keys.join('/'));
  }
  for (const [kind, links] of [['ref', entry.refs], ['cite', entry.cites]]) {
    for (const [line, key, file] of links || []) {
      test(at(file, line)?.includes(key), 'incorrect source anchor ' + line + ' ' + key);
      const found = graph.edges.some(e => {
        if (e.kind !== kind || e.origin !== 'explicit' || e.filePath !== path(file) || e.line !== line || e.key !== key) return false;
        const n = ids.get(e.to);
        return kind === 'cite' ? n?.key === key : n?.labels?.includes(key);
      });
      test(found, kind + ' at ' + (file || '') + ':' + line + ' → ' + key);
    }
  }
  for (const line of entry.forbid || []) {
    test(![...graph.edges, ...graph.unresolved].some(e => e.filePath === rootPath && e.line === line && e.kind !== 'contains'), 'verbatim link at ' + line);
  }
  if (edits) {
    // A synthetic unsaved external rewrite of one annotated definition. Its
    // now-dangling reference must not keep pointing at a cached target.
    for (const [line, key, refFile] of entry.refs || []) {
      const point = entry.points.find(p => p.split('@')[0].endsWith(':' + key));
      if (!point) continue;
      const [head, file] = point.split('@');
      const active = path(file), lines = read(active).split('\n');
      const index = Number(head.split(':')[1])-1;
      const literal = '\\label{' + key + '}';
      if (!lines[index].includes(literal)) continue;
      const next = 'tltest:' + key;
      lines[index] = lines[index].replace(literal,'\\label{' + next + '}');
      const draft = lines.join('\n');
      const reload = readBuffer => app.loadPaperGraph({rootPath, active, lang:'en', current:()=>true, cached:read, readBuffer});
      const changed = await reload(name=>name===active ? draft : undefined);
      const atRef = e => e.filePath===path(refFile) && e.line===line && e.key===key;
      test(changed.nodes.some(n=>n.filePath===active && n.labels?.includes(next)), 'draft label missing');
      test(!changed.edges.some(atRef) && changed.unresolved.some(atRef), 'stale edge ' + key);
      const restored = await reload(()=>undefined);
      test(!restored.nodes.some(n=>n.labels?.includes(next)) && restored.edges.some(atRef), 'reload failed ' + key);
      result.draft = {active, line:index+1, key};
      break;
    }
  }
  // An independent check for simple numbers and pages in real TeX output.
  // Do not use the product aux parser to populate the expected side.
  result.auxMatches = 0;
  for (const raw of aux) {
    for (const [, key, number, page] of raw.matchAll(/^\\newlabel\{([^{}]+)\}\{\{([.\dA-Za-z-]+)\}\{([.\dA-Za-z-]+)\}/gm)) {
      if (!entry.points.some(point => point.split('@')[0].endsWith(':' + key))) continue;
      const n = find(key)[0];
      const site = n?.labelSites?.find(a => a.key === key);
      test((site?.number ?? n?.number) === number && (site?.page ?? n?.page) === page,
        'aux mismatch ' + key + ' expected ' + number + ' p.' + page);
      result.auxMatches++;
    }
  }
}

function runTeX(bin, entry, files, result) {
  if (!/^[a-z0-9-]+$/.test(entry.id) || !['pdflatex','xelatex'].includes(entry.tex)) throw Error('Unsupported corpus engine');
  const dir = join(scratch, entry.id);
  mkdirSync(dir);
  const main = basename(entry.root);
  const stem = main.slice(0, -4);
  for (const [name, data] of files) {
    const path = join(dir, name);
    if (!inside(dir, path)) throw Error('Unexpected asset path');
    mkdirSync(dirname(path), {recursive: true});
    writeFileSync(path, data, {flag:'wx'});
  }
  function invoke(exec, args) {
    const t0=performance.now();
    console.error(entry.id + ' ' + exec);
    const proc = spawnSync(bin(exec), args, {env, cwd:dir, windowsHide:true, encoding:'utf8', timeout:120000, maxBuffer:4*1024*1024});
    const output = proc.stdout || '';
    result.runs.push({
      exec, exit:proc.status, error:proc.error?.code, elapsedMs:Math.round(performance.now()-t0),
      pages:output.match(/Output written on [\s\S]*?\((\d+) pages?/)?.[1],
      issues:(output+'\n'+(proc.stderr||'')).split('\n').filter(l => /^! |\.tex:\d+:|\.(?:sty|cls):\d+:|^I couldn't open|^I'm skipping|fatal error/i.test(l)).slice(0,4),
      warnings:output.split('\n').filter(l => /warning:|Warning--/i.test(l)).length,
      unresolved:/undefined (?:references|citations)|Citation .+undefined|Please \(re\)run Biber/i.test(output),
      diagnostic:proc.status===0 ? undefined : (output+'\n'+(proc.stderr || '')).trim().split(/\r?\n/).slice(-8),
    });
    return proc.status === 0;
  }
  result.runs = [];
  for (let pass=1; pass <= (entry.passes || (entry.bibtex ? 3 : 2)); pass++) {
    if (!invoke(entry.tex, ['-no-shell-escape','-interaction=nonstopmode','-file-line-error','-halt-on-error','-synctex=1',main])) break;
    if (pass === 1 && entry.bibtex && !invoke('bibtex',[stem])) break;
  }
  for (const [name, bytes] of files) {
    if (!readFileSync(join(dir,name)).equals(bytes)) throw Error('TeX changed an input file ' + name);
  }
  result.inputBytesUnchanged = true;
  const pdf = join(dir, stem+'.pdf');
  result.pdf = existsSync(pdf) && readFileSync(pdf).subarray(0,5).toString() === '%PDF-';
  result.synctex = existsSync(join(dir,stem+'.synctex.gz'));
  result.compiled = result.pdf && result.synctex && result.runs.every(s => s.exit === 0);
  if (!result.compiled) return [];
  return [...files.keys()].filter(name=>name.endsWith('.tex')).map(name=>join(dir,name.slice(0,-4)+'.aux'))
    .filter(existsSync).map(file=>readFileSync(file,'utf8'));
}

try {
  const probe = spawnSync('kpsewhich', ['-var-value=TEXMFDIST'], {cwd:scratch,env,windowsHide:true,encoding:'utf8',timeout:15000});
  if (probe.status !== 0) {
    console.log(JSON.stringify({status:'NOT_RUN', reason:'TeX Live unavailable'}));
    if (strict) process.exitCode = 1;
  } else {
    const dist = realpathSync(probe.stdout.trim());
    const doc = realpathSync(join(dist,'doc'));
    const bin = exe => win ? join(dirname(dist),'bin','windows',exe+'.exe') : exe;
    const app = await loadApp();
    for (const entry of cases) {
      const result = {id:entry.id,root:entry.root,license:entry.license,checks:0,failures:[]};
      corpus.push(result);
      let files;
      try { files=readCorpus(doc,entry); }
      catch (e) { result.skip = e.code || e.message; continue; }
      try {
        result.digest=entry.sha256;
        if (entry.paperPDF) {
          const path=realpathSync(join(doc,entry.root.replace(/\.tex$/,'.pdf')));
          if (!inside(doc,path)) throw Error('Invalid PDF path');
          const first=spawnSync(bin('pdftotext'),['-f','1','-l','1','-layout',path,'-'],{cwd:scratch,env,windowsHide:true,encoding:'utf8',timeout:20000});
          result.originalPDF=first.status===0 && entry.paperPDF.every(token=>first.stdout.includes(token));
          if (!result.originalPDF) result.failures.push('publication header unavailable');
        }
        let aux=[];
        if (compile && entry.tex) aux=runTeX(bin,entry,files,result);
        else result.compileSkip=entry.skip || 'Use --compile to run the original engines';
        await inspect(app,entry,files,aux,result);
      } catch (e) {result.failures.push(String(e).slice(0,300));}
    }
    const count=predicate=>corpus.filter(predicate).length;
    const actions=corpus.flatMap(r=>r.edits||[]);
    const summary={doc,cases:corpus.length,skipped:count(r=>r.skip),failed:count(r=>r.failures.length),
      files:corpus.reduce((n,r)=>n+(r.files||0),0),edits:actions.length,noops:actions.filter(a=>a.noop).length,
      roundtrips:actions.filter(a=>a.roundtrip).length,
      checked:corpus.reduce((n,r)=>n+r.checks,0),compiled:count(r=>r.compiled),compileFailed:count(r=>r.compiled===false),
      aux:corpus.reduce((n,r)=>n+(r.auxMatches||0),0)};
    console.log(JSON.stringify({summary,corpus},null,2));
    if (summary.failed || summary.compileFailed || (strict && summary.skipped)) process.exitCode=1;
  }
} finally {
  const parent = realpathSync(tmpdir());
  if (dirname(scratch) === parent && basename(scratch).startsWith('texline-public-tl-') && realpathSync(scratch) === scratch)
    rmSync(scratch,{recursive:true,force:true});
}
