// 山海界 · 胜景名录 (M40 发现系统数据)
// 把 5 处自然奇观 + 6 处山海经人文胜地汇成一张"可发现"的胜景图鉴;
// 每处给：方位、发现半径、山海经风格题记 (lore)、以及"前往"时的观景机位。
const DEG = Math.PI / 180;

function dir(lat, lon) {
  const la = lat * DEG, lo = lon * DEG, c = Math.cos(la);
  return { x: c * Math.sin(lo), y: Math.sin(la), z: c * Math.cos(lo) };
}

const WONDER_SPOTS = {
  beiming_spires: {
    kind: '自然奇观', title: '北冥峰林',
    lore: '北冥之滨，千峰如戟拔地而起，云生足下。传说鲲鹏化于此，去以六月息者也。',
    view: { brg: 232, distK: 15, agl: 430 },
  },
  yanyuan_caldera: {
    kind: '自然奇观', title: '炎渊彩池',
    lore: '地火潜行之处，泉眼如眸，色分五彩。渊水不冰不涸，晨昏之间蒸汽如纱。',
    view: { brg: 255, distK: 7, agl: 380 },
  },
  bujiang_canyon: {
    kind: '自然奇观', title: '不姜大峡谷',
    lore: '不姜之山，赤壁千仞，层理如书。谷底长河一日之内光色三变，行者忘归。',
    view: { brg: 218, distK: 17, agl: 900 },
  },
  danxue_salt: {
    kind: '自然奇观', title: '丹穴盐镜',
    lore: '丹穴之山，其上多金玉。盐湖平如天镜，倒映流云，行其上者如履虚空。',
    view: { brg: 240, distK: 7, agl: 320 },
  },
  haoxue_peaks: {
    kind: '自然奇观', title: '皓雪群峰',
    lore: '其峰如剑，其雪如月。风起时雪霰横飞，日光下群山如银浪翻涌。',
    view: { brg: 225, distK: 18, agl: 1100 },
  },
};

const PLACE_SPOTS = {
  palace_kunlun: { kind: '上古遗迹', title: '昆仑宫', lore: '帝之下都，方八百里，高万仞。宫阙依山而筑，云气缭绕其上。', view: { brg: 210, distK: 9, agl: 620 } },
  city_haijing: { kind: '城邦', title: '海京', lore: '海内九州之首府，临河水与大泽，舟车辐辏，灯火彻夜不熄。', view: { brg: 200, distK: 14, agl: 620 } },
  city_qingqiu: { kind: '城邦', title: '青丘城', lore: '青丘之国，其阳多玉，其阴多青雘。有兽焉，其状如狐而九尾。', view: { brg: 220, distK: 10, agl: 560 } },
  landmark_fusang: { kind: '神木', title: '扶桑神木', lore: '汤谷之上有扶桑，十日所浴；九日居下枝，一日居上枝。', view: { brg: 205, distK: 7, agl: 480 } },
  landmark_zhongshan: { kind: '上古遗迹', title: '烛龙之台', lore: '钟山之神，名曰烛阴。视为昼，瞑为夜，吹为冬，呼为夏。', view: { brg: 215, distK: 9, agl: 520 } },
  landmark_riyue: { kind: '上古遗迹', title: '日月之门', lore: '大荒之西有日月山，天枢所在。日月所入，天门所启。', view: { brg: 230, distK: 9, agl: 520 } },
};

// 额外遴选的自然眺望点 (纯自然, 让探索不止围绕奇观)
const EXTRA = [
  { id: 'sp_penglai', kind: '海岛胜景', title: '蓬莱仙境', lat: 22.62, lon: 73.62, r: 14, lore: '蓬莱之山在海中，雾起时若浮若沉，羽人往来其上。', view: { brg: 250, distK: 12, agl: 420 } },
  { id: 'sp_xiwang', kind: '荒原胜景', title: '西荒大泽', lat: 31.2, lon: -128.5, r: 18, lore: '西荒多流沙与大泽，落日熔金时，天地一线，唯见孤烟直上。', view: { brg: 270, distK: 16, agl: 520 } },
  { id: 'sp_beiyuan', kind: '极地胜景', title: '北荒雪原', lat: 71.5, lon: 30, r: 26, lore: '大荒之中有山，名曰不咸；其北有雪原万里，极夜之时极光垂野。', view: { brg: 190, distK: 22, agl: 620 } },
];

export function buildSpots(world, cfg) {
  const out = [];
  const push = (id, o, lat, lon, r) => {
    const d = dir(lat, lon);
    out.push({ id, kind: o.kind, name: o.title, lore: o.lore, view: o.view, lat, lon, x: d.x, y: d.y, z: d.z, r });
  };
  for (const w of world.wonders || []) {
    const m = WONDER_SPOTS[w.id];
    if (!m) continue;
    const lat = Math.asin(Math.max(-1, Math.min(1, w.cy))) * 180 / Math.PI;
    const lon = Math.atan2(w.cx, w.cz) * 180 / Math.PI;
    const rk = w.r != null ? w.r : (w.width ? w.width * 1.7 : 2.5);
    push('w:' + w.id, m, lat, lon, Math.max(6, rk * 2.4 + 2));
  }
  for (const p of cfg.places || []) {
    const m = PLACE_SPOTS[p.id];
    if (!m) continue;
    push('p:' + p.id, m, p.lat, p.lon, Math.max(5, (p.radiusKm || 4) + 3));
  }
  for (const e of EXTRA) push(e.id, e, e.lat, e.lon, e.r);
  return out;
}

// 方位 / 距离工具 (基于单位方向向量)
export function bearingTo(dirCur, x, y, z) {
  // 当地北向 N = Y - d*(d·Y), 东向 E = N × d
  let nx = -dirCur.x * dirCur.y, ny = 1 - dirCur.y * dirCur.y, nz = -dirCur.z * dirCur.y;
  const nl = Math.hypot(nx, ny, nz);
  if (nl < 1e-9) { nx = 0; ny = 0; nz = -1; } else { nx /= nl; ny /= nl; nz /= nl; }
  const ex = ny * dirCur.z - nz * dirCur.y, ey = nz * dirCur.x - nx * dirCur.z, ez = nx * dirCur.y - ny * dirCur.x;
  const cn = x * nx + y * ny + z * nz, ce = x * ex + y * ey + z * ez;
  return Math.atan2(ce, cn) * 180 / Math.PI;
}
export function distKmTo(dirCur, x, y, z, Rkm) {
  const d = Math.max(-1, Math.min(1, dirCur.x * x + dirCur.y * y + dirCur.z * z));
  return Math.acos(d) * Rkm;
}
export function compassWord(brg) {
  const w = ['北', '东北', '东', '东南', '南', '西南', '西', '西北'];
  return w[((Math.round(brg / 45) % 8) + 8) % 8];
}
