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
float hash(vec3 p){ p = fract(p*0.3183099 + vec3(0.1,0.2,0.3)); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
void main(){
  vec3 d = normalize(vDir);
  float up = clamp(d.y, 0.0, 1.0);
  vec3 col = mix(uHorizon, uZenith, pow(up, 0.55));
  // below-horizon haze
  col = mix(col, uHorizon*0.92, smoothstep(0.0,-0.12,d.y));
  float sd = dot(d, uSunDir);
  // atmosphere glow around sun
  float glow = pow(max(sd,0.0), 8.0);
  col += uSunColor * glow * 0.28 * (1.0-uNight*0.75);
  float halo = pow(max(sd,0.0), 90.0);
  col += uSunColor * halo * 0.5;
  // sun disc
  float disc = smoothstep(0.99935, 0.99965, sd);
  col += uSunColor * disc * 3.2;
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
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function mixC(a, b, t) { return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]; }

// keyframed sky palette by sun elevation (degrees)
const KEYS = [
  { el: -18, zen: [0.012, 0.02, 0.055], hor: [0.03, 0.045, 0.09], sun: [0.6, 0.65, 0.8], fog: [0.035, 0.05, 0.10], light: 0.0 },
  { el: -6,  zen: [0.03, 0.05, 0.13],  hor: [0.13, 0.10, 0.20], sun: [0.95, 0.55, 0.35], fog: [0.12, 0.10, 0.18], light: 0.0 },
  { el: -1,  zen: [0.10, 0.14, 0.32],  hor: [0.85, 0.42, 0.25], sun: [1.0, 0.5, 0.25], fog: [0.62, 0.38, 0.30], light: 0.12 },
  { el: 4,   zen: [0.16, 0.30, 0.60],  hor: [0.98, 0.62, 0.35], sun: [1.0, 0.72, 0.42], fog: [0.82, 0.60, 0.45], light: 0.55 },
  { el: 12,  zen: [0.18, 0.42, 0.80],  hor: [0.72, 0.82, 0.92], sun: [1.0, 0.92, 0.75], fog: [0.72, 0.80, 0.88], light: 1.0 },
  { el: 45,  zen: [0.16, 0.44, 0.86],  hor: [0.66, 0.82, 0.95], sun: [1.0, 0.98, 0.9], fog: [0.68, 0.82, 0.93], light: 1.25 },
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
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 1.0;
    this.hemi = new THREE.HemisphereLight(0x88aacc, 0x445533, 0.6);
    this.moonLight = new THREE.DirectionalLight(0x8899bb, 0);
    scene.add(this.sunLight, this.sunLight.target, this.hemi, this.moonLight, this.moonLight.target);
    scene.fog = new THREE.Fog(0x9db8cc, 7000, 30000);
    this.night = 0;
    this.palette = null;
  }

  update(sunDir, elDeg, camPos, focus) {
    const p = skyPalette(elDeg);
    this.palette = p;
    const u = this.uniforms;
    u.uZenith.value.setRGB(...p.zen, THREE.SRGBColorSpace); u.uHorizon.value.setRGB(...p.hor, THREE.SRGBColorSpace);
    u.uSunColor.value.setRGB(...p.sun, THREE.SRGBColorSpace);
    u.uSunDir.value.set(...sunDir).normalize();
    u.uMoonDir.value.set(-sunDir[0], Math.max(0.25, -sunDir[1] * 0.8 + 0.3), -sunDir[2]).normalize();
    this.night = smoothstep(2, -8, elDeg);
    u.uNight.value = this.night; u.uSunEl.value = elDeg;
    this.dome.position.copy(camPos);

    const warm = smoothstep(14, 2, elDeg);
    this.sunLight.color.setRGB(1, lerp(0.96, 0.62, warm), lerp(0.9, 0.38, warm), THREE.SRGBColorSpace);
    // compensate grazing incidence so dawn/dusk ground stays readable
    const graze = 0.22 / Math.max(0.22, Math.sin(Math.max(elDeg, 0) * Math.PI / 180));
    this.sunLight.intensity = p.light * 2.6 * lerp(1, graze, warm);
    this.sunLight.castShadow = elDeg > 0.5;
    const fp = focus || camPos;
    this.sunLight.position.set(fp.x + sunDir[0] * 8000, fp.y + sunDir[1] * 8000, fp.z + sunDir[2] * 8000);
    this.sunLight.target.position.copy(fp);

    this.moonLight.intensity = this.night * 0.55;
    this.moonLight.position.set(camPos.x - sunDir[0] * 6000, camPos.y + 5000, camPos.z - sunDir[2] * 6000);
    this.moonLight.target.position.copy(camPos);

    // desaturated sky ambient: saturated blue here turns every shadow navy
    const zl = p.zen[0] * 0.2126 + p.zen[1] * 0.7152 + p.zen[2] * 0.0722;
    const hz = c => lerp(c, zl, 0.6) + 0.3;
    this.hemi.color.setRGB(lerp(0.06, hz(p.zen[0]), 1 - this.night), lerp(0.08, hz(p.zen[1]), 1 - this.night), lerp(0.14, hz(p.zen[2]), 1 - this.night), THREE.SRGBColorSpace);
    this.hemi.groundColor.setRGB(lerp(0.02, 0.2, 1 - this.night), lerp(0.025, 0.2, 1 - this.night), lerp(0.04, 0.16, 1 - this.night), THREE.SRGBColorSpace);
    this.hemi.intensity = lerp(0.34, 0.85, 1 - this.night) + warm * 0.3;

    this.scene.fog.color.setRGB(...p.fog, THREE.SRGBColorSpace);
    // day far plane sits well inside the 140 km terrain edge so the far plain
    // dissolves into haze instead of ending in a hard satellite-colour band
    this.scene.fog.near = lerp(5000, 3500, 1 - this.night);
    this.scene.fog.far = lerp(30000, 45000, 1 - this.night);
    return p;
  }
}