import { Complex } from "../core/Complex";
import { SimulationManager } from "../core/SimulationManager";
import { ControlledImpedanceElm } from "../elements/ControlledImpedanceElm";
import { ControlledSourceElm } from "../elements/ControlledSourceElm";
import { CurrentProbeElm } from "../elements/CurrentProbeElm";
import { ElementRegistry } from "../elements/ElementRegistry";
import { isAtOperatingPoint, isConstantPower, isUnsupplied } from "../elements/PowerBranch";
import type { ConstantPowerLoad } from "../elements/PowerBranch";
import { ThreePhasePowerLoadElm } from "../elements/ThreePhasePowerLoadElm";
import { ThreePhaseRLCLoadElm } from "../elements/ThreePhaseRLCLoadElm";
import type { SimElement } from "../elements/SimElement";
import { Serializer } from "../io/Serializer";
import { Point } from "../geom/Point";

export interface ImpedancePart {
  type: "ResistorElm" | "InductorElm" | "CapacitorElm" | "OpenCircuitElm";
  value?: number;
}
export interface ImpedanceStudy { elements: SimElement[]; frequency: number }

const finite = (z: Complex): boolean => Number.isFinite(z.re) && Number.isFinite(z.im);
const positive = (v: number): boolean => Number.isFinite(v) && v > 0;

/** Null means a true open load. No near-zero threshold changes the captured circuit. */
export function equivalentParts(z: Complex | null, frequency: number): ImpedancePart[] {
  const omega = 2 * Math.PI * frequency;
  if (!positive(omega)) throw new Error("The reference frequency must be finite and positive.");
  if (z === null) return [{ type: "OpenCircuitElm" }];
  if (!finite(z) || z.re < 0 || (z.re === 0 && z.im === 0)) throw new Error("Invalid equivalent impedance.");
  const parts: ImpedancePart[] = [];
  if (z.re > 0) parts.push({ type: "ResistorElm", value: z.re });
  if (z.im > 0) parts.push({ type: "InductorElm", value: z.im / omega });
  if (z.im < 0) parts.push({ type: "CapacitorElm", value: (-1 / z.im) / omega });
  if (parts.some((p) => !positive(p.value!))) throw new Error("Equivalent component value overflowed or underflowed.");
  return parts;
}

function onSegment(p: Point, a: Point, b: Point): boolean {
  const dx = b.x - a.x, dy = b.y - a.y;
  const length2 = dx * dx + dy * dy;
  if (length2 === 0) return p.x === a.x && p.y === a.y;
  const t = ((p.x - a.x) * dx + (p.y - a.y) * dy) / length2;
  return t >= 0 && t <= 1 && Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) < 1e-6;
}

/** A new node must not land on another terminal, component span or ideal wire. */
export function findSeriesMidpoint(load: SimElement, elements: SimElement[], allocated: Point[], grid: number): Point {
  if (!positive(grid)) throw new Error("Invalid circuit grid.");
  const a = load.getPost(0), b = load.getPost(1);
  const dx = b.x - a.x, dy = b.y - a.y, length = Math.hypot(dx, dy);
  if (![a.x, a.y, b.x, b.y, length].every(Number.isFinite)) throw new Error("Non-finite load geometry.");
  const mx = a.x / 2 + b.x / 2, my = a.y / 2 + b.y / 2;
  const snap = (v: number): number => Math.round(v / grid) * grid;
  const ux = length ? -dy / length : 0, uy = length ? dx / length : 1;
  for (let step = 0; step <= 32; step++) {
    for (const sign of step ? [1, -1] : [1]) {
      const p = new Point(snap(mx + ux * step * sign * grid), snap(my + uy * step * sign * grid));
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (Math.hypot(p.x - a.x, p.y - a.y) < 2 * grid || Math.hypot(p.x - b.x, p.y - b.y) < 2 * grid) continue;
      if (allocated.some((q) => p.x === q.x && p.y === q.y)) continue;
      if (elements.some((el) => el.getPostCountPoints().some((q) => p.x === q.x && p.y === q.y))) continue;
      if (elements.some((el) => el !== load && el.getPostCount() > 0 && onSegment(p, el.point1, el.point2))) continue;
      return p;
    }
  }
  throw new Error("No safe series node within 32 grid steps.");
}

function solve(elements: SimElement[], frequency: number): SimulationManager {
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analysisFrequency = frequency;
  engine.analyzeCircuit(elements);
  engine.solvePhasor();
  if (engine.stopMessage) throw new Error("Solver: " + engine.stopMessage);
  if (!engine.powerFlowConverged || !elements.every(isAtOperatingPoint)) {
    throw new Error("The constant-power flow did not converge to an unlimited operating point.");
  }
  if (elements.some((el) => el.voltsPhasor.some((v) => !finite(v))
    || !finite(el.getCurrentPhasor()) || el.getPostCountPoints().some((_, n) => !finite(el.getPostCurrentPhasor(n))))) {
    throw new Error("The operating point contains non-finite results.");
  }
  return engine;
}

export function assertEquivalent(actual: Complex, expected: Complex, label: string): void {
  if (!finite(actual) || !finite(expected) || actual.sub(expected).abs() > 1e-6 * Math.max(1, expected.abs())) {
    throw new Error("Impedance study is not electrically equivalent: " + label + ".");
  }
}

