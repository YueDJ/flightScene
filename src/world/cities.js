// 山海界 · 城市与港口 (M28): 在若干交通要地/海岸生成带街区网格的城镇 (比 settlements 的散户农舍更大更密),
// 沿海城镇附带栈桥与停泊小船. 做法与 settlements 一致: 每个城市 = 一个局部 Float32 网格 + mesh.position 双精度平移;
// 逐栋按 world.heightDir 检查 4 角地形起伏 (<=3.4m) 才落位, 不压跑道/不压地标/不落水.
// M28b: 立面窗格贴图 (uv = 米/3.2m 平铺, 顶点色仍然给墙体/屋顶着色) + 底层裙房 + 高层退台 + 屋顶机房
//       + 街道铺装地坪 (贴地 0.42m, 与环境同网格同材质, 顶点色=深灰带色斑) + 街树 (树干 + 二十面体冠).
import * as THREE from 'three';

const lin = (c) => Math.pow(c, 2.2);
const DEG = Math.PI / 180;

function hash1(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

// 城市立面贴图 (128x128 灰度, 乘顶点色):
//   · 主体区是 3.2m×3.2m 的墙格: 底 0.95, 窗 0.36, 窗棂 0.86, 楼层线 (纹理底部 v<0.0625) 0.74
//   · 顶部 6px (v>0.953) 纯白: 屋顶/树冠/铺装 uv 固定取这里 → 不受窗格影响
let _cityTex = null;
function cityTex() {
  if (_cityTex) return _cityTex;
  if (typeof document === 'undefined') return null;
  const S = 128, cv = document.createElement('canvas'); cv.width = S; cv.height = S;
  const g = cv.getContext('2d');
  g.fillStyle = 'rgb(242,242,242)'; g.fillRect(0, 0, S, S);
  for (let i = 0; i < 2600; i++) {
    const x = Math.floor(hash1(i * 1.37 + 3.1) * S), y = Math.floor(hash1(i * 2.71 + 7.7) * S);
    const v = 225 + Math.floor(hash1(i * 5.3 + 1.9) * 28);
    g.fillStyle = `rgb(${v},${v},${v})`; g.fillRect(x, y, 1, 1);
  }
  g.fillStyle = 'rgb(255,255,255)'; g.fillRect(0, 0, S, 6);
  g.fillStyle = 'rgb(190,190,190)'; g.fillRect(0, S - 8, S, 8);
  g.fillStyle = 'rgb(92,92,92)'; g.fillRect(26, 26, 76, 70);        // 窗
  g.fillStyle = 'rgb(122,122,122)'; g.fillRect(30, 34, 22, 26); g.fillRect(68, 62, 28, 20); // 反光
  g.fillStyle = 'rgb(222,222,222)'; g.fillRect(61, 26, 6, 70); g.fillRect(26, 58, 76, 5); // 窗棂
  g.fillStyle = 'rgb(205,205,205)'; g.fillRect(22, 96, 84, 5);      // 窗台
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  t.needsUpdate = true;
  _cityTex = t;
  return t;
}

// 城市锚点 (lat/lon 附近自动搜一块最平的陆地; r=城市半径 m; coastal=希望靠海以建港口)
const SITES = [
  { name: '昆仑麓城', lat: 39.2, lon: -34.0, r: 300, seed: 11, coastal: false },
  { name: '海京城郊', lat: 40.2, lon: 6.6, r: 330, seed: 23, coastal: false },
  { name: '青丘城郊', lat: 34.3, lon: 118.6, r: 320, seed: 37, coastal: false },
  { name: '沧澜港', lat: 33.0, lon: 37.0, r: 280, seed: 41, coastal: true },
  { name: '归潮港', lat: 29.0, lon: 141.0, r: 270, seed: 53, coastal: true },
  { name: '丹穴镇', lat: 23.4, lon: 29.2, r: 280, seed: 67, coastal: false },
];

export function createCities(world, cfg) {
  const R = world.radiusKm * 1000;
  const group = new THREE.Group();
  group.name = 'cities';
  const avoid = [];
  for (const a of (cfg.airports || [])) {
    const la = a.lat * DEG, lo = a.lon * DEG, c = Math.cos(la);
    avoid.push({ x: c * Math.sin(lo), y: Math.sin(la), z: c * Math.cos(lo), r: 1900 });
  }
  for (const p of (cfg.places || [])) {
    const la = p.lat * DEG, lo = p.lon * DEG, c = Math.cos(la);
    avoid.push({ x: c * Math.sin(lo), y: Math.sin(la), z: c * Math.cos(lo), r: 1800 });
  }

  const basis = (d) => {
    const el = Math.hypot(d.x, d.z) || 1;
    const ex = -d.z / el, ez = d.x / el;
    const nx = -d.y * ex, ny = el, nz = -d.y * ez;
    return { ex, ey: 0, ez, nx, ny, nz };
  };
  const dirAt = (c, b, along, side) => {
    const x = c.x + (b.ex * side + b.nx * along) / R;
    const y = c.y + (b.ny * along) / R;
    const z = c.z + (b.ez * side + b.nz * along) / R;
    const l = 1 / Math.hypot(x, y, z);
    return { x: x * l, y: y * l, z: z * l };
  };

  const tex = cityTex();
  let mat = null;
  let cityCount = 0, bldCount = 0, boatCount = 0, treeCount = 0; const sitesInfo = [];
  const FLOOR = 3.2;            // 楼层高度 (与贴图窗格周期一致)
  const RU = 0.5, RV = 0.972;   // 贴图顶部纯白区 uv (屋顶/树/铺装)

  for (const site of SITES) {
    // ---- 1) 周边搜索最平整的陆地作为城址 ----
    let best = null;
    const SRCH = site.coastal ? 0.42 : 0.28, STEP = site.coastal ? 0.02 : 0.022;
    for (let dlat = -SRCH; dlat <= SRCH + 1e-4; dlat += STEP) {
      for (let dlon = -SRCH; dlon <= SRCH + 1e-4; dlon += STEP * 1.1) {
        const lat = site.lat + dlat, lon = site.lon + dlon;
        if (lat < -80 || lat > 80) continue;
        const la = lat * DEG, lo = lon * DEG, c = Math.cos(la);
        const d = { x: c * Math.sin(lo), y: Math.sin(la), z: c * Math.cos(lo) };
        let blocked = false;
        for (const av of avoid) {
          const ang = Math.acos(Math.max(-1, Math.min(1, av.x * d.x + av.y * d.y + av.z * d.z))) * R;
          if (ang < av.r + site.r * 1.1) { blocked = true; break; }
        }
        if (blocked) continue;
        const s = world.sample(lat, lon);
        if (!s.land || s.h < 3 || s.h > 1500 || s.biome === 'freshwater') continue;
        const b = basis(d);
        let mx = -1e9, mn = 1e9;
        for (const [aa, ss] of [[0, 0], [site.r, 0], [-site.r, 0], [0, site.r], [0, -site.r]]) {
          const p = dirAt(d, b, aa, ss);
          const hh = world.heightDir(p.x, p.y, p.z);
          if (hh > mx) mx = hh; if (hh < mn) mn = hh;
        }
        const rel = mx - mn;
        if (rel > 30) continue;
        let score = -rel * 2 - Math.abs(s.h - 160) * 0.01;
        const sdK = s.sd != null ? s.sd : -50; // km: 0 海岸, 负=内陆
        if (site.coastal && sdK > -4.5 && sdK < -0.2) score += 46;
        else if (site.coastal && sdK > -10 && sdK < -0.2) score += 14;
        if (!site.coastal && sdK < -25) score += 4;
        if (s.biome === 'meadow' || s.biome === 'grass') score += 3;
        if (!best || score > best.score) best = { score, lat, lon, c: d, b, h0: s.h, biome: s.biome, temp: s.temp, moist: s.moist, sd: sdK };
      }
    }
    if (!best) { sitesInfo.push({ name: site.name, none: true }); continue; }
    const c = best.c, b = best.b;
    const ox = c.x * R, oy = c.y * R, oz = c.z * R;
    const pos = [], nor = [], col = [], uv = [], idx = [];
    let nv = 0;
    const pushV = (along, side, h, cc, nx, ny, nz, u, v) => {
      const p = dirAt(c, b, along, side);
      const r = R + h;
      pos.push(p.x * r - ox, p.y * r - oy, p.z * r - oz);
      nor.push(nx, ny, nz);
      col.push(lin(cc[0]), lin(cc[1]), lin(cc[2]));
      uv.push(u, v);
      return nv++;
    };
    const rotOff = (ang, a, s) => {
      const ca = Math.cos(ang), sa = Math.sin(ang);
      return [a * ca - s * sa, a * sa + s * ca];
    };
    // 局部旋转的方盒: 四壁 (窗格 uv: 每 FLOOR 米一格) + 平顶 (uv 取贴图纯白区)
    const box = (ca0, cs0, hw, hd, y0, y1, ang, wallC, roofC) => {
      const cs = Math.cos(ang), sn = Math.sin(ang);
      const cA = rotOff(ang, ca0 - hw, cs0 - hd), cB = rotOff(ang, ca0 + hw, cs0 - hd);
      const cC = rotOff(ang, ca0 + hw, cs0 + hd), cD = rotOff(ang, ca0 - hw, cs0 + hd);
      const E = (sx, sy) => [b.ex * sx + b.nx * sy, b.ey * sx + b.ny * sy, b.ez * sx + b.nz * sy];
      const nS = E(-sn, -cs), nN = E(sn, cs), nW = E(-cs, sn), nE = E(cs, -sn);
      const vTop = Math.max(0.06, (y1 - y0) / FLOOR);
      const wallQuad = (p0, p1, n) => {
        const len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
        const uMax = Math.max(0.12, len / FLOOR);
        const v0 = pushV(p0[0], p0[1], y0, wallC, n[0], n[1], n[2], 0, 0.004);
        const v1 = pushV(p1[0], p1[1], y0, wallC, n[0], n[1], n[2], uMax, 0.004);
        const v2 = pushV(p1[0], p1[1], y1, wallC, n[0], n[1], n[2], uMax, vTop);
        const v3 = pushV(p0[0], p0[1], y1, wallC, n[0], n[1], n[2], 0, vTop);
        idx.push(v0, v1, v2, v0, v2, v3);
      };
      wallQuad(cA, cB, nS); wallQuad(cB, cC, nE); wallQuad(cC, cD, nN); wallQuad(cD, cA, nW);
      const up = (p) => dirAt(c, b, p[0], p[1]);
      const r0 = up(cA), r1 = up(cB), r2 = up(cC), r3 = up(cD);
      const w0 = pushV(cA[0], cA[1], y1, roofC, r0.x, r0.y, r0.z, RU, RV);
      const w1 = pushV(cB[0], cB[1], y1, roofC, r1.x, r1.y, r1.z, RU, RV);
      const w2 = pushV(cC[0], cC[1], y1, roofC, r2.x, r2.y, r2.z, RU, RV);
      const w3 = pushV(cD[0], cD[1], y1, roofC, r3.x, r3.y, r3.z, RU, RV);
      idx.push(w0, w1, w2, w0, w2, w3);
    };

    const warm = best.temp > 15, wet = best.moist > 0.5;
    const wallPal = warm
      ? [[0.80, 0.76, 0.68], [0.72, 0.64, 0.54], [0.64, 0.62, 0.58], [0.68, 0.46, 0.36]]
      : [[0.72, 0.70, 0.65], [0.62, 0.57, 0.50], [0.57, 0.57, 0.58], [0.54, 0.42, 0.36]];
    const roofPal = wet
      ? [[0.26, 0.27, 0.29], [0.32, 0.28, 0.25], [0.38, 0.29, 0.24]]
      : [[0.36, 0.32, 0.28], [0.28, 0.28, 0.30], [0.47, 0.34, 0.26]];

    // ---- 2) 街区网格 (5 × 5 块, 街距 86m) ----
    const nb = 5, pitch = 86;
    const half = (nb - 1) * pitch * 0.5;
    const mainAng = (hash1(site.seed * 1.7) - 0.5) * 0.7;
    const hAt = (a, s) => { const p = dirAt(c, b, a, s); return world.heightDir(p.x, p.y, p.z); };
    let built = 0;
    const builtRects = [];
    for (let bi = 0; bi < nb; bi++) {
      for (let bj = 0; bj < nb; bj++) {
        const ba = (bi - (nb - 1) * 0.5) * pitch, bs = (bj - (nb - 1) * 0.5) * pitch;
        const dcen = Math.hypot(ba, bs) / (half * 1.42);
        for (let q = 0; q < 4; q++) {
          const la = ba + ((q & 1) ? 17 : -17), ls = bs + ((q >> 1) ? 17 : -17);
          const hsh = hash1(site.seed * 3.1 + bi * 17.3 + bj * 29.7 + q * 5.9);
          if (hsh < 0.30 - dcen * 0.16) continue;
          const [ga, gs] = rotOff(mainAng, la, ls);
          const gw = 10 + hash1(site.seed + bi * 7 + bj * 11 + q * 13) * 10;
          const gd = 9 + hash1(site.seed + bi * 13 + bj * 5 + q * 17) * 9;
          let mx = -1e9, mn = 1e9, ok = true;
          for (const [da, ds] of [[-gw, -gd], [gw, -gd], [gw, gd], [-gw, gd]]) {
            const [ea, es] = rotOff(mainAng, la + da, ls + ds);
            const hh = hAt(ea, es);
            if (hh > mx) mx = hh; if (hh < mn) mn = hh;
            if (hh < 2.2) { ok = false; break; }
          }
          if (!ok || mx - mn > 3.4) continue;
          const tallR = hash1(site.seed * 5.3 + bi * 3.7 + bj * 7.1 + q * 2.3);
          let H;
          if (tallR < 0.10 + 0.16 * (1 - dcen)) H = 16 + hash1(site.seed + bi + bj * 3 + q * 7) * 26 * (1.15 - dcen * 0.5);
          else if (tallR < 0.48) H = 8 + hash1(site.seed + bi * 2 + bj + q * 3) * 9;
          else H = 4.5 + hash1(site.seed + bi * 5 + bj * 2 + q) * 5;
          const wc = wallPal[Math.floor(hash1(site.seed * 2.1 + bi * 9 + bj * 4 + q) * wallPal.length) % wallPal.length];
          const rc = roofPal[Math.floor(hash1(site.seed * 4.3 + bi * 3 + bj * 6 + q) * roofPal.length) % roofPal.length];
          const baseY = mn - 0.8, topY = mx + H;
          const dark = [wc[0] * 0.80, wc[1] * 0.80, wc[2] * 0.80];
          if (H >= 10) {
            box(ga, gs, gw + 0.6, gd + 0.6, baseY, mx + 4.0, mainAng, dark, rc);       // 底层裙房
            box(ga, gs, gw, gd, mx + 4.0, topY, mainAng, wc, rc);                        // 主体
            if (H >= 27) {
              box(ga, gs, gw * 0.74, gd * 0.74, mx + H * 0.68, topY + 2.2, mainAng, wc, rc); // 退台
              box(ga, gs, gw * 0.40, gd * 0.40, topY + 2.2, topY + 5.0, mainAng, [0.54, 0.54, 0.54], [0.44, 0.44, 0.46]);
            } else if (H > 22) {
              box(ga, gs, gw * 0.42, gd * 0.42, topY, topY + 2.6, mainAng, [0.54, 0.54, 0.54], [0.44, 0.44, 0.46]);
            }
          } else {
            box(ga, gs, gw, gd, baseY, topY, mainAng, wc, rc);
          }
          builtRects.push([ga, gs, gw + 6, gd + 6]);
          built++;
        }
      }
    }
    if (!built) { sitesInfo.push({ name: site.name, built: 0 }); continue; }

    // ---- 2b) 街道道路带 (沿街区网格线铺 15m 宽沥青条带, 贴地抬 0.42m; 横/纵差 0.08m 防共面闪烁) ----
    {
      const EXT = half + 56, SEG = 16;
      const RW = 7.5;                        // 半路宽
      const n = Math.ceil((2 * EXT) / SEG);
      const seg = (2 * EXT) / n;
      const lines = [];
      for (let k = 0; k <= nb; k++) lines.push((k - nb * 0.5) * pitch);
      const strip = (ln, across, lift, q) => {
        for (let k = 0; k < n; k++) {
          const t0 = -EXT + k * seg, t1 = t0 + seg, tm = (t0 + t1) * 0.5;
          const hh = (across ? hAt(ln, tm) : hAt(tm, ln)) + lift;
          const a0 = across ? ln - RW : t0, a1 = across ? ln + RW : t1;
          const s0 = across ? t0 : ln - RW, s1 = across ? t1 : ln + RW;
          const cc = 0.285 + 0.035 * hash1(q * 7.3 + k * 3.1 + site.seed);
          const colr = [cc, cc + 0.006, cc + 0.012];
          const pm = dirAt(c, b, (a0 + a1) * 0.5, (s0 + s1) * 0.5);
          const v0 = pushV(a0, s0, hh, colr, pm.x, pm.y, pm.z, RU, RV);
          const v1 = pushV(a1, s0, hh, colr, pm.x, pm.y, pm.z, RU, RV);
          const v2 = pushV(a1, s1, hh, colr, pm.x, pm.y, pm.z, RU, RV);
          const v3 = pushV(a0, s1, hh, colr, pm.x, pm.y, pm.z, RU, RV);
          idx.push(v0, v1, v2, v0, v2, v3);
        }
      };
      for (let k = 0; k < lines.length; k++) strip(lines[k], false, 0.42, k * 2 + 1);
      for (let k = 0; k < lines.length; k++) strip(lines[k], true, 0.50, k * 2 + 2);
    }

    // ---- 2c) 街树 (细干 + 二十面体冠, 沿街网格/外圈分布, 避开建筑) ----
    let trees = 0;
    {
      const EXT2 = half + 62;
      const leafPal = warm
        ? (wet ? [[0.20, 0.33, 0.16], [0.24, 0.36, 0.17], [0.17, 0.29, 0.15]] : [[0.27, 0.35, 0.18], [0.31, 0.38, 0.20], [0.22, 0.31, 0.17]])
        : (wet ? [[0.19, 0.29, 0.18], [0.22, 0.31, 0.19], [0.16, 0.26, 0.16]] : [[0.24, 0.31, 0.20], [0.27, 0.33, 0.22], [0.20, 0.27, 0.18]]);
      const trunkC = warm ? [0.30, 0.24, 0.17] : [0.26, 0.21, 0.16];
      const ico = new THREE.IcosahedronGeometry(1, 0);
      const ip = ico.attributes.position.array, inr = ico.attributes.normal.array;
      const TR = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      const addTree = (aa, ss, sc, tint) => {
        const hh = hAt(aa, ss);
        if (hh < 2.5) return;
        const p0 = dirAt(c, b, aa, ss);
        const Cy = R + hh - 0.4;
        const ux = p0.x, uy = p0.y, uz = p0.z;
        const ex = b.ex, ez = b.ez, nx = b.nx, ny = b.ny, nz = b.nz;
        const put = (lx, ly, lz) => [
          ux * (Cy + ly) + ex * lx + nx * lz - ox,
          uy * (Cy + ly) + ny * lz - oy,
          uz * (Cy + ly) + ez * lx + nz * lz - oz,
        ];
        const pushVert = (p, nnx, nny, nnz, cc) => {
          const nl = 1 / Math.hypot(nnx, nny, nnz);
          pos.push(p[0], p[1], p[2]); nor.push(nnx * nl, nny * nl, nnz * nl);
          col.push(lin(cc[0]), lin(cc[1]), lin(cc[2])); uv.push(RU, RV);
          return nv++;
        };
        // 树干 (方柱 4 侧, 无顶盖)
        const tw = 0.16 * sc, th = 2.4 * sc;
        for (let k = 0; k < 4; k++) {
          const c0 = TR[k], c1 = TR[(k + 1) & 3];
          const s0x = ex * c0[0] * tw + nx * c0[1] * tw, s0z = ez * c0[0] * tw + nz * c0[1] * tw;
          const s1x = ex * c1[0] * tw + nx * c1[1] * tw, s1z = ez * c1[0] * tw + nz * c1[1] * tw;
          const sy = c0[1] + c1[1], sx = c0[0] + c1[0];
          const nnx = ex * sx + nx * sy, nny = ny * sy, nnz = ez * sx + nz * sy;
          const a0 = pushVert(put(s0x, 0, s0z), nnx, nny, nnz, trunkC);
          const a1 = pushVert(put(s1x, 0, s1z), nnx, nny, nnz, trunkC);
          const a2 = pushVert(put(s1x, th, s1z), nnx, nny, nnz, trunkC);
          const a3 = pushVert(put(s0x, th, s0z), nnx, nny, nnz, trunkC);
          idx.push(a0, a1, a2, a0, a2, a3);
        }
        // 树冠 (二十面体, 压扁 0.86)
        const cr = 1.75 * sc, cy = th + cr * 0.80;
        const lp = leafPal[Math.floor(tint * 3) % 3];
        const tc = 0.80 + 0.38 * tint;
        const base = nv;
        for (let k = 0; k < ip.length; k += 3) {
          const lx = ip[k] * cr * 1.05, ly = ip[k + 1] * cr * 0.86 + cy, lz = ip[k + 2] * cr * 1.05;
          pushVert(put(lx, ly, lz),
            ux * inr[k + 1] + ex * inr[k] + nx * inr[k + 2],
            uy * inr[k + 1] + ny * inr[k + 2],
            uz * inr[k + 1] + ez * inr[k] + nz * inr[k + 2],
            [lp[0] * tc, lp[1] * tc, lp[2] * tc]);
        }
        for (let k = 0; k < ip.length / 3; k++) idx.push(base + k);
        trees++;
      };
      const NT = 74;
      for (let k = 0; k < NT; k++) {
        const h1 = hash1(site.seed * 9.1 + k * 3.3), h2 = hash1(site.seed * 4.7 + k * 5.1);
        const h3 = hash1(site.seed * 2.3 + k * 7.7);
        let aa, ss;
        if (k % 2 === 0) {
          const line = (Math.floor(h3 * (nb + 1)) - nb * 0.5) * pitch + (h2 > 0.5 ? 10.5 : -10.5);
          if (k % 4 === 0) { aa = line; ss = (h1 * 2 - 1) * EXT2; } else { ss = line; aa = (h1 * 2 - 1) * EXT2; }
        } else { aa = (h1 * 2 - 1) * EXT2; ss = (h2 * 2 - 1) * EXT2; }
        const [la, ls] = rotOff(-mainAng, aa, ss);
        let hit = false;
        for (const rc2 of builtRects) { if (Math.abs(la - rc2[0]) < rc2[2] && Math.abs(ls - rc2[1]) < rc2[3]) { hit = true; break; } }
        if (hit) continue;
        addTree(aa, ss, 1.0 + h2 * 0.75, h3);
      }
    }
    if (trees) treeCount += trees;

    let shoreInfo = null;
    // ---- 3) 港口与小船 (靠海城市: 城市边缘找到岸边, 向海修栈桥, 泊 4-6 条小船) ----
    let boats = 0;
    if (site.coastal && best.sd > -4.0) {
      let shore = null;
      for (let k = 0; k < 16 && !shore; k++) {
        const ang = (k / 16) * Math.PI * 2 + 0.2;
        const dx = Math.cos(ang), dy = Math.sin(ang);
        let landEnd = -1;
        for (let d = site.r * 0.55; d < 6800; d += 24) {
          const hh = hAt(dx * d, dy * d);
          if (hh < 1.2) { landEnd = d; break; }
        }
        if (landEnd < 0) continue;
        let seaD = -1;
        for (let d = landEnd + 24; d < landEnd + 1200; d += 24) {
          if (hAt(dx * d, dy * d) < -1.5) { seaD = d; break; }
        }
        if (seaD > 0) shore = { dx, dy, landEnd, seaD };
      }
      if (shore) {
        shoreInfo = { landEnd: Math.round(shore.landEnd), seaD: Math.round(shore.seaD) };
        const { dx, dy, landEnd, seaD } = shore;
        const p0 = landEnd - 10, p1 = Math.min(landEnd + 190, seaD + 70);
        const pcA = dx * p0, pcS = dy * p0, pcB = dx * p1, pcS2 = dy * p1;
        const ma = (pcA + pcB) * 0.5, ms = (pcS + pcS2) * 0.5;
        box(ma, ms, (p1 - p0) * 0.5, 3.2, 2.0, 2.7, Math.atan2(dy, dx), [0.48, 0.42, 0.34], [0.38, 0.34, 0.28]);
        for (let k = 0; k < 6; k++) {
          const t = 0.25 + 0.125 * k;
          const side = (k & 1) ? 1 : -1;
          const off = 10 + hash1(site.seed + k * 9.3) * 6;
          const bx = (pcA + (pcB - pcA) * t) + (-dy) * side * off;
          const by = (pcS + (pcS2 - pcS) * t) + (dx) * side * off;
          if (hAt(bx, by) > -0.8) continue;
          const bAng = Math.atan2(dy, dx) + (side > 0 ? 0.1 : -0.1);
          const hullC = [[0.84, 0.83, 0.79], [0.58, 0.24, 0.18], [0.22, 0.34, 0.48], [0.30, 0.42, 0.34]][k % 4];
          box(bx, by, 5.2, 1.7, 0.05, 1.15, bAng, hullC, [0.62, 0.56, 0.46]);
          box(bx - dx * 1.2, by - dy * 1.2, 1.7, 1.25, 1.15, 2.5, bAng, [0.82, 0.80, 0.74], [0.46, 0.44, 0.42]);
          boats++;
        }
      }
    }

    // ---- 4) 网格打包 ----
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(idx);
    geo.computeBoundingSphere();
    if (geo.boundingSphere) geo.boundingSphere.radius += 90;
    if (!mat) {
      mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.DoubleSide, map: tex || null });
      mat.name = 'shanhai-city';
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'city:' + site.name;
    mesh.position.set(ox, oy, oz);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    group.add(mesh);
    cityCount++; bldCount += built; boatCount += boats;
    sitesInfo.push({ name: site.name, lat: +best.lat.toFixed(4), lon: +best.lon.toFixed(4), sd: +best.sd.toFixed(1), h0: Math.round(best.h0), built, boats, trees, shore: shoreInfo });
  }

  group.userData = { cities: cityCount, buildings: bldCount, boats: boatCount, trees: treeCount, sites: sitesInfo };
  return group;
}
