import { valueNoise2, smoothstep } from './noise.js';

/* 风景公路中心线: 沿航程蜿蜒 (slow roads 式), 渲染侧与散布侧共用 */
export function scenicX(z, seed) {
  return (valueNoise2(z * 0.00011, 0.5, seed + 900) - 0.5) * 3000
    + (valueNoise2(z * 0.00052, 1.5, seed + 901) - 0.5) * 520
    + (valueNoise2(z * 0.0021, 2.5, seed + 902) - 0.5) * 60;
}

/* 河流掩码: 0..1, 1 = 河心 */
export function riverMask(x, z, seed, width = 1) {
  const rn = valueNoise2(x * 0.00028, z * 0.00028, seed + 401)
    + (valueNoise2(x * 0.0016, z * 0.0016, seed + 402) - 0.5) * 0.10;
  return 1 - smoothstep(0.004 * width, 0.013 * width, Math.abs(rn - 0.5));
}
