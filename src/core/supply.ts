import type { PowerControl, SimElement } from "../elements/SimElement";

/**
 * Which constant-power loads can take power at all. One that is still loose, or wired
 * at one end only, has no solution, and would keep the load flow of the whole circuit
 * from converging; it is left out instead, and says so.
 *
 * By Kirchhoff's current law, current only circulates within the two-connected parts
 * of the circuit's graph (those that no single node separates). A load whose part has
 * nothing but loads and R, L, C in it gets no power, whatever its voltage to ground.
 */
export function splitBySupply(elements: SimElement[]): { supplied: PowerControl[]; loose: PowerControl[] } {
  interface Edge { a: number; b: number; feeds: boolean; load: PowerControl | null }
  const edges: Edge[] = [], links = new Map<number, Edge[]>();
  const supplied: PowerControl[] = [], loose: PowerControl[] = [];
  const add = (a: number, b: number, feeds: boolean, load: PowerControl | null): void => {
    if (a === b) {
      if (load) loose.push(load);
      return;
    }
    const edge = { a, b, feeds, load };
    edges.push(edge);
    for (const n of [a, b]) links.set(n, [...(links.get(n) ?? []), edge]);
  };
  for (const el of elements) {
    for (const load of el.powerControls()) add(...load.nodes, false, load);
    for (const [a, b] of el.currentPaths()) add(a, b, !el.isPassive(), null);
  }
  if (!edges.some((edge) => edge.load)) return { supplied, loose };

  // Tarjan's two-connected components, from a depth-first search.
  const order = new Map<number, number>(), low = new Map<number, number>(), open: Edge[] = [];
  const visit = (v: number, from: Edge | null): void => {
    order.set(v, order.size);
    low.set(v, order.get(v)!);
    for (const edge of links.get(v)!) {
      if (edge === from) continue;
      const w = edge.a === v ? edge.b : edge.a;
      if (!order.has(w)) {
        open.push(edge);
        visit(w, edge);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
        if (low.get(w)! < order.get(v)!) continue;
        const part = open.splice(open.lastIndexOf(edge));
        const fed = part.some((e) => e.feeds);
        for (const { load } of part) if (load) (fed ? supplied : loose).push(load);
      } else if (order.get(w)! < order.get(v)!) {
        open.push(edge);
        low.set(v, Math.min(low.get(v)!, order.get(w)!));
      }
    }
  };
  for (const v of links.keys()) if (!order.has(v)) visit(v, null);
  return { supplied, loose };
}
