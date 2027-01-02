// 山海界 · 主场景 (M5): 新 worldgen + 四叉树 LOD 星球视图 + 塞斯纳 172 级飞行动力学
//   · 开场: Google Earth 式全球轨道视角 (自转 / 晨昏线 / 起降点标记与点选飞入)
//   · 起降点: 跑道整平与进近净空由 worldgen pads 保证, 跑道面由 airstrip.js 绘制
//   · 飞行: 推力/阻力/升力/失速/襟翼/刹车/滑跑 (参数见 c172.js) + 近景森林 (forest.js)
//   · 界面: 航图 M · 起降点列表 P · 坐标调试 C · 抵达星球
import * as THREE from 'three';
import { createWorld } from './world/worldgen.js';
import { PlanetView } from './world/planetview.js';
import { Forest } from './world/forest.js';
import { buildAirstrips } from './world/airstrip.js';
import { Aircraft } from './aircraft.js';
import { skyPalette } from './sky.js';
import { WorldMap } from './world/worldmap.js';
import { ArrivalView } from './world/arrivalview.js';
import { AirportMenu } from './world/airportmenu.js';
import { DebugPanel } from './world/debugpanel.js';
import { C172, airDensity } from './c172.js';
import { PostFX } from './world/postfx.js';
import { AudioEngine } from './world/audio.js';
import { createRiverOverlay } from './world/riveroverlay.js';
import { createRoadOverlay } from './world/roadoverlay.js';
import { createSettlements } from './world/settlements.js';
import { createCities } from './world/cities.js';
import { Scatter } from './world/scatter.js';
import { Steam } from './world/steam.js';
import { createLandmarks } from './world/landmarks.js';
import { PerfHUD } from './world/perfhud.js';
import { Discover } from './world/discover.js';
import { buildSpots } from './world/spots.js';
import { buildRoutes, ScenicTour } from './world/tour.js';

const $ = (id) => document.getElementById(id);
const DEG = Math.PI / 180, RAD = 180 / Math.PI;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const lerp = (a, b, t) => a + (b - a) * t;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const KT = 1.94384; // m/s → 节

function fail(e) {
  const el = $('err'); if (el) el.textContent = String(e && (e.stack || e.message || e));
  console.error(e);
}

/* ---------------- 渲染器 / 场景 ---------------- */
const canvas = $('scene');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight, false);
renderer.outputColorSpace = THREE.SRGBColorSpace;
// M26: 太阳阴影 (单张 2048² 跟随相机的正交阴影图, PCF 软边)
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
// M8 后期处理管线: 场景先渲染到 HDR 线性目标, 再经辉光 / ACES 色调映射 / 调色 / 暗角 / 抖动输出
let post = null;
try { post = new PostFX(renderer); } catch (e) { console.warn('PostFX init failed', e); post = null; }

/* ---------------- 画质档位 / 动态分辨率 (M4) ---------------- */
// resScale: 渲染分辨率倍率 (乘以 min(设备像素比, dprCap)); pxPerVertex: 地形瓦片阈值 (越大瓦片越少越省);
// shaderQ: 0 流畅 (片元噪声约减半) / 1 均衡 / 2 精致 (全部细节)
// minDyn: 帧率不足时动态分辨率允许降到的最低倍率 (帧率回升后自动逐级恢复)
const BUILD = 'M41'; // 构建标记: perfHUD 与开机 toast 显示, 用于确认浏览器加载的不是缓存的旧代码
const QUALITY = {  low:  { label: '流畅', dprCap: 1.0, resScale: 0.78, pxPerVertex: 13, maxLevel: 16, shaderQ: 0, budgetMs: 6, minDyn: 0.66 },
  mid:  { label: '均衡', dprCap: 1.0, resScale: 1.0, pxPerVertex: 11, maxLevel: 16, shaderQ: 1, budgetMs: 8, minDyn: 0.70 },
  high: { label: '精致', dprCap: 1.5, resScale: 1.0, pxPerVertex: 9, maxLevel: 16, shaderQ: 2, budgetMs: 10, minDyn: 0.75 },
};
const QORDER = ['low', 'mid', 'high'];
let qName = 'mid', qCur = QUALITY.mid, dynScale = 1, autoRes = true;
let fpsAcc = 0, fpsFrames = 0, fpsGood = 0, fpsLow = 0;
function readSavedQuality() {
  try {
    const qp = (new URLSearchParams(location.search).get('q') || '').toLowerCase();
    if (QUALITY[qp]) return qp;
    const ls = (localStorage.getItem('tw.q') || '').toLowerCase();
    if (QUALITY[ls]) return ls;
  } catch (_) { /* */ }
  return 'mid';
}
function qualityLabel() { return qCur.label + (dynScale < 0.995 ? ' ' + Math.round(dynScale * 100) + '%' : ''); }
function applyPixelRatio() {
  const dpr = Math.min(window.devicePixelRatio || 1, qCur.dprCap);
  renderer.setPixelRatio(Math.max(0.45, dpr * qCur.resScale * dynScale));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
}
function refreshQLabel() {
  const el = $('hQ'); if (el) el.textContent = qualityLabel();
  const btn = $('qbtn'); if (btn) btn.textContent = '画质 · ' + qualityLabel();
}
function applyQuality(name, opts = {}) {
  if (!QUALITY[name]) return;
  qName = name; qCur = QUALITY[name];
  if (opts.resetDyn !== false) { dynScale = 1; fpsGood = 0; fpsAcc = 0; fpsFrames = 0; }
  applyPixelRatio();
  if (view) view.setQuality({ pxPerVertex: qCur.pxPerVertex, maxLevel: qCur.maxLevel, shaderQ: qCur.shaderQ, budgetMs: qCur.budgetMs });
  if (post) post.setQuality(qCur.shaderQ);
  refreshQLabel();
  if (opts.save) { try { localStorage.setItem('tw.q', qName); } catch (_) { /* */ } }
}
function cycleQuality() {
  const i = QORDER.indexOf(qName);
  applyQuality(QORDER[(i + 1) % QORDER.length], { save: true });
  toast(`画质：${qCur.label}`);
}
// 动态分辨率: 每 ~2.5 s 统计一次真实帧率; <42 fps 缓慢降档, >55 fps 连续 5 次才逐级回升
// (M20e: 窗口 1.5→2.5 s、步幅减半、迟滞加长 — 频繁的整屏分辨率跳变本身就是"画面闪烁"的来源之一)
function dynResTick(rawDt) {
  if (!autoRes || !view) return;
  fpsAcc += rawDt; fpsFrames++;
  if (fpsAcc < 2.5) return;
  const f = fpsFrames / fpsAcc; fpsAcc = 0; fpsFrames = 0;
  if (document.hidden) return;
  const minS = qCur.minDyn || 0.62;
  // M22a: 降档阈值 42→38 (单位像素成本已大幅下降, 不必频繁降分辨率), 回升阈值 55→48、
  // 回升等待 5→3 窗口、回升步幅 1.05→1.08 —— 省出的 GPU 预算优先还给渲染分辨率 (画质)
  if (f < 38 && dynScale > minS + 1e-3) {
    dynScale = Math.max(minS, dynScale * (f < 30 ? 0.93 : 0.96)); fpsGood = 0;
    applyPixelRatio(); refreshQLabel();
  } else if (f > 48 && dynScale < 0.999) {
    if (++fpsGood >= 3) { dynScale = Math.min(1, dynScale * 1.08); fpsGood = 0; applyPixelRatio(); refreshQLabel(); }
  } else fpsGood = 0;
  // 自动降画质: 动态分辨率已到底仍 <28 fps (GPU 瓶颈) → 连续 3 窗口后降一档。
  // 不写 localStorage (用户手选档位仍是刷新后的起点); 只降不升 (避免画质档位振荡 = 新的闪烁源)。
  const qi = QORDER.indexOf(qName);
  if (qi > 0 && dynScale <= minS + 1e-3 && f < 28) {
    if (++fpsLow >= 3) {
      fpsLow = 0;
      applyQuality(QORDER[qi - 1], { save: false });
      toast(`帧率不足，已自动切换至「${qCur.label}」画质（按 T 可调回）`);
    }
  } else fpsLow = 0;
}

const scene = new THREE.Scene();
scene.fog = new THREE.Fog(0x9fb9d0, 1000, 120000);
const camera = new THREE.PerspectiveCamera(62, window.innerWidth / window.innerHeight, 2, 2e9);

const sunLight = new THREE.DirectionalLight(0xfff2df, 2.0);
const hemiLight = new THREE.HemisphereLight(0xbcd6ee, 0x4c5a48, 0.6);
scene.add(sunLight, sunLight.target, hemiLight);
// M26 阴影: 跟随相机的正交阴影相机 (覆盖飞机周围 ±SH_R 米), 光空间按纹素对齐防闪烁
const SH_MAP = 2560;
let shRNow = 560, shTexel = 2 * shRNow / SH_MAP;
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(SH_MAP, SH_MAP);
function setShadowRadius(r) {
  if (Math.abs(r - shRNow) < 1) return;
  shRNow = r; shTexel = 2 * shRNow / SH_MAP;
  const c = sunLight.shadow.camera;
  c.left = -shRNow; c.right = shRNow; c.top = shRNow; c.bottom = -shRNow; c.updateProjectionMatrix();
}
sunLight.shadow.camera.near = 20; sunLight.shadow.camera.far = 7000;   // M40: 光源距目标 2600 m, 默认 far=500 会把全部地面裁出阴影图 → 阴影从未生效!
setShadowRadius(560);   // 阴影覆盖半径随飞行高度自适应 (低空更锐利、高空覆盖飞机投影)
sunLight.shadow.bias = -0.00018;
sunLight.shadow.normalBias = 1.1;   // M26: 1.1 m — 过大会把机翼/细树干的细影吃掉
const _shR = new THREE.Vector3(), _shU = new THREE.Vector3(), _shT = new THREE.Vector3();
function enableShadows(root, cast = true, receive = false) {
  if (!root) return;
  root.traverse((o) => {
    if (!o.isMesh) return;
    const m = o.material;
    if (cast && m && !m.transparent && m.blending !== THREE.AdditiveBlending) o.castShadow = true;
    if (receive) o.receiveShadow = true;
  });
}

const aircraft = new Aircraft();
scene.add(aircraft.group);
enableShadows(aircraft.group, true, true);   // M26: 飞机投射/接收太阳阴影

/* ---------------- 状态 ---------------- */
let world = null, view = null, R = 0, airports = [], apIndex = 0, curApName = '', curAp = null, airstrips = null;
const SUN = new THREE.Vector3(0.45, 0.28, 0.85).normalize(); // 稍后由 latLon 覆盖

