// 塞斯纳 172S 级轻型高单翼飞机: 气动/推进参数与升阻计算 (M3)
// 参考数据 (C172S, MTOW):
//   最大起飞重量 1157 kg · 翼面积 16.2 m² · 翼展 11.0 m · 发动机 180 hp (134 kW)
//   Vs1(襟翼0) 48 KIAS · Vso(襟翼30) 40 KIAS · Vy 74 KIAS · Vg 68 KIAS · Vfe 110/85 KIAS · Vne 163 KIAS
//   巡航 122 KTAS @ 75% 功率 · 海平面爬升率 ~730 fpm · 起飞滑跑 ~290 m · 着陆滑跑 ~165 m
// 这里只放纯函数 (无 three / DOM 依赖), 状态积分在 m1.js 的 stepSim 里完成。

export const C172 = {
  m: 1100,            // kg (带油与两名乘员)
  S: 16.2,            // 翼面积 m²
  b: 11.0,            // 翼展 m
  AR: 7.32,           // 展弦比 b²/S
  e: 0.78,            // 奥斯瓦尔德效率
  power: 134000,      // W (180 hp)
  eta: 0.78,          // 螺旋桨推进效率
  tStatic: 2350,      // N 静推力 (满油门静止)
  cl0: 0.25,          // 零迎角升力系数
  cla: 4.9,           // 升力线斜率 /rad (含平尾)
  cd0: 0.028,         // 零升阻力系数 (固定起落架/撑杆/铆钉)
  // 襟翼档位: 0 / 10° / 20° / 30°
  flapDeg: [0, 10, 20, 30],
  flapCl: [0, 0.27, 0.48, 0.66],
  flapCd: [0, 0.014, 0.032, 0.055],
  alphaStall: [0.265, 0.240, 0.215, 0.190], // rad (≈15.2° / 13.8° / 12.3° / 10.9°)
  clMax: [1.42, 1.62, 1.82, 1.98],
  vfe: [200, 56.6, 48.8, 43.7],             // m/s TAS 襟翼速度上限 (110 kt / 95 kt / 85 kt)
  vne: 83.9,          // 163 KIAS ≈ 83.9 m/s
  vno: 66.4,          // 129 KIAS
  g: 9.81,
  muRoll: 0.032,      // 滚动摩擦
  muBrake: 0.34,      // 刹车摩擦
};

// ISA 对流层密度 (kg/m³); >11 km 按等温层指数衰减
export function airDensity(alt) {
  const h = Math.max(0, alt);
  if (h <= 11000) {
    const T = 288.15 - 0.0065 * h;
    return 1.225 * Math.pow(T / 288.15, 4.256);
  }
  return 0.3639 * Math.exp(-(h - 11000) / 6340);
}

// 升力/阻力: alpha 为迎角 (rad), flaps 为襟翼档位 0..3, V 真空速 m/s, rho 密度
// out: { cl, cd, L, D, stalled }  stalled: 0 正常 / 0.4 临界 (α 超失速迎角) / 1 失速
export function liftDrag(alpha, flaps, V, rho, out) {
  const f = flaps | 0;
  const st = C172.alphaStall[f], clMax = C172.clMax[f];
  let cl = C172.cl0 + C172.flapCl[f] + C172.cla * alpha;
  let stalled = 0, postDrag = 0;
  if (cl > clMax) cl = clMax;
  if (alpha > st) {
    const k = Math.min(1, (alpha - st) / 0.16);
    const drop = k * k * (3 - 2 * k); // 失速后升力系数骤降 (到 ~50%), 阻力大增
    cl = clMax * (1 - 0.52 * drop);
    postDrag = 0.13 * drop;
    stalled = drop > 0.15 ? 1 : 0.4;
  }
  let cd = C172.cd0 + C172.flapCd[f] + (cl * cl) / (Math.PI * C172.e * C172.AR) + postDrag;
  if (V > C172.vne) cd += (V - C172.vne) * 0.002; // 超速抖振附加阻力
  const q = 0.5 * rho * V * V * C172.S;
  out.cl = cl; out.cd = cd; out.L = q * cl; out.D = q * cd; out.stalled = stalled;
  return out;
}

// 可用推力: 功率限制 (低空高速) 与静推力上限 (静止/低速) 取小; 随空气密度衰减
export function thrustAt(throttle, V, rho) {
  const th = Math.max(0, throttle);
  if (th <= 0) return 0;
  const sig = rho / 1.225;
  const tStatic = C172.tStatic * th * Math.pow(sig, 0.7);
  const tPow = (C172.eta * C172.power * th * Math.pow(sig, 0.9)) / Math.max(V, 11);
  return Math.min(tStatic, tPow);
}

// 1g 失速速度 (m/s TAS)
export function stallSpeed(flaps, rho) {
  const f = flaps | 0;
  return Math.sqrt((2 * C172.m * C172.g) / (rho * C172.S * C172.clMax[f]));
}
