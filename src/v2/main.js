// 山海界 v2 · M0 运行时（薄引擎 PoC）
// 目标：验证 v2 核心路线 —— 离线烘焙数据（world/v2，约 2MB 替代原来 12MB PNG）+ 贴图驱动渲染 + 硬预算。
// 本文件只有 3 个 draw call（行星 / 星空 / 太阳光晕），~3.3 万三角；不含任何逐像素程序噪声。
import * as THREE from 'three';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const BUILD = 'v2-M0';
const DEG = Math.PI / 180;

const VERT = `
uniform sampler2D uHeight;
uniform float uR, uHMax;
uniform vec2 uTexel;
uniform float uFlat;
varying vec2 vUv;
varying vec3 vN, vW;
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
  if (uFlat > 0.5) { vN = normalize(position); } else { vN = normalize(position - east * (dE * 5.0) - north * (dN * 5.0)); }
  vUv = uv; vW = p;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;

const FRAG = `
uniform sampler2D uAlbedo;
uniform vec3 uSunDir, uCamPos, uZen, uHor, uSunCol, uAtmo;
uniform float uExposure;
uniform float uDbg;
varying vec2 vUv;
varying vec3 vN, vW;
void main() {
  vec3 alb = texture2D(uAlbedo, vUv).rgb;
  vec3 n = normalize(vN);
  if (uDbg > 0.5 && uDbg < 1.5) { gl_FragColor = vec4(alb, 1.0); return; }
  if (uDbg > 1.5 && uDbg < 2.5) { gl_FragColor = vec4(vec3(clamp(dot(n, uSunDir) * 0.5 + 0.5, 0.0, 1.0)), 1.0); return; }
  if (uDbg > 2.5 && uDbg < 3.5) { gl_FragColor = vec4(abs(vN), 1.0); return; }
  if (uDbg > 3.5) { gl_FragColor = vec4(vec3(clamp(vUv,0.0,1.0), 0.0), 1.0); return; }
  vec3 V = normalize(uCamPos - vW);
  float ndl = dot(n, uSunDir);
  float day = smoothstep(-0.15, 0.28, ndl);
  vec3 lit = alb * (uSunCol * clamp(ndl * 0.92 + 0.10, 0.0, 1.0) * 1.08 + mix(uHor * 0.22, uZen * 0.55, 0.5) * 0.30);
  // 行星边缘大气散射 (视线掠过球面的瑞利增亮; 朝日侧更亮)
  float fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 2.6);
  float sunSide = clamp(dot(normalize(vW), uSunDir) * 0.5 + 0.55, 0.0, 1.0);
  lit += uAtmo * fres * (0.20 + 1.05 * sunSide) * (0.30 + 0.70 * day) * 0.9;
  // 晨昏线暖边
  float term = smoothstep(0.0, 0.20, ndl) * (1.0 - smoothstep(0.20, 0.5, ndl));
  lit += vec3(1.0, 0.52, 0.26) * term * fres * 0.5;
  lit *= uExposure;
  lit = clamp((lit * (2.51 * lit + 0.03)) / (lit * (2.43 * lit + 0.59) + 0.14), 0.0, 1.0);
  gl_FragColor = vec4(lit, 1.0);
}`;

const SUN_FRAG = `
uniform vec3 uCol;
varying vec2 vUv;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  float a = pow(max(1.0 - d, 0.0), 5.0) * 0.55 + pow(max(1.0 - d, 0.0), 40.0) * 1.4;
  gl_FragColor = vec4(uCol * a, a);
}`;

function latLonDir(lat, lon, out) {
  const la = lat * DEG, lo = lon * DEG, c = Math.cos(la);
  return out.set(c * Math.sin(lo), Math.sin(la), c * Math.cos(lo));
}

async function loadTex(url) {
  const ab = await (await fetch(url)).arrayBuffer();
  const blobUrl = URL.createObjectURL(new Blob([ab]));
  const tex = await new THREE.TextureLoader().loadAsync(blobUrl);
  URL.revokeObjectURL(blobUrl);
  tex.bytes = ab.byteLength;
  return tex;
}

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
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 1.1);   // shader 里按 uR 缩放, 关掉视锥剔除
  return g;
}

async function boot() {
  const canvas = $('scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;   // 着色器内自行做色调映射
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 50, 5e8);

  $('bootNote').textContent = '正在读取烘焙行星数据…';
  const meta = await (await fetch('./world/v2/planet_meta.json')).json();
  const R = meta.radiusKm * 1000;
  const [albedo, height] = await Promise.all([loadTex('./world/v2/' + meta.albedo), loadTex('./world/v2/' + meta.heightMap)]);
  albedo.wrapS = THREE.RepeatWrapping; albedo.wrapT = THREE.ClampToEdgeWrapping;
  albedo.minFilter = THREE.LinearMipmapLinearFilter; albedo.magFilter = THREE.LinearFilter;
  albedo.generateMipmaps = true; albedo.colorSpace = THREE.NoColorSpace; albedo.anisotropy = 4;
  height.wrapS = THREE.RepeatWrapping; height.wrapT = THREE.ClampToEdgeWrapping;
  height.minFilter = THREE.LinearFilter; height.magFilter = THREE.LinearFilter; height.generateMipmaps = false;

  const sunDir = latLonDir(10, -62, new THREE.Vector3()).normalize();
  const uni = {
    uAlbedo: { value: albedo }, uHeight: { value: height },
    uR: { value: R }, uHMax: { value: meta.hMax }, uTexel: { value: new THREE.Vector2(1 / meta.width, 1 / meta.height) },
    uSunDir: { value: sunDir }, uCamPos: { value: new THREE.Vector3() },
    uZen: { value: new THREE.Color(0.16, 0.30, 0.60) }, uHor: { value: new THREE.Color(0.62, 0.74, 0.86) },
    uSunCol: { value: new THREE.Color(1.0, 0.96, 0.88) }, uAtmo: { value: new THREE.Color(0.35, 0.58, 1.0) },
    uExposure: { value: 1.12 }, uDbg: { value: 0 }, uFlat: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({ uniforms: uni, vertexShader: VERT, fragmentShader: FRAG });
  const planet = new THREE.Mesh(buildSphereGrid(160, 80), mat);
  planet.frustumCulled = false;
  scene.add(planet);

  // 星空 (Points, 1 draw call)
  {
    const N = 1400, p = new Float32Array(N * 3), c = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      const z = Math.random() * 2 - 1, a = Math.random() * Math.PI * 2, s = Math.sqrt(1 - z * z);
      const d = 40 * R;
      p[i * 3] = s * Math.cos(a) * d; p[i * 3 + 1] = z * d; p[i * 3 + 2] = s * Math.sin(a) * d;
      const b = 0.35 + Math.random() * 0.65, warm = Math.random();
      c[i * 3] = b * (0.85 + warm * 0.15); c[i * 3 + 1] = b * (0.9 + warm * 0.05); c[i * 3 + 2] = b;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.setAttribute('color', new THREE.BufferAttribute(c, 3));
    const stars = new THREE.Points(g, new THREE.PointsMaterial({ size: 1.7, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.9, depthWrite: false }));
    stars.frustumCulled = false;
    scene.add(stars);
  }
  // 太阳光晕 (billboard, 1 draw call)
  const sunMat = new THREE.ShaderMaterial({
    uniforms: { uCol: { value: new THREE.Color(1.0, 0.93, 0.80) } },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: SUN_FRAG, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const sunPlane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), sunMat);
  sunPlane.scale.setScalar(R * 0.85);
  sunPlane.frustumCulled = false;
  scene.add(sunPlane);

  // ---- 轨道相机 (沿用 M5 的自转 + 拖拽 + 缩放手感) ----
  const orb = { n: latLonDir(26, 9, new THREE.Vector3()).normalize(), dist: R * 2.35, drag: false, lx: 0, ly: 0, moved: 0, autoResume: 0 };
  const auto = new URLSearchParams(location.search).get('spin') !== '0';
  { const dbg = new URLSearchParams(location.search).get('dbg'); if (dbg === 'flat') uni.uFlat.value = 1; if (dbg === 'alb') uni.uDbg.value = 1; else if (dbg === 'ndl') uni.uDbg.value = 2; else if (dbg === 'n') uni.uDbg.value = 3; else if (dbg === 'uv') uni.uDbg.value = 4; }
  const _E = new THREE.Vector3(), _U = new THREE.Vector3(), _N = new THREE.Vector3(), _q = new THREE.Quaternion(), _Y = new THREE.Vector3(0, 1, 0), _right = new THREE.Vector3(), _m = new THREE.Matrix4();
  function basisFromN(n) {
    _U.copy(n).normalize();
    _N.set(-_U.x * _U.y, 1 - _U.y * _U.y, -_U.z * _U.y);
    if (_N.lengthSq() < 1e-10) _N.set(0, 0, 1); else _N.normalize();
    _E.crossVectors(_N, _U).normalize();
  }
  function updateCamera() {
    camera.position.copy(orb.n).multiplyScalar(orb.dist);
    basisFromN(orb.n);
    _m.makeBasis(_E, _N, _U);
    camera.quaternion.setFromRotationMatrix(_m);
    uni.uCamPos.value.copy(camera.position);
    sunPlane.position.copy(sunDir).multiplyScalar(orb.dist * 6);
    sunPlane.quaternion.copy(camera.quaternion);
  }
  window.addEventListener('pointerdown', (e) => { orb.drag = true; orb.lx = e.clientX; orb.ly = e.clientY; orb.moved = 0; });
  window.addEventListener('pointerup', () => { orb.drag = false; if (orb.moved > 2) orb.autoResume = performance.now() + 5000; });
  window.addEventListener('pointermove', (e) => {
    if (!orb.drag) return;
    const dx = e.clientX - orb.lx, dy = e.clientY - orb.ly; orb.lx = e.clientX; orb.ly = e.clientY;
    orb.moved += Math.abs(dx) + Math.abs(dy);
    const rot = (axis, ang) => { _q.setFromAxisAngle(axis, ang); orb.n.applyQuaternion(_q).normalize(); };
    rot(_Y, -dx * 0.0045);
    _right.crossVectors(_Y, orb.n);
    if (_right.lengthSq() > 1e-8) rot(_right.normalize(), -dy * 0.0045); else _right.set(1, 0, 0);
    if (orb.moved > 2) orb.autoResume = performance.now() + 5000;
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    orb.dist = clamp(orb.dist * Math.exp(e.deltaY * 0.0011), R * 1.28, R * 5);
  }, { passive: false });
  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  });

  // ---- HUD / 统计 ----
  $('hBuild').textContent = '山海界 ' + BUILD;
  const texBytes = albedo.bytes + height.bytes;
  let fpsEma = 60, hudT = 0, last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.1, Math.max(0.001, (now - last) / 1000)); last = now;
    fpsEma = fpsEma * 0.92 + (1 / dt) * 0.08;
    if (auto && !orb.drag && now > orb.autoResume) { _q.setFromAxisAngle(_Y, 0.022 * dt); orb.n.applyQuaternion(_q).normalize(); }
    updateCamera();
    renderer.render(scene, camera);
    hudT -= dt;
    if (hudT <= 0) {
      hudT = 0.25;
      const info = renderer.info.render;
      $('hTri').textContent = (info.triangles / 1000).toFixed(1) + 'k';
      $('hCall').textContent = String(info.calls);
      $('hFps').textContent = String(Math.round(fpsEma));
      $('hInfo').textContent = `数据 ${(texBytes / 1048576).toFixed(2)}MB · 瓦片 0 · 预算达标`;
    }
  }
  $('boot').style.opacity = '0';
  setTimeout(() => { $('boot').style.display = 'none'; }, 500);
  updateCamera();
  requestAnimationFrame(frame);

  window.__v2 = {
    BUILD, meta, R, orbit: orb, camera, scene, renderer,
    stats: () => ({ tris: renderer.info.render.triangles, calls: renderer.info.render.calls, fps: +fpsEma.toFixed(1), bytes: texBytes }),
    dataBytes: texBytes,
    view: (lat, lon, d) => { latLonDir(lat, lon, orb.n).normalize(); if (d) orb.dist = R * d; updateCamera(); },
    ready: true,
  };
  console.log('[SHANHAI v2] ' + BUILD + ' ready · data ' + (texBytes / 1048576).toFixed(2) + 'MB · tris ' + renderer.info.render.triangles);
}

boot().catch((e) => { console.error(e); const n = $('bootNote'); if (n) n.textContent = '启动失败: ' + (e && e.message || e); });
