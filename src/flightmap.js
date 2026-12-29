import { WORLD_P, clamp, lerp, wrapDelta } from './noise.js';
import { terrainHeight, zoneLabel, airportInfo, roadXAt, cityInfo } from './scenes.js';

const P = WORLD_P;
export const GLOBE_MIN_DIST = 30000;
const BASE_N = 384;          // 高度采样网格 (覆盖 [-P/2, P/2)^2)
const BASE_PX = 768;         // 矢量叠加后的底图边长
const MAX_PTS = 12000;

const wrap01 = v => ((v % 1) + 1) % 1;
// 世界连续坐标 -> 等距柱状纹理 UV / 底图像素 (u 向东, v_uv 向北)
export const worldToUV = (wx, wz) => [wrap01(wx / P + 0.5), wrap01(wz / P + 0.5)];

function createCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

export class TrackLog {
  constructor() { this.reset(); }
  reset() {
    this.pts = [];
    this.minDt = 0.45;
    this.minDist = 40;
    this.lastT = -1e9;
    this.lastX = 0; this.lastZ = 0;
    this.seams = 0;
    this.maxAlt = 0;
  }
  sample(S, force = false) {
    if (!force && S.mode !== 'flying') return;
    const x = S.offset, z = S.progress;
    if (!this.pts.length) {
      this.pts.push({ x, z, alt: S.alt, h: S.heading, t: S.flightSec });
      this.lastT = S.flightSec; this.lastX = x; this.lastZ = z;
      this.maxAlt = S.alt;
      return;
    }
    const dt = S.flightSec - this.lastT;
    const dx = x - this.lastX, dz = z - this.lastZ;
    const d2 = dx * dx + dz * dz;
    const maxPlausible = Math.max(2000, dt * 260);
    if (!force && d2 > maxPlausible * maxPlausible) {
      this.pts.push({ x, z, alt: S.alt, h: S.heading, t: S.flightSec, brk: true });
      this.lastT = S.flightSec; this.lastX = x; this.lastZ = z;
      if (S.alt > this.maxAlt) this.maxAlt = S.alt;
      return;
    }
    if (!force && dt < this.minDt && d2 < this.minDist * this.minDist) return;
    const prev = this.pts[this.pts.length - 1];
    if (Math.floor((prev.z + P * 0.5) / P) !== Math.floor((z + P * 0.5) / P)) this.seams++;
    if (Math.floor((prev.x + P * 0.5) / P) !== Math.floor((x + P * 0.5) / P)) this.seams++;
    this.pts.push({ x, z, alt: S.alt, h: S.heading, t: S.flightSec });
    this.lastT = S.flightSec; this.lastX = x; this.lastZ = z;
    if (S.alt > this.maxAlt) this.maxAlt = S.alt;
    if (this.pts.length > MAX_PTS) {
      const last = this.pts[this.pts.length - 1];
      this.pts = this.pts.filter((_, i) => i % 2 === 0);
      if (this.pts[this.pts.length - 1] !== last) this.pts.push(last);
      this.minDt *= 2; this.minDist *= 2;
    }
  }
}

export class FlightMap {
  constructor({ S, onFinish, onToast }) {
    this.S = S;
    this.onFinish = onFinish || (() => {});
    this.onToast = onToast || (() => {});
    this.track = new TrackLog();
    this.sc = null;
    this.ap = null;
    this.northUp = false;       // 默认航向向上, 小地图与战术图联动记忆
    this.localFollow = true;    // true: 24km 跟随; false: 全域周期图
    this.modalOpen = false;
    this.modalView = 'local';
    this.arView = 'flat';
    this.replayT = 0;
    this.replayActive = false;
    this.arriveOpen = false;
    this.globe = null;          // 由 main.js 注入 JourneyGlobe
    this.autoGlobeDone = false;
    this.baseCanvas = createCanvas(BASE_PX, BASE_PX);
    this.baseReady = false;
    this.baseProgress = 0;
    this.heights = new Float32Array(BASE_N * BASE_N);
    this.urban = new Uint8Array(128 * 128);
    this.peaks = [];
    this._genToken = 0;
    this._genRow = 0;
    this._genPhase = 0;
    this._peakTimer = 0;
    this._bindDom();
    this._bindEvents();
  }

  _bindDom() {
    const $ = id => document.getElementById(id);
    this.mmEl = $('minimap');
    this.mmCanvas = $('mmCanvas');
    this.mmCtx = this.mmCanvas.getContext('2d');
    this.mmNorthBtn = $('mmNorthBtn');
    this.mmViewBtn = $('mmViewBtn');
    this.mmProgFill = $('mmProgFill');
    this.mmProgText = $('mmProgText');
    this.mmLap = $('mmLap');

    this.modalEl = $('mapModal');
    this.modalCanvas = $('mmModalCanvas');
    this.modalCtx = this.modalCanvas.getContext('2d');
    this.mapDist = $('mapDist');
    this.mapTime = $('mapTime');
    this.mapLaps = $('mapLaps');
    this.mapAirport = $('mapAirport');
    this.mapUnlockFill = $('mapUnlockFill');
    this.mapUnlockText = $('mapUnlockText');
    this.mapCoord = $('mapCoord');

    this.arMapCanvas = $('arMapCanvas');
    this.arMapCtx = this.arMapCanvas.getContext('2d');
    this.arGlobeCanvas = $('arGlobeCanvas');
    this.arLabels = $('arLabels');
    this.arLblA = $('arLblA');
    this.arLblB = $('arLblB');
    this.arReplayBar = $('arReplayBar');
    this.arPhaseText = $('arPhaseText');
    this.arGlobeHint = $('arGlobeHint');
    this.arRouteFrom = $('arRouteFrom');
    this.arRouteTo = $('arRouteTo');
    this.arNetDist = $('arNetDist');
    this.arMaxAlt = $('arMaxAlt');
    this.arSeams = $('arSeams');
    this.arGlobeBtn = document.querySelector('[data-arview="globe"]');
  }

