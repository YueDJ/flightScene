// 山海界 · 程序化环境音 (M17): 无外部音频文件, 全部 WebAudio 合成
//   · 引擎: 四冲程四缸点火基频 + 二/三次谐波 (微失谐拍频) + 排气带通噪声, 低通随转速开合
//   · 螺旋桨: 双叶通过频率的柔和振幅颤动 + 低频气流"扑扑"声
//   · 风噪: 低频机身气流 + 高频空速嘶声双层, 随空速与迎角变化
//   · 滑跑: 起落架/轮胎低频隆隆与跑道摩擦沙沙声 (仅接地且有地速)
//   · 失速告警: 间歇 1.15 kHz 提示音 (S.stall >= 0.4)
//   · 氛围铺底: 极轻的 D 大调加九缓慢和弦 + 卷积混响 (放松氛围)
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.started = false;
    this.muted = false;
    this.vol = 0.55;
    this._last = 0;
    this._beepPhase = 0;
    // M40: 生成式氛围配乐 (主题和弦演进 + 钢片琴点音) 与发现钟磬声
    this.musicOn = true;
    this._chordI = -1; this._nextChord = 0; this._nextPluck = 0;
  }

  _noiseBuf(ctx, sec = 2) {
    const len = Math.floor(ctx.sampleRate * sec);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      // 轻微粉噪滤波
      b0 = 0.99765 * b0 + w * 0.0990460; b1 = 0.96300 * b1 + w * 0.2965164; b2 = 0.57000 * b2 + w * 1.0526913;
      d[i] = (b0 + b1 + b2 + w * 0.1848) * 0.22;
    }
    return buf;
  }

  _impulse(ctx, sec = 3.2, decay = 2.6) {
    const len = Math.floor(ctx.sampleRate * sec);
    const buf = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay);
    }
    return buf;
  }

  start() {
    if (this.started) { try { this.ctx.resume(); } catch (_) { /* */ } return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    let ctx;
    try { ctx = new AC(); } catch (_) { return; }
    this.ctx = ctx; this.started = true;
    const master = this.master = ctx.createGain();
    master.gain.value = this.muted ? 0 : this.vol;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16; comp.ratio.value = 4; comp.attack.value = 0.008; comp.release.value = 0.25;
    master.connect(comp); comp.connect(ctx.destination);

    // 混响 (仅氛围铺底与乐音接入)
    const verb = ctx.createConvolver(); verb.buffer = this._impulse(ctx, 4.2, 2.6);
    const verbGain = ctx.createGain(); verbGain.gain.value = 0.62;
    verb.connect(verbGain); verbGain.connect(master);
    this.verb = verb;
    // M40 乐音总线 (钢片琴/拨弦 → 混响 + 主输出)
    const musicBus = this.musicBus = ctx.createGain(); musicBus.gain.value = 0.85;
    musicBus.connect(master); musicBus.connect(verb);

    // —— 引擎主体 ——
    const engLP = ctx.createBiquadFilter(); engLP.type = 'lowpass'; engLP.frequency.value = 260; engLP.Q.value = 0.7;
    const engGain = this.engGain = ctx.createGain(); engGain.gain.value = 0;
    this.engLP = engLP;
    // 点火基频 (锯齿) + 二次谐波 (三角) + 微失谐三次谐波 (锯齿) + 低八度排气脉冲 (正弦)
    this.engOsc1 = ctx.createOscillator(); this.engOsc1.type = 'sawtooth'; this.engOsc1.frequency.value = 46;
    this.engOsc2 = ctx.createOscillator(); this.engOsc2.type = 'triangle'; this.engOsc2.frequency.value = 92;
    this.engOsc3 = ctx.createOscillator(); this.engOsc3.type = 'sawtooth'; this.engOsc3.frequency.value = 138.6;
    this.engOsc4 = ctx.createOscillator(); this.engOsc4.type = 'sine'; this.engOsc4.frequency.value = 23;
    const e2g = ctx.createGain(); e2g.gain.value = 0.45;
    const e3g = ctx.createGain(); e3g.gain.value = 0.16;
    const e4g = ctx.createGain(); e4g.gain.value = 0.38;
    this.engOsc1.connect(engLP);
    this.engOsc2.connect(e2g); e2g.connect(engLP);
    this.engOsc3.connect(e3g); e3g.connect(engLP);
    this.engOsc4.connect(e4g); e4g.connect(engLP);
    const engNoise = ctx.createBufferSource(); engNoise.buffer = this._noiseBuf(ctx, 2); engNoise.loop = true;
    const engBP = ctx.createBiquadFilter(); engBP.type = 'bandpass'; engBP.frequency.value = 140; engBP.Q.value = 0.8;
    const engNG = ctx.createGain(); engNG.gain.value = 0.32;
    engNoise.connect(engBP); engBP.connect(engNG); engNG.connect(engLP);
    engLP.connect(engGain); engGain.connect(master);

    // 螺旋桨低频气流扑动 (独立噪声通道 + 通过频率调幅)
    const propSrc = ctx.createBufferSource(); propSrc.buffer = this._noiseBuf(ctx, 2.5); propSrc.loop = true;
    const propBP = this.propBP = ctx.createBiquadFilter(); propBP.type = 'bandpass'; propBP.frequency.value = 95; propBP.Q.value = 0.9;
    const propGain = this.propGain = ctx.createGain(); propGain.gain.value = 0;
    propSrc.connect(propBP); propBP.connect(propGain); propGain.connect(master);

    // 螺旋桨颤动 (LFO 调幅) — 保留 engGain.gain 上的轻调制 + propGain 上的主调制
    const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = 22;
    const lfoG = ctx.createGain(); lfoG.gain.value = 0.03;
    const lfoP = ctx.createGain(); lfoP.gain.value = 0;
    lfo.connect(lfoG); lfoG.connect(engGain.gain);
    lfo.connect(lfoP); lfoP.connect(propGain.gain);
    this.lfo = lfo; this.lfoG = lfoG; this.lfoP = lfoP;

    // —— 风噪 (低沉机身气流 + 高频空速嘶声) ——
    const windSrc = ctx.createBufferSource(); windSrc.buffer = this._noiseBuf(ctx, 3); windSrc.loop = true;
    const windBP = this.windBP = ctx.createBiquadFilter(); windBP.type = 'bandpass'; windBP.frequency.value = 420; windBP.Q.value = 0.55;
    const windGain = this.windGain = ctx.createGain(); windGain.gain.value = 0;
    windSrc.connect(windBP); windBP.connect(windGain); windGain.connect(master);
    const hissBP = this.hissBP = ctx.createBiquadFilter(); hissBP.type = 'highpass'; hissBP.frequency.value = 1600;
    const hissGain = this.hissGain = ctx.createGain(); hissGain.gain.value = 0;
    windSrc.connect(hissBP); hissBP.connect(hissGain); hissGain.connect(master);

    // —— 地面滑跑 (起落架隆隆 + 轮胎摩擦) ——
    const rollSrc = ctx.createBufferSource(); rollSrc.buffer = this._noiseBuf(ctx, 3.5); rollSrc.loop = true;
    const rollLP = this.rollLP = ctx.createBiquadFilter(); rollLP.type = 'lowpass'; rollLP.frequency.value = 140; rollLP.Q.value = 0.7;
    const rollGain = this.rollGain = ctx.createGain(); rollGain.gain.value = 0;
    rollSrc.connect(rollLP); rollLP.connect(rollGain); rollGain.connect(master);

    // —— 失速告警 ——
    const stallOsc = this.stallOsc = ctx.createOscillator(); stallOsc.type = 'square'; stallOsc.frequency.value = 1150;
    const stallBP = ctx.createBiquadFilter(); stallBP.type = 'bandpass'; stallBP.frequency.value = 1150; stallBP.Q.value = 3;
    const stallGain = this.stallGain = ctx.createGain(); stallGain.gain.value = 0;
    stallOsc.connect(stallBP); stallBP.connect(stallGain); stallGain.connect(master);

    // —— 氛围铺底 (D 大调加九: D3 A3 D4 E4 F#4, 缓慢拍频) ——
    const padLP = ctx.createBiquadFilter(); padLP.type = 'lowpass'; padLP.frequency.value = 780; padLP.Q.value = 0.4;
    const padGain = this.padGain = ctx.createGain(); padGain.gain.value = 0;
    padLP.connect(padGain); padGain.connect(master); padGain.connect(verb);
    this.padOscs = [];
    const notes = [[146.83, 0.55], [220.0, 0.42], [293.66, 0.36], [329.63, 0.24], [369.99, 0.22], [110.0, 0.30]];
    for (let i = 0; i < notes.length; i++) {
      const [f, a] = notes[i];
      const o = ctx.createOscillator(); o.type = i % 2 ? 'sine' : 'triangle'; o.frequency.value = f;
      const og = ctx.createGain(); og.gain.value = a;
      const sl = ctx.createOscillator(); sl.type = 'sine'; sl.frequency.value = 0.035 + i * 0.013;
      const slg = ctx.createGain(); slg.gain.value = a * 0.5;
      sl.connect(slg); slg.connect(og.gain);
      o.connect(og); og.connect(padLP);
      o.start(); sl.start();
      this.padOscs.push(o);
    }
    this.engOsc1.start(); this.engOsc2.start(); this.engOsc3.start(); this.engOsc4.start();
    lfo.start(); engNoise.start(); propSrc.start(); windSrc.start(); rollSrc.start(); stallOsc.start();
  }

  setMuted(m) {
    this.muted = !!m;
    if (this.ctx && this.master) this.master.gain.setTargetAtTime(this.muted ? 0 : this.vol, this.ctx.currentTime, 0.05);
  }
  toggleMute() { this.setMuted(!this.muted); return this.muted; }

  // st: { mode, throttle, rpm, speed, ias, alt, onGround, stall, flaps, vs }
  update(dt, st) {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    const now = ctx.currentTime;
    if (now - this._last < 0.05) return;
    const dtU = Math.max(0.01, now - this._last);
    this._last = now;
    const fly = st.mode === 'fly';
    const rpm = Math.max(0.1, Math.min(1.15, st.rpm || 0.2));
    const f = 40 + rpm * 72;
    this.engOsc1.frequency.setTargetAtTime(f, now, 0.08);
    this.engOsc2.frequency.setTargetAtTime(f * 2.01, now, 0.08);
    this.engOsc3.frequency.setTargetAtTime(f * 3.015, now, 0.08);
    this.engOsc4.frequency.setTargetAtTime(f * 0.5, now, 0.08);
    // 双叶螺旋桨通过频率 ≈ 2 × 转速 (55..110 rev/s → 110..220 Hz), 柔和调幅
    this.lfo.frequency.setTargetAtTime(14 + rpm * 26, now, 0.10);
    this.engLP.frequency.setTargetAtTime(180 + rpm * 780, now, 0.10);
    this.propBP.frequency.setTargetAtTime(70 + rpm * 90, now, 0.10);
    const eg = fly ? (0.032 + st.throttle * 0.13) : 0;
    this.engGain.gain.setTargetAtTime(eg, now, 0.12);
    this.lfoG.gain.setTargetAtTime(fly ? 0.014 + st.throttle * 0.022 : 0, now, 0.12);
    const pg = fly ? (0.018 + st.throttle * 0.055) : 0;
    this.propGain.gain.setTargetAtTime(pg, now, 0.12);
    this.lfoP.gain.setTargetAtTime(fly ? pg * 0.45 : 0, now, 0.12);
    // 风噪: 空速越大越响, 高空略强; 迎角/失速抖振给一层低频脉动
    const sp = fly ? Math.max(0, st.speed || 0) : 0;
    const wg = fly ? Math.min(0.20, sp * 0.0016 + (st.onGround ? 0 : 0.010)) : 0;
    this.windGain.gain.setTargetAtTime(wg, now, 0.25);
    this.windBP.frequency.setTargetAtTime(280 + sp * 13, now, 0.25);
    this.hissGain.gain.setTargetAtTime(fly ? Math.min(0.055, Math.max(0, sp - 25) * 0.00038) : 0, now, 0.25);
    // 地面滑跑: 地速 2..35 m/s 之间有明显隆隆声, 离地后平滑淡出
    const rg = (fly && st.onGround) ? Math.min(0.12, sp * 0.0042) : 0;
    this.rollGain.gain.setTargetAtTime(rg, now, 0.18);
    this.rollLP.frequency.setTargetAtTime(100 + sp * 6, now, 0.18);
    // 失速告警: 间歇蜂鸣 (0.42 s 周期, 响 0.16 s)
    this._beepPhase = (this._beepPhase + dtU) % 0.42;
    const stallOn = fly && (st.stall || 0) >= 0.4 && this._beepPhase < 0.16;
    this.stallGain.gain.setTargetAtTime(stallOn ? 0.018 : 0, now, 0.015);
    // 氛围铺底: 轨道视角更明显, 飞行时压低让引擎/风声主导
    this.padGain.gain.setTargetAtTime(fly ? 0.032 : 0.085, now, 0.8);
    // M40 生成式配乐: 缓慢和弦进行 (每 13 s 换和弦, 各声部 2.6 s 滑音) + 稀疏钢片琴点音 (五声音阶, 带声像与长混响)
    if (this.musicOn && this.musicBus) {
      if (now >= this._nextChord) {
        this._chordI = (this._chordI + 1) % CHORDS.length;
        this._nextChord = now + 13.0;
        const ch = CHORDS[this._chordI];
        for (let i = 0; i < this.padOscs.length; i++) this.padOscs[i].frequency.setTargetAtTime(ch[i], now, 2.6);
      }
      if (now >= this._nextPluck) {
        this._nextPluck = now + 1.4 + Math.random() * 2.8;
        if (Math.random() < 0.76) {
          const f = PENTA[(Math.random() * PENTA.length) | 0] * (Math.random() < 0.22 ? 2 : 1);
          this._bell(f, now + 0.02, 0.016 + Math.random() * 0.012, Math.random() * 1.4 - 0.7, 2.8);
        }
      }
    }
  }

  // 钢片琴/钟磬单音: 正弦基频 + 2/3 次泛音, 指数衰减, 可选声像 (pan -1..1)
  _bell(freq, t0, gain, pan = 0, decay = 2.6) {
    const ctx = this.ctx; if (!ctx || !this.musicBus) return;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + 0.012);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + decay);
    const parts = [[1, 1.0, 'sine'], [2.004, 0.26, 'sine'], [3.012, 0.09, 'triangle']];
    for (const [mul, amp, type] of parts) {
      const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq * mul;
      const g = ctx.createGain(); g.gain.value = amp;
      o.connect(g); g.connect(env);
      o.start(t0); o.stop(t0 + decay + 0.05);
    }
    if (ctx.createStereoPanner) { const p = ctx.createStereoPanner(); p.pan.value = pan; env.connect(p); p.connect(this.musicBus); }
    else env.connect(this.musicBus);
  }

  // 发现胜景: 上行钟磬琶音 (D–A–D–F#–A)
  chime() {
    if (!this.ctx || this.ctx.state !== 'running' || !this.musicBus) return;
    const t = this.ctx.currentTime + 0.04;
    const notes = [587.33, 880.0, 1174.66, 1479.98, 1760.0];
    for (let i = 0; i < notes.length; i++) this._bell(notes[i], t + i * 0.105, 0.05 - i * 0.006, (i - 2) * 0.28, 3.6);
  }
  // 柔和提示音 (界面/航线开始)
  cue(up = true) {
    if (!this.ctx || this.ctx.state !== 'running' || !this.musicBus) return;
    const t = this.ctx.currentTime + 0.03;
    const ns = up ? [440.0, 659.26] : [659.26, 440.0];
    for (let i = 0; i < ns.length; i++) this._bell(ns[i], t + i * 0.12, 0.03, 0, 2.2);
  }
}

// D 大调氛围和弦进行 (6 声部, 低→高, 与 pad 振荡器逐一对应)
const CHORDS = [
  [73.42, 110.0, 146.83, 185.0, 220.0, 329.63],     // Dmaj9
  [61.74, 92.50, 123.47, 185.0, 220.0, 277.18],     // Bm9
  [98.00, 123.47, 146.83, 185.0, 220.0, 293.66],    // Gmaj9
  [82.41, 110.0, 164.81, 246.94, 277.18, 329.63],   // Aadd9
];
const PENTA = [293.66, 329.63, 369.99, 440.0, 493.88, 587.33, 659.26, 739.99, 880.0];
