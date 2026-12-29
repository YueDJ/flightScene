import * as THREE from 'three';
import { clamp, lerp, noise1 } from './noise.js';
import { SCENES, sceneById, terrainHeight, zoneLabel, cityInfo, sunDirFromHour, fmtDuration, fmtClock } from './scenes.js';
import { Sky } from './sky.js';
import { World } from './world.js';
import { Aircraft, LIVERIES } from './aircraft.js';
import { Ambience } from './audio.js';
import { PostFX } from './post.js';
import { CITY_SPACING, CITY_Z0 } from './metropolis.js';
import { FlightMap } from './flightmap.js';
import { JourneyGlobe } from './journeyglobe.js';

const $ = id => document.getElementById(id);
const CRUISE_SPEED = 40; // m/s ≈ 144 km/h · 舒缓巡航
const DEFAULT_SEEDS = { alpine: 10541, city: 1013, snow: 2027, forest: 3041, ocean: 4057, plains: 5077, hills: 6091 };
const START_PROGRESS = 3600;
const startAtOf = sc => (sc && sc.startAt != null ? sc.startAt : START_PROGRESS);

/* ---------------- renderer ---------------- */
const canvas = $('scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
} catch (e) {
  $('boot').innerHTML = '<div class="boot-note">当前浏览器不支持 WebGL，无法启动飞行。</div>';
  throw e;
}
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.NoToneMapping;
renderer.setClearColor(0x0a1420);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const sky = new Sky(scene);
const world = new World(scene, renderer);
const aircraft = new Aircraft();
scene.add(aircraft.group);
scene.add(aircraft.camera);
const ambience = new Ambience();
const post = new PostFX(renderer);
let exposure = 1.0, bloom = 0.32;

const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
envScene.add(new THREE.Mesh(sky.dome.geometry, sky.dome.material));
let envRT = null, envBucket = -999, envLast = -10;
function updateEnv(elDeg, realT) {
  const bucket = Math.round(elDeg / 15);
  if (bucket === envBucket || realT - envLast < 8) return;
  envBucket = bucket; envLast = realT;
  const rt = pmrem.fromScene(envScene, 0, 1, 100000);
  if (envRT) envRT.dispose();
  envRT = rt;
  scene.environment = rt.texture;
}

/* ---------------- state ---------------- */
const S = {
  mode: 'preflight',
  sceneId: 'alpine', sc: null,
  seeds: { ...DEFAULT_SEEDS },
  progress: 0, offset: 0, alt: 560,
  heading: 0, bank: 0, pitchF: 0, throttle: 0.84, speed: CRUISE_SPEED,
  introT: 0, flightSec: 0, travel: 0,
  durationSec: 1800,
  daySpeed: 10,
  startHour: 10.5, solarH: 10.5,
  cruiseAlt: 560,
  cloudDensity: 0.42,
  turbulence: 0.10,
  pitch: 11, fov: 60,
  quality: 'high',
  livery: LIVERIES[0],
  hudOn: true,
  input: { a: false, d: false, w: false, s: false, thrUp: false, thrDn: false },
  sunEl: 20,
  elapsed: 0,
};
const camWorld = new THREE.Vector3();
const shadowFocus = new THREE.Vector3();
let camPitch = -11 * Math.PI / 180, camYaw = 0, camRoll = 0;
let camBobY = 0; // 云台式相机: 机体颠簸只保留很小比例并做阻尼, 避免整幅画面跟着抖
const drag = { on: false, x0: 0, y0: 0, dx: 0, dy: 0 };

const globe = new JourneyGlobe();
const flightMap = new FlightMap({ S, onFinish: () => arrive(), onToast: m => toast(m) });
flightMap.globe = globe;

/* ---------------- quality / resize ---------------- */
function applyQuality() {
  const cap = S.quality === 'low' ? 1 : S.quality === 'medium' ? 1.5 : 2;
  const pr = Math.min(window.devicePixelRatio || 1, cap);
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setQuality(S.quality);
  post.setSize(window.innerWidth, window.innerHeight, pr);
  world.setQuality(S.quality);
  sky.setCloudSteps(S.quality);
  aircraft.applyAspect(window.innerWidth / window.innerHeight);
}
window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setSize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
  aircraft.applyAspect(window.innerWidth / window.innerHeight);
  if (flightMap.modalOpen) flightMap._fitModalCanvas();
  if (flightMap.arriveOpen) flightMap._sizeArMapCanvas();
});

