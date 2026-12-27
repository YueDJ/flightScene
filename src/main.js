import * as THREE from 'three';
import { clamp, lerp, smoothstep, noise1 } from './noise.js';
import { CITIES, cityById, buildRoute, biomeAt, BIOMES, sunInfo, sunWorldDir, nearestCity, fmtDuration, fmtClock } from './routes.js';
import { Sky } from './sky.js';
import { World } from './world.js';
import { Aircraft, LIVERIES } from './aircraft.js';
import { Ambience } from './audio.js';
import { PostFX } from './post.js';

const $ = id => document.getElementById(id);

/* ---------------- renderer ---------------- */
const canvas = $('scene');
let renderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
} catch (e) {
  $('boot').textContent = '当前浏览器不支持 WebGL，无法启动飞行。';
  throw e;
}
renderer.outputColorSpace = THREE.SRGBColorSpace;
// tonemapping happens once, in the post composite (scene renders linear HDR into a float target)
renderer.toneMapping = THREE.NoToneMapping;
renderer.setClearColor(0x0a1420);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const sky = new Sky(scene);
const world = new World(scene, renderer);
const aircraft = new Aircraft();
scene.add(aircraft.group);
const ambience = new Ambience();
const post = new PostFX(renderer);
let exposure = 1.05, bloom = 0.5;

/* sky-based environment reflections for the airframe paint & glass */
const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
envScene.add(new THREE.Mesh(sky.dome.geometry, sky.dome.material));
let envRT = null, envBucket = -999, envLast = -10;
function updateEnv(elDeg, realT) {
  const bucket = Math.round(elDeg / 4);
  if (bucket === envBucket || realT - envLast < 1.5) return;
  envBucket = bucket; envLast = realT;
  const rt = pmrem.fromScene(envScene, 0, 1, 100000);
  if (envRT) envRT.dispose();
  envRT = rt;
  scene.environment = rt.texture;
}

/* ---------------- state ---------------- */
const S = {
  mode: 'preflight',            // preflight | flying | paused | arrived
  route: null,
  progress: 0, offset: 0, alt: 2000,
  bank: 0, speed: 61,
  introT: 0, flightSec: 0,
  timeScale: 20,
  cruiseAlt: 2000,
  cloudDensity: 0.55,
  turbulence: 0.3,
  pitch: 22, fov: 66,
  timeMode: 'real', manualHour: 10,
  quality: 'high',
  realWorld: true,
  livery: LIVERIES[0],
  hudOn: true,
  input: { a: false, d: false, w: false, s: false },
  sunEl: 20, solarH: 12,
  elapsed: 0,
};
const CRUISE_SPEED = 61; // m/s ≈ 220 km/h
const camWorld = new THREE.Vector3();
const shadowFocus = new THREE.Vector3();
const drag = { on: false, x0: 0, y0: 0, dx: 0, dy: 0 };

/* ---------------- pixel ratio / resize ---------------- */
function applyQuality() {
  const cap = S.quality === 'low' ? 1 : S.quality === 'medium' ? 1.5 : 2;
  const pr = Math.min(window.devicePixelRatio || 1, cap);
  renderer.setPixelRatio(pr);
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setQuality(S.quality);
  post.setSize(window.innerWidth, window.innerHeight, pr);
  world.setQuality(S.quality);
  aircraft.applyAspect(window.innerWidth / window.innerHeight);
}
window.addEventListener('resize', () => {
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setSize(window.innerWidth, window.innerHeight, renderer.getPixelRatio());
  aircraft.applyAspect(window.innerWidth / window.innerHeight);
});

