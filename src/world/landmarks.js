// 山海界 · 山海地标与城镇 (M19)
// 把 aurelia.world.json 中声明的 6 个《山海经》地点落成可辨识的地景:
//   海京 / 青丘城 (城墙 + 街坊 + 宫阁 + 宝塔 + 夜灯)
//   昆仑宫 (三级山台 + 宫阙 + 角楼 + 金顶)
//   扶桑神木 (巨木主干 + 九枝 + 层叠树冠)
//   烛龙之台 (八角祭坛 + 高台 + 烽火)
//   日月之门 (双阙 + 横楣 + 日月双轮)
// 另沿临海机场生成灯塔, 给海岸航路提供夜间参照。
// 全部采用单地区域中心双精度平移 + 局部 Float32 顶点 (避免 R=6371 km 下 0.5 m 量化台阶),
// 逐栋采样 world.heightDir 校验四角高差, 基座下沉 2 m 防悬空/半埋。
import * as THREE from 'three';

const DEG = Math.PI / 180;
const lin = (c) => Math.pow(Math.max(0, c), 2.2);
const hash1 = (n) => { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const clamp = (v, a, b) => v < a ? a : (v > b ? b : v);

// 局部东 E / 北 N / 上 U 正交基 (与经纬度网格严格对齐)
function basis(d) {
  const el = Math.hypot(d.x, d.z) || 1;
  const ex = d.z / el, ez = -d.x / el;
  const nx = d.y * ez, ny = el, nz = -d.y * ex;
  return { ex, ey: 0, ez, nx, ny, nz };
}
function offsetDir(c, b, along, side, out) {
  const x = c.x + (b.ex * side + b.nx * along) / c.R;
  const y = c.y + (b.ny * along) / c.R;
  const z = c.z + (b.ez * side + b.nz * along) / c.R;
  const l = 1 / Math.hypot(x, y, z);
  out.x = x * l; out.y = y * l; out.z = z * l;
  return out;
}

// 局部网格构造器: 同时收集受光几何与自发光灯火几何
function makeBuilder(world, c, b) {
  const R = world.radiusKm * 1000;
  const ox = c.x * R, oy = c.y * R, oz = c.z * R;
  const tmp = { x: 0, y: 0, z: 0 };
  const make = () => ({ pos: [], col: [], idx: [], nv: 0 });
  const solid = make(), glow = make();
  const pushV = (G, along, side, h, cc) => {
    offsetDir(c, b, along, side, tmp);
    const r = R + h;
    G.pos.push(tmp.x * r - ox, tmp.y * r - oy, tmp.z * r - oz);
    G.col.push(lin(cc[0]), lin(cc[1]), lin(cc[2]));
    return G.nv++;
  };
  const quad = (G, a0, a1, s0, s1, h, cc) => {
    const v0 = pushV(G, a0, s0, h, cc), v1 = pushV(G, a1, s0, h, cc);
    const v2 = pushV(G, a1, s1, h, cc), v3 = pushV(G, a0, s1, h, cc);
    G.idx.push(v0, v1, v2, v0, v2, v3);
  };
  // 矩形建筑: 四面墙(带朝向明暗) + 双坡屋顶 + 可选挑檐/基座
  const box = (a0, a1, s0, s1, h0, h1, cw, cr, ridge = 1.6) => {
    const w = [0.94, 1.04, 0.88, 0.98];
    const shade = (cc, k) => [cc[0] * k, cc[1] * k, cc[2] * k];
    const p0 = pushV(solid, a0, s0, h0, shade(cw, w[0])), p1 = pushV(solid, a1, s0, h0, shade(cw, w[0]));
    const p2 = pushV(solid, a1, s0, h1, shade(cw, w[0])), p3 = pushV(solid, a0, s0, h1, shade(cw, w[0]));
    solid.idx.push(p0, p1, p2, p0, p2, p3);
    const q0 = pushV(solid, a1, s0, h0, shade(cw, w[1])), q1 = pushV(solid, a1, s1, h0, shade(cw, w[1]));
    const q2 = pushV(solid, a1, s1, h1, shade(cw, w[1])), q3 = pushV(solid, a1, s0, h1, shade(cw, w[1]));
    solid.idx.push(q0, q1, q2, q0, q2, q3);
    const r0 = pushV(solid, a1, s1, h0, shade(cw, w[2])), r1 = pushV(solid, a0, s1, h0, shade(cw, w[2]));
    const r2 = pushV(solid, a0, s1, h1, shade(cw, w[2])), r3 = pushV(solid, a1, s1, h1, shade(cw, w[2]));
    solid.idx.push(r0, r1, r2, r0, r2, r3);
    const t0 = pushV(solid, a0, s1, h0, shade(cw, w[3])), t1 = pushV(solid, a0, s0, h0, shade(cw, w[3]));
    const t2 = pushV(solid, a0, s0, h1, shade(cw, w[3])), t3 = pushV(solid, a0, s1, h1, shade(cw, w[3]));
    solid.idx.push(t0, t1, t2, t0, t2, t3);
    const midA = (a0 + a1) * 0.5, midS = (s0 + s1) * 0.5;
    const rA = pushV(solid, a0, s0, h1, cr), rB = pushV(solid, a1, s0, h1, cr);
    const rC = pushV(solid, a1, s1, h1, cr), rD = pushV(solid, a0, s1, h1, cr);
    if ((a1 - a0) >= (s1 - s0)) {
      const g0 = pushV(solid, a0, midS, h1 + ridge, cr), g1 = pushV(solid, a1, midS, h1 + ridge, cr);
      solid.idx.push(rA, rB, g1, rA, g1, g0, rB, rC, g1, rD, rA, g0, rC, rD, g0);
    } else {
      const g0 = pushV(solid, midA, s0, h1 + ridge, cr), g1 = pushV(solid, midA, s1, h1 + ridge, cr);
      solid.idx.push(rA, rB, g0, rB, rC, g1, rB, g1, g0, rC, rD, g1, rD, rA, g0);
    }
  };
  // 方形/八角棱台 (塔身、祭坛、树干)
  const prism = (ac, sc, r0, r1, h0, h1, cc, sides = 4, rot = Math.PI / 4) => {
    for (let k = 0; k < sides; k++) {
      const t0 = rot + k * Math.PI * 2 / sides, t1 = rot + (k + 1) * Math.PI * 2 / sides;
      const sh = 0.86 + 0.18 * Math.sin(t0 + 0.8);
      const cc0 = [cc[0] * sh, cc[1] * sh, cc[2] * sh];
      const v0 = pushV(solid, ac + Math.cos(t0) * r0, sc + Math.sin(t0) * r0, h0, cc0);
      const v1 = pushV(solid, ac + Math.cos(t1) * r0, sc + Math.sin(t1) * r0, h0, cc0);
      const v2 = pushV(solid, ac + Math.cos(t1) * r1, sc + Math.sin(t1) * r1, h1, cc0);
      const v3 = pushV(solid, ac + Math.cos(t0) * r1, sc + Math.sin(t0) * r1, h1, cc0);
      solid.idx.push(v0, v1, v2, v0, v2, v3);
    }
    const c0 = pushV(solid, ac, sc, h1, [cc[0] * 1.05, cc[1] * 1.05, cc[2] * 1.05]);
    for (let k = 0; k < sides; k++) {
      const t0 = rot + k * Math.PI * 2 / sides, t1 = rot + (k + 1) * Math.PI * 2 / sides;
      const v0 = pushV(solid, ac + Math.cos(t0) * r1, sc + Math.sin(t0) * r1, h1, cc);
      const v1 = pushV(solid, ac + Math.cos(t1) * r1, sc + Math.sin(t1) * r1, h1, cc);
      solid.idx.push(c0, v0, v1);
    }
  };
  // 坡地校验: 中心与四角高差 <= maxRelief 返回中心高度, 否则 null
  const ground = (a, s, half = 6, maxRelief = 3.0) => {
    offsetDir(c, b, a, s, tmp);
    const h0 = world.heightDir(tmp.x, tmp.y, tmp.z);
    let mx = h0, mn = h0;
    for (const [da, ds] of [[-half, -half], [half, -half], [half, half], [-half, half]]) {
      offsetDir(c, b, a + da, s + ds, tmp);
      const h = world.heightDir(tmp.x, tmp.y, tmp.z);
      if (h > mx) mx = h; if (h < mn) mn = h;
    }
    return (mx - mn <= maxRelief && h0 > 1.5) ? h0 : null;
  };
  const lightQuad = (a0, a1, s0, s1, h, cc) => quad(glow, a0, a1, s0, s1, h, cc);
  const finish = (name, mat, glowMat) => {
    const out = new THREE.Group();
    out.name = name;
    if (solid.nv) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(solid.pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(solid.col, 3));
      geo.setIndex(solid.idx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere(); // 高山地标距球心可达 6.6 km, 不能把包围球硬编码在 c*R
      if (geo.boundingSphere) geo.boundingSphere.radius += 40;
      const m = new THREE.Mesh(geo, mat);
      m.position.set(ox, oy, oz);
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      out.add(m);
    }
    if (glow.nv) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(glow.pos, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(glow.col, 3));
      geo.setIndex(glow.idx);
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
      if (geo.boundingSphere) geo.boundingSphere.radius += 40;
      const m = new THREE.Mesh(geo, glowMat);
      m.position.set(ox, oy, oz);
      m.matrixAutoUpdate = false;
      m.updateMatrix();
      m.renderOrder = 2;
      out.add(m);
    }
    return out;
  };
  return { solid, glow, pushV, quad, box, prism, ground, lightQuad, finish, ox, oy, oz };
}

