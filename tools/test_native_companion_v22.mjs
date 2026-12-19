// Run on Windows with --bin <companion_server_harness.exe>. No desktop or installed app.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options: {bin: {type:'string'}}});
const bin = values.bin || process.env.TEXLINE_COMPANION_HARNESS;
assert.ok(bin && fs.statSync(bin).isFile(), 'Provide --bin or TEXLINE_COMPANION_HARNESS');
const executable = path.resolve(bin);
const host = '127.0.0.1';
const sha = b => createHash('sha256').update(b).digest('hex');
const scratch = os.tmpdir();
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(scratch,'texline-native-')));
const root = path.join(base, '中文 + project'), dist = path.join(base,'dist');
const tex = path.join(root, 'paper.tex'), pdf = path.join(root, 'paper.pdf');
const source = [
  '\\documentclass{article}', '\\begin{document}', 'A native test paragraph with sufficient text for synchronization.',
  '\\section{Intro}\\label{sec:test}', 'Section~\\ref{sec:test}', '\\end{document}', '',
].join('\n');
const deadline = async (promise, label, ms=10000) => {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('timeout ' + label)), ms);
    })]);
  } finally { clearTimeout(timer); }
};
const credentials = randomBytes(24).toString('base64url');
let server, url, port, token;
const auth = () => ({Authorization:'Bearer ' + token});
const clients = new Set();

async function start(file, saved) {
  const child = spawn(executable, ['--root',root,'--host',host,'--port','0','--dist',dist,'--file',file,
    ...(saved ? ['--token',saved] : [])], {
    windowsHide:true, cwd:base, stdio:['pipe','pipe','inherit'], env:{...process.env, TMP:base,TEMP:base},
  });
  const exit = once(child,'exit');
  server = {child,exit};
  const reader = createInterface({input:child.stdout});
  const line = await deadline(Promise.race([
    once(reader,'line').then(([line]) => line),
    exit.then(([code]) => {throw Error('harness exited before ready ' + code);}),
  ]),'harness ready');
  reader.close();
  const ready = JSON.parse(line);
  assert.equal(ready.ready,true);
  assert.ok(Number.isSafeInteger(ready.port) && ready.port>0);
  assert.match(ready.token,/^[A-Za-z0-9_-]{32}$/);
  if (saved) assert.equal(ready.token,saved);
  ({token,port} = ready);
  url = 'http://' + host + ':' + port;
}

async function stop(eof=false) {
  const {child,exit} = server;
  child.stdin.end(eof ? '' : 'stop\n');
  assert.equal((await deadline(exit,'stop',8000))[0],0);
  server = null;
  const check = net.connect({host,port});
  await assert.rejects(deadline(once(check,'connect'),'listener closed',2000),{code:'ECONNREFUSED'});
  check.destroy();
  for (const socket of clients) socket.close();
  clients.clear();
}

async function connect(display=false) {
  const ws = new WebSocket(url.replace('http:', 'ws:') + '/ws?token=' + token);
  clients.add(ws);
  const events = [], pending = new Map(), waiters = new Set();
  let seq = 0;
  ws.onmessage = ({data}) => {
    const m = JSON.parse(data);
    if (m.id) {
      const callback = pending.get(m.id);
      pending.delete(m.id);
      callback?.(m);
    } else {
      events.push(m);
      for (const receive of waiters) receive(m);
    }
  };
  await deadline(new Promise((resolve,reject) => {ws.onopen = resolve; ws.onerror = reject;}),'ws');
  const rpc = (method,params={}) => deadline(new Promise((resolve,reject) => {
    const id = ++seq;
    pending.set(id, m => m.error ? reject(Error(m.error)) : resolve(m.result));
    ws.send(JSON.stringify({id,method,params}));
  }),method,method==='tex.compile'?90000:10000);
  const next = (event, test=()=>true) => deadline(new Promise(resolve => {
    const cb = m => { if (m.event===event && test(m.data)) { waiters.delete(cb); resolve(m.data); } };
    waiters.add(cb);
  }),event);
  const init = await rpc('app.init',{display});
  assert.equal(init.version,'2.0.1');
  assert.equal(init.role,display?'pdf':'editor');
  assert.equal(init.settings.windowLayoutMode,'single');
  assert.equal(init.workspaceRoot,root);
  return {rpc,next,init,events,ws};
}

