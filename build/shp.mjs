// Minimální čtečka shapefile (.shp/.shx/.dbf) bez závislostí.
import fs from 'node:fs';

export function readDbf(file, wanted) {
  const b = fs.readFileSync(file);
  const n = b.readUInt32LE(4), head = b.readUInt16LE(8), rec = b.readUInt16LE(10);
  const out = {};
  for (let p = 32, off = 1; b[p] !== 13; p += 32) {
    const name = b.toString('latin1', p, p + 11).replace(/\0.*/, ''), len = b[p + 16];
    if (wanted.includes(name)) {
      const a = new Float64Array(n);
      for (let i = 0; i < n; i++) { const s = head + i * rec + off; a[i] = Number(b.toString('latin1', s, s + len)); }
      out[name] = a;
    }
    off += len;
  }
  return out;
}

// Vrací { n, get(i) }, kde get(i) je pole částí a každá část je Float64Array [x,y,x,y,…]
export function readShp(base) {
  const b = fs.readFileSync(base + '.shp'), x = fs.readFileSync(base + '.shx');
  const n = (x.length - 100) / 8;
  return {
    n,
    get(i) {
      const p = x.readInt32BE(100 + i * 8) * 2 + 8;
      if (b.readInt32LE(p) === 0) return [];
      const np = b.readInt32LE(p + 36), nv = b.readInt32LE(p + 40), v = p + 44 + np * 4, parts = [];
      for (let k = 0; k < np; k++) {
        const s = b.readInt32LE(p + 44 + k * 4), e = k + 1 < np ? b.readInt32LE(p + 48 + k * 4) : nv;
        const a = new Float64Array((e - s) * 2);
        for (let j = 0; j < a.length; j++) a[j] = b.readDoubleLE(v + s * 16 + j * 8);
        parts.push(a);
      }
      return parts;
    },
  };
}

// HydroLAKES je příliš velký na načtení celý: atributy se čtou po blocích, polygony po jednom.
export function readLakes(file, keep) {
  const fd = fs.openSync(file, 'r'), hd = Buffer.alloc(4096); fs.readSync(fd, hd, 0, 4096, 0);
  const n = hd.readUInt32LE(4), head = hd.readUInt16LE(8), rec = hd.readUInt16LE(10), F = [], CH = 20000, b = Buffer.alloc(rec * CH), out = [];
  for (let p = 32, off = 1; hd[p] !== 13; p += 32) { F.push([hd.toString('latin1', p, p + 11).replace(/\0.*/, ''), off, hd[p + 16], hd[p + 11] === 67]); off += hd[p + 16]; }
  const f = Object.fromEntries(F.map((x) => [x[0], x]));
  const val = (i, [, o, l, text]) => { const s = b.toString('utf8', i * rec + o, i * rec + o + l).trim(); return text ? s : Number(s); };
  for (let s = 0; s < n; s += CH) {
    const m = Math.min(CH, n - s); fs.readSync(fd, b, 0, rec * m, head + s * rec);
    for (let i = 0; i < m; i++) if (keep([val(i, f.Pour_long), val(i, f.Pour_lat)])) out.push({ rec: s + i, ...Object.fromEntries(F.map((x) => [x[0], val(i, x)])) });
  }
  fs.closeSync(fd);
  return out;
}
export function lazyShp(base) {
  const fd = fs.openSync(base + '.shp', 'r'), x = fs.readFileSync(base + '.shx');
  return (i) => {
    const L = x.readInt32BE(104 + i * 8) * 2, b = Buffer.alloc(L);
    fs.readSync(fd, b, 0, L, x.readInt32BE(100 + i * 8) * 2 + 8);
    if (b.readInt32LE(0) === 0) return [];
    const np = b.readInt32LE(36), nv = b.readInt32LE(40), v = 44 + np * 4, parts = [];
    for (let k = 0; k < np; k++) {
      const s = b.readInt32LE(44 + k * 4), e = k + 1 < np ? b.readInt32LE(48 + k * 4) : nv, a = new Float64Array((e - s) * 2);
      for (let j = 0; j < a.length; j++) a[j] = b.readDoubleLE(v + s * 16 + j * 8);
      parts.push(a);
    }
    return parts;
  };
}
