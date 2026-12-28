import * as THREE from 'three';
import { clamp, lerp, smoothstep } from './noise.js';

const SKY_VERT = `
varying vec3 vDir;
void main(){
  vDir = normalize(position);
  vec4 mv = modelViewMatrix * vec4(position,1.0);
  gl_Position = projectionMatrix * mv;
}`;

const SKY_FRAG = `
varying vec3 vDir;
uniform vec3 uZenith; uniform vec3 uHorizon; uniform vec3 uSunColor;
uniform vec3 uSunDir; uniform vec3 uMoonDir;
uniform float uNight; uniform float uSunEl;
uniform vec3 uCamPos; uniform float uCloudCov; uniform float uCloudOn; uniform float uCloudT; uniform float uRefl;
float hash(vec3 p){ p = fract(p*0.3183099 + vec3(0.1,0.2,0.3)); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
float clHash(vec2 p){ p = fract(p*vec2(127.1, 311.7)); p += dot(p, p + 34.5); return fract(p.x*p.y); }
float clNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  float a=clHash(i), b=clHash(i+vec2(1.0,0.0)), c=clHash(i+vec2(0.0,1.0)), d=clHash(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y); }
float clFbm2(vec2 p){ float v = 0.5*clNoise(p); p = p*2.03 + vec2(11.3, 7.1); v += 0.25*clNoise(p); return v / 0.75; }
float clFbm3(vec2 p){ float v = 0.5*clNoise(p); p = p*2.03 + vec2(11.3, 7.1); v += 0.25*clNoise(p); p = p*2.03 + vec2(3.7, 9.2); v += 0.125*clNoise(p); return v / 0.875; }
void main(){
  vec3 d = normalize(vDir);
  float up = clamp(d.y, 0.0, 1.0);
  float sd = dot(d, uSunDir);
  // 瑞利式渐变: 天顶深邃, 向地平线快速过渡
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.46));
  // 地平线大气散射带: 贴地平线更亮, 朝太阳一侧偏暖
  float band = exp(-up * 10.0);
  float sunSide = pow(max(sd * 0.5 + 0.5, 0.0), 4.0);
  col = mix(col, uHorizon * vec3(1.08, 1.03, 0.95), band * 0.30);
  col += uSunColor * band * sunSide * 0.10 * (1.0 - uNight * 0.8);
  // below-horizon haze
  col = mix(col, uHorizon*0.92, smoothstep(0.0,-0.12,d.y));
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
  if(uNight > 0.02 && d.y > 0.0){
    vec3 cell = floor(d * 260.0);
    float h = hash(cell);
    vec3 fc = fract(d * 260.0) - 0.5;
    float star = step(0.9965, h) * smoothstep(0.2, 0.03, length(fc));
    float tw = 0.6 + 0.4*sin(h*900.0 + cell.x*3.1);
    col += vec3(0.9,0.93,1.0) * star * tw * uNight * smoothstep(0.0,0.2,d.y) * 0.9;
  }
  // 卷云: 更高空的纤细丝缕 (约 9km), 只在部分天区成片出现, 斜向风切拉伸
  if (uCloudOn > 0.5 && d.y > 0.015) {
    float tHi = (9000.0 - uCamPos.y) / max(d.y, 0.015);
    vec2 hp = uCamPos.xz + d.xz * tHi - vec2(uCloudT * 18.0, uCloudT * 7.5);
    float patchM = smoothstep(0.54, 0.82, clFbm2(hp * 0.000034 + vec2(2.3, 6.1)));
    patchM *= (1.0 - smoothstep(36000.0, 85000.0, tHi)) * smoothstep(0.015, 0.10, d.y);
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
  // 程序化积云层 (旗舰场景): 视线投影到高空平面, 世界锚定并随风漂移, 沿太阳方向差分求受光
  if (uCloudOn > 0.5 && d.y > 0.004) {
    float tHit = (4200.0 - uCamPos.y) / max(d.y, 0.004);
    vec2 cp = uCamPos.xz + d.xz * tHit - vec2(uCloudT * 8.0, uCloudT * 3.0);
    vec2 q = cp * 0.00012;
    vec2 wq = vec2(clFbm2(q * 1.4 + vec2(3.7, 1.9)), clFbm2(q * 1.4 + vec2(8.3, 5.2))) - 0.5;
    vec2 qq = q + wq * 0.22;
    float base = clFbm3(qq * 1.5);
    float puff = clNoise(qq * 6.0 + vec2(1.7, 4.2)) * 0.58 + clNoise(qq * 13.0 + vec2(5.3, 2.1)) * 0.42;
    float n = mix(base, puff, 0.26);
    float lo = mix(0.55, 0.29, clamp(uCloudCov, 0.0, 1.0));
    float ero = clNoise(qq * 19.0 + vec2(9.1, 3.3));
    float den = smoothstep(lo, lo + 0.095, n + (ero - 0.5) * 0.06);
    if (den > 0.001) {
      vec2 sXZ = normalize(uSunDir.xz + vec2(1e-4, 1e-4));
      vec2 q2 = qq + sXZ * 0.072;
      float base2 = clFbm3(q2 * 1.5);
      float puff2 = clNoise(q2 * 6.0 + vec2(1.7, 4.2)) * 0.58 + clNoise(q2 * 13.0 + vec2(5.3, 2.1)) * 0.42;
      float n2 = mix(base2, puff2, 0.26);
      float lit = clamp(0.18 + (n - n2) * 7.2 + den * 0.44, 0.0, 1.0);
      vec3 litC = mix(uSunColor, vec3(1.0), 0.5) * 1.12;
      vec3 shadeC = mix(uHorizon, uZenith, 0.42) * 0.62;
      vec3 clCol = mix(shadeC, litC, lit);
      clCol += uSunColor * pow(max(dot(d, uSunDir), 0.0), 10.0) * 0.26 * den;
      clCol *= 1.0 - uNight * 0.86;
      float hf = smoothstep(0.032, 0.125, d.y);
      float ff = 1.0 - smoothstep(38000.0, 90000.0, tHit);
      col = mix(col, clCol, clamp(den * hf * ff * 0.95, 0.0, 1.0));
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

// keyframed sky palette by sun elevation (degrees)
const KEYS = [
  { el: -18, zen: [0.012, 0.02, 0.05], hor: [0.03, 0.045, 0.085], sun: [0.6, 0.65, 0.8], fog: [0.035, 0.05, 0.095], light: 0.0 },
  { el: -6,  zen: [0.03, 0.05, 0.12],  hor: [0.13, 0.11, 0.19], sun: [0.92, 0.56, 0.38], fog: [0.12, 0.11, 0.18], light: 0.0 },
  { el: -1,  zen: [0.11, 0.15, 0.30],  hor: [0.78, 0.46, 0.32], sun: [1.0, 0.55, 0.30], fog: [0.58, 0.42, 0.36], light: 0.12 },
  { el: 4,   zen: [0.18, 0.30, 0.52],  hor: [0.86, 0.66, 0.46], sun: [1.0, 0.76, 0.50], fog: [0.76, 0.64, 0.52], light: 0.55 },
  { el: 8,   zen: [0.20, 0.34, 0.58],  hor: [0.87, 0.71, 0.54], sun: [1.0, 0.83, 0.58], fog: [0.78, 0.69, 0.57], light: 0.82 },
  { el: 12,  zen: [0.18, 0.35, 0.64],  hor: [0.72, 0.80, 0.87], sun: [1.0, 0.93, 0.80], fog: [0.72, 0.78, 0.83], light: 1.0 },
  { el: 45,  zen: [0.14, 0.31, 0.63],  hor: [0.69, 0.79, 0.88], sun: [1.0, 0.97, 0.90], fog: [0.70, 0.78, 0.84], light: 1.2 },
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

export class Sky {
  constructor(scene) {
    this.scene = scene;
    this.uniforms = {
      uZenith: { value: new THREE.Color() }, uHorizon: { value: new THREE.Color() },
      uSunColor: { value: new THREE.Color() }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uMoonDir: { value: new THREE.Vector3(0, -1, 0) }, uNight: { value: 0 }, uSunEl: { value: 0 },
      uCamPos: { value: new THREE.Vector3(0, 400, 0) }, uCloudCov: { value: 0.42 }, uCloudOn: { value: 0 }, uCloudT: { value: 0 }, uRefl: { value: 0 },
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
    sc.left = -2200; sc.right = 2200; sc.top = 2200; sc.bottom = -2200;
    sc.near = 5500; sc.far = 10500;
    this.sunLight.shadow.bias = -0.0006;
    this.sunLight.shadow.normalBias = 2.2;
    this.hemi = new THREE.HemisphereLight(0x88aacc, 0x445533, 0.6);
    this.moonLight = new THREE.DirectionalLight(0x8899bb, 0);
    scene.add(this.sunLight, this.sunLight.target, this.hemi, this.moonLight, this.moonLight.target);
    scene.fog = new THREE.Fog(0x9db8cc, 7000, 30000);
    this.night = 0;
    this.palette = null;
  }

  update(sunDir, elDeg, camPos, focus, scDef, cloudCov, cloudT) {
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
    u.uMoonDir.value.set(-sunDir[0], Math.max(0.25, -sunDir[1] * 0.8 + 0.3), -sunDir[2]).normalize();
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
    // 低角度阳光深度斜率大, 按掠射程度加大偏移以消除阴影痤疮
    const biasK = Math.min(graze, 3);
    this.sunLight.shadow.normalBias = 2.2 * biasK;
    this.sunLight.shadow.bias = -0.0006 * biasK;
    const fp = focus || camPos;
    this.sunLight.position.set(fp.x + sunDir[0] * 8000, fp.y + sunDir[1] * 8000, fp.z + sunDir[2] * 8000);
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
    this.moonLight.position.set(camPos.x - sunDir[0] * 6000, camPos.y + 5000, camPos.z - sunDir[2] * 6000);
    this.moonLight.target.position.copy(camPos);

    // desaturated sky ambient: saturated blue here turns every shadow navy
    const zl = p.zen[0] * 0.2126 + p.zen[1] * 0.7152 + p.zen[2] * 0.0722;
    const hz = c => lerp(c, zl, 0.6) + 0.3;
    this.hemi.color.setRGB(lerp(0.06, hz(p.zen[0]), 1 - this.night), lerp(0.08, hz(p.zen[1]), 1 - this.night), lerp(0.14, hz(p.zen[2]), 1 - this.night), THREE.SRGBColorSpace);
    this.hemi.groundColor.setRGB(lerp(0.02, 0.2, 1 - this.night), lerp(0.025, 0.2, 1 - this.night), lerp(0.04, 0.16, 1 - this.night), THREE.SRGBColorSpace);
    this.hemi.intensity = (lerp(0.34, 0.92, 1 - this.night) + warm * 0.45) * (scDef?.hemiBoost ?? lb);

    const fogTint = scDef?.fogTint || p.fog;
    const fogC = [
      lerp(p.fog[0], fogTint[0], day * 0.6),
      lerp(p.fog[1], fogTint[1], day * 0.6),
      lerp(p.fog[2], fogTint[2], day * 0.6),
    ];
    this.scene.fog.color.setRGB(...fogC, THREE.SRGBColorSpace);
    const fogFar = scDef?.fogFar || 30000;
    this.scene.fog.near = scDef?.fogNear != null ? lerp(scDef.fogNear + 1200, scDef.fogNear, day) : lerp(4200, 3000, day);
    this.scene.fog.far = lerp(42000, fogFar, day);
    return p;
  }
}