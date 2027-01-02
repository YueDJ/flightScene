// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';
import { hash2, clamp } from './noise.js';

/* ============================================================
   实体体积树 (替代 2D 交叉广告牌树)
   - 本地坐标: y ∈ [0, 2], 根部原点 (0,0,0), 配合 r.sy = hgt/2 精确缩放
   - 顶点色直接存线性反照率 (树皮棕 / 多层叶绿素色阶 / 雪被白), instanceColor 仅作明度微调
   - 自定义法线 (团簇球法线 + 外倾法线混合) + 世界空间叶簇噪声着色 → 近看有叶簇肌理, 远看体积圆润
   ============================================================ */

function buildBuffers() {
  return { pos: [], nor: [], col: [], idx: [] };
}

function pushVert(b, px, py, pz, nx, ny, nz, cr, cg, cb) {
  const il = 1 / (Math.hypot(nx, ny, nz) || 1);
  b.pos.push(px, py, pz);
  b.nor.push(nx * il, ny * il, nz * il);
  b.col.push(cr, cg, cb);
  return b.pos.length / 3 - 1;
}

function pushTri(b, a, c, d) { b.idx.push(a, c, d); }

// 锥形树干/枝条 (沿 p0→p1 线段, 底部半径 r0, 顶部半径 r1, 可给沿高度色带)
function addLimb(b, x0, y0, z0, x1, y1, z1, r0, r1, sides, colFn) {
  const dx = x1 - x0, dy = y1 - y0, dz = z1 - z0;
  const len = Math.hypot(dx, dy, dz) || 1e-4;
  const ux = dx / len, uy = dy / len, uz = dz / len;
  // 选一个不与轴平行的参考向量构造正交基
  let rx = 1, ry = 0, rz = 0;
  if (Math.abs(ux) > 0.9) { rx = 0; ry = 0; rz = 1; }
  let ex = uy * rz - uz * ry, ey = uz * rx - ux * rz, ez = ux * ry - uy * rx;
  const el = 1 / (Math.hypot(ex, ey, ez) || 1); ex *= el; ey *= el; ez *= el;
  const fx = uy * ez - uz * ey, fy = uz * ex - ux * ez, fz = ux * ey - uy * ex;
  const ringB = [], ringT = [];
  for (let s = 0; s < sides; s++) {
    const a = (s / sides) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    const nx = ex * ca + fx * sa, ny = ey * ca + fy * sa, nz = ez * ca + fz * sa;
    const cb0 = colFn(0, s);
    const cb1 = colFn(1, s);
    ringB.push(pushVert(b, x0 + nx * r0, y0 + ny * r0, z0 + nz * r0, nx, ny, nz, cb0[0], cb0[1], cb0[2]));
    ringT.push(pushVert(b, x1 + nx * r1, y1 + ny * r1, z1 + nz * r1, nx, ny, nz, cb1[0], cb1[1], cb1[2]));
  }
  for (let s = 0; s < sides; s++) {
    const s2 = (s + 1) % sides;
    pushTri(b, ringB[s], ringB[s2], ringT[s2]);
    pushTri(b, ringB[s], ringT[s2], ringT[s]);
  }
}

