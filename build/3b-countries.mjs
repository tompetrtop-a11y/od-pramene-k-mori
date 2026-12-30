// Přehled zemí: kterou řekou a do kterého moře odtéká která část země, délka toků, rozloha vodních ploch.
// Hranice: Natural Earth 1:10m, německý pohled (raw/ne/countries.geojson, volné dílo). Spouští se po krocích 2b a 3.
// Výstup: docs/data/countries.json.gz, docs/data/basins-cc.gz a docs/data/zeme/<kód>.json (zjednodušená hranice).
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { readDbf, readShp, lazyShp } from './shp.mjs';

const root = path.resolve(import.meta.dirname, '..'), t0 = Date.now();
const rb = path.join(root, 'raw/rivers/x/HydroRIVERS_v10_eu_shp/HydroRIVERS_v10_eu'), bb = path.join(root, 'raw/basins/x/hybas_eu_lev12_v1c');
const { n } = JSON.parse(fs.readFileSync(path.join(root, 'raw/rivers.json')));
const { rivers } = JSON.parse(fs.readFileSync(path.join(root, 'raw/rivers-final.json')));
const buf = fs.readFileSync(path.join(root, 'raw/reaches.bin')), b = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
const [nx, , rs] = [0, 1, 2].map((k) => new Int32Array(b, k * n * 4, n)), [len, area, , X, Y] = [3, 4, 5, 6, 7].map((k) => new Float32Array(b, k * n * 4, n));
const o = fs.readFileSync(path.join(root, 'raw/order.bin')), order = new Int32Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.length));

