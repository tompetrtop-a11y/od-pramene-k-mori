import * as maplibregl from './vendor/maplibre-gl.mjs';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const bare = (s) => s.replace(/^(udolni |vodni |prehradni )?(nadrz|prehrada|dilo|rybnik|jezero|lake|lago di|lac de|lac du|ozero) | (rybnik|prehrada|jezero|(prehradni |vodni )?nadrz|lake)$/g, '').trim();
// Do pořadí podle objemu a hloubky patří jen plochy s doloženým objemem, ne s odhadem z terénu (e).
// Hloubka nádrží (k) vychází z objemu plné nádrže a často menší rozlohy, proto se neřadí.
const ranked = (l, m) => !l.unnamed && l[m] > 0 && !(l.e && (m === 'V' || m === 'D')) && !(l.k && m === 'D');
const num = (x, d = 0) => x.toLocaleString('cs-CZ', { maximumFractionDigits: d });
const smart = (x) => num(x, x < 10 ? 1 : 0);
const plural = (k, a, b, c) => `${num(k)} ${k === 1 ? a : k > 1 && k < 5 ? b : c}`;
const country = new Intl.DisplayNames('cs', { type: 'region' });
const ccName = (c) => (c === 'XK' ? 'Kosovo' : country.of(c));

const HUES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'], SOFT = ['#93a7ad', '#c4b29b', '#a3b896', '#b3a3bd', '#d3cda6', '#7f9a94'];
const HOME = { center: [15.4, 49.8], zoom: 6 };

// ---------- data ----------
// Úseky jsou očíslované tak, že řeka je interval [start, end) a vše proti proudu interval [i, i+size[i]).
let N, nx, size, rs, len, area, q, X, Y, rivers, byStart, byId, basinAt, basinIdx, basinArea, lakes, lakesOn, sinkLake, seas, lands, landBy, basinCc;

const end = (s) => { let e = s + 1; while (e < N && rs[e] === s) e++; return e; };

const get = async (u, signal) => { const r = await fetch(u, { signal }); if (!r.ok) throw new Error(u + ' ' + r.status); return r; };
const unzip = async (u, signal) => {
  const b = await (await get(u, signal)).arrayBuffer(), h = new Uint8Array(b, 0, 2);
  if (h[0] !== 0x1f || h[1] !== 0x8b) return b; // server už rozbalil sám
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
};

async function load() {
  const json = (u) => unzip(u).then((x) => JSON.parse(new TextDecoder().decode(x)));
  const [j, b, h, lk, extra, zem, bcc] = await Promise.all([json('data/rivers.json.gz'), unzip('data/reaches.gz'), get('data/basins.bin').then((r) => r.arrayBuffer()), json('data/lakes.json.gz'), json('data/osm-names.json.gz'), json('data/countries.json.gz'), unzip('data/basins-cc.gz')]);
  N = j.n;
  // opak kódování v build/2-network.mjs
  const p = new Uint8Array(b);
  const col = (c) => { const a = new Int32Array(N), o = c * 4 * N; for (let k = 0; k < N; k++) { const z = p[o + k] | (p[o + N + k] << 8) | (p[o + 2 * N + k] << 16) | (p[o + 3 * N + k] << 24); a[k] = (z >>> 1) ^ -(z & 1); } return a; };
  const scale = (a, f) => Float32Array.from(a, (v) => v / f);
  const sum = (a) => { for (let k = 1; k < N; k++) a[k] += a[k - 1]; return a; };
  const back = (a) => { for (let k = 0; k < N; k++) a[k] = k - a[k]; return a; };
  nx = back(col(0)); size = col(1); rs = back(col(2));
  len = scale(col(3), 100); area = scale(col(4), 10); q = scale(col(5), 1000); X = scale(sum(col(6)), 1000); Y = scale(sum(col(7)), 1000);
  const nb = h.byteLength / 8;
  basinIdx = new Int32Array(h, 0, nb); basinArea = new Float32Array(h, nb * 4, nb);
  basinAt = new Set(basinIdx);
  // názvy z OpenStreetMap jsou v samostatném souboru (licence ODbL): [úsek u ústí, název, země, místní název]
  // moves: řeky, které podle skutečné trasy patří na jiný tok, [číslo Wikidat, odkud, kam]
  const to = new Map((extra.moves ?? []).map(([id, , s]) => [id, s]));
  for (const r of j.rivers) if (to.has(r.id)) r.s = to.get(r.id);
  rivers = j.rivers.concat(extra.names.map(([s, n, cc, loc]) => ({ s, id: 'o' + s, osm: true, n, alt: loc ? [loc] : [], cc: cc ? [cc] : [], L: 0 })));
  byStart = new Map(); byId = new Map();
  // země řek podle skutečných tras: pořadí odpovídá řekám seřazeným podle čísla úseku
  [...rivers].sort((a, b) => a.s - b.s).forEach((r, i) => { const c = zem.combos[zem.rc[i]]; if (c) r.cc = c.split(','); });
  for (const r of rivers) {
    byStart.set(r.s, r); byId.set(r.id, r);
    r.e = end(r.s);
    let L = 0; for (let i = r.s; i < r.e; i++) L += len[i];
    r.official = r.L > 0 && r.L / L > 0.6 && r.L / L < 1.7;
    r.len = r.official ? r.L : L;
    r.area = area[r.s]; r.q = q[r.s]; r.kids = [];
    r.f = [r.n, ...r.alt].map(fold);
  }
  for (const r of rivers) { r.p = namedBelow(r.s); if (r.p) r.p.kids.push(r); }
  for (const m of ['q', 'len', 'area']) [...rivers].sort((a, b) => b[m] - a[m]).forEach((r, i) => { r['rk_' + m] = i + 1; });

  for (const s of extra.dry ?? []) if (byStart.has(s)) byStart.get(s).dry = true;

  loadLands(zem, bcc);

  // vodní plochy: o = úsek, kterým odtékají; [a, c) = povodí bezodtoké plochy; i = úseky, kterými vtéká voda
  lakes = lk; lakesOn = new Map(); sinkLake = new Map();
  lakes.forEach((l, i) => {
    l.fo = l.f; l.lake = true; l.i0 = i; l.alt ??= []; l.cc = l.cc ? [l.cc] : []; l.unnamed = !l.n; l.f = l.n ? [...new Set([l.n, ...l.alt].map(fold).flatMap((x) => [x, bare(x)]))].filter(Boolean) : []; l.n ??= 'Bezejmenná vodní plocha';
    l.id = l.w ?? 'h' + l.h; if (!byId.has(l.id)) byId.set(l.id, l);
    // Slepá ramena a tůně u velkých řek mají v HydroLAKES přiřazený celý tok řeky; ve skutečnosti jen leží vedle ní.
    // Hlučínské jezero je zatopená štěrkovna vedle Opavy, podle velikosti se to nepozná.
    if (l.o !== undefined && (l.n === 'Hlučínské jezero' || l.A < q[l.o] / (l.k || l.A >= 0.7 || /nádrž|přehrad|reservoir|dämn|embalse|barrage|stausee/i.test(l.n) ? 200 : 50))) { l.side = l.o; l.o = l.fo = l.i = undefined; l.W = l.q = 0; }
    if (l.o !== undefined) { l.W = area[l.o]; l.q = q[l.o]; if (!lakesOn.has(rs[l.o])) lakesOn.set(rs[l.o], []); lakesOn.get(rs[l.o]).push(l); }
    if (l.a !== undefined) { l.W = 0; l.q = 0; l.i = []; for (let k = l.a; k < l.c; k += size[k]) { l.W += area[k]; l.q += q[k]; l.i.push(k); sinkLake.set(k, l); } }
    l.i ??= [];
  });
  for (const a of lakesOn.values()) a.sort((x, y) => y.o - x.o);
  for (const m of ['A', 'V', 'D', 'W']) lakes.filter((l) => ranked(l, m)).sort((a, b) => b[m] - a[m]).forEach((l, i) => { l['rk_' + m] = i + 1; });
}

