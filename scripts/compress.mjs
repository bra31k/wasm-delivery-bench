// Compressed size, compression time and decompression time for gzip, Brotli and zstd.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import zlib from 'node:zlib';
import { modules, mb } from './modules.mjs';

const ONLY = (process.env.MODULES || 'ffmpeg').split(',');
const DECOMPRESS_RUNS = Number(process.env.DECOMPRESS_RUNS || 5);

const codecs = [
  { label: 'gzip -6', compress: (b) => zlib.gzipSync(b, { level: 6 }), decompress: zlib.gunzipSync },
  { label: 'gzip -9', compress: (b) => zlib.gzipSync(b, { level: 9 }), decompress: zlib.gunzipSync },
  ...[1, 4, 6, 9, 11].map((q) => ({
    label: `Brotli ${q}`,
    compress: (b) =>
      zlib.brotliCompressSync(b, {
        params: {
          [zlib.constants.BROTLI_PARAM_QUALITY]: q,
          [zlib.constants.BROTLI_PARAM_SIZE_HINT]: b.length,
        },
      }),
    decompress: zlib.brotliDecompressSync,
  })),
  ...[3, 19].map((level) => ({
    label: `zstd ${level}`,
    compress: (b) => zlib.zstdCompressSync(b, { params: { [zlib.constants.ZSTD_c_compressionLevel]: level } }),
    decompress: zlib.zstdDecompressSync,
  })),
];

const time = (fn) => {
  const start = process.hrtime.bigint();
  const out = fn();
  return [out, Number(process.hrtime.bigint() - start) / 1e6];
};

const results = [];
for (const m of modules.filter((m) => ONLY.includes(m.id))) {
  const input = readFileSync(m.file);
  console.log(`\n${m.label} (${m.pkg}@${m.version}), raw ${mb(input.length)} MB`);
  console.log('| Codec | Size, MB | % of raw | Compress, s | Decompress, ms |');
  console.log('|---|---|---|---|---|');
  for (const c of codecs) {
    const [output, compressMs] = time(() => c.compress(input));
    let decompressMs = Infinity;
    for (let i = 0; i < DECOMPRESS_RUNS; i++) {
      const [restored, ms] = time(() => c.decompress(output));
      if (restored.length !== input.length) throw new Error(`Round trip failed for ${c.label}`);
      decompressMs = Math.min(decompressMs, ms);
    }
    const row = {
      module: m.id,
      codec: c.label,
      raw: input.length,
      size: output.length,
      ratio: output.length / input.length,
      compressMs,
      decompressMs,
    };
    results.push(row);
    console.log(
      `| ${c.label} | ${mb(row.size)} | ${(row.ratio * 100).toFixed(1)}% | ${(compressMs / 1000).toFixed(1)} | ${decompressMs.toFixed(0)} |`,
    );
  }
}

mkdirSync('results', { recursive: true });
writeFileSync('results/compress.json', JSON.stringify(results, null, 2));
