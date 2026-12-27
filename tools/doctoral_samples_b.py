"""Synthetic doctoral corpus B. No papers, external data or arbitrary TeX input.

python -B tools/doctoral_samples_b.py EMPTY_DIRECTORY --compile --graph --edit
Dependencies: Pillow, TeX Live (XeLaTeX, pdfLaTeX, BibTeX, Biber),
the project's PDF.js and esbuild. Use an isolated repository copy.
"""

from __future__ import annotations

import argparse
import gzip
import hashlib
import json
import math
from pathlib import Path
import random
import re
import shutil
import subprocess
import sys
import tempfile
import time

if __package__:
    from .paper_map_samples import _portable_index
else:
    from paper_map_samples import _portable_index

# Each of these grids has a document-defined column or custom cell macro.
# Without a certified PDF region, literal
# source is preferable to guessing at a numeric or linguistic value.
SOURCE_FALLBACK = {"db-sensors", "db-gloss", "db-commutes"}

# Hand-counted reference/citation occurrences in the declaration order
# (labels, then bibliography keys). A zero means a real, unreferenced label.
LINK_COUNTS = {
    "estuary": (1, 2, 0, 3, 1, 1), "sensors": (1, 1, 3, 1),
    "gazetteer": (1, 1, 4, 2, 1, 2), "inscription": (1, 2, 2),
    "gloss": (1, 2, 1), "concordance": (1, 1, 4, 2, 2),
    "commutes": (1, 1, 2, 1, 3, 2), "turnout": (1, 1, 2, 1),
    "polyp": (1, 1, 2, 1, 1), "islands": (2, 1, 1, 0),
    "followup": (1, 2, 1), "assay": (1, 2, 1, 1),
    "lesson": (1, 2, 1), "shortcourse": (2, 1), "currents": (2, 1),
    "optics": (1, 2, 1), "codes": (1, 2, 1, 2, 1), "archive": (1, 2, 1, 1),
}


def _plate(path: Path, variant: str):
    """Deterministic simulated survey images. No external files or fonts."""
    from PIL import Image, ImageDraw

    path.parent.mkdir(parents=True, exist_ok=True)
    rng = random.Random(19840213)
    w, h = 840, 494
    im = Image.new("RGB", (w, h), "#fafbfc")
    d = ImageDraw.Draw(im)
    if variant.startswith("polyp"):
        # Two fluorescence channels share positions, but the second marks
        # only colonies in the middle band of the synthetic slide.
        second = variant.endswith("b")
        d.rectangle((0, 0, w, h), "#0d1927")
        for _ in range(840):
            x, y, v = rng.randrange(w), rng.randrange(h), rng.randint(20, 36)
            d.rectangle((x, y, x + 1, y + 1), (v, v+6, v+15))
        for _ in range(165):
            x, y, r = rng.randrange(w), rng.randrange(h), rng.randint(6, 22)
            points = [(x + r * math.cos(a*math.pi/8),
                       y + r * math.sin(a*math.pi/8)*(1 + .3*math.cos(3*a*math.pi/8))) for a in range(16)]
            if second and abs(y-244-105*math.sin(x/90)) > 82:
                d.line(points + [points[0]], fill="#213544", width=2)
                continue
            d.polygon(points, "#408875" if second else "#3e638b")
            d.line(points + [points[0]], "#99ebc4" if second else "#a8d5ff", 2)
            d.ellipse((x-r*.32, y-r*.29, x+r*.38, y+r*.33), "#ebf7df" if second else "#c1e4ff")
    elif variant == "islands":
        d.rectangle((0, 0, w, h), "#cce7ea")
        for cx, cy, rx, ry in ((-48, 94, 283, 172), (344, 258, 121, 89),
                               (740, 392, 260, 112), (763, -3, 305, 133)):
            for j in range(18, 0, -1):
                k = j / 18
                shape = []
                for i in range(140):
                    a = math.pi*i/70
                    r = k*(1+.06*math.sin(9*a)+.12*math.sin(4*a+k))
                    x = rx*r*math.cos(a)
                    shape.append((cx+x, cy+ry*r*math.sin(a)+.21*x))
                d.polygon(shape, "#fbf1dc" if j == 18 else (int(46+172*k), int(112+119*k), int(93+100*k)))
        route = [(155, 295), (290, 379), (503, 311), (535, 162), (367, 101), (155, 295)]
        d.line(route, "#184965", 3)
        for x, y in route:
            d.ellipse((x-10, y-10, x+10, y+10), fill="#fca073", outline="#ffffff", width=3)
    elif variant in ("winter", "summer", "autumn"):
        for j in range(70):
            points = []
            for x in range(-2, w + 3, 3):
                rain = .32 if variant == "winter" else .8 if variant == "summer" else .56
                y = 7*j + rain*62*math.sin(.025*x - .13*j)*math.sin(x/165)
                y += 36*math.sin(.009*x + .072*j)
                points.append((x, y))
            d.line(points, ("#92bbce" if j % 5 else "#437992"), 2 if j % 5 else 4)
        for i in range(5):
            x, y = 120 + 150*i, 248 + 56*math.sin(1.1*i)
            d.ellipse((x-12, y-12, x+12, y+12), "#cb6c3d", "white", 3)
    elif variant == "dose":
        for i in range(6):
            d.line((46, 32+83*i, 804, 32+83*i), "#e0e5ec", 2)
        for i, color in enumerate(("#146e74", "#326ed6", "#bd6541")):
            curve = []
            for j in range(320):
                x = 54 + 742*j/319
                y = 60 + 328 / (1 + math.exp((x - 275 - 141*i)/66))
                curve.append((x, y))
            d.line(curve, color, 4)
            for x, y in curve[5::26]:
                err = 10 + rng.randrange(19)
                d.line((x, y-err, x, y+err), color, 3)
                d.ellipse((x-7, y-7, x+7, y+7), color, "white", 2)
        d.line((46, 28, 46, 447, 806, 447), "#46505d", 3)
    else:
        raise ValueError(variant)
    im.save(path)


