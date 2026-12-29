import { clamp, lerp, smoothstep, pSin, pNoise1, pNoise2, pFbm2, pRidged2, wrapDelta, wrapI, WORLD_P } from './noise.js';

/* ============================================================
   阳光都市 (City / Sunshine City)
   沿航程每 18km 一座滨河城市: 市中心塔楼群 + 街区 + 郊区住宅带 + 乡野
   宽河道穿城而过, 城市台地与远山雪线框住天际线
   ============================================================ */

/* 城市河道中心线 + 半宽 (河道穿过城市台地, 两岸石砌驳岸) */
export function metroRiverX(z, seed) {
  return pSin(z, 0.00019, seed * 0.0006) * 700
    + pSin(z, 0.00047, seed * 0.0011 + 2.0) * 300
    + (pNoise1(z, 0.00095, seed + 941) - 0.5) * 120;
}
export function metroRiverHalf(z, seed) {
  return 58 + pNoise1(z, 0.00075, seed + 943) * 48 + pSin(z, 0.0016, 0.7) * 10;
}

/* 城市分布: 环面世界均匀 3 座城 (间距 P/3 = 16384) */
export const CITY_SPACING = WORLD_P / 3;
export const CITY_Z0 = 7000;
export const CITY_COUNT = 3;
export function cityInfo(x, z, seed) {
  const k0 = Math.round((z - CITY_Z0) / CITY_SPACING);
  let best = null;
  for (let dk = -1; dk <= 1; dk++) {
    const k = k0 + dk;
    const kk = wrapI(k, CITY_COUNT);
    const cz = CITY_Z0 + k * CITY_SPACING;
    const cx = Math.sin(kk * 2.7 + seed * 0.001) * 760;
    const d = Math.hypot(wrapDelta(x - cx), wrapDelta(z - cz));
    if (!best || d < best.d) best = { d, cx, cz, k };
  }
  const d = best.d;
  const kind = d < 1150 ? 'core' : d < 2550 ? 'urban' : d < 4300 ? 'suburb' : 'none';
  return { kind, d, cx: best.cx, cz: best.cz, k: best.k, plateau: 24 };
}

export function metroRiverMask(x, z, seed) {
  const rd = Math.abs(wrapDelta(x - metroRiverX(z, seed)));
  const hw = metroRiverHalf(z, seed);
  return 1 - smoothstep(hw * 0.58, hw + 28, rd);
}

export function metroHeight(x, z, seed) {
  let h = 26 + (pFbm2(x, z, seed + 11, 0.00035, 4) - 0.5) * 120;
  h += (pFbm2(x, z, seed + 17, 0.0011, 2) - 0.5) * 16;
  // 远方山脉: 框住城市天际线
  const edge = smoothstep(8200, 19500, Math.abs(wrapDelta(x)));
  if (edge > 0) {
    const r = pRidged2(x, z, seed + 83, 0.00022, 4);
    const r2 = pRidged2(x, z, seed + 87, 0.0007, 3);
    h += edge * (200 + Math.pow(r, 1.25) * 1350 + r2 * 150);
  }
  const c = cityInfo(x, z, seed);
  if (c.kind !== 'none') h = lerp(h, c.plateau, smoothstep(5200, 4300, c.d));
  const rx = metroRiverX(z, seed), hw = metroRiverHalf(z, seed);
  const rd = Math.abs(wrapDelta(x - rx));
  if (rd < hw + 32) {
    const ch = 1 - smoothstep(hw * 0.55, hw + 26, rd);
    if (ch > 0) h = lerp(h, -11, ch);
  }
  return h;
}

const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

