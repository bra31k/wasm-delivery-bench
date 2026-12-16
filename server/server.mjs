// A tiny static server for the synthetic site.
// .wasm: precompressed files (.br / .gz) picked by Accept-Encoding, no runtime compression.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../site/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm' };

// WASM_CACHE: "immutable" (default) or "no-store".
// HTML and JS are always no-store, so every run loads the same chain from the network.
export function startServer({ port = 8080, wasmCache = process.env.WASM_CACHE || 'immutable' } = {}) {
  const wasmCacheControl = wasmCache === 'no-store' ? 'no-store' : 'public, max-age=31536000, immutable';
  const server = createServer(async (req, res) => {
    try {
      const path = normalize(decodeURIComponent(new URL(req.url, 'http://x').pathname)).replace(/^\/+/, '');
      const file = join(ROOT, path || 'late.html');
      if (!file.startsWith(ROOT)) throw Object.assign(new Error('forbidden'), { code: 'ENOENT' });
      const ext = extname(file);
      const headers = { 'Content-Type': TYPES[ext] || 'application/octet-stream' };
      let body;
      if (ext === '.wasm') {
        const accept = req.headers['accept-encoding'] || '';
        const [suffix, encoding] = /\bbr\b/.test(accept) ? ['.br', 'br'] : /\bgzip\b/.test(accept) ? ['.gz', 'gzip'] : ['', null];
        body = await readFile(file + suffix);
        if (encoding) headers['Content-Encoding'] = encoding;
        headers['Vary'] = 'Accept-Encoding';
        headers['Cache-Control'] = wasmCacheControl;
      } else {
        await stat(file);
        body = await readFile(file);
        headers['Cache-Control'] = 'no-store';
      }
      headers['Content-Length'] = body.length;
      res.writeHead(200, headers);
      res.end(body);
    } catch (e) {
      res.writeHead(e.code === 'ENOENT' ? 404 : 500, { 'Content-Type': 'text/plain' });
      res.end(e.code === 'ENOENT' ? 'Not found' : 'Server error');
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8080);
  await startServer({ port });
  console.log(`http://127.0.0.1:${port}/late.html | /preload.html | /funnel.html`);
}
