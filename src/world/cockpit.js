// 山海界 · 塞斯纳 172 座舱视角叠加 (M18)
// 仅在座舱相机档位显示: 轻量化窗框/支柱 + 仪表板 (人工地平仪 / 空速 / 高度 / 航向 / 升降率 / 油门 / 襟翼)
// 全部为 DOM/SVG (不占 WebGL 绘制调用), pointer-events:none 不影响鼠标环视。
export class Cockpit {
  constructor() {
    const el = document.createElement('div');
    el.id = 'cockpit';
    el.style.cssText = 'position:fixed;inset:0;z-index:18;pointer-events:none;display:none;overflow:hidden;'
      + 'font:11px/1.2 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:#e6f0e8;';
    el.innerHTML = `
      <div id="cp-frame" style="position:absolute;inset:0;">
        <div style="position:absolute;left:0;right:0;top:0;height:3.2%;background:linear-gradient(#171b1f,#2a3036);border-bottom:1px solid #0c0f12;"></div>
        <div style="position:absolute;left:0;top:0;bottom:22%;width:3.6%;background:linear-gradient(90deg,#1b2025,#2c333a);border-right:1px solid #0c0f12;"></div>
        <div style="position:absolute;right:0;top:0;bottom:22%;width:3.6%;background:linear-gradient(270deg,#1b2025,#2c333a);border-left:1px solid #0c0f12;"></div>
        <div style="position:absolute;left:44%;top:0;bottom:22%;width:1.1%;background:linear-gradient(90deg,rgba(20,24,28,.9),rgba(45,52,58,.75));"></div>
      </div>
      <div id="cp-panel" style="position:absolute;left:0;right:0;bottom:0;height:22%;background:linear-gradient(#252c32 0%,#171c21 18%,#101418 100%);border-top:2px solid #39434b;display:flex;align-items:center;justify-content:center;gap:2.4vw;padding:0 4vw;box-shadow:0 -8px 28px rgba(0,0,0,.45);">
        <div style="width:13%;min-width:96px;text-align:center;">
          <div style="font-size:9px;letter-spacing:1px;color:#9fb0b8">IAS · kt</div>
          <div id="cp-ias" style="font-size:24px;font-weight:700;color:#f2f6f8">--</div>
          <div id="cp-st" style="font-size:9px;color:#8fd6a8">平飞</div>
        </div>
        <svg id="cp-adi" viewBox="0 0 100 100" style="width:11%;min-width:88px;height:auto;border-radius:50%;border:3px solid #3a434a;background:#16222c;box-shadow:inset 0 0 12px #000;">
          <defs><clipPath id="cp-clip"><circle cx="50" cy="50" r="47"/></clipPath></defs>
          <g clip-path="url(#cp-clip)">
            <g id="cp-horizon">
              <rect x="-60" y="-60" width="220" height="110" fill="#3b78a8"/>
              <rect x="-60" y="50" width="220" height="110" fill="#7a5a3c"/>
              <line x1="-60" y1="50" x2="160" y2="50" stroke="#f4f6f2" stroke-width="1.6"/>
              <line x1="20" y1="30" x2="80" y2="30" stroke="#dce8ef" stroke-width="0.7" opacity=".7"/>
              <line x1="20" y1="70" x2="80" y2="70" stroke="#dce8ef" stroke-width="0.7" opacity=".7"/>
            </g>
            <line x1="22" y1="50" x2="40" y2="50" stroke="#ffd24a" stroke-width="2.4"/>
            <line x1="60" y1="50" x2="78" y2="50" stroke="#ffd24a" stroke-width="2.4"/>
            <circle cx="50" cy="50" r="2.2" fill="#ffd24a"/>
          </g>
        </svg>
        <div style="width:13%;min-width:96px;text-align:center;">
          <div style="font-size:9px;letter-spacing:1px;color:#9fb0b8">ALT · m</div>
          <div id="cp-alt" style="font-size:24px;font-weight:700;color:#f2f6f8">--</div>
          <div id="cp-vs" style="font-size:10px;color:#b8c8d0">+0.0 m/s</div>
        </div>
        <div style="width:13%;min-width:96px;text-align:center;">
          <div style="font-size:9px;letter-spacing:1px;color:#9fb0b8">HDG · °</div>
          <div id="cp-hdg" style="font-size:24px;font-weight:700;color:#f2f6f8">--</div>
          <div id="cp-bank" style="font-size:10px;color:#b8c8d0">坡度 0°</div>
        </div>
        <div style="width:15%;min-width:110px;text-align:center;">
          <div style="font-size:9px;letter-spacing:1px;color:#9fb0b8">THR / FLAP</div>
          <div style="height:8px;background:#0c1014;border:1px solid #3a434a;margin:6px 0 4px;border-radius:3px;overflow:hidden;">
            <div id="cp-thr" style="height:100%;width:0%;background:linear-gradient(90deg,#48a86a,#d7c452);"></div>
          </div>
          <div id="cp-flap" style="font-size:10px;color:#b8c8d0">襟翼 0°</div>
        </div>
      </div>`;
    document.body.appendChild(el);
    this.el = el;
    this.on = false;
    this.q = {
      ias: el.querySelector('#cp-ias'), alt: el.querySelector('#cp-alt'), hdg: el.querySelector('#cp-hdg'),
      vs: el.querySelector('#cp-vs'), st: el.querySelector('#cp-st'), bank: el.querySelector('#cp-bank'),
      thr: el.querySelector('#cp-thr'), flap: el.querySelector('#cp-flap'), hor: el.querySelector('#cp-horizon'),
    };
  }

  show(on) {
    this.on = !!on;
    this.el.style.display = this.on ? 'block' : 'none';
  }

  update(st) {
    if (!this.on || !st) return;
    const q = this.q;
    q.ias.textContent = Math.round(st.kias || 0);
    q.alt.textContent = Math.round(st.alt || 0);
    q.hdg.textContent = String(Math.round(((st.hdg % 360) + 360) % 360)).padStart(3, '0');
    const vs = st.vs || 0;
    q.vs.textContent = (vs >= 0 ? '+' : '') + vs.toFixed(1) + ' m/s';
    q.st.textContent = st.status || '';
    q.st.style.color = (st.stall >= 0.4 || st.kias > 160) ? '#ff8a7a' : '#8fd6a8';
    q.bank.textContent = '坡度 ' + Math.round(st.bank || 0) + '°';
    q.thr.style.width = Math.round((st.throttle || 0) * 100) + '%';
    q.flap.textContent = '襟翼 ' + [(0), 10, 20, 30][st.flaps || 0] + '°';
    const pitch = Math.max(-25, Math.min(25, (st.gamma || 0) * 57.3));
    const bank = st.bank || 0;
    q.hor.setAttribute('transform', `rotate(${(-bank).toFixed(1)} 50 50) translate(0 ${(pitch * 0.62).toFixed(1)})`);
  }
}
