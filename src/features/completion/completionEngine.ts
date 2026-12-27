import { EditorSelection, Transaction, StateEffect, StateField, Text } from '@codemirror/state';
import { EditorView, Decoration, DecorationSet } from '@codemirror/view';
import { isolateHistory } from '@codemirror/commands';
import { bridge } from '../../bridge/nativeBridge';
import { afterSurfaceExit } from '../../ui/dom';
import { type MessageKey, t } from '../../ui/i18n';
import {
  ExtractedMacroSignature, buildMacroSnippet, extractMacroSignatures,
} from '../../editor/macroExtractor';
import { scanLineEnvTags } from '../../editor/envRenameSync';
import {
  formatGhostLabelText,
  ghostLabelStateField,
  type NormalizedGhostLabel,
  stripLatexCommentsAndVerb,
} from '../../editor/ghostLabels';

export type CompletionMode = 'off' | 'manual' | 'auto';
export type CompletionZone = 'preamble' | 'math' | 'body';
export type CompletionCommandZone = 'math' | 'preamble' | 'body' | 'any';
export type FileCompletionKind = 'image' | 'tex' | 'bib' | 'any';

export interface UserSnippet { prefix: string; body: string; description?: string; }
export interface CompletionItem {
  label: string;
  detail: string;
  insertText: string;
  isSnippet: boolean;
  kind: 'command' | 'macro' | 'env' | 'label' | 'cite' | 'snippet' | 'file';
  usesSelection?: boolean;
  sample?: string;
  sortKey: number;
}

export interface LabelCompletionMeta {
  key: string;
  auxNum?: string;
  auxKind?: string;
  context?: string;
}

export interface CiteCompletionEntry {
  key: string;
  title: string;
  author?: string;
  year?: string;
  venue?: string;
}

export interface BuiltinCommandEntry {
  cmd: string;
  zone: CompletionCommandZone;
  detailKey?: MessageKey;
  detailLiteral?: string;
  snippet?: string;
}

interface ParsedStop { index: number; from: number; to: number; defaultText: string; }
interface ActiveSnippetGroup { index: number; ranges: { from: number; to: number }[]; }
interface ActiveSnippetSession { groups: ActiveSnippetGroup[]; currentPos: number; suppressMirror: boolean; }

type RawCmdTuple = [
  cmd: string,
  zone: CompletionCommandZone,
  detailKey?: MessageKey,
  detailLiteral?: string,
  snippet?: string,
];

