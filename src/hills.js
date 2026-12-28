import { clamp, lerp, smoothstep, fbm2, ridged2, valueNoise2, hash2 } from './noise.js';
import { scenicX } from './scenic.js';

/* ============================================================
   暮色丘陵 (Hills / Dusk Hills)
   连绵草丘 + 镜面大湖与湖心小岛 + 树丛 + 湖畔公路 + 风车与农舍
   ============================================================ */

const CELL = 260;
const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

function valleyCore(z, seed) {
  const vx = Math.sin(z * 0.00011 + seed * 0.0006) * 480
    + Math.sin(z * 0.00030 + seed * 0.0012 + 0.8) * 170
    + (valueNoise2(z * 0.00085, 2.7, seed + 811) - 0.5) * 130;
  const ln = valueNoise2(z * 0.00016, 2.2, seed + 820)
    + (valueNoise2(z * 0.00048, 5.1, seed + 821) - 0.5) * 0.18;
  const lake = smoothstep(0.41, 0.55, ln);
  const rx = vx + Math.sin(z * 0.00105 + seed * 0.004) * 52 + Math.sin(z * 0.0026 + 0.6) * 24;
  const rHalf = Math.max(22, 34 + lake * 640
    + (valueNoise2(z * 0.0020, 2.7, seed + 850) - 0.5) * 44
    + (valueNoise2(z * 0.00065, 4.1, seed + 851) - 0.5) * 46);
  return { vx, rx, lake, rHalf };
}
export const hillsRiverX = (z, seed) => valleyCore(z, seed).rx;
export const hillsLakeMask = (z, seed) => valleyCore(z, seed).lake;
export const hillsWaterHalf = (z, seed) => valleyCore(z, seed).rHalf;

export function hillsHeight(x, z, seed) {
  const p = valleyCore(z, seed);
  const dx = x - p.vx;
  const ad = Math.abs(dx);
  const widthN = valueNoise2(z * 0.00030, dx >= 0 ? 1.4 : 5.9, seed + 840);
  const w = 1000 + widthN * 520;
  let h = 14 + (fbm2(x * 0.0011, z * 0.0011, seed + 31, 2) - 0.5) * 28;

  // 连绵草丘: 起伏更饱满, 近谷处缓缓抬升
  const t1 = smoothstep(w * 0.62, w + 1350, ad);
  if (t1 > 0) {
    const roll = fbm2(x * 0.00042, z * 0.00042, seed + 53, 4);
    const ridge = ridged2(x * 0.00052, z * 0.00052, seed + 71, 3);
    const fine = (valueNoise2(x * 0.0024, z * 0.0024, seed + 93) - 0.5) * 20;
    h += t1 * (74 + roll * 520 + Math.pow(ridge, 1.35) * 300 + fine);
  }
  // 湖盆 / 河道下切
  const rd = Math.abs(x - p.rx);
  if (rd < p.rHalf + 70) {
    const ch = 1 - smoothstep(p.rHalf * 0.45, p.rHalf + 62, rd);
    if (ch > 0) {
      const bed = -12 - p.lake * 8 - ch * 6;
      h = lerp(h, bed, ch);
    }
  }
  // 湖心小岛
  if (h < -1.5) {
    const isl = valueNoise2(x * 0.0031, z * 0.0031, seed + 877) * 0.65
      + valueNoise2(x * 0.0072, z * 0.0072, seed + 878) * 0.35;
    const t = smoothstep(0.74, 0.86, isl);
    if (t > 0) h = Math.max(h, lerp(-1.5, 9, t));
  }
  return h;
}

