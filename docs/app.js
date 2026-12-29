import * as maplibregl from './vendor/maplibre-gl.mjs';

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const fold = (s) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const num = (x, d = 0) => x.toLocaleString('cs-CZ', { maximumFractionDigits: d });
const smart = (x) => num(x, x < 10 ? 1 : 0);
const plural = (k, a, b, c) => `${num(k)} ${k === 1 ? a : k > 1 && k < 5 ? b : c}`;
const country = new Intl.DisplayNames('cs', { type: 'region' });
const ccName = (c) => (c === 'XK' ? 'Kosovo' : country.of(c));

// ---------- data ----------
// Úseky jsou očíslované tak, že řeka je interval [start, end) a vše proti proudu interval [i, i+size[i]).
let N, nx, size, rs, len, area, q, X, Y, rivers, byStart, byId, basinAt, basinIdx, basinArea;

const end = (s) => { let e = s + 1; while (e < N && rs[e] === s) e++; return e; };

const get = async (u, signal) => { const r = await fetch(u, { signal }); if (!r.ok) throw new Error(u + ' ' + r.status); return r; };
const unzip = async (u, signal) => {
  const b = await (await get(u, signal)).arrayBuffer(), h = new Uint8Array(b, 0, 2);
  if (h[0] !== 0x1f || h[1] !== 0x8b) return b; // server už rozbalil sám
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
};

async function load() {
  const [j, b, h] = await Promise.all([unzip('data/rivers.json.gz').then((x) => JSON.parse(new TextDecoder().decode(x))), unzip('data/reaches.gz'), get('data/basins.bin').then((r) => r.arrayBuffer())]);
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
  rivers = j.rivers;
  byStart = new Map(); byId = new Map();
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

async function initMap() {
  let style;
  try { style = await (await fetch('https://tiles.openfreemap.org/styles/positron', { signal: AbortSignal.timeout(8000) })).json(); }
  catch { style = { version: 8, sources: {}, layers: [{ id: 'bg', type: 'background', paint: { 'background-color': '#eef2f1' } }] }; }
  const have = new Set(await (await get('data/tiles.json')).json());
  maplibregl.addProtocol('reky', async ({ url }, abort) => { const id = url.slice(7); return { data: have.has(id) ? await unzip(`tiles/${id}.pbf.gz`, abort.signal) : new ArrayBuffer(0) }; });
  map = new maplibregl.Map({ container: 'map', style, center: [15.4, 49.8], zoom: 6, minZoom: 3, maxZoom: 13, dragRotate: false, pitchWithRotate: false, attributionControl: false });
  window.map = map;
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
  map.addControl(new maplibregl.ScaleControl(), 'bottom-right');
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: 'Řeky a povodí: <a href="o-datech.html">HydroSHEDS © WWF</a> | Názvy: Wikidata | Terén: Mapzen Terrain Tiles' }), 'bottom-right');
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
  const line = (id, color, k, a, filter) => add({ id, type: 'line', source: 'h', 'source-layer': 'r', ...(filter && { filter }), layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': color, 'line-width': W(k, a) } });
  line('net', '#8fb8cc', 1, 0);
  line('up', '#1f8fc4', 1.15, 0.2, none);
  line('down', '#d9622b', 1, 1.8, none);
  line('self', '#0b4f8a', 1.1, 1.8, none);

  const pick = (p) => {
    const f = map.queryRenderedFeatures([[p.x - 6, p.y - 6], [p.x + 6, p.y + 6]], { layers: ['net'] });
    return f.length ? f.reduce((a, b) => (b.properties.w > a.properties.w ? b : a)).properties.i : -1;
  };
  map.on('click', (e) => { const i = pick(e.point); if (i >= 0) select(riverAt(rs[i]), { fly: false }); });
  const tip = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 10 });
  map.on('mousemove', (e) => {
    const i = pick(e.point);
    map.getCanvas().style.cursor = i >= 0 ? 'pointer' : '';
    if (i < 0) { tip.remove(); return; }
    const r = byStart.get(rs[i]);
    tip.setLngLat(e.lngLat).setHTML(`<b>${esc(r ? r.n : 'Bezejmenný tok')}</b><br>průtok zde ${smart(q[i])} m³/s`).addTo(map);
  });
  map.on('mouseout', () => tip.remove());
}

