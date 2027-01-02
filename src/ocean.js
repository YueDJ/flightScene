// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import { clamp, lerp, smoothstep, pNoise2, pFbm2, pRidged2, wrapDelta, wrapI, hash2 } from './noise.js';

/* ============================================================
   蔚蓝大洋 (Ocean / Azure Ocean)
   群岛海域: 主岛锚点 + 噪声离岛, 白沙环礁 / 碧绿浅滩 / 火山岩丘 / 椰林丛林
   ============================================================ */

const CELL = 256;
const ANCHOR_P = 12288;
const ANCHOR_N = 4;
const ANCHOR_COUNT = ANCHOR_N * ANCHOR_N;
const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

export function oceanAnchor(k, seed) {
  const kk = wrapI(k, ANCHOR_COUNT);
  const gx = kk % ANCHOR_N, gz = (kk / ANCHOR_N) | 0;
  const cx = (gx + 0.5) * ANCHOR_P + (hash2(kk, 1, seed + 5) - 0.5) * 5000;
  const cz = (gz + 0.5) * ANCHOR_P + (hash2(kk, 2, seed + 7) - 0.5) * 5000;
  const r = 1400 + hash2(kk, 3, seed + 9) * 900;
  return { cx, cz, r };
}

/* 岛屿掩码 0..1 (0 = 外海) */
function islandMask(x, z, seed) {
  let m = 0;
  const isl = pFbm2(x, z, seed + 999, 0.000115, 3);
  if (isl > 0.54) m = smoothstep(0.54, 0.78, isl);
  const gx0 = Math.floor(x / ANCHOR_P), gz0 = Math.floor(z / ANCHOR_P);
  for (let dzs = -1; dzs <= 1; dzs++) {
    for (let dxs = -1; dxs <= 1; dxs++) {
      const k = wrapI(gz0 + dzs, ANCHOR_N) * ANCHOR_N + wrapI(gx0 + dxs, ANCHOR_N);
      const a = oceanAnchor(k, seed);
      const dx = wrapDelta(x - a.cx), dz = wrapDelta(z - a.cz);
      const d2 = dx * dx + dz * dz;
      if (d2 < a.r * a.r) {
        const t = 1 - smoothstep(a.r * 0.28, a.r, Math.sqrt(d2));
        if (t > m) m = t;
      }
    }
  }
  return m;
}

export function oceanHeight(x, z, seed) {
  const rough = (pFbm2(x, z, seed + 149, 0.00045, 3) - 0.5) * 34;
  const m = islandMask(x, z, seed);
  if (m < 0.001) return -58 + rough;
  const ridge = pRidged2(x, z, seed + 207, 0.00072, 3);
  const mass = pFbm2(x, z, seed + 211, 0.0012, 2) - 0.5;
  const inland = smoothstep(0.56, 0.94, m);
  let h = -18 + m * 40;
  h += inland * (70 + Math.pow(ridge, 1.25) * 300 + mass * 60);
  h += inland * (pNoise2(x, z, seed + 219, 0.0032) - 0.5) * 10;
  if (m < 0.30) h = lerp(-34 + rough * 0.4, h, m / 0.30);
  return h;
}

