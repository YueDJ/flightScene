import { clamp, lerp, smoothstep, fbm2, ridged2, valueNoise2, hash2 } from './noise.js';

const RAD = Math.PI / 180;
export const EARTH_R = 6371000;
export const CLOUD = { density: 0.55, cell: 2600 };

export const CITIES = [
  { id: 'PEK', name: '北京', en: 'Beijing', lat: 39.90, lon: 116.40, tz: 8, group: '国内' },
  { id: 'SHA', name: '上海', en: 'Shanghai', lat: 31.23, lon: 121.47, tz: 8, group: '国内' },
  { id: 'CAN', name: '广州', en: 'Guangzhou', lat: 23.13, lon: 113.26, tz: 8, group: '国内' },
  { id: 'SZX', name: '深圳', en: 'Shenzhen', lat: 22.54, lon: 114.06, tz: 8, group: '国内' },
  { id: 'CTU', name: '成都', en: 'Chengdu', lat: 30.57, lon: 104.07, tz: 8, group: '国内' },
  { id: 'XIY', name: '西安', en: "Xi'an", lat: 34.34, lon: 108.94, tz: 8, group: '国内' },
  { id: 'HGH', name: '杭州', en: 'Hangzhou', lat: 30.27, lon: 120.16, tz: 8, group: '国内' },
  { id: 'KMG', name: '昆明', en: 'Kunming', lat: 25.04, lon: 102.71, tz: 8, group: '国内' },
  { id: 'URC', name: '乌鲁木齐', en: 'Urumqi', lat: 43.83, lon: 87.62, tz: 8, group: '国内' },
  { id: 'LXA', name: '拉萨', en: 'Lhasa', lat: 29.65, lon: 91.14, tz: 8, group: '国内' },
  { id: 'HRB', name: '哈尔滨', en: 'Harbin', lat: 45.80, lon: 126.53, tz: 8, group: '国内' },
  { id: 'NRT', name: '东京', en: 'Tokyo', lat: 35.68, lon: 139.69, tz: 9, group: '国际' },
  { id: 'ICN', name: '首尔', en: 'Seoul', lat: 37.57, lon: 126.98, tz: 9, group: '国际' },
  { id: 'SIN', name: '新加坡', en: 'Singapore', lat: 1.35, lon: 103.82, tz: 8, group: '国际' },
  { id: 'SYD', name: '悉尼', en: 'Sydney', lat: -33.87, lon: 151.21, tz: 11, group: '国际' },
  { id: 'DXB', name: '迪拜', en: 'Dubai', lat: 25.20, lon: 55.27, tz: 4, group: '国际' },
  { id: 'SVO', name: '莫斯科', en: 'Moscow', lat: 55.76, lon: 37.62, tz: 3, group: '国际' },
  { id: 'LHR', name: '伦敦', en: 'London', lat: 51.51, lon: -0.13, tz: 0, group: '国际' },
  { id: 'CDG', name: '巴黎', en: 'Paris', lat: 48.86, lon: 2.35, tz: 1, group: '国际' },
  { id: 'JFK', name: '纽约', en: 'New York', lat: 40.71, lon: -74.01, tz: -5, group: '国际' },
  { id: 'LAX', name: '洛杉矶', en: 'Los Angeles', lat: 34.05, lon: -118.24, tz: -8, group: '国际' },
  { id: 'SFO', name: '旧金山', en: 'San Francisco', lat: 37.77, lon: -122.42, tz: -8, group: '国际' },
  { id: 'YVR', name: '温哥华', en: 'Vancouver', lat: 49.28, lon: -123.12, tz: -8, group: '国际' },
  { id: 'HNL', name: '檀香山', en: 'Honolulu', lat: 21.31, lon: -157.86, tz: -10, group: '国际' },
];

export const cityById = id => CITIES.find(c => c.id === id);