/** Impedance captured in each branch of a load; null for a branch that takes no power. */
function capturedImpedances(load: ConstantPowerLoad): (Complex | null)[] {
  return load.powerBranches.map((branch) => {
    if (branch.isOpen) return null;
    const z = branch.equivalentImpedance(), { p, q } = branch.requested;
    if (z === null) throw new Error("No finite captured impedance.");
    if ((p > 0 && z.re === 0) || (q !== 0 && z.im === 0)) throw new Error("A nonzero impedance component underflowed to zero.");
    return z;
  });
}
/** A three-phase load becomes the R-L-C block that draws the same currents from the same terminals. */
function threePhaseEquivalent(load: ThreePhasePowerLoadElm, frequency: number): ThreePhaseRLCLoadElm {
  const result = ElementRegistry.createByName(load.wye ? "WyeRLCElm" : "DeltaRLCElm", load.x, load.y) as ThreePhaseRLCLoadElm;
  result.spec.assign(capturedImpedances(load).map((z) => {
    const value = (type: string): number => equivalentParts(z, frequency).find((part) => part.type === type)?.value ?? 0;
    return { r: value("ResistorElm"), l: value("InductorElm"), c: value("CapacitorElm") };
  }));
  result.orientation = load.orientation;
  result.setPosition(load.x, load.y, load.x2, load.y2);
  return result;
}

/** All solving and geometry changes happen on reconstructed objects, never on the source. */
export function createImpedanceStudy(original: SimElement[], frequency: number, grid = 16): ImpedanceStudy {
  if (!original.some(isConstantPower)) throw new Error("No constant-power loads in this circuit.");
  const elements = Serializer.load(Serializer.snapshot(original));
  for (const el of elements) {
    if (!(el instanceof ControlledImpedanceElm)) continue;
    if (!Number.isFinite(el.power) || el.power < 0 || !Number.isFinite(el.reactivePower())
      || (el.inputMode === "p-pf" && (el.power <= 0 || !positive(el.powerFactor) || el.powerFactor > 1))) {
      throw new Error("Invalid constant-power parameters at (" + el.x + ", " + el.y + ").");
    }
  }
  equivalentParts(null, frequency);
  solve(elements, frequency);
  const reference = elements.map((el) => ({
    volts: el.voltsPhasor.slice(0, el.getPostCount()),
    currents: el.getPostCountPoints().map((_, n) => el.getPostCurrentPhasor(n)),
    binding: el instanceof CurrentProbeElm ? el.binding : null,
  }));
  const replacements = new Map<SimElement, SimElement[]>();
  const allocated: Point[] = [];
  const converted: SimElement[] = [];
  for (let index = 0; index < elements.length; index++) {
    const el = elements[index];
    if (!isConstantPower(el)) {
      replacements.set(el, [el]);
      converted.push(el);
      continue;
    }
    try {
      if (isUnsupplied(el)) throw new Error("no source reaches it. Connect it or remove it first.");
      if (el instanceof ThreePhasePowerLoadElm) {
        const block = threePhaseEquivalent(el, frequency);
        replacements.set(el, [block]);
        converted.push(block);
        continue;
      }
      const parts = equivalentParts(capturedImpedances(el)[0], frequency);
      const a = el.getPost(0), b = el.getPost(1);
      const mid = parts.length === 2 ? findSeriesMidpoint(el, [...elements, ...converted], allocated, grid) : null;
      if (mid) allocated.push(mid);
      const group = parts.map((part, n) => {
        const start = n === 0 ? a : mid!, end = n === parts.length - 1 ? b : mid!;
        const result = ElementRegistry.createByName(part.type, start.x, start.y);
        if (!result) throw new Error("Unregistered study component: " + part.type);
        result.load(start.x, start.y, end.x, end.y, 0, part.value === undefined ? [] : [part.value]);
        return result;
      });
      replacements.set(el, group);
      converted.push(...group);
    } catch (error) {
      throw new Error("Load " + (index + 1) + " at (" + el.x + ", " + el.y + "): " + (error as Error).message);
    }
  }

  const voltageTargets = new Map<SimElement, SimElement>();
  elements.forEach((el, index) => {
    if (el instanceof ControlledSourceElm && el.controlTarget) {
      const target = el.controlTarget, group = replacements.get(target)!;
      if (group.length === 2 && el.controlQuantity === "voltage") {
        let probe = voltageTargets.get(target);
        if (!probe) {
          probe = ElementRegistry.createByName("DiffVoltageProbeElm", target.x, target.y)!;
          probe.setPosition(target.x, target.y, target.x2, target.y2);
          voltageTargets.set(target, probe);
          converted.push(probe);
        }
        el.controlTarget = probe;
      } else el.controlTarget = group[0];
    }
    if (el instanceof CurrentProbeElm && reference[index].binding) {
      const binding = reference[index].binding!;
      const group = replacements.get(binding.target)!;
      el.setPreferredBinding(binding.postIndex === 1 ? group[group.length - 1] : group[0], binding.postIndex);
    }
  });

  solve(converted, frequency);
  elements.forEach((el, index) => {
    const group = replacements.get(el)!;
    reference[index].volts.forEach((v, n) => {
      const target = group.length === 2 && n === 1 ? group[1] : group[0];
      assertEquivalent(target.voltsPhasor[n], v, "element " + (index + 1) + " terminal " + n + " voltage");
    });
    if (!(el instanceof ControlledImpedanceElm)) reference[index].currents.forEach((i, n) => {
      assertEquivalent(group[0].getPostCurrentPhasor(n), i, "element " + (index + 1) + " terminal " + n + " current");
    });
    const binding = reference[index].binding;
    if (el instanceof CurrentProbeElm && binding && el.binding) {
      const sourceIndex = elements.indexOf(binding.target);
      assertEquivalent(el.binding.target.getPostCurrentPhasor(el.binding.postIndex),
        reference[sourceIndex].currents[binding.postIndex], "current probe " + (index + 1));
    }
  });
  return { elements: converted, frequency };
}