export function metroColor(x, z, h, slope, seed, out) {
  const g = slope * 1.25;
  const moist = pNoise2(x, z, seed + 777, 0.0011);
  const patch = pFbm2(x, z, seed + 311, 0.0022, 2) - 0.5;
  const fine = pNoise2(x, z, seed + 313, 0.011) - 0.5;
  const c = cityInfo(x, z, seed);
  let r, gC, b;
  if (h < 0.4) {
    // 河床湿石
    r = 0.115 + fine * 0.03; gC = 0.13 + fine * 0.03; b = 0.125 + fine * 0.025;
  } else if (c.kind === 'none') {
    // 乡野: 草甸牧场 + 田块 + 林地斑块
    const field = pFbm2(x, z, seed + 411, 0.0009, 2);
    const dry = smoothstep(0.38, 0.72, moist);
    r = lerp(0.215, 0.335, dry) + patch * 0.07 + fine * 0.026;
    gC = lerp(0.31, 0.335, dry) + patch * 0.075 + fine * 0.03;
    b = lerp(0.11, 0.15, dry) + patch * 0.032 + fine * 0.012;
    // 田块色差
    const fld = smoothstep(0.5, 0.62, field);
    r = lerp(r, 0.56, fld * 0.45); gC = lerp(gC, 0.48, fld * 0.45); b = lerp(b, 0.26, fld * 0.45);
    // 林地斑块
    const wood = smoothstep(0.52, 0.64, pFbm2(x, z, seed + 421, 0.0016, 2));
    r = lerp(r, 0.095, wood * 0.85); gC = lerp(gC, 0.155, wood * 0.85); b = lerp(b, 0.072, wood * 0.85);
    // 河岸草带
    if (h < 2.6) {
      const t = smoothstep(2.1, 0.4, h);
      const pg = 0.40 + patch * 0.09 + fine * 0.04;
      r = lerp(r, pg, t); gC = lerp(gC, pg * 0.95, t); b = lerp(b, pg * 0.84, t);
    }
  } else if (c.kind === 'core') {
    // 市中心: 暖灰铺装广场 / 人行地面
    const v = 0.535 + patch * 0.06 + fine * 0.025;
    r = v + 0.012; gC = v + 0.008; b = v - 0.004;
    const lawn = smoothstep(0.55, 0.70, pFbm2(x, z, seed + 431, 0.004, 2));
    r = lerp(r, 0.27, lawn * 0.6); gC = lerp(gC, 0.37, lawn * 0.6); b = lerp(b, 0.19, lawn * 0.6);
  } else if (c.kind === 'urban') {
    // 城区: 铺装街块 ↔ 草坪街心
    const v = 0.46 + patch * 0.07 + fine * 0.025;
    const lawn = smoothstep(0.42, 0.62, pFbm2(x, z, seed + 433, 0.0022, 2));
    r = lerp(v + 0.012, 0.275, lawn); gC = lerp(v + 0.010, 0.375, lawn); b = lerp(v, 0.195, lawn);
    r += moist * 0.02;
  } else {
    // 郊区: 草坪院落
    const dry = smoothstep(0.40, 0.75, moist);
    r = lerp(0.245, 0.345, dry) + patch * 0.07 + fine * 0.026;
    gC = lerp(0.355, 0.375, dry) + patch * 0.07 + fine * 0.03;
    b = lerp(0.165, 0.20, dry) + patch * 0.03 + fine * 0.012;
  }
  // 城市河岸: 石砌驳岸带
  if (c.kind !== 'none' && h > 0.3 && h < 5.8) {
    const hw = metroRiverHalf(z, seed);
    const quay = 1 - smoothstep(hw + 2, hw + 24, Math.abs(wrapDelta(x - metroRiverX(z, seed))));
    const st = 0.42 + patch * 0.08 + fine * 0.05;
    r = lerp(r, st * 1.04, quay * 0.85); gC = lerp(gC, st, quay * 0.85); b = lerp(b, st * 0.92, quay * 0.85);
  }
  // 陡坡 / 远山岩壁
  const rock = smoothstep(0.46, 0.80, g + patch * 0.16 + smoothstep(760, 1100, h) * 0.14);
  if (rock > 0) {
    const rk = 0.35 + patch * 0.13 + (moist - 0.5) * 0.10;
    r = lerp(r, rk * 0.98, rock); gC = lerp(gC, rk, rock); b = lerp(b, rk * 0.96, rock);
  }
  const shade = 0.88 + pNoise2(x, z, seed + 5, 0.004) * 0.20;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}
