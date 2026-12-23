import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { PropLibrary, buildInstanced } from '../core/Assets';
import { CollisionWorld, type Box2 } from './Collision';
import { NavGraph } from './NavGraph';
import { Door, ExitDoor, KeyPickup, Locker, Note, type Interactable } from './Interactables';
import * as T from './Textures';
import { createSeededRandom } from '../utils/random';
import { TEXT } from '../content/text';
import { buildPhone } from './phoneModel';

export type Quality = 'low' | 'medium' | 'high';

export const H = 3.2;
const WT = 0.2;
const BUILDING = { minX: 0, maxX: 36, minZ: 0, maxZ: 20 };
const YARD = { minX: -4, maxX: 40, minZ: 20, maxZ: 42 };

export interface RoomRect {
  id: string;
  name: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export const ROOMS: RoomRect[] = [
  { id: 'classA', name: TEXT.rooms.classA, minX: 0, maxX: 9, minZ: 0, maxZ: 8 },
  { id: 'classB', name: TEXT.rooms.classB, minX: 9, maxX: 18, minZ: 0, maxZ: 8 },
  { id: 'lab', name: TEXT.rooms.lab, minX: 18, maxX: 24, minZ: 0, maxZ: 8 },
  { id: 'office', name: TEXT.rooms.office, minX: 24, maxX: 30, minZ: 0, maxZ: 8 },
  { id: 'secretary', name: TEXT.rooms.secretary, minX: 30, maxX: 36, minZ: 0, maxZ: 8 },
  { id: 'corridor', name: TEXT.rooms.corridor, minX: 0, maxX: 36, minZ: 8, maxZ: 11 },
  { id: 'classC', name: TEXT.rooms.classC, minX: 0, maxX: 9, minZ: 11, maxZ: 20 },
  { id: 'prayer', name: TEXT.rooms.prayer, minX: 9, maxX: 18, minZ: 11, maxZ: 20 },
  { id: 'lobby', name: TEXT.rooms.lobby, minX: 18, maxX: 26, minZ: 11, maxZ: 20 },
  { id: 'teachers', name: TEXT.rooms.teachers, minX: 26, maxX: 36, minZ: 11, maxZ: 20 },
  { id: 'yard', name: TEXT.rooms.yard, minX: YARD.minX, maxX: YARD.maxX, minZ: YARD.minZ, maxZ: YARD.maxZ + 3 },
];

export function roomAt(x: number, z: number): RoomRect | undefined {
  for (const r of ROOMS) if (x >= r.minX && x <= r.maxX && z >= r.minZ && z <= r.maxZ) return r;
  return undefined;
}

interface Opening {
  c: number;
  w: number;
  y0: number;
  y1: number;
}

interface Footprint {
  x: number;
  z: number;
  w: number;
  d: number;
  strength: number;
}

const HEMI = 0.95;
const AMBIENT = 0.5;
const FLOOR_LIGHT = 1.6;

export interface FlickerLight {
  light: THREE.PointLight;
  base: number;
  tube?: THREE.Mesh;
  phase: number;
  flicker: boolean;
}

export type LightingName = 'normal' | 'bright' | 'blackout';

/**
 * Multipliers on the base lights, plus the hemisphere colours. Only intensities change, never the number of
 * lights, so switching does not recompile shaders.
 */
const LIGHTING: Record<LightingName, { hemi: number; ambient: number; moon: number; points: number; floor: number; emissive: number; sky: number; skyLight: number; groundLight: number }> = {
  normal: { hemi: 1, ambient: 1, moon: 1, points: 1, floor: 1, emissive: 1, sky: 1, skyLight: 0x34466e, groundLight: 0x0d0d12 },
  // power is on: neutral room light instead of blue night
  bright: { hemi: 1.5, ambient: 3, moon: 1, points: 1.5, floor: 1.3, emissive: 1.6, sky: 1, skyLight: 0xc4ccd6, groundLight: 0x6e675c },
  blackout: { hemi: 0.035, ambient: 0.035, moon: 0.03, points: 0, floor: 0.02, emissive: 0, sky: 0.25, skyLight: 0x34466e, groundLight: 0x0d0d12 },
};

/** Props that animate (doors, lockers); everything else is merged into static batches. */
const DYNAMIC_PROPS = new Set(['Door', 'Locker', 'ExitDoor']);

export const KEY_OFFICE = 'officeKey';
export const KEY_EXIT = 'exitKey';
export const PHONE = 'phone';

export class Level {
  readonly root = new THREE.Group();
  readonly collision = new CollisionWorld();
  readonly nav = new NavGraph();
  readonly interactables: Interactable[] = [];
  readonly doors: Door[] = [];
  readonly lockers: Locker[] = [];
  readonly keys: KeyPickup[] = [];
  exitDoor!: ExitDoor;
  readonly lights: FlickerLight[] = [];
  moon!: THREE.DirectionalLight;
  phone!: KeyPickup;
  /** Where Yazdan can stand (phone mode): beside the boards of class B and class C. */
  readonly npcSpots = [
    { pos: new THREE.Vector3(10.9, 0, 4.9), yaw: Math.PI / 2 },
    { pos: new THREE.Vector3(1.9, 0, 16.3), yaw: Math.PI / 2 },
  ];
  lighting: LightingName = 'normal';
  private hemi!: THREE.HemisphereLight;
  private ambient!: THREE.AmbientLight;
  private moonBase = 0.9;
  private readonly emissives = new Map<THREE.MeshStandardMaterial, number>();
  private readonly skyMaterials: THREE.MeshBasicMaterial[] = [];
  private npcBlocker!: Box2;
  readonly playerStart = new THREE.Vector3(5.2, 0, 4.6);
  readonly playerStartYaw = Math.PI * 0.85;
  readonly enemyStart = new THREE.Vector3(33.5, 0, 9.5);
  readonly winZ = YARD.maxZ + 0.6;
  /** Points the enemy likes to patrol. */
  readonly patrolPoints: THREE.Vector3[] = [];

  private readonly batches = new Map<string, THREE.BufferGeometry[]>();
  private readonly materials = new Map<string, THREE.Material>();
  private readonly footprints: Footprint[] = [];
  private readonly instances = new Map<string, THREE.Matrix4[]>();
  private readonly staticGroup = new THREE.Group();
  private readonly rnd: () => number;
  private readonly texSize: number;

  constructor(
    private readonly props: PropLibrary,
    private readonly quality: Quality,
    seed: number,
  ) {
    this.rnd = createSeededRandom(seed);
    this.texSize = quality === 'low' ? 256 : 512;
    this.root.name = 'Level';
  }

