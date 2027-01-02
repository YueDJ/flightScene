/* ============================================================================
   worldgen.js — 云澜星 (AURELIA) 世界生成原型
   ----------------------------------------------------------------------------
   三层结构中的「生成层」：由一份固定世界配置 (骨架) + 种子 (程序化细节) 生成
   任意经纬度的地形高程、海陆、气候与地表配色。纯函数、无 three 依赖，可离线跑。

   骨架 (world/aurelia.world.json):
     continents : 脊线 spines (折线 + 每点半宽 km，沿脊平滑插值，smin 并集) + 离岛 islands
                  → 伸长/弯曲/分叉的大陆轮廓，再经三尺度域扭曲 + 多尺度海岸分形
     ranges     : 山脉折线 (大圆弧段) + 宽度 + 峰高 (+可选高原) → 脊状多重分形隆起
     rivers     : 折线控制点 → 自动细分并叠加曲流，河面高程由河源/河口地形自动推出
                  → 河谷下切 + 河道水体
     lakes      : 椭圆湖盆，水位由中心地形自动推出
   细节 (种子驱动): 域扭曲、海岸分形、丘陵、山脊、水深、温度、湿度、生物群系配色

   关于坐标: x=cos(lat)sin(lon), y=sin(lat), z=cos(lat)cos(lon)
   ========================================================================== */
import { clamp, lerp, smoothstep } from '../noise.js';

const DEG = Math.PI / 180;
const INF = 1e9;

/* ---------------- 3D 值噪声 (单位球面无极点/接缝问题) ---------------- */
function hash3(x, y, z, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(z, 1274126177) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) * (1 / 4294967296);
}
function vnoise3(x, y, z, seed) {
  const xi = Math.floor(x), yi = Math.floor(y), zi = Math.floor(z);
  const xf = x - xi, yf = y - yi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf), w = zf * zf * (3 - 2 * zf);
  const c000 = hash3(xi, yi, zi, seed), c100 = hash3(xi + 1, yi, zi, seed);
  const c010 = hash3(xi, yi + 1, zi, seed), c110 = hash3(xi + 1, yi + 1, zi, seed);
  const c001 = hash3(xi, yi, zi + 1, seed), c101 = hash3(xi + 1, yi, zi + 1, seed);
  const c011 = hash3(xi, yi + 1, zi + 1, seed), c111 = hash3(xi + 1, yi + 1, zi + 1, seed);
  const x00 = c000 + (c100 - c000) * u, x10 = c010 + (c110 - c010) * u;
  const x01 = c001 + (c101 - c001) * u, x11 = c011 + (c111 - c011) * u;
  const y0 = x00 + (x10 - x00) * v, y1 = x01 + (x11 - x01) * v;
  return y0 + (y1 - y0) * w;
}
function fbm3(x, y, z, oct, seed, gain = 0.5, lac = 2.03) {
  let a = 1, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    sum += a * vnoise3(x * f, y * f, z * f, seed + i * 101);
    norm += a; a *= gain; f *= lac;
  }
  return sum / norm;
}
function ridged3(x, y, z, oct, seed) {
  let a = 1, f = 1, sum = 0, norm = 0;
  for (let i = 0; i < oct; i++) {
    const n = 1 - Math.abs(vnoise3(x * f, y * f, z * f, seed + i * 131) * 2 - 1);
    sum += a * n * n; norm += a; a *= 0.5; f *= 2.07;
  }
  return sum / norm;
}

function smin(a, b, k) {
  const h = clamp(0.5 + 0.5 * (b - a) / k, 0, 1);
  return lerp(b, a, h) - k * h * (1 - h);
}
function dirOf(lat, lon) {
  const la = lat * DEG, lo = lon * DEG, cl = Math.cos(la);
  return { x: cl * Math.sin(lo), y: Math.sin(la), z: cl * Math.cos(lo) };
}
// 以 c 为天顶的切平面基: 东 E、北 N
function basisOf(x, y, z) {
  let ex = z, ez = -x;
  const el = Math.hypot(ex, ez);
  if (el < 1e-5) { ex = 1; ez = 0; } else { ex /= el; ez /= el; }
  return { ex, ey: 0, ez, nx: y * ez, ny: z * ex - x * ez, nz: -y * ex };
}
function lonLatOf(x, y, z) {
  return [Math.asin(clamp(y, -1, 1)) / DEG, Math.atan2(x, z) / DEG];
}