// země: A rozloha, B plocha s daty, la a ln vodní plochy, rl délka toků, g = [poslední úsek v zemi, km², moře, popisek x, y]
function loadLands(zem, bcc) {
  seas = zem.seas; basinCc = new Uint8Array(bcc); landBy = new Map();
  const cnt = new Map(); for (const r of rivers) for (const c of r.cc) cnt.set(c, (cnt.get(c) ?? 0) + 1);
  lands = zem.list.map((v) => ({ ...v, land: true, id: 'zeme-' + v.c, n: ccName(v.c), f: [fold(ccName(v.c))], rn: cnt.get(v.c) ?? 0, code: zem.codes.indexOf(v.c) + 1, part: v.B < 0.9 * v.A }));
  for (const v of lands) {
    byId.set(v.id, v); landBy.set(v.c, v);
    // vlastní barvu má nejvýš 8 největších odtoků s názvem, víc odstínů by na mapě nešlo rozeznat
    let k = 0; v.g = v.g.map(([e, A, s, x, y, m], i) => { const r = byStart.get(rs[e]); return { e, A, sea: seas[s], x, y, r, pct: (100 * A) / v.B, color: r && k < 8 && (A > 0.01 * v.B || i < 3) ? HUES[k++] : null, soft: SOFT[m] }; });
  }
}

// nejbližší pojmenovaná řeka po proudu
function namedBelow(s) { for (let i = nx[s]; i >= 0; i = nx[rs[i]]) { const r = byStart.get(rs[i]); if (r) return r; } return null; }

// objekt pro libovolný tok, i bezejmenný
function riverAt(s) {
  const r = byStart.get(s); if (r) return r;
  const e = end(s); let L = 0; for (let i = s; i < e; i++) L += len[i];
  const u = { s, e, n: 'Bezejmenný tok', alt: [], cc: [], len: L, area: area[s], q: q[s], kids: [], unnamed: true, p: namedBelow(s) };
  for (const k of rivers) if (k.s > s && k.s < s + size[s] && (!k.p || k.p === u.p)) u.kids.push(k);
  return u;
}
function countNamed(r) { let c = 0; for (const k of r.kids) c += 1 + countNamed(k); return c; }

// ---------- mapa ----------
const W = (k, add = 0) => ['interpolate', ['exponential', 1.5], ['zoom'],
  3, ['+', add * 0.5, ['*', k, ['interpolate', ['linear'], ['get', 'w'], 0, 0.15, 20, 0.5, 40, 1.6]]],
  7, ['+', add, ['*', k, ['interpolate', ['linear'], ['get', 'w'], 0, 0.35, 10, 0.9, 20, 2, 40, 5]]],
  12, ['+', add * 1.5, ['*', k, ['interpolate', ['linear'], ['get', 'w'], 0, 1.3, 10, 2.6, 20, 5, 40, 13]]]];
const none = ['==', ['get', 'i'], -1];
const range = (a, b) => ['all', ['>=', ['get', 'i'], a], ['<', ['get', 'i'], b]];
let map;

