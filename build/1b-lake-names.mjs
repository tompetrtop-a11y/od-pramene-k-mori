// Stáhne z Wikidat (přes QLever) jezera, nádrže, rybníky a laguny se souřadnicemi a názvy.
// Výsledek: raw/lakes/names.json = [{ id, x, y, cs, en, any, area }]. Používá málo společných dotazů kvůli limitu služby.
import fs from 'node:fs';
import path from 'node:path';

const out = path.join(import.meta.dirname, '..', 'raw', 'lakes');
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const PREFIX = `PREFIX wd: <http://www.wikidata.org/entity/> PREFIX wdt: <http://www.wikidata.org/prop/direct/> PREFIX p: <http://www.wikidata.org/prop/>
PREFIX psn: <http://www.wikidata.org/prop/statement/value-normalized/> PREFIX wikibase: <http://wikiba.se/ontology#> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> `;
// jezero, nádrž, rybník, laguna, slané jezero… včetně podtříd
const T = '?r wdt:P31/wdt:P279* ?t . VALUES ?t { wd:Q23397 wd:Q131681 wd:Q3253281 wd:Q187223 }';

async function ask(name, q) {
  const file = path.join(out, `q-${name}.tsv`);
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  for (let a = 0; a < 4; ) {
    const r = await fetch('https://qlever.dev/api/wikidata', { method: 'POST', headers: { Accept: 'text/tab-separated-values', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'river-explorer/0.1' }, body: 'query=' + encodeURIComponent(PREFIX + q), signal: AbortSignal.timeout(120000) }).catch((e) => ({ status: 0, text: async () => String(e) }));
    if (r.status === 429) { await sleep(1000 * (Number(r.headers.get('retry-after')) || 15) + 500); continue; }
    const t = await r.text();
    if (r.status === 200) { fs.writeFileSync(file, t); return t; }
    console.log(name, r.status, t.slice(0, 200)); a++; await sleep(3000);
  }
  throw new Error(name);
}
const rows = (t) => t.trimEnd().split('\n').slice(1).map((l) => l.split('\t'));
const id = (s) => s.match(/Q\d+/)?.[0];
const lit = (s) => s.match(/^"((?:[^"\\]|\\.)*)"/)?.[1].replace(/\\(.)/g, '$1');

const L = new Map();
for (const [r, c] of rows(await ask('coords', `SELECT DISTINCT ?r ?c WHERE { ${T} ?r wdt:P625 ?c }`))) {
  const m = c.match(/point\((\S+) (\S+)\)/i); if (!m) continue;
  const x = +m[1], y = +m[2];
  if (x > -26 && x < 71 && y > 11 && y < 83) L.set(id(r), { id: id(r), x, y });
}
for (const l of ['cs', 'en', 'mul']) for (const [r, n] of rows(await ask(l, `SELECT DISTINCT ?r ?n WHERE { ${T} ?r rdfs:label ?n . FILTER(LANG(?n) = "${l}") }`))) { const o = L.get(id(r)); if (o) o[l] = lit(n); }
// místní názvy: pro položky bez českého a anglického
const langs = ['de', 'sv', 'fi', 'nb', 'ru', 'pl', 'fr', 'es', 'it', 'uk', 'lt', 'lv', 'et', 'be', 'tr', 'da', 'sk', 'hu', 'ro'];
for (const [r, n, g] of rows(await ask('local', `SELECT DISTINCT ?r ?n ?l WHERE { ${T} ?r rdfs:label ?n . BIND(LANG(?n) AS ?l) FILTER(?l IN (${langs.map((l) => `"${l}"`).join(', ')})) }`))) { const o = L.get(id(r)); if (o && !(o.any && langs.indexOf(o.al) <= langs.indexOf(lit(g)))) { o.any = lit(n); o.al = lit(g); } }
for (const [r, a] of rows(await ask('area', `SELECT DISTINCT ?r ?a WHERE { ${T} ?r p:P2046/psn:P2046/wikibase:quantityAmount ?a }`))) { const o = L.get(id(r)), v = Number(a.replace(/^"|".*$/g, '')); if (o && v > 0) o.area = v / 1e6; }

const list = [...L.values()].map(({ al, ...o }) => o).filter((o) => o.cs || o.en || o.any || o.mul);
fs.writeFileSync(path.join(out, 'names.json'), JSON.stringify(list));
console.log(`vodních ploch s názvem ${list.length}, česky ${list.filter((o) => o.cs).length}, s rozlohou ${list.filter((o) => o.area).length}`);
console.log(JSON.stringify(list.filter((o) => /Lipno|Rožmberk|Máchovo|Balaton|Ladožské|Ženevské/.test(o.cs ?? '')).slice(0, 8)));
