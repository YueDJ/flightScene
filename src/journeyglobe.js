// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';
import { WORLD_P } from './noise.js';
import { worldToUV } from './flightmap.js';

const P = WORLD_P;
const R = 3.45;
const W0 = 11.4;
const TW = 1024, TH = 512;

const easeInOutCubic = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const smooth = t => t * t * (3 - 2 * t);

function sphPos(u, v) {
  const lon = (u - 0.5) * Math.PI * 2;
  const lat = (v - 0.5) * Math.PI;
  return new THREE.Vector3(R * Math.cos(lat) * Math.sin(lon), R * Math.sin(lat), R * Math.cos(lat) * Math.cos(lon));
}
function flatPos(u, v) {
  return new THREE.Vector3((u - 0.5) * W0, (v - 0.5) * W0, 0);
}

export class JourneyGlobe {
  constructor() {
    this.renderer = null;
    this.canvas = null;
    this.labelsEl = null;
    this.lblA = null;
    this.lblB = null;
    this.active = false;
    this.raf = 0;
    this.morph = 0;
    this.morphFrom = 0;
    this.morphTarget = 0;
    this.morphT = 0;
    this.morphDur = 3.2;
    this.morphActive = false;
    this.dragging = false;
    this.lastX = 0; this.lastY = 0;
    this.userRotY = 0; this.userRotX = 0;
    this.autoAngle = 0.42;
    this.autoSpin = true;
    this.orbitRad = 13.6;
    this._lblAText = '起点'; this._lblBText = '终点';
    this.time = 0;
    this.lastTs = 0;
    this.mapTex = null;
    this.emisTex = null;
    this.pinsReady = false;
    this._up = new THREE.Vector3(0, 1, 0);
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
  }

