// 山海界 · 近景森林与地表散布 (M5)
// 实例化树木 (针叶 / 阔叶 / 灌丛) 与少量岩石, 锚定在立方球面网格上 (世界固定格子, 不随相机漂移):
//   · 每个格子由立方映射 (face, i, j) 决定, 用整数哈希决定有无 / 树种 / 大小 / 朝向 / 色调
//   · 群系 (world.sample) 决定"林斑"概率: 10 格为一块 (≈670 m), 块内密集成林、块外稀疏 → 成片有边界的森林
//   · 机场跑道矩形与进近区不生成; 水面 / 沙滩 / 雪线以上不生成
//   · 相机移动超过 ~18 m 才重排; 新格子采样分摊到多帧 (每帧 6 ms 预算), 避免卡顿
import * as THREE from 'three';

const DEG = Math.PI / 180;
const R2 = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const N = 150000;                    // 每面格数: 面弧长 (π/2·R)=10004 km / N ≈ 66.7 m
const CELL_M = (Math.PI / 2 * 6371000) / N;
const RADIUS_M = 3200;               // 内圈树木散布半径 (全密度)
const BLOCK = 8;                     // 林斑块边长 (格) ≈ 533 m
const CAP = 42000;                   // M40: 32k→42k (内圈 3×3 子树位加密后仍留余量; 满员丢树会随相机移动闪烁)
// M9 三圈 LOD: 内圈 3.2 km 全密度; 中圈 6.8 km 隔格取点 (树放大 1.55x); 外圈 8.6 km 隔 4 格 (2.25x)
// M23: 外圈 11→8.6 km —— 8 km 外树已不足 1–2 像素, 只在地平线附近闪烁成黑点; 更远处林色由地形着色器 (woodC) 表达,
// 森林仍从近景连续铺到地平线, 同时省掉一批远景三角形与 band 边界换摆时的"黑点跳动"
// M40: 内圈 3×3 子树位 (22 m 间距 → 成片密林), 中圈逐格 (67 m, 1.35×), 外圈隔格 (133 m, 1.75×)
const BANDS = [
  { r: 3200, st: 1, k: 1.0, sc: 1.0, sub: 3 },
  { r: 5600, st: 1, k: 0.80, sc: 1.35, sub: 1 },
  { r: 7800, st: 2, k: 0.60, sc: 1.75, sub: 1 },
];

