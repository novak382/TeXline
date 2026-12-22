export type LocalAgentClientId = 'codex' | 'claudeCode' | 'claudeDesktop' | 'cursor' | 'antigravity';
export type ClientConfigFormat = 'toml' | 'json';
export type ClientLinkState = 'connected' | 'stale' | 'disconnected' | 'invalid';
export type ClientDetectStatus = 'absent' | 'loaded' | 'read_error' | 'invalid_encoding' | 'too_large';

export interface DetectedClientRaw {
  id: LocalAgentClientId;
  format: ClientConfigFormat;
  configPath: string;
  installed: boolean;
  configExists: boolean;
  status?: ClientDetectStatus;
  sha256?: string;
  content: string;
}

export interface ClientInspection {
  id: LocalAgentClientId;
  format: ClientConfigFormat;
  configPath: string;
  installed: boolean;
  configExists: boolean;
  status: ClientDetectStatus;
  sha256: string;
  state: ClientLinkState;
  configuredCommand?: string;
  configuredArgs?: string[];
  error?: string;
}

export interface ConfigMutationResult {
  ok: boolean;
  content: string;
  changed: boolean;
  error?: string;
}

const MCP_SERVER_NAME = 'texline';
const MCP_ARG = '--mcp';

function splitBom(text: string): { bom: string; body: string } {
  return text.startsWith('\uFEFF') ? { bom: '\uFEFF', body: text.slice(1) } : { bom: '', body: text };
}

function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function detectJsonIndentStr(text: string): string {
  const m = text.match(/^[ \t]+(?=")/m);
  if (!m) return '  ';
  if (m[0].startsWith('\t')) return '\t';
  const len = m[0].length;
  return len >= 1 && len <= 8 ? ' '.repeat(len) : '  ';
}

export function normalizeExePathForCompare(p: string): string {
  const trimmed = p.trim().replace(/^["']|["']$/g, '');
  const slashed = trimmed.replace(/\\/g, '/').replace(/\/+$/, '');
  return /^[a-zA-Z]:\//.test(slashed) ? slashed.toLowerCase() : slashed;
}

function escapeTomlBasicString(value: string): string {
  return `"${value
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t')}"`;
}

function unescapeTomlString(raw: string): string | null {
  const s = raw.trim();
  if (s.startsWith("'") && s.endsWith("'") && s.length >= 2) {
    return s.slice(1, -1);
  }
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    let out = '';
    for (let i = 1; i < s.length - 1; i++) {
      const ch = s[i];
      if (ch === '\\' && i + 1 < s.length - 1) {
        const nx = s[++i];
        if (nx === '\\') out += '\\';
        else if (nx === '"') out += '"';
        else if (nx === 'n') out += '\n';
        else if (nx === 'r') out += '\r';
        else if (nx === 't') out += '\t';
        else out += nx;
      } else {
        out += ch;
      }
    }
    return out;
  }
  return null;
}

function stripTomlInlineComment(line: string): string {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '#') return line.slice(0, i);
    }
  }
  return line;
}

function parseTomlStringArray(raw: string): string[] | null {
  const s = raw.trim();
  if (!s.startsWith('[') || !s.endsWith(']')) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const out: string[] = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i++;
    if (i >= inner.length) break;
    const q = inner[i];
    if (q !== '"' && q !== "'") return null;
    const start = i++;
    while (i < inner.length) {
      if (q === '"' && inner[i] === '\\') { i += 2; continue; }
      if (inner[i] === q) { i++; break; }
      i++;
    }
    const val = unescapeTomlString(inner.slice(start, i));
    if (val === null) return null;
    out.push(val);
  }
  return out;
}

function parseTomlHeaderSegments(rawHeader: string): string[] | null {
  const clean = stripTomlInlineComment(rawHeader).trim();
  if (!clean.startsWith('[') || clean.startsWith('[[') || !clean.endsWith(']')) return null;
  const inner = clean.slice(1, -1).trim();
  if (!inner) return null;
  const segs: string[] = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /\s/.test(inner[i])) i++;
    if (i >= inner.length) break;
    if (inner[i] === '"' || inner[i] === "'") {
      const q = inner[i];
      const start = i++;
      while (i < inner.length) {
        if (q === '"' && inner[i] === '\\') { i += 2; continue; }
        if (inner[i] === q) { i++; break; }
        i++;
      }
      const unq = unescapeTomlString(inner.slice(start, i));
      if (unq === null) return null;
      segs.push(unq);
    } else {
      const start = i;
      while (i < inner.length && inner[i] !== '.') i++;
      const bare = inner.slice(start, i).trim();
      if (!bare) return null;
      segs.push(bare);
    }
    while (i < inner.length && /\s/.test(inner[i])) i++;
    if (i < inner.length) {
      if (inner[i] !== '.') return null;
      i++;
    }
  }
  return segs.length ? segs : null;
}

/**
 * Parses a single-key TOML assignment (`key = value`) where `key` may be bare or quoted.
 */
