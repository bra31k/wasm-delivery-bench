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
| `bench:load` | Load order in Chromium: no preload, preload, prefetch on a previous page, repeat visit |
| `serve` | Serves the page at `http://127.0.0.1:8080` for DevTools |

Results go to `results/`.

## Setup

```
late.html → app.js (~400 KB, ~150 ms of work) → import('./glue.js') → compileStreaming(fetch('module.wasm'))
```

- `preload.html`: same page with `<link rel="preload" as="fetch" crossorigin>`.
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

Loading, ms from navigation start of the page with the module:

| Scenario | Request starts | Compiled | Over the network |
|---|---|---|---|
| No preload | 481 | 4025 | 7.28 MB |
| Preload | 55 | 3798 | 7.28 MB |
| Prefetch on a previous page | 478 | 717 | 0 |
| Repeat visit | 467 | 652 | 0 |

With preload there is one request for the module, not two. Prefetch helps only if it finishes before the user navigates: with a 3 s wait the module was downloaded again.

## Limitations

- Synthetic page; the module is compiled but not run, so the V8 code cache is not exercised.
- Network emulation adds fixed latency and limits throughput; it does not reproduce real long-distance TCP behaviour.
- Chromium only.

## License

MIT
