import * as THREE from 'three';
import { clamp, hash2, fbm2 } from './noise.js';
import { terrainHeight, riverMask, cityInfo, scenicX } from './scenes.js';
import { genAlpineCell } from './alpine.js';

export const CELL = 260;
const ROAD_W = 26;      // 含两侧人行道

/* ---------------- 贴图 ---------------- */
function roadCanvas(vertical) {
  const w = 256, h = 256;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  // 人行道
  g.fillStyle = '#b4ac9c'; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(0,0,0,0.10)';
  for (let i = 0; i < 14; i++) g.fillRect(0, i * 18 + 4, w, 1.4);
  // 路缘
  g.fillStyle = '#8d867a'; g.fillRect(0, 30, w, 5); g.fillRect(0, h - 35, w, 5);
  // 沥青
  g.fillStyle = '#33383d'; g.fillRect(0, 35, w, h - 70);
  for (let i = 0; i < 260; i++) {
    const x = hash2(i, 7, 5) * w, y = 35 + hash2(i, 13, 9) * (h - 70);
    g.fillStyle = `rgba(255,255,255,${0.02 + hash2(i, 3, 11) * 0.04})`;
    g.fillRect(x, y, 2, 2);
  }
  // 边线
  g.fillStyle = '#d8d8d2'; g.fillRect(0, 44, w, 3); g.fillRect(0, h - 47, w, 3);
  // 中央虚线
  g.fillStyle = '#e8e8e0';
  for (let x = 0; x < w; x += 42) g.fillRect(x, h / 2 - 2, 24, 4);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  if (vertical) tex.rotation = Math.PI / 2;
  return tex;
}

function facadeCanvas(kind) {
  const w = 128, h = 256;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  const e = document.createElement('canvas'); e.width = w; e.height = h;
  const ge = e.getContext('2d');
  ge.fillStyle = '#000'; ge.fillRect(0, 0, w, h);
  if (kind === 'glass') {
    g.fillStyle = '#dbe6ec'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 12) {
      g.fillStyle = 'rgba(255,255,255,0.22)'; g.fillRect(0, y, w, 2);
      g.fillStyle = 'rgba(40,60,84,0.22)'; g.fillRect(0, y + 10, w, 2);
      for (let x = 0; x < w; x += 16) {
        g.fillStyle = `rgba(170,205,232,${0.10 + hash2(x, y, 3) * 0.22})`;
        g.fillRect(x + 1, y + 2, 14, 8);
        if (hash2(x, y, 77) > 0.62) {
          ge.fillStyle = hash2(x, y, 91) > 0.4 ? '#ffd9a0' : '#cfe2ff';
          ge.fillRect(x + 1, y + 2, 14, 8);
        }
      }
    }
    for (let x = 0; x < w; x += 16) { g.fillStyle = 'rgba(60,80,104,0.34)'; g.fillRect(x, 0, 1.6, h); }
  } else if (kind === 'windows') {
    g.fillStyle = '#c9c4ba'; g.fillRect(0, 0, w, h);
    for (let y = 8; y < h - 8; y += 22) for (let x = 8; x < w - 8; x += 20) {
      g.fillStyle = '#4a5560'; g.fillRect(x, y, 12, 14);
      g.fillStyle = 'rgba(255,255,255,0.35)'; g.fillRect(x, y, 12, 3);
      g.fillStyle = 'rgba(0,0,0,0.18)'; g.fillRect(x - 2, y + 15, 16, 2);
      if (hash2(x, y, 77) > 0.5) {
        ge.fillStyle = hash2(x, y, 91) > 0.3 ? '#ffd9a0' : '#cfe2ff';
        ge.fillRect(x, y, 12, 14);
      }
    }
    g.fillStyle = 'rgba(0,0,0,0.10)'; g.fillRect(0, 0, w, 6);
  } else { // house wall
    g.fillStyle = '#efe9dd'; g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(0,0,0,0.05)';
    for (let y = 0; y < h; y += 8) g.fillRect(0, y, w, 1);
    for (const [x, y] of [[20, 60], [76, 60], [20, 150], [76, 150]]) {
      g.fillStyle = '#3d4750'; g.fillRect(x, y, 30, 40);
      g.fillStyle = 'rgba(255,255,255,0.4)'; g.fillRect(x, y, 30, 6);
      g.fillStyle = '#efe9dd'; g.fillRect(x + 13, y, 3, 40);
      if (hash2(x, y, 77) > 0.45) { ge.fillStyle = '#ffd9a0'; ge.fillRect(x, y, 30, 40); }
    }
    g.fillStyle = '#6a4a34'; g.fillRect(48, 190, 30, 66);
  }
  const map = new THREE.CanvasTexture(c); map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = 8;
  const emissive = new THREE.CanvasTexture(e); emissive.colorSpace = THREE.SRGBColorSpace;
  return { map, emissive };
}