/* 树丛分布因子 (团簇状, 大片开阔草坡之间点缀树林) */
export function hillsGroveFactor(x, z, h, g, seed) {
  if (h < 5.5 || h > 760) return 0;
  const ns = valueNoise2(x * 0.00095, z * 0.00095, seed + 141) * 0.60
    + valueNoise2(x * 0.0024, z * 0.0024, seed + 142) * 0.40;
  const clump = smoothstep(0.60, 0.73, ns);
  const band = smoothstep(5.5, 15, h) * (1 - smoothstep(600, 760, h));
  const steep = 1 - smoothstep(0.58, 0.92, g);
  return clump * band * steep;
}

export function hillsColor(x, z, h, slope, seed, out) {
  const g = slope * 1.25;
  const moist = valueNoise2(x * 0.0011, z * 0.0011, seed + 777);
  const patch = fbm2(x * 0.0022, z * 0.0022, seed + 311, 2) - 0.5;
  const fine = valueNoise2(x * 0.011, z * 0.011, seed + 313) - 0.5;
  let r, gC, b;
  if (h < 0.4) {
    r = 0.10 + fine * 0.03; gC = 0.15 + fine * 0.03; b = 0.13 + fine * 0.02;
  } else {
    const dry = smoothstep(0.38, 0.74, moist);
    const crest = smoothstep(150, 560, h);
    const macro = valueNoise2(x * 0.00060, z * 0.00060, seed + 317) - 0.5;
    // 草坡: 嫩绿 ↔ 暖干草金
    r = lerp(0.255, 0.405, dry) + patch * 0.075 + macro * 0.07 + fine * 0.026 + crest * 0.055;
    gC = lerp(0.355, 0.375, dry) + patch * 0.08 + macro * 0.062 + fine * 0.030 + crest * 0.03;
    b = lerp(0.135, 0.175, dry) + patch * 0.034 + macro * 0.026 + fine * 0.012;
    const straw = smoothstep(0.13, 0.32, patch + fine * 0.9) * (1 - dry * 0.42);
    r = lerp(r, 0.48, straw * 0.30); gC = lerp(gC, 0.43, straw * 0.30); b = lerp(b, 0.22, straw * 0.30);
    // 近水草甸更浓绿
    const lush = smoothstep(18, 2.5, h);
    r = lerp(r, 0.17, lush * 0.42); gC = lerp(gC, 0.28, lush * 0.42); b = lerp(b, 0.10, lush * 0.42);
    // 树林下地表
    const ff = hillsGroveFactor(x, z, h, g, seed) * 0.82;
    if (ff > 0) { r = lerp(r, 0.085, ff); gC = lerp(gC, 0.138, ff); b = lerp(b, 0.068, ff); }
    // 岸线卵石带
    if (h < 2.4) {
      const t = smoothstep(1.9, 0.35, h);
      const pg = 0.38 + patch * 0.09 + fine * 0.04;
      r = lerp(r, pg, t); gC = lerp(gC, pg * 0.96, t); b = lerp(b, pg * 0.86, t);
    }
  }
  // 陡坡岩壁
  const rock = smoothstep(0.46, 0.80, g + patch * 0.16 + smoothstep(480, 760, h) * 0.18);
  if (rock > 0) {
    const rk = 0.35 + patch * 0.13 + (moist - 0.5) * 0.10;
    r = lerp(r, rk * 0.98, rock); gC = lerp(gC, rk, rock); b = lerp(b, rk * 0.96, rock);
  }
  const shade = 0.88 + valueNoise2(x * 0.004, z * 0.004, seed + 5) * 0.22;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}