// 飞行状态 (坐标/姿态单位: m, rad; 航向为内部角, HUD 航向 = -heading)
// M20b 观光巡航模型: 无失速/超速/襟翼/滑跑, 恒速巡航 + 高度保持, 永不坠机
const S = {
  n: new THREE.Vector3(0, 0, 1), alt: 1500, heading: 0, bank: 0, pitchF: 0, gamma: 0,
  speed: 0, throttle: 0.43, flaps: 0, onGround: false, vs: 0, ias: 0, alpha: 0, stall: 0,
  mode: 'fly', elapsed: 0,
};
const orb = { n: new THREE.Vector3(0, 0, 1), dist: 0, drag: false, lx: 0, ly: 0, moved: 0, t0: 0, auto: true, autoResume: 0 };
// 开场轨道视角: 对准海内·九州; 太阳固定在世界坐标 → 全球可见昼夜半球与晨昏线 (Google Earth 风格)
const ORB0 = { lat: 26, lon: 9, dist: 2.35 };
const SUN0 = { lat: 10, lon: -62 };
const SUNW = new THREE.Vector3(0, 0.2, 1);
const ORB_SPIN = 0.028; // 轨道自转角速度 rad/s (约 3.7 分钟一圈)
// M20d 轨道视角太阳缓慢东移 (时间流逝): 晨昏线真实扫过地表; B 暂停/恢复, [ ] 手动微调
const SUN_DRIFT = 0.40; // °/s → 全球昼夜一轮约 15 分钟
let sunLon = SUN0.lon, sunDrift = true;
// M10 飞行时段 (太阳高度角 / 方位角, 方位从北顺时针): 午后 / 清晨 / 正午 / 黄昏
// M40: 默认时段改为较低太阳 (22°) 的金色午后 — 长影 + 暖阳 + 冷天光的电影光比 (RDR2 / 对马岛式黄金时刻)
const TODS = [
  { name: '午后', el: 22, az: 132 },
  { name: '清晨', el: 11, az: 78 },
  { name: '正午', el: 58, az: 170 },
  { name: '黄昏', el: 5, az: 262 },
];
let todIdx = 0;
const orbitFx = { active: false, t: 0, dur: 1.7, fromN: new THREE.Vector3(), toN: new THREE.Vector3(), fromD: 0, toD: 0, ap: null };

const keys = new Set();
// M12 视角 / 环视 / 缩放 / 巡航辅助 / 声音 / 摄影模式
const CAM_MODES = [
  { name: '追尾', dist: 34, height: 11.5, side: 0, look: 140, fov: 62, k: 6.5, kLook: 8 },
  { name: '翼尖', dist: 15, height: 4.4, side: 5.0, look: 70, fov: 66, k: 10, kLook: 11 },
  { name: '远景', dist: 78, height: 24, side: 0, look: 220, fov: 46, k: 2.6, kLook: 3.2 },
];
const camSt = { mode: 0, yaw: 0, pitch: 0, zoom: 1, drag: false, lx: 0, ly: 0, lastDrag: 0, pos: new THREE.Vector3(), look: new THREE.Vector3(), up: new THREE.Vector3(), fov: 62, init: false };
let altTarget = 1500, photoMode = false;
let audio = null;
let riverOverlay = null;
let roadOverlay = null;
function ensureAudio() { try { if (!audio) audio = new AudioEngine(); if (!audio.started) audio.start(); } catch (_) { /* */ } }
let paused = false, lastNow = 0, fpsEma = 60, hudT = 0;
let worldMap = null, arrival = null, apMenu = null, dbg = null, uiPaused = false;
let forest = null, forestForce = false, lastModeUI = '', scatter = null, steam = null;
let perfHUD = null, landmarks = null, nightF = 0, citiesGrp = null;
let discover = null, tour = null, spots = null, routes = null, cineTimer = 0, tourMenuOpen = false;
let apMarks = [], apDirs = [], marksEl = null;
let toastMsg = '', toastUntil = 0;

/* ---------------- 向量 / 基 ---------------- */
const _E = new THREE.Vector3(), _N = new THREE.Vector3(), _U = new THREE.Vector3();
const _E2 = new THREE.Vector3(), _U2 = new THREE.Vector3(), _N2 = new THREE.Vector3(), _nN = new THREE.Vector3();
const _F = new THREE.Vector3(), _P = new THREE.Vector3(), _look = new THREE.Vector3();
const _qBasis = new THREE.Quaternion(), _qLocal = new THREE.Quaternion(), _qAir = new THREE.Quaternion();
const _eul = new THREE.Euler(0, 0, 0, 'YXZ');
const _mBasis = new THREE.Matrix4();
const _Y = new THREE.Vector3(0, 1, 0), _right = new THREE.Vector3(), _q = new THREE.Quaternion();
const _v = new THREE.Vector3();

function latLonDir(lat, lon, out) {
  const la = lat * DEG, lo = lon * DEG, c = Math.cos(la);
  return out.set(c * Math.sin(lo), Math.sin(la), c * Math.cos(lo));
}

function localBasisFromN(n, E, U, N, negNOut = null) {
  U.copy(n).normalize();
  N.set(-U.x * U.y, 1 - U.y * U.y, -U.z * U.y);
  if (N.lengthSq() < 1e-10) N.set(0, 0, 1);
  N.normalize();
  E.crossVectors(N, U).normalize();
  if (negNOut) negNOut.copy(N).negate();
}
function basisQuatAt(n, qOut, negN) {
  localBasisFromN(n, _E2, _U2, _N2, negN);
  _mBasis.makeBasis(_E2, _U2, negN);
  qOut.setFromRotationMatrix(_mBasis);
  return qOut;
}

/* ---------------- 地面查询 ---------------- */
function groundAt(n) { return Math.max(0, view.groundDir(n.x, n.y, n.z)); }

function toast(msg, sec = 2.2) { toastMsg = msg; toastUntil = performance.now() + sec * 1000; const el = $('toast'); if (el) { el.textContent = msg; el.style.opacity = '1'; } }

/* ---------------- 位点 ---------------- */
function setAirport(ap, opts = {}) {
  curApName = ap.name + ' · ' + (ap.code || ap.id);
  curAp = ap;
  const ai = airports.indexOf(ap); if (ai >= 0) apIndex = ai;
  if (apMenu) apMenu.setCurrent(ap.id);
  // M20b: 一律空中就位 (起降点上空 ~700 m AGL), 无滑跑起飞
  S.bank = 0; S.gamma = 0; S.elapsed = 0; S.stall = 0; S.vs = 0; S.flaps = 0; S.alpha = 0;
  latLonDir(ap.lat, ap.lon, S.n).normalize();
  const g = groundAt(S.n);
  S.alt = opts.alt != null ? opts.alt : Math.max(g + 700, 1400);
  altTarget = S.alt;
  S.heading = (opts.heading != null ? opts.heading : -ap.heading) * DEG;
  S.speed = opts.speed != null ? opts.speed : 55;
  S.throttle = opts.throttle != null ? opts.throttle : 0.43;
  S.pitchF = 0.04; S.onGround = false;
  S.ias = S.speed * Math.sqrt(airDensity(S.alt) / 1.225);
  S.mode = opts.mode || 'fly';
  orb.n.copy(S.n);
  orb.dist = opts.orbDist != null ? opts.orbDist : R + S.alt + 900;
  updateCamera(0); updateAircraft(0);
}
function teleport(lat, lon, alt = 1500, heading = 0) {
  latLonDir(lat, lon, S.n).normalize();
  S.mode = 'fly'; forestForce = true; orbitFx.active = false;
  S.heading = heading * DEG; S.bank = 0; S.gamma = 0; S.pitchF = 0.04; S.flaps = 0; S.elapsed = 0;
  S.speed = 55; S.throttle = 0.43; S.onGround = false;
  const g = groundAt(S.n);
  // 低于地面 → 抬升到地面上方 300 m 悬停 (观光模型不落地)
  S.alt = alt <= g + 0.5 ? g + 300 : alt;
  altTarget = S.alt;
  S.ias = S.speed * Math.sqrt(airDensity(S.alt) / 1.225); S.vs = 0; S.stall = 0; S.alpha = 0;
  orb.n.copy(S.n); orb.dist = R + S.alt + 900;
  updateCamera(0); updateAircraft(0);
}

/* ---------------- 飞行动力学 ---------------- */
function advanceSphere(dt, fwdSpeed) {
  const n = S.n;
  localBasisFromN(n, _E, _U, _N, _nN);
  const cosH = Math.cos(S.heading), sinH = Math.sin(S.heading);
  _F.copy(_N).multiplyScalar(cosH).addScaledVector(_E, -sinH);
  const dTheta = (fwdSpeed * dt) / R;
  if (Math.abs(dTheta) < 1e-12) return;
  const ct = Math.cos(dTheta), st = Math.sin(dTheta);
  _v.copy(n);
  n.multiplyScalar(ct).addScaledVector(_F, st).normalize();
  _P.copy(_F).multiplyScalar(ct).addScaledVector(_v, -st);
  localBasisFromN(n, _E, _U, _N, _nN);
  S.heading = Math.atan2(-_P.dot(_E), _P.dot(_N));
}

/* ---------------- 巡航飞行动力学 (M20b 观光简化版) ----------------
   无失速 / 超速 / 襟翼 / 配平 / 滑跑: 恒速巡航 + 自动高度保持 + A/D 转向,
   地形跟随下限保证永不撞地; W/S 调目标高度, Shift/Q 调巡航速度 */
const CRUISE = { vMin: 32, vMax: 85, aglMin: 120, altRate: 260, bankMax: 0.61 };
function stepSim(dt) {
  S.elapsed += dt;
  if (S.mode !== 'fly') return;
  const k = keys;
  const roll = ((k.has('KeyA') || k.has('ArrowLeft')) ? 1 : 0) - ((k.has('KeyD') || k.has('ArrowRight')) ? 1 : 0);
  if (k.has('ShiftLeft') || k.has('ShiftRight')) S.throttle = clamp(S.throttle + 0.30 * dt, 0, 1);
  if (k.has('KeyQ')) S.throttle = clamp(S.throttle - 0.30 * dt, 0, 1);
  // 巡航速度: 平滑趋近油门对应的目标空速
  const vT = CRUISE.vMin + S.throttle * (CRUISE.vMax - CRUISE.vMin);
  S.speed += (vT - S.speed) * (1 - Math.exp(-dt * 0.8));
  // W/S: 调整巡航高度目标; 松杆自动保持当前高度
  if (k.has('KeyW') || k.has('ArrowUp')) altTarget += CRUISE.altRate * dt;
  if (k.has('KeyS') || k.has('ArrowDown')) altTarget -= CRUISE.altRate * dt;
  // 地形跟随下限: 山区自动爬升, 永不撞地
  const floor = groundAt(S.n) + CRUISE.aglMin;
  if (altTarget < floor) altTarget = floor;
  if (altTarget > 20000) altTarget = 20000;
  // 高度平滑趋近目标 → 垂直速率 → 航迹角 (爬升/下降柔和无超调)
  const vsCmd = clamp((altTarget - S.alt) * 0.5, -14, 11);
  const gT = Math.asin(clamp(vsCmd / Math.max(S.speed, 20), -0.5, 0.45));
  S.gamma += (gT - S.gamma) * (1 - Math.exp(-dt * 1.6));
  // 转向: A/D 压坡度, 松杆自动改平; 协调转弯率 ψ̇ = g·tan(bank)/V
  const bankT = roll * CRUISE.bankMax;
  S.bank += (bankT - S.bank) * (1 - Math.exp(-dt * 1.8));
  const psidot = Math.abs(S.bank) > 1e-4 ? (9.81 * Math.tan(S.bank)) / Math.max(S.speed, 20) : 0;
  S.heading += psidot * dt;
  // 姿态表现: 俯仰 = 航迹角 + 微小巡航迎角
  S.pitchF = S.gamma + 0.035;
  advanceSphere(dt, S.speed * Math.cos(S.gamma));
  S.alt += S.speed * Math.sin(S.gamma) * dt;
  S.alpha = 0.035; S.stall = 0; S.flaps = 0; S.onGround = false;
  S.ias = S.speed * Math.sqrt(airDensity(S.alt) / 1.225);
  S.vs = S.speed * Math.sin(S.gamma);
}

