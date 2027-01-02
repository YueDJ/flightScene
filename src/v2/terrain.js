// 山海界 v2 · 地形流送（四叉树 + 瓦片池 + 共享材质 + 纹理驱动着色器）
// 与旧版 planetview 的差异（v2 的核心性能来源）：
//   · 单一共享材质（不透明主材质 + 兜底 polygonOffset 材质），无每瓦片材质/贴图创建
//   · 瓦片 16×16（640 三角/瓦片），可见瓦片预算 100–220
//   · 片元着色器：顶点色 × 1 张共享 128² detail 贴图 + 简单日照明/半球环境 + 空气透视（无程序噪声）
//   · 无每帧全量阴影：预烘/顶点法线照明即可（M1 阶段不做运行时阴影贴图）
import * as THREE from 'three';
import { V2_SEG, FACES } from './tilegen.js';

const DEG = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const T_VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute vec3 aCol;
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
void main() {
  vCol = aCol;
  vN = normalize(normal);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}`;

const T_FRAG = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uSunDir, uSunCol, uHemiCol, uFogCol;
uniform float uFogNear, uFogFar, uExposure;
uniform sampler2D uDetail;
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
vec3 v2aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vN);
  vec3 alb = vCol;
  vec3 dn = normalize(vW);
  // 共享 detail 贴图 (128² 可平铺噪声, 球面方向锚定 → 跨瓦片连续, 无逐瓦片贴图)
  vec2 duv = vec2(atan(dn.x, dn.z) * 0.15915494, asin(clamp(dn.y, -1.0, 1.0)) * 0.31830989);
  float d1 = texture2D(uDetail, duv * 140.0).r;
  float d2 = texture2D(uDetail, duv * 520.0 + 0.37).g;
  alb *= 0.78 + 0.34 * d1 + 0.20 * (d2 - 0.5);
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 amb = uHemiCol * (0.60 + 0.40 * dn.y);
  vec3 lit = alb * (uSunCol * (0.10 + ndl * 1.55) + amb);
  lit = v2aces(lit * uExposure);
  float ff = smoothstep(uFogNear, uFogFar, distance(vW, cameraPosition));
  lit = mix(lit, uFogCol, ff);
  gl_FragColor = vec4(lit, 1.0);
}`;

export class TerrainV2 {
  constructor({ scene, world, R, cfg, env, workers = 3, quality = {} }) {
    this.scene = scene;
    this.world = world;
    this.R = R;
    this.cfg = cfg;
    this.env = env;
    this.seg = V2_SEG;
    this.pxPerVertex = quality.pxPerVertex || 11;
    this.maxLevel = quality.maxLevel || 15;
    this.group = new THREE.Group();
    this.group.name = 'v2-terrain';
    scene.add(this.group);
    this.nodes = new Map();
    this.leaves = [];
    this.frame = 0;
    this.lodScale = 1.6;
    this.visTiles = 0;
    this.pendingCount = 0;
    this.builtPerFrame = 0;
    this.lodMax = 3;
    this._lastVis = 0;
    this._doneQ = [];
    this._jobs = new Map();
    this._jobSeq = 0;
    const u = { ...env, uDetail: { value: this._makeDetailTex() } };
    this.uni = u;
    const mk = (back) => new THREE.ShaderMaterial({
      uniforms: u, vertexShader: T_VERT, fragmentShader: T_FRAG,
      polygonOffset: !!back, polygonOffsetFactor: back ? 2 : 0, polygonOffsetUnits: back ? 4 : 0,
      side: THREE.DoubleSide,   // 裙边朝向随边不同, 双面省去逐边绕向判定 (M1 先稳)
    });
    this.matMain = mk(false);
    this.matBack = mk(true);
    this.tileTris = this.seg * this.seg * 2;
    // 视锥代理相机
    this._cullCam = new THREE.PerspectiveCamera(60, 1, 1, 1e9);
    this._frustum = new THREE.Frustum();
    this._projM = new THREE.Matrix4();
    this._roots = [];
    for (let f = 0; f < 6; f++) this._roots.push(this._addNode(f, 0, 0, 0, null));
    // Worker 池
    this.workers = []; this._wBusy = []; this._wReady = 0;
    try {
      if (typeof Worker !== 'undefined') {
        for (let i = 0; i < workers; i++) {
          const w = new Worker(new URL('./tileworker.js', import.meta.url), { type: 'module' });
          w.onmessage = (e) => {
            const m = e.data;
            if (m.type === 'ready') { this._wReady++; return; }
            if (m.type === 'built' || m.type === 'fail') {
              const j = this._jobs.get(m.id); this._jobs.delete(m.id);
              if (j && this._wBusy[j.wid] != null) this._wBusy[j.wid] = 0;
              if (m.type === 'built' && j) this._doneQ.push({ node: j.node, res: m.res });
              else if (j) j.node._job = -1;
            }
          };
          w.onerror = (err) => { console.warn('[v2 tileworker] error', err && err.message); };
          w.postMessage({ type: 'init', cfg, seg: this.seg });
          this.workers.push(w); this._wBusy.push(0);
        }
      }
    } catch (e) { console.warn('[v2] workers unavailable, main-thread fallback', e && e.message); this.workers = []; }
  }