const CAR_COLORS = [0x9a4a42, 0xb89a5a, 0x5a7a78, 0x6a7a5a, 0x4a6080, 0xd8d4cc, 0xa86a4a, 0x6a5a70, 0x2a2e34, 0xb0aca4];
const BROAD_TINTS = [0xffffff, 0xf2f4dc, 0xe6eecf, 0xf8f2d8, 0xdce8c4, 0xecf0d0, 0xf4e8c8];
const SPRUCE_TINTS = [0xffffff, 0xe6f0d8, 0xccdcc0, 0xf2f6e6, 0xb9d0b4, 0xd6e2c6];
const BIRCH_TINTS = [0xffffff, 0xf4f0cc, 0xdfe9c2, 0xe9e2b0];
const ROCKS = [0x9a948a, 0xa39a8c, 0x8a847c, 0xaaa294, 0x8f8a80];
const WET_ROCKS = [0x5c5a56, 0x67645e, 0x55534f, 0x6f6b63];
const COT_WALL = [0xe0d4bc, 0xd8c8a8, 0xccb898, 0xe8dcc4, 0xc8a888];
const COT_ROOF = [0x8a5440, 0x6a5a4c, 0x4e6a62, 0x7a5644, 0x5c5048];
const pick = (arr, h) => arr[Math.floor(h * arr.length) % arr.length];

