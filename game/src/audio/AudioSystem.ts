import * as THREE from 'three';
import { loadAudioBuffer } from '../core/Assets';

/**
 * Web Audio engine. Most SFX are synthesized at runtime (tiny download);
 * the enemy's voice uses the original recordings through HRTF panners.
 */
export class AudioSystem {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private sfx!: GainNode;
  private voice!: GainNode;
  private amb!: GainNode;
  private noiseBuf!: AudioBuffer;
  private readonly buffers = new Map<string, AudioBuffer>();
  private wind: { src: AudioBufferSourceNode; filter: BiquadFilterNode; gain: GainNode } | null = null;
  private hum: { gain: GainNode } | null = null;
  private drone: { osc: OscillatorNode[]; gain: GainNode; filter: BiquadFilterNode } | null = null;
  private heartTimer = 0;
  private voiceSource: { src: AudioBufferSourceNode; panner: PannerNode; gain: GainNode } | null = null;
  volume = 0.9;
  private started = false;

  /** Must be called from a user gesture. */
  async unlock(): Promise<void> {
    if (!this.ctx) {
      const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new Ctor({ latencyHint: 'interactive' });
      const ctx = this.ctx;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -14;
      comp.ratio.value = 4;
      this.master = ctx.createGain();
      this.master.gain.value = this.volume;
      this.master.connect(comp).connect(ctx.destination);
      this.sfx = ctx.createGain();
      this.voice = ctx.createGain();
      this.amb = ctx.createGain();
      this.sfx.connect(this.master);
      this.voice.connect(this.master);
      this.amb.connect(this.master);
      this.noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = this.noiseBuf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    }
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  async preload(urls: string[]): Promise<void> {
    if (!this.ctx) return;
    await Promise.all(
      urls.map(async (u) => {
        if (this.buffers.has(u)) return;
        const b = await loadAudioBuffer(this.ctx!, u);
        if (b) this.buffers.set(u, b);
      }),
    );
  }

  /** Duration of a loaded clip, or 0. */
  duration(url: string): number {
    return this.buffers.get(url)?.duration ?? 0;
  }

  setVolume(v: number): void {
    this.volume = v;
    if (this.ctx) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
  }

  /** Start looping ambience (wind/snow, building hum, threat drone). */
  startAmbience(): void {
    if (!this.ctx || this.started) return;
    this.started = true;
    const ctx = this.ctx;
    // wind: band-passed noise with slow gusts
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 420;
    filter.Q.value = 0.6;
    const gain = ctx.createGain();
    gain.gain.value = 0.12;
    src.connect(filter).connect(gain).connect(this.amb);
    src.start();
    this.wind = { src, filter, gain };

    // fluorescent hum (50 Hz mains + harmonics)
    const hg = ctx.createGain();
    hg.gain.value = 0.018;
    for (const [f, a] of [[100, 1], [200, 0.4], [300, 0.2]] as Array<[number, number]>) {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = a;
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 900;
      o.connect(lp).connect(og).connect(hg);
      o.start();
    }
    hg.connect(this.amb);
    this.hum = { gain: hg };

    // threat drone: two detuned low saws through a lowpass, gain driven by proximity
    const dg = ctx.createGain();
    dg.gain.value = 0;
    const df = ctx.createBiquadFilter();
    df.type = 'lowpass';
    df.frequency.value = 180;
    const oscs = [55, 55.7, 82.4].map((f) => {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = f;
      o.connect(df);
      o.start();
      return o;
    });
    df.connect(dg).connect(this.amb);
    this.drone = { osc: oscs, gain: dg, filter: df };
  }

  stopAmbience(): void {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.drone?.gain.gain.setTargetAtTime(0, t, 0.2);
  }

  /** Per-frame: listener pose, wind, drone and heartbeat intensity. */
  update(dt: number, camera: THREE.Camera, threat: number, meter: number, outdoors: boolean, humLevel: number): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const l = ctx.listener;
    const pos = new THREE.Vector3();
    const fwd = new THREE.Vector3();
    camera.getWorldPosition(pos);
    camera.getWorldDirection(fwd);
    if (l.positionX) {
      l.positionX.setTargetAtTime(pos.x, t, 0.02);
      l.positionY.setTargetAtTime(pos.y, t, 0.02);
      l.positionZ.setTargetAtTime(pos.z, t, 0.02);
      l.forwardX.setTargetAtTime(fwd.x, t, 0.02);
      l.forwardY.setTargetAtTime(fwd.y, t, 0.02);
      l.forwardZ.setTargetAtTime(fwd.z, t, 0.02);
      l.upX.value = 0;
      l.upY.value = 1;
      l.upZ.value = 0;
    } else {
      (l as unknown as { setPosition(x: number, y: number, z: number): void }).setPosition(pos.x, pos.y, pos.z);
    }
    if (this.wind) {
      const gust = 0.5 + Math.sin(t * 0.31) * 0.3 + Math.sin(t * 0.9) * 0.15;
      this.wind.gain.gain.setTargetAtTime((outdoors ? 0.34 : 0.09) * gust, t, 0.3);
      this.wind.filter.frequency.setTargetAtTime(300 + gust * 500 + (outdoors ? 300 : 0), t, 0.3);
    }
    this.hum?.gain.gain.setTargetAtTime(outdoors ? 0.002 : 0.014 * humLevel, t, 0.1);
    if (this.drone) {
      this.drone.gain.gain.setTargetAtTime(threat * 0.16 + (meter / 100) * 0.05, t, 0.25);
      this.drone.filter.frequency.setTargetAtTime(140 + threat * 500, t, 0.25);
    }
    // heartbeat rate rises with threat and meter
    const intensity = Math.max(threat, (meter - 40) / 60);
    if (intensity > 0.1) {
      this.heartTimer -= dt;
      const bpm = 70 + intensity * 90;
      if (this.heartTimer <= 0) {
        this.heartTimer = 60 / bpm;
        this.heartbeat(0.25 + intensity * 0.6);
      }
    }
  }

