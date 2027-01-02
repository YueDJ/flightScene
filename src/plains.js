// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import { clamp, lerp, smoothstep, pSin, pNoise1, pNoise2, pFbm2, pRidged2, wrapDelta, wrapI, hash2, WORLD_P } from './noise.js';
import { scenicX } from './scenic.js';

/* ============================================================
   金色平原 (Plains / Golden Plains)
   麦田拼布 + 田埂树篱 + 河渠湖塘 + 农舍谷仓 + 风景公路 + 风车
   ============================================================ */

const CELL = 256;
export const FIELD = 512;
const FIELD_N = WORLD_P / FIELD;
const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

/* 作物调色板: 小麦金 / 收割茬 / 青麦 / 油菜花 / 犁地 / 橄榄田 ... */
export const CROPS = [
  [0.79, 0.67, 0.35], [0.84, 0.72, 0.39], [0.80, 0.74, 0.50], [0.76, 0.63, 0.30],
  [0.45, 0.56, 0.26], [0.35, 0.50, 0.22], [0.83, 0.73, 0.22], [0.50, 0.39, 0.26],
  [0.39, 0.32, 0.22], [0.52, 0.55, 0.28], [0.73, 0.59, 0.21], [0.63, 0.60, 0.34],
];

function riverCore(z, seed) {
  const rx = pSin(z, 0.00014, seed * 0.0005) * 420
    + pSin(z, 0.00037, seed * 0.0011 + 1.2) * 150
    + (pNoise1(z, 0.0010, seed + 911) - 0.5) * 70;
  const ln = pNoise1(z, 0.00021, seed + 920)
    + (pNoise1(z, 0.0006, seed + 921) - 0.5) * 0.16;
  const lake = smoothstep(0.60, 0.72, ln);
  const rHalf = 15 + lake * 110
    + (pNoise1(z, 0.0024, seed + 950) - 0.5) * 8;
  return { rx, lake, rHalf };
}
export const plainsRiverX = (z, seed) => riverCore(z, seed).rx;
export const plainsLakeMask = (z, seed) => riverCore(z, seed).lake;

export function plainsHeight(x, z, seed) {
  let h = 20 + (pFbm2(x, z, seed + 23, 0.00035, 3) - 0.5) * 44;
  h += (pNoise2(x, z, seed + 27, 0.0011) - 0.5) * 8;
  // 远方低丘
  const edge = smoothstep(5200, 9800, Math.abs(wrapDelta(x)));
  if (edge > 0) h += edge * (40 + Math.pow(pRidged2(x, z, seed + 83, 0.0004, 3), 1.2) * 280);
  // 河渠 / 湖塘下切
  const p = riverCore(z, seed);
  const rd = Math.abs(wrapDelta(x - p.rx));
  if (rd < p.rHalf + 32) {
    const ch = 1 - smoothstep(p.rHalf * 0.42, p.rHalf + 26, rd);
    if (ch > 0) h = lerp(h, -7 - p.lake * 4 - ch * 3, ch);
  }
  return h;
}

export function plainsColor(x, z, h, slope, seed, out) {
  const fine = pNoise2(x, z, seed + 313, 0.011) - 0.5;
  const patch = pFbm2(x, z, seed + 311, 0.0024, 2) - 0.5;
  let r, gC, b;
  if (h < 0.4) {
    r = 0.14 + fine * 0.03; gC = 0.17 + fine * 0.03; b = 0.14 + fine * 0.02;
  } else {
    const fxw = x / FIELD, fzw = z / FIELD;
    const cx = wrapI(Math.floor(fxw), FIELD_N), cz = wrapI(Math.floor(fzw), FIELD_N);
    // 每个田块按半格再分成两块不同作物, 拼布感更丰富
    const splitX = hash2(cx, cz, seed + 733) > 0.5;
    const fx0 = fxw - Math.floor(fxw), fz0 = fzw - Math.floor(fzw);
    const sub = splitX ? (fx0 > 0.5 ? 1 : 0) : (fz0 > 0.5 ? 1 : 0);
    const pickC = hash2(cx * 2 + sub, cz * 2 + (splitX ? 0 : 1), seed + 739);
    const c = CROPS[Math.floor(pickC * CROPS.length) % CROPS.length];
    const tone = 0.90 + hash2(cx * 3 + sub, cz * 5, seed + 741) * 0.18;
    // 田内条播明暗带 (与片元级垄纹呼应)
    const rowDir = hash2(cx, cz, seed + 733) > 0.5 ? 0 : 1;
    const strip = (Math.floor((rowDir ? z : x) / 16) & 1) ? 1.016 : 0.984;
    // 向柔和草甸基调收敛色板, 避免太空俯瞰与近地呈现奶油/深棕强棋盘反差
    const br = lerp(c[0], 0.50, 0.30), bgC = lerp(c[1], 0.58, 0.30), bb = lerp(c[2], 0.28, 0.30);
    r = br * strip * tone + patch * 0.038 + fine * 0.014;
    gC = bgC * strip * tone + patch * 0.038 + fine * 0.014;
    b = bb * strip * tone + patch * 0.022 + fine * 0.010;
    // 田埂草带 (粗粒度, 细部由片元着色器绘制)
    const fx = Math.abs(fx0 - 0.5), fz = Math.abs(fz0 - 0.5);
    const edge = smoothstep(0.482, 0.5, Math.max(fx, fz));
    r = lerp(r, 0.40, edge * 0.42); gC = lerp(gC, 0.50, edge * 0.42); b = lerp(b, 0.24, edge * 0.42);
    // 河岸湿润草地
    const p = riverCore(z, seed);
    const rd = Math.abs(wrapDelta(x - p.rx));
    const bank = 1 - smoothstep(p.rHalf + 6, p.rHalf + 90, rd);
    r = lerp(r, 0.27, bank * 0.7); gC = lerp(gC, 0.36, bank * 0.7); b = lerp(b, 0.17, bank * 0.7);
    if (h < 2.4) {
      const t = smoothstep(2.0, 0.4, h);
      const pg = 0.42 + patch * 0.08 + fine * 0.04;
      r = lerp(r, pg, t); gC = lerp(gC, pg * 0.94, t); b = lerp(b, pg * 0.78, t);
    }
    // 远方低丘恢复草坡
    const far = smoothstep(5200, 9000, Math.abs(wrapDelta(x)));
    if (far > 0) {
      const gr = 0.24 + patch * 0.06, gg = 0.34 + patch * 0.06, gb = 0.17;
      r = lerp(r, gr, far); gC = lerp(gC, gg, far); b = lerp(b, gb, far);
    }
  }
  const rock = smoothstep(0.52, 0.82, slope * 1.25 + patch * 0.14);
  if (rock > 0) {
    const rk = 0.36 + patch * 0.12;
    r = lerp(r, rk * 1.04, rock); gC = lerp(gC, rk, rock); b = lerp(b, rk * 0.94, rock);
  }
  const shade = 0.90 + pNoise2(x, z, seed + 5, 0.004) * 0.20;
  out[0] = toLin(clamp(r * shade, 0, 1));
  out[1] = toLin(clamp(gC * shade, 0, 1));
  out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}

