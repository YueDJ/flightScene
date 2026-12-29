import * as THREE from 'three';
import { clamp, hash2, pFbm2, pNoise2, smoothstep, wrapDelta } from './noise.js';
import { terrainHeight, airportInfo } from './scenes.js';
import { cityInfo, metroRiverMask } from './metropolis.js';
import { genAlpineCell } from './alpine.js';
import { genSnowCell } from './snow.js';
import { genForestCell } from './forest.js';
import { genOceanCell } from './ocean.js';
import { genPlainsCell } from './plains.js';
import { genHillsCell } from './hills.js';

export const CELL = 256;
const ROAD_W = 26;      // 含两侧人行道

/* ---------------- 贴图 ---------------- */
function roadCanvas(vertical) {
  const w = 256, h = 256;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  // 人行道 (细铺装板)
  g.fillStyle = '#b4ac9c'; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(0,0,0,0.08)';
  for (let i = 0; i < 14; i++) g.fillRect(0, i * 18 + 4, w, 1.4);
  for (let i = 0; i < 10; i++) g.fillRect(i * 26 + 6, 0, 1.2, h);
  // 路缘
  g.fillStyle = '#8d867a'; g.fillRect(0, 30, w, 5); g.fillRect(0, h - 35, w, 5);
  // 沥青
  g.fillStyle = '#34393e'; g.fillRect(0, 35, w, h - 70);
  for (let i = 0; i < 420; i++) {
    const x = hash2(i, 7, 5) * w, y = 35 + hash2(i, 13, 9) * (h - 70);
    g.fillStyle = `rgba(255,255,255,${0.015 + hash2(i, 3, 11) * 0.04})`;
    g.fillRect(x, y, 2, 2);
  }
  // 轮胎磨痕 (车道中央偏亮/暗)
  for (const y of [60, 96, 160, 196]) {
    g.fillStyle = 'rgba(0,0,0,0.07)'; g.fillRect(0, y - 2, w, 4);
  }
  // 边线
  g.fillStyle = '#d8d8d2';
  g.fillRect(0, 43, w, 2.6); g.fillRect(0, h - 45.6, w, 2.6);
  // 车道虚线 (四车道: 中央双实线 + 两侧虚线)
  g.fillStyle = '#e8d890'; g.fillRect(0, h / 2 - 2.2, w, 1.2); g.fillRect(0, h / 2 + 1.0, w, 1.2);
  g.fillStyle = '#e2e2da';
  for (let x = 0; x < w; x += 62) {
    g.fillRect(x, 84, 26, 2.4); g.fillRect(x + 16, h - 86.4, 26, 2.4);
  }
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
    // 玻璃幕墙: 16 列 × 32 层整数格 (tile = 56m × 128m, 3.5m 开间 × 4m 层高)
    g.fillStyle = '#4c5d6d'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 8) {
      const rowTone = 0.88 + hash2(y, 3, 21) * 0.26;
      for (let x = 0; x < w; x += 8) {
        const v = hash2(x, y, 31);
        const tone = rowTone * (0.66 + v * 0.62);
        const warm = v > 0.9 ? 14 : 0;
        g.fillStyle = `rgb(${Math.round(146 * tone + warm)},${Math.round(164 * tone + warm * 0.6)},${Math.round(180 * tone)})`;
        g.fillRect(x + 1, y + 1, 6, 6);
        g.fillStyle = 'rgba(255,255,255,0.10)'; g.fillRect(x + 1, y + 1, 6, 2);
        if (hash2(x, y, 77) > 0.78) {
          ge.fillStyle = hash2(x, y, 91) > 0.42 ? '#ffd9a0' : '#cfe2ff';
          ge.fillRect(x + 1, y + 1, 6, 6);
        }
      }
      g.fillStyle = 'rgba(32,42,54,0.85)'; g.fillRect(0, y + 7, w, 1);
      if (y % 32 === 0) { g.fillStyle = 'rgba(255,255,255,0.14)'; g.fillRect(0, y, w, 1); }
    }
    for (let x = 0; x < w; x += 8) { g.fillStyle = 'rgba(30,40,52,0.75)'; g.fillRect(x, 0, 1, h); }
    for (let x = 0; x < w; x += 32) { g.fillStyle = 'rgba(24,32,42,0.85)'; g.fillRect(x, 0, 1.6, h); }
  } else if (kind === 'windows') {
    // 中层住宅/办公楼: 8 列 × 16 层整数格 (tile = 28m × 48m, 3.5m 开间 × 3m 层高)
    g.fillStyle = '#d4cec2'; g.fillRect(0, 0, w, h);
    for (let y = 0; y < h; y += 16) {
      g.fillStyle = 'rgba(0,0,0,0.12)'; g.fillRect(0, y + 14, w, 1.5);
      for (let x = 0; x < w; x += 16) {
        const wx = x + 3, wy = y + 3;
        g.fillStyle = '#3e4a56'; g.fillRect(wx, wy, 10, 10);
        g.fillStyle = 'rgba(255,255,255,0.30)'; g.fillRect(wx, wy, 10, 2);
        g.fillStyle = 'rgba(0,0,0,0.20)'; g.fillRect(x + 1.5, y + 13, 13, 1.5);
        if (hash2(x, y, 77) > 0.78) {
          ge.fillStyle = hash2(x, y, 91) > 0.3 ? '#ffd9a0' : '#cfe2ff';
          ge.fillRect(wx, wy, 10, 10);
        }
      }
    }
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
  if (kind === 'glass' || kind === 'windows') {
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    emissive.wrapS = emissive.wrapT = THREE.RepeatWrapping;
  }
  return { map, emissive };
}

