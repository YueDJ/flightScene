// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import { clamp, lerp, smoothstep } from './noise.js';
import { sceneById, zoneLabel } from './scenes.js';
import { alpineHeight, alpineColor } from './alpine.js';
import { snowHeight, snowColor } from './snow.js';
import { forestHeight, forestColor } from './forest.js';
import { oceanHeight, oceanColor } from './ocean.js';
import { plainsHeight, plainsColor } from './plains.js';
import { hillsHeight, hillsColor } from './hills.js';
import { metroHeight, metroColor } from './metropolis.js';

/* ============================================================
   云澜星 · AURELIA —— 原创微缩星球世界模型 (纯函数/零分配热路径)
   半径 R = 160,000 m (160 km)
   表面积 4πR² ≈ 321,699 km² (约德国国土面积), 赤道周长 ≈ 1,005.31 km
   所有生态圈在球面上以局部切平面指数映射坐标采样并无缝权重混合:
   每个生态圈域有效半径严格 <= 20.8 km (< WORLD_P/2 = 24.576 km),
   从而保证周期噪声函数在域内零周期回绕、零接缝。
   ============================================================ */

export const PLANET_NAME_CN = '云澜星';
export const PLANET_NAME_EN = 'AURELIA';
export const PLANET_R = 160000;
export const PLANET_AREA_KM2 = 4 * Math.PI * PLANET_R * PLANET_R / 1e6;
export const PLANET_CIRC_KM = 2 * Math.PI * PLANET_R / 1000;
export const DEFAULT_PLANET_SEED = 88071;

const DEG = Math.PI / 180;
const N_POLE_X = 0, N_POLE_Y = 1, N_POLE_Z = 0;

/* ---------- 球面坐标工具 (x = cos(lat)sin(lon), y = sin(lat), z = cos(lat)cos(lon)) ---------- */
export function latLonToDir(latDeg, lonDeg, out = { x: 0, y: 0, z: 0 }) {
  const la = latDeg * DEG, lo = lonDeg * DEG;
  const c = Math.cos(la);
  out.x = c * Math.sin(lo); out.y = Math.sin(la); out.z = c * Math.cos(lo);
  return out;
}
export function dirToLatLon(x, y, z) {
  return { lat: Math.asin(clamp(y, -1, 1)) / DEG, lon: Math.atan2(x, z) / DEG };
}
// 与 JourneyGlobe.sphPos 完全一致: u = lon/2π + 0.5, v = lat/π + 0.5 (v=1 为北极)
export function dirToUV(x, y, z, out = [0, 0]) {
  const lat = Math.asin(clamp(y, -1, 1)), lon = Math.atan2(x, z);
  out[0] = lon / (Math.PI * 2) + 0.5;
  out[1] = lat / Math.PI + 0.5;
  return out;
}
// 局部东/北切向量: east = cross(north, dir), north 指向北极切向
export function tangentBasis(dx, dy, dz, outE, outN) {
  let nx = -dx * dy, ny = 1 - dy * dy, nz = -dz * dy;
  const nl = Math.hypot(nx, ny, nz);
  if (nl < 1e-6) { nx = 0; ny = 0; nz = -1; } else { nx /= nl; ny /= nl; nz /= nl; }
  // east = N × D
  const ex = ny * dz - nz * dy, ey = nz * dx - nx * dz, ez = nx * dy - ny * dx;
  outN.x = nx; outN.y = ny; outN.z = nz;
  outE.x = ex; outE.y = ey; outE.z = ez;
}
// 指数映射: 从中心点沿局部切向偏移 (x, z) 米对应的球面单位方向 (保弧长)
export function expMapDir(Cx, Cy, Cz, Ex, Ey, Ez, Nx, Ny, Nz, x, z, out) {
  const d = Math.hypot(x, z);
  if (d < 1e-6) { out.x = Cx; out.y = Cy; out.z = Cz; return out; }
  const th = d / PLANET_R, ct = Math.cos(th), st = Math.sin(th), s = st / d;
  out.x = Cx * ct + (x * Ex + z * Nx) * s;
  out.y = Cy * ct + (x * Ey + z * Ny) * s;
  out.z = Cz * ct + (x * Ez + z * Nz) * s;
  const il = 1 / Math.hypot(out.x, out.y, out.z);
  out.x *= il; out.y *= il; out.z *= il;
  return out;
}
// 对数映射: 球面单位方向在省份局部切平面中的坐标 (x, z) 米
export function logMapXY(px, py, pz, prov, out2) {
  const cx = prov.cx, cy = prov.cy, cz = prov.cz;
  const cosT = cx * px + cy * py + cz * pz;
  const cT = cosT < -1 ? -1 : cosT > 1 ? 1 : cosT;
  const tx = px - cx * cT, ty = py - cy * cT, tz = pz - cz * cT;
  const s2 = tx * tx + ty * ty + tz * tz; // = sin^2(theta)
  // 小角快速支路 (s2 < 0.0025, 即距省心 <8km): theta/sin(theta) = 1 + s2/6 + 3*s2^2/40 (误差 <0.5mm)
  // 省去每次对数映射的 sqrt 与 atan2, 全面加速 heightAt / _collectWeights / 瓦片 / 散布与启动贴图烘焙
  if (s2 < 0.0025) {
    const scale = PLANET_R * (1 + s2 * (0.16666666666666666 + 0.075 * s2));
    out2[0] = (tx * prov.ex + ty * prov.ey + tz * prov.ez) * scale;
    out2[1] = (tx * prov.nx + ty * prov.ny + tz * prov.nz) * scale;
    return out2;
  }
  const sinT = Math.sqrt(s2);
  const scale = sinT > 1e-9 ? (Math.atan2(sinT, cT) * PLANET_R) / sinT : PLANET_R;
  out2[0] = (tx * prov.ex + ty * prov.ey + tz * prov.ez) * scale;
  out2[1] = (tx * prov.nx + ty * prov.ny + tz * prov.nz) * scale;
  return out2;
}