function toVec(lat, lon) {
  const p = lat * RAD, l = lon * RAD;
  return [Math.cos(p) * Math.cos(l), Math.sin(p), Math.cos(p) * Math.sin(l)];
}
function fromVec(v) {
  return { lat: Math.asin(clamp(v[1], -1, 1)) / RAD, lon: Math.atan2(v[2], v[0]) / RAD };
}
function norm(v) { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }

export function buildRoute(depId, arrId) {
  const dep = cityById(depId), arr = cityById(arrId);
  const a = toVec(dep.lat, dep.lon), b = toVec(arr.lat, arr.lon);
  const angle = Math.acos(clamp(dot(a, b), -1, 1));
  const distance = Math.max(angle * EARTH_R, 5000);
  const sinA = Math.sin(angle);
  const seed = (dep.lat * 131 + dep.lon * 17 + arr.lat * 57 + arr.lon * 91) | 0;

  function pointAt(dist) {
    const t = clamp(dist / distance, 0, 1);
    if (sinA < 1e-6) return { lat: dep.lat, lon: dep.lon };
    const w1 = Math.sin((1 - t) * angle) / sinA, w2 = Math.sin(t * angle) / sinA;
    return fromVec(norm([a[0] * w1 + b[0] * w2, a[1] * w1 + b[1] * w2, a[2] * w1 + b[2] * w2]));
  }
  function bearingAt(dist) {
    const s = clamp(dist, 0, distance);
    // at the destination a forward span would collapse to one point (bearing 0)
    const tail = s > distance - 2000;
    const p1 = pointAt(tail ? s - 2000 : s), p2 = pointAt(tail ? s : Math.min(s + 2000, distance));
    const dLon = (p2.lon - p1.lon) * RAD;
    const y = Math.sin(dLon) * Math.cos(p2.lat * RAD);
    const x = Math.cos(p1.lat * RAD) * Math.sin(p2.lat * RAD) - Math.sin(p1.lat * RAD) * Math.cos(p2.lat * RAD) * Math.cos(dLon);
    return Math.atan2(y, x);
  }
  const profile = makeProfile(dep, arr, distance, seed);
  return { dep, arr, distance, seed, pointAt, bearingAt, profile, angle };
}