export function oceanColor(x, z, h, slope, seed, out) {
  const g = slope * 1.25;
  const moist = pNoise2(x, z, seed + 777, 0.0012);
  const patch = pFbm2(x, z, seed + 311, 0.0024, 2) - 0.5;
  const fine = pNoise2(x, z, seed + 313, 0.011) - 0.5;
  let r, gC, b;
  if (h < 0.3) {
    // 海床: 浅滩白沙 → 深水暗礁/海草, 透过清澈浅水呈现青绿
    const d = -h;
    const sandR = 0.84 + fine * 0.04, sandG = 0.78 + fine * 0.04, sandB = 0.60 + fine * 0.04;
    const deepR = 0.20, deepG = 0.34, deepB = 0.36;
    const t = smoothstep(2.0, 20.0, d);
    r = lerp(sandR, deepR, t) + patch * 0.06;
    gC = lerp(sandG, deepG, t) + patch * 0.06;
    b = lerp(sandB, deepB, t) + patch * 0.05;
    // 珊瑚 / 海草斑块
    const reef = smoothstep(0.56, 0.76, pFbm2(x, z, seed + 331, 0.0042, 2)) * smoothstep(1.0, 4.0, d) * (1 - smoothstep(10, 20, d));
    r = lerp(r, 0.34, reef * 0.65); gC = lerp(gC, 0.38, reef * 0.65); b = lerp(b, 0.28, reef * 0.65);
  } else if (h < 6.4) {
    // 白沙滩
    const t = smoothstep(0.2, 6.2, h);
    const v = 0.92 + patch * 0.06 + fine * 0.03;
    r = lerp(0.95, 0.84, t) * v; gC = lerp(0.90, 0.79, t) * v; b = lerp(0.74, 0.61, t) * v;
  } else {
    // 海岛植被: 浓绿丛林 ↔ 暖干草坡
    const dry = smoothstep(0.42, 0.78, moist);
    r = lerp(0.185, 0.315, dry) + patch * 0.07 + fine * 0.028;
    gC = lerp(0.335, 0.355, dry) + patch * 0.07 + fine * 0.030;
    b = lerp(0.12, 0.16, dry) + patch * 0.03 + fine * 0.012;
    const lush = smoothstep(30, 9, h);
    r = lerp(r, 0.15, lush * 0.4); gC = lerp(gC, 0.30, lush * 0.4); b = lerp(b, 0.10, lush * 0.4);
  }
  // 陡坡火山岩壁 (仅极陡处露出)
  const rock = smoothstep(0.66, 0.94, g + patch * 0.14);
  if (rock > 0) {
    const rk = 0.30 + patch * 0.12 + (moist - 0.5) * 0.08;
    r = lerp(r, rk * 1.04, rock); gC = lerp(gC, rk * 0.98, rock); b = lerp(b, rk * 0.92, rock);
  }
  const shade = 0.90 + pNoise2(x, z, seed + 5, 0.004) * 0.20;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}

const PALM_TINTS = [0xffffff, 0xf2f6e2, 0xe4efd2, 0xf6f2dc, 0xdcebc8, 0xeef4da];
const JUNGLE_TINTS = [0xffffff, 0xe8f2d8, 0xd6e8c4, 0xf0f4de, 0xcfe4ba, 0xe2efce, 0xdce8c0];
const LEAF_LUSH = [0x3c6a3c, 0x467444, 0x35623a, 0x4f7c48, 0x3e6e40, 0x588048];
const ROCKS = [0x6f6a62, 0x7f7a70, 0x5c5852, 0x8a8276, 0x6a6660];
const BEACH_ROCKS = [0x9a958a, 0xa8a296, 0x8a8378];
const HUT_WALL = [0xc8a878, 0xb89468, 0xd2b488, 0x9a7a54];
const HUT_ROOF = [0xb09058, 0x9a7c4a, 0xc4a468, 0x8a6e44];
const pick = (arr, h) => arr[Math.floor(h * arr.length) % arr.length];

