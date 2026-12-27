import { build } from 'esbuild';
import katex from 'katex';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import assert from 'node:assert/strict';

// Use the same isolated examples as verify_paper_map. No TeX engine or
// document parser is shipped to the browser for the map.
const root = fileURLToPath(new URL('../', import.meta.url));
const fixture = readFileSync(new URL('verify_paper_map.py',import.meta.url),'utf8').replaceAll('\r\n','\n');
const part = prefix => fixture.split(prefix+'r"""')[1].split('"""')[0];
const front = part('spectral = ')+'\n', context = part('context = ');
const pad = 136 - (front+context).split('\n').length + 1;
const text = front + '%\n'.repeat(pad) + context + part('put("spectral.tex", main + ');
const lines = text.split('\n');
assert.match(lines[136], /\\label\{thm:weyl\}/);
// Recorded from spectral.aux in the desktop fixture. Never synthesize
// numbering from the ordering of the visible neighborhood.
const numbers = {'def:matrix':'1.1','def:norm':'1.2','lem:minmax':'2.1','lem:rayleigh':'2.2',
  'thm:continuity':'3.1','thm:weyl':'3.2','cor:stability':'3.3','rem:sharp':'3.4'};
const aux = new Map(Object.entries(numbers).map(([key,number])=>[key,{numberText:number,pageText:'1'}]));
const code = await build({absWorkingDir:root,stdin:{contents:
  "export {buildPaperGraph} from './src/features/paperMap/graph';export {tr} from './src/ui/i18n';export {parseTableSource} from './src/features/visual/tableSource';",
  resolveDir:root},bundle:true,platform:'node',write:false,format:'cjs'});
const mod = {exports:{}};
Function('module','exports',code.outputFiles[0].text)(mod,mod.exports);
const {buildPaperGraph} = mod.exports;
const filePath = 'spectral.tex';
const graph = buildPaperGraph({files:[{filePath,text}],rootPath:filePath,lang:'en',aux});

const nodes = graph.nodes.filter(n=>n.kind==='section'||Object.hasOwn(numbers,n.label))
  .map(({id,parentId,startLine,kind,label,number,title,mathTex,env})=>{
    if (label) assert.equal(number, numbers[label]);
    const expression = mathTex || lines[startLine].match(/\$([^$]+)\$/)?.[1];
    const math = expression && kind !== 'section' ? katex.renderToString(expression,
      {output:'mathml',displayMode:true,throwOnError:true})
      .replace(/<annotation\b[^>]*>.*?<\/annotation>/g,'') : undefined;
    return {id,parentId,startLine,kind,label,number,title:title.replace('--','–'),mathTex,env,math,filePath};
  });
const edges = graph.edges.filter(e=>[e.from,e.to].every(id=>nodes.some(n=>n.id===id)))
  .map(({from,to,origin,kind,line,key})=>({from,to,origin,kind,line,key}));
assert.equal(nodes.length,11);
assert.equal(edges.filter(e=>e.kind==='ref'&&e.origin==='explicit').length,6);

const canopy = part('put("canopy.tex", ');
const garden = part('put("garden.tex", ');
const bib = fixture.split('put("garden.bib", """')[1].split('"""')[0];
// Only use aux entries for numbered visuals. The algorithm environment
// in this fixture does not step a counter.
const figs = new Map([['tab:sites','1','1'],['fig:canopy','1','1'],['fig:biomass','2','2']]
  .map(([key,numberText,pageText])=>[key,{numberText,pageText}]));
const rawEco=buildPaperGraph({rootPath:'canopy.tex',files:[{filePath:'canopy.tex',text:canopy}],lang:'en',aux:figs});
const rawHistory=buildPaperGraph({rootPath:'garden.tex',files:[{filePath:'garden.tex',text:garden}],lang:'zh',
  bibFiles:[{filePath:'garden.bib',text:bib}]});

const ecoLines=canopy.split('\n');
const table=rawEco.nodes.find(n=>n.label==='tab:sites');
const rawTable=ecoLines.slice(table.startLine-1,table.endLine).join('\n');
const cells=mod.exports.parseTableSource(rawTable).rows.map(r=>r.cells.map(c=>
  rawTable.slice(c.from,c.to).replace('\\%','%')));
