# 尾风 TAILWIND · 山海界 SHANHAI

一个运行在浏览器里的《山海经》星球观光飞行开放世界：塞斯纳 172 级观光巡航（无失速/襟翼/滑跑，永不撞地），整颗 R=6371km 的立方球四叉树 LOD 星球，程序化地形 / 森林 / 河流 / 云 / 阴影 / 后处理，附带发现图鉴、指南针、电影巡航航线与生成式氛围配乐。

## 运行

纯静态、零构建（原生 ES Modules + 本地 vendored Three.js）：

```bash
cd flightScene
python -m http.server 8765 --bind 127.0.0.1
# 浏览器打开 http://127.0.0.1:8765/index.html
```

可选 URL 参数：`?mode=fly`（跳过轨道开场直接飞行）、`?ap=beiming`（指定起降点）、`?q=high|mid|low`（画质）、`?perf=1`（性能面板）。

## 操作

| 键 | 作用 |
|---|---|
| A / D | 转向（压坡度协调转弯） |
| W / S | 调整巡航高度目标（地形跟随，AGL ≥ 120m 永不撞地） |
| Shift / Q | 巡航速度加减（32–85 m/s） |
| 鼠标拖动 / 滚轮 | 环视 / 缩放 |
| 1 / 2 / 3 | 追尾 / 翼尖 / 远景视角 |
| **G** | 观光巡航菜单（4 条主题航线：北冥之旅 / 炎渊秘境 / 大峡谷·皓雪 / 丹穴盐镜；Esc 随时接管） |
| **J** | 山海图鉴（发现投影 + 题记 + 一键前往） |
| B | 时段（午后 / 清晨 / 正午 / 黄昏） |
| V | 轨道视角 ↔ 飞行 |
| M / P | 航图 / 起降点列表 |
| H | 摄影模式（隐藏 UI） |
| N | 静音 · C 调试面板 · T 画质 · I 性能 · L 转场 · R 回场 |

## 目录

```
index.html           入口 + UI 样式
src/m1.js            主场景（飞行/相机/时段/输入/巡航/发现接入）
src/world/           世界模块：worldgen(世界生成) · planetview(四叉树流送/地形/天空/海洋着色器) ·
                     forest(实例化森林) · tilebuild(瓦片网格与烘焙) · scatter · riveroverlay · roadoverlay ·
                     airstrip · settlements · landmarks · steam · postfx · audio ·
                     spots/discover(发现图鉴) · tour(电影巡航) · worldmap · arrivalview · airportmenu · debugpanel · perfhud
src/aircraft.js      程序化塞斯纳机体建模
world/               aurelia.world.json（世界配置）+ 底图/海岸贴图
lib/three.module.js  本地 Three.js
tools/gen_worldmap.mjs  离线生成世界底图与近岸贴图（改 worldgen 配色/地形后必须重跑：node tools/gen_worldmap.mjs 6144 3072）
docs/ARCH-V2.md      技术选型与架构设计 v2（当前性能债诊断、预算、迁移路线）
```

## v2 默认入口（P2，构建 v2-M3）

根路径 `index.html`（= `v2.html`）现为 **v2 架构**：烘焙行星数据（`world/v2` 0.40MB）+ 四叉树地形合并批次（地形 2 draw call）+ 增量实例森林 + 贴图驱动天空/海面/云 + 完整体验层（V/Enter 轨道↔飞行、G 观光巡航、J 山海图鉴、指南针、发现横幅、生成式配乐、后台节能）。
- 本地：`python -m http.server 8765 --bind 127.0.0.1` → `http://127.0.0.1:8765/index.html`
- 重新烘焙行星底图：`node tools/v2/bake_planet.mjs 2048 1024`
- 旧版 M41 冻结在 `main` 分支 / tag `v1.0-m41`。

## 当前状态与版本

- 当前版本 **M41**（构建标记见页面启动 toast / console `[TAILWIND] build M41`）。
- 已落地：写实群系配色与曝光校准、真实太阳阴影、体积感积云 + 极光、北冥峰林写实喀斯特石峰（含森林基座）、全局山体岩脊、发现图鉴 + 指南针 + 电影巡航 + 生成式配乐、HUD 重塑。
- 已知问题：当前架构在 Intel 集显上偏重（海洋球 105 万三角、阴影每帧全量重画、树量近上限、程序噪声着色器），**下一步进入 v2 架构重建**（离线烘焙数据 + 贴图驱动渲染 + 硬预算，见 `docs/ARCH-V2.md`）。