// Mapa přes celou stránku, a kde to prohlížeč dovolí, i přes celý displej (iPhone to pro stránky neumí).
const fullBtn = document.createElement('button');
function setFull(on) {
  const m = $('main'); if (m.classList.contains('full') === on) return;
  m.classList.toggle('full', on); $('#panel').inert = on;
  fullBtn.className = on ? 'maplibregl-ctrl-shrink' : 'maplibregl-ctrl-fullscreen'; fullBtn.title = on ? 'Ukončit celou obrazovku' : 'Mapa na celou obrazovku'; fullBtn.setAttribute('aria-label', fullBtn.title);
  if (on) m.requestFullscreen?.().catch(() => {}); else if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  map.resize();
}
const fullControl = {
  onAdd() {
    const d = document.createElement('div'); d.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    fullBtn.type = 'button'; fullBtn.className = 'maplibregl-ctrl-fullscreen'; fullBtn.title = 'Mapa na celou obrazovku'; fullBtn.setAttribute('aria-label', fullBtn.title);
    fullBtn.innerHTML = '<span class="maplibregl-ctrl-icon" aria-hidden="true"></span>'; fullBtn.onclick = () => setFull(!$('main').classList.contains('full'));
    d.append(fullBtn); return d;
  },
  onRemove() {},
};
$('#cap').onclick = () => setFull(false);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) setFull(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') setFull(false); });

async function initMap() {
  let style;
  try { style = await (await fetch('https://tiles.openfreemap.org/styles/positron', { signal: AbortSignal.timeout(8000) })).json(); }
  catch { style = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef2f1' } }] }; }
  const have = new Set(await (await get('data/tiles.json')).json());
  maplibregl.addProtocol('reky', async ({ url }, abort) => { const id = url.slice(7); return { data: have.has(id) ? await unzip(`tiles/${id}.pbf.gz`, abort.signal) : new ArrayBuffer(0) }; });
  map = new maplibregl.Map({ container: 'map', style, ...HOME, locale: { 'NavigationControl.ZoomIn': 'Přiblížit', 'NavigationControl.ZoomOut': 'Oddálit', 'AttributionControl.ToggleAttribution': 'Zobrazit zdroje' }, minZoom: 3, maxZoom: 13, dragRotate: false, pitchWithRotate: false, attributionControl: false });
  window.map = map;
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(fullControl, 'top-right');
  map.addControl(new maplibregl.ScaleControl(), 'bottom-right');
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Řeky a povodí: <a href="o-datech.html">HydroSHEDS © WWF</a> | Názvy: Wikidata | Hranice: Natural Earth | Terén: Mapzen Terrain Tiles' }), 'bottom-right');
  await new Promise((r) => map.once('style.load', r));
  const first = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  for (const l of map.getStyle().layers) if (l.type === 'line' && l['source-layer'] === 'waterway') map.setLayoutProperty(l.id, 'visibility', 'none');
  for (const l of map.getStyle().layers) if (l.type === 'symbol' && JSON.stringify(l.layout?.['text-field'] ?? '').includes('name')) map.setLayoutProperty(l.id, 'text-field', ['coalesce', ['get', 'name:cs'], ['get', 'name:latin'], ['get', 'name']]);
  document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  map.addSource('dem', { type: 'raster-dem', tiles: ['https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'], encoding: 'terrarium', tileSize: 256, maxzoom: 12 });
  map.addSource('h', { type: 'vector', tiles: ['reky://{z}/{x}/{y}'], minzoom: 3, maxzoom: 7, bounds: [-26, 11, 71, 83] });
  const add = (l) => map.addLayer(l, first);
  add({ id: 'hill', type: 'hillshade', source: 'dem', paint: { 'hillshade-exaggeration': 0.28, 'hillshade-shadow-color': '#4b6267' } });
  const fill = (id, op) => add({ id, type: 'fill', source: 'h', 'source-layer': 'b', filter: none, paint: { 'fill-color': '#3aa6a0', 'fill-opacity': op, 'fill-antialias': false } });
  fill('basin', 0.33); fill('basin-approx', 0.15);
  add({ id: 'c-basin', type: 'fill', source: 'h', 'source-layer': 'b', filter: none, paint: { 'fill-color': '#999', 'fill-opacity': 0.62, 'fill-antialias': false } });
  const line = (id, color, k, a, filter) => add({ id, type: 'line', source: 'h', 'source-layer': 'r', ...(filter && { filter }), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': W(k, a) } });
  line('net', '#8fb8cc', 1, 0);
  add({ id: 'lakes', type: 'fill', source: 'h', 'source-layer': 'l', paint: { 'fill-color': '#9fcbe2' } });
  add({ id: 'lake-self', type: 'fill', source: 'h', 'source-layer': 'l', filter: none, paint: { 'fill-color': '#0b4f8a' } });
  line('up', '#1f8fc4', 1.15, 0.2, none);
  line('down', '#d9622b', 1, 1.8, none);
  line('self', '#0b4f8a', 1.1, 1.8, none);
  // přehled země: okolí je zesvětlené, takže povodí končí přesně na hranici
  const empty = { type: 'FeatureCollection', features: [] };
  map.addSource('land', { type: 'geojson', data: empty }); map.addSource('names', { type: 'geojson', data: empty });
  add({ id: 'c-mask', type: 'fill', source: 'land', filter: ['==', ['get', 'k'], 0], paint: { 'fill-color': '#f4f6f6', 'fill-opacity': 0.8, 'fill-antialias': false } });
  add({ id: 'c-line', type: 'line', source: 'land', filter: ['==', ['get', 'k'], 1], paint: { 'line-color': '#14303b', 'line-width': 1.3 } });
  if (map.getStyle().glyphs) map.addLayer({ id: 'c-name', type: 'symbol', source: 'names', layout: { 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Bold'], 'text-size': ['interpolate', ['linear'], ['get', 'p'], 2, 12, 30, 17], 'text-max-width': 7, 'symbol-sort-key': ['-', ['get', 'p']], 'text-padding': 4 }, paint: { 'text-color': '#14303b', 'text-halo-color': '#fff', 'text-halo-width': 2 } });

  // Plocha má přednost před tokem, který jí protéká, pokud je na obrazovce dost velká na kliknutí.
  const pick = (p) => {
    const f = map.queryRenderedFeatures([[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]], { layers: ['net'] });
    const i = f.length ? f.reduce((a, b) => (b.properties.w > a.properties.w ? b : a)).properties.i : -1;
    const l = map.queryRenderedFeatures(p, { layers: ['lakes'] }).map((x) => lakes?.[x.properties.i]).filter(Boolean)[0];
    const px = (40075 * Math.cos((map.getCenter().lat * Math.PI) / 180)) / (512 * 2 ** map.getZoom());
    if (l && (i < 0 || Math.sqrt(l.A) / px > 9)) return { lake: l };
    return i >= 0 ? { i } : null;
  };
  map.on('zoom', pinSize);
  map.on('click', (e) => { const h = pick(e.point); if (h && lakes) select(h.lake ?? riverAt(rs[h.i]), { fly: false }); });
  const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
  map.on('mousemove', (e) => {
    const h = lakes && pick(e.point);
    map.getCanvas().style.cursor = h ? 'pointer' : '';
    const g = cur?.land && groupAt(cur, e.point);
    if (!h && !g) { tip.remove(); return; }
    const away = g ? `<br>Odtud voda odtéká: ${esc(g.r ? g.r.n : 'bezejmenný tok')} → ${esc(g.sea)}` : '';
    if (!h) { tip.setLngLat(e.lngLat).setHTML(away.slice(4)).addTo(map); return; }
    const r = h.lake ?? byStart.get(rs[h.i]);
    tip.setLngLat(e.lngLat).setHTML(`<b>${esc(r ? r.n : 'Bezejmenný tok')}</b><br>${h.lake ? `rozloha ${smart(r.A)} km²` : `průtok zde ${smart(q[h.i])} m³/s`}${away}`).addTo(map);
  });
  map.on('mouseout', () => tip.remove());
}

// Malá plocha je při pohledu na celé povodí menší než bod, proto má vybraná plocha značku stálé velikosti.
let mark = null;
function pin(l) {
  mark?.remove(); mark = null;
  if (!l) return;
  const el = document.createElement('div'); el.className = 'pin'; el.innerHTML = `<b>${esc(l.n)}</b><i></i>`;
  mark = new maplibregl.Marker({ element: el, anchor: 'bottom' }).setLngLat([(l.b[0] + l.b[2]) / 2, (l.b[1] + l.b[3]) / 2]).addTo(map);
  pinSize();
}
function pinSize() { // značka zmizí, jakmile je plocha na mapě sama dost velká
  if (!mark || !cur?.lake) return;
  const a = map.project([cur.b[0], cur.b[1]]), c = map.project([cur.b[2], cur.b[3]]);
  mark.getElement().style.display = Math.max(Math.abs(c.x - a.x), Math.abs(c.y - a.y)) > 70 ? 'none' : '';
}
const calm = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 900);
function zoomLake(l) { map.fitBounds([[l.b[0], l.b[1]], [l.b[2], l.b[3]]], { padding: Math.min(90, innerWidth / 9), maxZoom: 14, duration: calm() }); }

// ---------- země na mapě ----------
// Skupinu povodí určuje poslední úsek, kterým voda zemi opouští: všechno proti proudu od něj je souvislý interval čísel.
function groupsOf(v) {
  if (v.byBasin) return v.byBasin;
  const s = [...v.g].sort((a, b) => a.e - b.e), ex = new Map(v.x), byE = new Map(v.g.map((g) => [g.e, g])), nb = basinIdx.length, out = new Map();
  for (let b = 0; b < nb; b++) {
    if (basinCc[b] !== v.code && basinCc[nb + b] !== v.code && basinCc[2 * nb + b] !== v.code) continue;
    const i = basinIdx[b]; let g = byE.get(ex.get(b));
    if (!g) { let lo = 0, hi = s.length; while (lo < hi) { const m = (lo + hi) >> 1; if (s[m].e <= i) lo = m + 1; else hi = m; } g = s[lo - 1]; }
    if (g) out.set(i, g);
  }
  return (v.byBasin = out);
}
const groupAt = (v, p) => { const f = map.queryRenderedFeatures(p, { layers: ['c-basin', 'c-mask'] }); return f.length && f[0].layer.id === 'c-basin' ? groupsOf(v).get(f[0].properties.i) : null; };
let landReq = 0;
async function showLand(v, fly) {
  for (const k of ['basin', 'basin-approx', 'up', 'self', 'lake-self', 'down']) map.setFilter(k, none);
  pin(null); $('#legend').hidden = true;
  const by = new Map(); for (const [i, g] of groupsOf(v)) { const c = g.color ?? g.soft; if (!by.has(c)) by.set(c, []); by.get(c).push(i); }
  map.setPaintProperty('c-basin', 'fill-color', ['match', ['get', 'i'], ...[...by].flatMap(([c, l]) => [l, c]), 'rgba(0,0,0,0)']);
  map.setFilter('c-basin', null); map.setPaintProperty('net', 'line-color', '#2b5d7c');
  map.getSource('names').setData({ type: 'FeatureCollection', features: v.g.filter((g) => g.color && g.pct > 1).map((g) => ({ type: 'Feature', properties: { n: g.r.n, p: g.pct }, geometry: { type: 'Point', coordinates: [g.x, g.y] } })) });
  if (fly) {
    const box = [[v.b[0], v.b[1]], [v.b[2], v.b[3]]], opt = { padding: Math.min(50, innerWidth / 14) }, cam = map.cameraForBounds(box, opt);
    // země větší než nejmenší měřítko mapy: střed podle těžiště povodí, ne podle ostrovů na okraji
    if (cam && cam.zoom < map.getMinZoom()) { const s = v.g.reduce((a, g) => [a[0] + g.A, a[1] + g.A * g.x, a[2] + g.A * g.y], [0, 0, 0]); map.easeTo({ center: [s[1] / s[0], s[2] / s[0]], zoom: map.getMinZoom(), duration: calm() }); }
    else map.fitBounds(box, { ...opt, duration: calm() });
  }
  const id = ++landReq;
  v.geo ??= await get(`data/zeme/${v.c}.json`).then((r) => r.json()).catch(() => null);
  if (id !== landReq || cur !== v || !v.geo) return;
  const F = (k, type, coordinates) => ({ type: 'Feature', properties: { k }, geometry: { type, coordinates } });
  map.getSource('land').setData({ type: 'FeatureCollection', features: [
    F(0, 'Polygon', [[[-179, -85], [179, -85], [179, 85], [-179, 85], [-179, -85]], ...v.geo.map((p) => p[0])]),
    ...v.geo.flatMap((p) => p.slice(1).map((r) => F(0, 'Polygon', [r]))), F(1, 'MultiLineString', v.geo.flat())] });
}
function hideLand() {
  landReq++; if (!map.getFilter('c-basin')) for (const k of ['land', 'names']) map.getSource(k).setData({ type: 'FeatureCollection', features: [] });
  map.setFilter('c-basin', none); map.setPaintProperty('net', 'line-color', '#8fb8cc');
}

function show(r, fly) {
  if (r.land) return showLand(r, fly);
  hideLand();
  // [s, e) = vše, odkud sem teče voda; next = úsek, kterým cesta pokračuje dál. U vodní plochy se ukazuje jen ona sama.
  const [s, e] = r.lake ? [0, 0] : [r.s, r.s + size[r.s]];
  const next = r.lake ? -1 : nx[r.s];
  let cov = 0; for (let k = 0; k < basinIdx.length; k++) if (basinIdx[k] >= s && basinIdx[k] < e) cov += basinArea[k];
  r.cov = r.lake ? 1 : cov / r.area;
  const down = [];
  for (let i = next; i >= 0; i = nx[rs[i]]) down.push(range(rs[i], i + 1));
  map.setFilter('basin', range(s, e));
  let o = -1;
  if (r.cov < 0.6) for (o = s; o >= 0 && !basinAt.has(o); o = nx[o]);
  map.setFilter('basin-approx', o >= 0 ? ['==', ['get', 'i'], o] : none);
  map.setFilter('up', range(s, e));
  map.setFilter('self', r.lake ? none : range(s, r.e));
  map.setFilter('lake-self', r.lake ? ['==', ['get', 'i'], r.i0] : none);
  map.setFilter('down', down.length ? ['any', ...down] : none);
  pin(r.lake ? r : null);
  $('#legend').hidden = !!r.lake;
  if (fly && r.lake) zoomLake(r);
  else if (fly) {
    let [a, b, c, d] = [999, 999, -999, -999];
    for (let i = s; i < e; i++) { a = Math.min(a, X[i]); c = Math.max(c, X[i]); b = Math.min(b, Y[i]); d = Math.max(d, Y[i]); }
    map.fitBounds([[a, b], [c, d]], { padding: Math.min(90, innerWidth / 9), maxZoom: 11, duration: calm() });
  }
}

// ---------- panel ----------
let cur = null, sortKids = 'q';
const M = { q: ['Průtok', 'm³/s'], len: ['Délka', 'km'], area: ['Povodí', 'km²'] };

function select(r, { fly = true, push = true } = {}) {
  cur = r; tab('river'); show(r, fly); render(); $('#river').scrollTop = 0;
  document.title = `${r.n} – Od pramene k moři`;
  $('#cap').hidden = false; $('#cap').innerHTML = `${esc(r.n)}<small>${r.land ? 'kam země odtéká' : r.lake ? `rozloha ${smart(r.A)} km²` : `${smart(r.len)} km, průtok ${smart(r.q)} m³/s`}</small>`;
  if (push) { const h = '#' + ((r.unnamed || r.osm) && !r.lake ? `m${X[r.s].toFixed(3)},${Y[r.s].toFixed(3)}` : r.id); if (location.hash !== h) history.pushState(null, '', h); }
}

// úvodní stránka: nic není vybráno a mapa je v původním pohledu
function home({ push = true } = {}) {
  cur = null; tab('river'); hideLand(); pin(null); $('#legend').hidden = true; $('#cap').hidden = true; document.title = 'Od pramene k moři';
  for (const k of ['basin', 'basin-approx', 'up', 'self', 'lake-self', 'down']) map.setFilter(k, none);
  if (push) { history.pushState(null, '', location.pathname + location.search); map.easeTo({ ...HOME, duration: calm() }); }
  $('#river').innerHTML = `<p class="empty" style="margin-top:0">Klikněte v mapě na řeku nebo vodní plochu, případně ji najděte podle názvu. Zobrazí se přítoky až k pramenům, cesta k moři a povodí, ze kterého sbírá vodu.</p>
    <p class="empty">U země uvidíte, kterou řekou a do kterého moře odtéká která její část.</p>
    <div class="try">${[['Q131574', 'Vltava'], ['Q1653', 'Dunaj'], ['Q2140385', 'Lipno'], ['zeme-CZ', 'Česko']].filter(([i]) => byId.has(i)).map(([i, n]) => `<button data-id="${i}">${n}</button>`).join('')}</div>`;
  $('#river').scrollTop = 0;
}

// Kudy voda pokračuje od úseku i: pojmenované řeky, plochy na nich a nakonec moře. before = přeskočit plochy až po tento úsek.
function course(i, before = Infinity) {
  const out = []; let last = -1;
  const names = (l) => `<button class="link" data-l="${l.i0}">${esc(l.n)}</button>`;
  for (; i >= 0; i = nx[rs[i]]) {
    const r = byStart.get(rs[i]), on = (lakesOn.get(rs[i]) ?? []).filter((l) => !l.unnamed && l.o <= i && l.o < before);
    if (r) {
      const big = new Set([...on].sort((a, b) => b.A - a.A).slice(0, 5));
      out.push(`<li><button class="link" data-s="${r.s}">${esc(r.n)}</button>${on.length ? `<span class="sub">přes: ${on.filter((l) => big.has(l)).map(names).join(', ')}${on.length > 5 ? ` a ještě ${on.length - 5}` : ''}</span>` : ''}</li>`);
    } else for (const l of on) out.push(`<li>${names(l)}</li>`);
    last = rs[i];
  }
  return { html: out.join(''), last };
}
function seaHtml(root) { // root = poslední úsek po proudu
  const l = sinkLake.get(root), r = byStart.get(rs[root]);
  if (l && !l.unnamed) return `<li><button class="link" data-l="${l.i0}">${esc(l.n)}</button></li>`;
  return `<li>${esc(r ? r.end || (r.endo ? 'Bezodtoká oblast' : 'Moře') : 'Moře nebo bezodtoká oblast')}</li>`;
}
const render = () => (cur.land ? renderLand() : cur.lake ? renderLake() : renderRiver());
const ccLinks = (r) => r.cc.map((c) => (landBy.has(c) ? `<button class="link" data-c="${c}">${esc(ccName(c))}</button>` : esc(ccName(c)))).join(', ');
const head = (r) => `<h2>${esc(r.n)}</h2><span class="sub">${esc([r.lake ? { 2: 'nádrž', 3: 'jezero s regulovaným odtokem' }[r.k] ?? (r.A > 20 ? 'jezero' : 'jezero nebo rybník') : '', r.alt.join(', ')].filter(Boolean).join(' · '))}${r.lake && r.cc.length ? ' · ' + ccLinks(r) : ''}</span>`;
const small = '<p class="note">Tento tok je menší než nejjemnější dílčí povodí v datech. Na mapě je světle celé dílčí povodí, ve kterém leží; číslo výše platí jen pro tok samotný.</p>';

const pct = (x) => (x < 0.1 ? 'pod 0,1' : num(x, x < 10 ? 1 : 0)) + ' %';
function renderLand() {
  const v = cur, stat = (t, x, u, s) => `<div><dt>${t}</dt><dd>${x} <small>${u}</small>${s ? `<div class="rk">${s}</div>` : ''}</dd></div>`;
  const groups = new Map(); for (const g of v.g) { let s = groups.get(g.sea); if (!s) groups.set(g.sea, (s = { n: g.sea, A: 0, main: [], rest: [] })); s.A += g.A; (g.color ? s.main : s.rest).push(g); }
  const row = (g) => `<li><i style="background:${g.color ?? g.soft}"></i>${g.r ? `<button data-s="${g.r.s}">${esc(g.r.n)}</button>` : '<span>Bezejmenný tok</span>'}<span class="val">${pct(g.pct)}<small>${smart(g.A)} km²</small></span></li>`;
  const rest = (s) => { if (!s.rest.length) return ''; const A = s.rest.reduce((a, g) => a + g.A, 0), l = s.rest.filter((g) => g.r); return `<li><i style="background:linear-gradient(90deg, ${SOFT[0]} 33%, ${SOFT[1]} 33% 66%, ${SOFT[2]} 66%)"></i><span>${s.main.length ? 'ostatní toky' : 'menší toky'} (${num(s.rest.length)})</span><span class="val">${pct((100 * A) / v.B)}<small>${smart(A)} km²</small></span></li></ul>${l.length ? `<details><summary>${l.length > 40 ? '40 největších s názvem' : 'Vypsat ty s názvem'}</summary><ul class="flow">${l.slice(0, 40).map(row).join('')}</ul></details>` : ''}<ul class="flow">`; };
  $('#river').innerHTML = `<h2>${esc(v.n)}</h2>
    <dl class="stats two">${stat('Počet řek', num(v.rn), '', 'toky s názvem v datech')}${stat('Celková délka řek', num(v.rl), 'km', `${num(v.st)} toků včetně bezejmenných`)}${stat('Vodní plochy', smart(v.la), 'km²', `${plural(v.ln, 'plocha', 'plochy', 'ploch')} od 0,1 km²`)}${stat('Rozloha země', '≈ ' + num(v.A), 'km²', `vodní plochy zabírají ${pct((100 * v.la) / (v.part ? v.B : v.A))}${v.part ? ' pokryté části' : ''}`)}</dl>
    ${v.part ? `<p class="note">Data pokrývají jen ${pct((100 * v.B) / v.A)} rozlohy země. Čísla o řekách a plochách platí pro tuto část.</p>` : ''}
    <p class="views"><button class="link" data-r="r">Největší řeky</button><button class="link" data-r="l">Největší vodní plochy</button></p>
    <h3>Kam země odtéká</h3>
    <p class="note" style="margin:0">Řeka je ta, kterou voda zemi opouští nebo ústí do moře. Podíl je z plochy ${v.part ? 'pokryté části ' : ''}země. Menší odtoky mají tlumené barvy, název ukáže najetí myší.</p>
    ${[...groups.values()].sort((a, b) => b.A - a.A).map((s) => `<div class="sea"><b>${esc(s.n)}</b><span>${pct((100 * s.A) / v.B)}</span></div><ul class="flow">${s.main.map(row).join('')}${rest(s)}</ul>`).join('')}
    <p class="note">Do délky se počítají toky s povodím od zhruba 10 km² včetně úseků zatopených přehradami, menší potoky v datech nejsou. Místa bez barvy nemají v datech žádný tok. Řeky na hranici a řeky, které zemí jen protékají, patří do počtu taky.${['RU', 'KZ', 'AZ', 'TM', 'IR'].includes(v.c) ? ' Kaspické moře do vodních ploch nepočítáme.' : ''}</p>`;
}

function renderLake() {
  const l = cur, none = l.o === undefined && l.a === undefined, by0 = l.side === undefined ? null : byStart.get(rs[l.side]);
  const stat = (t, v, u, m, est) => `<div><dt>${t}</dt><dd>${est ? '≈ ' : ''}${v} <small>${u}</small>${l['rk_' + m] ? `<div class="rk">${num(l['rk_' + m])}. v žebříčku</div>` : ''}</dd></div>`;
  const vol = l.V >= 10000 ? [smart(l.V / 1000), 'km³'] : [smart(l.V), 'mil. m³'];
  const by = new Map(); for (const i of l.i) { const k = rs[i], p = by.get(k); if (!p || q[i] > p) by.set(k, q[i]); }
  const named = [...by].filter(([k]) => byStart.has(k)).sort((a, b) => b[1] - a[1]), rest = by.size - named.length;
  const away = l.o === undefined ? null : byStart.get(rs[l.fo ?? l.o]);
  const c = l.o === undefined ? null : course(l.o, l.o);
  $('#river').innerHTML = `${head(l)}
    <p class="views"><button class="link" data-v="lake">Přiblížit na plochu</button></p>
    <dl class="stats">${stat('Rozloha', smart(l.A), 'km²', 'A')}${l.V > 0 ? stat('Objem', ...vol, 'V', l.e) + stat('Průměrná hloubka', num(l.D, 1), 'm', 'D', l.e || l.k) : ''}${l.side !== undefined ? '' : stat('Povodí', smart(l.W), 'km²', 'W') + stat(l.a !== undefined ? 'Přitéká' : 'Odtéká', smart(l.q), 'm³/s')}${stat('Hladina', num(l.z), 'm n. m.')}</dl>
    ${l.e ? '<p class="note">Objem a hloubka jsou odhad z tvaru okolního terénu.</p>' : l.k && l.V > 0 ? '<p class="note">Objem platí pro plnou nádrž, rozloha může být z doby s nižší hladinou. Hloubka je proto spíš horní odhad.</p>' : ''}
    <h3>Odtok a cesta k moři</h3>
    ${l.side !== undefined ? `<p class="note" style="margin:0">Leží u ${by0 ? `řeky <button class="link" data-s="${by0.s}">${esc(by0.n)}</button>` : 'velké řeky bez názvu'}. Jak je s ní propojená, z dat nepoznáme.</p>` : none ? '<p class="note" style="margin:0">Plocha je menší než říční síť v datech, takže její odtok neznáme.</p>' : l.a !== undefined ? '<p class="note" style="margin:0">Bezodtoká plocha: voda z ní neodtéká, jen se vypařuje nebo vsakuje.</p>'
      : `<ol class="course"><li><b>${esc(l.n)}</b></li>${c.html}${seaHtml(c.last)}</ol>${away ? '' : '<p class="note">Odtékající tok nemá v datech název.</p>'}`}
    ${none ? '' : `<h3>Přítoky</h3>
    <p class="note" style="margin:0 0 8px">${by.size ? `Přitéká sem ${plural(by.size, 'tok', 'toky', 'toků')}${rest ? `, z toho ${num(rest)} bez názvu` : ''}. Průtok je uvedený u vtoku.` : 'V datech nemá žádný přítok.'}</p>
    <ul class="tree">${named.map(([k, v]) => `<li><div class="row"><span></span><button class="nm" data-s="${k}">${esc(byStart.get(k).n)}</button><span class="val">${smart(v)} m³/s</span></div></li>`).join('')}</ul>`}`;
}

function landsHtml(r) {
  if (!r.cc.length) return '';
  const chip = (c) => (landBy.has(c) ? `<button data-c="${c}">${esc(ccName(c))}</button>` : `<span>${esc(ccName(c))}</span>`);
  return `<h3>Země</h3>${r.cc.length > 1 ? `<p class="note" style="margin:0 0 8px">Protéká ${num(r.cc.length)} zeměmi, od pramene k ústí. Patří sem i země, kde tvoří jen hranici.</p>` : ''}<div class="try lands">${r.cc.map(chip).join('')}</div>`;
}

function lakesHtml(r) {
  const all = (lakesOn.get(r.s) ?? []), on = all.filter((l) => !l.unnamed), un = all.length - on.length, sink = sinkLake.get(r.s);
  if (!all.length) return '';
  const row = (l) => `<li><div class="row"><span></span><button class="nm" data-l="${l.i0}">${esc(l.n)}</button><span class="val">${smart(l.A)} km²</span></div></li>`;
  const list = on.slice(0, 12).map(row).join(''), more = on.slice(12).map(row).join('');
  return `<h3>Vodní plochy na toku</h3>${on.length ? `<p class="note" style="margin:0 0 8px">Od pramene k ústí${un ? `, další ${num(un)} bez názvu` : ''}.</p>` : `<p class="note" style="margin:0">Bez názvu: ${num(un)}.</p>`}
    <ul class="tree">${list}</ul>${more ? `<details><summary>Zobrazit dalších ${on.length - 12}</summary><ul class="tree">${more}</ul></details>` : ''}`;
}

function renderRiver() {
  const r = cur, c = course(nx[r.s]);
  const named = countNamed(r);
  let streams = 0, total = 0; for (let i = r.s; i < r.s + size[r.s]; i++) { total += len[i]; if (rs[i] === i) streams++; }
  const stat = (m) => `<div><dt>${M[m][0]}</dt><dd>${smart(r[m])} <small>${M[m][1]}</small>${r.unnamed ? '' : `<div class="rk">${num(r['rk_' + m])}. v žebříčku</div>`}</dd></div>`;
  $('#river').innerHTML = `
    ${head(r)}
    <dl class="stats">${stat('q')}${stat('len')}${stat('area')}</dl>
    ${r.dry ? '<p class="note">Občasný tok: podle OpenStreetMap je koryto část roku suché. Průtok výše je dlouhodobý průměr z modelu.</p>' : ''}${r.osm ? '<p class="note">Název je z OpenStreetMap.</p>' : ''}${r.cov < 0.6 ? small : ''}
    <h3>Cesta k moři</h3>
    <ol class="course"><li><b>${esc(r.n)}</b></li>${c.html}${seaHtml(c.last < 0 ? r.s : c.last)}</ol>
    ${landsHtml(r)}
    ${lakesHtml(r)}
    <div class="head"><h3>Přítoky</h3>${r.kids.length > 1 ? `<select id="ks" aria-label="Řazení přítoků"><option value="q">podle průtoku</option><option value="len">podle délky</option><option value="area">podle povodí</option><option value="pos">od ústí k prameni</option></select>` : ''}</div>
    <p class="note" style="margin:0 0 8px">${streams > 1 ? `Vodu sem svádí ${plural(streams - 1, 'tok', 'toky', 'toků')}, z toho ${named} s názvem. Celá síť měří ${num(total)} km.` : 'V datech nemá žádný přítok.'}</p>
    <ul class="tree">${kidsHtml(r)}</ul>`;
  const ks = $('#ks'); if (ks) { ks.value = sortKids; ks.onchange = () => { sortKids = ks.value; renderRiver(); }; }
}
function kidsHtml(r) {
  const m = sortKids === 'pos' ? 'q' : sortKids;
  // poloha soutoku na řece r: index úseku, do kterého (přímo či přes bezejmenné toky) ústí
  const pos = (k) => { let i = nx[k.s]; while (rs[i] !== r.s) i = nx[rs[i]]; return i; };
  const list = [...r.kids].sort(sortKids === 'pos' ? (a, b) => pos(a) - pos(b) : (a, b) => b[m] - a[m]);
  return list.map((k) => `<li><div class="row">${k.kids.length ? `<button class="tw" data-x="${k.s}" aria-expanded="false" aria-label="Rozbalit přítoky: ${esc(k.n)}">▸</button>` : '<span></span>'}<button class="nm" data-s="${k.s}">${esc(k.n)}</button><span class="val">${smart(k[m])} ${M[m][1]}</span></div></li>`).join('');
}
$('#river').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.s) select(byStart.get(+b.dataset.s));
  if (b.dataset.l) select(lakes[+b.dataset.l]);
  if (b.dataset.v) zoomLake(cur);
  if (b.dataset.c) select(landBy.get(b.dataset.c));
  if (b.dataset.id) select(byId.get(b.dataset.id));
  if (b.dataset.r) { rank.cc = cur.c; openRank(b.dataset.r); }
  if (b.dataset.x) {
    const li = b.closest('li'), open = li.querySelector(':scope > ul');
    if (open) open.remove(); else li.insertAdjacentHTML('beforeend', `<ul>${kidsHtml(byStart.get(+b.dataset.x))}</ul>`);
    b.textContent = open ? '▸' : '▾'; b.setAttribute('aria-expanded', !open);
  }
});

// ---------- žebříčky ----------
const ML = { A: ['Rozloha', 'km²'], V: ['Objem', 'mil. m³'], D: ['Hloubka', 'm'], W: ['Povodí', 'km²'] };
const rank = { kind: 'r', r: 'q', l: 'A', c: 'rl', cc: '', sea: false, k: 50 };
const MZ = { rl: ['Délka řek', 'km'], rn: ['Počet řek', ''], la: ['Vodní plochy', 'km²'], A: ['Rozloha', 'km²'] };
const metrics = (MM, m) => `<div class="metrics">${Object.keys(MM).map((k) => `<button data-m="${k}" aria-pressed="${k === m}">${MM[k][0]}</button>`).join('')}</div>`;
function renderLands() {
  const m = rank.c, list = [...lands].sort((a, b) => b[m] - a[m]), max = list[0][m];
  $('#rank').innerHTML = `<p class="note" style="margin:0 0 12px">Vyberte zemi a na mapě uvidíte, kterou řekou která její část odtéká.</p>${metrics(MZ, m)}
    <ol class="ranks">${list.map((v, i) => `<li><button data-c="${v.c}"><span class="no">${i + 1}.</span><span>${esc(v.n)}${v.part ? ' <small class="no">jen část</small>' : ''}</span><span class="v">${num(v[m])} ${MZ[m][1]}</span><span class="bar" style="width:${(100 * v[m]) / max}%"></span></button></li>`).join('')}</ol>
    <p class="note">U zemí s poznámkou „jen část“ data nepokrývají celé území, čísla o řekách a plochách jsou proto nižší.</p>`;
}
function renderRank() {
  if (rank.kind === 'c') return renderLands();
  const isL = rank.kind === 'l', MM = isL ? ML : M, m = rank[rank.kind], src = isL ? lakes.filter((l) => ranked(l, m)) : rivers;
  let list = src.filter((r) => (!rank.cc || r.cc.includes(rank.cc)) && (isL || !rank.sea || !r.p) && r[m] > 0).sort((a, b) => b[m] - a[m]);
  const all = list.length, max = list[0]?.[m] || 1; list = list.slice(0, rank.k);
  const ccs = [...new Set(src.flatMap((r) => r.cc))].sort((a, b) => ccName(a).localeCompare(ccName(b), 'cs'));
  if (rank.cc && !ccs.includes(rank.cc)) ccs.push(rank.cc);
  $('#rank').innerHTML = `
    ${metrics(MM, m)}
    <div class="opts"><select id="rc" aria-label="Země"><option value="">Všechny země</option>${ccs.map((c) => `<option value="${c}">${esc(ccName(c))}</option>`).join('')}</select>
    ${isL ? '' : `<label><input type="checkbox" id="rsea" ${rank.sea ? 'checked' : ''}> jen řeky, které nekončí v jiné řece</label>`}</div>
    <ol class="ranks">${list.map((r, i) => `<li><button data-${isL ? `l="${r.i0}"` : `s="${r.s}"`}><span class="no">${i + 1}.</span><span>${esc(r.n)}</span><span class="v">${smart(r[m])} ${MM[m][1]}</span><span class="bar" style="width:${(100 * r[m]) / max}%"></span></button></li>`).join('')}</ol>
    ${all > rank.k ? '<button class="more">Zobrazit dalších 50</button>' : ''}
    <p class="note">${isL ? 'Jen plochy s názvem. Rozlohy jsou z databáze HydroLAKES a u nádrží závisí na výšce hladiny. V pořadí podle objemu a hloubky jsou jen plochy s doloženým objemem; hloubka je průměrná a řadí se jen přírodní jezera. Země je ta, ve které leží odtok.' : 'Průtok je dlouhodobý průměr u ústí podle modelu HydroRIVERS, ne měření. Hodnoty platí pro celou řeku, i když zemí jen protéká. Délka je z Wikidat; kde chybí nebo nesedí, je spočtená ze sítě.'}</p>`;
  $('#rc').value = rank.cc;
  $('#rc').onchange = (e) => { rank.cc = e.target.value; rank.k = 50; renderRank(); };
  if (!isL) $('#rsea').onchange = (e) => { rank.sea = e.target.checked; rank.k = 50; renderRank(); };
}
$('#rank').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.s) return select(byStart.get(+b.dataset.s));
  if (b.dataset.l) return select(lakes[+b.dataset.l]);
  if (b.dataset.c) return select(landBy.get(b.dataset.c));
  if (b.dataset.m) { rank[rank.kind] = b.dataset.m; rank.k = 50; } else rank.k += 50;
  renderRank();
});
function tab(t) {
  $('#river').hidden = t !== 'river'; $('#rank').hidden = t === 'river'; if (t !== 'river') $('#rank').setAttribute('aria-labelledby', 'tab-' + t);
  for (const k of ['river', 'r', 'l', 'c']) $('#tab-' + k).setAttribute('aria-selected', k === t);
}
function openRank(k) { rank.kind = k; rank.k = 50; tab(k); if (lakes) renderRank(); $('#rank').scrollTop = 0; }
$('#tab-river').onclick = () => tab('river');
for (const k of ['r', 'l', 'c']) $('#tab-' + k).onclick = () => openRank(k);
$('#home').onclick = (e) => { if (e.ctrlKey || e.metaKey || e.shiftKey || !lakes || !map) return; e.preventDefault(); home(); };

