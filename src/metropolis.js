import { clamp, lerp, smoothstep, fbm2, ridged2, valueNoise2, hash2 } from './noise.js';

/* ============================================================
   阳光都市 (City / Sunshine City)
   沿航程每 18km 一座滨河城市: 市中心塔楼群 + 街区 + 郊区住宅带 + 乡野
   宽河道穿城而过, 城市台地与远山雪线框住天际线
   ============================================================ */

/* 城市河道中心线 + 半宽 (河道穿过城市台地, 两岸石砌驳岸) */
export function metroRiverX(z, seed) {
  return Math.sin(z * 0.00019 + seed * 0.0006) * 700
    + Math.sin(z * 0.00047 + seed * 0.0011 + 2.0) * 300
    + (valueNoise2(z * 0.00095, 3.3, seed + 941) - 0.5) * 120;
}
export function metroRiverHalf(z, seed) {
  return 58 + valueNoise2(z * 0.00075, 2.1, seed + 943) * 48 + Math.sin(z * 0.0016 + 0.7) * 10;
}

/* 城市分布: 沿航程每 18km 一座城 */
export function cityInfo(x, z, seed) {
  const k = Math.round((z - 7000) / 18000);
  const cz = 7000 + k * 18000;
  const cx = Math.sin(k * 2.7 + seed * 0.001) * 760;
  const d = Math.hypot(x - cx, z - cz);
  const kind = d < 1150 ? 'core' : d < 2550 ? 'urban' : d < 4300 ? 'suburb' : 'none';
  return { kind, d, cx, cz, k, plateau: 24 };
}

export function metroRiverMask(x, z, seed) {
  const rd = Math.abs(x - metroRiverX(z, seed));
  const hw = metroRiverHalf(z, seed);
  return 1 - smoothstep(hw * 0.58, hw + 28, rd);
}

export function metroHeight(x, z, seed) {
  let h = 26 + (fbm2(x * 0.00035, z * 0.00035, seed + 11, 4) - 0.5) * 120;
  h += (fbm2(x * 0.0011, z * 0.0011, seed + 17, 2) - 0.5) * 16;
  // 远方山脉: 框住城市天际线
  const edge = smoothstep(8200, 19500, Math.abs(x));
  if (edge > 0) {
    const r = ridged2(x * 0.00022, z * 0.00022, seed + 83, 4);
    const r2 = ridged2(x * 0.0007, z * 0.0007, seed + 87, 3);
    h += edge * (200 + Math.pow(r, 1.25) * 1350 + r2 * 150);
  }
  const c = cityInfo(x, z, seed);
  if (c.kind !== 'none') h = lerp(h, c.plateau, smoothstep(5200, 4300, c.d));
  const rx = metroRiverX(z, seed), hw = metroRiverHalf(z, seed);
  const rd = Math.abs(x - rx);
  if (rd < hw + 32) {
    const ch = 1 - smoothstep(hw * 0.55, hw + 26, rd);
    if (ch > 0) h = lerp(h, -11, ch);
  }
  return h;
}

const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

export function metroColor(x, z, h, slope, seed, out) {
  const g = slope * 1.25;
  const moist = valueNoise2(x * 0.0011, z * 0.0011, seed + 777);
  const patch = fbm2(x * 0.0022, z * 0.0022, seed + 311, 2) - 0.5;
  const fine = valueNoise2(x * 0.011, z * 0.011, seed + 313) - 0.5;
  const c = cityInfo(x, z, seed);
  let r, gC, b;
  if (h < 0.4) {
    // 河床湿石
    r = 0.115 + fine * 0.03; gC = 0.13 + fine * 0.03; b = 0.125 + fine * 0.025;
  } else if (c.kind === 'none') {
    // 乡野: 草甸牧场 + 田块 + 林地斑块
    const field = fbm2(x * 0.0009, z * 0.0009, seed + 411, 2);
    const dry = smoothstep(0.38, 0.72, moist);
    r = lerp(0.215, 0.335, dry) + patch * 0.07 + fine * 0.026;
    gC = lerp(0.31, 0.335, dry) + patch * 0.075 + fine * 0.03;
    b = lerp(0.11, 0.15, dry) + patch * 0.032 + fine * 0.012;
    // 田块色差
    const fld = smoothstep(0.5, 0.62, field);
    r = lerp(r, 0.56, fld * 0.45); gC = lerp(gC, 0.48, fld * 0.45); b = lerp(b, 0.26, fld * 0.45);
    // 林地斑块
    const wood = smoothstep(0.52, 0.64, fbm2(x * 0.0016, z * 0.0016, seed + 421, 2));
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
    const lawn = smoothstep(0.55, 0.70, fbm2(x * 0.004, z * 0.004, seed + 431, 2));
    r = lerp(r, 0.27, lawn * 0.6); gC = lerp(gC, 0.37, lawn * 0.6); b = lerp(b, 0.19, lawn * 0.6);
  } else if (c.kind === 'urban') {
    // 城区: 铺装街块 ↔ 草坪街心
    const v = 0.46 + patch * 0.07 + fine * 0.025;
    const lawn = smoothstep(0.42, 0.62, fbm2(x * 0.0022, z * 0.0022, seed + 433, 2));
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
    const quay = 1 - smoothstep(hw + 2, hw + 24, Math.abs(x - metroRiverX(z, seed)));
    const st = 0.42 + patch * 0.08 + fine * 0.05;
    r = lerp(r, st * 1.04, quay * 0.85); gC = lerp(gC, st, quay * 0.85); b = lerp(b, st * 0.92, quay * 0.85);
  }
  // 陡坡 / 远山岩壁
  const rock = smoothstep(0.46, 0.80, g + patch * 0.16 + smoothstep(760, 1100, h) * 0.14);
  if (rock > 0) {
    const rk = 0.35 + patch * 0.13 + (moist - 0.5) * 0.10;
    r = lerp(r, rk * 0.98, rock); gC = lerp(gC, rk, rock); b = lerp(b, rk * 0.96, rock);
  }
  const shade = 0.88 + valueNoise2(x * 0.004, z * 0.004, seed + 5) * 0.20;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}
