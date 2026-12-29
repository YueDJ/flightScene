export function hash2(x, y, seed) {
  let h = (x * 374761393 + y * 668265263 + seed * 1442695041) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

function smooth(t) { return t * t * (3 - 2 * t); }

export function valueNoise2(x, y, seed) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const a = hash2(xi, yi, seed), b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed), d = hash2(xi + 1, yi + 1, seed);
  const u = smooth(xf), v = smooth(yf);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function fbm2(x, y, seed, oct = 4) {
  let amp = 0.5, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += amp * valueNoise2(x * f, y * f, seed + i * 101);
    norm += amp; amp *= 0.5; f *= 2.03;
  }
  return sum / norm;
}

export function ridged2(x, y, seed, oct = 4) {
  let amp = 0.5, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    const n = 1 - Math.abs(valueNoise2(x * f, y * f, seed + i * 733) * 2 - 1);
    sum += amp * n * n; norm += amp; amp *= 0.5; f *= 2.11;
  }
  return sum / norm;
}

export function noise1(t, seed) {
  const xi = Math.floor(t), xf = t - xi;
  const a = hash2(xi, 0, seed), b = hash2(xi + 1, 0, seed);
  return a + (b - a) * smooth(xf);
}

/* ============================================================
   环面周期世界: 世界在 x / z 方向均以 WORLD_P 为周期
   (P = 49152 = 16×3072 = 192×256 = 96×512 = 6×8192 ...)
   ============================================================ */
export const WORLD_P = 49152;
export const wrapI = (v, n) => { v = v % n; return v < 0 ? v + n : v; };
export const wrapDelta = d => d - Math.round(d / WORLD_P) * WORLD_P;

/* 整数格点/周期噪声: 把世界坐标按整数周期格点采样并环绕, 保证 f(x+P)=f(x) */
export function pValueNoise2(x, y, seed, nx, ny = nx) {
  const gx = x * (nx / WORLD_P), gy = y * (ny / WORLD_P);
  const xi = Math.floor(gx), yi = Math.floor(gy);
  const xf = gx - xi, yf = gy - yi;
  const x0 = wrapI(xi, nx), x1 = wrapI(xi + 1, nx);
  const y0 = wrapI(yi, ny), y1 = wrapI(yi + 1, ny);
  const a = hash2(x0, y0, seed), b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed), d = hash2(x1, y1, seed);
  const u = smooth(xf), v = smooth(yf);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

export function pNoise2(x, y, seed, f, fy = f) {
  const nx = Math.max(1, Math.round(f * WORLD_P));
  const ny = Math.max(1, Math.round(fy * WORLD_P));
  return pValueNoise2(x, y, seed, nx, ny);
}

export function pFbm2(x, y, seed, f, oct = 4, fy = f) {
  let amp = 0.5, ff = f, ffy = fy, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    const nx = Math.max(1, Math.round(ff * WORLD_P));
    const ny = Math.max(1, Math.round(ffy * WORLD_P));
    sum += amp * pValueNoise2(x, y, seed + i * 101, nx, ny);
    norm += amp; amp *= 0.5; ff *= 2.03; ffy *= 2.03;
  }
  return sum / norm;
}

export function pRidged2(x, y, seed, f, oct = 4, fy = f) {
  let amp = 0.5, ff = f, ffy = fy, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    const nx = Math.max(1, Math.round(ff * WORLD_P));
    const ny = Math.max(1, Math.round(ffy * WORLD_P));
    const n = 1 - Math.abs(pValueNoise2(x, y, seed + i * 733, nx, ny) * 2 - 1);
    sum += amp * n * n; norm += amp; amp *= 0.5; ff *= 2.11; ffy *= 2.11;
  }
  return sum / norm;
}

export function pNoise1(z, f, seed) {
  const n = Math.max(1, Math.round(f * WORLD_P));
  const g = z * (n / WORLD_P);
  const zi = Math.floor(g), zf = g - zi;
  const a = hash2(wrapI(zi, n), 0, seed), b = hash2(wrapI(zi + 1, n), 0, seed);
  return a + (b - a) * smooth(zf);
}

/* 周期正弦: 波数取整到 2πn/P, 与 GLSL 侧位移量化一致 */
export function pSin(z, k, ph = 0) {
  const n = Math.max(1, Math.round(k * WORLD_P / (Math.PI * 2)));
  return Math.sin(z * (Math.PI * 2 * n / WORLD_P) + ph);
}

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };