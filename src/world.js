import * as THREE from 'three';
import { clamp, lerp, hash2, smoothstep, valueNoise2 } from './noise.js';
import { terrainHeight, terrainColor, WATER_Y, roadXAt } from './scenes.js';
import { CELL, genCell, makeTextures, roofGeometry } from './city.js';
import { spruceTexture, larchTexture, birchTexture, crossTreeGeometry, addTreeSway } from './flora.js';

/* ---------- 静态世界瓦片地形 ----------
   世界按 TILE 切分为固定瓦片, 几何顶点只由世界坐标决定, 生成后不再改动。
   随飞行只增删窗口边缘的瓦片, 不重建、不变形, 从根本上消除地形闪烁。 */
const TILE = 3072;                 // 需被各档步长整除 (48 / 64 / 96)
const TILE_X_R = 14200;            // 横向可视半宽
const TILE_BACK = 3400, TILE_AHEAD = 33800;
const TILE_SEGS = { low: 32, medium: 48, high: 64 };
/* 旗舰场景: 近景高密度网格 + 远景逐级稀疏 + 裙边防裂缝 (步长 24/48/96m 等, 均整除 TILE) */
const FLAG_LOD = {
  high: [[3500, 128], [7600, 64], [1e9, 32]],
  medium: [[3200, 96], [7000, 48], [1e9, 24]],
  low: [[2800, 64], [6000, 32], [1e9, 16]],
};
const SKIRT_D = { 128: 130, 96: 160, 64: 220, 48: 280, 32: 400, 16: 540 };
const tileIdxCache = {};
function tileIndex(segs) {
  if (tileIdxCache[segs]) return tileIdxCache[segs];
  const n = segs + 1, idx = new Uint16Array(segs * segs * 6);
  let p = 0;
  for (let j = 0; j < segs; j++) for (let i = 0; i < segs; i++) {
    const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
    idx[p++] = a; idx[p++] = b; idx[p++] = c; idx[p++] = b; idx[p++] = d; idx[p++] = c;
  }
  tileIdxCache[segs] = idx;
  return idx;
}
/* 旗舰瓦片索引: 主网格 + 四边竖直裙边 (相邻瓦片不同 LOD 时遮住接缝) */
function tileIndexFlag(segs) {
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

/* ---------- 地表细节着色 + 风景公路 (片元级解析, 贴合地形, 永不间断/不 z-fight) ---------- */
const DETAIL_GLSL = `
float twHash(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p+34.345); return fract(p.x*p.y); }
float twNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  float a=twHash(i), b=twHash(i+vec2(1.0,0.0)), c=twHash(i+vec2(0.0,1.0)), d=twHash(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y); }
// 与 noise.js hash2/valueNoise2/scenicX 逐位一致 (uint32 模拟)
float twHashI(int x, int y, int seed){
  uint h = uint(x)*374761393u + uint(y)*668265263u + uint(seed)*1442695041u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return float(h) * (1.0/4294967296.0);
}
float twVN2(float x, float y, int seed){
  float fx = floor(x), fy = floor(y);
  int xi = int(fx), yi = int(fy);
  float xf = x - fx, yf = y - fy;
  float a = twHashI(xi,yi,seed), b = twHashI(xi+1,yi,seed);
  float c = twHashI(xi,yi+1,seed), d = twHashI(xi+1,yi+1,seed);
  float u = xf*xf*(3.0-2.0*xf), v = yf*yf*(3.0-2.0*yf);
  return a + (b-a)*u + (c-a)*v + (a-b-c+d)*u*v;
}
float twScenicX(float z){
  int sd = int(uSeed);
  return (twVN2(z*0.00011, 0.5, sd+900) - 0.5) * 3000.0
       + (twVN2(z*0.00052, 1.5, sd+901) - 0.5) * 520.0
       + (twVN2(z*0.0021,  2.5, sd+902) - 0.5) * 60.0;
}
`;
function addTerrainDetail(mat, roadU) {
  mat.onBeforeCompile = shader => {
    shader.uniforms.uRoadOn = roadU.uRoadOn;
    shader.uniforms.uSeed = roadU.uSeed;
    shader.uniforms.uForest = roadU.uForest;
    shader.uniforms.uOrigin = roadU.uOrigin;
    shader.uniforms.uDetail = roadU.uDetail;
    shader.vertexShader = 'varying vec3 vWPos;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
    );
    shader.fragmentShader = 'varying vec3 vWPos;\nuniform float uRoadOn;\nuniform float uSeed;\nuniform float uForest;\nuniform vec2 uOrigin;\nuniform sampler2D uDetail;\n' + DETAIL_GLSL + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        float twDist = distance(vWPos, cameraPosition);
        // 还原真实世界坐标 (渲染 z = progress - 世界 z), 噪声/公路随世界锚定不滑动
        vec2 twW = vec2(vWPos.x + uOrigin.x, uOrigin.y - vWPos.z);
        float twFadeN = 1.0 - smoothstep(40.0, 190.0, twDist);
        float twFadeM = 1.0 - smoothstep(1800.0, 5600.0, twDist);
        float twN = 0.6*twNoise(twW*0.055) + 0.4*twNoise(twW*0.23);
        float twM = twNoise(twW*0.0045);
        diffuseColor.rgb *= (0.96 + 0.08*mix(0.5, twN, twFadeN)) * (0.95 + 0.10*mix(0.5, twM, twFadeM));
        // 中景地表肌理 (60~200m 尺度): 让千米内外的草坡/雪原/田野不再是均匀色块
        float twMid = 0.55*twNoise(twW*0.017) + 0.45*twNoise(twW*0.041);
        float twFadeMid = smoothstep(120.0, 380.0, twDist) * (1.0 - smoothstep(4500.0, 8000.0, twDist));
        diffuseColor.rgb *= 0.93 + 0.14*mix(0.5, twMid, twFadeMid);
        // 平铺噪声贴图 (R 颗粒 / G 斑块 / B 色块): 草皮、雪面、岩石的近中景细节, 远景淡出避免重复感
        float twDT = 1.0 - smoothstep(2400.0, 6800.0, twDist);
        if (twDT > 0.001) {
          vec3 dA = texture2D(uDetail, twW * 0.0105).rgb;
          vec3 dB = texture2D(uDetail, twW * 0.033).rgb;
          float grainT = (dA.r * 0.5 + dB.r * 0.5) - 0.5;
          float clumpT = (dA.g * 0.55 + dB.b * 0.45) - 0.5;
          diffuseColor.rgb *= 1.0 + (grainT * 0.24 + clumpT * 0.30) * twDT;
        }
        // 森林中远景: 在稀疏树冠之间叠加 30~50m 尺度的冠层明暗纹理, 高处看是连续林海
        if (uForest > 0.5) {
          float twCan = twNoise(twW*0.020)*0.6 + twNoise(twW*0.043)*0.4;
          float twCanF = smoothstep(40.0, 360.0, twDist);
          diffuseColor.rgb *= mix(1.0, 0.62 + 0.75*smoothstep(0.26, 0.74, twCan), twCanF);
        }
        if (uRoadOn > 0.5 && vWPos.y > 5.0) {
          float rd = abs(twW.x - twScenicX(twW.y));
          float raa = max(fwidth(rd), 0.06);
          float rm = 1.0 - smoothstep(10.0 - raa, 10.0 + raa, rd);
          if (rm > 0.001) {
            float edge = 1.0 - smoothstep(0.24, 0.24 + raa*0.8, abs(rd - 8.85));
            float dash = step(fract(twW.y / 9.0), 0.5) * (1.0 - smoothstep(0.16, 0.16 + raa*0.8, rd));
            vec3 rc = vec3(0.068, 0.071, 0.076);
            rc = mix(rc, vec3(0.34, 0.35, 0.35), edge * 0.8);
            rc = mix(rc, vec3(0.42, 0.40, 0.28), dash * 0.85);
            diffuseColor.rgb = mix(diffuseColor.rgb, rc, rm);
          }
        }`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        {
          vec2 twW2 = vec2(vWPos.x + uOrigin.x, uOrigin.y - vWPos.z);
          float twFadeB = 1.0 - smoothstep(40.0, 220.0, twDist);
          vec2 q = twW2*0.10; float e = 0.7;
          float h0 = twNoise(q), hx = twNoise(q+vec2(e,0.0)), hz = twNoise(q+vec2(0.0,e));
          vec3 gw = vec3(-(hx-h0)*0.17, 0.0, -(hz-h0)*0.17) * twFadeB;
          normal = normalize(normal + (viewMatrix * vec4(gw, 0.0)).xyz);
        }`);
  };
}

/* ---------- 旗舰场景地形材质: 岩石层理 / 雪线锐化 / 林下冠层 / 湖畔公路 ---------- */
const FLAG_GLSL = `
float twAlpineRoadX(float z){
  int sd = int(uSeed);
  float vx = sin(z*0.000115 + float(sd)*0.0007)*460.0
           + sin(z*0.00031 + float(sd)*0.0013 + 1.1)*170.0
           + (twVN2(z*0.0009, 3.7, sd+911) - 0.5)*140.0;
  float ln = twVN2(z*0.00019, 1.5, sd+920) + (twVN2(z*0.00057, 5.5, sd+921) - 0.5)*0.18;
  float lake = smoothstep(0.50, 0.66, ln);
  float rx = vx + sin(z*0.0011 + float(sd)*0.004)*60.0 + sin(z*0.0027 + 0.7)*26.0;
  return rx + 190.0 + lake*520.0 + sin(z*0.00083 + 0.6)*45.0 + (twVN2(z*0.0005, 9.1, sd+960) - 0.5)*90.0;
}
`;
function addTerrainDetailFlag(mat, roadU) {
  mat.onBeforeCompile = shader => {
    shader.uniforms.uSeed = roadU.uSeed;
    shader.uniforms.uOrigin = roadU.uOrigin;
    shader.uniforms.uDetail = roadU.uDetail;
    shader.uniforms.uRock = roadU.uRock;
    shader.uniforms.uCloudOff = roadU.uCloudOff;
    shader.uniforms.uCloudTh = roadU.uCloudTh;
    shader.uniforms.uCloudAmt = roadU.uCloudAmt;
    shader.vertexShader = 'attribute float aShade;\nvarying vec3 vWPos;\nvarying float vShade;\nvarying vec3 vWNorm;\nvarying float vTrueY;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n vShade = aShade;\n vWNorm = normal;\n vTrueY = position.y;'
    );
    shader.fragmentShader = 'varying vec3 vWPos;\nvarying float vShade;\nvarying vec3 vWNorm;\nvarying float vTrueY;\nuniform float uSeed;\nuniform vec2 uOrigin;\nuniform sampler2D uDetail;\nuniform sampler2D uRock;\nuniform vec2 uCloudOff;\nuniform float uCloudTh;\nuniform float uCloudAmt;\n' + DETAIL_GLSL + FLAG_GLSL + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        // vTrueY: 顶点真实海拔 (镜像倒影通道中场景 y 轴翻转, 仍用真实高度驱动雪线/岸线/岩石)
        float twH = vTrueY;
        float twDist = distance(vec3(vWPos.x, twH, vWPos.z), cameraPosition);
        vec2 twW = vec2(vWPos.x + uOrigin.x, uOrigin.y - vWPos.z);
        float twSlope = clamp(1.0 - vWNorm.y, 0.0, 1.0);
        diffuseColor.rgb *= vShade;
        // 多尺度地表肌理: 近景草皮/颗粒 → 中景斑块, 消除光滑纯色坡面
        float twDetN = 1.0 - smoothstep(120.0, 640.0, twDist);
        float twDetF = 1.0 - smoothstep(1800.0, 5800.0, twDist);
        vec2 twR = vec2(twW.x * 0.866 - twW.y * 0.5, twW.x * 0.5 + twW.y * 0.866);
        float twM1 = twNoise(twR * 0.019);
        float twM2 = twNoise(twR * 0.058 + 3.1);
        float twM3 = twNoise(twR * 0.185 + 7.7);
        float twMott = (twM1 - 0.5) * 0.16 + ((twM2 - 0.5) * 0.14 + (twM3 - 0.5) * 0.16) * twDetN;
        diffuseColor.rgb *= 1.0 + twMott * mix(0.55, 1.0, twDetF);
        if (twDetF > 0.001) {
          vec3 dA = texture2D(uDetail, twW * 0.0105).rgb;
          vec3 dB = texture2D(uDetail, twW * 0.0335).rgb;
          float dC = texture2D(uDetail, twW * 0.105).r;
          float dD = texture2D(uDetail, twW * 0.31).r;
          float twMicro = 1.0 - smoothstep(160.0, 560.0, twDist);
          float gFine = (dA.r - 0.5) * 0.30 + (dB.r - 0.5) * 0.30 + (dC - 0.5) * 0.26 * twDetN + (dD - 0.5) * 0.34 * twMicro;
          float gClump = (dA.g - 0.5) * 0.34 + (dB.b - 0.5) * 0.30;
          float grassN = (twNoise(twR * vec2(0.14, 0.31)) - 0.5) * 0.18 * twDetN;
          diffuseColor.rgb *= 1.0 + (gFine + gClump + grassN) * twDetF;
          // 色相微移: 草皮在暖黄绿与深绿之间自然过渡
          diffuseColor.rgb += vec3(0.020, 0.012, -0.010) * (dA.g + dB.b - 1.0) * twDetF;
        }
        // 林下: 冠层明暗纹理 + 松针层
        float twFZone = smoothstep(5.0, 22.0, twH) * (1.0 - smoothstep(620.0, 880.0, twH)) * (1.0 - smoothstep(0.20, 0.34, twSlope));
        if (twFZone > 0.02) {
          float twCan = twNoise(twW*0.021)*0.6 + twNoise(twW*0.047)*0.4;
          float twCanF = smoothstep(45.0, 260.0, twDist);
          diffuseColor.rgb *= mix(1.0, 0.60 + 0.76*smoothstep(0.23, 0.75, twCan), twFZone * twCanF);
          // 中景树冠颗粒: 让成片森林在数公里内呈现树顶团簇质感而非平滑深绿
          float twCan2 = twNoise(twW * 0.115) * 0.5 + twNoise(twW * 0.230) * 0.5;
          float twCan2F = smoothstep(60.0, 200.0, twDist) * (1.0 - smoothstep(1500.0, 3400.0, twDist));
          diffuseColor.rgb *= 1.0 + (twCan2 - 0.5) * 0.36 * twFZone * twCan2F;
          float twLitter = twNoise(twW * 0.135) - 0.5;
          diffuseColor.rgb *= 1.0 + twLitter * 0.30 * (1.0 - smoothstep(20.0, 110.0, twDist)) * twFZone;
        }
        // 岩壁: 层理 + 裂隙 + 颗粒 + 宏观色变 (u 水平, v 高程)
        float twRockN = twNoise(twW * 0.0042) - 0.5;
        float rockM = smoothstep(0.075, 0.20, twSlope + twRockN * 0.045 + smoothstep(860.0, 1280.0, twH) * 0.05);
        float rockNear = 1.0 - smoothstep(4200.0, 9000.0, twDist);
        if (rockM * rockNear > 0.002) {
          float rWarp = (twNoise(twW * 0.0055) - 0.5) * 36.0;
          vec3 rA = texture2D(uRock, vec2((twW.x + twW.y * 0.6) * 0.0030 + twH * 0.0011, twH * 0.0058 + rWarp * 0.12)).rgb;
          vec3 rB = texture2D(uRock, vec2((twW.y - twW.x * 0.5) * 0.0068, twH * 0.017 + rWarp * 0.24) + 0.37).rgb;
          vec3 rC = texture2D(uRock, vec2((twW.x - twW.y) * 0.00085, twH * 0.0013) + 0.61).rgb;
          float rGrain = rA.r * 0.55 + rB.r * 0.45;
          float rStrata = rA.g * 0.56 + rB.g * 0.26 + rC.g * 0.18;
          vec3 rkCol = mix(vec3(0.040, 0.044, 0.051), vec3(0.210, 0.216, 0.228), rStrata);
          rkCol *= 0.70 + 0.60 * rGrain;
          rkCol *= 1.0 - 0.60 * rA.b * rB.b;
          rkCol *= 0.82 + 0.36 * rC.r;
          float rWarm = twNoise(twW * 0.0019 + vec2(5.0, 9.0));
          rkCol = mix(rkCol, rkCol * vec3(1.06, 1.0, 0.92), smoothstep(0.35, 0.7, rWarm));
          rkCol = mix(rkCol, rkCol * vec3(0.92, 0.96, 1.04), smoothstep(0.4, 0.7, 1.0 - rWarm));
          diffuseColor.rgb = mix(diffuseColor.rgb, rkCol, rockM * rockNear * 0.94);
        }
        // 雪线: 碎片雪与岩壁积雪 (锐化雪线边缘并向岩缝延伸)
        float twSnowLine = 1100.0 + (twNoise(twW * 0.0008 + vec2(17.0, 5.0)) - 0.5) * 560.0;
        float twSnowM = smoothstep(twSnowLine - 25.0, twSnowLine + 90.0, twH + (twNoise(twW * 0.0075) - 0.5) * 170.0 + (twNoise(twW * 0.031) - 0.5) * 60.0);
        twSnowM *= 1.0 - smoothstep(0.15, 0.40, twSlope + (twNoise(twW * 0.006 + vec2(3.1, 8.7)) - 0.5) * 0.10 + (twNoise(twW * 0.024) - 0.5) * 0.08);
        if (twSnowM > 0.002) {
          float sn = twNoise(twW * 0.018) * 0.6 + twNoise(twW * 0.07) * 0.4;
          vec3 snowC = mix(vec3(0.62, 0.67, 0.74), vec3(0.86, 0.89, 0.93), sn);
          diffuseColor.rgb = mix(diffuseColor.rgb, snowC, twSnowM * 0.92);
        }
        // 湖岸/河岸: 片元级砾石滩 + 水线湿痕 (贴合真实水位, 柔化水陆硬边)
        if (twH > -4.5 && twH < 5.2) {
          float twShN = twNoise(twW * 0.13) * 0.6 + twNoise(twW * 0.41) * 0.4;
          float twShW = (twNoise(twW * 0.018 + vec2(6.3, 2.9)) - 0.5) * 2.0;
          float twBand = 1.8 + twShW * 1.1 + (twShN - 0.5) * 1.0;
          float twGrvM = (1.0 - smoothstep(twBand - 0.65, twBand + 1.05, twH - (twShN - 0.5) * 0.9)) * smoothstep(-3.6, -0.8, twH);
          float twPeb = texture2D(uDetail, twW * 0.17).r * 0.55 + texture2D(uRock, twW * 0.055).r * 0.45;
          float twPebF = twNoise(twW * 0.80) * 0.5 + twNoise(twW * 2.10) * 0.5;
          float twNear = 1.0 - smoothstep(180.0, 760.0, twDist);
          vec3 twGrv = mix(vec3(0.024, 0.023, 0.022), vec3(0.094, 0.088, 0.076), clamp(twPeb * 0.55 + twPebF * 0.45, 0.0, 1.0));
          twGrv += vec3(0.042, 0.040, 0.034) * smoothstep(0.70, 0.92, twPebF) * twNear;
          // 贴水湿石带: 水线以上约 1m 明显压暗, 水下河床压至深色湿石 (降低水陆交界对比)
          float twWet = 1.0 - smoothstep(0.05, 1.15, twH + (twShN - 0.5) * 0.45);
          twGrv *= mix(1.0, 0.32, twWet);
          twGrv *= mix(1.0, 0.55, 1.0 - smoothstep(-0.1, 0.5, twH));
          diffuseColor.rgb = mix(diffuseColor.rgb, twGrv * vShade, twGrvM * 0.95);
        }
        // 湖畔公路: 解析中心线与散布侧 alpineRoadX 一致
        float roadM = 0.0;
        float rd = abs(twW.x - twAlpineRoadX(twW.y));
        float raa = max(fwidth(rd), 0.045);
        float roadVis = 1.0 - smoothstep(7000.0, 12500.0, twDist);
        float landM = smoothstep(0.35, 1.5, twH);
        if (rd < 9.0 + raa && roadVis * landM > 0.001) {
          float aspM = 1.0 - smoothstep(6.0 - raa, 6.0 + raa, rd);
          float shM = (1.0 - smoothstep(8.6 - raa, 8.6 + raa, rd)) * (1.0 - aspM);
          float agg = twNoise(twW * 0.55) * 0.5 + twNoise(twW * 1.9) * 0.5;
          float toneN = twNoise(twW * vec2(0.02, 0.045));
          vec3 asp = vec3(0.043, 0.046, 0.052) * (0.82 + 0.36 * agg) * (0.88 + 0.24 * toneN);
          float tr1 = (rd - 2.1) / 0.60, tr2 = (rd - 3.9) / 0.60;
          asp *= 1.0 + (exp(-tr1*tr1) + exp(-tr2*tr2)) * 0.11;
          float lineFade = 1.0 - smoothstep(0.06, 0.60, raa);
          float edgeL = 1.0 - smoothstep(0.09, 0.09 + raa, abs(rd - 5.35));
          float dashAA = max(fwidth(twW.y / 9.0), 0.0008);
          float dc = fract(twW.y / 9.0 + 0.13);
          float dash = smoothstep(0.0, dashAA, dc) * (1.0 - smoothstep(0.42, 0.42 + dashAA, dc))
                     * (1.0 - smoothstep(0.08, 0.08 + raa, rd));
          float lineM = clamp(edgeL + dash, 0.0, 1.0) * lineFade;
          asp = mix(asp, vec3(0.62, 0.62, 0.58) * (0.86 + 0.20 * agg), lineM * 0.92);
          vec3 grv = vec3(0.125, 0.118, 0.104) * (0.72 + 0.52 * twNoise(twW * 0.9));
          vec3 rc = mix(asp, grv, shM / max(aspM + shM, 1e-3));
          roadM = (aspM + shM) * roadVis * landM;
          diffuseColor.rgb = mix(diffuseColor.rgb, rc, roadM);
        }
        // 云影: 世界锚定的软边云影斑块 (旗舰场景, 与天空云层同步漂移)
        if (uCloudAmt > 0.001) {
          vec2 cs = (twW + uCloudOff) * 0.00007;
          float cn = (0.5*twNoise(cs) + 0.25*twNoise(cs*2.03 + vec2(11.3, 7.1)) + 0.125*twNoise(cs*4.12 + vec2(5.1, 3.7))) / 0.875;
          float csh = smoothstep(uCloudTh, uCloudTh + 0.10, cn);
          diffuseColor.rgb *= 1.0 - 0.30 * csh * uCloudAmt;
        }`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        {
          vec2 twW2 = vec2(vWPos.x + uOrigin.x, uOrigin.y - vWPos.z);
          vec3 gw = vec3(0.0);
          float twSlopeN = clamp(1.0 - vWNorm.y, 0.0, 1.0);
          float twFadeB = 1.0 - smoothstep(30.0, 170.0, twDist);
          if (twFadeB > 0.001) {
            vec2 q = twW2 * 0.11; float ee = 0.6;
            float h0 = twNoise(q), hx = twNoise(q + vec2(ee, 0.0)), hz = twNoise(q + vec2(0.0, ee));
            float slK = mix(0.25, 0.10, clamp((twSlopeN - 0.12) / 0.2, 0.0, 1.0)) * (1.0 - roadM * 0.8);
            gw += vec3(-(hx - h0) * slK, 0.0, -(hz - h0) * slK) * twFadeB;
            // 近景草皮/碎石细颗粒凹凸 (数米尺度, 低空掠过时地表不再平滑)
            vec2 qs = twW2 * 0.36 + vec2(1.7, 4.3); float es = 0.6;
            float s0 = twNoise(qs), sx = twNoise(qs + vec2(es, 0.0)), sz = twNoise(qs + vec2(0.0, es));
            float sK = mix(0.30, 0.17, clamp((twSlopeN - 0.12) / 0.2, 0.0, 1.0)) * (1.0 - roadM * 0.75);
            gw += vec3(-(sx - s0) * sK, 0.0, -(sz - s0) * sK) * twFadeB;
          }
          // 中景起伏 (150m~数公里): 草甸与山体表面的中尺度沟壑/鼓包明暗
          float twFadeR = smoothstep(70.0, 360.0, twDist) * (1.0 - smoothstep(2200.0, 5600.0, twDist));
          if (twFadeR > 0.001) {
            vec2 qm = twW2 * 0.0125 + vec2(4.7, 1.3); float em = 0.7;
            float m0 = twNoise(qm), mx = twNoise(qm + vec2(em, 0.0)), mz = twNoise(qm + vec2(0.0, em));
            float mK = mix(0.17, 0.34, clamp((twSlopeN - 0.06) / 0.24, 0.0, 1.0)) * (1.0 - roadM * 0.9);
            gw += vec3(-(mx - m0) * mK, 0.0, -(mz - m0) * mK) * twFadeR;
          }
          // 岩壁层理凹凸: 纹理梯度令岩面在斜光下有真实棱线与沟槽
          float twRockFade = smoothstep(0.085, 0.22, twSlopeN + smoothstep(860.0, 1280.0, vTrueY) * 0.05) * (1.0 - smoothstep(1100.0, 4200.0, twDist));
          if (twRockFade > 0.001) {
            vec2 ru = vec2((twW2.x + twW2.y * 0.6) * 0.0030 + vTrueY * 0.0011, vTrueY * 0.0058);
            float rr0 = texture2D(uRock, ru).r;
            float rrx = texture2D(uRock, ru + vec2(0.012, 0.0)).r;
            float rrz = texture2D(uRock, ru + vec2(0.0, 0.012)).r;
            float rK = 0.72 * twRockFade * (1.0 - roadM);
            gw += vec3(-(rrx - rr0) * rK, 0.0, -(rrz - rr0) * rK);
          }
          if (dot(gw, gw) > 1e-8) normal = normalize(normal + (viewMatrix * vec4(gw, 0.0)).xyz);
        }`);
  };
}

/* 岩石细节贴图: R 颗粒 / G 层理 / B 裂隙 (可平铺) */
function rockTexture() {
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
function cloudTexture() {
  const s = 128;
  const c = document.createElement('canvas'); c.width = s; c.height = s;
  const g = c.getContext('2d');
  // 蓬松积云团: 底部略平, 顶部小云朵层层堆叠, 边缘柔化不呈规则圆斑
  const blobs = [
    [64, 80, 50, 0.46], [42, 84, 34, 0.70], [88, 82, 36, 0.70],
    [62, 64, 34, 0.82], [46, 72, 26, 0.82], [80, 70, 28, 0.82],
    [64, 50, 26, 0.88], [52, 56, 19, 0.82], [76, 56, 20, 0.82],
    [58, 40, 15, 0.72], [70, 42, 15, 0.72], [34, 88, 20, 0.50], [96, 88, 20, 0.50],
  ];
  for (const [x, y, r, a] of blobs) {
    const grad = g.createRadialGradient(x, y - r * 0.15, r * 0.08, x, y, r);
    grad.addColorStop(0, `rgba(255,255,255,${a})`);
    grad.addColorStop(0.55, `rgba(255,255,255,${a * 0.5})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad;
    g.beginPath(); g.arc(x, y, r, 0, 6.3); g.fill();
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* 可平铺地表噪声贴图: R 细颗粒 / G 中斑块 / B 粗色块 (各 3 个倍频) */
function detailTexture() {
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
function canopyGeometry() {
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
function coniferGeometry() {
  // 三层塔形针叶树: 共 21 个三角面, 轮廓像云杉/冷杉
  return tierCones([
    { r: 0.52, h: 0.52, y: -0.24 },
    { r: 0.40, h: 0.46, y: 0.06 },
    { r: 0.28, h: 0.42, y: 0.32 },
  ]);
}
function snowcapGeometry() {
  return tierCones([
    { r: 0.34, h: 0.58, y: -0.22 },
    { r: 0.27, h: 0.46, y: 0.13 },
  ]);
}

function flakeTexture() {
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
const WATER_VERT = `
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
const WATER_FRAG = `
varying vec3 vWorld; varying vec3 vView;
uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSky;
uniform vec3 uDeep; uniform vec3 uShallow; uniform float uNight; uniform vec2 uOrigin;
uniform sampler2D uHeightTex; uniform vec2 uHCenter; uniform float uHSpan; uniform float uIce;
#include <fog_pars_fragment>
float wHash(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p+34.345); return fract(p.x*p.y); }
float wNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  float a=wHash(i), b=wHash(i+vec2(1.0,0.0)), c=wHash(i+vec2(0.0,1.0)), d=wHash(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y); }
float sampleH(sampler2D tex, vec2 center, vec2 xz){
  vec2 uv = (xz - center) / uHSpan + 0.5;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return -200.0;
  return texture2D(tex, uv).r;
}
void main(){
  // 渲染空间 → 真实世界坐标, 岸线采样与波纹都锚定世界
  vec2 wW = vec2(vWorld.x + uOrigin.x, uOrigin.y - vWorld.z);
  float h = sampleH(uHeightTex, uHCenter, wW);
  float shallow = smoothstep(-20.0, -1.0, h);
  vec3 base = mix(uDeep, uShallow, shallow * 0.85);
  float foam = smoothstep(-3.2, -0.5, h) * (1.0 - smoothstep(0.0, 1.2, h));
  float distW = length(vView);
  // 远处衰减波面法线, 避免亚像素波纹在太阳高光里闪烁
  float wFar = 1.0 - smoothstep(2500.0, 15000.0, distW);

  vec2 p = wW * 0.0016;
  float t = uTime;
  vec3 n = normalize(vec3(
    (sin(p.x*3.1+t*0.9)*0.028 + sin(p.x*7.3-t*1.7+p.y*2.0)*0.014 + sin(p.y*5.1+t*0.6)*0.011) * wFar,
    1.0,
    (sin(p.y*3.7+t*1.1)*0.028 + sin(p.y*8.1+t*1.3+p.x*1.7)*0.014 + sin(p.x*4.3-t*0.8)*0.011) * wFar));
  vec3 V = normalize(vView);
  float fres = pow(1.0 - max(dot(V, n), 0.0), 5.0);
  vec3 col = mix(base, uSky, clamp(fres*0.62+0.06, 0.0, 1.0));
  // 大尺度水色变化 (洋流/深浅): 避免整片水面颜色均匀
  float wVar = wNoise(wW * 0.00035 + vec2(uTime * 0.004, 0.0));
  col *= 0.93 + 0.14 * wVar;
  vec3 R = reflect(-normalize(uSunDir), n);
  float spec = pow(max(dot(R, V), 0.0), 110.0);
  col += uSunColor * spec * 0.30 * wFar * (1.0 - uNight*0.8);
  float sparkle = pow(max(dot(R, V), 0.0), 400.0);
  col += uSunColor * sparkle * 0.03 * wFar * (1.0-uNight);
  // 岸线浪花
  float fw = mix(0.75, 0.55 + 0.45 * wNoise(wW * 0.05 + vec2(t * 0.30, -t * 0.20)), 1.0 - smoothstep(1200.0, 5000.0, distW));
  col = mix(col, vec3(0.90, 0.94, 0.96), foam * fw * 0.30 * (1.0 - uNight * 0.6));

  if (uIce > 0.5) {
    float crack = wNoise(wW * 0.012) * 0.6 + wNoise(wW * 0.05) * 0.4;
    crack = mix(0.5, crack, 1.0 - smoothstep(1800.0, 8000.0, distW));
    col = mix(vec3(0.72, 0.82, 0.88), vec3(0.9, 0.95, 0.98), crack);
    col = mix(col, uSky, fres * 0.25);
    col += uSunColor * pow(max(dot(R, V), 0.0), 60.0) * 0.2 * wFar;
  }
  col *= 1.0 - uNight * 0.72;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

/* 旗舰场景水面: 风场驱动的多波段各向异性波纹 (涌浪/中浪/碎浪/毛细波, 阵风斑块 + 域扭曲 + 距离 LOD),
   倒影按扰动反射方向与平静反射方向的屏幕投影差做角偏移 (与视角/距离物理一致), 菲涅尔混合深浅水色,
   太阳波光与波峰散射, 平面倒影 RT + 远处柔化; 岸线保持宽过渡无高频浪花, 水线稳定不闪烁 */
const WATER_HI_FRAG = `
varying vec3 vWorld; varying vec3 vView;
uniform float uTime; uniform vec3 uSunDir; uniform vec3 uSunColor; uniform vec3 uSky; uniform vec3 uZenith;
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
  vec3 body = mix(uDeep, uShallow, clamp(shallowT * 0.24, 0.0, 1.0));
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
  vec2 wind = vec2(dot(wW, wd), dot(wW, wp));
  vec2 wind2 = vec2(dot(wW, wd2), dot(wW, wp2));
  // 阵风斑块: 沿风向拉长并缓慢漂移, 阵风处碎浪更密 (湖面风纹明暗交错)
  float gn = 0.65 * wNoise(vec2(wind.x * 0.0020 - t * 0.016, wind.y * 0.0048 + 2.1))
           + 0.35 * wNoise(vec2(wind.x * 0.0056 - t * 0.030, wind.y * 0.0128 + 7.4));
  float gust = smoothstep(0.30, 0.78, gn);
  float gustA = mix(0.42, 1.0, gust);
  // 低频谱域扭曲: 打散规则噪声格点, 让波峰线自然弯曲
  vec2 warp = (vec2(wNoise(wW * 0.0034 + vec2(t * 0.010, 3.1)),
                    wNoise(wW * 0.0034 + vec2(7.7, -t * 0.008))) - 0.5) * 1.5;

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
  float gs = length(g);
  if (gs > 0.34) g *= 0.34 / gs;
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
  float glitK = (1.0 - 0.62 * smoothstep(2500.0, 12000.0, distW)) * dayK;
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
  if (uIce > 0.5) {
    float crack = wNoise(wW * 0.012) * 0.6 + wNoise(wW * 0.05) * 0.4;
    col = mix(vec3(0.72, 0.82, 0.88), vec3(0.9, 0.95, 0.98), crack);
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
const CATS = {
  roadH:    { cap: 2400,  shadow: 'receive' },
  roadV:    { cap: 4200,  shadow: 'receive' },
  house:    { cap: 19000, shadow: 'both' },
  roof:     { cap: 19000, shadow: 'both' },
  mid:      { cap: 6500,  shadow: 'both' },
  tower:    { cap: 1700,  shadow: 'both' },
  top:      { cap: 1000,  shadow: 'both' },
  detail:   { cap: 8000,  shadow: 'cast' },
  canopy:   { cap: 44000, shadow: 'both' },
  conifer:  { cap: 30000, shadow: 'both' },
  snowcap:  { cap: 34000, shadow: 'none' },
  trunk:    { cap: 19000, shadow: 'cast' },
  car:      { cap: 2200,  shadow: 'cast' },
  lamp:     { cap: 2000,  shadow: 'none' },
  lampHead: { cap: 2000,  shadow: 'none' },
  rock:     { cap: 9000,  shadow: 'both' },
  hay:      { cap: 6500,  shadow: 'cast' },
  pier:     { cap: 4400,  shadow: 'none' },
  spruce:   { cap: 64000, shadow: 'cast' },
  larch:    { cap: 16000, shadow: 'cast' },
  birch:    { cap: 8000,  shadow: 'cast' },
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
      uRoadOn: { value: 0 }, uSeed: { value: 0 }, uForest: { value: 0 }, uOrigin: { value: new THREE.Vector2() },
      uDetail: { value: detailTexture() }, uRock: { value: rockTexture() },
      uCloudOff: { value: new THREE.Vector2() }, uCloudTh: { value: 0.55 }, uCloudAmt: { value: 0 },
    };
    this.terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    addTerrainDetail(this.terrainMat, this.roadUniforms);
    this.terrainMatFlag = new THREE.MeshLambertMaterial({ vertexColors: true });
    addTerrainDetailFlag(this.terrainMatFlag, this.roadUniforms);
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
    this.hmapRes = 512; this.hmapSpan = 32000;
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
        uHeightTex: { value: this.hmapTex }, uHCenter: { value: this.hmapCenter },
        uHSpan: { value: this.hmapSpan }, uIce: { value: 0 },
        uCloudOff: { value: new THREE.Vector2() }, uCloudTh: { value: 0.55 }, uCloudAmt: { value: 0 },
        uReflTex: { value: null }, uReflOn: { value: 0 }, uRes: { value: new THREE.Vector2(2, 2) },
        uViewProj: { value: new THREE.Matrix4() },
      },
    ]);
    this.waterMat = new THREE.ShaderMaterial({
      vertexShader: WATER_VERT, fragmentShader: WATER_FRAG,
      uniforms: this.waterUniforms, fog: true,
      polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    });
    this.waterMatHi = new THREE.ShaderMaterial({
      vertexShader: WATER_VERT, fragmentShader: WATER_HI_FRAG,
      uniforms: this.waterUniforms, fog: true, transparent: true,
    });
    // merge 会克隆 uniform 值，这里改回共享引用以便高度图随相机滚动
    this.waterUniforms.uHeightTex.value = this.hmapTex;
    this.waterUniforms.uHCenter.value = this.hmapCenter;
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(140000, 140000), this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = WATER_Y;
    this.water.renderOrder = 1;
    this.water.frustumCulled = false;
    scene.add(this.water);

    // 实例化类别
    const box = new THREE.BoxGeometry(1, 1, 1);
    const lambert = opts => new THREE.MeshLambertMaterial({ reflectivity: 0, ...opts });
    const crossGeo = crossTreeGeometry();
    const treed = (tex, at) => { const m = lambert({ map: tex, alphaTest: at }); addTreeSway(m, this.treeTime); return m; };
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
      spruce: crossGeo, larch: crossGeo, birch: crossGeo,
    };
    const mats = {
      roadH: lambert({ map: tex.roadH }),
      roadV: lambert({ map: tex.roadV }),
      house: lambert({ map: tex.house.map, emissive: 0xffc98a, emissiveMap: tex.house.emissive, emissiveIntensity: 0 }),
      roof: lambert({}),
      mid: lambert({ map: tex.windows.map, emissive: 0xffc98a, emissiveMap: tex.windows.emissive, emissiveIntensity: 0 }),
      tower: lambert({ map: tex.glass.map, emissive: 0xcfe2ff, emissiveMap: tex.glass.emissive, emissiveIntensity: 0 }),
      top: lambert({ map: tex.glass.map, emissive: 0xcfe2ff, emissiveMap: tex.glass.emissive, emissiveIntensity: 0 }),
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
      pier: lambert({}),
      spruce: treed(spruceTexture(), 0.30),
      larch: treed(larchTexture(), 0.26),
      birch: treed(birchTexture(), 0.30),
    };
    this.inst = {};
    this.instB = {};
    this.instMats = mats;
    const treeCut = { spruce: 1, larch: 1, birch: 1 };
    for (const [name, def] of Object.entries(CATS)) {
      const depthMat = treeCut[name]
        ? new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: mats[name].map, alphaTest: mats[name].alphaTest })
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

    // 云: 前半为暗部(云底)材质, 后半为受光(云顶)材质, 叠出体积感
    const ctex = cloudTexture();
    this.cloudMats = [[0.62, 0.80], [0.74, 0.86], [0.88, 0.93], [0.56, 1.0], [0.72, 1.0], [0.88, 1.0]].map(([op, shade]) => {
      const m = new THREE.SpriteMaterial({ map: ctex, transparent: true, opacity: op, depthWrite: false, fog: true });
      m.userData.baseOp = op; m.userData.shade = shade;
      return m;
    });
    this.clouds = []; this.cloudSlots = [];
    this.cloudGroup = new THREE.Group();
    scene.add(this.cloudGroup);
    for (let s = 0; s < 72; s++) {
      const puffs = [];
      for (let i = 0; i < 7; i++) {
        const sp = new THREE.Sprite(this.cloudMats[0]);
        sp.visible = false; sp.renderOrder = 5;
        this.cloudGroup.add(sp);
        this.clouds.push(sp); puffs.push(sp);
      }
      this.cloudSlots.push({ puffs });
    }
    this.cloudDensity = 0.45;
    this.scatAlong = 0; this.scatX = 0;
    this.cloudAlong = 0; this.cloudX = 0;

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
      g.scale.setScalar(1.35);
      g.visible = false;
      this.turbineGroup.add(g);
      this.turbines.push({ g, rotor, speed: 0.7 + hash2(i, 9, 3) * 0.6, x: 0, z: 0, y: 0 });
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
    this.tileKey = '';
  }

  setQuality(q) {
    this.quality = q;
    this.tileSegs = TILE_SEGS[q] || 64;
    this.clearTiles();
    this.sc = null;
    this.scatterRadius = q === 'low' ? 4300 : q === 'medium' ? 5300 : 6500;
    this.scatterAhead = q === 'low' ? 9200 : q === 'medium' ? 11600 : 14200;
    this.scatterBack = q === 'low' ? 1900 : q === 'medium' ? 2100 : 2400;
    this.cloudCount = q === 'low' ? 40 : q === 'medium' ? 56 : 72;
    this.lastScatterBuild = -1; this.lastCloudBuild = -1;
    this.cellAlong = 1e9; this.cellX = 1e9; this.cloudAnchor = 1e9;
  }

  setScene(sc) {
    this.scDef = sc;
    this.clearTiles();
    this.sc = null;
    this.lastScatterBuild = -1; this.lastCloudBuild = -1;
    this.cellAlong = 1e9; this.cellX = 1e9; this.cloudAnchor = 1e9;
    this.hmapReady = false;
    this.water.material = sc.flagship ? this.waterMatHi : this.waterMat;
    const span = sc.flagship ? 20000 : 32000;
    if (span !== this.hmapSpan) {
      this.hmapSpan = span;
      this.hmapTexel = this.hmapSpan / (this.hmapRes - 1);
      this.waterUniforms.uHSpan.value = span;
    }
    this.cloudGroup.visible = !sc.flagship;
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
    for (const t of this.turbines) { t.g.visible = false; t.period = null; }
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
    const on = !!sc && !!sc.flagship && quality !== 'low' && !!sun && !!sun.shadow.map && this.renderer;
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

  /* ---------- 地形: 静态世界瓦片 ---------- */
  buildTile(ix, iz, segsArg) {
    const sc = this.scDef;
    const flag = !!sc.flagship;
    const segs = flag ? (segsArg || 64) : this.tileSegs;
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
    const vTot = flag ? vc + 8 * (segs + 1) : vc;
    const positions = new Float32Array(vTot * 3);
    const normals = new Float32Array(vTot * 3);
    const colors = new Float32Array(vTot * 3);
    const shades = flag ? new Float32Array(vTot) : null;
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
        if (flag) {
          // 烘焙环境遮蔽: 谷底略暗, 高地微亮, 陡壁压暗
          const slopeF = 1 - il;
          const sh = (0.90 + 0.14 * smoothstep(10, 300, h) - 0.26 * slopeF)
            * (0.97 + 0.06 * valueNoise2(x * 0.0026, z * 0.0026, sc.seed + 19));
          shades[k] = clamp(sh, 0.70, 1.10);
        }
        k++;
      }
    }
    let idx;
    if (flag) {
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
      idx = tileIndexFlag(segs);
    } else {
      idx = tileIndex(segs);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    if (flag) geo.setAttribute('aShade', new THREE.BufferAttribute(shades, 1));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    const half = TILE / 2, ry = (maxH - minH) / 2;
    geo.boundingSphere = new THREE.Sphere(
      new THREE.Vector3(x0 + half, (minH + maxH) / 2, -(z0 + half)),
      Math.sqrt(2 * half * half + ry * ry) + 1);
    const mesh = new THREE.Mesh(geo, flag ? this.terrainMatFlag : this.terrainMat);
    mesh.receiveShadow = true;
    if (flag) mesh.castShadow = true;
    mesh.matrixAutoUpdate = false;
    this.terrainGroup.add(mesh);
    return { mesh, geo, segs };
  }

  updateTiles(o) {
    if (this.scDef.flagship) { this.updateTilesFlag(o); return; }
    const xMin = Math.floor((o.offset - TILE_X_R) / TILE), xMax = Math.floor((o.offset + TILE_X_R) / TILE);
    const zMin = Math.floor((o.progress - TILE_BACK) / TILE), zMax = Math.floor((o.progress + TILE_AHEAD) / TILE);
    const key = xMin + ',' + xMax + ',' + zMin + ',' + zMax;
    if (key !== this.tileKey) {
      this.tileKey = key;
      for (const [tk, t] of this.tiles) {
        const p = tk.split(',');
        const ix = +p[0], iz = +p[1];
        if (ix < xMin || ix > xMax || iz < zMin || iz > zMax) {
          this.terrainGroup.remove(t.mesh);
          t.geo.dispose();
          this.tiles.delete(tk);
        }
      }
      const q = [];
      for (let iz = zMin; iz <= zMax; iz++) for (let ix = xMin; ix <= xMax; ix++) {
        const tk = ix + ',' + iz;
        if (this.tiles.has(tk)) continue;
        // 由近及远: 先填满机头前方的视野, 再补远处地平线
        const cx = ix * TILE + TILE / 2, cz = iz * TILE + TILE / 2;
        const dx = cx - o.offset, dz = Math.max(0, cz - o.progress - 1500);
        q.push({ ix, iz, tk, pr: dx * dx * 0.35 + dz * dz });
      }
      q.sort((a, b) => a.pr - b.pr);
      this.tileQueue = q;
    }
    if (this.tileQueue.length) {
      const budget = this.tiles.size < 30 ? 16 : 6;
      const t0 = performance.now();
      do {
        const t = this.tileQueue.shift();
        if (!this.tiles.has(t.tk)) this.tiles.set(t.tk, this.buildTile(t.ix, t.iz));
      } while (this.tileQueue.length && performance.now() - t0 < budget);
    }
  }

  /* 旗舰场景瓦片: 距离分级 LOD + 带滞回的升降级, 由近及远分帧构建 */
  updateTilesFlag(o) {
    const ring = FLAG_LOD[this.quality] || FLAG_LOD.high;
    const xMin = Math.floor((o.offset - TILE_X_R) / TILE), xMax = Math.floor((o.offset + TILE_X_R) / TILE);
    const zMin = Math.floor((o.progress - TILE_BACK) / TILE), zMax = Math.floor((o.progress + TILE_AHEAD) / TILE);
    const maxDistOf = s => { for (const [md, sg] of ring) if (sg === s) return md; return 0; };
    const distTile = (ix, iz) => {
      const x0 = ix * TILE, z0 = iz * TILE;
      return Math.hypot(Math.max(x0 - o.offset, 0, o.offset - (x0 + TILE)), Math.max(z0 - o.progress, 0, o.progress - (z0 + TILE)));
    };
    const wantSegs = d => { for (const [md, sg] of ring) if (d < md) return sg; return ring[ring.length - 1][1]; };
    const boundsKey = 'f|' + this.quality + '|' + xMin + ',' + xMax + ',' + zMin + ',' + zMax;
    let dirty = false;
    if (boundsKey !== this.tileKey) {
      this.tileKey = boundsKey;
      for (const [tk, t] of this.tiles) {
        const p = tk.split(',');
        const ix = +p[0], iz = +p[1];
        let valid = ix >= xMin && ix <= xMax && iz >= zMin && iz <= zMax;
        if (valid) { valid = false; for (const [, sg] of ring) if (sg === t.segs) { valid = true; break; } }
        if (!valid) {
          this.terrainGroup.remove(t.mesh);
          t.geo.dispose();
          this.tiles.delete(tk);
        }
      }
      this.tileQueue = [];
      for (let iz = zMin; iz <= zMax; iz++) for (let ix = xMin; ix <= xMax; ix++) {
        const tk = ix + ',' + iz;
        if (!this.tiles.has(tk)) this.tileQueue.push({ ix, iz, tk, segs: wantSegs(distTile(ix, iz)), pr: 0 });
      }
      dirty = true;
    }
    for (const [tk, t] of this.tiles) {
      const p = tk.split(',');
      const ix = +p[0], iz = +p[1];
      const dist = distTile(ix, iz);
      const want = wantSegs(dist);
      if (want === t.segs) continue;
      let swap = false;
      if (want > t.segs) swap = dist < maxDistOf(want) * 0.9;
      else swap = dist > maxDistOf(t.segs) * 1.12;
      if (!swap) continue;
      this.terrainGroup.remove(t.mesh);
      t.geo.dispose();
      this.tiles.delete(tk);
      this.tileQueue.push({ ix, iz, tk, segs: want, pr: 0 });
      dirty = true;
    }
    if (dirty && this.tileQueue.length) {
      for (const t of this.tileQueue) {
        const cx = t.ix * TILE + TILE / 2, cz = t.iz * TILE + TILE / 2;
        const dx = cx - o.offset, dz = Math.max(0, cz - o.progress - 800);
        t.pr = dx * dx * 0.35 + dz * dz;
      }
      this.tileQueue.sort((a, b) => a.pr - b.pr);
    }
    if (this.tileQueue.length) {
      const budget = this.tiles.size < 24 ? 14 : 7;
      const t0 = performance.now();
      do {
        const t = this.tileQueue.shift();
        if (!this.tiles.has(t.tk)) this.tiles.set(t.tk, this.buildTile(t.ix, t.iz, t.segs));
      } while (this.tileQueue.length && performance.now() - t0 < budget);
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

  /* ---------- 散布环 ---------- */
  startScatter(progress, offset) {
    // 低/中画质按比例降低植被密度 (城市建筑不缩水), 保证核显也能流畅
    this.scDef.lod = this.quality === 'low' ? 0.55 : this.quality === 'medium' ? 0.8 : 1;
    const cell = CELL;
    // 旗舰场景: 林地绘制距离按画质分级, 实例数控制在预算以内
    const q = this.quality;
    const r = this.scDef.flagship ? (q === 'low' ? 3400 : q === 'medium' ? 4100 : 4700) : this.scatterRadius;
    const ahead = this.scDef.flagship ? (q === 'low' ? 5600 : q === 'medium' ? 6800 : 7800) : this.scatterAhead;
    const back = this.scDef.flagship ? 1600 : this.scatterBack;
    const x0 = Math.floor((offset - r) / cell), x1 = Math.floor((offset + r) / cell);
    const z0 = Math.floor((progress - back) / cell), z1 = Math.floor((progress + ahead) / cell);
    const cCur = Math.floor(progress / cell), cXc = Math.floor(offset / cell);
    const zOrder = [];
    for (let cz = cCur; cz <= z1; cz++) zOrder.push(cz);
    for (let cz = cCur - 1; cz >= z0; cz--) zOrder.push(cz);
    const xHalf = Math.ceil(r / cell);
    const list = [];
    for (const cz of zOrder) {
      for (let dx = 0; dx <= xHalf; dx++) {
        for (const cx of (dx === 0 ? [cXc] : [cXc - dx, cXc + dx])) {
          if (cx < x0 || cx > x1) continue;
          list.push(cx, cz);
        }
      }
    }
    this.sc = { list, i: 0, counts: {}, out: this.blankOut(), cars: [], scatX: offset, scatAlong: progress };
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
        this._p.set(r.x - st.scatX, r.y, -(r.z - st.scatAlong));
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

  // 风车锚定在固定世界列 + 周期航带, 飞行中不随散布锚点滑动; 每台周期跳变时已落到 19km 外的雾中
  placeTurbines(progress) {
    const sc = this.scDef;
    const show = sc.id === 'plains' || sc.id === 'hills';
    const cols = [-2900, -1700, -600, 650, 1800, 3000];
    const period = 6 * 1900;
    for (let i = 0; i < this.turbines.length; i++) {
      const t = this.turbines[i];
      if (!show) { t.g.visible = false; t.period = null; continue; }
      const base = i * 1900;
      const k = Math.ceil((progress - 1500 - base) / period);
      const per = k + ':' + i;
      if (t.period !== per) {
        t.period = per;
        const x = cols[i] + (hash2(k, i, 55) - 0.5) * 400;
        const z = base + k * period + 1500;
        const h = terrainHeight(sc, x, z);
        t.x = x; t.z = z; t.y = h;
        t.ok = h > 5 && h < 420;
      }
      t.g.visible = !!t.ok;
    }
  }

  rebuildClouds(progress, offset) {
    const cell = 3000, r = 24000;
    const x0 = Math.floor((offset - r) / cell), x1 = Math.floor((offset + r) / cell);
    const z0 = Math.floor((progress - 6000) / cell), z1 = Math.floor((progress + r) / cell);
    let ci = 0;
    for (const sp of this.clouds) sp.visible = false;
    // [dx, dz, dy, scale, matIdx]: 低处用暗部材质(0..2), 高处用受光材质(3..5)
    const PUFFS = [
      [0.00, 0.00, 0.10, 1.00, 4],
      [-0.34, 0.06, 0.02, 0.76, 1],
      [0.34, 0.04, 0.02, 0.80, 4],
      [-0.12, -0.14, 0.20, 0.66, 5],
      [0.16, 0.18, 0.22, 0.62, 5],
      [-0.46, -0.08, -0.08, 0.54, 0],
      [0.48, -0.10, -0.08, 0.56, 2],
    ];
    for (let cz = z0; cz <= z1 && ci < this.cloudCount; cz++) {
      for (let cx = x0; cx <= x1 && ci < this.cloudCount; cx++) {
        const h = hash2(cx, cz, 991);
        if (h > this.cloudDensity * 0.62) continue;
        const wx = cx * cell + hash2(cx, cz, 313) * cell;
        const wz = cz * cell + hash2(cx, cz, 717) * cell;
        const size = 1100 + hash2(cx, cz, 113) * 2300;
        const baseY = 2550 + hash2(cx, cz, 211) * 1500;
        const slot = this.cloudSlots[ci++];
        for (let i = 0; i < slot.puffs.length; i++) {
          const [dx, dz, dy, s, mi] = PUFFS[i];
          const sp = slot.puffs[i];
          sp.material = this.cloudMats[mi];
          sp.position.set(wx + dx * size - this.cloudX, baseY + dy * size * 0.5, -(wz + dz * size - this.cloudAlong));
          const sc2 = size * s;
          sp.scale.set(sc2, sc2 * 0.42, 1);
          sp.visible = true;
        }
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
    this.terrainGroup.position.set(-o.offset, 0, o.progress);
    this.terrainGroup.updateMatrix();

    // 岸线高度图: 单张滚动, 中心吸附 texel, 仅平移补边
    const hcx = Math.round(o.offset / this.hmapTexel) * this.hmapTexel;
    const hcz = Math.round((o.progress + this.hmapSpan * 0.5 - 2000) / this.hmapTexel) * this.hmapTexel;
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
          const roadHalf = this.scDef.flagship ? 3.0 : 4.2;
          const lane = car.dir > 0 ? roadHalf : -roadHalf;
          x = roadXAt(this.scDef, z) + lane;
          const dx = roadXAt(this.scDef, z + 3) - roadXAt(this.scDef, z - 3);
          ry = Math.atan2(dx, -6) + (car.dir > 0 ? 0 : Math.PI);
          cy = terrainHeight(this.scDef, x, z) + 0.72;
        } else if (car.vert) { x = car.lane; z = car.oz + p; ry = car.dir > 0 ? 0 : Math.PI; }
        else { x = car.ox + p; z = car.lane; ry = car.dir > 0 ? Math.PI / 2 : -Math.PI / 2; }
        this._p.set(x - this.scatX, cy, -(z - this.scatAlong));
        this._s.set(2.1, 1.35, 4.6);
        this._e.set(0, ry, 0); this._q.setFromEuler(this._e);
        this._m.compose(this._p, this._q, this._s);
        mesh.setMatrixAt(car.idx, this._m);
      }
      mesh.instanceMatrix.needsUpdate = true;
    }

    // 风车
    this.placeTurbines(o.progress);
    for (const t of this.turbines) {
      if (!t.g.visible) continue;
      t.g.position.set(t.x - o.offset, t.y, -(t.z - o.progress));
      t.rotor.rotation.z += o.dt * t.speed;
    }

    // 云 (旗舰场景用天空着色器中的程序化云层, 不用精灵云)
    if (!sc.flagship) {
      const clA = Math.floor(o.progress / 1300);
      if ((clA !== this.cloudAnchor || this.lastCloudBuild < 0) && o.realT - this.lastCloudBuild > 0.4) {
        this.cloudAnchor = clA;
        this.cloudAlong = o.progress; this.cloudX = o.offset;
        this.rebuildClouds(o.progress, o.offset);
        this.lastCloudBuild = o.realT;
      }
      this.cloudGroup.position.set(this.cloudX - o.offset, 0, o.progress - this.cloudAlong);
    }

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
    this.roadUniforms.uRoadOn.value = (sc.id === 'hills' || sc.id === 'forest' || sc.id === 'plains') ? 1 : 0;
    this.roadUniforms.uForest.value = sc.id === 'forest' ? 1 : 0;
    this.roadUniforms.uSeed.value = sc.seed;
    this.roadUniforms.uOrigin.value.set(o.offset, o.progress);
    // 云影: 与天空云层同一噪声场, 沿太阳方向投影到地面并随风漂移
    const sunY = Math.max(o.sunDir[1], 0.18);
    const cOffX = (o.sunDir[0] / sunY) * 4200 - this.elapsed * 8;
    const cOffZ = (o.sunDir[2] / sunY) * 4200 - this.elapsed * 3;
    const cTh = 0.56 - 0.27 * clamp(this.cloudDensity, 0, 1);
    const cAmt = sc.flagship ? clamp((o.sunEl ?? 20) / 6, 0, 1) * (1 - o.night) : 0;
    this.roadUniforms.uCloudOff.value.set(cOffX, cOffZ);
    this.roadUniforms.uCloudTh.value = cTh;
    this.roadUniforms.uCloudAmt.value = cAmt;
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

    // 云色
    const p = o.palette;
    const day = 1 - night;
    const warm = clamp(1 - Math.abs(o.sunEl ?? 20) / 14, 0, 1);
    const cr = lerp(0.16, lerp(1, p.sun[0], warm * 0.7), day);
    const cg = lerp(0.18, lerp(1, p.sun[1], warm * 0.7), day);
    const cb = lerp(0.26, lerp(1, p.sun[2], warm * 0.7), day);
    for (const m of this.cloudMats) {
      const sh = m.userData.shade;
      // 暗部偏冷偏蓝 (天光色), 受光面跟随日光/夕阳色
      m.color.setRGB(cr * sh, cg * sh, cb * (sh < 0.99 ? Math.min(1, sh * 1.1) : 1), THREE.SRGBColorSpace);
      m.opacity = m.userData.baseOp * clamp(this.cloudDensity * 1.6, 0.12, 1);
    }
  }

  setCloudDensity(d) { this.cloudDensity = d; this.lastCloudBuild = -1; this.cloudAnchor = 1e9; }

  // 沿前方一段航程取地形最高点, 避免只看单点导致陡坡/山脊"先撞后抬"
  groundAhead(progress, offset, dist = 600) {
    const sc = this.scDef;
    if (dist <= 0) return terrainHeight(sc, offset, progress);
    let m = -Infinity;
    for (let k = 0.3; k <= 1.001; k += 0.35) {
      const h = terrainHeight(sc, offset, progress + dist * k);
      if (h > m) m = h;
    }
    return m;
  }
}