function frame(code, text='', fin=true) {
  const data = Buffer.from(text), mask = randomBytes(4);
  assert.ok(data.length <= 125);
  for (let i=0;i<data.length;i++) data[i] ^= mask[i%4];
  return Buffer.concat([Buffer.from([(fin?128:0)|code,128|data.length]),mask,data]);
}

async function upgrade(status, test, {bearer=token, origin, route='/ws', omitKey=false}={}) {
  const socket = net.connect({host,port});
  socket.setTimeout(5000, () => socket.destroy(Error('raw ws timeout')));
  const reader = socket[Symbol.asyncIterator]();
  let buffer = Buffer.alloc(0);
  async function more() {
    const {value,done} = await reader.next();
    assert.ok(!done,'unexpected EOF');
    buffer = Buffer.concat([buffer,value]);
  }
  const take = async n => {
    while (buffer.length<n) await more();
    const slice = buffer.subarray(0,n);
    buffer = buffer.subarray(n);
    return slice;
  };
  const receive = async code => {
    const [a,b] = await take(2);
    assert.equal(a,128|code);
    assert.equal(b&128,0);
    return take(b===126 ? (await take(2)).readUInt16BE() : b);
  };
  try {
    await once(socket,'connect');
    const key = randomBytes(16).toString('base64');
    socket.write(['GET ' + route + ' HTTP/1.1','Host: '+host+':'+port,'Connection: Upgrade',
      'Upgrade: websocket','Sec-WebSocket-Version: 13',
      ...(omitKey ? [] : ['Sec-WebSocket-Key: '+key]),...(origin ? ['Origin: '+origin] : []),
      ...(bearer ? ['Authorization: Bearer '+bearer] : []),'',''].join('\r\n'));
    while (!buffer.includes('\r\n\r\n')) await more();
    const response = (await take(buffer.indexOf('\r\n\r\n')+4)).toString();
    assert.equal(Number(response.split(' ')[1]),status);
    if (status===101) {
      const accept = createHash('sha1').update(key+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      assert.ok(response.includes('Sec-WebSocket-Accept: '+accept));
      await test(socket,receive);
    }
  } finally { socket.destroy(); }
}

async function protocol() {
  const health = await fetch(url+'/api/health');
  assert.equal(health.status,200);
  assert.equal(health.headers.get('referrer-policy'),'no-referrer');
  assert.equal(health.headers.get('x-content-type-options'),'nosniff');
  assert.deepEqual(await health.json(),{ok:true,version:'2.0.1',platform:'win32'});
  assert.equal((await fetch(url+'/',{method:'OPTIONS'})).status,204);
  assert.equal(await (await fetch(url+'/')).text(),'native');
  assert.match((await fetch(url+'/app.js')).headers.get('content-type'),/javascript/);
  for (const rel of ['..%2Foutside.pdf','escape/outside.pdf']) {
    assert.ok([403,404].includes((await fetch(url+'/'+rel)).status));
  }
  assert.equal((await fetch(url+'/api/pdf?path=paper.pdf')).status,401);
  assert.equal((await fetch(url+'/api/review',{method:'POST'})).status,401);
  await upgrade(401,null,{bearer:''});
  await upgrade(403,null,{origin:'http://evil.example'});
  await upgrade(404,null,{route:'/private'});
  await upgrade(400,null,{omitKey:true});
  await upgrade(101,async (socket,receive) => {
    socket.write(Buffer.concat([frame(1,'{"id":7,',false),frame(9,'ping'),frame(0,'"method":"app.init"}')]));
    assert.equal((await receive(10)).toString(),'ping');
    assert.equal(JSON.parse(await receive(1)).result.initialFile,tex);
    socket.write(frame(8,Buffer.from([3,232])));
    assert.equal((await receive(8)).readUInt16BE(),1000);
  });
  for (const [bytes,code] of [
    [Buffer.from([0x81,0]),1002],[frame(0),1002],[frame(9,'x',false),1002],
    [Buffer.from([0x81,255,0,0,0,0,1,0,0,1]),1009],
    [Buffer.from([0x81,255,128,0,0,0,0,0,0,0]),1002],
    [Buffer.concat([frame(1,'',false), ...Array.from({length:4096},()=>frame(0,'',false))]),1009],
  ]) await upgrade(101,async (socket,receive) => {
    socket.write(bytes);
    assert.equal((await receive(8)).readUInt16BE(),code);
  });
  console.log('PASS HTTP, upgrade, authentication, origin, fragmentation, frame validation and limits');
}

async function workspace(a,b) {
  const {rpc,next,init} = a;
  assert.equal(init.initialFile,tex);
  await assert.rejects(rpc('ipad.control'),/Unsupported companion RPC: ipad.control/);
  assert.deepEqual(await rpc('git.run'),{ok:false,exitCode:1,stdout:'',stderr:'Remote Git is disabled'});
  for (const bad of ['../outside.pdf','paper.tex:extra','paper.tex.','paper.tex ','escape/outside.pdf','\\\\?\\'+tex,'\\\\.\\'+tex]) {
    await assert.rejects(rpc('file.stat',{path:bad}));
    await assert.rejects(rpc('file.write',{path:bad,content:'x'}));
  }
  await assert.rejects(rpc('file.delete',{path:root}));
  await assert.rejects(rpc('file.renameMove',{from:'.',to:'oops'}));
  const path1 = '子稿.tex';
  let w = await rpc('file.write',{path:path1,content:'中文',preserveBom:true,expectedSha256:'__ABSENT__'});
  assert.equal(w.sha256,sha('\ufeff中文'));
  const read = await rpc('file.read',{path:path1});
  assert.ok(read.hasBom && read.content==='中文' && read.sha256===w.sha256);
  for (const expectedSha256 of [undefined,'__ABSENT__','0'.repeat(64)]) {
    assert.ok((await rpc('file.write',{path:path1,content:'stale',expectedSha256})).conflict);
  }
  const writes = await Promise.all([a,b].map(({rpc},i) => rpc('file.write',{path:path1,content:String(i),expectedSha256:w.sha256})));
  assert.equal(writes.filter(x=>x.ok).length,1);
  assert.equal(writes.filter(x=>x.conflict).length,1);
  assert.deepEqual((await rpc('file.statMany',{paths:[path1,'missing','..']})).map(x=>x.exists),[true,false,false]);
  await assert.rejects(rpc('file.statMany',{paths:Array(97).fill(tex)}));
  assert.ok((await rpc('file.create',{path:'sub',isDir:true})).ok);
  assert.ok((await rpc('file.copy',{from:path1,to:'sub/test.tex'})).ok);
  assert.equal((await rpc('file.copy',{from:path1,to:'sub/test.tex'})).ok,false);
  assert.ok((await rpc('file.renameMove',{oldPath:'sub/test.tex',newPath:'sub/new.tex'})).ok);
  const trash = await rpc('file.delete',{path:'sub/new.tex'});
  assert.ok(trash.trashed && trash.archivedPath.startsWith(path.join(root,'.texline-companion','trash')+path.sep));
  assert.ok(fs.existsSync(trash.archivedPath));
  assert.ok((await rpc('project.listFiles')).some(e=>e.fullPath===tex));
  fs.writeFileSync(path.join(root,'fig.png'),'figure');
  assert.ok((await rpc('project.listFigures')).files.includes('fig.png'));
  fs.writeFileSync(path.join(root,'bad.txt'),Buffer.from([0xff]));
  await assert.rejects(rpc('file.read',{path:'bad.txt'}));
  const store = {relPath:'notes/test.json',data:{alpha:1},expectedSha256:'__ABSENT__'};
  assert.ok((await rpc('store.writeJson',store)).ok);
  assert.deepEqual((await b.rpc('store.readJson',store)).data,store.data);
  await assert.rejects(rpc('store.writeJson',store),/conflict/);
  await assert.rejects(rpc('store.writeJson',{relPath:'../paper.json'}));
  await rpc('file.watch',{path:tex});
  for (const atomic of [false,true]) {
    const changed = next('file.externalChanged');
    if (atomic) { fs.writeFileSync(tex+'.tmp',source); fs.renameSync(tex+'.tmp',tex); }
    else fs.appendFileSync(tex,'% updated');
    assert.equal((await changed).path,tex);
  }
  for (const folder of [root,path.join(root,'.texline-cache')]) {
    fs.mkdirSync(folder,{recursive:true});
    const aux = path.join(folder,'paper.aux');
    const changed = next('tex.auxUpdated',d=>d.auxTexts.join('').includes('native'));
    fs.writeFileSync(aux,'\\relax\n% native '+path.basename(folder));
    await changed;
    fs.unlinkSync(aux);
  }
  await rpc('file.watch',{path:''});
  console.log('PASS containment, UTF-8/BOM, exclusive create, concurrent revisions, store, trash and watches');
}

async function compile(a) {
  const found = (process.env.PATH || '').split(path.delimiter).some(dir=>fs.existsSync(path.join(dir,'pdflatex.exe')));
  if (!found) {
    console.log('SKIP pdflatex absent, testing HTTP with a PDF fixture');
    fs.writeFileSync(pdf,'%PDF-1.4\n% native transport\n%%EOF\n');
    return;
  }
  assert.ok(a.init.texTools.pdflatex);
  const result = await a.rpc('tex.compile',{filePath:tex,engine:'pdflatex',projectDir:root,writeBack:true,includeSynctex:true});
  assert.ok(result.started && result.ok && result.wroteBack,result.log);
  assert.equal(result.pdfPath,pdf);
  assert.ok(fs.statSync(path.join(root,'paper.synctex.gz')).size>0);
  for (const name of ['compile.state','compile.phase','compile.log','compile.done','tex.auxUpdated']) {
    assert.ok(a.events.some(e=>e.event===name),name);
  }
  assert.equal(a.events.filter(e=>e.event==='compile.state').at(-1).data.compiling,false);
  const aux = await a.rpc('tex.readAuxLabels',{rootPath:tex,pdfPath:pdf,docDir:root});
  assert.match(aux.auxTexts.join(''),/\\newlabel\{sec:test\}/);
  const pos = await a.rpc('synctex.forward',{texPath:tex,pdfPath:pdf,line:3,col:0});
  assert.ok(pos.ok && pos.page>0);
  const back = await a.rpc('synctex.inverse',{...pos,pdfPath:pdf,fallbackDocDir:root});
  assert.ok(back.ok && back.file===tex && back.line>0);
  console.log('PASS pdflatex, compile events, labels and SyncTeX round trip');
}

async function transport(a) {
  const bytes = fs.readFileSync(pdf);
  const display = await connect(true);
  const load = display.next('pdf.load');
  await a.rpc('display.present',{path:pdf});
  assert.equal((await load).pdfPath,pdf);
  const highlight = display.next('pdf.highlightSync');
  assert.equal((await a.rpc('display.forward',{path:pdf,page:1,x:4,y:5})).delivered,1);
  assert.equal((await highlight).page,1);
  const get = (file,range) => fetch(url+'/api/pdf?path='+encodeURIComponent(file),{headers:{...auth(),...(range?{Range:range}:{})}});
  const full = await get(pdf);
  assert.equal(full.status,200);
  assert.equal(full.headers.get('cache-control'),'no-store');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()),bytes);
  for (const [range,start,end] of [['bytes=0-15',0,16],['bytes=-10',bytes.length-10,bytes.length],['bytes=5-',5,bytes.length]]) {
    const r = await get(pdf,range);
    assert.equal(r.status,206);
    assert.equal(r.headers.get('content-range'),'bytes '+start+'-'+(end-1)+'/'+bytes.length);
    assert.deepEqual(Buffer.from(await r.arrayBuffer()),bytes.subarray(start,end));
  }
  assert.equal((await get(pdf,'bytes='+bytes.length+'-')).status,416);
  assert.equal((await get('../outside.pdf')).status,403);
  assert.equal((await get('escape/outside.pdf')).status,403);
  assert.equal((await get('missing.pdf')).status,404);
  const endpoint = '/api/review?path='+encodeURIComponent(pdf);
  const inbox = '/api/review/inbox?name='+encodeURIComponent('中 文+草稿.pdf');
  const reviews = path.join(root,'TeXline Reviews');
  const copy = Buffer.concat([bytes,Buffer.from('\n% annotations\n')]);
  const hash = sha(copy);
  const post = async (suffix, status, headers={}, body=copy) => {
    const r = await fetch(url+suffix,{method:'POST',headers:{...auth(),'content-type':'application/pdf',
      'x-texline-source':sha(bytes),'x-texline-content':sha(body),...headers},body});
    assert.equal(r.status,status,suffix);
    return r.ok ? r.json() : r.text();
  };
  assert.equal((await fetch(url+endpoint)).status,405);
  for (const suffix of [endpoint,inbox]) {
    await post(suffix,401,{Authorization:'Bearer invalid'});
    await post(suffix,415,{'content-type':'text/plain'});
    await post(suffix,413,{},Buffer.alloc(0));
    await post(suffix,400,{'x-texline-source':'wrong'});
    await post(suffix,400,{'x-texline-content':'0'.repeat(64)});
    await post(suffix,400,{},Buffer.from('%PDF-incomplete'));
    await post(suffix,400,{},Buffer.from('not PDF %%EOF'));
    await post(suffix,400,{},Buffer.concat([copy,Buffer.alloc(1025)]));
  }
  await post('/api/review?path=paper.tex',403);
  await post('/api/review?path=../outside.pdf',403);
  await post('/api/review/inbox?name=bad%2Fname',400);
  await post(inbox+'&path=escape%2Foutside.pdf',403);
  await post(endpoint,409,{'x-texline-source':'0'.repeat(64)});
  const receipt = await post(endpoint,201);
  assert.equal(receipt.sha256,hash);
  assert.deepEqual(fs.readFileSync(path.join(root,receipt.name)),copy);
  fs.symlinkSync(base,reviews,'junction');
  try { await post(inbox,403); } finally { fs.unlinkSync(reviews); }
  const saved = await post(inbox,201);
  assert.deepEqual(saved,{name:'中 文_草稿-review-'+hash.slice(0,20)+'.pdf',sha256:hash});
  assert.deepEqual(await post(inbox,200),saved);
  const file = path.join(reviews,saved.name);
  assert.deepEqual(fs.readFileSync(file),copy);
  fs.writeFileSync(file,'changed');
  await post(inbox,409);
  assert.deepEqual(fs.readFileSync(pdf),bytes);
  console.log('PASS displays, PDF ranges, reviews, inbox idempotence, conflicts and junction refusal');
}

