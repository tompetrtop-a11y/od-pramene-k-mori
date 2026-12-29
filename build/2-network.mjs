// Z úseků HydroRIVERS sestaví strom toků, přiřadí názvy z Wikidat a očísluje úseky tak, že
//  * každá řeka je souvislý interval indexů [start, start+count), první je úsek u ústí,
//  * vše proti proudu od úseku i je souvislý interval [i, i+size[i]).
// Mapa pak zvýrazní celé povodí jedinou podmínkou na rozsah.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { readDbf, readShp } from './shp.mjs';

const root = path.resolve(import.meta.dirname, '..');
const base = path.join(root, 'raw/rivers/x/HydroRIVERS_v10_eu_shp/HydroRIVERS_v10_eu');
const wd = path.join(root, 'raw/wd');
const data = path.join(root, 'docs/data');
fs.mkdirSync(data, { recursive: true });

// ---------- síť ----------
const d = readDbf(base + '.dbf', ['HYRIV_ID', 'NEXT_DOWN', 'LENGTH_KM', 'UPLAND_SKM', 'DIS_AV_CMS', 'ENDORHEIC', 'HYBAS_L12']);
const n = d.HYRIV_ID.length;
const idx = new Map();
for (let i = 0; i < n; i++) idx.set(d.HYRIV_ID[i], i);
const next = new Int32Array(n).fill(-1);
for (let i = 0; i < n; i++) if (d.NEXT_DOWN[i]) next[i] = idx.get(d.NEXT_DOWN[i]) ?? -1;
const len = d.LENGTH_KM, area = d.UPLAND_SKM, q = d.DIS_AV_CMS;
const ups = Array.from({ length: n }, () => []);
for (let i = 0; i < n; i++) if (next[i] >= 0) ups[next[i]].push(i);
for (const u of ups) u.sort((a, b) => area[b] - area[a]);

// koncové body a prostorová mřížka vrcholů
const shp = readShp(base);
const ex = new Float64Array(n), ey = new Float64Array(n);
const G = 0.05, grid = new Map();
const key = (gx, gy) => gx * 100000 + gy;
for (let i = 0; i < n; i++) {
  const g = shp.get(i)[0], m = g.length;
  ex[i] = g[m - 2]; ey[i] = g[m - 1];
  let last = -1;
  for (let j = 0; j < m; j += 2) {
    const k = key(Math.floor((g[j] + 180) / G), Math.floor((g[j + 1] + 90) / G));
    if (k !== last) { let c = grid.get(k); if (!c) grid.set(k, (c = [])); if (c[c.length - 1] !== i) c.push(i); last = k; }
  }
}
// kontrola orientace geometrie (konec úseku = začátek následujícího)
{
  let ok = 0, tot = 0;
  for (let i = 0; i < n; i += 997) if (next[i] >= 0) { const g = shp.get(next[i])[0]; tot++; if (Math.hypot(g[0] - ex[i], g[1] - ey[i]) < 0.02) ok++; }
  console.log(`orientace po proudu: ${ok}/${tot}`);
}
const km = (x1, y1, x2, y2) => Math.hypot((x1 - x2) * 111.32 * Math.cos(((y1 + y2) / 2) * Math.PI / 180), (y1 - y2) * 110.57);
function near(x, y, r) { // úseky do r km, se vzdáleností
  const res = new Map(), dy = Math.ceil(r / 110 / G), dx = Math.ceil(r / (111 * Math.cos(y * Math.PI / 180)) / G);
  const gx = Math.floor((x + 180) / G), gy = Math.floor((y + 90) / G);
  for (let a = gx - dx; a <= gx + dx; a++) for (let b = gy - dy; b <= gy + dy; b++) for (const i of grid.get(key(a, b)) ?? []) {
    if (res.has(i)) continue;
    const g = shp.get(i)[0]; let m = 1e9;
    for (let j = 0; j < g.length; j += 2) m = Math.min(m, km(x, y, g[j], g[j + 1]));
    if (m <= r) res.set(i, m);
  }
  return res;
}

