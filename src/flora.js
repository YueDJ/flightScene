// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';
import { hash2, clamp } from './noise.js';

/* ---------- 程序化树木贴图 (Canvas) 与十字面片几何 ---------- */

function drawTopCanopy(g, pal, seed, snow = false, palm = false) {
  // 画布底部 1/4 (逻辑 y∈[384,512]) 画两团带透明边缘的俯视冠簇, 供水平面片采样
  const centers = [[64, 448], [192, 448]];
  for (let p = 0; p < 2; p++) {
    const [cx, cy] = centers[p];
    if (palm) {
      g.strokeStyle = '#2e5228'; g.lineWidth = 4; g.lineCap = 'round';
      for (let f = 0; f < 13; f++) {
        const a = (f / 13) * Math.PI * 2 + hash2(f, p, seed) * 0.3;
        g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.cos(a) * 30, cy + Math.sin(a) * 25); g.stroke();
      }
    }
    if (snow) {
      // 先铺一圈深绿针叶底, 避免全白像纸片
      for (let i = 0; i < 34; i++) {
        const a = hash2(i, p * 7, seed + 1) * Math.PI * 2;
        const r = Math.pow(hash2(i, p * 7 + 1, seed + 1), 0.6) * 30;
        g.fillStyle = `hsl(${152 + hash2(i, 3, seed) * 12},34%,${20 + hash2(i, 4, seed) * 10}%)`;
        g.beginPath(); g.arc(cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.88, 6 + hash2(i, 5, seed) * 5, 0, 6.3); g.fill();
      }
    }
    for (let i = 0; i < 52; i++) {
      const a = hash2(i, p * 13, seed + 2) * Math.PI * 2;
      const r = Math.pow(hash2(i, p * 13 + 1, seed + 2), 0.62) * (snow ? 26 : 31);
      const bx = cx + Math.cos(a) * r, by = cy + Math.sin(a) * r * 0.88;
      const pc = pal[Math.floor(hash2(i, p * 3 + 2, seed + 3) * pal.length)];
      let l = pc[2] * (0.78 + (1 - r / 34) * 0.42 + hash2(i, 8, seed) * 0.3);
      if (snow) {
        g.fillStyle = `hsla(208,28%,${85 + hash2(i, 9, seed) * 11}%,0.97)`;
      } else {
        g.fillStyle = `hsl(${pc[0] + (hash2(i, 10, seed) - 0.5) * 12},${pc[1]}%,${Math.min(52, l)}%)`;
      }
      g.beginPath();
      g.ellipse(bx, by, 6 + hash2(i, 11, seed) * 7, 5 + hash2(i, 12, seed) * 5, a, 0, 6.3);
      g.fill();
    }
  }
}

