# 尾风 TAILWIND · 山海界 SHANHAI

一个运行在浏览器里的《山海经》星球观光飞行开放世界：塞斯纳 172 级观光巡航（无失速/襟翼/滑跑，永不撞地），整颗 R=6371km 的立方球四叉树 LOD 星球，程序化地形 / 森林 / 河流 / 云 / 阴影 / 后处理，附带发现图鉴、指南针、电影巡航航线与生成式氛围配乐。

## 运行

v2 架构（当前主线）支持三种方式，行为一致：

```bash
# ① 直接开发（Vite dev server，热更新）
npm install
npm run dev            # http://127.0.0.1:8765/index.html

# ② 构建生产包（静态文件，可挂任意静态托管/CDN）
npm run build          # 产出 dist/（index.html + assets/*.js + world/**）
npm run preview        # 本地预览 dist

# ③ 零构建原生运行（不需要 node_modules）
python -m http.server 8765 --bind 127.0.0.1
# 浏览器打开 http://127.0.0.1:8765/index.html
```

可选 URL 参数：`?mode=fly`（跳过轨道直接飞行）、`?lat=&lon=&alt=&hdg=`（出生点）、`?q=low|mid|high`（画质）、`?tod=0..3`（午后/清晨/正午/黄昏）、`?perf=1`、`?dpr=`。

## 操作（v2）

| 键 | 作用 |
|---|---|
| 鼠标拖动 / 滚轮 | 轨道旋转 / 缩放；点击金·青标记飞往机场·地点·奇观 |
| A / D | 转向（协调转弯） |
| W / S | 高度目标（260 m/s 变化率，AGL ≥ 120 m 地形跟随永不撞地） |
| Shift / Q | 巡航速度加减（32–85 m/s） |
| **V / Enter** | 轨道视角 ↔ 飞行 |
| **G** | 观光巡航（4 条单程航线，Esc 随时接管） |
| **J** | 山海图鉴（发现 + 题记 + 一键前往） |
| **M** | 航图（点击起降点/奇观直接飞往） |
| **B** | 时段（午后 / 清晨 / 正午 / 黄昏） |
| **T** | 画质（流畅 / 均衡 / 精致，含动态分辨率与自动降档） |
| N / Esc | 静音 / 关闭面板·接管 |

## 目录

```
index.html           当前入口（= v2 页面，样式内联）
src/v2/              v2 运行时：main.js(总控) · terrain.js(四叉树流送/合并批次/T_FRAG) · tilegen.js ·
                     tileworker.js(Worker) · forest.js(多树种+impostor) · scenes.js(SceneManager) · packregistry.js(构建分包)
src/world/           世界与体验模块（v2/v1 共用）：worldgen · audio · spots · discover · tour · worldmap ·
                     airstrip · settlements · landmarks · riveroverlay · roadoverlay 等
src/aircraft.js      程序化塞斯纳机体建模
world/aurelia.world.json  世界配置（地形/机场/奇观真源）
world/v2/            烘焙资产：planet_albedo.jpg · planet_height.png · planet_meta.json · tex/* · scenes.json · chart_map.jpg
tools/v2/            bake_planet.mjs（烘焙行星贴图） · bake_tex.mjs（烘焙地表材质）
lib/three.module.js  本地 Three.js r160（零网络依赖）
vite.config.js       构建配置（three alias / 场景包分包 / 拷贝 world）
docs/ARCH-V2.md      技术选型、架构设计与 M0–M10 实施记录
```

## 当前状态与版本

- 当前版本 **v2-M16**（`src/v2/main.js` 的 `BUILD`；HUD 左上角显示 `山海界 v2-M16 · 均衡`）。
- v2 已落地：离线烘焙行星/地表/水深贴图、四叉树 LOD 合并批次地形（2 draw call）、多树种森林 + 巨石 + 远景 impostor、清单驱动场景包（水体/蒸汽/鸟群/起降场/地标）、轨道行星/41 POI/航图、发现图鉴/巡航/配乐、三档画质 + 动态分辨率 + 自动降档、四时段、近场太阳阴影（M9）、Vite 打包（M10）。
- M11–M15：海洋水深着色（浅滩碧绿/深海墨蓝/岸线浪花）、河湖水面（流动波纹/急流白沫/菲涅尔天空反射）、地形多尺度材质 + 沙滩 + 岩层理 + 微法线 + 云影、森林加密（近圈 16.7m 网格 + 巨木尺度 + 巨石）、地热蒸汽与鸟群；聚落/乡道暂不显示（`scenes.json` 里 `enabled:false` 保留配置）。
- M15：**森林带连续性重构**（实树与远景卡片共享同一套哈希/尺寸/颜色/秋色公式，不再出现跨带“变色弧线”）、**真实河道**（曲流 + 河心洲/浅滩 + 河岸砾石滩 + U 形河槽 / 湖岸浅滩）、野花卡片。
- 重新烘焙：行星贴图 `node tools/v2/bake_planet.mjs 2048 1024`；地表材质 `python tools/v2/bake_tex.mjs`。
- 旧版 M41 冻结在 `main` 分支 / tag `v1.0-m41`（`src/m1.js` 不再开发）。