function parseTomlAssignment(cleanLine: string): { key: string; rawKey: string; valueRaw: string } | null {
  const s = cleanLine.trim();
  if (!s) return null;
  let i = 0;
  let key: string | null = null;
  if (s[0] === '"' || s[0] === "'") {
    const q = s[0];
    i = 1;
    while (i < s.length) {
      if (q === '"' && s[i] === '\\') { i += 2; continue; }
      if (s[i] === q) { i++; break; }
      i++;
    }
    key = unescapeTomlString(s.slice(0, i));
    if (key === null) return null;
  } else {
    while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) i++;
    if (i === 0) return null;
    key = s.slice(0, i);
  }
  const rawKey = s.slice(0, i);
  while (i < s.length && /\s/.test(s[i])) i++;
  if (s[i] !== '=') return null;
  return { key, rawKey, valueRaw: s.slice(i + 1).trim() };
}

function countBracketDelta(text: string): { sq: number; br: number; closed: boolean } {
  let sq = 0;
  let br = 0;
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
    } else if (inSingle) {
      if (ch === "'") inSingle = false;
    } else {
      if (ch === '"') inDouble = true;
      else if (ch === "'") inSingle = true;
      else if (ch === '[') sq++;
      else if (ch === ']') sq--;
      else if (ch === '{') br++;
      else if (ch === '}') br--;
    }
  }
  return { sq, br, closed: !inDouble && !inSingle && sq <= 0 && br <= 0 };
}

function collectTomlValueSpan(
  lines: readonly string[],
  startLine: number,
  sectionEnd: number,
  initialValueRaw: string,
): { endLine: number; combinedRaw: string; balanced: boolean } {
  let sq = 0;
  let br = 0;
  const first = countBracketDelta(initialValueRaw);
  sq += first.sq;
  br += first.br;
  if (sq <= 0 && br <= 0) {
    return { endLine: startLine, combinedRaw: initialValueRaw, balanced: sq === 0 && br === 0 };
  }
  const parts = [initialValueRaw];
  let endLine = startLine;
  for (let i = startLine + 1; i < sectionEnd; i++) {
    const clean = stripTomlInlineComment(lines[i]).trim();
    parts.push(clean);
    endLine = i;
    const d = countBracketDelta(clean);
    sq += d.sq;
    br += d.br;
    if (sq <= 0 && br <= 0) {
      return { endLine, combinedRaw: parts.join(' '), balanced: sq === 0 && br === 0 };
    }
  }
  return { endLine, combinedRaw: parts.join(' '), balanced: false };
}

interface TomlSectionRange {
  segments: string[];
  headerLine: number;
  endLine: number; // exclusive
}

function scanTomlSections(lines: string[]): TomlSectionRange[] {
  const sections: TomlSectionRange[] = [];
  let inMultiline: '"""' | "'''" | null = null;
  let openBrackets = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inMultiline) {
      if (line.includes(inMultiline)) inMultiline = null;
      continue;
    }
    const stripped = stripTomlInlineComment(line).trim();
    if (!stripped) continue;

    if (openBrackets > 0) {
      openBrackets = Math.max(0, openBrackets + countBracketDelta(stripped).sq);
      continue;
    }

    if (!stripped.startsWith('[')) {
      const tripleDouble = (stripped.match(/"""/g) || []).length;
      const tripleSingle = (stripped.match(/'''/g) || []).length;
      if (tripleDouble % 2 === 1) inMultiline = '"""';
      else if (tripleSingle % 2 === 1) inMultiline = "'''";
      else {
        const assign = parseTomlAssignment(stripped);
        if (assign && assign.valueRaw.startsWith('[')) {
          const d = countBracketDelta(assign.valueRaw).sq;
          if (d > 0) openBrackets = d;
        }
      }
      continue;
    }

    const segs = parseTomlHeaderSegments(line);
    if (segs) {
      if (sections.length) sections[sections.length - 1].endLine = i;
      sections.push({ segments: segs, headerLine: i, endLine: lines.length });
    } else if (stripped.startsWith('[[')) {
      if (sections.length) sections[sections.length - 1].endLine = i;
      sections.push({ segments: ['__array__'], headerLine: i, endLine: lines.length });
    }
  }
  return sections;
}

function isTexlineMcpSection(segs: string[]): boolean {
  return segs.length === 2 && segs[0] === 'mcp_servers' && segs[1] === MCP_SERVER_NAME;
}

function isTexlineMcpSubSection(segs: string[]): boolean {
  return segs.length >= 2 && segs[0] === 'mcp_servers' && segs[1] === MCP_SERVER_NAME;
}

interface InlineTomlField {
  key: string;
  raw: string;
  valueRaw: string;
}

function splitTopLevelTomlInlineFields(body: string): InlineTomlField[] | null {
  const fields: InlineTomlField[] = [];
  let i = 0;
  const n = body.length;
  while (i < n) {
    while (i < n && /[\s,]/.test(body[i])) i++;
    if (i >= n) break;
    const start = i;
    let sq = 0;
    let br = 0;
    let inDouble = false;
    let inSingle = false;
    while (i < n) {
      const ch = body[i];
      if (inDouble) {
        if (ch === '\\') { i += 2; continue; }
        if (ch === '"') inDouble = false;
      } else if (inSingle) {
        if (ch === "'") inSingle = false;
      } else {
        if (ch === '"') inDouble = true;
        else if (ch === "'") inSingle = true;
        else if (ch === '[') sq++;
        else if (ch === ']') sq--;
        else if (ch === '{') br++;
        else if (ch === '}') br--;
        else if (ch === ',' && sq === 0 && br === 0) break;
      }
      i++;
    }
    if (inDouble || inSingle || sq !== 0 || br !== 0) return null;
    const raw = body.slice(start, i).trim();
    if (!raw) continue;
    const parsed = parseTomlAssignment(raw);
    if (!parsed) return null;
    fields.push({ key: parsed.key, raw, valueRaw: parsed.valueRaw });
  }
  return fields;
}