export function makeTextures() {
  return {
    roadH: roadCanvas(false), roadV: roadCanvas(true),
    glass: facadeCanvas('glass'), windows: facadeCanvas('windows'), house: facadeCanvas('house'),
  };
}

/* ---------------- 调色板 (对标参考图) ---------------- */
const WALL_MID = [0xe8e4da, 0xd8d0c0, 0xc8d0d8, 0xd8b8b0, 0xa8c8c0, 0xb8c8d8, 0xe0d8c8, 0xa85a48, 0x9ab0a8, 0xd0c8b8];
const WALL_HOUSE = [0xf0ead8, 0xe8d8c0, 0xd8e0e0, 0xe8c8b8, 0xc8d8c0, 0xf0f0ea, 0xe0c8d0, 0xd0d8e0];
const ROOF_HOUSE = [0x8a4a3a, 0x6a7078, 0x4a7a72, 0xb06040, 0x505860, 0x7a8890, 0x9a5a4a, 0x3f6a62];
const GLASS_TINT = [0xd2e0ea, 0xc4d6e6, 0xdce8ee, 0xb4c8dc, 0xcad8e2, 0xd6e2e8, 0xa4bcd4];
const CAR_COLORS = [0x9a4a42, 0xb89a5a, 0x5a7a78, 0x6a7a5a, 0x4a6080, 0xd8d4cc, 0xa86a4a, 0x6a5a70, 0x2a2e34, 0xb0aca4];
const LEAF = [0x4c7438, 0x587e3e, 0x406a32, 0x638647, 0x476f38, 0x6b8a4c, 0x54703a, 0x788a4a];
const LEAF_FOREST = [0x35603a, 0x3f6c42, 0x2f5836, 0x4a7848, 0x3b6740, 0x446f41, 0x527a45, 0x386a3f];
const LEAF_AUTUMN = [0xc89a6a, 0xb88a5a, 0xa89040, 0xba7a48];
const CONIFER = [0x2a4c3c, 0x254638, 0x315648, 0x1e3f32, 0x2d5040, 0x36594a];

const pick = (arr, h) => arr[Math.floor(h * arr.length) % arr.length];

/* 屋顶几何: 双坡顶 */
export function roofGeometry() {
  const v = new Float32Array([
    -0.5, 0, -0.5, 0.5, 0, -0.5, 0, 1, -0.5,
    -0.5, 0, 0.5, 0, 1, 0.5, 0.5, 0, 0.5,
    -0.5, 0, -0.5, 0, 1, -0.5, 0, 1, 0.5, -0.5, 0, 0.5,
    0.5, 0, -0.5, 0.5, 0, 0.5, 0, 1, 0.5, 0, 1, -0.5,
  ]);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(v, 3));
  geo.computeVertexNormals();
  return geo;
}