  // 128² 可平铺细节噪声 (启动时生成一次, 0 字节文件): R=低频 fbm, G=高频颗粒, B=细点
  _makeDetailTex() {
    const S = 128, d = new Uint8Array(S * S * 4);
    const h = (x, y) => { let n = Math.imul(x, 374761393) + Math.imul(y, 668265263); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
    const vn = (u, v, f, seed) => {
      const x = u * f, y = v * f, xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
      const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
      const w = (n) => ((n % f) + f) % f;
      const a = h(w(xi) + seed, w(yi)), b = h(w(xi + 1) + seed, w(yi)), c = h(w(xi) + seed, w(yi + 1)), e = h(w(xi + 1) + seed, w(yi + 1));
      return a + (b - a) * sx + (c - a) * sy + (a - b - c + e) * sx * sy;
    };
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const u = x / S, v = y / S, i = (y * S + x) * 4;
      const low = vn(u, v, 4, 11) * 0.55 + vn(u, v, 8, 23) * 0.30 + vn(u, v, 16, 37) * 0.15;
      const mid = vn(u, v, 24, 51) * 0.6 + vn(u, v, 48, 67) * 0.4;
      const speck = h(x * 9 + 3, y * 7 + 5);
      d[i] = Math.round(clamp(low, 0, 1) * 255);
      d[i + 1] = Math.round(clamp(mid, 0, 1) * 255);
      d[i + 2] = Math.round(speck * 255);
      d[i + 3] = 255;
    }
    const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true; t.needsUpdate = true;
    return t;
  }

