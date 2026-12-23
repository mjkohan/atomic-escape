import * as THREE from 'three';
import type { Box2 } from './Collision';

export type InteractKind = 'door' | 'locker' | 'key' | 'exit' | 'note' | 'phone' | 'npc';

export interface Interactable {
  id: string;
  kind: InteractKind;
  /** World position the player aims at. */
  focus: THREE.Vector3;
  enabled: boolean;
  update(dt: number): void;
}

const tmp = new THREE.Vector3();

export class Door implements Interactable {
  readonly kind = 'door' as const;
  enabled = true;
  open = false;
  angle = 0;
  /** Key id required, or null. */
  lockedBy: string | null;
  readonly focus: THREE.Vector3;
  /** Called the first frame a door starts opening (audio hook). */
  onMove: ((door: Door, opening: boolean) => void) | null = null;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly leaf: THREE.Object3D,
    readonly blocker: Box2,
    /** +1 or -1: which way the leaf swings. */
    readonly swing: number,
    focus: THREE.Vector3,
    lockedBy: string | null = null,
    readonly maxAngle = 1.65,
  ) {
    this.focus = focus.clone();
    this.lockedBy = lockedBy;
  }

  setOpen(open: boolean): void {
    if (this.open === open) return;
    this.open = open;
    this.onMove?.(this, open);
  }

  update(dt: number): void {
    const target = this.open ? this.maxAngle : 0;
    const k = 1 - Math.exp(-dt * (this.open ? 5 : 7));
    this.angle += (target - this.angle) * k;
    this.leaf.rotation.y = this.angle * this.swing;
    this.blocker.enabled = this.angle < 0.5;
  }
}

export class Locker implements Interactable {
  readonly kind = 'locker' as const;
  enabled = true;
  open = 0;
  openTarget = 0;
  occupied = false;
  readonly focus: THREE.Vector3;
  /** Where the player's eye sits while hidden. */
  readonly hideEye: THREE.Vector3;
  /** Where the player steps out to / enemy stands to check. */
  readonly front: THREE.Vector3;
  readonly yaw: number;

  constructor(
    readonly id: string,
    readonly root: THREE.Object3D,
    readonly door: THREE.Object3D | undefined,
    yaw: number,
  ) {
    this.yaw = yaw;
    const fwd = new THREE.Vector3(Math.sin(yaw), 0, Math.cos(yaw));
    this.focus = root.position.clone().add(new THREE.Vector3(0, 1.2, 0)).addScaledVector(fwd, 0.3);
    this.hideEye = root.position.clone().add(new THREE.Vector3(0, 1.58, 0)).addScaledVector(fwd, 0.05);
    this.front = root.position.clone().addScaledVector(fwd, 0.85);
  }

  /** Brief open-and-close (player entering/exiting or enemy checking). */
  flap(hold = 0.35): void {
    this.openTarget = 1;
    window.setTimeout(() => {
      this.openTarget = 0;
    }, hold * 1000);
  }

  update(dt: number): void {
    this.open += (this.openTarget - this.open) * (1 - Math.exp(-dt * 10));
    if (this.door) this.door.rotation.y = -this.open * 1.7;
    tmp.set(0, 0, 0);
  }
}

/** A glowing, spinning item to take: keys and the phone. */
export class KeyPickup implements Interactable {
  enabled = true;
  readonly focus: THREE.Vector3;
  private t = 0;
  private readonly baseY: number;

  constructor(
    readonly id: string,
    readonly label: string,
    readonly object: THREE.Object3D,
    readonly glow: THREE.Object3D,
    readonly kind: 'key' | 'phone' = 'key',
  ) {
    this.focus = object.position.clone();
    this.baseY = object.position.y;
  }

  update(dt: number): void {
    if (!this.enabled) return;
    this.t += dt;
    this.object.rotation.y += dt * 1.2;
    this.object.position.y = this.baseY + Math.sin(this.t * 2.2) * 0.015;
    const s = 0.9 + Math.sin(this.t * 3) * 0.15;
    this.glow.scale.setScalar(s * 0.5);
  }

  setActive(on: boolean): void {
    this.enabled = on;
    this.object.visible = on;
    this.glow.visible = on;
  }

  take(): void {
    this.setActive(false);
  }
}

export class ExitDoor implements Interactable {
  readonly id = 'exit';
  readonly kind = 'exit' as const;
  enabled = true;
  open = false;
  private angle = 0;
  readonly focus: THREE.Vector3;

  constructor(
    readonly leafL: THREE.Object3D | undefined,
    readonly leafR: THREE.Object3D | undefined,
    readonly blocker: Box2,
    focus: THREE.Vector3,
  ) {
    this.focus = focus.clone();
  }

  update(dt: number): void {
    const target = this.open ? 1.4 : 0;
    this.angle += (target - this.angle) * (1 - Math.exp(-dt * 3));
    if (this.leafL) this.leafL.rotation.y = this.angle;
    if (this.leafR) this.leafR.rotation.y = -this.angle;
    this.blocker.enabled = this.angle < 0.6;
  }
}

export class Note implements Interactable {
  readonly kind = 'note' as const;
  enabled = true;
  readonly focus: THREE.Vector3;
  constructor(
    readonly id: string,
    public text: string,
    focus: THREE.Vector3,
  ) {
    this.focus = focus.clone();
  }
  update(): void {}
}
