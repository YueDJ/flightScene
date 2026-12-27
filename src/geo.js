import * as THREE from 'three';
import { hash2 } from './noise.js';

/* Real-world data: Esri/Maxar satellite imagery, AWS Terrarium elevation, OSM building footprints.
   All three endpoints are CORS-open and key-free. Everything degrades to the procedural world on failure. */

const RAD = Math.PI / 180;
const TILE = 256;
const EARTH_C = 40075016.686;

export const mercX = (lon, z) => (lon + 180) / 360 * TILE * 2 ** z;
export const mercY = (lat, z) => {
  const s = Math.sin(lat * RAD);
  return (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * TILE * 2 ** z;
};
export const metersPerPx = (z, lat) => EARTH_C * Math.cos(lat * RAD) / (TILE * 2 ** z);

const IMG_URL = (z, x, y) => `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;
const DEM_URL = (z, x, y) => `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;

const sleep = ms => new Promise(r => setTimeout(r, ms));
let lastOverpass = 0;

async function loadTile(url, tries = 3) {
  for (let i = 0; i < tries; i++) {
    let resp;
    try { resp = await fetch(url, { mode: 'cors' }); }
    catch (e) { if (i === tries - 1) throw e; await sleep(600 * (i + 1)); continue; }
    if (resp.ok) return await createImageBitmap(await resp.blob());
    if (resp.status === 429 || resp.status >= 500) { await sleep(800 * (i + 1)); continue; }
    throw new Error('tile ' + resp.status);
  }
  throw new Error('tile rate-limited');
}

const decodeCanvas = document.createElement('canvas');
decodeCanvas.width = TILE; decodeCanvas.height = TILE;
const decodeCtx = decodeCanvas.getContext('2d', { willReadFrequently: true });

function decodeDEM(img) {
  decodeCtx.clearRect(0, 0, TILE, TILE);
  decodeCtx.drawImage(img, 0, 0);
  const d = decodeCtx.getImageData(0, 0, TILE, TILE).data;
  const out = new Float32Array(TILE * TILE);
  for (let i = 0; i < out.length; i++) {
    out[i] = (d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256) - 32768;
  }
  return out;
}

class LRU {
  constructor(cap) { this.cap = cap; this.map = new Map(); }
  get(k) {
    const v = this.map.get(k);
    if (v !== undefined) { this.map.delete(k); this.map.set(k, v); }
    return v;
  }
  set(k, v) {
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.cap) {
      const oldKey = this.map.keys().next().value;
      this.map.delete(oldKey);
    }
  }
}

export class TileStore {
  constructor() {
    this.imgs = new LRU(340);
    this.dems = new LRU(150);
    this.inflight = new Map();
  }
  imagery(z, x, y) {
    const k = `i${z}/${x}/${y}`;
    const hit = this.imgs.get(k);
    if (hit) return Promise.resolve(hit);
    if (this.inflight.has(k)) return this.inflight.get(k);
    const p = loadTile(IMG_URL(z, x, y)).then(img => { this.imgs.set(k, img); this.inflight.delete(k); return img; })
      .catch(e => { this.inflight.delete(k); throw e; });
    this.inflight.set(k, p);
    return p;
  }
  dem(z, x, y) {
    const k = `d${z}/${x}/${y}`;
    const hit = this.dems.get(k);
    if (hit) return Promise.resolve(hit);
    if (this.inflight.has(k)) return this.inflight.get(k);
    const p = loadTile(DEM_URL(z, x, y)).then(img => { const f = decodeDEM(img); img.close(); this.dems.set(k, f); this.inflight.delete(k); return f; })
      .catch(e => { this.inflight.delete(k); throw e; });
    this.inflight.set(k, p);
    return p;
  }
}

