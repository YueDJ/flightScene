// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import { WORLD_P, pNoise1, pValueNoise2, smoothstep } from './noise.js';

/* 风景公路中心线: 沿 z 周期蜿蜒 (slow roads 式), 渲染侧与散布侧共用 */
export function scenicX(z, seed) {
  return (pNoise1(z, 0.00011, seed + 900) - 0.5) * 3000
    + (pNoise1(z, 0.00052, seed + 901) - 0.5) * 520
    + (pNoise1(z, 0.0021, seed + 902) - 0.5) * 60;
}

/* 星球侧「晨曦湾」风景公路中心线: 与地形片元着色器 pScenicX 逐位一致
   (整数哈希 + 周期 49152m 的值噪声, 三倍频 ncell = 5 / 22 / 103) */
function bHashI(x, y, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) * (1 / 4294967296);
}
function bPWN(z, ncell, seed) {
  const g = z * (ncell / 49152), zi = Math.floor(g), zf = g - zi, i0 = zi | 0;
  const x0 = ((i0 % ncell) + ncell) % ncell, x1 = (x0 + 1) % ncell;
  const a = bHashI(x0, 0, seed), b = bHashI(x1, 0, seed), u = zf * zf * (3 - 2 * zf);
  return a + (b - a) * u;
}
export function bayRoadX(z, seed) {
  return (bPWN(z, 5, seed + 900) - 0.5) * 3000
       + (bPWN(z, 22, seed + 901) - 0.5) * 280
       + (bPWN(z, 103, seed + 902) - 0.5) * 60;
}

/* 河流掩码: 0..1, 1 = 河心 */
export function riverMask(x, z, seed, width = 1) {
  const nx = Math.max(1, Math.round(0.00028 * WORLD_P));
  const nx2 = Math.max(1, Math.round(0.0016 * WORLD_P));
  const rn = pValueNoise2(x, z, seed + 401, nx)
    + (pValueNoise2(x, z, seed + 402, nx2) - 0.5) * 0.10;
  return 1 - smoothstep(0.004 * width, 0.013 * width, Math.abs(rn - 0.5));
}
