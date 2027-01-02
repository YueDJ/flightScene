// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';
import { clamp, hash2, pFbm2, pNoise2, smoothstep, wrapDelta } from './noise.js';
import { terrainHeight, airportInfo } from './scenes.js';
import { metroHeight, metroGroveFactor, metroRiverX, metroRiverHalf } from './metropolis.js';
import { scenicX, bayRoadX } from './scenic.js';
import { genAlpineCell } from './alpine.js';
import { genSnowCell } from './snow.js';
import { genForestCell } from './forest.js';
import { genOceanCell } from './ocean.js';
import { genPlainsCell } from './plains.js';
import { genHillsCell } from './hills.js';

export const CELL = 256;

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
  if (sc.id === 'city') { genBayCell(sc, cx, cz, X0, Z0, h0, out); return; }
  genNatureCell(sc, cx, cz, X0, Z0, h0, out);
}

export function genCell(sc, cx, cz, out) {
  genCellRaw(sc, cx, cz, out);
  // 星球生态圈: 机场净空由 PlanetWorld 按真实球面机场统一剔除, 这里不做平面世界的机场矩形过滤
  const ap = sc.planetProv ? null : airportInfo(sc);
  if (!ap) return;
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

/* ---------------- 晨曦湾自然单元格: 林丛 + 草甸孤树 + 散石 + 湖畔农舍 + 风景公路车辆 ---------------- */
function genBayCell(sc, cx, cz, X0, Z0, h0, out) {
  const seed = sc.seed;
  const cxm = X0 + CELL / 2, czm = Z0 + CELL / 2;
  // 星球侧用与地形着色器逐位一致的 bayRoadX; 平面世界沿用 scenicX
  const roadAt = sc.planetProv ? bayRoadX : scenicX;

  // 风景公路上的车辆 (与地形着色器绘制的公路中心线严格一致)
  const roadM = roadAt(czm, seed);
  if (Math.abs(wrapDelta(cxm - roadM)) < CELL / 2 + 250 && hash2(cx, cz, seed + 211) > 0.44) {
    const nc = 1 + (hash2(cx, cz, seed + 213) > 0.74 ? 1 : 0);
    for (let i = 0; i < nc; i++) {
      out.car.push({
        scenic: true, oz: Z0, pos0: hash2(cx, cz + i, seed + 219) * CELL,
        dir: hash2(cx + i, cz, seed + 217) > 0.5 ? 1 : -1,
        speed: 10 + hash2(i, cz, seed + 223) * 7, y: 0,
        c: pick(CAR_COLORS, hash2(cx + cz, i, seed + 227)),
      });
    }
  }

  const ch = metroHeight(cxm, czm, seed);
  const gx = (metroHeight(cxm + 42, czm, seed) - metroHeight(cxm - 42, czm, seed)) / 84;
  const gz = (metroHeight(cxm, czm + 42, seed) - metroHeight(cxm, czm - 42, seed)) / 84;
  const g = Math.hypot(gx, gz);

  // 林丛: 阔叶大乔木为主, 云杉 / 白桦点缀 (平面模式用; 星球模式的树由 PlanetWorld 固定格子散布)
  if (!sc.skipTrees && ch > 4.5 && ch < 780) {
    const ff = metroGroveFactor(cxm, czm, ch, g, seed);
    if (ff > 0.02) {
      const n = Math.round(ff * 84 * (sc.lod ?? 1));
      for (let i = 0; i < n; i++) {
        const rx = hash2(cx * 13 + i, cz * 17, seed + 83), rz = hash2(cx * 19, cz * 23 + i, seed + 97);
        const tx = X0 + rx * CELL, tz = Z0 + rz * CELL;
        const clump = pNoise2(tx, tz, seed + 147, 0.0065);
        const keep = 0.10 + 0.94 * smoothstep(0.30, 0.45, clump);
        if (hash2(cx * 3 + i * 7, cz * 5 + i * 11, seed + 149) > keep) continue;
        const gh = metroHeight(tx, tz, seed);
        if (gh < 4.5 || gh > 780) continue;
        if (Math.abs(wrapDelta(tx - roadAt(tz, seed))) < 17) continue;
        const r = hash2(i + cx * 3, cz * 5, seed + 101);
        const r2 = hash2(i * 7 + cx, cz * 3 + 1, seed + 103);
        const gy = gh - 0.25;
        if (r < 0.14 && gh < 340) {
          const hgt = 12 + r2 * 8;
          out.birch.push({ x: tx, y: gy, z: tz, sx: hgt * 0.66, sy: hgt / 2, sz: hgt * 0.66, ry: r2 * 6.28, c: pick(BIRCH_TINTS, r * 11) });
        } else if (r < 0.32) {
          const hgt = 18 + r2 * 14;
          out.spruce.push({ x: tx, y: gy, z: tz, sx: hgt * 0.42, sy: hgt / 2, sz: hgt * 0.42, ry: r2 * 6.28, c: pick(SPRUCE_TINTS, r * 9) });
        } else {
          const hgt = 16 + r2 * 14;
          const w = hgt * (0.62 + r * 0.16);
          out.broadleaf.push({ x: tx, y: gy, z: tz, sx: w, sy: hgt / 2, sz: w, ry: r2 * 6.28, c: pick(BROAD_TINTS, r * 9) });
        }
      }
    } else if (ch > 12 && ch < 500 && g < 0.3 && hash2(cx, cz, seed + 173) > 0.84) {
      // 开阔草甸上的孤树
      const tx = X0 + hash2(cx * 7, cz * 11, seed + 175) * CELL;
      const tz = Z0 + hash2(cx * 13, cz * 5, seed + 177) * CELL;
      if (Math.abs(wrapDelta(tx - roadAt(tz, seed))) > 18) {
        const gh = metroHeight(tx, tz, seed);
        if (gh > 9 && gh < 540) {
          const r2 = hash2(cx, cz, seed + 179);
          const hgt = 17 + r2 * 11;
          const w = hgt * 0.72;
          out.broadleaf.push({ x: tx, y: gh - 0.25, z: tz, sx: w, sy: hgt / 2, sz: w, ry: r2 * 6.28, c: pick(BROAD_TINTS, r2 * 9) });
        }
      }
    }
  }

  // 草坡与河岸散石
  if (ch > 3 && ch < 430 && g < 0.34) {
    const nb = Math.floor(hash2(cx * 7, cz * 13, seed + 161) * (ch < 14 ? 3.0 : 1.4) * (sc.lod ?? 1));
    for (let i = 0; i < nb; i++) {
      const rx = hash2(cx * 17 + i, cz * 19, seed + 163), rz = hash2(cx * 23, cz * 29 + i, seed + 167);
      const x = X0 + rx * CELL, z = Z0 + rz * CELL;
      if (Math.abs(wrapDelta(x - roadAt(z, seed))) < 12) continue;
      const h = metroHeight(x, z, seed);
      if (h < 0.25 || h > 430) continue;
      const wet = h < 2.4;
      const s = (wet ? 0.65 : 1.1) + rx * (wet ? 1.3 : 2.4);
      out.rock.push({
        x, y: h + s * 0.12, z, sx: s, sy: s * (0.55 + rz * 0.3), sz: s * (0.8 + rx * 0.35),
        ry: rz * 6.28, c: wet ? pick(ROCK_TINTS, rz * 11) : pick(ROCK_TINTS, rx * 11),
      });
    }
  }

  // 河湾 / 湖畔零星农舍 (少量建筑点缀, 约每 10 格才有一处)
  if (ch > 6 && ch < 95 && g < 0.26 && h0 > 0.90) {
    const nHouses = 1 + Math.floor(hash2(cx, cz, seed + 611) * 2);
    for (let i = 0; i < nHouses; i++) {
      const zz = Z0 + 30 + hash2(cx * 5 + i, cz * 7, seed + 613) * (CELL - 60);
      const side = hash2(cx + i, cz * 3, seed + 617) > 0.5 ? 1 : -1;
      const tx = metroRiverX(zz, seed) + side * (metroRiverHalf(zz, seed) + 80 + hash2(cx + i * 3, cz, seed + 619) * 220);
      if (Math.abs(wrapDelta(tx - roadAt(zz, seed))) < 24) continue;
      const th = metroHeight(tx, zz, seed);
      if (th < 5.5 || th > 95) continue;
      const w = 8.5 + hash2(i, cx * 3, seed + 623) * 4.5;
      const d = 7 + hash2(i, cz * 3, seed + 631) * 3.5;
      const wh = 4.2 + hash2(cx + i, cz + i, seed + 641) * 1.8;
      const ry = (hash2(i, cx, seed + 643) - 0.5) * 0.5;
      out.house.push({ x: tx, y: th + wh / 2 - 0.3, z: zz, sx: w, sy: wh, sz: d, ry, c: pick(WALL_HOUSE, hash2(i, cx + cz, seed + 647)) });
      out.roof.push({ x: tx, y: th + wh - 0.45, z: zz, sx: w * 1.24, sy: 3.4 + wh * 0.24, sz: d * 1.24, ry, c: pick(ROOF_HOUSE, hash2(i, cx + cz, seed + 653)) });
    }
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