// 城墙 + 角楼 + 门楼
function cityWall(B, hA, hS, h0, wallC, roofC, gateC) {
  const t = 9;
  B.box(-hA, hA, -hS - t, -hS, h0 - 2, h0 + 10, wallC, wallC, 0.6);
  B.box(-hA, hA, hS, hS + t, h0 - 2, h0 + 10, wallC, wallC, 0.6);
  B.box(-hA - t, -hA, -hS, hS, h0 - 2, h0 + 10, wallC, wallC, 0.6);
  B.box(hA, hA + t, -hS, hS, h0 - 2, h0 + 10, wallC, wallC, 0.6);
  for (const a of [-hA, hA]) for (const s of [-hS, hS]) {
    B.prism(a, s, 13, 11, h0, h0 + 20, wallC, 4);
    B.prism(a, s, 14, 0.5, h0 + 20, h0 + 30, roofC, 4);
  }
  for (const s of [-hS, hS]) {
    B.box(-22, 22, s - 12, s + 12, h0 - 2, h0 + 22, gateC, roofC, 3);
    B.box(-26, 26, s - 14, s + 14, h0 + 22, h0 + 28, roofC, roofC, 3.2);
  }
  for (const a of [-hA, hA]) {
    B.box(a - 12, a + 12, -20, 20, h0 - 2, h0 + 22, gateC, roofC, 3);
    B.box(a - 14, a + 14, -24, 24, h0 + 22, h0 + 28, roofC, roofC, 3.2);
  }
}

