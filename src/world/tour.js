// 山海界 · 电影巡航 (M40)
// 4 条主题观光航线: 自动沿大圆航迹巡航 / 环绕奇观盘旋 / 电影机位 (追尾↔远景环绕) / 上下黑边 + 标题卡;
// 全程可随时按 Esc / G 接管手动飞行. 设计目标: 让"什么都不用按"也能获得一段完整的顶级观光体验.
const DEG = Math.PI / 180, RAD = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const wrap = (a) => { a = (a + Math.PI) % (2 * Math.PI); if (a < 0) a += 2 * Math.PI; return a - Math.PI; };

function dirOf(lat, lon) {
  const la = lat * DEG, lo = lon * DEG, c = Math.cos(la);
  return { x: c * Math.sin(lo), y: Math.sin(la), z: c * Math.cos(lo) };
}
function basisAt(n) {
  // 北向 N = Y - n·n_y; 东向 E = N × n
  let nx = -n.x * n.y, ny = 1 - n.y * n.y, nz = -n.z * n.y;
  const nl = Math.hypot(nx, ny, nz);
  if (nl < 1e-9) { nx = 0; ny = 0; nz = -1; } else { nx /= nl; ny /= nl; nz /= nl; }
  const ex = ny * n.z - nz * n.y, ey = nz * n.x - nx * n.z, ez = nx * n.y - ny * n.x;
  return { nx, ny, nz, ex, ey, ez };
}

