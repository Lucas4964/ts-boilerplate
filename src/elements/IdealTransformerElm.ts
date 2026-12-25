import { TransformerElm } from "./TransformerElm";
import { Graphics } from "../ui/Graphics";
import { SimElement } from "./SimElement";
import { EditInfo } from "./EditInfo";
import { registerElement } from "./ElementRegistry";
import { getUnitText, formatPolar, formatNumber } from "../util/format";
import { Complex } from "../core/Complex";
import type { SimulationManager } from "../core/SimulationManager";

// IDEAL transformer: the textbook two-port with a single parameter, the turns
// ratio n = N1/N2 — no inductance, no coupling coefficient:
//   V1 = n·V2          (voltages measured dot→non-dot, posts 0→1 and 2→3)
//   I2 = −n·I1         (power balance: V1·I1 + V2·I2 = 0)
// Classic MNA stamp (Vlach & Singhal): ONE extra current unknown j = I1 with a
// constraint row, plus KCL couplings ±1 (primary) and ∓n (secondary). Linear
// and frequency-independent, so the SAME real coefficients serve the transient
// and the phasor matrix — and it transforms any waveform, including DC (that is
// the ideal two-port's definition; a physical transformer would short DC
// through its magnetizing inductance instead).
//
// Robustness: a tiny internal series resistance rser on the constraint row
// (V1 − n·V2 = rser·j) breaks the row-dependency degeneracy of closed ideal
// constraint loops — notably a Δ–Δ bank, where the three pure constraints sum
// to the identity 0 = 0 (the delta circulating current is physically
// indeterminate without leakage). With rser every topology solves; the error
// is at the µV level, invisible at the app's 4-decimal display. It is exposed
// as an editable field so the user can push it lower (e.g. 1e-9) for topologies
// that don't need the regularization, or keep the safe 1 µΩ default.
const DEFAULT_RSER = 1e-6;

export class IdealTransformerElm extends TransformerElm {
  // Internal series resistance on the constraint row (default 1 µΩ). User-tunable.
  protected rser = DEFAULT_RSER;

  override getType(): string {
    return "IdealTransformerElm";
  }

  // One branch-current unknown (j = I1) instead of the parent's two.
  override getVoltageSourceCount(): number {
    return 1;
  }
  override setVoltageSource(n: number, vs: number): void {
    if (n === 0) this.voltSource = vs;
  }

  override stamp(sim: SimulationManager): void {
    const vn = sim.nodeCount + this.voltSource;
    const n = this.ratio;
    // KCL: I1 = j flows post0 → post1; I2 = −n·j flows post2 → post3.
    sim.stampMatrix(this.nodes[0], vn, 1);
    sim.stampMatrix(this.nodes[1], vn, -1);
    sim.stampMatrix(this.nodes[2], vn, -n);
    sim.stampMatrix(this.nodes[3], vn, n);
    // Constraint row: V1 − n·V2 = rser·j.
    sim.stampMatrix(vn, this.nodes[0], 1);
    sim.stampMatrix(vn, this.nodes[1], -1);
    sim.stampMatrix(vn, this.nodes[2], -n);
    sim.stampMatrix(vn, this.nodes[3], n);
    sim.stampMatrix(vn, vn, -this.rser);
  }

  override stampPhasor(sim: SimulationManager): void {
    const vn = sim.nodeCount + this.voltSource;
    const n = this.ratio;
    const one = Complex.ONE;
    const nc = new Complex(n, 0);
    sim.stampMatrixC(this.nodes[0], vn, one);
    sim.stampMatrixC(this.nodes[1], vn, one.neg());
    sim.stampMatrixC(this.nodes[2], vn, nc.neg());
    sim.stampMatrixC(this.nodes[3], vn, nc);
    sim.stampMatrixC(vn, this.nodes[0], one);
    sim.stampMatrixC(vn, this.nodes[1], one.neg());
    sim.stampMatrixC(vn, this.nodes[2], nc.neg());
    sim.stampMatrixC(vn, this.nodes[3], nc);
    sim.stampMatrixC(vn, vn, new Complex(-this.rser, 0));
  }

