// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import { clamp, lerp, smoothstep, wrapDelta } from './noise.js';
import { scenicX, bayRoadX, riverMask } from './scenic.js';
import { alpineHeight, alpineColor, alpineRoadX, alpineRiverX, alpineLakeMask } from './alpine.js';
import { snowHeight, snowColor, snowRiverX, snowLakeMask } from './snow.js';
import { forestHeight, forestColor, forestRiverX, forestLakeMask } from './forest.js';
import { oceanHeight, oceanColor } from './ocean.js';
import { plainsHeight, plainsColor, plainsRiverX, plainsLakeMask } from './plains.js';
import { hillsHeight, hillsColor, hillsRiverX, hillsLakeMask } from './hills.js';
import { metroHeight, metroColor, cityInfo, metroRiverX, metroLakeMask } from './metropolis.js';

/* ============================================================
   内置场景系统 · 全部画面程序化生成, 风格对标《城市天际线》
   坐标系: x = 横向, z = 航程方向(向前递增), 水面 y=0
   ============================================================ */

export const WATER_Y = 0;
export { scenicX, riverMask, cityInfo };

export const SCENES = [
  {
    id: 'alpine', name: '雪峰镜湖', en: 'ALPINE MIRROR', flagship: true,
    desc: '雪峰环抱的冰川谷，云杉林海沿湖铺展，湖畔公路串起木屋与倒影。',
    tags: ['旗舰', '雪山', '镜湖', '林海', '公路'],
    startHour: 9.2, cloud: 0.42, snow: 0, water: 'lake', startAt: 3500,
    waterDeep: 0x0a2d38, waterShallow: 0x1e5c62, fogTint: [0.73, 0.80, 0.86], fogFar: 24000, fogNear: 1500,
    skyTint: [1, 1, 1], treeMix: 0.35,
    scatter: { r: 4700, ahead: 7800, back: 1600 }, hmapSpan: 20000,
    wave: { amp: 1.0, freq: 1.0, slopeMax: 0.34, foam: 0, shallow: 0.24 },
    fx: { road: 'alpine', lane: 3.0, snowLine: 1100, snowVar: 560, forest: { hLo: 5, hHi: 880, sLo: 0.20, sHi: 0.34 }, shore: 'gravel' },
    art: { sky: ['#5f8ec2', '#d6e4ee'], sun: '#fff3d8', far: '#8ba6bc', mid: '#3f6a58', near: '#5c8a5a', water: '#2a6b72', accent: '#eef2f6' },
  },
  {
    id: 'city', name: '晨曦湾', en: 'SUNRISE BAY',
    desc: '河湾穿过草甸与林丛，湖面映着远山，一条风景公路沿湾蜿蜒。',
    tags: ['河谷', '草甸', '林丛', '湖湾', '晴'],
    startHour: 15.2, cloud: 0.42, snow: 0, water: 'river', startAt: 4300,
    waterDeep: 0x123a48, waterShallow: 0x2c6c74, fogTint: [0.74, 0.80, 0.84], fogFar: 22000, fogNear: 1350,
    skyTint: [1, 1, 1], treeMix: 0.8,
    scatter: { r: 6200, ahead: 9000, back: 2200 }, hmapSpan: 22000,
    wave: { amp: 0.85, freq: 1.05, slopeMax: 0.32, foam: 0, shallow: 0.28 },
    fx: { road: null, lane: 2.4, snowLine: 1150, snowVar: 420, forest: null, shore: 'quay', rock: [0.13, 0.30] },
    art: { sky: ['#7fa8c8', '#cfe0e8'], sun: '#f4e4c0', far: '#93a8b6', mid: '#5f8a56', near: '#7d9a63', water: '#3f8f96', accent: '#d8d2c4' },
  },
  {
    id: 'snow', name: '雪岭冰川', en: 'FROZEN PEAKS',
    desc: '雪峰连绵，积雪云杉林披着新雪，封冻的冰河与冰湖在山谷间延伸。',
    tags: ['雪山', '冰川', '降雪', '针叶林'],
    startHour: 13, cloud: 0.58, snow: 1, water: 'ice', startAt: 3600,
    waterDeep: 0x7fa2b8, waterShallow: 0xcfe0e8, fogTint: [0.84, 0.88, 0.93], fogFar: 22000, fogNear: 1500,
    skyTint: [0.95, 0.98, 1.03], treeMix: 0.05,
    scatter: { r: 4700, ahead: 7800, back: 1600 }, hmapSpan: 20000,
    wave: { amp: 0.5, freq: 1.0, slopeMax: 0.22, foam: 0, shallow: 0.18 },
    fx: { road: null, lane: 2.6, snowLine: -60, snowVar: 130, forest: { hLo: 5, hHi: 780, sLo: 0.20, sHi: 0.32 }, shore: 'ice' },
    art: { sky: ['#8fb0cc', '#e4eef4'], sun: '#f8f0dc', far: '#b4c4d0', mid: '#a8bcc8', near: '#e6eef4', water: '#a8c4d0', accent: '#3a5f4a' },
  },
  {
    id: 'forest', name: '翡翠森林', en: 'EMERALD FOREST',
    desc: '无边的翡翠林海随丘陵起伏，公路在林间蜿蜒，湖链倒映晨光与树影。',
    tags: ['森林', '林海', '公路', '晨'],
    startHour: 9.2, cloud: 0.36, snow: 0, water: 'river', startAt: 3500,
    waterDeep: 0x0e3a3d, waterShallow: 0x2a6f66, fogTint: [0.70, 0.79, 0.77], fogFar: 22000, fogNear: 1350,
    skyTint: [0.99, 1.01, 0.99], treeMix: 0.65,
    scatter: { r: 4800, ahead: 7800, back: 1600 }, hmapSpan: 20000,
    wave: { amp: 0.8, freq: 1.0, slopeMax: 0.30, foam: 0, shallow: 0.30 },
    fx: { road: 'scenic', lane: 2.6, snowLine: null, snowVar: 400, forest: { hLo: 4, hHi: 940, sLo: 0.22, sHi: 0.38 }, shore: 'gravel', rock: [0.13, 0.30] },
    art: { sky: ['#86aebc', '#d4e4dc'], sun: '#f0e2bc', far: '#5f8470', mid: '#46693f', near: '#527a47', water: '#2f6a70', accent: '#7fa05a' },
  },
  {
    id: 'ocean', name: '蔚蓝大洋', en: 'AZURE OCEAN',
    desc: '碧海之上群岛星罗棋布，白沙滩环抱椰林翠岛，灯塔与帆船点缀其间。',
    tags: ['海岛', '大洋', '沙滩', '灯塔'],
    startHour: 14.2, cloud: 0.5, snow: 0, water: 'ocean', startAt: 4600,
    waterDeep: 0x0a3a58, waterShallow: 0x1fa3a0, fogTint: [0.74, 0.83, 0.88], fogFar: 26000, fogNear: 1700,
    skyTint: [1, 1.01, 1.02], treeMix: 0.85,
    scatter: { r: 6200, ahead: 9500, back: 2200 }, hmapSpan: 26000,
    wave: { amp: 1.25, freq: 0.74, slopeMax: 0.38, foam: 0.95, shallow: 0.82, glint: 0.42 },
    fx: { road: null, lane: 2.6, snowLine: null, snowVar: 400, forest: { hLo: 5, hHi: 430, sLo: 0.20, sHi: 0.36 }, shore: 'sand', rock: [0.42, 0.72] },
    art: { sky: ['#7fa6c4', '#cfe2ec'], sun: '#f6ecc8', far: '#8fb4c8', mid: '#5a8a6a', near: '#dcd0a8', water: '#2a6a7e', accent: '#ece4cc' },
  },
  {
    id: 'plains', name: '金色平原', en: 'GOLDEN PLAINS',
    desc: '麦田如拼布铺向天际，公路穿过沃野，谷仓与风车在金色日光里静静伫立。',
    tags: ['农田', '公路', '风车', '麦田'],
    startHour: 16.4, cloud: 0.40, snow: 0, water: 'river', startAt: 3600,
    waterDeep: 0x1a444c, waterShallow: 0x356a72, fogTint: [0.82, 0.80, 0.72], fogFar: 24000, fogNear: 1500,
    skyTint: [1.02, 1, 0.96], treeMix: 0.5,
    scatter: { r: 5600, ahead: 8800, back: 2000 }, hmapSpan: 22000,
    wave: { amp: 0.75, freq: 1.05, slopeMax: 0.30, foam: 0, shallow: 0.26 },
    fx: { road: 'scenic', lane: 2.6, snowLine: null, snowVar: 400, forest: null, shore: 'gravel', fields: true, rock: [0.15, 0.35] },
    art: { sky: ['#9ab4c4', '#ecdcc0'], sun: '#f4dca8', far: '#a8b488', mid: '#b0a468', near: '#9aa85c', water: '#3f7a80', accent: '#d8c080' },
  },
  {
    id: 'hills', name: '暮色丘陵', en: 'DUSK HILLS',
    desc: '起伏的草丘被夕阳染成暖金，镜面大湖倒映晚霞，公路环湖蜿蜒，风车缓缓转动。',
    tags: ['丘陵', '镜湖', '黄昏', '风车'],
    startHour: 18.8, cloud: 0.42, snow: 0, water: 'lake', startAt: 24000, lightBoost: 1.8, hemiBoost: 3.2,
    waterDeep: 0x18354c, waterShallow: 0x2f5f70, fogTint: [0.84, 0.74, 0.64], fogFar: 24000, fogNear: 1500,
    skyTint: [1.04, 0.97, 0.90], treeMix: 0.55,
    scatter: { r: 4700, ahead: 7800, back: 1600 }, hmapSpan: 20000,
    wave: { amp: 0.72, freq: 0.95, slopeMax: 0.28, foam: 0, shallow: 0.26 },
    fx: { road: 'scenic', lane: 2.6, snowLine: null, snowVar: 400, forest: null, shore: 'gravel', rock: [0.16, 0.38] },
    art: { sky: ['#8a9ab4', '#e8c8a0'], sun: '#f4c890', far: '#9a94a0', mid: '#8a9a64', near: '#9aa868', water: '#3f6a7a', accent: '#e0c090' },
  },
];

