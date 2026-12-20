export type LocalAgentClientId = 'codex' | 'claudeCode' | 'claudeDesktop' | 'cursor';
export type ClientConfigFormat = 'toml' | 'json';
export type ClientLinkState = 'connected' | 'stale' | 'disconnected' | 'invalid';

export interface DetectedClientRaw {
  id: LocalAgentClientId;
  format: ClientConfigFormat;
  configPath: string;
  installed: boolean;
  configExists: boolean;
  content: string;
}

export interface ClientInspection {
  id: LocalAgentClientId;
  format: ClientConfigFormat;
  configPath: string;
  installed: boolean;
  configExists: boolean;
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

function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

function detectJsonIndent(text: string): string | number {
  const m = text.match(/^[ \t]+(?=")/m);
  if (!m) return 2;
  if (m[0].startsWith('\t')) return '\t';
  const len = m[0].length;
  return len >= 1 && len <= 8 ? len : 2;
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

interface TomlSectionRange {
  segments: string[];
  headerLine: number;
  endLine: number; // exclusive
}

function scanTomlSections(lines: string[]): TomlSectionRange[] {
  const sections: TomlSectionRange[] = [];
  let inMultiline: '"""' | "'''" | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (inMultiline) {
      if (line.includes(inMultiline)) inMultiline = null;
      continue;
    }
    const stripped = stripTomlInlineComment(line).trim();
    if (!stripped) continue;

    // Detect entry into multi-line basic/literal strings on key = """... lines
    if (!stripped.startsWith('[')) {
      const tripleDouble = (stripped.match(/"""/g) || []).length;
      const tripleSingle = (stripped.match(/'''/g) || []).length;
      if (tripleDouble % 2 === 1) inMultiline = '"""';
      else if (tripleSingle % 2 === 1) inMultiline = "'''";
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

function parseInlineTexlineEntry(line: string): { command?: string; args?: string[] } | null {
  const clean = stripTomlInlineComment(line).trim();
  const m = /^(?:texline|"texline"|'texline')\s*=\s*\{([\s\S]*)\}\s*$/.exec(clean);
  if (!m) return null;
  const body = m[1];
  const cmdM = /\bcommand\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/.exec(body);
  const argsM = /\bargs\s*=\s*(\[[^\]]*\])/.exec(body);
  return {
    command: cmdM ? (unescapeTomlString(cmdM[1]) ?? undefined) : undefined,
    args: argsM ? (parseTomlStringArray(argsM[1]) ?? undefined) : undefined,
  };
}

function inspectToml(content: string): { found: boolean; command?: string; args?: string[] } {
  if (!content.trim()) return { found: false };
  const lines = content.split(/\r?\n/);
  const sections = scanTomlSections(lines);

  const exact = sections.find((s) => isTexlineMcpSection(s.segments));
  if (exact) {
    let command: string | undefined;
    let args: string[] | undefined;
    for (let i = exact.headerLine + 1; i < exact.endLine; i++) {
      const clean = stripTomlInlineComment(lines[i]).trim();
      if (!clean) continue;
      const cm = /^command\s*=\s*(.+)$/.exec(clean);
      if (cm) {
        const val = unescapeTomlString(cm[1]);
        if (val !== null) command = val;
        continue;
      }
      const am = /^args\s*=\s*(.+)$/.exec(clean);
      if (am) {
        const arr = parseTomlStringArray(am[1]);
        if (arr !== null) args = arr;
      }
    }
    return { found: true, command, args };
  }

  // Also check inline `texline = { ... }` under `[mcp_servers]`
  const parent = sections.find((s) => s.segments.length === 1 && s.segments[0] === 'mcp_servers');
  if (parent) {
    for (let i = parent.headerLine + 1; i < parent.endLine; i++) {
      const inline = parseInlineTexlineEntry(lines[i]);
      if (inline) return { found: true, ...inline };
    }
  }
  return { found: false };
}

export function mergeTomlConfig(existingContent: string, exePath: string): ConfigMutationResult {
  const eol = detectEol(existingContent);
  const cmdLine = `command = ${escapeTomlBasicString(exePath)}`;
  const argsLine = `args = [${escapeTomlBasicString(MCP_ARG)}]`;

  if (!existingContent.trim()) {
    const fresh = `[mcp_servers.${MCP_SERVER_NAME}]${eol}${cmdLine}${eol}${argsLine}${eol}`;
    return { ok: true, content: fresh, changed: true };
  }

  const hadTrailingNewline = /\r?\n$/.test(existingContent);
  const lines = existingContent.replace(/\r?\n$/, '').split(/\r?\n/);
  const sections = scanTomlSections(lines);

  const exact = sections.find((s) => isTexlineMcpSection(s.segments));
  if (exact) {
    let cmdIdx = -1;
    let argsIdx = -1;
    let lastContentIdx = exact.headerLine;
    for (let i = exact.headerLine + 1; i < exact.endLine; i++) {
      const clean = stripTomlInlineComment(lines[i]).trim();
      if (clean) lastContentIdx = i;
      if (/^command\s*=/.test(clean)) cmdIdx = i;
      else if (/^args\s*=/.test(clean)) argsIdx = i;
    }

    const nextLines = [...lines];
    if (cmdIdx >= 0) {
      const comment = lines[cmdIdx].slice(stripTomlInlineComment(lines[cmdIdx]).length);
      nextLines[cmdIdx] = `${cmdLine}${comment}`;
    } else {
      nextLines.splice(lastContentIdx + 1, 0, cmdLine);
      if (argsIdx > lastContentIdx) argsIdx++;
      lastContentIdx++;
    }

    if (argsIdx >= 0) {
      const comment = nextLines[argsIdx].slice(stripTomlInlineComment(nextLines[argsIdx]).length);
      nextLines[argsIdx] = `${argsLine}${comment}`;
    } else {
      const insertAt = cmdIdx >= 0 ? cmdIdx + 1 : lastContentIdx + 1;
      nextLines.splice(insertAt, 0, argsLine);
    }

    const out = nextLines.join(eol) + (hadTrailingNewline ? eol : eol);
    return { ok: true, content: out, changed: out !== existingContent };
  }

  // Replace inline `texline = { ... }` under `[mcp_servers]` in place if present
  const parent = sections.find((s) => s.segments.length === 1 && s.segments[0] === 'mcp_servers');
  if (parent) {
    for (let i = parent.headerLine + 1; i < parent.endLine; i++) {
      if (parseInlineTexlineEntry(lines[i])) {
        const nextLines = [...lines];
        const comment = lines[i].slice(stripTomlInlineComment(lines[i]).length);
        nextLines[i] = `${MCP_SERVER_NAME} = { ${cmdLine}, ${argsLine} }${comment}`;
        const out = nextLines.join(eol) + eol;
        return { ok: true, content: out, changed: out !== existingContent };
      }
    }
  }

  // Append clean `[mcp_servers.texline]` section without touching any existing lines or comments
  const nextLines = [...lines];
  while (nextLines.length > 0 && nextLines[nextLines.length - 1].trim() === '') nextLines.pop();
  if (nextLines.length > 0) nextLines.push('');
  nextLines.push(`[mcp_servers.${MCP_SERVER_NAME}]`, cmdLine, argsLine);
  const out = nextLines.join(eol) + eol;
  return { ok: true, content: out, changed: out !== existingContent };
}

export function removeTomlConfig(existingContent: string): ConfigMutationResult {
  if (!existingContent.trim()) return { ok: true, content: existingContent, changed: false };
  const eol = detectEol(existingContent);
  const lines = existingContent.replace(/\r?\n$/, '').split(/\r?\n/);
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
    // Collapse redundant double blank line left behind at removal seam
    if (lines[i].trim() === '' && kept.length > 0 && kept[kept.length - 1].trim() === '' && toRemove.has(i - 1)) {
      continue;
    }
    kept.push(lines[i]);
  }
  while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
  const out = kept.length ? kept.join(eol) + eol : '';
  return { ok: true, content: out, changed: out !== existingContent };
}

function inspectJson(content: string): { ok: boolean; found: boolean; command?: string; args?: string[]; error?: string } {
  if (!content.trim()) return { ok: true, found: false };
  try {
    const parsed = JSON.parse(content);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, found: false, error: 'Root JSON value must be an object' };
    }
    const servers = (parsed as Record<string, unknown>).mcpServers;
    if (!servers || typeof servers !== 'object' || Array.isArray(servers)) {
      return { ok: true, found: false };
    }
    const entry = (servers as Record<string, unknown>)[MCP_SERVER_NAME];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { ok: true, found: false };
    }
    const obj = entry as Record<string, unknown>;
    return {
      ok: true,
      found: true,
      command: typeof obj.command === 'string' ? obj.command : undefined,
      args: Array.isArray(obj.args) ? obj.args.filter((x): x is string => typeof x === 'string') : undefined,
    };
  } catch (e) {
    return { ok: false, found: false, error: String(e) };
  }
}

export function mergeJsonConfig(existingContent: string, exePath: string): ConfigMutationResult {
  const eol = detectEol(existingContent);
  const indent = detectJsonIndent(existingContent);
  let root: Record<string, unknown> = {};

  if (existingContent.trim()) {
    try {
      const parsed = JSON.parse(existingContent);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { ok: false, content: existingContent, changed: false, error: 'Root JSON value must be an object' };
      }
      root = parsed as Record<string, unknown>;
    } catch (e) {
      return { ok: false, content: existingContent, changed: false, error: `Invalid JSON: ${String(e)}` };
    }
  }

  const prevServers = root.mcpServers;
  const servers: Record<string, unknown> =
    prevServers && typeof prevServers === 'object' && !Array.isArray(prevServers)
      ? { ...(prevServers as Record<string, unknown>) }
      : {};
  const prevEntry = servers[MCP_SERVER_NAME];
  const nextEntry: Record<string, unknown> =
    prevEntry && typeof prevEntry === 'object' && !Array.isArray(prevEntry)
      ? { ...(prevEntry as Record<string, unknown>), command: exePath, args: [MCP_ARG] }
      : { command: exePath, args: [MCP_ARG] };

  servers[MCP_SERVER_NAME] = nextEntry;
  const nextRoot = { ...root, mcpServers: servers };
  const serialized = JSON.stringify(nextRoot, null, indent).replace(/\n/g, eol) + eol;
  return { ok: true, content: serialized, changed: serialized !== existingContent };
}

export function removeJsonConfig(existingContent: string): ConfigMutationResult {
  if (!existingContent.trim()) return { ok: true, content: existingContent, changed: false };
  const eol = detectEol(existingContent);
  const indent = detectJsonIndent(existingContent);
  let root: Record<string, unknown>;
  try {
    const parsed = JSON.parse(existingContent);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, content: existingContent, changed: false, error: 'Root JSON value must be an object' };
    }
    root = parsed as Record<string, unknown>;
  } catch (e) {
    return { ok: false, content: existingContent, changed: false, error: `Invalid JSON: ${String(e)}` };
  }