/* ---------------- route ribbon ---------------- */
const RIBBON_COLORS = {
  urban: '#6b7684', farm: '#7a8f3c', plains: '#5f8a44', forest: '#2f6b3a',
  hills: '#6f7d4a', mountains: '#8a7f72', tundra: '#b9c4c9', desert: '#c9a86a',
  coast: '#4f9a8f', ocean: '#1d5f8a',
};
let routeSamples = [];
function buildRibbon() {
  const r = S.route;
  routeSamples = [];
  const stops = [];
  for (let i = 0; i <= 48; i++) {
    const f = i / 48;
    const p = r.pointAt(f * r.distance);
    routeSamples.push({ f, lat: p.lat, lon: p.lon });
    const { dominant } = biomeAt(r, f);
    stops.push(`${RIBBON_COLORS[dominant]} ${(f * 100).toFixed(1)}%`);
  }
  $('ribbon').style.background = `linear-gradient(to right, ${stops.join(',')})`;
  $('ribbonFill').style.background = `linear-gradient(to right, ${stops.join(',')})`;
  // nearby-city ticks
  const ticks = [];
  for (const c of CITIES) {
    if (c.id === r.dep.id || c.id === r.arr.id) continue;
    let best = Infinity, bestF = 0;
    for (const s of routeSamples) {
      const d = Math.hypot((c.lat - s.lat) * 111, (c.lon - s.lon) * 111 * Math.cos(s.lat * Math.PI / 180));
      if (d < best) { best = d; bestF = s.f; }
    }
    if (best < 240 && bestF > 0.05 && bestF < 0.95) ticks.push({ c, f: bestF, d: best });
  }
  ticks.sort((a, b) => a.f - b.f);
  const chosen = [];
  for (const t of ticks) {
    if (chosen.every(o => Math.abs(o.f - t.f) > 0.07)) chosen.push(t);
    if (chosen.length >= 5) break;
  }
  $('ribbonTicks').innerHTML = chosen.map(t =>
    `<span class="tick" style="left:${(t.f * 100).toFixed(1)}%">${t.c.name}</span>`).join('');
  $('ribbonDep').textContent = r.dep.name;
  $('ribbonArr').textContent = r.arr.name;
}

/* ---------------- flight lifecycle ---------------- */
function loadRoute(depId, arrId) {
  S.route = buildRoute(depId, arrId);
  world.setRoute(S.route);
  buildRibbon();
}

function startFlight(depId, arrId) {
  loadRoute(depId, arrId);
  S.mode = 'flying';
  S.progress = 0; S.offset = 0; S.alt = 260; S.bank = 0;
  S.introT = 0; S.flightSec = 0; S.speed = 38;
  $('preflight').classList.add('hidden');
  $('arrival').classList.add('hidden');
  $('topbar').classList.remove('hidden');
  $('controls').classList.remove('hidden');
  $('hud').classList.toggle('hidden', !S.hudOn);
  $('keys').classList.remove('hidden');
  $('topDep').textContent = S.route.dep.name;
  $('topArr').textContent = S.route.arr.name;
  $('hudDepCode').textContent = S.route.dep.id;
  $('hudArrCode').textContent = S.route.arr.id;
  $('hudDepName').textContent = S.route.dep.name;
  $('hudArrName').textContent = S.route.arr.name;
  ambience.start();
  ambience.resume();
  syncPauseBtn();
  toast(`航线已载入 · ${S.route.dep.name} → ${S.route.arr.name} · ${Math.round(S.route.distance / 1000)} km`);
  savePrefs();
}

function enterPreflight() {
  S.mode = 'preflight';
  $('arrival').classList.add('hidden');
  $('preflight').classList.remove('hidden');
  $('topbar').classList.add('hidden');
  $('controls').classList.add('hidden');
  $('hud').classList.add('hidden');
  $('keys').classList.add('hidden');
  updateStats();
}

function arrive() {
  S.mode = 'arrived';
  const r = S.route;
  $('arCity').textContent = r.arr.name;
  $('arRoute').textContent = `${r.dep.name} → ${r.arr.name} · ${r.dep.id} — ${r.arr.id}`;
  $('arDist').textContent = Math.round(r.distance / 1000).toLocaleString();
  $('arTime').textContent = fmtDuration(S.flightSec);
  const sun = sunInfo(new Date(), r.arr.lat, r.arr.lon, S.timeMode === 'manual' ? S.manualHour : null);
  $('arClock').textContent = fmtClock(sun.solarH);
  $('arrival').classList.remove('hidden');
}

