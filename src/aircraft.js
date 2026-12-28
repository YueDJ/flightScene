import * as THREE from 'three';

function glowTexture() {
  const c = document.createElement('canvas'); c.width = 64; c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.3, 'rgba(255,255,255,0.5)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  return new THREE.CanvasTexture(c);
}

export const LIVERIES = [
  { id: 'classic', name: '经典红', accent: 0xc8372d, secondary: 0x2b3644 },
  { id: 'voyager', name: '远航蓝', accent: 0x2563eb, secondary: 0x0f172a },
  { id: 'forest', name: '森林绿', accent: 0x1f8a4c, secondary: 0x14532d },
];

const hex = n => '#' + n.toString(16).padStart(6, '0');

/* ---------- lofted surfaces ---------- */
function loft(sections, { closed = true, capStart = 0, capEnd = 0, uvMode = 'ring' } = {}) {
  const S = sections.length, N = sections[0].length;
  const capCount = (capStart ? 1 : 0) + (capEnd ? 1 : 0);
  const pos = new Float32Array((S * N + capCount) * 3);
  const uv = new Float32Array((S * N + capCount) * 2);
  let k = 0;
  for (let s = 0; s < S; s++) for (let i = 0; i < N; i++) {
    const p = sections[s][i];
    pos[k * 3] = p[0]; pos[k * 3 + 1] = p[1]; pos[k * 3 + 2] = p[2];
    uv[k * 2] = s / (S - 1);
    uv[k * 2 + 1] = closed ? i / N : i / (N - 1);
    k++;
  }
  const idx = [];
  const iMax = closed ? N : N - 1;
  for (let s = 0; s < S - 1; s++) for (let i = 0; i < iMax; i++) {
    const a = s * N + i, b = s * N + (i + 1) % N, c = (s + 1) * N + i, d = (s + 1) * N + (i + 1) % N;
    idx.push(a, b, c, b, d, c);
  }
  const center = (s, sign) => {
    const ring = sections[s];
    let cx = 0, cy = 0, cz = 0;
    for (const p of ring) { cx += p[0]; cy += p[1]; cz += p[2]; }
    cx /= N; cy /= N; cz /= N;
    const ci = k;
    pos[k * 3] = cx; pos[k * 3 + 1] = cy; pos[k * 3 + 2] = cz;
    uv[k * 2] = s / (S - 1); uv[k * 2 + 1] = 0.5;
    k++;
    for (let i = 0; i < iMax; i++) {
      const a = s * N + i, b = s * N + (i + 1) % N;
      if (sign > 0) idx.push(ci, a, b); else idx.push(ci, b, a);
    }
  };
  if (capStart) center(0, capStart);
  if (capEnd) center(S - 1, capEnd);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return geo;
}

function superRing(w, belly, roof, n = 2.8, N = 20) {
  const cy = (belly + roof) / 2, h = (roof - belly) / 2;
  const pts = [];
  for (let i = 0; i < N; i++) {
    const t = i / N * Math.PI * 2;
    const c = Math.cos(t), s = Math.sin(t);
    pts.push([
      w * Math.sign(c) * Math.pow(Math.abs(c), 2 / n),
      cy + h * Math.sign(s) * Math.pow(Math.abs(s), 2 / n),
    ]);
  }
  return pts;
}

function naca(m, p, t, x) {
  const yt = 5 * t * (0.2969 * Math.sqrt(x) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1015 * x ** 4);
  const yc = x < p ? m / (p * p) * (2 * p * x - x * x) : m / ((1 - p) ** 2) * ((1 - 2 * p) + 2 * p * x - x * x);
  return [yc, yt];
}

/* ---------- livery canvases ---------- */
function flipV(geo) {
  const uv = geo.attributes.uv;
  for (let i = 1; i < uv.array.length; i += 2) uv.array[i] = 1 - uv.array[i];
  uv.needsUpdate = true;
}
function makeCanvases() {
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  return { fus: mk(1024, 512), wing: mk(1024, 256), wingL: mk(1024, 256), stab: mk(512, 128), fin: mk(512, 512) };
}

