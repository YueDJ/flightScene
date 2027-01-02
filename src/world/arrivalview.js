// 山海界 · 抵达星球小视图 (M1)
// 小地球 (底图贴图) + 起降点光点 + 出发→抵达航线弧; 用于航图选点抵达时的「抵达航报」。
import * as THREE from 'three';

const DEG = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const dirOf = (lat, lon) => { const la = lat * DEG, lo = lon * DEG, c = Math.cos(la); return new THREE.Vector3(c * Math.sin(lo), Math.sin(la), c * Math.cos(lo)); };
const R_KM = 6371;

const ATMO_FRAG = `
varying vec3 vN; varying vec3 vV;
void main() {
  float f = pow(1.0 - max(dot(normalize(vN), normalize(vV)), 0.0), 3.4);
  gl_FragColor = vec4(0.40, 0.66, 1.0, f * 0.30);
}`;
const ATMO_VERT = `
varying vec3 vN; varying vec3 vV;
void main() {
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vN = normalize(normalMatrix * normal); vV = normalize(-mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

export class ArrivalView {
  constructor() {
    this.open = false;
    this._t = 0;
    this._yaw0 = 0; this._pitch0 = 0;
    this._build();
  }

  _build() {
    const el = document.createElement('div');
    el.id = 'av'; el.style.display = 'none';
    el.innerHTML = `
      <div class="av-box">
        <div class="av-head"><div class="av-kicker">抵达航报 · ARRIVAL</div><div class="av-route" id="avRoute">—</div><div class="av-meta" id="avMeta">—</div></div>
        <div class="av-globe"><canvas id="avCanvas"></canvas></div>
        <div class="av-foot"><span id="avHint">拖拽旋转星球</span><button id="avGo" class="av-btn">继续飞行</button></div>
      </div>`;
    document.body.appendChild(el);
    this.el = el;
    this.canvas = el.querySelector('#avCanvas');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(36, 1.5, 0.1, 50);
    this.camera.position.set(0, 0.32, 3.55); this.camera.lookAt(0, 0, 0);

    this.group = new THREE.Group(); this.scene.add(this.group);
    const tex = new THREE.TextureLoader().load('./world/aurelia_map.png');
    tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
    this.globe = new THREE.Mesh(
      new THREE.SphereGeometry(1, 72, 48),
      new THREE.MeshBasicMaterial({ map: tex }),
    );
    this.globe.rotation.y = -Math.PI / 2; // 球面 u=0 → 经度 -180
    this.group.add(this.globe);
    const atmo = new THREE.Mesh(
      new THREE.SphereGeometry(1.07, 48, 32),
      new THREE.ShaderMaterial({ vertexShader: ATMO_VERT, fragmentShader: ATMO_FRAG, transparent: true, blending: THREE.AdditiveBlending, side: THREE.BackSide, depthWrite: false }),
    );
    this.group.add(atmo);
    // 微光描边
    const rim = new THREE.Mesh(new THREE.SphereGeometry(1.004, 48, 32), new THREE.MeshBasicMaterial({ color: 0x9fd6ff, transparent: true, opacity: 0.06, side: THREE.BackSide, depthWrite: false }));
    this.group.add(rim);

    this.dots = new THREE.Group(); this.group.add(this.dots);
    this.arc = null;
    this._mats = {
      ap: new THREE.MeshBasicMaterial({ color: 0xffc07a }),
      from: new THREE.MeshBasicMaterial({ color: 0xff8d6b }),
      to: new THREE.MeshBasicMaterial({ color: 0x7fe0ff }),
      arc: new THREE.MeshBasicMaterial({ color: 0xffe0a8, transparent: true, opacity: 0.92 }),
      halo: new THREE.MeshBasicMaterial({ color: 0x7fe0ff, transparent: true, opacity: 0.22, depthWrite: false }),
    };
    this._dotGeo = new THREE.SphereGeometry(1, 10, 8);
    this._markers = new THREE.Group(); this.group.add(this._markers);
    this._arcGroup = new THREE.Group(); this.group.add(this._arcGroup);

    // 拖拽旋转
    this._drag = null;
    this.canvas.addEventListener('pointerdown', (e) => { this._drag = { x: e.clientX, y: e.clientY, yaw: this._yaw0, pitch: this._pitch0 }; this.canvas.setPointerCapture(e.pointerId); });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this._drag) return;
      this._yaw0 = this._drag.yaw + (e.clientX - this._drag.x) * 0.008;
      this._pitch0 = clamp(this._drag.pitch + (e.clientY - this._drag.y) * 0.006, -1.1, 1.1);
    });
    const end = (e) => { this._drag = null; try { this.canvas.releasePointerCapture(e.pointerId); } catch (_) { /* */ } };
    this.canvas.addEventListener('pointerup', end); this.canvas.addEventListener('pointercancel', end);
    el.querySelector('#avGo').addEventListener('click', () => this.hide());
    window.addEventListener('keydown', (e) => { if (this.open && (e.code === 'Escape' || e.code === 'Enter' || e.code === 'KeyM')) { e.stopPropagation(); this.hide(); } }, true);
  }

  _addMarker(dir, radius, mat, lift = 1.008) {
    const m = new THREE.Mesh(this._dotGeo, mat);
    m.position.copy(dir).multiplyScalar(lift); m.scale.setScalar(radius);
    this._markers.add(m);
    return m;
  }

  show({ from, to, airports = [] }) {
    // 清旧标记
    while (this._markers.children.length) this._markers.remove(this._markers.children[0]);
    while (this._arcGroup.children.length) { const c = this._arcGroup.children[0]; this._arcGroup.remove(c); if (c.geometry) c.geometry.dispose(); }
    for (const ap of airports) this._addMarker(dirOf(ap.lat, ap.lon), 0.012, this._mats.ap, 1.006);
    const a = dirOf(from.lat, from.lon), b = dirOf(to.lat, to.lon);
    const ang = Math.acos(clamp(a.dot(b), -1, 1));
    // 航线弧: 中点沿大圆抬高
    const mid = a.clone().add(b).normalize().multiplyScalar(1 + Math.sin(Math.min(Math.PI, ang)) * 0.28);
    const curve = new THREE.QuadraticBezierCurve3(a.clone().multiplyScalar(1.01), mid, b.clone().multiplyScalar(1.01));
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 56, 0.0055, 6, false), this._mats.arc);
    this._arcGroup.add(tube);
    this._addMarker(a, 0.03, this._mats.from, 1.015);
    this._addMarker(b, 0.034, this._mats.to, 1.015);
    const halo = this._addMarker(b, 0.075, this._mats.halo, 1.004); halo.userData.halo = true;
    this._halo = halo;

    // 朝向: 先绕 Y 把航线中点转到 +Z 子午面, 再绕 X 俯仰使其中纬方向朝向相机
    const focus = a.clone().add(b).normalize();
    this._yaw0 = Math.atan2(-focus.x, focus.z);
    this._pitch0 = clamp(Math.atan2(focus.y * 0.8, Math.hypot(focus.x, focus.z)), -0.85, 0.85);

    const distKm = Math.round(ang * R_KM);
    const mins = Math.round(distKm / 200 * 60); // 塞斯纳 172 巡航 ~200 km/h
    this.el.querySelector('#avRoute').innerHTML = `${from.name} <i>→</i> ${to.name}`;
    this.el.querySelector('#avMeta').textContent = `大圆距离 ${distKm.toLocaleString()} km · 塞斯纳 172 巡航约 ${Math.floor(mins / 60)} 小时 ${mins % 60} 分 · 坐标 ${to.lat.toFixed(2)}°, ${to.lon.toFixed(2)}°`;
    this.open = true; this.el.style.display = 'flex';
    this._t = 0;
    this._resize();
    this._loop();
  }

  hide() {
    if (!this.open) return;
    this.open = false; this.el.style.display = 'none';
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this.onClose) this.onClose();
  }

  _resize() {
    const box = this.el.querySelector('.av-globe');
    const w = box.clientWidth || 560, h = box.clientHeight || 360;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h; this.camera.updateProjectionMatrix();
  }

  _loop() {
    this._raf = requestAnimationFrame(() => this._loop());
    if (!this.open) return;
    const dt = 1 / 60; this._t += dt;
    // 缓慢摆动 + 抵达点光晕脉动
    this.group.rotation.y = this._yaw0 + Math.sin(this._t * 0.35) * 0.22;
    this.group.rotation.x = this._pitch0 + Math.sin(this._t * 0.27) * 0.04;
    if (this._halo) { const k = 1 + 0.18 * Math.sin(this._t * 2.6); this._halo.scale.setScalar(0.075 * k); this._halo.material.opacity = 0.16 + 0.12 * (0.5 + 0.5 * Math.sin(this._t * 2.6)); }
    const c = this._arcGroup.children[0];
    if (c && c.geometry) { /* 静态 */ }
    this.renderer.render(this.scene, this.camera);
  }
}
