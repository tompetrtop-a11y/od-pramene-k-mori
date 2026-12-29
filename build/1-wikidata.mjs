// Stáhne z Wikidat řeky po zemích (názvy, pramen, ústí, délka, průtok, plocha povodí).
// Výsledky ukládá do raw/wd/, takže opakované spuštění dotáhne jen to, co chybí.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const out = path.join(root, 'raw', 'wd');
fs.mkdirSync(out, { recursive: true });

// země: [Wikidata ID, jazyk místních názvů]
const C = {
  CZ: ['Q213', 'cs'], SK: ['Q214', 'sk'], PL: ['Q36', 'pl'], DE: ['Q183', 'de'], AT: ['Q40', 'de'], HU: ['Q28', 'hu'],
  CH: ['Q39', 'de'], LI: ['Q347', 'de'], FR: ['Q142', 'fr'], ES: ['Q29', 'es'], AD: ['Q228', 'ca'], PT: ['Q45', 'pt'],
  IT: ['Q38', 'it'], SI: ['Q215', 'sl'], HR: ['Q224', 'hr'], BA: ['Q225', 'bs'], RS: ['Q403', 'sr'], ME: ['Q236', 'sr'],
  XK: ['Q1246', 'sq'], AL: ['Q222', 'sq'], MK: ['Q221', 'mk'], GR: ['Q41', 'el'], BG: ['Q219', 'bg'], RO: ['Q218', 'ro'],
  MD: ['Q217', 'ro'], UA: ['Q212', 'uk'], BY: ['Q184', 'be'], RU: ['Q159', 'ru'], LT: ['Q37', 'lt'], LV: ['Q211', 'lv'],
  EE: ['Q191', 'et'], FI: ['Q33', 'fi'], SE: ['Q34', 'sv'], NO: ['Q20', 'nb'], DK: ['Q35', 'da'], NL: ['Q55', 'nl'],
  BE: ['Q31', 'nl'], LU: ['Q32', 'de'], GB: ['Q145', 'en'], IE: ['Q27', 'en'], IS: ['Q189', 'is'], TR: ['Q43', 'tr'],
  GE: ['Q230', 'ka'], AM: ['Q399', 'hy'], AZ: ['Q227', 'az'], KZ: ['Q232', 'ru'], IR: ['Q794', 'fa'], IQ: ['Q796', 'ar'],
  SY: ['Q858', 'ar'], LB: ['Q822', 'ar'], IL: ['Q801', 'he'], JO: ['Q810', 'ar'],
};

const PREFIX = `PREFIX wd: <http://www.wikidata.org/entity/> PREFIX wdt: <http://www.wikidata.org/prop/direct/> PREFIX p: <http://www.wikidata.org/prop/>
PREFIX ps: <http://www.wikidata.org/prop/statement/> PREFIX pq: <http://www.wikidata.org/prop/qualifier/> PREFIX psn: <http://www.wikidata.org/prop/statement/value-normalized/>
PREFIX wikibase: <http://wikiba.se/ontology#> PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#> `;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Kopie Wikidat ve službě QLever; oficiální server velké země do minuty nespočítá
function parse(text) {
  const rows = []; let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) { if (ch === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
    else if (ch !== '\r') cell += ch;
  }
  const head = rows.shift();
  return rows.map((r) => Object.fromEntries(r.map((v, k) => [head[k], v.replace('http://www.wikidata.org/entity/', '')]).filter((e) => e[1] !== '')));
}

async function ask(query) {
  for (let a = 0; ; a++) {
    try {
      const r = await fetch('https://qlever.dev/api/wikidata', {
        method: 'POST',
        headers: { Accept: 'text/csv', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'river-explorer/0.1' },
        body: 'query=' + encodeURIComponent(query),
        signal: AbortSignal.timeout(75000),
      });
      if (r.status === 429) { a--; await sleep(1000 * (Number(r.headers.get('retry-after')) || 15) + 500); continue; } // hodinový limit služby
      const text = await r.text();
      if (r.ok && !/^\s+at (java|com|org)\./m.test(text)) return parse(text);
    } catch { /* zkusí se znovu */ }
    if (a >= 1) return null;
    await sleep(3000);
  }
  return null;
}

// Jeden společný dotaz pro všechny chybějící země; služba účtuje výpočetní čas, ne počet řádků.
// Dva průchody: běžné druhy a pak všechny poddruhy toku (pobřežní řeka, malá řeka…), pod kterými je třeba většina dánských řek.
let sub = false;
const file = (k, t) => path.join(out, `${k}-${t}${sub ? '-sub' : ''}.json`);
const missing = (t) => Object.keys(C).filter((k) => !fs.existsSync(file(k, t)));
const main = 'wd:Q4022 wd:Q47521 wd:Q55659167 wd:Q573344';
const from = (ks) => `${sub ? `?t wdt:P279* wd:Q47521 . FILTER(?t NOT IN (${main.replaceAll(' ', ', ')}))` : `VALUES ?t { ${main} }`} VALUES ?k { ${ks.map((k) => 'wd:' + C[k][0]).join(' ')} } ?r wdt:P31 ?t . ?r wdt:P17 ?k .`;
const code = Object.fromEntries(Object.entries(C).map(([k, v]) => [v[0], k]));
function save(type, ks, rows) {
  const by = Object.fromEntries(ks.map((k) => [k, []]));
  for (const { k, ...o } of rows) by[code[k]].push(o);
  for (const k of ks) fs.writeFileSync(file(k, type), JSON.stringify(by[k]));
  console.log(type, rows.length);
}
const get = async (sel, ks, body) => {
  const rows = await ask(`${PREFIX} SELECT ?k ?r ${sel} WHERE { ${from(ks)} ${body} }`);
  if (!rows) throw new Error('dotaz selhal: ' + body);
  return rows;
};

for (sub of [false, true]) {
  let ks = missing('coords');
  if (ks.length) save('coords', ks, await get('?c ?part', ks, '?r p:P625 ?s . ?s ps:P625 ?c . OPTIONAL { ?s pq:P518 ?part }'));
  ks = missing('facts');
  if (ks.length) {
    const rows = await get('?m', ks, '?r wdt:P403 ?m .');
    for (const [v, p] of [['len', 'P2043'], ['dis', 'P2225'], ['area', 'P2053']]) rows.push(...await get('?' + v, ks, `?r p:${p}/psn:${p}/wikibase:quantityAmount ?${v} .`));
    save('facts', ks, rows);
  }
  ks = missing('names');
  if (ks.length) {
    const rows = [];
    rows.push(...await get('?cs', ks, '?r rdfs:label ?cs . FILTER(LANG(?cs) = "cs")'));
    rows.push(...await get('?en', ks, '?r rdfs:label ?en . FILTER(LANG(?en) = "en")'));
    const langs = [...new Set(ks.map((k) => C[k][1]))].filter((l) => l !== 'cs' && l !== 'en');
    const loc = await get('?loc ?l', ks, `?r rdfs:label ?loc . BIND(LANG(?loc) AS ?l) FILTER(?l IN (${langs.map((l) => `"${l}"`).join(', ')}))`);
    for (const { l, ...o } of loc) if (l === C[code[o.k]][1]) rows.push(o);
    save('names', ks, rows);
  }
}