/* ---------- biome profiles ---------- */
const P = arr => arr; // keyframes [fraction, biome]
function makeProfile(dep, arr, dist, seed) {
  const cn = c => c.lon > 73 && c.lon < 135 && c.lat > 18 && c.lat < 54;
  const oceanKm = dist / 1000;
  const dLon = Math.abs(dep.lon - arr.lon);
  let kf;
  const pair = [dep.id, arr.id].sort().join('-');
  const special = {
    'JFK-PEK': P([[0, 'urban'], [0.05, 'farm'], [0.16, 'forest'], [0.3, 'tundra'], [0.44, 'ocean'], [0.56, 'tundra'], [0.7, 'forest'], [0.86, 'farm'], [0.96, 'urban'], [1, 'urban']]),
    'LAX-PEK': P([[0, 'urban'], [0.04, 'hills'], [0.09, 'coast'], [0.2, 'ocean'], [0.68, 'ocean'], [0.78, 'coast'], [0.86, 'hills'], [0.94, 'farm'], [0.98, 'urban'], [1, 'urban']]),
    'PEK-SFO': P([[0, 'urban'], [0.04, 'hills'], [0.09, 'coast'], [0.2, 'ocean'], [0.66, 'ocean'], [0.78, 'coast'], [0.87, 'mountains'], [0.94, 'farm'], [0.98, 'urban'], [1, 'urban']]),
    'HNL-PEK': P([[0, 'urban'], [0.03, 'coast'], [0.1, 'ocean'], [0.82, 'ocean'], [0.9, 'coast'], [0.96, 'farm'], [0.99, 'urban'], [1, 'urban']]),
    'PEK-SYD': P([[0, 'urban'], [0.05, 'farm'], [0.12, 'hills'], [0.18, 'coast'], [0.3, 'ocean'], [0.5, 'ocean'], [0.66, 'coast'], [0.74, 'forest'], [0.86, 'farm'], [0.95, 'urban'], [1, 'urban']]),
    'PEK-SIN': P([[0, 'urban'], [0.06, 'farm'], [0.16, 'hills'], [0.26, 'forest'], [0.36, 'coast'], [0.5, 'ocean'], [0.66, 'coast'], [0.78, 'forest'], [0.92, 'farm'], [0.98, 'urban'], [1, 'urban']]),
    'LHR-PEK': P([[0, 'urban'], [0.06, 'farm'], [0.16, 'forest'], [0.3, 'farm'], [0.44, 'mountains'], [0.56, 'desert'], [0.68, 'desert'], [0.8, 'hills'], [0.9, 'farm'], [0.97, 'urban'], [1, 'urban']]),
    'CDG-PEK': P([[0, 'urban'], [0.06, 'farm'], [0.18, 'forest'], [0.32, 'farm'], [0.46, 'mountains'], [0.58, 'desert'], [0.7, 'desert'], [0.82, 'hills'], [0.91, 'farm'], [0.97, 'urban'], [1, 'urban']]),
    'PEK-SVO': P([[0, 'urban'], [0.06, 'farm'], [0.18, 'forest'], [0.34, 'forest'], [0.5, 'tundra'], [0.64, 'forest'], [0.8, 'forest'], [0.92, 'farm'], [0.98, 'urban'], [1, 'urban']]),
    'DXB-PEK': P([[0, 'urban'], [0.05, 'desert'], [0.16, 'mountains'], [0.3, 'desert'], [0.46, 'desert'], [0.6, 'hills'], [0.74, 'desert'], [0.86, 'farm'], [0.95, 'urban'], [1, 'urban']]),
    'NRT-PEK': P([[0, 'urban'], [0.05, 'farm'], [0.12, 'coast'], [0.24, 'ocean'], [0.44, 'ocean'], [0.56, 'coast'], [0.68, 'hills'], [0.84, 'farm'], [0.95, 'urban'], [1, 'urban']]),
    'ICN-PEK': P([[0, 'urban'], [0.06, 'farm'], [0.16, 'coast'], [0.3, 'ocean'], [0.46, 'coast'], [0.6, 'hills'], [0.8, 'farm'], [0.94, 'urban'], [1, 'urban']]),
    'PEK-YVR': P([[0, 'urban'], [0.05, 'farm'], [0.12, 'hills'], [0.2, 'coast'], [0.32, 'ocean'], [0.6, 'ocean'], [0.72, 'coast'], [0.82, 'mountains'], [0.92, 'forest'], [0.98, 'urban'], [1, 'urban']]),
    'LXA-PEK': P([[0, 'urban'], [0.06, 'mountains'], [0.3, 'mountains'], [0.5, 'mountains'], [0.66, 'hills'], [0.8, 'desert'], [0.9, 'farm'], [0.97, 'urban'], [1, 'urban']]),
    'PEK-URC': P([[0, 'urban'], [0.06, 'farm'], [0.16, 'hills'], [0.3, 'desert'], [0.52, 'desert'], [0.68, 'desert'], [0.8, 'mountains'], [0.9, 'hills'], [0.97, 'urban'], [1, 'urban']]),
    'CTU-PEK': P([[0, 'urban'], [0.05, 'hills'], [0.14, 'mountains'], [0.3, 'mountains'], [0.44, 'hills'], [0.6, 'farm'], [0.8, 'farm'], [0.94, 'urban'], [1, 'urban']]),
    'KMG-PEK': P([[0, 'urban'], [0.06, 'hills'], [0.18, 'mountains'], [0.36, 'hills'], [0.52, 'farm'], [0.7, 'farm'], [0.86, 'hills'], [0.95, 'urban'], [1, 'urban']]),
    'HRB-PEK': P([[0, 'urban'], [0.06, 'farm'], [0.2, 'forest'], [0.4, 'farm'], [0.6, 'hills'], [0.8, 'farm'], [0.94, 'urban'], [1, 'urban']]),
  };
  if (special[pair]) kf = special[pair];
  else if (cn(dep) && cn(arr)) {
    kf = oceanKm < 1400
      ? P([[0, 'urban'], [0.07, 'farm'], [0.24, 'plains'], [0.42, 'hills'], [0.58, 'farm'], [0.76, 'plains'], [0.92, 'farm'], [0.98, 'urban'], [1, 'urban']])
      : P([[0, 'urban'], [0.06, 'farm'], [0.2, 'hills'], [0.36, 'mountains'], [0.52, 'hills'], [0.68, 'farm'], [0.84, 'plains'], [0.95, 'urban'], [1, 'urban']]);
  } else if (oceanKm > 5000 && dLon > 60) {
    kf = P([[0, 'urban'], [0.05, 'farm'], [0.1, 'coast'], [0.22, 'ocean'], [0.66, 'ocean'], [0.8, 'coast'], [0.9, 'farm'], [0.97, 'urban'], [1, 'urban']]);
  } else {
    kf = P([[0, 'urban'], [0.08, 'farm'], [0.26, 'plains'], [0.45, 'hills'], [0.62, 'forest'], [0.8, 'farm'], [0.94, 'urban'], [1, 'urban']]);
  }
  return kf;
}

