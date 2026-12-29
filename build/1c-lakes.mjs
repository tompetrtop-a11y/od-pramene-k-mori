// Napojí vodní plochy (HydroLAKES) na říční síť: najde odtok, přítoky a název.
// Výstup raw/lakes/net.json používá původní čísla úseků; přečísluje je až 2-network.mjs.
import fs from 'node:fs';
import path from 'node:path';
import { readDbf, readShp, readLakes, lazyShp } from './shp.mjs';

const root = path.resolve(import.meta.dirname, '..');
const base = path.join(root, 'raw/rivers/x/HydroRIVERS_v10_eu_shp/HydroRIVERS_v10_eu');
const lb = path.join(root, 'raw/lakes/x/HydroLAKES_polys_v10_shp/HydroLAKES_polys_v10');
const t0 = Date.now(), sec = () => ((Date.now() - t0) / 1000).toFixed(0) + ' s';

const d = readDbf(base + '.dbf', ['HYRIV_ID', 'NEXT_DOWN', 'UPLAND_SKM', 'ENDORHEIC']);
const n = d.HYRIV_ID.length, area = d.UPLAND_SKM;
const idx = new Map(); for (let i = 0; i < n; i++) idx.set(d.HYRIV_ID[i], i);
const next = new Int32Array(n).fill(-1), upSum = new Float64Array(n);
const ups = Array.from({ length: n }, () => []);
for (let i = 0; i < n; i++) if (d.NEXT_DOWN[i]) { const k = idx.get(d.NEXT_DOWN[i]) ?? -1; next[i] = k; if (k >= 0) { ups[k].push(i); upSum[k] += area[i]; } }

// mřížka bodů na tocích, vzorkovaných hustěji než rastr 15″
const shp = readShp(base), G = 0.05, STEP = 0.004;
const key = (x, y) => Math.floor((x + 180) / G) * 100000 + Math.floor((y + 90) / G);
const grid = new Map(), ends = new Float64Array(n * 2);
for (let i = 0; i < n; i++) {
  const g = shp.get(i)[0];
  const put = (x, y) => { const k = key(x, y); let c = grid.get(k); if (!c) grid.set(k, (c = [])); c.push(i, x, y); };
  put(g[0], g[1]);
  for (let j = 2; j < g.length; j += 2) {
    const m = Math.ceil(Math.max(Math.abs(g[j] - g[j - 2]), Math.abs(g[j + 1] - g[j - 1])) / STEP);
    for (let s = 1; s <= m; s++) put(g[j - 2] + ((g[j] - g[j - 2]) * s) / m, g[j - 1] + ((g[j + 1] - g[j - 1]) * s) / m);
  }
  ends[2 * i] = g[g.length - 2]; ends[2 * i + 1] = g[g.length - 1];
}
const roots = new Map();
for (let i = 0; i < n; i++) if (next[i] < 0) { const k = key(ends[2 * i], ends[2 * i + 1]); if (!roots.has(k)) roots.set(k, []); roots.get(k).push(i); }
console.log('síť načtena', sec());
function* cells(m, [a, b, c, e]) { for (let x = Math.floor((a + 180) / G); x <= Math.floor((c + 180) / G); x++) for (let y = Math.floor((b + 90) / G); y <= Math.floor((e + 90) / G); y++) { const v = m.get(x * 100000 + y); if (v) yield v; } }

const inside = (rings, x, y) => { let r = false; for (const p of rings) for (let i = 0, j = p.length - 2; i < p.length; j = i, i += 2) if (p[i + 1] > y !== p[j + 1] > y && x < ((p[j] - p[i]) * (y - p[i + 1])) / (p[j + 1] - p[i + 1]) + p[i]) r = !r; return r; };
const nearRing = (rings, x, y) => { const c = Math.cos(y * Math.PI / 180); let m = 1e9; for (const p of rings) for (let i = 0; i < p.length; i += 2) { const u = (p[i] - x) * c, v = p[i + 1] - y; m = Math.min(m, u * u + v * v); } return Math.sqrt(m); };

