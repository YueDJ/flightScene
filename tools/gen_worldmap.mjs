// 离线生成山海界底图与近岸数据贴图 (等距圆柱投影)
// 输出:
//   world/aurelia_map.png   6144x3072 RGB  群系配色 + 山体晕渲 (供航图/抵达星球)
//   world/aurelia_coast.png 6144x3072 RGBA R=近岸浅水因子 G=陆地掩码 B=深度因子 (供海面着色器)
// 用法: node tools/gen_worldmap.mjs [W H]   (默认 6144 3072; 约 3.5 min; 地形着色器底图锐化按 6144x3072 取 texel 步长)
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { fileURLToPath } from 'url';
import { createWorld } from '../src/world/worldgen.js';

const __dir = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dir, '..');
const W = +(process.argv[2] || 6144), H = +(process.argv[3] || 3072);
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'world/aurelia.world.json'), 'utf8'));
const world = createWorld(cfg);

/* ---------- 最小 PNG 编码器 ---------- */
const CRC_T = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_T[n] = c >>> 0; }
function crc32(buf) { let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td), 0);
  return Buffer.concat([len, td, crc]);
}
function encodePNG(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------- 采样 ---------- */
const t0 = performance.now();
const map = new Uint8Array(W * H * 4), coast = new Uint8Array(W * H * 4);
const elev = new Float32Array(W * H);
const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
for (let py = 0; py < H; py++) {
  const lat = 90 - (py + 0.5) / H * 180;
  for (let px = 0; px < W; px++) {
    const lon = -180 + (px + 0.5) / W * 360;
    const s = world.sample(lat, lon);
    const i = (py * W + px) * 4;
    elev[py * W + px] = s.h;
    map[i] = Math.round(s.r * 255); map[i + 1] = Math.round(s.g * 255); map[i + 2] = Math.round(s.b * 255); map[i + 3] = 255;
    const shallow = s.land ? 0 : 1 - smooth(0, 30, s.sd);
    coast[i] = Math.round(shallow * 255);
    coast[i + 1] = s.land ? 255 : 0;
    coast[i + 2] = s.land ? 0 : Math.round(Math.min(1, s.depth / 5600) * 255);
    coast[i + 3] = 255;
  }
}
// 山体晕渲 (西北向光源)
for (let py = 0; py < H; py++) {
  for (let px = 0; px < W; px++) {
    const xl = (px - 1 + W) % W, xr = (px + 1) % W, yu = Math.max(0, py - 1), yd = Math.min(H - 1, py + 1);
    const dx = (elev[py * W + xr] - elev[py * W + xl]) / 520;
    const dy = (elev[yd * W + px] - elev[yu * W + px]) / 520;
    let sh = 0.5 + 0.5 * (-dx * 0.72 + dy * 0.72 - 0.02) * 0.9;
    sh = Math.max(0.62, Math.min(1.28, sh));
    const i = (py * W + px) * 4;
    if (coast[i + 1] > 128) {
      map[i] = Math.min(255, Math.round(map[i] * sh));
      map[i + 1] = Math.min(255, Math.round(map[i + 1] * sh));
      map[i + 2] = Math.min(255, Math.round(map[i + 2] * sh));
    }
  }
}
fs.writeFileSync(path.join(ROOT, 'world/aurelia_map.png'), encodePNG(W, H, map));
fs.writeFileSync(path.join(ROOT, 'world/aurelia_coast.png'), encodePNG(W, H, coast));
console.log(JSON.stringify({ W, H, ms: Math.round(performance.now() - t0), mapKB: Math.round(fs.statSync(path.join(ROOT, 'world/aurelia_map.png')).size / 1024), coastKB: Math.round(fs.statSync(path.join(ROOT, 'world/aurelia_coast.png')).size / 1024) }));