  _bindEvents() {
    this.mmEl.addEventListener('click', e => {
      if (e.target.closest('button')) return;
      if (this.S.mode === 'flying' || this.S.mode === 'paused') this.openModal();
    });
    this.mmNorthBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.northUp = !this.northUp;
      this._syncToggleLabels();
    });
    this.mmViewBtn.addEventListener('click', e => {
      e.stopPropagation();
      this.localFollow = !this.localFollow;
      this._syncToggleLabels();
    });
    document.getElementById('mmExpandBtn').addEventListener('click', e => {
      e.stopPropagation();
      this.openModal();
    });

    document.getElementById('mapCloseBtn').addEventListener('click', () => this.closeModal());
    document.getElementById('mapDoneCloseBtn').addEventListener('click', () => this.closeModal());
    this.modalEl.addEventListener('click', e => { if (e.target === this.modalEl) this.closeModal(); });
    document.getElementById('mapExportBtn').addEventListener('click', () => this.exportPNG());
    document.getElementById('mapFinishBtn').addEventListener('click', () => {
      this.closeModal();
      this.onFinish();
    });
    this.modalEl.querySelectorAll('[data-mview]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.modalView = btn.dataset.mview;
        this.modalEl.querySelectorAll('[data-mview]').forEach(b => b.classList.toggle('on', b === btn));
      });
    });
    this.modalEl.querySelectorAll('[data-mori]').forEach(btn => {
      btn.addEventListener('click', () => {
        this.northUp = btn.dataset.mori === 'north';
        this.modalEl.querySelectorAll('[data-mori]').forEach(b => b.classList.toggle('on', b === btn));
        this._syncToggleLabels();
      });
    });

    document.querySelectorAll('[data-arview]').forEach(btn => {
      btn.addEventListener('click', () => this.setArView(btn.dataset.arview));
    });
    document.getElementById('arReplayBtn').addEventListener('click', () => {
      this.setArView('flat');
      this.replayT = 0;
      this.replayActive = true;
      this.autoGlobeDone = true; // 用户主动重播平面回放, 播完后不再次自动切星球
    });
    document.getElementById('arExportBtn').addEventListener('click', () => this.exportPNG(true));

    this.arGlobeCanvas.addEventListener('pointerdown', e => {
      if (this.globe) this.globe.dragStart(e);
    });
    window.addEventListener('pointermove', e => { if (this.globe) this.globe.dragMove(e); });
    window.addEventListener('pointerup', () => { if (this.globe) this.globe.dragEnd(); });
  }

  _syncToggleLabels() {
    this.mmNorthBtn.textContent = this.northUp ? '北↑' : '航↑';
    this.mmViewBtn.textContent = this.localFollow ? '跟随' : '全域';
  }

  resetForScene(sc, startX, startZ) {
    const key = `${sc.id}:${sc.seed}`;
    const canReuse = this._baseKey === key && this.baseReady;
    this.sc = sc;
    this.ap = airportInfo(sc);
    this.track.reset();
    this.track.sample({ mode: 'flying', offset: startX, progress: startZ, alt: this.S.alt, heading: 0, flightSec: 0 }, true);
    if (!canReuse) {
      this.baseReady = false;
      this.baseProgress = 0;
      this.peaks = [];
      this._startBaseGen();
    }
    if (this.modalOpen) this.closeModal();
    this.hideArrival();
    this._syncToggleLabels();
  }

  sample() {
    if (this.S.mode !== 'flying') return;
    this.track.sample(this.S);
  }

  // ---------------- 异步晕渲底图 ----------------
  _startBaseGen() {
    const token = ++this._genToken;
    this._genRow = 0;
    this._genPhase = 0;
    const sc = this.sc;
    const key = `${sc.id}:${sc.seed}`;
    const step = () => {
      if (token !== this._genToken || this.sc !== sc) return;
      const t0 = performance.now();
      if (this._genPhase === 0) {
        const N = BASE_N;
        while (this._genRow < N) {
          const py = this._genRow;
          const wz = (0.5 - (py + 0.5) / N) * P;
          for (let px = 0; px < N; px++) {
            const wx = ((px + 0.5) / N - 0.5) * P;
            this.heights[py * N + px] = terrainHeight(sc, wx, wz);
          }
          this._genRow++;
          if (performance.now() - t0 > 15) break;
        }
        this.baseProgress = this._genRow / N * 0.55;
        if (this._genRow >= N) { this._genPhase = 1; this._genRow = 0; }
        setTimeout(step, 0);
      } else if (this._genPhase === 1) {
        const N = BASE_N;
        const off = createCanvas(N, N);
        if (!this._imgData) this._imgData = off.getContext('2d').createImageData(N, N);
        const data = this._imgData.data;
        const snowLine = sc.fx && sc.fx.snowLine != null ? sc.fx.snowLine : 1200;
        const contour = sc.id === 'ocean' ? 30 : sc.id === 'plains' ? 40 : 90;
        const isSnow = sc.id === 'snow';
        const isCity = sc.id === 'city';
        const dpx = P / N;
        const slopeScale = isSnow ? 1.4 : 1.0;
        while (this._genRow < N) {
          const py = this._genRow;
          const ym = Math.max(0, py - 1) * N, yp = Math.min(N - 1, py + 1) * N, yc = py * N;
          for (let px = 0; px < N; px++) {
            const xm = Math.max(0, px - 1), xp = Math.min(N - 1, px + 1);
            const h = this.heights[yc + px];
            const hx = (this.heights[yc + xp] - this.heights[yc + xm]) / (2 * dpx);
            const hz = (this.heights[yp + px] - this.heights[ym + px]) / (2 * dpx);
            // 法线 (东坡 -hx, 北坡: z 向北增加 -> h 对 wz 的导数为 -hz 屏幕向? 直接用世界 dz)
            // wx = (px/N - 0.5)P -> 东向 +px; wz = (0.5 - py/N)P -> 北向 -py
            const nx = -hx * 2.2 * slopeScale, nz = -hz * 2.2 * slopeScale, ny = 1;
            const nl = 1 / Math.hypot(nx, nz, ny);
            // 光来自西北偏上 (-x 西, +z 北 -> 画布 -x, -y 方向)
            const light = clamp((nx * -0.52 + ny * 0.72 + nz * 0.46) * nl, 0, 1);
            const shade = 0.56 + 0.62 * light;
            let r, g, b;
            if (h < 0.4) {
              const d = clamp(-h / (sc.id === 'ocean' ? 90 : 18), 0, 1);
              r = lerp(42, 14, d); g = lerp(104, 48, d); b = lerp(128, 76, d);
              if (h > -1.2) { r += 14; g += 22; b += 20; }
            } else {
              const snowH = isSnow ? -20 : snowLine + Math.sin(px * 0.21 + py * 0.17) * 90;
              const altT = clamp(h / Math.max(400, snowH * 1.15), 0, 1);
              if (altT < 0.42) {
                const t = altT / 0.42;
                r = lerp(92, 118, t); g = lerp(116, 120, t); b = lerp(78, 86, t);
              } else if (altT < 0.78) {
                const t = (altT - 0.42) / 0.36;
                r = lerp(118, 142, t); g = lerp(120, 134, t); b = lerp(86, 122, t);
              } else {
                const t = clamp((altT - 0.78) / 0.22, 0, 1);
                r = lerp(142, 168, t); g = lerp(134, 166, t); b = lerp(122, 162, t);
              }
              const snowM = isSnow ? clamp((h - 40) / 260, 0.25, 0.92) : clamp((h - snowH) / 140, 0, 1);
              r = lerp(r, 222, snowM); g = lerp(g, 229, snowM); b = lerp(b, 236, snowM);
              // 等高线
              const hc = Math.floor(h / contour);
              const hcR = Math.floor(this.heights[yc + Math.min(N - 1, px + 1)] / contour);
              const hcB = Math.floor(this.heights[Math.min(N - 1, py + 1) * N + px] / contour);
              const cl = (hc !== hcR || hc !== hcB) ? (Math.round(h / contour) % 4 === 0 ? 0.80 : 0.90) : 1;
              r *= shade * cl; g *= shade * cl; b *= shade * cl;
              if (isCity) {
                const ui = (Math.min(127, py >> 1) * 128 + Math.min(127, px >> 1)) * 1;
                if (this.urban[ui]) { r = lerp(r, 138, 0.45); g = lerp(g, 136, 0.45); b = lerp(b, 132, 0.45); }
              }
            }
            const idx = (yc + px) * 4;
            data[idx] = clamp(r, 0, 255); data[idx + 1] = clamp(g, 0, 255); data[idx + 2] = clamp(b, 0, 255); data[idx + 3] = 255;
          }
          this._genRow++;
          if (performance.now() - t0 > 15) break;
        }
        this.baseProgress = 0.55 + this._genRow / N * 0.4;
        if (this._genRow >= N) {
          off.getContext('2d').putImageData(this._imgData, 0, 0);
          this._shadeCanvas = off;
          this._genPhase = 2; this._genRow = 0;
        }
        setTimeout(step, 0);
      } else {
        // 城市街区粗网格采样 + 峰值挑选 + 矢量叠加
        if (this.sc.id === 'city' && this._genRow < 128) {
          const tStart = performance.now();
          while (this._genRow < 128 && performance.now() - tStart < 14) {
            const gy = this._genRow;
            const wz = (0.5 - (gy + 0.5) / 128) * P;
            for (let gx = 0; gx < 128; gx++) {
              const wx = ((gx + 0.5) / 128 - 0.5) * P;
              const k = cityInfo(wx, wz, sc.seed).kind;
              this.urban[gy * 128 + gx] = (k === 'core' || k === 'urban') ? 1 : 0;
            }
            this._genRow++;
          }
          this.baseProgress = 0.95;
          setTimeout(step, 0);
          return;
        }
        this._drawBaseOverlays();
        this.baseReady = true;
        this._baseKey = key;
        this.baseProgress = 1;
        this._findPeaks();
      }
    };
    setTimeout(step, 0);
  }

  _drawBaseOverlays() {
    const c = this.baseCanvas;
    const g = c.getContext('2d');
    g.clearRect(0, 0, BASE_PX, BASE_PX);
    if (this._shadeCanvas) g.drawImage(this._shadeCanvas, 0, 0, BASE_PX, BASE_PX);
    // 世界坐标到本底图像素: x=(wx/P+0.5)*BASE_PX, y=(0.5-wz/P)*BASE_PX (wz ∈ [-P/2, P/2])
    const toX = wx => (wx / P + 0.5) * BASE_PX;
    const toY = wz => (0.5 - wz / P) * BASE_PX;

    // 公路线 (P 周期函数, 绘制 [-P/2, P/2] 正好闭合)
    if (this.sc.fx && this.sc.fx.road) {
      g.beginPath();
      for (let wz = -P / 2; wz <= P / 2; wz += 96) {
        const wx = roadXAt(this.sc, wz);
        const x = toX(wx), y = toY(wz);
        if (wz === -P / 2) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.lineJoin = 'round';
      g.strokeStyle = 'rgba(20, 24, 28, 0.65)'; g.lineWidth = 4.6; g.stroke();
      g.strokeStyle = 'rgba(232, 198, 138, 0.88)'; g.lineWidth = 2.2; g.stroke();
    }

    // 经纬网格线 (每 P/8 = 6144 m)
    const step = P / 8;
    g.strokeStyle = 'rgba(235, 242, 248, 0.13)';
    g.lineWidth = 1;
    for (let k = 0; k < 8; k++) {
      const pos = k * step;
      const bx = k * step / P * BASE_PX;
      g.beginPath(); g.moveTo(bx, 0); g.lineTo(bx, BASE_PX); g.stroke();
      const by = k * step / P * BASE_PX;
      g.beginPath(); g.moveTo(0, by); g.lineTo(BASE_PX, by); g.stroke();
    }

    // 机场跑道与滑行道图标
    const ap = this.ap;
    if (ap) {
      const ax = toX(ap.x), ay = toY(ap.z);
      const rwPx = Math.max(2.6, ap.width / P * BASE_PX);
      const rlPx = ap.len / P * BASE_PX;
      g.save();
      g.translate(ax, ay);
      g.fillStyle = '#262b31';
      g.strokeStyle = 'rgba(240, 244, 248, 0.85)';
      g.lineWidth = 1.2;
      g.beginPath(); g.rect(-rwPx / 2, -rlPx / 2, rwPx, rlPx); g.fill(); g.stroke();
      g.strokeStyle = 'rgba(245, 215, 150, 0.9)';
      g.setLineDash([3, 3]);
      g.beginPath(); g.moveTo(0, -rlPx / 2 + 4); g.lineTo(0, rlPx / 2 - 4); g.stroke();
      g.setLineDash([]);
      g.strokeStyle = 'rgba(147, 185, 209, 0.85)';
      g.lineWidth = 1.4;
      g.beginPath(); g.arc(0, 0, 13, 0, Math.PI * 2); g.stroke();
      g.font = '600 11px "Chakra Petch", sans-serif';
      g.fillStyle = '#0f141a';
      const tw = g.measureText(ap.code).width + 10;
      g.fillRect(14, -9, tw, 17);
      g.fillStyle = '#bfe0f5';
      g.textAlign = 'left'; g.textBaseline = 'middle';
      g.fillText(ap.code, 19, 0);
      g.restore();
    }
    // 外框暗角
    const vg = g.createRadialGradient(BASE_PX / 2, BASE_PX / 2, BASE_PX * 0.3, BASE_PX / 2, BASE_PX / 2, BASE_PX * 0.72);
    vg.addColorStop(0, 'rgba(10,14,20,0)'); vg.addColorStop(1, 'rgba(10,14,20,0.26)');
    g.fillStyle = vg; g.fillRect(0, 0, BASE_PX, BASE_PX);
  }

  _findPeaks() {
    const N = BASE_N;
    const cand = [];
    const minH = this.sc.id === 'ocean' ? 35 : this.sc.id === 'plains' ? 90 : 360;
    for (let py = 4; py < N - 4; py += 2) {
      for (let px = 4; px < N - 4; px += 2) {
        const h = this.heights[py * N + px];
        if (h < minH) continue;
        let isMax = true;
        for (let dy = -4; dy <= 4 && isMax; dy += 2) {
          for (let dx = -4; dx <= 4; dx += 2) {
            if (this.heights[(py + dy) * N + px + dx] > h) { isMax = false; break; }
          }
        }
        if (isMax) cand.push({ wx: ((px + 0.5) / N - 0.5) * P, wz: (0.5 - (py + 0.5) / N) * P, h });
      }
    }
    cand.sort((a, b) => b.h - a.h);
    const chosen = [];
    for (const c of cand) {
      if (chosen.every(o => Math.hypot(c.wx - o.wx, c.wz - o.wz) > 8500)) chosen.push(c);
      if (chosen.length >= 6) break;
    }
    this.peaks = chosen;
  }

  // ---------------- 通用平面绘制 (连续世界坐标 + 周期平铺) ----------------
  _drawMap(ctx, o) {
    const { W, H } = o;
    const u = o.uiScale || 1;      // 屏幕空间 UI 的 DPR 缩放 (绘制统一在逻辑像素坐标)
    const w = W / u, h = H / u;
    const k = o.k, cx = o.cx, cz = o.cz;
    const rot = o.rot || 0;        // ctx.rotate(rot) 后, 本地 (X,Y) = ((wx-cx)*k, -(wz-cz)*k)
    ctx.save();
    ctx.fillStyle = '#10161d';
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(W / 2, H / 2);
    ctx.rotate(rot);

    // 屏幕四角反变换求可见世界范围
    let wxMin = Infinity, wxMax = -Infinity, wzMin = Infinity, wzMax = -Infinity;
    for (const [sx, sy] of [[0, 0], [W, 0], [0, H], [W, H]]) {
      const dx = sx - W / 2, dy = sy - H / 2;
      const X = dx * Math.cos(rot) + dy * Math.sin(rot);
      const Y = -dx * Math.sin(rot) + dy * Math.cos(rot);
      const wx = cx + X / k, wz = cz - Y / k;
      if (wx < wxMin) wxMin = wx; if (wx > wxMax) wxMax = wx;
      if (wz < wzMin) wzMin = wz; if (wz > wzMax) wzMax = wz;
    }
    const mx = wx => (wx - cx) * k, my = wz => -(wz - cz) * k;

    const i0 = Math.floor((wxMin + P / 2) / P), i1 = Math.floor((wxMax + P / 2) / P);
    const j0 = Math.floor((wzMin + P / 2) / P), j1 = Math.floor((wzMax + P / 2) / P);
    const tileSize = P * k;
    if (this.baseReady) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const tx = mx(i * P - P / 2), ty = my(j * P + P / 2);
          ctx.drawImage(this.baseCanvas, tx - 0.4, ty - 0.4, tileSize + 0.8, tileSize + 0.8);
        }
      }
    } else {
      ctx.strokeStyle = 'rgba(147, 185, 209, 0.10)';
      ctx.lineWidth = 1;
      const gs = 2000;
      for (let gx = Math.floor(wxMin / gs) * gs; gx <= wxMax; gx += gs) {
        ctx.beginPath(); ctx.moveTo(mx(gx), my(wzMin)); ctx.lineTo(mx(gx), my(wzMax)); ctx.stroke();
      }
      for (let gz = Math.floor(wzMin / gs) * gs; gz <= wzMax; gz += gs) {
        ctx.beginPath(); ctx.moveTo(mx(wxMin), my(gz)); ctx.lineTo(mx(wxMax), my(gz)); ctx.stroke();
      }
    }

    const pad = tileSize * 0.05 + 200;
    const pts = this.track.pts;
    const total = o.count != null ? Math.min(pts.length, o.count) : pts.length;
    if (total > 1 && o.drawTrack !== false) {
      const paths = [];
      let cur = [];
      const x0b = wxMin - pad, x1b = wxMax + pad, z0b = wzMin - pad, z1b = wzMax + pad;
      for (let i = 1; i < total; i++) {
        const a = pts[i - 1], b = pts[i];
        if (b.brk) {
          if (cur.length >= 4) paths.push(cur);
          cur = [mx(b.x), my(b.z)];
          continue;
        }
        const hit = Math.max(a.x, b.x) >= x0b && Math.min(a.x, b.x) <= x1b &&
          Math.max(a.z, b.z) >= z0b && Math.min(a.z, b.z) <= z1b;
        if (!hit) {
          if (cur.length) { paths.push(cur); cur = []; }
          continue;
        }
        if (!cur.length) cur.push(mx(a.x), my(a.z));
        cur.push(mx(b.x), my(b.z));
      }
      if (cur.length) paths.push(cur);

      const b0 = pts[0], b1 = pts[total - 1];
      const grad = ctx.createLinearGradient(mx(b0.x), my(b0.z), mx(b1.x) + 1, my(b1.z) + 1);
      grad.addColorStop(0, '#62c3f2');
      grad.addColorStop(0.5, '#efb45c');
      grad.addColorStop(1, '#f58e2a');

      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      const lw = (o.lineW || 2.4) * u;
      for (const pass of [
        { color: 'rgba(12, 16, 22, 0.78)', width: lw * 2.4 },
        { color: 'rgba(240, 183, 102, 0.24)', width: lw * 4.0 },
        { color: grad, width: lw },
      ]) {
        ctx.strokeStyle = pass.color; ctx.lineWidth = pass.width;
        for (const arr of paths) {
          if (arr.length < 4) continue;
          ctx.beginPath();
          ctx.moveTo(arr[0], arr[1]);
          for (let q = 2; q < arr.length; q += 2) ctx.lineTo(arr[q], arr[q + 1]);
          ctx.stroke();
        }
      }
    }

    ctx.restore();

    // ---- 屏幕空间标注与符号 (统一按 u 缩放后处于逻辑 CSS 像素坐标) ----
    ctx.save();
    ctx.scale(u, u);
    const toScreen = (wx, wz) => {
      const X = (wx - cx) * k / u, Y = -(wz - cz) * k / u;
      return [w / 2 + X * Math.cos(rot) - Y * Math.sin(rot), h / 2 + X * Math.sin(rot) + Y * Math.cos(rot)];
    };

    const drawnCells = new Set();
    if (this.ap) {
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const ax = this.ap.x + i * P, az = this.ap.z + j * P;
          const [sx, sy] = toScreen(ax, az);
          if (sx < -40 || sx > w + 40 || sy < -40 || sy > h + 40) continue;
          if (!this.baseReady) {
            ctx.strokeStyle = 'rgba(147, 185, 209, 0.8)'; ctx.lineWidth = 1.5;
            ctx.beginPath(); ctx.arc(sx, sy, 6, 0, Math.PI * 2); ctx.stroke();
            ctx.fillStyle = '#bfe0f5'; ctx.font = '600 10px "Chakra Petch", sans-serif';
            ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            ctx.fillText(this.ap.code, sx + 10, sy + 3);
          }
          for (const pk of this.peaks) {
            const [px, py] = toScreen(pk.wx + i * P, pk.wz + j * P);
            if (px < 18 || px > w - 18 || py < 22 || py > h - 24) continue;
            const cell = `${Math.round(px / 56)},${Math.round(py / 44)}`;
            if (drawnCells.has(cell)) continue;
            drawnCells.add(cell);
            ctx.fillStyle = 'rgba(18, 22, 28, 0.85)';
            ctx.beginPath(); ctx.moveTo(px, py - 5); ctx.lineTo(px + 4.5, py + 3.5); ctx.lineTo(px - 4.5, py + 3.5); ctx.closePath(); ctx.fill();
            ctx.strokeStyle = 'rgba(235, 240, 245, 0.85)'; ctx.lineWidth = 1; ctx.stroke();
            if (o.labels !== false && k * P > 900) {
              ctx.font = '500 9px "Chakra Petch", sans-serif';
              ctx.fillStyle = 'rgba(235, 240, 245, 0.88)';
              ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
              ctx.fillText(`${Math.round(pk.h)}`, px + 7, py);
            }
          }
        }
      }
    }

    const p0 = pts[0];
    let sx0 = null, sy0 = null;
    if (p0) {
      const [sx, sy] = toScreen(p0.x, p0.z);
      if (sx > -20 && sx < w + 20 && sy > -20 && sy < h + 20) {
        sx0 = sx; sy0 = sy;
        ctx.beginPath(); ctx.arc(sx, sy, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#93b9d1'; ctx.fill();
        ctx.lineWidth = 1.8; ctx.strokeStyle = '#10161d'; ctx.stroke();
        if (o.labels !== false && !o.small) drawPill(ctx, sx + 10, sy - 13, '起点 A', '#bfe0f5');
      }
    }

    if (o.endPoint) {
      const [ex, ey] = toScreen(o.endPoint.x, o.endPoint.z);
      if (ex > -20 && ex < w + 20 && ey > -20 && ey < h + 20) {
        ctx.beginPath(); ctx.arc(ex, ey, 8.5, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(226,178,120,0.55)'; ctx.lineWidth = 2.5; ctx.stroke();
        ctx.beginPath(); ctx.arc(ex, ey, 5, 0, Math.PI * 2);
        ctx.fillStyle = '#e2b278'; ctx.fill();
        ctx.lineWidth = 2; ctx.strokeStyle = '#10161d'; ctx.stroke();
        if (o.labels !== false && !o.small) {
          const nearStart = sx0 !== null && Math.abs(ex - sx0) < 110 && Math.abs(ey - sy0) < 44;
          drawPill(ctx, nearStart ? ex - 42 : ex + 12, nearStart ? ey + 36 : ey + 11, '终点 B', '#f5d2a0');
        }
      }
    }

    if (o.headWorld) {
      const [hx, hy] = toScreen(o.headWorld.x, o.headWorld.z);
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.006);
      ctx.beginPath(); ctx.arc(hx, hy, 9 + pulse * 5, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(226, 178, 120, 0.20)'; ctx.fill();
      ctx.beginPath(); ctx.arc(hx, hy, 5, 0, Math.PI * 2);
      ctx.fillStyle = '#f0b76a'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#10161d'; ctx.stroke();
    }

    if (o.plane) {
      const [px, py] = o.plane.fixedCenter ? [w / 2, h / 2] : toScreen(o.plane.x, o.plane.z);
      const ang = rot + (o.planeRot || 0);
      drawChevron(ctx, px, py, ang, o.planeScale || 1);
    }

    if (!this.baseReady) {
      ctx.font = '500 11px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(10,14,20,0.72)';
      const txt = `正在测绘地形 ${Math.round(this.baseProgress * 100)}%`;
      const tw = ctx.measureText(txt).width + 22;
      roundRect(ctx, w / 2 - tw / 2, h / 2 - 14, tw, 28, 14); ctx.fill();
      ctx.fillStyle = '#cfe4f2'; ctx.fillText(txt, w / 2, h / 2);
    }

    if (o.scaleBar !== false) drawScaleBar(ctx, k / u, w, h, o.small);
    if (o.compass) drawCompass(ctx, w - 29, 31, rot);
    ctx.restore();
    ctx.restore();
  }

  // ---------------- 帧更新 ----------------
  frame(dt) {
    const S = this.S;
    this._updateArrival(dt);

    const mmVisible = S.mode === 'flying' || S.mode === 'paused';
    this.mmEl.classList.toggle('hidden', !mmVisible || this.modalOpen || !S.hudOn);
    if (mmVisible && !this.modalOpen) this._drawMini();
    if (this.modalOpen) this._drawModal(dt);
  }

  _drawMini() {
    const S = this.S;
    const W = this.mmCanvas.width, H = this.mmCanvas.height;
    const rot = this.northUp ? 0 : S.heading;
    let k, cx, cz;
    const uiScale = W / 240;
    if (this.localFollow) {
      const spanM = 22000;
      k = H / spanM;
      cx = S.offset; cz = S.progress;
    } else {
      k = Math.min(W, H) * 0.92 / P;
      cx = wrapDelta(S.offset); cz = wrapDelta(S.progress);
    }
    this._drawMap(this.mmCtx, {
      W, H, k, cx, cz, rot,
      uiScale,
      plane: { fixedCenter: true },
      planeRot: -S.heading,
      planeScale: 1.55,
      lineW: this.localFollow ? 1.9 : 1.5,
      labels: false,
      small: true,
      compass: true,
    });

    const dist = S.travel;
    const f = clamp(dist / GLOBE_MIN_DIST, 0, 1);
    this.mmProgFill.style.width = `${(f * 100).toFixed(1)}%`;
    this.mmProgText.textContent = dist >= GLOBE_MIN_DIST
      ? '星球视角已解锁'
      : `星球解锁 ${(dist / 1000).toFixed(1)} / 30 km`;
    const startZ = this.track.pts[0] ? this.track.pts[0].z : 0;
    const startX = this.track.pts[0] ? this.track.pts[0].x : 0;
    const nNS = Math.floor((S.progress + P * 0.5) / P) - Math.floor((startZ + P * 0.5) / P);
    const nEW = Math.floor((S.offset + P * 0.5) / P) - Math.floor((startX + P * 0.5) / P);
    this.mmLap.textContent = (nNS || nEW)
      ? `环圈 纬 ${nNS >= 0 ? '+' : ''}${nNS} · 经 ${nEW >= 0 ? '+' : ''}${nEW}`
      : `周期环面 ${(P / 1000).toFixed(1)} km`;
  }

  _drawModal(dt) {
    const S = this.S;
    void dt;
    const W = this.modalCanvas.width, H = this.modalCanvas.height;
    const local = this.modalView === 'local';
    const cssSide = this.modalCanvas.clientWidth || 600;
    const k = local ? H / 26000 : Math.min(W, H) * 0.92 / P;
    const cx = local ? S.offset : wrapDelta(S.offset);
    const cz = local ? S.progress : wrapDelta(S.progress);
    const rot = this.northUp ? 0 : S.heading;
    this._drawMap(this.modalCtx, {
      W, H, k, cx, cz, rot,
      uiScale: W / cssSide,
      plane: { fixedCenter: true },
      planeRot: -S.heading,
      planeScale: 1.6,
      lineW: local ? 2.2 : 1.8,
      labels: true,
      compass: true,
    });
    this.mapDist.textContent = `${(S.travel / 1000).toFixed(2)} km`;
    this.mapTime.textContent = fmtMin(S.flightSec);
    const nNS = Math.floor((S.progress + P * 0.5) / P) - Math.floor((this.track.pts[0].z + P * 0.5) / P);
    const nEW = Math.floor((S.offset + P * 0.5) / P) - Math.floor((this.track.pts[0].x + P * 0.5) / P);
    this.mapLaps.textContent = `南北 ${nNS >= 0 ? '+' : ''}${nNS} · 东西 ${nEW >= 0 ? '+' : ''}${nEW} 圈`;
    this.mapAirport.textContent = `${this.ap.name} ${this.ap.code}`;
    const f = clamp(S.travel / GLOBE_MIN_DIST, 0, 1);
    this.mapUnlockFill.style.width = `${(f * 100).toFixed(1)}%`;
    this.mapUnlockText.textContent = S.travel >= GLOBE_MIN_DIST ? '已满 30 km · 抵达后自动展开星球轨迹' : `累计 ${(S.travel / 1000).toFixed(1)} km / 30 km`;
    const wx = wrapDelta(S.offset), wz = wrapDelta(S.progress);
    this.mapCoord.textContent = `X ${(wx / 1000).toFixed(2)} km · Z ${(wz / 1000).toFixed(2)} km`;
  }

  // ---------------- 战术大地图 ----------------
  openModal() {
    if (this.modalOpen) return;
    this.modalOpen = true;
    this.modalView = this.localFollow ? 'local' : 'world';
    this.modalEl.classList.remove('hidden');
    document.getElementById('btnMap')?.classList.add('on');
    this.modalEl.querySelectorAll('[data-mview]').forEach(b => b.classList.toggle('on', b.dataset.mview === this.modalView));
    this.modalEl.querySelectorAll('[data-mori]').forEach(b => b.classList.toggle('on', (b.dataset.mori === 'north') === this.northUp));
    this._fitModalCanvas();
    const S = this.S;
    for (const k of Object.keys(S.input)) S.input[k] = false;
  }

  _fitModalCanvas() {
    const side = this.modalCanvas.clientWidth || 600;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const px = Math.min(1400, Math.round(side * dpr));
    if (this.modalCanvas.width !== px) { this.modalCanvas.width = px; this.modalCanvas.height = px; }
  }

  closeModal() {
    if (!this.modalOpen) return;
    this.modalOpen = false;
    this.modalEl.classList.add('hidden');
    document.getElementById('btnMap')?.classList.remove('on');
    const S = this.S;
    for (const k of Object.keys(S.input)) S.input[k] = false;
  }

  isModalOpen() { return this.modalOpen; }

  // ---------------- 抵达航报 ----------------
  onArrive(opts = {}) {
    this.closeModal();
    this.track.sample(this.S, true);
    this.arriveOpen = true;
    this.replayT = 0;
    this.replayActive = true;
    this._manualReplay = false;
    this.autoGlobeDone = false;
    this.arView = 'flat';
    this._arViewUI('flat');

    const pts = this.track.pts;
    const p0 = pts[0], p1 = pts[pts.length - 1];
    if (p0 && p1) {
      const gh0 = terrainHeight(this.sc, p0.x, p0.z);
      const gh1 = terrainHeight(this.sc, p1.x, p1.z);
      const nearAp0 = Math.hypot(wrapDelta(p0.x - this.ap.x), wrapDelta(p0.z - this.ap.z)) < 3500;
      const nearAp1 = Math.hypot(wrapDelta(p1.x - this.ap.x), wrapDelta(p1.z - this.ap.z)) < 3500;
      const fromTxt = nearAp0 ? `${this.ap.name}附近` : zoneLabel(this.sc, p0.x, p0.z, gh0);
      const toTxt = nearAp1 ? `${this.ap.name}附近` : zoneLabel(this.sc, p1.x, p1.z, gh1);
      this.arRouteFrom.textContent = fromTxt;
      this.arRouteTo.textContent = toTxt;
      if (this.globe) this.globe.setLabelsText(`起点 · ${fromTxt}`, `终点 · ${toTxt}`);
      const dx = p1.x - p0.x, dz = p1.z - p0.z;
      this.arNetDist.textContent = `${(Math.hypot(dx, dz) / 1000).toFixed(1)} km`;
      void opts;
    }
    this.arMaxAlt.textContent = `${Math.round(this.track.maxAlt)} m`;
    this.arSeams.textContent = `${this.track.seams} 次`;
    this.arGlobeHint.textContent = this.S.travel >= GLOBE_MIN_DIST
      ? '航程已满 30 km · 拖拽球体可自由旋转查看环球轨迹'
      : `当前航程 ${(this.S.travel / 1000).toFixed(1)} km · 满 30 km 抵达自动展开，也可手动切换预览`;
    this._syncArGlobeButton();

    // 计算平面视图包围盒与画布分辨率
    this._fitArrivalView();
    this._sizeArMapCanvas();
    if (this.globe) {
      this.globe.prepare({
        baseCanvas: this.baseCanvas,
        sc: this.sc,
        ap: this.ap,
        trackPts: this.track.pts,
        start: p0, end: p1,
      });
    }
  }

  _syncArGlobeButton() {
    if (!this.arGlobeBtn) return;
    const unlocked = this.S.travel >= GLOBE_MIN_DIST;
    this.arGlobeBtn.classList.toggle('locked', !unlocked);
    this.arGlobeBtn.innerHTML = unlocked ? '◉ 星球轨迹' : '◉ 星球轨迹 <i>预览</i>';
  }

  _sizeArMapCanvas() {
    const box = this.arMapCanvas.parentElement.getBoundingClientRect();
    if (box.width < 40 || box.height < 40) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.arMapCanvas.width = Math.min(1500, Math.round(box.width * dpr));
    this.arMapCanvas.height = Math.min(1400, Math.round(box.height * dpr));
  }

  _fitArrivalView() {
    const pts = this.track.pts;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
      if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
    }
    // 机场也纳入视野 (取靠近航迹中心的周期镜像)
    if (this.ap && isFinite(minX)) {
      const midX = (minX + maxX) / 2, midZ = (minZ + maxZ) / 2;
      const ax = midX + wrapDelta(this.ap.x - midX), az = midZ + wrapDelta(this.ap.z - midZ);
      minX = Math.min(minX, ax - 600); maxX = Math.max(maxX, ax + 600);
      minZ = Math.min(minZ, az - 600); maxZ = Math.max(maxZ, az + 600);
    }
    if (!isFinite(minX)) { minX = -2000; maxX = 2000; minZ = -2000; maxZ = 2000; }
    this.arBox = { cx: (minX + maxX) / 2, cz: (minZ + maxZ) / 2, sx: Math.max(6000, (maxX - minX) * 1.32), sz: Math.max(6000, (maxZ - minZ) * 1.32) };
  }

  setArView(v) {
    if (v === 'globe') {
      this.arView = 'globe';
      this.replayActive = false;
      this.arReplayBar.style.width = '100%';
      this.arPhaseText.textContent = '星球轨迹 · 拖拽球体旋转视角';
      this._arViewUI('globe');
      if (this.globe) {
        this.globe.show(this.arGlobeCanvas, this.arLabels, this.arLblA, this.arLblB);
        this.globe.morphTo(1);
      }
    } else {
      this.arView = 'flat';
      this._arViewUI('flat');
      if (this.globe) this.globe.hide();
      this.arLabels.classList.add('hidden');
      this.arPhaseText.textContent = this.S.travel >= GLOBE_MIN_DIST ? '平面航线 · 星球轨迹已解锁' : '平面航线 · 航程满 30 km 后自动展开星球';
    }
  }

  _arViewUI(v) {
    document.querySelectorAll('[data-arview]').forEach(b => b.classList.toggle('on', b.dataset.arview === v));
    this.arGlobeCanvas.classList.toggle('hidden', v !== 'globe');
    if (v !== 'globe') {
      this.arMapCanvas.style.opacity = '1';
      this.arLabels.classList.add('hidden');
    } else {
      this.arMapCanvas.style.opacity = '0';
    }
  }

  _updateArrival(dt) {
    if (!this.arriveOpen) return;
    if (this.arView === 'flat') {
      if (this.replayActive) {
        this.replayT = clamp(this.replayT + dt / 2.8, 0, 1);
        const ease = 1 - Math.pow(1 - this.replayT, 2.2);
        this.arReplayBar.style.width = `${(ease * 100).toFixed(1)}%`;
        this.arPhaseText.textContent = ease < 0.999 ? `航线回放 · ${Math.round(ease * 100)}%` : '航线绘制完成';
        if (this.replayT >= 1) {
          this.replayActive = false;
          if (this.S.travel >= GLOBE_MIN_DIST && !this.autoGlobeDone) {
            this.autoGlobeDone = true;
            setTimeout(() => {
              if (this.arriveOpen && this.arView === 'flat') this.setArView('globe');
            }, 420);
          }
        }
      }
      const W = this.arMapCanvas.width, H = this.arMapCanvas.height;
      const box = this.arBox || { cx: 0, cz: 0, sx: 20000, sz: 20000 };
      const k = Math.min(W / box.sx, H / box.sz);
      const pts = this.track.pts;
      const ease = 1 - Math.pow(1 - this.replayT, 2.2);
      const count = Math.max(2, Math.round(pts.length * (this.replayActive || ease < 1 ? ease : 1)));
      const head = pts[Math.min(pts.length - 1, count - 1)];
      const cssW = this.arMapCanvas.clientWidth || 640;
      this._drawMap(this.arMapCtx, {
        W, H, k, cx: box.cx, cz: box.cz, rot: 0,
        uiScale: W / cssW,
        count,
        drawTrack: true,
        headWorld: ease < 0.999 ? head : null,
        plane: ease < 0.999 && head ? { x: head.x, z: head.z, fixedCenter: false } : null,
        planeRot: head ? -head.h : 0,
        planeScale: 1.5,
        lineW: 2.2,
        labels: true,
        compass: true,
        endPoint: ease >= 0.999 ? pts[pts.length - 1] : null,
      });
    }
  }

  hideArrival() {
    this.arriveOpen = false;
    this.replayActive = false;
    if (this.globe) this.globe.hide();
    this.arLabels.classList.add('hidden');
  }

  continueFlight() {
    this.hideArrival();
    this.closeModal();
  }

  // ---------------- 导出 PNG ----------------
  exportPNG(fromArrival = false) {
    if (!this.sc || this.track.pts.length < 2) {
      this.onToast('航迹还太短，飞一段后再导出吧');
      return;
    }
    const S = 1800;
    const c = createCanvas(S, S);
    const g = c.getContext('2d');
    g.fillStyle = '#11161d'; g.fillRect(0, 0, S, S);

    const mapY = 210, mapH = 1350, mapW = 1350, mapX = (S - mapW) / 2;
    let k, cx, cz;
    const pts = this.track.pts;
    if (fromArrival && this.arBox) {
      cx = this.arBox.cx; cz = this.arBox.cz;
      k = Math.min(mapW / this.arBox.sx, mapH / this.arBox.sz);
    } else {
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
        if (p.z < minZ) minZ = p.z; if (p.z > maxZ) maxZ = p.z;
      }
      cx = (minX + maxX) / 2; cz = (minZ + maxZ) / 2;
      k = Math.min(mapW / Math.max(8000, (maxX - minX) * 1.25), mapH / Math.max(8000, (maxZ - minZ) * 1.25));
    }

    const off = createCanvas(mapW, mapH);
    const og = off.getContext('2d');
    this._drawMap(og, { W: mapW, H: mapH, k, cx, cz, rot: 0, uiScale: 2, lineW: 1.9, labels: true, compass: true, endPoint: pts[pts.length - 1] });
    g.drawImage(off, mapX, mapY);

    g.strokeStyle = 'rgba(226,178,120,0.45)'; g.lineWidth = 2;
    g.strokeRect(mapX, mapY, mapW, mapH);

    g.fillStyle = '#f0f3f6'; g.font = '700 40px "Chakra Petch", sans-serif';
    g.fillText('TAILWIND · 飞行航图', mapX, 108);
    g.fillStyle = '#e2b278'; g.font = '600 24px sans-serif';
    g.fillText(`${this.sc.name}  ·  机场 ${this.ap.name} ${this.ap.code}`, mapX, 156);
    g.fillStyle = '#8e99a5'; g.font = '500 20px "Chakra Petch", sans-serif';
    g.textAlign = 'right';
    g.fillText(`${(this.S.travel / 1000).toFixed(1)} km  /  ${fmtMin(this.S.flightSec)}`, mapX + mapW, 152);
    g.textAlign = 'left';

    // 图例与坐标
    const ly = mapY + mapH + 66;
    let lx = mapX;
    g.font = '500 22px sans-serif';
    const lg = g.createLinearGradient(lx, 0, lx + 28, 0);
    lg.addColorStop(0, '#62c3f2'); lg.addColorStop(0.5, '#efb45c'); lg.addColorStop(1, '#f58e2a');
    g.strokeStyle = lg; g.lineWidth = 6; g.lineCap = 'round';
    g.beginPath(); g.moveTo(lx + 3, ly - 7); g.lineTo(lx + 27, ly - 7); g.stroke();
    g.fillStyle = '#d4dce4'; g.fillText('飞行航迹', lx + 38, ly);
    lx += g.measureText('飞行航迹').width + 94;
    const legend = [['#93b9d1', '起点 A'], ['#e2b278', '终点 B'], ['#bfe0f5', `机场 ${this.ap.code}`]];
    for (const [col, label] of legend) {
      g.fillStyle = col; g.beginPath(); g.arc(lx + 8, ly - 7, 7, 0, Math.PI * 2); g.fill();
      g.fillStyle = '#d4dce4'; g.fillText(label, lx + 24, ly);
      lx += g.measureText(label).width + 74;
    }
    g.fillStyle = '#7e8a96'; g.font = '500 18px sans-serif';
    g.fillText('二维环面周期世界 · 49.152 km × 49.152 km  ·  尾风 TAILWIND 生成', mapX, ly + 46);

    const a = document.createElement('a');
    a.download = `tailwind-map-${this.sc.id}-${Date.now()}.png`;
    a.href = c.toDataURL('image/png');
    a.click();
    this.onToast('航图 PNG 已导出');
  }
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawPill(ctx, x, y, text, color) {
  ctx.save();
  ctx.font = '600 11.5px "Chakra Petch", "Microsoft YaHei", sans-serif';
  const w = ctx.measureText(text).width + 18, h = 22;
  ctx.fillStyle = 'rgba(14, 19, 26, 0.88)';
  roundRect(ctx, x, y - h / 2, w, h, h / 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.fillStyle = color; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
  ctx.fillText(text, x + 9, y + 0.5);
  ctx.restore();
}

function drawChevron(ctx, x, y, rot, s = 1) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.moveTo(0, -9);
  ctx.lineTo(6.5, 7);
  ctx.lineTo(0, 3.6);
  ctx.lineTo(-6.5, 7);
  ctx.closePath();
  ctx.fillStyle = '#f6c383';
  ctx.strokeStyle = '#10151b';
  ctx.lineWidth = 1.8;
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}

