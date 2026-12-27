"""Hand-authored, synthetic doctoral fixtures for Paper Map and the native gallery.

python -B tools/doctoral_samples_a.py NEW_DIRECTORY --compile --graph [--edited-root SECOND_NEW_DIRECTORY]

Use an isolated checkout. Only documents generated in this invocation are compiled.
Requires TeX Live, pdftotext and, for --graph, local Node and esbuild. Conference
archetypes do not redistribute or claim to test the corresponding official styles.
"""

from __future__ import annotations

import argparse
from collections import Counter
import gzip
import hashlib
import json
from pathlib import Path
import re
import subprocess

if __package__:
    from .paper_map_samples import compile_sample
else:
    from paper_map_samples import compile_sample


def _write(path: Path, data) -> None:
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf8')


def generate(root: Path) -> list[dict]:
    root = Path(root).resolve()
    root.mkdir(parents=True, exist_ok=True)
    if any(root.iterdir()):
        raise FileExistsError('Expected a new or empty output directory')
    samples, truth = [], {}

    def add(slug, field, title, focus, headings, labels, refs, phrase, packages, body, *,
            cls='{article}', extras=None, intro=r'\maketitle', overview=False,
            cites='', numbers=None, children=None, eol='\n'):
        name = 'da-' + slug
        folder = root / name
        folder.mkdir()
        source = folder / 'main.tex'
        frontmatter = (r'\begin{document}' if cls.endswith('{revtex4-2}') else
                       r'\begin{document}' + '\n' + r'\begin{frontmatter}' if cls.endswith('{elsarticle}') else '')
        begin = '' if frontmatter else r'\begin{document}'
        tex = rf"""% !TeX program = pdflatex
% Original synthetic teaching example. All measurements and catalogues are simulated.
\documentclass{cls}
{packages.strip()}
{frontmatter}
\title{{{title}}}
\author{{Synthetic study}}
\date{{}}
{begin}
{intro}
{body.strip()}
\end{{document}}
"""
        source.write_text(tex, encoding='utf8', newline=eol)
        for leaf, content in (extras or {}).items():
            path = folder / leaf
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content.strip() + '\n', encoding='utf8', newline=eol)
        focus_kind, key = focus.split()
        samples.append(dict(id=name, field=field, title=title, kind=focus_kind, expect=key,
                            level='overview' if overview else 'relations', file=str(source),
                            engine='pdflatex', lang='en'))
        # Authored independently of both TeXline and the TeX outputs.
        truth[name] = {
            'class': cls, 'headings': headings.split('|'), 'labels': labels.split(),
            'refs': dict(Counter(refs.split())), 'cites': dict(Counter(cites.split())),
            'children': children or {}, 'numberPage': numbers or {}, 'pdfText': phrase,
            'files': ['main.tex', *(extras or {}).keys()],
        }

    add('moments', '随机矩阵', 'Trace moments of a sample covariance', 'equation eq:b',
        'Sampling|First moment|Centering|Finite variance',
        'lem:trace eq:a eq:b eq:center', 'eq:a eq:b lem:trace eq:b eq:center',
        'Finite variance', r"""
\usepackage{amssymb}
\newtheorem{lemma}{Lemma}
\allowdisplaybreaks
""", r"""
\section{Sampling}
Write $S=XX^\top/n$ for a real $p$ by $n$ matrix $X$ with independent,
identically distributed entries of mean zero and variance one.
Equations~\eqref{eq:a} and~\eqref{eq:b} use only the second moment.
\begin{lemma}\label{lem:trace}
The normalized trace of $S$ has expectation one.
\end{lemma}
\clearpage
\section{First moment}
\begin{proof}[Proof of Lemma~\ref{lem:trace}]
Expanding the trace and taking expectations gives
\setcounter{equation}{16}
\begin{align}
\operatorname{tr}S &= \frac{1}{n}\sum_{i=1}^p\sum_{j=1}^n X_{ij}^2 \label{eq:a}\displaybreak[4]\\
\mathbb E\operatorname{tr}S &= p. \label{eq:b}
\end{align}
Division by $p$ completes the argument.
\end{proof}
\section{Centering}
Equation~\eqref{eq:b} suggests the centered statistic
\begin{equation}\label{eq:center}
T=\frac{1}{p}\operatorname{tr}S-1.
\end{equation}
\section{Finite variance}
If the fourth moment is finite, independence gives
$\operatorname{Var}(T)=\operatorname{Var}(X_{11}^2)/(np)$
for the statistic in~\eqref{eq:center}.
""", cls='{amsart}', numbers={'eq:a': ['17', '2'], 'eq:b': ['18', '3']})

    add('projection', '泛函分析', 'Orthogonal projections in finite dimension', 'theorem thm:split',
        'Projections|Normal equations|Distance|An example',
        'eq:normal thm:split eq:min sec:example', 'eq:normal thm:split thm:split eq:min thm:split',
        'Normal equations', r"""
\usepackage{import,amssymb}
\newtheorem{theorem}{Theorem}[chapter]
""", r"""
\tableofcontents
\chapter{Projections}
Let $P=P^\top=P^2$ on a real Euclidean space.
\inputfrom{parts/}{normal.tex}
\chapter{Distance}
By Theorem~\ref{thm:split}, the unique nearest vector to $x$ in the image of $P$ is $Px$.
\begin{equation}\label{eq:min}
\min_{y=Py}\|x-y\|^2=\|(I-P)x\|^2.
\end{equation}
\appendix
\chapter{An example}\label{sec:example}
For $P=\operatorname{diag}(1,0)$, equation~\eqref{eq:min} gives $x_2^2$.
Theorem~\ref{thm:split} holds even for $P=0$.
""", cls='{amsbook}', extras={
            'parts/normal.tex': r"""
% !TeX root = ../main.tex
\section{Normal equations}
If $y=Py$, then
\begin{equation}\label{eq:normal}
\langle x-Px,y\rangle=\langle x,P(I-P)y\rangle=0.
\end{equation}
\subinputfrom{proofs/}{distance.v2.tex}
""",
            'parts/proofs/distance.v2.tex': r"""
% !TeX root = ../../main.tex
\begin{theorem}[Pythagorean identity]\label{thm:split}
For every $y=Py$ one has $\|x-y\|^2=\|x-Px\|^2+\|Px-y\|^2$.
\end{theorem}
\begin{proof}
Expand the square and use~\eqref{eq:normal} with $Px-y$.
This proves Theorem~\ref{thm:split}.
\end{proof}
"""})

    add('regression', '统计推断', 'Blocked experiments with repeated measurements', 'table tab:fit',
        'Design|Coefficients|Uncertainty|Repeated measures',
        'eq:model tab:fit', 'eq:model tab:fit tab:fit',
        'Repeated measures', r"""
\usepackage{amsmath,booktabs,makecell,multirow,threeparttable,siunitx}
\usepackage[margin=25mm]{geometry}
\newcommand{\sig}[1]{\textsuperscript{#1}}
""", r"""
\section{Design}
We record a change score $Y_{it}$ for subject $i$ in period $t$.
The fitted equation for the pooled analysis is
\begin{equation}\label{eq:model}
Y_{it}=\alpha+\beta D_i+\delta_t+\varepsilon_{it}.
\end{equation}
\section{Coefficients}
Table~\ref{tab:fit} compares two strata against the pooled model in~\eqref{eq:model}.
\begin{table*}[t]
\centering
\begin{threeparttable}
\caption[Trial estimates]{Estimates of \textbf{change} by stratum}
\label{tab:fit}
\begin{tabular}{llS[table-format=1.3]cc}
\toprule
\multirow{2}{*}{Stratum} & \multirow{2}{*}{Term} & {\multirow{2}{*}{Mean}}
 & \multicolumn{2}{c}{\makecell{Treatment \\ effect}} \\
\cmidrule(lr){4-5}
 & & & Adjusted & Raw \\
\midrule
\multirow{2}{*}{North} & Estimate & 1.275 & 0.120\sig{*} & 0.144\sig{*} \\
 & Std.\ error & & (0.044) & (0.052) \\[4pt] % planned separation
\multirow{2}{*}{South} & Estimate & 1.092 & 0.071 & 0.063 \\
 & Std.\ error & & (0.058) & (0.061) \\
\addlinespace
Pooled & Estimate & 1.184 & 0.096\tnote{a} & 0.104 \\
\bottomrule
\end{tabular}
\begin{tablenotes}\footnotesize
\item[a] Period indicators included. An asterisk denotes a two-sided $p<0.05$.
\end{tablenotes}
\end{threeparttable}
\end{table*}
\section{Uncertainty}
Standard errors in Table~\ref{tab:fit} are clustered by subject.
\section{Repeated measures}
Each subject contributes one observation per period.
""", eol='\r\n')

    add('dual', '凸优化', 'A constrained quadratic in two variables', 'equation eq:budget',
        'Constraint|Stationarity|Solution|Perturbation',
        'eq:kkt eq:grad eq:budget eq:answer eq:cost', 'eq:grad eq:budget eq:answer eq:cost eq:budget',
        'Perturbation', r"""
\usepackage{amsmath,amssymb}
""", r"""
\section{Constraint}
Minimize $(x^2+y^2)/2$ subject to $x+y=b$.
\section{Stationarity}
\begin{subequations}\label{eq:kkt}
\begin{alignat}{2}
x &= \lambda, \qquad &y &= \lambda, \label{eq:grad}\\
\intertext{while primal feasibility requires}
x &+ y = b. && \label{eq:budget}
\end{alignat}
\end{subequations}
\section{Solution}
Substituting~\eqref{eq:grad} in~\eqref{eq:budget} gives
\begin{gather}
x=y=b/2, \label{eq:answer}\\
x-y=0, \notag\\
f^\star(b)=b^2/4. \tag{C}\label{eq:cost}
\end{gather}
\section{Perturbation}
The optimizer in~\eqref{eq:answer} varies linearly.
The cost in~\eqref{eq:cost} depends on the square of the right side of~\eqref{eq:budget}.
""", numbers={'eq:grad': ['1a', '1'], 'eq:budget': ['1b', '1'], 'eq:cost': ['C', '1']})

    # A single citation network with a long appendix counts as one specimen.
    def inventory(prefix, n):
        return '\n'.join(
            rf"@misc{{{prefix}{i:03},author={{{{Simulated Archive {prefix}}}}},"
            rf"title={{Instrument run {{{prefix}-{i:03}}}}},year={{{2000+i%21}}},"
            rf"note={{Synthetic calibration record, batch {i//10}}}}}" for i in range(n))

    runs = [f'run{i:03}' for i in range(1, 121)]
    add('archive', '实验设计', 'Cross-checks in a calibration archive', 'reference run000',
        'Archive|Pairs|Drift|Repeatability|Inventory', 'sec:pairs', 'sec:pairs',
        'Repeatability', r"""
\usepackage[numbers,sort&compress]{natbib}
\usepackage[margin=24mm]{geometry}
""", r"""
\section{Archive}
The reference run appears in each block of the simulation~\citep[see][entry 1]{run000,ctrl000}.
\section{Pairs}\label{sec:pairs}
We paired the sample with the same controller record~\citep{run000,ctrl001}.
\section{Drift}
After recentering, we compared the traces with the record cited in Section~\ref{sec:pairs}.
The original catalogue is retained for this comparison~\citep*{ctrl000,run000}.
\section{Repeatability}
The baseline used a second sensor~\citep{run000,ctrl002}.
\appendix
\section{Inventory}
The independent runs appear in consecutive batches.
""" + '\n'.join(r'Batch ' + str(i//10+1) + r'~\citep{' + ','.join(runs[i:i+10]) + '}.'
                for i in range(0, len(runs), 10)) + r"""
\bibliographystyle{unsrtnat}
\bibliography{archive/runs,controls}
""", extras={'archive/runs.bib': inventory('run', 121), 'controls.bib': inventory('ctrl', 3)},
        cites='run000 ctrl000 run000 ctrl001 ctrl000 run000 run000 ctrl002 ' + ' '.join(runs))

    add('routing', '机器学习 · NeurIPS 结构', 'Routing sparse mixture layers', 'algorithm alg:route',
        'Scores|Capacity|Routing|Supplement',
        'eq:top alg:route sec:supp', 'eq:top alg:route sec:supp alg:route',
        'Capacity', r"""
% Single-column anonymized paper structure, using article rather than a conference style.
\usepackage[textwidth=5.5in,textheight=9in]{geometry}
\usepackage{amsmath,algorithm,algpseudocode}
""", r"""
\begin{abstract}
We examine when a deterministic tie break sends too many tokens to one expert.
An overflow queue holds the tokens that miss their first choice.
\end{abstract}
\section{Scores}
For token $i$ choose the first maximizer among $m$ expert scores.
\begin{equation}\label{eq:top}
j_i=\min\operatorname*{arg\,max}_{1\le j\le m} s_{ij}.
\end{equation}
\section{Capacity}
Every expert can accept at most $K$ tokens.
We apply~\eqref{eq:top} in input order, as specified in Algorithm~\ref{alg:route}.
\section{Routing}
\begin{algorithm}
\caption{One pass with an overflow queue}\label{alg:route}
\begin{algorithmic}[1]
\Require assignments $j_1,\dots,j_n$ and capacity $K$
\State Start with empty queues $Q_1,\dots,Q_m$ and $R$
\For{$i=1,\dots,n$}
  \If{$|Q_{j_i}|<K$}
    \State Append $i$ to $Q_{j_i}$
  \Else
    \State Append $i$ to $R$
  \EndIf
\EndFor
\State \Return $R$
\end{algorithmic}
\end{algorithm}
See Section~\ref{sec:supp} for a check at the capacity boundary.
\appendix
\input supplement
""", extras={'supplement.tex': r"""
% !TeX root = main.tex
\section{Supplement}\label{sec:supp}
With one expert and $K=1$, Algorithm~\ref{alg:route} sends the second token to $R$.
An empty batch leaves the overflow queue empty.
"""})

    add('batch', '机器学习 · ICML 结构', 'Packing sequences under a token budget', 'algorithm alg:pack',
        'Input|Packing|Example|Audit',
        'alg:pack eq:tokens', 'alg:pack alg:pack eq:tokens',
        'Packing', r"""
% Compact two-column conference structure, no official style files.
\usepackage[margin=18mm]{geometry}
\usepackage[ruled,vlined,linesnumbered]{algorithm2e}
""", r"""
\section{Input}
The lengths $\ell_i$ are positive integers no larger than $B$.
We require the original input order in each batch.
\section{Packing}
Algorithm~\ref{alg:pack} closes a batch only when the next sequence would exceed the budget.
\begin{algorithm}[ht]
\caption{Batch assignment}\label{alg:pack}
\KwIn{Lengths $\ell_1,\ldots,\ell_n$ and budget $B$}
\KwOut{Batch indices $b_i$}
$k\gets 1$, $u\gets 0$\;
\For{$i=1,\ldots,n$}{
  \If{$u+\ell_i>B$}{
    $k\gets k+1$\;
    $u\gets 0$\;
  }
  $b_i\gets k$\;
  $u\gets u+\ell_i$\;
}
\end{algorithm}
\section{Example}
For $B=8$ and lengths $(3,5,2)$, Algorithm~\ref{alg:pack} returns $(1,1,2)$.
\section{Audit}
\begin{equation}\label{eq:tokens}
U_k = \sum_{i:b_i=k}\ell_i .
\end{equation}
Every value in~(\ref{eq:tokens}) must be at most eight in this example.
""", cls='[twocolumn]{article}')

    add('streams', '系统研究 · ACM', 'Testing a streaming counter', 'code lst:events',
        'Window|Accumulator|Replay|Invariants',
        'lst:events eq:total', 'lst:events lst:events eq:total',
        'Accumulator', r"""
\settopmatter{printacmref=false}
\setcopyright{none}
\renewcommand\footnotetextcopyrightpermission[1]{}
\usepackage{listings}
\lstset{basicstyle=\small\ttfamily,columns=fullflexible,keepspaces=true,commentstyle=\upshape}
""", r"""
\section{Window}
Every batch contains nonnegative increments or a distinguished reset marker.
Listing~\ref{lst:events} reports the count after each event.
\section{Accumulator}
\begin{lstlisting}[language=Python,caption={Replay within a window},label={lst:events}]
def replay(events):
    count = 0
    for x in events:
        # literal \cite{ghost}, \ref{ghost}
        count = 0 if x is None else count + x
        yield count
\end{lstlisting}
\section{Replay}
With events $(2,1,\mathrm{None},4)$ the trace from Listing~\ref{lst:events} is $(2,3,0,4)$.
\section{Invariants}
\begin{equation}\label{eq:total}
C_t=\sum_{s=r+1}^{t}x_s.
\end{equation}
Here $r$ denotes the most recent reset, or zero if none has occurred.
The value in~(\ref{eq:total}) is zero on a reset.
""", cls='[sigconf,nonacm,balance=false]{acmart}', intro=r"""
\affiliation{\institution{Simulated Systems Lab}\city{Test City}\country{Test Region}}
\begin{abstract}
A deterministic replay catches counter resets at a batch boundary.
\end{abstract}
\maketitle
""")

    add('margin', '表征学习 · ICLR 结构', 'Margins under representation rescaling', 'theorem prop:scale',
        'Definitions|Rescaling|Boundary case|Reproduction',
        'eq:margin prop:scale lst:check', 'eq:margin prop:scale prop:scale lst:check',
        'Boundary case', r"""
% Workshop-style proposition and reproducibility appendix, article class.
\usepackage[textwidth=5.5in]{geometry}
\usepackage{amsmath,amsthm}
\usepackage[draft,newfloat]{minted}
\newtheorem{proposition}{Proposition}
""", r"""
\section{Definitions}
For a binary response $y\in\{-1,1\}$ let
\begin{equation}\label{eq:margin}
m(x)=y\,w^\top x.
\end{equation}
\section{Rescaling}
\begin{proposition}[Positive homogeneity]\label{prop:scale}
For any $c>0$ the sign of $m(cx)$ is the sign of $m(x)$.
\end{proposition}
\begin{proof}
By~\eqref{eq:margin}, $m(cx)=c\,m(x)$.
\end{proof}
\section{Boundary case}
Proposition~\ref{prop:scale} includes zero margins.\footnote{We use the convention
$\operatorname{sign}(0)=0$ and treat all tied outputs as a separate class.}
\appendix
\section{Reproduction}
Listing~\ref{lst:check} checks the equality in Proposition~\ref{prop:scale} for a single coordinate.
\begin{listing}[ht]
\begin{minted}[linenos]{python}
# The string "\label{ghost}" is a test value.
x, c, w, y = -3, 2, 4, -1
assert y * w * (c * x) == c * (y * w * x)
\end{minted}
\caption{Integer test vector}\label{lst:check}
\end{listing}
""")

    add('paths', '通信工程 · IEEE', 'Reachability in a sensor network', 'figure fig:paths',
        'Topology|Routes|Failure|Recovery',
        'fig:before fig:after fig:paths',
        'fig:paths fig:before fig:after fig:paths fig:after',
        'Two routes from A to E through distinct relays', r"""
\usepackage[caption=false,font=footnotesize]{subfig}
\usepackage{tikz}
\definecolor{sea}{HTML}{007F83}
\definecolor{ink}{HTML}{2A4E80}
\tikzset{hub/.style={draw=ink,fill=white,circle,minimum size=6mm,inner sep=1pt},
         lane/.style={line width=1.5pt,draw=sea}}
""", r"""
\section{Topology}
In Fig.~\ref{fig:paths} the source and destination lie on opposite ends of a chain of relays.
\section{Routes}
\begin{figure*}[t]
\centering
\subfloat[Relay C active\label{fig:before}]{%
\begin{tikzpicture}[x=1.2cm,y=.95cm]
\draw[lane] (0,0) -- (2,1) -- (4,0) -- (6,0);
\draw[gray!65,dashed] (2,1) -- (3,-1) -- (6,0);
\foreach \x/\y/\v in {0/0/A,2/1/B,4/0/C,3/-1/D,6/0/E}
\node[hub] at (\x,\y) {\v};
\end{tikzpicture}}\hfill
\subfloat[Relay C offline\label{fig:after}]{%
\begin{tikzpicture}[x=1.0cm,y=.95cm]
\draw[lane] (0,0) -- (2,1) -- (3,-1) -- (6,0);
\draw[orange,densely dashed] (2,1) -- (4,0) -- (6,0);
\foreach \x/\y/\v in {0/0/A,2/1/B,3/-1/D,6/0/E}
\node[hub] at (\x,\y) {\v};
\node[hub,draw=orange,text=orange] at (4,0) {C};
\end{tikzpicture}}
\caption{Two routes from A to E through distinct relays}
\label{fig:paths}
\end{figure*}
The initial route in Fig.~\ref{fig:before} uses C.
\section{Failure}
The second hop in Fig.~\ref{fig:after} changes when C becomes unavailable.
\section{Recovery}
Both routes in Fig.~\ref{fig:paths} have three hops.
A route through D is sufficient in Fig.~\ref{fig:after}.
""", cls='[conference]{IEEEtran}', overview=True,
        children={'fig:before': 'fig:paths', 'fig:after': 'fig:paths'},
        numbers={'fig:before': ['1a', '2'], 'fig:after': ['1b', '2'], 'fig:paths': ['1', '2']})

    add('diffusion', '凝聚态物理 · REVTeX', 'Diffusion in a closed channel', 'equation eq:mode',
        'Boundaries|Decay|Flux|Late times',
        'eq:mode eq:residual eq:flux', 'eq:mode eq:mode eq:flux eq:residual eq:mode',
        'Late times', r"""
\usepackage{amsmath,siunitx}
""", r"""
\section{Boundaries}
Consider the heat equation $\partial_t u=D\partial_{xx}u$ on $[0,L]$ with zero flux
at both ends, $D>0$, and length $L=\qty{50}{\micro\metre}$.
The first nonconstant mode appears in Eq.~\eqref{eq:mode}.
\section{Decay}
\begin{equation}\label{eq:mode}
u(x,t)=e^{-D\pi^2 t/L^2}\cos(\pi x/L).
\end{equation}
\begin{widetext}
\begin{equation}\label{eq:residual}
\begin{split}
\partial_t u-D\partial_{xx}u
&=-\frac{D\pi^2}{L^2}e^{-D\pi^2t/L^2}\cos(\pi x/L)\\
&\quad+\frac{D\pi^2}{L^2}e^{-D\pi^2t/L^2}\cos(\pi x/L)=0.
\end{split}
\end{equation}
\end{widetext}
\section{Flux}
Differentiating Eq.~\eqref{eq:mode} in space gives
\begin{equation}\label{eq:flux}
J=-D\partial_x u.
\end{equation}
The endpoint values of Eq.~\eqref{eq:flux} vanish.
\section{Late times}
The cancellation in Eq.~\eqref{eq:residual} is exact for all times.
Equation~\eqref{eq:mode} tends uniformly to zero.
""", cls='[aps,prb,reprint,nofootinbib]{revtex4-2}', intro=r"""
\begin{abstract}
A single cosine mode checks the units of the diffusion constant in a closed channel.
\end{abstract}
\maketitle
""")

    add('lowpass', '模拟电路', 'A passive filter under stepped excitation', 'figure fig:rc',
        'Circuit|Gain|Corner|Step response',
        'fig:rc eq:gain eq:tau', 'fig:rc eq:gain fig:rc eq:tau',
        'Step response', r"""
\usepackage{amsmath,siunitx,circuitikz}
\definecolor{signal}{HTML}{1B6B90}
""", r"""
\section{Circuit}
An ideal voltage source drives a resistor and a shunt capacitor.
\begin{figure}[ht]
\centering
\begin{circuitikz}[american voltages,thick,signal]
\draw (0,0) node[ground]{} to[sV,l=$v_i$] (0,2.8)
 to[R,l=$R$,i^>=$i(t)$] (4.2,2.8)
 to[C,l_=$C$] (4.2,0) -- (0,0);
\draw (4.2,2.8) to[short,*-o] (6,2.8);
\draw (4.2,0) to[short,*-o] (6,0);
\draw (6,2.8) to[open,v^=$v_o$] (6,0);
\end{circuitikz}
\caption{First-order filter with a high-impedance readout}\label{fig:rc}
\end{figure}
\section{Gain}
The voltage divider in Fig.~\ref{fig:rc} has transfer function
\begin{equation}\label{eq:gain}
H(s)=\frac{1}{1+sRC}.
\end{equation}
\section{Corner}
The pole in Eq.~\eqref{eq:gain} is at $s=-1/(RC)$.
For Fig.~\ref{fig:rc} we choose $R=\qty{2.2}{\kilo\ohm}$ and $C=\qty{10}{\nano\farad}$.
\section{Step response}
\begin{equation}\label{eq:tau}
\tau=RC=\qty{22}{\micro\second}.
\end{equation}
At the time in Eq.~\eqref{eq:tau}, the unit step response equals $1-e^{-1}$.
""")

    add('cycle', '实验力学', 'Loading and unloading a compliant joint', 'figure fig:loop',
        'Protocol|Force traces|Dissipation|Sampling',
        'fig:loop eq:area tab:peaks', 'fig:loop fig:loop eq:area tab:peaks',
        'Force traces', r"""
\usepackage{amsmath,booktabs,pgfplots}
\pgfplotsset{compat=1.18}
\usepackage[margin=23mm]{geometry}
""", r"""
\section{Protocol}
A fixture increases the displacement to 4 mm and then reverses.
\section{Force traces}
Figure~\ref{fig:loop} shows both branches on a common displacement grid.
\begin{figure}[ht]
\centering
\begin{tikzpicture}
\begin{axis}[width=.8\linewidth,height=6.5cm,axis lines=left,
 xmin=0,xmax=4.3,ymin=0,ymax=14,xlabel={Displacement (mm)},ylabel={Force (N)},
 legend style={draw=none,font=\small},legend pos=north west,
 tick label style={font=\small},grid=major,grid style={gray!12}]
\addplot[thick,teal!80!black,mark=*,mark size=1.4] table[x=d,y=load] {data/cycle.dat};
\addlegendentry{Loading}
\addplot[thick,orange!75!brown,mark=square*,mark size=1.4] table[x=d,y=unload] {data/cycle.dat};
\addlegendentry{Unloading}
\end{axis}
\end{tikzpicture}
\caption{A single displacement cycle}\label{fig:loop}
\end{figure}
\section{Dissipation}
Integrate the gap between traces in Fig.~\ref{fig:loop}.
\begin{equation}\label{eq:area}
W=\int_0^4(F_{\rm load}(d)-F_{\rm unload}(d))\,\mathrm{d}d .
\end{equation}
\section{Sampling}
The trapezoidal estimate of~\eqref{eq:area} uses the spacing in Table~\ref{tab:peaks}.
\begin{table}[ht]
\centering
\caption{Sampling grid and end load}\label{tab:peaks}
\begin{tabular}{lrr}
\toprule
Branch & Spacing (mm) & Force at 4 mm (N)\\
\midrule
Loading & 0.5 & 12.4\\
Unloading & 0.5 & 12.4\\
\bottomrule
\end{tabular}
\end{table}
""", extras={'data/cycle.dat': """
d load unload
0 0 0
0.5 2.2 1.1
1 3.8 2
1.5 5.2 3.2
2 6.5 4.4
2.5 7.7 6
3 9.2 7.8
3.5 10.7 9.9
4 12.4 12.4
"""}, overview=True)

    add('ester', '有机化学', 'An esterification mass balance', 'figure sch:ester',
        'Reagents|Connectivity|Water|Balance',
        'sch:ester eq:yield', 'sch:ester sch:ester eq:yield',
        'Connectivity', r"""
\usepackage{chemfig,newfloat,siunitx}
\usepackage[version=4]{mhchem}
\DeclareFloatingEnvironment[name=Scheme]{scheme}
\setchemfig{atom sep=1.42em}
""", r"""
\section{Reagents}
The idealized batch contains \qty{2}{\milli\mole} each of ethanoic acid and ethanol.
\section{Connectivity}
\begin{scheme}[ht]
\centering
\schemestart
\chemfig{CH_3-C(=[2]O)-OH}
\+
\chemfig{HO-CH_2-CH_3}
\arrow{<=>[$\ce{H+}$]}
\chemfig{CH_3-C(=[2]O)-O-CH_2-CH_3}
\+
\chemfig{H_2O}
\schemestop
\caption{Reversible formation of ethyl ethanoate}\label{sch:ester}
\end{scheme}
\section{Water}
Each net mole of ester formed in Scheme~\ref{sch:ester} releases one mole of water.
\section{Balance}
With no ester initially present, the reactant amounts in Scheme~\ref{sch:ester} imply
\begin{equation}\label{eq:yield}
0\leq n_{\mathrm{ester}}\leq \qty{2}{\milli\mole}.
\end{equation}
The upper bound in~(\ref{eq:yield}) is stoichiometric.
""")

    add('ceramics', '功能材料', 'Impedance measurements on ceramic pellets', 'table tab:cells',
        'Specimens|Measurements|Normalization|Limitations',
        'tab:cells eq:rho', 'tab:cells tab:cells eq:rho tab:cells',
        'Normalization', r"""
\usepackage{amsmath,booktabs,tabularx,siunitx,adjustbox}
\newcolumntype{L}{>{\raggedright\arraybackslash}X}
\newcommand{\fixture}[1]{\textit{#1}}
""", r"""
\section{Specimens}
All pellets have a common electrode area of \qty{100}{\milli\metre\squared}.
A four-terminal measurement excludes lead resistance.
\section{Measurements}
\begin{table}[ht]
\centering
\caption{Thickness and bulk resistance}\label{tab:cells}
\begin{adjustbox}{max width=\linewidth}
\begin{tabularx}{\linewidth}{@{}L S[table-format=1.2] S[table-format=3.1] l@{}}
\toprule
Specimen & {Thickness (mm)} & {Resistance ($\Omega$)} & Fixture\\
\midrule
Alumina blend A & 1.22 & 232.5 & \fixture{Dry}\\
Alumina blend B & 1.24 & 176.1 & \fixture{Dry}\\[3pt]
Pressed sample C & 1.35 & 91.7 & \fixture{Sealed}\\
\bottomrule
\end{tabularx}
\end{adjustbox}
\end{table}
Table~\ref{tab:cells} reports the real part at the plateau.
\section{Normalization}
For thickness $L$ in Table~\ref{tab:cells}, electrode area $A$ and resistance $R$ we use
\begin{equation}\label{eq:rho}
\rho=\frac{RA}{L}.
\end{equation}
\section{Limitations}
Equation~\eqref{eq:rho} assumes uniform current density.
The fixture differs for the last row of Table~\ref{tab:cells}.
""")

    add('lattice', '晶体材料 · Elsevier', 'Local order in a planar lattice', 'figure fig:order',
        'Coordinates|Configurations|Neighborhoods|Edges',
        'fig:regular fig:vacancy fig:order',
        'fig:order fig:regular fig:vacancy fig:order',
        'Coordinates', r"""
\usepackage{tikz,subcaption}
\definecolor{copper}{HTML}{BC5939}
\definecolor{azure}{HTML}{1D6580}
""", r"""
\section{Coordinates}
Two site classes alternate on a square lattice.
\section{Configurations}
\begin{figure}[ht]
\centering
\subcaptionbox{Intact patch\label{fig:regular}}[.47\linewidth]{%
\begin{tikzpicture}[x=.65cm,y=.65cm]
\draw[gray!30,step=.65cm] (0,0) grid (5,4);
\foreach \x in {0,...,5}
  \foreach \y in {0,...,4}
  {\pgfmathtruncatemacro{\parity}{mod(\x+\y,2)}
   \ifnum\parity=0 \fill[azure] (\x,\y) circle(4pt);
   \else \fill[copper] (\x,\y) circle(3pt); \fi}
\end{tikzpicture}}\hfill
\subcaptionbox{One missing site\label{fig:vacancy}}[.47\linewidth]{%
\begin{tikzpicture}[x=.65cm,y=.65cm]
\draw[gray!30,step=.65cm] (0,0) grid (5,4);
\foreach \x in {0,...,5}
  \foreach \y in {0,...,4}
  {\pgfmathtruncatemacro{\parity}{mod(\x+\y,2)}
   \ifnum\parity=0 \fill[azure] (\x,\y) circle(4pt);
   \else \fill[copper] (\x,\y) circle(3pt); \fi}
\draw[fill=white,dashed,azure] (2,2) circle(5pt);
\end{tikzpicture}}
\caption{Alternating sites near an isolated vacancy}\label{fig:order}
\end{figure}
The dashed circle in Fig.~\ref{fig:order} marks a removed site.
\section{Neighborhoods}
The intact patch in Fig.~\ref{fig:regular} has 30 sites.
Four sites lose one neighbor in Fig.~\ref{fig:vacancy}.
\section{Edges}
Figure~\ref{fig:order} uses open boundaries.
""", cls='[preprint,12pt,nopreprintline]{elsarticle}', intro=r"""
\begin{abstract}
We count the nearest neighbors around a point vacancy in a two-dimensional lattice.
\end{abstract}
\end{frontmatter}
\thispagestyle{plain}
""", children={'fig:regular': 'fig:order', 'fig:vacancy': 'fig:order'})

    add('evidence', '应用概率', 'Evidence from two noisy sensors', 'equation eq:posterior',
        'Prior|Likelihood|Posterior|Checks',
        'eq:prior eq:like eq:posterior tab:posterior',
        'eq:prior eq:like eq:posterior tab:posterior eq:posterior',
        'Posterior', r"""
\usepackage{amsmath,booktabs,import}
\newcommand{\Bern}{\operatorname{Bernoulli}}
""", r"""
\section{Prior}
A hidden state $Z$ is equally likely to be zero or one.
\begin{equation}\label{eq:prior}
Z\sim\Bern(1/2).
\end{equation}
\import{parts/}{sensors.tex}
\section{Checks}
Equation~\eqref{eq:posterior} gives the values in Table~\ref{tab:posterior}.
\begin{table}[ht]
\centering
\caption{Posteriors from Eq.~\eqref{eq:posterior}}
\label{tab:posterior}
\begin{tabular*}{.8\linewidth}{@{\extracolsep{\fill}}lccc}
\toprule
Positive reports & 0 & 1 & 2 \\
\midrule
Posterior & $1/17$ & $1/2$ & $16/17$ \\
\bottomrule
\end{tabular*}
\end{table}
""", extras={
            'parts/sensors.tex': r"""
% !TeX root = ../main.tex
\section{Likelihood}
Conditional on $Z$, each of the two independent sensors reports the correct state
with probability $4/5$. If $K$ is the number of positive reports,
\begin{multline}\label{eq:like}
\Pr(K=k\mid Z=1)\\
=\binom{2}{k}(4/5)^k(1/5)^{2-k}.
\end{multline}
\subimport{calculation/}{odds.tex}
""",
            'parts/calculation/odds.tex': r"""
% !TeX root = ../../main.tex
\section{Posterior}
Combine the equal prior odds in~\eqref{eq:prior} with the ratio of
the likelihood in~\eqref{eq:like} to the likelihood under $Z=0$.
\begin{equation}\label{eq:posterior}
\Pr(Z=1\mid K=k)=\frac{4^{2k-2}}{1+4^{2k-2}}.
\end{equation}
"""}, overview=True)

    _write(root / 'manifest.json', samples)
    _write(root / 'oracle.json', truth)
    return samples


def _validate_native(sample: dict, expected: dict) -> dict:
    """Check output with independent literal witnesses, not TeXline metadata."""
    directory = Path(sample['file']).parent
    aux = (directory / 'main.aux').read_text(encoding='utf8')
    for key in expected['labels']:
        if aux.count(r'\newlabel{' + key + '}') != 1:
            raise ValueError(f'{key} missing or multiply defined')
    for key, (number, page) in expected['numberPage'].items():
        marker = r'\newlabel{' + key + '}{{'
        if not any(marker + n + '}{' + page + '}' in aux for n in [number, '{' + number + '}']):
            raise ValueError(f'Wrong number/page for {key}')
    for key in expected['cites']:
        if aux.count(r'\bibcite{' + key + '}') != 1:
            raise ValueError(f'Aux bibliography mismatch for {key}')
    sync = gzip.decompress((directory / 'main.synctex.gz').read_bytes()).replace(b'\\', b'/')
    for name in expected['files']:
        if name.endswith('.tex') and not any(
                line.startswith(b'Input:') and line.endswith(b'/' + name.encode())
                for line in sync.splitlines()):
            raise ValueError(f'No SyncTeX input for {name}')
    pdf = subprocess.run(['pdftotext', '-enc', 'UTF-8', 'main.pdf', '-'], cwd=directory,
                         check=True, stdout=subprocess.PIPE, timeout=45,
                         creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    text = ' '.join(pdf.stdout.decode('utf8').split())
    if expected['pdfText'].casefold() not in text.casefold():
        raise ValueError(f"PDF text missing {expected['pdfText']}")
    return {'labels': len(expected['labels']), 'bibKeys': len(expected['cites']),
            'pdfText': expected['pdfText'], 'textChars': len(text), 'numberPage': expected['numberPage']}


_GRAPH = r"""
const fs = require('node:fs'), { buildSync } = require('esbuild');
function load(path) {
  const js = buildSync({entryPoints: [path], bundle: true, write: false,
                        platform:'node', format:'esm', target:'node22'});
  return import('data:text/javascript;base64,' + Buffer.from(js.outputFiles[0].contents).toString('base64'));
}
(async () => {
  const { buildPaperGraph } = await load('./src/features/paperMap/graph.ts');
  const { loadPaperGraph } = await load('./src/features/paperMap/load.ts');
  const { analyzeArticleStructure } = await load('./src/features/article/articleManager.ts');
  const { parseAuxLabels } = await load('./src/pdf/pointToCite.ts');
  const input = JSON.parse(fs.readFileSync(0,'utf8'));
  const output = [];
  for (const {files,bibFiles,aux} of input) {
    const rootPath = files[0].filePath;
    const index = new Map([...files,...bibFiles].map(f => [f.filePath, f.text]));
    const read = p => index.get(p.replaceAll('\\','/'));
    const parsed = parseAuxLabels([aux]);
    const direct = buildPaperGraph({rootPath,files,bibFiles,lang:'en',aux:parsed});
    const article = await analyzeArticleStructure(rootPath,files[0].text,async p=>read(p)??null,{transient:true});
    const graph = await loadPaperGraph({rootPath,active:rootPath,current:()=>true,lang:'en',
                                        aux:parsed, readBuffer:read, cached:read});
    const matches = ['nodes','edges','unresolved'].every(key=>
      JSON.stringify(graph[key]) === JSON.stringify(direct[key]));
    output.push({...graph,matches,outline:article.sections.map(item=>item.title),
                 outlineFiles:article.files.map(p=>p.replaceAll('\\','/'))});
  }
  process.stdout.write(JSON.stringify(output));
})().catch(e=>{ console.error(String(e)); process.exitCode=1 });
"""


def _check_graph(sample, expected, project, graph):
    nodes, edges = graph['nodes'], graph['edges']
    sources = {f['filePath']: f['text'].splitlines() for f in project['files'] + project['bibFiles']}
    failures = []
    if graph['truncated'] or graph['unresolved'] or not graph.get('coverage', {}).get('complete'):
        failures.append(f"Incomplete graph ({len(graph['unresolved'])} unresolved)")
    if not graph['matches']:
        failures.append('Project loader and direct graph disagree')
    if set(graph['outlineFiles']) != {f['filePath'] for f in project['files']}:
        failures.append('Outline file set mismatch')
    if [s for s in graph['outline'] if s in expected['headings']] != expected['headings']:
        failures.append(f"Outline mismatch {graph['outline']}")
    sections = [node['title'] for node in nodes if node['kind'] == 'section']
    titles = [s for s in sections if s in expected['headings']]
    if titles != expected['headings']:
        failures.append(f'Heading mismatch {sections}')
    keys = {}
    for node in nodes:
        for key in node.get('labels', []) + ([node['key']] if 'key' in node else []):
            if key in keys:
                failures.append(f'Duplicate {key}')
            keys[key] = node
            lines = sources[node['filePath']][node['startLine']-1:node['endLine']]
            if not any(key in line for line in lines):
                failures.append(f'Misplaced source {key}')
    if set(keys) != set(expected['labels']) | set(expected['cites']):
        failures.append('Wrong target set ' + str(set(keys) ^ (set(expected['labels']) | set(expected['cites']))))
    if keys.get(sample['expect'], {}).get('kind') != sample['kind']:
        failures.append(f"Missing {sample['kind']} target")
    for key, parent in expected['children'].items():
        if not keys.get(parent) or keys.get(key, {}).get('parentId') != keys[parent]['id']:
            failures.append(f'Wrong parent for {key}')
    for key, location in expected['numberPage'].items():
        n = keys.get(key, {})
        if [n.get('number'), n.get('page')] != location:
            failures.append(f'Wrong number or page for {key}')
    refs, cites = Counter(), Counter()
    proofs = []
    for edge in edges:
        if edge['kind'] == 'contains':
            if edge['origin'] != 'structural':
                failures.append('Invalid containment origin')
            continue
        key = edge.get('key', '')
        if edge['origin'] != 'explicit' or edge['to'] != keys.get(key, {}).get('id'):
            failures.append(f'Wrong target or evidence for {key}')
        source = sources[edge['filePath']]
        if not 1 <= edge['line'] <= len(source) or key not in source[edge['line'] - 1]:
            failures.append(f'Wrong evidence position for {key}')
        elif not edge.get('column') or not source[edge['line'] - 1][edge['column'] - 1:].startswith(
                '\\' + edge['command']):
            failures.append(f'Wrong command column for {key}')
        if edge['kind'] == 'proof':
            proofs.append(key)
        if edge['kind'] == 'cite':
            cites[key] += 1
        elif edge['kind'] in ('ref', 'proof'):
            refs[key] += 1
        else:
            failures.append(f"Unexpected edge {edge['kind']}")
    if refs != expected['refs']:
        failures.append(f'Wrong references {dict(refs)}')
    if cites != expected['cites']:
        failures.append(f'Wrong citation multiplicities ({sum(cites.values())} citations)')
    if proofs != (['lem:trace'] if sample['id'] == 'da-moments' else []):
        failures.append(f'Wrong explicit proof relationships {proofs}')
    return {'id': sample['id'], 'nodes': len(nodes), 'edges': len(edges), 'refs': sum(refs.values()),
            'cites': sum(cites.values()), 'headings': titles, 'errors': failures}


def check_graph(samples: list[dict], truth: dict) -> list[dict]:
    projects = []
    for sample in samples:
        directory = Path(sample['file']).parent
        def inputs(ext):
            return [{'filePath': '/' + sample['id'] + '/' + name,
                     'text': (directory / name).read_text(encoding='utf8')}
                    for name in truth[sample['id']]['files'] if name.endswith(ext)]
        projects.append({'files': inputs('.tex'), 'bibFiles': inputs('.bib'),
                         'aux': (directory / 'main.aux').read_text(encoding='utf8')})
    result = subprocess.run(['node', '--input-type=commonjs', '--eval', _GRAPH],
                            input=json.dumps(projects).encode(), stdout=subprocess.PIPE,
                            cwd=Path(__file__).resolve().parents[1], timeout=90, check=True,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    graphs = json.loads(result.stdout)
    return [_check_graph(s, truth[s['id']], p, g) for s, p, g in zip(samples, projects, graphs, strict=True)]


# The editable witnesses are fixed before opening the parser. Other fixtures
# exercise a literal heading edit via CodeMirror rather than a visual rewriter.
_EDITS = r"""
const fs = require('node:fs'), { buildSync } = require('esbuild'), assert = require('node:assert/strict');
const { EditorState } = require('@codemirror/state');
const { history, undo, redo, undoDepth } = require('@codemirror/commands');
function load(path) {
  const js = buildSync({entryPoints: [path], bundle: true, write: false,
                        platform:'node', format:'esm', target:'node22'});
  return import('data:text/javascript;base64,' + Buffer.from(js.outputFiles[0].contents).toString('base64'));
}
(async () => {
  const tbl = await load('./src/features/visual/tableSource.ts');
  const fig = await load('./src/features/visual/figureSource.ts');
  const cite = await load('./src/features/citation/citationSource.ts');
  const items = JSON.parse(fs.readFileSync(0,'utf8'));
  const outputs = [];
  for (const {name, source, original, update} of items) {
    const checks = [];
    for (const [raw] of source.matchAll(/\\begin\{(figure\*?|table\*?)\}[\s\S]*?\\end\{\1\}/g)) {
      if (raw.startsWith('\\begin{figure')) {
        const scene = fig.parseExistingFigureEnv(raw);
        assert.equal(fig.buildMultiFigureLatex(scene), raw);
        checks.push('figure:' + (scene.readOnly ? 'readonly' : 'editable'));
      } else {
        const model = tbl.parseTableSource(raw);
        assert.deepEqual(tbl.patchTableSource(model, []), {latex:raw, changes:[]});
        const cell = model.rows.flatMap(r => r.cells).find(c => c.editable && tbl.tableText(model, c));
        if (!tbl.canEditTable(model)) {
          assert.equal(tbl.patchTableSource(model, [{from:0,to:1,insert:'X'}]), null);
        } else {
          assert.ok(cell);
          const {from,to} = cell;
          const insert = tbl.tableText(model, cell);
          assert.deepEqual(tbl.patchTableSource(model,[{from,to,insert}]), {latex:raw, changes:[]});
          if (name === 'da-cycle') {
            assert.equal(insert,original);
            const plan = tbl.patchTableSource(model,[{from,to,insert:update}]);
            assert.equal(plan?.latex,raw.replace(original,update));
            assert.equal(plan.changes.length,1);
          }
        }
        if (name === 'da-cycle') assert.ok(tbl.canEditTable(model));
        checks.push('table:' + model.mode);
      }
    }
    if (name === 'da-archive') {
      const item = cite.citationAt(source, source.indexOf('run000')+1);
      assert.ok(item);
      assert.equal(cite.rewriteCitation(item, item.keys, item.command, item.pages), item.source);
      assert.equal(cite.rewriteCitation(item, item.keys, item.command, update), item.source.replace(original,update));
      checks.push('citation:postnote');
    }
    let state = EditorState.create({doc:source, extensions:[history(),
      EditorState.lineSeparator.of(source.includes('\r\n') ? '\r\n' : '\n')]});
    assert.equal(state.sliceDoc(),source);
    const from = state.doc.toString().indexOf(original);
    assert.ok(from>=0);
    state = state.update({changes:{from,to:from+original.length,insert:update}}).state;
    const changed = state.sliceDoc();
    assert.equal(changed,source.replace(original,update));
    assert.equal(undoDepth(state),1);
    const dispatch = tr=>{state=tr.state};
    assert.ok(undo({state,dispatch}));
    assert.equal(state.sliceDoc(),source);
    assert.ok(redo({state,dispatch}));
    assert.equal(state.sliceDoc(),changed);
    outputs.push({name,checks,changed});
  }
  process.stdout.write(JSON.stringify(outputs));
})().catch(e=>{ console.error(String(e)); process.exitCode=1 });
"""


def _verify_edits(edited_root, samples, truth):
    """Compile only the exact, independently expected single-field changes."""
    edited = generate(edited_root)
    tasks = []
    for sample in samples:
        name = sample['id']
        heading = truth[name]['headings'][0]
        command = 'chapter' if name == 'da-projection' else 'section'
        original = '\\' + command + '{' + heading + '}'
        update = original[:-1] + ' B}'
        if name == 'da-cycle':
            original, update = 'Branch', 'Trace'
        if name == 'da-archive':
            original, update = 'entry 1', 'entry 2'
        source = Path(sample['file']).read_bytes().decode('utf8')
        if source.count(original) != 1:
            raise ValueError('Ambiguous test edit in ' + name)
        tasks.append(dict(name=name, source=source, original=original, update=update))
    result = subprocess.run(['node', '--input-type=commonjs', '--eval', _EDITS],
                            input=json.dumps(tasks).encode(), stdout=subprocess.PIPE,
                            cwd=Path(__file__).resolve().parents[1], timeout=90, check=True,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
    oracle = json.loads((edited_root / 'oracle.json').read_text(encoding='utf8'))
    results = []
    for edit, task, sample in zip(json.loads(result.stdout), tasks, edited, strict=True):
        name = sample['id']
        if edit['name'] != name or edit['changed'] != task['source'].replace(task['original'], task['update']):
            raise ValueError('Unexpected edit in ' + name)
        if name not in ('da-cycle', 'da-archive'):
            oracle[name]['headings'][0] += ' B'
        path = Path(sample['file'])
        if path.read_bytes() != task['source'].encode('utf8'):
            raise ValueError('Non-reproducible source ' + name)
        path.write_bytes(edit['changed'].encode('utf8'))
        summary = compile_sample(sample)
        if path.read_bytes() != edit['changed'].encode('utf8'):
            raise ValueError('Edited source changed during compilation')
        results.append({**summary, **_validate_native(sample, oracle[name]), 'checks': edit['checks'],
                        'original': task['original'], 'update': task['update'], 'undoRedo': True})
        _write(edited_root / 'compiled.json', results)
        print(name, 'edit, undo, redo and TeX PASS', flush=True)
    _write(edited_root / 'oracle.json', oracle)
    graphs = check_graph(edited, oracle)
    _write(edited_root / 'graph.json', graphs)
    failures = [row for row in graphs if row['errors']]
    if failures:
        raise SystemExit(json.dumps(failures, indent=2))
    print('Edited graph PASS', len(graphs), 'projects')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    parser.add_argument('--compile', action='store_true')
    parser.add_argument('--edited-root', type=Path, help='Also exercise CodeMirror undo/redo and compile the edits')
    parser.add_argument('--graph', action='store_true', help='Compare the graph with hand annotations and real TeX labels')
    args = parser.parse_args()
    if args.edited_root and not (args.compile and args.graph):
        parser.error('Use --compile --graph with --edited-root')
    if args.graph and not args.compile:
        parser.error('Use --compile together with --graph')
    fixtures = generate(args.root)
    if args.compile:
        oracle = json.loads((args.root / 'oracle.json').read_text(encoding='utf8'))
        reports = []
        for entry in fixtures:
            name = entry['id']
            files = [Path(entry['file']).parent / leaf for leaf in oracle[name]['files']]
            before = [hashlib.sha256(f.read_bytes()).hexdigest() for f in files]
            try:
                summary = compile_sample(entry)
                if before != [hashlib.sha256(f.read_bytes()).hexdigest() for f in files]:
                    raise ValueError('Source changed during compilation')
                reports.append({**summary, **_validate_native(entry, oracle[name]), 'sha256': before})
                print(name, summary['pages'], 'pages', flush=True)
            except (ValueError, RuntimeError, OSError, subprocess.SubprocessError) as exc:
                reports.append({'id': name, 'error': str(exc)})
                print(name, 'ERROR', str(exc), flush=True)
            _write(args.root / 'compiled.json', reports)
        if any('error' in r for r in reports):
            raise SystemExit('TeX fixture verification failed')
        if args.graph:
            checks = check_graph(fixtures, oracle)
            _write(args.root / 'graph.json', checks)
            failures = [r for r in checks if r['errors']]
            if failures:
                raise SystemExit(json.dumps(failures, indent=2))
            print('Graph PASS', len(checks), 'projects,', sum(r['nodes'] for r in checks), 'nodes')
        if args.edited_root:
            _verify_edits(args.edited_root, fixtures, oracle)
    print(len(fixtures), 'generated projects')
