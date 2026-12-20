/**
 * Lightweight 2D (XZ) collision world. Static walls and furniture are axis
 * aligned boxes; doors register a dynamic box that is removed while open.
 */
export interface Box2 {
  minX: number;
  minZ: number;
  maxX: number;
  maxZ: number;
  /** Blocks sight lines (walls, closed doors, lockers) vs only movement (low desks). */
  blocksSight: boolean;
  enabled: boolean;
  tag?: string;
}

export class CollisionWorld {
  readonly boxes: Box2[] = [];

  add(minX: number, minZ: number, maxX: number, maxZ: number, blocksSight = true, tag?: string): Box2 {
    const box: Box2 = {
      minX: Math.min(minX, maxX),
      minZ: Math.min(minZ, maxZ),
      maxX: Math.max(minX, maxX),
      maxZ: Math.max(minZ, maxZ),
      blocksSight,
      enabled: true,
      tag,
    };
    this.boxes.push(box);
    return box;
  }

  /** Push a circle out of every enabled box. Mutates and returns pos. */
  resolveCircle(pos: { x: number; z: number }, radius: number, ignoreTag?: string): { x: number; z: number } {
    for (let iter = 0; iter < 3; iter++) {
      let moved = false;
      for (const b of this.boxes) {
        if (!b.enabled || (ignoreTag && b.tag === ignoreTag)) continue;
        const cx = Math.max(b.minX, Math.min(pos.x, b.maxX));
        const cz = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
        const dx = pos.x - cx;
        const dz = pos.z - cz;
        const d2 = dx * dx + dz * dz;
        if (d2 >= radius * radius) continue;
        if (d2 > 1e-8) {
          const d = Math.sqrt(d2);
          pos.x = cx + (dx / d) * radius;
          pos.z = cz + (dz / d) * radius;
        } else {
          // centre inside the box: push out along the shallowest axis
          const left = pos.x - b.minX;
          const right = b.maxX - pos.x;
          const top = pos.z - b.minZ;
          const bottom = b.maxZ - pos.z;
          const m = Math.min(left, right, top, bottom);
          if (m === left) pos.x = b.minX - radius;
          else if (m === right) pos.x = b.maxX + radius;
          else if (m === top) pos.z = b.minZ - radius;
          else pos.z = b.maxZ + radius;
        }
        moved = true;
      }
      if (!moved) break;
    }
    return pos;
  }

  /** True when the segment a->b crosses no sight-blocking box. */
  lineOfSight(ax: number, az: number, bx: number, bz: number, ignore?: Box2): boolean {
    for (const b of this.boxes) {
      if (!b.enabled || !b.blocksSight || b === ignore) continue;
      if (segmentHitsBox(ax, az, bx, bz, b)) return false;
    }
    return true;
  }

  /** True when a circle of radius r can move straight from a to b. */
  clearPath(ax: number, az: number, bx: number, bz: number, r: number): boolean {
    for (const b of this.boxes) {
      if (!b.enabled) continue;
      const grown = { minX: b.minX - r, minZ: b.minZ - r, maxX: b.maxX + r, maxZ: b.maxZ + r };
      if (segmentHitsBox(ax, az, bx, bz, grown)) return false;
    }
    return true;
  }
}

function segmentHitsBox(ax: number, az: number, bx: number, bz: number, b: { minX: number; minZ: number; maxX: number; maxZ: number }): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  const clip = (p: number, q: number): boolean => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };
  return (
    clip(-dx, ax - b.minX) &&
    clip(dx, b.maxX - ax) &&
    clip(-dz, az - b.minZ) &&
    clip(dz, b.maxZ - az) &&
    t0 <= t1
  );
}
