// 山海界 v2 · Vite 构建配置 (M10)
// · 开发: npm run dev  (Vite 服务; 保留原生 http 服务也可用, 代码里有回退)
// · 构建: npm run build → dist/ (纯静态, 可挂任意静态托管; base './' 支持子路径)
// · three 用项目自带 lib/three.module.js (无网络依赖) → 打进独立 vendor chunk
// · 运行期资产 world/aurelia.world.json 与 world/v2/** 由插件拷进 dist/world
import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

function copyWorld() {
  return {
    name: 'tw-copy-world',
    apply: 'build',
    closeBundle() {
      const src = path.join(ROOT, 'world'), dst = path.join(ROOT, 'dist', 'world');
      fs.mkdirSync(path.join(dst, 'v2'), { recursive: true });
      fs.copyFileSync(path.join(src, 'aurelia.world.json'), path.join(dst, 'aurelia.world.json'));
      fs.cpSync(path.join(src, 'v2'), path.join(dst, 'v2'), { recursive: true });
      const mb = (p) => (fs.statSync(p).size / 1048576).toFixed(2);
      console.log(`[tw-copy-world] dist/world 就绪 · aurelia.world.json ${mb(path.join(dst, 'aurelia.world.json'))}MB · v2/ ${mb(path.join(dst, 'v2', 'planet_albedo.jpg'))}MB albedo`);
    },
  };
}

function stripImportMap() {
  return {
    name: 'tw-strip-importmap',
    apply: 'build',
    transformIndexHtml(html) {
      // 构建产物已把 three 打进 vendor chunk, 运行时不再需要 importmap
      return html.replace(/<script type="importmap">[\s\S]*?<\/script>\s*/i, '');
    },
  };
}

export default defineConfig({
  root: ROOT,
  base: './',
  publicDir: false,
  resolve: {
    alias: { three: path.resolve(ROOT, 'lib/three.module.js') },
  },
  server: { host: '127.0.0.1', port: 8765, strictPort: false },
  preview: { host: '127.0.0.1', port: 8765, strictPort: false },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 1600,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('three.module.js')) return 'three';
          return undefined;
        },
      },
    },
  },
  plugins: [stripImportMap(), copyWorld()],
});
