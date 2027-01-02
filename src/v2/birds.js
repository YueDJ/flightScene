// 山海界 v2 · 鸟群 (M14 自然景观包): 奇观/大湖上空盘旋的鸟群
// 1 个 InstancedMesh (每只 2 三角 V 形翼), 全部运动在顶点着色器完成 (GPU): 绕中心盘旋 + 振翅
import * as THREE from 'three';

const DEG = Math.PI / 180, RAD = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
function hash1(n) { const x = Math.sin(n * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); }

const B_VERT = `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform float uTime;
attribute vec4 aOrb;      // x 半径(m) / y 角速度(rad/s) / z 相位 / w 垂直起伏(m)
attribute vec2 aFlap;     // x 振翅相位 / y 振翅频率
varying float vShade;
void main() {
  // instanceMatrix 平移列 = 鸟群中心 (世界坐标)
  vec3 c = instanceMatrix[3].xyz;
  vec3 up = normalize(c);
  vec3 east = normalize(cross(vec3(0.0, 1.0, 0.0), up) + vec3(1e-4, 0.0, 0.0));
  vec3 north = normalize(cross(up, east));
  float ang = aOrb.z + uTime * aOrb.y;
  vec3 radial = east * cos(ang) + north * sin(ang);
  vec3 fwd = normalize(-east * sin(ang) + north * cos(ang) * 0.78);
  vec3 side = normalize(cross(fwd, up));
  vec3 pos = c + radial * aOrb.x + up * (aOrb.w + sin(uTime * 0.7 + aOrb.z * 3.0) * 6.0);
  // 局部翼形: x 展向 [-0.9,0.9], z 前后 [0.3,-0.3]; 翼尖上下振
  float wing = abs(position.x);
  float flap = sin(uTime * (7.0 + aFlap.y * 3.0) + aFlap.x) * wing * 0.55;
  float sc = 2.1;
  vec3 wp = pos + side * (position.x * sc) + up * ((position.y + flap) * sc) + fwd * (position.z * sc);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  vShade = 0.72 + 0.28 * wing;
  #include <logdepthbuf_vertex>
}`;

const B_FRAG = `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform vec3 uCol;
varying float vShade;
void main() {
  #include <logdepthbuf_fragment>
  gl_FragColor = vec4(uCol * vShade, 1.0);
}`;

export function createBirds(world) {
  const R = world.radiusKm * 1000;
  const group = new THREE.Group();
  group.name = 'birds-v2';

  // 翼形几何: 2 三角 (V 形)
  const P = [0, 0, 0.34, -0.92, 0, 0.02, -0.28, 0, -0.26, 0, 0, 0.34, 0.28, 0, -0.26, 0.92, 0, 0.02];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));

  // 鸟群中心: 奇观 + 大湖 + 若干林区高地
  const sites = [];
  for (const w of world.wonders || []) sites.push({ cx: w.cx, cy: w.cy, cz: w.cz, r: (w.r || 3) * 1000 });
  for (const lk of world.lakes || []) sites.push({ cx: lk.cx, cy: lk.cy, cz: lk.cz, r: (lk.a || 80) * 1000 * 0.6 });
  const extra = [[41.4, 41.55], [-38, 64], [48.6, -10.4], [28.6, 7.4], [31.96, -134.7], [37.25, 30]];
  for (const [la, lo] of extra) {
    const lat = la * DEG, lon = lo * DEG;
    sites.push({ cx: Math.cos(lat) * Math.sin(lon), cy: Math.sin(lat), cz: Math.cos(lat) * Math.cos(lon), r: 6000 });
  }

  const MAXF = 5, PER = 11;
  const centers = [];
  for (let si = 0; si < sites.length; si++) {
    const st = sites[si];
    // 每个地点 3 群, 分布在中心附近, 高度 60–220m AGL
    for (let fi = 0; fi < 3; fi++) {
      const a = hash1(si * 7.1 + fi * 3.3 + 1) * 6.2832;
      const rr = hash1(si * 5.7 + fi * 9.1 + 2) * Math.min(st.r, 9000) * 0.8;
      const lat = Math.asin(clamp(st.cy, -1, 1)) * RAD, lon = Math.atan2(st.cx, st.cz) * RAD;
      const lat2 = clamp(lat + Math.cos(a) * (rr / 111320), -89, 89), lon2 = lon + Math.sin(a) * (rr / (111320 * Math.max(0.15, Math.cos(lat * DEG))));
      const la = lat2 * DEG, lo = lon2 * DEG;
      const h = Math.max(4, world.heightAt(lat2, lon2));
      const agl = 70 + hash1(si * 3.1 + fi * 4.7 + 5) * 190;
      const d = (R + h + agl);
      centers.push({ x: Math.cos(la) * Math.sin(lo) * d, y: Math.sin(la) * d, z: Math.cos(la) * Math.cos(lo) * d, site: si * 10 + fi });
    }
  }
  const nF = centers.length;
  const nB = nF * PER;
  const mat = new THREE.ShaderMaterial({
    uniforms: { uTime: { value: 0 }, uCol: { value: new THREE.Color(0.88, 0.89, 0.91) } },
    vertexShader: B_VERT, fragmentShader: B_FRAG, side: THREE.DoubleSide,
  });
  const im = new THREE.InstancedMesh(geo, mat, nB);
  const orb = new Float32Array(nB * 4), flap = new Float32Array(nB * 2);
  const m4 = new THREE.Matrix4();
  for (let f = 0; f < nF; f++) {
    const c = centers[f];
    const dir = (hash1(c.site * 1.3 + 2) > 0.5) ? 1 : -1;
    for (let b = 0; b < PER; b++) {
      const gi = f * PER + b;
      m4.makeTranslation(c.x, c.y, c.z);          // 同群同中心, 个体差异由 aOrb 决定
      im.setMatrixAt(gi, m4);
      orb[gi * 4] = 70 + hash1(gi * 1.7 + 3) * 130;                       // 盘旋半径
      orb[gi * 4 + 1] = dir * (0.16 + hash1(gi * 2.3 + 4) * 0.14);        // 角速度
      orb[gi * 4 + 2] = hash1(gi * 0.7 + 5) * 6.2832;                     // 相位
      orb[gi * 4 + 3] = (hash1(gi * 3.9 + 6) - 0.5) * 34;                 // 垂直错落
      flap[gi * 2] = hash1(gi * 1.1 + 7) * 6.2832;
      flap[gi * 2 + 1] = hash1(gi * 2.9 + 8);
    }
  }
  geo.setAttribute('aOrb', new THREE.InstancedBufferAttribute(orb, 4));
  geo.setAttribute('aFlap', new THREE.InstancedBufferAttribute(flap, 2));
  im.instanceMatrix.needsUpdate = true;
  im.count = nB; im.frustumCulled = false; im.matrixAutoUpdate = false; im.renderOrder = 1;
  group.add(im);
  group.userData.verts = nB;
  group.userData.flocks = nF;
  group.userData.sync = (view) => {
    mat.uniforms.uTime.value = view.timeU.value;
    if (view.sunColU && view.skyHorU) {
      mat.uniforms.uCol.value.copy(view.sunColU.value).multiplyScalar(0.5).add(view.skyHorU.value.clone().multiplyScalar(0.42));
    }
  };
  return group;
}
