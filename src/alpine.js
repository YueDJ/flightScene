import { clamp, lerp, smoothstep, fbm2, ridged2, valueNoise2, hash2 } from './noise.js';

/* ============================================================
   旗舰自然场景 · 雪峰镜湖 (Alpine)
   冰川 U 形谷 + 湖链河流 + 雪峰岩壁 + 云杉/落叶松/白桦林海 + 湖畔公路
   所有函数只依赖 (x, z, seed), 供地形、水体、散布、着色器共享
   ============================================================ */

export const ALPINE_SNOWLINE = 1120;
const CELL = 260;
const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

/* ---------------- 谷地 / 湖链 / 道路 中心线 ---------------- */
function valleyCore(z, seed) {
  const vx = Math.sin(z * 0.000115 + seed * 0.0007) * 460
    + Math.sin(z * 0.00031 + seed * 0.0013 + 1.1) * 170
    + (valueNoise2(z * 0.0009, 3.7, seed + 911) - 0.5) * 140;
  const ln = valueNoise2(z * 0.00019, 1.5, seed + 920)
    + (valueNoise2(z * 0.00057, 5.5, seed + 921) - 0.5) * 0.18;
  const lake = smoothstep(0.50, 0.66, ln);
  const rx = vx + Math.sin(z * 0.0011 + seed * 0.004) * 60 + Math.sin(z * 0.0027 + 0.7) * 26;
  const rHalf = Math.max(22, 32 + lake * 470
    + (valueNoise2(z * 0.0023, 2.2, seed + 950) - 0.5) * 30
    + (valueNoise2(z * 0.00072, 4.7, seed + 951) - 0.5) * 34);
  return { vx, rx, lake, rHalf };
}

export function alpineValleyX(z, seed) { return valleyCore(z, seed).vx; }
export function alpineLakeMask(z, seed) { return valleyCore(z, seed).lake; }
export function alpineRiverX(z, seed) { return valleyCore(z, seed).rx; }

export function alpineRoadX(z, seed) {
  const p = valleyCore(z, seed);
  return p.rx + 190 + p.lake * 520
    + Math.sin(z * 0.00083 + 0.6) * 45
    + (valueNoise2(z * 0.0005, 9.1, seed + 960) - 0.5) * 90;
}

/* ---------------- 地形高度 ---------------- */
export function alpineHeight(x, z, seed) {
  const p = valleyCore(z, seed);
  const dx = x - p.vx;
  const ad = Math.abs(dx);
  const widthN = valueNoise2(z * 0.00033, dx >= 0 ? 1.7 : 7.3, seed + 940);
  const w = 1080 + widthN * 540;

  const fbmL = fbm2(x * 0.0011, z * 0.0011, seed + 31, 2);
  let h = 15 + (fbmL - 0.5) * 30;

  // 谷坡台地 (草甸/森林缓坡)
  const t1 = smoothstep(w, w + 950, ad);
  if (t1 > 0) {
    const low = ridged2(x * 0.00062, z * 0.00062, seed + 71, 2);
    const roll = (valueNoise2(x * 0.0026, z * 0.0026, seed + 93) - 0.5) * 24;
    h += t1 * (55 + low * 170 + roll);
  }
  // 主山体: 尖脊 + 次级脊 + 岩壁沟壑 + 大尺度山块
  const t2 = smoothstep(w + 500, w + 3600, ad);
  if (t2 > 0) {
    const r1 = ridged2(x * 0.000165, z * 0.000165, seed + 83, 4);
    const r2 = ridged2(x * 0.00057 + 13.1, z * 0.00057 - 4.2, seed + 87, 3);
    const r3 = ridged2(x * 0.0017 + 4.3, z * 0.0017 + 7.9, seed + 89, 2);
    const r4 = ridged2(x * 0.0038 + 2.7, z * 0.0038 + 9.4, seed + 95, 2);
    const mass = fbm2(x * 0.000085, z * 0.000085, seed + 57, 3);
    const peak = 330 + Math.pow(r1, 1.28) * 1380 + r2 * 190 + r3 * 92 + r4 * 128 + mass * 560;
    h += Math.pow(t2, 0.92) * peak;
    // 岩壁碎岩起伏 (~250m 尺度)
    h += t2 * (fbm2(x * 0.0042, z * 0.0042, seed + 91, 2) - 0.5) * 30;
  }
  // 河槽 / 湖盆下切到水面(y=0)以下
  const rd = Math.abs(x - p.rx);
  if (rd < p.rHalf + 70) {
    const ch = 1 - smoothstep(p.rHalf * 0.42, p.rHalf + 62, rd);
    if (ch > 0) {
      const bed = -13 - p.lake * 9 - ch * 6;
      h = lerp(h, bed, ch);
    }
  }
  return h;
}

