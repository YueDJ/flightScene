// 山海界 · 矢量河流水面叠加 (M13k / M13l 流动波纹)
// 地形顶点色只能把河道画成 68 m 网格宽的"折线蓝块"(岸线生硬)。这里直接读 worldgen 的河流折线与水位剖面
// (rv.path / rv.wl / rv.pathS), 沿河道生成贴合水面的窄条带 (ribbon) 网格:
//   · 半宽 = 河道半宽 × 0.88 × 源头收窄 (略收进下切河槽内, 不压到两岸坡面)
//   · 半径 = R + 水位 + 0.35 m (略高于河槽底 2.4 m, 低于岸坡)
//   · 片元着色器: 沿河流动的噪声波纹法线 + 菲涅尔天空反射 + 太阳高光 + 岸线 alpha 渐隐 + 场景雾
import * as THREE from 'three';

const RIVER_VERT = `
attribute float aV;          // 横向位置 (-1 左岸 .. +1 右岸)
varying vec3 vWPos;
varying vec2 vUv;            // x = 沿河里程 (m), y = 横向位置 (-1..1)
varying float vAcross;       // 横向距离 (m)
#include <common>
#include <fog_pars_vertex>
void main() {
  vWPos = (modelMatrix * vec4(position, 1.0)).xyz;
  vUv = uv;
  vAcross = uv.y;
  vec4 mvPosition = viewMatrix * vec4(vWPos, 1.0);
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const RIVER_FRAG = `
uniform float uTime;
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform vec3 uSkyZen;
uniform vec3 uSkyHor;
varying vec3 vWPos;
varying vec2 vUv;
varying float vAcross;
#include <common>
#include <fog_pars_fragment>
float rvHash(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float rvNoise(vec2 x) {
  vec2 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  float a = rvHash(i), b = rvHash(i + vec2(1.0, 0.0)), c = rvHash(i + vec2(0.0, 1.0)), d = rvHash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  vec3 V = normalize(cameraPosition - vWPos);
  vec3 up = normalize(vWPos);
  // 切平面基
  vec3 t1 = normalize(cross(up, vec3(0.0, 1.0, 0.0)) + vec3(1e-3, 0.0, 2e-3));
  vec3 t2 = cross(up, t1);
  // 沿河向下游流动: 坐标随时间平移 (顺流 vUv.x 增大方向), 横纵同尺度保持波纹各向同性
  vec2 q = vec2(vUv.x - uTime * 2.2, vUv.y);
  float n1 = rvNoise(q * 0.11);
  float n2 = rvNoise(q * vec2(0.27, 0.19) + vec2(3.1, 7.3) + vec2(-uTime * 0.35, 0.0));
  float n3 = rvNoise(q * vec2(0.62, 0.47) + vec2(5.7, 1.9) + vec2(-uTime * 0.55, 0.0));
  float dx = (n1 - 0.5) * 0.55 + (n2 - 0.5) * 0.38 + (n3 - 0.5) * 0.22;
  float dz = (n2 - 0.5) * 0.42 + (n3 - 0.5) * 0.28;
  vec3 N = normalize(up + t1 * dx * 0.85 + t2 * dz * 0.70);
  float cosV = max(dot(N, V), 0.0);
  float fres = pow(1.0 - cosV, 4.0);
  vec3 R = reflect(-V, N);
  float ry = clamp(dot(R, up) * 0.5 + 0.5, 0.0, 1.0);
  vec3 refl = mix(uSkyHor, uSkyZen, ry);
  vec3 body = mix(vec3(0.040, 0.130, 0.145), vec3(0.016, 0.056, 0.076), clamp(0.5 + (n1 - 0.5) * 1.2, 0.0, 1.0));
  vec3 col = mix(body, refl, clamp(0.18 + 0.70 * fres, 0.0, 0.95));
  float glint = pow(max(dot(R, normalize(uSunDir)), 0.0), 220.0);
  col += uSunCol * glint * 1.3;
  // 岸线柔边: 左右两端 (|v|→1) alpha 渐隐, 让水面融入河岸地形
  float edge = 1.0 - smoothstep(0.72, 1.0, abs(vUv.y));
  gl_FragColor = vec4(col, 0.94 * mix(0.35, 1.0, edge));
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export function createRiverOverlay(world) {
  const R = world.radiusKm * 1000;
  const group = new THREE.Group();
  group.name = 'river-overlay';
  const mat = new THREE.ShaderMaterial({
    uniforms: THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0, 0.7, 0.7) },
        uSunCol: { value: new THREE.Color(1, 0.95, 0.85) },
        uSkyZen: { value: new THREE.Color(0.10, 0.26, 0.58) },
        uSkyHor: { value: new THREE.Color(0.65, 0.75, 0.85) },
      },
    ]),
    vertexShader: RIVER_VERT, fragmentShader: RIVER_FRAG,
    // M23: 视锥剔除交给 three (按河流各自包围球), 不再每条河都每帧提交; depthWrite:false 避免透明带遮挡后续透明体,
    // polygonOffset 让贴水面的河带在与地形网格近似共面处稳定胜出 (不再被地形断续盖住成"闪烁虚线")
    transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: true,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  mat.name = 'shanhai-river';
  let totalVerts = 0;
  for (const rv of world.rivers) {
    const path = rv.path, wl = rv.wl, S = rv.pathS;
    if (!path || !wl || path.length < 2) continue;
    const n = path.length;
    const pos = new Float32Array(n * 2 * 3);
    const uv = new Float32Array(n * 2 * 2);
    const aV = new Float32Array(n * 2);
    const idx = new Uint32Array((n - 1) * 6);
    let along = 0;
    let px = 0, py = 0, pz = 0;
    for (let i = 0; i < n; i++) {
      const p = path[i];
      if (i > 0) along += Math.hypot(p.x - px, p.y - py, p.z - pz) * R;
      px = p.x; py = p.y; pz = p.z;
      const q1 = path[Math.min(n - 1, i + 1)], q0 = path[Math.max(0, i - 1)];
      let tx = q1.x - q0.x, ty = q1.y - q0.y, tz = q1.z - q0.z;
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      // 侧向 = 切向 × 径向 (单位向量, 与地表相切)
      let sx = ty * p.z - tz * p.y, sy = tz * p.x - tx * p.z, sz = tx * p.y - ty * p.x;
      const sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;
      const s = S ? S[i] : i / (n - 1);
      const half = 0.5 * (rv.width0 + (rv.width1 - rv.width0) * Math.pow(s, 1.1)); // km
      // 源头收窄 (自然喇叭口)
      const taper = Math.min(1, 0.35 + s * 6.0);
      const w = half * 0.88 * taper * 1000; // m
      const rr = R + wl[i] + 0.35;
      const ang = w / R;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      for (let k = 0; k < 2; k++) {
        const sgn = k === 0 ? 1 : -1;
        let dx = p.x * ca + sx * sa * sgn, dy = p.y * ca + sy * sa * sgn, dz = p.z * ca + sz * sa * sgn;
        const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl;
        const o = (i * 2 + k) * 3, o2 = (i * 2 + k) * 2, oi = i * 2 + k;
        pos[o] = dx * rr; pos[o + 1] = dy * rr; pos[o + 2] = dz * rr;
        uv[o2] = along; uv[o2 + 1] = sgn; // 沿河里程 (m) / 横向 -1..1
        aV[oi] = sgn;
      }
    }
    let t = 0;
    for (let i = 0; i < n - 1; i++) {
      const a = i * 2, b = a + 1, c = a + 2, d = a + 3;
      idx[t++] = a; idx[t++] = b; idx[t++] = c;
      idx[t++] = b; idx[t++] = d; idx[t++] = c;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aV', new THREE.BufferAttribute(aV, 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'river-' + (rv.id || '');
    mesh.renderOrder = 2;
    group.add(mesh);
    totalVerts += n * 2;
  }
  group.userData.verts = totalVerts;
  group.userData.sync = (view) => {
    const u = mat.uniforms;
    u.uTime.value = view.timeU.value;
    u.uSunDir.value.copy(view.sunDirU.value);
    u.uSunCol.value.copy(view.domeMat.uniforms.uSun.value);
    u.uSkyZen.value.copy(view.skyZenU.value);
    u.uSkyHor.value.copy(view.skyHorU.value);
  };
  return group;
}