/* ---------------- 场景卡片 SVG ---------------- */
function sceneArt(sc) {
  const a = sc.art;
  const gid = `sky-${sc.id}`;
  let body = '';
  const sun = `<circle cx="122" cy="20" r="9" fill="${a.sun}" opacity="0.95"/>`;
  const far = `<path d="M0 52 L26 34 L48 50 L74 30 L102 52 L128 38 L160 54 L160 90 L0 90 Z" fill="${a.far}"/>`;
  if (sc.id === 'alpine') {
    body = `<path d="M0 56 L20 32 L36 48 L60 12 L82 46 L106 20 L128 46 L144 30 L160 52 L160 90 L0 90 Z" fill="${a.far}"/>
      <g fill="${a.accent}">
        <path d="M60 12 L71 31 L65 29 L61 35 L56 28 L50 32 Z"/>
        <path d="M106 20 L116 37 L111 35 L107 41 L102 33 L96 37 Z"/>
        <path d="M20 32 L28 44 L24 42 L20 46 L16 40 L12 43 Z"/>
        <path d="M144 30 L151 41 L147 39 L144 43 L140 38 L136 41 Z"/>
      </g>
      <path d="M0 62 Q34 50 66 60 T118 54 T160 60 L160 90 L0 90 Z" fill="${a.mid}"/>
      <rect x="0" y="64" width="160" height="26" fill="${a.water}"/>
      <path d="M0 68 Q34 56 66 65 T118 60 T160 65 L160 68 Q118 63 66 68 T0 71 Z" fill="${a.near}"/>
      <g stroke="#ffffff" stroke-opacity="0.28" stroke-width="1">
        <line x1="26" y1="73" x2="88" y2="73"/><line x1="52" y1="79" x2="128" y2="79"/><line x1="16" y1="85" x2="70" y2="85"/>
      </g>
      <path d="M0 71 Q34 59 66 68 T118 63 T160 68" stroke="${a.sun}" stroke-width="1.2" fill="none" opacity="0.75"/>
      <g fill="${a.mid}">
        <path d="M10 71 L14 58 L18 71 Z"/><path d="M22 69 L26 54 L30 69 Z"/><path d="M36 69 L41 52 L46 69 Z"/><path d="M52 70 L56 57 L60 70 Z"/>
        <path d="M96 67 L101 50 L106 67 Z"/><path d="M112 66 L116 54 L120 66 Z"/><path d="M128 67 L133 51 L138 67 Z"/><path d="M146 68 L150 56 L154 68 Z"/>
      </g>
      <g fill="#f2efe6"><rect x="70" y="60" width="7" height="5"/><rect x="80" y="62" width="6" height="4"/></g>
      <g fill="#8a4a34"><path d="M69 60 L73.5 56 L78 60 Z"/><path d="M79 62 L83 59 L87 62 Z"/></g>`;
  } else if (sc.id === 'city') {
    body = `${far}
      <rect x="0" y="60" width="160" height="30" fill="${a.near}"/>
      <path d="M0 78 Q40 72 80 78 T160 76 L160 90 L0 90 Z" fill="${a.water}"/>
      <g fill="${a.accent}">
        <rect x="18" y="40" width="12" height="26"/><rect x="34" y="30" width="10" height="36"/>
        <rect x="58" y="44" width="14" height="22"/><rect x="96" y="36" width="11" height="30"/>
        <rect x="112" y="46" width="13" height="20"/><rect x="132" y="40" width="9" height="26"/>
      </g>
      <g fill="#7d94a8"><rect x="46" y="24" width="9" height="42"/><rect x="76" y="32" width="12" height="34"/><rect x="122" y="28" width="8" height="38"/></g>
      <g fill="#5aa838"><circle cx="14" cy="64" r="4"/><circle cx="54" cy="66" r="4"/><circle cx="92" cy="65" r="4"/><circle cx="148" cy="64" r="4"/></g>`;
  } else if (sc.id === 'snow') {
    body = `<path d="M0 56 L30 22 L52 48 L82 16 L112 50 L138 30 L160 56 L160 90 L0 90 Z" fill="${a.far}"/>
      <path d="M30 22 L40 36 L24 36 Z M82 16 L94 34 L70 34 Z M138 30 L148 42 L128 42 Z" fill="#ffffff"/>
      <rect x="0" y="62" width="160" height="28" fill="${a.near}"/>
      <path d="M0 80 Q50 74 100 80 T160 78 L160 90 L0 90 Z" fill="${a.water}"/>
      <g fill="${a.accent}">
        <path d="M20 70 L25 54 L30 70 Z"/><path d="M44 72 L49 56 L54 72 Z"/><path d="M104 70 L109 52 L114 70 Z"/><path d="M130 72 L135 58 L140 72 Z"/>
      </g>
      <g fill="#ffffff"><path d="M22 62 L25 54 L28 62 Z"/><path d="M46 64 L49 56 L52 64 Z"/><path d="M106 61 L109 52 L112 61 Z"/><path d="M132 65 L135 58 L138 65 Z"/></g>`;
  } else if (sc.id === 'forest') {
    body = `${far}
      <rect x="0" y="56" width="160" height="34" fill="${a.near}"/>
      <path d="M0 82 Q30 76 60 82 T120 80 T160 84 L160 90 L0 90 Z" fill="${a.water}"/>
      <g fill="${a.mid}">
        <circle cx="12" cy="58" r="8"/><circle cx="30" cy="54" r="9"/><circle cx="50" cy="58" r="8"/><circle cx="70" cy="53" r="9"/>
        <circle cx="90" cy="58" r="8"/><circle cx="110" cy="54" r="9"/><circle cx="130" cy="58" r="8"/><circle cx="150" cy="55" r="9"/>
      </g>
      <g fill="${a.accent}" opacity="0.85">
        <circle cx="22" cy="66" r="7"/><circle cx="42" cy="68" r="7"/><circle cx="62" cy="66" r="7"/><circle cx="82" cy="68" r="7"/>
        <circle cx="102" cy="66" r="7"/><circle cx="122" cy="68" r="7"/><circle cx="142" cy="66" r="7"/>
      </g>`;
  } else if (sc.id === 'ocean') {
    body = `<rect x="0" y="44" width="160" height="46" fill="${a.water}"/>
      <path d="M0 44 L160 44 L160 52 Q80 48 0 52 Z" fill="${a.far}" opacity="0.5"/>
      <ellipse cx="46" cy="66" rx="26" ry="9" fill="${a.near}"/>
      <ellipse cx="46" cy="63" rx="18" ry="6" fill="${a.mid}"/>
      <ellipse cx="118" cy="76" rx="20" ry="7" fill="${a.near}"/>
      <ellipse cx="118" cy="73" rx="13" ry="5" fill="${a.mid}"/>
      <g fill="#2d7a3a"><circle cx="40" cy="60" r="4"/><circle cx="52" cy="59" r="4"/><circle cx="114" cy="70" r="3"/><circle cx="123" cy="70" r="3"/></g>
      <path d="M0 86 Q40 82 80 86 T160 84" stroke="#ffffff" stroke-width="1.4" fill="none" opacity="0.5"/>`;
  } else if (sc.id === 'plains') {
    body = `<rect x="0" y="50" width="160" height="40" fill="${a.near}"/>
      <g opacity="0.9">
        <rect x="0" y="52" width="40" height="12" fill="${a.mid}"/><rect x="44" y="52" width="52" height="12" fill="${a.accent}"/>
        <rect x="100" y="52" width="60" height="12" fill="${a.mid}"/><rect x="0" y="68" width="60" height="14" fill="${a.accent}"/>
        <rect x="64" y="68" width="48" height="14" fill="${a.near}"/><rect x="116" y="68" width="44" height="14" fill="${a.mid}"/>
      </g>
      <path d="M0 84 Q60 80 120 86 T160 84 L160 90 L0 90 Z" fill="${a.water}"/>
      <g stroke="#f4f4f0" stroke-width="2"><line x1="86" y1="50" x2="86" y2="28"/></g>
      <g stroke="#f4f4f0" stroke-width="2.4" stroke-linecap="round">
        <line x1="86" y1="28" x2="86" y2="16"/><line x1="86" y1="28" x2="96" y2="34"/><line x1="86" y1="28" x2="76" y2="34"/>
      </g>`;
  } else {
    body = `<circle cx="80" cy="40" r="13" fill="${a.sun}" opacity="0.9"/>
      <path d="M0 58 Q30 40 60 56 T120 52 T160 58 L160 90 L0 90 Z" fill="${a.far}"/>
      <path d="M0 68 Q40 52 80 66 T160 64 L160 90 L0 90 Z" fill="${a.mid}"/>
      <path d="M0 80 Q50 68 100 78 T160 76 L160 90 L0 90 Z" fill="${a.near}"/>
      <ellipse cx="112" cy="80" rx="24" ry="6" fill="${a.water}"/>
      <g fill="#3d7a2c"><circle cx="24" cy="72" r="4"/><circle cx="48" cy="76" r="4"/><circle cx="70" cy="72" r="4"/></g>`;
  }
  return `<svg viewBox="0 0 160 90" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid slice">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${a.sky[0]}"/><stop offset="1" stop-color="${a.sky[1]}"/>
    </linearGradient></defs>
    <rect width="160" height="90" fill="url(#${gid})"/>${sun}${body}</svg>`;
}

