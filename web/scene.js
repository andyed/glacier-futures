// The 3D scene: one glacier as a lit diorama whose ice follows the chosen year
// and scenario. viewer.js loads the bundle and drives it.
//
// What is drawn, and from what:
//   - the top surface: rock, or ice whose thickness is the starting thickness
//     (detail.json's grid, or OGGM's own when a bundle has no detail) times
//     OGGM's share left in that map cell for the year and scenario (bilinear in
//     space, linear between keyframes), computed per vertex on the GPU;
//   - the ghost: the starting ice surface as a lattice, only where the ice
//     below it has gone, so the loss reads as volume;
//   - the cut faces of the block: rock down to the bed, the ice standing now,
//     and the ice lost as a curtain above it;
//   - shadows and ambient occlusion from a fixed low sun, baked per vertex for
//     the bed and for the starting surface and blended by the share left.
// Ice colour follows the ice thickness now (thin white, thick blue). Ground the
// ice has left is drawn as bare till, so only ice is ever white. Nothing is
// drawn that the data does not hold: no lakes, no snow on rock, no forest.
import * as THREE from 'three';

const ICE_MIN_M = 5;      // thinner ice is drawn as the ground under it
const MIN_REF_M = 2;      // thinner OGGM ice in the first year gives a noisy share; those cells borrow a neighbour's
const SUN = new THREE.Vector3(-0.78, 0.40, 0.48).normalize();   // low, from the west-southwest

// A round spacing near `v` (km), for lattice and floor lines.
const nice = (v) => [0.02, 0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 5].reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a));

/**
 * OGGM's share of each map cell's first-year ice left, per scenario and keyframe:
 * the scenario's median thickness that year over its median in the first year.
 * Cells with under MIN_REF_M of ice in the first year take the nearest such cell's share.
 * Returns half floats [scenario][keyframe][row][col] for a DataArrayTexture.
 */
export function shareLeftGrids(b) {
  const { meta, ice, frames, decode } = b, { nx, ny } = meta, n = nx * ny, S = meta.scenarios.length;
  const out = new Uint16Array(S * frames * n);
  const near = new Int32Array(n), queue = new Int32Array(n);
  const half = new Uint16Array(4097);   // share in steps of 1/1024, 0 to 4
  for (let q = 0; q <= 4096; q++) half[q] = THREE.DataUtils.toHalfFloat(q / 1024);
  for (let s = 0; s < S; s++) {
    const o = s * frames * n;
    // Multi-source breadth-first fill: each cell's nearest cell with enough first-year ice.
    let head = 0, tail = 0;
    near.fill(-1);
    for (let k = 0; k < n; k++) if (decode[ice[o + k]] >= MIN_REF_M) { near[k] = k; queue[tail++] = k; }
    if (!tail) throw new Error(`${meta.scenarios[s].id}: no cell has ${MIN_REF_M} m of ice in ${meta.years[0]}`);
    while (head < tail) {
      const k = queue[head++], i = k % nx, j = (k - i) / nx;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const ii = i + di, jj = j + dj;
        if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) continue;
        const kk = jj * nx + ii;
        if (near[kk] < 0) { near[kk] = near[k]; queue[tail++] = kk; }
      }
    }
    for (let f = 0; f < frames; f++) {
      const of = o + f * n, dst = (s * frames + f) * n;
      for (let k = 0; k < n; k++) {
        const src = near[k], r = decode[ice[of + src]] / decode[ice[o + src]];
        out[dst + k] = half[Math.min(4096, Math.round(r * 1024))];
      }
    }
  }
  return out;
}

