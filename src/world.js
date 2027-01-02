// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';
import { clamp, hash2, smoothstep, pNoise2, wrapDelta, wrapI, WORLD_P } from './noise.js';
import { terrainHeight, terrainColor, WATER_Y, roadXAt, airportInfo, inAirportBox } from './scenes.js';
import { CELL, genCell, makeTextures, roofGeometry } from './city.js';
import { AirportField } from './airport.js';
import { spruceTexture, larchTexture, birchTexture, broadleafTexture, snowSpruceTexture, palmTexture, crossTreeGeometry, addTreeSway } from './flora.js';
import { makeTerrainDetail } from './terrainfx.js';
import { oceanProps, oceanAnchor } from './ocean.js';

/* ---------- 静态世界瓦片地形 ----------
   世界按 TILE 切分为固定瓦片, 几何顶点只由世界坐标决定, 生成后不再改动。
   随飞行只增删窗口边缘的瓦片, 不重建、不变形, 从根本上消除地形闪烁。 */
const TILE = 3072;                 // 需被各档步长整除
const TORUS_N = WORLD_P / TILE;    // 16×16 周期瓦片覆盖整个环面世界
/* 环面世界: 全瓦片常驻, 按到飞机最近副本的距离逐级稀疏 + 裙边防裂缝 */
const FLAG_LOD = {
  high: [[3400, 128], [7200, 64], [13000, 32], [1e9, 16]],
  medium: [[3000, 96], [6500, 48], [12000, 24], [1e9, 16]],
  low: [[2600, 64], [5600, 32], [1e9, 16]],
};
export const SKIRT_D = { 128: 130, 96: 160, 64: 220, 48: 280, 32: 400, 24: 480, 16: 540, 12: 680 };
const tileIdxCache = {};
/* 旗舰瓦片索引: 主网格 + 四边竖直裙边 (相邻瓦片不同 LOD 时遮住接缝) */
export function tileIndexFlag(segs) {
  const key = 'f' + segs;
  if (tileIdxCache[key]) return tileIdxCache[key];
  const n = segs + 1, vc = n * n;
  const idx = new Uint16Array(segs * segs * 6 + 4 * segs * 6);
  let p = 0;
  for (let j = 0; j < segs; j++) for (let i = 0; i < segs; i++) {
    const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
    idx[p++] = a; idx[p++] = b; idx[p++] = c; idx[p++] = b; idx[p++] = d; idx[p++] = c;
  }
  for (let e = 0; e < 4; e++) {
    for (let k = 0; k < segs; k++) {
      const t0 = vc + (e * (segs + 1) + k) * 2, u0 = t0 + 1, t1 = t0 + 2, u1 = t0 + 3;
      if (e === 0 || e === 3) {
        idx[p++] = t0; idx[p++] = u0; idx[p++] = t1; idx[p++] = t1; idx[p++] = u0; idx[p++] = u1;
      } else {
        idx[p++] = t0; idx[p++] = t1; idx[p++] = u0; idx[p++] = t1; idx[p++] = u1; idx[p++] = u0;
      }
    }
  }
  tileIdxCache[key] = idx;
  return idx;
}

