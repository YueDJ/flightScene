// 山海界 v2 · 水体系统 (M11): 内陆河流 + 湖泊水面
// 取代 v1 riveroverlay: 统一走 v2 的 logdepth / 光照 / ACES / 空气透视管线
//   · 河流: 沿 worldgen 河道折线生成贴水 ribbon (aDepth 河槽深 / aFlow 流向 / aRapid 急流度 / aHalfW 半宽)
//     片元: 沿流下载的 3 层噪声法线 + 深度色 (浅青玉→深墨蓝) + 菲涅尔天空反射 + 太阳高光 + 急流/岸线白沫
//   · 湖泊: 每个湖按 worldgen 椭圆湖盆生成贴水网格 (水位 lk.level), 平静湖面: 微风法线 + 菲涅尔 + 岸线渐隐
//   · 通过 SceneManager 清单包加载 (sync 每帧同步 uTime/太阳/天空/雾/曝光)
import * as THREE from 'three';

const DEG = Math.PI / 180, RAD = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// 可平铺噪声 (128² RGBA: r 低频 / g 中频 / b 高频)
function makeWaterNoise() {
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
    d[i] = Math.round(clamp(vn(u, v, 3, 11) * 0.55 + vn(u, v, 6, 23) * 0.30 + vn(u, v, 12, 37) * 0.15, 0, 1) * 255);
    d[i + 1] = Math.round(clamp(vn(u, v, 8, 51) * 0.55 + vn(u, v, 17, 67) * 0.30 + vn(u, v, 34, 83) * 0.15, 0, 1) * 255);
    d[i + 2] = Math.round(clamp(vn(u, v, 22, 97) * 0.55 + vn(u, v, 47, 113) * 0.30 + vn(u, v, 96, 131) * 0.15, 0, 1) * 255);
    d[i + 3] = 255;
  }
  const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

const W_VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
attribute float aDepth; attribute vec3 aFlow; attribute float aRapid; attribute float aHalfW; attribute vec2 aSize;
varying vec3 vW; varying vec2 vUv; varying float vDepth; varying float vRapid; varying float vHalfW; varying vec3 vFlow; varying vec2 vSize;
void main() {
  vW = (modelMatrix * vec4(position, 1.0)).xyz;
  vUv = uv; vDepth = aDepth; vRapid = aRapid; vHalfW = aHalfW; vFlow = aFlow; vSize = aSize;
  gl_Position = projectionMatrix * viewMatrix * vec4(vW, 1.0);
  #include <logdepthbuf_vertex>
}`;

const W_FRAG_COMMON = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uTime, uFogNear, uFogFar, uExposure;
uniform vec3 uSunDir, uSunCol, uZen, uHor, uFogCol;
uniform sampler2D uTex;
varying vec3 vW; varying vec2 vUv; varying float vDepth; varying float vRapid; varying float vHalfW; varying vec3 vFlow; varying vec2 vSize;
vec3 waces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
vec3 wfog(vec3 c) {
  float ff = smoothstep(uFogNear, uFogFar, distance(vW, cameraPosition));
  return mix(c, uFogCol, ff);
}`;

