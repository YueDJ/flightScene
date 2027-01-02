// 山海界 · 地表点缀散布 (M28): 荒漠/草原/苔原等"空旷群系"的三维地物 (岩石 / 灌丛 / 草丛).
// 与 forest 的树互补: 树在密林里成片, 这里只补开阔地 (desert / shrub / savanna / grass / tundra / rock / beach ...),
// 否则空旷群系从低空看只有贴图没有立体细节.
// 架构 (轻量版流送, 不走槽位增量):
//   · 世界固定格: 立方球面每面 N 格 (≈36m), 整数哈希决定有无/种类/大小/朝向/色偏 → 同一格内容世界恒定
//   · 扫描协程分摊到多帧 (每帧 ≤2ms), 完成后**原子提交**一次 InstancedMesh 缓冲; 扫描期间旧实例保留 → 无空窗
//   · 移动 30m 才重扫; 世界格缓存 Map 使后续重扫只采样新进入边缘的格子
//   · 避开跑道矩形 (world.pads) / 城市中心 (opts.sites) / 水面 / 淡水 / 雪线以上
import * as THREE from 'three';

const DEG = Math.PI / 180, R2 = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const N = 278000;                                   // 每面格数 (面弧长 π/2·R ≈ 10006 km → 格 ≈ 36 m)
const CELL_M = (Math.PI / 2 * 6371000) / N;
const SR = 1700;                                    // 散布半径 m
const COARSE = 0.55;                                // 粗筛: 先哈希过滤掉 ~45% 不采样
const CAP = 900;                                    // 每类实例上限

// 群系 → 每格 (36m) 概率 [岩石, 灌丛, 草丛]; 密林群系只留极少量林下点缀
const W = {
  desert: [0.050, 0.042, 0.006],
  shrub: [0.034, 0.064, 0.022],
  savanna: [0.026, 0.044, 0.058],
  grass: [0.017, 0.022, 0.072],
  meadow: [0.014, 0.026, 0.058],
  tundra: [0.070, 0.046, 0.018],
  rock: [0.115, 0.016, 0.000],
  beach: [0.062, 0.008, 0.010],
  snow: [0.018, 0.000, 0.000],
  ice: [0.000, 0.000, 0.000],
  taiga: [0.014, 0.010, 0.010],
  forest: [0.009, 0.008, 0.006],
  rainforest: [0.005, 0.006, 0.004],
  freshwater: [0.000, 0.000, 0.000],
};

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

function lin3(c) { return [Math.pow(c[0], 2.2), Math.pow(c[1], 2.2), Math.pow(c[2], 2.2)]; }
function bake(geo, sc, color) {
  const g = geo.index ? geo.toNonIndexed() : geo;
  const p = g.attributes.position.array, n = g.attributes.normal.array, nv = p.length / 3;
  const P = new Float32Array(nv * 3), Nn = new Float32Array(nv * 3), C = new Float32Array(nv * 3);
  const col = lin3(color);
  for (let i = 0; i < nv; i++) {
    P[i * 3] = p[i * 3] * sc[0]; P[i * 3 + 1] = p[i * 3 + 1] * sc[1]; P[i * 3 + 2] = p[i * 3 + 2] * sc[2];
    Nn[i * 3] = n[i * 3]; Nn[i * 3 + 1] = n[i * 3 + 1]; Nn[i * 3 + 2] = n[i * 3 + 2];
    C[i * 3] = col[0]; C[i * 3 + 1] = col[1]; C[i * 3 + 2] = col[2];
  }
  if (g !== geo) g.dispose();
  geo.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(P, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(Nn, 3));
  out.setAttribute('color', new THREE.BufferAttribute(C, 3));
  return out;
}

function makeGeos() {
  // 尺寸按"低空观光可见"标定: 岩石 1.2–3.5m, 灌丛 1.4–3.3m, 草丛 0.8–1.7m 高
  const rock = bake(new THREE.DodecahedronGeometry(1.15, 0), [1.25, 0.85, 1.0], [0.44, 0.42, 0.38]);
  rock.translate(0, 0.42, 0);
  const bush = bake(new THREE.IcosahedronGeometry(1.35, 0), [1.15, 0.82, 1.15], [0.36, 0.40, 0.26]);
  bush.translate(0, 0.80, 0);
  const grass = bake(new THREE.IcosahedronGeometry(1.2, 0), [1.70, 0.48, 1.70], [0.40, 0.44, 0.23]);
  grass.translate(0, 0.34, 0);
  return [rock, bush, grass];
}

