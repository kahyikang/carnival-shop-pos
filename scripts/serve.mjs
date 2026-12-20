import {createServer} from 'node:http';
import {readFile, realpath} from 'node:fs/promises';
import {extname, isAbsolute, relative, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';

const docs = fileURLToPath(new URL('../docs/', import.meta.url));
const types = {'.jpg':'image/jpeg','.png':'image/png','.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8'};
const outside = path => path === '..' || path.startsWith('../') || path.startsWith('..\\') || isAbsolute(path);

export function createPreviewServer({demo = false} = {}) {
  return createServer(async (request, response) => {
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'no-store');
    if (!['GET', 'HEAD'].includes(request.method)) {
      response.writeHead(405, {'Allow':'GET, HEAD'}).end();
      return;
    }
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (demo && pathname === '/config.js') {
      const body = 'window.POS_CONFIG = { localDemo: true };\n';
      response.writeHead(200, {'Content-Type':types['.js'], 'Content-Length':Buffer.byteLength(body)});
      response.end(request.method === 'HEAD' ? undefined : body);
      return;
    }
    try {
      const root = await realpath(docs);
      const candidate = resolve(root, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (outside(relative(root, candidate))) throw new Error('Outside preview');
      const file = await realpath(candidate);
      if (outside(relative(root, file))) throw new Error('Outside preview');
      const body = await readFile(file);
      response.writeHead(200, {'Content-Type':types[extname(file)] || 'application/octet-stream', 'Content-Length':body.length});
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch {
      response.writeHead(404).end();
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const demo = process.argv.includes('--demo');
  const server = createPreviewServer({demo});
  server.on('error', error => {
    console.error('Preview could not start: ' + error.message);
    process.exitCode = 1;
  });
  server.listen(8000, '127.0.0.1', () => console.log('Carnival Shop '+(demo?'DEMO':'configured')+' preview: http://127.0.0.1:8000 (Ctrl+C to stop)'));
}
