// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
/* ============================================================
   地表片元细节着色器 (所有场景共用一套高规格管线)
   按场景 fx 配置注入: 森林冠层 / 岩石层理 / 雪线 / 砾石·沙滩·石岸·冰岸 / 公路 / 田野垄纹 / 云影 / 法线扰动
   ============================================================ */

const DETAIL_GLSL = `
const float TW_P = 49152.0;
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
// 周期世界: 与 JS pNoise1 / pSin 同一整数周期量化
int twWrapI(int v, int n){ int r = v - (v / n) * n; return r < 0 ? r + n : r; }
float twPWN(float z, int ncell, int seed){
  float g = z * (float(ncell) / TW_P);
  float zi = floor(g), zf = g - zi;
  int i0 = int(zi);
  float a = twHashI(twWrapI(i0, ncell), 0, seed);
  float b = twHashI(twWrapI(i0 + 1, ncell), 0, seed);
  float u = zf*zf*(3.0-2.0*zf);
  return a + (b - a) * u;
}
float twPSin(float z, float nwaves, float ph){
  return sin(z * (6.28318530718 * nwaves / TW_P) + ph);
}
float wrapAP(float d){ return mod(d + 24576.0, TW_P) - 24576.0; }
float twScenicX(float z){
  int sd = int(uSeed);
  return (twPWN(z, 5, sd+900) - 0.5) * 3000.0
       + (twPWN(z, 26, sd+901) - 0.5) * 520.0
       + (twPWN(z, 103,  sd+902) - 0.5) * 60.0;
}
float twAlpineRoadX(float z){
  int sd = int(uSeed);
  float vx = twPSin(z, 1.0, float(sd)*0.0007)*460.0
           + twPSin(z, 2.0, float(sd)*0.0013 + 1.1)*170.0
           + (twPWN(z, 44, sd+911) - 0.5)*140.0;
  float ln = twPWN(z, 9, sd+920) + (twPWN(z, 28, sd+921) - 0.5)*0.18;
  float lake = smoothstep(0.50, 0.66, ln);
  float rx = vx + twPSin(z, 9.0, float(sd)*0.004)*60.0 + twPSin(z, 21.0, 0.7)*26.0;
  return rx + 190.0 + lake*520.0 + twPSin(z, 6.0, 0.6)*45.0 + (twPWN(z, 25, sd+960) - 0.5)*90.0;
}
`;

const n = v => Number(v).toFixed(2);

function roadBlock(fx) {
  if (!fx.road) return '';
  const alpine = fx.road === 'alpine';
  const fn = alpine ? 'twAlpineRoadX' : 'twScenicX';
  const half = alpine ? 6.0 : 5.4;
  const shoulder = alpine ? 8.6 : 7.8;
  const edge = alpine ? 5.35 : 4.78;
  return `
        // 风景公路: 解析中心线与散布侧一致
        if (true) {
          float rd = abs(twW.x - ${fn}(twW.y));
          float raa = max(fwidth(rd), 0.045);
          float roadVis = 1.0 - smoothstep(7000.0, 12500.0, twDist);
          float landM = smoothstep(0.35, 1.5, twH) * (1.0 - airMask);
          if (rd < ${n(shoulder + 0.4)} + raa && roadVis * landM > 0.001) {
            float aspM = 1.0 - smoothstep(${n(half)} - raa, ${n(half)} + raa, rd);
            float shM = (1.0 - smoothstep(${n(shoulder)} - raa, ${n(shoulder)} + raa, rd)) * (1.0 - aspM);
            float agg = twNoise(twW * 0.55) * 0.5 + twNoise(twW * 1.9) * 0.5;
            float toneN = twNoise(twW * vec2(0.02, 0.045));
            vec3 asp = vec3(0.043, 0.046, 0.052) * (0.82 + 0.36 * agg) * (0.88 + 0.24 * toneN);
            float tr1 = (rd - ${n(half * 0.35)}) / 0.60, tr2 = (rd - ${n(half * 0.65)}) / 0.60;
            asp *= 1.0 + (exp(-tr1*tr1) + exp(-tr2*tr2)) * 0.11;
            float lineFade = 1.0 - smoothstep(0.06, 0.60, raa);
            float edgeL = 1.0 - smoothstep(0.09, 0.09 + raa, abs(rd - ${n(edge)}));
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
        }`;
}