// 色偏: 返回 [r,g,b] 乘在顶点色上
function tintFor(kind, biome, h1, h2) {
  const t = 0.84 + 0.30 * h1;
  if (kind === 0) {
    // 岩石: 沙漠/红岩偏赭, 苔原/雪偏冷灰
    if (biome === 'desert') return [t * 1.14, t * 1.00, t * 0.83];
    if (biome === 'rock') return [t * 1.06, t * 1.00, t * 0.93];
    if (biome === 'snow' || biome === 'ice' || biome === 'tundra') return [t * 0.94, t * 0.98, t * 1.06];
    return [t, t * (0.98 + 0.04 * h2), t * (0.95 + 0.08 * h2)];
  }
  if (kind === 1) {
    // 灌丛: 干旱 → 枯黄灰, 寒冷 → 暗灰绿
    if (biome === 'desert' || biome === 'shrub') return [t * 1.22, t * 1.02, t * 0.70];
    if (biome === 'savanna') return [t * 1.08, t * 1.02, t * 0.74];
    if (biome === 'tundra') return [t * 0.86, t * 0.94, t * 0.86];
    if (biome === 'rock') return [t * 0.90, t * 0.92, t * 0.84];
    return [t * 0.96, t * 1.05, t * 0.82];
  }
  // 草丛: 草原偏黄绿
  if (biome === 'desert' || biome === 'shrub') return [t * 1.15, t * 1.02, t * 0.70];
  if (biome === 'savanna') return [t * 1.06, t * 1.02, t * 0.78];
  if (biome === 'tundra') return [t * 0.82, t * 0.90, t * 0.86];
  return [t * 0.94, t * 1.04, t * 0.80];
}

export class Scatter {
  constructor(world, scene, opts = {}) {
    this.world = world;
    this.R = world.radiusKm * 1000;
    this.group = new THREE.Group();
    this.group.name = 'scatter';
    scene.add(this.group);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    mat.name = 'shanhai-scatter';
    this.meshes = [];
    const geos = makeGeos();
    for (let k = 0; k < geos.length; k++) {
      const im = new THREE.InstancedMesh(geos[k], mat, CAP);
      im.count = 0;
      im.frustumCulled = false;
      im.matrixAutoUpdate = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.setColorAt(0, new THREE.Color(1, 1, 1));
      im.instanceColor.setUsage(THREE.DynamicDrawUsage);
      im.castShadow = true; im.receiveShadow = true;
      this.group.add(im);
      this.meshes.push(im);
    }
    this.cache = new Map();
    this._build = null;
    this._hasLast = false;
    this._lastDir = new THREE.Vector3(1, 0, 0);
    this.pending = false;
    this.counts = [0, 0, 0];
    this.total = 0;
    this.lastMs = 0;
    this._tmpF = { face: 0, u: 0, v: 0 };
    this._d1 = { x: 0, y: 0, z: 0 };
    this._d2 = { x: 0, y: 0, z: 0 };
    this._U = new THREE.Vector3(); this._Nv = new THREE.Vector3(); this._E = new THREE.Vector3(); this._nN = new THREE.Vector3();
    this._mB = new THREE.Matrix4(); this._qB = new THREE.Quaternion(); this._qY = new THREE.Quaternion(); this._qT = new THREE.Quaternion();
    this._m4 = new THREE.Matrix4(); this._vP = new THREE.Vector3(); this._vS = new THREE.Vector3(); this._yAxis = new THREE.Vector3(0, 1, 0);

    // 城市避让 (方向 + 半径 m)
    this.sites = [];
    for (const s of (opts.sites || [])) {
      if (s.x !== undefined) {
        this.sites.push({ x: s.x, y: s.y, z: s.z, cosA: Math.cos(Math.min(Math.PI * 0.5, (s.r || 470) / this.R)) });
        continue;
      }
      if (!isFinite(s.lat) || !isFinite(s.lon)) continue;
      const la = s.lat * DEG, lo = s.lon * DEG, c = Math.cos(la);
      this.sites.push({ x: c * Math.sin(lo), y: Math.sin(la), z: c * Math.cos(lo), cosA: Math.cos((s.r || 470) / this.R) });
    }
    // 跑道矩形避让 (与 forest 同款 pads)
    this.pads = [];
    for (const p of (world.pads || [])) {
      if (p.air) this.pads.push({ cx: p.cx, cy: p.cy, cz: p.cz, fx: p.fx, fy: p.fy, fz: p.fz, sx: p.sx, sy: p.sy, sz: p.sz,
        halfL: p.halfL + 60, halfW: p.halfW + 50 });
    }
  }