export function makeTextures() {
  return {
    roadH: roadCanvas(false), roadV: roadCanvas(true),
    glass: facadeCanvas('glass'), windows: facadeCanvas('windows'), house: facadeCanvas('house'),
  };
}

/* ---------------- 调色板 ---------------- */
const WALL_MID = [0xe8e4da, 0xd8d0c0, 0xc8d0d8, 0xd8b8b0, 0xa8c8c0, 0xb8c8d8, 0xe0d8c8, 0xa85a48, 0x9ab0a8, 0xd0c8b8];
const WALL_HOUSE = [0xf0ead8, 0xe8d8c0, 0xd8e0e0, 0xe8c8b8, 0xc8d8c0, 0xf0f0ea, 0xe0c8d0, 0xd0d8e0];
const ROOF_HOUSE = [0xa85a48, 0x8a9098, 0x6a9a92, 0xc47a58, 0x707880, 0x96a2aa, 0xb87a66, 0x5f8a82];
const GLASS_TINT = [0xf2f5f7, 0xd8dee4, 0xbec8d2, 0xf4efe4, 0xb2bec8, 0xe4e8ea, 0x9aa8b4, 0xece6da, 0xc4ccc6, 0x8e9ca8];
const CAR_COLORS = [0x9a4a42, 0xb89a5a, 0x5a7a78, 0x6a7a5a, 0x4a6080, 0xd8d4cc, 0xa86a4a, 0x6a5a70, 0x2a2e34, 0xb0aca4];
const BROAD_TINTS = [0xffffff, 0xedf5dc, 0xdfeecc, 0xf4f6e2, 0xd4e8c4, 0xe6f0d0, 0xf4e6c4, 0xe2edd6];
const SPRUCE_TINTS = [0xffffff, 0xe6f0d8, 0xccdcc0, 0xf2f6e6, 0xb9d0b4, 0xd6e2c6];
const BIRCH_TINTS = [0xffffff, 0xf4f0cc, 0xdfe9c2, 0xe9e2b0];
const ROCK_TINTS = [0x8f8a80, 0x9a948a, 0x7c7a74, 0xa39a8c, 0x86837c];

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
function genCellRaw(sc, cx, cz, out) {
  const X0 = cx * CELL, Z0 = cz * CELL;
  const seed = sc.seed;
  const h0 = hash2(cx, cz, seed + 13);
  if (sc.id === 'alpine') { genAlpineCell(sc, cx, cz, X0, Z0, h0, out); return; }
  if (sc.id === 'snow') { genSnowCell(sc, cx, cz, X0, Z0, h0, out); return; }
  if (sc.id === 'forest') { genForestCell(sc, cx, cz, X0, Z0, h0, out); return; }
  if (sc.id === 'ocean') { genOceanCell(sc, cx, cz, X0, Z0, h0, out); return; }
  if (sc.id === 'plains') { genPlainsCell(sc, cx, cz, X0, Z0, h0, out); return; }
  if (sc.id === 'hills') { genHillsCell(sc, cx, cz, X0, Z0, h0, out); return; }
  const urban = sc.id === 'city' ? cityInfo(X0 + CELL / 2, Z0 + CELL / 2, seed) : null;
  if (urban && urban.kind !== 'none') {
    genCityCell(sc, cx, cz, X0, Z0, urban, h0, out);
    return;
  }
  genNatureCell(sc, cx, cz, X0, Z0, h0, out);
}

