// 场景包模块注册表 (M10 · 构建分包用; M11 起支持 src/v2 内模块)
// · Vite 开发/构建时: import.meta.glob 被静态变换为「每个场景模块一个懒加载函数」→ 构建产出独立 chunk, 只在使用时加载
// · 原生静态服务器 (python -m http.server 等, 无 Vite): import.meta.glob 不存在 → loaders 为 null,
//   SceneManager 回退到按清单 module 路径做原生 dynamic import
// 新增场景包: scenes.json 加一行 + 将模块路径加入下方数组
const PACK_PATHS = [
  './water.js',
  './steam.js',
  './birds.js',
  '../world/airstrip.js',
  '../world/settlements.js',
  '../world/landmarks.js',
  '../world/riveroverlay.js',
  '../world/roadoverlay.js',
];
let loaders = null;
try {
  loaders = import.meta.glob([
    './water.js',
    './steam.js',
    './birds.js',
    '../world/airstrip.js',
    '../world/settlements.js',
    '../world/landmarks.js',
    '../world/riveroverlay.js',
    '../world/roadoverlay.js',
  ]);
} catch (_) { loaders = null; }

const norm = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\.\.\//, '').replace(/^src\//, '').replace(/^v2\//, '').replace(/^world\//, '');
const _keys = PACK_PATHS.map((p) => ({ raw: p, key: norm(p) }));

export function packLoader(modulePath) {
  if (!loaders) return null;
  const want = norm(modulePath).replace(/^v2\//, '');
  for (const k of _keys) { if (k.key === want) return loaders[k.raw] || null; }
  return null;
}