  _makeCell(face, i, j) {
    if (hash3(i, j, face * 31 + 7) > COARSE) return { k: 0 };    const u0 = ((i + 0.5) / N) * 2 - 1, v0 = ((j + 0.5) / N) * 2 - 1;
    const h1 = hash3(i, j, face * 31 + 53), h2 = hash3(i, j, face * 31 + 59);
    const ju = u0 + (h1 - 0.5) * (1.6 / N), jv = v0 + (h2 - 0.5) * (1.6 / N);
    const d0 = faceUVToDir(face, u0, v0, this._d1);
    // 跑道/城市避让 (先用未抖动格心方向粗筛)
    if (this.pads.length) {
      const R = this.R, padR2 = (6500 / R) * (6500 / R);
      for (let q = 0; q < this.pads.length; q++) {
        const p = this.pads[q];
        const dx = d0.x - p.cx, dy = d0.y - p.cy, dz = d0.z - p.cz;
        if (dx * dx + dy * dy + dz * dz > padR2) continue;
        const along = (dx * p.fx + dy * p.fy + dz * p.fz) * R;
        const side = (dx * p.sx + dy * p.sy + dz * p.sz) * R;
        if (Math.abs(along) < p.halfL && Math.abs(side) < p.halfW) return { k: 0 };
      }
    }
    const d = faceUVToDir(face, ju, jv, this._d2);
    if (this.sites.length) {
      for (let q = 0; q < this.sites.length; q++) {
        const s = this.sites[q];
        if (d.x * s.x + d.y * s.y + d.z * s.z > s.cosA) return { k: 0 };
      }
    }
    const lat = Math.asin(clamp(d.y, -1, 1)) * R2, lon = Math.atan2(d.x, d.z) * R2;
    const s = this.world.sample(lat, lon);
    const land = s.land, h = s.h, biome = s.biome, water = s.water;   // sample 返回共享对象, 先取值
    if (!land || h < 1.4 || h > 3600 || (water === water && water > 0)) return { k: 0 };
    const w = W[biome];
    if (!w) return { k: 0 };
    const tot = w[0] + w[1] + w[2];
    if (!(tot > 0)) return { k: 0 };
    const r = hash3(i, j, face * 31 + 201);
    if (r >= tot) return { k: 0 };
    let kind;
    if (r < w[0]) kind = 0; else if (r < w[0] + w[1]) kind = 1; else kind = 2;
    const r1 = hash3(i, j, face * 31 + 211), r2 = hash3(i, j, face * 31 + 223), r3 = hash3(i, j, face * 31 + 227);
    const sc = kind === 0 ? (0.50 + r2 * 0.95) : (0.66 + r2 * 0.72);
    return { k: 1, kind, x: d.x, y: d.y, z: d.z, h, sc, rot: r1 * 6.2832, sy: 0.82 + 0.36 * r3, tint: tintFor(kind, biome, r3, r1) };
  }

  update(camera, mode, force = false) {
    const fly = mode === 'fly';
    if (!fly) { if (this.group.visible) this.group.visible = false; this._build = null; return; }
    const camPos = camera.position, cd = camPos.length();
    const alt = cd - this.R;
    if (alt > 4200) { if (this.group.visible) this.group.visible = false; this._build = null; return; }
    if (!this.group.visible) this.group.visible = true;
    const inv = 1 / cd, gx = camPos.x * inv, gy = camPos.y * inv, gz = camPos.z * inv;
    if (force) { this._hasLast = false; this._build = null; this._lastDir.set(gx, gy, gz); this._hasLast = true; }
    // 漂移中止: 扫描锚点离相机 > 110 m → 弃协程 (旧实例保留, 不空窗)
    if (this._build) {
      const b = this._build;
      const dx = (gx - b.gx) * this.R, dy = (gy - b.gy) * this.R, dz = (gz - b.gz) * this.R;
      if (dx * dx + dy * dy + dz * dz > 110 * 110) { this._build = null; this.pending = false; }
    }
    if (!this._build) {
      let moved = force;
      if (!moved && this._hasLast) {
        const dx = (gx - this._lastDir.x) * this.R, dy = (gy - this._lastDir.y) * this.R, dz = (gz - this._lastDir.z) * this.R;
        moved = (dx * dx + dy * dy + dz * dz) > 30 * 30;
      }
      if (!moved) return;
      const b = { gx, gy, gz };
      b.gen = this._scanGen(gx, gy, gz);
      this._build = b;
      this.pending = true;
    }
    const b = this._build;
    const t0 = performance.now();
    let r = b.gen.next();
    while (!r.done && performance.now() - t0 < 2) r = b.gen.next();
    this.lastMs = performance.now() - t0;
    if (r.done) {
      this._build = null;
      this.pending = false;
      this._lastDir.set(b.gx, b.gy, b.gz); this._hasLast = true;
      this._commit(r.value);
    }
  }

