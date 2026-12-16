import http from 'node:http';
import { mkdir, readFile, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createServer as createPipe } from 'node:net';
import { once } from 'node:events';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { handleApi, recoverWorkspaceTransactions } from './backend/api.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
let workspaceLock;
if (process.platform === 'win32') {
  const dataRoot = path.resolve(process.env.LUMA_DATA_DIR || path.join(root, 'data'));
  await mkdir(dataRoot, { recursive: true });
  const canonical = (await realpath(dataRoot)).toLowerCase();
  const identity = createHash('sha256').update(canonical).digest('hex');
  workspaceLock = createPipe(socket => socket.destroy());
  workspaceLock.listen(`\\\\.\\pipe\\lamastudio-${identity}`);
  try { await once(workspaceLock, 'listening'); }
  catch (error) {
    console.error(error.code === 'EADDRINUSE' ? 'Another LamaStudio process already owns this data directory.' : error.message);
    process.exit(1);
  }
  workspaceLock.unref();
}
await recoverWorkspaceTransactions();
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };
const server = http.createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (await handleApi(request, response, url)) return;
    const pathname = decodeURIComponent(url.pathname);
    if (!['/', '/index.html', '/render.html'].includes(pathname) && !pathname.startsWith('/src/')) { response.writeHead(404).end('Not found'); return; }
    const filename = path.resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
    if (!filename.startsWith(root + path.sep)) {
      response.writeHead(403).end();
      return;
    }
    const data = await readFile(filename);
    response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filename)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    response.end(data);
  } catch {
    response.writeHead(404).end('Not found');
  }
});
const port = Number(process.env.PORT) || 4173;
server.listen(port, '127.0.0.1', () => {
  console.log(`Minh Âm Studio: http://127.0.0.1:${port}`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const browser = spawn('cmd.exe', ['/c', 'start', '', `http://127.0.0.1:${port}`], { windowsHide: true });
    browser.on('error', error => console.error('Mo trinh duyet thu cong: ' + error.message));
  }
});
server.on('error', error => { console.error(error.message); process.exitCode = 1; });
