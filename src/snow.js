import { clamp, lerp, smoothstep, fbm2, ridged2, valueNoise2, hash2 } from './noise.js';

/* ============================================================
   雪岭冰川 (Snow / Frozen Peaks)
   冰川 U 形谷 + 冰封湖链 + 险峻雪峰岩壁 + 积雪针叶林 + 山谷木屋
   ============================================================ */

const CELL = 260;
const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

/* ---------------- 谷地 / 冰湖链 中心线 ---------------- */
function valleyCore(z, seed) {
  const vx = Math.sin(z * 0.000105 + seed * 0.0006) * 430
    + Math.sin(z * 0.00029 + seed * 0.0011 + 2.1) * 160
    + (valueNoise2(z * 0.00085, 2.7, seed + 611) - 0.5) * 130;
  const ln = valueNoise2(z * 0.00017, 4.5, seed + 620)
    + (valueNoise2(z * 0.00052, 1.5, seed + 621) - 0.5) * 0.20;
  const lake = smoothstep(0.48, 0.64, ln);
  const rx = vx + Math.sin(z * 0.0010 + seed * 0.004) * 55 + Math.sin(z * 0.0025 + 0.4) * 24;
  const rHalf = Math.max(20, 30 + lake * 430
    + (valueNoise2(z * 0.0021, 1.2, seed + 650) - 0.5) * 26
    + (valueNoise2(z * 0.00068, 3.7, seed + 651) - 0.5) * 30);
  return { vx, rx, lake, rHalf };
}
export const snowRiverX = (z, seed) => valleyCore(z, seed).rx;
export const snowLakeMask = (z, seed) => valleyCore(z, seed).lake;

/* ---------------- 地形高度 ---------------- */
export function snowHeight(x, z, seed) {
  const p = valleyCore(z, seed);
  const dx = x - p.vx;
  const ad = Math.abs(dx);
  const widthN = valueNoise2(z * 0.00031, dx >= 0 ? 2.2 : 6.8, seed + 640);
  const w = 960 + widthN * 480;
  let h = 12 + (fbm2(x * 0.0011, z * 0.0011, seed + 31, 2) - 0.5) * 26;

  // 谷坡
  const t1 = smoothstep(w, w + 900, ad);
  if (t1 > 0) {
    const low = ridged2(x * 0.00058, z * 0.00058, seed + 71, 2);
    const roll = (valueNoise2(x * 0.0026, z * 0.0026, seed + 93) - 0.5) * 26;
    h += t1 * (70 + low * 190 + roll);
  }
  // 主山体: 更险峻, 峰顶可达 ~2300m
  const t2 = smoothstep(w + 420, w + 3300, ad);
  if (t2 > 0) {
    const r1 = ridged2(x * 0.00016, z * 0.00016, seed + 83, 4);
    const r2 = ridged2(x * 0.00055 + 11.3, z * 0.00055 - 3.2, seed + 87, 3);
    const r3 = ridged2(x * 0.0016 + 3.3, z * 0.0016 + 6.9, seed + 89, 2);
    const r4 = ridged2(x * 0.0036 + 1.7, z * 0.0036 + 8.4, seed + 95, 2);
    const mass = fbm2(x * 0.000082, z * 0.000082, seed + 57, 3);
    const peak = 360 + Math.pow(r1, 1.24) * 1480 + r2 * 220 + r3 * 96 + r4 * 130 + mass * 620;
    h += Math.pow(t2, 0.9) * peak;
    h += t2 * (fbm2(x * 0.004, z * 0.004, seed + 91, 2) - 0.5) * 34;
  }
  // 冰河 / 冰湖盆下切
  const rd = Math.abs(x - p.rx);
  if (rd < p.rHalf + 64) {
    const ch = 1 - smoothstep(p.rHalf * 0.45, p.rHalf + 56, rd);
    if (ch > 0) {
      const bed = -12 - p.lake * 8 - ch * 5;
      h = lerp(h, bed, ch);
    }
  }
  return h;
}

/* ---------------- 森林分布因子 ---------------- */
export function snowForestFactor(x, z, h, g, seed) {
  if (h < 5 || h > 780) return 0;
  const ns = valueNoise2(x * 0.0010, z * 0.0010, seed + 141) * 0.65
    + valueNoise2(x * 0.0027, z * 0.0027, seed + 142) * 0.35;
  const clear = smoothstep(0.30, 0.44, ns);
  const band = smoothstep(5, 22, h) * (1 - smoothstep(560, 780, h));
  const steep = 1 - smoothstep(0.60, 0.95, g);
  return clear * band * steep;
}

