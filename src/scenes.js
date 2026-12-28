import { clamp, lerp, smoothstep, fbm2, ridged2, valueNoise2, hash2 } from './noise.js';
import { alpineHeight, alpineColor, alpineRoadX, alpineRiverX, alpineLakeMask } from './alpine.js';

/* ============================================================
   内置场景系统 · 全部画面程序化生成，风格对标《城市天际线》
   坐标系: x = 横向, z = 航程方向(向前递增), 水面 y=0
   ============================================================ */

export const WATER_Y = 0;

/* 河流掩码: 0..1, 1 = 河心 */
export function riverMask(x, z, seed, width = 1) {
  const rn = valueNoise2(x * 0.00028, z * 0.00028, seed + 401)
    + (valueNoise2(x * 0.0016, z * 0.0016, seed + 402) - 0.5) * 0.10;
  return 1 - smoothstep(0.004 * width, 0.013 * width, Math.abs(rn - 0.5));
}

/* 风景公路中心线: 沿航程蜿蜒 (slow roads 式) */
export function scenicX(z, seed) {
  return (valueNoise2(z * 0.00011, 0.5, seed + 900) - 0.5) * 3000
    + (valueNoise2(z * 0.00052, 1.5, seed + 901) - 0.5) * 520
    + (valueNoise2(z * 0.0021, 2.5, seed + 902) - 0.5) * 60;
}

/* 城市分布: 沿航程每 18km 一座城 */
export function cityInfo(x, z, seed) {
  const k = Math.round((z - 7000) / 18000);
  const cz = 7000 + k * 18000;
  const cx = Math.sin(k * 2.7 + seed * 0.001) * 1800;
  const d = Math.hypot(x - cx, z - cz);
  const kind = d < 1200 ? 'core' : d < 2600 ? 'urban' : d < 4300 ? 'suburb' : 'none';
  return { kind, d, cx, cz, k, plateau: 24 };
}

