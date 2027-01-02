// 山海界 · 后期处理管线 (M8)
// 场景 → 半浮点 MSAA 渲染目标 (线性空间, HDR) → 亮部提取 → 多级高斯辉光 → ACES 色调映射 +
// 调色/暗角/胶片颗粒/抖动 → sRGB 输出。
// 目的: 让太阳、雪峰、云缘产生自然溢光, 高光柔和压缩, 天空渐变平滑无 banding (胶片级影调)。
import * as THREE from 'three';

const FS_VERT = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const BRIGHT_FRAG = `
uniform sampler2D tScene;
uniform vec2 uTexel;      // 场景纹理 1 texel
uniform float uThreshold;
uniform float uKnee;
uniform float uExposure;
varying vec2 vUv;
// M22a: 亮部提取 + 横向高斯合一 (原两 pass: 4tap 阈值 → 9tap 模糊) —— 少一次 1/4 分辨率全屏读写
void main() {
  vec3 sum = vec3(0.0);
  // 5 个横向位置 (间距 = 目标 texel×4 = 场景 texel×1.384×4), 每位置 4tap 盒式降采样
  for (int k = -2; k <= 2; k++) {
    float w = k == 0 ? 0.227027 : (abs(k) == 1 ? 0.316216 : 0.070270);
    vec2 uv = vUv + vec2(float(k) * 5.53846, 0.0) * uTexel;
    vec3 c = (texture2D(tScene, uv + uTexel * vec2(-1.0, -1.0)).rgb
            + texture2D(tScene, uv + uTexel * vec2( 1.0, -1.0)).rgb
            + texture2D(tScene, uv + uTexel * vec2(-1.0,  1.0)).rgb
            + texture2D(tScene, uv + uTexel * vec2( 1.0,  1.0)).rgb) * 0.25;
    c *= uExposure;
    float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
    float soft = clamp(l - uThreshold + uKnee, 0.0, 2.0 * uKnee);
    soft = soft * soft / (4.0 * uKnee + 1e-4);
    float bw = max(soft, l - uThreshold) / max(l, 1e-4);
    sum += c * w * bw;
  }
  gl_FragColor = vec4(sum, 1.0);
}`;

const BLUR_FRAG = `
uniform sampler2D tSrc;
uniform vec2 uDir;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 0.227027;
  c += (texture2D(tSrc, vUv + uDir * 1.384615).rgb + texture2D(tSrc, vUv - uDir * 1.384615).rgb) * 0.316216;
  c += (texture2D(tSrc, vUv + uDir * 3.230769).rgb + texture2D(tSrc, vUv - uDir * 3.230769).rgb) * 0.070270;
  gl_FragColor = vec4(c, 1.0);
}`;

const COPY_FRAG = `
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = (texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb
          + texture2D(tSrc, vUv + uTexel * vec2( 1.0, -1.0)).rgb
          + texture2D(tSrc, vUv + uTexel * vec2(-1.0,  1.0)).rgb
          + texture2D(tSrc, vUv + uTexel * vec2( 1.0,  1.0)).rgb) * 0.25;
  gl_FragColor = vec4(c, 1.0);
}`;

