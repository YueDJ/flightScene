// 山海界 · 星球渲染视图 (M1)
// 立方球 6 面四叉树 LOD 地形 (R = world.radiusKm), 顶点色取 worldgen 群系配色,
// 半透明海洋球 + 浅海海底透色, 大气穹顶跟随相机。
// 接缝: 邻瓦片更粗的一侧把边顶点高度吸附到两端点连线 (与粗瓦片弦完全重合), 无裙边无裂缝。
import * as THREE from 'three';
import { FACES, buildTileGen } from './tilebuild.js';

const DEG = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const SEABED_MIN = -600; // 海底几何下限 (m): 远低于海面球弦高 (30 m), 万公里级距离也不与海面 z-fighting
const SEA_TOP = -48;     // 水下几何上限 (m): 压到海面球弦高 (30 m) 以下, 浅水陆架不刺穿海面
const _pfV = new THREE.Vector3(); // M13: 预取/速度估计临时向量

// 立方球 6 面局部基 FACES 已移至 tilebuild.js (主线程与 Worker 共用)

const DOME_VERT = `
varying vec3 vRay;
void main() {
  vRay = normalize(mat3(modelMatrix) * position);
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const DOME_FRAG = `
varying vec3 vRay;
uniform vec3 uZen; uniform vec3 uHor; uniform vec3 uSun;
uniform vec3 uSunDir; uniform vec3 uUp;
uniform float uSpace; uniform float uOrbit;
uniform float uSkyCloud; uniform float uQ; uniform float uTime; uniform float uPlanetR;
uniform vec3 uCamPos;
float dHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
float dNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  float a = dHash(i), b = dHash(i + vec3(1.0, 0.0, 0.0)), c = dHash(i + vec3(0.0, 1.0, 0.0)), d = dHash(i + vec3(1.0, 1.0, 0.0));
  float e = dHash(i + vec3(0.0, 0.0, 1.0)), g = dHash(i + vec3(1.0, 0.0, 1.0)), h = dHash(i + vec3(0.0, 1.0, 1.0)), k = dHash(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}
vec3 dStars(vec3 d, float scale, float thr, float rad) {
  vec3 q = d * scale;
  vec3 i = floor(q), f = fract(q) - 0.5;
  float h = dHash(i);
  if (h < thr) return vec3(0.0);
  float r = length(f);
  // 星点强度按哈希幂次分布: 少数亮星 + 大量暗星
  float mag = pow(fract(h * 91.7), 3.0);
  float br = (1.0 - smoothstep(0.0, rad, r)) * (0.25 + 0.75 * mag);
  vec3 tint = mix(vec3(0.72, 0.82, 1.0), vec3(1.0, 0.86, 0.68), fract(h * 37.3));
  return tint * br * 1.6;
}
void main() {
  vec3 d = normalize(vRay);
  float e = dot(d, uUp);
  float ec = max(e, 0.0);
  float sd = max(dot(d, uSunDir), 0.0);
  // ---- 天空主体: 瑞利式 天顶→地平线 渐变 (幂指数让地平线附近过渡更集中、天顶更纯) ----
  float tGrad = pow(clamp(1.0 - ec, 0.0, 1.0), 2.5);
  vec3 col = mix(uZen, uHor, tGrad);
  // 方位基准: 视线水平方向 vs 太阳水平方向 (用于地平线暖带 / 前向散射 / 金边)
  vec3 dhp = normalize(vec3(d.x, 0.0, d.z) + vec3(1e-5));
  vec3 shp = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(1e-5));
  float azS = max(dot(dhp, shp), 0.0);
  float sunLow = 1.0 - smoothstep(0.08, 0.42, dot(uUp, uSunDir));
  // 地平线雾带: 贴地平线更亮更厚, 朝太阳一侧被米氏散射染暖
  float hzBand = exp(-ec * 9.0);
  col = mix(col, uHor * 1.06, hzBand * 0.34);
  col += uSun * hzBand * (0.04 + 0.15 * pow(azS, 3.0)) * (1.0 - uOrbit * 0.5);
  // 太阳米氏光晕: 宽晕 → 中晕 → 紧晕 (克制叠加, 白天不泛白、低太阳时呈金色霞光)
  col += uSun * (pow(sd, 6.0) * 0.10 + pow(sd, 36.0) * 0.15 + pow(sd, 300.0) * 0.30 + pow(sd, 2200.0) * 2.8);
  col = mix(col, uHor * 0.95, (1.0 - uOrbit) * (1.0 - smoothstep(-0.13, 0.01, e)));
  // M40 低空体积积云 (2.5D 云板): 密度场与地表云影 (TERRAIN_COLOR_INJECT) / 内陆水倒影 (M33) 逐位同源,
  // 天空的云 = 地上的影; 在 3D 噪声密度上叠加域扭曲细节 + 朝日自阴影 + 前向散射金边 → 蓬松有体积的积云
  if (uSkyCloud > 0.002) {
    vec3 ro = uCamPos;
    float bq = dot(ro, d);
    // ① 积云层 (中面 R+2900 m)
    {
      float Rc = uPlanetR + 2900.0;
      float cq = dot(ro, ro) - Rc * Rc;
      float disc = bq * bq - cq;
      if (disc > 0.0 && e > -0.02) {
        float t = -bq - sqrt(disc);
        if (t < 0.0) t = -bq + sqrt(disc);
        t = min(t, 90000.0);
        vec3 hp = ro + d * t;
        vec3 nrm = normalize(hp);
        // 宏观天气包络 + 云量 (与地面云影/倒影同一公式)
        float env = dNoise(nrm * uPlanetR * 0.000028 + vec3(2.1, 5.7, 1.3)) * 0.62
                  + dNoise(nrm * uPlanetR * 0.000070 + vec3(9.2, 1.4, 7.8)) * 0.38;
        float cov = smoothstep(0.40, 0.62, env);
        if (cov > 0.003) {
          vec3 q = nrm * uPlanetR * 0.00042 + vec3(uTime * 0.0009, 0.0, uTime * 0.0005);
          float n1 = dNoise(q) * 0.62 + dNoise(q * 2.17 + 5.3) * 0.38;
          // 细节: 域扭曲的细云絮 (云塔/花椰菜边缘); 精致档再加一层高频
          float det = n1;
          if (uQ > 0.5) {
            float w1 = dNoise(q * 2.9 + vec3(1.7, 0.0, 4.3));
            det = dNoise(q * 5.6 + vec3(w1 * 1.9, 0.0, -w1 * 1.3)) * 0.60
                + dNoise(q * 12.7 + vec3(3.1, w1 * 2.2, 7.7)) * 0.40;
            if (uQ > 1.5) det = det * 0.74 + dNoise(q * 27.0 + vec3(5.2, 1.3, 0.0)) * 0.26;
          }
          // 云团形态: 大团 (n1) 定体积, 细絮 (det) 蚀刻边缘 → 边缘破碎蓬松、云核厚实
          float shape = n1 * (0.60 + 0.40 * cov) + cov * 0.21 + (det - 0.52) * (uQ > 0.5 ? 0.50 : 0.0);
          float dens = smoothstep(0.445, 0.665, shape) * cov;
          if (dens > 0.004) {
            // 朝日方向偏移采样 → 自阴影 (面向太阳的云缘受光, 背光面/云底冷灰)
            vec3 qs = q + uSunDir * 0.55;
            float ns = dNoise(qs) * 0.62 + dNoise(qs * 2.17 + 5.3) * 0.38;
            float sunUp = smoothstep(-0.10, 0.30, dot(nrm, uSunDir));
            float lit = clamp(0.46 + (n1 - ns) * 2.7 + (det - 0.5) * 0.75, 0.0, 1.0);
            // 云缘薄处透光 (银边), 云核底部压暗
            float thin = 1.0 - smoothstep(0.46, 0.66, shape);
            float shade = clamp(lit * (0.62 + 0.38 * sunUp) + thin * 0.26, 0.0, 1.0);
            // 配色: 背光 = 冷蓝灰 (天顶/地平混合), 受光 = 暖白 (太阳色偏白), 低太阳时整体染金
            vec3 ambC = mix(uZen * 0.62, uHor * 0.74, 0.42);
            vec3 litC = mix(uSun, vec3(1.0), 0.48) * 1.16;
            vec3 cc = mix(ambC, litC, shade);
            // 前向散射金边: 望向太阳时云缘透出暖光 (日出日落最明显)
            float fwd = pow(azS, 4.0) * pow(max(sd * 0.5 + 0.5, 0.0), 2.0);
            cc += uSun * fwd * (0.16 + 0.42 * thin) * (0.35 + 0.65 * shade);
            // 低太阳 (清晨/黄昏): 受光云面被染成暖橙粉金, 背光面保持冷灰蓝
            cc = mix(cc, uSun * 1.02 + vec3(0.04, 0.015, 0.0), sunLow * 0.46 * (0.20 + 0.80 * shade));
            // 大气透视: 远云融进地平天色
            float hdist = 1.0 - exp(-t / 52000.0);
            cc = mix(cc, uHor * 0.98, hdist * 0.74);
            float hfade = smoothstep(-0.02, 0.05, e);
            float a = dens * hfade * (1.0 - hdist * 0.42) * uSkyCloud;
            col = mix(col, cc, clamp(a, 0.0, 0.96));
          }
        }
      }
    }
    // ② 高层卷云 (R+8200 m): 拉伸的纤细丝缕, 迎光侧泛暖
    if (e > 0.012) {
      float Rh = uPlanetR + 8200.0;
      float ch = dot(ro, ro) - Rh * Rh;
      float dh = bq * bq - ch;
      if (dh > 0.0) {
        float th = -bq - sqrt(dh);
        if (th > 0.0) {
          th = min(th, 110000.0);
          vec3 hn = normalize(ro + d * th);
          vec3 cd = vec3(hn.x * 0.55, hn.y, hn.z * 0.55) * uPlanetR * 0.00026 + vec3(uTime * 0.0004, 0.0, uTime * 0.00025);
          float c1 = dNoise(cd * 2.3 + vec3(1.3, 4.1, 2.7)) * 0.55 + dNoise(cd * 5.1 + vec3(5.2, 1.1, 8.4)) * 0.30 + dNoise(cd * 11.0 + 3.3) * 0.15;
          float cn = smoothstep(0.54, 0.82, c1) * smoothstep(0.03, 0.28, e) * 0.44 * uSkyCloud;
          if (cn > 0.002) {
            vec3 ccol2 = mix(vec3(0.70, 0.77, 0.88), vec3(0.985, 0.985, 1.0), smoothstep(0.5, 0.85, c1));
            ccol2 = mix(ccol2, uSun * 0.98, (0.26 + 0.24 * pow(azS, 2.0)) * pow(max(sd, 0.0), 2.0));
            float hdist2 = 1.0 - exp(-th / 70000.0);
            ccol2 = mix(ccol2, uHor, hdist2 * 0.55);
            col = mix(col, ccol2, clamp(cn * (1.0 - hdist2 * 0.4), 0.0, 0.62));
          }
        }
      }
    }
  }

  // 太空底 + 星空 (三层星点) + 极淡银河带; 轨道视角背景一律按太空处理 (uOrbit=1)
  // 参考 Google Earth / 真实地球轨道照: 纯黑深空 + 白色星点 + 克制的银河, 无彩色星云
  vec3 sp = vec3(0.0018, 0.0034, 0.010) + uSun * pow(sd, 1800.0) * 3.0;
  float sx = uSpace * mix(smoothstep(-0.10, 0.30, e), 1.0, uOrbit);
  if (sx > 0.001) {
    vec3 st = dStars(d, 205.0, 0.9976, 0.40) * 0.95
            + dStars(d, 118.0, 0.9958, 0.36) * 1.45
            + dStars(d, 61.0, 0.9915, 0.32) * 0.80;
    // 银河带: 低频云气 (平滑噪声, 不用格点哈希避免方块颗粒) + 极淡暗尘; 整体压到隐约可辨
    vec3 bandN = normalize(vec3(0.35, 0.82, -0.45));
    float bl = abs(dot(d, bandN));
    float band = 1.0 - smoothstep(0.0, 0.26, bl);
    float gas = dNoise(d * 14.0) * 0.6 + dNoise(d * 31.0) * 0.4;
    float mw = band * band * (0.010 + 0.028 * gas * gas);
    float dust = smoothstep(0.34, 0.66, dNoise(d * 26.0 + 13.7)) * band;
    st += vec3(0.36, 0.43, 0.64) * mw * (1.0 - dust * 0.45);
    sp += st * (1.0 - smoothstep(0.0, 0.55, sd));
  }
  col = mix(col, sp, sx);
  // M40 极光: 夜半球高纬的帷幔光带 (仅太空/轨道或极夜可见), 绿→紫渐变 + 垂向光柱纹理
  {
    float nightS = smoothstep(0.10, -0.25, dot(d, uSunDir)) * smoothstep(0.02, 0.25, sx);
    float latA = abs(d.y);
    float band0 = smoothstep(0.50, 0.70, latA) * (1.0 - smoothstep(0.90, 0.995, latA));
    if (nightS * band0 > 0.004) {
      float lonA = atan(d.x, d.z);
      float wob = dNoise(vec3(lonA * 2.2, 3.1, uTime * 0.02)) * 0.16;
      float cur = exp(-pow((latA - (0.78 + wob * 0.5)) / 0.050, 2.0));
      float rays = dNoise(vec3(lonA * 16.0, latA * 5.0, uTime * 0.06)) * 0.6 + dNoise(vec3(lonA * 41.0, 7.0, uTime * 0.11)) * 0.4;
      float curtain = cur * (0.35 + 0.65 * rays) * band0;
      float hue = dNoise(vec3(lonA * 1.7 + 4.0, 1.0, uTime * 0.015));
      vec3 ac = mix(vec3(0.08, 0.95, 0.52), vec3(0.42, 0.30, 1.0), smoothstep(0.25, 0.85, hue));
      ac = mix(ac, vec3(0.95, 0.35, 0.62), smoothstep(0.75, 0.98, hue) * 0.5);
      col += ac * curtain * nightS * 0.34;
    }
  }
  gl_FragColor = vec4(col * 0.86, 1.0);
  #include <colorspace_fragment>
}`;

/* ---------------- M5 云层 / 大气辉光 ---------------- */
const CLOUD_VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vDir;
varying vec3 vW;
void main() {
  vDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}`;
