// 山海界 v2 · M3 运行时（P2 完成版）：轨道行星 + 飞行 + v2 流送地形/森林 + 云/海 + 巡航/图鉴/指南针/音频
import * as THREE from 'three';
import { createWorld } from '../world/worldgen.js';
import { Aircraft } from '../aircraft.js';
import { TerrainV2 } from './terrain.js';
import { ForestV2 } from './forest.js';
import { AudioEngine } from '../world/audio.js';
import { buildSpots } from '../world/spots.js';
import { Discover } from '../world/discover.js';
import { buildRoutes, ScenicTour } from '../world/tour.js';
import { WorldMap } from '../world/worldmap.js';
import { SceneManager } from './scenes.js';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const BUILD = 'v2-M14';
const DEG = Math.PI / 180, RAD = 180 / Math.PI;
// 画质档 (T 切换): dpr 上限 / 地形像素误差阈值 / 树密度 / 动态分辨率下限 / 近场阴影
const QUALITY = {
  low:  { label: '流畅', dpr: 0.85, pxPerVertex: 15, maxLevel: 14, dens: 0.55, minDyn: 0.62, shadow: false },
  mid:  { label: '均衡', dpr: 1.0,  pxPerVertex: 12, maxLevel: 15, dens: 0.90, minDyn: 0.68, shadow: true },
  high: { label: '精致', dpr: 1.45, pxPerVertex: 10, maxLevel: 15, dens: 1.0,  minDyn: 0.75, shadow: true },
};
const QORDER = ['low', 'mid', 'high'];
// 时段 (B 切换): 太阳高度/方位 + 光色/天色/雾色/曝光
const TODS = [
  { name: '午后', el: 22, az: 132, sun: [1.0, 0.94, 0.84], hemi: [0.34, 0.42, 0.54], zen: [0.15, 0.31, 0.62], hor: [0.70, 0.79, 0.89], fog: [0.72, 0.80, 0.89], exp: 1.18 },
  { name: '清晨', el: 10, az: 78,  sun: [1.0, 0.75, 0.52], hemi: [0.42, 0.40, 0.46], zen: [0.20, 0.33, 0.58], hor: [0.88, 0.77, 0.66], fog: [0.84, 0.77, 0.70], exp: 1.24 },
  { name: '正午', el: 58, az: 170, sun: [1.0, 0.98, 0.94], hemi: [0.36, 0.46, 0.60], zen: [0.11, 0.27, 0.58], hor: [0.66, 0.77, 0.89], fog: [0.68, 0.78, 0.90], exp: 1.12 },
  { name: '黄昏', el: 5,  az: 262, sun: [1.0, 0.58, 0.34], hemi: [0.40, 0.35, 0.42], zen: [0.16, 0.24, 0.48], hor: [0.88, 0.56, 0.38], fog: [0.80, 0.58, 0.46], exp: 1.30 },
];
let todIdx = 0;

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
function makeTileNoise(S, seed, oct) {
  const d = new Uint8Array(S * S * 4);
  const h = (x, y) => { let n = Math.imul(x + seed * 131, 374761393) + Math.imul(y + seed * 17, 668265263); n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; };
  const vn = (u, v, f, sd) => {
    const x = u * f, y = v * f, xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
    const w = (n) => ((n % f) + f) % f;
    const a = h(w(xi) + sd, w(yi)), b = h(w(xi + 1) + sd, w(yi)), c = h(w(xi) + sd, w(yi + 1)), e = h(w(xi + 1) + sd, w(yi + 1));
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + e) * sx * sy;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, i = (y * S + x) * 4;
    let r = 0, a = 0.5, nrm = 0, f = 3;
    for (let o = 0; o < oct; o++) { r += a * vn(u, v, f, 11 + o * 7); nrm += a; a *= 0.5; f *= 2; }
    let g = 0; a = 0.5; nrm = 0; f = 8;
    for (let o = 0; o < Math.max(1, oct - 1); o++) { g += a * vn(u, v, f, 51 + o * 5); nrm += a; a *= 0.5; f *= 2; }
    d[i] = Math.round(clamp(r / nrm, 0, 1) * 255);
    d[i + 1] = Math.round(clamp(g / nrm, 0, 1) * 255);
    d[i + 2] = Math.round(h(x * 9 + 3, y * 7 + 5) * 255);
    d[i + 3] = 255;
  }
  const t = new THREE.DataTexture(d, S, S, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.needsUpdate = true;
  return t;
}

const LOGV = '#include <common>\n#include <logdepthbuf_pars_vertex>\n';
const LOGV_MAIN = '#include <logdepthbuf_vertex>\n';

const PLANET_VERT = `${LOGV}uniform sampler2D uHeight; uniform float uR, uHMax; uniform vec2 uTexel;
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
  #include <logdepthbuf_vertex>
}`;
const PLANET_FRAG = `#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uAlbedo; uniform sampler2D uCloud;
uniform vec3 uSunDir, uCamPos, uZen, uHor, uSunCol, uAtmo;
uniform float uExposure; uniform float uTime; uniform float uDbg;
varying vec2 vUv; varying vec3 vN, vW;
void main() {
  #include <logdepthbuf_fragment>
  vec3 alb = texture2D(uAlbedo, vUv).rgb;
  vec3 n = normalize(vN);
  if (uDbg > 0.5 && uDbg < 1.5) { gl_FragColor = vec4(alb, 1.0); return; }
  if (uDbg > 1.5) { gl_FragColor = vec4(vec3(clamp(dot(n, uSunDir) * 0.5 + 0.5, 0.0, 1.0)), 1.0); return; }
  vec3 up = normalize(vW);
  vec3 V = normalize(uCamPos - vW);
  float ndl = dot(n, uSunDir);
  float day = smoothstep(-0.15, 0.28, ndl);
  float seaK = smoothstep(1.35, 1.9, alb.b / max(alb.r, 0.02)) * step(0.55, alb.b) * (1.0 - smoothstep(0.03, 0.08, alb.g - alb.b * 0.55));
  // 云层: 256² 可平铺云噪声 (u 周期整数倍 → 经度无缝), 两频叠加 + 朝日偏移明暗
  vec2 cuv = vec2(atan(up.x, up.z) * 0.15915494 + 0.5, 0.5 + asin(clamp(up.y, -1.0, 1.0)) * 0.31830989);
  vec2 cdr = vec2(uTime * 0.0021, uTime * 0.0006);
  float cl1 = texture2D(uCloud, vec2(cuv.x * 6.0, cuv.y * 3.0) + cdr).r;
  float cl2 = texture2D(uCloud, vec2(cuv.x * 14.0, cuv.y * 7.0) + cdr * 1.7 + 0.37).g;
  float cdens = smoothstep(0.52, 0.74, cl1 * 0.66 + cl2 * 0.34);
  float cl3 = texture2D(uCloud, vec2(cuv.x * 6.0, cuv.y * 3.0) + cdr + vec2(0.012, 0.006)).r;
  float clit = clamp(0.58 + (cl1 - cl3) * 3.0 + (cl2 - 0.5) * 0.3, 0.0, 1.0);
  vec3 ccol = mix(mix(uHor * 0.50, uZen * 0.45, 0.35), vec3(0.93, 0.94, 0.96), clit);
  alb = mix(alb, ccol, cdens * (0.20 + 0.62 * day) * 0.88);
  // 海面太阳镜面反射 (只在海洋像素)
  float spec = pow(max(dot(reflect(-V, n), uSunDir), 0.0), 70.0) * seaK * day * (1.0 - cdens * 0.75);
  vec3 lit = alb * (uSunCol * clamp(ndl * 0.92 + 0.10, 0.0, 1.0) * 1.08 + mix(uHor * 0.22, uZen * 0.55, 0.5) * 0.30);
  lit += uSunCol * spec * 1.5;
  // 夜侧: 极弱冷色环境 + 保留轮廓 (不显"透明")
  lit += alb * vec3(0.020, 0.026, 0.042) * (1.0 - day);
  float fres = pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 2.6);
  float sunSide = clamp(dot(up, uSunDir) * 0.5 + 0.55, 0.0, 1.0);
  lit += uAtmo * fres * (0.20 + 1.05 * sunSide) * (0.30 + 0.70 * day) * 0.9;
  float term = smoothstep(0.0, 0.20, ndl) * (1.0 - smoothstep(0.20, 0.5, ndl));
  lit += vec3(1.0, 0.52, 0.26) * term * fres * 0.5;
  lit *= uExposure;
  lit = clamp((lit * (2.51 * lit + 0.03)) / (lit * (2.43 * lit + 0.59) + 0.14), 0.0, 1.0);
  gl_FragColor = vec4(lit, 1.0);
}`;

