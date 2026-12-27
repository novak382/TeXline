"""Native compilation regression tests using a disposable WebView2 RPC harness.

The executable is unmodified. The small test driver replaces the editor frontend
in a private copy so we can edit a synthetic input exactly at the pass boundary.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess

from hidden_desktop import launch_in_hidden_desktop


DRIVER = r"""<!doctype html><meta charset="utf-8"><script>
const host = chrome.webview;
let seq = 0, changed = null;
const pending = new Map();
function rpc(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, {resolve, reject});
    host.postMessage({id, method, params});
  });
}
let init;
const write = (path, text) => rpc('debug.writeText', {path, text});
host.addEventListener('message', async ({data}) => {
  if (pending.has(data.id)) {
    const p = pending.get(data.id);
    pending.delete(data.id);
    return data.error ? p.reject(Error(data.error)) : p.resolve(data.result);
  }
  if (data.event === 'compile.phase' && data.data.pass === 1 && !changed && replacement)
    changed = write(init.initialFile, replacement);
  if (data.event === 'compile.done') await finish(data.data);
});
async function finish(result) {
  await changed;
  await write(init.verifyDir + '\\native.json', JSON.stringify(result));
  await rpc('window.close');
}
const replacement = __CHANGE__;
(async () => {
  init = await rpc('app.init');
  if (!init.verifyDir || !init.initialFile) throw Error('Not a test window');
  if (init.initialFile.endsWith('\\slides.tex')) {
    const prepare = () => rpc('tex.preview.prepare', {generation:1, filePath:init.initialFile,
      engine:'xelatex', preamble:'\\documentclass{ctexbeamer}\n', slides:true, liveSlide:true});
    const first = await prepare();
    const second = await prepare();
    await write(init.initialFile.replace(/slides\.tex$/, '.texline-cache\\slides.aux'), '\\newlabel{eq:a}{{2}{8}}\n');
    const modified = await prepare();
    await rpc('tex.preview.release');
    return finish({first, second, modified});
  }
  await rpc('tex.compile', {filePath:init.initialFile, engine:'pdflatex',
    isolateCache:__ISO__, includeSynctex:true, writeBack:true});
})().catch(error => finish({error:String(error)}));
</script>"""


def paper(body):
    return r"\documentclass{article}" + "\n" + r"\begin{document}" + "\n" + body + "\n" + r"\end{document}" + "\n"


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--release", type=Path, default=Path(__file__).resolve().parents[1] / "release")
    p.add_argument("--out-dir", type=Path, required=True)
    p.add_argument("--biber", action="store_true", help="Include a biblatex/Biber compilation")
    args = p.parse_args()
    root = args.out_dir.resolve()
    root.mkdir(parents=True, exist_ok=False)
    app = root / "app"
    dist = app / "dist"
    dist.mkdir(parents=True)
    for name in ("TeXline-v2.exe", "WebView2Loader.dll"):
        shutil.copy2(args.release / name, app / name)
    exe = app / "TeXline-v2.exe"
    os.environ["TEXLINE_LOCAL_AGENT_FILE"] = str(root / "local-agent.json")
    report = {"exeSha256": hashlib.sha256(exe.read_bytes()).hexdigest(), "builds": {}, "checks": {}}
    checks = report["checks"]

    def launch(name, path, replacement="", isolated=False):
        out = root / name
        out.mkdir()
        profile = out / "user"
        profile.mkdir()
        html = DRIVER.replace("__CHANGE__", json.dumps(replacement)).replace("__ISO__", json.dumps(isolated))
        (dist / "index.html").write_text(html, encoding="utf-8")
        rc = launch_in_hidden_desktop(exe, path, out, profile, app, timeout_s=90)
        result = json.loads((out / "native.json").read_text(encoding="utf-8-sig"))
        checks[name + "_host"] = rc == 0 and "error" not in result
        report["builds"][name] = result if name == "slideAux" else {key: result.get(key) for key in
                                   ("ok", "wroteBack", "passes", "exitCode", "durationMs", "diagnostics", "bibTool")}
        print(name, rc, result.get("ok"), result.get("durationMs"), flush=True)
        return result

    def write(path, text):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf-8", newline="")
        return path

    work = root / "slide-input"
    path = write(work / "slides.tex", r"\documentclass{ctexbeamer}\begin{document}\end{document}")
    write(work / ".texline-cache/slides.aux", "\\newlabel{eq:a}{{1}{7}}\n")
    result = launch("slideAux", path)
    checks["slidePrepared"] = all(result[k]["ok"] and result[k]["liveSlide"]
                                   for k in ("first", "second", "modified"))
    checks["unchangedSlide"] = result["first"]["preambleHash"] == result["second"]["preambleHash"]
    checks["modifiedSlide"] = result["modified"]["preambleHash"] != result["second"]["preambleHash"]
    work = root / "parts"
    path = write(work / "main.tex", r"""\documentclass{article}
\usepackage{import,subfiles}
\begin{document}
\includefrom{front/}{intro}
\subincludefrom{middle/}{stats.tex}
\subfileinclude{end/notes}
\end{document}
""")
    write(work / "front/intro.tex", "FrontMarker")
    write(work / "middle/stats.tex", "MiddleMarker")
    write(work / "end/notes.tex", r"\documentclass[../main.tex]{subfiles}\begin{document}EndMarker\end{document}")
    result = launch("imported", path)
    checks["imported"] = result["ok"] and result["wroteBack"]
    pdf = work / "main.pdf"
    words = subprocess.check_output(["pdftotext", "-enc", "UTF-8", str(pdf), "-"],
                                    timeout=30) if pdf.is_file() else b""
    checks["importedText"] = all(word in words for word in (b"FrontMarker", b"MiddleMarker", b"EndMarker"))
    for isolate in (False, True):
        name = "isolated" if isolate else "ordinary"
        work = root / ("project-" + name)
        source = paper(r"""\include{chapters/stats/part.a}
