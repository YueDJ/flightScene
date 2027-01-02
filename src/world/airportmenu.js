// 山海界 · 起降点选择列表 (M3)
// 按 P 呼出; 显示全部简易起降点的代码/名称/坐标/海拔/跑道长度与道面, 支持搜索筛选; 点击即选为目的地。
const RAD = 180 / Math.PI;

export class AirportMenu {
  constructor({ airports = [], world = null, onPick = null }) {
    this.airports = airports;
    this.world = world;
    this.onPick = onPick;
    this.open = false;
    this.currentId = null;
    this._build();
  }

  _fmt(lat, lon) {
    return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
  }

  _build() {
    const el = document.createElement('div');
    el.id = 'apm';
    el.style.display = 'none';
    el.innerHTML = `
      <div class="apm-box">
        <div class="apm-head">
          <div class="apm-title">山海界 · 起降点 <span>AIRFIELDS</span></div>
          <input id="apmSearch" class="apm-search" placeholder="搜索 名称 / 代码 / 坐标…" autocomplete="off" spellcheck="false">
        </div>
        <div class="apm-list" id="apmList"></div>
        <div class="apm-foot">点击任一列即飞往该起降点 · 当前起降点显示「在此」 · <b>P / Esc</b> 关闭</div>
      </div>`;
    document.body.appendChild(el);
    this.el = el;
    this.list = el.querySelector('#apmList');
    this.search = el.querySelector('#apmSearch');

    const rows = [];
    for (const ap of this.airports) {
      const elv = (this.world && this.world.heightAt) ? Math.round(this.world.heightAt(ap.lat, ap.lon)) : 0;
      const surf = ap.surface === 'asphalt' ? '沥青' : '草地';
      const b = document.createElement('button');
      b.className = 'apm-row';
      b.dataset.id = ap.id;
      b.innerHTML = `
        <span class="apm-code">${ap.code || ap.id.toUpperCase()}</span>
        <span class="apm-main"><b>${ap.name}</b><i>${this._fmt(ap.lat, ap.lon)} · 海拔 ${elv} m</i></span>
        <span class="apm-meta">${ap.length || 1000} m · 跑道 ${String(Math.round(ap.heading || 0)).padStart(2, '0')}° · ${surf}</span>
        <span class="apm-cur"></span>`;
      b.addEventListener('click', () => {
        this.close();
        if (this.onPick) this.onPick(ap);
      });
      const text = (ap.name + ' ' + ap.code + ' ' + ap.id + ' ' + this._fmt(ap.lat, ap.lon) + ' ' + (ap.surface === 'asphalt' ? '沥青 asphalt' : '草地 grass')).toLowerCase();
      rows.push({ el: b, text, code: ap.code || '' });
      this.list.appendChild(b);
      b._ap = ap;
    }
    this.rows = rows;

    // 按代码分组排序 (西 → 东 / 北 → 南 无关, 按代码字母序更稳)
    rows.sort((a, b) => (a.code || '').localeCompare(b.code || ''));
    for (const r of rows) this.list.appendChild(r.el);

    this.search.addEventListener('input', () => this._filter());
    this.search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        const vis = this.rows.filter((r) => r.el.style.display !== 'none');
        if (vis.length) { const ap = vis[0].el._ap; this.close(); if (this.onPick) this.onPick(ap); }
      }
      if (e.key === 'Escape') { e.stopPropagation(); this.close(); if (this.onClose) this.onClose(); }
    });
  }

  _filter() {
    const q = this.search.value.trim().toLowerCase();
    for (const r of this.rows) r.el.style.display = (!q || r.text.includes(q)) ? '' : 'none';
  }

  setCurrent(id) {
    this.currentId = id;
    for (const r of this.rows) {
      const cur = r.el._ap.id === id;
      r.el.classList.toggle('cur', cur);
      r.el.querySelector('.apm-cur').textContent = cur ? '在此' : '';
    }
  }

  show() {
    this.open = true;
    this.el.style.display = 'flex';
    this._filter();
    this.search.value = '';
    this._filter();
    setTimeout(() => this.search.focus(), 30);
  }

  close() {
    if (!this.open) return;
    this.open = false;
    this.el.style.display = 'none';
    if (document.activeElement && this.el.contains(document.activeElement)) document.activeElement.blur();
  }

  toggle() { if (this.open) { this.close(); if (this.onClose) this.onClose(); } else this.show(); }
}
