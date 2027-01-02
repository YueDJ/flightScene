// 山海界 v2 · 森林（多树种 + 生物群系选种 + 成片秋色 + 增量槽位）
// 树种 (4 类实例网格): 1 云杉(针叶) / 2 阔叶(圆冠, 含枫/秋色) / 3 白桦(纤细浅干+黄绿冠) / 4 灌丛
// 选种按 world.sample 的 biome / temp / moist 决定 (寒带针叶、温带针阔混交+白桦、热带雨林阔叶、干旱灌丛/稀树)
// 叶色由实例色驱动: 冷暖色相 + 成片秋色 (低温带 + 位置相位 → 金/橙/红)
import * as THREE from 'three';

const DEG = Math.PI / 180, R2 = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const N = 150000;
const CELL_M = (Math.PI / 2 * 6371000) / N;
const NK = 4;                               // 实树种类 (针叶/阔叶/白桦/灌丛)
const KALL = 7;                             // + 巨石 (4) + 远景 impostor: 5 针叶卡 / 6 阔叶卡
// M13 加密: 近圈 16.7m 网格实树 (郁闭林冠) → 33m 网格 → 2.4km 起远景卡片铺到地平线
const CAPS = [9000, 9500, 5500, 3000, 3400, 12000, 12000];
const BANDS = [
  { r: 700, st: 1, k: 1.0, sc: 1.0, sub: 4 },
  { r: 2400, st: 1, k: 1.0, sc: 1.25, sub: 2 },
  { r: 6800, st: 1, k: 0.88, sc: 1.25, sub: 1, imp: true },
  { r: 14000, st: 2, k: 0.92, sc: 1.0, sub: 1, imp: true },
];
const TREE_SC = 1.8;        // 实树整体尺度倍率
const IMP_SC = 1.6;         // 远景卡片与实树同尺度衔接
const BIOME_K = {
  rainforest: 1.0, forest: 1.0, taiga: 1.0, grass: 0.74, meadow: 0.56,
  shrub: 0.52, savanna: 0.50, tundra: 0.42, desert: 0.06, beach: 0.07, rock: 0.13, snow: 0, ice: 0, freshwater: 0,
};
function twForest(x, y, z) {
  let v = 0.5;
  v += 0.1395 * Math.sin(x * 0.0027837 + y * 0.0021551 + z * 0.0027837 + 0.700);
  v += 0.1163 * Math.sin(x * -0.0046989 + y * 0.0023164 + z * 0.0040371 + 2.100);
  v += 0.0930 * Math.sin(x * 0.0027433 + y * -0.0074460 + z * 0.0057805 + 4.000);
  v += 0.0698 * Math.sin(x * 0.0121438 + y * 0.0032188 + z * -0.0074619 + 1.200);
  v += 0.0465 * Math.sin(x * -0.0075637 + y * -0.0126061 + z * 0.0149173 + 5.300);
  v += 0.0372 * Math.sin(x * 0.0164543 + y * -0.0131635 + z * -0.0212410 + 3.300);
  return sstep(0.52, 0.60, v);
}
function dirToFace(x, y, z, out) {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax >= ay && ax >= az) { out.face = x > 0 ? 0 : 1; out.u = (x > 0 ? -z : z) / ax; out.v = y / ax; }
  else if (ay >= az) { out.face = y > 0 ? 2 : 3; out.u = x / ay; out.v = (y > 0 ? -z : z) / ay; }
  else { out.face = z > 0 ? 4 : 5; out.u = (z > 0 ? x : -x) / az; out.v = y / az; }
  return out;
}
function faceUVToDir(face, u, v, out) {
  let x, y, z;
  switch (face) {
    case 0: x = 1; y = v; z = -u; break;
    case 1: x = -1; y = v; z = u; break;
    case 2: x = u; y = 1; z = -v; break;
    case 3: x = u; y = -1; z = v; break;
    case 4: x = u; y = v; z = 1; break;
    default: x = -u; y = v; z = -1; break;
  }
  const l = 1 / Math.hypot(x, y, z);
  out.x = x * l; out.y = y * l; out.z = z * l;
  return out;
}
function hash3(a, b, c) {
  let h = Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1);
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
// 与地形顶点色同一显示空间 (pow 1.87)
const srgbLin = (c) => [Math.pow(c[0], 1.87), Math.pow(c[1], 1.87), Math.pow(c[2], 1.87)];

