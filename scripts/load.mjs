// Loads the synthetic site in Chromium with network throttling and collects Resource Timing.
// Scenarios: late discovery, preload, early fetch(), prefetch on a previous page, repeat visit.
// SCENARIOS=late,early runs only the listed ones.
import { writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startServer } from '../server/server.mjs';
import { waterfallSvg } from './waterfall.mjs';

const RUNS = Number(process.env.RUNS || 5);
const PORT = Number(process.env.PORT || 8765);
const NETWORK = {
  latency: Number(process.env.LATENCY_MS || 40),
  downloadThroughput: (Number(process.env.DOWN_MBPS || 20) * 1e6) / 8,
  uploadThroughput: (Number(process.env.UP_MBPS || 5) * 1e6) / 8,
};
const BASE = `http://127.0.0.1:${PORT}`;
const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

// A persistent profile per run: a fresh, empty disk cache that is large enough for big modules
// (incognito-like contexts use a small in-memory cache and may not store a multi-MB module).
const profiles = [];
const LAUNCH = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {};
async function newPage() {
  const dir = mkdtempSync(join(tmpdir(), 'wasm-bench-'));
  const context = await chromium.launchPersistentContext(dir, LAUNCH);
  profiles.push(dir);
  const page = context.pages()[0] || (await context.newPage());
  const cdp = await context.newCDPSession(page);
  await cdp.send('Network.enable');
  await cdp.send('Network.emulateNetworkConditions', { offline: false, ...NETWORK });
  const wasm = { requests: 0, fromCache: 0 };
  cdp.on('Network.requestWillBeSent', (e) => { if (e.request.url.endsWith('.wasm')) wasm.requests++; });
  cdp.on('Network.responseReceived', (e) => {
    if (e.response.url.endsWith('.wasm') && (e.response.fromDiskCache || e.response.fromPrefetchCache)) wasm.fromCache++;
  });
  return { context, page, wasm };
}

async function collect(page) {
  await page.waitForFunction(() => performance.getEntriesByName('wasm-compiled').length > 0, null, { timeout: 120000 });
  return page.evaluate(() => {
    const nav = performance.getEntriesByType('navigation')[0];
    const pick = (r) => ({
      name: r.name.split('/').pop(),
      start: r.startTime,
      requestStart: r.requestStart,
      responseStart: r.responseStart,
      end: r.responseEnd,
      transferSize: r.transferSize,
      encodedBodySize: r.encodedBodySize,
      decodedBodySize: r.decodedBodySize,
    });
    return {
      page: location.pathname.split('/').pop(),
      nav: { name: location.pathname.split('/').pop(), start: 0, requestStart: nav.requestStart, responseStart: nav.responseStart, end: nav.responseEnd },
      resources: performance.getEntriesByType('resource').map(pick),
      marks: Object.fromEntries(performance.getEntriesByType('mark').map((m) => [m.name, m.startTime])),
    };
  });
}

const scenarios = {
  // The module is requested only after app.js → glue.js.
  late: async () => {
    const { context, page, wasm } = await newPage();
    await page.goto(`${BASE}/late.html`);
    const data = await collect(page);
    await context.close();
    return { ...data, wasm };
  },
  // <link rel="preload" as="fetch" crossorigin> on the page with the module.
  preload: async () => {
    const { context, page, wasm } = await newPage();
    await page.goto(`${BASE}/preload.html`);
    const data = await collect(page);
    await context.close();
    return { ...data, wasm };
  },
  // fetch() in <head>, the Response is passed to compileStreaming (no preload).
  early: async () => {
    const { context, page, wasm } = await newPage();
    await page.goto(`${BASE}/early.html`);
    const data = await collect(page);
    await context.close();
    return { ...data, wasm };
  },
  // <link rel="prefetch"> on a previous page, then the user opens the page with the module.
  prefetch: async () => {
    const { context, page, wasm } = await newPage();
    await page.goto(`${BASE}/funnel.html`);
    await page.waitForTimeout(Number(process.env.FUNNEL_WAIT_MS || 6000));
    await page.click('#next');
    const data = await collect(page);
    await context.close();
    return { ...data, wasm };
  },
  // Second visit to the same page with a warm HTTP cache.
  repeat: async () => {
    const { context, page, wasm } = await newPage();
    await page.goto(`${BASE}/late.html`);
    await collect(page);
    await page.goto('about:blank');
    await page.goto(`${BASE}/late.html`);
    const data = await collect(page);
    await context.close();
    return { ...data, wasm };
  },
};

const server = await startServer({ port: PORT });
const probe = await chromium.launch(LAUNCH);
const browserVersion = probe.version();
await probe.close();
const results = { date: new Date().toISOString(), browser: browserVersion, network: NETWORK, runs: RUNS, scenarios: {} };

console.log(`Chromium ${browserVersion}, latency ${NETWORK.latency} ms, ${process.env.DOWN_MBPS || 20} Mbit/s down, ${RUNS} runs per scenario`);
console.log('| Scenario | Module request starts, ms | Module downloaded, ms | Module compiled, ms | Module bytes over the network | Requests for .wasm in the scenario |');
console.log('|---|---|---|---|---|---|');
mkdirSync('results', { recursive: true });
const ONLY = process.env.SCENARIOS ? process.env.SCENARIOS.split(',') : null;
for (const [name, run] of Object.entries(scenarios).filter(([n]) => !ONLY || ONLY.includes(n))) {
  const runs = [];
  for (let i = 0; i < RUNS; i++) runs.push(await run());
  const mod = (r) => r.resources.find((x) => x.name === 'module.wasm');
  const summary = {
    moduleStart: median(runs.map((r) => mod(r).start)),
    moduleEnd: median(runs.map((r) => mod(r).end)),
    compiled: median(runs.map((r) => r.marks['wasm-compiled'])),
    transferSize: median(runs.map((r) => mod(r).transferSize)),
    wasmRequests: runs.map((r) => r.wasm.requests),
  };
  results.scenarios[name] = { summary, runs };
  console.log(
    `| ${name} | ${summary.moduleStart.toFixed(0)} | ${summary.moduleEnd.toFixed(0)} | ${summary.compiled.toFixed(0)} | ${(summary.transferSize / 1e6).toFixed(2)} MB | ${summary.wasmRequests.join(', ')} |`,
  );
  const medianRun = [...runs].sort((a, b) => a.marks['wasm-compiled'] - b.marks['wasm-compiled'])[Math.floor(runs.length / 2)];
  writeFileSync(`results/waterfall-${name}.svg`, waterfallSvg(medianRun, `${name}: median of ${RUNS} runs`));
}
writeFileSync(ONLY ? `results/load-${ONLY.join('-')}.json` : 'results/load.json', JSON.stringify(results, null, 2));
server.close();
for (const dir of profiles) {
  try { rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); } catch {}
}