function drawCompass(ctx, cx, cy, rot) {
  ctx.save();
  ctx.beginPath(); ctx.arc(cx, cy, 22, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(13,18,25,0.84)'; ctx.fill();
  ctx.strokeStyle = 'rgba(226,178,120,0.32)'; ctx.lineWidth = 1.3; ctx.stroke();
  ctx.beginPath(); ctx.arc(cx, cy, 15.5, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(255,255,255,0.09)'; ctx.lineWidth = 1; ctx.stroke();
  const labels = [['N', rot], ['E', rot + Math.PI / 2], ['S', rot + Math.PI], ['W', rot + Math.PI * 1.5]];
  ctx.font = '600 10.5px "Chakra Petch", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const [t, a] of labels) {
    ctx.fillStyle = t === 'N' ? '#e2b278' : 'rgba(214,224,234,0.78)';
    ctx.fillText(t, cx + Math.sin(a) * 12.2, cy - Math.cos(a) * 12.2);
  }
  ctx.fillStyle = '#e2b278';
  ctx.beginPath(); ctx.arc(cx, cy, 1.6, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

function drawScaleBar(ctx, k, W, H, small) {
  const cands = [1000, 2000, 5000, 10000, 20000, 50000];
  let pick = cands[0];
  for (const c of cands) { if (c * k >= (small ? 40 : 55)) { pick = c; break; } pick = c; }
  const w = pick * k;
  const x = small ? 24 : 32, y = H - (small ? 22 : 22);
  ctx.save();
  ctx.font = `${small ? 600 : 600} ${small ? 11 : 13}px "Chakra Petch", sans-serif`;
  const label = pick >= 1000 ? `${pick / 1000} km` : `${pick} m`;
  const tw = Math.max(w, ctx.measureText(label).width);
  ctx.fillStyle = 'rgba(12,16,22,0.68)';
  roundRect(ctx, x - 8, y - (small ? 29 : 33), tw + 16, small ? 36 : 40, 7);
  ctx.fill();
  ctx.strokeStyle = 'rgba(235,242,248,0.88)'; ctx.lineWidth = small ? 1.6 : 2;
  ctx.beginPath();
  ctx.moveTo(x, y - 4); ctx.lineTo(x, y); ctx.lineTo(x + w, y); ctx.lineTo(x + w, y - 4);
  ctx.stroke();
  ctx.fillStyle = 'rgba(235,242,248,0.95)';
  ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  ctx.fillText(label, x, y - 9);
  ctx.restore();
}

function fmtMin(sec) {
  sec = Math.max(0, Math.round(sec));
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.round(sec % 60);
  return h ? `${h}h ${String(m).padStart(2, '0')}m` : m ? `${m}m ${String(s).padStart(2, '0')}s` : `${s}s`;
}
