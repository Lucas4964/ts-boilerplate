import { Complex } from "../core/Complex";
import { SimulationManager } from "../core/SimulationManager";
import { ControlledSourceElm } from "../elements/ControlledSourceElm";
import { CurrentElm } from "../elements/CurrentElm";
import { isAtOperatingPoint, isConstantPower, isUnsupplied } from "../elements/PowerBranch";
import { SimElement } from "../elements/SimElement";
import { ThreePhaseLoadElm } from "../elements/ThreePhaseLoadElm";
import { ThreePhaseTransformerElm } from "../elements/ThreePhaseTransformerElm";
import { TransformerElm } from "../elements/TransformerElm";
import { VoltageElm } from "../elements/VoltageElm";
import type { Point } from "../geom/Point";
import { Serializer } from "../io/Serializer";

// Load-flow style report of the solved phasor circuit: power balance, bus voltages,
// voltage drop at buses, sections and loads, and losses.

export interface BusRow { id: string; point: Point; voltage: Complex; reference: number | null; drop: number | null }
export interface PowerRow { id: string; elements: SimElement[]; at: string; voltage: number; current: number; power: Complex }
/** A three-phase load has its mean line voltage, its highest line current and the drop of its worst phase. */
export interface LoadRow extends PowerRow { reference: number | null; drop: number | null; canChangeRole: boolean }
export interface SectionRow {
  id: string; elements: SimElement[]; from: string; to: string; current: number;
  voltage: number | null; // across the section (V); null in a transformer
  drop: number | null; // difference of the per-unit voltages at its ends (%)
  loss: Complex; loading: number | null; canChangeRole: boolean;
}
export interface Report {
  sources: PowerRow[]; buses: BusRow[]; sections: SectionRow[]; loads: LoadRow[];
  generated: Complex; consumed: Complex; losses: Complex; controlled: Complex;
  imbalance: number; // |sum of all powers| / generated: how well the solution closes
  levels: number[]; // distinct no-load voltages (V), each with its own reference
  valid: boolean; // false when a constant-power load has no valid operating point
  unsupplied: string[]; // loads left out of the solution, because no source reaches them
  labels: Map<SimElement, string>; // element ids, also drawn on the canvas
}

// R, L and C can be part of a line or of a load. The choice made in the report is
// kept in the element's saved flags; without one, it is inferred from the voltages.
const FLAG_LOAD = 16, FLAG_SECTION = 32;
export function setReportRole(elements: SimElement[], role: "load" | "section"): void {
  for (const el of elements) el.flags = (el.flags & ~(FLAG_LOAD | FLAG_SECTION)) | (role === "load" ? FLAG_LOAD : FLAG_SECTION);
}

type Role = "source" | "controlled" | "transformer" | "load" | "section" | null;
const JOINED = ["ResistorElm", "InductorElm", "CapacitorElm", "AmmeterElm"]; // pieces of one line or load
const PASSIVE = [...JOINED, "SeriesRLCElm"];
const PREFIX: Record<string, string> = { ResistorElm: "R", InductorElm: "L", CapacitorElm: "C", AmmeterElm: "A", SeriesRLCElm: "RLC" };
const isAlwaysLoad = (el: SimElement): boolean => isConstantPower(el) || el instanceof ThreePhaseLoadElm;

/**
 * Highest voltage to ground in the part of the circuit around each node, where
 * transformers and the ground itself separate the parts: the local "full voltage".
 */
function localVoltages(elements: SimElement[]): (node: number) => number {
  const parent = new Map<number, number>(), highest = new Map<number, number>();
  const find = (n: number): number => {
    while (parent.has(n)) n = parent.get(n)!;
    return n;
  };
  for (const el of elements) {
    const pairs = isConstantPower(el) ? el.powerBranches.map((_, i) => el.branchEnds(i).map((n) => el.nodes[n])) : el.galvanicPairs();
    for (const [a, b] of pairs) if (a !== 0 && b !== 0 && find(a) !== find(b)) parent.set(find(a), find(b));
  }
  for (const el of elements) {
    for (let p = 0; p < el.getPostCount(); p++) {
      const root = find(el.nodes[p]);
      highest.set(root, Math.max(highest.get(root) ?? 0, el.voltsPhasor[p].abs()));
    }
  }
  return (node) => highest.get(find(node)) ?? 0;
}