const COMP_FRAG = `
uniform sampler2D tScene;
uniform sampler2D tBloomA;
uniform sampler2D tBloomB;
uniform float uExposure;
uniform float uBloom;
uniform float uBloomThresh;
uniform float uVignette;
uniform float uSat;
uniform float uContrast;
uniform float uGrain;
uniform float uTime;
uniform float uAspect;
uniform vec3 uTint;       // 整体色调偏移 (暖阳 / 冷夜)
uniform vec3 uShadowTint; // M40 分离色调: 暗部向该色偏 (冷)
uniform vec3 uHighTint;   // M40 分离色调: 亮部向该色偏 (暖)
uniform float uLift;      // 阴影提亮 (胶片雾感)
varying vec2 vUv;
vec3 aces(vec3 x) {
  const float a = 2.51, b = 0.03, c = 2.43, d = 0.59, e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}
vec3 lin2srgb(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
}
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec3 c = texture2D(tScene, vUv).rgb;
  vec3 b = texture2D(tBloomA, vUv).rgb * 0.52 + texture2D(tBloomB, vUv).rgb * 0.48;
  c += b * uBloom;
  c *= uExposure;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c = mix(vec3(l), c, uSat);
  c = aces(c);
  c = lin2srgb(c);
  // 对比度 (以 0.5 为轴) + 暗部胶片抬升 + 色调偏移
  c = (c - 0.5) * uContrast + 0.5;
  c += uLift * (1.0 - smoothstep(0.0, 0.55, dot(c, vec3(0.299, 0.587, 0.114))));
  c *= uTint;
  // M40 分离色调: 暗部染冷、亮部染暖 (基于亮度平滑权重, 中点不偏移)
  float lumS = dot(c, vec3(0.299, 0.587, 0.114));
  c *= mix(uShadowTint, vec3(1.0), smoothstep(0.02, 0.42, lumS));
  c *= mix(vec3(1.0), uHighTint, smoothstep(0.48, 0.92, lumS));
  // 暗角
  vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0);
  float vg = smoothstep(1.08, 0.32, length(q));
  c *= mix(1.0, vg, uVignette);
  // 颗粒 + 抖动 (消除天空渐变 banding)
  float g = hash(gl_FragCoord.xy + fract(uTime) * 173.0) - 0.5;
  c += g * (uGrain + 1.0 / 255.0);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;

const _v2 = new THREE.Vector2();

export class PostFX {
  constructor(renderer) {
    this.renderer = renderer;
    this.enabled = true;
    this.w = 0; this.h = 0;
    this.samples = 4;
    this.bloomScale = 4;   // 辉光第一级降采样倍数
    this.useHDR = true;
    const ext = renderer.extensions;
    this.useHDR = !!(ext && (ext.has('EXT_color_buffer_half_float') || ext.has('EXT_color_buffer_float')));
    this.rtScene = null;
    this.rtA0 = this.rtA1 = null;   // 1/4 级 ping-pong
    this.rtB0 = this.rtB1 = null;   // 1/8 级 ping-pong
    // 全屏三角形
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
    this.quad = new THREE.Mesh(geo, null);
    this.quad.frustumCulled = false;
    this.quad.matrixAutoUpdate = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

    const mk = (frag, uniforms) => new THREE.ShaderMaterial({
      uniforms, vertexShader: FS_VERT, fragmentShader: frag,
      depthTest: false, depthWrite: false, fog: false, toneMapped: false,
    });
    this.matBright = mk(BRIGHT_FRAG, {
      tScene: { value: null }, uTexel: { value: new THREE.Vector2() },
      uThreshold: { value: 1.0 }, uKnee: { value: 0.55 }, uExposure: { value: 1 },
    });
    this.matBlur = mk(BLUR_FRAG, { tSrc: { value: null }, uDir: { value: new THREE.Vector2() } });
    this.matCopy = mk(COPY_FRAG, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() } });
    this.matComp = mk(COMP_FRAG, {
      tScene: { value: null }, tBloomA: { value: null }, tBloomB: { value: null },
      uExposure: { value: 1.03 }, uBloom: { value: 0.38 }, uBloomThresh: { value: 1.15 },
      uVignette: { value: 0.22 }, uSat: { value: 1.06 }, uContrast: { value: 1.04 },
      uGrain: { value: 0.012 }, uTime: { value: 0 }, uAspect: { value: 1.777 },
      uTint: { value: new THREE.Vector3(1, 1, 1) }, uLift: { value: 0.012 },
      uShadowTint: { value: new THREE.Vector3(1, 1, 1) }, uHighTint: { value: new THREE.Vector3(1, 1, 1) },
    });
    // 可调参数 (由 m1.js / 调试接口按昼夜与画质写入)
    // M23: 胶片颗粒 0.012 → 0.003 —— 每帧全屏 ±2/255 的随机颗粒在 60 Hz 下表现为整屏"沙沙"闪动,
    // 保留极少量以防天空渐变 banding 即可
    this.params = {
      // M40 电影调色: 略升曝光与对比, 辉光 0.24→0.30 (太阳/云缘/水面高光有空气感), 暗角 0.20
      exposure: 1.10, bloom: 0.30, bloomThresh: 1.20, bloomKnee: 0.5,
      vignette: 0.20, sat: 1.0, contrast: 1.05, grain: 0.003, lift: 0.004,
      tint: [1, 1, 1], shadowTint: [1, 1, 1], highTint: [1, 1, 1],
    };
    this._initTargets();
  }

  _mkRT(w, h, opts = {}) {
    const rt = new THREE.WebGLRenderTarget(Math.max(1, w), Math.max(1, h), {
      type: this.useHDR ? THREE.HalfFloatType : THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: !!opts.depth, stencilBuffer: false,
      samples: opts.samples || 0,
    });
    rt.texture.colorSpace = THREE.NoColorSpace;
    rt.texture.generateMipmaps = false;
    return rt;
  }

  _disposeTargets() {
    for (const k of ['rtScene', 'rtA0', 'rtA1', 'rtB0', 'rtB1']) {
      if (this[k]) { this[k].dispose(); this[k] = null; }
    }
  }

  _initTargets() {
    const r = this.renderer;
    r.getDrawingBufferSize(_v2);
    const w = Math.max(2, Math.floor(_v2.x)), h = Math.max(2, Math.floor(_v2.y));
    this.w = w; this.h = h;
    this._disposeTargets();
    this.rtScene = this._mkRT(w, h, { depth: true, samples: this.samples });
    const qw = Math.max(2, Math.floor(w / this.bloomScale)), qh = Math.max(2, Math.floor(h / this.bloomScale));
    const ew = Math.max(2, Math.floor(qw / 2)), eh = Math.max(2, Math.floor(qh / 2));
    this.rtA0 = this._mkRT(qw, qh); this.rtA1 = this._mkRT(qw, qh);
    this.rtB0 = this._mkRT(ew, eh); this.rtB1 = this._mkRT(ew, eh);
  }

  setQuality(shaderQ) {
    // M22a: MSAA 4x → 2x —— 核显共享内存带宽受限, HDR 全分辨率 MSAA 4x 的写入+resolve 是最大单项
    // 带宽开销; 2x 边缘质量损失轻微 (后处理链还有软焦), 换回约 40% 的场景目标带宽给分辨率/密度
    const s = shaderQ >= 1 ? 2 : 0;
    if (s !== this.samples) { this.samples = s; this._initTargets(); }
  }

  _pass(mat, target) {
    this.quad.material = mat;
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.quadScene, this.quadCam);
  }

  render(scene, camera, time = 0) {
    const r = this.renderer;
    r.getDrawingBufferSize(_v2);
    if (Math.floor(_v2.x) !== this.w || Math.floor(_v2.y) !== this.h) this._initTargets();
    const p = this.params;
    // 1) 场景 → HDR 线性目标
    r.setRenderTarget(this.rtScene);
    r.clear();
    r.render(scene, camera);
    // 2) 亮部提取 + 横向高斯 (合一 pass, 1/4 分辨率)
    const bu = this.matBright.uniforms;
    bu.tScene.value = this.rtScene.texture;
    bu.uTexel.value.set(1 / this.w, 1 / this.h);
    bu.uThreshold.value = p.bloomThresh; bu.uKnee.value = p.bloomKnee; bu.uExposure.value = p.exposure;
    this._pass(this.matBright, this.rtA1);
    // 3) 1/4 级纵向模糊 → 完成 1/4 级辉光
    const lu = this.matBlur.uniforms;
    lu.tSrc.value = this.rtA1.texture; lu.uDir.value.set(0, 1 / this.rtA0.height);
    this._pass(this.matBlur, this.rtA0);
    // 4) 1/4 → 1/8 降采样 + 横向宽模糊 (合一: 直接从 rtA0 五点采样, 输出 1/8) → 再纵向 → 大范围光晕
    lu.tSrc.value = this.rtA0.texture; lu.uDir.value.set(1 / this.rtA0.width, 0);
    this._pass(this.matBlur, this.rtB1);
    lu.tSrc.value = this.rtB1.texture; lu.uDir.value.set(0, 1 / this.rtB0.height);
    this._pass(this.matBlur, this.rtB0);
    // 5) 合成到画布
    const cu2 = this.matComp.uniforms;
    cu2.tScene.value = this.rtScene.texture;
    cu2.tBloomA.value = this.rtA0.texture;
    cu2.tBloomB.value = this.rtB0.texture;
    cu2.uExposure.value = p.exposure;
    cu2.uBloom.value = p.bloom;
    cu2.uVignette.value = p.vignette;
    cu2.uSat.value = p.sat;
    cu2.uContrast.value = p.contrast;
    cu2.uGrain.value = p.grain;
    cu2.uLift.value = p.lift;
    cu2.uTime.value = time;
    cu2.uAspect.value = this.w / Math.max(1, this.h);
    cu2.uTint.value.set(p.tint[0], p.tint[1], p.tint[2]);
    const st = p.shadowTint || [1, 1, 1], ht = p.highTint || [1, 1, 1];
    cu2.uShadowTint.value.set(st[0], st[1], st[2]);
    cu2.uHighTint.value.set(ht[0], ht[1], ht[2]);
    this._pass(this.matComp, null);
    r.setRenderTarget(null);
  }
}
