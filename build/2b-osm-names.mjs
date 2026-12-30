// Podle skutečných tras v OpenStreetMap (raw/osm/*.tsv) doplní názvy bezejmenných toků, vrátí na správné místo
// řeky, které krok 2 bez známého pramene zavedl do cizí větve (Alfambra × Guadalaviar), a označí občasné toky.
// Síť ani číslování se nemění. Výstup docs/data/osm-names.json.gz je samostatná databáze pod licencí ODbL,
// raw/rivers-final.json je výsledný seznam řek pro kontrolu.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import { readShp } from './shp.mjs';

const root = path.resolve(import.meta.dirname, '..');
const DIST = 0.8, COV = 0.35, RATIO = 0.7; // km od toku; podíl délky, který název musí pokrýt; největší podíl druhého názvu
const { n, rivers } = JSON.parse(fs.readFileSync(path.join(root, 'raw/rivers.json')));
const buf = fs.readFileSync(path.join(root, 'raw/reaches.bin')), b = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length);
const [nx, , rs] = [0, 1, 2].map((k) => new Int32Array(b, k * n * 4, n)), [len, area, , X, Y] = [3, 4, 5, 6, 7].map((k) => new Float32Array(b, k * n * 4, n));
const o = fs.readFileSync(path.join(root, 'raw/order.bin')), order = new Int32Array(o.buffer.slice(o.byteOffset, o.byteOffset + o.length));
const back = new Int32Array(n); order.forEach((v, raw) => { back[v] = raw; });
const named = new Map(rivers.map((r) => [r.s, r]));

// ---------- porovnání názvů: bez obecných slov, s tolerancí drobných rozdílů v pravopisu ----------
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const generic = new Set('rio riu rivera fiume torrente torrent fosso rambla barranco barranc arroyo ruisseau riviere le la les el il lo l de del della di da du des d a river stream brook bach potok reka rijeka riviere cayi deresi irmagi nehri an aen the река потік річка рака ποταμος'.split(' '));
const core = (s) => { const w = fold(s).split(/[^\p{L}\p{N}]+/u).filter(Boolean); return w.filter((x) => !generic.has(x)).join('') || w.join(''); };
const lev = (a, c) => { let p = [...Array(c.length + 1).keys()]; for (let i = 1; i <= a.length; i++) { const r = [i]; for (let j = 1; j <= c.length; j++) r[j] = Math.min(p[j] + 1, r[j - 1] + 1, p[j - 1] + (a[i - 1] === c[j - 1] ? 0 : 1)); p = r; } return p[c.length]; };
const same = (a, c) => { a = core(a); c = core(c); return a === c || (Math.min(a.length, c.length) > 3 && (a.includes(c) || c.includes(a) || lev(a, c) <= Math.max(a.length, c.length) * 0.25)); };
const script = (s) => (/\p{Script=Cyrillic}/u.test(s) ? 'c' : /\p{Script=Greek}/u.test(s) ? 'g' : /\p{Script=Latin}/u.test(s) ? 'l' : 'x');

// ---------- Wikidata: české názvy podle čísla a které řeky mají známý pramen ----------
const wdName = new Map(), hasSrc = new Set();
for (const f of fs.readdirSync(path.join(root, 'raw/wd'))) {
  if (/-names/.test(f)) { for (const e of JSON.parse(fs.readFileSync(path.join(root, 'raw/wd', f)))) if (e.cs) wdName.set(e.r, e.cs); }
  else if (/-coords/.test(f)) for (const e of JSON.parse(fs.readFileSync(path.join(root, 'raw/wd', f)))) if (e.part === 'Q7376362') hasSrc.add(e.r);
}

