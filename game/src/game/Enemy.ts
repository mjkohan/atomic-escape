import * as THREE from 'three';
import type { GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { clone as skeletonClone } from 'three/addons/utils/SkeletonUtils.js';
import type { EnemyDefinition, VoiceLine } from '../content/enemies';
import type { Level } from '../world/Level';
import type { Locker } from '../world/Interactables';
import type { NavNode } from '../world/NavGraph';
import type { Player } from './Player';
import { standInFigure } from './figure';

export type EnemyStateName = 'wander' | 'patrol' | 'investigate' | 'alert' | 'chase' | 'search' | 'hunt' | 'catch';

export interface EnemyContext {
  level: Level;
  player: Player;
  /** 0..100: Anti-Revolutionary Meter, or the exposure counter in phone mode. */
  meter: number;
  /** True once the player holds any key (or the phone, in phone mode): until then the enemy only wanders and talks. */
  hunting: boolean;
  rnd: () => number;
}

export interface EnemyEvents {
  bark(enemy: Enemy, line: VoiceLine): void;
  footstep(enemy: Enemy, running: boolean): void;
  stateChanged(enemy: Enemy, from: EnemyStateName, to: EnemyStateName): void;
  doorOpened(enemy: Enemy): void;
  lockerChecked(enemy: Enemy, locker: Locker, found: boolean): void;
  caught(enemy: Enemy): void;
}

/** A state in the enemy brain. New behaviours implement this and register in Enemy.states. */
export interface EnemyState {
  readonly name: EnemyStateName;
  enter(e: Enemy, ctx: EnemyContext): void;
  update(e: Enemy, ctx: EnemyContext, dt: number): void;
  exit?(e: Enemy, ctx: EnemyContext): void;
}

type AnimName = 'Idle' | 'Walk' | 'Run' | 'TurnLeft' | 'TurnRight' | 'Search' | 'Catch';

const LIGHT_GRACE = 3;

const tmpV = new THREE.Vector3();

export class Enemy {
  readonly root = new THREE.Group();
  readonly position = new THREE.Vector3();
  yaw = 0;
  state!: EnemyState;
  stateTime = 0;
  /** Last place the player was seen or heard. */
  readonly lastKnown = new THREE.Vector3();
  readonly lastKnownVel = new THREE.Vector3();
  timeSinceSeen = 999;
  seesPlayer = false;
  /** Locker the enemy saw the player climb into. */
  sawHideIn: Locker | null = null;
  speed = 0;
  private path: NavNode[] = [];
  private pathIndex = 0;
  private pathGoal = new THREE.Vector3();
  private repathTimer = 0;
  private stuckTimer = 0;
  private lastProgressPos = new THREE.Vector3();
  private mixer: THREE.AnimationMixer | null = null;
  private readonly actions = new Map<string, THREE.AnimationAction>();
  private currentAnim = '';
  private procedural: THREE.Group | null = null;
  private stepAccum = 0;
  private barkCooldown = 6;
  private turnAnimTimer = 0;
  /** Seconds before a light-sensing enemy reacts after the blackout, so the player can move away. */
  private grace = LIGHT_GRACE;
  readonly states: Record<EnemyStateName, EnemyState>;
  /** Eye height for sight lines. */
  readonly eyeHeight = 1.7;

  constructor(
    readonly def: EnemyDefinition,
    gltf: GLTF | null,
    private readonly events: EnemyEvents,
  ) {
    this.root.name = `enemy_${def.id}`;
    if (gltf) this.setupModel(gltf);
    else this.setupProcedural();
    this.states = {
      wander: new WanderState(),
      patrol: new PatrolState(),
      investigate: new InvestigateState(),
      alert: new AlertState(),
      chase: new ChaseState(),
      search: new SearchState(),
      hunt: new HuntState(),
      catch: new CatchState(),
    };
  }

  private setupModel(gltf: GLTF): void {
    const model = skeletonClone(gltf.scene);
    model.scale.setScalar(this.def.scale);
    model.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = true;
        m.receiveShadow = true;
        m.frustumCulled = false;
      }
    });
    this.root.add(model);
    this.mixer = new THREE.AnimationMixer(model);
    for (const clip of gltf.animations) {
      const name = clip.name.replace(/\|.*$/, '');
      const action = this.mixer.clipAction(clip);
      if (name === 'Catch' || name === 'TurnLeft' || name === 'TurnRight') {
        action.setLoop(THREE.LoopOnce, 1);
        action.clampWhenFinished = true;
      }
      this.actions.set(name, action);
    }
  }

  /** Fallback only used if the GLB is missing. */
  private setupProcedural(): void {
    this.procedural = standInFigure(this.def.tint);
    this.root.add(this.procedural);
  }

  spawn(pos: THREE.Vector3, ctx: EnemyContext): void {
    this.position.copy(pos);
    this.root.position.copy(pos);
    this.lastProgressPos.copy(pos);
    this.timeSinceSeen = 999;
    this.grace = LIGHT_GRACE;
    this.sawHideIn = null;
    this.path = [];
    this.barkCooldown = 8 + ctx.rnd() * 6;
    this.state = ctx.hunting ? this.states.patrol : this.states.wander;
    this.stateTime = 0;
    this.state.enter(this, ctx);
    this.play('Idle', 0);
  }

  setState(name: EnemyStateName, ctx: EnemyContext): void {
    const next = this.states[name];
    if (next === this.state) return;
    const from = this.state.name;
    this.state.exit?.(this, ctx);
    this.state = next;
    this.stateTime = 0;
    next.enter(this, ctx);
    this.events.stateChanged(this, from, name);
  }

  // ----------------------------------------------------------- perception
  canSee(ctx: EnemyContext): boolean {
    const p = ctx.player;
    if (p.hiddenIn) return false;
    if (this.def.sensesLightOnly && (!p.lightActive || this.grace > 0)) return false;
    const dx = p.position.x - this.position.x;
    const dz = p.position.z - this.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.4) return true;
    let range = this.def.sightRange;
    if (p.flashlightOn) range += 7;
    if (p.studying) range *= 0.6;
    if (ctx.meter > 70) range += 4;
    if (dist > range) return false;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const cos = (dx * fx + dz * fz) / Math.max(dist, 1e-4);
    const half = THREE.MathUtils.degToRad(this.def.sightHalfAngle + (this.state.name === 'chase' ? 30 : 0));
    if (cos < Math.cos(half)) return false;
    return ctx.level.collision.lineOfSight(this.position.x, this.position.z, p.position.x, p.position.z);
  }

  /** Hear a noise at pos with the given radius. Returns true if it reacted. */
  hear(pos: THREE.Vector3, radius: number, ctx: EnemyContext): boolean {
    if (!ctx.hunting) return false;
    const d = Math.hypot(pos.x - this.position.x, pos.z - this.position.z);
    if (d > radius * this.def.hearingMultiplier) return false;
    const n = this.state.name;
    if (n === 'chase' || n === 'catch' || n === 'alert') return false;
    // walls muffle sound
    const muffled = !ctx.level.collision.lineOfSight(this.position.x, this.position.z, pos.x, pos.z);
    if (muffled && d > radius * 0.6) return false;
    this.lastKnown.copy(pos);
    this.setState('investigate', ctx);
    return true;
  }

  speedMultiplier(ctx: EnemyContext): number {
    return 1 + (ctx.meter / 100) * 0.3;
  }

  // ----------------------------------------------------------- navigation
  goTo(target: THREE.Vector3, ctx: EnemyContext): void {
    const nav = ctx.level.nav;
    const from = nav.nearest(this.position.x, this.position.z);
    const to = nav.nearest(target.x, target.z);
    this.path = nav.path(from.id, to.id);
    this.pathIndex = 0;
    this.pathGoal.copy(target);
    this.repathTimer = 0;
  }

  hasArrived(threshold = 0.45): boolean {
    return this.path.length === 0 || (this.pathIndex >= this.path.length && Math.hypot(this.pathGoal.x - this.position.x, this.pathGoal.z - this.position.z) < threshold + 0.6);
  }

  /** Move along the path (or straight at goal if visible). Returns remaining distance. */
  steer(ctx: EnemyContext, dt: number, speed: number, direct = false): number {
    const col = ctx.level.collision;
    let tx = this.pathGoal.x;
    let tz = this.pathGoal.z;
    const goalDist = Math.hypot(tx - this.position.x, tz - this.position.z);
    const canDirect = direct || col.clearPath(this.position.x, this.position.z, tx, tz, 0.28);
    if (!canDirect && this.path.length) {
      // skip ahead to the furthest visible node (string pulling)
      while (this.pathIndex < this.path.length - 1) {
        const nxt = this.path[this.pathIndex + 1];
        if (col.clearPath(this.position.x, this.position.z, nxt.x, nxt.z, 0.28)) this.pathIndex++;
        else break;
      }
      const n = this.path[Math.min(this.pathIndex, this.path.length - 1)];
      if (Math.hypot(n.x - this.position.x, n.z - this.position.z) < 0.35 && this.pathIndex < this.path.length - 1) this.pathIndex++;
      const m = this.path[Math.min(this.pathIndex, this.path.length - 1)];
      tx = m.x;
      tz = m.z;
    } else if (canDirect) {
      this.pathIndex = this.path.length;
    }
    const dx = tx - this.position.x;
    const dz = tz - this.position.z;
    const d = Math.hypot(dx, dz);
    if (goalDist < 0.4 || d < 1e-3) {
      this.speed = 0;
      return goalDist;
    }
    const desiredYaw = Math.atan2(dx, dz);
    this.turnTowards(desiredYaw, dt, speed > 2.5 ? 7 : 4.5);
    // slow down on sharp turns so he doesn't slide sideways
    let diff = desiredYaw - this.yaw;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    const turnSlow = THREE.MathUtils.clamp(1 - Math.abs(diff) / 1.6, 0.2, 1);
    this.speed = speed * turnSlow;
    const step = Math.min(this.speed * dt, d);
    const p = { x: this.position.x + (dx / d) * step, z: this.position.z + (dz / d) * step };
    col.resolveCircle(p, 0.3, 'door');
    this.position.x = p.x;
    this.position.z = p.z;
    this.openDoorsAhead(ctx);

    // stuck detection -> repath
    this.stuckTimer += dt;
    if (this.stuckTimer > 1.2) {
      if (this.position.distanceTo(this.lastProgressPos) < 0.25) this.goTo(this.pathGoal.clone(), ctx);
      this.lastProgressPos.copy(this.position);
      this.stuckTimer = 0;
    }
    return goalDist;
  }

  turnTowards(yaw: number, dt: number, rate: number): number {
    let diff = yaw - this.yaw;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    const step = THREE.MathUtils.clamp(diff, -rate * dt, rate * dt);
    this.yaw += step;
    return diff;
  }

  private openDoorsAhead(ctx: EnemyContext): void {
    for (const door of ctx.level.doors) {
      if (door.open) continue;
      const d = Math.hypot(door.focus.x - this.position.x, door.focus.z - this.position.z);
      if (d < 1.4) {
        door.setOpen(true);
        this.events.doorOpened(this);
      }
    }
  }

  repathTick(dt: number, interval: number): boolean {
    this.repathTimer -= dt;
    if (this.repathTimer <= 0) {
      this.repathTimer = interval;
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------ animation
  play(name: AnimName, fade = 0.25, timeScale = 1): void {
    const action = this.actions.get(name);
    if (!action || !this.mixer) {
      this.currentAnim = name;
      return;
    }
    action.timeScale = timeScale;
    if (this.currentAnim === name) return;
    const prev = this.actions.get(this.currentAnim);
    action.reset();
    action.enabled = true;
    action.setEffectiveWeight(1);
    action.play();
    if (prev && fade > 0) prev.crossFadeTo(action, fade, false);
    else if (prev) prev.stop();
    this.currentAnim = name;
  }

  get anim(): string {
    return this.currentAnim;
  }

  bark(moment: VoiceLine['moments'][number], ctx: EnemyContext, force = false): void {
    if (!force && this.barkCooldown > 0) return;
    const options = this.def.voiceLines.filter((l) => l.moments.includes(moment));
    if (!options.length) return;
    const line = options[Math.floor(ctx.rnd() * options.length)];
    this.barkCooldown = 9 + ctx.rnd() * 9;
    this.events.bark(this, line);
  }

  // --------------------------------------------------------------- update
  update(dt: number, ctx: EnemyContext): void {
    this.stateTime += dt;
    this.barkCooldown -= dt;
    this.seesPlayer = this.state.name !== 'catch' && this.canSee(ctx);
    if (this.seesPlayer) {
      this.timeSinceSeen = 0;
      this.lastKnown.copy(ctx.player.position);
      this.lastKnownVel.copy(ctx.player.velocity);
    } else this.timeSinceSeen += dt;

    // no key yet: harmless, he just wanders and talks
    if (!ctx.hunting) {
      if (this.state.name !== 'wander' && this.state.name !== 'catch') this.setState('wander', ctx);
    } else if (this.def.sensesLightOnly) {
      // blind to anything but light: patrols until a light or a full counter gives the player away
      this.grace -= dt;
      if (this.state.name === 'wander') this.setState('patrol', ctx);
      if (this.state.name !== 'catch' && this.grace <= 0 && this.catchCheck(ctx)) this.triggerCatch(ctx);
    } else if (!ctx.player.hiddenIn && (this.state.name === 'wander' || this.state.name === 'patrol')) {
      // player holds a key: he follows and haunts them
      this.setState('hunt', ctx);
    } else if (this.state.name === 'wander') {
      this.setState('patrol', ctx);
    }

    // a full meter means he always knows where you are
    if (ctx.hunting && ctx.meter >= 99.5 && !ctx.player.hiddenIn && !['chase', 'catch', 'hunt', 'alert'].includes(this.state.name)) {
      this.setState('hunt', ctx);
    }

    this.state.update(this, ctx, dt);

    // locomotion animation by speed unless a state owns the anim
    if (this.state.name !== 'catch' && this.anim !== 'Search' && this.anim !== 'Catch') {
      const ms = this.speedMultiplier(ctx);
      if (this.speed > 2.4) this.play('Run', 0.2, (this.speed / (this.def.runSpeed * ms)) * 1.05 + 0.1);
      else if (this.speed > 0.15) this.play('Walk', 0.25, this.speed / this.def.walkSpeed);
      else if (this.turnAnimTimer > 0) {
        /* playing a turn */
      } else this.play('Idle', 0.35);
    }
    this.turnAnimTimer -= dt;

    if (this.speed > 0.15) {
      this.stepAccum += this.speed * dt;
      const stride = this.speed > 2.4 ? 1.1 : 0.7;
      if (this.stepAccum > stride) {
        this.stepAccum = 0;
        this.events.footstep(this, this.speed > 2.4);
      }
    }

    this.root.position.copy(this.position);
    this.root.rotation.y = this.yaw;
    this.mixer?.update(dt);
    if (this.procedural) {
      const t = performance.now() / 1000;
      this.procedural.position.y = Math.abs(Math.sin(t * (this.speed + 1) * 3)) * 0.05 * Math.min(1, this.speed);
      this.procedural.rotation.z = Math.sin(t * (this.speed + 1) * 3) * 0.06 * Math.min(1, this.speed);
    }
  }

  /** Play a turn-in-place animation when the state wants to face a new direction while standing. */
  turnInPlace(diff: number): void {
    if (Math.abs(diff) < 0.6 || this.turnAnimTimer > 0) return;
    this.play(diff > 0 ? 'TurnLeft' : 'TurnRight', 0.15);
    this.turnAnimTimer = 0.7;
  }

  headPosition(out = tmpV): THREE.Vector3 {
    return out.set(this.position.x, this.eyeHeight * this.def.scale, this.position.z);
  }

  dispose(): void {
    this.mixer?.stopAllAction();
    this.root.removeFromParent();
  }

  catchCheck(ctx: EnemyContext): boolean {
    const p = ctx.player;
    if (p.hiddenIn) return false;
    const d = Math.hypot(p.position.x - this.position.x, p.position.z - this.position.z);
    return d < 1.05 && ctx.level.collision.lineOfSight(this.position.x, this.position.z, p.position.x, p.position.z);
  }

  triggerCatch(ctx: EnemyContext): void {
    this.setState('catch', ctx);
    this.events.caught(this);
  }

  lockerEvent(locker: Locker, found: boolean): void {
    this.events.lockerChecked(this, locker, found);
  }
}

// =================================================================== states

/** Before the player has a key: random strolling, ignores the player, talks to himself. */
class WanderState implements EnemyState {
  readonly name = 'wander' as const;
  private pause = 0;
  private talk = 0;
  private lastIndex = -1;

  enter(e: Enemy, ctx: EnemyContext): void {
    this.pause = 0;
    this.talk = 3 + ctx.rnd() * 5;
    this.pick(e, ctx);
  }

  private pick(e: Enemy, ctx: EnemyContext): void {
    const pts = ctx.level.patrolPoints;
    if (!pts.length) return;
    let i = Math.floor(ctx.rnd() * pts.length);
    if (i === this.lastIndex && pts.length > 1) i = (i + 1) % pts.length;
    this.lastIndex = i;
    e.goTo(pts[i], ctx);
  }

  update(e: Enemy, ctx: EnemyContext, dt: number): void {
    this.talk -= dt;
    if (this.talk <= 0) {
      this.talk = 6 + ctx.rnd() * 6;
      e.bark('patrol', ctx, true);
    }
    if (this.pause > 0) {
      this.pause -= dt;
      e.speed = 0;
      if (this.pause <= 0) {
        e.play('Idle');
        this.pick(e, ctx);
      }
      return;
    }
    const left = e.steer(ctx, dt, e.def.walkSpeed);
    if (left < 0.5 || e.stateTime > 30) {
      this.pause = 2 + ctx.rnd() * 3;
      e.stateTime = 0;
      e.speed = 0;
      if (ctx.rnd() < 0.5) e.play('Search', 0.3);
      e.bark('patrol', ctx);
    }
  }
}

class PatrolState implements EnemyState {
  readonly name = 'patrol' as const;
  private pause = 0;
  private lastIndex = -1;

  enter(e: Enemy, ctx: EnemyContext): void {
    this.pause = 0;
    this.pick(e, ctx);
  }

  private pick(e: Enemy, ctx: EnemyContext): void {
    const pts = ctx.level.patrolPoints;
    // bias toward points near the player to keep pressure (but not exact)
    let best = 0;
    let bestScore = -Infinity;
    for (let i = 0; i < pts.length; i++) {
      if (i === this.lastIndex) continue;
      const toPlayer = pts[i].distanceTo(ctx.player.position);
      const score = ctx.rnd() * 14 - toPlayer * (0.25 + ctx.meter / 250);
      if (score > bestScore) {
        bestScore = score;
        best = i;
      }
    }
    this.lastIndex = best;
    e.goTo(pts[best], ctx);
  }

  update(e: Enemy, ctx: EnemyContext, dt: number): void {
    if (e.seesPlayer) {
      e.setState('alert', ctx);
      return;
    }
    if (this.pause > 0) {
      this.pause -= dt;
      e.speed = 0;
      if (this.pause <= 0) {
        e.play('Idle');
        this.pick(e, ctx);
      }
      return;
    }
    const left = e.steer(ctx, dt, e.def.walkSpeed * e.speedMultiplier(ctx));
    if (left < 0.5) {
      this.pause = 1.5 + ctx.rnd() * 2.5;
      e.speed = 0;
      if (ctx.rnd() < 0.5) e.play('Search', 0.3);
      e.bark('patrol', ctx);
    }
  }
}

/** Brief "huh?!" beat after spotting the player: fair reaction window. */
class AlertState implements EnemyState {
  readonly name = 'alert' as const;
  enter(e: Enemy, ctx: EnemyContext): void {
    e.speed = 0;
    e.bark('spot', ctx, true);
  }
  update(e: Enemy, ctx: EnemyContext, dt: number): void {
    const yaw = Math.atan2(e.lastKnown.x - e.position.x, e.lastKnown.z - e.position.z);
    e.turnTowards(yaw, dt, 8);
    e.speed = 0;
    const react = 0.55 - (ctx.meter / 100) * 0.3;
    if (e.stateTime > react) e.setState('chase', ctx);
  }
}

class InvestigateState implements EnemyState {
  readonly name = 'investigate' as const;
  private lookTime = 0;
  enter(e: Enemy, ctx: EnemyContext): void {
    this.lookTime = 0;
    e.goTo(e.lastKnown.clone(), ctx);
  }
  update(e: Enemy, ctx: EnemyContext, dt: number): void {
    if (e.seesPlayer) {
      e.setState('alert', ctx);
      return;
    }
    if (this.lookTime > 0) {
      this.lookTime -= dt;
      e.speed = 0;
      e.play('Search', 0.3);
      if (this.lookTime <= 0) e.setState('search', ctx);
      return;
    }
    const left = e.steer(ctx, dt, e.def.walkSpeed * 1.35 * e.speedMultiplier(ctx));
    if (left < 0.7 || e.stateTime > 20) {
      this.lookTime = 2.2;
    }
  }
}

class ChaseState implements EnemyState {
  readonly name = 'chase' as const;
  enter(e: Enemy, ctx: EnemyContext): void {
    e.goTo(ctx.player.position.clone(), ctx);
  }
  update(e: Enemy, ctx: EnemyContext, dt: number): void {
    const p = ctx.player;
    if (p.hiddenIn) {
      // did he see the player climb in?
      if (e.timeSinceSeen < 0.6 && !e.sawHideIn) e.sawHideIn = p.hiddenIn;
      e.setState('search', ctx);
      return;
    }
    if (e.catchCheck(ctx)) {
      e.triggerCatch(ctx);
      return;
    }
    if (e.timeSinceSeen > 2.2) {
      e.setState('search', ctx);
      return;
    }
    // aim at the player when visible, else at last known + a little prediction
    const target = e.seesPlayer ? p.position : e.lastKnown.clone().addScaledVector(e.lastKnownVel, Math.min(1.2, e.timeSinceSeen));
    if (e.repathTick(dt, e.seesPlayer ? 0.35 : 0.6)) e.goTo(target.clone(), ctx);
    const direct = e.seesPlayer && ctx.level.collision.clearPath(e.position.x, e.position.z, p.position.x, p.position.z, 0.25);
    if (direct) e.goTo(p.position.clone(), ctx);
    e.steer(ctx, dt, e.def.runSpeed * e.speedMultiplier(ctx), direct);
  }
}

/** Search the area around the last known position, opening nearby lockers. */
class SearchState implements EnemyState {
  readonly name = 'search' as const;
  private targets: Array<{ pos: THREE.Vector3; locker?: Locker }> = [];
  private idx = 0;
  private dwell = 0;
  private checking: Locker | null = null;

  enter(e: Enemy, ctx: EnemyContext): void {
    this.targets = [];
    this.idx = 0;
    this.dwell = 0;
    this.checking = null;
    e.bark('lost', ctx);
    const c = e.lastKnown;
    if (e.sawHideIn) {
      // he watched you get in: straight to that locker
      this.targets.push({ pos: e.sawHideIn.front.clone(), locker: e.sawHideIn });
    }
    const lockers = ctx.level.lockers
      .filter((l) => l !== e.sawHideIn && l.front.distanceTo(c) < 7.5)
      .sort((a, b) => a.front.distanceTo(c) - b.front.distanceTo(c));
    // probability of checking each locker falls with distance; the meter makes him thorough
    for (const l of lockers) {
      const d = l.front.distanceTo(c);
      const p = THREE.MathUtils.clamp(0.75 - d * 0.08 + ctx.meter / 400, 0.1, 0.9);
      if (ctx.rnd() < p && this.targets.length < 4) this.targets.push({ pos: l.front.clone(), locker: l });
    }
    // a couple of nav points around (into neighbouring rooms)
    const nodes = [...ctx.level.nav.nodes.values()].filter((n) => Math.hypot(n.x - c.x, n.z - c.z) < 8 && Math.hypot(n.x - c.x, n.z - c.z) > 2.5);
    for (let i = 0; i < 2 && nodes.length; i++) {
      const n = nodes[Math.floor(ctx.rnd() * nodes.length)];
      this.targets.splice(1 + Math.floor(ctx.rnd() * this.targets.length), 0, { pos: new THREE.Vector3(n.x, 0, n.z) });
    }
    if (!this.targets.length) this.targets.push({ pos: c.clone() });
    e.goTo(this.targets[0].pos, ctx);
    e.sawHideIn = null;
  }

  update(e: Enemy, ctx: EnemyContext, dt: number): void {
    if (e.seesPlayer) {
      e.setState('alert', ctx);
      return;
    }
    if (this.checking) {
      const l = this.checking;
      const yaw = Math.atan2(l.root.position.x - e.position.x, l.root.position.z - e.position.z);
      const diff = e.turnTowards(yaw, dt, 6);
      e.turnInPlace(diff);
      e.speed = 0;
      this.dwell -= dt;
      if (this.dwell < 0.9 && l.openTarget === 0 && this.dwell > 0.5) {
        l.flap(0.8);
        const found = l.occupied;
        e.lockerEvent(l, found);
        if (found) {
          ctx.player.unhide();
          e.triggerCatch(ctx);
          return;
        }
      }
      if (this.dwell <= 0) {
        this.checking = null;
        this.next(e, ctx);
      }
      return;
    }
    if (this.dwell > 0) {
      this.dwell -= dt;
      e.speed = 0;
      if (this.dwell <= 0) this.next(e, ctx);
      return;
    }
    const t = this.targets[this.idx];
    const left = e.steer(ctx, dt, e.def.walkSpeed * 1.2 * e.speedMultiplier(ctx));
    if (left < 0.45 || e.stateTime > 40) {
      if (t?.locker) {
        this.checking = t.locker;
        this.dwell = 1.6;
      } else {
        this.dwell = 1.4 + ctx.rnd() * 1.2;
        e.play('Search', 0.3);
        e.bark('search', ctx);
      }
    }
  }

  private next(e: Enemy, ctx: EnemyContext): void {
    this.idx++;
    e.play('Walk', 0.3);
    if (this.idx >= this.targets.length || e.stateTime > 40) {
      e.setState('patrol', ctx);
      return;
    }
    e.goTo(this.targets[this.idx].pos, ctx);
  }
}

/** Meter maxed: he homes in on the player's real position even without seeing them. */
class HuntState implements EnemyState {
  readonly name = 'hunt' as const;
  enter(e: Enemy, ctx: EnemyContext): void {
    e.bark('spot', ctx, true);
    e.goTo(ctx.player.position.clone(), ctx);
  }
  update(e: Enemy, ctx: EnemyContext, dt: number): void {
    if (e.seesPlayer) {
      e.setState('chase', ctx);
      return;
    }
    const lostTrack = !!e.def.sensesLightOnly && ctx.meter < 99.5;
    if (!ctx.hunting || ctx.player.hiddenIn || lostTrack) {
      e.lastKnown.copy(ctx.player.position);
      e.setState('search', ctx);
      return;
    }
    if (e.repathTick(dt, 0.8)) e.goTo(ctx.player.position.clone(), ctx);
    e.steer(ctx, dt, e.def.runSpeed * 0.85 * e.speedMultiplier(ctx));
  }
}

class CatchState implements EnemyState {
  readonly name = 'catch' as const;
  enter(e: Enemy): void {
    e.speed = 0;
    e.play('Catch', 0.12);
  }
  update(e: Enemy, ctx: EnemyContext, dt: number): void {
    e.speed = 0;
    const yaw = Math.atan2(ctx.player.position.x - e.position.x, ctx.player.position.z - e.position.z);
    e.turnTowards(yaw, dt, 10);
  }
}