const CAR_COLORS = [0x9a4a42, 0xb89a5a, 0x5a7a78, 0x6a7a5a, 0x4a6080, 0xd8d4cc, 0xa86a4a, 0x6a5a70, 0x2a2e34, 0xb0aca4];
const TREE_TINTS = [0xffffff, 0xedf2d8, 0xe0ecce, 0xf4f2dc, 0xd8e8c8, 0xe8f0d2, 0xf0ecd0];
const BARN_WALL = [0xa84838, 0x8a3c30, 0xb85a42, 0x9a6a4a, 0xc8b8a0];
const BARN_ROOF = [0x5a5048, 0x6a5848, 0x4a4440, 0x7a6450, 0x3f3b38];
const pick = (arr, h) => arr[Math.floor(h * arr.length) % arr.length];

export function genPlainsCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  const cxm = X0 + CELL / 2, czm = Z0 + CELL / 2;
  const ch = plainsHeight(cxm, czm, seed);
  const roadM = scenicX(czm, seed);
  const rc = riverCore(czm, seed);

  // 公路车辆
  if (Math.abs(wrapDelta(cxm - roadM)) < CELL / 2 + 250 && hash2(cx, cz, seed + 211) > 0.36) {
    const nc = 1 + (hash2(cx, cz, seed + 213) > 0.68 ? 1 : 0);
    for (let i = 0; i < nc; i++) {
      out.car.push({
        scenic: true, oz: Z0, pos0: hash2(cx, cz + i, seed + 219) * CELL,
        dir: hash2(cx + i, cz, seed + 217) > 0.5 ? 1 : -1,
        speed: 10 + hash2(i, cz, seed + 223) * 8, y: 0,
        c: pick(CAR_COLORS, hash2(cx + cz, i, seed + 227)),
      });
    }
  }

  const blocked = (x, z, pad = 14) => {
    if (Math.abs(wrapDelta(x - scenicX(z, seed))) < pad) return true;
    const p = riverCore(z, seed);
    return Math.abs(wrapDelta(x - p.rx)) < p.rHalf + pad;
  };

  // 田埂树篱: 归属本格的左边与下边各一条边界
  const edgeLine = (vertical, ex, ez) => {
    const hh = hash2(cx + (vertical ? 31 : 0), cz + (vertical ? 0 : 47), seed + 301);
    if (hh > 0.62) return;
    const n = 10;
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const tx = vertical ? ex + (hash2(cx * 3 + i, cz * 7, seed + 303) - 0.5) * 10 : X0 + t * CELL;
      const tz = vertical ? Z0 + t * CELL : ez + (hash2(cx * 5, cz * 3 + i, seed + 305) - 0.5) * 10;
      if (hash2(cx * 11 + i, cz * 13 + (vertical ? 1 : 0), seed + 307) > 0.78) continue;
      if (blocked(tx, tz, 15)) continue;
      const gh = plainsHeight(tx, tz, seed);
      if (gh < 3.5) continue;
      const r = hash2(i + cx * 3, cz * 5, seed + 101);
      const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
      const hgt = 11 + r2 * 8;
      const w = hgt * (0.62 + r * 0.16);
      out.broadleaf.push({ x: tx, y: gh - 0.25, z: tz, sx: w, sy: hgt / 2, sz: w, ry: r2 * 6.28, c: pick(TREE_TINTS, r * 9) });
    }
  };
  if (!sc.skipTrees) { edgeLine(true, X0, 0); edgeLine(false, 0, Z0); }

  // 田间小树丛
  if (!sc.skipTrees && hash2(cx, cz, seed + 311) > 0.82) {
    const bx = X0 + 60 + hash2(cx, cz, seed + 313) * (CELL - 120);
    const bz = Z0 + 60 + hash2(cx, cz, seed + 317) * (CELL - 120);
    for (let i = 0; i < 4; i++) {
      const tx = bx + (hash2(cx * 3 + i, cz, seed + 319) - 0.5) * 46;
      const tz = bz + (hash2(cx, cz * 3 + i, seed + 323) - 0.5) * 46;
      if (blocked(tx, tz, 16)) continue;
      const gh = plainsHeight(tx, tz, seed);
      if (gh < 3.5) continue;
      const r = hash2(i, cx + cz, seed + 101);
      const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
      const hgt = 10 + r2 * 8;
      const w = hgt * (0.60 + r * 0.16);
      out.broadleaf.push({ x: tx, y: gh - 0.25, z: tz, sx: w, sy: hgt / 2, sz: w, ry: r2 * 6.28, c: pick(TREE_TINTS, r * 9) });
    }
  }

  // 农舍 / 谷仓 / 筒仓
  if (hash2(cx, cz, seed + 331) > 0.86) {
    const fx = X0 + 80 + hash2(cx, cz, seed + 333) * (CELL - 160);
    const fz = Z0 + 80 + hash2(cx, cz, seed + 337) * (CELL - 160);
    if (!blocked(fx, fz, 34)) {
      const fh = plainsHeight(fx, fz, seed);
      if (fh > 4) {
        // 主仓 (红墙双坡顶)
        out.house.push({ x: fx, y: fh + 4.4, z: fz, sx: 20, sy: 8.8, sz: 12, ry: 0, c: pick(BARN_WALL, hash2(cx, cz, seed + 341)) });
        out.roof.push({ x: fx, y: fh + 8.4, z: fz, sx: 22, sy: 5.6, sz: 14, ry: 0, c: pick(BARN_ROOF, hash2(cx, cz, seed + 343)) });
        // 农舍
        const hx = fx + 24, hz = fz + 18;
        const hh = plainsHeight(hx, hz, seed);
        if (hh > 4 && !blocked(hx, hz, 18)) {
          out.house.push({ x: hx, y: hh + 3.0, z: hz, sx: 12, sy: 6, sz: 10, ry: 0.12, c: 0xe8dcc8 });
          out.roof.push({ x: hx, y: hh + 5.85, z: hz, sx: 13.6, sy: 4.0, sz: 11.6, ry: 0.12, c: 0x8a4a3a });
        }
        // 筒仓
        out.silo.push({ x: fx - 16, y: fh + 7.5, z: fz + 3, sx: 3.4, sy: 15, sz: 3.4, ry: 0, c: 0xd4d0c4 });
        for (let i = 0; i < 4; i++) {
          const cy = fh + 1.1, qx = fx - 10 + (hash2(i, cx, seed + 347) - 0.5) * 30, qz = fz + 16 + (hash2(i, cz, seed + 349) - 0.5) * 16;
          if (blocked(qx, qz, 12)) continue;
          const qh = plainsHeight(qx, qz, seed);
          if (qh < 3.5) continue;
          out.hay.push({ x: qx, y: qh + 1.1, z: qz, sx: 2.2, sy: 2.2, sz: 2.2, rx: Math.PI / 2, ry: hash2(i, cx, seed + 351) * 3, c: 0xd8b860 });
        }
      }
    }
  }

  // 收割田里的草垛
  if (ch > 4) {
    const fcx = wrapI(Math.floor(cxm / FIELD), FIELD_N), fcz = wrapI(Math.floor(czm / FIELD), FIELD_N);
    const pickC = hash2(fcx, fcz, seed + 731);
    const ci = Math.floor(pickC * CROPS.length) % CROPS.length;
    if ((ci === 1 || ci === 2 || ci === 11) && hash2(cx, cz, seed + 353) > 0.55) {
      const nb = 2 + Math.floor(hash2(cx, cz, seed + 357) * 4);
      for (let i = 0; i < nb; i++) {
        const x = X0 + 30 + hash2(cx * 3 + i, cz, seed + 359) * (CELL - 60);
        const z = Z0 + 30 + hash2(cx, cz * 3 + i, seed + 361) * (CELL - 60);
        if (blocked(x, z, 12)) continue;
        const h = plainsHeight(x, z, seed);
        if (h < 4) continue;
        out.hay.push({ x, y: h + 1.1, z, sx: 2.2, sy: 2.2, sz: 2.2, rx: Math.PI / 2, ry: hash2(i, cx, seed + 363) * 3, c: 0xd8b860 });
      }
    }
  }
}