const RAW_BUILTIN_COMMANDS: readonly RawCmdTuple[] = [
  // ---- Core Math Structures & Operators ----
  ['\\frac', 'math', 'comp.cmdFrac', undefined, '\\frac{${1}}{${2}}$0'],
  ['\\dfrac', 'math', 'comp.cmdFrac', undefined, '\\dfrac{${1}}{${2}}$0'],
  ['\\tfrac', 'math', 'comp.cmdFrac', undefined, '\\tfrac{${1}}{${2}}$0'],
  ['\\cfrac', 'math', 'comp.cmdFrac', undefined, '\\cfrac{${1}}{${2}}$0'],
  ['\\binom', 'math', 'comp.catMathOp', undefined, '\\binom{${1:n}}{${2:k}}$0'],
  ['\\dbinom', 'math', 'comp.catMathOp', undefined, '\\dbinom{${1:n}}{${2:k}}$0'],
  ['\\sqrt', 'math', 'comp.cmdSqrt', undefined, '\\sqrt{${1}}$0'],
  ['\\sum', 'math', 'comp.cmdSum', undefined, '\\sum_{${1:i=1}}^{${2:n}}$0'],
  ['\\prod', 'math', 'comp.cmdProd', undefined, '\\prod_{${1:i=1}}^{${2:n}}$0'],
  ['\\coprod', 'math', 'comp.catMathOp', undefined, '\\coprod_{${1}}^{${2}}$0'],
  ['\\int', 'math', 'comp.cmdInt', undefined, '\\int_{${1}}^{${2}}$0'],
  ['\\iint', 'math', 'comp.cmdInt', undefined, '\\iint_{${1}}$0'],
  ['\\iiint', 'math', 'comp.cmdInt', undefined, '\\iiint_{${1}}$0'],
  ['\\oint', 'math', 'comp.cmdInt', undefined, '\\oint_{${1}}$0'],
  ['\\lim', 'math', 'comp.cmdLim', undefined, '\\lim_{${1:n \\to \\infty}}$0'],
  ['\\limsup', 'math', 'comp.catMathOp', undefined, '\\limsup_{${1:n \\to \\infty}}$0'],
  ['\\liminf', 'math', 'comp.catMathOp', undefined, '\\liminf_{${1:n \\to \\infty}}$0'],
  ['\\sup', 'math', 'comp.cmdSup'],
  ['\\inf', 'math', 'comp.cmdInf'],
  ['\\max', 'math', 'comp.cmdMax'],
  ['\\min', 'math', 'comp.cmdMin'],
  ['\\arg', 'math', 'comp.cmdArg'],
  ['\\det', 'math', 'comp.cmdDet'],
  ['\\dim', 'math', 'comp.cmdDim'],
  ['\\ker', 'math', 'comp.cmdKer'],
  ['\\deg', 'math', undefined, 'deg'],
  ['\\gcd', 'math', undefined, 'gcd'],
  ['\\hom', 'math', undefined, 'hom'],
  ['\\Pr', 'math', undefined, 'Pr'],
  ['\\exp', 'math', 'comp.cmdExp'],
  ['\\log', 'math', 'comp.cmdLog'],
  ['\\ln', 'math', undefined, 'ln'],
  ['\\lg', 'math', undefined, 'lg'],
  ['\\sin', 'math', 'comp.cmdSin'],
  ['\\cos', 'math', 'comp.cmdCos'],
  ['\\tan', 'math', undefined, 'tan'],
  ['\\cot', 'math', undefined, 'cot'],
  ['\\sec', 'math', undefined, 'sec'],
  ['\\csc', 'math', undefined, 'csc'],
  ['\\arcsin', 'math', undefined, 'arcsin'],
  ['\\arccos', 'math', undefined, 'arccos'],
  ['\\arctan', 'math', undefined, 'arctan'],
  ['\\sinh', 'math', undefined, 'sinh'],
  ['\\cosh', 'math', undefined, 'cosh'],
  ['\\tanh', 'math', undefined, 'tanh'],
  ['\\operatorname', 'math', 'comp.cmdOperatorname', undefined, '\\operatorname{${1}}$0'],
  ['\\operatorname*', 'math', 'comp.cmdOperatorname', undefined, '\\operatorname*{${1:arg\\,min}}$0'],
  ['\\substack', 'math', 'comp.catMathOp', undefined, '\\substack{${1} \\\\ ${2}}$0'],
  ['\\overset', 'math', 'comp.catMathAccent', undefined, '\\overset{${1}}{${2}}$0'],
  ['\\underset', 'math', 'comp.catMathAccent', undefined, '\\underset{${1}}{${2}}$0'],
  ['\\stackrel', 'math', 'comp.catMathAccent', undefined, '\\stackrel{${1}}{${2}}$0'],
  ['\\xrightarrow', 'math', 'comp.catMathAccent', undefined, '\\xrightarrow{${1}}$0'],
  ['\\xleftarrow', 'math', 'comp.catMathAccent', undefined, '\\xleftarrow{${1}}$0'],
  ['\\boxed', 'math', 'comp.catMathAccent', undefined, '\\boxed{${1}}$0'],
  ['\\cancel', 'math', 'comp.catMathAccent', undefined, '\\cancel{${1}}$0'],
  ['\\phantom', 'math', 'comp.catSpacing', undefined, '\\phantom{${1}}$0'],
  ['\\hphantom', 'math', 'comp.catSpacing', undefined, '\\hphantom{${1}}$0'],
  ['\\vphantom', 'math', 'comp.catSpacing', undefined, '\\vphantom{${1}}$0'],
  ['\\tag', 'math', 'comp.catRef', undefined, '\\tag{${1}}$0'],
  ['\\notag', 'math', 'comp.catMathOp'],
  ['\\nonumber', 'math', 'comp.catMathOp'],
  ['\\intertext', 'math', 'comp.catText', undefined, '\\intertext{${1}}$0'],
  ['\\shortintertext', 'math', 'comp.catText', undefined, '\\shortintertext{${1}}$0'],
  ['\\displaystyle', 'math', 'comp.catMathOp'],
  ['\\textstyle', 'math', 'comp.catMathOp'],
  ['\\scriptstyle', 'math', 'comp.catMathOp'],
  ['\\limits', 'math', 'comp.catMathOp'],
  ['\\nolimits', 'math', 'comp.catMathOp'],
  ['\\bmod', 'math', undefined, 'mod'],
  ['\\pmod', 'math', undefined, '(mod …)', '\\pmod{${1:p}}$0'],

  // ---- Math Fonts & Accents ----
  ['\\mathbb', 'math', 'comp.cmdMathbb', undefined, '\\mathbb{${1:R}}$0'],
  ['\\mathcal', 'math', 'comp.cmdMathcal', undefined, '\\mathcal{${1:M}}$0'],
  ['\\mathfrak', 'math', 'comp.catFont', undefined, '\\mathfrak{${1:g}}$0'],
  ['\\mathscr', 'math', 'comp.catFont', undefined, '\\mathscr{${1:F}}$0'],
  ['\\mathrm', 'math', 'comp.cmdMathrm', undefined, '\\mathrm{${1}}$0'],
  ['\\mathbf', 'math', 'comp.catFont', undefined, '\\mathbf{${1}}$0'],
  ['\\boldsymbol', 'math', 'comp.catFont', undefined, '\\boldsymbol{${1}}$0'],
  ['\\bm', 'math', 'comp.catFont', undefined, '\\bm{${1}}$0'],
  ['\\mathsf', 'math', 'comp.catFont', undefined, '\\mathsf{${1}}$0'],
  ['\\mathtt', 'math', 'comp.catFont', undefined, '\\mathtt{${1}}$0'],
  ['\\mathit', 'math', 'comp.catFont', undefined, '\\mathit{${1}}$0'],
  ['\\text', 'math', 'comp.catText', undefined, '\\text{${1}}$0'],
  ['\\hat', 'math', 'comp.catMathAccent', undefined, '\\hat{${1:x}}$0'],
  ['\\widehat', 'math', 'comp.catMathAccent', undefined, '\\widehat{${1}}$0'],
  ['\\tilde', 'math', 'comp.catMathAccent', undefined, '\\tilde{${1:x}}$0'],
  ['\\widetilde', 'math', 'comp.catMathAccent', undefined, '\\widetilde{${1}}$0'],
  ['\\bar', 'math', 'comp.catMathAccent', undefined, '\\bar{${1:x}}$0'],
  ['\\overline', 'math', 'comp.catMathAccent', undefined, '\\overline{${1}}$0'],
  ['\\underline', 'any', 'comp.catText', undefined, '\\underline{${1}}$0'],
  ['\\vec', 'math', 'comp.catMathAccent', undefined, '\\vec{${1:v}}$0'],
  ['\\dot', 'math', 'comp.catMathAccent', undefined, '\\dot{${1:x}}$0'],
  ['\\ddot', 'math', 'comp.catMathAccent', undefined, '\\ddot{${1:x}}$0'],
  ['\\check', 'math', 'comp.catMathAccent', undefined, '\\check{${1:x}}$0'],
  ['\\breve', 'math', 'comp.catMathAccent', undefined, '\\breve{${1:x}}$0'],
  ['\\acute', 'math', 'comp.catMathAccent', undefined, '\\acute{${1:x}}$0'],
  ['\\grave', 'math', 'comp.catMathAccent', undefined, '\\grave{${1:x}}$0'],
  ['\\overbrace', 'math', 'comp.catMathAccent', undefined, '\\overbrace{${1}}^{${2}}$0'],
  ['\\underbrace', 'math', 'comp.catMathAccent', undefined, '\\underbrace{${1}}_{${2}}$0'],
  ['\\overrightarrow', 'math', 'comp.catMathAccent', undefined, '\\overrightarrow{${1}}$0'],

  // ---- Delimiters & Brackets ----
  ['\\left', 'math', 'comp.cmdLeft', undefined, '\\left(${1}\\right)$0'],
  ['\\right', 'math', 'comp.catDelim'],
  ['\\middle', 'math', 'comp.catDelim'],
  ['\\bigl', 'math', 'comp.cmdBigl'],
  ['\\bigr', 'math', 'comp.cmdBigr'],
  ['\\Bigl', 'math', 'comp.catDelim'],
  ['\\Bigr', 'math', 'comp.catDelim'],
  ['\\biggl', 'math', 'comp.catDelim'],
  ['\\biggr', 'math', 'comp.catDelim'],
  ['\\Biggl', 'math', 'comp.catDelim'],
  ['\\Biggr', 'math', 'comp.catDelim'],
  ['\\bigm', 'math', 'comp.catDelim'],
  ['\\Bigm', 'math', 'comp.catDelim'],
  ['\\langle', 'math', undefined, '⟨'],
  ['\\rangle', 'math', undefined, '⟩'],
  ['\\lfloor', 'math', undefined, '⌊'],
  ['\\rfloor', 'math', undefined, '⌋'],
  ['\\lceil', 'math', undefined, '⌈'],
  ['\\rceil', 'math', undefined, '⌉'],
  ['\\lvert', 'math', undefined, '|'],
  ['\\rvert', 'math', undefined, '|'],
  ['\\lVert', 'math', undefined, '‖'],
  ['\\rVert', 'math', undefined, '‖'],
  ['\\vert', 'math', undefined, '|'],
  ['\\Vert', 'math', undefined, '‖'],

  // ---- Relations, Logic, Sets & Arrows ----
  ['\\le', 'math', undefined, '≤'],
  ['\\leq', 'math', undefined, '≤'],
  ['\\leqslant', 'math', undefined, '⩽'],
  ['\\ge', 'math', undefined, '≥'],
  ['\\geq', 'math', undefined, '≥'],
  ['\\geqslant', 'math', undefined, '⩾'],
  ['\\neq', 'math', undefined, '≠'],
  ['\\approx', 'math', undefined, '≈'],
  ['\\equiv', 'math', undefined, '≡'],
  ['\\sim', 'math', undefined, '∼'],
  ['\\simeq', 'math', undefined, '≃'],
  ['\\cong', 'math', undefined, '≅'],
  ['\\asymp', 'math', undefined, '≍'],
  ['\\propto', 'math', undefined, '∝'],
  ['\\doteq', 'math', undefined, '≐'],
  ['\\coloneqq', 'math', undefined, '≔'],
  ['\\eqqcolon', 'math', undefined, '≕'],
  ['\\ll', 'math', undefined, '≪'],
  ['\\gg', 'math', undefined, '≫'],
  ['\\prec', 'math', undefined, '≺'],
  ['\\preceq', 'math', undefined, '⪯'],
  ['\\succ', 'math', undefined, '≻'],
  ['\\succeq', 'math', undefined, '⪰'],
  ['\\perp', 'math', undefined, '⊥'],
  ['\\parallel', 'math', undefined, '∥'],
  ['\\mid', 'math', undefined, '∣'],
  ['\\nmid', 'math', undefined, '∤'],
  ['\\vdash', 'math', undefined, '⊢'],
  ['\\models', 'math', undefined, '⊨'],
  ['\\in', 'math', undefined, '∈'],
  ['\\notin', 'math', undefined, '∉'],
  ['\\ni', 'math', undefined, '∋'],
  ['\\subset', 'math', undefined, '⊂'],
  ['\\subseteq', 'math', undefined, '⊆'],
  ['\\subsetneq', 'math', undefined, '⊊'],
  ['\\supset', 'math', undefined, '⊃'],
  ['\\supseteq', 'math', undefined, '⊇'],
  ['\\cup', 'math', undefined, '∪'],
  ['\\cap', 'math', undefined, '∩'],
  ['\\bigcup', 'math', undefined, '⋃', '\\bigcup_{${1}}^{${2}}$0'],
  ['\\bigcap', 'math', undefined, '⋂', '\\bigcap_{${1}}^{${2}}$0'],
  ['\\sqcup', 'math', undefined, '⊔'],
  ['\\bigsqcup', 'math', undefined, '⨆', '\\bigsqcup_{${1}}^{${2}}$0'],
  ['\\setminus', 'math', undefined, '∖'],
  ['\\emptyset', 'math', undefined, '∅'],
  ['\\varnothing', 'math', undefined, '∅'],
  ['\\to', 'math', undefined, '→'],
  ['\\gets', 'math', undefined, '←'],
  ['\\rightarrow', 'math', undefined, '→'],
  ['\\leftarrow', 'math', undefined, '←'],
  ['\\leftrightarrow', 'math', undefined, '↔'],
  ['\\longrightarrow', 'math', undefined, '⟶'],
  ['\\longleftarrow', 'math', undefined, '⟵'],
  ['\\longleftrightarrow', 'math', undefined, '⟷'],
  ['\\mapsto', 'math', undefined, '↦'],
  ['\\longmapsto', 'math', undefined, '⟼'],
  ['\\hookrightarrow', 'math', undefined, '↪'],
  ['\\twoheadrightarrow', 'math', undefined, '↠'],
  ['\\rightharpoonup', 'math', undefined, '⇀'],
  ['\\implies', 'math', undefined, '⇒'],
  ['\\impliedby', 'math', undefined, '⇐'],
  ['\\iff', 'math', undefined, '⇔'],
  ['\\Rightarrow', 'math', undefined, '⇒'],
  ['\\Leftarrow', 'math', undefined, '⇐'],
  ['\\Leftrightarrow', 'math', undefined, '⇔'],
  ['\\uparrow', 'math', undefined, '↑'],
  ['\\downarrow', 'math', undefined, '↓'],
  ['\\nearrow', 'math', undefined, '↗'],
  ['\\searrow', 'math', undefined, '↘'],
  ['\\forall', 'math', undefined, '∀'],
  ['\\exists', 'math', undefined, '∃'],
  ['\\nexists', 'math', undefined, '∄'],
  ['\\neg', 'math', undefined, '¬'],
  ['\\lnot', 'math', undefined, '¬'],
  ['\\land', 'math', undefined, '∧'],
  ['\\lor', 'math', undefined, '∨'],
  ['\\wedge', 'math', undefined, '∧'],
  ['\\vee', 'math', undefined, '∨'],
  ['\\bigwedge', 'math', undefined, '⋀'],
  ['\\bigvee', 'math', undefined, '⋁'],
  ['\\top', 'math', undefined, '⊤'],
  ['\\bot', 'math', undefined, '⊥'],
  ['\\infty', 'math', undefined, '∞'],
  ['\\partial', 'math', undefined, '∂'],
  ['\\nabla', 'math', undefined, '∇'],
  ['\\hbar', 'math', undefined, 'ℏ'],
  ['\\ell', 'math', undefined, 'ℓ'],
  ['\\Re', 'math', undefined, 'ℜ'],
  ['\\Im', 'math', undefined, 'ℑ'],
  ['\\aleph', 'math', undefined, 'ℵ'],
  ['\\wp', 'math', undefined, '℘'],
  ['\\cdot', 'math', undefined, '·'],
  ['\\times', 'math', undefined, '×'],
  ['\\pm', 'math', undefined, '±'],
  ['\\mp', 'math', undefined, '∓'],
  ['\\div', 'math', undefined, '÷'],
  ['\\circ', 'math', undefined, '∘'],
  ['\\bullet', 'math', undefined, '•'],
  ['\\star', 'math', undefined, '⋆'],
  ['\\ast', 'math', undefined, '∗'],
  ['\\otimes', 'math', undefined, '⊗'],
  ['\\oplus', 'math', undefined, '⊕'],
  ['\\odot', 'math', undefined, '⊙'],
  ['\\bigoplus', 'math', undefined, '⨁', '\\bigoplus_{${1}}^{${2}}$0'],
  ['\\bigotimes', 'math', undefined, '⨂', '\\bigotimes_{${1}}^{${2}}$0'],
  ['\\dagger', 'math', undefined, '†'],
  ['\\ddagger', 'math', undefined, '‡'],
  ['\\triangle', 'math', undefined, '△'],
  ['\\square', 'math', undefined, '□'],
  ['\\blacksquare', 'math', undefined, '■'],
  ['\\cdots', 'math', undefined, '⋯'],
  ['\\ldots', 'math', undefined, '…'],
  ['\\dots', 'math', undefined, '…'],
  ['\\vdots', 'math', undefined, '⋮'],
  ['\\ddots', 'math', undefined, '⋱'],
  ['\\quad', 'math', 'comp.catSpacing'],
  ['\\qquad', 'math', 'comp.catSpacing'],

  // ---- Greek Alphabet ----
  ['\\alpha', 'math', undefined, 'α'],
  ['\\beta', 'math', undefined, 'β'],
  ['\\gamma', 'math', undefined, 'γ'],
  ['\\delta', 'math', undefined, 'δ'],
  ['\\epsilon', 'math', undefined, 'ϵ'],
  ['\\varepsilon', 'math', undefined, 'ε'],
  ['\\zeta', 'math', undefined, 'ζ'],
  ['\\eta', 'math', undefined, 'η'],
  ['\\theta', 'math', undefined, 'θ'],
  ['\\vartheta', 'math', undefined, 'ϑ'],
  ['\\iota', 'math', undefined, 'ι'],
  ['\\kappa', 'math', undefined, 'κ'],
  ['\\lambda', 'math', undefined, 'λ'],
  ['\\mu', 'math', undefined, 'μ'],
  ['\\nu', 'math', undefined, 'ν'],
  ['\\xi', 'math', undefined, 'ξ'],
  ['\\pi', 'math', undefined, 'π'],
  ['\\varpi', 'math', undefined, 'ϖ'],
  ['\\rho', 'math', undefined, 'ρ'],
  ['\\varrho', 'math', undefined, 'ϱ'],
  ['\\sigma', 'math', undefined, 'σ'],
  ['\\varsigma', 'math', undefined, 'ς'],
  ['\\tau', 'math', undefined, 'τ'],
  ['\\upsilon', 'math', undefined, 'υ'],
  ['\\phi', 'math', undefined, 'ϕ'],
  ['\\varphi', 'math', undefined, 'φ'],
  ['\\chi', 'math', undefined, 'χ'],
  ['\\psi', 'math', undefined, 'ψ'],
  ['\\omega', 'math', undefined, 'ω'],
  ['\\Gamma', 'math', undefined, 'Γ'],
  ['\\Delta', 'math', undefined, 'Δ'],
  ['\\Theta', 'math', undefined, 'Θ'],
  ['\\Lambda', 'math', undefined, 'Λ'],
  ['\\Xi', 'math', undefined, 'Ξ'],
  ['\\Pi', 'math', undefined, 'Π'],
  ['\\Sigma', 'math', undefined, 'Σ'],
  ['\\Upsilon', 'math', undefined, 'Υ'],
  ['\\Phi', 'math', undefined, 'Φ'],
  ['\\Psi', 'math', undefined, 'Ψ'],
  ['\\Omega', 'math', undefined, 'Ω'],

  // ---- Preamble & Macro Definitions ----
  ['\\documentclass', 'preamble', 'comp.catPreamble', undefined, '\\documentclass[${1:11pt}]{${2:article}}$0'],
  ['\\usepackage', 'preamble', 'comp.cmdUsepackage', undefined, '\\usepackage{${1}}$0'],
  ['\\RequirePackage', 'preamble', 'comp.catPreamble', undefined, '\\RequirePackage{${1}}$0'],
  ['\\newcommand', 'preamble', 'comp.catPreamble', undefined, '\\newcommand{\\${1:cmd}}[${2:1}]{${3}}$0'],
  ['\\renewcommand', 'preamble', 'comp.catPreamble', undefined, '\\renewcommand{\\${1:cmd}}{${2}}$0'],
  ['\\providecommand', 'preamble', 'comp.catPreamble', undefined, '\\providecommand{\\${1:cmd}}{${2}}$0'],
  ['\\DeclareMathOperator', 'preamble', 'comp.catPreamble', undefined, '\\DeclareMathOperator{\\${1:op}}{${2:op}}$0'],
  ['\\DeclareMathOperator*', 'preamble', 'comp.catPreamble', undefined, '\\DeclareMathOperator*{\\${1:op}}{${2:op}}$0'],
  ['\\newenvironment', 'preamble', 'comp.catPreamble', undefined, '\\newenvironment{${1:name}}{${2}}{${3}}$0'],
  ['\\newtheorem', 'preamble', 'comp.catPreamble', undefined, '\\newtheorem{${1:theorem}}{${2:Theorem}}$0'],
  ['\\theoremstyle', 'preamble', 'comp.catPreamble', undefined, '\\theoremstyle{${1:plain}}$0'],
  ['\\numberwithin', 'preamble', 'comp.catPreamble', undefined, '\\numberwithin{${1:equation}}{${2:section}}$0'],
  ['\\graphicspath', 'preamble', 'comp.catPreamble', undefined, '\\graphicspath{{${1:figures/}}}$0'],
  ['\\addbibresource', 'preamble', 'comp.catCite', undefined, '\\addbibresource{${1:references.bib}}$0'],
  ['\\hypersetup', 'preamble', 'comp.catPreamble', undefined, '\\hypersetup{${1:colorlinks=true}}$0'],
  ['\\geometry', 'preamble', 'comp.catPreamble', undefined, '\\geometry{${1:margin=1in}}$0'],
  ['\\usetikzlibrary', 'preamble', 'comp.catTikz', undefined, '\\usetikzlibrary{${1:arrows.meta,positioning}}$0'],
  ['\\usetheme', 'preamble', 'comp.catBeamer', undefined, '\\usetheme{${1:default}}$0'],
  ['\\usecolortheme', 'preamble', 'comp.catBeamer', undefined, '\\usecolortheme{${1:default}}$0'],
  ['\\setmainfont', 'preamble', 'comp.catPreamble', undefined, '\\setmainfont{${1}}$0'],
  ['\\setCJKmainfont', 'preamble', 'comp.catPreamble', undefined, '\\setCJKmainfont{${1}}$0'],
  ['\\lstset', 'preamble', 'comp.catPreamble', undefined, '\\lstset{${1:basicstyle=\\ttfamily\\small}}$0'],
  ['\\linespread', 'preamble', 'comp.catPreamble', undefined, '\\linespread{${1:1.25}}$0'],
  ['\\title', 'preamble', 'comp.catStruct', undefined, '\\title{${1}}$0'],
  ['\\subtitle', 'preamble', 'comp.catStruct', undefined, '\\subtitle{${1}}$0'],
  ['\\author', 'preamble', 'comp.catStruct', undefined, '\\author{${1}}$0'],
  ['\\institute', 'preamble', 'comp.catBeamer', undefined, '\\institute{${1}}$0'],
  ['\\date', 'preamble', 'comp.catStruct', undefined, '\\date{${1:\\today}}$0'],
  ['\\thanks', 'preamble', 'comp.catStruct', undefined, '\\thanks{${1}}$0'],

  // ---- Document Structure, Cross-Refs & Citations ----
  ['\\begin', 'any', 'comp.cmdBegin', undefined, '\\begin{$0}'],
  ['\\maketitle', 'body', 'comp.catStruct'],
  ['\\tableofcontents', 'body', 'comp.catStruct'],
  ['\\listoffigures', 'body', 'comp.catFloat'],
  ['\\listoftables', 'body', 'comp.catTable'],
  ['\\part', 'body', 'comp.catStruct', undefined, '\\part{${1}}$0'],
  ['\\chapter', 'body', 'comp.catStruct', undefined, '\\chapter{${1}}$0'],
  ['\\section', 'body', 'comp.cmdSection', undefined, '\\section{${1}}$0'],
  ['\\section*', 'body', 'comp.cmdSection', undefined, '\\section*{${1}}$0'],
  ['\\subsection', 'body', 'comp.cmdSubsection', undefined, '\\subsection{${1}}$0'],
  ['\\subsection*', 'body', 'comp.cmdSubsection', undefined, '\\subsection*{${1}}$0'],
  ['\\subsubsection', 'body', 'comp.cmdSubsubsection', undefined, '\\subsubsection{${1}}$0'],
  ['\\paragraph', 'body', 'comp.catStruct', undefined, '\\paragraph{${1}}$0'],
  ['\\appendix', 'body', 'comp.catStruct'],
  ['\\input', 'body', 'comp.catStruct', undefined, '\\input{${1}}$0'],
  ['\\include', 'body', 'comp.catStruct', undefined, '\\include{${1}}$0'],
  ['\\label', 'any', 'comp.cmdLabel', undefined, '\\label{${1}}$0'],
  ['\\ref', 'body', 'comp.cmdRef', undefined, '\\ref{${1}}$0'],
  ['\\eqref', 'any', 'comp.cmdEqref', undefined, '\\eqref{${1}}$0'],
  ['\\pageref', 'body', 'comp.catRef', undefined, '\\pageref{${1}}$0'],
  ['\\autoref', 'body', 'comp.catRef', undefined, '\\autoref{${1}}$0'],
  ['\\cref', 'body', 'comp.catRef', undefined, '\\cref{${1}}$0'],
  ['\\Cref', 'body', 'comp.catRef', undefined, '\\Cref{${1}}$0'],
  ['\\nameref', 'body', 'comp.catRef', undefined, '\\nameref{${1}}$0'],
  ['\\cite', 'body', 'comp.cmdCite', undefined, '\\cite{${1}}$0'],
  ['\\citet', 'body', 'comp.catCite', undefined, '\\citet{${1}}$0'],
  ['\\citep', 'body', 'comp.catCite', undefined, '\\citep{${1}}$0'],
  ['\\citeauthor', 'body', 'comp.catCite', undefined, '\\citeauthor{${1}}$0'],
  ['\\citeyear', 'body', 'comp.catCite', undefined, '\\citeyear{${1}}$0'],
  ['\\autocite', 'body', 'comp.catCite', undefined, '\\autocite{${1}}$0'],
  ['\\parencite', 'body', 'comp.catCite', undefined, '\\parencite{${1}}$0'],
  ['\\textcite', 'body', 'comp.catCite', undefined, '\\textcite{${1}}$0'],
  ['\\footcite', 'body', undefined, 'biblatex', '\\footcite{${1}}$0'],
  ['\\fullcite', 'body', undefined, 'biblatex', '\\fullcite{${1}}$0'],
  ['\\supercite', 'body', undefined, 'biblatex', '\\supercite{${1}}$0'],
  ['\\citetitle', 'body', undefined, 'biblatex', '\\citetitle{${1}}$0'],
  ['\\nocite', 'body', 'comp.catCite', undefined, '\\nocite{${1:*}}$0'],
  ['\\bibliography', 'body', 'comp.catCite', undefined, '\\bibliography{${1:references}}$0'],
  ['\\bibliographystyle', 'body', 'comp.catCite', undefined, '\\bibliographystyle{${1:plain}}$0'],
  ['\\printbibliography', 'body', 'comp.catCite'],

  // ---- Floats, Tables, Typography, Packages & Beamer ----
  ['\\includegraphics', 'body', 'comp.cmdIncludegraphics', undefined, '\\includegraphics[width=${1:0.8}\\linewidth]{${2}}$0'],
  ['\\caption', 'body', 'comp.catFloat', undefined, '\\caption{${1}}$0'],
  ['\\captionof', 'body', undefined, 'caption', '\\captionof{${1:figure}}{${2}}$0'],
  ['\\subcaption', 'body', 'comp.catFloat', undefined, '\\subcaption{${1}}$0'],
  ['\\centering', 'body', 'comp.catFloat'],
  ['\\toprule', 'body', 'comp.catTable'],
  ['\\midrule', 'body', 'comp.catTable'],
  ['\\bottomrule', 'body', 'comp.catTable'],
  ['\\cmidrule', 'body', 'comp.catTable', undefined, '\\cmidrule(lr){${1:2}-${2:3}}$0'],
  ['\\multicolumn', 'body', 'comp.catTable', undefined, '\\multicolumn{${1:2}}{${2:c}}{${3}}$0'],
  ['\\multirow', 'body', 'comp.catTable', undefined, '\\multirow{${1:2}}{*}{${2}}$0'],
  ['\\hline', 'body', 'comp.catTable'],
  ['\\cline', 'body', 'comp.catTable', undefined, '\\cline{${1:1}-${2:2}}$0'],
  ['\\textbf', 'body', 'comp.cmdTextbf', undefined, '\\textbf{${1}}$0'],
  ['\\textit', 'body', 'comp.cmdTextit', undefined, '\\textit{${1}}$0'],
  ['\\emph', 'body', 'comp.cmdEmph', undefined, '\\emph{${1}}$0'],
  ['\\texttt', 'body', 'comp.cmdTexttt', undefined, '\\texttt{${1}}$0'],
  ['\\textsc', 'body', 'comp.catText', undefined, '\\textsc{${1}}$0'],
  ['\\textrm', 'body', 'comp.catText', undefined, '\\textrm{${1}}$0'],
  ['\\textsf', 'body', 'comp.catText', undefined, '\\textsf{${1}}$0'],
  ['\\textcolor', 'any', 'comp.catText', undefined, '\\textcolor{${1:blue}}{${2}}$0'],
  ['\\href', 'body', 'comp.catText', undefined, '\\href{${1:https://}}{${2}}$0'],
  ['\\url', 'body', 'comp.catText', undefined, '\\url{${1:https://}}$0'],
  ['\\footnote', 'body', 'comp.catText', undefined, '\\footnote{${1}}$0'],
  ['\\footnotemark', 'body', 'comp.catText'],
  ['\\footnotetext', 'body', 'comp.catText', undefined, '\\footnotetext{${1}}$0'],
  ['\\enquote', 'body', undefined, 'csquotes', '\\enquote{${1}}$0'],
  ['\\marginpar', 'body', 'comp.catText', undefined, '\\marginpar{${1}}$0'],
  ['\\item', 'body', 'comp.catStruct', undefined, '\\item $0'],
  ['\\qedhere', 'math', 'comp.catMathOp'],
  ['\\num', 'any', 'comp.catMathOp', undefined, '\\num{${1}}$0'],
  ['\\qty', 'any', 'comp.catMathOp', undefined, '\\qty{${1}}{${2}}$0'],
  ['\\unit', 'any', 'comp.catMathOp', undefined, '\\unit{${1}}$0'],
  ['\\SI', 'any', 'comp.catMathOp', undefined, '\\SI{${1}}{${2}}$0'],
  ['\\si', 'any', 'comp.catMathOp', undefined, '\\si{${1}}$0'],
  ['\\frametitle', 'body', 'comp.catBeamer', undefined, '\\frametitle{${1}}$0'],
  ['\\framesubtitle', 'body', 'comp.catBeamer', undefined, '\\framesubtitle{${1}}$0'],
  ['\\pause', 'body', 'comp.catBeamer'],
  ['\\onslide', 'body', 'comp.catBeamer', undefined, '\\onslide<${1:2->}{${2}}$0'],
  ['\\uncover', 'body', 'comp.catBeamer', undefined, '\\uncover<${1:2->}{${2}}$0'],
  ['\\only', 'body', 'comp.catBeamer', undefined, '\\only<${1:2}>{${2}}$0'],
  ['\\alert', 'body', 'comp.catBeamer', undefined, '\\alert{${1}}$0'],
  ['\\note', 'body', 'comp.catBeamer', undefined, '\\note{${1}}$0'],
  ['\\draw', 'body', 'comp.catTikz', undefined, '\\draw (${1:0,0}) -- (${2:1,1});$0'],
  ['\\node', 'body', 'comp.catTikz', undefined, '\\node (${1:a}) at (${2:0,0}) {${3}};$0'],
  ['\\path', 'body', 'comp.catTikz', undefined, '\\path (${1:0,0}) -- (${2:1,1});$0'],
  ['\\coordinate', 'body', 'comp.catTikz', undefined, '\\coordinate (${1:p}) at (${2:0,0});$0'],
  ['\\hspace', 'any', 'comp.catSpacing', undefined, '\\hspace{${1:1em}}$0'],
  ['\\vspace', 'body', 'comp.catSpacing', undefined, '\\vspace{${1:1em}}$0'],
  ['\\hfill', 'body', 'comp.catSpacing'],
  ['\\vfill', 'body', 'comp.catSpacing'],
  ['\\noindent', 'body', 'comp.catSpacing'],
  ['\\smallskip', 'body', 'comp.catSpacing'],
  ['\\medskip', 'body', 'comp.catSpacing'],
  ['\\bigskip', 'body', 'comp.catSpacing'],
  ['\\clearpage', 'body', 'comp.catSpacing'],
  ['\\newpage', 'body', 'comp.catSpacing'],
];

