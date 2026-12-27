// Run in an isolated project copy. The metadata service, file system and user library stay untouched.
import { strict as assert } from 'node:assert';
import { build } from 'esbuild';

const { outputFiles } = await build({
  entryPoints: ['src/features/collaboration/bibSource.ts'],
  write: false, bundle: true, format: 'esm', platform: 'node', treeShaking: true,
  plugins: [{
    name: 'no-network',
    setup(ctx) {
      ctx.onResolve({ filter: /bridge\/nativeBridge$/ }, () => ({ path: 'mock', namespace: 'private' }));
      ctx.onLoad({ filter: /.*/, namespace: 'private' }, () => ({ contents: 'export const bridge = {}' }));
    },
  }],
});
const { metadataProposal, identifiers, parseBibEntries, scanBibliography, safeFetchedValue,
  patchBibEntryInSource: patch, hasSameIdentity, validFieldValue } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

const lines = [
  '% @article{fake, title={skip}}',
  '@comment{ @article{ignore,year={1991}} }',
  '@string{abbr = {Proceedings of the Society}}',
  '@article{smith2020,',
  '  note = {title = {Do not replace} and year=1986},',
  '  TITLE  = {Old {Title {Inside}}}, % title={unchanged}',
  '  origtitle = {Keep this},',
  '  author = "Smith,',
  '  Alex and Wang, Y",',
  '  journal = abbr # { Supplement},',
  '  year = 2020,',
  '  doi = {https://doi.org/10.1000/Foo} % do not move this note',
  '}',
  '@book(second, title = "A {quoted} field",year=2023,)',
  '',
];
const raw = lines.join('\r\n'), parsed = scanBibliography(raw);
assert.equal(parsed.complete, true);
const [a, b] = parsed.entries;
assert.deepEqual(parsed.entries.map(e => e.key), ['smith2020','second']);
assert.equal(a.fields.title, 'Old {Title {Inside}}');
assert.equal(patch(raw, a, {}), raw);
assert.equal(patch(raw, a, {title:a.fields.title}), raw);
assert.equal(patch(raw, a, {title:'New {$1} & $&'}), raw.replace('Old {Title {Inside}}', () => 'New {$1} & $&'));
assert.equal(patch(raw, a, {year:'2021'}), raw.replace('year = 2020','year = 2021'));
assert.equal(patch(raw, b, {title:'Edited'}), raw.replace('A {quoted} field','Edited'));
assert.equal(patch(raw, a, {journal:'Changed'}), raw);
assert.equal(patch(raw, a, {title:'} literal'}), raw);
assert.equal(patch('changed'+raw, a, {title:'stale'}), 'changed'+raw);
assert.equal(patch(raw, a, {title:'updated', bad_key:'}}'}), raw);
assert.equal(validFieldValue('bad}, author={Injected'), false);
assert.equal(validFieldValue('Nested {value}'), true);
const merged = patch(raw, a, { year:'2022', pages:'3--8', volume:'2' });
assert.equal(merged, raw.replace('year = 2020','year = 2022')
  .replace('} % do not move this note','}, % do not move this note\r\n  pages = {3--8},\r\n  volume = {2}'));
for (const shape of ['@article{a,}', '@article{a,title={x}}', '@book(a,title="x",)', '@book{a, year=1990}']) {
  const entry = parseBibEntries(shape)[0];
  const result = patch(shape, entry, {year:'2026', pages:'34--41'});
  const e = parseBibEntries(result)[0];
  assert.equal(e.fields.year,'2026');
  assert.equal(e.fields.pages,'34--41');
}

for (const sample of ['@article{a, title={Missing}', '@article{a,title="Bad}', '@book{a,title={x},TITLE={y}}']) {
  assert.equal(scanBibliography(sample).complete, false);
}
const fetched = '@article{Remote2025, title={Revised {Title}}, year={2025}, doi={10.1000/foo}, journal={Changed}, pages={1--7}, note={new}}';
assert.deepEqual(identifiers(a), ['10.1000/foo']);
assert.ok(hasSameIdentity(a, parseBibEntries(fetched)[0]));
const changes = metadataProposal(a, fetched);
assert.deepEqual(changes, {title:'Revised {Title}',year:'2025',pages:'1--7'});
const updated = patch(raw, a, changes), mergedEntry = parseBibEntries(updated)[0];
assert.equal(mergedEntry.key, 'smith2020');
assert.equal(mergedEntry.fields.note, a.fields.note);
assert.equal(mergedEntry.fields.author, a.fields.author);
assert.equal(mergedEntry.fields.journal, a.fields.journal);
assert.ok(!updated.includes('Remote2025'));
for (const bad of [fetched.replace('/foo', '/wrong'), fetched + fetched, fetched.replace('Revised','\\input{x}')]) {
  assert.equal(metadataProposal(a, bad), null);
}
assert.equal(safeFetchedValue('Author \\& Collaborator'), true);
assert.equal(safeFetchedValue('bad\\write18{hello}'), false);
const arxiv = parseBibEntries('@misc{old,eprint={2012.12345v2}}')[0];
assert.deepEqual(metadataProposal(arxiv,'@misc{new,eprint={2012.12345},title={New}}'),{title:'New'});
const many = Array.from({length:10_000},(_,i)=>'@misc{key'+i+',title={Ecology of {Forest} Canopies},year={2025}}\n').join('');
const start = performance.now(), all = scanBibliography(many);
assert.equal(all.entries.length,10_000);
assert.ok(all.complete);
console.log('BibTeX source preservation, guarded refresh and stale ranges passed; 10,000 entries', (performance.now()-start).toFixed(2), 'ms');
