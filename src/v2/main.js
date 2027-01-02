// 山海界 v2 · M1 运行时：M0 轨道行星 + 飞行模式（v2 地形流送 / 贴图化天空海洋 / 简化飞行 / Aircraft）
// 预算目标：可见三角 ≤ 200k、draw call ≤ 240、数据 < 2MB、无逐像素程序噪声、无运行时阴影贴图。
import * as THREE from 'three';
import { createWorld } from '../world/worldgen.js';
import { Aircraft } from '../aircraft.js';
import { TerrainV2 } from './terrain.js';
import { ForestV2 } from './forest.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const BUILD = 'v2-M1';
const DEG = Math.PI / 180, RAD = 180 / Math.PI;

function latLonDir(lat, lon, out) {
  const la = lat * DEG, lo = lon * DEG, c = Math.cos(la);
  return out.set(c * Math.sin(lo), Math.sin(la), c * Math.cos(lo));
}
function localBasis(n, E, U, N, negN) {
  U.copy(n).normalize();
  N.set(-U.x * U.y, 1 - U.y * U.y, -U.z * U.y);
  if (N.lengthSq() < 1e-10) N.set(0, 0, 1); else N.normalize();
  E.crossVectors(N, U).normalize();
  if (negN) negN.copy(N).negate();
}

const LOGV = '#include <common>\n#include <logdepthbuf_pars_vertex>\n';
const LOGV_MAIN = '#include <logdepthbuf_vertex>\n';

const PLANET_VERT = `uniform sampler2D uHeight; uniform float uR, uHMax; uniform vec2 uTexel;
varying vec2 vUv; varying vec3 vN, vW;
void main() {
  float h = texture2D(uHeight, uv).r;
  vec3 p = position * (uR + h * uHMax);
  float hE = texture2D(uHeight, uv + vec2(uTexel.x, 0.0)).r;
  float hW = texture2D(uHeight, uv - vec2(uTexel.x, 0.0)).r;
  float hN = texture2D(uHeight, uv + vec2(0.0, uTexel.y)).r;
  float hS = texture2D(uHeight, uv - vec2(0.0, uTexel.y)).r;
  float lat = (uv.y - 0.5) * 3.14159265;
  float lon = (uv.x - 0.5) * 6.2831853;
  float cl = max(cos(lat), 0.12);
  float dsE = uTexel.x * 6.2831853 * uR * cl;
  float dsN = uTexel.y * 3.14159265 * uR;
  float dE = (hE - hW) * 0.5 * uHMax / dsE;
  float dN = (hN - hS) * 0.5 * uHMax / dsN;
  vec3 east = vec3(cos(lon), 0.0, -sin(lon));
  vec3 north = vec3(-sin(lat) * sin(lon), cos(lat), -sin(lat) * cos(lon));
  vN = normalize(position - east * (dE * 5.0) - north * (dN * 5.0));
  vUv = uv; vW = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const PLANET_FRAG = `uniform sampler2D uAlbedo;
