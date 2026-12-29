import { WORLD_P, pNoise1, pValueNoise2, smoothstep } from './noise.js';

/* 风景公路中心线: 沿 z 周期蜿蜒 (slow roads 式), 渲染侧与散布侧共用 */
export function scenicX(z, seed) {
  return (pNoise1(z, 0.00011, seed + 900) - 0.5) * 3000
    + (pNoise1(z, 0.00052, seed + 901) - 0.5) * 520
    + (pNoise1(z, 0.0021, seed + 902) - 0.5) * 60;
}

/* 河流掩码: 0..1, 1 = 河心 */
export function riverMask(x, z, seed, width = 1) {
  const nx = Math.max(1, Math.round(0.00028 * WORLD_P));
  const nx2 = Math.max(1, Math.round(0.0016 * WORLD_P));
  const rn = pValueNoise2(x, z, seed + 401, nx)
    + (pValueNoise2(x, z, seed + 402, nx2) - 0.5) * 0.10;
  return 1 - smoothstep(0.004 * width, 0.013 * width, Math.abs(rn - 0.5));
}
