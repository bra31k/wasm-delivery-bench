// Ways to start the .wasm request early without <link rel="preload">, and whether the code cache still works.
// early fetch: fetch() in <head>, the Response is handed to instantiateStreaming via Emscripten's Module.instantiateWasm.
// early compile: compileStreaming() in <head>, the compiled Module is instantiated later.
// Link header preload: the same preload as an HTTP Link header (for comparison).
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { chromium } from 'playwright';
const SITE = fileURLToPath(new URL('../code-cache/site/', import.meta.url));
const SQLJS = fileURLToPath(new URL('../../node_modules/sql.js/dist/', import.meta.url));
for (const f of ['sql-wasm-browser.js', 'sql-wasm-browser.wasm']) copyFileSync(join(SQLJS, f), join(SITE, f));
const RUNS = Number(process.env.RUNS || 3);
const LAUNCH = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const html0 = readFileSync(SITE + 'index.html', 'utf8');
const W = './sql-wasm-browser.wasm';
const V = {
  baseline: { head: '', cfg: '' },
  'early fetch': { head: `<script>window.__wasm = fetch('${W}', { credentials: 'same-origin' });</script>`,
    cfg: `instantiateWasm(imports, done) { WebAssembly.instantiateStreaming(window.__wasm, imports).then((r) => done(r.instance, r.module)); return {}; },` },
  'early compile': { head: `<script>window.__mod = WebAssembly.compileStreaming(fetch('${W}', { credentials: 'same-origin' }));</script>`,
    cfg: `instantiateWasm(imports, done) { window.__mod.then((m) => WebAssembly.instantiate(m, imports).then((i) => done(i, m))); return {}; },` },
  'Link header preload': { head: '', cfg: '', link: true },
};
let variant = 'baseline', wasmReq = 0;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  if (path === 'index.html') {
    const v = V[variant];
    const body = html0.replace('<link rel="icon"', v.head + '\n<link rel="icon"').replace("initSqlJs({ locateFile", `initSqlJs({ ${v.cfg} locateFile`);
    const h = { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' };
    if (v.link) h.Link = `<${W.slice(1)}>; rel=preload; as=fetch; crossorigin`;
    res.writeHead(200, h); return res.end(body);
  }
  let body; try { body = readFileSync(join(SITE, path)); } catch { res.writeHead(404); return res.end(); }
  if (path.endsWith('.wasm')) wasmReq++;
  res.writeHead(200, { 'Content-Type': path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript', 'Cache-Control': 'public, max-age=31536000, immutable' });
  res.end(body);
});
await new Promise((r) => server.listen(8811, '127.0.0.1', r));
async function visit(page, cdp) {
  const ev = []; const on = (e) => { for (const x of e.value) if (x.name?.startsWith('v8.wasm.')) ev.push(x.name.slice(8)); };
  cdp.on('Tracing.dataCollected', on);
  await cdp.send('Tracing.start', { categories: 'disabled-by-default-devtools.timeline,devtools.timeline', transferMode: 'ReportEvents' });
  await page.goto('http://127.0.0.1:8811/index.html');
  await page.waitForFunction(() => performance.getEntriesByName('work-done').length > 0, null, { timeout: 60000 });
  const t = await page.evaluate(() => { const w = performance.getEntriesByType('resource').find((r) => r.name.endsWith('.wasm')); return w ? Math.round(w.startTime) : -1; });
  const d = new Promise((r) => cdp.once('Tracing.tracingComplete', r)); await cdp.send('Tracing.end'); await d; cdp.off('Tracing.dataCollected', on);
  return { ev: [...new Set(ev)], t };
}
for (const name of Object.keys(V).filter((n) => !process.env.ONLY || n === process.env.ONLY)) for (let i = 0; i < RUNS; i++) {
  variant = name; wasmReq = 0;
  const dir = mkdtempSync(join(tmpdir(), 'early-'));
  const ctx = await chromium.launchPersistentContext(dir, LAUNCH);
  const page = ctx.pages()[0]; const cdp = await ctx.newCDPSession(page);
  const v1 = await visit(page, cdp); await page.waitForTimeout(8000); await page.goto('about:blank');
  const v2 = await visit(page, cdp);
  console.log(`${name} | hit: ${v2.ev.includes('moduleCacheHit') ? 'yes' : 'no'} | wasm request start v1 ${v1.t} ms | server wasm requests ${wasmReq}`);
  await ctx.close(); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
server.close();