const CLOUD_FRAG = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uTime, uQ, uCloudK;
uniform vec3 uSunDir, uCamPos;
varying vec3 vDir;
varying vec3 vW;
float ch3(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
float cn3(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  float a = ch3(i), b = ch3(i + vec3(1,0,0)), c = ch3(i + vec3(0,1,0)), d = ch3(i + vec3(1,1,0));
  float e = ch3(i + vec3(0,0,1)), g = ch3(i + vec3(1,0,1)), h = ch3(i + vec3(0,1,1)), k = ch3(i + vec3(1,1,1));
  return mix(mix(mix(a,b,f.x), mix(c,d,f.x), f.y), mix(mix(e,g,f.x), mix(h,k,f.x), f.y), f.z);
}
float cfbm(vec3 p) {
  float s = 0.0, a = 0.5;
  s += a * cn3(p); p = p * 2.07 + 11.3; a *= 0.5;
  s += a * cn3(p); p = p * 2.13 + 5.7; a *= 0.5;
  if (uQ > 0.5) { s += a * cn3(p); p = p * 2.05 + 7.1; a *= 0.5; }
  if (uQ > 1.5) { s += a * cn3(p); }
  return s * (uQ > 1.5 ? 1.06 : uQ > 0.5 ? 1.12 : 1.45);
}
void main() {
  #include <logdepthbuf_fragment>
  vec3 d = normalize(vDir);
  // 缓慢漂移: 绕极轴自转 + 轻微纬度漂移
  float ang = uTime * 0.0012 + 1.3;
  float ca = cos(ang), sa = sin(ang);
  vec3 dr = vec3(d.x * ca - d.z * sa, d.y, d.x * sa + d.z * ca);
  // 三层结构: 天气尺度系统 (~40°) 调制中尺度云团 (~12°), 再用细结构 (~4°) 做云顶明暗
  vec3 qs = dr * 2.3 + vec3(0.0, uTime * 0.0040, 0.0);
  float syn = cfbm(qs);
  vec3 q = dr * 9.0 + vec3(syn * 0.45, uTime * 0.0035, syn * 0.35);
  float n = cfbm(q);
  // 纬度调制云量: 赤道辐合带与中纬风暴带云多, 副热带少
  float lat = asin(clamp(dr.y, -1.0, 1.0));
  float band = 0.62 + 0.24 * cos(lat * 6.0) + 0.10 * cos(lat * 2.2 + 0.6);
  // M6 云团调色: 先算细结构 thick, 用它的侵蚀扰动云量边缘 → 云缘被撕成丝缕, 不再是整块白团
  float thick = cfbm(q * 2.1 + 3.1);
  float cov = smoothstep(0.515, 0.63, n * band + (syn - 0.5) * 0.42 + 0.10 * band + (thick - 0.5) * 0.26);
  if (cov < 0.004) discard;
  float sun = dot(d, uSunDir);
  float dayF = smoothstep(-0.16, 0.30, sun);
  float dens = smoothstep(0.36, 0.68, thick);   // 1 = 厚实云核 (亮白不透明), 0 = 薄云边 (更透更灰)
  vec3 cDay = mix(vec3(0.60, 0.67, 0.78), vec3(0.96, 0.965, 0.97), dens);
  cDay = mix(cDay, vec3(1.0, 0.68, 0.48), (1.0 - smoothstep(0.0, 0.28, sun)) * 0.50); // 晨昏线附近偏暖
  vec3 col = mix(vec3(0.026, 0.040, 0.075), cDay, dayF);
  float alpha = cov * mix(0.40, 0.88, dens) * mix(0.30, 1.0, dayF) * uCloudK;
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}`;
const ATMO_VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vW;
varying vec3 vN;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vW = wp.xyz;
  vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}`;
const ATMO_FRAG = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uSunDir, uCamPos;
uniform float uR;
varying vec3 vW;
void main() {
  #include <logdepthbuf_fragment>
  vec3 o = uCamPos;
  vec3 d = normalize(vW - o);
  // 视线冲击参数 b = 射线到地心的最近距离: 解析计算大气辉光, 外壳边缘自然衰减到 0 (无硬边圆环)
  float t = dot(vW - o, d);
  vec3 q = o + d * t;
  float b = length(q);
  float x = max(b - uR, 0.0) / uR;           // 以行星半径为单位的大气高度
  vec3 nrm = normalize(q);
  float sunDot = dot(nrm, uSunDir);
  float dayF = smoothstep(-0.28, 0.22, sunDot);
  float tw = (1.0 - smoothstep(-0.22, 0.14, sunDot)) * smoothstep(-0.50, -0.10, sunDot);
  // NASA ISS 临边照片校准: 亮蓝主带 <50 km 处最亮, 指数衰减, 无锐边 (M20e: 整体再放宽一档)
  float inner = exp(-x / 0.0042) * (1.0 - smoothstep(0.006, 0.016, x));    // 贴地亮蓝细线 (~27-102 km)
  float mainB = exp(-x / 0.0200) * (1.0 - smoothstep(0.024, 0.048, x));    // 主蓝带 (~153-306 km 淡出)
  float tail = exp(-x / 0.0300) * (1.0 - smoothstep(0.030, 0.055, x)) * 0.06; // 高层极淡拖尾
  float band = inner * 1.6 + mainB;
  vec3 c = vec3(0.40, 0.68, 1.0) * (inner * 1.5 + mainB + tail * (0.3 + 0.7 * dayF));
  // 晨昏线: 贴地层被斜阳染橙红 (真实: 对流层橙红 → 平流层蓝的分层)
  c = mix(c, vec3(1.0, 0.55, 0.26), tw * inner * 0.85);
  float a = band * (0.30 + 4.2 * dayF + 1.6 * tw);
  vec3 col = c * a;
  // 夜侧气辉: ~100 km 高度极细的绿线 (氧 557.7 nm, 厚约 30 km), 亮度约星空 1/10
  float glow = exp(-pow((x - 0.0157) / 0.0026, 2.0));
  col += vec3(0.10, 0.42, 0.16) * glow * (1.0 - dayF) * 1.05;
  gl_FragColor = vec4(col, 1.0);
  #include <colorspace_fragment>
}`;

/* ---------------- M2 海洋着色器 ---------------- */
const OCEAN_VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vWorld;
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
  #include <logdepthbuf_vertex>
}`;

const OCEAN_FRAG = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform float uTime, uR, uFogNear, uFogFar, uOpacity, uFogK, uQ;
uniform vec3 uSunDir, uSunCol, uDeep, uShallow, uSky, uZen, uFogCol, uCamPos;
uniform sampler2D uCoast;
varying vec3 vWorld;
varying vec3 vDir;

float ohash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float onoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = ohash(i), b = ohash(i + vec2(1.0, 0.0)), c = ohash(i + vec2(0.0, 1.0)), d = ohash(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float ofbm(vec2 p) { return 0.55 * onoise(p) + 0.30 * onoise(p * 2.07 + 11.3) + 0.15 * onoise(p * 4.11 + 5.7); }
// M27: 与天穹云层逐位一致的 3D 噪声 (云倒影与天上积云同源)
float odHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
float odNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  float a = odHash(i), b = odHash(i + vec3(1.0, 0.0, 0.0)), c = odHash(i + vec3(0.0, 1.0, 0.0)), d = odHash(i + vec3(1.0, 0.0, 0.0) + vec3(0.0, 1.0, 0.0));
  float e = odHash(i + vec3(0.0, 0.0, 1.0)), g = odHash(i + vec3(1.0, 0.0, 1.0)), h = odHash(i + vec3(0.0, 1.0, 1.0)), k = odHash(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}
// 多方向旋转坐标: 各尺度/方向错开, 避免值噪声晶格对齐出现灯芯绒状平行条纹
vec2 orot(vec2 p, float a) { float c = cos(a), s = sin(a); return vec2(c * p.x - s * p.y, s * p.x + c * p.y); }
// 涌浪 (长波): 520 m / 190 m / 97 m 三个方向
float swellH(vec2 p, float t) {
  return 0.46 * onoise(orot(p, 0.42) / 520.0 + vec2(t * 0.060, -t * 0.046))
       + 0.34 * onoise(orot(p, -0.85) / 190.0 + vec2(t * 0.17, t * 0.12))
       + 0.30 * onoise(orot(p, 1.90) / 97.0 + vec2(-t * 0.26, t * 0.22));
}
// 细浪 (短波): 43 m / 21 m / 9.5 m
float chopH(vec2 p, float t) {
  return 0.40 * onoise(orot(p, 0.90) / 43.0 + vec2(-t * 0.36, t * 0.28))
       + 0.34 * onoise(orot(p, -0.30) / 21.0 + vec2(t * 0.52, t * 0.40))
       + 0.30 * onoise(orot(p, 2.40) / 9.5 + vec2(-t * 0.80, -t * 0.60));
}
// 画质档位 0 (流畅): 每层少一个噪声 → 片元噪声采样数约减半
float swellL(vec2 p, float t) {
  return 0.60 * onoise(orot(p, 0.42) / 520.0 + vec2(t * 0.060, -t * 0.046))
       + 0.40 * onoise(orot(p, -0.85) / 190.0 + vec2(t * 0.17, t * 0.12));
}
float chopL(vec2 p, float t) {
  return 0.58 * onoise(orot(p, 0.90) / 43.0 + vec2(-t * 0.36, t * 0.28))
       + 0.42 * onoise(orot(p, -0.30) / 21.0 + vec2(t * 0.52, t * 0.40));
}
void main() {
  #include <logdepthbuf_fragment>
  vec3 d = normalize(vDir);
  float lat = asin(clamp(d.y, -1.0, 1.0));
  float lon = atan(d.x, d.z);
  vec2 uv = vec2(lon * 0.15915494 + 0.5, lat * 0.31830989 + 0.5);
  vec4 ct = texture2D(uCoast, uv);
  // M17: 内陆禁止海面穿出 —— 流送期间兜底粗瓦片/尚未建好的子瓦片偶尔露出缝隙时,
  // 原先球面上的海面会透过缝隙在内陆画出深蓝矩形条带。海岸贴图 G 通道 = 陆地占比,
  // 内陆直接丢弃海洋片元, 近岸带平滑淡出 (海岸线本身由地形高程与海面交界决定, 不受影响)。
  float landM = smoothstep(0.72, 0.97, ct.g);
  if (landM > 0.995) discard;
  float shore = ct.r;     // 1 = 近岸浅水 (0..30 km 渐变)
  float deepF = ct.b;     // 0..1 深度因子

  vec3 V = normalize(uCamPos - vWorld);
  float camDist = length(uCamPos - vWorld);
  // 球面切平面 (东, 北) 与经度压缩的米制坐标
  vec3 up = d;
  vec3 east = normalize(vec3(d.z, 0.0, -d.x) + vec3(1e-4, 0.0, 0.0));
  vec3 north = cross(d, east);
  vec2 p = vec2(lon * cos(lat), lat) * uR;
  float t = uTime;
  // 波面法线 (中心差分, 分尺度衰减): 近处保留细浪粼光, 远处只剩涌浪, 极远全平以免亚像素闪烁
  float wSwell = 1.0 - smoothstep(4000.0, 45000.0, camDist);
  float wChop = 1.0 - smoothstep(500.0, 7000.0, camDist);
  vec2 g = vec2(0.0);
  if (wSwell > 0.001) {
    float e1 = 12.0;
    float s0, sx, sy;
    if (uQ > 0.5) { s0 = swellH(p, t); sx = swellH(p + vec2(e1, 0.0), t); sy = swellH(p + vec2(0.0, e1), t); }
    else { s0 = swellL(p, t); sx = swellL(p + vec2(e1, 0.0), t); sy = swellL(p + vec2(0.0, e1), t); }
    g += (9.0 * wSwell / e1) * vec2(sx - s0, sy - s0);
  }
  if (wChop > 0.001) {
    float e2 = 1.3;
    float c0, cx, cy;
    if (uQ > 0.5) { c0 = chopH(p, t); cx = chopH(p + vec2(e2, 0.0), t); cy = chopH(p + vec2(0.0, e2), t); }
    else { c0 = chopL(p, t); cx = chopL(p + vec2(e2, 0.0), t); cy = chopL(p + vec2(0.0, e2), t); }
    g += (2.0 * wChop / e2) * vec2(cx - c0, cy - c0);
  }
  // 掠射角衰减: 视线贴海面时波面起伏在屏幕上被压缩成细密条纹 (摩尔纹), 压低法线扰动
  float graze = max(dot(up, V), 0.0);
  g *= 0.12 + 0.88 * smoothstep(0.03, 0.40, graze);
  vec3 N = normalize(up - (g.x * east + g.y * north));

  float ndv = max(dot(N, V), 0.0);
  // 基础水体色: 深海 → 近岸浅水 (近岸贴图驱动)
  vec3 deepC = uDeep * (0.55 + 0.45 * deepF);
  float shc = smoothstep(0.02, 0.95, shore);
  vec3 base = mix(deepC, uShallow, shc);
  // 昼夜: sunDot<0 为夜半球 (M5 全球视角有晨昏线) → 夜侧海面压到近黑深蓝
  float sunDot = dot(up, uSunDir);
  float dayF = smoothstep(-0.16, 0.26, sunDot);
  float sunUp = max(sunDot, 0.0);
  base *= mix(0.05, 0.42 + 0.58 * sunUp, dayF);
  // 菲涅尔天光反射 (反射射线仰角决定映出天顶深蓝还是地平线浅蓝, 朝太阳方位带暖辉) + 太阳高光
  float F = 0.02 + 0.98 * pow(1.0 - ndv, 5.0);
  vec3 R = reflect(-V, N);
  float rs = max(dot(R, uSunDir), 0.0);
  float spec = pow(rs, 380.0) * (0.28 + 0.80 * wChop);
  float glint = pow(rs, 52.0) * 0.11;   // M26: 太阳海面光带略强
  float big = pow(max(dot(reflect(-V, up), uSunDir), 0.0), 26.0) * 0.10 * wSwell;
  float ry = clamp(dot(R, up), 0.0, 1.0);
  vec3 skyRef = mix(uSky * 1.04, uZen, smoothstep(0.02, 0.55, ry));
  // M27 云倒影: 反射射线与中层云球 (R+2900) 求交 → 用与天穹完全相同的 env/密度场 → 海面映出天上的积云
  if (F > 0.02) {
    vec3 ro2 = normalize(vWorld) * uR;
    float Rc2 = uR + 2900.0;
    float b2 = dot(ro2, R);
    float c2 = dot(ro2, ro2) - Rc2 * Rc2;
    float d2 = b2 * b2 - c2;
    if (d2 > 0.0) {
      float t2 = -b2 + sqrt(d2);
      vec3 rn = normalize(ro2 + R * t2);
      float renv = odNoise(rn * uR * 0.000028 + vec3(2.1, 5.7, 1.3)) * 0.62
                 + odNoise(rn * uR * 0.000070 + vec3(9.2, 1.4, 7.8)) * 0.38;
      float rcov = smoothstep(0.40, 0.62, renv);
      if (rcov > 0.02) {
        vec3 rq = rn * uR * 0.00042 + vec3(uTime * 0.0009, 0.0, uTime * 0.0005);
        float rn1 = odNoise(rq) * 0.62 + odNoise(rq * 2.17 + 5.3) * 0.38;
        float rd = smoothstep(0.45, 0.68, rn1 * (0.60 + 0.40 * rcov) + rcov * 0.21) * rcov;
        skyRef = mix(skyRef, vec3(0.92, 0.935, 0.955) * mix(0.30, 1.0, dayF), clamp(rd * 1.15, 0.0, 0.92) * 0.80);
      }
    }
  }
  vec3 rh = normalize(vec3(R.x, 0.0, R.z) + vec3(1e-4, 0.0, 0.0));
  vec3 shd = normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(1e-4, 0.0, 0.0));
  skyRef += uSunCol * pow(max(dot(rh, shd), 0.0), 4.0) * (1.0 - smoothstep(0.0, 0.35, ry)) * 0.22 * dayF;
  vec3 col = mix(base, skyRef, clamp(F, 0.0, 1.0) * 0.78 * (0.22 + 0.78 * dayF));
  col += uSunCol * (spec * 1.7 + glint * (0.35 + 0.65 * wSwell) + big) * dayF;
  // 近岸浪花: 岸线贴图只能分辨数十公里级的岸线, 所以只在离地 4 km 以上出现;
  // 低空改由浅水色 + 波面高光表现。用宽缓阈值而不是窄带阈值:
  // 窄带在贴图双线性插值的菱形斜坡上会切出条纹/放射状亮斑 (小岛周围尤甚)。
  // 只在 25–90 km 的离地高度区间出现: 更低时贴图放大成糊斑, 更高时退化为整圈白边
  float foamAlt = smoothstep(25000.0, 55000.0, camDist) * (1.0 - smoothstep(90000.0, 200000.0, camDist));
  float foamD = 1.0 - smoothstep(12000.0, 70000.0, camDist);
  // 浪花噪声只在浪花高度带内采样 (低空/高空/太空大部分时候直接省掉 4 次值噪声)
  float fn = 0.5, fn2 = 0.6;
  if (foamAlt > 0.001) {
    fn = ofbm(p / 420.0 + vec2(t * 0.035, -t * 0.028));
    fn2 = onoise(p / 95.0 + vec2(-t * 0.11, t * 0.09));
  }
  float foamBase = smoothstep(0.70, 1.0, shore + (fn - 0.5) * 0.10 * foamD);
  float foam = foamBase * foamAlt * (0.52 + 0.48 * mix(0.60, smoothstep(0.30, 0.78, fn2), foamD));
  vec3 foamC = vec3(0.90, 0.94, 0.97) * (0.35 + 0.65 * (0.42 + 0.58 * sunUp)) * (0.75 + 0.5 * uSunCol);
  col = mix(col, foamC, clamp(foam * 0.62, 0.0, 0.80) * dayF);
  // M27 近场白浪 (浪尖破碎白帽): 只在 3 km 内出现, 成片风斑调制 + 破碎斑块
  {
    float nw = 1.0 - smoothstep(700.0, 3200.0, camDist);
    if (nw > 0.01) {
      vec2 bw = vec2(onoise(orot(p, 0.5) / 520.0 + vec2(t * 0.02, 0.0)), onoise(orot(p, -0.4) / 520.0 + 13.7));
      float gust = smoothstep(0.52, 0.72, bw.x);
      float crest = onoise(orot(p, 0.6) / 31.0 + vec2(t * 0.22, -t * 0.16)) * 0.58 + onoise(orot(p, -1.1) / 12.0 + vec2(-t * 0.38, t * 0.31)) * 0.42;
      float cap = smoothstep(0.66, 0.80, crest) * gust * nw * wChop;
      col = mix(col, vec3(0.91, 0.94, 0.97) * (0.45 + 0.55 * (0.35 + 0.65 * sunUp)), clamp(cap * 0.85, 0.0, 0.85) * dayF);
    }
  }

  float alpha = mix(uOpacity, 0.60, smoothstep(0.30, 0.92, shore));
  alpha = max(alpha, foam * 0.90);
  alpha *= (1.0 - landM);
  float fogF = smoothstep(uFogNear, uFogFar, camDist) * uFogK;
  col = mix(col, uFogCol, fogF);
  gl_FragColor = vec4(col, alpha);
  #include <colorspace_fragment>
}`;

/* ---------------- M2 地形片元细节 (注入 Lambert) ---------------- */
const TERRAIN_VERT_PARS = `
varying vec3 vTWPos;
varying vec3 vTWUp;
varying float vTWDist;
attribute float aBirth;     // M13: 瓦片构建时刻 (s), 用于新瓦片抖动淡入
attribute float aLift;      // M13b: 顶点被弦高抬升烘入位置的高程量 (m)
attribute vec2 aUv;         // M22a: 瓦片内 0..1 参数化 (细节烘焙贴图采样)
attribute float aAO;        // M26: 烘入曲率环境光遮蔽 (谷暗脊亮)
varying vec2 vTwUv;
varying float vTwBirth;
varying float vTwAO;
uniform float uPlanetR;
uniform float uLiftF;       // M13b: 弦高抬升保留系数 (低空 0 → 高空/轨道 1)
uniform float uLow;         // M23: 祖先兜底材质 (1) —— 只用于"子瓦片尚未补齐的象限"补洞 (不再几何下沉)
uniform float uCamR;        // M13o: 相机到地心距离 (保留 uniform, M23 起不再用于下沉)
`;
const TERRAIN_FRAG_PARS = `
varying vec3 vTWPos;
varying vec3 vTWUp;
varying float vTWDist;
varying float vTwBirth;
varying float vTwAO;
uniform float uLow;
uniform vec4 uMask;         // M23: 兜底瓦片四象限遮盖 [c00,c10,c01,c11] (1=该象限已有建成子瓦片 → 丢弃)
// M13: 新瓦片 4x4 Bayer 有序抖动淡入 (0 → 全透明, 1 → 全实心), 消除 LOD 切换时整块地形"啪"地跳出
float twBayer2(vec2 a) { a = floor(a); return fract(a.x * 0.5 + a.y * a.y * 0.75); }
float twBayer4(vec2 a) { return twBayer2(a * 0.5) * 0.25 + twBayer2(a); }
uniform float uQ;
uniform sampler2D uMapTex;
uniform float uMapOn;
uniform sampler2D uTexA;    // M22a: 烘焙细节噪声 [macro, midFbm, fineFbm, patchFbm]
uniform sampler2D uTexB;    // M22a: [mosaic m1, m2, parcel, rockFbm]
uniform float uTexOn;       // M22a: 主瓦片 1 → 贴图路径; 兜底材质 0 → 旧程序路径
varying vec2 vTwUv;
uniform float uPlanetR;
uniform vec3 uSunDirW;      // M6: 世界太阳方向 (夜半球灯火)
uniform sampler2D uCoastTex; // 海岸贴图 G 通道 = 陆地占比
uniform float uSkyCloud;     // M10: 低空积云开关 (与天穹共用, 驱动地面云影)
uniform float uTime;         // M10: 云层漂移时间
uniform vec3 uSkyZen;        // M13: 天顶色 (内陆水体反射)
uniform vec3 uSkyHor;        // M13: 地平天色 (内陆水体反射)
uniform vec3 uSunColT;       // M13: 太阳色 (内陆水体高光)
vec3 gTwEmit;                // M6: 夜半球灯火自发光 (在 fog 之前叠加到最终颜色)
float twHash(vec3 p) { p = fract(p * 0.3183099 + vec3(0.1, 0.2, 0.3)); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float twNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  float n000 = twHash(i), n100 = twHash(i + vec3(1.0, 0.0, 0.0)), n010 = twHash(i + vec3(0.0, 1.0, 0.0)), n110 = twHash(i + vec3(1.0, 1.0, 0.0));
  float n001 = twHash(i + vec3(0.0, 0.0, 1.0)), n101 = twHash(i + vec3(1.0, 0.0, 1.0)), n011 = twHash(i + vec3(0.0, 1.0, 1.0)), n111 = twHash(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
float twFbm(vec3 p) { return 0.55 * twNoise(p) + 0.30 * twNoise(p * 2.07 + 11.3) + 0.15 * twNoise(p * 4.11 + 5.7); }
// 与天穹积云 dNoise 逐位一致的哈希噪声 (地面云影与天空云团同一密度场)
float cdHash(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
float cdNoise(vec3 x) {
  vec3 i = floor(x), f = fract(x); f = f * f * (3.0 - 2.0 * f);
  float a = cdHash(i), b = cdHash(i + vec3(1.0, 0.0, 0.0)), c = cdHash(i + vec3(0.0, 1.0, 0.0)), d = cdHash(i + vec3(1.0, 1.0, 0.0));
  float e = cdHash(i + vec3(0.0, 0.0, 1.0)), g = cdHash(i + vec3(1.0, 0.0, 1.0)), h = cdHash(i + vec3(0.0, 1.0, 1.0)), k = cdHash(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(a, b, f.x), mix(c, d, f.x), f.y), mix(mix(e, g, f.x), mix(h, k, f.x), f.y), f.z);
}
// 林斑场 (M5): 6 个平面波叠加的解析噪声 (波长 1.4 km ~ 210 m); 与 forest.js 的 twForest 同一公式 →
// 三维树只长在 twForest 高的地方, 林下地面与树严格对齐 (float32 相位误差远小于林缘宽度)
float twForest(vec3 p) {
  float v = 0.5;
  v += 0.1395 * sin(dot(p, vec3( 0.0027837,  0.0021551,  0.0027837)) + 0.700);
  v += 0.1163 * sin(dot(p, vec3(-0.0046989,  0.0023164,  0.0040371)) + 2.100);
  v += 0.0930 * sin(dot(p, vec3( 0.0027433, -0.0074460,  0.0057805)) + 4.000);
  v += 0.0698 * sin(dot(p, vec3( 0.0121438,  0.0032188, -0.0074619)) + 1.200);
  v += 0.0465 * sin(dot(p, vec3(-0.0075637, -0.0126061,  0.0149173)) + 5.300);
  v += 0.0372 * sin(dot(p, vec3( 0.0164543, -0.0131635, -0.0212410)) + 3.300);
  return smoothstep(0.52, 0.60, v);
}
`;
const TERRAIN_COLOR_INJECT = `
{
  // M23: 兜底瓦片只绘制"还没有建成子瓦片"的象限 —— 已建成子瓦片覆盖的象限直接丢弃,
  // 避免粗瓦片插值面在谷地处盖住细瓦片.
  // (M23b 关键: 丢弃区内缩 margin 0.025, 让兜底瓦片越过分界线画一条重叠带, 填死竖缝)
  if (uLow > 0.5) {
    vec2 q = vTwUv * 2.0;
    vec2 cq = step(vec2(1.0), q);
    float hid = cq.x < 0.5 ? (cq.y < 0.5 ? uMask.x : uMask.z) : (cq.y < 0.5 ? uMask.y : uMask.w);
    vec2 fq = abs(fract(q) - 0.5);                 // 象限内 0..0.5
    if (hid > 0.5 && fq.x < 0.5 - 0.025 && fq.y < 0.5 - 0.025) discard;
  }
  // M26: 曲率环境光遮蔽 (顶点烘入) — 谷地/沟壑变暗、山脊提亮, 给地形体积感
  diffuseColor.rgb *= vTwAO;
  // 世界锚定细节: 全部以星球坐标 vTWPos 为输入, 与几何严格绑定 (不随相机漂移)
  float twDist = vTWDist;
  float twCamAlt = length(cameraPosition) - uPlanetR;
  float twMapF = smoothstep(250000.0, 1000000.0, twCamAlt) * uMapOn;
  gTwEmit = vec3(0.0);
  if (twMapF > 0.001) {
    vec3 upM = normalize(vTWPos);
    vec2 uvM = vec2(atan(upM.x, upM.z) * 0.15915494 + 0.5, asin(clamp(upM.y, -1.0, 1.0)) * 0.31830989 + 0.5);
    vec3 mc = texture2D(uMapTex, uvM).rgb;
    // M6 底图锐化: 轨道拉近 (相机 < 3,000 km) 时对底图做 1 texel 反锐化掩模, 抵消双线性放大发糊
    if (twCamAlt < 3000000.0) {
      vec2 tx = vec2(1.0 / 6144.0, 1.0 / 3072.0);
      vec3 mb = texture2D(uMapTex, uvM + vec2(tx.x, 0.0)).rgb + texture2D(uMapTex, uvM - vec2(tx.x, 0.0)).rgb
              + texture2D(uMapTex, uvM + vec2(0.0, tx.y)).rgb + texture2D(uMapTex, uvM - vec2(0.0, tx.y)).rgb;
      float sharp = 1.0 - smoothstep(1200000.0, 3000000.0, twCamAlt);
      mc = clamp(mc + (mc - mb * 0.25) * (0.85 * sharp), 0.0, 1.0);
    }
    diffuseColor.rgb = mix(diffuseColor.rgb, mc, twMapF);
    // M6 夜半球灯火: 轨道视距下在暗面点亮城镇聚落 (3D 方向噪声 → 无经度接缝; 温带/沿海陆地更密)
    float sunUp = dot(upM, uSunDirW);
    float nightF = (1.0 - smoothstep(-0.24, 0.03, sunUp)) * smoothstep(120000.0, 500000.0, twCamAlt);
    if (nightF > 0.002) {
      float lf = texture2D(uCoastTex, uvM).g;
      float pop = twNoise(upM * 44.0) * 0.62 + twNoise(upM * 112.0 + 3.1) * 0.38;
      pop = smoothstep(0.53, 0.78, pop) * smoothstep(0.25, 0.72, lf);
      float pts = pow(twNoise(upM * 2400.0), 7.0) * 2.8 + pow(twNoise(upM * 4800.0 + 5.0), 9.0) * 3.2;
      vec3 lc = mix(vec3(1.0, 0.60, 0.26), vec3(1.0, 0.86, 0.58), twNoise(upM * 260.0));
      gTwEmit += lc * (pop * (0.035 + pts)) * nightF * 1.55;
    }
  }
  // M13 内陆水体 (河流/湖泊): 顶点色为青蓝色 → 按色相判定水体掩码 (软边: 顶点色插值本身就是渐变)
  float twWat = 0.0;
  float wb0 = diffuseColor.b;
  {
    float wb = diffuseColor.b;
    twWat = smoothstep(1.10, 1.80, wb / max(diffuseColor.r, 0.02)) * smoothstep(0.88, 1.08, wb / max(diffuseColor.g, 0.02)) * (1.0 - smoothstep(0.50, 0.72, wb));
  }
  // M40 反照率重映射: 群系基色原本按"顶点色直出"调校 (sRGB 直写, 偏暗偏饱和), 进入线性光照+ACES 后雨林/森林
  // 只剩 0.02~0.1 线性反照率 → 地面像墨绿地毯. 幂次抬升暗部 (等效 sRGB 0.72 反伽马) 到真实植被反照率区间,
  // 同时把饱和度往实物靠 (略向亮度收敛). 只作用于陆地着色; 水体掩码 twWat 已在此之前按原始色相判定.
  {
    diffuseColor.rgb = pow(max(diffuseColor.rgb, vec3(0.0)), vec3(0.85));
    float dl0 = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
    diffuseColor.rgb = mix(vec3(dl0), diffuseColor.rgb, 0.94);
  }
  float attN = 1.0 - smoothstep(1200.0, 9000.0, twDist);
  float attF = 1.0 - smoothstep(250.0, 2200.0, twDist);
  float attM = 1.0 - smoothstep(70.0, 820.0, twDist);
  vec4 tA = texture2D(uTexA, vTwUv);
  vec4 tB = texture2D(uTexB, vTwUv);
#ifdef TW_TEX
  float macro = tA.r;
  float mid = tA.g;
  float fine = (uQ > 0.5 ? tA.b : 0.5);
  float micro = 0.5;
  if (uQ > 0.5 && attM > 0.004) micro = twNoise(vTWPos * 0.23) * 0.60 + twNoise(vTWPos * 0.61 + 2.3) * 0.40;
  float patchN = tA.a;
#else
  float macro = twNoise(vTWPos * 0.00085);
  float mid = twFbm(vTWPos * 0.0075);
  float fine = (uQ > 0.5 ? twFbm(vTWPos * 0.045) : 0.5);
  float micro = uQ > 0.5 ? twNoise(vTWPos * 0.23) : 0.5;
  float patchN = twFbm(vTWPos * 0.0026 + 3.7);
#endif
  // 植被成片: 绿色调地表判定
  float veg = smoothstep(0.005, 0.065, diffuseColor.g - diffuseColor.r);
  float wood = twForest(vTWPos);
  // 林缘: 小振幅噪声扰动; M13g: 中远距林斑形状改由大尺度平滑噪声决定 (避免 10 km 高空棋盘格感)
  float woodEdge = wood;
  if (twDist < 8000.0) {
    float woodNear = wood + (twFbm(vTWPos * 0.0062) - 0.5) * 0.42;
    if (twDist > 2500.0) {
      float woodFar = twNoise(vTWPos * 0.00090 + 2.2) * 0.62 + twNoise(vTWPos * 0.00037 + 5.1) * 0.38;
      woodEdge = mix(woodFar + 0.06, woodNear, 1.0 - smoothstep(2500.0, 8000.0, twDist));
    } else woodEdge = woodNear;
  } else {
    woodEdge = twNoise(vTWPos * 0.00090 + 2.2) * 0.62 + twNoise(vTWPos * 0.00037 + 5.1) * 0.38 + 0.06;
  }
  float woodC = smoothstep(0.30, 0.82, woodEdge);
  float vegOn = veg * (1.0 - twMapF);
  // 林冠颗粒 (12 m / 4.3 m 波长): 只在 2.4 km 内求值; 临街距离淡出防闪烁
  float attCan = 1.0 - smoothstep(700.0, 2400.0, twDist);
  float canopy = 0.5;
  if (attCan > 0.004) canopy = twNoise(vTWPos * 0.085) * 0.55 + twNoise(vTWPos * 0.23 + 3.1) * 0.45;
  float canopyMix = mix(0.5, canopy, attCan * 0.9 + attF * 0.1 * attCan);
  // M40 森林色: 林斑只作"略深的林下色", 不再是整片压暗的墨绿块; 林相随低频噪声在常绿/暖秋之间变化
  float sp1 = twNoise(vTWPos * 0.0011 + 4.3) * 0.6 + twNoise(vTWPos * 0.00045 + 1.9) * 0.4;
  vec3 forestTint = mix(vec3(0.86, 0.94, 0.80), vec3(0.98, 0.92, 0.76), smoothstep(0.50, 0.80, sp1));
  // M40 中距林冠团簇 (30 m / 13 m 波长): 1~6 km 外林区不再是平涂绿毯, 而是明暗成团的树冠簇 (远看像林冠起伏)
  float attCanM = 1.0 - smoothstep(2600.0, 7200.0, twDist);
  float canMid = 0.5;
  if (attCanM > 0.02) canMid = twNoise(vTWPos * 0.032 + 1.3) * 0.58 + twNoise(vTWPos * 0.078 + 4.7) * 0.42;
  vec3 forestCol = diffuseColor.rgb * forestTint * (0.80 + 0.40 * canopyMix) * (1.0 + (canMid - 0.5) * 0.62 * attCanM);
  forestCol = mix(forestCol, forestCol * vec3(1.12, 1.03, 0.80), smoothstep(0.35, 0.75, macro) * 0.40);
  diffuseColor.rgb = mix(diffuseColor.rgb, forestCol, woodC * vegOn * 0.55);
  // 草地/草甸色相变化: 暖黄绿(向阳干草) ↔ 冷深绿(湿润草甸) 成片交替 — M40 加强色差与覆盖范围
  float patchM = patchN + (mid - 0.5) * 0.34;
  float warmP = clamp((patchM - 0.44) * 1.7, 0.0, 0.50);
  float coolP = clamp((0.46 - patchM) * 1.7, 0.0, 0.46);
  float openF = veg * attN * (1.0 - woodC * 0.50) * (1.0 - smoothstep(5000.0, 10500.0, twDist));
  // M41 草甸生态拼布: 把连续渐变量化成 3 类植被色调 (湿绿草甸 / 干金草坡 / 灰绿灌草), 用 mid 噪声打碎边界 → 自然斑块而非平滑渐变
  {
    float pz = patchN * 0.62 + macro * 0.38 + (mid - 0.5) * 0.34;
    float dry = smoothstep(0.55, 0.68, pz);
    float sage = smoothstep(0.43, 0.31, pz);
    float baseK = openF * (1.0 - woodC * 0.75);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.22, 1.08, 0.76), dry * baseK * 0.62);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.88, 0.97, 0.92), sage * baseK * 0.55);
  }
  diffuseColor.rgb *= mix(vec3(1.0), vec3(1.14, 1.06, 0.82), warmP * openF);
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.88, 0.98, 0.90), coolP * openF);
  // 细节明暗 + 冷暖微偏 (多尺度叠加: 中景靠 mid/fine, 近景叠加 micro + 草簇颗粒)
  // M40: mid 淡出距离 3.5→6.5 km (133 m 波长在 6 km 仍有 ~12 px), 对比提高 → 2~6 km 地表不再平涂
  float attC = 1.0 - smoothstep(80.0, 520.0, twDist);
  float clump = 0.5;
  if (uQ > 0.5 && attC > 0.004) clump = twNoise(vTWPos * 0.16) * 0.6 + twNoise(vTWPos * 0.42 + 2.7) * 0.4;
  float attMid = 1.0 - smoothstep(1800.0, 6500.0, twDist);
  // M41 近地草纹 (~1.2 m 细弧纹, 260 m 内): 打破 micro 的奶油团块, 贴近地面有草皮质感
  float streak = 0.5;
  float attS = 1.0 - smoothstep(40.0, 280.0, twDist);
  if (attS > 0.004) streak = twNoise(vTWPos * vec3(0.92, 0.14, 0.92) + 4.1) * 0.62 + twNoise(vTWPos * vec3(2.35, 0.30, 2.35) + 1.7) * 0.38;
  float detail = (mid - 0.5) * 0.92 * attMid + (fine - 0.5) * 0.78 * attF + (micro - 0.5) * 0.86 * attM + (clump - 0.5) * 0.62 * attC + (streak - 0.5) * 0.70 * attS;
  diffuseColor.rgb *= 1.0 + detail * (0.44 + 0.56 * attN) + (macro - 0.5) * 0.18 + (canMid - 0.5) * 0.34 * attCanM * (1.0 - woodC * 0.3);
  // 中远景地表拼块 (草甸 / 灌丛 / 裸土 / 田块): 大尺度明暗 + 冷暖成片交替
  float farK = smoothstep(120.0, 700.0, twDist) * veg * (1.0 - twWat) * (1.0 - woodC * 0.45) * (1.0 - smoothstep(0.50, 0.80, min(diffuseColor.r, diffuseColor.g)) * 0.35);
  float m1 = twNoise(vTWPos * 0.00062 + 7.1);
  float m2 = twNoise(vTWPos * 0.00031 + 2.3);
  float mm = m1 * 0.60 + m2 * 0.40;
  {
    float parcel = 0.5;
    if (twDist < 3100.0) {
#ifdef TW_TEX
      parcel = tB.b;
#else
      parcel = twNoise(vTWPos * 0.0042 + 1.9);
#endif
    }
    diffuseColor.rgb *= 1.0 + farK * ((parcel - 0.5) * 0.24 * (1.0 - smoothstep(700.0, 3000.0, twDist)) + (mm - 0.5) * 0.46);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.88, 0.95, 0.88), farK * clamp((mm - 0.50) * 3.0, 0.0, 1.0) * 0.46);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.10, 1.04, 0.86), farK * clamp((0.44 - mm) * 3.0, 0.0, 1.0) * 0.46);
  }
  // M40 田畴 (重做): 旧版每块田一圈深色树篱 + 亮色土路 → 中空俯视是一片"龟裂六边形网"(塑料感极重).
  // 真实航拍的农田是"成片同色作物 + 极淡田界": 作物色由低频"作物带"主导 (区域成片同色), 田块只做细微差异;
  // 田界只压暗 12% 不画深线, 不画土路 (乡道由 roadoverlay 折线表达). 整片权重 0.62, 5→11 km 淡出.
  if (uQ > 0.5 && farK > 0.02 && twDist < 12000.0) {
    float lonF = atan(vTWPos.x, vTWPos.z);
    float latF = asin(clamp(vTWPos.y / max(length(vTWPos), 1.0), -1.0, 1.0));
    vec2 fuv = vec2(lonF * cos(latF), latF) * uPlanetR / 185.0;
    // 域扰动 (~30 m) 让田界自然弯曲
    fuv += (vec2(twNoise(vTWPos * 0.0016 + 1.7), twNoise(vTWPos * 0.0016 + 9.3)) - 0.5) * 0.30;
    fuv = mat2(0.86, -0.50, 0.50, 0.86) * fuv;
    vec2 ip = floor(fuv), fp = fract(fuv);
    float d1 = 9.0, d2 = 9.0; vec2 cid = ip;
    for (int fj = -1; fj <= 1; fj++) {
      for (int fi = -1; fi <= 1; fi++) {
        vec2 g = vec2(float(fi), float(fj));
        vec2 o = vec2(twHash(vec3(ip + g, 1.7)), twHash(vec3(ip + g, 5.3)));
        vec2 r = g + o - fp;
        float dd = dot(r, r);
        if (dd < d1) { d2 = d1; d1 = dd; cid = ip + g; } else if (dd < d2) { d2 = dd; }
      }
    }
    float edge = sqrt(d2) - sqrt(d1);
    // 作物带: 低频区域 (≈1.6 / 3.6 km) 决定作物主色, 田块哈希只做 ±0.3 的微调 → 大片同色田野 + 少数插花田
    float zone = m1 * 0.62 + m2 * 0.38;
    float tone = fract(zone * 1.25 + twHash(vec3(cid, 9.1)) * 0.45);
    vec3 fc = vec3(1.0);
    if (tone < 0.20) fc = vec3(0.88, 0.97, 0.78);        // 鲜牧草
    else if (tone < 0.42) fc = vec3(0.76, 0.86, 0.70);   // 深绿牧地
    else if (tone < 0.66) fc = vec3(1.07, 1.00, 0.78);   // 成熟麦黄
    else if (tone < 0.82) fc = vec3(0.98, 0.90, 0.74);   // 休耕浅褐
    else fc = vec3(0.82, 0.90, 0.74);                     // 草甸
    float fieldK = farK * smoothstep(0.42, 0.60, mm) * (1.0 - smoothstep(4500.0, 11000.0, twDist)) * (1.0 - woodC * 0.95) * (1.0 - smoothstep(1500.0, 3600.0, twCamAlt));
    // 田内作物行/纹理: 沿地块方向的细微明暗条纹 (近中景可见, 给田野"耕作感"而非平色块)
    float rows = twNoise(vTWPos * vec3(0.055, 0.020, 0.055)) - 0.5;
    fc *= 1.0 + rows * 0.10 * (1.0 - smoothstep(900.0, 2600.0, twDist));
    diffuseColor.rgb *= mix(vec3(1.0), fc, fieldK * 0.66);
    // 田界: 极淡的色差 & 轻微压暗 (不做深线)
    float hedge = 1.0 - smoothstep(0.012, 0.040, edge);
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.84, 0.89, 0.80), hedge * fieldK * 0.55);
  }
  // M28: 干旱地表细节 (沙漠/戈壁/沙滩/裸岩): 大尺度色斑 + 沙纹脊线 + 稀疏灌丛/砾石点斑 + 低海拔湿沙带
  {
    float aridK = (1.0 - veg) * (1.0 - twWat) * (1.0 - woodC) * (1.0 - twMapF) * (1.0 - smoothstep(0.55, 0.80, min(diffuseColor.r, diffuseColor.g)));
    if (aridK > 0.02) {
      float tone = twNoise(vTWPos * 0.0011 + 2.7) * 0.6 + twNoise(vTWPos * 0.0037 + 6.1) * 0.4;
      diffuseColor.rgb *= 1.0 + (tone - 0.5) * 0.34 * aridK;
      float nearW = 1.0 - smoothstep(1600.0, 5200.0, twDist);
      if (nearW > 0.02) {
        // 沙纹/风蚀脊: 各向异性世界噪声取脊线 (跨瓦片连续, LOD 不变), 远处淡出防走样
        float dn = twNoise(vTWPos * vec3(0.030, 0.007, 0.022) + 1.7);
        float ridge = 1.0 - smoothstep(0.0, 0.20, abs(dn - 0.5));
        diffuseColor.rgb *= 1.0 + (ridge - 0.28) * 0.22 * nearW * aridK;
        // 稀疏灌丛/砾石点斑 (深橄榄小丛)
        float sc = twNoise(vTWPos * 0.055) * 0.55 + twNoise(vTWPos * 0.19 + 3.7) * 0.45;
        float scrub = smoothstep(0.70, 0.86, sc) * (1.0 - smoothstep(650.0, 2500.0, twDist));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.055, 0.062, 0.030), scrub * aridK * 0.55);
      }
      // 低海拔近水湿沙带 (海滩/湖岸更暗更润)
      float altLoc = length(vTWPos) - uPlanetR;
      float wetK = (1.0 - smoothstep(0.5, 2.8, altLoc)) * aridK;
      diffuseColor.rgb *= mix(vec3(1.0), vec3(0.70, 0.73, 0.74), wetK * 0.6);
    }
  }
  diffuseColor.rgb *= mix(vec3(1.0), vec3(1.045, 1.0, 0.93), (macro - 0.5) * 0.30 + 0.15);
  // M40: 曝光略抬 (0.90→0.96): 写实调色偏暗, 抬回后草地/森林的层次与色相变化才看得出来
  diffuseColor.rgb *= 1.0;
  // 高海拔雪面细微起伏
  float snow = smoothstep(0.50, 0.80, min(diffuseColor.r, diffuseColor.g));
  diffuseColor.rgb *= 1.0 + snow * (mid - 0.5) * 0.10;
  // M27 云影: 与新天穹云层同一密度场 (天气包络 + 中层云团 n1), 地面云斑与天上积云对齐
  if (uSkyCloud > 0.01 && twMapF < 0.5) {
    vec3 pn = normalize(vTWPos);
    float cenv = cdNoise(pn * uPlanetR * 0.000028 + vec3(2.1, 5.7, 1.3)) * 0.62
               + cdNoise(pn * uPlanetR * 0.000070 + vec3(9.2, 1.4, 7.8)) * 0.38;
    float ccov = smoothstep(0.40, 0.62, cenv);
    if (ccov > 0.01) {
      vec3 qc = pn * uPlanetR * 0.00042 + vec3(uTime * 0.0009, 0.0, uTime * 0.0005);
      float cn1 = cdNoise(qc) * 0.62 + cdNoise(qc * 2.17 + 5.3) * 0.38;
      if (uQ > 0.5 && twDist < 6000.0) cn1 = cn1 * 0.78 + cdNoise(qc * 4.1 + 1.7) * 0.22 * (1.0 - smoothstep(2500.0, 6000.0, twDist));
      float csh = smoothstep(0.445, 0.67, cn1 * (0.60 + 0.40 * ccov) + ccov * 0.21) * ccov;
      float cfade = smoothstep(250.0, 900.0, twCamAlt);
      diffuseColor.rgb *= 1.0 - csh * 0.36 * uSkyCloud * cfade;
    }
  }
  // M13 内陆水体着色: 菲涅尔天空反射 + 深水底色 + 细波法线 + 太阳高光
  float twWatK = twWat * (1.0 - twMapF) * (1.0 - smoothstep(9000.0, 24000.0, twDist));
  if (twWatK > 0.001) {
    vec3 upW2 = normalize(vTWUp);
    vec3 vW = normalize(vTWPos - cameraPosition);
    float ripS = 0.06 + 0.10 * (1.0 - attF);
    float r1 = twNoise(vTWPos * 0.42 + vec3(uTime * 0.35, 0.0, uTime * 0.22)) - 0.5;
    float r2 = twNoise(vTWPos * 1.15 - vec3(uTime * 0.5, 0.0, uTime * 0.31)) - 0.5;
    vec3 wn = normalize(upW2 + vec3(r1, 0.0, r2) * ripS);
    float cosV = clamp(dot(-vW, wn), 0.0, 1.0);
    float fres = pow(1.0 - cosV, 4.0);
    vec3 rdir = reflect(-vW, wn);
    float ry = clamp(dot(rdir, upW2), 0.0, 1.0);
    vec3 refl = mix(uSkyHor, uSkyZen, pow(ry, 0.55));
    // M33 天空之镜: 反射射线与中层云板 (R+2900) 求交 → 与水面上方同一 env/密度场
    if (uSkyCloud > 0.01) {
      vec3 rdirS = reflect(-vW, upW2);
      vec3 up0 = normalize(vTWPos);
      vec3 rn = normalize(up0 + rdirS * (2900.0 / uPlanetR));
      float renv = cdNoise(rn * uPlanetR * 0.000028 + vec3(2.1, 5.7, 1.3)) * 0.62
                 + cdNoise(rn * uPlanetR * 0.000070 + vec3(9.2, 1.4, 7.8)) * 0.38;
      float rcov = smoothstep(0.40, 0.62, renv);
      if (rcov > 0.02) {
        vec3 rq = rn * uPlanetR * 0.00015 + vec3(uTime * 0.00035, 0.0, uTime * 0.0002);
        float rn1 = cdNoise(rq) * 0.82 + cdNoise(rq * 2.1 + 5.3) * 0.18;
        float rd = smoothstep(0.42, 0.76, rn1 * (0.55 + 0.45 * rcov) + rcov * 0.30) * rcov;
        refl = mix(refl, vec3(0.92, 0.935, 0.955), clamp(rd * 1.10, 0.0, 0.90) * 0.58);
      }
    }
    vec3 body = mix(vec3(0.040, 0.098, 0.105), vec3(0.014, 0.040, 0.058), clamp((wb0 - 0.22) * 3.2, 0.0, 1.0));
    // M31 彩色矿泉/热池: 顶点色是"极纯蓝绿"(r/b<<1) 时保留矿物色, 只叠天空反射 + 微光
    float mineral = (1.0 - smoothstep(0.020, 0.060, diffuseColor.r / max(diffuseColor.b, 1e-4))) * smoothstep(0.14, 0.40, diffuseColor.b);
    vec3 bodyC = mix(body, diffuseColor.rgb * 1.45, mineral);
    vec3 wc = mix(bodyC, refl, clamp(0.26 + 0.66 * fres, 0.0, 0.94) * (1.0 - 0.58 * mineral));
    wc += vec3(0.02, 0.05, 0.06) * mineral * (1.0 - attF * 0.5);
    float glint = pow(max(dot(rdir, normalize(uSunDirW)), 0.0), 220.0);
    wc += uSunColT * glint * 1.1 * (1.0 - attM * 0.4);
    diffuseColor.rgb = mix(diffuseColor.rgb, wc, twWatK);
  }
  // 轻微整体去饱和 (向亮度收敛 14%): 让草地绿不刺眼, 更接近航拍实景
  float dl = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  diffuseColor.rgb = mix(vec3(dl), diffuseColor.rgb, 0.93);
}
`;;
const TERRAIN_NORMAL_INJECT = `
{
  // 片元级陡坡岩色: 逐像素斜坡判定 (消除顶点级岩色锯齿), 噪声扰动坡面边界
  // 注意: 此处 normal 是视图空间法线, vTWUp 是世界空间径向 → 必须先把径向转到视图空间再点乘,
  // 否则两者空间不一致, 平地也会被判成陡坡而整片涂成灰岩色 (M13 修复)
  vec3 upW = normalize(vTWUp);
  vec3 upV = normalize((viewMatrix * vec4(upW, 0.0)).xyz);
  float slopeG = 1.0 - clamp(dot(normal, upV), 0.0, 1.0);
  // M22a/M23: rockN 走烘焙贴图 (texB.a) —— 编译期分支, 不再 mix 程序噪声
  float rockN = 0.5;
  if (uQ > 0.5) {
#ifdef TW_TEX
    rockN = texture2D(uTexB, vTwUv).a;
#else
    rockN = twFbm(vTWPos * 0.0045 + 2.3);
#endif
  }
  float rockFar = 1.0 - smoothstep(12000.0, 60000.0, vTWDist);
  float rk = smoothstep(0.15, 0.46, slopeG + (rockN - 0.5) * 0.10 * rockFar);
  float snowMask = smoothstep(0.50, 0.80, min(diffuseColor.r, diffuseColor.g));
  float snowSteep = smoothstep(0.24, 0.42, slopeG);
  rk *= (1.0 - snowMask * (1.0 - snowSteep) * 0.85);   // M31: 平缓雪面不露岩; 陡雪崖露岩壁 (挂不住雪)
  // 岩层条带: 按海拔切出明暗层理 (水平层状), 叠加细颗粒
  float strata = twNoise(vTWPos * vec3(0.0016, 0.011, 0.0016) + 4.7);
  float rd = 0.62 + 0.44 * strata + 0.34 * mix(0.5, uQ > 1.5 ? twNoise(vTWPos * 0.02 + 7.7) : 0.5, rockFar);
  vec3 rockC = vec3(0.235, 0.220, 0.200) * rd;   // M25: 暖灰岩 (旧 0.15 近黑)
  // M41 岩性分带: 大尺度暖赭↔冷灰交替 + 高海拔更冷峻 → 山体不再通体一个灰
  {
    float rockMac = twNoise(vTWPos * 0.00042 + 5.1) * 0.62 + twNoise(vTWPos * 0.00125 + 2.7) * 38.0 * 0.01;
    rockC *= mix(vec3(0.94, 0.87, 0.78), vec3(1.10, 1.05, 1.00), rockMac);
    rockC *= mix(vec3(1.08, 1.01, 0.92), vec3(0.92, 0.96, 1.04), smoothstep(900.0, 2800.0, length(vTWPos) - uPlanetR));
  }
  // ---- M30 岩壁材质层 (陡坡 rk>0 生效): 中频层理 + 竖裂隙 + 斑驳明暗 + 苔/灌丛镶嵌 ----
  // 仅陡壁/wonder 壁面走这段 (平地 rk≈0, warp 整块跳过); 3.2 km 内完整, 7.5 km 外退回大尺度岩色
  if (rk > 0.02) {
    float rkFade = 1.0 - smoothstep(3200.0, 7500.0, vTWDist);
    float rkN = 1.0 - smoothstep(650.0, 3200.0, vTWDist);
    float altR = length(vTWPos) - uPlanetR;
    float wav = (twNoise(vTWPos * 0.0042 + 1.3) - 0.5) * 16.0;          // 层面波状起伏 (±8 m)
    float ty = altR + wav;
    // 中频层理 (≈80 m / ≈26 m 波长, 竖向频率高于水平 → 水平层带)
    float lay1 = twNoise(vec3(vTWPos.x * 0.011, ty * 0.075, vTWPos.z * 0.011) + vec3(4.7, 0.0, 2.1));
    float lay2 = twNoise(vec3(vTWPos.x * 0.033, ty * 0.24, vTWPos.z * 0.033) + vec3(1.9, 0.0, 7.3));
    float strata2 = 0.68 * lay1 + 0.32 * lay2;
    // 竖裂隙 (水平高频、竖向低频噪声取脊线 → 竖条暗缝); 近距再叠一层细裂
    float cN = twNoise(vTWPos * vec3(0.085, 0.013, 0.085) + 3.1);
    float crack = (1.0 - smoothstep(0.0, 0.050, abs(cN - 0.5))) * rkFade;
    float crack2 = 0.0;
    if (rkN > 0.02) {
      float cc = twNoise(vTWPos * vec3(0.27, 0.035, 0.27) + 6.3);
      crack2 = (1.0 - smoothstep(0.0, 0.048, abs(cc - 0.5))) * rkN;
    }
    // 斑驳明暗 (≈40 m / ≈11 m 块)
    float pat = twNoise(vTWPos * 0.024 + 8.1) * 0.6 + twNoise(vTWPos * 0.088 + 2.4) * 0.4;
    vec3 rc = vec3(0.255, 0.232, 0.205);
    rc *= 0.76 + 0.34 * strata2 + 0.30 * (pat - 0.5);
    rc = mix(rc, rc * vec3(1.12, 1.03, 0.86), smoothstep(0.50, 0.78, lay1) * 0.55);   // 铁染暖层
    rc *= 1.0 - crack * 0.46 - crack2 * 0.30;
    // 苔/灌丛镶嵌: 岩壁上非最陡处挂绿 (噪声斑块), 干湿由 pat 决定
    float mossN = twNoise(vTWPos * 0.042 + 5.5) * 0.62 + twNoise(vTWPos * 0.16 + 1.2) * 0.38;
    float mossK = smoothstep(0.54, 0.72, mossN) * (1.0 - smoothstep(0.72, 0.96, rk)) * (0.38 + 0.42 * (1.0 - rk)) * rkFade;
    vec3 mossC = mix(vec3(0.052, 0.088, 0.030), vec3(0.155, 0.150, 0.064), smoothstep(0.45, 0.80, pat));
    rc = mix(rc, mossC * (0.85 + 0.35 * pat), mossK * 0.80);
    // 近距微颗粒 (≈1.8 m 岩屑)
    if (rkN > 0.02) rc *= 1.0 + (twNoise(vTWPos * 0.55 + 3.7) - 0.5) * 0.24 * rkN;
    // M41 中远距岩面侵蚀纹 (竖沟 ~35 m / 层阶 ~100 m): 4→15 km 渐变保留, 5~10 km 外的崖壁也有沟壑明暗
    {
      float rkM = 1.0 - smoothstep(3500.0, 15000.0, vTWDist) * 0.80;
      if (rkM > 0.02) {
        float g1 = twNoise(vTWPos * vec3(0.028, 0.006, 0.028) + 2.7);
        float g2 = twNoise(vec3(vTWPos.x * 0.010, ty * 0.060, vTWPos.z * 0.010) + 6.1);
        float cragM = (1.0 - smoothstep(0.0, 0.17, abs(g1 - 0.5))) * 0.60 + (g2 - 0.5) * 0.60;
        rc *= 1.0 + cragM * 0.46 * rkM;
      }
    }
    rockC = mix(rockC, rc, clamp(rkFade + 0.12, 0.0, 1.0));
  }
  // M28: 坡地等高线梯田 — 植被缓坡沿海拔等高线切台阶: 台面按级微差色、田埂/陡坎压暗 (只近中景可见)
  {
    float altM = length(vTWPos) - uPlanetR;
    float vegT = smoothstep(0.005, 0.065, diffuseColor.g - diffuseColor.r);
    float slopeT = smoothstep(0.085, 0.17, slopeG) * (1.0 - smoothstep(0.36, 0.52, slopeG));
    float terrK = slopeT * vegT * (1.0 - snowMask) * (1.0 - smoothstep(3600.0, 7500.0, vTWDist)) * (1.0 - rk * 0.8);
    if (terrK > 0.02) {
      float hn = altM / 11.0;
      float fr = fract(hn);
      float face = smoothstep(0.0, 0.06, fr) * (1.0 - smoothstep(0.90, 1.0, fr));
      float riser = 1.0 - face;
      float bandT = 0.93 + 0.13 * fract(sin(floor(hn) * 12.9898) * 43758.5453);
      diffuseColor.rgb *= mix(1.0, bandT, terrK);
      diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.70, 0.77, 0.62), riser * terrK * 0.88);
    }
  }
  diffuseColor.rgb = mix(diffuseColor.rgb, rockC, rk * (0.74 + 0.13 * (1.0 - smoothstep(3200.0, 7500.0, vTWDist))));
  // M31 雪山细节: 雪面沟影 (蓝灰, 顺坡向) + 雪脊提亮 — 只在雪面且未露岩处
  if (snowMask > 0.02 && vTWDist < 9000.0) {
    float gl = twNoise(vTWPos * vec3(0.026, 0.009, 0.026) + 2.2);
    float snFade = (1.0 - rk) * snowMask;
    float gully = smoothstep(0.44, 0.60, gl) * snFade * (1.0 - smoothstep(3500.0, 9000.0, vTWDist));
    float crest = smoothstep(0.56, 0.42, gl) * snFade * (1.0 - smoothstep(3500.0, 9000.0, vTWDist));
    diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.68, 0.77, 0.94), gully * 0.85);
    diffuseColor.rgb *= 1.0 + crest * 0.18;
  }
  // 近景微法线: 草皮/岩面细小起伏 (世界空间噪声梯度 → 视图空间扰动), 让贴地表面有颗粒光影而非平涂
  // M23: 淡出距离 2600→1100 m: 4.5 m 波长法线在 1 km 外已小于 2 像素, 再远只剩高频噪点闪烁 (移动时地面"沙沙")
  float bumpFade = (1.0 - smoothstep(260.0, 1100.0, vTWDist)) * (1.0 - rk)
                  + (1.0 - smoothstep(520.0, 2000.0, vTWDist)) * rk;
  if (bumpFade > 0.01) {
    float bs = mix(0.22, 0.075, rk);                     // 岩壁: ≈13 m 岩面凹凸; 草地: ≈4.5 m 草皮
    float b0 = twNoise(vTWPos * bs) + 0.5 * twNoise(vTWPos * bs * 2.7 + 1.3);
    float bx = twNoise((vTWPos + vec3(0.9, 0.0, 0.0)) * bs) + 0.5 * twNoise((vTWPos + vec3(0.9, 0.0, 0.0)) * bs * 2.7 + 1.3);
    float bz = twNoise((vTWPos + vec3(0.0, 0.0, 0.9)) * bs) + 0.5 * twNoise((vTWPos + vec3(0.0, 0.0, 0.9)) * bs * 2.7 + 1.3);
    vec3 vp = (viewMatrix * vec4(b0 - bx, 0.0, b0 - bz, 0.0)).xyz;
    normal = normalize(normal + vp * (bumpFade * (0.34 + 0.36 * rk) * (uQ > 0.5 ? 1.0 : 0.5)));
  }
}
`;

export class PlanetView {
  constructor(world, scene, opts = {}) {
    this.world = world;
    this.R = world.radiusKm * 1000;
    this.scene = scene;
    this.group = new THREE.Group();
    this.group.name = 'planet-view';
    scene.add(this.group);

    this.seg = opts.seg || 28;
    this.pxPerVertex = opts.pxPerVertex || 8.6;
    this.maxLevel = opts.maxLevel || 16;
    this.buildBudgetMs = opts.budgetMs != null ? opts.budgetMs : 9;

    this.nodes = new Map();
    this.leaves = [];
    this.lastBuildMs = 0; this.builtCount = 0; this.pendingCount = 0; this.visTiles = 0;
    // M13 流送: 帧号 / 速度估计 / 前瞻预取视锥 / 预取队列
    this._frame = 0; this.pfCount = 0; this._fades = [];   // M23c: 正在透明淡入的瓦片 [{node, mat}]
    this.prefetch = true; this._maxB = 0; this.tms = { ev: 0, pf: 0, bd: 0, maxB: 0 };
    // M23c: 关闭全局 lodScale 自动加粗/细化 —— 它是"中远处成片跳变"的主因 (飞行中 pending 波动 → 整体加粗成片合并
    // → 再整圈细分 = 大片草地忽粗忽细/忽没). 现在固定 lodScale=1, 细节由四叉树自然按瓦片投影阈值升降级,
    // 换级由 matFade 透明度淡入 0.28 s 平滑; 传送后由祖先兜底逐级补齐 (不再整屏变粗).
    this.autoLod = true; this.lodScale = 1.6; this.lodMax = 3; this._pendVisPrev = 0; this._lodCalm = 0; this._lastVis = 0;
    // M13 Worker 池 (initWorkers 后启用) 与主线程构建环境
    this.workers = null; this._jobs = null; this._doneQ = null; this._wReady = 0; this._wCount = 0; this._wCfg = null;
    this._tileEnv = { R: this.R, seg: this.seg, world: this.world, coastMask: this.coastMask || null };
    this._lastCam = new THREE.Vector3(); this._hasLastCam = false; this._vel = new THREE.Vector3();
    this._pfCam = new THREE.PerspectiveCamera(60, 1, 1, 1e9);
    this._pfFrustum = new THREE.Frustum(); this._pfM = new THREE.Matrix4();
    this._pfOut = []; this._pfPlanes = null;

    // 地形材质: Lambert + 顶点色(线性) + 场景雾 + M2 片元细节注入 (世界锚定噪声/林斑/片元陡坡岩色)
    // M5: 轨道视距采样世界底图 (uMapTex), 画质档位 uniform (0 流畅 / 1 均衡 / 2 精致) 控制片元细节层数
    const fallbackMap = new THREE.DataTexture(new Uint8Array([120, 120, 120, 255]), 1, 1, THREE.RGBAFormat);
    fallbackMap.needsUpdate = true;
    this.mapTex = opts.mapTex || null;
    this.mapTexU = { value: this.mapTex || fallbackMap };
    this.mapOnU = { value: this.mapTex ? 1 : 0 };
    this.uQ = { value: 1 };
    this.skyCloudU = { value: 0 };
    this.timeU = { value: 0 };
    this.skyZenU = { value: new THREE.Color(0.1, 0.25, 0.55) };
    this.skyHorU = { value: new THREE.Color(0.55, 0.7, 0.85) };
    this.sunColU = { value: new THREE.Color(1, 0.95, 0.85) };
    this.uLiftF = { value: 0 };
    this.camRU = { value: 6371000 };
    // M23: 每个瓦片拥有成对材质 (hi: uLow=0 / lo: uLow=1), 共用同一份烘焙贴图 —— 兜底/正常切换只换材质对象,
    // 不再退回共享的无贴图材质 (M22a 回归: clearFb 把材质换回 this.terrainMat → 兜底过的瓦片永久丢失烘焙贴图 +
    // 退回 45 次程序噪声的慢路径 + 贴图/材质泄漏 → 成片"贴图/程序"两套着色交替闪烁).
    const mkTerrainMat = (lowVal, texA, texB, texGroup, fadeOn) => {
    // 地形材质 FrontSide (背面剔除: 防止高山/兜底底面遮天)
    // M23c: fadeOn = 新瓦片淡入用材质 (transparent + 不写深度, opacity 0→1); 淡入完切回 matHi(不透明)
    const mat = new THREE.MeshLambertMaterial({ vertexColors: true, side: THREE.FrontSide, transparent: !!fadeOn, depthWrite: !fadeOn });
    if (fadeOn) mat.opacity = 0;
    if (lowVal) { mat.polygonOffset = true; mat.polygonOffsetFactor = 2; mat.polygonOffsetUnits = 4; } // 兜底略退让深度, 重叠带内子瓦片优先
    mat.name = fadeOn ? 'shanhai-terrain-fade' : (lowVal ? 'shanhai-terrain-low' : 'shanhai-terrain');
    const fallbackDetail = this._detailFallback;
    const ta = texA || fallbackDetail, tb = texB || fallbackDetail;
    mat._twTile = !!texA;   // M22a/M23: per-tile 材质 (含烘焙贴图, 释放时须 dispose)
    mat._twTexA = ta; mat._twTexB = tb; mat._twTexGroup = texGroup || null;
    const maskU = { value: new THREE.Vector4(0, 0, 0, 0) };
    mat._twMask = maskU;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uQ = this.uQ;
      shader.uniforms.uTexA = { value: ta };
      shader.uniforms.uTexB = { value: tb };
      shader.uniforms.uTexOn = { value: mat._twTile ? 1 : 0 };
      shader.uniforms.uMapTex = this.mapTexU;
      shader.uniforms.uMapOn = this.mapOnU;
      shader.uniforms.uPlanetR = { value: this.R };
      shader.uniforms.uSunDirW = this.sunDirU;
      shader.uniforms.uCoastTex = this.coastTexU;
      shader.uniforms.uSkyCloud = this.skyCloudU;
      shader.uniforms.uTime = this.timeU;
      shader.uniforms.uSkyZen = this.skyZenU;
      shader.uniforms.uSkyHor = this.skyHorU;
      shader.uniforms.uSunColT = this.sunColU;
      shader.uniforms.uLiftF = this.uLiftF;
      shader.uniforms.uCamR = this.camRU;
      shader.uniforms.uLow = { value: lowVal };
      shader.uniforms.uMask = maskU;
      // M23: 编译期宏 —— 主瓦片 (带烘焙贴图) 编出纯贴图路径, 程序噪声整段不编译 (真正砍掉 ~16 次噪声/像素)
      if (mat._twTile) shader.defines = Object.assign({}, shader.defines, { TW_TEX: 1 });
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + TERRAIN_VERT_PARS)
        // M13b: 顶点位置在顶点着色器里做径向修正后再投影 (替代原 project_vertex):
        //  · aLift 是构建时烘进位置的弦高抬升 (粗瓦片防海面穿出 + 细瓦片接缝对齐).
        //    相机低空时 (uLiftF→0) 把它减掉 → 粗瓦片作为近处叶子时回到真实地表高度, 不再浮成"悬空浅色多边形";
        //    高空/轨道 (uLiftF→1) 保留, 防点阵/穿模行为与旧版逐位一致.
        //  · 祖先兜底网格 (uLow=1): 压成半径 R+1.5 的球面 (略高于海面、低于真实地表) 只做补洞背景.
        // vTWPos/vTWUp 用修正后的世界坐标, 细节噪声与坡面判定仍与地表严格对齐.
        .replace('#include <project_vertex>', `
        vec4 twW0 = modelMatrix * vec4(position, 1.0);
        vec3 twRd = normalize(twW0.xyz);
        float twRr = length(twW0.xyz);
        // M24: 取消一切几何下沉 —— 兜底瓦片与真瓦片同一高度 (旧版按视距下沉 6~126m / 后期 12m 都会让地面在子瓦片
        // 淡入时"鼓起来"并产生视差错位). 兜底相对真瓦片的深度劣后改由片元级 log 深度偏移实现 (见 onBeforeCompile).
        float twRr1 = twRr - aLift * (1.0 - uLiftF);
        // M23: 兜底瓦片不再下沉! 旧实现按视距下沉 6+0.003·dv 米(最远 126 m), 子瓦片安装/淡入完成时
        // 地面从下沉量弹回真实高度 → 整片地面"一鼓一鼓", 树/路/河与地面错位再弹回.
        // 现在兜底与真瓦片同高: 已建成子瓦片的象限由片元 uMask 丢弃, 未覆盖象限用兜底粗网格,
        // 两边在同一位置只差网格密度 → 无高差弹跳.
        twW0.xyz = twRd * twRr1;
        vTWPos = twW0.xyz; vTWUp = twRd;
        vTwUv = aUv;
        vec4 mvPosition = viewMatrix * twW0;
        gl_Position = projectionMatrix * mvPosition;
        vTWDist = -mvPosition.z; vTwBirth = aBirth; vTwAO = aAO;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + TERRAIN_FRAG_PARS)
        .replace('#include <color_fragment>', '#include <color_fragment>\n' + TERRAIN_COLOR_INJECT)
        .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\n' + TERRAIN_NORMAL_INJECT)
        // 夜半球灯火: 在雾之前叠加自发光 (受雾衰减, 轨道视距雾很弱)
        .replace('#include <fog_fragment>', '{ gl_FragColor.rgb += gTwEmit; }\n#include <fog_fragment>');
      // M24: 兜底材质 (uLow=1) 在 log 深度空间统一劣后 0.0015 (~3% 视距): 与几何无关, 等价于"兜底瓦片的深度永远排在
      // 真瓦片之后" → 淡入中的子瓦片/已建子瓦片在任何谷地都能赢深度, 父瓦片不再下沉 → 无"鼓包"无视差错位.
      if (lowVal) shader.fragmentShader = shader.fragmentShader.replace('#include <logdepthbuf_fragment>', '#include <logdepthbuf_fragment>\n  gl_FragDepth = min(1.0, gl_FragDepth + 0.0015);');
    };
    mat.customProgramCacheKey = () => 'tw-terrain-m40-v1' + (lowVal ? 'L' : '') + (mat._twTile ? 'T' : '') + (fadeOn ? 'F' : '');
    return mat;
    };
    // M22a: 1×1 中性 fallback (兜底材质/贴图未就绪时)
    this._detailFallback = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1, THREE.RGBAFormat);
    this._detailFallback.needsUpdate = true;
    this.terrainMat = mkTerrainMat(0);
    this.terrainMatLow = mkTerrainMat(1);
    // M23/M23c: per-tile 材质组 (hi 正常 / lo 兜底 / fade 淡入) 共用同一份烘焙贴图
    this._mkTerrainMatTile = (texA, texB) => {
      const grp = { texA, texB };
      return { hi: mkTerrainMat(0, texA, texB, grp), lo: mkTerrainMat(1, texA, texB, grp), fade: null, grp };
    };
    this.sunDirU = { value: new THREE.Vector3(0, 0, 1) };
    this.coastTexU = { value: null };

    // 海洋球 (海平面 R): M2 着色器 — 近岸浅水渐变 / 波面法线 / 菲涅尔天光 / 高光 / 岸线浪花 / 雾
    const fallbackCoast = new THREE.DataTexture(new Uint8Array([0, 0, 255, 255]), 1, 1, THREE.RGBAFormat);
    fallbackCoast.needsUpdate = true;
    this.coastTex = opts.coastTex || fallbackCoast;
    this.coastTexU.value = this.coastTex;
    this.oceanMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uR: { value: this.R }, uFogNear: { value: 1000 }, uFogFar: { value: 120000 }, uOpacity: { value: 0.92 }, uFogK: { value: 1 },
        uQ: { value: 1 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunCol: { value: new THREE.Color(1, 0.95, 0.85) },
        uDeep: { value: new THREE.Color(0.020, 0.065, 0.135) }, uShallow: { value: new THREE.Color(0.055, 0.16, 0.19) },
        uSky: { value: new THREE.Color(0.45, 0.62, 0.82) }, uZen: { value: new THREE.Color(0.10, 0.26, 0.58) }, uFogCol: { value: new THREE.Color(0.65, 0.75, 0.85) },
        uCamPos: { value: new THREE.Vector3() }, uCoast: { value: this.coastTex },
      },
      vertexShader: OCEAN_VERT, fragmentShader: OCEAN_FRAG,
      transparent: true, depthWrite: false, fog: false,
    });
    // 高分段球面: 弦高 (sag) ≈ 30 m, 远小于海底几何下限 (-600 m), 避免浅海海底从多边形弦下穿出
    this.ocean = new THREE.Mesh(new THREE.SphereGeometry(this.R, 1024, 512), this.oceanMat);
    this.ocean.renderOrder = 1;
    this.ocean.frustumCulled = false;
    this.ocean.matrixAutoUpdate = false;
    scene.add(this.ocean);

    // 大气穹顶: 跟着相机, 作为屏幕背景
    this.domeMat = new THREE.ShaderMaterial({
      uniforms: {
        uZen: { value: new THREE.Color(0.1, 0.25, 0.55) }, uHor: { value: new THREE.Color(0.55, 0.7, 0.85) },
        uSun: { value: new THREE.Color(1, 0.95, 0.85) }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uUp: { value: new THREE.Vector3(0, 1, 0) }, uSpace: { value: 0 }, uOrbit: { value: 0 },
        uSkyCloud: this.skyCloudU, uQ: this.uQ, uTime: this.timeU, uPlanetR: { value: this.R },
        uCamPos: { value: new THREE.Vector3() },
      },
      vertexShader: DOME_VERT, fragmentShader: DOME_FRAG,
      // M23: 天穹改为"最后画 + 深度测试" —— 原先 depthTest:false + renderOrder -1000 先铺满整屏再被地形盖掉,
      // 体积云步进 (每像素 ~40 次噪声) 对每个像素都付一遍 (含 60% 被地形覆盖的像素). 现在只着色真正露出的天空像素.
      // 深度: 穹顶不写 logdepth (普通 z≈1), 地形写对数深度 (<1) → 地形处穹顶片元被深度测试丢弃.
      side: THREE.BackSide, depthWrite: false, depthTest: true, fog: false,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), this.domeMat);
    this.dome.scale.setScalar(5e8);
    this.dome.renderOrder = 2000;
    this.dome.frustumCulled = false;
    scene.add(this.dome);

    // M5 云层球壳 (9 km 高): fbm 云团 + 纬度带状分布 + 晨昏线暖色; 地面看是头顶云层, 太空看是漂浮云带
    this.cloudMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 }, uQ: { value: 1 }, uCloudK: { value: 1 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uCamPos: { value: new THREE.Vector3() },
      },
      vertexShader: CLOUD_VERT, fragmentShader: CLOUD_FRAG,
      transparent: true, depthWrite: false, fog: false, side: THREE.DoubleSide,
    });
    this.clouds = new THREE.Mesh(new THREE.SphereGeometry(this.R + 9500, 128, 64), this.cloudMat);
    this.clouds.renderOrder = 2;
    this.clouds.frustumCulled = false;
    this.clouds.matrixAutoUpdate = false;
    scene.add(this.clouds);

    // M5 大气辉光壳 (仅太空/轨道视角显示): 行星边缘蓝光 + 晨昏线橙光 (解析冲击参数辉光, 外壳半径 1.10R)
    this.atmoMat = new THREE.ShaderMaterial({
      uniforms: { uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uCamPos: { value: new THREE.Vector3() }, uR: { value: this.R } },
      vertexShader: ATMO_VERT, fragmentShader: ATMO_FRAG,
      transparent: true, depthWrite: false, fog: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
    });
    this.atmo = new THREE.Mesh(new THREE.SphereGeometry(this.R * 1.10, 96, 48), this.atmoMat);
    this.atmo.renderOrder = 3;
    this.atmo.frustumCulled = false;
    this.atmo.matrixAutoUpdate = false;
    scene.add(this.atmo);

    // 画质档位 (着色器细节): 0 流畅 / 1 均衡 / 2 精致
    this.shaderQ = 1;
    this.coastMask = opts.coastMask || null; // { w, h, g: Uint8Array 陆地掩码 0..255 } 供粗 LOD 群岛宏观化
    if (opts.shaderQ != null) {
      this.shaderQ = opts.shaderQ;
      this.uQ.value = opts.shaderQ;
      this.oceanMat.uniforms.uQ.value = opts.shaderQ;
    }
    this._initRoots();
  }

  /* ---------------- 四叉树节点 ---------------- */
  _initRoots() {
    this.threshold = this.seg * this.pxPerVertex; // 瓦片投影超过该像素数即细分
    this.roots = [];
    for (let f = 0; f < 6; f++) this.roots.push(this._addNode(f, 0, 0, 0, null));
  }

  _addNode(face, level, tx, ty, parent) {
    const f = FACES[face];
    const span = 1 / (1 << level);
    const a0 = tx * span * 2 - 1, a1 = (tx + 1) * span * 2 - 1;
    const b0 = ty * span * 2 - 1, b1 = (ty + 1) * span * 2 - 1;
    const am = (a0 + a1) * 0.5, bm = (b0 + b1) * 0.5;
    let cx = f.n[0] + f.u[0] * am + f.v[0] * bm;
    let cy = f.n[1] + f.u[1] * am + f.v[1] * bm;
    let cz = f.n[2] + f.u[2] * am + f.v[2] * bm;
    const l = Math.hypot(cx, cy, cz); cx /= l; cy /= l; cz /= l;
    const size = this.R * span * (Math.PI / 2) * 0.9; // 瓦片边长近似 (m)
    const node = {
      key: face + ':' + level + ':' + tx + ':' + ty, face, level, tx, ty, a0, a1, b0, b1, parent,
      children: null, mesh: null, cx, cy, cz, size, radius: size * 0.9, proj: 0, culled: false, snap: -1,
      // M6: 瓦片地形高程范围 (由 _build 实测, 子节点继承父值): 视锥剔除的包围球中心要抬到地形半高,
      // 否则海拔 3~4 km 的高山机场附近, 球心仍贴在海平面 (R) 的瓦片会被误判在视锥之外 → 脚下出现大洞
      hMax: parent ? parent.hMax : 0, hMin: parent ? parent.hMin : 0,
      // M13: 淡入/兜底/预取状态 (_oldMesh: 重建换装时保留的旧网格, 新网格抖动淡入期间垫底交叉过渡)
      birth: 0, fadeUntil: 0, lowered: false, holdUntil: 0, baseX: cx * this.R, baseY: cy * this.R, baseZ: cz * this.R, lift: 1, _pendF: -1, _pf: 0, _anc: 0, _job: -1, _wFail: 0, _oldMesh: null,
    };
    this.nodes.set(node.key, node);
    return node;
  }

  _split(node) {
    // 未建网格的节点 hMax 为 0: 从最近已建祖先继承高程范围 (首帧/远距离细分时父节点尚未构建)
    if (!(node.hMax > 0)) {
      let p = node.parent;
      while (p && !(p.hMax > 0)) p = p.parent;
      node.hMax = p ? p.hMax : 4000; node.hMin = p ? p.hMin : 0;
    }
    const lv = node.level + 1, bx = node.tx * 2, by = node.ty * 2;
    node.children = [
      this._addNode(node.face, lv, bx, by, node),
      this._addNode(node.face, lv, bx + 1, by, node),
      this._addNode(node.face, lv, bx, by + 1, node),
      this._addNode(node.face, lv, bx + 1, by + 1, node),
    ];
  }

  _removeSubtree(node) {
    if (node.children) { for (const c of node.children) this._removeSubtree(c); node.children = null; }
    if (node.mesh) { this._disposeMesh(node.mesh); node.mesh = null; }
    if (node._oldMesh) { this._disposeMesh(node._oldMesh); node._oldMesh = null; }
    this.nodes.delete(node.key);
  }

  _merge(node) {
    if (!node.children) return;
    for (const c of node.children) this._removeSubtree(c);
    node.children = null;
  }

  _eval(node, camPos, fovK, out) {
    const R = this.R;
    // 视锥剔除用"抬到地形半高"的包围球 (M6 修正): 瓦片中心原本贴在半径 R 的海平面上,
    // 在海拔 3,000~4,000 m 的高山地带, 相机脚下的瓦片球心比相机低 4 km 多 → 球心方向远在视锥下方,
    // 即使瓦片本身就在画面底部也会被剔除 → 屏幕下方露出大片空洞 (透出云壳/天穹)
    const hc = node.hMax > 0 ? node.hMax * 0.5 : 0;
    const wx = node.cx * (R + hc), wy = node.cy * (R + hc), wz = node.cz * (R + hc);
    let outside = false;
    const rad = node.radius + hc + 1800; // 覆盖近景地形起伏的余量
    for (let i = 0; i < 6; i++) {
      const pl = this._planes[i];
      if (pl.normal.x * wx + pl.normal.y * wy + pl.normal.z * wz + pl.constant < -rad) { outside = true; break; }
    }
    // 地平线剔除
    if (!outside) {
      const ang = Math.acos(clamp(this._cnx * node.cx + this._cny * node.cy + this._cnz * node.cz, -1, 1));
      if (ang > this._horAng + node.radius / R + 0.002 + hc / R * 1.2) outside = true;
    }
    if (outside) {
      // 预取刚拆分的子树在保持期内不回收, 否则前瞻预取会被可见视锥的剔除立即拆掉
      if (node.children && this._frame >= node.holdUntil) this._merge(node);
      node.culled = true;
      out.push(node);
      return;
    }
    node.culled = false;
    const dx = wx - camPos.x, dy = wy - camPos.y, dz = wz - camPos.z;
    const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz) - node.radius * 0.6);
    node.proj = node.size * fovK / dist;
    // M21a 远景粗化: 超出雾视距用放大阈值 → 远处自动合并到粗层级
    // M23c: 远景粗化系数改平滑过渡 (旧版在 dist>farDist 处硬跳 ×2.5: 高度变化/飞行使瓦片跨过阈值线时整圈瞬间换级 = 中远处成片突变)
    const T = (this._T || this.threshold) * (1 + (this._farK - 1) * smoothstep(this._farDist * 0.82, this._farDist * 1.28, dist));
    if (node.children) {
      // 滞回合并: 父级投影明显低于阈值且子级全是叶子时才回收 (预取保持期内不合并);
      // 快速拉出时整树坍缩 (不等保持期、不限叶层), 一帧内收完
      if (node.proj < T * 0.50 && (this._fastMerge || (this._frame >= node.holdUntil && node.children.every((c) => !c.children)))) { this._merge(node); out.push(node); return; }
      for (let i = 0; i < 4; i++) this._eval(node.children[i], camPos, fovK, out);
      return;
    }
    // M13: 只拆分"自己已有网格"的节点 → 任何时刻每个可见叶子要么自己有网格, 要么其祖先有网格可作兜底,
    // 屏幕上不会出现没有地形可显示的洞 (旧行为是采样还在排队就急着拆出 4 个子格, 父子都没网格 → 露出海面/天空色块)
    // M24: 只允许对"自己已有网格"的节点拆分 → 子瓦片出现时其父/祖先兜底永远只差 1 级 (旧条件还允许 parent.mesh,
    // 会出现 lv13 叶子直接顶替 lv11 兜底的 2-3 级跳变 = 中远处成块换样/鼓包)
    if (!this._fastMerge && node.level < Math.min(this.maxLevel, this._lvlCap || 16) && node.proj > T && node.mesh) {
      this._split(node);
      for (let i = 0; i < 4; i++) this._eval(node.children[i], camPos, fovK, out);
      return;
    }
    out.push(node);
  }

  // M13 前瞻预取评估: 与 _eval 同判定, 但不合并/不标记 culled, 只收集"未来会看到"的叶子
  _evalPf(node, camPos, fovK, out) {
    const R = this.R;
    const hc = node.hMax > 0 ? node.hMax * 0.5 : 0;
    const wx = node.cx * (R + hc), wy = node.cy * (R + hc), wz = node.cz * (R + hc);
    const rad = node.radius + hc + 1800;
    const planes = this._pfPlanes;
    for (let i = 0; i < 6; i++) {
      const pl = planes[i];
      if (pl.normal.x * wx + pl.normal.y * wy + pl.normal.z * wz + pl.constant < -rad) return;
    }
    const ang = Math.acos(clamp(this._pfNx * node.cx + this._pfNy * node.cy + this._pfNz * node.cz, -1, 1));
    if (ang > this._pfHor + node.radius / R + 0.002 + hc / R * 1.2) return;
    const dx = wx - camPos.x, dy = wy - camPos.y, dz = wz - camPos.z;
    const dist = Math.max(1, Math.sqrt(dx * dx + dy * dy + dz * dz) - node.radius * 0.6);
    const proj = node.size * fovK / dist;
    // M23c: 远景粗化系数改平滑过渡 (旧版在 dist>farDist 处硬跳 ×2.5: 高度变化/飞行使瓦片跨过阈值线时整圈瞬间换级 = 中远处成片突变)
    const T = (this._T || this.threshold) * (1 + (this._farK - 1) * smoothstep(this._farDist * 0.82, this._farDist * 1.28, dist));
    if (node.children) {
      for (let i = 0; i < 4; i++) this._evalPf(node.children[i], camPos, fovK, out);
      return;
    }
    // 与 _eval 同一不变式: 只有已建好网格的节点才预取拆分 (先建父级, 再逐级细化)
    if (!this._fastMerge && node.level < Math.min(this.maxLevel, this._lvlCap || 16) && proj > T && node.mesh) {
      this._split(node);
      node.holdUntil = this._frame + 26;
      for (let i = 0; i < 4; i++) this._evalPf(node.children[i], camPos, fovK, out);
      return;
    }
    if (!node.mesh) out.push(node);
  }

  /* ---------------- 瓦片网格构建 (M13: 分帧生成器 + Worker 池) ---------------- */
  _jobOf(node) {
    // M23: 瓦片几何与邻居无关 (接缝由裙边吸收) → 任务只描述自身, 无 snap/nb 字段, 同一瓦片永远产出同一结果
    return {
      face: node.face, level: node.level, tx: node.tx, ty: node.ty, a0: node.a0, a1: node.a1, b0: node.b0, b1: node.b1,
      size: node.size, cx: node.cx, cy: node.cy, cz: node.cz, radius: node.radius,
    };
  }

  // 主线程分帧构建: 驱动共享生成器 (tilebuild.js), 每行采样让出一次控制权, 由 update() 按帧预算续建
  *_buildGen(node) {
    const job = this._jobOf(node);
    const it = buildTileGen(job, this._tileEnv);
    let r = it.next();
    while (!r.done) { yield; r = it.next(); }
    this._finishTile(node, r.value);
  }

  // 构建结果 → three 几何/网格 (局部 Float32 顶点 + 双精度 mesh.position)
  _finishTile(node, res) {
    const birthNow = performance.now() * 0.001;
    if (!node.birth) node.birth = birthNow;
    // M24: 不做任何淡入/抖动 —— 依赖"严格逐级细化 + 递归覆盖遮罩 + 深度劣后"让换装本身不可见 (见 update 末尾 covered() 遮罩).
    // 旧方案记录: M23b/M23c: 不做逐像素抖动 (那是"白色网格"根源); 改为"父瓦片垫底 + 子瓦片整面透明度淡入 0.28 s":
    //   · 只有父瓦片已存在且已是不透明稳态 (不在淡入中) 才启用 —— 链式冷启动嵌套淡入会露出天空, 必须被排除;
    //   · 淡入期间父瓦片该象限不被遮罩 (fadeUntil 内 mask=0), 子瓦片 alpha 0→1 平滑覆盖粗瓦片 → 不再整块"跳一下/鼓一下".
    //   · fadeUntil 也是遮罩宽限: 无淡入时 = birth+0.05 (父瓦片多垫 50 ms).
    node.fadeUntil = node.birth;   // M24: 安装即完全就位 (可被遮罩/视作已覆盖)
    node.hMax = res.hMax; node.hMin = res.hMin;
    node.sag = res.sagLift || 0; // 粗瓦片陆地顶点的弦高抬升量: 用于低空扣除
    const nV = res.pos.length / 3;
    const birthArr = new Float32Array(nV); birthArr.fill(node.birth);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(res.pos, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(res.nor, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(res.col, 3));
    geo.setAttribute('aBirth', new THREE.BufferAttribute(birthArr, 1));
    geo.setAttribute('aLift', new THREE.BufferAttribute(res.lift || new Float32Array(nV), 1));
    if (res.uv) geo.setAttribute('aUv', new THREE.BufferAttribute(res.uv, 2));
    geo.setAttribute('aAO', new THREE.BufferAttribute(res.ao || new Float32Array(nV).fill(1), 1));
    geo.setIndex(new THREE.BufferAttribute(res.idx, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), node.radius + 9200);
    geo.boundingBox = null;
    // M23: 每瓦片一对材质 (matHi 正常 / matLo 兜底), 共用同一份烘焙贴图; 兜底切换不再损失贴图
    let mat = this.terrainMat, matLo = this.terrainMatLow, texGrp = null;
    if (res.texA && res.texB) {
      const mkTex = (arr) => {
        const t = new THREE.DataTexture(arr, 128, 128, THREE.RGBAFormat);
        t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
        t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
        t.generateMipmaps = true; t.colorSpace = THREE.NoColorSpace;
        t.needsUpdate = true;
        return t;
      };
      const texA = mkTex(res.texA), texB = mkTex(res.texB);
      if (this._mkTerrainMatTile) { const pair = this._mkTerrainMatTile(texA, texB); mat = pair.hi; matLo = pair.lo; texGrp = pair.grp; texGrp.fade = pair.fade; }
    }
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;   // M26: 接收太阳阴影 (飞机/树/地标投影)
    mesh.castShadow = true;      // M27: 地形自身投影 (近场山脊/山坡落在谷地/背坡上的阴影, 由同一张近场阴影图承担)
    mesh.userData.matHi = mat; mesh.userData.matLo = matLo; mesh.userData.texGrp = texGrp; mesh.userData.matFade = null;
    // M23c: 父瓦片稳态才做透明度淡入 (0.36 s, smoothstep)
    {
      const par = node.parent;
      const fadeMat = null; // M24: 透明淡入停用 (父/子渲染实测逐像素最大差 6)
      if (fadeMat && par && par.mesh && par.mesh.userData.matHi && par.fadeUntil <= birthNow &&
          par.mesh.material !== par.mesh.userData.matFade && par.mesh.visible !== false) {
        mesh.material = fadeMat; mesh.userData.matFade = fadeMat;
        node.fadeUntil = node.birth + 0.39;
        this._fades.push({ node, mat: fadeMat });
      }
    }
    mesh.position.set(node.baseX, node.baseY, node.baseZ);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.visible = false;
    this.group.add(mesh);
    node.mesh = mesh;
    node.lift = clamp(node.size * 0.006, 1.2, 14);
    node.lowered = false;
    // M23c: 新瓦片至少保持 45 帧 (~1.5 s) 不被合并回去, 防止阈值附近 split/merge 来回抖 (整块忽粗忽细)
    if (!this._fastMerge) node.holdUntil = Math.max(node.holdUntil, this._frame + 45);
    this.builtCount++;
  }

  // M22a/M23: 瓦片释放 (几何 + per-tile 材质对 + 烘焙贴图)
  _disposeMesh(m) {
    this.group.remove(m);
    if (m.geometry) m.geometry.dispose();
    const ud = m.userData;
    if (ud && ud.matHi && ud.matHi._twTile) {
      const g = ud.texGrp;
      if (g) { if (g.texA) g.texA.dispose(); if (g.texB) g.texB.dispose(); }
      if (ud.matHi !== ud.matLo && ud.matLo) ud.matLo.dispose();
      const fm = g && g.fade;
      if (fm) { fm.dispose(); if (this._fades.length) this._fades = this._fades.filter((e) => e.mat !== fm); }
      ud.matHi.dispose();
    }
  }

  // M13 Worker 池: 细瓦片 (level >= 8, 不需要海岸掩码) 交给后台线程并行采样, 主线程不再被采样阻塞
  initWorkers(cfg, n) {
    if (typeof Worker === 'undefined') return false;
    this._shutdownWorkers();
    try {
      this._wCfg = cfg;
      const cnt = Math.max(1, Math.min(n || 3, 4));
      this._wCount = cnt;
      this.workers = []; this._wBusy = []; this._wReady = 0;
      this._jobs = new Map(); this._jobSeq = 0; this._doneQ = []; this._wStat = { n: 0, ms: 0 };
      for (let i = 0; i < cnt; i++) {
        const w = new Worker(new URL('./tileworker.js', import.meta.url), { type: 'module' });
        w.onmessage = (e) => {
          const m = e.data;
          if (m.type === 'ready') { this._wReady++; return; }
          if (m.type === 'built' || m.type === 'fail') {
            const j = this._jobs.get(m.id);
            this._jobs.delete(m.id);
            if (this._wBusy[m.wid] > 0) this._wBusy[m.wid] = 0;
            if (!j) return;
            if (m.type === 'built') {
              const dt = performance.now() - j.t0;
              this._wStat.n++; this._wStat.ms += dt;
              this._doneQ.push({ node: j.node, res: m.res });
            }
            else { j.node._job = -1; j.node._wFail = 1; }
          }
        };
        w.onerror = (err) => {
          console.warn('[tileworker] 出错, 退回主线程构建:', err && (err.message || err));
          this._shutdownWorkers();
        };
        w.postMessage({ type: 'init', wid: i, cfg, R: this.R, seg: this.seg, coastMask: this.coastMask || null });
        this.workers.push(w); this._wBusy.push(0);
      }
      return true;
    } catch (err) {
      console.warn('[tileworker] 初始化失败, 退回主线程构建:', err);
      this.workers = null; this._jobs = null; return false;
    }
  }

  _shutdownWorkers() {
    if (this.workers) { for (const w of this.workers) { try { w.terminate(); } catch (e) { /* ignore */ } } }
    if (this._jobs) { for (const j of this._jobs.values()) if (j.node) j.node._job = -1; }
    this.workers = null; this._jobs = null; this._doneQ = null; this._wReady = 0;
  }

  _freeWorker() {
    for (let i = 0; i < this.workers.length; i++) if (!this._wBusy[i]) return i;
    return -1;
  }

  _dispatchW(wid, n) {
    const id = ++this._jobSeq;
    n._job = id;
    this._jobs.set(id, { node: n, t0: performance.now() });
    this._wBusy[wid] = 1;
    this.workers[wid].postMessage({ type: 'build', wid, id, job: this._jobOf(n) });
  }

  /* ---------------- 每帧更新 ---------------- */
  update(camera, viewH, dt) {
    const camPos = camera.position, R = this.R;
    this.fovK = viewH / (2 * Math.tan(camera.fov * DEG * 0.5));
    // 视锥: 对数深度缓冲下 camera.projectionMatrix 非标准, 用标准投影的代理相机求平面
    if (!this._frustum) {
      this._frustum = new THREE.Frustum(); this._projM = new THREE.Matrix4();
      this._cullCam = new THREE.PerspectiveCamera(60, 1, 1, 1e9);
    }
    camera.updateMatrixWorld();
    const cc = this._cullCam;
    cc.position.copy(camPos); cc.quaternion.copy(camera.quaternion);
    cc.fov = camera.fov; cc.aspect = camera.aspect; cc.near = 1; cc.far = 1e9;
    cc.updateProjectionMatrix(); cc.updateMatrixWorld(true);
    this._projM.multiplyMatrices(cc.projectionMatrix, cc.matrixWorldInverse);
    this._frustum.setFromProjectionMatrix(this._projM);
    this._planes = this._frustum.planes;
    const camDist = camPos.length();
    const inv = 1 / Math.max(1e-6, camDist);
    this._cnx = camPos.x * inv; this._cny = camPos.y * inv; this._cnz = camPos.z * inv;
    this._horAng = camDist > R ? Math.acos(clamp(R / camDist, -1, 1)) : Math.PI * 0.5;
    // 高空 (全球/洲际) 自适应加密: 海拔 1500→6000 km 时 pxPerVertex 10→5, 让海岸与群系在屏幕上更细
    const altKm = Math.max(0, (camDist - R) / 1000);
    // M13b: 弦高抬升保留系数 — 低空 (≤10 km) 完全扣除 (粗瓦片回到真实地表), 40 km 以上完全保留 (轨道/洲际防点阵)
    {
      const lf = clamp((altKm - 10) / 30, 0, 1);
      this.uLiftF.value = lf * lf * (3 - 2 * lf);
      this.camRU.value = camDist;
    }
    const baseT = this.seg * lerp(this.pxPerVertex, this.pxPerVertex * 0.5, clamp((altKm - 1500) / 4500, 0, 1));
    // M21a 距离分级 (GE 式"只渲染该看到的细节"):
    //   · 层级封顶: 轨道/洲际只渲染轮廓, 飞行低空才允许最深层级 → 轨道开销与切换重建量骤减
    if (altKm > 1500) this._lvlCap = 5;
    else if (altKm > 500) this._lvlCap = 7;
    else if (altKm > 100) this._lvlCap = 10;
    else if (altKm > 26) this._lvlCap = 13;   // M24: 20→26 km, 飞行高度上限 20 km 内不再跨档 (旧值在升到 20 km 时整树突然降级)
    else this._lvlCap = 16;
    //   · 远景粗化: 超出雾视距的地形适度降级 (×2.5) — 保持远处 ≥8 级, 与近处层级差 ≤3 级时
    //     接缝吸附才兼容 (M21a 的 ×9 会把远处并到 5-7 级, 与近处 13 级差 6 级 → 大裂缝, 用户实测)
    {
      const camH = Math.max(250, camDist - R);
      this._farDist = Math.sqrt(2 * R * camH) * 0.55;
      this._farK = 2.5;
    }
    //   · 快速拉出 (V 回轨道/快速放大): 逐级滞回合并要 10+ s → 检测径向速度, 整树坍缩合并
    {
      const rv = this._hasLastDist ? (camDist - this._lastDist) / Math.max(dt, 1e-3) : 0;
      this._lastDist = camDist; this._hasLastDist = true;
      this._fastMerge = rv > 300;
    }
    // M13 自适应 LOD 偏置: 待建可见瓦片积压时先整体变粗 (少量粗瓦片即可铺满全屏), 建完再逐帧细化;
    // 积压与构建速度自动平衡, 任何时刻屏幕上都"处处有地形", 只是由粗到细逐渐变锐 (像地图缩放)
    // M23c: lodScale 改为"按可见瓦片数预算"的慢速反馈 (取代旧的 pending 阈值开关):
    // 旧版 pv>48 就加粗、pv≤6 连续 24 帧就细化 ×0.92 → 飞行中 pending 天然波动 → 反复整体加粗/细化 = 中远处成片换级跳变;
    // 而且阈值用像素 (T=seg*pxPerVertex*lodScale) → 1080p 全高清时 lodScale 掉到 1 会有 1400+ 可见瓦片 (draw call/贴图爆炸).
    // 现在: 以可见瓦片数 360~500 为目标缓慢调节 lodScale (每帧 ±1~2%), 分辨率无关的稳定预算;
    // 换级由 matFade 淡入平滑; 只有积压特别严重 (传送) 才快速加粗.
    if (this.autoLod && this.buildBudgetMs < 500) {
      const pv = this._pendVisPrev || 0;
      const nVis = this._lastVis || 0;
      if (pv > 150) this.lodScale = Math.min(this.lodScale * 1.10, this.lodMax);
      else if (nVis > 500) this.lodScale = Math.min(this.lodScale * 1.015, this.lodMax);
      else if (nVis < 340 && pv <= 12) this.lodScale = Math.max(this.lodScale * 0.992, 1);
    } else { this.lodScale = 1; this._lodCalm = 0; }
    this._T = baseT * this.lodScale;

    const out = [];
    const tEv0 = performance.now();
    for (let f = 0; f < 6; f++) this._eval(this.roots[f], camPos, this.fovK, out);
    this.leaves = out;
    const nowS = performance.now() * 0.001;
    // M23b 兜底显示: 只负责"显示 + 换 matLo"; 四象限遮盖由 _updateMasks 在所有可见性决定之后统一计算
    // (旧实现在 showFb 里算遮盖: 子瓦片若被视锥/地平线剔除, 父瓦片仍把该象限遮掉 → 地平线处透出成排亮点)
    const showFb = (p) => {
      const me = p.mesh;
      if (!me) return;
      me.visible = true;
      const lo = me.userData.matLo || this.terrainMatLow;
      if (me.material !== lo) { me.material = lo; p.lowered = true; }
    };
    const clearFb = (n) => {
      if (n.lowered) { n.mesh.material = n.mesh.userData.matHi || this.terrainMat; n.lowered = false; }
    };
    // Worker 结果回收 → 生成网格 (节点已被合并/移除则丢弃结果)
    // M20f: 每帧最多换装 2 个瓦片 — 几何创建 + GPU 上传是毫秒级操作, 同帧集中提交会造成周期性长帧 (抖动)
    if (this._doneQ && this._doneQ.length) {
      const dq = this._doneQ;
      const nC = Math.min(2, dq.length);
      for (let i = 0; i < nC; i++) {
        const e = dq[i], nd = e.node;
        nd._job = -1;
        if (this.nodes.get(nd.key) !== nd) continue;
        // 重建换装: 旧网格保留为交叉淡入底层 (新网格抖动淡入期间垫在下面, 淡完回收);
        // 祖先兜底瓦片 (被未建子瓦片依赖) 立即换装恢复下沉显示, 不做交叉过渡
        const wasAnc = nd._anc;
        if (nd.mesh) {
          const old = nd.mesh;
          nd.mesh = null;
          if (nd._oldMesh) { this._disposeMesh(nd._oldMesh); nd._oldMesh = null; }
          if (wasAnc) { this._disposeMesh(old); }
          else { old.visible = true; nd._oldMesh = old; }
        }
        this._finishTile(nd, e.res);
        if (wasAnc && nd.mesh) showFb(nd);
      }
      if (nC < dq.length) dq.splice(0, nC); else dq.length = 0;
    }
    const tEv1 = performance.now();

    this._frame++;
    const frame = this._frame;
    this._maxB = 0;
    // M13 速度估计 (m/s, 低通): 驱动前瞻预取
    if (dt > 0.0004 && dt < 0.5) {
      if (this._hasLastCam) {
        _pfV.copy(camPos).sub(this._lastCam).multiplyScalar(1 / dt);
        if (_pfV.lengthSq() > 9000000) _pfV.setLength(3000);
        this._vel.lerp(_pfV, 1 - Math.exp(-dt * 5));
      }
      this._lastCam.copy(camPos); this._hasLastCam = true;
    } else if (!this._hasLastCam) { this._lastCam.copy(camPos); this._hasLastCam = true; }

    for (const n of this.nodes.values()) if (n.mesh) n.mesh.visible = false;

    let vis = 0;
    const pend = [];
    for (let li = 0; li < out.length; li++) {
      const n = out[li];
      if (n.culled) { if (n.mesh) n.mesh.visible = false; if (n._oldMesh) { this._disposeMesh(n._oldMesh); n._oldMesh = null; } continue; }
      if (n.mesh) {
        // 淡入已完成的瓦片清理交叉过渡用的旧网格 (M23 起瓦片不再因邻居层级变化而重建, 此路径仅作保险)
        if (n._oldMesh) { this._disposeMesh(n._oldMesh); n._oldMesh = null; }
        n.mesh.visible = true; clearFb(n); vis++;
      } else {
        // 沿祖先链向上: 已建祖先下沉兜底; 未建祖先 / 半成品祖先一并入队 (先补祖先再补叶子 → 屏幕上不会出现"没建好"的洞)
        let p = n.parent;
        while (p) {
          if (p.mesh) { showFb(p); break; }
          if (p._pendF !== frame) { p._pendF = frame; p._pf = 0; p._anc = 1; pend.push(p); }
          p = p.parent;
        }
        if (n._pendF !== frame) { n._pendF = frame; n._pf = 0; n._anc = 0; pend.push(n); }
      }
    }
    // M13 前瞻预取: 在可见瓦片入队之后, 以"沿速度前移 2.6 s + 视锥放宽 24%"的代理相机评估四叉树,
    // 把即将进入视野的瓦片提前建好, 飞行中世界是"已经在那儿"而不是边飞边补;
    // 预取瓦片优先级低于可见瓦片, 只用可见瓦片剩下的时间片预算
    this.pfCount = 0;
    if (this.prefetch && altKm < 80 && !this._fastMerge && this.buildBudgetMs < 100000) {
      const v = this._vel, sp = v.length();
      const pc = this._pfCam;
      _pfV.copy(camPos);
      if (sp > 2) _pfV.addScaledVector(v, 2.6 / sp);
      pc.position.copy(_pfV); pc.quaternion.copy(camera.quaternion);
      pc.fov = Math.min(112, camera.fov * 1.24); pc.aspect = camera.aspect; pc.near = 1; pc.far = 1e9;
      pc.updateProjectionMatrix(); pc.updateMatrixWorld(true);
      this._pfM.multiplyMatrices(pc.projectionMatrix, pc.matrixWorldInverse);
      this._pfFrustum.setFromProjectionMatrix(this._pfM);
      this._pfPlanes = this._pfFrustum.planes;
      const pcd = _pfV.length(), pinv = 1 / Math.max(1e-6, pcd);
      this._pfNx = _pfV.x * pinv; this._pfNy = _pfV.y * pinv; this._pfNz = _pfV.z * pinv;
      this._pfHor = pcd > R ? Math.acos(clamp(R / pcd, -1, 1)) : Math.PI * 0.5;
      const pfFovK = viewH / (2 * Math.tan(pc.fov * DEG * 0.5));
      const pfo = this._pfOut; pfo.length = 0;
      for (let f = 0; f < 6; f++) this._evalPf(this.roots[f], _pfV, pfFovK, pfo);
      for (let i = 0; i < pfo.length; i++) {
        const n = pfo[i];
        // 注意: 预取瓦片在可见视锥之外, 上一轮 _eval 会把它们标成 culled → 不能按 culled 跳过,
        // 否则预取永远不会入队 (culled 仅代表"当前不在画面内", 不代表"不需要")
        if (n._pendF === frame || n.mesh) continue;
        n.culled = false;
        n._pendF = frame; n._pf = 1;
        pend.push(n);
        this.pfCount++;
      }
    }
    const tPf1 = performance.now();
    this.visTiles = vis;

    this.builtCount = 0; this.visBuilt = 0; this.pfBuilt = 0;
    if (pend.length) {
      // 续建中(已让出)的瓦片最优先 → 重建 → 可见新瓦片 (祖先兜底瓦片按投影大小自然排在最前) → 预取瓦片
      const rank = (n) => (n._gen ? -1 : n.mesh ? 0 : 2) + (n._pf ? 1 : 0);
      pend.sort((a, b) => (rank(a) - rank(b)) || (b.proj - a.proj));
      const useW = !!(this.workers && this._wReady > 0);
      // 第一轮: 按优先级把任务派给空闲 Worker (新建与重建都走 Worker, 主线程不阻塞)
      if (useW) {
        for (let i = 0; i < pend.length; i++) {
          const n = pend[i];
          if (n.culled || n._job >= 0 || n._gen || n._wFail) continue;
          const wid = this._freeWorker();
          if (wid < 0) break;
          this._dispatchW(wid, n);
        }
      }
      // 第二轮: 主线程分帧构建 (Worker 不可用 / 全忙时的回退, 以及已挂起的生成器续建), 按帧预算
      const t0 = performance.now();
      const deadline = t0 + this.buildBudgetMs;
      let k = 0, sliceMs = 0;
      while (k < pend.length) {
        const n = pend[k];
        if (n.culled) { n._gen = null; n._job = -1; k++; continue; }
        // 已在 Worker 中构建 → 跳过 (仍留在 pending 里等结果)
        if (n._job >= 0) { k++; continue; }
        const tb = performance.now();
        // 本帧已做过本地构建且预算用尽 → 其余留到下一帧
        if (sliceMs > 0 && tb >= deadline) break;
        // 有 Worker 时, 尚未开工的新建瓦片说明 Worker 全忙 → 留待下一帧派发 (不退回慢速主线程路径)
        if (useW && !n.mesh && !n._gen && !n._wFail) break;
        const old = n.mesh;
        let g = n._gen;
        if (!g) g = n._gen = this._buildGen(n);
        let r = g.next();
        while (!r.done && performance.now() < deadline) r = g.next();
        if (!r.done) {
          // 未完成: 生成器挂起保留中间状态 (旧网格若存在继续显示), 本帧到此为止
          sliceMs += performance.now() - tb;
          break;
        }
        n._gen = null;
        if (old) {
          if (n._anc) { this._disposeMesh(old); }
          else {
            if (n._oldMesh) { this._disposeMesh(n._oldMesh); n._oldMesh = null; }
            old.visible = true; n._oldMesh = old;
          }
        }
        if (n._anc) showFb(n); // 作为祖先兜底而建: 下沉显示, 不遮挡已建好的子瓦片
        else if (!n._pf) { n.mesh.visible = true; this.visBuilt++; } else this.pfBuilt++;
        sliceMs += performance.now() - tb;
        k++;
      }
      // 预算用尽后剩下的可见瓦片 (旧网格仍在显示) 补计可见数; 统计仍缺网格的可见瓦片数供下一帧自适应 LOD
      let pvNext = 0;
      for (let i = k; i < pend.length; i++) {
        const n = pend[i];
        if (n.culled || n._pf) continue;
        if (n._job >= 0) { pvNext++; continue; }
        if (n._anc) { if (n.mesh) showFb(n); continue; }
        if (!n.mesh) pvNext++;
        else vis++;
      }
      // 在途 Worker 构建的可见瓦片同样计入待建积压
      if (this._jobs) for (const j of this._jobs.values()) if (!j.node._pf) pvNext++;
      this.visTiles = vis + this.visBuilt;
      this.pendingCount = pend.length - k + (this._jobs ? this._jobs.size : 0);
      this._pendVisPrev = pvNext;
      if (sliceMs > 0) this.lastBuildMs = sliceMs;
    } else { this.pendingCount = 0; this._pendVisPrev = 0; }
    const tB1 = performance.now();
    this.tms = { ev: +(tEv1 - tEv0).toFixed(2), pf: +(tPf1 - tEv1).toFixed(2), bd: +(tB1 - tPf1).toFixed(2), maxB: +(this._maxB || 0).toFixed(2) };

    // 正在淡入的新瓦片: 祖先网格 / 旧网格继续保持可见兜底 (交叉过渡), 淡入完成后下一帧回收
    for (let li = 0; li < out.length; li++) {
      const n = out[li];
      if (n.culled || !n.mesh) continue;
      if (n.fadeUntil > nowS) {
        // M24: 只显示"最近的有网格祖先"作为垫底, 不再把整条祖先链 (一直到根) 全 show 出来 ——
        // 旧做法会让 L0-L7 这种超大粗瓦片在每帧被强制显示, 遮罩只按直接子瓦片可见性判断 → 粗瓦片覆盖大片已细化区域 = 地面发暗/鼓包
        let p = n.parent;
        while (p && !p.mesh) p = p.parent;
        if (p) showFb(p);
        if (n._oldMesh) n._oldMesh.visible = true;
      } else if (n._oldMesh) {
        this._disposeMesh(n._oldMesh); n._oldMesh = null;
      }
    }

    // M23c 淡入推进: 新建瓦片的 matFade.opacity 0→1; 到 1 后切回不透明 matHi (此后 30 ms 内父瓦片仍在下方垫底)
    if (this._fades.length) {
      for (let i = this._fades.length - 1; i >= 0; i--) {
        const e = this._fades[i], nd = e.node, me = nd.mesh;
        if (!me || me.material !== e.mat) { this._fades.splice(i, 1); continue; }
        const k = clamp((nowS - nd.birth) / 0.36, 0, 1);
        if (k >= 1) { me.material = me.userData.matHi; this._fades.splice(i, 1); }
        else e.mat.opacity = k * k * (3 - 2 * k);   // 平滑起止, 每帧透明度步进更小
      }
    }

    // M23b 兜底遮盖统一收口: 所有可见性/淡入/兜底决定都已落定后, 对每个正在显示兜底材质的瓦片计算四象限遮盖.
    // 只有"子瓦片本帧确实在画 (mesh.visible) 且淡入已结束"的象限才遮; 子瓦片被剔除/未显示则仍由父瓦片完整兜底.
    // M24 递归覆盖: covered(n) = 本帧 n 的子树是否被"正在显示的网格"完全覆盖.
    //   · 自身网格可见且已就位 → 覆盖
    //   · 否则若有子节点 → 四个子象限都覆盖才算覆盖 (旧实现只看直接子节点 mesh.visible, 内部节点不算 → 祖先粗瓦片在整片已细化区域上照画)
    const covMemo = this._covMemo || (this._covMemo = new Map());
    covMemo.clear();
    const covered = (nd) => {
      if (nd.culled) return false;
      const me = nd.mesh;
      if (me && me.visible && nd.fadeUntil <= nowS) return true;
      const ch = nd.children;
      if (!ch || ch.length !== 4) return false;
      return covered(ch[0]) && covered(ch[1]) && covered(ch[2]) && covered(ch[3]);
    };
    for (const n of this.nodes.values()) {
      const me = n.mesh;
      if (!me || !me.visible || !n.lowered) continue;
      const lo = me.userData.matLo;
      if (!lo || !lo._twMask) continue;
      const ch = n.children, m = lo._twMask.value;
      if (ch && ch.length === 4) m.set(covered(ch[0]) ? 1 : 0, covered(ch[1]) ? 1 : 0, covered(ch[2]) ? 1 : 0, covered(ch[3]) ? 1 : 0);
      else m.set(0, 0, 0, 0);
    }

    // 记录本帧可见瓦片数 (下一帧 lodScale 预算反馈用)
    this._lastVis = this.visTiles || 0;

    // 大气穹顶跟随相机
    this.dome.position.copy(camPos);
    this.dome.updateMatrixWorld();

    // M13: 内陆水体反射用天空色 (与天穹同一份)
    this.skyZenU.value.copy(this.domeMat.uniforms.uZen.value);
    this.skyHorU.value.copy(this.domeMat.uniforms.uHor.value);
    this.sunColU.value.copy(this.domeMat.uniforms.uSun.value);
    // 海洋着色器动态量: 时间 / 相机位置 / 场景雾
    const ou = this.oceanMat.uniforms;
    ou.uTime.value = performance.now() * 0.001;
    ou.uCamPos.value.copy(camPos);
    const fog = this.scene.fog;
    if (fog) { ou.uFogCol.value.copy(fog.color); ou.uFogNear.value = fog.near; ou.uFogFar.value = fog.far; }
    // M5 云层 / 大气辉光: 相机位置与时间; 辉光壳仅在太空 (camDist > 1.1R) 可见, 否则会在低空糊满天空
    const tNow = performance.now() * 0.001;
    this.cloudMat.uniforms.uTime.value = tNow;
    this.cloudMat.uniforms.uCamPos.value.copy(camPos);
    this.atmoMat.uniforms.uCamPos.value.copy(camPos);
    this.timeU.value = tNow;
    this.domeMat.uniforms.uCamPos.value.copy(camPos);
    const atmoVis = camDist > this.R * 1.1;
    this.atmo.visible = atmoVis;
    // 低空 (< 3 km) 云层交给天穹积云层 (DOME_FRAG), 高空/轨道才显示 9.5 km 云壳
    // M24: 云壳 4.7→6.2 km 渐显 (旧版 4.8 km 硬开关 → 爬升时整层云突然出现/消失)
    const altM = camDist - this.R;
    this.clouds.visible = altM > 4700;
    if (this.clouds.visible) this.cloudMat.uniforms.uCloudK.value = smoothstep(4700, 6200, altM);
  }

  /* ---------------- 查询工具 ---------------- */
  groundDir(x, y, z) {
    const il = 1 / Math.hypot(x, y, z);
    const lat = Math.asin(clamp(y * il, -1, 1)) / DEG;
    const lon = Math.atan2(x * il, z * il) / DEG;
    return this.world.heightAt(lat, lon);
  }

  // 沿航向前方 maxDist 米内的最高地形 (取 8 个采样点)
  groundAhead(n, heading, maxDist) {
    const R = this.R;
    let ux = n.x, uy = n.y, uz = n.z;
    // 北向 N = Y - n·ny, 东向 E = N × n, F = N·cosH - E·sinH
    let nx = -ux * uy, ny = 1 - uy * uy, nz = -uz * uy;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-6) { nx = 0; ny = 0; nz = -1; } else { nx /= nl; ny /= nl; nz /= nl; }
    const ex = ny * uz - nz * uy, ey = nz * ux - nx * uz, ez = nx * uy - ny * ux;
    const ch = Math.cos(heading), sh = Math.sin(heading);
    const fx = nx * ch - ex * sh, fy = ny * ch - ey * sh, fz = nz * ch - ez * sh;
    let best = -1e9;
    for (let i = 1; i <= 8; i++) {
      const d = maxDist * (i / 8);
      const a = d / R;
      const ca = Math.cos(a), sa = Math.sin(a);
      const h = this.groundDir(ux * ca + fx * sa, uy * ca + fy * sa, uz * ca + fz * sa);
      if (h > best) best = h;
    }
    return best;
  }

  setQuality(q) {
    const reseat = (q.seg && q.seg !== this.seg) || (q.pxPerVertex && q.pxPerVertex !== this.pxPerVertex) || (q.maxLevel && q.maxLevel !== this.maxLevel);
    if (q.seg) this.seg = q.seg;
    if (q.pxPerVertex) this.pxPerVertex = q.pxPerVertex;
    if (q.maxLevel) this.maxLevel = q.maxLevel;
    if (q.budgetMs != null) this.buildBudgetMs = q.budgetMs;
    if (q.opacity != null) this.oceanMat.uniforms.uOpacity.value = q.opacity;
    if (q.shaderQ != null) {
      this.shaderQ = q.shaderQ;
      this.uQ.value = q.shaderQ;
      this.oceanMat.uniforms.uQ.value = q.shaderQ;
      this.cloudMat.uniforms.uQ.value = q.shaderQ;
    }
    if (!reseat) return;
    for (const n of this.nodes.values()) { if (n.mesh) { this._disposeMesh(n.mesh); n.mesh = null; } if (n._oldMesh) { this._disposeMesh(n._oldMesh); n._oldMesh = null; } }
    this.nodes.clear();
    this.leaves = [];
    this.roots = [];
    this._fades.length = 0;
    this._hasLastCam = false; this._vel.set(0, 0, 0);
    this.lodScale = 1.6; this._pendVisPrev = 0; this._lastVis = 0;
    this._tileEnv.seg = this.seg;
    if (this.workers && this._wCfg) { this._shutdownWorkers(); this.initWorkers(this._wCfg, this._wCount); }
    this._initRoots();
  }

  stats() {
    return { tiles: this.leaves.length, vis: this.visTiles, pending: this.pendingCount, pf: this.pfCount, vb: this.visBuilt || 0, pb: this.pfBuilt || 0, lod: +this.lodScale.toFixed(2), wk: this.workers ? this.workers.length : 0, wj: this._jobs ? this._jobs.size : 0, nodes: this.nodes.size, built: this.builtCount, lastBuildMs: +this.lastBuildMs.toFixed(2) };
  }
}
