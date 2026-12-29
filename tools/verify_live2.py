"""Deterministic event replay in a disposable real editor, no network. For real Codex use live9_check.py."""
from pathlib import Path
import sys, json, re, os, shutil
from hidden_desktop import launch_in_hidden_desktop

release, out = [Path(s).resolve() for s in sys.argv[1:]]
out.mkdir(parents=True,exist_ok=False)
app, work, profile = (out/s for s in ("app","work","profile"))
for folder in (app,work,profile):folder.mkdir()
os.environ["TEXLINE_LOCAL_AGENT_FILE"]=str(out/"local-agent.json")
for name in ("TeXline-v2.exe","WebView2Loader.dll"):shutil.copyfile(release/name,app/name)
shutil.copytree(release/"dist",app/"dist")
chunk,=(app/"dist/assets").glob("verifySuite-*.js")
js=chunk.read_text("utf8")
hit=re.search(r'async function (\w+)\((\w+),(\w+)\)\{if\(\w+.currentFilePath===\w+\(\w+,"engine-trial.tex"',js)
bridge=re.search(r'(\w+)\.invoke\("debug.writeText"',js)[1]
assert hit and f'{hit[1]} as runVerificationSuite' in js
start=hit.start()+hit[0].index('{')+1
body=Path(__file__).with_suffix(".js").read_text("utf8")
probe="return await (async(app,dir,api)=>{"+body+"})("+",".join([hit[2],hit[3],bridge])+");"
chunk.write_text(js[:start]+probe+js[start:],"utf8")
doc=work/"cycle.tex"
data=br"""\documentclass{article}
\usepackage{amsmath}
\begin{document}

\section{Spectral gap}
Consider the simple random walk on a cycle.
\begin{equation}\label{eq:gap}
  \gamma_n = 1-\cos(2\pi/n).
\end{equation}
The gap decays quadratically.

\end{document}
"""
doc.write_bytes(data)
rc=launch_in_hidden_desktop(app/"TeXline-v2.exe",doc,work,profile,app,timeout_s=80)
assert not rc
result=json.loads((work/"result.json").read_text("utf-8-sig"))
print(result)
assert result.get("ok") and doc.read_bytes()==data
