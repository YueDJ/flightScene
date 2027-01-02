// 山海界 v2 · 场景物件包管理器（清单驱动 + 动态 import + 空闲分帧构建 + 预算/状态统计）
// 取代 v2 早期在 main.js 里"顶部静态 import 五个模块 + boot 时一次性同步构建"的做法：
//   · 清单 world/v2/scenes.json 声明每个物件包：id / module / export / args(符号名) / when / order / sync
//   · 运行时 fetch 清单 → 首次需要时（进入飞行）在空闲时段逐包 dynamic import + 构建，不阻塞启动与首帧
//   · 每个包独立 try/catch 隔离失败；记录构建耗时/对象数/状态；支持 sync 回调（河流带随时间/太阳更新）
//   · 新增场景物件 = 清单加一行 + 一个导出构建器的模块，不用改主循环
import * as THREE from 'three';
import { packLoader } from './packregistry.js';

export class SceneManager {
  constructor({ scene, ctx, manifestUrl = './world/v2/scenes.json' }) {
    this.scene = scene;
    this.ctx = ctx;
    this.manifestUrl = manifestUrl;
    this.group = new THREE.Group();
    this.group.name = 'v2-scenes';
    this.group.visible = false;
    scene.add(this.group);
    this.packs = [];
    this.byId = new Map();
    this._queue = [];
    this._started = false;
    this._loading = null;
    this.builtMs = 0;
  }

  async loadManifest() {
    try {
      const m = await (await fetch(this.manifestUrl)).json();
      this.packs = (m.packs || [])
        .filter((p) => p.enabled !== false)
        .slice()
        .sort((a, b) => (a.order || 0) - (b.order || 0))
        .map((p) => ({ ...p, status: 'pending', objects: 0, ms: 0, group: null, syncFn: null }));
      for (const p of this.packs) this.byId.set(p.id, p);
    } catch (e) {
      console.warn('[v2][scenes] 清单读取失败:', e && e.message);
      this.packs = [];
    }
    return this.packs;
  }

  // 进入飞行时调用；之后在空闲时段逐包构建
  start() {
    if (this._started) return;
    this._started = true;
    this._queue = this.packs.filter((p) => p.status === 'pending');
    this._pump();
  }

  _pump() {
    if (!this._queue.length) return;
    const idle = (fn) => {
      if (typeof requestIdleCallback === 'function') requestIdleCallback(fn, { timeout: 700 });
      else setTimeout(fn, 16);
    };
    idle(() => {
      const p = this._queue.shift();
      if (!p) return;
      this._build(p).catch((e) => {
        p.status = 'fail';
        console.warn('[v2][scenes] ' + p.id + ' 构建失败:', e && e.message);
      }).finally(() => this._pump());
    });
  }

  async _build(p) {
    p.status = 'building';
    const t0 = performance.now();
    const ld = packLoader(p.module);
    const mod = ld ? await ld() : await import(/* @vite-ignore */ new URL(p.module, document.baseURI).href);
    const fn = mod[p.export];
    if (typeof fn !== 'function') throw new Error('缺少导出 ' + p.export);
    const args = (p.args || []).map((k) => this.ctx[k]);
    const g = fn(...args);
    p.ms = Math.round(performance.now() - t0);
    if (g) {
      g.name = g.name || ('scene:' + p.id);
      this.group.add(g);
      p.group = g;
      p.objects = g.children ? g.children.length : 1;
      if (p.cast) g.traverse((o) => { if (o.isMesh) o.castShadow = true; });
      if (p.sync && g.userData && typeof g.userData.sync === 'function') p.syncFn = g.userData.sync;
    }
    p.status = 'ready';
    this.builtMs += p.ms;
  }

  setVisible(v) { this.group.visible = !!v; }

  // 每帧（或低频）调用：执行带 sync 的包（如河流带的水面着色同步）；失败一次即降级为静态
  update() {
    for (let i = 0; i < this.packs.length; i++) {
      const p = this.packs[i];
      if (!p.syncFn) continue;
      try { p.syncFn(this.ctx.riverView); } catch (e) { p.syncFn = null; console.warn('[v2][scenes] ' + p.id + ' sync 停用:', e && e.message); }
    }
  }

  stats() {
    let ready = 0, building = 0, objects = 0;
    const list = [];
    for (const p of this.packs) {
      if (p.status === 'ready') ready++;
      if (p.status === 'building') building++;
      objects += p.objects || 0;
      list.push({ id: p.id, status: p.status, objects: p.objects, ms: p.ms });
    }
    return { ready, total: this.packs.length, building, objects, builtMs: Math.round(this.builtMs), visible: this.group.visible, packs: list };
  }
}
