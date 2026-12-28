import { clamp, lerp, smoothstep, fbm2, ridged2, valueNoise2, hash2 } from './noise.js';
import { scenicX } from './scenic.js';

/* ============================================================
   翡翠森林 (Forest / Emerald Forest)
   连绵起伏的林海丘陵 + 林间空地 + 湖链河流 + 林间公路 + 木屋营地
   ============================================================ */

const CELL = 260;
const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

function valleyCore(z, seed) {
  const vx = Math.sin(z * 0.00012 + seed * 0.0007) * 520
    + Math.sin(z * 0.00033 + seed * 0.0012 + 1.7) * 180
    + (valueNoise2(z * 0.0009, 3.1, seed + 911) - 0.5) * 140;
  const ln = valueNoise2(z * 0.00018, 2.5, seed + 920)
    + (valueNoise2(z * 0.00055, 4.5, seed + 921) - 0.5) * 0.20;
  const lake = smoothstep(0.50, 0.66, ln);
  const rx = vx + Math.sin(z * 0.0011 + seed * 0.004) * 55 + Math.sin(z * 0.0027 + 0.5) * 24;
  const rHalf = Math.max(18, 26 + lake * 390
    + (valueNoise2(z * 0.0022, 1.2, seed + 950) - 0.5) * 24
    + (valueNoise2(z * 0.0007, 3.7, seed + 951) - 0.5) * 30);
  return { vx, rx, lake, rHalf };
}
export const forestRiverX = (z, seed) => valleyCore(z, seed).rx;
export const forestLakeMask = (z, seed) => valleyCore(z, seed).lake;

export function forestHeight(x, z, seed) {
  const p = valleyCore(z, seed);
  const dx = x - p.vx;
  const ad = Math.abs(dx);

  // 起伏丘陵
  let h = 54 + (fbm2(x * 0.00040, z * 0.00040, seed + 51, 4) - 0.35) * 250;
  h += ridged2(x * 0.00085, z * 0.00085, seed + 71, 3) * 62;
  h += (valueNoise2(x * 0.0022, z * 0.0022, seed + 93) - 0.5) * 22;
  // 远处高地山脊, 框住林海地平线
  const far = smoothstep(2300, 6800, ad);
  if (far > 0) {
    h += far * (110 + Math.pow(ridged2(x * 0.00028, z * 0.00028, seed + 83, 4), 1.2) * 560);
  }
  // 河谷草甸缓坡
  const rd = Math.abs(x - p.rx);
  const near = 1 - smoothstep(p.rHalf + 40, p.rHalf + 720, rd);
  if (near > 0) h = lerp(h, 26 + (fbm2(x * 0.0011, z * 0.0011, seed + 31, 2) - 0.5) * 18, near * 0.86);
  // 河槽 / 湖盆下切
  if (rd < p.rHalf + 64) {
    const ch = 1 - smoothstep(p.rHalf * 0.45, p.rHalf + 56, rd);
    if (ch > 0) {
      const bed = -11 - p.lake * 8 - ch * 5;
      h = lerp(h, bed, ch);
    }
  }
  return h;
}

/* 森林覆盖因子 (地表着色与散布共用): 密集林海 + 林间草甸空地 */
export function forestFactor(x, z, h, g, seed) {
  if (h < 4 || h > 960) return 0;
  const ns = valueNoise2(x * 0.00082, z * 0.00082, seed + 141) * 0.62
    + valueNoise2(x * 0.0022, z * 0.0022, seed + 142) * 0.38;
  const clear = smoothstep(0.26, 0.38, ns);
  const steep = 1 - smoothstep(0.60, 0.95, g);
  const band = smoothstep(4, 12, h) * (1 - smoothstep(760, 950, h));
  return clear * steep * band;
}