export function genCell(sc, cx, cz, out) {
  genCellRaw(sc, cx, cz, out);
  const ap = airportInfo(sc);
  const rxLim = ap.coreHW + 18, rzLim = ap.coreHL + 18;
  const treeKeys = { spruce: 1, larch: 1, birch: 1, broadleaf: 1, snowspruce: 1, palm: 1 };
  for (const k in out) {
    const arr = out[k];
    if (!Array.isArray(arr) || !arr.length) continue;
    const isTree = !!treeKeys[k];
    let w = 0;
    for (let i = 0; i < arr.length; i++) {
      const r = arr[i];
      if (r.vert !== undefined && r.ox !== undefined) {
        // 车流记录: lane/pos0 + ox/oz
        const px = r.vert ? r.lane : r.ox + r.pos0;
        const pz = r.vert ? r.oz + r.pos0 : r.lane;
        if (Math.abs(wrapDelta(px - ap.x)) < rxLim && Math.abs(wrapDelta(pz - ap.z)) < rzLim) continue;
      } else if (r.x !== undefined && r.z !== undefined) {
        const hx = (r.sx || 0) * 0.5, hz = (r.sz != null ? r.sz : r.sx || 0) * 0.5;
        const ax = Math.abs(wrapDelta(r.x - ap.x)), az = Math.abs(wrapDelta(r.z - ap.z));
        if (ax < rxLim + hx + (isTree ? 45 : 0) && az < rzLim + hz + (isTree ? 40 : 0)) continue;
        // 跑道两端进近/起飞净空走廊: 清除走廊内树木避免进近视角剪影压住跑道面
        if (isTree && ax < 105 + hx && az < ap.len * 0.5 + 1050) continue;
      }
      arr[w++] = r;
    }
    arr.length = w;
  }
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
    const rv = metroRiverMask(px, pz, sc.seed);
    // 城市: 只要路下有河岸下切 (rv>0.03 时地面已低于台地 1m 以上) 就按整段桥面落到桥墩, 不留悬空路段
    const wet = city ? (g < 4 || rv > 0.03) : (g < 0.5 || rv > 0.4);
    samples.push({ px, pz, g, wet });
    if (g < minG) minG = g;
    if (wet) waterN++; else { landSum += g; landN++; }
  }
  const waterFrac = waterN / N;
  if (waterFrac > 0.6 && !city) return;
  const bridge = city ? waterN > 0 : (waterFrac > 0.04 && sc.water !== 'ocean' && sc.water !== 'lake');
  const landY = landN ? landSum / landN : y;
  const deckBase = city && bridge ? y : Math.max(landY, city ? y - 0.6 : (bridge ? 9 : landY));
  const rec = bridge
    ? { x, y: deckBase - 0.51, z, sx: vertical ? ROAD_W : len, sy: 1.5, sz: vertical ? len : ROAD_W, ry: 0, c: 0xffffff }
    : { x, y: deckBase + 0.12, z, sx: vertical ? ROAD_W : len, sy: 0.24, sz: vertical ? len : ROAD_W, ry: 0, c: 0xffffff };
  (vertical ? out.roadV : out.roadH).push(rec);
  if (bridge) {
    const top = deckBase + 0.24;
    // 桥面护栏
    if (city) {
      for (const side of [-1, 1]) {
        const off = side * (ROAD_W / 2 - 0.5);
        out.detail.push({
          x: x + (vertical ? off : 0), y: top + 0.55, z: z + (vertical ? 0 : off),
          sx: vertical ? 0.5 : len, sy: 1.1, sz: vertical ? len : 0.5, ry: 0, c: 0xd0ccc2,
        });
      }
    }
    for (let i = 0; i < N; i++) {
      const s = samples[i];
      if (!s.wet && s.g > top - 0.6) continue;
      if (i % 2 === 1) continue;
      const bot = Math.min(s.g, -6) - 2;
      if (top - bot < 2) continue;
      out.pier.push({ x: s.px, y: (top + bot) / 2, z: s.pz, sx: 4.8, sy: top - bot, sz: 4.8, ry: 0, c: 0x8f8a80 });
    }
  }
  return minG;
}