export const BUILTIN_COMMANDS: readonly BuiltinCommandEntry[] = RAW_BUILTIN_COMMANDS.map(
  ([cmd, zone, detailKey, detailLiteral, snippet]) => ({ cmd, zone, detailKey, detailLiteral, snippet }),
);

export const BUILTIN_ENVS: readonly string[] = [
  'align', 'align*', 'aligned', 'alignat', 'alignat*', 'equation', 'equation*',
  'gather', 'gather*', 'gathered', 'multline', 'multline*', 'flalign', 'flalign*',
  'split', 'subequations', 'cases', 'dcases', 'rcases',
  'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'array',
  'theorem', 'lemma', 'proposition', 'corollary', 'definition', 'remark', 'proof',
  'example', 'assumption', 'conjecture', 'claim', 'abstract',
  'document', 'itemize', 'enumerate', 'description',
  'figure', 'figure*', 'subfigure', 'wrapfigure', 'sidewaysfigure', 'sidewaystable',
  'table', 'table*', 'subtable', 'tabular', 'tabular*', 'tabularx', 'longtable', 'threeparttable',
  'minipage', 'center', 'flushleft', 'flushright', 'quote', 'quotation',
  'verse', 'verbatim', 'lstlisting', 'minted', 'listing', 'algorithm', 'algorithm*', 'algorithmic',
  'tikzpicture', 'axis', 'scope',
  'frame', 'block', 'alertblock', 'exampleblock', 'columns', 'column',
  'thebibliography', 'appendix', 'appendices',
];

const MATH_ENV_SET = new Set([
  'equation', 'equation*', 'align', 'align*', 'aligned', 'alignat', 'alignat*',
  'gather', 'gather*', 'gathered', 'multline', 'multline*', 'flalign', 'flalign*',
  'split', 'subequations', 'cases', 'dcases', 'rcases', 'eqnarray', 'eqnarray*',
  'pmatrix', 'bmatrix', 'Bmatrix', 'vmatrix', 'Vmatrix', 'smallmatrix', 'array', 'math', 'displaymath',
]);

// Offer a small set of complete blocks when typing a direct prefix in prose.
// Keep the package name visible, without ever rewriting the preamble.
const PROSE_BLOCKS = ['figure', 'table', 'tabular', 'quote', 'quotation', 'algorithm', 'lstlisting'] as const;
const BODY_ENVS = ['figure', 'table', 'itemize', 'enumerate', 'quote', 'equation', 'abstract', 'algorithm', 'lstlisting'];
const MATH_ENVS = ['aligned', 'cases', 'pmatrix', 'bmatrix', 'array', 'gathered', 'split'];

function environmentDetail(env: string): string {
  switch (env) {
    case 'algorithm': case 'algorithm*': return 'algorithm';
    case 'algorithmic': return 'algpseudocode';
    case 'subfigure': case 'subtable': return 'subcaption';
    case 'lstlisting': return 'listings';
    case 'sidewaysfigure': case 'sidewaystable': return 'rotating';
    case 'longtable': case 'tabularx': case 'wrapfigure': case 'minted': return env;
    default: return t('comp.cmdBegin');
  }
}

function environmentBody(env: string): string {
  switch (env) {
    case 'figure': case 'figure*': case 'sidewaysfigure':
      return '[htbp]\n  \\centering\n  $1\n  \\caption{$2}$3';
    case 'table': case 'table*': case 'sidewaystable':
      return '[htbp]\n  \\centering\n  \\caption{$1}$2\n  \\begin{tabular}{${3:ll}}\n    $4 & $5 \\\\\n  \\end{tabular}';
    case 'tabular': case 'longtable': return '{${1:ll}}\n  $2 & $3 \\\\';
    case 'tabular*': return '{\\linewidth}{${1:ll}}\n  $2 & $3 \\\\';
    case 'tabularx': return '{\\linewidth}{${1:lX}}\n  $2 & $3 \\\\';
    case 'minipage': case 'column': case 'subfigure': case 'subtable': return '{${1:0.48}\\linewidth}\n  $2';
    case 'wrapfigure': return '{${1:r}}{${2:0.38}\\linewidth}\n  $3\n  \\caption{$4}$5';
    case 'itemize': case 'enumerate': return '\n  \\item $1';
    case 'description': return '\n  \\item[$1] $2';
    case 'thebibliography': return '{${1:9}}\n  \\bibitem{${2:key}} $3';
    case 'algorithm': case 'algorithm*': return '[htbp]\n  \\caption{$1}$2\n  $3';
    case 'algorithmic': return '[1]\n  \\State $1';
    case 'minted': return '{${1:text}}\n$2';
    case 'lstlisting': case 'verbatim': return '\n$1';
    case 'array': return '{${1:cc}}\n  $2 & $3';
    default: return '\n  $1';
  }
}

function environmentSnippet(env: string): string {
  return `${env}}${environmentBody(env)}\n\\end{${env}}$0`;
}

export const snippetHighlightEffect = StateEffect.define<{ from: number; to: number }[]>();
export const snippetHighlightField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(decos, tr) {
    let next = decos.map(tr.changes);
    for (const e of tr.effects) {
      if (e.is(snippetHighlightEffect)) {
        next = Decoration.set(
          e.value.filter((r) => r.from >= 0 && r.to <= tr.state.doc.length && r.from < r.to)
            .sort((a, b) => a.from - b.from).map((r) => Decoration.mark({ class: 'cm-snippet-stop' }).range(r.from, r.to)),
          true
        );
      }
    }
    return next;
  },
  provide: (f) => EditorView.decorations.from(f),
});

export function validateUserSnippet(s: UserSnippet, existingPrefixes: Set<string>): string | null {
  const prefix = s.prefix.trim();
  if (!prefix || prefix.length > 64) return t('comp.prefixMustBe1');
  if (/\s/.test(prefix)) return t('comp.prefixCannotContainWhitespace');
  if (existingPrefixes.has(prefix)) return t('comp.prefixAlreadyExists', { prefix });
  if (!s.body) return t('comp.enterSnippetBody');
  if (s.body.length > 16384) return t('comp.snippetBodyCannotExceed');
  if ((s.description || '').length > 200) return t('comp.descriptionCannotExceed200');
  for (const m of s.body.matchAll(/\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))/g)) {
    const name = m[1] || m[2];
    if (name !== 'TM_SELECTED_TEXT') return t('comp.unsupportedVariableOnlyTabstops', { name });
  }
  return null;
}