// 多层宝塔 (城市/宫殿视觉锚点)
function pagoda(B, ac, sc, h0, tiers, baseR, tierH, wallC, roofC, goldC) {
  B.prism(ac, sc, baseR * 1.5, baseR * 1.3, h0 - 2, h0 + 5, wallC, 4);
  let h = h0 + 5;
  for (let k = 0; k < tiers; k++) {
    const r = baseR * (1 - k * 0.10);
    B.prism(ac, sc, r, r * 0.92, h, h + tierH, wallC, 4);
    B.prism(ac, sc, r * 1.45, r * 0.35, h + tierH, h + tierH + tierH * 0.42, k === tiers - 1 ? goldC : roofC, 4);
    B.lightQuad(ac - r * 0.35, ac + r * 0.35, sc - r * 0.36, sc - r * 0.28, h + tierH * 0.55, [1.0, 0.62, 0.28]);
    h += tierH + tierH * 0.42;
  }
  B.prism(ac, sc, 1.6, 0.25, h, h + 10, goldC, 6);
}

const PALETTES = {
  // 海京: 白墙青瓦 + 朱红宫阙
  haijing: { wall: [0.84, 0.81, 0.74], wall2: [0.75, 0.71, 0.64], roof: [0.28, 0.32, 0.35], roof2: [0.37, 0.30, 0.27], civic: [0.62, 0.22, 0.18], gold: [0.86, 0.66, 0.26] },
  // 青丘: 木屋石基 + 青苔瓦
  qingqiu: { wall: [0.68, 0.58, 0.46], wall2: [0.76, 0.69, 0.58], roof: [0.30, 0.36, 0.28], roof2: [0.42, 0.35, 0.27], civic: [0.54, 0.28, 0.22], gold: [0.80, 0.63, 0.28] },
  // 昆仑: 赤宫金顶 (雪峰对比)
  kunlun: { wall: [0.66, 0.24, 0.20], wall2: [0.78, 0.72, 0.62], roof: [0.86, 0.68, 0.28], roof2: [0.36, 0.30, 0.26], civic: [0.72, 0.27, 0.20], gold: [0.95, 0.76, 0.30] },
};