// 立方映射: 方向 ↔ (face ∈ 0..5, u,v ∈ [-1,1])
function dirToFace(x, y, z, out) {
  const ax = Math.abs(x), ay = Math.abs(y), az = Math.abs(z);
  if (ax >= ay && ax >= az) {
    out.face = x > 0 ? 0 : 1;
    out.u = (x > 0 ? -z : z) / ax; out.v = y / ax;
  } else if (ay >= az) {
    out.face = y > 0 ? 2 : 3;
    out.u = x / ay; out.v = (y > 0 ? -z : z) / ay;
  } else {
    out.face = z > 0 ? 4 : 5;
    out.u = (z > 0 ? x : -x) / az; out.v = y / az;
  }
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

// 群系 → 林木许可 (0 无树 .. 1 茂密); 实际密度再乘以林斑噪声 wood (与地形着色器的林斑同源, 林下地面与三维树对齐)
const BIOME_K = {
  rainforest: 1.0, forest: 1.0, taiga: 0.95, grass: 0.8, meadow: 0.72,
  shrub: 0.62, savanna: 0.55, tundra: 0.35, desert: 0.10, beach: 0.12,
  rock: 0.16, snow: 0.0, ice: 0.0, freshwater: 0.0,
};

const sstep = (a, b, x) => { const t2 = clamp((x - a) / (b - a), 0, 1); return t2 * t2 * (3 - 2 * t2); };

// ---- 与 planetview 地形片元着色器 twForest 完全同一公式的林斑场 (6 个平面波叠加, 解析且平滑) ----
// 地表被着色成深色林斑 (wood→1) 的地方树才成林; 开阔草地/草原只有稀疏孤树 → 林下地面与三维树对齐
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

function srgbLin(c) { return [Math.pow(c[0], 2.2), Math.pow(c[1], 2.2), Math.pow(c[2], 2.2)]; }

// 把若干基础几何 (圆锥/圆柱/二十面体) 烘焙成一份带顶点色的非索引几何
function buildTreeGeo(parts) {
  let total = 0;
  const baked = [];
  const m = new THREE.Matrix4(), nm = new THREE.Matrix3(), v = new THREE.Vector3();
  for (const pt of parts) {
    const g = pt.geo.index ? pt.geo.toNonIndexed() : pt.geo;
    const pos = g.attributes.position.array, nor = g.attributes.normal.array;
    const n = pos.length / 3;
    m.compose(pt.pos || new THREE.Vector3(), pt.quat || new THREE.Quaternion(), pt.scale || new THREE.Vector3(1, 1, 1));
    nm.getNormalMatrix(m);
    const col = srgbLin(pt.color);
    const P = new Float32Array(n * 3), Nn = new Float32Array(n * 3), C = new Float32Array(n * 3);
    // M40: 树冠平滑法线 —— 多面体 (二十面体) 默认是逐面法线 → 近看是"多面体水晶球"; 用"球心 → 顶点"径向法线
    // 重新定义后, 同一份低面数几何在光照下呈圆润的团状树冠 (低模风格化, 又不像塑料宝石)
    const ctr = pt.smooth ? (pt.pos || ZERO_V).clone() : null;
    for (let i = 0; i < n; i++) {
      v.set(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]).applyMatrix4(m);
      P[i * 3] = v.x; P[i * 3 + 1] = v.y; P[i * 3 + 2] = v.z;
      if (pt.smooth) {
        // 径向法线 + 轻微向上偏 (树冠顶部更亮, 底部更暗 → 体积感)
        v.x -= ctr.x; v.y -= ctr.y; v.z -= ctr.z;
        v.normalize();
        v.y += 0.22; v.normalize();
      } else {
        v.set(nor[i * 3], nor[i * 3 + 1], nor[i * 3 + 2]).applyMatrix3(nm).normalize();
      }
      Nn[i * 3] = v.x; Nn[i * 3 + 1] = v.y; Nn[i * 3 + 2] = v.z;
      C[i * 3] = col[0]; C[i * 3 + 1] = col[1]; C[i * 3 + 2] = col[2];
    }
    baked.push({ P, Nn, C, n });
    total += n;
    if (g !== pt.geo) g.dispose();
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
const ZERO_V = new THREE.Vector3(0, 0, 0);

function makeGeos() {
  // 针叶 (云杉): 树干 + 四层锥形树冠, 基高约 7.6 m; M40: 5→6 段锥 + 四层 → 轮廓更修长自然, 不再像三棱伞
  const conifer = buildTreeGeo([
    { geo: new THREE.CylinderGeometry(0.15, 0.28, 2.1, 5, 1, true), pos: V3(0, 1.05, 0), color: [0.24, 0.18, 0.13] },
    { geo: new THREE.ConeGeometry(1.72, 2.7, 6, 1, true), pos: V3(0, 3.05, 0), color: [0.22, 0.30, 0.21] },
    { geo: new THREE.ConeGeometry(1.38, 2.5, 6, 1, true), pos: V3(0, 4.45, 0), color: [0.24, 0.32, 0.22] },
    { geo: new THREE.ConeGeometry(1.00, 2.2, 6, 1, true), pos: V3(0, 5.80, 0), color: [0.26, 0.34, 0.24] },
    { geo: new THREE.ConeGeometry(0.60, 1.9, 6, 1, true), pos: V3(0, 7.05, 0), color: [0.28, 0.36, 0.25] },
  ]);
  // 阔叶: 树干 + 双团树冠 (M40: 主冠 + 偏上的副冠, 平滑法线 → 圆润饱满的阔叶树, 不再是单颗多面体球)
  const broadleaf = buildTreeGeo([
    { geo: new THREE.CylinderGeometry(0.20, 0.34, 2.6, 5, 1, true), pos: V3(0, 1.3, 0), color: [0.27, 0.20, 0.14] },
    { geo: new THREE.IcosahedronGeometry(1.95, 0), pos: V3(0.12, 3.85, 0.06), scale: V3(1.18, 0.84, 1.10), color: [0.27, 0.35, 0.21], smooth: true },
    { geo: new THREE.IcosahedronGeometry(1.35, 0), pos: V3(-0.42, 4.95, -0.20), scale: V3(1.05, 0.86, 1.0), color: [0.30, 0.37, 0.23], smooth: true },
  ]);
  // 灌丛
  const bush = buildTreeGeo([
    { geo: new THREE.IcosahedronGeometry(0.98, 0), pos: V3(0, 0.42, 0), scale: V3(1.18, 0.72, 1.18), color: [0.33, 0.40, 0.24], smooth: true },
  ]);
  // 岩石 (保持多面体硬边)
  const rock = buildTreeGeo([
    { geo: new THREE.DodecahedronGeometry(0.85, 0), pos: V3(0, 0.25, 0), scale: V3(1.15, 0.78, 0.92), color: [0.44, 0.42, 0.38] },
  ]);
  return [conifer, broadleaf, bush, rock];
}

const KIND_H = [1.0, 0.92, 1.0, 1.0]; // 缩放基准 (几何已有基础尺寸)

export class Forest {
  constructor(world, scene) {
    this.world = world;
    this.R = world.radiusKm * 1000;
    this.group = new THREE.Group();
    this.group.name = 'forest';
    scene.add(this.group);
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.meshes = [];
    this.bufs = [];
    const geos = makeGeos();
    for (let k = 0; k < geos.length; k++) {
      const im = new THREE.InstancedMesh(geos[k], mat, CAP);
      im.count = 0;
      im.frustumCulled = false;
      im.matrixAutoUpdate = false;
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.setColorAt(0, new THREE.Color(1, 1, 1));
      im.instanceColor.setUsage(THREE.DynamicDrawUsage);
      this.group.add(im);
      this.meshes.push(im);
      this.bufs.push(new Float32Array(CAP * 16));
      this.bufs[k].fill(0);
      this._colArr = this._colArr || [];
      this._colArr.push(new Float32Array(CAP * 3));
    }
    this.cache = new Map();
    // M20g 增量槽位架构: 树槽位常驻实例缓冲, 相机移动时只增删变化的格子 (GE 式瓦片缓存思路)
    //   active: key -> { bi, face, i, j, slots:[{k,idx}...] }   当前在渲染范围内的格子
    //   used[k] / owner[k]: 每种实例的占用数与槽位归属 (swap-remove 保持前缀紧凑)
    //   不再有"全量重建→整体换装": 任何格子的树写入即生效, 永不整片消失
    this.active = new Map();
    this.used = [0, 0, 0, 0];
    this.owner = [[], [], [], []];
    this._dirty = [false, false, false, false];
    this._dirtyRange = [0, 1, 2, 3].map(() => ({ min: 0x7fffffff, max: -1 }));
    this._lastDir = new THREE.Vector3(1, 0, 0);
    this._hasLast = false;
    this._tRebuild = 0;
    this.counts = [0, 0, 0, 0];
    this.pending = false;
    this._initPads();
    this._tmpF = { face: 0, u: 0, v: 0 };
    this._tmpD = { x: 0, y: 0, z: 0 };
    this._tmpD2 = { x: 0, y: 0, z: 0 };
    this._E = new THREE.Vector3(); this._Nv = new THREE.Vector3(); this._U = new THREE.Vector3(); this._nN = new THREE.Vector3();
    this._mB = new THREE.Matrix4(); this._qB = new THREE.Quaternion(); this._qY = new THREE.Quaternion(); this._qT = new THREE.Quaternion();
    this._m4 = new THREE.Matrix4(); this._vP = new THREE.Vector3(); this._vS = new THREE.Vector3();
    this._c = new THREE.Color();
    this._yAxis = new THREE.Vector3(0, 1, 0);
    this.bands = BANDS;
    this.lastUpdateMs = 0;
  }

  _initPads() {
    this.pads = [];
    for (const p of this.world.pads || []) {
      if (p.air) {
        this.pads.push({ cx: p.cx, cy: p.cy, cz: p.cz, fx: p.fx, fy: p.fy, fz: p.fz, sx: p.sx, sy: p.sy, sz: p.sz,
          halfL: p.halfL + 55, halfW: p.halfW + 42, h: p.h });
      }
    }
  }

  // 计算单个格子的内容 (缓存): {kind:0 无树 | 1 有林, x,y,z, h, dens, wood, biome, temp, sc, rot, tint, hj1, hj2}
  // M13: 密度 (dens) 与树种判定移到放置阶段: 内圈每格再细分 2×2 个子位 (约 33 m 间距) → 成片密林而非孤立散树
  _makeCell(face, i, j) {
    const u0 = ((i + 0.5) / N) * 2 - 1, v0 = ((j + 0.5) / N) * 2 - 1;
    // 对跑道矩形: 用未抖动的格心判断 (整格剔除, 避免树长在跑道上)
    const R = this.R;
    const d0 = faceUVToDir(face, u0, v0, this._tmpD);
    const padR2 = (7000 / R) * (7000 / R);
    for (let q = 0; q < this.pads.length; q++) {
      const p = this.pads[q];
      const dx = d0.x - p.cx, dy = d0.y - p.cy, dz = d0.z - p.cz;
      if (dx * dx + dy * dy + dz * dz > padR2) continue;
      const along = (dx * p.fx + dy * p.fy + dz * p.fz) * R;
      const side = (dx * p.sx + dy * p.sy + dz * p.sz) * R;
      if (Math.abs(along) < p.halfL && Math.abs(side) < p.halfW) return { kind: 0 };
    }
    // 格内抖动: 在立方坐标里偏移 (约 ±0.42 格)
    const hj1 = hash3(i, j, face * 31 + 53), hj2 = hash3(i, j, face * 31 + 59);
    const ju = u0 + (hj1 - 0.5) * (1.7 / N), jv = v0 + (hj2 - 0.5) * (1.7 / N);
    const d = faceUVToDir(face, ju, jv, this._tmpD2);
    const lat = Math.asin(clamp(d.y, -1, 1)) * R2, lon = Math.atan2(d.x, d.z) * R2;
    const s = this.world.sample(lat, lon);
    const biome = s.biome, land = s.land, h0 = s.h, temp = s.temp;
    if (!land || h0 < 1.2) return { kind: 0 };
    const bk = BIOME_K[biome];
    if (!(bk > 0)) return { kind: 0 };
    // 与地形片元着色器同一林斑场: 地表越"林" (wood→1) 树越密; 开阔地只有稀疏孤树, 林斑内成林
    const wx = d.x * (R + h0), wy = d.y * (R + h0), wz = d.z * (R + h0);
    const wood = twForest(wx, wy, wz);
    // M13d: 林木许可改为强阈值 (林斑内密集成林, 林缘外只剩极稀疏孤树), 与地表林下深色斑块 (woodC) 对齐 → 不再满屏均匀散树
    // M21a: 阈值 0.50-0.68 → 0.46-0.64, 林斑覆盖与密度适度提升 (缓解"地面空旷无物")
    // M41: 奇观林地 (sample.fert=1) 保底密林 → 峰林四周与峰顶真正长满树
    const dens = Math.max(bk * (0.030 + 0.97 * smoothstep(0.46, 0.64, wood)), (s.fert || 0) * bk * (0.30 + 0.64 * wood));
    return { kind: 1, x: d.x, y: d.y, z: d.z, h: h0, dens, wood, biome, temp, hj1, hj2 };
  }

  // 树种: 冷/高 → 针叶; 岩石/雪线附近只留岩石
  _pickKind(biome, temp, h0, wood, r1, r2, r3, r4) {
    if (biome === 'rock' || biome === 'snow' || h0 > 2700) return 4;
    if (r4 < 0.06 + (biome === 'grass' || biome === 'meadow' || biome === 'savanna' ? 0.10 : 0)) return 3;
    if (temp < 6.5 || biome === 'taiga' || biome === 'tundra') return wood > 0.5 ? (r1 < 0.72 ? 1 : (r2 < 0.8 ? 2 : 3)) : (r1 < 0.5 ? 1 : (r2 < 0.4 ? 2 : 3));
    return r3 < (0.34 + 0.30 * wood) ? 2 : (r1 < 0.88 ? 1 : 3);
  }

  // M20g: 增量槽位架构 — 把 GE 式流送思路用到树上。
  // 旧模型是"全量扫描 → 一次性换装": 慢机器上协程跨多帧, 提交时树带锚定在旧相机位置 → 前方整片无树,
  // 且换装瞬间旧树整体消失 (用户报告"有树忽然抖一下就没了变平原"的根因)。
  // 新模型: 树槽位常驻实例缓冲, 相机移动只增删变化的格子; 写入即生效 (无换装屏障);
  // 已就位格子 (rec.bi 相同) 零开销跳过; band 归属变化或超范围的格子才释放重摆 → 树永不整片消失。
  update(camera, mode, force = false) {
    const fly = mode === 'fly';
    if (!fly) { if (this.group.visible) this.group.visible = false; this._build = null; return; }
    const camPos = camera.position, cd = camPos.length();
    const alt = cd - this.R;
    if (alt > 5200) { if (this.group.visible) this.group.visible = false; this._build = null; return; }
    if (!this.group.visible) this.group.visible = true;

    const inv = 1 / cd;
    const gx = camPos.x * inv, gy = camPos.y * inv, gz = camPos.z * inv;
    const now = performance.now();
    if (force) { this._resetAll(); this._lastDir.set(gx, gy, gz); this._hasLast = true; }
    // 漂移中止: 相机离开扫描锚点 >64 m (传送/长时间未完成的旧扫描) → 立即放弃协程。
    // 已写入槽位保留 (写入即生效), 新扫描从当前位置重开 — 消除"扫描锚定旧位置"造成的
    // 新位置树延迟出现 + 旧位置树被整体驱逐 (一次性的树数腰斩)。
    let drifted = false;
    if (this._build) {
      const ddx = (gx - this._build.gx) * this.R, ddy = (gy - this._build.gy) * this.R, ddz = (gz - this._build.gz) * this.R;
      drifted = (ddx * ddx + ddy * ddy + ddz * ddz) > 64 * 64;
      if (drifted) this._build = null;
    }
    if (!this._build) {
      let moved = drifted || force;
      if (!moved && this._hasLast) {
        const ddx = (gx - this._lastDir.x) * this.R, ddy = (gy - this._lastDir.y) * this.R, ddz = (gz - this._lastDir.z) * this.R;
        moved = (ddx * ddx + ddy * ddy + ddz * ddz) > 24 * 24;
      }
      // 未移动: 增量架构下树槽位常驻, 每帧零开销 (旧版每 650 ms 空转重建一次)
      if (!moved) return;
      const b = { gx, gy, gz };
      b.gen = this._scanGen(gx, gy, gz);
      this._build = b;
      this._tRebuild = now;
      this.pending = true;
    }
    // 分帧推进扫描协程 (每帧 ≤3 ms, 主线程占用有上界)
    const b = this._build;
    const t0 = performance.now();
    let r = b.gen.next();
    while (!r.done && performance.now() - t0 < 3) r = b.gen.next();
    this.lastUpdateMs = performance.now() - t0;
    if (r.done) {
      this._build = null;
      this._lastDir.set(b.gx, b.gy, b.gz); this._hasLast = true;
      this._tRebuild = now;
      this.pending = false;
      if (this.cache.size > 340000) this.cache.clear();
    }
    // 写入即生效: 本帧有增删的实例种, 立刻更新 count 并只上传变化区间 (r160 addUpdateRange)
    this._flush();
  }

  _touch(k, idx) {
    this._dirty[k] = true;
    const rng = this._dirtyRange[k];
    if (idx < rng.min) rng.min = idx;
    if (idx > rng.max) rng.max = idx;
  }

  _flush() {
    for (let k = 0; k < 4; k++) {
      if (!this._dirty[k]) continue;
      this._dirty[k] = false;
      const im = this.meshes[k], n = this.used[k];
      im.count = n;
      const rng = this._dirtyRange[k];
      if (rng.min <= rng.max && n > 0) {
        const mA = im.instanceMatrix, cA = im.instanceColor;
        mA.needsUpdate = true; cA.needsUpdate = true;
        if (mA.addUpdateRange) {
          mA.clearUpdateRanges();
          mA.addUpdateRange(rng.min * 16, (rng.max - rng.min + 1) * 16);
          cA.clearUpdateRanges();
          cA.addUpdateRange(rng.min * 3, (rng.max - rng.min + 1) * 3);
        }
      }
      rng.min = 0x7fffffff; rng.max = -1;
    }
    this.counts = this.used.slice();
  }

  // 传送/画质切换等强制场景: 全部清零重扫 (仅此处允许清空)
  _resetAll() {
    this._build = null;
    this.active.clear();
    this.used = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) {
      this.owner[k].length = 0;
      this.meshes[k].count = 0;
      this._touch(k, 0);
    }
    this.counts = [0, 0, 0, 0];
  }

  // 删除一个槽位: swap-remove (末槽挪到空位, 同步更新 owner 与归属格子的 slot.idx), 保持前缀紧凑
  _removeSlot(k, slot) {
    const last = this.used[k] - 1, idx = slot.idx;
    const im = this.meshes[k];
    if (idx !== last) {
      im.instanceMatrix.array.copyWithin(idx * 16, last * 16, last * 16 + 16);
      im.instanceColor.array.copyWithin(idx * 3, last * 3, last * 3 + 3);
      const moved = this.owner[k][last];
      this.owner[k][idx] = moved;
      moved.idx = idx;
    }
    this.owner[k][last] = undefined;
    this.used[k] = last;
    this._touch(k, idx);
  }

  _freeCell(key, rec) {
    const slots = rec.slots;
    for (let q = 0; q < slots.length; q++) this._removeSlot(slots[q].k, slots[q]);
    this.active.delete(key);
  }

  // 扫描协程: ① 驱逐超范围格子 ② 三圈 band 环扫描, 只处理"新格子 / 换 band 格子"。
  // 环扫描从近到远 → 近处树先就位, 远处树随后几帧补齐 (写入即生效, 无整体换装)。
  *_scanGen(gx, gy, gz) {
    const R = this.R, cache = this.cache, bands = this.bands;
    const fuv = dirToFace(gx, gy, gz, this._tmpF);
    const i0 = Math.floor((fuv.u + 1) * 0.5 * N), j0 = Math.floor((fuv.v + 1) * 0.5 * N);
    const dir = { x: 0, y: 0, z: 0 };
    let iters = 0;
    const E = this._E, Nv = this._Nv, U = this._U, nN = this._nN;
    const mB = this._mB, qB = this._qB, qY = this._qY, qT = this._qT, m4 = this._m4, vP = this._vP, vS = this._vS, yAxis = this._yAxis;
    let sampled = 0, placed = 0;
    // 格心基向量 (同一格的子树共用: 33 m 的格内偏移对朝向影响 < 1e-5 rad)
    const setCell = (dx, dy, dz) => {
      U.set(dx, dy, dz);
      Nv.set(-dx * dy, 1 - dy * dy, -dz * dy);
      if (Nv.lengthSq() < 1e-10) Nv.set(0, 0, 1); else Nv.normalize();
      E.crossVectors(Nv, U).normalize();
      nN.copy(Nv).negate();
      mB.makeBasis(E, U, nN);
      qB.setFromRotationMatrix(mB);
    };
    // 放一棵树: 直接写入实例缓冲的空闲槽位 (写入即生效), 并登记到归属格子的 slots
    const place = (rec, du, dv, h, kind, sc, rot, tint, hj1, hj2, bandSc) => {
      const k = kind - 1;
      if (k < 0 || this.used[k] >= CAP) return;
      const s = (kind === 3 ? 1.0 + sc * 0.9 : 1.12 + sc * 1.95) * (kind === 4 ? (0.8 + sc * 0.9) : 1) * bandSc;
      vP.copy(U).multiplyScalar(R + h - 0.35 * s);
      if (du !== 0 || dv !== 0) { vP.addScaledVector(E, du); vP.addScaledVector(Nv, dv); }
      qY.setFromAxisAngle(yAxis, rot);
      qT.multiplyQuaternions(qB, qY);
      vS.set(s, s * (0.9 + 0.25 * hj1), s);
      m4.compose(vP, qT, vS);
      const idx = this.used[k]++;
      const im = this.meshes[k];
      im.instanceMatrix.array.set(m4.elements, idx * 16);
      // M40 树色: 冷深绿 ↔ 暖黄绿 连续变化 + 成片秋色 (位置相位决定哪片林带泛金/橙红)
      const t = 0.70 + 0.34 * tint;
      const warmT = hj2;
      let cr = t * (0.92 + 0.20 * warmT + 0.04 * hj1);
      let cg = t * (0.98 + 0.03 * warmT);
      let cb = t * (1.04 - 0.14 * warmT + 0.04 * (1.0 - hj1));
      if (k === 1) {
        const ph = Math.sin(U.x * 0.0019 + U.z * 0.0013 + 0.7) * 0.5 + 0.5;
        const aut = (ph * 0.62 + hj1 * 0.38 - 0.60) * 4.0;
        if (aut > 0) { const a = Math.min(1, aut); cr *= 1 + 0.42 * a; cg *= 1 - 0.04 * a; cb *= 1 - 0.34 * a; }
      }
      const cA = im.instanceColor.array, c3 = idx * 3;
      cA[c3] = cr; cA[c3 + 1] = cg; cA[c3 + 2] = cb;
      const slot = { k, idx };
      this.owner[k][idx] = slot;
      rec.slots.push(slot);
      this._touch(k, idx);
    };

    // ① 驱逐: 距相机超过外圈半径 + 余量的格子释放, 腾出槽位给近处
    const cosOut = Math.cos((bands[bands.length - 1].r + CELL_M * 4) / R);
    let it = 0;
    for (const [key, rec] of this.active) {
      const u0 = ((rec.i + 0.5) / N) * 2 - 1, v0 = ((rec.j + 0.5) / N) * 2 - 1;
      const d = faceUVToDir(rec.face, u0, v0, this._tmpD2);
      if (d.x * gx + d.y * gy + d.z * gz < cosOut) this._freeCell(key, rec);
      if ((++it & 255) === 0) yield;
    }

    // ② 三圈 band 环扫描; band 区间 [cos(r_b+CELL), cos(r_{b-1}+CELL)) 严格不相交
    //   (M20g 修复: 旧版 angPrev=r_{b-1}-CELL 造成 3133-3267 m 重叠环, 边界格子 band 归属抖动)
    for (let bi = 0; bi < bands.length; bi++) {
      const band = bands[bi], st = band.st;
      const angC = Math.cos((band.r + CELL_M) / R);
      const angPrev = bi > 0 ? Math.cos((bands[bi - 1].r + CELL_M) / R) : 2.0;
      const nR = Math.ceil(band.r / CELL_M / st) + 1;
      const iC = Math.floor(i0 / st) * st, jC = Math.floor(j0 / st) * st;
      const sub = band.sub || 1; // M40: 内圈每格 3×3 子树位 (22 m 间距)
      for (let ring = 0; ring <= nR; ring++) {
        for (let dj = -ring; dj <= ring; dj++) {
          const j = jC + dj * st;
          if (j < 0 || j >= N) continue;
          const edgeJ = (dj === -ring || dj === ring);
          for (let di = -ring; di <= ring; di++) {
            if (!edgeJ && di !== -ring && di !== ring) continue;
            const i = iC + di * st;
            if (i < 0 || i >= N) continue;
            const u0 = ((i + 0.5) / N) * 2 - 1, v0 = ((j + 0.5) / N) * 2 - 1;
            // 周期性让出与 continue 路径无关: 环扫描会空转经过数万格, 不让出会把单次 resume 拉到 30+ ms
            if ((++iters & 511) === 0) yield;
            faceUVToDir(fuv.face, u0, v0, dir);
            const dt = dir.x * gx + dir.y * gy + dir.z * gz;
            if (dt < angC || dt >= angPrev) continue;
            // 外圈按比例抽稀 (稳定哈希 → 同一格永远同样取舍, 不随相机闪烁)
            if (band.k < 0.999 && hash3(i, j, fuv.face * 31 + 71) > band.k) continue;
            const key = (fuv.face * N + i) * N + j;
            const old = this.active.get(key);
            if (old && old.bi === bi) continue;   // 已就位: 零开销跳过 (增量核心)
            if (old) this._freeCell(key, old);    // band 归属变化: 释放后按新 band 重摆
            let cell = cache.get(key);
            if (cell === undefined) {
              cell = this._makeCell(fuv.face, i, j);
              cache.set(key, cell);
              // 采样是最贵的一步: 每 16 格让出一次, 单次 resume ≤ ~2.5 ms
              if ((++sampled & 15) === 0) yield;
            }
            if (!cell.kind) continue;
            const rec = { bi, face: fuv.face, i, j, slots: [] };
            this.active.set(key, rec);
            if (sub > 1) {
              // 内圈: sub×sub 子树位 (M40: 3×3 → 22 m 间距), 各自独立哈希决定有无/树种/大小/朝向
              for (let q = 0; q < sub * sub; q++) {
                const qx = q % sub, qy = (q / sub) | 0;
                const si = i * sub + qx, sj = j * sub + qy;
                const h0 = hash3(si, sj, fuv.face * 31 + 83);
                if (h0 >= cell.dens) continue;
                setCell(cell.x, cell.y, cell.z);
                const h1 = hash3(si, sj, fuv.face * 31 + 89), h2 = hash3(si, sj, fuv.face * 31 + 97), h3 = hash3(si, sj, fuv.face * 31 + 101), h4 = hash3(si, sj, fuv.face * 31 + 103);
                const du = (((qx + 0.5) / sub - 0.5) + (h1 - 0.5) * 0.55 / sub) * CELL_M;
                const dv = (((qy + 0.5) / sub - 0.5) + (h2 - 0.5) * 0.55 / sub) * CELL_M;
                const kind = this._pickKind(cell.biome, cell.temp, cell.h, cell.wood, h1, h2, h3, h4);
                place(rec, du, dv, cell.h, kind, h3, h4 * 6.2832, h2, h1, h3, 1.0);
              }
            } else {
              const h0 = hash3(i, j, fuv.face * 31 + 11);
              if (h0 >= cell.dens) continue;
              const r1 = hash3(i, j, fuv.face * 31 + 23), r2 = hash3(i, j, fuv.face * 31 + 29), r3 = hash3(i, j, fuv.face * 31 + 37), r4 = hash3(i, j, fuv.face * 31 + 41);
              const kind = this._pickKind(cell.biome, cell.temp, cell.h, cell.wood, r1, r2, r3, r4);
              setCell(cell.x, cell.y, cell.z);
              place(rec, 0, 0, cell.h, kind, r2, r1 * 6.2832, r3, cell.hj1, cell.hj2, band.sc);
            }
            if ((++placed & 255) === 0) yield;
          }
        }
      }
    }
  }
}
