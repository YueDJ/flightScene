// 山海界 · 地热彩池蒸汽 (M31): 每个 caldera wonder 上空飘起缓慢上升的白色软雾团 (GPU 顶点动画, CPU 零逐粒子更新)
// 位置用"相对池心局部坐标"顶点 + Points.position = 池心世界坐标 (双精度 JS) → 复用地形瓦片的局部坐标精度方案
import * as THREE from 'three';

const VS = `
uniform float uTime;
uniform float uPix;        // 像素换算 (视口高 / (2 tan(fov/2)))
attribute vec4 aSeed;      // x 相位0..1, y 上升速率(周期/秒), z 横向漂移[-1,1], w 尺寸/透明度变化
attribute float aSize;     // 基础粒径 (m)
varying float vA;
void main() {
  float t = fract(aSeed.x + uTime * aSeed.y);
  vec3 p = position;
  p.y += t * 46.0;
  // 上升中随风漂移 (切向 x/z)
  p.x += (t * t) * 30.0 * aSeed.z + sin(t * 6.2832 + aSeed.w * 9.0) * 2.0 * t;
  p.z += (t * t) * 20.0 * (aSeed.w - 0.6);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float sz = aSize * (1.0 + t * 3.0);
  gl_PointSize = clamp(sz * uPix / max(1.0, -mv.z), 1.0, 300.0);
  vA = smoothstep(0.0, 0.22, t) * (1.0 - smoothstep(0.45, 1.0, t)) * (0.55 + 0.45 * aSeed.w);
}
`;
const FS = `
varying float vA;
uniform vec3 uCol;
uniform float uOp;
void main() {
  vec2 d = gl_PointCoord - 0.5;
  float r = length(d) * 2.0;
  if (r > 1.0) discard;
  float a = vA * uOp * smoothstep(1.0, 0.12, r);
  gl_FragColor = vec4(uCol, a);
}
`;

function hash1(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

export class Steam {
  constructor(world, scene) {
    this.world = world;
    this.R = world.radiusKm * 1000;
    this.group = new THREE.Group();
    this.group.name = 'steam';
    scene.add(this.group);
    this.puffs = [];
    this.time = 0;
    this.pixK = 600;
    const ws = (world.wonders || []).filter((w) => w.type === 'caldera');
    for (let wi = 0; wi < ws.length; wi++) {
      const w = ws[wi];
      const lat = Math.asin(w.cy) * 180 / Math.PI, lon = Math.atan2(w.cx, w.cz) * 180 / Math.PI;
      const h0 = world.heightAt(lat, lon);
      const cx = w.cx * (this.R + h0), cy = w.cy * (this.R + h0), cz = w.cz * (this.R + h0);
      // 局部切基 (东/北/上)
      let ex = w.ez, ez = -w.ex; { const l = Math.hypot(ex, ez) || 1; ex /= l; ez /= l; }
      const nx = w.nx, ny = w.ny, nz = w.nz;
      const Rm = w.r * 1000;                  // 池/地热区半径 (m)
      const N = 420;
      const pos = new Float32Array(N * 3), seed = new Float32Array(N * 4), size = new Float32Array(N);
      for (let k = 0; k < N; k++) {
        const rr = Math.sqrt(hash1(wi * 7.3 + k * 1.7)) * Rm * 0.62;
        const th = hash1(wi * 3.1 + k * 2.3) * Math.PI * 2;
        const lx = Math.cos(th) * rr, lz = Math.sin(th) * rr;
        // 切平 → 局部坐标 (近似: 局部 y = 径向抬起)
        pos[k * 3] = ex * lx + nx * lz;
        pos[k * 3 + 1] = ny * lz;
        pos[k * 3 + 2] = ez * lx + nz * lz;
        seed[k * 4] = hash1(wi * 5.9 + k * 3.7);
        seed[k * 4 + 1] = 0.013 + 0.026 * hash1(wi * 2.1 + k * 6.1);   // 周期 26-77 s (慢飘)
        seed[k * 4 + 2] = hash1(wi * 4.4 + k * 8.3) * 2 - 1;
        seed[k * 4 + 3] = hash1(wi * 9.7 + k * 4.9);
        size[k] = 9 + 15 * hash1(wi * 6.3 + k * 5.5);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
      geo.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uPix: { value: 600 }, uOp: { value: 0.20 }, uCol: { value: new THREE.Color(0.92, 0.94, 0.96) } },
        vertexShader: VS, fragmentShader: FS,
        transparent: true, depthWrite: false, depthTest: true,
      });
      const pts = new THREE.Points(geo, mat);
      pts.frustumCulled = false;
      pts.position.set(cx, cy, cz);
      pts.renderOrder = 1800;
      this.group.add(pts);
      this.puffs.push({ pts, mat, cx, cy, cz, Rm });
    }
  }

  update(camera, mode, dt, dom) {
    if (mode !== 'fly' || !this.puffs.length) { if (this.group.visible) this.group.visible = false; return; }
    const cam = camera.position;
    let vis = false;
    for (const p of this.puffs) {
      const dx = cam.x - p.cx, dy = cam.y - p.cy, dz = cam.z - p.cz;
      const d2 = dx * dx + dy * dy + dz * dz;
      const on = d2 < 7000 * 7000;
      p.pts.visible = on;
      if (on) {
        vis = true;
        p.mat.uniforms.uTime.value += dt;
        if (dom) {
          const h = dom.height || 720;
          this.pixK = h / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov || 60) * 0.5));
          p.mat.uniforms.uPix.value = this.pixK;
        }
      }
    }
    this.group.visible = vis;
  }
}