// ---------- rastr zemí 0,01° ----------
const X0 = -26, Y0 = 11, S = 100, NX = 97 * S, NY = 72 * S;
const px = (x) => Math.floor((x - X0) * S), py = (y) => Math.floor((y - Y0) * S);
const KM2 = Float64Array.from({ length: NY }, (_, j) => (111.32 * 110.95) / S / S * Math.cos(((Y0 + (j + 0.5) / S) * Math.PI) / 180));
// řádkové vyplnění mnohoúhelníku; get(k) vrací [x, y] k-tého bodu prstence
function scan(rings, cb) {
  const rows = new Map();
  for (const r of rings) for (let a = 0, z = r.length - 2; a < r.length; z = a, a += 2) {
    let x1 = r[z], y1 = r[z + 1], x2 = r[a], y2 = r[a + 1]; if (y1 === y2) continue;
    if (y1 > y2) [x1, y1, x2, y2] = [x2, y2, x1, y1];
    for (let j = Math.max(0, Math.ceil((y1 - Y0) * S - 0.5)); j < NY; j++) {
      const y = Y0 + (j + 0.5) / S; if (y >= y2) break;
      let q = rows.get(j); if (!q) rows.set(j, (q = [])); q.push(x1 + ((x2 - x1) * (y - y1)) / (y2 - y1));
    }
  }
  for (const [j, q] of rows) { q.sort((a, z) => a - z); for (let k = 0; k + 1 < q.length; k += 2) for (let i = Math.max(0, Math.ceil((q[k] - X0) * S - 0.5)), e = Math.min(NX, Math.ceil((q[k + 1] - X0) * S - 0.5)); i < e; i++) cb(i, j); }
}
const rad = Math.PI / 180, sphere = (r) => { let s = 0; for (let k = 1; k < r.length; k++) s += (r[k][0] - r[k - 1][0]) * rad * (2 + Math.sin(r[k - 1][1] * rad) + Math.sin(r[k][1] * rad)); return Math.abs(s / 2) * 6371.007 ** 2; };
const feats = [], grid = new Uint8Array(NX * NY), land = [];
for (const f of JSON.parse(fs.readFileSync(path.join(root, 'raw/ne/countries.geojson'))).features) {
  const c = f.properties.ISO_A2_EH; if (!/^[A-Z]{2}$/.test(c)) continue;
  const polys = (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).filter((p) => p[0].some(([x, y]) => x > X0 && x < 71 && y > Y0 && y < 83));
  if (!polys.length) continue;
  feats.push({ c, polys }); const id = feats.length;
  for (const p of polys) scan(p.map((r) => r.flat()), (i, j) => { grid[j * NX + i] = id; });
  land.push(polys.reduce((a, p) => a + p.reduce((s, r, k) => s + (k ? -1 : 1) * sphere(r), 0), 0)); // celá země, i mimo pokrytou oblast
}
// pobřeží je v hranicích hrubší než v říční síti: země se rozšíří o 4 buňky do moře
for (let k = 0; k < 4; k++) { const add = []; for (let j = 1; j < NY - 1; j++) for (let i = 1, p = j * NX + 1; i < NX - 1; i++, p++) if (!grid[p]) { const v = grid[p - 1] || grid[p + 1] || grid[p - NX] || grid[p + NX]; if (v) add.push(p, v); } for (let a = 0; a < add.length; a += 2) grid[add[a]] = add[a + 1]; }
const at = (x, y) => { const i = px(x), j = py(y); return i >= 0 && j >= 0 && i < NX && j < NY ? grid[j * NX + i] : 0; };
console.log(`zemí ${feats.length}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// ---------- úseky: délka v zemi a které země se úsek dotýká (hraniční řeka patří oběma) ----------
const C = feats.length, km = new Float64Array(C + 1), touch = Array.from({ length: C + 1 }, () => new Set()), stem = new Map(), first = new Map(); // first: kde se tok od pramene poprvé dostane do země (vyšší číslo = výš proti proudu)
const shp = readShp(rb), eo = readDbf(rb + '.dbf', ['ENDORHEIC']).ENDORHEIC, endo = new Uint8Array(n);
for (let raw = 0; raw < n; raw++) {
  const i = order[raw], by = new Map(); let L = 0; endo[i] = eo[raw];
  for (const g of shp.get(raw)) for (let j = 0; j < g.length; j += 2) {
    for (const dx of [-0.01, 0.01]) for (const dy of [-0.01, 0.01]) touch[at(g[j] + dx, g[j + 1] + dy)].add(i);
    if (!j) continue;
    const d = Math.hypot((g[j] - g[j - 2]) * Math.cos((g[j + 1] * Math.PI) / 180), g[j + 1] - g[j - 1]) || 1e-9, c = at((g[j] + g[j - 2]) / 2, (g[j + 1] + g[j - 1]) / 2);
    L += d; by.set(c, (by.get(c) ?? 0) + d);
    let w = first.get(rs[i]); if (!w) first.set(rs[i], (w = new Map())); const at0 = i + 1 - j / g.length; if (!(w.get(c) >= at0)) w.set(c, at0);
  }
  let s = stem.get(rs[i]); if (!s) stem.set(rs[i], (s = new Map()));
  for (const [c, d] of by) { const k = (len[i] * d) / L; km[c] += k; s.set(c, (s.get(c) ?? 0) + k); }
}
const streams = new Uint32Array(C + 1), within = (s) => { const m = stem.get(s), T = [...m.values()].reduce((a, v) => a + v, 0); return [...m].filter(([c, k]) => c && (k > 2 || k > 0.2 * T)).sort((a, z) => z[1] - a[1]).map(([c]) => c); };
for (const s of stem.keys()) for (const c of within(s)) streams[c]++;
// země řeky: kde má aspoň 2 km nebo pětinu délky, případně kratší úsek potvrzený Wikidaty
const combos = [], ci = new Map(), rc = [...rivers].sort((a, z) => a.s - z.s).map((r) => {
  const l = within(r.s).map((c) => feats[c - 1].c), m = stem.get(r.s); for (const c of r.id[0] === 'Q' ? r.cc : []) {
    const id = feats.findIndex((f) => f.c === c) + 1; if (l.includes(c) || !id) continue;
    if (m.get(id)) { l.push(c); continue; }
    // krátký dotyk hranice (Dunaj a Moldavsko): země je ve Wikidatech a tok vede nejvýš asi 2 km od ní
    for (let i = r.s; i < n && rs[i] === r.s; i++) if (touch[id].has(i) || [-0.02, 0.02].some((dx) => [-0.02, 0.02].some((dy) => at(X[i] + dx, Y[i] + dy) === id))) { first.get(r.s).set(id, i); if (!l.includes(c)) l.push(c); }
  }
  const w = first.get(r.s), pos = (c) => w.get(feats.findIndex((f) => f.c === c) + 1) ?? -1; if (l.length > 1) l.sort((a, z) => pos(z) - pos(a)); // od pramene k ústí
  const k = l.join(); if (!ci.has(k)) { ci.set(k, combos.length); combos.push(k); } return ci.get(k);
});
console.log(`úseky hotové, ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// ---------- moře podle polohy ústí ----------
const SEA = ['Bezodtoká oblast', 'Kaspické moře', 'Marmarské moře', 'Černé moře', 'Perský záliv', 'Rudé moře', 'Arabské moře', 'Středozemní moře', 'Baltské moře', 'Karské moře', 'Barentsovo a Bílé moře', 'Norské moře', 'Severní moře', 'Lamanšský průliv', 'Irské moře', 'Atlantský oceán'];
function sea(i) {
  const x = X[i], y = Y[i];
  if (endo[i] && !(x > 46.5 && x < 55 && y > 36 && y < 48 && area[i] > 100000)) return 0;
  if (x > 46.4 && x < 55 && y > 36 && y < 48) return 1;
  if (x > 26.7 && x < 29.95 && y > 40.2 && y < 41.07) return 2;
  if (x > 27.3 && x < 42.5 && y >= (x < 31 ? 41.07 : 40.8) && y < 47.8) return 3;
  if (x > 47 && x < 56.4 && y > 23.9 && y < 31.2) return 4;
  if (x > 32 && x < 43.4 && y > 12.6 && y < 30) return 5;
  if (y < 27 && x > 43) return 6;
  if (y > 29 && x > -5.6 && y < (x < 0 ? 41.5 : x < 2 ? 43.4 : 46) && x < 37) return 7;
  if (y >= 62 ? x >= 16.5 && x < 26 && y < 66 : y >= 58.9 ? x >= 16 : y >= 57.75 ? x >= 14 : y >= 54.2 ? x >= (y > 57.1 ? 10.2 : 9.4) : y > 53 && x >= 10.5) return 8;
  if (x > 60) return 9;
  if (x >= 25.8 && y >= 63.5) return 10;
  if (x > 2 && y >= 62) return 11;
  if (y >= 51 && y < 62 && x >= (y > 57.4 ? -4.4 : y > 55.6 ? -3.9 : y > 54 ? -2.1 : y > 51.2 ? -1 : 1.3)) return 12;
  if (y > 48.6 && y < 51.2 && x > -5.7 && x < 1.9) return 13;
  if (x > -6.4 && x < -2.6 && y > 51.9 && y < 55.1) return 14;
  return 15;
}
const seaOf = (i) => { for (; nx[i] >= 0; i = nx[i]); return sea(i); };

// ---------- povodí: podíl plochy v zemích ----------
const rd = readDbf(rb + '.dbf', ['UPLAND_SKM', 'HYBAS_L12']), bd = readDbf(bb + '.dbf', ['HYBAS_ID', 'SUB_AREA']), outlet = new Map(), inside = new Map();
for (let i = 0; i < n; i++) { const h = rd.HYBAS_L12[i], q = outlet.get(h); if (q === undefined || rd.UPLAND_SKM[i] > rd.UPLAND_SKM[q]) outlet.set(h, i); if (!inside.has(h)) inside.set(h, []); inside.get(h).push(i); }
const near = new Int32Array(NX * NY).fill(-1); // číslo povodí v buňce, kvůli sousedství
const bs = readShp(bb), basins = [], cover = new Float64Array(C + 1), box = Array.from({ length: C + 1 }, () => [999, 999, -999, -999]), parts = Array.from({ length: C + 1 }, () => []);
for (let k = 0; k < bs.n; k++) {
  const h = bd.HYBAS_ID[k], q = outlet.get(h); if (q === undefined) continue; // stejné pořadí jako basins.bin z kroku 3
  const g = bs.get(k), m = new Map(); let T = 0;
  scan(g, (i, j) => { const c = grid[j * NX + i]; T++; let v = m.get(c); if (!v) m.set(c, (v = [0, 0, 0])); v[0]++; v[1] += i; v[2] += j; near[j * NX + i] = basins.length; });
  if (!T) { const c = at(g[0][0], g[0][1]); m.set(c, [1, px(g[0][0]), py(g[0][1])]); T = 1; }
  const id = basins.length, l = [];
  for (const [c, v] of [...m].sort((a, z) => z[1][0] - a[1][0])) if (c && (v[0] > 2 || v[0] > 0.1 * T)) {
    const A = (bd.SUB_AREA[k] * v[0]) / T, x = X0 + (v[1] / v[0] + 0.5) / S, y = Y0 + (v[2] / v[0] + 0.5) / S, B = box[c];
    l.push(c); cover[c] += A; parts[c].push({ id, h, o: order[q], A, x, y });
    B[0] = Math.min(B[0], x); B[1] = Math.min(B[1], y); B[2] = Math.max(B[2], x); B[3] = Math.max(B[3], y);
  }
  basins.push(l.slice(0, 3));
}
console.log(`povodí hotová, ${((Date.now() - t0) / 1000).toFixed(0)} s`);

const adj = new Map(), link = (a, z) => { if (a < 0 || z < 0 || a === z) return; for (const [p, q] of [[a, z], [z, a]]) { let s = adj.get(p); if (!s) adj.set(p, (s = new Set())); s.add(q); } };
for (let j = 0; j < NY - 1; j++) for (let i = 0, p = j * NX; i < NX - 1; i++, p++) { link(near[p], near[p + 1]); link(near[p], near[p + NX]); }

// ---------- vodní plochy ----------
const lakeA = new Float64Array(C + 1), lakeN = new Uint32Array(C + 1), lk = JSON.parse(fs.readFileSync(path.join(root, 'raw/lakes.json'))), net = JSON.parse(fs.readFileSync(path.join(root, 'raw/lakes/net.json')));
const getLake = lazyShp(path.join(root, 'raw/lakes/x/HydroLAKES_polys_v10_shp/HydroLAKES_polys_v10')), code = new Map(feats.map((f, i) => [f.c, i + 1]));
net.forEach((l, i) => {
  if (l.A > 100000) return; // Kaspické moře se do zemí nedělí
  const m = new Map(), q = lk[i].b; let T = 0;
  if (l.A > 3) scan(getLake(l.rec), (x, y) => { const c = grid[y * NX + x]; if (c) { T++; m.set(c, (m.get(c) ?? 0) + 1); } });
  if (!T) { m.set(at((q[0] + q[2]) / 2, (q[1] + q[3]) / 2) || code.get(lk[i].cc) || 0, 1); T = 1; }
  for (const [c, k] of m) { lakeA[c] += (l.A * k) / T; if (k > 0.05 * T) lakeN[c]++; }
});

// ---------- kudy voda zemi opouští: poslední úsek po proudu, který se země ještě dotýká ----------
const size = new Int32Array(b, n * 4, n), out = [];
fs.rmSync(path.join(root, 'docs/data/zeme'), { recursive: true, force: true }); fs.mkdirSync(path.join(root, 'docs/data/zeme'), { recursive: true });
for (let c = 1; c <= C; c++) {
  if (cover[c] < 200 || cover[c] < 0.1 * land[c - 1]) continue;
  const t = touch[c], memo = new Map();
  const last = (i) => { const p = []; let v = -1; for (; i >= 0; i = nx[i]) { if (memo.has(i)) { v = memo.get(i); break; } p.push(i); } for (let k = p.length - 1; k >= 0; k--) { if (v < 0 && t.has(p[k])) v = p[k]; memo.set(p[k], v); } return v; };
  const G = new Map(), extra = [];
  for (const p of parts[c]) {
    let e = last(p.o);
    // odtok povodí leží už za hranicí: rozhodne největší tok uvnitř, který se země dotýká
    if (e < 0) { let w = -1; for (const raw of inside.get(p.h)) { const i = order[raw]; if (t.has(i) && (w < 0 || area[i] > area[w])) w = i; } e = w < 0 ? p.o : last(w); }
    let g = G.get(e); if (!g) G.set(e, (g = { e, A: 0, x: 0, y: 0, p: [] })); g.A += p.A; g.x += p.A * p.x; g.y += p.A * p.y; g.p.push(p);
    if (!(p.o >= e && p.o < e + size[e])) extra.push([p.id, e]);
  }
  // tlumený odstín 0–5 pro menší odtoky: sousedé se mají lišit
  const all = [...G.values()].sort((a, z) => z.A - a.A), own = new Map(); for (const g of all) for (const p of g.p) own.set(p.id, g);
  for (const g of all) { const n = new Array(6).fill(0); for (const p of g.p) for (const q of adj.get(p.id) ?? []) { const h = own.get(q); if (h && h !== g && h.m !== undefined) n[h.m]++; } const lo = Math.min(...n), ok = n.map((v, k) => (v === lo ? k : -1)).filter((k) => k >= 0); g.m = ok[all.indexOf(g) % ok.length]; }
  const g = all.map((g) => { const x = g.x / g.A, y = g.y / g.A, m = g.p.reduce((a, z) => (Math.hypot(z.x - x, z.y - y) < Math.hypot(a.x - x, a.y - y) ? z : a)); return [g.e, Math.round(g.A * 10) / 10, seaOf(g.e), +m.x.toFixed(2), +m.y.toFixed(2), g.m]; });
  const R = (a, d = 0) => +a.toFixed(d);
  out.push({ c: feats[c - 1].c, A: R(land[c - 1]), B: R(cover[c]), la: R(lakeA[c], 1), ln: lakeN[c], rl: R(km[c]), st: streams[c], b: box[c].map((v) => R(v, 2)), g, x: extra });
  // hranice: zjednodušení Douglas–Peucker, vypuštění drobných ostrůvků
  const dp = (r) => { const keep = new Uint8Array(r.length), st = [[0, r.length - 1]]; keep[0] = keep[r.length - 1] = 1; while (st.length) { const [a, z] = st.pop(); let D = 0.004, w = -1; const dx = r[z][0] - r[a][0], dy = r[z][1] - r[a][1], L = Math.hypot(dx, dy); for (let k = a + 1; k < z; k++) { const d = L ? Math.abs(dy * (r[k][0] - r[a][0]) - dx * (r[k][1] - r[a][1])) / L : Math.hypot(r[k][0] - r[a][0], r[k][1] - r[a][1]); if (d > D) { D = d; w = k; } } if (w > 0) { keep[w] = 1; st.push([a, w], [w, z]); } } return r.filter((_, k) => keep[k]).map((p) => p.map((v) => +v.toFixed(3))); };
  const sq = (r) => { let a = 0; for (let k = 1; k < r.length; k++) a += r[k - 1][0] * r[k][1] - r[k][0] * r[k - 1][1]; return Math.abs(a) / 2; };
  const big = Math.max(...feats[c - 1].polys.map((p) => sq(p[0])));
  const geo = feats[c - 1].polys.filter((p) => sq(p[0]) > Math.min(0.0008, big / 2)).map((p) => p.filter((r, k) => !k || sq(r) > 0.0008).map(dp).filter((r) => r.length > 3)).filter((p) => p.length);
  fs.writeFileSync(path.join(root, 'docs/data/zeme', feats[c - 1].c + '.json'), JSON.stringify(geo));
}
fs.writeFileSync(path.join(root, 'docs/data/countries.json.gz'), gzipSync(JSON.stringify({ seas: SEA, codes: feats.map((f) => f.c), combos, rc, list: out }), { level: 9 }));
const bc = new Uint8Array(basins.length * 3); basins.forEach((l, i) => l.forEach((c, k) => { bc[k * basins.length + i] = c; }));
fs.writeFileSync(path.join(root, 'docs/data/basins-cc.gz'), gzipSync(bc, { level: 9 }));
const nm = new Map(rivers.map((r) => [r.s, r.n]));
for (const c of ['CZ', 'SK', 'AT', 'DE', 'FR', 'DK', 'CH', 'RU', 'IS', 'TR', 'BG']) { const v = out.find((x) => x.c === c); if (v) console.log(`${c}: ${v.A} km², pokryto ${((100 * v.B) / v.A).toFixed(0)} %, plochy ${v.la} (${v.ln}), toky ${v.rl} km, ${v.st}; skupin ${v.g.length}, výjimek ${v.x.length}: ${v.g.slice(0, 9).map((g) => `${nm.get(rs[g[0]]) ?? '-'} ${((100 * g[1]) / v.B).toFixed(1)}% ${SEA[g[2]]}`).join('; ')}`); }
console.log(`${out.length} zemí: ${out.map((v) => v.c + (v.B < 0.9 * v.A ? '(' + ((100 * v.B) / v.A).toFixed(0) + '%)' : '')).join(' ')}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
