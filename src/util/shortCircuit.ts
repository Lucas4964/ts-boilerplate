import { Complex } from "../core/Complex";
import { SimulationManager } from "../core/SimulationManager";
import { ControlledImpedanceElm } from "../elements/ControlledImpedanceElm";
import type { SimElement } from "../elements/SimElement";
import { Serializer } from "../io/Serializer";
import type { Point } from "../geom/Point";

export interface FaultOptions {
  faultImpedance: Complex; // per phase in a three-phase fault, total in the others (Ω)
  voltageFactor: number; // multiplies the prefault voltage (c of IEC 60909); 1 = as simulated
  loads: "ignored" | "impedance"; // constant-power loads; R, L and C always take part
}
/** Null fields mean that no current can flow (no galvanic path back to the source). */
export interface Fault {
  name: string;
  voltage: Complex; // prefault (Thevenin) voltage, with the voltage factor
  impedance: Complex | null; // Thevenin impedance, without the fault impedance
  current: number; // steady short-circuit current (A RMS); Infinity at an ideal source
  peak: number; // first-cycle peak (A)
  power: number; // short-circuit power (VA)
}

/** Below this an ideal source feeds the fault directly: the current is unbounded. */
const ZERO_OHMS = 1e-9;

/** Largest first-cycle peak: κ·√2·I with the κ of IEC 60909-0, κ = 1.02 + 0.98·e^(−3R/X). */
export function peakCurrent(rms: number, z: Complex): number {
  return rms * Math.SQRT2 * (1.02 + (z.im > 0 ? 0.98 * Math.exp((-3 * z.re) / z.im) : 0));
}

/**
 * Bolted (or impedant) faults at one point to ground, between two points, or at the
 * three phases A, B, C. Works on a copy, so the simulated circuit is not disturbed.
 * Points are circuit terminals. The network is the phasor one: sources keep their
 * voltage behind the impedances drawn, and transformers their own model.
 */
export function shortCircuit(source: SimElement[], frequency: number, points: Point[], options: FaultOptions): Fault[] {
  const elements = Serializer.load(Serializer.dump(source));
  if (options.loads === "ignored") {
    for (const el of elements) if (el instanceof ControlledImpedanceElm) el.power = el.reactivePowerValue = 0;
  }
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analysisFrequency = frequency;
  engine.analyzeCircuit(elements);
  engine.solvePhasor();
  if (engine.stopMessage) throw new Error(engine.stopMessage);
  if (elements.some((el) => el instanceof ControlledImpedanceElm && !el.hasValidPhasorOperatingPoint)) {
    throw new Error("The constant-power loads have no valid operating point. Ignore them, or fix the circuit first.");
  }
  const nodes = points.map((p) => {
    for (const el of elements) {
      const post = el.getPostCountPoints().findIndex((q) => q.x === p.x && q.y === p.y);
      if (post >= 0) return el.nodes[post];
    }
    throw new Error("A selected point is no longer in the circuit.");
  });
  if (new Set(nodes).size < nodes.length) throw new Error("The selected points are already connected to each other.");

  const zf = options.faultImpedance, c = options.voltageFactor;
  const simple = (name: string, p: number, q: number, share: number): Fault => {
    const { voltage: [v], impedance: [[z]] } = engine.thevenin([[p, q]]);
    const voltage = v.scale(c);
    if (!engine.sameIsland(p, q)) return { name, voltage, impedance: null, current: 0, peak: 0, power: 0 };
    return describe(name, voltage, z, z.add(zf), share);
  };
  if (nodes.length === 1) {
    if (nodes[0] === 0) throw new Error("The selected point is the ground itself.");
    return [simple("Point to ground", nodes[0], 0, 1)];
  }
  if (nodes.length === 2) return [simple("Between the two points", nodes[0], nodes[1], 1)];

  const [a, b, d] = nodes;
  const highest = Math.max(...elements.flatMap((el) => el.voltsPhasor.map((v) => v.abs())));
  return [threePhase(engine, nodes, zf, c, 1e-9 * highest), simple("Phase A to B", a, b, 1), simple("Phase B to C", b, d, 1), simple("Phase C to A", d, a, 1),
    ...["A", "B", "C"].filter((_, i) => nodes[i] !== 0).map((name) => simple(`Phase ${name} to ground`, nodes["ABC".indexOf(name)], 0, 1))];
}

function describe(name: string, voltage: Complex, impedance: Complex, total: Complex, phases: number): Fault {
  const current = total.abs() < ZERO_OHMS ? Infinity : voltage.abs() / total.abs();
  return { name, voltage, impedance, current, peak: peakCurrent(current, total), power: phases * voltage.abs() * current };
}

/**
 * The three phases joined through Zf each, without using the ground, so an isolated
 * network works too. Two loops: Vac = Zf·(2Ia + Ib) + ..., Vbc = Zf·(Ia + 2Ib) + ...
 * Reports the phase with the largest current, against the centre of the three voltages.
 * Voltages up to `noise` are rounding: V/I would be meaningless there.
 */
function threePhase(engine: SimulationManager, [a, b, d]: number[], zf: Complex, c: number, noise: number): Fault {
  const name = "Three-phase";
  const { voltage: [vac, vbc], impedance: z } = engine.thevenin([[a, d], [b, d]]);
  const phase = [vac.scale(2).sub(vbc), vbc.scale(2).sub(vac), vac.add(vbc).neg()].map((v) => v.scale(c / 3));
  if (!engine.sameIsland(a, d) || !engine.sameIsland(b, d)) {
    return { name, voltage: phase[0], impedance: null, current: 0, peak: 0, power: 0 };
  }
  const m = [[z[0][0].add(zf.scale(2)), z[0][1].add(zf)], [z[1][0].add(zf), z[1][1].add(zf.scale(2))]];
  const det = m[0][0].mul(m[1][1]).sub(m[0][1].mul(m[1][0]));
  if (Math.max(m[0][0].abs(), m[1][1].abs()) < ZERO_OHMS || det.abs() < ZERO_OHMS ** 2) {
    return describe(name, phase[0], Complex.ZERO, Complex.ZERO, 3);
  }
  const ia = vac.mul(m[1][1]).sub(vbc.mul(m[0][1])).div(det).scale(c);
  const ib = vbc.mul(m[0][0]).sub(vac.mul(m[1][0])).div(det).scale(c);
  const currents = [ia, ib, ia.add(ib).neg()];
  const worst = currents.reduce((best, i, k) => (i.abs() > currents[best].abs() ? k : best), 0);
  if (Math.max(...phase.map((v) => v.abs())) <= noise) { // mean of the three loops, two phases each
    const mean = z[0][0].add(z[1][1]).scale(2).sub(z[0][1]).sub(z[1][0]).scale(1 / 6);
    return describe(name, phase[worst], mean, mean.add(zf), 3);
  }
  const total = phase[worst].div(currents[worst]);
  return describe(name, phase[worst], total.sub(zf), total, 3);
}