function show(r, fly) {
  const s = r.s, e = s + size[s];
  let cov = 0; for (let k = 0; k < basinIdx.length; k++) if (basinIdx[k] >= s && basinIdx[k] < e) cov += basinArea[k];
  r.cov = cov / r.area;
  const down = [];
  for (let i = nx[s]; i >= 0; i = nx[rs[i]]) down.push(range(rs[i], i + 1));
  map.setFilter('basin', range(s, e));
  let o = -1;
  if (r.cov < 0.6) for (o = s; o >= 0 && !basinAt.has(o); o = nx[o]);
  map.setFilter('basin-approx', o >= 0 ? ['==', ['get', 'i'], o] : none);
  map.setFilter('up', range(s, e));
  map.setFilter('self', range(s, r.e));
  map.setFilter('down', down.length ? ['any', ...down] : none);
  $('#legend').hidden = false;
  if (fly) {
    let a = 999, b = 999, c = -999, d = -999;
    for (let i = s; i < e; i++) { a = Math.min(a, X[i]); c = Math.max(c, X[i]); b = Math.min(b, Y[i]); d = Math.max(d, Y[i]); }
    map.fitBounds([[a, b], [c, d]], { padding: Math.min(90, innerWidth / 9), maxZoom: 11, duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 900 });
  }
}

// ---------- panel ----------
let cur = null, sortKids = 'q';
const M = { q: ['Průtok', 'm³/s'], len: ['Délka', 'km'], area: ['Povodí', 'km²'] };

function select(r, { fly = true, push = true } = {}) {
  cur = r; tab('river'); show(r, fly); renderRiver(); $('#river').scrollTop = 0;
  if (push) { const h = '#' + (r.unnamed ? 'u' + r.s : r.id); if (location.hash !== h) history.pushState(null, '', h); }
}

function seaOf(r) {
  let o = r; while (o.p) o = o.p;
  let i = r.s; while (nx[i] >= 0) i = nx[i];
  if (rs[i] === o.s || rs[i] === r.s) return o.end || (o.endo ? 'Bezodtoká oblast' : 'Moře');
  return 'Moře nebo bezodtoká oblast';
}

