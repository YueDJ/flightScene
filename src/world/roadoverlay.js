// 山海界 · 矢量乡道网叠加 (M14)
// 以机场 + 地点为节点, 在 320 km 内连接最近的 2 个邻点 (大圆航线), 沿地表每 ~140 m 采样高程生成 14 m 宽的路面带:
//   · 仅绘制陆地段 (高程 > 0.5 m), 遇海断开 (渡口不画桥)
//   · 进入起降点 900 m 范围时并入场坪高度 (与整平后的跑道区衔接)
//   · 高程 5 点滑动平均, 避免贴地路面随地形采样抖动
//   · Lambert 材质 + polygonOffset 防与地形 z-fighting, 自动受场景雾影响
import * as THREE from 'three';

const DEG = Math.PI / 180;
const R2D = 180 / Math.PI;
const dirOf = (lat, lon) => { const a = lat * DEG, b = lon * DEG, c = Math.cos(a); return { x: c * Math.sin(b), y: Math.sin(a), z: c * Math.cos(b) }; };

function slerp(a, b, t, out) {
  let d = a.x * b.x + a.y * b.y + a.z * b.z;
  d = Math.max(-1, Math.min(1, d));
  const om = Math.acos(d);
  if (om < 1e-6) { out.x = a.x; out.y = a.y; out.z = a.z; return out; }
  const s = Math.sin(om), w0 = Math.sin((1 - t) * om) / s, w1 = Math.sin(t * om) / s;
  out.x = a.x * w0 + b.x * w1; out.y = a.y * w0 + b.y * w1; out.z = a.z * w0 + b.z * w1;
  return out;
}

