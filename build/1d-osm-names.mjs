// Názvy vodních toků z OpenStreetMap (© přispěvatelé OSM, licence ODbL) po státech přes QLever.
// Výstup raw/osm/<stát>.tsv: název, druh toku, občasný, délka v m, střed úseku. Hotové státy se přeskočí,
// takže jde skript kdykoli přerušit a spustit znovu. Server dovolí 600 s výpočtu za hodinu.
import fs from 'node:fs';
import path from 'node:path';

const out = path.resolve(import.meta.dirname, '../raw/osm');
fs.mkdirSync(out, { recursive: true });
const list = (process.argv[2] ?? 'ES,CZ,SK,PT,IT,AT,HU,SI,HR,BA,RS,ME,AL,MK,XK,GR,BG,RO,MD,CH,LI,LU,BE,NL,DK,EE,LV,LT,BY,PL,IE,IS,GB,DE,FR,SE,NO,FI,UA,TR,CY,GE,AM,AZ,SY,LB,IL,JO,IQ,IR,RU').split(',');
const P = `PREFIX osmkey: <https://www.openstreetmap.org/wiki/Key:> PREFIX geo: <http://www.opengis.net/ont/geosparql#> PREFIX geof: <http://www.opengis.net/def/function/geosparql/> PREFIX o2: <https://osm2rdf.cs.uni-freiburg.de/rdf#> PREFIX osm: <https://www.openstreetmap.org/> PREFIX rdf: <http://www.w3.org/1999/02/22-rdf-syntax-ns#> PREFIX ogc: <http://www.opengis.net/rdf#> `;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

for (const cc of list) {
  const f = path.join(out, cc + '.tsv');
  if (fs.existsSync(f)) continue;
  const q = `SELECT ?m ?w ?i ?l (geof:centroid(?g) AS ?c) WHERE { ?s osmkey:ISO3166-1 "${cc}" . ?s osmkey:boundary "administrative" . ?s ogc:sfContains ?r . ?r osmkey:waterway ?w . VALUES ?w { "river" "stream" "canal" } ?r rdf:type osm:way . ?r osmkey:name ?m . ?r geo:hasGeometry/geo:asWKT ?g . OPTIONAL { ?r osmkey:intermittent ?i } OPTIONAL { ?r o2:length ?l } }`;
  for (let a = 0, bad = 0; bad < 2; a++) {
    const t = Date.now();
    try {
      const r = await fetch('https://qlever.dev/api/osm-planet', { method: 'POST', headers: { Accept: 'text/tab-separated-values', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'river-explorer/0.1' }, body: 'query=' + encodeURIComponent(P + q), signal: AbortSignal.timeout(180000) });
      if (r.status === 429) { const w = +(r.headers.get('retry-after') || 60); console.log(cc, 'čekám', w, 's'); await sleep(w * 1000 + 2000); continue; }
      const x = await r.text();
      if (r.status !== 200 || !x.startsWith('?m')) { bad++; console.log(cc, r.status, x.slice(0, 300)); await sleep(5000); continue; }
      fs.writeFileSync(f, x);
      console.log(cc, x.split('\n').length - 2, 'úseků', ((Date.now() - t) / 1000).toFixed(0) + ' s');
      break;
    } catch (e) { bad++; console.log(cc, String(e)); await sleep(5000); }
  }
}
console.log('konec');