export const BIOMES = {
  urban:     { amp: 12,   base: 30,   trees: 0.04, buildings: 1.0,  label: '城市' },
  farm:      { amp: 30,   base: 26,   trees: 0.14, buildings: 0.05, label: '农田' },
  plains:    { amp: 48,   base: 32,   trees: 0.08, buildings: 0.02, label: '平原' },
  forest:    { amp: 140,  base: 72,   trees: 1.0,  buildings: 0.0,  label: '林地' },
  hills:     { amp: 400,  base: 95,   trees: 0.5,  buildings: 0.01, label: '丘陵' },
  mountains: { amp: 2000, base: 380,  trees: 0.16, buildings: 0.0,  label: '山地', ridged: true },
  tundra:    { amp: 120,  base: 48,   trees: 0.05, buildings: 0.0,  label: '苔原' },
  desert:    { amp: 150,  base: 115,  trees: 0.01, buildings: 0.01, label: '荒漠' },
  coast:     { amp: 65,   base: 12,   trees: 0.2,  buildings: 0.16, label: '海岸', coast: true },
  ocean:     { amp: 90,   base: -72,  trees: 0.0,  buildings: 0.0,  label: '海洋', ocean: true },
};

export function biomeAt(route, f) {
  const kf = route.profile;
  f = clamp(f, 0, 1);
  let i = 0;
  while (i < kf.length - 2 && f > kf[i + 1][0]) i++;
  const [f0, b0] = kf[i], [f1, b1] = kf[i + 1];
  const span = Math.max(f1 - f0, 1e-5);
  const t = smoothstep(0.62, 1.0, (f - f0) / span);
  return { a: b0, b: b1, t, dominant: t < 0.5 ? b0 : b1 };
}

const biomeSeedOff = { urban: 11, farm: 23, plains: 37, forest: 51, hills: 67, mountains: 83, tundra: 97, desert: 113, coast: 131, ocean: 149 };

export function biomeHeight(name, x, along, seed) {
  const B = BIOMES[name];
  const s = seed + biomeSeedOff[name];
  if (name === 'ocean') {
    let h = B.base - fbm2(x * 0.0004, along * 0.0004, s, 3) * B.amp;
    const isl = fbm2(x * 0.00006, along * 0.00006, s + 999, 3);
    if (isl > 0.74) h += (isl - 0.74) * 2200;
    return h;
  }
  if (name === 'coast') {
    let h = B.base + (fbm2(x * 0.0005, along * 0.0005, s, 4) - 0.5) * 2 * B.amp;
    const shore = fbm2(x * 0.00016, along * 0.00016, s + 55, 3);
    h -= smoothstep(0.52, 0.72, shore) * 95;
    return h;
  }
  if (B.ridged) {
    const r = ridged2(x * 0.00022, along * 0.00022, s, 4);
    const r2 = ridged2(x * 0.0011, along * 0.0011, s + 31, 3);
    const r3 = ridged2(x * 0.0045, along * 0.0045, s + 57, 2);
    const detail = fbm2(x * 0.0016, along * 0.0016, s + 7, 3);
    return B.base + Math.pow(r, 1.6) * B.amp + r2 * 260 + r3 * 85 + detail * 150;
  }
  if (name === 'desert') {
    const d = fbm2(x * 0.0003, along * 0.0003, s, 3);
    const dune = Math.sin(x * 0.0021 + d * 9) * 0.5 + 0.5;
    return B.base + d * B.amp * 0.7 + dune * 22;
  }
  return B.base + (fbm2(x * 0.00045, along * 0.00045, s, 4) - 0.5) * 2 * B.amp;
}

