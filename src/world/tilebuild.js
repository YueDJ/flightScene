// 山海界 · 单个地形瓦片构建 (M13 抽出, 主线程分帧构建 / Web Worker 并行构建共用同一份代码)
// buildTileGen(job, env) 是生成器: 采样循环每行 yield 一次 (主线程按帧预算续建); Worker 里直接跑到完成。
//   job = { face, level, tx, ty, a0, a1, b0, b1, size, cx, cy, cz, radius, snap, nb:[4 条边的邻瓦片层级] }
//   env = { R, seg, world, coastMask }  (coastMask 仅 cellKm>2 km 的粗瓦片需要, Worker 不处理粗瓦片)
// 返回 { pos, nor, col, idx, hMax, hMin, snap } (相对瓦片中心的局部坐标 Float32 + 索引 Uint32)
import { clamp, lerp, smoothstep } from '../noise.js';

const DEG = Math.PI / 180;
const SEABED_MIN = -600;
const SEA_TOP = -48;

/* ---------------- M22a: 每瓦片细节噪声烘焙贴图 ----------------
 * 原实现里地形片元着色器每像素跑 ~45 次程序噪声 (每次 8 次 hash) —— 核显 ALU/带宽被噪声吃满,
 * 帧率低 → 动态分辨率压低 → 画面糊 ("性能没发挥出来 + 画质不高"的共同根因)。
 * 把其中 8 个静态频段 (macro/mid/fine/patch + mosaic m1/m2/parcel + rockN) 在瓦片构建时
 * 烘成 2 张 128×128 RGBA 贴图, 片元里变成 2 次贴图采样; mipmap 自动处理远处走样
 * (比手写距离淡出更自然, 还顺带消除了 float32 世界坐标在高频噪声上的相位抖动)。
 * 烘焙以世界方向 dir*R 为输入 → 相邻瓦片共享边的世界位置相同 → 烘焙值天然连续, 无接缝。
 * 近景专用频段 (micro/clump/canopy/bump) 与动态噪声 (云影/水波) 保留程序计算 —— 近景像素少, 成本可控。 */