export function forestColor(x, z, h, slope, seed, out) {
  const g = slope * 1.25;
  const moist = valueNoise2(x * 0.0010, z * 0.0010, seed + 777);
  const patch = fbm2(x * 0.0020, z * 0.0020, seed + 311, 2) - 0.5;
  const fine = valueNoise2(x * 0.011, z * 0.011, seed + 313) - 0.5;
  let r, gC, b;
  if (h < 0.4) {
    // 河床 / 湖底湿石
    r = 0.10 + fine * 0.03; gC = 0.16 + fine * 0.03; b = 0.14 + fine * 0.02;
  } else {
    const dry = smoothstep(0.36, 0.72, moist);
    const macro = valueNoise2(x * 0.00058, z * 0.00058, seed + 317) - 0.5;
    // 草甸: 明亮清新的翡翠绿 ↔ 暖草黄
    r = lerp(0.195, 0.305, dry) + patch * 0.065 + macro * 0.065 + fine * 0.026;
    gC = lerp(0.305, 0.340, dry) + patch * 0.070 + macro * 0.055 + fine * 0.030;
    b = lerp(0.110, 0.150, dry) + patch * 0.032 + macro * 0.024 + fine * 0.012;
    const straw = smoothstep(0.14, 0.33, patch + fine * 0.9) * (1 - dry * 0.45);
    r = lerp(r, 0.44, straw * 0.22); gC = lerp(gC, 0.40, straw * 0.22); b = lerp(b, 0.20, straw * 0.22);
    // 近水更湿润浓绿
    const lush = smoothstep(16, 2.5, h);
    r = lerp(r, 0.155, lush * 0.45); gC = lerp(gC, 0.27, lush * 0.45); b = lerp(b, 0.095, lush * 0.45);
    // 林下地表
    const ff = forestFactor(x, z, h, g, seed) * 0.95;
    if (ff > 0) { r = lerp(r, 0.075, ff); gC = lerp(gC, 0.132, ff); b = lerp(b, 0.058, ff); }
    // 岸线卵石带
    if (h < 2.4) {
      const t = smoothstep(1.9, 0.35, h);
      const pg = 0.35 + patch * 0.09 + fine * 0.04;
      r = lerp(r, pg, t); gC = lerp(gC, pg * 0.96, t); b = lerp(b, pg * 0.86, t);
    }
  }
  // 陡坡岩壁
  const rock = smoothstep(0.46, 0.80, g + patch * 0.16 + smoothstep(820, 1050, h) * 0.16);
  if (rock > 0) {
    const rk = 0.34 + patch * 0.13 + (moist - 0.5) * 0.10;
    r = lerp(r, rk * 0.98, rock); gC = lerp(gC, rk, rock); b = lerp(b, rk * 0.96, rock);
  }
  // 远山高处微雪
  if (h > 880) {
    const snow = smoothstep(900, 1080, h + fine * 60);
    r = lerp(r, 0.86, snow * 0.85); gC = lerp(gC, 0.89, snow * 0.85); b = lerp(b, 0.93, snow * 0.85);
  }
  const shade = 0.88 + valueNoise2(x * 0.004, z * 0.004, seed + 5) * 0.20;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}

const CAR_COLORS = [0x9a4a42, 0xb89a5a, 0x5a7a78, 0x6a7a5a, 0x4a6080, 0xd8d4cc, 0xa86a4a, 0x6a5a70, 0x2a2e34, 0xb0aca4];
const BROAD_TINTS = [0xffffff, 0xedf5dc, 0xdfeecc, 0xf4f6e2, 0xd4e8c4, 0xe6f0d0, 0xf0f0d4, 0xe2edd6];
const SPRUCE_TINTS = [0xffffff, 0xe6f0d8, 0xccdcc0, 0xf2f6e6, 0xb9d0b4, 0xd6e2c6, 0xc2d4ba, 0xe6e0c2];
const BIRCH_TINTS = [0xffffff, 0xf4f0cc, 0xdfe9c2, 0xe9e2b0];
const ROCKS = [0x8f8a80, 0x9a948a, 0x7c7a74, 0xa39a8c, 0x86837c];
const WET_ROCKS = [0x5c5a56, 0x67645e, 0x55534f, 0x6f6b63];
const CHALET_WALL = [0x8a6242, 0x9a7048, 0x765438, 0xb08a68, 0x6a4c34];
const CHALET_ROOF = [0x4e463e, 0x5c4436, 0x3f3b38, 0x6a5444];
const pick = (arr, h) => arr[Math.floor(h * arr.length) % arr.length];