  _addNode(face, level, tx, ty, parent) {
    const f = FACES[face];
    const span = 1 / (1 << level);
    const am = ((tx + 0.5) * span) * 2 - 1, bm = ((ty + 0.5) * span) * 2 - 1;
    let cx = f.n[0] + f.u[0] * am + f.v[0] * bm, cy = f.n[1] + f.u[1] * am + f.v[1] * bm, cz = f.n[2] + f.u[2] * am + f.v[2] * bm;
    const l = Math.hypot(cx, cy, cz); cx /= l; cy /= l; cz /= l;
    const size = this.R * span * (Math.PI / 2) * 0.9;
    const n = {
      key: face + ':' + level + ':' + tx + ':' + ty, face, level, tx, ty, parent,
      children: null, mesh: null, cx, cy, cz, size, radius: size * 0.78,
      culled: false, proj: 0, hMax: parent ? parent.hMax : 0, hMin: parent ? parent.hMin : 0,
      holdUntil: 0, _job: -1, _pend: -1,
    };
    this.nodes.set(n.key, n);
    return n;
  }
  _split(node) {
    if (node.hMax <= 0) { let p = node.parent; while (p && p.hMax <= 0) p = p.parent; node.hMax = p ? p.hMax : 2500; node.hMin = p ? p.hMin : 0; }
    const lv = node.level + 1, bx = node.tx * 2, by = node.ty * 2;
    node.children = [
      this._addNode(node.face, lv, bx, by, node), this._addNode(node.face, lv, bx + 1, by, node),
      this._addNode(node.face, lv, bx, by + 1, node), this._addNode(node.face, lv, bx + 1, by + 1, node),
    ];
  }
  _removeSubtree(node) {
    if (node.children) { for (const c of node.children) this._removeSubtree(c); node.children = null; }
    if (node.mesh) { this.group.remove(node.mesh); node.mesh.geometry.dispose(); node.mesh = null; }
    this.nodes.delete(node.key);
  }
  _merge(node) {
    if (!node.children) return;
    for (const c of node.children) this._removeSubtree(c);
    node.children = null;
  }