export function createWorld(config) {
  const R = config.radiusKm || 6371;
  const seed = (config.seed | 0) || 1;

  /* ---------------- 预处理: 大陆脊线 (spine: 折线 + 每点半宽 km, 半径沿脊平滑插值) + 离岛 ---------------- */
  const continents = config.continents.map((c) => {
    const spines = (c.spines || []).map((sp) => {
      const pts = sp.pts.map(([la, lo, r]) => { const d = dirOf(la, lo); return { x: d.x, y: d.y, z: d.z, r }; });
      const segs = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const A = pts[i], B = pts[i + 1];
        let nx = A.y * B.z - A.z * B.y, ny = A.z * B.x - A.x * B.z, nz = A.x * B.y - A.y * B.x;
        const nl = Math.hypot(nx, ny, nz);
        let ang = 0;
        if (nl >= 1e-9) {
          nx /= nl; ny /= nl; nz /= nl;
          ang = Math.acos(clamp(A.x * B.x + A.y * B.y + A.z * B.z, -1, 1));
          segs.push({ ax: A.x, ay: A.y, az: A.z, bx: B.x, by: B.y, bz: B.z, nx, ny, nz, ang, r0: A.r, r1: B.r });
        } else {
          // 几乎重合的两点: 当作单点圆
          segs.push({ ax: A.x, ay: A.y, az: A.z, bx: A.x, by: A.y, bz: A.z, nx: 1, ny: 0, nz: 0, ang: 0, r0: A.r, r1: B.r });
        }
      }
      if (pts.length === 1) segs.push({ ax: pts[0].x, ay: pts[0].y, az: pts[0].z, bx: pts[0].x, by: pts[0].y, bz: pts[0].z, nx: 1, ny: 0, nz: 0, ang: 0, r0: pts[0].r, r1: pts[0].r });
      // 包围帽: 中心方向 + 最大角距 + 最大半宽 → 快速剔除远处点
      let cx = 0, cy = 0, cz = 0, maxR = 0;
      for (const q of pts) { cx += q.x; cy += q.y; cz += q.z; if (q.r > maxR) maxR = q.r; }
      const cl = Math.hypot(cx, cy, cz) || 1; cx /= cl; cy /= cl; cz /= cl;
      let maxA = 0;
      for (const q of pts) { const a = Math.acos(clamp(cx * q.x + cy * q.y + cz * q.z, -1, 1)); if (a > maxA) maxA = a; }
      const bound = Math.min(Math.PI, maxA + (maxR + 600) / R);
      return { segs, cx, cy, cz, cosBound: Math.cos(bound) };
    });
    const islands = (c.islands || []).map((is) => { const d = dirOf(is.lat, is.lon); return { x: d.x, y: d.y, z: d.z, r: is.r }; });
    // 海湾/内海: 圆形凹切 (半径 km), 在脊线陆块上切出海湾、海峡、内海
    const bays = (c.bays || []).map((b) => { const d = dirOf(b.lat, b.lon); return { x: d.x, y: d.y, z: d.z, r: b.r }; });
    // 大陆包围帽
    let ccx = 0, ccy = 0, ccz = 0, cmaxA = 0, cmaxR = 0, cminDot = 1;
    for (const q of spines) { ccx += q.cx; ccy += q.cy; ccz += q.cz; }
    for (const o of islands) { ccx += o.x; ccy += o.y; ccz += o.z; }
    const ccl = Math.hypot(ccx, ccy, ccz) || 1; ccx /= ccl; ccy /= ccl; ccz /= ccl;
    for (const sp of spines) {
      // 用脊线所有控制点估计最大角距
      for (const sg of sp.segs) {
        const a1 = Math.acos(clamp(ccx * sg.ax + ccy * sg.ay + ccz * sg.az, -1, 1));
        const a2 = Math.acos(clamp(ccx * sg.bx + ccy * sg.by + ccz * sg.bz, -1, 1));
        if (a1 > cmaxA) cmaxA = a1; if (a2 > cmaxA) cmaxA = a2;
        if (sg.r0 > cmaxR) cmaxR = sg.r0; if (sg.r1 > cmaxR) cmaxR = sg.r1;
      }
    }
    for (const o of islands) {
      const a = Math.acos(clamp(ccx * o.x + ccy * o.y + ccz * o.z, -1, 1));
      if (a > cmaxA) cmaxA = a; if (o.r > cmaxR) cmaxR = o.r;
    }
    for (const o of bays) {
      const a = Math.acos(clamp(ccx * o.x + ccy * o.y + ccz * o.z, -1, 1));
      if (a > cmaxA) cmaxA = a; if (o.r > cmaxR) cmaxR = o.r;
    }
    const cBound = Math.min(Math.PI, cmaxA + (cmaxR + 700) / R);
    return { id: c.id, name: c.name, en: c.en, label: c.label || null, spines, islands, bays, cx: ccx, cy: ccy, cz: ccz, cosBound: Math.cos(cBound) };
  });

  /* ---------------- 预处理: 山脉折线 ---------------- */
  const ranges = config.ranges.map((rg, ri) => {
    const pts = rg.pts.map(([lat, lon]) => dirOf(lat, lon));
    let cx = 0, cy = 0, cz = 0;
    for (const p of pts) { cx += p.x; cy += p.y; cz += p.z; }
    const cl = Math.hypot(cx, cy, cz) || 1; cx /= cl; cy /= cl; cz /= cl;
    const segs = [];
    let maxAng = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const A = pts[i], B = pts[i + 1];
      let nx = A.y * B.z - A.z * B.y, ny = A.z * B.x - A.x * B.z, nz = A.x * B.y - A.y * B.x;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-9) continue;
      nx /= nl; ny /= nl; nz /= nl;
      const ang = Math.acos(clamp(A.x * B.x + A.y * B.y + A.z * B.z, -1, 1));
      segs.push({ ax: A.x, ay: A.y, az: A.z, bx: B.x, by: B.y, bz: B.z, nx, ny, nz, ang });
    }
    for (const p of pts) {
      const a = Math.acos(clamp(cx * p.x + cy * p.y + cz * p.z, -1, 1));
      if (a > maxAng) maxAng = a;
    }
    const reach = Math.max(rg.width * 3.0, rg.plateauW || 0);
    const bound = Math.min(Math.PI * 0.65, maxAng + (reach + 400) / R);
    return {
      id: rg.id, name: rg.name, seed: seed + 5000 + ri * 97, so: ((ri * 37) % 23) * 0.37,
      width: rg.width, peak: rg.peak, plateau: rg.plateau || 0, plateauW: rg.plateauW || 0, jag: rg.jag || 0,
      segs, cx, cy, cz, cosBound: Math.cos(bound),
    };
  });

  /* ---------------- 预处理: 奇观地貌 (M29) — 擎天石林 / 火山口 / 大峡谷 ---------------- */
  // 三类"非地球尺度"的地貌奇观, 由 config.wonders 配置驱动:
  //   spires: 半径 r 的区域内 黄金角螺旋散布 n 根陡壁石柱 (底半径≈0.09..0.15r, 高 0.42..1.0h) + 台座
  //   caldera: 外坡半径 1.2r 的火山锥 + 火口缘隆起 (0.33r) + 内部塌陷碗 (湖由 lakes 单独定义)
  //   canyon: 沿 pts 折线的阶梯状深谷 (6 级台阶 + 蜿蜒摆动), 红岩分层染色
  const wonders = (config.wonders || []).map((wd, wi) => {
    const ws = seed + 7100 + wi * 137 + ((wd.seed || 0) | 0) * 17;
    if (wd.type === 'canyon') {
      const pts = wd.pts.map(([la, lo]) => dirOf(la, lo));
      let cx = 0, cy = 0, cz = 0, maxAng = 0;
      for (const p of pts) { cx += p.x; cy += p.y; cz += p.z; }
      const cl = Math.hypot(cx, cy, cz) || 1; cx /= cl; cy /= cl; cz /= cl;
      const segs = [];
      for (let i = 0; i < pts.length - 1; i++) {
        const A = pts[i], B = pts[i + 1];
        let nx = A.y * B.z - A.z * B.y, ny = A.z * B.x - A.x * B.z, nz = A.x * B.y - A.y * B.x;
        const nl = Math.hypot(nx, ny, nz); if (nl < 1e-9) continue;
        nx /= nl; ny /= nl; nz /= nl;
        const ang = Math.acos(clamp(A.x * B.x + A.y * B.y + A.z * B.z, -1, 1));
        segs.push({ ax: A.x, ay: A.y, az: A.z, bx: B.x, by: B.y, bz: B.z, nx, ny, nz, ang });
      }
      for (const p of pts) { const a = Math.acos(clamp(cx * p.x + cy * p.y + cz * p.z, -1, 1)); if (a > maxAng) maxAng = a; }
      const width = wd.width || 1600;
      return { type: 'canyon', id: wd.id, name: wd.name, seed: ws, cx, cy, cz, segs, depth: wd.depth || 520, width,
        rock: wd.rock || [0.66, 0.36, 0.22], cosBound: Math.cos(Math.min(Math.PI, maxAng + (width * 1.45) / R)) };
    }
    const c = dirOf(wd.lat, wd.lon);
    const r = wd.r || 3600;
    const w = { type: wd.type, id: wd.id, name: wd.name, seed: ws, cx: c.x, cy: c.y, cz: c.z, r, h: wd.h || 600, rock: wd.rock || null };
    const bs = basisOf(c.x, c.y, c.z);
    w.ex = bs.ex; w.ez = bs.ez; w.nx = bs.nx; w.ny = bs.ny; w.nz = bs.nz;
    if (wd.type === 'spires') {
      const n = wd.n || 20;
      w.cols = [];
      for (let k = 0; k < n; k++) {
        // 黄金角螺旋 + 抖动 → 石柱疏密有致、成群成簇
        const f = (k + 0.35) / n;
        const rr = Math.sqrt(f) * r * 0.86 + (hash3(k * 1.7 + 1.3, 0.4, 2.1, ws) - 0.5) * r * 0.12;
        const ang = k * 2.39996 + hash3(k * 3.1, 1.7, 0.3, ws) * 0.9;
        const dx = Math.cos(ang) * rr, dz = Math.sin(ang) * rr;
        let x = c.x + (bs.ex * dx + bs.nx * dz) / R, y = c.y + (bs.ny * dz) / R, z = c.z + (bs.ez * dx + bs.nz * dz) / R;
        const l = 1 / Math.hypot(x, y, z); x *= l; y *= l; z *= l;
        // M41 写实石峰: 更瘦高 (r0 0.040-0.092 r, 高 0.36-1.02 h) + 每柱局部切向基/随机种子 (角向轮廓用)
        const r0 = r * (0.040 + 0.052 * hash3(k * 5.3, 2.9, 7.1, ws));
        const H = w.h * (0.36 + 0.66 * Math.pow(hash3(k * 7.7, 4.1, 1.9, ws), 1.1));
        const cb = basisOf(x, y, z);
        w.cols.push({ x, y, z, r0, H, ex: cb.ex, ez: cb.ez, nx: cb.nx, ny: cb.ny, nz: cb.nz,
          s1: hash3(k * 11.3, 3.7, 9.1, ws), s2: hash3(k * 13.7, 5.9, 2.3, ws), s3: hash3(k * 17.1, 7.3, 4.9, ws),
          peak: 0.10 + 0.62 * hash3(k * 4.1, 6.3, 2.7, ws) });
      }
      w.cosBound = Math.cos((r + 900) / R);
    } else if (wd.type === 'peaks') {
      // 角峰群 (马特洪峰式尖雪峰): 黄金角排布 n 座, 底半径 r0=r*(0.30..0.50), 高 H=h*(0.55..1.0)
      const n = wd.n || 5;
      w.cols = [];
      for (let k = 0; k < n; k++) {
        const f = (k + 0.4) / n;
        const rr = Math.sqrt(f) * r * 0.82 + (hash3(k * 1.7 + 1.3, 0.4, 2.1, ws) - 0.5) * r * 0.16;
        const ang = k * 2.39996 + hash3(k * 3.1, 1.7, 0.3, ws) * 0.9;
        const dx = Math.cos(ang) * rr, dz = Math.sin(ang) * rr;
        let x = c.x + (bs.ex * dx + bs.nx * dz) / R, y = c.y + (bs.ny * dz) / R, z = c.z + (bs.ez * dx + bs.nz * dz) / R;
        const l = 1 / Math.hypot(x, y, z); x *= l; y *= l; z *= l;
        const r0 = r * (0.30 + 0.20 * hash3(k * 5.3, 2.9, 7.1, ws));
        const H = w.h * (0.58 + 0.42 * Math.pow(hash3(k * 7.7, 4.1, 1.9, ws), 0.9));
        w.cols.push({ x, y, z, r0, H, sp: hash3(k * 2.3, 8.7, 3.3, ws) });
      }
      w.cosBound = Math.cos((r * 1.3 + 500) / R);
    } else if (wd.type === 'saltflat') {
      w.h0 = wd.h0 || 0;
      w.cosBound = Math.cos((r * 1.2 + 200) / R);
    } else {
      w.cosBound = Math.cos((r * 1.24 + 300) / R);
    }
    return w;
  });

  /* ---------------- 预处理: 河流折线 (细分 + 曲流) ---------------- */
  function riverPath(rawPts, rv, ri) {
    const pts = rawPts.map(([lat, lon]) => dirOf(lat, lon));
    const segAng = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const A = pts[i], B = pts[i + 1];
      segAng.push(Math.acos(clamp(A.x * B.x + A.y * B.y + A.z * B.z, -1, 1)));
    }
    let rawTotal = 0;
    for (const a of segAng) rawTotal += a * R;
    const stepKm = clamp(rawTotal / 170, 7, 22);   // M15: 更密采样以表达 4-10km 级曲流 (原来 30-80km 步距把河流拉成直线)
    const amp = clamp((rv.valley1 || 12) * 0.55, 2.2, 24);
    const lam = clamp((rv.valley1 || 12) * 7.5, 28, 260);
    const path = [];
    let base = 0;
    for (let i = 0; i < pts.length - 1; i++) {
      const A = pts[i], B = pts[i + 1];
      const ang = segAng[i];
      if (ang < 1e-7) continue;
      const s = Math.sin(ang);
      const n = Math.max(2, Math.ceil(ang * R / stepKm));
      for (let k = 0; k < n; k++) {
        const t = k / n;
        let x = (Math.sin((1 - t) * ang) * A.x + Math.sin(t * ang) * B.x) / s;
        let y = (Math.sin((1 - t) * ang) * A.y + Math.sin(t * ang) * B.y) / s;
        let z = (Math.sin((1 - t) * ang) * A.z + Math.sin(t * ang) * B.z) / s;
        const l = Math.hypot(x, y, z); x /= l; y /= l; z /= l;
        const d = base + t * ang * R;
        // 切向 (slerp 有限差分)
        const t2 = Math.min(1, t + 0.002);
        let x2 = (Math.sin((1 - t2) * ang) * A.x + Math.sin(t2 * ang) * B.x) / s;
        let y2 = (Math.sin((1 - t2) * ang) * A.y + Math.sin(t2 * ang) * B.y) / s;
        let z2 = (Math.sin((1 - t2) * ang) * A.z + Math.sin(t2 * ang) * B.z) / s;
        let tx = x2 - x, ty = y2 - y, tz = z2 - z;
        const dt = tx * x + ty * y + tz * z; tx -= dt * x; ty -= dt * y; tz -= dt * z;
        const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
        // 法向 (右手: perp = p × T)
        const px = y * tz - z * ty, py = z * tx - x * tz, pz = x * ty - y * tx;
        const taper = smoothstep(0, 0.07, d / rawTotal) * smoothstep(1, 0.93, d / rawTotal);
        // 大尺度摆幅 + 米级支曲 (波长 ~9km / ~4km, 幅度随河宽)
        const amp2 = clamp((rv.width1 || 1) * 0.55, 0.22, 1.5);
        const m2 = (vnoise3(d / 9.5 + ri * 5.7, 2.3, 6.1, seed + 941) - 0.5) * 2
          + (vnoise3(d / 4.1 + ri * 2.9, 8.3, 1.7, seed + 947) - 0.5) * 0.9;
        const off = ((vnoise3(d / lam + ri * 7.3, 0.37, 0.71, seed + 911) - 0.5) * 2
          + (vnoise3(d / (lam * 0.38) + ri * 3.1, 5.3, 2.1, seed + 937) - 0.5) * 0.7) * amp * taper
          + m2 * amp2 * taper;
        const oa = off / R;
        x = x + px * oa; y = y + py * oa; z = z + pz * oa;
        const l2 = Math.hypot(x, y, z); x /= l2; y /= l2; z /= l2;
        path.push({ x, y, z, d });
      }
      base += ang * R;
    }
    const last = pts[pts.length - 1];
    path.push({ x: last.x, y: last.y, z: last.z, d: rawTotal });
    return path;
  }

  const rivers = config.rivers.map((rv, ri) => {
    const path = riverPath(rv.pts, rv, ri);
    let cx = 0, cy = 0, cz = 0;
    for (const p of path) { cx += p.x; cy += p.y; cz += p.z; }
    const cl = Math.hypot(cx, cy, cz) || 1; cx /= cl; cy /= cl; cz /= cl;
    const segs = [];
    let total = 0, maxAng = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const A = path[i], B = path[i + 1];
      let nx = A.y * B.z - A.z * B.y, ny = A.z * B.x - A.x * B.z, nz = A.x * B.y - A.y * B.x;
      const nl = Math.hypot(nx, ny, nz);
      if (nl < 1e-9) continue;
      nx /= nl; ny /= nl; nz /= nl;
      const ang = Math.acos(clamp(A.x * B.x + A.y * B.y + A.z * B.z, -1, 1));
      const len = ang * R;
      segs.push({ ax: A.x, ay: A.y, az: A.z, bx: B.x, by: B.y, bz: B.z, nx, ny, nz, ang, len, cum: total });
      total += len;
    }
    for (const p of path) {
      const a = Math.acos(clamp(cx * p.x + cy * p.y + cz * p.z, -1, 1));
      if (a > maxAng) maxAng = a;
    }
    const bound = Math.min(Math.PI * 0.65, maxAng + (rv.valley1 * 1.6 + 400) / R);
    return {
      id: rv.id, name: rv.name, pts: rv.pts, path, segs, total, cx, cy, cz, cosBound: Math.cos(bound),
      // 逐段快速剔除阈值: 点到大圆的垂直距离 > 最大谷宽 + 余量 时该段不可能影响结果 (跳过 3 次反三角, 采样提速 ~40%)
      sinMax: Math.sin(Math.min(1.4, (Math.max(rv.valley0, rv.valley1) + 80) / R)),
      width0: rv.width0, width1: rv.width1, valley0: rv.valley0, valley1: rv.valley1,
      into: rv.into || null, levelDone: false,
      srcLevel: 0, mouthLevel: 0, srcPos: path[0], mouthPos: path[path.length - 1],
    };
  });

  /* ---------------- 预处理: 湖泊 ---------------- */
  const lakes = config.lakes.map((lk) => {
    const d = dirOf(lk.lat, lk.lon), tb = basisOf(d.x, d.y, d.z), rot = (lk.rot || 0) * DEG;
    return {
      id: lk.id, name: lk.name, lat: lk.lat, lon: lk.lon,
      cx: d.x, cy: d.y, cz: d.z, ex: tb.ex, ey: tb.ey, ez: tb.ez, nx: tb.nx, ny: tb.ny, nz: tb.nz,
      a: lk.rx, b: lk.ry, cr: Math.cos(rot), sr: Math.sin(rot), depth: lk.depth || 40, level: 0,
    };
  });

  /* ---------------- 基础场: 海陆 ---------------- */
  const _q = { x: 0, y: 0, z: 0 };
  const _q2 = { x: 0, y: 0, z: 0 };

  function warpPoint(px, py, pz, k, out) {
    // 三尺度域扭曲: 大尺度板块扭曲 + 中尺度海岸弯曲 + 细尺度锯齿
    let wx = vnoise3(px * 2.1 + 3.1, py * 2.1 + 7.7, pz * 2.1 + 1.3, seed + 101) - 0.5;
    let wy = vnoise3(px * 2.1 + 9.2, py * 2.1 + 2.4, pz * 2.1 + 5.8, seed + 102) - 0.5;
    let wz = vnoise3(px * 2.1 + 4.6, py * 2.1 + 8.3, pz * 2.1 + 9.1, seed + 103) - 0.5;
    wx += (vnoise3(px * 6.6 + 1.7, py * 6.6 + 4.4, pz * 6.6 + 6.2, seed + 111) - 0.5) * 0.62;
    wy += (vnoise3(px * 6.6 + 7.3, py * 6.6 + 0.9, pz * 6.6 + 3.6, seed + 112) - 0.5) * 0.62;
    wz += (vnoise3(px * 6.6 + 2.9, py * 6.6 + 6.1, pz * 6.6 + 8.7, seed + 113) - 0.5) * 0.62;
    wx += (vnoise3(px * 17.0 + 5.3, py * 17.0 + 1.8, pz * 17.0 + 2.4, seed + 121) - 0.5) * 0.34;
    wy += (vnoise3(px * 17.0 + 8.1, py * 17.0 + 3.3, pz * 17.0 + 7.2, seed + 122) - 0.5) * 0.34;
    wz += (vnoise3(px * 17.0 + 2.5, py * 17.0 + 9.6, pz * 17.0 + 4.9, seed + 123) - 0.5) * 0.34;
    const a = 0.023 * k;
    const qx = px + wx * 2 * a, qy = py + wy * 2 * a, qz = pz + wz * 2 * a;
    const l = 1 / Math.hypot(qx, qy, qz);
    out.x = qx * l; out.y = qy * l; out.z = qz * l;
  }

  // 点到脊线的有符号距离 (km): 到弧段的球面距离 - 该处半宽
  function spineDist(sp, px, py, pz) {
    let best = INF;
    const segs = sp.segs;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      if (s.ang < 1e-9) {
        const d = Math.acos(clamp(px * s.ax + py * s.ay + pz * s.az, -1, 1)) * R - s.r0;
        if (d < best) best = d;
        continue;
      }
      const pn = px * s.nx + py * s.ny + pz * s.nz;
      let q0x = px - s.nx * pn, q0y = py - s.ny * pn, q0z = pz - s.nz * pn;
      const ql = Math.hypot(q0x, q0y, q0z);
      let d, t;
      if (ql < 1e-9) { d = INF; t = 0; }
      else {
        q0x /= ql; q0y /= ql; q0z /= ql;
        const dA = Math.acos(clamp(q0x * s.ax + q0y * s.ay + q0z * s.az, -1, 1));
        const dB = Math.acos(clamp(q0x * s.bx + q0y * s.by + q0z * s.bz, -1, 1));
        if (dA + dB <= s.ang + 1e-4) { d = Math.asin(clamp(Math.abs(pn), 0, 1)) * R; t = dA / s.ang; }
        else {
          const eA = Math.acos(clamp(px * s.ax + py * s.ay + pz * s.az, -1, 1));
          const eB = Math.acos(clamp(px * s.bx + py * s.by + pz * s.bz, -1, 1));
          if (eA <= eB) { d = eA * R; t = 0; } else { d = eB * R; t = 1; }
        }
      }
      if (d < INF) {
        const ts = t * t * (3 - 2 * t);
        const sd = d - (s.r0 + (s.r1 - s.r0) * ts);
        if (sd < best) best = sd;
      }
    }
    return best;
  }

  function continentSD(qx, qy, qz) {
    let best = INF;
    for (let ci = 0; ci < continents.length; ci++) {
      const c = continents[ci];
      if (qx * c.cx + qy * c.cy + qz * c.cz < c.cosBound) continue;
      let sd = INF;
      const sp = c.spines;
      for (let i = 0; i < sp.length; i++) {
        const o = sp[i];
        if (qx * o.cx + qy * o.cy + qz * o.cz < o.cosBound) continue;
        const d = spineDist(o, qx, qy, qz);
        sd = sd === INF ? d : smin(sd, d, 210);
      }
      const is = c.islands;
      if (is.length) {
        let isd = INF;
        for (let i = 0; i < is.length; i++) {
          const o = is[i];
          const d = Math.acos(clamp(qx * o.x + qy * o.y + qz * o.z, -1, 1)) * R - o.r;
          if (d < isd) isd = d;
        }
        sd = sd === INF ? isd : smin(sd, isd, 60);
      }
      // 海湾/内海凹切: 把圆内的陆地挖成水面 (sd = max(sd, r - dist))
      const by = c.bays;
      if (by.length) {
        for (let i = 0; i < by.length; i++) {
          const o = by[i];
          const d = o.r - Math.acos(clamp(qx * o.x + qy * o.y + qz * o.z, -1, 1)) * R;
          if (d > sd) sd = d;
        }
      }
      if (sd < best) best = sd;
    }
    return best;
  }

  // 有符号海岸距离 (km): 陆地为负, 海洋为正。多尺度海岸分形制造半岛、海湾、峡湾、近岸岛屿
  function landSD(qx, qy, qz, fast) {
    const sd0 = continentSD(qx, qy, qz);
    if (sd0 > 1900) return sd0;
    let sd = sd0 + (fbm3(qx * 1.9 + 5.1, qy * 1.9 + 1.7, qz * 1.9 + 9.4, fast ? 2 : 4, seed + 201) - 0.5) * 520;
    if (fast) {
      // 粗海陆掩码也带上中尺度海岸噪声, 与精细海岸大致吻合
      sd += (fbm3(qx * 21.0 + 3.6, qy * 21.0 + 8.2, qz * 21.0 + 1.4, 2, seed + 231) - 0.5) * 220;
      return sd;
    }
    {
      sd += (fbm3(qx * 5.4 + 2.2, qy * 5.4 + 4.1, qz * 5.4 + 6.3, 3, seed + 207) - 0.5) * 250;
      sd += (fbm3(qx * 14.0 + 8.2, qy * 14.0 + 3.1, qz * 14.0 + 5.6, 3, seed + 211) - 0.5) * 105;
      // 峡湾/海湾刻蚀: 脊状噪声的谷线切进陆地 (中高纬更明显)
      const latK = Math.abs(Math.asin(clamp(qy, -1, 1))) * 57.29578;
      const fj = 0.45 + 0.55 * smoothstep(32, 58, latK);
      const rid = ridged3(qx * 8.5 + 1.9, qy * 8.5 + 6.4, qz * 8.5 + 3.2, 3, seed + 223);
      sd += (rid - 0.42) * 150 * fj;
      // 细尺度海岸起伏: 半岛、岬角、海湾、泻湖与近岸小岛 (波长 ~300/136/62 km)
      sd += (fbm3(qx * 21.0 + 3.6, qy * 21.0 + 8.2, qz * 21.0 + 1.4, 3, seed + 231) - 0.5) * 220;
      sd += (fbm3(qx * 47.0 + 6.8, qy * 47.0 + 2.9, qz * 47.0 + 4.7, 3, seed + 233) - 0.5) * 108;
      sd += (fbm3(qx * 103.0 + 1.2, qy * 103.0 + 5.5, qz * 103.0 + 9.3, 3, seed + 239) - 0.5) * 46;
      // 岬角锯齿: 脊状噪声谷线把局部海岸切出小海湾
      const rid2 = ridged3(qx * 29.0 + 4.4, qy * 29.0 + 7.7, qz * 29.0 + 2.1, 3, seed + 241);
      sd += (rid2 - 0.46) * 64;
    }
    return sd;
  }

  /* ---------------- 山脉隆起 ---------------- */
  function rangeUplift(px, py, pz, qx, qy, qz) {
    let up = 0;
    for (let ri = 0; ri < ranges.length; ri++) {
      const rg = ranges[ri];
      if (px * rg.cx + py * rg.cy + pz * rg.cz < rg.cosBound) continue;
      let best = INF;
      const segs = rg.segs;
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        const pn = px * s.nx + py * s.ny + pz * s.nz;
        let q0x = px - s.nx * pn, q0y = py - s.ny * pn, q0z = pz - s.nz * pn;
        const ql = Math.hypot(q0x, q0y, q0z);
        let d;
        if (ql < 1e-9) d = INF;
        else {
          q0x /= ql; q0y /= ql; q0z /= ql;
          const dA = Math.acos(clamp(q0x * s.ax + q0y * s.ay + q0z * s.az, -1, 1));
          const dB = Math.acos(clamp(q0x * s.bx + q0y * s.by + q0z * s.bz, -1, 1));
          if (dA + dB <= s.ang + 1e-4) d = Math.asin(clamp(Math.abs(pn), 0, 1)) * R;
          else {
            const eA = Math.acos(clamp(px * s.ax + py * s.ay + pz * s.az, -1, 1));
            const eB = Math.acos(clamp(px * s.bx + py * s.by + pz * s.bz, -1, 1));
            d = (eA < eB ? eA : eB) * R;
          }
        }
        if (d < best) best = d;
      }
      const W = rg.width, foot = W * 3.0;
      const reach = Math.max(foot, rg.plateauW || 0);
      if (best > reach) continue;
      const so = rg.so;
      // 大尺度山脊 + 细脊 + M6 岩脊 (15 km 波长, 让山体在 1,000 m 高度看有嶙峋棱线)
      const r1 = ridged3(qx * 54 + 1.3 + so, qy * 54 + 5.7, qz * 54 + 2.9, 4, rg.seed + 7);
      const r2 = ridged3(qx * 170 + 2.4 + so, qy * 170 + 8.1, qz * 170 + 4.6, 3, rg.seed + 17);
      const r3 = ridged3(qx * 430 + 5.1 + so, qy * 430 + 3.3, qz * 430 + 7.9, 2, rg.seed + 23);
      // M41 中高频岩脊 (约 19 km / 6 km 波长): 山体不再是平滑大包, 山脊线有嶙峋起伏与侧沟
      const r4 = ridged3(qx * 2100 + 3.1 + so * 2.1, qy * 2100 + 7.7, qz * 2100 + 1.3, 3, rg.seed + 61);
      const r5 = ridged3(qx * 6400 + 4.3, qy * 6400 + 2.1 + so, qz * 6400 + 6.6, 2, rg.seed + 67);
      const ridge = r1 * 0.60 + r2 * 0.25 + r3 * 0.15;
      // 山口/鞍部起伏
      const passN = 0.56 + 0.66 * (fbm3(qx * 4.6 + so + 0.3, qy * 4.6 + 1.1, qz * 4.6 + 7.3, 3, rg.seed + 3) - 0.18);
      const core = Math.exp(-(best * best) / (W * W));
      const broad = 1 - smoothstep(W * 0.55, foot, best);
      const spine = Math.pow(core, 0.85) * (0.34 + 0.66 * ridge);
      let add = rg.peak * passN * (0.15 * broad + 0.85 * spine);
      add *= (0.78 + 0.36 * r4) * (0.90 + 0.20 * r5);   // M41 岩脊粗粝化
      // M7 锯齿脊: 沿脊线 ~7 km 波长的 ridged 调制, 在远山天际线上切出峰与鞍部 (仅新远山 range 开启)
      if (rg.jag) {
        const jn = ridged3(qx * 900 + so * 2.3 + 1.7, qy * 900 + 4.4 + so, qz * 900 + 8.3, 2, rg.seed + 53);
        add *= (1 - rg.jag) + rg.jag * jn;
      }
      up += add;
      if (rg.plateau) {
        const pw = rg.plateauW || W * 3;
        const pn = (fbm3(qx * 8.3 + 9.1, qy * 8.3 + 2.7, qz * 8.3 + 4.2, 2, rg.seed + 29) - 0.5) * pw * 0.32;
        const plat = 1 - smoothstep(pw * 0.52, pw, best + pn);
        up += rg.plateau * plat;
      }
    }
    return up;
  }

  /* ---------------- 奇观地貌: 高程贡献 + 配色 (M29) ---------------- */
  // 峡谷到折线的最近距离 (含蜿蜒摆动 → 崖壁进退有致)
  function canyonDist(w, px, py, pz) {
    let best = INF;
    const segs = w.segs;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const pn = px * s.nx + py * s.ny + pz * s.nz;
      if (Math.abs(pn) * R > w.width * 2.4) continue;
      let q0x = px - s.nx * pn, q0y = py - s.ny * pn, q0z = pz - s.nz * pn;
      const ql = Math.hypot(q0x, q0y, q0z);
      let d;
      if (ql < 1e-9) d = INF;
      else {
        q0x /= ql; q0y /= ql; q0z /= ql;
        const dA = Math.acos(clamp(q0x * s.ax + q0y * s.ay + q0z * s.az, -1, 1));
        const dB = Math.acos(clamp(q0x * s.bx + q0y * s.by + q0z * s.bz, -1, 1));
        if (dA + dB <= s.ang + 1e-4) d = Math.asin(clamp(Math.abs(pn), 0, 1)) * R;
        else {
          const eA = Math.acos(clamp(px * s.ax + py * s.ay + pz * s.az, -1, 1));
          const eB = Math.acos(clamp(px * s.bx + py * s.by + pz * s.bz, -1, 1));
          d = (eA < eB ? eA : eB) * R;
        }
      }
      if (d < best) best = d;
    }
    if (best > w.width * 2.4) return best;
    const wob = ((fbm3(px * 1600 + 3.3, py * 1600 + 7.1, pz * 1600 + 1.9, 2, w.seed + 5) - 0.5) + 0.35 * (fbm3(px * 6500 + 1.1, py * 6500 + 5.3, pz * 6500 + 8.7, 2, w.seed + 15) - 0.5)) * w.width * 0.30;
    return best + wob;
  }

  function wonderUplift(px, py, pz, qx, qy, qz) {
    let add = 0;
    for (let wi = 0; wi < wonders.length; wi++) {
      const w = wonders[wi];
      if (px * w.cx + py * w.cy + pz * w.cz < w.cosBound) continue;
      if (w.type === 'spires') {
        // M41 写实喀斯特石峰 (张家界/下龙湾式): 角向多瓣轮廓 + 近垂直崖壁 (u 0.70→0.94 落崖) + 顶部参差 + 底部碎石裙
        for (let k = 0; k < w.cols.length; k++) {
          const c = w.cols[k];
          const dot = px * c.x + py * c.y + pz * c.z;
          const e = 2 * (1 - dot) * R * R;
          const rmax = c.r0 * 2.4;
          if (e > rmax * rmax) continue;
          const d = Math.sqrt(Math.max(0, e));
          const ang = Math.atan2(qx * c.nx + qy * c.ny + qz * c.nz, qx * c.ex + qz * c.ez);
          const ca = Math.cos(ang), sa = Math.sin(ang);
          // 角向轮廓: 低频多瓣 (±15%) + 中频凹口 (柱与柱之间的沟)
          const lobe = fbm3(ca * 1.25 + c.s1 * 9.1, sa * 1.25 + c.s2 * 7.3, c.s3 * 5.7, 3, w.seed + 71);
          const notch = fbm3(ca * 3.4 + c.s2 * 5.1, sa * 3.4 + c.s1 * 3.7, 1.7, 2, w.seed + 73);
          const rf = c.r0 * (0.66 + 0.66 * lobe + 0.26 * (notch - 0.5));
          if (rf < c.r0 * 0.32) continue;
          const u = d / rf;
          if (u > 1.78) continue;
          // 峰顶线参差 (角向): 有的地方高耸成尖, 有的地方鞍下去
          const topN = fbm3(ca * 1.9 + c.s3 * 7.7, sa * 1.9 + c.s1 * 4.3, c.s2 * 3.1, 2, w.seed + 77);
          const topH = c.H * (0.76 + 0.36 * topN);
          const cliff = 1 - smoothstep(0.70, 0.94, u);                       // 陡崖: u 0.70→0.94 之间速降
          const crown = 0.90 + 0.14 * (1 - smoothstep(0.0, 0.72, u));        // 顶部微拱
          const skirt = 0.20 * Math.pow(1 - smoothstep(0.60, 1.74, u), 1.5);// 底部碎石裙 (约 18° 缓坡)
          const hi = topH * cliff * crown + c.H * skirt;
          if (hi > add) add = hi;
        }
        // M41 峰林基座: 整片区域缓起成森林低丘群 (外缘 1.45r 渐隐) → 石峰从林海山丘中拔起, 不再孤零零插在平地上
        {
          const dc = Math.acos(clamp(px * w.cx + py * w.cy + pz * w.cz, -1, 1)) * R;
          if (dc < w.r * 1.5) {
            const bn = fbm3(qx * 900 + 3.3, qy * 900 + 1.7, qz * 900 + 5.1, 2, w.seed + 91);
            const bn2 = fbm3(qx * 2600 + 1.3, qy * 2600 + 6.7, qz * 2600 + 4.1, 2, w.seed + 93);
            add += w.h * 0.32 * (1 - smoothstep(w.r * 0.55, w.r * 1.45, dc)) * (0.45 + 0.60 * bn + 0.25 * (bn2 - 0.5));
          }
        }
      } else if (w.type === 'peaks') {
        // 角峰/刃脊: 尖锥剖面 × ridged 刃脊噪声 → 马特洪峰式尖峰
        for (let k = 0; k < w.cols.length; k++) {
          const c = w.cols[k];
          const dot = px * c.x + py * c.y + pz * c.z;
          const e = 2 * (1 - dot) * R * R;
          const rmax = c.r0 * 1.5;
          if (e > rmax * rmax) continue;
          const d = Math.sqrt(Math.max(0, e));
          const an = fbm3(qx * 5200 + k * 3.1, qy * 5200 + 1.7, qz * 5200 + 5.3, 3, w.seed + k * 7) - 0.5;
          const rr = c.r0 * (1 + 0.50 * an);
          if (d >= rr) continue;
          const t = 1 - d / rr;
          const rid1 = ridged3(qx * 26000 + k * 3.7, qy * 26000 + 1.3, qz * 26000 + 5.9, 3, w.seed + k * 11);
          const rid2 = ridged3(qx * 70000 + k * 7.1, qy * 70000 + 3.3, qz * 70000 + 2.7, 2, w.seed + k * 13);
          const ridge = rid1 * 0.62 + rid2 * 0.38;
          const hh = c.H * Math.pow(t, 1.28) * (0.60 + 0.58 * ridge);
          if (hh > add) add = hh;
        }
      } else if (w.type === 'caldera') {
        // 地热彩池 (黄石大棱镜式): 低缓硅华台地 + 中央平如镜面的多色温泉池 (不做火山锥)
        const dot = px * w.cx + py * w.cy + pz * w.cz;
        const d = Math.sqrt(Math.max(0, 2 * (1 - dot))) * R;
        const Rr = w.r, u = d / Rr;
        if (u < 1.30) {
          const sn = vnoise3(px * 14000 + 1.7, py * 14000 + 4.1, pz * 14000 + 2.9, w.seed + 3) - 0.5;
          const uu = u + sn * 0.070;                                  // 池缘/台缘不规则
          const pad = w.h * (1 - smoothstep(0.68, 1.06, uu));          // 硅华台地缓坡升起
          const edge = smoothstep(0.345, 0.395, uu);                   // 1=池外, 0=池内
          let hh = pad - 5.0 * (1 - edge) + sn * 1.2 * (1 - edge) * 0; // 池面低 5 m, 水平如镜
          // 外圈硅华阶地: 两道很浅的台阶
          hh += 2.2 * (smoothstep(0.47, 0.50, uu) - smoothstep(0.60, 0.63, uu));
          if (hh > add) add = hh;
        }
      } else if (w.type === 'canyon') {
        const dd = canyonDist(w, px, py, pz);
        const Wc = w.width;
        if (dd < Wc * 1.25) {
          let pf = 1 - smoothstep(Wc * 0.26, Wc * 0.92, dd);
          const lv = 5;
          const q = pf * lv; const fq = Math.floor(q); const fr = q - fq;
          const pft = (fq + smoothstep(0.56, 0.96, fr)) / lv;   // 台阶量化 → 层层崖壁
          const cut = -w.depth * pft;
          if (cut < add) add = cut;
        }
      }
    }
    return add;
  }

  // 地热彩池环带渐变停靠点 [u, r, g, b] (u = d / R)
  const CAL_STOPS = [
    [0.00, 0.020, 0.130, 0.400], [0.12, 0.030, 0.260, 0.520], [0.24, 0.060, 0.450, 0.620],
    [0.310, 0.160, 0.640, 0.580], [0.352, 0.420, 0.680, 0.360], [0.375, 0.760, 0.560, 0.200],
    [0.400, 0.840, 0.460, 0.150], [0.440, 0.900, 0.870, 0.780], [0.500, 0.860, 0.830, 0.740],
    [0.560, 0.620, 0.570, 0.460], [0.800, 0.580, 0.530, 0.430], [1.050, 0.560, 0.520, 0.440], [1.280, 0.520, 0.500, 0.420],
  ];

  // 盐湖盆地化平: 把 wonder 范围内地形压成 "平水面 + 盐壳阶地" (仅 saltflat)
  function wonderFlatten(px, py, pz, h) {
    for (let wi = 0; wi < wonders.length; wi++) {
      const w = wonders[wi];
      if (w.type !== 'saltflat') continue;
      if (px * w.cx + py * w.cy + pz * w.cz < w.cosBound) continue;
      const dot = px * w.cx + py * w.cy + pz * w.cz;
      const d = Math.sqrt(Math.max(0, 2 * (1 - dot))) * R;
      const u = d / w.r;
      if (u > 1.18) continue;
      const edgeW = smoothstep(0.76, 0.84, u);                 // 0=水面, 1=盐壳
      const tH = w.h0 - 0.9 + 1.9 * edgeW;                     // 水面低 0.9m; 盐壳高 1.0m
      const k = 1 - smoothstep(0.86, 1.16, u);
      h = lerp(h, tH, k);
    }
    return h;
  }

  const _wt = { k: 0, r: 0, g: 0, b: 0, rocky: 0, fertile: 0 };
  function wonderTint(px, py, pz, h) {
    _wt.k = 0; _wt.rocky = 0; _wt.fertile = 0;
    for (let wi = 0; wi < wonders.length; wi++) {
      const w = wonders[wi];
      if (px * w.cx + py * w.cy + pz * w.cz < w.cosBound) continue;
      if (w.type === 'spires') {
        // M41 峰林配色: 峰顶/崖台暗绿植被 · 陡崖浅灰石灰岩 (竖向水痕+层理+苔斑) · 底部碎石裙; 与 wonderUplift 同一轮廓场
        let bestW = 0, bestV = 0, bestR = 0;
        for (let j = 0; j < w.cols.length; j++) {
          const c = w.cols[j];
          const e = 2 * (1 - (px * c.x + py * c.y + pz * c.z)) * R * R;
          const rmax = c.r0 * 2.4;
          if (e > rmax * rmax) continue;
          const d = Math.sqrt(Math.max(0, e));
          const ang = Math.atan2(px * c.nx + py * c.ny + pz * c.nz, px * c.ex + pz * c.ez);
          const ca = Math.cos(ang), sa = Math.sin(ang);
          const lobe = fbm3(ca * 1.25 + c.s1 * 9.1, sa * 1.25 + c.s2 * 7.3, c.s3 * 5.7, 3, w.seed + 71);
          const notch = fbm3(ca * 3.4 + c.s2 * 5.1, sa * 3.4 + c.s1 * 3.7, 1.7, 2, w.seed + 73);
          const rf = c.r0 * (0.66 + 0.66 * lobe + 0.26 * (notch - 0.5));
          if (rf < c.r0 * 0.32) continue;
          const u = d / rf;
          if (u > 1.8) continue;
          const wCliff = smoothstep(0.58, 0.74, u) * (1 - smoothstep(0.98, 1.30, u));
          const wTop = (1 - smoothstep(0.44, 0.76, u)) * (0.75 + 0.25 * smoothstep(0.25, 0.6, lobe));
          const wSkirt = smoothstep(0.92, 1.12, u) * (1 - smoothstep(1.34, 1.80, u));
          if (wCliff > bestW) bestW = wCliff;
          if (wTop > bestV) bestV = wTop;
          if (wSkirt > bestR) bestR = wSkirt;
        }
        if (bestW + bestV + bestR > 0.02) {
          const rk = w.rock || [0.52, 0.52, 0.50];
          const grain = fbm3(px * 46000 + 2.1, py * 46000 + 7.7, pz * 46000 + 3.3, 2, w.seed + 31);
          const grain2 = vnoise3(px * 130000 + 4.3, py * 130000 + 1.1, pz * 130000 + 6.7, w.seed + 41) - 0.5;
          // 石灰岩: 竖向水痕 (grain) + 水平层理 (h) → 浅灰白/暖灰相间
          const streak = 0.80 + 0.38 * grain + 0.22 * grain2;
          const lay = 0.5 + 0.5 * Math.sin(h * 0.050 + Math.sin(h * 0.011) * 2.2 + grain * 2.6);
          const rw = (0.84 + 0.24 * lay) * streak;
          let wr = rk[0] * 1.18 * rw, wg = rk[1] * 1.16 * rw, wb = rk[2] * 1.10 * rw;
          // 苔藓/灌丛挂在崖壁凹处 (暗绿斑, 非整片)
          const mossK = smoothstep(0.60, 0.80, grain) * 0.42 * (0.5 + 0.5 * (1 - Math.abs(lay - 0.5) * 2));
          wr = lerp(wr, 0.20, mossK); wg = lerp(wg, 0.28, mossK); wb = lerp(wb, 0.15, mossK);
          // 顶部植被: 深橄榄林 (非亮草绿), 斑驳
          const vg = 0.78 + 0.42 * grain + 0.26 * grain2;
          const vr = 0.145 * vg, vgc = 0.235 * vg, vb = 0.105 * vg;
          // 裙部碎石: 灰褐石屑 + 稀疏灌草
          const sk = 0.82 + 0.30 * grain;
          const gr = 0.40 * sk, gg = 0.38 * sk, gb = 0.33 * sk;
          const tot = bestW + bestV + bestR + 1e-5;
          _wt.k = Math.min(0.97, bestW + bestV + bestR);
          _wt.r = (wr * bestW + vr * bestV + gr * bestR) / tot;
          _wt.g = (wg * bestW + vgc * bestV + gg * bestR) / tot;
          _wt.b = (wb * bestW + vb * bestV + gb * bestR) / tot;
          _wt.rocky = bestW > bestV && bestW > bestR ? 1 : 0;   // 崖壁=裸岩; 峰顶/裙部=可长树
          _wt.fertile = 1;
        } else {
          // M41 基座低丘裙带: 峰林外圈的森林丘陵 (与石峰自然过渡, 不留一圈生硬色环)
          const dc = Math.acos(clamp(px * w.cx + py * w.cy + pz * w.cz, -1, 1)) * R;
          if (dc < w.r * 1.5) {
            const kk = (1 - smoothstep(w.r * 0.55, w.r * 1.45, dc)) * 0.92;
            const gn = fbm3(px * 30000 + 1.3, py * 30000 + 5.7, pz * 30000 + 3.1, 2, w.seed + 95);
            const vg = 0.82 + 0.36 * gn;
            _wt.k = kk;
            _wt.r = 0.135 * vg; _wt.g = 0.230 * vg; _wt.b = 0.110 * vg;
            _wt.fertile = 1;
          }
        }
      } else if (w.type === 'caldera') {
        // 大棱镜式彩池: 同心渐变环带 (深蓝→蓝→青→翠绿→黄绿→橙红→乳白→灰黄地热土 + 硫黄斑)
        const dot = px * w.cx + py * w.cy + pz * w.cz;
        const d = Math.sqrt(Math.max(0, 2 * (1 - dot))) * R;
        const Rr = w.r, u0 = d / Rr;
        if (u0 < 1.28) {
          const n = fbm3(px * 9000 + 1.7, py * 9000 + 4.1, pz * 9000 + 2.9, 2, w.seed + 9);
          const nf = fbm3(px * 36000 + 3.1, py * 36000 + 8.3, pz * 36000 + 5.7, 2, w.seed + 19);
          const u = u0 + (n - 0.5) * 0.075 + (nf - 0.5) * 0.020;
          let j = 0;
          for (; j < CAL_STOPS.length - 2; j++) if (u < CAL_STOPS[j + 1][0]) break;
          const A = CAL_STOPS[j], B = CAL_STOPS[j + 1];
          const tt = clamp((u - A[0]) / (B[0] - A[0]), 0, 1);
          const gr = 0.93 + 0.14 * nf;
          let r0 = lerp(A[1], B[1], tt) * gr, g0 = lerp(A[2], B[2], tt) * gr, b0 = lerp(A[3], B[3], tt) * gr;
          if (u > 0.50 && u < 1.12) {                           // 地热带硫黄亮斑
            const su = smoothstep(0.62, 0.76, n) * (1 - smoothstep(0.78, 1.06, u)) * 0.5;
            r0 = lerp(r0, 0.84, su); g0 = lerp(g0, 0.74, su); b0 = lerp(b0, 0.32, su);
          }
          // 硅华阶地纹理 (地热带: 浅白/米黄微波纹)
          if (u > 0.47 && u < 1.05) {
            const terr = 0.5 + 0.5 * Math.sin(u0 * 92 + n * 5.0);
            const tk = terr * 0.10;
            r0 = lerp(r0, 0.80, tk); g0 = lerp(g0, 0.76, tk); b0 = lerp(b0, 0.64, tk);
            // 暗色热斑 (地热土里的深色斑块)
            const dk = smoothstep(0.62, 0.80, n) * 0.45;
            r0 = lerp(r0, 0.36, dk); g0 = lerp(g0, 0.33, dk); b0 = lerp(b0, 0.28, dk);
          }
          // 溢流溪: 从池缘向东偏北流出的蓝绿细带 (宽 ~6% 半径)
          const cs = px * w.ex - pz * w.ez;          // 横向偏移 (px·ex≈px*ez? 用近似)
          const cang = Math.atan2(px * w.nx + py * w.ny + pz * w.nz, px * w.ex + pz * w.ez);
          const da = Math.abs(cang - 0.42 - 0.09 * Math.sin(u * 11.0 + n * 5.0));
          if (u > 0.34 && u < 1.24 && da < 0.085) {
            const sk = (1 - smoothstep(0.040, 0.085, da)) * smoothstep(0.34, 0.40, u) * (1 - smoothstep(1.05, 1.24, u));
            const sw = 0.90 + 0.16 * nf;
            r0 = lerp(r0, 0.13 * sw, sk * 0.92); g0 = lerp(g0, 0.58 * sw, sk * 0.92); b0 = lerp(b0, 0.58 * sw, sk * 0.92);
          }
          const k = u < 0.47 ? 0.99 : 0.94 * (1 - smoothstep(0.95, 1.28, u));
          if (k > _wt.k) { _wt.k = k; _wt.r = r0; _wt.g = g0; _wt.b = b0; _wt.rocky = 1; }
        }
      } else if (w.type === 'saltflat') {
        // 天空之镜: 水面淡青蓝 (被水着色判为水 → 镜面反射) + 白色盐壳 (干裂结晶纹) + 边缘湿盐过渡
        const dot = px * w.cx + py * w.cy + pz * w.cz;
        const d = Math.sqrt(Math.max(0, 2 * (1 - dot))) * R;
        const Rr = w.r, u = d / Rr;
        if (u < 1.16) {
          const n = fbm3(px * 9000 + 1.7, py * 9000 + 4.1, pz * 9000 + 2.9, 2, w.seed + 9);
          const nf = vnoise3(px * 42000 + 3.1, py * 42000 + 8.3, pz * 42000 + 5.7, w.seed + 19);
          const uu = u + (n - 0.5) * 0.05;
          if (uu < 0.82) {
            // 水面: 越靠心越深蓝 (会被当水: r/b 小、b/g>1.1)
            const dp = 1 - smoothstep(0.05, 0.82, uu);
            _wt.k = 0.99;
            _wt.r = 0.20 + 0.14 * (1 - dp); _wt.g = 0.40 + 0.14 * (1 - dp); _wt.b = 0.52 + 0.12 * (1 - dp);
            _wt.rocky = 1;
          } else {
            // 盐壳: 灰白 + 干裂纹 (噪声脊线) + 结晶斑 + 边缘碎水洼
            const k = (1 - smoothstep(0.95, 1.16, uu)) * 0.95;
            const crack = 1 - smoothstep(0.0, 0.05, Math.abs(nf - 0.5));
            let sr = 0.70 + 0.10 * n, sg = 0.68 + 0.10 * n, sb = 0.62 + 0.10 * n;
            sr *= 1 - crack * 0.22; sg *= 1 - crack * 0.22; sb *= 1 - crack * 0.18;
            // 近水边湿盐 (略蓝)
            _wt.rocky = 1;
            const wet = (1 - smoothstep(0.82, 0.90, uu)) * 0.5;
            sr = lerp(sr, 0.38, wet); sg = lerp(sg, 0.52, wet); sb = lerp(sb, 0.60, wet);
            if (k > _wt.k) { _wt.k = k; _wt.r = sr; _wt.g = sg; _wt.b = sb; }
          }
        }
      } else if (w.type === 'canyon') {
        const dd = canyonDist(w, px, py, pz);
        const Wc = w.width;
        if (dd < Wc * 2.7) {
          const nG = fbm3(px * 9000 + 5.3, py * 9000 + 2.9, pz * 9000 + 8.1, 2, w.seed + 13);
          if (dd < Wc * 1.22) {
            // 大峡谷式柔和层理: 红橙 / 奶油 / 暗褐 三色随高度缓慢交替 (低对比, 不生硬)
            const k = (1 - smoothstep(Wc * 0.26, Wc * 1.0, dd)) * 0.95;
            if (k > _wt.k) {
              const ph = h * 0.042 + 2.6 * Math.sin(h * 0.011) + 3.0 * nG;
              const t1 = 0.5 + 0.5 * Math.sin(ph);
              const t2 = 0.5 + 0.5 * Math.sin(ph * 0.37 + 1.3);
              const gr = 0.88 + 0.22 * nG;
              let cr = lerp(0.68, 0.78, t1), cg = lerp(0.42, 0.63, t1), cb = lerp(0.28, 0.46, t1);
              cr = lerp(cr, 0.47, t2 * 0.55); cg = lerp(cg, 0.31, t2 * 0.55); cb = lerp(cb, 0.25, t2 * 0.55);
              _wt.k = k;
              _wt.r = cr * gr; _wt.g = cg * gr; _wt.b = cb * gr;
            }
          }
          // 外圈: 低饱和荒原
          const outK = (1 - smoothstep(Wc * 1.05, Wc * 2.7, dd)) * 0.60;
          if (outK > _wt.k) {
            const g2 = 0.92 + 0.16 * nG;
            _wt.k = outK;
            _wt.r = 0.56 * g2; _wt.g = 0.44 * g2; _wt.b = 0.32 * g2;
          }
        }
      }
    }
    return _wt;
  }

  /* ---------------- 陆地高程 ---------------- */
  function landElev(px, py, pz, qx, qy, qz, sd) {
    const dIn = -sd;
    const inland = smoothstep(0, 620, dIn);
    const shore = smoothstep(0, 32, dIn);
    const macro = fbm3(qx * 1.55 + 11.3, qy * 1.55 + 4.7, qz * 1.55 + 8.9, 4, seed + 31);
    const meso = fbm3(qx * 5.2 + 3.7, qy * 5.2 + 9.1, qz * 5.2 + 2.3, 4, seed + 37);
    const hills = fbm3(qx * 15.0 + 3.3, qy * 15.0 + 7.1, qz * 15.0 + 1.9, 3, seed + 41);
    // M6 中频起伏: 原有丘陵波长 420 km / 140 km, 1,000 m 高度只能看到 ±40 m 的缓坡 → 像一块平板;
    // 加入 33 km 长丘 (roll) / 12 km 小丘 (knoll) / 5 km 草坡 (bumps), 让 100 km 视野内出现真正的起伏
    const roll = fbm3(qx * 190.0 + 5.3, qy * 190.0 + 1.9, qz * 190.0 + 7.7, 2, seed + 131);
    const knoll = vnoise3(qx * 520.0 + 2.7, qy * 520.0 + 6.1, qz * 520.0 + 3.9, seed + 137);
    const bumps = vnoise3(qx * 1250.0 + 1.3, qy * 1250.0 + 8.4, qz * 1250.0 + 5.2, seed + 139);
    const crag = ridged3(qx * 300.0 + 4.4, qy * 300.0 + 2.2, qz * 300.0 + 6.6, 2, seed + 149);
    let h = 4 + inland * (26 + 840 * Math.pow(Math.max(0, macro - 0.18), 1.55));
    h += inland * (meso - 0.5) * 250;
    h += inland * (hills - 0.5) * 150 * smoothstep(20, 260, dIn);
    const rollK = smoothstep(8, 180, dIn) * (0.35 + 0.65 * inland);
    h += rollK * ((roll - 0.5) * 1500 + (knoll - 0.5) * 850);
    h += shore * (bumps - 0.5) * 220;
    // 高地岩脊: 只在海拔 250 m 以上的内陆显现 → 山前地带出现嶙峋丘脊 (平原保持舒缓)
    h += rollK * smoothstep(180, 950, h) * (crag - 0.5) * 780;
    // M41 高地细岩脊 (约 11.8 km / 4.1 km 波长): 让 500~2000 m 低空看山体有筋骨与沟壑, 不再是馒头丘
    {
      const hiK = rollK * smoothstep(260, 1100, h);
      if (hiK > 0.002) {
        const hi1 = ridged3(qx * 3400 + 3.1, qy * 3400 + 7.7, qz * 3400 + 5.3, 3, seed + 151);
        const hi2 = ridged3(qx * 9800 + 1.7, qy * 9800 + 4.4, qz * 9800 + 8.1, 2, seed + 157);
        h += hiK * ((hi1 - 0.38) * 190 + (hi2 - 0.42) * 68);
        // M41 近景岩棱 (约 1.5 km / 0.6 km 波长): 低空飞行时山坡有真实的褶皱与岩脊, 不是光滑斜面
        const hi3 = ridged3(qx * 26000 + 2.3, qy * 26000 + 6.1, qz * 26000 + 4.7, 2, seed + 163);
        const hi4 = ridged3(qx * 64000 + 5.7, qy * 64000 + 3.1, qz * 64000 + 2.2, 2, seed + 167);
        h += hiK * ((hi3 - 0.40) * 24 + (hi4 - 0.42) * 9);
      }
    }
    if (h < 2.5) h = 2.5 + (h - 2.5) * 0.25;
    h *= shore;
    const coastFade = smoothstep(-25, 55, dIn);
    h += rangeUplift(px, py, pz, qx, qy, qz) * coastFade;
    if (wonders.length) h += wonderUplift(px, py, pz, qx, qy, qz) * coastFade;
    h += (fbm3(qx * 46 + 4.1, qy * 46 + 2.2, qz * 46 + 6.3, 3, seed + 47) - 0.5) * 80 * (0.25 + 0.75 * shore);
    if (wonders.length) h = wonderFlatten(px, py, pz, h);
    // (M6: 原 ×150 / 42 km 波长的 ±12 m 细节已由下面的 roll/knoll 覆盖, 删去以抵消新增中频起伏的采样开销)
    return h;
  }

  /* ---------------- 海洋水深 ---------------- */
  // 陆架宽度随位置变化 (16~300 km), 之后经陆坡落入深海; 深海带海岭/海丘起伏
  function oceanDepth(sd, qx, qy, qz) {
    const sn = fbm3(qx * 3.3 + 2.1, qy * 3.3 + 7.4, qz * 3.3 + 1.7, 3, seed + 311);
    const shelf = 16 + 235 * Math.pow(smoothstep(0.26, 0.74, sn), 1.5);
    const dShelf = 42 + 110 * fbm3(qx * 11.0 + 4.2, qy * 11.0 + 1.3, qz * 11.0 + 6.8, 2, seed + 317);
    const slopeW = 46 + shelf * 0.7;
    let d = 2.5 + dShelf * smoothstep(0, shelf, sd) + 3380 * smoothstep(shelf * 0.92, shelf + slopeW, sd);
    const deep = smoothstep(shelf + slopeW * 0.35, shelf + slopeW + 460, sd);
    if (deep > 0) {
      const r1 = ridged3(qx * 6.4 + 1.1, qy * 6.4 + 5.3, qz * 6.4 + 2.7, 3, seed + 331);
      const r2 = ridged3(qx * 17.0 + 3.5, qy * 17.0 + 0.7, qz * 17.0 + 8.1, 3, seed + 337);
      d -= ((r1 * 0.68 + r2 * 0.32) - 0.46) * 1750 * deep; // 洋中脊/海岭
      d += (fbm3(qx * 4.8 + 7.7, qy * 4.8 + 1.1, qz * 4.8 + 3.3, 3, seed + 301) - 0.5) * 460 * deep; // 深海盆/海沟
    }
    return clamp(d, 2.2, 5600);
  }

  /* ---------------- 河流最近点 / 河面水位 ---------------- */
  const _nr = { d: 0, s: 0 };
  function riverNear(rv, px, py, pz) {
    let best = INF, bestS = 0;
    const segs = rv.segs, sm = rv.sinMax;
    for (let i = 0; i < segs.length; i++) {
      const s = segs[i];
      const pn = px * s.nx + py * s.ny + pz * s.nz;
      // 快速剔除: 点到大圆平面的垂直距离已超出整条河的最大谷宽 → 该段不可能更近
      if (pn > sm || pn < -sm) continue;
      let q0x = px - s.nx * pn, q0y = py - s.ny * pn, q0z = pz - s.nz * pn;
      const ql = Math.hypot(q0x, q0y, q0z);
      let d, t;
      if (ql < 1e-9) { d = INF; t = 0; }
      else {
        q0x /= ql; q0y /= ql; q0z /= ql;
        const dA = Math.acos(clamp(q0x * s.ax + q0y * s.ay + q0z * s.az, -1, 1));
        const dB = Math.acos(clamp(q0x * s.bx + q0y * s.by + q0z * s.bz, -1, 1));
        if (dA + dB <= s.ang + 1e-4) {
          d = Math.asin(clamp(Math.abs(pn), 0, 1)) * R;
          t = s.ang > 1e-9 ? dA / s.ang : 0;
        } else {
          const eA = Math.acos(clamp(px * s.ax + py * s.ay + pz * s.az, -1, 1));
          const eB = Math.acos(clamp(px * s.bx + py * s.by + pz * s.bz, -1, 1));
          if (eA <= eB) { d = eA * R; t = 0; } else { d = eB * R; t = 1; }
        }
      }
      if (d < best) { best = d; bestS = (s.cum + t * s.len) / rv.total; }
    }
    _nr.d = best; _nr.s = bestS;
    return _nr;
  }
  function riverLevel(rv, s) {
    const W = rv.wl, S = rv.pathS;
    if (!W) return 0;
    const t = clamp(s, 0, 1);
    const hi0 = S.length - 1;
    if (t <= S[0]) return W[0];
    if (t >= S[hi0]) return W[hi0];
    let lo = 0, hi = hi0;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (S[m] <= t) lo = m; else hi = m; }
    const f = (t - S[lo]) / (S[hi] - S[lo] || 1);
    return W[lo] + (W[hi] - W[lo]) * f;
  }

  /* ---------------- 河道下切 + 湖盆 (写入 st: h, water, depth, hit) ---------------- */
  function riverCarve(px, py, pz, st) {
    let h = st.h;
    for (let ri = 0; ri < rivers.length; ri++) {
      const rv = rivers[ri];
      if (px * rv.cx + py * rv.cy + pz * rv.cz < rv.cosBound) continue;
      const nr = riverNear(rv, px, py, pz);
      let best = nr.d;
      const bestS = nr.s;
      // 岸线自然摆动 (±40~70m, 打破直线运河感)
      best += (fbm3(px * 17000 + 1.3, py * 17000 + 4.2, pz * 17000 + 9.1, 2, seed + 913) - 0.5) * 0.10;
      if (best < 0) best = 0;
      const halfCh = 0.5 * (rv.width0 + (rv.width1 - rv.width0) * Math.pow(bestS, 1.1));
      const valleyW = rv.valley0 + (rv.valley1 - rv.valley0) * Math.pow(bestS, 0.85);
      if (best > valleyW) continue;
      const wl = riverLevel(rv, bestS);
      // M15 真实河槽剖面: 槽内 U 形 (中心深 3~6m, 岸边 -0.45m) → 岸坡缓升 (~2.2% 至 100m 级滩肩) → 谷壁 (~11.5%)
      let prof;
      if (best <= halfCh) {
        const t = best / halfCh;
        const depthC = 2.6 + 1.9 * halfCh;                  // 主槽中心深 (m)
        prof = wl - 0.45 - (depthC - 0.45) * (1 - t * t);
        // 河心洲/浅滩 (辫状河道感): 中低频噪声抬升局部河床直到露出水面 (+1.4m)
        if (halfCh > 0.42) {
          const bn = fbm3(px * 12500 + 5.3, py * 12500 + 2.1, pz * 12500 + 7.7, 2, seed + 911);
          const barM = smoothstep(0.57, 0.69, bn) * (0.40 + 0.60 * (1 - t * t));
          prof += barM * (depthC + 1.3);
        }
      } else {
        const dm = (best - halfCh) * 1000;                  // 槽缘外距离 (m)
        const w1 = 120 + halfCh * 380;                      // 滩肩宽度 (m)
        prof = wl - 0.45 + (dm < w1 ? dm * 0.022 : w1 * 0.022 + (dm - w1) * 0.115);
      }
      const mk = 1 - smoothstep(valleyW * 0.45, valleyW, best);
      h = lerp(h, Math.min(h, prof), mk);
      if (h < wl - 0.08 && best < halfCh + valleyW * 0.06) {
        const depth = wl - h;
        if (!st.hit || depth > st.depth) { st.water = wl; st.depth = depth; st.hit = true; }
      }
      // 河岸砾石带权重 (非淹没区/河心洲着色与生态用): 槽内及槽缘→滩肩
      const bankW = halfCh * 1.32 + 0.07;
      const bf = (1 - smoothstep(halfCh * 0.96, bankW, best)) * mk;
      if (bf > st.bank) { st.bank = bf; st.riverH = wl; }
    }
    st.h = h;
  }

  function lakeCarve(px, py, pz, st) {
    let h = st.h;
    for (let li = 0; li < lakes.length; li++) {
      const lk = lakes[li];
      const d = px * lk.cx + py * lk.cy + pz * lk.cz;
      if (d < 0.975) continue;
      const inv = R / d;
      const dx = (px * lk.ex + py * lk.ey + pz * lk.ez) * inv;
      const dz = (px * lk.nx + py * lk.ny + pz * lk.nz) * inv;
      const rx = dx * lk.cr + dz * lk.sr, ry = -dx * lk.sr + dz * lk.cr;
      const u = Math.sqrt((rx * rx) / (lk.a * lk.a) + (ry * ry) / (lk.b * lk.b));
      if (u > 1.3) continue;
      const level = lk.level;
      // M15: 湖盆 U 形底 + 岸线缓滩 (u>0.86 起抬升, 形成浅水滩→砂岸)
      const floor = level - 1.2 - lk.depth * (1 - Math.min(1, u * u)) + Math.max(0, u - 0.86) * 17.0;
      const mk = 1 - smoothstep(0.92, 1.22, u);
      h = lerp(h, Math.min(h, floor), mk);
      if (h < level && u < 1.24) {
        const depth = level - h;
        if (!st.hit || depth > st.depth) { st.water = level; st.depth = depth; st.hit = true; }
      }
      const bfk = (1 - smoothstep(0.97, 1.24, u)) * mk;
      if (bfk > st.lakeBank) { st.lakeBank = bfk; st.lakeH = level; }
    }
    st.h = h;
  }

  /* ---------------- 湿度: 上风向海洋水汽输送 + 纬度带 + 大陆度 ---------------- */
  // 粗海陆掩码 (1.5° 格点, 仅用于上风向水汽采样; 避免每次采样都跑一遍大陆距离场)
  const MASK_W = 240, MASK_H = 121;
  const maskSD = new Float32Array((MASK_W + 1) * (MASK_H + 1));
  for (let j = 0; j <= MASK_H; j++) {
    const la = (-90 + j * 180 / MASK_H) * DEG;
    for (let i = 0; i <= MASK_W; i++) {
      const lo = (-180 + i * 360 / MASK_W) * DEG;
      const cl = Math.cos(la);
      maskSD[j * (MASK_W + 1) + i] = landSD(cl * Math.sin(lo), Math.sin(la), cl * Math.cos(lo), true);
    }
  }
  const RAD2DEG = 180 / Math.PI;
  function fastOceanAt(px, py, pz) {
    const lat = Math.asin(py > 1 ? 1 : py < -1 ? -1 : py) * RAD2DEG;
    const lon = Math.atan2(px, pz) * RAD2DEG;
    let u = (lon + 180) / 360 * MASK_W, v = (lat + 90) / 180 * MASK_H;
    if (u < 0) u = 0; else if (u > MASK_W - 1e-4) u = MASK_W - 1e-4;
    if (v < 0) v = 0; else if (v > MASK_H - 1e-4) v = MASK_H - 1e-4;
    const i = u | 0, j = v | 0, fu = u - i, fv = v - j, w = MASK_W + 1;
    const a = maskSD[j * w + i], b = maskSD[j * w + i + 1];
    const c = maskSD[(j + 1) * w + i], d = maskSD[(j + 1) * w + i + 1];
    const sd = (a + (b - a) * fu) * (1 - fv) + (c + (d - c) * fu) * fv;
    return smoothstep(-30, 30, sd);   // 海洋=1 陆地=0
  }

  function computeMoisture(px, py, pz, latDeg, alat, sd, qx, qy, qz) {
    let ex = pz, ez = -px;
    const el = Math.hypot(ex, ez) || 1;
    ex /= el; ez /= el;
    // 盛行风: |lat|<30 东风带(信风); 30..60 西风带; >60 极地东风
    const westK = smoothstep(24, 36, alat) * (1 - smoothstep(58, 68, alat));
    // 分别沿东/西两个上风向积分海陆梯度再按纬度带混合 (避免副热带风向矢量抵消造成的"无风死区")
    const stepA = 270 / R, cs = Math.cos(stepA), sn = Math.sin(stepA);
    const NSTEP = 14;
    let aE = 0, wE = 0, aW = 0, wW = 0, sx = px, sy = py, sz = pz, tx = px, ty = py, tz = pz;
    for (let i = 0; i < NSTEP; i++) {
      const wt = Math.exp(-(i * 270) / 2900);
      // 信风: 风从东来 → 上风方向为东(+E)
      let nx = sx * cs + ex * sn, ny = sy * cs, nz = sz * cs + ez * sn;
      sx = nx; sy = ny; sz = nz;
      aE += fastOceanAt(sx, sy, sz) * wt; wE += wt;
      // 西风: 风从西来 → 上风方向为西(-E)
      nx = tx * cs - ex * sn; ny = ty * cs; nz = tz * cs - ez * sn;
      tx = nx; ty = ny; tz = nz;
      aW += fastOceanAt(tx, ty, tz) * wt; wW += wt;
    }
    const windward = aE / wE * (1 - westK) + aW / wW * westK;
    // 季风: 中低纬东岸 (夏半年海风自东向西) 的水汽补给
    let monsoon = 0;
    const monsoK = smoothstep(6, 14, alat) * (1 - smoothstep(46, 54, alat)) * Math.exp(-((alat - 27) / 14) * ((alat - 27) / 14));
    if (monsoK > 0.02) {
      const stepM = 250 / R, cm = Math.cos(stepM), sm = Math.sin(stepM);
      let s2 = 0, w2 = 0, mx = px, my = py, mz = pz;
      for (let i = 0; i < 16; i++) {
        const nx = mx * cm + ex * sm, ny = my * cm, nz = mz * cm + ez * sm;
        mx = nx; my = ny; mz = nz;
        const wt = Math.exp(-(i * 250) / 2700);
        s2 += fastOceanAt(mx, my, mz) * wt; w2 += wt;
      }
      monsoon = (s2 / w2) * monsoK;
    }
    const cont = smoothstep(100, 1900, -sd);
    let m = 0.24 + 0.52 * windward + 0.08 * (1 - cont) - 0.06 * cont + 0.36 * monsoon;
    const sH = (alat - 26) / 10; m -= 0.15 * Math.exp(-sH * sH);
    const sW = (alat - 53) / 10; m += 0.10 * Math.exp(-sW * sW);
    const sI = latDeg / 9; m += 0.24 * Math.exp(-sI * sI);
    const nz = fbm3(qx * 3.7 + 4.4, qy * 3.7 + 1.2, qz * 3.7 + 9.9, 3, seed + 61);
    // 湿副热带季风带 (约 12°~40°): 使大陆东岸/南部的"江南"保持湿润, 由噪声调制出干湿斑块
    const sZ = smoothstep(10, 19, alat) * (1 - smoothstep(33, 42, alat));
    m += 0.14 * sZ * (0.55 + 0.9 * nz);
    m += (nz - 0.5) * 0.40;
    return clamp(m, 0, 1);
  }

  /* ---------------- 生物群系配色 (sRGB 0..1) ---------------- */
  const _c = { r: 0, g: 0, b: 0 };
  const _cAlt = { r: 0, g: 0, b: 0 };
  function setColor(biome, m, vN, vF, out) {
    out = out || _c;
    // M25 写实色调: 参照真实地球卫星照/航拍 — 降低饱和度与明度、去掉荧光黄绿/糖果蓝; 植被偏灰绿/橄榄,
    // 干旱区偏沙褐而非亮黄, 雪/冰保持高反照率 (着色器用它们做雪线掩码).
    const t = clamp((vN - 0.5) * 2.2 + 0.5, 0, 1);
    const t2 = clamp((vF - 0.5) * 2 + 0.5, 0, 1);
    let r, g, b;
    switch (biome) {
      // M40 群系配色再平衡: 旧版把针叶林/雨林压到 0.16~0.30 (为"顶点色直出"管线调校), 进入线性光照+ACES 后
      // 暗成墨绿块 → 统一抬到真实植被反照率区间 (sRGB 0.25~0.50), 并提高绿色彩度, 让低空航拍有"活绿"层次
      case 'ice': r = 0.82; g = 0.86; b = 0.90; break;
      case 'snow': r = 0.89; g = 0.91; b = 0.93; break;
      case 'tundra': r = lerp(0.45, 0.51, t); g = lerp(0.47, 0.52, t); b = lerp(0.38, 0.43, t); break;
      case 'taiga': r = lerp(0.22, 0.28, t); g = lerp(0.32, 0.38, t); b = lerp(0.23, 0.28, t); break;
      case 'forest': r = lerp(0.24, 0.32, t); g = lerp(0.35, 0.41, t); b = lerp(0.21, 0.26, t); break;
      case 'rainforest': r = lerp(0.18, 0.24, t); g = lerp(0.30, 0.36, t); b = lerp(0.19, 0.24, t); break;
      case 'grass': {
        // 草原: 干(暖干草) ↔ 湿润(翠绿草甸) — 干湿两端色差加大, 让"金色草场/绿谷"成片交替
        const l = clamp((m - 0.30) / 0.28, 0, 1);
        r = lerp(lerp(0.53, 0.44, l), lerp(0.46, 0.39, l), t);
        g = lerp(lerp(0.52, 0.51, l), lerp(0.50, 0.49, l), t);
        b = lerp(lerp(0.38, 0.29, l), lerp(0.35, 0.27, l), t);
        break;
      }
      case 'savanna': r = lerp(0.50, 0.57, t); g = lerp(0.47, 0.52, t); b = lerp(0.32, 0.37, t); break;
      case 'desert': r = lerp(0.76, 0.68, t); g = lerp(0.66, 0.58, t); b = lerp(0.50, 0.42, t); break;
      case 'shrub': r = lerp(0.43, 0.50, t); g = lerp(0.44, 0.49, t); b = lerp(0.32, 0.37, t); break;
      case 'rock': r = lerp(0.44, 0.56, t); g = lerp(0.42, 0.52, t); b = lerp(0.39, 0.47, t); break;
      case 'beach': r = 0.79; g = 0.74; b = 0.59; break;
      default: r = 0.5; g = 0.5; b = 0.5;
    }
    const k = 0.93 + 0.14 * t2;
    out.r = clamp(r * k, 0, 1); out.g = clamp(g * k, 0, 1); out.b = clamp(b * k, 0, 1);
  }

  // M25: 连续气候混合配色 — 在群系阈值附近做平滑过渡 (旧版在阈值处硬切换: 写实调色下 taiga↔grass
  // 亮度差近 2 倍, 低空看是一圈突兀的硬边色块). 权重 = 温度带 × 湿度阈值 的软划分, 与 biome 判定树同构.
  function setColorBlend(temp, moist, h, vN, vF) {
    _c.r = 0; _c.g = 0; _c.b = 0;
    const soft = (x, th, bd) => smoothstep(th - bd, th + bd, x);
    const add = (name, w) => { if (w <= 1e-4) return; setColor(name, moist, vN, vF, _cAlt); _c.r += _cAlt.r * w; _c.g += _cAlt.g * w; _c.b += _cAlt.b * w; };
    const T1 = soft(temp, -9, 1.5), T2 = soft(temp, -1.2, 1.1), T3 = soft(temp, 5.6, 1.4), T4 = soft(temp, 12.8, 1.6), T5 = soft(temp, 20.5, 1.7);
    const wCold = 1 - T1, wSub = T1 - T2, wBor = T2 - T3, wTmp = T3 - T4, wWrm = T4 - T5, wHot = T5;
    if (wCold > 1e-4) { const ws = soft(h, 600, 130); add('ice', wCold * (1 - ws)); add('snow', wCold * ws); }
    if (wSub > 1e-4) { const ws = soft(h, 1500, 240); add('tundra', wSub * (1 - ws)); add('snow', wSub * ws); }
    if (wBor > 1e-4) { const wt = soft(moist, 0.17, 0.04); add('taiga', wBor * wt); add('tundra', wBor * (1 - wt)); }
    if (wTmp > 1e-4) {
      const f = soft(moist, 0.44, 0.05), g = soft(moist, 0.24, 0.045), s = soft(moist, 0.13, 0.04);
      add('forest', wTmp * f); add('grass', wTmp * (1 - f) * g); add('shrub', wTmp * (1 - f) * (1 - g) * s); add('desert', wTmp * (1 - f) * (1 - g) * (1 - s));
    }
    if (wWrm > 1e-4) {
      const f = soft(moist, 0.50, 0.05), g = soft(moist, 0.32, 0.045), s = soft(moist, 0.19, 0.04);
      add('forest', wWrm * f); add('grass', wWrm * (1 - f) * g); add('shrub', wWrm * (1 - f) * (1 - g) * s); add('desert', wWrm * (1 - f) * (1 - g) * (1 - s));
    }
    if (wHot > 1e-4) {
      const r2 = soft(moist, 0.62, 0.05), f = soft(moist, 0.48, 0.045), s = soft(moist, 0.30, 0.045);
      add('rainforest', wHot * r2); add('forest', wHot * (1 - r2) * f); add('savanna', wHot * (1 - r2) * (1 - f) * s); add('desert', wHot * (1 - r2) * (1 - f) * (1 - s));
    }
    // 高山岩石 / 雪线 / 海滩 (与 biome 判定同判据, 软边)
    const wRock = 0.78 * soft(h, 2600, 200) * (1 - soft(temp, -2, 1.0)) * soft(temp, 3.6, 1.2);
    if (wRock > 1e-4) { setColor('rock', moist, vN, vF, _cAlt); _c.r = lerp(_c.r, _cAlt.r, wRock); _c.g = lerp(_c.g, _cAlt.g, wRock); _c.b = lerp(_c.b, _cAlt.b, wRock); }
    const wSnow = 0.85 * soft(h, 900, 150) * (1 - soft(temp, -0.6, 0.8)) * (1 - wRock * 0.5);
    if (wSnow > 1e-4) { setColor('snow', moist, vN, vF, _cAlt); _c.r = lerp(_c.r, _cAlt.r, wSnow); _c.g = lerp(_c.g, _cAlt.g, wSnow); _c.b = lerp(_c.b, _cAlt.b, wSnow); }
    const wBeach = 0.85 * (1 - soft(h, 9, 3)) * soft(temp, 1, 2) * (1 - wRock) * (1 - wSnow);
    if (wBeach > 1e-4) { setColor('beach', moist, vN, vF, _cAlt); _c.r = lerp(_c.r, _cAlt.r, wBeach); _c.g = lerp(_c.g, _cAlt.g, wBeach); _c.b = lerp(_c.b, _cAlt.b, wBeach); }
  }

  /* ---------------- 主采样 ---------------- */
  const _st = { h: 0, water: 0, depth: 0, hit: false, bank: 0, riverH: 0, lakeBank: 0, lakeH: 0 };
  const _res = {
    h: 0, water: NaN, depth: 0, temp: 0, moist: 0, biome: 'ocean', r: 0, g: 0, b: 0, land: false, sd: 0, fert: 0,
  };

  function sampleDir(px, py, pz, latDeg, lonDeg) {
    warpPoint(px, py, pz, 1, _q);
    const qx = _q.x, qy = _q.y, qz = _q.z;
    const sd = landSD(qx, qy, qz, false);
    const alat = Math.abs(latDeg);
    // 纬度气温曲线 (海平面年均温): 0°→28℃, 30°→~22℃, 45°→~16℃, 60°→~4℃, 90°→-28℃
    const temp0 = 28 - 56 * Math.pow(alat / 90, 2.3);
    const res = _res;
    res.sd = sd; res.fert = 0;

    if (sd >= 0) {
      const h = -oceanDepth(sd, qx, qy, qz);
      const depth = -h;
      const temp = temp0 + (fbm3(qx * 3.1 + 2.5, qy * 3.1 + 6.5, qz * 3.1 + 1.5, 2, seed + 71) - 0.5) * 3;
      const tt = smoothstep(0, 3600, depth);
      // 浅海色随水温变化: 热带碧绿松石 → 寒带灰绿
      const warm = smoothstep(4, 22, temp);
      let r = lerp(lerp(0.105, 0.14, warm), 0.032, tt), g = lerp(lerp(0.24, 0.34, warm), 0.078, tt), b = lerp(lerp(0.30, 0.38, warm), 0.145, tt);
      const iceK = smoothstep(-1.5, -6.5, temp);
      if (iceK > 0) { r = lerp(r, 0.82, iceK); g = lerp(g, 0.86, iceK); b = lerp(b, 0.90, iceK); }
      res.h = h; res.water = 0; res.depth = depth; res.temp = temp; res.moist = 1;
      res.biome = iceK > 0.5 ? 'ice' : 'ocean'; res.r = r; res.g = g; res.b = b; res.land = false;
      return res;
    }

    let h = landElev(px, py, pz, qx, qy, qz, sd);
    _st.h = h; _st.water = 0; _st.depth = 0; _st.hit = false; _st.bank = 0; _st.riverH = 0; _st.lakeBank = 0; _st.lakeH = 0;
    riverCarve(px, py, pz, _st);
    lakeCarve(px, py, pz, _st);
    h = _st.h;
    const wet = _st.hit && _st.h < _st.water;
    const water = wet ? _st.water : NaN;
    const depth = wet ? _st.depth : 0;
    h = applyPads(px, py, pz, h); // 起降点/地点整平 + 净空走廊

    // 被河/湖淹没 → 淡水体
    if (wet) {
      const temp = temp0 - 0.0058 * Math.max(0, h);
      const tt = smoothstep(0, 45, depth);
      res.h = h; res.water = water; res.depth = depth; res.temp = temp; res.moist = 1;
      res.biome = 'freshwater';
      res.r = lerp(0.17, 0.07, tt); res.g = lerp(0.33, 0.22, tt); res.b = lerp(0.39, 0.28, tt);
      res.land = true;
      return res;
    }

    // 陆地
    const tempNoise = fbm3(qx * 4.2 + 2.2, qy * 4.2 + 6.6, qz * 4.2 + 8.8, 2, seed + 71);
    const temp = temp0 - 0.0058 * Math.max(0, h) + (tempNoise - 0.5) * 3.4;
    const moist = computeMoisture(px, py, pz, latDeg, alat, sd, qx, qy, qz);
    let biome;
    if (temp < -9) biome = h > 600 ? 'snow' : 'ice';
    else if (temp < -1.2) biome = h > 1500 ? 'snow' : 'tundra';
    else if (temp < 5.6) biome = moist > 0.17 ? 'taiga' : 'tundra';
    else if (temp < 12.8) biome = moist > 0.44 ? 'forest' : moist > 0.24 ? 'grass' : moist > 0.13 ? 'shrub' : 'desert';
    else if (temp < 20.5) biome = moist > 0.50 ? 'forest' : moist > 0.32 ? 'grass' : moist > 0.19 ? 'shrub' : 'desert';
    else biome = moist > 0.62 ? 'rainforest' : moist > 0.48 ? 'forest' : moist > 0.30 ? 'savanna' : 'desert';
    // 高山带
    if (h > 2600 && temp > -2 && temp < 3.6) biome = 'rock';
    if (h > 900 && temp < -0.6) biome = 'snow';
    // 海岸沙滩
    if (h < 9 && biome !== 'ice' && biome !== 'snow' && biome !== 'rock' && temp > 1) biome = 'beach';

    const vN = fbm3(qx * 30 + 5.5, qy * 30 + 2.5, qz * 30 + 7.5, 3, seed + 81);
    const vF = fbm3(qx * 90 + 1.5, qy * 90 + 8.5, qz * 90 + 4.5, 2, seed + 83);
    setColorBlend(temp, moist, h, vN, vF);
    // 生态圈色必须逐次写入 res (M3 引入场区清理时漏了这一行 → 陆地色会沿用上一次采样的残留值,
    // 表现为全大陆呈浅海青/草甸绿单色, 且随采样顺序闪烁)
    res.r = _c.r; res.g = _c.g; res.b = _c.b;
    // M29 奇观配色: 石林岩壁 / 火山玄武岩 / 峡谷红岩层
    if (wonders.length) {
      const wt = wonderTint(px, py, pz, h);
      if (wt.k > 0.001) {
        const wk = wt.k;
        res.r = lerp(res.r, wt.r, wk); res.g = lerp(res.g, wt.g, wk); res.b = lerp(res.b, wt.b, wk);
        if (wt.rocky && wk > 0.40) biome = 'rock';       // 地热带/池区=裸岩 → 不长树
        else { if (wt.fertile && wk > 0.25) { biome = 'forest'; res.fert = 1; } }   // M41 峰林基座/峰顶=密林 (forest.js 读 fert 加密)
      }
    }
    // 场区清理: 起降点/预留地点内去林斑, 归属为平整草甸色
    const cw = padClearW(px, py, pz);
    if (cw > 0.001) {
      // M25: 场区清林色改为克制的浅草绿, 且混合强度降到 0.5 (旧硬编码亮草色在写实深色群系里像一块亮黄圆盘)
      const k = cw * 0.5;
      const mr = 0.42, mg = 0.455, mb = 0.295;
      res.r = lerp(res.r, mr, k); res.g = lerp(res.g, mg, k); res.b = lerp(res.b, mb, k);
      if (cw > 0.5) biome = 'meadow';
    }
    // M15: 河岸砾石 / 湖岸沙滩 着色带 (滩肩/岸坡 → 灰褐砾石或浅沙; 岸边不长密林)
    const rivK = _st.bank * (1 - smoothstep(0.0, 4.6, h - _st.riverH));
    const lakK = _st.lakeBank * 0.82 * (1 - smoothstep(0.0, 4.0, h - _st.lakeH));
    const shoreK = Math.max(rivK, lakK);
    if (shoreK > 0.01) {
      const gv = 0.88 + 0.26 * vF;
      const gr = 0.54 * gv, gg = 0.51 * gv, gb = 0.43 * gv;
      const k = Math.min(0.78, shoreK);
      res.r = lerp(res.r, gr, k); res.g = lerp(res.g, gg, k); res.b = lerp(res.b, gb, k);
      if (k > 0.40) biome = 'beach';
    }
    res.h = h; res.water = NaN; res.depth = 0; res.temp = temp; res.moist = moist;
    res.biome = biome; res.land = true;
    return res;
  }

  function sample(latDeg, lonDeg) {
    const d = dirOf(latDeg, lonDeg);
    return sampleDir(d.x, d.y, d.z, latDeg, lonDeg);
  }

  // 只要高程的快路径 (不计算湿度积分/生态色/群系), 供瓦片外扩圈法线采样与避障查询使用
  function heightDir(px, py, pz) {
    warpPoint(px, py, pz, 1, _q);
    const qx = _q.x, qy = _q.y, qz = _q.z;
    const sd = landSD(qx, qy, qz, false);
    if (sd >= 0) return -oceanDepth(sd, qx, qy, qz);
    const h = landElev(px, py, pz, qx, qy, qz, sd);
    _st.h = h; _st.water = 0; _st.depth = 0; _st.hit = false; _st.bank = 0; _st.riverH = 0; _st.lakeBank = 0; _st.lakeH = 0;
    riverCarve(px, py, pz, _st);
    lakeCarve(px, py, pz, _st);
    return applyPads(px, py, pz, _st.h); // 起降点/地点整平 + 净空走廊 (与 sample 逐位一致)
  }
  function heightAt(latDeg, lonDeg) {
    const d = dirOf(latDeg, lonDeg);
    return heightDir(d.x, d.y, d.z);
  }

  // 未下切水体的基础陆地高程 (用于自动求河源/湖面水位)
  function basicHeightDir(d) {
    warpPoint(d.x, d.y, d.z, 1, _q);
    const qx = _q.x, qy = _q.y, qz = _q.z;
    const sd = landSD(qx, qy, qz, false);
    if (sd >= 0) return -4;
    return landElev(d.x, d.y, d.z, qx, qy, qz, sd);
  }
  function basicHeight(latDeg, lonDeg) {
    return basicHeightDir(dirOf(latDeg, lonDeg));
  }

  /* ---------------- 自动水位: 湖面 → 河源/河口 (河口入湖则取湖面) ---------------- */
  for (const lk of lakes) {
    const hb = basicHeight(lk.lat, lk.lon);
    // 湖面 = 中心地面+1.2, 但不得高于湖盆边缘最低点 (避免湖面悬在低地之上)
    let rim = INF;
    for (let k = 0; k < 48; k++) {
      const th = (k / 48) * Math.PI * 2;
      const rx = lk.a * 1.02 * Math.cos(th), ry = lk.b * 1.02 * Math.sin(th);
      const dx = rx * lk.cr - ry * lk.sr, dz = rx * lk.sr + ry * lk.cr;
      let wx = lk.cx * R + lk.ex * dx + lk.nx * dz;
      let wy = lk.cy * R + lk.ey * dx + lk.ny * dz;
      let wz = lk.cz * R + lk.ez * dx + lk.nz * dz;
      const wl = Math.hypot(wx, wy, wz); wx /= wl; wy /= wl; wz /= wl;
      const hh = basicHeightDir({ x: wx, y: wy, z: wz });
      if (hh < rim) rim = hh;
    }
    lk.level = Math.max(2, Math.min(hb + 1.2, rim - 0.6));
  }
  function lakeAt(dir) {
    for (let li = 0; li < lakes.length; li++) {
      const lk = lakes[li];
      const d = dir.x * lk.cx + dir.y * lk.cy + dir.z * lk.cz;
      if (d < 0.975) continue;
      const inv = R / d;
      const dx = (dir.x * lk.ex + dir.y * lk.ey + dir.z * lk.ez) * inv;
      const dz = (dir.x * lk.nx + dir.y * lk.ny + dir.z * lk.nz) * inv;
      const rx = dx * lk.cr + dz * lk.sr, ry = -dx * lk.sr + dz * lk.cr;
      const u = Math.sqrt((rx * rx) / (lk.a * lk.a) + (ry * ry) / (lk.b * lk.b));
      if (u < 1.06) return lk;
    }
    return null;
  }
  // 沿程基础高程 → 河道水位剖面: 从河口向上游推, 水面取"地面以下 WL_DROP",
  // 但不低于下游水位 (洼地积水成潭), 且纵坡不超过 WL_MAXSLOPE (超出则形成峡谷/瀑布段)
  const WL_DROP = 2.2, WL_MAXSLOPE = 0.020;
  for (const rv of rivers) {
    const n = rv.path.length;
    rv.pathS = new Float32Array(n);
    rv.baseH = new Float32Array(n);
    const dEnd = rv.path[n - 1].d || 1;
    for (let i = 0; i < n; i++) {
      rv.pathS[i] = rv.path[i].d / dEnd;
      rv.baseH[i] = basicHeightDir(rv.path[i]);
    }
    rv.wl = new Float32Array(n);
  }
  for (let pass = 0; pass < 8; pass++) {
    let pending = false;
    for (const rv of rivers) {
      if (rv.levelDone) continue;
      let sink = 0;
      const lk = lakeAt(rv.mouthPos);
      if (lk) sink = lk.level;
      else if (rv.into) {
        const tg = rivers.find((r) => r.id === rv.into);
        if (!tg || !tg.levelDone) { pending = true; continue; }
        const nr = riverNear(tg, rv.mouthPos.x, rv.mouthPos.y, rv.mouthPos.z);
        sink = riverLevel(tg, nr.s);
      } else {
        sink = Math.min(0.5, rv.baseH[rv.baseH.length - 1]); // 入海: 河口接海平面
      }
      const H = rv.baseH, W = rv.wl, n = H.length;
      // 1) 自源头向下游: 水面取"沿程地面以下 WL_DROP"的沿途最低包络
      //    (遇山脊不雍水上溢, 而是切出峡谷; 遇洼地随地面下降)。地面取不低于 4m, 避免水面落到海平面以下
      const hl = (i) => Math.max(H[i], 4);
      W[0] = hl(0) - WL_DROP;
      for (let i = 1; i < n; i++) W[i] = Math.min(hl(i) - WL_DROP, W[i - 1]);
      // 2) 自河口向上游回推: 保证能以不超过 WL_MAXSLOPE 的纵坡降到河口基准水位 (湖面/干流水位/海平面)
      W[n - 1] = Math.min(W[n - 1], sink);
      for (let i = n - 2; i >= 0; i--) {
        const ds = Math.max(1, rv.path[i + 1].d - rv.path[i].d) * 1000; // km → m
        W[i] = Math.min(W[i], W[i + 1] + WL_MAXSLOPE * ds);
      }
      rv.srcLevel = W[0]; rv.mouthLevel = W[n - 1]; rv.levelDone = true;
    }
    if (!pending) break;
  }

  /* ---------------- 航空起降点 / 预留地点: 整平 + 进近净空走廊 + 场区清理 ---------------- */
  // 全部在真实（未域扭曲）球面坐标上判定; heightDir 与 sample 共用 → 瓦片/避障/着色逐位一致
  const pads = [];
  {
    const Rm = R * 1000;
    for (const ap of (config.airports || [])) {
      const c = dirOf(ap.lat, ap.lon);
      const b = basisOf(c.x, c.y, c.z); // 东 E / 北 N
      const hd = (ap.heading || 0) * DEG;
      // 跑道朝向 F = N·cos(h) + E·sin(h) (罗盘航向 h); 右侧 S = c × F
      const fx = b.nx * Math.cos(hd) + b.ex * Math.sin(hd);
      const fy = b.ny * Math.cos(hd) + b.ey * Math.sin(hd);
      const fz = b.nz * Math.cos(hd) + b.ez * Math.sin(hd);
      const sx = c.y * fz - c.z * fy, sy = c.z * fx - c.x * fz, sz = c.x * fy - c.y * fx;
      const L = Math.max(400, ap.length || 1000);
      const halfL = L * 0.5, halfW = Math.max(8, (ap.width || 16) * 0.5);
      // 场坪目标高程: 中心与沿跑道 ±0.35L 处基础高程均值
      let hs = 0;
      for (const t of [-0.35, 0, 0.35]) {
        let x = c.x + fx * (t * L / Rm), y = c.y + fy * (t * L / Rm), z = c.z + fz * (t * L / Rm);
        const l = Math.hypot(x, y, z); x /= l; y /= l; z /= l;
        hs += basicHeightDir({ x, y, z });
      }
      // M19: 全平平台外扩到 160 m → 细瓦片 3×3 高斯平滑(~72 m 半径)与 aLift 插值残差都不会把
      // 平台外地形渗进跑道面 (远景相机下曾出现绿色三角穿刺黑色沥青的伪影)
      const clearLen = 900, clearW = 70, blend = 150, margin = 160;
      pads.push({
        air: true, id: ap.id, cx: c.x, cy: c.y, cz: c.z, fx, fy, fz, sx, sy, sz,
        halfL, halfW, h: Math.max(3.4, hs / 3), blend, margin, clearLen, clearW,
        cosMax: Math.cos((halfL + margin + clearLen + blend + 450) / Rm),
      });
    }
    for (const pl of (config.places || [])) {
      const c = dirOf(pl.lat, pl.lon);
      const rKm = Math.max(0.6, pl.radiusKm || 3);
      pads.push({
        air: false, id: pl.id, cx: c.x, cy: c.y, cz: c.z, rKm,
        h: Math.max(2.5, basicHeightDir(c)), cosMax: Math.cos((rKm * 1.25) / R),
      });
    }
  }

  function applyPads(px, py, pz, h) {
    for (let i = 0; i < pads.length; i++) {
      const P = pads[i];
      const cd = px * P.cx + py * P.cy + pz * P.cz;
      if (cd < P.cosMax) continue;
      const dx = px - P.cx * cd, dy = py - P.cy * cd, dz = pz - P.cz * cd;
      if (!P.air) {
        const dKm = Math.sqrt(dx * dx + dy * dy + dz * dz) * R;
        const w = 1 - smoothstep(P.rKm * 0.52, P.rKm * 1.12, dKm);
        if (w > 0) h += (P.h - h) * w * 0.85;
        continue;
      }
      const Rm = R * 1000;
      const along = (dx * P.fx + dy * P.fy + dz * P.fz) * Rm;
      const side = (dx * P.sx + dy * P.sy + dz * P.sz) * Rm;
      const oa = Math.abs(along) - P.halfL, os = Math.abs(side) - P.halfW;
      const d = Math.hypot(oa > 0 ? oa : 0, os > 0 ? os : 0);
      if (d < P.margin + P.blend) {
        // 跑道 + 场坪整平: 核心外加 48 m 全平平台 (让渲染侧的 3×3 高程平滑在跑道内仍恒等于目标高程,
        // 不会把平台外的地形高差渗进跑道); 平台外再 150 m 平滑过渡回原地形
        h += (P.h - h) * (1 - smoothstep(P.margin, P.margin + P.blend, d));
      } else if (oa > 0 && oa < P.clearLen) {
        // 进近 / 离场净空走廊: 两端延长线上限高 4.5% 坡度, 横向 70→120 m 渐隐
        const w = (1 - smoothstep(P.clearLen * 0.5, P.clearLen, oa)) * (1 - smoothstep(P.clearW * 0.42, P.clearW * 1.7, Math.abs(side)));
        if (w > 0) {
          const lim = P.h + 0.045 * oa;
          if (h > lim) h += (lim - h) * w;
          else if (h < lim - 2 && oa < 160) h += (lim - 2 - h) * w * 0.5; // 端头浅填, 不落坑
        }
      }
    }
    return h;
  }

  // 场区清理权重 (0..1): 供生态配色去掉林斑、改为平整草甸
  function padClearW(px, py, pz) {
    let w = 0;
    for (let i = 0; i < pads.length; i++) {
      const P = pads[i];
      const cd = px * P.cx + py * P.cy + pz * P.cz;
      if (cd < P.cosMax) continue;
      const dx = px - P.cx * cd, dy = py - P.cy * cd, dz = pz - P.cz * cd;
      let q;
      if (P.air) {
        const Rm = R * 1000;
        const along = (dx * P.fx + dy * P.fy + dz * P.fz) * Rm;
        const side = (dx * P.sx + dy * P.sy + dz * P.sz) * Rm;
        const oa = Math.abs(along) - P.halfL, os = Math.abs(side) - P.halfW;
        const d = Math.hypot(oa > 0 ? oa : 0, os > 0 ? os : 0);
        q = 1 - smoothstep(P.margin, P.margin + P.blend + 110, d);
      } else {
        const dKm = Math.sqrt(dx * dx + dy * dy + dz * dz) * R;
        q = 1 - smoothstep(P.rKm * 0.5, P.rKm * 1.0, dKm);
      }
      if (q > w) w = q;
    }
    return w;
  }

  /* ---------------- 地点体检: 坡度/水体/生态 ---------------- */
  function checkSite(latDeg, lonDeg) {
    const s = sample(latDeg, lonDeg);
    const e = 0.035; // ≈ 3.9 km
    const hE = basicHeight(latDeg, lonDeg + e), hW = basicHeight(latDeg, lonDeg - e);
    const hN = basicHeight(latDeg + e, lonDeg), hS = basicHeight(latDeg - e, lonDeg);
    const dx = (hE - hW) / (2 * e * 111320 * Math.cos(latDeg * DEG));
    const dy = (hN - hS) / (2 * e * 111320);
    return {
      h: s.h, biome: s.biome, water: s.water === s.water && s.h < s.water, temp: s.temp, moist: s.moist,
      sd: s.sd, slope: Math.hypot(dx, dy),
    };
  }

  // 沿大圆方向前进 distKm (调试/选址工具)
  function offset(latDeg, lonDeg, bearingDeg, distKm) {
    const d = dirOf(latDeg, lonDeg);
    const b = bearingDeg * DEG, a = distKm / R;
    const sb = Math.sin(b), cb = Math.cos(b), sa = Math.sin(a), ca = Math.cos(a);
    // 北向 N=(-sin lat sin lon, cos lat, -sin lat cos lon) 与东向 E=(cos lon,0,-sin lon)
    const sl = Math.sin(latDeg * DEG), cl = Math.cos(latDeg * DEG), so = Math.sin(lonDeg * DEG), co = Math.cos(lonDeg * DEG);
    const nx = -sl * so, ny = cl, nz = -sl * co;
    const ex = co, ey = 0, ez = -so;
    const ux = nx * cb + ex * sb, uy = ny * cb + ey * sb, uz = nz * cb + ez * sb;
    let x = d.x * ca + ux * sa, y = d.y * ca + uy * sa, z = d.z * ca + uz * sa;
    const l = Math.hypot(x, y, z); x /= l; y /= l; z /= l;
    return lonLatOf(x, y, z);
  }

  // 河流折线的 [lat, lon] 列表 (供预览绘制)
  for (const rv of rivers) rv.latlon = rv.path.map((p) => lonLatOf(p.x, p.y, p.z));

  return {
    config, radiusKm: R, seed, continents, ranges, rivers, lakes, pads, wonders,
    heightAt, heightDir, sample, basicHeight, checkSite, offset,
  };
}
