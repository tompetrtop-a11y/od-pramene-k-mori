// Vyrobí vektorové dlaždice (MVT): vrstva "r" = úseky řek, vrstva "b" = dílčí povodí.
// Obě nesou atribut i = index úseku; u povodí je to úsek, kterým z něj voda odtéká.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { readDbf, readShp, lazyShp } from './shp.mjs';

const root = path.resolve(import.meta.dirname, '..');
const tilesDir = path.join(root, 'docs/tiles');
const rb = path.join(root, 'raw/rivers/x/HydroRIVERS_v10_eu_shp/HydroRIVERS_v10_eu');
const bb = path.join(root, 'raw/basins/x/hybas_eu_lev12_v1c');
const buf = fs.readFileSync(path.join(root, 'raw/order.bin'));
const newIdx = new Int32Array(buf.buffer, buf.byteOffset, buf.length / 4);
const t0 = Date.now();

const rd = readDbf(rb + '.dbf', ['UPLAND_SKM', 'DIS_AV_CMS', 'HYBAS_L12']);
const bd = readDbf(bb + '.dbf', ['HYBAS_ID', 'SUB_AREA']);

// ---------- protobuf ----------
class W {
  constructor() { this.a = new Uint8Array(256); this.p = 0; }
  need(k) { if (this.p + k > this.a.length) { const b = new Uint8Array(Math.max(this.a.length * 2, this.p + k)); b.set(this.a); this.a = b; } }
  v(x) { this.need(5); while (x > 127) { this.a[this.p++] = (x & 127) | 128; x >>>= 7; } this.a[this.p++] = x; }
  bytes(tag, w) { this.v(tag); this.v(w.p); this.need(w.p); this.a.set(w.a.subarray(0, w.p), this.p); this.p += w.p; }
  str(tag, s) { const b = Buffer.from(s); this.v(tag); this.v(b.length); this.need(b.length); this.a.set(b, this.p); this.p += b.length; }
}
const zz = (x) => ((x << 1) ^ (x >> 31)) >>> 0;

function layer(name, extent, type, feats, keys) {
  const L = new W(), vals = new Map(), g = new W(), f = new W(), tg = new W();
  L.v(0x78); L.v(2); L.str(0x0a, name);
  for (const ft of feats) {
    g.p = 0; let cx = 0, cy = 0;
    for (const p of ft.g) {
      const m = p.length / 2;
      g.v(9); g.v(zz(p[0] - cx)); g.v(zz(p[1] - cy)); cx = p[0]; cy = p[1];
      g.v(((m - 1) << 3) | 2);
      for (let j = 2; j < p.length; j += 2) { g.v(zz(p[j] - cx)); g.v(zz(p[j + 1] - cy)); cx = p[j]; cy = p[j + 1]; }
      if (type === 3) g.v(15);
    }
    tg.p = 0;
    ft.v.forEach((x, k) => { let id = vals.get(x); if (id === undefined) vals.set(x, (id = vals.size)); tg.v(k); tg.v(id); });
    f.p = 0; f.bytes(0x12, tg); f.v(0x18); f.v(type); f.bytes(0x22, g);
    L.bytes(0x12, f);
  }
  for (const k of keys) L.str(0x1a, k);
  const w = new W();
  for (const x of vals.keys()) { w.p = 0; w.v(0x28); w.v(x); L.bytes(0x22, w); }
  L.v(0x28); L.v(extent);
  const T = new W(); T.bytes(0x1a, L);
  return Buffer.from(T.a.buffer, 0, T.p);
}

// ---------- geometrie do Mercatoru 0..1 ----------
const merc = (parts) => parts.map((p) => {
  const o = new Float64Array(p.length);
  for (let j = 0; j < p.length; j += 2) { o[j] = p[j] / 360 + 0.5; const s = Math.sin(p[j + 1] * Math.PI / 180); o[j + 1] = 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); }
  return o;
});
const box = (ps) => { let a = 9, b = 9, c = -9, d = -9; for (const p of ps) for (let j = 0; j < p.length; j += 2) { a = Math.min(a, p[j]); c = Math.max(c, p[j]); b = Math.min(b, p[j + 1]); d = Math.max(d, p[j + 1]); } return [a, b, c, d]; };

const rs = readShp(rb), n = rs.n;
const reach = Array.from({ length: n }, (_, i) => { const g = merc(rs.get(i)); return { g, b: box(g), area: rd.UPLAND_SKM[i], v: [newIdx[i], Math.max(0, Math.round(10 * Math.log10(1 + rd.DIS_AV_CMS[i])))] }; });

