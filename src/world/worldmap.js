// 山海界 · 航图叠加层 (M1)
// 底图 world/aurelia_map.png (等距圆柱), 叠加起降点 / 地点 / 本机位置; 支持缩放、平移、点击起降点飞往。
const DEG = Math.PI / 180;

export class WorldMap {
  constructor({ airports = [], places = [], wonders = [], onPick = null, onPickWonder = null, mapUrl = './world/aurelia_map.png' }) {
    this.mapUrl = mapUrl;
    this.airports = airports;
    this.places = places;
    // M32: 奇观标记 (wonders 带 cx/cy/cz 单位方向 → 转经纬度)
    this.wonders = (wonders || []).map((w) => (w.lat != null ? w : Object.assign({}, w, {
      lat: Math.asin(Math.max(-1, Math.min(1, w.cy))) * 180 / Math.PI, lon: Math.atan2(w.cx, w.cz) * 180 / Math.PI,
    })));
    this.onPick = onPick;
    this.onPickWonder = onPickWonder;
    this.open = false;
    this.hover = null;
    this.plane = { lat: 0, lon: 0, bearing: 0, name: '' };
    this.view = { cx: 0.5, cy: 0.5, z: 1 }; // 图像归一化中心 + 缩放
    this.img = null;
    this._drag = null;
    this._build();
  }