export const sceneById = id => SCENES.find(s => s.id === id) || SCENES[0];

/* 沿航程的公路中心线 (渲染侧与散布侧共用) */
export function roadXAt(sc, z) {
  if (sc.id === 'alpine') return alpineRoadX(z, sc.seed);
  if (sc.id === 'city') return sc.planetProv ? bayRoadX(z, sc.seed) : scenicX(z, sc.seed);
  return scenicX(z, sc.seed);
}

/* ---------------- 地形高度 ---------------- */
function baseTerrainHeight(sc, x, z) {
  const seed = sc.seed;
  switch (sc.id) {
    case 'alpine': return alpineHeight(x, z, seed);
    case 'snow': return snowHeight(x, z, seed);
    case 'forest': return forestHeight(x, z, seed);
    case 'ocean': return oceanHeight(x, z, seed);
    case 'plains': return plainsHeight(x, z, seed);
    case 'hills': return hillsHeight(x, z, seed);
    case 'city': return metroHeight(x, z, seed);
  }
  return 20;
}

const AIRPORT_META = {
  alpine: { code: 'ZALP', name: '镜湖机场' },
  city: { code: 'ZSUN', name: '晨曦湾机场' },
  snow: { code: 'ZFRZ', name: '冰川机场' },
  forest: { code: 'ZEMR', name: '林海机场' },
  ocean: { code: 'ZAZR', name: '珊瑚机场' },
  plains: { code: 'ZGLD', name: '金穗机场' },
  hills: { code: 'ZDSK', name: '暮色机场' },
};
const _apCache = new Map();
export const AIRPORT_BLEND = 420;