/* ---------------- 单元格生成 ---------------- */
/* out 各数组收集实例记录 {x,y,z,sx,sy,sz,ry,c} */
export function genCell(sc, cx, cz, out) {
  const X0 = cx * CELL, Z0 = cz * CELL;
  const seed = sc.seed;
  const h0 = hash2(cx, cz, seed + 13);
  const urban = sc.id === 'city' ? cityInfo(X0 + 130, Z0 + 130, seed) : null;

  if (sc.id === 'alpine') { genAlpineCell(sc, cx, cz, X0, Z0, h0, out); return; }
  // 内容只由世界坐标决定, 与相机距离无关 → 散布窗口重建后同一格内容完全一致, 不跳变
  if (urban && urban.kind !== 'none') {
    genCityCell(sc, cx, cz, X0, Z0, urban, h0, out);
    return;
  }
  genNatureCell(sc, cx, cz, X0, Z0, h0, out);
}

function road(sc, x, z, len, vertical, out, y) {
  // 沿路采样: 陆地段贴合地面; 城市路段只要触及河道/河岸就整段架桥并落到桥墩上
  const N = 9;
  const city = sc.id === 'city';
  let waterN = 0, landSum = 0, landN = 0, minG = Infinity;
  const samples = [];
  for (let i = 0; i < N; i++) {
    const t = (i + 0.5) / N;
    const px = vertical ? x : x - len / 2 + t * len;
    const pz = vertical ? z - len / 2 + t * len : z;
    const g = terrainHeight(sc, px, pz);
    const rv = riverMask(px, pz, sc.seed, city ? 1.15 : 1);
    // 城市: 只要路下有河岸下切 (rv>0.03 时地面已低于台地 1m 以上) 就按整段桥面落到桥墩, 不留悬空路段
    const wet = city ? (g < 4 || rv > 0.03) : (g < 0.5 || rv > 0.4);
    samples.push({ px, pz, g, wet });
    if (g < minG) minG = g;
    if (wet) waterN++; else { landSum += g; landN++; }
  }
  const waterFrac = waterN / N;
  if (waterFrac > 0.6 && !city) return; // 自然场景河面太宽不修路; 城市一律架桥
  const bridge = city ? waterN > 0 : (waterFrac > 0.04 && sc.water !== 'ocean' && sc.water !== 'lake');
  const landY = landN ? landSum / landN : y;
  // 桥面/路面顶面统一在 deckBase + 0.24
  const deckBase = city && bridge ? y : Math.max(landY, city ? y - 0.6 : (bridge ? 9 : landY));
  const rec = bridge
    ? { x, y: deckBase - 0.51, z, sx: vertical ? ROAD_W : len, sy: 1.5, sz: vertical ? len : ROAD_W, ry: 0, c: 0xffffff }
    : { x, y: deckBase + 0.12, z, sx: vertical ? ROAD_W : len, sy: 0.24, sz: vertical ? len : ROAD_W, ry: 0, c: 0xffffff };
  (vertical ? out.roadV : out.roadH).push(rec);
  if (bridge) {
    for (let i = 0; i < N; i++) {
      const s = samples[i];
      const top = deckBase + 0.24;
      // 陆地段若已贴地则不需要桥墩; 河面/岸坡段落墩, 隔点布置 (跨度约 23~58m) 控制实例数
      if (!s.wet && s.g > top - 0.6) continue;
      if (i % 2 === 1) continue;
      const bot = Math.min(s.g, -6) - 2;
      if (top - bot < 2) continue;
      out.pier.push({ x: s.px, y: (top + bot) / 2, z: s.pz, sx: 4.5, sy: top - bot, sz: 4.5, ry: 0, c: 0x8f8a80 });
    }
  }
  return minG;
}

