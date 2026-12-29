"""Exercise the real editor and a real, synthetic, ephemeral Codex session on a hidden desktop."""
from pathlib import Path
import json,re,sys,shutil,tempfile,os,time
from hidden_desktop import launch_in_hidden_desktop
from verify_performance import Memory
base=Path(sys.argv[1]).resolve()
root=Path(__file__).resolve().parents[1]
app=Path(tempfile.mkdtemp(dir=base,prefix='writing-'))
print(app.name,flush=True)
doc=app/'work';doc.mkdir()
profile=app/'profile';profile.mkdir()
os.environ.update(TEXLINE_LOCAL_AGENT_FILE=str(app/'local-agent.json'),TEXLINE_VERIFY_PID_MEMORY='1')
shutil.copytree(Path(sys.argv[2]) if len(sys.argv)>2 else root/'release',app/'app')
chunk,=(app/'app/dist/assets').glob('verifySuite-*.js')
js=chunk.read_text('utf8')
m=re.search(r'async function (\w+)\((\w+),(\w+)\)\{if\(\w+.currentFilePath===\w+\(\w+,"engine-trial.tex"',js)
bridge=re.search(r'(\w+)\.invoke\("debug.writeText"',js)[1]
assert m and f'{m[1]} as runVerificationSuite' in js
start=m.start()+m[0].index('{')+1
injected=r'''
 return await (async(app,dir,api)=>{
 const result={deltas:0,frames:[],visibleLengths:[],kinds:[],start:Date.now()};
 const wait=ms=>new Promise(r=>setTimeout(r,ms));
 const until=async(check,ms=90000)=>{const t=Date.now();while(!check()){await wait(75);if(Date.now()-t>ms)throw Error('timeout')}};
 const el=q=>document.querySelector('.live-writing '+q);
 // Exercise the explicit reconnect button once on a failed account read.
 // A failed or interrupted turn must never be sent again by this test.
 async function waitReady(){
  for(let i=0;i<2;i++){
   await until(()=>!el('.lw-send').disabled||!el('.lw-retry').hidden);
   if(!el('.lw-send').disabled)return;
   const last=result.kinds.at(-1);
   if(i||!last||last[1]!=='account/read')throw Error('not ready: '+JSON.stringify(last));
   const draft=el('.lw-prompt textarea').value;
   result.reconnects=(result.reconnects||0)+1;
   el('.lw-retry').click();
   if(el('.lw-prompt textarea').value!==draft)throw Error('lost prompt');
  }
 }
 const capture=async name=>api.invoke('debug.capturePng',{path:dir+'/'+name+'.png',target:'editor'});
 let finished=false,recording=false,finalText='';
 async function record(){
  if(recording)return;recording=true;
  while(!finished&&result.frames.length<75){
   const id=result.frames.length;result.frames.push([Date.now(),document.querySelector('.lw-ink')?.textContent?.length||0]);
   await capture('frame'+id);await wait(65);
  }
 }
 api.on('live.event',e=>{
   if(e.kind==='delta'){if(!result.deltas)result.first=Date.now();result.deltas++;void record();}
   else if(e.kind==='list')result.count=e.rows.length;
   else result.kinds.push([e.kind,e.request,e.status]);
   if(e.kind==='item')finalText=e.text;
   if(e.kind==='delta'&&!finished&&app.editor.getText()!==expected)result.earlyWrite=true;
 });
 const original=app.editor.getText();
 let expected=original;
 const view=app.editor.view;
 const observer=new MutationObserver(()=>{
   const caret=view.contentDOM.querySelector('.lw-caret');
   if(!caret||finished||result.visibleLengths.length>=250)return;
   const n=caret.parentElement.textContent.length;
   if(result.visibleLengths.at(-1)!==n)result.visibleLengths.push(n);
 });
 observer.observe(view.contentDOM,{subtree:true,childList:true,characterData:true});
 try{
  const at=original.indexOf('% here');
  app.editor.view.dispatch({selection:{anchor:at}});
  await app.startWriting();
  const input=el('.lw-prompt textarea');
  if(!input||el('.lw-manual').checked)throw Error('automatic default');
  const set=s=>{input.value=s;input.dispatchEvent(new Event('input',{bubbles:true}));};
  set('Derive the finite geometric sum in LaTeX, using a short paragraph followed by six lines of aligned equations. No Markdown or tools.');
  await waitReady();
  if(!el('.lw-top').hidden||input.closest('.live-writing').offsetHeight>55)throw Error('prompt layout');
  await capture('prompt');
  if(el('.lw-send').disabled)throw Error('login');
  result.sent=Date.now();el('.lw-send').click();
  await until(()=>result.kinds.some(k=>k[0]==='turn'||k[0]==='error'));
  if(result.kinds.some(k=>k[0]==='turn')){
    el('.lw-add').click();
    set('Use the variable r for the ratio.');el('.lw-send').click();
    // A local author continues typing above the target, with the caret
    // at the end of that edit. Only the synthetic prompt is sent.
    const prefix='% local note\n';
    view.dispatch({changes:{from:0,insert:prefix},selection:{anchor:prefix.length},userEvent:'input.type'});
    view.focus();
    expected=prefix+original;
    if(!app.writing||!el('.lw-stop'))throw Error('lost concurrent edit');
  }
  await until(()=>result.kinds.some(k=>['complete','error'].includes(k[0])),125000);
  await wait(500);finished=true;
  if(!result.deltas||!finalText||el('.lw-keep'))throw Error('automatic insertion');
  const value=finalText;
  result.untouched=!result.earlyWrite;
  const position=expected.indexOf('% here');
  result.accepted=app.editor.getText()===expected.slice(0,position)+value+expected.slice(position);
  result.preserved=view.state.selection.main.head===expected.length-original.length;
  await capture('accepted');
  app.editor.undo();await wait(300);
  result.undo=expected===app.editor.getText();
  if(expected!==original)app.editor.undo();
  result.localUndo=original===app.editor.getText();
  await capture('undo');
  if(!result.untouched||!result.accepted||!result.undo||!result.localUndo||!result.preserved)throw Error('fidelity');
  result.released=!app.writing;
  await app.startWriting();
  el('.lw-options').click();
  if(el('.lw-top').hidden)throw Error('options');
  el('.lw-manual').click();
  el('.lw-x').click();
  await app.startWriting();
  if(!el('.lw-manual').checked)throw Error('manual preference');
  const next=el('.lw-prompt textarea');
  next.value='Write a short proof by induction in LaTeX only. No tools.';
  next.dispatchEvent(new Event('input',{bubbles:true}));
  await waitReady();
  el('.lw-send').click();
  await until(()=>result.kinds.filter(k=>k[0]==='turn').length===2);
  el('.lw-stop').click();
  await until(()=>result.kinds.some(k=>k[0]==='complete'&&k[2]==='interrupted'),10000);
  await wait(200);await capture('stopped');
  el('.lw-x').click();
  result.cancel=original===app.editor.getText()&&!app.writing;
  const a=original.indexOf('S_n'),b=original.indexOf('% here');
  app.editor.view.dispatch({selection:{anchor:a,head:b}});
  await app.startWriting();
  const manual=el('.lw-prompt textarea');
  manual.value='Write only LaTeX for the sum of the first n terms of a geometric progression using S_n and r, followed by the closing display delimiter. No tools.';
  manual.dispatchEvent(new Event('input',{bubbles:true}));
  await waitReady();
  el('.lw-send').click();
  await until(()=>result.kinds.filter(k=>k[0]==='complete').length===3);
  await wait(400);
  result.inline=!!document.querySelector('.cm-content .lw-ink')&&el('.lw-output').hidden&&app.editor.getText()===original;
  await capture('in-place');
  el('.lw-reject').click();await wait(150);
  result.reject=original===app.editor.getText()&&!document.querySelector('.lw-ink');
  view.dispatch({selection:{anchor:a,head:b}});
  await app.startWriting();
  view.dispatch({changes:{from:a+1,insert:'X'},userEvent:'input.type'});
  await wait(100);
  result.conflict=!app.writing&&!el('.lw-prompt')&&app.editor.getText()===original.slice(0,a+1)+'X'+original.slice(a+1);
  app.editor.undo();
  result.ok=result.cancel&&result.released&&result.inline&&result.reject&&result.conflict&&app.editor.getText()===original;
 }catch(e){result.failure=String(e).slice(0,140);await capture('failure')}
 finally{finished=true;observer.disconnect();await api.invoke('debug.writeText',{path:dir+'/result.json',text:JSON.stringify(result)});await api.invoke('window.close')}
 })(APP,DIR,API);
'''.replace('APP',m[2]).replace('DIR',m[3]).replace('API',bridge)
chunk.write_text(js[:start]+injected+js[start:],'utf8')
f=doc/'notes.tex'
source=br"""\documentclass{article}
\usepackage{amsmath}
\begin{document}

\section{Geometric progressions}

For $r \ne 1$, consider the partial sum
\[
  S_n = 1+r+\cdots+r^{n-1}.
\]

% here

\end{document}
"""
f.write_bytes(source)
def probe(d,pid):
    mem=Memory();samples=[]
    t=time.monotonic()
    while time.monotonic()-t<190:
        a=mem.sample(pid)
        if not a.get('processes') or (doc/'result.json').exists():break
        samples.append([time.time(),a['privateMiB'],a['workingSetMiB'],len(a['processes'])])
        time.sleep(.27)
    (app/'samples.json').write_text(json.dumps(samples))
rc=launch_in_hidden_desktop(app/'app/TeXline-v2.exe',f,doc,profile,app/'app',timeout_s=220,probe=probe)
assert rc==0 and source==f.read_bytes()
data=json.loads((doc/'result.json').read_text('utf-8-sig'))
print({k:v for k,v in data.items() if k!='frames'})
assert data.get('ok')
