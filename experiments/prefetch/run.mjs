// What happens to an unfinished <link rel="prefetch"> when the user navigates away early?
// The server limits bandwidth itself (no DevTools network emulation), so Chrome sees a slow network.
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('../../site/', import.meta.url));
const PORT = 8791;
const MBPS = Number(process.env.MBPS || 20);
const WAITS = (process.env.WAITS || '1000,2000,4000,6000').split(',').map(Number);
const LAUNCH = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let log = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, 'http://x').pathname.slice(1) || 'late.html';
  const isWasm = path.endsWith('.wasm');
  let body;
  try { body = readFileSync(join(ROOT, isWasm ? path + '.br' : path)); } catch { res.writeHead(404); return res.end(); }
  const headers = { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream', 'Content-Length': body.length };
  if (isWasm) Object.assign(headers, { 'Content-Encoding': 'br', Vary: 'Accept-Encoding', 'Cache-Control': 'public, max-age=31536000, immutable' });
  else headers['Cache-Control'] = 'no-store';
  res.writeHead(200, headers);
  if (!isWasm) return res.end(body);
  const entry = { purpose: req.headers['sec-purpose'] || '-', sent: 0, total: body.length, aborted: false };
  log.push(entry);
  res.on('close', () => { if (!res.writableFinished) entry.aborted = true; });
  const chunk = 64 * 1024;
  const delay = (chunk * 8) / (MBPS * 1e6) * 1000;
  for (let off = 0; off < body.length && !entry.aborted; off += chunk) {
    res.write(body.subarray(off, off + chunk));
    entry.sent = Math.min(off + chunk, body.length);
    await sleep(delay);
  }
  res.end();
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

console.log(`Server-side bandwidth limit: ${MBPS} Mbit/s, module ${(readFileSync(join(ROOT, 'module.wasm.br')).length / 1e6).toFixed(2)} MB (Brotli)`);
console.log('| Time on the funnel page | Module from cache on the next page | Module ready, ms after navigation | Server: .wasm responses (purpose, bytes sent) |');
console.log('|---|---|---|---|');
for (const wait of WAITS) {
  log = [];
  const dir = mkdtempSync(join(tmpdir(), 'prefetch-'));
  const context = await chromium.launchPersistentContext(dir, LAUNCH);
  const page = context.pages()[0] || (await context.newPage());
  await page.goto(`http://127.0.0.1:${PORT}/funnel.html`);
  await page.waitForTimeout(wait);
  await page.click('#next');
  await page.waitForFunction(() => performance.getEntriesByName('wasm-compiled').length > 0, null, { timeout: 120000 });
  const r = await page.evaluate(() => {
    const w = performance.getEntriesByType('resource').find((x) => x.name.endsWith('module.wasm'));
    return { transfer: w.transferSize, ready: performance.getEntriesByName('wasm-compiled')[0].startTime };
  });
  await page.waitForTimeout(500);
  const served = log.map((e) => `${e.purpose === 'prefetch' ? 'prefetch' : 'fetch'} ${(e.sent / 1e6).toFixed(2)}/${(e.total / 1e6).toFixed(2)} MB${e.aborted ? ' (aborted)' : ''}`).join('; ');
  console.log(`| ${wait / 1000} s | ${r.transfer === 0 ? 'yes' : 'no'} | ${r.ready.toFixed(0)} | ${served} |`);
  await context.close();
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
server.close();