/* ---------------- simulation ---------------- */
function phaseInfo() {
  const remain = S.route.distance - S.progress;
  if (S.introT < 18) return { name: '爬升', cls: 'climb', remain };
  const descDist = Math.max(9000, CRUISE_SPEED * 100);
  if (remain < descDist) return { name: '下降', cls: 'descend', remain, desc: remain / descDist };
  return { name: '巡航', cls: '', remain };
}

function stepSim(dt) {
  const r = S.route;
  const simDt = dt * S.timeScale;
  S.elapsed += dt;

  if (S.mode === 'preflight') {
    S.speed = CRUISE_SPEED;
    S.progress += CRUISE_SPEED * 20 * dt;
    if (S.progress > r.distance * 0.92) S.progress = r.distance * 0.18;
    S.alt = S.cruiseAlt;
    S.offset = Math.sin(S.elapsed * 0.05) * 900;
    S.bank = Math.cos(S.elapsed * 0.05) * 0.05;
  } else if (S.mode === 'flying') {
    S.introT += dt;
    const ph = phaseInfo();
    // speed
    const targetSpeed = S.introT < 18 ? lerp(38, CRUISE_SPEED, smoothstep(0, 16, S.introT))
      : ph.name === '下降' ? lerp(46, CRUISE_SPEED, ph.desc) : CRUISE_SPEED;
    S.speed += (targetSpeed - S.speed) * (1 - Math.exp(-dt * 0.7));
    S.progress += S.speed * simDt;
    S.flightSec += simDt;
    // lateral control
    const inp = S.input;
    let targetBank = 0;
    if (drag.on) {
      const target = clamp(drag.dx * 12, -7000, 7000);
      S.offset += (target - S.offset) * (1 - Math.exp(-dt * 2.2));
      targetBank = clamp((target - S.offset) * 0.0004, -0.45, 0.45);
    }
    else if (inp.a && !inp.d) targetBank = 0.45;
    else if (inp.d && !inp.a) targetBank = -0.45;
    else targetBank = clamp(S.offset * 0.00016, -0.34, 0.34); // auto return
    S.bank += (targetBank - S.bank) * (1 - Math.exp(-dt * 2.4));
    S.offset += -Math.sin(S.bank) * S.speed * 0.55 * simDt;
    if (!inp.a && !inp.d && !drag.on) S.offset *= Math.exp(-simDt * 0.09);
    S.offset = clamp(S.offset, -7000, 7000);
    // altitude
    if (inp.w) S.cruiseAlt = clamp(S.cruiseAlt + 220 * dt, 900, 3200);
    if (inp.s) S.cruiseAlt = clamp(S.cruiseAlt - 220 * dt, 900, 3200);
    if (inp.w || inp.s) { $('altSlider').value = S.cruiseAlt; $('altOut').textContent = `${Math.round(S.cruiseAlt)} m`; savePrefs(); }
    let targetAlt = S.cruiseAlt;
    if (S.introT < 18) targetAlt = lerp(260, S.cruiseAlt, smoothstep(2, 17, S.introT));
    else if (ph.name === '下降') targetAlt = lerp(280, S.cruiseAlt, ph.desc);
    if (drag.on) targetAlt = clamp(S.cruiseAlt - drag.dy * 3, 900, 3200);
    const ground = world.groundAhead(S.progress, S.offset, 900);
    targetAlt = Math.max(targetAlt, ground + 320);
    const altCap = world.realMode && world.real.ready ? 5200 : 3400;
    targetAlt = Math.min(targetAlt, Math.max(altCap, ground + 380));
    S.alt += (targetAlt - S.alt) * (1 - Math.exp(-dt * 0.55));
    if (S.progress >= r.distance) { S.progress = r.distance; arrive(); }
  }

  // attitude + turbulence
  const turb = S.turbulence;
  const t = S.elapsed;
  const rollT = (noise1(t * 0.33, 11) - 0.5) * 0.07 * turb;
  const pitchT = (noise1(t * 0.27, 23) - 0.5) * 0.05 * turb;
  const yawT = (noise1(t * 0.21, 37) - 0.5) * 0.04 * turb;
  const altJ = (noise1(t * 0.4, 51) - 0.5) * 10 * turb;
  const climbPitch = S.mode === 'flying' ? clamp((phaseInfo().name === '爬升' ? 0.09 : 0) + (S.input.w ? 0.06 : 0) - (S.input.s ? 0.06 : 0), -0.12, 0.14) : 0;
  aircraft.group.position.set(S.offset, S.alt + altJ, 0);
  aircraft.group.rotation.set(pitchT + climbPitch, S.bank * 0.35 + yawT, S.bank + rollT);
  aircraft.update(dt, S.speed / CRUISE_SPEED, sky.night);

  // sun & sky
  const p = r.pointAt(S.progress);
  const bearing = r.bearingAt(S.progress);
  const sun = sunInfo(new Date(), p.lat, p.lon, S.timeMode === 'manual' ? S.manualHour : null);
  const dir = sunWorldDir(sun, bearing);
  S.sunEl = sun.el * 180 / Math.PI;
  S.solarH = sun.solarH;
  aircraft.camera.getWorldPosition(camWorld);
  shadowFocus.set(S.offset, world.groundAhead(S.progress, S.offset, 0), -250);
  const palette = sky.update(dir, S.sunEl, camWorld, shadowFocus);
  updateEnv(S.sunEl, S.elapsed);
  exposure = 1.05 + sky.night * 0.18;
  bloom = lerp(0.5, 0.95, sky.night);

  world.update({
    progress: S.progress, offset: S.offset, alt: S.alt,
    timeScale: S.mode === 'preflight' ? 20 : S.timeScale,
    dt, realT: t, night: sky.night, palette, sunDir: dir,
    camPos: camWorld, sunEl: S.sunEl,
  });
  world.cloudDensity = S.cloudDensity;

  ambience.setFlight(S.speed / CRUISE_SPEED, S.alt / 3200);
}