const RIVER_FRAG = W_FRAG_COMMON + `
void main() {
  #include <logdepthbuf_fragment>
  vec3 up = normalize(vW);
  vec3 V = normalize(cameraPosition - vW);
  vec3 flow = vFlow - up * dot(vFlow, up);
  float fl = length(flow);
  flow = fl > 1e-5 ? flow / fl : normalize(cross(up, vec3(0.0, 0.0, 1.0)));
  vec3 side = normalize(cross(up, flow));
  float along = vUv.x, across = vUv.y * vHalfW;
  // 流水: 三层噪声沿下游平移 (缓波 / 中波 / 细涟漪), 急流段更碎
  float wA = texture2D(uTex, vec2(along * 0.0040 - uTime * 0.11, across * 0.0060)).g - 0.5;
  float wB = texture2D(uTex, vec2(along * 0.0110 - uTime * 0.28, across * 0.0160 + 0.31)).g - 0.5;
  float wC = texture2D(uTex, vec2(along * 0.0300 - uTime * 0.70, across * 0.0430 + 0.63)).b - 0.5;
  float wB2 = texture2D(uTex, vec2(along * 0.0110 - uTime * 0.28, across * 0.0160 + 0.335)).g - 0.5;
  float rough = 0.60 + 0.70 * vRapid;
  vec3 N = normalize(up + flow * ((wA * 0.55 + wB * 0.45 + wC * 0.22) * 0.42 * rough) + side * ((wB - wB2) * 0.50 + wC * 0.14));
  float cosV = max(dot(N, V), 0.0);
  float fres = 0.04 + 0.96 * pow(1.0 - cosV, 5.0);
  vec3 R = reflect(-V, N);
  float ry = clamp(dot(R, up) * 0.5 + 0.5, 0.0, 1.0);
  vec3 skyRef = mix(uHor, uZen, pow(ry, 0.6));
  float shoreK = 1.0 - smoothstep(0.55, 1.0, abs(vUv.y));
  float depthM = vDepth * (0.30 + 0.70 * shoreK);
  float deepK = 1.0 - exp(-depthM / 1.9);
  vec3 shallowC = mix(vec3(0.080, 0.235, 0.230), vec3(0.115, 0.270, 0.270), vRapid * 0.6);
  vec3 deepC = vec3(0.016, 0.064, 0.094);
  vec3 body = mix(shallowC, deepC, deepK);
  vec3 lit = body * (uSunCol * 0.55 + uZen * 0.50 + uHor * 0.45);
  vec3 col = mix(lit, skyRef, clamp(0.10 + 0.84 * fres, 0.0, 0.90));
  float sd0 = max(dot(R, uSunDir), 0.0);
  col += uSunCol * (pow(sd0, 90.0) * 0.55 + pow(sd0, 10.0) * 0.05);
  // 白沫: 急流/落差段 + 岸边细沫
  float fn = texture2D(uTex, vec2(along * 0.020 - uTime * 0.90, across * 0.030)).b;
  float fn2 = texture2D(uTex, vec2(along * 0.047 - uTime * 1.7, across * 0.07 + 0.2)).g;
  float foam = smoothstep(0.56, 0.86, fn * 0.50 + fn2 * 0.24 + (wB + 0.5) * 0.26 + (vRapid - 0.55) * 0.62) * (0.20 + 0.80 * vRapid);
  float edgeF = smoothstep(0.78, 0.98, abs(vUv.y)) * smoothstep(0.45, 0.80, fn + (wA + 0.5) * 0.35) * 0.22;
  foam = clamp(foam + edgeF, 0.0, 1.0);
  col = mix(col, vec3(0.88, 0.93, 0.96) * (uSunCol * 0.62 + uHor * 0.46), foam * 0.78);
  col = wfog(col);
  gl_FragColor = vec4(waces(col * uExposure), 1.0);
  gl_FragColor.a = clamp(0.52 + 0.42 * smoothstep(0.0, 0.7, depthM), 0.0, 1.0) * (1.0 - smoothstep(0.76, 1.0, abs(vUv.y))) + foam * 0.06;
}`;