// ---------- názvy ----------
const names = JSON.parse(fs.readFileSync(path.join(root, 'raw/lakes/names.json')));
const ng = new Map(); for (const o of names) { const k = key(o.x, o.y); if (!ng.has(k)) ng.set(k, []); ng.get(k).push(o); }
const fold = (s) => (s ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

const lakes = readLakes(lb + '.dbf', ([x, y]) => x > -26 && x < 71 && y > 11 && y < 83);
lakes.sort((a, b) => b.Lake_area - a.Lake_area);
const poly = lazyShp(lb);
const usedRoot = new Set(), claims = new Map(), out = [];
let noNet = 0;
for (const l of lakes) {
  const rings = poly(l.rec); if (!rings.length) continue;
  const bb = [180, 90, -180, -90];
  for (const p of rings) for (let j = 0; j < p.length; j += 2) { bb[0] = Math.min(bb[0], p[j]); bb[2] = Math.max(bb[2], p[j]); bb[1] = Math.min(bb[1], p[j + 1]); bb[3] = Math.max(bb[3], p[j + 1]); }
  const A = l.Lake_area, W = l.Wshd_area, [px, py] = [l.Pour_long, l.Pour_lat];

  // odtok: úsek u bodu odtoku, jehož sběrná plocha odpovídá povodí plochy
  let o = -1, best = 1e9;
  for (const c of cells(grid, [px - 0.01, py - 0.01, px + 0.01, py + 0.01])) for (let k = 0; k < c.length; k += 3) {
    const i = c[k], dist = Math.max(Math.abs(c[k + 1] - px), Math.abs(c[k + 2] - py));
    if (dist > 0.0095 || area[i] < W * 0.9 - 2 || upSum[i] > W * 1.1 + 5) continue;
    const s = dist / 0.004 + Math.abs(Math.log((area[i] + 5) / (W + 5)));
    if (s < best) { best = s; o = i; }
  }
  // úseky uvnitř plochy
  const touch = new Set();
  for (const c of cells(grid, bb)) for (let k = 0; k < c.length; k += 3) if (!touch.has(c[k]) && c[k + 1] >= bb[0] && c[k + 1] <= bb[2] && c[k + 2] >= bb[1] && c[k + 2] <= bb[3] && inside(rings, c[k + 1], c[k + 2])) touch.add(c[k]);

  // bezodtoká plocha: řeky v ní končí
  let term = [];
  const sink = (i) => next[i] < 0 && (d.ENDORHEIC[i] || l.Hylak_id === 1); // Kaspické moře je v datech vedené jako oceán
  if (o < 0 ? A >= 1 && [...touch].some(sink) : sink(o)) {
    const tol = A > 1000 ? 0.12 : A > 50 ? 0.03 : 0.01;
    for (const c of cells(roots, [bb[0] - tol * 2, bb[1] - tol, bb[2] + tol * 2, bb[3] + tol])) for (const i of c) if (sink(i) && !usedRoot.has(i) && (i === o || inside(rings, ends[2 * i], ends[2 * i + 1]) || nearRing(rings, ends[2 * i], ends[2 * i + 1]) < tol)) term.push(i);
    if (term.length) { for (const i of term) usedRoot.add(i); o = -1; }
  }
  // přítoky: kde síť vstupuje do plochy
  const inf = new Set();
  if (o >= 0) {
    const I = new Set([o]);
    for (const i of touch) { const way = []; let k = i; while (k >= 0 && !I.has(k)) { way.push(k); k = next[k]; } if (k >= 0) for (const w of way) I.add(w); }
    for (const i of I) for (const u of ups[i]) if (!I.has(u)) inf.add(u);
    for (const i of I) if (!ups[i].some((u) => I.has(u)) && !ups[i].length) inf.add(i); // tok, který pramení u plochy nebo do ní vtéká od pramene
    for (const i of I) if (i !== o && ups[i].length && !ups[i].some((u) => I.has(u))) { const g = shp.get(i)[0]; if (!inside(rings, g[0], g[1])) { for (const u of ups[i]) inf.delete(u); inf.add(i); } }
    if (I.size === 1 && ups[o].length) { const g = shp.get(o)[0]; if (!inside(rings, g[0], g[1])) { for (const u of ups[o]) inf.delete(u); inf.add(o); } }
  } else for (const i of term) inf.add(i);

  // název
  let nm = null, ns = 1e9;
  const tol = 0.004 + Math.min(0.02, Math.sqrt(A) / 400), hl = fold(l.Lake_name);
  for (const c of cells(ng, [bb[0] - 0.03, bb[1] - 0.02, bb[2] + 0.03, bb[3] + 0.02])) for (const w of c) {
    const same = hl && [w.cs, w.en, w.any, w.mul].some((x) => fold(x).includes(hl));
    const ratio = w.area ? Math.abs(Math.log(w.area / A)) : null;
    if (ratio !== null ? ratio > (same ? 1.6 : 1.1) : A > 20 && !same) continue;
    if (w.x < bb[0] - 0.03 || w.x > bb[2] + 0.03 || w.y < bb[1] - 0.02 || w.y > bb[3] + 0.02) continue;
    const dist = inside(rings, w.x, w.y) ? 0 : nearRing(rings, w.x, w.y);
    if (dist > (ratio === null ? 0.003 : tol)) continue;
    const s = dist * 80 + (ratio ?? 0.7) - (same ? 1 : 0) - (w.cs ? 0.1 : 0);
    if (s < ns) { ns = s; nm = w; }
  }
  const hasNet = o >= 0 || term.length > 0;
  if (!hasNet && !nm && !l.Lake_name && A < 0.5) continue;
  if (!hasNet) { let close = false; for (const _ of cells(grid, [bb[0] - 0.1, bb[1] - 0.1, bb[2] + 0.1, bb[3] + 0.1])) { close = true; break; } if (!close) continue; noNet++; }
  const e = { rec: l.rec, h: l.Hylak_id, o, term, inf: [...inf], bb: bb.map((v) => Math.round(v * 1000) / 1000), hl: l.Lake_name, country: l.Country, type: l.Lake_type, A, V: l.Vol_total, vs: l.Vol_src, D: l.Depth_avg, q: l.Dis_avg, W, t: l.Res_time, z: l.Elevation };
  out.push(e);
  if (nm) { const p = claims.get(nm.id); if (!p || ns < p.ns) { claims.set(nm.id, { ns, e, nm }); } }
}
for (const { e, nm } of claims.values()) e.w = nm;
fs.writeFileSync(path.join(root, 'raw/lakes/net.json'), JSON.stringify(out));
console.log(`ploch ${out.length}, s názvem ${out.filter((e) => e.w || e.hl).length}, s odtokem ${out.filter((e) => e.o >= 0).length}, bezodtokých ${out.filter((e) => e.term.length).length}, mimo síť ${noNet}, ${sec()}`);
