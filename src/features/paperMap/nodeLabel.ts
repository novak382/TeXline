import { tr } from '../../ui/i18n';
import type { PaperLang, PaperNode } from './types';

const environments = [
  'chapter', 'part', 'abstract', 'lemma', 'proposition', 'corollary', 'definition', 'remark',
  'example', 'assumption', 'claim', 'conjecture', 'hypothesis', 'case', 'result',
] as const;
const aliases = new Map(Object.entries({
  thm: 'theorem', lem: 'lemma', prop: 'proposition', cor: 'corollary', def: 'definition',
  defn: 'definition', rem: 'remark', ex: 'example', hyp: 'hypothesis',
}));

// Printed numbers come only from the document index. The order of a visible
// window is unrelated to TeX counters, especially in appendices or collections.
export function nodeLabel(node: PaperNode, lang: PaperLang): string {
  const key = node.env?.replace(/\*$/, '').toLowerCase() || '';
  const env = aliases.get(key) ?? key;
  const specific = ['theorem', 'section', 'object'].includes(node.kind)
    ? environments.find(s => s === env) : undefined;
  const name = node.displayKind || tr(lang, `map.kind.${specific ?? node.kind}`);
  return node.number ? name + ' ' + node.number : name;
}
