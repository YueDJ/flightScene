// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';
import { hash2, wrapDelta } from './noise.js';

/* 程序化通用航空机场: 沿世界 Z 南北向, 跑道中心 ap.x, 标高 ap.y
   局部坐标: 原点 (ap.x, ap.y, ap.z), +x 东, -z 北 (与渲染映射 renderX=+wx, renderZ=-wz 一致) */

function canvasTex(c, repeat = false) {
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

function runwayTexture(len, seed) {
  const W = 512, H = 4096;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  const pxmX = W / 46, pxmY = H / len;
  g.fillStyle = '#2d3136'; g.fillRect(0, 0, W, H);
  // 沥青颗粒与纵向色差
  for (let i = 0; i < 9000; i++) {
    const x = hash2(i, 1, seed) * W, y = hash2(i, 2, seed) * H;
    g.fillStyle = hash2(i, 3, seed) > 0.5 ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.06)';
    g.fillRect(x, y, 2.2, 2.2);
  }
  for (const fx of [0.24, 0.38, 0.62, 0.76]) {
    const gr = g.createLinearGradient(W * (fx - 0.03), 0, W * (fx + 0.03), 0);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(0.5, 'rgba(0,0,0,0.16)'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(W * (fx - 0.03), 0, W * 0.06, H);
  }
  const white = '#e6e8ea', yellow = '#d9b44a';
  // 端部缓冲道 ( asphalt 稍浅 ) + 黄色 V 字
  g.fillStyle = '#3a3f45'; g.fillRect(0, 0, W, 60 * pxmY); g.fillRect(0, H - 60 * pxmY, W, 60 * pxmY);
  g.strokeStyle = yellow; g.lineWidth = 1.1 * pxmX;
  for (const top of [true, false]) {
    for (let k = 0; k < 3; k++) {
      const y0 = (top ? 14 + k * 15 : len - 14 - k * 15) * pxmY;
      const dy = (top ? 11 : -11) * pxmY;
      g.beginPath(); g.moveTo(W * 0.30, y0); g.lineTo(W * 0.5, y0 + dy); g.lineTo(W * 0.70, y0); g.stroke();
    }
  }
  // 边线
  g.fillStyle = white;
  const edgeX = 1.4 * pxmX;
  g.fillRect(edgeX, 62 * pxmY, 0.85 * pxmX, H - 124 * pxmY);
  g.fillRect(W - edgeX - 0.85 * pxmX, 62 * pxmY, 0.85 * pxmX, H - 124 * pxmY);
  // 中线虚线 30m 划 20m 空
  for (let d = 95; d < len - 95; d += 50) {
    const y = d * pxmY;
    g.fillRect(W / 2 - 0.45 * pxmX, y, 0.9 * pxmX, 30 * pxmY);
  }
  // 跑道入口斑马线 (12 条)
  for (const top of [true, false]) {
    const yStart = top ? 72 * pxmY : H - 72 * pxmY - 30 * pxmY;
    for (const side of [-1, 1]) {
      for (let k = 0; k < 6; k++) {
        const cx = W / 2 + side * ((k + 1) * 3.1) * pxmX;
        g.fillRect(cx - 0.9 * pxmX, yStart, 1.8 * pxmX, 30 * pxmY);
      }
    }
  }
  // 跑道号码: 北端向南进近读 18 (字顶朝南 = 画布下方 → 旋转 180°), 南端向北进近读 36 (字顶朝北 = 画布上方 → 正立)
  const drawNum = (txt, py, rot) => {
    g.save(); g.translate(W / 2, py); g.rotate(rot);
    g.fillStyle = white; g.font = `bold ${Math.round(15 * pxmX)}px sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(txt, 0, 0); g.restore();
  };
  drawNum('18', 136 * pxmY, Math.PI);
  drawNum('36', H - 136 * pxmY, 0);
  // 接地区与瞄准点标志
  for (const top of [true, false]) {
    for (const [dist, wide] of [[240, true], [330, false], [420, false], [510, false]]) {
      const py = (top ? dist : len - dist) * pxmY;
      for (const side of [-1, 1]) {
        const wBar = (wide ? 5.4 : 2.8) * pxmX;
        const cx = W / 2 + side * 6.2 * pxmX;
        g.fillRect(cx - wBar / 2, py - 11 * pxmY, wBar, 22 * pxmY);
      }
    }
  }
  return canvasTex(c);
}

function taxiwayTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#34383d'; g.fillRect(0, 0, 128, 512);
  for (let i = 0; i < 600; i++) {
    g.fillStyle = 'rgba(255,255,255,0.03)';
    g.fillRect(hash2(i, 4, 19) * 128, hash2(i, 5, 19) * 512, 2, 2);
  }
  g.fillStyle = '#caa43b';
  g.fillRect(62, 0, 4, 512);
  return canvasTex(c, true);
}

function linkTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 64;
  const g = c.getContext('2d');
  g.fillStyle = '#34383d'; g.fillRect(0, 0, 256, 64);
  g.fillStyle = '#caa43b'; g.fillRect(0, 30, 256, 4);
  return canvasTex(c);
}

function apronTexture() {
  const W = 512, H = 1024;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#5c6064'; g.fillRect(0, 0, W, H);
  for (let i = 0; i < 5000; i++) {
    g.fillStyle = hash2(i, 1, 55) > 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.04)';
    g.fillRect(hash2(i, 2, 55) * W, hash2(i, 3, 55) * H, 3, 3);
  }
  // 混凝土分块缝
  g.strokeStyle = 'rgba(30,32,36,0.32)'; g.lineWidth = 1.4;
  for (let x = 0; x <= W; x += 64) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  for (let y = 0; y <= H; y += 64) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  // 停机位引导黄线 (东西向由滑行道引入, 带停止线)
  g.strokeStyle = '#d2ab3e'; g.lineWidth = 4;
  for (const fy of [0.16, 0.33, 0.5, 0.67, 0.84]) {
    const py = fy * H;
    g.beginPath(); g.moveTo(W, py); g.lineTo(W * 0.30, py); g.stroke();
    g.beginPath(); g.moveTo(W * 0.30, py - 16); g.lineTo(W * 0.30, py + 16); g.stroke();
    g.fillStyle = 'rgba(240,235,220,0.7)'; g.font = 'bold 22px sans-serif';
    g.fillText(`A${Math.round(fy * 10)}`, W * 0.22, py - 20);
  }
  return canvasTex(c);
}

function corrugatedTexture() {
  const c = document.createElement('canvas'); c.width = 128; c.height = 128;
  const g = c.getContext('2d');
  for (let x = 0; x < 128; x++) {
    const v = 0.86 + 0.14 * Math.sin((x / 8) * Math.PI * 2);
    const l = Math.round(152 * v);
    g.fillStyle = `rgb(${l},${l + 4},${l + 8})`;
    g.fillRect(x, 0, 1, 128);
  }
  const t = canvasTex(c, true);
  t.repeat.set(6, 2);
  return t;
}

function terminalTexture() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 128;
  const g = c.getContext('2d');
  g.fillStyle = '#b8b2a6'; g.fillRect(0, 0, 512, 128);
  g.fillStyle = '#354b5e';
  for (let x = 10; x < 500; x += 28) g.fillRect(x, 36, 20, 46);
  g.fillStyle = 'rgba(255,255,255,0.22)';
  for (let x = 10; x < 500; x += 28) g.fillRect(x, 36, 20, 6);
  g.fillStyle = '#8f897e'; g.fillRect(0, 0, 512, 10);
  g.fillStyle = '#4c463e'; g.fillRect(0, 112, 512, 16);
  return canvasTex(c);
}

function archRoofGeometry(radius, rise, length, segs = 22) {
  const pos = [], idx = [];
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI;
    const x = -Math.cos(a) * radius, y = Math.sin(a) * rise;
    pos.push(x, y, -length / 2, x, y, length / 2);
  }
  for (let i = 0; i < segs; i++) {
    const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, b, d, a, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

export class AirportField {
  constructor(ap) {
    this.ap = ap;
    this.group = new THREE.Group();
    this.group.position.set(0, ap.y, 0);
    this._disposables = [];
    const track = o => { this._disposables.push(o); return o; };
    const std = opts => track(new THREE.MeshStandardMaterial(opts));

    const len = ap.len;
    const hw = ap.halfW;
    // 跑道 (+0.35m 防掠射 z-fighting)
    const rwMat = track(new THREE.MeshLambertMaterial({ map: runwayTexture(len, Math.round(ap.x) + 77), polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }));
    const rw = new THREE.Mesh(track(new THREE.PlaneGeometry(hw * 2, len)), rwMat);
    rw.rotation.x = -Math.PI / 2; rw.position.y = 0.35;
    rw.receiveShadow = true;
    this.group.add(rw);

    // 滑行道 (x=-78) 与联络道 + 停机坪 (x∈[-176,-92])
    const twTex = taxiwayTexture();
    twTex.repeat.set(1, len / 55);
    const twMat = std({ map: twTex, roughness: 0.86, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    const tw = new THREE.Mesh(track(new THREE.PlaneGeometry(24, len - 110)), twMat);
    tw.rotation.x = -Math.PI / 2; tw.position.set(-78, 0.22, 0); tw.receiveShadow = true;
    this.group.add(tw);
    const linkMat = std({ map: linkTexture(), roughness: 0.86 });
    const linkGeo = track(new THREE.PlaneGeometry(56, 22));
    for (const lz of [-len * 0.34, 0, len * 0.34]) {
      const lk = new THREE.Mesh(linkGeo, linkMat);
      lk.rotation.x = -Math.PI / 2; lk.position.set(-50, 0.24, lz);
      this.group.add(lk);
    }
    const apGeo = track(new THREE.PlaneGeometry(84, 480));
    const apMat = std({ map: apronTexture(), roughness: 0.82, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 });
    const apron = new THREE.Mesh(apGeo, apMat);
    apron.rotation.x = -Math.PI / 2; apron.position.set(-134, 0.21, 0); apron.receiveShadow = true;
    this.group.add(apron);

    // 3 座拱形机库 (含门墙与门贴图)
    const roofGeo = track(archRoofGeometry(24, 14, 56, 22));
    const roofMat = std({ map: corrugatedTexture(), roughness: 0.42, metalness: 0.52 });
    const wallMat = std({ color: 0x6b7178, roughness: 0.75 });
    const doorCanvas = document.createElement('canvas'); doorCanvas.width = 256; doorCanvas.height = 128;
    const dg = doorCanvas.getContext('2d');
    dg.fillStyle = '#48515b'; dg.fillRect(0, 0, 256, 128);
    for (let x = 0; x < 256; x += 16) { dg.fillStyle = 'rgba(255,255,255,0.08)'; dg.fillRect(x, 0, 3, 128); }
    dg.fillStyle = '#2a3036'; dg.fillRect(0, 118, 256, 10);
    const doorMat = std({ map: canvasTex(doorCanvas), roughness: 0.6, metalness: 0.3 });
    const doorGeo = track(new THREE.PlaneGeometry(44, 12.5));
    const gableShape = new THREE.Shape();
    gableShape.moveTo(-23.8, 0);
    for (let i = 1; i <= 20; i++) {
      const a = (i / 20) * Math.PI;
      gableShape.lineTo(-Math.cos(a) * 23.8, Math.sin(a) * 13.8);
    }
    gableShape.closePath();
    const gableGeo = track(new THREE.ShapeGeometry(gableShape));
    const innerMat = std({ color: 0x1e2329, roughness: 0.9, side: THREE.DoubleSide });
    for (const hz of [-165, -60, 45]) {
      const hg = new THREE.Group();
      hg.position.set(-202, 0, hz);
      hg.rotation.y = Math.PI / 2; // 拱轴沿 X, 门朝 +x 停机坪
      const roof = new THREE.Mesh(roofGeo, roofMat);
      roof.castShadow = true; roof.receiveShadow = true;
      hg.add(roof);
      const back = new THREE.Mesh(gableGeo, wallMat); back.position.z = -27.9;
      const frontDark = new THREE.Mesh(gableGeo, innerMat); frontDark.position.z = 28.0;
      const door = new THREE.Mesh(doorGeo, doorMat); door.position.set(0, 6.25, 28.15);
      hg.add(back, frontDark, door);
      this.group.add(hg);
    }

    // 塔台: 混凝土八角筒 + 玻璃驾驶舱 + 顶盖 + 旋转雷达
    const twrX = -186, twrZ = -236;
    const shaft = new THREE.Mesh(track(new THREE.CylinderGeometry(3.8, 5.4, 31, 8)), std({ color: 0xcfc9bc, roughness: 0.78 }));
    shaft.position.set(twrX, 15.5, twrZ); shaft.castShadow = true;
    this.group.add(shaft);
    const cab = new THREE.Mesh(track(new THREE.CylinderGeometry(9.6, 6.4, 7.2, 8)), std({ color: 0x5b7d96, roughness: 0.10, metalness: 0.72, envMapIntensity: 1.5 }));
    cab.position.set(twrX, 34.5, twrZ); cab.castShadow = true;
    this.group.add(cab);
    const cap = new THREE.Mesh(track(new THREE.CylinderGeometry(10.2, 9.8, 1.1, 8)), std({ color: 0x4b535c, roughness: 0.55, metalness: 0.4 }));
    cap.position.set(twrX, 38.5, twrZ);
    this.group.add(cap);
    this.radar = new THREE.Mesh(track(new THREE.BoxGeometry(7.5, 1.4, 0.4)), std({ color: 0xdadfe4, roughness: 0.4 }));
    this.radar.position.set(twrX, 41.0, twrZ);
    const mast = new THREE.Mesh(track(new THREE.CylinderGeometry(0.35, 0.35, 3.2, 6)), wallMat);
    mast.position.set(twrX, 39.8, twrZ);
    this.group.add(this.radar, mast);

    // 候机楼
    const termMat = std({ map: terminalTexture(), roughness: 0.8 });
    const term = new THREE.Mesh(track(new THREE.BoxGeometry(58, 12, 24)), [termMat, termMat, wallMat, wallMat, termMat, termMat]);
    term.position.set(-156, 6.2, 205); term.castShadow = true; term.receiveShadow = true;
    this.group.add(term);

    // 风向袋
    this.sockPivot = new THREE.Group();
    this.sockPivot.position.set(-48, 7.2, -60);
    const pole = new THREE.Mesh(track(new THREE.CylinderGeometry(0.12, 0.18, 7.4, 6)), wallMat);
    pole.position.set(-48, 3.7, -60);
    this.group.add(pole);
    const sockC = document.createElement('canvas'); sockC.width = 64; sockC.height = 16;
    const sg = sockC.getContext('2d');
    for (let i = 0; i < 5; i++) { sg.fillStyle = i % 2 ? '#f2f0ea' : '#d9662b'; sg.fillRect(i * 13, 0, 14, 16); }
    const sock = new THREE.Mesh(track(new THREE.CylinderGeometry(0.62, 0.24, 3.2, 10, 1, true)), std({ map: canvasTex(sockC), roughness: 0.8, side: THREE.DoubleSide }));
    sock.rotation.z = Math.PI / 2 - 0.18; sock.position.x = 1.5;
    this.sockPivot.add(sock);
    this.group.add(this.sockPivot);

    // 停机坪小飞机 (与主飞机比例相近: 翼展 ~11m)
    const bodyMat = std({ color: 0xf0f1f2, roughness: 0.4, metalness: 0.15 });
    const accMat = std({ color: 0xc94b38, roughness: 0.45 });
    const glassMat = std({ color: 0x283847, roughness: 0.15, metalness: 0.6 });
    const fusGeo = track(new THREE.CylinderGeometry(0.85, 0.62, 8.2, 10));
    fusGeo.rotateX(Math.PI / 2);
    const wingGeo = track(new THREE.BoxGeometry(11.4, 0.18, 1.7));
    const tailGeo = track(new THREE.BoxGeometry(3.8, 0.14, 0.9));
    const finGeo = track(new THREE.BoxGeometry(0.16, 2.0, 1.3));
    for (const [px, pz, yaw] of [[-126, -105, 1.4], [-124, -2, 1.7], [-128, 118, 1.3]]) {
      const pl = new THREE.Group();
      const body = new THREE.Mesh(fusGeo, bodyMat); body.position.y = 1.8; body.castShadow = true;
      const nose = new THREE.Mesh(track(new THREE.SphereGeometry(0.85, 8, 6)), accMat);
      nose.position.set(0, 1.8, -4.1); nose.scale.set(1, 1, 0.6);
      const wing = new THREE.Mesh(wingGeo, bodyMat); wing.position.set(0, 2.6, -0.4); wing.castShadow = true;
      const tail = new THREE.Mesh(tailGeo, accMat); tail.position.set(0, 2.2, 3.6);
      const fin = new THREE.Mesh(finGeo, accMat); fin.position.set(0, 2.8, 3.7);
      const win = new THREE.Mesh(track(new THREE.BoxGeometry(1.7, 0.65, 1.6)), glassMat); win.position.set(0, 2.25, -1.3);
      pl.add(body, nose, wing, tail, fin, win);
      pl.position.set(px, 0.22, pz); pl.rotation.y = yaw;
      this.group.add(pl);
    }

    // 助航灯光 (单个 Points, 夜间高亮触发 bloom)
    const lp = [], lc = [];
    const pushL = (x, y, z, r, g, b) => { lp.push(x, y, z); lc.push(r, g, b); };
    for (let z = -len / 2; z <= len / 2 + 1; z += 56) {
      const yellow = Math.abs(z) > len / 2 - 450;
      for (const side of [-1, 1]) pushL(side * (hw + 1.8), 1.1, z, ...(yellow ? [1, 0.68, 0.22] : [1, 0.96, 0.88]));
    }
    for (let x = -hw - 3; x <= hw + 3; x += 4.6) {
      pushL(x, 1.0, -len / 2 - 2, 0.25, 1, 0.45);   // 北端入口绿
      pushL(x, 1.0, len / 2 + 2, 1, 0.22, 0.18);    // 南端末端红
    }
    for (let z = -len / 2 + 55; z < len / 2 - 50; z += 44) {
      for (const ox of [-90.5, -65.5]) pushL(ox, 1.0, z, 0.25, 0.5, 1);
    }
    for (let k = 0; k < 4; k++) pushL(hw + 12, 1.6, -len * 0.30 + k * 3.2, ...(k < 2 ? [1, 1, 1] : [1, 0.18, 0.12]));
    const lgeo = track(new THREE.BufferGeometry());
    lgeo.setAttribute('position', new THREE.Float32BufferAttribute(lp, 3));
    lgeo.setAttribute('color', new THREE.Float32BufferAttribute(lc, 3));
    this.lightUniforms = { uNight: { value: 0 }, uScale: { value: 1 } };
    const lmat = track(new THREE.ShaderMaterial({
      uniforms: this.lightUniforms,
      vertexShader: `
        attribute vec3 color;
        varying vec3 vCol;
        uniform float uNight; uniform float uScale;
        void main(){
          vCol = color;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float d = max(-mv.z, 20.0);
          gl_PointSize = clamp(mix(2.2, 2200.0 / d, uNight), 1.5, 26.0) * uScale;
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        varying vec3 vCol;
        uniform float uNight;
        void main(){
          vec2 q = gl_PointCoord - 0.5;
          float r2 = dot(q, q) * 4.0;
          float a = exp(-r2 * 3.4);
          float core = exp(-r2 * 18.0);
          float inten = mix(0.0, 2.2, uNight) * (0.45 + core * 1.4);
          gl_FragColor = vec4(vCol * inten * a, 1.0);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const lights = new THREE.Points(lgeo, lmat);
    lights.frustumCulled = false;
    this.group.add(lights);
  }

  update(o, uScale) {
    const dx = wrapDelta(this.ap.x - o.offset), dz = -wrapDelta(this.ap.z - o.progress);
    const vis = Math.hypot(dx, dz) < 18500;
    this.group.visible = vis;
    if (!vis) return;
    this.group.position.set(dx, this.ap.y, dz);
    const night = o.night ?? 0;
    this.lightUniforms.uNight.value = Math.max(0.04, Math.min(1, night * 1.15));
    this.lightUniforms.uScale.value = uScale || 1;
    this.radar.rotation.y += (o.dt || 0.016) * 1.9;
    this.sockPivot.rotation.y = Math.sin((o.realT || 0) * 0.22) * 0.55 + 0.8;
  }

  dispose(scene) {
    scene.remove(this.group);
    const texs = new Set();
    this.group.traverse(o => {
      const mats = Array.isArray(o.material) ? o.material : (o.material ? [o.material] : []);
      for (const m of mats) {
        for (const k of ['map', 'emissiveMap']) if (m[k] && !texs.has(m[k])) { texs.add(m[k]); m[k].dispose(); }
      }
    });
    for (const d of this._disposables) if (d && d.dispose) d.dispose();
    this._disposables.length = 0;
  }
}
