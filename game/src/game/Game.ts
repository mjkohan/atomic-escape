import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { createRenderer, ScreenFx, resizeRenderer } from '../core/Renderer';
import { Loop } from '../core/Loop';
import { Input } from '../core/Input';
import { loadGltf, PropLibrary } from '../core/Assets';
import { Storage, type Settings } from '../core/Storage';
import { AudioSystem } from '../audio/AudioSystem';
import { UI } from '../ui/UI';
import { Level, KEY_EXIT, KEY_OFFICE, roomAt, type LightingName, type Quality } from '../world/Level';
import { setTextureAnisotropy } from '../world/Textures';
import type { Door, Interactable, KeyPickup, Locker, Note } from '../world/Interactables';
import { Player } from './Player';
import { Enemy, type EnemyContext, type EnemyEvents } from './Enemy';
import { Npc } from './Npc';
import { ENEMIES, YAZDAN, enemyById, type EnemyDefinition } from '../content/enemies';
import { pickSegment, type VoiceSegment } from '../audio/voiceSegments';
import { createSeededRandom } from '../utils/random';
import { TEXT, fill } from '../content/text';

type Phase = 'boot' | 'menu' | 'playing' | 'paused' | 'catching' | 'caught' | 'won';

const METER_START = 12;

/** Exposure counter rates in phone mode, in percent per second. */
const EXPOSURE = { light: 3, nearEnemy: 4, transfer: 6, dark: -7 };
/** Yazdan talks when the player is this close (m); walking further than TRANSFER_RANGE cancels the transfer. */
const NPC_TALK_RANGE = 5;
const TRANSFER_RANGE = 3.2;

/** Fog and sky per lighting. Density is multiplied by the quality's base density. */
const ATMOSPHERE: Record<LightingName, { sky: number; fog: number; density: number }> = {
  normal: { sky: 0x05070c, fog: 0x06080d, density: 1 },
  bright: { sky: 0x141d30, fog: 0x182236, density: 0.35 },
  blackout: { sky: 0x010102, fog: 0x010102, density: 1 },
};