// Per-vertex light for one height grid (km, exaggerated): soft sun visibility
// from a march toward the sun, and horizon-based ambient occlusion.
function bakeLight(h, nx, ny, cellKm, sun, out, o) {
  const hyp = Math.hypot(sun.x, sun.z), dx = sun.x / hyp, dz = sun.z / hyp, tanE = sun.y / hyp;
  const dirs = Array.from({ length: 8 }, (_, k) => [Math.cos(k * Math.PI / 4), Math.sin(k * Math.PI / 4)]);
  const aoSteps = [1, 2, 3, 5, 8, 12, 18, 27, 40, 60];
  const at = (i, j) => h[Math.min(ny - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i, h0 = h[k];
    let maxS = -1e9;
    for (let s = 1; s < 420; s += Math.max(1, s * 0.07)) {
      const ii = Math.round(i + dx * s), jj = Math.round(j + dz * s);
      if (ii < 0 || jj < 0 || ii >= nx || jj >= ny) break;
      const sl = (h[jj * nx + ii] - h0) / (s * cellKm);
      if (sl > maxS) maxS = sl;
    }
    out[4 * k + o] = Math.min(1, Math.max(0, 0.5 + (tanE - maxS) * 5));
    let occ = 0;
    for (const [ux, uz] of dirs) {
      let m = 0;
      for (const s of aoSteps) {
        const sl = (at(Math.round(i + ux * s), Math.round(j + uz * s)) - h0) / (s * cellKm);
        if (sl > m) m = sl;
      }
      occ += m / Math.sqrt(1 + m * m);
    }
    out[4 * k + o + 1] = Math.max(0, 1 - 0.85 * occ / 8);
  }
}

// Slope (km per km, unexaggerated) by central differences; the shader scales it.
function gradients(h, nx, ny, cellKm, out, o) {
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const i0 = Math.max(0, i - 1), i1 = Math.min(nx - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(ny - 1, j + 1);
    out[4 * (j * nx + i) + o] = (h[j * nx + i1] - h[j * nx + i0]) / ((i1 - i0) * cellKm);
    out[4 * (j * nx + i) + o + 1] = (h[j1 * nx + i] - h[j0 * nx + i]) / ((j1 - j0) * cellKm);
  }
}

// Uniforms and lookups shared by every vertex and fragment shader here.
const UNIFORMS = /* glsl */`
  uniform vec2 uR, uO, uN, uBedRange;
  uniform float uExag, uYear, uScen, uY0, uStep, uFrames, uBase, uHaze, uLattice, uLostMin, uLostFull;
  uniform sampler2DArray uShare;
  uniform sampler2D uThick0;
  // Share of the starting ice left: OGGM's median for the year and scenario,
  // bilinear between OGGM's grid nodes and linear between keyframes.
  float ratioAt(vec2 uv) {
    float t = clamp((uYear - uY0) / uStep, 0.0, uFrames - 1.0), a = min(floor(t), uFrames - 2.0), f = t - a;
    vec2 st = (uv * (uO - 1.0) + 0.5) / uO;
    float base = uScen * uFrames;
    return mix(texture(uShare, vec3(st, base + a)).r, texture(uShare, vec3(st, base + a + 1.0)).r, f);
  }
  // Starting thickness (m) averaged over three cells each way: the glacier
  // outline is a staircase of grid cells, which on steep, exaggerated walls
  // reads as teeth. Interior ice is unchanged; the margin becomes a ramp.
  float thick0Soft(vec2 uv) {
    vec2 st = (uv * (uN - 1.0) + 0.5) / uN, d = 1.5 / uN;
    float s = 0.0;
    for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) s += texture(uThick0, st + vec2(float(x), float(y)) * d).r;
    return s / 9.0;
  }
`;
const VARY = /* glsl */`
  varying vec3 vPos; varying vec3 vN; varying vec2 vUv; varying float vBed; varying float vThick0; varying float vThick; varying float vShadow; varying float vAO;
`;

const VERT = /* glsl */`
  ${UNIFORMS}
  ${VARY}
  attribute float bed; attribute vec4 light; attribute vec4 grad;
  attribute float edge;   // cut faces: 0 top vertex, 1 bottom vertex
  void main() {
    vec2 uv = position.xz / uR * 0.5 + 0.5;
    vUv = uv;
    float r = ratioAt(uv);
    float t0 = thick0Soft(uv);
    float th = t0 * r;   // continuous: the ice edge is blended per pixel, not cut per vertex
    vBed = bed; vThick0 = t0; vThick = th;
    float k = 0.001 * uExag, y;
  #if MODE == 0
    y = (bed + th) * k;
  #elif MODE == 1
    y = (bed + t0) * k + 0.0015;
  #elif MODE == 2
    y = mix((bed + th) * k, uBase, edge);
  #else
    y = mix((bed + t0) * k, (bed + th) * k, edge);
  #endif
    // The ice surface's slope sits between the bed's and the starting surface's,
    // as its thickness does (the change of share across space is ignored).
    float w = clamp(r, 0.0, 1.0) * smoothstep(0.0, 8.0, th);
  #if MODE == 1
    w = 1.0;
  #endif
    vec2 g = mix(grad.xy, grad.zw, w) * uExag;
    vN = normalize(vec3(-g.x, 1.0, -g.y));
  #if MODE >= 2
    vN = abs(position.x) / uR.x > abs(position.z) / uR.y ? vec3(sign(position.x), 0.0, 0.0) : vec3(0.0, 0.0, sign(position.z));
  #endif
    vShadow = mix(light.x, light.z, w); vAO = mix(light.y, light.w, w);
    vPos = (modelMatrix * vec4(position.x, y, position.z, 1.0)).xyz;
    gl_Position = projectionMatrix * viewMatrix * vec4(vPos, 1.0);
  }`;

const SHADE = /* glsl */`
  uniform vec3 uSun;
  vec3 sunCol() { return vec3(1.0, 0.84, 0.66) * 1.9; }
  vec3 skyCol() { return vec3(0.34, 0.50, 0.78) * 0.55; }
  float contour(float h, float step) { float c = h / step; return 1.0 - min(abs(fract(c - 0.5) - 0.5) / max(fwidth(c), 1e-4), 1.0); }
  vec3 haze(vec3 col) {
    float d = length(cameraPosition - vPos);
    return mix(col, vec3(0.05, 0.09, 0.14), 1.0 - exp(-d * uHaze));
  }
`;

const TOP_FRAG = /* glsl */`
  ${UNIFORMS}
  ${VARY}
  ${SHADE}
  void main() {
    vec3 N = normalize(vN), L = normalize(uSun), V = normalize(cameraPosition - vPos);
    float ndl = max(dot(N, L), 0.0), sh = vShadow, ao = vAO;
    float t0 = thick0Soft(vUv), tn = t0 * ratioAt(vUv);
    float h = vBed + vThick;
    float slope = 1.0 - N.y;
    // Ice: blue where it is thick, white where it is thin.
    vec3 ialb = mix(vec3(0.10, 0.34, 0.60), vec3(0.93, 0.97, 1.0), exp(-tn / 140.0));
    ialb = mix(ialb, vec3(0.80, 0.91, 0.98), smoothstep(0.25, 0.6, slope) * 0.5);   // icefalls break up white
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 80.0) * sh;
    float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);
    vec3 ice = ialb * (sunCol() * ndl * sh + skyCol() * (0.55 + 0.45 * N.y) * ao * 1.3)
        + vec3(1.0, 0.92, 0.8) * spec * 1.4 + vec3(0.45, 0.65, 0.9) * fres * 0.22 * ao
        + vec3(0.05, 0.25, 0.45) * smoothstep(60.0, 400.0, tn) * 0.12;   // light through thick ice
    ice = mix(ice, ice * vec3(0.80, 0.90, 1.0), contour(h, 50.0) * 0.3);
    // Rock: dark granite, a little lighter high up. Ground the ice has left is
    // bare brown till.
    vec3 rock = mix(vec3(0.075, 0.076, 0.082), vec3(0.15, 0.145, 0.14), smoothstep(-0.2, 0.6, N.y - 0.4));
    float hi = (vBed - uBedRange.x) / max(1.0, uBedRange.y - uBedRange.x);
    rock = mix(rock, vec3(0.17, 0.165, 0.16), smoothstep(0.6, 1.0, hi) * 0.6);
    float bare = smoothstep(${ICE_MIN_M.toFixed(1)}, 30.0, t0);
    vec3 ralb = mix(rock, vec3(0.25, 0.19, 0.13), bare * 0.9);
    vec3 grd = ralb * (sunCol() * ndl * sh + skyCol() * (0.5 + 0.5 * N.y) * ao);
    grd = mix(grd, grd * 0.6, contour(vBed, 100.0) * 0.45);
    vec3 col = mix(grd, ice, smoothstep(3.0, 9.0, tn));
    col = haze(col);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

// The ghost of the starting ice: a lattice and the starting surface's
// contours, only where the ice under it has gone. Additive, so it reads as
// light over the rock rather than as a surface.
const GHOST_FRAG = /* glsl */`
  ${UNIFORMS}
  ${VARY}
  uniform float uGhost; uniform vec3 uGhostCol;
  ${SHADE}
  void main() {
#if MODE == 1
    float t0 = thick0Soft(vUv), lost = t0 * (1.0 - ratioAt(vUv));
#else
    float t0 = vThick0, lost = vThick0 - vThick;
#endif
    if (lost < uLostMin || t0 < ${ICE_MIN_M.toFixed(1)}) discard;
    vec2 g = vPos.xz / uLattice, w = max(fwidth(g), vec2(1e-4));
    vec2 gl = abs(fract(g - 0.5) - 0.5) / w;
    float lattice = 1.0 - min(min(gl.x, gl.y), 1.0);
    float c = contour(vBed + t0, 50.0);
    vec3 V = normalize(cameraPosition - vPos);
    float fres = pow(1.0 - abs(dot(normalize(vN), V)), 3.0);
    float depth = smoothstep(uLostMin, uLostFull, lost);
    float a = depth * (0.035 + 0.7 * lattice + 0.3 * c + 0.12 * fres) * uGhost;
    vec3 col = uGhostCol * a;
    col = mix(col, vec3(0.0), 1.0 - exp(-length(cameraPosition - vPos) * uHaze * 0.7));
    gl_FragColor = vec4(col, 1.0);
  }`;

// Cut faces of the block: rock up to the bed, then the ice standing now.
const SIDE_FRAG = /* glsl */`
  ${UNIFORMS}
  ${VARY}
  ${SHADE}
  void main() {
    float y = vPos.y / (0.001 * uExag);   // metres
    vec3 col;
    if (y > vBed + 0.5) {
      float d = clamp((vBed + vThick - y) / 500.0, 0.0, 1.0);
      col = mix(vec3(0.55, 0.80, 0.95), vec3(0.04, 0.20, 0.40), sqrt(d)) * 0.85;
    } else {
      float band = 0.5 + 0.5 * sin(y * 0.09) * sin(y * 0.031 + vPos.x * 3.0);
      col = mix(vec3(0.075, 0.07, 0.068), vec3(0.12, 0.11, 0.10), band);
      col *= mix(0.55, 1.0, smoothstep(-900.0, 0.0, y - vBed));
    }
    // Faces toward the light are a little brighter.
    col *= 0.85 + 0.3 * max(dot(normalize(vN), normalize(vec3(uSun.x, 0.0, uSun.z))), 0.0);
    col = haze(col);
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }`;

const FLOOR_FRAG = /* glsl */`
  varying vec3 vWorld;
  uniform vec2 uR; uniform vec3 uGlow; uniform float uFloorStep;
  void main() {
    float d = length(vWorld.xz) / max(uR.x, uR.y);
    vec2 g = vWorld.xz / uFloorStep, w = max(fwidth(g), vec2(1e-4));
    vec2 gl = abs(fract(g - 0.5) - 0.5) / w;
    float line = 1.0 - min(min(gl.x, gl.y), 1.0);
    float fade = exp(-d * d * 0.35);
    gl_FragColor = vec4(uGlow * (0.10 * fade + line * 0.10 * fade), 1.0);
  }`;

const xAt = (i, nx, Rx) => ((2 * i) / (nx - 1) - 1) * Rx;

function gridGeometry(nx, ny, Rx, Rz, bed, light, grad) {
  const pos = new Float32Array(nx * ny * 3);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    pos[3 * k] = xAt(i, nx, Rx); pos[3 * k + 2] = xAt(j, ny, Rz);   // row 0 (north) at -z, the far side
  }
  const idx = new Uint32Array((nx - 1) * (ny - 1) * 6);
  let o = 0;
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const a = j * nx + i, b = a + 1, c = a + nx, d = c + 1;
    idx.set([a, c, b, b, c, d], o); o += 6;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('bed', new THREE.BufferAttribute(bed, 1));
  g.setAttribute('light', new THREE.BufferAttribute(light, 4));
  g.setAttribute('grad', new THREE.BufferAttribute(grad, 4));
  g.setAttribute('edge', new THREE.BufferAttribute(new Float32Array(nx * ny), 1));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Math.hypot(Rx, Rz) * 2);
  return g;
}

// Four cut faces, each a strip of (top, bottom) vertex pairs along one edge;
// `light` is shared with the grid so a re-bake updates both.
function sideGeometry(nx, ny, Rx, Rz, bed, light) {
  const edges = [
    [nx, (s) => [s, ny - 1]], [ny, (s) => [nx - 1, ny - 1 - s]], [nx, (s) => [nx - 1 - s, 0]], [ny, (s) => [0, s]],   // south, east, north, west
  ];
  const cnt = 2 * (2 * nx + 2 * ny);
  const pos = new Float32Array(cnt * 3), b = new Float32Array(cnt), e = new Float32Array(cnt), src = new Int32Array(cnt);
  const idx = [];
  let v = 0;
  for (const [len, f] of edges) {
    const start = v;
    for (let s = 0; s < len; s++) {
      const [i, j] = f(s), k = j * nx + i;
      for (let q = 0; q < 2; q++) {
        pos[3 * v] = xAt(i, nx, Rx); pos[3 * v + 2] = xAt(j, ny, Rz);
        b[v] = bed[k]; e[v] = q; src[v] = k;
        v++;
      }
      if (s > 0) { const a = start + 2 * (s - 1); idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('bed', new THREE.BufferAttribute(b, 1));
  g.setAttribute('edge', new THREE.BufferAttribute(e, 1));
  g.setAttribute('light', new THREE.BufferAttribute(new Float32Array(cnt * 4), 4));
  g.setAttribute('grad', new THREE.BufferAttribute(new Float32Array(cnt * 4), 4));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), Math.hypot(Rx, Rz) * 2);
  const copyLight = (light) => {
    const l = g.getAttribute('light');
    for (let w = 0; w < cnt; w++) l.array.set(light.subarray(4 * src[w], 4 * src[w] + 4), 4 * w);
    l.needsUpdate = true;
  };
  copyLight(light);
  return { g, copyLight };
}

/**
 * Build the diorama from a bundle (viewer.js loadBundle) and its drawing grid.
 *   grid: { nx, ny, cellM, surface: Float32Array (m), thick: Float32Array (m) }
 * Returns { scene, box, setState({ year, scenario }), setExag(x), bakeMs }.
 * setExag re-bakes the light for the new heights (about a second for 400k vertices).
 */
export function buildScene(b, grid, exag) {
  const { meta, frames } = b, { nx, ny, cellM } = grid, n = nx * ny;
  const Rx = ((nx - 1) * cellM) / 2000, Rz = ((ny - 1) * cellM) / 2000, R = Math.max(Rx, Rz), cellKm = cellM / 1000;
  const bed = new Float32Array(n), hBed = new Float32Array(n), hSurf = new Float32Array(n);
  let minBed = Infinity, maxBed = -Infinity, maxSurf = -Infinity, maxThick = 0;
  for (let k = 0; k < n; k++) {
    bed[k] = grid.surface[k] - grid.thick[k];
    minBed = Math.min(minBed, bed[k]); maxBed = Math.max(maxBed, bed[k]);
    maxSurf = Math.max(maxSurf, grid.surface[k]); maxThick = Math.max(maxThick, grid.thick[k]);
  }
  const light = new Float32Array(n * 4), grad = new Float32Array(n * 4);
  for (let k = 0; k < n; k++) { hBed[k] = bed[k] * 0.001; hSurf[k] = grid.surface[k] * 0.001; }
  gradients(hBed, nx, ny, cellKm, grad, 0);
  gradients(hSurf, nx, ny, cellKm, grad, 2);

  const share = new THREE.DataArrayTexture(shareLeftGrids(b), meta.nx, meta.ny, meta.scenarios.length * frames);
  share.format = THREE.RedFormat; share.type = THREE.HalfFloatType;
  share.minFilter = share.magFilter = THREE.LinearFilter; share.generateMipmaps = false;
  share.needsUpdate = true;

  const half = new Uint16Array(n);
  for (let k = 0; k < n; k++) half[k] = THREE.DataUtils.toHalfFloat(grid.thick[k]);
  const thickTex = new THREE.DataTexture(half, nx, ny, THREE.RedFormat, THREE.HalfFloatType);
  thickTex.minFilter = thickTex.magFilter = THREE.LinearFilter; thickTex.needsUpdate = true;

  const uniforms = {
    uR: { value: new THREE.Vector2(Rx, Rz) }, uO: { value: new THREE.Vector2(meta.nx, meta.ny) }, uN: { value: new THREE.Vector2(nx, ny) },
    uBedRange: { value: new THREE.Vector2(minBed, maxBed) },
    uExag: { value: exag }, uYear: { value: meta.years[0] }, uScen: { value: 0 },
    uY0: { value: meta.years[0] }, uStep: { value: meta.step }, uFrames: { value: frames }, uBase: { value: 0 },
    uShare: { value: share }, uThick0: { value: thickTex }, uSun: { value: SUN.clone() },
    uHaze: { value: 0.2 / R }, uLattice: { value: nice(R / 17) }, uFloorStep: { value: nice(R / 7) },
    uLostMin: { value: Math.min(12, maxThick * 0.12) }, uLostFull: { value: Math.min(120, maxThick * 0.6) },
    uGhost: { value: 1 }, uGhostCol: { value: new THREE.Color(0.55, 0.86, 1.0) }, uGlow: { value: new THREE.Color(0.35, 0.65, 0.85) },
  };
  const mat = (frag, mode, extra = {}) => new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: frag, uniforms, defines: { MODE: mode }, ...extra });

  const top = gridGeometry(nx, ny, Rx, Rz, bed, light, grad);
  const side = sideGeometry(nx, ny, Rx, Rz, bed, light);
  const meshes = [
    new THREE.Mesh(side.g, mat(SIDE_FRAG, 2, { side: THREE.DoubleSide })),
    new THREE.Mesh(top, mat(TOP_FRAG, 0)),
    new THREE.Mesh(top, mat(GHOST_FRAG, 1, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })),
    new THREE.Mesh(side.g, mat(GHOST_FRAG, 3, { transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })),
  ];
  meshes[2].renderOrder = 2; meshes[3].renderOrder = 3;
  for (const m of meshes) m.frustumCulled = false;

  const floor = new THREE.Mesh(new THREE.PlaneGeometry(R * 14, R * 14).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    vertexShader: 'varying vec3 vWorld; void main(){ vWorld = (modelMatrix*vec4(position,1.0)).xyz; gl_Position = projectionMatrix*viewMatrix*vec4(vWorld,1.0); }',
    fragmentShader: FLOOR_FRAG, uniforms, depthWrite: false, transparent: true, blending: THREE.AdditiveBlending,
  }));
  floor.renderOrder = -1;
  const scene = new THREE.Scene();
  scene.add(floor, ...meshes);

  const box = new THREE.Box3();
  let bakeMs = 0;
  const setExag = (x) => {
    const t0 = performance.now();
    uniforms.uExag.value = x;
    for (let k = 0; k < n; k++) { hBed[k] = bed[k] * 0.001 * x; hSurf[k] = grid.surface[k] * 0.001 * x; }
    bakeLight(hBed, nx, ny, cellKm, SUN, light, 0);
    bakeLight(hSurf, nx, ny, cellKm, SUN, light, 2);
    top.getAttribute('light').needsUpdate = true;
    side.copyLight(light);
    const base = (minBed - 0.08 * (maxSurf - minBed)) * 0.001 * x;
    uniforms.uBase.value = base;
    floor.position.y = base - 0.002;
    box.set(new THREE.Vector3(-Rx, base, -Rz), new THREE.Vector3(Rx, maxSurf * 0.001 * x, Rz));
    bakeMs = performance.now() - t0;
    return bakeMs;
  };
  setExag(exag);
  const setState = ({ year, scenario }) => { uniforms.uYear.value = year; uniforms.uScen.value = scenario; };
  // Haze per km of view distance: the viewer sets it from the framing distance,
  // so a 2 km block and a 30 km one get the same depth.
  const setHaze = (perKm) => { uniforms.uHaze.value = perKm; };
  return { scene, box, setState, setExag, setHaze, setExagFast: (x) => { uniforms.uExag.value = x; }, get bakeMs() { return bakeMs; } };
}