const LAKE_FRAG = W_FRAG_COMMON + `
void main() {
  #include <logdepthbuf_fragment>
  float r = length(vec2(vUv.x, vUv.y));
  if (r > 1.0) discard;
  vec3 up = normalize(vW);
  vec3 V = normalize(cameraPosition - vW);
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), up) + vec3(1e-4, 0.0, 0.0));
  vec3 north = normalize(cross(up, east));
  // 微风涟漪 (米制坐标, 小尺度): 两组缓波 + 细涟漪
  vec2 m = vUv * vSize;
  float wA = texture2D(uTex, m * 0.0016 + vec2(uTime * 0.0040, uTime * 0.0025)).g - 0.5;
  float wC = texture2D(uTex, m * 0.0014 + vec2(-uTime * 0.0030, uTime * 0.0020) + 0.37).g - 0.5;
  float wB = texture2D(uTex, m * 0.0062 + vec2(-uTime * 0.0110, uTime * 0.0070)).b - 0.5;
  vec3 N = normalize(up + east * (wA * 0.42 + wB * 0.30) + north * (wC * 0.42 + wB * 0.24));
  float cosV = max(dot(N, V), 0.0);
  float fres = 0.03 + 0.97 * pow(1.0 - cosV, 4.5);
  vec3 R = reflect(-V, N);
  float ry = clamp(dot(R, up) * 0.5 + 0.5, 0.0, 1.0);
  vec3 skyRef = mix(uHor, uZen, pow(ry, 0.55));
  float depthM = vDepth * clamp(1.0 - r * r, 0.0, 1.0) + 0.6;
  float calK = 1.0 - exp(-depthM / 4.5);          // 浅水带更青绿
  vec3 shallowC = vec3(0.090, 0.265, 0.250);
  vec3 deepC = vec3(0.015, 0.064, 0.098);
  vec3 body = mix(shallowC, deepC, calK);
  vec3 lit = body * (uSunCol * 0.55 + uZen * 0.50 + uHor * 0.42);
  vec3 col = mix(lit, skyRef, clamp(0.06 + 0.92 * fres, 0.0, 0.92));
  float sd0 = max(dot(R, uSunDir), 0.0);
  col += uSunCol * (pow(sd0, 160.0) * 0.85 + pow(sd0, 26.0) * 0.06);
  // 近岸细浪白边 (很淡)
  float fnoise = texture2D(uTex, m * 0.010 + vec2(uTime * 0.02, 0.0)).b;
  float rim = smoothstep(0.88, 0.995, r) * smoothstep(0.46, 0.80, fnoise);
  col = mix(col, vec3(0.86, 0.92, 0.95) * (uSunCol * 0.58 + uHor * 0.46), rim * 0.40);
  col = wfog(col);
  gl_FragColor = vec4(waces(col * uExposure), 1.0);
  gl_FragColor.a = 0.95 * (1.0 - smoothstep(0.955, 1.0, r)) * mix(0.80, 1.0, smoothstep(0.0, 2.5, depthM));
}`;