/* Bilinear height sampling over a set of loaded DEM tiles at one zoom. */
export class HeightField {
  constructor(z, tiles) { this.z = z; this.tiles = tiles; } // Map "x,y" -> Float32Array
  px(ix, iy) {
    const tx = Math.floor(ix / TILE), ty = Math.floor(iy / TILE);
    const t = this.tiles.get(`${tx},${ty}`);
    if (!t) return null;
    return t[(iy - ty * TILE) * TILE + (ix - tx * TILE)];
  }
  sample(lon, lat) {
    const mx = mercX(lon, this.z), my = mercY(lat, this.z);
    const x0 = Math.floor(mx), y0 = Math.floor(my);
    const fx = mx - x0, fy = my - y0;
    const h00 = this.px(x0, y0), h10 = this.px(x0 + 1, y0), h01 = this.px(x0, y0 + 1), h11 = this.px(x0 + 1, y0 + 1);
    if (h00 == null) return h10 ?? h01 ?? h11 ?? 0;
    const a = h10 ?? h00, b = h01 ?? h00, c = h11 ?? a;
    return (h00 * (1 - fx) + a * fx) * (1 - fy) + (b * (1 - fx) + c * fx) * fy;
  }
}

/* Tile range covering a mercator rect, plus parallel fetch with a concurrency cap. */
export function tileRange(z, mx0, my0, mx1, my1) {
  const x0 = Math.floor(mx0 / TILE), x1 = Math.floor(mx1 / TILE);
  const y0 = Math.floor(my0 / TILE), y1 = Math.floor(my1 / TILE);
  const max = 2 ** z;
  const list = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    list.push([x, ((y % max) + max) % max]);
  }
  return list;
}

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]);
    }
  });
  await Promise.all(workers);
  return out;
}

/* One geographic-axis-aligned atlas; UVs are computed per terrain vertex from mercator coords.
   Tiles are drawn the instant they arrive: holding ImageBitmaps until the whole range
   resolves lets the LRU evict (close) a bitmap another atlas still needs. */
