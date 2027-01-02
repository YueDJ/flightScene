// 山海界 v2 · 森林（多树种 + 生物群系选种 + 成片秋色 + 增量槽位）
// M15 重构：全局一致的「树场」——实树 (云杉/阔叶/白桦/灌丛) 与远景卡片共享同一套 (face,i,j) 哈希/颜色/秋色公式，
//   带区只决定表现形态 (实树 / 卡片) 与范围，不再因跨带而变色/熄灭；另加巨石 (40)、野花 (2 三角卡片)。
// 树种 (4 类实例网格): 1 云杉(针叶) / 2 阔叶(圆冠, 含枫/秋色) / 3 白桦(纤细浅干+黄绿冠) / 4 灌丛
import * as THREE from 'three';

const DEG = Math.PI / 180, R2 = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const N = 150000;
const CELL_M = (Math.PI / 2 * 6371000) / N;
const NK = 4;                               // 实树种类 (针叶/阔叶/白桦/灌丛)
const K_BOULDER = 4, K_FLOWER = 5, K_IMP_C = 6, K_IMP_B = 7;
const KALL = 8;
const CAPS = [24000, 36000, 14000, 6000, 3200, 4200, 40000, 40000];
// 带半径随飞行高度/前视动态生成 (见 update/_scanGen): 实树带半径 rReal 随 AGL 扩张, 场心向航向前方偏移 lead (预渲染即将飞过的区域);
// 严格不相交带: 实树(22m 子格) → 3 平面树列卡片(st1, 含俯视树冠面) → st2 → st4 远带. 各带同哈希/同色公式, 不会变色/闪烁.
const TREE_SC = 1.8;        // 实树整体尺度倍率 (史前巨木)
// 卡片用树种基色 (与实树顶点色同源, 再线性化 pow 1.87) — 使卡片与实树同亮度/同色相
const CARD_BASE = {
  1: [0.27, 0.39, 0.26],
  2: [0.35, 0.45, 0.26],
  3: [0.38, 0.49, 0.275],
  4: [0.36, 0.44, 0.27],
};
const H_UNIT = { 1: 7.15, 2: 6.35, 3: 7.45, 4: 1.5 };   // 各树种几何高度 (单位)
// 林带只在森林/雨林/针叶林郁闭; 草原/稀树/灌丛/苔原 = 疏林团块 (保留开阔草甸对比)
const BIOME_K = {
  rainforest: 1.0, forest: 1.0, taiga: 1.0, grass: 0.34, meadow: 0.30,
  shrub: 0.34, savanna: 0.28, tundra: 0.24, desert: 0.05, beach: 0.07, rock: 0.13, snow: 0, ice: 0, freshwater: 0,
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
    { geo: new THREE.OctahedronGeometry(1.55, 0), pos: V3(-0.55, 5.05, 0.30), scale: V3(1.08, 0.86, 1.02), color: [0.37, 0.47, 0.27], smooth: true, grad: [0.74, 1.10] },
  ]);
  // ③ 白桦: 纤细白干 + 修长浅黄绿冠 (50 三角)
  const birch = buildGeo([
    { geo: new THREE.CylinderGeometry(0.11, 0.19, 4.4, 5, 1, true), pos: V3(0, 2.2, 0), color: [0.80, 0.79, 0.72] },
    { geo: new THREE.IcosahedronGeometry(1.30, 0), pos: V3(0.06, 5.35, 0.04), scale: V3(1.0, 1.12, 1.0), color: [0.35, 0.46, 0.26], smooth: true, grad: [0.70, 1.08] },
    { geo: new THREE.OctahedronGeometry(1.05, 0), pos: V3(-0.10, 6.45, -0.05), scale: V3(1.0, 1.0, 1.0), color: [0.41, 0.51, 0.29], smooth: true, grad: [0.80, 1.10] },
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

// 3 平面卡片: 两片竖直交叉面片 (侧视) + 一片水平树冠面 (俯视) — 高空俯视时也能看到成片树冠
// u0..u1: 侧视图集横向区间; t0..t1: 俯视树冠图集横向区间 (垂直条带在 v∈[0, topV])
function makeCardGeo(u0, u1, t0, t1) {
  const P = [], Nn = [], C = [], U = [], I = [];
  const V0 = 0.3334;   // 下 1/3 为俯视树冠区, 上 2/3 为侧视树带
  const addQuadV = (ax, az) => {
    const pts = [[-0.5 * ax, 0, -0.5 * az], [0.5 * ax, 0, 0.5 * az], [0.5 * ax, 1, 0.5 * az], [-0.5 * ax, 1, -0.5 * az]];
    const uvs = [[u0, V0], [u1, V0], [u1, 1], [u0, 1]];
    const base = P.length / 3;
    for (let i = 0; i < 4; i++) {
      P.push(pts[i][0], pts[i][1], pts[i][2]); Nn.push(0, 1, 0); C.push(1, 1, 1); U.push(uvs[i][0], uvs[i][1]);
    }
    I.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  addQuadV(1, 0); addQuadV(0, 1);
  // 水平树冠面: y 在 0.42..0.98, 覆盖 w×0.86w
  {
    const y = 0.70, s = 0.44, az = 0.40;
    const pts = [[-s, y, -az], [s, y, -az], [s, y, az], [-s, y, az]];
    const uvs = [[t0, 0.0], [t1, 0.0], [t1, V0], [t0, V0]];
    const base = P.length / 3;
    for (let i = 0; i < 4; i++) { P.push(pts[i][0], pts[i][1], pts[i][2]); Nn.push(0, 1, 0); C.push(1, 1, 1); U.push(uvs[i][0], uvs[i][1]); }
    I.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(Nn, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(C, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(U, 2));
  g.setIndex(I);
  return g;
}
// 程序化树冠图集 (256×128): 近白「明暗着色图」(R/G/B≈0.5–0.98) × 实例色(线性化树种色) → 与实树同色同亮度
function makeTreeAtlas() {
  const W = 256, H = 192, cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, W, H);
  // —— 上 2/3 (canvas y 0..128): 侧视树列 (左半 4 株云杉, 右半 4 株阔叶), 株间透明 ——
  {
    const base = 124;
    const trees = [[18, 66, 13], [47, 90, 15], [77, 62, 13], [105, 84, 14]];
    for (const [cx, hh, w0] of trees) {
      g.fillStyle = '#7a6c58'; g.fillRect(cx - 1.5, base - 10, 3, 10);
      for (let i = 0; i < 4; i++) {
        const f = i / 4;
        const w = w0 * (1 - f * 0.58);
        const yB = base - 8 - f * hh * 0.80, yT = yB - hh * 0.34;
        const gr = g.createLinearGradient(cx - w, 0, cx + w, 0);
        gr.addColorStop(0, '#87947e'); gr.addColorStop(0.45, '#edf2e2'); gr.addColorStop(1, '#74826a');
        g.fillStyle = gr;
        g.beginPath(); g.moveTo(cx, yT); g.lineTo(cx - w, yB); g.lineTo(cx, yB - 2); g.lineTo(cx + w, yB); g.closePath(); g.fill();
      }
    }
  }
  {
    const base = 124;
    const trees = [[146, 58, 12.5], [174, 84, 14], [202, 54, 12], [231, 78, 13.5]];
    for (const [cx, hh, r] of trees) {
      g.fillStyle = '#7d6a52'; g.fillRect(cx - 2, base - 24, 4, 24);
      const cy = base - 26 - hh * 0.52;
      const blobs = [[0, cy, r], [-r * 0.55, cy + r * 0.45, r * 0.78], [r * 0.55, cy + r * 0.42, r * 0.76], [0, cy - r * 0.55, r * 0.7]];
      for (const [dx, dy, rr] of blobs) {
        const gr = g.createRadialGradient(cx + dx - rr * 0.35, dy - rr * 0.35, rr * 0.15, cx + dx, dy, rr);
        gr.addColorStop(0, '#f7f9ee'); gr.addColorStop(0.6, '#cfd9bc'); gr.addColorStop(1, '#7d8c66');
        g.fillStyle = gr; g.beginPath(); g.arc(cx + dx, dy, rr, 0, Math.PI * 2); g.fill();
      }
    }
  }
  // —— 下 1/3 (canvas y 128..192): 俯视树冠 (左半针叶星芒团, 右半阔叶圆团+空隙) ——
  {
    const y0 = 160, cyH = 32;
    // 针叶俯视: 一簇星形 (左半 x 0..128)
    const centers = [[20, 160, 14], [48, 156, 16], [78, 162, 13], [104, 157, 15], [64, 172, 11], [34, 174, 9], [94, 175, 10]];
    for (const [cx, cy, r] of centers) {
      const gr = g.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
      gr.addColorStop(0, '#eef3e2'); gr.addColorStop(0.55, '#b9c7a4'); gr.addColorStop(1, '#6c7c5c');
      g.fillStyle = gr;
      g.beginPath();
      for (let p = 0; p < 10; p++) {
        const a = (p / 10) * Math.PI * 2, rr = p % 2 ? r * 0.58 : r;
        const x = cx + Math.cos(a) * rr, y = cy + Math.sin(a) * rr * 0.9;
        if (p === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.closePath(); g.fill();
    }
    // 阔叶俯视: 圆团簇 (右半 x 128..256)
    const blobs = [[146, 160, 15], [174, 156, 17], [204, 162, 14], [232, 157, 16], [160, 176, 11], [190, 174, 12], [220, 176, 11], [246, 172, 9]];
    for (const [cx, cy, r] of blobs) {
      const gr = g.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
      gr.addColorStop(0, '#f6f8ec'); gr.addColorStop(0.6, '#cdd8ba'); gr.addColorStop(1, '#7a8a64');
      g.fillStyle = gr; g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.fill();
      // 树冠内的暗缝 (避免糊成一片)
      g.strokeStyle = 'rgba(70,84,58,0.55)'; g.lineWidth = 1.4;
      g.beginPath(); g.arc(cx + r * 0.15, cy + r * 0.1, r * 0.55, 0.4, 2.2); g.stroke();
    }
  }
  const t = new THREE.CanvasTexture(cv);
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.colorSpace = THREE.NoColorSpace;
  return t;
}
// 野花图集 (64×64): 绿叶茎 + 几朵白花 (颜色由实例色染出)
function makeFlowerAtlas() {
  const S = 64, cv = document.createElement('canvas'); cv.width = S; cv.height = S;
  const g = cv.getContext('2d');
  g.clearRect(0, 0, S, S);
  const stems = [[22, 62, 20, 30], [33, 63, 35, 22], [44, 62, 44, 28], [28, 63, 12, 36], [38, 63, 54, 34]];
  for (const [x0, y0, x1, y1] of stems) {
    g.strokeStyle = '#3f5f2a'; g.lineWidth = 2.2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x0, y0); g.quadraticCurveTo((x0 + x1) / 2 + 3, (y0 + y1) / 2, x1, y1); g.stroke();
  }
  const leaves = [[16, 48, 9, 4, -0.5], [48, 46, 9, 4, 0.5], [30, 52, 8, 4, 0.2], [40, 54, 8, 4, -0.2]];
  for (const [x, y, rx, ry, rot] of leaves) {
    g.fillStyle = '#46682e'; g.beginPath(); g.ellipse(x, y, rx, ry, rot, 0, Math.PI * 2); g.fill();
  }
  const blossoms = [[20, 28, 6.5], [35, 20, 7.5], [44, 26, 6.0], [12, 34, 5.0], [54, 32, 5.0], [28, 36, 5.0]];
  for (const [x, y, r] of blossoms) {
    g.fillStyle = '#e8e6d2';
    for (let p = 0; p < 5; p++) {
      const a = (p / 5) * Math.PI * 2 + 0.3;
      g.beginPath(); g.arc(x + Math.cos(a) * r * 0.62, y + Math.sin(a) * r * 0.62, r * 0.55, 0, Math.PI * 2); g.fill();
    }
    g.fillStyle = '#e6d48a'; g.beginPath(); g.arc(x, y, r * 0.34, 0, Math.PI * 2); g.fill();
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
    const matFlower = new THREE.ShaderMaterial({
      uniforms: { ...env, uTreeTex: { value: makeFlowerAtlas() } },
      defines: { USE_TREE_TEX: 1 }, vertexShader: F_VERT, fragmentShader: F_FRAG, side: THREE.DoubleSide, vertexColors: true,
    });
    this.meshes = []; this.used = new Array(KALL).fill(0); this.owner = Array.from({ length: KALL }, () => []);
    this._dirty = new Array(KALL).fill(false); this._rng = Array.from({ length: KALL }, () => ({ min: 0x7fffffff, max: -1 }));
    const geos = makeGeos();
    for (let k = 0; k < KALL; k++) {
      let geo, m;
      if (k <= NK) { geo = geos[k]; m = mat; }
      else if (k === K_FLOWER) { geo = makeCardGeo(0, 1); m = matFlower; }
      else { geo = k === K_IMP_C ? makeCardGeo(0, 0.5, 0, 0.5) : makeCardGeo(0.5, 1, 0.5, 1); m = matImp; }
      const im = new THREE.InstancedMesh(geo, m, CAPS[k]);
      im.count = 0; im.frustumCulled = false; im.matrixAutoUpdate = false;
      im.castShadow = k <= K_BOULDER;   // 近景树/巨石投影 (花与远景卡片不投)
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
    this._fw = new THREE.Vector3();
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
    // 野花 (草甸/草原/林缘)
    const flBase = bi === 'meadow' ? 0.58 : bi === 'grass' ? 0.42 : bi === 'savanna' ? 0.28 : bi === 'shrub' ? 0.18 : bi === 'tundra' ? 0.14 : (bi === 'forest' || bi === 'rainforest') ? 0.10 : bi === 'taiga' ? 0.05 : 0;
    const flower = s.h < 2400 ? clamp(flBase * clamp((s.temp - 2) / 8, 0, 1) * clamp((s.moist || 0.5) * 1.3, 0, 1), 0, 0.55) : 0;
    return { kind: 1, x: d.x, y: d.y, z: d.z, h: s.h, dens, wood, biome: bi, temp: s.temp, moist: s.moist, rock, flower };
  }
  // 生物群系选种: 1 云杉 / 2 阔叶 / 3 白桦 / 4 灌丛 / 0 无
  _pickKind(cell, r1, r2, r3, r4) {
    const bi = cell.biome, temp = cell.temp, moist = cell.moist || 0;
    if (bi === 'rock' || bi === 'snow' || bi === 'ice' || cell.h > 2600) return 0;
    const cold = temp < 4.5 || bi === 'taiga' || bi === 'tundra';
    const cool = temp < 9.5;
    const hot = temp > 19 || bi === 'rainforest';
    const dry = bi === 'desert' || bi === 'shrub' || bi === 'savanna' || moist < 0.26;
    if (r4 < (dry ? 0.30 : cold ? 0.22 : 0.10)) return 4;
    if (cold) return r1 < 0.70 ? 1 : (r1 < 0.90 ? 3 : 2);
    if (cool) return r1 < 0.42 ? 1 : (r1 < 0.74 ? 3 : 2);
    if (hot && !dry) return r1 < 0.80 ? 2 : (r1 < 0.88 ? 3 : 1);
    if (dry) return r1 < 0.58 ? 2 : (r1 < 0.74 ? 3 : 1);
    return r1 < 0.56 ? 2 : (r1 < 0.86 ? 3 : 1);
  }
  update(camera, force = false) {
    const camPos = camera.position, cd = camPos.length(), alt = cd - this.R;
    if (alt > 9000) { if (this.group.visible) this.group.visible = false; this._build = null; return; }
    if (!this.group.visible) this.group.visible = true;
    const inv = 1 / cd, gx = camPos.x * inv, gy = camPos.y * inv, gz = camPos.z * inv;
    // ---- 预渲染策略 (M18): 场心向航向前方偏移 lead, 实树半径随 AGL 扩张, 保证画面里(尤其前方即将飞到)都是实树/近卡 ----
    const fw = this._fw;
    camera.getWorldDirection(fw);
    const fd = fw.x * gx + fw.y * gy + fw.z * gz;
    fw.x -= gx * fd; fw.y -= gy * fd; fw.z -= gz * fd;
    const fl = fw.length();
    if (fl > 1e-4) fw.multiplyScalar(1 / fl); else fw.set(0, 0, 0);
    let gh = 0;
    try { gh = this.world.heightAt(Math.asin(clamp(gy, -1, 1)) * R2, Math.atan2(gx, gz) * R2); } catch (_) { /* */ }
    const agl = Math.max(40, alt - Math.max(0, gh));
    const lead = clamp(agl * 0.85, 450, 2600);
    let cx = gx * this.R + fw.x * lead, cy = gy * this.R + fw.y * lead, cz = gz * this.R + fw.z * lead;
    const cl = Math.hypot(cx, cy, cz) || 1; cx /= cl; cy /= cl; cz /= cl;
    const rReal = clamp(1700 + agl * 0.60, 2000, 3000);
    if (force) { this._resetAll(); this._lastDir.set(cx, cy, cz); this._hasLast = true; }
    let drifted = false;
    if (this._build) {
      const dx = (cx - this._build.gx) * this.R, dy = (cy - this._build.gy) * this.R, dz = (cz - this._build.gz) * this.R;
      drifted = (dx * dx + dy * dy + dz * dz) > 150 * 150;
      if (drifted) this._build = null;
    }
    if (!this._build) {
      let moved = drifted || force;
      if (!moved && this._hasLast) {
        const dx = (cx - this._lastDir.x) * this.R, dy = (cy - this._lastDir.y) * this.R, dz = (cz - this._lastDir.z) * this.R;
        moved = (dx * dx + dy * dy + dz * dz) > 24 * 24;
      }
      if (!moved) return;
      const b = { gx: cx, gy: cy, gz: cz, rReal }; b.gen = this._scanGen(cx, cy, cz, rReal); this._build = b; this.pending = true;
    }
    const b = this._build, t0 = performance.now();
    const budget = this.cache.size < 20000 ? 8 : 3;
    let r = b.gen.next();
    while (!r.done && performance.now() - t0 < budget) r = b.gen.next();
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

  *_scanGen(gx, gy, gz, rReal) {
    const R = this.R, cache = this.cache;
    // 动态带 (不相交): 实树 0..rReal(22m 子格) → 卡片 rReal..rCard → 卡片 st2 → 卡片 st4 远带(20km)
    const rCard = Math.max(rReal + 4200, 6800);
    const bands = [
      { r: rReal, st: 1, sub: 3 },
      { r: rCard, st: 1, sub: 1, imp: true },
      { r: 12000, st: 2, sub: 1, imp: true },
      { r: 16000, st: 4, sub: 1, imp: true },
    ];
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
    // 与实树共享的颜色公式: 返回 [cr,cg,cb] 乘子 (冷暖变化 + 成片秋色 + 树种因子)
    const colMul = (kind, cell, tint, hj1, hj2, px, pz) => {
      const t = 0.72 + 0.32 * tint;
      let cr = t * (0.92 + 0.18 * hj2 + 0.04 * hj1), cg = t * (0.98 + 0.03 * hj2), cb = t * (1.06 - 0.14 * hj2 + 0.04 * (1 - hj1));
      if (kind === 2 || kind === 3) {
        const ph = Math.sin(px * 0.0019 + pz * 0.0013 + 0.7) * 0.5 + 0.5;
        const tempK = clamp((16.0 - (cell.temp || 12)) / 9.0, 0, 1);
        const aut = (ph * 0.78 + hj1 * 0.22 - 0.745 + tempK * 0.13) * 5.5;
        if (aut > 0) {
          const a = Math.min(1, aut);
          if (kind === 2) { cr *= 1 + 0.58 * a; cg *= 1 - 0.03 * a; cb *= 1 - 0.32 * a; }
          else { cr *= 1 + 0.38 * a; cg *= 1 + 0.04 * a; cb *= 1 - 0.26 * a; }
        }
      }
      if (kind === 1) { cr *= 0.92; cb *= 1.04; }
      if (kind === 3) { cr *= 0.99; cb *= 0.97; }
      colMul._o[0] = cr; colMul._o[1] = cg; colMul._o[2] = cb;
      return colMul._o;
    };
    colMul._o = [1, 1, 1];
    const writeSlot = (k, rec) => {
      const idx = this.used[k]++, im = this.meshes[k];
      im.instanceMatrix.array.set(m4.elements, idx * 16);
      return { k, idx, arr: im.instanceColor.array, c3: idx * 3 };
    };
    const finishSlot = (sl, rec, cr, cg, cb) => {
      sl.arr[sl.c3] = cr; sl.arr[sl.c3 + 1] = cg; sl.arr[sl.c3 + 2] = cb;
      const slot = { k: sl.k, idx: sl.idx }; this.owner[sl.k][sl.idx] = slot; rec.slots.push(slot); this._touch(sl.k, sl.idx);
    };
    const place = (rec, du, dv, cell, kind, sc, rot, tint, hj1, hj2) => {
      const k = kind - 1;
      if (k < 0 || k >= NK || this.used[k] >= CAPS[k]) return;
      let s;
      if (kind === 4) s = 1.0 + sc * 0.9;
      else if (kind === 3) s = 1.15 + sc * 1.45;
      else s = 1.05 + sc * 1.72;
      s *= TREE_SC;
      vP.copy(U).multiplyScalar(R + cell.h - 0.35 * s);
      if (du !== 0 || dv !== 0) { vP.addScaledVector(E, du); vP.addScaledVector(Nv, dv); }
      qY.setFromAxisAngle(yAxis, rot); qT.multiplyQuaternions(qB, qY);
      const tilt = kind === 1 ? 0.055 : (kind === 2 ? 0.085 : (kind === 3 ? 0.05 : 0.03));
      eul.set((hj1 - 0.5) * tilt, 0, (hj2 - 0.5) * tilt); qTilt.setFromEuler(eul); qT.multiply(qTilt);
      const wS = 0.86 + 0.28 * hj2;
      if (kind === 3) vS.set(s * wS * 0.82, s * (1.0 + 0.36 * hj1), s * (2.0 - wS) * 0.82);
      else vS.set(s * wS, s * (0.88 + 0.30 * hj1), s * (2.0 - wS));
      m4.compose(vP, qT, vS);
      const cm = colMul(kind, cell, tint, hj1, hj2, U.x, U.z);
      const sl = writeSlot(k, rec);
      finishSlot(sl, rec, cm[0], cm[1], cm[2]);
    };
    // 远景卡片: 与实树同 (kind / 尺寸 / 颜色) — 树场跨带连续, 不再变色/熄灭
    const placeImp = (rec, cell, r1, r2, r3, r4) => {
      const kind = this._pickKind(cell, r1, r2, r3, r4);
      if (!kind) return;
      const k = kind === 1 ? K_IMP_C : K_IMP_B;
      if (this.used[k] >= CAPS[k]) return;
      const s = (1.05 + r3 * 1.72) * TREE_SC;
      const h = H_UNIT[kind] * s * 1.05;
      // 树列卡片 (图集内 4 株一排): 宽度=4 株的间距×树高比例, 随林密略增; 与实树冠层衔接
      const densK = Math.sqrt(clamp(cell.dens, 0, 1));
      const w = h * 2.6 * (0.72 + 0.28 * densK) * (kind === 3 ? 0.9 : kind === 4 ? 1.2 : 1.0);
      vP.copy(U).multiplyScalar(R + cell.h - 0.4);
      vP.addScaledVector(E, (r4 - 0.5) * CELL_M * 0.30).addScaledVector(Nv, (r1 - 0.5) * CELL_M * 0.30);
      qY.setFromAxisAngle(yAxis, r2 * 6.2832); qT.multiplyQuaternions(qB, qY);
      vS.set(w, h, w);
      m4.compose(vP, qT, vS);
      const cm = colMul(kind, cell, r2, r1, r3, U.x, U.z);
      const base = CARD_BASE[kind];
      const bl = srgbLin(base);
      const sl = writeSlot(k, rec);
      finishSlot(sl, rec, bl[0] * cm[0], bl[1] * cm[1], bl[2] * cm[2]);
    };
    // 巨石: 近景散落 (灰岩/暖砂色随群系); 沉入地面 0.3×高
    const placeBoulder = (rec, du, dv, cell, sc, rot, rTint, hj1, hj2) => {
      const k = K_BOULDER;
      if (this.used[k] >= CAPS[k]) return;
      const sz = 1.0 + sc * 2.6;
      vP.copy(U).multiplyScalar(R + cell.h - 0.30 * sz);
      if (du !== 0 || dv !== 0) { vP.addScaledVector(E, du); vP.addScaledVector(Nv, dv); }
      qY.setFromAxisAngle(yAxis, rot); qT.multiplyQuaternions(qB, qY);
      eul.set((hj1 - 0.5) * 0.5, 0, (hj2 - 0.5) * 0.5); qTilt.setFromEuler(eul); qT.multiply(qTilt);
      vS.set(sz * (0.8 + 0.5 * hj2), sz * (0.55 + 0.35 * hj1), sz * (0.8 + 0.4 * (1 - hj2)));
      m4.compose(vP, qT, vS);
      const t = 0.86 + 0.28 * rTint;
      const warm = cell.biome === 'desert' || cell.biome === 'savanna' ? 0.10 : 0.0;
      const sl = writeSlot(k, rec);
      finishSlot(sl, rec, t * (1.00 + warm), t * (0.97 + warm * 0.5), t * (0.94 - warm * 0.2));
    };
    // 野花: 交叉小卡片 (草甸/草原/林缘近景)
    const FCOL = [[1.0, 1.0, 1.0], [1.0, 0.93, 0.52], [1.0, 0.74, 0.80], [0.84, 0.72, 1.0], [1.0, 0.58, 0.46], [0.98, 0.84, 0.50]];
    const placeFlower = (rec, du, dv, cell, sc, rot, hj1, hj2, ci) => {
      const k = K_FLOWER;
      if (this.used[k] >= CAPS[k]) return;
      const w = 0.45 + sc * 0.85;
      vP.copy(U).multiplyScalar(R + cell.h - 0.02);
      if (du !== 0 || dv !== 0) { vP.addScaledVector(E, du); vP.addScaledVector(Nv, dv); }
      qY.setFromAxisAngle(yAxis, rot); qT.multiplyQuaternions(qB, qY);
      vS.set(w, w * (0.55 + 0.35 * hj1), w);
      m4.compose(vP, qT, vS);
      const c = FCOL[ci % FCOL.length], br = 0.42 + 0.24 * hj2;
      const sl = writeSlot(k, rec);
      finishSlot(sl, rec, c[0] * br, c[1] * br, c[2] * br);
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
      const angC = Math.cos((band.r + CELL_M) / R);
      const angPrev = bi > 0 ? Math.cos((bands[bi - 1].r + CELL_M) / R) : 2.0;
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
            if (band.k !== undefined && band.k < 0.999 && hash3(i, j, fuv.face * 31 + 71) > band.k) continue;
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
                if (rkH < cell.rock) { placeBoulder(rec, du, dv, cell, h2, h4 * 6.2832, h3, h1, h2); continue; }
                if (hash3(si, sj, fuv.face * 31 + 83) >= cell.dens) {
                  // 无树处仍可长野花 (疏林/草地更明显)
                  const fh = hash3(si, sj, fuv.face * 31 + 109);
                  if (fh < cell.flower * 1.25) placeFlower(rec, du, dv, cell, h2, h4 * 6.2832, h1, h3, Math.floor(hash3(si, sj, fuv.face * 31 + 113) * 6));
                  continue;
                }
                const fh = hash3(si, sj, fuv.face * 31 + 109);
                if (fh < cell.flower * 0.35) { placeFlower(rec, du, dv, cell, h2, h4 * 6.2832, h1, h3, Math.floor(hash3(si, sj, fuv.face * 31 + 113) * 6)); continue; }
                place(rec, du, dv, cell, this._pickKind(cell, h1, h2, h3, h4), h3, h4 * 6.2832, h2, h1, h3);
              }
            } else {
              const r1 = hash3(i, j, fuv.face * 31 + 23), r2 = hash3(i, j, fuv.face * 31 + 29), r3 = hash3(i, j, fuv.face * 31 + 37), r4 = hash3(i, j, fuv.face * 31 + 41);
              setCell(cell.x, cell.y, cell.z);
              if (band.imp) {
                if (hash3(i, j, fuv.face * 31 + 11) >= Math.min(1, cell.dens * 1.35)) continue;
                placeImp(rec, cell, r1, r2, r3, r4);
              } else {
                const rkH = hash3(i, j, fuv.face * 31 + 107);
                if (rkH < cell.rock) { placeBoulder(rec, (r1 - 0.5) * CELL_M * 0.7, (r3 - 0.5) * CELL_M * 0.7, cell, r2, r4 * 6.2832, r1, r3, r4); continue; }
                if (hash3(i, j, fuv.face * 31 + 11) >= cell.dens) continue;
                place(rec, 0, 0, cell, this._pickKind(cell, r1, r2, r3, r4), r2, r1 * 6.2832, r3, r1, r3);
              }
            }
            if ((++iters & 127) === 0) yield;
          }
        }
      }
    }
  }
}