function shoreBlock(mode) {
  if (mode === 'gravel') return `
        // 湖岸/河岸: 片元级砾石滩 + 水线湿痕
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
          float twWet = 1.0 - smoothstep(0.05, 1.15, twH + (twShN - 0.5) * 0.45);
          twGrv *= mix(1.0, 0.32, twWet);
          twGrv *= mix(1.0, 0.55, 1.0 - smoothstep(-0.1, 0.5, twH));
          diffuseColor.rgb = mix(diffuseColor.rgb, twGrv * vShade, twGrvM * 0.95);
        }`;
  if (mode === 'sand') return `
        // 白沙滩: 细沙颗粒 + 湿沙带 + 潮线
        if (twH > -3.0 && twH < 9.0) {
          float twShN = twNoise(twW * 0.13) * 0.6 + twNoise(twW * 0.41) * 0.4;
          float twShW = (twNoise(twW * 0.016 + vec2(6.3, 2.9)) - 0.5) * 2.0;
          float twBand = 4.4 + twShW * 1.7 + (twShN - 0.5) * 1.6;
          float twSandM = (1.0 - smoothstep(twBand - 0.9, twBand + 1.7, twH - (twShN - 0.5) * 1.1)) * smoothstep(-2.4, -0.2, twH);
          float twGrain = texture2D(uDetail, twW * 0.19).r * 0.5 + twNoise(twW * 0.95) * 0.5;
          float twRip = twNoise(twW * vec2(0.05, 0.14) + 3.0);
          vec3 twSand = mix(vec3(0.50, 0.43, 0.29), vec3(0.76, 0.69, 0.51), clamp(twGrain * 0.55 + twRip * 0.45, 0.0, 1.0));
          float twWet = 1.0 - smoothstep(0.02, 0.95, twH + (twShN - 0.5) * 0.35);
          twSand *= mix(1.0, 0.56, twWet);
          diffuseColor.rgb = mix(diffuseColor.rgb, twSand * vShade, twSandM * 0.96);
        }`;
  if (mode === 'quay') return `
        // 石砌驳岸: 块石纹理 + 水线湿痕
        if (twH > -3.2 && twH < 6.2) {
          float qn = twNoise(twW * 0.10) * 0.6 + twNoise(twW * 0.31) * 0.4;
          float qm = smoothstep(-2.0, -0.5, twH) * (1.0 - smoothstep(3.4, 5.6, twH + (qn - 0.5) * 1.6)) * (1.0 - smoothstep(0.35, 0.75, twSlope));
          if (qm > 0.002) {
            vec2 qg = vec2(twW.x * 0.30 + floor(twW.y * 0.18) * 0.5, twW.y * 0.44);
            float blk = twNoise(qg) * 0.55 + twNoise(twW * 0.9) * 0.45;
            vec3 qc = mix(vec3(0.075, 0.073, 0.068), vec3(0.170, 0.165, 0.152), blk);
            float wet = 1.0 - smoothstep(0.05, 1.35, twH + (qn - 0.5) * 0.5);
            qc *= mix(1.0, 0.40, wet);
            diffuseColor.rgb = mix(diffuseColor.rgb, qc * vShade, qm * 0.94);
          }
        }`;
  if (mode === 'ice') return `
        // 冰岸: 霜白冰缘 + 雪堆过渡
        if (twH > -4.0 && twH < 3.4) {
          float n1 = twNoise(twW * 0.09) * 0.6 + twNoise(twW * 0.30) * 0.4;
          float m = (1.0 - smoothstep(0.7, 2.3 + (n1 - 0.5) * 1.4, twH)) * smoothstep(-3.2, -0.6, twH);
          if (m > 0.002) {
            vec3 c = mix(vec3(0.42, 0.52, 0.62), vec3(0.74, 0.81, 0.88), n1);
            float wet = 1.0 - smoothstep(0.0, 0.9, twH + (n1 - 0.5) * 0.4);
            c *= mix(1.0, 0.68, wet);
            diffuseColor.rgb = mix(diffuseColor.rgb, c * vShade, m * 0.92);
          }
        }`;
  return '';
}