function tree(sc, x, z, out, kind, hgt, ry) {
  const gh = terrainHeight(sc, x, z);
  if (gh < 3 || gh > 1100) return;
  const r = hash2(x | 0, z | 0, sc.seed + 101);
  const r2 = hash2(x | 0, z | 0, sc.seed + 107);
  const th = hgt || (8 + r * 7);
  const yaw = ry != null ? ry : r2 * 6.28;
  if (kind === 'conifer') {
    out.spruce.push({ x, y: gh - 0.25, z, sx: th * 0.42, sy: th / 2, sz: th * 0.42, ry: yaw, c: pick(SPRUCE_TINTS, r * 9) });
  } else if (kind === 'birch') {
    out.birch.push({ x, y: gh - 0.25, z, sx: th * 0.66, sy: th / 2, sz: th * 0.66, ry: yaw, c: pick(BIRCH_TINTS, r * 11) });
  } else {
    const w = th * (0.60 + r * 0.16);
    out.broadleaf.push({ x, y: gh - 0.25, z, sx: w, sy: th / 2, sz: w, ry: yaw, c: pick(BROAD_TINTS, r * 9) });
  }
}

function genCityCell(sc, cx, cz, X0, Z0, urban, h0, out) {
  const y = urban.plateau;
  const seed = sc.seed;
  const gy = (px, pz) => terrainHeight(sc, px, pz);

  // 路网: 每 128m 一条街 (四车道 + 人行道)
  road(sc, X0 + 128, Z0, CELL, false, out, y);
  road(sc, X0 + 128, Z0 + 128, CELL, false, out, y);
  road(sc, X0, Z0 + 64, 102, true, out, y);
  road(sc, X0, Z0 + 192, 102, true, out, y);
  road(sc, X0 + 128, Z0 + 64, 102, true, out, y);
  road(sc, X0 + 128, Z0 + 192, 102, true, out, y);

  const blocks = [[64, 64], [192, 64], [64, 192], [192, 192]];
  for (let bi = 0; bi < 4; bi++) {
    const [bx, bz] = blocks[bi];
    const bX = X0 + bx, bZ = Z0 + bz;
    const bh = hash2(cx * 4 + bi, cz, seed + 29);
    const gc = gy(bX, bZ);
    if (gc < y - 2.5) continue; // 河道占用街区
    const baseY = Math.max(gc, y - 0.25);
    const park = (urban.kind !== 'core' && bh > 0.84) || (urban.kind === 'core' && bh > 0.92);
    if (park) {
      const n = 16 + Math.floor(bh * 10);
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 9 + i, cz * 3 + bi, seed + 41), rz = hash2(cx * 5, cz * 7 + i + bi, seed + 53);
        const px = bX - 42 + rx * 84, pz = bZ - 42 + rz * 84;
        const k = hash2(i, bi, seed + 61);
        const kind = k > 0.72 ? 'conifer' : k > 0.60 ? 'birch' : 'broad';
        tree(sc, px, pz, out, kind, 9.5 + rx * 7);
      }
      continue;
    }
    if (urban.kind === 'core') {
      const n = 2 + (bh > 0.55 ? 1 : 0);
      const cells = [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0.5]];
      for (let i = 0; i < n; i++) {
        const [qx, qz] = cells[(i + (bh > 0.7 ? 3 : 0)) % 4];
        const rx = hash2(cx * 7 + i + bi, cz * 3, seed + 41), rz = hash2(cx * 5, cz * 11 + i + bi, seed + 53);
        const rh = hash2(cx + i + bi, cz - i, seed + 67);
        const w = 20 + rh * 15, d = 20 + rx * 15;
        const px = bX - 25 + qx * 50 + (rx - 0.5) * 9;
        const pz = bZ - 25 + qz * 50 + (rz - 0.5) * 9;
        const g = gy(px, pz);
        if (g < y - 1.2) continue;
        // 越靠城市中心越高, 形成天际线
        const centerK = clamp(1.34 - urban.d / 1500, 0.38, 1.34);
        const hgt = Math.min(255, (46 + Math.pow(rh, 2.0) * 290) * centerK);
        const tint = pick(GLASS_TINT, rh);
        out.tower.push({ x: px, y: g + hgt / 2, z: pz, sx: w, sy: hgt, sz: d, ry: 0, c: tint });
        // 退台塔冠
        if (hgt > 95) {
          const th2 = 10 + rx * 24;
          const w2 = w * (0.62 + rz * 0.14);
          out.top.push({ x: px + (rx - 0.5) * 3, y: g + hgt + th2 / 2 - 0.8, z: pz + (rz - 0.5) * 3, sx: w2, sy: th2, sz: w2 * (0.8 + rh * 0.2), ry: 0, c: pick(GLASS_TINT, rx) });
          // 天线 / 桅杆
          if (rh > 0.52) {
            const sh = 8 + rx * 10;
            out.detail.push({ x: px, y: g + hgt + th2 + sh / 2 - 0.6, z: pz, sx: 1.3, sy: sh, sz: 1.3, ry: 0, c: 0x9aa0a6 });
          }
        }
        // 屋顶设备
        const nd = 1 + Math.floor(rz * 3);
        for (let k = 0; k < nd; k++) {
          out.detail.push({
            x: px - w * 0.28 + hash2(k, i + bi, seed + 71) * w * 0.56, y: g + hgt + 1.0, z: pz - d * 0.28 + hash2(i, k + bi, seed + 73) * d * 0.56,
            sx: 3.4 + rx * 4.5, sy: 3.0, sz: 3.4 + rz * 4.5, ry: 0, c: 0xb8b4ac,
          });
        }
        // 街角行道树
        for (let k = 0; k < 3; k++) {
          const side = k === 0 ? -1 : 1;
          const tpx = k === 2 ? px + side * (w / 2 + 9) : px + (k === 0 ? -1 : 1) * (w * 0.26);
          const tpz = k === 2 ? pz : pz + side * (d / 2 + 9);
          if (Math.abs(tpx - bX) < 46 && Math.abs(tpz - bZ) < 46) tree(sc, tpx, tpz, out, 'broad', 8.5 + rx * 4);
        }
      }
    } else if (urban.kind === 'urban') {
      const bigTower = bh > 0.80;
      if (bigTower) {
        const rx = hash2(cx * 7 + bi, cz * 3, seed + 41), rz = hash2(cx * 5, cz * 11 + bi, seed + 53);
        const rh = hash2(cx + bi, cz, seed + 67);
        const w = 23 + rh * 9, d = 23 + rx * 9;
        const px = bX + (rx - 0.5) * 16, pz = bZ + (rz - 0.5) * 16;
        const g = gy(px, pz);
        if (g > y - 1.2) {
          const hgt = 72 + rh * 58;
          out.tower.push({ x: px, y: g + hgt / 2, z: pz, sx: w, sy: hgt, sz: d, ry: 0, c: pick(GLASS_TINT, rh) });
          out.top.push({ x: px, y: g + hgt + 8, z: pz, sx: w * 0.66, sy: 17, sz: d * 0.66, ry: 0, c: pick(GLASS_TINT, rx) });
          out.detail.push({ x: px, y: g + hgt + 18.5, z: pz, sx: 1.1, sy: 14, sz: 1.1, ry: 0, c: 0x9aa0a6 });
          for (let k = 0; k < 4; k++) {
            const a = k * Math.PI / 2 + 0.6;
            tree(sc, px + Math.cos(a) * (w * 0.72), pz + Math.sin(a) * (d * 0.72), out, k === 1 ? 'conifer' : 'broad', 9 + rx * 4);
          }
        }
        continue;
      }
      const n = 4 + Math.floor(bh * 3);
      for (let i = 0; i < n; i++) {
        const gx = i % 2, gz = Math.floor(i / 2) % 2;
        const rx = hash2(cx * 7 + i + bi, cz * 3, seed + 41), rz = hash2(cx * 5, cz * 11 + i + bi, seed + 53);
        const rh = hash2(cx + i + bi, cz - i, seed + 67);
        const w = 16 + rh * 10, d = 15 + rx * 10;
        const hgt = 14 + Math.pow(rh, 1.35) * 40;
        const px = bX - 25 + gx * 46 + rx * 8, pz = bZ - 25 + gz * 46 + rz * 8;
        const g = gy(px, pz);
        if (g < y - 1.2) continue;
        out.mid.push({ x: px, y: g + hgt / 2, z: pz, sx: w, sy: hgt, sz: d, ry: 0, c: pick(WALL_MID, rh) });
        out.detail.push({ x: px + w * 0.18, y: g + hgt + 0.9, z: pz - d * 0.15, sx: w * 0.3, sy: 2.2, sz: d * 0.3, ry: 0, c: 0xa8a49c });
        if (rz > 0.35) tree(sc, px + (gx ? 1 : -1) * (w / 2 + 7), pz + (gz ? 1 : -1) * (d / 2 + 7), out, rz > 0.8 ? 'conifer' : 'broad', 8 + rx * 5);
      }
    } else { // suburb
      // 2 排 × 4 列 独栋住宅 + 院落树
      for (let row = 0; row < 2; row++) {
        for (let col = 0; col < 4; col++) {
          const i = row * 4 + col;
          const rx = hash2(cx * 7 + i + bi, cz * 3, seed + 41), rz = hash2(cx * 5, cz * 11 + i + bi, seed + 53);
          const rh = hash2(cx + i + bi, cz - i, seed + 67);
          const w = 11.5 + rh * 4.5, d = 9.5 + rx * 3.5;
          const wh = 5.2 + rh * 3.2, rh2 = 3.0 + rz * 2.2;
          const px = bX - 39 + col * 26 + (rx - 0.5) * 4;
          const pz = bZ - 27 + row * 54 + (rz - 0.5) * 4;
          const g = gy(px, pz);
          if (g < y - 1.2) continue;
          const ry = (row === 1 ? Math.PI : 0) + (rz - 0.5) * 0.08;
          out.house.push({ x: px, y: g + wh / 2, z: pz, sx: w, sy: wh, sz: d, ry, c: pick(WALL_HOUSE, rh) });
          out.roof.push({ x: px, y: g + wh - 0.15, z: pz, sx: w * 1.16, sy: rh2, sz: d * 1.18, ry, c: pick(ROOF_HOUSE, rz) });
          if (hash2(i, bi + cx, seed + 71) > 0.42) {
            tree(sc, px + (col % 2 ? 1 : -1) * (w / 2 + 5.5), pz + (row ? 1 : -1) * (d / 2 + 5.5), out, hash2(i, cz, seed + 73) > 0.82 ? 'conifer' : 'broad', 7.5 + rx * 5);
          }
        }
      }
    }
  }

  // 行道树 (沿本格两条横向街道与两条纵向街道)
  const treeP = urban.kind === 'core' ? 0.42 : urban.kind === 'urban' ? 0.62 : 0.58;
  for (const rz of [0, 128]) {
    for (let i = 0; i < 8; i++) {
      const tx = X0 + 18 + i * 32 + (hash2(cx * 3 + i, cz + rz, seed + 83) - 0.5) * 8;
      if (Math.abs(tx - X0) < 18 || Math.abs(tx - (X0 + 128)) < 18 || Math.abs(tx - (X0 + 256)) < 18) continue;
      for (const side of [-1, 1]) {
        if (hash2(cx * 5 + i, cz * 7 + rz + side, seed + 89) > treeP) continue;
        const tz = Z0 + rz + side * 12.2;
        const gh = gy(tx, tz);
        if (gh < y - 2) continue;
        tree(sc, tx, tz, out, hash2(i, side + rz, seed + 91) > 0.85 ? 'conifer' : 'broad', 8.5 + hash2(i, cx, seed + 93) * 4.5);
      }
    }
  }
  for (const rx of [0, 128]) {
    for (const seg of [64, 192]) {
      for (let i = 0; i < 3; i++) {
        const tz = Z0 + seg - 36 + i * 36 + (hash2(cx + i, cz * 3 + seg, seed + 95) - 0.5) * 8;
        for (const side of [-1, 1]) {
          if (hash2(cx * 7 + i, cz * 5 + seg + side, seed + 97) > treeP) continue;
          const tx = X0 + rx + side * 12.2;
          const gh = gy(tx, tz);
          if (gh < y - 2) continue;
          tree(sc, tx, tz, out, 'broad', 8.5 + hash2(i, cz, seed + 99) * 4);
        }
      }
    }
  }

  // 路灯
  for (const [lx, lz] of [[13, 13], [115, 115], [141, 141], [13, 141]]) {
    const lg = gy(X0 + lx, Z0 + lz);
    if (lg < y - 1.2) continue;
    out.lamp.push({ x: X0 + lx, y: lg + 3.6, z: Z0 + lz, sx: 1, sy: 7.2, sz: 1, ry: 0, c: 0x3a4048 });
    out.lampHead.push({ x: X0 + lx, y: lg + 7.4, z: Z0 + lz, sx: 1, sy: 1, sz: 1, ry: 0, c: 0xffd9a0 });
  }

  // 车流: 四车道, 分布在本格街道上
  const nc = 2 + Math.floor(h0 * 3);
  for (let i = 0; i < nc; i++) {
    const vert = hash2(cx + i * 3, cz, seed + 113) > 0.5;
    const dir = hash2(cx, cz + i * 5, seed + 127) > 0.5 ? 1 : -1;
    const roadIdx = hash2(i, cx + cz, seed + 131) > 0.5 ? 128 : 0;
    const laneOff = dir * (hash2(i * 3, cz, seed + 133) > 0.5 ? 2.3 : 6.8);
    const lane = (vert ? X0 + roadIdx : Z0 + roadIdx) + laneOff;
    out.car.push({
      vert, lane, dir, pos0: hash2(cx * 3 + i, cz, seed + 137) * CELL,
      ox: X0, oz: Z0,
      speed: 11 + hash2(i, cz, seed + 139) * 8, y: y + 0.92,
      c: pick(CAR_COLORS, hash2(cx + cz, i, seed + 149)),
    });
  }
}

function genNatureCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  if (h0 > 0.95) return;
  const cxm = X0 + CELL / 2, czm = Z0 + CELL / 2;
  const gh = terrainHeight(sc, cxm, czm);

  // 林地斑块 (与地形着色中的 wood 因子一致)
  const wood = pFbm2(cxm, czm, seed + 421, 0.0016, 2);
  const ff = smoothstep(0.48, 0.62, wood);
  if (gh > 4 && ff > 0.03) {
    const n = Math.round(ff * 58 * (sc.lod ?? 1));
    for (let i = 0; i < n; i++) {
      const rx = hash2(cx * 13 + i, cz * 17, seed + 83), rz = hash2(cx * 19, cz * 23 + i, seed + 97);
      const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
      if (hash2(cx * 3 + i * 7, cz * 5 + i * 11, seed + 149) > 0.12 + 0.88 * smoothstep(0.30, 0.46, pNoise2(tx, tz, seed + 147, 0.0065))) continue;
      const r = hash2(i + cx * 3, cz * 5, seed + 101);
      const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
      if (r < 0.12) tree(sc, tx, tz, out, 'birch', 11 + r2 * 7);
      else if (r < 0.46) tree(sc, tx, tz, out, 'conifer', 15 + r2 * 12);
      else tree(sc, tx, tz, out, 'broad', 14 + r2 * 10);
    }
  }
  // 乡野散落乔木
  if (hash2(cx, cz, seed + 161) > 0.62 && gh > 4) {
    const tx = X0 + hash2(cx * 3, cz * 7, seed + 163) * CELL;
    const tz = Z0 + hash2(cx * 5, cz * 11, seed + 167) * CELL;
    tree(sc, tx, tz, out, hash2(cx, cz, seed + 171) > 0.75 ? 'conifer' : 'broad', 11 + hash2(cx, cz, seed + 173) * 8);
  }
  // 乡野农舍
  if (h0 < 0.055 && gh > 6) {
    const fx = X0 + 60 + h0 * 300, fz = Z0 + 70 + hash2(cx, cz, seed + 163) * 130;
    const fh = terrainHeight(sc, fx, fz);
    if (fh > 5) {
      out.house.push({ x: fx, y: fh + 4.0, z: fz, sx: 16, sy: 8, sz: 12, ry: 0.1, c: 0xe8dcc8 });
      out.roof.push({ x: fx, y: fh + 7.8, z: fz, sx: 18, sy: 5.2, sz: 14, ry: 0.1, c: 0x9a4a3a });
      out.silo.push({ x: fx + 14, y: fh + 6.5, z: fz + 5, sx: 3.0, sy: 13, sz: 3.0, ry: 0, c: 0xd4d0c4 });
    }
  }
  // 河岸与山坡散石
  if (gh > 3 && gh < 400) {
    const nb = Math.floor(hash2(cx * 7, cz * 13, seed + 181) * 1.6 * (sc.lod ?? 1));
    for (let i = 0; i < nb; i++) {
      const x = X0 + hash2(cx * 17 + i, cz * 19, seed + 163) * CELL;
      const z = Z0 + hash2(cx * 23, cz * 29 + i, seed + 167) * CELL;
      const h = terrainHeight(sc, x, z);
      if (h < 0.3 || h > 400) continue;
      const s = 0.9 + hash2(cx * 11 + i, cz * 5, seed + 191) * 2.4;
      out.rock.push({ x, y: h + s * 0.12, z, sx: s, sy: s * 0.62, sz: s * 0.86, ry: hash2(i, cx, seed + 193) * 6.28, c: pick(ROCK_TINTS, hash2(i, cz, seed + 195) * 11) });
    }
  }
}