  // ---------------------------------------------------------------- synths
  private env(g: GainNode, t: number, a: number, peak: number, d: number): void {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak), t + a);
    g.gain.exponentialRampToValueAtTime(0.0001, t + a + d);
  }

  private noiseBurst(dur: number, type: BiquadFilterType, freq: number, q: number, peak: number, dest: AudioNode = this.sfx, when = 0): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + when;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.playbackRate.value = 0.8 + Math.random() * 0.4;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    this.env(g, t, 0.004, peak, dur);
    src.connect(f).connect(g).connect(dest);
    src.start(t, Math.random() * 1.5, dur + 0.05);
  }

  private tone(freq: number, dur: number, type: OscillatorType, peak: number, dest: AudioNode = this.sfx, when = 0, slideTo?: number): void {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime + when;
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = ctx.createGain();
    this.env(g, t, 0.01, peak, dur);
    o.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  private spatial(pos: THREE.Vector3, refDistance = 2): PannerNode | null {
    if (!this.ctx) return null;
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = refDistance;
    p.rolloffFactor = 1.2;
    p.maxDistance = 60;
    if (p.positionX) {
      p.positionX.value = pos.x;
      p.positionY.value = pos.y;
      p.positionZ.value = pos.z;
    }
    p.connect(this.sfx);
    return p;
  }

  footstep(sprint: boolean, surface: 'tile' | 'snow'): void {
    if (surface === 'snow') {
      this.noiseBurst(0.16, 'lowpass', 1400, 0.7, sprint ? 0.32 : 0.2);
      this.noiseBurst(0.08, 'highpass', 4000, 0.5, 0.05);
    } else {
      this.noiseBurst(0.06, 'bandpass', 1900 + Math.random() * 400, 1.2, sprint ? 0.45 : 0.22);
      this.tone(90 + Math.random() * 20, 0.07, 'sine', sprint ? 0.25 : 0.12);
    }
  }

  enemyFootstep(pos: THREE.Vector3, running: boolean): void {
    const p = this.spatial(pos, 2.5);
    if (!p) return;
    this.noiseBurst(0.09, 'bandpass', 900, 1.1, running ? 0.7 : 0.4, p);
    this.tone(70, 0.1, 'sine', running ? 0.5 : 0.3, p);
  }

  heartbeat(strength: number): void {
    this.tone(58, 0.14, 'sine', strength * 0.9, this.sfx, 0, 40);
    this.tone(52, 0.16, 'sine', strength * 0.7, this.sfx, 0.22, 36);
  }

  doorCreak(pos: THREE.Vector3, opening: boolean): void {
    const p = this.spatial(pos, 2);
    if (!p || !this.ctx) return;
    const ctx = this.ctx;
    const t = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    const base = opening ? 180 : 240;
    o.frequency.setValueAtTime(base, t);
    o.frequency.linearRampToValueAtTime(base * 1.6, t + 0.35);
    o.frequency.linearRampToValueAtTime(base * 0.9, t + 0.7);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 23;
    const lg = ctx.createGain();
    lg.gain.value = 40;
    lfo.connect(lg).connect(o.frequency);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 1100;
    bp.Q.value = 3;
    const g = ctx.createGain();
    this.env(g, t, 0.05, 0.09, 0.75);
    o.connect(bp).connect(g).connect(p);
    o.start(t);
    lfo.start(t);
    o.stop(t + 0.9);
    lfo.stop(t + 0.9);
    if (!opening) this.noiseBurst(0.12, 'lowpass', 500, 1, 0.5, p, 0.6);
  }

  lockerClank(pos: THREE.Vector3): void {
    const p = this.spatial(pos, 2);
    if (!p) return;
    for (const f of [420, 637, 1210]) this.tone(f, 0.35, 'triangle', 0.12, p);
    this.noiseBurst(0.12, 'bandpass', 2600, 4, 0.4, p);
  }

  lockedRattle(): void {
    for (let i = 0; i < 3; i++) this.noiseBurst(0.05, 'bandpass', 1500, 6, 0.35, this.sfx, i * 0.08);
  }

  keyJingle(): void {
    [1800, 2400, 2100, 2900].forEach((f, i) => this.tone(f, 0.25, 'sine', 0.12, this.sfx, i * 0.06));
  }

  pageFlip(): void {
    this.noiseBurst(0.18, 'highpass', 2500, 0.4, 0.12);
  }

  flickerBuzz(pos: THREE.Vector3): void {
    const p = this.spatial(pos, 1.5);
    if (!p) return;
    this.tone(100, 0.12, 'square', 0.06, p);
    this.noiseBurst(0.04, 'highpass', 5000, 0.4, 0.12, p);
  }

  stinger(): void {
    [233, 247, 349].forEach((f) => this.tone(f, 1.2, 'sawtooth', 0.08, this.sfx, 0, f * 0.92));
    this.noiseBurst(0.6, 'lowpass', 300, 0.7, 0.5);
  }

  meterTick(level: number): void {
    this.tone(660 + level * 4, 0.08, 'square', 0.04);
  }

  uiClick(): void {
    this.tone(880, 0.05, 'triangle', 0.08);
  }

  win(): void {
    [523, 659, 784, 1046].forEach((f, i) => this.tone(f, 0.5, 'triangle', 0.15, this.sfx, i * 0.12));
  }

  // ----------------------------------------------------------------- voice
  /** Play a voice clip from the enemy. loudness scales with the meter. Returns the duration. */
  playVoice(url: string | null, pos: THREE.Vector3, loudness: number, slice?: { start?: number; end?: number }): number {
    if (!this.ctx) return 0;
    const buf = url ? this.buffers.get(url) : undefined;
    if (!buf) {
      // synthesized grumble so the line still reads as speech
      const p = this.spatial(pos, 3);
      if (p) for (let i = 0; i < 5; i++) this.tone(140 + Math.random() * 60, 0.18, 'sawtooth', 0.12 * loudness, p, i * 0.17, 110);
      return 1.2;
    }
    this.stopVoice();
    const ctx = this.ctx;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const panner = ctx.createPanner();
    panner.panningModel = 'HRTF';
    panner.distanceModel = 'inverse';
    panner.refDistance = 3;
    panner.rolloffFactor = 1;
    if (panner.positionX) {
      panner.positionX.value = pos.x;
      panner.positionY.value = pos.y;
      panner.positionZ.value = pos.z;
    }
    const gain = ctx.createGain();
    gain.gain.value = loudness;
    src.connect(gain).connect(panner).connect(this.voice);
    const start = slice?.start ?? 0;
    const end = slice?.end ?? buf.duration;
    src.start(ctx.currentTime, start, end - start);
    this.voiceSource = { src, panner, gain };
    src.onended = () => {
      if (this.voiceSource?.src === src) this.voiceSource = null;
    };
    return end - start;
  }

  /** Keep the current voice line attached to the moving enemy. */
  updateVoicePosition(pos: THREE.Vector3): void {
    const v = this.voiceSource;
    if (!v || !this.ctx || !v.panner.positionX) return;
    const t = this.ctx.currentTime;
    v.panner.positionX.setTargetAtTime(pos.x, t, 0.05);
    v.panner.positionY.setTargetAtTime(pos.y, t, 0.05);
    v.panner.positionZ.setTargetAtTime(pos.z, t, 0.05);
  }

  stopVoice(): void {
    if (this.voiceSource) {
      try {
        this.voiceSource.src.stop();
      } catch {
        /* already stopped */
      }
      this.voiceSource = null;
    }
  }

  /** Capture: VERY loud, non-spatial, slightly distorted. */
  playCatch(url: string): number {
    if (!this.ctx) return 0;
    this.stopVoice();
    const buf = this.buffers.get(url);
    const ctx = this.ctx;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 2.6);
    }
    shaper.curve = curve;
    const g = ctx.createGain();
    g.gain.value = 2.4;
    shaper.connect(g).connect(this.master);
    this.stinger();
    if (!buf) {
      for (let i = 0; i < 8; i++) this.tone(180 + i * 15, 0.2, 'sawtooth', 0.5, shaper, i * 0.12, 120);
      return 2;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.connect(shaper);
    src.start();
    this.voiceSource = { src, panner: ctx.createPanner(), gain: g };
    return buf.duration;
  }

  duck(on: boolean): void {
    if (!this.ctx) return;
    this.amb.gain.setTargetAtTime(on ? 0.2 : 1, this.ctx.currentTime, 0.2);
  }
}