def _save(path: Path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf8")


def generate(root: Path) -> list[dict]:
    root = root.resolve()
    root.mkdir(parents=True, exist_ok=True)
    if any(root.iterdir()):
        raise FileExistsError("Choose an empty, isolated output directory")
    samples = []

    def add(slug, field, title, focus, labels, heads, visible, setup, body, *,
            cls="", lang="en", extra=None, media=None, bib=None, overview=False,
            location="main.tex", hits=2, cited="", pages=1, numbering=None):
        # Each expected kind, label, heading, reference count and PDF witness
        # below is a manual annotation, independent of the source scanner.
        sid = "db-" + slug
        folder = root / sid
        folder.mkdir()
        slide = cls.endswith("{beamer}")
        zh = lang == "zh"
        engine = "xelatex" if zh else "pdflatex"
        cls = cls or ("[UTF8,fontset=fandol]{ctexart}" if zh else "{article}")
        author = "合成样稿" if zh else "Synthetic study"
        page = "" if slide else r"\usepackage[a4paper,margin=24mm]{geometry}"
        pre = (r"\usepackage[UTF8,fontset=fandol]{ctex}" + "\n" if zh and slide else "")
        if slide:
            pre += r"""\setbeamertemplate{navigation symbols}{}
\setbeamertemplate{caption}[numbered]
\setbeamercolor{structure}{fg=teal!72!black}
\setbeamerfont{frametitle}{series=\bfseries}
\setbeamertemplate{footline}{\hfill\insertframenumber\hspace{1em}\vskip5pt}
"""
        start = "" if slide else r"\maketitle"
        path = folder / "main.tex"
        source = rf"""% !TeX program = {engine}
% Synthetic research fixture. All text, records, plates and references are fictional.
\documentclass{cls}
{page}
\usepackage{{amsmath,booktabs,graphicx}}
{pre}{setup.strip()}
\title{{{title}}}
\author{{{author}}}
\date{{}}
\begin{{document}}
{start}
{body.strip()}
\end{{document}}
"""
        path.write_text(source, encoding="utf8", newline="\n")
        for name, payload in (extra or {}).items():
            dest = folder / name
            dest.parent.mkdir(exist_ok=True, parents=True)
            dest.write_text(payload.strip() + "\n", encoding="utf8", newline="\n")
        for name, variant in (media or {}).items():
            _plate(folder / name, variant)
        kind, target = focus.split(" ", 1)
        truth = dict(labels=labels.split(), heads=heads.split("|"), visible=visible,
                     location=location, minHits=hits, minPages=pages, cited=cited.split(), numbers=numbering or {})
        truth["links"] = dict(zip(labels.split() + cited.split(), LINK_COUNTS[slug], strict=True))
        samples.append(dict(id=sid, field=field, title=title, expect=target, file=str(path),
                            level="overview" if overview else "relations", kind=kind, engine=engine,
                            lang=lang, bibliography=bib, truth=truth, synthetic=True,
                            sourceFallback=sid in SOURCE_FALLBACK))

    add("estuary", "中文学位论文", "潮汐河口的盐度输运与通量闭合", "equation eq:balance",
        "ch:field tab:casts ch:model eq:balance eq:flux app:bound", "观测断面|收支估计|边界检验",
        "河口断面", r"\usepackage{import}", r"""
\frontmatter
\tableofcontents
\listoftables
\mainmatter
\inputfrom{论文 正文/}{现场.01.tex}
\inputfrom{论文 正文/}{模型.02.tex}
\chapter{季节比较}
用式~\eqref{eq:balance} 计算枯水期储量变化，采用第~\ref{ch:field} 章的断面坐标。
\appendix
\chapter{边界检验}\label{app:bound}
向海一侧的通量定义见式~\eqref{eq:flux}，代入式~\eqref{eq:balance} 时保留方向符号。
""", cls="[UTF8,fontset=fandol,oneside,openany]{ctexbook}", lang="zh", pages=7,
        location="论文 正文/附表/收支.tex", overview=True,
        numbering={"eq:balance": "2.1", "eq:flux": "2.2", "tab:casts": "1.1"},
        extra={"论文 正文/现场.01.tex": r"""
% !TeX root = ../main.tex
\chapter{观测断面}\label{ch:field}
\section{河口断面}
沿主槽布设两个潮周期同步观测站。表~\ref{tab:casts} 中深度均为米。
\begin{table}[ht]
\centering
\caption[站点水深]{涨潮与落潮时刻的断面水深}\label{tab:casts}
\begin{tabular}{lrr}
\toprule
站位 & 涨潮 & 落潮\\
\midrule
内湾 & 7.82 & 6.34\\[3pt]
河口 & 9.55 & 8.16\\
\bottomrule
\end{tabular}
\end{table}
""", "论文 正文/模型.02.tex": r"""
% !TeX root = ../main.tex
\chapter{收支估计}\label{ch:model}
\section{控制体}
以表~\ref{tab:casts} 的两站为边界，沿主槽方向向海为正。
\subinputfrom{附表/}{收支.tex}
""", "论文 正文/附表/收支.tex": r"""
% !TeX root = ../../main.tex
\subsection{净通量}
令 $S$ 为控制体内的盐量，以 $F_0$ 和 $F_1$ 表示两端的输运率。
\begin{align}
  \frac{dS}{dt} &= F_0-F_1, \label{eq:balance}\\[3pt]
  F_i &= \int_{A_i} u\,c\,dA . \label{eq:flux}
\end{align}
与式~\eqref{eq:balance} 相应的边界检验见附录~\ref{app:bound}。
"""})

    add("sensors", "中文工程报告", "城市桥梁伸缩缝的温度补偿", "table tab:drift",
        "ch:instrument eq:adj tab:drift app:units", "布设与标定|温度补偿|计量约定", "夜间漂移",
        r"""\usepackage{siunitx,array}
\newcolumntype{D}{S[table-format=+1.3]}
\newcommand{\sensor}[1]{\textsf{S-#1}}""", r"""
\tableofcontents
\include{parts/setup}
\include{parts/thermal}
\chapter{复测条件}
将表~\ref{tab:drift} 的修正值与原始读数分别存档，换算公式见式~\eqref{eq:adj}。
\appendix
\chapter{计量约定}\label{app:units}
表~\ref{tab:drift} 中长度统一以 \si{\milli\metre} 表示。
""", cls="[UTF8,fontset=fandol,oneside]{ctexrep}", lang="zh", location="parts/thermal.tex",
        pages=6, numbering={"tab:drift": "2.1"}, extra={"parts/setup.tex": r"""
% !TEX root = ../main.tex
\chapter{布设与标定}\label{ch:instrument}
\section{位移计}
在同向梁端各安装一台位移计，以 \SI{20}{\degreeCelsius} 为参考温度。
""", "parts/thermal.tex": r"""
% !TEX root = ../main.tex
\chapter{温度补偿}
\section{线性修正}
若 $\alpha$ 为标定系数，按第~\ref{ch:instrument} 章的条件计算补偿量。
\begin{equation}\label{eq:adj}
d_{\rm c}=d_{\rm m}-\alpha(T-T_0).
\end{equation}
\begin{table}[ht]
\centering
\caption[夜间漂移]{夜间漂移与\textbf{补偿后}位移}\label{tab:drift}
\begin{tabular}{lDD}
\toprule
通道 & {实测} & {修正}\\
\midrule
\sensor{01} & +0.217 & +0.113\\
\sensor{02} & -0.154 & -0.258\\
\bottomrule
\end{tabular}
\end{table}
表~\ref{tab:drift} 采用附录~\ref{app:units} 中的计量约定。
"""})

    add("gazetteer", "地方史", "河埠、栈房与晚清盐运的记账次序", "reference ledger",
        "sec:chain note:terms", "过秤与封签|盐栈的转抄|账册对读", "栈房验收", "", r"""
\section{过秤与封签}\label{sec:chain}
入栈票据先列毛重，次日补入净重，末尾署经手人。埠头则按船次登记\cite{ledger,dispatch}。
\section{盐栈的转抄}
出栈时重复登记的盐包数可以借封签号复原\cite{receipt,ledger}。
\begin{quotation}
初八，雨息。北埠收白包十二，午后过秤，至酉刻始交东栈。
\end{quotation}
\section{账册对读}
栈房验收日期与账房入账日期相差一日\footnote{\label{note:terms}记账员把前一日未了的单据移到次页，
以圈注标明见前，查阅时须连读两页。转抄本只保留总数\cite{ledger,copy}。}。
\section{异文}
原始票据保留第~\ref{sec:chain} 节所述的两组重量。参见注~\ref{note:terms} 及比较表\cite{ledger,dispatch,copy}。
\bibliographystyle{unsrt}
\bibliography{refs/river,refs/town}
""", lang="zh", bib="bibtex", location="refs/river.bib", hits=4,
        cited="ledger dispatch receipt copy", extra={"refs/river.bib": r"""
@book{ledger,
  title={清末内河盐运的分船交割、出入栈登记与年终结算账册汇编},
  author={{河埠文书整理组}}, publisher={模拟资料社}, year={2018}}
@book{dispatch,
  title={沿河盐船出埠单据校录},
  author={{盐运调查组}}, publisher={模拟资料社}, year={2017}}
""", "refs/town.bib": r"""
@book{receipt, title={东栈封签与验收凭单索引},
  author={{地方账册组}}, publisher={模拟资料社}, year={2020}}
@book{copy, title={南街账房转抄本的编排凡例},
  author={{地方账册组}}, publisher={模拟资料社}, year={2022}}
"""})

    add("inscription", "古典文献学", "石刻拓片的行款复原与缺字校读", "footnote note:ink",
        "sec:copy note:ink tab:variants", "残石的行款|墨色层次|异文校读", "缺字位置",
        r"\newcommand{\lacuna}[1]{\textbf{〔#1〕}}", r"""
\section{残石的行款}\label{sec:copy}
两件拓片的纸幅接近，甲本下缘留白宽于乙本。缺字位置按存字顺序编号。
\section{墨色层次}
甲本第七行有两次捶拓的痕迹，右侧一笔形似横画。\footnote{\label{note:ink}甲本存字上浓下淡。
用斜光复查纸背，在\lacuna{门}字右下可见一道细折。乙本的折痕穿过相邻两字，
正面墨色沿折线稍深，纸背未见修补。结合第~\ref{sec:copy} 节两件拓片的尺寸差异，
此处只记录墨色变化，不据深浅确定先后。表~\ref{tab:variants} 保留两种释读。}
\section{异文校读}
\begin{table}[ht]
\centering
\caption{两本异文}\label{tab:variants}
\begin{tabular}{lll}
\toprule
位置 & 甲本 & 乙本\\
\midrule
七行 & \lacuna{门}前 & 门前\\
九行 & 泉声 & 泉\lacuna{声}\\
\bottomrule
\end{tabular}
\end{table}
注~\ref{note:ink} 中的折痕不作为补字依据。
\section{校记}
表~\ref{tab:variants} 中的方括号表示残损，参阅注~\ref{note:ink}。
""", lang="zh")

    add("gloss", "跨语言研究", "语序变化与时间副词的焦点位置", "table tab:gloss",
        "sec:tokens tab:gloss note:stress", "材料|分词与对齐|重音位置", "渡口",
        r"""\usepackage{caption,tabularx}
\newcommand{\gloss}[1]{\textsc{#1}}""", r"""
\section{材料}\label{sec:tokens}
每个句子保留原始语序，英文行只给出逐词解释。
\section{分词与对齐}
\begin{center}
\begin{minipage}{.9\linewidth}
\centering
\captionof{table}{语料片段的逐词对齐}\label{tab:gloss}
\begin{tabularx}{\linewidth}{lXXXX}
\toprule
层次 & 1 & 2 & 3 & 4\\
\midrule
原文 & 船 & 明天 & 到 & 渡口\\
拼音 & chuán & míngtiān & dào & dùkǒu\\
英译 & boat & tomorrow & reach & ferry\\
词类 & \gloss{noun} & \gloss{time} & \gloss{verb} & \gloss{noun}\\
\bottomrule
\end{tabularx}
\end{minipage}
\end{center}
\section{重音位置}
第二次朗读把表~\ref{tab:gloss} 中的时间词移到句首。\footnote{\label{note:stress}停顿的时长单独记录。}
\section{复核}
依照第~\ref{sec:tokens} 节所定的语序，重新标注表~\ref{tab:gloss}，停顿见注~\ref{note:stress}。
""", lang="zh")

    add("concordance", "版本学", "Margins in an annotated atlas", "reference facsimile",
        "sec:binding note:fold", "Two bindings|An erased folio|The index", "gutter",
        r"""\usepackage[T1]{fontenc}
\usepackage[backend=biber,style=authoryear]{biblatex}
\addbibresource{refs/editions.bib}
\addbibresource{refs/notes.bib}""", r"""
\section{Two bindings}\label{sec:binding}
The blue binding has a fold at the inner margin \parencites[folio 3]{facsimile}[leaf 8]{inventory}.
\input{chapters/marginalia}
\section{The index}
The index names both bindings in Section~\ref{sec:binding}.
\textcite{facsimile} reproduces the mark in note~\ref{note:fold}.
\section{Witnesses}
A second reading places the pencilled letter inside the gutter \parencite[see][pp.~32--35]{register,facsimile}.
\printbibliography
""", bib="biber", location="refs/editions.bib", cited="facsimile inventory register", hits=4,
        extra={"chapters/marginalia.tex": r"""
% !TEX root = ../main.tex
\section{An erased folio}
The owner appears to have scraped away a word.\footnote{\label{note:fold}The folded leaf
hides the first letter. Compare \citeauthor{inventory} with the image in \parencite{facsimile}.}
Only the first binding has the mark \footcite[folio 6]{register}.
""", "refs/editions.bib": r"""
@book{facsimile,
  author = {Dumont, Ana{\"i}s and {Atlas Reading Group}},
  title = {A {River} Atlas with Folded Leaves},
  date = {2012}, publisher = {Synthetic Editions},
  usera = {Fold {A} and shelf {7}}}
@book{register,
  author = {{Western Cartography Circle}},
  title = {A Register of Maps and Annotations},
  date = {2016}, publisher = {Simulated Maps}}
""", "refs/notes.bib": r"""
@string{press = {Fictional Archive}}
@book{inventory,
  author = {{Map Room Staff}}, date = {2019},
  title = {Handlist of Bound Maps},
  publisher = press # { Press}}
"""})

    add("commutes", "劳动经济学", "Job access around suburban stations", "table tab:fe",
        "sec:design eq:fe tab:fe app:cluster", "Panel|Fixed effects|Inference", "0.041",
        r"""\usepackage[round]{natbib}
\usepackage{threeparttable,multirow,makecell}
\newcommand{\sig}[1]{\textsuperscript{#1}}""", r"""
\section{Panel}\label{sec:design}
The panel contains 120 tracts in each of eight years. Treatment is coded by first service date
\citep[see][pp.~7--9]{routes,census}.
\section{Fixed effects}
We let $D_{it}$ denote access to a station, with tract and year effects in
\begin{equation}\label{eq:fe}
y_{it}=\alpha_i+\gamma_t+\beta D_{it}+u_{it}.
\end{equation}
\begin{table}[t]
\centering
\begin{threeparttable}
\caption[Job access]{Job access within a \textbf{ten-minute} walk}\label{tab:fe}
\begin{tabular}{lrrrr}
\toprule
\multirow{2}{*}{Variable} & \multicolumn{2}{c}{Employment} & \multicolumn{2}{c}{Hours}\\
\cmidrule(lr){2-3}\cmidrule(lr){4-5}
 & (1) & (2) & (3) & (4)\\
\midrule
Station & 0.041\sig{**} & 0.036\sig{*} & 1.20 & 1.06\\
        & (0.018) & (0.020) & (0.88) & (0.85)\\[4pt]
\makecell[l]{Tract-specific\\linear trends} & No & Yes & No & Yes\\
\addlinespace
Observations & 960 & 960 & 960 & 960\\
\bottomrule
\end{tabular}
\begin{tablenotes}[flushleft]\footnotesize
\item Standard errors clustered by tract in parentheses. * $p<0.10$, ** $p<0.05$.
\end{tablenotes}
\end{threeparttable}
\end{table}
\section{Inference}
Columns 1 and 3 of Table~\ref{tab:fe} use Eq.~\eqref{eq:fe}. The remaining
columns allow for local trends. See Appendix~\ref{app:cluster}.
\appendix
\section{Geocoding}\label{app:cluster}
The boundaries in Table~\ref{tab:fe} follow \citet{census}.
The service date is defined in Section~\ref{sec:design} following \citeauthor{routes} \citeyearpar{routes}.
\bibliographystyle{plainnat}
\bibliography{transport}
""", bib="bibtex", cited="routes census", extra={"transport.bib": r"""
@techreport{routes, author={{Station Survey Office}}, title={First Service Dates},
  institution={Mock Transit Register}, year={2022}}
@techreport{census, author={{Tract Archive}}, title={Boundary Concordance},
  institution={Mock Survey Series}, year={2020}}
"""})

    add("turnout", "政治学", "Polling sites and return visits", "table tab:bus",
        "sec:poll tab:walk tab:bus tab:pair", "Sampling|Access conditions|Follow-up", "Bus stops",
        r"\usepackage{subcaption}", r"""
\section{Sampling}\label{sec:poll}
We draw independent precinct samples in each district and record repeat visits.
\section{Access conditions}
Table~\ref{tab:pair} breaks the returns into groups, with different denominators in each panel.
\begin{table*}[ht]
\centering
\begin{subtable}[t]{.43\linewidth}
\centering
\begin{tabular}{lrr}
\toprule
Route & Visits & Returns\\
\midrule
Short & 67 & 11\\
Long  & 52 & 14\\
\bottomrule
\end{tabular}
\caption{Walking distance}\label{tab:walk}
\end{subtable}\hfill
\begin{subtable}[t]{.49\linewidth}
\centering
\begin{tabular}{lrr}
\toprule
Shelter & Visits & Returns\\
\midrule
Covered & 48 & 10\\
Open & 79 & 14\\
\bottomrule
\end{tabular}
\caption{Bus stops}\label{tab:bus}
\end{subtable}
\caption{Return visits by travel mode}\label{tab:pair}
\end{table*}
\section{Follow-up}
Table~\ref{tab:bus} covers eight more visits than Table~\ref{tab:walk} in the field register.
\section{Exclusions}
Table~\ref{tab:bus} excludes sites without service. The sampling unit is defined in Section~\ref{sec:poll}.
""")

    add("polyp", "海洋生物学", "Paired channels on a reef slide", "figure fig:green",
        "sec:acquire fig:blue fig:green fig:pair eq:frac", "Acquisition|Paired fields|Colocalization",
        "Positive channel", r"\usepackage{subfig}", r"""
\section{Acquisition}\label{sec:acquire}
Registration uses the same field of view in two simulated fluorescence channels.
\section{Paired fields}
Figure~\ref{fig:pair} shows a structural channel and a positive marker.
\begin{figure*}[t]
\centering
\subfloat[Structural channel\label{fig:blue}]{\includegraphics[width=.47\linewidth]{atlas/blue.png}}
\hfill
\subfloat[Positive channel\label{fig:green}]{\includegraphics[width=.48\linewidth]{atlas/green.png}}
\caption{Paired images of the same field}\label{fig:pair}
\end{figure*}
\section{Colocalization}
We count positive objects in Fig.~\ref{fig:green} relative to the visible set in Fig.~\ref{fig:blue}.
\begin{equation}\label{eq:frac}
r=\frac{|A\cap B|}{|A|},\qquad |A|>0 .
\end{equation}
\appendix
\section{Blinding}
The observer sees Fig.~\ref{fig:green} only after recording structural counts.
Section~\ref{sec:acquire} defines the field in Eq.~\eqref{eq:frac}.
""", media={"atlas/blue.png": "polyp-a", "atlas/green.png": "polyp-b"})

    add("islands", "景观生态学", "岛屿生境斑块与岸线样带的配对调查", "figure fig:route",
        "fig:route tab:stations eq:sim sec:repeat", "样区|样地|相似性|复查", "岸线样带",
        r"\graphicspath{{figures/}}", r"""
\section{样区}
内湾三座小岛与大陆岸线围成避风水域。
\begin{figure}[ht]
\centering
\includegraphics[width=.59\linewidth]{route.png}
\caption{内湾岸线与五处样带的巡查顺序}\label{fig:route}
\end{figure}
\section{样地}
图~\ref{fig:route} 中西侧和东侧样地的面积相同。
\begin{table}[ht]
\centering
\caption{岸线样带的物种记录}\label{tab:stations}
\begin{tabular}{lrr}
\toprule
方位 & 样方数 & 物种数\\
\midrule
西侧 & 14 & 27\\
东侧 & 14 & 22\\
\bottomrule
\end{tabular}
\end{table}
\section{相似性}
对表~\ref{tab:stations} 中两个物种集合采用 Jaccard 系数。
\begin{equation}\label{eq:sim}
J(A,B)=\frac{|A\cap B|}{|A\cup B|}.
\end{equation}
\section{复查}\label{sec:repeat}
沿图~\ref{fig:route} 的路线反向复查，重新计算式~\eqref{eq:sim}。
""", lang="zh", media={"figures/route.png": "islands"}, overview=True)

    add("followup", "临床随访", "Scheduling windows in a registry", "table tab:window",
        "sec:visits tab:window note:lag", "Protocol|Scheduling|Censoring", "Recorded after transfer",
        r"\usepackage{xltabular}", r"""
\section{Protocol}\label{sec:visits}
The register tracks scheduled and completed visits by week, without patient identifiers.
\section{Scheduling}
\begin{xltabular}{\textwidth}{lrrX}
\caption{Follow-up windows}\label{tab:window}\\
\toprule
Week & Planned & Seen & Protocol status\\
\midrule
\endfirsthead
\multicolumn{4}{l}{Follow-up windows (continued)}\\
\toprule
Week & Planned & Seen & Protocol status\\
\midrule
\endhead
\midrule
\multicolumn{4}{r}{Continued on next page}\\
\endfoot
\bottomrule
\endlastfoot
""" + "\n".join(f"{i:02d} & {34+i%7} & {32+i%7-i%3} & " +
                 ("Recorded after transfer" if i%9 == 0 else "On schedule") + r"\\"
                 for i in range(1, 81)) + r"""
\end{xltabular}
\section{Censoring}
Table~\ref{tab:window} assigns returns to the original booking week.\footnote{\label{note:lag}A transfer
does not change the window in Section~\ref{sec:visits}.}
\section{Sensitivity}
The lag rule in note~\ref{note:lag} applies to all eighty weeks in Table~\ref{tab:window}.
""", pages=2)

    add("assay", "药理学", "离体剂量响应的重复测定", "figure fig:curve",
        "sec:ctrl fig:curve tab:ec eq:hill", "对照设置|剂量梯度|半效浓度|批次检验", "半效浓度",
        r"\usepackage{siunitx,caption}", r"""
\section{对照设置}\label{sec:ctrl}
三个批次的读数分别按空白和饱和对照归一化。
\section{剂量梯度}
\begin{center}
\begin{minipage}{.56\linewidth}
\includegraphics[width=\linewidth]{panels/dose.png}
\captionof{figure}{三个批次的响应曲线}\label{fig:curve}
\end{minipage}\hfill
\begin{minipage}{.4\linewidth}
\centering
\captionof{table}{相对效价}\label{tab:ec}
\begin{tabular}{lS[table-format=1.2]}
\toprule
批次 & {比值}\\
\midrule
甲 & 1.00\\
乙 & 0.72\\
丙 & 0.54\\
\bottomrule
\end{tabular}
\end{minipage}
\end{center}
\section{半效浓度}
以 $c$ 表示浓度，图~\ref{fig:curve} 中的线条表示形如式~\eqref{eq:hill} 的拟合曲线。
\begin{equation}\label{eq:hill}
y(c)=\frac{c^h}{c^h+c_{50}^h},\qquad c>0,\; h>0.
\end{equation}
\section{批次检验}
复查图~\ref{fig:curve} 和表~\ref{tab:ec} 时沿用第~\ref{sec:ctrl} 节的对照。
""", lang="zh", media={"panels/dose.png": "dose"})

    add("lesson", "中文讲义", "随机游走的首达时间", "equation eq:recurrence",
        "sec:walk eq:recurrence eq:duration", "吸收边界|条件期望|回代", "一步分析",
        r"""\setbeameroption{hide notes}
\setbeamercolor{block title}{bg=teal!9,fg=teal!55!black}""", r"""
\section{吸收边界}\label{sec:walk}
\begin{frame}{两个终点}
\begin{block}{问题}
粒子从整数 $i$ 出发，每步向左或向右移动一个单位，两种方向等可能。
\end{block}
\pause
到达 $0$ 或 $N$ 时停止。平均要走多少步？
\note{先画出五个格点。让听众标出所有吸收状态。}
\end{frame}
\input{讲稿/一步分析}
\section{回代}
\begin{frame}{边界条件}
将 $m_i=i(N-i)$ 代入式~\eqref{eq:recurrence}，并检查 $m_0=m_N=0$。
\begin{equation}\label{eq:duration}
m_1=N-1.
\end{equation}
\only<2->{把起点移到 $N-1$，由对称性可得相同结果。}
\note{说明有限链可以在前 N 步内以正概率达到边界。}
\end{frame}
\begin{frame}{复习}
式~\eqref{eq:recurrence} 用到第~\ref{sec:walk} 节中哪两个条件？
从式~\eqref{eq:duration} 可以读出什么？
\end{frame}
""", lang="zh", cls="[aspectratio=169]{beamer}", location="讲稿/一步分析.tex", pages=6,
        extra={"讲稿/一步分析.tex": r"""
% !TEX root = ../main.tex
\section{条件期望}
\begin{frame}{一步分析}
对于 $0<i<N$，以 $m_i$ 表示从 $i$ 出发的平均首达时间。
\begin{equation}\label{eq:recurrence}
m_i=1+\frac{1}{2}m_{i-1}+\frac{1}{2}m_{i+1}.
\end{equation}
\uncover<2->{常数项是已经走完的第一步。}
\note{提醒学生两个条件期望的起点差一格。}
\end{frame}
"""})

    add("shortcourse", "计算方法课程", "Testing a sliding average", "code lst:window",
        "lst:window eq:mean", "Input|Implementation|Tests", "Nonempty windows",
        r"""\usepackage{listings}
\lstset{language=Python,basicstyle=\small\ttfamily,keywordstyle=\color{teal!70!black},
  commentstyle=\color{gray},columns=fullflexible,showstringspaces=false}""", r"""
\section{Input}
\begin{frame}{Nonempty windows}
For $k>0$, the window ending at $j$ has mean
\begin{equation}\label{eq:mean}
a_j=\frac{1}{k}\sum_{i=j-k+1}^j x_i .
\end{equation}
\end{frame}
\section{Implementation}
\begin{frame}[fragile]{Boundary checks}
\begin{lstlisting}[caption={All complete windows},label={lst:window}]
def means(x, k):
    if k < 1:
        raise ValueError("window length")
    return [sum(x[j-k:j]) / k
            for j in range(k, len(x)+1)]
\end{lstlisting}
\note{Walk through the values of j before running the first test.}
\end{frame}
\section{Tests}
\begin{frame}{Check the two extremes}
\begin{enumerate}[<+->]
\item For $k=1$, Listing~\ref{lst:window} returns the original values.
\item For $k>n$, there are no complete windows.
\end{enumerate}
\end{frame}
\appendix
\begin{frame}[fragile]{Sanity check}
Here is a test of Eq.~\eqref{eq:mean} and Listing~\ref{lst:window}.
\begin{verbatim}
assert means([2, 6, 4], 2) == [4, 5]
# Uninterpreted TeX: \label{fake} \cite{ghost}
\end{verbatim}
\end{frame}
""", cls="[aspectratio=169]{beamer}", pages=5)

    add("currents", "海洋学演讲", "A seasonal transect through the shelf", "figure fig:three",
        "fig:three tab:period", "Transects|Seasonality|Survey dates", "Three occupations",
        r"""\usecolortheme{seahorse}
\setbeamercolor{frametitle}{fg=blue!41!black,bg=cyan!5}""", r"""
\section{Transects}
\begin{frame}{Station spacing}
We return to five stations in three seasons. A fixed set of contours traces the surface layer.
\end{frame}
\section{Seasonality}
\begin{frame}{Three occupations}
\begin{figure}
\centering
\includegraphics[width=.313\linewidth]{plates/winter.png}\hfill
\includegraphics[width=.313\linewidth]{plates/summer.png}\hfill
\includegraphics[width=.313\linewidth]{plates/autumn.png}
\caption{Winter, summer and autumn transects}\label{fig:three}
\end{figure}
\note{The three fields are simulated. The orange dots mark the same stations.}
\end{frame}
\begin{frame}{Position and shape}
\begin{columns}[onlytextwidth]
\begin{column}{.50\textwidth}
\includegraphics[width=\linewidth]{plates/summer.png}
\end{column}
\begin{column}{.44\textwidth}
Take the middle panel of Figure~\ref{fig:three}.
\pause
Where is the bend most pronounced?
\end{column}
\end{columns}
\end{frame}
\section{Survey dates}
\begin{frame}{Weather windows}
\begin{table}
\caption{Seasonal stations}\label{tab:period}
\begin{tabular}{lrrr}
\toprule
Month & January & July & October\\
\midrule
Stations & 5 & 5 & 5\\
\bottomrule
\end{tabular}
\end{table}
Table~\ref{tab:period} gives the order in Figure~\ref{fig:three}.
\end{frame}
""", cls="[aspectratio=169]{beamer}", pages=5, overview=True,
        media={"plates/" + season + ".png": season for season in ("winter", "summer", "autumn")})

    add("optics", "光学研讨课", "Two paths through a thin plate", "equation eq:shift",
        "fig:rays eq:shift eq:limit", "Geometry|Projection|Limits", "Parallel faces",
        r"""\usepackage{tikz}
\setbeamertemplate{frametitle}{\vskip5pt\insertframetitle\par\color{teal!56}\hrule\vskip6pt}""", r"""
\section{Geometry}
\begin{frame}{Parallel faces}
\begin{figure}
\centering
\begin{tikzpicture}[x=.9cm,y=.67cm]
\fill[cyan!8] (-3,0) rectangle (4,-2);
\draw[teal!75] (-3,0)--(4,0) (-3,-2)--(4,-2);
\draw[gray,dashed] (0,-2.4)--(0,1.5) (1,-3.6)--(1,.4);
\draw[orange!85!red,very thick,->] (-1.3,1.3)--(0,0)--(1,-2)--(2.3,-3.3);
\draw[gray,dotted,thick] (0,0)--(3.3,-3.3);
\draw[<->] (-2.6,0)--(-2.6,-2) node[midway,right] {$d$};
\end{tikzpicture}
\caption{The emergent ray and its continuation}\label{fig:rays}
\end{figure}
\end{frame}
\section{Projection}
\begin{frame}{Resolving the displacement}
With angles measured from the normals in Figure~\ref{fig:rays},
\begin{equation}\label{eq:shift}
s=d\,\frac{\sin(i-r)}{\cos r}.
\end{equation}
\pause
What changes if the media on both sides have different indices?
\note{Discuss the limits of the parallel-ray construction.}
\end{frame}
\section{Limits}
\begin{frame}{Normal incidence}
Equation~\eqref{eq:shift} has a simple limit.
\begin{equation}\label{eq:limit}
s(0,0)=0 .
\end{equation}
\end{frame}
\appendix
\begin{frame}{Small angles}
Compare Eq.~\eqref{eq:limit} with the first-order expansion of Eq.~\eqref{eq:shift}.
\end{frame}
""", cls="[aspectratio=169]{beamer}", pages=5)

    add("codes", "法社会学", "One intake form, two coding conventions", "footnote note:recode",
        "sec:codes note:recode lst:key", "Intake|Scoring|Adjudication", "provisional",
        r"""\usepackage{listings}
\newcommand{\Code}[1]{\texttt{#1}}
\lstset{basicstyle=\small\ttfamily,columns=fullflexible}""", r"""
\section{Intake}
The first form allows multiple referrals. The second asks for a primary referral.
\section{Scoring}\label{sec:codes}
We record a provisional category before reading the outcome.\footnote{\label{note:recode}A blank
answer has code \Code{NA}. The string \Code{None} is reserved for an explicit refusal.
Compare Listing~\ref{lst:key} and the field manual \cite{manual}.}
\begin{lstlisting}[caption={Intake coding key},label={lst:key}]
[referral]
blank  = NA
refuse = None
# Form text includes literal \cite{do-not-index}
\end{lstlisting}
\section{Adjudication}
Resolve disagreements by the rule in note~\ref{note:recode}. Two missing values must remain missing.
\appendix
\section{Audit}
The distinction in Section~\ref{sec:codes} and note~\ref{note:recode} follows the second form \cite{form,manual}.
\begin{thebibliography}{2}
\bibitem{manual} Simulated Field Office. \emph{Intake Field Manual}. Fictional Survey, 2015.
\bibitem{form} Simulated Field Office. \emph{Referral Form}. Fictional Survey, 2018.
\end{thebibliography}
""", cited="manual form")

    add("archive", "中文档案编目", "民间借贷契书的装订批次与保管沿革", "table tab:catalog",
        "sec:batch tab:catalog note:stamp app:index", "批次识别|契书目录|卷尾印记", "卷角磨损",
        r"""\usepackage{tabularray}
\UseTblrLibrary{booktabs}""", r"""
\section{批次识别}\label{sec:batch}
以卷首题记和纸张尺寸核对装订批次。表~\ref{tab:catalog} 按现存页次排列。
\section{契书目录}
\begin{longtblr}[
  caption={逐页装订记录}, label={tab:catalog},
]{colspec={lrllX}, rowhead=1, row{1}={font=\bfseries}}
\toprule
卷号 & 页码 & 文种 & 印记 & 保存状况\\
\midrule
""" + "\n".join(f"{'甲乙丙丁'[i//11]} & {1+i%11} & {'借据' if i%3 else '收据'} & "
                 f"{'方印' if i%4 else '无印'} & {'卷角磨损' if i%5 == 0 else '完整'}" + r"\\"
                 for i in range(44)) + r"""
\bottomrule
\end{longtblr}
\section{卷尾印记}
表~\ref{tab:catalog} 所记方印仅指边框。\footnote{\label{note:stamp}印文残缺时仍保留边框尺寸，详见附录~\ref{app:index}。}
\appendix
\section{索引}\label{app:index}
以第~\ref{sec:batch} 节为准，注~\ref{note:stamp} 中的残印随原件编号。
""", lang="zh", pages=2)

    _save(root / "manifest.json", samples)
    return samples


def _run(args, folder: Path, timeout=150):
    p = subprocess.run(args, cwd=folder, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                       timeout=timeout, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    output = p.stdout.decode("utf8", errors="replace")
    if p.returncode:
        raise RuntimeError(" ".join(args) + "\n" + output[-1900:])
    return output


def _pdf_text(pdf: Path, pages: int) -> str:
    # TeX Live's bundled pdftotext can lack Adobe-GB1. Read all pages
    # using the locally installed PDF.js fonts and character maps.
    script = r"""
import {readFileSync} from 'node:fs';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
const base=process.cwd()+'/node_modules/pdfjs-dist/';
const pdf=await getDocument({data:new Uint8Array(readFileSync(process.argv[1])),
  cMapUrl:base+'cmaps/', cMapPacked:true, standardFontDataUrl:base+'standard_fonts/',
  verbosity:0, useSystemFonts:false}).promise;
try {
  if(pdf.numPages!==Number(process.argv[2])) throw Error('Log/PDF page mismatch');
  for(let i=1;i<=pdf.numPages;i++){
    const p=await pdf.getPage(i);
    console.log((await p.getTextContent()).items.map(x=>x.str).join(''));
    p.cleanup();
  }
} finally { await pdf.destroy() }
"""
    return _run(["node", "--input-type=module", "-e", script, str(pdf), str(pages)],
                Path(__file__).resolve().parents[1])


def _compile(entry: dict) -> dict:
    path, exp = Path(entry["file"]), entry["truth"]
    cwd = path.parent
    cmd = [entry["engine"], "-halt-on-error", "-synctex=1", "-no-shell-escape",
           "-file-line-error", "-interaction=nonstopmode", "main.tex"]
    sources = sorted(p for p in cwd.rglob("*") if p.suffix in (".tex", ".bib", ".png", ".sty"))

    def fingerprints():
        return {p.relative_to(cwd).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest() for p in sources}

    before = fingerprints()
    start = time.perf_counter()
    _run(cmd, cwd)
    if entry["bibliography"]:
        _run([entry["bibliography"], "main"], cwd)
    for run in range(2, 6):
        _run(cmd, cwd)
        log = (cwd / "main.log").read_text(encoding="utf8", errors="replace")
        if not re.search(r"Rerun to get|Rerun LaTeX|Please rerun|Label\(s\) may have changed|rerun LaTeX", log):
            break
    elapsed = round(time.perf_counter() - start, 3)
    alerts = re.findall(r"(?im)^.*(?:undefined|Missing character:|multiply defined|Overfull \\[hv]box|"
                        r"Rerun to get|Please rerun|rerun LaTeX|Label\(s\) may have changed).*$", log)
    if before != fingerprints():
        raise RuntimeError("Source bytes changed during compilation")
    if alerts:
        raise RuntimeError("\n".join(alerts))
    aux = "\n".join(p.read_text(encoding="utf8") for p in sorted(cwd.rglob("*.aux")))
    seen = set(re.findall(r"\\newlabel\{([^}]+)\}", aux))
    missing = set(exp["labels"]) - seen
    if missing:
        raise RuntimeError(f"Absent from aux: {sorted(missing)}")
    numbers = {key: [num, page] for key, num, page in re.findall(
        r"\\newlabel\{([^}]+)\}\{\{([^{}]*)\}\{([^{}]+)\}", aux) if key in exp["labels"]}
    for key, expected in exp["numbers"].items():
        if key not in numbers or numbers[key][0] != expected:
            raise RuntimeError(f"Expected {key}={expected} in aux, found {numbers.get(key)}")
    contents = "\n".join(line for line in aux.splitlines() if r"\@writefile{toc}" in line)
    for heading in exp["heads"]:
        if heading not in contents:
            raise RuntimeError("Missing heading in ToC data " + heading)
    refs = (cwd / "main.bbl") if entry["bibliography"] else path
    for key in exp["cited"]:
        if "{"+key+"}" not in aux or "{"+key+"}" not in refs.read_text(encoding="utf8"):
            raise RuntimeError("Unconfirmed key " + key)
    pages = int(re.search(r"Output written on main\.pdf \((\d+) page", log)[1])
    text = _pdf_text(cwd / "main.pdf", pages)
    if pages < exp["minPages"] or "".join(exp["visible"].split()) not in "".join(text.split()):
        raise RuntimeError(f"PDF witness failed: {pages} pages, expected {exp['visible']}\n{text[:420]}")
    _portable_index(cwd)
    index = gzip.decompress((cwd / "main.synctex.gz").read_bytes())
    if b"main.tex" not in index or not re.search(rb"(?m)^\{1\r?$", index):
        raise RuntimeError("SyncTeX lacks main input or first sheet")
    local = [line[2:].rstrip() for line in re.findall(rb"(?m)^Input:\d+:(\./[^\r\n]+)", index)]
    encodings = {}
    for filename in before:
        if not filename.endswith(".tex"):
            continue
        # TeX Live 2023 on Chinese Windows writes some paths in the ANSI
        # code page. Preserve the original bytes and report the actual match.
        encoding = next((codec for codec in ("utf8", "gb18030") if filename.encode(codec) in local), None)
        if not encoding:
            raise RuntimeError("Missing SyncTeX input " + filename)
        encodings[filename] = encoding
    return dict(id=entry["id"], labels=numbers, citations=exp["cited"], witness=exp["visible"],
                syncInputs=encodings, headings=exp["heads"],
                sourceSHA256=before, pages=pages, pdfBytes=(cwd / "main.pdf").stat().st_size,
                passes=run, elapsedSec=elapsed, tools=[entry["engine"], entry["bibliography"]])


def _compile_edit(entry, change, expected):
    """Only invoked with a fresh corpus in this process, never user input."""
    original = Path(entry["file"]).parent
    with tempfile.TemporaryDirectory(prefix="texline-synthetic-edit-") as tmp:
        cwd = Path(tmp).resolve() / entry["id"]
        # Retain resolved bibliography and aux files but not earlier renders.
        shutil.copytree(original, cwd, ignore=shutil.ignore_patterns("main.pdf", "main.synctex.gz"))
        src = (cwd / change["relative"]).resolve()
        if not src.is_relative_to(cwd) or src.suffix != ".tex":
            raise ValueError("Unexpected edit path")
        before = src.read_bytes()
        literal = change["literal"].encode()
        new = literal.replace(change["title"].encode(), change["replacement"].encode())
        if before.count(literal) != 1:
            raise ValueError("Ambiguous edit")
        src.write_bytes(before.replace(literal, new))
        start = time.perf_counter()
        _run([entry["engine"], "-halt-on-error", "-synctex=1", "-no-shell-escape",
              "-file-line-error", "-interaction=nonstopmode", "main.tex"], cwd)
        log = (cwd / "main.log").read_text(encoding="utf8", errors="replace")
        if re.search(r"(?im)undefined|Missing character:|multiply defined|Overfull \\[hv]box", log):
            raise RuntimeError("New warnings after heading edit")
        aux = "\n".join(p.read_text(encoding="utf8") for p in cwd.rglob("*.aux"))
        if change["replacement"] not in aux or any(r"\newlabel{" + s + "}" not in aux for s in entry["truth"]["labels"]):
            raise RuntimeError("Changed heading or label missing from aux")
        counted = int(re.search(r"Output written on main\.pdf \((\d+) page", log)[1])
        if counted != expected["pages"] or not (cwd / "main.pdf").stat().st_size:
            raise RuntimeError("Unexpected page count after edit")
        return dict(pages=counted, elapsedSec=round(time.perf_counter()-start, 3),
                    file=change["relative"], sha256=hashlib.sha256(src.read_bytes()).hexdigest())


def _graph(root: Path, edit=False):
    # Run the actual project loader against strictly in-memory fixture buffers.
    # No native bridge or file access is available to the scanner.
    script = r"""
const fs = require('node:fs'), path = require('node:path'), {buildSync}=require('esbuild');
const load=name=>{
  const code=buildSync({entryPoints:['src/features/'+name+'.ts'], write:false,
    bundle:true, format:'cjs', platform:'node', target:'node22'}).outputFiles[0].text;
  const api = {exports:{}};
  Function('exports','module','require',code)(api.exports,api,require);
  return api.exports;
};
const {loadPaperGraph}=load('paperMap/load'), edit=process.argv[2]==='edit';
const root=process.argv[1], results = [], assert=require('node:assert/strict');
const compiled=path.join(root,'compiled.json');
const truth=fs.existsSync(compiled)?JSON.parse(fs.readFileSync(compiled,'utf8')):[];
const {parseAuxLabels}=load('../pdf/pointToCite');
const {previewTable}=load('paperMap/objectModel');
const {EditorState}=require('@codemirror/state'), {history,undo,redo}=require('@codemirror/commands');
const modules=edit&&Object.assign({},...['collaboration/reviewModel','collaboration/bibSource',
  'visual/tableSource','visual/figureSource','visual/formulaSource'].map(load));
function inspectObject(n, raw, report){
  if(n.kind==='table'){
    const m=modules.parseTableSource(raw);
    assert.equal(modules.patchTableSource(m,[]).latex,raw);
    const v={kind:n.kind,env:n.env,mode:m.mode};
    report.push(v);
    const cell=m.rows.flatMap(r=>r.cells).find(c=>c.editable&&/^\d+(\.\d+)?$/.test(raw.slice(c.from,c.to)));
    if(!modules.canEditTable(m)||!cell) return;
    const x=cell.to-1, next=raw[x]==='5'?'6':'5';
    const revised=modules.patchTableSource(m,[{from:cell.from,to:cell.to,insert:raw.slice(cell.from,x)+next}]);
    assert.equal(revised?.latex,raw.slice(0,x)+next+raw.slice(cell.to));
    v.localChange='cell';
  } else if(n.kind==='figure'&&/^figure\*?$/.test(n.env)){
    const p=modules.parseExistingFigureEnv(raw);
    assert.equal(modules.buildMultiFigureLatex(p),raw);
    const v={kind:n.kind,env:n.env,mode:p.readOnly?'readonly':'parsed'};
    report.push(v);
    if(!p.readOnly&&p.mainCaption&&raw.indexOf(p.mainCaption)===raw.lastIndexOf(p.mainCaption)){
      assert.equal(modules.buildMultiFigureLatex({...p,mainCaption:p.mainCaption+' v2'}),
        raw.replace(p.mainCaption,p.mainCaption+' v2'));
      v.localChange='caption';
    }
  } else if(n.kind==='equation'&&!n.row&&/^align\*?$/.test(n.env)){
    const p=modules.parseExistingFormulaEnv(raw);
    assert.ok(p);
    assert.equal(modules.planFormula(p.env,p.rows,false,p.rows)?.latex,raw);
    const rows=structuredClone(p.rows);
    assert.ok(rows[0][1].includes('F_0'));
    rows[0][1]=rows[0][1].replace('F_0','F_{0}');
    assert.equal(modules.planFormula(p.env,rows,false,p.rows)?.latex,raw.replace('F_0','F_{0}'));
    report.push({kind:n.kind,env:n.env,mode:'parsed',localChange:'cell'});
  }
}
(async()=>{
for(const s of JSON.parse(fs.readFileSync(path.join(root,'manifest.json'),'utf8'))){
  const home=path.dirname(s.file), e=s.truth, issues=[], files=new Map(), auxText=[];
  const key=p=>path.resolve(p).replaceAll('\\','/');
  for (const rel of fs.readdirSync(home,{recursive:true})) if (/\.(tex|bib|aux)$/.test(rel)) {
    const p=path.join(home,rel);
    if (rel.endsWith('.aux')) auxText.push(fs.readFileSync(p,'utf8'));
    else files.set(key(p),fs.readFileSync(p,'utf8'));
  }
  const seen=new Set();
  const read=p=>{const id=key(p);seen.add(id);return files.get(id)};
  const reload=aux=>loadPaperGraph({lang:s.lang,rootPath:s.file,active:s.file,aux,
    current:()=>true,readBuffer:read,cached:()=>undefined});
  const graph=await reload();
  const matches=k=>graph.nodes.filter(n=>n.key===k||n.label===k||n.labels?.includes(k));
  const selected=matches(s.expect)[0];
  if(graph.truncated||graph.unresolved.length||graph.edges.some(x=>x.origin==='inferred'))
    issues.push({truncated:graph.truncated,unresolved:graph.unresolved,coverage:graph.coverage?.issues});
  for(const p of files.keys()) if(!seen.has(p)) issues.push('Unread '+p);
  for(const k of [...e.labels,...e.cited]) if(matches(k).length!==1)
    issues.push('Expected exactly one '+k+', found '+matches(k).length);
  const explicit=graph.edges.filter(edge=>edge.origin==='explicit');
  for(const [k,count] of Object.entries(e.links)){
    const kind=e.cited.includes(k)?'cite':'ref';
    const edges=explicit.filter(edge=>edge.to===matches(k)[0]?.id&&edge.key===k&&edge.kind===kind);
    if(edges.length!==count) issues.push('Expected '+count+' links for '+k+', found '+edges.length);
    for(const edge of edges) if(!files.get(key(edge.filePath))?.split(/\r?\n/)[edge.line-1]?.includes(k))
      issues.push('Inaccurate link evidence at '+edge.filePath+':'+edge.line);
  }
  if(explicit.some(edge=>!(edge.key in e.links))) issues.push('Unexpected explicit link');
  for(const h of e.heads) if(!graph.nodes.some(n=>n.kind==='section'&&n.title===h))
    issues.push('Missing heading '+h);
  if(selected?.kind!==s.kind||key(selected.filePath)!==key(path.join(home,e.location)))
    issues.push('Focus mismatch '+selected?.kind+' '+selected?.filePath);
  const hits=graph.edges.filter(edge=>edge.origin==='explicit'&&edge.to===selected?.id&&edge.key===s.expect);
  if(hits.length<e.minHits) issues.push('Explicit links '+hits.length+' of '+e.minHits);
  if(selected){
    const fragment=files.get(key(selected.filePath)).split(/\r?\n/).slice(selected.startLine-1,selected.endLine).join('\n');
    if(!fragment.includes(s.expect)) issues.push('Target label outside source span');
  }
  const row={id:s.id,nodes:graph.nodes.length,edges:graph.edges.length,explicit:explicit.length,hits:hits.length,
    files:files.size,start:selected?.startLine,end:selected?.endLine,issues};
  results.push(row);
  if(selected?.kind==='table'){
    // Keep the semantic oracle separate from rendering. A confirmed region
    // from the real PDF still takes precedence in the actual WebView.
    const witnesses={
      'db-sensors':['-0.154','-0.258'],
      'db-gloss':['chuán','míngtiān','dào','dùkǒu'],
      'db-commutes':['(0.018)','(0.020)','(0.88)','(0.85)'],
      'db-turnout':['Open','79','14'],
      'db-followup':['01','35','32','On schedule'],
      'db-archive':['甲','1','收据','无印','卷角磨损'],
    };
    const raw=selected.snippet, preview=previewTable(raw,7,10), wanted=witnesses[s.id];
    row.tableModel=preview?'structured':'source';
    if(!wanted||!wanted.every(v=>raw.includes(v))) issues.push('Missing source values');
    else if(preview){
      const found=preview.rows.some(cells=>cells.some((_,i)=>wanted.every((v,j)=>
        cells[i+j]?.text===v&&cells[i+j].column===cells[i].column+j)));
      if(!found) issues.push('Selected values moved or missing from preview row');
    } else if(!s.sourceFallback) issues.push('Unexpected source fallback');
  }
  const expected=truth.find(r=>r.id===s.id)?.labels;
  if(expected) {
    const numbered=await reload(parseAuxLabels(auxText));
    row.numbered=[];
    for(const [k,[number,page]] of Object.entries(expected)){
      const node=numbered.nodes.find(n=>n.labels?.includes(k));
      if((node?.number||'')!==number||node?.page!==page)
        issues.push({key:k,expected:[number,page],actual:[node?.number,node?.page]});
      else row.numbered.push(k);
    }
  }
  if(!edit) continue;
  try {
    // Simulate a review edit on an uncommitted document. A literal heading
    // in the authored fixture is the oracle, independent of node offsets.
    const title=e.heads[0], replacement=s.lang==='zh'?'分组复核':'Field revision';
    const node=graph.nodes.find(n=>n.kind==='section'&&n.title===title);
    const file=key(node.filePath), old=files.get(file);
    const literal=['\\chapter{','\\section{'].map(v=>v+title+'}').find(v=>old.includes(v));
    assert.ok(literal&&old.indexOf(literal)===old.lastIndexOf(literal));
    const from=old.indexOf(literal)+literal.indexOf('{')+1, to=from+title.length;
    const expected=old.replace(literal,literal.replace(title,replacement));
    const anchor=modules.createTextAnchor(old,from,to,path.relative(home,file));
    const hit=modules.resolveTextAnchor(old,anchor);
    assert.deepEqual([hit.status,hit.from,hit.to],['anchored',from,to]);
    assert.equal(modules.resolveTextAnchor(expected,anchor).status,'detached');
    let state=EditorState.create({doc:old,extensions:[history()]});
    const dispatch=tr=>{state=tr.state;files.set(file,state.doc.toString())};
    dispatch(state.update({changes:{from:hit.from,to:hit.to,insert:replacement}}));
    assert.equal(files.get(file),expected);
    const changed=await reload();
    assert.ok(changed.nodes.some(n=>n.kind==='section'&&n.title===replacement));
    assert.ok(!changed.truncated&&!changed.unresolved.length);
    for(const op of [undo,redo,undo]){
      assert.ok(op({state,dispatch}));
      assert.equal(files.get(file),op===undo?old:expected);
    }
    assert.deepEqual(await reload(),graph);
    row.change={relative:path.relative(home,file),literal,title,replacement};
    row.objects=[];
    for(const n of graph.nodes) if(n.snippet) inspectObject(n,n.snippet,row.objects);
    for(const [p,raw] of files) if(p.endsWith('.bib')) {
      for(const entry of modules.parseBibEntries(raw)){
        assert.equal(modules.patchBibEntryInSource(raw,entry,{}),raw);
        const t=entry.fields.title;
        if(!t||!raw.includes(t)||raw.indexOf(t)!==raw.lastIndexOf(t)) continue;
        assert.equal(modules.patchBibEntryInSource(raw,entry,{title:t+' II'}),raw.replace(t,t+' II'));
        row.objects.push({kind:'reference',key:entry.key,localChange:'title'});
      }
    }
  } catch(err){ issues.push(String(err.stack).slice(0,1200)); }
}
console.log(JSON.stringify(results));
})().catch(e=>{console.error(e.stack);process.exitCode=1});
"""
    result = _run(["node", "-e", script, str(root), "edit" if edit else "graph"],
                  Path(__file__).resolve().parents[1])
    return json.loads(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("--compile", action="store_true")
    parser.add_argument("--graph", action="store_true")
    parser.add_argument("--edit", action="store_true", help="Exercise review, undo, reopen and source patch APIs")
    args = parser.parse_args()
    root = args.root.resolve()
    projects = generate(root)
    failures = []
    if args.compile:
        reports = []
        for item in projects:
            try:
                report = _compile(item)
                print(item["id"], report["pages"], "pages", report["elapsedSec"], "s", flush=True)
            except (OSError, RuntimeError, subprocess.TimeoutExpired, ValueError) as error:
                report = dict(id=item["id"], error=str(error))
                print(item["id"], str(error), flush=True)
                failures.append("compile/" + item["id"])
            reports.append(report)
            _save(root / "compiled.json", reports)
    if args.graph or args.edit:
        results = _graph(root, args.edit)
        _save(root / "graph.json", results)
        for row in results:
            print(row["id"], row["issues"] or "graph OK", flush=True)
            if row["issues"]:
                failures.append("graph/" + row["id"])
    if args.edit and args.compile:
        for project, result, report in zip(projects, results, reports):
            if result["issues"] or "error" in report:
                continue
            try:
                report["edited"] = _compile_edit(project, result["change"], report)
                print(project["id"], "edited heading compiled", flush=True)
            except (OSError, RuntimeError, subprocess.TimeoutExpired, ValueError) as error:
                report["editError"] = str(error)
                print(project["id"], str(error), flush=True)
                failures.append("edit/" + project["id"])
            _save(root / "compiled.json", reports)
    print(f"{len(projects)} synthetic projects, failures {failures}", flush=True)
    if failures:
        sys.exit(1)


if __name__ == "__main__":
    main()
