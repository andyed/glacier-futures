// Glacier futures viewer: one glacier's bundle (pipeline/bake.py) as a 3D
// terrain with an ice shell whose thickness follows the chosen year and
// emissions scenario. Bundle format: web/glaciers/<slug>/meta.json.
//
// URL: ?g=<slug>&s=<ssp126|ssp245|ssp585>&y=<year>&x=<exaggeration>
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const $ = (s) => document.querySelector(s);
const params = new URLSearchParams(location.search);
const pct = (v) => `${Math.round(v * 100)}%`;
const ICE_MIN_M = 1;

export async function loadBundle(base) {
  const meta = await (await fetch(`${base}/meta.json`)).json();
  const [bedBuf, iceBuf] = await Promise.all(['bed.i16', 'ice.u8'].map(async (f) => (await fetch(`${base}/${f}`)).arrayBuffer()));
  const { nx, ny, years, step, scenarios } = meta;
  const frames = (years[1] - years[0]) / step + 1;
  const bed = new Int16Array(bedBuf), ice = new Uint8Array(iceBuf);
  if (bed.length !== nx * ny) throw new Error(`bed.i16: ${bed.length} values, expected ${nx * ny}`);
  if (ice.length !== scenarios.length * frames * nx * ny) throw new Error(`ice.u8: ${ice.length} values, expected ${scenarios.length * frames * nx * ny}`);
  // Decode table: thickness = (v / 255)^2 * iceMaxM.
  const decode = new Float32Array(256);
  for (let v = 0; v < 256; v++) decode[v] = (v / 255) ** 2 * meta.iceMaxM;
  return { meta, bed, ice, frames, decode };
}

// Ice thickness per cell for a fractional year, interpolated between keyframes.
export function thicknessAt(b, scenario, year, out) {
  const { meta, ice, frames, decode } = b, n = meta.nx * meta.ny;
  const t = Math.min(frames - 1, Math.max(0, (year - meta.years[0]) / meta.step));
  const a = Math.min(frames - 2, Math.floor(t)), f = t - a;
  const pa = (scenario * frames + a) * n, pb = pa + n;
  for (let k = 0; k < n; k++) out[k] = decode[ice[pa + k]] * (1 - f) + decode[ice[pb + k]] * f;
  return out;
}

const VERT = /* glsl */`
  uniform float uExag; uniform int uLayer;
  attribute float bed; attribute float surf;
  varying vec3 vPos; varying float vBed; varying float vIce;
  void main() {
    vec3 p = position;
    p.y = (uLayer == 0 ? bed : surf) * 0.001 * uExag;   // metres -> km, exaggerated
    vPos = (modelMatrix * vec4(p, 1.0)).xyz;
    vBed = bed; vIce = surf - bed;
    gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
  }`;
const LIGHT = /* glsl */`
  vec3 faceNormal() { vec3 n = normalize(cross(dFdx(vPos), dFdy(vPos))); return n.y < 0.0 ? -n : n; }
  float lambert(vec3 n) { return max(dot(n, normalize(vec3(-0.6, 0.8, -0.5))), 0.0); }`;
const ROCK_FRAG = /* glsl */`
  varying vec3 vPos; varying float vBed; varying float vIce;
  ${LIGHT}
  vec3 ramp3(float t, vec3 a, vec3 b, vec3 c) { return t < 0.5 ? mix(a, b, t * 2.0) : mix(b, c, t * 2.0 - 1.0); }
  void main() {
    vec3 col = vBed <= 0.0
      ? mix(vec3(0.80, 0.42, 0.24), vec3(0.52, 0.20, 0.13), clamp(-vBed / 500.0, 0.0, 1.0))   // rock below sea level
      : ramp3(clamp(vBed / 2500.0, 0.0, 1.0), vec3(0.36, 0.41, 0.36), vec3(0.52, 0.50, 0.42), vec3(0.78, 0.76, 0.72));
    gl_FragColor = vec4(col * (0.35 + 0.8 * lambert(faceNormal())), 1.0);
  }`;
const ICE_FRAG = /* glsl */`
  varying vec3 vPos; varying float vBed; varying float vIce;
  ${LIGHT}
  void main() {
    if (vIce < ${ICE_MIN_M.toFixed(1)}) discard;
    vec3 n = faceNormal(), v = normalize(cameraPosition - vPos);
    float fres = pow(1.0 - abs(dot(n, v)), 2.0);
    vec3 col = mix(vec3(0.84, 0.93, 0.98), vec3(1.0), fres) * (0.72 + 0.4 * lambert(n));
    gl_FragColor = vec4(min(col, vec3(1.0)), 0.62 + 0.33 * fres);
  }`;