/* ---------------- 相机 / 机体 ---------------- */
const _camT = new THREE.Vector3(), _camUp = new THREE.Vector3();
function updateCamera(dt) {
  const dtc = dt > 0 ? dt : 0;
  if (S.mode === 'orbit') {
    camera.position.copy(orb.n).multiplyScalar(orb.dist);
    localBasisFromN(orb.n, _E, _U, _N);
    // 直接构造"北上东右"的相机基: 局部 +X=东 +Y=北 +Z=朝外 (相机看 -Z = 指向地心)
    _mBasis.makeBasis(_E, _N, _U);
    camera.quaternion.setFromRotationMatrix(_mBasis);
    camSt.init = false; camSt.fov = 62;
  } else {
    localBasisFromN(S.n, _E, _U, _N);
    const cosH = Math.cos(S.heading), sinH = Math.sin(S.heading);
    _F.copy(_N).multiplyScalar(cosH).addScaledVector(_E, -sinH);
    _right.crossVectors(_F, _U).normalize();
    _P.copy(S.n).multiplyScalar(R + S.alt);
    const cm = CAM_MODES[camSt.mode];
    // M40 电影巡航机位: 环绕奇观时相机吊在飞机外侧略高处, 望向飞机与前方的奇观 → 飞机在前景、奇观居中
    if (tour && tour.active && tour.camShot && !cm.cockpit) {
      const cs = tour.camShot;
      _v.copy(cs.center).multiplyScalar(R + (cs.altC || 0));
      _camUp.copy(_P).sub(_v);
      _camUp.addScaledVector(_U, -_camUp.dot(_U));
      if (_camUp.lengthSq() < 1e-8) _camUp.copy(_U); else _camUp.normalize();
      _camT.copy(_P).addScaledVector(_camUp, cs.dist || 96).addScaledVector(_U, cs.h || 27);
      const gT2 = Math.max(0, view.groundDir(_camT.x, _camT.y, _camT.z));
      const tAlt2 = _camT.length() - R;
      if (tAlt2 < gT2 + 8) _camT.addScaledVector(_U, gT2 + 8 - tAlt2);
      _look.copy(_P).multiplyScalar(0.88).addScaledVector(_v, 0.12);
      const fovT2 = cs.fov || 54;
      // 无滞后: 机位是时间的连续函数, 直接落位 (入段为电影式硬切; 若沿用指数平滑会在环绕时形成固定偏角)
      camSt.pos.copy(_camT); camSt.look.copy(_look); camSt.up.copy(_U);
      camSt.fov += (fovT2 - camSt.fov) * (1 - Math.exp(-dtc * 4));
      camSt.init = true;
      camera.position.copy(camSt.pos);
      camera.up.copy(camSt.up);
      camera.lookAt(camSt.look);
      camera.fov = camSt.fov;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      return;
    }
    if (cm.cockpit) {
      // M18 座舱视角: 左座飞行员眼位, 继承机体姿态与坡度, 鼠标环视作为附加偏转
      basisQuatAt(S.n, _qBasis, _nN);
      _eul.set(S.pitchF, S.heading, S.bank, 'YXZ');
      _qLocal.setFromEuler(_eul);
      _qAir.copy(_qBasis).multiply(_qLocal);
      _camT.copy(_P).add(_v.set(-0.25, 1.10, -1.55).applyQuaternion(_qAir));
      camera.position.copy(_camT);
      // 松手 1.4 s 后环视回中
      if (!camSt.drag && performance.now() - camSt.lastDrag > 1400) {
        const kr = 1 - Math.exp(-dtc * 2.6);
        camSt.yaw += (0 - camSt.yaw) * kr; camSt.pitch += (0 - camSt.pitch) * kr;
      }
      _eul.set(camSt.pitch * 0.7, -camSt.yaw, 0, 'YXZ');
      _qLocal.setFromEuler(_eul);
      camera.quaternion.copy(_qAir).multiply(_qLocal);
      camSt.fov = cm.fov + clamp((S.speed - 55) * 0.06, 0, 4);
      camSt.init = true;
    } else {
    const kPos = camSt.init ? 1 - Math.exp(-dtc * cm.k) : 1;
    const kLook = camSt.init ? 1 - Math.exp(-dtc * cm.kLook) : 1;
    // 鼠标环视自动回中 (松手 1.4 s 后缓回)
    if (!camSt.drag && performance.now() - camSt.lastDrag > 1400) {
      const kr = 1 - Math.exp(-dtc * 2.6);
      camSt.yaw += (0 - camSt.yaw) * kr; camSt.pitch += (0 - camSt.pitch) * kr;
    }
    // 飞机局部偏移 (x=右, y=上, z=前): 基准在机后上方 → 先绕竖轴 yaw, 再绕横轴 pitch
    const dist = cm.dist * camSt.zoom, hgt = cm.height * camSt.zoom;
    const bx = cm.side * camSt.zoom, bz = -dist;
    const cy = Math.cos(camSt.yaw), sy = Math.sin(camSt.yaw);
    const x1 = bx * cy + bz * sy, z1 = -bx * sy + bz * cy;
    const cp = Math.cos(camSt.pitch), sp = Math.sin(camSt.pitch);
    const y2 = hgt * cp - z1 * sp, z2 = hgt * sp + z1 * cp;
    _camT.copy(_P).addScaledVector(_right, x1).addScaledVector(_U, y2).addScaledVector(_F, z2);
    // 目标相机位置贴地保护 (跟随地形起伏, 避免贴地时钻进瓦片)
    const gT = Math.max(0, view.groundDir(_camT.x, _camT.y, _camT.z));
    const tAlt = _camT.length() - R;
    if (tAlt < gT + 5) _camT.addScaledVector(_U, gT + 5 - tAlt);
    if (!camSt.init) { camSt.pos.copy(_camT); camSt.fov = cm.fov; }
    else camSt.pos.lerp(_camT, kPos);
    // 平滑后再做一次净空检查
    const cAlt = camSt.pos.length() - R;
    const gCam = Math.max(0, view.groundDir(camSt.pos.x, camSt.pos.y, camSt.pos.z));
    if (cAlt < gCam + 4) camSt.pos.addScaledVector(_U, gCam + 4 - cAlt);
    camera.position.copy(camSt.pos);
    // 注视点: 机头前方 + 俯仰补偿, 平滑跟随
    _look.copy(_P).addScaledVector(_F, cm.look * 0.5).addScaledVector(_U, 3 + Math.tan(S.pitchF) * 70);
    if (!camSt.init) camSt.look.copy(_look); else camSt.look.lerp(_look, kLook);
    // 相机随坡度轻微侧倾 (转弯时地平线微斜, 更有驾驶感)
    const rollA = -S.bank * 0.36 * (camSt.mode === 0 ? 1 : 0.55);
    _camUp.copy(_U).multiplyScalar(Math.cos(rollA)).addScaledVector(_right, Math.sin(rollA)).normalize();
    if (!camSt.init) camSt.up.copy(_camUp); else camSt.up.lerp(_camUp, 1 - Math.exp(-dtc * 4.5)).normalize();
    camera.up.copy(camSt.up);
    camera.lookAt(camSt.look);
    // FOV: 视角档位 + 速度感
    const fovT = cm.fov + clamp((S.speed - 55) * 0.09, 0, 5);
    camSt.fov += (fovT - camSt.fov) * (1 - Math.exp(-dtc * 3));
    // M23: 移除追尾机位 6.5 Hz 引擎振动 (sin(elapsed*41)*1.5 cm) —— 它让整个地面/地平线每帧做亚像素高频抖动,
    // 在 60 Hz 显示器上就是"整个场景一直在闪". 观光定位下保持绝对平稳的机位.
    camSt.init = true;
    }
  }
  camera.fov = camSt.fov || 62;
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld();
}

function updateAircraft(dt) {
  basisQuatAt(S.n, _qBasis, _nN);
  _eul.set(S.pitchF, S.heading, S.bank, 'YXZ');
  _qLocal.setFromEuler(_eul);
  aircraft.group.quaternion.copy(_qBasis).multiply(_qLocal);
  aircraft.group.position.copy(S.n).multiplyScalar(R + S.alt);
  aircraft.group.visible = S.mode === 'fly';
  const rpm = clamp(0.10 + S.throttle * 0.95, 0.10, 1.12);
  aircraft.update(dt, rpm, nightF);
}