function fieldsBlock() {
  return `
        // 农田: 垄纹 + 作物颗粒 + 田埂草带 (与 JS 侧 512m 周期田块网格一致)
        {
          vec2 fc = twW / 512.0;
          vec2 ci = floor(fc);
          vec2 cf = fract(fc);
          int cix = twWrapI(int(ci.x), 96), ciy = twWrapI(int(ci.y), 96);
          float fh2 = twHashI(cix, ciy, int(uSeed) + 733);
          float fhw = twHashI(cix, ciy, int(uSeed) + 735);
          float ed = min(min(cf.x, 1.0 - cf.x), min(cf.y, 1.0 - cf.y)) * 512.0;
          float bnd = 1.0 - smoothstep(1.2, 3.6, ed + (twNoise(twW * 0.25) - 0.5) * 1.4);
          float along = mix(twW.x, twW.y, step(0.5, fh2));
          float rf = floor(mix(0.095, 0.155, fhw) * TW_P + 0.5) / TW_P;
          float aa = fwidth(along * rf);
          float rows = sin(along * rf * 6.2831853) * (1.0 - smoothstep(0.25, 0.60, aa));
          float cropFade = 1.0 - smoothstep(1400.0, 3400.0, twDist);
          diffuseColor.rgb *= 1.0 + rows * 0.105 * cropFade * (1.0 - bnd);
          float corr = twNoise(twW * vec2(0.03, 0.09)) * 0.5 + twNoise(twW * 0.21) * 0.5;
          diffuseColor.rgb *= 1.0 + (corr - 0.5) * 0.17 * twDetF * (1.0 - bnd);
          float bndG = twNoise(twW * 0.35) * 0.5 + twNoise(twW * 0.9) * 0.5;
          vec3 bndCol = mix(vec3(0.072, 0.112, 0.044), vec3(0.132, 0.138, 0.078), bndG);
          diffuseColor.rgb = mix(diffuseColor.rgb, bndCol * vShade, bnd * 0.72);
        }`;
}

/* 构建某场景的地形材质: 注入片元着色器 |
   所有常量按场景 fx 在编译期展开, 不增加运行时分支开销 */
