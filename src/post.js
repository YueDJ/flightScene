// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';

const QUAD_VERT = `
varying vec2 vUv;
void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

const BRIGHT_FRAG = `
uniform sampler2D tSrc; uniform float uThresh;
varying vec2 vUv;
vec3 cleanC(vec3 c){
  // 免疫 NaN / Inf (NaN 的比较恒为 false): 绝不让单个坏像素经模糊扩散成黑色矩形块
  if (!(c.r >= 0.0 && c.r < 65504.0)) c.r = 0.0;
  if (!(c.g >= 0.0 && c.g < 65504.0)) c.g = 0.0;
  if (!(c.b >= 0.0 && c.b < 65504.0)) c.b = 0.0;
  return min(c, vec3(32.0));
}
void main(){
  vec3 c = cleanC(texture2D(tSrc, vUv).rgb);
  float l = max(max(c.r, c.g), c.b);
  gl_FragColor = vec4(c * smoothstep(uThresh, uThresh + 0.7, l), 1.0);
}`;

const BLUR_FRAG = `
uniform sampler2D tSrc; uniform vec2 uDir;
varying vec2 vUv;
vec3 cln(vec3 c){
  if (!(c.r >= 0.0 && c.r < 65504.0)) c.r = 0.0;
  if (!(c.g >= 0.0 && c.g < 65504.0)) c.g = 0.0;
  if (!(c.b >= 0.0 && c.b < 65504.0)) c.b = 0.0;
  return min(c, vec3(32.0));
}
void main(){
  vec3 s = cln(texture2D(tSrc, vUv).rgb) * 0.227027;
  s += (cln(texture2D(tSrc, vUv + uDir*1.3846).rgb) + cln(texture2D(tSrc, vUv - uDir*1.3846).rgb)) * 0.3162162;
  s += (cln(texture2D(tSrc, vUv + uDir*3.2308).rgb) + cln(texture2D(tSrc, vUv - uDir*3.2308).rgb)) * 0.0702703;
  gl_FragColor = vec4(max(s, vec3(0.0)), 1.0);
}`;

const COMPOSITE_FRAG = `
uniform sampler2D tScene; uniform sampler2D tBloomA; uniform sampler2D tBloomB;
uniform float uExposure; uniform float uBloom; uniform float uTime; uniform vec2 uRes;
varying vec2 vUv;
vec3 aces(vec3 x){
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x*(a*x+b))/(x*(c*x+d)+e), 0.0, 1.0);
}
vec3 srgb(vec3 c){
  c = clamp(c, vec3(0.0), vec3(1.0));
  return mix(c*12.92, 1.055*pow(max(c, vec3(0.0)), vec3(1.0/2.4)) - 0.055, step(vec3(0.0031308), c));
}
float grain(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
vec3 clnC(vec3 c){
  if (!(c.r >= 0.0 && c.r < 65504.0)) c.r = 0.0;
  if (!(c.g >= 0.0 && c.g < 65504.0)) c.g = 0.0;
  if (!(c.b >= 0.0 && c.b < 65504.0)) c.b = 0.0;
  return max(c, vec3(0.0));
}
void main(){
  vec3 c = clnC(texture2D(tScene, vUv).rgb);
  c += clnC(texture2D(tBloomA, vUv).rgb) * (uBloom * 0.5);
  c += clnC(texture2D(tBloomB, vUv).rgb) * (uBloom * 0.8);
  c *= uExposure;
  c = aces(c);
  // 电影感调色: 轻去饱和 + 暗部偏青/亮部偏暖, 宁静不刺眼
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, 0.93);
  c = c * vec3(1.012, 1.0, 0.984) + vec3(0.009, 0.012, 0.019) * (1.0 - l);
  float vig = 1.0 - 0.12 * pow(length(vUv - 0.5) * 1.42, 2.4);
  c *= vig;
  c = srgb(c);
  // 静态极轻颗粒 (不再逐帧跳动, 避免整屏闪烁感)
  c += (grain(vUv * uRes) - 0.5) * 0.0008;
  gl_FragColor = vec4(c, 1.0);
}`;

export class PostFX {
  constructor(renderer) {
    this.renderer = renderer;
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadScene = new THREE.Scene();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), null);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    const rtOpts = { type: THREE.HalfFloatType, depthBuffer: false };
    this.rtScene = new THREE.WebGLRenderTarget(2, 2, { type: THREE.HalfFloatType, depthBuffer: true });
    this.rtA = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtB = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtC = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    this.rtD = new THREE.WebGLRenderTarget(2, 2, rtOpts);
    for (const rt of [this.rtScene, this.rtA, this.rtB, this.rtC, this.rtD]) {
      rt.texture.minFilter = THREE.LinearFilter;
      rt.texture.magFilter = THREE.LinearFilter;
      rt.texture.generateMipmaps = false;
    }

    this.brightMat = new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: BRIGHT_FRAG, uniforms: { tSrc: { value: null }, uThresh: { value: 1.0 } }, depthTest: false, depthWrite: false });
    this.blurMat = new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: BLUR_FRAG, uniforms: { tSrc: { value: null }, uDir: { value: new THREE.Vector2() } }, depthTest: false, depthWrite: false });
    this.compMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT, fragmentShader: COMPOSITE_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        tScene: { value: null }, tBloomA: { value: null }, tBloomB: { value: null },
        uExposure: { value: 1.05 }, uBloom: { value: 0.5 }, uTime: { value: 0 },
        uRes: { value: new THREE.Vector2(2, 2) },
      },
    });
    this.setSize(2, 2, 1);
    this.setQuality('high');
  }

  setQuality(q) {
    this.rtScene.samples = q === 'high' ? 4 : q === 'medium' ? 2 : 0;
  }

  setSize(w, h, pr) {
    const W = Math.max(2, Math.floor(w * pr)), H = Math.max(2, Math.floor(h * pr));
    this.rtScene.setSize(W, H);
    this.rtA.setSize(W >> 1, H >> 1);
    this.rtB.setSize(W >> 1, H >> 1);
    this.rtC.setSize(W >> 2, H >> 2);
    this.rtD.setSize(W >> 2, H >> 2);
    this.compMat.uniforms.uRes.value.set(W, H);
    this.W = W; this.H = H;
  }

  pass(mat, target) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCam);
  }

  render(scene, camera, exposure, bloom, time) {
    const r = this.renderer;
    r.setRenderTarget(this.rtScene);
    r.render(scene, camera);

    this.brightMat.uniforms.tSrc.value = this.rtScene.texture;
    this.pass(this.brightMat, this.rtA);
    this.blurMat.uniforms.tSrc.value = this.rtA.texture;
    this.blurMat.uniforms.uDir.value.set(1 / this.rtA.width, 0);
    this.pass(this.blurMat, this.rtB);
    this.blurMat.uniforms.tSrc.value = this.rtB.texture;
    this.blurMat.uniforms.uDir.value.set(0, 1 / this.rtA.height);
    this.pass(this.blurMat, this.rtA);
    this.blurMat.uniforms.tSrc.value = this.rtA.texture;
    this.blurMat.uniforms.uDir.value.set(1.6 / this.rtC.width, 0);
    this.pass(this.blurMat, this.rtC);
    this.blurMat.uniforms.tSrc.value = this.rtC.texture;
    this.blurMat.uniforms.uDir.value.set(0, 1.6 / this.rtC.height);
    this.pass(this.blurMat, this.rtD);

    const u = this.compMat.uniforms;
    u.tScene.value = this.rtScene.texture;
    u.tBloomA.value = this.rtA.texture;
    u.tBloomB.value = this.rtD.texture;
    u.uExposure.value = exposure;
    u.uBloom.value = bloom;
    u.uTime.value = time;
    this.pass(this.compMat, null);
  }
}