export function parseSnippetBody(body: string, selectedText: string): { text: string; stops: ParsedStop[] } {
  let out = ''; const stops: ParsedStop[] = [], defaults = new Map<number, string>();
  const subSel = (s: string) => s.replace(/\\\}/g, '}').replace(/\$\{TM_SELECTED_TEXT\}|\$TM_SELECTED_TEXT/g, () => selectedText);
  for (const dm of body.matchAll(/\$\{(\d+):((?:\\\}|[^}])*)\}/g)) {
    const idx = parseInt(dm[1], 10);
    if (!defaults.has(idx)) defaults.set(idx, subSel(dm[2]));
  }
  for (let i = 0; i < body.length;) {
    if (body[i] === '\\' && body[i + 1] === '$') { out += '$'; i += 2; continue; }
    if (body[i] === '$') {
      if (body.startsWith('${TM_SELECTED_TEXT}', i)) { out += selectedText; i += 19; continue; }
      if (body.startsWith('$TM_SELECTED_TEXT', i)) { out += selectedText; i += 17; continue; }
      if (body[i + 1] === '{' && /^\d+/.test(body.slice(i + 2))) {
        let d = 1, j = i + 2;
        while (j < body.length && d > 0) {
          if (body[j] === '\\') { j += 2; continue; }
          if (body[j] === '$' && body[j + 1] === '{') { d++; j += 2; continue; }
          if (body[j] === '}' && --d === 0) break;
          j++;
        }
        if (d === 0) {
          const inner = body.slice(i + 2, j), colon = inner.indexOf(':');
          const idx = parseInt(colon === -1 ? inner : inner.slice(0, colon), 10);
          const def = colon === -1 ? (defaults.get(idx) || '') : subSel(inner.slice(colon + 1));
          if (!defaults.has(idx) && def) defaults.set(idx, def);
          const resolved = def || defaults.get(idx) || '', from = out.length;
          out += resolved; stops.push({ index: idx, from, to: out.length, defaultText: resolved });
          i = j + 1; continue;
        }
      }
      const m = /^\$(\d+)/.exec(body.slice(i));
      if (m) {
        const idx = parseInt(m[1], 10), resolved = idx === 0 ? '' : (defaults.get(idx) || ''), from = out.length;
        out += resolved; stops.push({ index: idx, from, to: out.length, defaultText: resolved });
        i += m[0].length; continue;
      }
    }
    out += body[i++];
  }
  return { text: out, stops };
}

type ExtProvider = (line0: number, char0: number) => Promise<{ label: string; detail: string; insertText: string; kind: CompletionItem['kind'] }[]>;

export interface CompletionUsageTracker {
  counts: ReadonlyMap<string, number>;
  recent: ReadonlyMap<string, number>;
  seq: number;
}

const MAX_USAGE_ENTRIES = 512;
const MAX_RECENT_ENTRIES = 256;

function computeUsageBonus(tracker: CompletionUsageTracker | undefined, kind: CompletionItem['kind'], key: string): number {
  if (!tracker) return 0;
  const scoped = `${kind}:${key}`;
  const count = tracker.counts.get(scoped) ?? tracker.counts.get(key) ?? 0;
  const freqBonus = Math.min(12, count * 2);
  const recSeq = tracker.recent.get(scoped);
  if (recSeq === undefined || tracker.seq <= 0) return freqBonus;
  const age = Math.max(0, tracker.seq - recSeq);
  const recencyBonus = Math.max(4, 30 - Math.min(26, age * 1.5));
  return freqBonus + recencyBonus;
}

function isAsciiAlnum(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

/**
 * Fast fuzzy subsequence scorer (lower = better match; `null` = no match).
 * Prioritizes exact -> prefix -> contiguous substring -> tight word-boundary subsequence.
 * Uses pure charCode scans (zero regex allocations) so 5k-symbol ranking stays < 1ms.
 */
export function fuzzySubsequenceScore(query: string, target: string): number | null {
  return fuzzySubsequenceScoreLow(query.toLowerCase(), target);
}

function fuzzySubsequenceScoreLow(q: string, target: string): number | null {
  if (!q) return 0;
  const tgt = target.toLowerCase();
  if (tgt === q) return -120;
  // Reject impossible subsequences before scanning long shared prefixes.
  if (q.length > tgt.length || tgt.indexOf(q[q.length - 1], q.length - 1) < 0) return null;
  const subIdx = tgt.indexOf(q);
  if (subIdx === 0) return -55 + (tgt.length - q.length) * 0.04;
  if (subIdx > 0) {
    const boundary = !isAsciiAlnum(tgt.charCodeAt(subIdx - 1));
    return (boundary ? -28 : -16) + subIdx * 0.2 + (tgt.length - q.length) * 0.04;
  }
  if (q.length < 2) return null;
  return scoreNonContiguous(q, target, tgt);
}

function scoreNonContiguous(q: string, target: string, tgt: string): number | null {
  let qi = 0;
  let lastIdx = -1;
  let gapPenalty = 0;
  let boundaryBonus = 0;
  let runBonus = 0;
  const qLen = q.length;
  const tLen = tgt.length;
  for (let ti = 0; ti <= tLen - (qLen - qi) && qi < qLen; ti++) {
    if (tgt.charCodeAt(ti) === q.charCodeAt(qi)) {
      if (lastIdx >= 0) {
        if (ti === lastIdx + 1) runBonus += 2.5;
        else gapPenalty += (ti - lastIdx - 1) * 1.1;
      } else {
        gapPenalty += ti * 0.5;
      }
      const tc = target.charCodeAt(ti);
      if (ti === 0 || !isAsciiAlnum(target.charCodeAt(ti - 1)) || (tc >= 65 && tc <= 90)) {
        boundaryBonus += 3;
      }
      lastIdx = ti;
      qi++;
    }
  }
  if (qi < qLen) return null;
  return 12 + gapPenalty - boundaryBonus - runBonus + tLen * 0.03;
}

function localOpenEnvironments(doc: Text, pos: number, lineNumber: number): string[] {
  const winStart = Math.max(1, lineNumber - 60);
  const envStack: string[] = [];
  for (let ln = winStart; ln <= lineNumber; ln++) {
    const line = doc.line(ln);
    if (line.text.indexOf('\\begin{') === -1 && line.text.indexOf('\\end{') === -1) continue;
    for (const tag of scanLineEnvTags(line.text, line.from, ln)) {
      if (tag.tagTo > pos) break;
      if (tag.name === 'document') envStack.length = 0;
      if (tag.kind === 'begin') envStack.push(tag.name);
      else {
        for (let i = envStack.length - 1; i >= 0; i--) {
          if (envStack[i] === tag.name) { envStack.splice(i, 1); break; }
        }
      }
    }
  }
  return envStack;
}

/** Bounded preamble and local scan, independent of manuscript length. */
export function detectCompletionZone(doc: Text, pos: number): CompletionZone {
  const clamped = Math.max(0, Math.min(pos, doc.length));
  const curLine = doc.lineAt(clamped);
  const headSlice = doc.sliceString(0, Math.min(doc.length, 24000));
  const beginDocIdx = headSlice.indexOf('\\begin{document}');
  if (beginDocIdx >= 0 && clamped < beginDocIdx) return 'preamble';
  if (beginDocIdx < 0 && doc.length <= 24000 && /^\s*\\documentclass\b/m.test(headSlice)) return 'preamble';

  const envStack = localOpenEnvironments(doc, clamped, curLine.number);
  for (let i = envStack.length - 1; i >= 0; i--) {
    if (MATH_ENV_SET.has(envStack[i])) return 'math';
  }

  // Inline / display math delimiter parity check on local paragraph window
  const paraStartLine = Math.max(1, curLine.number - 8);
  const localBefore = doc.sliceString(doc.line(paraStartLine).from, clamped);
  let inSingleDollar = false;
  let inDoubleDollar = false;
  let inParenMath = false;
  let inBracketMath = false;
  for (let i = 0; i < localBefore.length; i++) {
    const ch = localBefore[i];
    if (ch === '%' && (i === 0 || localBefore[i - 1] !== '\\')) {
      const nl = localBefore.indexOf('\n', i);
      if (nl < 0) break;
      i = nl;
      continue;
    }
    if (ch === '\\') {
      const nx = localBefore[i + 1];
      if (nx === '(') { inParenMath = true; i++; continue; }
      if (nx === ')') { inParenMath = false; i++; continue; }
      if (nx === '[') { inBracketMath = true; i++; continue; }
      if (nx === ']') { inBracketMath = false; i++; continue; }
      i++;
      continue;
    }
    if (ch === '$') {
      if (localBefore[i + 1] === '$') {
        inDoubleDollar = !inDoubleDollar;
        i++;
      } else if (!inDoubleDollar) {
        inSingleDollar = !inSingleDollar;
      }
    }
  }
  if (inSingleDollar || inDoubleDollar || inParenMath || inBracketMath) return 'math';
  return 'body';
}

function formatLabelDetail(
  key: string,
  meta: LabelCompletionMeta | undefined,
  auxMap?: ReadonlyMap<string, NormalizedGhostLabel>,
): string {
  const auxEntry = auxMap?.get(key);
  const auxTag = auxEntry
    ? formatGhostLabelText(key, auxEntry)
    : (meta?.auxNum ? (meta.auxKind === 'equation' && !meta.auxNum.startsWith('(') ? `(${meta.auxNum})` : meta.auxNum) : '');
  const ctx = (meta?.context || '').trim();
  if (auxTag && ctx) return `${auxTag} · ${ctx}`;
  if (auxTag) return auxTag;
  if (ctx) return ctx;
  return t('comp.cmdLabel');
}

// Keep just the visible prefix of the stable (score, label) ordering. Format
// details only for winners, especially on an empty query over a large bibliography.
interface SymbolMatch { index: number; label: string; sortKey: number }
function retainMatch(best: SymbolMatch[], limit: number, index: number, label: string, sortKey: number): void {
  if (limit <= 0) return;
  let lo = 0, hi = best.length;
  if (hi >= limit && sortKey > best[hi - 1].sortKey) return;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1, other = best[mid];
    if (sortKey < other.sortKey || (sortKey === other.sortKey && label.localeCompare(other.label) < 0)) hi = mid;
    else lo = mid + 1;
  }
  if (lo >= limit) return;
  best.splice(lo, 0, { index, label, sortKey });
  if (best.length > limit) best.pop();
}

export function rankLabelCandidates(
  labels: readonly (string | LabelCompletionMeta)[],
  query: string,
  refCommand = 'ref',
  tracker?: CompletionUsageTracker,
  limit = 24,
  auxMap?: ReadonlyMap<string, NormalizedGhostLabel>,
): CompletionItem[] {
  const qLow = query.trim().toLowerCase();
  const isEqRef = refCommand.toLowerCase() === 'eqref';
  // A digit in a label query must occur literally, regardless of case folding.
  const digit = qLow.match(/[0-9]/)?.[0];
  const scored: SymbolMatch[] = [];

  for (let i = 0; i < labels.length; i++) {
    const raw = labels[i];
    const isStr = typeof raw === 'string';
    const key = isStr ? raw : raw.key;
    if (digit && !key.includes(digit) && (isStr || !raw.context?.includes(digit))) continue;
    let matchScore = fuzzySubsequenceScoreLow(qLow, key);

    if (matchScore === null) {
      if (!qLow) continue;
      if (!isStr && raw.context) {
        const ctxScore = fuzzySubsequenceScoreLow(qLow, raw.context);
        if (ctxScore !== null) matchScore = ctxScore + 26;
      }
      if (matchScore === null) continue;
    }

    let score = matchScore;
    if (isEqRef && (/^(?:eq|eqn)[:._-]/i.test(key) || auxMap?.get(key)?.kind === 'equation')) score -= 18;
    score -= computeUsageBonus(tracker, 'label', key);
    retainMatch(scored, limit, i, key, score);
  }
  return scored.map(({ index, label, sortKey }) => {
    const raw = labels[index];
    const detail = formatLabelDetail(label, typeof raw === 'string' ? undefined : raw, auxMap);
    return { label, detail, insertText: label, isSnippet: false, kind: 'label', sortKey };
  });
}

function compactBibAuthor(rawAuthor: string): string {
  const clean = rawAuthor.replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const authors = clean.split(/\s+and\s+/i).map((a) => a.trim()).filter(Boolean);
  if (!authors.length) return '';
  const surname = (a: string) => {
    if (a.includes(',')) return a.split(',')[0].trim();
    const parts = a.split(/\s+/);
    return parts[parts.length - 1] || a;
  };
  if (authors.length === 1) return surname(authors[0]);
  if (authors.length === 2) return `${surname(authors[0])} & ${surname(authors[1])}`;
  return `${surname(authors[0])} et al.`;
}

function formatCiteDetail(c: CiteCompletionEntry): string {
  const parts: string[] = [];
  const auth = c.author ? compactBibAuthor(c.author) : '';
  if (auth && c.year) parts.push(`${auth} (${c.year})`);
  else if (auth) parts.push(auth);
  else if (c.year) parts.push(`(${c.year})`);
  if (c.title) parts.push(c.title.length > 62 ? `${c.title.slice(0, 61)}…` : c.title);
  return parts.join(' · ') || t('comp.citation');
}

export function rankCiteCandidates(
  cites: readonly CiteCompletionEntry[],
  query: string,
  tracker?: CompletionUsageTracker,
  limit = 24,
): CompletionItem[] {
  const qLow = query.trim().toLowerCase();
  const scored: SymbolMatch[] = [];

  for (let i = 0; i < cites.length; i++) {
    const c = cites[i];
    let matchScore = fuzzySubsequenceScoreLow(qLow, c.key);
    if (qLow) {
      const authScore = c.author ? fuzzySubsequenceScoreLow(qLow, c.author) : null;
      const yearScore = c.year ? fuzzySubsequenceScoreLow(qLow, c.year) : null;
      const titleScore = c.title ? fuzzySubsequenceScoreLow(qLow, c.title) : null;
      if (authScore !== null && (matchScore === null || authScore + 12 < matchScore)) matchScore = authScore + 12;
      if (yearScore !== null && (matchScore === null || yearScore + 14 < matchScore)) matchScore = yearScore + 14;
      if (titleScore !== null && (matchScore === null || titleScore + 18 < matchScore)) matchScore = titleScore + 18;
    }
    if (matchScore === null) continue;

    retainMatch(scored, limit, i, c.key, matchScore - computeUsageBonus(tracker, 'cite', c.key));
  }
  return scored.map(({ index, label, sortKey }) => ({
    label, detail: formatCiteDetail(cites[index]), insertText: label, isSnippet: false, kind: 'cite', sortKey,
  }));
}

const IMAGE_EXT_RE = /\.(?:pdf|png|jpe?g|eps|svg|webp|tiff?)$/i;
const TEX_EXT_RE = /\.tex$/i;
const BIB_EXT_RE = /\.bib$/i;