/* 岩石细节贴图: R 颗粒 / G 层理 / B 裂隙 (可平铺) */
export function rockTexture() {
  const s = 256;
  const data = new Uint8Array(s * s * 4);
  const tile = (x, y, fx, fy, sd) => {
    let v = 0, amp = 0.5, norm = 0, mfx = fx, mfy = fy;
    for (let o = 0; o < 3; o++) {
      const px = x / s * mfx, py = y / s * mfy;
      const xi = Math.floor(px), yi = Math.floor(py);
      const xf = px - xi, yf = py - yi;
      const u = xf * xf * (3 - 2 * xf), w = yf * yf * (3 - 2 * yf);
      const g = (i, j) => hash2(((i % mfx) + mfx) % mfx, ((j % mfy) + mfy) % mfy, sd + o * 29);
      const a = g(xi, yi), b = g(xi + 1, yi), c = g(xi, yi + 1), d = g(xi + 1, yi + 1);
      v += amp * (a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w);
      norm += amp; amp *= 0.55; mfx *= 2; mfy *= 2;
    }
    return clamp((v / norm - 0.5) * 1.9 + 0.5, 0, 1);
  };
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const i = (y * s + x) * 4;
    const grain = tile(x, y, 20, 20, 211) * 0.65 + tile(x, y, 64, 64, 223) * 0.35;
    // 层理: 横向拉长的各向异性噪声 + 正弦分层
    const strata = tile(x, y, 3, 14, 227) * 0.7 + (0.5 + 0.5 * Math.sin((y / s * 14 + tile(x, y, 2, 5, 229) * 2.6) * Math.PI * 2)) * 0.3;
    const cr = tile(x, y, 6, 6, 233);
    const crack = Math.pow(1 - Math.abs(cr * 2 - 1), 3.2);
    data[i] = Math.round(grain * 255);
    data[i + 1] = Math.round(clamp(strata, 0, 1) * 255);
    data[i + 2] = Math.round(clamp(crack, 0, 1) * 255);
    data[i + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, s, s, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/* ---------- 贴图 ---------- */
/* 可平铺地表噪声贴图: R 细颗粒 / G 中斑块 / B 粗色块 (各 3 个倍频) */
export function detailTexture() {
  const s = 256;
  const data = new Uint8Array(s * s * 4);
  const tile = (x, y, baseF, sd) => {
    let v = 0, amp = 0.5, norm = 0;
    for (let o = 0; o < 3; o++) {
      const ff = baseF << o;
      const fx = x / s * ff, fy = y / s * ff;
      const xi = Math.floor(fx), yi = Math.floor(fy);
      const xf = fx - xi, yf = fy - yi;
      const u = xf * xf * (3 - 2 * xf), w = yf * yf * (3 - 2 * yf);
      const g = (i, j) => hash2(((i % ff) + ff) % ff, ((j % ff) + ff) % ff, sd + o * 17);
      const a = g(xi, yi), b = g(xi + 1, yi), c = g(xi, yi + 1), d = g(xi + 1, yi + 1);
      v += amp * (a + (b - a) * u + (c - a) * w + (a - b - c + d) * u * w);
      norm += amp; amp *= 0.5;
    }
    return clamp((v / norm - 0.5) * 1.9 + 0.5, 0, 1);
  };
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const i = (y * s + x) * 4;
    data[i] = Math.round(tile(x, y, 24, 11) * 255);
    data[i + 1] = Math.round(tile(x, y, 7, 23) * 255);
    data[i + 2] = Math.round(tile(x, y, 3, 37) * 255);
    data[i + 3] = 255;
  }
  const tex = new THREE.DataTexture(data, s, s, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/* ---------- 植被几何 (共享; 面数很低但轮廓/法线更自然) ---------- */
export function canopyGeometry() {
  // 三球团簇树冠: 60 个三角面, 法线按"团内球面 + 整冠中心"混合 → 低模也有圆润体积明暗
  const blobs = [
    [0.00, 0.06, 0.00, 0.74],
    [0.38, -0.12, 0.08, 0.52],
    [-0.34, -0.10, -0.14, 0.50],
  ];
  const src = new THREE.IcosahedronGeometry(1, 0);
  const sp = src.attributes.position;
  const pos = [], nor = [];
  for (const [cx, cy, cz, r] of blobs) {
    for (let i = 0; i < sp.count; i++) {
      let x = sp.getX(i), y = sp.getY(i), z = sp.getZ(i);
      // 确定性径向扰动: 打散规则多面体轮廓, 形成自然凹凸
      const h = hash2(Math.round(x * 53 + cx * 31 + 128), Math.round(y * 47 + z * 41 + cy * 17 + 128), 77);
      const j = 1 + (h - 0.5) * 0.36;
      x *= j; y *= j; z *= j;
      const px = cx + x * r, py = cy + y * r, pz = cz + z * r;
      pos.push(px, py, pz);
      const nx = x * 0.62 + px * 0.38, ny = y * 0.62 + py * 0.38 + 0.04, nz = z * 0.62 + pz * 0.38;
      const il = 1 / Math.hypot(nx, ny, nz);
      nor.push(nx * il, ny * il, nz * il);
    }
  }
  src.dispose();
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return geo;
}

function tierCones(tiers) {
  const pos = [], nor = [];
  for (const { r, h, y } of tiers) {
    const cg = new THREE.ConeGeometry(r, h, 7, 1, true);
    cg.translate(0, y, 0);
    const p = cg.attributes.position, n = cg.attributes.normal, idx = cg.index;
    for (let i = 0; i < idx.count; i++) {
      const k = idx.getX(i);
      pos.push(p.getX(k), p.getY(k), p.getZ(k));
      nor.push(n.getX(k), n.getY(k), n.getZ(k));
    }
    cg.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return geo;
}
export function coniferGeometry() {
  // 三层塔形针叶树: 共 21 个三角面, 轮廓像云杉/冷杉
  return tierCones([
    { r: 0.52, h: 0.52, y: -0.24 },
    { r: 0.40, h: 0.46, y: 0.06 },
    { r: 0.28, h: 0.42, y: 0.32 },
  ]);
}
export function snowcapGeometry() {
  return tierCones([
    { r: 0.34, h: 0.58, y: -0.22 },
    { r: 0.27, h: 0.46, y: 0.13 },
  ]);
}

export function flakeTexture() {
  const s = 32;
  const c = document.createElement('canvas'); c.width = s; c.height = s;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.7)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, s, s);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ---------- 水面 (含浅滩/浪线/冰面) ---------- */
export const WATER_VERT = `
varying vec3 vWorld; varying vec3 vView;
#include <fog_pars_vertex>
void main(){
  vec4 wp = modelMatrix * vec4(position,1.0);
  vWorld = wp.xyz;
  vec4 mvPosition = viewMatrix * wp;
  vView = cameraPosition - wp.xyz;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;
/* 旗舰场景水面: 风场驱动的多波段各向异性波纹 (涌浪/中浪/碎浪/毛细波, 阵风斑块 + 域扭曲 + 距离 LOD),
   倒影按扰动反射方向与平静反射方向的屏幕投影差做角偏移 (与视角/距离物理一致), 菲涅尔混合深浅水色,
   太阳波光与波峰散射, 平面倒影 RT + 远处柔化; 岸线保持宽过渡无高频浪花, 水线稳定不闪烁 */
export const WATER_HI_FRAG = `
varying vec3 vWorld; varying vec3 vView;
uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSky; uniform vec3 uZenith;
uniform float uWaveAmp; uniform float uWaveFreq; uniform float uSlopeMax; uniform float uFoam; uniform float uShallowK; uniform float uGlint;
uniform vec3 uDeep; uniform vec3 uShallow; uniform float uNight; uniform vec2 uOrigin;
uniform sampler2D uHeightTex; uniform vec2 uHCenter; uniform float uHSpan; uniform float uIce;
uniform vec2 uCloudOff; uniform float uCloudTh; uniform float uCloudAmt;
uniform sampler2D uReflTex; uniform float uReflOn; uniform vec2 uRes;
uniform mat4 uViewProj;
#include <fog_pars_fragment>
float wHash(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p+34.345); return fract(p.x*p.y); }
float wNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  float a=wHash(i), b=wHash(i+vec2(1.0,0.0)), c=wHash(i+vec2(0.0,1.0)), d=wHash(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y); }
// 噪声值 + q 空间前向差分梯度 (步长 0.37): 每层仅 3 次采样
vec3 wNG(vec2 p){
  float n0 = wNoise(p);
  return vec3(n0, wNoise(p + vec2(0.37, 0.0)) - n0, wNoise(p + vec2(0.0, 0.37)) - n0);
}
// 各向异性波段的 q 空间梯度映射回世界梯度: ax/ay 为沿风/垂直风向的波数缩放
vec2 wBand(vec3 nd, vec2 ax, vec2 ay, float amp){
  return (nd.y * ax + nd.z * ay) * (amp / 0.37);
}
float sampleH(sampler2D tex, vec2 center, vec2 xz){
  vec2 uv = (xz - center) / uHSpan + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return -200.0;
  return texture2D(tex, uv).r;
}
void main(){
  vec2 wW = vec2(vWorld.x + uOrigin.x, uOrigin.y - vWorld.z);
  float h = sampleH(uHeightTex, uHCenter, wW);
  float depth = max(-h, 0.0);
  float distW = length(vView);
  vec3 V = normalize(vView);
  float t = uTime;
  // 浅滩 → 深水: 宽而柔和的低对比过渡; 近岸半透明透出水下河床, 水陆交界无硬边
  float sn = wNoise(wW * 0.017 + vec2(4.1, 2.3)) * 0.65 + wNoise(wW * 0.043 + vec2(1.7, 8.2)) * 0.35;
  float shallowT = 1.0 - smoothstep(0.0, 22.0, depth + (sn - 0.5) * 4.0);
  shallowT = pow(shallowT, 1.35) * (0.70 + 0.30 * sn);
  vec3 body = mix(uDeep, uShallow, clamp(shallowT * uShallowK, 0.0, 1.0));
  // 大尺度水体明暗变化
  float wn = wNoise(wW * 0.00028 + vec2(t * 0.003, 0.0)) * 0.6 + wNoise(wW * 0.0009 + vec2(0.0, t * 0.002)) * 0.4;
  body *= 0.90 + 0.22 * wn;
  // 贴岸暗带: 湿岸遮蔽令水陆交界低对比自然衔接
  float bankD = 1.0 - smoothstep(0.0, 7.0, depth);
  body *= 1.0 - 0.30 * bankD;
  float waterA = mix(0.34, 1.0, smoothstep(0.0, 14.0, depth + (sn - 0.5) * 5.0));

  // ---- 风场驱动的多波段波纹 ----
  vec2 wd = normalize(vec2(0.80, 0.60));        // 主风向 (真实世界 xz)
  vec2 wp = vec2(-wd.y, wd.x);
  vec2 wd2 = normalize(wd - wp * 0.45);         // 斜向次波列
  vec2 wp2 = vec2(-wd2.y, wd2.x);
  vec2 wWq = wW * uWaveFreq;                     // 场景波长缩放 (大洋更长, 河渠更短)
  vec2 wind = vec2(dot(wWq, wd), dot(wWq, wp));
  vec2 wind2 = vec2(dot(wWq, wd2), dot(wWq, wp2));
  // 阵风斑块: 沿风向拉长并缓慢漂移, 阵风处碎浪更密 (湖面风纹明暗交错)
  float gn = 0.65 * wNoise(vec2(wind.x * 0.0020 - t * 0.016, wind.y * 0.0048 + 2.1))
           + 0.35 * wNoise(vec2(wind.x * 0.0056 - t * 0.030, wind.y * 0.0128 + 7.4));
  float gust = smoothstep(0.30, 0.78, gn);
  float gustA = mix(0.42, 1.0, gust);
  // 低频谱域扭曲: 打散规则噪声格点, 让波峰线自然弯曲
  vec2 warp = (vec2(wNoise(wWq * 0.0034 + vec2(t * 0.010, 3.1)),
                    wNoise(wWq * 0.0034 + vec2(7.7, -t * 0.008))) - 0.5) * 1.5;

  vec2 g = vec2(0.0);           // 世界 xz 波高梯度 (dh/dx, dh/dz)
  float hW = 0.0, hSum = 0.0001;
  // 长涌浪 (40~110m): 决定远处倒影的大尺度起伏
  float kSwell = 1.0 - smoothstep(5000.0, 15000.0, distW);
  if (kSwell > 0.001) {
    vec3 nd = wNG(vec2(wind.x * 0.022 - t * 0.085, wind.y * 0.0085 + 3.7));
    g += wBand(nd, wd * 0.022, wp * 0.0085, 2.5) * kSwell;
    hW += nd.x * 0.34 * kSwell; hSum += 0.34 * kSwell;
    vec3 nd2 = wNG(vec2(wind2.x * 0.030 - t * 0.11, wind2.y * 0.011 + 8.9));
    g += wBand(nd2, wd2 * 0.030, wp2 * 0.011, 1.45) * kSwell;
    hW += nd2.x * 0.22 * kSwell; hSum += 0.22 * kSwell;
  }
  // 中尺度风浪 (8~25m)
  float kMid = 1.0 - smoothstep(1800.0, 6500.0, distW);
  if (kMid > 0.001) {
    vec3 nd = wNG(vec2(wind.x * 0.080 - t * 0.26, wind.y * 0.034 + 1.3) + warp * 1.1);
    g += wBand(nd, wd * 0.080, wp * 0.034, 0.84 * mix(0.78, 1.0, gust)) * kMid;
    hW += nd.x * 0.30 * kMid; hSum += 0.30 * kMid;
    vec3 nd2 = wNG(vec2(wind2.x * 0.115 - t * 0.34, wind2.y * 0.046 + 6.2) + warp * 0.9);
    g += wBand(nd2, wd2 * 0.115, wp2 * 0.046, 0.56 * mix(0.75, 1.0, gust)) * kMid;
    hW += nd2.x * 0.20 * kMid; hSum += 0.20 * kMid;
  }
  // 小碎浪 (3~8m)
  float kChop = 1.0 - smoothstep(420.0, 1700.0, distW);
  if (kChop > 0.001) {
    vec3 nd = wNG(vec2(wind.x * 0.215 - t * 0.58, wind.y * 0.100 + 4.4) + warp * 0.85);
    g += wBand(nd, wd * 0.215, wp * 0.100, 0.36 * gustA) * kChop;
    hW += nd.x * 0.20 * kChop; hSum += 0.20 * kChop;
    vec3 nd2 = wNG(vec2(wind2.x * 0.27 - t * 0.66, wind2.y * 0.13 + 2.8) - warp * 0.7);
    g += wBand(nd2, wd2 * 0.27, wp2 * 0.13, 0.27 * gustA) * kChop;
    hW += nd2.x * 0.14 * kChop; hSum += 0.14 * kChop;
  }
  // 细波与毛细波 (仅近景): 细碎波纹与波光
  float kFine = 1.0 - smoothstep(100.0, 480.0, distW);
  if (kFine > 0.001) {
    vec3 nd = wNG(vec2(wind.x * 0.62 - t * 1.15, wind.y * 0.33 + 9.1) + warp * 0.6);
    g += wBand(nd, wd * 0.62, wp * 0.33, 0.105 * gustA) * kFine;
    hW += nd.x * 0.10 * kFine; hSum += 0.10 * kFine;
  }
  float kCap = 1.0 - smoothstep(45.0, 190.0, distW);
  if (kCap > 0.001) {
    vec3 nd = wNG(vec2(wind.x * 1.28 - t * 1.85, wind.y * 0.78 + 1.7) + warp * 0.4);
    g += wBand(nd, wd * 1.28, wp * 0.78, 0.048 * gustA * gustA) * kCap;
  }
  g *= uWaveAmp;
  float gs = length(g);
  if (gs > uSlopeMax) g *= uSlopeMax / gs;
  vec3 n = normalize(vec3(-g.x, 1.0, g.y));
  float crestF = clamp((hW / hSum - 0.5) * 3.2, -1.0, 1.0);
  float ndv = max(dot(n, V), 0.0);
  vec3 R = reflect(-V, n);
  vec3 L = normalize(uSunDir);
  float dayK = 1.0 - uNight;

  // 波峰/波谷明暗与浅层透光: 波谷更沉, 波峰略亮且偏青绿
  body *= 0.94 + 0.12 * crestF;
  float backlit = max(dot(-V, L), 0.0);
  body += uShallow * (0.34 * max(crestF, 0.0) * (0.30 + 0.70 * backlit) * dayK);

  float rUp = clamp(R.y, 0.0, 1.0);
  // 反射: 优先使用真实平面倒影 (镜像场景 + 天空), 低画质回退程序化天空反射
  vec3 skyR = mix(uSky, uZenith, pow(rUp, 0.55));
  float refN = wNoise(wW * 0.00042 + vec2(3.7, 1.1)) * 0.6 + wNoise(wW * 0.0013 + vec2(8.2, 4.4)) * 0.4;
  skyR *= 0.84 + 0.28 * refN;
  // 菲涅尔 (水 F0≈0.02): 掠射角倒影为主, 大俯角透出深水色; 波面倾斜让反射率随波峰碎裂变化
  float fres = 0.028 + 0.972 * pow(1.0 - ndv, 4.6);
  vec3 col;
  if (uReflOn > 0.5) {
    // 角投影偏移: 镜像空间里把扰动反射方向与平静反射方向 (-V) 投影到屏幕, 差值即波纹对倒影的真实偏移
    vec3 dP = vec3(R.x, -R.y, R.z);
    vec4 c0 = uViewProj * vec4(cameraPosition - V * 4000.0, 1.0);
    vec4 c1 = uViewProj * vec4(cameraPosition + dP * 4000.0, 1.0);
    vec2 duv = vec2(0.0);
    if (c0.w > 0.01 && c1.w > 0.01) duv = (c1.xy / c1.w - c0.xy / c0.w) * 0.5;
    float dl = length(duv);
    if (dl > 0.075) duv *= 0.075 / dl;
    vec2 ruv = gl_FragCoord.xy / uRes + duv;
    // 远距离/弱风处轻微柔化倒影, 模拟未分辨小波的粗糙度
    float rblur = 0.0018 + 0.0062 * smoothstep(1600.0, 9500.0, distW) + 0.0022 * (1.0 - gust);
    vec2 bv = vec2(0.25, 1.0) * rblur;
    vec3 rfC = texture2D(uReflTex, clamp(ruv, vec2(0.002), vec2(0.998))).rgb * 0.5
             + texture2D(uReflTex, clamp(ruv + bv, vec2(0.002), vec2(0.998))).rgb * 0.25
             + texture2D(uReflTex, clamp(ruv - bv, vec2(0.002), vec2(0.998))).rgb * 0.25;
    float reflM = clamp(fres + 0.032, 0.0, 0.92);
    col = mix(body, rfC * 0.95, reflM);
  } else {
    col = mix(body, skyR, clamp(fres * 0.92 + 0.04, 0.0, 0.94));
  }
  // 太阳波光: 细碎闪点 + 柔和光带 (小波随距离衰减, 远处高光自然收束)
  float sd = max(dot(R, L), 0.0);
  float glitK = (1.0 - 0.62 * smoothstep(2500.0, 12000.0, distW)) * dayK * uGlint;
  col += uSunColor * (pow(sd, 900.0) * 2.4 + pow(sd, 150.0) * 0.32 + pow(sd, 22.0) * 0.06) * glitK;
  col += uZenith * pow(sd, 14.0) * 0.06 * glitK;
  // 月夜波光: 月光方向与天空穹顶一致 (太阳反向抬高), 在暗夜水面形成柔和银蓝光带
  vec3 moonD = normalize(vec3(-L.x, max(0.25, -L.y * 0.8 + 0.3), -L.z));
  float sdM = max(dot(R, moonD), 0.0);
  float moonK = (1.0 - 0.5 * smoothstep(2500.0, 12000.0, distW)) * uNight;
  col += vec3(0.55, 0.64, 0.82) * (pow(sdM, 320.0) * 1.1 + pow(sdM, 42.0) * 0.14) * moonK;
  // 阵风带浪花: 仅强阵风区的波峰出现少量柔和白沫, 近景可见, 与岸线无关不引入闪烁
  float foamF = smoothstep(0.35, 0.85, crestF) * smoothstep(0.72, 0.98, gust) * (1.0 - smoothstep(220.0, 900.0, distW));
  col = mix(col, vec3(0.78, 0.84, 0.87), foamF * 0.16 * dayK);
  // 海洋岸线浪花: 贴岸白沫带 + 向岸推进的碎浪圈 (宽过渡+移动噪声, 稳定不闪)
  if (uFoam > 0.5) {
    float fn = wNoise(wW * 0.055 + vec2(t * 0.16, t * 0.09)) * 0.6 + wNoise(wW * 0.17 - vec2(t * 0.22, 0.0)) * 0.4;
    float sw = sin(t * 0.75 + wW.x * 0.012 + wW.y * 0.008) * 0.5 + 0.5;
    float edgeF = 1.0 - smoothstep(0.0, 1.4 + 1.0 * fn, depth + (sn - 0.5) * 0.8);
    float dRing = 1.8 + fn * 2.2 + sw * 1.1;
    float ringF = (1.0 - smoothstep(0.30, 1.25, abs(depth - dRing))) * smoothstep(0.32, 0.72, fn);
    float shoreF = clamp(edgeF * 0.92 + ringF * 0.62, 0.0, 1.0) * uFoam;
    col = mix(col, vec3(0.88, 0.93, 0.95), clamp(shoreF, 0.0, 1.0) * 0.85 * (1.0 - uNight * 0.5));
  }
  if (uIce > 0.5) {
    // 封冻冰面: 蓝白冰层 + 雪盖斑块 + 裂纹网络 + 菲涅尔天光反射
    float n1 = wNoise(wW * 0.0018 + vec2(3.1, 7.4)) * 0.6 + wNoise(wW * 0.0052 + vec2(1.3, 2.9)) * 0.4;
    float snowP = smoothstep(0.48, 0.70, n1);
    float cr = wNoise(wW * 0.0042 + vec2(2.7, 5.1)) * 0.65 + wNoise(wW * 0.0105) * 0.35;
    float crackL = smoothstep(0.032, 0.0, abs(cr - 0.5)) * (1.0 - smoothstep(1800.0, 6500.0, distW));
    vec3 iceCol = mix(vec3(0.52, 0.69, 0.83), vec3(0.82, 0.90, 0.95), n1);
    iceCol = mix(iceCol, vec3(0.88, 0.92, 0.95), snowP * 0.50);
    iceCol *= 1.0 - crackL * 0.24;
    float cr2 = wNoise(wW * vec2(0.0045, 0.022) + vec2(4.0, 1.0));
    iceCol = mix(iceCol, vec3(0.34, 0.52, 0.66), smoothstep(0.492, 0.5, cr2) * (1.0 - smoothstep(0.5, 0.508, cr2)) * 0.42 * (1.0 - smoothstep(1200.0, 4200.0, distW)));
    float fresI = 0.04 + 0.40 * pow(1.0 - max(V.y, 0.0), 4.0);
    vec3 n0 = vec3(0.0, 1.0, 0.0);
    vec3 Rn = reflect(-V, n0);
    vec3 skyI = mix(uSky, uZenith, pow(clamp(Rn.y, 0.0, 1.0), 0.55));
    iceCol = mix(iceCol, skyI, fresI * 0.55);
    iceCol += uSunColor * pow(max(dot(Rn, L), 0.0), 42.0) * 0.12 * dayK * (1.0 - snowP * 0.7);
    col = iceCol;
  }
  // 云影
  if (uCloudAmt > 0.001) {
    vec2 cs = (wW + uCloudOff) * 0.00007;
    float cn = (0.5*wNoise(cs) + 0.25*wNoise(cs*2.03 + vec2(11.3, 7.1)) + 0.125*wNoise(cs*4.12 + vec2(5.1, 3.7))) / 0.875;
    float csh = smoothstep(uCloudTh, uCloudTh + 0.10, cn);
    col *= 1.0 - 0.30 * csh * uCloudAmt;
  }
  col *= 1.0 - uNight * 0.64;
  gl_FragColor = vec4(col, waterA);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

/* ---------- 实例类别定义 ---------- */
export const CATS = {
  roadH:    { cap: 2400,  shadow: 'receive' },
  roadV:    { cap: 4200,  shadow: 'receive' },
  house:    { cap: 26000, shadow: 'both' },
  roof:     { cap: 26000, shadow: 'both' },
  mid:      { cap: 9500,  shadow: 'both' },
  tower:    { cap: 2800,  shadow: 'both' },
  top:      { cap: 2000,  shadow: 'both' },
  detail:   { cap: 14000, shadow: 'cast' },
  canopy:   { cap: 44000, shadow: 'both' },
  conifer:  { cap: 30000, shadow: 'both' },
  snowcap:  { cap: 34000, shadow: 'none' },
  trunk:    { cap: 19000, shadow: 'cast' },
  car:      { cap: 4200,  shadow: 'cast' },
  lamp:     { cap: 5200,  shadow: 'none' },
  lampHead: { cap: 5200,  shadow: 'none' },
  rock:     { cap: 14000, shadow: 'both' },
  hay:      { cap: 6500,  shadow: 'cast' },
  silo:     { cap: 900,   shadow: 'both' },
  pier:     { cap: 4400,  shadow: 'none' },
  spruce:   { cap: 64000, shadow: 'cast' },
  larch:    { cap: 16000, shadow: 'cast' },
  birch:    { cap: 12000, shadow: 'cast' },
  broadleaf:{ cap: 62000, shadow: 'cast' },
  snowspruce:{ cap: 56000, shadow: 'cast' },
  palm:     { cap: 7000,  shadow: 'cast' },
};

export class World {
  constructor(scene, renderer) {
    this.scene = scene;
    this.renderer = renderer;
    this.scDef = null;
    // 平面倒影资源: 镜像相机 (脱离场景树, 手动同步主相机矩阵), 裁剪面常驻全局 (避免渲染管线二次编译)
    this.reflRT = null;
    this.reflCam = new THREE.PerspectiveCamera();
    this.reflCam.matrixAutoUpdate = false;
    this.reflCam.matrixWorldAutoUpdate = false;
    this._reflClip = new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6);
    this._reflN = new THREE.Vector3(0, 1, 0);
    this._reflSize = new THREE.Vector2();
    this._reflMirror = new THREE.Matrix4().set(1, 0, 0, 0, 0, -1, 0, 2 * WATER_Y, 0, 0, 1, 0, 0, 0, 0, 1);
    this._reflShadow = new THREE.Matrix4();
    if (renderer) renderer.clippingPlanes = [this._reflClip];
    this.quality = 'high';
    this.anchorAlong = 0; this.anchorX = 0;
    this.cellAlong = 1e9; this.cellX = 1e9;
    this.cloudAnchor = 1e9;
    this.lastTerrainBuild = -1; this.lastScatterBuild = -1; this.lastCloudBuild = -1;
    this.tmpColor = [0, 0, 0];
    this.elapsed = 0;
    this.rowCost = 3;
    this.cars = [];
    this.turbines = [];

    this.roadUniforms = {
      uSeed: { value: 0 }, uOrigin: { value: new THREE.Vector2() },
      uDetail: { value: detailTexture() }, uRock: { value: rockTexture() },
      uCloudOff: { value: new THREE.Vector2() }, uCloudTh: { value: 0.55 }, uCloudAmt: { value: 0 },
      uAirportPos: { value: new THREE.Vector2(0, 0) }, uAirportBox: { value: new THREE.Vector2(0, 0) },
      uSunDirW: { value: new THREE.Vector3(0, 1, 0) }, uHazeWarm: { value: new THREE.Color(0.7, 0.72, 0.76) },
    };
    this.ap = null;
    this.airportField = null;
    this.terrainMats = {};
    this.treeTime = { value: 0 };
    this.terrainGroup = new THREE.Group();
    this.terrainGroup.matrixAutoUpdate = false;
    this.scene.add(this.terrainGroup);
    this.tiles = new Map();
    this.tileQueue = [];
    this.tileSegs = 64;
    this.tileKey = '';
    this.sc = null;

    const tex = makeTextures();
    tex.roadH.repeat.set(10, 1);
    // roadV 纹理旋转了 90°: repeat 作用在旋转前坐标上, 需 (4,1) 才是"沿路 4 次、横向 1 次"
    tex.roadV.repeat.set(4, 1);

    // 水面 (单张滚动高度图: 中心吸附到 texel, 仅平移补边, 岸线永不突变)
    this.hmapRes = 512; this.hmapSpan = 22000;
    this.hmapTexel = this.hmapSpan / (this.hmapRes - 1);
    const hdata = new Uint16Array(this.hmapRes * this.hmapRes);
    hdata.fill(THREE.DataUtils.toHalfFloat(-200));
    this.hmapData = hdata;
    this.hmapScratch = new Uint16Array(this.hmapRes * this.hmapRes);
    this.hmapTex = new THREE.DataTexture(hdata, this.hmapRes, this.hmapRes, THREE.RedFormat, THREE.HalfFloatType);
    this.hmapTex.minFilter = this.hmapTex.magFilter = THREE.LinearFilter;
    this.hmapTex.wrapS = this.hmapTex.wrapT = THREE.ClampToEdgeWrapping;
    this.hmapTex.needsUpdate = true;
    this.hmapCenter = new THREE.Vector2(0, 0);
    this.hmapReady = false;

    this.waterUniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) }, uSky: { value: new THREE.Color(0.6, 0.75, 0.9) },
        uZenith: { value: new THREE.Color(0.1, 0.25, 0.6) },
        uDeep: { value: new THREE.Color(0.04, 0.13, 0.2) }, uShallow: { value: new THREE.Color(0.1, 0.5, 0.6) },
        uNight: { value: 0 }, uOrigin: { value: new THREE.Vector2() },
        uWaveAmp: { value: 1 }, uWaveFreq: { value: 1 }, uSlopeMax: { value: 0.34 }, uFoam: { value: 0 }, uShallowK: { value: 0.24 }, uGlint: { value: 1 },
        uHeightTex: { value: this.hmapTex }, uHCenter: { value: this.hmapCenter },
        uHSpan: { value: this.hmapSpan }, uIce: { value: 0 },
        uCloudOff: { value: new THREE.Vector2() }, uCloudTh: { value: 0.55 }, uCloudAmt: { value: 0 },
        uReflTex: { value: null }, uReflOn: { value: 0 }, uRes: { value: new THREE.Vector2(2, 2) },
        uViewProj: { value: new THREE.Matrix4() },
      },
    ]);
    this.waterMatHi = new THREE.ShaderMaterial({
      vertexShader: WATER_VERT, fragmentShader: WATER_HI_FRAG,
      uniforms: this.waterUniforms, fog: true, transparent: true,
    });
    // merge 会克隆 uniform 值，这里改回共享引用以便高度图随相机滚动
    this.waterUniforms.uHeightTex.value = this.hmapTex;
    this.waterUniforms.uHCenter.value = this.hmapCenter;
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(140000, 140000), this.waterMatHi);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = WATER_Y;
    this.water.renderOrder = 1;
    this.water.frustumCulled = false;
    scene.add(this.water);

    // 实例化类别
    const box = new THREE.BoxGeometry(1, 1, 1);
    const lambert = opts => new THREE.MeshLambertMaterial({ reflectivity: 0, ...opts });
    const crossGeo = crossTreeGeometry();
    const treed = (tex, at) => { const m = new THREE.MeshLambertMaterial({ map: tex, alphaTest: at, side: THREE.DoubleSide }); addTreeSway(m, this.treeTime); return m; };
    const facadeMat = (f, kind, rough, metal) => {
      const m = new THREE.MeshStandardMaterial({
        map: f.map, emissive: kind === 'glass' ? 0xcfe2ff : 0xffc98a, emissiveMap: f.emissive,
        emissiveIntensity: 0, roughness: rough, metalness: metal, envMapIntensity: kind === 'glass' ? 0.95 : 0.65,
      });
      const tile = kind === 'glass' ? '56.0, 128.0' : '28.0, 48.0';
      m.onBeforeCompile = shader => {
        shader.vertexShader = 'varying float vRoofF;\n' + shader.vertexShader.replace(
          '#include <uv_vertex>',
          `#include <uv_vertex>
            vRoofF = abs(normal.y);
            #ifdef USE_INSTANCING
              vec3 iSc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
            #else
              vec3 iSc = vec3(1.0);
            #endif
            vec3 an = abs(normal);
            float hCoord = an.x > 0.5 ? position.z : position.x;
            float wDim = an.x > 0.5 ? iSc.z : iSc.x;
            vec2 buv = vec2((hCoord + 0.5) * wDim, (position.y + 0.5) * iSc.y) / vec2(${tile});
            #ifdef USE_MAP
              vMapUv = buv;
            #endif
            #ifdef USE_EMISSIVEMAP
              vEmissiveMapUv = buv;
            #endif`
        );
        shader.fragmentShader = 'varying float vRoofF;\n' + shader.fragmentShader
          .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.048, 0.052, 0.058), clamp(vRoofF, 0.0, 1.0));')
          .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= 1.0 - clamp(vRoofF, 0.0, 1.0);');
      };
      m.customProgramCacheKey = () => 'tw-facade-' + kind;
      return m;
    };
    const geos = {
      roadH: box, roadV: box, house: box, mid: box, tower: box, top: box, detail: box, pier: box, car: box,
      roof: roofGeometry(),
      canopy: canopyGeometry(),
      conifer: coniferGeometry(),
      snowcap: snowcapGeometry(),
      trunk: new THREE.CylinderGeometry(0.4, 0.55, 1, 5),
      lamp: new THREE.CylinderGeometry(0.35, 0.45, 1, 5),
      lampHead: new THREE.SphereGeometry(0.6, 6, 5),
      rock: new THREE.DodecahedronGeometry(1, 0),
      hay: new THREE.CylinderGeometry(0.5, 0.5, 1, 8),
      silo: new THREE.CylinderGeometry(1, 1, 1, 10),
      spruce: crossGeo, larch: crossGeo, birch: crossGeo, broadleaf: crossGeo, snowspruce: crossGeo, palm: crossGeo,
    };
    const mats = {
      roadH: lambert({ map: tex.roadH }),
      roadV: lambert({ map: tex.roadV }),
      house: lambert({ map: tex.house.map, emissive: 0xffc98a, emissiveMap: tex.house.emissive, emissiveIntensity: 0 }),
      roof: lambert({}),
      mid: facadeMat(tex.windows, 'mid', 0.72, 0.06),
      tower: facadeMat(tex.glass, 'glass', 0.30, 0.34),
      top: facadeMat(tex.glass, 'glass', 0.30, 0.34),
      detail: lambert({}),
      canopy: lambert({}),
      conifer: lambert({}),
      snowcap: lambert({}),
      trunk: lambert({}),
      car: lambert({}),
      lamp: lambert({}),
      lampHead: lambert({ color: 0x444444, emissive: 0xffd9a0, emissiveIntensity: 0 }),
      rock: lambert({}),
      hay: lambert({}),
      silo: lambert({}),
      pier: lambert({}),
      spruce: treed(spruceTexture(), 0.30),
      larch: treed(larchTexture(), 0.26),
      birch: treed(birchTexture(), 0.30),
      broadleaf: treed(broadleafTexture(), 0.30),
      snowspruce: treed(snowSpruceTexture(), 0.28),
      palm: treed(palmTexture(), 0.30),
    };
    this.inst = {};
    this.instB = {};
    this.instMats = mats;
    const treeCut = { spruce: 1, larch: 1, birch: 1, broadleaf: 1, snowspruce: 1, palm: 1 };
    for (const [name, def] of Object.entries(CATS)) {
      const depthMat = treeCut[name]
        ? new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: mats[name].map, alphaTest: mats[name].alphaTest, side: THREE.DoubleSide })
        : null;
      const m = new THREE.InstancedMesh(geos[name], mats[name], def.cap);
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.frustumCulled = false;
      m.count = 0;
      if (depthMat) m.customDepthMaterial = depthMat;
      if (def.shadow === 'both' || def.shadow === 'cast') m.castShadow = true;
      if (def.shadow === 'both' || def.shadow === 'receive') m.receiveShadow = true;
      scene.add(m);
      this.inst[name] = m;
      // 后备实例集: 重建写入此集合, 完成后整体原子交换, 飞行中绝不改动可见缓冲
      const mb = new THREE.InstancedMesh(geos[name], mats[name], def.cap);
      mb.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mb.frustumCulled = false;
      mb.count = 0;
      mb.visible = false;
      if (depthMat) mb.customDepthMaterial = depthMat;
      if (def.shadow === 'both' || def.shadow === 'cast') mb.castShadow = true;
      if (def.shadow === 'both' || def.shadow === 'receive') mb.receiveShadow = true;
      scene.add(mb);
      this.instB[name] = mb;
    }

    // 降雪粒子
    const N = 1500;
    const pos = new Float32Array(N * 3);
    this.flakeVel = new Float32Array(N);
    this.flakePhase = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      pos[i * 3] = (hash2(i, 1, 7) - 0.5) * 2800;
      pos[i * 3 + 1] = hash2(i, 2, 7) * 1000;
      pos[i * 3 + 2] = (hash2(i, 3, 7) - 0.5) * 2800;
      this.flakeVel[i] = 45 + hash2(i, 4, 7) * 55;
      this.flakePhase[i] = hash2(i, 5, 7) * 6.28;
    }
    const fgeo = new THREE.BufferGeometry();
    fgeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.snowMat = new THREE.PointsMaterial({
      size: 6, map: flakeTexture(), transparent: true, opacity: 0.85,
      depthWrite: false, sizeAttenuation: true, color: 0xffffff,
    });
    this.snowPoints = new THREE.Points(fgeo, this.snowMat);
    this.snowPoints.frustumCulled = false;
    this.snowPoints.visible = false;
    this.snowGroup = new THREE.Group();
    this.snowGroup.add(this.snowPoints);
    scene.add(this.snowGroup);

    // 风力发电机
    this.turbineGroup = new THREE.Group();
    scene.add(this.turbineGroup);
    const poleMat = lambert({ color: 0xf0f0ee });
    const bladeMat = lambert({ color: 0xf8f8f6 });
    for (let i = 0; i < 6; i++) {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(1.4, 2.4, 60, 8), poleMat);
      pole.position.y = 30; pole.castShadow = true;
      const nac = new THREE.Mesh(new THREE.BoxGeometry(3.4, 3.4, 7), poleMat);
      nac.position.set(0, 60, 0);
      const rotor = new THREE.Group();
      rotor.position.set(0, 60, 4.2);
      const hub = new THREE.Mesh(new THREE.SphereGeometry(1.6, 8, 6), poleMat);
      rotor.add(hub);
      for (let b = 0; b < 3; b++) {
        const blade = new THREE.Mesh(new THREE.BoxGeometry(1.6, 27, 0.5), bladeMat);
        blade.position.y = 14;
        const arm = new THREE.Group();
        arm.add(blade);
        arm.rotation.z = b * Math.PI * 2 / 3;
        rotor.add(arm);
      }
      g.add(pole, nac, rotor);
      g.scale.setScalar(1.55);
      g.visible = false;
      this.turbineGroup.add(g);
      this.turbines.push({ g, rotor, speed: 0.7 + hash2(i, 9, 3) * 0.6, x: 0, z: 0, y: 0 });
    }

    // 海洋道具: 灯塔与帆船 (按锚点岛屿确定性放置, 仅在海洋场景显示)
    this.oceanGroup = new THREE.Group();
    scene.add(this.oceanGroup);
    this.oceanPropsCache = new Map();
    this.lighthouses = [];
    const lhWhite = lambert({ color: 0xf2f2ee });
    const lhRed = lambert({ color: 0xb8443a });
    const lhDark = lambert({ color: 0x3a4046 });
    this.lhGlassMat = lambert({ color: 0xfff2c8, emissive: 0xffe2a0, emissiveIntensity: 0 });
    for (let i = 0; i < 3; i++) {
      const g = new THREE.Group();
      const base = new THREE.Mesh(new THREE.CylinderGeometry(5.4, 6.8, 3.2, 12), lambert({ color: 0xd8d4c8 }));
      base.position.y = 1.6; g.add(base);
      const towerG = new THREE.Mesh(new THREE.CylinderGeometry(2.6, 4.3, 22, 12), lhWhite);
      towerG.position.y = 14.4; g.add(towerG);
      const band = new THREE.Mesh(new THREE.CylinderGeometry(3.0, 3.6, 5.6, 12), lhRed);
      band.position.y = 14.4; g.add(band);
      const gallery = new THREE.Mesh(new THREE.CylinderGeometry(3.7, 3.7, 1.2, 12), lhDark);
      gallery.position.y = 26.0; g.add(gallery);
      const lamp = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.0, 3.2, 10), this.lhGlassMat);
      lamp.position.y = 28.2; g.add(lamp);
      const cap = new THREE.Mesh(new THREE.ConeGeometry(2.9, 2.8, 12), lhRed);
      cap.position.y = 31.2; g.add(cap);
      g.traverse(m => { if (m.isMesh) m.castShadow = true; });
      g.scale.setScalar(1.35);
      g.visible = false;
      this.oceanGroup.add(g);
      this.lighthouses.push({ g, k: null });
    }
    this.boats = [];
    const hullMats = [lambert({ color: 0xf4f2ec }), lambert({ color: 0x33506e }), lambert({ color: 0xa8483c })];
    const sailMat = lambert({ color: 0xfaf8f2, side: THREE.DoubleSide });
    const mastMat = lambert({ color: 0xcfc8b8 });
    for (let i = 0; i < 6; i++) {
      const g = new THREE.Group();
      const hull = new THREE.Mesh(new THREE.BoxGeometry(4.0, 1.8, 12.5), hullMats[i % 3]);
      hull.position.y = 0.7; g.add(hull);
      const deck = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.5, 10.5), lambert({ color: 0xd9c9a8 }));
      deck.position.y = 1.75; g.add(deck);
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 16, 6), mastMat);
      mast.position.set(0, 10.0, 0); g.add(mast);
      const sailGeo = new THREE.BufferGeometry();
      sailGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 3.2, -0.3, 0, 17.4, -0.3, 0, 3.2, -5.2], 3));
      sailGeo.computeVertexNormals();
      g.add(new THREE.Mesh(sailGeo, sailMat));
      const jibGeo = new THREE.BufferGeometry();
      jibGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 2.6, 0.4, 0, 14.2, 0.2, 0, 2.6, 4.8], 3));
      jibGeo.computeVertexNormals();
      g.add(new THREE.Mesh(jibGeo, sailMat));
      g.scale.setScalar(1.45);
      g.visible = false;
      this.oceanGroup.add(g);
      this.boats.push({ g, k: null, x: 0, z: 0, yaw: 0, ph: i * 1.7 });
    }

    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._s = new THREE.Vector3(); this._p = new THREE.Vector3();
    this._c = new THREE.Color();
    this.setQuality('high');
  }

  clearTiles() {
    for (const t of this.tiles.values()) {
      this.terrainGroup.remove(t.mesh);
      t.geo.dispose();
    }
    this.tiles.clear();
    this.tileQueue.length = 0;
  }

  setQuality(q) {
    this.quality = q;
    this.clearTiles();
    this.sc = null;
    this.lastScatterBuild = -1; this.lastCloudBuild = -1;
    this.cellAlong = 1e9; this.cellX = 1e9; this.cloudAnchor = 1e9;
  }

  setScene(sc) {
    this.scDef = sc;
    if (this.airportField) { this.airportField.dispose(this.scene); this.airportField = null; }
    this.ap = airportInfo(sc);
    this.airportField = new AirportField(this.ap);
    this.scene.add(this.airportField.group);
    this.roadUniforms.uAirportPos.value.set(this.ap.x, this.ap.z);
    this.roadUniforms.uAirportBox.value.set(this.ap.coreHW, this.ap.coreHL);
    this.clearTiles();
    this.sc = null;
    this.lastScatterBuild = -1; this.lastCloudBuild = -1;
    this.cellAlong = 1e9; this.cellX = 1e9; this.cloudAnchor = 1e9;
    this.hmapReady = false;
    const span = sc.hmapSpan || 22000;
    if (span !== this.hmapSpan) {
      this.hmapSpan = span;
      this.hmapTexel = this.hmapSpan / (this.hmapRes - 1);
      this.waterUniforms.uHSpan.value = span;
    }
    this.cars = [];
    for (const m of Object.values(this.inst)) { m.count = 0; m.visible = true; }
    for (const m of Object.values(this.instB)) { m.count = 0; m.visible = false; }
    this.cloudDensity = sc.cloud;
    this.snowPoints.visible = !!sc.snow;
    const wu = this.waterUniforms;
    wu.uDeep.value.setHex(sc.waterDeep, THREE.SRGBColorSpace);
    wu.uShallow.value.setHex(sc.waterShallow, THREE.SRGBColorSpace);
    wu.uIce.value = sc.water === 'ice' ? 1 : 0;
    wu.uReflOn.value = 0;
    const wv = sc.wave || {};
    wu.uWaveAmp.value = wv.amp ?? 1;
    wu.uWaveFreq.value = wv.freq ?? 1;
    wu.uSlopeMax.value = wv.slopeMax ?? 0.34;
    wu.uFoam.value = wv.foam ?? 0;
    wu.uShallowK.value = wv.shallow ?? 0.24;
    wu.uGlint.value = wv.glint ?? 1;
    for (const t of this.turbines) { t.g.visible = false; t.siteKey = null; }
    this.siteCache = new Map();
    for (const lh of this.lighthouses) { lh.g.visible = false; lh.k = null; }
    for (const b of this.boats) { b.g.visible = false; b.k = null; }
    this.oceanPropsCache.clear();
    this.lhGlassMat.emissiveIntensity = 0;
  }

  terrainMaterial(sc) {
    let m = this.terrainMats[sc.id];
    if (!m) {
      m = new THREE.MeshLambertMaterial({ vertexColors: true });
      makeTerrainDetail(m, this.roadUniforms, sc);
      // 按场景区分程序缓存键: onBeforeCompile 源码文本相同, 默认缓存键会让不同场景复用错着色器
      m.customProgramCacheKey = () => 'tw-terrain-' + sc.id;
      this.terrainMats[sc.id] = m;
    }
    return m;
  }

  /* ---------- 旗舰场景平面倒影 ----------
     把整个场景关于水面镜像 (scene.scale.y = -1), 用与主相机相同投影/视角的独立相机渲染到半分辨率 RT。
     天空穹顶局部 y 取反后重新居中到相机 → 其 vDir 恰好等于反射方向, 云/太阳倒影与天空完全一致。
     镜像主要靠 det<0 的对象绕序自动翻转 (three.js 原生支持); 地形海拔相关着色用真实高度 varying 还原。
     阴影复用主视图上一帧阴影图: 阴影视图矩阵右乘镜像矩阵即可得到镜像世界的正确阴影坐标, 无需重绘 4096 阴影图。 */
  renderReflection(camera, renderer, quality, sky) {
    const wu = this.waterUniforms;
    const sc = this.scDef;
    const sun = sky && sky.sunLight;
    const on = !!sc && quality !== 'low' && !!sun && !!sun.shadow.map && this.renderer;
    if (!on) { wu.uReflOn.value = 0; return; }
    const r = renderer;
    r.getDrawingBufferSize(this._reflSize);
    const W = this._reflSize.x, H = this._reflSize.y;
    if (W < 8 || H < 8) { wu.uReflOn.value = 0; return; }
    if (!this.reflRT) {
      this.reflRT = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: true, samples: 2 });
      this.reflRT.texture.minFilter = THREE.LinearFilter;
      this.reflRT.texture.magFilter = THREE.LinearFilter;
      this.reflRT.texture.generateMipmaps = false;
    }
    const rw = Math.max(2, Math.round(W * 0.5)), rh = Math.max(2, Math.round(H * 0.5));
    if (this.reflRT.width !== rw || this.reflRT.height !== rh) this.reflRT.setSize(rw, rh);

    camera.updateMatrixWorld();
    const rc = this.reflCam;
    rc.projectionMatrix.copy(camera.projectionMatrix);
    rc.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    rc.matrix.copy(camera.matrixWorld);
    rc.matrixWorld.copy(camera.matrixWorld);
    rc.matrixWorldInverse.copy(camera.matrixWorldInverse);
    rc.matrixWorldNeedsUpdate = false;

    const dome = sky.dome;
    const ce = camera.matrixWorld.elements;
    const cy = ce[13];
    const prevDomeY = dome.position.y;
    dome.position.y = -cy;
    this.scene.scale.y = -1;
    this.scene.position.y = 2 * WATER_Y;
    this.scene.updateMatrixWorld(true);

    this.water.visible = false;
    this._reflClip.set(this._reflN.set(0, -1, 0), WATER_Y);
    const prevAuto = r.shadowMap.autoUpdate;
    r.shadowMap.autoUpdate = false;
    const sm = sun.shadow.matrix;
    this._reflShadow.copy(sm);
    sm.multiplyMatrices(this._reflShadow, this._reflMirror);
    const prevTarget = r.getRenderTarget();
    if (sky.uniforms) sky.uniforms.uRefl.value = 1;
    r.setRenderTarget(this.reflRT);
    r.render(this.scene, rc);
    if (sky.uniforms) sky.uniforms.uRefl.value = 0;

    sm.copy(this._reflShadow);
    r.shadowMap.autoUpdate = prevAuto;
    this._reflClip.set(this._reflN.set(0, 1, 0), 1e6);
    this.water.visible = true;
    dome.position.y = prevDomeY;
    this.scene.scale.y = 1;
    this.scene.position.y = 0;
    this.scene.updateMatrixWorld(true);
    r.setRenderTarget(prevTarget);

    wu.uReflTex.value = this.reflRT.texture;
    wu.uReflOn.value = 1;
    wu.uRes.value.set(W, H);
    wu.uViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  }

  /* ---------- 地形: 静态世界瓦片 (全场景: 距离分级 LOD + 裙边 + 烘焙遮蔽) ---------- */
  buildTile(ix, iz, segsArg) {
    const sc = this.scDef;
    const segs = segsArg || 64;
    const step = TILE / segs, n = segs + 1, m = segs + 3;
    const x0 = ix * TILE, z0 = iz * TILE;
    // 带一圈外扩的高度采样, 供边界法线使用 → 相邻瓦片法线完全一致, 无接缝明暗
    const H = new Float32Array(m * m);
    for (let j = 0; j < m; j++) {
      const z = z0 + (j - 1) * step;
      const row = j * m;
      for (let i = 0; i < m; i++) H[row + i] = terrainHeight(sc, x0 + (i - 1) * step, z);
    }
    const vc = n * n;
    const vTot = vc + 8 * (segs + 1);
    const positions = new Float32Array(vTot * 3);
    const normals = new Float32Array(vTot * 3);
    const colors = new Float32Array(vTot * 3);
    const shades = new Float32Array(vTot);
    const out = this.tmpColor;
    let k = 0, minH = Infinity, maxH = -Infinity;
    const inv2 = 1 / (2 * step);
    for (let j = 0; j < n; j++) {
      const z = z0 + j * step;
      const r1 = (j + 1) * m;
      for (let i = 0; i < n; i++) {
        const x = x0 + i * step;
        const h = H[r1 + i + 1];
        if (h < minH) minH = h;
        if (h > maxH) maxH = h;
        const gx = (H[r1 + i + 2] - H[r1 + i]) * inv2;
        const gz = (H[r1 + m + i + 1] - H[r1 - m + i + 1]) * inv2;
        const il = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
        positions[k * 3] = x; positions[k * 3 + 1] = h; positions[k * 3 + 2] = -z;
        // 渲染 z = -世界 z, 法线 z 分量取反
        normals[k * 3] = -gx * il; normals[k * 3 + 1] = il; normals[k * 3 + 2] = gz * il;
        const slope = Math.min(1, Math.hypot(gx, gz) * 0.8);
        terrainColor(sc, x, z, h, slope, out);
        colors[k * 3] = out[0]; colors[k * 3 + 1] = out[1]; colors[k * 3 + 2] = out[2];
        // 烘焙环境遮蔽: 谷底略暗, 高地微亮, 陡壁压暗
        const slopeF = 1 - il;
        const sh = (0.90 + 0.14 * smoothstep(10, 300, h) - 0.26 * slopeF)
          * (0.97 + 0.06 * pNoise2(x, z, sc.seed + 19, 0.0026));
        shades[k] = clamp(sh, 0.70, 1.10);
        k++;
      }
    }
    // 四边竖直裙边: 遮住不同 LOD 相邻瓦片之间的 T 形缝隙
    const skirtD = SKIRT_D[segs] || 300;
    const eDir = [[0, 0, 1], [0, 0, -1], [-1, 0, 0], [1, 0, 0]];
    for (let e = 0; e < 4; e++) {
      const [ox, oy, oz] = eDir[e];
      const nl = 1 / Math.hypot(ox, 1.6, oz);
      for (let kk = 0; kk <= segs; kk++) {
        const bi = e === 0 || e === 1 ? kk : (e === 2 ? 0 : segs);
        const bj = e === 0 ? 0 : e === 1 ? segs : kk;
        const gb = bj * n + bi;
        const tv = vc + (e * (segs + 1) + kk) * 2;
        for (let t = 0; t < 2; t++) {
          const v = tv + t;
          positions[v * 3] = positions[gb * 3]; positions[v * 3 + 1] = positions[gb * 3 + 1] - (t ? skirtD : 0); positions[v * 3 + 2] = positions[gb * 3 + 2];
          normals[v * 3] = ox * 1.0 * nl; normals[v * 3 + 1] = 1.0 * nl; normals[v * 3 + 2] = oz * 1.0 * nl;
          colors[v * 3] = colors[gb * 3]; colors[v * 3 + 1] = colors[gb * 3 + 1]; colors[v * 3 + 2] = colors[gb * 3 + 2];
          shades[v] = shades[gb];
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('aShade', new THREE.BufferAttribute(shades, 1));
    geo.setIndex(new THREE.BufferAttribute(tileIndexFlag(segs), 1));
    const half = TILE / 2, ry = (maxH - minH) / 2;
    geo.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(x0 + half, (minH + maxH) / 2, -(z0 + half)),
      Math.sqrt(2 * half * half + ry * ry) + 1);
    const mesh = new THREE.Mesh(geo, this.terrainMaterial(sc));
    mesh.receiveShadow = true;
    mesh.castShadow = true;
    mesh.matrixAutoUpdate = false;
    this.terrainGroup.add(mesh);
    return { mesh, geo, segs, ix, iz };
  }

  /* 环面瓦片: 256 块规范瓦片常驻, 每帧按最近副本摆放; 距离分级 LOD 带滞回, 由近及远分帧构建 */
  updateTiles(o) {
    const ring = FLAG_LOD[this.quality] || FLAG_LOD.high;
    const maxDistOf = s => { for (const [md, sg] of ring) if (sg === s) return md; return 0; };
    const wantSegs = d => { for (const [md, sg] of ring) if (d < md) return sg; return ring[ring.length - 1][1]; };
    const px = o.offset, pz = o.progress;
    const half = TILE / 2;
    const cand = [];
    for (let iz = 0; iz < TORUS_N; iz++) {
      const cz = iz * TILE + half;
      const dz = wrapDelta(cz - pz);
      const oz = Math.max(Math.abs(dz) - half, 0);
      for (let ix = 0; ix < TORUS_N; ix++) {
        const cx = ix * TILE + half;
        const dx = wrapDelta(cx - px);
        const ox = Math.max(Math.abs(dx) - half, 0);
        const dist = Math.hypot(ox, oz);
        const want = wantSegs(dist);
        const tk = ix + ',' + iz;
        const t = this.tiles.get(tk);
        if (t) {
          if (want === t.segs) continue;
          let swap = false;
          if (want > t.segs) swap = dist < maxDistOf(want) * 0.9;
          else swap = dist > maxDistOf(t.segs) * 1.12;
          if (swap) cand.push({ ix, iz, tk, segs: want, dist });
        } else {
          cand.push({ ix, iz, tk, segs: want, dist });
        }
      }
    }
    if (cand.length) {
      cand.sort((a, b) => a.dist - b.dist);
      const budget = this.tiles.size < 40 ? 22 : 7;
      const t0 = performance.now();
      for (const c of cand) {
        const old = this.tiles.get(c.tk);
        if (old && old.segs === c.segs) continue;
        if (old) {
          this.terrainGroup.remove(old.mesh);
          old.geo.dispose();
          this.tiles.delete(c.tk);
        }
        this.tiles.set(c.tk, this.buildTile(c.ix, c.iz, c.segs));
        if (performance.now() - t0 > budget && this.tiles.size > 24) break;
      }
    }
    // 每帧按最近环面副本摆放到飞机周围 (渲染坐标: 飞机在原点, -z 为前)
    for (const t of this.tiles.values()) {
      const cx = t.ix * TILE + half, cz = t.iz * TILE + half;
      const shX = Math.round((px - cx) / WORLD_P), shZ = Math.round((pz - cz) / WORLD_P);
      t.mesh.position.set(shX * WORLD_P - px, 0, pz - shZ * WORLD_P);
      t.mesh.updateMatrix();
    }
  }

  /* ---------- 岸线高度图 (单张滚动: 中心吸附 texel, 平移补边, 岸线稳定) ---------- */
  fillHmap(cx, cz) {
    const R = this.hmapRes, span = this.hmapSpan, sc = this.scDef, d = this.hmapData;
    for (let iz = 0; iz < R; iz++) {
      const z = cz + (iz / (R - 1) - 0.5) * span;
      for (let ix = 0; ix < R; ix++) {
        const x = cx + (ix / (R - 1) - 0.5) * span;
        d[iz * R + ix] = THREE.DataUtils.toHalfFloat(terrainHeight(sc, x, z));
      }
    }
    this.hmapCenter.set(cx, cz);
    this.hmapTex.needsUpdate = true;
    this.hmapReady = true;
  }
  scrollHmap(cx, cz) {
    const R = this.hmapRes, texel = this.hmapTexel, sc = this.scDef, span = this.hmapSpan;
    const old = this.hmapCenter;
    const kx = Math.round((cx - old.x) / texel), kz = Math.round((cz - old.y) / texel);
    if (kx === 0 && kz === 0) return;
    const d = this.hmapData, s = this.hmapScratch;
    const blank = THREE.DataUtils.toHalfFloat(-200);
    for (let iz = 0; iz < R; iz++) {
      const sz = iz + kz;
      const zOK = sz >= 0 && sz < R;
      for (let ix = 0; ix < R; ix++) {
        const sx = ix + kx;
        s[iz * R + ix] = (zOK && sx >= 0 && sx < R) ? d[sz * R + sx] : blank;
      }
    }
    for (let iz = 0; iz < R; iz++) {
      const sz = iz + kz;
      const zOK = sz >= 0 && sz < R;
      const z = cz + (iz / (R - 1) - 0.5) * span;
      for (let ix = 0; ix < R; ix++) {
        const sx = ix + kx;
        if (zOK && sx >= 0 && sx < R) continue;
        const x = cx + (ix / (R - 1) - 0.5) * span;
        s[iz * R + ix] = THREE.DataUtils.toHalfFloat(terrainHeight(sc, x, z));
      }
    }
    d.set(s);
    old.set(cx, cz);
    this.hmapTex.needsUpdate = true;
  }

  /* ---------- 散布环 (圆形, 周期规范格) ---------- */
  startScatter(progress, offset) {
    // 低/中画质按比例降低植被密度 (城市建筑不缩水), 保证核显也能流畅
    this.scDef.lod = this.quality === 'low' ? 0.55 : this.quality === 'medium' ? 0.8 : 1;
    const cell = CELL;
    const q = this.quality;
    const sr = this.scDef.scatter || { r: 4700 };
    const k = q === 'low' ? 0.72 : q === 'medium' ? 0.87 : 1;
    const r = sr.r * k;
    const nC = WORLD_P / cell;
    const cXc = Math.floor(offset / cell), cZc = Math.floor(progress / cell);
    const halfC = Math.ceil(r / cell) + 1;
    const cells = [];
    for (let dz = -halfC; dz <= halfC; dz++) {
      for (let dx = -halfC; dx <= halfC; dx++) {
        const wx = (cXc + dx + 0.5) * cell - offset;
        const wz = (cZc + dz + 0.5) * cell - progress;
        const d2 = wx * wx + wz * wz;
        const rr = r + cell * 0.72;
        if (d2 > rr * rr) continue;
        cells.push({ dx, dz, d2 });
      }
    }
    cells.sort((a, b) => a.d2 - b.d2);
    const list = [];
    for (const c of cells) list.push(wrapI(cXc + c.dx, nC), wrapI(cZc + c.dz, nC));
    const ax = cXc * cell, az = cZc * cell;
    this.sc = { list, i: 0, counts: {}, out: this.blankOut(), cars: [], scatX: ax, scatAlong: az };
    for (const k of Object.keys(CATS)) this.sc.counts[k] = 0;
  }

  blankOut() {
    const o = {};
    for (const k of Object.keys(CATS)) o[k] = [];
    return o;
  }

  flushCell(st) {
    const out = st.out;
    for (const [name, def] of Object.entries(CATS)) {
      const arr = out[name];
      if (!arr.length) continue;
      const mesh = this.instB[name];
      let ci = st.counts[name];
      const room = def.cap - ci;
      const n = Math.min(arr.length, room);
      for (let i = 0; i < n; i++) {
        const r = arr[i];
        this._c.setHex(r.c, THREE.SRGBColorSpace);
        mesh.setColorAt(ci + i, this._c);
        if (name === 'car') {
          st.cars.push({ ...r, idx: ci + i });
          continue;
        }
        this._p.set(wrapDelta(r.x - st.scatX), r.y, -wrapDelta(r.z - st.scatAlong));
        this._s.set(r.sx, r.sy, r.sz);
        if (r.q) {
          this._q.set(r.q[0], r.q[1], r.q[2], r.q[3]);
        } else if (r.rx || r.ry) {
          this._e.set(r.rx || 0, r.ry || 0, 0);
          this._q.setFromEuler(this._e);
        } else this._q.identity();
        this._m.compose(this._p, this._q, this._s);
        mesh.setMatrixAt(ci + i, this._m);
      }
      st.counts[name] = ci + n;
      arr.length = 0;
    }
  }

  stepScatter(cellBudget) {
    const st = this.sc;
    if (!st) return;
    const sc = this.scDef;
    const end = Math.min(st.list.length, st.i + cellBudget * 2);
    for (; st.i < end; st.i += 2) {
      genCell(sc, st.list[st.i], st.list[st.i + 1], st.out);
      this.flushCell(st);
    }
    if (st.i >= st.list.length) {
      // 写入后备集合并整体原子交换: 可见实例缓冲在飞行中从不被改写
      for (const [name, mesh] of Object.entries(this.instB)) {
        mesh.count = st.counts[name];
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.visible = true;
      }
      for (const mesh of Object.values(this.inst)) { mesh.visible = false; mesh.count = 0; }
      const old = this.inst;
      this.inst = this.instB;
      this.instB = old;
      this.scatX = st.scatX; this.scatAlong = st.scatAlong;
      this.cars = st.cars;
      this.sc = null;
    }
  }

  // 风车: 周期 1536m 站点网格 (32×32), 站点确定性生成并缓存地形有效性; 飞到机尾后重新锚定到前方
  siteInfo(scx, scz) {
    scx = wrapI(scx, 32); scz = wrapI(scz, 32);
    const key = scx + ',' + scz;
    const c = this.siteCache.get(key);
    if (c) return c;
    const seed = this.scDef.seed;
    const SITE = 1536;
    let info = null;
    if (hash2(scx, scz, seed + 880) > 0.15) {
      const x = (scx + 0.5) * SITE + (hash2(scx, scz, seed + 882) - 0.5) * 900;
      const z = (scz + 0.5) * SITE + (hash2(scx, scz, seed + 884) - 0.5) * 900;
      const h = terrainHeight(this.scDef, x, z);
      if (h > 5 && h < 420 && (!this.ap || !inAirportBox(this.ap, x, z, 120, 120))) info = { key, x, z, y: h };
    }
    this.siteCache.set(key, info);
    return info;
  }

  placeTurbines(o) {
    const sc = this.scDef;
    const show = sc.id === 'plains' || sc.id === 'hills';
    if (!show) { for (const t of this.turbines) t.g.visible = false; return; }
    const P = WORLD_P, SITE = 1536;
    const hd = o.heading || 0;
    const fx = -Math.sin(hd), fz = Math.cos(hd);
    const lx = Math.cos(hd), lz = Math.sin(hd);
    const lats = [-2050, -1230, -410, 410, 1230, 2050];
    for (let i = 0; i < this.turbines.length; i++) {
      const t = this.turbines[i];
      let dx = 0, dz = 0, fwd = 0;
      if (t.siteKey != null) {
        dx = wrapDelta(t.x - o.offset); dz = wrapDelta(t.z - o.progress);
        fwd = dx * fx + dz * fz;
      }
      const need = t.siteKey == null || fwd < -1200 || Math.hypot(dx, dz) > 11000;
      if (need) {
        const tx = o.offset + fx * 6300 + lx * lats[i];
        const tz = o.progress + fz * 6300 + lz * lats[i];
        const gcx = Math.floor(tx / SITE), gcz = Math.floor(tz / SITE);
        const used = new Set();
        for (let j = 0; j < this.turbines.length; j++) if (j !== i && this.turbines[j].siteKey) used.add(this.turbines[j].siteKey);
        let best = null, bestD = Infinity;
        for (let rz = -2; rz <= 2; rz++) {
          for (let rx = -2; rx <= 2; rx++) {
            const info = this.siteInfo(gcx + rx, gcz + rz);
            if (!info) continue;
            if (used.has(info.key)) continue;
            const sx = info.x + Math.round((tx - info.x) / P) * P;
            const sz = info.z + Math.round((tz - info.z) / P) * P;
            const d = Math.hypot(sx - tx, sz - tz);
            if (d < bestD) { bestD = d; best = info; }
          }
        }
        if (best) {
          t.siteKey = best.key;
          t.x = best.x; t.z = best.z; t.y = best.y;
        } else { t.siteKey = null; }
      }
      t.g.visible = t.siteKey != null;
    }
    // 站点去重：后选风机若与前选重复则隐藏 (概率极低)
    const seen = new Set();
    for (const t of this.turbines) {
      if (!t.g.visible) continue;
      if (seen.has(t.siteKey)) { t.g.visible = false; t.siteKey = null; continue; }
      seen.add(t.siteKey);
      t.g.position.set(wrapDelta(t.x - o.offset), t.y, -wrapDelta(t.z - o.progress));
      t.rotor.rotation.z += o.dt * t.speed;
    }
  }

  // 海洋地标: 周期 4×4 锚点岛屿, 取离飞机最近的 3 座放置灯塔与帆船
  placeOceanProps(progress, offset) {
    const sc = this.scDef;
    if (sc.id !== 'ocean') return;
    const cand = [];
    for (let k = 0; k < 16; k++) {
      const a = oceanAnchor(k, sc.seed);
      const dx = wrapDelta(a.cx - offset), dz = wrapDelta(a.cz - progress);
      cand.push({ k, d2: dx * dx + dz * dz });
    }
    cand.sort((a, b) => a.d2 - b.d2);
    const near = [cand[0].k, cand[1].k, cand[2].k];
    const getProps = k => {
      let p = this.oceanPropsCache.get(k);
      if (!p) { p = oceanProps(sc, k); this.oceanPropsCache.set(k, p); }
      return p;
    };
    for (let i = 0; i < this.lighthouses.length; i++) {
      const lh = this.lighthouses[i];
      const k = near[i];
      if (lh.k !== k) {
        lh.k = k;
        const pr = getProps(k);
        if (pr && pr.light) { lh.x = pr.light.x; lh.y = pr.light.y; lh.z = pr.light.z; lh.g.visible = true; }
        else lh.g.visible = false;
      }
      if (lh.g.visible) lh.g.position.set(wrapDelta(lh.x - offset), lh.y - 0.6, -wrapDelta(lh.z - progress));
    }
    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      const k = near[Math.floor(i / 2)];
      const slot = i % 2;
      const per = k + ':' + slot;
      if (b.k !== per) {
        b.k = per;
        const pr = getProps(k);
        const bo = pr ? pr.boats[slot] : null;
        if (bo) { b.x = bo.x; b.z = bo.z; b.yaw = bo.yaw; b.g.visible = true; }
        else b.g.visible = false;
      }
      if (b.g.visible) {
        const bob = Math.sin(this.elapsed * 0.9 + b.ph) * 0.45;
        const bx = b.x + Math.sin(this.elapsed * 0.05 + b.ph) * 12;
        const bz = b.z + Math.cos(this.elapsed * 0.04 + b.ph) * 10;
        b.g.position.set(wrapDelta(bx - offset), -0.25 + bob, -wrapDelta(bz - progress));
        b.g.rotation.set(Math.sin(this.elapsed * 0.7 + b.ph) * 0.04, b.yaw + Math.sin(this.elapsed * 0.04 + b.ph) * 0.25, Math.sin(this.elapsed * 0.8 + b.ph * 1.3) * 0.06);
      }
    }
  }

  update(o) {
    // o: {progress, offset, dt, realT, night, palette, sunDir, sunEl, camPos}
    if (!this.scDef) return;
    this.elapsed += o.dt;
    this.treeTime.value = this.elapsed;
    const sc = this.scDef;

    // 地形: 静态世界瓦片, 只补窗口边缘的新瓦片, 已生成瓦片永不改动
    this.updateTiles(o);

    // 岸线高度图: 单张滚动, 中心吸附 texel, 仅平移补边
    const hcx = Math.round(o.offset / this.hmapTexel) * this.hmapTexel;
    const hcz = Math.round(o.progress / this.hmapTexel) * this.hmapTexel;
    if (!this.hmapReady) this.fillHmap(hcx, hcz);
    else this.scrollHmap(hcx, hcz);

    // 散布: 锚点 cell 移动 >=2 格才重建, 写入后备集合后原子交换
    const cA = Math.floor(o.progress / CELL), cX = Math.floor(o.offset / CELL);
    if (!this.sc && (this.lastScatterBuild < 0 || ((Math.abs(cA - this.cellAlong) >= 2 || Math.abs(cX - this.cellX) >= 2) && o.realT - this.lastScatterBuild > 0.25))) {
      this.cellAlong = cA; this.cellX = cX;
      this.startScatter(o.progress, o.offset);
      this.lastScatterBuild = o.realT;
    }
    if (this.sc) this.stepScatter(this.lastScatterBuild < 0 ? 800 : 200);
    const sx = this.scatX - o.offset, sz = o.progress - this.scatAlong;
    for (const m of Object.values(this.inst)) m.position.set(sx, 0, sz);

    // 车辆动画: 位置由绝对时间决定, 散布重建交换后不跳变
    if (this.cars.length) {
      const mesh = this.inst.car;
      for (const car of this.cars) {
        const p = (((car.pos0 + car.speed * car.dir * this.elapsed) % CELL) + CELL) % CELL;
        let x, z, ry, cy = car.y;
        if (car.scenic) {
          z = car.oz + p;
          const roadHalf = this.scDef.fx?.lane ?? 3.0;
          const lane = car.dir > 0 ? roadHalf : -roadHalf;
          x = roadXAt(this.scDef, z) + lane;
          const dx = wrapDelta(roadXAt(this.scDef, z + 3) - roadXAt(this.scDef, z - 3));
          ry = Math.atan2(dx, -6) + (car.dir > 0 ? 0 : Math.PI);
          cy = terrainHeight(this.scDef, x, z) + 0.72;
        } else if (car.vert) { x = car.lane; z = car.oz + p; ry = car.dir > 0 ? 0 : Math.PI; }
        else { x = car.ox + p; z = car.lane; ry = car.dir > 0 ? Math.PI / 2 : -Math.PI / 2; }
        this._p.set(wrapDelta(x - this.scatX), cy, -wrapDelta(z - this.scatAlong));
        const inAir = this.ap && inAirportBox(this.ap, x, z, 0, 0);
        if (inAir) this._s.set(0, 0, 0);
        else this._s.set(2.1, 1.35, 4.6);
        this._e.set(0, ry, 0); this._q.setFromEuler(this._e);
        this._m.compose(this._p, this._q, this._s);
        mesh.setMatrixAt(car.idx, this._m);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }

    // 风车
    this.placeTurbines(o);

    // 海洋地标 (灯塔 / 帆船)
    this.placeOceanProps(o.progress, o.offset);

    // 降雪
    if (this.snowPoints.visible) {
      this.snowGroup.position.copy(o.camPos);
      const arr = this.snowPoints.geometry.attributes.position.array;
      const N = this.flakeVel.length;
      for (let i = 0; i < N; i++) {
        arr[i * 3 + 1] -= this.flakeVel[i] * o.dt;
        arr[i * 3] += Math.sin(this.elapsed * 0.7 + this.flakePhase[i]) * 12 * o.dt + 8 * o.dt;
        if (arr[i * 3 + 1] < -400) {
          arr[i * 3 + 1] += 1400;
          arr[i * 3] = (hash2(i, Math.floor(this.elapsed), 7) - 0.5) * 2800;
          arr[i * 3 + 2] = (hash2(i, Math.floor(this.elapsed) + 1, 7) - 0.5) * 2800;
        }
        if (arr[i * 3] > 1400) arr[i * 3] -= 2800;
      }
      this.snowPoints.geometry.attributes.position.needsUpdate = true;
    }

    // 水面
    this.roadUniforms.uSeed.value = sc.seed;
    this.roadUniforms.uOrigin.value.set(o.offset, o.progress);
    // 云影: 与天空云层同一噪声场, 沿太阳方向投影到地面并随风漂移
    const sunY = Math.max(o.sunDir[1], 0.18);
    const cOffX = (o.sunDir[0] / sunY) * 2600 - this.elapsed * 9;
    const cOffZ = (o.sunDir[2] / sunY) * 2600 - this.elapsed * 3.4;
    const cTh = 0.56 - 0.27 * clamp(this.cloudDensity, 0, 1);
    const cAmt = clamp((o.sunEl ?? 20) / 6, 0, 1) * (1 - o.night);
    this.roadUniforms.uCloudOff.value.set(cOffX, cOffZ);
    this.roadUniforms.uCloudTh.value = cTh;
    this.roadUniforms.uCloudAmt.value = cAmt;
    this.roadUniforms.uSunDirW.value.set(...o.sunDir);
    this.roadUniforms.uHazeWarm.value.setRGB(...o.palette.sun, THREE.SRGBColorSpace).lerp(this.scene.fog.color, 0.35).multiplyScalar(1 - o.night * 0.85);
    if (this.airportField) this.airportField.update(o, this.renderer ? this.renderer.getPixelRatio() : 1);
    this.water.position.x = o.camPos.x; this.water.position.z = o.camPos.z;
    const wu = this.waterUniforms;
    wu.uTime.value = this.elapsed;
    wu.uOrigin.value.set(o.offset, o.progress);
    wu.uSunDir.value.set(...o.sunDir);
    wu.uSunColor.value.setRGB(...o.palette.sun, THREE.SRGBColorSpace);
    wu.uSky.value.setRGB(...o.palette.hor, THREE.SRGBColorSpace);
    wu.uZenith.value.setRGB(...o.palette.zen, THREE.SRGBColorSpace);
    wu.uNight.value = o.night;
    wu.uCloudOff.value.set(cOffX, cOffZ);
    wu.uCloudTh.value = cTh;
    wu.uCloudAmt.value = cAmt;

    // 夜景灯光
    const night = o.night;
    this.instMats.house.emissiveIntensity = night * 1.3;
    this.instMats.mid.emissiveIntensity = night * 1.3;
    this.instMats.tower.emissiveIntensity = night * 1.1;
    this.instMats.top.emissiveIntensity = night * 1.1;
    this.instMats.lampHead.emissiveIntensity = night * 2.6;
    this.lhGlassMat.emissiveIntensity = night * 2.8;
  }

  setCloudDensity(d) { this.cloudDensity = d; }

  // 沿机头前方一段航程取地形最高点, 避免只看单点导致陡坡/山脊"先撞后抬"
  groundAhead(progress, offset, dist = 600, heading = 0) {
    const sc = this.scDef;
    if (dist <= 0) return terrainHeight(sc, offset, progress);
    const fx = -Math.sin(heading), fz = Math.cos(heading);
    let m = -Infinity;
    for (let k = 0.3; k <= 1.001; k += 0.35) {
      const h = terrainHeight(sc, offset + fx * dist * k, progress + fz * dist * k);
      if (h > m) m = h;
    }
    return m;
  }
}