const TEX_DIM = 128;
const fract1 = (x) => x - Math.floor(x);
function twjHash(x, y, z) {
  let px = fract1(x * 0.3183099 + 0.1), py = fract1(y * 0.3183099 + 0.2), pz = fract1(z * 0.3183099 + 0.3);
  px *= 17.0; py *= 17.0; pz *= 17.0;
  return fract1(px * py * pz * (px + py + pz));
}
function twjNoise(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  let fx = x - ix, fy = y - iy, fz = z - iz;
  fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy); fz = fz * fz * (3 - 2 * fz);
  const n000 = twjHash(ix, iy, iz), n100 = twjHash(ix + 1, iy, iz), n010 = twjHash(ix, iy + 1, iz), n110 = twjHash(ix + 1, iy + 1, iz);
  const n001 = twjHash(ix, iy, iz + 1), n101 = twjHash(ix + 1, iy, iz + 1), n011 = twjHash(ix, iy + 1, iz + 1), n111 = twjHash(ix + 1, iy + 1, iz + 1);
  const a = n000 + (n100 - n000) * fx, b = n010 + (n110 - n010) * fx, c = n001 + (n101 - n001) * fx, d = n011 + (n111 - n011) * fx;
  return (a + (b - a) * fy) + ((c + (d - c) * fy) - (a + (b - a) * fy)) * fz;
}
function twjFbm(x, y, z) {
  return 0.55 * twjNoise(x, y, z) + 0.30 * twjNoise(x * 2.07 + 11.3, y * 2.07 + 11.3, z * 2.07 + 11.3) + 0.15 * twjNoise(x * 4.11 + 5.7, y * 4.11 + 5.7, z * 4.11 + 5.7);
}
// 烘焙两张 RGBA: texA = [macro, midFbm, fineFbm, patchFbm]; texB = [mosaic m1, m2, parcel, rockFbm]
function* bakeTileTexGen(node, R, world) {
  const texA = new Uint8Array(TEX_DIM * TEX_DIM * 4);
  const texB = new Uint8Array(TEX_DIM * TEX_DIM * 4);
  const f = FACES[node.face];
  const n0 = f.n[0], n1 = f.n[1], n2 = f.n[2], u0 = f.u[0], u1 = f.u[1], u2 = f.u[2], v0 = f.v[0], v1 = f.v[1], v2 = f.v[2];
  const da = node.a1 - node.a0, db = node.b1 - node.b0;
  for (let j = 0; j < TEX_DIM; j++) {
    const bv = node.b0 + db * ((j + 0.5) / TEX_DIM);
    for (let i = 0; i < TEX_DIM; i++) {
      const av = node.a0 + da * ((i + 0.5) / TEX_DIM);
      let px = n0 + u0 * av + v0 * bv, py = n1 + u1 * av + v1 * bv, pz = n2 + u2 * av + v2 * bv;
      const il = 1 / Math.hypot(px, py, pz); px *= il; py *= il; pz *= il;
      const wx = px * R * 0.00085, wy = py * R * 0.00085, wz = pz * R * 0.00085;
      const k = (j * TEX_DIM + i) * 4;
      texA[k]     = twjNoise(wx, wy, wz) * 255;
      texA[k + 1] = twjFbm(px * R * 0.0075, py * R * 0.0075, pz * R * 0.0075) * 255;
      texA[k + 2] = twjFbm(px * R * 0.045, py * R * 0.045, pz * R * 0.045) * 255;
      texA[k + 3] = twjFbm(px * R * 0.0026 + 3.7, py * R * 0.0026 + 3.7, pz * R * 0.0026 + 3.7) * 255;
      texB[k]     = twjNoise(px * R * 0.00062 + 7.1, py * R * 0.00062 + 7.1, pz * R * 0.00062 + 7.1) * 255;
      texB[k + 1] = twjNoise(px * R * 0.00031 + 2.3, py * R * 0.00031 + 2.3, pz * R * 0.00031 + 2.3) * 255;
      texB[k + 2] = twjNoise(px * R * 0.0042 + 1.9, py * R * 0.0042 + 1.9, pz * R * 0.0042 + 1.9) * 255;
      texB[k + 3] = twjFbm(px * R * 0.0045 + 2.3, py * R * 0.0045 + 2.3, pz * R * 0.0045 + 2.3) * 255;
    }
    if ((j & 15) === 15) yield; // 分块让出, 保持生成器的帧预算语义
  }
  return { texA, texB };
}

// 立方球 6 面局部基: 面法向 n, 切向 u / v, 满足 u × v = n (网格绕向一致朝外)
export const FACES = [
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
];

