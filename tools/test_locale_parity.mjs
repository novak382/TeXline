// Locale shape is checked by tsc. Keep interpolation complete in both directions, too.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

function catalog(file) {
  const path = new URL('../src/ui/locales/' + file + '.ts', import.meta.url);
  const src = ts.createSourceFile(path.pathname, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
  const result = new Map();
  function visit(n) {
    if (ts.isPropertyAssignment(n)) {
      const key = n.name.text;
      assert(!result.has(key), file + ' duplicate ' + key);
      assert(ts.isStringLiteralLike(n.initializer), file + ' nonliteral ' + key);
      result.set(key, n.initializer.text);
    } else ts.forEachChild(n, visit);
  }
  visit(src);
  return result;
}
const zh = catalog('zh-CN'), en = catalog('en');
assert(zh.has('map.open') && en.has('reading.back'));
assert.deepEqual([...zh.keys()].sort(), [...en.keys()].sort());
const placeholders = value => [...new Set(value.replace(/\\(?:begin|end)\{[^{}]+\}/g, '').match(/(?<![_^])\{[a-zA-Z_]\w*\}/g))].sort();
const issues = [];
for (const [key, value] of zh) {
  if (value.includes('。') || !en.get(key).trim() !== !value.trim() ||
      String(placeholders(value)) !== String(placeholders(en.get(key)))) issues.push(key);
}
assert.deepEqual(issues, []);
console.log('PASS', zh.size, 'paired messages, no duplicate keys, matching interpolation parameters');
