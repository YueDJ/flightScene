// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import { clamp, lerp, smoothstep, pSin, pNoise1, pNoise2, pFbm2, pRidged2, wrapDelta } from './noise.js';

/* ============================================================
   晨曦湾 (Sunrise Bay)
   自然河谷生态圈: 蜿蜒河湾与湖面 + 连绵草甸 + 团簇状林丛 + 远山
   —— 原「阳光都市」的楼群 / 街区 / 网格路网已全部移除,
   本生态圈只保留自然风光: 草坡、林海、河湖与散落的湖畔农舍、一条风景公路。
   公式与暮色丘陵 (hills.js) 同源, 由省种子驱动各自的河湾走向与林斑分布。
   ============================================================ */

const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

function bayCore(z, seed) {
  const vx = pSin(z, 0.00010, seed * 0.0006) * 520
    + pSin(z, 0.00027, seed * 0.0011 + 0.9) * 190
    + (pNoise1(z, 0.00080, seed + 811) - 0.5) * 140;
  const ln = pNoise1(z, 0.00013, seed + 820)
    + (pNoise1(z, 0.00042, seed + 821) - 0.5) * 0.16;
  const lake = smoothstep(0.44, 0.58, ln);
  const rx = vx + pSin(z, 0.0010, seed * 0.004) * 58 + pSin(z, 0.0024, 0.6) * 26;
  const rHalf = Math.max(24, 38 + lake * 700
    + (pNoise1(z, 0.0019, seed + 850) - 0.5) * 46
    + (pNoise1(z, 0.00060, seed + 851) - 0.5) * 48);
  return { vx, rx, lake, rHalf };
}

export const metroRiverX = (z, seed) => bayCore(z, seed).rx;
export const metroRiverHalf = (z, seed) => bayCore(z, seed).rHalf;
export const metroLakeMask = (z, seed) => bayCore(z, seed).lake;

export function metroRiverMask(x, z, seed) {
  const p = bayCore(z, seed);
  const rd = Math.abs(wrapDelta(x - p.rx));
  return 1 - smoothstep(p.rHalf * 0.62, p.rHalf + 30, rd);
}

export function metroHeight(x, z, seed) {
  const p = bayCore(z, seed);
  const ad = Math.abs(wrapDelta(x - p.vx));
  const widthN = pNoise2(x, z, seed + 840, 0.00030);
  const w = 1080 + widthN * 560;
  let h = 13 + (pFbm2(x, z, seed + 31, 0.0011, 2) - 0.5) * 26;

  // 连绵草坡: 远离河谷后缓缓抬升为丘陵与远山
  const t1 = smoothstep(w * 0.62, w + 1400, ad);
  if (t1 > 0) {
    const roll = pFbm2(x, z, seed + 53, 0.00042, 4);
    const ridge = pRidged2(x, z, seed + 71, 0.00052, 3);
    const fine = (pNoise2(x, z, seed + 93, 0.0024) - 0.5) * 20;
    h += t1 * (70 + roll * 500 + Math.pow(ridge, 1.4) * 370 + fine);
  }
  // 河湾 / 湖盆下切
  const rd = Math.abs(wrapDelta(x - p.rx));
  if (rd < p.rHalf + 80) {
    const ch = 1 - smoothstep(p.rHalf * 0.45, p.rHalf + 70, rd);
    if (ch > 0) {
      const bed = -11 - p.lake * 9 - ch * 6;
      h = lerp(h, bed, ch);
    }
  }
  // 湖心小岛
  if (h < -1.5) {
    const isl = pNoise2(x, z, seed + 877, 0.0031) * 0.65
      + pNoise2(x, z, seed + 878, 0.0072) * 0.35;
    const t = smoothstep(0.74, 0.86, isl);
    if (t > 0) h = Math.max(h, lerp(-1.5, 9, t));
  }
  return h;
}

/* 林丛分布因子 (团簇状, 大片开阔草甸之间点缀林海; 地面色与三维树木散布共用) */
export function metroGroveFactor(x, z, h, g, seed) {
  if (h < 5.5 || h > 780) return 0;
  const ns = pNoise2(x, z, seed + 141, 0.00095) * 0.60
    + pNoise2(x, z, seed + 142, 0.0024) * 0.40;
  const clump = smoothstep(0.57, 0.71, ns);
  const band = smoothstep(5.5, 15, h) * (1 - smoothstep(620, 780, h));
  const steep = 1 - smoothstep(0.58, 0.92, g);
  return clump * band * steep;
}

export function metroColor(x, z, h, slope, seed, out) {
  const g = slope * 1.25;
  const moist = pNoise2(x, z, seed + 777, 0.0011);
  const patch = pFbm2(x, z, seed + 311, 0.0022, 2) - 0.5;
  const fine = pNoise2(x, z, seed + 313, 0.011) - 0.5;
  let r, gC, b;
  if (h < 0.4) {
    // 浅水河床 / 湖底
    r = 0.10 + fine * 0.03; gC = 0.15 + fine * 0.03; b = 0.13 + fine * 0.02;
  } else {
    const dry = smoothstep(0.38, 0.74, moist);
    const crest = smoothstep(150, 560, h);
    const macro = pNoise2(x, z, seed + 317, 0.00060) - 0.5;
    // 草甸: 嫩绿 ↔ 暖干草金
    r = lerp(0.255, 0.405, dry) + patch * 0.075 + macro * 0.07 + fine * 0.026 + crest * 0.055;
    gC = lerp(0.355, 0.375, dry) + patch * 0.08 + macro * 0.062 + fine * 0.030 + crest * 0.03;
    b = lerp(0.135, 0.175, dry) + patch * 0.034 + macro * 0.026 + fine * 0.012;
    const straw = smoothstep(0.13, 0.32, patch + fine * 0.9) * (1 - dry * 0.42);
    r = lerp(r, 0.48, straw * 0.28); gC = lerp(gC, 0.43, straw * 0.28); b = lerp(b, 0.22, straw * 0.28);
    // 近水草甸更浓绿
    const lush = smoothstep(18, 2.5, h);
    r = lerp(r, 0.17, lush * 0.42); gC = lerp(gC, 0.28, lush * 0.42); b = lerp(b, 0.10, lush * 0.42);
    // 林丛下地表 (与三维树木的林丛因子严格同源, 林下不发亮)
    const ff = metroGroveFactor(x, z, h, g, seed) * 0.86;
    if (ff > 0) { r = lerp(r, 0.080, ff); gC = lerp(gC, 0.132, ff); b = lerp(b, 0.064, ff); }
    // 岸线卵石 / 浅滩带
    if (h < 2.4) {
      const t = smoothstep(1.9, 0.35, h);
      const pg = 0.38 + patch * 0.09 + fine * 0.04;
      r = lerp(r, pg, t); gC = lerp(gC, pg * 0.96, t); b = lerp(b, pg * 0.86, t);
    }
  }
  // 陡坡岩壁与高岭裸岩
  const rock = smoothstep(0.46, 0.80, g + patch * 0.16 + smoothstep(480, 760, h) * 0.18);
  if (rock > 0) {
    const rk = 0.35 + patch * 0.13 + (moist - 0.5) * 0.10;
    r = lerp(r, rk * 0.98, rock); gC = lerp(gC, rk, rock); b = lerp(b, rk * 0.96, rock);
  }
  const shade = 0.88 + pNoise2(x, z, seed + 5, 0.004) * 0.22;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}

/* 兼容接口: 城市街区已停用, 任何位置都不再是城区 */
export function cityInfo() {
  return { kind: 'none', d: 1e9, cx: 0, cz: 0, k: 0, plateau: 0 };
}