\include
  {chapters/body/method}
% \include{do-not-create/test}
\verb|\include{example-only/test}|
\begin{verbatim}
\include{literal-only/test}
\end{verbatim}
See \ref{sec:one} and \ref{sec:two}.""")
        path = write(work / "main.tex", source)
        write(work / "chapters/stats/part.a.tex", r"\section{Results}\label{sec:one}SampleOne")
        write(work / "chapters/body/method.tex", r"\section{Methods}\label{sec:two}SampleTwo")
        literal = ("do-not-create", "example-only", "literal-only")
        for folder in literal:
            write(work / folder / "test.tex", "never compiled")
        result = launch(name, path, isolated=isolate)
        cache = Path(result["cacheDir"])
        checks[name + "_generated"] = result["ok"] and result["wroteBack"]
        checks[name + "_aux"] = all((cache / (part + ".aux")).is_file()
                                     for part in ("chapters/stats/part.a", "chapters/body/method"))
        checks[name + "_clean"] = not any((cache / name).exists() for name in literal)
        checks[name + "_source"] = path.read_bytes() == source.encode()
        pdf = work / "main.pdf"
        words = subprocess.check_output(["pdftotext", "-enc", "UTF-8", str(pdf), "-"],
                                        timeout=30) if pdf.is_file() else b""
        checks[name + "_pdf"] = b"SampleOne" in words and b"SampleTwo" in words and b"??" not in words

    work = root / "revision"
    path = write(work / "paper.tex", paper("BeforeEdit"))
    pdf = write(work / "paper.pdf", "previous publication")
    updated = paper("AfterEdit")
    result = launch("raced", path, updated)
    checks["externalEdit"] = path.read_bytes() == updated.encode()
    checks["staleRejected"] = not result["ok"] and not result["pdfPath"] and not result["wroteBack"]
    checks["priorRetained"] = pdf.read_bytes() == b"previous publication"
    built = Path(result["cacheDir"]) / "paper.built-source.tex"
    checks["invalidSnapshotRejected"] = not built.exists()
    result = launch("retry", path)
    checks["freshRetry"] = result["ok"] and result["wroteBack"] and built.is_file() and built.read_bytes() == updated.encode()

    work = root / "references"
    path = write(work / "paper.tex", paper(r"\cite{article}\bibliographystyle{plain}\bibliography{refs}"))
    bib = write(work / "refs.bib", "@article{article,author={Smith},title={Alpha},journal={Sample},year={2020}}\n")
    result = launch("firstBib", path)
    bbl = Path(result["cacheDir"]) / "paper.bbl"
    checks["initialBib"] = result["ok"] and bbl.is_file() and b"Alpha" in bbl.read_bytes()
    st = bib.stat()
    bib.write_bytes(bib.read_bytes().replace(b"Alpha", b"Bravo"))
    os.utime(bib, ns=(st.st_atime_ns, st.st_mtime_ns))
    result = launch("updatedBib", path)
    checks["sameMetadata"] = bib.stat().st_mtime_ns == st.st_mtime_ns and bib.stat().st_size == st.st_size
    checks["bibReran"] = result["ok"] and result["bibTool"] == "bibtex" and bbl.is_file() and b"Bravo" in bbl.read_bytes()
    result = launch("noOpBib", path)
    checks["unchangedBib"] = result["ok"] and not result["bibTool"]
    prior = path.with_suffix(".pdf").read_bytes()
    previous_bib = bib.read_bytes()
    write(bib, "@article{article,author={Smith},title={Unclosed title\n")
    result = launch("invalidBib", path)
    checks["badBibBlocked"] = not result["ok"] and not result["wroteBack"] and result["bibTool"] == "bibtex"
    checks["badBibPdfRetained"] = path.with_suffix(".pdf").read_bytes() == prior
    bib.write_bytes(previous_bib)
    os.utime(bib, ns=(st.st_atime_ns, st.st_mtime_ns))
    result = launch("restoredBib", path)
    checks["restoredBib"] = result["ok"] and result["bibTool"] == "bibtex" and b"Bravo" in bbl.read_bytes()
    if args.biber:
        work = root / "biber"
        path = write(work / "paper.tex", r"""\documentclass{article}
\usepackage[backend=biber]{biblatex}
\addbibresource{data/refs.bib}
\begin{document}\cite{sample}\printbibliography\end{document}
""")
        bib = write(work / "data/refs.bib", "@book{sample,author={Smith},title={Alpha},year={2020}}\n")
        for name, title in (("initialBiber", b"Alpha"), ("updatedBiber", b"Bravo"), ("unchangedBiber", b"Bravo")):
            if name == "updatedBiber":
                st = bib.stat()
                bib.write_bytes(bib.read_bytes().replace(b"Alpha", b"Bravo"))
                os.utime(bib, ns=(st.st_atime_ns, st.st_mtime_ns))
            result = launch(name, path)
            bbl = Path(result["cacheDir"]) / "paper.bbl"
            tool = "" if name == "unchangedBiber" else "biber"
            checks[name] = result["ok"] and result["bibTool"] == tool and bbl.is_file() and title in bbl.read_bytes()
    (root / "report.json").write_text(json.dumps(report, indent=2, ensure_ascii=False), encoding="utf-8")
    print("failed", [k for k, v in checks.items() if not v])
    return int(not all(checks.values()))


if __name__ == "__main__":
    raise SystemExit(main())