// ---------- Wikidata ----------
const R = new Map();
for (const f of fs.readdirSync(wd)) {
  const m = f.match(/^([A-Z]{2})-(coords|names|facts)(?:-sub)?\.json$/);
  if (!m) continue;
  for (const o of JSON.parse(fs.readFileSync(path.join(wd, f)))) {
    let r = R.get(o.r);
    if (!r) R.set(o.r, (r = { id: o.r, cc: new Set(), src: [], mou: [], any: [], par: new Set(), len: [], area: [] }));
    r.cc.add(m[1]);
    if (m[2] === 'coords') {
      const p = o.c.match(/point\((\S+) (\S+)\)/i); if (!p) continue;
      (o.part === 'Q7376362' ? r.src : o.part === 'Q1233637' ? r.mou : r.any).push([+p[1], +p[2]]);
    } else if (m[2] === 'names') { r.cs ??= o.cs; r.en ??= o.en; r.loc ??= o.loc; } else {
      if (o.m) r.par.add(o.m);
      if (o.len) r.len.push(o.len / 1000);
      if (o.area) r.area.push(o.area / 1e6);
    }
  }
}
const isName = (s) => s && !/^Q\d+$/.test(s);
const rivers = [...R.values()].filter((r) => isName(r.cs) || isName(r.en) || isName(r.loc));
const med = (a) => (a.length ? [...a].sort((x, y) => x - y)[a.length >> 1] : 0);
for (const r of rivers) { r.L = Math.max(0, ...r.len); r.A = med(r.area); }

// odchylka od známé délky a plochy; 0 = sedí, >1 = nedůvěryhodné
function misfit(r, L, A) {
  let e = 0;
  // Wikidata mívají více hodnot (celý tok, část ve státě), rozhoduje nejbližší
  const off = (vals, x, k) => Math.min(...vals.map((v) => Math.abs(Math.log((x + k) / (v + k)))));
  if (r.len.length) e = Math.max(e, off(r.len, L, 3) / 0.7);
  if (r.area.length) e = Math.max(e, off(r.area, A, 10) / 0.9);
  // bez známé plochy: krátký potok nemůže mít obří povodí (Hackův zákon s rezervou)
  else if (A > 50 + 4 * (Math.max(3, r.L || L) / 1.4) ** 1.67) e = 9;
  return e;
}

function trace(r, avoid) { // pramen → po proudu → místo nejblíže ústí
  let best = null;
  for (const m of r.mou.length ? r.mou : r.any) for (const s of r.src) {
    for (const [i0, ds] of near(s[0], s[1], 9)) {
      if (avoid?.has(i0)) continue;
      let L = 0, bd = 1e9, bi = -1, bL = 0;
      for (let i = i0, k = 0; i >= 0; i = next[i], k++) {
        L += len[i];
        let dm = km(m[0], m[1], ex[i], ey[i]);
        // soutok, kde je tento tok menší, je přirozený konec
        if (next[i] >= 0 && ups[next[i]][0] !== i) dm -= 1.5;
        if (dm < bd) { bd = dm; bi = i; bL = L; }
        if (dm > bd + 400) break;
      }
      let tol = Math.max(4, Math.min(20, bL * 0.05));
      // síť končí na začátku estuáru, Wikidata až na otevřeném moři (Labe: Hamburk × Cuxhaven)
      if (bi >= 0 && next[bi] < 0 && (r.len.length || r.area.length)) tol = Math.max(tol, Math.min(130, bL * 0.15));
      if (bi < 0 || bd > tol) continue;
      const mf = misfit(r, bL, area[bi]);
      if (mf > 1) continue;
      const score = ds + 1.5 * Math.max(0, bd) + 2 * mf + 1.5 * Math.max(0, Math.log(area[i0] / 40));
      if (!best || score < best.score) best = { r, score, from: i0, to: bi, L: bL };
    }
  }
  return best;
}
if (process.env.DBG) { const [x, y] = process.env.DBG.split(',').map(Number); let b = -1; for (const [i] of near(x, y, 3)) if (b < 0 || area[i] > area[b]) b = i; for (let k = 0; b >= 0; b = next[b], k++) if (next[b] < 0 || k % 40 === 0) console.log(area[b], ex[b].toFixed(3), ey[b].toFixed(3)); process.exit(); }
let t = Date.now();
const paths = [];
const rest = [];
for (const r of rivers) { const p = r.src.length ? trace(r) : null; if (p) paths.push(p); else rest.push(r); }
console.log(`řek s názvem ${rivers.length}, trasováno od pramene ${paths.length}, ${Date.now() - t} ms`);