// ---------- body toků OSM v mřížce; každý bod nese díl délky svého úseku ----------
const G = 0.03, key = (x, y) => Math.floor((x + 180) / G) * 100000 + Math.floor((y + 90) / G);
const ways = [], px = [], py = [], pw = [], seen = new Set();
for (const f of fs.readdirSync(path.join(root, 'raw/osm')).filter((x) => /^-?\d+_-?\d+\.tsv$/.test(x))) for (const row of fs.readFileSync(path.join(root, 'raw/osm', f), 'utf8').split('\n')) {
  const [id, name, w, i, l, pts, cs, en, qid] = row.split('\t');
  if (!pts || seen.has(id) || !/\p{L}{2}/u.test(name)) continue; seen.add(id);
  const P = pts.split(' ');
  for (const p of P) { const k = p.indexOf(','); px.push(+p.slice(0, k)); py.push(+p.slice(k + 1)); pw.push(ways.length); }
  ways.push({ name, core: core(name), cs: cs || wdName.get(qid), en, qid, dry: i === 'yes', km: (l / 1000 / P.length) * (w === 'canal' ? 0.4 : 1) });
}
const keys = Float64Array.from(px, (x, k) => key(x, py[k])), ord = Uint32Array.from(px.keys()).sort((a, c) => keys[a] - keys[c]), cell = new Map();
for (let k = 0; k < ord.length; k++) { const c = cell.get(keys[ord[k]]); if (c) c[1] = k + 1; else cell.set(keys[ord[k]], [k, k + 1]); }

// země podle nejbližších vodních ploch (HydroLAKES uvádí stát odtoku)
const lg = new Map(), LG = 0.25;
for (const l of JSON.parse(fs.readFileSync(path.join(root, 'raw/lakes.json')))) if (l.cc) { const x = (l.b[0] + l.b[2]) / 2, y = (l.b[1] + l.b[3]) / 2, k = Math.floor(x / LG) + '_' + Math.floor(y / LG); if (!lg.has(k)) lg.set(k, []); lg.get(k).push([x, y, l.cc]); }
const country = (x, y) => {
  for (const R of [1, 3, 8]) {
    const a = []; for (let i = -R; i <= R; i++) for (let j = -R; j <= R; j++) a.push(...(lg.get(Math.floor(x / LG) + i + '_' + (Math.floor(y / LG) + j)) ?? []));
    if (a.length) { const c = {}; a.sort((p, q) => Math.hypot(p[0] - x, p[1] - y) - Math.hypot(q[0] - x, q[1] - y)).slice(0, 3).forEach((p) => { c[p[2]] = (c[p[2]] ?? 0) + 1; }); return Object.entries(c).sort((p, q) => q[1] - p[1])[0][0]; }
  }
};

// ---------- které názvy leží podél kterého toku ----------
const shp = readShp(path.join(root, 'raw/rivers/x/HydroRIVERS_v10_eu_shp/HydroRIVERS_v10_eu'));
const stems = new Map();
for (let s = 0; s < n; s++) {
  if (rs[s] !== s) continue;
  const hit = new Map(); let e = s, L = 0;
  for (; e < n && rs[e] === s; L += len[e++]) {
    const g = shp.get(back[e])[0];
    for (let j = 0; j < g.length; j += 2) {
      const x = g[j], y = g[j + 1], cx = Math.cos((y * Math.PI) / 180), ry = DIST / 111.2, rx = ry / cx;
      for (let gx = Math.floor((x - rx + 180) / G); gx <= Math.floor((x + rx + 180) / G); gx++) for (let gy = Math.floor((y - ry + 90) / G); gy <= Math.floor((y + ry + 90) / G); gy++) {
        const c = cell.get(gx * 100000 + gy); if (!c) continue;
        for (let k = c[0]; k < c[1]; k++) { const p = ord[k]; if (!hit.has(p) && Math.hypot((px[p] - x) * cx, py[p] - y) < ry) hit.set(p, L + len[e] / 2); }
      }
    }
  }
  if (!hit.size) continue;
  const by = new Map();
  for (const [p, pos] of hit) {
    const w = ways[pw[p]]; let v = by.get(w.core); if (!v) by.set(w.core, (v = { core: w.core, km: 0, dry: 0, low: 1e9, w }));
    v.km += w.km; if (w.dry) v.dry += w.km; if (pos < v.low) v.low = pos; if (w.qid && !v.w.qid) v.w = w;
  }
  stems.set(s, { L, by });
}
// Krátká stružka podél velké řeky nesmí dostat její jméno: tok musí nést podstatnou část řeky toho názvu v okolí.
const byName = new Map(); for (let p = 0; p < px.length; p++) { const c = ways[pw[p]].core; if (!byName.has(c)) byName.set(c, []); byName.get(c).push(p); }
const share = (s, L, v) => {
  if (v.share !== undefined) return v.share;
  const cx = Math.cos((Y[s] * Math.PI) / 180), R = (10 + 2 * L) / 111.2; let sum = 0;
  for (const p of byName.get(v.core)) if (Math.abs(py[p] - Y[s]) < R && Math.hypot((px[p] - X[s]) * cx, py[p] - Y[s]) < R) sum += ways[pw[p]].km;
  return (v.share = v.km / sum);
};
// vítěz: pokrývá dost délky toku, začíná v jeho dolní části a jasně převažuje nad druhým
const winner = (s, skip, cov = COV, ratio = RATIO) => {
  const t = stems.get(s); if (!t) return null;
  const c = [...t.by.values()].filter((v) => v.low < 0.4 * t.L + 1 && !skip?.(v)).sort((a, z) => z.km - a.km);
  return c.length && c[0].km >= cov * t.L && !(c[1] && c[1].km > ratio * c[0].km) && share(s, t.L, c[0]) >= 0.3 ? c[0] : null;
};
const labels = (r) => [r.n, ...(r.alt ?? [])];
const isIt = (r, v) => v.w.qid === r.id || [v.w.name, v.w.cs, v.w.en].some((a) => a && labels(r).some((c) => same(a, c)));
const comparable = (r, v) => v.w.qid === r.id || [v.w.name, v.w.cs, v.w.en].some((a) => a && labels(r).some((c) => script(a) === script(c)));

