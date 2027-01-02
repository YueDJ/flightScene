// 山海界 v2 · 地热蒸汽 (M14 自然景观包): 炎渊彩池 (caldera 奇观) 上空的蒸汽团
// GPU 顶点动画 (零 CPU 逐粒子): 实例化为 1 个 Points, 位置属性=池心局部切面坐标, Points.position=池心世界坐标
// logdepth 与 v2 主渲染管线一致; sync 每帧同步 uTime / 视口高度 / 太阳天空色
import * as THREE from 'three';

const DEG = Math.PI / 180, RAD = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
function hash1(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

const VS = `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uTime, uVH;
attribute vec4 aSeed;
attribute float aSize;
varying float vA;
void main() {
  float t = fract(aSeed.x + uTime * aSeed.y);
  vec3 p = position;
  p.y += t * 42.0 + t * t * 58.0;                       // 上升 (越高越快散开)
  p.x += t * t * 36.0 * (aSeed.z - 0.5) * 2.0 + sin(t * 6.2832 + aSeed.w * 9.0) * 2.6 * t;
  p.z += t * t * 24.0 * (aSeed.w - 0.5);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float sz = aSize * (1.0 + t * 4.2);
  gl_PointSize = clamp(sz * projectionMatrix[1][1] * uVH * 0.5 / max(1.0, -mv.z), 1.0, 360.0);
  vA = smoothstep(0.0, 0.18, t) * (1.0 - smoothstep(0.40, 1.0, t)) * (0.55 + 0.45 * aSeed.w);
  #include <logdepthbuf_vertex>
}`;

const FS = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uCol;
uniform float uOp;
varying float vA;
void main() {
  #include <logdepthbuf_fragment>
  float r = length(gl_PointCoord - 0.5) * 2.0;
  if (r > 1.0) discard;
  float a = vA * uOp * smoothstep(1.0, 0.08, r);
  gl_FragColor = vec4(uCol, a);
}`;

export function createSteam(world) {
  const R = world.radiusKm * 1000;
  const group = new THREE.Group();
  group.name = 'steam-v2';
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 }, uVH: { value: 540 }, uOp: { value: 0.46 },
      uCol: { value: new THREE.Color(0.93, 0.95, 0.97) },
    },
    vertexShader: VS, fragmentShader: FS,
    transparent: true, depthWrite: false, blending: THREE.NormalBlending,
  });
  const ws = (world.wonders || []).filter((w) => w.type === 'caldera');
  let total = 0;
  for (const w of ws) {
    const lat = Math.asin(clamp(w.cy, -1, 1)) * RAD, lon = Math.atan2(w.cx, w.cz) * RAD;
    const h0 = world.heightAt(lat, lon);
    const Rm = w.r * 1000;
    // 池心切基 (东/北)
    let ex = w.ez, ez = -w.ex; { const l = Math.hypot(ex, ez) || 1; ex /= l; ez /= l; }
    const nx = w.nx, ny = w.ny, nz = w.nz;
    const N = 420;
    const pos = new Float32Array(N * 3), seed = new Float32Array(N * 4), size = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const a = hash1(i * 1.7 + 1) * 6.2832, rr = Math.sqrt(hash1(i * 2.3 + 5)) * Rm * 0.62;
      pos[i * 3] = ex * Math.cos(a) * rr + nx * Math.sin(a) * rr;
      pos[i * 3 + 1] = ny * Math.sin(a) * rr + (hash1(i * 3.1 + 9) - 0.3) * 6.0;
      pos[i * 3 + 2] = ez * Math.cos(a) * rr + nz * Math.sin(a) * rr;
      seed[i * 4] = hash1(i * 0.9 + 2);
      seed[i * 4 + 1] = 0.045 + hash1(i * 1.3 + 7) * 0.05;   // 周期/秒
      seed[i * 4 + 2] = hash1(i * 2.9 + 3);
      seed[i * 4 + 3] = hash1(i * 3.7 + 4);
      size[i] = 9.0 + hash1(i * 4.3 + 6) * 13.0;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 4));
    g.setAttribute('aSize', new THREE.BufferAttribute(size, 1));
    const pts = new THREE.Points(g, mat);
    pts.position.set(w.cx * (R + h0) + 0.0, w.cy * (R + h0), w.cz * (R + h0));
    pts.frustumCulled = false; pts.renderOrder = 3; pts.matrixAutoUpdate = false; pts.updateMatrix();
    group.add(pts); total += N;
  }
  group.userData.verts = total;
  group.userData.sites = ws.length;
  group.userData.sync = (view) => {
    const u = mat.uniforms;
    u.uTime.value = view.timeU.value;
    if (view.vhU) u.uVH.value = view.vhU.value;
    if (view.sunColU && view.skyHorU) {
      u.uCol.value.copy(view.sunColU.value).multiplyScalar(0.55).add(view.skyHorU.value.clone().multiplyScalar(0.5));
    }
  };
  return group;
}
