// Does the V8 compiled-code cache survive different Cache-Control setups?
// Visit 1 runs a workload so hot functions reach TurboFan, then we wait for the cache write.
// Visit 2 reloads the page in the same profile and records v8.wasm.* trace events:
// v8.wasm.moduleCacheHit means the compiled code was taken from the cache.
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = fileURLToPath(new URL('./site/', import.meta.url));
// sql.js browser build (Emscripten glue uses WebAssembly.instantiateStreaming).
const SQLJS = fileURLToPath(new URL('../../node_modules/sql.js/dist/', import.meta.url));
for (const f of ['sql-wasm-browser.js', 'sql-wasm-browser.wasm']) copyFileSync(join(SQLJS, f), join(ROOT, f));
const PORT = 8790;
const RUNS = Number(process.env.RUNS || 3);
const WAIT_FOR_CACHE_MS = Number(process.env.WAIT_FOR_CACHE_MS || 8000);
const LAUNCH = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm' };

let wasmCache = 'immutable';
const counts = { 200: 0, 304: 0 };
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  let body;
  try { body = readFileSync(join(ROOT, path)); } catch { res.writeHead(404); return res.end(); }
  const headers = { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' };
  if (path.endsWith('.wasm')) {
    const etag = '"' + createHash('sha256').update(body).digest('hex').slice(0, 16) + '"';
    headers.ETag = etag;
    headers['Cache-Control'] = { immutable: 'public, max-age=31536000, immutable', 'no-cache': 'no-cache', 'no-store': 'no-store' }[wasmCache];
    if (wasmCache !== 'no-store' && req.headers['if-none-match'] === etag) {
      counts[304]++;
      res.writeHead(304, headers);
      return res.end();
    }
    counts[200]++;
  } else {
    headers['Cache-Control'] = 'no-store';
  }
  res.writeHead(200, headers);
  res.end(body);
});
await new Promise((r) => server.listen(PORT, '127.0.0.1', r));

async function visit(page, cdp) {
  const events = [];
  const onData = (e) => { for (const ev of e.value) if (ev.name && ev.name.startsWith('v8.wasm.')) events.push(ev.name); };
  cdp.on('Tracing.dataCollected', onData);
  await cdp.send('Tracing.start', { categories: 'disabled-by-default-devtools.timeline,devtools.timeline', transferMode: 'ReportEvents' });
  await page.goto(`http://127.0.0.1:${PORT}/index.html`);
  await page.waitForFunction(() => performance.getEntriesByName('work-done').length > 0, null, { timeout: 60000 });
  const t = await page.evaluate(() => {
    const m = (n) => performance.getEntriesByName(n)[0].startTime;
    return { init: m('init-done') - m('init-start'), work: m('work-done') - m('init-done') };
  });
  const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
  await cdp.send('Tracing.end');
  await done;
  cdp.off('Tracing.dataCollected', onData);
  return { ...t, events: [...new Set(events)].sort() };
}

const scenarios = [
  { name: 'immutable', cache: 'immutable', disableCacheOnSecondVisit: false },
  { name: 'no-cache (304)', cache: 'no-cache', disableCacheOnSecondVisit: false },
  { name: 'no-store', cache: 'no-store', disableCacheOnSecondVisit: false },
  { name: 'immutable + DevTools "Disable cache" on visit 2', cache: 'immutable', disableCacheOnSecondVisit: true },
];

console.log('| Scenario | Code cache hit on visit 2 | Init, ms (visit 1 → 2) | .wasm responses 200/304 |');
console.log('|---|---|---|---|');
for (const s of scenarios) {
  for (let i = 0; i < RUNS; i++) {
    wasmCache = s.cache;
    counts[200] = counts[304] = 0;
    const dir = mkdtempSync(join(tmpdir(), 'code-cache-'));
    const context = await chromium.launchPersistentContext(dir, LAUNCH);
    const page = context.pages()[0] || (await context.newPage());
    const cdp = await context.newCDPSession(page);
    await cdp.send('Network.enable');
    const v1 = await visit(page, cdp);
    await page.waitForTimeout(WAIT_FOR_CACHE_MS);
    await page.goto('about:blank');
    if (s.disableCacheOnSecondVisit) await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
    const v2 = await visit(page, cdp);
    const hit = v2.events.includes('v8.wasm.moduleCacheHit') && !v2.events.some((e) => e.startsWith('v8.wasm.moduleCacheInvalid'));
    console.log(`| ${s.name} | ${hit ? 'yes' : 'no'} | ${v1.init.toFixed(0)} → ${v2.init.toFixed(0)} | ${counts[200]}/${counts[304]} |`);
    await context.close();
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
  }
}
server.close();
