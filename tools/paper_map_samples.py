"""Fictional, self-contained Paper Map fixtures. Image generation needs Pillow.

python -B tools/paper_map_samples.py NEW_DIRECTORY [--compile]
Use the engine on each main.tex first line. BibTeX is required for .bib cases.
"""

from __future__ import annotations

import argparse
import gzip
import json
import math
import random
import re
import subprocess
from pathlib import Path


def _portable_index(folder: Path) -> None:
    """Relativize only local Input records and preserve SyncTeX byte deltas."""
    path = folder / 'main.synctex.gz'
    out = bytearray()
    anchor = 0
    prefix = (folder.resolve().as_posix() + '/').encode()
    for line in gzip.decompress(path.read_bytes()).splitlines(keepends=True):
        if line.startswith(b'Input:'):
            tag, idx, name = line.split(b':', 2)
            if name.replace(b'\\', b'/').lower().startswith(prefix.lower()):
                local = name.replace(b'\\', b'/')[len(prefix):].removeprefix(b'./')
                line = b':'.join((tag, idx, b'./' + local))
        elif re.fullmatch(rb'!\d+\r?\n', line):
            line = re.sub(rb'\d+', str(len(out) - anchor).encode(), line, count=1)
            anchor = len(out)
        out.extend(line)
    if prefix.lower() in out.lower():
        raise RuntimeError(f'Absolute input remains in {path}')
    path.write_bytes(gzip.compress(out, mtime=0))


