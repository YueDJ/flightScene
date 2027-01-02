// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
import * as THREE from 'three';
import { clamp, lerp, noise1 } from './noise.js';
import { sceneById, fmtDuration, fmtClock, sunDirFromHour } from './scenes.js';
import { Sky } from './sky.js';
import { Aircraft, LIVERIES } from './aircraft.js';
import { Ambience } from './audio.js';
import { PostFX } from './post.js';
import { FlightMap } from './flightmap.js';
import { JourneyGlobe } from './journeyglobe.js';
import { MiniPlanet, PLANET_R, DEFAULT_PLANET_SEED, dirToLatLon, tangentBasis, latLonToDir } from './planet.js';
import { PlanetWorld } from './planetworld.js';

const $ = id => document.getElementById(id);
const DEG = Math.PI / 180;
const CRUISE_SPEED = 48; // m/s ≈ 173 km/h 舒缓观景巡航速度 (接近旧版尺度感, 林海与山谷可细细品味)
const R = PLANET_R;
const wrap24 = h => ((h % 24) + 24) % 24;
const wrap180 = d => ((d + 540) % 360) - 180;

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
renderer.setClearColor(0x04070d);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
const sky = new Sky(scene);
let world = null; // PlanetWorld 实例（在星球地理数据生成后构建）
const aircraft = new Aircraft();
scene.add(aircraft.group);
scene.add(aircraft.camera);
const ambience = new Ambience();
const post = new PostFX(renderer);
let exposure = 1.0, bloom = 0.28;

const orbitCam = new THREE.PerspectiveCamera(40, window.innerWidth / window.innerHeight, 250, 6000000);

const pmrem = new THREE.PMREMGenerator(renderer);
const envScene = new THREE.Scene();
const envDomeMesh = new THREE.Mesh(sky.dome.geometry, sky.dome.material);
envScene.add(envDomeMesh);
let envRT = null, envBucket = -999, envLast = -10;
function updateEnv(elDeg, realT) {
  const bucket = Math.round(elDeg / 10);
  if (bucket === envBucket || realT - envLast < 6) return;
  envBucket = bucket; envLast = realT;
  envDomeMesh.quaternion.copy(sky.dome.quaternion);
  const rt = pmrem.fromScene(envScene, 0, 1, 100000);
  if (envRT) envRT.dispose();
  envRT = rt;
  scene.environment = rt.texture;
}

/* ---------------- state ---------------- */
const qsSeed = parseInt(new URLSearchParams(location.search).get('seed') || '', 10);
const planetSeed = Number.isFinite(qsSeed) ? (qsSeed | 0) : DEFAULT_PLANET_SEED;

const S = {
  mode: 'preflight', planetMode: true,
  sceneId: 'planet', sc: null, siteIndex: 0, site: null,
  progress: 0, offset: 0, alt: 680, lonUnwrapped: 0,
  planetLat: 0, planetLon: 0,
  n: new THREE.Vector3(0, 0, 1),
  heading: 0, bank: 0, pitchF: 0, throttle: 0.80, speed: CRUISE_SPEED,
  introT: 0, flightSec: 0, travel: 0, camSwoop: 1,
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
  iceMix: 0,
  elapsed: 0,
};

let planet = null;
const camWorld = new THREE.Vector3();
const camAnchorEuler = new THREE.Euler(0, 0, 0, 'YXZ');
const shadowFocus = new THREE.Vector3();
let camPitch = -11 * DEG, camYaw = 0, camRoll = 0, camBobY = 0;

// 临时数学对象 (避免逐帧分配)
const _E = new THREE.Vector3(), _N = new THREE.Vector3(), _U = new THREE.Vector3(), _nN = new THREE.Vector3();
const _E2 = new THREE.Vector3(), _N2 = new THREE.Vector3();
const _F = new THREE.Vector3(), _Fpar = new THREE.Vector3(), _tmpV1 = new THREE.Vector3(), _tmpV2 = new THREE.Vector3();
const _mBasis = new THREE.Matrix4(), _mCam = new THREE.Matrix4();
const _qBasis = new THREE.Quaternion(), _qLocal = new THREE.Quaternion(), _qCamLocal = new THREE.Quaternion();
const _eulLocal = new THREE.Euler(0, 0, 0, 'YXZ'), _eulCam = new THREE.Euler(0, 0, 0, 'YXZ');
const _tE = { x: 0, y: 0, z: 0 }, _tN = { x: 0, y: 0, z: 0 };
const descFromPos = new THREE.Vector3(), descFromQuat = new THREE.Quaternion();

function localBasisFromN(n, E, U, N, negNOut = null) {
  U.copy(n).normalize();
  N.set(-U.x * U.y, 1 - U.y * U.y, -U.z * U.y);
  if (N.lengthSq() < 1e-10) N.set(0, 0, 1);
  N.normalize();
  E.crossVectors(N, U).normalize();
  if (negNOut) negNOut.copy(N).negate();
}
function basisQuatAt(n, qOut, negN) {
  localBasisFromN(n, _E2, _U, _N2, negN);
  _mBasis.makeBasis(_E2, _U, negN);
  qOut.setFromRotationMatrix(_mBasis);
  return qOut;
}

const globe = new JourneyGlobe();
const flightMap = new FlightMap({ S, onFinish: () => arrive(), onToast: m => toast(m) });
flightMap.globe = globe;

/* ---------------- 轨道相机 (Google Earth 式球面轨道控制) ---------------- */
const ORB_MIN_ALT = 1500, ORB_MAX_ALT = 520000;
const ORB_HOME_ALT = 345000; // 相机距地心约 505 km → 星球视直径约 37° (FOV 40°), 几乎占满屏幕高度
const orb = {
  n: new THREE.Vector3(0.32, 0.38, 0.87).normalize(),
  alt: ORB_HOME_ALT, tilt: 0.03, heading: 0.18,
  targetN: new THREE.Vector3(0.32, 0.38, 0.87).normalize(),
  targetAlt: ORB_HOME_ALT, targetTilt: 0.03, targetHeading: 0.18,
  autoSpin: true, dragging: false,
};

function slerpDir(a, b, t, out) {
  const dot = clamp(a.dot(b), -1, 1);
  const ang = Math.acos(dot);
  if (ang < 1e-6) { out.copy(b); return out; }
  const sa = Math.sin((1 - t) * ang) / Math.sin(ang), sb = Math.sin(t * ang) / Math.sin(ang);
  out.set(a.x * sa + b.x * sb, a.y * sa + b.y * sb, a.z * sa + b.z * sb).normalize();
  return out;
}
function rotateDirAxis(vInOut, axis, ang) {
  // Rodrigues 公式: axis 必须为单位向量
  const c = Math.cos(ang), s = Math.sin(ang);
  const x = vInOut.x, y = vInOut.y, z = vInOut.z;
  const ax = axis.x, ay = axis.y, az = axis.z;
  const cx = ay * z - az * y, cy = az * x - ax * z, cz = ax * y - ay * x;
  const kdot = ax * x + ay * y + az * z;
  vInOut.x = x * c + cx * s + ax * kdot * (1 - c);
  vInOut.y = y * c + cy * s + ay * kdot * (1 - c);
  vInOut.z = z * c + cz * s + az * kdot * (1 - c);
  vInOut.normalize();
}

const _oXc = new THREE.Vector3(), _oYc = new THREE.Vector3(), _oZc = new THREE.Vector3();
const _oH = new THREE.Vector3(), _oF = new THREE.Vector3(), _oUp = new THREE.Vector3();
function computeOrbitPose(nIn, alt, tilt, heading, outPos, outQuat) {
  const n = _tmpV1.copy(nIn).normalize();
  localBasisFromN(n, _E, _U, _N, _nN);
  _oH.copy(_N).multiplyScalar(Math.cos(heading)).addScaledVector(_E, -Math.sin(heading));
  _oF.copy(_U).multiplyScalar(-Math.cos(tilt)).addScaledVector(_oH, Math.sin(tilt)).normalize();
  _oZc.copy(_oF).negate();
  _oXc.crossVectors(_oH, _U).normalize();
  _oYc.crossVectors(_oZc, _oXc).normalize();
  _mCam.makeBasis(_oXc, _oYc, _oZc);
  outQuat.setFromRotationMatrix(_mCam);
  outPos.copy(n).multiplyScalar(R + Math.max(alt, 800));
}