function buildCity(B, seed, place) {
  const pal = place.id === 'city_qingqiu' ? PALETTES.qingqiu : PALETTES.haijing;
  const big = place.id === 'city_haijing';
  const hA = big ? 610 : 450, hS = big ? 500 : 380;
  const center = B.ground(0, 0, 20, 12);
  if (center == null) return;
  // 城墙基准高度: 取城角与中心的最大地面高, 避免墙体被坡面吞没
  let wallH = center;
  for (const [a, s] of [[-hA, -hS], [hA, -hS], [hA, hS], [-hA, hS]]) {
    const g = B.ground(a, s, 12, 80);
    if (g != null && g > wallH) wallH = g;
  }
  cityWall(B, hA, hS, wallH, pal.wall2, pal.roof, pal.civic);
  const step = big ? 108 : 94;
  const margin = 42;
  let n = 0;
  for (let a = -hA + margin; a <= hA - margin - 16; a += step) {
    for (let s = -hS + margin; s <= hS - margin - 14; s += step * 0.86) {
      // 中央宫城留空
      if (Math.abs(a) < 115 && Math.abs(s) < 95) continue;
      const jA = (hash1(seed + n * 3.71) - 0.5) * 14;
      const jS = (hash1(seed + n * 7.13) - 0.5) * 12;
      const ca = a + jA, cs = s + jS;
      const g = B.ground(ca, cs, 11, 4.0);
      if (g == null) continue;
      const w = 13 + hash1(seed + n * 5.3) * 8;
      const l = 11 + hash1(seed + n * 9.1) * 8;
      const hh = 4.6 + hash1(seed + n * 13.7) * 3.8;
      const cw = hash1(seed + n * 17.9) > 0.45 ? pal.wall : pal.wall2;
      const cr = hash1(seed + n * 23.3) > 0.55 ? pal.roof : pal.roof2;
      B.box(ca - l * 0.5, ca + l * 0.5, cs - w * 0.5, cs + w * 0.5, g - 2, g + hh, cw, cr, 1.3 + hh * 0.12);
      if (hash1(seed + n * 29.1) > 0.52) {
        // 沿街暖色窗带 (夜间自发光)
        B.lightQuad(ca - l * 0.36, ca + l * 0.36, cs - w * 0.5 - 0.6, cs - w * 0.5 - 0.2, g + hh * 0.55, [1.0, 0.68, 0.32]);
      }
      n++;
    }
  }
  // 中央宫城: 大殿 + 双塔
  const cg = B.ground(0, 0, 30, 8) ?? center;
  B.box(-92, 92, -76, 76, cg - 2, cg + 3, pal.wall2, pal.wall2, 0);
  B.box(-58, 58, -38, 38, cg + 3, cg + 19, pal.civic, pal.gold, 5.5);
  B.box(-64, 64, -44, 44, cg + 19, cg + 24, pal.civic, pal.gold, 4.5);
  pagoda(B, 0, -66, cg, big ? 6 : 5, 11, 7.5, pal.civic, pal.roof, pal.gold);
  pagoda(B, 0, 66, cg, big ? 5 : 4, 9, 7, pal.wall, pal.roof, pal.gold);
  // 城门灯
  for (const s of [-hS, hS]) B.lightQuad(-16, 16, s - 10, s + 10, wallH + 14, [1.0, 0.64, 0.30]);
  return n;
}