export function genOceanCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  const cxm = X0 + CELL / 2, czm = Z0 + CELL / 2;
  const ch = oceanHeight(cxm, czm, seed);
  if (ch < -6) return; // 深海外海不散布
  const gx = (oceanHeight(cxm + 42, czm, seed) - oceanHeight(cxm - 42, czm, seed)) / 84;
  const gz = (oceanHeight(cxm, czm + 42, seed) - oceanHeight(cxm, czm - 42, seed)) / 84;
  const g = Math.hypot(gx, gz);

  // 椰林: 沿海岸与低地带状分布
  if (!sc.skipTrees && ch > 2.0 && ch < 32 && g < 0.3) {
    const ns = pNoise2(cxm, czm, seed + 141, 0.004) * 0.6 + pNoise2(cxm, czm, seed + 142, 0.011) * 0.4;
    const ff = smoothstep(0.26, 0.46, ns);
    if (ff > 0.02) {
      const n = Math.round(ff * 64 * (sc.lod ?? 1));
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 13 + i, cz * 17, seed + 83), rz = hash2(cx * 19, cz * 23 + i, seed + 97);
        const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
        const gh = oceanHeight(tx, tz, seed);
        if (gh < 2.4 || gh > 30) continue;
        const r = hash2(i + cx * 3, cz * 5, seed + 101);
        const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
        const hgt = 11 + r2 * 7;
        out.palm.push({ x: tx, y: gh - 0.2, z: tz, sx: hgt * (0.72 + r * 0.14), sy: hgt / 2, sz: hgt * (0.72 + r * 0.14), ry: r2 * 6.28, c: pick(PALM_TINTS, r * 9) });
      }
    }
  }

  // 岛内丛林阔叶林
  if (!sc.skipTrees && ch > 9 && ch < 420 && g < 0.62) {
    const ns = pNoise2(cxm, czm, seed + 151, 0.0028) * 0.6 + pNoise2(cxm, czm, seed + 152, 0.0075) * 0.4;
    const ff = smoothstep(0.28, 0.46, ns) * (1 - smoothstep(0.55, 0.78, g));
    if (ff > 0.02) {
      const n = Math.round(ff * 92 * (sc.lod ?? 1));
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 11 + i, cz * 15, seed + 83), rz = hash2(cx * 17, cz * 21 + i, seed + 97);
        const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
        const clump = pNoise2(tx, tz, seed + 147, 0.006);
        if (hash2(cx * 3 + i * 7, cz * 5 + i * 11, seed + 149) > 0.10 + 0.9 * smoothstep(0.32, 0.46, clump)) continue;
        const gh = oceanHeight(tx, tz, seed);
        if (gh < 7 || gh > 420) continue;
        const r = hash2(i + cx * 3, cz * 5, seed + 101);
        const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
        const hgt = 11 + r2 * 9;
        const w = hgt * (0.60 + r * 0.16);
        out.broadleaf.push({ x: tx, y: gh - 0.25, z: tz, sx: w, sy: hgt / 2, sz: w, ry: r2 * 6.28, c: pick(JUNGLE_TINTS, r * 9) });
      }
    }
  }

  // 海滩灌木 (低矮团簇)
  if (ch > 3.5 && ch < 16 && g < 0.3) {
    const nb = Math.floor(hash2(cx * 5, cz * 7, seed + 155) * 8 * (sc.lod ?? 1));
    for (let i = 0; i < nb; i++) {
      const rx = hash2(cx * 19 + i, cz * 23, seed + 157), rz = hash2(cx * 29, cz * 31 + i, seed + 159);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      const h = oceanHeight(x, z, seed);
      if (h < 3.2 || h > 16) continue;
      const r = hash2(i, cx + cz, seed + 161);
      const s = 1.8 + r * 2.4;
      out.canopy.push({ x, y: h + s * 0.55, z, sx: s, sy: s * 0.72, sz: s, ry: rz * 6.28, c: pick(LEAF_LUSH, r * 9) });
    }
  }

  // 礁石 / 火山岩 / 海蚀柱
  if (ch > -2.5 && ch < 26) {
    const nr = Math.floor(hash2(cx * 7, cz * 13, seed + 161) * 2.6 * (sc.lod ?? 1));
    for (let i = 0; i < nr; i++) {
      const rx = hash2(cx * 17 + i, cz * 19, seed + 163), rz = hash2(cx * 23, cz * 29 + i, seed + 167);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      const h = oceanHeight(x, z, seed);
      if (h < -1.5 || h > 26) continue;
      const s = 0.8 + rx * 2.4 + (h < 2 ? 0.8 : 0);
      out.rock.push({
        x, y: h + s * 0.15, z, sx: s, sy: s * (0.6 + rz * 0.4), sz: s * (0.8 + rx * 0.35),
        ry: rz * 6.28, c: pick(h < 4 ? BEACH_ROCKS : ROCKS, rz * 11),
      });
    }
  }
  if (ch > 20 && g > 0.5) {
    const nrz = Math.floor(hash2(cx, cz, seed + 151) * 3.0 * (sc.lod ?? 1));
    for (let i = 0; i < nrz; i++) {
      const rx = hash2(cx * 3 + i, cz * 7, seed + 151), rz = hash2(cx * 11, cz * 5 + i, seed + 157);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      const h = oceanHeight(x, z, seed);
      if (h < 20) continue;
      const s = 2.2 + rx * 5.5;
      out.rock.push({ x, y: h + s * 0.16, z, sx: s, sy: s * (0.62 + rz * 0.35), sz: s * (0.8 + rx * 0.3), ry: rz * 6.28, c: pick(ROCKS, rz * 11) });
    }
  }

  // 海滩茅屋
  if (ch > 3.0 && ch < 9 && g < 0.18 && h0 > 0.955) {
    const zz = Z0 + 40 + hash2(cx * 5, cz * 7, seed + 613) * (CELL - 80);
    const tx = X0 + 60 + hash2(cx * 7, cz * 9, seed + 617) * (CELL - 120);
    const th = oceanHeight(tx, zz, seed);
    if (th > 2.8 && th < 10) {
      const w = 6.5 + hash2(cx, cz, seed + 623) * 2.5, d = 5.5 + hash2(cx, cz, seed + 631) * 2;
      const ry = hash2(cx, cz, seed + 643) * 0.8;
      out.house.push({ x: tx, y: th + 1.8, z: zz, sx: w, sy: 3.6, sz: d, ry, c: pick(HUT_WALL, hash2(cx, cz, seed + 647)) });
      out.roof.push({ x: tx, y: th + 3.35, z: zz, sx: w * 1.35, sy: 3.0, sz: d * 1.4, ry, c: pick(HUT_ROOF, hash2(cx, cz, seed + 653)) });
    }
  }
}