  *_scanGen(gx, gy, gz) {
    const R = this.R, cache = this.cache, fuv = dirToFace(gx, gy, gz, this._tmpF);
    const iC = Math.floor((fuv.u + 1) * 0.5 * N), jC = Math.floor((fuv.v + 1) * 0.5 * N);
    const nR = Math.ceil(SR / CELL_M) + 1;
    const cosIn = Math.cos((SR + CELL_M) / R);
    const out = [];
    let iters = 0;
    for (let ring = 0; ring <= nR; ring++) {
      for (let dj = -ring; dj <= ring; dj++) {
        const j = jC + dj;
        if (j < 0 || j >= N) continue;
        const edgeJ = (dj === -ring || dj === ring);
        for (let di = -ring; di <= ring; di++) {
          if (!edgeJ && di !== -ring && di !== ring) continue;
          const i = iC + di;
          if (i < 0 || i >= N) continue;
          if ((++iters & 255) === 0) yield out;
          const u0 = ((i + 0.5) / N) * 2 - 1, v0 = ((j + 0.5) / N) * 2 - 1;
          const d = faceUVToDir(fuv.face, u0, v0, this._d2);
          // 径向限制 (圆内)
          if (d.x * gx + d.y * gy + d.z * gz < cosIn) continue;
          const key = (fuv.face * N + i) * N + j;
          let cell = cache.get(key);
          if (cell === undefined) {
            cell = this._makeCell(fuv.face, i, j);
            cache.set(key, cell);
          }
          if (cell.k) out.push(cell);
        }
      }
    }
    if (cache.size > 260000) cache.clear();
    return out;
  }

  _commit(list) {
    const cnt = [0, 0, 0];
    const meshes = this.meshes;
    for (let q = 0; q < list.length; q++) {
      const c = list[q], k = c.kind;
      const idx = cnt[k];
      if (idx >= CAP) continue;
      cnt[k] = idx + 1;
      const im = meshes[k];
      const U = this._U.set(c.x, c.y, c.z);
      const Nv = this._Nv.set(-c.x * c.y, 1 - c.y * c.y, -c.z * c.y);
      if (Nv.lengthSq() < 1e-10) Nv.set(0, 0, 1); else Nv.normalize();
      const E = this._E.crossVectors(Nv, U).normalize();
      const nN = this._nN.copy(Nv).negate();
      this._mB.makeBasis(E, U, nN);
      this._qB.setFromRotationMatrix(this._mB);
      const s = c.sc;
      this._vP.copy(U).multiplyScalar(this.R + c.h - 0.10 * s);
      this._qY.setFromAxisAngle(this._yAxis, c.rot);
      this._qT.multiplyQuaternions(this._qB, this._qY);
      this._vS.set(s, s * c.sy, s);
      this._m4.compose(this._vP, this._qT, this._vS);
      im.instanceMatrix.array.set(this._m4.elements, idx * 16);
      const ca = im.instanceColor.array, t = c.tint;
      ca[idx * 3] = t[0]; ca[idx * 3 + 1] = t[1]; ca[idx * 3 + 2] = t[2];
    }
    for (let k = 0; k < 3; k++) {
      const im = meshes[k];
      im.count = cnt[k];
      if (cnt[k] > 0) { im.instanceMatrix.needsUpdate = true; im.instanceColor.needsUpdate = true; }
    }
    this.counts = cnt;
    this.total = cnt[0] + cnt[1] + cnt[2];
  }
}
