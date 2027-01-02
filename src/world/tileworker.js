// 山海界 · 地形瓦片构建 Worker (M13)
// 与主线程共用 tilebuild.js 的 buildTileGen: 在后台线程并行采样细瓦片 (level >= 8, 无需海岸掩码),
// 主线程只负责按优先级派发任务与把结果包装成 three 几何 → 飞行/加载时不再被采样阻塞。
import { createWorld } from './worldgen.js';
import { buildTileGen } from './tilebuild.js';

let env = null;

self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    const world = createWorld(m.cfg);
    env = { R: m.R, seg: m.seg, world, coastMask: m.coastMask || null };
    self.postMessage({ type: 'ready', wid: m.wid });
    return;
  }
  if (m.type === 'build') {
    try {
      const it = buildTileGen(m.job, env);
      let r = it.next();
      while (!r.done) r = it.next();
      const res = r.value;
      self.postMessage({ type: 'built', wid: m.wid, id: m.id, res }, [res.pos.buffer, res.nor.buffer, res.col.buffer, res.idx.buffer, res.lift.buffer, res.ao.buffer, res.uv.buffer, res.texA.buffer, res.texB.buffer]);
    } catch (err) {
      self.postMessage({ type: 'fail', wid: m.wid, id: m.id, msg: String((err && err.message) || err) });
    }
  }
};