function parseInlineTexlineEntry(line: string): {
  rawKey: string;
  fields: InlineTomlField[];
  command?: string;
  args?: string[];
  disabled?: boolean;
} | null {
  const clean = stripTomlInlineComment(line).trim();
  const assign = parseTomlAssignment(clean);
  if (!assign || assign.key !== MCP_SERVER_NAME) return null;
  if (!assign.valueRaw.startsWith('{') || !assign.valueRaw.endsWith('}')) return null;
  const inner = assign.valueRaw.slice(1, -1);
  const fields = splitTopLevelTomlInlineFields(inner);
  if (!fields) return null;
  let command: string | undefined;
  let args: string[] | undefined;
  let disabled = false;
  for (const f of fields) {
    if (f.key === 'command') command = unescapeTomlString(f.valueRaw) ?? undefined;
    else if (f.key === 'args') args = parseTomlStringArray(f.valueRaw) ?? undefined;
    else if (f.key === 'enabled' && f.valueRaw.trim().toLowerCase() === 'false') disabled = true;
    else if (f.key === 'disabled' && f.valueRaw.trim().toLowerCase() === 'true') disabled = true;
  }
  return { rawKey: assign.rawKey, fields, command, args, disabled };
}

function inspectToml(content: string): { found: boolean; command?: string; args?: string[]; disabled?: boolean } {
  const { body } = splitBom(content);
  if (!body.trim()) return { found: false };
  const lines = body.split(/\r?\n/);
  const sections = scanTomlSections(lines);

  const exact = sections.find((s) => isTexlineMcpSection(s.segments));
  if (exact) {
    let command: string | undefined;
    let args: string[] | undefined;
    let disabled = false;
    for (let i = exact.headerLine + 1; i < exact.endLine; i++) {
      const clean = stripTomlInlineComment(lines[i]).trim();
      if (!clean) continue;
      const assign = parseTomlAssignment(clean);
      if (!assign) continue;
      const span = collectTomlValueSpan(lines, i, exact.endLine, assign.valueRaw);
      i = span.endLine;
      if (assign.key === 'command') {
        const val = unescapeTomlString(span.combinedRaw);
        if (val !== null) command = val;
      } else if (assign.key === 'args' && span.balanced) {
        const arr = parseTomlStringArray(span.combinedRaw);
        if (arr !== null) args = arr;
      } else if (assign.key === 'enabled') {
        const rawBool = span.combinedRaw.trim().toLowerCase();
        if (rawBool === 'false') disabled = true;
      } else if (assign.key === 'disabled') {
        const rawBool = span.combinedRaw.trim().toLowerCase();
        if (rawBool === 'true') disabled = true;
      }
    }
    return { found: true, command, args, disabled };
  }

  const parent = sections.find((s) => s.segments.length === 1 && s.segments[0] === 'mcp_servers');
  if (parent) {
    for (let i = parent.headerLine + 1; i < parent.endLine; i++) {
      const inline = parseInlineTexlineEntry(lines[i]);
      if (inline) return { found: true, command: inline.command, args: inline.args, disabled: inline.disabled };
    }
  }
  return { found: false };
}