/* ---------- 快速 3D 噪声 (球面各向同性, 无极点/接缝问题) ---------- */
function hash3(ix, iy, iz, seed) {
  let h = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + Math.imul(iz, 1274126177) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
function noise3(x, y, z, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const a = hash3(xi, yi, zi, seed), b = hash3(xi + 1, yi, zi, seed);
  const c = hash3(xi, yi + 1, zi, seed), d = hash3(xi + 1, yi + 1, zi, seed);
  const e = hash3(xi, yi, zi + 1, seed), f = hash3(xi + 1, yi, zi + 1, seed);
  const g = hash3(xi, yi + 1, zi + 1, seed), h = hash3(xi + 1, yi + 1, zi + 1, seed);
  const x1 = a + (b - a) * u, x2 = c + (d - c) * u, x3 = e + (f - e) * u, x4 = g + (h - g) * u;
  const y1 = x1 + (x2 - x1) * v, y2 = x3 + (x4 - x3) * v;
  return y1 + (y2 - y1) * w;
}
function fbm3(x, y, z, seed, oct = 4) {
  let s = 0, amp = 0.5, norm = 0, f = 1;
  for (let i = 0; i < oct; i++) {
    s += amp * noise3(x * f, y * f, z * f, seed + i * 101);
    norm += amp; amp *= 0.5; f *= 2.07;
  }
  return s / norm;
}

const HFN = {
  alpine: alpineHeight, snow: snowHeight, forest: forestHeight,
  ocean: oceanHeight, plains: plainsHeight, hills: hillsHeight, city: metroHeight,
};
const CFN = {
  alpine: alpineColor, snow: snowColor, forest: forestColor,
  ocean: oceanColor, plains: plainsColor, hills: hillsColor, city: metroColor,
};
const BIOME_CN = {
  alpine: '雪峰镜湖', snow: '雪岭冰川', forest: '翡翠森林', ocean: '蔚蓝群岛',
  plains: '金色平原', hills: '暮色丘陵', city: '晨曦湾',
};
const BIOME_SHORT = {
  alpine: '雪峰峡谷', snow: '极地冰川', forest: '翡翠森林', ocean: '海岛环礁',
  plains: '金色麦田', hills: '草丘湖泊', city: '晨曦湾',
};
const BIOME_W_INDEX = { alpine: 0, snow: 1, forest: 2, ocean: 3, plains: 4, hills: 5, city: 6 };
const BIO_ALBEDO_GAIN = { alpine: 1.0, snow: 1.0, forest: 1.18, ocean: 1.0, plains: 0.95, hills: 1.0, city: 1.0 };

// 宏观农田地块 Voronoi (单元尺度 ~7.6 km, 在 1024 宽贴图上约 15px 宽, 无摩尔纹): 返回 [0..1] 地块色调随机值
function macroFarmCell(nx, ny, nz, seed) {
  const s = 21.0; // 1/21 弧度 ≈ 7.6 km 单元
  const px = nx * s, py = ny * s, pz = nz * s;
  const bx = Math.floor(px), by = Math.floor(py), bz = Math.floor(pz);
  let bestD = 1e9, bestId = 0;
  for (let dx = 0; dx <= 1; dx++) for (let dy = 0; dy <= 1; dy++) for (let dz = 0; dz <= 1; dz++) {
    const cx = bx + dx - (px - bx > 0.5 ? 0 : 1), cy = by + dy - (py - by > 0.5 ? 0 : 1), cz = bz + dz - (pz - bz > 0.5 ? 0 : 1);
    const jx = cx + 0.2 + 0.6 * hash3(cx, cy, cz, seed + 911);
    const jy = cy + 0.2 + 0.6 * hash3(cy, cz, cx, seed + 913);
    const jz = cz + 0.2 + 0.6 * hash3(cz, cx, cy, seed + 917);
    const d = (jx - px) * (jx - px) + (jy - py) * (jy - py) + (jz - pz) * (jz - pz);
    if (d < bestD) { bestD = d; bestId = Math.abs((cx * 73856093) ^ (cy * 19349663) ^ (cz * 83492791)) | 0; }
  }
  return ((bestId % 10007) / 10007);
}

/* 大陆与群岛蓝图:
   - 大陆按局部切平面六边形晶格生成生态圈域，配合蜿蜒山脉主轴、纬度温度带、湿度噪声与城市节点决定生物群系；
   - 群系函数本身以 WORLD_P 为周期连续，因此域半径 20~33 km 内均严格光滑无接缝。 */
const CONTINENT_SPECS = [
  { name: '晨曦大陆', en: 'AURORA CONTINENT', lat: 23, lon: -14, rx: 126, rz: 102, rot: -0.28,
    spineX: -22, spineAmp: 26, cities: [[68, -48], [82, 16]], moisture: 101 },
  { name: '南十字大陆', en: 'AUSTRALIS LAND', lat: -28, lon: 150, rx: 90, rz: 74, rot: 0.36,
    spineX: -14, spineAmp: 18, cities: [[44, -26], [-42, 22]], moisture: 202 },
  { name: '北陆群岛陆', en: 'BOREAL ISLE', lat: 64, lon: -98, rx: 40, rz: 30, rot: -0.4,
    spineX: -8, spineAmp: 9, cities: [], moisture: 303 },
  { name: '极昼冰原', en: 'BOREAL POLAR SHELF', lat: 71, lon: 62, rx: 52, rz: 34, rot: 0.2,
    spineX: 0, spineAmp: 6, cities: [], moisture: 404, snowOnly: true },
];

// 跨洋群岛链: [名称, 英文, 锚点纬度, 锚点经度, 各点切向偏移(dxKm, dzKm)]
const ARCHIPELAGO_SPECS = [
  ['碧落群岛', 'CERULEAN ARCHIPELAGO', 8, 96, [[-48, 22], [-24, 8], [0, 0], [26, -10], [50, -24], [72, -34]]],
  ['星罗环礁', 'STARFALL ATOLLS', -6, -122, [[-38, -18], [-16, -4], [6, 6], [28, 20], [52, 30]]],
  ['珊瑚南礁', 'CORAL SOUTH REEF', -34, 76, [[-26, 16], [-4, 4], [20, -8], [44, -22]]],
  ['月牙沙洲', 'CRESCENT BANKS', 34, 88, [[-20, 0], [4, -10], [26, -22]]],
];

// 10 个起飞地点: [id, code, 名称, en, biome, 参考纬度, 参考经度, desc]
const SITE_SPECS = [
  ['alp', 'ZALP', '镜湖雪峰机场', 'MIRROR LAKE ALPINE', 'alpine', 34, -32, '冰川峡谷环抱的镜湖，雪峰倒映在云杉林海之间。'],
  ['cny', 'ZCAN', '苍岩峡谷机场', 'GRAND CANYON SPINE', 'alpine', 12, -24, '深邃岩壁与高山河谷交错，飞越层叠峡谷与激流。'],
  ['sun', 'ZSUN', '晨曦湾机场', 'SUNRISE BAY', 'city', 4, 26, '河湾穿过草甸与林丛，湖面映着远山，风景公路沿湾蜿蜒。'],
  ['frz', 'ZFRZ', '北境冰川机场', 'BOREAL FROZEN PEAKS', 'snow', 56, -22, '极地雪原与连绵冰峰，暴雪云杉与封冻冰湖。'],
  ['emr', 'ZEMR', '翡翠林海机场', 'EMERALD FOREST', 'forest', 38, 4, '无边翡翠林海与蜿蜒林道，晨雾湖泊星罗棋布。'],
  ['gld', 'ZGLD', '金穗平原机场', 'GOLDEN WHEAT PLAINS', 'plains', 18, -2, '金色麦田拼布一直铺到天边，风车与谷仓点缀沃野。'],
  ['dsk', 'ZDSK', '暮色丘陵机场', 'DUSK ROLLING HILLS', 'hills', 24, -48, '暖金草丘与镜面湖泊，环湖公路在晚风里起伏。'],
  ['azr', 'ZAZR', '珊瑚环礁机场', 'CORAL ATOLL OCEAN', 'ocean', 8, 96, '白沙滩环抱椰林翠岛，灯塔与帆船点缀碧绿浅滩。'],
  ['stf', 'ZSTF', '星罗礁岛机场', 'STARFALL ISLES', 'ocean', -6, -122, '大洋深处孤悬的火山岛链，碧海蓝天一望无际。'],
  ['sct', 'ZSCT', '南十字星港机场', 'AUSTRALIS STARPORT', 'city', -34, 166, '南半球河湾草甸，起飞即可北上雪山或南入群岛。'],
];

const AIRPORT_META_DEF = {
  alp: { coreHW: 270, coreHL: 940, len: 1560, blend: 420 },
  cny: { coreHW: 265, coreHL: 920, len: 1520, blend: 420 },
  sun: { coreHW: 280, coreHL: 980, len: 1640, blend: 450 },
  frz: { coreHW: 265, coreHL: 920, len: 1520, blend: 420 },
  emr: { coreHW: 270, coreHL: 920, len: 1520, blend: 420 },
  gld: { coreHW: 280, coreHL: 940, len: 1560, blend: 420 },
  dsk: { coreHW: 270, coreHL: 920, len: 1520, blend: 420 },
  azr: { coreHW: 235, coreHL: 720, len: 1180, blend: 380 },
  stf: { coreHW: 235, coreHL: 700, len: 1120, blend: 380 },
  sct: { coreHW: 275, coreHL: 960, len: 1600, blend: 440 },
};

// 立方体 6 面局部正交基 (供省份空间索引快速定位候选省份桶)
const P_CUBE_FACES = [
  { N: [0, 0, 1], U: [1, 0, 0], V: [0, 1, 0] },
  { N: [1, 0, 0], U: [0, 0, -1], V: [0, 1, 0] },
  { N: [0, 0, -1], U: [-1, 0, 0], V: [0, 1, 0] },
  { N: [-1, 0, 0], U: [0, 0, 1], V: [0, 1, 0] },
  { N: [0, 1, 0], U: [1, 0, 0], V: [0, 0, -1] },
  { N: [0, -1, 0], U: [1, 0, 0], V: [0, 0, 1] },
];

export class MiniPlanet {
  constructor(seed = DEFAULT_PLANET_SEED) {
    this.seed = seed | 0;
    this.nameCN = PLANET_NAME_CN;
    this.nameEN = PLANET_NAME_EN;
    this.R = PLANET_R;
    this.provinces = [];
    this.continents = [];
    this._tmp2 = [0, 0];
    this._tmpC = [0, 0, 0];
    this._outC = [0, 0, 0];
    this._colOut = [0, 0, 0];
    this._actIdx = new Int32Array(64);
    this._actW = new Float32Array(64);
    this._actX = new Float32Array(64);
    this._actZ = new Float32Array(64);
    this._w = new Float32Array(512);
    this._actIdx = new Int32Array(64);
    this._actW = new Float32Array(64);
    this._actX = new Float32Array(64);
    this._actZ = new Float32Array(64);
    this._cwPx = 1e9; this._cwPy = 1e9; this._cwPz = 1e9; this._cwN = 0; this._cwS = 0;
    this._cwRes = { n: 0, S: 0 };
    this._pairI = [-1, -1, -1]; this._pairW = [0, 0, 0];
    this._buildProvinces();
    this._buildProvIndex();
    this._buildSites();
  }

  // 预计算立方体 6×64×64 网格桶 → 覆盖省份列表 CSR 索引: 每次 _collectWeights 只检查 ~8~16 个相邻省, 不再扫 110 个省
  _buildProvIndex() {
    const PN = 32, step = 2 / PN, cells = 6 * PN * PN;
    const tmpLists = new Array(cells);
    const R = PLANET_R;
    for (let f = 0; f < 6; f++) {
      const { N, U, V } = P_CUBE_FACES[f];
      for (let iy = 0; iy < PN; iy++) {
        for (let ix = 0; ix < PN; ix++) {
          const u0 = -1 + ix * step, v0 = -1 + iy * step, u1 = u0 + step, v1 = v0 + step;
          const uc = (u0 + u1) * 0.5, vc = (v0 + v1) * 0.5;
          let cx = N[0] + uc * U[0] + vc * V[0], cy = N[1] + uc * U[1] + vc * V[1], cz = N[2] + uc * U[2] + vc * V[2];
          const cl = 1 / Math.sqrt(cx * cx + cy * cy + cz * cz); cx *= cl; cy *= cl; cz *= cl;
          // 保守角距上界: 用单元外接圆角半径近似 (切平面半对角对应角距, 加余量确保不漏省)
          let maxA = 0;
          for (const uu of [u0, u1]) for (const vv of [v0, v1]) {
            const x = N[0] + uu * U[0] + vv * V[0], y = N[1] + uu * U[1] + vv * V[1], z = N[2] + uu * U[2] + vv * V[2];
            const il = 1 / Math.sqrt(x * x + y * y + z * z);
            const d = cx * x * il + cy * y * il + cz * z * il;
            const a = Math.acos(d > 1 ? 1 : d < -1 ? -1 : d);
            if (a > maxA) maxA = a;
          }
          const list = [];
          for (let i = 0; i < this.provinces.length; i++) {
            const p = this.provinces[i];
            const cosD = p.cx * cx + p.cy * cy + p.cz * cz;
            if (cosD < -1) continue;
            const limA = maxA + (p.rOut + 3400) / R + 3e-5;
            if (limA >= 1.5707963 ? cosD > 0 : cosD >= Math.cos(limA)) list.push(i);
          }
          tmpLists[f * PN * PN + iy * PN + ix] = list;
        }
      }
    }
    let total = 0;
    for (let i = 0; i < cells; i++) total += tmpLists[i].length;
    const start = new Int32Array(cells + 1), items = new Uint16Array(total);
    let off = 0;
    for (let i = 0; i < cells; i++) { start[i] = off; for (const v of tmpLists[i]) items[off++] = v; }
    start[cells] = off;
    this._piPN = PN; this._piStart = start; this._piItems = items;
  }

  biomeDef(id) { return sceneById(id); }

  _addProvince(biome, dirV, rInKm, rOutKm, contName, contIdx, tag = '') {
    const E2 = { x: 0, y: 0, z: 0 }, N2 = { x: 0, y: 0, z: 0 };
    tangentBasis(dirV.x, dirV.y, dirV.z, E2, N2);
    const seed = (this.seed + this.provinces.length * 131 + (tag ? tag.length * 997 : 0)) | 0;
    const rIn = rInKm * 1000, rOut = rOutKm * 1000;
    const p = {
      index: this.provinces.length, biome, label: BIOME_SHORT[biome],
      continent: contName, contIdx, tag,
      cx: dirV.x, cy: dirV.y, cz: dirV.z,
      ex: E2.x, ey: E2.y, ez: E2.z, nx: N2.x, ny: N2.y, nz: N2.z,
      rIn, rOut, invR: 1 / (rOut - rIn), seed,
      scDef: { ...sceneById(biome), seed, planetProv: true },
      cosCut: Math.cos((rOut + 4600) / PLANET_R),
    };
    this.provinces.push(p);
    return p;
  }

  _buildProvinces() {
    const tmp = { x: 0, y: 0, z: 0 };
    this.continents = [];
    for (let ai = 0; ai < CONTINENT_SPECS.length; ai++) {
      const a = CONTINENT_SPECS[ai];
      const c = latLonToDir(a.lat, a.lon, {});
      const E = { x: 0, y: 0, z: 0 }, N = { x: 0, y: 0, z: 0 };
      tangentBasis(c.x, c.y, c.z, E, N);
      const contIdx = this.continents.length;
      const cont = { name: a.name, en: a.en, cx: c.x, cy: c.y, cz: c.z, lat: a.lat, lon: a.lon, provIndices: [] };
      this.continents.push(cont);
      const cr = Math.cos(a.rot), sr = Math.sin(a.rot);
      const rowStep = 25.5, colStep = 29.5;
      for (let row = -8; row <= 8; row++) {
        const z0 = row * rowStep;
        for (let col = -10; col <= 10; col++) {
          const x0 = col * colStep + (row & 1 ? colStep * 0.5 : 0);
          // 椭圆形态 + 噪声海岸线调制 (形成海湾与半岛)
          const xn = x0 / a.rx, zn = z0 / a.rz;
          const rr = Math.hypot(xn, zn);
          const coastMod = 1 + (fbm3(c.x * 3 + x0 * 0.01, c.y * 3 + z0 * 0.01, c.z * 3, this.seed + 501, 3) - 0.5) * 0.42;
          if (rr > coastMod) continue;
          // 域偏移确定性抖动，避免机械网格感
          const jx = (hash3(col, row, 1, this.seed + ai * 31) - 0.5) * 5.5;
          const jz = (hash3(col, row, 2, this.seed + ai * 31) - 0.5) * 5.5;
          const lx = (x0 + jx) * cr - (z0 + jz) * sr;
          const lz = (x0 + jx) * sr + (z0 + jz) * cr;
          const dirV = expMapDir(c.x, c.y, c.z, E.x, E.y, E.z, N.x, N.y, N.z, lx * 1000, lz * 1000, {});
          const ll = dirToLatLon(dirV.x, dirV.y, dirV.z);
          let biome = 'plains', rIn = 19.0, rOut = 31.0;
          if (a.snowOnly || Math.abs(ll.lat) > 57.5) {
            biome = 'snow';
          } else {
            // 城市节点优先
            let nearCity = false;
            for (const ct of a.cities) {
              const cdx = x0 - ct[0], cdz = z0 - ct[1];
              if (Math.hypot(cdx, cdz) < 12.5) nearCity = true;
            }
            if (nearCity) {
              biome = 'city'; rIn = 13.0; rOut = 21.5;
            } else {
              const spineCurve = a.spineX + Math.sin(z0 * 0.021) * a.spineAmp + Math.cos(z0 * 0.009) * (a.spineAmp * 0.6);
              const dSp = Math.abs(x0 - spineCurve);
              if (dSp < 22.5) biome = 'alpine';
              else if (dSp < 35.0) biome = hash3(col, row, 5, this.seed) > 0.42 ? 'forest' : 'hills';
              else {
                const moist = fbm3(dirV.x * 9.5, dirV.y * 9.5, dirV.z * 9.5, this.seed + a.moisture, 3);
                if (moist > 0.555) biome = 'forest';
                else if (moist < 0.435) biome = 'plains';
                else biome = hash3(col, row, 9, this.seed) > 0.52 ? 'hills' : 'plains';
              }
            }
          }
          const p = this._addProvince(biome, dirV, rIn, rOut, a.name, contIdx);
          cont.provIndices.push(p.index);
        }
      }
    }
    // 跨洋群岛
    ARCHIPELAGO_SPECS.forEach((sp, i) => {
      const [name, en, lat, lon, offsets] = sp;
      const c = latLonToDir(lat, lon, {});
      const E = { x: 0, y: 0, z: 0 }, N = { x: 0, y: 0, z: 0 };
      tangentBasis(c.x, c.y, c.z, E, N);
      const contIdx = this.continents.length;
      const cont = { name, en, cx: c.x, cy: c.y, cz: c.z, lat, lon, provIndices: [] };
      this.continents.push(cont);
      offsets.forEach(([dx, dz], k) => {
        const dirV = expMapDir(c.x, c.y, c.z, E.x, E.y, E.z, N.x, N.y, N.z, dx * 1000, dz * 1000, tmp);
        const p = this._addProvince('ocean', dirV, 18.5, 30.5, name, contIdx, `arch${i}_${k}`);
        cont.provIndices.push(p.index);
      });
    });
    this.siteList = this.continents.map(c => ({ name: c.name, lat: c.lat, lon: c.lon }));
  }

  _buildSites() {
    this.sites = [];
    const usedHost = new Set();
    for (const spec of SITE_SPECS) {
      const [id, code, name, en, biome, latT, lonT, desc] = spec;
      const target = latLonToDir(latT, lonT, {});
      let host = null, bestHD = Infinity;
      for (const p of this.provinces) {
        if (p.biome !== biome || usedHost.has(p.index)) continue;
        const dot = Math.max(-1, Math.min(1, p.cx * target.x + p.cy * target.y + p.cz * target.z));
        const d = Math.acos(dot) * PLANET_R;
        if (d < bestHD) { bestHD = d; host = p; }
      }
      if (!host) { for (const p of this.provinces) if (p.biome === biome) { host = p; break; } }
      usedHost.add(host.index);

      const def = AIRPORT_META_DEF[id];
      const len = def.len, coreHW = def.coreHW, coreHL = def.coreHL;
      const mapDir = (x, z, out) => expMapDir(host.cx, host.cy, host.cz, host.ex, host.ey, host.ez, host.nx, host.ny, host.nz, x, z, out);
      const probe = { x: 0, y: 0, z: 0 };
      const scenicBiome = biome === 'alpine' || biome === 'forest' || biome === 'hills';
      const uxList = [-coreHW, 0, coreHW];
      const uzFr = [-1, -0.5, 0, 0.5, 1];
      const wideSpan = biome === 'ocean' || biome === 'snow';

      const evalSpot = (ox, oz, withLakeRing) => {
        let minH = Infinity, maxH = -Infinity, sum = 0, n = 0, under = 0;
        for (const ux of uxList) {
          for (const uf of uzFr) {
            mapDir(ox + ux, oz + uf * coreHL, probe);
            const h = this._heightNoAirport(probe.x, probe.y, probe.z, true);
            if (h < minH) minH = h; if (h > maxH) maxH = h; sum += h; n++;
            if (h < 2.4) under++;
          }
        }
        // 外圈 8 点 (跑道整平过渡带外缘) 高度一致性, 防止机场架在孤峰顶或深沟台地上
        const outCross = coreHW + 520, outAlong = coreHL + 420;
        const outOff = [[-outCross, 0], [outCross, 0], [0, -outAlong], [0, outAlong], [-outCross * 0.7, -outAlong * 0.7], [outCross * 0.7, -outAlong * 0.7], [-outCross * 0.7, outAlong * 0.7], [outCross * 0.7, outAlong * 0.7]];
        let outSum = 0, outMin = Infinity;
        for (const [dxo, dzo] of outOff) {
          mapDir(ox + dxo, oz + dzo, probe);
          const oh = this._heightNoAirport(probe.x, probe.y, probe.z, true);
          outSum += oh; if (oh < outMin) outMin = oh;
        }
        const outerMean = outSum / 8, meanH = sum / n, relief = maxH - minH;
        const cutFill = Math.abs(meanH - outerMean);
        let score = Math.hypot(ox, oz) * 0.28 + relief * 7.0 + cutFill * 5.0 + (under / n) * 70000;
        if (biome !== 'ocean' && minH < 1.8) score += (1.9 - minH) * 9500;
        if (biome === 'ocean') {
          if (minH < 1.8) score += (2.0 - minH) * 12000;
          score += Math.abs(meanH - 10) * 30;
          if (meanH > 28 || meanH < 4.5) score += 60000;
        }
        if (biome === 'snow') {
          score += Math.abs(meanH - 150) * 2.5;
          if (outMin < 1.0) score += (1.0 - outMin) * 6000;
        }
        if (withLakeRing && (scenicBiome || biome === 'ocean')) {
          let waterN = 0;
          for (let a = 0; a < 8; a++) {
            const ang = a / 8 * Math.PI * 2, cx = Math.cos(ang) * 2000, cz = Math.sin(ang) * 2000;
            mapDir(ox + cx, oz + cz, probe);
            const wh = this._heightNoAirport(probe.x, probe.y, probe.z, true);
            if (wh < 0.5) waterN++;
          }
          if (scenicBiome) score -= waterN * 4200;
          else score -= Math.min(waterN, 5) * 2200; // 海岛机场靠近海岸/潟湖但不泡在海里
        }
        return { score, lx: ox, lz: oz, meanH, minH, maxH, relief };
      };

      let best = null, bestScore = Infinity;
      const dxStep = wideSpan ? 800 : 900, dzStep = wideSpan ? 900 : 1000;
      const xMax = wideSpan ? 9600 : 7200, zMax = wideSpan ? 9000 : 7000;
      for (let ox = -xMax; ox <= xMax; ox += dxStep) {
        for (let oz = -zMax; oz <= zMax; oz += dzStep) {
          const r = evalSpot(ox, oz, true);
          if (r.score < bestScore) { bestScore = r.score; best = r; }
        }
      }
      // 局部细搜索 (±400m 内 200m 网格)
      for (let ox = best.lx - 400; ox <= best.lx + 400; ox += 200) {
        for (let oz = best.lz - 400; oz <= best.lz + 400; oz += 200) {
          const r = evalSpot(ox, oz, true);
          if (r.score < bestScore) { bestScore = r.score; best = r; }
        }
      }

      const apDir = mapDir(best.lx, best.lz, {});
      const ll = dirToLatLon(apDir.x, apDir.y, apDir.z);
      const p1 = mapDir(best.lx + 100, best.lz, {});
      const p2 = mapDir(best.lx, best.lz + 100, {});
      const Eap = this._projectTangent(apDir, p1, 0.01);
      const Nap = this._projectTangent(apDir, p2, 0.01);
      const dotEN = Eap.x * Nap.x + Eap.y * Nap.y + Eap.z * Nap.z;
      Nap.x -= Eap.x * dotEN; Nap.y -= Eap.y * dotEN; Nap.z -= Eap.z * dotEN;
      const nl = Math.sqrt(Nap.x * Nap.x + Nap.y * Nap.y + Nap.z * Nap.z);
      Nap.x /= nl; Nap.y /= nl; Nap.z /= nl;
      const yMin = biome === 'ocean' ? 5.5 : 5.0;
      const y = Math.round(clamp(lerp(best.minH, best.meanH, 0.45) + 0.3, yMin, 900) * 10) / 10;
      const uv = dirToUV(apDir.x, apDir.y, apDir.z, []);
      let headTarget = null;
      {
        // 沿跑道轴向 (+z / -z) 选择前方开阔水面/低平走廊更宽的一侧作为起飞航向
        let sPos = 0, sNeg = 0;
        for (let dist = 2500; dist <= 13000; dist += 1000) {
          const wS = 1 / (1 + dist / 8500);
          for (const off of [-250, 0, 250]) {
            mapDir(best.lx + off, best.lz + dist, probe);
            const hp = this._heightNoAirport(probe.x, probe.y, probe.z, true);
            mapDir(best.lx + off, best.lz - dist, probe);
            const hn = this._heightNoAirport(probe.x, probe.y, probe.z, true);
            sPos += (hp < 1.0 ? 1.0 : hp < 80 ? 0.2 : hp < 160 ? 0.08 : 0) * wS;
            sNeg += (hn < 1.0 ? 1.0 : hn < 80 ? 0.2 : hn < 160 ? 0.08 : 0) * wS;
          }
        }
        const dirSign = sPos >= sNeg ? 1 : -1;
        headTarget = mapDir(best.lx, best.lz + dirSign * 8000, {});
      }
      const ap = {
        id, code, name, en, biome, biomeName: BIOME_CN[biome], biomeShort: BIOME_SHORT[biome],
        desc, continent: host.continent, provIndex: host.index,
        dirX: apDir.x, dirY: apDir.y, dirZ: apDir.z,
        dir: { x: apDir.x, y: apDir.y, z: apDir.z },
        Eap, Nap, lat: ll.lat, lon: ll.lon, u: uv[0], v: uv[1],
        x: 0, z: 0, y, len, width: 46, halfW: 23,
        coreHW, coreHL, blend: def.blend,
        headTarget, hostLocalX: best.lx, hostLocalZ: best.lz,
      };
      ap.maxDistSq = (Math.hypot(coreHW, coreHL) + ap.blend + 500) ** 2;
      this.sites.push(ap);
    }
  }

  _projectTangent(cDir, pNear, eps) {
    // pNear 为沿切向偏移后的球面方向: (pNear - cDir*(cDir·pNear)) 近似切向量
    const dot = cDir.x * pNear.x + cDir.y * pNear.y + cDir.z * pNear.z;
    let tx = pNear.x - cDir.x * dot, ty = pNear.y - cDir.y * dot, tz = pNear.z - cDir.z * dot;
    const l = Math.hypot(tx, ty, tz) || 1;
    return { x: tx / l, y: ty / l, z: tz / l };
  }

  // 后台海洋海床高度 (平滑三维噪声 + 深海海盆)
  _seaFloorH(nx, ny, nz) {
    const s = this.seed;
    const b = fbm3(nx * 5.2, ny * 5.2, nz * 5.2, s + 311, 3);
    const basin = fbm3(nx * 9.5 + 3.7, ny * 9.5, nz * 9.5, s + 313, 2); // 深海海盆与海岭起伏 (仅影响海床色深)
    return -92 + (b - 0.5) * 58 + (basin - 0.5) * 95;
  }

  _collectWeights(px, py, pz) {
    if (px === this._cwPx && py === this._cwPy && pz === this._cwPz) {
      this._cwRes.n = this._cwN; this._cwRes.S = this._cwS; this._cwRes.SEnv = this._cwSEnv; return this._cwRes;
    }
    const ax = px < 0 ? -px : px, ay = py < 0 ? -py : py, az = pz < 0 ? -pz : pz;
    let f;
    if (ax >= ay && ax >= az) f = px >= 0 ? 1 : 3;
    else if (az >= ay && az >= ax) f = pz >= 0 ? 0 : 2;
    else f = py >= 0 ? 4 : 5;
    const face = P_CUBE_FACES[f], N = face.N, U = face.U, V = face.V;
    const dn = N[0] * px + N[1] * py + N[2] * pz;
    const u = (U[0] * px + U[1] * py + U[2] * pz) / dn, v = (V[0] * px + V[1] * py + V[2] * pz) / dn;
    const PN = this._piPN, sc = PN * 0.5;
    let ix = Math.floor((u + 1) * sc), iy = Math.floor((v + 1) * sc);
    if (ix < 0) ix = 0; else if (ix >= PN) ix = PN - 1;
    if (iy < 0) iy = 0; else if (iy >= PN) iy = PN - 1;
    const cell = f * PN * PN + iy * PN + ix;
    const iStart = this._piStart[cell], iEnd = this._piStart[cell + 1], items = this._piItems;

    const provs = this.provinces;
    const tmp = this._tmp2;
    let n = 0, Sw = 0, SEnv = 0;
    for (let ii = iStart; ii < iEnd; ii++) {
      const i = items[ii];
      const p = provs[i];
      const cosT = p.cx * px + p.cy * py + p.cz * pz;
      if (cosT < p.cosCut) continue;
      logMapXY(px, py, pz, p, tmp);
      const lx = tmp[0], lz = tmp[1];
      const d2 = lx * lx + lz * lz;
      if (d2 >= p.rOut * p.rOut) {
        // 仅边界外 warp 可能拉入极少数情况, 保守检查 d < rOut + 3350
        if (d2 >= (p.rOut + 3350) * (p.rOut + 3350)) continue;
      }
      const d = Math.sqrt(d2);
      // 距边界远时不需噪声域扭曲 (warp 振幅平滑渐入, 保持 C1 连续且零平顶重叠)
      let de = d;
      if (d > p.rOut - 5800) {
        const wAmp = smoothstep(p.rOut - 5800, p.rOut - 3600, d);
        const warp = ((noise3(px * 13.7, py * 13.7, pz * 13.7, p.seed + 71) - 0.5) * 3400
                   + (noise3(px * 31.3, py * 31.3, pz * 31.3, p.seed + 97) - 0.5) * 1400) * wAmp;
        de = d + warp;
        if (de >= p.rOut) continue;
      }
      // 1) 包络权重 e: 保留旧版平顶 smoothstep, 只用于海陆覆盖度 SEnv (不用于生态混合比例!)
      let e;
      if (de <= p.rIn) e = 1;
      else {
        const t = (de - p.rIn) * p.invR;
        e = 1 - t * t * (3 - 2 * t);
      }
      if (e < 0.002) continue;
      // 2) 相对混合核 base^8: 在中心严格峰值 1 并单调衰减, 无平顶重叠, 在 rOut 处 7 阶导数为 0 (超平滑 C7)
      const uu = de / p.rOut, base = 1 - uu * uu;
      if (base <= 0) continue;
      const b2 = base * base, b4 = b2 * b2, ws = b4 * b4;
      if (n < 64) {
        this._actIdx[n] = i; this._actW[n] = ws; this._actX[n] = lx; this._actZ[n] = lz;
        n++; Sw += ws; SEnv += e;
      }
    }
    // 归一化为相对份额 (sum = 1): 高度与色彩按份额严格凸组合, 省份核心 99%+ 纯净
    if (n > 0 && Sw > 1e-12) {
      const inv = 1 / Sw;
      for (let k = 0; k < n; k++) this._actW[k] *= inv;
      Sw = 1;
    } else { Sw = 0; SEnv = 0; }
    this._cwPx = px; this._cwPy = py; this._cwPz = pz;
    this._cwN = n; this._cwS = Sw; this._cwSEnv = SEnv;
    this._cwRes.n = n; this._cwRes.S = Sw; this._cwRes.SEnv = SEnv; return this._cwRes;
  }

  _heightNoAirport(px, py, pz, raw = false) {
    const { n, SEnv } = this._collectWeights(px, py, pz);
    const polar = Math.abs(py) > 0.88 ? smoothstep(0.90, 0.955, Math.abs(py) + (noise3(px * 17, py * 17, pz * 17, this.seed + 505) - 0.5) * 0.03) : 0;
    let h;
    if (n === 0) {
      h = this._seaFloorH(px, py, pz);
    } else {
      const seaFrac = raw ? 0 : 1 - smoothstep(0.10, 0.44, SEnv);
      let hLand = 0;
      // 只取权重最大的前 3 个生态圈进行高度混合 (大幅提速且视觉无损)
      let i1 = -1, i2 = -1, i3 = -1, w1 = -1, w2 = -1, w3 = -1;
      for (let k = 0; k < n; k++) {
        const w = this._actW[k];
        if (w > w1) { w3 = w2; i3 = i2; w2 = w1; i2 = i1; w1 = w; i1 = k; }
        else if (w > w2) { w3 = w2; i3 = i2; w2 = w; i2 = k; }
        else if (w > w3) { w3 = w; i3 = k; }
      }
      const topSum = Math.max(1e-6, w1 + (i2 >= 0 ? w2 : 0) + (i3 >= 0 ? w3 : 0));
      // 小权重生态圈平滑淡出 (C1 连续): 单省内部只算 1 次地形高度函数, 交界带平滑过渡
      const w2e = i2 >= 0 ? w2 * smoothstep(0.035, 0.20, w2 / topSum) : 0;
      const w3e = i3 >= 0 ? w3 * smoothstep(0.035, 0.20, w3 / topSum) : 0;
      const wTe = Math.max(1e-6, w1 + w2e + w3e);
      if (i1 >= 0) hLand += (w1 / wTe) * HFN[this.provinces[this._actIdx[i1]].biome](this._actX[i1], this._actZ[i1], this.provinces[this._actIdx[i1]].seed);
      if (w2e > 0) hLand += (w2e / wTe) * HFN[this.provinces[this._actIdx[i2]].biome](this._actX[i2], this._actZ[i2], this.provinces[this._actIdx[i2]].seed);
      if (w3e > 0) hLand += (w3e / wTe) * HFN[this.provinces[this._actIdx[i3]].biome](this._actX[i3], this._actZ[i3], this.provinces[this._actIdx[i3]].seed);
      h = seaFrac > 0 ? lerp(hLand, this._seaFloorH(px, py, pz), seaFrac) : hLand;
    }
    if (polar > 0.001) {
      // 极区冰盖: 使用球面三维投影坐标 (|px|,|pz|<=1 → ±18000m 内无周期回绕, 极点无奇异)
      const hIce = snowHeight(px * 18000, pz * 18000, this.seed + 907);
      h = lerp(h, Math.max(hIce, 8), polar);
    }
    return h;
  }

  // 完整球面海拔 (米, 海平面 = 0), 包含所有机场跑道整平区
  heightAt(nx, ny, nz) {
    let h = this._heightNoAirport(nx, ny, nz, false);
    const R = PLANET_R;
    for (let i = 0; i < this.sites.length; i++) {
      const ap = this.sites[i];
      const dot = ap.dirX * nx + ap.dirY * ny + ap.dirZ * nz;
      const minDot = 1 - ap.maxDistSq / (2 * R * R) - 0.002;
      if (dot < minDot) continue;
      // 机场切平面上的局部坐标 (gnomonic 切平面射线交点, 与平面跑道面严格重合)
      const r = R + ap.y;
      const invDot = 1 / Math.max(dot, 0.5);
      const px = nx * invDot * r, py = ny * invDot * r, pz = nz * invDot * r;
      const cx = ap.dirX * r, cy = ap.dirY * r, cz = ap.dirZ * r;
      const dx = px - cx, dy = py - cy, dz = pz - cz;
      const u = dx * ap.Eap.x + dy * ap.Eap.y + dz * ap.Eap.z; // 横向 (对应 local x)
      const v = dx * ap.Nap.x + dy * ap.Nap.y + dz * ap.Nap.z; // 纵向 (对应 local z)
      const au = Math.abs(u), av = Math.abs(v);
      if (au >= ap.coreHW + ap.blend || av >= ap.coreHL + ap.blend) continue;
      const su = 1 - smoothstep(ap.coreHW, ap.coreHW + ap.blend, au);
      const sv = 1 - smoothstep(ap.coreHL, ap.coreHL + ap.blend, av);
      const w = su * sv;
      // 共形切平面高度: 使 (R+h)*n 精确落在 AirportField 所在的水平切平面上
      const padH = Math.sqrt(r * r + u * u + v * v) - R;
      h = lerp(h, padH, w);
    }
    return h;
  }

  // 局部切平面近似法线/坡度工具: 在球面方向 n 处给东、北切向各偏 eps 米采样高度求坡度
  colorAt(nx, ny, nz, h, slope, out) {
    const { n, SEnv } = this._collectWeights(nx, ny, nz);
    const tmp = this._tmpC;
    const needBase = (n === 0 || SEnv < 0.58 || h < 1.5 || Math.abs(ny) > 0.90);
    const bc = this._colBaseTmp || (this._colBaseTmp = [0, 0, 0]);
    bc[0] = bc[1] = bc[2] = 0;
    if (needBase) this.satelliteColorAt(nx, ny, nz, h, slope, bc);
    out[0] = bc[0]; out[1] = bc[1]; out[2] = bc[2];
    if (n === 0 || SEnv < 1e-4) return out;

    const pc = this._colProvTmp || (this._colProvTmp = [0, 0, 0]);
    pc[0] = pc[1] = pc[2] = 0;
    let wsum = 0;
    let i1 = -1, i2 = -1, i3 = -1, w1 = -1, w2 = -1, w3 = -1;
    for (let k = 0; k < n; k++) {
      const w = this._actW[k];
      if (w > w1) { w3 = w2; i3 = i2; w2 = w1; i2 = i1; w1 = w; i1 = k; }
      else if (w > w2) { w3 = w2; i3 = i2; w2 = w; i2 = k; }
      else if (w > w3) { w3 = w; i3 = k; }
    }
    const piArr = this._pairI, pwArr = this._pairW;
    piArr[0] = i1; piArr[1] = i2; piArr[2] = i3;
    pwArr[0] = w1; pwArr[1] = w2; pwArr[2] = w3;
    const minW = Math.max(0.0005, w1 * 0.035);
    for (let pi = 0; pi < 3; pi++) {
      const ik = piArr[pi], wk = pwArr[pi];
      if (ik < 0 || wk < minW) continue;
      const p = this.provinces[this._actIdx[ik]];
      CFN[p.biome](this._actX[ik], this._actZ[ik], h, slope, p.seed, tmp);
      const gain = BIO_ALBEDO_GAIN[p.biome] || 2.0;
      pc[0] += tmp[0] * gain * wk; pc[1] += tmp[1] * gain * wk; pc[2] += tmp[2] * gain * wk;
      wsum += wk;
    }
    if (wsum < 1e-4) return out;
    pc[0] /= wsum; pc[1] /= wsum; pc[2] /= wsum;
    let cover = smoothstep(0.06, 0.52, SEnv);
    cover *= smoothstep(-1.2, 1.6, h);
    out[0] = lerp(bc[0], pc[0], cover);
    out[1] = lerp(bc[1], pc[1], cover);
    out[2] = lerp(bc[2], pc[2], cover);
    const polar = Math.abs(ny) > 0.91 ? smoothstep(0.925, 0.968, Math.abs(ny) + (noise3(nx * 17, ny * 17, nz * 17, this.seed + 505) - 0.5) * 0.03) : 0;
    if (polar > 0.001) {
      snowColor(nx * 18000, nz * 18000, h, slope, this.seed + 907, tmp);
      out[0] = lerp(out[0], tmp[0], polar);
      out[1] = lerp(out[1], tmp[1], polar);
      out[2] = lerp(out[2], tmp[2], polar);
    }
    return out;
  }

  // 主导生态圈信息: 返回 { prov, w, lx, lz }
  dominantAt(nx, ny, nz) {
    const { n, SEnv } = this._collectWeights(nx, ny, nz);
    let best = -1, bw = 0;
    for (let k = 0; k < n; k++) if (this._actW[k] > bw) { bw = this._actW[k]; best = k; }
    if (best < 0 || SEnv < 0.08) return { prov: null, w: 0, lx: 0, lz: 0, sea: true };
    const idx = this._actIdx[best];
    const p = this.provinces[idx];
    return { prov: p, w: bw, lx: this._actX[best], lz: this._actZ[best], sea: bw < 0.35 && SEnv < 0.35 };
  }

  zoneLabelAt(nx, ny, nz, h) {
    if (Math.abs(ny) > 0.92) return h < 0.5 ? '极地冰海' : '极地冰冠';
    const dom = this.dominantAt(nx, ny, nz);
    if (!dom.prov || h < -12) return h < -0.5 ? '蔚蓝外海' : '浅滩礁缘';
    return zoneLabel(dom.prov.scDef, dom.lx, dom.lz, h);
  }

  /* 星球级宏观卫星反照率 (线性 RGB):
     - 严格以海拔 h 区分海陆 (不再按省份权重 S 把陆地混成沙滩色或海水色)
     - 只使用宏观尺度的连续噪声与 ~7km 农田地块 Voronoi, 彻底避免局部 512m 农田/网格哈希在 1024 贴图上产生摩尔纹竖条与麻点
     - 纬度气候带: 热带/温带森林草原 → 北方针叶林 → 苔原 → 极地冰盖与浮冰 */
  satelliteColorAt(nx, ny, nz, h, slope, out) {
    const seed = this.seed, la = Math.abs(ny);
    const landMask = smoothstep(-0.8, 1.4, h);
    // 先收集生态圈权重, 再按实际参与混合的项按需计算噪声 (权重为 0 的项相乘恒为 0, 结果完全等价)
    const { n, SEnv } = this._collectWeights(nx, ny, nz);
    const bw = this._satW || (this._satW = new Float32Array(7));
    bw.fill(0);
    if (n > 0 && SEnv > 1e-5) {
      for (let k = 0; k < n; k++) bw[BIOME_W_INDEX[this.provinces[this._actIdx[k]].biome]] += this._actW[k];
    }
    const m1 = fbm3(nx * 72, ny * 72, nz * 72, seed + 801, 3);
    // m2: 森林蓝通道 / 浅滩珊瑚 / 农田 / 城市公园 / 极地冰纹使用; 纯高山或纯雪原内陆可安全跳过
    const needM2 = landMask < 0.999 || (bw[2] + bw[3] + bw[4] + bw[6]) > 1e-5 || la > 0.92;
    const m2 = needM2 ? fbm3(nx * 155 + 4.1, ny * 155, nz * 155 - 2.3, seed + 809, 3) : 0.5;
    // ridged 山脊脉络仅用于高山岩壁与雪原冰裂
    const ridged = (bw[0] + bw[1]) > 1e-5 ? 1 - Math.abs(fbm3(nx * 96, ny * 96, nz * 96, seed + 823, 3) * 2 - 1) : 0.3;

    // ---- 海水反照率 (深海藏蓝 → 陆架蓝绿 → 珊瑚浅滩青绿) ----
    if (landMask < 0.999) {
      const depth = Math.max(0, -h);
      const kShal = Math.exp(-depth / 22);
      const kShelf = Math.exp(-depth / 95);
      const reefM = smoothstep(0.54, 0.78, m2) * kShal;
      const deepR = 0.0040, deepG = 0.0300, deepB = 0.128;
      const midR = 0.0090, midG = 0.0720, midB = 0.195;
      const shalR = 0.0340, shalG = 0.2450, shalB = 0.255;
      let sr = lerp(deepR, midR, clamp(kShelf * 1.3, 0, 1));
      let sg = lerp(deepG, midG, clamp(kShelf * 1.3, 0, 1));
      let sb = lerp(deepB, midB, clamp(kShelf * 1.3, 0, 1));
      const ks = clamp(kShal, 0, 1);
      sr = lerp(sr, shalR, ks); sg = lerp(sg, shalG, ks); sb = lerp(sb, shalB, ks);
      sr = lerp(sr, 0.11, reefM * 0.45); sg = lerp(sg, 0.34, reefM * 0.45); sb = lerp(sb, 0.31, reefM * 0.45);
      // 冰海浮冰 (高纬度海域)
      const seaIce = smoothstep(0.915, 0.952, la + (m1 - 0.5) * 0.05) * smoothstep(0.42, 0.62, m1 * 0.7 + m2 * 0.3);
      sr = lerp(sr, 0.62, seaIce); sg = lerp(sg, 0.70, seaIce); sb = lerp(sb, 0.78, seaIce);
      const k = landMask;
      out[0] = sr * (1 - k); out[1] = sg * (1 - k); out[2] = sb * (1 - k);
    } else { out[0] = out[1] = out[2] = 0; }

    // ---- 陆地生态圈宏观颜色 ----
    const cover = clamp(SEnv, 0, 1); // 省份覆盖度; 未覆盖陆地由气候带自然补全

    // 森林 (深绿针阔混交, 宏观团块层次)
    const fR = lerp(0.042, 0.078, m1), fG = lerp(0.125, 0.205, m1), fB = lerp(0.034, 0.062, m2);
    // 高山 (草甸 + 岩壁山脊 + 海拔/坡度雪线)
    const alpSnow = smoothstep(980, 1280, h + (m1 - 0.5) * 360) * (1 - smoothstep(0.36, 0.62, slope));
    const rockM = clamp(smoothstep(0.16, 0.38, slope) * 0.8 + ridged * 0.45, 0, 1);
    const alpR = lerp(lerp(0.055, 0.135, rockM), 0.70, alpSnow);
    const alpG = lerp(lerp(0.092, 0.13, rockM), 0.74, alpSnow);
    const alpB = lerp(lerp(0.036, 0.118, rockM), 0.80, alpSnow);
    // 雪原冰川
    const glaCrevasse = smoothstep(0.60, 0.86, ridged) * 0.35;
    const snR = lerp(0.70, 0.40, glaCrevasse) * (1 - smoothstep(0.42, 0.68, slope) * 0.5);
    const snG = lerp(0.75, 0.53, glaCrevasse) * (1 - smoothstep(0.42, 0.68, slope) * 0.35);
    const snB = lerp(0.82, 0.68, glaCrevasse) * (1 - smoothstep(0.42, 0.68, slope) * 0.2);
    // 海岛热带丛林
    const trR = lerp(0.062, 0.112, m2), trG = lerp(0.132, 0.205, m1), trB = lerp(0.040, 0.068, m2);
    // 金色/绿色平原: ~7km 地块 Voronoi 柔和拼色 (仅平原权重非零处采样, 省掉全海洋/山地每像素 24 次 hash3)
    const fv = bw[4] > 1e-5 ? macroFarmCell(nx + (m2 - 0.5) * 0.0011, ny, nz + (m1 - 0.5) * 0.0011, seed) : 0.5;
    const beltMask = smoothstep(0.42, 0.68, m1);
    const fieldGold = smoothstep(0.38, 0.88, fv) * beltMask;
    const fieldSage = smoothstep(0.42, 0.08, fv) * beltMask;
    let plR = lerp(0.078, 0.152, fieldGold * 0.78) - fieldSage * 0.016;
    let plG = lerp(0.128, 0.172, fieldGold * 0.78) + fieldSage * 0.006;
    let plB = lerp(0.046, 0.060, fieldGold * 0.78) + fieldSage * 0.003;
    plR *= 0.86 + 0.30 * m2; plG *= 0.86 + 0.30 * m2;
    // 丘陵 (草甸橄榄绿 + 林斑深绿)
    const woodPatch = smoothstep(0.48, 0.68, m1);
    const hiR = lerp(0.112, 0.062, woodPatch), hiG = lerp(0.158, 0.112, woodPatch), hiB = lerp(0.054, 0.034, woodPatch);
    // 晨曦湾 (自然河谷: 草甸嫩绿 ↔ 林丛深绿, 与地表草甸/林丛色一致, 不再有城市灰斑)
    const bayWood = smoothstep(0.50, 0.68, m1);
    const ctR = lerp(0.122, 0.052, bayWood), ctG = lerp(0.168, 0.108, bayWood), ctB = lerp(0.060, 0.034, bayWood);

    const wSum = Math.max(1e-5, bw[0] + bw[1] + bw[2] + bw[3] + bw[4] + bw[5] + bw[6]);
    let cr = (alpR * bw[0] + snR * bw[1] + fR * bw[2] + trR * bw[3] + plR * bw[4] + hiR * bw[5] + ctR * bw[6]) / wSum;
    let cg = (alpG * bw[0] + snG * bw[1] + fG * bw[2] + trG * bw[3] + plG * bw[4] + hiG * bw[5] + ctG * bw[6]) / wSum;
    let cb = (alpB * bw[0] + snB * bw[1] + fB * bw[2] + trB * bw[3] + plB * bw[4] + hiB * bw[5] + ctB * bw[6]) / wSum;

    // 省份未覆盖/稀薄区域的陆基色: 按纬度给温带阔叶林-草原 → 北方泰加林 → 苔原, 山地按高度自动岩雪
    const boreal = smoothstep(0.66, 0.82, la), tundra = smoothstep(0.80, 0.89, la);
    let br = lerp(lerp(0.062, 0.030, boreal), 0.13, tundra);
    let bg = lerp(lerp(0.112, 0.066, boreal), 0.145, tundra);
    let bb = lerp(lerp(0.038, 0.030, boreal), 0.115, tundra);
    br *= 0.85 + 0.3 * m1; bg *= 0.85 + 0.3 * m1;
    const remSnow = smoothstep(1150, 1500, h + (m1 - 0.5) * 300) * (1 - smoothstep(0.4, 0.65, slope));
    br = lerp(br, 0.66, remSnow); bg = lerp(bg, 0.72, remSnow); bb = lerp(bb, 0.80, remSnow);
    cr = lerp(br, cr, cover); cg = lerp(bg, cg, cover); cb = lerp(bb, cb, cover);

    // 海滩湿沙细环 (仅海拔 0~3.5m, 陆地内陆绝不出现沙色兜底)
    const beach = (1 - smoothstep(0.6, 2.6, h)) * (1 - bw[1] * 0.85);
    cr = lerp(cr, 0.40, beach * 0.82); cg = lerp(cg, 0.34, beach * 0.82); cb = lerp(cb, 0.20, beach * 0.82);

    // 纬度极地冰盖 (冰裂蓝纹 + 岸缘冰架)
    const iceCap = smoothstep(0.930, 0.965, la + (m1 - 0.5) * 0.042);
    if (iceCap > 0.001) {
      const icR = lerp(0.66, 0.82, m2), icG = lerp(0.73, 0.86, m2), icB = lerp(0.82, 0.92, m2);
      cr = lerp(cr, icR, iceCap); cg = lerp(cg, icG, iceCap); cb = lerp(cb, icB, iceCap);
    }
    out[0] = out[0] * (1 - landMask) + cr * landMask;
    out[1] = out[1] * (1 - landMask) + cg * landMask;
    out[2] = out[2] * (1 - landMask) + cb * landMask;
    return out;
  }

  // 计算某方向在指定省份里的混合权重 (散布密度渐变用, 不含噪声域扭曲以省算力)
  provinceWeightAt(nx, ny, nz, provIndex) {
    const p = this.provinces[provIndex];
    const cosT = p.cx * nx + p.cy * ny + p.cz * nz;
    if (cosT < p.cosCut) return 0;
    const tmp = this._tmp2;
    logMapXY(nx, ny, nz, p, tmp);
    const d = Math.hypot(tmp[0], tmp[1]);
    if (d >= p.rOut) return 0;
    if (d <= p.rIn) return 1;
    const t = (d - p.rIn) * p.invR;
    const w = 1 - t * t * (3 - 2 * t), w2 = w * w;
    return w2 * w2 * w2;
  }

  // 顶点级生态圈权重与主省局部坐标 (供 LOD 地形片元细节着色器平滑混合 biome 特征, 无硬边界)
  // w7: [alpine, snow, forest, ocean, plains, hills, city] 归一化权重
  tileSample(nx, ny, nz, h, slope, outColor, outW7, outDom) {
    const { n, S, SEnv } = this._collectWeights(nx, ny, nz);
    for (let k = 0; k < 7; k++) outW7[k] = 0;
    if (n === 0 || SEnv < 1e-4) {
      outDom[0] = 0; outDom[1] = 0; outDom[2] = 0; outDom[3] = 0;
      this.colorAt(nx, ny, nz, h, slope, outColor);
      if (h > 0.6 && this._satW) {
        for (let k = 0; k < 7; k++) outW7[k] = this._satW[k];
      }
      return outW7;
    }
    const mapIdx = BIOME_W_INDEX;
    for (let k = 0; k < n; k++) {
      const bi = mapIdx[this.provinces[this._actIdx[k]].biome] ?? 0;
      outW7[bi] += this._actW[k]; // 相对份额已归一 (sum = S = 1)
    }
    let best = 0;
    for (let k = 1; k < n; k++) if (this._actW[k] > this._actW[best]) best = k;
    const lx = this._actX[best], lz = this._actZ[best], bw = this._actW[best];
    const pb = this.provinces[this._actIdx[best]].biome;
    const roadType = pb === 'alpine' ? 2 : (pb === 'forest' || pb === 'plains' || pb === 'hills' || pb === 'city' ? 1 : 0);
    const pSeed = this.provinces[this._actIdx[best]].seed;
    const seedPack = pSeed + roadType * 100000;
    void S;
    this.colorAt(nx, ny, nz, h, slope, outColor); // 同点命中 _collectWeights 缓存, _actW 不变
    if (SEnv < 0.42 && h > 0.6 && this._satW) {
      const fb = 1 - smoothstep(0.08, 0.42, SEnv);
      for (let k = 0; k < 7; k++) outW7[k] = outW7[k] * (1 - fb) + this._satW[k] * fb;
    }
    outDom[0] = lx; outDom[1] = lz; outDom[2] = bw; outDom[3] = seedPack;
    return outW7;
  }

  // 为 FlightMap / 兼容层提供基于参考点局部切向 (x, z) 的接口
  localConverter(originDirX, originDirY, originDirZ) {
    const E = { x: 0, y: 0, z: 0 }, N = { x: 0, y: 0, z: 0 };
    tangentBasis(originDirX, originDirY, originDirZ, E, N);
    const R = PLANET_R, tmp = { x: 0, y: 0, z: 0 };
    return {
      dirFromLocal(x, z, out) {
        // 测地指数映射: 局部弧长 (x 东, z 北) 米 → 球面方向
        const d = Math.hypot(x, z);
        if (d < 1e-6) { out.x = originDirX; out.y = originDirY; out.z = originDirZ; return out; }
        const th = d / R, ct = Math.cos(th), st = Math.sin(th), s = st / d;
        out.x = originDirX * ct + (x * E.x + z * N.x) * s;
        out.y = originDirY * ct + (x * E.y + z * N.y) * s;
        out.z = originDirZ * ct + (x * E.z + z * N.z) * s;
        return out;
      },
      E, N,
    };
  }

  // 沿航线前方 terrainHeight 兼容局部转换器构造的伪场景对象
  makeCompatScene(site) {
    const conv = this.localConverter(site.dirX, site.dirY, site.dirZ);
    const tmp = { x: 0, y: 0, z: 0 };
    const self = this;
    const sc = {
      id: 'planet', planet: true, seed: self.seed,
      name: `${self.nameCN} · ${site.name}`, en: 'AURELIA PRIME',
      cloud: 0.42, snow: 0, water: 'ocean',
      fogTint: [0.74, 0.80, 0.86], fogNear: 1500, fogFar: 32000,
      skyTint: [1, 1, 1], fx: {}, wave: { amp: 1.1, freq: 0.9, slopeMax: 0.35, foam: 0.85, shallow: 0.72 },
      scatter: { r: 4800 },
      waterDeep: 0x0b3b58, waterShallow: 0x249b9c,
      art: { sky: ['#5f8ec2', '#d6e4ee'], sun: '#fff3d8', far: '#8ba6bc', mid: '#3f6a58', near: '#5c8a5a', water: '#2a6b72', accent: '#eef2f6' },
      airport: site,
      localHeight(x, z) {
        conv.dirFromLocal(x, z, tmp);
        return self.heightAt(tmp.x, tmp.y, tmp.z);
      },
      localZone(x, z, h) {
        conv.dirFromLocal(x, z, tmp);
        return self.zoneLabelAt(tmp.x, tmp.y, tmp.z, h);
      },
    };
    return sc;
  }

  /* ---------------- 异步生成全球贴图与面积统计 ---------------- */
  // 生成 1024×512 高度/反照率/法线/夜景灯光 + 2048×1024 高清卫星画布 + 云层贴图
  async buildSurfaceData(onProgress = () => {}) {
    const SW = 1024, SH = 512, N = SW * SH;
    if (this.hData && this.hData.length === N) return this.maps;
    const hArr = new Float32Array(N);
    let landArea = 0, maxH = -Infinity, minH = Infinity, sumLandHArea = 0;
    const latBand = new Float32Array(SH);
    for (let y = 0; y < SH; y++) {
      const la0 = ((0.5 - y / SH) * Math.PI), la1 = ((0.5 - (y + 1) / SH) * Math.PI);
      latBand[y] = (Math.sin(la0) - Math.sin(la1)) * 2 * Math.PI * this.R * this.R / 1e6; // km²
    }

    const tStart = performance.now();
    // MessageChannel 零延迟宏任务让出 (规避 Chrome setTimeout 嵌套 4ms 最小钳制与强制合成等待), 每 8 片才让浏览器绘制一次进度条
    const yieldCh = new MessageChannel();
    let yTick = 0;
    const macYield = () => {
      yTick++;
      if (yTick % 8 === 0) return new Promise(r => setTimeout(r, 0));
      return new Promise(r => { yieldCh.port1.onmessage = () => r(); yieldCh.port2.postMessage(0); });
    };
    // Phase 1: 逐行采样连续高度场 (1536×768 高度网格; 反照率在 Phase 2 结合精确坡度计算, 无摩尔纹)
    let y = 0;
    while (y < SH) {
      const t0 = performance.now();
      while (y < SH && performance.now() - t0 < 24) {
        const lat = (0.5 - (y + 0.5) / SH) * 180;
        const clat = Math.cos(lat * DEG), slat = Math.sin(lat * DEG);
        const bandA = latBand[y];
        if (!this._lonSinT) {
          this._lonSinT = new Float64Array(SW); this._lonCosT = new Float64Array(SW);
          for (let xx = 0; xx < SW; xx++) { const lo = ((xx + 0.5) / SW - 0.5) * 2 * Math.PI; this._lonSinT[xx] = Math.sin(lo); this._lonCosT[xx] = Math.cos(lo); }
        }
        const ls = this._lonSinT, lc = this._lonCosT;
        for (let x = 0; x < SW; x++) {
          const px = clat * ls[x], py = slat, pz = clat * lc[x];
          const h = this._heightNoAirport(px, py, pz, false); // 61km/格宏观图不含跑道微整平, 省掉每格 10 机场遍历
          const i = y * SW + x;
          hArr[i] = h;
          if (h > 0) { landArea += bandA / SW; sumLandHArea += h * bandA / SW; }
          if (h > maxH) maxH = h;
          if (h < minH) minH = h;
        }
        y++;
      }
      onProgress(y / SH * 0.42, '正在塑造大陆、雪峰与大洋生态圈…');
      await macYield();
    }

    // Phase 2: 宏观卫星反照率 + 真实坡度岩雪掩膜 + 高度浮雕 (1536×768 底图 → 平滑放大 2048×1024)
    const baseCanvas = document.createElement('canvas');
    baseCanvas.width = SW; baseCanvas.height = SH;
    const bg = baseCanvas.getContext('2d');
    const img = bg.createImageData(SW, SH);
    const co = this._colOut || (this._colOut = [0, 0, 0]);
    const srgbLut = new Uint8Array(4097);
    for (let li = 0; li <= 4096; li++) srgbLut[li] = Math.round(Math.pow(li / 4096, 1 / 2.2) * 255);
    y = 0;
    while (y < SH) {
      const t0 = performance.now();
      while (y < SH && performance.now() - t0 < 24) {
        const lat = (0.5 - (y + 0.5) / SH) * Math.PI;
        const clat = Math.cos(lat), slat = Math.sin(lat);
        const eastMetersPerTexel = Math.max(3200, 2 * Math.PI * PLANET_R * Math.cos(lat) / SW);
        const ym = Math.max(0, y - 1), yp = Math.min(SH - 1, y + 1);
        const dLatM = Math.max(1e-3, (yp - ym) / SH * Math.PI * PLANET_R);
        for (let x = 0; x < SW; x++) {
          const xm = (x - 1 + SW) % SW, xp = (x + 1) % SW;
          const nx = clat * this._lonSinT[x], ny = slat, nz = clat * this._lonCosT[x];
          const h = hArr[y * SW + x];
          const hx = (hArr[y * SW + xp] - hArr[y * SW + xm]) / (2 * eastMetersPerTexel);
          const hz = (hArr[ym * SW + x] - hArr[yp * SW + x]) / dLatM;
          const grad = Math.hypot(hx, hz);
          const slope = grad / Math.hypot(1, grad); // sin(坡角)
          this.satelliteColorAt(nx, ny, nz, h, slope, co);
          // 西北光源微浮雕明暗 (强化山脊与峡谷立体层次, 在壳体 shader 中还会叠加逐像素法线)
          const relief = clamp(1 + (-hx * 0.85 + hz * 0.75) * (h > 0 ? 1.15 : 0.12), 0.68, 1.30);
          const o = (y * SW + x) * 4;
          const r = srgbLut[Math.round(clamp(co[0] * relief, 0, 1) * 4096)];
          const g = srgbLut[Math.round(clamp(co[1] * relief, 0, 1) * 4096)];
          const b = srgbLut[Math.round(clamp(co[2] * relief, 0, 1) * 4096)];
          img.data[o] = r; img.data[o + 1] = g; img.data[o + 2] = b; img.data[o + 3] = 255;
        }
        y++;
      }
      onProgress(0.42 + (y / SH) * 0.30, '正在烘焙卫星反照率、山脊雪线与珊瑚浅滩…');
      await macYield();
    }
    bg.putImageData(img, 0, 0);
    onProgress(0.72, '正在烘焙地表细节与海岸浅滩…');
    await macYield();

    // 高清 2048×1024 卫星底图 (平滑上采样宏观底图, 细颗粒由壳体着色器按屏幕像素实时生成, 无平铺方块)
    const mapCanvas = document.createElement('canvas');
    mapCanvas.width = 2048; mapCanvas.height = 1024;
    const mg = mapCanvas.getContext('2d');
    mg.imageSmoothingEnabled = true; mg.imageSmoothingQuality = 'high';
    mg.drawImage(baseCanvas, 0, 0, 2048, 1024);
    this.mapCanvas = mapCanvas;
    this.baseMapCanvas = baseCanvas;

    // 1/2 分辨率重采样高度贴图 (HalfFloat, 供 GPU 高度/水深与法线凹凸采样)
    const hHalf = new Uint16Array(N);
    for (let i = 0; i < N; i++) hHalf[i] = halfFloat(hArr[i]);
    this.heightArray = hArr;

    // Phase 3: 夜景灯光贴图 (城市核心/街区 + 沿海村镇灯光 + 机场信标)
    const nCanvas = document.createElement('canvas');
    nCanvas.width = SW; nCanvas.height = SH;
    const ng = nCanvas.getContext('2d');
    ng.fillStyle = '#000'; ng.fillRect(0, 0, SW, SH);
    const glowSprite = makeGlowSprite();
    // 晨曦湾河谷: 仅保留零星的村落灯火 (不再有城市灯海), 沿河湾两侧稀疏散点
    for (const p of this.provinces) {
      if (p.biome !== 'city') continue;
      const E = { x: 0, y: 0, z: 0 }, N2 = { x: 0, y: 0, z: 0 };
      tangentBasis(p.cx, p.cy, p.cz, E, N2);
      for (let k = 0; k < 90; k++) {
        const lz = (hash3(k, p.index, 3, this.seed) - 0.5) * 26000;
        const side = hash3(k, p.index, 5, this.seed) > 0.5 ? 1 : -1;
        const lx = Math.sin(lz * 0.00012 + p.seed * 0.0006) * 480 + side * (160 + hash3(k, p.index, 9, this.seed) * 420);
        const d = expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, lx, lz, { x: 0, y: 0, z: 0 });
        const u = Math.atan2(d.x, d.z) / (Math.PI * 2) + 0.5;
        const v = 0.5 - Math.asin(clamp(d.y, -1, 1)) / Math.PI;
        const sx = u * SW, sy = v * SH;
        ng.globalAlpha = 0.30;
        ng.drawImage(glowSprite, sx - 2.4, sy - 2.4, 4.8, 4.8);
        ng.fillStyle = '#ffc98a';
        ng.fillRect(sx, sy, 1, 1);
      }
    }
    // 机场信标暖光
    for (const s of this.sites) {
      const sx = s.u * SW, sy = (1 - s.v) * SH;
      ng.globalAlpha = 0.85;
      ng.drawImage(glowSprite, sx - 8, sy - 8, 16, 16);
      ng.globalAlpha = 1; ng.fillStyle = '#fff2cc';
      ng.fillRect(sx - 1, sy - 1, 2.5, 2.5);
    }
    ng.globalAlpha = 1;
    this.nightCanvas = nCanvas;
    onProgress(0.84, '正在点亮城市夜景与大气云层…');
    await macYield();

    // Phase 4: 云层覆盖纹理 (R=宏观云系覆盖, G=高频侵蚀细节, B=云团厚度起伏)
    // 飓风采用绕各自球面法向轴的完整 3D Rodrigues 旋转, 不再只转世界 XZ 分量 → 消除经向竖条纹
    const CW = 512, CH = 256;
    const cloudBytes = new Uint8Array(CW * CH * 4);
    const vortices = [
      { x: 0.62, y: 0.34, z: 0.52, r: 0.22, spin: 3.1 },
      { x: -0.45, y: -0.58, z: -0.72, r: 0.19, spin: -3.4 },
      { x: 0.88, y: 0.22, z: -0.35, r: 0.16, spin: 2.8 },
      { x: -0.25, y: -0.62, z: 0.74, r: 0.20, spin: -2.9 },
    ].map(v => {
      const l = Math.hypot(v.x, v.y, v.z);
      return { ...v, nx: v.x / l, ny: v.y / l, nz: v.z / l };
    });
    let cy = 0;
    while (cy < CH) {
      const t0 = performance.now();
      while (cy < CH && performance.now() - t0 < 20) {
        const lat = (0.5 - (cy + 0.5) / CH) * Math.PI;
        const cl = Math.cos(lat), sl = Math.sin(lat);
        for (let cx = 0; cx < CW; cx++) {
          const lon = ((cx + 0.5) / CW - 0.5) * Math.PI * 2;
          const px0 = cl * Math.sin(lon), py0 = sl, pz0 = cl * Math.cos(lon);
          let px = px0, py = py0, pz = pz0;
          for (const vt of vortices) {
            const dx = px0 - vt.nx, dy = py0 - vt.ny, dz = pz0 - vt.nz;
            const d2 = dx * dx + dy * dy + dz * dz;
            const rr2 = vt.r * vt.r;
            if (d2 < rr2 * 4.5) {
              const w = Math.exp(-d2 / (rr2 * 0.72)) * vt.spin;
              const cw = Math.cos(w), sw = Math.sin(w);
              // 绕 vt.n 旋转偏移向量 (Rodrigues 公式, 保持球面切向几何不变形)
              const kx = vt.ny * dz - vt.nz * dy, ky = vt.nz * dx - vt.nx * dz, kz = vt.nx * dy - vt.ny * dx;
              const kdot = vt.nx * dx + vt.ny * dy + vt.nz * dz;
              const s1 = kdot * (1 - cw);
              const rx = dx * cw + kx * sw + vt.nx * s1;
              const ry = dy * cw + ky * sw + vt.ny * s1;
              const rz = dz * cw + kz * sw + vt.nz * s1;
              // 径向轻微内收形成清晰风眼, 叠加残余位置避免跨旋涡突变
              const invR = 1 - 0.22 * Math.exp(-d2 / (rr2 * 0.06));
              const wxp = vt.nx + rx * invR, wyp = vt.ny + ry * invR, wzp = vt.nz + rz * invR;
              const blend = Math.exp(-d2 / (rr2 * 1.6));
              px = lerp(px, wxp, blend); py = lerp(py, wyp, blend); pz = lerp(pz, wzp, blend);
            }
          }
          const il = 1 / (Math.hypot(px, py, pz) || 1); px *= il; py *= il; pz *= il;
          const wx = px * 4.3 + (fbm3(px * 5.2, py * 5.2, pz * 5.2, this.seed + 61, 2) - 0.5) * 1.55;
          const wy = py * 4.3 + (fbm3(px * 5.2 + 9, py * 5.2, pz * 5.2, this.seed + 67, 2) - 0.5) * 1.55;
          const wz = pz * 4.3 + (fbm3(px * 5.2, py * 5.2 + 7, pz * 5.2, this.seed + 71, 2) - 0.5) * 1.55;
          const c = fbm3(wx, wy, wz, this.seed + 83, 4);
          const belt = 0.06 * Math.exp(-Math.pow(py / 0.15, 2)) + 0.045 * Math.exp(-Math.pow((Math.abs(py) - 0.68) / 0.16, 2));
          const cAdj = c + (belt - 0.05) * 0.85;
          const cov = smoothstep(0.33, 0.67, cAdj);
          const det = fbm3(px * 34, py * 34, pz * 34, this.seed + 129, 3);
          const puff = fbm3(px * 14, py * 14, pz * 14, this.seed + 141, 3);
          const o = (cy * CW + cx) * 4;
          cloudBytes[o] = Math.round(clamp(cov, 0, 1) * 255);
          cloudBytes[o + 1] = Math.round(clamp(det, 0, 1) * 255);
          cloudBytes[o + 2] = Math.round(clamp(puff, 0, 1) * 255);
          cloudBytes[o + 3] = 255;
        }
        cy++;
      }
      onProgress(0.84 + (cy / CH) * 0.16, '正在编织大气云层与飓风流场…');
      await macYield();
    }

    this.halfHeightData = hHalf;
    this.cloudBytes = cloudBytes;
    this.cloudSize = [CW, CH];
    this.maps = {
      mapCanvas: this.mapCanvas,
      nightCanvas: this.nightCanvas,
      hHalf, hSize: [SW, SH],
      cloudBytes, cloudSize: [CW, CH],
    };
    const totalArea = PLANET_AREA_KM2;
    this.stats = {
      radiusKm: this.R / 1000,
      diameterKm: this.R / 500,
      circumferenceKm: PLANET_CIRC_KM,
      surfaceAreaKm2: Math.round(totalArea),
      landAreaKm2: Math.round(landArea),
      oceanAreaKm2: Math.round(totalArea - landArea),
      landPct: landArea / totalArea * 100,
      oceanPct: (totalArea - landArea) / totalArea * 100,
      maxAltM: Math.round(maxH),
      minDepthM: Math.round(minH),
      avgLandAltM: Math.round(sumLandHArea / Math.max(1, landArea)),
      biomeCount: 7,
      siteCount: this.sites.length,
      genMs: Math.round(performance.now() - tStart),
    };
    onProgress(1, '星球构建完成');
    yieldCh.port1.close(); yieldCh.port2.close();
    return this.maps;
  }
}