/* ---------------- 顶点基色 (线性空间) ---------------- */
export function snowColor(x, z, h, slope, seed, out) {
  const g = slope * 1.25;
  const moist = valueNoise2(x * 0.0011, z * 0.0011, seed + 777);
  const patch = fbm2(x * 0.0022, z * 0.0022, seed + 311, 2) - 0.5;
  const fine = valueNoise2(x * 0.011, z * 0.011, seed + 313) - 0.5;
  const drift = fbm2(x * 0.0009, z * 0.0045, seed + 317, 2) - 0.5;
  let r, gC, b;
  if (h < 0.4) {
    // 冰下河床
    r = 0.42; gC = 0.55; b = 0.64;
  } else {
    const sh = smoothstep(0.35, 0.75, moist);
    r = lerp(0.86, 0.92, sh) + patch * 0.030 + drift * 0.055 + fine * 0.018;
    gC = lerp(0.89, 0.93, sh) + patch * 0.028 + drift * 0.045 + fine * 0.018;
    b = lerp(0.95, 0.96, sh) + patch * 0.020 + drift * 0.025 + fine * 0.014;
    // 雪薄处微露枯草苔
    const thin = smoothstep(0.63, 0.80, fbm2(x * 0.0016, z * 0.0016, seed + 419, 2));
    r = lerp(r, 0.62, thin * 0.32); gC = lerp(gC, 0.64, thin * 0.32); b = lerp(b, 0.60, thin * 0.32);
    // 林下积雪略暗偏蓝
    const ff = snowForestFactor(x, z, h, g, seed) * 0.85;
    if (ff > 0) { r = lerp(r, 0.66, ff); gC = lerp(gC, 0.74, ff); b = lerp(b, 0.82, ff); }
  }
  // 陡坡裸岩
  const rock = smoothstep(0.42, 0.74, g + patch * 0.16 + smoothstep(1200, 1800, h) * 0.10);
  if (rock > 0) {
    const rk = 0.30 + patch * 0.12 + (moist - 0.5) * 0.10;
    r = lerp(r, rk * 1.02, rock); gC = lerp(gC, rk * 1.0, rock); b = lerp(b, rk * 1.06, rock);
  }
  const shade = 0.90 + valueNoise2(x * 0.004, z * 0.004, seed + 5) * 0.18;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}

/* ---------------- 散布 ---------------- */
const SNOW_SPRUCE_TINTS = [0xffffff, 0xeef4f8, 0xe2ecf4, 0xf4f8fc, 0xd8e6f0, 0xe8f0ea, 0xdce8f2];
const ROCK_TINTS = [0x6a6864, 0x7a7670, 0x5c5a58, 0x807a72, 0x6e6a62];
const CABIN_WALL = [0x6a4e36, 0x7a5a3e, 0x5c4430, 0x846444];
const CABIN_ROOF = [0xe8eef4, 0xdce6ee, 0xf0f4f8, 0xd4e0ea];

const pick = (arr, h) => arr[Math.floor(h * arr.length) % arr.length];

