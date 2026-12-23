import * as THREE from 'three';
import type { CollisionWorld } from '../world/Collision';
import type { Locker } from '../world/Interactables';
import type { Input } from '../core/Input';
import { textSign } from '../world/Textures';
import { TEXT } from '../content/text';
import { buildPhone } from '../world/phoneModel';

const EYE = 1.62;
const RADIUS = 0.3;
const WALK = 2.3;
const SPRINT = 5;
const STUDY_SPEED = 0;

/** What the player lights the way with. */
export type LightDevice = 'none' | 'torch' | 'phone';

const LIGHTS = {
  torch: { color: 0xfff1d6, intensity: 26, distance: 22, angle: Math.PI / 7.5 },
  phone: { color: 0xe6efff, intensity: 13, distance: 19, angle: Math.PI / 5.6 },
};

export interface PlayerEvents {
  footstep(sprinting: boolean, surface: 'tile' | 'snow'): void;
}

/** First-person controller with head bob, flashlight, hiding and the «خر زدن» study pose. */
export class Player {
  readonly position = new THREE.Vector3();
  readonly velocity = new THREE.Vector3();
  yaw = 0;
  pitch = 0;
  hiddenIn: Locker | null = null;
  studying = false;
  /** 0..1 how far the book is raised. */
  studyBlend = 0;
  stamina = 1;
  /** When true, stamina stays full (set per run from the enemy select screen). */
  infiniteStamina = false;
  sprinting = false;
  /** Radius (m) of the noise made this frame; the AI listens to it. */
  noise = 0;
  frozen = false;
  readonly flashlight: THREE.SpotLight;
  flashlightOn = true;
  private device: LightDevice = 'torch';
  private readonly phone: THREE.Group;
  private readonly phoneHand = new THREE.MeshBasicMaterial({ color: 0x4a3226 });
  private bobPhase = 0;
  private stepAccum = 0;
  private readonly viewmodel = new THREE.Group();
  private readonly book: THREE.Group;
  private readonly torch: THREE.Group;
  private shake = 0;
  private readonly lookOverride = { active: false, target: new THREE.Vector3(), weight: 0 };

  constructor(
    readonly camera: THREE.PerspectiveCamera,
    private readonly collision: CollisionWorld,
    private readonly events: PlayerEvents,
    shadows: boolean,
  ) {
    this.flashlight = new THREE.SpotLight(LIGHTS.torch.color, LIGHTS.torch.intensity, LIGHTS.torch.distance, LIGHTS.torch.angle, 0.45, 1.6);
    this.flashlight.castShadow = shadows;
    this.flashlight.shadow.mapSize.set(512, 512);
    this.flashlight.shadow.bias = -0.0005;
    this.flashlight.shadow.camera.near = 0.2;
    this.flashlight.position.set(0.22, -0.18, 0.05);
    this.flashlight.target.position.set(0.05, -0.1, -4);
    camera.add(this.flashlight, this.flashlight.target);
    camera.add(this.viewmodel);
    this.torch = this.buildTorch();
    this.book = this.buildBook();
    this.phone = this.buildHeldPhone();
    this.viewmodel.add(this.torch, this.phone, this.book);
  }

  /** Swap the held light. A new device starts switched on. */
  setLightDevice(device: LightDevice): void {
    this.device = device;
    this.flashlightOn = device !== 'none';
    if (device === 'none') return;
    const l = LIGHTS[device];
    this.flashlight.color.setHex(l.color);
    this.flashlight.intensity = l.intensity;
    this.flashlight.distance = l.distance;
    this.flashlight.angle = l.angle;
  }

  get lightDevice(): LightDevice {
    return this.device;
  }

  /** True while the light shines into the world (not inside a locker). */
  get lightActive(): boolean {
    return this.flashlightOn && !this.hiddenIn;
  }

  private buildHeldPhone(): THREE.Group {
    const g = buildPhone();
    // unlit: the phone's own light starts this close to the hand and would burn it white
    const skin = this.phoneHand;
    const palm = new THREE.Mesh(new THREE.SphereGeometry(0.035, 14, 10), skin);
    palm.scale.set(1.25, 1.3, 0.6);
    palm.position.set(0.012, -0.075, -0.018);
    const thumb = new THREE.Mesh(new THREE.CapsuleGeometry(0.009, 0.045, 4, 10), skin);
    thumb.position.set(0.04, -0.035, 0.006);
    thumb.rotation.z = 0.35;
    g.add(palm, thumb);
    for (let i = 0; i < 3; i++) {
      const f = new THREE.Mesh(new THREE.CapsuleGeometry(0.008, 0.02, 4, 8), skin);
      f.position.set(-0.04, -0.02 - i * 0.021, 0.001);
      f.rotation.z = Math.PI / 2.4;
      g.add(f);
    }
    g.rotation.set(-0.35, -0.25, 0.06);
    g.scale.setScalar(0.75);
    return g;
  }

