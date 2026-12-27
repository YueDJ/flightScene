import * as THREE from 'three';
import { clamp, lerp, hash2, fbm2 } from './noise.js';
import { BIOMES, biomeAt, terrainHeight, terrainColor, CLOUD } from './routes.js';
import { RealGround } from './realground.js';

/* ---------- non-uniform grid terrain ---------- */
function geoAxis(base, ratio, extent) {
  const out = [0];
  let d = 0, i = 0;
  while (d < extent && i < 200) { d = base * (Math.pow(ratio, i + 1) - 1) / (ratio - 1); out.push(d); i++; }
  return out;
}

function buildGrid(base) {
  const fwd = geoAxis(base, 1.055, 44000);
  const back = geoAxis(base, 1.06, 15000);
  const side = geoAxis(base, 1.06, 31000);
  const rows = [...back.slice(1).reverse(), ...fwd.map(v => -v)]; // +back .. -fwd
  const cols = [...side.slice(1).reverse().map(v => -v), ...side];
  const nz = rows.length, nx = cols.length;
  const count = nz * nx;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const heights = new Float32Array(count);
  let k = 0;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    positions[k * 3] = cols[ix]; positions[k * 3 + 1] = 0; positions[k * 3 + 2] = rows[iz]; k++;
  }
  const index = [];
  for (let iz = 0; iz < nz - 1; iz++) for (let ix = 0; ix < nx - 1; ix++) {
    const a = iz * nx + ix, b = a + 1, c = a + nx, d = c + 1;
    index.push(a, b, c, b, d, c);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setIndex(index);
  return { geo, rows, cols, nz, nx, base, heights };
}

// normals from the height grid + analytic bounds: keeps the atomic swap O(n) cheap ops instead of per-triangle recompute
function finishTerrain(geo, heights, rows, cols, nz, nx) {
  const nrm = geo.attributes.normal.array;
  let minH = Infinity, maxH = -Infinity;
  for (let k = 0; k < heights.length; k++) { const h = heights[k]; if (h < minH) minH = h; if (h > maxH) maxH = h; }
  for (let iz = 0; iz < nz; iz++) {
    const iz0 = Math.max(0, iz - 1), iz1 = Math.min(nz - 1, iz + 1);
    const dz = rows[iz1] - rows[iz0] || 1;
    for (let ix = 0; ix < nx; ix++) {
      const ix0 = Math.max(0, ix - 1), ix1 = Math.min(nx - 1, ix + 1);
      const dx = cols[ix1] - cols[ix0] || 1;
      const k = iz * nx + ix;
      const gx = (heights[iz * nx + ix1] - heights[iz * nx + ix0]) / dx;
      const gz = (heights[iz1 * nx + ix] - heights[iz0 * nx + ix]) / dz;
      const il = 1 / Math.sqrt(gx * gx + 1 + gz * gz);
      nrm[k * 3] = -gx * il; nrm[k * 3 + 1] = il; nrm[k * 3 + 2] = -gz * il;
    }
  }
  geo.attributes.normal.needsUpdate = true;
  const cx = (cols[0] + cols[nx - 1]) / 2, cz = (rows[0] + rows[nz - 1]) / 2, cy = (minH + maxH) / 2;
  const rx = (cols[nx - 1] - cols[0]) / 2, rz = (rows[nz - 1] - rows[0]) / 2, ry = (maxH - minH) / 2;
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(cx, cy, cz), Math.sqrt(rx * rx + ry * ry + rz * rz));
}

