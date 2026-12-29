// Ověří vodní plochy proti známým faktům: rozloha, odtékající řeka a hlavní přítok.
import fs from 'node:fs';
import path from 'node:path';

const D = path.join(import.meta.dirname, '../raw');
const { n, rivers } = JSON.parse(fs.readFileSync(path.join(D, 'rivers.json')));
const lakes = JSON.parse(fs.readFileSync(path.join(D, 'lakes.json')));
const raw = fs.readFileSync(path.join(D, 'reaches.bin')), b = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.length);
const [nx, size, rs] = [0, 1, 2].map((k) => new Int32Array(b, k * n * 4, n));
const [area, q] = [4, 5].map((k) => new Float32Array(b, k * n * 4, n));
const by = new Map(rivers.map((r) => [r.s, r]));
const nm = (i) => by.get(rs[i])?.n ?? '?';
let bad = 0;
const fail = (m) => { bad++; console.log('CHYBA', m); };

// Orlík a Neziderské jezero mají v HydroLAKES menší rozlohu než ve skutečnosti (26 a 315 km²).
// název | rozloha km² | odtok (- = bezodtoké) | jeden z přítoků
const facts = `Lipno|47|Vltava|Vltava;Orlík|15|Vltava|Vltava;Slapy|13|Vltava|Vltava;Švihov|14|Želivka|Želivka;Nechranice|13|Ohře|Ohře;Slezská Harta|8.7|Moravice|Moravice;Vranov|7.6|Dyje|Dyje;Rožmberk|4.9|Lužnice|Lužnice;Bodamské jezero|536|Rýn|Rýn;Ženevské jezero|580|Rhôna|Rhôna;Balaton|592||Zala;Ladožské jezero|17700|Něva|Svir;Oněžské jezero|9700|Svir|Šuja;Kaspické moře|371000|-|Volha;Vänern|5650|Göta|Klarälven;Lago Maggiore|212|Ticino|Ticino;Gardské jezero|370|Mincio|Sarca;Comské jezero|146|Adda|Adda;Skadarské jezero|370||Morača;Neziderské jezero|142||;Ilmeň|980|Volchov|Msta;Vanské jezero|3755|-|;Urmijské jezero|5200|-|;Vättern|1912|Motala|;Kujbyševská|6450|Volha|Volha`;
for (const f of facts.split(';')) {
  const [name, A, o, i] = f.split('|');
  const c = lakes.filter((l) => [l.n, ...(l.alt ?? [])].some((x) => x?.includes(name))).sort((x, y) => y.A - x.A)[0];
  if (!c) { fail(name + ': chybí'); continue; }
  if (c.A / A < 0.6 || c.A / A > 1.6) fail(`${name}: ${c.A} km², má být ${A}`);
  const O = c.f !== undefined ? nm(c.f) : c.o !== undefined ? nm(c.o) : c.a !== undefined ? '-' : 'mimo síť';
  if (o && !O.includes(o)) fail(`${name} (${c.n}): odtok "${O}", má být "${o}"`);
  const list = c.i ?? []; if (c.a !== undefined) for (let k = c.a; k < c.c; k += size[k]) list.push(k);
  if (i && !list.some((k) => nm(k).includes(i))) fail(`${name}: mezi přítoky chybí ${i}; jsou ${[...new Set(list.sort((x, y) => q[y] - q[x]).slice(0, 6).map(nm))].join(', ')}`);
}
// přítoky musí ležet v povodí odtoku; bezodtoké intervaly se nesmí překrývat
for (const l of lakes) if (l.o !== undefined && l.i.some((k) => k < l.o || k >= l.o + size[l.o])) { fail('přítok mimo povodí: ' + (l.n ?? l.h)); break; }
const T = lakes.filter((l) => l.a !== undefined).sort((x, y) => x.a - y.a);
T.forEach((l, k) => { if (k && T[k - 1].c > l.a) fail(`překryv povodí ${T[k - 1].n} × ${l.n}`); });
console.log(`ploch ${lakes.length}, chyb ${bad}`);
console.log('rozloha:', lakes.slice(0, 25).map((l) => `${l.n} ${Math.round(l.A)}`).join(', '));
console.log('Česko:', lakes.filter((l) => l.cc === 'CZ').slice(0, 30).map((l) => `${l.n} ${l.A}`).join(', '));