export function makeTerrainDetail(mat, U, sc) {
  const fx = sc.fx || {};
  const rk = fx.rock || [0.075, 0.20];
  const rkLo = n(rk[0]), rkHi = n(rk[1]);
  const rkNLo = n(rk[0] + 0.01), rkNHi = n(rk[1] + 0.02);
  const snowBlock = fx.snowLine != null ? `
        // 雪线: 碎片雪与岩壁积雪 (锐化雪线边缘并向岩缝延伸)
        float twSnowLine = ${n(fx.snowLine)} + (twNoise(twW * 0.0008 + vec2(17.0, 5.0)) - 0.5) * ${n(fx.snowVar ?? 560)};
        float twSnowM = smoothstep(twSnowLine - 25.0, twSnowLine + 90.0, twH + (twNoise(twW * 0.0075) - 0.5) * 170.0 + (twNoise(twW * 0.031) - 0.5) * 60.0);
        twSnowM *= 1.0 - smoothstep(0.15, 0.40, twSlope + (twNoise(twW * 0.006 + vec2(3.1, 8.7)) - 0.5) * 0.10 + (twNoise(twW * 0.024) - 0.5) * 0.08);
        if (twSnowM > 0.002) {
          float sn = twNoise(twW * 0.018) * 0.6 + twNoise(twW * 0.07) * 0.4;
          vec3 snowC = mix(vec3(0.62, 0.67, 0.74), vec3(0.86, 0.89, 0.93), sn);
          diffuseColor.rgb = mix(diffuseColor.rgb, snowC, twSnowM * 0.92);
        }` : '';
  const forestBlock = fx.forest ? `
        // 林下: 冠层明暗纹理 + 松针层
        float twFZone = smoothstep(${n(fx.forest.hLo)}, ${n(fx.forest.hLo + 17)}, twH) * (1.0 - smoothstep(${n(fx.forest.hHi - 260)}, ${n(fx.forest.hHi)}, twH)) * (1.0 - smoothstep(${n(fx.forest.sLo)}, ${n(fx.forest.sHi)}, twSlope));
        if (twFZone > 0.02) {
          float twCan = twNoise(twW*0.021)*0.6 + twNoise(twW*0.047)*0.4;
          float twCanF = smoothstep(45.0, 260.0, twDist);
          diffuseColor.rgb *= mix(1.0, 0.60 + 0.76*smoothstep(0.23, 0.75, twCan), twFZone * twCanF);
          float twCan2 = twNoise(twW * 0.115) * 0.5 + twNoise(twW * 0.230) * 0.5;
          float twCan2F = smoothstep(60.0, 200.0, twDist) * (1.0 - smoothstep(1500.0, 3400.0, twDist));
          diffuseColor.rgb *= 1.0 + (twCan2 - 0.5) * 0.36 * twFZone * twCan2F;
          float twLitter = twNoise(twW * 0.135) - 0.5;
          diffuseColor.rgb *= 1.0 + twLitter * 0.30 * (1.0 - smoothstep(20.0, 110.0, twDist)) * twFZone;
        }` : '';

  mat.onBeforeCompile = shader => {
    shader.uniforms.uSeed = U.uSeed;
    shader.uniforms.uOrigin = U.uOrigin;
    shader.uniforms.uDetail = U.uDetail;
    shader.uniforms.uRock = U.uRock;
    shader.uniforms.uCloudOff = U.uCloudOff;
    shader.uniforms.uCloudTh = U.uCloudTh;
    shader.uniforms.uCloudAmt = U.uCloudAmt;
    shader.uniforms.uAirportPos = U.uAirportPos;
    shader.uniforms.uAirportBox = U.uAirportBox;
    shader.uniforms.uSunDirW = U.uSunDirW;
    shader.uniforms.uHazeWarm = U.uHazeWarm;
    shader.vertexShader = 'attribute float aShade;\nvarying vec3 vWPos;\nvarying float vShade;\nvarying vec3 vWNorm;\nvarying float vTrueY;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n vShade = aShade;\n vWNorm = normal;\n vTrueY = position.y;'
    );
    shader.fragmentShader = 'varying vec3 vWPos;\nvarying float vShade;\nvarying vec3 vWNorm;\nvarying float vTrueY;\nuniform float uSeed;\nuniform vec2 uOrigin;\nuniform sampler2D uDetail;\nuniform sampler2D uRock;\nuniform vec2 uCloudOff;\nuniform float uCloudTh;\nuniform float uCloudAmt;\nuniform vec2 uAirportPos;\nuniform vec2 uAirportBox;\nuniform vec3 uSunDirW;\nuniform vec3 uHazeWarm;\n' + DETAIL_GLSL + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        float twH = vTrueY;
        float twDist = distance(vec3(vWPos.x, twH, vWPos.z), cameraPosition);
        vec2 twW = vec2(vWPos.x + uOrigin.x, uOrigin.y - vWPos.z);
        float twSlope = clamp(1.0 - vWNorm.y, 0.0, 1.0);
        vec2 daAir = abs(mod(twW - uAirportPos + 24576.0, 49152.0) - 24576.0);
        float airMask = (1.0 - smoothstep(uAirportBox.x - 10.0, uAirportBox.x + 55.0, daAir.x))
                      * (1.0 - smoothstep(uAirportBox.y - 10.0, uAirportBox.y + 45.0, daAir.y));
        diffuseColor.rgb *= vShade;
        // 多尺度地表肌理: 近景草皮/颗粒 → 中景斑块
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
          diffuseColor.rgb += vec3(0.020, 0.012, -0.010) * (dA.g + dB.b - 1.0) * twDetF;
        }
        ${forestBlock}
        // 岩壁: 坡向连续混合 UV (避免东西/南北坡拉伸成竖条纹), 层理 + 裂隙 + 宏观色变
        float twRockN = twNoise(twW * 0.0042) - 0.5;
        float rockM = smoothstep(${rkLo}, ${rkHi}, twSlope + twRockN * 0.045 + smoothstep(860.0, 1280.0, twH) * 0.05) * (1.0 - airMask);
        float rockNear = 1.0 - smoothstep(6500.0, 13500.0, twDist);
        if (rockM * rockNear > 0.002) {
          float wZ = abs(vWNorm.z) / max(abs(vWNorm.x) + abs(vWNorm.z), 1e-3);
          vec2 rUV = mix(vec2(twW.y, twH), vec2(twW.x, twH), wZ);
          float rWarp = (twNoise(twW * 0.0055) - 0.5) * 36.0;
          vec3 rA = texture2D(uRock, vec2(rUV.x * 0.0034 + twH * 0.0009, rUV.y * 0.0058 + rWarp * 0.12)).rgb;
          vec3 rB = texture2D(uRock, vec2(rUV.x * 0.0068 + rUV.y * 0.0012, rUV.y * 0.017 + rWarp * 0.24) + 0.37).rgb;
          vec3 rC = texture2D(uRock, vec2(rUV.x * 0.00085, rUV.y * 0.0013) + 0.61).rgb;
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
        ${snowBlock}
        ${shoreBlock(fx.shore)}
        ${fx.fields ? fieldsBlock() : ''}
        // 机场整平区: 修剪草坪基底 + 跑道周边细砾石道肩, 遮盖岸线/田垄/雪线色层
        if (airMask > 0.002) {
          float ag = twNoise(twW * 0.06) * 0.5 + twNoise(twW * 0.31) * 0.5;
          vec3 turf = ${sc.id === 'snow'
            ? 'mix(vec3(0.62, 0.67, 0.74), vec3(0.86, 0.89, 0.93), ag)'
            : 'mix(vec3(0.078, 0.112, 0.048), vec3(0.148, 0.158, 0.092), ag)'};
          float apronIn = (1.0 - smoothstep(205.0, 222.0, abs(wrapAP(twW.x - uAirportPos.x)))) *
                          (1.0 - smoothstep(uAirportBox.y - 60.0, uAirportBox.y - 40.0, abs(wrapAP(twW.y - uAirportPos.y))));
          turf = mix(turf, vec3(0.15, 0.155, 0.15) * (0.85 + 0.3 * ag), apronIn * 0.55);
          diffuseColor.rgb = mix(diffuseColor.rgb, turf * vShade, airMask * 0.92);
        }
        float roadM = 0.0;
        ${roadBlock(fx)}
        // 云影: 世界锚定的软边云影斑块 (与天空云层同步漂移)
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
            vec2 qs = twW2 * 0.36 + vec2(1.7, 4.3); float es = 0.6;
            float s0 = twNoise(qs), sx = twNoise(qs + vec2(es, 0.0)), sz = twNoise(qs + vec2(0.0, es));
            float sK = mix(0.30, 0.17, clamp((twSlopeN - 0.12) / 0.2, 0.0, 1.0)) * (1.0 - roadM * 0.75);
            gw += vec3(-(sx - s0) * sK, 0.0, -(sz - s0) * sK) * twFadeB;
          }
          float twFadeR = smoothstep(70.0, 360.0, twDist) * (1.0 - smoothstep(2200.0, 5600.0, twDist));
          if (twFadeR > 0.001) {
            vec2 qm = twW2 * 0.0125 + vec2(4.7, 1.3); float em = 0.7;
            float m0 = twNoise(qm), mx = twNoise(qm + vec2(em, 0.0)), mz = twNoise(qm + vec2(0.0, em));
            float mK = mix(0.17, 0.34, clamp((twSlopeN - 0.06) / 0.24, 0.0, 1.0)) * (1.0 - roadM * 0.9);
            gw += vec3(-(mx - m0) * mK, 0.0, -(mz - m0) * mK) * twFadeR;
          }
          float twRockFade = smoothstep(${rkNLo}, ${rkNHi}, twSlopeN + smoothstep(860.0, 1280.0, vTrueY) * 0.05) * (1.0 - smoothstep(3200.0, 8800.0, twDist)) * (1.0 - airMask);
          if (twRockFade > 0.001) {
            float wZ2 = abs(vWNorm.z) / max(abs(vWNorm.x) + abs(vWNorm.z), 1e-3);
            vec2 ruv2 = mix(vec2(twW2.y, vTrueY), vec2(twW2.x, vTrueY), wZ2);
            vec2 ru = vec2(ruv2.x * 0.0034 + vTrueY * 0.0009, ruv2.y * 0.0058);
            float rr0 = texture2D(uRock, ru).r;
            float rrx = texture2D(uRock, ru + vec2(0.012, 0.0)).r;
            float rrz = texture2D(uRock, ru + vec2(0.0, 0.012)).r;
            float rK = 0.72 * twRockFade * (1.0 - roadM);
            gw += vec3(-(rrx - rr0) * rK, 0.0, -(rrz - rr0) * rK);
          }
          // 中景坡面微起伏 (380~6000m), 消除中距山坡"塑料光滑"感
          float twMidFade = smoothstep(180.0, 520.0, twDist) * (1.0 - smoothstep(2800.0, 6400.0, twDist)) * (1.0 - airMask);
          if (twMidFade > 0.001) {
            vec2 qm2 = twW2 * 0.028 + vec2(9.3, 2.8); float em2 = 0.9;
            float e0 = twNoise(qm2), ex2 = twNoise(qm2 + vec2(em2, 0.0)), ez2 = twNoise(qm2 + vec2(0.0, em2));
            gw += vec3(-(ex2 - e0) * 0.20, 0.0, -(ez2 - e0) * 0.20) * twMidFade;
          }
          gw *= 1.0 - airMask * 0.85;
          if (dot(gw, gw) > 1e-8) normal = normalize(normal + (viewMatrix * vec4(gw, 0.0)).xyz);
        }`)
      .replace('#include <fog_fragment>', `
        #ifdef USE_FOG
          float twFogF = smoothstep( fogNear, fogFar, vFogDepth );
          vec2 hvd = vWPos.xz - cameraPosition.xz;
          vec2 hdir = hvd / max(length(hvd), 1.0);
          vec2 sdir = uSunDirW.xz / max(length(uSunDirW.xz), 1e-3);
          float sunAz = max(dot(hdir, sdir), 0.0);
          float lowAlt = exp(-max(twH, 0.0) * 0.0011);
          float hF = twFogF * mix(0.58, 1.0, lowAlt);
          vec3 warmHaze = uHazeWarm * (0.86 + 0.20 * lowAlt);
          float sunSideM = pow(sunAz, 4.0) * 0.52 * (1.0 - smoothstep(1200.0, 3200.0, twH));
          vec3 fCol = mix(fogColor, warmHaze, sunSideM);
          gl_FragColor.rgb = mix( gl_FragColor.rgb, fCol, clamp(hF, 0.0, 1.0) );
        #endif`);
  };
}
