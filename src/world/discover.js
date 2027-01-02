// 山海界 · 探索发现系统 (M40)
//   · 发现: 飞抵胜景半径内 (低空/中空) → 电影感发现横幅 (题记 fade-in) + 钟磬声 + 永久记入图鉴 (localStorage)
//   · 指南针: 顶部罗盘丝带 (航向刻度 + 八方文字 + 胜景方位菱标), 下方显示最近胜景名称/方位/距离
//   · 图鉴 (J): 已发现胜景的题记卡片, 未发现显示方位与距离提示; 已发现可一键"前往"
import { bearingTo, distKmTo, compassWord } from './spots.js';

const $ = (id) => document.getElementById(id);
const STORE_KEY = 'tw.discovered.v1';
const wrap180 = (d) => ((d + 540) % 360) - 180;

export class Discover {
  constructor({ spots, Rkm, onFly, onSound, onToast }) {
    this.spots = spots;
    this.Rkm = Rkm;
    this.onFly = onFly;
    this.onSound = onSound;
    this.onToast = onToast;
    this.found = new Set();
    try { const raw = localStorage.getItem(STORE_KEY); if (raw) for (const id of JSON.parse(raw)) if (spots.some((s) => s.id === id)) this.found.add(id); } catch (_) { /* */ }
    this.t = 0; this.infoT = 0;
    this.compassOn = true;
    this._bannerTimer = 0;
    this.cv = $('compassCv');
    this.ctx = this.cv ? this.cv.getContext('2d') : null;
    if (this.cv) {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      this.dpr = dpr; this.CW = 600; this.CH = 58;
      this.cv.width = this.CW * dpr; this.cv.height = this.CH * dpr;
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this._bindJournal();
  }

  _save() { try { localStorage.setItem(STORE_KEY, JSON.stringify([...this.found])); } catch (_) { /* */ } }

  markFound(id, quiet) {
    const sp = this.spots.find((s) => s.id === id);
    if (!sp || this.found.has(id)) return false;
    this.found.add(id); this._save();
    if (!quiet) this._showBanner(sp);
    return true;
  }

  resetProgress() { this.found.clear(); this._save(); this._renderJournal(); }

  _showBanner(sp) {
    const el = $('disc'); if (!el) return;
    const k = el.querySelector('.disc-k'), n = el.querySelector('.disc-name'), kd = el.querySelector('.disc-kind'), l = el.querySelector('.disc-lore');
    if (k) k.textContent = '发 现';
    if (n) n.textContent = sp.name;
    if (kd) kd.textContent = sp.kind + ' · 已记入山海图鉴';
    if (l) l.textContent = sp.lore || '';
    el.classList.remove('show'); void el.offsetWidth; el.classList.add('show');
    if (this._bannerTimer) clearTimeout(this._bannerTimer);
    this._bannerTimer = setTimeout(() => el.classList.remove('show'), 6200);
    if (this.onSound) this.onSound('discover');
  }

  // 每帧 (或低频) 调用: dirCur 单位方向, headingDeg = HUD 航向
  update(dt, dirCur, headingDeg, altM, mode) {
    // 1) 发现检测 (飞行模式 + 低中空)
    this.t -= dt;
    if (this.t <= 0) {
      this.t = 0.25;
      if (mode === 'fly' && altM < 9000) {
        for (const sp of this.spots) {
          if (this.found.has(sp.id)) continue;
          if (distKmTo(dirCur, sp.x, sp.y, sp.z, this.Rkm) <= sp.r) {
            if (this.markFound(sp.id)) break;   // 一次只弹一条
          }
        }
      }
    }
    // 2) 指南针
    this._drawCompass(dirCur, headingDeg);
    this.infoT -= dt;
    if (this.infoT <= 0) {
      this.infoT = 0.25;
      this._updateInfo(dirCur, headingDeg);
    }
  }

  nearest(dirCur, onlyUndiscovered = false) {
    let best = null, bd = 1e9;
    for (const sp of this.spots) {
      if (onlyUndiscovered && this.found.has(sp.id)) continue;
      const d = distKmTo(dirCur, sp.x, sp.y, sp.z, this.Rkm);
      if (d < bd) { bd = d; best = sp; }
    }
    return best ? { sp: best, km: bd, brg: bearingTo(dirCur, best.x, best.y, best.z) } : null;
  }

  _updateInfo(dirCur, headingDeg) {
    const el = $('compassInfo'); if (!el) return;
    let n = this.nearest(dirCur, true);
    // 未发现胜景超过 400 km 就不再当"最近目标" (太远没有指引意义) → 退回显示最近胜景 (含已发现)
    if (!n || n.km > 400) n = this.nearest(dirCur, false);
    if (!n) { el.textContent = ''; return; }
    const rel = wrap180(n.brg - headingDeg);
    const arrow = Math.abs(rel) < 14 ? '▲' : (rel > 0 ? '▶' : '◀');
    const kmTxt = n.km >= 100 ? Math.round(n.km) + ' km' : (n.km >= 10 ? Math.round(n.km) : n.km.toFixed(1)) + ' km';
    const done = this.found.has(n.sp.id);
    el.innerHTML = `<i class="${done ? 'done' : ''}">${done ? '◆' : '◇'}</i><b>${n.sp.name}</b><span>${compassWord(n.brg)} · ${kmTxt}</span><em>${arrow}</em>`;
  }

  _drawCompass(dirCur, headingDeg) {
    const ctx = this.ctx; if (!ctx || !this.compassOn) return;
    const W = this.CW, H = this.CH, cx = W / 2;
    const SPAN = 112;            // 可见方位跨度 (度)
    const sc = W / SPAN;
    const h = ((headingDeg % 360) + 360) % 360;
    ctx.clearRect(0, 0, W, H);
    // 底: 渐变玻璃条 (两端淡出)
    const g = ctx.createLinearGradient(0, 0, W, 0);
    g.addColorStop(0.00, 'rgba(8,13,20,0)');
    g.addColorStop(0.12, 'rgba(8,13,20,0.42)');
    g.addColorStop(0.88, 'rgba(8,13,20,0.42)');
    g.addColorStop(1.00, 'rgba(8,13,20,0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 4, W, H - 8);
    // 中轴细线
    ctx.strokeStyle = 'rgba(231,196,143,0.18)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(0, 30.5); ctx.lineTo(W, 30.5); ctx.stroke();
    // 刻度
    const a0 = Math.ceil((h - SPAN / 2) / 5) * 5;
    for (let a = a0; a <= h + SPAN / 2; a += 5) {
      const x = cx + (a - h) * sc;
      if (x < -20 || x > W + 20) continue;
      const deg = ((a % 360) + 360) % 360;
      const fade = Math.max(0, 1 - Math.abs(a - h) / (SPAN / 2 + 6));
      const al = 0.25 + 0.65 * fade;
      const major = deg % 45 === 0;
      const mid = deg % 15 === 0;
      ctx.strokeStyle = major ? `rgba(242,232,210,${al})` : (mid ? `rgba(210,220,232,${al * 0.85})` : `rgba(190,205,220,${al * 0.5})`);
      ctx.lineWidth = major ? 1.6 : 1;
      const len = major ? 10 : (mid ? 7 : 4);
      ctx.beginPath(); ctx.moveTo(x, 30 - len); ctx.lineTo(x, 30); ctx.stroke();
      if (major || (deg % 30 === 0 && !major)) {
        let txt = null, big = false;
        if (deg === 0) { txt = '北'; big = true; }
        else if (deg === 90) { txt = '东'; big = true; }
        else if (deg === 180) { txt = '南'; big = true; }
        else if (deg === 270) { txt = '西'; big = true; }
        else if (deg % 45 === 0) txt = compassWord(deg);
        else if (deg % 30 === 0) txt = String(deg);
        if (txt) {
          ctx.font = big ? '600 15px "STZhongsong","Songti SC","SimSun",serif' : '500 11px "Microsoft YaHei",sans-serif';
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
          ctx.fillStyle = big ? `rgba(240,214,166,${Math.min(1, al + 0.15)})` : `rgba(214,224,236,${al * 0.9})`;
          ctx.fillText(txt, x, big ? 46 : 44);
        }
      }
    }
    // 中心指针 (向下的小金三角)
    ctx.fillStyle = '#f0d6a6';
    ctx.beginPath(); ctx.moveTo(cx, 32); ctx.lineTo(cx - 5, 24); ctx.lineTo(cx + 5, 24); ctx.closePath(); ctx.fill();
    // 胜景方位菱标
    for (const sp of this.spots) {
      const brg = bearingTo(dirCur, sp.x, sp.y, sp.z);
      const rel = wrap180(brg - h);
      const maxR = SPAN / 2 - 4;
      const clipped = Math.abs(rel) > maxR;
      const x = cx + Math.max(-maxR, Math.min(maxR, rel)) * sc;
      const found = this.found.has(sp.id);
      const km = distKmTo(dirCur, sp.x, sp.y, sp.z, this.Rkm);
      const near = Math.max(0.35, 1 - Math.abs(rel) / (SPAN * 0.8));
      ctx.save();
      ctx.translate(x, 12);
      ctx.rotate(Math.PI / 4);
      ctx.fillStyle = found ? `rgba(150,214,238,${0.45 + 0.5 * near})` : `rgba(240,200,132,${(clipped ? 0.4 : 0.55) + 0.45 * near})`;
      const s = km < 30 && !clipped ? 4.6 : 3.4;
      ctx.fillRect(-s / 2, -s / 2, s, s);
      ctx.restore();
    }
  }

  /* ---------------- 图鉴 (J) ---------------- */
  _bindJournal() {
    const jn = $('journal'); if (!jn) return;
    const close = jn.querySelector('.jn-close'); if (close) close.addEventListener('click', () => this.closeJournal());
    jn.addEventListener('pointerdown', (e) => { if (e.target === jn) this.closeJournal(); });
  }
  get open() { const j = $('journal'); return !!(j && j.classList.contains('open')); }
  openJournal() {
    const j = $('journal'); if (!j) return;
    this._renderJournal();
    j.classList.add('open');
    if (this.onOpenChange) this.onOpenChange(true);
  }
  closeJournal() {
    const j = $('journal'); if (!j) return;
    if (!j.classList.contains('open')) return;
    j.classList.remove('open');
    if (this.onOpenChange) this.onOpenChange(false);
  }
  toggleJournal() { if (this.open) this.closeJournal(); else this.openJournal(); }

  _renderJournal() {
    const list = $('jnList'); if (!list) return;
    const cur = this._lastDir;
    const total = this.spots.length, got = this.found.size;
    const cnt = $('jnCount'); if (cnt) cnt.textContent = `${got} / ${total}`;
    const pct = $('jnBar'); if (pct) pct.style.width = Math.round(got / total * 100) + '%';
    const parts = [];
    for (const sp of this.spots) {
      const has = this.found.has(sp.id);
      let meta = sp.kind;
      if (!has && cur) {
        const km = distKmTo(cur, sp.x, sp.y, sp.z, this.Rkm);
        const brg = bearingTo(cur, sp.x, sp.y, sp.z);
        meta = `方位 ${compassWord(brg)} · 约 ${km >= 1000 ? Math.round(km / 10) * 10 : Math.round(km)} km`;
      }
      parts.push(
        `<div class="jn-card ${has ? 'got' : 'miss'}">` +
        `<div class="jn-kind">${meta}</div>` +
        `<div class="jn-name">${has ? sp.name : '未 知 之 境'}</div>` +
        `<div class="jn-lore">${has ? (sp.lore || '') : '尚无人抵达。循罗盘所示的方位前行，或许能揭开它的名字。'}</div>` +
        (has ? `<button class="jn-go" data-id="${sp.id}" type="button">前往此处</button>` : '') +
        `</div>`
      );
    }
    list.innerHTML = parts.join('');
    list.querySelectorAll('.jn-go').forEach((b) => {
      b.addEventListener('click', () => {
        const sp = this.spots.find((s) => s.id === b.dataset.id);
        this.closeJournal();
        if (sp && this.onFly) this.onFly(sp);
      });
    });
  }
  // 供图鉴显示"未发现胜景"的方位/距离 (外部低频写入 dirCur)
  setDir(dirCur) { this._lastDir = dirCur; }
}