/* ---------- textures ---------- */
function windowTextures() {
  const w = 64, h = 128;
  const c1 = document.createElement('canvas'); c1.width = w; c1.height = h;
  const g1 = c1.getContext('2d');
  g1.fillStyle = '#8d9299'; g1.fillRect(0, 0, w, h);
  const c2 = document.createElement('canvas'); c2.width = w; c2.height = h;
  const g2 = c2.getContext('2d');
  g2.fillStyle = '#000'; g2.fillRect(0, 0, w, h);
  for (let y = 4; y < h - 4; y += 10) for (let x = 4; x < w - 4; x += 10) {
    g1.fillStyle = '#3a4149'; g1.fillRect(x, y, 6, 6);
    const lit = hash2(x, y, 77) > 0.45;
    if (lit) {
      const warm = hash2(x, y, 91);
      g2.fillStyle = warm > 0.3 ? '#ffd9a0' : '#cfe2ff';
      g2.fillRect(x, y, 6, 6);
    }
  }
  const map = new THREE.CanvasTexture(c1); map.colorSpace = THREE.SRGBColorSpace;
  const emissive = new THREE.CanvasTexture(c2); emissive.colorSpace = THREE.SRGBColorSpace;
  return { map, emissive };
}

function cloudTexture() {
  const s = 128;
  const c = document.createElement('canvas'); c.width = s; c.height = s;
  const g = c.getContext('2d');
  const blobs = [[64, 70, 46], [40, 76, 30], [90, 74, 32], [64, 52, 30], [46, 58, 24], [84, 56, 24]];
  for (const [x, y, r] of blobs) {
    const grad = g.createRadialGradient(x, y, 0, x, y, r);
    grad.addColorStop(0, 'rgba(255,255,255,0.85)');
    grad.addColorStop(0.55, 'rgba(255,255,255,0.4)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = grad; g.fillRect(0, 0, s, s);
  }
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/* ---------- terrain surface detail (breaks up low-poly flatness) ---------- */
const DETAIL_GLSL = `
float twHash(vec2 p){ p = fract(p*vec2(123.34, 345.45)); p += dot(p, p+34.345); return fract(p.x*p.y); }
float twNoise(vec2 p){ vec2 i=floor(p), f=fract(p); f=f*f*(3.0-2.0*f);
  float a=twHash(i), b=twHash(i+vec2(1.0,0.0)), c=twHash(i+vec2(0.0,1.0)), d=twHash(i+vec2(1.0,1.0));
  return mix(mix(a,b,f.x), mix(c,d,f.x), f.y); }
`;
function addTerrainDetail(mat) {
  mat.onBeforeCompile = shader => {
    shader.vertexShader = 'varying vec3 vWPos;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n vWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;'
    );
    shader.fragmentShader = 'varying vec3 vWPos;\n' + DETAIL_GLSL + shader.fragmentShader
      .replace('#include <color_fragment>', `#include <color_fragment>
        float twN = 0.6*twNoise(vWPos.xz*0.055) + 0.4*twNoise(vWPos.xz*0.23);
        float twM = twNoise(vWPos.xz*0.0045);
        // fade micro-detail past ~1 km so cruise-altitude ground never shimmers
        float twFade = 1.0 - smoothstep(900.0, 2600.0, distance(vWPos, cameraPosition));
        diffuseColor.rgb *= (0.80 + 0.40*mix(0.5, twN, twFade)) * (0.88 + 0.24*twM);`)
      .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
        {
          vec2 q = vWPos.xz*0.16; float e = 0.7;
          float h0 = twNoise(q), hx = twNoise(q+vec2(e,0.0)), hz = twNoise(q+vec2(0.0,e));
          vec3 gw = vec3(-(hx-h0)*0.9, 0.0, -(hz-h0)*0.9) * twFade;
          normal = normalize(normal + (viewMatrix * vec4(gw, 0.0)).xyz);
        }`);
  };
}

/* ---------- water shader ---------- */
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
uniform vec3 uDeep; uniform float uNight; uniform vec2 uOffset;
#include <fog_pars_fragment>
void main(){
  vec2 p = (vWorld.xz - uOffset) * 0.0016;
  float t = uTime;
  vec3 n = normalize(vec3(
    sin(p.x*3.1+t*0.9)*0.045 + sin(p.x*7.3-t*1.7+p.y*2.0)*0.028 + sin(p.y*5.1+t*0.6)*0.02,
    1.0,
    sin(p.y*3.7+t*1.1)*0.045 + sin(p.y*8.1+t*1.3+p.x*1.7)*0.028 + sin(p.x*4.3-t*0.8)*0.02));
  vec3 V = normalize(vView);
  float fres = pow(1.0 - max(dot(V, n), 0.0), 4.0);
  vec3 col = mix(uDeep, uSky, clamp(fres*0.55+0.10, 0.0, 1.0));
  vec3 R = reflect(-normalize(uSunDir), n);
  float spec = pow(max(dot(R, V), 0.0), 160.0);
  col += uSunColor * spec * (1.0 - uNight*0.8);
  float sparkle = pow(max(dot(R, V), 0.0), 900.0);
  col += uSunColor * sparkle * 1.2 * (1.0-uNight);
  col *= 1.0 - uNight*0.72;
  gl_FragColor = vec4(col, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  #include <fog_fragment>
}`;

export class World {
  constructor(scene, renderer) {
    this.scene = scene;
    this.route = null;
    this.quality = 'high';
    this.anchorAlong = 0; this.anchorX = 0;
    this.cellAlong = 1e9; this.cellX = 1e9;
    this.cloudAnchor = 1e9;
    this.lastTerrainBuild = -1; this.lastScatterBuild = -1; this.lastCloudBuild = -1;
    this.tmpColor = [0, 0, 0];
    this.elapsed = 0;

    this.terrainMat = new THREE.MeshLambertMaterial({ vertexColors: true });
    this.terrainMat.reflectivity = 0;
    addTerrainDetail(this.terrainMat);
    this.terrain = null;
    this.grid = null;
    this.pending = null;
    this.sc = null;

    // water
    const wtex = windowTextures();
    this.waterUniforms = THREE.UniformsUtils.merge([
      THREE.UniformsLib.fog,
      {
        uTime: { value: 0 }, uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) }, uSky: { value: new THREE.Color(0.6, 0.75, 0.9) },
        uDeep: { value: new THREE.Color(0.04, 0.13, 0.2) }, uNight: { value: 0 },
        uOffset: { value: new THREE.Vector2() },
      },
    ]);
    this.waterMat = new THREE.ShaderMaterial({
      vertexShader: WATER_VERT, fragmentShader: WATER_FRAG,
      uniforms: this.waterUniforms, fog: true,
    });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(140000, 140000), this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = 0;
    this.water.renderOrder = 1;
    this.water.frustumCulled = false;
    scene.add(this.water);

    // buildings
    this.buildingMat = new THREE.MeshLambertMaterial({
      map: wtex.map, emissive: new THREE.Color(0xffc98a), emissiveMap: wtex.emissive, emissiveIntensity: 0, reflectivity: 0,
    });
    this.buildings = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), this.buildingMat, 3400);
    this.buildings.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.buildings.frustumCulled = false;
    this.buildings.castShadow = true;
    this.buildings.receiveShadow = true;
    this.buildings.count = 0;
    scene.add(this.buildings);

    // trees
    this.canopy = new THREE.InstancedMesh(
      new THREE.ConeGeometry(1, 1, 6),
      new THREE.MeshLambertMaterial({ color: 0xffffff, reflectivity: 0 }), 5200);
    this.canopy.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.canopy.frustumCulled = false; this.canopy.count = 0;
    this.canopy.castShadow = true; this.canopy.receiveShadow = true;
    this.trunk = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(0.14, 0.2, 1, 5),
      new THREE.MeshLambertMaterial({ color: 0x5a4632, reflectivity: 0 }), 5200);
    this.trunk.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.trunk.frustumCulled = false; this.trunk.count = 0;
    this.trunk.castShadow = true;
    scene.add(this.canopy, this.trunk);

    // clouds: each cloud is a cluster of puffs so it reads as a volume, not a pill
    const ctex = cloudTexture();
    this.cloudMats = [0.55, 0.72, 0.88].map(op => new THREE.SpriteMaterial({
      map: ctex, transparent: true, opacity: op, depthWrite: false, fog: true,
    }));
    this.clouds = [];
    this.cloudSlots = [];
    this.cloudGroup = new THREE.Group();
    scene.add(this.cloudGroup);
    for (let s = 0; s < 40; s++) {
      const puffs = [];
      for (let i = 0; i < 5; i++) {
        const sp = new THREE.Sprite(this.cloudMats[(s + i) % 3]);
        sp.visible = false;
        sp.renderOrder = 5;
        this.cloudGroup.add(sp);
        this.clouds.push(sp);
        puffs.push(sp);
      }
      this.cloudSlots.push({ puffs });
    }
    this.cloudDensity = 0.55;
    this.scatAlong = 0; this.scatX = 0;
    this.cloudAlong = 0; this.cloudX = 0;
    this._m = new THREE.Matrix4(); this._q = new THREE.Quaternion();
    this._s = new THREE.Vector3(); this._p = new THREE.Vector3();
    this._c = new THREE.Color();
    this.realMode = false;
    this.onRealFail = null;
    this.real = new RealGround(scene, Math.min(8, renderer.capabilities.getMaxAnisotropy()));
    this.real.onFail = () => { this.setRealMode(false); this.onRealFail?.(); };
    this.setQuality('high');
  }

  setRealMode(on) {
    if (on === this.realMode) return;
    this.realMode = on;
    if (on) {
      this.real.setQuality(this.quality);
      this.real.setRoute(this.route);
    } else {
      if (this.real.layers) for (const L of Object.values(this.real.layers)) L.mesh.visible = false;
      for (const c of this.real.cities) c.mesh.visible = false;
      this.terrain.visible = true;
      this.water.position.y = 0;
      this.lastTerrainBuild = -1; this.lastScatterBuild = -1;
      this.cellAlong = 1e9;
    }
  }

  setQuality(q) {
    this.quality = q;
    const base = q === 'low' ? 64 : q === 'medium' ? 50 : 42;
    this.qualityBase = base;
    if (this.terrain) { this.scene.remove(this.terrain); this.terrain.geometry.dispose(); }
    if (this.pending) { this.pending.geo.dispose(); this.pending = null; }
    this.sc = null;
    this.grid = buildGrid(base);
    this.terrain = new THREE.Mesh(this.grid.geo, this.terrainMat);
    this.terrain.frustumCulled = false;
    this.terrain.receiveShadow = true;
    this.scene.add(this.terrain);
    this.scatterRadius = q === 'low' ? 7000 : q === 'medium' ? 9000 : 10500;
    this.scatterAhead = q === 'low' ? 12000 : 17000;
    this.cloudCount = q === 'low' ? 22 : q === 'medium' ? 32 : 40;
    this.lastTerrainBuild = -1; this.lastScatterBuild = -1; this.lastCloudBuild = -1;
    this.cellAlong = 1e9; this.cloudAnchor = 1e9;
    if (this.realMode) this.real.setQuality(q);
  }

  setRoute(route) {
    this.route = route;
    if (this.pending) { this.pending.geo.dispose(); this.pending = null; }
    this.sc = null;
    this.lastTerrainBuild = -1; this.lastScatterBuild = -1; this.lastCloudBuild = -1;
    this.anchorAlong = 0; this.anchorX = 0; this.cellAlong = 1e9; this.cloudAnchor = 1e9;
    if (this.realMode) this.real.setRoute(route);
  }

  rebuildTerrain() {
    const { geo, rows, cols, nz, nx, heights } = this.grid;
    const pos = geo.attributes.position.array;
    const col = geo.attributes.color.array;
    const route = this.route;
    let k = 0;
    for (let iz = 0; iz < nz; iz++) {
      const along = this.anchorAlong - rows[iz];
      for (let ix = 0; ix < nx; ix++) {
        const x = this.anchorX + cols[ix];
        const h = terrainHeight(route, x, along);
        heights[k] = h;
        pos[k * 3 + 1] = h;
        terrainColor(route, x, along, h, this.tmpColor);
        col[k * 3] = this.tmpColor[0]; col[k * 3 + 1] = this.tmpColor[1]; col[k * 3 + 2] = this.tmpColor[2];
        k++;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.color.needsUpdate = true;
    finishTerrain(geo, heights, rows, cols, nz, nx);
  }

  startScatter(progress, offset) {
    const route = this.route;
    const cell = 520;
    const r = this.scatterRadius;
    const x0 = Math.floor((offset - r) / cell), x1 = Math.floor((offset + r) / cell);
    const z0 = Math.floor((progress - 2600) / cell), z1 = Math.floor((progress + this.scatterAhead) / cell);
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
          const f = (cz * cell + cell / 2) / route.distance;
          if (f < -0.01 || f > 1.01) continue;
          list.push(cx, cz);
        }
      }
    }
    this.scatAlong = progress; this.scatX = offset;
    this.sc = { list, i: 0, bi: 0, ti: 0 };
  }

  // amortized: a slice of the cell ring per frame; counts publish atomically when the ring completes
  stepScatter(cellBudget) {
    const st = this.sc;
    if (!st) return;
    const route = this.route;
    const real = this.realMode && this.real.ready;
    const cell = 520;
    const maxB = this.buildings.instanceMatrix.count;
    const maxT = this.canopy.instanceMatrix.count;
    const end = Math.min(st.list.length, st.i + cellBudget * 2);
    for (; st.i < end; st.i += 2) {
      const cx = st.list[st.i], cz = st.list[st.i + 1];
      const wz = cz * cell + cell / 2;
      const f = wz / route.distance;
      const { a, b, t, dominant } = biomeAt(route, f);
      const h0 = hash2(cx, cz, route.seed + 13);
      if (h0 > 0.92) continue; // some empty cells
      const bd = lerp(BIOMES[a].buildings, BIOMES[b].buildings, t);
      const gentle = ['farm', 'plains', 'hills'].includes(dominant);
      const town = gentle && hash2(cx, cz, route.seed + 29) < 0.045;
      const density = town ? 0.55 : bd;
      if (!real && density > 0.02 && st.bi < maxB) {
        const n = Math.min(Math.round(density * (5 + h0 * 11)), maxB - st.bi);
        const core = f < 0.035 || f > 0.965;
        for (let i = 0; i < n; i++) {
          const rx = hash2(cx * 7 + i, cz * 3, route.seed + 41);
          const rz = hash2(cx * 5, cz * 11 + i, route.seed + 53);
          const rh = hash2(cx + i, cz - i, route.seed + 67);
          const bx = cx * cell + 40 + rx * (cell - 80);
          const bz = cz * cell + 40 + rz * (cell - 80);
          const gh = terrainHeight(route, bx, bz);
          if (gh < 4) continue;
          const w = 12 + rh * 26;
          const hgt = core ? 18 + Math.pow(rh, 2.2) * 150 : 8 + rh * 34;
          const d = 12 + hash2(i, cx + cz, route.seed + 71) * 26;
          this._p.set(bx - this.scatX, gh + hgt / 2 - 1, -(bz - this.scatAlong));
          this._s.set(w, hgt, d);
          this._m.compose(this._p, this._q, this._s);
          this.buildings.setMatrixAt(st.bi, this._m);
          const tone = 0.62 + rh * 0.33;
          this._c.setRGB(tone, tone * (0.97 + rx * 0.05), tone * (0.94 + rz * 0.08), THREE.SRGBColorSpace);
          this.buildings.setColorAt(st.bi, this._c);
          st.bi++;
          if (st.bi >= maxB) break;
        }
      }
      const td = lerp(BIOMES[a].trees, BIOMES[b].trees, t);
      if (td > 0.03 && st.ti < maxT && (real || (dominant !== 'urban' && dominant !== 'ocean'))) {
        const n = Math.min(Math.round(td * (real ? 0.55 : 1) * (7 + h0 * 13)), maxT - st.ti);
        for (let i = 0; i < n; i++) {
          const rx = hash2(cx * 13 + i, cz * 17, route.seed + 83);
          const rz = hash2(cx * 19, cz * 23 + i, route.seed + 97);
          const tx = cx * cell + rx * cell, tz = cz * cell + rz * cell;
          if (real && !this.real.greenAt(tx, tz)) continue;
          const gh = real ? this.real.heightAt(tx, tz) : terrainHeight(route, tx, tz);
          if (gh == null || gh < 6 || gh > 1450) continue;
          const th = 9 + hash2(i + cx, cz, route.seed + 101) * 14;
          const cr = th * (0.3 + rx * 0.14);
          const trunkH = th * 0.32;
          this._p.set(tx - this.scatX, gh + trunkH / 2, -(tz - this.scatAlong));
          this._s.set(1, trunkH, 1);
          this._m.compose(this._p, this._q, this._s);
          this.trunk.setMatrixAt(st.ti, this._m);
          this._p.y = gh + trunkH + th * 0.42;
          this._s.set(cr, th * 0.85, cr);
          this._m.compose(this._p, this._q, this._s);
          this.canopy.setMatrixAt(st.ti, this._m);
          const g = 0.36 + rz * 0.26;
          this._c.setRGB(g * 0.6, g, g * 0.45, THREE.SRGBColorSpace);
          this.canopy.setColorAt(st.ti, this._c);
          st.ti++;
          if (st.ti >= maxT) break;
        }
      }
      if (st.bi >= maxB && st.ti >= maxT) { st.i = st.list.length; break; }
    }
    if (st.i >= st.list.length) {
      this.buildings.count = st.bi; this.canopy.count = st.ti; this.trunk.count = st.ti;
      this.buildings.instanceMatrix.needsUpdate = true;
      this.canopy.instanceMatrix.needsUpdate = true;
      this.trunk.instanceMatrix.needsUpdate = true;
      if (this.buildings.instanceColor) this.buildings.instanceColor.needsUpdate = true;
      if (this.canopy.instanceColor) this.canopy.instanceColor.needsUpdate = true;
      this.sc = null;
    }
  }

  rebuildClouds(progress, offset) {
    const cell = CLOUD.cell, r = 24000;
    const x0 = Math.floor((offset - r) / cell), x1 = Math.floor((offset + r) / cell);
    const z0 = Math.floor((progress - 6000) / cell), z1 = Math.floor((progress + r) / cell);
    let ci = 0;
    for (const sp of this.clouds) sp.visible = false;
    const PUFFS = [[0, 0, 0.10, 1.00], [-0.30, 0.06, -0.02, 0.70], [0.30, 0.04, 0.0, 0.74], [-0.10, -0.14, 0.16, 0.62], [0.14, 0.18, 0.22, 0.58]];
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
          const [dx, dz, dy, sc] = PUFFS[i];
          const sp = slot.puffs[i];
          sp.position.set(wx + dx * size - this.cloudX, baseY + dy * size * 0.5, -(wz + dz * size - this.cloudAlong));
          const s = size * sc;
          sp.scale.set(s, s * 0.40, 1);
          sp.visible = true;
        }
      }
    }
  }

  update(o) {
    // o: {progress, offset, alt, timeScale, dt, realT, night, palette, sunDir, camPos}
    if (!this.route) return;
    this.elapsed += o.dt;
    CLOUD.density = this.cloudDensity;
    const realActive = this.realMode && this.real.ready;
    if (this.realMode) this.real.update(o);
    if (realActive && !this.wasRealActive) {
      this.buildings.count = 0; this.canopy.count = 0; this.trunk.count = 0;
      this.lastScatterBuild = -1; this.cellAlong = 1e9;
    }
    this.wasRealActive = realActive;
    this.terrain.visible = !realActive;
    this.water.position.y = realActive ? 0.3 : 0;
    // at grazing range the metres between land and sea fall below depth-buffer
    // precision; drawing water first without depth write lets land always win
    this.water.material.depthWrite = !realActive;
    this.water.renderOrder = realActive ? 0 : 1;
    if (!realActive) {
    if (!this.rowCost) this.rowCost = 3;
    // anchor step sized so a rebuild completes before the next anchor change at any time scale
    const step = Math.max(this.grid.base * 8, o.timeScale * 10);
    const aA = Math.round((o.progress + 4000) / step) * step;
    const aX = Math.round(o.offset / step) * step;
    // speed LOD: at 60x+ the ground streams too fast for fine vertices to read, so halve grid density
    const wantBase = this.qualityBase * (o.timeScale >= 60 ? 2 : 1);
    if (this.grid.base !== wantBase && !this.pending && this.lastTerrainBuild >= 0) {
      this.grid = buildGrid(wantBase);
      this.pending = { geo: this.grid.geo, heights: this.grid.heights, aA, aX, row: 0 };
    }
    if (this.lastTerrainBuild < 0) {
      this.anchorAlong = aA; this.anchorX = aX;
      this.rebuildTerrain();
      this.lastTerrainBuild = o.realT;
    } else if ((aA !== this.anchorAlong || aX !== this.anchorX) && !this.pending) {
      const g = buildGrid(this.grid.base);
      this.pending = { geo: g.geo, heights: g.heights, aA, aX, row: 0 };
    }
    if (this.pending) {
      // amortized: row slices sized to a ~4.5 ms budget, swapped in atomically; a stale pending still commits cleanly
      const P = this.pending;
      const { rows, cols, nz, nx } = this.grid;
      const pos = P.geo.attributes.position.array, col = P.geo.attributes.color.array;
      let slice = clamp(Math.round(4.5 / this.rowCost), 1, 10);
      if (aA - P.aA > 14000 || Math.abs(aX - P.aX) > 14000) slice *= 3;
      const end = Math.min(nz, P.row + slice);
      const t0 = performance.now();
      for (let iz = P.row; iz < end; iz++) {
        const along = P.aA - rows[iz];
        for (let ix = 0; ix < nx; ix++) {
          const k = iz * nx + ix;
          const x = P.aX + cols[ix];
          const h = terrainHeight(this.route, x, along);
          P.heights[k] = h;
          pos[k * 3 + 1] = h;
          terrainColor(this.route, x, along, h, this.tmpColor);
          col[k * 3] = this.tmpColor[0]; col[k * 3 + 1] = this.tmpColor[1]; col[k * 3 + 2] = this.tmpColor[2];
        }
      }
      this.rowCost = lerp(this.rowCost, (performance.now() - t0) / Math.max(1, end - P.row), 0.25);
      P.row = end;
      P.geo.attributes.position.needsUpdate = true;
      P.geo.attributes.color.needsUpdate = true;
      if (P.row >= nz) {
        finishTerrain(P.geo, P.heights, rows, cols, nz, nx);
        const old = this.terrain.geometry;
        this.terrain.geometry = P.geo;
        old.dispose();
        this.anchorAlong = P.aA; this.anchorX = P.aX;
        this.pending = null;
        this.lastTerrainBuild = o.realT;
      }
    }
    // position follows the committed anchor continuously; anchor+heights swap together so the ground never jumps
    this.terrain.position.set(this.anchorX, 0, -(this.anchorAlong - o.progress));
    } else if (this.pending) { this.pending.geo.dispose(); this.pending = null; }

    const cell = 520;
    const cA = Math.floor(o.progress / cell), cX = Math.floor(o.offset / cell);
    const scatTh = clamp(0.3 / Math.max(1, o.timeScale / 20), 0.09, 0.3);
    if (!this.sc && (this.lastScatterBuild < 0 || ((cA !== this.cellAlong || cX !== this.cellX) && o.realT - this.lastScatterBuild > scatTh))) {
      this.cellAlong = cA; this.cellX = cX;
      this.startScatter(o.progress, o.offset);
      this.lastScatterBuild = o.realT;
    }
    if (this.sc) this.stepScatter(48);
    // instances are baked against the scatter anchor; compensate continuously so they never slide
    const sx = this.scatX - o.offset, sz = o.progress - this.scatAlong;
    this.buildings.position.set(sx, 0, sz);
    this.canopy.position.set(sx, 0, sz);
    this.trunk.position.set(sx, 0, sz);

    const clA = Math.floor(o.progress / 1300);
    const cloudTh = clamp(0.5 / Math.max(1, o.timeScale / 20), 0.15, 0.5);
    if ((clA !== this.cloudAnchor || this.lastCloudBuild < 0) && o.realT - this.lastCloudBuild > cloudTh) {
      this.cloudAnchor = clA;
      this.cloudAlong = o.progress; this.cloudX = o.offset;
      this.rebuildClouds(o.progress, o.offset);
      this.lastCloudBuild = o.realT;
    }
    this.cloudGroup.position.set(this.cloudX - o.offset, 0, o.progress - this.cloudAlong);
    // clouds drift slowly sideways
    for (const sp of this.clouds) if (sp.visible) sp.position.x += o.dt * 2.2;

    // water follows camera
    this.water.position.x = o.camPos.x; this.water.position.z = o.camPos.z;
    const wu = this.waterUniforms;
    wu.uTime.value = this.elapsed;
    wu.uOffset.value.set(Math.round(o.camPos.x / 100) * 100, Math.round(o.camPos.z / 100) * 100);
    wu.uSunDir.value.set(...o.sunDir);
    wu.uSunColor.value.setRGB(...o.palette.sun, THREE.SRGBColorSpace);
    wu.uSky.value.setRGB(...o.palette.hor, THREE.SRGBColorSpace);
    wu.uNight.value = o.night;
    wu.uDeep.value.setRGB(lerp(0.015, 0.03, 1 - o.night), lerp(0.05, 0.14, 1 - o.night), lerp(0.09, 0.28, 1 - o.night), THREE.SRGBColorSpace);

    // city lights at night
    this.buildingMat.emissiveIntensity = o.night * 1.35;

    // cloud tint
    const p = o.palette;
    const day = 1 - o.night;
    const warm = clamp(1 - Math.abs(o.sunEl ?? 20) / 14, 0, 1);
    const cr = lerp(0.16, lerp(1, p.sun[0], warm * 0.7), day);
    const cg = lerp(0.18, lerp(1, p.sun[1], warm * 0.7), day);
    const cb = lerp(0.26, lerp(1, p.sun[2], warm * 0.7), day);
    for (const m of this.cloudMats) {
      m.color.setRGB(cr, cg, cb, THREE.SRGBColorSpace);
      m.opacity = m.userData.baseOp ?? (m.userData.baseOp = m.opacity);
      m.opacity = m.userData.baseOp * clamp(this.cloudDensity * 1.6, 0.12, 1);
    }
  }

  groundAhead(progress, offset, dist = 600) {
    if (this.realMode && this.real.ready) {
      const h = this.real.heightAt(offset, progress + dist);
      if (h != null) return h;
    }
    return terrainHeight(this.route, offset, progress + dist);
  }
}