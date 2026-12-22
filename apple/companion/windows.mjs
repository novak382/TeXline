// Private JSON-lines channel to the owning desktop window. Never print diagnostics
// or pairing data on a console. Closing the pipe ends the session.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createCompanionServer } from './server.mjs';

if (process.stdout.isTTY || process.stdin.isTTY) process.exit(1);
const send = data => process.stdout.write(JSON.stringify(data) + '\n');
let server;
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
const local = ip => ip === '127.0.0.1' ||
  (/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.)/.test(ip) &&
    Object.values(os.networkInterfaces()).flat().some(net => net?.address === ip && !net.internal));

async function start({ host, file, display, remember, token: saved }) {
  if (Number(process.versions.node.split('.')[0]) < 24) throw Error('node');
  if (!local(host)) throw Error('network');
  if (!path.isAbsolute(file) || !/\.(tex|pdf)$/i.test(file) || !fs.lstatSync(file).isFile()) throw Error('file');
  const root = fs.realpathSync(path.dirname(file));
  if (root === path.parse(root).root || root.toLowerCase() !== path.dirname(file).toLowerCase()) throw Error('folder');
  const onDisplay = display ? (event, data) => {
    if (event === 'pdf.load') send({ event, pdfPath: data.pdfPath, title: data.title });
    if (event === 'pdf.highlightSync') {
      const { page, x, y, w = 0, h = 0 } = data;
      if (Number.isInteger(page) && page > 0 && [x,y,w,h].every(Number.isFinite))
        send({ event, page, x, y, w, h });
    }
    if (event === 'compile.state' && typeof data?.compiling === 'boolean') {
      send({
        event,
        compiling: data.compiling,
        ...(typeof data.phase === 'string' ? { phase: data.phase } : {}),
        ...(typeof data.stage === 'string' ? { stage: data.stage } : {}),
        ...(typeof data.engine === 'string' ? { engine: data.engine } : {}),
      });
    }
    if (event === 'compile.phase' && typeof data?.phase === 'string') {
      send({
        event,
        compiling: Boolean(data.compiling),
        phase: data.phase,
        rawPhase: typeof data.rawPhase === 'string' ? data.rawPhase : '',
        pass: Number.isInteger(data.pass) ? data.pass : 0,
        tool: typeof data.tool === 'string' ? data.tool : '',
        engine: typeof data.engine === 'string' ? data.engine : '',
      });
    }
  } : undefined;
  if (saved !== undefined && !/^[A-Za-z0-9_-]{32}$/.test(saved)) throw Error('failed');
  server = createCompanionServer({
    token: saved, remember,
    distDir: process.platform === 'darwin' ? path.resolve(import.meta.dirname, '../dist') : undefined,
    root, host, port: 17921, initialFile: file, onDisplay,
    onConnections: count => send({ event: 'clients', count }),
    onReview: (name, inbox) => send({ event: 'review', name, inbox }),
  });
  const { port, token } = await server.start();
  send({ event: 'ready', port, uri: 'texline://pair?host=' + host + '&port=' + port + '&token=' + token + '&tls=0' });
}

try {
  for await (const line of input) {
    const msg = JSON.parse(line);
    if (!server && msg.op === 'start') await start(msg);
    else if (server && msg.op === 'inverse') {
      void server.inverse(msg).catch(() => false).then(ok => { if (!ok) send({ event: 'miss' }); });
    }
  }
  if (server) await server.stop();
} catch (err) {
  const code = err.code === 'EADDRINUSE' ? 'port' : ['node', 'network', 'folder', 'file'].includes(err.message) ? err.message : 'failed';
  send({ event: 'error', code });
  input.close();
  process.stdin.destroy();
  process.exitCode = 1;
}
