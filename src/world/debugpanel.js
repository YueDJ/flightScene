// 山海界 · 坐标调试面板 (M3)
// 按 C 呼出: 左侧为实时状态读数 (飞机 / 相机 / 世界采样), 右侧可输入经纬度/高度/航向/空速 直接传送。
export class DebugPanel {
  constructor({ onTeleport = null, onGround = null } = {}) {
    this.onTeleport = onTeleport;
    this.onGround = onGround;
    this.open = false;
    this._build();
  }

  _build() {
    const el = document.createElement('div');
    el.id = 'dbg';
    el.style.display = 'none';
    el.innerHTML = `
      <div class="dbg-head">
        <span>坐标调试 <i>DEBUG</i></span>
        <button class="dbg-x" id="dbgClose" title="关闭 (C / Esc)">×</button>
      </div>
      <div class="dbg-live" id="dbgLive">—</div>
      <div class="dbg-form">
        <label>纬度 lat<input id="dbgLat" type="number" step="0.01" value="41.5"></label>
        <label>经度 lon<input id="dbgLon" type="number" step="0.01" value="42"></label>
        <label>高度 alt (m)<input id="dbgAlt" type="number" step="10" value="1500"></label>
        <label>航向 hdg (°)<input id="dbgHdg" type="number" step="1" value="0"></label>
        <label>空速 (m/s)<input id="dbgSpd" type="number" step="1" value="55"></label>
      </div>
      <div class="dbg-btns">
        <button id="dbgGo" class="pri">传送并飞行</button>
        <button id="dbgDrop">落到地面</button>
        <button id="dbgCopy">复制坐标</button>
      </div>
      <div class="dbg-note" id="dbgNote">输入经纬度后回车即可传送; 面板打开时不影响飞行。</div>`;
    document.body.appendChild(el);
    this.el = el;
    const q = (id) => el.querySelector('#' + id);
    this.f = { lat: q('dbgLat'), lon: q('dbgLon'), alt: q('dbgAlt'), hdg: q('dbgHdg'), spd: q('dbgSpd') };
    this.live = q('dbgLive');
    this.note = q('dbgNote');
    this.open = false;

    q('dbgClose').addEventListener('click', () => this.close());
    q('dbgGo').addEventListener('click', () => this._go());
    q('dbgDrop').addEventListener('click', () => {
      if (this.onGround) this.onGround(this._vals());
    });
    q('dbgCopy').addEventListener('click', () => {
      const s = this._copyStr || '';
      const done = () => this._msg('已复制: ' + s);
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(s).then(done, () => this._fallbackCopy(s, done));
      else this._fallbackCopy(s, done);
    });
    for (const k of Object.keys(this.f)) {
      this.f[k].addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); this._go(); }
        else if (e.key === 'Escape') { e.stopPropagation(); this.close(); }
      });
    }
  }

  _vals() {
    const num = (el, d) => { const v = parseFloat(el.value); return Number.isFinite(v) ? v : d; };
    return { lat: num(this.f.lat, 0), lon: num(this.f.lon, 0), alt: num(this.f.alt, 1500), hdg: num(this.f.hdg, 0), spd: num(this.f.spd, 55) };
  }

  _go() {
    const v = this._vals();
    if (this.onTeleport) this.onTeleport(v);
    this._msg(`已传送至 ${v.lat.toFixed(2)}°, ${v.lon.toFixed(2)}° · ${Math.round(v.alt)} m`);
  }

  _fallbackCopy(s, done) {
    const ta = document.createElement('textarea');
    ta.value = s; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); done(); } catch (_) { this._msg('复制失败，请手动选择文本'); }
    document.body.removeChild(ta);
  }

  _msg(s) { if (this.note) { this.note.textContent = s; this._msgT = performance.now(); } }

  // 由主循环注入: 当前飞机坐标回填输入框 (不覆盖正在编辑的字段)
  setFields({ lat, lon, alt, hdg, spd }) {
    const set = (el, v, digits) => { if (document.activeElement !== el) el.value = digits ? v.toFixed(digits) : Math.round(v); };
    if (lat != null) set(this.f.lat, lat, 3);
    if (lon != null) set(this.f.lon, lon, 3);
    if (alt != null) set(this.f.alt, alt, 0);
    if (hdg != null) set(this.f.hdg, hdg, 0);
    if (spd != null) set(this.f.spd, spd, 0);
  }

  setLive(html, copyStr) { if (this.live) this.live.innerHTML = html; if (copyStr != null) this._copyStr = copyStr; }
  setLiveCopy(s) { this._copyStr = s; }

  show() {
    this.open = true;
    this.el.style.display = 'block';
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.el.style.display = 'none';
    if (document.activeElement && this.el.contains(document.activeElement)) document.activeElement.blur();
  }

  toggle() {
    if (this.open) { this.close(); return false; }
    this.show(); return true;
  }
}
