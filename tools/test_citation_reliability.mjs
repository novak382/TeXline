// Synthetic fixtures and independent expected source literals. Run only in an isolated copy.
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { EditorState } from '@codemirror/state';
import { history, undo, redo } from '@codemirror/commands';

const { outputFiles } = await build({
  stdin: { contents: ['features/citation/citationSource', 'features/citation/install',
    'features/collaboration/bibSource', 'features/collaboration/bibLibraries', 'features/collaboration/bibLookup',
    'editor/hoverPeek'].map(file => 'export * from "./src/' + file + '"').join(';\n') +
    ';export {bibFamilies} from "./src/features/collaboration/bibEntry";', resolveDir: process.cwd() },
  write: false, bundle: true, format: 'esm', platform: 'node', loader: { '.css': 'empty' },
  plugins: [{ name: 'offline', setup(ctx) {
    ctx.onResolve({ filter: /bridge\/nativeBridge$|\?url$/ }, () => ({ path: 'stub', namespace: 'private' }));
    ctx.onLoad({ filter: /.*/, namespace: 'private' }, () => ({ contents:
      'export const bridge = {invoke(){throw Error("No network or project I/O in this test")}};export default "";' }));
  } }],
});
const { citationAt, citationTargetAt: hit, citationForms, buildCitation, rewriteCitation: patch, nearCitation,
  metadataProposal, parseBibEntries, normalizeFetchedBibtex, parseBibPeekEntries, bibFamilies, checkLibraries,
  prepareFetchedRecord, lookupBibtexByIdentifier,
  hasSameIdentity, scanBibliography, patchBibEntryInSource: change, bibliographyInverse } =
  await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

const r = String.raw;
const edit = (source, target, expected, fields) => {
  const p = source.indexOf(target);
  assert(p >= 0 && nearCitation(source, p), target);
  const c = hit(source, p);
  assert(c, source);
  assert.equal(source.slice(c.from, c.to), c.source);
  assert.equal(patch(c, c.keys, c.command, c.pages), c.source);
  const changed = patch(c, fields.keys ?? c.keys, fields.command ?? c.command, fields.post ?? c.pages, fields.pre ?? c.prenote);
  assert(changed, source);
  let state = EditorState.create({ doc: source, extensions: [history()] });
  const targetView = { get state() { return state; }, dispatch(tr) { state = tr.state; } };
  state = state.update({ changes: { from:c.from, to:c.to, insert:changed } }).state;
  assert.equal(state.doc.toString(), expected);
  assert(undo(targetView));
  assert.equal(state.doc.toString(), source);
  assert(redo(targetView));
  assert.equal(state.doc.toString(), expected);
  return c;
};

const simple = ['cite','citep','citep*','citet','citealp','citealt','parencite','textcite','autocite',
  'footcite','citeauthor','citeauthor*','citeyear','citeyearpar','citetitle','citeurl','fullcite','nocite'];
for (const cmd of simple) {
  const before = '文献 \\' + cmd + ' { Alpha, Key2 } % comment\n\\cite{Alpha}';
  edit(before, 'Alpha', before.replace('Alpha', '新_2025'), {keys:['新_2025','Key2']});
}
assert.equal(buildCitation(['a'], 'nocite', '32'), null);
assert.equal(buildCitation(['a'], 'citeyearpar'), r`\citeyearpar{a}`);
const chapter = r`\cite{smith2020}`;
const nat = r`\RequirePackage[round]{natbib,amsmath}\begin{document}`;
const bib = r`\usepackage[backend=biber,style=authoryear]{biblatex}\begin{document}`;
const options = tex => citationForms(tex, 'zh', hit(chapter, 3).command).map(v => v.value);
assert(options(nat).includes('citeyearpar') && !options(nat).includes('textcite'));
assert(options(bib).includes('parencite') && !options(bib).includes('citep'));
assert(!options('% ' + bib).includes('parencite'));
assert(!options(r`\newcommand\ignored{\usepackage{natbib}}`).includes('citep'));

const compound = r`A \textcites(compare)(and discussion)[see {\S 2}][p.~7]{alpha}
 [also][pp.~12--19]{smith,jones} [note]{z} B`;