// ---------- přidělení úseků, delší řeky první ----------
const own = new Int32Array(n).fill(-1);
const riv = [];
function claim(p) {
  const seg = []; let L = 0;
  for (let i = p.from; i >= 0 && own[i] < 0; i = next[i]) { seg.push(i); L += len[i]; if (i === p.to) break; }
  if (!seg.length || L < p.L * 0.5) return false;
  const id = riv.length;
  for (const i of seg) own[i] = id;
  riv.push({ r: p.r, top: seg[0], bot: seg[seg.length - 1] });
  return true;
}
paths.sort((a, b) => b.L - a.L);
// Prameny sousedních řek bývají pár km od sebe (Labe × Jizera). Když delší řeka zabere tok jiné
// doložené řece, zkusí se pro ni jiný pramenný úsek.
let moved = 0;
for (let round = 0; round < 6; round++) {
  const by = new Int32Array(n).fill(-1);
  let change = 0;
  paths.forEach((p, k) => {
    let free = 0, i = p.from;
    for (; by[i] < 0; i = next[i]) { by[i] = k; free += len[i]; if (i === p.to) return; }
    const B = paths[by[i]];
    if (p.L < 25 || free > p.L * 0.5 || B.done || B === p || !(p.r.len.length || p.r.area.length)) return;
    const mine = new Set(); for (let m = p.from; ; m = next[m]) { mine.add(m); if (m === p.to) break; }
    // jen když B prochází p až k jejímu ústí, tedy opravdu přichází z jejího povodí
    let through = false; for (let m = B.from; m >= 0; m = next[m]) { if (m === p.to) through = true; if (m === B.to) break; }
    if (!through || B.to === p.to) return;
    const bad = new Set(mine);
    for (const [c] of near(ex[B.from], ey[B.from], 25)) { let m = c; for (let s = 0; m >= 0 && s < 400 && !mine.has(m); s++) m = next[m]; if (m >= 0 && mine.has(m)) bad.add(c); }
    const alt = trace(B.r, bad);
    if (alt && alt.score < B.score + 9) { Object.assign(B, alt); change++; moved++; } else B.done = true;
  });
  if (!change) break;
  paths.sort((a, b) => b.L - a.L);
}
console.log(`přesunuto pramenů ${moved}`);
let dropped = 0;
for (const p of paths) if (!claim(p)) { dropped++; rest.push(p.r); }

// řeky bez pramene (nebo neúspěšné): od ústí proti proudu největším přítokem, jen když sedí délka či plocha nebo recipient
const byId = new Map(riv.map((v, i) => [v.r.id, i]));
// Souřadnice ústí bývají chybné (Morava ji má u soutoku s Dyjí). Když řeka končí v bezejmenném úseku,
// který dál vede do jejího uvedeného recipientu, patří jí celý. Větší řeky mají přednost.
const joined = [];
function join() {
  const ids = riv.map((_, i) => i).sort((a, b) => area[riv[b].bot] - area[riv[a].bot]);
  for (const id of ids) {
    const v = riv[id], seg = []; let i = next[v.bot];
    while (i >= 0 && own[i] < 0) { seg.push(i); i = next[i]; }
    if (!seg.length || i < 0 || !v.r.par.has(riv[own[i]].r.id)) continue;
    let L = 0, add = 0; for (let k = v.top; k !== next[v.bot]; k = next[k]) L += len[k];
    for (const k of seg) add += len[k];
    const end = seg[seg.length - 1];
    if (misfit(v.r, L + add, area[end]) > 1) continue;
    // jen když se tím řeka přiblíží známé ploše (či aspoň délce); jinak by přítok pohltil společný tok (Radbuza × Berounka)
    const off = (vals, x) => Math.min(...vals.map((y) => Math.abs(Math.log(x / y))));
    const [vals, was, now] = v.r.area.length ? [v.r.area, area[v.bot], area[end]] : [v.r.len, L, L + add];
    if (vals.length ? off(vals, now) > off(vals, was) + 0.02 : area[end] > 1.3 * area[v.bot] || add > 5) continue;
    for (const k of seg) own[k] = id;
    v.bot = end;
    if (add > 5) joined.push([v.r.cs ?? v.r.loc ?? v.r.en, Math.round(add)]);
  }
}
join();
let second = 0;
rest.sort((a, b) => b.L - a.L || b.A - a.A);
for (const r of rest) {
  if (byId.has(r.id)) continue;
  let best = null;
  const pts = [...r.mou.map((p) => [...p, 0]), ...r.any.map((p) => [...p, 1])];
  // velké řeky s estuárem (Seina): síť končí i desítky km před udaným ústím
  const wide = r.L > 150 && r.A > 0 ? 60 : 4;
  for (const [x, y, guess] of pts) for (const [i] of near(x, y, wide)) {
    if (own[i] >= 0) continue;
    let dm = km(x, y, ex[i], ey[i]);
    if (dm > 4) { if (dm > wide || next[i] >= 0) continue; dm = 4 + dm / 15; }
    const pid = next[i] >= 0 && own[next[i]] >= 0 ? riv[own[next[i]]].r.id : null;
    const parentOk = pid && r.par.has(pid);
    if (!r.L && !r.A && !(parentOk && dm < 1.5)) continue;
    if (guess && !parentOk && !(r.L && r.A)) continue;
    let L = len[i], top = i;
    for (;;) { const u = ups[top].find((k) => own[k] < 0); if (u === undefined || (r.L && L + len[u] / 2 > r.L)) break; top = u; L += len[u]; }
    const mf = misfit(r, L, area[i]);
    if (mf > 0.8) continue;
    const score = dm + 4 * mf - (parentOk ? 2 : 0);
    if (!best || score < best.score) best = { r, score, from: top, to: i, L };
  }
  if (best && claim(best)) { byId.set(r.id, riv.length - 1); second++; }
}
console.log(`zahozeno překryvů ${dropped}, doplněno od ústí ${second}, pojmenovaných řek ${riv.length}`);