export function mergeTomlConfig(existingContent: string, exePath: string): ConfigMutationResult {
  const { bom, body } = splitBom(existingContent);
  const eol = detectEol(body);
  const cmdLine = `command = ${escapeTomlBasicString(exePath)}`;
  const argsLine = `args = [${escapeTomlBasicString(MCP_ARG)}]`;

  if (!body.trim()) {
    const fresh = `${bom}[mcp_servers.${MCP_SERVER_NAME}]${eol}${cmdLine}${eol}${argsLine}${eol}`;
    return { ok: true, content: fresh, changed: fresh !== existingContent };
  }

  const hadTrailingNewline = /\r?\n$/.test(body);
  const lines = body.replace(/\r?\n$/, '').split(/\r?\n/);
  const sections = scanTomlSections(lines);

  const verifyMerged = (candidate: string): ConfigMutationResult => {
    const check = inspectToml(candidate);
    if (
      !check.found ||
      check.disabled === true ||
      !check.command ||
      normalizeExePathForCompare(check.command) !== normalizeExePathForCompare(exePath) ||
      !Array.isArray(check.args) ||
      check.args.length !== 1 ||
      check.args[0] !== MCP_ARG
    ) {
      return { ok: false, content: existingContent, changed: false, error: 'TOML verification failed after merge' };
    }
    return { ok: true, content: candidate, changed: candidate !== existingContent };
  };

  const exact = sections.find((s) => isTexlineMcpSection(s.segments));
  if (exact) {
    let cmdSpan: { start: number; end: number; rawKey: string } | null = null;
    let argsSpan: { start: number; end: number; rawKey: string } | null = null;
    let enabledSpan: { start: number; end: number; rawKey: string } | null = null;
    let disabledSpan: { start: number; end: number; rawKey: string } | null = null;
    let lastContentIdx = exact.headerLine;

    for (let i = exact.headerLine + 1; i < exact.endLine; i++) {
      const clean = stripTomlInlineComment(lines[i]).trim();
      if (!clean) continue;
      const assign = parseTomlAssignment(clean);
      if (!assign) {
        lastContentIdx = i;
        continue;
      }
      const span = collectTomlValueSpan(lines, i, exact.endLine, assign.valueRaw);
      if (!span.balanced && (assign.key === 'command' || assign.key === 'args')) {
        return { ok: false, content: existingContent, changed: false, error: `Unterminated TOML value for ${assign.key}` };
      }
      lastContentIdx = span.endLine;
      if (assign.key === 'command') cmdSpan = { start: i, end: span.endLine, rawKey: assign.rawKey };
      else if (assign.key === 'args') argsSpan = { start: i, end: span.endLine, rawKey: assign.rawKey };
      else if (assign.key === 'enabled' && span.combinedRaw.trim().toLowerCase() === 'false') {
        enabledSpan = { start: i, end: span.endLine, rawKey: assign.rawKey };
      } else if (assign.key === 'disabled' && span.combinedRaw.trim().toLowerCase() === 'true') {
        disabledSpan = { start: i, end: span.endLine, rawKey: assign.rawKey };
      }
      i = span.endLine;
    }

    // Apply span replacements from bottom to top so line indices never drift.
    const nextLines = [...lines];
    const replacements: Array<{ start: number; end: number; line: string }> = [];
    if (cmdSpan) {
      const comment = lines[cmdSpan.end].slice(stripTomlInlineComment(lines[cmdSpan.end]).length);
      replacements.push({ start: cmdSpan.start, end: cmdSpan.end, line: `${cmdSpan.rawKey} = ${escapeTomlBasicString(exePath)}${comment}` });
    }
    if (argsSpan) {
      const comment = lines[argsSpan.end].slice(stripTomlInlineComment(lines[argsSpan.end]).length);
      replacements.push({ start: argsSpan.start, end: argsSpan.end, line: `${argsSpan.rawKey} = [${escapeTomlBasicString(MCP_ARG)}]${comment}` });
    }
    if (enabledSpan) {
      const comment = lines[enabledSpan.end].slice(stripTomlInlineComment(lines[enabledSpan.end]).length);
      replacements.push({ start: enabledSpan.start, end: enabledSpan.end, line: `${enabledSpan.rawKey} = true${comment}` });
    }
    if (disabledSpan) {
      const comment = lines[disabledSpan.end].slice(stripTomlInlineComment(lines[disabledSpan.end]).length);
      replacements.push({ start: disabledSpan.start, end: disabledSpan.end, line: `${disabledSpan.rawKey} = false${comment}` });
    }
    replacements.sort((a, b) => b.start - a.start);
    let shift = 0;
    for (const r of replacements) {
      const count = r.end - r.start + 1;
      nextLines.splice(r.start, count, r.line);
      if (r.start <= lastContentIdx) shift += 1 - count;
    }
    lastContentIdx += shift;

    if (!cmdSpan) {
      nextLines.splice(lastContentIdx + 1, 0, cmdLine);
      lastContentIdx++;
    }
    if (!argsSpan) {
      nextLines.splice(lastContentIdx + 1, 0, argsLine);
    }

    const out = bom + nextLines.join(eol) + (hadTrailingNewline ? eol : eol);
    return verifyMerged(out);
  }

  // Update inline `texline = { ... }` under `[mcp_servers]` while preserving all extra inline fields (env, enabled, etc.)
  const parent = sections.find((s) => s.segments.length === 1 && s.segments[0] === 'mcp_servers');
  if (parent) {
    for (let i = parent.headerLine + 1; i < parent.endLine; i++) {
      const inline = parseInlineTexlineEntry(lines[i]);
      if (inline) {
        const updatedFields: string[] = [];
        let seenCmd = false;
        let seenArgs = false;
        for (const f of inline.fields) {
          if (f.key === 'command') {
            updatedFields.push(cmdLine);
            seenCmd = true;
          } else if (f.key === 'args') {
            updatedFields.push(argsLine);
            seenArgs = true;
          } else if (f.key === 'enabled' && f.valueRaw.trim().toLowerCase() === 'false') {
            updatedFields.push('enabled = true');
          } else if (f.key === 'disabled' && f.valueRaw.trim().toLowerCase() === 'true') {
            updatedFields.push('disabled = false');
          } else {
            updatedFields.push(f.raw);
          }
        }
        if (!seenCmd) updatedFields.unshift(cmdLine);
        if (!seenArgs) updatedFields.splice(1, 0, argsLine);
        const nextLines = [...lines];
        const comment = lines[i].slice(stripTomlInlineComment(lines[i]).length);
        nextLines[i] = `${inline.rawKey} = { ${updatedFields.join(', ')} }${comment}`;
        const out = bom + nextLines.join(eol) + eol;
        return verifyMerged(out);
      }
    }
  }

  // Append clean `[mcp_servers.texline]` section without touching any existing lines or comments
  const nextLines = [...lines];
  while (nextLines.length > 0 && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  if (nextLines.length > 0) nextLines.push('');
  nextLines.push(`[mcp_servers.${MCP_SERVER_NAME}]`, cmdLine, argsLine);
  const out = bom + nextLines.join(eol) + eol;
  return verifyMerged(out);
}

export function removeTomlConfig(existingContent: string): ConfigMutationResult {
  const { bom, body } = splitBom(existingContent);
  if (!body.trim()) return { ok: true, content: existingContent, changed: false };
  const eol = detectEol(body);
  const lines = body.replace(/\r?\n$/, '').split(/\r?\n/);
  const sections = scanTomlSections(lines);
  const toRemove = new Set<number>();

  for (const sec of sections) {
    if (isTexlineMcpSubSection(sec.segments)) {
      for (let i = sec.headerLine; i < sec.endLine; i++) toRemove.add(i);
    }
  }

  const parent = sections.find((s) => s.segments.length === 1 && s.segments[0] === 'mcp_servers');
  if (parent) {
    for (let i = parent.headerLine + 1; i < parent.endLine; i++) {
      if (parseInlineTexlineEntry(lines[i])) toRemove.add(i);
    }
  }

  if (toRemove.size === 0) return { ok: true, content: existingContent, changed: false };

  const kept: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (toRemove.has(i)) continue;
    if (lines[i].trim() === '' && kept.length > 0 && kept[kept.length - 1].trim() === '' && toRemove.has(i - 1)) {
      continue;
    }
    kept.push(lines[i]);
  }
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  const out = kept.length ? bom + kept.join(eol) + eol : bom;
  if (inspectToml(out).found) {
    return { ok: false, content: existingContent, changed: false, error: 'TOML verification failed after removal' };
  }
  return { ok: true, content: out, changed: out !== existingContent };
}