// 单个瓦片几何构建生成器: 采样循环每行 yield 一次 (主线程按帧预算续建; Worker 里直接跑到完成)
//   job = { face, level, tx, ty, a0, a1, b0, b1, size, cx, cy, cz, radius, snap, nb:[4 条边的邻瓦片层级] }
//   env = { R, seg, world, coastMask }  (coastMask 仅 cellKm>2 km 的粗瓦片需要; Worker 只处理细瓦片)
// 返回 { pos, nor, col, idx, hMax, hMin, snap } (相对瓦片中心的局部坐标 Float32 + 索引 Uint32)
export function* buildTileGen(job, env) {
    const node = job;
    const seg = env.seg, N = seg + 1, R = env.R, world = env.world;
    const f = FACES[node.face];
    const n0 = f.n[0], n1 = f.n[1], n2 = f.n[2];
    const u0 = f.u[0], u1 = f.u[1], u2 = f.u[2];
    const v0 = f.v[0], v1 = f.v[1], v2 = f.v[2];
    const { a0, a1, b0, b1 } = node;
    const da = (a1 - a0) / seg, db = (b1 - b0) / seg;

    // 全网格 (含外扩 2 圈采样点 i,j ∈ [-2, seg+2]):
    //   最外圈供 3×3 高程平滑使用; 平滑后相邻瓦片在公共边上的结果一致 → 接缝吸附与法线都能对齐
    const PAD = 2, SW = seg + 5, G = SW * SW;
    const gAt = (i, j) => (j + PAD) * SW + (i + PAD);
    const ghRaw = new Float32Array(G);   // 原始高程 (钳制后)
    const gh = new Float32Array(G);      // 3×3 平滑后高程 (顶点位置 / 吸附 / 法线)
    // 单位方向用双精度: 半径 6371 km 时 float32 方向误差 (≈6e-8) 会带来 ±0.4 m 的径向抖动,
    // 而跑道面只抬离地面 0.16 m → 跑道内地形顶点会随机刺穿跑道面。
    const gd = new Float64Array(G * 3);  // 单位方向
    // 网格顶点坐标改为相对瓦片中心的局部坐标 (Float32 局部坐标精度 ~1e-5 m),
    // 由 mesh.position 以双精度平移回世界位置 → 消除 6371 km 量级下 float32 顶点位置的 0.5 m 量化台阶
    const ox = node.cx * R, oy = node.cy * R, oz = node.cz * R;
    const gp = new Float32Array(G * 3);  // 局部坐标 (相对瓦片中心)
    const nV = N * N;
    const pos = new Float32Array(nV * 3);
    const nor = new Float32Array(nV * 3);
    const col = new Float32Array(nV * 3);
    const rockOK = new Uint8Array(nV);
    const under = new Uint8Array(nV); // 海面以下 (或粗层宏观化为海) 的顶点
    const gU = new Uint8Array(G);     // 全网格水下标记 (含外扩圈)
    let gBand = null;                 // 粗层近岸混合带 (|sd| < 2.2 格距) 标记
    let gLF = null;                   // 粗层近岸带各顶点陆地占比 lf (带外 -1)
    // M13b: 每个网格点被"弦高抬升"烘进位置的高程量 (米). 顶点着色器据此在低空/近距时把抬升减掉:
    // 粗瓦片作为近处叶子与细邻瓦片混排时不再整片浮在真实地表之上形成"浅色悬空多边形"
    const vLift = new Float32Array(G);
    const coarse = node.size > 6e5;   // 全球/洲际粗层瓦片 (level ≤ ~3)
    const cellKm = node.size / seg / 1000; // 顶点间距 km
    // M4 远景海岸打磨:
    //  · softCoast: 中粗瓦片 (顶点间距 > 0.3 km) 在岸线处把陆地色向浅水色渐隐, 与海侧顶点的浅水色连续 →
    //    粗 LOD 采到碎岸时不再出现陆地绿/海水蓝逐顶点跳变的"点阵"
    //  · smoothH: 更粗的瓦片 (间距 > 2 km) 海岸带高程做 4 邻域平均, 让锯齿状海岸线在轮廓上也变柔和
    //  · smoothCol: 全球尺度 (tile > 1000 km) 顶点色 3×3 平滑, 必须带外环网格才能跨瓦片连续
    //    (旧实现用 clamp 贴边, 相邻瓦片边上的平滑值不一致 → 正对瓦片边界的矩形色块)
    const softCoast = cellKm > 0.3;
    const coastW = Math.max(1.2, cellKm * 0.8); // 岸线渐隐半宽 km
    const smoothH = coarse || cellKm > 2.0;
    const smoothCol = node.size > 1e6;
    const cG = smoothCol ? new Float32Array(G * 3) : null; // 全网格 (含外环) 线性色
    // 群岛/碎岸宏观化: 很粗的瓦片 (间距 > 2 km) 单点采样会把碎岛采成海陆逐点交替的"点阵",
    // 用近岸数据贴图的陆地掩码 (G 通道) 做盒式平均, 得到该顶点周围 cell 尺度的陆地占比 → 颜色按占比平滑过渡
    const cm = env.coastMask || null;
    const useMask = !!cm && cellKm > 2.0;
    if (useMask) { gBand = new Uint8Array(G); gLF = new Float32Array(G).fill(-1); }
    const mRadLat = useMask ? cellKm * 1.8 : 0;
    const landFracAt = (lat, lon) => {
      const W = cm.w, H = cm.h, g = cm.g;
      const fx = (lon + 180) / 360 * W, fy = (90 - lat) / 180 * H;
      const cosL = Math.max(0.12, Math.cos(lat * DEG));
      const rx = Math.min(28, Math.max(2, Math.round(mRadLat / ((360 / W) * 111.32 * cosL))));
      const ry = Math.min(28, Math.max(2, Math.round(mRadLat / ((180 / H) * 111.32))));
      const x0 = Math.round(fx) - rx, y0 = Math.round(fy) - ry;
      let s = 0, n = 0;
      for (let dy = -ry; dy <= ry; dy++) {
        const yy = y0 + dy; if (yy < 0 || yy >= H) continue;
        const row = yy * W;
        for (let dx = -rx; dx <= rx; dx++) {
          let xx = (x0 + dx) % W; if (xx < 0) xx += W;
          s += g[row + xx]; n++;
        }
      }
      return n ? s / (n * 255) : 0;
    };

    // 顶点色 (线性空间): 陆地 = 生态圈色 (近岸渐隐到浅水色); 海面 = 离岸距离浅水→深海; 冰盖保持原色
    const putColor = (g, k, s, sea, lat, lon) => {
      let cr, cg, cb;
      // 海侧基色 (按离岸距离 s.sd 从浅水青绿渐变到深海色; 不能用深度: 粗 LOD 一格就能从陆地跳到 900m 深海)
      const sh = 1 - smoothstep(10, 140, Math.max(0, s.sd));
      const sr = lerp(0.045, 0.165, sh), sg = lerp(0.15, 0.44, sh), sb = lerp(0.30, 0.52, sh);
      if (sea && s.biome !== 'ice') {
        cr = sr; cg = sg; cb = sb;
      } else {
        cr = s.r; cg = s.g; cb = s.b;
        if (softCoast && s.land && s.sd < 0) {
          const t = 1 - smoothstep(0, coastW, -s.sd);
          cr = lerp(cr, 0.165, t); cg = lerp(cg, 0.44, t); cb = lerp(cb, 0.52, t);
        }
      }
      if (useMask && s.sd > -cellKm * 2.2 && s.sd < cellKm * 2.2) {
        gBand[g] = 1;
        // 碎岸/群岛宏观化: 不再按单点采样在"陆色/海色"之间二选一跳变, 而是用顶点周围 cell 尺度的
        // 陆地占比 lf 做连续混合 (颜色只由 lf 决定, 与单点 sea 标志无关 —— 相邻顶点 lf 只差一点,
        // 颜色也只差一点, 海陆逐点交替的"点阵"被抹平)
        const lf = landFracAt(lat, lon);
        gLF[g] = lf;
        const f = smoothstep(0.28, 0.72, lf);
        // 陆侧基色: 海岸绿; 陆地顶点随 lf→1 渐变回自身群系色 (冰盖保持原色) → 与内侧正常陆地色衔接
        let lr = 0.225, lg = 0.375, lb = 0.29;
        if (s.land) {
          if (s.biome === 'ice') { lr = s.r; lg = s.g; lb = s.b; }
          else { const wb = smoothstep(0.72, 0.96, lf); lr = lerp(lr, s.r, wb); lg = lerp(lg, s.g, wb); lb = lerp(lb, s.b, wb); }
        }
        cr = lerp(sr, lr, f); cg = lerp(sg, lg, f); cb = lerp(sb, lb, f);
      }
      const r = Math.pow(cr, 2.2), g2 = Math.pow(cg, 2.2), b = Math.pow(cb, 2.2);
      if (cG) { const g3 = g * 3; cG[g3] = r; cG[g3 + 1] = g2; cG[g3 + 2] = b; }
      if (k >= 0) { const k3 = k * 3; col[k3] = r; col[k3 + 1] = g2; col[k3 + 2] = b; }
    };

    for (let j = -PAD; j <= seg + PAD; j++) {
      const b = b0 + db * j;
      for (let i = -PAD; i <= seg + PAD; i++) {
        const a = a0 + da * i;
        let px = n0 + u0 * a + v0 * b, py = n1 + u1 * a + v1 * b, pz = n2 + u2 * a + v2 * b;
        const il = 1 / Math.hypot(px, py, pz); px *= il; py *= il; pz *= il;
        const lat = Math.asin(clamp(py, -1, 1)) / DEG;
        const lon = Math.atan2(px, pz) / DEG;
        const g = gAt(i, j), g3 = g * 3;
        const inTile = i >= 0 && i <= seg && j >= 0 && j <= seg;
        let h;
        if (inTile || cG) {
          // 内部顶点全部采样; 外环仅在需要跨瓦片做色彩平滑 (全球粗层) 时也按同一规则采样,
          // 否则外环与邻片内部在同一位置的取值不同 → 相邻粗瓦片之间仍会出现矩形色块接缝
          const s = world.sample(lat, lon);
          h = s.h;
          if (smoothH && Math.abs(s.sd) < cellKm * 0.8) {
            // 粗层海岸带: 4 邻域高程平均 (宏观化), 抹掉小于顶点间距的海湾/群岛棋盘格
            let sum = h * 2;
            for (let q = 0; q < 4; q++) {
              const ia = a + (q === 0 ? da * 0.6 : q === 1 ? -da * 0.6 : 0);
              const jb = b + (q === 2 ? db * 0.6 : q === 3 ? -db * 0.6 : 0);
              let qx = n0 + u0 * ia + v0 * jb, qy = n1 + u1 * ia + v1 * jb, qz = n2 + u2 * ia + v2 * jb;
              const ql = 1 / Math.hypot(qx, qy, qz); qx *= ql; qy *= ql; qz *= ql;
              sum += world.heightAt(Math.asin(clamp(qy, -1, 1)) / DEG, Math.atan2(qx, qz) / DEG);
            }
            h = sum / 6;
          }
          const sea = !s.land || (coarse && h <= 0);
          if (inTile) {
            const k = j * N + i;
            putColor(g, k, s, sea, lat, lon);
            rockOK[k] = !sea && s.biome !== 'snow' && s.biome !== 'ice' ? 1 : 0;
            under[k] = sea ? 1 : 0;
            gU[g] = under[k];
          } else {
            putColor(g, -1, s, sea, lat, lon);
            gU[g] = h < 0 ? 1 : 0;
          }
        } else {
          h = world.heightAt(lat, lon);
          gU[g] = h < 0 ? 1 : 0;
        }
        // 水下几何: 钳在 [SEABED_MIN, SEA_TOP] (颜色仍按真实离岸距离着色)
        if (h < SEABED_MIN) h = SEABED_MIN;
        if (h < 0 && h > SEA_TOP) h = SEA_TOP;
        ghRaw[g] = h;
        gd[g3] = px; gd[g3 + 1] = py; gd[g3 + 2] = pz;
      }
      // 让出控制权: update() 根据剩余帧预算决定立刻续建还是留到下一帧
      yield;
    }

    // 全球尺度顶点色 3×3 平滑 (跨瓦片连续: 用含外环的 cG, 公共边上两片取到相同邻域)
    if (cG) {
      for (let j = 0; j <= seg; j++) {
        for (let i = 0; i <= seg; i++) {
          let rr = 0, gg = 0, bb = 0;
          for (let dj = -1; dj <= 1; dj++) {
            for (let di = -1; di <= 1; di++) {
              const q = gAt(i + di, j + dj) * 3;
              rr += cG[q]; gg += cG[q + 1]; bb += cG[q + 2];
            }
          }
          const k3 = (j * N + i) * 3;
          col[k3] = rr / 9; col[k3 + 1] = gg / 9; col[k3 + 2] = bb / 9;
        }
      }
    }

    // 3×3 高斯平滑 (1-2-1 核, 中心权 4):
    // 粗 LOD 下一座小岛/礁石可能只落在单个顶点上, 形成尖峰; 邻接细瓦片边吸附到粗边折线时
    // 被拉成放射状薄片扇。对全瓦片 (含相邻共享边) 统一平滑, 尖峰摊成平缓小丘, 且公共边逐位一致。
    {
      const K4 = 4, K2 = 2;
      for (let j = -1; j <= seg + 1; j++) {
        for (let i = -1; i <= seg + 1; i++) {
          const g = gAt(i, j);
          const s = ghRaw[g] * K4 +
            (ghRaw[g - 1] + ghRaw[g + 1] + ghRaw[g - SW] + ghRaw[g + SW]) * K2 +
            (ghRaw[g - SW - 1] + ghRaw[g - SW + 1] + ghRaw[g + SW - 1] + ghRaw[g + SW + 1]);
          gh[g] = s * 0.0625;
        }
      }
    }
    // M6: 记录本瓦片地形高程范围 (供视锥剔除的包围球抬升); 仅统计瓦片内部顶点
    {
      let hMx = -1e9, hMn = 1e9;
      for (let j = 0; j <= seg; j++) {
        for (let i = 0; i <= seg; i++) {
          const h = gh[gAt(i, j)];
          if (h > hMx) hMx = h;
          if (h < hMn) hMn = h;
        }
      }
      node.hMax = hMx; node.hMin = hMn;
    }
    // 粗层陆地"弦高抬升" (仅 useMask 粗瓦片):
    // 地形三角面是平面, 三个顶点即使都在 +50 m, 边长 94 km 的三角内部也会下沉 L²/(4R) ≈ 350 m
    // 到海面球 (弦高仅 ~30 m) 以下, 半透明海面从弦底穿出 → 沿海一簇簇深蓝圆点。
    // 把粗瓦片上的陆地顶点抬到 +sagLift (弦高 + 深度余量) 之上, 海面不再穿过陆地低地;
    // 海面下的顶点 (浅海/深海床) 一律保持原位由半透明海面覆盖 (若连浅海甚至深海床也抬上来,
    // 地形会盖住海面, 或在海岸外露出一圈色不匹配的"灰蓝台地")。
    //  · 弦高: 直角等腰三角 (直角边 L=格距) 外接圆半径 L/√2 → 弦高 = (L²/2)/(2R) = L²/(4R)
    //  · 深度余量 60 + 12·格距(km): 轨道距离下对数深度缓冲分辨率很粗 (软件渲染实测 12,000 km 处
    //    需数百米), 余量不够时海面在深度比较中会"胜过"略高于它的地形 → 仍出现零星深蓝圆点。
    //    粗瓦片只在高空出现, 抬升 1~1.6 km 在轨道尺度上不可见。
    //  · 判定用瓦片自身的 sea 标志 (under) 而非平滑后高程: 低洼海岸被 3×3 平滑拉到海面以下时
    //    按 h>0 判定会漏抬 → 陆地顶点沉在海面下又被海面盖成深蓝圆点。
    const sagLift = 60 + cellKm * 12 + Math.pow(cellKm * 1000, 2) / (3.2 * R);
    if (useMask) {
      for (let j = -1; j <= seg + 1; j++) {
        for (let i = -1; i <= seg + 1; i++) {
          const g = gAt(i, j), h = gh[g];
          const inT = i >= 0 && i <= seg && j >= 0 && j <= seg;
          // 混成岸边 (带内陆地占比 > 0.22 的浅海顶点) 也一并抬成混合色台地: 可见的海陆边界
          // 从逐顶点二值的锯齿改到 lf 等值线 (盒式平均量) 上, 远看海岸线更连贯
          const isLandV = inT ? (!under[j * N + i] || gLF[g] > 0.22) : (h > 0);
          // M13: 陆地顶点统一整体抬升 sagLift (含高于 sagLift 的山地与湖面) → 整片瓦片相对真实地表等量抬高,
          // 作为飞行兜底网格时按同一量下沉即可精确回到海面之上一点, 不会出现'湖泊/高山凸出成亮色多边形'
          if (isLandV) { gh[g] = h + sagLift; vLift[g] = sagLift; }
        }
      }
    }
    // 粗层近岸带顶点色再做一次 3×3 高斯平滑 (1-2-1 核): 单靠 lf 采样, 相邻顶点仍可能有 0.2 级的占比抖动,
    // 混色后表现为零星深蓝/黄绿圆点; 平滑后残差被摊到邻域, 海岸成为连续柔和的色带
    if (gBand) {
      const col2 = new Float32Array(col);
      const W4 = 4, W2 = 2;
      for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
          if (!gBand[gAt(i, j)]) continue;
          const jm = Math.max(0, j - 1), jp = Math.min(N - 1, j + 1), im = Math.max(0, i - 1), ip = Math.min(N - 1, i + 1);
          const kk = [j * N + im, j * N + i, j * N + ip, jm * N + i, jp * N + i, jm * N + im, jm * N + ip, jp * N + im, jp * N + ip];
          const ww = [W2, W4, W2, W2, W2, 1, 1, 1, 1];
          let r = 0, g2 = 0, b = 0;
          for (let q = 0; q < 9; q++) { const c3 = kk[q] * 3, w = ww[q]; r += col[c3] * w; g2 += col[c3 + 1] * w; b += col[c3 + 2] * w; }
          col2[(j * N + i) * 3] = r / 16; col2[(j * N + i) * 3 + 1] = g2 / 16; col2[(j * N + i) * 3 + 2] = b / 16;
        }
      }
      col.set(col2);
    }
    // 顶点世界坐标 (平滑高程)
    for (let j = -1; j <= seg + 1; j++) {
      for (let i = -1; i <= seg + 1; i++) {
        const g = gAt(i, j), g3 = g * 3, rr = R + gh[g];
        gp[g3] = gd[g3] * rr - ox; gp[g3 + 1] = gd[g3 + 1] * rr - oy; gp[g3 + 2] = gd[g3 + 2] * rr - oz;
      }
    }

    // M23: 不再做"邻瓦片更粗 → 本边顶点吸附到粗瓦片折线"(旧机制要求邻接层级一变就整片重建 →
    // 飞行中 LOD 边界不断移动 = 持续重建风暴 + 新网格与旧网格换装闪烁). 接缝改由每条边自带的
    // 下垂裙边 (skirt) 吸收: 相邻瓦片层级不同时, 高差缝隙被裙边盖住, 瓦片几何只由自身 (face,level,tx,ty) 决定,
    // 建好即永久有效 (与邻居无关) → 无重建、无 churn.
    // 法线 (中心差分, 朝外) + 陡坡混入岩色 + 写入紧凑顶点缓冲
    // 临水一格的陆地顶点不混岩色: 粗 LOD 下海岸山崖的岩色顶点会在海面扇形插值出锯齿黑齿
    const skirtD = Math.min(600, Math.max(10, node.size * 0.08)); // 裙边垂深 (m): 覆盖相邻层级/跨级的高差 (M23b 0.05→0.08)
    const nVS = nV + 4 * N;                                       // 网格顶点 + 4 条边的裙底顶点
    const alift = new Float32Array(nVS); // M13b: 每顶点烘入的抬升量 (供顶点着色器按相机高度扣除)
    const aoArr = new Float32Array(nVS); // M26: 烘入顶点环境光遮蔽/曲率明暗 (山谷更暗/山脊更亮, 零运行时开销)
    const uvA = new Float32Array(nVS * 2); // M22a: 瓦片内 0..1 参数化 (细节烘焙贴图采样用)
    const posS = new Float32Array(nVS * 3);
    const norS = new Float32Array(nVS * 3);
    const colS = new Float32Array(nVS * 3);
    posS.set(pos); norS.set(nor); colS.set(col);
    for (let j = 0; j <= seg; j++) {
      for (let i = 0; i <= seg; i++) {
        const k = j * N + i, k3 = k * 3, g = gAt(i, j), g3 = g * 3;
        const gl = (g - 1) * 3, gr = (g + 1) * 3, gu = (g - SW) * 3, gb = (g + SW) * 3;
        const ax = gp[gr] - gp[gl], ay = gp[gr + 1] - gp[gl + 1], az = gp[gr + 2] - gp[gl + 2];
        const bx = gp[gb] - gp[gu], by = gp[gb + 1] - gp[gu + 1], bz = gp[gb + 2] - gp[gu + 2];
        let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        let nl = Math.hypot(nx, ny, nz);
        if (nl < 1e-12) { nx = gd[g3]; ny = gd[g3 + 1]; nz = gd[g3 + 2]; nl = 1; }
        nx /= nl; ny /= nl; nz /= nl;
        if (nx * gd[g3] + ny * gd[g3 + 1] + nz * gd[g3 + 2] < 0) { nx = -nx; ny = -ny; nz = -nz; }
        if (under[k] || (gU[g - 1] | gU[g + 1] | gU[g - SW] | gU[g + SW])) {
          // 水下顶点与临水一格顶点法线取径向朝上:
          // 否则近岸骤降让法线陡倾, 与水下径向法线插值跨过背光区, 沿海岸出现锯齿状黑齿
          nx = gd[g3]; ny = gd[g3 + 1]; nz = gd[g3 + 2];
        }
        // 陡坡岩色改由片元着色器逐像素计算 (TERRAIN_NORMAL_INJECT), 顶点级不再混岩色
        norS[k3] = nx; norS[k3 + 1] = ny; norS[k3 + 2] = nz;
        posS[k3] = gp[g3]; posS[k3 + 1] = gp[g3 + 1]; posS[k3 + 2] = gp[g3 + 2];
        alift[k] = vLift[g];
        // M26 曲率 AO: 3×3 拉普拉斯 (中心 - 邻域均值)/格距 → 无量纲凹度; 谷地正(暗)、山脊负(亮)
        {
          const gL = gAt(i - 1, j), gR = gAt(i + 1, j), gU = gAt(i, j - 1), gD = gAt(i, j + 1);
          const gUL = gAt(i - 1, j - 1), gUR = gAt(i + 1, j - 1), gDL = gAt(i - 1, j + 1), gDR = gAt(i + 1, j + 1);
          const lap = (gh[gL] + gh[gR] + gh[gU] + gh[gD]) * 0.25 + (gh[gUL] + gh[gUR] + gh[gDL] + gh[gDR]) * 0.125 - gh[g] * 1.5;
          const cav = lap / Math.max(1, node.size / seg);
          aoArr[k] = 1.0 - Math.max(-0.16, Math.min(0.40, cav * 1.35));
        }
        uvA[k * 2] = i / seg; uvA[k * 2 + 1] = j / seg;
      }
    }
    // 裙底顶点: 复制每条边界的顶点位置沿径向向下垂 skirtD; 颜色/uv/抬升量与边界顶点一致
    const edgeTop = (e, t) => (e === 0 ? t : e === 1 ? t * N + seg : e === 2 ? seg * N + t : t * N);
    for (let e = 0; e < 4; e++) {
      for (let t = 0; t <= seg; t++) {
        const i = e === 1 ? seg : e === 3 ? 0 : t;
        const j = e === 0 ? 0 : e === 2 ? seg : t;
        const g = gAt(i, j), g3 = g * 3, kTop = edgeTop(e, t), kS3 = (nV + e * N + t) * 3;
        const rr = R + gh[g] - skirtD;
        posS[kS3] = gd[g3] * rr - ox; posS[kS3 + 1] = gd[g3 + 1] * rr - oy; posS[kS3 + 2] = gd[g3 + 2] * rr - oz;
        norS[kS3] = gd[g3]; norS[kS3 + 1] = gd[g3 + 1]; norS[kS3 + 2] = gd[g3 + 2];
        const c3 = kTop * 3;
        colS[kS3] = col[c3]; colS[kS3 + 1] = col[c3 + 1]; colS[kS3 + 2] = col[c3 + 2];
        alift[nV + e * N + t] = vLift[g];
        aoArr[nV + e * N + t] = aoArr[edgeTop(e, t)];
        uvA[(nV + e * N + t) * 2] = i / seg; uvA[(nV + e * N + t) * 2 + 1] = j / seg;
      }
    }

    // M22a: 细节噪声烘焙贴图 (生成器内分块 yield, worker/主线程共用同一分帧语义)
    const baked = yield* bakeTileTexGen(node, R, world);

    const idx = new Uint32Array(seg * seg * 6 + 4 * seg * 6);
    let p = 0;
    for (let j = 0; j < seg; j++) {
      for (let i = 0; i < seg; i++) {
        const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
        idx[p++] = a; idx[p++] = b; idx[p++] = c;
        idx[p++] = b; idx[p++] = d; idx[p++] = c;
      }
    }
    // 裙边三角: 朝瓦片外侧成面 (e=0 -v / e=1 +u / e=2 +v / e=3 -u)
    for (let e = 0; e < 4; e++) {
      const flip = e === 2 || e === 3;
      for (let t = 0; t < seg; t++) {
        const ta = edgeTop(e, t), tb = edgeTop(e, t + 1), ba = nV + e * N + t, bb = ba + 1;
        if (!flip) { idx[p++] = ta; idx[p++] = ba; idx[p++] = tb; idx[p++] = ba; idx[p++] = bb; idx[p++] = tb; }
        else { idx[p++] = ta; idx[p++] = tb; idx[p++] = ba; idx[p++] = ba; idx[p++] = tb; idx[p++] = bb; }
      }
    }

    return { pos: posS, nor: norS, col: colS, idx, lift: alift, ao: aoArr, uv: uvA, texA: baked.texA, texB: baked.texB, hMax: node.hMax, hMin: node.hMin, snap: 0, sagLift: useMask ? sagLift : 0 };
  }
