// 山海界 v2 · 森林（精简增量槽位版）
// 相对旧版 forest.js：更少三角（针叶 18 / 阔叶 28 / 灌丛 20）、更小预算（CAP 2.8k/2.6k/1.2k）、
// 三圈更近（2.0/3.6/5.2 km）、去掉凹凸细节；保留增量槽位 + swap-remove + 分帧扫描（每帧 ≤3ms）.
import * as THREE from 'three';

const DEG = Math.PI / 180, R2 = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const N = 150000;
const CELL_M = (Math.PI / 2 * 6371000) / N;
const CAPS = [2800, 2200, 1200];            // 针叶 / 阔叶 / 灌丛
const BANDS = [
  { r: 2000, st: 1, k: 1.0, sc: 1.0, sub: 2 },
  { r: 3600, st: 1, k: 0.72, sc: 1.4, sub: 1 },
  { r: 5200, st: 2, k: 0.5, sc: 1.8, sub: 1 },
];
const BIOME_K = {
  rainforest: 1.0, forest: 1.0, taiga: 0.95, grass: 0.75, meadow: 0.65,
  shrub: 0.5, savanna: 0.45, tundra: 0.3, desert: 0.06, beach: 0.08, rock: 0.12, snow: 0, ice: 0, freshwater: 0,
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
const srgbLin = (c) => [Math.pow(c[0], 1.87), Math.pow(c[1], 1.87), Math.pow(c[2], 1.87)];   // 与地形顶点色同一显示空间
// 轻微顶点扰动 (确定性): 给锥/冠边缘加一点不规则, 不再是完美对称的几何体
function jitterGeo(geo, amp, seed) {
  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const r = Math.hypot(x, z);
    if (r < 1e-4) continue;                      // 顶点/轴线端点不动
    const a = Math.atan2(z, x);
    const k = 1 + amp * (Math.sin(a * 3.0 + seed * 1.7 + y * 0.7) * 0.6 + Math.sin(a * 5.0 - seed * 2.3 + y * 1.1) * 0.4);
    p.setXYZ(i, x * k, y + amp * 0.35 * Math.sin(a * 2.0 + seed + x) , z * k);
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
    // 顶点色垂直渐变 (假 AO / 受光分层): grad=[底部系数, 顶部系数]
    const gr = pt.grad || [1, 1];
    const yr = Math.max(1e-4, yMax - yMin);
    for (let i = 0; i < n; i++) {
      const t = (P[i * 3 + 1] - yMin) / yr;
      const k = gr[0] + (gr[1] - gr[0]) * t;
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
  // 云杉: 树干 + 四层错落锥冠 (每层轻微偏心/倾斜/旋角 + 边缘扰动 + 底暗顶亮) → 有层次的针叶轮廓 (32 三角)
  const conifer = buildGeo([
    { geo: new THREE.CylinderGeometry(0.15, 0.30, 2.3, 4, 1, true), pos: V3(0, 1.1, 0), color: [0.26, 0.20, 0.14] },
    { geo: new THREE.ConeGeometry(1.95, 2.6, 6, 1, true), pos: V3(0.05, 2.75, -0.04), quat: QE(0.03, 0.2, 0.02), color: [0.23, 0.33, 0.22], jitter: 0.16, seed: 1, grad: [0.68, 1.06] },
    { geo: new THREE.ConeGeometry(1.58, 2.35, 6, 1, true), pos: V3(-0.08, 3.95, 0.06), quat: QE(-0.04, 0.9, -0.03), color: [0.26, 0.37, 0.24], jitter: 0.15, seed: 2, grad: [0.72, 1.08] },
    { geo: new THREE.ConeGeometry(1.18, 2.15, 6, 1, true), pos: V3(0.06, 5.10, -0.05), quat: QE(0.05, 0.3, 0.03), color: [0.29, 0.40, 0.26], jitter: 0.14, seed: 3, grad: [0.78, 1.10] },
    { geo: new THREE.ConeGeometry(0.74, 1.95, 6, 1, true), pos: V3(-0.03, 6.15, 0.03), quat: QE(-0.04, 1.1, 0.0), color: [0.32, 0.43, 0.28], jitter: 0.12, seed: 4, grad: [0.84, 1.12] },
  ]);
  // 阔叶: 树干 + 三团错落树冠 (主冠大、左上副冠、右侧小冠, 球面平滑法线 + 底暗顶亮) → 伞状饱满树冠 (70 三角)
  const broad = buildGeo([
    { geo: new THREE.CylinderGeometry(0.22, 0.40, 3.1, 5, 1, true), pos: V3(0, 1.55, 0), color: [0.29, 0.22, 0.15] },
    { geo: new THREE.IcosahedronGeometry(1.88, 0), pos: V3(0.14, 4.20, 0.06), scale: V3(1.22, 0.86, 1.12), color: [0.31, 0.41, 0.24], smooth: true, grad: [0.68, 1.08] },
    { geo: new THREE.IcosahedronGeometry(1.42, 0), pos: V3(-0.58, 4.98, 0.34), scale: V3(1.06, 0.88, 1.02), color: [0.35, 0.45, 0.27], smooth: true, grad: [0.76, 1.10] },
    { geo: new THREE.IcosahedronGeometry(1.12, 0), pos: V3(0.92, 4.72, -0.42), scale: V3(1.0, 0.84, 1.0), color: [0.34, 0.44, 0.26], smooth: true, grad: [0.78, 1.10] },
  ]);
  // 灌丛: 双团压扁球 (20 三角)
  const bush = buildGeo([
    { geo: new THREE.IcosahedronGeometry(1.02, 0), pos: V3(0, 0.42, 0), scale: V3(1.20, 0.72, 1.20), color: [0.35, 0.44, 0.27], smooth: true, grad: [0.70, 1.06], jitter: 0.08, seed: 5 },
  ]);
  return [conifer, broad, bush];
}

const F_VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
void main() {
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
#include <logdepthbuf_pars_fragment>
uniform vec3 uSunDir, uSunCol, uHemiCol, uFogCol;
uniform float uFogNear, uFogFar, uExposure;
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
vec3 f2aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vN);
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 up = normalize(vW);
  vec3 lit = vCol * (uSunCol * (0.12 + ndl * 1.55) + uHemiCol * (0.60 + 0.40 * up.y));
  lit = f2aces(lit * uExposure);
  float ff = smoothstep(uFogNear, uFogFar, distance(vW, cameraPosition));
  lit = mix(lit, uFogCol, ff);
  gl_FragColor = vec4(lit, 1.0);
}`;
export class ForestV2 {
  constructor({ scene, world, R, env }) {
    this.world = world; this.R = R;
    this.group = new THREE.Group(); this.group.name = 'v2-forest';
    scene.add(this.group);
    const mat = new THREE.ShaderMaterial({ uniforms: env, vertexShader: F_VERT, fragmentShader: F_FRAG, side: THREE.DoubleSide, vertexColors: true });
    this.meshes = []; this.used = [0, 0, 0]; this.owner = [[], [], []];
    this._dirty = [false, false, false]; this._rng = [0, 1, 2].map(() => ({ min: 0x7fffffff, max: -1 }));
    const geos = makeGeos();
    for (let k = 0; k < 3; k++) {
      const im = new THREE.InstancedMesh(geos[k], mat, CAPS[k]);
      im.count = 0; im.frustumCulled = false; im.matrixAutoUpdate = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.setColorAt(0, new THREE.Color(1, 1, 1)); im.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.group.add(im); this.meshes.push(im);
    }
    this.active = new Map(); this.cache = new Map(); this._build = null;
    this._lastDir = new THREE.Vector3(1, 0, 0); this._hasLast = false;
    this.counts = [0, 0, 0]; this.pending = false;
    this._tf = { face: 0, u: 0, v: 0 }; this._td = { x: 0, y: 0, z: 0 }; this._td2 = { x: 0, y: 0, z: 0 };
    this._E = new THREE.Vector3(); this._N = new THREE.Vector3(); this._U = new THREE.Vector3(); this._nN = new THREE.Vector3();
    this._qB = new THREE.Quaternion(); this._qY = new THREE.Quaternion(); this._qT = new THREE.Quaternion();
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
    const dens = Math.max(bk * (0.03 + 0.97 * sstep(0.46, 0.64, wood)), (s.fert || 0) * bk * (0.30 + 0.64 * wood));
    return { kind: 1, x: d.x, y: d.y, z: d.z, h: s.h, dens, wood, biome: s.biome, temp: s.temp };
  }
  _pickKind(cell, r1, r2, r3, r4) {
    if (cell.biome === 'rock' || cell.biome === 'snow' || cell.h > 2700) return 0;   // 无
    if (r4 < 0.10) return 3;                                                          // 灌丛
    if (cell.temp < 6.5 || cell.biome === 'taiga' || cell.biome === 'tundra') return r1 < 0.80 ? 1 : (r2 < 0.55 ? 2 : 3);
    return r3 < (0.30 + 0.28 * cell.wood) ? 2 : (r1 < 0.88 ? 1 : 3);
  }
  update(camera, force = false) {
    const camPos = camera.position, cd = camPos.length(), alt = cd - this.R;
    if (alt > 5200) { if (this.group.visible) this.group.visible = false; this._build = null; return; }
    if (!this.group.visible) this.group.visible = true;
    const inv = 1 / cd, gx = camPos.x * inv, gy = camPos.y * inv, gz = camPos.z * inv;
    const now = performance.now();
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
    for (let k = 0; k < 3; k++) {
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
    this._build = null; this.active.clear(); this.used = [0, 0, 0];
    for (let k = 0; k < 3; k++) { this.owner[k].length = 0; this.meshes[k].count = 0; this._touch(k, 0); }
    this.counts = [0, 0, 0];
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
    const E = this._E, Nv = this._N, U = this._U, nN = this._nN, mB = this._mB, qB = this._qB, qY = this._qY, qT = this._qT, m4 = this._m4, vP = this._vP, vS = this._vS, yAxis = this._yAxis;
    const setCell = (dx, dy, dz) => {
      U.set(dx, dy, dz);
      Nv.set(-dx * dy, 1 - dy * dy, -dz * dy);
      if (Nv.lengthSq() < 1e-10) Nv.set(0, 0, 1); else Nv.normalize();
      E.crossVectors(Nv, U).normalize(); nN.copy(Nv).negate();
      mB.makeBasis(E, U, nN); qB.setFromRotationMatrix(mB);
    };
    const place = (rec, du, dv, h, kind, sc, rot, tint, hj1, hj2, bandSc) => {
      const k = kind - 1;
      if (k < 0 || k >= 3 || this.used[k] >= CAPS[k]) return;
      const s = (kind === 3 ? 1.0 + sc * 0.9 : 1.05 + sc * 1.72) * bandSc;
      vP.copy(U).multiplyScalar(R + h - 0.35 * s);
      if (du !== 0 || dv !== 0) { vP.addScaledVector(E, du); vP.addScaledVector(Nv, dv); }
      qY.setFromAxisAngle(yAxis, rot); qT.multiplyQuaternions(qB, qY);
      // 轻微随机倾斜 (针叶小、阔叶稍大) → 成片树不再笔直克隆
      const tilt = kind === 1 ? 0.055 : (kind === 2 ? 0.085 : 0.03);
      qT.multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler((hj1 - 0.5) * tilt, 0, (hj2 - 0.5) * tilt)));
      const wS = 0.86 + 0.28 * hj2;
      vS.set(s * wS, s * (0.88 + 0.30 * hj1), s * (2.0 - wS));
      m4.compose(vP, qT, vS);
      const idx = this.used[k]++, im = this.meshes[k];
      im.instanceMatrix.array.set(m4.elements, idx * 16);
      const t = 0.70 + 0.34 * tint;
      let cr = t * (0.92 + 0.20 * hj2 + 0.04 * hj1), cg = t * (0.98 + 0.03 * hj2), cb = t * (1.04 - 0.14 * hj2 + 0.04 * (1 - hj1));
      if (k === 1) {
        const ph = Math.sin(U.x * 0.0019 + U.z * 0.0013 + 0.7) * 0.5 + 0.5;
        const aut = (ph * 0.62 + hj1 * 0.38 - 0.60) * 4.0;
        if (aut > 0) { const a = Math.min(1, aut); cr *= 1 + 0.42 * a; cg *= 1 - 0.04 * a; cb *= 1 - 0.34 * a; }
      }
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
                if (hash3(si, sj, fuv.face * 31 + 83) >= cell.dens) continue;
                setCell(cell.x, cell.y, cell.z);
                const h1 = hash3(si, sj, fuv.face * 31 + 89), h2 = hash3(si, sj, fuv.face * 31 + 97), h3 = hash3(si, sj, fuv.face * 31 + 101), h4 = hash3(si, sj, fuv.face * 31 + 103);
                const du = (((qx + 0.5) / sub - 0.5) + (h1 - 0.5) * 0.55 / sub) * CELL_M;
                const dv = (((qy + 0.5) / sub - 0.5) + (h2 - 0.5) * 0.55 / sub) * CELL_M;
                place(rec, du, dv, cell.h, this._pickKind(cell, h1, h2, h3, h4), h3, h4 * 6.2832, h2, h1, h3, 1.0);
              }
            } else {
              if (hash3(i, j, fuv.face * 31 + 11) >= cell.dens) continue;
              const r1 = hash3(i, j, fuv.face * 31 + 23), r2 = hash3(i, j, fuv.face * 31 + 29), r3 = hash3(i, j, fuv.face * 31 + 37), r4 = hash3(i, j, fuv.face * 31 + 41);
              setCell(cell.x, cell.y, cell.z);
              place(rec, 0, 0, cell.h, this._pickKind(cell, r1, r2, r3, r4), r2, r1 * 6.2832, r3, cell.x, cell.z, band.sc);
            }
            if ((++iters & 127) === 0) yield;
          }
        }
      }
    }
  }
}