join();
joined.sort((a, b) => b[1] - a[1]);
console.log(`dovedeno k recipientu (nad 5 km) ${joined.length}: ${joined.slice(0, 25).map((x) => x.join(' ')).join(', ')}`);

// drobné prodloužení: k pramenům a k soutoku/moři
riv.forEach((v, id) => {
  while (area[v.top] < 80) { const u = ups[v.top].find((k) => own[k] < 0); if (u === undefined) break; own[u] = id; v.top = u; }
  // nahoru až k velkému soutoku, za kterým řeka získala jméno (Mže + Radbuza = Berounka)
  for (;;) { const u = ups[v.top][0]; if (u === undefined || own[u] >= 0 || area[u] < 0.8 * area[v.top]) break; own[u] = id; v.top = u; }
});
riv.forEach((v, id) => {
  const ext = []; let L = 0, i = v.bot;
  while (next[i] >= 0 && own[next[i]] < 0 && ups[next[i]][0] === i && area[next[i]] < 1.3 * area[i]) { i = next[i]; ext.push(i); L += len[i]; if (L > 15) break; }
  if (L <= 15) { for (const k of ext) own[k] = id; if (ext.length) v.bot = ext[ext.length - 1]; }
});

// ---------- očíslování ----------
const newIdx = new Int32Array(n), order = new Int32Array(n), rs = new Int32Array(n);
let c = 0;
// Řeky končící v téže bezodtoké ploše (Kaspické moře) jdou za sebou, takže i její povodí je jeden interval.
const lakes = JSON.parse(fs.readFileSync(path.join(root, 'raw/lakes/net.json')));
const first = lakes.flatMap((l) => l.term), seen = new Set(first);
const rootsOrder = [...first]; for (let o = 0; o < n; o++) if (next[o] < 0 && !seen.has(o)) rootsOrder.push(o);
for (const o of rootsOrder) {
  const st = [[o, -1]];
  while (st.length) {
    const [i, head] = st.pop();
    const me = c++; newIdx[i] = me; order[me] = i;
    const h = head < 0 ? me : head; rs[me] = h;
    // pokračování téže řeky; u bezejmenných největší volný přítok
    const cont = own[i] >= 0 ? ups[i].find((k) => own[k] === own[i]) : ups[i][0] !== undefined && own[ups[i][0]] < 0 ? ups[i][0] : undefined;
    for (const k of ups[i]) if (k !== cont) st.push([k, -1]);
    if (cont !== undefined) st.push([cont, h]);
  }
}
const nx = new Int32Array(n), size = new Int32Array(n).fill(1);
for (let k = 0; k < n; k++) nx[k] = next[order[k]] < 0 ? -1 : newIdx[next[order[k]]];
for (let k = n - 1; k >= 0; k--) if (nx[k] >= 0) size[nx[k]] += size[k];

