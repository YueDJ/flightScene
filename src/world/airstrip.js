// 山海界 · 简易起降点跑道 (M3)
// 依赖 worldgen 的场坪整平 (world.pads): 每条跑道在 pad 目标高程上贴球面铺一层
// 沥青/割草跑道面 + 白色标线; 每个起降点一个 BufferGeometry (一次绘制调用)。
// 注意: 顶点坐标必须以双精度算好后转成"相对起降点中心"的局部坐标 (Float32),
// 再由 mesh.position (双精度) 平移回世界位置 —— 直接把 6371 km 量级的世界坐标塞进 Float32
// 会有 0.5 m 量化台阶, 把 0.16 m 的贴地抬升和跑道标线全部搅成锯齿/破洞。
import * as THREE from 'three';

const lin = (c) => Math.pow(c, 2.2);

// 配色 (sRGB)
const C_ASPHALT = [0.205, 0.215, 0.232];
const C_GRASS_A = [0.565, 0.605, 0.370];
const C_GRASS_B = [0.510, 0.552, 0.332];
const C_GRASS_EDGE = [0.385, 0.425, 0.250];
const C_WHITE = [0.87, 0.88, 0.86];

export function buildAirstrips(world, airports) {
  const R = world.radiusKm * 1000;
  const pads = new Map();
  for (const p of (world.pads || [])) if (p.air) pads.set(p.id, p);

  const group = new THREE.Group();
  group.name = 'airstrips';
  let mat = null, lightMat = null;

  for (const ap of (airports || [])) {
    const P = pads.get(ap.id);
    if (!P) continue;
    const halfL = P.halfL, halfW = Math.max(6.5, P.halfW);
    const asphalt = ap.surface === 'asphalt';
    // M19: 低空贴地 0.16 m 在粗/细瓦片过渡与 logdepth 下会被地形遮挡成绿三角斑, 抬至 1.0 m
    const LIFT = 1.0, M = LIFT + 0.12;
    const ox = P.cx * R, oy = P.cy * R, oz = P.cz * R; // 起降点中心的世界坐标 (双精度)

    const pos = [], nor = [], col = [], idx = [];
    let nv = 0;

    // 在坡面切平面 (沿跑道 along 米, 侧向 side 米) 处放一个顶点: 球面方向归一化后抬到 R + padH + lift
    const pushV = (along, side, lift, c) => {
      let x = P.cx + (P.fx * along + P.sx * side) / R;
      let y = P.cy + (P.fy * along + P.sy * side) / R;
      let z = P.cz + (P.fz * along + P.sz * side) / R;
      const l = 1 / Math.hypot(x, y, z); x *= l; y *= l; z *= l;
      const r = R + P.h + lift;
      pos.push(x * r - ox, y * r - oy, z * r - oz);
      nor.push(x, y, z);
      col.push(lin(c[0]), lin(c[1]), lin(c[2]));
      return nv++;
    };
    // a0<a1, s0<s1 的四边形; (f, s, c) 为右手系 → 逆序绕向朝外
    const quad = (a0, a1, s0, s1, lift, c) => {
      const v0 = pushV(a0, s0, lift, c), v1 = pushV(a1, s0, lift, c);
      const v2 = pushV(a1, s1, lift, c), v3 = pushV(a0, s1, lift, c);
      idx.push(v0, v1, v2, v0, v2, v3);
    };

    if (asphalt) {
      // 沥青跑道面 (沿长分 12 段、横向 2 段贴球面)
      const nA = 12, nS = 2;
      for (let i = 0; i < nA; i++) {
        const a0 = -halfL + (2 * halfL * i) / nA, a1 = -halfL + (2 * halfL * (i + 1)) / nA;
        for (let j = 0; j < nS; j++) {
          const s0 = -halfW + (2 * halfW * j) / nS, s1 = -halfW + (2 * halfW * (j + 1)) / nS;
          quad(a0, a1, s0, s1, LIFT, C_ASPHALT);
        }
      }
      // 中线虚线 (30 m 实 / 20 m 空, 宽 0.9 m)
      for (let a = -halfL + 72; a < halfL - 72 - 8; a += 50) {
        quad(a, Math.min(a + 30, halfL - 72), -0.45, 0.45, M, C_WHITE);
      }
      // 两端入口条纹 (每侧 4 条, 长 26 m, 宽 1.0 m)
      for (const end of [-1, 1]) {
        const a0 = end < 0 ? -halfL + 9 : halfL - 9 - 26, a1 = a0 + 26;
        for (const sgn of [-1, 1]) {
          for (let q = 0; q < 4; q++) {
            const sC = sgn * (2.5 + q * 1.55);
            quad(a0, a1, sC - 0.5, sC + 0.5, M, C_WHITE);
          }
        }
      }
      // 瞄准点 (距两端约 300 m, 左右各一块 3.2 × 44 m)
      for (const end of [-1, 1]) {
        const ac = end * (halfL - Math.min(300, halfL * 0.34));
        for (const sgn of [-1, 1]) quad(ac - 22, ac + 22, sgn * 4.3 - 1.6, sgn * 4.3 + 1.6, M, C_WHITE);
      }
      // 跑道边线
      for (const sgn of [-1, 1]) {
        const sC = sgn * (halfW - 0.85);
        quad(-halfL + 2, halfL - 2, sC - 0.3, sC + 0.3, M, C_WHITE);
      }
    } else {
      // 草地跑道: 30 m 割草明暗条纹 + 两侧深色边带 (与草甸区分)
      const stripe = 30;
      let k = 0;
      for (let a0 = -halfL; a0 < halfL - 0.1; a0 += stripe, k++) {
        const a1 = Math.min(halfL, a0 + stripe);
        const c = (k & 1) ? C_GRASS_B : C_GRASS_A;
        for (let j = 0; j < 2; j++) {
          const s0 = -halfW + halfW * j, s1 = s0 + halfW;
          quad(a0, a1, s0, s1, LIFT, c);
        }
      }
      for (const sgn of [-1, 1]) {
        const sC = sgn * (halfW - 0.35);
        quad(-halfL, halfL, sC - 0.35, sC + 0.35, LIFT + 0.02, C_GRASS_EDGE);
      }
      // 两端入口白色条纹 (每侧 4 条, 长 18 m, 宽 0.8 m)
      for (const end of [-1, 1]) {
        const a0 = end < 0 ? -halfL + 6 : halfL - 6 - 18, a1 = a0 + 18;
        for (const sgn of [-1, 1]) {
          for (let q = 0; q < 4; q++) {
            const sC = sgn * (2.2 + q * 1.35);
            quad(a0, a1, sC - 0.4, sC + 0.4, LIFT + 0.08, C_WHITE);
          }
        }
      }
      // 跑道边白色标桩 (每 120 m 一个)
      const stepM = 120;
      for (let a = -halfL + 12; a <= halfL - 12 + 0.1; a += stepM) {
        for (const sgn of [-1, 1]) {
          const sC = sgn * (halfW - 0.35);
          quad(a - 0.7, a + 0.7, sC - 0.7, sC + 0.7, LIFT + 0.32, C_WHITE);
        }
      }
    }

    // M16: 起降点周边简易设施 — 停机坪 / 机库 / 风向袋, 让起降点不再只是一条孤零零的跑道
    // 全部落在场坪 48 m 全平区内 (side <= halfW + 40), 使用同一双精度局部坐标顶面
    const C_APRON = [0.30, 0.31, 0.31];
    const C_WALL = [0.74, 0.73, 0.69];
    const C_ROOF = [0.40, 0.27, 0.23];
    const C_SOCK = [0.88, 0.34, 0.12];
    const box = (a0, a1, s0, s1, h0, h1, cw, cr) => {
      const b0 = pushV(a0, s0, h0, cw), b1 = pushV(a1, s0, h0, cw), b2 = pushV(a1, s1, h0, cw), b3 = pushV(a0, s1, h0, cw);
      const t0 = pushV(a0, s0, h1, cw), t1 = pushV(a1, s0, h1, cw), t2 = pushV(a1, s1, h1, cw), t3 = pushV(a0, s1, h1, cw);
      idx.push(b0, b1, t1, b0, t1, t0, b1, b2, t2, b1, t2, t1);
      idx.push(b2, b3, t3, b2, t3, t2, b3, b0, t0, b3, t0, t3);
      const r0 = pushV(a0, s0, h1, cr), r1 = pushV(a1, s0, h1, cr), r2 = pushV(a1, s1, h1, cr), r3 = pushV(a0, s1, h1, cr);
      idx.push(r0, r1, r2, r0, r2, r3);
    };
    // 停机坪 (跑道左侧靠入口)
    quad(-halfL * 0.58, -halfL * 0.18, halfW + 2, halfW + 38, LIFT + 0.03, C_APRON);
    // 机库 A (双坡感: 顶板偏红褐, 浅灰墙)
    box(-halfL * 0.55, -halfL * 0.38, halfW + 8, halfW + 30, 0.22, 7.5, C_WALL, C_ROOF);
    // 机库 B (跑道另一侧小机库)
    box(-halfL * 0.34, -halfL * 0.20, -(halfW + 28), -(halfW + 9), 0.22, 6.0, C_WALL, C_ROOF);
    // 风向袋 (细杆 + 橙白飘带)
    const sa = halfL * 0.22, ss = halfW + 14;
    box(sa - 0.15, sa + 0.15, ss - 0.15, ss + 0.15, 0.22, 6.5, C_WALL, C_WALL);
    quad(sa - 0.25, sa + 2.6, ss - 0.45, ss + 0.45, 6.4, C_SOCK);

    // M17: 滑行道与场站细节 —— 停机坪连跑道的两条联络道 + 黄色滑行中线 + 站房/塔台 + 停放机影
    const C_TAXI = [0.27, 0.27, 0.26], C_YELLOW = [0.82, 0.66, 0.16];
    const C_GLASS = [0.30, 0.43, 0.52], C_PARK = [0.82, 0.83, 0.82], C_TRIM = [0.68, 0.20, 0.16];
    for (const ta of [-halfL * 0.50, -halfL * 0.22]) {
      quad(ta - 8, ta + 8, halfW + 0.5, halfW + 40, LIFT + 0.01, C_TAXI);
      quad(ta - 0.22, ta + 0.22, halfW + 2, halfW + 38, M + 0.01, C_YELLOW);
    }
    // 站房 + 塔台 (停机坪后侧)
    box(-halfL * 0.14, halfL * 0.04, halfW + 14, halfW + 34, 0.22, 4.4, [0.78, 0.76, 0.71], C_ROOF);
    box(-halfL * 0.06, halfL * 0.01, halfW + 22, halfW + 31, 4.4, 11.0, C_WALL, C_GLASS);
    // 停机坪上的停放机影 (白色机身 + 翼 + 垂尾, 不遮挡跑道)
    const pa = -halfL * 0.27, ps = halfW + 20;
    box(pa - 2.0, pa + 2.4, ps - 0.7, ps + 0.7, 0.35, 2.4, C_PARK, C_PARK);
    quad(pa - 0.9, pa + 0.9, ps - 5.0, ps + 5.0, 1.25, C_PARK);
    quad(pa - 2.0, pa - 1.2, ps - 0.18, ps + 0.18, 2.9, C_TRIM);
    // 停机位黄线
    quad(pa - 0.18, pa + 0.18, halfW + 4, halfW + 34, M + 0.02, C_YELLOW);

    // 跑道边灯 / 入口灯 (独立无光照材质, 黄昏与夜航可见)
    const lp = [], ln = [], lc = [], li = [];
    let nl = 0;
    const lpush = (a, s, lift, c) => {
      let x = P.cx + (P.fx * a + P.sx * s) / R;
      let y = P.cy + (P.fy * a + P.sy * s) / R;
      let z = P.cz + (P.fz * a + P.sz * s) / R;
      const l = 1 / Math.hypot(x, y, z); x *= l; y *= l; z *= l;
      const r = R + P.h + lift;
      lp.push(x * r - ox, y * r - oy, z * r - oz);
      ln.push(x, y, z);
      lc.push(lin(c[0]), lin(c[1]), lin(c[2]));
      return nl++;
    };
    const lquad = (a0, a1, s0, s1, lift, c) => {
      const v0 = lpush(a0, s0, lift, c), v1 = lpush(a1, s0, lift, c);
      const v2 = lpush(a1, s1, lift, c), v3 = lpush(a0, s1, lift, c);
      li.push(v0, v1, v2, v0, v2, v3);
    };
    const C_LW = [1.0, 0.94, 0.72], C_LG = [0.38, 1.0, 0.48], C_LR = [1.0, 0.28, 0.22];
    for (let a = -halfL + 24; a <= halfL - 24; a += 120) {
      for (const sgn of [-1, 1]) {
        const sC = sgn * (halfW + 1.2);
        lquad(a - 0.45, a + 0.45, sC - 0.45, sC + 0.45, LIFT + 0.55, C_LW);
      }
    }
    for (const end of [-1, 1]) {
      const aE = end * (halfL - 2);
      for (let q = -3; q <= 3; q++) lquad(aE - 0.7, aE + 0.7, q * 2.1 - 0.45, q * 2.1 + 0.45, LIFT + 0.55, C_LG);
      lquad(aE - 0.7, aE + 0.7, halfW + 1.2 - 0.45, halfW + 1.2 + 0.45, LIFT + 0.55, C_LR);
      lquad(aE - 0.7, aE + 0.7, -(halfW + 1.2) - 0.45, -(halfW + 1.2) + 0.45, LIFT + 0.55, C_LR);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setIndex(idx);
    // M6 修正: 包围球中心必须放在跑道实际位置 (mesh.position 在半径 R 的海平面上, 顶点再沿径向抬 P.h+lift),
    // 旧代码把球心放在 (0,0,0) 即海平面 → 场坪海拔高于 ~600 m 的起降点, 相机在球外, 整条跑道被视锥剔除 (隐形)
    const bc = P.h + 0.2;
    const bsR = Math.hypot(halfL, halfW + 44) + 18;
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(P.cx * bc, P.cy * bc, P.cz * bc), bsR);
    if (!mat) {
      mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide,
        polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
      mat.name = 'shanhai-airstrip';
      lightMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide });
      lightMat.name = 'shanhai-airstrip-lights';
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'airstrip:' + ap.id;
    mesh.position.set(ox, oy, oz);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.frustumCulled = true;
    group.add(mesh);
    // 边灯独立网格 (无光照, 黄昏/夜航可见)
    const lgeo = new THREE.BufferGeometry();
    lgeo.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    lgeo.setAttribute('normal', new THREE.Float32BufferAttribute(ln, 3));
    lgeo.setAttribute('color', new THREE.Float32BufferAttribute(lc, 3));
    lgeo.setIndex(li);
    lgeo.boundingSphere = new THREE.Sphere(new THREE.Vector3(P.cx * bc, P.cy * bc, P.cz * bc), bsR);
    const lmesh = new THREE.Mesh(lgeo, lightMat);
    lmesh.name = 'airstrip-lights:' + ap.id;
    lmesh.position.set(ox, oy, oz);
    lmesh.matrixAutoUpdate = false;
    lmesh.updateMatrix();
    lmesh.frustumCulled = true;
    lmesh.renderOrder = 2;
    group.add(lmesh);
  }
  return group;
}
