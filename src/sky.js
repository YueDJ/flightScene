// [PARTIAL-LEGACY] 旧 Sky/SkyDome 供 legacy.html 使用；M1 新场景仅复用其中的 skyPalette()（环境配色），穹顶/雾/光照由 src/m1.js updateEnv + PlanetView.domeMat 接管。
import * as THREE from 'three';
import { clamp, lerp, smoothstep } from './noise.js';

const SKY_VERT = `
varying vec3 vDir;
void main(){
  vDir = normalize(mat3(modelMatrix) * position);
  vec4 mv = modelViewMatrix * vec4(position,1.0);
  gl_Position = projectionMatrix * mv;
}`;

const SKY_FRAG = `
varying vec3 vDir;
uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uSunColor;
uniform vec3 uSunDir; uniform vec3 uMoonDir;
uniform float uNight; uniform float uSunEl;
uniform vec3 uCamPos; uniform float uCloudCov; uniform float uCloudOn; uniform float uCloudT; uniform float uRefl;
uniform sampler2D uCloudTex; uniform float uCloudSteps;
uniform vec3 uLocalUp; uniform vec3 uEast; uniform vec3 uNorth; uniform float uPlanetR;
float altOf(vec3 p){ return dot(p, uLocalUp) - uPlanetR; }
float upOf(vec3 d){ return dot(d, uLocalUp); }
float hash(vec3 p){ p = fract(p*0.3183099 + vec3(0.1,0.2,0.3)); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float clHash(vec2 p){ p = fract(p*vec2(127.1, 311.7)); p += dot(p, p + 34.5); return fract(p.x*p.y); }
float clNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  float a=clHash(i), b=clHash(i+vec2(1.0,0.0)), c=clHash(i+vec2(0.0,1.0)), d=clHash(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y); }
float clFbm2(vec2 p){ float v = 0.5*clNoise(p); p = p*2.03 + vec2(11.3, 7.1); v += 0.25*clNoise(p); return v / 0.75; }
float clFbm3(vec2 p){ float v = 0.5*clNoise(p); p = p*2.03 + vec2(11.3, 7.1); v += 0.25*clNoise(p); p = p*2.03 + vec2(3.7, 9.2); v += 0.125*clNoise(p); return v / 0.875; }

// 体积云密度: 经典积云配方 (大尺度高度切变使不同高度切完全不同的团块, 粗步长随机积分形成蓬松 3D 云塔)
float cloudDensity(vec2 wp, float hf, float cov, float detail) {
  vec2 uv = wp * 0.000082;
  float n1 = texture2D(uCloudTex, uv + vec2(hf * 0.065, -hf * 0.045)).r;
  float n2 = texture2D(uCloudTex, uv * 2.07 + vec2(0.31, 0.57) - vec2(hf * 0.09, hf * 0.07)).g;
  float base = n1 * 0.64 + n2 * 0.36;
  float lo = mix(0.655, 0.375, clamp(cov, 0.0, 1.0));
  float topH = 0.40 + base * 0.56;
  float prof = smoothstep(0.0, 0.09, hf) * (1.0 - smoothstep(topH * 0.55, topH, hf));
  float d = (base - lo) * 2.9 * prof;
  if (d <= 0.001) return 0.0;
  if (detail > 0.5) {
    float dn = texture2D(uCloudTex, wp * 0.00043 + vec2(hf * 0.19, -hf * 0.13)).b;
    float dn2 = texture2D(uCloudTex, wp * 0.0012 - vec2(hf * 0.24, hf * 0.17)).a;
    d += ((dn - 0.5) * 0.62 + (dn2 - 0.5) * 0.30) * prof * clamp(d * 6.0 + 0.25, 0.0, 1.0);
  }
  return clamp(d, 0.0, 1.0);
}
// 射线与球面壳层 (半径 rS) 的 [tNear, tFar] 区间 (相机在壳内时 tNear=0)
vec2 shellSpan(float rc, float b, float rS) {
  float disc = b * b + rS * rS - rc * rc;
  if (disc <= 0.0) return vec2(1.0, -1.0);
  float sq = sqrt(disc);
  return vec2(max(0.0, -b - sq), max(0.0, -b + sq));
}
void main(){
  vec3 d = normalize(vDir);
  float ud = upOf(d);
  float up = clamp(ud, 0.0, 1.0);
  float camAlt = altOf(uCamPos);
  float sd = dot(d, uSunDir);
  // 瑞利式渐变: 天顶深邃, 向地平线快速过渡
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.46));
  // 地平线大气散射带: 贴地平线更亮, 朝太阳一侧偏暖
  float band = exp(-up * 10.0);
  float sunSide = pow(max(sd * 0.5 + 0.5, 0.0), 4.0);
  col = mix(col, uHorizon * vec3(1.08, 1.03, 0.95), band * 0.30);
  col += uSunColor * band * sunSide * 0.10 * (1.0 - uNight * 0.8);
  // below-horizon haze
  col = mix(col, uHorizon*0.92, smoothstep(0.0,-0.12,ud));
  // 米氏散射: 太阳周围宽辉光 + 收紧光晕
  float glow = pow(max(sd,0.0), 6.0);
  col += uSunColor * glow * 0.15 * (1.0-uNight*0.75);
  float glow2 = pow(max(sd,0.0), 28.0);
  col += uSunColor * glow2 * 0.18 * (1.0-uNight*0.4) * mix(1.0, 0.5, uRefl);
  float halo = pow(max(sd,0.0), 150.0);
  col += uSunColor * halo * 0.42 * mix(1.0, 0.1, uRefl);
  // sun disc: 倒影通道里压低 (水面高光由波纹法线另行计算, 避免重复叠加成大片白斑)
  float disc = smoothstep(0.99935, 0.99965, sd);
  col += uSunColor * disc * 2.2 * (1.0 - 0.96 * uRefl);
  // moon
  float md = dot(d, uMoonDir);
  float mdisc = smoothstep(0.99955, 0.99985, md);
  col += vec3(0.82,0.86,0.95) * mdisc * (0.9*uNight+0.1);
  col += vec3(0.5,0.55,0.7) * pow(max(md,0.0), 60.0) * 0.12 * uNight;
  // stars
  if(uNight > 0.02 && ud > 0.0){
    vec3 cell = floor(d * 260.0);
    float h = hash(cell);
    vec3 fc = fract(d * 260.0) - 0.5;
    float star = step(0.9965, h) * smoothstep(0.2, 0.03, length(fc));
    float tw = 0.6 + 0.4*sin(h*900.0 + cell.x*3.1);
    col += vec3(0.9,0.93,1.0) * star * tw * uNight * smoothstep(0.0,0.2,ud) * 0.9;
  }
  // 卷云: 更高空的纤细丝缕 (约 9km), 只在部分天区成片出现, 斜向风切拉伸
  if (uCloudOn > 0.5 && ud > 0.015) {
    float tHi = (9000.0 - camAlt) / max(ud, 0.015);
    vec3 pHi = uCamPos + d * tHi;
    vec2 hp = vec2(dot(pHi, uEast), dot(pHi, uNorth)) - vec2(uCloudT * 18.0, uCloudT * 7.5);
    float patchM = smoothstep(0.54, 0.82, clFbm2(hp * 0.000034 + vec2(2.3, 6.1)));
    patchM *= (1.0 - smoothstep(36000.0, 85000.0, tHi)) * smoothstep(0.015, 0.10, ud);
    if (patchM > 0.002) {
      vec2 hq = hp * 0.00014;
      vec2 hr = vec2(hq.x * 0.82 + hq.y * 0.57, hq.y * 0.82 - hq.x * 0.57);
      hr = vec2(hr.x * 0.58, hr.y * 2.8);
      float hw = clFbm2(hr * 0.85 + vec2(5.1, 2.7));
      // 沿丝缕方向弯曲扰动, 得到羽毛状散丝而非平直条纹
      float hn = clFbm3(vec2(hr.x * 2.1 + hw * 1.6, hr.y * 0.85 + hw * 2.6) + vec2(8.3, 1.9));
      float wis = smoothstep(0.54, 0.82, hn * 0.70 + hw * 0.30);
      float cir = wis * patchM;
      if (cir > 0.002) {
        vec3 cirLit = mix(uSunColor, vec3(1.0), 0.55) * 1.0;
        vec3 cirShade = mix(uHorizon, uZenith, 0.40) * 0.80;
        float sunH = pow(max(dot(d, uSunDir), 0.0), 6.0);
        vec3 cirC = mix(cirShade, cirLit, clamp(0.40 + 0.40 * hw + 0.30 * sunH, 0.0, 1.0));
        cirC += uSunColor * pow(max(dot(d, uSunDir), 0.0), 9.0) * 0.18;
        cirC *= 1.0 - uNight * 0.86;
        col = mix(col, cirC, cir * 0.36);
      }
    }
  }
  if (uCloudOn > 0.5 && uCloudCov > 0.01 && camAlt < 12000.0) {
    const float CB = 1850.0, CT = 3850.0;
    // 精确球面壳层交点: 云层随星球曲率环绕地平线, 不再有平面切片的硬截断线
    float rc = uPlanetR + camAlt;
    float b = rc * ud;
    vec2 sA = shellSpan(rc, b, uPlanetR + CB);
    vec2 sB = shellSpan(rc, b, uPlanetR + CT);
    float t0, t1;
    if (camAlt < CB) { t0 = sA.y; t1 = sB.y; }
    else if (camAlt > CT) { t0 = sB.x; t1 = sA.x; }
    else { t0 = 0.0; t1 = min(sA.y > 0.0 ? sA.y : 1e9, sB.y); }
    float fadeH = (1.0 - smoothstep(34000.0, 66000.0, t0)) * (1.0 - smoothstep(9500.0, 12000.0, camAlt));
    if (t1 > t0 && t1 - t0 > 40.0 && fadeH > 0.002) {
      float dtStep = min(min(t1 - t0, 26000.0) / max(uCloudSteps, 1.0), 820.0);
      float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
      vec2 wind = vec2(uCloudT * 9.0, uCloudT * 3.4);
      vec2 sunTan = vec2(dot(uSunDir, uEast), dot(uSunDir, uNorth));
      float sunLocalY = dot(uSunDir, uLocalUp);
      float T = 1.0;
      vec3 acc = vec3(0.0);
      float fwd = pow(max(sd, 0.0), 9.0);
      float sunUp = smoothstep(-0.06, 0.08, sunLocalY);
      for (int i = 0; i < 20; i++) {
        if (float(i) >= uCloudSteps || T < 0.035) break;
        float t = t0 + (float(i) + jit) * dtStep;
        vec3 p = uCamPos + d * t;
        float hf = clamp((altOf(p) - CB) / (CT - CB), 0.0, 1.0);
        vec2 wp = vec2(dot(p, uEast), dot(p, uNorth)) - wind;
        float detAmt = 1.0 - smoothstep(12000.0, 30000.0, t);
        float den = cloudDensity(wp, hf, uCloudCov, detAmt);
        if (den > 0.003) {
          float denS = cloudDensity(wp + sunTan * 290.0, clamp(hf + sunLocalY * 290.0 / (CT - CB), 0.0, 1.0), uCloudCov, 0.0);
          float beer = exp(-denS * 3.4) * sunUp;
          float powder = 1.0 - exp(-den * 4.2);
          vec3 litC = mix(uSunColor, vec3(1.0), 0.32) * 1.34;
          vec3 ambC = mix(uHorizon * 0.50, uZenith * 0.50, 0.30 + 0.45 * hf);
          float shadeK = clamp(mix(0.16, 1.0, pow(hf, 0.82)) * (0.30 + 0.70 * beer) + 0.10 * powder, 0.0, 1.0);
          vec3 cCol = mix(ambC, litC, shadeK);
          cCol += uSunColor * fwd * 0.42 * beer * powder;
          cCol *= mix(0.22, 1.0, sunUp);
          float aer = 1.0 - exp(-t * 0.000028);
          cCol = mix(cCol, uHorizon * mix(0.78, 1.02, sunUp), aer * 0.48);
          float alpha = clamp(1.0 - exp(-den * dtStep * 0.0115), 0.0, 1.0);
          acc += T * cCol * alpha;
          T *= 1.0 - alpha;
        }
      }
      acc *= 1.0 - uNight * 0.88;
      col = col * mix(1.0, T, fadeH) + acc * fadeH;
    }
  }
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function mixC(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }

const _snapV = new THREE.Vector3();
const _snapInv = new THREE.Matrix4();
const _snapDelta = new THREE.Vector3();
const _flatUp = new THREE.Vector3(0, 1, 0);
const _tmpE = new THREE.Vector3(), _tmpN = new THREE.Vector3();
const _tmpM = new THREE.Matrix4(), _tmpN2 = new THREE.Vector3();

// keyframed sky palette by sun elevation (degrees)
const KEYS = [
  // M25 写实天空: 正午天顶深蓝、地平线偏灰白雾霭 (旧地平线偏青蓝过饱和); 晨昏暖色收敛
  { el: -18, zen: [0.012, 0.02, 0.05], hor: [0.03, 0.045, 0.085], sun: [0.6, 0.65, 0.8], fog: [0.035, 0.05, 0.095], light: 0.0 },
  { el: -6,  zen: [0.03, 0.05, 0.12],  hor: [0.13, 0.11, 0.19], sun: [0.92, 0.58, 0.40], fog: [0.12, 0.11, 0.18], light: 0.0 },
  { el: -1,  zen: [0.11, 0.15, 0.30],  hor: [0.76, 0.50, 0.38], sun: [1.0, 0.58, 0.34], fog: [0.60, 0.46, 0.40], light: 0.12 },
  { el: 4,   zen: [0.18, 0.30, 0.52],  hor: [0.84, 0.70, 0.54], sun: [1.0, 0.78, 0.54], fog: [0.76, 0.67, 0.56], light: 0.55 },
  { el: 8,   zen: [0.15, 0.29, 0.56],  hor: [0.82, 0.75, 0.66], sun: [1.0, 0.86, 0.66], fog: [0.72, 0.71, 0.66], light: 0.82 },
  { el: 12,  zen: [0.12, 0.27, 0.58],  hor: [0.62, 0.73, 0.86], sun: [1.0, 0.955, 0.88], fog: [0.60, 0.71, 0.84], light: 1.0 },
  { el: 45,  zen: [0.085, 0.23, 0.56], hor: [0.60, 0.74, 0.89], sun: [1.0, 0.975, 0.93], fog: [0.60, 0.72, 0.86], light: 1.12 },
];

export function skyPalette(elDeg) {
  let i = 0;
  while (i < KEYS.length - 2 && elDeg > KEYS[i + 1].el) i++;
  const a = KEYS[i], b = KEYS[i + 1];
  const t = clamp((elDeg - a.el) / (b.el - a.el), 0, 1);
  return {
    zen: mixC(a.zen, b.zen, t), hor: mixC(a.hor, b.hor, t),
    sun: mixC(a.sun, b.sun, t), fog: mixC(a.fog, b.fog, t),
    light: lerp(a.light, b.light, t),
  };
}

function makeCloudNoiseTex() {
  const S = 256;
  const data = new Uint8Array(S * S * 4);
  const h2 = (x, y, s) => {
    let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1442695041)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  };
  const tileVN = (u, v, freq, seed) => {
    const x = u * freq, y = v * freq;
    const xi = Math.floor(x), yi = Math.floor(y);
    const xf = x - xi, yf = y - yi;
    const sx = xf * xf * (3 - 2 * xf), sy = yf * yf * (3 - 2 * yf);
    const w = n => ((n % freq) + freq) % freq;
    const x0 = w(xi), x1 = w(xi + 1), y0 = w(yi), y1 = w(yi + 1);
    const a = h2(x0, y0, seed), b = h2(x1, y0, seed), c = h2(x0, y1, seed), d = h2(x1, y1, seed);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  };
  const fbm = (u, v, baseF, oct, seed) => {
    let s = 0, amp = 0.5, norm = 0, f = baseF;
    for (let o = 0; o < oct; o++) { s += amp * tileVN(u, v, f, seed + o * 37); norm += amp; amp *= 0.5; f *= 2; }
    return s / norm;
  };
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const u = x / S, v = y / S, i = (y * S + x) * 4;
    data[i] = Math.round(clamp(fbm(u, v, 5, 5, 101), 0, 1) * 255);
    data[i + 1] = Math.round(clamp(fbm(u, v, 7, 4, 307), 0, 1) * 255);
    data[i + 2] = Math.round(clamp(fbm(u, v, 18, 3, 509), 0, 1) * 255);
    data[i + 3] = Math.round(clamp(fbm(u, v, 32, 2, 733), 0, 1) * 255);
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export class Sky {
  constructor(scene) {
    this.scene = scene;
    this.cloudTex = makeCloudNoiseTex();
    this.uniforms = {
      uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
      uSunColor: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uMoonDir: { value: new THREE.Vector3(0, -1, 0) }, uNight: { value: 0 }, uSunEl: { value: 0 },
      uCamPos: { value: new THREE.Vector3(0, 400, 0) }, uCloudCov: { value: 0.42 }, uCloudOn: { value: 0 }, uCloudT: { value: 0 }, uRefl: { value: 0 },
      uCloudTex: { value: this.cloudTex }, uCloudSteps: { value: 34 },
      uLocalUp: { value: new THREE.Vector3(0, 1, 0) },
      uEast: { value: new THREE.Vector3(1, 0, 0) },
      uNorth: { value: new THREE.Vector3(0, 0, 1) },
      uPlanetR: { value: 0 },
    };
    const mat = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT, fragmentShader: SKY_FRAG, uniforms: this.uniforms,
      side: THREE.BackSide, depthWrite: false, fog: false,
    });
    this.dome = new THREE.Mesh(new THREE.SphereGeometry(46000, 40, 20), mat);
    this.dome.renderOrder = -10;
    this.dome.frustumCulled = false;
    scene.add(this.dome);

    this.sunLight = new THREE.DirectionalLight(0xffffff, 1);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(4096, 4096);
    const sc = this.sunLight.shadow.camera;
    sc.left = -1350; sc.right = 1350; sc.top = 1350; sc.bottom = -1350;
    sc.near = 4200; sc.far = 11800;
    this.sunLight.shadow.bias = -0.00028;
    this.sunLight.shadow.normalBias = 0.55;
    this.hemi = new THREE.HemisphereLight(0x88aacc, 0x445533, 0.6);
    this.moonLight = new THREE.DirectionalLight(0x8899bb, 0);
    scene.add(this.sunLight, this.sunLight.target, this.hemi, this.moonLight, this.moonLight.target);
    scene.fog = new THREE.Fog(0x9db8cc, 7000, 30000);
    this.night = 0;
    this.palette = null;
  }

  update(sunDir, elDeg, camPos, focus, scDef, cloudCov, cloudT, localUp = null, planetR = 0) {
    const p = skyPalette(elDeg);
    this.palette = p;
    const day = 1 - smoothstep(2, -8, elDeg);
    const tint = scDef?.skyTint || [1, 1, 1];
    const applyTint = (c, k) => [
      lerp(c[0], c[0] * tint[0], day * k),
      lerp(c[1], c[1] * tint[1], day * k),
      lerp(c[2], c[2] * tint[2], day * k),
    ];
    const zen = applyTint(p.zen, 1), hor = applyTint(p.hor, 0.7), sun = applyTint(p.sun, 0.5);
    const u = this.uniforms;
    u.uZenith.value.setRGB(...zen, THREE.SRGBColorSpace); u.uHorizon.value.setRGB(...hor, THREE.SRGBColorSpace);
    u.uSunColor.value.setRGB(...sun, THREE.SRGBColorSpace);
    u.uSunDir.value.set(...sunDir).normalize();
    const lu = localUp || _flatUp;
    u.uLocalUp.value.copy(lu).normalize();
    u.uPlanetR.value = localUp ? planetR : 0;
    // 东 / 北切向量 (与局部天顶正交)
    _tmpE.set(0, 1, 0).cross(u.uLocalUp.value);
    if (_tmpE.lengthSq() < 1e-8) _tmpE.set(1, 0, 0); else _tmpE.normalize();
    _tmpN.crossVectors(u.uLocalUp.value, _tmpE).normalize();
    if (localUp) {
      // tangentBasis 约定: east = N × D (N = 北极切向, D = 径向) → uEast 取 N×D, uNorth 取北极切向
      _tmpN.set(0, 1, 0).addScaledVector(u.uLocalUp.value, -u.uLocalUp.value.y);
      if (_tmpN.lengthSq() < 1e-8) _tmpN.set(0, 0, -1); else _tmpN.normalize();
      _tmpE.crossVectors(_tmpN, u.uLocalUp.value).normalize();
    } else {
      _tmpE.set(1, 0, 0); _tmpN.set(0, 0, 1);
    }
    u.uEast.value.copy(_tmpE); u.uNorth.value.copy(_tmpN);
    _tmpM.makeBasis(_tmpE, u.uLocalUp.value, _tmpN2.copy(_tmpN).negate());
    this.dome.quaternion.setFromRotationMatrix(_tmpM);
    // 月亮方向: 与太阳相对并偏向当地天顶
    const sdLocalY = u.uSunDir.value.dot(u.uLocalUp.value);
    u.uMoonDir.value.copy(u.uLocalUp.value).multiplyScalar(Math.max(0.25, -sdLocalY * 0.8 + 0.3))
      .addScaledVector(u.uSunDir.value, -1).normalize();
    this.night = smoothstep(2, -8, elDeg);
    u.uNight.value = this.night; u.uSunEl.value = elDeg;
    u.uCamPos.value.copy(camPos);
    u.uCloudOn.value = 1;
    u.uCloudCov.value = cloudCov ?? scDef?.cloud ?? 0.42;
    u.uCloudT.value = cloudT || 0;
    this.dome.position.copy(camPos);

    const warm = smoothstep(14, 2, elDeg);
    this.sunLight.color.setRGB(1, lerp(0.96, 0.62, warm), lerp(0.9, 0.38, warm), THREE.SRGBColorSpace);
    // compensate grazing incidence so dawn/dusk ground stays readable
    const graze = 0.30 / Math.max(0.10, Math.sin(Math.max(elDeg, 0) * Math.PI / 180));
    const lb = scDef?.lightBoost ?? 1;
    this.sunLight.intensity = p.light * 2.0 * lerp(1, graze, warm) * lb;
    this.sunLight.castShadow = elDeg > 0.5;
    // 阴影视锥随相机高度自适应: 贴地近景半宽 ~1500m (极清贴根), 中景俯瞰扩展至 10km (树冠仍有投影不漂浮)
    const camAltSh = Math.max(0, Math.hypot(camPos.x, camPos.y, camPos.z) - (planetR || 160000));
    const halfSh = Math.min(4800, Math.max(950, 950 + Math.max(0, camAltSh - 120) * 1.55));
    const scCam = this.sunLight.shadow.camera;
    if (!this._lastHalfSh || Math.abs(halfSh - this._lastHalfSh) > this._lastHalfSh * 0.02) {
      scCam.left = -halfSh; scCam.right = halfSh; scCam.top = halfSh; scCam.bottom = -halfSh;
      scCam.near = 1200; scCam.far = 16500 + halfSh * 1.8;
      scCam.updateProjectionMatrix();
      this._lastHalfSh = halfSh;
    }
    const biasK = Math.min(Math.max(graze * 0.58, 1), 2.2);
    this.sunLight.shadow.normalBias = (0.18 + Math.max(0, halfSh - 1200) * 0.00006) * biasK;
    this.sunLight.shadow.bias = -0.00005 * biasK * Math.max(1, halfSh / 3000);
    const fp = focus || camPos;
    const sunDist = 8000 + halfSh * 0.45;
    this.sunLight.position.set(fp.x + sunDir[0] * sunDist, fp.y + sunDir[1] * sunDist, fp.z + sunDir[2] * sunDist);
    this.sunLight.target.position.copy(fp);
    // 阴影 texel 对齐: 消除随相机移动产生的全屏阴影抖动
    if (this.sunLight.castShadow) {
      this.sunLight.updateMatrixWorld();
      this.sunLight.target.updateMatrixWorld();
      this.sunLight.shadow.updateMatrices(this.sunLight);
      const sm = this.sunLight.shadow.matrix;
      const texel = 1 / this.sunLight.shadow.mapSize.x;
      _snapV.set(fp.x, fp.y, fp.z).applyMatrix4(sm);
      _snapV.x = Math.round(_snapV.x / texel) * texel;
      _snapV.y = Math.round(_snapV.y / texel) * texel;
      _snapInv.copy(sm).invert();
      _snapDelta.copy(_snapV).applyMatrix4(_snapInv).sub(fp);
      this.sunLight.position.add(_snapDelta);
      this.sunLight.target.position.add(_snapDelta);
    }

    this.moonLight.intensity = this.night * 0.55;
    this.moonLight.position.copy(camPos).addScaledVector(u.uMoonDir.value, 6000).addScaledVector(u.uLocalUp.value, 5000);
    this.moonLight.target.position.copy(camPos);

    // desaturated sky ambient: saturated blue here turns every shadow navy
    const zl = p.zen[0] * 0.2126 + p.zen[1] * 0.7152 + p.zen[2] * 0.0722;
    const hz = c => lerp(c, zl, 0.6) + 0.3;
    this.hemi.color.setRGB(lerp(0.06, hz(p.zen[0]), 1 - this.night), lerp(0.08, hz(p.zen[1]), 1 - this.night), lerp(0.14, hz(p.zen[2]), 1 - this.night), THREE.SRGBColorSpace);
    this.hemi.groundColor.setRGB(lerp(0.03, 0.30, 1 - this.night), lerp(0.03, 0.29, 1 - this.night), lerp(0.05, 0.24, 1 - this.night), THREE.SRGBColorSpace);
    this.hemi.intensity = (lerp(0.36, 0.96, 1 - this.night) + warm * 0.38) * (scDef?.hemiBoost ?? lb);

    const fogTint = scDef?.fogTint || p.fog;
    const fogC = [
      lerp(p.fog[0], fogTint[0], day * 0.6),
      lerp(p.fog[1], fogTint[1], day * 0.6),
      lerp(p.fog[2], fogTint[2], day * 0.6),
    ];
    this.scene.fog.color.setRGB(...fogC, THREE.SRGBColorSpace);
    const fogFar = scDef?.fogFar || 30000;
    if (localUp && planetR > 0) {
      // 微缩星球按地平线距离标定大气透视: 近景通透、远方地平线轻微蓝霭
      const camAlt = Math.max(20, camPos.length() - planetR);
      const horizon = Math.sqrt(2 * planetR * camAlt);
      this.scene.fog.near = Math.max(4800, horizon * 0.58) * lerp(0.55, 1.0, day);
      this.scene.fog.far = Math.max(30000, horizon * 1.92) * lerp(0.45, 1.0, day);
    } else {
      this.scene.fog.near = (scDef?.fogNear != null ? lerp(scDef.fogNear + 1200, scDef.fogNear, day) : lerp(4200, 3000, day)) * 1.8;
      this.scene.fog.far = lerp(42000, fogFar, day);
    }
    return p;
  }

  setCloudSteps(q) {
    this.uniforms.uCloudSteps.value = q === 'low' ? 6 : q === 'medium' ? 10 : 14;
  }
}