// 确定性选址: 只用未整平的 baseTerrainHeight, 不递归 terrainHeight; 避开城区并优先平缓陆地
export function airportInfo(sc) {
  if (sc.airport && sc.id === 'planet') return sc.airport;
  const key = `${sc.id}:${sc.seed}`;
  if (_apCache.has(key)) return _apCache.get(key);
  const len = sc.id === 'ocean' ? 1150 : 1560;
  const coreHW = 265, coreHL = len / 2 + 120;
  const meta = AIRPORT_META[sc.id] || { code: 'ZGEN', name: '通用航空机场' };
  const dxs = [-4800, -3600, -2650, -1850, -1350, 1350, 1850, 2650, 3600, 4800];
  const dzs = [-1900, -600, 650, 1750, 3000];
  let best = null, bestScore = Infinity;
  for (const dx of dxs) {
    for (const dz of dzs) {
      const ax = dx, az = sc.startAt + dz;
      let minH = Infinity, maxH = -Infinity, sum = 0, n = 0, under = 0, urbanN = 0;
      for (const ox of [-20, 0, 20]) {
        for (const oz of [-coreHL * 0.88, -coreHL * 0.45, 0, coreHL * 0.45, coreHL * 0.88]) {
          const h = baseTerrainHeight(sc, ax + ox, az + oz);
          if (h < minH) minH = h;
          if (h > maxH) maxH = h;
          sum += h; n++;
          if (h < 2.6) under++;
        }
      }
      if (sc.id === 'city') {
        for (const oz of [-len * 0.45, 0, len * 0.45]) {
          if (cityInfo(ax, az + oz, sc.seed).kind !== 'none') urbanN++;
        }
      }
      const relief = maxH - minH;
      let score = Math.abs(dx) * 0.85 + Math.abs(dz) * 0.35 + relief * 4.5 + (under / n) * 24000 + urbanN * 1e6;
      if (sc.fx && sc.fx.road && Math.abs(wrapDelta(ax - roadXAt(sc, az))) < 850) score += 65000;
      if (under / n > 0.55) score += 5e5;
      if (minH < -18) score += 1e5;
      if (score < bestScore) { bestScore = score; best = { x: ax, z: az, minH, meanH: sum / n }; }
    }
  }
  const ap = {
    ...meta, len, width: 46, halfW: 23,
    x: best.x, z: best.z,
    y: Math.round(clamp(lerp(best.minH, best.meanH, 0.6), 7.5, 38) * 10) / 10,
    coreHW, coreHL, blend: AIRPORT_BLEND,
  };
  _apCache.set(key, ap);
  return ap;
}