export const SCENES = [
  {
    id: 'alpine', name: '雪峰镜湖', en: 'ALPINE MIRROR', flagship: true,
    desc: '雪峰环抱的冰川谷，云杉林海沿湖铺展，湖畔公路串起木屋与倒影。',
    tags: ['旗舰', '雪山', '镜湖', '林海', '公路'],
    startHour: 9.2, cloud: 0.42, snow: 0, water: 'lake', startAt: 3500,
    waterDeep: 0x0a2d38, waterShallow: 0x1e5c62, fogTint: [0.73, 0.80, 0.86], fogFar: 35000, fogNear: 1600,
    skyTint: [1, 1, 1], treeMix: 0.35,
    art: { sky: ['#5f8ec2', '#d6e4ee'], sun: '#fff3d8', far: '#8ba6bc', mid: '#3f6a58', near: '#5c8a5a', water: '#2a6b72', accent: '#eef2f6' },
  },
  {
    id: 'city', name: '阳光都市', en: 'SUNSHINE CITY',
    desc: '河流穿城而过，塔楼与坡屋顶在柔和的日光里安静铺展。',
    tags: ['城市', '河流', '晴'],
    startHour: 10.5, cloud: 0.42, snow: 0, water: 'river',
    waterDeep: 0x143c48, waterShallow: 0x2e6a72, fogTint: [0.74, 0.80, 0.84], fogFar: 30000,
    skyTint: [1, 1, 1], treeMix: 0.8,
    art: { sky: ['#7fa8c8', '#cfe0e8'], sun: '#f4e4c0', far: '#9ab0bc', mid: '#6f8f5a', near: '#7d9a63', water: '#3f7f88', accent: '#d8d2c4' },
  },
  {
    id: 'snow', name: '雪岭冰川', en: 'FROZEN PEAKS',
    desc: '雪峰连绵，针叶林披着新雪，冰河在山谷间静静延伸。',
    tags: ['雪山', '降雪', '针叶林'],
    startHour: 13, cloud: 0.6, snow: 1, water: 'ice',
    waterDeep: 0x8fb0c0, waterShallow: 0xb8d0d8, fogTint: [0.82, 0.87, 0.92], fogFar: 24000,
    skyTint: [0.95, 0.98, 1.03], treeMix: 0.05,
    art: { sky: ['#8fb0cc', '#e4eef4'], sun: '#f8f0dc', far: '#b4c4d0', mid: '#dce6ec', near: '#eef3f7', water: '#a8c4d0', accent: '#3a5f4a' },
  },
  {
    id: 'forest', name: '翡翠森林', en: 'EMERALD FOREST',
    desc: '无边的树海，公路在林间蜿蜒，河流穿过空地，晨光清透。',
    tags: ['森林', '公路', '晨'],
    startHour: 9.2, cloud: 0.35, snow: 0, water: 'river',
    waterDeep: 0x123840, waterShallow: 0x2a5f66, fogTint: [0.70, 0.78, 0.76], fogFar: 26000,
    skyTint: [0.99, 1.01, 0.99], treeMix: 0.65,
    art: { sky: ['#86aebc', '#d4e4dc'], sun: '#f0e2bc', far: '#5f8470', mid: '#46693f', near: '#527a47', water: '#2f6a70', accent: '#7fa05a' },
  },
  {
    id: 'ocean', name: '蔚蓝大洋', en: 'AZURE OCEAN',
    desc: '碧海之上岛礁星罗棋布，白沙滩环抱翠岛，云影掠过海面。',
    tags: ['海岛', '大洋', '沙滩'],
    startHour: 14.2, cloud: 0.5, snow: 0, water: 'ocean',
    waterDeep: 0x0d3444, waterShallow: 0x2a6a7a, fogTint: [0.74, 0.82, 0.86], fogFar: 36000,
    skyTint: [1, 1.01, 1.02], treeMix: 0.85,
    art: { sky: ['#7fa6c4', '#cfe2ec'], sun: '#f6ecc8', far: '#8fb4c8', mid: '#5a8a6a', near: '#dcd0a8', water: '#2a6a7e', accent: '#ece4cc' },
  },
  {
    id: 'plains', name: '金色平原', en: 'GOLDEN PLAINS',
    desc: '麦田如拼布铺向天际，公路穿过沃野，风车缓缓转动。',
    tags: ['农田', '公路', '风车'],
    startHour: 16.4, cloud: 0.38, snow: 0, water: 'river',
    waterDeep: 0x1a444c, waterShallow: 0x356a72, fogTint: [0.80, 0.80, 0.74], fogFar: 32000,
    skyTint: [1.02, 1, 0.96], treeMix: 0.5,
    art: { sky: ['#9ab4c4', '#ecdcc0'], sun: '#f4dca8', far: '#a8b488', mid: '#b0a468', near: '#9aa85c', water: '#3f7a80', accent: '#d8c080' },
  },
  {
    id: 'hills', name: '暮色丘陵', en: 'DUSK HILLS',
    desc: '起伏的草丘被夕阳染成暖金，公路环湖蜿蜒，宁静辽阔。',
    tags: ['丘陵', '公路', '黄昏'],
    startHour: 17.7, cloud: 0.45, snow: 0, water: 'lake',
    waterDeep: 0x16384a, waterShallow: 0x2f5f6e, fogTint: [0.82, 0.76, 0.68], fogFar: 30000,
    skyTint: [1.03, 0.98, 0.92], treeMix: 0.55,
    art: { sky: ['#8a9ab4', '#e8c8a0'], sun: '#f4c890', far: '#9a94a0', mid: '#8a9a64', near: '#9aa868', water: '#3f6a7a', accent: '#e0c090' },
  },
];

export const sceneById = id => SCENES.find(s => s.id === id) || SCENES[0];

/* 沿航程的公路中心线 (渲染侧与散布侧共用) */
export function roadXAt(sc, z) {
  return sc.id === 'alpine' ? alpineRoadX(z, sc.seed) : scenicX(z, sc.seed);
}