  build(): void {
    this.makeMaterials();
    this.buildShell();
    this.buildYard();
    this.furnish();
    this.flushBatches();
    this.flushInstances();
    this.mergeStatic();
    this.bakeFloorLight();
    this.buildLights();
    this.buildNav();
    this.npcBlocker = this.collision.add(0, 0, 0, 0, false, 'prop');
    this.npcBlocker.enabled = false;
    this.root.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (!mesh.isMesh) return;
      for (const m of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
        const std = m as THREE.MeshStandardMaterial;
        if (std.isMeshStandardMaterial && std.emissive.getHex() !== 0) this.emissives.set(std, std.emissiveIntensity);
      }
    });
  }

  setLighting(name: LightingName): void {
    this.lighting = name;
    const k = LIGHTING[name];
    this.hemi.intensity = HEMI * k.hemi;
    this.hemi.color.setHex(k.skyLight);
    this.hemi.groundColor.setHex(k.groundLight);
    this.ambient.intensity = AMBIENT * k.ambient;
    this.moon.intensity = this.moonBase * k.moon;
    for (const l of this.lights) l.light.intensity = l.base * k.points;
    (this.mat('floor') as THREE.MeshStandardMaterial).lightMapIntensity = FLOOR_LIGHT * k.floor;
    for (const [m, base] of this.emissives) m.emissiveIntensity = base * k.emissive;
    for (const m of this.skyMaterials) m.color.setScalar(k.sky);
  }

  /** Make the character's spot solid, or clear it with null. */
  setNpcBlocker(pos: THREE.Vector3 | null): void {
    const b = this.npcBlocker;
    b.enabled = !!pos;
    if (!pos) return;
    b.minX = pos.x - 0.25;
    b.maxX = pos.x + 0.25;
    b.minZ = pos.z - 0.25;
    b.maxZ = pos.z + 0.25;
  }

  setNote(id: string, text: string): void {
    for (const it of this.interactables) if (it.id === id && it.kind === 'note') (it as Note).text = text;
  }

  // ---------------------------------------------------------------- materials
  private makeMaterials(): void {
    const s = this.texSize;
    const std = (set: T.PbrSet, rx: number, extra: Partial<THREE.MeshStandardMaterialParameters> = {}) => {
      const m = new THREE.MeshStandardMaterial({
        map: set.map,
        normalMap: set.normalMap,
        roughnessMap: set.roughnessMap,
        roughness: 1,
        metalness: 0,
        ...extra,
      });
      m.normalScale.setScalar(rx);
      return m;
    };
    this.materials.set('wall', std(T.schoolWall(s), 0.6));
    this.materials.set('wallOffice', std(T.schoolWall(s, '#6b5040', '#3a2a20'), 0.6));
    this.materials.set('wallLab', std(T.schoolWall(s, '#7d8fa0', '#40505e'), 0.6));
    this.materials.set('floor', std(T.terrazzoFloor(s * 2), 0.5, { envMapIntensity: 0.6 }));
    this.materials.set('ceiling', std(T.plasterCeiling(s), 0.4));
    this.materials.set('brick', std(T.brickWall(s * 2), 0.9));
    this.materials.set('snow', std(T.snowGround(s * 2), 0.7));
    this.materials.set('asphalt', std(T.asphalt(s), 0.8));
    this.materials.set('trim', new THREE.MeshStandardMaterial({ color: 0x2e4a40, roughness: 0.45, metalness: 0.3 }));
    this.materials.set('concrete', new THREE.MeshStandardMaterial({ color: 0x8a8781, roughness: 0.95 }));
    this.materials.set('sill', new THREE.MeshStandardMaterial({ color: 0xbfb7a6, roughness: 0.6 }));
  }

  private mat(key: string): THREE.Material {
    return this.materials.get(key)!;
  }

  // -------------------------------------------------------------- geometry
  /** Axis-aligned box in world space with world-scaled UVs, batched per material. */
  private box(minX: number, maxX: number, y0: number, y1: number, minZ: number, maxZ: number, mat: string, uvScale = 2, vSpan = H): void {
    const w = maxX - minX;
    const h = y1 - y0;
    const d = maxZ - minZ;
    if (w <= 0.001 || h <= 0.001 || d <= 0.001) return;
    const g = new THREE.BoxGeometry(w, h, d);
    g.translate(minX + w / 2, y0 + h / 2, minZ + d / 2);
    const pos = g.attributes.position;
    const nor = g.attributes.normal;
    const uv = g.attributes.uv;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const nx = Math.abs(nor.getX(i));
      const ny = Math.abs(nor.getY(i));
      if (ny > 0.5) uv.setXY(i, x / uvScale, z / uvScale);
      else if (nx > 0.5) uv.setXY(i, z / uvScale, y / vSpan);
      else uv.setXY(i, x / uvScale, y / vSpan);
    }
    this.push(mat, g);
  }

  private push(mat: string, g: THREE.BufferGeometry): void {
    const list = this.batches.get(mat) ?? [];
    list.push(g.index ? g.toNonIndexed() : g);
    this.batches.set(mat, list);
  }

  private flushBatches(): void {
    for (const [key, list] of this.batches) {
      for (const g of list) {
        for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv', 'uv1'].includes(name)) g.deleteAttribute(name);
      }
      const merged = mergeGeometries(list, false);
      if (!merged) continue;
      const mesh = new THREE.Mesh(merged, this.mat(key));
      mesh.name = `batch_${key}`;
      mesh.receiveShadow = true;
      mesh.castShadow = key !== 'floor' && key !== 'snow' && key !== 'asphalt' && key !== 'ceiling';
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      this.root.add(mesh);
    }
    this.batches.clear();
  }

  /**
   * A straight wall along X (axis 'x', at z = fixed) or along Z (axis 'z', at
   * x = fixed) with openings. Door openings (y0 = 0) leave a collision gap.
   */
  private wallRun(axis: 'x' | 'z', fixed: number, from: number, to: number, openings: Opening[], mat: string, thick = WT, height = H, collide = true): void {
    const ops = [...openings].sort((a, b) => a.c - b.c);
    let cursor = from;
    const seg = (a: number, b: number, y0: number, y1: number) => {
      if (axis === 'x') this.box(a, b, y0, y1, fixed - thick / 2, fixed + thick / 2, mat);
      else this.box(fixed - thick / 2, fixed + thick / 2, y0, y1, a, b, mat);
    };
    const col = (a: number, b: number) => {
      if (!collide || b - a < 0.01) return;
      if (axis === 'x') this.collision.add(a, fixed - thick / 2, b, fixed + thick / 2, true, 'wall');
      else this.collision.add(fixed - thick / 2, a, fixed + thick / 2, b, true, 'wall');
    };
    let colStart = from;
    for (const o of ops) {
      const a = o.c - o.w / 2;
      const b = o.c + o.w / 2;
      seg(cursor, a, 0, height);
      if (o.y0 > 0) seg(a, b, 0, o.y0);
      if (o.y1 < height) seg(a, b, o.y1, height);
      if (o.y0 <= 0.01) {
        col(colStart, a);
        colStart = b;
      }
      cursor = b;
    }
    seg(cursor, to, 0, height);
    col(colStart, to);
  }

  // ----------------------------------------------------------------- shell
  private buildShell(): void {
    const door = (c: number): Opening => ({ c, w: 1.0, y0: 0, y1: 2.15 });
    const win = (c: number, w = 1.8): Opening => ({ c, w, y0: 1.0, y1: 2.55 });

    // corridor walls
    this.wallRun('x', 8, 0, 36, [door(6.5), door(15.5), door(21.5), door(27.5), door(33.5)], 'wall');
    this.wallRun('x', 11, 0, 36, [door(6.5), door(12.5), { c: 22, w: 5, y0: 0, y1: 2.8 }, door(29.5)], 'wall');

    // north dividers (z 0..8)
    for (const x of [9, 18, 24, 30]) this.wallRun('z', x, 0.1, 7.9, [], x >= 24 && x <= 30 ? 'wallOffice' : 'wall');
    // south dividers (z 11..20)
    for (const x of [9, 18, 26]) this.wallRun('z', x, 11.1, 19.9, [], 'wall');

    // exterior: inner plaster skin + outer brick skin
    const northWins = [win(3), win(6.5), win(12), win(15.5), win(21), win(27), win(33)];
    const southWins = [win(3), win(6.5), win(12), win(15.5), win(29), win(33)];
    const exitOpening: Opening = { c: 22, w: 1.8, y0: 0, y1: 2.3 };
    this.wallRun('x', 0.05, 0, 36, northWins, 'wall', 0.1, H, false);
    this.wallRun('x', -0.1, -0.2, 36.2, northWins, 'brick', 0.2, H + 0.4, false);
    this.collision.add(-0.2, -0.2, 36.2, 0.1, true, 'wall');
    this.wallRun('x', 19.95, 0, 36, [...southWins, exitOpening], 'wall', 0.1, H, false);
    this.wallRun('x', 20.1, -0.2, 36.2, [...southWins, exitOpening], 'brick', 0.2, H + 0.4, false);
    this.collision.add(-0.2, 19.9, 21.1, 20.2, true, 'wall');
    this.collision.add(22.9, 19.9, 36.2, 20.2, true, 'wall');
    const endWins = [win(9.5, 1.6)];
    this.wallRun('z', 0.05, 0, 20, endWins, 'wall', 0.1, H, false);
    this.wallRun('z', -0.1, 0, 20, endWins, 'brick', 0.2, H + 0.4, false);
    this.wallRun('z', 35.95, 0, 20, endWins, 'wall', 0.1, H, false);
    this.wallRun('z', 36.1, 0, 20, endWins, 'brick', 0.2, H + 0.4, false);
    this.collision.add(-0.2, 0, 0.1, 20, true, 'wall');
    this.collision.add(35.9, 0, 36.2, 20, true, 'wall');

    // floor and ceiling (floor gets a second UV set for the baked lightmap)
    const floor = new THREE.PlaneGeometry(BUILDING.maxX, BUILDING.maxZ, 1, 1);
    floor.rotateX(-Math.PI / 2);
    floor.translate(BUILDING.maxX / 2, 0, BUILDING.maxZ / 2);
    this.worldUv(floor, 1.6, true);
    this.push('floor', floor);
    const ceil = new THREE.PlaneGeometry(BUILDING.maxX, BUILDING.maxZ);
    ceil.rotateX(Math.PI / 2);
    ceil.translate(BUILDING.maxX / 2, H, BUILDING.maxZ / 2);
    this.worldUv(ceil, 2, false);
    this.push('ceiling', ceil);
    // roof slab + parapet visible from the yard
    this.box(-0.3, 36.3, H, H + 0.45, -0.3, 20.3, 'concrete', 2);
    this.box(-0.3, 36.3, H + 0.45, H + 0.8, 20.05, 20.3, 'concrete', 2);

    // windows: frames, glass, sills
    const glass = new THREE.MeshStandardMaterial({
      color: 0x0d1626,
      roughness: 0.05,
      metalness: 0.6,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
    });
    this.materials.set('glass', glass);
    const addWindow = (axis: 'x' | 'z', fixed: number, o: Opening) => {
      const a = o.c - o.w / 2;
      const b = o.c + o.w / 2;
      const f = 0.05;
      if (axis === 'x') {
        this.box(a, b, o.y0 - 0.04, o.y0, fixed - 0.22, fixed + 0.12, 'sill', 1);
        this.box(a, a + f, o.y0, o.y1, fixed - 0.04, fixed + 0.04, 'trim', 1);
        this.box(b - f, b, o.y0, o.y1, fixed - 0.04, fixed + 0.04, 'trim', 1);
        this.box(o.c - f / 2, o.c + f / 2, o.y0, o.y1, fixed - 0.04, fixed + 0.04, 'trim', 1);
        this.box(a, b, o.y1 - f, o.y1, fixed - 0.04, fixed + 0.04, 'trim', 1);
        this.box(a, b, o.y0 + 1.05, o.y0 + 1.05 + f, fixed - 0.04, fixed + 0.04, 'trim', 1);
        const g = new THREE.PlaneGeometry(o.w, o.y1 - o.y0);
        g.translate(o.c, (o.y0 + o.y1) / 2, fixed);
        this.push('glass', g);
      } else {
        this.box(fixed - 0.12, fixed + 0.22, o.y0 - 0.04, o.y0, a, b, 'sill', 1);
        this.box(fixed - 0.04, fixed + 0.04, o.y0, o.y1, a, a + f, 'trim', 1);
        this.box(fixed - 0.04, fixed + 0.04, o.y0, o.y1, b - f, b, 'trim', 1);
        this.box(fixed - 0.04, fixed + 0.04, o.y1 - f, o.y1, a, b, 'trim', 1);
        this.box(fixed - 0.04, fixed + 0.04, o.y0 + 1.0, o.y0 + 1.0 + f, a, b, 'trim', 1);
        const g = new THREE.PlaneGeometry(o.w, o.y1 - o.y0);
        g.rotateY(Math.PI / 2);
        g.translate(fixed, (o.y0 + o.y1) / 2, o.c);
        this.push('glass', g);
      }
    };
    for (const o of northWins) addWindow('x', 0, o);
    for (const o of southWins) addWindow('x', 20, o);
    addWindow('z', 0, endWins[0]);
    addWindow('z', 36, endWins[0]);
    // radiators under windows
    for (const o of northWins) this.instance('Radiator', o.c, 0.2, 0, 0.15, [1.0, 0.6, 0.1]);
    for (const o of southWins) this.instance('Radiator', o.c, 19.8, Math.PI, 0.15, [1.0, 0.6, 0.1]);
  }

  private worldUv(g: THREE.BufferGeometry, scale: number, lightmapUv: boolean): void {
    const pos = g.attributes.position;
    const uv = g.attributes.uv;
    const uv1 = new Float32Array(pos.count * 2);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      uv.setXY(i, x / scale, z / scale);
      uv1[i * 2] = (x - BUILDING.minX) / (BUILDING.maxX - BUILDING.minX);
      uv1[i * 2 + 1] = 1 - (z - BUILDING.minZ) / (BUILDING.maxZ - BUILDING.minZ);
    }
    if (lightmapUv) g.setAttribute('uv1', new THREE.BufferAttribute(uv1, 2));
  }

  // ------------------------------------------------------------------ yard
  private buildYard(): void {
    const snow = new THREE.PlaneGeometry(70, 50, 1, 1);
    snow.rotateX(-Math.PI / 2);
    snow.translate(18, -0.01, 44);
    const uv = snow.attributes.uv;
    const pos = snow.attributes.position;
    for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / 4, pos.getZ(i) / 4);
    this.push('snow', snow);
    // shovelled path to the gate
    this.box(20.6, 23.4, -0.01, 0.012, 20.2, YARD.maxZ + 6, 'asphalt', 3);
    // yard boundary walls with brick and a concrete cap
    const ys = YARD;
    this.wallRun('z', ys.minX, ys.minZ, ys.maxZ, [], 'brick', 0.35, 2.7);
    this.wallRun('z', ys.maxX, ys.minZ, ys.maxZ, [], 'brick', 0.35, 2.7);
    this.wallRun('x', ys.maxZ, ys.minX, ys.maxX, [{ c: 22, w: 4, y0: 0, y1: 2.7 }], 'brick', 0.35, 2.7);
    this.box(ys.minX - 0.25, ys.minX + 0.25, 2.7, 2.85, ys.minZ, ys.maxZ, 'concrete');
    this.box(ys.maxX - 0.25, ys.maxX + 0.25, 2.7, 2.85, ys.minZ, ys.maxZ, 'concrete');
    this.box(ys.minX, 20, 2.7, 2.85, ys.maxZ - 0.25, ys.maxZ + 0.25, 'concrete');
    this.box(24, ys.maxX, 2.7, 2.85, ys.maxZ - 0.25, ys.maxZ + 0.25, 'concrete');
    // stop the player wandering into the street before the win trigger fires
    this.collision.add(18, ys.maxZ + 3, 26, ys.maxZ + 3.3, false, 'wall');
    this.collision.add(19.6, ys.maxZ, 19.9, ys.maxZ + 3, false, 'wall');
    this.collision.add(24.1, ys.maxZ, 24.4, ys.maxZ + 3, false, 'wall');

    // gate, open: the way out
    const gate = this.place('Gate', 22, ys.maxZ, 0, null);
    for (const leaf of ['GateLeafL', 'GateLeafR']) {
      const l = PropLibrary.child(gate, leaf);
      if (l) l.rotation.y = leaf.endsWith('L') ? 1.1 : -1.1;
    }

    // trees, benches, lamp posts
    const treeSpots: Array<[number, number]> = [[2, 26], [8, 36], [14, 24], [31, 25], [36, 35], [28, 38], [-1.5, 38]];
    for (const [x, z] of treeSpots) {
      this.place('Tree', x, z, this.rnd() * Math.PI * 2, [0.5, 0.5], 1.0 + this.rnd() * 0.3);
    }
    for (const [x, z, r] of [[10, 30, 0], [33, 30, Math.PI], [16, 38, Math.PI / 2]] as Array<[number, number, number]>) {
      this.place('Bench', x, z, r, [1.6, 0.6], 1, false);
    }
    // backdrop: Tehran skyline + Alborz mountains under the night sky
    const skyline = this.skylineTexture();
    const back = new THREE.Mesh(
      new THREE.PlaneGeometry(220, 55),
      new THREE.MeshBasicMaterial({ map: skyline, transparent: true, fog: false, depthWrite: false }),
    );
    back.position.set(18, 22, 120);
    back.rotation.y = Math.PI;
    back.renderOrder = -1;
    this.root.add(back);
    this.skyMaterials.push(back.material);
    const back2 = back.clone();
    back2.position.set(18, 22, -100);
    back2.rotation.y = 0;
    this.root.add(back2);
  }

  private skylineTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 2048;
    c.height = 512;
    const ctx = c.getContext('2d')!;
    const rnd = createSeededRandom(99);
    // mountains
    ctx.fillStyle = '#2a3550';
    ctx.beginPath();
    ctx.moveTo(0, 512);
    for (let x = 0; x <= 2048; x += 32) ctx.lineTo(x, 170 + Math.sin(x * 0.004) * 60 + Math.sin(x * 0.013) * 25 + rnd() * 10);
    ctx.lineTo(2048, 512);
    ctx.fill();
    // apartment blocks with a few lit windows
    for (let x = 0; x < 2048; ) {
      const w = 60 + rnd() * 120;
      const h = 90 + rnd() * 200;
      ctx.fillStyle = `rgb(${10 + rnd() * 8},${12 + rnd() * 8},${20 + rnd() * 10})`;
      ctx.fillRect(x, 512 - h, w, h);
      for (let wy = 512 - h + 10; wy < 500; wy += 16) {
        for (let wx = x + 6; wx < x + w - 8; wx += 14) {
          if (rnd() < 0.07) {
            ctx.fillStyle = rnd() < 0.7 ? 'rgba(255,200,120,0.85)' : 'rgba(170,200,255,0.7)';
            ctx.fillRect(wx, wy, 6, 8);
          }
        }
      }
      x += w + rnd() * 10;
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  // ------------------------------------------------------------- furniture
  /** Clone and place a prop. footprint [w,d] adds collision + baked contact shadow. */
  private place(
    name: string,
    x: number,
    z: number,
    yaw: number,
    footprint: [number, number] | null,
    scale = 1,
    blocksSight = false,
    y = 0,
  ): THREE.Object3D {
    const o = this.props.clone(name, footprint ? [footprint[0], 0.8, footprint[1]] : [0.4, 0.4, 0.4]);
    o.position.set(x, y, z);
    o.rotation.y = yaw;
    o.scale.setScalar(scale);
    if (DYNAMIC_PROPS.has(name)) this.root.add(o);
    else this.staticGroup.add(o);
    if (footprint) this.footprintBox(x, z, yaw, footprint[0] * scale, footprint[1] * scale, blocksSight, y < 0.5);
    return o;
  }

  /** Repeated prop rendered through instancing. */
  private instance(name: string, x: number, z: number, yaw: number, y = 0, footprint: [number, number, number] | null = null, blocksSight = false): void {
    const m = new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw),
      new THREE.Vector3(1, 1, 1),
    );
    const list = this.instances.get(name) ?? [];
    list.push(m);
    this.instances.set(name, list);
    if (footprint && y < 0.5) this.footprintBox(x, z, yaw, footprint[0], footprint[2], blocksSight, true);
  }

  private footprintBox(x: number, z: number, yaw: number, w: number, d: number, blocksSight: boolean, shadow: boolean): Box2 {
    const c = Math.abs(Math.cos(yaw));
    const s = Math.abs(Math.sin(yaw));
    const hw = (w * c + d * s) / 2;
    const hd = (w * s + d * c) / 2;
    if (shadow) this.footprints.push({ x, z, w: hw * 2, d: hd * 2, strength: blocksSight ? 0.55 : 0.4 });
    return this.collision.add(x - hw, z - hd, x + hw, z + hd, blocksSight, 'prop');
  }

  private flushInstances(): void {
    for (const [name, mats] of this.instances) {
      const template = this.props.clone(name, [0.8, 0.8, 0.6]);
      const g = buildInstanced(template, mats, name !== 'CeilingLight');
      this.root.add(g);
    }
    this.instances.clear();
  }

  /** Wall sign. `grow` enlarges the board so text has room; pass 1 for signs on small surfaces. */
  private sign(text: string[], x: number, y: number, z: number, yaw: number, w0: number, h0: number, opts: Parameters<typeof T.textSign>[1] = {}, grow = 1.3): THREE.Mesh {
    const w = w0 * grow;
    const h = h0 * Math.min(grow, 1.25);
    const tex = T.textSign(text, { w: Math.round(w * 400), h: Math.round(h * 400), ...opts });
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ map: tex, roughness: 0.85 }));
    m.position.set(x, y, z);
    m.rotation.y = yaw;
    this.root.add(m);
    return m;
  }

  private furnish(): void {
    const PI = Math.PI;
    // ---------------- classrooms: desks face the board on the west wall
    const classroom = (rx: number, rz: number, flip: boolean, board: string[]) => {
      // rx = room minX, rz = room minZ. Board on west wall (x = rx + 0.1), students face -X.
      const zMid = rz + 4.5 - (flip ? 0 : 0.5);
      this.place('Blackboard', rx + 0.1, zMid, PI / 2, null, 1, false, 0.9);
      const boardTex = T.chalkboardTexture(board);
      const boardFace = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 1.12), new THREE.MeshStandardMaterial({ map: boardTex, roughness: 0.9 }));
      boardFace.position.set(rx + 0.16, 1.5, zMid);
      boardFace.rotation.y = PI / 2;
      this.root.add(boardFace);
      this.place('TeacherDesk', rx + 1.6, zMid - 2.4, PI / 2, [1.2, 0.6]);
      this.place('Chair', rx + 1.0, zMid - 2.4, PI / 2, null);
      const rows = flip ? [rz + 2.6, rz + 4.9, rz + 7.2] : [rz + 1.5, rz + 3.8, rz + 6.1];
      for (const z of rows) for (const x of [rx + 3.3, rx + 5.3, rx + 7.3]) this.instance('SchoolDesk', x, z, PI / 2, 0, [1.2, 0.8, 0.9]);
      this.instance('TrashBin', rx + 0.5, rz + (flip ? 8.5 : 0.5), 0, 0);
    };
    classroom(0, 0, false, TEXT.signs.boardClassA);
    classroom(9, 0, false, TEXT.signs.boardClassB);
    classroom(0, 11, true, TEXT.signs.boardClassC);
    const ceilingLights: Array<[number, number]> = [
      [3, 4], [6, 4], [12, 4], [15, 4], [21, 4], [27, 4], [33, 4],
      [3, 15.5], [6, 15.5], [12, 15.5], [15, 15.5], [22, 15.5], [31, 15.5],
      [3, 9.5], [9, 9.5], [15, 9.5], [21, 9.5], [27, 9.5], [33, 9.5],
    ];
    for (const [x, z] of ceilingLights) this.instance('CeilingLight', x, z, PI / 2, H - 0.08);

    // ---------------- lab
    for (const z of [2.5, 5.2]) this.place('TeacherDesk', 21, z, 0, [1.2, 0.6]);
    this.place('Bookshelf', 23.6, 1.2, -PI / 2, [1.0, 0.35], 1, true);
    this.place('FileCabinet', 18.45, 6.8, PI / 2, [0.5, 0.6], 1, true);
    this.sign(TEXT.signs.labWarning, 18.12, 1.9, 3.5, PI / 2, 1.4, 0.8, { bg: '#e8d23a', fg: '#151515', border: '#151515' });
    this.sign(TEXT.signs.periodicTable, 23.88, 1.8, 4.5, -PI / 2, 1.6, 0.9, { bg: '#dfe7ee', fg: '#203040', border: '#4a6a8a' });

    // ---------------- Sediq's office (exit key on the desk)
    this.place('OfficeDesk', 27, 3.0, 0, [1.6, 0.8]);
    this.place('Chair', 27, 2.2, 0, null);
    this.place('FileCabinet', 24.45, 1.0, PI / 2, [0.5, 0.6], 1, true);
    this.place('FileCabinet', 24.45, 1.65, PI / 2, [0.5, 0.6], 1, true);
    this.place('Bookshelf', 29.6, 2.0, -PI / 2, [1.0, 0.35], 1, true);
    this.place('WallClock', 27, 0.12, 0, null, 1, false, 2.6);
    this.sign(TEXT.signs.deskPlate, 27.0, 0.86, 3.35, 0, 0.4, 0.1, { bg: '#2b2b2b', fg: '#e8c66a' }, 1);
    this.sign(TEXT.signs.officeMotto, 24.12, 2.2, 5.2, Math.PI / 2, 1.6, 0.4, { bg: '#f3efe2', fg: '#3a2a20', border: '#6b5040' });

    // ---------------- secretary
    this.place('OfficeDesk', 33, 3.5, 0, [1.6, 0.8]);
    this.place('Chair', 33, 2.7, 0, null);
    for (const z of [1.0, 1.65, 2.3]) this.place('FileCabinet', 35.55, z, -PI / 2, [0.5, 0.6], 1, true);

    // ---------------- prayer room / library
    for (const x of [10.5, 12, 13.5, 15]) this.place('Bookshelf', x, 19.6, PI, [1.0, 0.35], 1, true);
    const rug = new THREE.Mesh(new THREE.PlaneGeometry(5.5, 4.2), new THREE.MeshStandardMaterial({ map: this.rugTexture(), roughness: 1 }));
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(13.5, 0.006, 15.2);
    rug.receiveShadow = true;
    this.root.add(rug);
    this.place('TeacherDesk', 16.6, 12.6, PI, [1.2, 0.6]);

    // ---------------- teachers' room: long meeting table from teacher desks
    for (const x of [29.2, 30.4, 31.6, 32.8]) this.place('TeacherDesk', x, 15.5, 0, [1.2, 0.6]);
    for (const x of [29.2, 30.4, 31.6, 32.8]) {
      this.place('Chair', x, 14.7, 0, null);
      this.place('Chair', x, 16.3, PI, null);
    }
    this.place('Bookshelf', 35.6, 13.2, -PI / 2, [1.0, 0.35], 1, true);
    this.place('WaterCooler', 26.5, 19.5, PI, [0.4, 0.4]);
    this.place('NoticeBoard', 31, 19.85, PI, null, 1, false, 1.0);
    this.sign(TEXT.signs.examSchedule, 33.8, 1.7, 19.88, PI, 1.0, 0.7, { bg: '#fbf6e6', fg: '#2a2a2a', border: '#8a3030' });

    // ---------------- lobby
    this.sign(TEXT.signs.schoolName, 22, 2.62, 11.12, 0, 3.4, 0.5, { bg: '#123a5a', fg: '#f1e6c6', border: '#c8a85a' });
    this.place('WaterCooler', 18.5, 12.2, PI / 2, [0.4, 0.4]);
    this.place('Bench', 25.4, 16, -PI / 2, [1.6, 0.5]);
    const exitSign = this.sign(TEXT.signs.exit, 22, 2.5, 19.86, PI, 0.6, 0.22, { bg: '#0d7a3a', fg: '#e9ffef' });
    (exitSign.material as THREE.MeshStandardMaterial).emissive = new THREE.Color(0x1aff6a);
    (exitSign.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.6;
    (exitSign.material as THREE.MeshStandardMaterial).emissiveMap = (exitSign.material as THREE.MeshStandardMaterial).map;

    // ---------------- corridor decor
    this.sign(TEXT.signs.silence, 11, 2.3, 8.11, 0, 1.2, 0.35, { bg: '#f5efdc', fg: '#7a1f1f', border: '#7a1f1f' });
    this.sign(TEXT.signs.studentOfMonth, 24.8, 1.8, 10.89, PI, 1.1, 0.7, { bg: '#fffaf0', fg: '#1f3a5a', border: '#c8a040' });
    this.sign(TEXT.signs.noEntry, 28.6, 1.6, 8.11, 0, 0.7, 0.45, { bg: '#fff', fg: '#a01010', border: '#a01010' });
    this.place('NoticeBoard', 3.5, 10.85, PI, null, 1, false, 1.0);
    this.place('WallClock', 18.5, 8.12, 0, null, 1, false, 2.55);
    this.place('TrashBin', 34.8, 10.6, 0, null);

    // room name plates above each door (corridor side)
    const plates: Array<[string, number, number, number]> = [
      [TEXT.doors.d_classA, 6.5, 8.11, 0], [TEXT.doors.d_classB, 15.5, 8.11, 0], [TEXT.doors.d_lab, 21.5, 8.11, 0],
      [TEXT.doors.d_office, 27.5, 8.11, 0], [TEXT.doors.d_secretary, 33.5, 8.11, 0],
      [TEXT.doors.d_classC, 6.5, 10.89, PI], [TEXT.doors.d_prayer, 12.5, 10.89, PI], [TEXT.doors.d_teachers, 29.5, 10.89, PI],
    ];
    for (const [t, x, z, r] of plates) this.sign([t], x, 2.42, z, r, 0.9, 0.22, { bg: '#1d3b33', fg: '#f3ead2' });

    // ---------------- doors
    const doorDefs: Array<[string, string, number, number, number, string | null]> = [
      ['d_classA', TEXT.doors.d_classA, 6.5, 8, 0, null],
      ['d_classB', TEXT.doors.d_classB, 15.5, 8, 0, null],
      ['d_lab', TEXT.doors.d_lab, 21.5, 8, 0, null],
      ['d_office', TEXT.doors.d_office, 27.5, 8, 0, KEY_OFFICE],
      ['d_secretary', TEXT.doors.d_secretary, 33.5, 8, 0, null],
      ['d_classC', TEXT.doors.d_classC, 6.5, 11, PI, null],
      ['d_prayer', TEXT.doors.d_prayer, 12.5, 11, PI, null],
      ['d_teachers', TEXT.doors.d_teachers, 29.5, 11, PI, null],
    ];
    for (const [id, label, x, z, yaw, lock] of doorDefs) this.addDoor(id, label, x, z, yaw, lock);

    // ---------------- exit door
    const exit = this.place('ExitDoor', 22, 20, PI, null);
    const blocker = this.collision.add(21.1, 19.85, 22.9, 20.2, true, 'door');
    this.exitDoor = new ExitDoor(PropLibrary.child(exit, 'ExitLeafL'), PropLibrary.child(exit, 'ExitLeafR'), blocker, new THREE.Vector3(22, 1.2, 19.8));
    this.interactables.push(this.exitDoor);

    // ---------------- lockers (hiding spots)
    const lockerDefs: Array<[number, number, number]> = [
      [2.2, 8.4, 0], [2.85, 8.4, 0], [11.2, 8.4, 0], [11.85, 8.4, 0], [24.6, 8.4, 0], [25.25, 8.4, 0], [31.2, 8.4, 0],
      [3.4, 10.6, PI], [4.05, 10.6, PI], [15.2, 10.6, PI], [15.85, 10.6, PI], [33.6, 10.6, PI],
      [18.4, 14.4, PI / 2], [18.4, 15.05, PI / 2], [25.6, 13.0, -PI / 2],
      [8.55, 2.0, -PI / 2], [35.55, 17.5, -PI / 2],
    ];
    lockerDefs.forEach(([x, z, yaw], i) => {
      const o = this.place('Locker', x, z, yaw, [0.6, 0.5], 1, true);
      const locker = new Locker(`locker_${i}`, o, PropLibrary.child(o, 'LockerDoor'), yaw);
      this.lockers.push(locker);
      this.interactables.push(locker);
    });

    // ---------------- keys
    const officeKeySpots: Array<[number, number, number]> = [
      [30.4, 0.79, 15.4], [16.6, 0.79, 12.5], [33.0, 0.79, 3.4],
    ];
    const spot = officeKeySpots[Math.floor(this.rnd() * officeKeySpots.length)];
    this.addKey(KEY_OFFICE, TEXT.keys.office.pickup, spot[0], spot[1], spot[2], 0xffc04a);
    this.addKey(KEY_EXIT, TEXT.keys.exit.pickup, 27.3, 0.79, 3.1, 0xff4a3a);
    this.phone = this.addPhone(27.3, 0.79, 3.1);

    // ---------------- notes (lore / hints)
    this.addNote('note_start', TEXT.notes.note_start, 3.3, 0.8, 3.8);

    // patrol points
    const pp: Array<[number, number]> = [
      [2, 9.5], [12, 9.5], [22, 9.5], [34, 9.5], [4.5, 4.4], [13.5, 4.4], [21, 4], [27, 5.5], [33, 5.5],
      [4.5, 15.5], [13.5, 15.5], [22, 15.5], [31, 13.2], [31, 18],
    ];
    for (const [x, z] of pp) this.patrolPoints.push(new THREE.Vector3(x, 0, z));
  }

  private addDoor(id: string, label: string, x: number, z: number, yaw: number, lock: string | null): void {
    const o = this.place('Door', x, z, yaw, null);
    let leaf = PropLibrary.child(o, 'DoorLeaf');
    if (!leaf) {
      // procedural fallback leaf hinged on the left edge
      leaf = new THREE.Group();
      const slab = new THREE.Mesh(new THREE.BoxGeometry(0.92, 2.08, 0.045), new THREE.MeshStandardMaterial({ color: 0x6b4a2f, roughness: 0.6 }));
      slab.position.set(0.46, 1.04, 0);
      slab.castShadow = true;
      leaf.add(slab);
      leaf.position.set(-0.46, 0, 0);
      o.add(leaf);
    }
    const blocker = this.collision.add(x - 0.5, z - 0.08, x + 0.5, z + 0.08, true, 'door');
    const d = new Door(id, label, leaf, blocker, 1, new THREE.Vector3(x, 1.1, z), lock);
    this.doors.push(d);
    this.interactables.push(d);
  }

  private addKey(id: string, label: string, x: number, y: number, z: number, color: number): void {
    const o = this.props.clone('Key', [0.08, 0.02, 0.03], 0xc8a040);
    o.position.set(x, y + 0.03, z);
    o.scale.setScalar(1.6);
    this.root.add(o);
    const glow = this.addGlow(o.position, color);
    const k = new KeyPickup(id, label, o, glow);
    this.keys.push(k);
    this.interactables.push(k);
  }

  private addGlow(pos: THREE.Vector3, color: number): THREE.Sprite {
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: T.glowSprite('255,200,120'), color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    glow.position.copy(pos);
    glow.scale.setScalar(0.5);
    this.root.add(glow);
    return glow;
  }

  /** The player's phone, lying on Sediq's desk (phone mode only). */
  private addPhone(x: number, y: number, z: number): KeyPickup {
    const o = new THREE.Group();
    const phone = buildPhone();
    phone.rotation.x = -Math.PI / 2;
    o.add(phone);
    o.position.set(x, y + 0.03, z);
    this.root.add(o);
    const p = new KeyPickup(PHONE, TEXT.phoneMode.prompts.phoneTake, o, this.addGlow(o.position, 0x7ab8ff), 'phone');
    p.setActive(false);
    this.interactables.push(p);
    return p;
  }

  private addNote(id: string, text: string, x: number, y: number, z: number): void {
    const paper = new THREE.Mesh(new THREE.PlaneGeometry(0.21, 0.29), new THREE.MeshStandardMaterial({ map: T.textSign(['…'], { w: 128, h: 176, bg: '#f4efe0', fg: '#333' }), roughness: 0.9 }));
    paper.rotation.x = -Math.PI / 2;
    paper.rotation.z = 0.3;
    paper.position.set(x, y + 0.005, z);
    this.root.add(paper);
    this.interactables.push(new Note(id, text, new THREE.Vector3(x, y, z)));
  }

  private rugTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 512;
    c.height = 400;
    const ctx = c.getContext('2d')!;
    ctx.fillStyle = '#6a1a1e';
    ctx.fillRect(0, 0, 512, 400);
    ctx.strokeStyle = '#d8b46a';
    ctx.lineWidth = 10;
    ctx.strokeRect(20, 20, 472, 360);
    ctx.strokeStyle = '#1e3a5a';
    ctx.lineWidth = 16;
    ctx.strokeRect(44, 44, 424, 312);
    ctx.fillStyle = '#d8b46a';
    ctx.beginPath();
    ctx.ellipse(256, 200, 110, 70, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#6a1a1e';
    ctx.beginPath();
    ctx.ellipse(256, 200, 80, 48, 0, 0, Math.PI * 2);
    ctx.fill();
    const rnd = createSeededRandom(7);
    for (let i = 0; i < 4000; i++) {
      ctx.fillStyle = `rgba(0,0,0,${rnd() * 0.15})`;
      ctx.fillRect(rnd() * 512, rnd() * 400, 2, 2);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }

  // ------------------------------------------------- baked floor lighting
  /**
   * Bake contact shadows (aoMap) and static light pools (lightMap) for the
   * floor into two canvases, sampled through the floor's uv1 set.
   */
  private bakeFloorLight(): void {
    const ppm = this.quality === 'low' ? 16 : 28;
    const W = Math.round((BUILDING.maxX - BUILDING.minX) * ppm);
    const D = Math.round((BUILDING.maxZ - BUILDING.minZ) * ppm);
    const mk = () => {
      const c = document.createElement('canvas');
      c.width = W;
      c.height = D;
      return [c, c.getContext('2d')!] as const;
    };
    const [aoC, ao] = mk();
    const [lmC, lm] = mk();
    ao.fillStyle = '#fff';
    ao.fillRect(0, 0, W, D);
    lm.fillStyle = '#000';
    lm.fillRect(0, 0, W, D);
    const px = (x: number) => (x - BUILDING.minX) * ppm;
    const pz = (z: number) => (z - BUILDING.minZ) * ppm;
    const softRect = (ctx: CanvasRenderingContext2D, x0: number, z0: number, x1: number, z1: number, spread: number, rgb: string, alpha: number) => {
      const layers = 8;
      for (let i = layers; i >= 1; i--) {
        const g = (spread * i) / layers;
        ctx.fillStyle = `rgba(${rgb},${alpha / layers})`;
        ctx.fillRect(px(x0 - g), pz(z0 - g), (x1 - x0 + g * 2) * ppm, (z1 - z0 + g * 2) * ppm);
      }
    };
    // contact shadow along every wall
    for (const b of this.collision.boxes) {
      if (b.tag !== 'wall') continue;
      softRect(ao, b.minX, b.minZ, b.maxX, b.maxZ, 0.45, '0,0,0', 0.55);
    }
    for (const f of this.footprints) {
      softRect(ao, f.x - f.w / 2, f.z - f.d / 2, f.x + f.w / 2, f.z + f.d / 2, 0.3, '0,0,0', f.strength);
    }
    // light pools
    const pool = (x: number, z: number, r: number, rgb: string, a: number) => {
      const g = lm.createRadialGradient(px(x), pz(z), 0, px(x), pz(z), r * ppm);
      g.addColorStop(0, `rgba(${rgb},${a})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      lm.fillStyle = g;
      lm.fillRect(px(x - r), pz(z - r), r * 2 * ppm, r * 2 * ppm);
    };
    // moonlight through windows (cast toward north from south windows, toward room from north)
    const moonPatch = (x: number, z: number, dz: number) => {
      lm.fillStyle = 'rgba(70,95,150,0.45)';
      lm.beginPath();
      lm.moveTo(px(x - 0.85), pz(z));
      lm.lineTo(px(x + 0.85), pz(z));
      lm.lineTo(px(x + 1.1), pz(z + dz));
      lm.lineTo(px(x - 0.6), pz(z + dz));
      lm.closePath();
      lm.fill();
    };
    for (const x of [3, 6.5, 12, 15.5, 29, 33]) moonPatch(x, 19.9, -2.4);
    for (const x of [3, 6.5, 12, 15.5, 21, 27, 33]) moonPatch(x, 0.1, 1.2);
    pool(27, 3.0, 2.2, '255,170,90', 0.55); // desk lamp in the office
    pool(22, 19.2, 2.5, '40,255,120', 0.35); // exit sign
    pool(9, 9.5, 2.6, '190,215,255', 0.4);
    pool(27, 9.5, 2.6, '190,215,255', 0.4);
    pool(22, 15.5, 3.2, '255,205,150', 0.35);
    const aoTex = new THREE.CanvasTexture(aoC);
    const lmTex = new THREE.CanvasTexture(lmC);
    for (const t of [aoTex, lmTex]) {
      t.channel = 1;
      t.flipY = true;
    }
    lmTex.colorSpace = THREE.SRGBColorSpace;
    const floor = this.mat('floor') as THREE.MeshStandardMaterial;
    floor.aoMap = aoTex;
    floor.aoMapIntensity = 1;
    floor.lightMap = lmTex;
    floor.lightMapIntensity = FLOOR_LIGHT;
    floor.needsUpdate = true;
    // contact shadows also darken direct light a little: multiply via a shadow decal mesh
    const decal = new THREE.Mesh(
      new THREE.PlaneGeometry(BUILDING.maxX, BUILDING.maxZ),
      new THREE.MeshBasicMaterial({ map: aoTex, transparent: true, blending: THREE.MultiplyBlending, premultipliedAlpha: true, depthWrite: false }),
    );
    // multiply decal reads uv (not uv1); give it its own texture copy on channel 0
    const aoTex0 = aoTex.clone();
    aoTex0.channel = 0;
    aoTex0.needsUpdate = true;
    (decal.material as THREE.MeshBasicMaterial).map = aoTex0;
    decal.rotation.x = -Math.PI / 2;
    decal.position.set(BUILDING.maxX / 2, 0.004, BUILDING.maxZ / 2);
    decal.renderOrder = 1;
    this.root.add(decal);
  }

  // ---------------------------------------------------------------- lights
  private buildLights(): void {
    const hemi = new THREE.HemisphereLight(0x34466e, 0x0d0d12, HEMI);
    this.hemi = hemi;
    this.root.add(hemi);
    const amb = new THREE.AmbientLight(0x1c2640, AMBIENT);
    this.ambient = amb;
    this.root.add(amb);

    this.moonBase = this.quality === 'low' ? 0.5 : 0.9;
    const moon = new THREE.DirectionalLight(0x9fb6e6, this.moonBase);
    moon.position.set(8, 30, 55);
    moon.target.position.set(18, 0, 14);
    moon.castShadow = this.quality !== 'low';
    const sm = this.quality === 'high' ? 2048 : 1024;
    // static world: render the moon shadow map once, not every frame
    moon.shadow.autoUpdate = false;
    moon.shadow.needsUpdate = true;
    moon.shadow.mapSize.set(sm, sm);
    const cam = moon.shadow.camera;
    cam.left = -28;
    cam.right = 28;
    cam.top = 28;
    cam.bottom = -28;
    cam.near = 5;
    cam.far = 90;
    moon.shadow.bias = -0.0008;
    moon.shadow.normalBias = 0.03;
    this.root.add(moon, moon.target);
    this.moon = moon;

    const point = (x: number, y: number, z: number, color: number, intensity: number, dist: number, flicker: boolean) => {
      const l = new THREE.PointLight(color, intensity, dist, 2);
      l.position.set(x, y, z);
      this.root.add(l);
      this.lights.push({ light: l, base: intensity, phase: this.rnd() * 10, flicker });
      return l;
    };
    // few dynamic lights: every extra point light costs on every pixel. Static pools are baked into the floor lightmap.
    point(9, H - 0.25, 9.5, 0xcfe0ff, 8, 10, true);
    point(27, H - 0.25, 9.5, 0xcfe0ff, 8, 10, false);
    point(22, H - 0.3, 15.5, 0xffd2a0, 6, 9, false);
    point(27, 1.15, 3.0, 0xffa860, 2.2, 5, false);
    if (this.quality !== 'low') point(22, 4.2, 31, 0xffa24a, 26, 20, false);
  }

  // ------------------------------------------------------- static batching
  /** Bake every static prop mesh into world space and merge by material: hundreds of draw calls become a few dozen. */
  private mergeStatic(): void {
    this.staticGroup.updateMatrixWorld(true);
    const buckets = new Map<string, { mat: THREE.Material; geos: THREE.BufferGeometry[] }>();
    this.staticGroup.traverse((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || Array.isArray(m.material)) return;
      const g = m.geometry.clone();
      g.applyMatrix4(m.matrixWorld);
      for (const name of Object.keys(g.attributes)) if (!['position', 'normal', 'uv'].includes(name)) g.deleteAttribute(name);
      const geo = g.index ? g.toNonIndexed() : g;
      if (!geo.attributes.uv) geo.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
      if (!geo.attributes.normal) geo.computeVertexNormals();
      const key = m.material.uuid;
      const b = buckets.get(key) ?? { mat: m.material, geos: [] };
      b.geos.push(geo);
      buckets.set(key, b);
    });
    for (const { mat, geos } of buckets.values()) {
      const merged = mergeGeometries(geos, false);
      if (!merged) continue;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      this.root.add(mesh);
    }
    this.staticGroup.clear();
  }

  // ------------------------------------------------------------------- nav  /** Auto-generate a 1 m walk grid (doors treated as open) and link neighbours with a clear path. */
  private buildNav(): void {
    const doorBoxes = this.collision.boxes.filter((b) => b.tag === 'door');
    doorBoxes.forEach((b) => (b.enabled = false));
    const r = 0.32;
    const ok = (x: number, z: number) => {
      for (const s of this.npcSpots) if (Math.hypot(x - s.pos.x, z - s.pos.z) < 0.7) return false;
      for (const b of this.collision.boxes) {
        if (!b.enabled) continue;
        if (x > b.minX - r && x < b.maxX + r && z > b.minZ - r && z < b.maxZ + r) return false;
      }
      return true;
    };
    const id = (x: number, z: number) => `${x.toFixed(1)}:${z.toFixed(1)}`;
    const xs: number[] = [];
    const zs: number[] = [];
    for (let x = 0.5; x < 36; x += 1) xs.push(x);
    for (let z = 0.5; z < 20; z += 1) zs.push(z);
    // yard (coarser and only near the building / path)
    const yardPts: Array<[number, number]> = [];
    for (let x = 16.5; x <= 27.5; x += 1) for (let z = 20.5; z <= 24.5; z += 1) yardPts.push([x, z]);
    const pts: Array<[number, number]> = [];
    for (const x of xs) for (const z of zs) pts.push([x, z]);
    pts.push(...yardPts);
    for (const [x, z] of pts) {
      if (!ok(x, z)) continue;
      this.nav.add(id(x, z), x, z, roomAt(x, z)?.id ?? 'none');
    }
    for (const n of this.nav.nodes.values()) {
      for (const [dx, dz] of [[1, 0], [0, 1], [1, 1], [1, -1]]) {
        const other = this.nav.nodes.get(id(n.x + dx, n.z + dz));
        if (!other) continue;
        if (this.collision.clearPath(n.x, n.z, other.x, other.z, 0.22)) this.nav.link(n.id, other.id);
      }
    }
    doorBoxes.forEach((b) => (b.enabled = true));
  }

  update(dt: number, time: number): void {
    for (const it of this.interactables) it.update(dt);
    // only the normal night lighting flickers
    for (const l of this.lights) {
      if (!l.flicker || this.lighting !== 'normal') continue;
      const t = time + l.phase;
      const burst = Math.sin(t * 0.7) > 0.75;
      const v = burst ? (Math.sin(t * 53) * Math.sin(t * 31) > 0 ? 1 : 0.05) : 0.92 + Math.sin(t * 120) * 0.04;
      l.light.intensity = l.base * v;
    }
  }
}