  _eval(node, camPos, fovK, out) {
    const R = this.R;
    const hc = node.hMax > 0 ? node.hMax * 0.5 : 0;
    const wx = node.cx * (R + hc), wy = node.cy * (R + hc), wz = node.cz * (R + hc);
    const rad = node.radius + hc + 1500;
    let outside = false;
    for (let i = 0; i < 6; i++) {
      const pl = this._frustum.planes[i];
      if (pl.normal.x * wx + pl.normal.y * wy + pl.normal.z * wz + pl.constant < -rad) { outside = true; break; }
    }
    if (!outside) {
      const ang = Math.acos(clamp(this._nx * node.cx + this._ny * node.cy + this._nz * node.cz, -1, 1));
      if (ang > this._horAng + node.radius / R + 0.003 + hc / R * 1.2) outside = true;
    }
    if (outside) {
      if (node.children && this.frame >= node.holdUntil) this._merge(node);
      node.culled = true; out.push(node); return;
    }
    node.culled = false;
    const dx = wx - camPos.x, dy = wy - camPos.y, dz = wz - camPos.z;
    const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz) - node.radius * 0.6);
    node.proj = node.size * fovK / dist;
    const T = (this.seg * this.pxPerVertex) * this.lodScale * (1 + (this.farK - 1) * smoothstep(this.farDist * 0.82, this.farDist * 1.28, dist));
    if (node.children) {
      if (node.proj < T * 0.72 && this.frame >= node.holdUntil && node.children.every((c) => !c.children)) { this._merge(node); out.push(node); return; }
      for (let i = 0; i < 4; i++) this._eval(node.children[i], camPos, fovK, out);
      return;
    }
    if (node.level < Math.min(this.maxLevel, this.lvlCap) && node.proj > T && node.mesh) {
      this._split(node);
      for (let i = 0; i < 4; i++) this._eval(node.children[i], camPos, fovK, out);
      return;
    }
    out.push(node);
  }

  update(camera, viewH) {
    const camPos = camera.position, R = this.R;
    const camDist = camPos.length();
    camera.updateMatrixWorld();
    const cc = this._cullCam;
    cc.position.copy(camPos); cc.quaternion.copy(camera.quaternion);
    cc.fov = camera.fov; cc.aspect = camera.aspect; cc.near = 1; cc.far = 1e9; cc.updateProjectionMatrix(); cc.updateMatrixWorld(true);
    this._projM.multiplyMatrices(cc.projectionMatrix, cc.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._projM);
    const fovK = viewH / (2 * Math.tan(camera.fov * DEG * 0.5));
    const inv = 1 / Math.max(1e-6, camDist);
    this._nx = camPos.x * inv; this._ny = camPos.y * inv; this._nz = camPos.z * inv;
    this._horAng = camDist > R ? Math.acos(clamp(R / camDist, -1, 1)) : Math.PI * 0.5;
    const altKm = Math.max(0, (camDist - R) / 1000);
    if (altKm > 1500) this.lvlCap = 5; else if (altKm > 500) this.lvlCap = 8; else if (altKm > 100) this.lvlCap = 11; else if (altKm > 26) this.lvlCap = 13; else this.lvlCap = 15;
    const camH = Math.max(250, camDist - R);
    this.farDist = Math.sqrt(2 * R * camH) * 0.55; this.farK = 2.5;

    const out = [];
    for (let f = 0; f < 6; f++) this._eval(this._roots[f], camPos, fovK, out);
    this.leaves = out;
    this.frame++;

    // 回收 Worker 结果 (每帧最多 4 个)
    let nC = 0;
    while (this._doneQ.length && nC < 4) {
      const e = this._doneQ.shift(), nd = e.node;
      if (this.nodes.get(nd.key) !== nd || nd.mesh) { nC++; continue; }
      const r = e.res;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(r.pos, 3));
      g.setAttribute('normal', new THREE.BufferAttribute(r.nor, 3));
      g.setAttribute('aCol', new THREE.BufferAttribute(r.col, 3));
      g.setIndex(new THREE.BufferAttribute(r.idx, 1));
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), nd.radius + r.hMax + 600);
      const mesh = new THREE.Mesh(g, this.matMain);
      mesh.position.set(r.cx, r.cy, r.cz);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      mesh.visible = false; mesh.frustumCulled = false;
      this.group.add(mesh);
      nd.mesh = mesh; nd.hMax = r.hMax; nd.hMin = r.hMin;
      nd.holdUntil = this.frame + 35;
      nC++;
    }

    // 可见性: 叶子有网格 → 主材质; 叶子缺网格 → 最近有网格祖先用兜底材质垫底 (深度劣后)
    for (const n of this.nodes.values()) if (n.mesh) n.mesh.visible = false;
    let vis = 0;
    const pend = [];
    for (let i = 0; i < out.length; i++) {
      const n = out[i];
      if (n.culled) continue;
      if (n.mesh) { n.mesh.visible = true; if (n.mesh.material !== this.matMain) n.mesh.material = this.matMain; vis++; }
      else {
        let p = n.parent;
        while (p && !p.mesh) p = p.parent;
        if (p) { p.mesh.visible = true; if (p.mesh.material !== this.matBack) p.mesh.material = this.matBack; }
        if (n._job < 0) pend.push(n);
      }
    }
    this.visTiles = vis;
    this.pendingCount = pend.length + this._jobs.size;

    // 派发构建: 按投影从大到小
    pend.sort((a, b) => b.proj - a.proj);
    for (let i = 0; i < pend.length; i++) {
      const n = pend[i];
      let wid = -1;
      for (let w = 0; w < this.workers.length; w++) if (!this._wBusy[w]) { wid = w; break; }
      if (wid < 0) break;
      const id = ++this._jobSeq;
      n._job = id; this._wBusy[wid] = 1;
      this._jobs.set(id, { node: n, wid });
      this.workers[wid].postMessage({ type: 'build', id, face: n.face, level: n.level, tx: n.tx, ty: n.ty });
    }

    // 瓦片数预算反馈 (慢速)
    const pv = pend.length;
    if (vis > 185) this.lodScale = Math.min(this.lodScale * 1.035, this.lodMax);
    else if (vis < 95 && pv <= 4) this.lodScale = Math.max(this.lodScale * 0.995, 1);
    this._lastVis = vis;
    this.builtPerFrame = nC;
    if (this._jobs.size > 400) { for (const [id, j] of this._jobs) { j.node._job = -1; this._jobs.delete(id); } }
  }

  stats() {
    return { tiles: this.leaves.length, vis: this.visTiles, pending: this.pendingCount, lod: +this.lodScale.toFixed(2), tris: this.visTiles * this.tileTris };
  }
}
