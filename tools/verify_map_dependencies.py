"""Exercise the Win32 RPC in a disposable copy, not the user's document or profile."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil

from hidden_desktop import launch_in_hidden_desktop


DRIVER = r"""<!doctype html><meta charset="utf-8"><script>
const events = [], checks = {}, waiting = new Map();
let id = 0;
chrome.webview.addEventListener('message', ({data}) => {
  if (data.event === 'file.externalChanged') events.push(data.data);
  const p = waiting.get(data.id);
  if (!p) return;
  waiting.delete(data.id);
  if (data.error) p.reject(Error(data.error));
  else p.resolve(data.result);
});
const rpc = (method, params = {}) => new Promise((resolve,reject) => {
  waiting.set(++id, {resolve,reject});
  chrome.webview.postMessage({id,method,params});
});
const wait = ms => new Promise(done => setTimeout(done,ms));
const write = (path,text) => rpc('debug.writeText',{path,text});
(async () => {
  const init = await rpc('app.init');
  if (!init.verifyDir || !init.initialFile || !init.initialFile.endsWith('\\main.tex')) throw Error('Private fixture required');
  const owner = init.initialFile, root = owner.slice(0,-9);
  const tex = root+'\\目录 A\\子.1.tex', bib = root+'\\目录 A\\x.bib', untouched = root+'\\not-indexed.tex';
  const extra = root+'\\x.txt', alien = init.verifyDir+'\\outside.tex', second = root+'\\next.tex';
  const watch = params => rpc('file.watch',params);
  const deps = (paths, path=owner, dependencyRoot=root) => watch({path, dependencyRoot, dependencies:paths});
  const seen = (file,dependent=true) => events.some(e => e.path===file && !!e.dependency===dependent && (!dependent || e.owner===owner));
  const observe = async (...files) => {
    for (let i=0;i<20;i++) { if (files.every(f => seen(...f))) return; await wait(80); }
  };
  try {
    await watch({path:owner});
    checks.invalidRoot=(await deps([tex],owner,root+'\\..')).ok===false;
    checks.bounded=(await deps(Array(193).fill(tex))).ok===false;
    checks.invalidFiles=(await deps([owner,extra,alien,root+'\\..\\outside.tex'])).ok===false;
    await deps([tex,bib,extra,alien,owner]);
    await wait(130);
    await write(untouched,'ignored');
    await write(extra,'ignored');
    await write(alien,'ignored');
    await write(tex,'\\section{Revised}');
    await write(bib,'@misc{x,title={Updated}}');
    await write(owner,'\\input{目录 A/子.1.tex}');
    await observe([tex],[bib],[owner,false]);
    checks.chapter=seen(tex);
    checks.bib=seen(bib);
    checks.primary=seen(owner,false)&&!seen(owner);
    checks.filter=events.every(e=>[owner,tex,bib].includes(e.path));
    await wait(200);
    const at = events.length;
    await deps([tex]);
    await wait(100);
    await write(bib,'@misc{y,title={Retired}}');
    await write(tex,'\\section{Third}');
    await wait(500);
    checks.reconfigured=events.slice(at).some(e=>e.path===tex&&e.dependency)&&events.slice(at).every(e=>e.path!==bib);
    await watch({path:second});
    const changed = events.length;
    await deps([tex],owner);
    await wait(150);
    await write(tex,'\\section{After switch}');
    await write(second,'Next chapter');
    await observe([second,false]);
    checks.staleOwner=seen(second,false)&&events.slice(changed).every(e=>e.path===second);
    await deps([tex],second);
    await deps([],second);
    await wait(110);
    const before=events.length;
    await write(tex,'After clear');
    await write(second,'Still active');
    await wait(460);
    checks.unbound=events.slice(before).some(e=>e.path===second&&!e.dependency)&&events.slice(before).every(e=>e.path!==tex);
    await watch({path:''});
  } catch(e) { checks.failure=String(e); }
  await write(init.verifyDir+'\\events.json', JSON.stringify({checks,events},null,2));
  await rpc('window.close');
})();
</script>"""


UI = r"""// This file is a replacement for *only* the isolated verifySuite entry chunk.
export async function runVerificationSuite(app, dir) {
  const root = dir+'\\research', main = root+'\\main.tex', target = root+'\\目录 A\\子.1.tex';
  if (app.currentFilePath !== main || !app.verifyMode) throw Error('Private fixture required');
  const result = {checks:{}, errors:[]}, checks = result.checks;
  const wait = ms=>new Promise(done=>setTimeout(done,ms));
  const until = async (ready,where) => {
    const end = performance.now() + 11000;
    while (!ready()) {
      if (performance.now()>end) throw Error('Timed out '+where);
      await wait(70);
    }
  };
  let id=-500;
  const call = (method, params={}) => new Promise((resolve,reject)=>{
    const seq=--id;
    const handle = ({data})=>{
      if (data.id!==seq) return;
      chrome.webview.removeEventListener('message', handle);
      if(data.error) reject(Error(data.error));
      else resolve(data.result);
    };
    chrome.webview.addEventListener('message', handle);
    chrome.webview.postMessage({id:seq,method,params});
  });
  const capture = (name, target='editor')=>call('debug.capturePng',{target,path:dir+'\\'+name+'.png'});
  const text = () => document.querySelector('.paper-map')?.textContent ?? '';
  const section = title => '\\section{'+title+'}\\label{sec:coast}\nTemperature records.\n';
  try {
    app.settings.autoCompileMode='manual';
    const source=app.editor.getText();
    const graph=await app.getPaperGraph();
    const node=graph.nodes.find(n=>n.filePath===target && (n.label==='sec:coast' || n.labels?.includes('sec:coast')));
    checks.child=!!node;
    if (!node) throw Error('Child not in graph');
    await app.openPaperMap(node.id,'overview');
    await until(()=>text().includes('Tidal observations'), 'embedded map');
    checks.embedded=true;
    await wait(650);
    await capture('before');
    await call('debug.writeText',{path:target,text:section('Tidal observations revised')});
    await until(()=>text().includes('Tidal observations revised'), 'automatic child refresh');
    checks.embeddedRefresh=true;
    await wait(660);
    await capture('after');
    await app.separatePaperMap(node.id,'overview');
    const peer=app.mapCompanion;
    await until(()=>peer?.state?.revision>0,'independent viewer');
    await wait(600);
    const revision=peer.state.revision;
    await call('debug.writeText',{path:target,text:section('Tidal phase analysis')});
    await until(()=>peer.state?.revision>revision,'detached refresh');
    checks.detachedRefresh=peer.state.revision>revision;
    await wait(700);
    await capture('detached','map');
    const recent=await app.getPaperGraph();
    checks.latest=recent.nodes.some(n=>n.filePath===target && n.title==='Tidal phase analysis');
    await call('window.closeMap');
    await until(()=>!app.mapCompanion&&!app.watchingPaper,'dispose watcher');
    checks.released=true;
    checks.main=app.currentFilePath===main && app.editor.getText()===source && !app.editor.isDirty() && app.openBuffers.length===1;
  } catch (e) {
    result.errors.push(String(e));
    result.text=text().slice(0,500);
    await capture('failed').catch(()=>{});
  } finally {
    await call('debug.writeText',{path:dir+'\\ui.json',text:JSON.stringify(result)});
    await call('window.close');
  }
}"""


def main():
    p = argparse.ArgumentParser()
    p.add_argument('--release', type=Path, default=Path(__file__).resolve().parents[1] / 'release')
    p.add_argument('--out-dir', type=Path, required=True)
    p.add_argument('--map', action='store_true', help='Run through the real Paper Map UI instead of direct RPC checks')
    args = p.parse_args()
    out = args.out_dir.resolve()
    out.mkdir(parents=True, exist_ok=False)
    host = out / 'host'
    dist = host / 'dist'
    dist.mkdir(parents=True)
    exe = host / 'TeXline-v2.exe'
    shutil.copy2(args.release / exe.name, exe)
    shutil.copy2(args.release / 'WebView2Loader.dll', host)
    if args.map:
        shutil.copytree(args.release / 'dist', dist, dirs_exist_ok=True)
        suite, = (dist / 'assets').glob('verifySuite-*.js')
        suite.write_text(UI, encoding='utf-8')
    else:
        (dist / 'index.html').write_text(DRIVER, encoding='utf-8')
    os.environ['TEXLINE_LOCAL_AGENT_FILE'] = str(out / 'test-agent.json')
    fixture = out / 'verify'
    project = fixture / 'research'
    profile = out / 'profile'
    profile.mkdir()
    for name in ('main.tex', 'next.tex', '目录 A/子.1.tex', '目录 A/x.bib', 'not-indexed.tex', 'x.txt'):
        path = project / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text('Anonymous', encoding='utf-8')
    if args.map:
        (project / 'main.tex').write_text(
            '\\documentclass{article}\n\\begin{document}\n\\section{Introduction}\n'
            '\\input{目录 A/子.1.tex}\n\\section{Discussion}\n\\end{document}\n', encoding='utf-8')
        (project / '目录 A/子.1.tex').write_text(
            '\\section{Tidal observations}\\label{sec:coast}\nTemperature records.\n', encoding='utf-8')
    rc = launch_in_hidden_desktop(exe, project / 'main.tex', fixture, profile, host, timeout_s=70)
    result = json.loads((fixture / ('ui.json' if args.map else 'events.json')).read_text(encoding='utf-8-sig'))
    result.update(rc=rc, exeSha256=hashlib.sha256(exe.read_bytes()).hexdigest())
    (out / 'result.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
    print('rc', rc, result['checks'])
    if rc or result.get('errors') or len(result['checks']) != (7 if args.map else 10) or not all(v is True for v in result['checks'].values()):
        raise SystemExit(1)


if __name__ == '__main__':
    main()