function buildPalace(B, place, seed) {
  const pal = PALETTES.kunlun;
  const tiers = [
    { a: 220, s: 190, rise: 0 },
    { a: 145, s: 125, rise: 16 },
    { a: 82, s: 70, rise: 32 },
  ];
  let base = B.ground(0, 0, 24, 60);
  if (base == null) return;
  // 山台基准: 取平台内最高点, 防山坡穿透台面
  let mx = base;
  for (const t of tiers) for (let a = -t.a; a <= t.a; a += t.a * 0.5) for (let s = -t.s; s <= t.s; s += t.s * 0.5) {
    const g = B.ground(a, s, 10, 200);
    if (g != null && g > mx) mx = g;
  }
  base = mx;
  for (let i = 0; i < tiers.length; i++) {
    const t = tiers[i], h = base + t.rise;
    B.box(-t.a, t.a, -t.s, t.s, h - 30, h, pal.wall2, pal.wall2, 0);
    // 台缘石栏
    B.box(-t.a, t.a, -t.s - 3, -t.s + 2, h, h + 3, pal.wall, pal.wall, 0);
    B.box(-t.a, t.a, t.s - 2, t.s + 3, h, h + 3, pal.wall, pal.wall, 0);
    const cx = t.a - 10, cs = t.s - 10;
    B.prism(-cx, -cs, 12, 10, h, h + 22, pal.wall, 4);
    B.prism(-cx, -cs, 14, 0.6, h + 22, h + 33, pal.gold, 4);
    B.prism(cx, -cs, 12, 10, h, h + 22, pal.wall, 4);
    B.prism(cx, -cs, 14, 0.6, h + 22, h + 33, pal.gold, 4);
    B.prism(-cx, cs, 12, 10, h, h + 22, pal.wall, 4);
    B.prism(-cx, cs, 14, 0.6, h + 22, h + 33, pal.gold, 4);
    B.prism(cx, cs, 12, 10, h, h + 22, pal.wall, 4);
    B.prism(cx, cs, 14, 0.6, h + 22, h + 33, pal.gold, 4);
    // 配殿
    if (i < 2) {
      B.box(-t.a * 0.72, -t.a * 0.38, -26, 26, h, h + 12, pal.wall, pal.roof, 4);
      B.box(t.a * 0.38, t.a * 0.72, -26, 26, h, h + 12, pal.wall, pal.roof, 4);
    }
  }
  const top = base + 32;
  B.box(-58, 58, -40, 40, top, top + 28, pal.civic, pal.gold, 9);
  B.box(-64, 64, -46, 46, top + 28, top + 34, pal.civic, pal.gold, 6);
  B.lightQuad(-42, 42, -40.8, -40.3, top + 14, [1.0, 0.72, 0.34]);
  pagoda(B, 0, 52, top, 5, 10, 8, pal.civic, pal.gold, pal.gold);
  return 1;
}

function buildFusangTree(B, seed) {
  const g = B.ground(0, 0, 20, 40);
  if (g == null) return;
  const bark = [0.31, 0.25, 0.19];
  const bark2 = [0.25, 0.20, 0.16];
  const leaf = [0.16, 0.30, 0.17], leaf2 = [0.20, 0.35, 0.19], leaf3 = [0.13, 0.25, 0.15];
  // 主干九段微弯, 根部板根
  for (let k = 0; k < 8; k++) {
    const t0 = k / 8, t1 = (k + 1) / 8;
    const r0 = 20 * (1 - 0.58 * t0), r1 = 20 * (1 - 0.58 * t1);
    const a0 = Math.sin(t0 * 3.1) * 9, a1 = Math.sin(t1 * 3.1) * 9;
    B.prism(a0, a0 * 0.4, r0, r1, g - 3 + t0 * 150, g - 3 + t1 * 150, k & 1 ? bark : bark2, 7, t0);
  }
  // 九枝 + 树冠团
  for (let k = 0; k < 9; k++) {
    const ang = k * Math.PI * 2 / 9 + 0.3;
    const reach = 95 + hash1(seed + k * 7.7) * 55;
    const hBase = g + 105 + hash1(seed + k * 11.3) * 30;
    const ca = Math.sin(ang * 0.7) * 9, cs = ca * 0.4;
    const ea = ca + Math.cos(ang) * reach, es = cs + Math.sin(ang) * reach;
    // 枝干 (棱台近似)
    const steps = 4;
    for (let j = 0; j < steps; j++) {
      const t0 = j / steps, t1 = (j + 1) / steps;
      const x0 = ca + (ea - ca) * t0, y0 = cs + (es - cs) * t0, h0 = hBase + t0 * 48;
      const x1 = ca + (ea - ca) * t1, y1 = cs + (es - cs) * t1, h1 = hBase + t1 * 48;
      B.prism(x0, y0, 10 * (1 - t0 * 0.7), 10 * (1 - t1 * 0.7), h0, h1, bark2, 5, ang);
      if (j === steps - 1) {
        // 冠团: 多团错落层叠, 低饱和深浅绿交替, 避免尖锥卡通感
        const rad = 40 + hash1(seed + k * 19.1) * 18;
        const cc1 = hash1(seed + k * 31.3) > 0.5 ? leaf : leaf3;
        B.prism(x1, y1, rad, rad * 0.95, h1 - 18, h1 + 10, cc1, 9, ang);
        B.prism(x1 + Math.cos(ang + 1.1) * 12, y1 + Math.sin(ang + 1.1) * 12, rad * 0.72, rad * 0.68, h1 - 4, h1 + 26, leaf2, 8, ang + 0.6);
        B.prism(x1, y1, rad * 0.80, rad * 0.55, h1 + 18, h1 + 46, hash1(seed + k * 23.7) > 0.5 ? leaf : leaf3, 9, ang + 0.35);
        B.prism(x1, y1, rad * 0.52, rad * 0.16, h1 + 44, h1 + 64, leaf2, 8, ang + 0.8);
      }
    }
  }
  B.prism(0, 0, 62, 54, g + 144, g + 184, leaf3, 9, 0.2);
  B.prism(0, 0, 54, 42, g + 182, g + 212, leaf, 9, 0.5);
  B.prism(0, 0, 42, 12, g + 210, g + 236, leaf2, 8, 0.9);
  return 1;
}

