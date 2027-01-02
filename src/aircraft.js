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

function discTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 256;
  const g = c.getContext('2d');
  g.translate(128, 128);
  for (let i = 0; i < 90; i++) {
    const a = i / 90 * Math.PI * 2 + (i % 3) * 0.02;
    const r0 = 30 + (i % 5) * 2, r1 = 122 - (i % 4) * 1.5;
    const al = 0.05 + 0.09 * ((i * 7) % 5) / 4;
    const grad = g.createLinearGradient(Math.cos(a) * r0, Math.sin(a) * r0, Math.cos(a) * r1, Math.sin(a) * r1);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.35, `rgba(235,240,245,${al})`);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    g.strokeStyle = grad; g.lineWidth = 1.6 + (i % 3) * 0.6;
    g.beginPath(); g.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    g.lineTo(Math.cos(a) * r1, Math.sin(a) * r1); g.stroke();
  }
  const ring = g.createRadialGradient(0, 0, 92, 0, 0, 126);
  ring.addColorStop(0, 'rgba(220,228,236,0)');
  ring.addColorStop(0.7, 'rgba(220,228,236,0.10)');
  ring.addColorStop(1, 'rgba(220,228,236,0)');
  g.fillStyle = ring; g.beginPath(); g.arc(0, 0, 126, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export const LIVERIES = [
  { id: 'classic', name: '经典红', accent: 0xc8372d, secondary: 0x2b3644 },
  { id: 'voyager', name: '远航蓝', accent: 0x2563eb, secondary: 0x0f172a },
  { id: 'forest', name: '森林绿', accent: 0x1f8a4c, secondary: 0x14532d },
];

const hex = n => '#' + n.toString(16).padStart(6, '0');
const ZN = -4.15, ZT = 4.20;

/* ---------- geometry helpers ---------- */
function loft(sections, { closed = true, capStart = 0, capEnd = 0, uvFn = null } = {}) {
  const S = sections.length, N = sections[0].length;
  const capCount = (capStart ? 1 : 0) + (capEnd ? 1 : 0);
  const pos = new Float32Array((S * N + capCount) * 3);
  const uv = new Float32Array((S * N + capCount) * 2);
  let k = 0;
  const uvs = (s, i, p) => uvFn ? uvFn(s, i, p) : [s / (S - 1), closed ? i / N : i / (N - 1)];
  for (let s = 0; s < S; s++) for (let i = 0; i < N; i++) {
    const p = sections[s][i];
    pos[k * 3] = p[0]; pos[k * 3 + 1] = p[1]; pos[k * 3 + 2] = p[2];
    const t = uvs(s, i, p);
    uv[k * 2] = t[0]; uv[k * 2 + 1] = t[1];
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
    const t = uvFn ? uvFn(s, 0, ring[0]) : [s / (S - 1), 0.5];
    uv[k * 2] = t[0]; uv[k * 2 + 1] = t[1];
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

function superRing(w, belly, roof, n = 2.8, N = 28) {
  const cy = (belly + roof) / 2, h = (roof - belly) / 2;
  const pts = [];
  for (let i = 0; i < N; i++) {
    // start at bottom center so the UV seam runs along the belly
    const a = -Math.PI / 2 + i / N * Math.PI * 2;
    const c = Math.cos(a), s = Math.sin(a);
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

/* fuselage key stations (z, halfWidth, belly, roof) sampled with Catmull-Rom */
const KF = [
  [-4.00, 0.27, 0.06, 0.74], [-3.70, 0.39, -0.10, 0.88], [-3.25, 0.49, -0.32, 1.01],
  [-2.75, 0.545, -0.42, 1.17], [-2.30, 0.56, -0.45, 1.32], [-1.80, 0.565, -0.45, 1.36],
  [-1.20, 0.56, -0.45, 1.355], [-0.30, 0.535, -0.42, 1.29], [0.55, 0.44, -0.30, 1.06],
  [1.30, 0.35, -0.18, 0.91], [2.20, 0.25, -0.04, 0.77], [3.10, 0.16, 0.10, 0.65],
  [3.90, 0.09, 0.24, 0.55], [4.15, 0.035, 0.33, 0.50],
];
function sampleKF() {
  const out = [];
  const cr = (a, b, c, d, t) => {
    const t2 = t * t, t3 = t2 * t;
    return 0.5 * ((2 * b) + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
  };
  for (let i = 0; i < KF.length - 1; i++) {
    const p0 = KF[Math.max(0, i - 1)], p1 = KF[i], p2 = KF[i + 1], p3 = KF[Math.min(KF.length - 1, i + 2)];
    for (let k = 0; k < 3; k++) {
      const t = k / 3;
      out.push([0, 1, 2, 3].map(j => cr(p0[j], p1[j], p2[j], p3[j], t)));
    }
  }
  out.push(KF[KF.length - 1].slice());
  return out;
}
const FUS = sampleKF();
function fusAt(z) {
  let i = 0;
  while (i < FUS.length - 2 && FUS[i + 1][0] < z) i++;
  const a = FUS[i], b = FUS[i + 1];
  const t = Math.min(1, Math.max(0, (z - a[0]) / Math.max(1e-5, b[0] - a[0])));
  return { w: a[1] + (b[1] - a[1]) * t, b: a[2] + (b[2] - a[2]) * t, r: a[3] + (b[3] - a[3]) * t };
}
function skinPoint(z, v, sc = 1) {
  const s = fusAt(z);
  const cy = (s.b + s.r) / 2, h = (s.r - s.b) / 2, n = 2.8;
  const a = -Math.PI / 2 + v * Math.PI * 2;
  const c = Math.cos(a), sn = Math.sin(a);
  const x = s.w * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
  const y = cy + h * Math.sign(sn) * Math.pow(Math.abs(sn), 2 / n);
  return [x * sc, cy + (y - cy) * sc, z];
}

/* ---------- livery canvases ---------- */
function makeCanvases() {
  const mk = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  return { fus: mk(2048, 1024), wing: mk(2048, 1024), wingL: mk(2048, 1024), stab: mk(1024, 512), fin: mk(1024, 1024) };
}
function rr(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
}

function paintLivery(cv, accent, secondary) {
  const A = hex(accent), B = hex(secondary);
  /* ---- fuselage: x = z nose->tail, y = around (0 belly, .25 right, .5 top, .75 left) ---- */
  {
    const W = 2048, H = 1024, g = cv.fus.getContext('2d');
    const ux = z => (z - ZN) / (ZT - ZN) * W;
    const base = g.createLinearGradient(0, 0, 0, H);
    base.addColorStop(0.0, '#c9cdd1'); base.addColorStop(0.12, '#e6e8ea');
    base.addColorStop(0.25, '#f7f8f9'); base.addColorStop(0.42, '#fdfdfd');
    base.addColorStop(0.5, '#ffffff'); base.addColorStop(0.58, '#fdfdfd');
    base.addColorStop(0.75, '#f7f8f9'); base.addColorStop(0.88, '#e6e8ea');
    base.addColorStop(1.0, '#c9cdd1');
    g.fillStyle = base; g.fillRect(0, 0, W, H);

    // side cheatlines + pinstripes
    for (const side of [0.25, 0.75]) {
      const dir = side < 0.5 ? 1 : -1;
      const y0 = (side + dir * 0.055) * H;       // band sits slightly below the side center line
      g.fillStyle = A;
      g.beginPath();
      g.moveTo(ux(-4.0), y0); g.lineTo(ux(0.2), y0);
      g.quadraticCurveTo(ux(2.4), y0, ux(4.18), y0 - dir * 34);
      g.lineTo(ux(4.18), y0 - dir * 84); g.quadraticCurveTo(ux(2.4), y0 - 50, ux(0.2), y0 - 50);
      g.lineTo(ux(-4.0), y0 - 50); g.closePath(); g.fill();
      g.strokeStyle = B; g.lineWidth = 9; g.lineCap = 'butt';
      g.beginPath(); g.moveTo(ux(-4.0), y0 + dir * 24); g.lineTo(ux(0.2), y0 + dir * 24);
      g.quadraticCurveTo(ux(2.4), y0 + dir * 24, ux(4.18), y0 - dir * 10); g.stroke();
      g.strokeStyle = B; g.lineWidth = 4;
      g.beginPath(); g.moveTo(ux(-4.0), y0 + dir * 38); g.lineTo(ux(0.2), y0 + dir * 38);
      g.quadraticCurveTo(ux(2.4), y0 + dir * 38, ux(4.18), y0 + dir * 4); g.stroke();
    }
    // accent cowl ring
    const cowl = g.createLinearGradient(0, 0, ux(-3.2), 0);
    cowl.addColorStop(0, A); cowl.addColorStop(0.82, A); cowl.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = A; g.fillRect(0, 0, ux(-3.32), H);
    g.fillStyle = B; g.fillRect(ux(-3.34), 0, 10, H);
    g.fillStyle = A; g.fillRect(ux(-3.24), 0, 34, H);

    // matte anti-glare panel on the cowl top
    g.fillStyle = '#23282e';
    rr(g, ux(-3.95), 0.5 * H - 58, ux(-2.12) - ux(-3.95), 116, 26); g.fill();
    g.strokeStyle = 'rgba(255,255,255,0.10)'; g.lineWidth = 3; g.stroke();

    // panel seams & rivet rows
    g.strokeStyle = 'rgba(30,36,44,0.22)'; g.lineWidth = 2;
    for (const z of [-2.72, -2.0, -1.25, -0.38, 0.52, 1.32, 2.2, 3.05, 3.82]) {
      g.beginPath(); g.moveTo(ux(z), 0); g.lineTo(ux(z), H); g.stroke();
    }
    g.strokeStyle = 'rgba(30,36,44,0.12)'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(0, 0.155 * H); g.lineTo(W, 0.155 * H); g.stroke();
    g.beginPath(); g.moveTo(0, 0.845 * H); g.lineTo(W, 0.845 * H); g.stroke();
    g.fillStyle = 'rgba(60,66,74,0.25)';
    for (let x = 40; x < W; x += 46) {
      for (const yy of [0.335 * H, 0.665 * H, 0.44 * H, 0.56 * H]) g.fillRect(x, yy - 1.2, 2.4, 2.4);
    }

    // painted window glass (dark) + gaskets, later covered by conformal glass patches
    const winRect = (z0, z1, v0, v1) => {
      const x = ux(z0), w = ux(z1) - ux(z0), y = v0 * H, h = (v1 - v0) * H;
      g.fillStyle = '#0d141b'; rr(g, x, y, w, h, Math.min(h * 0.32, 26)); g.fill();
      g.strokeStyle = '#1c242d'; g.lineWidth = 10; rr(g, x, y, w, h, Math.min(h * 0.32, 26)); g.stroke();
      g.strokeStyle = 'rgba(235,238,241,0.85)'; g.lineWidth = 4; rr(g, x - 7, y - 7, w + 14, h + 14, Math.min(h * 0.32, 26) + 4); g.stroke();
    };
    for (const vc of [0.25, 0.75]) {
      winRect(-2.2, -1.32, vc - 0.088, vc + 0.088);
      winRect(-1.14, -0.4, vc - 0.082, vc + 0.082);
    }
    winRect(-2.56, -2.02, 0.385, 0.488);
    winRect(-2.56, -2.02, 0.512, 0.615);
    winRect(-0.3, 0.24, 0.432, 0.568);

    // registration on both sides
    g.fillStyle = B;
    g.font = '900 74px "Arial Narrow", Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.save(); g.translate(ux(2.35), 0.218 * H); g.rotate(Math.PI); g.fillText('B-10FW', 0, 0); g.restore();
    g.save(); g.translate(ux(2.35), 0.782 * H); g.fillText('B-10FW', 0, 0); g.restore();

    // door outline + handle + grime
    g.strokeStyle = 'rgba(35,40,48,0.42)'; g.lineWidth = 3;
    rr(g, ux(-2.28), 0.25 * H - 0.16 * H, ux(-0.28) - ux(-2.28), 0.30 * H, 20); g.stroke();
    g.fillStyle = 'rgba(40,46,54,0.8)'; g.fillRect(ux(-0.52), 0.25 * H + 22, 34, 8);
    const grime = g.createLinearGradient(ux(-3.9), 0, ux(-2.3), 0);
    grime.addColorStop(0, 'rgba(40,36,32,0.26)'); grime.addColorStop(1, 'rgba(40,36,32,0)');
    g.fillStyle = grime; g.fillRect(ux(-3.9), 0.30 * H, ux(-2.3) - ux(-3.9), 0.40 * H);
  }

  /* ---- wing: x = span root->tip, y = chord wrap (top 0..0.5H LE->TE, bottom 0.5..1H TE->LE) ---- */
  const paintWing = (g, mirror) => {
    const W = 2048, H = 1024, hh = H / 2;
    const grad = g.createLinearGradient(0, 0, 0, hh);
    grad.addColorStop(0, '#f4f6f7'); grad.addColorStop(0.35, '#fcfcfd'); grad.addColorStop(1, '#e9ecee');
    g.fillStyle = grad; g.fillRect(0, 0, W, hh);
    const gb = g.createLinearGradient(0, hh, 0, H);
    gb.addColorStop(0, '#dfe3e6'); gb.addColorStop(0.5, '#eef0f2'); gb.addColorStop(1, '#dde1e4');
    g.fillStyle = gb; g.fillRect(0, hh, W, hh);
    // wingtip accent + pinstripe
    const tipX = W * 0.872;
    g.fillStyle = A; g.fillRect(tipX, 0, W - tipX, H);
    g.fillStyle = B; g.fillRect(tipX - 26, 0, 12, H);
    g.fillStyle = B; g.fillRect(tipX - 46, 0, 5, H);
    // panel seams (spanwise bays) and flap/aileron hinge line
    g.strokeStyle = 'rgba(30,36,44,0.20)'; g.lineWidth = 2.5;
    for (let x = 110; x < tipX - 30; x += 150) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    g.strokeStyle = 'rgba(25,30,38,0.40)'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(0, hh * 0.76); g.lineTo(tipX - 30, hh * 0.76); g.stroke();
    g.beginPath(); g.moveTo(0, H - hh * 0.76); g.lineTo(tipX - 30, H - hh * 0.76); g.stroke();
    // flap / aileron split seams
    g.strokeStyle = 'rgba(25,30,38,0.45)'; g.lineWidth = 5;
    for (const fx of [W * 0.34, W * 0.68]) {
      g.beginPath(); g.moveTo(fx, hh * 0.76); g.lineTo(fx, hh); g.stroke();
      g.beginPath(); g.moveTo(fx, H - hh * 0.76); g.lineTo(fx, hh); g.stroke();
    }
    // walkway strip near root (top surface)
    g.fillStyle = 'rgba(44,48,54,0.34)';
    rr(g, W * 0.025, hh * 0.13, W * 0.19, hh * 0.42, 10); g.fill();
    // leading edge metallic scuff + fuel cap
    g.fillStyle = 'rgba(170,176,184,0.55)'; g.fillRect(0, 0, W, 9);
    g.fillStyle = 'rgba(170,176,184,0.45)'; g.fillRect(0, H - 9, W, 9);
    g.fillStyle = '#b9bec5'; g.beginPath(); g.ellipse(W * 0.215, hh * 0.62, 18, 26, 0, 0, Math.PI * 2); g.fill();
    g.strokeStyle = 'rgba(40,46,54,0.6)'; g.lineWidth = 3; g.stroke();
    // registration (top surface)
    g.save();
    g.translate(W * 0.46, hh * 0.46); if (mirror) g.scale(-1, 1);
    g.fillStyle = B; g.font = '900 118px "Arial Narrow", Arial, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('B-10FW', 0, 0);
    g.restore();
  };
  paintWing(cv.wing.getContext('2d'), false);
  paintWing(cv.wingL.getContext('2d'), true);

  /* ---- horizontal stabilizer: same wrap layout ---- */
  {
    const W = 1024, H = 512, hh = 256, g = cv.stab.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 0, hh);
    grad.addColorStop(0, '#f5f6f8'); grad.addColorStop(1, '#e6e9ec');
    g.fillStyle = grad; g.fillRect(0, 0, W, hh);
    const gb = g.createLinearGradient(0, hh, 0, H);
    gb.addColorStop(0, '#dde0e4'); gb.addColorStop(1, '#eceef0');
    g.fillStyle = gb; g.fillRect(0, hh, W, hh);
    g.fillStyle = A; g.fillRect(W * 0.80, 0, W * 0.2, H);
    g.fillStyle = B; g.fillRect(W * 0.785, 0, 9, H);
    g.strokeStyle = 'rgba(25,30,38,0.38)'; g.lineWidth = 3;
    g.beginPath(); g.moveTo(0, hh * 0.76); g.lineTo(W, hh * 0.76); g.stroke();
    g.beginPath(); g.moveTo(0, H - hh * 0.76); g.lineTo(W, H - hh * 0.76); g.stroke();
    g.strokeStyle = 'rgba(25,30,38,0.25)'; g.lineWidth = 2;
    g.beginPath(); g.moveTo(W * 0.52, 0); g.lineTo(W * 0.52, H); g.stroke();
  }

  /* ---- vertical fin: x = height base->top, y = chord wrap (LE->TE on left side then right) ---- */
  {
    const W = 1024, H = 1024, g = cv.fin.getContext('2d');
    g.fillStyle = '#f7f8f9'; g.fillRect(0, 0, W, H);
    for (const [y0, y1] of [[0, H / 2], [H / 2, H]]) {
      g.save();
      if (y1 > H / 2) { g.translate(0, H); g.scale(1, -1); }
      // accent sweep rising toward the tip
      const grad = g.createLinearGradient(0, 0, W, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(0.28, A); grad.addColorStop(0.62, A);
      grad.addColorStop(0.66, B); grad.addColorStop(0.70, A); grad.addColorStop(0.92, A); grad.addColorStop(1, A);
      g.fillStyle = grad;
      g.beginPath();
      g.moveTo(0, y1 * 0.86); g.lineTo(W * 0.24, y1 * 0.86);
      g.quadraticCurveTo(W * 0.62, y1 * 0.80, W, y1 * 0.30);
      g.lineTo(W, 0); g.lineTo(W * 0.72, 0);
      g.quadraticCurveTo(W * 0.42, y1 * 0.44, 0, y0 + y1 * 0.30);
      g.closePath(); g.fill();
      g.restore();
    }
    // rudder hinge + registration
    g.strokeStyle = 'rgba(25,30,38,0.38)'; g.lineWidth = 4;
    g.beginPath(); g.moveTo(0, H * 0.74); g.lineTo(W, H * 0.74); g.stroke();
    g.beginPath(); g.moveTo(0, H * 0.26); g.lineTo(W, H * 0.26); g.stroke();
    g.strokeStyle = 'rgba(25,30,38,0.16)'; g.lineWidth = 2;
    for (let y = 80; y < H; y += 120) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  }
}

export class Aircraft {
  constructor() {
    this.group = new THREE.Group();
    this.group.rotation.order = 'YXZ';
    this.time = 0;
    this.cv = makeCanvases();
    paintLivery(this.cv, LIVERIES[0].accent, LIVERIES[0].secondary);
    const mkTex = c => {
      const t = new THREE.CanvasTexture(c);
      t.colorSpace = THREE.SRGBColorSpace;
      t.flipY = false;
      t.anisotropy = 4;
      return t;
    };
    this.fusTex = mkTex(this.cv.fus);
    this.wingTex = mkTex(this.cv.wing);
    this.wingLTex = mkTex(this.cv.wingL);
    this.stabTex = mkTex(this.cv.stab);
    this.finTex = mkTex(this.cv.fin);

    const paint = map => new THREE.MeshPhysicalMaterial({
      map, roughness: 0.36, metalness: 0.05, clearcoat: 0.55, clearcoatRoughness: 0.22, envMapIntensity: 1.0,
    });
    const body = paint(this.fusTex);
    const wingMat = paint(this.wingTex);
    const wingLMat = paint(this.wingLTex);
    const stabMat = paint(this.stabTex);
    const finMat = paint(this.finTex);
    this.accentMat = new THREE.MeshPhysicalMaterial({ color: LIVERIES[0].accent, roughness: 0.24, metalness: 0.35, clearcoat: 0.85, clearcoatRoughness: 0.15 });
    this.secMat = new THREE.MeshStandardMaterial({ color: LIVERIES[0].secondary, roughness: 0.4, metalness: 0.2 });
    this.glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x0c161e, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.36,
      envMapIntensity: 2.4, clearcoat: 1, clearcoatRoughness: 0.04,
      emissive: 0xffc98a, emissiveIntensity: 0, side: THREE.DoubleSide, depthWrite: false,
    });
    const dark = new THREE.MeshStandardMaterial({ color: 0x2b2f35, roughness: 0.55, metalness: 0.35 });
    const metal = new THREE.MeshStandardMaterial({ color: 0xc9ced4, roughness: 0.28, metalness: 0.9 });
    const exhaust = new THREE.MeshStandardMaterial({ color: 0x3a3129, roughness: 0.72, metalness: 0.55 });
    const tire = new THREE.MeshStandardMaterial({ color: 0x141517, roughness: 0.94 });
    const interior = new THREE.MeshStandardMaterial({ color: 0x2f353c, roughness: 0.88 });

    const add = (geo, mat, x = 0, y = 0, z = 0, parent = this.group) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      parent.add(m);
      return m;
    };

    /* ---------- fuselage ---------- */
    const NR = 28;
    const fusU = z => (z - ZN) / (ZT - ZN);
    const fusSections = FUS.map(([z, w, b, r]) => superRing(w, b, r, 2.8, NR).map(([x, y]) => [x, y, z]));
    add(loft(fusSections, {
      capStart: -1, capEnd: 1,
      uvFn: (s, i, p) => [fusU(p[2]), i / NR],
    }), body);

    /* conformal glass patches sitting just proud of the skin */
    const glassPatch = (z0, z1, v0, v1, nz = 6, nv = 5, sc = 1.013) => {
      const rings = [];
      for (let s = 0; s <= nz; s++) {
        const z = z0 + (z1 - z0) * s / nz, ring = [];
        for (let i = 0; i <= nv; i++) ring.push(skinPoint(z, v0 + (v1 - v0) * i / nv, sc));
        rings.push(ring);
      }
      const geo = loft(rings, { closed: false });
      const m = add(geo, this.glassMat);
      m.castShadow = false;
      return m;
    };
    for (const vc of [0.25, 0.75]) {
      glassPatch(-2.19, -1.33, vc - 0.086, vc + 0.086);
      glassPatch(-1.13, -0.41, vc - 0.08, vc + 0.08);
    }
    glassPatch(-2.55, -2.03, 0.387, 0.487);
    glassPatch(-2.55, -2.03, 0.513, 0.613);
    glassPatch(-0.29, 0.23, 0.434, 0.566);

    // cabin silhouettes behind the glass
    add(new THREE.BoxGeometry(0.96, 0.06, 2.25), interior, 0, 0.40, -1.25).castShadow = false;
    for (const s of [1, -1]) {
      add(new THREE.BoxGeometry(0.40, 0.46, 0.40), interior, s * 0.25, 0.68, -1.42).castShadow = false;
      const bk = add(new THREE.BoxGeometry(0.40, 0.50, 0.10), interior, s * 0.25, 0.93, -1.18);
      bk.castShadow = false;
      add(new THREE.CylinderGeometry(0.13, 0.14, 0.09, 12), interior, s * 0.24, 0.86, -1.62).rotation.z = Math.PI / 2;
    }
    add(new THREE.BoxGeometry(0.92, 0.30, 0.28), interior, 0, 0.84, -2.3).castShadow = false;
    add(new THREE.TorusGeometry(0.15, 0.022, 6, 16), interior, -0.26, 0.9, -2.14).rotation.y = 0;

    /* cowl details */
    add(new THREE.BoxGeometry(0.30, 0.12, 0.08), dark, 0, 0.44, -3.995);            // cooling inlet shadow
    for (const s of [1, -1]) {
      const inl = add(new THREE.BoxGeometry(0.13, 0.055, 0.06), dark, s * 0.09, 0.42, -3.99);
      inl.rotation.z = s * -0.25;
    }
    for (const s of [1, -1]) {
      const ex = add(new THREE.CylinderGeometry(0.034, 0.042, 0.26, 8), exhaust, s * 0.17, -0.20, -3.05);
      ex.rotation.z = s * 0.45; ex.rotation.x = 0.9;
    }
    // landing light lens on the cowl lower-left
    const lens = add(new THREE.CircleGeometry(0.075, 16), new THREE.MeshStandardMaterial({ color: 0xfff3d0, roughness: 0.15, metalness: 0.1, emissive: 0xffe6b0, emissiveIntensity: 0.15 }), -0.30, 0.34, -3.66);
    lens.rotation.y = -Math.PI / 2 + 0.18;

    /* ---------- wings ---------- */
    const XR = 0.52, XT = 5.60;
    const WST = [
      [0.52, 1.54], [1.2, 1.51], [2.0, 1.48], [2.8, 1.43], [3.6, 1.36],
      [4.4, 1.25], [5.0, 1.09], [5.36, 0.84], [5.54, 0.46], [5.60, 0.10],
    ];
    const wy = x => 1.40 + (x - XR) * 0.032;
    const wingU = x => (Math.abs(x) - XR) / (XT - XR);
    const foilRing = (side, x, chord, y0, leZ, c0, c1, m, p, t, K) => {
      const ring = [];
      const addP = (c, dy, top) => ring.push([side * x, y0 + dy * chord, leZ + c * chord, c, top ? 1 : 0]);
      for (let i = 0; i < K; i++) {
        const c = c0 + (c1 - c0) * i / (K - 1);
        const [yc, yt] = naca(m, p, t, c);
        addP(c, yc + yt, true);
      }
      for (let i = K - 1; i >= 0; i--) {
        const c = c0 + (c1 - c0) * i / (K - 1);
        const [yc, yt] = naca(m, p, t, c);
        addP(c, yc - yt, false);
      }
      if (side < 0) ring.reverse();
      return ring;
    };
    const wingUV = (uFn) => (s, i, pt) => [uFn(pt[0]), pt[4] ? pt[3] * 0.5 : 1 - pt[3] * 0.5];
    const buildFoilWing = (side, stations, mat, { leZ, yRef, m = 0.02, p = 0.4, t = 0.13, K = 11, c0 = 0, c1 = 1 }) => {
      const rings = stations.map(([x, chord]) => foilRing(side, x, chord, yRef(x), leZ, c0, c1, m, p, t, K));
      return add(loft(rings, { capStart: 0, capEnd: side > 0 ? 1 : -1, uvFn: wingUV(wingU) }), mat);
    };
    for (const s of [1, -1]) {
      const wm = buildFoilWing(s, WST, s > 0 ? wingMat : wingLMat, { leZ: -1.30, yRef: wy });
      wm.castShadow = true;
      // flaps + ailerons (trailing edge 0.74..1.0 chord)
      const CST = WST.filter(([x]) => x >= 0.8 && x <= 4.56);
      buildFoilWing(s, CST, s > 0 ? wingMat : wingLMat, { leZ: -1.30, yRef: wy, c0: 0.74, c1: 1.0, K: 6 });
    }
    // streamlined wing struts + cuffs + jury struts
    const strut = (a, b, r, mat, flat = 0.55, parent = this.group) => {
      const dir = b.clone().sub(a);
      const len = dir.length();
      const geo = new THREE.CylinderGeometry(r, r * 0.86, len, 10);
      geo.scale(flat, 1, 1);
      const m = new THREE.Mesh(geo, mat);
      m.position.copy(a).add(b).multiplyScalar(0.5);
      m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
      parent.add(m);
      return m;
    };
    for (const s of [1, -1]) {
      const a = new THREE.Vector3(s * 0.50, -0.06, -1.02), b = new THREE.Vector3(s * 2.95, 1.38, -0.92);
      strut(a, b, 0.05, body, 0.5);
      const cuffA = add(new THREE.SphereGeometry(0.075, 10, 8), body, a.x, a.y, a.z);
      cuffA.scale.set(1.0, 1.0, 0.7);
      const cuffB = add(new THREE.SphereGeometry(0.06, 10, 8), body, b.x, b.y, b.z);
      cuffB.scale.set(1.3, 0.7, 1.4);
      const mid = a.clone().lerp(b, 0.62);
      strut(mid, new THREE.Vector3(s * 2.12, 1.43, -1.0), 0.02, dark, 1);
      strut(new THREE.Vector3(s * 1.46, 0.66, -0.91), new THREE.Vector3(s * 1.50, 1.44, -0.98), 0.018, dark, 1);
      // fuel cap + tie-down ring + static wicks
      add(new THREE.CylinderGeometry(0.062, 0.062, 0.03, 14), metal, s * 2.28, wy(2.28) + 0.105, -0.73);
      add(new THREE.TorusGeometry(0.03, 0.009, 5, 10), metal, s * 4.92, wy(4.92) + 0.03, -0.52).rotation.x = Math.PI / 2;
      for (const wx of [3.9, 4.5, 5.0]) {
        const [x, ch] = WST.reduce((p, c) => Math.abs(c[0] - wx) < Math.abs(p[0] - wx) ? c : p);
        const wk = add(new THREE.CylinderGeometry(0.006, 0.003, 0.22, 4), dark, s * x, wy(x) - 0.005, -1.30 + ch + 0.11);
        wk.rotation.x = Math.PI / 2 + 0.08;
      }
    }
    // pitot under left wing
    const pitot = add(new THREE.CylinderGeometry(0.012, 0.016, 0.42, 6), metal, -1.25, 1.32, -1.48);
    pitot.rotation.x = Math.PI / 2;
    const pitotBase = add(new THREE.BoxGeometry(0.03, 0.14, 0.05), dark, -1.25, 1.36, -1.32);

    /* ---------- horizontal stabilizer ---------- */
    const SXR = 0.14, SXT = 1.96;
    const SXST = [[0.14, 1.02], [0.72, 0.96], [1.28, 0.84], [1.70, 0.64], [1.90, 0.36], [1.96, 0.10]];
    const stabU = x => (Math.abs(x) - SXR) / (SXT - SXR);
    const sy = x => 0.66 + (x - SXR) * 0.025;
    for (const s of [1, -1]) {
      const rings = SXST.map(([x, ch]) => foilRing(s, x, ch, sy(x), 3.34, 0, 1, 0, 0.4, 0.09, 9));
      add(loft(rings, { capStart: 0, capEnd: s > 0 ? 1 : -1, uvFn: wingUV(stabU) }), stabMat);
      // elevator (trailing 0.72..1.0)
      const est = SXST.filter(([x]) => x >= 0.2 && x <= 1.86);
      const erings = est.map(([x, ch]) => foilRing(s, x, ch, sy(x), 3.34, 0.70, 1.0, 0, 0.4, 0.09, 5));
      add(loft(erings, { capStart: 0, capEnd: s > 0 ? 1 : -1, uvFn: wingUV(stabU) }), stabMat);
    }
    // trim tab on the right elevator
    add(new THREE.BoxGeometry(0.34, 0.012, 0.14), dark, 0.95, sy(0.95) - 0.005, 4.02);

    /* ---------- vertical fin ---------- */
    const FST = [
      [0.55, 1.62, 2.42], [1.0, 1.50, 2.62], [1.5, 1.32, 2.86],
      [2.0, 1.10, 3.10], [2.35, 0.92, 3.30], [2.56, 0.62, 3.44], [2.63, 0.30, 3.52],
    ];
    const FY0 = 0.55, FY1 = 2.63, finU = y => (y - FY0) / (FY1 - FY0);
    const finRings = FST.map(([y, chord, le]) => {
      const ring = [];
      const K = 9;
      for (let i = 0; i < K; i++) {
        const c = i / (K - 1);
        const [, yt] = naca(0, 0.4, 0.09, c);
        ring.push([-yt * chord, y, le + c * chord, c, -1]);
      }
      for (let i = K - 1; i >= 0; i--) {
        const c = i / (K - 1);
        const [, yt] = naca(0, 0.4, 0.09, c);
        ring.push([yt * chord, y, le + c * chord, c, 1]);
      }
      return ring;
    });
    add(loft(finRings, {
      capStart: 0, capEnd: 1,
      uvFn: (s, i, p) => [finU(p[1]), p[4] < 0 ? p[3] * 0.5 : 1 - p[3] * 0.5],
    }), finMat);
    // dorsal fin fillet blending into the fuselage
    const fillet = add(new THREE.ConeGeometry(0.16, 1.25, 4), body, 0, 0.66, 2.55);
    fillet.rotation.y = Math.PI / 4; fillet.scale.set(0.42, 1.0, 1.0); fillet.rotation.x = 1.28;

    /* antennas + wire */
    const mast = add(new THREE.CylinderGeometry(0.010, 0.016, 0.26, 6), dark, 0, 1.40, -0.88);
    mast.rotation.x = 0.18;
    add(new THREE.BoxGeometry(0.02, 0.13, 0.16), dark, 0, 1.38, -0.12).rotation.x = -0.25;
    const wireGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 1.54, -0.86), new THREE.Vector3(0, 2.50, 3.36)]);
    this.group.add(new THREE.Line(wireGeo, new THREE.LineBasicMaterial({ color: 0x22262b })));

    /* ---------- propeller ---------- */
    this.prop = new THREE.Group();
    this.prop.position.set(0, 0.42, -4.34);
    this.group.add(this.prop);
    const spinProfile = [[0.001, 0], [0.09, 0.02], [0.15, 0.07], [0.195, 0.17], [0.20, 0.28], [0.175, 0.38], [0.10, 0.45], [0.001, 0.50]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    const spinGeo = new THREE.LatheGeometry(spinProfile, 24);
    spinGeo.rotateX(-Math.PI / 2);
    add(spinGeo, this.accentMat, 0, 0.42, -3.98);
    add(new THREE.CylinderGeometry(0.055, 0.065, 0.06, 14), metal, 0, 0.42, -4.52).rotation.x = Math.PI / 2;
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x1f2328, roughness: 0.42, metalness: 0.35 });
    const bladePart = (y0, y1, mat) => {
      const secs = [[y0, 0.16, 28], [0.36, 0.155, 20], [0.66, 0.125, 12], [y1, y1 > 0.9 ? 0.05 : 0.112, 7]].map(([y, chord, tw]) => {
        const a = tw * Math.PI / 180, pts = [];
        for (let i = 10; i >= 0; i--) {
          const t = i / 10 * Math.PI * 2;
          const cx = Math.cos(t) * chord / 2, cz = -Math.sin(t) * 0.018;
          pts.push([cx * Math.cos(a) - cz * Math.sin(a), y, cx * Math.sin(a) + cz * Math.cos(a)]);
        }
        return pts;
      });
      const m = new THREE.Mesh(loft(secs, { capStart: 1, capEnd: 1 }), mat);
      m.castShadow = false;
      return m;
    };
    for (const rz of [0, Math.PI]) {
      const b = new THREE.Group();
      b.add(bladePart(0.06, 0.87, bladeMat));
      b.add(bladePart(0.87, 1.04, this.accentMat));
      b.rotation.z = rz;
      this.prop.add(b);
    }
    this.propDisc = new THREE.Mesh(
      new THREE.CircleGeometry(1.05, 40),
      new THREE.MeshBasicMaterial({
        map: discTexture(), color: 0xd8e0e8, transparent: true, opacity: 0.14,
        side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending,
      })
    );
    this.propDisc.castShadow = false;
    this.prop.add(this.propDisc);

    /* ---------- fixed gear with streamlined wheel pants ---------- */
    const pantProfile = [[0.001, -0.64], [0.09, -0.45], [0.16, -0.18], [0.185, 0.08], [0.145, 0.34], [0.07, 0.50], [0.001, 0.58]]
      .map(([r, y]) => new THREE.Vector2(r, y));
    const pantGeo = new THREE.LatheGeometry(pantProfile, 20);
    pantGeo.rotateX(Math.PI / 2);
    for (const s of [1, -1]) {
      strut(new THREE.Vector3(s * 0.40, -0.16, -0.58), new THREE.Vector3(s * 1.12, -0.60, -0.46), 0.05, body, 0.42);
      add(new THREE.SphereGeometry(0.07, 10, 8), body, s * 0.42, -0.17, -0.58).scale.set(1.0, 0.9, 0.75);
      const mp = add(pantGeo, body, s * 1.16, -0.67, -0.36);
      mp.scale.set(1.04, 1.12, 1.08);
      const mw = add(new THREE.TorusGeometry(0.15, 0.062, 8, 18), tire, s * 1.16, -0.83, -0.44);
      mw.rotation.y = Math.PI / 2;
      const hub = add(new THREE.CylinderGeometry(0.085, 0.085, 0.115, 14), metal, s * 1.16, -0.83, -0.44);
      hub.rotation.z = Math.PI / 2;
    }
    // nose gear
    strut(new THREE.Vector3(0, 0.04, -2.78), new THREE.Vector3(0, -0.56, -2.72), 0.042, body, 0.8);
    add(new THREE.SphereGeometry(0.07, 10, 8), body, 0, 0.04, -2.78).scale.set(0.9, 0.75, 1.2);
    const np = add(pantGeo, body, 0, -0.64, -2.66);
    np.scale.set(0.86, 0.95, 0.95);
    const nw = add(new THREE.TorusGeometry(0.115, 0.05, 8, 16), tire, 0, -0.78, -2.72);
    nw.rotation.y = Math.PI / 2;
    add(new THREE.CylinderGeometry(0.065, 0.065, 0.095, 12), metal, 0, -0.78, -2.72).rotation.z = Math.PI / 2;

    /* ---------- navigation / beacon / strobe lights ---------- */
    const glowTex = glowTexture();
    this.lights = [];
    const mkLight = (color, x, y, z, mode) => {
      const bulb = new THREE.Mesh(new THREE.SphereGeometry(0.048, 8, 6), new THREE.MeshBasicMaterial({ color }));
      bulb.position.set(x, y, z);
      bulb.castShadow = false;
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({
        map: glowTex, color, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      }));
      const sz = mode === 'nav' ? 0.55 : 0.8;
      spr.scale.set(sz, sz, 1);
      spr.position.set(x, y, z);
      this.group.add(bulb, spr);
      this.lights.push({ spr, bulb, mode, phase: Math.random() * 2 });
    };
    mkLight(0xff3b30, -5.63, 1.57, -0.78, 'nav');
    mkLight(0x34e07a, 5.63, 1.57, -0.78, 'nav');
    mkLight(0xffffff, 0, 0.72, 4.30, 'strobe');
    mkLight(0xff3b30, 0, 2.67, 3.68, 'beacon');

    /* ---------- tail-mounted camera (unchanged geometry contract) ---------- */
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
    this.camera.rotation.order = 'YXZ';
    this.viewPitch = 22;
    this.baseFov = 66;

    this.group.traverse(o => {
      if (o.isMesh && !o.material.transparent && o.material !== interior) o.castShadow = true;
    });
    this.fairing.castShadow = false;
    // 相机已改为云台稳定坐标, 不再精确位于支杆末端; 隐藏仅作挂点装饰的支杆, 避免转弯时从尾翼伸出露馅
    this.fairing.visible = false;
  }

  setLivery(l) {
    this.accentMat.color.setHex(l.accent);
    this.secMat.color.setHex(l.secondary);
    paintLivery(this.cv, l.accent, l.secondary);
    for (const t of [this.fusTex, this.wingTex, this.wingLTex, this.stabTex, this.finTex]) t.needsUpdate = true;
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
    const fy = 13.0 * k, fz = 22.0 * k;
    const len = Math.hypot(fy - 1.5, fz - 3.32);
    this.fairing.scale.y = len / 12;
    this.fairing.position.set(0, (1.5 + fy) / 2, (3.32 + fz) / 2);
    this.fairing.rotation.x = Math.atan2(fz - 3.32, fy - 1.5);
  }

  update(dt, rpmFactor, night = 0) {
    this.time += dt;
    this.prop.rotation.z -= dt * 180 * rpmFactor;
    this.propDisc.material.opacity = 0.10 + 0.32 * rpmFactor;
    this.glassMat.emissiveIntensity = night * 0.55;
    const t = this.time;
    for (const L of this.lights) {
      let on = 1;
      if (L.mode === 'beacon') on = (Math.sin(t * 7) > 0.55) ? 1 : 0.05;
      else if (L.mode === 'strobe') {
        const c = (t + L.phase) % 1.6;
        on = (c < 0.06 || (c > 0.14 && c < 0.2)) ? 1 : 0.04;
      }
      // 航行灯/防撞灯/频闪灯: 白天柔和, 黄昏与夜间显著增亮 (M18)
      L.spr.material.opacity = on * (L.mode === 'nav' ? 0.16 + 0.84 * night : 0.35 + 0.65 * night);
      const base = L.mode === 'nav' ? 1 : on;
      L.bulb.material.color.copy(L.spr.material.color).multiplyScalar(0.3 + base * 0.7);
    }
  }
}
