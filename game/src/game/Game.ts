import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { createRenderer, ScreenFx, resizeRenderer } from '../core/Renderer';
import { Loop } from '../core/Loop';
import { Input } from '../core/Input';
import { loadGltf, PropLibrary } from '../core/Assets';
import { Storage, type Settings } from '../core/Storage';
import { AudioSystem } from '../audio/AudioSystem';
import { UI } from '../ui/UI';
import { Level, KEY_EXIT, KEY_OFFICE, roomAt, type Quality } from '../world/Level';
import { setTextureAnisotropy } from '../world/Textures';
import type { Door, Interactable, KeyPickup, Locker, Note } from '../world/Interactables';
import { Player } from './Player';
import { Enemy, type EnemyContext, type EnemyEvents } from './Enemy';
import { ENEMIES, enemyById, type EnemyDefinition } from '../content/enemies';
import { createSeededRandom } from '../utils/random';
import { TEXT, fill } from '../content/text';

type Phase = 'boot' | 'menu' | 'playing' | 'paused' | 'catching' | 'caught' | 'won';

const METER_START = 12;

export class Game {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(72, 1, 0.05, 260);
  private readonly fx = new ScreenFx();
  private hudTimer = 0;
  private readonly loop: Loop;
  private readonly input: Input;
  private readonly audio = new AudioSystem();
  private readonly ui: UI;
  private settings: Settings;
  private readonly quality: Quality;
  private level!: Level;
  private player!: Player;
  private enemies: Enemy[] = [];
  private enemyGltf = new Map<string, GLTF | null>();
  private phase: Phase = 'boot';
  private meter = METER_START;
  private meterFalling = false;
  private runTime = 0;
  private elapsed = 0;
  private frame = 0;
  private readonly keys = new Set<string>();
  private focus: Interactable | null = null;
  private catchTimer = 0;
  private catchBy: Enemy | null = null;
  private flash = 0;
  private threat = 0;
  private lastMeterDecile = 1;
  private officeVisited = false;
  private seed = 1337;
  private rnd = createSeededRandom(1337);
  private paused4Shot = false;
  private dprScale = 1;
  private perfAccum = 0;
  private perfFrames = 0;
  private studyTime = 0;
  private selectedEnemies: string[] = ['jamshid'];
  private readonly maxDpr: number;
  private flickerSoundTimer = 2;
  private readonly catchLight = new THREE.PointLight(0xff5a3a, 0, 4, 2);

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.settings = Storage.loadSettings();
    this.quality = this.settings.quality;
    this.maxDpr = this.quality === 'high' ? 1.5 : this.quality === 'medium' ? 1.15 : 0.9;
    this.renderer = createRenderer(canvas, this.quality);
    setTextureAnisotropy(Math.min(this.quality === 'low' ? 2 : 8, this.renderer.capabilities.getMaxAnisotropy()));
    this.scene.background = new THREE.Color(0x05070c);
    this.scene.fog = new THREE.FogExp2(0x06080d, this.quality === 'low' ? 0.05 : 0.038);
    this.scene.add(this.camera, this.catchLight);
    this.input = new Input(canvas);
    this.input.sensitivity = this.settings.sensitivity;
    this.input.invertY = this.settings.invertY;
    if (this.input.touchMode) document.body.classList.add('touch');
    this.ui = new UI(this.settings, {
      start: (ids) => this.startRun(ids),
      resume: () => this.resume(),
      restart: () => this.startRun(this.selectedEnemies),
      quit: () => this.toMenu(),
      settingsChanged: (s) => this.applySettings(s),
      click: () => this.audio.uiClick(),
    });
    this.loop = new Loop((dt, t) => this.update(dt, t), () => this.render());
    document.addEventListener('pointerlockchange', () => {
      if (!document.pointerLockElement && this.phase === 'playing' && !this.input.touchMode) this.pause();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.phase === 'playing') this.pause();
    });
    window.addEventListener('resize', () => this.checkOrientation());
    this.checkOrientation();
    this.installTestHooks();
  }

  // ================================================================ boot
  async boot(): Promise<void> {
    this.ui.show('loading');
    this.loop.start();
    try {
      await Promise.race([document.fonts.load('700 40px Vazirmatn'), new Promise((r) => setTimeout(r, 2500))]);
    } catch {
      /* font api unavailable */
    }
    this.ui.setLoading(0.1);
    let propsP = 0;
    let charP = 0;
    const progress = () => this.ui.setLoading(0.1 + propsP * 0.35 + charP * 0.45);
    const [propsGltf] = await Promise.all([
      loadGltf('models/props.glb', (p) => {
        propsP = p;
        progress();
      }),
      ...ENEMIES.map(async (def) => {
        const g = await loadGltf(def.model, (p) => {
          charP = p;
          progress();
        });
        this.enemyGltf.set(def.id, g);
      }),
    ]);
    const props = new PropLibrary(propsGltf);
    this.level = new Level(props, this.quality, this.seed);
    this.level.build();
    this.scene.add(this.level.root);
    this.player = new Player(this.camera, this.level.collision, {
      footstep: (sprint, surface) => this.audio.footstep(sprint, surface),
    }, this.quality === 'high');
    for (const d of this.level.doors) d.onMove = (door, opening) => this.audio.doorCreak(door.focus, opening);
    this.ui.setLoading(1);
    // compile shaders up front to avoid hitches on first sight
    this.camera.position.set(4, 1.6, 9.5);
    this.renderer.compile(this.scene, this.camera);
    this.toMenu();
  }

  private toMenu(): void {
    this.phase = 'menu';
    this.input.enabled = false;
    this.input.releaseLock();
    this.clearEnemies();
    this.ui.hud(false);
    this.ui.touch(false);
    this.ui.clickToPlay(false);
    this.ui.clearTransient();
    this.audio.stopVoice();
    this.audio.stopAmbience();
    this.ui.show('menu');
  }

  // ================================================================= run
  private async startRun(ids: string[]): Promise<void> {
    this.selectedEnemies = ids.length ? ids : ['jamshid'];
    await this.audio.unlock();
    this.audio.setVolume(this.settings.volume);
    const defs = this.selectedEnemies.map((id) => enemyById(id)).filter((d): d is EnemyDefinition => !!d);
    await this.audio.preload([...new Set(defs.flatMap((d) => [d.catchClip, ...d.voiceLines.map((l) => l.clip).filter((c): c is string => !!c)]))]);
    this.audio.startAmbience();
    this.audio.duck(false);

    this.seed = (Date.now() & 0xffff) + 1;
    this.rnd = createSeededRandom(this.seed);
    this.resetWorld();
    this.clearEnemies();
    defs.forEach((def, i) => {
      const e = new Enemy(def, this.enemyGltf.get(def.id) ?? null, this.enemyEvents);
      this.scene.add(e.root);
      const start = this.level.enemyStart.clone().add(new THREE.Vector3(-i * 6, 0, 0));
      e.spawn(start, this.ctx());
      this.enemies.push(e);
    });

    this.player.spawn(this.level.playerStart, this.level.playerStartYaw);
    this.player.infiniteStamina = this.settings.infiniteStamina;
    this.meter = METER_START;
    this.runTime = 0;
    this.keys.clear();
    this.officeVisited = false;
    this.flash = 0;
    this.catchBy = null;
    this.catchLight.intensity = 0;
    this.ui.setKeys([]);
    this.ui.clearTransient();
    this.ui.show('none');
    this.ui.hud(true);
    this.ui.touch(this.input.touchMode);
    this.input.reset();
    this.input.enabled = true;
    this.phase = 'playing';
    this.updateObjective();
    this.input.requestLock();
    this.ui.clickToPlay(!this.input.touchMode && document.pointerLockElement !== this.canvas);
    window.setTimeout(() => this.ui.subtitle('', TEXT.intro.wakeUp, 3.5), 600);
  }

  private resetWorld(): void {
    const L = this.level;
    for (const d of L.doors) {
      d.open = false;
      d.angle = 0;
      d.lockedBy = d.id === 'd_office' ? KEY_OFFICE : null;
    }
    for (const l of L.lockers) {
      l.occupied = false;
      l.openTarget = 0;
    }
    // re-roll where the office key is hidden
    const spots: Array<[number, number, number]> = [[30.4, 0.82, 15.4], [16.6, 0.82, 12.5], [33.0, 0.82, 3.4]];
    for (const k of L.keys) {
      k.enabled = true;
      k.object.visible = true;
      k.glow.visible = true;
      if (k.id === KEY_OFFICE) {
        const s = spots[Math.floor(this.rnd() * spots.length)];
        k.object.position.set(s[0], s[1], s[2]);
        k.glow.position.copy(k.object.position);
        k.focus.copy(k.object.position);
      }
    }
    L.exitDoor.open = false;
  }

  private clearEnemies(): void {
    for (const e of this.enemies) e.dispose();
    this.enemies = [];
  }

  private ctx(): EnemyContext {
    return { level: this.level, player: this.player, meter: this.meter, hunting: this.keys.size > 0, rnd: this.rnd };
  }

  private pause(): void {
    if (this.phase !== 'playing') return;
    this.phase = 'paused';
    this.input.enabled = false;
    this.input.reset();
    this.input.releaseLock();
    this.ui.show('pause');
    this.audio.duck(true);
  }

  private resume(): void {
    if (this.phase !== 'paused') return;
    this.phase = 'playing';
    this.ui.show('none');
    this.input.enabled = true;
    this.input.requestLock();
    this.audio.duck(false);
  }

  private applySettings(s: Settings): void {
    this.settings = s;
    this.input.sensitivity = s.sensitivity;
    this.input.invertY = s.invertY;
    this.audio.setVolume(s.volume);
  }

  private checkOrientation(): void {
    const portrait = this.input.touchMode && window.innerHeight > window.innerWidth;
    document.getElementById('rotate-hint')?.classList.toggle('hidden', !portrait);
  }

  // ============================================================== events
  private readonly enemyEvents: EnemyEvents = {
    bark: (e, line) => {
      const loud = 0.55 + (this.meter / 100) * 1.1;
      // random recording, random 2.5–4.5 s slice of it
      const pool = [...new Set([...e.def.voiceLines.map((l) => l.clip), e.def.catchClip].filter((c): c is string => !!c))];
      const clip = pool[Math.floor(this.rnd() * pool.length)] ?? line.clip;
      const full = clip ? this.audio.duration(clip) : 0;
      const len = Math.min(full, 2.5 + this.rnd() * 2);
      const start = full > len ? this.rnd() * (full - len) : 0;
      const dur = this.audio.playVoice(clip, e.headPosition(new THREE.Vector3()), loud, { start, end: start + len });
      const d = e.position.distanceTo(this.player.position);
      if (d < 22) this.ui.subtitle(e.def.name, line.text, Math.max(2.4, Math.min(dur, 4.5)), this.meter > 75);
    },
    footstep: (e, running) => this.audio.enemyFootstep(e.position, running),
    stateChanged: (_e, _from, to) => {
      if (to === 'alert') {
        this.audio.stinger();
        this.player.addShake(0.35);
      }
    },
    doorOpened: () => undefined,
    lockerChecked: (e, locker, found) => {
      this.audio.lockerClank(locker.root.position);
      if (!found && this.player.hiddenIn && this.player.hiddenIn.root.position.distanceTo(locker.root.position) < 3) {
        this.player.addShake(0.25);
      }
      void e;
    },
    caught: (e) => this.beginCatch(e),
  };

  private beginCatch(e: Enemy): void {
    if (this.phase !== 'playing') return;
    this.phase = 'catching';
    this.catchBy = e;
    this.catchTimer = 0;
    this.input.enabled = false;
    this.input.reset();
    this.player.unhide();
    this.player.frozen = true;
    this.player.studying = false;
    this.ui.setHidden(false);
    this.ui.setStudying(false);
    this.ui.setPrompt(null);
    // stage him right in front of the camera
    const dir = new THREE.Vector3(e.position.x - this.player.position.x, 0, e.position.z - this.player.position.z);
    if (dir.lengthSq() < 0.01) dir.set(-Math.sin(this.player.yaw), 0, -Math.cos(this.player.yaw));
    dir.normalize();
    const stand = this.player.position.clone().addScaledVector(dir, 1.6);
    e.position.set(stand.x, 0, stand.z);
    e.yaw = Math.atan2(-dir.x, -dir.z);
    e.setState('catch', this.ctx());
    this.player.flashlightOn = false;
    this.catchLight.position.set(e.position.x - dir.x * 0.7, 1.9, e.position.z - dir.z * 0.7);
    this.catchLight.intensity = 7;
    this.player.lookAt(e.headPosition(new THREE.Vector3()).add(new THREE.Vector3(0, -0.3, 0)));
    const dur = this.audio.playCatch(e.def.catchClip);
    this.ui.subtitle(e.def.name, TEXT.catch.subtitle, Math.min(dur, 3.2), true);
    this.player.addShake(1.0);
    Storage.bumpStat('captures');
  }

  private finishCatch(): void {
    this.phase = 'caught';
    this.input.releaseLock();
    this.ui.hud(false);
    this.ui.touch(false);
    const who = this.catchBy?.def.name ?? TEXT.enemies.jamshid.name;
    const lines = TEXT.catch.screenLines;
    this.ui.showCaught(fill(lines[Math.floor(this.rnd() * lines.length)], { name: who }));
  }

  private win(): void {
    this.phase = 'won';
    this.input.enabled = false;
    this.input.releaseLock();
    this.audio.stopVoice();
    this.audio.win();
    this.ui.hud(false);
    this.ui.touch(false);
    Storage.bumpStat('escapes');
    const rank = Storage.addRecord({ time: this.runTime, date: new Date().toISOString(), enemies: this.selectedEnemies, infiniteStamina: this.player.infiniteStamina });
    this.ui.showVictory(this.runTime, rank);
  }

  // ========================================================= interaction
  private pickFocus(): Interactable | null {
    if (this.player.hiddenIn) return this.player.hiddenIn;
    const eye = this.camera.position;
    const fwd = this.player.forward(new THREE.Vector3());
    let best: Interactable | null = null;
    let bestScore = Infinity;
    const v = new THREE.Vector3();
    for (const it of this.level.interactables) {
      if (!it.enabled) continue;
      v.copy(it.focus).sub(eye);
      const d = v.length();
      const reach = it.kind === 'key' || it.kind === 'note' ? 2.0 : 2.3;
      if (d > reach) continue;
      v.divideScalar(d);
      const ang = Math.acos(THREE.MathUtils.clamp(v.dot(fwd), -1, 1));
      const limit = it.kind === 'key' || it.kind === 'note' ? 0.4 : 0.55;
      if (ang > limit) continue;
      const score = ang + d * 0.08;
      if (score < bestScore) {
        bestScore = score;
        best = it;
      }
    }
    return best;
  }

  private promptFor(it: Interactable): { text: string; locked: boolean } {
    switch (it.kind) {
      case 'door': {
        const d = it as Door;
        if (d.lockedBy && !this.keys.has(d.lockedBy)) return { text: fill(TEXT.prompts.doorLocked, { label: d.label }), locked: true };
        if (d.lockedBy) return { text: fill(TEXT.prompts.doorUnlockWithKey, { label: d.label }), locked: false };
        return { text: d.open ? TEXT.prompts.doorClose : fill(TEXT.prompts.doorOpen, { label: d.label }), locked: false };
      }
      case 'locker': {
        const l = it as Locker;
        return { text: this.player.hiddenIn === l ? TEXT.prompts.lockerLeave : TEXT.prompts.lockerHide, locked: false };
      }
      case 'key':
        return { text: fill(TEXT.prompts.keyTake, { label: (it as KeyPickup).label }), locked: false };
      case 'exit':
        if (!this.keys.has(KEY_EXIT)) return { text: TEXT.prompts.exitLocked, locked: true };
        return { text: this.level.exitDoor.open ? TEXT.prompts.exitGo : TEXT.prompts.exitOpen, locked: false };
      case 'note':
        return { text: TEXT.prompts.noteRead, locked: false };
    }
  }

  private interact(it: Interactable): void {
    const noise = (pos: THREE.Vector3, r: number) => {
      for (const e of this.enemies) e.hear(pos, r, this.ctx());
    };
    switch (it.kind) {
      case 'door': {
        const d = it as Door;
        if (d.lockedBy && !this.keys.has(d.lockedBy)) {
          this.audio.lockedRattle();
          this.ui.toast(TEXT.toasts.doorLocked);
          noise(d.focus, 6);
          return;
        }
        if (d.lockedBy) {
          d.lockedBy = null;
          this.audio.keyJingle();
          this.ui.toast(TEXT.toasts.doorUnlocked);
        }
        d.setOpen(!d.open);
        noise(d.focus, 7);
        break;
      }
      case 'locker': {
        const l = it as Locker;
        if (this.player.hiddenIn === l) {
          this.player.unhide();
          this.ui.setHidden(false);
        } else {
          this.player.hide(l);
          this.ui.setHidden(true);
          // anyone watching remembers which locker
          for (const e of this.enemies) if (e.seesPlayer || e.timeSinceSeen < 0.4) e.sawHideIn = l;
        }
        l.flap(0.3);
        this.audio.lockerClank(l.root.position);
        noise(l.root.position, 4.5);
        break;
      }
      case 'key': {
        const k = it as KeyPickup;
        k.take();
        const firstKey = this.keys.size === 0;
        this.keys.add(k.id);
        this.audio.keyJingle();
        if (firstKey) {
          this.audio.stinger();
          this.player.addShake(0.35);
          this.ui.toast(TEXT.toasts.firstKey);
        } else this.ui.toast(fill(TEXT.toasts.keyTaken, { label: k.label }));
        this.ui.setKeys([...this.keys].map((id) => (id === KEY_OFFICE ? TEXT.keys.office.hud : TEXT.keys.exit.hud)));
        this.updateObjective();
        break;
      }
      case 'exit': {
        if (!this.keys.has(KEY_EXIT)) {
          this.audio.lockedRattle();
          noise(it.focus, 8);
          return;
        }
        if (!this.level.exitDoor.open) {
          this.level.exitDoor.open = true;
          this.audio.doorCreak(it.focus, true);
          this.ui.toast(TEXT.toasts.exitOpened);
          noise(it.focus, 12);
          this.updateObjective();
        }
        break;
      }
      case 'note':
        this.ui.subtitle(TEXT.notes.noteSpeaker, (it as Note).text, 6);
        this.audio.pageFlip();
        break;
    }
  }

  private updateObjective(): void {
    if (!this.keys.has(KEY_OFFICE) && !this.keys.has(KEY_EXIT)) this.ui.setObjective(TEXT.objectives.findOfficeKey);
    else if (!this.keys.has(KEY_EXIT)) this.ui.setObjective(TEXT.objectives.getExitKey);
    else if (!this.level.exitDoor.open) this.ui.setObjective(TEXT.objectives.openExit);
    else this.ui.setObjective(TEXT.objectives.escapeYard);
  }

  // ============================================================== update
  private update(dt: number, t: number): void {
    this.frame++;
    this.elapsed = t;
    this.input.poll();
    if (this.input.consumePause()) {
      if (this.phase === 'playing') this.pause();
      else if (this.phase === 'paused') this.resume();
    }
    this.adaptResolution(dt);
    if (!this.level) return;
    this.ui.tick(dt);

    if (this.phase === 'menu' || this.phase === 'boot') {
      // slow drifting camera down the dark corridor behind the menu
      const s = t * 0.05;
      this.camera.position.set(14 + Math.sin(s) * 8, 1.6, 9.5);
      this.camera.rotation.set(-0.04, Math.PI / 2 + Math.sin(s * 0.7) * 0.5, 0, 'YXZ');
      this.player.flashlight.visible = false;
      this.level.update(dt, t);
      return;
    }
    if (this.phase === 'paused' || this.paused4Shot) {
      this.level.update(0, t);
      return;
    }

    if (this.phase === 'playing') {
      this.runTime += dt;
      if (this.input.consumeFlashlight()) {
        this.player.toggleFlashlight();
        this.audio.uiClick();
      }
      if (document.pointerLockElement === this.canvas) this.ui.clickToPlay(false);
      this.player.update(dt, this.input, t);
      // noise from the player's own footsteps
      if (this.player.noise > 0) for (const e of this.enemies) e.hear(this.player.position, this.player.noise, this.ctx());

      this.focus = this.pickFocus();
      if (this.focus) {
        const p = this.promptFor(this.focus);
        this.ui.setPrompt(p.text, p.locked, this.input.touchMode ? '' : 'E');
      } else this.ui.setPrompt(null);
      if (this.input.consumeInteract() && this.focus) this.interact(this.focus);
      else this.input.consumeInteract();

      this.updateMeter(dt);
      const ctx = this.ctx();
      for (const e of this.enemies) e.update(dt, ctx);

      if (!this.officeVisited && roomAt(this.player.position.x, this.player.position.z)?.id === 'office') {
        this.officeVisited = true;
        this.ui.toast(TEXT.toasts.officeEntered);
      }
      if (this.player.position.z > this.level.winZ) this.win();

      // HUD text at 10 Hz to avoid layout churn every frame
      this.hudTimer -= dt;
      if (this.hudTimer <= 0) {
        this.hudTimer = 0.1;
        this.ui.setTimer(this.runTime);
        this.ui.setStamina(this.player.stamina, this.player.stamina < 0.99);
        this.ui.setStudying(this.player.studying);
      }
      this.flickerSoundTimer -= dt;
      if (this.flickerSoundTimer < 0) {
        this.flickerSoundTimer = 0.3;
        for (const l of this.level.lights) {
          if (l.flicker && l.light.intensity < l.base * 0.3 && l.light.position.distanceTo(this.player.position) < 9) this.audio.flickerBuzz(l.light.position);
        }
      }
    } else if (this.phase === 'catching') {
      this.catchTimer += dt;
      this.player.update(dt, this.input, t);
      const ctx = this.ctx();
      for (const e of this.enemies) e.update(dt, ctx);
      this.flash = Math.max(0, 0.25 - this.catchTimer) + (this.catchTimer > 2.3 ? (this.catchTimer - 2.3) * 1.5 : 0);
      if (this.catchTimer > 2.7) this.finishCatch();
    } else if (this.phase === 'caught' || this.phase === 'won') {
      const ctx = this.ctx();
      for (const e of this.enemies) e.update(dt, ctx);
    }

    this.level.update(dt, t);
    // threat: how close and how aware the nearest enemy is
    let threat = 0;
    for (const e of this.enemies) {
      const d = e.position.distanceTo(this.player.position);
      const prox = THREE.MathUtils.clamp(1 - d / 14, 0, 1);
      const aware = e.state.name === 'chase' || e.state.name === 'hunt' ? 1 : e.state.name === 'alert' ? 0.8 : e.state.name === 'search' ? 0.5 : 0.25;
      threat = Math.max(threat, prox * aware + (e.state.name === 'chase' ? 0.25 : 0));
      if (e === this.enemies[0]) this.audio.updateVoicePosition(e.headPosition(new THREE.Vector3()));
    }
    this.threat += (Math.min(1, threat) - this.threat) * (1 - Math.exp(-dt * 3));
    const outdoors = this.player.position.z > 20.2;
    this.audio.update(dt, this.camera, this.phase === 'playing' ? this.threat : 0, this.meter, outdoors, 1);
    this.flash = Math.max(0, this.flash - dt * 0.5);
  }

  private updateMeter(dt: number): void {
    const p = this.player;
    let rate = 0.5;
    let nearest = Infinity;
    for (const e of this.enemies) nearest = Math.min(nearest, e.position.distanceTo(p.position));
    if (nearest < 16) rate += Math.pow(1 - nearest / 16, 1.5) * 6;
    if (p.sprinting) rate += 0.6;
    if (p.hiddenIn) rate *= 0.45;
    if (p.studying) {
      this.studyTime += dt;
      if (this.studyTime > 0.35) rate -= 11;
      if (Math.floor(this.studyTime * 1.4) !== Math.floor((this.studyTime - dt) * 1.4)) this.audio.pageFlip();
    } else this.studyTime = 0;
    const before = this.meter;
    this.meter = THREE.MathUtils.clamp(this.meter + rate * dt, 0, 100);
    this.meterFalling = this.meter < before;
    this.ui.setMeter(this.meter, this.meterFalling);
    const dec = Math.floor(this.meter / 10);
    if (dec > this.lastMeterDecile && this.meter >= 60) {
      this.audio.meterTick(this.meter);
      if (this.meter >= 99.5) this.ui.toast(TEXT.toasts.meterMax);
    }
    this.lastMeterDecile = dec;
  }

  private adaptResolution(dt: number): void {
    this.perfAccum += dt;
    this.perfFrames++;
    if (this.perfAccum < 1.5) return;
    const avg = this.perfAccum / this.perfFrames;
    this.perfAccum = 0;
    this.perfFrames = 0;
    if (this.phase !== 'playing') return;
    if (avg > 1 / 45 && this.dprScale > 0.55) this.dprScale = Math.max(0.55, this.dprScale - 0.1);
    else if (avg < 1 / 58 && this.dprScale < 1) this.dprScale = Math.min(1, this.dprScale + 0.05);
  }

  private render(): void {
    resizeRenderer(this.renderer, this.camera, this.maxDpr * this.dprScale);
    this.renderer.render(this.scene, this.camera);
    if (!this.level) return;
    const live = this.phase === 'playing' || this.phase === 'catching';
    this.fx.update(live ? this.threat : 0, live ? this.meter / 100 : 0, this.flash);
    this.publishDiagnostics();
  }

  // =========================================================== test hooks
  private publishDiagnostics(): void {
    const info = this.renderer.info;
    const c = this.canvas;
    const e = this.enemies[0];
    (window as unknown as Record<string, unknown>).__THREE_GAME_DIAGNOSTICS__ = {
      frame: this.frame,
      elapsed: this.elapsed,
      score: this.keys.size,
      targetScore: 2,
      complete: this.phase === 'won',
      phase: this.phase,
      meter: this.meter,
      runTime: this.runTime,
      keys: [...this.keys],
      hidden: !!this.player?.hiddenIn,
      enemy: e ? { state: e.state.name, anim: e.anim, position: { x: e.position.x, y: e.position.y, z: e.position.z }, sees: e.seesPlayer } : null,
      player: this.player
        ? { position: { x: this.player.position.x, y: this.player.position.y, z: this.player.position.z }, speed: Math.hypot(this.player.velocity.x, this.player.velocity.z), yaw: this.player.yaw }
        : { position: { x: 0, y: 0, z: 0 }, speed: 0 },
      focus: this.focus ? { kind: this.focus.kind, id: this.focus.id } : null,
      renderer: { calls: info.render.calls, triangles: info.render.triangles, geometries: info.memory.geometries, textures: info.memory.textures },
      canvas: { clientWidth: c.clientWidth, clientHeight: c.clientHeight, width: c.width, height: c.height, dpr: this.renderer.getPixelRatio() },
      enemyModelLoaded: [...this.enemyGltf.values()].some((g) => !!g),
    };
  }

  private installTestHooks(): void {
    const w = window as unknown as Record<string, unknown>;
    w.__THREE_GAME_TEST_HOOKS__ = {
      seed: (v: number) => {
        this.seed = v;
        this.rnd = createSeededRandom(v);
      },
      setState: async (name: string) => {
        if (!this.level) throw new Error('not booted');
        if (name === 'menu') {
          this.toMenu();
          return { state: name };
        }
        if (this.phase !== 'playing') await this.startRun(this.selectedEnemies);
        const tp = (x: number, z: number, yaw: number) => {
          this.player.position.set(x, 0, z);
          this.player.yaw = yaw;
          this.player.pitch = 0;
        };
        const parkEnemy = (x: number, z: number) => this.enemies.forEach((e) => e.position.set(x, 0, z));
        switch (name) {
          case 'playing':
          case 'classroom':
            break;
          case 'corridor':
            tp(3, 9.5, -Math.PI / 2);
            break;
          case 'office':
            this.keys.add(KEY_OFFICE);
            tp(27.5, 6.2, 0);
            this.level.doors.find((d) => d.id === 'd_office')!.lockedBy = null;
            parkEnemy(3, 17);
            break;
          case 'lobby':
            this.keys.add(KEY_OFFICE);
            this.keys.add(KEY_EXIT);
            tp(22, 15, Math.PI);
            parkEnemy(3, 3);
            break;
          case 'yard':
            this.keys.add(KEY_OFFICE);
            this.keys.add(KEY_EXIT);
            this.level.exitDoor.open = true;
            tp(22, 22, Math.PI);
            parkEnemy(3, 3);
            break;
          case 'enemy-close':
            tp(12, 9.5, -Math.PI / 2);
            this.enemies.forEach((e) => {
              e.position.set(16, 0, 9.5);
              e.yaw = -Math.PI / 2;
            });
            break;
          case 'caught':
            this.beginCatch(this.enemies[0]);
            break;
          default:
            throw new Error(`unknown state ${name}`);
        }
        this.updateObjective();
        return { state: name };
      },
      setPausedForScreenshot: (p: boolean) => {
        this.paused4Shot = p;
      },
      setReducedMotion: () => undefined,
      hideDebugUi: () => undefined,
    };
    w.__ATOMIC__ = {
      teleport: (x: number, z: number, yaw = 0) => {
        this.player.position.set(x, 0, z);
        this.player.yaw = yaw;
      },
      giveKey: (id: string) => {
        this.keys.add(id);
        this.updateObjective();
      },
      setMeter: (v: number) => (this.meter = v),
      enemyTo: (x: number, z: number, state?: string) => {
        for (const e of this.enemies) {
          e.position.set(x, 0, z);
          if (state) e.setState(state as never, this.ctx());
        }
      },
      freezeEnemies: () => {
        for (const e of this.enemies) e.def.walkSpeed = e.def.runSpeed = 0;
      },
      interact: () => this.focus && this.interact(this.focus),
      use: (id: string) => {
        const it = this.level.interactables.find((i) => i.id === id);
        if (it) this.interact(it);
        return !!it;
      },
      phase: () => this.phase,
    };
  }

  start(): void {
    void this.boot();
  }

  dispose(): void {
    this.loop.stop();
    this.input.dispose();
    this.renderer.dispose();
  }
}