/* ---------------- 场景加载 ---------------- */
function loadScene(id, keepProgress = false) {
  const base = sceneById(id);
  S.sceneId = id;
  S.sc = { ...base, seed: S.seeds[id] ?? DEFAULT_SEEDS[id] ?? 1234 };
  world.setScene(S.sc);
  S.cloudDensity = S.sc.cloud;
  world.setCloudDensity(S.cloudDensity);
  $('cloudSlider').value = Math.round(S.cloudDensity * 100);
  $('cloudOut').textContent = `${Math.round(S.cloudDensity * 100)}%`;
  if (!keepProgress) {
    S.progress = startAtOf(S.sc); S.offset = 0;
    S.heading = 0; S.bank = 0; S.pitchF = 0; S.throttle = 0.86; S.travel = 0;
    const g0 = world.groundAhead(S.progress, 0, 1600, 0);
    // 起飞点已在巡航高度附近: 开飞后自动爬升一小段即可到达巡航高度
    S.alt = Math.max(g0 + 200, S.cruiseAlt - 150);
    S.introT = 0; S.flightSec = 0; S.speed = 90;
    S.solarH = S.startHour;
    camYaw = 0; camRoll = 0; camPitch = -S.pitch * Math.PI / 180;
  }
  $('topScene').textContent = S.sc.name;
  $('hudScene').textContent = S.sc.name;
  $('hudSceneEn').textContent = S.sc.en;
  $('sceneSelect').value = id;
  document.querySelectorAll('.scene-card').forEach(c => c.classList.toggle('on', c.dataset.scene === id));
  flightMap.resetForScene(S.sc, S.offset, S.progress);
  buildRibbon();
  updateSummary();
}

/* ---------------- 航程丝带 ---------------- */
const ZONE_TICKS = {
  alpine: ['云杉林海', '镜湖之畔', '雪峰峡谷', '湖畔公路', '镜湖上游'],
  snow: ['雪原谷地', '针叶林带', '峰脊雪线', '冰河谷地'],
  forest: ['林间空地', '河流蜿蜒', '密林深处', '晨光林缘'],
  ocean: ['沙滩环岛', '深海蓝洞', '珊瑚浅滩', '孤岛群'],
  plains: ['麦田拼布', '风车田埂', '河渠灌区', '金色麦浪'],
  hills: ['草丘谷地', '湖泊晚霞', '高地草甸', '暮色山脊'],
};
function buildRibbon() {
  const sc = S.sc;
  const total = S.durationSec > 0 ? S.durationSec * CRUISE_SPEED : 73200;
  const a = sc.art;
  const grad = `linear-gradient(90deg, ${a.water}, ${a.mid} 35%, ${a.near} 70%, ${a.accent})`;
  $('ribbonFill').style.background = grad;
  const ticks = [];
  if (sc.id === 'city') {
    const start = startAtOf(sc);
    const k0 = Math.floor((start - CITY_Z0) / CITY_SPACING) - 1;
    const n = Math.ceil(total / CITY_SPACING) + 2;
    for (let k = k0; k < k0 + n; k++) {
      const cz = CITY_Z0 + k * CITY_SPACING;
      for (const off of [0, CITY_SPACING / 2]) {
        let d = cz + off - start;
        d = ((d % total) + total) % total;
        if (d > 1500 && d < total - 1500) ticks.push({ f: d / total, label: off === 0 ? '市中心' : '乡野' });
      }
    }
  } else {
    (ZONE_TICKS[sc.id] || []).forEach((label, i) => ticks.push({ f: 0.16 + i * 0.22, label }));
  }
  ticks.sort((x, y) => x.f - y.f);
  const chosen = [];
  for (const t of ticks) {
    if (chosen.every(o => Math.abs(o.f - t.f) > 0.09)) chosen.push(t);
    if (chosen.length >= 6) break;
  }
  $('ribbonTicks').innerHTML = chosen.map(t =>
    `<span class="tick" style="left:${(t.f * 100).toFixed(1)}%">${t.label}</span>`).join('');
}