uniform vec3 uSunDir, uCamPos, uZen, uHor, uSunCol, uAtmo;
uniform float uExposure; uniform float uDbg;
varying vec2 vUv; varying vec3 vN, vW;
void main() {
  vec3 alb = texture2D(uAlbedo, vUv).rgb;
  vec3 n = normalize(vN);
  if (uDbg > 0.5 && uDbg < 1.5) { gl_FragColor = vec4(alb, 1.0); return; }
  if (uDbg > 1.5) { gl_FragColor = vec4(vec3(clamp(dot(n, uSunDir) * 0.5 + 0.5, 0.0, 1.0)), 1.0); return; }
  vec3 V = normalize(uCamPos - vW);
  float ndl = dot(n, uSunDir);
  float day = smoothstep(-0.15, 0.28, ndl);
  vec3 lit = alb * (uSunCol * clamp(ndl * 0.92 + 0.10, 0.0, 1.0) * 1.08 + mix(uHor * 0.22, uZen * 0.55, 0.5) * 0.30);
  float fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 2.6);
  float sunSide = clamp(dot(normalize(vW), uSunDir) * 0.5 + 0.55, 0.0, 1.0);
  lit += uAtmo * fres * (0.20 + 1.05 * sunSide) * (0.30 + 0.70 * day) * 0.9;
  float term = smoothstep(0.0, 0.20, ndl) * (1.0 - smoothstep(0.20, 0.5, ndl));
  lit += vec3(1.0, 0.52, 0.26) * term * fres * 0.5;
  lit *= uExposure;
  lit = clamp((lit * (2.51 * lit + 0.03)) / (lit * (2.43 * lit + 0.59) + 0.14), 0.0, 1.0);
  gl_FragColor = vec4(lit, 1.0);
}`;

const SKY_VERT = LOGV + `varying vec3 vDir;
void main() {
  vDir = normalize(mat3(modelMatrix) * position);
  vec4 mv = viewMatrix * modelMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * mv;
  ${LOGV_MAIN}}`;
const SKY_FRAG = `#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uZen, uHor, uSunDir, uSunCol, uUp;
varying vec3 vDir;
void main() {
  #include <logdepthbuf_fragment>
  vec3 d = normalize(vDir);
  float e = dot(d, uUp);
  vec3 col = mix(uHor, uZen, pow(clamp(e, 0.0, 1.0), 0.55));
  col = mix(col, uHor * 0.97, smoothstep(0.03, -0.12, e));
  float sd = max(dot(d, uSunDir), 0.0);
  col += uSunCol * (pow(sd, 1400.0) * 2.6 + pow(sd, 160.0) * 0.24 + pow(sd, 12.0) * 0.10);
  gl_FragColor = vec4(col, 1.0);
}`;

const OCEAN_VERT = LOGV + `varying vec3 vW;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  ${LOGV_MAIN}}`;
const OCEAN_FRAG = `#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uSunDir, uSunCol, uZen, uHor, uFogCol, uDeep, uShallow;
uniform float uFogNear, uFogFar;
varying vec3 vW;
void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vW);
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
  vec3 R = reflect(-V, N);
  float ry = clamp(dot(R, N), 0.0, 1.0);
  vec3 skyRef = mix(uHor, uZen, pow(ry, 0.6));
  float spec = pow(max(dot(R, uSunDir), 0.0), 220.0) * 2.2;
  float glint = pow(max(dot(R, uSunDir), 0.0), 24.0) * 0.12;
  vec3 col = mix(uDeep, uShallow, 0.15) * 0.55;
  col = mix(col, skyRef, clamp(0.10 + 0.86 * fres, 0.0, 0.95));
  col += uSunCol * (spec + glint);
  float ff = smoothstep(uFogNear, uFogFar, distance(vW, cameraPosition));
  col = mix(col, uFogCol, ff);
  gl_FragColor = vec4(col, 1.0);
}`;

function buildSphereGrid(NS, NP) {
  const nv = (NS + 1) * (NP + 1);
  const pos = new Float32Array(nv * 3), uv = new Float32Array(nv * 2), idx = new Uint32Array(NS * NP * 6);
  for (let j = 0; j <= NP; j++) {
    const v = j / NP, lat = (v - 0.5) * Math.PI, cl = Math.cos(lat), sl = Math.sin(lat);
    for (let i = 0; i <= NS; i++) {
      const u = i / NS, lon = (u - 0.5) * 2 * Math.PI, k = j * (NS + 1) + i;
      pos[k * 3] = cl * Math.sin(lon); pos[k * 3 + 1] = sl; pos[k * 3 + 2] = cl * Math.cos(lon);
      uv[k * 2] = u; uv[k * 2 + 1] = v;
    }
  }
  let q = 0;
  for (let j = 0; j < NP; j++) for (let i = 0; i < NS; i++) {
    const a = j * (NS + 1) + i, b = a + 1, c = a + NS + 1, d = c + 1;
    idx[q++] = a; idx[q++] = b; idx[q++] = c; idx[q++] = b; idx[q++] = d; idx[q++] = c;
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.2);
  return g;
}

async function loadTex(url) {
  const ab = await (await fetch(url)).arrayBuffer();
  const blobUrl = URL.createObjectURL(new Blob([ab]));
  const tex = await new THREE.TextureLoader().loadAsync(blobUrl);
  URL.revokeObjectURL(blobUrl);
  tex.bytes = ab.byteLength;
  return tex;
}

async function boot() {
  const qs = new URLSearchParams(location.search);
  const canvas = $('scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, qs.get('dpr') ? parseFloat(qs.get('dpr')) : 1.25));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 2, 2e9);

  $('bootNote').textContent = '正在读取烘焙行星数据…';
  const meta = await (await fetch('./world/v2/planet_meta.json')).json();
  const cfg = await (await fetch('./world/aurelia.world.json')).json();
  const R = meta.radiusKm * 1000;
  const world = createWorld(cfg);
  const [albedo, height] = await Promise.all([loadTex('./world/v2/' + meta.albedo), loadTex('./world/v2/' + meta.heightMap)]);
  albedo.wrapS = THREE.RepeatWrapping; albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.minFilter = THREE.LinearMipmapLinearFilter; albedo.magFilter = THREE.LinearFilter;
  albedo.generateMipmaps = true; albedo.colorSpace = THREE.NoColorSpace; albedo.anisotropy = 4;
  height.wrapS = THREE.RepeatWrapping; height.wrapT = THREE.ClampToEdgeWrapping;
  height.minFilter = THREE.LinearFilter; height.magFilter = THREE.LinearFilter; height.generateMipmaps = false;

  /* ================= 轨道行星 (M0) ================= */
  const sunOrb = latLonDir(10, -62, new THREE.Vector3()).normalize();
  const orbUni = {
    uAlbedo: { value: albedo }, uHeight: { value: height },
    uR: { value: R }, uHMax: { value: meta.hMax }, uTexel: { value: new THREE.Vector2(1 / meta.width, 1 / meta.height) },
    uSunDir: { value: sunOrb }, uCamPos: { value: new THREE.Vector3() },
    uZen: { value: new THREE.Color(0.16, 0.30, 0.60) }, uHor: { value: new THREE.Color(0.62, 0.74, 0.86) },
    uSunCol: { value: new THREE.Color(1.0, 0.96, 0.88) }, uAtmo: { value: new THREE.Color(0.35, 0.58, 1.0) },
    uExposure: { value: 1.12 }, uDbg: { value: 0 },
  };
  const planet = new THREE.Mesh(buildSphereGrid(160, 80), new THREE.ShaderMaterial({ uniforms: orbUni, vertexShader: PLANET_VERT, fragmentShader: PLANET_FRAG }));
  planet.frustumCulled = false;
  scene.add(planet);

  // 星空
  let starField = null;
  {
    const N = 1400, p = new Float32Array(N * 3), c = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const z = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, s = Math.sqrt(1 - z * z), d = 40 * R;
      p[i * 3] = s * Math.cos(a) * d; p[i * 3 + 1] = z * d; p[i * 3 + 2] = s * Math.sin(a) * d;
      const b = 0.35 + Math.random() * 0.65, warm = Math.random();
      c[i * 3] = b * (0.85 + warm * 0.15); c[i * 3 + 1] = b * (0.9 + warm * 0.05); c[i * 3 + 2] = b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false }));
    stars.frustumCulled = false; stars.renderOrder = -10;
    scene.add(stars);
    starField = stars;
  }
  // 太阳光晕 (轨道)
  const sunMat = new THREE.ShaderMaterial({
    uniforms: { uCol: { value: new THREE.Color(1.0, 0.93, 0.80) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: 'uniform vec3 uCol; varying vec2 vUv; void main(){ float d = length(vUv - 0.5) * 2.0; float a = pow(max(1.0 - d, 0.0), 5.0) * 0.55 + pow(max(1.0 - d, 0.0), 40.0) * 1.4; gl_FragColor = vec4(uCol * a, a); }',
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const sunPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), sunMat);
  sunPlane.scale.setScalar(R * 0.85); sunPlane.frustumCulled = false;
  scene.add(sunPlane);

  /* ================= 飞行模式对象 (M1) ================= */
  const env = {
    uSunDir: { value: new THREE.Vector3(0.4, 0.35, 0.8) },
    uSunCol: { value: new THREE.Color(1.0, 0.94, 0.84) },
    uHemiCol: { value: new THREE.Color(0.34, 0.42, 0.54) },
    uFogCol: { value: new THREE.Color(0.70, 0.79, 0.89) },
    uFogNear: { value: 3000 }, uFogFar: { value: 60000 }, uExposure: { value: 1.18 },
  };
  const skyUni = {
    uZen: { value: new THREE.Color(0.15, 0.31, 0.62) }, uHor: { value: new THREE.Color(0.70, 0.79, 0.89) },
    uSunDir: env.uSunDir, uSunCol: env.uSunCol, uUp: { value: new THREE.Vector3(0, 1, 0) },
  };
  const sky = new THREE.Mesh(new THREE.SphereGeometry(400000, 24, 12), new THREE.ShaderMaterial({
    uniforms: skyUni, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false,
  }));
  sky.renderOrder = 2000; sky.frustumCulled = false; sky.visible = false;
  scene.add(sky);

  const oceanUni = {
    uSunDir: env.uSunDir, uSunCol: env.uSunCol, uZen: skyUni.uZen, uHor: skyUni.uHor, uFogCol: env.uFogCol,
    uFogNear: env.uFogNear, uFogFar: env.uFogFar,
    uDeep: { value: new THREE.Color(0.03, 0.10, 0.19) }, uShallow: { value: new THREE.Color(0.08, 0.26, 0.32) },
  };
  const ocean = new THREE.Mesh(new THREE.SphereGeometry(R, 96, 48), new THREE.ShaderMaterial({
    uniforms: oceanUni, vertexShader: OCEAN_VERT, fragmentShader: OCEAN_FRAG, fog: false,
  }));
  ocean.frustumCulled = false; ocean.visible = false; ocean.matrixAutoUpdate = false;
  scene.add(ocean);

  const terrain = new TerrainV2({ scene, world, R, cfg, env, workers: 3, quality: { pxPerVertex: 12, maxLevel: 15 } });
  const forest = new ForestV2({ scene, world, R, env });
  forest.group.visible = false;
  let forestForce = false;
  const aircraft = new Aircraft();
  aircraft.group.visible = false;
  scene.add(aircraft.group);
  const sunLight = new THREE.DirectionalLight(0xfff3e2, 2.6); sunLight.visible = false;
  const hemiLight = new THREE.HemisphereLight(0xbcd6ee, 0x4c5a48, 1.1); hemiLight.visible = false;
  scene.add(sunLight, sunLight.target, hemiLight);

  /* ================= 状态 ================= */
  let mode = 'orbit';
  const orb = { n: latLonDir(26, 9, new THREE.Vector3()).normalize(), dist: R * 2.35, drag: false, lx: 0, ly: 0, moved: 0, autoResume: 0 };
  const auto = qs.get('spin') !== '0';
  { const dbg = qs.get('dbg'); if (dbg === 'alb') orbUni.uDbg.value = 1; else if (dbg === 'ndl') orbUni.uDbg.value = 2; }
  const S = { n: latLonDir(41.5, 42, new THREE.Vector3()).normalize(), alt: 1200, altT: 1200, heading: 0, bank: 0, gamma: 0, pitchF: 0.03, speed: 55, throttle: 0.43, vs: 0, elapsed: 0 };
  const camSt = { init: false, pos: new THREE.Vector3(), look: new THREE.Vector3(), up: new THREE.Vector3(), fov: 62 };
  const keys = new Set();
  const _E = new THREE.Vector3(), _U = new THREE.Vector3(), _N = new THREE.Vector3(), _nN = new THREE.Vector3(), _F = new THREE.Vector3(), _P = new THREE.Vector3();
  const _right = new THREE.Vector3(), _q = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _ql = new THREE.Quaternion(), _eul = new THREE.Euler(0, 0, 0, 'YXZ'), _m = new THREE.Matrix4();
  const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0);

  function groundAt(n) {
    const lat = Math.asin(clamp(n.y, -1, 1)) * RAD, lon = Math.atan2(n.x, n.z) * RAD;
    return Math.max(0, world.heightAt(lat, lon));
  }

  /* ================= 轨道相机 ================= */
  function updateOrbitCamera() {
    camera.position.copy(orb.n).multiplyScalar(orb.dist);
    localBasis(orb.n, _E, _U, _N);
    _m.makeBasis(_E, _N, _U);
    camera.quaternion.setFromRotationMatrix(_m);
    orbUni.uCamPos.value.copy(camera.position);
    sunPlane.position.copy(sunOrb).multiplyScalar(orb.dist * 6);
    sunPlane.quaternion.copy(camera.quaternion);
  }
  window.addEventListener('pointerdown', (e) => {
    if (mode === 'orbit') { orb.drag = true; orb.lx = e.clientX; orb.ly = e.clientY; orb.moved = 0; }
  });
  window.addEventListener('pointerup', () => { if (orb.drag) { orb.drag = false; if (orb.moved > 2) orb.autoResume = performance.now() + 5000; } });
  window.addEventListener('pointermove', (e) => {
    if (mode !== 'orbit' || !orb.drag) return;
    const dx = e.clientX - orb.lx, dy = e.clientY - orb.ly; orb.lx = e.clientX; orb.ly = e.clientY;
    orb.moved += Math.abs(dx) + Math.abs(dy);
    const rot = (axis, ang) => { _q.setFromAxisAngle(axis, ang); orb.n.applyQuaternion(_q).normalize(); };
    rot(_Y, -dx * 0.0045);
    _right.crossVectors(_Y, orb.n);
    if (_right.lengthSq() > 1e-8) rot(_right.normalize(), -dy * 0.0045);
    if (orb.moved > 2) orb.autoResume = performance.now() + 5000;
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (mode === 'orbit') orb.dist = clamp(orb.dist * Math.exp(e.deltaY * 0.0011), R * 1.28, R * 5);
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.code === 'KeyV' || (e.code === 'Enter' && mode === 'orbit')) {
      if (mode === 'orbit') enterFly(); else exitToOrbit();
      e.preventDefault(); return;
    }
    if (mode === 'fly') { keys.add(e.code); if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault(); }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());

  /* ================= 飞行模型 (沿用 M20b 观光简化版) ================= */
  const CRUISE = { vMin: 32, vMax: 85, aglMin: 120, altRate: 260, bankMax: 0.61 };
  function advanceSphere(dt, fwd) {
    const n = S.n;
    localBasis(n, _E, _U, _N, _nN);
    const ch = Math.cos(S.heading), sh = Math.sin(S.heading);
    _F.copy(_N).multiplyScalar(ch).addScaledVector(_E, -sh);
    const dTheta = (fwd * dt) / R;
    if (Math.abs(dTheta) < 1e-12) return;
    const ct = Math.cos(dTheta), st = Math.sin(dTheta);
    _v.copy(n);
    n.multiplyScalar(ct).addScaledVector(_F, st).normalize();
    _v2.copy(_F).multiplyScalar(ct).addScaledVector(_v, -st);
    localBasis(n, _E, _U, _N, _nN);
    S.heading = Math.atan2(-_v2.dot(_E), _v2.dot(_N));
  }
  function stepFly(dt) {
    S.elapsed += dt;
    const k = keys;
    const roll = ((k.has('KeyA') || k.has('ArrowLeft')) ? 1 : 0) - ((k.has('KeyD') || k.has('ArrowRight')) ? 1 : 0);
    if (k.has('ShiftLeft') || k.has('ShiftRight')) S.throttle = clamp(S.throttle + 0.30 * dt, 0, 1);
    if (k.has('KeyQ')) S.throttle = clamp(S.throttle - 0.30 * dt, 0, 1);
    const vT = CRUISE.vMin + S.throttle * (CRUISE.vMax - CRUISE.vMin);
    S.speed += (vT - S.speed) * (1 - Math.exp(-dt * 0.8));
    if (k.has('KeyW') || k.has('ArrowUp')) S.altT += CRUISE.altRate * dt;
    if (k.has('KeyS') || k.has('ArrowDown')) S.altT -= CRUISE.altRate * dt;
    const g0 = groundAt(S.n);
    const floor = g0 + CRUISE.aglMin;
    if (S.altT < floor) S.altT = floor;
    if (S.altT > 20000) S.altT = 20000;
    const vsCmd = clamp((S.altT - S.alt) * 0.5, -14, 11);
    const gT = Math.asin(clamp(vsCmd / Math.max(S.speed, 20), -0.5, 0.45));
    S.gamma += (gT - S.gamma) * (1 - Math.exp(-dt * 1.6));
    const bankT = roll * CRUISE.bankMax;
    S.bank += (bankT - S.bank) * (1 - Math.exp(-dt * 1.8));
    const psi = Math.abs(S.bank) > 1e-4 ? (9.81 * Math.tan(S.bank)) / Math.max(S.speed, 20) : 0;
    S.heading += psi * dt;
    S.pitchF = S.gamma + 0.035;
    advanceSphere(dt, S.speed * Math.cos(S.gamma));
    S.alt += S.speed * Math.sin(S.gamma) * dt;
    if (S.alt < groundAt(S.n) + CRUISE.aglMin) S.alt = groundAt(S.n) + CRUISE.aglMin;
    S.vs = S.speed * Math.sin(S.gamma);
  }
  const SUN_EL = 24 * DEG, SUN_AZ = 132 * DEG;
  function setSunFromN(n) {
    localBasis(n, _E, _U, _N);
    const se = Math.sin(SUN_EL), ce = Math.cos(SUN_EL);
    env.uSunDir.value.copy(_U).multiplyScalar(se).addScaledVector(_N, Math.cos(SUN_AZ) * ce).addScaledVector(_E, Math.sin(SUN_AZ) * ce).normalize();
  }
  function updateFlyCamera(dt) {
    localBasis(S.n, _E, _U, _N);
    const ch = Math.cos(S.heading), sh = Math.sin(S.heading);
    _F.copy(_N).multiplyScalar(ch).addScaledVector(_E, -sh);
    _right.crossVectors(_F, _U).normalize();
    _P.copy(S.n).multiplyScalar(R + S.alt);
    const dist = 34, hgt = 11.5;
    _v.copy(_P).addScaledVector(_F, -dist).addScaledVector(_U, hgt);
    const gT = groundAt(_v.clone().normalize());
    const tAlt = _v.length() - R;
    if (tAlt < gT + 6) _v.addScaledVector(_U, gT + 6 - tAlt);
    _v2.copy(_P).addScaledVector(_F, 70).addScaledVector(_U, 3 + Math.tan(S.pitchF) * 70);
    if (!camSt.init) {
      camSt.pos.copy(_v); camSt.look.copy(_v2); camSt.up.copy(_U); camSt.fov = 62; camSt.init = true;
    } else {
      camSt.pos.lerp(_v, 1 - Math.exp(-dt * 6.5));
      camSt.look.lerp(_v2, 1 - Math.exp(-dt * 8));
      const rollA = -S.bank * 0.36;
      _v.copy(_U).multiplyScalar(Math.cos(rollA)).addScaledVector(_right, Math.sin(rollA)).normalize();
      camSt.up.lerp(_v, 1 - Math.exp(-dt * 4.5)).normalize();
      const fovT = 62 + clamp((S.speed - 55) * 0.09, 0, 5);
      camSt.fov += (fovT - camSt.fov) * (1 - Math.exp(-dt * 3));
    }
    camera.position.copy(camSt.pos); camera.up.copy(camSt.up); camera.lookAt(camSt.look);
    camera.fov = camSt.fov; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
  }
  function updateAircraft(dt) {
    localBasis(S.n, _E, _U, _N, _nN);
    _m.makeBasis(_E, _U, _nN); _qb.setFromRotationMatrix(_m);
    _eul.set(S.pitchF, S.heading, S.bank, 'YXZ'); _ql.setFromEuler(_eul);
    aircraft.group.quaternion.copy(_qb).multiply(_ql);
    aircraft.group.position.copy(S.n).multiplyScalar(R + S.alt);
    aircraft.update(dt, clamp(0.10 + S.throttle * 0.95, 0.10, 1.12), 0);
  }
  function updateFlyEnv() {
    setSunFromN(S.n);
    const g = groundAt(S.n);
    const agl = Math.max(60, S.alt - g);
    const horizon = Math.sqrt(2 * R * Math.max(agl, 30));
    env.uFogNear.value = Math.max(800, horizon * 0.06);
    env.uFogFar.value = Math.max(8000, horizon * 0.80);
    env.uFogCol.value.setRGB(0.72, 0.80, 0.89);
    skyUni.uHor.value.setRGB(0.72, 0.80, 0.89);
    skyUni.uZen.value.setRGB(0.15, 0.31, 0.62);
    skyUni.uUp.value.copy(S.n);
    sky.position.copy(camera.position);
    sunLight.position.copy(camera.position).addScaledVector(env.uSunDir.value, 5000);
    sunLight.target.position.copy(camera.position);
    sunLight.target.updateMatrixWorld();
  }

  function enterFly(latIn, lonIn, altIn, hdgIn) {
    const wasOrbit = mode === 'orbit';
    mode = 'fly';
    planet.visible = false; sunPlane.visible = false; if (starField) starField.visible = false;
    sky.visible = true; ocean.visible = true; aircraft.group.visible = true; sunLight.visible = true; hemiLight.visible = true;
    forest.group.visible = true; forestForce = true;
    if (latIn != null && lonIn != null) latLonDir(latIn, lonIn, S.n).normalize();
    else if (wasOrbit) S.n.copy(orb.n).normalize();
    const g = groundAt(S.n);
    S.alt = altIn != null ? Math.max(altIn, g + 300) : g + 650;
    S.altT = S.alt; S.heading = (hdgIn != null ? hdgIn : 35) * DEG * -1;
    S.bank = 0; S.gamma = 0; S.pitchF = 0.03; S.speed = 55; S.throttle = 0.43;
    camSt.init = false;
    updateHudMode();
  }
  function exitToOrbit() {
    mode = 'orbit';
    planet.visible = true; sunPlane.visible = true; if (starField) starField.visible = true;
    sky.visible = false; ocean.visible = false; aircraft.group.visible = false; sunLight.visible = false; hemiLight.visible = false; forest.group.visible = false;
    orb.n.copy(S.n).normalize(); orb.dist = R * 2.35; orb.autoResume = 0;
    camera.fov = 62; camera.updateProjectionMatrix();
    updateHudMode();
  }
  function updateHudMode() {
    const hint = $('hint');
    if (hint) hint.innerHTML = mode === 'orbit'
      ? '拖动旋转 · 滚轮缩放 · 按 <b>V / Enter</b> 进入飞行（v2-M1：地形流送 + 简化飞行）'
      : '<b>A/D</b> 转向 · <b>W/S</b> 升降 · <b>Shift/Q</b> 速度 · <b>V</b> 返回轨道';
  }

  /* ================= 主循环 ================= */
  let fpsEma = 60, hudT = 0, last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000)); last = now;
    fpsEma = fpsEma * 0.92 + (1 / dt) * 0.08;
    if (mode === 'orbit') {
      if (auto && !orb.drag && now > orb.autoResume) { _q.setFromAxisAngle(_Y, 0.022 * dt); orb.n.applyQuaternion(_q).normalize(); }
      updateOrbitCamera();
      renderer.render(scene, camera);
    } else {
      stepFly(dt);
      updateFlyCamera(dt);
      updateAircraft(dt);
      updateFlyEnv();
      terrain.update(camera, renderer.domElement.height);
      forest.update(camera, forestForce); forestForce = false;
      renderer.render(scene, camera);
    }
    hudT -= dt;
    if (hudT <= 0) {
      hudT = 0.25;
      const info = renderer.info.render;
      $('hTri').textContent = (info.triangles / 1000).toFixed(1) + 'k';
      $('hCall').textContent = String(info.calls);
      $('hFps').textContent = String(Math.round(fpsEma));
      if (mode === 'orbit') {
        $('hInfo').textContent = `轨道 · 数据 ${((albedo.bytes + height.bytes) / 1048576).toFixed(2)}MB`;
        if ($('hFly')) $('hFly').textContent = '';
      } else {
        const st = terrain.stats();
        const lat = Math.asin(clamp(S.n.y, -1, 1)) * RAD, lon = Math.atan2(S.n.x, S.n.z) * RAD;
        const hd = (((-S.heading * RAD) % 360) + 360) % 360;
        if ($('hFly')) $('hFly').textContent = `高度 ${Math.round(S.alt)} m · 空速 ${Math.round(S.speed * 3.6)} km/h · 航向 ${Math.round(hd)}° · ${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
        $('hInfo').textContent = `瓦片 ${st.vis}/${st.tiles} 待建 ${st.pending} · LOD×${st.lod} · 数据 ${((albedo.bytes + height.bytes) / 1048576).toFixed(2)}MB`;
      }
    }
  }

  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  });

  $('boot').style.opacity = '0';
  setTimeout(() => { $('boot').style.display = 'none'; }, 500);
  $('hBuild').textContent = '山海界 ' + BUILD;
  updateOrbitCamera(); updateHudMode();
  requestAnimationFrame(frame);
  if (qs.get('mode') === 'fly') {
    enterFly(qs.get('lat') != null ? parseFloat(qs.get('lat')) : null, qs.get('lon') != null ? parseFloat(qs.get('lon')) : null, qs.get('alt') != null ? parseFloat(qs.get('alt')) : null, qs.get('hdg') != null ? parseFloat(qs.get('hdg')) : null);
  }

  window.__v2 = {
    BUILD, meta, R, world, orbit: orb, camera, scene, renderer, terrain,
    get mode() { return mode; }, S, env,
    enterFly, exitToOrbit,
    forest,
    stats: () => ({ mode, tris: renderer.info.render.triangles, calls: renderer.info.render.calls, fps: +fpsEma.toFixed(1), ...terrain.stats(), trees: forest.counts, bytes: albedo.bytes + height.bytes }),
    step: (n = 1, dt = 1 / 30) => {
      for (let i = 0; i < n; i++) {
        if (mode === 'fly') { stepFly(dt); updateFlyCamera(dt); updateAircraft(dt); updateFlyEnv(); terrain.update(camera, renderer.domElement.height); forest.update(camera, false); }
      }
    },
    render: () => { renderer.render(scene, camera); },
    setKeys: (arr) => { keys.clear(); for (const c of arr || []) keys.add(c); },
    ready: true,
  };
  console.log('[SHANHAI v2] ' + BUILD + ' ready');
}

boot().catch((e) => { console.error(e); const n = $('bootNote'); if (n) n.textContent = '启动失败: ' + (e && e.message || e); });