/* ---------------- 森林分布因子 (地表着色与散布共用) ---------------- */
export function alpineForestFactor(x, z, h, g, seed) {
  if (h < 5 || h > 880) return 0;
  const ns = valueNoise2(x * 0.0011, z * 0.0011, seed + 141) * 0.65
    + valueNoise2(x * 0.0029, z * 0.0029, seed + 142) * 0.35;
  const clear = smoothstep(0.29, 0.45, ns);
  const band = smoothstep(5, 20, h) * (1 - smoothstep(680, 880, h));
  const steep = 1 - smoothstep(0.62, 1.0, g);
  return clear * band * steep;
}

/* ---------------- 顶点基色 (线性空间) ---------------- */
export function alpineColor(x, z, h, slope, seed, out) {
  const g = slope * 1.25;
  const moist = valueNoise2(x * 0.0011, z * 0.0011, seed + 777);
  const patch = fbm2(x * 0.0022, z * 0.0022, seed + 311, 2) - 0.5;
  const fine = valueNoise2(x * 0.011, z * 0.011, seed + 313) - 0.5;
  let r, gC, b;

  if (h < 0.4) {
    // 水下河床: 深色湿石 (贴近水线, 降低水陆交界对比)
    r = 0.125 + fine * 0.035; gC = 0.125 + fine * 0.035; b = 0.115 + fine * 0.03;
  } else {
    const dry = smoothstep(0.36, 0.70, moist);
    const macro = valueNoise2(x * 0.00062, z * 0.00062, seed + 317) - 0.5;
    // 高山草甸: 低饱和橄榄绿 ↔ 暖干草黄, 大块明暗与斑块过渡
    r = lerp(0.205, 0.330, dry) + patch * 0.075 + macro * 0.070 + fine * 0.026;
    gC = lerp(0.275, 0.310, dry) + patch * 0.075 + macro * 0.060 + fine * 0.030;
    b = lerp(0.112, 0.150, dry) + patch * 0.034 + macro * 0.026 + fine * 0.012;
    const straw = smoothstep(0.13, 0.32, patch + fine * 0.9) * (1 - dry * 0.45);
    r = lerp(r, 0.46, straw * 0.26); gC = lerp(gC, 0.40, straw * 0.26); b = lerp(b, 0.20, straw * 0.26);
    // 近水草甸更湿润浓绿
    const lush = smoothstep(16, 2.5, h);
    r = lerp(r, 0.165, lush * 0.42); gC = lerp(gC, 0.255, lush * 0.42); b = lerp(b, 0.095, lush * 0.42);
    // 高山草甸 (林线以上)
    const alp = smoothstep(680, 960, h);
    r = lerp(r, 0.36 + patch * 0.07, alp * 0.58);
    gC = lerp(gC, 0.365 + patch * 0.07, alp * 0.58);
    b = lerp(b, 0.205, alp * 0.58);
    // 林下地表
    const ff = alpineForestFactor(x, z, h, g, seed) * 0.94;
    if (ff > 0) { r = lerp(r, 0.085, ff); gC = lerp(gC, 0.130, ff); b = lerp(b, 0.066, ff); }
    // 湖岸/河岸卵石带 (粗网格底色, 细部由片元着色器绘制)
    if (h < 2.4) {
      const t = smoothstep(1.9, 0.35, h);
      const pg = 0.37 + patch * 0.09 + fine * 0.04;
      r = lerp(r, pg, t); gC = lerp(gC, pg * 0.96, t); b = lerp(b, pg * 0.86, t);
    }
  }
  // 岩壁
  const rock = smoothstep(0.44, 0.80, g + patch * 0.16 + smoothstep(880, 1300, h) * 0.22);
  if (rock > 0) {
    const rk = 0.36 + patch * 0.14 + (moist - 0.5) * 0.10;
    r = lerp(r, rk * 0.95, rock); gC = lerp(gC, rk * 0.98, rock); b = lerp(b, rk * 1.04, rock);
  }
  // 雪线
  const snowLine = ALPINE_SNOWLINE + (valueNoise2(x * 0.0007, z * 0.0007, seed + 333) - 0.5) * 440;
  const snow = smoothstep(snowLine - 40, snowLine + 110, h + fine * 160)
    * (1 - smoothstep(0.78, 1.10, g + patch * 0.22));
  if (snow > 0) {
    const sc = 0.88 + fine * 0.04;
    r = lerp(r, sc, snow); gC = lerp(gC, sc * 1.015, snow); b = lerp(b, sc * 1.05, snow);
  }
  const shade = 0.88 + valueNoise2(x * 0.004, z * 0.004, seed + 5) * 0.24;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}

