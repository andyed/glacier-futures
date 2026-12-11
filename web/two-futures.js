// A glacier's two futures side by side, low and high emissions, as a short
// loop for the README (scripts/capture.mjs encodes it). The bundle, drawing
// grid and renderer are the viewer's; the percentages are the bake's
// whole-glacier volume, as on the viewer's page. Ported from icemelt's reel.
//
//   two-futures.html?g=mendenhall            loops in real time
//   two-futures.html?g=mendenhall&t=6        one frame, held
//   two-futures.html?g=mendenhall&capture=1  waits for window.__loop.seek(t)
import * as THREE from 'three';
import { buildScene } from './scene.js';
import { loadBundle, loadGrid, defaultExag, fitView } from './viewer.js';

const W = 1600, H = 900, FPS = 15, TOP = 96, BAND = 120, INFO = 112;
// Timeline in seconds: fade in, the years, a hold on the last year, fade through the background to loop.
const T = { in: [0, 0.35], play: [0.6, 10.6], hold: [10.6, 13.1], out: [13.1, 13.5] };
const DUR = T.out[1];
const PANELS = [{ x: 0, y: TOP, w: 799, h: H - TOP - BAND }, { x: 801, y: TOP, w: 799, h: H - TOP - BAND }];
const SIDES = [{ id: 'ssp126', cls: 'low', name: 'Low emissions' }, { id: 'ssp585', cls: 'high', name: 'High emissions' }];

const q = new URLSearchParams(location.search);
const slug = q.get('g') || 'mendenhall';
const clamp01 = (x) => Math.min(1, Math.max(0, x));
const ramp = (t, [a, b]) => clamp01((t - a) / (b - a));
const ease = (x) => x * x * (3 - 2 * x);
const pct = (v) => `${Math.round(v * 100)}%`;

const base = `glaciers/${slug}`;
const b = await loadBundle(base);
const grid = await loadGrid(base, b);
const { meta } = b, [y0, y1] = meta.years;
const sides = SIDES.map((s) => ({ ...s, k: meta.scenarios.findIndex((m) => m.id === s.id) }));
sides.forEach((s) => { if (s.k < 0) throw new Error(`${slug} has no ${s.id}`); });
const exag = +(q.get('x') || defaultExag(grid));
const view = buildScene(b, grid, exag);

// The whole glacier's share of its modelled first-year volume, between yearly values.
const shareAt = (k, year) => {
  const v = meta.scenarios[k].volumeLeft, f = Math.min(year, y1) - y0, i = Math.min(Math.floor(f), v.median.length - 2), w = f - i;
  const at = (a) => a[i] + (a[i + 1] - a[i]) * w;
  return { median: at(v.median), min: at(v.min), max: at(v.max) };
};

const root = document.getElementById('loop');
const mid = Math.round((y0 + y1) / 2);
root.innerHTML = `
  <canvas></canvas>
  <div class="layer">
    <div class="top"><div class="place"></div>
      <div class="key"><span><i class="sw-ice"></i>ice</span><span><i class="sw-lost"></i>ice lost since ${y0}</span><span><i class="sw-till"></i>ground the ice has left</span></div></div>
    <div class="divider" style="top:${TOP}px;height:${PANELS[0].h}px"></div>
    ${PANELS.map((p, i) => `
      <div class="pinfo ${sides[i].cls}" style="left:${p.x + 36}px;top:${p.y + 26}px">
        <div class="pct">–</div>
        <div class="txt"><div class="name">${sides[i].name}</div><div class="ssp">${meta.scenarios[sides[i].k].name}</div><div class="of">of its modelled ${y0} ice left</div><div class="rng"></div></div>
      </div>`).join('')}
    <div class="band">
      <div class="year">${y0}</div>
      <div class="mid">
        <div class="track"><div class="bar"></div><div class="fill"></div><div class="ticks"><span>${y0}</span><span>${mid}</span><span>${y1}</span></div></div>
        <div class="line">Same glacier.<br>The difference is emissions.</div>
      </div>
      <div class="src">OGGM ${meta.oggm} · ${meta.models.length} climate models<br>projection · heights ×${exag}</div>
    </div>
  </div>
  <div class="dim"></div>`;
const $ = (s) => root.querySelector(s);
$('.place').textContent = meta.name;
const el = { year: $('.year'), fill: $('.fill'), track: $('.track'), line: $('.line'), dim: $('.dim'), info: [...root.querySelectorAll('.pinfo')] };

const renderer = new THREE.WebGLRenderer({ canvas: $('canvas'), antialias: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(+(q.get('pr') || 2));
renderer.setSize(W, H, false);
renderer.setClearColor(new THREE.Color('#061019'), 1);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.autoClear = false;

// One fixed camera for both panels: the viewer's framing, fitted to the part of a panel below its numbers.
const rect = { w: PANELS[0].w, h: PANELS[0].h - INFO };
const camera = new THREE.PerspectiveCamera(30, rect.w / rect.h, 0.02, 2000);
camera.updateProjectionMatrix();
const holder = { target: new THREE.Vector3(), update() {} };
view.setHaze(0.85 / fitView(camera, holder, view.box));

function seek(t) {
  t = Math.min(DUR, Math.max(0, t));
  const year = y0 + (y1 - y0) * ramp(t, T.play);
  renderer.setScissorTest(false);
  renderer.clear(true, true, true);
  sides.forEach((s, i) => {
    const p = PANELS[i], glY = H - (p.y + p.h);
    view.setState({ year, scenario: s.k });
    renderer.setViewport(p.x, glY, rect.w, rect.h);
    renderer.setScissor(p.x, glY, rect.w, rect.h);
    renderer.setScissorTest(true);
    renderer.render(view.scene, camera);
  });
  el.year.textContent = String(Math.floor(year + 1e-6));
  el.fill.style.width = `${((year - y0) / (y1 - y0)) * 100}%`;
  sides.forEach((s, i) => {
    const v = shareAt(s.k, year);
    el.info[i].querySelector('.pct').textContent = pct(v.median);
    el.info[i].querySelector('.rng').textContent = `${meta.scenarios[s.k].models} models: ${pct(v.min)}–${pct(v.max)}`;
  });
  const lineIn = ease(ramp(t, [T.hold[0] + 0.3, T.hold[0] + 0.8]));
  el.line.style.opacity = String(lineIn);
  el.track.style.opacity = String(1 - lineIn);
  el.dim.style.opacity = String(Math.max(1 - ease(ramp(t, T.in)), ease(ramp(t, T.out))));
  return { t, year };
}

window.__loop = { seek, duration: DUR, fps: FPS, size: [W, H], bakeMs: view.bakeMs, slug };
if (q.has('t')) seek(+q.get('t'));
else if (!q.has('capture')) {
  const t0 = performance.now();
  const loop = (now) => { seek(((now - t0) / 1000) % DUR); requestAnimationFrame(loop); };
  requestAnimationFrame(loop);
} else seek(0);
