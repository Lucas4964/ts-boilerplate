import { Complex } from "../core/Complex";
import type { SimulationManager } from "../core/SimulationManager";
import type { PowerControl, SimElement } from "./SimElement";

const Y_OPEN = 1e-9; // "not initialised yet": near-open, so a solve returns Voc
const Y_MAX = 1e6; // saturation clamp (|Z| ≥ 1 µΩ) — graceful voltage collapse
const V_EPS = 1e-9; // control voltage below this = not initialised

/**
 * One branch absorbing a constant complex power, solved as an admittance that the
 * Newton driver of the phasor solve retunes. The theory is in ControlledImpedanceElm.
 */
export class PowerBranch {
  /** Admittance stamped in the last solve. */
  admittance: Complex = Complex.ZERO;
  /** Newton unknown (see PowerControl): the |V| assumed when stamping. The driver
   *  seeds it from the open-circuit point on every solve — it is NOT carried over.
   *  Warm starting used to pin the solver on the collapse branch once a load had
   *  collapsed for any reason, and made the answer depend on edit history. */
  private controlV = 0;
  private saturated = false;
  private notConverged = false;
  private supplied = true;

  constructor(private target: () => { p: number; q: number }) {}

  get isOpen(): boolean {
    const { p, q } = this.target();
    return p === 0 && q === 0;
  }
  /** False when no source can feed the branch: it is then left out, as an open circuit. */
  get isSupplied(): boolean {
    return this.supplied;
  }
  get requested(): { p: number; q: number } {
    return this.target();
  }
  /** Whether the last solve represents the requested power, rather than a numerical limit. */
  get isValid(): boolean {
    return this.supplied && !this.notConverged && !this.saturated;
  }

  /** Y = (P − jQ)/|V|², clamped to Y_MAX so an infeasible P collapses gracefully. */
  private admittanceFor(vmag: number): { y: Complex; limited: boolean } {
    const { p, q } = this.target();
    const y = new Complex(p, -q).scale(1 / (vmag * vmag)), ymag = y.abs();
    return ymag > Y_MAX ? { y: y.scale(Y_MAX / ymag), limited: true } : { y, limited: false };
  }
  private assumed(): { y: Complex; limited: boolean } {
    if (this.isOpen || !this.supplied) return { y: Complex.ZERO, limited: false };
    return this.controlV > V_EPS ? this.admittanceFor(this.controlV) : { y: new Complex(Y_OPEN, 0), limited: this.saturated };
  }
  /** What stamp() puts between the nodes in the current Newton iteration. */
  assumedAdmittance(): Complex {
    return this.assumed().y;
  }

  // A PURE function of the control variable: it never re-arms phasorDirty, and the
  // result is already consistent when the solve returns.
  stamp(sim: SimulationManager, a: number, b: number): void {
    const { y, limited } = this.assumed();
    this.saturated = limited;
    this.admittance = y;
    sim.stampAdmittance(a, b, y);
    this.notConverged = !this.isOpen && this.supplied && !sim.powerFlowConverged;
  }
  /** The solver's handle on this branch; none when it takes no power. */
  controls(nodes: [number, number], solvedV: () => number): PowerControl[] {
    if (this.isOpen) this.supplied = true; // nothing to supply
    return this.isOpen ? [] : [{
      nodes, solvedV,
      setControlV: (v) => { this.controlV = v; },
      setSupplied: (supplied) => { this.supplied = supplied; },
    }];
  }

  /** Series impedance of the admittance used by the last solve; null if there is none. */
  equivalentImpedance(): Complex | null {
    if (!this.isValid) return null;
    const scale = Math.max(Math.abs(this.admittance.re), Math.abs(this.admittance.im));
    if (!Number.isFinite(scale) || scale === 0) return null;
    const z = Complex.ONE.div(this.admittance.scale(1 / scale)).scale(1 / scale);
    return Number.isFinite(z.re) && Number.isFinite(z.im) ? z : null;
  }

  reset(): void {
    this.admittance = Complex.ZERO;
    this.controlV = 0; // a full reset also clears the control memory
    this.saturated = false;
    this.notConverged = false;
    this.supplied = true;
  }

  // Two very different failures, deliberately worded apart: a real physical
  // limit vs. the solver not finding an operating point that does exist.
  static warnings(branches: PowerBranch[], tags: string[] = []): string[] {
    const loose = branches.flatMap((b, i) => (b.supplied ? [] : tags[i] ?? ""));
    if (loose.length) return [
      "⚠ " + (loose.length < branches.length ? loose.join(" and ") + " not supplied" : "Not supplied") + ": no source reaches it, so it takes no power.",
      ...PowerBranch.warnings(branches.filter((b) => b.supplied)),
    ];
    // Both causes reach here — at the maximum-transfer nose the Jacobian is
    // singular (double root), and so is a floating star point. Don't guess.
    if (branches.some((b) => b.notConverged)) return [
      "⚠ Load flow did not converge — the point shown is the best reached.",
      "   Either P is at/above the maximum transferable power, or an isolated",
      "   star point made the solution degenerate (try grounding it).",
    ];
    // Deliberately does NOT assert a single cause: the clamp is reached both by
    // a genuine transfer limit and by the degenerate collapse of a floating
    // star point, and the two are not distinguishable from here.
    if (branches.some((b) => b.saturated)) return [
      "⚠ Collapsed at the impedance floor — NOT drawing the requested P.",
      "   Either P exceeds the maximum transferable power, or an isolated",
      "   star point made the operating point degenerate — try grounding it.",
    ];
    return [];
  }
}

/** A load of constant power, single- or three-phase, as the solver and the studies see it. */
export interface ConstantPowerLoad {
  readonly powerBranches: PowerBranch[];
  /** Local terminals each branch joins. */
  branchEnds(i: number): [number, number];
  /** Take no power at all: an open circuit. */
  disconnect(): void;
}
export function isConstantPower(el: SimElement): el is SimElement & ConstantPowerLoad {
  return "powerBranches" in el;
}
/** Whether a constant-power load, or part of it, is left out because no source reaches it. */
export function isUnsupplied(el: SimElement): boolean {
  return isConstantPower(el) && el.powerBranches.some((branch) => !branch.isSupplied);
}
/** False when a constant-power load that is supplied is not at a real operating point: the
 *  whole solution is then meaningless. Others, and loads left out, never invalidate it. */
export function isAtOperatingPoint(el: SimElement): boolean {
  return !isConstantPower(el) || el.powerBranches.every((branch) => branch.isValid || !branch.isSupplied);
}
