import * as THREE from 'three';
import { clamp, lerp, smoothstep } from './noise.js';
import {
  TileStore, loadAtlas, loadField, mercX, mercY, worldToLonLat,
  fetchBuildings, buildCityGeometry, buildingMaterials,
} from './geo.js';
import { CITIES } from './routes.js';

const RAD = Math.PI / 180;

// DEM zooms disagree by up to ~5 m; each finer layer rides above the coarser one
// by more than that, tapering to zero at its blend ring so seams still match.
const liftInner = d => 10 * (1 - smoothstep(2600, 3900, d));
const liftNear = d => 10 * (1 - smoothstep(800, 1050, d));

function finishGrid(geo, heights, rows, cols, nz, nx) {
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

function makeGrid(rows, cols) {
  const nz = rows.length, nx = cols.length, count = nz * nx;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const uvs = new Float32Array(count * 2);
  const heights = new Float32Array(count);
  let k = 0;
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    positions[k * 3] = cols[ix]; positions[k * 3 + 1] = 0; positions[k * 3 + 2] = rows[iz];
    normals[k * 3 + 1] = 1;
    k++;
  }
  const index = [];
  // row direction decides winding: descending rows (outer grid) would otherwise
  // face every triangle downward and backface-cull the whole layer from above
  const flip = rows[1] < rows[0];
  for (let iz = 0; iz < nz - 1; iz++) for (let ix = 0; ix < nx - 1; ix++) {
    const a = iz * nx + ix, b = a + 1, c = a + nx, d = c + 1;
    if (flip) index.push(a, b, c, b, d, c);
    else index.push(a, c, b, b, c, d);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(index);
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return { geo, rows, cols, nz, nx, heights };
}

function uniformGrid(extent, spacing) {
  const axis = [];
  for (let v = -extent; v <= extent + 1e-6; v += spacing) axis.push(v);
  return makeGrid(axis, axis);
}

function geoAxis(base, ratio, extent) {
  const out = [0];
  let d = 0, i = 0;
  while (d < extent && i < 200) { d = base * (Math.pow(ratio, i + 1) - 1) / (ratio - 1); out.push(d); i++; }
  return out;
}
function outerGrid(base, fwd = 140000, back = 15000, side = 80000) {
  const f = geoAxis(base, 1.055, fwd);
  const b = geoAxis(base, 1.06, back);
  const s = geoAxis(base, 1.06, side);
  const rows = [...b.slice(1).reverse(), ...f.map(v => -v)];
  const cols = [...s.slice(1).reverse().map(v => -v), ...s];
  return makeGrid(rows, cols);
}

const scratch = document.createElement('canvas');
scratch.width = 1; scratch.height = 1;
const scratchCtx = scratch.getContext('2d', { willReadFrequently: true });

/* Two streaming layers: fine satellite+DEM near the aircraft, coarse beyond,
   heights blended so the seam is invisible. Cities are real OSM extrusions. */
export class RealGround {
  constructor(scene, aniso) {
    this.scene = scene;
    this.store = new TileStore();
    this.aniso = aniso;
    this.route = null;
    this.token = 0;
    this.quality = 'high';
    this.innerExtent = 4200;
    this.layers = null;
    this.cities = [];
    this.cityMats = buildingMaterials();
    this.onFail = null;
    this.innerAnchor = { along: 0, x: 0 };
    this.rowCost = 0.2;
    this.enabled = false;
    this.fast = false;
  }

  get ready() { return this.layers && (this.fast ? this.layers.outer.ready : (this.layers.inner.ready && this.layers.outer.ready)); }

  setQuality(q) {
    this.quality = q;
    this.buildLayers();
  }

  buildLayers() {
    if (this.layers) {
      for (const L of Object.values(this.layers)) {
        this.scene.remove(L.mesh);
        L.geos.forEach(g => g.geo.dispose());
        if (L.atlas) L.atlas.tex.dispose();
        L.material.dispose();
      }
    }
    const spacing = this.quality === 'low' ? 105 : this.quality === 'medium' ? 78 : 60;
    const obase = this.quality === 'low' ? 70 : this.quality === 'medium' ? 55 : 46;
    const mk = (grids, mat, order) => {
      const mesh = new THREE.Mesh(grids[0].geo, mat);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.visible = false;
      mesh.renderOrder = order;
      this.scene.add(mesh);
      return { geos: grids, mesh, material: mat, ready: false, pending: null, loading: false, atlas: null, field: null, field11: null, anchor: { along: 0, x: 0 }, lastBuild: -1 };
    };
    const innerMat = new THREE.MeshLambertMaterial({ color: 0xffffff, reflectivity: 0, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 });
    const outerMat = new THREE.MeshLambertMaterial({ color: 0xffffff, reflectivity: 0 });
    const nearMat = new THREE.MeshLambertMaterial({ color: 0xffffff, reflectivity: 0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.layers = {
      inner: mk([uniformGrid(this.innerExtent, spacing), uniformGrid(this.innerExtent, spacing)], innerMat, 2),
      outer: mk(this.fast ? [outerGrid(300, 260000, 40000, 150000), outerGrid(300, 260000, 40000, 150000)] : [outerGrid(obase), outerGrid(obase)], outerMat, 1),
      near: mk([uniformGrid(1100, 22), uniformGrid(1100, 22)], nearMat, 3),
    };
    this.nearActive = false;
  }

  setRoute(route) {
    this.route = route;
    this.token++;
    const tk = this.token;
    for (const c of this.cities) { this.scene.remove(c.mesh); c.mesh.geometry.dispose(); }
    this.cities = [];
    if (this.layers) for (const L of Object.values(this.layers)) {
      L.ready = false; L.pending = null; L.loading = false; L.lastBuild = -1;
      L.mesh.visible = false;
      if (L.atlas) { L.atlas.tex.dispose(); L.atlas = null; }
    }
    if (!route) return;
    // cities on / near the route
    const samples = [];
    for (let i = 0; i <= 64; i++) samples.push(route.pointAt(i / 64 * route.distance));
    const near = [];
    for (const c of CITIES) {
      let best = Infinity, bestI = 0;
      samples.forEach((s, i) => {
        const d = Math.hypot((c.lat - s.lat) * 111, (c.lon - s.lon) * 111 * Math.cos(s.lat * RAD));
        if (d < best) { best = d; bestI = i; }
      });
      if (best < 35) near.push({ c, d: best, f: bestI / 64 });
    }
    near.sort((a, b) => a.d - b.d);
    const chosen = [near.find(n => n.c.id === route.dep.id), near.find(n => n.c.id === route.arr.id), ...near.filter(n => n.c.id !== route.dep.id && n.c.id !== route.arr.id)].filter(Boolean).slice(0, 4);
    for (const { c, f } of chosen) {
      const along = f * route.distance;
      const theta = route.bearingAt(along);
      const p = route.pointAt(along);
      const E = (c.lon - p.lon) * 111320 * Math.cos(p.lat * RAD);
      const N = (c.lat - p.lat) * 110574;
      const x = E * Math.cos(theta) - N * Math.sin(theta);
      const la = E * Math.sin(theta) + N * Math.cos(theta);
      fetchBuildings(c).then(bs => {
        if (tk !== this.token || !bs.length) return;
        const worldPts = bs.map(b => ({
          h: b.h,
          pts: b.pts.map(([E2, N2]) => [E2 * Math.cos(theta) - N2 * Math.sin(theta), -(E2 * Math.sin(theta) + N2 * Math.cos(theta))]),
        }));
        const geo = buildCityGeometry(worldPts);
        const mesh = new THREE.Mesh(geo, this.cityMats);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        mesh.visible = false;
        this.scene.add(mesh);
        this.cities.push({ mesh, along: along + la, x: x + 0 });
      }).catch(() => { /* city stays satellite-flat */ });
    }
  }

  bboxMerc(L, aA, aX, theta, margin) {
    const { rows, cols } = L.geos[0];
    let mx0 = Infinity, my0 = Infinity, mx1 = -Infinity, my1 = -Infinity;
    const x0 = cols[0], x1 = cols[cols.length - 1], z0 = rows[0], z1 = rows[rows.length - 1];
    const edges = [
      [x0, z0, x1, z0], [x1, z0, x1, z1], [x1, z1, x0, z1], [x0, z1, x0, z0],
    ];
    // sample along each edge with the local bearing: great-circle twist over 44 km
    // would otherwise push far corners outside a corner-only bbox
    for (const [ax, az, bx, bz] of edges) {
      for (let i = 0; i <= 16; i++) {
        const t = i / 16;
        const x = ax + (bx - ax) * t, z = az + (bz - az) * t;
        const along = aA - z;
        const ll = worldToLonLat(this.route, aX + x, along, this.route.bearingAt(along));
        const mx = mercX(ll.lon, 11), my = mercY(ll.lat, 11);
        mx0 = Math.min(mx0, mx); my0 = Math.min(my0, my);
        mx1 = Math.max(mx1, mx); my1 = Math.max(my1, my);
      }
    }
    return { mx0, my0, mx1, my1 };
  }

  retry() {
    if (!this.layers) return;
    for (const L of Object.values(this.layers)) {
      L.ready = false; L.pending = null; L.loading = false; L.lastBuild = -1;
      L.mesh.visible = false;
    }
  }

  startLoad(name, aA, aX, timeScale) {
    const L = this.layers[name];
    const route = this.route;
    const tk = this.token;
    const theta = route.bearingAt(aA);
    const zoom = name === 'near' ? 16 : name === 'inner' ? (timeScale >= 60 ? 14 : 15) : (this.fast ? 9 : 11);
    const bb = this.bboxMerc(L, aA, aX, theta);
    const scale = 2 ** (zoom - 11);
    const outerZoom = this.fast ? 9 : 11;
    const blendZoom = name === 'near' ? (timeScale >= 60 ? 14 : 15) : outerZoom;
    const m = 24 * scale;
    const mx0 = bb.mx0 * scale - m, my0 = bb.my0 * scale - m, mx1 = bb.mx1 * scale + m, my1 = bb.my1 * scale + m;
    L.loading = true;
    const demZoom = Math.min(zoom, 15);
    const ds = 2 ** (demZoom - zoom);
    const jobs = [
      loadAtlas(this.store, zoom, mx0, my0, mx1, my1, 2048, this.aniso),
      loadField(this.store, demZoom, mx0 * ds, my0 * ds, mx1 * ds, my1 * ds),
    ];
    if (name !== 'outer') {
      // pad in blend-zoom tiles AFTER scaling: padding in zoom-11 units first
      // multiplied the rect by 2^(blendZoom-11) and flooded tens of thousands of tiles
      const pad = 2;
      const bs = 2 ** (blendZoom - 11);
      jobs.push(loadField(this.store, blendZoom, bb.mx0 * bs - pad, bb.my0 * bs - pad, bb.mx1 * bs + pad, bb.my1 * bs + pad));
    }
    Promise.all(jobs).then(([atlas, field, field11]) => {
      if (tk !== this.token || this.layers[name] !== L) { atlas.tex.dispose(); return; }
      L.loading = false;
      const idle = L.geos.find(g => g.geo !== L.mesh.geometry) || L.geos[0];
      L.pending = { grid: idle, atlas, field, field11: field11 || null, aA, aX, theta, row: 0 };
    }).catch((e) => {
      if (tk !== this.token || this.layers[name] !== L) return;
      L.loading = false;
      console.warn('[realground] ' + name + ' load failed:', e && e.message);
      this.onFail?.();
    });
  }

  fillSlice(name, budgetMs) {
    const L = this.layers[name];
    const P = L.pending;
    if (!P) return;
    const { rows, cols, nz, nx, heights } = P.grid;
    const pos = P.grid.geo.attributes.position.array;
    const uv = P.grid.geo.attributes.uv.array;
    const A = P.atlas;
    const uw = 1 / (A.mx1 - A.mx0), vh = 1 / (A.my1 - A.my0);
    let slice = clamp(Math.round(budgetMs / this.rowCost), 1, 70);
    const end = Math.min(nz, P.row + slice);
    const t0 = performance.now();
    for (let iz = P.row; iz < end; iz++) {
      const along = P.aA - rows[iz];
      const theta = this.route.bearingAt(along);
      for (let ix = 0; ix < nx; ix++) {
        const k = iz * nx + ix;
        const x = P.aX + cols[ix];
        const ll = worldToLonLat(this.route, x, along, theta);
        const mx = mercX(ll.lon, A.z), my = mercY(ll.lat, A.z);
        let h = P.field.sample(ll.lon, ll.lat);
        if (name !== 'outer') {
          const d = Math.hypot(cols[ix], rows[iz]);
          if (name === 'near') {
            const w = smoothstep(800, 1050, d);
            if (w > 0) h = lerp(h, P.field11.sample(ll.lon, ll.lat) + liftInner(d), w);
            h += liftInner(d) + liftNear(d);
          } else {
            const w = smoothstep(2600, 3900, d);
            if (w > 0) h = lerp(h, P.field11.sample(ll.lon, ll.lat), w);
            h += liftInner(d);
          }
        }
        if (h < -120) h = -120;
        heights[k] = h;
        pos[k * 3 + 1] = h;
        uv[k * 2] = (mx - A.mx0) * uw;
        uv[k * 2 + 1] = (my - A.my0) * vh;
      }
    }
    this.rowCost = lerp(this.rowCost, (performance.now() - t0) / Math.max(1, end - P.row), 0.25);
    P.row = end;
    P.grid.geo.attributes.position.needsUpdate = true;
    P.grid.geo.attributes.uv.needsUpdate = true;
    if (P.row >= nz) {
      finishGrid(P.grid.geo, heights, rows, cols, nz, nx);
      const oldAtlas = L.atlas;
      L.mesh.geometry = P.grid.geo;
      if (!L.material.map) L.material.needsUpdate = true;
      L.material.map = A.tex;
      L.atlas = A;
      L.field = P.field;
      L.field11 = P.field11;
      L.anchor = { along: P.aA, x: P.aX };
      L.pending = null;
      L.ready = true;
      L.mesh.visible = true;
      if (oldAtlas) oldAtlas.tex.dispose();
      if (name === 'inner') this.innerAnchor = L.anchor;
    }
  }

  update(o) {
    if (!this.route || !this.layers) return;
    const ts = o.timeScale;
    // above ~30x the aircraft outruns patch reload latency: one wide coarse
    // layer stays ahead of it instead of fine patches stranding behind
    const fast = ts >= 30;
    if (fast !== this.fast) { this.fast = fast; this.buildLayers(); }
    const iStep = Math.max(1400, ts * 12);
    const oStep = this.fast ? 40000 : Math.max(6000, ts * 40);
    const nStep = Math.max(300, ts * 4);
    const iA = Math.round((o.progress + 1500) / iStep) * iStep;
    const iX = Math.round(o.offset / iStep) * iStep;
    const oA = Math.round((o.progress + (this.fast ? 30000 : 6000)) / oStep) * oStep;
    const oX = Math.round(o.offset / oStep) * oStep;
    const nA = Math.round((o.progress + 500) / nStep) * nStep;
    const nX = Math.round(o.offset / nStep) * nStep;
    this.nearActive = !this.fast && o.alt < 2600 && ts < 60;
    const plan = [['inner', [iA, iX], 3.0], ['outer', [oA, oX], this.fast ? 3.0 : 2.0], ['near', [nA, nX], 3.0]];
    for (const [name, want, budget] of plan) {
      const L = this.layers[name];
      const active = this.fast ? name === 'outer' : (name !== 'near' || this.nearActive);
      if (active) {
        if (!L.ready && !L.loading && !L.pending) this.startLoad(name, want[0], want[1], ts);
        else if (L.ready && !L.pending && !L.loading && (want[0] !== L.anchor.along || want[1] !== L.anchor.x)) {
          this.startLoad(name, want[0], want[1], ts);
        }
      }
      if (L.pending) this.fillSlice(name, budget);
      L.mesh.position.set(L.anchor.x, 0, -(L.anchor.along - o.progress));
      if (name === 'near') L.mesh.visible = this.nearActive && L.ready;
    }
    for (const c of this.cities) {
      const d = c.along - o.progress;
      c.mesh.visible = this.ready && Math.abs(d) < 26000;
      c.mesh.position.set(c.x - o.offset, (this.heightAt(c.x, c.along) ?? 0) + 0.4, -d);
    }
    this.cityMats[0].emissiveIntensity = o.night * 1.35;
  }

  heightAt(x, along) {
    if (!this.layers) return null;
    const theta = this.route.bearingAt(along);
    const ll = worldToLonLat(this.route, x, along, theta);
    if (this.fast) {
      const O = this.layers.outer;
      return O.ready ? O.field.sample(ll.lon, ll.lat) : null;
    }
    if (!this.layers.inner.ready) return null;
    const N = this.layers.near;
    if (N.ready && Math.hypot(x - N.anchor.x, along - N.anchor.along) < 900) {
      const d = Math.hypot(x - N.anchor.x, along - N.anchor.along);
      return N.field.sample(ll.lon, ll.lat) + liftInner(d) + liftNear(d);
    }
    const L = this.layers.inner;
    const d = Math.hypot(x - L.anchor.x, along - L.anchor.along);
    if (d < 3600) return L.field.sample(ll.lon, ll.lat) + liftInner(d);
    const O = this.layers.outer;
    return O.ready ? O.field.sample(ll.lon, ll.lat) : L.field.sample(ll.lon, ll.lat);
  }

  greenAt(x, along) {
    if (this.fast) return false;
    const theta = this.route.bearingAt(along);
    const ll = worldToLonLat(this.route, x, along, theta);
    const N = this.layers?.near;
    if (N && N.ready && N.atlas && Math.hypot(x - N.anchor.x, along - N.anchor.along) < 900) return this.greenIn(N.atlas, ll);
    const L = this.layers?.inner;
    if (!L || !L.ready || !L.atlas) return false;
    return this.greenIn(L.atlas, ll);
  }

  greenIn(A, ll) {
    const mx = mercX(ll.lon, A.z), my = mercY(ll.lat, A.z);
    const px = (mx - A.mx0) / (A.mx1 - A.mx0) * A.canvas.width;
    const py = (my - A.my0) / (A.my1 - A.my0) * A.canvas.height;
    if (px < 0 || py < 0 || px >= A.canvas.width || py >= A.canvas.height) return false;
    scratchCtx.drawImage(A.canvas, px | 0, py | 0, 1, 1, 0, 0, 1, 1);
    const d = scratchCtx.getImageData(0, 0, 1, 1).data;
    return d[1] > d[0] * 1.12 && d[1] > d[2] * 1.1 && d[1] > 40;
  }

  dispose() {
    this.token++;
    for (const c of this.cities) { this.scene.remove(c.mesh); c.mesh.geometry.dispose(); }
    this.cities = [];
    if (this.layers) for (const L of Object.values(this.layers)) {
      this.scene.remove(L.mesh);
      L.geos.forEach(g => g.geo.dispose());
      if (L.atlas) L.atlas.tex.dispose();
      L.material.dispose();
    }
    this.layers = null;
  }
}