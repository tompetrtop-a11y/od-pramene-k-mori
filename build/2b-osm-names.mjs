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

// středy pojmenovaných úseků OSM v mřížce
const G = 0.03, grid = new Map(), key = (x, y) => Math.floor((x + 180) / G) * 100000 + Math.floor((y + 90) / G);
let ways = 0; const seen = new Set();
for (const f of fs.readdirSync(path.join(root, 'raw/osm')).filter((x) => /^[A-Z]{2}\.tsv$/.test(x))) for (const row of fs.readFileSync(path.join(root, 'raw/osm', f), 'utf8').split('\n').slice(1)) {
  const [m, w, i, l, c] = row.split('\t'), p = c?.match(/POINT\(([-\d.e]+) ([-\d.e]+)\)/i); if (!p) continue;
  const name = m.replace(/^"|"(@\w+)?$/g, '').replace(/\\"/g, '"').trim(), k = name + p[1] + p[2];
  if (!/\p{L}{2}/u.test(name) || seen.has(k)) continue; seen.add(k); ways++;
  const x = +p[1], y = +p[2], e = { x, y, name, fn: fold(name), dry: /yes/.test(i), km: (parseFloat(l.replace(/"/g, '')) || 100) / 1000, canal: /canal/.test(w), cc: f.slice(0, 2) };
  const g = key(x, y); if (!grid.has(g)) grid.set(g, []); grid.get(g).push(e);
}

const shp = readShp(path.join(root, 'raw/rivers/x/HydroRIVERS_v10_eu_shp/HydroRIVERS_v10_eu'));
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
        if (d > 0.7 + Math.min(1.3, w.km * 0.12)) continue;
        const h = hit.get(w); if (!h || d < h.d) hit.set(w, { d, pos: pos + len[i] / 2 });
      }
    }
  }
  if (!hit.size) continue;
  const r = named.get(s), by = new Map();
  for (const [w, h] of hit) { let v = by.get(w.fn); if (!v) by.set(w.fn, (v = { km: 0, dry: 0, low: Infinity, w, big: 0 })); const u = w.canal ? w.km * 0.4 : w.km; v.km += u; if (w.dry) v.dry += u; v.low = Math.min(v.low, h.pos); if (w.km > v.big) { v.big = w.km; v.w = w; } }
  if (r) { // řeka z Wikidat: jen příznak občasného toku
    const own = [r.n, ...(r.alt ?? [])].map(fold).filter((x) => x.length > 2), v = [...by].filter(([k]) => own.some((x) => k === x || k.split(/[\s-]+/).includes(x))).map((x) => x[1]);
    const km = v.reduce((a, x) => a + x.km, 0); if (km > 0.25 * L && v.reduce((a, x) => a + x.dry, 0) > 0.6 * km) dry.push(s);
    continue;
  }
  const below = nx[s] >= 0 ? rs[nx[s]] : -1, skip = new Set([below >= 0 ? got.get(below) : '', ...(named.has(below) ? [named.get(below).n, ...(named.get(below).alt ?? [])].map(fold) : [])]);
  const c = [...by].filter(([k, v]) => !skip.has(k) && ![...skip].some((x) => x && k.split(/\s+/).includes(x) && k.split(/\s+/).length <= 2) && v.low < 0.4 * L + 1).sort((a, z) => z[1].km - a[1].km);
  if (!c.length) continue;
  const [k, v] = c[0];
  if (v.km < 0.35 * L || (c[1] && c[1][1].km > 0.7 * v.km)) continue;
  got.set(s, k); names.push([s, v.w.name, v.w.cc]);
  if (v.dry > 0.6 * v.km) dry.push(s);
}
fs.writeFileSync(path.join(root, 'docs/data/osm-names.json.gz'), gzipSync(JSON.stringify({ source: '© přispěvatelé OpenStreetMap, ODbL 1.0, https://www.openstreetmap.org/copyright', names, dry }), { level: 9 }));
console.log(`úseků OSM ${ways}, doplněno názvů ${names.length}, občasných toků ${dry.length}`);
const near = (x, y) => { let q = -1, m = 1; for (let i = 0; i < n; i++) { const g = shp.get(back[i])[0], d = Math.abs(g[g.length - 2] - x) + Math.abs(g[g.length - 1] - y); if (d < m) { m = d; q = i; } } return q; };
const u = near(-2.002, 37.427), show = (s) => names.find((x) => x[0] === s)?.[1] ?? named.get(s)?.n ?? 'bezejmenný';
console.log('odkazovaný tok:', show(rs[u]), '→', show(rs[nx[rs[u]]]), '; Almanzora občasná:', dry.includes(rivers.find((r) => r.id === 'Q18041').s));