/* 锚点岛屿上的地标点位: 灯塔 + 帆船 (按锚点 k 确定性查找, 供 world 放置) */
export function oceanProps(sc, k) {
  const seed = sc.seed;
  const a = oceanAnchor(k, seed);
  let light = null;
  const boats = [];
  // 灯塔: 在岛屿近岸高处找一个点 (h 8..40)
  for (let ring = 0; ring < 5 && !light; ring++) {
    const rr = a.r * (0.60 + ring * 0.065);
    for (let j = 0; j < 10; j++) {
      const ang = hash2(k * 7 + ring, j, seed + 881) * 6.283;
      const x = a.cx + Math.cos(ang) * rr, z = a.cz + Math.sin(ang) * rr;
      const h = oceanHeight(x, z, seed);
      if (h > 7 && h < 36) {
        const gx = (oceanHeight(x + 20, z, seed) - oceanHeight(x - 20, z, seed)) / 40;
        const gz = (oceanHeight(x, z + 20, seed) - oceanHeight(x, z - 20, seed)) / 40;
        if (Math.hypot(gx, gz) < 0.45) { light = { x, y: h, z }; break; }
      }
    }
  }
  // 帆船: 优先岛周浅水区, 找不到则逐环外扩到近海, 保证每座岛都有帆船
  for (let ring = 0; ring < 4 && boats.length < 2; ring++) {
    for (let j = 0; j < 16 && boats.length < 2; j++) {
      const ang = hash2(k * 3 + j + ring * 17, 5, seed + 883) * 6.283;
      const rr = a.r * (0.82 + ring * 0.5 + hash2(k + j, 9 + ring, seed + 885) * 0.55);
      const x = a.cx + Math.cos(ang) * rr, z = a.cz + Math.sin(ang) * rr;
      const h = oceanHeight(x, z, seed);
      const deepOK = ring < 2 ? h < -2.0 && h > -22 : h < -1.0 && h > -70;
      if (deepOK) {
        if (boats.every(b => Math.hypot(b.x - x, b.z - z) > 260)) {
          boats.push({ x, z, yaw: hash2(j, k, seed + 887) * 1.4 - 0.7 });
        }
      }
    }
  }
  return { light, boats };
}