function jitterGeo(geo, amp, seed) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-4) continue;
    const a = Math.atan2(z, x);
    const k = 1 + amp * (Math.sin(a * 3.0 + seed * 1.7 + y * 0.7) * 0.6 + Math.sin(a * 5.0 - seed * 2.3 + y * 1.1) * 0.4);
    p.setXYZ(i, x * k, y + amp * 0.35 * Math.sin(a * 2.0 + seed + x), z * k);
  }
  p.needsUpdate = true;
  return geo;
}
function buildGeo(parts) {
  let total = 0; const baked = [];
  const m = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3();
  for (const pt of parts) {
    const raw = pt.jitter ? jitterGeo(pt.geo, pt.jitter, pt.seed || 1) : pt.geo;
    const g = raw.index ? raw.toNonIndexed() : raw;
    const pos = g.attributes.position.array, nor = g.attributes.normal.array, n = pos.length / 3;
    m.compose(pt.pos || new THREE.Vector3(), pt.quat || new THREE.Quaternion(), pt.scale || new THREE.Vector3(1, 1, 1));
    nm.getNormalMatrix(m);
    const col = srgbLin(pt.color);
    const P = new Float32Array(n * 3), Nn = new Float32Array(n * 3), C = new Float32Array(n * 3);
    const ctr = pt.smooth ? pt.pos.clone() : null;
    let yMin = 1e9, yMax = -1e9;
    for (let i = 0; i < n; i++) {
      v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(m);
      P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z;
      if (v.y < yMin) yMin = v.y; if (v.y > yMax) yMax = v.y;
      if (pt.smooth) { v.x -= ctr.x; v.y -= ctr.y; v.z -= ctr.z; v.normalize(); v.y += 0.22; v.normalize(); }
      else v.set(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]).applyMatrix3(nm).normalize();
      Nn[i * 3] = v.x; Nn[i * 3 + 1] = v.y; Nn[i * 3 + 2] = v.z;
    }
    const gr = pt.grad || [1, 1], yr = Math.max(1e-4, yMax - yMin);
    for (let i = 0; i < n; i++) {
      const k = gr[0] + (gr[1] - gr[0]) * ((P[i * 3 + 1] - yMin) / yr);
      C[i * 3] = col[0] * k; C[i * 3 + 1] = col[1] * k; C[i * 3 + 2] = col[2] * k;
    }
    baked.push({ P, Nn, C, n }); total += n;
    if (g !== pt.geo) g.dispose();
    if (raw !== pt.geo) raw.dispose();
  }
  const P = new Float32Array(total * 3), Nn = new Float32Array(total * 3), C = new Float32Array(total * 3);
  let o = 0;
  for (const b of baked) { P.set(b.P, o); Nn.set(b.Nn, o); C.set(b.C, o); o += b.n * 3; }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(Nn, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(C, 3));
  return geo;
}
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const QE = (rx, ry, rz) => new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz));

function makeGeos() {
  // ① 云杉: 树干 + 四层错落锥冠 (28 三角) — 冷绿
  const conifer = buildGeo([
    { geo: new THREE.CylinderGeometry(0.15, 0.30, 2.3, 4, 1, true), pos: V3(0, 1.1, 0), color: [0.26, 0.20, 0.14] },
    { geo: new THREE.ConeGeometry(1.95, 2.6, 5, 1, true), pos: V3(0.05, 2.75, -0.04), quat: QE(0.03, 0.2, 0.02), color: [0.23, 0.34, 0.23], jitter: 0.16, seed: 1, grad: [0.66, 1.06] },
    { geo: new THREE.ConeGeometry(1.58, 2.35, 5, 1, true), pos: V3(-0.08, 3.95, 0.06), quat: QE(-0.04, 0.9, -0.03), color: [0.26, 0.38, 0.25], jitter: 0.15, seed: 2, grad: [0.72, 1.08] },
    { geo: new THREE.ConeGeometry(1.18, 2.15, 5, 1, true), pos: V3(0.06, 5.10, -0.05), quat: QE(0.05, 0.3, 0.03), color: [0.29, 0.41, 0.27], jitter: 0.14, seed: 3, grad: [0.78, 1.10] },
    { geo: new THREE.ConeGeometry(0.74, 1.95, 5, 1, true), pos: V3(-0.03, 6.15, 0.03), quat: QE(-0.04, 1.1, 0.0), color: [0.32, 0.44, 0.29], jitter: 0.12, seed: 4, grad: [0.84, 1.12] },
  ]);
  // ② 阔叶: 树干 + 双团大冠 (48 三角) — 色相由实例色驱动 (绿/秋金/橙红)
  const broad = buildGeo([
    { geo: new THREE.CylinderGeometry(0.22, 0.42, 3.3, 5, 1, true), pos: V3(0, 1.65, 0), color: [0.29, 0.22, 0.15] },
    { geo: new THREE.IcosahedronGeometry(1.95, 0), pos: V3(0.10, 4.25, 0.05), scale: V3(1.25, 0.88, 1.15), color: [0.33, 0.43, 0.25], smooth: true, grad: [0.66, 1.08] },
    { geo: new THREE.IcosahedronGeometry(1.45, 0), pos: V3(-0.55, 5.05, 0.30), scale: V3(1.08, 0.86, 1.02), color: [0.37, 0.47, 0.27], smooth: true, grad: [0.74, 1.10] },
  ]);
  // ③ 白桦: 纤细白干 + 修长浅黄绿冠 (50 三角)
  const birch = buildGeo([
    { geo: new THREE.CylinderGeometry(0.11, 0.19, 4.4, 5, 1, true), pos: V3(0, 2.2, 0), color: [0.80, 0.79, 0.72] },
    { geo: new THREE.IcosahedronGeometry(1.30, 0), pos: V3(0.06, 5.35, 0.04), scale: V3(1.0, 1.12, 1.0), color: [0.44, 0.52, 0.27], smooth: true, grad: [0.70, 1.08] },
    { geo: new THREE.IcosahedronGeometry(0.95, 0), pos: V3(-0.10, 6.45, -0.05), scale: V3(1.0, 1.0, 1.0), color: [0.50, 0.57, 0.30], smooth: true, grad: [0.80, 1.10] },
  ]);
  // ④ 灌丛: 扰动压扁球 (20 三角)
  const bush = buildGeo([
    { geo: new THREE.IcosahedronGeometry(1.02, 0), pos: V3(0, 0.42, 0), scale: V3(1.20, 0.72, 1.20), color: [0.36, 0.44, 0.27], smooth: true, grad: [0.68, 1.06], jitter: 0.08, seed: 5 },
  ]);
  // ⑤ 巨石: 扰动二十面体 (灰岩, 压扁沉入地面)
  const boulder = buildGeo([
    { geo: new THREE.IcosahedronGeometry(1.0, 0), pos: V3(0, 0.32, 0), scale: V3(1.0, 0.78, 0.86), color: [0.40, 0.385, 0.36], grad: [0.68, 1.06], jitter: 0.24, seed: 9 },
  ]);
  return [conifer, broad, birch, bush, boulder];
}