try {
  fs.mkdirSync(root); fs.mkdirSync(dist);
  fs.writeFileSync(tex,source);
  fs.writeFileSync(path.join(base,'outside.pdf'),'private');
  fs.writeFileSync(path.join(dist,'index.html'),'native');
  fs.writeFileSync(path.join(dist,'app.js'),'export {}');
  for (const dir of [root,dist]) fs.symlinkSync(base,path.join(dir,'escape'),'junction');
  await start(tex,credentials);
  await protocol();
  const a = await connect(), b = await connect();
  await workspace(a,b);
  await compile(a);
  await transport(a);
  await a.rpc('pdf.watch',{path:pdf});
  const idle = net.connect({host,port});
  await once(idle,'connect');
  idle.on('error',()=>{});
  idle.write('GET /');
  await stop();
  idle.destroy();
  await start(pdf);
  assert.notEqual(token,credentials);
  const direct = await connect();
  assert.equal(direct.init.initialFile,'');
  assert.equal(direct.init.activePdfPath,pdf);
  await stop(true);
  console.log('PASS direct PDF, fresh token, stop and EOF with live clients, immediate refusal');
} finally {
  if (server) {
    server.child.kill();
    await server.exit.catch(()=>{});
  }
  for (const dir of [root,dist]) {
    const link = path.join(dir,'escape');
    if (fs.lstatSync(link,{throwIfNoEntry:false})?.isSymbolicLink()) fs.unlinkSync(link);
  }
  fs.rmSync(base,{recursive:true,force:true,maxRetries:4});
}