// ---------- přesuny řek zavedených do cizí větve ----------
const wrongAt = new Map(); // tok → řeka, která na něj podle OSM nepatří
// Když řeka teče dolní částí toku a jen výš přebírá délku přítok (Doamnei × Târgului), je na svém místě.
const atMouth = (r) => { const { L, by } = stems.get(r.s); let km = 0, low = 1e9; for (const x of by.values()) if (isIt(r, x)) { km += x.km; low = Math.min(low, x.low); } return low < 0.1 * L + 1 && km > Math.max(2.5, 0.08 * L); };
for (const r of rivers) { const v = winner(r.s, null, 0.5, 0.5); if (v && !hasSrc.has(r.id) && comparable(r, v) && !isIt(r, v) && !atMouth(r)) wrongAt.set(r.s, r); }
const byCore = new Map(); for (const s of stems.keys()) { const v = winner(s); if (v) { if (!byCore.has(v.core)) byCore.set(v.core, []); byCore.get(v.core).push(s); } }
let moves = new Map();
for (const r of wrongAt.values()) {
  let best = null;
  for (const c of new Set(labels(r).map(core))) for (const s of byCore.get(c) ?? []) {
    if (s === r.s || (named.has(s) && !wrongAt.has(s)) || !isIt(r, winner(s))) continue;
    const l = stems.get(s).L, want = r.L || stems.get(r.s).L; if (l < 0.45 * want || l > 2 * want) continue; // přiměřená délka
    if (r.A && Math.abs(Math.log(area[s] / r.A)) > Math.abs(Math.log(area[r.s] / r.A)) + 0.05) continue; // povodí nesmí sedět hůř než dosud
    const d = Math.hypot((X[s] - X[r.s]) * Math.cos((Y[s] * Math.PI) / 180), Y[s] - Y[r.s]) * 111.2;
    if (d < 40 && (!best || d < best.d)) best = { s, d };
  }
  if (best) moves.set(r, best.s);
}
for (let again = true; again;) { // cíl musí být volný nebo se uvolnit; na jeden tok jen jedna řeka
  again = false; const used = new Set();
  for (const [r, s] of moves) if (used.has(s) || (named.has(s) && !moves.has(named.get(s)))) { moves.delete(r); again = true; } else used.add(s);
}
// Stejná řeka (číslo Wikidat) podle OSM na jiném, bezejmenném toku: patří tam, kde lépe sedí povodí, jinak kde má delší trasu. Dvakrát být nesmí.
const byId = new Map(rivers.map((r) => [r.id, r])), twin = new Set(), alt = new Map();
for (const s of stems.keys()) {
  if (named.has(s)) continue;
  const v = winner(s), r = v?.w.qid && byId.get(v.w.qid); if (!r || moves.has(r)) continue;
  if (Math.hypot((X[s] - X[r.s]) * Math.cos((Y[s] * Math.PI) / 180), Y[s] - Y[r.s]) * 111.2 > 90) continue;
  twin.add(s); if (!alt.has(r) || v.km > alt.get(r).km) alt.set(r, { s, km: v.km });
}
let fixed = 0; const taken = new Set(moves.values());
for (const [r, { s, km }] of alt) {
  const off = (i) => Math.abs(Math.log(area[i] / r.A)), own = [...(stems.get(r.s)?.by.values() ?? [])].filter((v) => isIt(r, v)).reduce((a, v) => a + v.km, 0);
  if (!taken.has(s) && (r.A ? off(s) < off(r.s) - 0.05 : km > 1.5 * own)) { moves.set(r, s); taken.add(s); fixed++; }
}
console.log('dvojí výskyt', alt.size, 'z toho přesunuto', fixed);
const final = new Map(rivers.filter((r) => !moves.has(r)).map((r) => [r.s, r]));
for (const [r, s] of moves) final.set(s, { ...r, s });