function buildZhuLongAltar(B) {
  let g = B.ground(0, 0, 24, 60);
  if (g == null) return;
  for (let a = -95; a <= 95; a += 47) for (let s = -95; s <= 95; s += 47) {
    const h = B.ground(a, s, 10, 200);
    if (h != null && h > g) g = h;
  }
  const stone = [0.56, 0.52, 0.48], dark = [0.38, 0.36, 0.34], red = [0.66, 0.24, 0.20], gold = [0.92, 0.70, 0.28];
  const tiers = [[95, 12], [68, 26], [44, 40]];
  let base = g;
  for (const [r, h] of tiers) B.prism(0, 0, r, r * 0.92, base - 24, base + h, stone, 8);
  B.prism(0, 0, 26, 18, base + 40, base + 88, red, 8);
  B.prism(0, 0, 22, 4, base + 88, base + 106, gold, 8);
  B.prism(0, 0, 9, 6, base + 106, base + 124, dark, 6);
  B.lightQuad(-10, 10, -10, 10, base + 125, [1.0, 0.52, 0.18]);
  for (let k = 0; k < 8; k++) {
    const t = k * Math.PI / 4;
    const a = Math.cos(t) * 76, s = Math.sin(t) * 76;
    B.prism(a, s, 6, 4.5, base + 12, base + 46, dark, 4);
    B.lightQuad(a - 3, a + 3, s - 3, s + 3, base + 47, [1.0, 0.62, 0.26]);
  }
  return 1;
}

function buildSunMoonGate(B) {
  let g = B.ground(0, 0, 24, 80);
  if (g == null) return;
  // 雪脊坡度大: 取双阙与台基范围内的最高地面, 避免石阙被坡面吞没
  for (let a = -58; a <= 58; a += 29) for (let s = -128; s <= 128; s += 32) {
    const h = B.ground(a, s, 10, 200);
    if (h != null && h > g) g = h;
  }
  const stone = [0.72, 0.68, 0.62], dark = [0.48, 0.45, 0.42], gold = [0.95, 0.74, 0.26], silver = [0.82, 0.86, 0.92];
  B.box(-58, 58, -128, 128, g - 60, g + 6, stone, dark, 0);
  for (const s of [-90, 90]) {
    B.prism(0, s, 20, 13, g + 6, g + 112, stone, 4);
    B.box(-26, 26, s - 24, s + 24, g + 100, g + 116, dark, gold, 3);
    B.prism(0, s, 26, 1, g + 116, g + 134, gold, 4);
  }
  B.box(-18, 18, -104, 104, g + 82, g + 96, dark, gold, 3);
  // 日轮 / 月轮
  B.prism(0, -90, 15, 15, g + 118, g + 124, gold, 10, 0);
  B.prism(0, 90, 12, 12, g + 118, g + 124, silver, 10, 0.3);
  B.lightQuad(-9, 9, -99, -81, g + 125, [1.0, 0.78, 0.36]);
  B.lightQuad(-8, 8, 82, 98, g + 125, [0.80, 0.88, 1.0]);
  return 1;
}