/* ---------------- 光照 / 大气 ---------------- */
const _cZen = new THREE.Color(), _cHor = new THREE.Color(), _cSun = new THREE.Color(), _cFog = new THREE.Color(), _cWarm = new THREE.Color();
const _camFwd = new THREE.Vector3();
const SPACE_ZEN = [0.004, 0.008, 0.022], SPACE_HOR = [0.02, 0.035, 0.06];
function updateEnv() {
  const camPos = camera.position;
  const camDist = camPos.length();
  const camUp = _v.copy(camPos).multiplyScalar(1 / camDist);
  const alt = Math.max(0, camDist - R);
  const orbit = S.mode === 'orbit';
  if (orbit) {
    // 轨道视角: 固定世界太阳 → 星球一半亮一半暗, 晨昏线随地球自转/拖动扫过地表 (Google Earth 风格)
    SUN.copy(SUNW);
  } else {
    // 飞行视角: 太阳跟随当前位置 (永远保持白天): 仰角 ~38°、来自东南方向的斜阳。
    // 否则固定世界太阳方向会让经度 60°E 以东/以西的一半起降点落在夜半球 (一片漆黑)
    const ux = camUp.x, uy = camUp.y, uz = camUp.z;
    let nx = -ux * uy, ny = 1 - uy * uy, nz = -uz * uy;
    const nl = Math.hypot(nx, ny, nz);
    if (nl < 1e-5) { nx = 0; ny = 0; nz = -1; } else { nx /= nl; ny /= nl; nz /= nl; }
    const ex = ny * uz - nz * uy, ey = nz * ux - nx * uz, ez = nx * uy - ny * ux;
    const td = TODS[todIdx];
    const elR = td.el * DEG, azR = td.az * DEG;
    const se = Math.sin(elR), ce = Math.cos(elR), cn = Math.cos(azR) * ce, cs = Math.sin(azR) * ce;
    SUN.set(ux * se + nx * cn + ex * cs, uy * se + ny * cn + ey * cs, uz * se + nz * cn + ez * cs).normalize();
  }
  const elDeg = Math.asin(clamp(SUN.dot(camUp), -1, 1)) * RAD;
  const p = skyPalette(elDeg);
  // 轨道视角: 平行光/天光/雾色不随视线所在半球变化 (否则转到夜侧时整个星球会被一起调暗)
  // M13: 飞行视角的"太阳光强/雾色"最低按 12° 高度取 (天空颜色仍用真实高度) → 黄昏/清晨地面不会漆黑
  const lp = skyPalette(Math.max(elDeg, 12));
  const space = smoothstep(22000, 160000, alt);
  const day = 1 - smoothstep(2, -8, elDeg);
  const warm = orbit ? 0 : smoothstep(24, 4, elDeg);   // M40: 低太阳(≤24°)渐暖: 清晨/黄昏满权重, 金色午后微量
  nightF = 1 - day;

  const u = view.domeMat.uniforms;
  u.uZen.value.setRGB(lerp(p.zen[0], SPACE_ZEN[0], space), lerp(p.zen[1], SPACE_ZEN[1], space), lerp(p.zen[2], SPACE_ZEN[2], space), THREE.SRGBColorSpace);
  u.uHor.value.setRGB(lerp(p.hor[0], SPACE_HOR[0], space), lerp(p.hor[1], SPACE_HOR[1], space), lerp(p.hor[2], SPACE_HOR[2], space), THREE.SRGBColorSpace);
  u.uSun.value.setRGB(lp.sun[0], lp.sun[1], lp.sun[2], THREE.SRGBColorSpace);
  u.uSunDir.value.copy(SUN);
  u.uUp.value.copy(camUp);
  u.uSpace.value = space;
  u.uOrbit.value = orbit ? 1 : 0;
  // 低空积云层: 非轨道且相机低于云底 (5.2 km) 时启用, 高空渐隐
  u.uSkyCloud.value = orbit ? 0 : (1 - smoothstep(4200, 5200, alt)) * (1 - space);

  sunLight.color.setRGB(1, lerp(0.965, 0.70, warm), lerp(0.925, 0.46, warm), THREE.SRGBColorSpace);
  sunLight.intensity = lp.light * 5.35 * lerp(1, 0.85, space) + 0.04;
  // M26: 阴影相机跟随相机并在光空间按纹素对齐 (旧版把平行光放在 1e6 远处只做方向光, 无阴影)
  const useShadow = !orbit && space < 0.5;
  sunLight.castShadow = useShadow;
  if (useShadow) {
    // 阴影半径随离地高度自适应: 低空 ~420-600 m (纹素 ~0.35-0.47 m, 机身/树影清晰), 高空扩到 ~1.25 km 罩住飞机投影
    const _cl = camPos.length();
    const aglM = Math.max(0, _cl - R - Math.max(0, view.groundDir(camPos.x / _cl, camPos.y / _cl, camPos.z / _cl)));
    setShadowRadius(Math.round(Math.min(1250, Math.max(420, 380 + aglM * 1.25)) / 20) * 20);
    _shR.crossVectors(_Y, SUN);
    if (_shR.lengthSq() < 1e-6) _shR.set(1, 0, 0); else _shR.normalize();
    _shU.crossVectors(SUN, _shR).normalize();
    const px = Math.round(camPos.dot(_shR) / shTexel) * shTexel;
    const py = Math.round(camPos.dot(_shU) / shTexel) * shTexel;
    const pz = camPos.dot(SUN);
    _shT.copy(_shR).multiplyScalar(px).addScaledVector(_shU, py).addScaledVector(SUN, pz);
    sunLight.target.position.copy(_shT);
    sunLight.position.copy(_shT).addScaledVector(SUN, 2600);
  } else {
    sunLight.position.copy(camPos).addScaledVector(SUN, 1e6);
    sunLight.target.position.copy(camPos);
  }
  sunLight.target.updateMatrixWorld();

  // M13: 低太阳高度 (黄昏/清晨) 时天光更暖更亮: 太阳斜射时平地被 NdotL=sin(el) 压暗, 需要环境光补足
  const wm = orbit ? 0 : warm;
  hemiLight.color.setRGB(lerp(0.54, 0.66, wm), lerp(0.62, 0.56, wm), lerp(0.74, 0.52, wm), THREE.SRGBColorSpace);
  hemiLight.groundColor.setRGB(0.30, 0.29, 0.25, THREE.SRGBColorSpace);
  // 轨道视角给夜半球留一层微弱天光 (地表反照率仅 0.04~0.15, 需 ~1 量级辐照才看得见暗面轮廓)
  hemiLight.intensity = orbit ? 1.48 * (0.55 + 0.45 * space) : ((lerp(1.38, 0.22, space) * (0.35 + 0.65 * day) + 0.06) * (1 + 0.85 * wm));

  // 雾: 按地平线距离标定; 轨道视角收窄雾段让星球本体保持清晰, 大气感交给辉光壳
  // 飞行视角用较近的雾段 (地平线 0.11→0.72 倍) 做空气透视: 远处地面渐渐褪成天色, 拉出纵深、柔化平坦地平线
  const horizon = Math.sqrt(2 * R * Math.max(alt, 15));
  const fogH = Math.sqrt(2 * R * Math.max(alt, 250));
  _cFog.setRGB(lp.fog[0], lp.fog[1], lp.fog[2], THREE.SRGBColorSpace);
  if (space > 0) _cFog.lerp(_cSun.setRGB(0.16, 0.28, 0.46, THREE.SRGBColorSpace), space * 0.55);
  if (!orbit) {
    // M40 空气透视: 面向太阳方向的远雾被染成暖金色 (前向散射), 背向偏冷蓝 → 纵深与氛围同时加强
    camera.getWorldDirection(_camFwd);
    const sunSide = clamp(_camFwd.dot(SUN), -1, 1) * 0.5 + 0.5;
    _cWarm.setRGB(
      clamp(lp.sun[0] * 0.86 + lp.hor[0] * 0.24, 0, 1.6),
      clamp(lp.sun[1] * 0.84 + lp.hor[1] * 0.22, 0, 1.6),
      clamp(lp.sun[2] * 0.76 + lp.hor[2] * 0.26, 0, 1.6), THREE.SRGBColorSpace);
    _cFog.lerp(_cWarm, sunSide * sunSide * (0.26 + 0.34 * warm) * (1 - space));
  }
  scene.fog.color.copy(_cFog);
  if (orbit) {
    scene.fog.near = Math.max(400, horizon * (0.42 + 0.30));
    scene.fog.far = Math.max(3000, horizon * (1.12 + 0.90));
  } else {
    // M40: 更贴近真实大气透视的雾段 (近端 ~0.035×地平线起雾, 远端 0.62×) → 中景泛蓝霭, 地平线自然融进天色
    scene.fog.near = Math.max(500, fogH * lerp(0.045, 0.42, space));
    scene.fog.far = Math.max(5000, fogH * lerp(0.70, 1.60, space));
  }
  // 海洋着色器: 太阳 / 天色 / 深海 / 浅海 配色随昼夜与高度变化
  const ou = view.oceanMat.uniforms;
  ou.uSunDir.value.copy(SUN);
  const lit = clamp(lp.light, 0.05, 1.5);
  ou.uSunCol.value.setRGB(lp.sun[0] * lit, lp.sun[1] * lit, lp.sun[2] * lit, THREE.SRGBColorSpace);
  ou.uFogK.value = lerp(1.0, 0.42, space);
  // M25 写实海色: 深海墨蓝 (低饱和) / 浅海灰青绿; 轨道端更深以衬出云带与大陆
  ou.uDeep.value.setRGB(lerp(0.020, 0.016, space), lerp(0.070, 0.074, space), lerp(0.140, 0.165, space), THREE.SRGBColorSpace);
  ou.uShallow.value.setRGB(lerp(0.060, 0.044, space), lerp(0.175, 0.165, space), lerp(0.200, 0.215, space), THREE.SRGBColorSpace);
  ou.uSky.value.setRGB(lerp(p.hor[0], SPACE_HOR[0], space), lerp(p.hor[1], SPACE_HOR[1], space), lerp(p.hor[2], SPACE_HOR[2], space), THREE.SRGBColorSpace);
  ou.uZen.value.setRGB(lerp(p.zen[0], SPACE_ZEN[0], space), lerp(p.zen[1], SPACE_ZEN[1], space), lerp(p.zen[2], SPACE_ZEN[2], space), THREE.SRGBColorSpace);
  // 云层壳与大气辉光壳共用同一太阳方向
  view.cloudMat.uniforms.uSunDir.value.copy(SUN);
  view.sunDirU.value.copy(SUN);
  view.atmoMat.uniforms.uSunDir.value.copy(SUN);
  // M10 后期调色随光照时段: 低角度阳光偏暖, 正午偏中性
  // M40 分离色调: 冷影 (青蓝) ↔ 暖高光 (金橙) — 电影调色常用的"色温对比"让人眼觉得画面更通透、更贵
  if (post) {
    const wt = orbit ? 0 : smoothstep(18, 4, TODS[todIdx].el);
    post.params.tint = [1 + 0.045 * wt, 1 + 0.004 * wt, 1 - 0.055 * wt];
    post.params.shadowTint = [1 - 0.075 * wt, 1 - 0.020 * wt, 1 + 0.095 * wt];
    post.params.highTint = [1 + 0.065 * wt, 1 + 0.015 * wt, 1 - 0.055 * wt];
  }
  return p;
}

/* ---------------- 主循环 / HUD ---------------- */
let biomeStr = '';
function flightStatus() {
  if (S.mode === 'orbit') return '轨道视角';
  let st;
  if (S.gamma > 0.03) st = '爬升';
  else if (S.gamma < -0.03) st = '下降';
  else st = '平飞';
  if (S.bank > 0.06) st += ' · 左转';
  else if (S.bank < -0.06) st += ' · 右转';
  return st;
}
function updateHUD(dt) {
  hudT -= dt;
  if (hudT > 0) return;
  hudT = 0.2;
  if (!world) return;
  const isOrb = S.mode === 'orbit';
  const refN = isOrb ? orb.n : S.n;
  const lat = Math.asin(clamp(refN.y, -1, 1)) * RAD;
  const lon = Math.atan2(refN.x, refN.z) * RAD;
  const g = groundAt(refN);
  const altShow = isOrb ? Math.max(0, camera.position.length() - R) : S.alt;
  if ($('hAp')) $('hAp').textContent = isOrb ? '轨道视角 · 看海内九州' : curApName;
  $('hLat').textContent = Math.abs(lat).toFixed(2) + '°' + (lat >= 0 ? 'N' : 'S');
  $('hLon').textContent = Math.abs(lon).toFixed(2) + '°' + (lon >= 0 ? 'E' : 'W');
  $('hAlt').textContent = isOrb ? Math.round(altShow / 1000) + ' km' : Math.round(altShow) + ' m';
  $('hAlt').title = (isOrb ? '轨道高度' : '距海平面') + ' · 地面 ' + Math.round(g) + ' m';
  const hd = ((-S.heading * RAD % 360) + 360) % 360;
  $('hHdg').textContent = Math.round(hd) + '°';
  $('hSpd').textContent = Math.round(S.ias * KT) + ' kt';
  $('hSpd').title = '指示空速 IAS ' + Math.round(S.ias * 3.6) + ' km/h · 真空速 TAS ' + Math.round(S.speed * 3.6) + ' km/h';
  $('hVs').textContent = (S.vs >= 0 ? '+' : '') + S.vs.toFixed(1) + ' m/s';
  $('hThr').textContent = Math.round(S.throttle * 100) + '%';
  const st = flightStatus();
  const stEl = $('hSt');
  stEl.textContent = st;
  biomeStr = world.sample(lat, lon).biome;
  if ($('hBiome')) $('hBiome').textContent = isOrb ? '—' : biomeStr;
  if (isOrb) { $('hSpd').textContent = '—'; $('hVs').textContent = '—'; $('hThr').textContent = '—'; }
  if ($('hGnd')) $('hGnd').textContent = Math.round(g) + ' m';
  const stt = view.stats();
  $('hTiles').textContent = stt.vis + '/' + stt.tiles;
  $('hPend').textContent = stt.pending;
  $('hFps').textContent = Math.round(fpsEma);
  // 坐标调试面板
  if (dbg && dbg.open) {
    const cm = camera.position, cmd = cm.length();
    const clat = Math.asin(clamp(cm.y / cmd, -1, 1)) * RAD, clon = Math.atan2(cm.x, cm.z) * RAD;
    const ws = world.sample(lat, lon);
    dbg.setLive(
      `<div class="k">飞机</div><div>${Math.abs(lat).toFixed(4)}°${lat >= 0 ? 'N' : 'S'} · ${Math.abs(lon).toFixed(4)}°${lon >= 0 ? 'E' : 'W'}</div>` +
      `<div class="k">高度</div><div>${S.alt.toFixed(1)} m (地面 ${g.toFixed(1)} m) · 航向 ${hd.toFixed(1)}°</div>` +
      `<div class="k">空速</div><div>IAS ${(S.ias * KT).toFixed(1)} kt / TAS ${S.speed.toFixed(1)} m/s · 升降 ${S.vs.toFixed(2)} m/s</div>` +
      `<div class="k">气动</div><div>迎角 α ${(S.alpha * RAD).toFixed(1)}° · 航迹 γ ${(S.gamma * RAD).toFixed(1)}° · 坡度 ${(S.bank * RAD).toFixed(1)}° · 襟翼 ${C172.flapDeg[S.flaps]}°</div>` +
      `<div class="k">状态</div><div>${st} · 油门 ${Math.round(S.throttle * 100)}% · ${S.onGround ? '地面' : '空中'}</div>` +
      `<div class="k">相机</div><div>${Math.abs(clat).toFixed(3)}°${clat >= 0 ? 'N' : 'S'} · ${Math.abs(clon).toFixed(3)}°${clon >= 0 ? 'E' : 'W'} · ${Math.round(cmd - R)} m</div>` +
      `<div class="k">世界</div><div>${ws.biome} · h ${ws.h.toFixed(1)} m · 距岸 ${ws.sd.toFixed(1)} km · 瓦片 ${stt.vis}/${stt.tiles} 待建 ${stt.pending}</div>` +
      `<div class="k">渲染</div><div>${renderer.info.render.calls} draw · ${(renderer.info.render.triangles / 1000).toFixed(0)}k 三角 · 像素比 ${renderer.getPixelRatio().toFixed(2)} · 画质 ${qualityLabel()}</div>`
    );
    dbg.setFields({ lat, lon, alt: S.alt, hdg: hd, spd: S.speed });
    dbg.setLiveCopy(`${lat.toFixed(4)}, ${lon.toFixed(4)}, ${Math.round(S.alt)}`);
  }
  // toast 自动隐去
  const tel = $('toast');
  if (tel && toastUntil && performance.now() > toastUntil) { tel.style.opacity = '0'; toastUntil = 0; }
}

