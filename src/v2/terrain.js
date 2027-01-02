// 山海界 v2 · 地形流送（四叉树 + 合并批次 + 共享材质 + 纹理驱动着色器）
// M2 关键改动：不再"每瓦片一个 Mesh/DrawCall"，改用两个固定容量的合并批次 (main 主 + back 兜底垫底):
//   · 所有瓦片共享同一份索引模板与同一材质 → 整个地形只有 2 个 draw call（旧版 350+）
//   · 槽位 swap-remove 回收；属性用 addUpdateRange 只上传变化槽位（沿用森林增量槽位经验）
//   · 片元：顶点色 × 共享 128² detail 贴图 + 坡面岩色/雪线 + 日照明/半球 + 空气透视（零程序噪声、无阴影贴图）
import * as THREE from 'three';
import { V2_SEG, FACES, tileIndexTemplate } from './tilegen.js';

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
#include <packing>
#include <logdepthbuf_pars_fragment>
uniform vec3 uSunDir, uSunCol, uHemiCol, uFogCol;
uniform float uFogNear, uFogFar, uExposure, uPlanetR, uTime;
uniform sampler2D uTM, uTG, uTD, uTR, uTS;   // macro / grass / dry soil / rock / snow
uniform sampler2D uDetail;                    // 128² 噪声 (r 低频 / g 中频 / b 高频)
uniform sampler2D uCloudT;                    // 云噪声 (云影)
uniform sampler2D uShMap; uniform mat4 uShMat; uniform vec2 uShSize; uniform float uShOn, uShBias;
varying vec3 vCol;
varying vec3 vN;
varying vec3 vW;
vec3 v2aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
// M9 太阳阴影 (自维护: three 渲染 RGBA 深度图, 手动 4-tap PCF; 出界平滑淡出到无阴影)
float v2shadow(vec3 wp, vec3 n, float ndl) {
  if (uShOn < 0.5) return 1.0;
  vec4 sc = uShMat * vec4(wp + n * 1.1, 1.0);
  vec3 c = sc.xyz / sc.w;
  vec2 uv = c.xy;
  float b = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  float ef = smoothstep(0.0, 0.10, b) * step(0.0, c.z) * step(c.z, 1.0);
  if (ef <= 0.001) return 1.0;
  float d = c.z - uShBias * (1.0 + 1.6 * (1.0 - clamp(ndl, 0.0, 1.0)));
  vec2 tx = (1.0 / uShSize) * 1.35;
  float s = 0.0;
  s += step(d, unpackRGBAToDepth(texture2D(uShMap, uv + vec2(0.5, 0.5) * tx)));
  s += step(d, unpackRGBAToDepth(texture2D(uShMap, uv + vec2(-0.5, 0.5) * tx)));
  s += step(d, unpackRGBAToDepth(texture2D(uShMap, uv + vec2(0.5, -0.5) * tx)));
  s += step(d, unpackRGBAToDepth(texture2D(uShMap, uv + vec2(-0.5, -0.5) * tx)));
  return mix(1.0, s * 0.25, ef * 0.82);
}
void main() {
  #include <logdepthbuf_fragment>
  vec3 n = normalize(vN);
  vec3 up = normalize(vW);
  float upDot = clamp(dot(n, up), 0.0, 1.0);
  float slope = 1.0 - upDot;
  float alt = length(vW) - uPlanetR;
  float camD = distance(vW, cameraPosition);
  float nearK = 1.0 - smoothstep(520.0, 2400.0, camD);     // 近景细节层淡出
  vec3 alb = vCol;
  float veg = smoothstep(0.006, 0.045, alb.g - alb.r);   // 由顶点色判植被 (evergreen 区 vs 干旱/岩石区)
  // 球面平铺坐标 (整数倍平铺 → 经度 ±180 无缝): 1 单位 = 全行星周长
  //   S=520 → ~77km 瓦片, S=1900 → ~21km, S=33000 → ~1.2km, S=150000 → ~267m
  vec2 duv = vec2(atan(up.x, up.z) * 0.15915494 + 0.5, 0.5 + asin(clamp(up.y, -1.0, 1.0)) * 0.31830989);
  // ① 宏观变化 (macro variation): 大尺度明暗 + 冷暖色相漂移 → 打散"整片纯绿"
  vec4 mc1 = texture2D(uTM, duv * vec2(5.0, 2.5));
  vec4 mc2 = texture2D(uTM, duv * vec2(17.0, 8.5) + 0.31);
  alb *= 0.85 + 0.27 * mc1.r + 0.12 * (mc2.r - 0.5);
  alb = mix(alb, alb * vec3(1.13, 1.04, 0.78), clamp((mc1.g - 0.46) * 2.4, 0.0, 0.60));  // 暖黄草带/干草坡
  alb = mix(alb, alb * vec3(0.85, 0.97, 0.92), clamp((0.46 - mc1.g) * 2.4, 0.0, 0.55));  // 冷深绿湿地
  alb = mix(alb, alb * vec3(0.95, 0.98, 0.92), clamp((mc2.g - 0.52) * 2.0, 0.0, 0.35));  // 细碎明暗
  // ② 草地细节: 三尺度乘法细节 (77km 团块 × 21km 纤维 × 1.2km 斑块 × 近景 267m 草簇)
  if (veg > 0.01) {
    vec3 g1 = texture2D(uTG, duv * vec2(520.0, 260.0)).rgb;
    vec3 g2 = texture2D(uTG, duv * vec2(1900.0, 950.0) + 0.37).rgb;
    vec3 g3 = texture2D(uTG, duv * vec2(33000.0, 16500.0) + 0.19).rgb;
    vec3 gd = g1 * 1.30 * (0.62 + 0.72 * g2);
    gd *= 0.46 + 0.68 * g3;
    if (nearK > 0.01) {
      vec3 g4 = texture2D(uTG, duv * vec2(150000.0, 75000.0) + 0.11).rgb;
      gd *= mix(vec3(1.0), 0.52 + 0.62 * g4, nearK);
    }
    alb = mix(alb, alb * gd, veg);
  }
  // ③ 权重: 岩石(陡坡) / 雪(高海拔缓坡) / 沙滩(近海低地) / 干土(非植被区)
  float rockK = smoothstep(0.15, 0.40, slope + (mc2.b - 0.5) * 0.11);
  // 雪线随纬度: 与 worldgen 温度模型同式
  float alat = abs(asin(clamp(up.y, -1.0, 1.0))) * 57.29578;
  float temp0 = 28.0 - 56.0 * pow(alat / 90.0, 2.3);
  float snowLine = temp0 / 0.0058;
  float snowK = smoothstep(snowLine - 420.0, snowLine + 240.0, alt + (mc1.a - 0.5) * 380.0 + (mc2.a - 0.5) * 160.0) * (1.0 - smoothstep(0.34, 0.60, slope));
  rockK *= 1.0 - snowK * 0.85;
  // 海岸: 低海拔 + 暖亮反照率 → 沙滩/砂砾 (湿沙带更深更饱和)
  float beachK = (1.0 - smoothstep(2.5, 11.0, alt + (mc1.r - 0.5) * 4.0)) * smoothstep(0.02, 0.14, alb.r - alb.b * 0.9 + 0.02);
  float soilK = max((1.0 - veg) * (1.0 - rockK) * (1.0 - snowK) * smoothstep(0.02, 0.16, alb.r - alb.b * 0.55 + 0.05), 0.0);
  // ④ 干土/砂砾材质 (绝对色, 保留生境色相)
  if (soilK > 0.01 || beachK > 0.01) {
    vec3 d1 = texture2D(uTD, duv * vec2(430.0, 215.0)).rgb;
    vec3 d2 = texture2D(uTD, duv * vec2(1500.0, 750.0) + 0.23).rgb;
    vec3 d3 = texture2D(uTD, duv * vec2(33000.0, 16500.0) + 0.41).rgb;
    vec3 dryC = d1 * (0.60 + 0.62 * d2.r);
    dryC *= 0.62 + 0.72 * d3.r;
    if (nearK > 0.01) {
      vec3 d4 = texture2D(uTD, duv * vec2(140000.0, 70000.0) + 0.53).rgb;
      dryC *= mix(vec3(1.0), vec3(0.62 + 0.62 * d4.r), nearK);
    }
    vec3 tint = alb / max(max(alb.r, max(alb.g, alb.b)), 0.05);
    dryC *= clamp(mix(vec3(1.0), tint * 1.15, 0.55), 0.4, 1.5);
    alb = mix(alb, dryC, soilK * 0.82);
    // 沙滩: 浅色细沙 + 潮线湿沙
    vec3 sandC = vec3(0.72, 0.66, 0.52) * (0.70 + 0.42 * d3.r) * (0.86 + 0.26 * d2.r);
    float wetK = 1.0 - smoothstep(0.6, 2.6, alt);
    sandC *= mix(1.0, 0.62, wetK);
    alb = mix(alb, sandC, beachK * 0.86);
  }
  // ⑤ 岩石层理材质 (三尺度 + 高度式混合 + 沉积层理冷暖条带)
  if (rockK > 0.01) {
    vec3 r1 = texture2D(uTR, duv * vec2(340.0, 170.0)).rgb;
    vec3 r2 = texture2D(uTR, duv * vec2(1100.0, 550.0) + 0.41).rgb;
    vec3 r3 = texture2D(uTR, duv * vec2(30000.0, 15000.0) + 0.17).rgb;
    vec3 rockC = r1 * (0.52 + 0.58 * r2.r);
    rockC *= 0.50 + 0.78 * dot(r3, vec3(0.333));
    rockC *= 0.80 + 0.24 * mc2.g;
    // 沉积层理: 随海拔起伏的冷暖/明暗条带 (被中尺度噪声扰动 → 非等高线)
    float strata = 0.5 + 0.5 * sin(alt * 0.028 + (r3.r - 0.5) * 9.0 + (mc1.r - 0.5) * 6.0);
    rockC *= mix(vec3(0.88, 0.85, 0.82), vec3(1.07, 1.02, 0.95), strata);
    if (nearK > 0.01) {
      vec3 r4 = texture2D(uTR, duv * vec2(140000.0, 70000.0) + 0.23).rgb;
      rockC *= mix(vec3(1.0), vec3(0.55 + 0.82 * dot(r4, vec3(0.333))), nearK);
    }
    float hb = clamp(rockK * (0.62 + 0.86 * r1.r), 0.0, 1.0);
    alb = mix(alb, rockC, hb * 0.93);
  }
  // ⑥ 雪面材质 (三尺度 + 细晶粒)
  if (snowK > 0.01) {
    vec3 s1 = texture2D(uTS, duv * vec2(520.0, 260.0)).rgb;
    vec3 s2 = texture2D(uTS, duv * vec2(1700.0, 850.0) + 0.13).rgb;
    vec3 s3 = texture2D(uTS, duv * vec2(40000.0, 20000.0) + 0.27).rgb;
    vec3 snowC = s1 * (0.84 + 0.26 * s2.g);
    snowC *= 0.72 + 0.46 * s3.b;
    if (nearK > 0.01) {
      vec3 s4 = texture2D(uTS, duv * vec2(150000.0, 75000.0) + 0.31).rgb;
      snowC *= mix(vec3(1.0), vec3(0.74 + 0.42 * s4.g), nearK);
    }
    alb = mix(alb, snowC, snowK * 0.95);
  }
  // ⑦ 微地形法线 (中频噪声梯度, 近景淡出; 岩面更粗, 草雪较柔) → 打碎"塑料光滑"
  vec3 east = normalize(vec3(1.0, 0.0, 0.0) - up * up.x + vec3(0.0, 0.0, 1e-5));
  vec3 north = normalize(cross(up, east));
  if (nearK > 0.01) {
    vec2 q = duv * vec2(260000.0, 130000.0);
    float e1 = 0.0016;
    float hC = texture2D(uDetail, q).g;
    float hX = texture2D(uDetail, q + vec2(e1, 0.0)).g;
    float hY = texture2D(uDetail, q + vec2(0.0, e1)).g;
    vec2 gr = vec2(hX - hC, hY - hC) / e1;
    float bumpW = mix(0.55, 2.2, max(rockK, snowK * 0.5)) * nearK;
    n = normalize(n + (east * gr.x + north * gr.y) * 0.0032 * bumpW);
  }
  // ⑧ 光照 (太阳直射 × 阴影 × 云影 + 半球环境 + 空气透视 + ACES)
  float ndl = max(dot(n, uSunDir), 0.0);
  vec3 amb = uHemiCol * (0.62 + 0.38 * up.y);
  float sh = v2shadow(vW, up, ndl);
  // 云影: 与天空云同源噪声, 缓慢漂移的大片云影压暗直射光
  float cshN = texture2D(uCloudT, duv * vec2(42.0, 21.0) + vec2(uTime * 0.0011, uTime * 0.0004)).r;
  float cshN2 = texture2D(uCloudT, duv * vec2(104.0, 52.0) - vec2(uTime * 0.0017, 0.0)).g;
  float cloudK = smoothstep(0.46, 0.70, cshN * 0.64 + cshN2 * 0.36);
  sh *= 1.0 - 0.42 * cloudK;
  vec3 lit = alb * (uSunCol * (0.10 + ndl * 1.60) * sh + amb);
  lit = v2aces(lit * uExposure);
  float ff = smoothstep(uFogNear, uFogFar, camD);
  lit = mix(lit, uFogCol, ff);
  gl_FragColor = vec4(lit, 1.0);
}`;

// 合并批次: 固定容量 maxT 个瓦片槽；每个槽位 VPT 顶点 / IPT 索引（共享模板）
class TileBatch {
  constructor(maxT, vpt, ipt, template, mat, scene, slotKey) {
    this.maxT = maxT; this.vpt = vpt; this.ipt = ipt; this.slotKey = slotKey;
    this.count = 0; this.entries = new Array(maxT).fill(null);
    this.pos = new Float32Array(maxT * vpt * 3);
    this.nor = new Float32Array(maxT * vpt * 3);
    this.col = new Float32Array(maxT * vpt * 3);
    const idx = new Uint32Array(maxT * ipt);
    for (let s = 0; s < maxT; s++) { const o = s * vpt, io = s * ipt; for (let i = 0; i < ipt; i++) idx[io + i] = template[i] + o; }
    const g = new THREE.BufferGeometry();
    const mk = (arr) => { const a = new THREE.BufferAttribute(arr, 3); a.setUsage(THREE.DynamicDrawUsage); return a; };
    this.aPos = mk(this.pos); this.aNor = mk(this.nor); this.aCol = mk(this.col);
    g.setAttribute('position', this.aPos);
    g.setAttribute('normal', this.aNor);
    g.setAttribute('aCol', this.aCol);
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.setDrawRange(0, 0);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 2e7);   // 关闭视锥剔除（由四叉树自己剔除）
    this.geo = g;
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.matrixAutoUpdate = false;
    scene.add(this.mesh);
    this.dMin = 1e9; this.dMax = -1;
  }
  _mark(s) { if (s < this.dMin) this.dMin = s; if (s > this.dMax) this.dMax = s; }
  add(owner, res) {
    if (this.count >= this.maxT) return false;
    const s = this.count++;
    this.entries[s] = owner; owner[this.slotKey] = s;
    this._copyIn(s, res);
    this._mark(s);
    return true;
  }
  // 注意: res.pos 是「相对瓦片中心」的局部坐标 → 入批次时必须加回世界中心 (cx,cy,cz)；swap-remove 搬运时已是世界坐标
  _copyIn(s, res) {
    const o = s * this.vpt * 3, p = res.pos, cx = res.cx, cy = res.cy, cz = res.cz;
    for (let i = 0, n = p.length; i < n; i += 3) { this.pos[o + i] = p[i] + cx; this.pos[o + i + 1] = p[i + 1] + cy; this.pos[o + i + 2] = p[i + 2] + cz; }
    this.nor.set(res.nor, o); this.col.set(res.col, o);
  }
  _copySlot(dst, src) {
    const d = dst * this.vpt * 3, s = src * this.vpt * 3, n = this.vpt * 3;
    this.pos.copyWithin(d, s, s + n); this.nor.copyWithin(d, s, s + n); this.col.copyWithin(d, s, s + n);
  }
  removeSlot(owner) {
    const s = owner[this.slotKey];
    if (s == null || s < 0) { owner[this.slotKey] = -1; return; }
    this._removeAt(s);
  }
  _removeAt(s) {
    const last = --this.count;
    const owner = this.entries[s];
    if (owner) owner[this.slotKey] = -1;
    if (s !== last) {
      this._copySlot(s, last);
      const moved = this.entries[last];
      this.entries[s] = moved; this.entries[last] = null;
      if (moved) moved[this.slotKey] = s;
      this._mark(s); this._mark(last);
    } else { this.entries[s] = null; this._mark(s); }
  }
  sweep(want) {
    for (let s = this.count - 1; s >= 0; s--) {
      const owner = this.entries[s];
      if (!want(owner)) this._removeAt(s);
    }
  }
  flush() {
    if (this.dMax >= this.dMin) {
      const start = this.dMin * this.vpt * 3, cnt = (this.dMax - this.dMin + 1) * this.vpt * 3;
      for (const a of [this.aPos, this.aNor, this.aCol]) {
        a.clearUpdateRanges(); a.addUpdateRange(start, cnt); a.needsUpdate = true;
      }
      this.geo.setDrawRange(0, this.count * this.ipt);
      this.dMin = 1e9; this.dMax = -1;
    }
  }
}

export class TerrainV2 {
  constructor({ scene, world, R, cfg, env, workers = 3, quality = {} }) {
    this.scene = scene; this.world = world; this.R = R; this.cfg = cfg; this.env = env;
    this.seg = V2_SEG;
    this.pxPerVertex = quality.pxPerVertex || 12;
    this.maxLevel = quality.maxLevel || 15;
    this.maxTiles = quality.maxTiles || 380;
    this.group = new THREE.Group(); this.group.name = 'v2-terrain';
    scene.add(this.group);
    this.nodes = new Map();
    this.leaves = [];
    this.frame = 0; this.lodScale = 1.6; this.lodMax = 3;
    this.visTiles = 0; this.pendingCount = 0;
    this._doneQ = []; this._jobs = new Map(); this._jobSeq = 0;
    const u = { ...env, uPlanetR: { value: R }, uDetail: { value: this._makeDetailTex() } };
    this.uni = u;
    const mk = (back) => new THREE.ShaderMaterial({
      uniforms: u, vertexShader: T_VERT, fragmentShader: T_FRAG, side: THREE.DoubleSide,
      polygonOffset: !!back, polygonOffsetFactor: back ? 2 : 0, polygonOffsetUnits: back ? 4 : 0,
    });
    this.matMain = mk(false); this.matBack = mk(true);
    const NS = this.seg + 1;
    this.vpt = NS * NS + 4 * NS;
    this.ipt = this.seg * this.seg * 6 + 4 * this.seg * 6;
    this.tileTris = this.ipt / 3;
    const template = tileIndexTemplate(this.seg);
    this.batchMain = new TileBatch(this.maxTiles, this.vpt, this.ipt, template, this.matMain, this.group, '_slotMain');
    this.batchBack = new TileBatch(this.maxTiles, this.vpt, this.ipt, template, this.matBack, this.group, '_slotBack');
    this._cullCam = new THREE.PerspectiveCamera(60, 1, 1, 1e9);
    this._frustum = new THREE.Frustum(); this._projM = new THREE.Matrix4();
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
              // M16 修复 worker 泄漏: 任务被取消 (node=null) 时也必须释放 _wBusy 槽位!
              if (j) {
                if (j.wid != null) this._wBusy[j.wid] = 0;
                if (j.node) {
                  if (m.type === 'built') this._doneQ.push({ node: j.node, res: m.res });
                  else j.node._job = -1;
                }
              }
            }
          };
          const wi = i;
          w.onerror = (err) => { console.warn('[v2 tileworker] error', err && err.message); this._wBusy[wi] = 0; };   // M16: 异常时释放忙位, 防整池卡死
          w.postMessage({ type: 'init', cfg, seg: this.seg });
          this.workers.push(w); this._wBusy.push(0);
        }
      }
    } catch (e) { console.warn('[v2] workers unavailable', e && e.message); this.workers = []; }
  }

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
      d[i] = Math.round(clamp(low, 0, 1) * 255);
      d[i + 1] = Math.round(clamp(mid, 0, 1) * 255);
      d[i + 2] = Math.round(h(x * 9 + 3, y * 7 + 5) * 255);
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
      children: null, cx, cy, cz, size, radius: size * 0.78,
      culled: false, proj: 0, hMax: parent ? parent.hMax : 0, hMin: parent ? parent.hMin : 0,
      holdUntil: 0, _job: -1, _built: false, _res: null, _slotMain: -1, _slotBack: -1, _leaf: false, _backFrame: -1,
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
    if (node._slotMain >= 0) this.batchMain.removeSlot(node);
    if (node._slotBack >= 0) this.batchBack.removeSlot(node);
    if (node._job >= 0) { const j = this._jobs.get(node._job); if (j) j.node = null; node._job = -1; }   // 保留记录等 worker 回包释放忙位
    node._built = false; node._res = null;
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
    if (node.level < Math.min(this.maxLevel, this.lvlCap) && node.proj > T && node._built) {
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

    // M16 看门狗: 无在途任务却有忙位 → 释放 (任何异常路径都不允许地形流送永久停摆)
    if (this._jobs.size === 0) { for (let w = 0; w < this._wBusy.length; w++) if (this._wBusy[w]) this._wBusy[w] = 0; }
    // 回收 Worker 结果（不建 Mesh，只存数据）
    let nC = 0;
    while (this._doneQ.length && nC < 6) {
      const e = this._doneQ.shift(), nd = e.node;
      if (this.nodes.get(nd.key) !== nd || nd._built) { nC++; continue; }
      nd._built = true; nd._res = e.res; nd.hMax = e.res.hMax; nd.hMin = e.res.hMin;
      nd.holdUntil = this.frame + 35;
      nC++;
    }

    // 叶子标记: 先清上一帧叶子的标志（已拆分/合并的旧叶子不能残留 _leaf=true → 否则批次里留幽灵瓦片）
    if (this._prevLeaves) for (let i = 0; i < this._prevLeaves.length; i++) this._prevLeaves[i]._leaf = false;
    for (let i = 0; i < out.length; i++) { const n = out[i]; n._leaf = !n.culled; }
    this._prevLeaves = out;

    // 主批次: 可见且已建成的叶子
    for (let i = 0; i < out.length; i++) {
      const n = out[i];
      if (n._leaf && n._built && n._slotMain < 0) {
        if (this.batchMain.count >= this.maxTiles - 1) break;
        this.batchMain.add(n, n._res);
      }
    }
    this.batchMain.sweep((n) => n._leaf && n._built);

    // 兜底批次: 缺网格的叶子 → 最近已建成祖先垫底（单一槽位，多次引用只占一个）
    const pend = [];
    for (let i = 0; i < out.length; i++) {
      const n = out[i];
      if (!n._leaf || n._built) continue;
      let p = n.parent;
      while (p && !p._built) p = p.parent;
      if (p) { p._backFrame = this.frame; if (p._slotBack < 0) this.batchBack.add(p, p._res); }
      if (n._job < 0) pend.push(n);
    }
    this.batchBack.sweep((n) => n._backFrame === this.frame);
    this.batchMain.flush(); this.batchBack.flush();

    let vis = 0;
    for (let i = 0; i < out.length; i++) { const n = out[i]; if (n._leaf && n._built && n._slotMain >= 0) vis++; }
    this.visTiles = vis;
    this.pendingCount = pend.length + this._jobs.size;

    // 派发构建（投影大的优先）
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

    // 瓦片数预算反馈（慢速）
    if (vis > 185) this.lodScale = Math.min(this.lodScale * 1.035, this.lodMax);
    else if (vis < 95 && pend.length <= 4) this.lodScale = Math.max(this.lodScale * 0.995, 1);
  }

  stats() {
    return {
      tiles: this.leaves.length, vis: this.visTiles, pending: this.pendingCount, lod: +this.lodScale.toFixed(2),
      tris: (this.batchMain.count + this.batchBack.count) * this.tileTris, main: this.batchMain.count, back: this.batchBack.count,
    };
  }
}
