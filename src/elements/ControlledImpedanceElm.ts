import type { CurrentSense, CurrentSensePhasor, PowerControl } from "./SimElement";
import { LoadElm } from "./LoadElm";
import type { Field } from "./LoadElm";
import { PowerBranch } from "./PowerBranch";
import type { ConstantPowerLoad } from "./PowerBranch";
import { PowerSpec } from "./PowerSpec";
import type { PowerInputMode } from "./PowerSpec";
import { Graphics } from "../ui/Graphics";
import { Point } from "../geom/Point";
import { registerElement } from "./ElementRegistry";
import { getUnitText, formatPolar, formatNumber } from "../util/format";
import { Complex } from "../core/Complex";
import type { SimulationManager } from "../core/SimulationManager";

// CONTROLLED IMPEDANCE (P, PF) — a load specified by what it *consumes* rather
// than by an impedance value: the user sets the active power P and the power
// factor, and the impedance retunes itself against whatever voltage it sees, so
// P and PF hold as the circuit voltage changes. This is the constant-PQ load of
// power-flow programs (neither Falstad nor PSpice ship an equivalent primitive).
//
// The math is closed-form. With S = P + jQ absorbed, φ = acos(PF) and
// Q = ±P·tan(φ) (+ = inductive/lagging, − = capacitive/leading):
//
//     S = V·conj(I),  I = Y·V   ⟹   S = |V|²·conj(Y)   ⟹   Y = (P − jQ)/|V|²
//
//   parallel equivalent: G = P/|V|²,  B = −Q/|V|²
//   series   equivalent: Z = 1/Y = |V|²·(P + jQ)/(P² + Q²)
//
// Phasor magnitudes are read as RMS, so V·conj(I) *is* the true complex power —
// no ½ factor, and the figure agrees with the app's own S display.
//
// Y depends on |V| which depends on Y — a fixed point. The element itself stays
// a plain linear admittance stamp: it stamps purely from its control variable
// (`controlV`) and never re-reads its own solution, so `stampPhasor` is a pure
// function and `nonLinear()` stays false (the transient fast path is untouched).
// The iteration is owned by the phasor solve's Newton driver via powerControl().
//
// Successive substitution (re-stamping Y from the previous solve) was tried and
// is NOT viable in general: when the star point of a wye floats, the balanced
// solution is a DOUBLE root — d/dVn of Σ Sᵢ/(Vᵢ − Vn) is zero there — so the
// substitution map has gain exactly 1 in the neutral-shift mode. It never
// contracts, and the neutral collapses onto the heaviest phase; relaxation
// cannot fix an eigenvalue of 1. See SimulationManager.solvePhasorNewton.
//
// That same Jacobian doubles as a PHYSICAL stability test: modelling the load's
// control as a lag, τ·dv/dt = F(v) − v, an operating point is stable iff the
// substitution map's eigenvalues have real part < 1. For an isolated star point
// the test always fails: its two non-trivial eigenvalues sum to exactly 2
// (trace = 2.000000, measured across many power vectors), so they can never both
// be < 1 — the balanced case sits right on the boundary at (1, 1). Worse, BOTH
// algebraic solutions of an unbalanced isolated wye carry the SAME eigenvalue
// pair, so neither is "the" physical one: the configuration simply has no stable
// operating point. Grounding the star point pins Vn = 0, decouples the phases,
// and removes the mode — which is why grounding always fixes it.
//
// When P is beyond the maximum transferable power no real solution exists. The
// control then SATURATES at |Y| = Y_MAX (a graceful collapse) and reports it,
// rather than stopping the simulation.
export class ControlledImpedanceElm extends LoadElm implements ConstantPowerLoad {
  private spec = new PowerSpec();
  private branch = new PowerBranch(() => this.spec);
  readonly powerBranches = [this.branch];

  get power(): number { return this.spec.p; }
  set power(v: number) { this.spec.power = v; }
  get powerFactor(): number { return this.spec.powerFactor; }
  set powerFactor(v: number) { this.spec.powerFactor = v; }
  get lagging(): boolean { return this.spec.lagging; }
  set lagging(v: boolean) { this.spec.lagging = v; }
  get inputMode(): PowerInputMode { return this.spec.inputMode; }
  set inputMode(v: PowerInputMode) { this.spec.inputMode = v; }
  get reactivePowerValue(): number { return this.spec.reactivePowerValue; }
  set reactivePowerValue(v: number) { this.spec.reactivePowerValue = v; }
  /** Reactive power absorbed, signed: + inductive (lagging), − capacitive. */
  reactivePower(): number {
    return this.spec.q;
  }

  /** Whether the last solve represents the requested load, rather than its numerical limit. */
  get hasValidPhasorOperatingPoint(): boolean {
    return this.branch.isValid;
  }
  /** Series impedance of the admittance actually used by the last phasor solve. */
  getEquivalentImpedance(): Complex | null {
    return this.branch.equivalentImpedance();
  }
  branchEnds(): [number, number] {
    return [0, 1];
  }
  disconnect(): void {
    this.inputMode = "p-q";
    this.power = this.reactivePowerValue = 0;
  }

  override getType(): string {
    return "ControlledImpedanceElm";
  }
  override getPostCount(): number {
    return 2;
  }
  override getPost(n: number): Point {
    return n === 0 ? this.point1 : this.point2;
  }

  override setPoints(): void {
    super.setPoints();
    this.calcLeads(32);
  }

  // Open in transient and while the Newton driver seeds it: not a path to ground.
  override galvanicPairs(): [number, number][] {
    return [];
  }
  override currentPaths(): [number, number][] {
    return []; // see powerControls()
  }