function buildGeometry(meta, bed) {
  const { nx, ny, dxM } = meta, n = nx * ny;
  const w = ((nx - 1) * dxM) / 1000, h = ((ny - 1) * dxM) / 1000;   // km
  const pos = new Float32Array(n * 3);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    pos[3 * k] = (i / (nx - 1) - 0.5) * w; pos[3 * k + 2] = (j / (ny - 1) - 0.5) * h;   // row 0 (north) at -z, far side
  }
  const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
  let o = 0;
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    idx.set([a, c, b, b, c, d], o); o += 6;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('bed', new THREE.BufferAttribute(Float32Array.from(bed), 1));
  g.setAttribute('surf', new THREE.BufferAttribute(Float32Array.from(bed), 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  return { g, w, h };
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
  const [b, notes] = await Promise.all([loadBundle(`glaciers/${slug}`), fetch('glaciers/notes.json').then((r) => (r.ok ? r.json() : null)).catch(() => null)]);
  // check.py's comparison with OGGM's published runs; a glacier without one says so.
  const check = !index.find((g) => g.slug === slug)?.checked ? null : await fetch(`glaciers/${slug}/check.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const { meta } = b, [y0, y1] = meta.years, n = meta.nx * meta.ny;
  document.title = `${meta.name}: projected ice to ${y1}`;
  $('.gf-name').textContent = meta.name;
  $('.gf-sub').textContent = [meta.region, `Projected ice, ${y0} to ${y1}`].filter(Boolean).join(' · ');
  // What the model leaves out (Zekollari et al. 2024, sections 4.2.1-4.2.2; OGGM's distribute_2d docstring),
  // A glacier's own caveat (web/glaciers/notes.json) sits beside the percentage it qualifies.
  const note = notes?.[slug];
  $('.gf-note').textContent = `A projection: the median of ${meta.models.length} climate models run through the OGGM glacier model (${meta.rgi}). `
    + `OGGM works out melt from temperature alone and leaves out calving and debris. The map spreads its result over the glacier; `
    + `the bed stays fixed and new lakes are not drawn. Heights are exaggerated by the factor shown.`;
  const caveat = $('.gf-caveat'); caveat.textContent = note ?? ''; caveat.hidden = !note;
  $('.gf-credits ul').innerHTML = meta.credits.map((c) => `<li>${c.text.replace(/\.$/, '')}${c.doi ? `, <a href="https://doi.org/${c.doi}">doi:${c.doi}</a>` : ''}.</li>`).join('');

  // Scene.
  const canvas = $('canvas'), stage = $('.gf-stage');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
  renderer.setClearColor(0x061019);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(40, 1, 0.05, 1000);
  const { g, w, h } = buildGeometry(meta, b.bed);
  const uniforms = { uExag: { value: Math.min(5, Math.max(1, +params.get('x') || 2)) } };
  const rock = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: ROCK_FRAG, uniforms: { ...uniforms, uLayer: { value: 0 } } }));
  const iceMat = new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: ICE_FRAG, uniforms: { ...uniforms, uLayer: { value: 1 } }, transparent: true, depthWrite: false });
  iceMat.uniforms.uExag = rock.material.uniforms.uExag = uniforms.uExag;
  const ice = new THREE.Mesh(g, iceMat);
  ice.renderOrder = 1;
  scene.add(rock, ice);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.maxPolarAngle = Math.PI * 0.47;
  let meanZ = 0;
  for (let k = 0; k < n; k++) meanZ += b.bed[k];
  meanZ /= n;
  const frame = () => {
    const span = Math.max(w, h / Math.max(0.6, camera.aspect));
    controls.target.set(0, (meanZ / 1000) * uniforms.uExag.value, 0);
    camera.position.set(0, controls.target.y + span * 0.75, span * 0.95);
    controls.maxDistance = span * 4;
    controls.update();
  };
  let moved = false, dirty = true;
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
  const thick = new Float32Array(n), surf = g.getAttribute('surf');
  const yearIn = $('.gf-year input'), yearOut = $('.gf-year output'), playBtn = $('.gf-play');
  const exagIn = $('.gf-exag input'), exagOut = $('.gf-exag output'), left = $('.gf-left'), checkLine = $('.gf-check');
  yearIn.min = y0; yearIn.max = y1;
  $('.gf-ssp').innerHTML = meta.scenarios.map((s, k) => `<button type="button" data-k="${k}" title="${s.name}">${s.label}<small>${s.name}</small></button>`).join('');
  const sspBtns = [...document.querySelectorAll('.gf-ssp button')];
  const syncUrl = () => {
    params.set('g', slug); params.set('s', ids[scenario]); params.set('y', String(Math.round(year))); params.set('x', String(uniforms.uExag.value));
    history.replaceState(null, '', `?${params}`);
  };
  const apply = () => {
    thicknessAt(b, scenario, year, thick);
    for (let k = 0; k < n; k++) surf.array[k] = b.bed[k] + (thick[k] >= ICE_MIN_M ? thick[k] : 0);
    surf.needsUpdate = true;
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
  const setExag = (x) => { uniforms.uExag.value = x; exagIn.value = String(x); exagOut.textContent = String(x); if (!moved) frame(); dirty = true; };
  exagIn.addEventListener('input', () => { setExag(+exagIn.value); syncUrl(); });
  setExag(uniforms.uExag.value);
  apply();

  // Ten years a second; play stops at the end.
  renderer.setAnimationLoop((now) => {
    if (playing) {
      year = Math.min(y1, year + ((now - last) / 1000) * 10); last = now; apply();
      if (year >= y1) stop();
    }
    if (controls.update()) dirty = true;
    if (dirty) { renderer.render(scene, camera); dirty = false; }
  });
  // For scripted captures (tests, clips): exact years without real-time playback.
  window.glacierFutures = { meta, setYear: (y) => { year = y; apply(); }, setScenario: (k) => { scenario = k; apply(); }, get year() { return year; }, get scenario() { return ids[scenario]; }, render: () => renderer.render(scene, camera) };
}

if (typeof document !== 'undefined' && document.querySelector('.gf-stage')) main().catch((e) => {
  document.querySelector('.gf-left').textContent = `Could not load the glacier: ${e.message}`;
  console.error(e);
});