const F_VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
#ifdef USE_TREE_TEX
varying vec2 vUv;
#endif
void main() {
  #ifdef USE_TREE_TEX
    vUv = uv;
  #endif
  #ifdef USE_INSTANCING
    mat4 im = instanceMatrix;
  #else
    mat4 im = mat4(1.0);
  #endif
  vCol = color;
  #ifdef USE_INSTANCING_COLOR
    vCol *= instanceColor;
  #endif
  vec4 wp = modelMatrix * im * vec4(position, 1.0);
  vW = wp.xyz;
  vN = normalize(mat3(modelMatrix) * mat3(im) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}`;
const F_FRAG = `
#include <common>
#include <packing>
#include <logdepthbuf_pars_fragment>
uniform vec3 uSunDir, uSunCol, uHemiCol, uFogCol;
uniform float uFogNear, uFogFar, uExposure, uTime;
uniform sampler2D uShMap; uniform mat4 uShMat; uniform vec2 uShSize; uniform float uShOn, uShBias;
uniform sampler2D uCloudT;
#ifdef USE_TREE_TEX
uniform sampler2D uTreeTex;
varying vec2 vUv;
#endif
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
vec3 f2aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
float f2shadow(vec3 wp, vec3 n, float ndl) {
  if (uShOn < 0.5) return 1.0;
  vec4 sc = uShMat * vec4(wp + n * 1.4, 1.0);
  vec3 c = sc.xyz / sc.w;
  vec2 uv = c.xy;
  float b = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float ef = smoothstep(0.0, 0.10, b) * step(0.0, c.z) * step(c.z, 1.0);
  if (ef <= 0.001) return 1.0;
  float d = c.z - uShBias * 1.6 * (1.0 + 2.2 * (1.0 - clamp(ndl, 0.0, 1.0)));
  vec2 tx = (1.0 / uShSize) * 1.35;
  float s = 0.0;
  s += step(d, unpackRGBAToDepth(texture2D(uShMap, uv + vec2(0.5, 0.5) * tx)));
  s += step(d, unpackRGBAToDepth(texture2D(uShMap, uv + vec2(-0.5, 0.5) * tx)));
  s += step(d, unpackRGBAToDepth(texture2D(uShMap, uv + vec2(0.5, -0.5) * tx)));
  s += step(d, unpackRGBAToDepth(texture2D(uShMap, uv + vec2(-0.5, -0.5) * tx)));
  return mix(1.0, s * 0.25, ef * 0.85);
}
void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vN);
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 up = normalize(vW);
  vec3 alb = vCol;
  #ifdef USE_TREE_TEX
    vec4 tc = texture2D(uTreeTex, vUv);
    if (tc.a < 0.42) discard;
    alb = tc.rgb * vCol;
    ndl = clamp(dot(up, uSunDir) * 1.35 + 0.28, 0.0, 1.0);
  #endif
  float sh = f2shadow(vW, up, ndl);
  // 云影 (与地形/天空同源噪声)
  vec2 duv = vec2(atan(up.x, up.z) * 0.15915494 + 0.5, 0.5 + asin(clamp(up.y, -1.0, 1.0)) * 0.31830989);
  float cshN = texture2D(uCloudT, duv * vec2(42.0, 21.0) + vec2(uTime * 0.0011, uTime * 0.0004)).r;
  float cshN2 = texture2D(uCloudT, duv * vec2(104.0, 52.0) - vec2(uTime * 0.0017, 0.0)).g;
  sh *= 1.0 - 0.42 * smoothstep(0.46, 0.70, cshN * 0.64 + cshN2 * 0.36);
  vec3 lit = alb * (uSunCol * (0.12 + ndl * 1.55) * sh + uHemiCol * (0.60 + 0.40 * up.y));
  lit = f2aces(lit * uExposure);
  float ff = smoothstep(uFogNear, uFogFar, distance(vW, cameraPosition));
  lit = mix(lit, uFogCol, ff);
  gl_FragColor = vec4(lit, 1.0);
}`;

// 远景树交叉面片: 两片互相垂直的方片 (宽 1 高 1, 底在 y=0); uOffset 选图集左(针叶)/右(阔叶)半幅
function makeImpGeo(u0) {
  const P = [], Nn = [], C = [], U = [], I = [];
  const addQuad = (ax, az) => {
    // 顶点顺序: 左下/右下/右上/左上 (x=±0.5*ax, z=±0.5*az, y=0..1)
    const pts = [[-0.5 * ax, 0, -0.5 * az], [0.5 * ax, 0, 0.5 * az], [0.5 * ax, 1, 0.5 * az], [-0.5 * ax, 1, -0.5 * az]];
    const uvs = [[u0, 0], [u0 + 0.5, 0], [u0 + 0.5, 1], [u0, 1]];
    const base = P.length / 3;
    for (let i = 0; i < 4; i++) {
      P.push(pts[i][0], pts[i][1], pts[i][2]); Nn.push(0, 1, 0); C.push(1, 1, 1); U.push(uvs[i][0], uvs[i][1]);
    }
    I.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  addQuad(1, 0); addQuad(0, 1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(Nn, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setIndex(I);
  return g;
}
// 程序化树冠图集 (256×128: 左半针叶层叠三角 / 右半阔叶团簇), 透明背景; 仅启动生成一次
function makeTreeAtlas() {
  const W = 256, H = 128, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, W, H);
  // 左: 云杉
  {
    const cx = 64, base = 124, top = 6;
    g.fillStyle = '#3a2a1c'; g.fillRect(cx - 3, base - 16, 6, 16);
    const tiers = [[1.0, 0.86, 92], [0.82, 0.80, 70], [0.60, 0.74, 50], [0.36, 0.68, 34]];
    for (let i = 0; i < tiers.length; i++) {
      const [wf, hf, yBase] = tiers[i];
      const w = 25 * wf, hh = 46 * hf;
      const gr = g.createLinearGradient(cx - w, 0, cx + w, 0);
      gr.addColorStop(0, '#243a2a'); gr.addColorStop(0.45, '#3c5a40'); gr.addColorStop(1, '#1e3022');
      g.fillStyle = gr;
      g.beginPath();
      g.moveTo(cx, yBase - hh);
      g.lineTo(cx - w, yBase);
      // 锯齿下摆
      for (let k = 0; k <= 5; k++) g.lineTo(cx - w + (2 * w * k) / 5, yBase + (k % 2 ? 4 : -2));
      g.closePath(); g.fill();
    }
  }
  // 右: 阔叶 (3 团叠加, 受光面在左上)
  {
    const cx = 192, base = 124;
    g.fillStyle = '#4a3524'; g.fillRect(cx - 4, base - 28, 8, 28);
    const blobs = [[-14, base - 46, 26], [15, base - 48, 24], [0, base - 70, 27], [-6, base - 32, 20], [16, base - 32, 18]];
    for (const [dx, dy, r] of blobs) {
      const gr = g.createRadialGradient(cx + dx - r * 0.35, dy - r * 0.35, r * 0.15, cx + dx, dy, r);
      gr.addColorStop(0, '#6a8446'); gr.addColorStop(0.55, '#455c30'); gr.addColorStop(1, '#26351c');
      g.fillStyle = gr; g.beginPath(); g.arc(cx + dx, dy, r, 0, Math.PI * 2); g.fill();
    }
  }
  const t = new THREE.CanvasTexture(cv);
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.colorSpace = THREE.NoColorSpace;
  return t;
}

export class ForestV2 {
  constructor({ scene, world, R, env }) {
    this.world = world; this.R = R;
    this.group = new THREE.Group(); this.group.name = 'v2-forest';
    scene.add(this.group);
    const mat = new THREE.ShaderMaterial({ uniforms: env, vertexShader: F_VERT, fragmentShader: F_FRAG, side: THREE.DoubleSide, vertexColors: true });
    const matImp = new THREE.ShaderMaterial({
      uniforms: { ...env, uTreeTex: { value: makeTreeAtlas() } },
      defines: { USE_TREE_TEX: 1 }, vertexShader: F_VERT, fragmentShader: F_FRAG, side: THREE.DoubleSide, vertexColors: true,
    });
    this.meshes = []; this.used = new Array(KALL).fill(0); this.owner = Array.from({ length: KALL }, () => []);
    this._dirty = new Array(KALL).fill(false); this._rng = Array.from({ length: KALL }, () => ({ min: 0x7fffffff, max: -1 }));
    const geos = makeGeos();
    for (let k = 0; k < KALL; k++) {
      const isImp = k >= NK + 1;
      const geo = k <= NK ? geos[k] : makeImpGeo(k === NK + 1 ? 0 : 0.5);
      const im = new THREE.InstancedMesh(geo, isImp ? matImp : mat, CAPS[k]);
      im.count = 0; im.frustumCulled = false; im.matrixAutoUpdate = false;
      im.castShadow = !isImp;   // M9: 近景树/巨石投影 (远景 impostor 不投)
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.setColorAt(0, new THREE.Color(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.group.add(im); this.meshes.push(im);
    }
    this.active = new Map(); this.cache = new Map(); this._build = null;
    this._lastDir = new THREE.Vector3(1, 0, 0); this._hasLast = false;
    this.counts = new Array(KALL).fill(0); this.pending = false; this.densScale = 1;
    this._tf = { face: 0, u: 0, v: 0 }; this._td = { x: 0, y: 0, z: 0 }; this._td2 = { x: 0, y: 0, z: 0 };
    this._E = new THREE.Vector3(); this._N = new THREE.Vector3(); this._U = new THREE.Vector3(); this._nN = new THREE.Vector3();
    this._qB = new THREE.Quaternion(); this._qY = new THREE.Quaternion(); this._qT = new THREE.Quaternion(); this._qTilt = new THREE.Quaternion(); this._eul = new THREE.Euler();
    this._mB = new THREE.Matrix4(); this._m4 = new THREE.Matrix4(); this._vP = new THREE.Vector3(); this._vS = new THREE.Vector3();
    this._yAxis = new THREE.Vector3(0, 1, 0);
  }
  _makeCell(face, i, j) {
    const u0 = ((i + 0.5) / N) * 2 - 1, v0 = ((j + 0.5) / N) * 2 - 1;
    const R = this.R;
    const hj1 = hash3(i, j, face * 31 + 53), hj2 = hash3(i, j, face * 31 + 59);
    const ju = u0 + (hj1 - 0.5) * (1.7 / N), jv = v0 + (hj2 - 0.5) * (1.7 / N);
    const d = faceUVToDir(face, ju, jv, this._td2);
    const lat = Math.asin(clamp(d.y, -1, 1)) * R2, lon = Math.atan2(d.x, d.z) * R2;
    const s = this.world.sample(lat, lon);
    const bk = BIOME_K[s.biome];
    if (!s.land || s.h < 1.2 || !(bk > 0)) return { kind: 0 };
    const wx = d.x * (R + s.h), wy = d.y * (R + s.h), wz = d.z * (R + s.h);
    const wood = twForest(wx, wy, wz);
    const dens = clamp(Math.max(
      bk * (0.17 + 0.83 * sstep(0.37, 0.59, wood)),
      (s.fert || 0) * bk * (0.46 + 0.56 * wood)
    ) * this.densScale, 0, 1);
    // 巨石散布概率 (按群系; 林密处更低)
    const bi = s.biome;
    const rkBase = bi === 'rock' ? 0.85 : bi === 'snow' ? 0.40 : bi === 'tundra' ? 0.30 : bi === 'shrub' ? 0.28 : bi === 'savanna' ? 0.22 : bi === 'desert' ? 0.26 : bi === 'meadow' ? 0.17 : bi === 'grass' ? 0.15 : bi === 'beach' ? 0.10 : (bi === 'forest' || bi === 'taiga' || bi === 'rainforest') ? 0.065 : 0.04;
    const rock = clamp(rkBase * (1 - 0.45 * dens) + Math.max(0, (s.h - 1400) / 1400) * 0.08, 0, 0.5);
    return { kind: 1, x: d.x, y: d.y, z: d.z, h: s.h, dens, wood, biome: bi, temp: s.temp, moist: s.moist, rock };
  }
  // 生物群系选种: 1 云杉 / 2 阔叶 / 3 白桦 / 4 灌丛 / 0 无
  _pickKind(cell, r1, r2, r3, r4) {
    const bi = cell.biome, temp = cell.temp, moist = cell.moist || 0;
    if (bi === 'rock' || bi === 'snow' || bi === 'ice' || cell.h > 2600) return 0;
    const cold = temp < 4.5 || bi === 'taiga' || bi === 'tundra';
    const cool = temp < 9.5;
    const hot = temp > 19 || bi === 'rainforest';
    const dry = bi === 'desert' || bi === 'shrub' || bi === 'savanna' || moist < 0.26;
    if (r4 < (dry ? 0.30 : cold ? 0.22 : 0.10)) return 4;           // 灌丛占比: 干旱/寒带更高
    if (cold) return r1 < 0.70 ? 1 : (r1 < 0.90 ? 3 : 2);            // 寒带: 云杉为主 + 白桦 + 少量阔叶
    if (cool) return r1 < 0.42 ? 1 : (r1 < 0.74 ? 3 : 2);            // 冷温带: 针阔混交 + 大片白桦
    if (hot && !dry) return r1 < 0.80 ? 2 : (r1 < 0.88 ? 3 : 1);     // 雨林: 阔叶为主
    if (dry) return r1 < 0.58 ? 2 : (r1 < 0.74 ? 3 : 1);             // 稀树/灌丛: 稀疏阔叶
    return r1 < 0.56 ? 2 : (r1 < 0.86 ? 3 : 1);                      // 温带混交
  }
  update(camera, force = false) {
    const camPos = camera.position, cd = camPos.length(), alt = cd - this.R;
    if (alt > 5200) { if (this.group.visible) this.group.visible = false; this._build = null; return; }
    if (!this.group.visible) this.group.visible = true;
    const inv = 1 / cd, gx = camPos.x * inv, gy = camPos.y * inv, gz = camPos.z * inv;
    if (force) { this._resetAll(); this._lastDir.set(gx, gy, gz); this._hasLast = true; }
    let drifted = false;
    if (this._build) {
      const dx = (gx - this._build.gx) * this.R, dy = (gy - this._build.gy) * this.R, dz = (gz - this._build.gz) * this.R;
      drifted = (dx * dx + dy * dy + dz * dz) > 64 * 64;
      if (drifted) this._build = null;
    }
    if (!this._build) {
      let moved = drifted || force;
      if (!moved && this._hasLast) {
        const dx = (gx - this._lastDir.x) * this.R, dy = (gy - this._lastDir.y) * this.R, dz = (gz - this._lastDir.z) * this.R;
        moved = (dx * dx + dy * dy + dz * dz) > 24 * 24;
      }
      if (!moved) return;
      const b = { gx, gy, gz }; b.gen = this._scanGen(gx, gy, gz); this._build = b; this.pending = true;
    }
    const b = this._build, t0 = performance.now();
    let r = b.gen.next();
    while (!r.done && performance.now() - t0 < 3) r = b.gen.next();
    if (r.done) { this._build = null; this._lastDir.set(b.gx, b.gy, b.gz); this._hasLast = true; this.pending = false; if (this.cache.size > 200000) this.cache.clear(); }
    this._flush();
  }
  _touch(k, idx) { this._dirty[k] = true; const r = this._rng[k]; if (idx < r.min) r.min = idx; if (idx > r.max) r.max = idx; }
  _flush() {
    for (let k = 0; k < KALL; k++) {
      if (!this._dirty[k]) continue;
      this._dirty[k] = false;
      const im = this.meshes[k], n = this.used[k], r = this._rng[k];
      im.count = n;
      if (r.min <= r.max && n > 0) {
        const mA = im.instanceMatrix, cA = im.instanceColor;
        mA.needsUpdate = true; cA.needsUpdate = true;
        if (mA.addUpdateRange) {
          mA.clearUpdateRanges(); mA.addUpdateRange(r.min * 16, (r.max - r.min + 1) * 16);
          cA.clearUpdateRanges(); cA.addUpdateRange(r.min * 3, (r.max - r.min + 1) * 3);
        }
      }
      r.min = 0x7fffffff; r.max = -1;
    }
    this.counts = this.used.slice();
  }
  _resetAll() {
    this._build = null; this.active.clear(); this.used = new Array(KALL).fill(0);
    for (let k = 0; k < KALL; k++) { this.owner[k].length = 0; this.meshes[k].count = 0; this._touch(k, 0); }
    this.counts = new Array(KALL).fill(0);
  }
  // 画质档: 调整森林密度倍率 (清缓存重扫)
  setDensity(k) {
    if (Math.abs(k - this.densScale) < 1e-3) return;
    this.densScale = k; this.cache.clear(); this._resetAll(); this._hasLast = false;
  }
  _removeSlot(k, slot) {
    const last = this.used[k] - 1, idx = slot.idx, im = this.meshes[k];
    if (idx !== last) {
      im.instanceMatrix.array.copyWithin(idx * 16, last * 16, last * 16 + 16);
      im.instanceColor.array.copyWithin(idx * 3, last * 3, last * 3 + 3);
      const moved = this.owner[k][last]; this.owner[k][idx] = moved; moved.idx = idx;
    }
    this.owner[k][last] = undefined; this.used[k] = last; this._touch(k, idx);
  }
  _freeCell(key, rec) { for (const sl of rec.slots) this._removeSlot(sl.k, sl); this.active.delete(key); }

  *_scanGen(gx, gy, gz) {
    const R = this.R, cache = this.cache, bands = BANDS;
    const fuv = dirToFace(gx, gy, gz, this._tf);
    const i0 = Math.floor((fuv.u + 1) * 0.5 * N), j0 = Math.floor((fuv.v + 1) * 0.5 * N);
    const dir = { x: 0, y: 0, z: 0 };
    let iters = 0;
    const E = this._E, Nv = this._N, U = this._U, nN = this._nN, mB = this._mB, qB = this._qB, qY = this._qY, qT = this._qT, qTilt = this._qTilt, eul = this._eul;
    const m4 = this._m4, vP = this._vP, vS = this._vS, yAxis = this._yAxis;
    const setCell = (dx, dy, dz) => {
      U.set(dx, dy, dz);
      Nv.set(-dx * dy, 1 - dy * dy, -dz * dy);
      if (Nv.lengthSq() < 1e-10) Nv.set(0, 0, 1); else Nv.normalize();
      E.crossVectors(Nv, U).normalize(); nN.copy(Nv).negate();
      mB.makeBasis(E, U, nN); qB.setFromRotationMatrix(mB);
    };
    const place = (rec, du, dv, cell, kind, sc, rot, tint, hj1, hj2, bandSc) => {
      const k = kind - 1;
      if (k < 0 || k >= NK || this.used[k] >= CAPS[k]) return;
      let s;
      if (kind === 4) s = (1.0 + sc * 0.9) * bandSc;
      else if (kind === 3) s = (1.15 + sc * 1.45) * bandSc;
      else s = (1.05 + sc * 1.72) * bandSc;
      s *= TREE_SC;   // M13: 史前巨木尺度 (阔叶 ~12-32m 高, 林冠近郁闭)
      vP.copy(U).multiplyScalar(R + cell.h - 0.35 * s);
      if (du !== 0 || dv !== 0) { vP.addScaledVector(E, du); vP.addScaledVector(Nv, dv); }
      qY.setFromAxisAngle(yAxis, rot); qT.multiplyQuaternions(qB, qY);
      const tilt = kind === 1 ? 0.055 : (kind === 2 ? 0.085 : (kind === 3 ? 0.05 : 0.03));
      eul.set((hj1 - 0.5) * tilt, 0, (hj2 - 0.5) * tilt); qTilt.setFromEuler(eul); qT.multiply(qTilt);
      const wS = 0.86 + 0.28 * hj2;
      if (kind === 3) vS.set(s * wS * 0.82, s * (1.0 + 0.36 * hj1), s * (2.0 - wS) * 0.82);   // 白桦: 修长
      else vS.set(s * wS, s * (0.88 + 0.30 * hj1), s * (2.0 - wS));
      m4.compose(vP, qT, vS);
      // ---- 实例色: 树种基色 × 冷暖变化 × 成片秋色 ----
      const t = 0.72 + 0.32 * tint;
      let cr = t * (0.92 + 0.18 * hj2 + 0.04 * hj1), cg = t * (0.98 + 0.03 * hj2), cb = t * (1.06 - 0.14 * hj2 + 0.04 * (1 - hj1));
      if (kind === 2 || kind === 3) {
        // 成片秋色: 冷温带 (temp 5~15) 概率高, 位置相位决定哪片林子变色; 阔叶→橙红, 白桦→金黄
        const ph = Math.sin(U.x * 0.0019 + U.z * 0.0013 + 0.7) * 0.5 + 0.5;
        const tempK = clamp((16.0 - (cell.temp || 12)) / 9.0, 0, 1);
        const aut = (ph * 0.78 + hj1 * 0.22 - 0.70 + tempK * 0.14) * 5.5;   // 只有成片林带才染秋 (约 15~20% 面积)
        if (aut > 0) {
          const a = Math.min(1, aut);
          if (kind === 2) { cr *= 1 + 0.68 * a; cg *= 1 - 0.04 * a; cb *= 1 - 0.36 * a; }   // 枫: 橙红 (降饱和)
          else { cr *= 1 + 0.44 * a; cg *= 1 + 0.05 * a; cb *= 1 - 0.30 * a; }                // 白桦: 金黄
        }
      }
      if (kind === 1) { cr *= 0.92; cb *= 1.04; }   // 云杉偏冷绿
      if (kind === 3) { cr *= 1.04; cb *= 0.94; }   // 白桦偏浅黄绿
      const idx = this.used[k]++, im = this.meshes[k];
      im.instanceMatrix.array.set(m4.elements, idx * 16);
      const cA = im.instanceColor.array, c3 = idx * 3;
      cA[c3] = cr; cA[c3 + 1] = cg; cA[c3 + 2] = cb;
      const slot = { k, idx }; this.owner[k][idx] = slot; rec.slots.push(slot); this._touch(k, idx);
    };
    // 远景 impostor: 交叉面片 (针叶/阔叶由温度决定), 尺寸与近景树高衔接, 颜色冷暖和成片秋色同近景规则
    const placeImp = (rec, cell, sc, rot, rTint, bandSc) => {
      const cold = (cell.temp || 12) < 8.5 || cell.biome === 'taiga' || cell.biome === 'tundra';
      const k = cold ? NK + 1 : NK + 2;
      if (this.used[k] >= CAPS[k]) return;
      const sBase = (1.05 + sc * 1.72) * bandSc * IMP_SC;
      const h = 7.6 * sBase;
      const w = (cold ? 0.62 : 1.0) * h;
      vP.copy(U).multiplyScalar(R + cell.h - 0.3);
      qY.setFromAxisAngle(yAxis, rot); qT.multiplyQuaternions(qB, qY);
      vS.set(w * (0.86 + 0.26 * rTint), h, w);
      m4.compose(vP, qT, vS);
      const t = 0.76 + 0.30 * rTint;
      let cr = t * (0.93 + 0.16 * rTint), cg = t * (0.98 + 0.03 * rTint), cb = t * (1.02 - 0.12 * rTint);
      if (!cold) {
        const ph = Math.sin(U.x * 0.0019 + U.z * 0.0013 + 0.7) * 0.5 + 0.5;
        const tempK = clamp((16.0 - (cell.temp || 12)) / 9.0, 0, 1);
        const aut = (ph * 0.78 + rTint * 0.22 - 0.70 + tempK * 0.14) * 5.5;
        if (aut > 0) { const a = Math.min(1, aut); cr *= 1 + 0.68 * a; cg *= 1 - 0.04 * a; cb *= 1 - 0.36 * a; }
      }
      const idx = this.used[k]++, im = this.meshes[k];
      im.instanceMatrix.array.set(m4.elements, idx * 16);
      const cA = im.instanceColor.array, c3 = idx * 3;
      cA[c3] = cr; cA[c3 + 1] = cg; cA[c3 + 2] = cb;
      const slot = { k, idx }; this.owner[k][idx] = slot; rec.slots.push(slot); this._touch(k, idx);
    };
    // 巨石: 近景散落 (灰岩/暖砂色随群系); 沉入地面 0.3×高
    const placeBoulder = (rec, du, dv, cell, sc, rot, rTint, hj1, hj2, bandSc) => {
      const k = NK;
      if (this.used[k] >= CAPS[k]) return;
      const sz = (1.0 + sc * 2.6) * bandSc;              // 半径 ~1.0–3.6m
      vP.copy(U).multiplyScalar(R + cell.h - 0.30 * sz);
      if (du !== 0 || dv !== 0) { vP.addScaledVector(E, du); vP.addScaledVector(Nv, dv); }
      qY.setFromAxisAngle(yAxis, rot); qT.multiplyQuaternions(qB, qY);
      eul.set((hj1 - 0.5) * 0.5, 0, (hj2 - 0.5) * 0.5); qTilt.setFromEuler(eul); qT.multiply(qTilt);
      vS.set(sz * (0.8 + 0.5 * hj2), sz * (0.55 + 0.35 * hj1), sz * (0.8 + 0.4 * (1 - hj2)));
      m4.compose(vP, qT, vS);
      const t = 0.86 + 0.28 * rTint;
      const warm = cell.biome === 'desert' || cell.biome === 'savanna' ? 0.10 : 0.0;
      const cr = t * (1.00 + warm), cg = t * (0.97 + warm * 0.5), cb = t * (0.94 - warm * 0.2);
      const idx = this.used[k]++, im = this.meshes[k];
      im.instanceMatrix.array.set(m4.elements, idx * 16);
      const cA = im.instanceColor.array, c3 = idx * 3;
      cA[c3] = cr; cA[c3 + 1] = cg; cA[c3 + 2] = cb;
      const slot = { k, idx }; this.owner[k][idx] = slot; rec.slots.push(slot); this._touch(k, idx);
    };
    const cosOut = Math.cos((bands[bands.length - 1].r + CELL_M * 4) / R);
    let it = 0;
    for (const [key, rec] of this.active) {
      const u0 = ((rec.i + 0.5) / N) * 2 - 1, v0 = ((rec.j + 0.5) / N) * 2 - 1;
      const d = faceUVToDir(rec.face, u0, v0, this._td2);
      if (d.x * gx + d.y * gy + d.z * gz < cosOut) this._freeCell(key, rec);
      if ((++it & 255) === 0) yield;
    }
    for (let bi = 0; bi < bands.length; bi++) {
      const band = bands[bi], st = band.st, sub = band.sub || 1;
      const angC = Math.cos((band.r + CELL_M) / R), angPrev = bi > 0 ? Math.cos((bands[bi - 1].r + CELL_M) / R) : 2.0;
      const nR = Math.ceil(band.r / CELL_M / st) + 1;
      const iC = Math.floor(i0 / st) * st, jC = Math.floor(j0 / st) * st;
      for (let ring = 0; ring <= nR; ring++) {
        for (let dj = -ring; dj <= ring; dj++) {
          const j = jC + dj * st; if (j < 0 || j >= N) continue;
          const edgeJ = (dj === -ring || dj === ring);
          for (let di = -ring; di <= ring; di++) {
            if (!edgeJ && di !== -ring && di !== ring) continue;
            const i = iC + di * st; if (i < 0 || i >= N) continue;
            const u0 = ((i + 0.5) / N) * 2 - 1, v0 = ((j + 0.5) / N) * 2 - 1;
            if ((++iters & 511) === 0) yield;
            faceUVToDir(fuv.face, u0, v0, dir);
            const dt = dir.x * gx + dir.y * gy + dir.z * gz;
            if (dt < angC || dt >= angPrev) continue;
            if (band.k < 0.999 && hash3(i, j, fuv.face * 31 + 71) > band.k) continue;
            const key = (fuv.face * N + i) * N + j;
            const old = this.active.get(key);
            if (old && old.bi === bi) continue;
            if (old) this._freeCell(key, old);
            let cell = cache.get(key);
            if (cell === undefined) { cell = this._makeCell(fuv.face, i, j); cache.set(key, cell); if ((++iters & 7) === 0) yield; }
            if (!cell.kind) continue;
            const rec = { bi, face: fuv.face, i, j, slots: [] };
            this.active.set(key, rec);
            if (sub > 1) {
              for (let q = 0; q < sub * sub; q++) {
                const qx = q % sub, qy = (q / sub) | 0;
                const si = i * sub + qx, sj = j * sub + qy;
                const h1 = hash3(si, sj, fuv.face * 31 + 89), h2 = hash3(si, sj, fuv.face * 31 + 97), h3 = hash3(si, sj, fuv.face * 31 + 101), h4 = hash3(si, sj, fuv.face * 31 + 103);
                const du = (((qx + 0.5) / sub - 0.5) + (h1 - 0.5) * 0.55 / sub) * CELL_M;
                const dv = (((qy + 0.5) / sub - 0.5) + (h2 - 0.5) * 0.55 / sub) * CELL_M;
                setCell(cell.x, cell.y, cell.z);
                const rkH = hash3(si, sj, fuv.face * 31 + 107);
                if (rkH < cell.rock) { placeBoulder(rec, du, dv, cell, h2, h4 * 6.2832, h3, h1, h2, 1.0); continue; }
                if (hash3(si, sj, fuv.face * 31 + 83) >= cell.dens) continue;
                place(rec, du, dv, cell, this._pickKind(cell, h1, h2, h3, h4), h3, h4 * 6.2832, h2, h1, h3, 1.0);
              }
            } else {
              const r1 = hash3(i, j, fuv.face * 31 + 23), r2 = hash3(i, j, fuv.face * 31 + 29), r3 = hash3(i, j, fuv.face * 31 + 37), r4 = hash3(i, j, fuv.face * 31 + 41);
              setCell(cell.x, cell.y, cell.z);
              if (band.imp) {
                if (hash3(i, j, fuv.face * 31 + 11) >= cell.dens) continue;
                placeImp(rec, cell, r2, r1 * 6.2832, r3, band.sc);
              } else {
                const rkH = hash3(i, j, fuv.face * 31 + 107);
                if (rkH < cell.rock) { placeBoulder(rec, (r1 - 0.5) * CELL_M * 0.7, (r3 - 0.5) * CELL_M * 0.7, cell, r2, r4 * 6.2832, r1, r3, r4, band.sc); continue; }
                if (hash3(i, j, fuv.face * 31 + 11) >= cell.dens) continue;
                place(rec, 0, 0, cell, this._pickKind(cell, r1, r2, r3, r4), r2, r1 * 6.2832, r3, cell.x, cell.z, band.sc);
              }
            }
            if ((++iters & 127) === 0) yield;
          }
        }
      }
    }
  }
}