function updateOrbit(dt) {
  if (orb.autoSpin && S.mode === 'preflight' && !orb.dragging && S.camSwoop >= 1) {
    _tmpV2.set(0, 1, 0);
    rotateDirAxis(orb.targetN, _tmpV2, dt * 0.022);
  }
  // 地表俯仰与碰撞保护: 目标点地形之上至少保留一定净空
  const ghT = planet.heightAt(orb.targetN.x, orb.targetN.y, orb.targetN.z);
  if (orb.targetAlt < ghT + 900) orb.targetAlt = ghT + 900;
  orb.targetAlt = clamp(orb.targetAlt, ORB_MIN_ALT, ORB_MAX_ALT);

  const kN = 1 - Math.exp(-dt * (orb.dragging ? 14 : 3.4));
  const kA = 1 - Math.exp(-dt * (orb.dragging ? 12 : 4.2));
  slerpDir(orb.n, orb.targetN, kN, orb.n);
  orb.alt = Math.exp(lerp(Math.log(Math.max(orb.alt, 500)), Math.log(orb.targetAlt), kA));
  orb.tilt += (orb.targetTilt - orb.tilt) * kA;
  const dh = ((orb.targetHeading - orb.heading + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  orb.heading += dh * kN;
  if (Math.abs(dh) < 1e-4) orb.heading = orb.targetHeading % (Math.PI * 2);

  computeOrbitPose(orb.n, orb.alt, orb.tilt, orb.heading, orbitCam.position, orbitCam.quaternion);
  // 宽屏桌面微调构图, 给左侧机场列表留出呼吸空间 (保持投影一致: setViewOffset 同步作用于标记投影)
  const W = window.innerWidth, H = window.innerHeight;
  const shift = W > 1240 ? (orb.alt > 80000 ? 26 : 16) : 0;
  if (shift) orbitCam.setViewOffset(W, H, -shift, 0, W, H);
  else orbitCam.clearViewOffset();
  orbitCam.updateMatrixWorld();
}

function orbitNadirAlt() { return orbitCam.position.length() - R; }

function flyOrbitToDir(dirUnit, alt, tilt, heading = 0, autoSpin = false) {
  orb.targetN.copy(dirUnit).normalize();
  orb.targetAlt = alt;
  orb.targetTilt = tilt;
  // 最短角差目标航向
  const dh = ((heading - orb.heading + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  orb.targetHeading = orb.heading + dh;
  orb.autoSpin = autoSpin;
}

/* ---------------- 机场起飞方向与跑道几何 ---------------- */
function siteTakeoffDir(ap, out = new THREE.Vector3()) {
  const D = _tmpV1.set(ap.dirX, ap.dirY, ap.dirZ).normalize();
  out.set(ap.Nap.x, ap.Nap.y, ap.Nap.z).normalize();
  // 投影到切平面
  out.addScaledVector(D, -out.dot(D)).normalize();
  if (ap.headTarget) {
    _tmpV2.set(ap.headTarget.x - ap.dirX, ap.headTarget.y - ap.dirY, ap.headTarget.z - ap.dirZ);
    _tmpV2.addScaledVector(D, -_tmpV2.dot(D));
    if (_tmpV2.lengthSq() > 1) {
      _tmpV2.normalize();
      if (out.dot(_tmpV2) < 0) out.negate();
    }
  }
  return out;
}

function headingFromDirOnSphere(nVec, dirVec) {
  localBasisFromN(nVec, _E, _U, _N, _nN);
  _tmpV2.copy(dirVec).addScaledVector(nVec, -dirVec.dot(nVec));
  if (_tmpV2.lengthSq() < 1e-12) return 0;
  _tmpV2.normalize();
  return Math.atan2(-_tmpV2.dot(_E), _tmpV2.dot(_N));
}

function placeAircraftAtSite(site) {
  const D = new THREE.Vector3(site.dirX, site.dirY, site.dirZ).normalize();
  const T = siteTakeoffDir(site);
  // 从跑道中心向后退约 32% 跑道长度 (沿大圆)
  const back = site.len * 0.32, th = back / R;
  S.n.copy(D).multiplyScalar(Math.cos(th)).addScaledVector(T, -Math.sin(th)).normalize();
  localBasisFromN(S.n, _E, _U, _N, _nN);
  S.heading = Math.atan2(-T.dot(_E), T.dot(_N));
  S.alt = site.y + 48; // 略高于跑道, 爬升离港
  S.heading = headingFromDirOnSphere(S.n, T);
  S.bank = 0; S.pitchF = 0.11;
  S.throttle = 0.86; S.speed = 58;
  S.introT = 0; S.flightSec = 0; S.travel = 0;
  camYaw = S.heading; camRoll = 0; camPitch = -S.pitch * DEG; camBobY = 0;
  S.planetLat = Math.asin(clamp(S.n.y, -1, 1)) / DEG;
  const lon = Math.atan2(S.n.x, S.n.z) / DEG;
  S.planetLon = lon;
  S.lonUnwrapped = lon * DEG;
  S.offset = S.lonUnwrapped * R;
  S.progress = (S.planetLat * DEG) * R;
  S.solarH = wrap24(S.startHour - site.lon / 15);
}

/* ---------------- 场景卡片 SVG (生态圈缩略图复用) ---------------- */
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
      <g fill="${a.mid}">
        <path d="M10 71 L14 58 L18 71 Z"/><path d="M22 69 L26 54 L30 69 Z"/><path d="M36 69 L41 52 L46 69 Z"/><path d="M52 70 L56 57 L60 70 Z"/>
        <path d="M96 67 L101 50 L106 67 Z"/><path d="M112 66 L116 54 L120 66 Z"/><path d="M128 67 L133 51 L138 67 Z"/><path d="M146 68 L150 56 L154 68 Z"/>
      </g>`;
  } else if (sc.id === 'city') {
    body = `<path d="M0 58 L28 36 L52 54 L84 30 L112 52 L136 40 L160 56 L160 90 L0 90 Z" fill="${a.far}"/>
      <path d="M0 66 Q40 54 82 64 T160 62 L160 90 L0 90 Z" fill="${a.mid}"/>
      <path d="M0 74 Q34 64 70 72 T118 68 T160 74 L160 90 L0 90 Z" fill="${a.near}"/>
      <path d="M0 82 Q44 74 88 82 T160 80 L160 90 L0 90 Z" fill="${a.water}"/>
      <g fill="${a.mid}"><circle cx="16" cy="70" r="6"/><circle cx="32" cy="66" r="7"/><circle cx="50" cy="70" r="6"/></g>
      <g fill="${a.mid}"><circle cx="104" cy="66" r="7"/><circle cx="122" cy="62" r="8"/><circle cx="142" cy="66" r="6"/></g>`;
  } else if (sc.id === 'snow') {
    body = `<path d="M0 56 L30 22 L52 48 L82 16 L112 50 L138 30 L160 56 L160 90 L0 90 Z" fill="${a.far}"/>
      <path d="M30 22 L40 36 L24 36 Z M82 16 L94 34 L70 34 Z M138 30 L148 42 L128 42 Z" fill="#ffffff"/>
      <rect x="0" y="62" width="160" height="28" fill="${a.near}"/>
      <g fill="${a.accent}">
        <path d="M20 70 L25 54 L30 70 Z"/><path d="M44 72 L49 56 L54 72 Z"/><path d="M104 70 L109 52 L114 70 Z"/>
      </g>`;
  } else if (sc.id === 'forest') {
    body = `${far}
      <rect x="0" y="56" width="160" height="34" fill="${a.near}"/>
      <path d="M0 82 Q30 76 60 82 T120 80 T160 84 L160 90 L0 90 Z" fill="${a.water}"/>
      <g fill="${a.mid}">
        <circle cx="12" cy="58" r="8"/><circle cx="30" cy="54" r="9"/><circle cx="50" cy="58" r="8"/><circle cx="70" cy="53" r="9"/>
        <circle cx="90" cy="58" r="8"/><circle cx="110" cy="54" r="9"/><circle cx="130" cy="58" r="8"/><circle cx="150" cy="55" r="9"/>
      </g>`;
  } else if (sc.id === 'ocean') {
    body = `<rect x="0" y="44" width="160" height="46" fill="${a.water}"/>
      <ellipse cx="46" cy="66" rx="26" ry="9" fill="${a.near}"/>
      <ellipse cx="46" cy="63" rx="18" ry="6" fill="${a.mid}"/>
      <ellipse cx="118" cy="76" rx="20" ry="7" fill="${a.near}"/>
      <ellipse cx="118" cy="73" rx="13" ry="5" fill="${a.mid}"/>
      <g fill="#2d7a3a"><circle cx="40" cy="60" r="4"/><circle cx="52" cy="59" r="4"/><circle cx="114" cy="70" r="3"/></g>`;
  } else if (sc.id === 'plains') {
    body = `<rect x="0" y="50" width="160" height="40" fill="${a.near}"/>
      <rect x="0" y="52" width="40" height="12" fill="${a.mid}"/><rect x="44" y="52" width="52" height="12" fill="${a.accent}"/>
      <rect x="100" y="52" width="60" height="12" fill="${a.mid}"/><rect x="0" y="68" width="60" height="14" fill="${a.accent}"/>
      <g stroke="#f4f4f0" stroke-width="2"><line x1="86" y1="50" x2="86" y2="28"/></g>
      <g stroke="#f4f4f0" stroke-width="2.4" stroke-linecap="round">
        <line x1="86" y1="28" x2="86" y2="16"/><line x1="86" y1="28" x2="96" y2="34"/><line x1="86" y1="28" x2="76" y2="34"/>
      </g>`;
  } else {
    body = `<circle cx="80" cy="40" r="13" fill="${a.sun}" opacity="0.9"/>
      <path d="M0 58 Q30 40 60 56 T120 52 T160 58 L160 90 L0 90 Z" fill="${a.far}"/>
      <path d="M0 68 Q40 52 80 66 T160 64 L160 90 L0 90 Z" fill="${a.mid}"/>
      <ellipse cx="112" cy="80" rx="24" ry="6" fill="${a.water}"/>
      <g fill="#3d7a2c"><circle cx="24" cy="72" r="4"/><circle cx="48" cy="76" r="4"/><circle cx="70" cy="72" r="4"/></g>`;
  }
  void gid;
  return `<svg viewBox="0 0 160 90" xmlns="http://www.w3.org/2000/svg" preserveAspectRatio="xMidYMid slice">
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${a.sky[0]}"/><stop offset="1" stop-color="${a.sky[1]}"/>
    </linearGradient></defs>
    <rect width="160" height="90" fill="url(#${gid})"/>${sun}${body}</svg>`;
}

/* ---------------- 星球 / 起飞点选择 ---------------- */
let siteCards = [], pinEls = [], contEls = [];
const geoLabelsEl = $('geoLabels');

function fmtLatLon(lat, lon) {
  const la = `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'}`;
  const lo = `${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
  return `${la} · ${lo}`;
}

function selectSite(index, flyCam = true, instant = false) {
  if (!planet) return;
  const sites = planet.sites;
  index = ((index % sites.length) + sites.length) % sites.length;
  const site = sites[index];
  S.siteIndex = index; S.site = site;
  S.sc = planet.makeCompatScene(site);
  S.sc.seed = planet.seed;
  S.sceneId = site.id;
  S.cloudDensity = site.biome === 'ocean' ? 0.46 : site.biome === 'snow' ? 0.48 : 0.42;
  $('cloudSlider').value = Math.round(S.cloudDensity * 100);
  $('cloudOut').textContent = `${Math.round(S.cloudDensity * 100)}%`;
  $('topScene').textContent = site.name;
  $('hudScene').textContent = `云澜星 · ${site.biomeShort}`;
  $('hudSceneEn').textContent = `${site.code} · AURELIA PLANET`;

  $('pfSiteCode').textContent = site.code;
  $('pfSiteBiome').textContent = site.biomeShort;
  $('pfSiteCoord').textContent = fmtLatLon(site.lat, site.lon);
  $('pfSiteDesc').textContent = `${site.desc} 所属区域：${site.continent}。`;
  if ($('sceneSelect').value !== site.id) $('sceneSelect').value = site.id;

  siteCards.forEach((c, i) => c.classList.toggle('on', i === index));
  pinEls.forEach((p, i) => p.classList.toggle('on', i === index));

  // 当地太阳时保持用户所选时刻
  S.solarH = wrap24(S.startHour - site.lon / 15);
  S.planetLat = site.lat; S.planetLon = site.lon;

  if (flyCam) {
    const targetN = computeSiteOverlookN(site);
    flyOrbitToDir(targetN.n, targetN.alt, targetN.tilt, targetN.heading, false);
    if (instant) { orb.n.copy(orb.targetN); orb.alt = orb.targetAlt; orb.tilt = orb.targetTilt; orb.heading = orb.targetHeading; }
    if (world) world.resetForSite(orb.targetN);
  }
  updateSummary();
  savePrefs();
}

function computeSiteOverlookN(site) {
  const D = new THREE.Vector3(site.dirX, site.dirY, site.dirZ).normalize();
  const T = siteTakeoffDir(site);
  const backM = 5600, th = backM / R;
  const nCam = D.clone().multiplyScalar(Math.cos(th)).addScaledVector(T, -Math.sin(th)).normalize();
  const alt = 5300, tilt = 1.08; // 俯角约 28° 看向机场与远方地平线
  // 视线水平方向对准机场方向
  const nTmp = { x: nCam.x, y: nCam.y, z: nCam.z };
  tangentBasis(nTmp.x, nTmp.y, nTmp.z, _tE, _tN);
  const toSite = new THREE.Vector3(site.dirX, site.dirY, site.dirZ).sub(nCam.clone().multiplyScalar(D.dot(nCam))).normalize();
  const eastC = _tE.x * toSite.x + _tE.y * toSite.y + _tE.z * toSite.z;
  const northC = _tN.x * toSite.x + _tN.y * toSite.y + _tN.z * toSite.z;
  const heading = Math.atan2(-eastC, northC);
  return { n: nCam, alt, tilt, heading };
}

// 兼容调试/外部调用: 传 biome id (如 'alpine')、机场 id/code 或索引
function loadScene(idOrBiome, keepProgress = false) {
  if (!planet) return;
  let idx = planet.sites.findIndex(s => s.id === idOrBiome || s.code === idOrBiome);
  if (idx < 0 && typeof idOrBiome === 'string') idx = planet.sites.findIndex(s => s.biome === idOrBiome);
  if (idx < 0 && Number.isInteger(idOrBiome)) idx = idOrBiome;
  if (idx < 0) idx = 0;
  selectSite(idx, true, true);
  if (S.mode !== 'preflight' && !keepProgress) startFlight();
}

/* ---------------- 3D 经纬标签与大陆地名 ---------------- */
function buildGeoLabels() {
  geoLabelsEl.innerHTML = '';
  pinEls = []; contEls = [];
  planet.sites.forEach((site, i) => {
    const b = document.createElement('button');
    b.className = 'geo-pin' + (i === S.siteIndex ? ' on' : '');
    b.innerHTML = `<i></i><span class="code">${site.code}</span><span class="name">${site.name.replace('机场', '')}</span>`;
    b.title = `${site.name} · ${site.biomeShort} · 点击飞往此处`;
    b.addEventListener('click', e => { e.stopPropagation(); selectSite(i, true, false); });
    b.addEventListener('dblclick', e => { e.stopPropagation(); selectSite(i, false); startFlight(); });
    geoLabelsEl.appendChild(b);
    pinEls.push(b);
  });
  // 4 块主大陆地名 (极昼冰原/北陆群岛陆避免与航道重叠, 仅显示前两大洲 + 北陆 + 极昼, 高度过滤)
  const contList = planet.continents.slice(0, 4);
  for (const c of contList) {
    const el = document.createElement('div');
    el.className = 'geo-cont';
    el.innerHTML = `${c.name}<small>${c.en || ''}</small>`;
    geoLabelsEl.appendChild(el);
    const dir = new THREE.Vector3(c.cx, c.cy, c.cz).normalize();
    contEls.push({ el, dir });
  }
}

const _lp = new THREE.Vector3(), _toCam = new THREE.Vector3();
function projectDirToScreen(dirX, dirY, dirZ, radius, camPos) {
  _lp.set(dirX * radius, dirY * radius, dirZ * radius);
  _toCam.subVectors(camPos, _lp);
  // 地平线遮挡判断: 点法线方向与指向相机向量同向才可见
  const r2 = radius * radius;
  if (_lp.x * camPos.x + _lp.y * camPos.y + _lp.z * camPos.z < r2 * 1.002) return null;
  _lp.project(orbitCam);
  if (_lp.z > 1 || _lp.z < -1) return null;
  return [( _lp.x * 0.5 + 0.5) * window.innerWidth, (-_lp.y * 0.5 + 0.5) * window.innerHeight];
}

function updateGeoLabels() {
  if (S.mode !== 'preflight') return;
  const camPos = orbitCam.position, camAlt = orbitNadirAlt();
  const compact = camAlt > 170000;
  planet.sites.forEach((site, i) => {
    const el = pinEls[i];
    if (!el) return;
    const P = projectDirToScreen(site.dirX, site.dirY, site.dirZ, R + site.y + 500, camPos);
    if (!P || (camAlt < 9000 && i !== S.siteIndex && site.provIndex !== S.site.provIndex)) {
      el.style.display = 'none'; return;
    }
    el.style.display = 'flex';
    el.style.left = `${P[0].toFixed(1)}px`;
    el.style.top = `${P[1].toFixed(1)}px`;
    el.classList.toggle('compact', compact);
  });
  for (const c of contEls) {
    const P = projectDirToScreen(c.dir.x, c.dir.y, c.dir.z, R + 2500, camPos);
    const show = P && camAlt > 85000;
    c.el.style.display = show ? 'block' : 'none';
    if (show) { c.el.style.left = `${P[0].toFixed(1)}px`; c.el.style.top = `${P[1].toFixed(1)}px`; }
  }
}

/* ---------------- 飞行前生命周期 ---------------- */
function buildRibbon() {
  $('ribbonFill').style.background = 'linear-gradient(90deg, #4c9ba8, #5b9c66 26%, #d8b65c 50%, #6aa7c9 74%, #e2b278)';
  const labels = ['雪峰峡谷', '翡翠林海', '金色麦田', '海岛环礁', '晨曦河湾'];
  $('ribbonTicks').innerHTML = labels.map((l, i) => `<span class="tick" style="left:${(8 + i * 21).toFixed(1)}%">${l}</span>`).join('');
}

function startFlight() {
  if (!planet || !S.site) return;
  const fromPreflight = S.mode === 'preflight';
  if (fromPreflight) {
    computeOrbitPose(orb.n, orb.alt, orb.tilt, orb.heading, orbitCam.position, orbitCam.quaternion);
    descFromPos.copy(orbitCam.position);
    descFromQuat.copy(orbitCam.quaternion);
  } else {
    aircraft.camera.getWorldPosition(descFromPos);
    descFromQuat.copy(aircraft.camera.quaternion);
  }

  placeAircraftAtSite(S.site);
  // 起飞目标高度至少高于跑道与前方山脊净空, 同步滑块显示
  const minCruise = Math.round((S.alt + (S.site.biome === 'alpine' || S.site.biome === 'snow' ? 340 : 240)) / 20) * 20;
  if (S.cruiseAlt < minCruise) {
    S.cruiseAlt = minCruise;
    const sl = $('altSlider'); if (sl) sl.value = S.cruiseAlt;
    const out = $('altOut'); if (out) out.textContent = `${S.cruiseAlt} m`;
  }
  S.mode = 'flying';
  S.camSwoop = 0;
  S.solarH = wrap24(S.startHour - S.site.lon / 15);
  if (world) {
    world.setScene(S.sc);
    world.setCloudDensity(S.cloudDensity);
    world.resetForSite(S.n);
    if (world.prewarmForFlight) world.prewarmForFlight(S.n);
  }
  $('preflight').classList.add('hidden');
  geoLabelsEl.style.display = 'none';
  $('arrival').classList.add('hidden');
  $('topbar').classList.remove('hidden');
  $('controls').classList.remove('hidden');
  $('hud').classList.toggle('hidden', !S.hudOn);
  $('keys').classList.remove('hidden');
  flightMap.resetForScene(S.sc, S.offset, S.progress);
  globe.resetToPlane();
  ambience.start();
  ambience.resume();
  syncPauseBtn();
  updateHUD(1);
  const dur = S.durationSec > 0 ? fmtDuration(S.durationSec) : '不限时';
  toast(`起飞 · ${S.site.name} (${S.site.code}) · ${dur} · 当地 ${fmtClock(S.startHour)}`);
  savePrefs();
}

function enterPreflight() {
  S.mode = 'preflight';
  S.camSwoop = 1;
  $('arrival').classList.add('hidden');
  $('preflight').classList.remove('hidden');
  geoLabelsEl.style.display = 'block';
  $('topbar').classList.add('hidden');
  $('controls').classList.add('hidden');
  $('hud').classList.add('hidden');
  $('keys').classList.add('hidden');
  flightMap.continueFlight();
  globe.resetToPlane();
  // 以当前所在位置为球心回到宏观轨道视角, 缓慢自转展示整颗星球
  const nCur = S.n.clone().normalize();
  flyOrbitToDir(nCur, ORB_HOME_ALT, 0.03, orb.heading, true);
  if (planet) selectSite(S.siteIndex, false);
  updateSummary();
}

function arrive() {
  if (S.mode === 'arrived') return;
  S.mode = 'arrived';
  $('arTitle').textContent = '飞行完成';
  $('arScene').textContent = `云澜星 AURELIA · 自 ${S.site ? S.site.name : '起飞机场'} 起飞`;
  $('arTime').textContent = fmtDuration(S.flightSec);
  $('arDist').textContent = `${Math.round(S.travel / 1000).toLocaleString()} km`;
  $('arSpeed').textContent = `${Math.round(S.travel / Math.max(1, S.flightSec) * 3.6)} km/h`;
  const ll = dirToLatLon(S.n.x, S.n.y, S.n.z);
  const lh = wrap24(S.solarH + ll.lon / 15);
  $('arClock').textContent = fmtClock(lh);
  $('arrival').classList.remove('hidden');
  $('keys').classList.add('hidden');
  flightMap.onArrive();
  savePrefs();
}

/* ---------------- 模拟 ---------------- */
function phaseInfo() {
  if (S.durationSec <= 0) return { name: '巡航', cls: '', desc: 1 };
  const remain = S.durationSec - S.flightSec;
  if (S.introT < 18) return { name: '爬升', cls: 'climb', desc: 1 };
  if (remain < 60 && S.durationSec > 150) return { name: '下降', cls: 'descend', desc: clamp(remain / 60, 0, 1) };
  return { name: '巡航', cls: '', desc: 1 };
}

// 球面大圆积分 + 航向平行输运: 保证绕星球任意飞行不会漂移或极区翻转
function advanceSphere(dt, fwdSpeed, sink = 0) {
  const n = S.n;
  localBasisFromN(n, _E, _U, _N, _nN);
  const cosH = Math.cos(S.heading), sinH = Math.sin(S.heading);
  _F.copy(_N).multiplyScalar(cosH).addScaledVector(_E, -sinH); // 水平前向单位切向量

  const dTheta = fwdSpeed * Math.cos(S.pitchF) * dt / R;
  const ct = Math.cos(dTheta), st = Math.sin(dTheta);
  _tmpV1.copy(n); // 旧单位径向
  n.multiplyScalar(ct).addScaledVector(_F, st).normalize();
  _Fpar.copy(_F).multiplyScalar(ct).addScaledVector(_tmpV1, -st);

  localBasisFromN(n, _E, _U, _N, _nN);
  // 航向相对新东/北切向量重新计算 (等价于沿测地线的平行输运)
  const eC = _Fpar.dot(_E), nC = _Fpar.dot(_N);
  S.heading = Math.atan2(-eC, nC);

  const vVert = fwdSpeed * Math.sin(S.pitchF) - sink;
  S.alt += vVert * dt;

  const latRad = Math.asin(clamp(n.y, -1, 1));
  const lonRad = Math.atan2(n.x, n.z);
  let lonUnw = S.lonUnwrapped + (((lonRad - S.lonUnwrapped + Math.PI * 3) % (Math.PI * 2)) - Math.PI);
  S.lonUnwrapped = lonUnw;
  S.offset = lonUnw * R;
  S.progress = latRad * R;
  S.planetLat = latRad / DEG;
  S.planetLon = lonRad / DEG;
  S.travel += S.speed * dt;
}

function stepSim(dt) {
  S.elapsed += dt;
  S.solarH = wrap24(S.solarH + dt * S.daySpeed / 3600);
  const t = S.elapsed;

  if (S.mode === 'preflight') {
    updateOrbit(dt);
    const camAlt = orbitNadirAlt();
    S.iceMix = clamp((Math.abs(orbitCam.position.y) / (R + camAlt) - 0.88) / 0.08, 0, 1);
    setupSkyAndWorldOrbit(dt, camAlt);
    updateGeoLabels();
    return;
  }

  if (S.mode !== 'flying') {
    // arrived / paused 静态姿态 (arrived 相机仍保持在空中缓慢环视航机由 chase 处理)
  }

  if (S.mode === 'flying') {
    S.introT += dt;
    S.flightSec += dt;
    const ph = phaseInfo();
    const inp = S.input;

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

    const MAX_BANK = 0.64;
    if (rollIn !== 0) S.bank = clamp(S.bank + rollIn * 1.35 * dt, -MAX_BANK, MAX_BANK);
    else S.bank += (0 - S.bank) * (1 - Math.exp(-dt * 1.8));

    const V = Math.max(18, S.speed);
    S.heading += 9.81 * Math.tan(S.bank) / V * dt;

    const MAX_PITCH = 0.32;
    const groundNow = planet.heightAt(S.n.x, S.n.y, S.n.z);
    const groundAh = Math.max(groundNow, world.groundAheadSphere(S.n, S.heading, 1800));
    let pitchTarget;
    if (pitchIn !== 0) pitchTarget = pitchIn * MAX_PITCH;
    else if (ph.name === '下降') {
      const holdAlt = Math.max(groundNow + 200, 420);
      pitchTarget = clamp((holdAlt - S.alt) * 0.0028, -0.10, 0.10);
    } else if (S.introT < 24 && ph.name === '爬升') {
      pitchTarget = clamp((S.cruiseAlt - S.alt) * 0.0045, -0.06, 0.22);
    } else {
      pitchTarget = clamp((S.cruiseAlt - S.alt) * 0.0022, -0.12, 0.14);
    }
    if (S.speed < 24) pitchTarget = Math.min(pitchTarget, 0.02);
    if (S.alt < groundAh + 175) pitchTarget = Math.max(pitchTarget, 0.21);
    if (S.alt < groundAh + 90) pitchTarget = MAX_PITCH;
    if (S.alt > Math.max(15000, S.cruiseAlt + 3500)) pitchTarget = Math.min(pitchTarget, -0.05);
    pitchTarget = clamp(pitchTarget, -MAX_PITCH, MAX_PITCH);
    S.pitchF += clamp(pitchTarget - S.pitchF, -0.6 * dt, 0.6 * dt);

    const sink = (1 - Math.cos(S.bank)) * 3.0;
    const vEq = 15 + S.throttle * 44; // 15..59 m/s (54..212 km/h), 巡航 ~53 m/s ≈ 190 km/h
    S.speed += ((vEq - S.speed) * 0.55 - 9.81 * Math.sin(S.pitchF) * 0.65) * dt;
    S.speed = clamp(S.speed, 18, 86);

    advanceSphere(dt, S.speed, sink);
    const gAfter = planet.heightAt(S.n.x, S.n.y, S.n.z);
    // 自动驾驶地形净空辅助: 前方山脊过高时自动补足爬升, 避免撞山/相机穿模
    const gSafe = Math.max(gAfter + 55, groundAh + 85);
    if (S.alt < gSafe) { S.alt += (gSafe - S.alt) * Math.min(1, dt * 1.8); if (S.pitchF < 0) S.pitchF = 0; }
    if (S.alt < gAfter + 55) { S.alt = gAfter + 55; if (S.pitchF < 0) S.pitchF = 0; }
    S.alt = Math.min(S.alt, 16500);
    S.iceMix = clamp((Math.abs(S.n.y) - 0.88) / 0.08, 0, 1);
    flightMap.sample();

    if (S.durationSec > 0 && S.flightSec >= S.durationSec) arrive();
  }

  // ---- 机体在星球空间中的姿态与位置 ----
  const turb = S.turbulence;
  const rollT = (noise1(t * 0.19, 11) - 0.5) * 0.045 * turb;
  const pitchT = (noise1(t * 0.15, 23) - 0.5) * 0.032 * turb;
  const yawT = (noise1(t * 0.12, 37) - 0.5) * 0.028 * turb;
  const altJ = (noise1(t * 0.22, 51) - 0.5) * 7 * turb;

  basisQuatAt(S.n, _qBasis, _nN);
  localBasisFromN(S.n, _E, _U, _N, _nN);
  _eulLocal.set(S.pitchF + pitchT, S.heading + yawT, S.bank + rollT, 'YXZ');
  _qLocal.setFromEuler(_eulLocal);
  aircraft.group.quaternion.copy(_qBasis).multiply(_qLocal);
  aircraft.group.position.copy(S.n).multiplyScalar(R + S.alt + altJ);
  aircraft.group.visible = S.mode !== 'arrived';
  aircraft.update(dt, clamp(S.speed / CRUISE_SPEED, 0.3, 1.5), sky.night);

  // ---- 云台式追尾相机 (保留 camAnchorEuler 挂点几何) ----
  const kP = 1 - Math.exp(-dt * 2.4), kR = 1 - Math.exp(-dt * 2.1);
  camPitch += ((-S.pitch * DEG) + S.pitchF * 0.35 + pitchT * 0.2 - camPitch) * kP;
  let yawDiff = S.heading + yawT * 0.18 - camYaw;
  yawDiff = ((yawDiff + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
  camYaw += yawDiff * kR;
  camRoll += (S.bank * 0.22 + rollT * 0.15 - camRoll) * kR;
  camBobY += (altJ * 0.2 - camBobY) * (1 - Math.exp(-dt * 1.8));

  camAnchorEuler.set(S.pitchF * 0.6 + pitchT, camYaw, 0);
  _tmpV1.copy(aircraft.mount.position).applyEuler(camAnchorEuler).applyQuaternion(_qBasis);
  _tmpV1.add(aircraft.group.position).addScaledVector(_U, -altJ + camBobY);

  // 地形净空保护: 取相机处与前方 60 m 内最高地形, 留 28 m 裕度避开瓦片插值凸起
  const camDirLen = _tmpV1.length();
  _tmpV2.copy(_tmpV1).divideScalar(camDirLen);
  const gCam = Math.max(planet.heightAt(_tmpV2.x, _tmpV2.y, _tmpV2.z), world.groundAheadSphere(_tmpV2, S.heading, 60));
  if (camDirLen < R + gCam + 28) _tmpV1.setLength(R + gCam + 28);

  _eulCam.set(camPitch, camYaw, camRoll, 'YXZ');
  _qCamLocal.setFromEuler(_eulCam);
  const qChase = _qLocal.copy(_qBasis).multiply(_qCamLocal);

  if (S.camSwoop < 1) {
    S.camSwoop = Math.min(1, S.camSwoop + dt / 3.4);
    const u = S.camSwoop, e = u * u * (3 - 2 * u);
    aircraft.camera.position.lerpVectors(descFromPos, _tmpV1, e);
    // 平滑弧线插入: 中段沿弦中点径向略微抬升, 避免俯冲切山
    _tmpV2.addVectors(descFromPos, _tmpV1).multiplyScalar(0.5).normalize();
    aircraft.camera.position.addScaledVector(_tmpV2, Math.sin(Math.PI * u) * 900);
    aircraft.camera.quaternion.slerpQuaternions(descFromQuat, qChase, e);
  } else {
    aircraft.camera.position.copy(_tmpV1);
    aircraft.camera.quaternion.copy(qChase);
  }
  aircraft.camera.updateMatrixWorld();
  camWorld.copy(aircraft.camera.position);

  setupSkyAndWorldFlight(dt, t);
  ambience.setFlight(clamp(S.speed / CRUISE_SPEED, 0.4, 1.6), S.alt / 3600);
}

function computeSunAt(nRef, outSunVec3) {
  tangentBasis(nRef.x, nRef.y, nRef.z, _tE, _tN);
  const ll = dirToLatLon(nRef.x, nRef.y, nRef.z);
  const localHour = wrap24(S.solarH + ll.lon / 15);
  const d = sunDirFromHour(localHour);
  const E = _E.set(_tE.x, _tE.y, _tE.z), N = _N.set(_tN.x, _tN.y, _tN.z);
  outSunVec3.set(0, 0, 0).addScaledVector(E, d[0]).addScaledVector(N, -d[2]);
  // up = E × (-N)? 直接用 E×(north) 求径向, 与 tangentBasis 一致: E = N×U → U = E×N
  const U = _tmpV2.crossVectors(E, N).normalize();
  outSunVec3.addScaledVector(U, d[1]).normalize();
  const sunEl = Math.asin(clamp(outSunVec3.dot(U), -1, 1)) * 180 / Math.PI;
  return { sunEl, localHour };
}

// 相机视线与地形球面的近似交点 (迭代 2 次高度精化), 作为阴影正交相机中心, 保证画面中近景树木都有接触影
const _sfDir = new THREE.Vector3(), _sfPos = new THREE.Vector3();
function _computeViewGroundFocus(cam) {
  cam.getWorldDirection(_sfDir);
  cam.getWorldPosition(_sfPos);
  let t = Math.max(200, _sfPos.length() - R);
  let px = _sfPos.x + _sfDir.x * t, py = _sfPos.y + _sfDir.y * t, pz = _sfPos.z + _sfDir.z * t;
  for (let it = 0; it < 3; it++) {
    const len = Math.hypot(px, py, pz) || 1;
    const h = planet.heightAt(px / len, py / len, pz / len);
    const rr = R + Math.max(h, 0);
    const radialDot = (_sfDir.x * px + _sfDir.y * py + _sfDir.z * pz) / len;
    const dt = (rr - len) / Math.min(-0.15, radialDot || -0.3);
    t = Math.max(120, Math.min(24000, t + dt));
    px = _sfPos.x + _sfDir.x * t; py = _sfPos.y + _sfDir.y * t; pz = _sfPos.z + _sfDir.z * t;
  }
  shadowFocus.set(px, py, pz);
  return shadowFocus;
}

function setupSkyAndWorldOrbit(dt, camAlt) {
  const nCam = _tmpV1.copy(orbitCam.position).normalize();
  localBasisFromN(nCam, _E, _U, _N, _nN);
  const U = _U, localUp = _U;
  const sunV = new THREE.Vector3();
  // computeSunAt 内部会借用 _E/_N/_tmpV2, 因此先复制局部 up
  const upSave = localUp.clone();
  const { sunEl, localHour } = computeSunAt(nCam, sunV);
  S.sunEl = sunEl;
  const orbitFactor = clamp((camAlt - 9000) / 22000, 0, 1);
  const scDef = S.sc || null;
  const focusO = _computeViewGroundFocus(orbitCam);
  const scatNO = camAlt < 22000 ? focusO.clone().normalize() : nCam.clone();
  sky.update([sunV.x, sunV.y, sunV.z], sunEl, orbitCam.position, focusO, scDef, S.cloudDensity, S.elapsed, upSave, R);
  sky.sunLight.castShadow = sunEl > 0.5 && camAlt < 26000;
  updateEnv(sunEl, S.elapsed);
  exposure = 1.02 + sky.night * 0.12;
  bloom = lerp(0.24, 0.55, sky.night);
  const qOrbit = new THREE.Quaternion();
  basisQuatAt(nCam, qOrbit, new THREE.Vector3());
  world.update({
    n: nCam.clone(), scatN: scatNO, alt: S.alt, heading: S.heading,
    dt, realT: S.elapsed, night: sky.night, palette: sky.palette, sunDir: [sunV.x, sunV.y, sunV.z],
    camPos: orbitCam.position, localUp: upSave, orbitFactor, basisQ: qOrbit,
    iceMix: S.iceMix, sky, sunEl, headingDeg: orb.heading / DEG, localHour, tileBudget: camAlt < 20000 ? 10 : 6,
  });
}

function setupSkyAndWorldFlight(dt, t) {
  const upSave = S.n.clone();
  basisQuatAt(S.n, _qBasis, _nN);
  const sunV = new THREE.Vector3();
  const { sunEl } = computeSunAt(S.n, sunV);
  S.sunEl = sunEl;
  const focusF = _computeViewGroundFocus(aircraft.camera);
  const scatNF = focusF.clone().normalize();
  const camAlt = aircraft.camera.position.length() - R;
  const orbitFactor = clamp((camAlt - 12000) / 22000, 0, 1);
  const palette = sky.update([sunV.x, sunV.y, sunV.z], sunEl, aircraft.camera.position, shadowFocus, S.sc, S.cloudDensity, S.elapsed, upSave, R);
  sky.dome.visible = camAlt < 26000;
  updateEnv(sunEl, S.elapsed);
  exposure = 1.0 + sky.night * 0.15;
  bloom = lerp(0.30, 0.58, sky.night);
  world.update({
    n: upSave, scatN: scatNF, alt: S.alt, heading: S.heading,
    dt, realT: t, night: sky.night, palette, sunDir: [sunV.x, sunV.y, sunV.z],
    camPos: aircraft.camera.position, localUp: upSave, orbitFactor, basisQ: _qBasis,
    iceMix: S.iceMix, sky, tileBudget: 7,
  });
}

/* ---------------- HUD ---------------- */
let hudTimer = 0;
function updateHUD(dt) {
  hudTimer += dt;
  if (hudTimer < 0.2) return;
  hudTimer = 0;
  if (!planet || !S.sc) return;
  const timed = S.durationSec > 0;
  const f = timed ? clamp(S.flightSec / S.durationSec, 0, 1) : (S.travel % 200000) / 200000;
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
  const ll = dirToLatLon(S.n.x, S.n.y, S.n.z);
  const localHour = wrap24(S.solarH + ll.lon / 15);
  const clock = fmtClock(localHour);
  const icon = S.sunEl > -1 ? '☀' : '☾';
  $('hudClock').textContent = `${icon} ${clock}`;
  $('topTime').textContent = clock;
  $('topTimeIcon').textContent = icon;
  const gh = planet.heightAt(S.n.x, S.n.y, S.n.z);
  const zone = S.mode === 'preflight' && S.site ? S.site.name : planet.zoneLabelAt(S.n.x, S.n.y, S.n.z, gh);
  $('topZone').textContent = zone;
  $('hudPos').innerHTML = `正飞越 <b>${zone}</b> · ${fmtLatLon(ll.lat, ll.lon)}`;
}

/* ---------------- 主循环 ---------------- */
let last = performance.now();
let booted = false;
function renderActive() {
  const cam = S.mode === 'preflight' ? orbitCam : aircraft.camera;
  if (world) world.renderReflection(cam, renderer, S.quality, sky);
  post.render(scene, cam, exposure, bloom, S.elapsed);
}
function tick(dt) {
  if (S.mode !== 'paused') stepSim(dt);
  else { aircraft.update(dt, 0.4, sky.night); }
  updateHUD(dt);
  flightMap.frame(dt);
  const globeOverlay = S.mode === 'arrived' && flightMap.arriveOpen && flightMap.arView === 'globe';
  if (!globeOverlay) renderActive();
}
let manualFrameMode = false;
function frame(now) {
  requestAnimationFrame(frame);
  if (manualFrameMode) { last = now; return; }
  const dt = Math.min((now - last) / 1000, 0.05);
  last = now;
  tick(dt);
  if (!booted) {
    booted = true;
    $('boot').classList.add('gone');
    setTimeout(() => $('boot')?.remove(), 900);
  }
}

/* ---------------- quality / resize ---------------- */
function applyQuality() {
  // 高分屏像素比上限收敛到 1.5, 避免 4x 像素填充叠加 4xMSAA HalfFloat 后处理拖垮实机帧率
  const cap = S.quality === 'low' ? 1 : S.quality === 'medium' ? 1.2 : 1.5;
  const pr = Math.min(window.devicePixelRatio || 1, cap);
  renderer.setPixelRatio(pr);
  const smSz = S.quality === 'low' ? 1024 : S.quality === 'medium' ? 2048 : 4096;
  const sh = sky.sunLight.shadow;
  if (sh.mapSize.x !== smSz) {
    sh.mapSize.set(smSz, smSz);
    if (sh.map) { sh.map.dispose(); sh.map = null; }
  }
  renderer.setSize(window.innerWidth, window.innerHeight);
  post.setQuality(S.quality);
  post.setSize(window.innerWidth, window.innerHeight, pr);
  if (world) world.setQuality(S.quality);
  sky.setCloudSteps(S.quality);
  aircraft.applyAspect(window.innerWidth / window.innerHeight);
  orbitCam.aspect = window.innerWidth / window.innerHeight;
  orbitCam.updateProjectionMatrix();
}
window.addEventListener('resize', () => {
  applyQuality();
  if (flightMap.modalOpen) flightMap._fitModalCanvas();
  if (flightMap.arriveOpen) flightMap._sizeArMapCanvas();
});

/* ---------------- UI 构建与绑定 (在星球就绪后执行) ---------------- */
function buildSiteUI() {
  const grid = $('sceneGrid');
  grid.innerHTML = '';
  siteCards = [];
  planet.sites.forEach((site, i) => {
    const scDef = sceneById(site.biome);
    const card = document.createElement('button');
    card.className = 'site-card' + (i === 0 ? ' on' : '');
    card.dataset.site = site.id;
    card.innerHTML = `<div class="site-thumb">${sceneArt(scDef)}</div>
      <div class="site-meta">
        <div class="site-meta-top"><b>${site.name}</b><em>${site.code}</em></div>
        <div class="site-meta-sub"><span>${site.biomeShort}</span><span>${site.lat.toFixed(1)}°${site.lat >= 0 ? 'N' : 'S'} ${Math.abs(site.lon).toFixed(1)}°${site.lon >= 0 ? 'E' : 'W'}</span></div>
      </div>`;
    card.addEventListener('click', () => { selectSite(i, true, false); });
    card.addEventListener('dblclick', () => { selectSite(i, false); startFlight(); });
    grid.appendChild(card);
    siteCards.push(card);
  });
  $('sceneSelect').innerHTML = planet.sites.map(s => `<option value="${s.id}">${s.code} · ${s.name}</option>`).join('');
  buildGeoLabels();

  // 星球统计条
  const st = planet.stats;
  $('planetStats').innerHTML = [
    ['星球半径', `${st.radiusKm}<em>km</em>`],
    ['地表面积', `${st.surfaceAreaKm2.toLocaleString()}<em>km²</em>`],
    ['陆地占比', `${st.landPct.toFixed(1)}<em>%</em>`],
    ['海洋占比', `${st.oceanPct.toFixed(1)}<em>%</em>`],
    ['赤道周长', `${Math.round(st.circumferenceKm).toLocaleString()}<em>km</em>`],
    ['最高峰海拔', `${st.maxAltM.toLocaleString()}<em>m</em>`],
    ['生态圈', `${st.biomeCount}<em>大群系</em>`],
  ].map(([k, v]) => `<div class="ps-item"><span>${k}</span><b>${v}</b></div>`).join('');
}

/* ---------------- UI: 计划面板 ---------------- */
function updateSummary() {
  if (!S.site) return;
  $('sumScene').textContent = S.site.name.replace('机场', '');
  $('sumDur').textContent = S.durationSec > 0 ? fmtDuration(S.durationSec) : '不限时';
  $('sumDist').textContent = S.durationSec > 0 ? `${Math.round(S.durationSec * CRUISE_SPEED / 1000).toLocaleString()} km` : '无限';
  $('sumHour').textContent = fmtClock(S.startHour);
  $('pfHourNote').textContent = `当地太阳时 ${fmtClock(S.startHour)}`;
}
function setDuration(v) {
  S.durationSec = v;
  $('durChips').querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.dur === v));
  updateSummary();
  buildRibbon();
  savePrefs();
}

function syncHourPresets() {
  $('hourPresets').querySelectorAll('button').forEach(b =>
    b.classList.toggle('on', Math.abs(+b.dataset.hour - S.startHour) < 0.3));
}
function setStartHour(v) {
  S.startHour = wrap24(v);
  $('pfHourSlider').value = S.startHour;
  $('pfHourNote').textContent = `当地太阳时 ${fmtClock(S.startHour)}`;
  $('hourOut').textContent = fmtClock(S.startHour);
  if (S.site) S.solarH = wrap24(S.startHour - S.site.lon / 15);
  syncHourPresets();
  updateSummary();
  savePrefs();
}

function setDaySpeed(v) {
  S.daySpeed = v;
  for (const wrap of [$('dayChips'), $('pfDayChips')])
    wrap.querySelectorAll('button').forEach(b => b.classList.toggle('on', +b.dataset.day === v));
  $('dayNote').textContent = v === 1 ? '1× · 昼夜与现实同步' : `${v}× · 1 秒 ≈ ${v} 秒昼夜`;
  savePrefs();
}

function bindUI() {
  $('durChips').querySelectorAll('button').forEach(b => b.addEventListener('click', () => setDuration(+b.dataset.dur)));
  $('pfHourSlider').addEventListener('input', () => setStartHour(+$('pfHourSlider').value));
  $('hourPresets').querySelectorAll('button').forEach(b => b.addEventListener('click', () => setStartHour(+b.dataset.hour)));
  $('hourSlider').addEventListener('input', () => {
    // 飞行中小时滑块调整当前所在经度的地方太阳时
    const ll = dirToLatLon(S.n.x, S.n.y, S.n.z);
    S.solarH = wrap24(+$('hourSlider').value - ll.lon / 15);
    $('hourOut').textContent = fmtClock(+$('hourSlider').value % 24);
    savePrefs();
  });
  for (const wrap of [$('dayChips'), $('pfDayChips')])
    wrap.querySelectorAll('button').forEach(b => b.addEventListener('click', () => setDaySpeed(+b.dataset.day)));

  $('btnTakeoff').addEventListener('click', startFlight);
  $('btnSeed').addEventListener('click', () => {
    const s = 10000 + Math.floor(Math.random() * 89999);
    toast(`正在生成新种子 #${s} 的云澜星…`);
    setTimeout(() => { location.search = `?seed=${s}`; }, 250);
  });
  $('btnGoSite').addEventListener('click', () => {
    if (!S.site) return;
    selectSite(S.siteIndex, true, false);
  });
  $('btnGlobalView').addEventListener('click', () => {
    flyOrbitToDir(orb.n, ORB_HOME_ALT, 0.02, orb.heading, true);
    toast('已切换至全球视角 · 拖拽旋转星球');
  });
  $('btnZoomIn').addEventListener('click', () => { orb.targetAlt = clamp(orb.targetAlt * 0.52, ORB_MIN_ALT, ORB_MAX_ALT); });
  $('btnZoomOut').addEventListener('click', () => { orb.targetAlt = clamp(orb.targetAlt * 1.9, ORB_MIN_ALT, ORB_MAX_ALT); });
  $('btnCompass').addEventListener('click', () => { orb.targetHeading = 0; });

  sceneSelectInit();

  // 涂装
  const swWrap = $('liverySwatches');
  LIVERIES.forEach((l, i) => {
    const b = document.createElement('button');
    b.className = 'swatch' + (S.livery.id === l.id || i === 0 && !S.livery ? ' on' : '');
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

  function bindSlider(id, outId, fmt, apply) {
    const el = $(id);
    el.addEventListener('input', () => { apply(+el.value); $(outId).textContent = fmt(+el.value); savePrefs(); });
  }
  bindSlider('altSlider', 'altOut', v => `${v} m`, v => S.cruiseAlt = v);
  bindSlider('cloudSlider', 'cloudOut', v => `${v}%`, v => { S.cloudDensity = v / 100; if (world) world.setCloudDensity(S.cloudDensity); });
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
    const defs = { altSlider: 680, cloudSlider: Math.round(S.cloudDensity * 100), turbSlider: 10, pitchSlider: 11, fovSlider: 60, volSlider: 70 };
    for (const [id, v] of Object.entries(defs)) { $(id).value = v; $(id).dispatchEvent(new Event('input')); }
    setDaySpeed(10);
    toast('参数已重置');
  });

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
  $('btnPause').addEventListener('click', togglePause);
  window.__syncPauseBtn = syncPauseBtn;
  window.__syncSoundBtn = syncSoundBtn;

  $('btnReplan').addEventListener('click', enterPreflight);
  $('btnShot').addEventListener('click', screenshot);

  $('btnAgain').addEventListener('click', startFlight);
  $('btnContinue').addEventListener('click', () => {
    setDuration(0);
    S.mode = 'flying';
    S.camSwoop = 1;
    $('arrival').classList.add('hidden');
    $('keys').classList.remove('hidden');
    flightMap.continueFlight();
    globe.resetToPlane();
    syncPauseBtn();
    toast('已切换为不限时巡航 · 可随时在控制台飞往其它机场');
  });
  $('btnNewScene').addEventListener('click', enterPreflight);
  $('btnMap').addEventListener('click', () => {
    if (flightMap.isModalOpen()) flightMap.closeModal();
    else if (S.mode === 'flying' || S.mode === 'paused') flightMap.openModal();
    else toast('起飞后可查看实时航图');
  });
  syncSoundBtn();
}

function sceneSelectInit() {
  const sceneSel = $('sceneSelect');
  sceneSel.addEventListener('change', () => {
    if (!planet || (S.mode !== 'flying' && S.mode !== 'paused')) return;
    const idx = planet.sites.findIndex(s => s.id === sceneSel.value);
    if (idx < 0 || idx === S.siteIndex) return;
    teleportToSite(idx);
  });
}

// 飞行中直接飞往任一机场附近空域 (保留本次航程统计, 航图轨迹断开跨线)
function teleportToSite(idx) {
  if (!planet) return;
  const prevLast = flightMap.track.pts[flightMap.track.pts.length - 1];
  if (prevLast) prevLast.brk = true;
  const site = planet.sites[idx];
  S.siteIndex = idx; S.site = site;
  S.sc = planet.makeCompatScene(site);
  S.sceneId = site.id;
  placeAircraftAtSite(site);
  S.alt = Math.max(planet.heightAt(S.n.x, S.n.y, S.n.z) + 260, 560);
  S.speed = 72; S.pitchF = 0.06; S.throttle = 0.76;
  camYaw = S.heading; camPitch = -S.pitch * DEG;
  $('topScene').textContent = site.name;
  $('hudScene').textContent = `云澜星 · ${site.biomeShort}`;
  $('hudSceneEn').textContent = `${site.code} · AURELIA PLANET`;
  siteCards.forEach((c, i) => c.classList.toggle('on', i === idx));
  pinEls.forEach((p, i) => p.classList.toggle('on', i === idx));
  S.camSwoop = 1;
  world.resetForSite(S.n);
    if (world.prewarmForFlight) world.prewarmForFlight(S.n);
  flightMap.track.sample(S, true);
  toast(`已飞往 ${site.name} (${site.code}) 上空 · ${site.biomeShort}`);
}

function syncPauseBtn() { window.__syncPauseBtn?.(); }
function togglePause() {
  if (S.mode === 'flying') { S.mode = 'paused'; ambience.pause(); }
  else if (S.mode === 'paused') { S.mode = 'flying'; ambience.resume(); last = performance.now(); }
  syncPauseBtn();
}
function screenshot() {
  renderActive();
  const a = document.createElement('a');
  a.download = `tailwind-aurelia-${S.mode === 'preflight' ? 'orbit' : S.site?.code || 'flight'}-${Date.now()}.png`;
  a.href = renderer.domElement.toDataURL('image/png');
  a.click();
  toast('已保存当前画面');
}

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
  if (k === 'escape' && S.mode === 'preflight') {
    flyOrbitToDir(orb.n, ORB_HOME_ALT, 0.02, orb.heading, true);
    return;
  }
  if (k === 'a' || k === 'arrowleft') S.input.a = true;
  if (k === 'd' || k === 'arrowright') S.input.d = true;
  if (k === 'w' || k === 'arrowup') { S.input.w = true; e.preventDefault(); }
  if (k === 's' || k === 'arrowdown') { S.input.s = true; e.preventDefault(); }
  if (k === 'shift' || k === 'e') S.input.thrUp = true;
  if (k === 'q') S.input.thrDn = true;
  if (k === ' ') { e.preventDefault(); if (S.mode === 'flying' || S.mode === 'paused') togglePause(); }
  if (k === 'm') { ambience.setMuted(!ambience.muted); window.__syncSoundBtn?.(); savePrefs(); }
  if (k === 'h') setZen(!zen);
  if (k === 'f') toggleFull();
  // 轨道视角下方向键平移/旋转星球
  if (S.mode === 'preflight') {
    if (k === 'arrowleft') rotateDirAxis(orb.targetN, _camRightOrb(), -0.04);
    if (k === 'arrowright') rotateDirAxis(orb.targetN, _camRightOrb(), 0.04);
    if (k === 'arrowup') rotateDirAxis(orb.targetN, _camFwdOrb(), 0.04);
    if (k === 'arrowdown') rotateDirAxis(orb.targetN, _camFwdOrb(), -0.04);
    if (['arrowleft', 'arrowright', 'arrowup', 'arrowdown'].includes(k)) orb.autoSpin = false;
  }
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
const _axV = new THREE.Vector3();
function _camRightOrb() { return _axV.set(1, 0, 0).applyQuaternion(orbitCam.quaternion).normalize(); }
function _camFwdOrb() { return _axV.set(0, 1, 0).applyQuaternion(orbitCam.quaternion).normalize(); }

/* ---------------- 指针交互: 星球拖拽 / 缩放 / 双击飞往 & 飞行驾驶杆 ---------------- */
const drag = { on: false, x0: 0, y0: 0, dx: 0, dy: 0 };
const orbDrag = { on: false, x0: 0, y0: 0, moved: 0, lastT: 0 };
const _rAx = new THREE.Vector3(), _uAx = new THREE.Vector3(), _nAxis = new THREE.Vector3();

canvas.addEventListener('pointerdown', e => {
  if (e.button !== 0) return;
  if (S.mode === 'preflight') {
    orbDrag.on = true; orbDrag.x0 = e.clientX; orbDrag.y0 = e.clientY; orbDrag.moved = 0;
    orb.dragging = true; orb.autoSpin = false;
    try { canvas.setPointerCapture(e.pointerId); } catch {}
    document.body.classList.add('dragging');
    return;
  }
  if (S.mode !== 'flying') return;
  drag.on = true; drag.x0 = e.clientX; drag.y0 = e.clientY; drag.dx = 0; drag.dy = 0;
  try { canvas.setPointerCapture(e.pointerId); } catch {}
  document.body.classList.add('dragging');
});

canvas.addEventListener('pointermove', e => {
  if (orbDrag.on && S.mode === 'preflight') {
    const dx = e.clientX - orbDrag.x0, dy = e.clientY - orbDrag.y0;
    orbDrag.x0 = e.clientX; orbDrag.y0 = e.clientY;
    orbDrag.moved += Math.hypot(dx, dy);
    const Hpx = window.innerHeight;
    const globalW = clamp((orb.alt - 18000) / 140000, 0, 1);
    const groundRad = (2 * orb.alt * Math.tan(orbitCam.fov * 0.5 * DEG) / (Hpx * Math.max(0.35, Math.cos(orb.tilt)))) / R;
    const globalRad = 2.35 / Hpx;
    const radPerPx = lerp(groundRad, globalRad, globalW);

    // 屏幕右方向轴与世界 up 轴 (用于绕相机切平面轴旋转球面 targetN)
    _rAx.set(1, 0, 0).applyQuaternion(orbitCam.quaternion);
    _uAx.set(0, 1, 0).applyQuaternion(orbitCam.quaternion);
    // 内容随鼠标同向移动: 向右拖 dx>0 → 绕 Y 轴负向旋转; 向下拖 dy>0 → 绕 X 轴正向旋转
    rotateDirAxis(orb.targetN, _uAx, -dx * radPerPx);
    rotateDirAxis(orb.targetN, _rAx, -dy * radPerPx);
    void _nAxis;
    return;
  }
  if (drag.on) {
    drag.dx = e.clientX - drag.x0; drag.dy = e.clientY - drag.y0;
    return;
  }
  if (S.mode === 'preflight' && planet) hoverPlanetProbe(e.clientX, e.clientY);
});

const endPointer = () => {
  drag.on = false; drag.dx = 0; drag.dy = 0;
  orbDrag.on = false; orb.dragging = false;
  document.body.classList.remove('dragging');
};
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

canvas.addEventListener('wheel', e => {
  if (S.mode !== 'preflight') return;
  e.preventDefault();
  orb.autoSpin = false;
  const factor = Math.exp(clamp(e.deltaY, -240, 240) * 0.0014);
  orb.targetAlt = clamp(orb.targetAlt * factor, ORB_MIN_ALT, ORB_MAX_ALT);
}, { passive: false });

// 双击地表 → 球面求交并飞往该经纬
const raycaster = new THREE.Raycaster();
const _ndc = new THREE.Vector2(), _hit = new THREE.Vector3(), _hitDir = new THREE.Vector3();
function pickSpherePoint(clientX, clientY, outDir) {
  _ndc.set((clientX / window.innerWidth) * 2 - 1, -(clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(_ndc, orbitCam);
  const ro = raycaster.ray.origin, rd = raycaster.ray.direction;
  let rad = R;
  for (let iter = 0; iter < 3; iter++) {
    const b = ro.dot(rd), c = ro.lengthSq() - rad * rad;
    const disc = b * b - c;
    if (disc < 0) return false;
    const t = -b - Math.sqrt(disc);
    if (t < 0) return false;
    _hit.copy(rd).multiplyScalar(t).add(ro);
    outDir.copy(_hit).normalize();
    rad = R + Math.max(0, planet.heightAt(outDir.x, outDir.y, outDir.z));
  }
  return true;
}
canvas.addEventListener('dblclick', e => {
  if (S.mode !== 'preflight' || !planet) return;
  if (pickSpherePoint(e.clientX, e.clientY, _hitDir)) {
    const newAlt = Math.min(Math.max(orb.targetAlt * 0.32, 6000), 65000);
    flyOrbitToDir(_hitDir, newAlt, 0.92, orb.heading, false);
    toast('已飞往双击地表位置 · 继续滚轮可拉近查看地貌');
  }
});

let hoverTimer = 0;
function hoverPlanetProbe(x, y) {
  const now = performance.now();
  if (now - hoverTimer < 55) return;
  hoverTimer = now;
  if (orb.dragging) return;
  const el = $('pfHoverInfo');
  if (!el) return;
  if (pickSpherePoint(x, y, _hitDir)) {
    const ll = dirToLatLon(_hitDir.x, _hitDir.y, _hitDir.z);
    const h = planet.heightAt(_hitDir.x, _hitDir.y, _hitDir.z);
    const zone = planet.zoneLabelAt(_hitDir.x, _hitDir.y, _hitDir.z, h);
    el.textContent = `${fmtLatLon(ll.lat, ll.lon)} · ${zone} ${h >= 0 ? '海拔 ' + Math.round(h) + ' m' : '水深 ' + Math.round(-h) + ' m'}`;
  } else {
    el.textContent = '深空 · 云澜星 AURELIA';
  }
}

// 每帧同步轨道坐标比例尺/指北针
setInterval(() => {
  if (S.mode !== 'preflight' || !planet) return;
  const ll = dirToLatLon(orbitCam.position.x, orbitCam.position.y, orbitCam.position.z);
  const alt = orbitNadirAlt();
  $('pfCamCoord').textContent = fmtLatLon(ll.lat, ll.lon);
  $('pfCamAlt').textContent = alt > 10000 ? `${(alt / 1000).toFixed(1)} km` : `${Math.round(alt)} m`;
  $('geoCompassN').style.transform = `rotate(${(orb.heading / DEG).toFixed(1)}deg)`;
  // 比例尺: 100px 对应地表弧长
  const mPerPx = 2 * Math.max(alt, 400) * Math.tan(orbitCam.fov * 0.5 * DEG) / window.innerHeight;
  const targetM = mPerPx * 95;
  const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500];
  const mult = Math.pow(10, Math.floor(Math.log10(Math.max(1, targetM))));
  const nice = steps.find(s => s * mult >= targetM) || 1000;
  const px = clamp((nice * mult) / mPerPx, 30, 200);
  $('pfScaleBar').style.width = `${px.toFixed(0)}px`;
  $('pfScaleText').textContent = nice * mult >= 1000 ? `${(nice * mult / 1000).toFixed(nice * mult % 1000 ? 1 : 0)} km` : `${nice * mult} m`;
}, 120);

/* ---------------- 偏好 ---------------- */
const PREF_KEY = 'tailwind-aurelia-prefs-v1';
let saveT = null;
function savePrefs() {
  clearTimeout(saveT);
  saveT = setTimeout(() => {
    try {
      localStorage.setItem(PREF_KEY, JSON.stringify({
        alt: S.cruiseAlt, turb: S.turbulence, pitch: S.pitch, fov: S.fov,
        vol: ambience.volume, muted: ambience.muted, day: S.daySpeed, quality: S.quality,
        hud: S.hudOn, livery: S.livery.id, siteId: S.site?.id, dur: S.durationSec,
        hour: S.startHour, planetSeed: planet?.seed,
      }));
    } catch (e) { /* storage unavailable */ }
  }, 400);
}
function setSlider(id, outId, fmt, v) { $(id).value = v; $(outId).textContent = fmt(v); }
function loadPrefs() {
  let p = null;
  try { p = JSON.parse(localStorage.getItem(PREF_KEY) || 'null'); } catch (e) { return; }
  if (!p) return;
  S.cruiseAlt = clamp(p.alt ?? 680, 260, 12000);
  S.turbulence = clamp(p.turb ?? 0.10, 0, 1);
  S.pitch = clamp(p.pitch ?? 11, 5, 30);
  S.fov = clamp(p.fov ?? 60, 50, 85);
  S.daySpeed = [1, 10, 30, 120].includes(p.day) ? p.day : 10;
  S.quality = ['low', 'medium', 'high'].includes(p.quality) ? p.quality : 'high';
  S.hudOn = p.hud !== false;
  S.durationSec = [0, 900, 1800, 3600, 7200].includes(p.dur) ? p.dur : 1800;
  S.startHour = clamp(p.hour ?? 10.5, 0, 24);
  if (planet && p.siteId) {
    const idx = planet.sites.findIndex(s => s.id === p.siteId);
    if (idx >= 0) S.siteIndex = idx;
  }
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
  $('hourSlider').value = S.startHour;
  $('hourOut').textContent = fmtClock(S.startHour);
  $('qualitySelect').value = S.quality;
  $('hudToggle').checked = S.hudOn;
  setDaySpeed(S.daySpeed);
  setDuration(S.durationSec);
  $('pfHourSlider').value = S.startHour;
  syncHourPresets();
  document.querySelectorAll('#liverySwatches .swatch').forEach((s, i) => s.classList.toggle('on', LIVERIES[i] === S.livery));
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

/* ---------------- toast ---------------- */
let toastTimer = null;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

setInterval(() => {
  const d = new Date();
  const hh = d.getHours().toString().padStart(2, '0'), mm = d.getMinutes().toString().padStart(2, '0');
  if ($('pfLive')) $('pfLive').textContent = `本地 ${hh}:${mm}`;
}, 1000);

/* ---------------- boot: 构建星球地理 → 贴图 → 渲染器 ---------------- */
const bootBar = document.querySelector('#boot .boot-bar i');
const bootNote = document.querySelector('#boot .boot-note');
if (bootBar) { bootBar.style.animation = 'none'; bootBar.style.width = '4%'; }

window.__bootT0 = performance.now();
const bootYield = () => new Promise(r => { const mc = new MessageChannel(); mc.port1.onmessage = () => { mc.port1.close(); r(); }; mc.port2.postMessage(0); });
planet = new MiniPlanet(planetSeed);
window.__bootPlanetMs = Math.round(performance.now() - window.__bootT0);
// 先让首帧 boot 绘制出来, 再异步分片生成贴图
await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));
await planet.buildSurfaceData((p, note) => {
  if (bootBar) bootBar.style.width = `${Math.round(4 + p * 88)}%`;
  if (bootNote) bootNote.textContent = note;
});

window.__bootSurfaceMs = Math.round(performance.now() - window.__bootT0 - (window.__bootPlanetMs || 0));
if (bootNote) bootNote.textContent = '正在装配大气、海水与生态圈渲染器…';
await bootYield();

{
  const _tw0 = performance.now();
  world = new PlanetWorld(scene, renderer, planet);
  window.__bootWorldCtorMs = Math.round(performance.now() - _tw0);
}
{
  const _tc = performance.now();
  world.initGlobalMeshes();
  window.__bootWorldInitMs = Math.round(performance.now() - _tc);
}
S.planet = planet;

loadPrefs();
aircraft.setLivery(S.livery);
aircraft.setView(S.pitch, S.fov, window.innerWidth / window.innerHeight);
flightMap.setPlanetMode(planet, planet.sites);
buildSiteUI();
bindUI();
applyQuality();
selectSite(S.siteIndex, false);
S.solarH = wrap24(S.startHour - S.site.lon / 15);
syncControls();
syncSoundSafe();
buildRibbon();

function syncSoundSafe() { window.__syncSoundBtn?.(); }

// 初始星球镜头: 大洲与海岸线兼具的方位, 缓慢自转
const startDir = latLonToDir(22, -18, {});
orb.n.copy(startDir); orb.targetN.copy(startDir);
orb.alt = orb.targetAlt = ORB_HOME_ALT;
orb.tilt = orb.targetTilt = 0.03;
orb.heading = orb.targetHeading = 0.12;
orb.autoSpin = true;
updateOrbit(0.016);

if (bootNote) bootNote.textContent = '正在编译大气、地形与林海着色器…';
bootBar && (bootBar.style.width = '96%');
await bootYield();
{ const _ts0 = performance.now(); try {
  updateOrbit(0.016);
  // 预热编译地形与树冠材质 (轨道视角下 pTerrainGroup / inst 不可见会被 traverseVisible 跳过, 导致起飞后首帧才同步链接着色器卡帧)
  const pv = world.pTerrainGroup.visible; world.pTerrainGroup.visible = true;
  const sv = []; for (const k of Object.keys(world.inst)) { const m = world.inst[k]; sv.push([m, m.visible]); m.visible = true; }
  renderer.compile(scene, orbitCam); renderer.compile(scene, aircraft.camera);
  world.pTerrainGroup.visible = pv; for (const [m, v] of sv) m.visible = v;
} catch (e) {} window.__bootCompileMs = Math.round(performance.now() - _ts0); }

window.__tw = {
  S, renderer, scene, aircraft, get world() { return world; }, sky, ambience, post, orbitCam,
  planet, orbit: orb, flightMap, map: flightMap, globe,
  stepSim, tick, startFlight, enterPreflight, arrive, togglePause, screenshot, loadScene, setZen,
  selectSite, teleportToSite, setStartHour,
  setManual(m) { manualFrameMode = !!m; last = performance.now(); },
  setOrbit(latDeg, lonDeg, alt, tiltDeg = 0, headingDeg = 0, instant = true) {
    latLonToDir(latDeg, lonDeg, _tN);
    flyOrbitToDir(_tN, alt, tiltDeg * DEG, headingDeg * DEG, false);
    if (instant) { orb.n.copy(orb.targetN); orb.alt = orb.targetAlt; orb.tilt = orb.targetTilt; orb.heading = orb.targetHeading; }
    updateOrbit(0.016);
  },
  flyToLatLon(latDeg, lonDeg, alt = 900, headingDeg = 0) {
    const d = latLonToDir(latDeg, lonDeg, {});
    S.n.set(d.x, d.y, d.z).normalize();
    S.alt = alt; S.heading = headingDeg * DEG; S.bank = 0; S.pitchF = 0.05; S.speed = CRUISE_SPEED;
    const ll = dirToLatLon(S.n.x, S.n.y, S.n.z);
    S.planetLat = ll.lat; S.planetLon = ll.lon;
    S.camSwoop = 1;
    camYaw = S.heading; camPitch = -S.pitch * DEG;
    world.resetForSite(S.n);
    if (world.prewarmForFlight) world.prewarmForFlight(S.n);
  },
};

// 初始处于轨道视角, 无需为远处轨道点同步预建高模瓦片; 起飞时由 prewarmForFlight 精准预热目标机场周边

requestAnimationFrame(frame);
