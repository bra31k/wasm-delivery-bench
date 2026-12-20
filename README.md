# wasm-delivery-bench

Benchmarks for delivering a WebAssembly module: size, compression, caching and load order.

Module: `@ffmpeg/core@0.12.10`. The page is synthetic.

## Run

Node.js 22.15+.

```bash
npm install
npx playwright install chromium   # or set CHROME_PATH
npm run bench
```

| Script | Measures |
|---|---|
| `bench:sections` | Code, data and function-name sections of the `.wasm` |
| `bench:compress` | gzip, Brotli, zstd: size, compression and decompression time |
| `bench:load` | Load order in Chromium: no preload, preload, early `fetch()`, prefetch on a previous page, repeat visit (`SCENARIOS=` to pick) |
| `serve` | Serves the page at `http://127.0.0.1:8080` for DevTools |

Results go to `results/`.

## Setup

```
late.html → app.js (~400 KB, ~150 ms of work) → import('./glue.js') → compileStreaming(fetch('module.wasm'))
```

- `preload.html`: same page with `<link rel="preload" as="fetch" crossorigin>`.
- `early.html`: same page with `fetch()` in `<head>`; `glue.js` passes that Response to `compileStreaming`.
- `funnel.html`: previous page with `<link rel="prefetch">`, waits 6 s, then opens `late.html`.
- Server: precompressed `.br` (Brotli 11) and `.gz` (gzip -9) picked by `Accept-Encoding`, `Content-Type: application/wasm`, `Vary: Accept-Encoding`, `Cache-Control: public, max-age=31536000, immutable`. HTML and JS are `no-store`.
- Network: Chromium emulation, 40 ms latency, 20 Mbit/s down. 5 runs per scenario, median. Fresh browser profile per run.

## Results

16 Dec 2026, cloud VM with 2 vCPUs, Node.js 22.23, headless Chromium 158.

Compression, 32.23 MB raw:

| Codec | Size, MB | % of raw | Compress, s | Decompress, ms |
|---|---|---|---|---|
| gzip -9 | 10.26 | 31.8% | 0.8 | 77 |
| Brotli 6 | 8.50 | 26.4% | 1.2 | 79 |
| Brotli 11 | 7.28 | 22.6% | 71.3 | 107 |
| zstd 19 | 7.81 | 24.2% | 14.5 | 58 |

Brotli levels on the ffmpeg module (`npm run bench:brotli-levels`, 20 Dec 2026):

| Brotli level | Size | Compress | Decompress |
|---|---|---|---|
| 1 | 10.75 MB | 0.1 s | 101 ms |
| 4 | 9.29 MB | 0.6 s | 94 ms |
| 6 | 8.50 MB | 1.9 s | 81 ms |
| 9 | 8.37 MB | 5.2 s | 86 ms |
| 11 | 7.28 MB | 74.5 s | 106 ms |

Loading, ms from navigation start of the page with the module (18 Dec 2026, same machine):

| Scenario | Request starts | Compiled | Over the network |
|---|---|---|---|
| No preload | 476 | 4107 | 7.28 MB |
| Preload | 55 | 3863 | 7.28 MB |
| Early `fetch()` in `<head>` | 64 | 3905 | 7.28 MB |
| Prefetch on a previous page | 489 | 751 | 0 |
| Repeat visit | 467 | 669 | 0 |

With preload there is one request for the module, not two. Prefetch helps only if it finishes before the user navigates: with a 3 s wait the module was downloaded again.

## Experiments

`npm run exp:code-cache` — does the V8 compiled-code cache work with different `Cache-Control` on the `.wasm`? Module: `sql.js@1.17.0` (its glue uses `instantiateStreaming`). Visit 1 runs a workload so hot functions reach TurboFan, then waits 8 s; visit 2 reloads in the same profile. A cache hit is the `v8.wasm.moduleCacheHit` trace event. 3 runs each:

| `.wasm` served with | Code cache hit on visit 2 |
|---|---|
| `max-age=31536000, immutable` | yes |
| `no-cache` (revalidated, 304) | yes |
| `no-store` | no |
| `immutable`, DevTools "Disable cache" on visit 2 | no |

On this 0.69 MB module the hit doesn't change start-up time noticeably (lazy compilation makes start-up cheap either way).

`npm run exp:preload-code-cache` — same page and workload, with `<link rel="preload" as="fetch">` for the `.wasm` on visit 1, visit 2 or both (`immutable` caching):

| Visit 1 | Visit 2 | Code cache hit on visit 2 |
|---|---|---|
| no preload | no preload | 2 of 2 |
| preload | preload | 0 of 8 |
| preload | no preload | 2 of 2 |
| no preload | preload | 1 of 8 |
| preload without `crossorigin` | preload without `crossorigin` | 2 of 2 |

With a matching preload on visit 2 there is no `v8.wasm.compileDigestForConsume` / `moduleCacheHit`: the code cache is written but not read. A preload without `crossorigin` doesn't match the `fetch()`, so the module goes through the HTTP cache as usual.

`node experiments/preload-code-cache/workarounds.mjs` — starting the request early without a preload (same variant on both visits; `ONLY=<variant>` runs one):

| Variant | Code cache hit on visit 2 |
|---|---|
| no preload | 4 of 4 |
| `fetch()` in `<head>`, Response passed to `instantiateStreaming` via `Module.instantiateWasm` | 9 of 9 |
| `compileStreaming()` in `<head>`, Module instantiated later | 9 of 9 |
| preload as an HTTP `Link` header | 1 of 12 |

`node experiments/preload-code-cache/prefetch.mjs` — funnel page (3 s) → page with the module, twice in the same profile:

| Funnel page | Code cache hit on the second visit |
|---|---|
| no prefetch | 4 of 4 |
| `<link rel="prefetch" crossorigin>` | 4 of 4 |

`npm run exp:prefetch` — what happens to an unfinished prefetch when the user leaves the page? The server itself limits bandwidth to 20 Mbit/s (no network emulation); the module is 7.28 MB with Brotli:

| Time on the funnel page | Module from cache on the next page | Module ready after navigation, ms | Server log |
|---|---|---|---|
| 1 s | no | 3115 | prefetch aborted at 2.69 MB, then a full 7.28 MB fetch |
| 2 s | no | 3131 | prefetch aborted at 5.18 MB, then a full 7.28 MB fetch |
| 4 s | yes | 398 | prefetch completed |
| 6 s | yes | 358 | prefetch completed |

An unfinished prefetch is cancelled on navigation and the downloaded part is not reused.

## Limitations

- Synthetic page; the module is compiled but not run, so the V8 code cache is not exercised.
- Network emulation adds fixed latency and limits throughput; it does not reproduce real long-distance TCP behaviour.
- Chromium only.

## License

MIT