function makeTex(draw, canopy = null) {
  const W = 512, H = 1024;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.clearRect(0, 0, W, H);
  // 绘图逻辑坐标固定为 256×512, 通过缩放输出 2× 分辨率贴图; 上 3/4 侧视, 下 1/4 俯视冠簇
  g.scale(W / 256, H / 512);
  g.save();
  g.scale(1, 0.75);
  draw(g, 256, 512);
  g.restore();
  if (canopy) drawTopCanopy(g, canopy.pal, canopy.seed, canopy.snow, canopy.palm);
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
          const l = c2[2] * (0.78 + hash2(i * 5 + k, hs, o.seed + 8) * 0.68);
          g.strokeStyle = `hsl(${c2[0] + (hash2(k, i, o.seed + 12) - 0.5) * 10},${c2[1]}%,${Math.min(54, l)}%)`;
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

function drawBroadleaf(g, W, H) {
  const cx = W / 2;
  // 树干与主枝
  g.strokeStyle = '#5a4632'; g.lineCap = 'round';
  g.lineWidth = 13;
  g.beginPath(); g.moveTo(cx - 2, H); g.quadraticCurveTo(cx - 7, H * 0.72, cx + 2, H * 0.52); g.stroke();
  g.lineWidth = 7;
  for (const [dx, dy, ex, ey] of [[-4, 0.54, -66, 0.32], [4, 0.54, 64, 0.29], [0, 0.52, 8, 0.20], [-2, 0.57, -40, 0.42], [4, 0.56, 46, 0.40]]) {
    g.beginPath(); g.moveTo(cx + dx, H * dy);
    g.quadraticCurveTo(cx + dx + (ex - dx) * 0.5, H * (dy + ey) * 0.5 - 14, cx + ex, H * ey);
    g.stroke();
  }
  // 蓬松叶团: 多簇圆冠叠出自然轮廓 (低饱和森林绿, 暗部扎实)
  const pal = [[102, 34, 19], [98, 38, 23], [108, 32, 25], [92, 36, 18], [112, 36, 27], [86, 32, 21]];
  // 底层暗部 (树冠下缘背光)
  g.fillStyle = 'hsla(112,30%,12%,0.85)';
  for (let i = 0; i < 16; i++) {
    const a = hash2(i, 21, 61) * Math.PI * 2;
    const rr = 0.45 + hash2(i, 22, 61) * 0.42;
    g.beginPath();
    g.ellipse(cx + Math.cos(a) * rr * 88, H * 0.33 + Math.sin(a) * rr * 108 + 14, 26 + hash2(i, 23, 61) * 16, 18 + hash2(i, 24, 61) * 10, 0, 0, 6.3);
    g.fill();
  }
  for (let i = 0; i < 70; i++) {
    const a = hash2(i, 1, 61) * Math.PI * 2;
    const rr = Math.pow(hash2(i, 2, 61), 0.62);
    const ex = cx + Math.cos(a) * rr * 96;
    const ey = H * 0.30 + Math.sin(a) * rr * 114 - 8;
    const r = 20 + hash2(i, 3, 61) * 26;
    const c = pal[Math.floor(hash2(i, 4, 61) * pal.length)];
    const lit = clamp(0.5 - (Math.cos(a) * 0.35 + Math.sin(a) * 0.45) * rr * 0.6 - (hash2(i, 5, 61) - 0.5) * 0.7, 0, 1);
    const l = c[2] * (0.68 + lit * 0.85);
    g.fillStyle = `hsla(${c[0] + (hash2(i, 6, 61) - 0.5) * 12},${c[1]}%,${l}%,0.96)`;
    g.beginPath(); g.ellipse(ex, ey, r, r * (0.72 + hash2(i, 7, 61) * 0.34), hash2(i, 8, 61) * 3.1, 0, 6.3); g.fill();
  }
  // 碎叶高光 (受光面, 克制亮度避免"荧光绿")
  for (let i = 0; i < 300; i++) {
    const a = hash2(i, 11, 63) * Math.PI * 2;
    const rr = Math.pow(hash2(i, 12, 63), 0.55) * 0.95;
    const ex = cx + Math.cos(a) * rr * 98;
    const ey = H * 0.30 + Math.sin(a) * rr * 116 - 6 - rr * 10;
    const c = pal[Math.floor(hash2(i, 13, 63) * pal.length)];
    const l = c[2] * (0.82 + hash2(i, 14, 63) * 0.72);
    g.fillStyle = `hsla(${c[0] + 6 + (hash2(i, 15, 63) - 0.5) * 14},${c[1] + 4}%,${Math.min(40, l)}%,0.88)`;
    const r = 3 + hash2(i, 16, 63) * 5.5;
    g.beginPath(); g.ellipse(ex, ey, r, r * 0.62, hash2(i, 17, 63) * 3, 0, 6.3); g.fill();
  }
}

function drawSnowSpruce(g, W, H) {
  drawConifer(g, W, H, {
    seed: 41, tiers: 26, topY: 16, baseY: 494, maxHalf: 116, wPow: 0.84, droop: 0.28, lift: 3, gap: 0.05, needles: 12, needleLen: 12,
    trunk: '#2f2822',
    palette: [[156, 38, 24], [150, 36, 27], [164, 36, 22], [146, 40, 29], [158, 38, 25], [148, 38, 26]],
  });
  const cx = W / 2;
  const T = 26;
  for (let i = T - 1; i >= 0; i--) {
    const t = i / (T - 1);
    const y = 16 + Math.pow(t, 1.04) * (494 - 16);
    const half = 5 + Math.pow(t, 0.84) * 116;
    for (const side of [-1, 1]) {
      const hs = side > 0 ? 3 : 5;
      for (let b = 0; b < 2; b++) {
        const rr = hash2(i * 2 + b, hs, 42);
        if (rr < 0.05) continue;
        const w = half * (0.62 + hash2(i * 3 + b, hs, 43) * 0.55) * (b === 0 ? 1 : 0.72);
        const yb = y + (b === 0 ? 0 : 5) - 2;
        const droop = 0.28 * w * (0.55 + hash2(i * 5 + b, hs, 44) * 0.7);
        // 枝条上缘积雪团块: 不透明亮雪 + 下缘冷蓝阴影, 避免半透明灰混
        const ns = 2 + (hash2(i, hs + b, 45) > 0.4 ? 1 : 0);
        for (let k = 0; k < ns; k++) {
          const u = 0.14 + hash2(i * 7 + k, hs + b, 46) * 0.76;
          const sx = cx + side * (2 + (w - 2) * u);
          const sy = yb + droop * u - 2.5;
          const rw = 5.5 + w * 0.18 * (0.5 + hash2(i + k, hs + b, 47));
          const rh = 2.8 + hash2(i * 3 + k, hs, 48) * 2.8;
          g.fillStyle = 'rgba(188,214,236,0.95)';
          g.beginPath(); g.ellipse(sx, sy + rh * 0.32, rw, rh * 0.85, side * 0.18, 0, 6.3); g.fill();
          g.fillStyle = `hsla(205,32%,${89 + hash2(i + k, hs * 2 + b, 49) * 8}%,0.98)`;
          g.beginPath(); g.ellipse(sx, sy, rw, rh, side * 0.18, 0, 6.3); g.fill();
        }
      }
    }
  }
  // 树尖积雪
  g.fillStyle = 'rgba(242,248,255,0.97)';
  g.beginPath(); g.ellipse(cx, 22, 7, 11, 0, 0, 6.3); g.fill();
}

function drawPalm(g, W, H) {
  const cx = W / 2;
  const baseX = cx - 8, baseY = H, topX = cx + 16, topY = H * 0.30;
  const tx = u => baseX + (topX - baseX) * u + Math.sin(u * Math.PI) * 34;
  const ty = u => baseY + (topY - baseY) * u;
  g.lineCap = 'round';
  for (let i = 0; i < 46; i++) {
    const u0 = i / 46, u1 = (i + 1) / 46;
    g.strokeStyle = i % 2 ? '#7a6a52' : '#8e7c60';
    g.lineWidth = 15 - u0 * 5;
    g.beginPath(); g.moveTo(tx(u0), ty(u0)); g.lineTo(tx(u1), ty(u1)); g.stroke();
  }
  for (let i = 1; i < 16; i++) {
    const u = i / 16;
    g.strokeStyle = 'rgba(60,48,34,0.5)'; g.lineWidth = 2;
    const px = tx(u), py = ty(u);
    g.beginPath(); g.moveTo(px - 6 + u * 1.5, py); g.lineTo(px + 6 - u * 1.5, py + 2); g.stroke();
  }
  const pal = [[100, 46, 30], [94, 50, 36], [106, 42, 26], [88, 48, 32], [112, 44, 38]];
  const nF = 13;
  for (let i = 0; i < nF; i++) {
    const ang = -Math.PI * 0.08 - Math.PI * 0.84 * (i / (nF - 1));
    const droop = 0.35 + hash2(i, 1, 71) * 0.3;
    const len = 96 + hash2(i, 2, 71) * 34;
    const c = pal[Math.floor(hash2(i, 3, 71) * pal.length)];
    const pts = [];
    for (let k = 0; k <= 12; k++) {
      const t = k / 12, rr = t * len;
      const a = ang + Math.sin(t * 2.0) * 0.12 * (i % 2 ? 1 : -1);
      pts.push([topX + Math.cos(a) * rr, topY + Math.sin(a) * rr * 0.55 + t * t * len * droop * 0.7]);
    }
    for (let k = 1; k <= 22; k++) {
      const idx = Math.min(11, Math.floor(k / 22 * 12));
      const [px, py] = pts[idx];
      const [qx, qy] = pts[Math.min(12, idx + 1)];
      const da = Math.atan2(qy - py, qx - px);
      const ll = 13 + hash2(i, k, 73) * 10;
      for (const side of [-1, 1]) {
        const a2 = da + side * (0.95 + hash2(i * 3 + k, 4, 75) * 0.35);
        const l = c[2] * (0.72 + hash2(i * 5 + k, 6, 77) * 0.75);
        g.strokeStyle = `hsla(${c[0] + (hash2(k, i, 79) - 0.5) * 10},${c[1]}%,${Math.min(46, l)}%,0.95)`;
        g.lineWidth = 2.2;
        g.beginPath(); g.moveTo(px, py);
        g.lineTo(px + Math.cos(a2) * ll, py + Math.sin(a2) * ll + 2);
        g.stroke();
      }
    }
    g.strokeStyle = `hsla(${c[0]},${c[1] - 8}%,${c[2] + 12}%,0.9)`;
    g.lineWidth = 3;
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
    for (let k = 1; k <= 12; k++) g.lineTo(pts[k][0], pts[k][1]);
    g.stroke();
  }
  for (const [dx, dy] of [[4, 6], [-6, 10], [10, 12]]) {
    g.fillStyle = '#5a4028'; g.beginPath(); g.arc(topX + dx, topY + dy, 5, 0, 6.3); g.fill();
  }
}

export function spruceTexture() {
  return makeTex((g, W, H) => drawConifer(g, W, H, {
    seed: 11, tiers: 28, topY: 14, baseY: 494, maxHalf: 118, wPow: 0.82, droop: 0.30, lift: 3, gap: 0.06, needles: 13, needleLen: 13,
    trunk: '#3a2f25',
    palette: [[136, 34, 28], [142, 32, 32], [130, 36, 29], [146, 30, 27], [133, 33, 34], [142, 33, 30]],
  }), { pal: [[136, 34, 28], [142, 32, 32], [130, 36, 29]], seed: 111 });
}

export function larchTexture() {
  return makeTex((g, W, H) => drawConifer(g, W, H, {
    seed: 23, tiers: 24, topY: 20, baseY: 492, maxHalf: 102, wPow: 0.86, droop: 0.25, lift: 5, gap: 0.11, needles: 10, needleLen: 10,
    trunk: '#6a5a4a',
    palette: [[86, 42, 40], [92, 38, 46], [80, 44, 38], [96, 36, 50], [88, 40, 42]],
  }), { pal: [[86, 42, 40], [92, 38, 46], [88, 40, 42]], seed: 222 });
}

export function birchTexture() {
  return makeTex((g, W, H) => drawBirch(g, W, H), { pal: [[82, 50, 38], [76, 54, 44], [88, 46, 34]], seed: 333 });
}

export function broadleafTexture() {
  return makeTex((g, W, H) => drawBroadleaf(g, W, H), { pal: [[102, 34, 19], [108, 32, 25], [96, 38, 23]], seed: 444 });
}

export function snowSpruceTexture() {
  return makeTex((g, W, H) => drawSnowSpruce(g, W, H), { pal: [[156, 38, 24]], seed: 555, snow: true });
}

export function palmTexture() {
  return makeTex((g, W, H) => drawPalm(g, W, H), { pal: [[96, 42, 28], [108, 40, 30]], seed: 666, palm: true });
}

/* 2 竖片面 (UV 上 3/4 侧视) + 2 水平冠幅片 (UV 下 1/4 俯视冠团), 单绕序配合 DoubleSide 共 8 三角面 */
export function crossTreeGeometry() {
  const pos = [], uv = [], nor = [], idx = [];
  const quad = (pts, uvs, n) => {
    const base = pos.length / 3;
    for (let k = 0; k < 4; k++) {
      pos.push(pts[k][0], pts[k][1], pts[k][2]);
      uv.push(uvs[k][0], uvs[k][1]);
      nor.push(n[0], n[1], n[2]);
    }
    idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  };
  for (const ang of [0, Math.PI / 2]) {
    const c = Math.cos(ang), s = Math.sin(ang);
    const p = [[-0.5, 0], [0.5, 0], [0.5, 2], [-0.5, 2]].map(([lx, ly]) => [lx * c, ly, -lx * s]);
    quad(p, [[0, 0.25], [1, 0.25], [1, 1], [0, 1]], [0, 1, 0]);
  }
  const hQuads = [
    { ang: Math.PI / 4, y: 1.15, s: 0.95, u0: 0.06, u1: 0.44 },
    { ang: -Math.PI / 4, y: 0.82, s: 0.85, u0: 0.56, u1: 0.94 },
  ];
  for (const q of hQuads) {
    const c = Math.cos(q.ang), s = Math.sin(q.ang);
    const pts = [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]].map(([lx, lz]) => [lx * q.s * c - lz * q.s * s, q.y, lx * q.s * s + lz * q.s * c]);
    quad(pts, [[q.u0, 0.02], [q.u1, 0.02], [q.u1, 0.23], [q.u0, 0.23]], [0, 1, 0]);
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/* 树冠随风轻摆 (用几何高度 position.y 而非 uv.y, 避免水平面片采样底部 UV 时摆动错位) */
export function addTreeSway(mat, uTime) {
  mat.onBeforeCompile = shader => {
    shader.uniforms.uTime = uTime;
    shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      #ifdef USE_INSTANCING
        float swPh = instanceMatrix[3].x * 0.21 + instanceMatrix[3].z * 0.27;
        float sw = sin(uTime * 1.35 + swPh) * 0.028 + sin(uTime * 2.7 + swPh * 1.7) * 0.012;
        float hgt = clamp(position.y * 0.5, 0.0, 1.0);
        transformed.x += sw * hgt * hgt;
      #endif`
    );
  };
  mat.customProgramCacheKey = () => 'tw-tree-sway-v3';
}