function tree(sc, x, z, out, kind, hgt) {
  const gh = terrainHeight(sc, x, z);
  if (gh < 3 || gh > (sc.id === 'snow' ? 1000 : 1500)) return;
  const r = hash2(x | 0, z | 0, sc.seed + 101);
  const th = hgt || (8 + r * 12);
  if (kind === 'conifer') {
    out.conifer.push({ x, y: gh + th * 0.42, z, sx: th * 0.34, sy: th * 0.95, sz: th * 0.34, ry: r * 6.28, c: pick(CONIFER, r) });
    if (sc.snow) out.snowcap.push({ x, y: gh + th * 0.69, z, sx: th * 0.26, sy: th * 0.42, sz: th * 0.26, ry: r * 6.28, c: 0xf2f6fa });
  } else if (sc.id === 'forest') {
    // 森林树冠更宽更低, 树冠彼此搭接直接盖住地表 (无树干) → 从空中读成连续树海
    const cr = th * (0.46 + r * 0.12) * 1.55;
    out.canopy.push({
      x, y: gh + th * 0.44, z, sx: cr, sy: cr * (0.82 + r * 0.22), sz: cr, ry: r * 6.28,
      c: pick(LEAF_FOREST, r),
    });
  } else {
    const cr = th * (0.34 + r * 0.14) * (sc.id === 'hills' ? 1.25 : 1);
    out.trunk.push({ x, y: gh + th * 0.2, z, sx: 1, sy: th * 0.4, sz: 1, ry: 0, c: 0x6a5038 });
    const autumn = sc.id === 'city' && hash2(x | 0, z | 0, sc.seed + 131) > 0.86;
    out.canopy.push({
      x, y: gh + th * 0.62, z, sx: cr, sy: cr * (0.85 + r * 0.3), sz: cr, ry: r * 6.28,
      c: autumn ? pick(LEAF_AUTUMN, r) : pick(LEAF, r),
    });
  }
}