function buildLighthouse(B, seed) {
  const g = B.ground(0, 0, 6, 3.0);
  if (g == null) return;
  const white = [0.88, 0.86, 0.80], red = [0.72, 0.22, 0.18], dark = [0.28, 0.30, 0.32], gold = [1.0, 0.82, 0.42];
  B.prism(0, 0, 9, 8, g - 2, g + 4, dark, 8);
  for (let k = 0; k < 5; k++) {
    B.prism(0, 0, 7.2 - k * 0.7, 6.5 - k * 0.7, g + 4 + k * 5, g + 9 + k * 5, k & 1 ? red : white, 8);
  }
  B.prism(0, 0, 6, 5.5, g + 29, g + 32, dark, 8);
  B.prism(0, 0, 5, 0.4, g + 32, g + 38, red, 8);
  B.lightQuad(-3.4, 3.4, -3.4, 3.4, g + 30.5, [1.0, 0.85, 0.48]);
  return 1;
}

export function createLandmarks(world, airports = [], config = {}) {
  const group = new THREE.Group();
  group.name = 'shanhai-landmarks';
  const solidMat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
  solidMat.name = 'shanhai-landmark-stone';
  const glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0, depthWrite: false });
  glowMat.name = 'shanhai-landmark-lights';
  const R = world.radiusKm * 1000;
  let count = 0;

  const buildAt = (lat, lon, name, fn, seed, place) => {
    const dir = { x: 0, y: 0, z: 0 };
    const la = lat * DEG, lo = lon * DEG;
    dir.x = Math.cos(la) * Math.sin(lo);
    dir.y = Math.sin(la);
    dir.z = Math.cos(la) * Math.cos(lo);
    dir.R = R;
    const B = makeBuilder(world, dir, basis(dir));
    try {
      if (fn(B, seed, place)) {
        const g = B.finish(name, solidMat, glowMat);
        group.add(g);
        count++;
        return true;
      }
    } catch (e) { console.warn('[landmark] ' + name + ' 失败:', e && e.message); }
    return false;
  };

  for (let i = 0; i < (config.places || []).length; i++) {
    const p = config.places[i];
    const seed = 101 + i * 53;
    const fn = p.type === 'city' ? buildCity
      : p.type === 'castle' ? buildPalace
      : p.id === 'landmark_fusang' ? buildFusangTree
      : p.id === 'landmark_zhongshan' ? buildZhuLongAltar
      : buildSunMoonGate;
    buildAt(p.lat, p.lon, 'landmark:' + p.id, fn, seed, p);
  }

  // 临海机场灯塔: 机场 0.9–3.2 km 内一侧见海、一侧有平缓岸地时, 在岸地上立塔
  let beacons = 0;
  const DISTS = [900, 1200, 1600, 2100, 2600, 3200];
  for (let i = 0; i < airports.length && beacons < 10; i++) {
    const ap = airports[i];
    const la = ap.lat * DEG, lo = ap.lon * DEG;
    const c = { x: Math.cos(la) * Math.sin(lo), y: Math.sin(la), z: Math.cos(la) * Math.cos(lo), R };
    const b = basis(c);
    const tmp = { x: 0, y: 0, z: 0 };
    let best = null;
    for (let k = 0; k < 16 && !best; k++) {
      const ang = k * Math.PI / 8;
      const dirA = Math.cos(ang), dirS = Math.sin(ang);
      let sea = false;
      for (const dist of DISTS) {
        offsetDir(c, b, dirA * dist, dirS * dist, tmp);
        const h = world.heightDir(tmp.x, tmp.y, tmp.z);
        if (h < -1) sea = true;
        else if (sea && h >= 2 && h <= 180) { best = { a: dirA * dist, s: dirS * dist }; break; }
      }
    }
    if (!best) continue;
    offsetDir(c, b, best.a, best.s, tmp);
    const lat2 = Math.asin(clamp(tmp.y, -1, 1)) / DEG;
    const lon2 = Math.atan2(tmp.x, tmp.z) / DEG;
    const ok = buildAt(lat2, lon2, 'lighthouse:' + ap.id, buildLighthouse, 700 + i * 17);
    if (ok) beacons++;
  }

  group.userData = { landmarks: count - beacons, beacons, total: count, names: group.children.map((c) => c.name),
    sync: (nightF) => {
      const v = clamp((nightF - 0.05) * 1.25, 0, 0.92);
      glowMat.opacity = v;
      group.children.forEach((ch) => { if (ch.children[1]) ch.children[1].visible = v > 0.01; });
    } };
  return group;
}
