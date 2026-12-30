// Ověří výsledek proti známým faktům: kam se řeka vlévá a jak velké má povodí.
import fs from 'node:fs';
import path from 'node:path';

const D = path.join(import.meta.dirname, '../raw');
const { n, rivers } = JSON.parse(fs.readFileSync(path.join(D, fs.existsSync(path.join(D, 'rivers-final.json')) ? 'rivers-final.json' : 'rivers.json')));
const raw = fs.readFileSync(path.join(D, 'reaches.bin'));
const b = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
const [nx, size, rs] = [0, 1, 2].map((k) => new Int32Array(b, k * n * 4, n));
const [area, q] = [4, 5].map((k) => new Float32Array(b, k * n * 4, n));
const by = new Map(rivers.map((r) => [r.s, r]));
const below = (s) => { for (let i = nx[s]; i >= 0; i = nx[rs[i]]) if (by.has(rs[i])) return by.get(rs[i]); };
let bad = 0;
const fail = (m) => { bad++; console.log('CHYBA', m); };

for (let i = 0; i < n; i++) if ((nx[i] >= 0 && !(nx[i] < i && i + size[i] <= nx[i] + size[nx[i]])) || rs[i] > i) { fail('číslování ' + i); break; }

// řeka | recipient (prázdné = moře či jezero) | plocha povodí km²
// Skjern Å a Storå ústí v síti až u moře za fjordem, proto povodí celého fjordu
const facts = `Vltava|Labe|28090;Sázava|Vltava|4350;Berounka|Vltava|8855;Otava|Vltava|3840;Lužnice|Vltava|4235;Ohře|Labe|5614;Jizera|Labe|2193;Orlice|Labe|2037;Labe||148268;Morava|Dunaj|26658;Dyje|Morava|13419;Svratka|Dyje|7113;Jihlava|Svratka|3117;Bečva|Morava|1626;Odra||118900;Opava|Odra|2089;Váh|Dunaj|19700;Visla||194500;Varta|Odra|54529;Dunaj||801000;Inn|Dunaj|26053;Sáva|Dunaj|97700;Dráva|Dunaj|40150;Tisa|Dunaj|157000;Prut|Dunaj|27540;Rýn||185000;Mohan|Rýn|27292;Mosela|Rýn|28286;Aara|Rýn|17779;Neckar|Rýn|13928;Vezera||46000;Rhôna||97800;Saôna|Rhôna|30000;Seina||78650;Marna|Seina|12800;Loira||117000;Garonna||55000;Pád||74000;Adige||12100;Tibera||17375;Ebro||85500;Tajo||80600;Duero||97300;Guadalquivir||57000;Temže||12935;Severn||11420;Volha||1360000;Kama|Volha|507000;Oka|Volha|245000;Don||422000;Dněpr||504000;Pripjať|Dněpr|121000;Dněstr||72100;Němen||98200;Daugava||87900;Něva||281000;Pečora||322000;Severní Dvina||357000;Glomma||42000;Gudenå||2600;Skjern Å||3500;Storå||1600;Shannon||11700;Dalälven||29000`;
for (const f of facts.split(';')) {
  const [name, to, A] = f.split('|');
  const c = rivers.filter((r) => r.n === name || r.alt.includes(name)).sort((x, y) => area[y.s] - area[x.s])[0];
  if (!c) { fail(name + ': chybí'); continue; }
  const p = below(c.s)?.n ?? '', e = area[c.s] / A;
  if (p !== to) fail(`${name}: vlévá se do "${p}", má být "${to}"`);
  if (to && nx[c.s] >= 0 && !by.has(rs[nx[c.s]])) fail(`${name}: mezi koncem řeky a recipientem je bezejmenný úsek`);
  if (e < 0.85 || e > 1.15) fail(`${name}: povodí ${Math.round(area[c.s])} km², má být ${A}`);
}
// Stát s nápadně málo řekami znamená mezeru v názvech (Dánsko mělo jednu).
const perCc = {}; for (const r of rivers) for (const c of r.cc) perCc[c] = (perCc[c] ?? 0) + 1;
for (const c of ['DK', 'SE', 'IS', 'IE', 'NL', 'HU', 'RS', 'TR', 'PT', 'GR']) if ((perCc[c] ?? 0) < 40) fail(`jen ${perCc[c] ?? 0} řek ve státě ${c}`);
let withA = 0, okA = 0;
for (const r of rivers) if (r.A > 100) { withA++; const e = area[r.s] / r.A; if (e > 0.8 && e < 1.25) okA++; }
console.log(`řek ${rivers.length}; plocha sedí do 25 % u ${okA} z ${withA} řek nad 100 km²; chyb ${bad}`);
for (const [t, v] of [['průtok', q], ['povodí', area]]) console.log(t + ':', [...rivers].sort((x, y) => v[y.s] - v[x.s]).slice(0, 30).map((r) => `${r.n} ${Math.round(v[r.s])}`).join(', '));
