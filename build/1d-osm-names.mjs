// Názvy vodních toků z OpenStreetMap (© přispěvatelé OSM, licence ODbL) po čtvercích 2° přes Overpass API.
// Výstup raw/osm/<šířka>_<délka>.tsv: název, druh, občasný, délka v m, body toku, český a anglický název, číslo Wikidat. Hotové čtverce se přeskočí,
// takže jde skript kdykoli přerušit a spustit znovu. Dotazy jdou po jednom a s přestávkou, server je dobrovolnický.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..'), out = path.join(root, 'raw/osm');
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const S = 2;

// jen čtverce, kde jsou toky; Evropa první
const { n } = JSON.parse(fs.readFileSync(path.join(root, 'raw/rivers.json')));
const buf = fs.readFileSync(path.join(root, 'raw/reaches.bin'));
const cells = new Map();
for (let i = 0; i < n; i++) {
  const x = Math.floor(buf.readFloatLE((6 * n + i) * 4) / S) * S, y = Math.floor(buf.readFloatLE((7 * n + i) * 4) / S) * S;
  cells.set(y + '_' + x, (cells.get(y + '_' + x) ?? 0) + 1);
}
// volitelně: node 1d-osm-names.mjs 56_8,54_8 = tyto čtverce napřed
const head = (process.argv[2] ?? '').split(',');
const eu = ([k]) => { const [y, x] = k.split('_').map(Number); const h = head.indexOf(k); return h >= 0 ? h - 1000 : x >= -12 && x < 30 && y >= 34 ? 0 : x < 46 && y >= 34 ? 1 : 2; };
const todo = [...cells].filter(([k, c]) => c > 3 && +k.split('_')[0] < 72 && !fs.existsSync(path.join(out, k + '.tsv'))).sort((a, b) => eu(a) - eu(b));
console.log('čtverců celkem', cells.size, 'zbývá', todo.length);

let k0 = '';
async function ask(q) {
  for (let a = 0; a < 8; a++) {
    try {
      const r = await fetch('https://overpass-api.de/api/interpreter', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'river-explorer/0.1' }, body: 'data=' + encodeURIComponent(q), signal: AbortSignal.timeout(150000) });
      if (r.ok) { const j = await r.json(); if (!j.remark) return j.elements; } else { await r.text(); console.log(k0, r.status); }
    } catch { /* přetížený server, zkusí se později */ }
    await sleep(120000 * Math.min(a + 1, 6)); // odmítnutí znamená příliš mnoho dotazů: 2 až 12 minut klid
  }
  return null;
}

let done = 0, failed = 0, km = 0;
for (const [k] of todo) {
  const [y, x] = k.split('_').map(Number); k0 = k;
  const el = await ask(`[out:json][timeout:120][bbox:${y},${x},${y + S},${x + S}];(way[waterway~"^(river|canal)$"][name];way[waterway=stream][name](if:length()>500););out tags geom;`);
  if (!el) { failed++; console.log('nejde', k); if (failed > 2) break; continue; }
  const rows = el.filter((e) => e.geometry).map((e) => {
    // body po ~400 m; úsek přesahující čtverec přijde celý, duplicity řeší další krok
    const p = []; let L = 0, last = 1e9, prev = null;
    for (const g of e.geometry) {
      if (!g) continue;
      if (prev) { const d = Math.hypot((g.lon - prev.lon) * Math.cos((g.lat * Math.PI) / 180), g.lat - prev.lat) * 111200; L += d; last += d; }
      if (last > 400) { p.push(g.lon.toFixed(4) + ',' + g.lat.toFixed(4)); last = 0; }
      prev = g;
    }
    km += L / 1000;
    return [e.id, e.tags.name.replace(/\s+/g, ' '), e.tags.waterway, e.tags.intermittent ?? '', Math.round(L), p.join(' '), ...['name:cs', 'name:en', 'wikidata'].map((t) => (e.tags[t] ?? '').replace(/\s+/g, ' '))].join('\t');
  });
  fs.writeFileSync(path.join(out, k + '.tsv'), rows.join('\n'));
  if (++done % 25 === 0 || done === head.length) console.log(new Date().toLocaleTimeString('cs'), done + '/' + todo.length, Math.round(km) + ' km', k);
  await sleep(20000); // rychlejší tempo server po asi 30 dotazech zablokuje
}
console.log('konec, hotovo', done, 'nešlo', failed);