export function genForestCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  const cxm = X0 + 130, czm = Z0 + 130;

  // 公路车辆
  const roadM = scenicX(czm, seed);
  if (roadM > X0 - 260 && roadM < X0 + CELL + 260 && hash2(cx, cz, seed + 211) > 0.34) {
    const nc = 1 + (hash2(cx, cz, seed + 213) > 0.66 ? 1 : 0);
    for (let i = 0; i < nc; i++) {
      out.car.push({
        scenic: true, oz: Z0, pos0: hash2(cx, cz + i, seed + 219) * CELL,
        dir: hash2(cx + i, cz, seed + 217) > 0.5 ? 1 : -1,
        speed: 10 + hash2(i, cz, seed + 223) * 8, y: 0,
        c: pick(CAR_COLORS, hash2(cx + cz, i, seed + 227)),
      });
    }
  }

  const ch = forestHeight(cxm, czm, seed);
  const gx = (forestHeight(cxm + 42, czm, seed) - forestHeight(cxm - 42, czm, seed)) / 84;
  const gz = (forestHeight(cxm, czm + 42, seed) - forestHeight(cxm, czm - 42, seed)) / 84;
  const g = Math.hypot(gx, gz);

  // 混合林海: 阔叶树为主, 云杉/白桦点缀; 亚格团簇 + 林间草甸空地
  if (ch > 3.5 && ch < 950) {
    const ff = forestFactor(cxm, czm, ch, g, seed);
    if (ff > 0.02) {
      const n = Math.round(ff * 170 * (sc.lod ?? 1));
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 13 + i, cz * 17, seed + 83), rz = hash2(cx * 19, cz * 23 + i, seed + 97);
        const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
        const clump = valueNoise2(tx * 0.0062, tz * 0.0062, seed + 147);
        const keep = 0.08 + 0.95 * smoothstep(0.30, 0.44, clump);
        if (hash2(cx * 3 + i * 7, cz * 5 + i * 11, seed + 149) > keep) continue;
        const gh = forestHeight(tx, tz, seed);
        if (gh < 4.2 || gh > 920) continue;
        if (Math.abs(tx - scenicX(tz, seed)) < 18) continue;
        const r = hash2(i + cx * 3, cz * 5, seed + 101);
        const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
        const gy = gh - 0.25;
        if (r < 0.11 && gh < 300) {
          const hgt = 11 + r2 * 7;
          out.birch.push({ x: tx, y: gy, z: tz, sx: hgt * 0.66, sy: hgt / 2, sz: hgt * 0.66, ry: r2 * 6.28, c: pick(BIRCH_TINTS, r * 11) });
        } else if (r < 0.30) {
          const hgt = 18 + r2 * 15;
          out.spruce.push({ x: tx, y: gy, z: tz, sx: hgt * 0.42, sy: hgt / 2, sz: hgt * 0.42, ry: r2 * 6.28, c: pick(SPRUCE_TINTS, r * 9) });
        } else {
          const hgt = 18 + r2 * 14;
          const w = hgt * (0.60 + r * 0.16);
          out.broadleaf.push({ x: tx, y: gy, z: tz, sx: w, sy: hgt / 2, sz: w, ry: r2 * 6.28, c: pick(BROAD_TINTS, r * 9) });
        }
      }
    }
  }

  // 草甸散石 / 河岸砾石
  if (ch > 3.5 && ch < 45 && g < 0.25) {
    const nb = Math.floor(hash2(cx * 7, cz * 13, seed + 161) * (ch < 16 ? 3.2 : 1.5) * (sc.lod ?? 1));
    for (let i = 0; i < nb; i++) {
      const rx = hash2(cx * 17 + i, cz * 19, seed + 163), rz = hash2(cx * 23, cz * 29 + i, seed + 167);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      if (Math.abs(x - scenicX(z, seed)) < 12) continue;
      const h = forestHeight(x, z, seed);
      if (h < 0.25 || h > 45) continue;
      const wet = h < 2.4;
      const s = (wet ? 0.65 : 1.1) + rx * (wet ? 1.2 : 2.0);
      out.rock.push({
        x, y: h + s * 0.12, z, sx: s, sy: s * (0.55 + rz * 0.3), sz: s * (0.8 + rx * 0.35),
        ry: rz * 6.28, c: wet ? pick(WET_ROCKS, rz * 11) : pick(ROCKS, rz * 11),
      });
    }
  }

  // 林间木屋营地 (湖畔 / 路旁)
  if (ch > 6 && ch < 80 && g < 0.28 && h0 > 0.90) {
    const nearRoad = Math.abs(cxm - scenicX(czm, seed)) < 500;
    const nearLake = valleyCore(czm, seed).lake > 0.25;
    if (nearRoad || nearLake) {
      const nHouses = 1 + Math.floor(hash2(cx, cz, seed + 611) * 3);
      for (let i = 0; i < nHouses; i++) {
        const zz = Z0 + 30 + hash2(cx * 5 + i, cz * 7, seed + 613) * (CELL - 60);
        const anchor = nearRoad ? scenicX(zz, seed) : forestRiverX(zz, seed);
        const side = hash2(cx + i, cz * 3, seed + 617) > 0.5 ? 1 : -1;
        const dist = nearRoad ? 34 + hash2(cx + i * 3, cz, seed + 619) * 56 : 80 + hash2(cx + i * 3, cz, seed + 619) * 120;
        const tx = anchor + side * dist;
        const th = forestHeight(tx, zz, seed);
        if (th < 5 || th > 85) continue;
        const w = 8.5 + hash2(i, cx * 3, seed + 623) * 4.5;
        const d = 7 + hash2(i, cz * 3, seed + 631) * 3.5;
        const wh = 4.2 + hash2(cx + i, cz + i, seed + 641) * 1.8;
        const ry = (hash2(i, cx, seed + 643) - 0.5) * 0.35;
        out.house.push({ x: tx, y: th + wh / 2 - 0.3, z: zz, sx: w, sy: wh, sz: d, ry, c: pick(CHALET_WALL, hash2(i, cx + cz, seed + 647)) });
        out.roof.push({ x: tx, y: th + wh - 0.45, z: zz, sx: w * 1.22, sy: 3.2 + wh * 0.22, sz: d * 1.22, ry, c: pick(CHALET_ROOF, hash2(i, cx + cz, seed + 653)) });
      }
    }
  }
}