export async function loadAtlas(store, z, mx0, my0, mx1, my1, sizePx, aniso) {
  const range = tileRange(z, mx0, my0, mx1, my1);
  const c = document.createElement('canvas');
  c.width = sizePx; c.height = sizePx;
  const g = c.getContext('2d');
  g.fillStyle = '#20242a'; g.fillRect(0, 0, sizePx, sizePx);
  const kx = sizePx / (mx1 - mx0), ky = sizePx / (my1 - my0);
  await pool(range, 6, async ([x, y]) => {
    const img = await store.imagery(z, x, y);
    g.drawImage(img, (x * TILE - mx0) * kx, (y * TILE - my0) * ky, TILE * kx, TILE * ky);
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = aniso;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  return { tex, canvas: c, mx0, my0, mx1, my1, z };
}

export async function loadField(store, z, mx0, my0, mx1, my1) {
  const range = tileRange(z, mx0, my0, mx1, my1);
  const arrs = await pool(range, 6, ([x, y]) => store.dem(z, x, y));
  const tiles = new Map();
  range.forEach(([x, y], i) => tiles.set(`${x},${y}`, arrs[i]));
  return new HeightField(z, tiles);
}

/* world-frame (x lateral, along) <-> lonlat around a route anchor.
   Beyond the route ends the great circle is continued along its end tangent:
   clamping instead would collapse every vertex past the destination onto one
   point, smearing the satellite atlas into radial streaks on approach. */
export function worldToLonLat(route, x, along, theta) {
  const a = Math.max(0, Math.min(along, route.distance));
  const p = route.pointAt(a);
  const th = route.bearingAt(a);
  const dz = along - a;
  const E = x * Math.cos(th) + dz * Math.sin(th);
  const N = -x * Math.sin(th) + dz * Math.cos(th);
  return {
    lat: p.lat + N / 110574,
    lon: p.lon + E / (111320 * Math.cos(p.lat * RAD)),
  };
}

/* ---------------- OSM buildings ---------------- */
function idb() {
  return new Promise((res, rej) => {
    const rq = indexedDB.open('tailwind-cache', 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore('kv');
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
async function idbGet(key) {
  try {
    const db = await idb();
    return await new Promise((res, rej) => {
      const rq = db.transaction('kv').objectStore('kv').get(key);
      rq.onsuccess = () => res(rq.result ?? null);
      rq.onerror = () => rej(rq.error);
    });
  } catch { return null; }
}
async function idbSet(key, val) {
  try {
    const db = await idb();
    await new Promise((res, rej) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(val, key);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
  } catch { /* cache optional */ }
}

export async function fetchBuildings(city) {
  const cached = await idbGet(`bld-${city.id}`);
  if (cached) return cached;
  const q = `[out:json][timeout:25];way["building"](around:4200,${city.lat},${city.lon});out geom;`;
  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
  ];
  let data = null;
  const gap = lastOverpass + 1300 - Date.now();
  if (gap > 0) await sleep(gap);
  for (let ei = 0; ei < endpoints.length && !data; ei++) {
    lastOverpass = Date.now();
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 30000);
    try {
      const resp = await fetch(endpoints[ei], {
        method: 'POST', body: 'data=' + encodeURIComponent(q),
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        signal: ctl.signal,
      });
      if (resp.status === 429 || resp.status >= 500) { await sleep(1200 * (ei + 1)); continue; }
      if (!resp.ok) continue;
      data = await resp.json();
    } catch { /* try next mirror */ }
    finally { clearTimeout(t); }
  }
  if (!data) return [];
  const mLon = 111320 * Math.cos(city.lat * RAD), mLat = 110574;
  const out = [];
  for (const el of data.elements || []) {
    if (el.type !== 'way' || !el.geometry || el.geometry.length < 4) continue;
    const pts = el.geometry.map(p => [(p.lon - city.lon) * mLon, -(p.lat - city.lat) * mLat]);
    let area = 0;
    for (let i = 0; i < pts.length - 1; i++) area += pts[i][0] * pts[i + 1][1] - pts[i + 1][0] * pts[i][1];
    area = Math.abs(area) / 2;
    if (area < 14) continue;
    const tags = el.tags || {};
    const dist = Math.hypot(pts[0][0], pts[0][1]);
    let h = parseFloat(tags.height);
    if (!isFinite(h) || h <= 0) h = (parseFloat(tags['building:levels']) || 0) * 3.2;
    if (!isFinite(h) || h <= 0) {
      h = area < 60 ? 5 : area < 200 ? 9 : area < 600 ? 15 : area < 2000 ? 24 : 40;
      if (dist < 1500) h *= 1.7;
      h *= 0.8 + hash2(el.id % 997, (el.id / 997) | 0, 17) * 0.5;
    }
    h = Math.min(h, 180);
    out.push({ pts, h, d: dist });
  }
  out.sort((a, b) => a.d - b.d);
  const slim = out.slice(0, 2400).map(b => ({ pts: b.pts.map(p => [Math.round(p[0] * 10) / 10, Math.round(p[1] * 10) / 10]), h: Math.round(b.h * 10) / 10 }));
  if (slim.length) idbSet(`bld-${city.id}`, slim);
  return slim;
}

/* facade + roof atlases for extruded buildings */
function facadeTextures() {
  const S = 256;
  const day = document.createElement('canvas'); day.width = S; day.height = S;
  const g = day.getContext('2d');
  const night = document.createElement('canvas'); night.width = S; night.height = S;
  const n = night.getContext('2d');
  n.fillStyle = '#000'; n.fillRect(0, 0, S, S);
  // one tile = 6 m wide x 3 floors (9.6 m)
  for (let fy = 0; fy < 3; fy++) {
    const y0 = fy * S / 3;
    g.fillStyle = fy % 2 ? '#9aa0a6' : '#a8adb3';
    g.fillRect(0, y0, S, S / 3);
    g.fillStyle = '#7d838a'; g.fillRect(0, y0 + S / 3 - 5, S, 5);
    for (let cx = 0; cx < 3; cx++) {
      const x0 = cx * S / 3 + 14, w = S / 3 - 28, hh = S / 3 - 30;
      g.fillStyle = '#39424c'; g.fillRect(x0, y0 + 12, w, hh);
      g.fillStyle = 'rgba(160,190,215,0.35)'; g.fillRect(x0, y0 + 12, w, hh * 0.35);
      if (hash2(cx, fy, 77) > 0.42) {
        n.fillStyle = hash2(cx, fy, 91) > 0.3 ? '#ffd9a0' : '#cfe2ff';
        n.fillRect(x0 + 2, y0 + 14, w - 4, hh - 4);
      }
    }
  }
  const roof = document.createElement('canvas'); roof.width = S; roof.height = S;
  const r = roof.getContext('2d');
  for (let qy = 0; qy < 2; qy++) for (let qx = 0; qx < 2; qx++) {
    const x0 = qx * S / 2, y0 = qy * S / 2;
    r.fillStyle = ['#6d7278', '#7b8087', '#8d8f92', '#5f646a'][qy * 2 + qx];
    r.fillRect(x0, y0, S / 2, S / 2);
    r.fillStyle = 'rgba(0,0,0,0.16)';
    for (let i = 0; i < 26; i++) {
      const px = x0 + hash2(i, qx + qy * 2, 5) * (S / 2 - 8), py = y0 + hash2(i, qx + qy * 2, 9) * (S / 2 - 8);
      r.fillRect(px, py, 3 + hash2(i, qy, 13) * 7, 3 + hash2(i, qx, 19) * 7);
    }
    r.fillStyle = '#b9bec4';
    r.fillRect(x0 + S / 8, y0 + S / 8, S / 10, S / 10);
    r.fillRect(x0 + S / 3, y0 + S / 4, S / 14, S / 14);
  }
  const mk = c => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; };
  return { map: mk(day), emissive: mk(night), roof: mk(roof) };
}

let facadeTex = null;
export function buildingMaterials() {
  if (!facadeTex) facadeTex = facadeTextures();
  const wall = new THREE.MeshLambertMaterial({
    map: facadeTex.map, emissive: new THREE.Color(0xffc98a), emissiveMap: facadeTex.emissive, emissiveIntensity: 0, reflectivity: 0, vertexColors: true,
  });
  const roof = new THREE.MeshLambertMaterial({ map: facadeTex.roof, reflectivity: 0, vertexColors: true });
  return [wall, roof];
}

/* Extrude footprints into one merged mesh. Local coords already in world frame (x lateral, z = -along). */
export function buildCityGeometry(buildings) {
  const pos = [], nrm = [], uv = [], col = [];
  const wallIdx = [], roofIdx = [];
  let vi = 0;
  let tint = [1, 1, 1];
  const push = (x, y, z, nx, ny, nz, u, v) => { pos.push(x, y, z); nrm.push(nx, ny, nz); uv.push(u, v); col.push(tint[0], tint[1], tint[2]); return vi++; };
  for (let bi = 0; bi < buildings.length; bi++) {
    const { pts, h } = buildings[bi];
    const t = 0.72 + hash2(bi % 509, (bi / 509) | 0, 31) * 0.34;
    const warm = hash2(bi % 251, (bi / 251) | 0, 57) - 0.5;
    tint = [t * (1 + warm * 0.10), t * (1 + warm * 0.02), t * (1 - warm * 0.10)];
    const n = pts.length - 1; // closed ring
    for (let i = 0; i < n; i++) {
      const [x0, z0] = pts[i], [x1, z1] = pts[i + 1];
      const ex = x1 - x0, ez = z1 - z0;
      const len = Math.hypot(ex, ez);
      if (len < 0.4) continue;
      const nx = ez / len, nz = -ex / len;
      const u1 = len / 6, v1 = h / 9.6;
      const a = push(x0, 0, z0, nx, 0, nz, 0, 0);
      const b = push(x1, 0, z1, nx, 0, nz, u1, 0);
      const c = push(x1, h, z1, nx, 0, nz, u1, v1);
      const d = push(x0, h, z0, nx, 0, nz, 0, v1);
      wallIdx.push(a, b, c, a, c, d);
    }
    const contour = pts.slice(0, n).map(p => new THREE.Vector2(p[0], p[1]));
    let tris;
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { continue; }
    const qx = (bi % 2) * 0.5, qy = ((bi >> 1) % 2) * 0.5;
    const base = vi;
    for (const p of contour) push(p.x, h, p.y, 0, 1, 0, qx + (((p.x % 40) + 40) % 40) / 80, qy + (((p.y % 40) + 40) % 40) / 80);
    for (const t of tris) roofIdx.push(base + t[0], base + t[2], base + t[1]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.setIndex([...wallIdx, ...roofIdx]);
  geo.addGroup(0, wallIdx.length, 0);
  geo.addGroup(wallIdx.length, roofIdx.length, 1);
  geo.computeBoundingSphere();
  return geo;
}