export function genHillsCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  const cxm = X0 + 130, czm = Z0 + 130;

  // 公路车辆
  const roadM = scenicX(czm, seed);
  if (roadM > X0 - 260 && roadM < X0 + CELL + 260 && hash2(cx, cz, seed + 211) > 0.44) {
    const nc = 1 + (hash2(cx, cz, seed + 213) > 0.74 ? 1 : 0);
    for (let i = 0; i < nc; i++) {
      out.car.push({
        scenic: true, oz: Z0, pos0: hash2(cx, cz + i, seed + 219) * CELL,
        dir: hash2(cx + i, cz, seed + 217) > 0.5 ? 1 : -1,
        speed: 10 + hash2(i, cz, seed + 223) * 7, y: 0,
        c: pick(CAR_COLORS, hash2(cx + cz, i, seed + 227)),
      });
    }
  }

  const ch = hillsHeight(cxm, czm, seed);
  const gx = (hillsHeight(cxm + 42, czm, seed) - hillsHeight(cxm - 42, czm, seed)) / 84;
  const gz = (hillsHeight(cxm, czm + 42, seed) - hillsHeight(cxm, czm - 42, seed)) / 84;
  const g = Math.hypot(gx, gz);

  // 树丛: 阔叶大乔木为主, 云杉/白桦点缀
  if (ch > 4.5 && ch < 720) {
    const ff = hillsGroveFactor(cxm, czm, ch, g, seed);
    if (ff > 0.02) {
      const n = Math.round(ff * 76 * (sc.lod ?? 1));
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 13 + i, cz * 17, seed + 83), rz = hash2(cx * 19, cz * 23 + i, seed + 97);
        const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
        const clump = valueNoise2(tx * 0.0065, tz * 0.0065, seed + 147);
        const keep = 0.10 + 0.94 * smoothstep(0.30, 0.45, clump);
        if (hash2(cx * 3 + i * 7, cz * 5 + i * 11, seed + 149) > keep) continue;
        const gh = hillsHeight(tx, tz, seed);
        if (gh < 4.5 || gh > 720) continue;
        if (Math.abs(tx - scenicX(tz, seed)) < 17) continue;
        const r = hash2(i + cx * 3, cz * 5, seed + 101);
        const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
        const gy = gh - 0.25;
        if (r < 0.14 && gh < 320) {
          const hgt = 12 + r2 * 8;
          out.birch.push({ x: tx, y: gy, z: tz, sx: hgt * 0.66, sy: hgt / 2, sz: hgt * 0.66, ry: r2 * 6.28, c: pick(BIRCH_TINTS, r * 11) });
        } else if (r < 0.34) {
          const hgt = 18 + r2 * 14;
          out.spruce.push({ x: tx, y: gy, z: tz, sx: hgt * 0.42, sy: hgt / 2, sz: hgt * 0.42, ry: r2 * 6.28, c: pick(SPRUCE_TINTS, r * 9) });
        } else {
          const hgt = 16 + r2 * 14;
          const w = hgt * (0.62 + r * 0.16);
          out.broadleaf.push({ x: tx, y: gy, z: tz, sx: w, sy: hgt / 2, sz: w, ry: r2 * 6.28, c: pick(BROAD_TINTS, r * 9) });
        }
      }
    } else if (ch > 12 && ch < 480 && g < 0.3 && hash2(cx, cz, seed + 173) > 0.86) {
      // 开阔草坡上的孤树
      const tx = X0 + hash2(cx * 7, cz * 11, seed + 175) * CELL;
      const tz = Z0 + hash2(cx * 13, cz * 5, seed + 177) * CELL;
      if (Math.abs(tx - scenicX(tz, seed)) > 18) {
        const gh = hillsHeight(tx, tz, seed);
        if (gh > 9 && gh < 520) {
          const r2 = hash2(cx, cz, seed + 179);
          const hgt = 17 + r2 * 11;
          const w = hgt * 0.72;
          out.broadleaf.push({ x: tx, y: gh - 0.25, z: tz, sx: w, sy: hgt / 2, sz: w, ry: r2 * 6.28, c: pick(BROAD_TINTS, r2 * 9) });
        }
      }
    }
  }

  // 草坡与湖畔散石
  if (ch > 3 && ch < 400 && g < 0.34) {
    const nb = Math.floor(hash2(cx * 7, cz * 13, seed + 161) * (ch < 14 ? 3.4 : 1.6) * (sc.lod ?? 1));
    for (let i = 0; i < nb; i++) {
      const rx = hash2(cx * 17 + i, cz * 19, seed + 163), rz = hash2(cx * 23, cz * 29 + i, seed + 167);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      if (Math.abs(x - scenicX(z, seed)) < 12) continue;
      const h = hillsHeight(x, z, seed);
      if (h < 0.25 || h > 400) continue;
      const wet = h < 2.4;
      const s = (wet ? 0.65 : 1.2) + rx * (wet ? 1.3 : 2.6);
      out.rock.push({
        x, y: h + s * 0.12, z, sx: s, sy: s * (0.55 + rz * 0.3), sz: s * (0.8 + rx * 0.35),
        ry: rz * 6.28, c: wet ? pick(WET_ROCKS, rz * 11) : pick(ROCKS, rz * 11),
      });
    }
  }

  // 湖畔小屋聚落
  if (ch > 6 && ch < 90 && g < 0.26 && h0 > 0.92) {
    const nHouses = 1 + Math.floor(hash2(cx, cz, seed + 611) * 3);
    for (let i = 0; i < nHouses; i++) {
      const zz = Z0 + 30 + hash2(cx * 5 + i, cz * 7, seed + 613) * (CELL - 60);
      const side = hash2(cx + i, cz * 3, seed + 617) > 0.5 ? 1 : -1;
      const wc = valleyCore(zz, seed);
      const tx = wc.rx + side * (wc.rHalf + 80 + hash2(cx + i * 3, cz, seed + 619) * 220);
      if (Math.abs(tx - scenicX(zz, seed)) < 22) continue;
      const th = hillsHeight(tx, zz, seed);
      if (th < 5.5 || th > 95) continue;
      const w = 8.5 + hash2(i, cx * 3, seed + 623) * 4.5;
      const d = 7 + hash2(i, cz * 3, seed + 631) * 3.5;
      const wh = 4.2 + hash2(cx + i, cz + i, seed + 641) * 1.8;
      const ry = (hash2(i, cx, seed + 643) - 0.5) * 0.5;
      out.house.push({ x: tx, y: th + wh / 2 - 0.3, z: zz, sx: w, sy: wh, sz: d, ry, c: pick(COT_WALL, hash2(i, cx + cz, seed + 647)) });
      out.roof.push({ x: tx, y: th + wh - 0.45, z: zz, sx: w * 1.24, sy: 3.4 + wh * 0.24, sz: d * 1.24, ry, c: pick(COT_ROOF, hash2(i, cx + cz, seed + 653)) });
    }
  }
}