def compile_sample(sample: dict) -> dict:
    """Run only on newly generated, isolated fixtures."""
    folder = Path(sample['file']).parent
    command = [sample['engine'], '-no-shell-escape', '-synctex=1', '-halt-on-error',
               '-file-line-error', '-interaction=nonstopmode', 'main.tex']

    def run(args: list[str]) -> None:
        p = subprocess.run(args, cwd=folder, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                           timeout=150, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if p.returncode:
            raise RuntimeError(sample['id'] + '\n' + p.stdout[-2100:].decode(errors='replace'))

    run(command)
    if list(folder.glob('*.bib')):
        run(['bibtex', 'main'])
        run(command)
    run(command)
    log = (folder / 'main.log').read_text(encoding='utf8', errors='replace')
    if 'Rerun' in log and 'to get' in log:
        run(command)
        log = (folder / 'main.log').read_text(encoding='utf8', errors='replace')
    warnings = re.findall(r'(?im)^.*(?:undefined|Missing character:|multiply defined|Overfull \\[hv]box).*$', log)
    if warnings:
        raise RuntimeError(sample['id'] + '\n' + '\n'.join(warnings))
    aux = (folder / 'main.aux').read_text(encoding='utf8', errors='replace')
    if not re.search(r'\\(?:newlabel|bibcite)\{' + re.escape(sample['expect']) + r'\}', aux):
        raise RuntimeError('Missing primary object in ' + sample['id'])
    _portable_index(folder)
    return {'id': sample['id'], 'bytes': (folder / 'main.pdf').stat().st_size,
            'pages': int(re.search(r'Output written on main\.pdf \((\d+) page', log)[1])}



def _draw(path: Path) -> None:
    """Plot synthetic data with a stable seed. No network or system fonts."""
    from PIL import Image, ImageDraw

    path.parent.mkdir(parents=True, exist_ok=True)
    rng = random.Random(314159)
    cos, sin, pi = math.cos, math.sin, math.pi
    width, height = 720, 410
    img = Image.new('RGB', (width, height), 'white')
    pen = ImageDraw.Draw(img)
    name = path.stem

    if name in ('relief', 'canopy', 'clearing'):
        # A contour survey and two aerial models of the same clearing.
        if name == 'relief':
            for i in range(1, 31):
                points = []
                for j in range(401):
                    t = j*pi/200
                    r = 13*i*(1 + .09*sin(3*t) + .06*cos(7*t + .09*i) + .03*cos(13*t))
                    x = r*cos(t)
                    points.append((360+x, 206+.53*r*sin(t)-.28*x))
                pen.line(points, '#658078' if i % 5 == 0 else '#a5b1ab', 3 if i % 5 == 0 else 1)
            for _ in range(1350):
                x, y = rng.gauss(0, 107), rng.gauss(0, 42)
                if (x/185)**2 + (y/59)**2 < 1:
                    pen.ellipse((360+x, 190+y-.28*x, 363+x, 193+y-.28*x), '#829c68')
        else:
            pen.rectangle((0, 0, width, height), '#233f32')
            for _ in range(3800):
                x, y, r = rng.randrange(-8, width+8), rng.randrange(-8, height+8), rng.randint(5, 18)
                d = ((x-360)/174)**2 + ((y-190+.28*(x-360))/65)**2
                glade = name == 'clearing' and d < 1+.18*sin(.06*x)
                v = rng.randint(-23, 24) + round(13*sin(x/42)*cos(y/69))
                color = (161, 163, 83) if glade else (67, 104, 59)
                for dx, shade in ((3, -24), (0, 0), (-2, 14)):
                    size = r if shade <= 0 else r * .68
                    pen.ellipse((x-size+dx, y-size+dx, x+size+dx, y+size+dx),
                                tuple(k+v+shade for k in color))
            route = [(x, 354-0.23*x+22*sin(x/55)) for x in range(width)]
            for color, weight in (('#445937', 27), ('#bdd5b1', 12), ('#78a8aa', 8)):
                pen.line(route, color, weight)
    elif name.startswith('wave'):
        phase = int(name[-1])
        pen.rectangle((0, 0, width, height), '#f2f6fa')
        for x in range(0, width, 3):
            for y in range(0, height, 3):
                d = math.hypot(x-140, y-215)
                j = math.hypot(x-540, y-189)
                v = .63*cos(d*.056-phase) * math.exp(-((d-95*phase)/120)**2)
                v += .35*sin(j*.052-2*phase) * math.exp(-((j-67*phase)/140)**2)
                target = (11,71,148) if v > 0 else (198,59,27)
                pen.rectangle((x, y, x+2, y+2), tuple(round(247+(k-247)*abs(v)) for k in target))
        for x, y in ((140, 215), (540, 189)):
            pen.ellipse((x-7, y-7, x+7, y+7), '#142843')
    elif name == 'orbit':
        # Distinct plates let tests catch accidentally rendering page one.
        series = []
        for orbit in (1, 2):
            plate = Image.new('RGB', (width, height), '#101c34')
            plot = ImageDraw.Draw(plate)
            for _ in range(670):
                x, y = rng.randrange(width), rng.randrange(height)
                s = min(2.7, rng.expovariate(1.4))
                plot.ellipse((x-s, y-s, x+s, y+s), fill=rng.choice(('#5f7b9c', '#a5c4df', '#fff2d9')))
            for n in range(1, orbit+1):
                track = []
                for i in range(401):
                    t = i*pi/200
                    x = (68+64*n)*cos(t)
                    y = (33+30*n)*sin(t)
                    track.append((340+1.4*x, 205+y-.31*x))
                plot.line(track, '#91bdd4', 2)
                for x, y in track[6::40]:
                    plot.ellipse((x-5, y-5, x+5, y+5), '#9ad8ee' if n == 1 else '#f8cc96')
            plot.ellipse((327, 192, 353, 218), '#ffde9a')
            series.append(plate)
        series[0].save(path, save_all=True, append_images=series[1:], resolution=144,
                       creationDate='D:20000101000000Z', modDate='D:20000101000000Z')
        return
    elif name == 'courts':
        for x, y, w, h in ((35, 108, 164, 214), (218, 45, 224, 310), (460, 108, 230, 214)):
            pen.rectangle((x, y, x+w, y+h), '#edece4', '#303f4a', 4)
            pen.rectangle((x+29, y+39, x+w-29, y+h-39), '#ffffff', '#303f4a', 2)
            for j in range(x+12, x+w-8, 20):
                for k in (y+30, y+h-30):
                    pen.rectangle((j, k, j+5, k+5), '#303f4a')
            for _ in range(7):
                cx, cy = x+rng.randint(53,w-53), y+rng.randint(62,h-62)
                pen.ellipse((cx-15,cy-15,cx+15,cy+15), '#d1dbcb', '#81997e', 2)
        pen.line([(0, 268), (167, 268), (285, 202), (469, 202), (516, 147), (719, 147)], '#ca6747', 5)
    elif name in ('biomass', 'runoff', 'trend'):
        pen.line([(48, 20), (48, 364), (695, 364)], '#22303b', 3)
        for i in range(1, 7):
            pen.line([(48, 364-51*i), (695, 364-51*i)], '#e2e7eb', 1)
        if name == 'biomass':
            for _ in range(450):
                x = rng.uniform(0, 1)
                y = max(20, min(358, 327-246*x+rng.gauss(0, 22+38*x)))
                x = 60+614*x
                pen.ellipse((x-3, y-3, x+3, y+3), rng.choice(('#578773', '#83b46d', '#175844')))
            pen.line((60, 327, 674, 81), '#112c32', 4)
        else:
            for k, color in enumerate(('#a7c5d9', '#3573a9', '#e07c42')):
                points = []
                for x in range(60, 683):
                    if name == 'runoff':
                        y = 333-260*math.exp(-((x-230-40*k)/(82+22*k))**2) - 63*math.exp(-((x-510)/47)**2)
                    else:
                        y = 306-.3*x+34*sin((x-25*k)/61)+19*cos((x+5*k)/31)
                    points.append((x, y))
                pen.line(points, color, 4)
    else:
        raise ValueError(f'Unknown synthetic plot {name}')
    img.save(path)


def generate(root: Path) -> list[dict]:
    root = Path(root).resolve()
    root.mkdir(parents=True, exist_ok=True)
    if (root / 'manifest.json').exists():
        raise FileExistsError('This project directory already contains a manifest')
    samples = []

    def add(slug: str, field: str, title: str, kind: str, expect: str, packages: str,
            body: str, *, overview=False, zh=False, cls='', extras=None, assets=()) -> None:
        folder = root / slug
        folder.mkdir()
        engine = 'xelatex' if zh else 'pdflatex'
        cls = cls or ('[UTF8,fontset=fandol]{ctexart}' if zh else '{article}')
        slides = cls.endswith('{beamer}')
        setup = '' if slides else r'\usepackage[a4paper,margin=23mm]{geometry}'
        begin = '' if slides else r'\maketitle'
        author = '模拟样稿' if zh else 'Synthetic study'
        tex = rf"""% !TEX program = {engine}
% Generated demonstration. All observations and catalogue entries are simulated.
\documentclass{cls}
{setup}
\usepackage{{graphicx,booktabs,amsmath}}
{packages}
\title{{{title}}}
\author{{{author}}}
\date{{}}
\begin{{document}}
{begin}
{body.strip()}
\end{{document}}
"""
        path = folder / 'main.tex'
        path.write_text(tex, encoding='utf8', newline='\n')
        for name, text in (extras or {}).items():
            dst = folder / name
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_text(text.strip() + '\n', encoding='utf8', newline='\n')
        for name in assets:
            _draw(folder / name)
        samples.append(dict(id=slug, title=title, field=field, file=str(path), expect=expect,
                            level='overview' if overview else 'relations', engine=engine,
                            kind=kind, lang='zh' if zh else 'en'))

    add('physics', '光学', 'Ring-down in a resonant cavity', 'figure', 'fig:decay',
        r'\usepackage{pgfplots}\pgfplotsset{compat=1.18}', r"""
\section{Pulse}
A short pulse excites one resonance. We set the peak field to one.
\section{Envelope}\label{sec:env}
With time measured in periods, the damped field is
\begin{equation}\label{eq:ring}
E(t)=e^{-0.38t}\cos(2\pi t).
\end{equation}
\section{Decay}
Figure~\ref{fig:decay} shows six periods of Eq.~\eqref{eq:ring}.
\begin{figure}[ht]
\centering
\begin{tikzpicture}
\begin{axis}[width=.78\linewidth,height=6.3cm,domain=0:6,samples=166,
 axis lines=left,xlabel={Time (cycles)},ylabel={Field},ymin=-1.08,ymax=1.08,
 ytick={-1,-0.5,0,0.5,1},grid=major,grid style={gray!13},tick label style={font=\small}]
\addplot[blue!70!teal,very thick] {exp(-0.38*x)*cos(360*x)};
\addplot[orange!80!brown,dashed,thick] {exp(-0.38*x)};
\addplot[orange!80!brown,dashed,thick] {-exp(-0.38*x)};
\end{axis}
\end{tikzpicture}
\caption{Field and envelope for Eq.~\eqref{eq:ring}}\label{fig:decay}
\end{figure}
\section{Readout}
The dashed bounds in Fig.~\ref{fig:decay} separate loss from phase.
""")
    add('logistics', '交通工程', 'Transfers along a river corridor', 'figure', 'fig:routes',
        r'\usepackage{tikz}', r"""
\section{Terminals}\label{sec:ports}
The west quay serves two crossings. Both lines terminate at East.
\section{Routes}
A through service and a slower local line use the same platforms at each end.
\begin{figure}[ht]
\centering
\begin{tikzpicture}[x=1.15cm,y=1cm,every node/.style={font=\small}]
\draw[cyan!11,line width=15pt] (3.1,-1.8) to[out=45,in=-80] (4,0) to[out=92,in=185] (5.5,1.8);
\draw[blue!70!teal,very thick,->] (0,0) -- (1.5,0) -- (2.5,1) -- (5,1) -- (6,0) -- (8,0);
\draw[orange!85!brown,very thick,->] (0,0) -- (1,-1) -- (5.5,-1) -- (6.5,0) -- (8,0);
\foreach \x/\y/\name in {0/0/West,2.5/1/Market,5/1/Garden,8/0/East}
  \draw[fill=white,thick] (\x,\y) circle(3pt) node[above=4pt]{\name};
\foreach \x/\name in {1/Docks,3/Ferry,5.5/Harbor}
  \draw[fill=white,thick] (\x,-1) circle(3pt) node[below=4pt]{\name};
\end{tikzpicture}
\caption{River crossings and transfer stations}\label{fig:routes}
\end{figure}
\section{Transfers}
Figure~\ref{fig:routes} gives a one-transfer connection from Market to Ferry.
\section{Service}
The two termini in Fig.~\ref{fig:routes} are the interchanges in Section~\ref{sec:ports}.
""")
    add('chemistry', '物理化学', 'Carbonate equilibria in water', 'figure', 'sch:water',
        r'\usepackage[version=4]{mhchem}\usepackage{newfloat}\DeclareFloatingEnvironment[name=Scheme]{scheme}', r"""
\section{Species}
We represent the dissolved carbon pool by three acid-base forms.
\section{Equilibria}
\begin{scheme}[ht]
\centering
\large
\[
\ce{H2CO3 <=> H+ + HCO3-}
\qquad
\ce{HCO3- <=> H+ + CO3^2-}
\]
\caption{Successive acid dissociation}\label{sch:water}
\end{scheme}
\section{Balance}
Scheme~\ref{sch:water} preserves the total carbon concentration.
\begin{equation}\label{eq:total}
C=c_0+c_1+c_2.
\end{equation}
\section{Fractions}
Dividing each concentration in Eq.~\eqref{eq:total} by the total gives
the fractions of the three species in Scheme~\ref{sch:water}.
""")

    add('gardens', '园林史', '江南园林的借景与游线', 'reference', 'corridor',
        '', r"""
\section{入园与转折}
从门厅入园时，近墙遮挡河岸，折向廊道才见水面。两套测绘图的入园方向不同\cite{corridor,gates,album}。
\section{临水长廊}
校对游线与旧图中的廊柱位置，得到三处视线重叠的临水空间\cite{corridor,water}。
沿岸的标记顺序见附图索引\cite{album}。
\section{叠山与漏窗}
沿曲廊向西，漏窗将假山和远处的塔影叠合\cite{windows,water,corridor}。
\section{观景次序}
与正面展开的全景图相比，行走记录更便于辨别景物初次出现的位置\cite{corridor,walk,gates}。
\bibliographystyle{unsrt}
\bibliography{garden}
""", zh=True, extras={'garden.bib': '\n'.join(
            f'@book{{{key},title={{{title}}},author={{{{园林测绘组}}}},year={{{2016+n}}},publisher={{模拟图录}}}}'
            for n, (key, title) in enumerate((
                ('corridor', '江南私家园林的空间组织与借景次序'),
                ('gates', '园门与城市街巷的衔接方式研究'),
                ('album', '江南园宅测绘图录'),
                ('water', '沿河园林的临水空间与观景视线'),
                ('windows', '漏窗纹样与叠山构图'),
                ('walk', '城西访园札记'),
            )))})

    add('medicine', '医学统计', 'Visit completion across two clinics', 'table', 'tab:visits',
        r'\usepackage{threeparttable,multirow}', r"""
\section{Cohort}
Records represent fictional visits. The unit of analysis is one scheduled appointment.
\section{Attendance}
\begin{table}[ht]
\centering
\begin{threeparttable}
\caption{Follow-up by clinic and visit}\label{tab:visits}
\begin{tabular}{llrrr}
\toprule
\multirow{2}{*}{Clinic} & \multirow{2}{*}{Visit} & \multicolumn{2}{c}{Appointments} & Rate \\
\cmidrule(lr){3-4}
 & & Due & Seen & (\%) \\
\midrule
\multirow{2}{*}{North} & First  & 100 & 94 & 94.0 \\
 & Return & 80 & 70 & 87.5 \\
\multirow{2}{*}{South} & First & 120 & 108 & 90.0 \\
 & Return & 90 & 72 & 80.0 \\
\bottomrule
\end{tabular}
\begin{tablenotes}\footnotesize
\item Return visits include only patients scheduled for follow-up.
\end{tablenotes}
\end{threeparttable}
\end{table}
\section{Denominators}
Table~\ref{tab:visits} uses separate denominators for each visit.
\section{Interpretation}
The return rates in Table~\ref{tab:visits} concern appointments within each clinic.
""")
    add('robotics', '机器人学', 'Reducing a robot trajectory', 'algorithm', 'alg:trace',
        r'\usepackage{algorithm,algpseudocode}', r"""
\section{Waypoints}
A planar trace contains $n\geq 2$ time-ordered samples.
\section{Distance}
\begin{equation}\label{eq:dist}
d(p,q)=\sqrt{(p_x-q_x)^2+(p_y-q_y)^2}.
\end{equation}
\section{Sampling}
\begin{algorithm}[ht]
\caption{Select waypoints}\label{alg:trace}
\begin{algorithmic}[1]
\Require Trace $P$ and distance $\delta>0$
\State $S\gets [P_1]$
\For{$i=2,\ldots,n-1$}
  \If{$d(P_i,S_{\mathrm{last}})\geq\delta$}
    \State Append $P_i$ to $S$
  \EndIf
\EndFor
\State Append $P_n$ to $S$
\State \Return $S$
\end{algorithmic}
\end{algorithm}
Algorithm~\ref{alg:trace} uses the distance in Eq.~\eqref{eq:dist}.
\section{Cost}
Algorithm~\ref{alg:trace} makes at most $n-2$ distance comparisons.
""")
    add('society', '社会调查', 'Daily travel in a coastal town', 'table', 'tab:sample',
        r'\usepackage{tabularx}', r"""
\section{Frame}
Neighborhoods are grouped by their most frequent departure point.
\section{Fieldwork}
\begin{table}[ht]
\centering
\caption{Interview sites and coverage}\label{tab:sample}
\begin{tabularx}{.83\linewidth}{lXrr}
\toprule
District & Site & Visits & Replies \\
\midrule
Harbor & Ferry landing & 96 & 75\\
Hills & Bus terminal & 82 & 64\\
Center & Market square & 122 & 101\\
\bottomrule
\end{tabularx}
\end{table}
\section{Coverage}
The three rows of Table~\ref{tab:sample} contain 240 replies in total.
\section{Limits}
The locations in Table~\ref{tab:sample} exclude most night journeys.
""")
    add('math', '数学', 'Spectral stability', 'theorem', 'thm:shift',
        r'\usepackage{amsthm}\newtheorem{theorem}{Theorem}[section]\newtheorem{lemma}[theorem]{Lemma}', r"""
\section{Matrices}
Let $A$ and $E$ be Hermitian matrices of order $n$.
\section{Variational bounds}
\begin{lemma}[Rayleigh bound]\label{lem:ray}
Every unit vector $x$ satisfies $|x^* E x|\leq\|E\|_2$.
\end{lemma}
\begin{lemma}[Min--max principle]\label{lem:mm}
For descending eigenvalues,
\[
\lambda_i(A)=\min_{\dim V=n-i+1}\max_{x\in V,\,\|x\|=1} x^* A x .
\]
\end{lemma}
\section{Perturbations}
\begin{theorem}[Eigenvalue displacement]\label{thm:shift}
For each $i$, Lemmas~\ref{lem:ray} and~\ref{lem:mm} give
\[
|\lambda_i(A+E)-\lambda_i(A)|\leq\|E\|_2 .
\]
\end{theorem}
\begin{proof}[Proof of Theorem~\ref{thm:shift}]
Apply the uniform estimate in Lemma~\ref{lem:ray} inside both extrema of Lemma~\ref{lem:mm}.
\end{proof}
\section{Sharpness}
Equality holds in Theorem~\ref{thm:shift} for every scalar shift.
""")

    add('history', '口述史', '渡口与集市的声音记忆', 'footnote', 'note:bell', '', r"""
\section{清晨的渡口}
两次访谈都提到开船前的钟声，但对第一声钟响的时刻记忆不一。
\section{录音标注}
访谈者用潮位和集市开门的先后来回忆时间。\footnote{\label{note:bell}同一段钟声在访谈录音中出现两次。复核环境底噪后，将第二段记作回放，未单独计数。}
\section{版本对读}
文字稿保留叙述顺序。有关重复声音的处理，见注~\ref{note:bell}。
\section{时间线}
以开门为参照点换算相对时间，保留注~\ref{note:bell} 所说的录音分段。
""", zh=True)
    add('geology', '地质勘探', 'A sediment core through a lake bed', 'table', 'tab:core',
        r'\usepackage{longtable}', r"""
\section{Coring}
We divide the core into intervals of equal length.
\section{Layers}
\begin{longtable}{rrrrl}
\caption{Layer inventory}\label{tab:core}\\
\toprule
Layer & Top (cm) & Base (cm) & Sand (\%) & Texture\\
\midrule
\endfirsthead
\toprule
Layer & Top (cm) & Base (cm) & Sand (\%) & Texture\\
\midrule
\endhead
\bottomrule
\endfoot
""" + '\n'.join(f"{i+1:02d} & {i*5} & {i*5+5} & {w} & {'Sandy' if w>50 else 'Silty'} " + r"\\"
                  for i, w in enumerate(round(43+25*math.sin(0.31*i)) for i in range(72))) + r"""
\end{longtable}
\section{Depth}
Table~\ref{tab:core} covers the upper 360 cm.
\section{Granularity}
For the texture classes in Table~\ref{tab:core}, we use a 50 percent sand threshold.
""")
    add('economics', '经济学', 'Quarterly demand by market', 'table', 'tab:rates',
        r'\usepackage{rotating}', r"""
\section{Index}\label{sec:base}
Each series equals 100 in the first quarter.
\section{Markets}
\begin{sidewaystable}[p]
\centering
\caption{Demand index over two years}\label{tab:rates}
\begin{tabular}{lrrrrrrrr}
\toprule
 & \multicolumn{4}{c}{Year one} & \multicolumn{4}{c}{Year two}\\
\cmidrule(lr){2-5}\cmidrule(lr){6-9}
Market & Q1 & Q2 & Q3 & Q4 & Q1 & Q2 & Q3 & Q4\\
\midrule
East & 100 & 111 & 103 & 96 & 105 & 119 & 106 & 99 \\
North & 100 & 99 & 103 & 110 & 103 & 109 & 115 & 114 \\
West & 100 & 104 & 106 & 103 & 97 & 103 & 112 & 111 \\
South & 100 & 93 & 97 & 101 & 105 & 99 & 101 & 100 \\
\bottomrule
\end{tabular}
\end{sidewaystable}
\section{Seasonality}
The peak quarter in Table~\ref{tab:rates} varies by market.
\section{Comparison}
Table~\ref{tab:rates} uses the common base from Section~\ref{sec:base}.
""")
    add('signal', '信号处理', 'Removing isolated impulses', 'code', 'lst:median',
        r'\usepackage{listings}\lstset{basicstyle=\small\ttfamily,columns=fullflexible}', r"""
\section{Signal}
A sequence of real numbers records samples at equal time steps.
\section{Local filter}
\begin{lstlisting}[language=Python,caption={Three-point median},label={lst:median}]
def smooth(x):
    y = list(x)
    for i in range(1, len(x)-1):
        y[i] = sorted(x[i-1:i+2])[1]
    return y
\end{lstlisting}
\section{Boundary rule}
Listing~\ref{lst:median} returns the first and last sample unchanged.
\section{Example}
On input $(1,8,2)$, Listing~\ref{lst:median} produces $(1,2,2)$.
""")
    add('materials', '材料力学', 'Elastic response of thin strips', 'table', 'tab:flex',
        r'\usepackage{tabularray}', r"""
\section{Strips}
Three strips of the same thickness differ in span.
\section{Deflection}
\begin{table}[ht]
\centering
\caption{Displacement under load}\label{tab:flex}
\begin{tblr}{colspec={lrrr},hline{1,2,Z}={solid}}
Sample & Span (mm) & Load (N) & Travel (mm)\\
A & 20 & 2.0 & 0.14 \\
B & 30 & 2.0 & 0.43 \\
C & 40 & 2.0 & 1.11 \\
\end{tblr}
\end{table}
\section{Compliance}
Dividing travel by load in Table~\ref{tab:flex} gives compliance.
\section{Precision}
Travel in Table~\ref{tab:flex} is rounded to the nearest 0.01 mm.
""")

    add('ecology', '森林生态', 'A clearing in the canopy', 'figure', 'fig:canopy', '', r"""
\section{Terrain}
We use the same boundary at two simulated observation dates.
\begin{figure}[ht]
\centering
\includegraphics[width=.39\linewidth]{relief.png}
\caption{Contours of the study area}\label{fig:relief}
\end{figure}
\section{Survey}
Transects follow the ridge in Fig.~\ref{fig:relief}.
\begin{table}[ht]
\centering
\caption{Transects}\label{tab:sites}
\begin{tabular}{lrr}
\toprule
Site & Trees & Cover (\%)\\
\midrule
Ridge & 128 & 87.4\\
Grove & 135 & 82.1\\
Bank & 119 & 76.8\\
\bottomrule
\end{tabular}
\end{table}
\section{Canopy}
The second map in Fig.~\ref{fig:canopy} includes a clearing.
\begin{figure}[ht]
\centering
\includegraphics[width=.43\linewidth]{canopy.png}\hfill
\includegraphics[width=.43\linewidth]{clearing.png}
\caption{Canopy before and after clearing}\label{fig:canopy}
\end{figure}
\section{Biomass}
The scatter extends the canopy comparison in Fig.~\ref{fig:canopy} to 450 plots.
\begin{figure}[ht]
\centering
\includegraphics[width=.46\linewidth]{biomass.png}
\caption{Biomass against canopy cover}\label{fig:plots}
\end{figure}
""", overview=True, assets=('relief.png','canopy.png','clearing.png','biomass.png'))
    add('acoustics', '声学', 'Interference of two pulses', 'figure', 'fig:field',
        r'\usepackage{subcaption}', r"""
\section{Emitters}
Two point sources launch radial packets at different speeds.
\section{Pressure}
Figure~\ref{fig:field} shows the field over four consecutive intervals.
\begin{figure*}[t]
\centering
""" + '\n'.join(rf"""\begin{{subfigure}}[t]{{.{w}\linewidth}}
\includegraphics[width=\linewidth]{{wave{i}.png}}
\caption{{{label}}}\label{{fig:wave{i}}}
\end{{subfigure}}""" + (r'\hfill' if i % 2 else r'\par\medskip')
                for i, (w,label) in enumerate(((46,'Launch'),(48,'Propagation'),(46,'Overlap'),(48,'Separation')),1))
        + r"""
\caption{Pressure at four successive times}\label{fig:field}
\end{figure*}
\section{Overlap}
The region of overlap spans both signal polarities in panel~\subref{fig:wave3}.
\section{Readout}
Figure~\ref{fig:field} uses one fixed color scale.
""", cls='[twocolumn]{article}', assets=tuple(f'wave{i}.png' for i in range(1,5)))
    add('astronomy', '天文学', 'Projected paths of two companions', 'figure', 'fig:orbit',
        '', r"""
\section{Plates}
The first plate shows the inner path alone. The second overlays the outer path.
\section{Positions}
\begin{figure}[ht]
\centering
\includegraphics[page=2,width=.72\linewidth]{orbit.pdf}
\caption{Two projected orbits}\label{fig:orbit}
\end{figure}
\section{Cadence}
Each orbit in Fig.~\ref{fig:orbit} has ten marked positions.
\section{Projection}
The elongation visible in Fig.~\ref{fig:orbit} depends on the viewing angle.
""", assets=('orbit.pdf',))
    add('architecture', '建筑学', 'Circulation between courtyards', 'figure', 'fig:plan',
        r'\usepackage{caption}', r"""
\section{Threshold}
A long arcade joins three courtyards of unequal width.
\section{Plan}
\begin{center}
\includegraphics[width=.69\linewidth]{courts.png}
\captionof{figure}{Path across three courts}\label{fig:plan}
\end{center}
\section{Sightlines}
The turn in the middle court in Fig.~\ref{fig:plan} interrupts the view along the arcade.
\section{Exit}
The route in Fig.~\ref{fig:plan} ends at the east gate.
""", overview=True, assets=('courts.png',))
    add('geography', '人文地理', 'Footpaths across a ridge', 'figure', 'fig:ridge',
        r'\usepackage{wrapfig}', r"""
\section{Location}
Our study area straddles a ridge between two settlements.
\section{Transect}
\begin{wrapfigure}[9]{r}{.37\linewidth}
\centering
\includegraphics[width=\linewidth]{relief.jpg}
\caption{Ridge transect}\label{fig:ridge}
\end{wrapfigure}
The contour interval is held constant across the map.
The survey points in Fig.~\ref{fig:ridge} follow a narrow diagonal band.
Patches without markers delimit the observation corridor.
The road at the foot of the slope does not enter this corridor.
We traced a second path in the opposite direction using the same starting markers.
We checked the recorded elevation at both ends before assigning the transect to a slope.
Where a marker fell between contours, we recorded a range instead of a point estimate.
\section{Paths}
Moving along the contours in Fig.~\ref{fig:ridge} keeps the ascent gradual.
\section{Boundary}
The transect ends at the last marker recorded on the eastern slope.
""", assets=('relief.jpg',))
    add('hydrology', '水文报告', 'Three synthetic hydrographs', 'figure', 'fig:flow',
        r'\setbeamertemplate{navigation symbols}{}\setbeamertemplate{caption}[numbered]', r"""
\section{Catchment}
\begin{frame}{Upstream gauges}
Three gauges record the same simulated storm at successive river bends.
\end{frame}
\section{Response}
\begin{frame}{Discharge}
\begin{figure}
\centering
\includegraphics[width=.55\linewidth]{runoff.png}
\caption{Three runoff peaks}\label{fig:flow}
\end{figure}
\end{frame}
\begin{frame}{Lag}
\begin{itemize}
\item The main peak in Figure~\ref{fig:flow} moves downstream.
\item<2-> The smaller pulse appears at all three gauges.
\end{itemize}
\end{frame}
\section{Outlook}
\begin{frame}{Second storm}
Which peak in Figure~\ref{fig:flow} should define the lag?
\end{frame}
""", overview=True, cls='[aspectratio=169]{beamer}', assets=('runoff.png',))
    add('climate', '气候观测', 'Seasonal drift at three stations', 'figure', 'fig:cycle',
        r'\graphicspath{{plots/}}', r"""
\section{Station network}
We compare three daily series at the same sampling frequency.
\input{chapters/records}
\section{Trend}
All traces in Fig.~\ref{fig:cycle} drift upward.
\section{Cycles}
The phase offsets in Fig.~\ref{fig:cycle} are largest near the first maximum.
""", extras={'chapters/records.tex': r"""
% !TEX root = ../main.tex
\section{Daily records}
\begin{figure}[ht]
\centering
\includegraphics[width=.71\linewidth]{trend}
\caption{Synchronized daily records}\label{fig:cycle}
\end{figure}
"""}, overview=True, assets=('plots/trend.png',))

    (root / 'manifest.json').write_text(json.dumps(samples, ensure_ascii=False, indent=2) + '\n', encoding='utf8')
    return samples


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('--compile', action='store_true')
    args = parser.parse_args()
    if args.root.exists() and any(args.root.iterdir()):
        parser.error('Use a new or empty project directory')
    projects = generate(args.root)
    if args.compile:
        reports = []
        for entry in projects:
            print(entry['id'], flush=True)
            reports.append(compile_sample(entry))
        (args.root / 'compiled.json').write_text(json.dumps(reports, indent=2) + '\n', encoding='utf8')
    print(f'{len(projects)} samples')
