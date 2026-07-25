import { SimElement, PowerControl } from "./SimElement";
import { Graphics } from "../ui/Graphics";
import { Point } from "../geom/Point";
import { EditInfo } from "./EditInfo";
import { registerElement } from "./ElementRegistry";
import { getUnitText, getShortUnitText, formatPolar, round4 } from "../util/format";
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
const Y_OPEN = 1e-9; // "not initialised yet": near-open, so a solve returns Voc
const Y_MAX = 1e6; // saturation clamp (|Z| ≥ 1 µΩ) — graceful voltage collapse
const V_EPS = 1e-9; // control voltage below this = not initialised

export class ControlledImpedanceElm extends SimElement {
  power = 1000; // target active power P (W)
  powerFactor = 1; // target |PF|, 0 < PF ≤ 1
  lagging = true; // true = inductive (current lags), false = capacitive

  private yUsed: Complex = Complex.ZERO; // admittance actually stamped
  /** Newton unknown (see PowerControl): the |V| this element assumes when it
   *  stamps. Owned by the phasor solve's Newton driver, which re-seeds it from
   *  the open-circuit point on every solve — it is NOT carried over. Warm
   *  starting used to pin the solver on the collapse branch once a load had
   *  collapsed for any reason, and made the answer depend on edit history. */
  private controlV = 0;
  private saturated = false;
  private notConverged = false;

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

  /** Reactive power absorbed, signed: + inductive (lagging), − capacitive. */
  private reactivePower(): number {
    const pf = Math.min(1, Math.max(1e-6, this.powerFactor));
    const q = this.power * (Math.sqrt(1 - pf * pf) / pf); // P·tan(acos(PF))
    return this.lagging ? q : -q;
  }

  /** Y = (P − jQ)/|V|² at the given operating-point magnitude, clamped to Y_MAX
   *  so an infeasible P collapses gracefully instead of diverging. Sets
   *  {@link saturated} as a side effect. */
  private admittanceFor(vmag: number): Complex {
    const y = new Complex(this.power, -this.reactivePower()).scale(1 / (vmag * vmag));
    const ymag = y.abs();
    this.saturated = ymag > Y_MAX;
    return this.saturated ? y.scale(Y_MAX / ymag) : y;
  }

  // --- transient: this element is phasor-only, so it stamps nothing (open) ---
  override stamp(_sim: SimulationManager): void {}
  override calculateCurrent(): void {
    this.current = 0;
  }

  // --- phasor: the self-tuning admittance ------------------------------------

  // The Newton driver in solvePhasor owns the iteration; this stamp is a PURE
  // function of the control variable, so it never re-arms phasorDirty and the
  // result is already consistent when the solve returns.
  override stampPhasor(sim: SimulationManager): void {
    const y = this.controlV > V_EPS ? this.admittanceFor(this.controlV) : new Complex(Y_OPEN, 0);
    this.yUsed = y;
    sim.stampAdmittance(this.nodes[0], this.nodes[1], y);
    this.notConverged = !sim.powerFlowConverged;
  }

  override powerControl(): PowerControl {
    return {
      setControlV: (v: number) => {
        this.controlV = v;
      },
      solvedV: () => this.voltsPhasor[0].sub(this.voltsPhasor[1]).abs(),
    };
  }

  override calculateCurrentPhasor(): void {
    this.currentPhasor = this.voltsPhasor[0].sub(this.voltsPhasor[1]).mul(this.yUsed);
  }

  override reset(): void {
    super.reset();
    this.yUsed = Complex.ZERO;
    this.controlV = 0; // a full reset also clears the control memory
    this.saturated = false;
    this.notConverged = false;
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
    this.drawReferenceMark(g);
    this.drawPosts(g);
  }

  // Just the power — the PF and its kind would crowd the canvas; both are in the
  // edit dialog and the info panel.
  protected override canvasValueText(): string {
    return getShortUnitText(this.power, "W");
  }

  // --- editing / info -------------------------------------------------------