  private buildTorch(): THREE.Group {
    const g = new THREE.Group();
    const metal = new THREE.MeshStandardMaterial({ color: 0x23262c, roughness: 0.35, metalness: 0.75 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.016, 0.018, 0.16, 14), metal);
    body.rotation.x = Math.PI / 2;
    const head = new THREE.Mesh(new THREE.CylinderGeometry(0.026, 0.018, 0.045, 14), metal);
    head.rotation.x = Math.PI / 2;
    head.position.z = -0.1;
    const lens = new THREE.Mesh(
      new THREE.CylinderGeometry(0.023, 0.023, 0.004, 14),
      new THREE.MeshBasicMaterial({ color: 0xfff3d0 }),
    );
    lens.rotation.x = Math.PI / 2;
    lens.position.z = -0.124;
    lens.name = 'lens';
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.03, 12, 10), new THREE.MeshStandardMaterial({ color: 0xa8775a, roughness: 0.75 }));
    hand.scale.set(1.1, 0.9, 1.7);
    hand.position.set(0.004, -0.012, 0.02);
    g.add(body, head, lens, hand);
    g.position.set(0.2, -0.2, -0.38);
    g.rotation.set(0.06, 0.08, 0);
    g.scale.setScalar(0.55);
    g.traverse((o) => ((o as THREE.Mesh).castShadow = false));
    return g;
  }
  private buildBook(): THREE.Group {
    const g = new THREE.Group();
    const cover = textSign(TEXT.signs.bookCover, { w: 256, h: 340, bg: '#2a5a8a', fg: '#f4e9c8', border: '#d8c070' });
    const pages = textSign(TEXT.signs.bookPages, { w: 340, h: 256, bg: '#f2ecda', fg: '#333', font: 34, weight: 500 });
    const left = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.23, 0.01), [
      new THREE.MeshStandardMaterial({ color: 0xeeeeee }),
      new THREE.MeshStandardMaterial({ color: 0xeeeeee }),
      new THREE.MeshStandardMaterial({ color: 0xeeeeee }),
      new THREE.MeshStandardMaterial({ color: 0xeeeeee }),
      new THREE.MeshStandardMaterial({ map: pages, roughness: 0.9 }),
      new THREE.MeshStandardMaterial({ map: cover, roughness: 0.6 }),
    ]);
    left.position.x = -0.087;
    left.rotation.y = 0.18;
    const right = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.23, 0.01), new THREE.MeshStandardMaterial({ color: 0xf2ecda, roughness: 0.9 }));
    right.position.x = 0.087;
    right.rotation.y = -0.18;
    g.add(left, right);
    g.position.set(0, -0.6, -0.4);
    g.rotation.x = -0.35;
    g.visible = false;
    return g;
  }

  spawn(pos: THREE.Vector3, yaw: number, device: LightDevice = 'torch'): void {
    this.position.copy(pos);
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = -0.05;
    this.hiddenIn = null;
    this.studying = false;
    this.studyBlend = 0;
    this.stamina = 1;
    this.frozen = false;
    this.lookOverride.active = false;
    this.lookOverride.weight = 0;
    this.setLightDevice(device);
  }

  /** Returns false when there is no light to toggle. */
  toggleFlashlight(): boolean {
    if (this.device === 'none') return false;
    this.flashlightOn = !this.flashlightOn;
    return true;
  }

  addShake(v: number): void {
    this.shake = Math.min(1.2, this.shake + v);
  }

  /** Force the camera to look at a world point (capture sequence). */
  lookAt(target: THREE.Vector3 | null): void {
    if (target) {
      this.lookOverride.active = true;
      this.lookOverride.target.copy(target);
    } else this.lookOverride.active = false;
  }

  update(dt: number, input: Input, time: number): void {
    this.noise = 0;
    const look = input.consumeLook();
    if (!this.frozen) {
      this.yaw -= look.x;
      this.pitch = THREE.MathUtils.clamp(this.pitch - look.y, -1.35, 1.35);
    }

    // study: hold to raise the book; can't move while studying
    this.studying = !this.frozen && input.study;
    this.studyBlend += ((this.studying ? 1 : 0) - this.studyBlend) * (1 - Math.exp(-dt * 9));

    if (this.hiddenIn) {
      this.velocity.set(0, 0, 0);
      this.camera.position.copy(this.hiddenIn.hideEye);
      this.pitch = THREE.MathUtils.clamp(this.pitch, -0.4, 0.3);
      const base = this.hiddenIn.yaw;
      let rel = this.yaw - base;
      rel = Math.atan2(Math.sin(rel), Math.cos(rel));
      this.yaw = base + THREE.MathUtils.clamp(rel, -0.45, 0.45);
      this.applyCamera(dt, time);
      return;
    }

    let speed = 0;
    if (!this.frozen && !this.studying) {
      const wantSprint = input.sprint && input.move.y > 0.2 && this.stamina > 0.05;
      this.sprinting = wantSprint;
      speed = wantSprint ? SPRINT : WALK;
      if (wantSprint) this.stamina = Math.max(0, this.stamina - dt / 8);
      else this.stamina = Math.min(1, this.stamina + dt / 9);
    } else {
      this.sprinting = false;
      speed = STUDY_SPEED;
      this.stamina = Math.min(1, this.stamina + dt / 7);
    }
    if (this.infiniteStamina) this.stamina = 1;

    const fx = -Math.sin(this.yaw);
    const fz = -Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);
    const mvx = this.frozen ? 0 : input.move.x;
    const mvy = this.frozen ? 0 : input.move.y;
    const tx = (fx * mvy + rx * mvx) * speed;
    const tz = (fz * mvy + rz * mvx) * speed;
    const accel = 1 - Math.exp(-dt * 12);
    this.velocity.x += (tx - this.velocity.x) * accel;
    this.velocity.z += (tz - this.velocity.z) * accel;

    const p = { x: this.position.x + this.velocity.x * dt, z: this.position.z + this.velocity.z * dt };
    this.collision.resolveCircle(p, RADIUS);
    this.position.x = p.x;
    this.position.z = p.z;

    const horiz = Math.hypot(this.velocity.x, this.velocity.z);
    if (horiz > 0.2) {
      this.bobPhase += dt * horiz * 2.4;
      this.stepAccum += horiz * dt;
      const stride = this.sprinting ? 0.95 : 0.75;
      if (this.stepAccum > stride) {
        this.stepAccum = 0;
        const outside = this.position.z > 20.3;
        this.events.footstep(this.sprinting, outside ? 'snow' : 'tile');
        this.noise = this.sprinting ? 11 : 4;
      }
    } else {
      this.stepAccum = 0.5;
    }
    this.applyCamera(dt, time, horiz);
  }

  private applyCamera(dt: number, time: number, horiz = 0): void {
    const bobAmt = Math.min(1, horiz / SPRINT);
    const bobY = Math.sin(this.bobPhase * 2) * 0.045 * bobAmt;
    const bobX = Math.cos(this.bobPhase) * 0.03 * bobAmt;
    if (!this.hiddenIn) this.camera.position.set(this.position.x, EYE + bobY - this.studyBlend * 0.08, this.position.z);

    this.shake = Math.max(0, this.shake - dt * 1.6);
    const s = this.shake * this.shake;
    const sx = (Math.sin(time * 37) + Math.sin(time * 23)) * 0.02 * s;
    const sy = (Math.sin(time * 41) + Math.sin(time * 29)) * 0.02 * s;

    if (this.lookOverride.active) this.lookOverride.weight = Math.min(1, this.lookOverride.weight + dt * 3);
    else this.lookOverride.weight = Math.max(0, this.lookOverride.weight - dt * 3);
    let yaw = this.yaw;
    let pitch = this.pitch;
    if (this.lookOverride.weight > 0) {
      const d = this.lookOverride.target.clone().sub(this.camera.position);
      const ty = Math.atan2(-d.x, -d.z);
      const tp = Math.atan2(d.y, Math.hypot(d.x, d.z));
      let dy = ty - yaw;
      dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const w = this.lookOverride.weight;
      yaw += dy * w;
      pitch += (tp - pitch) * w;
      if (w >= 1) {
        this.yaw = yaw;
        this.pitch = pitch;
      }
    }
    this.camera.rotation.set(pitch + sy, yaw + sx, bobX * 0.15, 'YXZ');

    // viewmodel: torch sways; book rises while studying
    this.torch.visible = !this.hiddenIn && this.device === 'torch';
    this.phone.visible = !this.hiddenIn && this.device === 'phone';
    this.phone.position.set(0.17 + bobX * 0.4, -0.15 + bobY * 0.4, -0.34);
    this.torch.position.set(0.16 + bobX * 0.4, -0.16 + bobY * 0.4 - this.studyBlend * 0.2, -0.36);
    this.book.visible = this.studyBlend > 0.02;
    this.book.position.set(0, -0.6 + this.studyBlend * 0.42, -0.4);
    this.book.rotation.x = -0.35 + Math.sin(time * 1.3) * 0.02;
    this.flashlight.visible = this.lightActive;
    const lens = this.torch.getObjectByName('lens') as THREE.Mesh | undefined;
    if (lens) (lens.material as THREE.MeshBasicMaterial).color.setHex(this.flashlightOn ? 0xfff3d0 : 0x222222);
    const screen = this.phone.getObjectByName('screen') as THREE.Mesh | undefined;
    if (screen) (screen.material as THREE.MeshBasicMaterial).color.setScalar(this.flashlightOn ? 1 : 0.06);
    this.phoneHand.color.setHex(this.flashlightOn ? 0x4a3226 : 0x050403);
  }

  hide(locker: Locker): void {
    this.hiddenIn = locker;
    locker.occupied = true;
    this.yaw = locker.yaw;
    this.pitch = 0;
  }

  unhide(): void {
    if (!this.hiddenIn) return;
    const l = this.hiddenIn;
    l.occupied = false;
    this.position.set(l.front.x, 0, l.front.z);
    this.hiddenIn = null;
  }

  forward(out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
  }
}
