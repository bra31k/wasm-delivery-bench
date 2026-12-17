// Does <link rel="prefetch"> on a previous page affect the V8 compiled-code cache?
// Round 1: funnel page with prefetch → page with the module, workload, wait for the cache write.
// Round 2: the same path again; v8.wasm.* trace events are recorded on the page with the module.
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const SITE = fileURLToPath(new URL('../code-cache/site/', import.meta.url));
const SQLJS = fileURLToPath(new URL('../../node_modules/sql.js/dist/', import.meta.url));
for (const f of ['sql-wasm-browser.js', 'sql-wasm-browser.wasm']) copyFileSync(join(SQLJS, f), join(SITE, f));
const RUNS = Number(process.env.RUNS || 3);
const LAUNCH = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const PORT = 8792;
let link = '';
let wasmRequests = 0;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  if (path === 'funnel.html') {
    res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
    return res.end(`<!doctype html><html><head><meta charset="utf-8"><link rel="icon" href="data:,">${link}</head><body>Funnel</body></html>`);
  }
  let body; try { body = readFileSync(join(SITE, path)); } catch { res.writeHead(404); return res.end(); }
  const wasm = path.endsWith('.wasm');
  if (wasm) wasmRequests++;
  res.writeHead(200, {
    'Content-Type': wasm ? 'application/wasm' : path.endsWith('.js') ? 'text/javascript' : 'text/html',
    'Cache-Control': wasm ? 'public, max-age=31536000, immutable' : 'no-store',
  });
  res.end(body);
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

async function funnelThenModule(page, cdp, trace) {
  await page.goto(`http://127.0.0.1:${PORT}/funnel.html`);
  await page.waitForTimeout(3000);
  const ev = [];
  const on = (e) => { for (const x of e.value) if (x.name?.startsWith('v8.wasm.')) ev.push(x.name); };
  if (trace) { cdp.on('Tracing.dataCollected', on); await cdp.send('Tracing.start', { categories: 'disabled-by-default-devtools.timeline,devtools.timeline', transferMode: 'ReportEvents' }); }
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => performance.getEntriesByName('work-done').length > 0, null, { timeout: 60000 });
  if (trace) { const d = new Promise((r) => cdp.once('Tracing.tracingComplete', r)); await cdp.send('Tracing.end'); await d; cdp.off('Tracing.dataCollected', on); }
  return ev;
}

const variants = {
  'no prefetch': '',
  prefetch: '<link rel="prefetch" href="./sql-wasm-browser.wasm" crossorigin>',
};
console.log('| Funnel page | Code cache hit on the second visit | .wasm requests to server |');
console.log('|---|---|---|');
for (const [name, l] of Object.entries(variants)) {
  for (let i = 0; i < RUNS; i++) {
    link = l; wasmRequests = 0;
    const dir = mkdtempSync(join(tmpdir(), 'prefetch-cc-'));
    const context = await chromium.launchPersistentContext(dir, LAUNCH);
    const page = context.pages()[0];
    const cdp = await context.newCDPSession(page);
    await funnelThenModule(page, cdp, false);
    await page.waitForTimeout(8000);
    const ev = await funnelThenModule(page, cdp, true);
    console.log(`| ${name} | ${ev.includes('v8.wasm.moduleCacheHit') ? 'yes' : 'no'} | ${wasmRequests} |`);
    await context.close();
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
  }
}
server.close();
