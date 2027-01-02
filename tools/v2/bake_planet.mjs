// 山海界 v2 · 世界烘焙 M0: 把程序化世界压成"紧凑静态数据"
// 产出（world/v2/，全部可直接静态托管 / CDN）:
//   planet_albedo.jpg  2048x1024 等距圆柱反照率（sRGB，群系混合色 + 海洋色）
//   planet_height.png  2048x1024 8bit 归一化高程（海面以下=0；陆地 0..hMax 线性）
//   planet_meta.json   { radiusKm, width, height, hMax, ... }
// 用法: node tools/v2/bake_planet.mjs [W H]
//       步进: 写 raw 临时文件 → 调 python PIL 编码（JPG / PNG）→ 删 raw
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { fileURLToPath } from 'url';
import { createWorld } from '../../src/world/worldgen.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dir, '../..');
const OUT = path.join(ROOT, 'world/v2');
const W = +(process.argv[2] || 2048), H = +(process.argv[3] || 1024);
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'world/aurelia.world.json'), 'utf8'));

const t0 = Date.now();
const world = createWorld(cfg);
const R = world.radiusKm || 6371;
const HMAX = 6000;              // 归一化上限 (m) —— 超过 6000m 的雪峰 clamp
const rgb = Buffer.alloc(W * H * 3);
const hgt = Buffer.alloc(W * H);
const bat = Buffer.alloc(W * H);   // M11 海洋深度图 (近岸浅→深海黑, sqrt 拉伸)

for (let j = 0; j < H; j++) {
  const lat = 90 - ((j + 0.5) / H) * 180;
  for (let i = 0; i < W; i++) {
    const lon = -180 + ((i + 0.5) / W) * 360;
    const s = world.sample(lat, lon);
    const k = (j * W + i) * 3;
    rgb[k] = Math.max(0, Math.min(255, Math.round(s.r * 255)));
    rgb[k + 1] = Math.max(0, Math.min(255, Math.round(s.g * 255)));
    rgb[k + 2] = Math.max(0, Math.min(255, Math.round(s.b * 255)));
    // 高程: 海面以下归一为 0 (海水面是平的; 深海深度留给海洋着色)
    const hh = s.land ? Math.max(0, s.h) : 0;
    hgt[j * W + i] = Math.max(0, Math.min(255, Math.round((hh / HMAX) * 255)));
    // 水深: 陆地=255 (任意非零), 海洋按 sqrt(depth/4500) 归一 (浅滩细节更多)
    bat[j * W + i] = s.land ? 255 : Math.max(0, Math.min(255, Math.round(255 * Math.sqrt(Math.min(1, (s.depth || 0) / 4500)))));
  }
  if ((j & 63) === 0) process.stdout.write(`\r行 ${j}/${H}`);
}
process.stdout.write('\n');
fs.mkdirSync(OUT, { recursive: true });
const rawRgb = path.join(OUT, '_tmp_albedo.raw');
const rawH = path.join(OUT, '_tmp_height.raw');
const rawB = path.join(OUT, '_tmp_bathy.raw');
fs.writeFileSync(rawRgb, rgb);
fs.writeFileSync(rawH, hgt);
fs.writeFileSync(rawB, bat);

// 用 Python PIL 编码 (JPG 质量 84 / 8bit 灰度 PNG)
const py = `
from PIL import Image
import sys
W,H = ${W},${H}
a = open(r'${rawRgb}','rb').read()
im = Image.frombytes('RGB',(W,H),a)
im.save(r'${path.join(OUT, 'planet_albedo.jpg')}', quality=84, optimize=True, progressive=True)
h = open(r'${rawH}','rb').read()
im2 = Image.frombytes('L',(W,H),h)
im2.save(r'${path.join(OUT, 'planet_height.png')}', optimize=True)
b = open(r'${rawB}','rb').read()
im3 = Image.frombytes('L',(W,H),b)
im3.save(r'${path.join(OUT, 'planet_bathy.jpg')}', quality=86, optimize=True)
`;
execFileSync('python', ['-c', py], { stdio: 'inherit' });
fs.unlinkSync(rawRgb); fs.unlinkSync(rawH); fs.unlinkSync(rawB);
const meta = {
  name: cfg.name || 'Aurelia', gen: 'v2-M0', radiusKm: R, width: W, height: H, hMax: HMAX,
  albedo: 'planet_albedo.jpg', heightMap: 'planet_height.png',
  note: '等距圆柱: u=(lon+180)/360, v=(90-lat)/180; 高度=像素/255*hMax (仅陆地)',
};
fs.writeFileSync(path.join(OUT, 'planet_meta.json'), JSON.stringify(meta, null, 1));
const sz = (f) => (fs.statSync(path.join(OUT, f)).size / 1024).toFixed(0) + 'KB';
console.log('baked', W + 'x' + H, 'in', ((Date.now() - t0) / 1000).toFixed(1) + 's',
  '| albedo', sz('planet_albedo.jpg'), '| height', sz('planet_height.png'), '| bathy', sz('planet_bathy.jpg'));