function paintLivery(cv, accent, secondary) {
  const A = hex(accent), B = hex(secondary);
  // fuselage: x = around circumference, y = nose->tail
  {
    const g = cv.fus.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 1024, 0);
    grad.addColorStop(0, '#e8eaec'); grad.addColorStop(0.25, '#f7f8f9');
    grad.addColorStop(0.5, '#e8eaec'); grad.addColorStop(0.75, '#c9ccd0');
    grad.addColorStop(1, '#e8eaec');
    g.fillStyle = grad; g.fillRect(0, 0, 1024, 512);
    for (const side of [0, 512, 1024]) {
      g.strokeStyle = A; g.lineWidth = 30; g.lineCap = 'round';
      g.beginPath(); g.moveTo(side - 24, 96);
      g.bezierCurveTo(side - 52, 220, side - 40, 330, side - 14, 470);
      g.stroke();
      g.strokeStyle = B; g.lineWidth = 7;
      g.beginPath(); g.moveTo(side + 6, 100);
      g.bezierCurveTo(side - 22, 224, side - 10, 334, side + 16, 468);
      g.stroke();
      g.save();
      g.translate(side + 66, 250); g.rotate(Math.PI / 2);
      g.fillStyle = B; g.font = 'bold 46px "Arial Narrow", Arial, sans-serif';
      g.textAlign = 'center'; g.fillText('B-10FW', 0, 0);
      g.restore();
    }
    g.fillStyle = A; g.fillRect(0, 16, 1024, 16);
    g.strokeStyle = 'rgba(40,44,50,0.13)'; g.lineWidth = 1.5;
    for (const v of [0.1, 0.19, 0.28, 0.37, 0.46, 0.56, 0.65, 0.74, 0.83, 0.92]) {
      g.beginPath(); g.moveTo(0, v * 512); g.lineTo(1024, v * 512); g.stroke();
    }
    const grime = g.createLinearGradient(0, 0, 0, 90);
    grime.addColorStop(0, 'rgba(60,55,50,0.20)'); grime.addColorStop(1, 'rgba(60,55,50,0)');
    g.fillStyle = grime; g.fillRect(0, 32, 1024, 58);
  }
  // wing: x = root->tip, y = LE->TE. Left wing mirrors the registration so it reads correctly from above.
  const paintWing = (g, mirror) => {
    const grad = g.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0, '#f8f9fa'); grad.addColorStop(0.5, '#eef0f2'); grad.addColorStop(1, '#dfe2e5');
    g.fillStyle = grad; g.fillRect(0, 0, 1024, 256);
    g.fillStyle = A; g.fillRect(880, 0, 144, 256);
    g.fillStyle = B; g.fillRect(836, 0, 22, 256);
    g.strokeStyle = 'rgba(35,40,46,0.35)'; g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(50, 186); g.lineTo(830, 186); g.stroke();
    g.strokeStyle = 'rgba(35,40,46,0.08)'; g.lineWidth = 1.5;
    for (let x = 96; x < 880; x += 96) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, 256); g.stroke(); }
    g.save();
    g.translate(430, 100); if (mirror) g.scale(-1, 1);
    g.fillStyle = B; g.font = 'bold 92px "Arial Narrow", Arial, sans-serif';
    g.textAlign = 'center'; g.fillText('B-10FW', 0, 0);
    g.restore();
  };
  paintWing(cv.wing.getContext('2d'), false);
  paintWing(cv.wingL.getContext('2d'), true);
  {
    const g = cv.stab.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, 128);
    grad.addColorStop(0, '#f8f9fa'); grad.addColorStop(1, '#e2e5e8');
    g.fillStyle = grad; g.fillRect(0, 0, 512, 128);
    g.fillStyle = A; g.fillRect(452, 0, 60, 128);
    g.strokeStyle = 'rgba(35,40,46,0.3)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(20, 92); g.lineTo(440, 92); g.stroke();
  }
  // fin: x = LE->TE, y = base->top
  {
    const g = cv.fin.getContext('2d');
    g.fillStyle = '#f4f5f6'; g.fillRect(0, 0, 512, 512);
    g.strokeStyle = A; g.lineWidth = 110; g.lineCap = 'round';
    g.beginPath(); g.moveTo(40, 560); g.bezierCurveTo(180, 330, 300, 180, 470, 90); g.stroke();
    g.strokeStyle = B; g.lineWidth = 16;
    g.beginPath(); g.moveTo(120, 560); g.bezierCurveTo(250, 340, 360, 210, 500, 140); g.stroke();
    g.strokeStyle = 'rgba(35,40,46,0.3)'; g.lineWidth = 2.5;
    g.beginPath(); g.moveTo(330, 0); g.lineTo(330, 512); g.stroke();
    g.fillStyle = B; g.font = 'bold 40px "Arial Narrow", Arial, sans-serif';
    g.fillText('172', 60, 470);
  }
}

