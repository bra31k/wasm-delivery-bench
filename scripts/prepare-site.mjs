// Prepares the synthetic site: the module (raw, .br, .gz) and a fake app bundle.
import { readFileSync, writeFileSync } from 'node:fs';
import zlib from 'node:zlib';
import { modules, mb } from './modules.mjs';

const MODULE_ID = process.env.MODULE || 'ffmpeg';
const APP_KB = Number(process.env.APP_KB || 400);
const APP_EXEC_MS = Number(process.env.APP_EXEC_MS || 150);

const m = modules.find((x) => x.id === MODULE_ID);
const raw = readFileSync(m.file);
const br = zlib.brotliCompressSync(raw, {
  params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: raw.length },
});
const gz = zlib.gzipSync(raw, { level: 9 });
writeFileSync('site/module.wasm', raw);
writeFileSync('site/module.wasm.br', br);
writeFileSync('site/module.wasm.gz', gz);

// A fake app bundle: ~APP_KB of code, ~APP_EXEC_MS of work at the top level,
// then a dynamic import of the glue code that requests the module.
const line = (i) => `export const v${i} = "${'x'.repeat(180)}";`;
const lines = Array.from({ length: Math.round((APP_KB * 1024) / 205) }, (_, i) => line(i));
writeFileSync(
  'site/app.js',
  `${lines.join('\n')}
performance.mark('app-exec-start');
{ const t = performance.now(); let a = 0; while (performance.now() - t < ${APP_EXEC_MS}) { a += Math.sqrt(a + 1); } }
performance.mark('app-exec-end');
import('./glue.js');
`,
);

console.log(`Module: ${m.label} (${m.pkg}@${m.version})`);
console.log(`  raw ${mb(raw.length)} MB, Brotli 11 ${mb(br.length)} MB, gzip -9 ${mb(gz.length)} MB`);
console.log(`App bundle: ~${APP_KB} KB, ~${APP_EXEC_MS} ms of top-level work`);
