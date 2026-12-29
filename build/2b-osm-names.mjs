// Doplní názvy bezejmenných toků a označí občasné toky podle OpenStreetMap (raw/osm/*.tsv).
// Síť ani číslování se nemění. Výstup docs/data/osm-names.json.gz je samostatná databáze pod licencí ODbL.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { readShp } from './shp.mjs';

const root = path.resolve(import.meta.dirname, '..');
const { n, rivers } = JSON.parse(fs.readFileSync(path.join(root, 'raw/rivers.json')));
const buf = fs.readFileSync(path.join(root, 'raw/reaches.bin')), b = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
const [nx, , rs] = [0, 1, 2].map((k) => new Int32Array(b, k * n * 4, n)), len = new Float32Array(b, 3 * n * 4, n);
const o = fs.readFileSync(path.join(root, 'raw/order.bin')), order = new Int32Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.length));
const back = new Int32Array(n); order.forEach((v, raw) => { back[v] = raw; });
const named = new Map(rivers.map((r) => [r.s, r]));
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// body pojmenovaných toků OSM v mřížce; každý bod nese díl délky svého úseku
const wdName = new Map(); // české a jiné názvy podle čísla Wikidat uvedeného v OSM
for (const f of fs.readdirSync(path.join(root, 'raw/wd')).filter((x) => /-names/.test(x))) for (const o of JSON.parse(fs.readFileSync(path.join(root, 'raw/wd', f)))) if (o.cs) wdName.set(o.r, o.cs);
const G = 0.03, grid = new Map(), key = (x, y) => Math.floor((x + 180) / G) * 100000 + Math.floor((y + 90) / G);
let ways = 0; const seen = new Set();
for (const f of fs.readdirSync(path.join(root, 'raw/osm')).filter((x) => /^-?\d+_-?\d+\.tsv$/.test(x))) for (const row of fs.readFileSync(path.join(root, 'raw/osm', f), 'utf8').split('\n')) {
  const [id, name, w, i, l, pts, cs, en, qid] = row.split('\t');
  if (!pts || seen.has(id) || !/\p{L}{2}/u.test(name)) continue; seen.add(id); ways++;
  const P = pts.split(' '), fn = fold(name), km = l / 1000 / P.length, dry = i === 'yes', canal = w === 'canal';
  for (const p of P) { const [x, y] = p.split(',').map(Number), g = key(x, y); if (!grid.has(g)) grid.set(g, []); grid.get(g).push({ x, y, name, other: [cs, en, wdName.get(qid)].filter(Boolean), cs: cs || wdName.get(qid), en, fn, dry, km, canal }); }
}
// země podle nejbližších vodních ploch (HydroLAKES uvádí stát odtoku)
const lg = new Map(), LG = 0.25;
for (const l of JSON.parse(fs.readFileSync(path.join(root, 'raw/lakes.json')))) if (l.cc) { const x = (l.b[0] + l.b[2]) / 2, y = (l.b[1] + l.b[3]) / 2, k = Math.floor(x / LG) + '_' + Math.floor(y / LG); if (!lg.has(k)) lg.set(k, []); lg.get(k).push([x, y, l.cc]); }
const country = (x, y) => {
  for (const R of [1, 3, 8]) {
    const a = []; for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) a.push(...(lg.get(Math.floor(x / LG) + i + '_' + (Math.floor(y / LG) + j)) ?? []));
    if (a.length) { const c = {}; a.sort((p, q) => Math.hypot(p[0] - x, p[1] - y) - Math.hypot(q[0] - x, q[1] - y)).slice(0, 3).forEach((p) => { c[p[2]] = (c[p[2]] ?? 0) + 1; }); return Object.entries(c).sort((p, q) => q[1] - p[1])[0][0]; }
  }
};

