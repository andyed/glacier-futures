// Glacier futures viewer: one glacier's bundle (pipeline/bake.py, plus the finer
// drawing grid from pipeline/detail.py when there is one) as a lit 3D block
// whose ice follows the chosen year and emissions scenario (scene.js).
// Bundle format: web/glaciers/<slug>/meta.json and detail.json; each raster file is
// decoded through the muriel.heightfield/2 header those files carry under
// "heightfields" (muriel/geo_heightfield.mjs, pinned in index.html's import map at
// the commit pyproject.toml pins for the pipeline).
//
// URL: ?g=<slug>&s=<ssp126|ssp245|ssp585>&y=<year>&x=<exaggeration>
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { decodeHeightfield, decodeTable, rawView } from 'muriel/geo_heightfield.mjs';
import { buildScene } from './scene.js';

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const pct = (v) => `${Math.round(v * 100)}%`;
const VIEW = { az: THREE.MathUtils.degToRad(-8), el: THREE.MathUtils.degToRad(30) };   // from the south, a little west

export async function loadBundle(base) {
  const meta = await (await fetch(`${base}/meta.json`)).json();
  const [bedBuf, iceBuf] = await Promise.all(['bed.i16', 'ice.u8'].map(async (f) => (await fetch(`${base}/${f}`)).arrayBuffer()));
  const { years, step, scenarios } = meta, H = meta.heightfields;
  if (!H) throw new Error(`${base}/meta.json has no heightfield headers; run pipeline/heightfields.py`);
  const frames = (years[1] - years[0]) / step + 1;
  if (H['ice.u8'].bands !== scenarios.length * frames) throw new Error(`ice.u8 header has ${H['ice.u8'].bands} bands, expected ${scenarios.length * frames}`);
  // muriel checks each file's byte count against its header and throws on a mismatch.
  const bed = decodeHeightfield(H['bed.i16'], bedBuf).data;   // metres
  // Ice stays as raw codes (every scenario x keyframe band) with the lookup table
  // beside them, so a frame is decoded only when it is drawn.
  const ice = rawView(H['ice.u8'], iceBuf), decode = decodeTable(H['ice.u8']);
  return { meta, bed, ice, frames, decode };
}

// Ice thickness per OGGM map cell for a fractional year, interpolated between keyframes.
export function thicknessAt(b, scenario, year, out) {
  const { meta, ice, frames, decode } = b, n = meta.nx * meta.ny;
  const t = Math.min(frames - 1, Math.max(0, (year - meta.years[0]) / meta.step));
  const a = Math.min(frames - 2, Math.floor(t)), f = t - a;
  const pa = (scenario * frames + a) * n, pb = pa + n;
  for (let k = 0; k < n; k++) out[k] = decode[ice[pa + k]] * (1 - f) + decode[ice[pb + k]] * f;
  return out;
}

/**
 * The grid the glacier is drawn on: detail.json's finer terrain and starting ice
 * when the bundle has one made for this meta.json, otherwise OGGM's own grid with
 * its first-year ice. Either way OGGM's share left decides how the ice changes.
 */
export async function loadGrid(base, b) {
  const { meta } = b;
  const res = await fetch(`${base}/detail.json`).catch(() => null);
  if (res?.ok) {
    const d = await res.json();
    if (['rgi', 'nx', 'ny', 'dxM', 'x0', 'y0'].every((k) => d.of?.[k] === meta[k])) {
      if (!d.heightfields) throw new Error(`${base}/detail.json has no heightfield headers; run pipeline/heightfields.py`);
      const [surface, thick] = await Promise.all(['surface.u16', 'thick.u16'].map(async (f) =>
        decodeHeightfield(d.heightfields[f], await (await fetch(`${base}/${f}`)).arrayBuffer()).data));
      return { nx: d.nx, ny: d.ny, cellM: d.cellM, surface, thick, detail: d };
    }
    console.warn('detail.json was made for another bake of this glacier; drawing OGGM\'s grid');
  }
  const n = meta.nx * meta.ny, surface = new Float32Array(n), thick = new Float32Array(n);
  for (let k = 0; k < n; k++) { thick[k] = b.decode[b.ice[k]]; surface[k] = b.bed[k] + thick[k]; }
  return { nx: meta.nx, ny: meta.ny, cellM: meta.dxM, surface, thick, detail: null };
}