// ---- Surgical Span-Preserving JSON Parser & Mutator (preserves big integers, BOM, EOL, key order) ----

interface JsonPropSpan {
  key: string;
  propStart: number;
  propEnd: number;
  valStart: number;
  valEnd: number;
  valType: 'object' | 'array' | 'string' | 'other';
}

interface JsonObjectSpan {
  openBrace: number;
  closeBrace: number;
  props: JsonPropSpan[];
}

function skipJsonWs(src: string, pos: number): number {
  let i = pos;
  while (i < src.length && (src[i] === ' ' || src[i] === '\t' || src[i] === '\r' || src[i] === '\n')) i++;
  return i;
}

function scanJsonStringEnd(src: string, pos: number): number {
  if (src[pos] !== '"') return -1;
  let i = pos + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\') { i += 2; continue; }
    if (ch === '"') return i + 1;
    i++;
  }
  return -1;
}

function scanJsonValueEnd(src: string, pos: number): { end: number; type: JsonPropSpan['valType'] } | null {
  const i = skipJsonWs(src, pos);
  if (i >= src.length) return null;
  const ch = src[i];
  if (ch === '"') {
    const end = scanJsonStringEnd(src, i);
    return end >= 0 ? { end, type: 'string' } : null;
  }
  if (ch === '{') {
    const obj = scanJsonObjectSpan(src, i);
    return obj ? { end: obj.closeBrace + 1, type: 'object' } : null;
  }
  if (ch === '[') {
    let p = skipJsonWs(src, i + 1);
    if (src[p] === ']') return { end: p + 1, type: 'array' };
    while (p < src.length) {
      const el = scanJsonValueEnd(src, p);
      if (!el) return null;
      p = skipJsonWs(src, el.end);
      if (src[p] === ',') { p = skipJsonWs(src, p + 1); continue; }
      if (src[p] === ']') return { end: p + 1, type: 'array' };
      return null;
    }
    return null;
  }
  let p = i;
  while (p < src.length && !/[\s,\]\}]/.test(src[p])) p++;
  return p > i ? { end: p, type: 'other' } : null;
}

function scanJsonObjectSpan(src: string, start: number): JsonObjectSpan | null {
  const openBrace = skipJsonWs(src, start);
  if (src[openBrace] !== '{') return null;
  const props: JsonPropSpan[] = [];
  let p = skipJsonWs(src, openBrace + 1);
  if (src[p] === '}') return { openBrace, closeBrace: p, props };
  while (p < src.length) {
    const keyStart = p;
    const keyEnd = scanJsonStringEnd(src, keyStart);
    if (keyEnd < 0) return null;
    let key: string;
    try {
      key = JSON.parse(src.slice(keyStart, keyEnd));
    } catch {
      return null;
    }
    p = skipJsonWs(src, keyEnd);
    if (src[p] !== ':') return null;
    const valStart = skipJsonWs(src, p + 1);
    const val = scanJsonValueEnd(src, valStart);
    if (!val) return null;
    props.push({ key, propStart: keyStart, propEnd: val.end, valStart, valEnd: val.end, valType: val.type });
    p = skipJsonWs(src, val.end);
    if (src[p] === ',') {
      p = skipJsonWs(src, p + 1);
      continue;
    }
    if (src[p] === '}') {
      return { openBrace, closeBrace: p, props };
    }
    return null;
  }
  return null;
}

function indentAtPos(src: string, pos: number): string {
  const nl = src.lastIndexOf('\n', Math.max(0, pos - 1));
  const linePrefix = src.slice(nl + 1, pos);
  const m = /^[ \t]*/.exec(linePrefix);
  return m ? m[0] : '';
}

