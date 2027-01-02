// 山海界 v2 · 瓦片几何生成（Worker / 主线程共用）
// 与旧版 planetview/tilebuild 的关键区别：
//   · 不再烘焙每瓦片贴图 / 每瓦片材质（v2 的细节走共享 detail 贴图）
//   · 瓦片网格 16×16（旧 24×24），只带 裙边 与 顶点色/法线；不做弦高抬升/AO/canvas 掩码
//   · 采样世界 = 现有确定性 worldgen（数据只有 world.json + 世界模块，无需为全星球预烘多级瓦片）
import { createWorld } from '../world/worldgen.js';

const DEG = Math.PI / 180;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
// 立方球 6 面基: n 面法向, u/v 切向, 满足 u × v = n（与旧版 tilebuild 完全一致 → 与旧世界同构）
export const FACES = [
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
];
export const V2_SEG = 16;
// 与 forest.js 完全同式的林斑场 (6 平面波) → 地表"林下阴影/深色林地板"与三维树严格对齐
function sstep(a, b, x) { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
function twWood(x, y, z) {
  let v = 0.5;
  v += 0.1395 * Math.sin(x * 0.0027837 + y * 0.0021551 + z * 0.0027837 + 0.700);
  v += 0.1163 * Math.sin(x * -0.0046989 + y * 0.0023164 + z * 0.0040371 + 2.100);
  v += 0.0930 * Math.sin(x * 0.0027433 + y * -0.0074460 + z * 0.0057805 + 4.000);
  v += 0.0698 * Math.sin(x * 0.0121438 + y * 0.0032188 + z * -0.0074619 + 1.200);
  v += 0.0465 * Math.sin(x * -0.0075637 + y * -0.0126061 + z * 0.0149173 + 5.300);
  v += 0.0372 * Math.sin(x * 0.0164543 + y * -0.0131635 + z * -0.0212410 + 3.300);
  return sstep(0.48, 0.74, v);
}
// 瓦片索引模板 (所有瓦片顶点数/拓扑一致 → 一个模板 + 顶点偏移即得任意槽位索引; 供 v2 合并批次共享索引)
export function tileIndexTemplate(seg = V2_SEG) {
  const N = seg + 1, ipt = seg * seg * 6 + 4 * seg * 6;
  const idx = new Uint32Array(ipt);
  let q = 0;
  for (let j = 0; j < seg; j++) for (let i = 0; i < seg; i++) {
    const a = j * N + i, b = a + 1, c = a + N, d = c + 1;
    idx[q++] = a; idx[q++] = b; idx[q++] = c; idx[q++] = b; idx[q++] = d; idx[q++] = c;
  }
  const nV = N * N;
  const edgeIdx = (e, t) => (e === 0 ? t : e === 1 ? t * N + seg : e === 2 ? seg * N + t : t * N);
  for (let e = 0; e < 4; e++) {
    const base = nV + e * N;
    for (let t = 0; t < seg; t++) {
      const a = base + t, b = a + 1, c = edgeIdx(e, t), d = edgeIdx(e, t + 1);
      idx[q++] = c; idx[q++] = d; idx[q++] = a; idx[q++] = d; idx[q++] = b; idx[q++] = a;
    }
  }
  return idx;
}

export function createTileGen(cfg, seg = V2_SEG) {
  const world = createWorld(cfg);
  const R = (world.radiusKm || 6371) * 1000;
  const N = seg + 1;          // 每边顶点数
  const G = seg + 3;          // 含 1 圈 pad（法线用）
  const gh = new Float64Array(G * G);       // 高度
  const gx = new Float64Array(G * G), gy = new Float64Array(G * G), gz = new Float64Array(G * G); // 单位方向
  const gLat = new Float64Array(G * G), gLon = new Float64Array(G * G);

  function build(face, level, tx, ty) {
    const f = FACES[face];
    const n0 = f.n[0], n1 = f.n[1], n2 = f.n[2];
    const u0 = f.u[0], u1 = f.u[1], u2 = f.u[2];
    const v0 = f.v[0], v1 = f.v[1], v2 = f.v[2];
    const span = 2 / (1 << level);
    const a0 = -1 + tx * span, b0 = -1 + ty * span;
    const da = span / seg, db = span / seg;
    // 瓦片中心 (level, tx, ty 的中点)
    const am = a0 + span * 0.5, bm = b0 + span * 0.5;
    let cwx = n0 + u0 * am + v0 * bm, cwy = n1 + u1 * am + v1 * bm, cwz = n2 + u2 * am + v2 * bm;
    const cl = Math.hypot(cwx, cwy, cwz); cwx /= cl; cwy /= cl; cwz /= cl;
    const cxW = cwx * R, cyW = cwy * R, czW = cwz * R;
    // 采样 G×G (含 pad)
    for (let j = -1; j <= seg + 1; j++) {
      const b = b0 + db * j, rb = (j + 1) * G;
      for (let i = -1; i <= seg + 1; i++) {
        const a = a0 + da * i;
        let x = n0 + u0 * a + v0 * b, y = n1 + u1 * a + v1 * b, z = n2 + u2 * a + v2 * b;
        const il = 1 / Math.hypot(x, y, z); x *= il; y *= il; z *= il;
        const g = rb + (i + 1);
        const lat = Math.asin(clamp(y, -1, 1)) * 180 / Math.PI, lon = Math.atan2(x, z) * 180 / Math.PI;
        gx[g] = x; gy[g] = y; gz[g] = z; gLat[g] = lat; gLon[g] = lon;
        let h = world.heightAt(lat, lon);
        if (h < -90) h = -90;               // 深海床压平（洋面另有海水球）
        gh[g] = h;
      }
    }
    const nV = N * N;
    const SK = 4 * N;                        // 4 条裙边各 N 顶点
    const totV = nV + SK;
    const pos = new Float32Array(totV * 3);
    const nor = new Float32Array(totV * 3);
    const col = new Float32Array(totV * 3);
    let hMax = -1e9, hMin = 1e9;
    const cdir = [cwx, cwy, cwz];
    // 内顶点: 先采样世界 (含水体), 把河/湖湿区顶点压到水面以下 1.6m → 粗网格插值不再穿出水面
    const nV2 = N * N;
    const sCol = new Float32Array(nV2 * 3);
    const sLand = new Uint8Array(nV2);
    for (let j = 0; j <= seg; j++) {
      for (let i = 0; i <= seg; i++) {
        const g = (j + 1) * G + (i + 1);
        const k = j * N + i;
        const sm = world.sample(gLat[g], gLon[g]);
        if (sm.land && sm.water === sm.water) {
          const lim = sm.water - 1.6;
          if (gh[g] > lim) gh[g] = lim;
        }
        sLand[k] = sm.land ? 1 : 0;
        sCol[k * 3] = sm.r; sCol[k * 3 + 1] = sm.g; sCol[k * 3 + 2] = sm.b;
      }
    }
    for (let j = 0; j <= seg; j++) {
      for (let i = 0; i <= seg; i++) {
        const g = (j + 1) * G + (i + 1);
        const h = gh[g];
        if (h > hMax) hMax = h; if (h < hMin) hMin = h;
        const k = j * N + i;
        const wx = gx[g] * (R + h), wy = gy[g] * (R + h), wz = gz[g] * (R + h);
        pos[k * 3] = wx - cxW; pos[k * 3 + 1] = wy - cyW; pos[k * 3 + 2] = wz - czW;
        // 法线: 邻点世界坐标差 → 切平面法线
        const gr = g + 1, gl = g - 1, gu = g + G, gd = g - G;
        const rx = gx[gr] * (R + gh[gr]) - gx[gl] * (R + gh[gl]);
        const ry = gy[gr] * (R + gh[gr]) - gy[gl] * (R + gh[gl]);
        const rz = gz[gr] * (R + gh[gr]) - gz[gl] * (R + gh[gl]);
        const ux = gx[gu] * (R + gh[gu]) - gx[gd] * (R + gh[gd]);
        const uy = gy[gu] * (R + gh[gu]) - gy[gd] * (R + gh[gd]);
        const uz = gz[gu] * (R + gh[gu]) - gz[gd] * (R + gh[gd]);
        // right × up = outward (u × v = n)
        let nx = ry * uz - rz * uy, ny = rz * ux - rx * uz, nz = rx * uy - ry * ux;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nor[k * 3] = nx / nl; nor[k * 3 + 1] = ny / nl; nor[k * 3 + 2] = nz / nl;
        let cr = Math.pow(Math.pow(Math.max(0, sCol[k * 3]), 2.2), 0.85);
        let cg = Math.pow(Math.pow(Math.max(0, sCol[k * 3 + 1]), 2.2), 0.85);
        let cb = Math.pow(Math.pow(Math.max(0, sCol[k * 3 + 2]), 2.2), 0.85);
        // 轻微去饱和
        const lum = 0.2126 * cr + 0.7152 * cg + 0.0722 * cb;
        cr = lum + (cr - lum) * 0.93; cg = lum + (cg - lum) * 0.93; cb = lum + (cb - lum) * 0.93;
        // 林下深色 (与 forest/twForest 同式)
        if (sLand[k]) {
          const wc = twWood(wx, wy, wz);
          const fk = 1 - 0.19 * wc;
          cr *= fk * (1 - 0.03 * wc); cg *= fk; cb *= fk * (1 + 0.04 * wc);
        }
        col[k * 3] = cr; col[k * 3 + 1] = cg; col[k * 3 + 2] = cb;
      }
    }
    // 裙边: 4 边复制下垂 (沿径向向内 skirtD) → 吸收相邻层级高差
    const skirtD = clamp(span * (Math.PI / 2) * R * 0.05, 8, 420);
    const edgeIdx = (e, t) => (e === 0 ? t : e === 1 ? t * N + seg : e === 2 ? seg * N + t : t * N);
    for (let e = 0; e < 4; e++) {
      const base = nV + e * N;
      for (let t = 0; t <= seg; t++) {
        const k = edgeIdx(e, t), k2 = base + t;
        pos[k2 * 3] = pos[k * 3] - cdir[0] * skirtD;
        pos[k2 * 3 + 1] = pos[k * 3 + 1] - cdir[1] * skirtD;
        pos[k2 * 3 + 2] = pos[k * 3 + 2] - cdir[2] * skirtD;
        nor[k2 * 3] = nor[k * 3]; nor[k2 * 3 + 1] = nor[k * 3 + 1]; nor[k2 * 3 + 2] = nor[k * 3 + 2];
        col[k2 * 3] = col[k * 3]; col[k2 * 3 + 1] = col[k * 3 + 1]; col[k2 * 3 + 2] = col[k * 3 + 2];
      }
    }
    return { pos, nor, col, hMax, hMin, cx: cxW, cy: cyW, cz: czW, skirtD };
  }
  return { build, R, seg };
}
export function tileSize(level) { return (Math.PI / 2) * 6371000 * 0.9 / (1 << level); }