/* ---------------- 地形高度 ---------------- */
export function terrainHeight(sc, x, z) {
  const seed = sc.seed;
  let h;
  switch (sc.id) {
    case 'alpine': return alpineHeight(x, z, seed);
    case 'city': {
      h = 26 + (fbm2(x * 0.00035, z * 0.00035, seed + 11, 4) - 0.5) * 120;
      // 远山脊线，丰富天际线
      const edge = smoothstep(9000, 20000, Math.abs(x));
      h += edge * (ridged2(x * 0.00025, z * 0.00025, seed + 83, 4) * 1500 + 200);
      const c = cityInfo(x, z, seed);
      // 城区(含全部郊区 d<4300)完全找平到 plateau, 仅在城区外过渡, 建筑不再悬空
      if (c.kind !== 'none') h = lerp(h, c.plateau, smoothstep(5200, 4300, c.d));
      const rv = riverMask(x, z, seed, 1.15);
      if (rv > 0) h = lerp(h, -10, rv);
      return h;
    }
    case 'snow': {
      const r = ridged2(x * 0.00019, z * 0.00019, seed + 83, 4);
      const r2 = ridged2(x * 0.0009, z * 0.0009, seed + 31, 3);
      h = 160 + Math.pow(r, 1.4) * 1150 + r2 * 140 + fbm2(x * 0.0013, z * 0.0013, seed + 7, 3) * 110;
      const rv = riverMask(x, z, seed + 500, 1.6);
      if (rv > 0) h = lerp(h, -8, rv * 0.9);
      return h;
    }
    case 'forest': {
      h = 70 + (fbm2(x * 0.00042, z * 0.00042, seed + 51, 4) - 0.5) * 440;
      const rv = riverMask(x, z, seed + 200, 1.0);
      if (rv > 0) h = lerp(h, -8, rv);
      return h;
    }
    case 'ocean': {
      h = -70 + (fbm2(x * 0.0004, z * 0.0004, seed + 149, 3) - 0.5) * 90;
      const isl = fbm2(x * 0.00005, z * 0.00005, seed + 999, 3);
      if (isl > 0.6) h += (isl - 0.6) * 2600;
      return h;
    }
    case 'plains': {
      h = 22 + (fbm2(x * 0.0005, z * 0.0005, seed + 23, 3) - 0.5) * 52;
      const rv = riverMask(x, z, seed + 300, 0.8);
      if (rv > 0) h = lerp(h, -7, rv);
      return h;
    }
    case 'hills': {
      h = 80 + (fbm2(x * 0.00028, z * 0.00028, seed + 67, 4) - 0.5) * 900;
      h += Math.pow(ridged2(x * 0.00045, z * 0.00045, seed + 71, 3), 1.6) * 260;
      const basin = fbm2(x * 0.00012, z * 0.00012, seed + 777, 2);
      if (basin > 0.64) h = lerp(h, -7, smoothstep(0.64, 0.74, basin));
      return h;
    }
  }
  return 20;
}

/* 是否城区(用于道路/建筑生成) */
export function urbanAt(sc, x, z) {
  if (sc.id !== 'city') return null;
  const c = cityInfo(x, z, sc.seed);
  return c.kind === 'none' ? null : c;
}

/* ---------------- 地形颜色 (线性空间输出) ---------------- */
const CROPS = [
  [0.56, 0.48, 0.24], [0.42, 0.42, 0.22], [0.34, 0.40, 0.20], [0.50, 0.44, 0.25],
  [0.30, 0.38, 0.21], [0.60, 0.52, 0.30], [0.40, 0.34, 0.22], [0.46, 0.50, 0.26],
];
const toLin = v => (v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4));