export function createRoadOverlay(world) {
  const R = world.radiusKm * 1000;
  const group = new THREE.Group();
  group.name = 'road-overlay';
  const mat = new THREE.MeshLambertMaterial({
    color: new THREE.Color(0.185, 0.175, 0.158), side: THREE.DoubleSide,
    polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
  mat.name = 'shanhai-road';
  // 节点: 机场 + 地点
  const nodes = [];
  for (const a of (world.config.airports || [])) nodes.push({ id: 'a:' + a.id, lat: a.lat, lon: a.lon, d: dirOf(a.lat, a.lon) });
  for (const p of (world.config.places || [])) {
    if (p.type === 'landmark') continue; // 神木/祭台/双阙非聚落, 不通车马
    nodes.push({ id: 'p:' + p.id, lat: p.lat, lon: p.lon, d: dirOf(p.lat, p.lon) });
  }
  // 边: 每个节点连最近 2 个邻点 (<= 320 km)
  const seen = new Set(), edges = [];
  const MAXKM = 2800;
  for (let i = 0; i < nodes.length; i++) {
    const cand = [];
    for (let j = 0; j < nodes.length; j++) {
      if (i === j) continue;
      const a = nodes[i].d, b = nodes[j].d;
      const km = Math.acos(Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z))) * world.radiusKm;
      if (km <= MAXKM) cand.push({ j, km });
    }
    cand.sort((u, v) => u.km - v.km);
    for (let k = 0; k < Math.min(2, cand.length); k++) {
      const j = cand[k].j;
      const key = i < j ? i + '-' + j : j + '-' + i;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({ a: nodes[i], b: nodes[j], km: cand[k].km });
    }
  }
  const pads = world.pads || [];
  const tmp = { x: 0, y: 0, z: 0 };
  let totalVerts = 0;
  for (const e of edges) {
    const n = Math.max(8, Math.ceil(e.km * 1000 / 520));
    const pts = [];
    // 大圆法向 (垂直路线的恒定侧向): 给长路加柔和摆动 (端点归零), 避免千公里直线横切地形
    const a0 = e.a.d, b0 = e.b.d;
    let nx = a0.y * b0.z - a0.z * b0.y, ny = a0.z * b0.x - a0.x * b0.z, nz = a0.x * b0.y - a0.y * b0.x;
    const nl = Math.hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
    const hsh = (e.a.id.length * 7 + e.b.id.length * 13 + Math.round(e.km)) % 97;
    const A1 = Math.min(16, e.km * 0.014), A2 = A1 * 0.38;
    const k1 = 1.4 + (hsh % 5) * 0.27, k2 = 3.6 + (hsh % 3) * 0.55, ph = hsh * 0.7;
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      slerp(a0, b0, t, tmp);
      let x = tmp.x, y = tmp.y, z = tmp.z;
      const env = Math.sin(Math.PI * t);
      const off = (A1 * Math.sin(2 * Math.PI * k1 * t + ph) + A2 * Math.sin(2 * Math.PI * k2 * t + ph * 1.7)) * env; // km
      if (Math.abs(off) > 1e-4) {
        const dlt = off / world.radiusKm, cd = Math.cos(dlt), sd = Math.sin(dlt);
        const xx = x * cd + nx * sd, yy = y * cd + ny * sd, zz = z * cd + nz * sd;
        const l = Math.hypot(xx, yy, zz) || 1; x = xx / l; y = yy / l; z = zz / l;
      }
      const lat = Math.asin(Math.max(-1, Math.min(1, y))) * R2D, lon = Math.atan2(x, z) * R2D;
      let h = world.heightAt(lat, lon);
      // 起降点场坪内并入场坪高度
      for (const P of pads) {
        const dt = x * P.cx + y * P.cy + z * P.cz;
        const ang = Math.acos(Math.max(-1, Math.min(1, dt))) * R;
        if (ang < 900) h = Math.max(h, P.h);
      }
      pts.push({ x, y, z, h });
    }
    // 5 点滑动平均
    for (let i = 0; i < pts.length; i++) {
      let s = 0, c = 0;
      for (let k = -2; k <= 2; k++) { const q = pts[i + k]; if (q) { s += q.h; c++; } }
      pts[i].hs = s / c;
    }
    // 连续陆地段 → ribbon
    const w = 7.0; // 半宽 m
    let run = [];
    const flush = () => {
      if (run.length < 2) { run = []; return; }
      const m = run.length;
      const pos = new Float32Array(m * 2 * 3), idx = new Uint32Array((m - 1) * 6);
      for (let i = 0; i < m; i++) {
        const p = run[i];
        const q1 = run[Math.min(m - 1, i + 1)], q0 = run[Math.max(0, i - 1)];
        let tx = q1.x - q0.x, ty = q1.y - q0.y, tz = q1.z - q0.z;
        const tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;
        let sx = ty * p.z - tz * p.y, sy = tz * p.x - tx * p.z, sz = tx * p.y - ty * p.x;
        const sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;
        // M23: 抬升 0.55→1.1 m —— 路面按解析高程贴合, 而地形网格是 3×3 平滑后的插值面, 两者可差米级 →
        // 旧高度下路面被地形断断续续盖住, 远看是一条"忽隐忽现的虚线". 抬 1.1 m 在远距不可见, 近距贴地更连续.
        const rr = R + p.hs + 1.1, ang = w / R, ca = Math.cos(ang), sa = Math.sin(ang);
        for (let k = 0; k < 2; k++) {
          const sg = k === 0 ? 1 : -1;
          let dx = p.x * ca + sx * sa * sg, dy = p.y * ca + sy * sa * sg, dz = p.z * ca + sz * sa * sg;
          const dl = Math.hypot(dx, dy, dz) || 1;
          const o = (i * 2 + k) * 3;
          pos[o] = dx / dl * rr; pos[o + 1] = dy / dl * rr; pos[o + 2] = dz / dl * rr;
        }
      }
      let t = 0;
      for (let i = 0; i < m - 1; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; idx[t++] = a; idx[t++] = b; idx[t++] = c; idx[t++] = b; idx[t++] = d; idx[t++] = c; }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setIndex(new THREE.BufferAttribute(idx, 1));
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = 'road-' + e.a.id + '-' + e.b.id;
      mesh.renderOrder = 1;
      // M23: 去掉 frustumCulled=false —— 383 段路每帧无条件提交 (占全部 draw call 的 60%); 现在按各自包围球视锥剔除
      group.add(mesh);
      totalVerts += m * 2;
      run = [];
    };
    for (const p of pts) {
      if (p.h > 0.5 && p.hs > 0.5) run.push(p); else flush();
    }
    flush();
  }
  group.userData.edges = edges.length;
  group.userData.verts = totalVerts;
  return group;
}
