export interface NavNode {
  id: string;
  x: number;
  z: number;
  room: string;
  links: string[];
}

/** Small hand-authored waypoint graph with A*. Enough for a school floor. */
export class NavGraph {
  readonly nodes = new Map<string, NavNode>();

  add(id: string, x: number, z: number, room: string): void {
    this.nodes.set(id, { id, x, z, room, links: [] });
  }

  link(a: string, b: string): void {
    const na = this.nodes.get(a);
    const nb = this.nodes.get(b);
    if (!na || !nb) throw new Error(`NavGraph link ${a}-${b}: unknown node`);
    if (!na.links.includes(b)) na.links.push(b);
    if (!nb.links.includes(a)) nb.links.push(a);
  }

  chain(...ids: string[]): void {
    for (let i = 0; i < ids.length - 1; i++) this.link(ids[i], ids[i + 1]);
  }

  nearest(x: number, z: number, filter?: (n: NavNode) => boolean): NavNode {
    let best: NavNode | null = null;
    let bestD = Infinity;
    for (const n of this.nodes.values()) {
      if (filter && !filter(n)) continue;
      const d = (n.x - x) ** 2 + (n.z - z) ** 2;
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return best!;
  }

  roomNodes(room: string): NavNode[] {
    return [...this.nodes.values()].filter((n) => n.room === room);
  }

  path(fromId: string, toId: string, blocked?: (a: NavNode, b: NavNode) => boolean): NavNode[] {
    const start = this.nodes.get(fromId);
    const goal = this.nodes.get(toId);
    if (!start || !goal) return [];
    const open = new Set<string>([fromId]);
    const came = new Map<string, string>();
    const g = new Map<string, number>([[fromId, 0]]);
    const f = new Map<string, number>([[fromId, dist(start, goal)]]);
    while (open.size) {
      let cur = '';
      let bestF = Infinity;
      for (const id of open) {
        const v = f.get(id) ?? Infinity;
        if (v < bestF) {
          bestF = v;
          cur = id;
        }
      }
      if (cur === toId) {
        const out: NavNode[] = [goal];
        let c = cur;
        while (came.has(c)) {
          c = came.get(c)!;
          out.unshift(this.nodes.get(c)!);
        }
        return out;
      }
      open.delete(cur);
      const node = this.nodes.get(cur)!;
      for (const nid of node.links) {
        const nb = this.nodes.get(nid)!;
        if (blocked && blocked(node, nb)) continue;
        const tentative = (g.get(cur) ?? Infinity) + dist(node, nb);
        if (tentative < (g.get(nid) ?? Infinity)) {
          came.set(nid, cur);
          g.set(nid, tentative);
          f.set(nid, tentative + dist(nb, goal));
          open.add(nid);
        }
      }
    }
    return [];
  }
}

function dist(a: NavNode, b: NavNode): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}
