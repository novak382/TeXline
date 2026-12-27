"""Exercise reading history in a private WebView2 & TeX runtime on a hidden desktop."""
import argparse
import json
import os
from pathlib import Path
import hashlib
import shutil
import tempfile
from hidden_desktop import launch_in_hidden_desktop


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--release', type=Path, default=Path(__file__).resolve().parents[1] / 'release')
    parser.add_argument('--out', type=Path)
    args = parser.parse_args()
    root = args.out or Path(tempfile.mkdtemp(prefix='tl-reading-check-'))
    if args.out:
        root.mkdir(parents=True)
    app, report, profile = (root / n for n in ('app', 'report', 'profile'))
    for directory in app, report, profile:
        directory.mkdir()
    for name in ('TeXline-v2.exe', 'WebView2Loader.dll'):
        shutil.copy2(args.release / name, app / name)
    shutil.copytree(args.release / 'dist', app / 'dist')
    os.environ['TEXLINE_LOCAL_AGENT_FILE'] = str(root / 'local-agent.json')
    fixture = report / 'reading-fixture.tex'
    source = [
        '% reading-history-fixture',
        r'\documentclass{article}', r'\newtheorem{lemma}{Lemma}',
        r'\begin{document}', r'\section{Observations}',
        r'\begin{lemma}\label{lem:bound}', 'Example.', r'\end{lemma}',
        *[f'Observation {i} is recorded at the site.\\par' for i in range(110)],
        r'\newpage', r'\section{Proofs}',
        *[f'Proof line {i}: see Lemma~\\ref{{lem:bound}}.\\par' for i in range(90)],
        r'\end{document}',
    ]
    fixture.write_bytes(('\n'.join(source) + '\n').encode('ascii'))
    other = report / 'external.tex'
    other.write_bytes(b'% example\n' * 42)

    def fingerprints():
        return [hashlib.sha256(p.read_bytes()).hexdigest() for p in (fixture, other)]

    original = fingerprints()
    status = launch_in_hidden_desktop(app / 'TeXline-v2.exe', fixture, report, profile, app, timeout_s=140)
    assert not status, status
    results = json.loads((report / 'reading-history.json').read_text(encoding='utf-8-sig'))
    print(report, json.dumps(results, ensure_ascii=False))
    assert original == fingerprints()
    assert results['checks'].get('released') and not results['errors'], results['errors']


if __name__ == '__main__':
    main()