/* ---------------- 飞行生命周期 ---------------- */
function startFlight() {
  loadScene(S.sceneId, false);
  S.mode = 'flying';
  S.solarH = S.startHour;
  S.speed = 31; S.throttle = 0.86; S.pitchF = 0.07; S.travel = 0;
  camYaw = 0; camRoll = 0;
  $('preflight').classList.add('hidden');
  $('arrival').classList.add('hidden');
  $('topbar').classList.remove('hidden');
  $('controls').classList.remove('hidden');
  $('hud').classList.toggle('hidden', !S.hudOn);
  $('keys').classList.remove('hidden');
  flightMap.continueFlight();
  globe.resetToPlane();
  ambience.start();
  ambience.resume();
  syncPauseBtn();
  const dur = S.durationSec > 0 ? fmtDuration(S.durationSec) : '不限时';
  toast(`起飞 · ${S.sc.name} · ${dur} · ${fmtClock(S.startHour)} 太阳时`);
  savePrefs();
}

function enterPreflight() {
  S.mode = 'preflight';
  S.progress = startAtOf(S.sc); S.offset = 0;
  S.heading = 0; S.bank = 0; S.pitchF = 0; S.speed = 90; S.travel = 0;
  $('arrival').classList.add('hidden');
  $('preflight').classList.remove('hidden');
  $('topbar').classList.add('hidden');
  $('controls').classList.add('hidden');
  $('hud').classList.add('hidden');
  $('keys').classList.add('hidden');
  flightMap.continueFlight();
  globe.resetToPlane();
  updateSummary();
}

function arrive() {
  if (S.mode === 'arrived') return;
  S.mode = 'arrived';
  $('arTitle').textContent = '飞行完成';
  $('arScene').textContent = `${S.sc.name} · ${S.sc.en}`;
  $('arTime').textContent = fmtDuration(S.flightSec);
  $('arDist').textContent = `${Math.round(S.travel / 1000).toLocaleString()} km`;
  $('arSpeed').textContent = `${Math.round(S.travel / Math.max(1, S.flightSec) * 3.6)} km/h`;
  $('arClock').textContent = fmtClock(S.solarH);
  $('arrival').classList.remove('hidden');
  flightMap.onArrive();
  savePrefs();
}

/* ---------------- 模拟 ---------------- */
function phaseInfo() {
  if (S.durationSec <= 0) return { name: '巡航', cls: '', desc: 1 };
  const remain = S.durationSec - S.flightSec;
  if (S.introT < 20) return { name: '爬升', cls: 'climb', desc: 1 };
  if (remain < 60 && S.durationSec > 150) return { name: '下降', cls: 'descend', desc: clamp(remain / 60, 0, 1) };
  return { name: '巡航', cls: '', desc: 1 };
}