export function terrainHeight(route, x, along) {
  const f = along / route.distance;
  const { a, b, t } = biomeAt(route, f);
  let h = t <= 0 ? biomeHeight(a, x, along, route.seed)
    : t >= 1 ? biomeHeight(b, x, along, route.seed)
    : lerp(biomeHeight(a, x, along, route.seed), biomeHeight(b, x, along, route.seed), t);
  // rivers across gentle land
  const gentle = ['farm', 'plains', 'hills', 'forest'];
  const rw = (gentle.includes(a) ? 1 - t : 0) + (gentle.includes(b) ? t : 0);
  if (rw > 0.05) {
    const rn = valueNoise2(x * 0.00018, along * 0.00018, route.seed + 401)
      + (valueNoise2(x * 0.0011, along * 0.0011, route.seed + 402) - 0.5) * 0.16;
    const river = 1 - smoothstep(0.004, 0.014, Math.abs(rn - 0.5));
    h = lerp(h, -9, river * rw);
  }
  // flatten approach / departure corridors
  const flat = Math.max(1 - smoothstep(0.0, 0.022, f), smoothstep(0.978, 1.0, f));
  if (flat > 0) h = lerp(h, 30, flat);
  return h;
}

export function terrainColor(route, x, along, h, out) {
  const f = along / route.distance;
  const { a, b, t, dominant } = biomeAt(route, f);
  const moist = fbm2(x * 0.0008, along * 0.0008, route.seed + 777, 2);
  let r, g, bl;
  if (h < -2) { r = 0.05; g = 0.16; bl = 0.22; }
  else if (h < 7 && (a === 'coast' || b === 'coast' || a === 'ocean' || b === 'ocean')) { r = 0.76; g = 0.68; bl = 0.48; }
  else if (dominant === 'urban') { const v = 0.32 + moist * 0.1; r = v; g = v; bl = v + 0.02; }
  else if (dominant === 'farm') {
    const cx = Math.floor(x / 620), cz = Math.floor(along / 620);
    const pick = hash2(cx, cz, route.seed + 31);
    const crops = [[0.36, 0.5, 0.22], [0.55, 0.52, 0.24], [0.42, 0.44, 0.2], [0.3, 0.44, 0.24], [0.6, 0.55, 0.3]];
    const c = crops[Math.floor(pick * crops.length)];
    r = c[0]; g = c[1]; bl = c[2];
  }
  else if (dominant === 'desert') { r = 0.72 + moist * 0.08; g = 0.58 + moist * 0.06; bl = 0.38; }
  else if (dominant === 'tundra') { const w = smoothstep(0.45, 0.75, moist); r = lerp(0.42, 0.82, w); g = lerp(0.46, 0.84, w); bl = lerp(0.38, 0.86, w); }
  else if (dominant === 'ocean' || dominant === 'coast') {
    if (h > 7 && dominant === 'ocean') { const v = 0.3 + moist * 0.14; r = v * 0.62; g = v; bl = v * 0.42; }
    else { r = 0.2; g = 0.34; bl = 0.24; }
  }
  else {
    const dry = smoothstep(0.35, 0.7, moist);
    r = lerp(0.2, 0.34, dry); g = lerp(0.4, 0.42, dry); bl = lerp(0.16, 0.2, dry);
    if (dominant === 'forest') { r *= 0.72; g *= 0.88; bl *= 0.75; }
  }
  if (h > 4 && h < 700 && (dominant === 'farm' || dominant === 'plains' || dominant === 'hills' || dominant === 'forest')) {
    const rn2 = valueNoise2(x * 0.00013, along * 0.00013, route.seed + 405);
    const road = 1 - smoothstep(0.004, 0.010, Math.abs(rn2 - 0.5));
    if (road > 0) { r = lerp(r, 0.30, road * 0.85); g = lerp(g, 0.29, road * 0.85); bl = lerp(bl, 0.28, road * 0.85); }
  }
  if (h > 700 && (a === 'mountains' || b === 'mountains' || a === 'hills' || b === 'hills')) {
    const rock = smoothstep(700, 1100, h);
    r = lerp(r, 0.42, rock); g = lerp(g, 0.38, rock); bl = lerp(bl, 0.35, rock);
    const snow = smoothstep(1150, 1650, h);
    r = lerp(r, 0.92, snow); g = lerp(g, 0.94, snow); bl = lerp(bl, 0.97, snow);
  }
  let shade = 0.9 + fbm2(x * 0.003, along * 0.003, route.seed + 5, 2) * 0.2;
  if (CLOUD.density > 0.02 && h > -2) {
    const cx = Math.floor(x / CLOUD.cell), cz = Math.floor(along / CLOUD.cell);
    if (hash2(cx, cz, 991) <= CLOUD.density * 0.62) {
      const wx = cx * CLOUD.cell + hash2(cx, cz, 313) * CLOUD.cell;
      const wz = cz * CLOUD.cell + hash2(cx, cz, 717) * CLOUD.cell;
      const size = 1100 + hash2(cx, cz, 113) * 2300;
      const d = Math.hypot(x - wx, along - wz);
      shade *= 1 - 0.30 * (1 - smoothstep(size * 0.25, size * 0.60, d));
    }
  }
  const toLin = v => { v *= shade; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
  out[0] = toLin(r); out[1] = toLin(g); out[2] = toLin(bl);
  return out;
}

/* ---------- sun ---------- */
export function sunInfo(date, lat, lon, manualSolarHour = null) {
  const start = Date.UTC(date.getUTCFullYear(), 0, 0);
  const doy = Math.floor((date.getTime() - start) / 86400000);
  const decl = -23.44 * RAD * Math.cos(2 * Math.PI * (doy + 10) / 365.25);
  const utcH = date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const solarH = manualSolarHour != null ? manualSolarHour : ((utcH + lon / 15) % 24 + 24) % 24;
  const H = (solarH - 12) * 15 * RAD;
  const phi = lat * RAD;
  const el = Math.asin(Math.sin(phi) * Math.sin(decl) + Math.cos(phi) * Math.cos(decl) * Math.cos(H));
  const azS = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(decl) * Math.cos(phi));
  return { el, azNorth: azS + Math.PI, solarH, decl };
}

export function sunWorldDir(sun, bearing) {
  const rel = sun.azNorth - bearing;
  const ce = Math.cos(sun.el);
  return [Math.sin(rel) * ce, Math.sin(sun.el), -Math.cos(rel) * ce];
}

export function nearestCity(lat, lon) {
  let best = null, bestD = Infinity;
  for (const c of CITIES) {
    const d = Math.hypot((c.lat - lat) * 111, (c.lon - lon) * 111 * Math.cos(lat * RAD));
    if (d < bestD) { bestD = d; best = c; }
  }
  return { city: best, km: bestD };
}

export function fmtDuration(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60);
  if (h > 0) return `${h} 小时 ${m.toString().padStart(2, '0')} 分`;
  if (m > 0) return `${m} 分 ${Math.round(sec % 60).toString().padStart(2, '0')} 秒`;
  return `${sec} 秒`;
}
export function fmtClock(solarH) {
  const h = Math.floor(solarH) % 24, m = Math.floor((solarH % 1) * 60);
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}