/* ---------------- 散布 ---------------- */
const CAR_COLORS = [0x9a4a42, 0xb89a5a, 0x5a7a78, 0x6a7a5a, 0x4a6080, 0xd8d4cc, 0xa86a4a, 0x6a5a70, 0x2a2e34, 0xb0aca4];
const SPRUCE_TINTS = [0xffffff, 0xe6f0d8, 0xccdcc0, 0xf2f6e6, 0xb9d0b4, 0xd6e2c6, 0xc2d4ba, 0xe6e0c2];
const LARCH_TINTS = [0xffffff, 0xf2e2b4, 0xe4cc8c, 0xeed89c, 0xd6be80, 0xe8d8a8];
const BIRCH_TINTS = [0xffffff, 0xf4f0cc, 0xdfe9c2, 0xe9e2b0];
const ROCKS = [0x8f8a80, 0x9a948a, 0x7c7a74, 0xa39a8c, 0x86837c];
const WET_ROCKS = [0x5c5a56, 0x67645e, 0x55534f, 0x6f6b63];
const CHALET_WALL = [0x9a6c48, 0xb08860, 0x86603f, 0xc8b494, 0x7a5a40];
const CHALET_ROOF = [0x4e4a46, 0x5c4436, 0x3f3b38, 0x6a5444];

const pick = (arr, h) => arr[Math.floor(h * arr.length) % arr.length];