function stepSim(dt) {
  S.elapsed += dt;
  S.solarH = (S.solarH + dt * S.daySpeed / 3600) % 24;

  if (S.mode === 'preflight') {
    S.progress += 90 * dt;
    S.travel += 90 * dt;
    // 预览巡航: 沿航线柔和蛇形, 姿态与航迹一致; 高度随地形抬升并做阻尼, 避免雪山场景钻山或高度跳变
    const pt = S.elapsed;
    S.offset = Math.sin(pt * 0.04) * 520;
    const vx = Math.cos(pt * 0.04) * 520 * 0.04;
    S.heading = -Math.asin(clamp(vx / 90, -0.5, 0.5));
    S.bank = S.heading * 0.6;
    const targetAlt = Math.max(S.cruiseAlt, world.groundAhead(S.progress, S.offset, 1600, S.heading) + 220);
    S.alt += (targetAlt - S.alt) * (1 - Math.exp(-dt * 1.3));
    S.pitchF = clamp((targetAlt - S.alt) * 0.003, -0.10, 0.10);
    S.speed += (90 - S.speed) * (1 - Math.exp(-dt * 2));
  } else if (S.mode === 'flying') {
    S.introT += dt;
    S.flightSec += dt;
    const ph = phaseInfo();
    const inp = S.input;

    // ---- 驾驶杆输入: A/D 滚转(副翼), W/S 俯仰(升降舵), Shift/E 加油门, Q 收油门, 拖拽 = 虚拟驾驶杆 ----
    let rollIn = 0, pitchIn = 0;
    if (inp.a && !inp.d) rollIn += 1;
    if (inp.d && !inp.a) rollIn -= 1;
    if (inp.w) pitchIn += 1;
    if (inp.s) pitchIn -= 1;
    if (drag.on) {
      rollIn = clamp(rollIn - drag.dx * 0.006, -1, 1);
      pitchIn = clamp(pitchIn - drag.dy * 0.005, -1, 1);
    }
    if (inp.thrUp) S.throttle = clamp(S.throttle + 0.36 * dt, 0, 1);
    if (inp.thrDn) S.throttle = clamp(S.throttle - 0.36 * dt, 0, 1);

    // ---- 滚转: 带惯性的副翼操纵; 松杆后自动改平, 不再干预航向 (自由探索) ----
    const MAX_BANK = 0.62; // ≈ 35.5°, 40m/s 时协调转弯角速度约 10°/s
    if (rollIn !== 0) {
      S.bank = clamp(S.bank + rollIn * 1.35 * dt, -MAX_BANK, MAX_BANK);
    } else {
      S.bank += (0 - S.bank) * (1 - Math.exp(-dt * 1.8));
    }

    // ---- 协调转弯: ω = g·tan(φ) / V ----
    const V = Math.max(16, S.speed);
    S.heading += 9.81 * Math.tan(S.bank) / V * dt;

    // ---- 俯仰: 升降舵 + 自动配平(松杆时按巡航/下降高度引导) ----
    const MAX_PITCH = 0.30; // ≈ 17°
    const ground = world.groundAhead(S.progress, S.offset, 900, S.heading);
    let pitchTarget;
    if (pitchIn !== 0) {
      pitchTarget = pitchIn * MAX_PITCH;
    } else if (ph.name === '下降') {
      const holdAlt = Math.max(300, ground + 240);
      pitchTarget = clamp((holdAlt - S.alt) * 0.0028, -0.12, 0.10);
    } else if (S.introT < 22 && ph.name === '爬升') {
      pitchTarget = clamp((S.cruiseAlt - S.alt) * 0.004, -0.10, 0.17);
    } else {
      pitchTarget = clamp((S.cruiseAlt - S.alt) * 0.0022, -0.12, 0.12);
    }
    // 失速 / 地形 / 升限保护
    if (S.speed < 21) pitchTarget = Math.min(pitchTarget, 0.02);
    if (S.alt < ground + 170) pitchTarget = Math.max(pitchTarget, 0.17);
    if (S.alt > 2520) pitchTarget = Math.min(pitchTarget, -0.05);
    pitchTarget = clamp(pitchTarget, -MAX_PITCH, MAX_PITCH);
    S.pitchF += clamp(pitchTarget - S.pitchF, -0.6 * dt, 0.6 * dt);

    // ---- 速度: 推力 - 阻力 - 重力分量 (爬升掉速 / 俯冲增速) ----
    const sink = (1 - Math.cos(S.bank)) * 3.0; // 大坡度升力损失带来的额外下降
    const vEq = 14 + S.throttle * 35;           // 平飞平衡速度 14..49 m/s
    S.speed += ((vEq - S.speed) * 0.55 - 9.81 * Math.sin(S.pitchF) * 0.75) * dt;
    S.speed = clamp(S.speed, 16, 56);

    // ---- 航迹积分 ----
    S.progress += S.speed * Math.cos(S.heading) * dt;
    S.offset += -S.speed * Math.sin(S.heading) * dt;
    S.travel += S.speed * dt;
    S.alt += (S.speed * Math.sin(S.pitchF) - sink) * dt;
    S.alt = clamp(S.alt, ground + 110, 2650);
    flightMap.sample();

    if (S.durationSec > 0 && S.flightSec >= S.durationSec) arrive();
  }

  const turb = S.turbulence;
  const t = S.elapsed;
  const rollT = (noise1(t * 0.19, 11) - 0.5) * 0.045 * turb;
  const pitchT = (noise1(t * 0.15, 23) - 0.5) * 0.032 * turb;
  const yawT = (noise1(t * 0.12, 37) - 0.5) * 0.028 * turb;
  const altJ = (noise1(t * 0.22, 51) - 0.5) * 7 * turb;
  aircraft.group.position.set(0, S.alt + altJ, 0);
  aircraft.group.rotation.set(S.pitchF + pitchT, S.heading + yawT, S.bank + rollT);
  aircraft.update(dt, clamp(S.speed / CRUISE_SPEED, 0.35, 1.4), sky.night);

  // 追尾相机: 位置由机尾挂点决定, 朝向以阻尼跟随航向/俯仰/滚转; 地平线只轻微倾斜 → 有真实感又不晕
  aircraft.group.updateMatrixWorld(true);
  aircraft.mount.getWorldPosition(camWorld);
  const kP = 1 - Math.exp(-dt * 2.4), kR = 1 - Math.exp(-dt * 2.1);
  camPitch += ((-S.pitch * Math.PI / 180) + S.pitchF * 0.35 + pitchT * 0.2 - camPitch) * kP;
  camYaw += (S.heading + yawT * 0.18 - camYaw) * kR;
  camRoll += (S.bank * 0.22 + rollT * 0.15 - camRoll) * kR;
  camBobY += (altJ * 0.2 - camBobY) * (1 - Math.exp(-dt * 1.8));
  aircraft.camera.position.set(camWorld.x, camWorld.y - altJ + camBobY, camWorld.z);
  aircraft.camera.rotation.set(camPitch, camYaw, camRoll);

  const dir = sunDirFromHour(S.solarH);
  S.sunEl = Math.asin(clamp(dir[1], -1, 1)) * 180 / Math.PI;
  shadowFocus.set(0, world.groundAhead(S.progress, S.offset, 0, S.heading), -250);
  const palette = sky.update(dir, S.sunEl, camWorld, shadowFocus, S.sc, S.cloudDensity, S.elapsed);
  updateEnv(S.sunEl, S.elapsed);
  exposure = 1.0 + sky.night * 0.15;
  bloom = lerp(0.32, 0.6, sky.night);

  world.update({
    progress: S.progress, offset: S.offset,
    dt, realT: t, night: sky.night, palette, sunDir: dir,
    camPos: camWorld, sunEl: S.sunEl, heading: S.heading,
  });

  ambience.setFlight(clamp(S.speed / CRUISE_SPEED, 0.4, 1.5), S.alt / 2400);
}

/* ---------------- HUD ---------------- */
let hudTimer = 0;
function updateHUD(dt) {
  hudTimer += dt;
  if (hudTimer < 0.25) return;
  hudTimer = 0;
  if (!S.sc) return;
  const timed = S.durationSec > 0;
  const total = timed ? S.durationSec * CRUISE_SPEED : 73200;
  const f = timed ? clamp(S.flightSec / S.durationSec, 0, 1) : (S.travel % total) / total;
  const ph = S.mode === 'flying' || S.mode === 'paused' ? phaseInfo() : { name: '巡航', cls: '' };
  const badge = $('phaseBadge');
  badge.textContent = S.mode === 'arrived' ? '已抵达' : ph.name;
  badge.className = 'phase-badge ' + (S.mode === 'arrived' ? '' : ph.cls);
  $('ribbon').style.setProperty('--p', `${(f * 100).toFixed(2)}%`);
  $('ribbonPlane').style.left = `${(f * 100).toFixed(2)}%`;
  $('hudProgress').textContent = timed ? `${(f * 100).toFixed(1)}%` : `${Math.round(S.travel / 1000)} km`;
  $('hudEta').textContent = S.mode === 'arrived' ? '已抵达' : timed ? `剩余 ${fmtDuration(S.durationSec - S.flightSec)}` : '不限时巡航';
  $('hudAlt').textContent = `${Math.round(S.alt)} m`;
  $('hudSpeed').textContent = `${Math.round(S.speed * 3.6)} km/h`;
  $('hudDist').textContent = `${Math.round(S.travel / 1000).toLocaleString()} km`;
  $('hudRemain').textContent = timed ? `${Math.max(0, Math.round((S.durationSec - S.flightSec) * CRUISE_SPEED / 1000)).toLocaleString()} km` : '—';
  $('hudElapsed').textContent = fmtDuration(S.flightSec);
  const clock = fmtClock(S.solarH);
  const icon = S.sunEl > -1 ? '☀' : '☾';
  $('hudClock').textContent = `${icon} ${clock}`;
  $('topTime').textContent = clock;
  $('topTimeIcon').textContent = icon;
  const gh = terrainHeight(S.sc, S.offset, S.progress);
  const zone = zoneLabel(S.sc, S.offset, S.progress, gh);
  $('topZone').textContent = zone;
  $('hudPos').innerHTML = `正飞越 <b>${zone}</b> · ${S.sc.name}`;
}