  // No companion model: nothing to refresh per step.
  override startIteration(_euler: boolean): void {}
  override doStep(_sim: SimulationManager): void {}

  // The engine delivers j = I1; the secondary current is derived (I2 = −n·I1),
  // keeping the parent's currents[] convention so getPostCurrent/draw work.
  override setCurrent(_vs: number, c: number): void {
    this.currents[0] = c;
    this.currents[1] = -this.ratio * c;
  }
  override setCurrentPhasor(_vs: number, c: Complex): void {
    this.currentPhasor = c;
    this.currentPhasor2 = c.scale(-this.ratio);
  }
  override calculateCurrentPhasor(): void {}

  // Two edit fields: the turns ratio and the internal series resistance (both
  // full precision — rser is tiny, e.g. 1e-6 or 1e-9, and must not round away).
  override getEditInfo(n: number): EditInfo | null {
    if (n === 0) return EditInfo.precise("Turns Ratio (N1:N2)", this.ratio);
    if (n === 1) return EditInfo.precise("Internal Series Resistance (Ω)", this.rser);
    return null;
  }
  override validateEditValue(_n: number, value: number): string | null {
    // rser must stay strictly positive: it is the term that regularizes the
    // singular constraint loops, so 0 would reintroduce the singular matrix.
    return SimElement.positiveProblem(value);
  }
  override setEditValue(n: number, value: number): void {
    if (this.validateEditValue(n, value)) return;
    if (n === 0) this.ratio = value;
    else if (n === 1) this.rser = value;
  }

  override getDumpAttributes(): number[] {
    return [this.ratio, this.orientation, this.rser];
  }
  override applyDumpAttributes(a: number[]): void {
    if (a.length > 0) this.ratio = a[0];
    if (a.length > 1) this.orientation = ((Math.round(a[1]) % 4) + 4) % 4;
    if (a.length > 2) this.rser = a[2];
  }

  // No physical iron core: the ideal symbol is just the two coils.
  protected override drawCore(): void {}

  override draw(g: Graphics): void {
    super.draw(g);
    // Label always horizontal and BELOW the symbol (never over the coils),
    // centred on the bounding box regardless of orientation.
    const bb = this.boundingBox;
    const label = "ideal n=" + formatNumber(this.ratio);
    g.setColor(SimElement.valueColor);
    g.setFontSize(SimElement.valueFontSize);
    const w = g.measureWidth(label);
    g.drawString(label, bb.x + bb.width / 2 - w / 2, bb.y + bb.height + SimElement.valueFontSize);
  }

  override getInfo(): string[] {
    return [
      "Ideal Transformer",
      "n = " + formatNumber(this.ratio),
      "I1 = " + getUnitText(this.currents[0], "A"),
      "I2 = " + getUnitText(this.currents[1], "A"),
      "V1 = " + getUnitText(this.volts[0] - this.volts[1], "V"),
      "V2 = " + getUnitText(this.volts[2] - this.volts[3], "V"),
    ];
  }
  override getInfoPhasor(): string[] {
    return [
      "Ideal Transformer",
      "n = " + formatNumber(this.ratio),
      "I1 = " + formatPolar(this.currentPhasor, "A"),
      "I2 = " + formatPolar(this.currentPhasor2, "A"),
      "V1 = " + formatPolar(this.voltsPhasor[0].sub(this.voltsPhasor[1]), "V"),
      "V2 = " + formatPolar(this.voltsPhasor[2].sub(this.voltsPhasor[3]), "V"),
    ];
  }
}

registerElement({
  name: "IdealTransformerElm",
  label: "Transformer (Ideal)",
  group: "Passive",
  dumpType: 122,
  ctor: (x, y) => new IdealTransformerElm(x, y),
});