export function genAlpineCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  const cxm = X0 + 130, czm = Z0 + 130;

  // 公路车辆 (沿湖畔公路)
  const roadM = alpineRoadX(czm, seed);
  if (roadM > X0 - 260 && roadM < X0 + CELL + 260 && hash2(cx, cz, seed + 211) > 0.30) {
    const nc = 1 + (hash2(cx, cz, seed + 213) > 0.62 ? 1 : 0);
    for (let i = 0; i < nc; i++) {
      out.car.push({
        scenic: true, oz: Z0, pos0: hash2(cx, cz + i, seed + 219) * CELL,
        dir: hash2(cx + i, cz, seed + 217) > 0.5 ? 1 : -1,
        speed: 10 + hash2(i, cz, seed + 223) * 7, y: 0,
        c: pick(CAR_COLORS, hash2(cx + cz, i, seed + 227)),
      });
    }
  }

  const ch = alpineHeight(cxm, czm, seed);
  if (ch <= 3 || ch >= 880) return;
  const gx = (alpineHeight(cxm + 42, czm, seed) - alpineHeight(cxm - 42, czm, seed)) / 84;
  const gz = (alpineHeight(cxm, czm + 42, seed) - alpineHeight(cxm, czm - 42, seed)) / 84;
  const g = Math.hypot(gx, gz);

  // 山地森林: 云杉为主, 落叶松/白桦点缀; 团簇状分布形成林海与林间空地
  const ff = alpineForestFactor(cxm, czm, ch, g, seed);
  if (ff > 0.02) {
    const n = Math.round(ff * 175 * (sc.lod ?? 1));
    for (let i = 0; i < n; i++) {
      const rx = hash2(cx * 13 + i, cz * 17, seed + 83), rz = hash2(cx * 19, cz * 23 + i, seed + 97);
      const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
      // 亚格尺度团簇: 密林核心 + 真实林隙, 避免均匀"撒点"感
      const clump = valueNoise2(tx * 0.0068, tz * 0.0068, seed + 147);
      const keep = 0.06 + 0.96 * smoothstep(0.32, 0.46, clump);
      if (hash2(cx * 3 + i * 7, cz * 5 + i * 11, seed + 149) > keep) continue;
      const gh = alpineHeight(tx, tz, seed);
      if (gh < 4.5 || gh > 880) continue;
      if (Math.abs(tx - alpineRoadX(tz, seed)) < 17) continue;
      const r = hash2(i + cx * 3, cz * 5, seed + 101);
      const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
      const gy = gh - 0.25;
      if (gh < 150 && r < 0.09) {
        const hgt = 10 + r2 * 7;
        out.birch.push({ x: tx, y: gy, z: tz, sx: hgt * 0.66, sy: hgt / 2, sz: hgt * 0.66, ry: r2 * 6.28, c: pick(BIRCH_TINTS, r * 11) });
      } else if (r < 0.25 && gh < 600) {
        const hgt = 16 + r2 * 12;
        out.larch.push({ x: tx, y: gy, z: tz, sx: hgt * 0.44, sy: hgt / 2, sz: hgt * 0.44, ry: r2 * 6.28, c: pick(LARCH_TINTS, r * 5) });
      } else {
        const hgt = 18 + r2 * 17;
        out.spruce.push({ x: tx, y: gy, z: tz, sx: hgt * 0.40, sy: hgt / 2, sz: hgt * 0.40, ry: r2 * 6.28, c: pick(SPRUCE_TINTS, r * 9) });
      }
    }
  }

  // 谷底草甸散石 + 河岸/河滩砾石
  if (ch > 3.5 && ch < 45 && g < 0.25) {
    const nb = Math.floor(hash2(cx * 7, cz * 13, seed + 161) * (ch < 16 ? 3.6 : 1.7) * (sc.lod ?? 1));
    for (let i = 0; i < nb; i++) {
      const rx = hash2(cx * 17 + i, cz * 19, seed + 163), rz = hash2(cx * 23, cz * 29 + i, seed + 167);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      if (Math.abs(x - alpineRoadX(z, seed)) < 12) continue;
      const h = alpineHeight(x, z, seed);
      if (h < 0.25 || h > 45) continue;
      const wet = h < 2.4;
      const s = (wet ? 0.65 : 1.1) + rx * (wet ? 1.2 : 2.0);
      out.rock.push({
        x, y: h + s * 0.12, z, sx: s, sy: s * (0.55 + rz * 0.3), sz: s * (0.8 + rx * 0.35),
        ry: rz * 6.28, c: wet ? pick(WET_ROCKS, rz * 11) : pick(ROCKS, rz * 11),
      });
    }
  }

  // 高山岩石 / 碎石坡
  if (ch > 520 && ch < 1650 && g > 0.42) {
    const nrz = Math.floor(hash2(cx, cz, seed + 151) * 3.2 * (sc.lod ?? 1));
    for (let i = 0; i < nrz; i++) {
      const rx = hash2(cx * 3 + i, cz * 7, seed + 151), rz = hash2(cx * 11, cz * 5 + i, seed + 157);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      const h = alpineHeight(x, z, seed);
      if (h < 520) continue;
      const s = 2.5 + rx * 6.5;
      out.rock.push({
        x, y: h + s * 0.18, z, sx: s, sy: s * (0.6 + rz * 0.35), sz: s * (0.8 + rx * 0.3),
        ry: rz * 6.28, c: pick(ROCKS, rz * 11),
      });
    }
  }

  // 湖畔木屋聚落
  if (ch > 6 && ch < 78 && g < 0.3 && h0 > 0.90) {
    const nHouses = 2 + Math.floor(hash2(cx, cz, seed + 611) * 3);
    for (let i = 0; i < nHouses; i++) {
      const zz = Z0 + 30 + hash2(cx * 5 + i, cz * 7, seed + 613) * (CELL - 60);
      const side = hash2(cx + i, cz * 3, seed + 617) > 0.5 ? 1 : -1;
      const tx = alpineRoadX(zz, seed) + side * (26 + hash2(cx + i * 3, cz, seed + 619) * 55);
      const th = alpineHeight(tx, zz, seed);
      if (th < 5.5 || th > 80) continue;
      const w = 9 + hash2(i, cx * 3, seed + 623) * 5;
      const d = 7.5 + hash2(i, cz * 3, seed + 631) * 4;
      const wh = 4.6 + hash2(cx + i, cz + i, seed + 641) * 2.2;
      const ry = (side > 0 ? 0 : Math.PI) + (hash2(i, cx, seed + 643) - 0.5) * 0.2;
      const wallC = pick(CHALET_WALL, hash2(i, cx + cz, seed + 647));
      const roofC = pick(CHALET_ROOF, hash2(i, cx + cz, seed + 653));
      out.house.push({ x: tx, y: th + wh / 2 - 0.35, z: zz, sx: w, sy: wh, sz: d, ry, c: wallC });
      out.roof.push({ x: tx, y: th + wh - 0.5, z: zz, sx: w * 1.22, sy: 3.4 + wh * 0.22, sz: d * 1.22, ry, c: roofC });
    }
  }
}