assert.deepEqual(cells,[['Site','Trees','Canopy (%)'],['A','128','87.4'],['B','135','82.1'],['C','119','76.8']]);

function example(raw,source,bibliography) {
  const nodes=raw.nodes.filter(n=>n.kind!=='document').map(n=>{
    const {id,parentId,filePath,startLine,endLine,kind,label,key,env,title,images,bib,number}=n;
    return {id,parentId,filePath,startLine,endLine,kind,label,key,env,title,images,bib,number,
      cells:kind==='table'?cells:undefined,
      steps:kind==='algorithm'?ecoLines.slice(startLine,endLine-1).map(t=>t.replace(/\\\\$/,'')):undefined};
  });
  const edges=raw.edges.filter(e=>[e.from,e.to].every(id=>nodes.some(n=>n.id===id)))
    .map(({from,to,kind,origin,key,line})=>({from,to,kind,origin,key,line}));
  assert.ok(edges.every(e=>e.origin!=='inferred'));
  return {nodes,edges,lines:source.split('\n'),bibliography:bibliography?.split('\n'),rootPath:nodes[0].filePath};
}
const ecology=example(rawEco,canopy), humanities=example(rawHistory,garden,bib);
assert.deepEqual(ecology.nodes.filter(n=>n.images).flatMap(n=>n.images),['plot0.png','plot1.png','biomass.png']);
assert.deepEqual(ecology.nodes.filter(n=>n.number).map(n=>[n.label,n.number]),
  [['tab:sites','1'],['fig:canopy','1'],['fig:biomass','2']]);
assert.deepEqual(humanities.edges.filter(e=>e.kind==='cite').map(e=>[e.line,e.key]),
  [[5,'yuan'],[5,'things'],[7,'yuan'],[7,'leisure'],[10,'yuan'],[10,'things'],[10,'leisure']]);
assert.deepEqual(humanities.nodes.filter(n=>n.kind==='reference').map(n=>[n.title,n.bib.author,n.filePath]),
  [['园冶','计成','garden.bib'],['长物志','文震亨','garden.bib'],['闲情偶寄','李渔','garden.bib']]);

const labels = ['map.nextGroup','map.prevGroup','preflight.line',
  ...['section','theorem','definition','lemma','corollary','remark','reference','figure','table','footnote','quote','algorithm'].map(k=>'map.kind.'+k)];
const translations = Object.fromEntries(['en','zh'].map(lang=>[lang,
  Object.fromEntries(labels.map(key=>[key,mod.exports.tr(lang,key,{line:'__LINE__'})]))]));
// Load the two additional examples together on first request. This works
// directly from a static checkout as well as through the website's CDN.
const extra = await build({absWorkingDir:root,entryPoints:['tools/web_map/papers.ts'],write:false,
  bundle:true,minify:true,format:'iife',target:'es2020',entryNames:'map-papers',outdir:'website/scripts',
  define:{EXAMPLES:JSON.stringify({ecology,humanities})}});
const output = await build({absWorkingDir:root,entryPoints:['tools/web_map/demo.ts'],write:false,
  bundle:true,minify:true,format:'iife',target:'es2020',entryNames:'paper-map',outdir:'website/scripts',
  define:{PAPER:JSON.stringify({nodes,edges,lines,rootPath:filePath}),MAP_TEXT:JSON.stringify(translations)},
  plugins:[{name:'static-paper',setup(b){
    // Keep the desktop scene (including lens and geometry). Only substitute
    // the native object reader and translation catalogue for the examples.
    b.onResolve({filter:/\/(objectContent|i18n)$/},args=>{
      if (/[\\/]paperMap[\\/](scene|nodeLabel)\.ts$/.test(args.importer))
        return {path:fileURLToPath(new URL('web_map/content.ts',import.meta.url))};
    });
  }}]});
for(const file of [...output.outputFiles,...extra.outputFiles]) {
  const dest = file.path.endsWith('.css')?'styles/paper-map.css':file.path.endsWith('map-papers.js')?'scripts/map-papers.js':'scripts/paper-map.js';
  const data = '/* Generated by node tools/build_web_map.mjs · TeXline AGPL-3.0-only */\n'+file.text;
  console.log(dest, Buffer.byteLength(data),gzipSync(data).length,'gzip');
  writeFileSync(new URL('../website/'+dest,import.meta.url),data);
}
