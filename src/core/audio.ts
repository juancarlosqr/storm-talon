import { clamp } from './math.ts';

/**
 * All sound is synthesised with Web Audio, so there are no files to load.
 * Nothing plays until `start()` is called from a user gesture.
 */
export class AudioSys {
  muted = false;
  private ctx: AudioContext | null = null;
  private master!: GainNode;
  private noise!: AudioBuffer;
  private engineGain!: GainNode;
  private engineFilter!: BiquadFilterNode;
  private rumble!: OscillatorNode;
  private rumbleGain!: GainNode;
  private windGain!: GainNode;
  private tone!: OscillatorNode;
  private toneGain!: GainNode;
  private warn!: OscillatorNode;
  private warnGain!: GainNode;
  private lastGun = 0;

  start(): void {
    if (this.ctx) {
      void this.ctx.resume();
      return;
    }
    const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    const ctx = new Ctor();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 0.55;
    this.master.connect(ctx.destination);

    const len = ctx.sampleRate * 2;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const ch = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) ch[i] = Math.random() * 2 - 1;

    // Engine: band-passed noise for the roar plus a low oscillator for the rumble.
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    this.engineFilter = ctx.createBiquadFilter();
    this.engineFilter.type = 'bandpass';
    this.engineFilter.frequency.value = 400;
    this.engineFilter.Q.value = 0.7;
    this.engineGain = ctx.createGain();
    this.engineGain.gain.value = 0;
    src.connect(this.engineFilter).connect(this.engineGain).connect(this.master);

    const wind = ctx.createBiquadFilter();
    wind.type = 'highpass';
    wind.frequency.value = 2200;
    this.windGain = ctx.createGain();
    this.windGain.gain.value = 0;
    src.connect(wind).connect(this.windGain).connect(this.master);
    src.start();

    this.rumble = ctx.createOscillator();
    this.rumble.type = 'sawtooth';
    this.rumble.frequency.value = 60;
    const rumbleLp = ctx.createBiquadFilter();
    rumbleLp.type = 'lowpass';
    rumbleLp.frequency.value = 180;
    this.rumbleGain = ctx.createGain();
    this.rumbleGain.gain.value = 0;
    this.rumble.connect(rumbleLp).connect(this.rumbleGain).connect(this.master);
    this.rumble.start();

    this.tone = ctx.createOscillator();
    this.tone.type = 'square';
    this.tone.frequency.value = 900;
    this.toneGain = ctx.createGain();
    this.toneGain.gain.value = 0;
    this.tone.connect(this.toneGain).connect(this.master);
    this.tone.start();

    this.warn = ctx.createOscillator();
    this.warn.type = 'square';
    this.warn.frequency.value = 1500;
    this.warnGain = ctx.createGain();
    this.warnGain.gain.value = 0;
    this.warn.connect(this.warnGain).connect(this.master);
    this.warn.start();
  }

  toggleMute(): boolean {
    this.muted = !this.muted;
    if (this.ctx) this.master.gain.setTargetAtTime(this.muted ? 0 : 0.55, this.ctx.currentTime, 0.03);
    return this.muted;
  }

  /** Call every frame while flying. `lock`: 0 none, 1 acquiring, 2 locked. */
  update(time: number, throttle: number, ab: number, speed: number, lock: number, missileWarning: boolean, active: boolean): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const on = active ? 1 : 0;
    this.engineGain.gain.setTargetAtTime(on * (0.05 + throttle * 0.07 + ab * 0.16), t, 0.08);
    this.engineFilter.frequency.setTargetAtTime(260 + throttle * 420 + ab * 520, t, 0.1);
    this.rumble.frequency.setTargetAtTime(48 + throttle * 34 + ab * 26, t, 0.1);
    this.rumbleGain.gain.setTargetAtTime(on * (0.03 + throttle * 0.04 + ab * 0.09), t, 0.08);
    this.windGain.gain.setTargetAtTime(on * clamp((speed - 120) / 900, 0, 0.3) * 0.25, t, 0.1);

    let tone = 0;
    if (active && lock === 1) tone = (time * 5) % 1 < 0.45 ? 0.035 : 0;
    else if (active && lock === 2) tone = 0.04;
    this.tone.frequency.setTargetAtTime(lock === 2 ? 1320 : 880, t, 0.01);
    this.toneGain.gain.setTargetAtTime(tone, t, 0.008);

    const beat = (time * 9) % 1;
    this.warn.frequency.setTargetAtTime(beat < 0.5 ? 1750 : 1300, t, 0.005);
    this.warnGain.gain.setTargetAtTime(active && missileWarning ? 0.05 : 0, t, 0.01);
  }

  private burst(dur: number, f0: number, f1: number, gain: number, type: BiquadFilterType = 'lowpass'): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.frequency.setValueAtTime(f0, t);
    filter.frequency.exponentialRampToValueAtTime(Math.max(30, f1), t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(gain, t);
    g.gain.exponentialRampToValueAtTime(0.0008, t + dur);
    src.connect(filter).connect(g).connect(this.master);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.05);
  }

  gun(): void {
    const ctx = this.ctx;
    if (!ctx || ctx.currentTime - this.lastGun < 0.045) return;
    this.lastGun = ctx.currentTime;
    this.burst(0.07, 2600, 500, 0.3);
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(60, t + 0.05);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.11, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.06);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.07);
  }

  missile(): void {
    this.burst(1.1, 3200, 300, 0.42, 'bandpass');
    this.burst(0.25, 900, 120, 0.3);
  }

  flare(): void {
    this.burst(0.18, 5000, 1500, 0.14, 'highpass');
  }

  /** `vol` 0..1, already attenuated by distance. */
  explosion(vol: number): void {
    if (vol < 0.02) return;
    this.burst(1.5, 700, 50, 0.9 * vol);
    this.burst(0.3, 2400, 300, 0.4 * vol);
  }

  hit(): void {
    this.burst(0.16, 1400, 200, 0.5);
  }

  /** Catapult shot: a heavy thump and a long hiss of steam. */
  catapult(): void {
    this.burst(0.5, 500, 50, 0.8);
    this.burst(2.6, 6000, 900, 0.22, 'highpass');
  }

  chime(freq = 660): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = ctx.currentTime;
    for (const [i, f] of [freq, freq * 1.5].entries()) {
      const o = ctx.createOscillator();
      o.type = 'triangle';
      o.frequency.value = f;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0, t + i * 0.09);
      g.gain.linearRampToValueAtTime(0.09, t + i * 0.09 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.09 + 0.4);
      o.connect(g).connect(this.master);
      o.start(t + i * 0.09);
      o.stop(t + i * 0.09 + 0.45);
    }
  }
}