const shp = readShp(path.join(root, 'raw/rivers/x/HydroRIVERS_v10_eu_shp/HydroRIVERS_v10_eu'));
// Vítězný název: pokrývá dost délky toku, začíná v jeho dolní části a jasně převažuje nad druhým.
const winner = (by, L, skip) => {
  const c = [...by].filter(([k, v]) => !skip(k) && v.low < 0.4 * L + 1).sort((a, z) => z[1].km - a[1].km);
  return c.length && c[0][1].km >= 0.35 * L && !(c[1] && c[1][1].km > 0.7 * c[0][1].km) ? c[0] : null;
};
let tested = 0, right = 0; const wrong = [];
const names = [], dry = [], got = new Map();
for (let s = 0; s < n; s++) {
  if (rs[s] !== s) continue;
  let e = s, L = 0; while (e < n && rs[e] === s) L += len[e++];
  // body podél toku od ústí nahoru; pos = vzdálenost od ústí
  const hit = new Map(); let pos = 0;
  for (let i = s; i < e; pos += len[i++]) {
    const g = shp.get(back[i])[0];
    for (let j = 0; j < g.length; j += 2) {
      const x = g[j], y = g[j + 1], cx = Math.cos((y * Math.PI) / 180);
      for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) for (const w of grid.get(key(x + a * G, y + c * G)) ?? []) {
        const d = Math.hypot((w.x - x) * cx, w.y - y) * 111.2; // km
        if (d > 0.8) continue;
        const h = hit.get(w); if (!h || d < h.d) hit.set(w, { d, pos: pos + len[i] / 2 });
      }
    }
  }
  if (!hit.size) continue;
  const r = named.get(s), by = new Map();
  for (const [w, h] of hit) { let v = by.get(w.fn); if (!v) by.set(w.fn, (v = { km: 0, dry: 0, low: Infinity, w, big: 0 })); const u = w.canal ? w.km * 0.4 : w.km; v.km += u; if (w.dry) v.dry += u; v.low = Math.min(v.low, h.pos); if (w.km > v.big) { v.big = w.km; v.w = w; } }
  if (r) { // řeka z Wikidat: jen příznak občasného toku
    const own = [r.n, ...(r.alt ?? [])].map(fold).filter((x) => x.length > 2), v = [...by].filter(([k]) => own.some((x) => k === x || k.split(/[\s-]+/).includes(x))).map((x) => x[1]);
    // zkouška postupu na řekách, jejichž název známe
    const t = winner(by, L, () => false); if (t) { tested++; const o = [t[0], ...t[1].w.other.map(fold)]; if (own.some((x) => o.some((y) => y.includes(x) || x.includes(y)))) right++; else wrong.push([L, r.n + ' ≠ ' + t[1].w.name]); }
    const km = v.reduce((a, x) => a + x.km, 0); if (km > 0.25 * L && v.reduce((a, x) => a + x.dry, 0) > 0.6 * km) dry.push(s);
    continue;
  }
  const below = nx[s] >= 0 ? rs[nx[s]] : -1, skip = new Set([below >= 0 ? got.get(below) : '', ...(named.has(below) ? [named.get(below).n, ...(named.get(below).alt ?? [])].map(fold) : [])]);
  const t = winner(by, L, (k) => skip.has(k) || [...skip].some((x) => x && k.split(/\s+/).includes(x) && k.split(/\s+/).length <= 2));
  if (!t) continue;
  const [k, v] = t;
  got.set(s, k); const g = shp.get(back[s])[0]; const latin = /^[\p{Script=Latin}\P{L}]+$/u.test(v.w.name), best = v.w.cs || (!latin && v.w.en) || v.w.name;
  names.push([s, best, country(g[0], g[1]), ...(best !== v.w.name ? [v.w.name] : [])]);
  if (v.dry > 0.6 * v.km) dry.push(s);
}
fs.writeFileSync(path.join(root, 'docs/data/osm-names.json.gz'), gzipSync(JSON.stringify({ source: '© přispěvatelé OpenStreetMap, ODbL 1.0, https://www.openstreetmap.org/copyright', names, dry }), { level: 9 }));
console.log(`úseků OSM ${ways}, doplněno názvů ${names.length}, občasných toků ${dry.length}`);
console.log(`zkouška na známých řekách: shoda ${right} z ${tested}; neshody:`, wrong.sort((a, b) => b[0] - a[0]).slice(0, 40).map((w) => w[1]).join('; '));
const near = (x, y) => { let q = -1, m = 1; for (let i = 0; i < n; i++) { const g = shp.get(back[i])[0], d = Math.abs(g[g.length - 2] - x) + Math.abs(g[g.length - 1] - y); if (d < m) { m = d; q = i; } } return q; };
const u = near(-2.002, 37.427), show = (s) => names.find((x) => x[0] === s)?.[1] ?? named.get(s)?.n ?? 'bezejmenný';
console.log('odkazovaný tok:', show(rs[u]), '→', show(rs[nx[rs[u]]]), '; Almanzora občasná:', dry.includes(rivers.find((r) => r.id === 'Q18041').s));
