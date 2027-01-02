// 山海界 v2 · 地表材质贴图烘焙（一次生成，永久静态资源；总计 < 500KB）
// 借鉴世界级开放世界地形做法（height-blend 材质层 / macro variation / 双尺度平铺 / 可平铺贴图）：
//   world/v2/tex/grass.jpg  512² 草地细节（乘法型细节图, 均值≈0.80, 带纤维条纹与团块）
//   world/v2/tex/dry.jpg    512² 干土/砂砾（绝对色, 暖褐 + 砾石点 + 干裂纹）
//   world/v2/tex/rock.jpg   512² 岩层（水平层理条带 + 竖裂 + 斑驳, 暖灰/赭色带）
//   world/v2/tex/snow.jpg   512² 雪面（近白 + 蓝灰阴影斑 + 晶粒亮点）
//   world/v2/tex/macro.png  256² RGBA 宏观变化噪声（R 低频/G 中频/B 高频/A 随机, 四通道独立→打散重复感）
// 用法: node tools/v2/bake_tex.mjs
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dir, '../..');
const OUT = path.join(ROOT, 'world/v2/tex');
fs.mkdirSync(OUT, { recursive: true });

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// 可平铺值噪声: 晶格 N×N 周期环绕
function h2(x, y, seed) {
  let n = Math.imul(x + seed * 131, 374761393) + Math.imul(y + seed * 17, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}
function vn(u, v, f, seed) {               // u,v ∈ [0,1) 周期
  const x = u * f, y = v * f, xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
  const w = (n) => ((n % f) + f) % f;
  const a = h2(w(xi), w(yi), seed), b = h2(w(xi + 1), w(yi), seed), c = h2(w(xi), w(yi + 1), seed), e = h2(w(xi + 1), w(yi + 1), seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + e) * sx * sy;
}
function fbm(u, v, f, oct, seed) {
  let s = 0, a = 0.5, nrm = 0, ff = f;
  for (let o = 0; o < oct; o++) { s += a * vn(u, v, ff, seed + o * 7); nrm += a; a *= 0.5; ff *= 2; }
  return s / nrm;
}
function ridged(u, v, f, oct, seed) {
  let s = 0, a = 0.5, nrm = 0, ff = f;
  for (let o = 0; o < oct; o++) { const n = vn(u, v, ff, seed + o * 11); s += a * (1 - Math.abs(n * 2 - 1)); nrm += a; a *= 0.5; ff *= 2; }
  return s / nrm;
}

const S = 512;
function bake(name, fn) {
  const rgb = Buffer.alloc(S * S * 3);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S;
    const c = fn(u, v, x, y);
    const k = (y * S + x) * 3;
    rgb[k] = clamp(Math.round(c[0] * 255), 0, 255);
    rgb[k + 1] = clamp(Math.round(c[1] * 255), 0, 255);
    rgb[k + 2] = clamp(Math.round(c[2] * 255), 0, 255);
  }
  const raw = path.join(OUT, '_' + name + '.raw');
  fs.writeFileSync(raw, rgb);
  return raw;
}

// ---- grass: 乘法细节 (均值 ~0.80); 纤维条纹 + 团块 + 颗粒 ----
const grassRaw = bake('grass', (u, v) => {
  const streak = vn(u, v, 48, 3) * 0.55 + vn(u, v, 110, 5) * 0.45;          // 横向细纤维 (经向拉伸)
  const streak2 = vn(u, v * 2 % 1, 24, 9);                                    // 再拉伸一层的粗纤维
  const clump = fbm(u, v, 6, 3, 11);
  const speck = vn(u, v, 160, 17);
  let g = 0.72 + 0.30 * (streak - 0.5) + 0.16 * (streak2 - 0.5) + 0.22 * (clump - 0.5) + 0.10 * (speck - 0.5);
  g = clamp(g, 0.45, 1.0);
  // 轻微色偏: 团块处偏暖黄, 细纹处偏深绿
  const warm = (clump - 0.5) * 0.14;
  return [clamp(g * (1.0 + warm), 0, 1), clamp(g * (1.0 + warm * 0.35), 0, 1), clamp(g * (0.90 - warm * 0.55), 0, 1)];
});

// ---- dry: 干土 / 砂砾 (绝对色, 暖褐) ----
const dryRaw = bake('dry', (u, v, x, y) => {
  const patch = fbm(u, v, 5, 3, 23);
  const mid = fbm(u, v, 20, 3, 29);
  const pebN = vn(u, v, 90, 31);
  const peb = smooth(0.80, 0.92, pebN);                                      // 砾石点
  const crackN = Math.abs(fbm(u, v, 12, 2, 37) - 0.5);
  const crack = (1 - smooth(0.0, 0.016, crackN)) * smooth(0.52, 0.74, fbm(u, v, 4, 2, 39));   // 局部干裂细线 (成片出现, 不再是等高线环)
  const base = [0.74, 0.63, 0.46];
  const varK = 0.86 + 0.30 * (patch - 0.5) + 0.18 * (mid - 0.5);
  let r = base[0] * varK, g = base[1] * varK, b = base[2] * varK;
  // 砾石: 灰白/深褐交替
  const pc = lerp(0.55, 0.95, h2(x >> 2, y >> 2, 41));
  r = lerp(r, r * pc * 1.12, peb * 0.7); g = lerp(g, g * pc * 1.08, peb * 0.7); b = lerp(b, b * pc * 0.98, peb * 0.7);
  r *= 1 - crack * 0.34; g *= 1 - crack * 0.34; b *= 1 - crack * 0.32;
  return [r, g, b];
});

