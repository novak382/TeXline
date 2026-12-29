"""Exercise both editor previews. Patch only the verification entry of a private build copy."""
import argparse, hashlib, json, os, re, shutil
from pathlib import Path
from hidden_desktop import launch_in_hidden_desktop

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--release', required=True, type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--width', type=int, default=1660)
    args = parser.parse_args()
    base = args.out.resolve()
    base.mkdir(parents=True,exist_ok=False)
    app, profile, report = (base / x for x in ('app','profile','report'))
    for folder in (app,profile,report):
        folder.mkdir()
    for name in ('TeXline-v2.exe','WebView2Loader.dll'):
        shutil.copy2(args.release/name,app/name)
    shutil.copytree(args.release/'dist',app/'dist')
    os.environ['TEXLINE_LOCAL_AGENT_FILE'] = str(base/'local-agent.json')
    assets = app/'dist'/'assets'
    entry, = assets.glob('verifyReadingHistory-*.js')
    match = re.search(r'import\{(\w+) as \w+\}from"(\./nativeBridge-[^"]+\.js)"',entry.read_text('utf8'))
    assert match, 'verification entry import changed'
    fixture = report/'reading-fixture.tex'
    lines = [r'% reading-history-fixture',r'\documentclass{article}',r'\usepackage{amsmath}',
             r'\begin{document}',r'\section{Spectral estimates}',
             r'Let $P$ be the transition operator on the cycle with $n$ vertices.',
             r'\begin{equation}\label{eq:walk}',r'(Pf)(j)=\frac{f(j-1)+f(j+1)}{2}.',r'\end{equation}',
             r'\subsection{Fourier modes}',r'The spectral gap controls the rate of convergence.',
             r'\[ P f_k = \cos(2\pi k/n) f_k. \]']
    for i, title in enumerate(['Mixing time','Lazy walks','Reversible chains','Cycle graphs','Coupling','Stopping times','Return probabilities','Applications']):
        lines.extend([r'\newpage',r'\section{'+title+'}',title + r' and the spectral gap of the chain in \eqref{eq:walk}.',
                      rf'\[ P^{i+1} f_k = \cos^{{{i+1}}}(2\pi k/n) f_k. \]'])
    lines.append(r'\end{document}')
    fixture.write_bytes(('\n'.join(lines)+'\n').encode('ascii'))
    original=hashlib.sha256(fixture.read_bytes()).hexdigest()
    module = Path(__file__).with_suffix('.js').read_text('utf8')
    entry.write_text('import {'+match[1]+' as bridge} from "' + match[2] + '";\nconst width='+
                     str(args.width)+';\n'+module,encoding='utf8')
    html=app/'dist'/'index.html'
    # The other WebView imports this same test module, only to drive its own DOM.
    html.write_text(html.read_text('utf8').replace('</body>',f'<script type="module" src="./assets/{entry.name}"></script></body>'),'utf8')
    rc=launch_in_hidden_desktop(app/'TeXline-v2.exe',fixture,report,profile,app,timeout_s=110)
    assert not rc,rc
    result=json.loads((report/'preview.json').read_text('utf-8-sig'))
    print(json.dumps(result,ensure_ascii=True))
    assert not result.get('error') and result.get('dual') and result.get('embedded')
    assert original==hashlib.sha256(fixture.read_bytes()).hexdigest()

if __name__=='__main__':
    main()