  const prevServers = root.mcpServers;
  if (!prevServers || typeof prevServers !== 'object' || Array.isArray(prevServers)) {
    return { ok: true, content: existingContent, changed: false };
  }
  const servers = { ...(prevServers as Record<string, unknown>) };
  if (!(MCP_SERVER_NAME in servers)) {
    return { ok: true, content: existingContent, changed: false };
  }
  delete servers[MCP_SERVER_NAME];
  const nextRoot = { ...root, mcpServers: servers };
  const serialized = JSON.stringify(nextRoot, null, indent).replace(/\n/g, eol) + eol;
  return { ok: true, content: serialized, changed: serialized !== existingContent };
}

export function inspectClientConfig(raw: DetectedClientRaw, currentExePath: string): ClientInspection {
  const base: Omit<ClientInspection, 'state'> = {
    id: raw.id,
    format: raw.format,
    configPath: raw.configPath,
    installed: raw.installed,
    configExists: raw.configExists,
  };

  if (!raw.configExists || !raw.content.trim()) {
    return { ...base, state: 'disconnected' };
  }

  let found = false;
  let command: string | undefined;
  let args: string[] | undefined;

  if (raw.format === 'toml') {
    const info = inspectToml(raw.content);
    found = info.found;
    command = info.command;
    args = info.args;
  } else {
    const info = inspectJson(raw.content);
    if (!info.ok) return { ...base, state: 'invalid', error: info.error };
    found = info.found;
    command = info.command;
    args = info.args;
  }

  if (!found) return { ...base, state: 'disconnected' };

  const argsOk = Array.isArray(args) && args.includes(MCP_ARG);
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