// 轨道大气辉光壳 (解析冲击参数, 太空视角的蓝色临边 + 晨昏橙带; 加色混合)
const ATMO_VERT = LOGV + `varying vec3 vW;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  ${LOGV_MAIN}}`;
const ATMO_FRAG = `#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uSunDir; uniform float uR;
varying vec3 vW;
void main() {
  #include <logdepthbuf_fragment>
  vec3 o = cameraPosition;
  vec3 dir = normalize(vW - o);
  float t = dot(-o, dir);
  vec3 q = o + dir * t;
  float b = length(q);
  float x = max(b - uR, 0.0) / uR;
  vec3 nrm = normalize(q);
  float sunDot = dot(nrm, uSunDir);
  float dayF = smoothstep(-0.30, 0.22, sunDot);
  float tw = (1.0 - smoothstep(-0.22, 0.14, sunDot)) * smoothstep(-0.52, -0.08, sunDot);
  float inner = exp(-x / 0.0042) * (1.0 - smoothstep(0.006, 0.018, x));
  float mainB = exp(-x / 0.0180) * (1.0 - smoothstep(0.022, 0.046, x));
  float tail = exp(-x / 0.030) * (1.0 - smoothstep(0.030, 0.058, x)) * 0.35;
  vec3 c = vec3(0.38, 0.66, 1.0) * (inner * 1.7 + mainB * 1.0 + tail * (0.35 + 0.65 * dayF));
  c = mix(c, vec3(1.0, 0.52, 0.24), tw * inner * 0.9);
  float a = 0.32 + 3.6 * dayF + 1.6 * tw;
  gl_FragColor = vec4(c * a, 1.0);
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
uniform sampler2D uCloud; uniform float uTime;
varying vec3 vDir;
void main() {
  #include <logdepthbuf_fragment>
  vec3 d = normalize(vDir);
  float e = dot(d, uUp);
  vec3 col = mix(uHor, uZen, pow(clamp(e, 0.0, 1.0), 0.55));
  col = mix(col, uHor * 0.97, smoothstep(0.03, -0.12, e));
  float sd = max(dot(d, uSunDir), 0.0);
  // 云层: 视线投到高空云板 (平面近似) 上采 2 次 256² 贴图; 朝日偏移采一次做明暗 (无逐像素 fbm)
  if (e > 0.012) {
    vec2 base = d.xz / (e + 0.14) * 0.20 + vec2(uTime * 0.0022, uTime * 0.0009);
    float c1 = texture2D(uCloud, base).r;
    float c2 = texture2D(uCloud, base * 2.37 + 0.31).g;
    float dens = smoothstep(0.50, 0.76, c1 * 0.66 + c2 * 0.34);
    float c3 = texture2D(uCloud, base + vec2(0.014, 0.007)).r;
    float lit = clamp(0.56 + (c1 - c3) * 3.0 + (c2 - 0.5) * 0.3, 0.0, 1.0);
    vec3 shade = mix(mix(uHor * 0.62, uZen * 0.62, 0.35), vec3(0.88, 0.91, 0.95), lit);
    shade += uSunCol * pow(sd, 6.0) * 0.22 * lit;
    float a = dens * smoothstep(0.012, 0.16, e) * 0.86;
    col = mix(col, shade, a);
  }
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
uniform float uFogNear, uFogFar, uTime;
uniform sampler2D uDetail, uBathy;
varying vec3 vW;
vec3 o3aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
// 波浪高度梯度 (detail 贴图有限差分, 2 个尺度)
vec2 o3wave(vec2 uv, float sc, float sp, vec2 dir, float eps) {
  vec2 p = uv * sc + dir * uTime * sp;
  float h0 = texture2D(uDetail, p).g;
  float hx = texture2D(uDetail, p + vec2(eps, 0.0)).g;
  float hy = texture2D(uDetail, p + vec2(0.0, eps)).g;
  return vec2(hx - h0, hy - h0) / eps;
}
void main() {
  #include <logdepthbuf_fragment>
  vec3 N = normalize(vW);
  vec3 V = normalize(cameraPosition - vW);
  float lon = atan(vW.x, vW.z);
  vec2 quv = vec2(lon * 0.15915494 + 0.5, 0.5 + asin(clamp(N.y, -1.0, 1.0)) * 0.31830989);
  // M11 水深 (烘焙: 0 深海 → 1 陆地, sqrt 拉伸): 浅滩碧绿 / 深海墨蓝 / 岸线浪花
  float bz = texture2D(uBathy, quv).r;
  float depthM = 4500.0 * bz * bz;
  float dist = distance(vW, cameraPosition);
  float wfade = 1.0 / (1.0 + dist * 0.00035);
  // 切平面基 (东/北)
  vec3 east = normalize(vec3(cos(lon), 0.0, -sin(lon)));
  vec3 north = normalize(cross(N, east));
  vec2 g = o3wave(quv * vec2(360.0, 180.0), 1.0, 0.010, vec2(0.6, 0.3), 0.004) * 0.035
         + o3wave(quv * vec2(900.0, 450.0), 1.0, 0.022, vec2(-0.4, 0.7), 0.004) * 0.018
         + o3wave(quv * vec2(2100.0, 1050.0), 1.0, 0.045, vec2(0.8, -0.2), 0.006) * 0.010;
  g *= wfade;
  vec3 Nw = normalize(N + east * g.x + north * g.y);
  float cosV = max(dot(Nw, V), 0.0);
  float fres = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
  vec3 R = reflect(-V, Nw);
  float ry = clamp(dot(R, N) * 0.5 + 0.5, 0.0, 1.0);
  vec3 skyRef = mix(uHor, uZen, pow(ry, 0.55));
  // 水体颜色: 深水吸收 + 浅滩散射 (碧绿/青玉) + 极浅沙底
  float shK = exp(-depthM / 420.0);
  float vshK = 1.0 - smoothstep(0.0, 0.085, bz);
  vec3 body = mix(uDeep, uShallow, clamp(shK * 0.9 + vshK * 0.9, 0.0, 1.0));
  body = mix(body, vec3(0.30, 0.56, 0.52), vshK * 0.55);
  vec3 lit = body * (uSunCol * 0.55 + uZen * 0.45 + uHor * 0.25);
  vec3 col = mix(lit, skyRef, clamp(0.06 + 0.94 * fres, 0.0, 0.93));
  // 太阳高光 (宽光带 + 细碎闪光, 受波浪坡度调制)
  float sd0 = max(dot(R, uSunDir), 0.0);
  float spec = pow(sd0, 420.0) * 3.2 + pow(sd0, 60.0) * 0.22 + pow(sd0, 12.0) * 0.05;
  col += uSunCol * spec * (0.55 + 1.6 * length(g));
  // 岸线浪花: 极浅处随波浪起伏的白沫带
  float surfN = texture2D(uDetail, quv * vec2(1400.0, 700.0) + vec2(uTime * 0.02, 0.0)).g;
  float foamBand = (1.0 - smoothstep(0.0, 0.055, bz));
  float foam = smoothstep(0.55, 0.85, foamBand * 1.5 + (surfN - 0.5) * 0.9 - 0.45) * 0.85;
  col = mix(col, vec3(0.90, 0.94, 0.96) * (uSunCol * 0.72 + uHor * 0.42), foam);
  // 空气透视 (与地形同式) + ACES
  float ff = smoothstep(uFogNear, uFogFar, dist);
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
  let qName = 'mid', qCur = QUALITY.mid, dynScale = 1, autoRes = true, resAcc = 0, resCnt = 0, resGood = 0, lowWins = 0;
  const canvas = $('scene');
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  {
    const q0 = (qs.get('q') || '').toLowerCase();
    if (QUALITY[q0]) qName = q0;
    else { try { const ls = (localStorage.getItem('tw.q') || '').toLowerCase(); if (QUALITY[ls]) qName = ls; } catch (_) { /* */ } }
    qCur = QUALITY[qName];
    if (qs.get('tod') != null) { const t = parseInt(qs.get('tod'), 10); if (t >= 0 && t < TODS.length) todIdx = t; }
  }
  function applyRenderScale() {
    const cap = qs.get('dpr') ? parseFloat(qs.get('dpr')) : qCur.dpr;
    renderer.setPixelRatio(Math.max(0.5, Math.min(window.devicePixelRatio || 1, cap) * dynScale));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
  }
  function updateBuildLabel() {
    const el = $('hBuild'); if (!el) return;
    el.textContent = '山海界 ' + BUILD + ' · ' + qCur.label + (dynScale < 0.995 ? ' ' + Math.round(dynScale * 100) + '%' : '');
  }
  function cycleQuality() {
    const i = QORDER.indexOf(qName);
    qName = QORDER[(i + 1) % QORDER.length]; qCur = QUALITY[qName];
    dynScale = 1; autoRes = true; resAcc = 0; resCnt = 0; resGood = 0; lowWins = 0;
    try { localStorage.setItem('tw.q', qName); } catch (_) { /* */ }
    applyRenderScale();
    terrain.pxPerVertex = qCur.pxPerVertex; terrain.maxLevel = qCur.maxLevel;
    forest.setDensity(qCur.dens);
    sunLight.castShadow = qCur.shadow;
    updateBuildLabel();
    toast('画质：' + qCur.label, 1.8);
  }
  applyRenderScale();
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 2, 2e9);

  $('bootNote').textContent = '正在读取烘焙行星数据…';
  const detailTex = makeTileNoise(128, 7, 3);
  const cloudTex = makeTileNoise(256, 23, 4);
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
  // M11 海洋水深烘焙图 (js 解码; 0 深海 → 1 陆地)
  const bathy = await loadTex('./world/v2/' + (meta.bathy || 'planet_bathy.jpg'));
  bathy.wrapS = THREE.RepeatWrapping; bathy.wrapT = THREE.ClampToEdgeWrapping;
  bathy.minFilter = THREE.LinearMipmapLinearFilter; bathy.magFilter = THREE.LinearFilter;
  bathy.generateMipmaps = true; bathy.colorSpace = THREE.NoColorSpace; bathy.anisotropy = 4;

  /* ================= 轨道行星 (M0) ================= */
  const sunOrb = latLonDir(10, -62, new THREE.Vector3()).normalize();
  const orbUni = {
    uAlbedo: { value: albedo }, uHeight: { value: height },
    uR: { value: R }, uHMax: { value: meta.hMax }, uTexel: { value: new THREE.Vector2(1 / meta.width, 1 / meta.height) },
    uSunDir: { value: sunOrb }, uCamPos: { value: new THREE.Vector3() },
    uZen: { value: new THREE.Color(0.16, 0.30, 0.60) }, uHor: { value: new THREE.Color(0.62, 0.74, 0.86) },
    uSunCol: { value: new THREE.Color(1.0, 0.96, 0.88) }, uAtmo: { value: new THREE.Color(0.35, 0.58, 1.0) },
    uExposure: { value: 1.12 }, uDbg: { value: 0 },
    uCloud: { value: cloudTex }, uTime: { value: 0 },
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
  // 轨道大气辉光壳 (仅轨道模式可见, 加色)
  const atmo = new THREE.Mesh(new THREE.SphereGeometry(R * 1.045, 96, 48), new THREE.ShaderMaterial({
    uniforms: { uSunDir: { value: sunOrb }, uR: { value: R } },
    vertexShader: ATMO_VERT, fragmentShader: ATMO_FRAG,
    side: THREE.BackSide, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  }));
  atmo.renderOrder = 4; atmo.frustumCulled = false;
  scene.add(atmo);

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

  /* ================= 飞行模式对象 ================= */
  const SH_SIZE = 2048;
  const shDummy = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  shDummy.needsUpdate = true;
  const env = {
    uSunDir: { value: new THREE.Vector3(0.4, 0.35, 0.8) },
    uSunCol: { value: new THREE.Color(1.0, 0.94, 0.84) },
    uHemiCol: { value: new THREE.Color(0.34, 0.42, 0.54) },
    uFogCol: { value: new THREE.Color(0.70, 0.79, 0.89) },
    uFogNear: { value: 3000 }, uFogFar: { value: 60000 }, uExposure: { value: 1.18 },
    // M9 阴影: three 渲深度到 RGBA 贴图, 地形/森林自定义着色器手动采样
    uShMap: { value: shDummy }, uShMat: { value: new THREE.Matrix4() },
    uShSize: { value: new THREE.Vector2(SH_SIZE, SH_SIZE) }, uShOn: { value: 0 }, uShBias: { value: 0.00040 },
    // M12: 云影与微地形 (地形/森林共用)
    uCloudT: { value: cloudTex }, uTime: { value: 0 },
  };
  // 地表材质贴图 (tools/v2/bake_tex.mjs 烘焙; ~300KB): 草/干土/岩/雪 + macro 变化
  const loadRep = async (url) => {
    const ab = await (await fetch(url)).arrayBuffer();
    const bu = URL.createObjectURL(new Blob([ab]));
    const t = await new THREE.TextureLoader().loadAsync(bu);
    URL.revokeObjectURL(bu);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true; t.anisotropy = 4; t.colorSpace = THREE.NoColorSpace; t.bytes = ab.byteLength;
    return t;
  };
  const [texG, texD, texR, texS, texM] = await Promise.all([
    loadRep('./world/v2/tex/grass.jpg'), loadRep('./world/v2/tex/dry.jpg'), loadRep('./world/v2/tex/rock.jpg'),
    loadRep('./world/v2/tex/snow.jpg'), loadRep('./world/v2/tex/macro.png'),
  ]);
  env.uTG = { value: texG }; env.uTD = { value: texD }; env.uTR = { value: texR }; env.uTS = { value: texS }; env.uTM = { value: texM };
  const dataBytes = albedo.bytes + height.bytes + bathy.bytes + texG.bytes + texD.bytes + texR.bytes + texS.bytes + texM.bytes;
  const skyUni = {
    uZen: { value: new THREE.Color(0.15, 0.31, 0.62) }, uHor: { value: new THREE.Color(0.70, 0.79, 0.89) },
    uSunDir: env.uSunDir, uSunCol: env.uSunCol, uUp: { value: new THREE.Vector3(0, 1, 0) },
    uCloud: { value: cloudTex }, uTime: { value: 0 },
  };
  const sky = new THREE.Mesh(new THREE.SphereGeometry(400000, 24, 12), new THREE.ShaderMaterial({
    uniforms: skyUni, vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false,
  }));
  env.uTime = skyUni.uTime;   // 地形/森林着色器时间与天空同源
  sky.renderOrder = 2000; sky.frustumCulled = false; sky.visible = false;
  scene.add(sky);

  const oceanUni = {
    uSunDir: env.uSunDir, uSunCol: env.uSunCol, uZen: skyUni.uZen, uHor: skyUni.uHor, uFogCol: env.uFogCol,
    uFogNear: env.uFogNear, uFogFar: env.uFogFar, uTime: skyUni.uTime, uDetail: { value: detailTex }, uBathy: { value: bathy },
    uDeep: { value: new THREE.Color(0.010, 0.050, 0.115) }, uShallow: { value: new THREE.Color(0.035, 0.19, 0.24) },
  };
  const ocean = new THREE.Mesh(new THREE.SphereGeometry(R, 96, 48), new THREE.ShaderMaterial({
    uniforms: oceanUni, vertexShader: OCEAN_VERT, fragmentShader: OCEAN_FRAG, fog: false,
  }));
  ocean.frustumCulled = false; ocean.visible = false; ocean.matrixAutoUpdate = false;
  scene.add(ocean);

  const terrain = new TerrainV2({ scene, world, R, cfg, env, workers: 3, quality: { pxPerVertex: qCur.pxPerVertex, maxLevel: qCur.maxLevel } });
  const forest = new ForestV2({ scene, world, R, env });
  forest.setDensity(qCur.dens);
  forest.group.visible = false;
  let forestForce = false;
  const aircraft = new Aircraft();
  aircraft.group.visible = false;
  scene.add(aircraft.group);
  const sunLight = new THREE.DirectionalLight(0xfff3e2, 2.6); sunLight.visible = false;
  sunLight.castShadow = qCur.shadow;
  sunLight.shadow.mapSize.set(SH_SIZE, SH_SIZE);
  sunLight.shadow.bias = -0.0004; sunLight.shadow.normalBias = 1.1;
  sunLight.shadow.camera.near = 120; sunLight.shadow.camera.far = 8400;
  sunLight.shadow.camera.left = -600; sunLight.shadow.camera.right = 600; sunLight.shadow.camera.top = 600; sunLight.shadow.camera.bottom = -600;
  sunLight.shadow.camera.updateProjectionMatrix();
  env.uShMat.value = sunLight.shadow.matrix;
  const hemiLight = new THREE.HemisphereLight(0xbcd6ee, 0x4c5a48, 1.1); hemiLight.visible = false;
  scene.add(sunLight, sunLight.target, hemiLight);

  /* ================= 场景物件包 (清单驱动 world/v2/scenes.json: 动态 import + 空闲分帧构建) ================= */
  const airportsList = cfg.airports || [];
  const riverView = {
    timeU: skyUni.uTime, sunDirU: env.uSunDir, domeMat: { uniforms: { uSun: env.uSunCol } },
    skyZenU: skyUni.uZen, skyHorU: skyUni.uHor, sunColU: env.uSunCol,
    fogColU: env.uFogCol, fogNearU: env.uFogNear, fogFarU: env.uFogFar, expU: env.uExposure,
    vhU: { value: window.innerHeight },
  };
  const scenes = new SceneManager({
    scene,
    ctx: { world, airports: airportsList, cfg, riverView },
    manifestUrl: './world/v2/scenes.json',
  });
  await scenes.loadManifest();

  /* ================= 状态 ================= */
  let mode = 'orbit';
  const orbitFx = { active: false, t: 0, dur: 1.5, fromN: new THREE.Vector3(), toN: new THREE.Vector3(), fromD: 0, toD: 0, cb: null };
  let worldMap = null, apMarks = [], apDirs = [], marksEl = null;
  const orb = { n: latLonDir(26, 9, new THREE.Vector3()).normalize(), dist: R * 2.35, drag: false, lx: 0, ly: 0, moved: 0, autoResume: 0 };
  const auto = qs.get('spin') !== '0';
  { const dbg = qs.get('dbg'); if (dbg === 'alb') orbUni.uDbg.value = 1; else if (dbg === 'ndl') orbUni.uDbg.value = 2; }
  const S = { n: latLonDir(41.5, 42, new THREE.Vector3()).normalize(), alt: 1200, altT: 1200, heading: 0, bank: 0, gamma: 0, pitchF: 0.03, speed: 55, throttle: 0.43, vs: 0, elapsed: 0, flaps: 0, alpha: 0.035, stall: 0, ias: 55, onGround: false, mode: 'fly' };
  const camSt = { init: false, pos: new THREE.Vector3(), look: new THREE.Vector3(), up: new THREE.Vector3(), fov: 62, yaw: 0, pitch: 0, zoom: 1, mode: 0, lastDrag: 0 };
  const keys = new Set();
  const _E = new THREE.Vector3(), _U = new THREE.Vector3(), _N = new THREE.Vector3(), _nN = new THREE.Vector3(), _F = new THREE.Vector3(), _P = new THREE.Vector3();
  const _right = new THREE.Vector3(), _q = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _ql = new THREE.Quaternion(), _eul = new THREE.Euler(0, 0, 0, 'YXZ'), _m = new THREE.Matrix4();
  const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3(), _Y = new THREE.Vector3(0, 1, 0);
  let uiPaused = false, cinema = false, tourMenuOpen = false, cineTimer = 0, audio = null, discover = null, tour = null, spots = null, routes = null, mapOpen = false;

  function toast(msg, sec = 2.4) {
    const el = $('toast'); if (!el) return;
    el.textContent = msg; el.style.opacity = '1';
    clearTimeout(toast._t); toast._t = setTimeout(() => { el.style.opacity = '0'; }, sec * 1000);
  }
  function ensureAudio() { try { if (!audio) audio = new AudioEngine(); if (!audio.started) audio.start(); } catch (_) { /* */ } }
  function groundAt(n) {
    const lat = Math.asin(clamp(n.y, -1, 1)) * RAD, lon = Math.atan2(n.x, n.z) * RAD;
    return Math.max(0, world.heightAt(lat, lon));
  }

  /* ================= 探索 / 巡航 系统接线 ================= */
  spots = buildSpots(world, cfg);
  const airports = cfg.airports || [];
  discover = new Discover({
    spots, Rkm: R / 1000,
    onFly: (sp) => flyToSpot(sp),
    onSound: (ev) => { try { ensureAudio(); if (audio && ev === 'discover' && audio.chime) audio.chime(); } catch (_) { /* */ } },
    onOpenChange: (o) => { uiPaused = !!o; last = performance.now(); },
  });
  discover.setDir(orb.n);
  routes = buildRoutes(world, airports, cfg);
  tour = new ScenicTour({
    routes, world, R,
    onBeat: (b) => showCineBeat(b),
    onEnd: () => endTourUI(),
    onFinish: () => { endTourUI(); toast('巡航结束 · 已交还操纵', 3.4); try { if (audio && audio.cue) audio.cue(false); } catch (_) { /* */ } },
  });
  { const tc = document.querySelector('#tourui .tu-close'); if (tc) tc.onclick = () => toggleTourMenu(false); }

  function showCineBeat(b) {
    const el = $('cineTitle'); if (!el) return;
    const k = el.querySelector('.ct-k'), t = el.querySelector('.ct-t'), s = el.querySelector('.ct-s');
    if (k) k.textContent = b.kicker || '';
    if (t) t.textContent = b.title || '';
    if (s) s.textContent = b.sub || '';
    el.classList.add('show');
    clearTimeout(cineTimer); cineTimer = setTimeout(() => el.classList.remove('show'), 5600);
    try { if (audio && audio.cue) audio.cue(true); } catch (_) { /* */ }
  }
  function endTourUI() {
    cinema = false; document.body.classList.remove('cinema');
    const ct = $('cineTitle'); if (ct) ct.classList.remove('show');
    camSt.mode = 0; camSt.yaw = 0; camSt.pitch = 0; camSt.zoom = 1; camSt.lastDrag = 0;
    updateHudMode();
  }
  function startTour(routeId) {
    const r = tour.routes.find((x) => x.id === routeId) || tour.routes[0];
    if (!r) return false;
    if (tourMenuOpen) toggleTourMenu(false);
    if (discover && discover.open) discover.closeJournal();
    uiPaused = false;
    const ap = airports.find((a) => a.id === r.apId) || airports[0];
    const g0 = Math.max(0, world.heightAt(ap.lat, ap.lon));
    enterFly(ap.lat, ap.lon, g0 + 320, ap.heading != null ? ap.heading : 35);
    cinema = true; document.body.classList.add('cinema');
    updateHudMode();
    const ok = tour.start(r);
    try { if (audio && audio.cue) audio.cue(true); } catch (_) { /* */ }
    toast('观光巡航 · ' + r.name + ' — 按 Esc 可随时接管', 3.4);
    last = performance.now();
    return ok;
  }
  function stopTour(silent) {
    if (!tour || !tour.active) return;
    tour.stop();
    if (!silent) toast('已接管飞行 · A/D 转向 · W/S 升降 · V 轨道', 3);
  }
  function toggleTourMenu(force) {
    const el = $('tourui'); if (!el) return;
    const open = force != null ? !!force : !el.classList.contains('open');
    if (open) {
      const list = $('tuList');
      if (list) {
        const cn = ['壹', '贰', '叁', '肆', '伍', '陆'];
        list.innerHTML = tour.routes.map((r, i) =>
          `<div class="tu-row" data-id="${r.id}"><div class="tu-idx">${cn[i] || (i + 1)}</div>` +
          `<div class="tu-main"><div class="tu-name">${r.name}<span>${r.sub || ''}</span></div><div class="tu-desc">${r.desc || ''}</div></div>` +
          `<button class="tu-go" type="button" data-id="${r.id}">开始巡航</button></div>`).join('');
        list.querySelectorAll('.tu-row').forEach((row) => row.addEventListener('click', () => startTour(row.dataset.id)));
      }
      el.classList.add('open'); tourMenuOpen = true; uiPaused = true;
    } else {
      el.classList.remove('open'); tourMenuOpen = false; uiPaused = false; last = performance.now();
    }
  }
  function flyToSpot(sp) {
    if (!sp) return;
    const v = sp.view || { brg: 225, distK: 9, agl: 480 };
    const [cla, clo] = world.offset(sp.lat, sp.lon, v.brg, v.distK);
    const g = Math.max(0, world.heightAt(cla, clo));
    const hdg = (v.brg + 180) % 360;
    if (tour.active) stopTour(true);
    uiPaused = false; last = performance.now();
    if (mode !== 'fly') enterFly(cla, clo, g + (v.agl || 480), hdg);
    else {
      latLonDir(cla, clo, S.n).normalize();
      S.alt = g + (v.agl || 480); S.altT = S.alt; S.heading = -hdg * DEG; S.bank = 0; S.gamma = 0;
      camSt.init = false; forestForce = true;
    }
    toast('已飞往 · ' + sp.name, 2.6);
  }
  function toggleJournal() {
    if (!discover) return;
    if (tourMenuOpen) toggleTourMenu(false);
    discover.setDir(mode === 'orbit' ? orb.n : S.n);
    discover.toggleJournal();
  }

  /* ---------------- 轨道镜头飞往 (slerp + 对数拉近 → 回调) ---------------- */
  function orbitFlyTo(dir, dist, cb) {
    orbitFx.active = true; orbitFx.t = 0; orbitFx.fromN.copy(orb.n); orbitFx.toN.copy(dir).normalize();
    orbitFx.fromD = orb.dist; orbitFx.toD = dist; orbitFx.cb = cb || null; orb.drag = false;
  }
  function slerpN(a, b, k, out) {
    const dot = clamp(a.dot(b), -1, 1), ang = Math.acos(dot);
    if (ang < 1e-5) return out.copy(b);
    const sa = Math.sin(ang), wa = Math.sin((1 - k) * ang) / sa, wb = Math.sin(k * ang) / sa;
    return out.copy(a).multiplyScalar(wa).addScaledVector(b, wb).normalize();
  }
  function startFlyToAirport(ap) {
    if (orbitFx.active) return;
    const d = latLonDir(ap.lat, ap.lon, new THREE.Vector3()).normalize();
    orbitFlyTo(d, R * 1.08, () => {
      const g = Math.max(0, world.heightAt(ap.lat, ap.lon));
      enterFly(ap.lat, ap.lon, g + 700, ap.heading != null ? ap.heading : 35);
      toast('已抵达 · ' + ap.name + ' · ' + (ap.code || ap.id), 2.6);
    });
  }
  function startFlyToSpotFx(sp) {
    if (orbitFx.active || !sp) return;
    const d = latLonDir(sp.lat, sp.lon, new THREE.Vector3()).normalize();
    orbitFlyTo(d, R * 1.12, () => flyToSpot(sp));
  }

  /* ---------------- 轨道 POI 标记 (机场圆点 · 地点菱形 · 奇观青菱形) ---------------- */
  function buildOrbitMarks() {
    marksEl = $('apmarks'); if (!marksEl) return;
    const list = [];
    for (const ap of airports) list.push({ kind: 'ap', name: ap.name + ' · ' + (ap.code || ap.id), lat: ap.lat, lon: ap.lon, ap });
    for (const sp of spots) {
      if (sp.id.startsWith('p:')) list.push({ kind: 'place', name: sp.name, lat: sp.lat, lon: sp.lon, sp });
      else if (sp.id.startsWith('w:')) list.push({ kind: 'wonder', name: sp.name, lat: sp.lat, lon: sp.lon, sp });
    }
    for (const it of list) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'apmk ' + it.kind; b.title = it.name;
      const dot = document.createElement('i'), lb = document.createElement('span');
      lb.textContent = it.name; b.append(dot, lb);
      b.addEventListener('click', (ev) => { ev.stopPropagation(); if (it.kind === 'ap') startFlyToAirport(it.ap); else startFlyToSpotFx(it.sp); });
      b.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      marksEl.appendChild(b);
      apMarks.push(b); apDirs.push(latLonDir(it.lat, it.lon, new THREE.Vector3()).normalize());
    }
  }
  const _proj = new THREE.Vector3();
  function updateOrbitMarks() {
    if (!marksEl) return;
    const show = mode === 'orbit' && !orbitFx.active && !uiPaused && !cinema;
    if (marksEl.style.display !== (show ? 'block' : 'none')) marksEl.style.display = show ? 'block' : 'none';
    if (!show) return;
    const cp = camera.position, cd = cp.length();
    const ux = cp.x / cd, uy = cp.y / cd, uz = cp.z / cd;
    const thresh = (R / cd) * 1.004 + 0.055;   // 留出边缘余量, 不让标记漂到球体轮廓外
    const w = window.innerWidth, h = window.innerHeight;
    const zoomed = orb.dist < R * 1.55;
    if (marksEl.classList.contains('zoomed') !== zoomed) marksEl.classList.toggle('zoomed', zoomed);
    for (let i = 0; i < apMarks.length; i++) {
      const el = apMarks[i], d = apDirs[i];
      if (d.x * ux + d.y * uy + d.z * uz < thresh) { if (el.style.display !== 'none') el.style.display = 'none'; continue; }
      _proj.set(d.x, d.y, d.z).multiplyScalar(R * 1.005).project(camera);
      const sx = (_proj.x * 0.5 + 0.5) * w, sy = (-_proj.y * 0.5 + 0.5) * h;
      if (el.style.display !== 'flex') el.style.display = 'flex';
      el.style.left = sx.toFixed(1) + 'px'; el.style.top = sy.toFixed(1) + 'px';
      // 靠边/背面剔除的透视后方保护
      const vis = _proj.z < 1 && sx > -20 && sx < w + 20 && sy > -20 && sy < h + 20;
      el.style.opacity = vis ? '1' : '0';
      el.style.pointerEvents = vis ? 'auto' : 'none';
    }
  }
  function openChart() {
    if (mapOpen) return;
    if (!worldMap) {
      try { worldMap = new WorldMap({ airports, places: cfg.places || [], wonders: world.wonders || [], onPick: (ap) => pickFromChart(ap), onPickWonder: (w) => pickWonderFromChart(w), mapUrl: './world/v2/chart_map.jpg' }); } catch (e) { console.warn('[v2][map]', e && e.message); return; }
    }
    if (tourMenuOpen) toggleTourMenu(false);
    if (discover && discover.open) discover.closeJournal();
    const nb = mode === 'orbit' ? orb.n : S.n;
    let lat = Math.asin(clamp(nb.y, -1, 1)) * RAD, lon = Math.atan2(nb.x, nb.z) * RAD, brg = 0;
    if (mode === 'fly') brg = (((-S.heading * RAD) % 360) + 360) % 360;
    worldMap.setAircraft(lat, lon, brg, mode === 'orbit' ? '轨道视角' : (discover && discover.nearest(nb, false) ? '' : ''));
    worldMap.openMap(); mapOpen = true; uiPaused = true;
  }
  function closeChart() {
    if (!worldMap || !mapOpen) return;
    worldMap.close(); mapOpen = false; uiPaused = false; last = performance.now();
  }
  function pickFromChart(ap) {
    closeChart();
    const g = Math.max(0, world.heightAt(ap.lat, ap.lon));
    enterFly(ap.lat, ap.lon, g + 700, ap.heading != null ? ap.heading : 35);
    toast('已飞往 · ' + ap.name + ' · ' + (ap.code || ap.id), 2.6);
  }
  function pickWonderFromChart(w) {
    closeChart();
    const sp = spots.find((x) => x.id === 'w:' + w.id);
    if (sp) { flyToSpot(sp); return; }
    const lat = Math.asin(clamp(w.cy, -1, 1)) * RAD, lon = Math.atan2(w.cx, w.cz) * RAD;
    enterFly(lat, lon, Math.max(0, world.heightAt(lat, lon)) + 600, 35);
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

  /* ================= 输入 ================= */
  window.addEventListener('pointerdown', (e) => {
    ensureAudio();
    if (mode === 'orbit') { orb.drag = true; orb.lx = e.clientX; orb.ly = e.clientY; orb.moved = 0; }
  });
  window.addEventListener('pointerup', () => { if (orb.drag) { orb.drag = false; if (orb.moved > 2) orb.autoResume = performance.now() + 5000; } });
  window.addEventListener('pointermove', (e) => {
    if (mode !== 'orbit' || !orb.drag || uiPaused) return;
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
    if (mode === 'orbit' && !uiPaused) orb.dist = clamp(orb.dist * Math.exp(e.deltaY * 0.0011), R * 1.28, R * 5);
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    ensureAudio();
    if (e.code === 'KeyG') {
      e.preventDefault();
      if (tour.active) stopTour();
      else { if (discover.open) discover.closeJournal(); toggleTourMenu(); }
      return;
    }
    if (e.code === 'KeyJ') { e.preventDefault(); if (tour.active) stopTour(true); toggleJournal(); return; }
    if (e.code === 'KeyM') { e.preventDefault(); if (mapOpen) closeChart(); else openChart(); return; }
    if (e.code === 'Escape') {
      if (mapOpen) { closeChart(); return; }
      if (tour.active) { stopTour(); return; }
      if (tourMenuOpen) { toggleTourMenu(false); return; }
      if (discover.open) { discover.closeJournal(); return; }
      return;
    }
    if (e.code === 'KeyV' || (e.code === 'Enter' && mode === 'orbit')) {
      e.preventDefault();
      if (tour.active) stopTour(true);
      if (uiPaused) return;
      if (mode === 'orbit') enterFly(); else exitToOrbit();
      return;
    }
    if (e.code === 'KeyN') { e.preventDefault(); ensureAudio(); if (audio) { const m = audio.toggleMute(); toast(m ? '已静音 · 按 N 恢复' : '声音开启'); } return; }
    if (e.code === 'KeyT') { e.preventDefault(); cycleQuality(); return; }
    if (e.code === 'KeyB') { e.preventDefault(); todIdx = (todIdx + 1) % TODS.length; if (mode === 'fly') updateFlyEnv(); toast('时段：' + TODS[todIdx].name + ' · 太阳高度 ' + TODS[todIdx].el + '°', 2.0); return; }
    if (uiPaused) return;
    if (mode === 'fly') { keys.add(e.code); if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault(); }
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => keys.clear());
  // 后台/节能：页面隐藏时停渲染、挂起音频；回来恢复
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { try { if (audio && audio.ctx && audio.ctx.state === 'running') audio.ctx.suspend(); } catch (_) { /* */ } }
    else { last = performance.now(); try { if (audio && audio.ctx && audio.ctx.state === 'suspended') audio.ctx.resume(); } catch (_) { /* */ } }
  });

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
  function setSunFromN(n) {
    localBasis(n, _E, _U, _N);
    const td = TODS[todIdx];
    const el = td.el * DEG, az = td.az * DEG;
    const se = Math.sin(el), ce = Math.cos(el);
    env.uSunDir.value.copy(_U).multiplyScalar(se).addScaledVector(_N, Math.cos(az) * ce).addScaledVector(_E, Math.sin(az) * ce).normalize();
  }
  function updateFlyCamera(dt) {
    localBasis(S.n, _E, _U, _N);
    const ch = Math.cos(S.heading), sh = Math.sin(S.heading);
    _F.copy(_N).multiplyScalar(ch).addScaledVector(_E, -sh);
    _right.crossVectors(_F, _U).normalize();
    _P.copy(S.n).multiplyScalar(R + S.alt);
    // 环绕段电影机位（与 M41 同公式：相机吊在飞机外侧，注视 0.88 飞机 + 0.12 奇观中心；直接落位无平滑）
    if (tour.active && tour.camShot) {
      const cs = tour.camShot;
      _v3.copy(cs.center).multiplyScalar(R + (cs.altC || 0));
      _v.copy(_P).sub(_v3);
      _v.addScaledVector(_U, -_v.dot(_U));
      if (_v.lengthSq() < 1e-8) _v.copy(_U); else _v.normalize();
      _v2.copy(_P).addScaledVector(_v, cs.dist || 96).addScaledVector(_U, cs.h || 27);
      const gT2 = groundAt(_v2.clone().normalize());
      const tAlt2 = _v2.length() - R;
      if (tAlt2 < gT2 + 8) _v2.addScaledVector(_U, gT2 + 8 - tAlt2);
      _right.copy(_P).multiplyScalar(0.88).addScaledVector(_v3, 0.12);
      camSt.pos.copy(_v2); camSt.look.copy(_right); camSt.up.copy(_U);
      camSt.fov += ((cs.fov || 54) - camSt.fov) * (1 - Math.exp(-dt * 4));
      camSt.init = true;
      camera.position.copy(camSt.pos); camera.up.copy(camSt.up); camera.lookAt(camSt.look);
      camera.fov = camSt.fov; camera.updateProjectionMatrix(); camera.updateMatrixWorld();
      return;
    }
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
    const td = TODS[todIdx];
    env.uSunCol.value.setRGB(td.sun[0], td.sun[1], td.sun[2]);
    env.uHemiCol.value.setRGB(td.hemi[0], td.hemi[1], td.hemi[2]);
    env.uExposure.value = td.exp;
    skyUni.uZen.value.setRGB(td.zen[0], td.zen[1], td.zen[2]);
    skyUni.uHor.value.setRGB(td.hor[0], td.hor[1], td.hor[2]);
    env.uFogCol.value.setRGB(td.fog[0], td.fog[1], td.fog[2]);
    setSunFromN(S.n);
    const g = groundAt(S.n);
    const agl = Math.max(60, S.alt - g);
    const horizon = Math.sqrt(2 * R * Math.max(agl, 30));
    env.uFogNear.value = Math.max(800, horizon * 0.06);
    env.uFogFar.value = Math.max(8000, horizon * 0.80);
    skyUni.uUp.value.copy(S.n);
    sky.position.copy(camera.position);
    // M9 近场太阳阴影: 正交阴影框以「飞机影子落点 ~ 脚下地面」中点为心, 按纹素对齐跟随 (防抖动)
    const sd = env.uSunDir.value;
    const sdot = Math.max(0.16, sd.dot(S.n));
    const half = clamp(180 + agl * 0.95, 320, 1300);
    const texel = (2 * half) / SH_SIZE;
    _right.crossVectors(_Y, sd);
    if (_right.lengthSq() < 1e-6) _right.set(1, 0, 0); else _right.normalize();
    _F.crossVectors(sd, _right).normalize();
    _v3.copy(S.n).multiplyScalar(R + g);                                   // 脚下地面点
    _v.copy(S.n).multiplyScalar(R + S.alt).addScaledVector(sd, -((S.alt - g) / sdot)); // 飞机影落点
    _v2.copy(_v3).add(_v).multiplyScalar(0.5);
    const sr = Math.round(_v2.dot(_right) / texel) * texel;
    const su = Math.round(_v2.dot(_F) / texel) * texel;
    _v.copy(_right).multiplyScalar(sr).addScaledVector(_F, su).addScaledVector(sd, _v2.dot(sd));
    sunLight.target.position.copy(_v);
    sunLight.position.copy(_v).addScaledVector(sd, 4200);
    sunLight.target.updateMatrixWorld();
    const sc = sunLight.shadow.camera;
    if (Math.abs(sc.right - half) > 1e-3) {
      sc.left = -half; sc.right = half; sc.top = half; sc.bottom = -half; sc.updateProjectionMatrix();
    }
    if (sunLight.castShadow && sunLight.shadow.map) { env.uShMap.value = sunLight.shadow.map.texture; env.uShOn.value = 1; }
    else env.uShOn.value = 0;
  }

  function enterFly(latIn, lonIn, altIn, hdgIn) {
    const wasOrbit = mode === 'orbit';
    mode = 'fly'; S.mode = 'fly';
    planet.visible = false; sunPlane.visible = false; atmo.visible = false; if (starField) starField.visible = false;
    if (marksEl) marksEl.style.display = 'none';
    scenes.setVisible(true); scenes.start();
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
    mode = 'orbit'; S.mode = 'orbit';
    planet.visible = true; sunPlane.visible = true; atmo.visible = true; if (starField) starField.visible = true;
    scenes.setVisible(false); if (marksEl) marksEl.style.display = 'none';
    sky.visible = false; ocean.visible = false; aircraft.group.visible = false; sunLight.visible = false; hemiLight.visible = false;
    env.uShOn.value = 0;
    forest.group.visible = false;
    orb.n.copy(S.n).normalize(); orb.dist = R * 2.35; orb.autoResume = 0;
    camera.fov = 62; camera.updateProjectionMatrix();
    updateHudMode();
  }
  function updateHudMode() {
    const hint = $('hint'), cp = $('compass');
    if (cp) cp.style.display = mode === 'fly' && !cinema ? 'block' : 'none';
    if (hint) hint.innerHTML = mode === 'orbit'
      ? '拖动旋转 · 滚轮缩放 · 点击 <b>金/青标记</b> 飞往城市·机场·奇观 · <b>V</b> 飞行 · <b>G</b> 巡航 · <b>J</b> 图鉴 · <b>M</b> 航图'
      : '<b>A/D</b> 转向 · <b>W/S</b> 升降 · <b>Shift/Q</b> 速度 · <b>G</b> 巡航 · <b>J</b> 图鉴 · <b>M</b> 航图 · <b>B</b> 时段 · <b>T</b> 画质 · <b>V</b> 轨道';
  }

  /* ================= 主循环 ================= */
  let fpsEma = 60, hudT = 0, last = performance.now(), audioT = 0;
  function frame(now) {
    requestAnimationFrame(frame);
    const rawDt = (now - last) / 1000;
    const dt = Math.min(0.05, Math.max(0.001, rawDt)); last = now;
    fpsEma = fpsEma * 0.92 + (1 / Math.min(0.5, Math.max(0.004, rawDt))) * 0.08;
    // 动态分辨率 + 自动降档 (2.5s 窗口; 只对飞行/有负载时统计)
    if (autoRes && rawDt > 0.0005 && rawDt < 0.5) {
      resAcc += rawDt; resCnt++;
      if (resAcc >= 2.5) {
        const fWin = resCnt / resAcc; resAcc = 0; resCnt = 0;
        if (!document.hidden) {
          if (fWin < 40 && dynScale > qCur.minDyn + 1e-3) {
            dynScale = Math.max(qCur.minDyn, dynScale * (fWin < 30 ? 0.92 : 0.96));
            applyRenderScale(); updateBuildLabel(); resGood = 0;
          } else if (fWin > 52 && dynScale < 0.999) {
            if (++resGood >= 3) { dynScale = Math.min(1, dynScale * 1.06); applyRenderScale(); updateBuildLabel(); resGood = 0; }
          } else resGood = 0;
          const qi = QORDER.indexOf(qName);
          if (qi > 0 && dynScale <= qCur.minDyn + 1e-3 && fWin < 28) {
            if (++lowWins >= 3) {
              lowWins = 0; qName = QORDER[qi - 1]; qCur = QUALITY[qName]; dynScale = 1;
              applyRenderScale(); terrain.pxPerVertex = qCur.pxPerVertex; terrain.maxLevel = qCur.maxLevel;
              forest.setDensity(qCur.dens); sunLight.castShadow = qCur.shadow; updateBuildLabel();
              toast('帧率不足，已自动切至「' + qCur.label + '」画质（按 T 可调回）', 2.8);
            }
          } else lowWins = 0;
        }
      }
    }
    if (mode === 'orbit') {
      if (orbitFx.active) {
        orbitFx.t += dt;
        const k = clamp(orbitFx.t / orbitFx.dur, 0, 1);
        const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
        slerpN(orbitFx.fromN, orbitFx.toN, e, orb.n);
        orb.dist = orbitFx.fromD * Math.pow(orbitFx.toD / orbitFx.fromD, e);
        if (k >= 1) { orbitFx.active = false; const cb = orbitFx.cb; orbitFx.cb = null; if (cb) cb(); }
      } else if (!uiPaused) {
        if (auto && !orb.drag && now > orb.autoResume) { _q.setFromAxisAngle(_Y, 0.022 * dt); orb.n.applyQuaternion(_q).normalize(); }
        if (discover) discover.update(dt, orb.n, 0, 0, 'orbit');
      }
      orbUni.uTime.value = now * 0.001;
      updateOrbitCamera();
      updateOrbitMarks();
      if (mode === 'orbit') renderer.render(scene, camera);
    } else if (uiPaused) {
      riverView.vhU.value = renderer.domElement.height;
      scenes.update();
      renderer.render(scene, camera);
    } else if (mode === 'fly' && uiPaused) {
      updateFlyCamera(0);
      updateFlyCamera(0);
      renderer.render(scene, camera);
    } else {
      let hdgDeg;
      if (tour.active) { S.elapsed += dt; tour.update(dt, S, camSt); }
      else stepFly(dt);
      updateFlyCamera(dt);
      updateAircraft(dt);
      updateFlyEnv();
      skyUni.uTime.value = now * 0.001;
      terrain.update(camera, renderer.domElement.height);
      forest.update(camera, forestForce); forestForce = false;
      riverView.vhU.value = renderer.domElement.height;
      scenes.update();
      hdgDeg = (((-S.heading * RAD) % 360) + 360) % 360;
      if (discover) discover.update(dt, S.n, hdgDeg, S.alt, 'fly');
      renderer.render(scene, camera);
    }
    // 音频 (20 Hz 更新足够)
    audioT -= dt;
    if (audio && audio.ctx && audio.ctx.state === 'running' && audioT <= 0) {
      audioT = 0.05;
      try {
        if (mode === 'fly') audio.update(dt * 4, { mode: 'fly', throttle: S.throttle, rpm: clamp(0.10 + S.throttle * 0.95, 0.10, 1.12), speed: S.speed, ias: S.speed, alt: S.alt, onGround: false, vs: S.vs });
        else audio.update(dt * 4, { mode: 'orbit', throttle: 0, rpm: 0.2, speed: 0, ias: 0, alt: 0, onGround: false, vs: 0 });
      } catch (_) { /* */ }
    }
    hudT -= dt;
    if (hudT <= 0) {
      hudT = 0.25;
      const info = renderer.info.render;
      $('hTri').textContent = (info.triangles / 1000).toFixed(1) + 'k';
      $('hCall').textContent = String(info.calls);
      $('hFps').textContent = String(Math.round(fpsEma));
      if (mode === 'orbit') {
        $('hInfo').textContent = `轨道 · 数据 ${(dataBytes / 1048576).toFixed(2)}MB`;
        $('hFly').textContent = '';
      } else {
        const st = terrain.stats();
        const lat = Math.asin(clamp(S.n.y, -1, 1)) * RAD, lon = Math.atan2(S.n.x, S.n.z) * RAD;
        const hd = (((-S.heading * RAD) % 360) + 360) % 360;
        $('hFly').textContent = `高度 ${Math.round(S.alt)} m · 空速 ${Math.round(S.speed * 3.6)} km/h · 航向 ${Math.round(hd)}° · ${lat.toFixed(2)}°, ${lon.toFixed(2)}°`;
        $('hInfo').textContent = `瓦片 ${st.vis}/${st.tiles} · 待建 ${st.pending} · 数据 ${(dataBytes / 1048576).toFixed(2)}MB`;
      }
    }
  }

  window.addEventListener('resize', () => {
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  });

  buildOrbitMarks();
  $('boot').style.opacity = '0';
  setTimeout(() => { $('boot').style.display = 'none'; }, 500);
  updateBuildLabel();
  updateOrbitCamera(); updateHudMode();
  requestAnimationFrame(frame);
  if (qs.get('mode') === 'fly') {
    enterFly(qs.get('lat') != null ? parseFloat(qs.get('lat')) : null, qs.get('lon') != null ? parseFloat(qs.get('lon')) : null, qs.get('alt') != null ? parseFloat(qs.get('alt')) : null, qs.get('hdg') != null ? parseFloat(qs.get('hdg')) : null);
  }

  window.__v2 = {
    BUILD, meta, R, world, orbit: orb, camera, scene, renderer, terrain, forest, env, sunLight,
    get mode() { return mode; }, S,
    get discover() { return discover; }, get tour() { return tour; }, get spots() { return spots; }, get routes() { return routes; },
    get audio() { return audio; },
    cycleQuality, setTod: (i) => { todIdx = ((i | 0) % TODS.length + TODS.length) % TODS.length; if (mode === 'fly') updateFlyEnv(); },
    get quality() { return { name: qName, label: qCur.label, dynScale: +dynScale.toFixed(3), pixelRatio: +renderer.getPixelRatio().toFixed(3), tod: TODS[todIdx].name }; },
    enterFly, exitToOrbit, startTour, stopTour, toggleTourMenu, toggleJournal, flyToSpot, openChart, closeChart, startFlyToAirport, startFlyToSpot: startFlyToSpotFx,
    get scenes() { return scenes; },
    get mapOpen() { return mapOpen; },
    markFound: (id) => (discover ? discover.markFound(id) : false),
    stats: () => ({ mode, tris: renderer.info.render.triangles, calls: renderer.info.render.calls, fps: +fpsEma.toFixed(1), ...terrain.stats(), trees: forest.counts, bytes: dataBytes, found: discover ? discover.found.size : 0, tour: tour ? tour.active : false, scenes: scenes.stats() }),
    step: (n = 1, dt = 1 / 30) => {
      for (let i = 0; i < n; i++) {
        if (mode !== 'fly') break;
        if (tour.active) { S.elapsed += dt; tour.update(dt, S, camSt); } else stepFly(dt);
        updateFlyCamera(dt); updateAircraft(dt); updateFlyEnv();
        terrain.update(camera, renderer.domElement.height); forest.update(camera, false);
        if (discover) discover.update(dt, S.n, (((-S.heading * RAD) % 360) + 360) % 360, S.alt, 'fly');
      }
    },
    render: () => { renderer.render(scene, camera); },
    setKeys: (arr) => { keys.clear(); for (const c of arr || []) keys.add(c); },
    ensureAudio: () => { ensureAudio(); return !!audio && audio.started; },
    ready: true,
  };
  console.log('[SHANHAI v2] ' + BUILD + ' ready');
}

boot().catch((e) => { console.error(e); const n = $('bootNote'); if (n) n.textContent = '启动失败: ' + (e && e.message || e); });