function render() {
  if (post && post.enabled) post.render(scene, camera, performance.now() * 0.001);
  else renderer.render(scene, camera);
}

/* ---------------- 轨道视角: 自转 / 点选飞入 / 起降点标记 (M5) ---------------- */
function stepOrbit(dt) {
  if (orbitFx.active) {
    orbitFx.t += dt;
    const k = clamp(orbitFx.t / orbitFx.dur, 0, 1);
    const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
    const a = orbitFx.fromN, b = orbitFx.toN;
    const ang = Math.acos(clamp(a.dot(b), -1, 1));
    if (ang < 1e-4) orb.n.copy(b);
    else {
      const sa = Math.sin(ang);
      const wa = Math.sin((1 - e) * ang) / sa, wb = Math.sin(e * ang) / sa;
      orb.n.copy(a).multiplyScalar(wa).addScaledVector(b, wb).normalize();
    }
    orb.dist = orbitFx.fromD * Math.pow(orbitFx.toD / orbitFx.fromD, e);
    if (k >= 1) { const ap = orbitFx.ap; orbitFx.active = false; enterAirport(ap); }
    return;
  }
  // 地球仪自转 (拖拽后暂停 6 s 再恢复)
  if (orb.auto && performance.now() > orb.autoResume) {
    _q.setFromAxisAngle(_Y, ORB_SPIN * dt);
    orb.n.applyQuaternion(_q).normalize();
  }
  // 太阳缓慢东移: 晨昏线扫过地表, 光亮面/黑暗面随时间变化
  if (sunDrift && !orbitFx.active) {
    sunLon += SUN_DRIFT * dt;
    if (sunLon > 180) sunLon -= 360;
    latLonDir(SUN0.lat, sunLon, SUNW).normalize();
  }
}

// 飞入起降点: 起降点上空就位 (轨道 → 飞行)
function enterAirport(ap) {
  if (!ap) return;
  setAirport(ap, { mode: 'fly' });
  forestForce = true;
  toast(`${ap.name} · ${ap.code} — A/D 转向 · W/S 升降 · 拖动环视 · V 回轨道`, 5);
}

// 从轨道视角推进到某起降点 (镜头俯冲推近 → 切到跑道)
function startFlyTo(ap) {
  if (!ap) return;
  if (S.mode !== 'orbit') { enterAirport(ap); advance(0.001); updateHUD(1); return; }
  if (orbitFx.active) return;
  orbitFx.active = true; orbitFx.t = 0; orbitFx.dur = 1.7; orbitFx.ap = ap;
  orbitFx.fromN.copy(orb.n); orbitFx.fromD = orb.dist;
  latLonDir(ap.lat, ap.lon, orbitFx.toN).normalize();
  orbitFx.toD = R + 360000;
  orb.autoResume = performance.now() + 8000;
  updateOrbitMarks();
  toast(`前往 ${ap.name} · ${ap.code}`, 2.0);
}

const _proj = new THREE.Vector3();
function updateOrbitMarks() {
  if (!marksEl) return;
  const show = S.mode === 'orbit' && !orbitFx.active && !uiPaused && !(arrival && arrival.open);
  if (marksEl.style.display !== (show ? 'block' : 'none')) marksEl.style.display = show ? 'block' : 'none';
  if (!show) return;
  const cp = camera.position, cd = cp.length();
  const ux = cp.x / cd, uy = cp.y / cd, uz = cp.z / cd;
  const thresh = (R / cd) * 1.004; // 点在可见半球 (比相机地心夹角更靠前)
  const w = window.innerWidth, h = window.innerHeight;
  const zoomed = orb.dist < R * 1.6;
  if (marksEl.classList.contains('zoomed') !== zoomed) marksEl.classList.toggle('zoomed', zoomed);
  for (let i = 0; i < apMarks.length; i++) {
    const el = apMarks[i], d = apDirs[i];
    if (d.x * ux + d.y * uy + d.z * uz < thresh) { if (el.style.display !== 'none') el.style.display = 'none'; continue; }
    _proj.set(d.x, d.y, d.z).multiplyScalar(R).project(camera);
    const sx = (_proj.x * 0.5 + 0.5) * w, sy = (-_proj.y * 0.5 + 0.5) * h;
    if (el.style.display !== 'flex') el.style.display = 'flex';
    el.style.left = sx.toFixed(1) + 'px';
    el.style.top = sy.toFixed(1) + 'px';
    const cur = curAp && airports[i].id === curAp.id;
    if (el.classList.contains('cur') !== !!cur) el.classList.toggle('cur', !!cur);
  }
}

const _o = new THREE.Vector3(), _d1 = new THREE.Vector3(), _hit = new THREE.Vector3();
// 点击地球: 取射线与球面的交点方向, 选 6.5° 内最近的起降点飞入
function pickOrbitAt(cx, cy) {
  if (S.mode !== 'orbit' || orbitFx.active) return;
  const nx = (cx / window.innerWidth) * 2 - 1, ny = -(cy / window.innerHeight) * 2 + 1;
  const o = camera.position;
  _d1.set(nx, ny, 0.5).unproject(camera).sub(o).normalize();
  const b = o.dot(_d1);
  const disc = b * b - (o.lengthSq() - R * R);
  if (disc >= 0) _hit.copy(o).addScaledVector(_d1, -b - Math.sqrt(disc)).normalize();
  else _hit.copy(o).addScaledVector(_d1, -b).normalize();
  let best = null, bestDot = Math.cos(6.5 * DEG);
  for (let i = 0; i < airports.length; i++) {
    const d = apDirs[i], dot = d.x * _hit.x + d.y * _hit.y + d.z * _hit.z;
    if (dot > bestDot) { bestDot = dot; best = airports[i]; }
  }
  if (best) startFlyTo(best);
  else toast('点击金色标记选择起降点 · 按 P 打开完整列表', 2.2);
}

function advance(dt) {
  if (S.mode === 'fly') {
    if (tour && tour.active) { S.elapsed += dt; tour.update(dt, S, camSt); }
    else stepSim(dt);
  } else if (S.mode === 'orbit') stepOrbit(dt);
  updateCamera(dt);
  updateAircraft(dt);
  updateEnv();
  if (audio) audio.update(dt, { mode: S.mode, throttle: S.throttle, rpm: clamp(0.10 + S.throttle * 0.95, 0.10, 1.12), speed: S.speed, ias: S.ias, alt: S.alt, onGround: false, vs: S.vs });
  if (forest) { forest.update(camera, S.mode, forestForce); }
  if (scatter) { scatter.update(camera, S.mode, forestForce); }
  if (steam) steam.update(camera, S.mode, dt, renderer.domElement);
  forestForce = false;
  updateOrbitMarks();
  if (S.mode !== lastModeUI) {
    lastModeUI = S.mode;
    const ku = $('orbui'), kk = $('keys');
    if (ku) ku.style.display = S.mode === 'orbit' ? 'flex' : 'none';
    if (kk) kk.style.display = S.mode === 'orbit' ? 'none' : 'block';
    const cp = $('compass'); if (cp) cp.style.display = S.mode === 'orbit' ? 'none' : 'block';
  }
  // M40 探索: 发现检测 + 指南针 + 最近胜景提示
  if (discover) discover.update(dt, S.mode === 'orbit' ? orb.n : S.n, (((-S.heading * RAD) % 360) + 360) % 360, S.alt, S.mode);
  view.update(camera, renderer.domElement.height, dt);
  if (riverOverlay) riverOverlay.userData.sync(view);
  if (landmarks && landmarks.userData.sync) landmarks.userData.sync(nightF);
}

function frame(now) {
  requestAnimationFrame(frame);
  const rawDt = (now - lastNow) / 1000;
  const dt = Math.min(0.05, Math.max(0.001, rawDt));
  lastNow = now;
  if (!view) return;
  if (!paused && !uiPaused) {
    fpsEma = fpsEma * 0.9 + (1 / dt) * 0.1;
    if (rawDt > 0 && rawDt < 0.5) dynResTick(rawDt);
    advance(dt);
    updateHUD(dt);
  }
  render();
  if (perfHUD) perfHUD.tick(rawDt * 1000, renderer, view, qName, dynScale);
}

