// Does <link rel="preload"> for the .wasm affect the V8 compiled-code cache?
// Same page and workload as ../code-cache; the preload link is injected per visit.
// Visit 1 runs the workload, then we wait for the cache write; visit 2 records v8.wasm.* trace events.
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync, copyFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const SITE = fileURLToPath(new URL('../code-cache/site/', import.meta.url));
const SQLJS = fileURLToPath(new URL('../../node_modules/sql.js/dist/', import.meta.url));
for (const f of ['sql-wasm-browser.js', 'sql-wasm-browser.wasm']) copyFileSync(join(SQLJS, f), join(SITE, f));
const PORT = 8791;
const RUNS = Number(process.env.RUNS || 3);
const WAIT_FOR_CACHE_MS = Number(process.env.WAIT_FOR_CACHE_MS || 8000);
const LAUNCH = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const LINKS = {
  none: '',
  preload: '<link rel="preload" href="./sql-wasm-browser.wasm" as="fetch" crossorigin>',
  'preload (no crossorigin)': '<link rel="preload" href="./sql-wasm-browser.wasm" as="fetch">',
};

let link = '';
let wasm200 = 0;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
  let body;
  try { body = readFileSync(join(SITE, path)); } catch { res.writeHead(404); return res.end(); }
  const headers = { 'Content-Type': TYPES[extname(path)] || 'application/octet-stream' };
  if (path.endsWith('.wasm')) { headers['Cache-Control'] = 'public, max-age=31536000, immutable'; wasm200++; }
  else headers['Cache-Control'] = 'no-store';
  if (path === 'index.html') body = body.toString().replace('<link rel="icon"', link + '\n    <link rel="icon"');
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
  const done = new Promise((r) => cdp.once('Tracing.tracingComplete', r));
  await cdp.send('Tracing.end');
  await done;
  cdp.off('Tracing.dataCollected', onData);
  return [...new Set(events)].sort();
}

const ONLY = process.env.ONLY;
const scenarios = [
  ['none', 'none'],
  ['preload', 'preload'],
  ['preload', 'none'],
  ['none', 'preload'],
  ['preload (no crossorigin)', 'preload (no crossorigin)'],
];

console.log('| Visit 1 | Visit 2 | Code cache hit on visit 2 | v8.wasm events on visit 2 | .wasm requests to server |');
console.log('|---|---|---|---|---|');
for (const [l1, l2] of scenarios.filter(([a, b]) => !ONLY || ONLY === a + '|' + b)) {
  for (let i = 0; i < RUNS; i++) {
    wasm200 = 0;
    const dir = mkdtempSync(join(tmpdir(), 'preload-cc-'));
    const context = await chromium.launchPersistentContext(dir, LAUNCH);
    const page = context.pages()[0] || (await context.newPage());
    const cdp = await context.newCDPSession(page);
    link = LINKS[l1];
    await visit(page, cdp);
    await page.waitForTimeout(WAIT_FOR_CACHE_MS);
    await page.goto('about:blank');
    link = LINKS[l2];
    const ev = await visit(page, cdp);
    const hit = ev.includes('v8.wasm.moduleCacheHit') && !ev.some((e) => e.startsWith('v8.wasm.moduleCacheInvalid'));
    console.log(`| ${l1} | ${l2} | ${hit ? 'yes' : 'no'} | ${ev.map((e) => e.slice(8)).join(', ')} | ${wasm200} |`);
    await context.close();
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
  }
}
server.close();