// Sources, one row per layer of the view. Credits carry their layer (bundles
// baked before it was recorded are placed by DOI); the order is the reading order.
const LAYERS = [
  ['future', 'Future ice', 'projection'], ['climate', 'Climate', 'model input'], ['ice', 'Starting ice', 'modelled'],
  ['terrain', 'Terrain drawn', 'measured'], ['bed', 'Bed', 'derived'], ['outline', 'Glacier outline', 'mapped'],
  ['model-terrain', 'Terrain the model runs on', 'measured'],
];
const LAYER_BY_DOI = {
  '10.5194/gmd-12-909-2019': 'future', '10.5281/zenodo.8286064': 'future', '10.5194/tc-18-5045-2024': 'future',
  '10.5194/gmd-9-1937-2016': 'climate', '10.48364/ISIMIP.342217': 'climate', '10.7265/N5-RGI-60': 'outline',
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function sources(meta, grid) {
  const credits = [...meta.credits, ...(grid.detail?.credits ?? [])];
  const rows = Object.fromEntries(LAYERS.map(([k]) => [k, []]));
  for (const c of credits) {
    let k = c.layer ?? LAYER_BY_DOI[c.doi] ?? (/^Terrain/.test(c.text) ? 'model-terrain' : 'future');
    if (k === 'model-terrain' && !grid.detail) k = 'terrain';   // without a detail grid, OGGM's terrain is the one drawn
    // "Glacier outline: ..." under a row named Glacier outline says it twice.
    const text = c.text.replace(/\.$/, '').replace(/^(Glacier outline|Terrain): /, '');
    rows[k].push(`${esc(text)}${c.doi ? `, <a href="https://doi.org/${c.doi}">doi:${c.doi}</a>` : ''}.`);
  }
  rows.bed.push(grid.detail ? 'The terrain drawn minus the starting ice: not surveyed. Fixed over time.'
    : 'OGGM\'s terrain minus its estimate of the ice thickness: not surveyed. Fixed over time.');
  $('.gf-src dl').innerHTML = LAYERS.filter(([k]) => rows[k].length)
    .map(([k, name, kind]) => `<div><dt>${name}<i>${kind}</i></dt><dd>${rows[k].map((r) => `<span>${r}</span>`).join('')}</dd></div>`).join('');
  $('.gf-src-short').textContent = [`OGGM ${meta.oggm}`, `${meta.models.length} climate models`, ...(grid.detail ? ['Farinotti 2019', 'Copernicus GLO-30'] : ['Copernicus DEM'])].join(' · ');
  // What the model leaves out: Zekollari et al. 2024, sections 4.2.1-4.2.2, and OGGM's distribute_2d docstring.
  $('.gf-caveats').innerHTML = [
    `A projection, not an observation: each scenario is the median of ${meta.models.length} CMIP6 climate models run through OGGM for ${esc(meta.rgi)}; the percentages are OGGM's whole-glacier volume.`,
    grid.detail
      ? `The ice is drawn from the mapped starting thickness on ${Math.round(grid.cellM)} m terrain, thinned in each place by OGGM's share left there (each ${Math.round(meta.dxM)} m map cell's median thickness over its ${meta.years[0]} median).`
      : `The ice is drawn on OGGM's ${Math.round(meta.dxM)} m map grid.`,
    'OGGM works out melt from temperature alone and leaves out calving and debris.',
    'OGGM moves ice along one flowline; the map spreads its result over the glacier afterwards, thinnest ice first in each elevation band: a picture consistent with the modelled volume, not a 2D ice-flow simulation.',
    'The bed is fixed; lakes that open as the ice leaves are not drawn; neighbouring glaciers show without their ice.',
    'Heights are exaggerated by the factor shown.',
  ].map((t) => `<li>${t}</li>`).join('');
}

// Camera distance at which the whole block fits the view, from a fixed direction.
export function fitView(camera, controls, box) {
  const c = box.getCenter(new THREE.Vector3());
  const dir = new THREE.Vector3(Math.sin(VIEW.az) * Math.cos(VIEW.el), Math.sin(VIEW.el), Math.cos(VIEW.az) * Math.cos(VIEW.el));
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((q) => new THREE.Vector3(q & 1 ? box.max.x : box.min.x, q & 2 ? box.max.y : box.min.y, q & 4 ? box.max.z : box.min.z));
  const fits = (dist) => {
    camera.position.copy(c).addScaledVector(dir, dist);
    camera.lookAt(c); camera.updateMatrixWorld();
    return corners.every((p) => { const v = p.clone().project(camera); return Math.abs(v.x) <= 0.95 && Math.abs(v.y) <= 0.9 && v.z < 1; });
  };
  let lo = 0.01, hi = 1000;
  for (let i = 0; i < 40; i++) { const mid = Math.sqrt(lo * hi); if (fits(mid)) hi = mid; else lo = mid; }
  fits(hi);
  controls.target.copy(c);
  controls.minDistance = hi * 0.1; controls.maxDistance = hi * 3;
  controls.update();
  return hi;
}

// Default height exaggeration: x2 where the relief is small beside the block's
// width, less where the mountains already stand tall (a small glacier under a
// high wall), so the block never turns into a tower.
export function defaultExag(grid) {
  let lo = Infinity, hi = -Infinity;
  for (let k = 0; k < grid.surface.length; k++) {
    lo = Math.min(lo, grid.surface[k] - grid.thick[k]); hi = Math.max(hi, grid.surface[k]);
  }
  const width = (Math.min(grid.nx, grid.ny) - 1) * grid.cellM;
  return [2, 1.5].find((x) => (hi - lo) * x <= 0.5 * width) ?? 1;
}

async function main() {
  const index = await (await fetch('glaciers/index.json')).json();
  const slug = index.some((g) => g.slug === params.get('g')) ? params.get('g') : index[0].slug;
  if (index.length > 1) {
    const pick = $('.gf-pick'), sel = pick.querySelector('select');
    sel.innerHTML = index.map((g) => `<option value="${g.slug}"${g.slug === slug ? ' selected' : ''}>${g.name}</option>`).join('');
    sel.addEventListener('change', () => { params.set('g', sel.value); params.delete('y'); location.search = params; });
    pick.hidden = false;
  }
  const base = `glaciers/${slug}`;
  const [b, notes] = await Promise.all([loadBundle(base), fetch('glaciers/notes.json').then((r) => (r.ok ? r.json() : null)).catch(() => null)]);
  const grid = await loadGrid(base, b);
  // check.py's comparison with OGGM's published runs; a glacier without one says so.
  const check = !index.find((g) => g.slug === slug)?.checked ? null : await fetch(`${base}/check.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const { meta } = b, [y0, y1] = meta.years;
  document.title = `${meta.name}: projected ice to ${y1}`;
  $('.gf-name').textContent = meta.name;
  $('.gf-sub').textContent = [meta.region, `Projected ice, ${y0} to ${y1}`].filter(Boolean).join(' · ');
  $('.gf-key .gf-lost').textContent = `ice lost since ${y0}`;
  // A glacier's own caveat (web/glaciers/notes.json) sits beside the percentage it qualifies.
  const note = notes?.[slug];
  const caveat = $('.gf-caveat'); caveat.textContent = note ?? ''; caveat.hidden = !note;
  sources(meta, grid);

  // Scene.
  const canvas = $('canvas'), stage = $('.gf-stage');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(new THREE.Color(getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#061019'), 1);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.05;
  const camera = new THREE.PerspectiveCamera(30, 1, 0.02, 2000);
  let exag = Math.min(5, Math.max(1, +params.get('x') || defaultExag(grid)));
  const view = buildScene(b, grid, exag);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.47;
  let moved = false, dirty = true;
  const frame = () => view.setHaze(0.85 / fitView(camera, controls, view.box));
  controls.addEventListener('start', () => { moved = true; });
  controls.addEventListener('change', () => { dirty = true; });
  const resize = () => {
    renderer.setSize(stage.clientWidth, stage.clientHeight, false);
    camera.aspect = stage.clientWidth / Math.max(1, stage.clientHeight);
    camera.updateProjectionMatrix();
    if (!moved) frame();
    dirty = true;
  };
  new ResizeObserver(resize).observe(stage);

  // State and controls.
  const ids = meta.scenarios.map((s) => s.id);
  let scenario = Math.max(0, ids.indexOf(params.get('s') ?? 'ssp245'));
  let year = Math.min(y1, Math.max(y0, +params.get('y') || y0));
  const yearIn = $('.gf-year input'), yearOut = $('.gf-year output'), playBtn = $('.gf-play');
  const exagIn = $('.gf-exag input'), exagOut = $('.gf-exag output'), left = $('.gf-left'), checkLine = $('.gf-check');
  yearIn.min = y0; yearIn.max = y1;
  $('.gf-ssp').innerHTML = meta.scenarios.map((s, k) => `<button type="button" data-k="${k}" title="${s.name}">${s.label}<small>${s.name}</small></button>`).join('');
  const sspBtns = [...document.querySelectorAll('.gf-ssp button')];
  const syncUrl = () => {
    params.set('g', slug); params.set('s', ids[scenario]); params.set('y', String(Math.round(year))); params.set('x', String(exag));
    history.replaceState(null, '', `?${params}`);
  };
  const apply = () => {
    view.setState({ year, scenario });
    const s = meta.scenarios[scenario], v = s.volumeLeft, yi = Math.round(year) - y0;
    yearOut.textContent = yearIn.value = String(Math.round(year));
    sspBtns.forEach((btn, k) => btn.setAttribute('aria-pressed', String(k === scenario)));
    const c = check?.rows.find((r) => r.ssp === s.id && r.year === 2100);
    checkLine.innerHTML = !check ? 'Volume not yet checked against OGGM\'s published projection.'
      : c ? `Volume checked against <a href="https://doi.org/${check.doi}">OGGM's published projection</a>: ${s.name} in 2100, published ${pct(c.published.median)}, here ${pct(c.ours.median)}. Largest gap across 2040, 2070 and 2100, all scenarios: ${check.worstPoints.toFixed(1)} points.` : '';
    left.innerHTML = `<b>${pct(v.median[yi])}</b> of the glacier's modelled ${y0} ice left in ${Math.round(year)} · ${s.name}, median of ${s.models} climate models (range ${pct(v.min[yi])}–${pct(v.max[yi])}) · projection`;
    dirty = true;
  };
  let playing = false, last = 0;
  const stop = () => { playing = false; playBtn.textContent = '▶'; playBtn.setAttribute('aria-label', 'Play'); syncUrl(); };
  playBtn.addEventListener('click', () => {
    if (playing) return stop();
    if (year >= y1) year = y0;
    playing = true; last = performance.now(); playBtn.textContent = '❚❚'; playBtn.setAttribute('aria-label', 'Pause');
  });
  yearIn.addEventListener('input', () => { if (playing) stop(); year = +yearIn.value; apply(); syncUrl(); });
  sspBtns.forEach((btn, k) => btn.addEventListener('click', () => { scenario = k; apply(); if (!playing) syncUrl(); }));
  // Heights follow the slider at once; shadows are re-baked for the new heights once it rests.
  let rebake = 0;
  const setExag = (x, bake) => {
    exag = x; exagIn.value = String(x); exagOut.textContent = String(x);
    if (bake) view.setExag(x); else view.setExagFast(x);
    if (!moved) frame();
    dirty = true;
  };
  exagIn.addEventListener('input', () => {
    setExag(+exagIn.value, false); syncUrl();
    clearTimeout(rebake); rebake = setTimeout(() => setExag(exag, true), 250);
  });
  setExag(exag, false);
  apply();

  // Ten years a second; play stops at the end.
  renderer.setAnimationLoop((now) => {
    if (playing) {
      year = Math.min(y1, year + ((now - last) / 1000) * 10); last = now; apply();
      if (year >= y1) stop();
    }
    if (controls.update()) dirty = true;
    if (dirty) { renderer.render(view.scene, camera); dirty = false; }
  });
  // For scripted captures (tests, clips): exact years without real-time playback.
  window.glacierFutures = {
    meta, grid: { nx: grid.nx, ny: grid.ny, cellM: grid.cellM, detail: !!grid.detail },
    setYear: (y) => { year = y; apply(); }, setScenario: (k) => { scenario = k; apply(); },
    setExag: (x) => setExag(x, true), get bakeMs() { return view.bakeMs; },
    get year() { return year; }, get scenario() { return ids[scenario]; }, render: () => renderer.render(view.scene, camera),
  };
}

if (typeof document !== 'undefined' && document.querySelector('.gf-stage')) main().catch((e) => {
  document.querySelector('.gf-left').textContent = `Could not load the glacier: ${e.message}`;
  console.error(e);
});