/* ---------------- 针叶树 (云杉 / 落叶松 / 雪松) ---------------- */
function makeConiferV3(o) {
  const b = buildBuffers();
  const bark = o.snow ? [0.040, 0.028, 0.020] : [0.055, 0.036, 0.022];
  addLimb(b, 0, -0.03, 0, 0, 1.72, 0, 0.068, 0.022, 5, () => bark);

  const T = o.tiers || 7;
  const K = 8; // 每层 8 个外枝尖 + 8 个内凹口
  for (let i = 0; i < T; i++) {
    const t = i / (T - 1);
    const jitter = 0.90 + 0.20 * hash2(i, 3, o.seed);
    const rBase = o.rMax * Math.pow(1 - t * 0.86, o.taper || 1.05) * jitter;
    const yBot = o.yStart + Math.pow(t, 0.96) * (o.yTop - o.yStart);
    const tierH = (o.yTop - o.yStart) * (0.24 - t * 0.10) * (o.spread || 1);
    const yApex = yBot + tierH;
    const phase = hash2(i, 9, o.seed) * Math.PI * 2;

    const ring = [];
    for (let j = 0; j < K * 2; j++) {
      const isTip = (j & 1) === 0;
      const ang = phase + (j / (K * 2)) * Math.PI * 2 + (hash2(j, i, o.seed + 5) - 0.5) * 0.14;
      const rrJ = isTip ? (0.90 + 0.22 * hash2(j, i * 3, o.seed + 11)) : (0.50 + 0.10 * hash2(j, i, o.seed + 13));
      const rr = rBase * rrJ;
      const yj = isTip
        ? yBot - rBase * o.droop * rrJ * 0.22 + (hash2(j, i, o.seed + 17) - 0.5) * 0.025
        : yBot + tierH * 0.22;
      // 光照反照率: 内暗外亮、下深上浅, 雪版内上面积雪、外枝尖露深绿针叶
      const upFactor = 0.62 + 0.55 * t;
      const tipFactor = isTip ? 1.18 : 0.92;
      let cr = o.colDark[0] + (o.colLight[0] - o.colDark[0]) * clamp(t * 0.75 + (isTip ? 0.25 : 0.05), 0, 1);
      let cg = o.colDark[1] + (o.colLight[1] - o.colDark[1]) * clamp(t * 0.75 + (isTip ? 0.25 : 0.05), 0, 1);
      let cb = o.colDark[2] + (o.colLight[2] - o.colDark[2]) * clamp(t * 0.75 + (isTip ? 0.25 : 0.05), 0, 1);
      cr *= upFactor * tipFactor; cg *= upFactor * tipFactor; cb *= upFactor * tipFactor;
      if (o.snow) {
        const snowAmt = isTip ? 0.18 + 0.25 * hash2(j, i, o.seed + 21) : 0.88;
        cr = cr * (1 - snowAmt) + 0.80 * snowAmt;
        cg = cg * (1 - snowAmt) + 0.85 * snowAmt;
        cb = cb * (1 - snowAmt) + 0.92 * snowAmt;
      }
      const px = Math.cos(ang) * rr, pz = Math.sin(ang) * rr;
      // 法线: 外倾 + 向上混合 → 树冠饱满圆润又带棱
      const nx = Math.cos(ang) * 0.80, ny = 0.62 + (isTip ? -0.12 : 0.1), nz = Math.sin(ang) * 0.80;
      ring.push({ idx: pushVert(b, px, yj, pz, nx, ny, nz, cr, cg, cb), x: px, y: yj, z: pz });
    }
    // 顶点色: 雪版顶端积雪, 普通针叶顶端嫩绿
    let aCol = [o.colLight[0] * (1.05 + 0.2 * t), o.colLight[1] * (1.05 + 0.2 * t), o.colLight[2] * (1.05 + 0.2 * t)];
    if (o.snow) aCol = [0.86, 0.90, 0.96];
    const apexIdx = pushVert(b, 0, yApex, 0, 0, 1, 0, aCol[0], aCol[1], aCol[2]);
    const botCol = o.snow ? [o.colDark[0] * 0.8, o.colDark[1] * 0.8, o.colDark[2] * 0.8] : [o.colDark[0] * 0.55, o.colDark[1] * 0.55, o.colDark[2] * 0.55];
    const centerBot = pushVert(b, 0, yBot + tierH * 0.08, 0, 0, -1, 0, botCol[0], botCol[1], botCol[2]);
    const M = ring.length;
    for (let j = 0; j < M; j++) {
      const a = ring[j].idx, c = ring[(j + 1) % M].idx;
      pushTri(b, apexIdx, c, a);
      // 底面封口仅保留最底层: 上方各层完全被下层的锯齿枝轮遮挡, 省一半三角形且画面无损
      if (i === 0) pushTri(b, centerBot, a, c);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  g.setIndex(b.idx);
  g.computeBoundingSphere();
  return g;
}

/* ---------------- 阔叶树 / 白桦 (多叶团簇 + 分叉枝干) ---------------- */
function makeBroadleafV3(o) {
  const b = buildBuffers();
  const bark = o.birch ? [0.26, 0.25, 0.22] : [0.062, 0.042, 0.026];
  const barkDark = o.birch ? [0.052, 0.048, 0.042] : [0.040, 0.028, 0.018];
  const th = o.trunkH; // 本地 0..2 标尺下的主干顶高
  addLimb(b, 0, -0.03, 0, 0.02, th, 0, 0.058, 0.028, 5, (u, s) => {
    if (o.birch && u > 0.2 && (s + Math.round(u * 5)) % 3 === 0) return barkDark;
    return bark;
  });
  // 主枝伸入叶团
  const branches = o.birch ? 3 : 4;
  for (let k = 0; k < branches; k++) {
    const a = (k / branches) * Math.PI * 2 + hash2(k, 1, o.seed) * 0.6;
    const reach = o.crownR * (0.55 + 0.2 * hash2(k, 2, o.seed));
    addLimb(b, 0, th * 0.72, 0, Math.cos(a) * reach, th + (1.92 - th) * 0.35, Math.sin(a) * reach,
      0.026, 0.012, 3, () => bark);
  }

  // 7 个错落叶团 (顶部 1 + 中圈 4 + 下侧 2), 外轮廓半径受 crownR 精确控制
  const R = o.crownR;
  const blobs = [
    [0.0, 1.50, 0.0, R * 0.68, 0.98],
    [0.52 * R, 1.28, 0.10 * R, R * 0.52, 0.88],
    [-0.50 * R, 1.30, 0.16 * R, R * 0.53, 0.86],
    [0.08 * R, 1.26, 0.50 * R, R * 0.50, 0.84],
    [-0.12 * R, 1.30, -0.50 * R, R * 0.51, 0.88],
    [0.36 * R, 1.08, -0.30 * R, R * 0.42, 0.78],
    [-0.34 * R, 1.10, 0.34 * R, R * 0.42, 0.76],
  ];
  const src = new THREE.IcosahedronGeometry(1, 0);
  const sp = src.attributes.position, sidx = src.index;
  const vCount = sidx ? sidx.count : sp.count;
  const cxCrown = 0, cyCrown = 1.32, czCrown = 0;
  for (let bi = 0; bi < blobs.length; bi++) {
    const [bx, by, bz, br, flat] = blobs[bi];
    const tintVar = (hash2(bi, 5, o.seed) - 0.5) * 0.28; // 每团冷暖/明度微差
    // 记录团心, 用于法线混合
    for (let i = 0; i < vCount; i++) {
      const vi = sidx ? sidx.getX(i) : i;
      let x = sp.getX(vi), y = sp.getY(vi), z = sp.getZ(vi);
      // 顶点位置哈希抖动 (同位置共享同一抖动, 保持网格闭合)
      const hx = Math.round(x * 1000), hy = Math.round(y * 1000), hz = Math.round(z * 1000);
      const h1 = hash2(hx + bi * 131, hy - hz * 17, o.seed + 41);
      const h2 = hash2(hy + bi * 73, hz + hx, o.seed + 43);
      const j = 1 + (h1 - 0.5) * 0.34;
      x *= j; y *= j * flat; z *= j;
      const px = bx + x * br, py = by + y * br, pz = bz + z * br;
      // 冠内/底部 AO 暗部, 冠顶受光面明亮
      const crownY = clamp((py - 0.85) / 1.1, 0, 1);
      const localTop = clamp(y * 0.5 + 0.5, 0, 1);
      const ao = (0.46 + 0.62 * Math.pow(crownY, 0.75)) * (0.74 + 0.36 * localTop);
      const c0 = o.colDark, c1 = o.colLight;
      const mixT = clamp(crownY * 0.7 + localTop * 0.3 + tintVar * 0.35, 0, 1);
      let cr = (c0[0] + (c1[0] - c0[0]) * mixT) * ao * (1 + tintVar * 0.5);
      let cg = (c0[1] + (c1[1] - c0[1]) * mixT) * ao;
      let cb = (c0[2] + (c1[2] - c0[2]) * mixT) * ao * (1 - tintVar * 0.3);
      // 法线: 团内球面法线 65% + 整冠外倾法线 35%
      let nx = x * 0.65 + (px - cxCrown) * 0.45, ny = y * 0.65 + (py - cyCrown) * 0.32 + 0.18, nz = z * 0.65 + (pz - czCrown) * 0.45;
      pushVert(b, px, py, pz, nx, ny, nz, cr, cg, cb);
    }
  }
  src.dispose();
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  // 非索引 (叶团各自独立) → 顺序写入索引
  const count = b.pos.length / 3;
  const idx = new Uint32Array(count);
  for (let i = 0; i < count; i++) idx[i] = i;
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.computeBoundingSphere();
  return g;
}

/* ---------------- 椰树 (弯曲树干 + 9 片弧形羽状叶) ---------------- */
function makePalmV3(seed) {
  const b = buildBuffers();
  const segs = 7, sides = 5;
  const bend = 0.14;
  const trunkPt = t => [Math.sin(t * 1.8) * bend * t, -0.03 + t * 1.98, 0];
  const rings = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs, [tx, ty, tz] = trunkPt(t);
    const r = 0.052 * (1 - t * 0.46);
    const ring = [];
    for (let s = 0; s < sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const nx = Math.cos(a), nz = Math.sin(a);
      const shade = (i % 2 ? 0.85 : 1.0) * (0.85 + 0.25 * nx);
      ring.push(pushVert(b, tx + nx * r, ty, tz + nz * r, nx, 0.15, nz, 0.17 * shade, 0.135 * shade, 0.09 * shade));
    }
    rings.push(ring);
  }
  for (let i = 0; i < segs; i++) {
    for (let s = 0; s < sides; s++) {
      const s2 = (s + 1) % sides;
      pushTri(b, rings[i][s], rings[i][s2], rings[i + 1][s2]);
      pushTri(b, rings[i][s], rings[i + 1][s2], rings[i + 1][s]);
    }
  }
  const [tx, ty, tz] = trunkPt(1);
  const NF = 9;
  for (let f = 0; f < NF; f++) {
    const a = (f / NF) * Math.PI * 2 + hash2(f, 1, seed) * 0.35;
    const ca = Math.cos(a), sa = Math.sin(a), px = -sa, pz = ca;
    const lift = 0.22 + 0.20 * hash2(f, 2, seed);
    const droop = 0.46 + 0.22 * hash2(f, 3, seed);
    const L = 0.56 + 0.10 * hash2(f, 4, seed);
    const FS = 5;
    const spine = [], left = [], right = [];
    for (let k = 0; k <= FS; k++) {
      const t = k / FS;
      const rad = t * L;
      const hOff = Math.sin(t * Math.PI * 0.85) * lift - t * t * droop;
      const cx = tx + ca * rad, cy = ty + hOff + 0.02, cz = tz + sa * rad;
      const w = Math.sin(Math.pow(t, 0.75) * Math.PI) * 0.115 + 0.004;
      const fold = w * 0.42; // V 形叶片横截面, 上表面受光更立体
      const g1 = 1.05 - t * 0.28;
      const c1 = [0.075 * g1, 0.165 * g1, 0.028];
      spine.push(pushVert(b, cx, cy, cz, ca * 0.25, 0.95, sa * 0.25, c1[0], c1[1], c1[2]));
      const edge = t * 0.85;
      const ec = [0.048 - edge * 0.01, 0.115 - edge * 0.02, 0.024];
      left.push(pushVert(b, cx + px * w, cy - fold, cz + pz * w, px * 0.55, 0.8, pz * 0.55, ec[0], ec[1], ec[2]));
      right.push(pushVert(b, cx - px * w, cy - fold, cz - pz * w, -px * 0.55, 0.8, -pz * 0.55, ec[0], ec[1], ec[2]));
    }
    for (let k = 0; k < FS; k++) {
      // 左右双面 (DoubleSide 材质已开)
      pushTri(b, spine[k], left[k], left[k + 1]);
      pushTri(b, spine[k], left[k + 1], spine[k + 1]);
      pushTri(b, spine[k], right[k + 1], right[k]);
      pushTri(b, spine[k], spine[k + 1], right[k + 1]);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(b.nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3));
  g.setIndex(b.idx);
  g.computeBoundingSphere();
  return g;
}

export function makeVolumetricTreeGeometries() {
  return {
    spruce: makeConiferV3({
      seed: 101, tiers: 7, rMax: 0.60, yStart: 0.34, yTop: 1.98, droop: 0.36, taper: 1.08,
      colDark: [0.018, 0.048, 0.026], colLight: [0.058, 0.130, 0.050],
    }),
    larch: makeConiferV3({
      seed: 202, tiers: 7, rMax: 0.56, yStart: 0.30, yTop: 1.97, droop: 0.28, taper: 1.0,
      colDark: [0.040, 0.080, 0.022], colLight: [0.115, 0.195, 0.048],
    }),
    snowspruce: makeConiferV3({
      seed: 303, tiers: 7, rMax: 0.62, yStart: 0.32, yTop: 1.98, droop: 0.34, taper: 1.05, snow: true,
      colDark: [0.018, 0.045, 0.028], colLight: [0.045, 0.095, 0.048],
    }),
    broadleaf: makeBroadleafV3({
      seed: 404, crownR: 0.52, trunkH: 0.80,
      colDark: [0.024, 0.058, 0.018], colLight: [0.105, 0.195, 0.042],
    }),
    birch: makeBroadleafV3({
      seed: 505, crownR: 0.38, trunkH: 0.95, birch: true,
      colDark: [0.035, 0.075, 0.022], colLight: [0.135, 0.225, 0.052],
    }),
    palm: makePalmV3(606),
  };
}


/* 远层低面树冠簇几何: 单棵几何体代表一小片树冠簇 (>1.6km 外单树干不可辨), 20~28 面 */
export function makeFarTreeGeometries() {
  // 阔叶树冠垫: 20 面宽扁不规则冠层垫 (归一化后水平半径=1.0, 顶高=1.0, 底盘略低于 0 贴地咬合)
  const bb = buildBuffers();
  const src = new THREE.IcosahedronGeometry(1, 0);
  const sp = src.attributes.position, sidx = src.index;
  const vN = sidx ? sidx.count : sp.count;
  const rawV = [];
  let maxR = 1e-6;
  for (let i = 0; i < vN; i++) {
    const vi = sidx ? sidx.getX(i) : i;
    const x0 = sp.getX(vi), y0 = sp.getY(vi), z0 = sp.getZ(vi);
    const h1 = hash2(Math.round(x0 * 1000), Math.round(y0 * 1000 + z0 * 7), 911);
    const h2 = hash2(Math.round(z0 * 1000), Math.round(x0 * 1000 - y0 * 13), 913);
    const px = x0 * (1.06 + (h1 - 0.5) * 0.42), pz = z0 * (1.06 + (h2 - 0.5) * 0.42);
    const py = y0 >= 0 ? 0.32 + y0 * 0.68 : 0.32 + y0 * 0.40;
    rawV.push([px, py, pz, x0, y0, z0]);
    maxR = Math.max(maxR, Math.hypot(px, pz));
  }
  for (const [rx, ry, rz, x0, y0] of rawV) {
    const px = rx / maxR, py = ry, pz = rz / maxR;
    const hy = clamp(py, 0, 1);
    const ao = 0.55 + 0.52 * Math.pow(hy, 0.9);
    const cr = (0.024 + 0.044 * hy) * ao, cg = (0.054 + 0.084 * hy) * ao, cb = (0.015 + 0.020 * hy) * ao;
    const nxN = px * 0.64, nyN = 0.66 + Math.max(y0, 0) * 0.22, nzN = pz * 0.64;
    const nl = 1 / Math.hypot(nxN, nyN, nzN);
    pushVert(bb, px, py, pz, nxN * nl, nyN * nl, nzN * nl, cr, cg, cb);
  }
  src.dispose();
  const bg = new THREE.BufferGeometry();
  bg.setAttribute('position', new THREE.Float32BufferAttribute(bb.pos, 3));
  bg.setAttribute('normal', new THREE.Float32BufferAttribute(bb.nor, 3));
  bg.setAttribute('color', new THREE.Float32BufferAttribute(bb.col, 3));
  const bIdx = new Uint32Array(bb.pos.length / 3);
  for (let i = 0; i < bIdx.length; i++) bIdx[i] = i;
  bg.setIndex(new THREE.BufferAttribute(bIdx, 1));
  bg.computeBoundingSphere();

  // 针叶树簇: 三层锯齿枝轮 (最底层带封口共 28 面)
  const cb = buildBuffers();
  const tiers = [ { y: 0.12, r: 1.02, ay: 1.14 }, { y: 0.64, r: 0.82, ay: 1.60 }, { y: 1.18, r: 0.57, ay: 2.04 } ];
  for (let t = 0; t < tiers.length; t++) {
    const tr = tiers[t], K = 7, ring = [];
    for (let j = 0; j < K; j++) {
      const a = (j / K) * Math.PI * 2, rad = tr.r * (j % 2 ? 0.86 : 1.06);
      const nx = Math.cos(a), nz = Math.sin(a), px = nx * rad, pz = nz * rad;
      const hy = clamp(tr.y / 2.0, 0, 1), ao = 0.55 + 0.5 * hy;
      ring.push(pushVert(cb, px, tr.y, pz, nx * 0.85, 0.45, nz * 0.85, 0.022 * ao, 0.062 * ao, 0.026 * ao));
    }
    const apex = pushVert(cb, 0, tr.ay, 0, 0, 1, 0, 0.085, 0.20, 0.052);
    for (let j = 0; j < K; j++) pushTri(cb, apex, ring[(j + 1) % K], ring[j]);
    if (t === 0) {
      const cbIdx = pushVert(cb, 0, tr.y, 0, 0, -1, 0, 0.012, 0.030, 0.014);
      for (let j = 0; j < K; j++) pushTri(cb, cbIdx, ring[j], ring[(j + 1) % K]);
    }
  }
  const cg = new THREE.BufferGeometry();
  cg.setAttribute('position', new THREE.Float32BufferAttribute(cb.pos, 3));
  cg.setAttribute('normal', new THREE.Float32BufferAttribute(cb.nor, 3));
  cg.setAttribute('color', new THREE.Float32BufferAttribute(cb.col, 3));
  cg.setIndex(cb.idx);
  cg.computeBoundingSphere();
  return { broadleaf: bg, spruce: cg };
}

/* 体积树专用材质: 叶簇微噪声 + 柔光反弹 + 树冠风摆 */
export function makeFoliageMaterial(treeTime, isPalm = false, isFar = false) {
  const mat = new THREE.MeshLambertMaterial({
    vertexColors: true,
    side: isPalm ? THREE.DoubleSide : THREE.FrontSide,
  });
  mat.customProgramCacheKey = () => isFar ? 'foliage-far-v6' : (isPalm ? 'foliage-palm-v6' : 'foliage-near-v6');
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTreeTime = treeTime;
    shader.vertexShader = `
      uniform float uTreeTime;
      varying vec3 vLeafWorld;
    ` + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float ph = instanceMatrix[3].x * 0.19 + instanceMatrix[3].z * 0.23 + instanceMatrix[3].y * 0.11;
        float swW = clamp(position.y * 0.5, 0.0, 1.0);
        swW *= swW;
        transformed.x += (sin(uTreeTime * 1.25 + ph) * 0.032 + sin(uTreeTime * 2.6 + ph * 1.7) * 0.012) * swW;
        transformed.z += cos(uTreeTime * 1.05 + ph * 1.3) * 0.022 * swW;
        vLeafWorld = (modelMatrix * (instanceMatrix * vec4(transformed, 1.0))).xyz;
      #else
        vLeafWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
      #endif`);
    shader.fragmentShader = `
      varying vec3 vLeafWorld;
      float lfHash(vec3 p){ p = fract(p * 0.3183099 + vec3(0.17, 0.31, 0.47)); p *= 19.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      float lfNoise(vec3 x){
        vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(mix(lfHash(i), lfHash(i + vec3(1,0,0)), f.x), mix(lfHash(i + vec3(0,1,0)), lfHash(i + vec3(1,1,0)), f.x), f.y),
                   mix(mix(lfHash(i + vec3(0,0,1)), lfHash(i + vec3(1,0,1)), f.x), mix(lfHash(i + vec3(0,1,1)), lfHash(i + vec3(1,1,1)), f.x), f.y), f.z);
      }
    ` + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        float lfDist = length(vLeafWorld - cameraPosition);
        float lfFade = 1.0 - smoothstep(140.0, 950.0, lfDist);
        float lfN1 = lfNoise(vLeafWorld * 1.85);
        float lfN2 = lfNoise(vLeafWorld * 5.6);
        float leafDetail = (lfN1 - 0.5) * 0.62 + (lfN2 - 0.5) * 0.28;
        float leafM = mix(1.0, 1.0 + leafDetail, lfFade);
        diffuseColor.rgb *= leafM * ${isFar ? '1.03' : '1.22'};
        ${isFar ? '' : 'diffuseColor.rgb *= vec3(0.92, 1.07, 0.88);'}`)
      .replace('#include <lights_fragment_end>', `irradiance += ${isFar ? 'vec3(0.82, 0.94, 1.08)' : 'vec3(0.76, 0.90, 0.66)'};
        #include <lights_fragment_end>`);
  };
  mat.customProgramCacheKey = () => 'tw-volfoliage-v2-' + (isPalm ? 'palm' : 'std');
  return mat;
}