/* ---------------- HUD ---------------- */
let hudTimer = 0;
function updateHUD(dt) {
  hudTimer += dt;
  if (hudTimer < 0.25) return;
  hudTimer = 0;
  const r = S.route;
  if (!r) return;
  const f = clamp(S.progress / r.distance, 0, 1);
  const remain = r.distance - S.progress;
  const ph = S.mode === 'flying' || S.mode === 'paused' ? phaseInfo() : { name: '巡航', cls: '' };
  const badge = $('phaseBadge');
  badge.textContent = S.mode === 'arrived' ? '已抵达' : ph.name;
  badge.className = 'phase-badge ' + (S.mode === 'arrived' ? '' : ph.cls);
  $('ribbon').style.setProperty('--p', `${(f * 100).toFixed(2)}%`);
  $('ribbonPlane').style.left = `${(f * 100).toFixed(2)}%`;
  $('hudProgress').textContent = `${(f * 100).toFixed(1)}%`;
  $('hudRemain').textContent = `${Math.max(0, Math.round(remain / 1000)).toLocaleString()} km`;
  $('hudEta').textContent = S.mode === 'arrived' ? '已抵达' : fmtDuration(remain / CRUISE_SPEED);
  $('hudAlt').textContent = `${Math.round(S.alt)} m`;
  $('hudSpeed').textContent = `${Math.round(S.speed * 3.6)} km/h`;
  const clock = fmtClock(S.solarH);
  const icon = S.sunEl > -1 ? '☀' : '☾';
  $('hudClock').textContent = `${icon} ${clock}`;
  $('topTime').textContent = clock;
  $('topTimeIcon').textContent = icon;
  // position line
  const p = r.pointAt(S.progress);
  const near = nearestCity(p.lat, p.lon);
  const { dominant } = biomeAt(r, f);
  const latS = `${Math.abs(p.lat).toFixed(1)}°${p.lat >= 0 ? 'N' : 'S'}`;
  const lonS = `${Math.abs(p.lon).toFixed(1)}°${p.lon >= 0 ? 'E' : 'W'}`;
  let pos;
  if (near.km < 130) pos = `正飞越 <b>${near.city.name}</b> 附近 · ${latS} ${lonS}`;
  else if (world.realMode && world.real.ready) pos = `真实世界上空 · ${latS} ${lonS}`;
  else if (dominant === 'ocean') pos = `公海上空 · ${latS} ${lonS}`;
  else pos = `${BIOMES[dominant].label}地带 · ${latS} ${lonS}`;
  if (Math.abs(S.offset) > 400) pos += ` · 偏航 ${(Math.abs(S.offset) / 1000).toFixed(1)} km，松开按键/拖拽自动回线`;
  $('hudPos').innerHTML = pos;
  syncWorldUI();
}