/** Yazdan's side of the deal: not met, asked for music, receiving it, key handed over. */
type DealStage = 'idle' | 'asked' | 'transfer' | 'done';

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
  private yazdan!: Npc;
  private hasPhone = false;
  private deal: DealStage = 'idle';
  private transferTime = 0;
  private transferDuration = 1;
  private npcTalkTimer = 0;
  private readonly lastSegment = new Map<string, VoiceSegment>();
  private readonly fog: THREE.FogExp2;
  private readonly fogDensity: number;
  private readonly catchLight = new THREE.PointLight(0xff5a3a, 0, 4, 2);

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.settings = Storage.loadSettings();
    this.quality = this.settings.quality;
    this.maxDpr = this.quality === 'high' ? 1.5 : this.quality === 'medium' ? 1.15 : 0.9;
    this.renderer = createRenderer(canvas, this.quality);
    setTextureAnisotropy(Math.min(this.quality === 'low' ? 2 : 8, this.renderer.capabilities.getMaxAnisotropy()));
    this.scene.background = new THREE.Color(0x05070c);
    this.fogDensity = this.quality === 'low' ? 0.05 : 0.038;
    this.fog = new THREE.FogExp2(0x06080d, this.fogDensity);
    this.scene.fog = this.fog;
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
    const charP = new Map<string, number>();
    const charTotal = ENEMIES.length + 1;
    const progress = () => this.ui.setLoading(0.1 + propsP * 0.35 + ([...charP.values()].reduce((a, b) => a + b, 0) / charTotal) * 0.45);
    const loadCharacter = (id: string, model: string) =>
      loadGltf(model, (p) => {
        charP.set(id, p);
        progress();
      });
    const [propsGltf, yazdanGltf] = await Promise.all([
      loadGltf('models/props.glb', (p) => {
        propsP = p;
        progress();
      }),
      loadCharacter(YAZDAN.id, YAZDAN.model),
      ...ENEMIES.map(async (def) => {
        this.enemyGltf.set(def.id, await loadCharacter(def.id, def.model));
      }),
    ]);
    const props = new PropLibrary(propsGltf);
    this.level = new Level(props, this.quality, this.seed);
    this.level.build();
    this.scene.add(this.level.root);
    this.yazdan = new Npc(YAZDAN.id, yazdanGltf, YAZDAN.tint);
    this.scene.add(this.yazdan.root);
    this.level.interactables.push(this.yazdan);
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
    this.yazdan.setPresent(false);
    this.setLighting('normal');
    this.player.setLightDevice('torch');
    this.ui.hud(false);
    this.ui.touch(false);
    this.ui.clickToPlay(false);
    this.ui.clearTransient();
    this.audio.stopVoice();
    this.audio.stopAmbience();
    this.ui.show('menu');
  }

  /** The one enemy of this run decides the rules. */
  private get enemyDef(): EnemyDefinition {
    return enemyById(this.selectedEnemies[0]) ?? ENEMIES[0];
  }

  private get phoneMode(): boolean {
    return this.enemyDef.mode === 'phone';
  }

  private setLighting(name: LightingName): void {
    this.level.setLighting(name);
    const a = ATMOSPHERE[name];
    (this.scene.background as THREE.Color).setHex(a.sky);
    this.fog.color.setHex(a.fog);
    this.fog.density = this.fogDensity * a.density;
  }

  // ================================================================= run
  private async startRun(ids: string[]): Promise<void> {
    // one enemy per run; unknown ids (old saves) fall back to the first enemy
    this.selectedEnemies = [(enemyById(ids[0]) ?? ENEMIES[0]).id];
    await this.audio.unlock();
    this.audio.setVolume(this.settings.volume);
    this.audio.stopVoice();
    const def = this.enemyDef;
    const yazdanClips = [...YAZDAN.nearClips, ...YAZDAN.nearWhole, YAZDAN.transferClip, YAZDAN.doneClip];
    await this.audio.preload([...def.voiceClips, ...(this.phoneMode ? yazdanClips : [])]);
    this.audio.startAmbience();
    this.audio.duck(false);

    this.seed = (Date.now() & 0xffff) + 1;
    this.rnd = createSeededRandom(this.seed);
    this.keys.clear();
    this.hasPhone = false;
    this.deal = 'idle';
    this.npcTalkTimer = 1;
    this.lastSegment.clear();
    this.resetWorld();
    this.clearEnemies();
    const enemy = new Enemy(def, this.enemyGltf.get(def.id) ?? null, this.enemyEvents);
    this.scene.add(enemy.root);
    enemy.spawn(this.level.enemyStart, this.ctx());
    this.enemies.push(enemy);

    this.player.spawn(this.level.playerStart, this.level.playerStartYaw, this.phoneMode ? 'none' : 'torch');
    this.player.infiniteStamina = this.settings.infiniteStamina;
    this.meter = this.phoneMode ? 0 : METER_START;
    this.runTime = 0;
    this.input.studyEnabled = !this.phoneMode;
    this.ui.setMode(this.phoneMode ? TEXT.phoneMode.meterLabel : TEXT.hud.meterLabel, this.phoneMode, !this.phoneMode);
    this.ui.setMeter(this.meter, false);
    this.ui.setTransfer(null);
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
    const phoneMode = this.phoneMode;
    for (const d of L.doors) {
      d.open = false;
      d.angle = 0;
      d.lockedBy = d.id === 'd_office' && !phoneMode ? KEY_OFFICE : null;
    }
    for (const l of L.lockers) {
      l.occupied = false;
      l.openTarget = 0;
    }
    // re-roll where the office key is hidden
    const spots: Array<[number, number, number]> = [[30.4, 0.82, 15.4], [16.6, 0.82, 12.5], [33.0, 0.82, 3.4]];
    for (const k of L.keys) {
      k.setActive(!phoneMode);
      if (k.id === KEY_OFFICE) {
        const s = spots[Math.floor(this.rnd() * spots.length)];
        k.object.position.set(s[0], s[1], s[2]);
        k.glow.position.copy(k.object.position);
        k.focus.copy(k.object.position);
      }
    }
    L.exitDoor.open = false;
    L.phone.setActive(phoneMode);
    L.setNote('note_start', phoneMode ? TEXT.phoneMode.note_start : TEXT.notes.note_start);
    if (phoneMode) {
      const spot = L.npcSpots[Math.floor(this.rnd() * L.npcSpots.length)];
      this.yazdan.place(spot.pos, spot.yaw);
      L.setNpcBlocker(spot.pos);
    } else {
      this.yazdan.setPresent(false);
      L.setNpcBlocker(null);
    }
    this.setLighting(phoneMode ? 'bright' : 'normal');
  }

  private clearEnemies(): void {
    for (const e of this.enemies) e.dispose();
    this.enemies = [];
  }

  private ctx(): EnemyContext {
    return { level: this.level, player: this.player, meter: this.meter, hunting: this.phoneMode ? this.hasPhone : this.keys.size > 0, rnd: this.rnd };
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

  /** Cut a new random 5-second segment for a character. */
  private nextSegment(speaker: string, clips: string[]): VoiceSegment | null {
    const sources = clips.map((url) => ({ url, duration: this.audio.duration(url) }));
    const seg = pickSegment(sources, this.rnd, this.lastSegment.get(speaker));
    if (seg) this.lastSegment.set(speaker, seg);
    return seg;
  }

  // ============================================================== events
  private readonly enemyEvents: EnemyEvents = {
    bark: (e, line) => {
      const loud = 0.55 + (this.meter / 100) * 1.1;
      const seg = this.nextSegment(e.def.id, e.def.voiceClips);
      const dur = this.audio.playVoice(e.def.id, seg?.url ?? null, e.headPosition(new THREE.Vector3()), loud, seg ?? undefined);
      const d = e.position.distanceTo(this.player.position);
      if (d < 22) this.ui.subtitle(e.def.name, line.text, Math.max(2.4, dur), this.meter > 75);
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
    if (this.deal === 'transfer') this.deal = 'asked';
    this.ui.setTransfer(null);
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
    const seg = this.nextSegment(e.def.id, e.def.voiceClips);
    const dur = this.audio.playCatch(e.def.id, seg?.url ?? null, seg ?? undefined);
    this.ui.subtitle(e.def.name, e.def.catchText.subtitle, Math.min(dur, 3.2), true);
    this.player.addShake(1.0);
    Storage.bumpStat('captures');
  }

  private finishCatch(): void {
    this.phase = 'caught';
    this.input.releaseLock();
    this.ui.hud(false);
    this.ui.touch(false);
    const def = this.catchBy?.def ?? this.enemyDef;
    const lines = def.catchText.screenLines;
    this.ui.showCaught(def.catchText.screenTitle, fill(lines[Math.floor(this.rnd() * lines.length)], { name: def.name }));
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
      const small = it.kind === 'key' || it.kind === 'note' || it.kind === 'phone';
      const reach = small ? 2.0 : 2.3;
      if (d > reach) continue;
      v.divideScalar(d);
      const ang = Math.acos(THREE.MathUtils.clamp(v.dot(fwd), -1, 1));
      const limit = small ? 0.4 : 0.55;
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
        if (!this.keys.has(KEY_EXIT)) return { text: this.phoneMode ? TEXT.phoneMode.prompts.exitLocked : TEXT.prompts.exitLocked, locked: true };
        return { text: this.level.exitDoor.open ? TEXT.prompts.exitGo : TEXT.prompts.exitOpen, locked: false };
      case 'note':
        return { text: TEXT.prompts.noteRead, locked: false };
      case 'phone':
        return { text: TEXT.phoneMode.prompts.phoneTake, locked: false };
      case 'npc':
        return { text: fill(this.deal === 'idle' || !this.hasPhone ? TEXT.phoneMode.prompts.npcTalk : TEXT.phoneMode.prompts.npcSend, { name: YAZDAN.name }), locked: false };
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
        this.showKeys();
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
      case 'phone':
        this.takePhone();
        break;
      case 'npc':
        if (this.deal === 'idle' || !this.hasPhone) {
          this.deal = 'asked';
          this.npcSpeak(TEXT.yazdan.ask);
        } else if (this.deal === 'asked') this.startTransfer();
        break;
    }
  }

  // =========================================================== phone mode
  /** The turning point: the power dies and the phone is the only light left. */
  private takePhone(): void {
    this.level.phone.take();
    this.hasPhone = true;
    this.setLighting('blackout');
    this.player.setLightDevice('phone');
    this.player.addShake(0.35);
    this.audio.powerDown();
    this.audio.stinger();
    this.ui.setMode(TEXT.phoneMode.meterLabel, true, true);
    this.ui.toast(this.input.touchMode ? TEXT.phoneMode.toasts.blackoutTouch : TEXT.phoneMode.toasts.blackout, 5);
    this.updateObjective();
  }

  /** Yazdan says something: a random 5 s segment, or one of the recordings too short to cut. */
  private npcSpeak(text: string): void {
    const pool = YAZDAN.nearClips.length + YAZDAN.nearWhole.length;
    const i = Math.floor(this.rnd() * pool);
    const whole = YAZDAN.nearWhole[i - YAZDAN.nearClips.length];
    const seg = whole ? null : this.nextSegment(YAZDAN.id, YAZDAN.nearClips);
    const dur = this.audio.playVoice(YAZDAN.id, whole ?? seg?.url ?? null, this.yazdan.headPosition(), 1, seg ?? undefined);
    this.ui.subtitle(YAZDAN.name, text, Math.max(2.4, dur));
    this.npcTalkTimer = dur + 5 + this.rnd() * 4;
  }

  private startTransfer(): void {
    this.deal = 'transfer';
    this.yazdan.enabled = false;
    this.transferTime = 0;
    this.transferDuration = this.audio.duration(YAZDAN.transferClip) || 3.6;
    this.audio.playVoice(YAZDAN.id, YAZDAN.transferClip, this.yazdan.headPosition(), 1);
    this.ui.subtitle(YAZDAN.name, TEXT.yazdan.transferring, this.transferDuration);
    this.ui.setTransfer(0);
  }

  private updateYazdan(dt: number): void {
    const pos = this.player.position;
    this.yazdan.lookTarget.copy(pos);
    const at = this.yazdan.root.position;
    const dist = Math.hypot(pos.x - at.x, pos.z - at.z);
    const inSight = !this.player.hiddenIn && this.level.collision.lineOfSight(pos.x, pos.z, at.x, at.z);

    if (this.deal === 'transfer') {
      if (dist > TRANSFER_RANGE || !inSight) {
        this.deal = 'asked';
        this.yazdan.enabled = true;
        this.audio.stopVoice(YAZDAN.id);
        this.ui.setTransfer(null);
        this.ui.toast(TEXT.phoneMode.toasts.transferCancelled);
        this.npcTalkTimer = 4;
        return;
      }
      this.transferTime += dt;
      this.ui.setTransfer(Math.min(1, this.transferTime / this.transferDuration));
      if (this.transferTime >= this.transferDuration) this.finishTransfer();
      return;
    }
    this.npcTalkTimer -= dt;
    if (this.npcTalkTimer > 0 || dist > NPC_TALK_RANGE || !inSight || this.audio.isSpeaking(YAZDAN.id)) return;
    const lines = TEXT.yazdan.nearLines;
    this.npcSpeak(this.deal === 'done' ? '♪' : lines[Math.floor(this.rnd() * lines.length)]);
  }

  private finishTransfer(): void {
    this.deal = 'done';
    this.ui.setTransfer(null);
    const dur = this.audio.playVoice(YAZDAN.id, YAZDAN.doneClip, this.yazdan.headPosition(), 1);
    this.ui.subtitle(YAZDAN.name, TEXT.yazdan.thanks, Math.max(3, dur));
    this.npcTalkTimer = dur + 6;
    this.keys.add(KEY_EXIT);
    this.audio.keyJingle();
    this.ui.toast(fill(TEXT.toasts.keyTaken, { label: TEXT.keys.exit.pickup }));
    this.showKeys();
    this.updateObjective();
  }

  private updateExposure(dt: number): void {
    if (!this.hasPhone) return;
    let rate = EXPOSURE.dark;
    if (this.player.lightActive) {
      let nearest = Infinity;
      for (const e of this.enemies) nearest = Math.min(nearest, e.position.distanceTo(this.player.position));
      rate = EXPOSURE.light + Math.max(0, 1 - nearest / 16) * EXPOSURE.nearEnemy;
    }
    if (this.deal === 'transfer') rate = Math.max(rate, 0) + EXPOSURE.transfer;
    this.applyMeter(rate * dt, TEXT.phoneMode.toasts.meterMax);
  }

  private showKeys(): void {
    this.ui.setKeys([...this.keys].map((id) => (id === KEY_OFFICE ? TEXT.keys.office.hud : TEXT.keys.exit.hud)));
  }

  private updateObjective(): void {
    if (this.phoneMode && !this.keys.has(KEY_EXIT)) this.ui.setObjective(this.hasPhone ? TEXT.phoneMode.objectives.findYazdan : TEXT.phoneMode.objectives.findPhone);
    else if (!this.keys.has(KEY_OFFICE) && !this.keys.has(KEY_EXIT)) this.ui.setObjective(TEXT.objectives.findOfficeKey);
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
        if (this.player.toggleFlashlight()) this.audio.uiClick();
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

      if (this.phoneMode) {
        this.updateExposure(dt);
        this.updateYazdan(dt);
      } else this.updateMeter(dt);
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
      if (this.flickerSoundTimer < 0 && this.level.lighting === 'normal') {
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
      this.audio.updateVoicePosition(e.def.id, e.headPosition(new THREE.Vector3()));
    }
    this.threat += (Math.min(1, threat) - this.threat) * (1 - Math.exp(-dt * 3));
    const outdoors = this.player.position.z > 20.2;
    this.audio.update(dt, this.camera, this.phase === 'playing' ? this.threat : 0, this.meter, outdoors, this.level.lighting === 'blackout' ? 0 : 1);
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
    this.applyMeter(rate * dt, TEXT.toasts.meterMax);
  }

  private applyMeter(delta: number, fullToast: string): void {
    const before = this.meter;
    this.meter = THREE.MathUtils.clamp(this.meter + delta, 0, 100);
    this.meterFalling = this.meter < before;
    this.ui.setMeter(this.meter, this.meterFalling);
    const dec = Math.floor(this.meter / 10);
    if (dec > this.lastMeterDecile && this.meter >= 60) {
      this.audio.meterTick(this.meter);
      if (this.meter >= 99.5) this.ui.toast(fullToast);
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
      lighting: this.level?.lighting,
      hasPhone: this.hasPhone,
      light: this.player ? { device: this.player.lightDevice, active: this.player.lightActive } : null,
      deal: this.deal,
      npc: this.yazdan?.root.visible ? { x: this.yazdan.root.position.x, z: this.yazdan.root.position.z } : null,
      voiceLog: this.audio.voiceLog,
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
        this.input.reset();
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
          case 'desk':
            tp(27.3, 4.3, 0);
            this.player.pitch = -0.5;
            parkEnemy(3, 17);
            break;
          case 'yazdan': {
            const at = this.yazdan.root.position;
            tp(at.x + 1.7, at.z, Math.PI / 2);
            parkEnemy(33, 5);
            break;
          }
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
      /** Make the enemy speak now. */
      bark: () => this.enemies[0]?.bark('patrol', this.ctx(), true),
      toggleLight: () => this.player.toggleFlashlight(),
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