export class Aircraft {
  constructor() {
    this.group = new THREE.Group();
    this.time = 0;
    this.cv = makeCanvases();
    paintLivery(this.cv, LIVERIES[0].accent, LIVERIES[0].secondary);
    const mkTex = c => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = 4;
      return t;
    };
    this.fusTex = mkTex(this.cv.fus);
    this.wingTex = mkTex(this.cv.wing);
    this.wingLTex = mkTex(this.cv.wingL);
    this.stabTex = mkTex(this.cv.stab);
    this.finTex = mkTex(this.cv.fin);

    const paint = map => new THREE.MeshPhysicalMaterial({
      map, roughness: 0.42, metalness: 0.05, clearcoat: 0.35, clearcoatRoughness: 0.32, envMapIntensity: 0.85,
    });
    const body = paint(this.fusTex);
    const wingMat = paint(this.wingTex);
    const wingLMat = paint(this.wingLTex);
    const stabMat = paint(this.stabTex);
    const finMat = paint(this.finTex);
    this.accentMat = new THREE.MeshPhysicalMaterial({ color: LIVERIES[0].accent, roughness: 0.28, metalness: 0.1, clearcoat: 0.8 });
    this.secMat = new THREE.MeshStandardMaterial({ color: LIVERIES[0].secondary, roughness: 0.4, metalness: 0.2 });
    this.glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x2b3d49, roughness: 0.06, metalness: 0, transparent: true, opacity: 0.45,
      envMapIntensity: 2.4, clearcoat: 1, clearcoatRoughness: 0.05,
      emissive: 0xffc98a, emissiveIntensity: 0, side: THREE.DoubleSide,
    });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2e3238, roughness: 0.55, metalness: 0.3 });
    const tire = new THREE.MeshStandardMaterial({ color: 0x17181a, roughness: 0.92 });
    const interior = new THREE.MeshStandardMaterial({ color: 0x3a3f45, roughness: 0.85 });

    const add = (geo, mat, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      this.group.add(m);
      return m;
    };

    /* fuselage: lofted superellipse stations, nose -> tail */
    const ST = [
      [-4.00, 0.30, 0.10, 0.72], [-3.60, 0.44, -0.05, 0.86], [-3.05, 0.50, -0.30, 0.98],
      [-2.60, 0.54, -0.42, 1.18], [-2.05, 0.55, -0.45, 1.34], [-1.20, 0.55, -0.45, 1.36],
      [-0.30, 0.54, -0.42, 1.30], [0.55, 0.44, -0.30, 1.05], [1.50, 0.32, -0.16, 0.86],
      [2.50, 0.22, -0.02, 0.72], [3.40, 0.14, 0.12, 0.62], [4.10, 0.06, 0.30, 0.52],
    ];
    const fusSections = ST.map(([z, w, b, r]) => superRing(w, b, r).map(([x, y]) => [x, y, z]));
    add(loft(fusSections, { capStart: -1, capEnd: 1 }), body);

    /* canopy glass: top arc of the cabin stations, slightly proud of the skin */
    const canopySections = ST.slice(3, 7).map(([z, w, b, r]) => {
      const cy = (b + r) / 2;
      return superRing(w, b, r).filter(([, y]) => y > cy + 0.1).map(([x, y]) => [x * 1.035, cy + (y - cy) * 1.045, z]);
    });
    const canopy = add(loft(canopySections, { closed: false }), this.glassMat);
    canopy.castShadow = false;
    // side + rear windows
    const win = (w, h, x, y, z, ry = 0, rx = 0) => {
      const m = add(new THREE.PlaneGeometry(w, h), this.glassMat, x, y, z);
      m.rotation.set(rx, ry, 0);
      m.castShadow = false;
      return m;
    };
    win(1.5, 0.5, 0.565, 1.0, -1.15, Math.PI / 2);
    win(1.5, 0.5, -0.565, 1.0, -1.15, -Math.PI / 2);
    win(0.75, 0.42, 0.5, 0.98, 0.1, Math.PI / 2);
    win(0.75, 0.42, -0.5, 0.98, 0.1, -Math.PI / 2);
    win(0.86, 0.4, 0, 1.02, 0.62, 0, 0.5);
    // cabin silhouettes read through the glass (no instrument detail)
    const floor = add(new THREE.BoxGeometry(1.0, 0.06, 2.3), interior, 0, 0.42, -1.2);
    floor.castShadow = false;
    for (const s of [1, -1]) {
      const seat = add(new THREE.BoxGeometry(0.42, 0.5, 0.44), interior, s * 0.26, 0.72, -1.42);
      const back = add(new THREE.BoxGeometry(0.42, 0.52, 0.1), interior, s * 0.26, 0.98, -1.16);
      seat.castShadow = false; back.castShadow = false;
    }
    const panel = add(new THREE.BoxGeometry(0.92, 0.34, 0.3), interior, 0, 0.86, -2.32);
    panel.castShadow = false;

    /* wing: NACA 2412 loft with taper, dihedral and rounded tips */
    const WST = [
      [0.52, 1.52], [1.30, 1.50], [2.10, 1.46], [2.90, 1.40], [3.60, 1.32],
      [4.30, 1.20], [4.90, 1.02], [5.30, 0.62], [5.50, 0.18],
    ];
    for (const s of [1, -1]) {
      const fixed = WST.map(([x, chord]) => {
        const pts = [];
        const N = 22, half = N / 2;
        const y0 = 1.40 + (x - 0.52) * 0.03;
        for (let i = 0; i < half; i++) {
          const c = i / (half - 1);
          const [yc, yt] = naca(0.02, 0.4, 0.12, c);
          pts.push([s * x, y0 + (yc + yt) * chord, -1.28 + c * chord]);
        }
        for (let i = half - 1; i >= 0; i--) {
          const c = i / (half - 1);
          const [yc, yt] = naca(0.02, 0.4, 0.12, c);
          pts.push([s * x, y0 + (yc - yt) * chord, -1.28 + c * chord]);
        }
        if (s < 0) pts.reverse(); // keep outward winding after mirroring
        return pts;
      });
      const wm = add(loft(fixed, { capEnd: 1 }), s > 0 ? wingMat : wingLMat);
      if (s < 0) flipV(wm.geometry);
    }
    // struts + jury struts
    const strut = (a, b, r, mat) => {
      const dir = b.clone().sub(a);
      const len = dir.length();
      const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r * 0.8, len, 8), mat);
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      this.group.add(m);
      return m;
    };
    for (const s of [1, -1]) {
      strut(new THREE.Vector3(s * 0.5, -0.08, -1.05), new THREE.Vector3(s * 2.9, 1.34, -0.62), 0.038, body);
      strut(new THREE.Vector3(s * 1.45, 0.6, -0.85), new THREE.Vector3(s * 1.72, 0.72, -0.8), 0.02, dark);
    }
    // pitot
    const pitot = add(new THREE.CylinderGeometry(0.012, 0.012, 0.3, 6), dark, -1.15, 1.3, -1.42);
    pitot.rotation.x = Math.PI / 2;

    /* horizontal stabilizer */
    for (const s of [1, -1]) {
      const sections = [[0.16, 0.98], [0.7, 0.94], [1.25, 0.86], [1.7, 0.62], [1.85, 0.2]].map(([x, chord]) => {
        const pts = [];
        const N = 18, half = N / 2;
        for (let i = 0; i < half; i++) {
          const c = i / (half - 1);
          const [, yt] = naca(0, 0.4, 0.09, c);
          pts.push([s * x, 0.66 + yt * chord, 3.3 + c * chord]);
        }
        for (let i = half - 1; i >= 0; i--) {
          const c = i / (half - 1);
          const [, yt] = naca(0, 0.4, 0.09, c);
          pts.push([s * x, 0.66 - yt * chord, 3.3 + c * chord]);
        }
        if (s < 0) pts.reverse();
        return pts;
      });
      const sm = add(loft(sections, { capEnd: 1 }), stabMat);
      if (s < 0) flipV(sm.geometry);
    }

    /* vertical fin: swept loft */
    const FST = [[0.55, 1.62, 2.42], [1.0, 1.5, 2.62], [1.5, 1.32, 2.86], [2.0, 1.1, 3.1], [2.35, 0.92, 3.3], [2.5, 0.7, 3.45]];
    const finSections = FST.map(([y, chord, le]) => {
      const pts = [];
      const N = 18, half = N / 2;
      for (let i = half - 1; i >= 0; i--) {
        const c = i / (half - 1);
        const [, yt] = naca(0, 0.4, 0.09, c);
        pts.push([yt * chord, y, le + c * chord]);
      }
      for (let i = 0; i < half; i++) {
        const c = i / (half - 1);
        const [, yt] = naca(0, 0.4, 0.09, c);
        pts.push([-yt * chord, y, le + c * chord]);
      }
      return pts;
    });
    add(loft(finSections, { capEnd: 1 }), finMat);
    // antenna wire + mast
    const mast = add(new THREE.CylinderGeometry(0.012, 0.016, 0.24, 6), dark, 0, 1.46, -0.55);
    const wireGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 1.58, -0.55), new THREE.Vector3(0, 2.42, 3.3)]);
    this.group.add(new THREE.Line(wireGeo, new THREE.LineBasicMaterial({ color: 0x22262b })));
    // exhaust stubs
    for (const s of [1, -1]) {
      const ex = add(new THREE.CylinderGeometry(0.035, 0.045, 0.22, 8), dark, s * 0.2, -0.06, -3.15);
      ex.rotation.z = s * 0.5; ex.rotation.x = 0.35;
    }

    /* propeller: spinner + twisted blades */
    const spinProfile = [[0.001, 0], [0.1, 0.05], [0.155, 0.16], [0.17, 0.28], [0.14, 0.38], [0.001, 0.44]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    const spinGeo = new THREE.LatheGeometry(spinProfile, 20);
    spinGeo.rotateX(-Math.PI / 2);
    add(spinGeo, this.accentMat, 0, 0.42, -4.02);
    this.prop = new THREE.Group();
    this.prop.position.set(0, 0.42, -4.32);
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x24282d, roughness: 0.45, metalness: 0.35, transparent: true, opacity: 0.75 });
    const bladeSections = [[0.1, 0.17, 26], [0.5, 0.14, 17], [0.92, 0.1, 9], [1.0, 0.05, 6]].map(([y, chord, tw]) => {
      const a = tw * Math.PI / 180;
      const pts = [];
      for (let i = 7; i >= 0; i--) {
        const t = i / 8 * Math.PI * 2;
        const cx = Math.cos(t) * chord / 2, cz = Math.sin(t) * 0.014;
        pts.push([cx * Math.cos(a) - cz * Math.sin(a), y, cx * Math.sin(a) + cz * Math.cos(a)]);
      }
      return pts;
    });
    const bladeGeo = loft(bladeSections, { capEnd: 1 });
    const b1 = new THREE.Mesh(bladeGeo, bladeMat);
    const b2 = new THREE.Mesh(bladeGeo, bladeMat);
    b2.rotation.z = Math.PI;
    this.prop.add(b1, b2);
    this.propDisc = new THREE.Mesh(
      new THREE.CircleGeometry(1.02, 32),
      new THREE.MeshBasicMaterial({ color: 0xaebac4, transparent: true, opacity: 0.16, side: THREE.DoubleSide, depthWrite: false })
    );
    this.prop.add(this.propDisc);
    this.group.add(this.prop);

    /* fixed gear with wheel pants */
    const pantProfile = [[0.001, -0.5], [0.14, -0.34], [0.18, -0.05], [0.16, 0.22], [0.09, 0.42], [0.001, 0.5]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    const pantGeo = new THREE.LatheGeometry(pantProfile, 16);
    pantGeo.rotateX(Math.PI / 2);
    strut(new THREE.Vector3(0, 0.02, -2.85), new THREE.Vector3(0, -0.6, -2.85), 0.035, dark);
    const np = add(pantGeo, body, 0, -0.64, -2.85); np.scale.set(0.95, 1.05, 1.0);
    const nw = add(new THREE.CylinderGeometry(0.13, 0.13, 0.09, 12), tire, 0, -0.8, -2.85);
    nw.rotation.z = Math.PI / 2;
    for (const s of [1, -1]) {
      strut(new THREE.Vector3(s * 0.42, -0.26, -0.55), new THREE.Vector3(s * 1.12, -0.6, -0.55), 0.05, dark);
      const mp = add(pantGeo, body, s * 1.14, -0.64, -0.55); mp.scale.set(1.05, 1.15, 1.1);
      const mw = add(new THREE.CylinderGeometry(0.15, 0.15, 0.1, 12), tire, s * 1.14, -0.82, -0.55);
      mw.rotation.z = Math.PI / 2;
    }

    /* navigation / beacon / strobe lights */
    const glowTex = glowTexture();
    this.lights = [];
    const mkLight = (color, x, y, z, mode) => {
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.045, 8, 6), new THREE.MeshBasicMaterial({ color }));
      bulb.position.set(x, y, z);
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      spr.scale.set(mode === 'nav' ? 0.5 : 0.7, mode === 'nav' ? 0.5 : 0.7, 1);
      spr.position.set(x, y, z);
      this.group.add(bulb, spr);
      this.lights.push({ spr, bulb, mode, phase: Math.random() * 2 });
    };
    mkLight(0xff3b30, -5.52, 1.56, -0.6, 'nav');
    mkLight(0x34e07a, 5.52, 1.56, -0.6, 'nav');
    mkLight(0xffffff, 0, 0.66, 4.32, 'strobe');
    mkLight(0xff3b30, 0, -0.46, 0.2, 'beacon');

    /* tail-mounted camera */
    this.mount = new THREE.Object3D();
    this.mount.position.set(0, 8.5, 22.0);
    this.group.add(this.mount);
    const fairing = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.06, 12.0, 8), dark);
    fairing.position.set(0, 4.25, 8.65);
    fairing.rotation.x = 1.094;
    this.fairing = fairing;
    this.group.add(fairing);
    // 近裁剪面取 8m: 0.3m 会让千米外深度精度不足, 导致水面/远地形 z-fighting 闪烁
    // 相机独立挂在场景根上 (由 main.js 每帧按机身位置 + 稳定姿态摆放), 不继承机体滚转/颠簸
    this.camera = new THREE.PerspectiveCamera(66, 16 / 9, 8, 52000);
    this.viewPitch = 22;
    this.baseFov = 66;

    this.group.traverse(o => { if (o.isMesh) o.castShadow = true; });
    this.propDisc.castShadow = false;
    for (const b of this.prop.children) if (b.isMesh && b !== this.propDisc) b.castShadow = false;
    this.group.traverse(o => { if (o.isMesh && o.material === this.glassMat) o.castShadow = false; });
    for (const m of [floor, panel]) m.castShadow = false;
  }

  setLivery(l) {
    this.accentMat.color.setHex(l.accent);
    this.secMat.color.setHex(l.secondary);
    paintLivery(this.cv, l.accent, l.secondary);
    this.fusTex.needsUpdate = true;
    this.wingTex.needsUpdate = true;
    this.wingLTex.needsUpdate = true;
    this.stabTex.needsUpdate = true;
    this.finTex.needsUpdate = true;
  }

  setView(pitchDeg, fov, aspect) {
    this.viewPitch = pitchDeg; this.baseFov = fov;
    this.applyAspect(aspect);
    this.camera.rotation.set(-pitchDeg * Math.PI / 180, 0, 0);
  }

  applyAspect(aspect) {
    const minHalf = Math.tan(48 * Math.PI / 180);
    const neededV = 2 * Math.atan(minHalf / Math.max(aspect, 0.4)) * 180 / Math.PI;
    this.camera.fov = Math.min(88, Math.max(this.baseFov, neededV));
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    // narrow viewports cannot widen past 88 deg vFOV: pull the tail camera back
    // instead so the full wingspan stays in frame on portrait screens
    const k = Math.min(2, Math.max(1, 0.95 / Math.max(aspect, 0.3)));
    this.mount.position.set(0, 8.5 * k, 22.0 * k);
    const fy = 8.5 * k, fz = 22.0 * k;
    const len = Math.hypot(fy - 1.5, fz - 3.32);
    this.fairing.scale.y = len / 12;
    this.fairing.position.set(0, (1.5 + fy) / 2, (3.32 + fz) / 2);
    this.fairing.rotation.x = Math.atan2(fz - 3.32, fy - 1.5);
  }

  update(dt, rpmFactor, night = 0) {
    this.time += dt;
    this.prop.rotation.z -= dt * 180 * rpmFactor;
    this.propDisc.material.opacity = 0.07 + 0.08 * rpmFactor;
    this.glassMat.emissiveIntensity = night * 0.5;
    const t = this.time;
    for (const L of this.lights) {
      let on = 1;
      if (L.mode === 'beacon') on = (Math.sin(t * 7) > 0.55) ? 1 : 0.05;
      else if (L.mode === 'strobe') {
        const c = (t + L.phase) % 1.6;
        on = (c < 0.06 || (c > 0.14 && c < 0.2)) ? 1 : 0.04;
      }
      L.spr.material.opacity = on * 0.9;
      const base = L.mode === 'nav' ? 1 : on;
      L.bulb.material.color.copy(L.spr.material.color).multiplyScalar(0.3 + base * 0.7);
    }
  }
}