/* ---------------- main loop ---------------- */
let last = performance.now();
let booted = false;
function tick(dt) {
  if (S.mode !== 'paused') stepSim(dt);
  else { aircraft.update(dt, 0.4, sky.night); aircraft.camera.getWorldPosition(camWorld); }
  updateHUD(dt);
  post.render(scene, aircraft.camera, exposure, bloom, S.elapsed);
}
function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  tick(dt);
  if (!booted) {
    booted = true;
    $('boot').classList.add('gone');
    setTimeout(() => $('boot').remove(), 900);
  }
}

/* ---------------- UI: preflight ---------------- */
function fillCitySelect(sel, defaultId) {
  const groups = {};
  for (const c of CITIES) (groups[c.group] ??= []).push(c);
  sel.innerHTML = Object.entries(groups).map(([g, cs]) =>
    `<optgroup label="${g}">${cs.map(c => `<option value="${c.id}">${c.name} · ${c.en}</option>`).join('')}</optgroup>`).join('');
  sel.value = defaultId;
}
fillCitySelect($('depSelect'), 'PEK');
fillCitySelect($('arrSelect'), 'SHA');

function civilClock(tz, date = new Date()) {
  const h = (date.getUTCHours() + tz + 24) % 24;
  const m = date.getUTCMinutes();
  return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}`;
}
function updateStats() {
  const dep = cityById($('depSelect').value), arr = cityById($('arrSelect').value);
  if (dep.id === arr.id) {
    $('arrSelect').value = dep.id === 'SHA' ? 'PEK' : 'SHA';
    return updateStats();
  }
  const r = buildRoute(dep.id, arr.id);
  const km = Math.round(r.distance / 1000);
  $('stDist').textContent = km.toLocaleString();
  $('stTime').textContent = fmtDuration(r.distance / CRUISE_SPEED);
  const tzDiff = arr.tz - dep.tz;
  $('stTz').textContent = tzDiff === 0 ? '同一时区' : `${tzDiff > 0 ? '+' : ''}${tzDiff} 小时`;
  $('stDepNow').textContent = `${civilClock(dep.tz)} ${dep.name}`;
  const arrMs = Date.now() + (r.distance / CRUISE_SPEED) * 1000;
  const arrDate = new Date(arrMs);
  const dayShift = Math.floor((arrMs + arr.tz * 3600000) / 86400000) - Math.floor((Date.now() + dep.tz * 3600000) / 86400000);
  $('stArrTime').textContent = `${civilClock(arr.tz, arrDate)} ${arr.name}${dayShift > 0 ? ` (+${dayShift} 天)` : dayShift < 0 ? ` (${dayShift} 天)` : ''}`;
  // live preview route
  if (S.mode === 'preflight') {
    const keepFrac = S.route ? clamp(S.progress / S.route.distance, 0.15, 0.85) : 0.35;
    loadRoute(dep.id, arr.id);
    S.progress = S.route.distance * keepFrac;
  }
}
$('depSelect').addEventListener('change', updateStats);
$('arrSelect').addEventListener('change', updateStats);
$('btnSwap').addEventListener('click', () => {
  const a = $('depSelect').value;
  $('depSelect').value = $('arrSelect').value;
  $('arrSelect').value = a;
  updateStats();
});
$('btnRandom').addEventListener('click', () => {
  const a = CITIES[Math.floor(Math.random() * CITIES.length)];
  let b = a;
  while (b.id === a.id) b = CITIES[Math.floor(Math.random() * CITIES.length)];
  $('depSelect').value = a.id; $('arrSelect').value = b.id;
  updateStats();
});
$('btnTakeoff').addEventListener('click', () => startFlight($('depSelect').value, $('arrSelect').value));

// livery swatches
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

/* ---------------- UI: scales ---------------- */
function setTimeScale(v) {
  S.timeScale = v;
  for (const wrap of [$('scaleChips'), $('pfScaleChips')])
    wrap.querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.scale === v));
  $('scaleNote').textContent = v === 1 ? '真实时间 · 与实际航时一致' : `${v}× · 1 秒 ≈ ${v} 秒航程`;
  savePrefs();
}
for (const wrap of [$('scaleChips'), $('pfScaleChips')])
  wrap.querySelectorAll('button').forEach(b => b.addEventListener('click', () => setTimeScale(+b.dataset.scale)));

/* ---------------- UI: control panel ---------------- */
function bindSlider(id, outId, fmt, apply) {
  const el = $(id);
  el.addEventListener('input', () => { apply(+el.value); $(outId).textContent = fmt(+el.value); savePrefs(); });
}
bindSlider('altSlider', 'altOut', v => `${v} m`, v => S.cruiseAlt = v);
bindSlider('cloudSlider', 'cloudOut', v => `${v}%`, v => S.cloudDensity = v / 100);
bindSlider('pitchSlider', 'pitchOut', v => `${v}°`, v => { S.pitch = v; aircraft.setView(S.pitch, S.fov, window.innerWidth / window.innerHeight); });
bindSlider('fovSlider', 'fovOut', v => `${v}°`, v => { S.fov = v; aircraft.setView(S.pitch, S.fov, window.innerWidth / window.innerHeight); });
bindSlider('turbSlider', 'turbOut', v => `${v}%`, v => S.turbulence = v / 100);
bindSlider('volSlider', 'volOut', v => `${v}%`, v => ambience.setVolume(v / 100));
$('hourSlider').addEventListener('input', () => {
  S.manualHour = +$('hourSlider').value % 24;
  $('hourNote').textContent = `手动太阳时 ${fmtClock(S.manualHour)} · 拖动改变昼夜`;
  savePrefs();
});
$('timeModeChips').querySelectorAll('button').forEach(b => b.addEventListener('click', () => {
  S.timeMode = b.dataset.mode;
  $('timeModeChips').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  const manual = S.timeMode === 'manual';
  $('hourSlider').classList.toggle('dim', !manual);
  $('hourSlider').classList.toggle('live', manual);
  $('hourNote').textContent = manual ? `手动太阳时 ${fmtClock(S.manualHour)} · 拖动改变昼夜` : '跟随真实世界时钟与经度';
  savePrefs();
}));
$('qualitySelect').addEventListener('change', () => { S.quality = $('qualitySelect').value; applyQuality(); savePrefs(); });

/* ---------------- UI: world data source ---------------- */
let worldNoteCache = '';
function syncWorldUI() {
  $('worldChips').querySelectorAll('button').forEach(b => b.classList.toggle('on', (b.dataset.world === 'real') === S.realWorld));
  const note = S.realWorld
    ? (world.realMode
      ? (world.real.ready ? 'Esri 卫星影像 · AWS 真实高程 · OSM 3D 城市' : '正在载入真实地图数据…')
      : '网络波动 · 程序化兜底 · 自动重试中')
    : '程序化地形 · 无需网络';
  if (note !== worldNoteCache) { worldNoteCache = note; $('worldNote').textContent = note; }
  $('attribution').classList.toggle('hidden', !S.realWorld);
  $('stWorld').textContent = S.realWorld ? '卫星影像 + 真实高程 + 3D 城市' : '程序化生成';
}
let realFailTries = 0, realRetryTimer = 0;
function setRealWorld(on, silent = false) {
  S.realWorld = on;
  realFailTries = 0;
  clearTimeout(realRetryTimer);
  world.setRealMode(on);
  syncWorldUI();
  if (!silent) toast(on ? '已启用真实卫星世界 · 数据来自 Esri / AWS / OpenStreetMap' : '已切换程序化世界 · 离线可用');
  savePrefs();
}
$('worldChips').querySelectorAll('button').forEach(b => b.addEventListener('click', () => setRealWorld(b.dataset.world === 'real')));
world.onRealFail = () => {
  if (!world.realMode) return;
  world.setRealMode(false);
  syncWorldUI();
  if (realFailTries < 3) {
    realFailTries++;
    toast('真实地图数据暂不可用 · 程序化兜底 · 12 秒后自动重试');
    clearTimeout(realRetryTimer);
    realRetryTimer = setTimeout(() => {
      if (S.realWorld) { world.setRealMode(true); syncWorldUI(); }
    }, 12000);
  } else {
    toast('真实地图数据不可用 · 已用程序化世界兜底 · 可随时点顶部芯片重试');
  }
};
$('hudToggle').addEventListener('change', () => {
  S.hudOn = $('hudToggle').checked;
  $('hud').classList.toggle('hidden', !S.hudOn || S.mode === 'preflight');
  savePrefs();
});
$('btnReset').addEventListener('click', () => {
  const defs = { altSlider: 2000, cloudSlider: 55, pitchSlider: 22, fovSlider: 66, turbSlider: 30, volSlider: 70 };
  for (const [id, v] of Object.entries(defs)) { $(id).value = v; $(id).dispatchEvent(new Event('input')); }
  setTimeScale(20);
  toast('参数已重置');
  savePrefs();
});

/* ---------------- UI: top bar ---------------- */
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
  post.render(scene, aircraft.camera, exposure, bloom, S.elapsed);
  const a = document.createElement('a');
  const r = S.route;
  a.download = `tailwind-${r ? r.dep.id + '-' + r.arr.id : 'flight'}-${Date.now()}.png`;
  a.href = renderer.domElement.toDataURL('image/png');
  a.click();
  toast('已保存当前画面 📷');
}

/* ---------------- arrival actions ---------------- */
$('btnReturn').addEventListener('click', () => startFlight(S.route.arr.id, S.route.dep.id));
$('btnNewRoute').addEventListener('click', () => {
  const a = CITIES[Math.floor(Math.random() * CITIES.length)];
  let b = a; while (b.id === a.id) b = CITIES[Math.floor(Math.random() * CITIES.length)];
  startFlight(a.id, b.id);
});
$('btnReplan2').addEventListener('click', enterPreflight);

/* ---------------- keyboard ---------------- */
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'SELECT' || e.target.tagName === 'INPUT') return;
  const k = e.key.toLowerCase();
  if (k === 'a') S.input.a = true;
  if (k === 'd') S.input.d = true;
  if (k === 'w') { S.input.w = true; e.preventDefault(); }
  if (k === 's') { S.input.s = true; e.preventDefault(); }
  if (k === ' ') { e.preventDefault(); if (S.mode === 'flying' || S.mode === 'paused') togglePause(); }
  if (k === 'm') { ambience.setMuted(!ambience.muted); syncSoundBtn(); savePrefs(); }
  if (k === 'h') setZen(!zen);
  if (k === 'f') toggleFull();
});
window.addEventListener('keyup', e => {
  const k = e.key.toLowerCase();
  if (k === 'a') S.input.a = false;
  if (k === 'd') S.input.d = false;
  if (k === 'w') S.input.w = false;
  if (k === 's') S.input.s = false;
});
window.addEventListener('blur', () => { S.input.a = S.input.d = S.input.w = S.input.s = false; });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) ambience.pause();
  else if (S.mode === 'flying') ambience.resume();
});

/* ---------------- persistence ---------------- */
const PREF_KEY = 'tailwind-prefs-v1';
let saveT = null;
function savePrefs() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        alt: S.cruiseAlt, cloud: S.cloudDensity, turb: S.turbulence, pitch: S.pitch, fov: S.fov,
        vol: ambience.volume, muted: ambience.muted, scale: S.timeScale, quality: S.quality,
        hud: S.hudOn, timeMode: S.timeMode, hour: S.manualHour, livery: S.livery.id,
        real: S.realWorld,
        dep: $('depSelect').value, arr: $('arrSelect').value,
      }));
    } catch (e) { /* storage unavailable */ }
  }, 400);
}
function setSlider(id, outId, fmt, v) { $(id).value = v; $(outId).textContent = fmt(v); }
function loadPrefs() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null'); } catch (e) { return; }
  if (!p) return;
  S.cruiseAlt = clamp(p.alt ?? 2000, 900, 3200);
  S.cloudDensity = clamp(p.cloud ?? 0.55, 0, 1);
  S.turbulence = clamp(p.turb ?? 0.3, 0, 1);
  S.pitch = clamp(p.pitch ?? 22, 5, 30);
  S.fov = clamp(p.fov ?? 66, 50, 85);
  S.timeScale = [1, 5, 20, 60, 300].includes(p.scale) ? p.scale : 20;
  S.quality = ['low', 'medium', 'high'].includes(p.quality) ? p.quality : 'high';
  S.hudOn = p.hud !== false;
  S.timeMode = p.timeMode === 'manual' ? 'manual' : 'real';
  S.manualHour = clamp(p.hour ?? 10, 0, 24);
  S.realWorld = p.real !== false;
  const liv = LIVERIES.find(l => l.id === p.livery);
  if (liv) S.livery = liv;
  ambience.volume = clamp(p.vol ?? 0.7, 0, 1);
  ambience.muted = !!p.muted;
  if (cityById(p.dep)) $('depSelect').value = p.dep;
  if (cityById(p.arr)) $('arrSelect').value = p.arr;
}
function syncControls() {
  setSlider('altSlider', 'altOut', v => `${v} m`, S.cruiseAlt);
  setSlider('cloudSlider', 'cloudOut', v => `${v}%`, Math.round(S.cloudDensity * 100));
  setSlider('pitchSlider', 'pitchOut', v => `${v}°`, S.pitch);
  setSlider('fovSlider', 'fovOut', v => `${v}°`, S.fov);
  setSlider('turbSlider', 'turbOut', v => `${v}%`, Math.round(S.turbulence * 100));
  setSlider('volSlider', 'volOut', v => `${v}%`, Math.round(ambience.volume * 100));
  $('hourSlider').value = S.manualHour;
  $('qualitySelect').value = S.quality;
  $('hudToggle').checked = S.hudOn;
  setTimeScale(S.timeScale);
  $('timeModeChips').querySelectorAll('button').forEach(x => x.classList.toggle('on', x.dataset.mode === S.timeMode));
  const manual = S.timeMode === 'manual';
  $('hourSlider').classList.toggle('dim', !manual);
  $('hourSlider').classList.toggle('live', manual);
  $('hourNote').textContent = manual ? `手动太阳时 ${fmtClock(S.manualHour)} · 拖动改变昼夜` : '跟随真实世界时钟与经度';
  swWrap.querySelectorAll('.swatch').forEach((s, i) => s.classList.toggle('on', LIVERIES[i] === S.livery));
  syncWorldUI();
}

/* ---------------- zen mode / fullscreen ---------------- */
let zen = false;
function setZen(on) {
  zen = on;
  document.body.classList.toggle('zen', on);
  $('btnZen').classList.toggle('on', on);
  $('zenLabel').textContent = on ? '退出纯净' : '纯净';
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

/* ---------------- pointer deviation (mouse / touch) ---------------- */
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

/* ---------------- world clock ---------------- */
setInterval(() => {
  $('pfLive').textContent = `世界时钟 ${civilClock(8)} UTC+8 · ${new Date().toLocaleDateString('zh-CN')}`;
}, 1000);

/* ---------------- boot ---------------- */
window.__tw = { S, renderer, scene, aircraft, world, sky, ambience, post, stepSim, tick, startFlight, enterPreflight, arrive, togglePause, screenshot, loadRoute, setZen, setRealWorld };
loadPrefs();
aircraft.setLivery(S.livery);
aircraft.setView(S.pitch, S.fov, window.innerWidth / window.innerHeight);
applyQuality();
loadRoute($('depSelect').value, $('arrSelect').value);
world.setRealMode(S.realWorld);
S.progress = S.route.distance * 0.35;
updateStats();
syncControls();
syncSoundBtn();
requestAnimationFrame(frame);