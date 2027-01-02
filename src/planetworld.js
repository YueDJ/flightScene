// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';
import { clamp, lerp, smoothstep, hash2 } from './noise.js';
import { World, CATS, SKIRT_D, rockTexture, detailTexture, flakeTexture } from './world.js';
import { CELL, genCell } from './city.js';
import { metroHeight, metroGroveFactor } from './metropolis.js';
import { terrainHeight, roadXAt, WATER_Y } from './scenes.js';
import { oceanProps } from './ocean.js';
import { AirportField } from './airport.js';
import { PLANET_R, expMapDir, tangentBasis, logMapXY } from './planet.js';
import { makeVolumetricTreeGeometries, makeFarTreeGeometries, makeFoliageMaterial } from './trees3d.js';
import { spruceTexture, larchTexture, birchTexture, broadleafTexture, snowSpruceTexture, palmTexture, crossTreeGeometry, addTreeSway } from './flora.js';

/* ============================================================
   云澜星 · AURELIA —— 球面渲染与生态圈散布引擎 (PlanetWorld)
   复用 World 的 25 类实例化几何/材质/风车/灯塔/帆船/雪花资源,
   叠加:
     1) 立方体球局部高精度 LOD 地形 (裙边 + 生态圈权重细节着色)
     2) 全球壳体 (卫星贴图 + 高度凹凸 + 海洋反光 + 昼夜城市灯 + 云影)
     3) 大气瑞利/米氏边缘光晕 + 飓风云层壳 + 深空银河星场
     4) 极坐标测地投影曲面海水 (海床深度 + 菲涅尔 + 镜面倒影 + 波光)
     5) 基于生态圈切平面指数映射 + 平行输运的四缓冲实例化散布
   ============================================================ */

const R = PLANET_R;
const BIOME_KEYS = ['alpine', 'snow', 'forest', 'ocean', 'plains', 'hills', 'city'];

// 固定格子散布: 格子边长与各层流送半径 (米, 相对散布中心); 每格内容只由格坐标+省种子决定, 与世界锚定
const SCAT_TREE_CELL = 128;  // 近层精细树
const SCAT_FAR_CELL = 256;   // 远层冠层垫 / 非树道具
const SCAT_NEAR_R = 4400, SCAT_FAR_R = 9800, SCAT_PROP_R = 4800;
const SCAT_REENUM = 520;     // 散布中心移动超过该距离才增量重枚举期望格子

// 立方体 6 个右手系面 (U × V = N → 网格 (i,j) 逆时针朝外)
const CUBE_FACES = [
  { N: [1, 0, 0], U: [0, 0, -1], V: [0, 1, 0] },
  { N: [-1, 0, 0], U: [0, 0, 1], V: [0, 1, 0] },
  { N: [0, 1, 0], U: [1, 0, 0], V: [0, 0, -1] },
  { N: [0, -1, 0], U: [1, 0, 0], V: [0, 0, 1] },
  { N: [0, 0, 1], U: [1, 0, 0], V: [0, 1, 0] },
  { N: [0, 0, -1], U: [-1, 0, 0], V: [0, 1, 0] },
];

const PATCH_N = 128; // 每面 128×128 个局部瓦片 (单块近面心弧宽约 2.5km, 近机位顶点间距可达 ~26m)

const NOISE_GLSL = `
float p3hash(vec3 p){
  p = fract(p * 0.3183099 + vec3(0.11, 0.23, 0.37));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float noise3d(vec3 x){
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = p3hash(i), n100 = p3hash(i + vec3(1,0,0));
  float n010 = p3hash(i + vec3(0,1,0)), n110 = p3hash(i + vec3(1,1,0));
  float n001 = p3hash(i + vec3(0,0,1)), n101 = p3hash(i + vec3(1,0,1));
  float n011 = p3hash(i + vec3(0,1,1)), n111 = p3hash(i + vec3(1,1,1));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
             mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
float fbm3d(vec3 p){
  return 0.55 * noise3d(p) + 0.28 * noise3d(p * 2.13 + 5.2) + 0.17 * noise3d(p * 4.37 + 11.7);
}
`;