const c = edit(compound, 'jones', compound.replace('[also][pp.~12--19]{smith,jones}', '[cf.][pp.~32--35]{smith,B2}'),
  { pre:'cf.', post:'pp. 32–35', keys:['smith','B2'] });
assert.equal(c.index, 1);
assert.equal(c.count, 3);
assert.equal(citationAt(compound, compound.indexOf('smith')), null);
assert.equal(patch(c, c.keys, 'cite', c.pages), null);
const many = r`\parencites[pp.~2--4]{first}[cf.][p.~5]{second}`;
edit(many, 'second', many.replace('p.~5', ''), {post:''});
const vol = r`\volcite[see]{XII}[pp.~32--35]{book}`;
edit(vol, 'book', vol.replace('[pp.~32--35]', ''), {post:''});
const vols = r`\Pvolcites{2}[p.~2]{p}[cf.]{3}{q}`;
edit(vols, '{q}', vols.replace('{3}', '{3}[p.~6]'), {post:'p. 6'});
const literal = r`\citep[{\S 4}][p.~54]{abc}`;
assert.equal(patch(hit(literal, 4), ['abc'], 'citep', 'p. 6', 'see'), null);
assert.equal(hit(r`\nocite{*}`, 2), null);
for (const sample of [
  r`\cite{[See]feyn54,*[pre][post]epr}`, r`\cite{a,*b}`, r`\cite{[link]x}`, r`\cite{a,\unknown}`,
  r`\textcites{p}[pp. 7]{a,}`, r`\volcite[see]{3}`, r`\end{document}\cite{a}`,
  r`\detokenize{` + 'x'.repeat(68000) + r`\cite{a}}`, r`\string` + ' '.repeat(600) + r`\cite{a}`,
  r`\texttt{` + 'x'.repeat(68000) + r`\cite{a}}`,
]) assert.equal(hit(sample, sample.indexOf('cite') + 1), null, sample.slice(0, 40));
assert(!nearCitation('See \\cite{foo} normal prose', 21));
console.log('PASS single-command forms', simple.length, 'multi, volume, pre/post, undo/redo, verbatim and journal syntax guards');

const old = r`@string(jabbr = "Journal (synthetic)")
@article{local,
 title={  Effect of {A {on B}}  },
 author={{Research and Development Group} and Garc{\'i}a, A},
 journal=jabbr # { Letters},
 doi={10.1234/x}, note={retain}, date={2024-12-14}
}`.replaceAll('\n','\r\n');
const a = parseBibEntries(old)[0], preview = parseBibPeekEntries([old])[0];
assert.equal(preview.title,'Effect of A on B');
assert.equal(preview.year,'2024');
assert.equal(preview.venue,'');
assert.deepEqual(bibFamilies(preview.author), ['Research and Development Group','García']);
assert.deepEqual(bibFamilies('de la Cruz, Jr, Ramon and Ada van der Zee and {Authors, Inc.}'),
  ['de la Cruz','van der Zee','Authors, Inc.']);
assert.equal(normalizeFetchedBibtex(a.raw).title, 'Effect of {A {on B}}');
assert.equal(normalizeFetchedBibtex(a.raw + '\n' + a.raw), null);
assert.deepEqual(metadataProposal(a, '@article{remote,doi={10.1234/X},author={RD Group},title={B},year={2015},journal={J}}'),{title:'B'});
assert.equal(change(old,a,{journal:'unsafe'}),old);
assert.equal(change(old,a,{title:a.fields.title}),old);
assert.equal(change(old + '\n' + a.raw,a,{year:'2025'}), old + '\n' + a.raw);
const hidden = '  ' + a.raw;
assert.equal(change('% '+a.raw,parseBibEntries(hidden)[0],{title:'bad'}),'% '+a.raw);
const changed = change(old,a,{title:'Y'});
assert.equal(changed,old.replace('Effect of {A {on B}}','Y'));
const inverse = (before, after) => {
  const { from,to,text } = bibliographyInverse(before,after);
  return after.slice(0,from) + text + after.slice(to);
};
assert.equal(inverse(old,changed),old);
assert.equal(inverse(changed,old),changed);
assert(scanBibliography(old).complete);
const e = fields => parseBibEntries('@misc{k,' + fields + '}')[0];
assert(hasSameIdentity(e('eprint={2012.12345v2}'),e('doi={10.48550/arXiv.2012.12345v3}')));
assert(hasSameIdentity(e('url={https://arxiv.org/pdf/math.PR/0601234v2.pdf}'),e('eprint={math.PR/0601234}')));
assert(hasSameIdentity(e('url={https://doi.org/10.1234/foo%5Fbar}'),e('doi={10.1234/foo\\_BAR}')));
assert(!hasSameIdentity(e('eprinttype={pubmed},eprint={2012.12345}'),e('doi={10.48550/arXiv.2012.12345}')));
assert(!hasSameIdentity(e('doi={10.1234/a},eprint={2012.12345}'),e('doi={10.1234/b},eprint={2012.12345}')));
console.log('PASS nested groups, @string and concatenation, corporate names, accents, identifier conflicts, metadata, exact CRLF inverse');