export function buildRoutes(world, airports, cfg) {
  const apOf = (id) => airports.find((a) => a.id === id || a.code === id);
  const H = (lat, lon) => Math.max(0, world.heightAt(lat, lon));
  const P = (lat, lon, brg, km) => world.offset(lat, lon, brg, km);
  const routes = [];

  // ① 北冥峰林 —— 北冥湾起飞, 环绕峰林, 返场
  {
    const a = apOf('beiming'); if (a) {
      const c = [49.33, 9.6], R1 = 6.2;
      const entry = P(c[0], c[1], 225, R1), exit1 = P(c[0], c[1], 12, R1 + 2.5);
      const legs = [
        { t: 'line', lat: entry[0], lon: entry[1], alt: H(entry[0], entry[1]) + 420, v: 56 },
        { t: 'circle', lat: c[0], lon: c[1], rKm: R1, alt: H(c[0], c[1]) + 560, altB: H(c[0], c[1]) + 720, sweep: 150, v: 62, cam: 2, zoom: 1.15 },
        { t: 'line', lat: exit1[0], lon: exit1[1], alt: H(exit1[0], exit1[1]) + 640, v: 58 },
        { t: 'line', lat: a.lat, lon: a.lon, alt: H(a.lat, a.lon) + 320, v: 52 },
      ];
      routes.push({
        id: 'beiming', apId: 'beiming', name: '北冥之旅', sub: '峰林 · 云海', desc: '自北冥湾起飞，环绕千峰如戟的北冥峰林，云生足下。',
        legs, beats: [
          { leg: 1, kicker: '01 · 自然奇观', title: '北冥峰林', sub: '千峰如戟 · 云生足下' },
          { leg: 2, kicker: '归 途', title: '归航', sub: '北冥湾 · 山海之间' },
        ],
      });
    }
  }
  // ② 炎渊彩池 —— 汤谷起飞, 环绕地热彩池
  {
    const a = apOf('tanggu'); if (a) {
      const c = [29.06, 139.04], R1 = 4.4;
      const entry = P(c[0], c[1], 255, R1), exit1 = P(c[0], c[1], 30, R1 + 2.0);
      const legs = [
        { t: 'line', lat: entry[0], lon: entry[1], alt: H(entry[0], entry[1]) + 560, v: 52 },
        { t: 'circle', lat: c[0], lon: c[1], rKm: R1, alt: H(c[0], c[1]) + 760, altB: H(c[0], c[1]) + 880, sweep: 150, v: 58, cam: 2, zoom: 1.1 },
        { t: 'line', lat: exit1[0], lon: exit1[1], alt: H(exit1[0], exit1[1]) + 760, v: 55 },
        { t: 'line', lat: a.lat, lon: a.lon, alt: H(a.lat, a.lon) + 340, v: 50 },
      ];
      routes.push({
        id: 'yanyuan', apId: 'tanggu', name: '炎渊秘境', sub: '彩池 · 地火', desc: '自汤谷起飞，低空环绕色分五彩的炎渊彩池，看蒸汽升腾。',
        legs, beats: [
          { leg: 1, kicker: '01 · 自然奇观', title: '炎渊彩池', sub: '泉眼如眸 · 色分五彩' },
          { leg: 2, kicker: '归 途', title: '归航', sub: '汤谷 · 十日所浴' },
        ],
      });
    }
  }
  // ③ 不姜峡谷与皓雪群峰 —— 沿峡谷穿行后爬升环绕雪峰
  {
    const a = apOf('bujiang'); if (a) {
      const wc = (cfg.wonders || []).find((w) => w.id === 'bujiang_canyon');
      const pts = (wc && wc.pts) || [[-33.06, 69.99], [-32.9, 70.22], [-32.74, 70.46]];
      const pk = (cfg.wonders || []).find((w) => w.id === 'haoxue_peaks');
      const pc = pk ? [pk.lat, pk.lon] : [-33.05, 69.62];
      const legs = [];
      for (let i = 0; i < pts.length; i++) {
        const [la, lo] = pts[i];
        legs.push({ t: 'line', lat: la, lon: lo, alt: H(la, lo) + (i === 0 ? 300 : 260), v: 54 });
      }
      const c0 = pts[pts.length - 1];
      legs.push({ t: 'line', lat: c0[0], lon: c0[1], alt: H(c0[0], c0[1]) + 520, v: 58 });
      const R1 = 5.4, entry = P(pc[0], pc[1], 120, R1), exit1 = P(pc[0], pc[1], 300, R1 + 2.0);
      legs.push({ t: 'line', lat: entry[0], lon: entry[1], alt: H(entry[0], entry[1]) + 560, v: 58 });
      legs.push({ t: 'circle', lat: pc[0], lon: pc[1], rKm: R1, alt: H(pc[0], pc[1]) + 520, altB: H(pc[0], pc[1]) + 760, sweep: 150, v: 66, cam: 2, zoom: 1.2 });
      legs.push({ t: 'line', lat: exit1[0], lon: exit1[1], alt: H(exit1[0], exit1[1]) + 700, v: 60 });
      legs.push({ t: 'line', lat: a.lat, lon: a.lon, alt: H(a.lat, a.lon) + 420, v: 58 });
      routes.push({
        id: 'bujiang', apId: 'bujiang', name: '大峡谷 · 皓雪', sub: '赤壁 · 雪峰', desc: '沿不姜大峡谷谷底穿行，再爬升环绕皓雪群峰，一日四季。',
        legs, beats: [
          { leg: 1, kicker: '01 · 自然奇观', title: '不姜大峡谷', sub: '赤壁千仞 · 层理如书' },
          { leg: pts.length + 2, kicker: '02 · 自然奇观', title: '皓雪群峰', sub: '其峰如剑 · 其雪如月' },
        ],
      });
    }
  }
  // ④ 丹穴盐镜 —— 丹穴台起飞, 低空掠过天空之镜
  {
    const a = apOf('danxue'); if (a) {
      const c = [22.985, 29.046], R1 = 4.2;
      const entry = P(c[0], c[1], 240, R1), exit1 = P(c[0], c[1], 20, R1 + 2.0);
      const legs = [
        { t: 'line', lat: entry[0], lon: entry[1], alt: H(entry[0], entry[1]) + 420, v: 52 },
        { t: 'circle', lat: c[0], lon: c[1], rKm: R1, alt: H(c[0], c[1]) + 620, altB: H(c[0], c[1]) + 720, sweep: 150, v: 58, cam: 2, zoom: 1.1 },
        { t: 'line', lat: exit1[0], lon: exit1[1], alt: H(exit1[0], exit1[1]) + 560, v: 54 },
        { t: 'line', lat: a.lat, lon: a.lon, alt: H(a.lat, a.lon) + 280, v: 50 },
      ];
      routes.push({
        id: 'danxue', apId: 'danxue', name: '丹穴盐镜', sub: '天空之镜', desc: '自丹穴台起飞，低空掠过平如天镜的盐湖，倒映流云。',
        legs, beats: [
          { leg: 1, kicker: '01 · 自然奇观', title: '丹穴盐镜', sub: '平如天镜 · 如履虚空' },
          { leg: 2, kicker: '归 途', title: '归航', sub: '丹穴台 · 凤凰所居' },
        ],
      });
    }
  }
  return routes;
}

export class ScenicTour {
  constructor({ routes, world, R, onBeat, onEnd, onFinish }) {
    this.routes = routes || [];
    this.world = world;
    this.R = R;
    this.onBeat = onBeat;
    this.onEnd = onEnd;
    this.onFinish = onFinish;
    this._finished = false;
    this.active = false;
    this.route = null;
    this.legI = 0;
    this.legT = 0;
    this.loop = 0;
    this.beatShown = new Set();
    this.speedK = 1;
    this.camShot = null;   // 环绕段电影机位 (m1.updateCamera 读取): { center, altC, dist, h, fov }
  }

