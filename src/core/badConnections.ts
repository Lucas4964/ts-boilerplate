import type { SimElement } from "../elements/SimElement";
import type { Point } from "../geom/Point";

/** True if `p` lies on the drawn body of `host` without being one of its terminals. */
function liesOn(p: Point, host: SimElement): boolean {
  const posts = host.getPostCountPoints();
  if (posts.some((q) => q.x === p.x && q.y === p.y)) return false;
  if (posts.length > 2) { // box-shaped parts: anywhere between their terminals
    const xs = posts.map((q) => q.x), ys = posts.map((q) => q.y);
    return p.x >= Math.min(...xs) && p.x <= Math.max(...xs) && p.y >= Math.min(...ys) && p.y <= Math.max(...ys);
  }
  const dx = host.x2 - host.x, dy = host.y2 - host.y, length2 = dx * dx + dy * dy;
  if (length2 === 0) return false;
  const along = ((p.x - host.x) * dx + (p.y - host.y) * dy) / length2;
  const across = ((p.x - host.x) * dy - (p.y - host.y) * dx) / Math.sqrt(length2);
  return along > 0 && along <= 1 && Math.abs(across) < 2;
}

/**
 * Terminals that look connected but are not: they touch the body of another
 * element, while connections exist only where terminals coincide. Port of
 * CircuitJS's makePostDrawList(), which marks a terminal nobody else uses. A
 * junction drawn on top of a wire is reported too, since the wire does not join it.
 * Call it after the node assignment: a wire already in the same net is harmless.
 */
export function findBadConnections(elements: SimElement[]): Point[] {
  const terminals = new Map<string, { point: Point; node: number; count: number }>();
  for (const el of elements) {
    for (let i = 0; i < el.getPostCount(); i++) {
      const point = el.getPost(i), key = point.x + "," + point.y;
      const known = terminals.get(key);
      if (known) known.count++;
      else terminals.set(key, { point, node: el.nodes[i], count: 1 });
    }
  }
  const hosts = elements.filter((el) => el.isWire() || el.isGround() || (el.getPostCount() > 0 && el.currentMeasurable()));
  return [...terminals.values()].filter(({ point, node, count }) => hosts.some((host) => {
    const conductor = host.isWire() || host.isGround();
    if (conductor ? host.nodes[0] === node : count > 1) return false;
    return liesOn(point, host);
  })).map(({ point }) => point);
}