// odtokový úsek každého povodí = úsek s největší sběrnou plochou uvnitř
const outlet = new Map();
for (let i = 0; i < n; i++) { const h = rd.HYBAS_L12[i], o = outlet.get(h); if (o === undefined || rd.UPLAND_SKM[i] > rd.UPLAND_SKM[o]) outlet.set(h, i); }
const bs = readShp(bb), basin = [];
for (let i = 0; i < bs.n; i++) { const o = outlet.get(bd.HYBAS_ID[i]); if (o === undefined) continue; const g = merc(bs.get(i)); basin.push({ g, b: box(g), v: [newIdx[o]], area: bd.SUB_AREA[i] }); }
fs.writeFileSync(path.join(root, 'docs/data/basins.bin'), Buffer.concat([Buffer.from(Int32Array.from(basin, (b) => b.v[0]).buffer), Buffer.from(Float32Array.from(basin, (b) => b.area).buffer)]));
console.log(`načteno: ${n} úseků, ${basin.length} povodí s řekou z ${bs.n}, ${((Date.now() - t0) / 1000).toFixed(0)} s`);

// vodní plochy; atribut i = pořadí v lakes.json
const getLake = lazyShp(path.join(root, 'raw/lakes/x/HydroLAKES_polys_v10_shp/HydroLAKES_polys_v10'));
const lake = JSON.parse(fs.readFileSync(path.join(root, 'raw/lakes/net.json'))).map((l, i) => { const g = merc(getLake(l.rec)); return { g, b: box(g), A: l.A, v: [i] }; });
console.log(`vodních ploch ${lake.length}`);
const LMIN = { 3: 150, 4: 40, 5: 8, 6: 1, 7: 0 };

// ---------- dlaždice ----------
const MIN = { 3: 5000, 4: 1500, 5: 300, 6: 70, 7: 0 };
const BEXT = { 3: 512, 4: 1024, 5: 2048, 6: 2048, 7: 4096 };

function quant(parts, z, x, y, ext, poly) {
  const s = 2 ** z * ext, ox = x * ext, oy = y * ext, res = [];
  for (const p of parts) {
    const o = [];
    const m = poly ? p.length - 2 : p.length; // prstenec bez uzavíracího bodu
    for (let j = 0; j < m; j += 2) {
      const a = Math.round(p[j] * s) - ox, b = Math.round(p[j + 1] * s) - oy, k = o.length;
      if (k && o[k - 2] === a && o[k - 1] === b) continue;
      // vynech body ležící na přímce
      if (k >= 4 && (o[k - 2] - o[k - 4]) * (b - o[k - 1]) === (o[k - 1] - o[k - 3]) * (a - o[k - 2]) && (o[k - 2] - o[k - 4]) * (a - o[k - 2]) + (o[k - 1] - o[k - 3]) * (b - o[k - 1]) > 0) { o[k - 2] = a; o[k - 1] = b; continue; }
      o.push(a, b);
    }
    if (o.length >= (poly ? 6 : 4)) res.push(o);
  }
  return res;
}
function bin(items, z, pred) {
  const T = new Map(), k = 2 ** z, e = 0.01;
  for (const it of items) if (pred(it)) {
    const [a, b, c, d] = it.b;
    for (let x = Math.floor(a * k - e); x <= Math.floor(c * k + e); x++) for (let y = Math.floor(b * k - e); y <= Math.floor(d * k + e); y++) { const id = x + '/' + y; let t = T.get(id); if (!t) T.set(id, (t = [])); t.push(it); }
  }
  return T;
}
// Komprimuje se už tady a rozbaluje v prohlížeči, takže nezáleží na nastavení hostingu.
fs.rmSync(tilesDir, { recursive: true, force: true });
const list = [];
let files = 0, bytes = 0;
for (const z of [3, 4, 5, 6, 7]) {
  const A = bin(reach, z, (r) => r.area >= MIN[z]), B = bin(basin, z, () => true), C = bin(lake, z, (l) => l.A >= LMIN[z]);
  for (const id of new Set([...A.keys(), ...B.keys(), ...C.keys()])) {
    const [x, y] = id.split('/').map(Number), E = BEXT[z];
    const fr = (A.get(id) ?? []).map((r) => ({ v: r.v, g: quant(r.g, z, x, y, 4096, false) })).filter((f) => f.g.length);
    const fb = (B.get(id) ?? []).map((r) => ({ v: r.v, g: quant(r.g, z, x, y, E, true) })).filter((f) => f.g.length);
    const fl = (C.get(id) ?? []).map((r) => ({ v: r.v, g: quant(r.g, z, x, y, 4096, true) })).filter((f) => f.g.length);
    if (!fr.length && !fb.length && !fl.length) continue;
    const o = gzipSync(Buffer.concat([layer('b', E, 3, fb, ['i']), layer('r', 4096, 2, fr, ['i', 'w']), layer('l', 4096, 3, fl, ['i'])]), { level: 9 });
    list.push(`${z}/${id}`);
    fs.mkdirSync(path.join(tilesDir, String(z), String(x)), { recursive: true });
    fs.writeFileSync(path.join(tilesDir, String(z), String(x), y + '.pbf.gz'), o);
    files++; bytes += o.length;
  }
  console.log(`z${z} hotovo, ${files} souborů, ${(bytes / 1e6).toFixed(0)} MB, ${((Date.now() - t0) / 1000).toFixed(0)} s`);
}
fs.writeFileSync(path.join(root, 'docs/data/tiles.json'), JSON.stringify(list));