function roleOf(el: SimElement, localVoltage: (node: number) => number): Role {
  if (el instanceof VoltageElm || el instanceof CurrentElm) return "source";
  if (el instanceof ControlledSourceElm) return "controlled";
  if (el instanceof TransformerElm || el instanceof ThreePhaseTransformerElm) return "transformer";
  if (isAlwaysLoad(el)) return "load";
  if (!PASSIVE.includes(el.getType())) return null;
  if (el.flags & FLAG_LOAD) return "load";
  if (el.flags & FLAG_SECTION) return "section";
  // A line (or the neutral) takes a small part of the local voltage; a load takes most of it.
  const highest = localVoltage(el.nodes[0] || el.nodes[1]);
  if (highest === 0) return el.nodes.slice(0, 2).includes(0) ? "load" : "section";
  return el.getVoltageDiffPhasor().abs() > 0.5 * highest ? "load" : "section";
}

function prefixOf(el: SimElement): string {
  return el instanceof VoltageElm ? "V" : el instanceof CurrentElm ? "I" : el instanceof ControlledSourceElm ? "CS"
    : isAlwaysLoad(el) ? "LOAD" : PREFIX[el.getType()] ?? "T";
}

/** Complex power absorbed through all terminals, whatever the element's own sign convention.
 *  P or Q lost in the rounding of what passes through (the Q of a resistor) is zero. */
function absorbed(el: SimElement): Complex {
  let s = Complex.ZERO, through = 0;
  for (let i = 0; i < el.getPostCount(); i++) {
    const at = el.voltsPhasor[i].mul(el.getPostCurrentPhasor(i).conj());
    s = s.add(at);
    through += at.abs();
  }
  const clean = (v: number): number => (Math.abs(v) <= 1e-12 * through ? 0 : v);
  return new Complex(clean(s.re), clean(s.im));
}

/**
 * Voltages with every load removed: what each bus shows without voltage drop. It
 * carries the source voltage through lines and transformers of any connection.
 * Returned per element terminal, in the order of \`elements\`.
 */
function noLoadVoltages(elements: SimElement[], isLoad: boolean[], frequency: number): (Complex[] | null)[] {
  const copy = Serializer.load(Serializer.dump(elements));
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analysisFrequency = frequency;
  engine.analyzeCircuit(copy); // resolves saved links by position, before anything is removed
  engine.analyzeCircuit(copy.filter((_, i) => !isLoad[i]));
  engine.solvePhasor();
  return copy.map((el, i) => (isLoad[i] || engine.stopMessage ? null : el.voltsPhasor));
}

/** Report on \`elements\`, whose phasor solution must be current. \`references\` replaces
 *  the no-load voltage of a level (see Report.levels) by a nominal one. */
