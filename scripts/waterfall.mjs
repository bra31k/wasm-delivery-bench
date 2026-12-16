// Renders one run as a simple SVG waterfall (no dependencies).
const COLORS = { queue: '#d0d7de', wait: '#9ec5fe', download: '#1f6feb', exec: '#f0b429', mark: '#cf222e' };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function waterfallSvg(run, title) {
  const res = Object.fromEntries(run.resources.map((r) => [r.name, r]));
  const rows = [{ ...run.nav, kind: 'net' }];
  if (res['app.js']) rows.push({ ...res['app.js'], kind: 'net' });
  if (run.marks['app-exec-start'] !== undefined) {
    rows.push({ name: 'app.js (execution)', start: run.marks['app-exec-start'], end: run.marks['app-exec-end'], kind: 'exec' });
  }
  if (res['glue.js']) rows.push({ ...res['glue.js'], kind: 'net' });
  rows.push({ ...res['module.wasm'], kind: 'net' });

  const compiled = run.marks['wasm-compiled'];
  const maxMs = Math.ceil((Math.max(compiled, ...rows.map((r) => r.end)) + 100) / 200) * 200;
  const W = 900, labelW = 170, top = 40, rowH = 30, plotW = W - labelW - 20;
  const H = top + rows.length * rowH + 50;
  const x = (ms) => labelW + (ms / maxMs) * plotW;
  const bar = (from, to, y, color) =>
    to > from ? `<rect x="${x(from).toFixed(1)}" y="${y}" width="${Math.max(1, x(to) - x(from)).toFixed(1)}" height="16" fill="${color}"/>` : '';

  let svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="system-ui, sans-serif" font-size="12">`;
  svg += `<rect width="${W}" height="${H}" fill="#fff"/><text x="10" y="22" font-size="14" font-weight="bold">${esc(title)}</text>`;
  for (let ms = 0; ms <= maxMs; ms += 200) {
    svg += `<line x1="${x(ms)}" y1="${top - 5}" x2="${x(ms)}" y2="${H - 40}" stroke="#eee"/><text x="${x(ms)}" y="${H - 25}" text-anchor="middle" fill="#555">${ms}</text>`;
  }
  svg += `<text x="${labelW + plotW / 2}" y="${H - 8}" text-anchor="middle" fill="#555">ms since navigation start</text>`;
  rows.forEach((r, i) => {
    const y = top + i * rowH;
    svg += `<text x="${labelW - 8}" y="${y + 12}" text-anchor="end">${esc(r.name)}</text>`;
    if (r.kind === 'exec') svg += bar(r.start, r.end, y, COLORS.exec);
    else svg += bar(r.start, r.requestStart, y, COLORS.queue) + bar(r.requestStart, r.responseStart, y, COLORS.wait) + bar(r.responseStart, r.end, y, COLORS.download);
  });
  svg += `<line x1="${x(compiled)}" y1="${top - 5}" x2="${x(compiled)}" y2="${H - 40}" stroke="${COLORS.mark}" stroke-dasharray="4 3"/>`;
  svg += `<text x="${x(compiled) - 4}" y="${top + 4}" text-anchor="end" fill="${COLORS.mark}">compiled at ${compiled.toFixed(0)} ms</text>`;
  const legend = [['queueing', COLORS.queue], ['waiting (TTFB)', COLORS.wait], ['download', COLORS.download], ['JS execution', COLORS.exec]];
  legend.forEach(([label, color], i) => {
    const lx = W - 4 * 130 + i * 130;
    svg += `<rect x="${lx}" y="10" width="12" height="12" fill="${color}"/><text x="${lx + 16}" y="20" fill="#555">${label}</text>`;
  });
  return svg + '</svg>\n';
}