export function terrainColor(sc, x, z, h, slope, out) {
  if (sc.id === 'alpine') return alpineColor(x, z, h, slope, sc.seed, out);
  const seed = sc.seed;
  const moist = fbm2(x * 0.0008, z * 0.0008, seed + 777, 2);
  const patch = fbm2(x * 0.0016, z * 0.0016, seed + 311, 3) - 0.5;
  const patchF = fbm2(x * 0.006, z * 0.006, seed + 313, 2) - 0.5;
  let r, g, b;

  if (h < 0.4) {
    // 水下河床/海床
    r = 0.14; g = 0.24; b = 0.26;
    if (sc.id === 'ocean') { r = 0.62; g = 0.58; b = 0.42; }
  } else if (h < 5 && (sc.id === 'ocean' || sc.id === 'city' || sc.id === 'plains' || sc.id === 'forest' || sc.id === 'hills')) {
    // 沙滩 / 河岸 (暖米色, 低饱和)
    const t = smoothstep(0.4, 5, h);
    r = lerp(0.76, 0.38, t); g = lerp(0.70, 0.48, t); b = lerp(0.53, 0.25, t);
  } else if (sc.id === 'snow') {
    // 雪面: 受光暖白 + 风蚀起伏的细微冷暖变化; 陡坡露出层状岩石
    const rock = smoothstep(0.5, 0.75, slope);
    const rk = 0.38 + patch * 0.12;
    r = lerp(0.87 + patchF * 0.04 + patch * 0.03, rk * 1.05, rock);
    g = lerp(0.90 + patchF * 0.04 + patch * 0.03, rk, rock);
    b = lerp(0.96 - patch * 0.02, rk * 1.08, rock);
    const low = smoothstep(280, 60, h);
    r = lerp(r, 0.74, low * 0.45); g = lerp(g, 0.80, low * 0.45); b = lerp(b, 0.88, low * 0.45);
  } else if (sc.id === 'ocean') {
    const v = 0.27 + moist * 0.16 + smoothstep(30, 220, h) * 0.04;
    const dry = patch * 0.12;
    r = v * (0.52 + dry * 0.6); g = v; b = v * 0.38;
  } else if (sc.id === 'plains') {
    const cx = Math.floor(x / 520), cz = Math.floor(z / 520);
    const pick = hash2(cx, cz, seed + 31);
    const c = CROPS[Math.floor(pick * CROPS.length)];
    // 田内条播明暗带 (约 115m 一条), 让大田块不再是一整片纯色
    const strip = (Math.floor((pick > 0.5 ? x : z) / 115) & 1) ? 1.05 : 0.95;
    r = c[0] * strip + patch * 0.05; g = c[1] * strip + patch * 0.05; b = c[2] * strip + patch * 0.03;
    const fx = Math.abs((x / 520) % 1 - 0.5), fz = Math.abs((z / 520) % 1 - 0.5);
    const edge = smoothstep(0.455, 0.5, Math.max(fx, fz));
    r = lerp(r, 0.30, edge * 0.75); g = lerp(g, 0.42, edge * 0.75); b = lerp(b, 0.20, edge * 0.75);
  } else if (sc.id === 'city') {
    const c = cityInfo(x, z, seed);
    if (c.kind === 'core') { const v = 0.46 + moist * 0.07; r = v; g = v + 0.01; b = v + 0.02; }
    else {
      // 城区灰绿 → 郊区草坪绿 随距离渐变 (低饱和鼠尾草绿)
      const t = smoothstep(2000, 3300, c.d);
      const v = 0.44 + moist * 0.08;
      r = lerp(v * 0.95, 0.28 + moist * 0.07, t) + patch * 0.05 + patchF * 0.025;
      g = lerp(v, 0.36 + moist * 0.07, t) + patch * 0.06 + patchF * 0.03;
      b = lerp(v * 0.88, 0.22, t) + patch * 0.03;
    }
  } else {
    // forest / hills 草地 (鼠尾草/橄榄绿, 宁静低饱和) + 干草色斑块
    const dry = smoothstep(0.32, 0.72, moist);
    r = lerp(0.23, 0.37, dry) + patch * 0.08 + patchF * 0.035;
    g = lerp(0.34, 0.33, dry) + patch * 0.08 + patchF * 0.04;
    b = lerp(0.19, 0.21, dry) + patch * 0.03;
    const straw = smoothstep(0.12, 0.32, patch + patchF * 0.8) * (1 - dry * 0.5);
    r = lerp(r, 0.46, straw * 0.32); g = lerp(g, 0.43, straw * 0.32); b = lerp(b, 0.26, straw * 0.32);
    if (sc.id === 'forest') {
      // 林下地表压暗, 树冠从高空读成连续树海而非草地上的散点
      r *= 0.40; g *= 0.46; b *= 0.40;
      const clear = fbm2(x * 0.0002, z * 0.0002, seed + 300, 2);
      const meadow = smoothstep(0.66, 0.80, clear);
      r = lerp(r, 0.27, meadow); g = lerp(g, 0.35, meadow); b = lerp(b, 0.21, meadow);
    }
  }

  // 陡坡岩石 (双色调 + 噪声变化)
  if (sc.id !== 'snow' && h > 4) {
    const rock = smoothstep(0.55, 0.8, slope);
    const rk = 0.38 + patch * 0.12;
    r = lerp(r, rk * 1.04, rock); g = lerp(g, rk, rock); b = lerp(b, rk * 0.94, rock);
  }
  // 高山雪线
  if ((sc.id === 'city' || sc.id === 'hills' || sc.id === 'forest') && h > 700) {
    const snow = smoothstep(900, 1400, h);
    r = lerp(r, 0.88, snow); g = lerp(g, 0.90, snow); b = lerp(b, 0.94, snow);
  }
  // 风景公路改为地形片元着色器绘制 (连续贴合地形); 仅城市保留乡间小路纹理
  if (sc.id === 'city' && h > 5 && h < 600) {
    const rn2 = valueNoise2(x * 0.00013, z * 0.00013, seed + 405);
    const road = 1 - smoothstep(0.003, 0.008, Math.abs(rn2 - 0.5));
    if (road > 0) { r = lerp(r, 0.30, road * 0.85); g = lerp(g, 0.30, road * 0.85); b = lerp(b, 0.31, road * 0.85); }
  }

  let shade = 0.88 + fbm2(x * 0.003, z * 0.003, seed + 5, 2) * 0.24;
  out[0] = toLin(clamp(r * shade, 0, 1)); out[1] = toLin(clamp(g * shade, 0, 1)); out[2] = toLin(clamp(b * shade, 0, 1));
  return out;
}

