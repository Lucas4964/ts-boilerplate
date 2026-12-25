import type { SimElement } from "../elements/SimElement";
import { Complex } from "./Complex";

/**
 * Current through every ideal conductor (wires and ground symbols), which the MNA
 * solve does not produce because it merges them into nodes. Kirchhoff's current
 * law recovers it: the conductors form a graph whose vertices are grid points
 * (plus one for ground), and every other element injects its solved terminal
 * currents there. Along a tree branch the current is whatever the subtree beyond
 * it injects.
 *
 * Conductors in a closed loop have no defined split — ideal wires in parallel
 * share current arbitrarily — and map to null. The direction is post 0 → post 1;
 * for a ground symbol, into the ground. Transient currents use the real part.
 */
export function conductorCurrents(elements: SimElement[], phasor: boolean): Map<SimElement, Complex | null> {
  const GROUND = "ground";
  interface Edge { el: SimElement; from: string; to: string }
  const links = new Map<string, Edge[]>();
  const injected = new Map<string, Complex>();
  const key = (el: SimElement, n: number): string => el.getPost(n).x + "," + el.getPost(n).y;
  const result = new Map<SimElement, Complex | null>();

  for (const el of elements) {
    if (el.isWire() || el.isGround()) {
      const edge = { el, from: key(el, 0), to: el.isWire() ? key(el, 1) : GROUND };
      result.set(el, Complex.ZERO);
      if (edge.from === edge.to) continue; // zero-length wire
      for (const v of [edge.from, edge.to]) links.set(v, [...(links.get(v) ?? []), edge]);
    } else if (el.currentMeasurable()) {
      for (let n = 0; n < el.getPostCount(); n++) {
        const into = phasor ? el.getPostCurrentPhasor(n) : new Complex(el.getPostCurrent(n), 0);
        const at = key(el, n);
        injected.set(at, (injected.get(at) ?? Complex.ZERO).sub(into));
      }
    }
  }

  // Spanning forest. Ground is a root whenever it is present, because its own
  // injection is unknown (it absorbs whatever the circuit returns).
  const parent = new Map<string, Edge | null>();
  const depth = new Map<string, number>();
  const order: string[] = [];
  const inLoop = new Set<Edge>();
  const other = (edge: Edge, v: string): string => (edge.from === v ? edge.to : edge.from);
  for (const root of [GROUND, ...links.keys()]) {
    if (!links.has(root) || parent.has(root)) continue;
    parent.set(root, null);
    depth.set(root, 0);
    const queue = [root];
    for (let v = queue.shift(); v !== undefined; v = queue.shift()) {
      order.push(v);
      for (const edge of links.get(v)!) {
        const w = other(edge, v);
        if (parent.has(w)) continue;
        parent.set(w, edge);
        depth.set(w, depth.get(v)! + 1);
        queue.push(w);
      }
    }
  }
  const treeEdges = new Set(parent.values());
  for (const edges of links.values()) for (const edge of edges) {
    if (treeEdges.has(edge) || inLoop.has(edge)) continue;
    // A chord closes a loop with the tree path between its ends.
    inLoop.add(edge);
    let a = edge.from, b = edge.to;
    while (a !== b) {
      if (depth.get(a)! < depth.get(b)!) [a, b] = [b, a];
      const up = parent.get(a)!;
      inLoop.add(up);
      a = other(up, a);
    }
  }

  const total = new Map(injected);
  for (let i = order.length - 1; i >= 0; i--) {
    const v = order[i], edge = parent.get(v);
    if (!edge) continue;
    const up = other(edge, v), flow = total.get(v) ?? Complex.ZERO;
    total.set(up, (total.get(up) ?? Complex.ZERO).add(flow));
    result.set(edge.el, edge.from === v ? flow : flow.neg());
  }
  for (const edge of inLoop) result.set(edge.el, null);
  return result;
}