// 机场周期矩形包含测试 (含外扩 padX/padZ)
export function inAirportBox(ap, x, z, padX = 0, padZ = 0) {
  return Math.abs(wrapDelta(x - ap.x)) < ap.coreHW + padX && Math.abs(wrapDelta(z - ap.z)) < ap.coreHL + padZ;
}

export function terrainHeight(sc, x, z) {
  if (sc.localHeight) return sc.localHeight(x, z);
  const base = baseTerrainHeight(sc, x, z);
  const ap = airportInfo(sc);
  const dx = Math.abs(wrapDelta(x - ap.x)), dz = Math.abs(wrapDelta(z - ap.z));
  if (dx >= ap.coreHW + ap.blend || dz >= ap.coreHL + ap.blend) return base;
  const w = (1 - smoothstep(ap.coreHW, ap.coreHW + ap.blend, dx)) * (1 - smoothstep(ap.coreHL, ap.coreHL + ap.blend, dz));
  return lerp(base, ap.y, w);
}

/* 是否城区(用于道路/建筑生成) */
export function urbanAt(sc, x, z) {
  if (sc.id !== 'city') return null;
  const c = cityInfo(x, z, sc.seed);
  return c.kind === 'none' ? null : c;
}

/* ---------------- 地形颜色 (线性空间输出) ---------------- */
export function terrainColor(sc, x, z, h, slope, out) {
  if (sc.localColor) return sc.localColor(x, z, h, slope, out);
  const seed = sc.seed;
  switch (sc.id) {
    case 'alpine': return alpineColor(x, z, h, slope, seed, out);
    case 'snow': return snowColor(x, z, h, slope, seed, out);
    case 'forest': return forestColor(x, z, h, slope, seed, out);
    case 'ocean': return oceanColor(x, z, h, slope, seed, out);
    case 'plains': return plainsColor(x, z, h, slope, seed, out);
    case 'hills': return hillsColor(x, z, h, slope, seed, out);
    case 'city': return metroColor(x, z, h, slope, seed, out);
  }
  out[0] = out[1] = out[2] = 0.2;
  return out;
}