/* ---------------- 区域标签 (HUD) ---------------- */
export function zoneLabel(sc, x, z, h) {
  if (sc.id === 'alpine') {
    const rx = alpineRiverX(z, sc.seed);
    const lake = alpineLakeMask(z, sc.seed);
    if (h < 0.5) return lake > 0.5 ? '镜湖水面' : '冰川河面';
    if (h > 1180) return '雪峰之巅';
    if (h > 700) return '高山草甸';
    if (h > 180) return '云杉林带';
    const dr = Math.abs(x - alpineRoadX(z, sc.seed));
    if (dr < 240) return '湖畔公路';
    if (Math.abs(x - rx) < 640 || lake > 0.4) return lake > 0.5 ? '镜湖之畔' : '冰川河谷';
    return '翠谷草甸';
  }
  if (h < 0.5) {
    if (sc.id === 'ocean') return '海面上空';
    if (sc.id === 'snow') return '冰河谷地';
    if (sc.id === 'hills') return '湖泊上空';
    return '河面上空';
  }
  if (sc.id === 'city') {
    const c = cityInfo(x, z, sc.seed);
    if (c.kind === 'core') return '市中心 · 塔楼群';
    if (c.kind === 'urban') return '城区 · 街区';
    if (c.kind === 'suburb') return '郊区 · 住宅带';
    return h > 600 ? '远山山脊' : '乡野 · 农田林地';
  }
  if (sc.id === 'snow') return h > 900 ? '雪线之上 · 峰脊' : h > 400 ? '高山针叶林' : '雪原谷地';
  if (sc.id === 'forest') return '林海上空';
  if (sc.id === 'ocean') return h < 6 ? '沙滩环岛' : '海岛丘陵';
  if (sc.id === 'plains') return '麦田平原';
  return h > 350 ? '丘陵高地' : '草丘谷地';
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