  _build() {
    const el = document.createElement('div');
    el.id = 'wm';
    el.style.display = 'none';
    el.innerHTML = `
      <div class="wm-box">
        <div class="wm-head">
          <div class="wm-title">山海界 · 航图 <span>SHANHAI CHART</span></div>
          <div class="wm-sub" id="wmSub">滚轮缩放 · 拖拽平移 · 点击起降点 / 奇观飞往 · <b>M / Esc</b> 关闭</div>
        </div>
        <div class="wm-stage"><canvas id="wmCanvas"></canvas></div>
        <div class="wm-legend"><i class="d ap"></i>起降点 <i class="d pl"></i>地点 <span style="color:#86e0c6">◆</span> 奇观 <i class="d me"></i>本机 · 底图 2048×1024 等距圆柱投影</div>
      </div>`;
    document.body.appendChild(el);
    this.el = el;
    this.canvas = el.querySelector('#wmCanvas');
    this.ctx = this.canvas.getContext('2d');
    const img = new Image();
    img.onload = () => { this.img = img; if (this.open) this._draw(); };
    img.src = this.mapUrl;

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = this.canvas.getBoundingClientRect();
      const mx = (e.clientX - r.left) / r.width, my = (e.clientY - r.top) / r.height;
      const z0 = this.view.z, z1 = Math.min(12, Math.max(1, z0 * Math.exp(-e.deltaY * 0.0014)));
      if (z1 === z0) return;
      // 以光标为中心缩放
      this.view.cx = mx + (this.view.cx - mx) * (z0 / z1);
      this.view.cy = my + (this.view.cy - my) * (z0 / z1);
      this.view.z = z1;
      this._clampView();
      this._draw();
    }, { passive: false });
    this.canvas.addEventListener('pointerdown', (e) => {
      this._drag = { x: e.clientX, y: e.clientY, cx: this.view.cx, cy: this.view.cy, moved: 0 };
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      const r = this.canvas.getBoundingClientRect();
      if (this._drag) {
        const dx = e.clientX - this._drag.x, dy = e.clientY - this._drag.y;
        this._drag.moved = Math.max(this._drag.moved, Math.abs(dx) + Math.abs(dy));
        if (this.view.z > 1) {
          const k = this.view.z / r.width;
          this.view.cx = this._drag.cx - dx * k; this.view.cy = this._drag.cy - dy * k * (r.width / r.height) * 0.5;
          this._clampView(); this._draw();
        }
        return;
      }
      const h = this._hit(e.clientX - r.left, e.clientY - r.top, r);
      const hh = h ? (h.ap || h.wd || null) : null;
      if (hh !== this.hover) { this.hover = hh; this.canvas.style.cursor = hh ? 'pointer' : 'grab'; this._draw(); }
    });
    const up = (e) => {
      if (!this._drag) return;
      try { this.canvas.releasePointerCapture(e.pointerId); } catch (_) { /* */ }
      const moved = this._drag.moved; this._drag = null;
      if (moved < 5) {
        const r = this.canvas.getBoundingClientRect();
        const h = this._hit(e.clientX - r.left, e.clientY - r.top, r);
        if (h && h.ap && this.onPick) this.onPick(h.ap);
        else if (h && h.wd && this.onPickWonder) this.onPickWonder(h.wd);
      }
    };
    this.canvas.addEventListener('pointerup', up);
    this.canvas.addEventListener('pointercancel', () => { this._drag = null; });
    window.addEventListener('resize', () => { if (this.open) this._resize(); });
  }

  _resize() {
    const stage = this.el.querySelector('.wm-stage');
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = stage.clientWidth, h = stage.clientHeight;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.canvas.style.width = w + 'px'; this.canvas.style.height = h + 'px';
    this._dpr = dpr; this._w = w; this._h = h;
  }

  _clampView() {
    const z = this.view.z;
    const hx = 0.5 / z, hy = 0.5 / z;
    this.view.cx = Math.min(1 - hx, Math.max(hx, this.view.cx));
    this.view.cy = Math.min(1 - hy, Math.max(hy, this.view.cy));
  }

  setAircraft(lat, lon, bearingDeg, name = '') {
    this.plane.lat = lat; this.plane.lon = lon; this.plane.bearing = bearingDeg; this.plane.name = name;
    if (this.open) this._draw();
  }

  // 图像归一化坐标 (u∈[0,1] 自西向东, v∈[0,1] 自北向南) → 画布 CSS 像素
  _toScreen(u, v) {
    const z = this.view.z, w = this._w, h = this._h;
    const iw = Math.max(w, h * 2), ih = iw * 0.5; // 底图 2:1, 铺满视口
    const x = w * 0.5 + (u - this.view.cx) * iw * z;
    const y = h * 0.5 + (v - this.view.cy) * ih * z;
    return [x, y];
  }
  _llToUV(lat, lon) { return [(lon + 180) / 360, (90 - lat) / 180]; }

  _hit(px, py, rect) {
    const sx = px, sy = py;
    let best = null, bd = 16;
    for (const ap of this.airports) {
      const [u, v] = this._llToUV(ap.lat, ap.lon);
      const [x, y] = this._toScreen(u, v);
      const d = Math.hypot(x - sx, y - sy);
      if (d < bd) { bd = d; best = { ap, x, y }; }
    }
    for (const wd of this.wonders) {
      const [u, v] = this._llToUV(wd.lat, wd.lon);
      const [x, y] = this._toScreen(u, v);
      const d = Math.hypot(x - sx, y - sy);
      if (d < bd) { bd = d; best = { wd, x, y }; }
    }
    return best;
  }

  openMap() {
    this.open = true;
    this.el.style.display = 'flex';
    this._resize();
    this._draw();
  }
  close() {
    this.open = false; this.el.style.display = 'none'; this._drag = null;
  }

  _draw() {
    const g = this.ctx, w = this._w, h = this._h, dpr = this._dpr || 1;
    if (!g || !w) return;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#06101c'; g.fillRect(0, 0, w, h);
    const z = this.view.z;
    if (this.img) {
      const iw = Math.max(w, h * 2), ih = iw * 0.5;
      const x0 = w * 0.5 - this.view.cx * iw * z, y0 = h * 0.5 - this.view.cy * ih * z;
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(this.img, x0, y0, iw * z, ih * z);
      // 经纬网 (30°)
      g.strokeStyle = 'rgba(160,200,235,0.13)'; g.lineWidth = 1; g.beginPath();
      for (let lon = -180; lon <= 180; lon += 30) { const [x] = this._toScreen((lon + 180) / 360, 0); g.moveTo(x, Math.max(0, y0)); g.lineTo(x, Math.min(h, y0 + ih * z)); }
      for (let lat = -60; lat <= 60; lat += 30) { const [, y] = this._toScreen(0, (90 - lat) / 180); g.moveTo(Math.max(0, x0), y); g.lineTo(Math.min(w, x0 + iw * z), y); }
      g.stroke();
      // 赤道稍亮
      const [, ye] = this._toScreen(0, 0.5);
      g.strokeStyle = 'rgba(231,196,143,0.18)'; g.beginPath(); g.moveTo(Math.max(0, x0), ye); g.lineTo(Math.min(w, x0 + iw * z), ye); g.stroke();
    }
    const names = z > 1.35;
    // 地点
    for (const pl of this.places) {
      const [x, y] = this._toScreen(...this._llToUV(pl.lat, pl.lon));
      if (x < -20 || x > w + 20 || y < -20 || y > h + 20) continue;
      g.save(); g.translate(x, y); g.rotate(Math.PI / 4);
      g.fillStyle = 'rgba(231,196,143,0.92)'; g.fillRect(-3.5, -3.5, 7, 7);
      g.strokeStyle = 'rgba(10,16,24,0.8)'; g.lineWidth = 1; g.strokeRect(-3.5, -3.5, 7, 7);
      g.restore();
      if (z > 1.15) { g.font = '11px "Microsoft YaHei", sans-serif'; g.fillStyle = 'rgba(240,215,170,0.92)'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.fillText(pl.name, x + 8, y); }
    }
    // 奇观 (M32): 青绿菱形 + 名称
    for (let wi = 0; wi < this.wonders.length; wi++) {
      const wd = this.wonders[wi];
      const [x, y] = this._toScreen(...this._llToUV(wd.lat, wd.lon));
      if (x < -20 || x > w + 20 || y < -20 || y > h + 20) continue;
      const hov = this.hover === wd;
      const r = hov ? 7.6 : 5.8;
      g.save(); g.translate(x, y); g.rotate(Math.PI / 4);
      g.fillStyle = hov ? '#e6fff8' : '#7fe8cc';
      g.fillRect(-r, -r, r * 2, r * 2);
      g.lineWidth = 1.2; g.strokeStyle = 'rgba(8,26,22,0.85)'; g.strokeRect(-r, -r, r * 2, r * 2);
      g.restore();
      {
        // 奇观名常显; 上下交错偏移避免相邻两处 (不姜大峡谷/皓雪群峰) 标签重叠
        const dy = wi === 2 ? 27 : ((wi % 2) ? 13 : -13);
        g.font = 'bold 11.5px "Microsoft YaHei", sans-serif'; g.textAlign = 'left'; g.textBaseline = 'middle';
        g.lineWidth = 3; g.strokeStyle = 'rgba(4,16,14,0.88)'; g.strokeText(wd.name, x + 10, y + dy);
        g.fillStyle = hov ? '#f2fffb' : '#baf6e5'; g.fillText(wd.name, x + 10, y + dy);
      }
    }
    // 起降点
    g.textBaseline = 'middle';
    for (const ap of this.airports) {
      const [x, y] = this._toScreen(...this._llToUV(ap.lat, ap.lon));
      if (x < -30 || x > w + 30 || y < -30 || y > h + 30) continue;
      const hov = this.hover === ap;
      const r = hov ? 6.5 : 4.5;
      g.beginPath(); g.arc(x, y, r + 2.5, 0, Math.PI * 2); g.fillStyle = 'rgba(8,14,22,0.72)'; g.fill();
      g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fillStyle = hov ? '#ffe2a8' : '#ff8d6b'; g.fill();
      g.lineWidth = 1.2; g.strokeStyle = 'rgba(255,240,220,0.85)'; g.stroke();
      if (names || hov) {
        g.font = '11.5px "Microsoft YaHei", sans-serif'; g.textAlign = 'left';
        const label = ap.name + (ap.code ? ' · ' + ap.code : '');
        g.lineWidth = 3; g.strokeStyle = 'rgba(6,12,20,0.82)'; g.strokeText(label, x + 9, y + 0.5);
        g.fillStyle = hov ? '#fff2d6' : '#e6eef6'; g.fillText(label, x + 9, y + 0.5);
      }
    }
    // 本机
    {
      const [x, y] = this._toScreen(...this._llToUV(this.plane.lat, this.plane.lon));
      g.save(); g.translate(x, y); g.rotate(this.plane.bearing * DEG);
      g.beginPath(); g.moveTo(0, -10); g.lineTo(6.5, 7); g.lineTo(0, 3.5); g.lineTo(-6.5, 7); g.closePath();
      g.fillStyle = '#7fe0ff'; g.fill(); g.lineWidth = 1.4; g.strokeStyle = 'rgba(6,20,30,0.9)'; g.stroke();
      g.restore();
      g.beginPath(); g.arc(x, y, 14, 0, Math.PI * 2); g.strokeStyle = 'rgba(127,224,255,0.35)'; g.lineWidth = 1.2; g.stroke();
    }
  }
}