/* ---------------- 区域标签 (HUD) ---------------- */
export function zoneLabel(sc, x, z, h) {
  if (sc.localZone) return sc.localZone(x, z, h);
  const seed = sc.seed;
  if (sc.id === 'alpine') {
    const rx = alpineRiverX(z, seed);
    const lake = alpineLakeMask(z, seed);
    if (h < 0.5) return lake > 0.5 ? '镜湖水面' : '冰川河面';
    if (h > 1180) return '雪峰之巅';
    if (h > 700) return '高山草甸';
    if (h > 180) return '云杉林带';
    const dr = Math.abs(wrapDelta(x - alpineRoadX(z, seed)));
    if (dr < 240) return '湖畔公路';
    if (Math.abs(wrapDelta(x - rx)) < 640 || lake > 0.4) return lake > 0.5 ? '镜湖之畔' : '冰川河谷';
    return '翠谷草甸';
  }
  if (sc.id === 'snow') {
    const lake = snowLakeMask(z, seed);
    if (h < 0.5) return lake > 0.5 ? '冰湖镜面' : '冰河河道';
    if (h > 1350) return '雪峰之巅';
    if (h > 620) return '雪岭岩脊';
    if (h > 160) return '积雪云杉林';
    return '雪原谷地';
  }
  if (sc.id === 'forest') {
    const lake = forestLakeMask(z, seed);
    if (h < 0.5) return lake > 0.5 ? '翡翠湖面' : '林间河面';
    if (h > 620) return '林海高地';
    if (Math.abs(wrapDelta(x - scenicX(z, seed))) < 180) return '林间公路';
    if (Math.abs(wrapDelta(x - forestRiverX(z, seed))) < 500 || lake > 0.35) return lake > 0.5 ? '翡翠湖畔' : '林间河谷';
    if (h > 200) return '密林山丘';
    return '翡翠林海';
  }
  if (sc.id === 'ocean') {
    if (h < -14) return '深海海域';
    if (h < 0.5) return '碧绿浅滩';
    if (h < 5) return '白沙滩环岛';
    if (h > 90) return '海岛丘陵';
    return '椰林海岛';
  }
  if (sc.id === 'plains') {
    const lake = plainsLakeMask(z, seed);
    if (h < 0.5) return lake > 0.5 ? '平原湖塘' : '灌溉河渠';
    if (Math.abs(wrapDelta(x - scenicX(z, seed))) < 220) return '麦田公路';
    if (Math.abs(wrapDelta(x - plainsRiverX(z, seed))) < 260) return '河谷草带';
    if (h > 120) return '远丘牧场';
    return '金色麦田';
  }
  if (sc.id === 'city') {
    const lake = metroLakeMask(z, seed);
    if (h < 0.5) return lake > 0.5 ? '晨曦湖面' : '晨曦河湾';
    if (Math.abs(wrapDelta(x - scenicX(z, seed))) < 200) return '河湾公路';
    if (h > 520) return '晨曦高地';
    if (h > 150) return '河湾丘陵';
    if (lake > 0.42) return '湖畔草甸';
    return '晨曦草甸';
  }
  if (h < 0.5) return '镜湖水面';
  if (Math.abs(wrapDelta(x - scenicX(z, seed))) < 200) return '环湖公路';
  if (h > 380) return '丘陵高地';
  if (hillsLakeMask(z, seed) > 0.4) return '镜湖之畔';
  return '草丘谷地';
}

/* ---------------- 昼夜 ---------------- */
export function sunDirFromHour(hour, azimuth = 0.6) {
  const H = (hour - 12) * 15 * Math.PI / 180;
  const decl = 0.32; // 固定夏半年赤纬，保证各场景日照充足
  const el = Math.asin(Math.sin(decl) * Math.cos(0.6) + Math.cos(decl) * Math.sin(0.6) * Math.cos(H));
  const az = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(0.6) - Math.tan(decl) * Math.cos(0.6)) + azimuth;
  const ce = Math.cos(el);
  return [Math.sin(az) * ce, Math.sin(el), -Math.cos(az) * ce];
}

export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m.toString().padStart(2, '0')} 分`;
  if (m > 0) return `${m} 分 ${Math.round(sec % 60).toString().padStart(2, '0')} 秒`;
  return `${sec} 秒`;
}
export function fmtClock(hour) {
  const h = Math.floor(hour) % 24, m = Math.floor((hour % 1) * 60);
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}
