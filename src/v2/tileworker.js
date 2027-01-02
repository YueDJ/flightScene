// 山海界 v2 · 瓦片构建 Worker
import { createTileGen } from './tilegen.js';

let gen = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') {
    try {
      gen = createTileGen(m.cfg, m.seg);
      self.postMessage({ type: 'ready' });
    } catch (err) {
      self.postMessage({ type: 'fail', err: String(err && err.message || err) });
    }
    return;
  }
  if (m.type === 'build' && gen) {
    try {
      const res = gen.build(m.face, m.level, m.tx, m.ty);
      self.postMessage({ type: 'built', id: m.id, res }, [res.pos.buffer, res.nor.buffer, res.col.buffer, res.idx.buffer]);
    } catch (err) {
      self.postMessage({ type: 'fail', id: m.id, err: String(err && err.message || err) });
    }
  }
};
