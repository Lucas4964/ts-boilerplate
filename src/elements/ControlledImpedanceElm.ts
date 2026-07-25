import { SimElement } from "./SimElement";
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
// WHY THIS NEEDS NO SOLVER CHANGES (unlike a nonlinear I = P/V load): Y depends
// on |V| which depends on Y — a fixed point, but the element itself stays a
// plain linear admittance stamp. The iteration rides the engine's EXISTING
// `phasorDirty` flag: stampPhasor() reads |V| from the previous solve, stamps
// the updated Y, and asks for another solve while the operating point is still
// moving (UIManager re-solves each frame while dirty). `nonLinear()` stays
// false, so the linear fast path is untouched.
//
// Convergence: for a Thévenin source (Voc, R) at PF = 1 the iteration is
// V←Voc·V²/(V²+RP), whose fixed point is V² − Voc·V + RP = 0 and whose
// derivative there is 2RP/(Voc·V*) — strictly < 1 across the whole feasible
// range, reaching 1 only at the maximum-transferable-power point P = Voc²/4R.
// So plain iteration converges monotonically; it only slows near that limit.
//
// Beyond that limit no real solution exists (voltage collapse). Rather than
// failing, the control SATURATES at |Y| = Y_MAX, reports `saturated`, and the
// simulation keeps running.
const Y_OPEN = 1e-9; // cold start: near-open, so the first solve returns Voc
const Y_MAX = 1e6; // saturation clamp (|Z| ≥ 1 µΩ) — graceful voltage collapse
const V_EPS = 1e-9; // |V| below this = "no operating point in this solve"
const V_TOL = 1e-9; // relative |V| change counted as still moving
const BIG_MOVE = 0.01; // relative jump that means "the circuit changed", not fine tuning
const MAX_PASSES = 400; // budget for the slow tail, so we never re-solve forever
const MAX_COLD_STARTS = 3; // dead/floating node: stop re-solving instead of spinning

export class ControlledImpedanceElm extends SimElement {
  power = 1000; // target active power P (W)
  powerFactor = 1; // target |PF|, 0 < PF ≤ 1
  lagging = true; // true = inductive (current lags), false = capacitive

  private yUsed: Complex = Complex.ZERO; // admittance actually stamped
  /** The control system's MEMORY: last operating-point |V|. Deliberately kept
   *  across re-analyses (see bindMeasurement) so the loop can warm-start. */
  private vmagLast = 0;
  private passes = 0;
  private coldStarts = 0;
  private saturated = false;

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

  /**
   * Called by analyzeCircuit() on every element after every re-analysis — which
   * is also where allocNodes() has just zeroed voltsPhasor. Re-arm the per-solve
   * bookkeeping so the control loop always gets a fresh budget, but KEEP
   * `vmagLast`: it is the control memory that lets stampPhasor warm-start
   * instead of falling back to the open-circuit guess.
   */
  override bindMeasurement(_elmList: SimElement[]): void {
    this.passes = 0;
    this.coldStarts = 0;
    this.saturated = false;
  }

  // --- transient: this element is phasor-only, so it stamps nothing (open) ---
  override stamp(_sim: SimulationManager): void {}
  override calculateCurrent(): void {
    this.current = 0;
  }

  // --- phasor: the self-tuning admittance ------------------------------------