/* ---------------- 局部高精度地形材质 (与 world.js 同宗, 按生态圈权重混合特征) ---------------- */
// 与地形片元着色器完全一致的哈希与风景公路中心线 (用于实例树木让路, 不在沥青路面上长树)
function pHashIJS(x, y, seed) {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = h ^ (h >>> 16);
  return (h >>> 0) * (1 / 4294967296);
}
function pPWNJS(z, ncell, seed) {
  const g = z * (ncell / 49152.0), zi = Math.floor(g), zf = g - zi, i0 = zi | 0;
  const x0 = ((i0 % ncell) + ncell) % ncell, x1 = (x0 + 1) % ncell;
  const a = pHashIJS(x0, 0, seed), b = pHashIJS(x1, 0, seed), u = zf * zf * (3 - 2 * zf);
  return a + (b - a) * u;
}
function pScenicXJS(z, sd) {
  return (pPWNJS(z, 5, sd + 900) - 0.5) * 3000.0
       + (pPWNJS(z, 22, sd + 901) - 0.5) * 280.0
       + (pPWNJS(z, 103, sd + 902) - 0.5) * 60.0;
}
function pAlpineRoadXJS(z, sd) {
  const ph = sd * 0.0007, ph2 = sd * 0.0013 + 1.1, K = 6.2831853 / 49152.0;
  const vx = Math.sin(z * K + ph) * 460 + Math.sin(z * K * 2 + ph2) * 170 + (pPWNJS(z, 44, sd + 911) - 0.5) * 140;
  const ln = pPWNJS(z, 9, sd + 920) + (pPWNJS(z, 28, sd + 921) - 0.5) * 0.18;
  const lake = smoothstep(0.50, 0.66, ln);
  const rx = vx + Math.sin(z * K * 9 + sd * 0.004) * 60 + Math.sin(z * K * 21 + 0.7) * 26;
  return rx + 190 + lake * 520 + Math.sin(z * K * 6 + 0.6) * 45 + (pPWNJS(z, 25, sd + 960) - 0.5) * 90;
}
function vNoise2JS(x, z, seed) {
  const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = hash2(xi, zi, seed), b = hash2(xi + 1, zi, seed), c = hash2(xi, zi + 1, seed), d = hash2(xi + 1, zi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

// 星球专用十字树几何: 竖片保持修长自然树冠侧影 (宽 1、高 2), 两片俯视冠幅片上移至冠顶 (0.71h / 0.82h) 并加宽,
// 使相邻树的冠顶水平片在林冠层互相搭接成连续林海 (旧几何水平片只在 0.41h/0.57h 半腰, 顶上看是分离的小圆饼+尖刺)。
// horizMul 近层取 2.35、远层取 3.05 (补偿远层较大的环距, 近远层在重叠带光学厚度一致 -> 无环缝)。
function makePlanetCrossGeometry(horizMul) {
  const pos = [], uv = [], nor = [], idx = [];
  const quad = (pts, uvs) => {
    const base = pos.length / 3;
    for (let k = 0; k < 4; k++) { pos.push(pts[k][0], pts[k][1], pts[k][2]); uv.push(uvs[k][0], uvs[k][1]); nor.push(0, 1, 0); }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (const ang of [0, Math.PI / 2]) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const p = [[-0.5, 0], [0.5, 0], [0.5, 2], [-0.5, 2]].map(([lx, ly]) => [lx * c, ly, -lx * s]);
    quad(p, [[0, 0.25], [1, 0.25], [1, 1], [0, 1]]);
  }
  // 双冠层片紧贴树冠自然冠幅 (不再伸出竖片冠宽成为悬浮圆盘): 水平片宽度 s≈1.0*sx 与侧视冠幅 0.92*sx 匹配,
  // UV 紧裁到贴图底部冠团实际占据的 ±40px 圆盘 (消除 60% 透明边距导致的冠幅缩水)
  const hQuads = [
    { ang: Math.PI / 4, y: 1.08, s: horizMul, u0: 0.094, u1: 0.406 },
    { ang: -Math.PI / 4, y: 1.34, s: horizMul * 0.88, u0: 0.594, u1: 0.906 },
  ];
  for (const q of hQuads) {
    const c = Math.cos(q.ang), s = Math.sin(q.ang);
    const pts = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([lx, lz]) => [lx * q.s * c - lz * q.s * s, q.y, lx * q.s * s + lz * q.s * c]);
    quad(pts, [[q.u0, 0.047], [q.u1, 0.047], [q.u1, 0.203], [q.u0, 0.203]]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

// 与旧版平面世界一致的树种色调色板 (sRGB 十六进制 -> 线性反照率乘子)
const PLANET_TREE_TINT_HEX = {
  spruce: [0xffffff, 0xeaf2e2, 0xd8e8d2, 0xf0f6ea, 0xcfe2ca, 0xe2eee0, 0xdcead8],
  larch: [0xffffff, 0xefe6cc, 0xe2d3a6, 0xece0bc, 0xd8c898, 0xe8dcb6],
  birch: [0xffffff, 0xebf0d2, 0xd8e8c4, 0xe4eccc],
  broadleaf: [0xffffff, 0xe6f0dc, 0xd8ecca, 0xeef4e4, 0xd0e4c4, 0xe0ecd6],
  snowspruce: [0xffffff, 0xeef4f8, 0xe2ecf4, 0xf4f8fc, 0xd8e6f0, 0xe8f0ea, 0xdce8f2],
  palm: [0xffffff, 0xeef4dc, 0xddecc8, 0xf2f0d0],
};

// 远层冠层片几何: 两片不同高度/角度的紧裁 UV 冠团片, 在远层交叉淡化带与近层光学厚度匹配, 4km 外形成连续林海
function makeFarCanopyGeometry() {
  const pos = [], uv = [], nor = [], idx = [];
  const quad = (y, s, ang, u0, u1) => {
    const base = pos.length / 3, c = Math.cos(ang), sn = Math.sin(ang);
    const pts = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([lx, lz]) => [lx * s * c - lz * s * sn, y, lx * s * sn + lz * s * c]);
    for (let k = 0; k < 4; k++) { pos.push(pts[k][0], pts[k][1], pts[k][2]); nor.push(0, 1, 0); }
    uv.push(u0, 0.047, u1, 0.047, u1, 0.203, u0, 0.203);
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  quad(1.12, 2.35, Math.PI / 4, 0.094, 0.406);
  quad(0.92, 2.05, -Math.PI / 4, 0.594, 0.906);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

// 星球树冠材质: 风摆 + 冠心切球法线 (每棵树拥有向阳亮面/背阳暗面/顶部受光的立体体积明暗, 不受 DoubleSide 翻面影响)
// + 高度向 AO 梯度 (根部深暗融入林下阴影层, 冠顶明亮受光) -> 彻底消除“十字片贴图悬浮在草坪上”的观感
function addPlanetTreeMaterial(mat, uTime, key) {
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = `uniform float uTime;
      varying vec3 vTreeCrownC; varying vec3 vTreePosW; varying vec3 vTreeUpW; varying float vTreeAO;
    ` + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      float tAoT = clamp(position.y / 1.85, 0.0, 1.0);
      vTreeAO = mix(0.58, 1.06, tAoT);
      #ifdef USE_INSTANCING
        float swPh = instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.27;
        float sw = sin(uTime * 1.35 + swPh) * 0.028 + sin(uTime * 2.7 + swPh * 1.7) * 0.012;
        float hgt = clamp(position.y * 0.5, 0.0, 1.0);
        transformed.x += sw * hgt * hgt;
        vTreePosW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
        vTreeCrownC = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vTreeUpW = normalize((modelMatrix * instanceMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
      #else
        vTreePosW = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTreeCrownC = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        vTreeUpW = normalize(mat3(modelMatrix) * vec3(0.0, 1.0, 0.0));
      #endif`
    );
    shader.fragmentShader = `varying vec3 vTreeCrownC; varying vec3 vTreePosW; varying vec3 vTreeUpW; varying float vTreeAO;
    ` + shader.fragmentShader
      .replace('#include <color_fragment>', '#include <color_fragment>\n diffuseColor.rgb *= vTreeAO * 1.05;')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        vec3 relT = vTreePosW - vTreeCrownC;
        vec3 horizT = relT - vTreeUpW * dot(relT, vTreeUpW);
        vec3 crownN = horizT * 0.115 + vTreeUpW;
        normal = normalize((viewMatrix * vec4(normalize(crownN), 0.0)).xyz);`);
  };
  mat.customProgramCacheKey = () => 'tw-planet-tree-radn-v2-' + key;
}

function makePlanetTerrainMaterial(U) {
  const mat = new THREE.MeshLambertMaterial({ vertexColors: true });
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, U);
    shader.vertexShader = `
      attribute float aShade;
      attribute float aH;
      attribute vec4 aDom;     // lx, lz, w, seedPack
      attribute vec4 aW0;      // alpine, snow, forest, ocean
      attribute vec4 aW1;      // plains, hills, city, airMask
      varying float vShade; varying float vTrueH;
      varying vec4 vDom; varying vec4 vW0; varying vec4 vW1;
      varying vec3 vWPos; varying vec3 vPNorm;
    ` + shader.vertexShader.replace('#include <begin_vertex>', `#include <begin_vertex>
      vShade = aShade; vTrueH = aH; vDom = aDom; vW0 = aW0; vW1 = aW1;
      vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
      vPNorm = normalize(mat3(modelMatrix) * normal);`);

    shader.fragmentShader = `
      uniform sampler2D uDetail; uniform sampler2D uRock;
      uniform vec3 uAnchorP; uniform vec3 uAnchorE; uniform vec3 uAnchorN;
      uniform vec3 uSunDirW; uniform vec3 uHazeWarm;
      uniform float uCloudAmt; uniform float uCloudTh;
      ${NOISE_GLSL}
      varying float vShade; varying float vTrueH;
      varying vec4 vDom; varying vec4 vW0; varying vec4 vW1;
      varying vec3 vWPos; varying vec3 vPNorm;
      float pHash(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p+34.345); return fract(p.x*p.y); }
      float pNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
        float a=pHash(i), b=pHash(i+vec2(1.0,0.0)), c=pHash(i+vec2(0.0,1.0)), d=pHash(i+vec2(1.0,1.0));
        return mix(mix(a,b,f.x), mix(c,d,f.x), f.y); }
      float pHashI(int x, int y, int seed){
        uint h = uint(x)*374761393u + uint(y)*668265263u + uint(seed)*1442695041u;
        h = (h ^ (h >> 13u)) * 1274126177u;
        h = h ^ (h >> 16u);
        return float(h) * (1.0/4294967296.0);
      }
      float pPWN(float z, int ncell, int seed){
        float g = z * (float(ncell) / 49152.0);
        float zi = floor(g), zf = g - zi;
        int i0 = int(zi);
        int x0 = ((i0 % ncell) + ncell) % ncell, x1 = (x0 + 1) % ncell;
        float a = pHashI(x0, 0, seed), b = pHashI(x1, 0, seed);
        float u = zf*zf*(3.0-2.0*zf);
        return a + (b - a) * u;
      }
      float pScenicX(float z, float sd){
        return (pPWN(z, 5, int(sd)+900) - 0.5) * 3000.0
             + (pPWN(z, 22, int(sd)+901) - 0.5) * 280.0
             + (pPWN(z, 103, int(sd)+902) - 0.5) * 60.0;
      }
      float pAlpineRoadX(float z, float sd){
        float ph = sd * 0.0007, ph2 = sd * 0.0013 + 1.1;
        float vx = sin(z * (6.2831853 / 49152.0) * 1.0 + ph)*460.0
                 + sin(z * (6.2831853 / 49152.0) * 2.0 + ph2)*170.0
                 + (pPWN(z, 44, int(sd)+911) - 0.5)*140.0;
        float ln = pPWN(z, 9, int(sd)+920) + (pPWN(z, 28, int(sd)+921) - 0.5)*0.18;
        float lake = smoothstep(0.50, 0.66, ln);
        float rx = vx + sin(z * (6.2831853 * 9.0 / 49152.0) + sd*0.004)*60.0 + sin(z*(6.2831853*21.0/49152.0) + 0.7)*26.0;
        return rx + 190.0 + lake*520.0 + sin(z*(6.2831853*6.0/49152.0) + 0.6)*45.0 + (pPWN(z, 25, int(sd)+960) - 0.5)*90.0;
      }
    ` + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        diffuseColor.rgb = clamp(diffuseColor.rgb, 0.0, 0.90);
        // 顶点色里 alpineColor 已绘制的雪被 (线性 RGB 三通道均高, 而草甸/岩石 B 通道极低) → 保留以免被二次雪线吞掉
        float vSnowBase = smoothstep(0.30, 0.55, min(diffuseColor.r, min(diffuseColor.g, diffuseColor.b)));
        float twH = vTrueH;
        vec3 wN = normalize(vPNorm);
        vec3 upN = normalize(vWPos);
        float twDist = distance(vWPos, cameraPosition);
        vec3 relA = vWPos - uAnchorP;
        vec2 twW = vec2(dot(relA, uAnchorE), dot(relA, uAnchorN));
        float twSlope = clamp(1.0 - dot(wN, upN), 0.0, 1.0);
        float airMask = vW1.w;
        diffuseColor.rgb *= vShade;

        float wAlp = vW0.x, wSnow = vW0.y, wFor = vW0.z, wOc = vW0.w;
        float wPl = vW1.x, wHil = vW1.y, wCty = vW1.z;
        // twSlope = 1 - cos(slopeAngle): 平原 0.40 (55°) 以上才算岩壁, 彻底避免普通山坡被涂成灰斑/灰齿
        // twSlope = 1 - cos(坡角): 0.073≈22°, 0.134≈30°, 0.19≈34° → 高山 22~34° 坡面露出深色岩脊 (旧阈值 >40° 导致全雪盖)
        vec2 rkRange = wAlp * vec2(0.13, 0.26) + wSnow * vec2(0.16, 0.28) + wFor * vec2(0.20, 0.34)
                     + wOc * vec2(0.17, 0.30) + wPl * vec2(0.26, 0.40) + wHil * vec2(0.24, 0.38) + wCty * vec2(0.18, 0.32);

        // 多尺度草皮/土壤斑块肌理 (覆盖到 14 km, 保证 5 km 俯瞰也有细腻草地颗粒, 不再是大块插值色板)
        float twDetN = 1.0 - smoothstep(220.0, 1100.0, twDist);
        float twDetF = 1.0 - smoothstep(6500.0, 15000.0, twDist);
        float twDetL = 1.0 - smoothstep(9000.0, 24000.0, twDist);
        float twM1 = noise3d(vec3(twW.x * 0.0042, twH * 0.003, twW.y * 0.0042));
        float twM2 = noise3d(vec3(twW.x * 0.017 + 3.1, twH * 0.01, twW.y * 0.017));
        float twM3 = noise3d(vec3(twW.x * 0.063 + 7.4, twH * 0.02, twW.y * 0.063));
        diffuseColor.rgb *= 1.0 + ((twM1 - 0.5) * 0.22 + (twM2 - 0.5) * 0.28 * twDetL + (twM3 - 0.5) * 0.24 * twDetF);
        if (twDetF > 0.001) {
          vec3 dA = texture2D(uDetail, twW * 0.0056).rgb;
          vec3 dB = texture2D(uDetail, twW * 0.019 + vec2(0.37, 0.61)).rgb;
          float dC = texture2D(uDetail, twW * 0.045 + vec2(0.19, 0.43)).r;
          float dD = texture2D(uDetail, twW * 0.11).r;
          float twMicro = 1.0 - smoothstep(35.0, 135.0, twDist);
          float gFine = (dA.r - 0.5) * 0.30 + (dB.r - 0.5) * 0.26 + (dC - 0.5) * 0.20 * twDetN + (dD - 0.5) * 0.18 * twMicro;
          float gClump = (dA.g - 0.5) * 0.32 + (dB.b - 0.5) * 0.28;
          diffuseColor.rgb *= 1.0 + (gFine + gClump) * twDetF;
          diffuseColor.rgb += vec3(0.024, 0.014, -0.010) * (dA.g + dB.b - 1.0) * twDetF;
        }

        // 林下冠层层次 (森林 / 雪林 / 海岛椰林 / 高山林带)
        float forestW = wAlp * smoothstep(5.0, 22.0, twH) * (1.0 - smoothstep(620.0, 880.0, twH)) * (1.0 - smoothstep(0.19, 0.33, twSlope))
                      + wFor * smoothstep(4.0, 21.0, twH) * (1.0 - smoothstep(680.0, 940.0, twH)) * (1.0 - smoothstep(0.20, 0.34, twSlope))
                      + wSnow * smoothstep(5.0, 22.0, twH) * (1.0 - smoothstep(520.0, 780.0, twH)) * (1.0 - smoothstep(0.18, 0.31, twSlope)) * 0.75
                      + wOc * smoothstep(4.5, 20.0, twH) * (1.0 - smoothstep(320.0, 430.0, twH));
        if (forestW > 0.01) {
          // 林下地面统一向深绿冠层色收敛: 3D 树冠与林冠底色融为一体, 消除“草坪撒树点”观感
          float twCan = noise3d(vec3(twW.x * 0.019, 1.3, twW.y * 0.019)) * 0.6 + noise3d(vec3(twW.x * 0.046, 3.7, twW.y * 0.046)) * 0.4;
          float twStand = noise3d(vec3(twW.x * 0.0032, 5.1, twW.y * 0.0032));
          float canBlend = clamp(forestW, 0.0, 1.0) * 0.58;
          vec3 canCol = mix(vec3(0.018, 0.042, 0.013), vec3(0.052, 0.115, 0.030), smoothstep(0.22, 0.78, twCan));
          canCol *= 0.88 + 0.26 * twStand;
          diffuseColor.rgb = mix(diffuseColor.rgb, canCol, canBlend);
          float twCan2 = noise3d(vec3(twW.x * 0.095, 7.1, twW.y * 0.095)) * 0.5 + noise3d(vec3(twW.x * 0.21, 9.2, twW.y * 0.21)) * 0.5;
          float cNear = (1.0 - smoothstep(600.0, 2800.0, twDist)) * smoothstep(35.0, 120.0, twDist);
          diffuseColor.rgb *= 1.0 + (twCan2 - 0.5) * 0.28 * forestW * cNear;
        }

        // 岩壁层理与裂隙
        float rockBase = smoothstep(rkRange.x, rkRange.y, twSlope) * (1.0 - airMask);
        float rockNear = 1.0 - smoothstep(9000.0, 16000.0, twDist);
        float rockM = 0.0;
        if (rockBase * rockNear > 0.003) {
          float horiz = length(vec2(dot(wN, uAnchorE), dot(wN, uAnchorN))) + 1e-4;
          vec2 horDir = normalize(vec2(dot(wN, uAnchorE), dot(wN, uAnchorN)) / horiz);
          vec2 rUV = vec2(dot(vec2(twW.x, twW.y), horDir), twH);
          vec3 rA = texture2D(uRock, vec2(rUV.x * 0.0034 + twH * 0.0009, rUV.y * 0.0058)).rgb;
          vec3 rB = texture2D(uRock, vec2(rUV.x * 0.0068 + rUV.y * 0.0012, rUV.y * 0.017)).rgb;
          float rGrain = rA.r * 0.55 + rB.r * 0.45;
          float rStrata = rA.g * 0.68 + rB.g * 0.32;
          rockM = clamp((smoothstep(rkRange.x, rkRange.y, twSlope + (rGrain - 0.5) * 0.10) - 0.15) / 0.85, 0.0, 1.0) * rockBase * rockNear;
          vec3 rkCol = mix(vec3(0.046, 0.050, 0.058), vec3(0.165, 0.173, 0.188), rStrata);
          rkCol *= (0.78 + 0.46 * rGrain) * (1.0 - 0.35 * rA.b * rB.b);
          rkCol = mix(rkCol, diffuseColor.rgb, 0.14); // 岩缝残存苔藓草皮, 不生硬整片涂灰
          diffuseColor.rgb = mix(diffuseColor.rgb, rkCol, rockM * 0.90);
        }

        // 雪线 (高山雪顶白冠 + 冷灰岩脊穿插 + 保留顶点色既有雪坡, 仅 >55° 极陡岩壁剔雪)
        float snowEdgeN = (twM1 - 0.5) * 260.0 + (twM2 - 0.5) * 110.0 + (twM3 - 0.5) * 42.0;
        float slM = smoothstep(900.0, 1130.0, twH + snowEdgeN) * (1.0 - smoothstep(0.16, 0.33, twSlope)) * wAlp;
        slM += wSnow * (1.0 - smoothstep(0.22, 0.38, twSlope)) * 0.9;
        slM = max(slM, vSnowBase * (1.0 - smoothstep(0.34, 0.58, twSlope)));
        slM = clamp(slM, 0.0, 1.0) * (1.0 - airMask) * (1.0 - rockM * 0.60);
        if (slM > 0.003) {
          float sn = noise3d(vec3(twW.x * 0.018, 2.1, twW.y * 0.018)) * 0.6 + noise3d(vec3(twW.x * 0.07, 5.1, twW.y * 0.07)) * 0.4;
          float wSnIce = clamp(wSnow, 0.0, 1.0);
          float snWind = noise3d(vec3(twW.x * 0.012 + twW.y * 0.018, 4.4, twW.y * 0.13)) - 0.5; // 风吹雪脊 (sastrugi) 条带
          vec3 snowAlp = mix(vec3(0.56, 0.63, 0.74), vec3(0.84, 0.89, 0.96), sn);
          vec3 snowIce = mix(vec3(0.28, 0.35, 0.46), vec3(0.64, 0.71, 0.82), sn * 0.7 + snWind * 0.6 + 0.25);
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(snowAlp, snowIce, wSnIce), slM * 0.93);
        }

        // 岸线过渡: 沙滩(海岛) / 砾石(山湖) / 驳岸(城市) / 冰缘(雪原)
        if (twH > -3.5 && twH < 9.0) {
          float shN = noise3d(vec3(twW.x * 0.13, 0.0, twW.y * 0.13)) * 0.6 + noise3d(vec3(twW.x * 0.4, 2.0, twW.y * 0.4)) * 0.4;
          float wet = 1.0 - smoothstep(0.05, 1.1, twH + (shN - 0.5) * 0.4);
          float sandM = wOc * (1.0 - smoothstep(2.1, 3.8, twH)) * smoothstep(-2.5, -0.2, twH);
          vec3 sandC = mix(vec3(0.50, 0.43, 0.29), vec3(0.76, 0.69, 0.51), shN) * mix(1.0, 0.58, wet);
          float gravM = (wAlp + wFor + wPl + wHil) * (1.0 - smoothstep(1.8, 3.4, twH)) * smoothstep(-3.2, -0.6, twH);
          vec3 gravC = mix(vec3(0.05, 0.048, 0.044), vec3(0.11, 0.104, 0.092), shN) * mix(1.0, 0.42, wet);
          // 晨曦湾河岸: 卵石/泥沙浅滩 (原城市驳岸已移除)
          float quayM = wCty * (1.0 - smoothstep(1.3, 3.3, twH)) * smoothstep(-3.2, -0.7, twH);
          vec3 quayC = mix(vec3(0.20, 0.185, 0.145), vec3(0.40, 0.365, 0.275), shN) * mix(1.0, 0.56, wet);
          float iceM = wSnow * smoothstep(-3.2, -0.5, twH) * (1.0 - smoothstep(0.8, 2.4, twH));
          vec3 iceC = mix(vec3(0.42, 0.52, 0.62), vec3(0.76, 0.82, 0.89), shN);
          float mTot = sandM + gravM + quayM + iceM;
          if (mTot > 0.005) {
            vec3 sc = (sandC * sandM + gravC * gravM + quayC * quayM + iceC * iceM) / mTot;
            diffuseColor.rgb = mix(diffuseColor.rgb, sc * vShade, clamp(mTot, 0.0, 1.0) * 0.94);
          }
        }

        // 平原农田垄纹与田埂
        if (wPl > 0.25 && twH > 0.6 && twH < 290.0 && twSlope < 0.16) {
          float fM = smoothstep(0.25, 0.85, wPl) * (1.0 - airMask);
          vec2 fc = vDom.xy / 512.0;
          vec2 cf = fract(fc), ci = floor(fc);
          float fh2 = fract(sin(dot(ci, vec2(127.1, 311.7))) * 43758.5453);
          float ed = min(min(cf.x, 1.0 - cf.x), min(cf.y, 1.0 - cf.y)) * 512.0;
          float bnd = 1.0 - smoothstep(0.9, 2.6, ed);
          float along = mix(vDom.x, vDom.y, step(0.5, fh2));
          float rows = sin(along * 0.95) * (1.0 - smoothstep(0.2, 0.7, fwidth(along * 0.95)));
          float cropFade = 1.0 - smoothstep(1200.0, 3000.0, twDist);
          diffuseColor.rgb *= 1.0 + rows * 0.045 * cropFade * fM * (1.0 - bnd);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08, 0.115, 0.045) * vShade, bnd * 0.26 * fM);
        }

        // 机场整平草坪 (跑道周边修剪草地, 带草纹与微色差)
        if (airMask > 0.002) {
          float ag = noise3d(vec3(twW.x * 0.08, 0.0, twW.y * 0.08)) * 0.6 + noise3d(vec3(twW.x * 0.32, 1.7, twW.y * 0.32)) * 0.4;
          vec3 turf = mix(vec3(0.068, 0.108, 0.036), vec3(0.128, 0.162, 0.064), ag);
          turf = mix(turf, mix(vec3(0.62, 0.67, 0.74), vec3(0.86, 0.89, 0.93), ag), wSnow * 0.9);
          diffuseColor.rgb = mix(diffuseColor.rgb, turf * vShade, airMask * 0.88);
        }

        // 风景公路 (省核心区内精确绘制, 跨界平滑消隐)
        float roadM = 0.0;
        int sdPack = int(vDom.w + 0.5);
        int roadType = sdPack / 100000;
        float sdVal = float(sdPack - roadType * 100000);
        float rProv = smoothstep(0.78, 0.985, vDom.z) * smoothstep(0.35, 1.5, twH) * (1.0 - airMask) * (1.0 - smoothstep(7000.0, 12500.0, twDist));
        if (roadType > 0 && rProv > 0.002) {
          float alpineR = roadType == 2 ? 1.0 : 0.0;
          float halfW = mix(5.4, 6.0, alpineR), shW = mix(7.8, 8.6, alpineR), edW = mix(4.78, 5.35, alpineR);
          float rcx = mix(pScenicX(vDom.y, sdVal), pAlpineRoadX(vDom.y, sdVal), alpineR);
          float rd = abs(vDom.x - rcx);
          float raa = max(fwidth(rd), 0.05);
          if (rd < shW + 0.5 + raa) {
            float aspM = 1.0 - smoothstep(halfW - raa, halfW + raa, rd);
            float shM = (1.0 - smoothstep(shW - raa, shW + raa, rd)) * (1.0 - aspM);
            float agg = pNoise(vDom.xy * 0.55);
            vec3 asp = vec3(0.043, 0.046, 0.052) * (0.84 + 0.32 * agg);
            float lineFade = 1.0 - smoothstep(0.08, 0.6, raa);
            float edgeL = 1.0 - smoothstep(0.1, 0.1 + raa, abs(rd - edW));
            float dc = fract(vDom.y / 9.0 + 0.13);
            float dash = smoothstep(0.0, 0.06, dc) * (1.0 - smoothstep(0.42, 0.48, dc)) * (1.0 - smoothstep(0.08, 0.08 + raa, rd));
            asp = mix(asp, vec3(0.62, 0.62, 0.58), clamp(edgeL + dash * (1.0 - alpineR * 0.6), 0.0, 1.0) * lineFade * 0.9);
            vec3 rc = mix(asp, vec3(0.125, 0.118, 0.104) * (0.8 + 0.4 * agg), shM / max(aspM + shM, 1e-3));
            roadM = (aspM + shM) * rProv;
            diffuseColor.rgb = mix(diffuseColor.rgb, rc, roadM);
          }
        }

        // 云影 (沿当地切平面投影)
        if (uCloudAmt > 0.001) {
          float cn = noise3d(vec3(twW.x * 0.00009, 3.3, twW.y * 0.00009)) * 0.7 + noise3d(vec3(twW.x * 0.00021, 7.7, twW.y * 0.00021)) * 0.3;
          diffuseColor.rgb *= 1.0 - 0.26 * smoothstep(0.60 - uCloudTh * 0.2, 0.78, cn) * uCloudAmt;
        }`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        {
          // 多尺度微起伏法线 (草皮团簇 ~9m + 细土粒 ~1.5m), 消除光滑塑料地面感; 道路与机场跑道保持平整
          float gK = (1.0 - airMask * 0.92) * (1.0 - roadM * 0.92) * (1.0 - clamp(slM, 0.0, 1.0) * 0.6);
          float mFade = (1.0 - smoothstep(900.0, 6500.0, twDist)) * gK;
          if (mFade > 0.01) {
            float fM = 0.085;
            float n0 = noise3d(vec3(twW.x * fM, 1.7, twW.y * fM));
            float nx = noise3d(vec3((twW.x + 2.2) * fM, 1.7, twW.y * fM));
            float nz = noise3d(vec3(twW.x * fM, 1.7, (twW.y + 2.2) * fM));
            float kM = (0.65 + 0.55 * rockBase * rockNear) * mFade * 0.85;
            vec3 gB = uAnchorE * (-(nx - n0) * kM) + uAnchorN * (-(nz - n0) * kM);
            normal = normalize(normal + (viewMatrix * vec4(gB, 0.0)).xyz);
          }
          float fFade = (1.0 - smoothstep(30.0, 240.0, twDist)) * gK;
          if (fFade > 0.01) {
            float fF = 0.62;
            float n0 = noise3d(vec3(twW.x * fF, 4.3, twW.y * fF));
            float nx = noise3d(vec3((twW.x + 0.32) * fF, 4.3, twW.y * fF));
            float nz = noise3d(vec3(twW.x * fF, 4.3, (twW.y + 0.32) * fF));
            float kF = 0.24 * fFade;
            vec3 gF = uAnchorE * (-(nx - n0) * kF) + uAnchorN * (-(nz - n0) * kF);
            normal = normalize(normal + (viewMatrix * vec4(gF, 0.0)).xyz);
          }
        }`)
      .replace('#include <lights_fragment_end>', `irradiance += vec3(0.24, 0.28, 0.32);
        #include <lights_fragment_end>`)
      .replace('#include <fog_fragment>', `
        #ifdef USE_FOG
          float twFogF = smoothstep( fogNear, fogFar, vFogDepth );
          float lowAlt = exp(-max(vTrueH, 0.0) * 0.0011);
          float hF = twFogF * mix(0.64, 1.0, lowAlt);
          vec3 vd = normalize(vWPos - cameraPosition);
          float sunAz = pow(max(dot(vd, normalize(vec3(uSunDirW.x, 0.15, uSunDirW.z))), 0.0), 4.0);
          vec3 fCol = mix(fogColor, uHazeWarm, sunAz * 0.32);
          gl_FragColor.rgb = mix( gl_FragColor.rgb, fCol, clamp(hF, 0.0, 1.0) );
        #endif`);
  };
  mat.customProgramCacheKey = () => 'aurelia-planet-terrain-v18';
  return mat;
}

/* ---------------- 全球星球壳体着色器 ---------------- */
function makeShellMaterial(T, U) {
  void U;
  return new THREE.ShaderMaterial({
    uniforms: {
      uMap: { value: T.mapTex }, uNight: { value: T.nightTex }, uHeight: { value: T.hTex },
      uCloud: { value: T.cloudTex }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(1, 1, 1) }, uSkyHor: { value: new THREE.Color(0.6, 0.75, 0.9) },
      uNightAmt: { value: 0 }, uHoleCos: { value: 2.0 }, uSink: { value: 0 },
      uHoleDir: { value: new THREE.Vector3(0, 1, 0) },
      uFogColor: { value: new THREE.Color(0.7, 0.8, 0.9) }, uFogNear: { value: 6000 }, uFogFar: { value: 42000 },
      uFogMix: { value: 0 }, uCloudAmt: { value: 0.5 }, uTime: { value: 0 },
      uHDims: { value: new THREE.Vector2((T.hSize && T.hSize[0]) || 1024, (T.hSize && T.hSize[1]) || 512) },
    },
    vertexShader: `
      uniform float uSink;
      varying vec3 vW; varying vec3 vDir;
      void main(){
        vec3 nrm = normalize(position);
        vec3 p = (position + nrm * uSink);
        vDir = nrm;
        vec4 wp = modelMatrix * vec4(p, 1.0);
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform sampler2D uMap, uNight, uHeight, uCloud;
      uniform vec3 uSunDir, uSunColor, uSkyHor, uFogColor, uHoleDir;
      uniform float uNightAmt, uHoleCos, uFogNear, uFogFar, uFogMix, uCloudAmt, uTime;
      uniform vec2 uHDims;
      varying vec3 vW; varying vec3 vDir;
      ${NOISE_GLSL}
      float hAt(vec2 uv){ return texture2D(uHeight, uv).r; }
      void main(){
        vec3 nrm = normalize(vDir);
        if (uHoleCos < 1.0 && dot(nrm, uHoleDir) > uHoleCos) discard;
        float lat = asin(clamp(nrm.y, -1.0, 1.0));
        float lon = atan(nrm.x, nrm.z);
        vec2 uvM = vec2(lon / 6.2831853 + 0.5, lat / 3.14159265 + 0.5);
        vec2 uvH = vec2(uvM.x, 1.0 - uvM.y);
        float hc = hAt(uvH);

        vec3 Npole = vec3(0.0, 1.0, 0.0);
        vec3 Nt = Npole - nrm * nrm.y;
        vec3 north = length(Nt) > 1e-4 ? normalize(Nt) : vec3(0.0, 0.0, 1.0);
        vec3 east = cross(north, nrm);
        float txW = 1.0 / uHDims.x, txH = 1.0 / uHDims.y;
        float dLonM = max(280.0, 6.2831853 * ${PLANET_R.toFixed(1)} * cos(lat) * txW);
        float dLatM = 3.14159265 * ${PLANET_R.toFixed(1)} * txH;
        float hE = 0.25 * (hAt(uvH + vec2(2.0 * txW, 0.0)) + hAt(uvH + vec2(3.0 * txW, 0.0)) + hAt(uvH + vec2(4.0 * txW, 0.0)) + hAt(uvH + vec2(5.0 * txW, 0.0)));
        float hW = 0.25 * (hAt(uvH - vec2(2.0 * txW, 0.0)) + hAt(uvH - vec2(3.0 * txW, 0.0)) + hAt(uvH - vec2(4.0 * txW, 0.0)) + hAt(uvH - vec2(5.0 * txW, 0.0)));
        float hN = 0.25 * (hAt(uvH - vec2(0.0, 2.0 * txH)) + hAt(uvH - vec2(0.0, 3.0 * txH)) + hAt(uvH - vec2(0.0, 4.0 * txH)) + hAt(uvH - vec2(0.0, 5.0 * txH)));
        float hS = 0.25 * (hAt(uvH + vec2(0.0, 2.0 * txH)) + hAt(uvH + vec2(0.0, 3.0 * txH)) + hAt(uvH + vec2(0.0, 4.0 * txH)) + hAt(uvH + vec2(0.0, 5.0 * txH)));
        float gx = (hE - hW) / (7.0 * dLonM), gz = (hN - hS) / (7.0 * dLatM);
        float slopeBase = length(vec2(gx, gz));

        // 逐像素程序化地表细节: 山脊脊线 + 岩理/林冠斑块 + 微法线 (不依赖底图分辨率)
        float detFade = 1.0 - smoothstep(0.0012, 0.0055, length(fwidth(nrm)));
        float r1 = 1.0 - abs(noise3d(nrm * 290.0) * 2.0 - 1.0);
        float r2 = 1.0 - abs(noise3d(nrm * 640.0 + 4.7) * 2.0 - 1.0);
        float ridgeNet = r1 * r2;
        float mottA = fbm3d(nrm * 210.0);
        float mottB = noise3d(nrm * 830.0);

        float seaM = 1.0 - smoothstep(-0.4, 1.1, hc);
        float landM = 1.0 - seaM;

        // 法线: 高度图宏观梯度 + 程序化岩脊细节法线
        // 平滑宏观地形法线 (宽 stencil 消除经线带状伪影; 山地肌理改由岩雪反照率呈现, 杜绝噪点豹纹法线)
        vec3 nBase = normalize(nrm - east * gx * 2.4 - north * gz * 2.4);
        vec3 nLand = nBase;

        // 海洋微浪法线 (距离远时自动淡出, 避免闪烁)
        float w0 = noise3d(nrm * 2100.0 + vec3(uTime * 0.05, 0.0, 0.0));
        float wE = noise3d((nrm + east * 0.0009) * 2100.0 + vec3(uTime * 0.05, 0.0, 0.0));
        float wN = noise3d((nrm + north * 0.0009) * 2100.0 + vec3(uTime * 0.05, 0.0, 0.0));
        float wAmp = 0.09 * detFade * seaM;
        vec3 nSea = normalize(nrm - east * (wE - w0) * wAmp * 12.0 - north * (wN - w0) * wAmp * 12.0);
        vec3 nSurf = normalize(mix(nLand, nSea, seaM));

        vec3 alb = texture2D(uMap, uvM).rgb;
        // 陆地色彩微观破块: 林冠斑块 / 山脊高光 / 岩壁冷暖
        float landTexK = 0.88 + 0.24 * (mottA - 0.5) * 2.0 + 0.12 * (mottB - 0.5);
        vec3 landAlb = alb * landTexK;
        // 宏观山链岩壁与山谷起伏 (让绿色大陆在太空也有地质肌理, 而非均匀绒布)
        float mtnSlope = smoothstep(0.012, 0.052, slopeBase) * smoothstep(120.0, 560.0, hc);
        vec3 mtnRock = mix(vec3(0.055, 0.060, 0.062), vec3(0.165, 0.152, 0.132), mottB);
        landAlb = mix(landAlb, mtnRock, mtnSlope * 0.78 * landM);
        // 干旱草原/萨瓦纳暖色调带 (低中海拔内陆, 噪声自然交错)
        float steppeM = smoothstep(0.56, 0.76, mottA + (mottB - 0.5) * 0.18) * smoothstep(30.0, 160.0, hc) * (1.0 - smoothstep(520.0, 900.0, hc)) * (1.0 - mtnSlope);
        landAlb = mix(landAlb, mix(landAlb, vec3(0.19, 0.165, 0.092), 0.62), steppeM * 0.65);
        // 高山雪顶 (破碎雪线 + 山脊积雪, 让太空看到立体雪山脉而非绿色圆饼)
        float snowCap = smoothstep(680.0, 1120.0, hc + (mottA - 0.5) * 380.0) * (1.0 - smoothstep(0.09, 0.22, slopeBase) * 0.55) * landM;
        landAlb = mix(landAlb, vec3(0.76, 0.79, 0.84), snowCap * 0.92);
        // 湿润深绿山林与干草暖原交错, 让大陆从太空有真实卫星色带层次
        float moistM = smoothstep(0.42, 0.24, mottA) * smoothstep(20.0, 180.0, hc) * (1.0 - mtnSlope) * (1.0 - snowCap);
        landAlb = mix(landAlb, landAlb * vec3(0.72, 0.92, 0.70), moistM * 0.48 * landM);
        landAlb *= 0.94 + 0.12 * ridgeNet;
        // 低海拔湿润盆地细河网 (仅在轨道/高空可见, 随距离近自动消隐)
        float rvN = 1.0 - abs(noise3d(nrm * 142.0 + vec3(2.3, 1.1, 0.7)) * 2.0 - 1.0);
        float riverM = smoothstep(0.978, 0.996, rvN) * landM * smoothstep(6.0, 45.0, hc) * (1.0 - smoothstep(380.0, 760.0, hc)) * (1.0 - mtnSlope) * smoothstep(0.42, 0.62, mottA) * detFade;
        landAlb = mix(landAlb, vec3(0.012, 0.042, 0.085), riverM * 0.70);
        float crestHi = smoothstep(0.55, 0.92, ridgeNet) * smoothstep(250.0, 1100.0, hc) * landM;
        landAlb = mix(landAlb, landAlb * vec3(1.20, 1.18, 1.14) + vec3(0.008, 0.008, 0.007), crestHi * 0.65);
        landAlb = mix(landAlb, landAlb * 0.88, smoothstep(0.55, 0.25, ridgeNet) * smoothstep(180.0, 800.0, hc) * 0.5 * landM);
        // 深海水色微调得更通透深邃, 浅滩保留卫星图碧蓝
        float depth = max(-hc, 0.0);
        vec3 deepOcean = mix(vec3(0.0035, 0.028, 0.125), alb, 0.62);
        vec3 seaAlb = mix(deepOcean, alb, clamp(exp(-depth / 130.0) * 1.2, 0.0, 1.0));

        vec3 V = normalize(cameraPosition - vW);
        float sunN = dot(nrm, uSunDir);
        float dayM = smoothstep(-0.10, 0.16, sunN);
        float sunLocalEl = dot(nrm, uSunDir); // 当地太阳高度正弦

        // 云影 (沿太阳切向投影)
        vec3 sunT = uSunDir - nrm * sunLocalEl;
        vec2 sunUVOff = vec2(0.0);
        if (length(sunT) > 1e-4) {
          vec3 st = normalize(sunT);
          sunUVOff = vec2(dot(st, east), dot(st, north)) * (0.0055 / 6.2831853);
        }
        float cl = texture2D(uCloud, uvH + sunUVOff + vec2(uTime * 0.0000015, 0.0)).r;
        float shadow = 1.0 - 0.23 * smoothstep(0.22, 0.86, cl) * clamp(uCloudAmt * 1.3, 0.0, 1.0) * dayM;

        float ndvS0 = max(dot(nSea, V), 0.0);
        float fresS = 0.025 + 0.975 * pow(1.0 - ndvS0, 5.0);
        vec3 skyRS = mix(vec3(0.05, 0.15, 0.36), uSkyHor * 0.55, 0.26);
        vec3 seaCol = seaAlb * (vec3(0.08, 0.12, 0.20) + uSunColor * max(dot(nSea, uSunDir), 0.0) * 1.30 * dayM * shadow);
        seaCol = mix(seaCol, skyRS * (0.20 + 0.78 * dayM), clamp(fresS * 0.55, 0.0, 0.56));
        vec3 H = normalize(uSunDir + V);
        // 镜面反射基于平滑球面法线 (微浪法线混叠会产生白色火球光斑, 真实地球日照反光是一片柔和椭圆光带)
        vec3 nSpec = normalize(mix(nrm, nSea, 0.15));
        float ndhS = max(dot(nSpec, H), 0.0);
        float spec = pow(ndhS, 380.0) * 0.14 + pow(ndhS, 40.0) * 0.010;
        seaCol += uSunColor * spec * smoothstep(0.0, 0.16, sunLocalEl) * (1.0 - cl * 0.85) * shadow;

        float ndlL = max(dot(nLand, uSunDir), 0.0);
        vec3 ambL = mix(vec3(0.018, 0.024, 0.048), vec3(0.26, 0.29, 0.34), dayM);
        vec3 landCol = landAlb * (ambL + uSunColor * ndlL * 1.28 * dayM * shadow);
        float twBand = exp(-pow(sunN / 0.11, 2.0));
        landCol += uSunColor * vec3(1.0, 0.48, 0.20) * twBand * 0.045 * landAlb * 2.2;
        vec3 col = mix(landCol, seaCol, seaM);

        // 夜景灯光 (晨昏线平滑过渡)
        vec3 nightL = texture2D(uNight, uvM).rgb;
        float nightMask = smoothstep(-0.26, -0.52, sunN);
        col += nightL * nightMask * 0.16;

        // 临边瑞利散射蓝弧 (紧贴星球边缘, 不给盘面内部蒙灰纱)
        float ndvS = max(dot(nrm, V), 0.0);
        float rimSoft = pow(1.0 - ndvS, 6.0);
        float rimTight = pow(1.0 - ndvS, 22.0);
        vec3 rayleigh = vec3(0.14, 0.38, 0.95);
        col = mix(col, rayleigh, rimSoft * 0.28 * smoothstep(-0.35, 0.25, sunN));
        col += rayleigh * rimTight * 0.28 * (0.2 + 0.8 * dayM);
        // 晨昏临边金橙霞带
        float sunsetLimb = exp(-pow(sunN / 0.13, 2.0)) * rimSoft;
        col += vec3(0.95, 0.38, 0.12) * sunsetLimb * 0.15;

        if (uFogMix > 0.001) {
          float fd = smoothstep(uFogNear, uFogFar, distance(vW, cameraPosition));
          col = mix(col, uFogColor, clamp(fd * uFogMix, 0.0, 1.0));
        }
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

/* ---------------- 曲面海水着色器 (测地极坐标网格, 精确贴合球面 R) ---------------- */
function makeWaterMaterial(T, fogUniforms) {
  const uniforms = THREE.UniformsUtils.merge([THREE.UniformsLib.fog, {
    uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Color(1, 1, 1) }, uSky: { value: new THREE.Color(0.6, 0.75, 0.9) },
    uZenith: { value: new THREE.Color(0.1, 0.25, 0.6) }, uNight: { value: 0 },
    uDeep: { value: new THREE.Color(0.022, 0.10, 0.18) }, uShallow: { value: new THREE.Color(0.09, 0.50, 0.50) },
    uHeightTex: { value: null }, uReflTex: { value: null }, uReflOn: { value: 0 },
    uReflMat: { value: new THREE.Matrix4() }, uIce: { value: 0 }, uCloudTex: { value: null },
    uLocalH: { value: null }, uWCenter: { value: new THREE.Vector3() },
    uWE: { value: new THREE.Vector3(1, 0, 0) }, uWN: { value: new THREE.Vector3(0, 0, 1) },
    uWHSpan: { value: 12000 }, uWHReady: { value: 0 },
    uWaterC: { value: new THREE.Vector3(0, 1, 0) }, uWaterE: { value: new THREE.Vector3(1, 0, 0) },
    uWaterN: { value: new THREE.Vector3(0, 0, -1) }, uR: { value: R },
  }]);
  uniforms.uHeightTex.value = T.hTex;
  uniforms.uCloudTex.value = T.cloudTex;
  void fogUniforms;
  return new THREE.ShaderMaterial({
    uniforms,
    fog: true,
    transparent: true,
    depthWrite: true,
    vertexShader: `
      uniform vec3 uWaterC, uWaterE, uWaterN; uniform float uR;
      varying vec3 vW; varying vec3 vDir; varying vec2 vLocal;
      #include <fog_pars_vertex>
      void main(){
        vec2 xz = position.xy; // (东米, 北米)
        float d = length(xz);
        vec3 dir;
        if (d < 1e-3) dir = uWaterC;
        else {
          float th = d / uR;
          dir = uWaterC * cos(th) + (uWaterE * xz.x + uWaterN * xz.y) * (sin(th) / d);
          dir = normalize(dir);
        }
        vec3 wp = dir * uR;
        vDir = dir; vW = wp; vLocal = xz;
        vec4 mvPosition = viewMatrix * vec4(wp, 1.0);
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: `
      uniform float uTime, uNight, uReflOn, uIce, uR;
      uniform vec3 uSunDir, uSunColor, uSky, uZenith, uDeep, uShallow;
      uniform sampler2D uHeightTex, uReflTex, uCloudTex, uLocalH;
      uniform vec3 uWCenter, uWE, uWN; uniform float uWHSpan, uWHReady;
      uniform mat4 uReflMat;
      varying vec3 vW; varying vec3 vDir; varying vec2 vLocal;
      #include <fog_pars_fragment>
      ${NOISE_GLSL}
      float wNoiseT(vec3 p){ return noise3d(p); }
      void main(){
        vec3 nrm0 = normalize(vDir);
        float lat = asin(clamp(nrm0.y, -1.0, 1.0));
        float lon = atan(nrm0.x, nrm0.z);
        vec2 uvH = vec2(lon / 6.2831853 + 0.5, 0.5 - lat / 3.14159265);
        float bedH = texture2D(uHeightTex, uvH).r;
        float depth = max(-bedH, 0.0);
        // 局部高精度水深图 (12km 跨度, ~47m/像素): 精确分辨几十米宽河道的真实深槽, 不再被 1km 全球图误判为浅滩
        vec3 relWH = vW - uWCenter;
        vec2 lWHuv = vec2(dot(relWH, uWE), dot(relWH, uWN)) / uWHSpan + 0.5;
        if (uWHReady > 0.01 && lWHuv.x > 0.0 && lWHuv.x < 1.0 && lWHuv.y > 0.0 && lWHuv.y < 1.0) {
          float dLoc = max(-texture2D(uLocalH, lWHuv).r, 0.0);
          float boxM = smoothstep(0.0, 0.08, lWHuv.x) * smoothstep(1.0, 0.92, lWHuv.x) * smoothstep(0.0, 0.08, lWHuv.y) * smoothstep(1.0, 0.92, lWHuv.y);
          depth = mix(depth, dLoc, boxM * uWHReady);
        }
        // 岸线细节扰动使泡沫线自然曲折 (消除高度图分辨率感)
        vec3 sp = nrm0 * uR;
        float shoreN = noise3d(sp * 0.035) * 0.6 + noise3d(sp * 0.11) * 0.4;
        float depthN = depth + (shoreN - 0.5) * 1.6;

        float distW = length(vW - cameraPosition);
        vec3 V = normalize(cameraPosition - vW);
        float camUp = max(dot(V, nrm0), 0.0);
        float t = uTime;
        float wAtt = 1.0 - smoothstep(4000.0, 26000.0, distW);
        // 多波段风浪 (世界球面 3D 噪声梯度 → 切向法线扰动)
        vec3 E = normalize(cross(vec3(0.0, 1.0, 0.0), nrm0) + vec3(1e-5, 0.0, 0.0));
        vec3 Nn = cross(nrm0, E);
        float e0 = noise3d(sp * 0.011 + vec3(t * 0.35, 0.0, t * 0.18));
        float ex = noise3d((sp + E * 1.2) * 0.011 + vec3(t * 0.35, 0.0, t * 0.18));
        float ez = noise3d((sp + Nn * 1.2) * 0.011 + vec3(t * 0.35, 0.0, t * 0.18));
        float f0 = noise3d(sp * 0.052 + vec3(t * 0.7, t * 0.3, -t * 0.4));
        float fx = noise3d((sp + E * 0.8) * 0.052 + vec3(t * 0.7, t * 0.3, -t * 0.4));
        float fz = noise3d((sp + Nn * 0.8) * 0.052 + vec3(t * 0.7, t * 0.3, -t * 0.4));
        float chop = (3.4 + 2.2 * (1.0 - smoothstep(0.0, 30.0, depth))) * (1.0 - uIce * 0.85);
        vec2 g2 = ((vec2(ex - e0, ez - e0) * 1.3) + (vec2(fx - f0, fz - f0) * 0.85) * wAtt) * chop;
        vec3 nW = normalize(nrm0 - E * g2.x - Nn * g2.y);

        // 深浅水色与近岸透射
        float shT = 1.0 - smoothstep(0.0, 32.0, depthN);
        vec3 body = mix(uDeep, uShallow, pow(shT, 1.65));
        body *= 0.88 + 0.24 * shoreN;
        // 冰面: 冰蓝玻璃质感
        body = mix(body, mix(vec3(0.38, 0.52, 0.62), vec3(0.68, 0.78, 0.86), shoreN), uIce * 0.85);

        // 天空/镜面反射
        vec3 Rdir = reflect(-V, nW);
        float rUp = clamp(dot(Rdir, normalize(vW)), 0.0, 1.0); // 局部天顶仰角 (球面上不能直接用世界 y)
        // 天空反射压饱和 (水面反射天空不是纯蓝漆, 而是带灰度的冷青蓝 + 天顶深蓝)
        vec3 skyRefl = mix(uSky * vec3(0.46, 0.55, 0.62), uZenith * vec3(0.72, 0.78, 0.88), clamp(rUp * 1.15, 0.0, 1.0));
        vec3 refl = skyRefl;
        if (uReflOn > 0.5) {
          vec4 rc = uReflMat * vec4(vW, 1.0);
          vec2 nTanR = vec2(dot(nW, E), dot(nW, Nn));
          vec2 ruv = rc.xy / max(rc.w, 1e-4) + nTanR * 0.028;
          vec3 rcCol = texture2D(uReflTex, clamp(ruv, vec2(0.003), vec2(0.997))).rgb;
          refl = mix(skyRefl, rcCol, 0.82);
        }
        float fres = 0.025 + 0.975 * pow(1.0 - camUp, 5.0);
        fres = mix(fres, 0.08 + 0.92 * pow(1.0 - camUp, 3.0), uIce * 0.5);
        float dayM = smoothstep(-0.10, 0.15, dot(nrm0, uSunDir));
        vec3 col = mix(body * (0.15 + 0.88 * dayM) * mix(vec3(1.0), uSunColor, 0.30), refl, clamp(fres * 0.62, 0.0, 0.62));
        // 太阳波光与月光碎金 (宽瓣碎银 + 窄瓣强闪光, 让河道像旧版一样有银色波光而不是一条蓝带)
        vec3 H = normalize(uSunDir + V);
        float ndh = max(dot(nW, H), 0.0);
        float spec = pow(ndh, 360.0) * 1.65 + pow(ndh, 110.0) * 0.14 + pow(ndh, 34.0) * 0.018;
        col += uSunColor * spec * smoothstep(0.0, 0.06, dot(nrm0, uSunDir)) * (1.0 - uIce * 0.7);
        // 岸边白沫浪线
        float foamBand = (1.0 - smoothstep(0.0, 1.6, depthN + (f0 - 0.5) * 0.8)) * smoothstep(-1.0, 0.1, depthN);
        float foamWave = 0.55 + 0.45 * sin(depthN * 4.5 - t * 2.1 + shoreN * 4.0);
        float foam = clamp(foamBand * foamWave * (1.0 - uIce) * 0.46, 0.0, 0.7);
        col = mix(col, vec3(0.88, 0.92, 0.95) * (0.22 + 0.85 * dayM), foam);
        float alpha = clamp(mix(0.62, 0.97, smoothstep(0.5, 16.0, depth)) + fres * 0.25, 0.0, 1.0);
        alpha *= smoothstep(-0.4, 1.2, depthN);
        if (uIce > 0.5) alpha = 0.98 * smoothstep(-1.2, 0.2, depthN);
        if (alpha < 0.015) discard;
        gl_FragColor = vec4(col, alpha);
        #include <fog_fragment>
      }`,
  });
}

/* ---------------- 云层壳 / 大气光晕 / 深空星场 ---------------- */
function makeCloudShellMaterial(T) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uCloud: { value: T.cloudTex }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(1, 1, 1) }, uSkyAmb: { value: new THREE.Color(0.35, 0.45, 0.62) },
      uAlpha: { value: 0.85 }, uRot: { value: 0 }, uTime: { value: 0 },
    },
    transparent: true, depthWrite: false, side: THREE.FrontSide,
    vertexShader: `
      varying vec3 vDir; varying vec3 vW;
      void main(){
        vDir = normalize(position);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform sampler2D uCloud; uniform vec3 uSunDir, uSunColor, uSkyAmb;
      uniform float uAlpha, uRot, uTime;
      varying vec3 vDir; varying vec3 vW;
      ${NOISE_GLSL}
      vec2 uvOf(vec3 r){ return vec2(atan(r.x, r.z) / 6.2831853 + 0.5, 0.5 - asin(clamp(r.y, -1.0, 1.0)) / 3.14159265); }
      float rawDens(vec3 r){
        vec4 cs = texture2D(uCloud, uvOf(r));
        float f1 = fbm3d(r * 46.0 + vec3(0.0, uTime * 0.002, 0.0));
        float n2 = noise3d(r * 145.0 + vec3(uTime * 0.003, 0.0, 0.0));
        float n3 = noise3d(r * 330.0);
        // 连续宏观云量 + 多尺度三维侵蚀 → 薄云半透、云团有内部明暗, 无硬边白贴纸
        return cs.r * 0.80 + (f1 - 0.5) * 0.36 + (cs.g - 0.5) * 0.18 + (n2 - 0.5) * 0.10 + (n3 - 0.5) * 0.04 + (cs.b - 0.5) * 0.10;
      }
      void main(){
        vec3 d = normalize(vDir);
        float cr = cos(uRot), sr = sin(uRot);
        vec3 rd = normalize(vec3(d.x * cr - d.z * sr, d.y, d.x * sr + d.z * cr));
        float raw = rawDens(rd);
        float dens = smoothstep(0.21, 0.82, raw);
        if (dens < 0.004) discard;

        // 沿太阳切向偏移采样 → 云体厚度自阴影 (向阳面雪白, 背光侧冷蓝灰)
        vec3 sunT = uSunDir - d * dot(uSunDir, d);
        vec3 rdS = normalize(rd + (length(sunT) > 1e-4 ? normalize(sunT) : vec3(1,0,0)) * 0.0072);
        float rawS = rawDens(rdS);
        float gradSun = clamp((raw - rawS) * 3.4, -1.0, 1.0); // 正值=向阳坡 (更亮)
        float puff = texture2D(uCloud, uvOf(rd)).b;

        vec3 V = normalize(cameraPosition - vW);
        vec3 Vray = normalize(vW - cameraPosition);
        float sunH = dot(d, uSunDir);
        float dayM = smoothstep(-0.16, 0.24, sunH);
        vec3 sunTint = mix(vec3(1.0, 0.52, 0.30), uSunColor, smoothstep(0.0, 0.35, sunH));

        float litK = clamp(0.45 + gradSun * 0.54 + (puff - 0.5) * 0.42 - dens * 0.12, 0.0, 1.0);
        vec3 litTop = mix(uSunColor, vec3(1.08, 1.08, 1.09), 0.45) * 1.15;
        litTop = mix(litTop * vec3(1.15, 0.88, 0.72), litTop, smoothstep(0.02, 0.28, sunH));
        vec3 shadeC = mix(uSkyAmb * 0.48, vec3(0.28, 0.34, 0.46), 0.45);
        vec3 cCol = mix(shadeC, litTop, litK) * (0.72 + 0.38 * (1.0 - dens * 0.65));
        // 阳光穿透薄云银边与前向散射
        float fwd = pow(max(dot(Vray, uSunDir), 0.0), 16.0);
        cCol += sunTint * fwd * (1.0 - dens * 0.85) * 0.20 * dayM;
        // 晨昏线金边
        float tw = exp(-pow(sunH / 0.085, 2.0));
        cCol = mix(cCol * vec3(1.08, 0.88, 0.82), cCol, dayM) + vec3(0.95, 0.42, 0.16) * tw * 0.11 * dens;
        cCol *= mix(1.0, 0.13, 1.0 - dayM); // 夜晚云系暗下

        float a = smoothstep(0.03, 0.95, dens) * mix(0.20, 0.92, smoothstep(0.08, 0.88, dens)) * uAlpha;
        // 临边自然消隐 (避免云壳边缘切出一圈硬线)
        a *= smoothstep(-0.10, 0.22, dot(d, V));
        gl_FragColor = vec4(cCol, clamp(a, 0.0, 0.98));
      }`,
  });
}

function makeAtmoHaloMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uR: { value: R },
      uOpacity: { value: 1.0 },
    },
    transparent: true, depthWrite: false, side: THREE.BackSide, blending: THREE.AdditiveBlending,
    vertexShader: `
      varying vec3 vW;
      void main(){
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }`,
    fragmentShader: `
      uniform vec3 uSunDir; uniform float uR, uOpacity;
      varying vec3 vW;
      void main(){
        vec3 ro = cameraPosition;
        vec3 rd = normalize(vW - cameraPosition);
        float tca = -dot(ro, rd);
        vec3 q = ro + rd * max(tca, 0.0);
        float hImp = length(q) - uR;
        if (hImp < -400.0) discard;
        vec3 qn = normalize(q);
        float sunD = dot(qn, uSunDir);
        float dayM = smoothstep(-0.26, 0.30, sunD);
        // 紧凑指数衰减 (标高约 1.6 km) → 纤细清澈瑞利蓝弧, 不糊成宽厚奶白圈
        float prof = exp(-max(hImp, 0.0) / 1250.0) * smoothstep(-300.0, 700.0, hImp);
        float outerSoft = exp(-pow(max(hImp, 0.0) / 3200.0, 2.0)) * 0.09;
        vec3 blue = vec3(0.11, 0.36, 1.0) * (0.32 + 0.88 * dayM);
        float tw = exp(-pow(sunD / 0.22, 2.0));
        vec3 col = mix(blue, vec3(1.0, 0.38, 0.14), tw * 0.72 * smoothstep(-0.5, 0.1, sunD));
        col = mix(col, vec3(0.05, 0.12, 0.38), (1.0 - dayM) * 0.85);
        gl_FragColor = vec4(col * (prof + outerSoft) * uOpacity * 1.15, 1.0);
      }`,
  });
}

function makeSpaceMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: { uSunDir: { value: new THREE.Vector3(0, 1, 0) }, uSunColor: { value: new THREE.Color(1, 0.95, 0.85) } },
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    vertexShader: `
      varying vec3 vDir;
      void main(){
        vDir = normalize(mat3(modelMatrix) * position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uSunDir, uSunColor;
      varying vec3 vDir;
      ${NOISE_GLSL}
      float starLayer(vec3 d, float scale, float thresh){
        vec3 p = d * scale;
        vec3 i = floor(p), f = fract(p) - 0.5;
        float h = p3hash(i);
        if (h < thresh) return 0.0;
        vec3 off = (vec3(p3hash(i + 1.3), p3hash(i + 7.7), p3hash(i + 13.1)) - 0.5) * 0.55;
        float dist = length(f - off);
        float br = pow((h - thresh) / (1.0 - thresh), 2.0);
        return exp(-dist * dist * 1650.0) * br + exp(-dist * dist * 120.0) * br * 0.06 * step(0.985, h);
      }
      void main(){
        vec3 d = normalize(vDir);
        vec3 col = vec3(0.0009, 0.0014, 0.0032); // 深邃纯黑太空底色
        // 遥远银河带: 极低亮度蓝紫星尘与尘埃暗带 (绝不画成灰色烟雾云)
        vec3 mwN = normalize(vec3(0.48, 0.78, -0.40));
        vec3 mwC = normalize(vec3(0.86, -0.22, 0.46));
        float gb = dot(d, mwN);
        float band = exp(-gb * gb * 56.0);
        float centerGlow = pow(max(dot(d, mwC), 0.0), 7.0);
        float fil = fbm3d(d * 38.0);
        float dust = smoothstep(0.45, 0.72, fbm3d(d * 70.0 + vec3(4.1))) * band;
        vec3 mwCol = mix(vec3(0.0022, 0.0030, 0.0070), vec3(0.0085, 0.0078, 0.0145), centerGlow) + vec3(0.0022, 0.0028, 0.0055) * fil;
        col += mwCol * band * (0.50 + fil * 0.7) * (1.0 - 0.82 * dust);
        col += vec3(0.0065, 0.0048, 0.0036) * centerGlow * band; // 银心微弱暖金
        // 四层星点, 大小与色温错落
        float s1 = starLayer(d, 195.0, 0.984) * 3.2;
        float s2 = starLayer(d, 390.0, 0.960) * 1.7;
        float s3 = starLayer(d, 780.0, 0.905) * (0.85 + band * 1.4);
        float tintH = p3hash(floor(d * 390.0));
        vec3 starTint = mix(vec3(0.68, 0.82, 1.0), vec3(1.0, 0.84, 0.64), tintH);
        col += starTint * (s1 + s2 + s3);
        // 太阳恒星盘与日冕
        float sd = dot(d, uSunDir);
        float corona = pow(max(sd, 0.0), 420.0) * 0.85 + pow(max(sd, 0.0), 6500.0) * 3.2;
        float disc = smoothstep(0.99991, 0.99996, sd) * 14.0;
        col += uSunColor * (corona + disc);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

/* ---------------- 极坐标测地圆盘 (海平面曲面水域) ---------------- */
function buildPolarWaterGeometry(rings = 112, sectors = 180, maxR = 48000) {
  const verts = [], idx = [];
  verts.push(0, 0, 0);
  for (let r = 1; r <= rings; r++) {
    const rad = maxR * Math.pow(r / rings, 2.15) + r * 1.5;
    for (let s = 0; s <= sectors; s++) {
      const a = (s / sectors) * Math.PI * 2;
      verts.push(Math.cos(a) * rad, Math.sin(a) * rad, 0);
    }
  }
  const row = sectors + 1;
  for (let s = 0; s < sectors; s++) {
    const b = 1 + s, c = 1 + s + 1;
    idx.push(0, b, c); // 在 (x, y=北, z=0) 平面需配合朝向: 后面按方向翻转
  }
  for (let r = 1; r < rings; r++) {
    const base0 = 1 + (r - 1) * row, base1 = 1 + r * row;
    for (let s = 0; s < sectors; s++) {
      const a = base0 + s, b = a + 1, c = base1 + s, d = c + 1;
      idx.push(a, c, b, b, c, d);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), maxR + 500);
  return g;
}

/* ---------------- 本地 LOD 瓦片索引 (含四边裙边, 自动校正外绕序) ---------------- */
const tileIdxCache = new Map();
function localTileIndex(segs) {
  if (tileIdxCache.has(segs)) return tileIdxCache.get(segs);
  const n = segs + 1, vc = n * n;
  const idx = [];
  for (let j = 0; j < segs; j++) for (let i = 0; i < segs; i++) {
    const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
    idx.push(a, b, c, b, d, c);
  }
  // 四条边的边界顶点序列: e=0 (j=0, i 递增), e=1 (i=segs, j 递增), e=2 (j=segs, i 递减), e=3 (i=0, j 递减)
  // 已数学验证全部 6 个立方体面 × 4 条边的外法线绕序均为 (t0, b0, t1), (t1, b0, b1)
  for (let e = 0; e < 4; e++) {
    for (let k = 0; k < segs; k++) {
      const t0 = vc + (e * n + k) * 2, b0 = t0 + 1, t1 = t0 + 2, b1 = t0 + 3;
      idx.push(t0, b0, t1, t1, b0, b1);
    }
  }
  const arr = new Uint16Array(idx);
  tileIdxCache.set(segs, arr);
  return arr;
}

export class PlanetWorld extends World {
  constructor(scene, renderer, planet) {
    super(scene, renderer);
    this.planet = planet;
    this.scene = scene;
    this.renderer = renderer;
    this.isPlanet = true;
    this.R = R;

    // 关闭平面水面与平面瓦片组
    this.water.visible = false;
    this.water.removeFromParent();
    this.terrainGroup.visible = false;
    this.terrainGroup.removeFromParent();

    this.pTerrainGroup = new THREE.Group();
    scene.add(this.pTerrainGroup);
    this.tileMap = new Map();
    this.buildQueue = [];
    this.lastTileCenter = new THREE.Vector3(1e9, 0, 0);
    this.lodTimer = 0;

    // 主地面材质与共享 uniform
    this.detailUniforms = {
      uDetail: { value: detailTexture() }, uRock: { value: rockTexture() },
      uAnchorP: { value: new THREE.Vector3(0, R, 0) },
      uAnchorE: { value: new THREE.Vector3(1, 0, 0) },
      uAnchorN: { value: new THREE.Vector3(0, 0, -1) },
      uCloudAmt: { value: 0.4 }, uCloudTh: { value: 0.55 },
      uSunDirW: { value: new THREE.Vector3(0, 1, 0) }, uHazeWarm: { value: new THREE.Color(0.8, 0.8, 0.8) },
    };
    this.pTerrainMat = makePlanetTerrainMaterial(this.detailUniforms);
    const maxAniso = renderer ? Math.min(16, renderer.capabilities.getMaxAnisotropy()) : 8;
    this.detailUniforms.uDetail.value.anisotropy = maxAniso;
    this.detailUniforms.uRock.value.anisotropy = maxAniso;
    this.detailUniforms.uDetail.value.needsUpdate = true;
    this.detailUniforms.uRock.value.needsUpdate = true;

    // 实例化对象重挂到星球根下, 原点固定 (矩阵写绝对星球坐标)
    this.cellCache = new Map();
    this.cellCacheMax = 1500;
    this.carsSphere = [];
    // 固定格子散布状态: 已生成格子 / 按瓦片索引 / 待生成队列 / 脏瓦片
    this.scat = {
      cells: new Map(), byTile: new Map(), pending: [], blocked: [], pIdx: 0,
      center: new THREE.Vector3(1e9, 0, 0), dirtyTiles: new Set(),
    };
    this.scatCats = new Map(); // InstancedMesh -> 槽位池 { count, owner, pos, dir, obj, dMin, dMax }
    this.ownCache = { tree: {}, far: {}, prop: {} };
    this.pSnowW = 0;

    // 预构建 10 座真实球面机场 (独立切平面朝向, 不调用平面 update)
    this.airports = [];
    for (const ap of planet.sites) {
      const af = new AirportField(ap);
      const D = new THREE.Vector3(ap.dirX, ap.dirY, ap.dirZ).normalize();
      const E = new THREE.Vector3(ap.Eap.x, ap.Eap.y, ap.Eap.z).normalize();
      const N = new THREE.Vector3(ap.Nap.x, ap.Nap.y, ap.Nap.z).normalize();
      const m = new THREE.Matrix4().makeBasis(E, D, N.clone().negate());
      af.group.quaternion.setFromRotationMatrix(m);
      af.group.position.copy(D).multiplyScalar(R + ap.y);
      af.group.visible = false;
      scene.add(af.group);
      this.airports.push({ ap, field: af, cosNear: Math.cos(24000 / R), d: D, e: E, n: N });
    }
    // 移除并释放 super() 创建的平面机场, 不再使用 super.setScene
    if (this.airportField) { this.airportField.dispose(this.scene); this.airportField = null; }
    // 平面水与旧地形材质已移除, 给夜景窗户材质提供柔和自发光基色
    this.oceanGroup.visible = true;

    // 临时数学对象
    this._v1 = new THREE.Vector3(); this._v2 = new THREE.Vector3(); this._v3 = new THREE.Vector3();
    this._v4 = new THREE.Vector3(); this._up = new THREE.Vector3(0, 1, 0);
    this._q1 = new THREE.Quaternion(); this._q2 = new THREE.Quaternion(); this._q3 = new THREE.Quaternion();
    this._e1 = new THREE.Euler(0, 0, 0, 'XYZ');
    this._m4 = new THREE.Matrix4(); this._sV = new THREE.Vector3(); this._pV = new THREE.Vector3();
    this._col = new THREE.Color();
    this._colArr = [0, 0, 0]; this._w7 = new Float32Array(7); this._dom = new Float32Array(4);
    this._tmp2 = [0, 0]; this._dirTmp = { x: 0, y: 0, z: 0 };

    // 高细节程序化贴图交叉树 (2 竖片 + 2 斜交水平冠幅片 = 8 三角面/棵): 自带树干/叶簇色彩层次与 alphaTest 树叶剪影阴影
    const crossGeo = makePlanetCrossGeometry(1.06);
    const farCrossGeo = makeFarCanopyGeometry();
    this.crossTreeGeo = crossGeo;
    const treeTex = {
      spruce: spruceTexture(), larch: larchTexture(), birch: birchTexture(),
      broadleaf: broadleafTexture(), snowspruce: snowSpruceTexture(), palm: palmTexture(),
    };
    const treeAlpha = { spruce: 0.30, larch: 0.26, birch: 0.30, broadleaf: 0.30, snowspruce: 0.28, palm: 0.30 };
    const crossMats = {}, crossDepth = {};
    for (const name of Object.keys(treeTex)) {
      const tex = treeTex[name], at = treeAlpha[name];
      const mt = new THREE.MeshLambertMaterial({ map: tex, alphaTest: at, side: THREE.DoubleSide });
      addPlanetTreeMaterial(mt, this.treeTime, name);
      crossMats[name] = mt;
      crossDepth[name] = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: tex, alphaTest: at, side: THREE.DoubleSide });
    }
    this.crossTreeMats = crossMats;
    const NEAR_CAP = { spruce: 170000, larch: 80000, birch: 60000, broadleaf: 170000, snowspruce: 80000, palm: 30000 };
    const FAR_CAP = { broadleaf: 180000, spruce: 200000 };
    const makeSlot = (store, name, cap, isFar, visInit) => {
      const old = store[name];
      if (old) this.scene.remove(old);
      const mesh = new THREE.InstancedMesh(isFar ? farCrossGeo : crossGeo, crossMats[name], cap);
      mesh.name = name;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.count = 0;
      mesh.visible = visInit;
      mesh.castShadow = !isFar;
      mesh.receiveShadow = false; // 交叉竖片不接收阴影, 避免十字片互投矩形死黑; 地面接收树叶剪影投影
      if (!isFar) mesh.customDepthMaterial = crossDepth[name];
      this.scene.add(mesh);
      this._col.setRGB(1, 1, 1); mesh.setColorAt(0, this._col);
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
      store[name] = mesh;
    };
    for (const name of Object.keys(NEAR_CAP)) {
      makeSlot(this.inst, name, NEAR_CAP[name], false, true);
      makeSlot(this.instB, name, NEAR_CAP[name], false, false);
    }
    // 预计算线性空间调色板 RGB 三元组 (避免每棵树 setHex 重复做 pow)
    this._treeTints = {};
    for (const k in PLANET_TREE_TINT_HEX) {
      const arr = PLANET_TREE_TINT_HEX[k], out = new Float32Array(arr.length * 3), cc = new THREE.Color();
      for (let i = 0; i < arr.length; i++) { cc.setHex(arr[i], THREE.SRGBColorSpace); out[i * 3] = cc.r; out[i * 3 + 1] = cc.g; out[i * 3 + 2] = cc.b; }
      this._treeTints[k] = out;
    }
    this.farInst = {}; this.farInstB = {};
    for (const name of ['broadleaf', 'spruce']) {
      makeSlot(this.farInst, name, FAR_CAP[name], true, false);
      makeSlot(this.farInstB, name, FAR_CAP[name], true, false);
    }

    // 预计算局部 LOD 瓦片索引元数据 (6 × 128 × 128 = 98304)
    this._buildPatchTable();
    this.shellReady = false;
    this.textures = null;
    this.flightMode = false;
    this.orbitFactor = 1;
  }

  /* ================= 纹理与全球壳体初始化 (buildSurfaceData 后调用) ================= */
  initGlobalMeshes() {
    if (this.shellReady) return;
    const p = this.planet, maps = p.maps;
    const mapTex = new THREE.CanvasTexture(p.mapCanvas);
    mapTex.colorSpace = THREE.SRGBColorSpace;
    mapTex.wrapS = THREE.RepeatWrapping; mapTex.wrapT = THREE.ClampToEdgeWrapping;
    mapTex.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy());
    mapTex.minFilter = THREE.LinearMipmapLinearFilter;
    mapTex.needsUpdate = true;

    const nightTex = new THREE.CanvasTexture(p.nightCanvas);
    nightTex.colorSpace = THREE.SRGBColorSpace;
    nightTex.wrapS = THREE.RepeatWrapping; nightTex.wrapT = THREE.ClampToEdgeWrapping;
    nightTex.needsUpdate = true;

    const SW = maps.hSize[0], SH = maps.hSize[1];
    const hTex = new THREE.DataTexture(p.halfHeightData, SW, SH, THREE.RedFormat, THREE.HalfFloatType);
    hTex.minFilter = hTex.magFilter = THREE.LinearFilter;
    hTex.wrapS = THREE.RepeatWrapping; hTex.wrapT = THREE.ClampToEdgeWrapping;
    hTex.needsUpdate = true;

    const CW = maps.cloudSize[0], CH = maps.cloudSize[1];
    const cloudTex = new THREE.DataTexture(p.cloudBytes, CW, CH, THREE.RGBAFormat);
    cloudTex.colorSpace = THREE.NoColorSpace; // 数据贴图 (R 覆盖 / G 侵蚀细节 / B 厚度), 绝不做 sRGB 解码
    cloudTex.wrapS = THREE.RepeatWrapping; cloudTex.wrapT = THREE.ClampToEdgeWrapping;
    cloudTex.minFilter = THREE.LinearMipmapLinearFilter;
    cloudTex.magFilter = THREE.LinearFilter;
    cloudTex.generateMipmaps = true;
    cloudTex.anisotropy = 4;
    cloudTex.needsUpdate = true;
    this.textures = { mapTex, nightTex, hTex, cloudTex, hSize: [SW, SH] };

    // 1) 全球壳体 (6 个面独立 Mesh 以便视锥剔除)
    this.shellMat = makeShellMaterial(this.textures);
    this.shellGroup = new THREE.Group();
    const S = 128;
    for (const f of CUBE_FACES) {
      const geo = this._cubeFaceGeo(f, S, true);
      const m = new THREE.Mesh(geo, this.shellMat);
      m.matrixAutoUpdate = false; m.updateMatrix();
      this.shellGroup.add(m);
    }
    this.scene.add(this.shellGroup);

    // 2) 曲面水域 (极坐标测地圆盘)
    this.waterMat = makeWaterMaterial(this.textures);
    {
      const LH = 256, LHSPAN = 12000;
      this.localHSize = LH; this.localHSpan = LHSPAN;
      this.localHData = new Uint16Array(LH * LH);
      const h0 = THREE.DataUtils.toHalfFloat(-40);
      for (let i = 0; i < LH * LH; i++) this.localHData[i] = h0;
      const localHTex = new THREE.DataTexture(this.localHData, LH, LH, THREE.RedFormat, THREE.HalfFloatType);
      localHTex.minFilter = localHTex.magFilter = THREE.LinearFilter;
      localHTex.wrapS = localHTex.wrapT = THREE.ClampToEdgeWrapping;
      localHTex.needsUpdate = true;
      const wu0 = this.waterMat.uniforms;
      wu0.uLocalH.value = localHTex; wu0.uWHSpan.value = LHSPAN; wu0.uWHReady.value = 0;
      this.localHTex = localHTex;
      this._lhJob = null; this._lhCenterN = null;
    }
    this.pWater = new THREE.Mesh(buildPolarWaterGeometry(112, 180, 48000), this.waterMat);
    this.pWater.frustumCulled = false;
    this.pWater.renderOrder = 1;
    this.scene.add(this.pWater);
    // 平面倒影资源
    this.reflRT = null;
    this.reflCam = new THREE.PerspectiveCamera();
    this._reflTexMat = new THREE.Matrix4();
    this._reflPlane = new THREE.Plane();
    this._clipLocal = new THREE.Vector4();
    this._q4 = new THREE.Vector4();

    // 3) 云层壳 (半径 R + 3.4 km)
    this.cloudMat = makeCloudShellMaterial(this.textures);
    this.cloudShell = new THREE.Mesh(new THREE.SphereGeometry(R + 3400, 160, 112), this.cloudMat);
    this.cloudShell.renderOrder = 4;
    this.cloudShell.frustumCulled = false;
    this.scene.add(this.cloudShell);

    // 4) 大气光晕 (半径 R * 1.06, 背面绘制靠深度测试自然形成临边环带)
    this.haloMat = makeAtmoHaloMaterial();
    this.halo = new THREE.Mesh(new THREE.SphereGeometry(R * 1.045, 144, 96), this.haloMat);
    this.halo.renderOrder = 6;
    this.halo.frustumCulled = false;
    this.scene.add(this.halo);

    // 5) 深空星场 (跟随相机, 最先绘制且不写深度, 星球本体自然遮挡星空)
    this.spaceMat = makeSpaceMaterial();
    this.spaceDome = new THREE.Mesh(new THREE.SphereGeometry(2.6e6, 48, 32), this.spaceMat);
    this.spaceDome.renderOrder = -5;
    this.spaceDome.frustumCulled = false;
    this.scene.add(this.spaceDome);

    this.shellReady = true;
  }

  _cubeFaceGeo(face, segs, sampleHeight) {
    const n = segs + 1;
    const pos = new Float32Array(n * n * 3);
    const nrm = new Float32Array(n * n * 3);
    const idx = new Uint16Array(segs * segs * 6);
    const fN = face.N, fU = face.U, fV = face.V;
    const hArr = this.planet.heightArray, SW = (this.planet.maps ? this.planet.maps.hSize[0] : 1536), SH = (this.planet.maps ? this.planet.maps.hSize[1] : 768);
    const hSample = (x, y, z) => {
      const lat = Math.asin(clamp(y, -1, 1)), lon = Math.atan2(x, z);
      const fx = ((lon / (Math.PI * 2) + 0.5) % 1 + 1) % 1 * SW - 0.5;
      const fy = clamp((0.5 - lat / Math.PI) * SH - 0.5, 0, SH - 1.001);
      const x0 = Math.floor(fx), y0 = Math.floor(fy);
      const tx = fx - x0, ty = fy - y0;
      const xa = (x0 + SW) % SW, xb = (x0 + 1) % SW;
      const h00 = hArr[y0 * SW + xa], h10 = hArr[y0 * SW + xb];
      const h01 = hArr[(y0 + 1) * SW + xa], h11 = hArr[(y0 + 1) * SW + xb];
      return lerp(lerp(h00, h10, tx), lerp(h01, h11, tx), ty);
    };
    let p = 0;
    for (let j = 0; j < n; j++) {
      const v = -1 + (2 * j) / segs;
      for (let i = 0; i < n; i++) {
        const u = -1 + (2 * i) / segs;
        let x = fN[0] + u * fU[0] + v * fV[0];
        let y = fN[1] + u * fU[1] + v * fV[1];
        let z = fN[2] + u * fU[2] + v * fV[2];
        const il = 1 / Math.hypot(x, y, z); x *= il; y *= il; z *= il;
        const h = sampleHeight ? hSample(x, y, z) : 0;
        const rr = R + h - (sampleHeight ? 12 : 0);
        pos[p] = x * rr; nrm[p] = x;
        pos[p + 1] = y * rr; nrm[p + 1] = y;
        pos[p + 2] = z * rr; nrm[p + 2] = z;
        p += 3;
      }
    }
    let k = 0;
    for (let j = 0; j < segs; j++) for (let i = 0; i < segs; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      idx[k++] = a; idx[k++] = b; idx[k++] = c;
      idx[k++] = b; idx[k++] = d; idx[k++] = c;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    return g;
  }

  /* ================= 局部 LOD 瓦片管理 ================= */
  _buildPatchTable() {
    const NP = 6 * PATCH_N * PATCH_N;
    this.pCount = NP;
    this.pCenter = new Float32Array(NP * 3);
    this.pU0 = new Float32Array(NP); this.pV0 = new Float32Array(NP);
    this.pHalfArc = new Float32Array(NP);
    const F = PATCH_N, step = 2 / F;
    const tmp = { x: 0, y: 0, z: 0 };
    for (let f = 0; f < 6; f++) {
      const { N, U, V } = CUBE_FACES[f];
      for (let iy = 0; iy < F; iy++) {
        for (let ix = 0; ix < F; ix++) {
          const k = f * F * F + iy * F + ix;
          const uc = -1 + (ix + 0.5) * step, vc = -1 + (iy + 0.5) * step;
          let x = N[0] + uc * U[0] + vc * V[0];
          let y = N[1] + uc * U[1] + vc * V[1];
          let z = N[2] + uc * U[2] + vc * V[2];
          const il = 1 / Math.hypot(x, y, z); x *= il; y *= il; z *= il;
          this.pCenter[k * 3] = x; this.pCenter[k * 3 + 1] = y; this.pCenter[k * 3 + 2] = z;
          this.pU0[k] = -1 + ix * step; this.pV0[k] = -1 + iy * step;
          // 用四角最大角距作为覆盖半径上界
          let maxA = 0;
          for (const [uu, vv] of [[-1 + ix * step, -1 + iy * step], [-1 + (ix + 1) * step, -1 + iy * step], [-1 + ix * step, -1 + (iy + 1) * step], [-1 + (ix + 1) * step, -1 + (iy + 1) * step]]) {
            let cx = N[0] + uu * U[0] + vv * V[0], cy = N[1] + uu * U[1] + vv * V[1], cz = N[2] + uu * U[2] + vv * V[2];
            const cl = 1 / Math.hypot(cx, cy, cz); cx *= cl; cy *= cl; cz *= cl;
            const ang = Math.acos(clamp(x * cx + y * cy + z * cz, -1, 1));
            if (ang > maxA) maxA = ang;
          }
          this.pHalfArc[k] = maxA * R;
          void tmp;
        }
      }
    }
    this.patchFaceN = CUBE_FACES.map(f => new THREE.Vector3(...f.N));
    this.patchFaceU = CUBE_FACES.map(f => new THREE.Vector3(...f.U));
    this.patchFaceV = CUBE_FACES.map(f => new THREE.Vector3(...f.V));
  }

  _targetSegs(dCenter, q = this.quality) {
    if (q === 'low') return dCenter < 2200 ? 48 : dCenter < 5000 ? 32 : dCenter < 10500 ? 18 : 10;
    if (q === 'medium') return dCenter < 2500 ? 72 : dCenter < 5400 ? 48 : dCenter < 11000 ? 26 : 14;
    return dCenter < 2600 ? 96 : dCenter < 5500 ? 60 : dCenter < 10500 ? 32 : dCenter < 17000 ? 18 : 10;
  }

  // 直接对当前渲染中的瓦片三角形做精确重心高度插值 (树根/建筑严格贴合可见网格, 不随连续高度场与网格插值差悬空)
  meshGroundHeight(nx, ny, nz) {
    const v = this._tileGroundHeightOrNull(nx, ny, nz);
    return v !== null ? v : this.planet.heightAt(nx, ny, nz);
  }

  _tileGroundHeightOrNull(nx, ny, nz) {
    // CUBE_FACES 为标准 ±X/±Y/±Z 轴面 → 主分量直接选面 (省去 6 次点积循环, 坡度三点采样每棵树调用频繁)
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    const bestF = ax >= ay && ax >= az ? (nx >= 0 ? 0 : 1) : ay >= ax && ay >= az ? (ny >= 0 ? 2 : 3) : (nz >= 0 ? 4 : 5);
    const { U, V } = CUBE_FACES[bestF];
    const dn = ax >= ay && ax >= az ? ax : ay >= ax && ay >= az ? ay : az;
    const u = (U[0] * nx + U[1] * ny + U[2] * nz) / dn;
    const v = (V[0] * nx + V[1] * ny + V[2] * nz) / dn;
    const step = 2 / PATCH_N;
    const ix = clamp(Math.floor((u + 1) / step), 0, PATCH_N - 1);
    const iy = clamp(Math.floor((v + 1) / step), 0, PATCH_N - 1);
    const t = this.tileMap.get(bestF * PATCH_N * PATCH_N + iy * PATCH_N + ix);
    if (!t || !t.H) return null;
    const segs = t.segs, m = segs + 3;
    let gx = (u - t.u0) / (t.u1 - t.u0) * segs;
    let gy = (v - t.v0) / (t.v1 - t.v0) * segs;
    gx = clamp(gx, 0, segs - 1e-5); gy = clamp(gy, 0, segs - 1e-5);
    const ii = Math.floor(gx), jj = Math.floor(gy);
    const fx = gx - ii, fy = gy - jj;
    const iA = (jj + 1) * m + (ii + 1), iB = iA + 1, iC = iA + m, iD = iC + 1;
    const H = t.H;
    if (fx + fy <= 1) return H[iA] + (H[iB] - H[iA]) * fx + (H[iC] - H[iA]) * fy;
    return H[iB] * (1 - fy) + H[iD] * (fx + fy - 1) + H[iC] * (1 - fx);
  }

  // 仅用于坡度启发式判断: 瓦片内精确取网格高度; 瓦片未建成区直接精确 heightAt (11m 间距有限差分必须精确, 不可粗格缓存)
  _slopeGroundHeight(nx, ny, nz) {
    const v = this._tileGroundHeightOrNull(nx, ny, nz);
    return v !== null ? v : this.planet.heightAt(nx, ny, nz);
  }

  // 瓦片 LOD 升级后, 仅把落在该瓦片内的格子同步重贴到新网格高度 (见 _reseatDirtyTiles)

  // 一次性完整构建一个瓦片 job 的全部顶点/法线/颜色/属性 (用于初始瓦片, 绝不产生退化占位)
  _buildJobFull(j) {
    this._buildJobRows(j, 0, j.m, true);
    j.stage = 1; j.vRow = 0; j.done = false;
    while (!j.done) this._buildJobSlice(j, 1e7);
    return j;
  }

  updateTerrainTiles(nPlayer, realT, budgetMs = 8) {
    const R_ACT = 24000;
    const forceRebuild = budgetMs === 0;
    this.lodTimer += 1;
    // nPlayer 为单位球面方向向量, 阈值须用单位弦长平方 (700m 弧长对应 (700/R)^2), 而非米平方!
    const ndX = nPlayer.x, ndY = nPlayer.y, ndZ = nPlayer.z;
    const nIl = 1 / (Math.hypot(ndX, ndY, ndZ) || 1);
    const ux = ndX * nIl, uy = ndY * nIl, uz = ndZ * nIl;
    const dxT = ux - this.lastTileCenter.x, dyT = uy - this.lastTileCenter.y, dzT = uz - this.lastTileCenter.z;
    const moveSq = dxT * dxT + dyT * dyT + dzT * dzT;
    const trigSq = (700 / R) * (700 / R);
    if (moveSq > trigSq || this._lodDirty || forceRebuild) {
      this._lodDirty = false;
      this.lastTileCenter.set(ux, uy, uz);
      const cosMax = Math.cos((R_ACT + 4500) / R);
      const desired = new Map();
      // 只扫描玩家附近的瓦片索引包围盒 (98,304 块中仅检查约 ~4k 块, 且用精确球面角距过滤)
      const step = 2 / PATCH_N, thArc = (R_ACT + 6000) / R;
      for (let f = 0; f < 6; f++) {
        const N = CUBE_FACES[f].N, U = CUBE_FACES[f].U, V = CUBE_FACES[f].V;
        const dn = N[0] * ux + N[1] * uy + N[2] * uz;
        if (dn < 0.42) continue;
        const alpha = Math.acos(clamp(dn, -1, 1));
        const beta = Math.min(1.50, alpha + thArc);
        const radTan = Math.tan(beta), ucTan = Math.tan(alpha);
        const du0 = U[0] * ux + U[1] * uy + U[2] * uz, dv0 = V[0] * ux + V[1] * uy + V[2] * uz;
        // 玩家在该面切平面上的粗略中心 (gnomonic)
        const uc0 = du0 / dn, vc0 = dv0 / dn;
        const halfU = Math.min(1.0, radTan + ucTan + 0.05);
        const ix0 = Math.max(0, Math.floor((uc0 - halfU + 1) / step)), ix1 = Math.min(PATCH_N - 1, Math.floor((uc0 + halfU + 1) / step));
        const iy0 = Math.max(0, Math.floor((vc0 - halfU + 1) / step)), iy1 = Math.min(PATCH_N - 1, Math.floor((vc0 + halfU + 1) / step));
        for (let iy = iy0; iy <= iy1; iy++) {
          for (let ix = ix0; ix <= ix1; ix++) {
            const k = f * PATCH_N * PATCH_N + iy * PATCH_N + ix;
            const dot = ux * this.pCenter[k * 3] + uy * this.pCenter[k * 3 + 1] + uz * this.pCenter[k * 3 + 2];
            if (dot < cosMax) continue;
            const dCenter = Math.acos(clamp(dot, -1, 1)) * R;
            const dEdge = Math.max(0, dCenter - this.pHalfArc[k]);
            if (dEdge > R_ACT) continue;
            desired.set(k, { segs: this._targetSegs(dCenter, this.quality), dCenter, dEdge });
          }
        }
      }
      this._desiredMap = desired;
      for (const [k, t] of this.tileMap) {
        if (!desired.has(k)) {
          this.pTerrainGroup.remove(t.mesh);
          t.mesh.geometry.dispose();
          this.tileMap.delete(k);
          if (this.scat) this.scat.dirtyTiles.add(k);
        }
      }
      // 已有瓦片若目标 LOD 改变, 或缺失的瓦片, 统一登记到待创建 / 待升级队列
      const upgrades = new Map();
      for (const it of this.buildQueue) {
        const d = desired.get(it.key);
        if (d && it.segs === d.segs) { it.prio = d.dEdge - 400; upgrades.set(it.key, it); }
      }
      this.buildQueue = [];
      const newOnes = [];
      for (const [k, d] of desired) {
        const cur = this.tileMap.get(k);
        if (cur) {
          if (cur.segs !== d.segs) upgrades.set(k, { key: k, segs: d.segs, prio: d.dEdge - 400 });
        } else {
          newOnes.push({ key: k, segs: d.segs, prio: d.dCenter, init: true });
        }
      }
      for (const u of upgrades.values()) {
        const cur = this.tileMap.get(u.key);
        if (cur && cur.segs !== u.segs) cur.pendingSegs = u.segs;
      }
      const list = [...upgrades.values()];
      for (const n of newOnes) list.push({ key: n.key, segs: n.segs, prio: n.prio, init: true });
      // 距离排序优先建玩家脚下与正前方瓦片; 统一由增量 _buildJobSlice 分帧构建 (杜绝单块 200ms 主线程冻结)
      list.sort((a, b) => a.prio - b.prio);
      this.buildQueue = list;
      this.initQueue = [];
    }

    // 新建瓦片与 LOD 升级全部走分片增量任务: 每帧严格受 budgetMs 限制, 单块瓦片跨多帧完成
    if (this.buildQueue.length) {
      const tStart = performance.now();
      let guard = 0;
      while (this.buildQueue.length && (performance.now() - tStart < budgetMs || guard === 0) && guard++ < 12) {
        const item = this.buildQueue[0];
        const target = this._desiredMap ? this._desiredMap.get(item.key) : null;
        const cur = this.tileMap.get(item.key);
        if (target && target.segs !== item.segs) {
          // 目标 LOD 已变化: 按新目标重建 (替换旧 job)
          item.segs = target.segs; item.job = null;
        }
        if (cur && cur.segs === item.segs && cur.pendingSegs !== item.segs) {
          // 已有同规格瓦片 (例如刚被 prewarm 同步建好), 无需重复构建
          this.buildQueue.shift();
          continue;
        }
        if (!item.job) item.job = this._newTileJob(item.key, item.segs);
        const rem = budgetMs - (performance.now() - tStart);
        this._buildJobSlice(item.job, Math.max(1.2, rem));
        if (item.job.done) {
          const newTile = this._jobToTile(item.job); // 内部已 add 到 pTerrainGroup
          newTile.pendingSegs = 0;
          if (cur) { this.pTerrainGroup.remove(cur.mesh); cur.mesh.geometry.dispose(); }
          this.tileMap.set(item.key, newTile);
          if (this.scat) this.scat.dirtyTiles.add(item.key);
          this.buildQueue.shift();
        }
      }
    }
    void realT;
  }

  _newTileJob(key, segs) {
    const f = Math.floor(key / (PATCH_N * PATCH_N));
    const rem = key % (PATCH_N * PATCH_N);
    const iy = Math.floor(rem / PATCH_N), ix = rem % PATCH_N;
    const step = 2 / PATCH_N;
    const u0 = -1 + ix * step, v0 = -1 + iy * step, u1 = u0 + step, v1 = v0 + step;
    const m = segs + 3, n = segs + 1, vc = n * n, vTot = vc + 8 * (segs + 1);
    const cx = this.pCenter[key * 3], cy = this.pCenter[key * 3 + 1], cz = this.pCenter[key * 3 + 2];
    const hC = this.planet.heightAt(cx, cy, cz);
    const ox = cx * (R + hC), oy = cy * (R + hC), oz = cz * (R + hC);
    return {
      key, f, ix, iy, segs, u0, v0, u1, v1, m, n, vc, vTot,
      ox, oy, oz, cx, cy, cz, nextRow: 0, vRow: 0,
      H: new Float32Array(m * m),
      WX: new Float32Array(m * m), WY: new Float32Array(m * m), WZ: new Float32Array(m * m),
      positions: new Float32Array(vTot * 3), normals: new Float32Array(vTot * 3),
      colors: new Float32Array(vTot * 3), shades: new Float32Array(vTot),
      aH: new Float32Array(vTot), aDom: new Float32Array(vTot * 4),
      aW0: new Float32Array(vTot * 4), aW1: new Float32Array(vTot * 4),
      minH: Infinity, maxH: -Infinity, done: false, stage: 0,
    };
  }

  _jobUVDir(j, gi, gj) {
    // gi, gj ∈ [0..m-1] 带 1 圈外扩 halo 的格点索引
    const u = j.u0 + ((gi - 1) / j.segs) * (j.u1 - j.u0);
    const v = j.v0 + ((gj - 1) / j.segs) * (j.v1 - j.v0);
    const fn = this.patchFaceN[j.f], fu = this.patchFaceU[j.f], fv = this.patchFaceV[j.f];
    let x = fn.x + u * fu.x + v * fv.x, y = fn.y + u * fu.y + v * fv.y, z = fn.z + u * fu.z + v * fv.z;
    const il = 1 / Math.hypot(x, y, z);
    return [x * il, y * il, z * il];
  }

  _buildJobRows(j, r0, r1, all) {
    const pl = this.planet, m = j.m;
    const dOut = this._dirTmp;
    for (let gj = r0; gj < r1; gj++) {
      const row = gj * m;
      for (let gi = 0; gi < m; gi++) {
        const u = j.u0 + ((gi - 1) / j.segs) * (j.u1 - j.u0);
        const v = j.v0 + ((gj - 1) / j.segs) * (j.v1 - j.v0);
        const fn = this.patchFaceN[j.f], fu = this.patchFaceU[j.f], fv = this.patchFaceV[j.f];
        let px0 = fn.x + u * fu.x + v * fv.x, py0 = fn.y + u * fu.y + v * fv.y, pz0 = fn.z + u * fu.z + v * fv.z;
        const il = 1 / (Math.sqrt(px0 * px0 + py0 * py0 + pz0 * pz0) || 1);
        const dx = px0 * il, dy = py0 * il, dz = pz0 * il;
        const h = pl.heightAt(dx, dy, dz);
        if (h < j.minH) j.minH = h; if (h > j.maxH) j.maxH = h;
        j.H[row + gi] = h;
        const rr = R + h;
        j.WX[row + gi] = dx * rr; j.WY[row + gi] = dy * rr; j.WZ[row + gi] = dz * rr;
      }
    }
    void all; void dOut;
  }

  _buildJobSlice(j, budgetMs) {
    const t0 = performance.now();
    const m = j.m, pl = this.planet;
    while (performance.now() - t0 < budgetMs && !j.done) {
      if (j.stage === 0) {
        const r0 = j.nextRow, r1 = Math.min(m, r0 + 1);
        this._buildJobRows(j, r0, r1, false);
        j.nextRow = r1;
        if (j.nextRow >= m) j.stage = 1;
      } else if (j.stage === 1) {
        const rEnd = Math.min(j.segs + 1, j.vRow + 6);
        for (let jj = j.vRow; jj < rEnd; jj++) {
          for (let ii = 0; ii <= j.segs; ii++) {
            const gi = ii + 1, gj = jj + 1;
            const idxH = gj * m + gi;
            const k = jj * j.n + ii;
            const px = j.WX[idxH] - j.ox, py = j.WY[idxH] - j.oy, pz = j.WZ[idxH] - j.oz;
            j.positions[k * 3] = px; j.positions[k * 3 + 1] = py; j.positions[k * 3 + 2] = pz;
            // 3D 切向量叉积求精确法线 (含球面曲率与非均匀间距)
            const rA = gj * m + (gi + 1), rB = gj * m + (gi - 1);
            const cA = (gj + 1) * m + gi, cB = (gj - 1) * m + gi;
            const ux = j.WX[rA] - j.WX[rB], uy = j.WY[rA] - j.WY[rB], uz = j.WZ[rA] - j.WZ[rB];
            const vx = j.WX[cA] - j.WX[cB], vy = j.WY[cA] - j.WY[cB], vz = j.WZ[cA] - j.WZ[cB];
            let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
            const nl = 1 / (Math.hypot(nx, ny, nz) || 1); nx *= nl; ny *= nl; nz *= nl;
            const wx = j.WX[idxH], wy = j.WY[idxH], wz = j.WZ[idxH];
            const wl = 1 / Math.hypot(wx, wy, wz);
            const uxN = wx * wl, uyN = wy * wl, uzN = wz * wl;
            j.normals[k * 3] = nx; j.normals[k * 3 + 1] = ny; j.normals[k * 3 + 2] = nz;
            const cosUp = nx * uxN + ny * uyN + nz * uzN;
            j.shades[k] = clamp(0.91 + 0.14 * smoothstep(10, 300, j.H[idxH]) - 0.28 * clamp((1 - Math.max(0, cosUp)) * 2.4, 0, 1), 0.72, 1.08);
            j.aH[k] = j.H[idxH];
            // 真实机场整平草坪掩膜 (切平面距离)
            let airM = 0;
            for (let a = 0; a < pl.sites.length; a++) {
              const ap = pl.sites[a];
              const dDot = ap.dirX * uxN + ap.dirY * uyN + ap.dirZ * uzN;
              if (dDot < 0.996) continue;
              const invD = (R + ap.y) / dDot;
              const dxw = uxN * invD - ap.dirX * (R + ap.y), dyw = uyN * invD - ap.dirY * (R + ap.y), dzw = uzN * invD - ap.dirZ * (R + ap.y);
              const uu = Math.abs(dxw * ap.Eap.x + dyw * ap.Eap.y + dzw * ap.Eap.z);
              const vv = Math.abs(dxw * ap.Nap.x + dyw * ap.Nap.y + dzw * ap.Nap.z);
              if (uu < ap.coreHW + 50 && vv < ap.coreHL + 110) {
                const su = 1 - smoothstep(ap.coreHW - 12, ap.coreHW + 50, uu);
                const sv = 1 - smoothstep(ap.coreHL - 20, ap.coreHL + 110, vv);
                airM = Math.max(airM, su * sv);
              }
            }
            j.aW1[k * 4 + 3] = airM;
          }
        }
        j.vRow = rEnd;
        if (j.vRow >= j.segs + 1) j.stage = 15;
      } else if (j.stage === 15) {
        // 粗网格 tileSample 采样分片推进 (每片最多 ~1.5ms), 不再单帧一次算完 2400+ 次 tileSample
        const ns = Math.max(1, Math.floor(j.segs / 2)), gsN = ns + 1;
        if (!this._csBuf || this._csBuf.length < gsN * gsN * 15) this._csBuf = new Float32Array(gsN * gsN * 15);
        const c0 = j.cRow || 0, tC = performance.now();
        let c1 = c0;
        while (c1 <= ns && (c1 === c0 || performance.now() - tC < 1.8)) { this._jobSampleCoarseRow(j, c1, ns); c1++; }
        j.cRow = c1;
        if (j.cRow > ns) { j.stage = 16; j.iRow = 0; }
      } else if (j.stage === 16) {
        const n = j.n, tC = performance.now();
        let jj = j.iRow || 0;
        while (jj <= j.segs && (jj === j.iRow || performance.now() - tC < 1.5)) { this._jobInterpRow(j, jj); jj++; }
        j.iRow = jj;
        if (j.iRow > j.segs) j.stage = 2;
      } else if (j.stage === 2) {
        this._finishJobRows(j);
        j.done = true;
      }
    }
  }

  // 2 步长粗网格采样 tileSample (含昂贵的 colorAt / fbm) 再精确双线性插值:
  // 宏观底色与生态权重平滑, lx/lz 局部坐标在局部近似线性 (误差 <0.1m), seedPack 取最近粗格节点绝不插值。
  // 调用次数降为 1/4, 单块高模瓦片构建提速 ~3 倍, 片元级道路/农田/森林细节完全由逐像素着色器绘制不受影响。
  _jobSampleCoarseRow(j, gj2, ns) {
    const pl = this.planet, m = j.m, segs = j.segs, n = j.n, stride = 15, gsN = ns + 1;
    const cs = this._csBuf, jj = Math.round(gj2 * segs / ns);
    for (let gi2 = 0; gi2 <= ns; gi2++) {
      const ii = Math.round(gi2 * segs / ns);
      const idxH = (jj + 1) * m + (ii + 1);
      const wx = j.WX[idxH], wy = j.WY[idxH], wz = j.WZ[idxH];
      const wl = 1 / (Math.hypot(wx, wy, wz) || 1);
      const uxN = wx * wl, uyN = wy * wl, uzN = wz * wl;
      const k = jj * n + ii;
      const nx = j.normals[k * 3], ny = j.normals[k * 3 + 1], nz = j.normals[k * 3 + 2];
      const cosUp = nx * uxN + ny * uyN + nz * uzN;
      const slopeTan = Math.sqrt(Math.max(0, 1 - cosUp * cosUp)) / Math.max(0.2, Math.abs(cosUp));
      const slopeC = Math.min(1.0, slopeTan * 0.8);
      pl.tileSample(uxN, uyN, uzN, j.H[idxH], slopeC, this._colArr, this._w7, this._dom);
      const o = (gj2 * gsN + gi2) * stride;
      cs[o] = this._colArr[0]; cs[o + 1] = this._colArr[1]; cs[o + 2] = this._colArr[2];
      for (let b = 0; b < 4; b++) { cs[o + 3 + b] = this._w7[b]; cs[o + 7 + b] = this._w7[4 + b]; }
      cs[o + 11] = this._dom[0]; cs[o + 12] = this._dom[1]; cs[o + 13] = this._dom[2]; cs[o + 14] = this._dom[3];
    }
  }

  _jobInterpRow(j, jj) {
    const segs = j.segs, n = j.n, ns = Math.max(1, Math.floor(segs / 2)), gsN = ns + 1, stride = 15, cs = this._csBuf;
    const fy = jj * ns / segs, j0 = Math.min(ns - 1, Math.floor(fy)), ty = fy - j0;
    for (let ii = 0; ii <= segs; ii++) {
      const fx = ii * ns / segs, i0 = Math.min(ns - 1, Math.floor(fx)), tx = fx - i0;
      const k = jj * n + ii;
      const o00 = (j0 * gsN + i0) * stride, o10 = o00 + stride, o01 = o00 + gsN * stride, o11 = o01 + stride;
      const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
      j.colors[k * 3] = cs[o00] * w00 + cs[o10] * w10 + cs[o01] * w01 + cs[o11] * w11;
      j.colors[k * 3 + 1] = cs[o00 + 1] * w00 + cs[o10 + 1] * w10 + cs[o01 + 1] * w01 + cs[o11 + 1] * w11;
      j.colors[k * 3 + 2] = cs[o00 + 2] * w00 + cs[o10 + 2] * w10 + cs[o01 + 2] * w01 + cs[o11 + 2] * w11;
      for (let b = 0; b < 4; b++) {
        j.aW0[k * 4 + b] = cs[o00 + 3 + b] * w00 + cs[o10 + 3 + b] * w10 + cs[o01 + 3 + b] * w01 + cs[o11 + 3 + b] * w11;
      }
      // aW1[3] 为 stage 1 精确计算的机场草坪掩膜 airM, 不在此覆盖
      for (let b = 0; b < 3; b++) {
        j.aW1[k * 4 + b] = cs[o00 + 7 + b] * w00 + cs[o10 + 7 + b] * w10 + cs[o01 + 7 + b] * w01 + cs[o11 + 7 + b] * w11;
      }
      j.aDom[k * 4] = cs[o00 + 11] * w00 + cs[o10 + 11] * w10 + cs[o01 + 11] * w01 + cs[o11 + 11] * w11;
      j.aDom[k * 4 + 1] = cs[o00 + 12] * w00 + cs[o10 + 12] * w10 + cs[o01 + 12] * w01 + cs[o11 + 12] * w11;
      j.aDom[k * 4 + 2] = cs[o00 + 13] * w00 + cs[o10 + 13] * w10 + cs[o01 + 13] * w01 + cs[o11 + 13] * w11;
      // seedPack 最近粗节点直取 (绝不跨边界平均)
      const ni = Math.min(ns, Math.round(fx)), nj = Math.min(ns, Math.round(fy));
      j.aDom[k * 4 + 3] = cs[(nj * gsN + ni) * stride + 14];
    }
  }

  _finishJobRows(j) {
    const { segs, n, vc } = j;
    const skirtD = Math.max(260, SKIRT_D[segs] || 400);
    // e: 0 (j=0, i 增), 1 (i=segs, j 增), 2 (j=segs, i 减), 3 (i=0, j 减) — 与 localTileIndex 一致
    for (let e = 0; e < 4; e++) {
      for (let kk = 0; kk <= segs; kk++) {
        let bi, bj;
        if (e === 0) { bi = kk; bj = 0; }
        else if (e === 1) { bi = segs; bj = kk; }
        else if (e === 2) { bi = segs - kk; bj = segs; }
        else { bi = 0; bj = segs - kk; }
        const gb = bj * n + bi;
        const tv = vc + (e * n + kk) * 2;
        const px = j.positions[gb * 3], py = j.positions[gb * 3 + 1], pz = j.positions[gb * 3 + 2];
        for (let t = 0; t < 2; t++) {
          const v = tv + t;
          // 沿径向朝星球内部下垂裙边
          const wx = px + j.ox, wy = py + j.oy, wz = pz + j.oz;
          const wl = 1 / (Math.hypot(wx, wy, wz) || 1);
          const drop = t ? skirtD : 0;
          j.positions[v * 3] = px - wx * wl * drop;
          j.positions[v * 3 + 1] = py - wy * wl * drop;
          j.positions[v * 3 + 2] = pz - wz * wl * drop;
          j.normals[v * 3] = j.normals[gb * 3]; j.normals[v * 3 + 1] = j.normals[gb * 3 + 1]; j.normals[v * 3 + 2] = j.normals[gb * 3 + 2];
          j.colors[v * 3] = j.colors[gb * 3]; j.colors[v * 3 + 1] = j.colors[gb * 3 + 1]; j.colors[v * 3 + 2] = j.colors[gb * 3 + 2];
          j.shades[v] = j.shades[gb]; j.aH[v] = j.aH[gb];
          for (let q = 0; q < 4; q++) {
            j.aDom[v * 4 + q] = j.aDom[gb * 4 + q];
            j.aW0[v * 4 + q] = j.aW0[gb * 4 + q];
            j.aW1[v * 4 + q] = j.aW1[gb * 4 + q];
          }
        }
      }
    }
  }

  _jobToTile(j) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(j.positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(j.normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(j.colors, 3));
    geo.setAttribute('aShade', new THREE.BufferAttribute(j.shades, 1));
    geo.setAttribute('aH', new THREE.BufferAttribute(j.aH, 1));
    geo.setAttribute('aDom', new THREE.BufferAttribute(j.aDom, 4));
    geo.setAttribute('aW0', new THREE.BufferAttribute(j.aW0, 4));
    geo.setAttribute('aW1', new THREE.BufferAttribute(j.aW1, 4));
    geo.setIndex(new THREE.BufferAttribute(localTileIndex(j.segs), 1));
    geo.computeBoundingSphere();
    const mesh = new THREE.Mesh(geo, this.pTerrainMat);
    mesh.position.set(j.ox, j.oy, j.oz);
    mesh.castShadow = true; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    this.pTerrainGroup.add(mesh);
    return {
      mesh, segs: j.segs, key: j.key, dCenter: 0, minH: j.minH, maxH: j.maxH,
      H: j.H, u0: j.u0, v0: j.v0, u1: j.u1, v1: j.v1,
    };
  }

  /* ================= 生态圈实例化散布: 世界固定格子流送 (球面指数映射 + 平行输运) =================
     旧实现围绕随视线移动的散布中心整体重建 (树环与道具每移动 520m 全部按新中心重排), 于是楼群与树木
     在地面上不断滑动、世界像在跳模式。新实现以「省局部固定格子」为唯一世界锚点:
       - 近层树      : 128m 格, 9×9 抖动槽位, 流送半径 4.4km
       - 远层冠层垫  : 256m 格, 6×6 抖动槽位, 流送半径 9.8km (仅中心距 > 近层半径 的格子)
       - 非树道具    : 256m 格 (与 genCell 一致), 流送半径 4.8km
     每个格子的内容完全由格子坐标与省种子决定, 只生成一次; 随散布中心移动只在边缘增量加载/卸载;
     实例槽位持久化 (swap-remove 压缩), 矩阵写绝对世界坐标, 已存在的物体绝不移动。
     地形瓦片 LOD 替换时, 只把落在该瓦片内的格子同步重贴到新网格高度 (与地形同帧切换, 不产生滑动)。 */
  setQuality(q) {
    this.quality = q;
    if (!this.tileMap) return;
    this._lodDirty = true;
    for (const p of this.planet?.provinces || []) p.scDef.lod = q === 'low' ? 0.55 : q === 'medium' ? 0.8 : 1;
    this.cellCache.clear();
    if (this.scat) this.scat.center.set(1e9, 0, 0); // 流送半径随画质变化 → 触发重新枚举
  }

  setCloudDensity(d) { this.cloudDensity = d; }

  setScene(sc) { this.scDef = sc; this.cloudDensity = sc?.cloud ?? 0.42; }

  // 起飞瞬间一次性预热: 同步建好机场周边高精度瓦片 + 在时间预算内由近及远铺开固定格子散布;
  // 余下的外圈格子与瓦片在起飞后按帧预算增量流送 (不冻结主线程, 也不改变已生成的物体)。
  prewarmForFlight(nPlayer) {
    const t0 = performance.now();
    this._lhJob = null; this._lhCenterN = null;
    this.updateTerrainTiles(nPlayer, 0, 0); // 只登记期望瓦片队列, 不整片同步建
    if (this._desiredMap) {
      const nearItems = [];
      for (const [key, d] of this._desiredMap) if (d.dCenter < 3100) nearItems.push({ key, segs: d.segs, dc: d.dCenter });
      nearItems.sort((a, b) => a.dc - b.dc);
      for (const it of nearItems) {
        if (performance.now() - t0 > 520) break;
        const cur = this.tileMap.get(it.key);
        if (cur && cur.segs === it.segs) continue;
        const job = this._buildJobFull(this._newTileJob(it.key, it.segs));
        const tile = this._jobToTile(job);
        if (cur) { this.pTerrainGroup.remove(cur.mesh); cur.mesh.geometry.dispose(); }
        this.tileMap.set(it.key, tile);
      }
      this.initQueue = [];
      this.buildQueue = this.buildQueue.filter(i => !this.tileMap.has(i.key) || this.tileMap.get(i.key).segs !== i.segs);
    }
    // 起飞前预热局部水深图 (预算 120ms, 余量后台分片补齐)
    this._startLocalHJob(nPlayer);
    this._stepLocalHJob(120, nPlayer);

    // 固定格子散布: 清空后按距离由近及远同步预热 (预算内尽量铺满近景, 其余随起飞后逐帧流送补齐)
    this._clearScatter();
    this._enumScatter(nPlayer);
    this._updateScatter(nPlayer, 720);
    this._flushCats();
    for (const m of Object.values(this.inst)) m.visible = m.count > 0;
    for (const m of Object.values(this.farInst)) m.visible = m.count > 0;
    this._lastPrewarmMs = Math.round(performance.now() - t0);
  }

  resetForSite(nDir) {
    this.lastTileCenter.set(1e9, 0, 0);
    this._lodDirty = true;
    this.buildQueue.length = 0;
    this.initQueue = [];
    this._desiredMap = null;
    this._forceSink = true;
    for (const [, t] of this.tileMap) { this.pTerrainGroup.remove(t.mesh); t.mesh.geometry.dispose(); }
    this.tileMap.clear();
    this._clearScatter();
    this.lastTileCenter.set(nDir.x, nDir.y, nDir.z);
  }

  /* ---------------- 散布槽位与格子管理 ---------------- */
  _clearScatter() {
    const sc = this.scat;
    sc.cells.clear(); sc.byTile.clear();
    sc.pending = []; sc.blocked = []; sc.pIdx = 0;
    sc.center.set(1e9, 0, 0);
    sc.dirtyTiles.clear();
    this.carsSphere = [];
    for (const c of this.scatCats.values()) {
      c.count = 0; c.dMin = Infinity; c.dMax = -1;
      c.owner.fill(null);
      if (c.obj) c.obj.fill(null);
      c.mesh.count = 0;
    }
  }

  _meshFor(name) {
    return name.startsWith('far_') ? this.farInst[name.slice(4)] : this.inst[name];
  }

  _cat(mesh) {
    let c = this.scatCats.get(mesh);
    if (!c) {
      const cap = mesh.instanceMatrix.count;
      if (!mesh.instanceColor) {
        this._col.setRGB(1, 1, 1); mesh.setColorAt(0, this._col);
        mesh.instanceColor.setUsage(THREE.DynamicDrawUsage);
        mesh.instanceColor.needsUpdate = true;
      }
      c = {
        mesh, count: 0, owner: new Array(cap).fill(null), pos: new Int32Array(cap),
        dir: new Float32Array(cap * 4), obj: null, dMin: Infinity, dMax: -1,
      };
      mesh.position.set(0, 0, 0); mesh.quaternion.identity();
      mesh.count = 0; mesh.visible = false;
      this.scatCats.set(mesh, c);
    }
    return c;
  }

  _markDirty(c, slot) {
    if (slot < c.dMin) c.dMin = slot;
    if (slot > c.dMax) c.dMax = slot;
  }

  _flushCat(c) {
    if (c.dMax < c.dMin) return;
    const mesh = c.mesh, n = c.dMax - c.dMin + 1;
    mesh.instanceMatrix.addUpdateRange(c.dMin * 16, n * 16);
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) {
      mesh.instanceColor.addUpdateRange(c.dMin * 3, n * 3);
      mesh.instanceColor.needsUpdate = true;
    }
    c.dMin = Infinity; c.dMax = -1;
  }

  _flushCats() {
    for (const c of this.scatCats.values()) this._flushCat(c);
  }

  _slotAdd(c, cell, name, m4, color, nx, ny, nz, sink) {
    const mesh = c.mesh, i = c.count, cap = mesh.instanceMatrix.count;
    if (i >= cap) return -1;
    mesh.setMatrixAt(i, m4);
    mesh.setColorAt(i, color);
    const d = c.dir, o = i * 4;
    d[o] = nx; d[o + 1] = ny; d[o + 2] = nz; d[o + 3] = sink;
    let arr = cell.slots[name];
    if (!arr) { arr = cell.slots[name] = []; cell.cats[name] = c; }
    c.owner[i] = cell; c.pos[i] = arr.length; arr.push(i);
    c.count = i + 1; mesh.count = i + 1;
    this._markDirty(c, i);
    return i;
  }

  _slotRemove(c, cell, name, s) {
    const mesh = c.mesh, last = c.count - 1;
    if (s !== last) {
      const ma = mesh.instanceMatrix.array, ca = mesh.instanceColor ? mesh.instanceColor.array : null, d = c.dir;
      const so = s * 16, lo = last * 16;
      for (let k = 0; k < 16; k++) ma[so + k] = ma[lo + k];
      if (ca) { const a = s * 3, b = last * 3; ca[a] = ca[b]; ca[a + 1] = ca[b + 1]; ca[a + 2] = ca[b + 2]; }
      const a4 = s * 4, b4 = last * 4;
      d[a4] = d[b4]; d[a4 + 1] = d[b4 + 1]; d[a4 + 2] = d[b4 + 2]; d[a4 + 3] = d[b4 + 3];
      const mc = c.owner[last], mp = c.pos[last];
      c.owner[s] = mc; c.pos[s] = mp;
      if (mc) mc.slots[name][mp] = s;
      if (c.obj) {
        const o = c.obj[last];
        c.obj[last] = null;
        if (s !== last) { c.obj[s] = o; if (o) o.slot = s; }
      }
    }
    c.owner[last] = null;
    c.count = last; mesh.count = last;
    this._markDirty(c, s);
    this._markDirty(c, last);
  }

  _freeCell(cell) {
    for (const name in cell.slots) {
      const c = cell.cats[name], arr = cell.slots[name];
      while (arr.length) {
        const s = arr.pop();
        this._slotRemove(c, cell, name, s);
      }
      delete cell.slots[name]; delete cell.cats[name];
    }
    if (cell.cars) {
      for (const car of cell.cars) {
        const ai = car.ai, last = this.carsSphere.length - 1;
        if (ai !== last) { const mv = this.carsSphere[last]; this.carsSphere[ai] = mv; mv.ai = ai; }
        this.carsSphere.pop();
      }
      cell.cars = null;
    }
  }

  _addScatterCell(cell) {
    this.scat.cells.set(cell.key, cell);
    for (const tk of cell.tiles) {
      let set = this.scat.byTile.get(tk);
      if (!set) this.scat.byTile.set(tk, set = new Set());
      set.add(cell);
    }
  }

  _removeScatterCell(cell) {
    this.scat.cells.delete(cell.key);
    for (const tk of cell.tiles) {
      const set = this.scat.byTile.get(tk);
      if (set) { set.delete(cell); if (!set.size) this.scat.byTile.delete(tk); }
    }
    this._freeCell(cell);
  }

  _tileKeyOfDir(nx, ny, nz) {
    const ax = Math.abs(nx), ay = Math.abs(ny), az = Math.abs(nz);
    const bestF = ax >= ay && ax >= az ? (nx >= 0 ? 0 : 1) : ay >= ax && ay >= az ? (ny >= 0 ? 2 : 3) : (nz >= 0 ? 4 : 5);
    const { U, V } = CUBE_FACES[bestF];
    const dn = ax >= ay && ax >= az ? ax : ay >= ax && ay >= az ? ay : az;
    const u = (U[0] * nx + U[1] * ny + U[2] * nz) / dn;
    const v = (V[0] * nx + V[1] * ny + V[2] * nz) / dn;
    const step = 2 / PATCH_N;
    const ix = clamp(Math.floor((u + 1) / step), 0, PATCH_N - 1);
    const iy = clamp(Math.floor((v + 1) / step), 0, PATCH_N - 1);
    return bestF * PATCH_N * PATCH_N + iy * PATCH_N + ix;
  }

  // 格子四角与中心所落的瓦片键 (全部已建好才允许生成, 保证每棵树/道具都用真实网格高度落位); 未就绪返回 null
  _cellTiles(e) {
    if (e.tiles) return e.tiles;
    const p = e.p, size = e.kind === 'tree' ? SCAT_TREE_CELL : SCAT_FAR_CELL;
    const X0 = e.cx * size, Z0 = e.cz * size, tmp = this._dirTmp;
    const pts = [4, 4, size - 4, 4, 4, size - 4, size - 4, size - 4, size * 0.5, size * 0.5];
    const out = [];
    for (let k = 0; k < 10; k += 2) {
      expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, X0 + pts[k], Z0 + pts[k + 1], tmp);
      const tk = this._tileKeyOfDir(tmp.x, tmp.y, tmp.z);
      if (!this.tileMap.has(tk)) { e.tiles = null; return null; }
      if (out.indexOf(tk) < 0) out.push(tk);
      if (k === 8) e.dir = { x: tmp.x, y: tmp.y, z: tmp.z };
    }
    e.tiles = out;
    return out;
  }

  // 格子归属判定 (缓存): 格子中心方向的主导省必须是本省, 保证每块地只由唯一省份生成一次, 与散布中心无关
  _ownedBy(p, cx, cz, size, kind) {
    let m = this.ownCache[kind][p.index];
    if (!m) m = this.ownCache[kind][p.index] = new Map();
    const ck = cx * 4096 + (cz + 2048);
    let v = m.get(ck);
    if (v !== undefined) return v;
    expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, (cx + 0.5) * size, (cz + 0.5) * size, this._dirTmp);
    const dom = this.planet.dominantAt(this._dirTmp.x, this._dirTmp.y, this._dirTmp.z);
    v = !!(dom.prov && dom.prov.index === p.index && dom.w >= 0.10);
    m.set(ck, v);
    return v;
  }

  _enumKind(p, lx0, lz0, size, rMax, rMin, set, fresh, kind, kIdx) {
    const i0 = Math.floor((lx0 - rMax) / size), i1 = Math.floor((lx0 + rMax) / size);
    const j0 = Math.floor((lz0 - rMax) / size), j1 = Math.floor((lz0 + rMax) / size);
    const rMax2 = rMax * rMax, rMin2 = rMin * rMin;
    const lim = p.rOut + 96, lim2 = lim * lim;
    const base = (p.index * 3 + kIdx) * 1024;
    for (let cz = j0; cz <= j1; cz++) {
      const zc = (cz + 0.5) * size, zc2 = zc * zc;
      if (zc2 > lim2) continue;
      for (let cx = i0; cx <= i1; cx++) {
        const xc = (cx + 0.5) * size;
        if (xc * xc + zc2 > lim2) continue;
        const dx = xc - lx0, dz = zc - lz0, d2 = dx * dx + dz * dz;
        if (d2 > rMax2 || d2 <= rMin2) continue;
        const key = (base + (cx + 512)) * 1024 + (cz + 512);
        if (set.has(key)) continue;
        if (!this._ownedBy(p, cx, cz, size, kind)) continue;
        set.add(key);
        if (!this.scat.cells.has(key)) fresh.push({ key, kind, p, cx, cz, d2 });
      }
    }
  }

  // 重新枚举散布中心周围的期望格子集合: 卸载离开范围的格子, 把新进入范围的格子按距离排队
  _enumScatter(center) {
    const pl = this.planet, R = this.R, sc = this.scat;
    const kQ = this.quality === 'low' ? 0.68 : this.quality === 'medium' ? 0.85 : 1;
    const nearR = SCAT_NEAR_R * kQ, farR = SCAT_FAR_R * kQ, propR = SCAT_PROP_R * kQ;
    const desTree = new Set(), desFar = new Set(), desProp = new Set(), fresh = [];
    // 只保留距散布中心 22km 内的机场参与净空判断
    this._apFilter = pl.sites.filter(ap => (ap.dirX * center.x + ap.dirY * center.y + ap.dirZ * center.z) > Math.cos(22000 / R));
    const tmp = this._tmp2;
    for (const p of pl.provinces) {
      const lim = Math.min(Math.PI * 0.49, (farR + p.rOut + 2500) / R);
      if (p.cx * center.x + p.cy * center.y + p.cz * center.z < Math.cos(lim)) continue;
      logMapXY(center.x, center.y, center.z, p, tmp);
      const lx0 = tmp[0], lz0 = tmp[1];
      if (Math.hypot(lx0, lz0) > farR + p.rOut + 800) continue;
      this._enumKind(p, lx0, lz0, SCAT_TREE_CELL, nearR, 0, desTree, fresh, 'tree', 0);
      this._enumKind(p, lx0, lz0, SCAT_FAR_CELL, farR, nearR, desFar, fresh, 'far', 1);
      this._enumKind(p, lx0, lz0, SCAT_FAR_CELL, propR, 0, desProp, fresh, 'prop', 2);
    }
    for (const cell of Array.from(sc.cells.values())) {
      const set = cell.kind === 'tree' ? desTree : cell.kind === 'far' ? desFar : desProp;
      if (!set.has(cell.key)) this._removeScatterCell(cell);
    }
    fresh.sort((a, b) => a.d2 - b.d2);
    sc.pending = fresh; sc.pIdx = 0; sc.blocked = [];
    sc.center.copy(center);
  }

  // 每帧按预算推进格子流送: 先近后远; 瓦片尚未建好的格子暂存 blocked, 等瓦片就绪再生成
  _updateScatter(center, budgetMs) {
    const sc = this.scat, R = this.R;
    const dx = center.x - sc.center.x, dy = center.y - sc.center.y, dz = center.z - sc.center.z;
    const re = SCAT_REENUM / R;
    if (dx * dx + dy * dy + dz * dz > re * re) this._enumScatter(center);
    const total = sc.pending.length - sc.pIdx + sc.blocked.length;
    if (total <= 0) return;
    const t0 = performance.now();
    let scanned = 0;
    while (scanned < total && performance.now() - t0 < budgetMs) {
      if (sc.pIdx >= sc.pending.length) {
        if (!sc.blocked.length) break;
        sc.pending = sc.blocked; sc.blocked = []; sc.pIdx = 0;
      }
      const e = sc.pending[sc.pIdx++];
      scanned++;
      const tiles = this._cellTiles(e);
      if (!tiles) { sc.blocked.push(e); continue; }
      const cell = this._buildCell(e, tiles);
      if (cell) this._addScatterCell(cell);
    }
  }

  _buildCell(e, tiles) {
    const cell = { key: e.key, kind: e.kind, p: e.p, cx: e.cx, cz: e.cz, tiles, tile: tiles[0], slots: {}, cats: {}, cars: null };
    if (e.kind === 'tree') this._genTreeCell(e.p, e.cx, e.cz, e.dir, cell);
    else if (e.kind === 'far') this._genFarCell(e.p, e.cx, e.cz, e.dir, cell);
    else this._genPropCell(e.p, e.cx, e.cz, cell);
    return cell;
  }

  // 读取格子中心的生态权重、主导省、晨曦湾林丛因子与基础密度 (近/远层共用)
  _cellWeights(p, cx, cz, size, dirC, cell) {
    const pl = this.planet, cw = pl._collectWeights(dirC.x, dirC.y, dirC.z);
    if (cw.SEnv < 0.04 || cw.n === 0) return null;
    const provs = pl.provinces, aw = pl._actW, aIdx = pl._actIdx;
    let wAlp = 0, wSn = 0, wFor = 0, wOc = 0, wPl = 0, wHil = 0, wCty = 0, bestK = 0, bestW = -1;
    for (let k = 0; k < cw.n; k++) {
      const wk = aw[k], bi = provs[aIdx[k]].biome;
      if (bi === 'alpine') wAlp += wk; else if (bi === 'forest') wFor += wk; else if (bi === 'ocean') wOc += wk;
      else if (bi === 'plains') wPl += wk; else if (bi === 'snow') wSn += wk; else if (bi === 'hills') wHil += wk;
      else if (bi === 'city') wCty += wk;
      if (wk > bestW) { bestW = wk; bestK = k; }
    }
    const pr = provs[aIdx[bestK]];
    const X0 = cx * size, Z0 = cz * size, lx0 = X0 + size * 0.5, lz0 = Z0 + size * 0.5;
    const hC = this.meshGroundHeight(dirC.x, dirC.y, dirC.z);
    let gC = 0;
    if (wCty > 0.01) {
      const gx = (metroHeight(lx0 + 42, lz0, pr.seed) - metroHeight(lx0 - 42, lz0, pr.seed)) / 84;
      const gz = (metroHeight(lx0, lz0 + 42, pr.seed) - metroHeight(lx0, lz0 - 42, pr.seed)) / 84;
      gC = Math.hypot(gx, gz);
    }
    return { wAlp, wSn, wFor, wOc, wPl, wHil, wCty, bestW, pSeed: pr.seed, bDom: pr.biome, hC, gC };
  }

  _genTreeCell(p, cx, cz, dirC, cell) {
    const pl = this.planet, R = this.R, size = SCAT_TREE_CELL;
    const cw = this._cellWeights(p, cx, cz, size, dirC, cell);
    if (!cw) return;
    const { wAlp, wSn, wFor, wOc, wPl, wHil, wCty, bestW, pSeed, bDom, hC, gC } = cw;
    const X0 = cx * size, Z0 = cz * size;
    const groveC = wCty > 0.01 ? metroGroveFactor(X0 + size * 0.5, Z0 + size * 0.5, hC, gC, pSeed) : 0;
    const baseW = wFor * 0.96 + wAlp * 0.96 + wOc * 0.88 + wSn * 0.66 + wHil * 0.36 + wPl * 0.05 + wCty * (0.08 + 0.88 * groveC);
    if (baseW < 0.008) return;
    const isA = bDom === 'alpine';
    const roadBiome = isA || bDom === 'forest' || bDom === 'plains' || bDom === 'hills' || bDom === 'city';
    const maxTreeH = bDom === 'ocean' ? 430 : bDom === 'snow' ? 780 : bDom === 'alpine' ? 880 : bDom === 'forest' ? 940 : bDom === 'city' ? 760 : 680;
    const NS = 9, TS = size / NS, capP = 0.92;
    const dVec = this._dirTmp, UP = this._up, qUp = this._q1, qYaw = this._q2, qFinal = this._q3;
    const m4 = this._m4, pV = this._pV, sV = this._sV, col = this._col, tints = this._treeTints;
    const invRo = 11 / R, invLen = 1 / 11;
    for (let j = 0; j < NS; j++) {
      for (let i = 0; i < NS; i++) {
        const hA = hash2(cx * 9 + i + 1, cz * 9 + j + 1, pSeed + 1009);
        const hB = hash2(cx * 11 + i * 3 + 2, cz * 13 + j * 5 + 1, pSeed + 1013);
        const hC2 = hash2(cx * 7 + i * 5 + 3, cz * 17 + j * 3 + 2, pSeed + 1019);
        const hD = hash2(cx * 5 + i * 7 + 4, cz * 19 + j * 11 + 3, pSeed + 1021);
        const hE = hash2(cx * 3 + i * 11 + 5, cz * 23 + j * 7 + 4, pSeed + 1031);
        const x = X0 + (i + 0.5 + (hA - 0.5) * 0.86) * TS;
        const z = Z0 + (j + 0.5 + (hB - 0.5) * 0.86) * TS;
        const clump = vNoise2JS(x * 0.0055, z * 0.0055, pSeed + 17);
        const openF = 0.46 + 0.54 * smoothstep(0.25, 0.44, clump);
        let dens = baseW;
        if (wCty > 0.01) dens += wCty * 0.88 * (metroGroveFactor(x, z, hC, gC, pSeed) - groveC);
        if (hD > Math.min(capP, dens * openF)) continue;

        expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, x, z, dVec);
        const h = this.meshGroundHeight(dVec.x, dVec.y, dVec.z);
        if (h < 1.6 || h > 1350) continue;
        if (h > maxTreeH + (clump - 0.5) * 120) continue;
        if (h < 3.2 && bDom !== 'ocean') continue;
        if (bestW > 0.74 && roadBiome) {
          const rcx = isA ? pAlpineRoadXJS(z, pSeed) : pScenicXJS(z, pSeed);
          if (Math.abs(x - rcx) < 9.2) continue;
        }
        if (this._airportExcluded(dVec.x, dVec.y, dVec.z, true, 4, 4)) continue;
        const grdE = this._slopeGroundHeight(dVec.x + p.ex * invRo, dVec.y + p.ey * invRo, dVec.z + p.ez * invRo);
        const grdN = this._slopeGroundHeight(dVec.x + p.nx * invRo, dVec.y + p.ny * invRo, dVec.z + p.nz * invRo);
        const sl = Math.hypot(grdE - h, grdN - h) * invLen;
        const twS = 1 - 1 / Math.sqrt(1 + sl * sl);
        const slpA = 1 - smoothstep(0.19, 0.33, twS), slpF = 1 - smoothstep(0.20, 0.34, twS);
        let slW = 1 - (wAlp * (1 - slpA) + wFor * (1 - slpF) + wSn * (1 - slpA) + wCty * (1 - slpF));
        slW = 1 - (1 - slW) * (1 - wPl * 0.7);
        const hSl = (hB * 5.31 + hA * 3.17 + 0.17) % 1;
        if (hSl > slW) continue;

        let name, Ht, sx;
        const isPalm = bDom === 'ocean' && h < 24 && hB < 0.55;
        if (isPalm) { name = 'palm'; Ht = 13 + hC2 * 8; sx = Ht * 0.95; }
        else {
          const coniferP = bDom === 'alpine' ? 0.84 : bDom === 'snow' ? 0.85 : bDom === 'forest' ? 0.44 : bDom === 'plains' ? 0.26 : bDom === 'city' ? 0.32 : 0.34;
          const cRoll = (hC2 * 17.31 + 0.37) % 1;
          if (cRoll < coniferP) {
            if (bDom === 'snow' || (bDom === 'alpine' && h > 720)) { name = 'snowspruce'; Ht = 18 + hC2 * 11; sx = Ht * 0.74; }
            else if (bDom === 'alpine' && (hB * 23.7) % 1 < 0.24) { name = 'larch'; Ht = 18 + hC2 * 11; sx = Ht * 0.74; }
            else { name = 'spruce'; Ht = 20 + hC2 * 13; sx = Ht * 0.76; }
          } else if (hB < 0.10 && bDom !== 'ocean') { name = 'birch'; Ht = 14 + hC2 * 9; sx = Ht * 0.78; }
          else { name = 'broadleaf'; Ht = 18 + hC2 * 12; sx = Ht * 0.80; }
        }
        if (name !== 'palm') {
          const hs = 1 - 0.22 * smoothstep(500, 850, h);
          Ht *= hs; sx *= hs;
        }
        const sinkOff = -0.75, rad = R + h + sinkOff;
        const qx = dVec.z, qz = -dVec.x, qw = 1 + dVec.y, ql = 1 / (Math.hypot(qx, qz, qw) || 1);
        qUp.set(qx * ql, 0, qz * ql, qw * ql);
        qYaw.setFromAxisAngle(UP, hA * 6.2831853 + hC2 * 1.7);
        qFinal.copy(qUp).multiply(qYaw);
        pV.set(dVec.x * rad, dVec.y * rad, dVec.z * rad);
        sV.set(sx, Ht * 0.5, sx);
        m4.compose(pV, qFinal, sV);
        const pal = tints[name], pn = pal.length / 3, pi = Math.floor(((hA * 7.13) % 1) * pn) * 3;
        col.setRGB(pal[pi], pal[pi + 1], pal[pi + 2]);
        this._slotAdd(this._cat(this._meshFor(name)), cell, name, m4, col, dVec.x, dVec.y, dVec.z, sinkOff);
      }
    }
  }

  _genFarCell(p, cx, cz, dirC, cell) {
    const R = this.R, size = SCAT_FAR_CELL;
    const cw = this._cellWeights(p, cx, cz, size, dirC, cell);
    if (!cw) return;
    const { wAlp, wSn, wFor, wOc, wPl, wHil, wCty, bestW, pSeed, bDom, hC, gC } = cw;
    const X0 = cx * size, Z0 = cz * size;
    const groveC = wCty > 0.01 ? metroGroveFactor(X0 + size * 0.5, Z0 + size * 0.5, hC, gC, pSeed) : 0;
    const baseW = wFor * 0.96 + wAlp * 0.96 + wOc * 0.88 + wSn * 0.62 + wHil * 0.34 + wPl * 0.045 + wCty * (0.08 + 0.88 * groveC);
    if (baseW < 0.008) return;
    const isA = bDom === 'alpine';
    const roadBiome = isA || bDom === 'forest' || bDom === 'plains' || bDom === 'hills' || bDom === 'city';
    const maxTreeH = bDom === 'ocean' ? 430 : bDom === 'snow' ? 780 : bDom === 'alpine' ? 880 : bDom === 'forest' ? 940 : bDom === 'city' ? 760 : 680;
    const NS = 6, TS = size / NS, kMul = 1.85;
    const dVec = this._dirTmp, UP = this._up, qUp = this._q1, qYaw = this._q2, qFinal = this._q3;
    const m4 = this._m4, pV = this._pV, sV = this._sV, col = this._col, tints = this._treeTints;
    const invRo = 16 / R, invLen = 1 / 16;
    for (let j = 0; j < NS; j++) {
      for (let i = 0; i < NS; i++) {
        const hA = hash2(cx * 6 + i + 11, cz * 6 + j + 7, pSeed + 1109);
        const hB = hash2(cx * 10 + i * 3 + 12, cz * 8 + j * 5 + 8, pSeed + 1117);
        const hC2 = hash2(cx * 12 + i * 5 + 13, cz * 14 + j * 3 + 9, pSeed + 1123);
        const hD = hash2(cx * 8 + i * 7 + 14, cz * 10 + j * 11 + 10, pSeed + 1129);
        const x = X0 + (i + 0.5 + (hA - 0.5) * 0.86) * TS;
        const z = Z0 + (j + 0.5 + (hB - 0.5) * 0.86) * TS;
        const clump = vNoise2JS(x * 0.0055, z * 0.0055, pSeed + 17);
        const openF = 0.46 + 0.54 * smoothstep(0.25, 0.44, clump);
        let dens = baseW;
        if (wCty > 0.01) dens += wCty * 0.88 * (metroGroveFactor(x, z, hC, gC, pSeed) - groveC);
        if (hD > Math.min(0.95, dens * kMul * openF)) continue;

        expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, x, z, dVec);
        const h = this.meshGroundHeight(dVec.x, dVec.y, dVec.z);
        if (h < 1.6 || h > 1350) continue;
        if (h > maxTreeH + (clump - 0.5) * 120) continue;
        if (h < 3.2 && bDom !== 'ocean') continue;
        if (bestW > 0.74 && roadBiome) {
          const rcx = isA ? pAlpineRoadXJS(z, pSeed) : pScenicXJS(z, pSeed);
          if (Math.abs(x - rcx) < 12.0) continue;
        }
        if (this._airportExcluded(dVec.x, dVec.y, dVec.z, true, 8, 8)) continue;
        const hE = this._slopeGroundHeight(dVec.x + p.ex * invRo, dVec.y + p.ey * invRo, dVec.z + p.ez * invRo);
        const hN = this._slopeGroundHeight(dVec.x + p.nx * invRo, dVec.y + p.ny * invRo, dVec.z + p.nz * invRo);
        const sl = Math.hypot(hE - h, hN - h) * invLen;
        const twS = 1 - 1 / Math.sqrt(1 + sl * sl);
        const slpA = 1 - smoothstep(0.19, 0.33, twS), slpF = 1 - smoothstep(0.20, 0.34, twS);
        let slW = 1 - (wAlp * (1 - slpA) + wFor * (1 - slpF) + wSn * (1 - slpA) + wCty * (1 - slpF));
        slW = 1 - (1 - slW) * (1 - wPl * 0.7);
        const hSl = (hB * 5.31 + hA * 3.17 + 0.17) % 1;
        if (hSl > slW) continue;

        const isCon = (bDom === 'alpine' || bDom === 'snow') ? (hC2 < 0.82) : bDom === 'forest' ? (hC2 < 0.34) : bDom === 'city' ? (hC2 < 0.26) : (hC2 < 0.24);
        const fName = isCon ? 'spruce' : 'broadleaf';
        const hs = 1 - 0.20 * smoothstep(500, 850, h);
        const Ht = (isCon ? (26 + 11 * hC2) : (23 + 10 * hC2)) * hs;
        const sx = Ht * 0.80, sinkOff = -0.85, rad = R + h + sinkOff;
        const qx = dVec.z, qz = -dVec.x, qw = 1 + dVec.y, ql = 1 / (Math.hypot(qx, qz, qw) || 1);
        qUp.set(qx * ql, 0, qz * ql, qw * ql);
        qYaw.setFromAxisAngle(UP, hA * 6.2831853 + hB * 1.3);
        qFinal.copy(qUp).multiply(qYaw);
        pV.set(dVec.x * rad, dVec.y * rad, dVec.z * rad);
        sV.set(sx, Ht * 0.5, sx);
        m4.compose(pV, qFinal, sV);
        const pal = isCon ? tints.spruce : tints.broadleaf, pn = pal.length / 3, pi = Math.floor(((hA * 7.13) % 1) * pn) * 3;
        col.setRGB(pal[pi], pal[pi + 1], pal[pi + 2]);
        const name = 'far_' + fName;
        this._slotAdd(this._cat(this._meshFor(name)), cell, name, m4, col, dVec.x, dVec.y, dVec.z, sinkOff);
      }
    }
  }

  _genPropCell(p, cx, cz, cell) {
    const pl = this.planet, R = this.R;
    const ent = this._genCellCached(p, cx, cz);
    const treeSet = this._treeSet || (this._treeSet = new Set(['spruce', 'larch', 'birch', 'broadleaf', 'snowspruce', 'palm']));
    const skip = this._propSkip || (this._propSkip = new Set(['roadH', 'roadV', 'pier', 'lamp', 'lampHead', 'tower', 'mid', 'top']));
    const pVec = new THREE.Vector3(p.cx, p.cy, p.cz), axis = this._v2, nv = this._v3;
    const qProv = new THREE.Quaternion(), qPt = new THREE.Quaternion(), qBase = new THREE.Quaternion(), qLoc = new THREE.Quaternion(), qOut = new THREE.Quaternion();
    const mProv = new THREE.Matrix4().makeBasis(new THREE.Vector3(p.ex, p.ey, p.ez), pVec.clone(), new THREE.Vector3(-p.nx, -p.ny, -p.nz));
    qProv.setFromRotationMatrix(mProv);
    const dVec = this._dirTmp, m4 = this._m4, pV = this._pV, sV = this._sV, col = this._col;
    for (const name of Object.keys(ent.items)) {
      if (treeSet.has(name) || skip.has(name)) continue;
      const arr = ent.items[name];
      if (!arr || !arr.length) continue;
      const mesh = this.inst[name];
      if (!mesh) continue;
      const c = this._cat(mesh);
      const isCarCat = name === 'car';
      if (isCarCat && !c.obj) c.obj = new Array(mesh.instanceMatrix.count).fill(null);
      for (let ii = 0; ii < arr.length; ii++) {
        const r = arr[ii];
        if (nameIsCar(r)) {
          if (this.carsSphere.length >= 3600) continue;
          col.setHex(r.c != null ? r.c : 0xffffff, THREE.SRGBColorSpace);
          m4.identity();
          const slot = this._slotAdd(c, cell, name, m4, col, 0, 0, 0, 0);
          if (slot < 0) continue;
          const car = { ...r, prov: p, qProv: qProv.clone(), slot, ai: this.carsSphere.length };
          c.obj[slot] = car;
          this.carsSphere.push(car);
          (cell.cars || (cell.cars = [])).push(car);
          this._writeSphereCarMatrix(mesh, slot, car, this.elapsed || 0);
          continue;
        }
        expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, r.x, r.z, dVec);
        const hx = (r.sx || 1) * 0.5, hz = (r.sz != null ? r.sz : r.sx || 1) * 0.5;
        const isBld = name === 'house' || name === 'roof' || name === 'silo' || name === 'hay' || name === 'detail';
        const wP = pl.provinceWeightAt(dVec.x, dVec.y, dVec.z, p.index);
        const hRnd = hash2(Math.round(r.x * 10), Math.round(r.z * 10), p.seed + 401);
        if (hRnd > (isBld ? wP * wP * 1.15 : wP)) continue;
        if (this._airportExcluded(dVec.x, dVec.y, dVec.z, false, hx, hz)) continue;
        const hTrue = this.meshGroundHeight(dVec.x, dVec.y, dVec.z);
        const sinkOff = r._dy || 0;
        const rad = R + hTrue + sinkOff;
        // 平行输运省基到目标方向 (精确无自转扭曲)
        nv.set(dVec.x, dVec.y, dVec.z);
        axis.crossVectors(pVec, nv);
        const al = axis.length();
        qBase.copy(qProv);
        if (al > 1e-7) {
          axis.multiplyScalar(1 / al);
          qPt.setFromAxisAngle(axis, Math.atan2(al, clamp(pVec.dot(nv), -1, 1)));
          qBase.premultiply(qPt);
        }
        if (r.q) qLoc.set(r.q[0], r.q[1], r.q[2], r.q[3]);
        else if (r.rx || r.ry) qLoc.setFromEuler(this._e1.set(r.rx || 0, r.ry || 0, 0, 'XYZ'));
        else qLoc.identity();
        qOut.copy(qBase).multiply(qLoc);
        pV.set(dVec.x * rad, dVec.y * rad, dVec.z * rad);
        sV.set(r.sx || 1, r.sy || 1, r.sz != null ? r.sz : (r.sx || 1));
        m4.compose(pV, qOut, sV);
        col.setHex(r.c != null ? r.c : 0xffffff, THREE.SRGBColorSpace);
        this._slotAdd(c, cell, name, m4, col, dVec.x, dVec.y, dVec.z, sinkOff);
      }
    }
  }

  // 瓦片 LOD 替换后, 仅把落在该瓦片内的格子同步重贴到新网格高度 (同一帧完成, 不产生逐帧滑动)
  _reseatDirtyTiles() {
    const dirty = this.scat.dirtyTiles;
    if (!dirty.size) return;
    const seen = this._reseatSeen || (this._reseatSeen = new Set());
    seen.clear();
    for (const tk of dirty) {
      const set = this.scat.byTile.get(tk);
      if (!set) continue;
      for (const cell of set) {
        if (seen.has(cell)) continue;
        seen.add(cell);
        this._reseatCell(cell);
      }
    }
    dirty.clear();
  }

  _reseatCell(cell) {
    const R = this.R;
    for (const name in cell.slots) {
      if (name === 'car') continue;
      const c = cell.cats[name], ma = c.mesh.instanceMatrix.array, d = c.dir;
      const arr = cell.slots[name];
      for (let k = 0; k < arr.length; k++) {
        const s = arr[k], o = s * 4;
        const nx = d[o], ny = d[o + 1], nz = d[o + 2];
        const rad = R + this.meshGroundHeight(nx, ny, nz) + d[o + 3];
        const j = s * 16;
        ma[j + 12] = nx * rad; ma[j + 13] = ny * rad; ma[j + 14] = nz * rad;
        this._markDirty(c, s);
      }
    }
  }

  _genCellCached(p, cx, cz) {
    const key = `${p.index}:${cx}:${cz}`;
    let ent = this.cellCache.get(key);
    if (ent) {
      // 简单 LRU: 移到末尾
      this.cellCache.delete(key);
      this.cellCache.set(key, ent);
      return ent;
    }
    const out = {};
    for (const k of Object.keys(CATS)) out[k] = [];
    p.scDef.lod = this.quality === 'low' ? 0.55 : this.quality === 'medium' ? 0.8 : 1;
    p.scDef.skipTrees = true;
    try { genCell(p.scDef, cx, cz, out); } finally { p.scDef.skipTrees = false; }
    // 预计算每个元素相对局部地面高度的抬升量, 映射到球面时保持屋顶/树冠相对高差
    const enriched = {};
    const treeKeys = this._cacheTreeSet || (this._cacheTreeSet = new Set(['spruce', 'larch', 'birch', 'broadleaf', 'snowspruce', 'palm']));
    for (const k of Object.keys(CATS)) {
      if (treeKeys.has(k)) { enriched[k] = []; continue; }
      const arr = out[k];
      enriched[k] = arr.map(r => {
        if (nameIsCar(r)) return { ...r };
        const hLocal = terrainHeight(p.scDef, r.x, r.z);
        const dy = (r.y != null ? r.y : hLocal) - hLocal;
        return { ...r, _dy: dy };
      });
    }
    ent = { key, items: enriched, cx, cz };
    this.cellCache.set(key, ent);
    if (this.cellCache.size > this.cellCacheMax) {
      const oldest = this.cellCache.keys().next().value;
      this.cellCache.delete(oldest);
    }
    return ent;
  }

  // 局部高精度水深图后台分片构建: 双缓冲 job.buf 填满后才一次性上传并原子切换 uWCenter (旧图始终精确对准旧中心, 无跳变)
  _startLocalHJob(nDir) {
    const E = { x: 0, y: 0, z: 0 }, N = { x: 0, y: 0, z: 0 };
    tangentBasis(nDir.x, nDir.y, nDir.z, E, N);
    const LH = this.localHSize;
    this._lhJob = { c: nDir.clone(), ex: E.x, ey: E.y, ez: E.z, nx: N.x, ny: N.y, nz: N.z, row: 0, buf: new Uint16Array(LH * LH) };
  }

  _stepLocalHJob(budgetMs, nPlayer) {
    if (!this.localHSize || !nPlayer) return;
    if (!this._lhJob) {
      if (!this._lhCenterN || nPlayer.dot(this._lhCenterN) < Math.cos(1800 / R)) this._startLocalHJob(nPlayer);
      else return;
    }
    const job = this._lhJob, LH = this.localHSize, span = this.localHSpan, pl = this.planet;
    const t0 = performance.now();
    while (job.row < LH && performance.now() - t0 < budgetMs) {
      const rEnd = Math.min(LH, job.row + 4);
      for (let iy = job.row; iy < rEnd; iy++) {
        const mz = ((iy + 0.5) / LH - 0.5) * span;
        for (let ix = 0; ix < LH; ix++) {
          const mx = ((ix + 0.5) / LH - 0.5) * span;
          const d = Math.hypot(mx, mz), th = d / R, ct = Math.cos(th), stt = Math.sin(th);
          const invD = d > 1e-3 ? stt / d : 0;
          const nx = job.c.x * ct + (mx * job.ex + mz * job.nx) * invD;
          const ny = job.c.y * ct + (mx * job.ey + mz * job.ny) * invD;
          const nz = job.c.z * ct + (mx * job.ez + mz * job.nz) * invD;
          job.buf[iy * LH + ix] = THREE.DataUtils.toHalfFloat(pl.heightAt(nx, ny, nz));
        }
      }
      job.row = rEnd;
    }
    if (job.row >= LH) {
      this.localHData.set(job.buf);
      this.localHTex.needsUpdate = true;
      const wu = this.waterMat.uniforms;
      wu.uWCenter.value.set(job.c.x * R, job.c.y * R, job.c.z * R);
      wu.uWE.value.set(job.ex, job.ey, job.ez);
      wu.uWN.value.set(job.nx, job.ny, job.nz);
      wu.uWHReady.value = 1;
      this._lhCenterN = job.c;
      this._lhJob = null;
    }
  }

  _airportExcluded(nx, ny, nz, isTree, hx, hz) {
    const pl = this.planet, sites = this._apFilter || pl.sites;
    for (let i = 0; i < sites.length; i++) {
      const ap = sites[i];
      const dot = ap.dirX * nx + ap.dirY * ny + ap.dirZ * nz;
      if (dot < 0.9992) continue; // 距机场 ~3 km 外快速跳过
      const r = R + ap.y;
      const inv = r / dot;
      const dx = nx * inv - ap.dirX * r, dy = ny * inv - ap.dirY * r, dz = nz * inv - ap.dirZ * r;
      const uS = dx * ap.Eap.x + dy * ap.Eap.y + dz * ap.Eap.z; // 带符号横向坐标: 跑道 u=0, 滑行道 u=-78, 停机坪 u∈[-176,-92]
      const u = Math.abs(uS), v = Math.abs(dx * ap.Nap.x + dy * ap.Nap.y + dz * ap.Nap.z);
      if (!isTree && u < ap.coreHW + 30 + hx && v < ap.coreHL + 30 + hz) return true;
      if (isTree && uS > -195 - hx && uS < 48 + hx && v < ap.len * 0.5 + 55 + hz) return true;
    }
    return false;
  }

  // 车辆逐帧在球面上推进: 位置完全由 (省, 格子, 起始相位, 速度, 时间) 决定, 世界固定
  _writeSphereCarMatrix(mesh, idx, car, elapsed) {
    const p = car.prov;
    const p0 = ((car.pos0 + car.speed * car.dir * elapsed) % CELL + CELL) % CELL;
    let lx, lz, ry;
    if (car.scenic) {
      lz = car.oz + p0;
      const laneHalf = p.scDef.fx?.lane ?? 2.6;
      const lane = car.dir > 0 ? laneHalf : -laneHalf;
      lx = roadXAt(p.scDef, lz) + lane;
      const dxr = roadXAt(p.scDef, lz + 3) - roadXAt(p.scDef, lz - 3);
      ry = Math.atan2(dxr, -6) + (car.dir > 0 ? 0 : Math.PI);
    } else if (car.vert) { lx = car.lane; lz = car.oz + p0; ry = car.dir > 0 ? 0 : Math.PI; }
    else { lx = car.ox + p0; lz = car.lane; ry = car.dir > 0 ? Math.PI / 2 : -Math.PI / 2; }
    const d = expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, lx, lz, this._dirTmp);
    if (this._airportExcluded(d.x, d.y, d.z, false, 2, 3)) {
      this._sV.set(0, 0, 0);
      this._pV.set(d.x * R, d.y * R, d.z * R);
      this._m4.compose(this._pV, car.qProv, this._sV);
      mesh.setMatrixAt(idx, this._m4);
      return;
    }
    const hTrue = this.meshGroundHeight(d.x, d.y, d.z);
    const nv = this._v1.set(d.x, d.y, d.z);
    const cVec = this._v2.set(p.cx, p.cy, p.cz);
    const axis = this._v3.crossVectors(cVec, nv);
    const al = axis.length();
    this._q1.copy(car.qProv);
    if (al > 1e-7) {
      axis.multiplyScalar(1 / al);
      this._q2.setFromAxisAngle(axis, Math.atan2(al, clamp(cVec.dot(nv), -1, 1)));
      this._q1.premultiply(this._q2);
    }
    this._e1.set(0, ry, 0, 'XYZ');
    this._q2.setFromEuler(this._e1);
    this._q1.multiply(this._q2);
    const yCar = hTrue < -0.2 ? car.y : hTrue + 0.92;
    const rr = R + yCar;
    this._pV.set(nv.x * rr, nv.y * rr, nv.z * rr);
    this._sV.set(2.1, 1.35, 4.6);
    this._m4.compose(this._pV, this._q1, this._sV);
    mesh.setMatrixAt(idx, this._m4);
  }

  /* ================= 风车 / 海洋灯塔帆船 / 降雪 / 机场 ================= */
  _placePropsSphere(nPlayer, dt, elapsed, night) {
    const pl = this.planet;
    // 1) 风车: 附近 plains / hills 省 1536m 网格确定性选址
    const showT = [];
    const tmp = { x: 0, y: 0, z: 0 };
    if (this.camAlt < 18000) {
      for (const p of pl.provinces) {
        if (p.biome !== 'plains' && p.biome !== 'hills') continue;
        const dot = p.cx * nPlayer.x + p.cy * nPlayer.y + p.cz * nPlayer.z;
        if (dot < Math.cos(20000 / R)) continue;
        logMapXY(nPlayer.x, nPlayer.y, nPlayer.z, p, this._tmp2);
        const lx0 = this._tmp2[0], lz0 = this._tmp2[1];
        const S = 1536, gx0 = Math.floor(lx0 / S), gz0 = Math.floor(lz0 / S);
        for (let dz = -3; dz <= 3; dz++) for (let dx = -3; dx <= 3; dx++) {
          const gx = gx0 + dx, gz = gz0 + dz;
          if (hash2(gx, gz, p.seed + 880) < 0.32) continue;
          const lx = (gx + 0.5) * S + (hash2(gx, gz, p.seed + 882) - 0.5) * 700;
          const lz = (gz + 0.5) * S + (hash2(gx, gz, p.seed + 884) - 0.5) * 700;
          expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, lx, lz, tmp);
          const d2p = (tmp.x - nPlayer.x) ** 2 + (tmp.y - nPlayer.y) ** 2 + (tmp.z - nPlayer.z) ** 2;
          if (d2p > (8500 / R) ** 2) continue;
          const hT = pl.heightAt(tmp.x, tmp.y, tmp.z);
          if (hT < 5 || hT > 480) continue;
          if (this._airportExcluded(tmp.x, tmp.y, tmp.z, false, 40, 40)) continue;
          showT.push({ d: { x: tmp.x, y: tmp.y, z: tmp.z }, h: hT, d2: d2p, key: `${p.index}:${gx}:${gz}` });
        }
      }
    }
    showT.sort((a, b) => a.d2 - b.d2);
    const usedT = new Set();
    const topT = [];
    for (const s of showT) { if (usedT.has(s.key)) continue; usedT.add(s.key); topT.push(s); if (topT.length >= this.turbines.length) break; }
    for (let i = 0; i < this.turbines.length; i++) {
      const t = this.turbines[i];
      if (i < topT.length) {
        const s = topT[i];
        t.g.visible = true;
        t.g.position.set(s.d.x * (R + s.h), s.d.y * (R + s.h), s.d.z * (R + s.h));
        const E2 = { x: 0, y: 0, z: 0 }, N2 = { x: 0, y: 0, z: 0 };
        tangentBasis(s.d.x, s.d.y, s.d.z, E2, N2);
        this._m4.makeBasis(this._v1.set(E2.x, E2.y, E2.z), this._v2.set(s.d.x, s.d.y, s.d.z), this._v3.set(-N2.x, -N2.y, -N2.z));
        t.g.quaternion.setFromRotationMatrix(this._m4);
        t.rotor.rotation.z += dt * t.speed;
      } else t.g.visible = false;
    }

    // 2) 海洋灯塔与帆船: 取最近的海洋生态省周期性岛链锚点
    const oceanP = [];
    for (const p of pl.provinces) {
      if (p.biome !== 'ocean') continue;
      const dot = p.cx * nPlayer.x + p.cy * nPlayer.y + p.cz * nPlayer.z;
      if (dot > Math.cos(26000 / R)) oceanP.push(p);
    }
    const lights = [], boats = [];
    if (this.camAlt < 22000 && oceanP.length) {
      const seen = new Set();
      for (const p of oceanP) {
        logMapXY(nPlayer.x, nPlayer.y, nPlayer.z, p, this._tmp2);
        for (let k = 0; k < 16; k++) {
          const pr = oceanProps(p.scDef, k);
          const aCx = pr.cx != null ? pr.cx : null;
          // oceanProps 返回 { cx, cz, light, boats } 或不含 cx —— 用 light/boats 自身坐标
          const rawPts = [];
          if (pr.light) rawPts.push({ type: 'l', x: pr.light.x, z: pr.light.z, y: pr.light.y, yaw: 0 });
          (pr.boats || []).forEach(b => rawPts.push({ type: 'b', x: b.x, z: b.z, y: 0, yaw: b.yaw }));
          for (const rp of rawPts) {
            // 周期镜像靠近玩家省局部坐标
            const px = rp.x + Math.round((this._tmp2[0] - rp.x) / 49152) * 49152;
            const pz = rp.z + Math.round((this._tmp2[1] - rp.z) / 49152) * 49152;
            expMapDir(p.cx, p.cy, p.cz, p.ex, p.ey, p.ez, p.nx, p.ny, p.nz, px, pz, tmp);
            const key = `${Math.round(tmp.x * 1e5)},${Math.round(tmp.z * 1e5)}`;
            if (seen.has(key)) continue;
            seen.add(key);
            const d2 = (tmp.x - nPlayer.x) ** 2 + (tmp.y - nPlayer.y) ** 2 + (tmp.z - nPlayer.z) ** 2;
            if (d2 > (13000 / R) ** 2) continue;
            const item = { ...rp, dx: tmp.x, dy: tmp.y, dz: tmp.z, d2 };
            if (rp.type === 'l') lights.push(item); else boats.push(item);
          }
          void aCx;
        }
      }
    }
    lights.sort((a, b) => a.d2 - b.d2); boats.sort((a, b) => a.d2 - b.d2);
    for (let i = 0; i < this.lighthouses.length; i++) {
      const lh = this.lighthouses[i];
      if (i < lights.length) {
        const l = lights[i];
        lh.g.visible = true;
        lh.g.position.set(l.dx * (R + Math.max(1.5, l.y) - 0.6), l.dy * (R + Math.max(1.5, l.y) - 0.6), l.dz * (R + Math.max(1.5, l.y) - 0.6));
        this._orientRadial(lh.g.quaternion, l.dx, l.dy, l.dz);
      } else lh.g.visible = false;
    }
    for (let i = 0; i < this.boats.length; i++) {
      const b = this.boats[i];
      if (i < boats.length) {
        const bo = boats[i];
        b.g.visible = true;
        const bob = Math.sin(elapsed * 0.9 + i * 1.7) * 0.35;
        const rr = R - 0.15 + bob;
        b.g.position.set(bo.dx * rr, bo.dy * rr, bo.dz * rr);
        this._orientRadial(b.g.quaternion, bo.dx, bo.dy, bo.dz);
        b.g.rotateY(bo.yaw + Math.sin(elapsed * 0.05 + i) * 0.25);
        b.g.rotateX(Math.sin(elapsed * 0.7 + i) * 0.03);
        b.g.rotateZ(Math.sin(elapsed * 0.8 + i) * 0.05);
      } else b.g.visible = false;
    }
    this.lhGlassMat.emissiveIntensity = night * 3.2;
  }

  _orientRadial(qOut, dx, dy, dz) {
    const E2 = { x: 0, y: 0, z: 0 }, N2 = { x: 0, y: 0, z: 0 };
    tangentBasis(dx, dy, dz, E2, N2);
    this._m4.makeBasis(this._v1.set(E2.x, E2.y, E2.z), this._v2.set(dx, dy, dz), this._v3.set(-N2.x, -N2.y, -N2.z));
    qOut.setFromRotationMatrix(this._m4);
  }

  /* ================= 曲面海水镜面倒影 (基于局部水面切平面) ================= */
  renderReflection(camera, renderer, quality, sky) {
    if (!this.waterMat) return;
    const camPos = this._v4.setFromMatrixPosition(camera.matrixWorld);
    const camAlt = camPos.length() - R;
    const wu = this.waterMat.uniforms;
    let on = quality !== 'low' && camAlt < 6000 && camAlt > -50 && sky && sky.sunLight && sky.sunLight.shadow.map && this.pWater.visible;
    if (on) {
      // 水陆可见性扇面预判 (覆盖画面下半部左中右 5 个方位 × 4 个距离, 0.45s 缓存; 旧实现只看正中心一条线导致侧方河流不开反射)
      const nowT = performance.now();
      if (this._wnCacheT && nowT - this._wnCacheT < 450) {
        on = this._wnCacheVal;
      } else {
        const nc = camPos.clone().normalize();
        const qW = camera.getWorldQuaternion(this._qWRefl || (this._qWRefl = new THREE.Quaternion()));
        const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(qW);
        const fH = fwd.clone().addScaledVector(nc, -fwd.dot(nc));
        if (fH.lengthSq() < 1e-8) fH.set(1, 0, 0); else fH.normalize();
        const rH = new THREE.Vector3().crossVectors(nc, fH).normalize();
        let waterNear = this.planet.heightAt(nc.x, nc.y, nc.z) < 2.0;
        for (let s = 1200; !waterNear && s <= 9000; s += 2600) {
          for (const lat of [-0.42, -0.21, 0, 0.21, 0.42]) {
            const ux = fH.x * s + rH.x * s * lat, uy = fH.y * s + rH.y * s * lat, uz = fH.z * s + rH.z * s * lat;
            const dU = Math.hypot(ux, uy, uz) || 1, th = dU / R, ct = Math.cos(th), stt = Math.sin(th);
            const dx = nc.x * ct + ux * (stt / dU), dy = nc.y * ct + uy * (stt / dU), dz = nc.z * ct + uz * (stt / dU);
            if (this.planet.heightAt(dx, dy, dz) < 1.5) { waterNear = true; break; }
          }
        }
        this._wnCacheT = nowT; this._wnCacheVal = waterNear;
        on = waterNear;
      }
    }
    if (!on) { wu.uReflOn.value = 0; return; }

    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    if (!this.reflRT) {
      this.reflRT = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: true, samples: 0 });
      this.reflRT.texture.minFilter = THREE.LinearFilter;
      this.reflRT.texture.magFilter = THREE.LinearFilter;
      this.reflRT.texture.generateMipmaps = false;
    }
    const rw = Math.max(2, Math.round(size.x * 0.4)), rh = Math.max(2, Math.round(size.y * 0.4));
    if (this.reflRT.width !== rw || this.reflRT.height !== rh) this.reflRT.setSize(rw, rh);

    // 水面切平面: 法线 = 相机径向 n, 平面常数 R
    const n = this._v1.copy(camPos).normalize();
    const p0 = this._v2.copy(n).multiplyScalar(R);
    const view = this._v3.copy(p0).sub(camPos); // camPos → p0
    if (view.dot(n) > 0) { wu.uReflOn.value = 0; return; }

    // 镜像相机位置 = camPos - 2 * ((camPos - p0)·n) * n
    const camToP0 = new THREE.Vector3().subVectors(p0, camPos);
    const reflPos = camPos.clone().addScaledVector(n, 2 * camToP0.dot(n));
    // 朝向: 反射主相机前向向量与上向量 (用世界四元数)
    const qW2 = camera.getWorldQuaternion(this._qWRefl || new THREE.Quaternion());
    const camDir = new THREE.Vector3(0, 0, -1).applyQuaternion(qW2);
    const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(qW2);
    const reflDir = camDir.clone().addScaledVector(n, -2 * camDir.dot(n));
    const reflUp = camUp.clone().addScaledVector(n, -2 * camUp.dot(n));

    const rc = this.reflCam;
    rc.position.copy(reflPos);
    rc.up.copy(reflUp);
    rc.lookAt(reflPos.clone().add(reflDir));
    rc.near = camera.near; rc.far = camera.far;
    rc.projectionMatrix.copy(camera.projectionMatrix);
    rc.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    rc.updateMatrixWorld();
    rc.matrixWorldInverse.copy(rc.matrixWorld).invert();

    // 斜近裁剪面 (Lengyel 算法): 裁剪水面以下几何
    this._reflPlane.setFromNormalAndCoplanarPoint(n, p0);
    this._reflPlane.applyMatrix4(rc.matrixWorldInverse);
    const clipPlane = this._q4.set(this._reflPlane.normal.x, this._reflPlane.normal.y, this._reflPlane.normal.z, this._reflPlane.constant);
    const proj = rc.projectionMatrix;
    const e = proj.elements;
    this._clipLocal.set(
      (Math.sign(clipPlane.x) + e[8]) / e[0],
      (Math.sign(clipPlane.y) + e[9]) / e[5],
      -1.0,
      (1.0 + e[10]) / e[14]
    );
    clipPlane.multiplyScalar(2.0 / clipPlane.dot(this._clipLocal));
    e[2] = clipPlane.x; e[6] = clipPlane.y; e[10] = clipPlane.z + 1.0; e[14] = clipPlane.w;
    proj.copy(rc.projectionMatrix);
    rc.projectionMatrixInverse.copy(proj).invert();

    // textureMatrix: bias * projection * view (把世界坐标映射到倒影纹理 UV)
    this._reflTexMat.set(
      0.5, 0.0, 0.0, 0.5,
      0.0, 0.5, 0.0, 0.5,
      0.0, 0.0, 0.5, 0.5,
      0.0, 0.0, 0.0, 1.0
    ).multiply(rc.projectionMatrix).multiply(rc.matrixWorldInverse);

    const prevWaterVis = this.pWater.visible;
    const prevHaloVis = this.halo ? this.halo.visible : false;
    const prevCloudVis = this.cloudShell ? this.cloudShell.visible : false;
    const prevFarVis = [];
    for (const m of Object.values(this.farInst || {})) { prevFarVis.push([m, m.visible]); m.visible = false; }
    this.pWater.visible = false;
    if (this.halo) this.halo.visible = false;
    if (this.cloudShell) this.cloudShell.visible = false;
    const prevTarget = renderer.getRenderTarget();
    const prevAuto = renderer.shadowMap.autoUpdate;
    renderer.shadowMap.autoUpdate = false;
    if (sky.uniforms) sky.uniforms.uRefl.value = 1;
    renderer.setRenderTarget(this.reflRT);
    renderer.render(this.scene, rc);
    if (sky.uniforms) sky.uniforms.uRefl.value = 0;
    renderer.shadowMap.autoUpdate = prevAuto;
    renderer.setRenderTarget(prevTarget);
    this.pWater.visible = prevWaterVis;
    if (this.halo) this.halo.visible = prevHaloVis;
    if (this.cloudShell) this.cloudShell.visible = prevCloudVis;
    for (const [m, v] of prevFarVis) m.visible = v;

    wu.uReflTex.value = this.reflRT.texture;
    wu.uReflOn.value = 1;
    wu.uReflMat.value.copy(this._reflTexMat);
  }

  /* ================= 主更新入口 ================= */
  update(o) {
    // o: { n (Vector3 径向单位向量), alt, heading, dt, realT, night, palette, sunDir (数组), sunEl, camPos (Vector3), localUp (Vector3), orbitFactor (0..1), basisQ, iceMix, sky }
    if (!this.planet || !this.shellReady) return;
    const dt = o.dt || 0.016;
    this.elapsed += dt;
    this.treeTime.value = this.elapsed;
    const nPlayer = o.n;
    this.camAlt = o.camPos.length() - R;
    const sunD = o.sunDir, sky = o.sky;
    this.orbitFactor = o.orbitFactor != null ? o.orbitFactor : (this.camAlt > 26000 ? 1 : 0);

    // 云量与场景调色盘
    const cloudDens = this.cloudDensity ?? 0.42;

    // 1) 全球壳体参数
    const su = this.shellMat.uniforms;
    su.uSunDir.value.set(sunD[0], sunD[1], sunD[2]).normalize();
    su.uSunColor.value.setRGB(...o.palette.sun, THREE.SRGBColorSpace);
    su.uSkyHor.value.setRGB(...o.palette.hor, THREE.SRGBColorSpace);
    su.uNightAmt.value = o.night;
    su.uTime.value = this.elapsed;
    su.uCloudAmt.value = cloudDens;
    // 近地飞行时, 在本地高精度瓦片覆盖范围内挖洞, 壳体略下沉作为无缝底衬
    const sinkK = clamp(1 - (this.camAlt - 18000) / 16000, 0, 1);
    const sinkTarget = -12 - 128 * sinkK * (1 - this.orbitFactor * 0.65);
    if (this._forceSink) { su.uSink.value = sinkTarget; this._forceSink = false; }
    else su.uSink.value += (sinkTarget - su.uSink.value) * Math.min(1, dt * 7);
    const holeArc = clamp(15500 + this.camAlt * 0.65, 16500, 20500);
    const holeTarget = (this.orbitFactor < 0.6 && this.camAlt < 24000) ? Math.cos(holeArc / R) : 2.0;
    su.uHoleCos.value = holeTarget;
    su.uHoleDir.value.copy(nPlayer);
    const fogC = this.scene.fog ? this.scene.fog.color : null;
    if (fogC) su.uFogColor.value.copy(fogC);
    su.uFogNear.value = this.scene.fog ? this.scene.fog.near : 6000;
    su.uFogFar.value = this.scene.fog ? this.scene.fog.far : 42000;
    su.uFogMix.value = (1 - this.orbitFactor) * clamp(1 - (this.camAlt - 8000) / 16000, 0, 1);
    this.shellGroup.visible = true;

    // 2) 深空星场 (高空/轨道可见; renderOrder -5 在天空穹顶之后、星球实体之前绘制, 实体自然遮挡星场)
    const spaceOn = this.camAlt > 25000 || this.orbitFactor > 0.6;
    this.spaceDome.visible = spaceOn;
    if (sky && sky.dome) sky.dome.visible = this.camAlt < 26000;
    if (spaceOn) {
      this.spaceDome.position.copy(o.camPos);
      this.spaceMat.uniforms.uSunDir.value.copy(su.uSunDir.value);
      this.spaceMat.uniforms.uSunColor.value.copy(su.uSunColor.value);
    }

    // 3) 大气光晕 (仅高空/轨道可见, 避免近地泛白)
    this.halo.visible = this.camAlt > 12000;
    this.haloMat.uniforms.uSunDir.value.copy(su.uSunDir.value);
    this.haloMat.uniforms.uOpacity.value = clamp((this.camAlt - 12000) / 26000, 0, 1);

    // 4) 云层壳 (仅高空与轨道看全球云系; 近地交给 Sky 体积云, 避免俯视穿过灰白云壳)
    this.cloudMat.uniforms.uSunDir.value.copy(su.uSunDir.value);
    this.cloudMat.uniforms.uSunColor.value.copy(su.uSunColor.value);
    this.cloudMat.uniforms.uSkyAmb.value.setRGB(...o.palette.hor, THREE.SRGBColorSpace);
    this.cloudMat.uniforms.uTime.value = this.elapsed;
    this.cloudMat.uniforms.uRot.value = this.elapsed * 0.0000025;
    const cloudAltK = clamp((this.camAlt - 11000) / 18000, 0, 1);
    this.cloudMat.uniforms.uAlpha.value = lerp(0.20, 0.86, cloudAltK);
    this.cloudShell.visible = this.camAlt > 11000 || this.orbitFactor > 0.08;

    // 5) 曲面海水 (高度 < 48 km 时启用精确测地水面)
    const waterOn = this.camAlt < 48000;
    this.pWater.visible = waterOn;
    if (waterOn) {
      const eo = { x: 0, y: 0, z: 0 }, no = { x: 0, y: 0, z: 0 };
      tangentBasis(nPlayer.x, nPlayer.y, nPlayer.z, eo, no);
      const wu = this.waterMat.uniforms;
      wu.uWaterC.value.copy(nPlayer);
      wu.uWaterE.value.set(eo.x, eo.y, eo.z);
      wu.uWaterN.value.set(no.x, no.y, no.z);
      wu.uTime.value = this.elapsed;
      wu.uSunDir.value.copy(su.uSunDir.value);
      wu.uSunColor.value.copy(su.uSunColor.value);
      wu.uSky.value.setRGB(...o.palette.hor, THREE.SRGBColorSpace);
      wu.uZenith.value.setRGB(...o.palette.zen, THREE.SRGBColorSpace);
      wu.uNight.value = o.night;
      const iceMix = o.iceMix || 0;
      wu.uIce.value = iceMix;
      if (!this._wcPal) {
        const mk = hx => new THREE.Color().setHex(hx, THREE.SRGBColorSpace);
        this._wcPal = { deepI: mk(0x0e2b3a), shalI: mk(0x1f5560), deepT: mk(0x0a3550), shalT: mk(0x1fa3a0), iceD: mk(0x6f92a8), iceS: mk(0xb8d2de) };
        this._tropMix = 1;
      }
      const wcp = this._wcPal;
      let tropT = 1;
      const cwW = this.planet._collectWeights(nPlayer.x, nPlayer.y, nPlayer.z);
      if (cwW.SEnv > 0.05 && cwW.n > 0) {
        let wOc = 0;
        for (let k = 0; k < cwW.n; k++) if (this.planet.provinces[this.planet._actIdx[k]].biome === 'ocean') wOc += this.planet._actW[k];
        tropT = clamp(wOc, 0, 1);
      }
      this._tropMix = lerp(this._tropMix, tropT, 0.05);
      const tm = this._tropMix;
      wu.uDeep.value.copy(wcp.deepI).lerp(wcp.deepT, tm).lerp(wcp.iceD, iceMix);
      wu.uShallow.value.copy(wcp.shalI).lerp(wcp.shalT, tm).lerp(wcp.iceS, iceMix);
      this._stepLocalHJob(this.camAlt < 18000 ? 1.3 : 0.35, nPlayer);
    }

    // 6) 局部 LOD 地形与实例散布 (近地模式)
    const detailOn = this.camAlt < 36000;
    this.pTerrainGroup.visible = detailOn;
    const showInst = this.camAlt < 17000;
    for (const m of Object.values(this.inst)) m.visible = showInst && m.count > 0;
    if (this.farInst) for (const m of Object.values(this.farInst)) m.visible = showInst && this.camAlt < 15500 && m.count > 0;

    // 锚点与切向量 uniform (片元细节贴图连续无拼接)
    this.detailUniforms.uAnchorP.value.copy(nPlayer).multiplyScalar(R);
    const eo = { x: 0, y: 0, z: 0 }, no = { x: 0, y: 0, z: 0 };
    tangentBasis(nPlayer.x, nPlayer.y, nPlayer.z, eo, no);
    this.detailUniforms.uAnchorE.value.set(eo.x, eo.y, eo.z);
    this.detailUniforms.uAnchorN.value.set(no.x, no.y, no.z);
    this.detailUniforms.uCloudAmt.value = clamp(cloudDens * 0.8, 0, 1) * (1 - o.night);
    this.detailUniforms.uSunDirW.value.copy(su.uSunDir.value);
    this.detailUniforms.uHazeWarm.value.copy(su.uSunColor.value).lerp(this.scene.fog.color, 0.35).multiplyScalar(1 - o.night * 0.85);

    if (detailOn) {
      // 地形瓦片与固定格子散布共享帧预算: 先建/升级瓦片, 再按距离由近及远生成格子, 最后同步重贴脏瓦片
      const tStr0 = performance.now();
      this.updateTerrainTiles(nPlayer, o.realT, o.tileBudget || 5.5);
      this._reseatDirtyTiles();
      if (showInst) {
        // 散布中心始终跟随玩家/相机径向 (与地形瓦片构建中心一致): 视线焦点在起飞俯瞰时可能远在地平线外
        const remB = 9.4 - (performance.now() - tStr0);
        if (remB > 0.8) this._updateScatter(nPlayer, remB);
      }
      this._flushCats();
    }

    // 车辆逐帧在球面上推进 (沿风景公路, 数量少; 位置由时间确定性决定, 世界固定)
    if (this.inst.car.visible && this.carsSphere.length) {
      const carMesh = this.inst.car;
      const nUpd = Math.min(this.carsSphere.length, 900);
      for (let i = 0; i < nUpd; i++) {
        const c = this.carsSphere[i];
        if (c.slot < carMesh.count) this._writeSphereCarMatrix(carMesh, c.slot, c, this.elapsed);
      }
      carMesh.instanceMatrix.clearUpdateRanges();
      carMesh.instanceMatrix.needsUpdate = true;
    }

    // 风车 / 灯塔 / 帆船
    if (this.camAlt < 24000) this._placePropsSphere(nPlayer, dt, this.elapsed, o.night);
    else {
      for (const t of this.turbines) t.g.visible = false;
      for (const l of this.lighthouses) l.g.visible = false;
      for (const b of this.boats) b.g.visible = false;
    }

    // 降雪: 当雪生态圈权重显著时, 围绕相机在下落局部系内飘雪
    const snowW = this.pSnowW || 0;
    this.snowPoints.visible = snowW > 0.22 && this.camAlt < 6500;
    if (this.snowPoints.visible) {
      this.snowGroup.position.copy(o.camPos);
      this.snowGroup.quaternion.copy(o.basisQ);
      const arr = this.snowPoints.geometry.attributes.position.array;
      const N = this.flakeVel.length;
      for (let i = 0; i < N; i++) {
        arr[i * 3 + 1] -= this.flakeVel[i] * dt;
        arr[i * 3] += (Math.sin(this.elapsed * 0.7 + this.flakePhase[i]) * 10 + 6) * dt;
        if (arr[i * 3 + 1] < -400) {
          arr[i * 3 + 1] += 1400;
          arr[i * 3] = (hash2(i, Math.floor(this.elapsed), 7) - 0.5) * 2800;
        }
        if (arr[i * 3] > 1400) arr[i * 3] -= 2800;
      }
      this.snowPoints.geometry.attributes.position.needsUpdate = true;
    }

    // 10 座真实机场: 距离可见性与灯光/雷达/风向袋更新
    const pixelScale = this.renderer ? this.renderer.getPixelRatio() : 1;
    for (const a of this.airports) {
      const dot = a.d.dot(nPlayer);
      const chord = Math.sqrt(Math.max(0, 2 * (1 - clamp(dot, -1, 1)))) * R;
      const vis = chord < 18000 && this.camAlt < 30000;
      a.field.group.visible = vis;
      if (vis) {
        const lu = a.field.lightUniforms;
        lu.uNight.value = Math.max(0.04, Math.min(1, o.night * 1.15));
        lu.uScale.value = pixelScale;
        a.field.radar.rotation.y += dt * 1.9;
        a.field.sockPivot.rotation.y = Math.sin((o.realT || 0) * 0.22) * 0.55 + 0.8;
      }
    }

    // 建筑夜景自发光
    const night = o.night;
    this.instMats.house.emissiveIntensity = night * 1.3;
    this.instMats.mid.emissiveIntensity = night * 1.3;
    this.instMats.tower.emissiveIntensity = night * 1.1;
    this.instMats.top.emissiveIntensity = night * 1.1;
    this.instMats.lampHead.emissiveIntensity = night * 2.6;

    void sky;
  }

  // 球面 groundAhead: 沿局部航向大圆方向前瞻 dist 米采样地形最大高度 (兼容旧签名包装在 main)
  groundAheadSphere(nVec, heading, dist = 900) {
    if (dist <= 0) return this.planet.heightAt(nVec.x, nVec.y, nVec.z);
    const eo = { x: 0, y: 0, z: 0 }, no = { x: 0, y: 0, z: 0 };
    tangentBasis(nVec.x, nVec.y, nVec.z, eo, no);
    const fx = -Math.sin(heading), fn = Math.cos(heading); // 东向分量与北向分量
    const fdx = eo.x * fx + no.x * fn, fdy = eo.y * fx + no.y * fn, fdz = eo.z * fx + no.z * fn;
    let m = -Infinity;
    const tmp = { x: 0, y: 0, z: 0 };
    for (let k = 0.25; k <= 1.001; k += 0.25) {
      const d = dist * k, th = d / R, ct = Math.cos(th), st = Math.sin(th);
      tmp.x = nVec.x * ct + fdx * st; tmp.y = nVec.y * ct + fdy * st; tmp.z = nVec.z * ct + fdz * st;
      const h = this.planet.heightAt(tmp.x, tmp.y, tmp.z);
      if (h > m) m = h;
    }
    return m;
  }
}

function nameIsCar(r) { return r.vert !== undefined || r.scenic !== undefined; }

void flakeTexture;
void WATER_Y;