export function buildReport(elements: SimElement[], frequency: number, references = new Map<number, number>()): Report {
  const localVoltage = localVoltages(elements);
  const roles = elements.map((el) => roleOf(el, localVoltage));
  const ids = new Map<SimElement, string>(), counters = new Map<string, number>();
  elements.forEach((el, i) => {
    if (!roles[i]) return;
    const prefix = prefixOf(el), k = (counters.get(prefix) ?? 0) + 1;
    counters.set(prefix, k);
    ids.set(el, prefix + k);
  });

  // --- join the R, L and C of one line or load when they follow each other ---
  const terminals = new Map<number, number[]>(); // node -> element indices
  elements.forEach((el, i) => {
    if (roles[i]) for (let p = 0; p < el.getPostCount(); p++) terminals.set(el.nodes[p], [...(terminals.get(el.nodes[p]) ?? []), i]);
  });
  const seen = new Set<number>(), inner = new Set<number>(); // inner: nodes inside a joined line or load
  /** The element that continues `chain` at `node`: alone there, with the same role and of
   *  another kind, since a second R is another line and the point between them a bus. */
  const next = (chain: SimElement[], node: number): number | undefined => {
    const at = terminals.get(node) ?? [];
    if (node === 0 || at.length !== 2 || roles[at[0]] !== roles[at[1]]) return undefined;
    return at.find((j) => !seen.has(j) && JOINED.includes(elements[j].getType())
      && chain.every((el) => el.getType() !== elements[j].getType()));
  };
  interface Chain { elements: SimElement[]; start: number; end: number }
  const chains = (role: "load" | "section"): Chain[] => elements.flatMap((el, i) => {
    if (roles[i] !== role || seen.has(i)) return [];
    seen.add(i);
    const chain: Chain = { elements: [el], start: el.nodes[0], end: el.nodes[1] };
    const extend = (node: number, add: (el: SimElement) => void): number => {
      for (let j = next(chain.elements, node); j !== undefined; j = next(chain.elements, node)) {
        seen.add(j);
        inner.add(node);
        add(elements[j]);
        node = elements[j].nodes[elements[j].nodes[0] === node ? 1 : 0];
      }
      return node;
    };
    if (!JOINED.includes(el.getType())) return [chain]; // complete by itself
    chain.end = extend(chain.end, (added) => chain.elements.push(added));
    chain.start = extend(chain.start, (added) => chain.elements.unshift(added));
    return [chain];
  });
  const loadChains = chains("load"), sectionChains = chains("section");

  // --- node voltages, loaded and unloaded ---
  const noLoad = noLoadVoltages(elements, roles.map((r) => r === "load"), frequency);
  const voltage = new Map<number, Complex>([[0, Complex.ZERO]]), unloaded = new Map<number, Complex>([[0, Complex.ZERO]]);
  const where = new Map<number, Point>();
  elements.forEach((el, i) => {
    if (!roles[i]) return;
    for (let p = 0; p < el.getPostCount(); p++) {
      if (!where.has(el.nodes[p])) where.set(el.nodes[p], el.getPost(p));
      voltage.set(el.nodes[p], el.voltsPhasor[p]);
      if (noLoad[i]) unloaded.set(el.nodes[p], noLoad[i]![p]);
    }
  });
  const highest = Math.max(0, ...[...unloaded.values()].map((v) => v.abs()));
  const levels: number[] = [];
  /** Reference for the voltage between two nodes; null where the no-load circuit defines none. */
  const referenceFor = (a: number, b: number): number | null => {
    const va = unloaded.get(a), vb = unloaded.get(b);
    const v = va && vb ? va.sub(vb).abs() : 0;
    if (v <= highest * 1e-4) return null;
    let level = levels.find((l) => Math.abs(v - l) <= 0.02 * l);
    if (level === undefined) levels.push(level = Number(v.toPrecision(4)));
    return references.get(level) ?? v;
  };
  const between = (a: number, b: number): number => voltage.get(a)!.sub(voltage.get(b)!).abs();
  const perUnit = (a: number, b: number): number | null => {
    const reference = referenceFor(a, b);
    return reference === null ? null : between(a, b) / reference;
  };
  const percent = (from: number | null, to: number | null): number | null => (from === null || to === null ? null : (from - to) * 100);

  // --- buses: every node that is not the middle of a joined line or load ---
  const buses: BusRow[] = [], busId = new Map<number, string>([[0, "GND"]]);
  for (const [node, point] of where) {
    if (node === 0 || inner.has(node)) continue;
    const id = "N" + (buses.length + 1), reference = referenceFor(node, 0);
    busId.set(node, id);
    buses.push({ id, point, voltage: voltage.get(node)!, reference, drop: percent(1, perUnit(node, 0)) });
  }
  const nameOf = (list: SimElement[]): string => list.map((el) => ids.get(el)).join(" + ");
  const total = (list: SimElement[]): Complex => list.reduce((s, el) => s.add(absorbed(el)), Complex.ZERO);
  const place = (a: number, b: number): string => (b === 0 ? busId.get(a)! : a === 0 ? busId.get(b)! : busId.get(a) + " - " + busId.get(b));

  const mean = (values: number[]): number => values.reduce((a, b) => a + b, 0) / values.length;
  const threePhaseRow = (el: ThreePhaseLoadElm): LoadRow => {
    const phases = [0, 1, 2], [a, b, c, n] = el.nodes, lines = [[a, b], [b, c], [c, a]];
    // Each branch against its own reference; a star point left open has none, so the lines are used.
    const branches = phases.map((i) => el.branchEnds(i).map((p) => el.nodes[p]));
    const byBranch = branches.every(([p, q]) => referenceFor(p, q) !== null), pairs = byBranch ? branches : lines;
    const references = pairs.map(([p, q]) => referenceFor(p, q)), drops = pairs.map(([p, q]) => percent(1, perUnit(p, q)));
    const known = !references.includes(null);
    return {
      id: ids.get(el)!, elements: [el], at: [a, b, c].map((p) => busId.get(p)).join(", ") + (el.wye && n !== 0 ? " - " + busId.get(n) : ""),
      voltage: mean(lines.map(([p, q]) => between(p, q))), current: Math.max(...phases.map((p) => el.getPostCurrentPhasor(p).abs())), power: absorbed(el),
      reference: known ? mean(references as number[]) * (el.wye && byBranch ? Math.sqrt(3) : 1) : null, // of the line voltage
      drop: known ? Math.max(...(drops as number[])) : null, canChangeRole: false,
    };
  };
  const loads: LoadRow[] = loadChains.map(({ elements: list, start, end }) => (list[0] instanceof ThreePhaseLoadElm ? threePhaseRow(list[0]) : {
    id: nameOf(list), elements: list, at: place(start, end), voltage: between(start, end), current: list[0].getPostCurrentPhasor(0).abs(),
    power: total(list), reference: referenceFor(start, end), drop: percent(1, perUnit(start, end)), canChangeRole: !isAlwaysLoad(list[0]),
  }));

  const sections: SectionRow[] = sectionChains.map(({ elements: list, start, end }) => {
    // From the end that power enters by, so that a positive drop is a loss of voltage.
    const first = list[0], into = first.getPostCurrentPhasor(first.nodes[0] === start ? 0 : 1);
    const forward = voltage.get(start)!.mul(into.conj()).re >= 0;
    const [from, to] = forward ? [start, end] : [end, start];
    return { id: nameOf(list), elements: list, from: busId.get(from)!, to: busId.get(to)!, current: into.abs(), voltage: between(from, to),
      drop: percent(perUnit(from, 0), perUnit(to, 0)), loss: total(list), loading: null, canChangeRole: true };
  });
  elements.forEach((el) => {
    if (!(el instanceof TransformerElm || el instanceof ThreePhaseTransformerElm)) return;
    const three = el instanceof ThreePhaseTransformerElm;
    const side = (posts: number[]): { name: string; unit: number | null; current: number; power: number } => {
      const nodes = posts.map((p) => el.nodes[p]);
      const units = three ? nodes.map((n) => perUnit(n, 0)) : [perUnit(nodes[0], nodes[1])];
      return {
        name: three ? nodes.map((n) => busId.get(n)).join(", ") : place(nodes[0], nodes[1]),
        unit: units.some((u) => u === null) ? null : mean(units as number[]),
        current: Math.max(...posts.map((p) => el.getPostCurrentPhasor(p).abs())),
        power: posts.reduce((s, p) => s + el.voltsPhasor[p].mul(el.getPostCurrentPhasor(p).conj()).re, 0),
      };
    };
    let from = side(three ? [0, 1, 2] : [0, 1]), to = side(three ? [3, 4, 5] : [2, 3]);
    if (from.power < to.power) [from, to] = [to, from]; // fed from the secondary
    sections.push({ id: ids.get(el)!, elements: [el], from: from.name, to: to.name, current: from.current, voltage: null,
      drop: percent(from.unit, to.unit), loss: absorbed(el), loading: el.getLoading(), canChangeRole: false });
  });

  const sources: PowerRow[] = elements.filter((_, i) => roles[i] === "source").map((el) => ({
    id: ids.get(el)!, elements: [el], at: place(el.nodes[1], el.nodes[0]), voltage: between(el.nodes[0], el.nodes[1]),
    current: el.getPostCurrentPhasor(0).abs(), power: absorbed(el).neg(),
  }));

  const sum = (rows: Complex[]): Complex => rows.reduce((a, b) => a.add(b), Complex.ZERO);
  const generated = sum(sources.map((r) => r.power)), consumed = sum(loads.map((r) => r.power)), losses = sum(sections.map((r) => r.loss));
  const controlled = total(elements.filter((_, i) => roles[i] === "controlled"));
  const scale = Math.max(generated.abs(), consumed.abs(), controlled.abs());
  return {
    sources, buses, sections, loads, generated, consumed, losses, controlled,
    imbalance: scale === 0 ? 0 : generated.sub(consumed).sub(losses).sub(controlled).abs() / scale,
    levels: levels.sort((a, b) => b - a),
    valid: elements.every(isAtOperatingPoint),
    unsupplied: elements.filter(isUnsupplied).map((el) => ids.get(el)!),
    labels: ids,
  };
}

