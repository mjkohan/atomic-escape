import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';

const loader = new GLTFLoader();
const cache = new Map<string, Promise<GLTF | null>>();

export function loadGltf(url: string, onProgress?: (p: number) => void): Promise<GLTF | null> {
  let p = cache.get(url);
  if (!p) {
    p = new Promise<GLTF | null>((resolve) => {
      loader.load(
        `${import.meta.env.BASE_URL}${url}`,
        (gltf) => resolve(gltf),
        (e) => {
          if (onProgress && e.total) onProgress(e.loaded / e.total);
        },
        (err) => {
          console.warn(`[assets] ${url} failed to load`, err);
          resolve(null);
        },
      );
    });
    cache.set(url, p);
  }
  return p;
}

/** Named prop library from props.glb. Missing names fall back to a bevelled block so the level still builds. */
export class PropLibrary {
  private readonly byName = new Map<string, THREE.Object3D>();

  constructor(gltf: GLTF | null) {
    if (!gltf) return;
    for (const child of gltf.scene.children) {
      child.position.set(0, 0, 0);
      child.updateMatrixWorld(true);
      child.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.isMesh) {
          m.castShadow = true;
          m.receiveShadow = true;
          const mats = Array.isArray(m.material) ? m.material : [m.material];
          for (const mat of mats) {
            const std = mat as THREE.MeshStandardMaterial;
            if (std.map) std.map.anisotropy = 4;
          }
        }
      });
      this.byName.set(child.name, child);
    }
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  names(): string[] {
    return [...this.byName.keys()];
  }

  clone(name: string, fallbackSize: [number, number, number] = [0.6, 0.8, 0.6], color = 0x777777): THREE.Object3D {
    const src = this.byName.get(name);
    if (src) {
      const c = skeletonClone(src);
      c.name = name;
      return c;
    }
    const [w, h, d] = fallbackSize;
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(0, h / 2, 0);
    const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color, roughness: 0.7 }));
    m.castShadow = true;
    m.receiveShadow = true;
    const root = new THREE.Group();
    root.name = name;
    root.add(m);
    return root;
  }

  /** Clone a prop and return a named child (e.g. "DoorLeaf"). */
  static child(root: THREE.Object3D, name: string): THREE.Object3D | undefined {
    let found: THREE.Object3D | undefined;
    root.traverse((o) => {
      if (!found && (o.name === name || o.name.startsWith(`${name}.`) || o.name.startsWith(`${name}_`))) found = o;
    });
    return found;
  }
}

/**
 * Collapse many copies of the same prop into InstancedMeshes (one per source
 * mesh), cutting draw calls for desks, lockers, lights, radiators.
 */
export function buildInstanced(template: THREE.Object3D, matrices: THREE.Matrix4[], castShadow = true): THREE.Group {
  const group = new THREE.Group();
  group.name = `${template.name}_instanced`;
  if (!matrices.length) return group;
  template.updateMatrixWorld(true);
  const rootInv = new THREE.Matrix4().copy(template.matrixWorld).invert();
  template.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh || (mesh as THREE.SkinnedMesh).isSkinnedMesh) return;
    const local = new THREE.Matrix4().multiplyMatrices(rootInv, mesh.matrixWorld);
    const inst = new THREE.InstancedMesh(mesh.geometry, mesh.material, matrices.length);
    const tmp = new THREE.Matrix4();
    matrices.forEach((m, i) => inst.setMatrixAt(i, tmp.multiplyMatrices(m, local)));
    inst.instanceMatrix.needsUpdate = true;
    inst.castShadow = castShadow;
    inst.receiveShadow = true;
    inst.computeBoundingSphere();
    group.add(inst);
  });
  return group;
}

export async function loadAudioBuffer(ctx: BaseAudioContext, url: string): Promise<AudioBuffer | null> {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}${url}`);
    if (!res.ok) throw new Error(`${res.status}`);
    const data = await res.arrayBuffer();
    return await ctx.decodeAudioData(data);
  } catch (err) {
    console.warn(`[assets] audio ${url} failed`, err);
    return null;
  }
}
