// [LEGACY-M0] 旧 160km 微缩星球「云澜星」场景模块（入口 legacy.html → src/main.js）。M1 起由 src/m1.js + src/world/* 取代，仅作对照保留，不再新增功能。
/* Procedural ambient audio: engine hum + wind + slow evolving pads. No audio files. */
export class Ambience {
  constructor() {
    this.ctx = null;
    this.started = false;
    this.muted = false;
    this.volume = 0.7;
    this.chordTimer = null;
    this.chordIdx = 0;
  }

  start() {
    if (this.started) { this.ctx?.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.started = true;

    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : this.volume;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20; comp.ratio.value = 6;
    this.master.connect(comp).connect(ctx.destination);

    // reverb
    this.verb = ctx.createConvolver();
    this.verb.buffer = this.impulse(3.2, 2.4);
    this.verbGain = ctx.createGain(); this.verbGain.gain.value = 0.5;
    this.verb.connect(this.verbGain).connect(this.master);

    // engine: low saw + harmonic + filtered noise
    this.engineGain = ctx.createGain(); this.engineGain.gain.value = 0.0;
    const engLP = ctx.createBiquadFilter(); engLP.type = 'lowpass'; engLP.frequency.value = 320; engLP.Q.value = 0.8;
    this.engOsc1 = ctx.createOscillator(); this.engOsc1.type = 'sawtooth'; this.engOsc1.frequency.value = 52;
    this.engOsc2 = ctx.createOscillator(); this.engOsc2.type = 'triangle'; this.engOsc2.frequency.value = 104;
    const eo2g = ctx.createGain(); eo2g.gain.value = 0.5;
    this.engOsc1.connect(engLP); this.engOsc2.connect(eo2g).connect(engLP);
    engLP.connect(this.engineGain).connect(this.master);
    // prop amplitude flutter
    this.propLFO = ctx.createOscillator(); this.propLFO.frequency.value = 11;
    this.propLFOGain = ctx.createGain(); this.propLFOGain.gain.value = 0.012;
    this.propLFO.connect(this.propLFOGain).connect(this.engineGain.gain);
    this.engOsc1.start(); this.engOsc2.start(); this.propLFO.start();

    // wind: pink-ish noise
    const noiseBuf = this.noiseBuffer(4);
    this.windSrc = ctx.createBufferSource(); this.windSrc.buffer = noiseBuf; this.windSrc.loop = true;
    this.windFilter = ctx.createBiquadFilter(); this.windFilter.type = 'bandpass'; this.windFilter.frequency.value = 550; this.windFilter.Q.value = 0.4;
    this.windGain = ctx.createGain(); this.windGain.gain.value = 0;
    this.windSrc.connect(this.windFilter).connect(this.windGain).connect(this.master);
    this.windSrc.start();

    this.padBus = ctx.createGain(); this.padBus.gain.value = 0.16;
    this.padBus.connect(this.master); this.padBus.connect(this.verb);

    this.engineGain.gain.setTargetAtTime(0.05, ctx.currentTime, 1.5);
    this.windGain.gain.setTargetAtTime(0.028, ctx.currentTime, 2);
    this.scheduleChord();
  }

  noiseBuffer(sec) {
    const ctx = this.ctx;
    const buf = ctx.createBuffer(1, ctx.sampleRate * sec, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < d.length; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.997 * b0 + 0.029 * w; b1 = 0.985 * b1 + 0.032 * w; b2 = 0.95 * b2 + 0.048 * w;
      d[i] = (b0 + b1 + b2 + w * 0.05) * 0.6;
    }
    return buf;
  }

  impulse(sec, decay) {
    const ctx = this.ctx;
    const buf = ctx.createBuffer(2, ctx.sampleRate * sec, ctx.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = buf.getChannelData(ch);
      for (let i = 0; i < d.length; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / d.length, decay);
    }
    return buf;
  }

  scheduleChord() {
    if (!this.started) return;
    const ctx = this.ctx;
    // gentle progression (Hz), pentatonic-friendly voicings
    const chords = [
      [110.0, 164.81, 220.0, 329.63],   // A
      [87.31, 130.81, 174.61, 261.63],  // F
      [98.0, 146.83, 196.0, 293.66],    // G
      [110.0, 164.81, 246.94, 329.63],  // Am add9
      [82.41, 123.47, 164.81, 246.94],  // E-ish
    ];
    const chord = chords[this.chordIdx % chords.length];
    this.chordIdx++;
    const now = ctx.currentTime;
    const dur = 11;
    for (let i = 0; i < chord.length; i++) {
      const f = chord[i] * (1 + (Math.random() - 0.5) * 0.003);
      const osc = ctx.createOscillator();
      osc.type = i % 2 ? 'triangle' : 'sine';
      osc.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, now);
      g.gain.linearRampToValueAtTime(0.05 / (i * 0.5 + 1), now + 3.5);
      g.gain.setValueAtTime(0.05 / (i * 0.5 + 1), now + dur - 4);
      g.gain.linearRampToValueAtTime(0, now + dur);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 900;
      osc.connect(g).connect(lp).connect(this.padBus);
      osc.start(now); osc.stop(now + dur + 0.1);
    }
    // occasional high bell note
    if (Math.random() < 0.6) {
      const bell = chord[Math.floor(Math.random() * chord.length)] * 4;
      const osc = ctx.createOscillator(); osc.type = 'sine'; osc.frequency.value = bell;
      const g = ctx.createGain();
      const t0 = now + 2 + Math.random() * 5;
      g.gain.setValueAtTime(0, t0);
      g.gain.linearRampToValueAtTime(0.02, t0 + 0.4);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 4);
      osc.connect(g).connect(this.verb);
      osc.start(t0); osc.stop(t0 + 4.2);
    }
    this.chordTimer = setTimeout(() => this.scheduleChord(), (dur - 3) * 1000);
  }

  setFlight(speedFactor, altFactor) {
    if (!this.started) return;
    const t = this.ctx.currentTime;
    this.engOsc1.frequency.setTargetAtTime(46 + speedFactor * 16, t, 0.4);
    this.engOsc2.frequency.setTargetAtTime(92 + speedFactor * 32, t, 0.4);
    this.propLFO.frequency.setTargetAtTime(8 + speedFactor * 6, t, 0.4);
    this.windGain.gain.setTargetAtTime(0.018 + speedFactor * 0.02 + altFactor * 0.008, t, 0.8);
    this.windFilter.frequency.setTargetAtTime(420 + speedFactor * 380, t, 0.8);
  }

  setVolume(v) {
    this.volume = v;
    if (this.started && !this.muted) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.15);
  }

  setMuted(m) {
    this.muted = m;
    if (this.started) this.master.gain.setTargetAtTime(m ? 0 : this.volume, this.ctx.currentTime, 0.2);
  }

  pause() { if (this.started && this.ctx.state === 'running') this.ctx.suspend(); }
  resume() { if (this.started && this.ctx.state === 'suspended') this.ctx.resume(); }
}