export function rankFileCandidates(
  files: readonly string[],
  query: string,
  kind: FileCompletionKind,
  tracker?: CompletionUsageTracker,
  limit = 24,
  preserveExtension = false,
): CompletionItem[] {
  const q = query.trim().replace(/\\/g, '/');
  const scored: CompletionItem[] = [];

  for (let i = 0; i < files.length; i++) {
    const rel = files[i].replace(/\\/g, '/').replace(/^\.\//, '');
    if (!rel || rel.startsWith('.texline-cache/') || rel.startsWith('.git/')) continue;

    const isImg = IMAGE_EXT_RE.test(rel);
    const isTex = TEX_EXT_RE.test(rel);
    const isBib = BIB_EXT_RE.test(rel);
    if (kind === 'image' && !isImg) continue;
    if (kind === 'tex' && !isTex) continue;
    if (kind === 'bib' && !isBib) continue;

    const baseName = rel.split('/').pop() || rel;
    const relScore = fuzzySubsequenceScore(q, rel);
    const baseScore = fuzzySubsequenceScore(q, baseName);
    const matchScore = relScore !== null && baseScore !== null
      ? Math.min(relScore, baseScore - 4)
      : (baseScore ?? relScore);
    if (matchScore === null) continue;

    const insertText = preserveExtension
      ? rel
      : kind === 'tex'
        ? rel.replace(/\.tex$/i, '')
        : kind === 'bib' && !q.includes('.bib')
          ? rel.replace(/\.bib$/i, '')
          : rel;
    const detail = isImg
      ? t('comp.fileImage')
      : isTex ? t('comp.fileTex')
      : isBib ? t('comp.fileBib')
      : t('comp.fileRel');

    scored.push({
      label: rel,
      detail,
      insertText,
      isSnippet: false,
      kind: 'file',
      sortKey: matchScore - computeUsageBonus(tracker, 'file', rel),
    });
  }

  scored.sort((a, b) => a.sortKey - b.sortKey || a.label.localeCompare(b.label));
  return scored.slice(0, limit);
}

const CORE_PRIORITY_CMDS = new Set([
  '\\usepackage', '\\documentclass', '\\newcommand', '\\newtheorem',
  '\\frac', '\\sqrt', '\\sum', '\\int', '\\lim', '\\mathbb', '\\mathcal', '\\mathrm',
  '\\begin', '\\section', '\\subsection', '\\textbf', '\\emph', '\\label', '\\ref', '\\eqref', '\\cite', '\\includegraphics',
  '\\footnote', '\\caption',
]);

function zoneBias(cmdZone: CompletionCommandZone, activeZone: CompletionZone | undefined): number {
  if (!activeZone || cmdZone === 'any') return 0;
  if (cmdZone === activeZone) return -14;
  if (activeZone === 'math' && cmdZone === 'preamble') return 26;
  if (activeZone === 'preamble' && cmdZone === 'math') return 22;
  if (activeZone === 'body' && cmdZone === 'preamble') return 14;
  return 6;
}

export function rankCommandCandidates(
  query: string,
  projectMacros: readonly ExtractedMacroSignature[],
  snippets: readonly UserSnippet[],
  tracker?: CompletionUsageTracker,
  limit = 18,
  activeZone?: CompletionZone,
): CompletionItem[] {
  const qLow = (query.startsWith('\\') ? query.slice(1) : query).toLowerCase();
  const cands: CompletionItem[] = [];
  const seenMacroCmds = new Set<string>();

  for (const s of snippets) {
    if (!s.prefix.startsWith('\\')) continue;
    const ms = fuzzySubsequenceScoreLow(qLow, s.prefix.slice(1));
    if (ms === null) continue;
    const exact = s.prefix === query;
    const score = (exact ? -145 : ms - 18) - computeUsageBonus(tracker, 'snippet', s.prefix);
    cands.push({
      label: s.prefix,
      detail: s.description || t('comp.snippet'),
      insertText: s.body,
      isSnippet: true,
      kind: 'snippet',
      sortKey: score,
    });
  }

  for (const pm of projectMacros) {
    const ms = fuzzySubsequenceScoreLow(qLow, pm.cmd.slice(1));
    if (ms === null) continue;
    seenMacroCmds.add(pm.cmd);
    const built = buildMacroSnippet(pm);
    const exact = pm.cmd === query;
    const arityBoost = pm.args > 0 ? -2 : 0;
    const zoneAdj = activeZone === 'math' && pm.kind === 'operator' ? -8 : 0;
    const score = (exact ? -135 : ms - 14) + arityBoost + zoneAdj - computeUsageBonus(tracker, 'macro', pm.cmd);
    const detail = pm.body
      ? pm.body
      : pm.kind === 'operator'
        ? t('comp.mathOperator')
        : t('comp.macro');
    cands.push({
      label: built.label,
      detail,
      insertText: built.insertText,
      isSnippet: built.isSnippet,
      kind: 'macro',
      sortKey: score,
    });
  }

  if (activeZone === 'body' && qLow.length >= 3) {
    for (const env of PROSE_BLOCKS) {
      if (!env.startsWith(qLow) || seenMacroCmds.has('\\' + env) || seenMacroCmds.has(query)) continue;
      if (snippets.some(s => s.prefix === query || s.prefix === '\\' + env)) continue;
      cands.push({
        label: `\\begin{${env}}`,
        detail: environmentDetail(env),
        insertText: '\\begin{' + environmentSnippet(env),
        isSnippet: true,
        kind: 'env',
        sortKey: env === qLow ? -118 : -70 + (env.length - qLow.length) * 0.04,
      });
    }
  }

  for (const b of BUILTIN_COMMANDS) {
    if (seenMacroCmds.has(b.cmd)) continue;
    const ms = fuzzySubsequenceScoreLow(qLow, b.cmd.slice(1));
    if (ms === null) continue;
    const exact = b.cmd === query;
    const score =
      (exact ? -120 : ms + 8) +
      zoneBias(b.zone, activeZone) -
      (CORE_PRIORITY_CMDS.has(b.cmd) ? 4 : 0) -
      computeUsageBonus(tracker, 'command', b.cmd) +
      (b.snippet ? -1 : 0);
    cands.push({
      label: b.snippet ? `${b.cmd}…` : b.cmd,
      detail: b.detailKey ? t(b.detailKey) : (b.detailLiteral || ''),
      insertText: b.snippet || b.cmd,
      isSnippet: Boolean(b.snippet),
      kind: 'command',
      sortKey: score,
    });
  }

  cands.sort((a, b) => a.sortKey - b.sortKey || a.label.localeCompare(b.label));
  return cands.slice(0, limit);
}

export interface LabelPrefixContext {
  prefix: string;
  sourceEnv: string;
  title?: string;
}

const LABEL_ENV_PREFIX_MAP: Record<string, string> = {
  equation: 'eq:', 'equation*': 'eq:',
  align: 'eq:', 'align*': 'eq:', aligned: 'eq:',
  gather: 'eq:', 'gather*': 'eq:', gathered: 'eq:',
  multline: 'eq:', 'multline*': 'eq:',
  flalign: 'eq:', 'flalign*': 'eq:',
  alignat: 'eq:', 'alignat*': 'eq:',
  eqnarray: 'eq:', 'eqnarray*': 'eq:',
  subequations: 'eq:', split: 'eq:',
  theorem: 'thm:', thm: 'thm:',
  lemma: 'lem:', lem: 'lem:',
  proposition: 'prop:', prop: 'prop:',
  corollary: 'cor:', cor: 'cor:',
  definition: 'def:', def: 'def:', defn: 'def:',
  remark: 'rem:', rem: 'rem:',
  example: 'ex:', ex: 'ex:',
  assumption: 'assump:', assump: 'assump:',
  conjecture: 'conj:', conj: 'conj:',
  figure: 'fig:', 'figure*': 'fig:', subfigure: 'fig:', wrapfigure: 'fig:', sidewaysfigure: 'fig:',
  table: 'tab:', 'table*': 'tab:', subtable: 'tab:', longtable: 'tab:', sidewaystable: 'tab:',
  algorithm: 'alg:', 'algorithm*': 'alg:', algorithm2e: 'alg:',
  listing: 'lst:', 'listing*': 'lst:',
};

const STANDARD_LABEL_PREFIXES: readonly { prefix: string; detailKey: MessageKey }[] = [
  { prefix: 'sec:', detailKey: 'comp.prefixSec' },
  { prefix: 'fig:', detailKey: 'comp.prefixFig' },
  { prefix: 'tab:', detailKey: 'comp.prefixTab' },
  { prefix: 'alg:', detailKey: 'comp.prefixAlg' },
  { prefix: 'lst:', detailKey: 'comp.prefixLst' },
  { prefix: 'fn:', detailKey: 'comp.prefixFn' },
  { prefix: 'eq:', detailKey: 'comp.prefixEq' },
  { prefix: 'thm:', detailKey: 'comp.prefixThm' },
  { prefix: 'lem:', detailKey: 'comp.prefixLem' },
  { prefix: 'prop:', detailKey: 'comp.prefixProp' },
  { prefix: 'cor:', detailKey: 'comp.prefixCor' },
  { prefix: 'def:', detailKey: 'comp.prefixDef' },
];

const LABEL_CTX_SCAN_LINES = 80;
const LITERAL_LABEL_ENV_RE = /^(?:[vV]erbatim|lstlisting|minted|comment)\*?$/;
const HEADING_TITLE_RE = /\\(part|chapter|section|subsection|subsubsection|paragraph)\*?(?:\[[^\]]*\])?\{([^}]+)\}/;
const CAPTION_TITLE_RE = /\\caption\s*(?:\[[^\]]*\]\s*)?\{((?:[^{}]|\{[^{}]*\})+)\}/;
const CAPTION_PREFIXES = new Set(['fig:', 'tab:', 'alg:', 'lst:']);

export function slugifyLatexTitle(rawTitle: string): string {
  const cleaned = rawTitle
    .replace(/\\(?:textbf|textit|textrm|textsf|texttt|emph|mathrm|mathbf|mathcal|mathbb|text)\s*\{([^}]*)\}/g, '$1')
    .replace(/\\[a-zA-Z@]+\*?/g, ' ')
    .replace(/[{}$\\]/g, ' ')
    .toLowerCase();
  const slug = cleaned
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!slug) return '';
  if (slug.length <= 36) return slug;
  const cut = slug.slice(0, 36);
  const lastDash = cut.lastIndexOf('-');
  return lastDash >= 12 ? cut.slice(0, lastDash) : cut.replace(/-+$/, '');
}

export function detectLabelContext(doc: Text, pos: number): LabelPrefixContext | null {
  const clampedPos = Math.max(0, Math.min(pos, doc.length));
  const curLineObj = doc.lineAt(clampedPos);
  const curLine = curLineObj.number;
  const winStart = Math.max(1, curLine - LABEL_CTX_SCAN_LINES);

  const stack: { name: string; lineNumber: number; tagTo: number }[] = [];
  let literalEnv: string | null = null;

  for (let ln = winStart; ln <= curLine; ln++) {
    const line = doc.line(ln);
    if (line.text.indexOf('\\begin{') === -1 && line.text.indexOf('\\end{') === -1) continue;
    for (const tag of scanLineEnvTags(line.text, line.from, ln)) {
      if (tag.tagTo > clampedPos) break;
      if (literalEnv !== null) {
        if (tag.kind === 'end' && tag.name === literalEnv) literalEnv = null;
        continue;
      }
      if (tag.kind === 'begin' && LITERAL_LABEL_ENV_RE.test(tag.name)) {
        literalEnv = tag.name;
        continue;
      }
      if (tag.name === 'document') {
        stack.length = 0;
        continue;
      }
      if (tag.kind === 'begin') {
        stack.push({ name: tag.name, lineNumber: ln, tagTo: tag.tagTo });
      } else {
        for (let i = stack.length - 1; i >= 0; i--) {
          if (stack[i].name === tag.name) {
            stack.splice(i, 1);
            break;
          }
        }
      }
    }
  }

  if (literalEnv !== null) return null;

  const sameLineBefore = stripLatexCommentsAndVerb(curLineObj.text.slice(0, clampedPos - curLineObj.from));
  if (/\\footnote(?:text)?(?:\[[^\]]*\])?\s*\{(?:[^{}]|\{[^{}]*\})*\\label\{[^{}]*$/.test(sameLineBefore)) {
    return { prefix: 'fn:', sourceEnv: 'footnote' };
  }
  const captionOf = /\\captionof\{(figure|table|algorithm|listing)\}(?:\[[^\]]*\])?\{([^}]+)\}\s*\\label\{[^{}]*$/.exec(sameLineBefore);
  if (captionOf) {
    return { prefix: LABEL_ENV_PREFIX_MAP[captionOf[1]], sourceEnv: captionOf[1], title: captionOf[2].trim() };
  }

  for (let i = stack.length - 1; i >= 0; i--) {
    const entry = stack[i];
    if (!Object.hasOwn(LABEL_ENV_PREFIX_MAP, entry.name)) continue;
    const prefix = LABEL_ENV_PREFIX_MAP[entry.name];

    let title: string | undefined;
    if (CAPTION_PREFIXES.has(prefix)) {
      const scanEnd = Math.min(doc.lines, curLine + 5);
      for (let ln = entry.lineNumber; ln <= scanEnd; ln++) {
        const line = doc.line(ln);
        const start = ln === entry.lineNumber ? entry.tagTo - line.from : 0;
        const code = stripLatexCommentsAndVerb(line.text.slice(start));
        const end = code.indexOf(`\\end{${entry.name}}`);
        const capM = CAPTION_TITLE_RE.exec(end < 0 ? code : code.slice(0, end));
        if (capM) title = capM[1].trim();
        if (end >= 0 || (title && ln >= curLine)) break;
      }
    } else if (prefix !== 'eq:') {
      const openLine = doc.line(entry.lineNumber);
      const afterBegin = stripLatexCommentsAndVerb(openLine.text).slice(entry.tagTo - openLine.from);
      const optM = /^\s*\[([^\]]+)\]/.exec(afterBegin);
      if (optM) title = optM[1].trim();
    }
    return { prefix, sourceEnv: entry.name, title };
  }

  const sameHeading = HEADING_TITLE_RE.exec(sameLineBefore);
  if (sameHeading) {
    return { prefix: 'sec:', sourceEnv: sameHeading[1], title: sameHeading[2].trim() };
  }

  let nonBlankSeen = 0;
  for (let ln = curLine - 1; ln >= Math.max(1, curLine - 6); ln--) {
    const code = stripLatexCommentsAndVerb(doc.line(ln).text).trim();
    if (!code) continue;
    const hm = HEADING_TITLE_RE.exec(code);
    if (hm) return { prefix: 'sec:', sourceEnv: hm[1], title: hm[2].trim() };
    if (++nonBlankSeen >= 2) break;
  }

  return null;
}

export function suggestLabelPrefixesForContext(
  doc: Text,
  pos: number,
  query = '',
  existingLabels: readonly string[] | ReadonlySet<string> = [],
): CompletionItem[] {
  const q = query.trim().toLowerCase();
  const ctx = detectLabelContext(doc, pos);
  const existingSet = 'has' in existingLabels ? existingLabels : new Set(existingLabels);
  const items: CompletionItem[] = [];
  const seen = new Set<string>();

  const pushItem = (label: string, detail: string, sortKey: number) => {
    if (seen.has(label)) return;
    if (q && !label.toLowerCase().startsWith(q)) return;
    seen.add(label);
    items.push({ label, detail, insertText: label, isSnippet: false, kind: 'label', sortKey });
  };

  if (ctx) {
    const slug = ctx.title ? slugifyLatexTitle(ctx.title) : '';
    if (slug) {
      let fullKey = `${ctx.prefix}${slug}`;
      if (existingSet?.has(fullKey)) {
        let n = 2;
        while (existingSet.has(`${fullKey}-${n}`)) n++;
        fullKey = `${fullKey}-${n}`;
      }
      pushItem(fullKey, ctx.title || t('comp.smartLabel'), -200);
    }
    const std = STANDARD_LABEL_PREFIXES.find((p) => p.prefix === ctx.prefix);
    pushItem(
      ctx.prefix,
      std ? t(std.detailKey) : t('comp.contextLabelPrefix'),
      slug ? -150 : -200,
    );
  }

  for (let i = 0; i < STANDARD_LABEL_PREFIXES.length; i++) {
    const p = STANDARD_LABEL_PREFIXES[i];
    pushItem(p.prefix, t(p.detailKey), i);
  }

  items.sort((a, b) => a.sortKey - b.sortKey || a.label.localeCompare(b.label));
  return items.slice(0, 12);
}