/* ---------------- 航图 / 抵达星球 / 起降点列表 ---------------- */
function planeFix() {
  const lat = Math.asin(clamp(S.n.y, -1, 1)) * RAD;
  const lon = Math.atan2(S.n.x, S.n.z) * RAD;
  const bearing = ((-S.heading * RAD) % 360 + 360) % 360;
  return { lat, lon, bearing };
}
function openMap() {
  const p = planeFix();
  worldMap.setAircraft(p.lat, p.lon, p.bearing, curApName);
  worldMap.openMap();
  uiPaused = true;
}
function closeMap() {
  worldMap.close();
  uiPaused = false; lastNow = performance.now();
}
function toggleMap() { if (worldMap.open) closeMap(); else openMap(); }
function openApMenu() {
  if (apMenu.open) return;
  apMenu.setCurrent(airports[apIndex] ? airports[apIndex].id : null);
  apMenu.show();
  uiPaused = true;
}
function closeApMenu() {
  if (!apMenu.open) return;
  apMenu.close();
  uiPaused = false; lastNow = performance.now();
}
function toggleApMenu() { if (apMenu.open) closeApMenu(); else openApMenu(); }
// M32: 航图点击奇观 → 直达该奇观的最佳观赏机位 (西南 45° 俯视)
function flyToWonder(w) {
  if (!w) return;
  const lat = Math.asin(Math.max(-1, Math.min(1, w.cy))) * 180 / Math.PI;
  const lon = Math.atan2(w.cx, w.cz) * 180 / Math.PI;
  const h0 = world.heightAt(lat, lon);
  const rk = w.r != null ? w.r : (w.width ? w.width * 1.7 : 2.5);
  const distKm = rk * 1.9 + 1.2;
  const camAlt = h0 + Math.max(320, rk * 1000 * 0.42);
  const [cla, clo] = world.offset(lat, lon, 225, distKm);
  closeMap(); uiPaused = false; lastNow = performance.now();
  teleport(cla, clo, camAlt, -45);
  advance(0.001);
  toast('已飞往 · ' + w.name, 2.6);
}

/* ---------------- M40 探索发现 / 山海图鉴 / 电影巡航 ---------------- */
function showCineBeat(b) {
  const el = $('cineTitle'); if (!el) return;
  const k = el.querySelector('.ct-k'), t = el.querySelector('.ct-t'), s = el.querySelector('.ct-s');
  if (k) k.textContent = b.kicker || '';
  if (t) t.textContent = b.title || '';
  if (s) s.textContent = b.sub || '';
  el.classList.add('show');
  if (cineTimer) clearTimeout(cineTimer);
  cineTimer = setTimeout(() => el.classList.remove('show'), 5600);
  try { if (audio && audio.cue) audio.cue(true); } catch (_) { /* */ }
}
function endTourUI() {
  document.body.classList.remove('cinema');
  const ct = $('cineTitle'); if (ct) ct.classList.remove('show');
  camSt.mode = 0; camSt.yaw = 0; camSt.pitch = 0; camSt.zoom = 1; camSt.lastDrag = 0;
}
function startTour(routeId) {
  if (!tour) return false;
  const r = tour.routes.find((x) => x.id === routeId) || tour.routes[0];
  if (!r) return false;
  if (tourMenuOpen) toggleTourMenu(false);
  if (worldMap && worldMap.open) closeMap();
  if (apMenu && apMenu.open) closeApMenu();
  if (discover && discover.open) discover.closeJournal();
  uiPaused = false; lastNow = performance.now();
  orbitFx.active = false;
  const ap = airports.find((a) => a.id === r.apId) || airports[0];
  // 就位: 起降点上空 320 m AGL, 朝向航路; 之后每帧由 tour.update 接管 S (与手动操纵模型完全兼容)
  latLonDir(ap.lat, ap.lon, S.n).normalize();
  const g0 = groundAt(S.n);
  setAirport(ap, { mode: 'fly', alt: g0 + 320, speed: 46 });
  forestForce = true;
  document.body.classList.add('cinema');
  const ok = tour.start(r);
  advance(0.001);
  try { if (audio && audio.cue) audio.cue(true); } catch (_) { /* */ }
  toast('观光巡航 · ' + r.name + ' — 按 Esc 可随时接管', 3.4);
  return ok;
}
function stopTour(silent) {
  if (!tour || !tour.active) return;
  tour.stop();   // onEnd → endTourUI
  if (!silent) toast('已接管飞行 · A/D 转向 · W/S 升降 · V 轨道', 3);
}
function toggleTourMenu(force) {
  const el = $('tourui'); if (!el || !tour) return;
  const open = force != null ? !!force : !el.classList.contains('open');
  if (open) {
    const list = $('tuList');
    if (list) {
      const cn = ['壹', '贰', '叁', '肆', '伍', '陆'];
      list.innerHTML = tour.routes.map((r, i) =>
        `<div class="tu-row" data-id="${r.id}"><div class="tu-idx">${cn[i] || (i + 1)}</div>` +
        `<div class="tu-main"><div class="tu-name">${r.name}<span>${r.sub || ''}</span></div><div class="tu-desc">${r.desc || ''}</div></div>` +
        `<button class="tu-go" type="button" data-id="${r.id}">开始巡航</button></div>`).join('');
      list.querySelectorAll('.tu-row').forEach((row) => row.addEventListener('click', () => { startTour(row.dataset.id); }));
    }
    el.classList.add('open'); tourMenuOpen = true; uiPaused = true;
  } else {
    el.classList.remove('open'); tourMenuOpen = false; uiPaused = false; lastNow = performance.now();
  }
}
function flyToSpot(sp) {
  if (!sp) return;
  const v = sp.view || { brg: 225, distK: 9, agl: 480 };
  const [cla, clo] = world.offset(sp.lat, sp.lon, v.brg, v.distK);
  const alt = Math.max(300, Math.max(0, world.heightAt(cla, clo)) + (v.agl || 480));
  if (tour && tour.active) stopTour(true);
  if (worldMap && worldMap.open) closeMap();
  if (discover && discover.open) discover.closeJournal();
  uiPaused = false; lastNow = performance.now();
  teleport(cla, clo, alt, -((v.brg + 180) % 360));
  advance(0.001);
  toast('已飞往 · ' + sp.name, 2.6);
}
function toggleJournal() {
  if (!discover) return;
  if (worldMap && worldMap.open) closeMap();
  if (apMenu && apMenu.open) closeApMenu();
  discover.setDir(S.n);
  discover.toggleJournal();
}

function pickFromMap(ap) {
  const from = airports[apIndex];
  worldMap.close();
  if (apMenu) apMenu.close();
  uiPaused = true;
  if (from && from.id === ap.id) { setAirport(ap); advance(0.001); updateHUD(1); uiPaused = false; lastNow = performance.now(); return; }
  setAirport(ap);
  advance(0.001);
  updateHUD(1);
  if (arrival) {
    arrival.onClose = () => { uiPaused = false; lastNow = performance.now(); };
    arrival.show({ from: from || ap, to: ap, airports });
  } else { uiPaused = false; lastNow = performance.now(); }
}

function cycleTod() {
  todIdx = (todIdx + 1) % TODS.length;
  updateEnv();
  toast(`时段：${TODS[todIdx].name} · 太阳高度 ${TODS[todIdx].el}°`);
}

function setCamMode(i) {
  if (i < 0 || i >= CAM_MODES.length) return;
  camSt.mode = i; camSt.yaw = 0; camSt.pitch = 0; camSt.zoom = 1;
  toast(`视角：${CAM_MODES[i].name}`);
}
function togglePhoto() {
  photoMode = !photoMode;
  document.body.classList.toggle('photo', photoMode);
  toast(photoMode ? '摄影模式 · 按 H 恢复界面' : '界面已恢复', 1.8);
}

/* ---------------- 输入 ---------------- */
window.addEventListener('keydown', (e) => {
  const tag = e.target && e.target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return; // 面板输入中不触发飞行键
  ensureAudio();
  // M40: G 观光巡航菜单 / 退出; J 山海图鉴
  if (e.code === 'KeyG' && tour && !(arrival && arrival.open)) {
    if (tour.active) { stopTour(); e.preventDefault(); return; }
    if (apMenu && apMenu.open) closeApMenu();
    if (worldMap && worldMap.open) closeMap();
    toggleTourMenu(); e.preventDefault(); return;
  }
  if (e.code === 'KeyJ' && discover && !(arrival && arrival.open)) {
    if (tour.active) stopTour(true);
    toggleJournal(); e.preventDefault(); return;
  }
  if ((e.code === 'KeyP' || e.code === 'KeyM') && tour && tour.active && !(arrival && arrival.open)) stopTour(true);
  if (e.code === 'KeyP' && worldMap && !worldMap.open && !(arrival && arrival.open)) { toggleApMenu(); e.preventDefault(); return; }
  if (e.code === 'KeyM' && worldMap && !(arrival && arrival.open)) { if (apMenu && apMenu.open) closeApMenu(); toggleMap(); e.preventDefault(); return; }
  if (e.code === 'KeyC' && view && dbg) { if (!(arrival && arrival.open)) { dbg.toggle(); if (dbg.open) updateHUD(1); } e.preventDefault(); return; }
  if (e.code === 'Escape') {
    if (tour && tour.active) { stopTour(); return; }
    if (tourMenuOpen) { toggleTourMenu(false); return; }
    if (discover && discover.open) { discover.closeJournal(); return; }
    if (apMenu && apMenu.open) { closeApMenu(); return; }
    if (dbg && dbg.open) { dbg.close(); return; }
    if (worldMap && worldMap.open) { closeMap(); return; }
  }
  if (uiPaused) return;
  if (tour && tour.active) { e.preventDefault(); return; }   // 巡航中除 Esc/G 外不响应手动飞行键
  keys.add(e.code);
  if (e.code === 'KeyV' && view) {
    if (S.mode === 'orbit') {
      orbitFx.active = false;
      if (curAp) enterAirport(curAp); else { S.mode = 'fly'; forestForce = true; }
    } else {
      // M21a: 飞行 → 全球轨道: 沿当前方向平滑拉出到 2.35R, 拉出期间流送整树坍缩 (fastMerge), 直接看到整个星球
      // (旧行为是停在起飞点上空 ~1.9 km 的"局部轨道", 细节树继续 churn → 颜色变化十几秒且永远看不到星球)
      S.mode = 'orbit';
      orbitFx.active = true; orbitFx.t = 0; orbitFx.dur = 1.9; orbitFx.ap = null;
      orbitFx.fromN.copy(S.n).normalize(); orbitFx.fromD = R + Math.max(S.alt, 300);
      orbitFx.toN.copy(S.n).normalize(); orbitFx.toD = R * 2.35;
      orb.n.copy(orbitFx.fromN); orb.dist = orbitFx.fromD;
      orb.autoResume = performance.now() + 9000;
      forestForce = true;
    }
    updateCamera(0);
  }
  if (e.code === 'KeyL' && airports.length) {
    apIndex = (apIndex + 1) % airports.length;
    setAirport(airports[apIndex]);
    advance(0.001);
    toast(`已转场至 ${curApName}`);
  }
  if (e.code === 'KeyR') { if (airports[apIndex]) { setAirport(airports[apIndex]); advance(0.001); toast('回到起降点上空'); } }
  if (e.code === 'KeyT' && view) { cycleQuality(); e.preventDefault(); return; }
  if (e.code === 'KeyB') {
    if (S.mode === 'orbit') { sunDrift = !sunDrift; toast(sunDrift ? '时间流逝 开 · 晨昏线缓慢移动' : '时间流逝 暂停 · [ ] 可手动移动太阳', 3.2); }
    else { cycleTod(); }
    e.preventDefault(); return;
  }
  if (e.code === 'BracketLeft' || e.code === 'BracketRight') {
    if (S.mode === 'orbit') {
      sunLon += (e.code === 'BracketLeft' ? -15 : 15);
      if (sunLon > 180) sunLon -= 360; if (sunLon < -180) sunLon += 360;
      latLonDir(SUN0.lat, sunLon, SUNW).normalize();
      updateEnv();
      toast(`太阳移至 ${Math.round(sunLon)}°E · 拖动地球或等待观察晨昏线`, 2.4);
    }
    e.preventDefault(); return;
  }
  if (e.code === 'KeyH') { togglePhoto(); e.preventDefault(); return; }
  if (e.code === 'KeyI') { if (perfHUD) perfHUD.toggle(); e.preventDefault(); return; }
  if (e.code === 'KeyN') { ensureAudio(); if (audio) { const m = audio.toggleMute(); toast(m ? '已静音 · 按 N 恢复' : '声音开启'); } e.preventDefault(); return; }
  if (e.code === 'Digit1') { setCamMode(0); e.preventDefault(); return; }
  if (e.code === 'Digit2') { setCamMode(1); e.preventDefault(); return; }
  if (e.code === 'Digit3') { setCamMode(2); e.preventDefault(); return; }
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener('blur', () => keys.clear());

canvas.addEventListener('pointerdown', (e) => {
  ensureAudio();
  if (S.mode === 'fly') {
    // 飞行视角: 按住拖动环视 (松手 1.4 s 后自动回中)
    camSt.drag = true; camSt.lx = e.clientX; camSt.ly = e.clientY; camSt.lastDrag = performance.now();
    try { canvas.setPointerCapture(e.pointerId); } catch (_) { /* */ }
    return;
  }
  orb.drag = true; orb.lx = e.clientX; orb.ly = e.clientY; orb.moved = 0; orb.t0 = performance.now();
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointerup', (e) => {
  if (S.mode === 'fly') {
    camSt.drag = false; camSt.lastDrag = performance.now();
    try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* */ }
    return;
  }
  orb.drag = false; try { canvas.releasePointerCapture(e.pointerId); } catch (_) { /* */ }
  // 轨道视角单击 (非拖拽): 点地球选起降点
  if (S.mode === 'orbit' && orb.moved < 8 && performance.now() - orb.t0 < 650) pickOrbitAt(e.clientX, e.clientY);
});
canvas.addEventListener('pointermove', (e) => {
  if (S.mode === 'fly') {
    if (!camSt.drag) return;
    const dx = e.clientX - camSt.lx, dy = e.clientY - camSt.ly;
    camSt.lx = e.clientX; camSt.ly = e.clientY;
    camSt.yaw += dx * 0.0055;
    camSt.pitch = clamp(camSt.pitch + dy * 0.0038, -0.42, 1.15);
    camSt.lastDrag = performance.now();
    return;
  }
  if (!orb.drag || S.mode !== 'orbit') return;
  const dx = e.clientX - orb.lx, dy = e.clientY - orb.ly;
  orb.lx = e.clientX; orb.ly = e.clientY;
  orb.moved += Math.abs(dx) + Math.abs(dy);
  if (orb.moved > 2) orb.autoResume = performance.now() + 6000; // 拖拽后暂停自转 6 s
  if (orbitFx.active) return;
  // 自然拖拽方向: 手指往右拖 → 地球表面跟着往右转 (相机向西/向北移)
  const rot = (axis, ang) => { _q.setFromAxisAngle(axis, ang); orb.n.applyQuaternion(_q).normalize(); };
  rot(_Y, -dx * 0.0045);
  _right.crossVectors(_Y, orb.n);
  if (_right.lengthSq() < 1e-8) _right.set(1, 0, 0); else _right.normalize();
  rot(_right, -dy * 0.0045);
});
canvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  if (S.mode === 'orbit') { orb.dist = clamp(orb.dist * Math.exp(e.deltaY * 0.0011), R + 250, R * 4.5); return; }
  // 飞行视角: 滚轮拉近/推远相机 (0.45x ~ 2.4x)
  camSt.zoom = clamp(camSt.zoom * Math.exp(e.deltaY * 0.0011), 0.45, 2.4);
}, { passive: false });