function renderRiver() {
  const r = cur, chain = []; for (let k = r.p; k; k = k.p) chain.push(k);
  const named = countNamed(r);
  let streams = 0, total = 0; for (let i = r.s; i < r.s + size[r.s]; i++) { total += len[i]; if (rs[i] === i) streams++; }
  const stat = (m) => `<div><dt>${M[m][0]}</dt><dd>${smart(r[m])} <small>${M[m][1]}</small>${r.unnamed ? '' : `<div class="rk">${num(r['rk_' + m])}. v žebříčku</div>`}</dd></div>`;
  $('#river').innerHTML = `
    <h2>${esc(r.n)}</h2>
    <span class="sub">${esc([r.alt.join(', '), r.cc.map(ccName).join(', ')].filter(Boolean).join(' · '))}</span>
    <dl class="stats">${stat('q')}${stat('len')}${stat('area')}</dl>
    ${r.cov < 0.6 ? '<p class="note">Tento tok je menší než nejjemnější dílčí povodí v datech. Na mapě je světle celé dílčí povodí, ve kterém leží; číslo výše platí jen pro tok samotný.</p>' : ''}
    <h3>Cesta k moři</h3>
    <ol class="course"><li><b>${esc(r.n)}</b></li>${chain.map((k) => `<li><button class="link" data-s="${k.s}">${esc(k.n)}</button></li>`).join('')}<li>${esc(seaOf(r))}</li></ol>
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
  if (b.dataset.x) {
    const li = b.closest('li'), open = li.querySelector(':scope > ul');
    if (open) open.remove(); else li.insertAdjacentHTML('beforeend', `<ul>${kidsHtml(byStart.get(+b.dataset.x))}</ul>`);
    b.textContent = open ? '▸' : '▾'; b.setAttribute('aria-expanded', !open);
  }
});

// ---------- žebříčky ----------
const rank = { m: 'q', cc: '', sea: false, k: 50 };
function renderRank() {
  let list = rivers.filter((r) => (!rank.cc || r.cc.includes(rank.cc)) && (!rank.sea || !r.p)).sort((a, b) => b[rank.m] - a[rank.m]);
  const all = list.length, max = list[0]?.[rank.m] || 1; list = list.slice(0, rank.k);
  const ccs = [...new Set(rivers.flatMap((r) => r.cc))].sort((a, b) => ccName(a).localeCompare(ccName(b), 'cs'));
  $('#rank').innerHTML = `
    <div class="metrics">${Object.keys(M).map((m) => `<button data-m="${m}" aria-pressed="${m === rank.m}">${M[m][0]}</button>`).join('')}</div>
    <div class="opts"><select id="rc" aria-label="Země"><option value="">Všechny země</option>${ccs.map((c) => `<option value="${c}">${esc(ccName(c))}</option>`).join('')}</select>
    <label><input type="checkbox" id="rsea" ${rank.sea ? 'checked' : ''}> jen řeky, které nekončí v jiné řece</label></div>
    <ol class="ranks">${list.map((r, i) => `<li><button data-s="${r.s}"><span class="no">${i + 1}.</span><span>${esc(r.n)}</span><span class="v">${smart(r[rank.m])} ${M[rank.m][1]}</span><span class="bar" style="width:${(100 * r[rank.m]) / max}%"></span></button></li>`).join('')}</ol>
    ${all > rank.k ? '<button class="more">Zobrazit dalších 50</button>' : ''}
    <p class="note">Průtok je dlouhodobý průměr u ústí podle modelu HydroRIVERS, ne měření. Hodnoty platí pro celou řeku, i když zemí jen protéká. Délka je z Wikidat; kde chybí nebo nesedí, je spočtená ze sítě.</p>`;
  $('#rc').value = rank.cc;
  $('#rc').onchange = (e) => { rank.cc = e.target.value; rank.k = 50; renderRank(); };
  $('#rsea').onchange = (e) => { rank.sea = e.target.checked; rank.k = 50; renderRank(); };
}
$('#rank').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.m) { rank.m = b.dataset.m; rank.k = 50; renderRank(); } else if (b.dataset.s) select(byStart.get(+b.dataset.s)); else { rank.k += 50; renderRank(); }
});
function tab(t) {
  for (const k of ['river', 'rank']) { $('#' + k).hidden = k !== t; $('#tab-' + k).setAttribute('aria-selected', k === t); }
}
$('#tab-river').onclick = () => tab('river');
$('#tab-rank').onclick = () => { tab('rank'); if (rivers) renderRank(); };

// ---------- hledání ----------
const inp = $('#q'), hits = $('#hits'); let found = [], act = 0;
function search() {
  const s = fold(inp.value.trim());
  found = !s || !rivers ? [] : rivers.map((r) => [r, Math.min(...r.f.map((f) => (f === s ? 0 : f.startsWith(s) ? 1 : f.includes(s) ? 2 : 9)))]).filter((x) => x[1] < 9).sort((a, b) => a[1] - b[1] || b[0].q - a[0].q).slice(0, 12).map((x) => x[0]);
  act = 0; drawHits(!!s);
}
function drawHits(open) {
  hits.hidden = !open; inp.setAttribute('aria-expanded', open);
  hits.innerHTML = found.map((r, i) => `<li role="option" id="h${i}" aria-selected="${i === act}" data-i="${i}">${esc(r.n)}<small>${esc([r.p ? 'přítok: ' + r.p.n : r.end, r.cc.map(ccName).join(', ')].filter(Boolean).join(' · '))}</small></li>`).join('') || '<li>Žádná řeka tohoto názvu v datech není. Zkuste ji vybrat na mapě.</li>';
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
  const r = byId.get(h) ?? (/^u\d+$/.test(h) && +h.slice(1) < N ? riverAt(rs[+h.slice(1)]) : null);
  if (r) select(r, { push: false });
  return !!r;
}
window.addEventListener('popstate', fromHash);
try {
  await Promise.all([load(), initMap()]);
  if (!fromHash()) $('#river').innerHTML = '<p class="empty">Klikněte na řeku v mapě, nebo ji najděte podle názvu. Zobrazí se její přítoky až k pramenům, cesta k moři a plocha, ze které sbírá vodu.</p>';
  if (!$('#rank').hidden) renderRank();
} catch (e) {
  console.error(e);
  $('#river').innerHTML = '<p class="empty">Data se nepodařilo načíst. Zkuste stránku obnovit.</p>';
}
