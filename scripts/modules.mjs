import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Some packages don't export package.json, so resolve them from node_modules directly.
const NODE_MODULES = fileURLToPath(new URL('../node_modules/', import.meta.url));
const pkgDir = (name) => join(NODE_MODULES, name);
const pkgVersion = (name) => JSON.parse(readFileSync(join(pkgDir(name), 'package.json'), 'utf8')).version;

// Public WebAssembly modules used in the benchmarks.
export const modules = [
  {
    id: 'ffmpeg',
    label: 'ffmpeg core',
    pkg: '@ffmpeg/core',
    file: join(pkgDir('@ffmpeg/core'), 'dist/esm/ffmpeg-core.wasm'),
  },
].map((m) => ({ ...m, version: pkgVersion(m.pkg) }));

export const mb = (bytes) => (bytes / 1e6).toFixed(2);