const path = ['文献 1.bib', 'items/more.bib'], chosen = new Map([['local',path[0]],['b',path[1]]]);
const check = async (second, ids=[], stamps=new Map()) => (await checkLibraries(path,chosen,new Set(ids),async file =>
  file === path[0] ? {content:old,sha:'old'} : second === null ? null : {content:second,sha:'new'},stamps))?.problem;
assert.equal(await check('@book{b, title={B}}'), undefined);
assert.equal(await check(null),'unreadable');
assert.equal(await check('@book{b, title={B}}',[],new Map([[path[0],'stale']])),'stale');
assert.equal(await check('@book{bx, title={B}}'),'missing');
assert.equal(await check('@book{b, ids={x,local}}'),'duplicate');
assert.equal(await check('@book{b, title={B}}\n@article{LOCAL,}'),'duplicate');
assert.equal(await check('@book{b, title={B}'),'unreadable');
assert.equal(await check('@book{b, doi={10.1234/X}}',['10.1234/x']),'identity');
console.log('PASS two libraries, unknown/missing, aliases, duplicate key/DOI and stale snapshot');

const remote = r`@book{remote, title={P & Q at 95% with $x_2$}, author={Liu \& Sons}}`;
assert.equal(prepareFetchedRecord(remote), remote.replace('P & Q','P \\& Q').replace('95%', '95\\%'));
assert.equal(prepareFetchedRecord(remote + '\n' + remote), null);
assert.equal(prepareFetchedRecord(remote.replace('P & Q', '\\input{p}')), null);
const wrongDOI = await lookupBibtexByIdentifier('10.1234/x', {
  invokeBibHttp: async () => ({ok:true, body:'@article{z,doi={10.1234/y}}'}),
});
assert.equal(wrongDOI.ok,false);
const wrongArxiv = await lookupBibtexByIdentifier('2401.10000v3', {
  invokeBibHttp: async () => ({ok:true, body:'<entry><id>https://arxiv.org/abs/2401.10001v1</id><title>Fake</title><author><name>Y</name></author></entry>'}),
  fetchText: async () => ({ok:false}),
});
assert.equal(wrongArxiv.ok,false);
console.log('PASS offline service identity and TeX escaping');

let state = 0x8731245d;
const random = n => ((state = (Math.imul(state,1664525) + 1013904223) >>> 0) % n);
for (let i = 0; i < 180; i++) {
  const name = '题录' + i, spaces = [' ', ' \t', '\n ', '', '  '][random(5)];
  const depth = random(7) + 1;
  const field = '{'.repeat(depth) + 'A & Ω ' + i + '}'.repeat(depth);
  const raw = '@article{' + name + ', title = {' + field + '}, note = {keep}, year=1900}';
  const entry = parseBibEntries(raw)[0];
  assert.equal(change(raw,entry,{title:field}),raw);
  assert.equal(change(raw,entry,{year:'2026'}),raw.replace('year=1900','year=2026'));
  const tex = '\\parencites[cf. ' + field + ']{' + name + '}' + spaces + '[p.~4]{B}';
  const part = hit(tex,tex.lastIndexOf('B'));
  assert.equal(patch(part,['B'],part.command,part.pages),tex);
  assert.equal(patch(part,['B'],part.command,'p. 9'),tex.replace('p.~4','p.~9'));
}
console.log('PASS 180 seeded nested synthetic transformations (seed 0x8731245d)');