// ---------- nové názvy a občasné toky ----------
let tested = 0, right = 0, fitN = 0, fitOk = 0; const wrong = [], names = [], dry = [], qids = [], got = new Map();
for (const s of stems.keys()) {
  const r = final.get(s), { L, by } = stems.get(s);
  if (!r && twin.has(s)) continue;
  if (r) {
    const v = winner(s);
    if (v && comparable(r, v)) { tested++; const fit = r.A && Math.abs(Math.log(area[s] / r.A)) < 0.22; if (fit) fitN++; if (isIt(r, v)) { right++; if (fit) fitOk++; } else wrong.push([L, `${r.n} ≠ ${v.w.name}`]); }
    const own = [...by.values()].filter((x) => isIt(r, x)), km = own.reduce((a, x) => a + x.km, 0);
    if (km > 0.25 * L && own.reduce((a, x) => a + x.dry, 0) > 0.6 * km) dry.push(s);
    continue;
  }
  // název řeky, do níž tok ústí, nesmí přeskočit na přítok
  const below = nx[s] >= 0 ? rs[nx[s]] : -1, p = final.get(below);
  const v = winner(s, (x) => got.get(below) === x.core || (p && isIt(p, x)));
  if (!v) continue;
  got.set(s, v.core);
  const latin = script(v.w.name) === 'l', best = v.w.cs || (!latin && v.w.en) || v.w.name;
  const row = [s, best, country(X[s], Y[s]) ?? null]; if (best !== v.w.name) row.push(v.w.name);
  if (v.w.qid) qids.push([s, v.w.qid, best]); names.push(row); if (v.dry > 0.6 * v.km) dry.push(s);
}

const mv = [...moves].map(([r, s]) => [r.id, r.s, s]);
fs.writeFileSync(path.join(root, 'docs/data/osm-names.json.gz'), gzipSync(JSON.stringify({ source: '© přispěvatelé OpenStreetMap, ODbL 1.0, https://www.openstreetmap.org/copyright', names, moves: mv, dry }), { level: 9 }));
fs.writeFileSync(path.join(root, 'raw/rivers-final.json'), JSON.stringify({ n, rivers: [...final.values(), ...names.map(([s, nm, cc, loc]) => ({ s, id: 'o' + s, n: nm, alt: loc ? [loc] : [], cc: cc ? [cc] : [], L: 0, A: 0 }))] }));
console.log(`úseků OSM ${ways.length}, doplněno názvů ${names.length}, přesunuto řek ${mv.length} (podezřelých ${wrongAt.size}), občasných toků ${dry.length}`);
console.log(`zkouška na známých řekách: shoda ${right} z ${tested} (${((100 * right) / tested).toFixed(1)} %); neshody:`, wrong.sort((a, c) => c[0] - a[0]).slice(0, 40).map((w) => w[1]).join('; '));
console.log(`jen řeky, jejichž povodí sedí s Wikidaty: ${fitOk} z ${fitN} (${((100 * fitOk) / fitN).toFixed(1)} %)`);
console.log('přesuny:', [...moves.keys()].sort((a, c) => c.L - a.L).slice(0, 30).map((r) => r.n).join(', '));

if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify(qids)); // ladění: čísla Wikidat u nových názvů
