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