function formatJsonObjectValue(obj: Record<string, unknown>, baseIndent: string, unitIndent: string, eol: string): string {
  const raw = JSON.stringify(obj, null, unitIndent);
  return raw
    .split('\n')
    .map((line, idx) => (idx === 0 ? line : `${baseIndent}${line}`))
    .join(eol);
}

function spliceInsertObjectProp(
  src: string,
  objSpan: JsonObjectSpan,
  propName: string,
  formattedValue: string,
  unitIndent: string,
  eol: string,
): string {
  const isMultiline = src.slice(objSpan.openBrace, objSpan.closeBrace + 1).includes('\n');
  const outerIndent = indentAtPos(src, objSpan.openBrace);
  const propIndent = objSpan.props.length
    ? indentAtPos(src, objSpan.props[objSpan.props.length - 1].propStart)
    : `${outerIndent}${unitIndent}`;

  if (objSpan.props.length === 0) {
    if (!isMultiline && !src.includes('\n')) {
      return `${src.slice(0, objSpan.openBrace + 1)} ${JSON.stringify(propName)}: ${formattedValue} ${src.slice(objSpan.closeBrace)}`;
    }
    const inner = `${eol}${propIndent}${JSON.stringify(propName)}: ${formattedValue}${eol}${outerIndent}`;
    return `${src.slice(0, objSpan.openBrace + 1)}${inner}${src.slice(objSpan.closeBrace)}`;
  }

  const last = objSpan.props[objSpan.props.length - 1];
  if (!isMultiline) {
    return `${src.slice(0, last.propEnd)}, ${JSON.stringify(propName)}: ${formattedValue}${src.slice(last.propEnd)}`;
  }
  const addition = `,${eol}${propIndent}${JSON.stringify(propName)}: ${formattedValue}`;
  return `${src.slice(0, last.propEnd)}${addition}${src.slice(last.propEnd)}`;
}

function spliceRemoveObjectProp(src: string, objSpan: JsonObjectSpan, propIdx: number): string {
  const target = objSpan.props[propIdx];
  if (objSpan.props.length === 1) {
    return `${src.slice(0, objSpan.openBrace + 1)}${src.slice(objSpan.closeBrace)}`;
  }
  if (propIdx < objSpan.props.length - 1) {
    // Delete from start of this property (including leading indent on its line) through the comma and whitespace before next property
    const next = objSpan.props[propIdx + 1];
    return `${src.slice(0, target.propStart)}${src.slice(next.propStart)}`;
  }
  // Last property: delete from end of previous property through end of this property
  const prev = objSpan.props[propIdx - 1];
  return `${src.slice(0, prev.propEnd)}${src.slice(target.propEnd)}`;
}

function isJsonEntryDisabled(val: unknown): boolean {
  if (val === undefined || val === null || val === false) return false;
  if (typeof val === 'string') {
    const s = val.trim().toLowerCase();
    return s !== '' && s !== 'false' && s !== '0';
  }
  if (typeof val === 'number') return val !== 0;
  return Boolean(val);
}

function inspectJson(content: string): { ok: boolean; found: boolean; command?: string; args?: string[]; disabled?: boolean; error?: string } {
  const { body } = splitBom(content);
  if (!body.trim()) return { ok: true, found: false };
  try {
    const parsed = JSON.parse(body);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, found: false, error: 'Root JSON value must be an object' };
    }
    const root = parsed as Record<string, unknown>;
    if ('mcpServers' in root && root.mcpServers !== undefined) {
      if (!root.mcpServers || typeof root.mcpServers !== 'object' || Array.isArray(root.mcpServers)) {
        return { ok: false, found: false, error: 'mcpServers must be a JSON object' };
      }
    }
    const servers = root.mcpServers as Record<string, unknown> | undefined;
    if (!servers) return { ok: true, found: false };
    const entry = servers[MCP_SERVER_NAME];
    if (entry === undefined) return { ok: true, found: false };
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: false, found: false, error: 'mcpServers.texline must be a JSON object' };
    }
    const obj = entry as Record<string, unknown>;
    const strictArgs =
      Array.isArray(obj.args) && obj.args.every((x): x is string => typeof x === 'string')
        ? obj.args
        : undefined;
    return {
      ok: true,
      found: true,
      command: typeof obj.command === 'string' ? obj.command : undefined,
      args: strictArgs,
      disabled: isJsonEntryDisabled(obj.disabled),
    };
  } catch (e) {
    return { ok: false, found: false, error: String(e) };
  }
}

