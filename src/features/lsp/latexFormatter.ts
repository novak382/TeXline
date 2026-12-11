import { bridge } from '../../bridge/nativeBridge';

const VERBATIM_ENVS = new Set(['verbatim', 'verbatim*', 'lstlisting', 'minted', 'comment', 'Verbatim', 'alltt']);

export function formatLatexBuiltin(text: string, indentWidth = 2): string {
  const unit = ' '.repeat(Math.max(1, Math.min(8, Math.round(indentWidth))));
  const out: string[] = [];
  let depth = 0;
  let verbatimEnv: string | null = null;

  for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
    if (verbatimEnv) {
      out.push(raw);
      if (raw.includes(`\\end{${verbatimEnv}}`)) verbatimEnv = null;
      continue;
    }
    const trimmed = raw.trim();
    if (!trimmed) { out.push(''); continue; }

    let code = trimmed;
    for (let j = 0; j < trimmed.length; j++) {
      if (trimmed[j] === '%' && (j === 0 || trimmed[j - 1] !== '\\')) { code = trimmed.slice(0, j); break; }
    }
    const begins = Array.from(code.matchAll(/\\begin\{([^}]+)\}/g), (m) => m[1]);
    const ends = Array.from(code.matchAll(/\\end\{([^}]+)\}/g), (m) => m[1]);
    const startEnd = /^\\end\{([^}]+)\}/.exec(code);
    const lineDepth = startEnd && startEnd[1] !== 'document' ? Math.max(0, depth - 1) : depth;
    out.push(unit.repeat(lineDepth) + trimmed);

    for (const env of begins) {
      if (VERBATIM_ENVS.has(env) && !ends.includes(env)) verbatimEnv = env;
      if (env !== 'document' && !VERBATIM_ENVS.has(env)) depth++;
    }
    for (const env of ends) {
      if (env !== 'document' && !VERBATIM_ENVS.has(env)) depth = Math.max(0, depth - 1);
    }
  }
  return out.join('\n');
}

export interface FormatLatexResult { formatted: string; usedExternal: boolean; changed: boolean; }

export async function formatLatexSource(workDir: string, content: string, indentWidth: number, isolateCache = false): Promise<FormatLatexResult> {
  if (bridge.isNative) {
    const r = await bridge.invoke<{ ok: boolean; usedExternal?: boolean; formatted?: string }>('tex.formatLatex', { workDir, content, indentWidth, isolateCache }).catch(() => null);
    if (r?.ok && typeof r.formatted === 'string') return { formatted: r.formatted, usedExternal: Boolean(r.usedExternal), changed: r.formatted !== content };
  }
  const formatted = formatLatexBuiltin(content, indentWidth);
  return { formatted, usedExternal: false, changed: formatted !== content };
}