  ensure() {
    if (this.renderer) return;
    this.canvas = document.getElementById('arGlobeCanvas');
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, alpha: true, antialias: true, powerPreference: 'high-performance' });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.setClearColor(0x000000, 0);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(36, 1.2, 0.1, 400);

    const sun = new THREE.DirectionalLight(0xfff0d8, 2.8);
    sun.position.set(-5.5, 3.8, 7.5);
    const rim = new THREE.DirectionalLight(0x8cb8e8, 0.75);
    rim.position.set(7, -2, -5);
    this.scene.add(sun, rim, new THREE.AmbientLight(0x8fa6c2, 0.62));

    // 星空背景
    const starN = 1200;
    const sp = new Float32Array(starN * 3);
    for (let i = 0; i < starN; i++) {
      const a = i * 2.39996323, z = 1 - 2 * ((i + 0.5) / starN);
      const rr = Math.sqrt(1 - z * z), rad = 95 + (i % 37) * 1.6;
      sp[i * 3] = Math.cos(a) * rr * rad;
      sp[i * 3 + 1] = z * rad;
      sp[i * 3 + 2] = Math.sin(a) * rr * rad;
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    this.stars = new THREE.Points(sg, new THREE.PointsMaterial({ color: 0xbdd2ea, size: 0.48, transparent: true, opacity: 0.85, depthWrite: false }));
    this.scene.add(this.stars);

    this.group = new THREE.Group();
    this.scene.add(this.group);

    this.uMorph = { value: 0 };
    this.uTime = { value: 0 };
    const mat = new THREE.MeshStandardMaterial({ roughness: 0.86, metalness: 0.0, emissive: new THREE.Color(0xffb36b), emissiveIntensity: 1.25 });
    mat.onBeforeCompile = shader => {
      shader.uniforms.uMorph = this.uMorph;
      shader.uniforms.uTime = this.uTime;
      shader.vertexShader = 'uniform float uMorph;\nuniform float uTime;\n' + shader.vertexShader
        .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
          float mG = uMorph;
          float lonG = (uv.x - 0.5) * 6.283185307;
          float latG = (uv.y - 0.5) * 3.141592653;
          vec3 pSphG = vec3(${R.toFixed(4)} * cos(latG) * sin(lonG), ${R.toFixed(4)} * sin(latG), ${R.toFixed(4)} * cos(latG) * cos(lonG));
          vec3 nSphG = normalize(pSphG);
          objectNormal = normalize(mix(vec3(0.0, 0.0, 1.0), nSphG, smoothstep(0.0, 1.0, mG)));
        `)
        .replace('#include <begin_vertex>', `
          vec3 pFlatG = position;
          float bulgeG = sin(mG * 3.14159265) * (1.65 + 0.22 * sin(uv.x * 15.0 + uTime * 1.7));
          vec3 transformed = mix(pFlatG, pSphG, mG) + nSphG * bulgeG;
        `);
    };
    mat.customProgramCacheKey = () => 'tw-journey-globe-morph-v1';
    this.geo = new THREE.PlaneGeometry(W0, W0, 180, 180);
    this.mesh = new THREE.Mesh(this.geo, mat);
    this.group.add(this.mesh);

    // 大气光壳 (BackSide 外晕, 被星球本体遮挡)
    this.atmoMat = new THREE.ShaderMaterial({
      transparent: true, side: THREE.BackSide, depthWrite: false, blending: THREE.AdditiveBlending,
      uniforms: { uAlpha: { value: 0 }, uColor: { value: new THREE.Color(0x5fa8e8) } },
      vertexShader: `varying vec3 vN; varying vec3 vW;
        void main(){ vN = normalize(mat3(modelMatrix) * normal); vec4 wp = modelMatrix * vec4(position,1.0); vW = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`,
      fragmentShader: `uniform float uAlpha; uniform vec3 uColor; varying vec3 vN; varying vec3 vW;
        void main(){ vec3 V = normalize(cameraPosition - vW); float c = clamp(-dot(normalize(vN), V), 0.0, 1.0); gl_FragColor = vec4(uColor, pow(c, 2.6) * uAlpha); }`,
    });
    this.atmo = new THREE.Mesh(new THREE.SphereGeometry(R * 1.15, 64, 48), this.atmoMat);
    this.group.add(this.atmo);

    // 云层薄壳 (仅在接近成球时出现, 增加行星质感)
    const cc = document.createElement('canvas'); cc.width = 512; cc.height = 256;
    const cg = cc.getContext('2d');
    cg.fillStyle = '#000'; cg.fillRect(0, 0, 512, 256);
    for (let i = 0; i < 900; i++) {
      const x = (i * 97.31) % 512, y = 40 + ((i * 53.17) % 176), r = 8 + (i * 29.7) % 26;
      const gr = cg.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.22)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
      cg.fillStyle = gr; cg.beginPath(); cg.arc(x, y, r, 0, Math.PI * 2); cg.fill();
    }
    const cloudTex = new THREE.CanvasTexture(cc);
    cloudTex.wrapS = THREE.RepeatWrapping;
    this.cloudMat = new THREE.MeshLambertMaterial({ map: cloudTex, transparent: true, opacity: 0, depthWrite: false });
    this.cloudShell = new THREE.Mesh(new THREE.SphereGeometry(R * 1.012, 64, 48), this.cloudMat);
    this.group.add(this.cloudShell);

    // 轨道装饰环 + 巡航小卫星 (增强游戏感)
    this.orbitGroup = new THREE.Group();
    this.orbitGroup.rotation.set(1.12, 0, -0.34);
    const ringPts = [];
    for (let i = 0; i <= 160; i++) {
      const a = i / 160 * Math.PI * 2;
      ringPts.push(new THREE.Vector3(Math.cos(a) * R * 1.45, 0, Math.sin(a) * R * 1.45));
    }
    this.ringMat = new THREE.LineBasicMaterial({ color: 0x93b9d1, transparent: true, opacity: 0 });
    this.orbitGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ringPts), this.ringMat));
    this.satMat = new THREE.MeshBasicMaterial({ color: 0xf5c583, transparent: true, opacity: 0 });
    this.sat = new THREE.Mesh(new THREE.SphereGeometry(0.085, 12, 10), this.satMat);
    this.orbitGroup.add(this.sat);
    this.group.add(this.orbitGroup);

    // 起点 / 终点 3D 信标
    this.pinA = this._makePin(0x93b9d1);
    this.pinB = this._makePin(0xe2b278);
    this.group.add(this.pinA, this.pinB);

    window.addEventListener('resize', () => { if (this.active) this._resize(); });
  }

  _makePin(color) {
    const g = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.20, 0.28, 40), mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 0.03;
    const stalk = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.016, 0.78, 8), mat);
    stalk.position.y = 0.39;
    const tip = new THREE.Mesh(new THREE.SphereGeometry(0.095, 16, 12), mat);
    tip.position.y = 0.80;
    g.add(ring, stalk, tip);
    g.visible = false;
    return g;
  }

  setLabelsText(a, b) {
    if (a) this._lblAText = a;
    if (b) this._lblBText = b;
    this._applyLabelsText();
  }

  _applyLabelsText() {
    if (this.lblA) this.lblA.querySelector('span').textContent = this._lblAText;
    if (this.lblB) this.lblB.querySelector('span').textContent = this._lblBText;
  }

  prepare({ baseCanvas, trackPts, start, end, uvOf = null }) {
    this.ensure();
    this._uvOf = uvOf;
    const toUV = uvOf || (p => worldToUV(p.x, p.z));
    // 颜色贴图: 底图 + 清晰航迹
    const colC = document.createElement('canvas'); colC.width = TW; colC.height = TH;
    const cg = colC.getContext('2d');
    cg.drawImage(baseCanvas, 0, 0, TW, TH);
    this._paintTrack(cg, TW, TH, trackPts, false, toUV);

    // 自发光贴图: 黑底琥珀航迹辉光
    const emC = document.createElement('canvas'); emC.width = TW; emC.height = TH;
    const eg = emC.getContext('2d');
    eg.fillStyle = '#000'; eg.fillRect(0, 0, TW, TH);
    this._paintTrack(eg, TW, TH, trackPts, true, toUV);

    if (this.mapTex) this.mapTex.dispose();
    if (this.emisTex) this.emisTex.dispose();
    this.mapTex = new THREE.CanvasTexture(colC);
    this.mapTex.colorSpace = THREE.SRGBColorSpace;
    this.mapTex.wrapS = THREE.RepeatWrapping;
    this.mapTex.wrapT = THREE.ClampToEdgeWrapping;
    this.mapTex.anisotropy = 4;
    this.emisTex = new THREE.CanvasTexture(emC);
    this.emisTex.colorSpace = THREE.SRGBColorSpace;
    this.emisTex.wrapS = THREE.RepeatWrapping;
    this.emisTex.wrapT = THREE.ClampToEdgeWrapping;

    const m = this.mesh.material;
    m.map = this.mapTex;
    m.emissiveMap = this.emisTex;
    m.needsUpdate = true;

    this.startUV = start ? toUV(start) : [0.5, 0.5];
    this.endUV = end ? toUV(end) : [0.5, 0.5];
    // 球面起终点单位向量与几何中点方向, 据此计算机位方位/仰角/距离使两端都落在安全视域内
    const sDir = sphPos(this.startUV[0], this.startUV[1]).normalize();
    const eDir = sphPos(this.endUV[0], this.endUV[1]).normalize();
    const midDir = sDir.clone().add(eDir);
    if (midDir.lengthSq() < 1e-4) midDir.copy(sDir);
    midDir.normalize();
    const midLat = Math.asin(Math.max(-1, Math.min(1, midDir.y)));
    const midLon = Math.atan2(midDir.x, midDir.z);
    const halfSep = Math.min(1.15, 0.5 * sDir.angleTo(eDir));
    this.autoAngle = midLon;
    this.orbitEl = Math.max(-1.0, Math.min(1.0, midLat));
    const halfFovV = this.camera.fov * Math.PI / 360;
    const halfFovH = Math.atan(Math.tan(halfFovV) * (this.camera.aspect || 1.3));
    const maxAng = Math.min(halfFovV, halfFovH) * 0.56;
    const dNeed = R * Math.cos(halfSep) + R * Math.sin(halfSep) / Math.tan(maxAng);
    this.orbitRad = Math.max(12.2, Math.min(30, dNeed));
    this.userRotX = 0; this.userRotY = 0;
    this.pinsReady = true;
    this.setMorph(this.morph);
    this._resize();
    this.renderer.compile(this.scene, this.camera);
  }

  _paintTrack(g, TW_, TH_, pts, emissive, toUV = null) {
    if (!pts || pts.length < 2) return;
    const uvFn = toUV || (p => worldToUV(p.x, p.z));
    // 分连续小段画三遍横向包裹副本; 跨周期/跨 180° 经线的段做经度连续展开
    const segments = [];
    let prevU = null, prevV = null, prevUnwrappedU = null;
    for (let i = 0; i < pts.length; i++) {
      const pt = pts[i];
      const [u0, v0] = uvFn(pt);
      if (pt.brk || prevU == null) { prevU = u0; prevV = v0; prevUnwrappedU = u0; continue; }
      let du = u0 - prevU;
      if (Math.abs(du) > 0.5) du -= Math.sign(du); // 经度跨 ±180° 取短弧
      const u0w = prevUnwrappedU, u1w = prevUnwrappedU + du;
      const x0 = u0w * TW_, y0 = (1 - prevV) * TH_, x1 = u1w * TW_, y1 = (1 - v0) * TH_;
      segments.push([x0, y0, x1, y1]);
      prevU = u0; prevV = v0; prevUnwrappedU = u1w;
    }
    g.lineCap = 'round'; g.lineJoin = 'round';
    const passes = emissive
      ? [['rgba(255,164,82,0.22)', 15], ['rgba(255,186,104,0.65)', 7], ['rgba(255,240,214,1)', 2.8]]
      : [['rgba(16,20,26,0.85)', 9.5], ['#f6c584', 5.4]];
    for (const ox of [-TW_, 0, TW_]) {
      for (const [col, lw] of passes) {
        g.strokeStyle = col; g.lineWidth = lw;
        g.beginPath();
        for (const [x0, y0, x1, y1] of segments) {
          if (Math.abs(x1 - x0) > TW_ * 0.4) continue;
          g.moveTo(x0 + ox, y0); g.lineTo(x1 + ox, y1);
        }
        g.stroke();
      }
    }
  }

  _pinPose(pin, uv, m) {
    const fp = flatPos(uv[0], uv[1]);
    const sp = sphPos(uv[0], uv[1]);
    const nSph = sp.clone().normalize();
    const bulge = Math.sin(m * Math.PI) * 1.65;
    const pos = fp.lerp(sp, m).addScaledVector(nSph, bulge);
    pin.position.copy(pos);
    const nrm = new THREE.Vector3(0, 0, 1).lerp(nSph, smooth(m)).normalize();
    pin.quaternion.setFromUnitVectors(this._up, nrm);
  }

  setMorph(m) {
    this.morph = m;
    this.uMorph.value = m;
    this.uTime.value = this.time;
    const showPins = this.pinsReady;
    this.pinA.visible = showPins;
    this.pinB.visible = showPins;
    if (showPins) {
      this._pinPose(this.pinA, this.startUV, m);
      this._pinPose(this.pinB, this.endUV, m);
    }
    this.atmoMat.uniforms.uAlpha.value = Math.max(0, (m - 0.45) / 0.55) * 1.35;
    this.cloudMat.opacity = Math.max(0, (m - 0.78) / 0.22) * 0.30;
    const ringA = Math.max(0, (m - 0.86) / 0.14) * 0.30;
    this.ringMat.opacity = ringA;
    this.satMat.opacity = Math.max(0, (m - 0.86) / 0.14);

    // 相机位姿: 从斜上方俯瞰平面地图 -> 围绕球体的轨道视角
    const e = smooth(m);
    const az0 = 0, az1 = this.autoAngle;
    const posFlat = this._v1.set(0, -7.6, 16.6);
    const rad = this.orbitRad || 13.6, el = this.orbitEl ?? 0.30;
    const az = az0 + (az1 - az0) * e;
    const posOrb = this._v2.set(Math.sin(az) * Math.cos(el) * rad, Math.sin(el) * rad, Math.cos(az) * Math.cos(el) * rad);
    // 弧线抬升避免直线穿插平面
    const arc = Math.sin(e * Math.PI) * 4.5;
    this.camera.position.set(
      this._v3.copy(posFlat).lerp(posOrb, e).x,
      posFlat.y + (posOrb.y - posFlat.y) * e - arc * 0.4,
      posFlat.z + (posOrb.z - posFlat.z) * e + arc
    );
    this.camera.lookAt(0, m < 0.5 ? -0.35 * (1 - m * 2) : 0, 0);
    this.group.rotation.set(this.userRotX, this.userRotY, 0);
  }

  morphTo(target, dur = 3.4) {
    this.ensure();
    if (this.morph === target && !this.morphActive) { this._ensureLoop(); return; }
    this.morphFrom = this.morph;
    this.morphTarget = target;
    this.morphDur = dur;
    this.morphT = 0;
    this.morphActive = true;
    this._ensureLoop();
  }

  show(canvas, labelsEl, lblA, lblB) {
    this.ensure();
    this.labelsEl = labelsEl;
    this.lblA = lblA;
    this.lblB = lblB;
    this._applyLabelsText();
    labelsEl.classList.remove('hidden');
    canvas.classList.remove('hidden');
    this.active = true;
    this._resize();
    this.setMorph(this.morph);
    this._ensureLoop();
  }

  hide() {
    this.active = false;
    this.morphActive = false;
    this.morph = 0;
    if (this.uMorph) this.setMorph(0);
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    if (this.labelsEl) this.labelsEl.classList.add('hidden');
  }

  resetToPlane() {
    this.morphActive = false;
    this.morph = 0;
    if (this.uMorph) this.setMorph(0);
    this.autoAngle = 0.42;
    this.orbitRad = 13.6;
    this.orbitEl = 0.30;
    this.userRotX = 0; this.userRotY = 0;
  }

  dragStart(e) {
    if (!this.active) return;
    this.dragging = true;
    this.lastX = e.clientX; this.lastY = e.clientY;
  }
  dragMove(e) {
    if (!this.dragging || !this.active) return;
    const dx = e.clientX - this.lastX, dy = e.clientY - this.lastY;
    this.lastX = e.clientX; this.lastY = e.clientY;
    this.userRotY += dx * 0.0065;
    this.userRotX = Math.max(-1.1, Math.min(1.1, this.userRotX + dy * 0.0045));
  }
  dragEnd() { this.dragging = false; }

  _resize() {
    if (!this.renderer || !this.canvas) return;
    const r = this.canvas.getBoundingClientRect();
    const w = Math.max(64, Math.round(r.width)), h = Math.max(64, Math.round(r.height));
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _ensureLoop() {
    if (this.raf || !this.active) return;
    this.lastTs = performance.now();
    const loop = ts => {
      if (!this.active) { this.raf = 0; return; }
      this.raf = requestAnimationFrame(loop);
      const dt = Math.min(0.05, Math.max(0.001, (ts - this.lastTs) / 1000));
      this.lastTs = ts;
      this.time += dt;
      if (this.morphActive) {
        this.morphT += dt / this.morphDur;
        const t = Math.min(1, this.morphT);
        const m = this.morphFrom + (this.morphTarget - this.morphFrom) * easeInOutCubic(t);
        this.setMorph(m);
        if (t >= 1) this.morphActive = false;
      } else {
        if (this.autoSpin && this.morph > 0.985 && !this.dragging) this.autoAngle += dt * 0.075;
        this.setMorph(this.morph);
      }
      this.uTime.value = this.time;
      this.cloudShell.rotation.y = this.time * 0.025;
      const sa = this.time * 0.42;
      this.sat.position.set(Math.cos(sa) * R * 1.45, 0, Math.sin(sa) * R * 1.45);
      this._renderAndLabels();
    };
    this.raf = requestAnimationFrame(loop);
  }

  _renderAndLabels() {
    this.renderer.render(this.scene, this.camera);
    if (!this.lblA || !this.lblB || this.morph < 0.88) {
      if (this.lblA) this.lblA.classList.add('off');
      if (this.lblB) this.lblB.classList.add('off');
      return;
    }
    this.group.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    const center = this._v3.set(0, 0, 0).applyMatrix4(this.group.matrixWorld);
    const camV = new THREE.Vector3().copy(this.camera.position).sub(center);
    const cw = this.canvas.clientWidth, ch = this.canvas.clientHeight;
    const calc = (pin, el) => {
      const wp = new THREE.Vector3(0, 0.86, 0).applyMatrix4(pin.matrixWorld);
      const surf = new THREE.Vector3().copy(pin.position).applyMatrix4(this.group.matrixWorld);
      const sv = surf.sub(center);
      const facing = sv.dot(camV) / (sv.length() * camV.length() || 1);
      const ndc = wp.project(this.camera);
      const x = (ndc.x * 0.5 + 0.5) * cw, y = (-ndc.y * 0.5 + 0.5) * ch;
      const onScreen = ndc.z < 1 && x > 8 && x < cw - 8 && y > 8 && y < ch - 8;
      return { el, x, y, vis: facing > 0.12 && onScreen, w: el.offsetWidth || 110, h: el.offsetHeight || 24 };
    };
    const a = calc(this.pinA, this.lblA), b = calc(this.pinB, this.lblB);
    if (a.vis && b.vis && Math.abs(a.x - b.x) < (a.w + b.w) * 0.5 + 10 && Math.abs(a.y - b.y) < a.h + 12) {
      const push = (a.h + 12 - Math.abs(a.y - b.y)) * 0.5 + 2;
      a.y -= push; b.y += push;
    }
    for (const it of [a, b]) {
      if (it.vis) {
        it.el.style.left = `${it.x.toFixed(1)}px`;
        it.el.style.top = `${it.y.toFixed(1)}px`;
        it.el.classList.remove('off');
      } else {
        it.el.classList.add('off');
      }
    }
  }
}
