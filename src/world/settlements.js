// 山海界 · 聚落与乡居 (M17): 在起降点周边的缓坡地带生成农舍/院落, 让机场与道路沿线有人烟
// 每个聚落一个局部 Float32 网格 + mesh.position 双精度平移 (避免 R=6371 km 下 0.5 m 量化台阶);
// 逐栋按 world.heightAt 采样 4 角高差, 只落在缓坡且不压跑道/不落水的地块上。
import * as THREE from 'three';

const lin = (c) => Math.pow(c, 2.2);
const DEG = Math.PI / 180;

function hash1(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

export function createSettlements(world, airports) {
  const R = world.radiusKm * 1000;
  const pads = new Map();
  for (const p of (world.pads || [])) if (p.air) pads.set(p.id, p);
  const group = new THREE.Group();
  group.name = 'settlements';
  let mat = null;
  let houses = 0, villages = 0;

  // 球面方向基 (东 E / 北 N)
  const basis = (d) => {
    const el = Math.hypot(d.x, d.z) || 1;
    const ex = -d.z / el, ez = d.x / el;
    const nx = -d.y * ex, ny = el, nz = -d.y * ez;
    return { ex, ey: 0, ez, nx, ny, nz };
  };
  const offsetDir = (c, b, along, side, out) => {
    const x = c.x + (b.ex * side + b.nx * along) / R;
    const y = c.y + (b.ny * along) / R;
    const z = c.z + (b.ez * side + b.nz * along) / R;
    const l = 1 / Math.hypot(x, y, z);
    out.x = x * l; out.y = y * l; out.z = z * l;
    return out;
  };

  const tmp = { x: 0, y: 0, z: 0 };
  for (let ai = 0; ai < (airports || []).length; ai++) {
    const ap = airports[ai];
    const P = pads.get(ap.id);
    if (!P) continue;
    const seed = ai * 131 + 17;
    const base = world.sample(ap.lat, ap.lon);
    const warm = base.temp > 16, wet = base.moist > 0.55;
    // 区域建筑配色: 温暖湿润 -> 白墙青瓦/红瓦; 干冷 -> 石墙褐瓦
    const wall = warm ? [0.82, 0.79, 0.72] : [0.64, 0.62, 0.58];
    const wall2 = warm ? [0.74, 0.68, 0.60] : [0.56, 0.54, 0.50];
    const roof = wet ? [0.36, 0.28, 0.24] : [0.52, 0.33, 0.24];
    const yard = [0.44, 0.40, 0.32];

    // 每个机场尝试 2 个聚落, 位于场坪外 320..1100 m (避开跑道/净空走廊)
    for (let v = 0; v < 2; v++) {
      const ang = hash1(seed + v * 7.3) * Math.PI * 2;
      const dist = 380 + hash1(seed + v * 11.1) * 620;
      const vx = P.cx + (P.fx * Math.cos(ang) * dist + P.sx * Math.sin(ang) * dist) / R;
      const vy = P.cy + (P.fy * Math.cos(ang) * dist + P.sy * Math.sin(ang) * dist) / R;
      const vz = P.cz + (P.fz * Math.cos(ang) * dist + P.sz * Math.sin(ang) * dist) / R;
      const vl = 1 / Math.hypot(vx, vy, vz);
      const c = { x: vx * vl, y: vy * vl, z: vz * vl };
      const b = basis(c);
      const ox = c.x * R, oy = c.y * R, oz = c.z * R;
      const pos = [], nor = [], col = [], idx = [];
      let nv = 0;
      const pushV = (along, side, h, cc) => {
        offsetDir(c, b, along, side, tmp);
        const r = R + h;
        pos.push(tmp.x * r - ox, tmp.y * r - oy, tmp.z * r - oz);
        nor.push(tmp.x, tmp.y, tmp.z);
        col.push(lin(cc[0]), lin(cc[1]), lin(cc[2]));
        return nv++;
      };
      const quad = (a0, a1, s0, s1, h, cc) => {
        const v0 = pushV(a0, s0, h, cc), v1 = pushV(a1, s0, h, cc);
        const v2 = pushV(a1, s1, h, cc), v3 = pushV(a0, s1, h, cc);
        idx.push(v0, v1, v2, v0, v2, v3);
      };
      const box = (a0, a1, s0, s1, h0, h1, cw, cr) => {
        const b0 = pushV(a0, s0, h0, cw), b1 = pushV(a1, s0, h0, cw), b2 = pushV(a1, s1, h0, cw), b3 = pushV(a0, s1, h0, cw);
        const t0 = pushV(a0, s0, h1, cw), t1 = pushV(a1, s0, h1, cw), t2 = pushV(a1, s1, h1, cw), t3 = pushV(a0, s1, h1, cw);
        idx.push(b0, b1, t1, b0, t1, t0, b1, b2, t2, b1, t2, t1);
        idx.push(b2, b3, t3, b2, t3, t2, b3, b0, t0, b3, t0, t3);
        const m = (h0 + h1) * 0.5;
        const r0 = pushV(a0, s0, m, cr), r1 = pushV(a1, s0, m, cr), r2 = pushV(a1, s1, m, cr), r3 = pushV(a0, s1, m, cr);
        const ridge = pushV((a0 + a1) * 0.5, (s0 + s1) * 0.5, h1 + 1.4, cr);
        idx.push(r0, r1, ridge, r1, r2, ridge, r2, r3, ridge, r3, r0, ridge);
      };

      let built = 0;
      const nTry = 18;
      for (let k = 0; k < nTry && built < 10; k++) {
        const a = (hash1(seed + v * 31 + k * 3.1) - 0.5) * 180;
        const s = (hash1(seed + v * 43 + k * 5.7) - 0.5) * 180;
        offsetDir(c, b, a, s, tmp);
        const h0 = world.heightDir(tmp.x, tmp.y, tmp.z);
        if (h0 < 2 || h0 > 2600) continue;
        // 4 角高差检查: 地形起伏 <= 1.8 m 才放房子 (避免悬空或半埋)
        let mx = -1e9, mn = 1e9;
        for (const [da, ds] of [[-8, -8], [8, -8], [8, 8], [-8, 8]]) {
          offsetDir(c, b, a + da, s + ds, tmp);
          const h = world.heightDir(tmp.x, tmp.y, tmp.z);
          if (h > mx) mx = h; if (h < mn) mn = h;
        }
        if (mx - mn > 1.8) continue;
        const w = 7 + hash1(seed + k * 9.3) * 4, l = 9 + hash1(seed + k * 13.7) * 5;
        const hh = 3.4 + hash1(seed + k * 17.1) * 1.4;
        const cw = (k & 1) ? wall : wall2;
        quad(a - l * 0.85, a + l * 0.85, s - w * 0.9, s + w * 0.9, h0 + 0.14, yard);
        box(a - l * 0.5, a + l * 0.5, s - w * 0.5, s + w * 0.5, h0, h0 + hh, cw, roof);
        built++;
      }
      if (!built) continue;
      villages++; houses += built;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
      geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      geo.setIndex(idx);
      geo.computeBoundingSphere(); // 局部原点在 c*R, 高海拔村落顶点在 c*(R+h), 不可硬编码球心
      if (geo.boundingSphere) geo.boundingSphere.radius += 30;
      if (!mat) {
        mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide });
        mat.name = 'shanhai-settlement';
      }
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'settlement:' + ap.id + ':' + v;
      mesh.position.set(ox, oy, oz);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.frustumCulled = true;
      group.add(mesh);
    }
  }
  group.userData = { villages, houses };
  return group;
}
