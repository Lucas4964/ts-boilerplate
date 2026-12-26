import type { CurrentSense, CurrentSensePhasor } from "./SimElement";
import { LoadElm } from "./LoadElm";
import type { Field } from "./LoadElm";
import { RLCSpec } from "./RLCSpec";
import { registerElement } from "./ElementRegistry";
import { SeriesRLC } from "../core/SeriesRLC";
import { Complex } from "../core/Complex";
import type { SimulationManager } from "../core/SimulationManager";
import { Graphics } from "../ui/Graphics";
import { coilRadius, drawCoil, drawPlates, drawZigzag } from "../ui/bodies";
import { Point } from "../geom/Point";
import { formatPolar } from "../util/format";

const GAP = 6; // wire between two symbols of the branch

/** Series R-L-C branch as one element, as in ATP; it shows only the parts it has. */
export class SeriesRLCElm extends LoadElm {
  readonly spec = new RLCSpec([], 1);
  private branch = new SeriesRLC(() => this.spec.branch(0));

  override getType(): string {
    return "SeriesRLCElm";
  }
  override getPostCount(): number {
    return 2;
  }
  override getPost(n: number): Point {
    return n === 0 ? this.point1 : this.point2;
  }
  override getDefaultDragOffset(): { dx: number; dy: number } {
    return { dx: 96, dy: 0 };
  }
  // An open branch joins nothing.
  override galvanicPairs(): [number, number][] {
    return this.branch.isOpen ? [] : super.galvanicPairs();
  }
  override currentPaths(): [number, number][] {
    return this.galvanicPairs();
  }

  // --- model --------------------------------------------------------------------

  override stamp(sim: SimulationManager): void {
    this.branch.stamp(sim, this.nodes[0], this.nodes[1]);
  }
  override startIteration(euler: boolean): void {
    this.branch.startIteration(this.volts[0] - this.volts[1], euler);
  }
  override doStep(sim: SimulationManager): void {
    this.branch.doStep(sim, this.nodes[0], this.nodes[1]);
  }
  override calculateCurrent(): void {
    this.current = this.branch.calculateCurrent(this.volts[0] - this.volts[1]);
  }
  override stampPhasor(sim: SimulationManager, omega: number): void {
    this.branch.stampPhasor(sim, omega, this.nodes[0], this.nodes[1]);
  }
  override calculateCurrentPhasor(): void {
    this.currentPhasor = this.branch.calculateCurrentPhasor(this.voltsPhasor[0].sub(this.voltsPhasor[1]));
  }
  override reset(): void {
    super.reset();
    this.branch.reset();
  }
  override currentSense(sim: SimulationManager): CurrentSense {
    return { kind: "linear", p: this.nodes[0], n: this.nodes[1], g: this.branch.conductance(sim.timeStep), iConst: this.branch.historyCurrent };
  }
  override currentSensePhasor(_sim: SimulationManager, omega: number): CurrentSensePhasor {
    return { kind: "linear", p: this.nodes[0], n: this.nodes[1], y: this.branch.admittance(omega), iConst: Complex.ZERO };
  }

  // --- drawing ------------------------------------------------------------------

  override draw(g: Graphics): void {
    const { r, l, c } = this.spec.branch(0), hs = 12;
    const parts: [number, (x: number, len: number) => void][] = [];
    if (r > 0) parts.push([32, (x, len) => drawZigzag(g.ctx, x, len, 6)]);
    if (l > 0) parts.push([32, (x, len) => drawCoil(g.ctx, x, len)]);
    if (c > 0) parts.push([8, (x, len) => drawPlates(g.ctx, x, len, 12)]);
    if (!parts.length) parts.push([16, () => {}]); // open: a gap
    // A short element keeps every symbol, narrower.
    const natural = parts.reduce((sum, [len]) => sum + len + GAP, -GAP);
    const scale = Math.min(1, this.dn / natural), total = Math.min(natural, this.dn);
    this.calcLeads(total - 1e-9);

    this.setBboxP(this.point1, this.point2, hs);
    this.color(g);
    g.drawLineP(this.point1, this.lead1);
    g.drawLineP(this.point2, this.lead2);
    if (this.dn > 0) {
      const ux = (this.point2.x - this.point1.x) / this.dn, uy = (this.point2.y - this.point1.y) / this.dn;
      g.save();
      g.transform(ux, uy, -uy, ux, this.lead1.x, this.lead1.y);
      let x = 0;
      for (const [length, draw] of parts) {
        if (x > 0) {
          g.ctx.beginPath();
          g.ctx.moveTo(x, 0);
          g.ctx.lineTo(x += GAP * scale, 0);
          g.ctx.stroke();
        }
        draw(x, length * scale);
        x += length * scale;
      }
      g.restore();
    }
    if (this.branch.isOpen) for (const p of [this.lead1, this.lead2]) g.drawCircle(p.x, p.y, 3);
    else this.doDots(g);
    this.drawValues(g, this.canvasValueText(), hs + 3);
    // Beside the first symbol, on the side the coil's humps do not take.
    const hump = this.valueSide() < 0 ? coilRadius(32 * scale) : 0;
    this.drawReferenceMark(g, r > 0 ? 11 : l > 0 ? SeriesRLCElm.MARK_OFFSET + hump : c > 0 ? 17 : 8);
    this.drawPosts(g);
  }
  protected override canvasValueText(): string {
    return this.spec.labels().join("  ");
  }

  // --- editing and info ---------------------------------------------------------

  protected override fields(): Field[] {
    return this.spec.fields();
  }
  override getDumpAttributes(): number[] {
    return this.spec.dump();
  }
  override applyDumpAttributes(a: number[]): void {
    this.spec.load(a);
  }
  override getInfo(): string[] {
    return ["Series RLC", ...this.spec.describe(), this.currentInfo(), this.voltageDiffInfo(), this.powerInfo()];
  }
  override getInfoPhasor(): string[] {
    const y = this.branch.admittance(this.spec.omega);
    return ["Series RLC", ...this.spec.describe(), "Z = " + (y.abs() === 0 ? "open" : formatPolar(Complex.ONE.div(y), "Ω")),
      this.currentInfoPhasor(), this.voltageDiffInfoPhasor(), this.powerInfoPhasor()];
  }
}

registerElement({
  name: "SeriesRLCElm",
  label: "Series RLC",
  group: "Passive",
  dumpType: 213,
  ctor: (x, y) => new SeriesRLCElm(x, y),
});
