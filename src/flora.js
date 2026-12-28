import * as THREE from 'three';
import { hash2 } from './noise.js';

/* ---------- 程序化树木贴图 (Canvas) 与十字面片几何 ---------- */

function makeTex(draw) {
  const W = 512, H = 1024;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  // 绘图逻辑坐标固定为 256×512, 通过缩放输出 2× 分辨率贴图, 近景树冠更清晰
  g.scale(W / 256, H / 512);
  draw(g, 256, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function drawConifer(g, W, H, o) {
  const cx = W / 2;
  // 树干
  g.fillStyle = o.trunk;
  g.beginPath();
  g.moveTo(cx - 6, H); g.lineTo(cx - 2.5, H * 0.26); g.lineTo(cx + 2.5, H * 0.26); g.lineTo(cx + 6, H);
  g.closePath(); g.fill();
  const T = o.tiers;
  for (let i = T - 1; i >= 0; i--) {
    const t = i / (T - 1);
    const y = o.topY + Math.pow(t, 1.04) * (o.baseY - o.topY);
    const half = 5 + Math.pow(t, o.wPow) * o.maxHalf;
    for (const side of [-1, 1]) {
      const hs = side > 0 ? 1 : 2;
      for (let b = 0; b < 2; b++) {
        const rr = hash2(i * 2 + b, hs, o.seed + 1);
        if (rr < o.gap) continue;
        const w = half * (0.62 + hash2(i * 3 + b, hs, o.seed + 2) * 0.55) * (b === 0 ? 1 : 0.72);
        const droop = o.droop * w * (0.55 + hash2(i * 5 + b, hs, o.seed + 3) * 0.7);
        const yb = y + (b === 0 ? 0 : 5) - (o.lift || 3);
        const x0 = cx + side * 2;
        const x1 = cx + side * w;
        const y1 = yb + droop;
        const pal = o.palette;
        const pc = pal[Math.floor(hash2(i * 5 + b, hs, o.seed + 4) * pal.length)];
        // 枝干暗部团块
        g.fillStyle = `hsl(${pc[0]},${pc[1] * 0.8}%,${Math.max(5, pc[2] * 0.50)}%)`;
        g.beginPath();
        g.moveTo(x0, yb - 5);
        g.quadraticCurveTo((x0 + x1) * 0.5, (yb + y1) * 0.5 - 9, x1, y1);
        g.quadraticCurveTo((x0 + x1) * 0.5 + side * w * 0.06, (yb + y1) * 0.5 + 12, x0, yb + 13 + w * 0.04);
        g.closePath(); g.fill();
        // 针叶簇
        const nN = o.needles;
        for (let k = 0; k < nN; k++) {
          const u = Math.pow(hash2(i * 31 + k, hs * 3 + b, o.seed + 5), 0.85);
          const bx = x0 + (x1 - x0) * u;
          const by = yb + (y1 - yb) * u + (hash2(i * 17 + k, hs + b, o.seed + 6) - 0.5) * (6 + u * 10);
          const c2 = pal[Math.floor(hash2(i * 7 + k, hs + b * 2, o.seed + 7) * pal.length)];
          const l = c2[2] * (0.72 + hash2(i * 5 + k, hs, o.seed + 8) * 0.62);
          g.strokeStyle = `hsl(${c2[0] + (hash2(k, i, o.seed + 12) - 0.5) * 10},${c2[1]}%,${Math.min(48, l)}%)`;
          g.lineWidth = 1.6 + hash2(i + k, hs, o.seed + 9) * 1.8;
          g.lineCap = 'round';
          const baseA = Math.atan2(y1 - yb, x1 - x0);
          const a = baseA + (hash2(i * 3 + k, hs + b, o.seed + 10) - 0.5) * 1.6;
          const len = 6 + hash2(i * 11 + k, hs, o.seed + 11) * o.needleLen * (1 - u * 0.3);
          g.beginPath();
          g.moveTo(bx, by);
          g.lineTo(bx + Math.cos(a) * len, by + Math.sin(a) * len + 2.5);
          g.stroke();
        }
      }
    }
  }
}

function drawBirch(g, W, H) {
  const cx = W / 2;
  // 白桦树干
  g.strokeStyle = '#e4e0d6'; g.lineWidth = 9; g.lineCap = 'round';
  g.beginPath(); g.moveTo(cx, H); g.quadraticCurveTo(cx - 5, H * 0.72, cx + 2, H * 0.30); g.stroke();
  for (let i = 0; i < 22; i++) {
    const y = H * (0.42 + hash2(i, 1, 31) * 0.55);
    g.strokeStyle = `rgba(40,36,32,${0.45 + hash2(i, 2, 31) * 0.4})`;
    g.lineWidth = 1.5 + hash2(i, 3, 31) * 2.2;
    const w = 5 + hash2(i, 4, 31) * 5;
    g.beginPath();
    g.moveTo(cx - w * 0.5 + (hash2(i, 5, 31) - 0.5) * 4, y);
    g.lineTo(cx + w * 0.5, y + (hash2(i, 6, 31) - 0.5) * 2);
    g.stroke();
  }
  // 细枝
  g.strokeStyle = 'rgba(70,58,48,0.8)'; g.lineWidth = 2;
  for (let i = 0; i < 9; i++) {
    const y0 = H * (0.16 + i * 0.035);
    const side = i % 2 ? 1 : -1;
    g.beginPath();
    g.moveTo(cx + 1, y0 + 30);
    g.quadraticCurveTo(cx + side * 28, y0 + 10, cx + side * (44 + hash2(i, 7, 33) * 42), y0 - 8 - hash2(i, 8, 33) * 22);
    g.stroke();
  }
  // 叶团
  const pal = [[82, 50, 38], [76, 54, 44], [88, 46, 34], [70, 52, 48], [92, 52, 40]];
  for (let i = 0; i < 230; i++) {
    const ly = H * (0.05 + Math.pow(hash2(i, 11, 35), 1.15) * 0.60);
    const spread = 18 + Math.sin((ly / H) * Math.PI * 1.05) * 94;
    const lx = cx + (hash2(i, 12, 35) - 0.5) * 2 * spread + (hash2(i, 13, 35) - 0.5) * 14;
    const rad = 4 + hash2(i, 14, 35) * 5;
    const c = pal[Math.floor(hash2(i, 15, 35) * pal.length)];
    g.fillStyle = `hsla(${c[0] + hash2(i, 16, 35) * 12 - 6},${c[1]}%,${c[2] + hash2(i, 17, 35) * 16 - 8}%,0.95)`;
    g.beginPath();
    g.ellipse(lx, ly, rad, rad * (0.62 + hash2(i, 18, 35) * 0.4), hash2(i, 19, 35) * 3.14, 0, 6.3);
    g.fill();
  }
}

export function spruceTexture() {
  return makeTex((g, W, H) => drawConifer(g, W, H, {
    seed: 11, tiers: 28, topY: 14, baseY: 494, maxHalf: 118, wPow: 0.82, droop: 0.30, lift: 3, gap: 0.06, needles: 13, needleLen: 13,
    trunk: '#3a2f25',
    palette: [[136, 30, 27], [140, 28, 31], [130, 32, 29], [146, 26, 25], [133, 29, 34], [142, 31, 28]],
  }));
}

export function larchTexture() {
  return makeTex((g, W, H) => drawConifer(g, W, H, {
    seed: 23, tiers: 24, topY: 20, baseY: 492, maxHalf: 102, wPow: 0.86, droop: 0.25, lift: 5, gap: 0.11, needles: 10, needleLen: 10,
    trunk: '#6a5a4a',
    palette: [[86, 42, 40], [92, 38, 46], [80, 44, 38], [96, 36, 50], [88, 40, 42]],
  }));
}

export function birchTexture() {
  return makeTex((g, W, H) => drawBirch(g, W, H));
}

/* 三片交叉面片 (0°/60°/120°): 每片正反两向 → 12 三角面; 法线朝上, 受光柔和像体积树冠, 高空俯视轮廓更饱满 */
export function crossTreeGeometry() {
  const pos = [], uv = [], nor = [], idx = [];
  for (const ang of [0, Math.PI / 3, Math.PI * 2 / 3]) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const base = pos.length / 3;
    const corners = [[-0.5, 0], [0.5, 0], [0.5, 2], [-0.5, 2]];
    const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
    for (let k = 0; k < 4; k++) {
      const lx = corners[k][0], ly = corners[k][1];
      const x = lx * c, z = -lx * s;
      pos.push(x, ly, z);
      uv.push(uvs[k][0], uvs[k][1]);
      const il = 1 / Math.hypot(x * 0.3, 1, z * 0.3);
      nor.push(x * 0.3 * il, il, z * 0.3 * il);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/* 树冠随风轻摆 */
export function addTreeSway(mat, uTime) {
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float swPh = instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.27;
        float sw = sin(uTime * 1.35 + swPh) * 0.028 + sin(uTime * 2.7 + swPh * 1.7) * 0.012;
        transformed.x += sw * uv.y * uv.y;
      #endif`
    );
  };
}