function genCityCell(sc, cx, cz, X0, Z0, urban, h0, out) {
  const y = urban.plateau;
  const seed = sc.seed;
  // 建筑一律按实际地形高度落地; 河道/岸坡处 (地面明显低于台地) 不放置, 避免悬空
  const gy = (px, pz) => terrainHeight(sc, px, pz);
  // 道路: 横向通长, 纵向只填两条横路之间, 端到端相接且互不重叠
  road(sc, X0 + 130, Z0, CELL, false, out, y);
  road(sc, X0 + 130, Z0 + 130, CELL, false, out, y);
  road(sc, X0, Z0 + 65, 104, true, out, y);
  road(sc, X0, Z0 + 195, 104, true, out, y);
  road(sc, X0 + 130, Z0 + 65, 104, true, out, y);
  road(sc, X0 + 130, Z0 + 195, 104, true, out, y);

  const blocks = [[65, 65], [195, 65], [65, 195], [195, 195]];
  for (let bi = 0; bi < 4; bi++) {
    const [bx, bz] = blocks[bi];
    const bX = X0 + bx, bZ = Z0 + bz;
    const bh = hash2(cx * 4 + bi, cz, seed + 29);
    const park = bh > 0.88 && urban.kind !== 'core';
    if (park) {
      const n = 8 + Math.floor(bh * 8);
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 9 + i, cz * 3 + bi, seed + 41), rz = hash2(cx * 5, cz * 7 + i + bi, seed + 53);
        tree(sc, bX - 44 + rx * 88, bZ - 44 + rz * 88, out, hash2(i, bi, seed + 61) > 0.75 ? 'conifer' : 'broad', 9 + rx * 9);
      }
      continue;
    }
    if (urban.kind === 'core') {
      const n = 1 + (bh > 0.5 ? 1 : 0);
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 7 + i + bi, cz * 3, seed + 41), rz = hash2(cx * 5, cz * 11 + i + bi, seed + 53);
        const rh = hash2(cx + i + bi, cz - i, seed + 67);
        const w = 26 + rh * 16, d = 26 + rx * 16;
        const hgt = (60 + Math.pow(rh, 1.6) * 150) * clamp(1.25 - urban.d / 1600, 0.45, 1.2);
        const px = bX - 26 + rx * 52, pz = bZ - 26 + rz * 52;
        const g = gy(px, pz);
        if (g < y - 1.0) continue;
        out.tower.push({ x: px, y: g + hgt / 2, z: pz, sx: w, sy: hgt, sz: d, ry: 0, c: pick(GLASS_TINT, rh) });
        if (rh > 0.55) {
          const th2 = 14 + rx * 26;
          // 顶部体块下沉 0.8m 嵌入塔身, 避免共面闪烁
          out.top.push({ x: px, y: g + hgt + th2 / 2 - 0.8, z: pz, sx: w * 0.62, sy: th2, sz: d * 0.62, ry: 0, c: pick(GLASS_TINT, rx) });
        }
        const nd = 1 + Math.floor(rz * 3);
        for (let k = 0; k < nd; k++) {
          out.detail.push({
            x: px - w * 0.3 + hash2(k, i + bi, seed + 71) * w * 0.6, y: g + hgt + 1.1, z: pz - d * 0.3 + hash2(i, k + bi, seed + 73) * d * 0.6,
            sx: 4 + rx * 5, sy: 3.2, sz: 4 + rz * 5, ry: 0, c: 0xb8b4ac,
          });
        }
        for (let k = 0; k < 3; k++) tree(sc, px - w / 2 - 8 + k * (w + 16) / 2, pz + d / 2 + 9, out, 'broad', 8 + rx * 4);
      }
    } else if (urban.kind === 'urban') {
      const n = 3 + Math.floor(bh * 3);
      for (let i = 0; i < n; i++) {
        const gx = i % 2, gz = Math.floor(i / 2);
        const rx = hash2(cx * 7 + i + bi, cz * 3, seed + 41), rz = hash2(cx * 5, cz * 11 + i + bi, seed + 53);
        const rh = hash2(cx + i + bi, cz - i, seed + 67);
        const w = 17 + rh * 12, d = 17 + rx * 12;
        const hgt = 16 + Math.pow(rh, 1.4) * 34;
        const px = bX - 26 + gx * 40 + rx * 12, pz = bZ - 30 + gz * 34 + rz * 12;
        const g = gy(px, pz);
        if (g < y - 1.0) continue;
        out.mid.push({ x: px, y: g + hgt / 2, z: pz, sx: w, sy: hgt, sz: d, ry: 0, c: pick(WALL_MID, rh) });
        // 屋顶设备下沉 0.3m 嵌入楼体
        out.detail.push({ x: px + w * 0.18, y: g + hgt + 0.8, z: pz - d * 0.15, sx: w * 0.3, sy: 2.2, sz: d * 0.3, ry: 0, c: 0xa8a49c });
        if (rz > 0.5) tree(sc, px + w / 2 + 7, pz, out, 'broad', 8 + rx * 5);
      }
    } else { // suburb
      const n = 5 + Math.floor(bh * 4);
      for (let i = 0; i < n; i++) {
        const gx = i % 2, gz = Math.floor(i / 2);
        const rx = hash2(cx * 7 + i + bi, cz * 3, seed + 41), rz = hash2(cx * 5, cz * 11 + i + bi, seed + 53);
        const rh = hash2(cx + i + bi, cz - i, seed + 67);
        const w = 13 + rh * 7, d = 14 + rx * 7;
        const wh = 6 + rh * 4.5, rh2 = 3.4 + rz * 2.6;
        const px = bX - 28 + gx * 44 + rx * 10, pz = bZ - 32 + gz * 30 + rz * 10;
        const g = gy(px, pz);
        if (g < y - 1.0) continue;
        const ry = rz > 0.5 ? Math.PI / 2 : 0;
        out.house.push({ x: px, y: g + wh / 2, z: pz, sx: w, sy: wh, sz: d, ry, c: pick(WALL_HOUSE, rh) });
        // 屋顶下压 0.15m 扣住墙体, 且几何无底面 → 不再与墙顶共面
        out.roof.push({ x: px, y: g + wh - 0.15, z: pz, sx: (ry ? d : w) * 1.14, sy: rh2, sz: (ry ? w : d) * 1.14, ry, c: pick(ROOF_HOUSE, rz) });
        if (rz > 0.72) tree(sc, px + (gx ? -1 : 1) * (w / 2 + 6), pz + d / 2 + 5, out, 'broad', 7 + rx * 6);
      }
    }
  }
  // 行道树 + 路灯 + 车辆 (全部确定性生成)
  for (let i = 0; i < 5; i++) {
    const tx = X0 + 24 + i * 52;
    if (hash2(cx + i, cz, seed + 83) > 0.55) tree(sc, tx, Z0 + 17, out, 'broad', 8 + hash2(i, cx, seed + 89) * 4);
    if (hash2(cx, cz + i, seed + 97) > 0.55) tree(sc, X0 + 17, Z0 + 24 + i * 52, out, 'broad', 8 + hash2(i, cz, seed + 101) * 4);
  }
  for (const [lx, lz] of [[13, 13], [143, 143]]) {
    const lg = gy(X0 + lx, Z0 + lz);
    if (lg < y - 1.0) continue;
    out.lamp.push({ x: X0 + lx, y: lg + 3.6, z: Z0 + lz, sx: 1, sy: 7.2, sz: 1, ry: 0, c: 0x3a4048 });
    out.lampHead.push({ x: X0 + lx, y: lg + 7.4, z: Z0 + lz, sx: 1, sy: 1, sz: 1, ry: 0, c: 0xffd9a0 });
  }
  const nc = 1 + Math.floor(h0 * 3);
  for (let i = 0; i < nc; i++) {
    const vert = hash2(cx + i, cz, seed + 113) > 0.5;
    const dir = hash2(cx, cz + i, seed + 127) > 0.5 ? 1 : -1;
    const lane = (vert ? X0 : Z0) + (hash2(i, cx + cz, seed + 131) > 0.5 ? 130 : 0) + dir * 4.5;
    out.car.push({
      vert, lane, dir, pos0: hash2(cx * 3 + i, cz, seed + 137) * CELL,
      ox: X0, oz: Z0,
      speed: 9 + hash2(i, cz, seed + 139) * 7, y: y + 0.92,
      c: pick(CAR_COLORS, hash2(cx + cz, i, seed + 149)),
    });
  }
}

function genNatureCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  if (h0 > 0.94) return;
  const moist = fbm2((X0 + 130) * 0.0008, (Z0 + 130) * 0.0008, seed + 777, 2);
  const gh = terrainHeight(sc, X0 + 130, Z0 + 130);

  // 风景公路由地形着色器连续绘制; 这里只生成沿线车辆
  if (sc.id === 'hills' || sc.id === 'forest' || sc.id === 'plains') {
    const cmx = scenicX(Z0 + CELL / 2, seed);
    if (cmx >= X0 && cmx < X0 + CELL && hash2(cx, cz, seed + 211) > 0.5) {
      const nc = 1 + (hash2(cx, cz, seed + 213) > 0.72 ? 1 : 0);
      for (let i = 0; i < nc; i++) {
        out.car.push({
          scenic: true, oz: Z0, pos0: hash2(cx, cz + i, seed + 219) * CELL,
          dir: hash2(cx + i, cz, seed + 217) > 0.5 ? 1 : -1,
          speed: 9 + hash2(i, cz, seed + 223) * 8, y: 0,
          c: pick(CAR_COLORS, hash2(cx + cz, i, seed + 227)),
        });
      }
    }
  }

  let density = 0, coniferRatio = 0.3, base = 3 + h0 * 3;
  switch (sc.id) {
    case 'forest': density = 0.88; coniferRatio = 0.36; base = 22 + h0 * 8; break;
    case 'snow': density = gh < 950 ? 0.75 : 0.14; coniferRatio = 0.95; base = 7 + h0 * 5; break;
    case 'hills': density = 0.68; coniferRatio = 0.30; base = 7 + h0 * 6; break;
    case 'plains': density = 0.30; coniferRatio = 0.20; base = 3 + h0 * 2; break;
    case 'ocean': density = gh > 8 ? 0.70 : 0; coniferRatio = 0.10; base = 7 + h0 * 6; break;
    case 'city': density = 0.45; coniferRatio = 0.30; base = 4 + h0 * 4; break;
  }
  if (sc.id === 'forest' && moist > 0.68) density *= 0.30; // 林间空地
  const n = Math.round(density * base * (sc.lod ?? 1));
  const hasRoad = sc.id === 'hills' || sc.id === 'forest' || sc.id === 'plains';
  const roadClear = sc.id === 'forest' ? 38 : sc.id === 'hills' ? 24 : 16;
  for (let i = 0; i < n; i++) {
    const rx = hash2(cx * 13 + i, cz * 17, seed + 83), rz = hash2(cx * 19, cz * 23 + i, seed + 97);
    const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
    if (hasRoad && Math.abs(tx - scenicX(tz, seed)) < roadClear) continue;
    const kind = hash2(i + cx, cz, seed + 101) < coniferRatio ? 'conifer' : 'broad';
    const hgt = sc.id === 'forest' ? 18 + rx * 14 : sc.id === 'hills' ? 12 + rx * 14 : undefined;
    tree(sc, tx, tz, out, kind, hgt);
  }
  // 岩石
  if ((sc.id === 'snow' || sc.id === 'hills' || sc.id === 'forest') && gh > 200) {
    const nr = Math.round((sc.id === 'snow' ? 1.2 : 0.8) * h0);
    for (let i = 0; i < nr; i++) {
      const rx = hash2(cx * 3 + i, cz * 7, seed + 151), rz = hash2(cx * 11, cz * 5 + i, seed + 157);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      const h = terrainHeight(sc, x, z);
      if (h < 4) continue;
      const s = 3 + rx * 8;
      out.rock.push({ x, y: h + s * 0.2, z, sx: s, sy: s * 0.7, sz: s, ry: rz * 6.28, c: sc.id === 'snow' ? 0x8a7a6a : 0x8a8478 });
      if (sc.snow) out.snowcap.push({ x, y: h + s * 0.5, z, sx: s * 0.8, sy: s * 0.28, sz: s * 0.8, ry: rz * 6.28, c: 0xf2f6fa });
    }
  }
  // 农田元素
  if (sc.id === 'plains' || (sc.id === 'city' && h0 < 0.3)) {
    if (h0 < 0.1) {
      const fx = X0 + 60 + h0 * 140, fz = Z0 + 60 + hash2(cx, cz, seed + 163) * 140;
      const fh = terrainHeight(sc, fx, fz);
      if (fh > 4) {
        out.house.push({ x: fx, y: fh + 3.5, z: fz, sx: 14, sy: 7, sz: 11, ry: 0, c: 0xe8dcc8 });
        out.roof.push({ x: fx, y: fh + 6.85, z: fz, sx: 16, sy: 4.5, sz: 13, ry: 0, c: 0x9a4a3a });
        out.house.push({ x: fx + 26, y: fh + 4.5, z: fz + 6, sx: 18, sy: 9, sz: 13, ry: 0, c: 0xb05040 });
        out.roof.push({ x: fx + 26, y: fh + 8.85, z: fz + 6, sx: 20, sy: 5, sz: 15, ry: 0, c: 0x6a7078 });
      }
    }
    const nh = sc.id === 'plains' ? Math.round(h0 * 3) : 0;
    for (let i = 0; i < nh; i++) {
      const rx = hash2(cx * 5 + i, cz * 9, seed + 167), rz = hash2(cx * 7, cz * 3 + i, seed + 173);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      const h = terrainHeight(sc, x, z);
      if (h < 4) continue;
      out.hay.push({ x, y: h + 1.1, z, sx: 2.2, sy: 2.2, sz: 2.2, rx: Math.PI / 2, ry: rz * 3, c: 0xd8b860 });
    }
  }
}