  start(route) {
    if (!route) return false;
    this.route = route; this.active = true;
    this.legI = 0; this.legT = 0; this.loop = 0; this.beatShown.clear();
    this._legInit = false; this._finished = false;
    return true;
  }
  stop() { this.active = false; this.route = null; this.camShot = null; if (this.onEnd) this.onEnd(); }

  _initLeg(S, camSt) {
    const leg = this.route.legs[this.legI];
    this.legT = 0;
    if (!leg) return;
    if (leg.t === 'line') {
      const n1 = dirOf(leg.lat, leg.lon);
      const n0 = S ? { x: S.n.x, y: S.n.y, z: S.n.z } : dirOf(this._startLat || leg.lat, this._startLon || leg.lon);
      const ang = Math.acos(clamp(n0.x * n1.x + n0.y * n1.y + n0.z * n1.z, -1, 1));
      this._n0 = n0; this._n1 = n1; this._ang = Math.max(1e-5, ang);
      // 大圆切向 (常量)
      const tx = n1.x - n0.x * Math.cos(ang), ty = n1.y - n0.y * Math.cos(ang), tz = n1.z - n0.z * Math.cos(ang);
      const tl = Math.hypot(tx, ty, tz) || 1;
      this._T = { x: tx / tl, y: ty / tl, z: tz / tl };
      this._altA = S ? S.alt : leg.alt;
    } else {
      const c = dirOf(leg.lat, leg.lon);
      this._c = c; this._alpha = (leg.rKm * 1000) / this.R;
      const b = basisAt(c);
      const P = S ? S.n : c;
      const px = P.x - c.x * (P.x * c.x + P.y * c.y + P.z * c.z);
      const py = P.y - c.y * (P.x * c.x + P.y * c.y + P.z * c.z);
      const pz = P.z - c.z * (P.x * c.x + P.y * c.y + P.z * c.z);
      // 当前位置在中心切平面上的方位角 (若正好在中心则从正西开始)
      let a0 = Math.atan2(px * b.ex + py * b.ey + pz * b.ez, px * b.nx + py * b.ny + pz * b.nz);
      if (!isFinite(a0) || Math.hypot(px, py, pz) < 1e-4) a0 = Math.PI;
      this._a0 = a0;
      this._dirS = leg.sweep >= 0 ? 1 : -1;
      this._sweep = Math.abs(leg.sweep) * DEG;
      this._altA = leg.alt;   // 环绕段高度从设计高度起 (leg.alt → leg.altB), 不随入段时的高度慢慢爬升
    }
  }

