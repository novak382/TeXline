import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

export async function test(host, port, token, file) {
  const root = path.dirname(file), pdf = file.replace(/\.tex$/, '.pdf');
  const mark = name => fs.writeFileSync(path.join(root, name), 'ok');
  if (fs.existsSync(path.join(root, 'inverse'))) return;
  if (!fs.existsSync(pdf)) {
    for (let i=0; i<400 && !fs.existsSync(path.join(root, 'scanned')); ++i)
      await new Promise(resolve => setTimeout(resolve, 50));
    assert.ok(fs.existsSync(path.join(root, 'scanned')));
  }
  const ws = new WebSocket('ws://' + host + ':' + port + '/ws?token=' + token);
  const pending = new Map();
  let next = 1, refresh = 0;
  ws.onmessage = e => {
    const m = JSON.parse(e.data);
    if (m.id) pending.get(m.id)?.(m);
    if (m.event === 'pdf.externalChanged') mark('refresh' + ++refresh);
    if (m.event === 'editor.inverseSync' && m.data.file === file && m.data.line > 0) mark('inverse');
  };
  const rpc = (method, params) => new Promise((resolve, reject) => {
    const id = next++;
    pending.set(id, m => { pending.delete(id); if (m.error) reject(Error(m.error)); else resolve(m.result); });
    ws.send(JSON.stringify({id,method,params}));
  });
  await new Promise(r => { ws.onopen = r; });
  assert.equal((await rpc('app.init', {})).initialFile, file);
  if (!fs.existsSync(pdf)) {
    const locked = path.join(root, 'locked.tex');
    const old = await rpc('file.read',{path:locked});
    await assert.rejects(rpc('file.write',{path:locked, content:'overwritten', expectedSha256:old.sha256}));
    assert.equal(fs.readFileSync(locked,'utf8'), 'locked');
    mark('lockProtected');
    await rpc('pdf.watch', {path:pdf});
    mark('watching');
    return;
  }
  const doc = await rpc('file.read', {path:file});
  assert.ok((await rpc('file.write', {path:file,content:doc.content.replace('Windows','iPad'),expectedSha256:doc.sha256})).ok);
  const build = await rpc('tex.compile', {filePath:file,projectDir:root,engine:'pdflatex',writeBack:true,includeSynctex:true});
  assert.ok(build.ok);
  const pos = await rpc('synctex.forward', {texPath:file,pdfPath:pdf,line:3,col:0});
  assert.ok(pos.ok);
  const bytes = fs.readFileSync(pdf);
  const copy = Buffer.concat([bytes, Buffer.from('\n% mock review transport\n')]);
  const content = createHash('sha256').update(copy).digest('hex');
  const digest = createHash('sha256').update(bytes).digest('hex');
  for (const suffix of ['?path=' + encodeURIComponent(pdf), '/inbox?name=local.pdf']) {
    const result = await fetch('http://' + host + ':' + port + '/api/review' + suffix, {
      method:'POST',headers:{Authorization:'Bearer ' + token,'Content-Type':'application/pdf',
        'X-TeXline-Source':digest,'X-TeXline-Content':content},body:copy});
    assert.equal(result.status,201);
    const receipt = await result.json();
    assert.equal(receipt.sha256,content);
    const folder = suffix.startsWith('/inbox') ? path.join(root, 'TeXline Reviews') : root;
    assert.deepEqual(fs.readFileSync(path.join(folder, receipt.name)),copy);
  }
  assert.deepEqual(fs.readFileSync(pdf),bytes);
  mark('uploaded');
  assert.equal((await rpc('display.forward',{path:pdf,...pos})).delivered,1);
}

if (import.meta.main) {
  const pair = new URL(fs.readFileSync(0, 'utf8')).searchParams;
  assert.equal(pair.get('host'), '127.0.0.1');
  assert.equal(pair.get('port'), '17921');
  await test(pair.get('host'), Number(pair.get('port')), pair.get('token'), process.argv[2]);
}