export function mergeJsonConfig(existingContent: string, exePath: string): ConfigMutationResult {
  const { bom, body } = splitBom(existingContent);
  const eol = detectEol(body);
  const unitIndent = detectJsonIndentStr(body);

  if (!body.trim()) {
    const fresh = bom + JSON.stringify(
      { mcpServers: { [MCP_SERVER_NAME]: { command: exePath, args: [MCP_ARG] } } },
      null,
      unitIndent,
    ).replace(/\n/g, eol) + eol;
    return { ok: true, content: fresh, changed: fresh !== existingContent };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (e) {
    return { ok: false, content: existingContent, changed: false, error: `Invalid JSON: ${String(e)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, content: existingContent, changed: false, error: 'Root JSON value must be an object' };
  }
  const rootObj = parsed as Record<string, unknown>;
  if ('mcpServers' in rootObj && rootObj.mcpServers !== undefined) {
    if (!rootObj.mcpServers || typeof rootObj.mcpServers !== 'object' || Array.isArray(rootObj.mcpServers)) {
      return { ok: false, content: existingContent, changed: false, error: 'mcpServers must be a JSON object' };
    }
  }

  const rootSpan = scanJsonObjectSpan(body, 0);
  if (!rootSpan) {
    return { ok: false, content: existingContent, changed: false, error: 'Unsupported JSON structure' };
  }

  let nextBody: string;
  const serversProp = rootSpan.props.find((p) => p.key === 'mcpServers');
  if (serversProp) {
    if (serversProp.valType !== 'object') {
      return { ok: false, content: existingContent, changed: false, error: 'mcpServers must be a JSON object' };
    }
    const serversSpan = scanJsonObjectSpan(body, serversProp.valStart);
    if (!serversSpan) {
      return { ok: false, content: existingContent, changed: false, error: 'Unsupported mcpServers object' };
    }
    const texlineProp = serversSpan.props.find((p) => p.key === MCP_SERVER_NAME);
    if (texlineProp) {
      if (texlineProp.valType !== 'object') {
        return { ok: false, content: existingContent, changed: false, error: 'mcpServers.texline must be a JSON object' };
      }
      // Check idempotency first: if command & args already match and entry is enabled, return exact original bytes!
      const curEntry = (rootObj.mcpServers as Record<string, Record<string, unknown>>)[MCP_SERVER_NAME];
      const curDisabled = isJsonEntryDisabled(curEntry?.disabled);
      if (
        curEntry &&
        !curDisabled &&
        curEntry.command === exePath &&
        Array.isArray(curEntry.args) &&
        curEntry.args.length === 1 &&
        curEntry.args[0] === MCP_ARG
      ) {
        return { ok: true, content: existingContent, changed: false };
      }
      // Surgically update `command`, `args`, and clear truthy `disabled` inside mcpServers.texline, preserving extra keys & big integers!
      const entrySpan = scanJsonObjectSpan(body, texlineProp.valStart);
      if (!entrySpan) {
        return { ok: false, content: existingContent, changed: false, error: 'Unsupported mcpServers.texline object' };
      }
      let edited = body;
      const updates: Array<{ start: number; end: number; text: string }> = [];
      const cmdProp = entrySpan.props.find((p) => p.key === 'command');
      const argsProp = entrySpan.props.find((p) => p.key === 'args');
      if (cmdProp) updates.push({ start: cmdProp.valStart, end: cmdProp.valEnd, text: JSON.stringify(exePath) });
      if (argsProp) updates.push({ start: argsProp.valStart, end: argsProp.valEnd, text: JSON.stringify([MCP_ARG]) });
      updates.sort((a, b) => b.start - a.start);
      for (const u of updates) edited = edited.slice(0, u.start) + u.text + edited.slice(u.end);
      if (!cmdProp || !argsProp || curDisabled) {
        const rescanEntry = (src: string) => {
          const r = scanJsonObjectSpan(src, 0)!;
          const s = scanJsonObjectSpan(src, r.props.find((p) => p.key === 'mcpServers')!.valStart)!;
          return scanJsonObjectSpan(src, s.props.find((p) => p.key === MCP_SERVER_NAME)!.valStart)!;
        };
        let reEntry = rescanEntry(edited);
        if (!cmdProp) {
          edited = spliceInsertObjectProp(edited, reEntry, 'command', JSON.stringify(exePath), unitIndent, eol);
          reEntry = rescanEntry(edited);
        }
        if (!argsProp) {
          edited = spliceInsertObjectProp(edited, reEntry, 'args', JSON.stringify([MCP_ARG]), unitIndent, eol);
          reEntry = rescanEntry(edited);
        }
        if (curDisabled) {
          const disabledIdx = reEntry.props.findIndex((p) => p.key === 'disabled');
          if (disabledIdx >= 0) {
            edited = spliceRemoveObjectProp(edited, reEntry, disabledIdx);
          }
        }
      }
      nextBody = edited;
    } else {
      const propIndent = serversSpan.props.length
        ? indentAtPos(body, serversSpan.props[serversSpan.props.length - 1].propStart)
        : `${indentAtPos(body, serversSpan.openBrace)}${unitIndent}`;
      const formattedEntry = formatJsonObjectValue({ command: exePath, args: [MCP_ARG] }, propIndent, unitIndent, eol);
      nextBody = spliceInsertObjectProp(body, serversSpan, MCP_SERVER_NAME, formattedEntry, unitIndent, eol);
    }
  } else {
    const propIndent = rootSpan.props.length
      ? indentAtPos(body, rootSpan.props[rootSpan.props.length - 1].propStart)
      : `${indentAtPos(body, rootSpan.openBrace)}${unitIndent}`;
    const formattedServers = formatJsonObjectValue(
      { [MCP_SERVER_NAME]: { command: exePath, args: [MCP_ARG] } },
      propIndent,
      unitIndent,
      eol,
    );
    nextBody = spliceInsertObjectProp(body, rootSpan, 'mcpServers', formattedServers, unitIndent, eol);
  }

  const finalOut = bom + nextBody;
  const check = inspectJson(finalOut);
  if (
    !check.ok ||
    !check.found ||
    check.disabled === true ||
    check.command !== exePath ||
    !Array.isArray(check.args) ||
    check.args.length !== 1 ||
    check.args[0] !== MCP_ARG
  ) {
    return { ok: false, content: existingContent, changed: false, error: 'JSON verification failed after merge' };
  }
  return { ok: true, content: finalOut, changed: finalOut !== existingContent };
}

export function removeJsonConfig(existingContent: string): ConfigMutationResult {
  const { bom, body } = splitBom(existingContent);
  if (!body.trim()) return { ok: true, content: existingContent, changed: false };

  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch (e) {
    return { ok: false, content: existingContent, changed: false, error: `Invalid JSON: ${String(e)}` };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ok: false, content: existingContent, changed: false, error: 'Root JSON value must be an object' };
  }
  const rootObj = parsed as Record<string, unknown>;
  if (!('mcpServers' in rootObj) || rootObj.mcpServers === undefined) {
    return { ok: true, content: existingContent, changed: false };
  }
  if (!rootObj.mcpServers || typeof rootObj.mcpServers !== 'object' || Array.isArray(rootObj.mcpServers)) {
    return { ok: false, content: existingContent, changed: false, error: 'mcpServers must be a JSON object' };
  }
  if (!(MCP_SERVER_NAME in (rootObj.mcpServers as Record<string, unknown>))) {
    return { ok: true, content: existingContent, changed: false };
  }

  const rootSpan = scanJsonObjectSpan(body, 0);
  if (!rootSpan) return { ok: false, content: existingContent, changed: false, error: 'Unsupported JSON structure' };
  const serversProp = rootSpan.props.find((p) => p.key === 'mcpServers');
  if (!serversProp || serversProp.valType !== 'object') {
    return { ok: false, content: existingContent, changed: false, error: 'mcpServers must be a JSON object' };
  }
  const serversSpan = scanJsonObjectSpan(body, serversProp.valStart);
  if (!serversSpan) return { ok: false, content: existingContent, changed: false, error: 'Unsupported mcpServers object' };
  const idx = serversSpan.props.findIndex((p) => p.key === MCP_SERVER_NAME);
  if (idx < 0) return { ok: true, content: existingContent, changed: false };

  const nextBody = spliceRemoveObjectProp(body, serversSpan, idx);
  const finalOut = bom + nextBody;
  const check = inspectJson(finalOut);
  if (!check.ok || check.found) {
    return { ok: false, content: existingContent, changed: false, error: 'JSON verification failed after removal' };
  }
  return { ok: true, content: finalOut, changed: finalOut !== existingContent };
}

export function inspectClientConfig(raw: DetectedClientRaw, currentExePath: string): ClientInspection {
  const status: ClientDetectStatus = raw.status ?? (raw.configExists ? 'loaded' : 'absent');
  const sha256 = raw.sha256 || '';
  const base: Omit<ClientInspection, 'state'> = {
    id: raw.id,
    format: raw.format,
    configPath: raw.configPath,
    installed: raw.installed,
    configExists: raw.configExists,
    status,
    sha256,
  };

  if (status === 'read_error' || status === 'invalid_encoding' || status === 'too_large') {
    return { ...base, state: 'invalid', error: status };
  }
  if (!raw.configExists || status === 'absent' || !splitBom(raw.content).body.trim()) {
    return { ...base, state: 'disconnected' };
  }

  let found = false;
  let command: string | undefined;
  let args: string[] | undefined;
  let disabled = false;

  if (raw.format === 'toml') {
    const info = inspectToml(raw.content);
    found = info.found;
    command = info.command;
    args = info.args;
    disabled = info.disabled === true;
  } else {
    const info = inspectJson(raw.content);
    if (!info.ok) return { ...base, state: 'invalid', error: info.error };
    found = info.found;
    command = info.command;
    args = info.args;
    disabled = info.disabled === true;
  }

  if (!found || disabled) return { ...base, state: 'disconnected', configuredCommand: command, configuredArgs: args };

  const argsOk = Array.isArray(args) && args.length === 1 && args[0] === MCP_ARG;
  const pathMatches =
    Boolean(command) &&
    Boolean(currentExePath) &&
    normalizeExePathForCompare(command!) === normalizeExePathForCompare(currentExePath);

  return {
    ...base,
    state: pathMatches && argsOk ? 'connected' : 'stale',
    configuredCommand: command,
    configuredArgs: args,
  };
}

export function mergeClientConfig(format: ClientConfigFormat, existingContent: string, exePath: string): ConfigMutationResult {
  return format === 'toml'
    ? mergeTomlConfig(existingContent, exePath)
    : mergeJsonConfig(existingContent, exePath);
}

export function removeClientConfig(format: ClientConfigFormat, existingContent: string): ConfigMutationResult {
  return format === 'toml'
    ? removeTomlConfig(existingContent)
    : removeJsonConfig(existingContent);
}

export function buildGenericMcpSnippet(exePath: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [MCP_SERVER_NAME]: {
          command: exePath || 'TeXline',
          args: [MCP_ARG],
        },
      },
    },
    null,
    2,
  );
}
