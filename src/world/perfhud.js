// 山海界 · 实时性能面板 (M17): ?perf=1 或按 I 显示, 便于在真机 GPU 上直接核验 1080p 帧率与流送积压
// M21a: 显示构建标记 (核对浏览器没有缓存旧代码); 检测 SwiftShader/llvmpipe 软件渲染并醒目警告
export class PerfHUD {
  constructor(enabled = false, build = '') {
    this.enabled = !!enabled;
    this.build = build;
    this.samples = [];
    this.acc = 0;
    this.fps = 0;
    this.el = null;
    if (this.enabled) this._build();
  }

  _build() {
    if (this.el) return;
    const el = document.createElement('div');
    el.id = 'perfhud';
    el.style.cssText = 'position:fixed;right:14px;top:14px;z-index:60;min-width:216px;padding:9px 12px;'
      + 'background:rgba(12,18,28,.72);color:#dbe7f2;border:1px solid rgba(140,180,220,.24);border-radius:8px;'
      + 'font:11px/1.55 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;pointer-events:none;backdrop-filter:blur(6px);';
    document.body.appendChild(el);
    this.el = el;
  }

  toggle() {
    this.enabled = !this.enabled;
    if (this.enabled) this._build();
    else if (this.el) this.el.style.display = 'none';
    if (this.enabled && this.el) this.el.style.display = 'block';
    return this.enabled;
  }

  summary() {
    const s = this.samples.slice().sort((a, b) => a - b);
    const p = (q) => s.length ? +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(1) : 0;
    return { fps: +this.fps.toFixed(1), p50: p(0.5), p95: p(0.95), p99: p(0.99), n: s.length };
  }

  tick(dtMs, renderer, view, qName, dynScale) {
    if (!this.enabled) return;
    if (dtMs > 0 && dtMs < 500) this.samples.push(dtMs);
    if (this.samples.length > 240) this.samples.shift();
    this.acc += dtMs;
    if (this.acc < 450) return;
    this.acc = 0;
    this.fps = this.samples.length ? 1000 / (this.samples.reduce((a, b) => a + b, 0) / this.samples.length) : 0;
    const st = view.stats();
    const inf = renderer.info.render;
    const gl = renderer.getContext();
    if (!this.gpu) {
      try {
        const ext = gl.getExtension('WEBGL_debug_renderer_info');
        this.gpu = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : (gl.getParameter(gl.RENDERER) || 'WebGL');
      } catch (_) { this.gpu = 'WebGL'; }
    }
    const s = this.summary();
    const soft = /swiftshader|llvmpipe|softpipe|basic\s*render/i.test(this.gpu || '');
    const gpuShort = this.gpu.length > 42 ? this.gpu.slice(0, 42) + '…' : this.gpu;
    this.el.innerHTML = `<b style="color:#8fd6ff">PERF · ${qName}${this.build ? ' · ' + this.build : ''}</b>  ${s.fps.toFixed(0)} fps<br>`
      + `frame  p50 ${s.p50.toFixed(1)} / p95 ${s.p95.toFixed(1)} ms<br>`
      + `draw ${inf.calls} · tris ${(inf.triangles / 1000).toFixed(0)}k · pr ${renderer.getPixelRatio().toFixed(2)}<br>`
      + `tiles vis ${st.vis} · pend ${st.pending} · lod ${(+st.lod).toFixed(2)}<br>`
      + `GPU ${gpuShort}`
      + (soft ? '<br><b style="color:#ff9c6e">⚠ 软件渲染 — 请开启浏览器硬件加速!</b>' : '');
  }
}
