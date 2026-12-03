/**
 * Pure Web Audio API Procedural Survival Soundscape & Foley Engine
 * Zero external audio files — synthesized in real time for:
 * - Day/Night forest wind
 * - Daytime birds & nighttime crickets
 * - Campfire crackling (proximity-scaled)
 * - Wood chopping, falling trees, stone mining, foraging, looting, building
 * - Combat swings/impacts, torch ignition, enemy howls, dusk & dawn signals
 */
export class SurvivalAudioEngine {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.muted = false;
    this.initialized = false;

    this.whiteBuffer = null;
    this.pinkBuffer = null;

    this.windGain = null;
    this.windFilter = null;
    this.fireRumbleGain = null;

    this._birdTimer = 2.0;
    this._cricketTimer = 0.6;
    this._crackleTimer = 0.25;
  }

  unlock() {
    if (!this.initialized) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return false;
      this.ctx = new AudioCtx();

      const comp = this.ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 6;
      comp.attack.value = 0.01;
      comp.release.value = 0.18;

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 0.72;
      this.masterGain.connect(comp);
      comp.connect(this.ctx.destination);

      this._createNoiseBuffers();
      this._setupContinuousAmbience();
      this.initialized = true;
    }

    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return true;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 0.72, this.ctx.currentTime, 0.08);
    }
  }

  toggleMute() {
    this.unlock();
    this.setMuted(!this.muted);
    return this.muted;
  }

  _createNoiseBuffers() {
    const sr = this.ctx.sampleRate;
    const len = sr * 3;

    const white = this.ctx.createBuffer(1, len, sr);
    const wd = white.getChannelData(0);
    for (let i = 0; i < len; i++) {
      wd[i] = Math.random() * 2 - 1;
    }
    this.whiteBuffer = white;

    // Voss-McCartney style pink-brown noise for warm organic wind & fire
    const pink = this.ctx.createBuffer(1, len, sr);
    const pd = pink.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < len; i++) {
      const w = Math.random() * 2 - 1;
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      pd[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.07;
      b6 = w * 0.115926;
    }
    this.pinkBuffer = pink;
  }

  _setupContinuousAmbience() {
    // 1. Forest wind loop with slow breathing LFO
    const windSrc = this.ctx.createBufferSource();
    windSrc.buffer = this.pinkBuffer;
    windSrc.loop = true;

    this.windFilter = this.ctx.createBiquadFilter();
    this.windFilter.type = 'bandpass';
    this.windFilter.frequency.value = 340;
    this.windFilter.Q.value = 1.6;

    const windLfo = this.ctx.createOscillator();
    windLfo.frequency.value = 0.11;
    const windLfoGain = this.ctx.createGain();
    windLfoGain.gain.value = 120;
    windLfo.connect(windLfoGain);
    windLfoGain.connect(this.windFilter.frequency);
    windLfo.start();

    this.windGain = this.ctx.createGain();
    this.windGain.gain.value = 0.08;

    windSrc.connect(this.windFilter);
    this.windFilter.connect(this.windGain);
    this.windGain.connect(this.masterGain);
    windSrc.start();

    // 2. Campfire warm low rumble
    const fireSrc = this.ctx.createBufferSource();
    fireSrc.buffer = this.pinkBuffer;
    fireSrc.loop = true;

    const fireFilter = this.ctx.createBiquadFilter();
    fireFilter.type = 'lowpass';
    fireFilter.frequency.value = 210;

    this.fireRumbleGain = this.ctx.createGain();
    this.fireRumbleGain.gain.value = 0.0;

    fireSrc.connect(fireFilter);
    fireFilter.connect(this.fireRumbleGain);
    this.fireRumbleGain.connect(this.masterGain);
    fireSrc.start();
  }

  /**
   * Called each frame to smoothly modulate wind, fire crackles, daytime birds, and night crickets.
   */
  updateAmbience(phase, nearestCampfireDist, dt) {
    if (!this.initialized || this.muted || this.ctx.state !== 'running') return;
    const now = this.ctx.currentTime;

    const isNight = phase === 'night';
    const isDusk = phase === 'dusk';
    const isDay = phase === 'day';
    const isDawn = phase === 'dawn';

    // Modulate wind timbre & volume between calm daylight breeze and eerie night gale
    const targetWindVol = isNight ? 0.16 : isDusk ? 0.12 : 0.075;
    const targetWindFreq = isNight ? 240 : isDusk ? 290 : 390;
    this.windGain.gain.setTargetAtTime(targetWindVol, now, 0.5);
    this.windFilter.frequency.setTargetAtTime(targetWindFreq, now, 0.7);

    // Campfire proximity warmth & crackles
    const fireProximity = Math.max(0, 1 - nearestCampfireDist / 26);
    this.fireRumbleGain.gain.setTargetAtTime(fireProximity * 0.24, now, 0.2);

    if (fireProximity > 0.08) {
      this._crackleTimer -= dt;
      if (this._crackleTimer <= 0) {
        this._crackleTimer = 0.07 + Math.random() * 0.26;
        this._playFireCrackle(fireProximity);
      }
    }

    // Daytime & dawn birds
    if (isDay || isDawn) {
      this._birdTimer -= dt;
      if (this._birdTimer <= 0) {
        this._birdTimer = (isDawn ? 1.8 : 2.6) + Math.random() * 3.8;
        this._playBirdChirp();
      }
    }

    // Dusk & nighttime crickets
    if (isNight || isDusk) {
      this._cricketTimer -= dt;
      if (this._cricketTimer <= 0) {
        this._cricketTimer = (isNight ? 0.55 : 1.1) + Math.random() * 1.1;
        this._playCricketChirp(isNight ? 0.065 : 0.035);
      }
    }
  }

  _playFireCrackle(proximity) {
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 1800 + Math.random() * 3400;
    filter.Q.value = 2.5;

    const gain = this.ctx.createGain();
    const peak = (0.04 + Math.random() * 0.09) * proximity;
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + 0.005);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.028 + Math.random() * 0.03);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now, Math.random() * 2.5, 0.08);
  }

  _playBirdChirp() {
    const now = this.ctx.currentTime;
    const notes = 2 + Math.floor(Math.random() * 2);
    const baseFreq = 2200 + Math.random() * 1300;
    for (let i = 0; i < notes; i++) {
      const start = now + i * (0.11 + Math.random() * 0.05);
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(baseFreq * (0.9 + Math.random() * 0.25), start);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * (1.25 + Math.random() * 0.35), start + 0.055);
      osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.85, start + 0.095);

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.038, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.1);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 0.11);
    }
  }

  _playCricketChirp(volume) {
    const now = this.ctx.currentTime;
    const pulses = 3 + Math.floor(Math.random() * 2);
    const freq = 4150 + Math.random() * 480;
    for (let i = 0; i < pulses; i++) {
      const t = now + i * 0.052;
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;

      const gain = this.ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(volume, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.036);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.04);
    }
  }

  /* ==========================================================================
   * GAMEPLAY FOLEY & CINEMATIC SIGNALS
   * ========================================================================== */
  playWoodChop() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;

    // Hollow wooden trunk thud
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(165 + Math.random() * 25, now);
    osc.frequency.exponentialRampToValueAtTime(54, now + 0.12);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.32, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.15);

    // Sharp bark crack burst
    this._noiseBurst(1100, 1.8, 0.24, 0.065);
  }

  playTreeFall() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;

    // 1. Timber creak & snap
    const creak = this.ctx.createOscillator();
    creak.type = 'sawtooth';
    creak.frequency.setValueAtTime(120, now);
    creak.frequency.linearRampToValueAtTime(75, now + 0.55);
    const cf = this.ctx.createBiquadFilter();
    cf.type = 'bandpass';
    cf.frequency.value = 380;
    cf.Q.value = 4;
    const cg = this.ctx.createGain();
    cg.gain.setValueAtTime(0.001, now);
    cg.gain.linearRampToValueAtTime(0.16, now + 0.12);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.62);
    creak.connect(cf);
    cf.connect(cg);
    cg.connect(this.masterGain);
    creak.start(now);
    creak.stop(now + 0.65);

    // 2. Whooshing pine branches
    const rush = this.ctx.createBufferSource();
    rush.buffer = this.pinkBuffer;
    const rf = this.ctx.createBiquadFilter();
    rf.type = 'bandpass';
    rf.frequency.setValueAtTime(900, now + 0.35);
    rf.frequency.exponentialRampToValueAtTime(240, now + 1.25);
    const rg = this.ctx.createGain();
    rg.gain.setValueAtTime(0.001, now + 0.3);
    rg.gain.linearRampToValueAtTime(0.28, now + 0.85);
    rg.gain.exponentialRampToValueAtTime(0.001, now + 1.4);
    rush.connect(rf);
    rf.connect(rg);
    rg.connect(this.masterGain);
    rush.start(now + 0.3, 0, 1.15);

    // 3. Heavy ground impact thud
    const thud = this.ctx.createOscillator();
    thud.type = 'sine';
    thud.frequency.setValueAtTime(88, now + 1.05);
    thud.frequency.exponentialRampToValueAtTime(26, now + 1.45);
    const tg = this.ctx.createGain();
    tg.gain.setValueAtTime(0.001, now + 1.04);
    tg.gain.linearRampToValueAtTime(0.45, now + 1.07);
    tg.gain.exponentialRampToValueAtTime(0.001, now + 1.5);
    thud.connect(tg);
    tg.connect(this.masterGain);
    thud.start(now + 1.04);
    thud.stop(now + 1.52);
  }

  playStoneMine() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;

    // Metallic pick-on-granite dual ring
    [1880 + Math.random() * 180, 2760 + Math.random() * 240].forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now);
      osc.frequency.exponentialRampToValueAtTime(freq * 0.72, now + 0.14);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(idx === 0 ? 0.18 : 0.11, now);
      g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 0.16);
    });

    this._noiseBurst(2600, 1.4, 0.18, 0.08);
  }

  playForage() {
    if (!this._ready()) return;
    this._noiseBurst(1600, 1.2, 0.14, 0.16);
  }

  playCrateLoot() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    this._noiseBurst(800, 1.5, 0.18, 0.09);
    [523.25, 659.25].forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = f;
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now + idx * 0.07);
      g.gain.linearRampToValueAtTime(0.11, now + idx * 0.07 + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.07 + 0.22);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now + idx * 0.07);
      osc.stop(now + idx * 0.07 + 0.24);
    });
  }

  playAxeSwing() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(780, now);
    f.frequency.exponentialRampToValueAtTime(220, now + 0.16);
    f.Q.value = 2.0;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.18, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    src.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random(), 0.2);
  }

  playCombatHit() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.13);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.32, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.16);
    this._noiseBurst(900, 1.0, 0.26, 0.07);
  }

  playEnemyKilled() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(210, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.45);
    const f = this.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 520;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.24, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.48);
    osc.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.5);
  }

  playPlayerHurt() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(95, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.22);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.4, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.26);
  }

  playTorchToggle(on) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.pinkBuffer;
    const f = this.ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(on ? 320 : 1400, now);
    f.frequency.exponentialRampToValueAtTime(on ? 1550 : 280, now + 0.24);
    f.Q.value = 1.4;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(on ? 0.28 : 0.16, now + 0.04);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.28);
    src.connect(f);
    f.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random(), 0.3);
  }

  playBuild() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    [0, 0.11].forEach((delay, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(idx === 0 ? 150 : 210, now + delay);
      osc.frequency.exponentialRampToValueAtTime(62, now + delay + 0.11);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.28, now + delay);
      g.gain.exponentialRampToValueAtTime(0.001, now + delay + 0.13);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(now + delay);
      osc.stop(now + delay + 0.14);
    });
  }

  playEat() {
    if (!this._ready()) return;
    this._noiseBurst(1900, 2.2, 0.12, 0.05);
    setTimeout(() => this._noiseBurst(2200, 2.0, 0.1, 0.05), 90);
  }

  playReviveComplete() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    [392.0, 493.88, 587.33, 783.99].forEach((freq, i) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      const t = now + i * 0.075;
      g.gain.setValueAtTime(0.001, t);
      g.gain.linearRampToValueAtTime(0.11, t + 0.03);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.55);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(t);
      osc.stop(t + 0.58);
    });
  }

  playEnemyHowl() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;

    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(270, now);
    osc.frequency.exponentialRampToValueAtTime(560, now + 0.55);
    osc.frequency.exponentialRampToValueAtTime(340, now + 1.35);
    osc.frequency.exponentialRampToValueAtTime(195, now + 2.1);

    const vib = this.ctx.createOscillator();
    vib.frequency.value = 5.8;
    const vibGain = this.ctx.createGain();
    vibGain.gain.value = 14;
    vib.connect(vibGain);
    vibGain.connect(osc.frequency);
    vib.start(now);
    vib.stop(now + 2.2);

    const formant = this.ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(750, now);
    formant.frequency.linearRampToValueAtTime(1120, now + 0.6);
    formant.frequency.linearRampToValueAtTime(520, now + 2.1);
    formant.Q.value = 4.2;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.24, now + 0.35);
    g.gain.exponentialRampToValueAtTime(0.001, now + 2.15);

    osc.connect(formant);
    formant.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 2.2);
  }

  playDuskSignal() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    // Ominous cinematic forest brass horn drone
    [73.42, 110.0, 146.83].forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq * (idx === 1 ? 1.003 : 1), now);
      osc.frequency.linearRampToValueAtTime(freq * 0.96, now + 2.8);

      const lp = this.ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(200, now);
      lp.frequency.linearRampToValueAtTime(520, now + 0.9);
      lp.frequency.exponentialRampToValueAtTime(160, now + 3.0);

      const g = this.ctx.createGain();
      g.gain.setValueAtTime(0.001, now);
      g.gain.linearRampToValueAtTime(idx === 0 ? 0.18 : 0.1, now + 0.65);
      g.gain.exponentialRampToValueAtTime(0.001, now + 3.1);

      osc.connect(lp);
      lp.connect(g);
      g.connect(this.masterGain);
      osc.start(now);
      osc.stop(now + 3.2);
    });
  }

  playDawnSignal() {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    // Warm sunlit dawn chord (D major 9th)
    [293.66, 369.99, 440.0, 554.37, 659.25].forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      osc.type = 'triangle';
      osc.frequency.value = freq;
      const g = this.ctx.createGain();
      const start = now + idx * 0.08;
      g.gain.setValueAtTime(0.001, start);
      g.gain.linearRampToValueAtTime(0.085, start + 0.35);
      g.gain.exponentialRampToValueAtTime(0.001, start + 2.4);
      osc.connect(g);
      g.connect(this.masterGain);
      osc.start(start);
      osc.stop(start + 2.5);
    });
  }

  _ready() {
    return this.initialized && !this.muted && this.ctx && this.ctx.state === 'running';
  }

  _noiseBurst(freq, q, peakGain, duration) {
    if (!this._ready()) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(peakGain, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    src.connect(filter);
    filter.connect(g);
    g.connect(this.masterGain);
    src.start(now, Math.random() * 2.2, duration + 0.02);
  }
}