  override stampPhasor(sim: SimulationManager): void {
    const measured = this.voltsPhasor[0].sub(this.voltsPhasor[1]).abs();

    // EVERY re-analysis zeroes voltsPhasor (allocNodes), so the first solve after
    // one always reads |V| = 0. That pass carries no operating point, and the
    // control loop MUST get another one — this is the trigger asymmetry that
    // used to freeze the element (a mode toggle re-solved without zeroing, which
    // is why toggling transient↔phasor "fixed" it by hand).
    if (measured < V_EPS) {
      if (this.vmagLast > V_EPS) {
        // Warm start: re-stamp from memory — the same escape the mode toggle
        // performed manually, now automatic. The solve comes back on point.
        const yWarm = this.admittanceFor(this.vmagLast);
        this.yUsed = yWarm;
        sim.stampAdmittance(this.nodes[0], this.nodes[1], yWarm);
        sim.phasorDirty = true; // one pass to confirm/refine the operating point
        return;
      }
      // Genuine cold start: near-open, so the solve hands back the open-circuit
      // voltage and we land in the STABLE (high-V, low-I) root's basin.
      this.yUsed = new Complex(Y_OPEN, 0);
      this.saturated = false;
      sim.stampAdmittance(this.nodes[0], this.nodes[1], this.yUsed);
      // Bounded, so a dead/floating node settles instead of re-solving forever.
      if (this.coldStarts < MAX_COLD_STARTS) {
        this.coldStarts++;
        sim.phasorDirty = true;
      }
      return;
    }

    const vmag = measured;
    const y = this.admittanceFor(vmag);
    this.yUsed = y;
    sim.stampAdmittance(this.nodes[0], this.nodes[1], y);

    // Control loop: keep re-solving while the operating point is still moving.
    const rel = Math.abs(vmag - this.vmagLast) / Math.max(vmag, 1e-30);
    this.vmagLast = vmag;
    this.coldStarts = 0; // we have a live operating point again
    if (rel > BIG_MOVE) this.passes = 0; // a real change: refresh the budget
    if (rel > V_TOL) {
      if (this.passes < MAX_PASSES) {
        this.passes++;
        sim.phasorDirty = true;
      }
    } else {
      this.passes = 0; // settled
    }
  }

  override calculateCurrentPhasor(): void {
    this.currentPhasor = this.voltsPhasor[0].sub(this.voltsPhasor[1]).mul(this.yUsed);
  }

  override reset(): void {
    super.reset();
    this.yUsed = Complex.ZERO;
    this.vmagLast = 0; // a full reset also clears the control memory
    this.passes = 0;
    this.coldStarts = 0;
    this.saturated = false;
  }

  // --- drawing --------------------------------------------------------------
  // A load box with a diagonal arrow through it — the classic "adjustable"
  // marking, drawn in a lead-aligned local frame (ResistorElm's idiom) so it
  // follows any orientation.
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
      const ctx = g.ctx;
      ctx.strokeRect(0, -hs, len, 2 * hs);
      // diagonal "controlled" arrow, tip at the upper right
      const x0 = len * 0.12;
      const y0 = hs * 1.5;
      const x1 = len * 0.88;
      const y1 = -hs * 1.5;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();
      const dx = x1 - x0;
      const dy = y1 - y0;
      const dl = Math.hypot(dx, dy) || 1;
      const ax = dx / dl;
      const ay = dy / dl;
      const head = 6;
      ctx.beginPath(); // arrowhead: two barbs back from the tip
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - head * (ax * 0.87 - ay * 0.5), y1 - head * (ay * 0.87 + ax * 0.5));
      ctx.moveTo(x1, y1);
      ctx.lineTo(x1 - head * (ax * 0.87 + ay * 0.5), y1 - head * (ay * 0.87 - ax * 0.5));
      ctx.stroke();
      g.restore();
    }
    this.doDots(g);
    this.drawValues(g, this.canvasValueText(), hs + 6);
    this.drawReferenceMark(g);
    this.drawPosts(g);
  }

  protected override canvasValueText(): string {
    const pf = round4(this.powerFactor);
    const kind = this.powerFactor >= 1 ? "" : this.lagging ? " ind" : " cap";
    return getShortUnitText(this.power, "W") + " fp" + pf + kind;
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
    this.passes = 0; // let the control re-converge to the new target
  }
  override setEditChoice(n: number, choiceIndex: number): void {
    if (n === 2) this.lagging = choiceIndex === 0;
    this.passes = 0;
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
    if (this.saturated) {
      lines.push("⚠ Saturated: P exceeds the maximum transferable power (voltage collapse)");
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