// ---- rock: 岩层 (水平层理 + 竖裂 + 斑驳) ----
const rockRaw = bake('rock', (u, v, x, y) => {
  const warp = (fbm(u, v, 4, 2, 43) - 0.5) * 0.22;
  const sv = (v + warp + 1) % 1;
  const band = fbm(u, sv, 3, 3, 47);                                          // 低频带
  const band2 = vn(u, sv, 14, 53);                                            // 细层理 (沿 v 压缩 → 水平条带)
  const strata = band * 0.62 + band2 * 0.38;
  const layer = smooth(0.40, 0.52, strata) * (1 - smooth(0.56, 0.70, strata)); // 层理边缘锐利
  const crackN = Math.abs(vn(u, v * 4 % 1, 26, 59) - 0.5);                    // 竖向裂隙 (横向高频/纵向低频)
  const crack = (1 - smooth(0.0, 0.028, crackN)) * 0.85;
  const crack2N = Math.abs(vn(u, v * 5 % 1, 64, 61) - 0.5);
  const crack2 = (1 - smooth(0.0, 0.022, crack2N)) * 0.55;
  const pat = fbm(u, v, 16, 3, 67);
  // 暖灰 ↔ 赭色岩带
  const warmLayer = clamp((strata - 0.45) * 2.4, 0, 1);
  let r = lerp(0.50, 0.66, warmLayer), g = lerp(0.47, 0.56, warmLayer), b = lerp(0.44, 0.43, warmLayer);
  const k = 0.86 + 0.30 * layer + 0.34 * (pat - 0.5) + 0.16 * (band2 - 0.5);
  r *= k; g *= k; b *= k;
  r *= 1 - crack * 0.55 - crack2 * 0.35; g *= 1 - crack * 0.55 - crack2 * 0.35; b *= 1 - crack * 0.52 - crack2 * 0.32;
  // 稀疏苔藓/地衣斑 (偏黄绿)
  const moss = smooth(0.64, 0.82, fbm(u, v, 10, 3, 71)) * 0.20;
  r = lerp(r, 0.40, moss); g = lerp(g, 0.46, moss); b = lerp(b, 0.32, moss * 0.8);
  return [r, g, b];
});

// ---- snow: 雪面 (近白 + 蓝灰阴影斑 + 晶粒亮点) ----
const snowRaw = bake('snow', (u, v, x, y) => {
  const soft = fbm(u, v, 5, 3, 73);
  const dapple = fbm(u, v, 16, 3, 79);
  const spark = h2(x, y, 83) > 0.988 ? 0.10 : 0;
  const n = 0.90 + 0.10 * (soft - 0.5) + 0.06 * (dapple - 0.5) + spark;
  // 阴影凹处略偏蓝
  const shade = clamp(0.5 - soft, 0, 1) * 0.22;
  return [clamp(n - shade * 0.55, 0, 1), clamp(n - shade * 0.25, 0, 1), clamp(n + shade * 0.35, 0, 1)];
});

// ---- macro: 256² RGBA 宏观噪声 ----
{
  const M = 256, d = Buffer.alloc(M * M * 4);
  for (let y = 0; y < M; y++) for (let x = 0; x < M; x++) {
    const u = x / M, v = y / M, i = (y * M + x) * 4;
    d[i] = Math.round(clamp(fbm(u, v, 3, 4, 91), 0, 1) * 255);
    d[i + 1] = Math.round(clamp(fbm(u, v, 7, 3, 97), 0, 1) * 255);
    d[i + 2] = Math.round(clamp(fbm(u, v, 13, 3, 101), 0, 1) * 255);
    d[i + 3] = Math.round(h2(x, y, 103) * 255);
  }
  fs.writeFileSync(path.join(OUT, '_macro.raw'), d);
}

// ---- PIL 编码 ----
const rawG = grassRaw, rawD = dryRaw, rawR = rockRaw, rawS = snowRaw, rawM = path.join(OUT, '_macro.raw');
const py = `
from PIL import Image
import os
out = r'${OUT.replace(/\\/g, '/')}'
for name, path in [('grass', r'${rawG.replace(/\\/g, '/')}'), ('dry', r'${rawD.replace(/\\/g, '/')}'), ('rock', r'${rawR.replace(/\\/g, '/')}'), ('snow', r'${rawS.replace(/\\/g, '/')}')]:
    im = Image.frombytes('RGB', (${S}, ${S}), open(path, 'rb').read())
    im.save(os.path.join(out, name + '.jpg'), quality=86, optimize=True, progressive=True)
m = Image.frombytes('RGBA', (256, 256), open(r'${rawM.replace(/\\/g, '/')}', 'rb').read())
m.save(os.path.join(out, 'macro.png'), optimize=True)
`;
execFileSync('python', ['-c', py], { stdio: 'inherit' });
for (const f of ['_grass.raw', '_dry.raw', '_rock.raw', '_snow.raw', '_macro.raw']) fs.unlinkSync(path.join(OUT, f));
let tot = 0;
for (const f of ['grass.jpg', 'dry.jpg', 'rock.jpg', 'snow.jpg', 'macro.png']) {
  const sz = fs.statSync(path.join(OUT, f)).size; tot += sz;
  console.log(f, (sz / 1024).toFixed(0) + 'KB');
}
console.log('total', (tot / 1024).toFixed(0) + 'KB');
