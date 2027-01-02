// 场景包模块注册表 (M10 · 构建分包用)
// · Vite 开发/构建时: import.meta.glob 被静态变换为「每个场景模块一个懒加载函数」→ 构建产出独立 chunk, 只在使用时加载
// · 原生静态服务器 (python -m http.server 等, 无 Vite): import.meta.glob 不存在 → loaders 为 null,
//   SceneManager 回退到按清单 module 路径做原生 dynamic import
// 新增场景包: scenes.json 加一行 + 将模块路径加入下方数组
const PACK_PATHS = [
  '../world/airstrip.js',
  '../world/settlements.js',
  '../world/landmarks.js',
  '../world/riveroverlay.js',
  '../world/roadoverlay.js',
];
let loaders = null;
try {
  // eslint-disable-next-line no-undef
  loaders = import.meta.glob(['../world/airstrip.js', '../world/settlements.js', '../world/landmarks.js', '../world/riveroverlay.js', '../world/roadoverlay.js']);
} catch (_) { loaders = null; }

export function packLoader(modulePath) {
  if (!loaders) return null;
  const file = String(modulePath || '').split('/').pop();
  const key = '../world/' + file;
  return PACK_PATHS.includes(key) && loaders[key] ? loaders[key] : null;
}