export function createWater(world) {
  const R = world.radiusKm * 1000;
  const group = new THREE.Group();
  group.name = 'water-v2';
  const noiseTex = makeWaterNoise();
  const mkMat = (frag, side) => {
    const u = {
      uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 0.5, 0.8) }, uSunCol: { value: new THREE.Color(1, 0.95, 0.85) },
      uZen: { value: new THREE.Color(0.16, 0.32, 0.62) }, uHor: { value: new THREE.Color(0.70, 0.79, 0.89) },
      uFogCol: { value: new THREE.Color(0.72, 0.80, 0.89) }, uFogNear: { value: 3000 }, uFogFar: { value: 60000 }, uExposure: { value: 1.18 },
      uTex: { value: noiseTex },
    };
    return new THREE.ShaderMaterial({
      uniforms: u, vertexShader: W_VERT, fragmentShader: frag, transparent: true, depthWrite: false, side: side || THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
  };
  const matRiver = mkMat(RIVER_FRAG);
  const matLake = mkMat(LAKE_FRAG);
  const riverGroup = new THREE.Group(); riverGroup.name = 'rivers';
  const lakeGroup = new THREE.Group(); lakeGroup.name = 'lakes';
  group.add(riverGroup, lakeGroup);

  // ---------- 河流 ribbon (沿河道重采样: 弦长 ≤1.2km, 贴合球面水位曲线, 不再下沉/弯曲穿透) ----------
  let rvVerts = 0;
  const RSTEP = 1200; // m
  for (const rv of world.rivers || []) {
    const path = rv.path, wl = rv.wl, S = rv.pathS;
    if (!path || !wl || path.length < 2) continue;
    const n = path.length;
    // 原始站点: 河槽深度
    const stDepth = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const p = path[i];
      const lat = Math.asin(clamp(p.y, -1, 1)) * RAD, lon = Math.atan2(p.x, p.z) * RAD;
      let bed = 0; try { bed = world.heightAt(lat, lon); } catch (_) { bed = wl[i] - 2; }
      stDepth[i] = clamp(wl[i] - bed, 0.4, 14);
    }
    // 重采样站点
    const st = [];
    for (let i = 0; i < n - 1; i++) {
      const a = path[i], b = path[i + 1];
      const segLen = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * R;
      const m = Math.max(1, Math.ceil(segLen / RSTEP));
      for (let k = 0; k < m; k++) {
        const t = k / m;
        const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t, z = a.z + (b.z - a.z) * t;
        const l = Math.hypot(x, y, z) || 1;
        st.push({ x: x / l, y: y / l, z: z / l, wl: wl[i] + (wl[i + 1] - wl[i]) * t, s: S[i] + (S[i + 1] - S[i]) * t, depth: stDepth[i] + (stDepth[i + 1] - stDepth[i]) * t });
      }
    }
    { const p = path[n - 1]; const l = Math.hypot(p.x, p.y, p.z) || 1; st.push({ x: p.x / l, y: p.y / l, z: p.z / l, wl: wl[n - 1], s: S[n - 1], depth: stDepth[n - 1] }); }
    const ns = st.length;
    if (ns < 2) continue;
    // 弧长
    const arc = new Float32Array(ns);
    for (let i = 1; i < ns; i++) {
      const a = st[i - 1], b = st[i];
      arc[i] = arc[i - 1] + Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) * R;
    }
    const pos = new Float32Array(ns * 2 * 3), uv = new Float32Array(ns * 2 * 2), aV = new Float32Array(ns * 2);
    const aDepth = new Float32Array(ns * 2), aFlow = new Float32Array(ns * 2 * 3), aRapid = new Float32Array(ns * 2), aHalfW = new Float32Array(ns * 2);
    const aSize = new Float32Array(ns * 2 * 2);
    const idx = new Uint32Array((ns - 1) * 6);
    for (let i = 0; i < ns; i++) {
      const p = st[i];
      const q1 = st[Math.min(ns - 1, i + 1)], q0 = st[Math.max(0, i - 1)];
      let tx = q1.x - q0.x, ty = q1.y - q0.y, tz = q1.z - q0.z;
      const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
      let sx = ty * p.z - tz * p.y, sy = tz * p.x - tx * p.z, sz = tx * p.y - ty * p.x;
      const sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;
      const half = 0.5 * (rv.width0 + (rv.width1 - rv.width0) * Math.pow(clamp(p.s, 0, 1), 1.1)); // km
      const taper = Math.min(1, 0.35 + p.s * 6.0);
      const wm = half * 1.0 * taper * 1000; // m (覆盖至水边线)
      const rr = R + p.wl + 0.08;
      const j = Math.min(ns - 1, i + 1), ii = Math.max(0, i - 1);
      const dWL = st[ii].wl - st[j].wl, dS = Math.max(20, arc[j] - arc[ii]);
      const rapid = clamp((dWL / dS) * 85, 0, 1);
      const ang = wm / R, ca = Math.cos(ang), sa = Math.sin(ang);
      for (let k = 0; k < 2; k++) {
        const sgn = k === 0 ? 1 : -1;
        let dx = p.x * ca + sx * sa * sgn, dy = p.y * ca + sy * sa * sgn, dz = p.z * ca + sz * sa * sgn;
        const dl = Math.hypot(dx, dy, dz) || 1; dx /= dl; dy /= dl; dz /= dl;
        const vi = i * 2 + k, o = vi * 3, o2 = vi * 2;
        pos[o] = dx * rr; pos[o + 1] = dy * rr; pos[o + 2] = dz * rr;
        uv[o2] = arc[i]; uv[o2 + 1] = sgn;
        aV[vi] = sgn; aDepth[vi] = p.depth; aRapid[vi] = rapid; aHalfW[vi] = wm;
        aFlow[o] = tx; aFlow[o + 1] = ty; aFlow[o + 2] = tz;
      }
    }
    let t = 0;
    for (let i = 0; i < ns - 1; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx[t++] = a; idx[t++] = b; idx[t++] = c; idx[t++] = b; idx[t++] = d; idx[t++] = c; }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aV', new THREE.BufferAttribute(aV, 1));
    geo.setAttribute('aDepth', new THREE.BufferAttribute(aDepth, 1));
    geo.setAttribute('aFlow', new THREE.BufferAttribute(aFlow, 3));
    geo.setAttribute('aRapid', new THREE.BufferAttribute(aRapid, 1));
    geo.setAttribute('aHalfW', new THREE.BufferAttribute(aHalfW, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(aSize, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, matRiver);
    mesh.name = 'river-' + (rv.id || ''); mesh.renderOrder = 2; mesh.frustumCulled = true; mesh.matrixAutoUpdate = false;
    riverGroup.add(mesh); rvVerts += ns * 2;
  }

  // ---------- 湖泊水面 ----------
  let lkVerts = 0;
  const SEG = 26;
  for (const lk of world.lakes || []) {
    const a = lk.a, b = lk.b, cr = lk.cr, sr = lk.sr;
    const ex = lk.ex, ey = lk.ey, ez = lk.ez, nx = lk.nx, ny = lk.ny, nz = lk.nz;
    const level = lk.level || 0, rr = R + (level + 0.02);
    const N1 = SEG + 1, ext = 1.06;
    const pos = new Float32Array(N1 * N1 * 3), uv = new Float32Array(N1 * N1 * 2);
    const aDepth = new Float32Array(N1 * N1), aFlow = new Float32Array(N1 * N1 * 3), aRapid = new Float32Array(N1 * N1), aHalfW = new Float32Array(N1 * N1), aV = new Float32Array(N1 * N1);
    const aSize = new Float32Array(N1 * N1 * 2);
    for (let j = 0; j < N1; j++) for (let i = 0; i < N1; i++) {
      const u = (i / SEG * 2 - 1) * ext, v = (j / SEG * 2 - 1) * ext;
      const rx = u * a, ry = v * b;
      const dx = (rx * cr - ry * sr) * 1000, dz = (rx * sr + ry * cr) * 1000; // m
      let wx = lk.cx * R + ex * dx + nx * dz, wy = lk.cy * R + ey * dx + ny * dz, wz = lk.cz * R + ez * dx + nz * dz;
      const wl2 = Math.hypot(wx, wy, wz) || 1;
      const k = (j * N1 + i);
      pos[k * 3] = wx / wl2 * rr; pos[k * 3 + 1] = wy / wl2 * rr; pos[k * 3 + 2] = wz / wl2 * rr;
      uv[k * 2] = u; uv[k * 2 + 1] = v;
      aDepth[k] = lk.depth || 30; aHalfW[k] = 1; aRapid[k] = 0; aV[k] = 0; aSize[k * 2] = a * 1000; aSize[k * 2 + 1] = b * 1000;
    }
    const idx = new Uint32Array(SEG * SEG * 6);
    let t = 0;
    for (let j = 0; j < SEG; j++) for (let i = 0; i < SEG; i++) {
      const a0 = j * N1 + i, b0 = a0 + 1, c0 = a0 + N1, d0 = c0 + 1;
      idx[t++] = a0; idx[t++] = b0; idx[t++] = c0; idx[t++] = b0; idx[t++] = d0; idx[t++] = c0;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setAttribute('aV', new THREE.BufferAttribute(aV, 1));
    geo.setAttribute('aDepth', new THREE.BufferAttribute(aDepth, 1));
    geo.setAttribute('aFlow', new THREE.BufferAttribute(aFlow, 3));
    geo.setAttribute('aRapid', new THREE.BufferAttribute(aRapid, 1));
    geo.setAttribute('aHalfW', new THREE.BufferAttribute(aHalfW, 1));
    geo.setAttribute('aSize', new THREE.BufferAttribute(aSize, 2));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, matLake);
    mesh.name = 'lake-' + (lk.id || ''); mesh.renderOrder = 2; mesh.frustumCulled = true; mesh.matrixAutoUpdate = false;
    lakeGroup.add(mesh); lkVerts += N1 * N1;
  }

  group.userData.verts = rvVerts + lkVerts;
  group.userData.rivers = world.rivers ? world.rivers.length : 0;
  group.userData.lakes = world.lakes ? world.lakes.length : 0;
  group.userData.sync = (view) => {
    for (const m of [matRiver, matLake]) {
      const u = m.uniforms;
      u.uTime.value = view.timeU.value;
      u.uSunDir.value.copy(view.sunDirU.value);
      if (view.sunColU) u.uSunCol.value.copy(view.sunColU.value);
      if (view.skyZenU) u.uZen.value.copy(view.skyZenU.value);
      if (view.skyHorU) u.uHor.value.copy(view.skyHorU.value);
      if (view.fogColU) u.uFogCol.value.copy(view.fogColU.value);
      if (view.fogNearU) u.uFogNear.value = view.fogNearU.value;
      if (view.fogFarU) u.uFogFar.value = view.fogFarU.value;
      if (view.expU) u.uExposure.value = view.expU.value;
    }
  };
  return group;
}