const f32 = (fn) => Float32Array.from({ length: n }, (_, k) => fn(order[k]));
const parts = [nx, size, rs, f32((i) => len[i]), f32((i) => area[i]), f32((i) => q[i]), f32((i) => ex[i]), f32((i) => ey[i])];
fs.writeFileSync(path.join(root, 'raw/reaches.bin'), Buffer.concat(parts.map((a) => Buffer.from(a.buffer))));
// Verze pro web: celá čísla, sousední hodnoty jako rozdíly a bajty po rovinách se dobře komprimují (rozbaluje app.js).
const int = (fn) => Int32Array.from({ length: n }, (_, k) => fn(k));
const cols = [int((k) => k - nx[k]), size, int((k) => k - rs[k]), int((k) => Math.round(len[order[k]] * 100)), int((k) => Math.round(area[order[k]] * 10)),
  int((k) => Math.round(q[order[k]] * 1000)), ...[ex, ey].map((a) => { const v = int((k) => Math.round(a[order[k]] * 1000)); return int((k) => v[k] - (k ? v[k - 1] : 0)); })];
const plane = Buffer.alloc(cols.length * n * 4);
cols.forEach((a, c) => { for (let k = 0; k < n; k++) { const z = (a[k] << 1) ^ (a[k] >> 31); for (let b = 0; b < 4; b++) plane[(c * 4 + b) * n + k] = (z >>> (8 * b)) & 255; } });
fs.writeFileSync(path.join(data, 'reaches.gz'), gzipSync(plane, { level: 9 }));
fs.writeFileSync(path.join(root, 'raw/order.bin'), Buffer.from(newIdx.buffer));

// ---------- kam ústí řeky, které už dál nepokračují ----------
const out = riv.map((v) => {
  const s = newIdx[v.bot], r = v.r;
  return { s, r, end: nx[s] < 0 ? [...r.par].filter((m) => !byId.has(m)) : [], endo: nx[s] < 0 && d.ENDORHEIC[v.bot] ? 1 : 0 };
});
const seas = [...new Set(out.flatMap((o) => o.end))];
const seaFile = path.join(wd, 'seas.json');
const seaNames = fs.existsSync(seaFile) ? JSON.parse(fs.readFileSync(seaFile)) : {};
const miss = seas.filter((s) => !(s in seaNames));
for (let i = 0; i < miss.length; i += 50) {
  const ids = miss.slice(i, i + 50);
  const j = await (await fetch(`https://www.wikidata.org/w/api.php?action=wbgetentities&format=json&props=labels&languages=cs|en|mul&ids=${ids.join('|')}`, { headers: { 'User-Agent': 'river-explorer/0.1' } })).json();
  for (const id of ids) { const l = j.entities?.[id]?.labels ?? {}; seaNames[id] = (l.cs ?? l.en ?? l.mul)?.value ?? null; }
}
fs.writeFileSync(seaFile, JSON.stringify(seaNames));

const json = out.map(({ s, r, end, endo }) => {
  const names = [r.cs, r.loc, r.en].filter(isName);
  let sum = 0; for (let k = s; k < n && rs[k] === s; k++) sum += len[order[k]];
  // síť na 500m mřížce meandry zkracuje; z více údajů vezmi nejdelší, který jí ještě odpovídá (celý tok, ne část)
  const fit = r.len.filter((v) => v > sum * 0.85 && v < sum * 1.35);
  const L = fit.length ? Math.max(...fit) : r.len.length ? r.len.reduce((a, b) => (Math.abs(Math.log(b / sum)) < Math.abs(Math.log(a / sum)) ? b : a)) : 0;
  return { s, id: r.id, n: names[0], alt: [...new Set(names)].slice(1), cc: [...r.cc], L: Math.round(L * 10) / 10, A: Math.round(r.A), end: end.map((m) => seaNames[m]).filter(Boolean).sort((a, b) => /moře/i.test(b) - /moře/i.test(a))[0], endo: endo || undefined };
});
fs.writeFileSync(path.join(root, 'raw/rivers.json'), JSON.stringify({ n, rivers: json }));
fs.writeFileSync(path.join(data, 'rivers.json.gz'), gzipSync(JSON.stringify({ n, rivers: json }), { level: 9 }));