  // Expose the existing linear stamp to a bound current-controlled source. It
  // must use this Newton iteration's control voltage, not the previous admittance.
  override currentSense(): CurrentSense {
    return { kind: "linear", p: this.nodes[0], n: this.nodes[1], g: 0, iConst: 0 };
  }
  override currentSensePhasor(): CurrentSensePhasor {
    return { kind: "linear", p: this.nodes[0], n: this.nodes[1], y: this.branch.assumedAdmittance(), iConst: Complex.ZERO };
  }

  // --- transient: this element is phasor-only, so it stamps nothing (open) ---
  override stamp(_sim: SimulationManager): void {}
  override calculateCurrent(): void {
    this.current = 0;
  }

  // --- phasor: the self-tuning admittance ------------------------------------

  override stampPhasor(sim: SimulationManager): void {
    this.branch.stamp(sim, this.nodes[0], this.nodes[1]);
  }
  override powerControls(): PowerControl[] {
    return this.branch.controls([this.nodes[0], this.nodes[1]], () => this.voltsPhasor[0].sub(this.voltsPhasor[1]).abs());
  }
  override calculateCurrentPhasor(): void {
    this.currentPhasor = this.voltsPhasor[0].sub(this.voltsPhasor[1]).mul(this.branch.admittance);
  }
  override reset(): void {
    super.reset();
    this.branch.reset();
  }

  // --- drawing --------------------------------------------------------------
  // A plain load box, drawn in a lead-aligned local frame (ResistorElm's idiom)
  // so it follows any orientation. The reference "*" marks the + terminal.
  override draw(g: Graphics): void {
    const hs = 10;
    this.setBboxP(this.point1, this.point2, hs);
    this.color(g);
    g.drawLineP(this.point1, this.lead1);
    g.drawLineP(this.point2, this.lead2);
    const len = Math.hypot(this.lead2.x - this.lead1.x, this.lead2.y - this.lead1.y);
    if (len > 0) {
      const ux = (this.lead2.x - this.lead1.x) / len;
      const uy = (this.lead2.y - this.lead1.y) / len;
      g.save();
      g.transform(ux, uy, -uy, ux, this.lead1.x, this.lead1.y);
      g.ctx.strokeRect(0, -hs, len, 2 * hs);
      g.restore();
    }
    this.doDots(g);
    this.drawValues(g, this.canvasValueText(), hs + 6);
    this.drawReferenceMark(g, 15);
    this.drawPosts(g);
  }

  // Just the power — the PF and its kind would crowd the canvas; both are in the
  // edit dialog and the info panel.
  protected override canvasValueText(): string {
    return this.spec.amountText();
  }

  // --- editing / info -------------------------------------------------------

  protected override fields(): Field[] {
    const specs = [this.spec];
    return [PowerSpec.modeField(specs), this.spec.amountField(), this.spec.secondField(), ...PowerSpec.kindFields(specs)];
  }

  // The saved order dates from when only P + PF existed: P, PF, type, mode, Q (and S if typed).
  override getDumpAttributes(): number[] {
    const { inputMode, powerFactor, lagging, reactivePowerValue, apparentPower } = this.spec;
    return [this.power, powerFactor, lagging ? 1 : 0, ...(inputMode === "s-pf" ? [2, 0, apparentPower] : inputMode === "p-q" ? [1, reactivePowerValue] : [0, reactivePowerValue])];
  }
  override applyDumpAttributes(a: number[]): void {
    this.inputMode = a[3] === 2 ? "s-pf" : a[3] === 1 ? "p-q" : "p-pf";
    // Stored as given: import rejects invalid values instead of replacing them.
    if (a.length > 0) this.power = a[0];
    if (a.length > 1) this.powerFactor = a[1];
    if (a.length > 2) this.lagging = a[2] !== 0;
    this.reactivePowerValue = Number.isFinite(a[4]) ? a[4] : 0;
    if (a.length > 5) this.spec.apparentPower = a[5];
  }

  override getInfo(): string[] {
    return [
      "Constant Power Load",
      "Phasor mode only — open circuit in transient",
      "Target: " + this.spec.describe(),
    ];
  }

  override getInfoPhasor(): string[] {
    const v = this.getVoltageDiffPhasor();
    const i = this.getCurrentPhasor();
    const s = v.mul(i.conj()); // = P + jQ actually absorbed
    const smag = s.abs();
    const pfActual = smag > 0 ? s.re / smag : 1;
    // Series equivalent Z = 1/Y (guard the pre-solve state where Y is still 0).
    const y = this.branch.admittance, open = y.abs() === 0;
    const z = open ? Complex.ZERO : Complex.ONE.div(y);
    return [
      "Constant Power Load",
      "Target: " + this.spec.describe(),
      "V = " + formatPolar(v, "V"),
      "I = " + formatPolar(i, "A"),
      "P = " + getUnitText(s.re, "W") + "   Q = " + getUnitText(s.im, "var"),
      "PF = " + (smag === 0 ? "undefined" : formatNumber(Math.abs(pfActual)) + (s.im > 0 ? " lag" : s.im < 0 ? " lead" : "")),
      open ? "Z eq = open" :
        "Z eq = " + getUnitText(z.re, "Ω") + (z.im >= 0 ? " + j" : " − j") + getUnitText(Math.abs(z.im), "Ω"),
      "Y eq = " + getUnitText(y.re, "S") + (y.im >= 0 ? " + j" : " − j") + getUnitText(Math.abs(y.im), "S"),
      ...PowerBranch.warnings([this.branch]),
    ];
  }
}

registerElement({
  name: "ControlledImpedanceElm",
  label: "Constant Power Load",
  group: "Passive",
  dumpType: 210,
  ctor: (x, y) => new ControlledImpedanceElm(x, y),
});
