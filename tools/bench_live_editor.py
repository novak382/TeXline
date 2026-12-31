"""Real, opt-in first-output test. Synthetic document, hidden desktop, no screenshots."""
from bench_live_cli import PROMPT, EXTRA, Memory, sample, REWRITE, SENTENCE
from hidden_desktop import launch_in_hidden_desktop
from pathlib import Path
import argparse, json, os, re, shutil, time

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("release",type=Path)
parser.add_argument("out",type=Path)
parser.add_argument("--steer",action="store_true")
parser.add_argument("--quick",action="store_true")
parser.add_argument("--early",action="store_true",help="Submit immediately, including connection time")
parser.add_argument("--rewrite",action="store_true",help="Polish an explicitly selected synthetic sentence")
parser.add_argument("--compose-ms",type=int,default=0,help="Simulated delay after entering the prompt, included in total elapsed time")
args=parser.parse_args()
if not 0<=args.compose_ms<=30000:parser.error("invalid compose time")
if args.rewrite:
    PROMPT=REWRITE
out=args.out.resolve()
out.mkdir()
app,doc,profile=(out/f for f in ("app","work","profile"))
for d in (app,doc,profile):d.mkdir()
os.environ.update(TEXLINE_LOCAL_AGENT_FILE=str(out/"local-agent.json"),TEXLINE_VERIFY_PID_MEMORY="1")
for name in ("TeXline-v2.exe","WebView2Loader.dll"):
    shutil.copyfile(args.release/name,app/name)
shutil.copytree(args.release/"dist",app/"dist")
chunk,=(app/"dist/assets").glob("verifySuite-*.js")
js=chunk.read_text("utf8")
hit=re.search(r'async function (\w+)\((\w+),(\w+)\)\{if\(\w+.currentFilePath===\w+\(\w+,"engine-trial.tex"',js)
bridge=re.search(r'(\w+)\.invoke\("debug.writeText"',js)[1]
assert hit and f'{hit[1]} as runVerificationSuite' in js
start=hit.start()+hit[0].index('{')+1
body=r"""
const ms={}, start=performance.now(),r={ms,events:0,ok:false},view=app.editor.view;
const stamp=k=>ms[k]??=Math.round((performance.now()-start)*100)/100;
const q=s=>document.querySelector('.live-writing '+s);
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const until=async f=>{while(!f()){if(r.failed||performance.now()-start>140000)throw Error('timeout');await wait(20)}};
let final='',before=app.editor.getText();
const off=api.on('live.event',e=>{
  stamp(e.kind);
  if(e.kind==='delta')r.events++;
  if(e.kind==='usage')r.usage=[e.inputTokens,e.cachedInputTokens,e.outputTokens];
  if(e.kind==='item')final=e.text;
  if(['error','login','unavailable'].includes(e.kind))r.failed=e.request||e.kind;
});
const observer=new MutationObserver(()=>{
  if(ms.dom||!ms.sent)return;
  const node=view.contentDOM.querySelector('.lw-ink');
  if(node?.textContent||app.editor.getText()!==before){
    stamp('dom');r.firstSurface=node?'projection':'commit';
    requestAnimationFrame(()=>requestAnimationFrame(()=>stamp('twoFrames')));
  }
});
observer.observe(view.contentDOM,{subtree:true,childList:true,characterData:true});
try{
  app.settings.autoCompileMode='manual';
  const at=before.indexOf(rewrite?'It is the case':'% here');
  const end=rewrite?before.indexOf('\n',at):at;
  if(at<0||end<at)throw Error('missing sample');
  view.dispatch({selection:{anchor:at,head:end}});
  stamp('open');await app.startWriting({attach:rewrite});stamp('prompt');
  const set=s=>{const el=q('.lw-prompt textarea');el.value=s;el.dispatchEvent(new Event('input',{bubbles:true}))};
  if(quick){
    q('.lw-options').click();
    if(!q('.lw-quick').checked)q('.lw-quick').click();
    q('.lw-options').click();
  }
  stamp('draft');set(promptText);
  if(composeMs)await wait(composeMs);
  await until(()=>(early||ms.ready)&&!q('.lw-send').disabled);
  stamp('sent');q('.lw-send').click();
  if(steer){
    await until(()=>ms.turn);q('.lw-add').click();set(extra);q('.lw-send').click();
  }
  await until(()=>ms.complete&&ms.twoFrames);
  await wait(300);
  r.accepted=!!final&&app.editor.getText()===before.slice(0,at)+final+before.slice(end);
  if(rewrite){
    r.changed=!!final&&before.slice(at,end)!==final;
    r.math=final.includes('$a_n=O(n^{-1})$')&&final.includes('$n>0$');
  }
  if(r.accepted)app.editor.undo();
  r.ok=(!rewrite||r.changed)&&r.accepted&&app.editor.getText()===before&&!!ms.delta&&(!steer||!!ms.steered);
  stamp('settled');await wait(2200);
}catch{r.failed??='probe'}
finally{
  observer.disconnect();off();
  await api.invoke('debug.writeText',{path:dir+'/bench.json',text:JSON.stringify(r)});
  await api.invoke('window.close');
}
"""
values=",".join([hit[2],hit[3],bridge,*map(json.dumps,[PROMPT,EXTRA,args.steer,args.quick,args.early,args.rewrite,args.compose_ms])])
probe="return await (async(app,dir,api,promptText,extra,steer,quick,early,rewrite,composeMs)=>{"+body+"})("+values+");"
chunk.write_text(js[:start]+probe+js[start:],"utf8")
source=br"""\documentclass{article}
\usepackage{amsmath}
\begin{document}
% here
\end{document}
"""
if args.rewrite:
    source=source.replace(b"% here",SENTENCE.encode("ascii"))
f=doc/"notes.tex"
f.write_bytes(source)
def measure(desktop,pid):
    mem=Memory()
    points=[]
    start=time.perf_counter()
    while time.perf_counter()-start<157 and not (doc/"bench.json").exists():
        sample(pid,mem,start,points)
        if not points[-1][3]:break
        time.sleep(.2)
    (out/"samples.json").write_text(json.dumps(points))

rc=launch_in_hidden_desktop(app/"TeXline-v2.exe",f,doc,profile,app,timeout_s=165,probe=measure)
assert rc==0 and source==f.read_bytes()
r=json.loads((doc/"bench.json").read_text("utf-8-sig"))
points=json.loads((out/"samples.json").read_text())
print(r,max(points,key=lambda x:x[1]),points[-1],flush=True)
assert r["ok"] and (not args.rewrite or r["math"])