// ---------- vodní plochy ----------
const ISO = { Albania: 'AL', Armenia: 'AM', Austria: 'AT', Azerbaijan: 'AZ', Belarus: 'BY', Belgium: 'BE', 'Bosnia and Herzegovina': 'BA', Bulgaria: 'BG', Croatia: 'HR', Cyprus: 'CY', 'Czech Republic': 'CZ', Czechia: 'CZ', Denmark: 'DK', Estonia: 'EE', Finland: 'FI', France: 'FR', Georgia: 'GE', Germany: 'DE', Greece: 'GR', Hungary: 'HU', Iceland: 'IS', Iran: 'IR', Iraq: 'IQ', Ireland: 'IE', Israel: 'IL', Italy: 'IT', Jordan: 'JO', Kazakhstan: 'KZ', Kosovo: 'XK', Kuwait: 'KW', Latvia: 'LV', Lebanon: 'LB', Lithuania: 'LT', Luxembourg: 'LU', Macedonia: 'MK', 'North Macedonia': 'MK', Moldova: 'MD', Montenegro: 'ME', Netherlands: 'NL', Norway: 'NO', Oman: 'OM', Poland: 'PL', Portugal: 'PT', Qatar: 'QA', Romania: 'RO', Russia: 'RU', 'Saudi Arabia': 'SA', Serbia: 'RS', 'Republic of Serbia': 'RS', Egypt: 'EG', Pakistan: 'PK', Bahrain: 'BH', 'Northern Cyprus': 'CY', Slovakia: 'SK', Slovenia: 'SI', Spain: 'ES', Sweden: 'SE', Switzerland: 'CH', Syria: 'SY', Turkey: 'TR', Turkmenistan: 'TM', Ukraine: 'UA', 'United Arab Emirates': 'AE', 'United Kingdom': 'GB', Uzbekistan: 'UZ', Yemen: 'YE', Afghanistan: 'AF' };
const cap = (s) => s && s[0].toUpperCase() + s.slice(1);
const badCountry = new Set();
const web = lakes.map((l) => {
  const w = l.w ?? {}, nm = [w.cs, w.mul, w.en, w.any].filter(isName).map(cap), all = [...new Set(nm.length ? nm : l.hl ? [l.hl] : [])];
  if (l.country && !ISO[l.country]) badCountry.add(l.country);
  const r = { h: l.h, w: w.id, n: all[0], alt: all.length > 1 ? all.slice(1) : undefined, cc: ISO[l.country], A: Math.round(l.A * 100) / 100, V: Math.round(l.V * 100) / 100, e: l.vs === 3 ? 1 : undefined, D: l.D, z: l.z, k: l.type > 1 ? l.type : undefined, b: l.bb };
  // Tuz a Kara-Bogaz-Gol jsou mělké (řádově metry), zdroj jim ale dává průměrnou hloubku 45 a 101 m.
  if (['Tuz', 'Kara-Bogaz-Gol'].includes(r.n) && l.A > 1000) r.V = r.D = 0;
  if (l.o >= 0) r.o = newIdx[l.o];
  if (l.term.length) { const t = l.term.map((i) => newIdx[i]); r.a = Math.min(...t); r.c = Math.max(...t.map((i) => i + size[i])); }
  if (l.o < 0 && !l.term.length) { r.W = Math.round(l.W * 10) / 10; r.q = l.q; }
  // Pojmenovaná řeka často končí či začíná pár úseků od břehu (Sarca → Gardské jezero → Mincio).
  if (l.o >= 0) {
    r.i = [...new Set(l.inf.map((i0) => { for (let i = i0, k = 0; i !== undefined && k < 8; k++) { if (own[i] >= 0) return newIdx[i]; const u = ups[i][0]; if (u === undefined || area[u] < 0.75 * area[i0]) break; i = u; } return newIdx[i0]; }))];
    if (own[l.o] < 0) for (let i = next[l.o], k = 0; i >= 0 && k < 12 && area[i] < 1.35 * area[l.o]; i = next[i], k++) if (own[i] >= 0) { r.f = newIdx[riv[own[i]].bot]; break; }
  }
  return r;
});
if (badCountry.size) console.log('neznámé země', [...badCountry].join(', '));
fs.writeFileSync(path.join(root, 'raw/lakes.json'), JSON.stringify(web));
fs.writeFileSync(path.join(data, 'lakes.json.gz'), gzipSync(JSON.stringify(web), { level: 9 }));
console.log(`vodních ploch ${web.length}, s názvem ${web.filter((l) => l.n).length}`);
console.log(`úseků ${n}, řek ${json.length}, celkem ${((Date.now() - t) / 1000).toFixed(0)} s`);
