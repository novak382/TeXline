import type { LatexAgentContext } from './agentContext';
import type { Lang } from '../../ui/i18n';

export interface VerifiedAgentPatch { from: number; to: number; oldText: string; replacement: string; note?: string; }
export interface AgentPatchParseResult { patches: VerifiedAgentPatch[]; rejectedCount: number; cleanExplanation: string; }

export function buildAgentSystemPrompt(lang: Lang): string {
  return [
    'You are a precise academic LaTeX assistant integrated inside TeXline.',
    `Explain briefly in ${lang === 'en' ? 'English' : 'concise, clear Chinese'}. Never alter mathematical meaning, labels, citations, or custom macros unless asked.`,
    'When proposing edits to the manuscript, include ONE fenced JSON block tagged ```texline-edits with exact verbatim substrings from the provided excerpt:',
    '```texline-edits\n{"edits":[{"old":"exact existing text","replacement":"proposed replacement","note":"brief reason"}]}\n```',
    'Rules: 1. Every "old" string MUST appear verbatim and uniquely inside the provided excerpt. 2. Keep edits minimal. 3. Never claim files were saved; TeXline routes proposals into Track Changes.',
  ].join('\n');
}

export function buildAgentUserPrompt(instruction: string, ctx: LatexAgentContext): string {
  return [
    `Active file: ${ctx.fileName}`,
    ctx.preambleMacros ? `Custom macros in preamble:\n\`\`\`latex\n${ctx.preambleMacros}\n\`\`\`` : '',
    ctx.diagnosticsSummary ? `Active LaTeX compiler diagnostics:\n\`\`\`text\n${ctx.diagnosticsSummary}\n\`\`\`` : '',
    `Active LaTeX excerpt:\n\`\`\`latex\n${ctx.excerpt}\n\`\`\``,
    `User request:\n${instruction}`,
  ].filter(Boolean).join('\n\n');
}

export function extractVerifiedAgentEdits(rawOutput: string, docText: string, scopeFrom: number, scopeTo: number): AgentPatchParseResult {
  const matches = Array.from(rawOutput.matchAll(/```texline-edits\s*([\s\S]*?)```/gi), (m) => m[1].trim());
  const cleanExplanation = rawOutput.replace(/```texline-edits[\s\S]*?```/gi, '').trim();
  if (!matches.length) return { patches: [], rejectedCount: 0, cleanExplanation };
  const cf = Math.max(0, Math.min(scopeFrom, docText.length)), ct = Math.max(cf, Math.min(scopeTo, docText.length)), slice = docText.slice(cf, ct);
  const patches: VerifiedAgentPatch[] = [], used: { from: number; to: number }[] = [];
  let rejectedCount = 0;

  for (const jsonStr of matches) {
    let parsed: any;
    try { parsed = JSON.parse(jsonStr); } catch { rejectedCount++; continue; }
    for (const raw of Array.isArray(parsed?.edits) ? parsed.edits : Array.isArray(parsed) ? parsed : []) {
      if (!raw || typeof raw.old !== 'string' || typeof raw.replacement !== 'string' || !raw.old || raw.old === raw.replacement) { rejectedCount++; continue; }
      const first = slice.indexOf(raw.old);
      if (first < 0 || slice.indexOf(raw.old, first + 1) !== -1) { rejectedCount++; continue; }
      const from = cf + first, to = from + raw.old.length;
      if (used.some((r) => from < r.to && to > r.from)) { rejectedCount++; continue; }
      used.push({ from, to });
      patches.push({ from, to, oldText: raw.old, replacement: raw.replacement, note: typeof raw.note === 'string' ? raw.note.slice(0, 140) : undefined });
    }
  }
  return { patches, rejectedCount, cleanExplanation };
}
