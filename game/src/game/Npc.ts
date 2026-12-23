import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';
import type { Interactable } from '../world/Interactables';
import { standInFigure } from './figure';

/** A friendly character that stands in place, watches the player and can be talked to. */
export class Npc implements Interactable {
  readonly kind = 'npc' as const;
  enabled = false;
  readonly root = new THREE.Group();
  readonly focus = new THREE.Vector3();
  /** The character turns towards this point when it is close. */
  readonly lookTarget = new THREE.Vector3();
  private yaw = 0;
  private homeYaw = 0;
  private mixer: THREE.AnimationMixer | null = null;

  constructor(
    readonly id: string,
    gltf: GLTF | null,
    tint: number,
  ) {
    this.root.name = `npc_${id}`;
    this.root.visible = false;
    if (!gltf) {
      this.root.add(standInFigure(tint));
      return;
    }
    const model = skeletonClone(gltf.scene);
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh) return;
      m.castShadow = true;
      m.receiveShadow = true;
      m.frustumCulled = false;
    });
    this.root.add(model);
    const idle = gltf.animations.find((a) => a.name.replace(/\|.*$/, '') === 'Idle');
    if (idle) {
      this.mixer = new THREE.AnimationMixer(model);
      this.mixer.clipAction(idle).play();
    }
  }

  place(pos: THREE.Vector3, yaw: number): void {
    this.root.position.copy(pos);
    this.focus.set(pos.x, 1.45, pos.z);
    this.lookTarget.copy(pos);
    this.yaw = this.homeYaw = yaw;
    this.setPresent(true);
  }

  setPresent(on: boolean): void {
    this.root.visible = on;
    this.enabled = on;
  }

  headPosition(): THREE.Vector3 {
    return new THREE.Vector3(this.root.position.x, 1.65, this.root.position.z);
  }

  update(dt: number): void {
    if (!this.root.visible) return;
    const dx = this.lookTarget.x - this.root.position.x;
    const dz = this.lookTarget.z - this.root.position.z;
    const d = Math.hypot(dx, dz);
    const want = d > 0.1 && d < 5 ? Math.atan2(dx, dz) : this.homeYaw;
    const diff = Math.atan2(Math.sin(want - this.yaw), Math.cos(want - this.yaw));
    this.yaw += diff * (1 - Math.exp(-dt * 4));
    this.root.rotation.y = this.yaw;
    this.mixer?.update(dt);
  }
}