function halfFloat(val) {
  // Float32 转 IEEE half (用 DataView 精确转换)
  f32[0] = val;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7bff;
  return sign | (exp << 10) | (mant >>> 13);
}
const _f32buf = new ArrayBuffer(4);
const f32 = new Float32Array(_f32buf);
const u32 = new Uint32Array(_f32buf);

function makeTileDetailCanvas(size) {
  const c = document.createElement('canvas'); c.width = size; c.height = size;
  const g = c.getContext('2d');
  const img = g.createImageData(size, size);
  // 可平铺 value noise
  const tile = (x, y, freq, sd) => {
    const fx = x / size * freq, fy = y / size * freq;
    const xi = Math.floor(fx), yi = Math.floor(fy);
    const u = fx - xi, v = fy - yi;
    const su = u * u * (3 - 2 * u), sv = v * v * (3 - 2 * v);
    const h = (a, b) => hash3(((a % freq) + freq) % freq, ((b % freq) + freq) % freq, 0, sd);
    const a = h(xi, yi), b = h(xi + 1, yi), cc = h(xi, yi + 1), d = h(xi + 1, yi + 1);
    return a + (b - a) * su + (cc - a) * sv + (a - b - cc + d) * su * sv;
  };
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = tile(x, y, 8, 17) * 0.5 + tile(x, y, 24, 29) * 0.3 + tile(x, y, 64, 43) * 0.2;
      const b = Math.round(clamp(v * 255, 0, 255));
      const o = (y * size + x) * 4;
      img.data[o] = b; img.data[o + 1] = b; img.data[o + 2] = b; img.data[o + 3] = 255;
    }
  }
  g.putImageData(img, 0, 0);
  return c;
}

function makeGlowSprite() {
  const c = document.createElement('canvas'); c.width = 32; c.height = 32;
  const g = c.getContext('2d');
  const gr = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  gr.addColorStop(0, 'rgba(255,205,130,0.75)');
  gr.addColorStop(0.4, 'rgba(255,170,90,0.28)');
  gr.addColorStop(1, 'rgba(255,150,80,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 32, 32);
  return c;
}