/* ---------------- 主循环 ---------------- */
let last = performance.now();
let booted = false;
function tick(dt) {
  if (S.mode !== 'paused') stepSim(dt);
  else { aircraft.update(dt, 0.4, sky.night); aircraft.camera.getWorldPosition(camWorld); }
  updateHUD(dt);
  flightMap.frame(dt);
  // 星球视图下背景完全被航报遮罩覆盖, 暂停底层 3D 渲染, 把 GPU 预算留给星球
  const globeOverlay = S.mode === 'arrived' && flightMap.arriveOpen && flightMap.arView === 'globe';
  if (!globeOverlay) {
    world.renderReflection(aircraft.camera, renderer, S.quality, sky);
    post.render(scene, aircraft.camera, exposure, bloom, S.elapsed);
  }
}
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  if (renderer.domElement.width === 0) applyQuality();
  tick(dt);
  if (!booted) {
    booted = true;
    $('boot').classList.add('gone');
    setTimeout(() => $('boot').remove(), 900);
  }
}

/* ---------------- UI: 场景卡片 ---------------- */
const grid = $('sceneGrid');
for (const sc of SCENES) {
  const card = document.createElement('button');
  card.className = 'scene-card';
  card.dataset.scene = sc.id;
  card.innerHTML = `${sceneArt(sc)}
    <div class="card-body">
      <div class="card-name"><b>${sc.name}</b><span>${sc.en}</span></div>
      <div class="card-tags">${sc.tags.map(t => `<i>${t}</i>`).join('')}</div>
      <p class="card-desc">${sc.desc}</p>
    </div>`;
  card.addEventListener('click', () => {
    S.startHour = sc.startHour;
    $('pfHourSlider').value = sc.startHour;
    $('pfHourNote').textContent = `太阳时 ${fmtClock(sc.startHour)}`;
    syncHourPresets();
    loadScene(sc.id, false);
    S.progress = startAtOf(S.sc);
    savePrefs();
  });
  grid.appendChild(card);
}
const sceneSel = $('sceneSelect');
sceneSel.innerHTML = SCENES.map(s => `<option value="${s.id}">${s.name} · ${s.en}</option>`).join('');
sceneSel.addEventListener('change', () => {
  loadScene(sceneSel.value, true);
  toast(`已切换场景 · ${S.sc.name}`);
  savePrefs();
});

/* ---------------- UI: 计划面板 ---------------- */
function updateSummary() {
  if (!S.sc) return;
  $('sumScene').textContent = S.sc.name;
  $('sumDur').textContent = S.durationSec > 0 ? fmtDuration(S.durationSec) : '不限时';
  $('sumDist').textContent = S.durationSec > 0 ? `${Math.round(S.durationSec * CRUISE_SPEED / 1000).toLocaleString()} km` : '无限';
  $('sumHour').textContent = fmtClock(S.startHour);
}
function setDuration(v) {
  S.durationSec = v;
  $('durChips').querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.dur === v));
  updateSummary();
  buildRibbon();
  savePrefs();
}
$('durChips').querySelectorAll('button').forEach(b => b.addEventListener('click', () => setDuration(+b.dataset.dur)));

function syncHourPresets() {
  $('hourPresets').querySelectorAll('button').forEach(b =>
    b.classList.toggle('on', Math.abs(+b.dataset.hour - S.startHour) < 0.3));
}
function setStartHour(v) {
  S.startHour = ((v % 24) + 24) % 24;
  $('pfHourSlider').value = S.startHour;
  $('pfHourNote').textContent = `太阳时 ${fmtClock(S.startHour)}`;
  $('hourSlider').value = S.startHour;
  $('hourOut').textContent = fmtClock(S.startHour);
  if (S.mode === 'preflight') S.solarH = S.startHour;
  syncHourPresets();
  updateSummary();
  savePrefs();
}
$('pfHourSlider').addEventListener('input', () => setStartHour(+$('pfHourSlider').value));
$('hourPresets').querySelectorAll('button').forEach(b => b.addEventListener('click', () => setStartHour(+b.dataset.hour)));
$('hourSlider').addEventListener('input', () => {
  S.solarH = +$('hourSlider').value % 24;
  $('hourOut').textContent = fmtClock(S.solarH);
  savePrefs();
});

function setDaySpeed(v) {
  S.daySpeed = v;
  for (const wrap of [$('dayChips'), $('pfDayChips')])
    wrap.querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.day === v));
  $('dayNote').textContent = v === 1 ? '1× · 昼夜与现实同步' : `${v}× · 1 秒 ≈ ${v} 秒昼夜`;
  savePrefs();
}
for (const wrap of [$('dayChips'), $('pfDayChips')])
  wrap.querySelectorAll('button').forEach(b => b.addEventListener('click', () => setDaySpeed(+b.dataset.day)));

$('btnTakeoff').addEventListener('click', startFlight);
$('btnSeed').addEventListener('click', () => {
  S.seeds[S.sceneId] = 1 + Math.floor(Math.random() * 99998);
  loadScene(S.sceneId, S.mode !== 'preflight');
  if (S.mode === 'preflight') S.progress = startAtOf(S.sc);
  toast(`已更换地形种子 · ${S.sc.name} #${S.seeds[S.sceneId]}`);
  savePrefs();
});