// A comma inside a caption or a bracketed language dialect is not an option separator.
function listingLabel(source: string, start: number): LabelCompletionMeta | undefined {
  if (source[start] !== '[') return;
  let braces = 0, brackets = 0, from = start + 1, key = '', context = '';
  const stop = Math.min(start + 2048, source.length);
  for (let i = from; i < stop; i++) {
    const ch = source[i];
    if (ch === '\\') { i++; continue; }
    if (ch === '%') {
      while (i < stop && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '{') braces++;
    else if (ch === '}' && braces) braces--;
    else if (!braces && ch === '[') brackets++;
    else if (!braces && ch === ']' && brackets) brackets--;
    else if (!braces && !brackets && (ch === ',' || ch === ']')) {
      const option = source.slice(from, i).replace(/%[^\n]*/g, '').trim();
      const field = /^(label|caption)\s*=\s*(.+)$/s.exec(option);
      if (field) {
        const value = field[2].replace(/^\{(.*)\}$/s, '$1').trim();
        if (field[1] === 'label' && /^[^\s,{}\\%]+$/.test(value)) key = value;
        if (field[1] === 'caption') context = value.slice(0, 90);
      }
      if (ch === ']') return key ? { key, context: context || 'listings' } : undefined;
      from = i + 1;
    }
  }
}

function extractLabelContextSnippet(docText: string, labelPos: number): string {
  const winStart = Math.max(0, labelPos - 320);
  const winEnd = Math.min(docText.length, labelPos + 240);
  const before = docText.slice(winStart, labelPos);
  const after = docText.slice(labelPos, winEnd);

  // Determine the innermost open \begin{env} before \label{...} inside this local window
  let activeEnv = '';
  let activeEnvIdx = -1;
  let activeEnvOpt = '';
  const envStack: { name: string; idx: number; opt: string }[] = [];
  const envRe = /\\(begin|end)\{([a-zA-Z0-9_*]+)\}(?:\s*\[([^\]]{1,80})\])?/g;
  let em: RegExpExecArray | null;
  while ((em = envRe.exec(before)) !== null) {
    if (em[1] === 'begin') {
      envStack.push({ name: em[2], idx: em.index, opt: (em[3] || '').trim() });
    } else {
      for (let i = envStack.length - 1; i >= 0; i--) {
        if (envStack[i].name === em[2]) { envStack.splice(i, 1); break; }
      }
    }
  }
  if (envStack.length) {
    const top = envStack[envStack.length - 1];
    activeEnv = top.name;
    activeEnvIdx = top.idx;
    activeEnvOpt = top.opt;
  }

  const cleanLine = (s: string) => s.replace(/%.*$/, '').replace(/\s+/g, ' ').trim();
  const clampSnippet = (s: string, max = 46): string => {
    const t = s.replace(/\s+/g, ' ').trim();
    if (t.length <= max) return t;
    const cut = t.slice(0, max - 1).replace(/[\\(\[{,\s]+$/, '');
    return `${cut || t.slice(0, max - 1)}…`;
  };
  const isMathEnv = /^(?:equation|align|gather|multline|flalign|alignat|eqnarray|subequations|split)\*?$/.test(activeEnv);
  const isFloatEnv = CAPTION_PREFIXES.has(LABEL_ENV_PREFIX_MAP[activeEnv]);
  const isTheoremEnv = /^(?:theorem|lemma|proposition|corollary|definition|remark|example|assumption|conjecture|thm|lem|prop|cor|def|defn|rem)\*?$/.test(activeEnv);

  // 1. Floats: prefer \caption inside the same float environment
  if (isFloatEnv) {
    const scopeBefore = before.slice(activeEnvIdx);
    const capBefore = /\\caption(?:\[[^\]]*\])?\{([^}]{1,90})\}(?![\s\S]*\\caption)/.exec(scopeBefore);
    if (capBefore) return clampSnippet(capBefore[1]);
    const end = after.indexOf(`\\end{${activeEnv}}`);
    const capAfter = CAPTION_TITLE_RE.exec(end < 0 ? after : after.slice(0, end));
    if (capAfter) return clampSnippet(capAfter[1]);
    return '';
  }

  // 2. Equations: always extract the equation body (after \label, or before \label if placed at the end)
  if (isMathEnv) {
    const closeIdx = after.indexOf('}');
    if (closeIdx >= 0) {
      const endPos = after.search(/\\end\{/);
      const bodyAfter = endPos >= 0 ? after.slice(closeIdx + 1, endPos) : after.slice(closeIdx + 1);
      const afterLine = bodyAfter.split('\n').map(cleanLine).find((s) => s.length > 2 && !/^\\(?:label|begin|end)\{/.test(s));
      if (afterLine) return clampSnippet(afterLine);
    }
    const openEnd = before.indexOf('}', activeEnvIdx);
    if (openEnd >= 0) {
      const bodyBefore = before.slice(openEnd + 1);
      const beforeLine = bodyBefore.split('\n').map(cleanLine).find((s) => s.length > 2 && !/^\\(?:label|begin|end)\{/.test(s));
      if (beforeLine) return clampSnippet(beforeLine);
    }
  }

  // 3. Theorems & lemmas: prefer optional [Title] of the active theorem environment
  if (isTheoremEnv && activeEnvOpt) {
    return clampSnippet(activeEnvOpt);
  }

  // 4. Headings: only when \label directly follows a sectioning command (no intervening \begin{...})
  const headSearch = activeEnvIdx >= 0 ? before.slice(activeEnvIdx) : before;
  const headM = /\\(?:part|chapter|section|subsection|subsubsection)\*?(?:\[[^\]]*\])?\{([^}]{1,90})\}(?![\s\S]*\\(?:section|subsection|chapter|begin\{))/.exec(headSearch);
  if (headM) return clampSnippet(headM[1]);

  // 5. Fallback: caption nearby or next clean non-empty source line after \label{...}
  const capM = /\\caption(?:\[[^\]]*\])?\{([^}]{1,90})\}(?![\s\S]*\\caption)/.exec(before);
  if (capM) return clampSnippet(capM[1]);
  const closeIdx = after.indexOf('}');
  if (closeIdx >= 0) {
    const tail = after.slice(closeIdx + 1).split('\n')
      .map(cleanLine)
      .find((s) => s.length > 2 && !/^\\(?:end|begin)\{/.test(s));
    if (tail) return clampSnippet(tail);
  }
  return '';
}

function extractBibField(block: string, fieldName: string): string {
  const re = new RegExp(`\\b${fieldName}\\s*=\\s*(?:\\{((?:[^{}]|\\{[^{}]*\\})*)\\}|"([^"]*)"|(\\d{4}))`, 'i');
  const m = re.exec(block);
  if (!m) return '';
  return (m[1] || m[2] || m[3] || '').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

const BIB_SKIP_TYPES = new Set(['comment', 'preamble', 'string']);

/**
 * Bounded, brace/paren-aware BibTeX scanner that supports indented entries,
 * parenthesized `@article(...)` syntax, malformed-entry recovery, and skips
 * `@comment` / `@preamble` / `@string` non-citation constructs.
 */
export function scanBibEntriesForCompletion(bibText: string, seen: Set<string>, out: CiteCompletionEntry[]): void {
  const n = bibText.length;
  let i = 0;
  while (i < n) {
    const at = bibText.indexOf('@', i);
    if (at < 0) break;
    // Ignore `@` inside words/emails unless preceded by start-of-file or whitespace/closing delimiter
    if (at > 0) {
      const prev = bibText.charCodeAt(at - 1);
      const isBoundary = prev === 10 || prev === 13 || prev === 32 || prev === 9 || prev === 125 || prev === 41 || prev === 37;
      if (!isBoundary) { i = at + 1; continue; }
    }
    let p = at + 1;
    while (p < n && /[A-Za-z]/.test(bibText[p])) p++;
    const typeName = bibText.slice(at + 1, p).toLowerCase();
    if (!typeName) { i = at + 1; continue; }
    while (p < n && (bibText[p] === ' ' || bibText[p] === '\t' || bibText[p] === '\r' || bibText[p] === '\n')) p++;
    const openCh = bibText[p];
    if (openCh !== '{' && openCh !== '(') { i = p; continue; }
    const closeCh = openCh === '{' ? '}' : ')';
    p++;

    if (BIB_SKIP_TYPES.has(typeName)) {
      let depth = 1;
      const limit = Math.min(n, p + 16384);
      while (p < limit && depth > 0) {
        const c = bibText[p];
        if (c === '\\') { p += 2; continue; }
        if (c === openCh) depth++;
        else if (c === closeCh) depth--;
        p++;
      }
      i = p;
      continue;
    }

    // Read citation key up to comma
    while (p < n && (bibText[p] === ' ' || bibText[p] === '\t' || bibText[p] === '\r' || bibText[p] === '\n')) p++;
    const keyStart = p;
    while (p < n && bibText[p] !== ',' && bibText[p] !== closeCh && bibText[p] !== '\n' && bibText[p] !== '\r' && !/\s/.test(bibText[p]) && bibText[p] !== '{' && bibText[p] !== '}') {
      p++;
    }
    const key = bibText.slice(keyStart, p).trim();
    while (p < n && (bibText[p] === ' ' || bibText[p] === '\t')) p++;
    if (!key || bibText[p] !== ',') {
      // Malformed entry header: recover at next `@`
      i = Math.max(at + 1, p);
      continue;
    }
    p++; // skip ','

    const bodyStart = p;
    let depth = 1;
    let inQuote = false;
    const limit = Math.min(n, bodyStart + 16384);
    let recoveredAt = -1;
    while (p < limit && depth > 0) {
      const c = bibText[p];
      if (c === '\\') { p += 2; continue; }
      if (inQuote) {
        if (c === '"') inQuote = false;
        p++;
        continue;
      }
      if (c === '"') { inQuote = true; p++; continue; }
      if (c === openCh) depth++;
      else if (c === closeCh) depth--;
      else if (c === '@' && (p === bodyStart || bibText[p - 1] === '\n' || bibText[p - 1] === '\r' || bibText[p - 1] === ' ' || bibText[p - 1] === '\t')) {
        // Detect unclosed malformed entry followed by a fresh `@type{` or `@type(` at line start
        let q = p - 1;
        while (q >= bodyStart && (bibText[q] === ' ' || bibText[q] === '\t')) q--;
        if (q < bodyStart || bibText[q] === '\n' || bibText[q] === '\r') {
          if (/^@[A-Za-z]+\s*[\{\(]/.test(bibText.slice(p, Math.min(n, p + 32)))) {
            recoveredAt = p;
            break;
          }
        }
      }
      p++;
    }

    const bodyEnd = recoveredAt >= 0 ? recoveredAt : (depth === 0 ? p - 1 : p);
    const body = bibText.slice(bodyStart, Math.max(bodyStart, bodyEnd));
    if (!seen.has(key)) {
      seen.add(key);
      out.push({
        key,
        title: extractBibField(body, 'title').slice(0, 100),
        author: extractBibField(body, 'author').slice(0, 120),
        year: extractBibField(body, 'year').slice(0, 12),
        venue: (extractBibField(body, 'journal') || extractBibField(body, 'booktitle')).slice(0, 60),
      });
    }
    i = recoveredAt >= 0 ? recoveredAt : p;
  }
}

// Only static samples are passed to KaTeX. Insertion still goes through
// the normal snippet session, with one undo group and real tab stops.
export function mathTemplates(query: string): CompletionItem[] {
  const alternatives = query === '\\mat' || query === '\\matr' || query === '\\matri' || query === '\\matrix'
    ? ['pmatrix', 'bmatrix', 'matrix', 'vmatrix']
    : ['\\cas','\\case','\\cases'].includes(query) ? ['cases']
    : ['\\ali','\\alig','\\align','\\aligne','\\aligned'].includes(query) ? ['aligned'] : [];
  return alternatives.map(env => {
    const rows = env === 'cases' ? ['x','x>0','0','x\\le 0'] : env === 'aligned' ? ['a','=b+c','d','=e'] : ['a','b','c','d'];
    const wrap = (v: string[]) => '\\begin{' + env + '}' + v[0] + ' & ' + v[1] + ' \\\\ ' + v[2] + ' & ' + v[3] + '\\end{' + env + '}';
    return { label: env, kind: 'snippet', isSnippet: true, detail: 'amsmath', sortKey: -1, sample: wrap(rows),
      insertText: wrap(rows.map((v,i) => '$' + '{' + (i+1) + ':' + v + '}')) + '$0' };
  });
}

export class CompletionController {
  private mode: CompletionMode = 'off';
  private popupEl: HTMLDivElement | null = null;
  private snippetsLoaded = false;
  private items: CompletionItem[] = [];
  private selectedIdx = 0;
  private replaceFrom = 0;
  private replaceTo = 0;
  private presentedDoc: Text | null = null;
  private visible = false;
  private autoTimer: number | null = null;
  private userSnippets: UserSnippet[] = [];
  private packSnippets: UserSnippet[] = [];
  private usageCounts = new Map<string, number>();
  private recentUsed = new Map<string, number>();
  private recentSeq = 0;
  private projectMacros: ExtractedMacroSignature[] = [];
  private projectEnvs: string[] = [...BUILTIN_ENVS];
  private projectLabels: LabelCompletionMeta[] = [];
  private labelKeys = new Set<string>();
  private mergedLabels?: { aux: ReadonlyMap<string, NormalizedGhostLabel>; rows: LabelCompletionMeta[] };
  private projectCites: CiteCompletionEntry[] = [];
  private bibCache?: { texts: string[]; entries: CiteCompletionEntry[]; keys: Set<string> };
  private projectFiles: string[] = [];
  private auxLabelsOverride: ReadonlyMap<string, NormalizedGhostLabel> | null = null;
  private sessions: ActiveSnippetSession[] = [];
  private externalProvider: ExtProvider | null = null;
  private externalReqSeq = 0;
  private switchGen = 0;

  constructor(private view: EditorView) {}

  private ensurePopup(): HTMLDivElement {
    if (!this.popupEl) {
      this.popupEl = document.createElement('div');
      this.popupEl.className = 'completion-popup';
      document.body.appendChild(this.popupEl);
    }
    return this.popupEl;
  }

  public setExternalProvider(fn: ExtProvider | null): void { this.externalProvider = fn; }
  public setProjectFiles(relPaths: readonly string[]): void { this.projectFiles = relPaths.slice(0, 2000); }
  public setAuxLabels(map: ReadonlyMap<string, NormalizedGhostLabel> | null): void { this.auxLabelsOverride = map; }

  private snippetsLoadPromise: Promise<{ ok: boolean; snippets: UserSnippet[] }> | null = null;
  async ensureSnippetsLoaded(): Promise<{ ok: boolean; snippets: UserSnippet[] }> {
    if (this.snippetsLoaded) return { ok: true, snippets: [...this.userSnippets] };
    if (this.snippetsLoadPromise) return this.snippetsLoadPromise;
    this.snippetsLoadPromise = (async () => {
      if (!bridge.isNative) { this.snippetsLoaded = true; return { ok: true, snippets: [...this.userSnippets] }; }
      try {
        const res = await bridge.invoke<{ exists: boolean; status?: string; data: UserSnippet[] }>('store.readJson', { relPath: 'snippets.json' });
        if (res?.status === 'io_error' || res?.status === 'parse_error') return { ok: false, snippets: [...this.userSnippets] };
        if (res?.exists && Array.isArray(res.data)) this.userSnippets = res.data;
        this.snippetsLoaded = true;
        return { ok: true, snippets: [...this.userSnippets] };
      } catch {
        return { ok: false, snippets: [...this.userSnippets] };
      }
    })();
    try { return await this.snippetsLoadPromise; } finally { this.snippetsLoadPromise = null; }
  }
  async loadSnippets(): Promise<UserSnippet[]> {
    const res = await this.ensureSnippetsLoaded();
    return res.snippets;
  }
  async saveSnippets(list: UserSnippet[]): Promise<void> {
    this.snippetsLoaded = true;
    this.userSnippets = list.slice(0, 128);
    if (bridge.isNative) await bridge.invoke('store.writeJson', { relPath: 'snippets.json', data: this.userSnippets });
  }
  public setPackSnippets(list: UserSnippet[]): void {
    this.packSnippets = list.slice(0, 1024);
    if (this.visible) this.closePopup();
  }
  private getEffectiveSnippets(): UserSnippet[] {
    if (!this.packSnippets.length) return this.userSnippets;
    const seen = new Set(this.userSnippets.map((s) => s.prefix));
    const merged = [...this.userSnippets];
    for (const s of this.packSnippets) {
      if (!seen.has(s.prefix)) { seen.add(s.prefix); merged.push(s); }
    }
    return merged;
  }
  getSnippets(): UserSnippet[] { return [...this.userSnippets]; }
  getMode(): CompletionMode { return this.mode; }
  isPopupVisible(): boolean { return this.visible; }
  hasActiveSnippet(): boolean { return this.sessions.length > 0; }
  closePopup(): void {
    this.externalReqSeq++;
    if (this.autoTimer !== null) { window.clearTimeout(this.autoTimer); this.autoTimer = null; }
    this.presentedDoc = null;
    this.items = [];
    if (!this.visible) return;
    this.visible = false;
    const popup = this.popupEl;
    if (!popup) return;
    popup.classList.remove('visible');
    // Release KaTeX trees after the native transition unless the popup reopened.
    afterSurfaceExit(popup, () => {
      popup.remove();
      if (this.popupEl === popup) this.popupEl = null;
    });
  }
  destroy(): void {
    this.resetForDocumentSwitch(true);
    this.popupEl?.remove();
    this.popupEl = null;
  }

  setMode(mode: CompletionMode): void {
    this.mode = mode;
    if (mode === 'off') { this.closePopup(); this.clearAllSessions(); }
    else if (!this.snippetsLoaded) { this.loadSnippets().catch(() => {}); }
  }

  recordRecentUsage(kind: CompletionItem['kind'], key: string): void {
    const cleanKey = key.trim();
    if (!cleanKey) return;
    const scoped = `${kind}:${cleanKey}`;
    const nextCount = (this.usageCounts.get(scoped) || 0) + 1;
    if (this.usageCounts.has(scoped)) this.usageCounts.delete(scoped);
    this.usageCounts.set(scoped, nextCount);
    while (this.usageCounts.size > MAX_USAGE_ENTRIES) {
      const oldest = this.usageCounts.keys().next().value;
      if (oldest === undefined) break;
      this.usageCounts.delete(oldest);
    }
    if (this.recentUsed.has(scoped)) this.recentUsed.delete(scoped);
    this.recentUsed.set(scoped, ++this.recentSeq);
    while (this.recentUsed.size > MAX_RECENT_ENTRIES) {
      const oldest = this.recentUsed.keys().next().value;
      if (oldest === undefined) break;
      this.recentUsed.delete(oldest);
    }
  }

  private getUsageTracker(): CompletionUsageTracker {
    return { counts: this.usageCounts, recent: this.recentUsed, seq: this.recentSeq };
  }

  private getLiveAuxLabels(): ReadonlyMap<string, NormalizedGhostLabel> | undefined {
    return this.auxLabelsOverride ?? this.view.state.field(ghostLabelStateField, false)?.labels;
  }

  scanDocumentSymbols(docText: string, bibTexts: string[] = []): void {
    this.projectMacros = extractMacroSignatures(docText);
    const envSet = new Set<string>(BUILTIN_ENVS);
    if (docText.includes('\\newenvironment') || docText.includes('\\newtheorem')) {
      for (const m of docText.matchAll(/\\(?:newenvironment|newtheorem)\*?\{([a-zA-Z0-9_*]+)\}/g)) envSet.add(m[1]);
    }
    this.projectEnvs = Array.from(envSet);

    const labelSeen = new Set<string>();
    const labelMetas: LabelCompletionMeta[] = [];
    const hasListings = docText.includes('\\begin{lstlisting') || docText.includes('\\lstinputlisting');
    if (hasListings || docText.includes('\\label{')) {
      // listings uses a key/value option, so a project can define labels before
      // it has an .aux file without ever using the literal \label command.
      const labelRe = hasListings
        ? /\\label\{([^}]+)\}|\\(?:begin\{(lstlisting\*?)\}|lstinputlisting\b)\s*/g
        : /\\label\{([^}]+)\}/g;
      let lm: RegExpExecArray | null;
      while ((lm = labelRe.exec(docText)) !== null) {
        const lineStart = docText.lastIndexOf('\n', lm.index - 1) + 1;
        let escapes = 0;
        for (let j = lm.index - 1; j >= lineStart && docText.charCodeAt(j) === 92; j--) escapes++;
        if ((escapes & 1) || (!lm[1] && !stripLatexCommentsAndVerb(docText.slice(lineStart, lm.index + 1)).endsWith('\\'))) continue;
        let commented = false;
        for (let i = lineStart; i < lm.index; i++) {
          if (docText.charCodeAt(i) === 37 /* % */) {
            let bs = 0; for (let j = i - 1; j >= lineStart && docText.charCodeAt(j) === 92; j--) bs++;
            if ((bs & 1) === 0) { commented = true; break; }
          }
        }
        if (!commented) {
          const listing = lm[1] ? undefined : listingLabel(docText, labelRe.lastIndex);
          if (lm[2]) {
            const close = `\\end{${lm[2]}}`;
            const end = docText.indexOf(close, labelRe.lastIndex);
            labelRe.lastIndex = end < 0 ? docText.length : end + close.length;
          }
          const key = lm[1]?.trim() || listing?.key;
          if (key && !labelSeen.has(key)) {
            labelSeen.add(key);
            const context = listing?.context || extractLabelContextSnippet(docText, lm.index);
            labelMetas.push({ key, context });
          }
        }
      }
    }
    this.projectLabels = labelMetas;
    this.labelKeys = labelSeen;
    this.mergedLabels = undefined;

    let cached = this.bibCache;
    if (!cached || cached.texts.length !== bibTexts.length || !bibTexts.every((text, i) => text === cached!.texts[i])) {
      const entries: CiteCompletionEntry[] = [], keys = new Set<string>();
      for (const bt of bibTexts) scanBibEntriesForCompletion(bt, keys, entries);
      this.bibCache = cached = { texts: bibTexts.slice(), entries, keys };
    }
    if (!docText.includes('\\bibitem')) { this.projectCites = cached.entries; return; }
    const cites = cached.entries.slice(), seen = new Set(cached.keys);
    for (const m of docText.matchAll(/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}/g)) {
      if (!seen.has(m[1])) { seen.add(m[1]); cites.push({ key: m[1], title: 'bibitem' }); }
    }
    this.projectCites = cites;
  }

  handleDocUpdate(tr: Transaction): void {
    if (this.sessions.length && tr.docChanged) {
      const top = this.sessions[this.sessions.length - 1];
      if (!top.suppressMirror) this.mapAndMirrorSession(top, tr);
    }
    if (this.mode === 'off') return;
    if (this.autoTimer) { window.clearTimeout(this.autoTimer); this.autoTimer = null; }
    if (tr.docChanged) {
      this.externalReqSeq++;
      if (this.view.composing) {
        this.closePopup();
        return;
      }
      if (this.visible) {
        // Keep replacement range and candidates strictly synchronized with the live document.
        this.trigger(false);
        return;
      }
      if (this.mode === 'auto') {
        this.autoTimer = window.setTimeout(() => { this.autoTimer = null; this.trigger(false); }, 300);
      }
      return;
    }
    if (this.visible && tr.selection) this.trigger(false);
  }

  handleKeyDown(ev: KeyboardEvent): boolean {
    if (this.mode === 'off' || ev.isComposing || this.view.composing) return false;
    if (ev.altKey && !ev.ctrlKey && !ev.metaKey && (ev.key === '/' || ev.code === 'Slash')) { ev.preventDefault(); this.trigger(true); return true; }
    if (this.visible) {
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        this.selectedIdx = (this.selectedIdx + (ev.key === 'ArrowDown' ? 1 : -1) + this.items.length) % this.items.length;
        const pop = this.ensurePopup();
        pop.querySelector('.selected')?.classList.remove('selected');
        const current = pop.children[this.selectedIdx] as HTMLElement;
        current.classList.add('selected');
        if (current.offsetTop < pop.scrollTop) pop.scrollTop = current.offsetTop;
        else if (current.offsetTop + current.offsetHeight > pop.scrollTop + pop.clientHeight)
          pop.scrollTop = current.offsetTop + current.offsetHeight - pop.clientHeight;
        return true;
      }
      if ((ev.key === 'Tab' && !ev.shiftKey && !ev.ctrlKey && !ev.altKey) || (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey))) {
        ev.preventDefault(); this.acceptSelected(); return true;
      }
      if (ev.key === 'Enter' && !ev.ctrlKey && !ev.metaKey) { this.closePopup(); return false; }
      if (ev.key === 'Tab' && ev.shiftKey) { ev.preventDefault(); this.closePopup(); if (this.sessions.length) this.stepSnippet(-1); return true; }
      if (ev.key === 'Escape') { ev.preventDefault(); this.closePopup(); this.clearAllSessions(); return true; }
    }
    if (this.sessions.length) {
      const sel = this.view.state.selection.main;
      const multi = !sel.empty && this.view.state.doc.lineAt(sel.from).number !== this.view.state.doc.lineAt(sel.to).number;
      if (ev.key === 'Escape') { ev.preventDefault(); this.clearAllSessions(); return true; }
      if (!multi && ev.key === 'Tab' && !ev.ctrlKey && !ev.altKey) { ev.preventDefault(); this.stepSnippet(ev.shiftKey ? -1 : 1); return true; }
      if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); this.stepSnippet(1); return true; }
    }
    return false;
  }

  public trigger(manual: boolean): void {
    if (this.autoTimer !== null) { window.clearTimeout(this.autoTimer); this.autoTimer = null; }
    if (this.mode === 'off' || this.view.composing) { this.closePopup(); return; }
    const { state } = this.view, sel = state.selection.main;
    if (!sel.empty) {
      if (!manual) { this.closePopup(); return; }
      const snips = this.getEffectiveSnippets().filter((s) => s.body.includes('TM_SELECTED_TEXT')).map((s): CompletionItem =>
        ({ label: s.prefix, detail: s.description || t('comp.selectionSnippet'), insertText: s.body, isSnippet: true, kind: 'snippet', usesSelection: true, sortKey: 0 }));
      this.presentCandidates(sel.from, sel.to, snips); return;
    }
    const pos = sel.head, line = state.doc.lineAt(pos), before = line.text.slice(0, pos - line.from);

    const labelM = /\\label\{([^{}\s]*)$/.exec(before);
    if (labelM) {
      const ranked = suggestLabelPrefixesForContext(state.doc, pos, labelM[1], this.labelKeys);
      this.presentCandidates(pos - labelM[1].length, pos, ranked);
      return;
    }
    const refM = /\\((?:eq|page|auto|name|[cC])?ref)\*?\{(?:[^}]*,)?\s*([^,{}\s]*)$/.exec(before);
    if (refM) {
      const auxMap = this.getLiveAuxLabels();
      // Both inputs are replaced atomically on analysis or .aux refresh.
      let allLabels = this.projectLabels;
      if (auxMap?.size) {
        if (this.mergedLabels?.aux !== auxMap) {
          const rows = this.projectLabels.slice();
          for (const [key, entry] of auxMap) {
            if (!this.labelKeys.has(key)) rows.push({ key, auxNum: entry.num, auxKind: entry.kind });
          }
          this.mergedLabels = { aux: auxMap, rows };
        }
        allLabels = this.mergedLabels.rows;
      }
      const ranked = rankLabelCandidates(allLabels, refM[2], refM[1], this.getUsageTracker(), 24, auxMap);
      this.presentCandidates(pos - refM[2].length, pos, ranked);
      return;
    }
    const citeM = /\\(?:auto|paren|text|foot|full|footfull|super|no)?cite[a-z]*\*?(?:\[[^\]]*\])*\{(?:[^}]*,)?\s*([^,{}\s]*)$/i.exec(before);
    if (citeM) {
      const ranked = rankCiteCandidates(this.projectCites, citeM[1], this.getUsageTracker(), 24);
      this.presentCandidates(pos - citeM[1].length, pos, ranked);
      return;
    }
    const pathM = /\\(includegraphics|input|include|subfile|bibliography|addbibresource)\*?(?:\[[^\]]*\])*\{([^}]*)$/.exec(before);
    if (pathM && this.projectFiles.length) {
      const cmdName = pathM[1].toLowerCase();
      const fKind: FileCompletionKind = cmdName === 'includegraphics'
        ? 'image'
        : (cmdName === 'bibliography' || cmdName === 'addbibresource') ? 'bib' : 'tex';
      const keepExt = cmdName === 'addbibresource';
      const ranked = rankFileCandidates(this.projectFiles, pathM[2], fKind, this.getUsageTracker(), 24, keepExt);
      this.presentCandidates(pos - pathM[2].length, pos, ranked);
      return;
    }
    const envM = /\\(?:begin|end)\{([a-zA-Z0-9_*]*)$/.exec(before);
    if (envM) {
      const q = envM[1], isBegin = before.slice(0, before.length - envM[1].length).endsWith('\\begin{');
      const closeBrace = state.doc.sliceString(pos, pos + 1) === '}';
      const zone = isBegin ? detectCompletionZone(state.doc, pos) : 'body';
      const closing = isBegin ? undefined : localOpenEnvironments(state.doc, pos, line.number).at(-1);
      const preferred = zone === 'math' ? MATH_ENVS : zone === 'preamble' ? ['document'] : BODY_ENVS;
      const tracker = this.getUsageTracker();
      const matches: SymbolMatch[] = [];
      const environments = closing && !this.projectEnvs.includes(closing) ? [closing, ...this.projectEnvs] : this.projectEnvs;
      for (let i = 0; i < environments.length; i++) {
        const e = environments[i];
        const ms = fuzzySubsequenceScore(q, e);
        if (ms === null) continue;
        const priority = preferred.indexOf(e);
        const bias = closing === e ? -55 : priority >= 0 ? priority - 12 : 0;
        retainMatch(matches, 20, i, e, ms - computeUsageBonus(tracker, 'env', e) + bias);
      }
      this.presentCandidates(pos - envM[1].length, closeBrace ? pos + 1 : pos, matches.map(({ label, sortKey }) => ({
        label, sortKey, detail: environmentDetail(label),
        insertText: isBegin ? environmentSnippet(label) : `${label}}$0`,
        isSnippet: true, kind: 'env',
      })));
      return;
    }
    const cmdM = /(\\[a-zA-Z@*]*)$/.exec(before);
    if (cmdM && (manual || cmdM[1].length >= 2)) {
      const q = cmdM[1], qLow = q.toLowerCase();
      const zone = detectCompletionZone(state.doc, pos);
      const cands = rankCommandCandidates(q, this.projectMacros, this.getEffectiveSnippets(), this.getUsageTracker(), 18, zone);
      if (zone === 'math') {
        const templates = mathTemplates(q);
        const exact = cands.findIndex(it => it.label === q && (it.kind === 'macro' || it.kind === 'snippet'));
        cands.splice(exact < 0 ? 0 : exact + 1, 0, ...templates);
        for (const it of cands.slice(0, 5)) if (/^\\[dt]?frac$/.test(it.label)) it.sample = it.label + '{a}{b}';
      }
      this.presentCandidates(pos - q.length, pos, cands);
      this.mergeExternalCandidates(pos - q.length, pos, qLow, line.number - 1, pos - line.from);
      return;
    }
    const wordM = /([a-zA-Z0-9_]{1,24})$/.exec(before);
    if (wordM) {
      const q = wordM[1];
      const matched = this.getEffectiveSnippets().filter((s) => !s.prefix.startsWith('\\') && !s.body.includes('TM_SELECTED_TEXT') && (manual ? s.prefix.startsWith(q) : s.prefix === q))
        .map((s): CompletionItem => ({ label: s.prefix, detail: s.description || t('comp.snippet'), insertText: s.body, isSnippet: true, kind: 'snippet', sortKey: s.prefix === q ? 0 : 1 }));
      if (matched.length) { this.presentCandidates(pos - q.length, pos, matched); return; }
    }
    this.closePopup();
  }

  private mergeExternalCandidates(from: number, to: number, prefixLow: string, line0: number, char0: number): void {
    if (!this.externalProvider || this.mode === 'off') return;
    const seq = ++this.externalReqSeq, snapHead = this.view.state.selection.main.head;
    void this.externalProvider(line0, char0).then((extra) => {
      if (seq !== this.externalReqSeq || !extra?.length || this.mode === 'off' || this.view.state.selection.main.head !== snapHead) return;
      const base = this.visible && this.replaceFrom === from ? [...this.items] : [];
      const existing = new Set(base.map((it) => it.insertText.toLowerCase())); let added = 0;
      for (const ex of extra) {
        const ins = ex.insertText.startsWith('\\') || !prefixLow.startsWith('\\') ? ex.insertText : `\\${ex.insertText}`;
        const lbl = ex.label.startsWith('\\') || !prefixLow.startsWith('\\') ? ex.label : `\\${ex.label}`;
        if (!lbl.toLowerCase().startsWith(prefixLow) || existing.has(ins.toLowerCase())) continue;
        existing.add(ins.toLowerCase());
        base.push({ label: lbl, detail: ex.detail || 'texlab', insertText: ins, isSnippet: false, kind: ex.kind, sortKey: 25 + added++ });
        if (base.length >= 22) break;
      }
      if (added > 0) this.presentCandidates(from, to, base);
    }).catch(() => {});
  }

  private presentCandidates(from: number, to: number, items: CompletionItem[]): void {
    if (!items.length) { this.closePopup(); return; }
    this.replaceFrom = from; this.replaceTo = to; this.presentedDoc = this.view.state.doc; this.items = items; this.selectedIdx = 0;
    const coords = this.view.coordsAtPos(from) || this.view.coordsAtPos(this.view.state.selection.main.head);
    if (!coords) { this.closePopup(); return; }
    const pop = this.ensurePopup();
    this.visible = true; this.renderPopup(); pop.classList.add('visible');
    const pw = pop.offsetWidth || 260, ph = pop.offsetHeight || 190;
    pop.style.left = `${Math.max(8, Math.min(coords.left, window.innerWidth - pw - 12))}px`;
    pop.style.top = `${coords.bottom + ph + 16 < window.innerHeight ? coords.bottom + 4 : Math.max(44, coords.top - ph - 4)}px`;
  }

  private renderPopup(): void {
    const pop = this.ensurePopup();
    pop.textContent = '';
    pop.scrollTop = 0;
    this.items.forEach((it, idx) => {
      const btn = document.createElement('button');
      btn.className = `completion-row${idx === this.selectedIdx ? ' selected' : ''}`;
      const lbl = document.createElement('span');
      lbl.className = 'completion-label';
      lbl.textContent = it.label;
      const det = document.createElement('span');
      det.className = 'completion-detail';
      det.textContent = it.detail;
      if (it.kind === 'label' || it.kind === 'cite') {
        btn.classList.add('completion-reference');
        btn.title = it.detail;
      }
      if (it.sample && idx < 5) {
        const sample = it.sample;
        det.classList.add('completion-typeset');
        void import('../../editor/mathPreview').then(m => m.loadKatex()).then(katex => {
          if (!det.isConnected || !this.visible) return;
          katex.render(sample, det, { output: 'html', throwOnError: true, trust: false, strict: 'ignore' });
        }).catch(() => { det.textContent = it.detail; });
      }
      btn.append(lbl, det);
      btn.addEventListener('mousedown', (ev) => { ev.preventDefault(); this.selectedIdx = idx; this.acceptSelected(); });
      pop.appendChild(btn);
    });
  }

  public acceptSelected(): void {
    if (this.presentedDoc && this.presentedDoc !== this.view.state.doc) {
      this.trigger(false);
      if (!this.visible || this.presentedDoc !== this.view.state.doc) {
        this.closePopup();
        return;
      }
    }
    const item = this.items[this.selectedIdx];
    const from = this.replaceFrom, to = this.replaceTo;
    const docLen = this.view.state.doc.length;
    this.closePopup();
    if (!item || from < 0 || to < from || to > docLen) return;
    const baseKey = item.kind === 'macro' || item.kind === 'command'
      ? (item.label.match(/^\\[a-zA-Z@*]+/)?.[0] || item.label.replace(/…$/, ''))
      : item.label;
    this.recordRecentUsage(item.kind, baseKey);
    const selText = item.usesSelection ? this.view.state.sliceDoc(from, to) : '';
    if (!item.isSnippet) {
      this.view.dispatch({ changes: { from, to, insert: item.insertText }, selection: EditorSelection.cursor(from + item.insertText.length), annotations: [Transaction.userEvent.of('input.complete'), isolateHistory.of('full')] });
      this.view.focus(); return;
    }
    this.insertSnippetAt(from, to, item.insertText, selText);
    if (item.kind === 'command' && item.insertText === '\\begin{$0}') this.trigger(true);
  }

  /** Menu insertions work even with automatic completion disabled, in one undo step. */
  public insertResearchObject(kind: 'footnote' | 'quote'): void {
    const { state } = this.view;
    if (state.readOnly || this.view.composing) return;
    this.closePopup();
    const changes = state.changeByRange(range => {
      const text = state.doc.sliceString(range.from, range.to);
      const prefix = kind === 'footnote' ? '\\footnote{' : '\\begin{quote}\n  ';
      const suffix = kind === 'quote' ? '\n\\end{quote}' : /(?:^|[^\\])(?:\\\\)*%[^\n]*$/.test(text) ? '\n}' : '}';
      const insert = prefix + text + suffix;
      return {
        changes: { from: range.from, to: range.to, insert },
        range: EditorSelection.cursor(range.from + (range.empty ? prefix.length : insert.length)),
      };
    });
    this.view.dispatch({
      ...changes,
      annotations: [Transaction.userEvent.of('input.snippet'), isolateHistory.of('full')],
      scrollIntoView: true,
    });
    this.view.focus();
  }

  public insertSnippetAt(from: number, to: number, body: string, selectedText = ''): void {
    const { text, stops } = parseSnippetBody(body, selectedText);
    const byIndex = new Map<number, { from: number; to: number }[]>();
    for (const s of stops) (byIndex.get(s.index) ?? byIndex.set(s.index, []).get(s.index)!).push({ from: from + s.from, to: from + s.to });
    const groups: ActiveSnippetGroup[] = Array.from(byIndex.keys()).sort((a, b) => a === 0 ? 1 : b === 0 ? -1 : a - b).map((k) => ({ index: k, ranges: byIndex.get(k)! }));
    if (!groups.some((g) => g.index === 0)) groups.push({ index: 0, ranges: [{ from: from + text.length, to: from + text.length }] });
    const first = groups[0], fr = first.ranges[0];
    this.view.dispatch({ changes: { from, to, insert: text }, selection: EditorSelection.range(fr.from, fr.to), effects: snippetHighlightEffect.of(first.index === 0 ? [] : first.ranges), annotations: [Transaction.userEvent.of('input.snippet'), isolateHistory.of('full')] });
    this.view.focus();
    if (groups.length > 1 || first.index !== 0) { if (this.sessions.length >= 4) this.sessions.shift(); this.sessions.push({ groups, currentPos: 0, suppressMirror: false }); }
  }

  private stepSnippet(delta: 1 | -1): void {
    const top = this.sessions[this.sessions.length - 1]; if (!top) return;
    const nextPos = top.currentPos + delta;
    if (nextPos < 0) return;
    if (nextPos >= top.groups.length) { this.sessions.pop(); this.refreshSessionHighlight(); return; }
    top.currentPos = nextPos;
    const grp = top.groups[nextPos], r = grp.ranges[0], len = this.view.state.doc.length;
    const cf = Math.max(0, Math.min(r.from, len)), ct = Math.max(cf, Math.min(r.to, len));
    this.view.dispatch({ selection: EditorSelection.range(cf, ct), effects: snippetHighlightEffect.of(grp.index === 0 ? [] : grp.ranges) });
    if (grp.index === 0) { this.sessions.pop(); this.refreshSessionHighlight(); }
  }

  public resetForDocumentSwitch(clearProjectData = false): void {
    this.switchGen++;
    this.closePopup();
    this.sessions = [];
    if (clearProjectData) {
      this.projectMacros = [];
      this.projectEnvs = [...BUILTIN_ENVS];
      this.projectFiles = [];
      this.projectCites = [];
      this.bibCache = undefined;
      this.projectLabels = [];
      this.labelKeys.clear();
      this.mergedLabels = undefined;
      this.auxLabelsOverride = null;
    }
  }

  private mapAndMirrorSession(sess: ActiveSnippetSession, tr: Transaction): void {
    const active = sess.groups[sess.currentPos]; let editedIdx = -1;
    const maxA = tr.startState.doc.length;
    for (const grp of sess.groups) {
      for (let i = 0; i < grp.ranges.length; i++) {
        const old = grp.ranges[i];
        if (old.from < 0 || old.to < old.from || old.to > maxA) { this.clearAllSessions(); return; }
        const nf = tr.changes.mapPos(old.from, -1), nt = tr.changes.mapPos(old.to, 1);
        if (grp === active) tr.changes.iterChangedRanges((fa, ta) => { if (fa <= old.to && ta >= old.from && editedIdx === -1) editedIdx = i; });
        grp.ranges[i] = { from: nf, to: Math.max(nf, nt) };
      }
    }
    if (!active || active.ranges.length <= 1 || editedIdx === -1) return;
    const src = active.ranges[editedIdx], content = tr.state.sliceDoc(src.from, src.to);
    const sel = tr.state.selection.main, relA = sel.anchor - src.from, relH = sel.head - src.from;
    const changes = active.ranges.flatMap((r, i) => i !== editedIdx && tr.state.sliceDoc(r.from, r.to) !== content ? [{ from: r.from, to: r.to, insert: content }] : []);
    if (!changes.length) return;
    const gen = this.switchGen;
    sess.suppressMirror = true;
    window.queueMicrotask(() => {
      if (gen !== this.switchGen || !this.sessions.includes(sess)) { sess.suppressMirror = false; return; }
      const docLen = this.view.state.doc.length;
      if (changes.some((c) => c.from < 0 || c.to > docLen)) { this.clearAllSessions(); sess.suppressMirror = false; return; }
      const mtr = this.view.state.update({ changes, annotations: Transaction.userEvent.of('input.snippet.mirror') });
      for (const grp of sess.groups) grp.ranges = grp.ranges.map((r) => { const f = mtr.changes.mapPos(r.from, -1); return { from: f, to: Math.max(f, mtr.changes.mapPos(r.to, 1)) }; });
      const u = active.ranges[editedIdx];
      this.view.dispatch({ changes, selection: EditorSelection.range(Math.max(u.from, Math.min(u.to, u.from + relA)), Math.max(u.from, Math.min(u.to, u.from + relH))), effects: snippetHighlightEffect.of(active.ranges) });
      sess.suppressMirror = false;
    });
  }

  private clearAllSessions(): void { this.sessions = []; this.view.dispatch({ effects: snippetHighlightEffect.of([]) }); }
  private refreshSessionHighlight(): void {
    const top = this.sessions[this.sessions.length - 1], grp = top?.groups[top.currentPos];
    this.view.dispatch({ effects: snippetHighlightEffect.of(grp && grp.index !== 0 ? grp.ranges : []) });
  }
}