window.addEventListener('resize', () => {
  applyPixelRatio();
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
});

/* ---------------- 启动 ---------------- */
const T_BOOT = performance.now();
async function boot() {
  const qs = new URLSearchParams(location.search);
  qName = readSavedQuality(); qCur = QUALITY[qName];
  perfHUD = new PerfHUD(qs.get('perf') === '1', BUILD);
  const note = $('bootNote');
  note.textContent = '正在读取世界配置…';
  const cfg = await (await fetch('./world/aurelia.world.json')).json();
  note.textContent = '正在建立山海界（大陆 / 山川 / 河湖 / 起降点）…';
  await new Promise((r) => setTimeout(r, 30));
  const t0 = performance.now();
  world = createWorld(cfg);
  const tWorld = performance.now() - t0;
  note.textContent = '正在生成近岸数据与地形…';
  // 近岸数据贴图 (R=浅水因子 G=陆地 B=深度): 供 M2 海洋着色器做浅海渐变与岸线浪花
  let coastTex = null, coastMask = null;
  try {
    coastTex = await new THREE.TextureLoader().loadAsync('./world/aurelia_coast.png');
    coastTex.wrapS = THREE.RepeatWrapping; coastTex.wrapT = THREE.ClampToEdgeWrapping;
    coastTex.minFilter = THREE.LinearMipmapLinearFilter; coastTex.magFilter = THREE.LinearFilter;
    coastTex.colorSpace = THREE.NoColorSpace;
    // 近岸贴图的陆地掩码 (G 通道) 读到内存: 粗 LOD 瓦片用它在 vertex 处求陆地占比 → 群岛/碎岸不再呈点阵
    try {
      const img = coastTex.image;
      const mw = img && (img.width || img.naturalWidth), mh = img && (img.height || img.naturalHeight);
      if (mw && mh) {
        const oc = document.createElement('canvas'); oc.width = mw; oc.height = mh;
        const octx = oc.getContext('2d', { willReadFrequently: true });
        octx.drawImage(img, 0, 0, mw, mh);
        const px = octx.getImageData(0, 0, mw, mh).data;
        const gm = new Uint8Array(mw * mh);
        for (let i = 0, n = mw * mh; i < n; i++) gm[i] = px[i * 4 + 1];
        coastMask = { w: mw, h: mh, g: gm };
      }
    } catch (_) { coastMask = null; }
  } catch (_) { coastTex = null; coastMask = null; }
  // M5 世界底图 (2048x1024 等距圆柱: 群系配色 + 山体晕渲) → 轨道/太空视距的宏观反照率
  let mapTex = null;
  try {
    mapTex = await new THREE.TextureLoader().loadAsync('./world/aurelia_map.png');
    mapTex.wrapS = THREE.RepeatWrapping; mapTex.wrapT = THREE.ClampToEdgeWrapping;
    mapTex.minFilter = THREE.LinearMipmapLinearFilter; mapTex.magFilter = THREE.LinearFilter;
    mapTex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    mapTex.colorSpace = THREE.SRGBColorSpace;
  } catch (_) { mapTex = null; }
  view = new PlanetView(world, scene, { seg: 24, pxPerVertex: qCur.pxPerVertex, budgetMs: qCur.budgetMs, shaderQ: qCur.shaderQ, coastTex, coastMask, mapTex });
  // M13: 后台 Worker 并行构建细瓦片 (不可用则自动退回主线程分帧构建)
  try {
    const hc = (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 4;
    view.initWorkers(cfg, Math.max(1, Math.min(4, hc - 1)));
  } catch (e) { /* 退回主线程 */ }
  R = view.R;
  // M13k: 矢量河流水面叠加 (贴合河槽的窄条带, 替代顶点色折线蓝块)
  try { riverOverlay = createRiverOverlay(world); scene.add(riverOverlay); } catch (e) { console.warn('[river] 叠加失败:', e && e.message); }
  // M14: 矢量乡道网 (机场/地点间最近邻连线, 贴地窄路面)
  try { roadOverlay = createRoadOverlay(world); scene.add(roadOverlay); } catch (e) { console.warn('[road] 叠加失败:', e && e.message); }
  airports = cfg.airports || [];
  // M17: 机场周边缓坡聚落 (农舍/院落)
  try { const stl = createSettlements(world, airports); scene.add(stl); enableShadows(stl, true, true); } catch (e) { console.warn('[settlement] 生成失败:', e && e.message); }
  // M28 城市与港口: 用户决定「先不造城市景观, 先把自然景观做壮美」(2027-01-02) → 暂不加入场景 (代码保留)
  // try { citiesGrp = createCities(world, cfg); scene.add(citiesGrp); enableShadows(citiesGrp, true, true); console.log('[cities]', JSON.stringify(citiesGrp.userData)); } catch (e) { console.warn('[cities] 生成失败:', e && e.message); }
  // M19: 山海经地点地标 (城郭 / 宫阙 / 神木 / 祭台 / 双阙) + 沿岸灯塔
  try { landmarks = createLandmarks(world, airports, cfg); scene.add(landmarks); enableShadows(landmarks, true, true); } catch (e) { console.warn('[landmark] 生成失败:', e && e.message); }
  // M41: 浮空岛群已移除 (用户反馈'悬浮在空中的山'不真实) —— 世界保持写实自然景观
  latLonDir(SUN0.lat, SUN0.lon, SUNW).normalize();
  SUN.copy(SUNW);
  forest = new Forest(world, scene);
  forest.meshes.forEach((im) => { im.castShadow = true; });   // M26: 三维树投影到地面
  // M28: 空旷群系地表点缀 (岩石/灌丛/草丛) — 避让跑道与城市
  try {
    scatter = new Scatter(world, scene, { sites: (world.wonders || []).filter((w) => w.type === 'caldera').map((w) => ({ x: w.cx, y: w.cy, z: w.cz, r: w.r * 1500 })) });
  } catch (e) { console.warn('[scatter] 生成失败:', e && e.message); }
  // M31: 地热彩池蒸汽 (GPU 顶点动画粒子)
  try { steam = new Steam(world, scene); } catch (e) { console.warn('[steam] 生成失败:', e && e.message); }
  apDirs = airports.map((a) => latLonDir(a.lat, a.lon, new THREE.Vector3()).normalize());

  // 简易起降点跑道面 (M3)
  airstrips = buildAirstrips(world, airports);
  scene.add(airstrips);
  enableShadows(airstrips, true, true);

  // 轨道视角起降点标记 (DOM 按钮, 位置每帧由 updateOrbitMarks 投影)
  marksEl = $('apmarks');
  if (marksEl) {
    apMarks = airports.map((ap) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'apmk'; b.title = `${ap.name} · ${ap.code}`;
      const dot = document.createElement('i'), lb = document.createElement('span');
      lb.textContent = `${ap.name} · ${ap.code}`;
      b.append(dot, lb);
      b.addEventListener('click', (ev) => { ev.stopPropagation(); startFlyTo(ap); });
      b.addEventListener('pointerdown', (ev) => ev.stopPropagation());
      marksEl.appendChild(b);
      return b;
    });
  }

  worldMap = new WorldMap({ airports, places: cfg.places || [], wonders: world.wonders || [], onPick: (ap) => pickFromMap(ap), onPickWonder: (w) => flyToWonder(w) });
  arrival = new ArrivalView();
  // M40 探索层: 胜景图鉴 (发现横幅 + 指南针) 与 观光巡航航线
  spots = buildSpots(world, cfg);
  discover = new Discover({
    spots, Rkm: R / 1000,
    onFly: (sp) => flyToSpot(sp),
    onSound: (ev) => { try { ensureAudio(); if (audio && ev === 'discover' && audio.chime) audio.chime(); } catch (_) { /* */ } },
    onOpenChange: (o) => { uiPaused = o; lastNow = performance.now(); },
  });
  discover.setDir(S.n);
  routes = buildRoutes(world, airports, cfg);
  tour = new ScenicTour({ routes, world, R, onBeat: (b) => showCineBeat(b), onEnd: () => endTourUI(), onFinish: () => { endTourUI(); toast('巡航结束 · 已交还操纵', 3.4); try { if (audio && audio.cue) audio.cue(false); } catch (_) { /* */ } } });
  { const tc = document.querySelector('#tourui .tu-close'); if (tc) tc.onclick = () => toggleTourMenu(false); }

  // 初始位点: 默认 Google Earth 式全球轨道开场 (可拖动自转 / 点选起降点飞入);
  // ?mode=fly 或 ?air=1 或 ?alt= 直接进飞行 (跑道/空中就位); ?mode=orbit&d=<km> 轨道指定距离
  const apParam = qs.get('ap') || 'taishan';
  apIndex = Math.max(0, airports.findIndex((a) => a.id === apParam));
  const altQ = qs.get('alt');
  const modeQ = qs.get('mode');
  const mode = (modeQ === 'fly' || qs.get('air') === '1' || altQ != null) ? 'fly' : 'orbit';
  const dKm = parseFloat(qs.get('d') || '');
  if (qs.get('tod') != null) { const ti = parseInt(qs.get('tod'), 10); if (ti >= 0 && ti < TODS.length) todIdx = ti; }

  apMenu = new AirportMenu({ airports, world, onPick: (ap) => pickFromMap(ap), onClose: () => { uiPaused = false; lastNow = performance.now(); } });
  apMenu.setCurrent(airports[apIndex].id);
  dbg = new DebugPanel({
    onTeleport: (v) => {
      teleport(v.lat, v.lon, v.alt, -v.hdg);
      S.speed = clamp(v.spd, 15, 100); S.throttle = 0.75; S.ias = S.speed * Math.sqrt(airDensity(S.alt) / 1.225);
      S.onGround = false;
      advance(0.001);
    },
    onGround: (v) => {
      latLonDir(v.lat, v.lon, S.n).normalize();
      const g = groundAt(S.n);
      S.alt = g + 300; altTarget = S.alt; S.heading = -v.hdg * DEG;
      S.speed = 55; S.throttle = 0.43; S.onGround = false;
      S.pitchF = 0.04; S.gamma = 0; S.bank = 0; S.vs = 0; S.flaps = 0; S.ias = S.speed * Math.sqrt(airDensity(S.alt) / 1.225); S.mode = 'fly';
      orb.n.copy(S.n); orb.dist = R + S.alt + 900;
      advance(0.001);
      toast(`已就位于 ${v.lat.toFixed(2)}°, ${v.lon.toFixed(2)}° 上空 300 m`);
    },
  });

  setAirport(airports[apIndex], {
    alt: altQ ? parseFloat(altQ) : undefined,
    mode,
    orbDist: Number.isFinite(dKm) ? R + dKm * 1000 : undefined,
  });
  if (mode === 'orbit') {
    latLonDir(ORB0.lat, ORB0.lon, orb.n).normalize();
    orb.dist = Number.isFinite(dKm) ? R + dKm * 1000 : R * ORB0.dist;
    orb.auto = qs.get('spin') !== '0';
    orb.autoResume = 0;
    updateCamera(0);
  }
  if (qs.get('lat') != null && qs.get('lon') != null) {
    if (modeQ !== 'orbit') S.mode = 'fly';
    teleport(parseFloat(qs.get('lat')), parseFloat(qs.get('lon')), parseFloat(qs.get('alt') || '1500'), parseFloat(qs.get('hdg') || '0'));
  }

  $('hud').style.display = 'block';
  const qbtn = $('qbtn'); if (qbtn) { qbtn.style.display = 'block'; qbtn.onclick = () => cycleQuality(); }
  applyQuality(qName, { save: false });

  // 预热: 建完首屏粗瓦片 (并等 Worker 首批细瓦片回来) 再揭开, 之后剩余瓦片在后台流式细化
  const tPrewarm = performance.now();
  $('bootNote').textContent = mode === 'orbit' ? '正在铺展山海界的地表与云层…' : '正在铺展近景地形…';
  do {
    advance(0.001);
    // 有 Worker 时让出事件循环, 回收后台并行建好的瓦片
    if (view.pendingCount > 0 && view.workers) await new Promise((r) => setTimeout(r, 0));
  } while (view.pendingCount > 0 && performance.now() - tPrewarm < 1800);
  $('boot').style.display = 'none';
  window.__m1 = {
    S, orb, view, camera, scene, renderer, world, cfg, SUN, SUNW, keys, orbitFx,
    get forest() { return forest; },
    get scatter() { return scatter; },
    get steam() { return steam; },
    get cities() { return citiesGrp ? citiesGrp.userData : null; },
    get map() { return worldMap; }, get arrival() { return arrival; },
    get apMenu() { return apMenu; }, get dbg() { return dbg; },
    openMap, closeMap, pickFromMap, openApMenu, closeApMenu, toast, pickOrbitAt,
    flyTo: (id) => {
      const i = airports.findIndex((a) => a.id === id || a.code === id);
      if (i >= 0) { startFlyTo(airports[i]); advance(0.001); }
    },
    enterAirport: (id) => {
      const i = airports.findIndex((a) => a.id === id || a.code === id);
      if (i >= 0) { orbitFx.active = false; enterAirport(airports[i]); advance(0.001); updateHUD(1); }
    },
    orbitOpen: (lat, lon, distR) => {
      S.mode = 'orbit'; orbitFx.active = false;
      latLonDir(lat != null ? lat : ORB0.lat, lon != null ? lon : ORB0.lon, orb.n).normalize();
      orb.dist = R * (distR != null ? distR : ORB0.dist);
      updateCamera(0); advance(0.001); updateHUD(1);
    },
    setOrbitAuto: (b) => { orb.auto = !!b; },
    get R() { return R; },
    get altTarget() { return altTarget; },
    tWorld: Math.round(tWorld),
    readyMs: Math.round(performance.now() - T_BOOT),
    setPaused: (b) => { paused = !!b; },
    setKeys: (arr) => { keys.clear(); for (const c of arr || []) keys.add(c); },
    sim: (n = 1, dt = 1 / 30) => { for (let i = 0; i < n; i++) advance(dt); updateHUD(1); return window.__m1.info(); },
    step: (n = 1, dt = 1 / 30) => { for (let i = 0; i < n; i++) advance(dt); updateHUD(1); render(); return view.stats(); },
    render: () => { updateHUD(1); render(); },
    renderOnly: () => render(),
    setAirport: (id, opts = {}) => {
      const i = airports.findIndex((a) => a.id === id || a.code === id);
      if (i >= 0) { apIndex = i; setAirport(airports[i], opts); forestForce = true; }
      advance(0.001);
    },
    teleport: (lat, lon, alt, hdg) => { teleport(lat, lon, alt, hdg); advance(0.001); },
    orbitTo: (lat, lon, dKm) => {
      latLonDir(lat, lon, orb.n).normalize(); orb.dist = R + dKm * 1000; S.mode = 'orbit'; advance(0.001);
    },
    setSun: (lat, lon) => { if (lat != null) SUN0.lat = lat; if (lon != null) sunLon = lon; latLonDir(SUN0.lat, sunLon, SUNW).normalize(); updateEnv(); advance(0.001); return { lat: SUN0.lat, lon: sunLon }; },
    get sun() { return { lat: SUN0.lat, lon: sunLon, drift: sunDrift }; },
    flyMode: () => { S.mode = 'fly'; forestForce = true; advance(0.001); },
    flyToWonder: (id) => { const w = (world.wonders || []).find((x) => x.id === id || x.name === id); if (w) flyToWonder(w); return !!w; },
    setQuality: (q, opts) => { if (typeof q === 'string') applyQuality(q, Object.assign({ save: true }, opts || {})); else view.setQuality(q); advance(0.001); },
    get post() { return post; },
    setPost: (p) => { if (post && p) Object.assign(post.params, p); },
    renderDirect: () => { if (post) post.enabled = false; renderer.render(scene, camera); if (post) post.enabled = true; },
    cycleQuality: () => { cycleQuality(); advance(0.001); },
    setTod: (i) => { if (i >= 0 && i < TODS.length) { todIdx = i | 0; updateEnv(); advance(0.001); } return TODS[todIdx].name; },
    cam: camSt,
    setCamMode: (i) => { setCamMode(i); advance(0.001); },
    togglePhoto: () => { togglePhoto(); },
    get photo() { return photoMode; },
    get audio() { return audio; },
    get landmarks() { return landmarks ? landmarks.userData : null; },
    // M40 探索 / 巡航接口
    get discover() { return discover; },
    get tour() { return tour; },
    get spots() { return spots; },
    get routes() { return routes; },
    startTour: (id) => startTour(id || (tour && tour.routes[0] && tour.routes[0].id)),
    stopTour: (silent) => stopTour(silent),
    toggleTourMenu: (f) => toggleTourMenu(f),
    toggleJournal: () => toggleJournal(),
    flyToSpot: (id) => { const sp = spots && spots.find((s) => s.id === id || s.name === id); if (sp) flyToSpot(sp); return !!sp; },
    markFound: (id) => (discover ? discover.markFound(id) : false),
    ensureAudio: () => { ensureAudio(); return !!audio && audio.started; },
    tod: () => ({ idx: todIdx, name: TODS[todIdx].name, el: TODS[todIdx].el, az: TODS[todIdx].az }),
    quality: () => ({ name: qName, label: qCur.label, dynScale: +dynScale.toFixed(3), pixelRatio: +renderer.getPixelRatio().toFixed(3), autoRes, pxPerVertex: view.pxPerVertex, maxLevel: view.maxLevel, shaderQ: view.shaderQ }),
    perf: () => perfHUD ? perfHUD.summary() : null,
    togglePerf: () => perfHUD ? perfHUD.toggle() : false,
    setAutoRes: (b) => { autoRes = !!b; },
    setDynScale: (s) => { autoRes = false; dynScale = clamp(+s || 1, 0.4, 1); applyPixelRatio(); refreshQLabel(); advance(0.001); },
    stats: () => view.stats(),
    info: () => ({
      alt: S.alt, lat: Math.asin(clamp(S.n.y, -1, 1)) * RAD, lon: Math.atan2(S.n.x, S.n.z) * RAD,
      mode: S.mode, speed: S.speed, kias: S.ias * KT, vs: S.vs, onGround: S.onGround, flaps: S.flaps,
      throttle: S.throttle, stall: S.stall, gamma: S.gamma, alpha: S.alpha, status: flightStatus(),
      heading: -S.heading * RAD, bank: S.bank * RAD,
    }),
  };
  lastNow = performance.now();
  requestAnimationFrame(frame);
  window.__m1Ready = true;
  // 构建标记: 让用户能确认浏览器加载的不是缓存的旧代码; 同时检测软件渲染给出可行动的提示
  try {
    const gl = renderer.getContext();
    const ext = gl && gl.getExtension('WEBGL_debug_renderer_info');
    const gpu = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : '';
    const soft = /swiftshader|llvmpipe|softpipe|basic\s*render/i.test(gpu);
    console.log('[TAILWIND] build ' + BUILD + ' · GPU: ' + (gpu || 'unknown'));
    toast(soft
      ? `山海界 ${BUILD} 已加载 · ⚠ 检测到软件渲染 (${gpu.slice(0, 40)}) — 请在浏览器设置开启硬件加速后重启浏览器`
      : `山海界 ${BUILD} 已加载`, 6);
  } catch (_) { /* */ }
}

boot().catch(fail);