// 涂装
const swWrap = $('liverySwatches');
LIVERIES.forEach((l, i) => {
  const b = document.createElement('button');
  b.className = 'swatch' + (i === 0 ? ' on' : '');
  b.title = l.name;
  b.style.background = `linear-gradient(135deg, #f4f5f6 45%, #${l.accent.toString(16).padStart(6, '0')} 45%)`;
  b.addEventListener('click', () => {
    S.livery = l; aircraft.setLivery(l);
    swWrap.querySelectorAll('.swatch').forEach(s => s.classList.remove('on'));
    b.classList.add('on');
    savePrefs();
  });
  swWrap.appendChild(b);
});

/* ---------------- UI: 控制台 ---------------- */
function bindSlider(id, outId, fmt, apply) {
  const el = $(id);
  el.addEventListener('input', () => { apply(+el.value); $(outId).textContent = fmt(+el.value); savePrefs(); });
}
bindSlider('altSlider', 'altOut', v => `${v} m`, v => S.cruiseAlt = v);
bindSlider('cloudSlider', 'cloudOut', v => `${v}%`, v => { S.cloudDensity = v / 100; world.setCloudDensity(S.cloudDensity); });
bindSlider('turbSlider', 'turbOut', v => `${v}%`, v => S.turbulence = v / 100);
bindSlider('pitchSlider', 'pitchOut', v => `${v}°`, v => { S.pitch = v; aircraft.setView(S.pitch, S.fov, window.innerWidth / window.innerHeight); });
bindSlider('fovSlider', 'fovOut', v => `${v}°`, v => { S.fov = v; aircraft.setView(S.pitch, S.fov, window.innerWidth / window.innerHeight); });
bindSlider('volSlider', 'volOut', v => `${v}%`, v => ambience.setVolume(v / 100));
$('qualitySelect').addEventListener('change', () => { S.quality = $('qualitySelect').value; applyQuality(); savePrefs(); });
$('hudToggle').addEventListener('change', () => {
  S.hudOn = $('hudToggle').checked;
  $('hud').classList.toggle('hidden', !S.hudOn || S.mode === 'preflight');
  savePrefs();
});
$('btnReset').addEventListener('click', () => {
  const defs = { altSlider: 560, cloudSlider: Math.round(S.sc.cloud * 100), turbSlider: 10, pitchSlider: 11, fovSlider: 60, volSlider: 70 };
  for (const [id, v] of Object.entries(defs)) { $(id).value = v; $(id).dispatchEvent(new Event('input')); }
  setDaySpeed(10);
  toast('参数已重置');
});

/* ---------------- UI: 顶栏 ---------------- */
function syncSoundBtn() {
  $('soundIcon').textContent = ambience.muted ? '🔇' : '🔊';
  $('soundLabel').textContent = ambience.muted ? '已静音' : '声音开';
  $('btnSound').classList.toggle('muted-state', ambience.muted);
}
$('btnSound').addEventListener('click', () => { ambience.setMuted(!ambience.muted); syncSoundBtn(); savePrefs(); });
function syncPauseBtn() {
  const paused = S.mode === 'paused';
  $('pauseIcon').textContent = paused ? '▶' : '⏸';
  $('pauseLabel').textContent = paused ? '继续' : '暂停';
}
function togglePause() {
  if (S.mode === 'flying') { S.mode = 'paused'; ambience.pause(); }
  else if (S.mode === 'paused') { S.mode = 'flying'; ambience.resume(); last = performance.now(); }
  syncPauseBtn();
}
$('btnPause').addEventListener('click', togglePause);
$('btnReplan').addEventListener('click', enterPreflight);
$('btnShot').addEventListener('click', screenshot);
function screenshot() {
  world.renderReflection(aircraft.camera, renderer, S.quality, sky);
  post.render(scene, aircraft.camera, exposure, bloom, S.elapsed);
  const a = document.createElement('a');
  a.download = `tailwind-${S.sceneId}-${Date.now()}.png`;
  a.href = renderer.domElement.toDataURL('image/png');
  a.click();
  toast('已保存当前画面 📷');
}

/* ---------------- 抵达动作 ---------------- */
$('btnAgain').addEventListener('click', startFlight);
$('btnContinue').addEventListener('click', () => {
  S.durationSec = 0;
  setDuration(0);
  S.mode = 'flying';
  $('arrival').classList.add('hidden');
  flightMap.continueFlight();
  globe.resetToPlane();
  syncPauseBtn();
  toast('已切换为不限时巡航 · 随时可换场景');
});
$('btnNewScene').addEventListener('click', enterPreflight);
$('btnMap').addEventListener('click', () => {
  if (flightMap.isModalOpen()) flightMap.closeModal();
  else if (S.mode === 'flying' || S.mode === 'paused') flightMap.openModal();
  else toast('起飞后可查看实时航图');
});

/* ---------------- 键盘 ---------------- */
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (flightMap.isModalOpen()) {
    e.preventDefault();
    if (k === 'n' || k === 'escape') flightMap.closeModal();
    return;
  }
  if (k === 'n') {
    if (S.mode === 'flying' || S.mode === 'paused') { flightMap.openModal(); e.preventDefault(); }
    return;
  }
  if (k === 'a' || k === 'arrowleft') S.input.a = true;
  if (k === 'd' || k === 'arrowright') S.input.d = true;
  if (k === 'w' || k === 'arrowup') { S.input.w = true; e.preventDefault(); }
  if (k === 's' || k === 'arrowdown') { S.input.s = true; e.preventDefault(); }
  if (k === 'shift' || k === 'e') S.input.thrUp = true;
  if (k === 'q') S.input.thrDn = true;
  if (k === ' ') { e.preventDefault(); if (S.mode === 'flying' || S.mode === 'paused') togglePause(); }
  if (k === 'm') { ambience.setMuted(!ambience.muted); syncSoundBtn(); savePrefs(); }
  if (k === 'h') setZen(!zen);
  if (k === 'f') toggleFull();
});
window.addEventListener('keyup', e => {
  const k = e.key.toLowerCase();
  if (k === 'a' || k === 'arrowleft') S.input.a = false;
  if (k === 'd' || k === 'arrowright') S.input.d = false;
  if (k === 'w' || k === 'arrowup') S.input.w = false;
  if (k === 's' || k === 'arrowdown') S.input.s = false;
  if (k === 'shift' || k === 'e') S.input.thrUp = false;
  if (k === 'q') S.input.thrDn = false;
});
window.addEventListener('blur', () => { const i = S.input; i.a = i.d = i.w = i.s = i.thrUp = i.thrDn = false; });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) ambience.pause();
  else if (S.mode === 'flying') ambience.resume();
});