/** Power factor |P|/|S| with its kind; empty for no power. */
export function powerFactor(s: Complex): string {
  if (s.abs() === 0) return "";
  const pf = Math.abs(s.re) / s.abs(), kind = pf > 0.99999 ? "" : s.im > 0 ? " lag" : " lead";
  return pf.toFixed(4) + kind;
}

/** For Excel in Portuguese and most of Europe: ";" between columns, decimal comma, plain units. */
export function reportCSV(report: Report): string {
  const n = (v: number | null): string => (v === null ? "" : String(Number(v.toPrecision(8))).replace(".", ","));
  const s = (p: Complex): string[] => [n(p.re), n(p.im), n(p.abs()), powerFactor(p).replace(".", ",")];
  const angle = (v: Complex): number => (v.arg() * 180) / Math.PI;
  const rows: string[][] = [
    ["SUMMARY", "P (W)", "Q (var)", "S (VA)", "PF"],
    ["Generated", ...s(report.generated)], ["Loads", ...s(report.consumed)], ["Losses", ...s(report.losses)],
    ["Controlled sources", ...s(report.controlled)], ["Balance error (relative)", n(report.imbalance)], [],
    ["SOURCES", "Bus", "V (V)", "I (A)", "P (W)", "Q (var)", "S (VA)", "PF"],
    ...report.sources.map((r) => [r.id, r.at, n(r.voltage), n(r.current), ...s(r.power)]), [],
    ["BUSES", "V (V)", "Angle (deg)", "Reference (V)", "Drop (%)"],
    ...report.buses.map((r) => [r.id, n(r.voltage.abs()), n(angle(r.voltage)), n(r.reference), n(r.drop)]), [],
    ["SECTIONS", "From", "To", "I (A)", "Voltage across (V)", "Drop (%)", "Losses P (W)", "Losses Q (var)", "Loading (%)"],
    ...report.sections.map((r) => [r.id, r.from, r.to, n(r.current), n(r.voltage), n(r.drop), n(r.loss.re), n(r.loss.im), n(r.loading === null ? null : r.loading * 100)]), [],
    ["LOADS", "Bus", "V (V)", "Reference (V)", "Drop (%)", "I (A)", "P (W)", "Q (var)", "S (VA)", "PF"],
    ...report.loads.map((r) => [r.id, r.at, n(r.voltage), n(r.reference), n(r.drop), n(r.current), ...s(r.power)]),
  ];
  return "\uFEFF" + rows.map((row) => row.join(";")).join("\r\n") + "\r\n"; // the BOM makes Excel read UTF-8
}