export function genSnowCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  const cxm = X0 + 130, czm = Z0 + 130;
  const ch = snowHeight(cxm, czm, seed);
  const gx = (snowHeight(cxm + 42, czm, seed) - snowHeight(cxm - 42, czm, seed)) / 84;
  const gz = (snowHeight(cxm, czm + 42, seed) - snowHeight(cxm, czm - 42, seed)) / 84;
  const g = Math.hypot(gx, gz);

  // 积雪云杉林
  if (ch > 3 && ch < 780) {
    const ff = snowForestFactor(cxm, czm, ch, g, seed);
    if (ff > 0.02) {
      const n = Math.round(ff * 135 * (sc.lod ?? 1));
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 13 + i, cz * 17, seed + 83), rz = hash2(cx * 19, cz * 23 + i, seed + 97);
        const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
        const clump = valueNoise2(tx * 0.0066, tz * 0.0066, seed + 147);
        const keep = 0.08 + 0.95 * smoothstep(0.32, 0.46, clump);
        if (hash2(cx * 3 + i * 7, cz * 5 + i * 11, seed + 149) > keep) continue;
        const gh = snowHeight(tx, tz, seed);
        if (gh < 4.5 || gh > 780) continue;
        const r = hash2(i + cx * 3, cz * 5, seed + 101);
        const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
        const hgt = 14 + r2 * 15;
        out.snowspruce.push({
          x: tx, y: gh - 0.25, z: tz, sx: hgt * (0.42 + r * 0.08), sy: hgt / 2, sz: hgt * (0.42 + r * 0.08),
          ry: r2 * 6.28, c: pick(SNOW_SPRUCE_TINTS, r * 9),
        });
      }
    }
  }

  // 雪滩 / 湖畔雪石
  if (ch > 2.5 && ch < 60 && g < 0.28) {
    const nb = Math.floor(hash2(cx * 7, cz * 13, seed + 161) * (ch < 14 ? 3.2 : 1.5) * (sc.lod ?? 1));
    for (let i = 0; i < nb; i++) {
      const rx = hash2(cx * 17 + i, cz * 19, seed + 163), rz = hash2(cx * 23, cz * 29 + i, seed + 167);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      const h = snowHeight(x, z, seed);
      if (h < 0.6 || h > 60) continue;
      const s = 0.8 + rx * 2.2;
      out.rock.push({
        x, y: h + s * 0.12, z, sx: s, sy: s * (0.5 + rz * 0.3), sz: s * (0.8 + rx * 0.35),
        ry: rz * 6.28, c: pick(ROCK_TINTS, rz * 11),
      });
      // 顶部积雪
      out.rock.push({
        x: x + s * 0.05, y: h + s * 0.55, z: z - s * 0.03, sx: s * 0.82, sy: s * 0.30, sz: s * 0.78,
        ry: rz * 6.28, c: 0xe8eff6,
      });
    }
  }

  // 高山雪岩
  if (ch > 480 && ch < 2000 && g > 0.38) {
    const nrz = Math.floor(hash2(cx, cz, seed + 151) * 3.4 * (sc.lod ?? 1));
    for (let i = 0; i < nrz; i++) {
      const rx = hash2(cx * 3 + i, cz * 7, seed + 151), rz = hash2(cx * 11, cz * 5 + i, seed + 157);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      const h = snowHeight(x, z, seed);
      if (h < 480) continue;
      const s = 2.6 + rx * 6.5;
      out.rock.push({
        x, y: h + s * 0.15, z, sx: s, sy: s * (0.62 + rz * 0.35), sz: s * (0.8 + rx * 0.3),
        ry: rz * 6.28, c: pick(ROCK_TINTS, rz * 11),
      });
    }
  }

  // 冰湖畔小木屋
  if (ch > 6 && ch < 70 && g < 0.26 && h0 > 0.93) {
    const nHouses = 1 + Math.floor(hash2(cx, cz, seed + 611) * 3);
    for (let i = 0; i < nHouses; i++) {
      const zz = Z0 + 30 + hash2(cx * 5 + i, cz * 7, seed + 613) * (CELL - 60);
      const side = hash2(cx + i, cz * 3, seed + 617) > 0.5 ? 1 : -1;
      const tx = snowRiverX(zz, seed) + side * (70 + hash2(cx + i * 3, cz, seed + 619) * 140);
      const th = snowHeight(tx, zz, seed);
      if (th < 5.5 || th > 72) continue;
      const w = 9 + hash2(i, cx * 3, seed + 623) * 5;
      const d = 7.5 + hash2(i, cz * 3, seed + 631) * 4;
      const wh = 4.6 + hash2(cx + i, cz + i, seed + 641) * 2.0;
      const ry = (hash2(i, cx, seed + 643) - 0.5) * 0.5;
      out.house.push({ x: tx, y: th + wh / 2 - 0.35, z: zz, sx: w, sy: wh, sz: d, ry, c: pick(CABIN_WALL, hash2(i, cx + cz, seed + 647)) });
      out.roof.push({ x: tx, y: th + wh - 0.5, z: zz, sx: w * 1.24, sy: 3.6 + wh * 0.24, sz: d * 1.24, ry, c: pick(CABIN_ROOF, hash2(i, cx + cz, seed + 653)) });
    }
  }
}
