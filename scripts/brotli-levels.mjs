// Brotli quality levels on the main module: size, compression time, decompression time (median of 3).
import { readFileSync } from 'node:fs';
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const buf = readFileSync(require.resolve('@ffmpeg/core/wasm'));
console.log('| Brotli level | Size | Compress | Decompress |\n|---|---|---|---|');
for (const q of [1, 4, 6, 9, 11]) {
  const params = { [constants.BROTLI_PARAM_QUALITY]: q, [constants.BROTLI_PARAM_SIZE_HINT]: buf.length };
  let t = process.hrtime.bigint();
  const out = brotliCompressSync(buf, { params });
  const compress = Number(process.hrtime.bigint() - t) / 1e9;
  const d = [];
  for (let i = 0; i < 3; i++) { t = process.hrtime.bigint(); brotliDecompressSync(out); d.push(Number(process.hrtime.bigint() - t) / 1e6); }
  d.sort((a, b) => a - b);
  console.log(`| ${q} | ${(out.length / 1e6).toFixed(2)} MB | ${compress.toFixed(1)} s | ${Math.round(d[1])} ms |`);
}