// ---------- hledání ----------
const inp = $('#q'), hits = $('#hits'); let found = [], act = 0;
function search() {
  const s = fold(inp.value.trim());
  found = !s || !lakes ? [] : [...lands, ...rivers, ...lakes.filter((l) => !l.unnamed)].map((r) => [r, Math.min(...r.f.map((f) => (f === s ? 0 : f.startsWith(s) ? 1 : f.includes(s) ? 2 : 9)))]).filter((x) => x[1] < 9).sort((a, b) => a[1] - b[1] || !!b[0].land - !!a[0].land || (b[0].lake ? b[0].A * 3 : b[0].q) - (a[0].lake ? a[0].A * 3 : a[0].q)).slice(0, 14).map((x) => x[0]);
  act = 0; drawHits(!!s);
}
function drawHits(open) {
  hits.hidden = !open; inp.setAttribute('aria-expanded', open);
  hits.innerHTML = found.map((r, i) => `<li role="option" id="h${i}" aria-selected="${i === act}" data-i="${i}">${esc(r.n)}<small>${esc(r.land ? 'země' : [r.lake ? `vodní plocha, ${smart(r.A)} km²` : r.p ? 'vlévá se do: ' + r.p.n : r.end, r.cc.map(ccName).join(', ')].filter(Boolean).join(' · '))}</small></li>`).join('') || '<li>Řeka, vodní plocha ani země tohoto názvu v datech není. Zkuste ji vybrat na mapě.</li>';
  if (open && found.length) inp.setAttribute('aria-activedescendant', 'h' + act); else inp.removeAttribute('aria-activedescendant');
}
const choose = (r) => { inp.value = ''; drawHits(false); inp.blur(); select(r); };
inp.oninput = search; inp.onfocus = () => inp.value && search(); inp.onblur = () => setTimeout(() => drawHits(false), 150);
inp.onkeydown = (e) => {
  if (e.key === 'Escape') return drawHits(false);
  if (e.key === 'Enter' && found[act]) return choose(found[act]);
  if (!found.length || !['ArrowDown', 'ArrowUp'].includes(e.key)) return;
  e.preventDefault(); act = (act + (e.key === 'ArrowDown' ? 1 : found.length - 1)) % found.length; drawHits(true);
  $('#h' + act).scrollIntoView({ block: 'nearest' });
};
hits.onmousedown = (e) => { const li = e.target.closest('[data-i]'); if (li) { e.preventDefault(); choose(found[+li.dataset.i]); } };

// ---------- start ----------
function fromHash() {
  const h = decodeURIComponent(location.hash.slice(1));
  let r = byId.get(h);
  const m = h.match(/^m(-?[\d.]+),(-?[\d.]+)$/); // bezejmenný tok podle polohy ústí, aby odkaz přežil přečíslování dat
  if (!r && m) { let b = 0.02, o = -1; for (let i = 0; i < N; i++) if (rs[i] === i) { const e = Math.abs(X[i] - m[1]) + Math.abs(Y[i] - m[2]); if (e < b) { b = e; o = i; } } if (o >= 0) r = riverAt(o); }
  if (r) select(r, { push: false });
  return !!r;
}
window.addEventListener('popstate', () => { if (lakes && map && !fromHash()) home({ push: false }); });
try {
  await Promise.all([load(), initMap()]);
  const t = $('#rank').hidden ? null : rank.kind; if (!fromHash()) home({ push: false });
  if (t) openRank(t);
} catch (e) {
  console.error(e);
  $('#river').innerHTML = '<p class="empty">Data se nepodařilo načíst. Zkuste stránku obnovit.</p>';
}