  // 每帧自动飞行 + 机位. S: m1 的飞行状态; camSt: m1 相机状态
  update(dt, S, camSt) {
    if (!this.active || !this.route) return;
    // M41: 航线单程一次 — 走完最后一段自动结束并交还操纵 (旧版循环重放 → 同一片山反复出现)
    if (this._finished) {
      this.active = false; this.route = null; this.camShot = null; this._finished = false;
      if (this.onFinish) this.onFinish();
      return;
    }
    const route = this.route;
    let leg = route.legs[this.legI];
    if (!leg) { this._nextLeg(S, camSt); leg = route.legs[this.legI]; }
    if (!this._legInit) { this._initLeg(S, camSt); this._legInit = true; }
    this.legT += dt;
    const v = (leg.v || 52) * this.speedK;
    let P, brg, altT;

    if (leg.t === 'line') {
      this.camShot = null;
      const s = clamp((v * this.legT) / (this._ang * this.R), 0, 1);
      const sa = Math.sin(this._ang), wa = Math.sin((1 - s) * this._ang) / sa, wb = Math.sin(s * this._ang) / sa;
      P = { x: this._n0.x * wa + this._n1.x * wb, y: this._n0.y * wa + this._n1.y * wb, z: this._n0.z * wa + this._n1.z * wb };
      const pl = Math.hypot(P.x, P.y, P.z) || 1; P.x /= pl; P.y /= pl; P.z /= pl;
      const b = basisAt(P);
      brg = Math.atan2(this._T.x * b.ex + this._T.y * b.ey + this._T.z * b.ez, this._T.x * b.nx + this._T.y * b.ny + this._T.z * b.nz);
      altT = leg.alt != null ? leg.alt : (this._altA + (leg.altB != null ? leg.altB - this._altA : 0) * s);
      if (s >= 1 - 1e-4) this._nextLeg(S, camSt);
    } else {
      const omega = v / (this._alpha * this.R);
      const a = this._a0 + this._dirS * omega * this.legT;
      // 环绕段: 电影机位 — 相机吊在飞机外侧望向奇观中心 (飞机前景 + 奇观居中)
      this.camShot = { center: { x: this._c.x, y: this._c.y, z: this._c.z }, altC: leg.alt, dist: 96 * (leg.zoom || 1.1), h: 27, fov: 54 };
      const ca = Math.cos(a), sa = Math.sin(a);
      const b = basisAt(this._c);
      const dx = b.nx * ca + b.ex * sa, dy = b.ny * ca + b.ey * sa, dz = b.nz * ca + b.ez * sa;
      const ca2 = Math.cos(this._alpha), sa2 = Math.sin(this._alpha);
      P = { x: this._c.x * ca2 + dx * sa2, y: this._c.y * ca2 + dy * sa2, z: this._c.z * ca2 + dz * sa2 };
      // 切向 (沿扫掠方向)
      const tx = (-b.nx * sa + b.ex * ca) * this._dirS, ty = (-b.ny * sa + b.ey * ca) * this._dirS, tz = (-b.nz * sa + b.ez * ca) * this._dirS;
      const bp = basisAt(P);
      brg = Math.atan2(tx * bp.ex + ty * bp.ey + tz * bp.ez, tx * bp.nx + ty * bp.ny + tz * bp.nz);
      const s = clamp(this.legT * omega / this._sweep, 0, 1);
      altT = this._altA + ((leg.altB != null ? leg.altB : leg.alt) - this._altA) * s;
      if (s >= 1 - 1e-4) this._nextLeg(S, camSt);
    }
    // ---- 写入飞行状态 (与手动操纵模型完全兼容) ----
    S.n.set(P.x, P.y, P.z).normalize();
    const g = Math.max(0, this.world.heightAt(Math.asin(clamp(S.n.y, -1, 1)) * RAD, Math.atan2(S.n.x, S.n.z) * RAD));
    if (altT < g + 140) altT = g + 140;
    S.alt += (altT - S.alt) * (1 - Math.exp(-dt * 1.1));
    if (S.alt < g + 130) S.alt = g + 130;
    S.speed += (v - S.speed) * (1 - Math.exp(-dt * 1.3));
    // 航向平滑追踪切向; S.heading = -HUD 方位角
    const targetH = -brg;
    const dH = wrap(targetH - S.heading);
    const kH = 1 - Math.exp(-dt * 3.0);
    S.heading += dH * kH;
    // 坡度: 由航向变化率反推协调转弯坡度 (tan(bank) = ω·V/g)
    const turnRate = dH / Math.max(dt, 1e-3) * 3.0;   // 预瞄: 剩余差值的修正速率
    const bankT = clamp(Math.atan(turnRate * S.speed / 9.81) * 0.8, -0.52, 0.52);
    S.bank += (bankT - S.bank) * (1 - Math.exp(-dt * 1.8));
    const gammaT = clamp((altT - S.alt) * 0.02, -0.10, 0.12);
    S.gamma += (gammaT - S.gamma) * (1 - Math.exp(-dt * 1.2));
    S.pitchF = S.gamma + 0.035;
    S.vs = S.speed * Math.sin(S.gamma);
    S.throttle = clamp((v - 32) / (85 - 32), 0, 1);
    S.flaps = 0; S.stall = 0; S.alpha = 0.035; S.onGround = false;

    // ---- 电影机位 ----
    if (camSt) {
      const wantMode = leg.cam != null ? leg.cam : 0;
      const wantZoom = leg.zoom != null ? leg.zoom : 1.12;
      if (camSt.mode !== wantMode) { camSt.mode = wantMode; }
      camSt.zoom += (wantZoom - camSt.zoom) * (1 - Math.exp(-dt * 1.2));
      // 缓慢环拍: 圆环段往返扫视 (看向峰林/彩池一侧), 航线段轻微左顾右盼
      const T = this.legT;
      const yawT = leg.t === 'circle' ? Math.sin(T * 0.16 + 0.4) * 0.62 : Math.sin(T * 0.22) * 0.22;
      const pitchT = leg.t === 'circle' ? 0.02 + Math.sin(T * 0.11) * 0.05 : 0.02;
      camSt.yaw += (yawT - camSt.yaw) * (1 - Math.exp(-dt * 0.9));
      camSt.pitch += (pitchT - camSt.pitch) * (1 - Math.exp(-dt * 0.9));
      camSt.lastDrag = performance.now();   // 禁止自动回中
    }

    // ---- 标题卡 / 节拍 ----
    for (let bi = 0; bi < route.beats.length; bi++) {
      const b = route.beats[bi];
      if (b.leg === this.legI && !this.beatShown.has(bi) && this.legT < 4.0) {
        this.beatShown.add(bi);
        if (this.onBeat) this.onBeat(b, route);
      }
    }
  }

  _nextLeg(S, camSt) {
    this.legI++;
    if (this.legI >= this.route.legs.length) { this._finished = true; return; }
    this._initLeg(S, camSt);
    this._legInit = true;
  }
}