/* ---------------- 偏好 ---------------- */
const PREF_KEY = 'tailwind-prefs-v4';
let saveT = null;
function savePrefs() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        alt: S.cruiseAlt, turb: S.turbulence, pitch: S.pitch, fov: S.fov,
        vol: ambience.volume, muted: ambience.muted, day: S.daySpeed, quality: S.quality,
        hud: S.hudOn, livery: S.livery.id, scene: S.sceneId, dur: S.durationSec,
        hour: S.startHour, seeds: S.seeds,
      }));
    } catch (e) { /* storage unavailable */ }
  }, 400);
}
function setSlider(id, outId, fmt, v) { $(id).value = v; $(outId).textContent = fmt(v); }
function loadPrefs() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null'); } catch (e) { return; }
  if (!p) return;
  S.cruiseAlt = clamp(p.alt ?? 560, 350, 2400);
  S.turbulence = clamp(p.turb ?? 0.10, 0, 1);
  S.pitch = clamp(p.pitch ?? 11, 5, 30);
  S.fov = clamp(p.fov ?? 60, 50, 85);
  S.daySpeed = [1, 10, 30, 120].includes(p.day) ? p.day : 10;
  S.quality = ['low', 'medium', 'high'].includes(p.quality) ? p.quality : 'high';
  S.hudOn = p.hud !== false;
  S.durationSec = [0, 900, 1800, 3600, 7200].includes(p.dur) ? p.dur : 1800;
  S.startHour = clamp(p.hour ?? 10.5, 0, 24);
  if (sceneById(p.scene)) S.sceneId = p.scene;
  if (p.seeds) for (const k of Object.keys(DEFAULT_SEEDS)) if (Number.isFinite(p.seeds[k])) S.seeds[k] = p.seeds[k];
  const liv = LIVERIES.find(l => l.id === p.livery);
  if (liv) S.livery = liv;
  ambience.volume = clamp(p.vol ?? 0.7, 0, 1);
  ambience.muted = !!p.muted;
}
function syncControls() {
  setSlider('altSlider', 'altOut', v => `${v} m`, S.cruiseAlt);
  setSlider('turbSlider', 'turbOut', v => `${v}%`, Math.round(S.turbulence * 100));
  setSlider('pitchSlider', 'pitchOut', v => `${v}°`, S.pitch);
  setSlider('fovSlider', 'fovOut', v => `${v}°`, S.fov);
  setSlider('volSlider', 'volOut', v => `${v}%`, Math.round(ambience.volume * 100));
  $('hourSlider').value = S.solarH;
  $('hourOut').textContent = fmtClock(S.solarH);
  $('qualitySelect').value = S.quality;
  $('hudToggle').checked = S.hudOn;
  setDaySpeed(S.daySpeed);
  setDuration(S.durationSec);
  $('pfHourSlider').value = S.startHour;
  $('pfHourNote').textContent = `太阳时 ${fmtClock(S.startHour)}`;
  syncHourPresets();
  swWrap.querySelectorAll('.swatch').forEach((s, i) => s.classList.toggle('on', LIVERIES[i] === S.livery));
}

/* ---------------- 纯净 / 全屏 ---------------- */
let zen = false;
function setZen(on) {
  zen = on;
  document.body.classList.toggle('zen', on);
  $('btnZen').classList.toggle('on', on);
  $('zenLabel').textContent = on ? '退出纯净' : '纯净';
  $('zenHint').classList.toggle('hidden', !on);
}
$('btnZen').addEventListener('click', () => setZen(!zen));
$('zenHint').addEventListener('click', () => setZen(false));
function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen?.();
  else document.documentElement.requestFullscreen?.().catch(() => toast('当前环境不支持全屏'));
}
$('btnFull').addEventListener('click', toggleFull);
document.addEventListener('fullscreenchange', () => {
  $('fullLabel').textContent = document.fullscreenElement ? '退出全屏' : '全屏';
});

/* ---------------- 拖拽偏航 ---------------- */
canvas.addEventListener('pointerdown', e => {
  if (S.mode !== 'flying' || e.button !== 0) return;
  drag.on = true; drag.x0 = e.clientX; drag.y0 = e.clientY; drag.dx = 0; drag.dy = 0;
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  document.body.classList.add('dragging');
});
canvas.addEventListener('pointermove', e => {
  if (!drag.on) return;
  drag.dx = e.clientX - drag.x0; drag.dy = e.clientY - drag.y0;
});
const endDrag = () => { drag.on = false; drag.dx = 0; drag.dy = 0; document.body.classList.remove('dragging'); };
canvas.addEventListener('pointerup', endDrag);
canvas.addEventListener('pointercancel', endDrag);

/* ---------------- toast ---------------- */
let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

/* ---------------- 世界时钟 ---------------- */
setInterval(() => {
  const d = new Date();
  const hh = d.getHours().toString().padStart(2, '0'), mm = d.getMinutes().toString().padStart(2, '0');
  $('pfLive').textContent = `本地 ${hh}:${mm} · ${d.toLocaleDateString('zh-CN')}`;
}, 1000);

/* ---------------- boot ---------------- */
window.__tw = { S, renderer, scene, aircraft, world, sky, ambience, post, stepSim, tick, startFlight, enterPreflight, arrive, togglePause, screenshot, loadScene, setZen, map: flightMap, globe };
loadPrefs();
aircraft.setLivery(S.livery);
aircraft.setView(S.pitch, S.fov, window.innerWidth / window.innerHeight);
applyQuality();
loadScene(S.sceneId, false);
S.progress = startAtOf(S.sc);
S.solarH = S.startHour;
syncControls();
syncSoundBtn();
requestAnimationFrame(frame);