  override getEditInfo(n: number): EditInfo | null {
    if (n === 0) return new EditInfo("Active Power P (W)", this.power);
    if (n === 1) return EditInfo.precise("Power Factor (0-1)", this.powerFactor);
    if (n === 2) {
      return EditInfo.choice("Type", ["Inductive (lagging)", "Capacitive (leading)"], this.lagging ? 0 : 1);
    }
    return null;
  }
  override setEditValue(n: number, value: number): void {
    if (n === 0 && value > 0) this.power = value;
    // PF = 0 would mean P = 0 with Q ≠ 0 — not representable here.
    else if (n === 1 && value > 0 && value <= 1) this.powerFactor = value;
    // The control value stays as a warm start; Newton re-converges to the new target.
  }
  override setEditChoice(n: number, choiceIndex: number): void {
    if (n === 2) this.lagging = choiceIndex === 0;
  }

  override getDumpAttributes(): number[] {
    return [this.power, this.powerFactor, this.lagging ? 1 : 0];
  }
  override applyDumpAttributes(a: number[]): void {
    if (a.length > 0 && a[0] > 0) this.power = a[0];
    if (a.length > 1 && a[1] > 0 && a[1] <= 1) this.powerFactor = a[1];
    if (a.length > 2) this.lagging = a[2] !== 0;
  }

  private targetLine(): string {
    const kind = this.lagging ? "inductive" : "capacitive";
    return "Target: " + getUnitText(this.power, "W") + " @ PF " + round4(this.powerFactor) + " " + kind;
  }

  override getInfo(): string[] {
    return [
      "Controlled Impedance (P, PF)",
      "Phasor mode only — open circuit in transient",
      this.targetLine(),
    ];
  }

  override getInfoPhasor(): string[] {
    const v = this.getVoltageDiffPhasor();
    const i = this.getCurrentPhasor();
    const s = v.mul(i.conj()); // = P + jQ actually absorbed
    const smag = s.abs();
    const pfActual = smag > 0 ? s.re / smag : 1;
    // Series equivalent Z = 1/Y (guard the pre-solve state where Y is still 0).
    const z = this.yUsed.abs() > 0 ? Complex.ONE.div(this.yUsed) : Complex.ZERO;
    const lines = [
      "Controlled Impedance (P, PF)",
      this.targetLine(),
      "V = " + formatPolar(v, "V"),
      "I = " + formatPolar(i, "A"),
      "P = " + getUnitText(s.re, "W") + "   Q = " + getUnitText(s.im, "var"),
      "PF = " + round4(Math.abs(pfActual)) + (s.im >= 0 ? " lag" : " lead"),
      "Z eq = " + getUnitText(z.re, "Ω") + (z.im >= 0 ? " + j" : " − j") + getUnitText(Math.abs(z.im), "Ω"),
      "Y eq = " + getUnitText(this.yUsed.re, "S") + (this.yUsed.im >= 0 ? " + j" : " − j") + getUnitText(Math.abs(this.yUsed.im), "S"),
    ];
    // Two very different failures, deliberately worded apart: a real physical
    // limit vs. the solver not finding an operating point that does exist.
    if (this.notConverged) {
      // Both causes reach here — at the maximum-transfer nose the Jacobian is
      // singular (double root), and so is a floating star point. Don't guess.
      lines.push("⚠ Load flow did not converge — the point shown is the best reached.");
      lines.push("   Either P is at/above the maximum transferable power, or an isolated");
      lines.push("   star point made the solution degenerate (try grounding it).");
    } else if (this.saturated) {
      // Deliberately does NOT assert a single cause: the clamp is reached both by
      // a genuine transfer limit and by the degenerate collapse of a floating
      // star point, and the two are not distinguishable from here.
      lines.push("⚠ Collapsed at the impedance floor — NOT drawing the requested P.");
      lines.push("   Either P exceeds the maximum transferable power, or an isolated");
      lines.push("   star point made the operating point degenerate — try grounding it.");
    }
    return lines;
  }
}

registerElement({
  name: "ControlledImpedanceElm",
  label: "Controlled Impedance (P, PF)",
  group: "Passive",
  dumpType: 210,
  ctor: (x, y) => new ControlledImpedanceElm(x, y),
});
