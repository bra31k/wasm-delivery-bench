// Breaks each .wasm file down into sections: code, data and the "name" custom section.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { modules, mb } from './modules.mjs';

const SECTION_NAMES = { 0: 'custom', 10: 'code', 11: 'data' };

function readLeb128(bytes, offset) {
  let result = 0;
  let shift = 0;
  let byte;
  do {
    byte = bytes[offset++];
    result += (byte & 0x7f) * 2 ** shift;
    shift += 7;
  } while (byte & 0x80);
  return [result, offset];
}

function sections(bytes) {
  const sizes = { code: 0, data: 0, name: 0, other: 0 };
  let offset = 8; // magic + version
  while (offset < bytes.length) {
    const id = bytes[offset++];
    let size;
    [size, offset] = readLeb128(bytes, offset);
    const kind = SECTION_NAMES[id];
    if (kind === 'custom') {
      const [nameLength, nameStart] = readLeb128(bytes, offset);
      const name = Buffer.from(bytes.subarray(nameStart, nameStart + nameLength)).toString();
      if (name === 'name') sizes.name += size;
      else sizes.other += size;
    } else if (kind) {
      sizes[kind] += size;
    } else {
      sizes.other += size;
    }
    offset += size;
  }
  return sizes;
}

const results = modules.map((m) => {
  const bytes = readFileSync(m.file);
  return { id: m.id, label: m.label, pkg: `${m.pkg}@${m.version}`, total: bytes.length, ...sections(bytes) };
});

mkdirSync('results', { recursive: true });
writeFileSync('results/sections.json', JSON.stringify(results, null, 2));

console.log('| Module | Total, MB | Code, MB | Data, MB | Function names, MB |');
console.log('|---|---|---|---|---|');
for (const r of results) {
  console.log(`| ${r.label} (\`${r.pkg}\`) | ${mb(r.total)} | ${mb(r.code)} | ${mb(r.data)} | ${r.name ? mb(r.name) : '—'} |`);
}
