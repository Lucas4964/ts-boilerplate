import type { Field } from "./LoadElm";
import { ThreePhaseLoadElm } from "./ThreePhaseLoadElm";
import { RLCSpec } from "./RLCSpec";
import { registerElement } from "./ElementRegistry";
import { SeriesRLC } from "../core/SeriesRLC";
import type { PhaseRow } from "../util/format";
import type { Complex } from "../core/Complex";
import type { SimulationManager } from "../core/SimulationManager";

/** Three-phase load with a series R-L-C branch per phase, as ATP's RLC-Y3 and RLC-D3. */
export class ThreePhaseRLCLoadElm extends ThreePhaseLoadElm {
  readonly spec = new RLCSpec(this.tags, this.wye ? 1 / Math.sqrt(3) : 1);
  private branches = [0, 1, 2].map((i) => new SeriesRLC(() => this.spec.branch(i)));

  override getType(): string {
    return this.wye ? "WyeRLCElm" : "DeltaRLCElm";
  }
  override galvanicPairs(): [number, number][] {
    return this.branches.flatMap((branch, i) => (branch.isOpen ? [] : [this.branchNodes(i)]));
  }

  override stamp(sim: SimulationManager): void {
    this.branches.forEach((branch, i) => branch.stamp(sim, ...this.branchNodes(i)));
  }
  override startIteration(euler: boolean): void {
    this.branches.forEach((branch, i) => branch.startIteration(this.branchVoltage(i), euler));
  }
  override doStep(sim: SimulationManager): void {
    this.branches.forEach((branch, i) => branch.doStep(sim, ...this.branchNodes(i)));
  }
  override calculateCurrent(): void {
    this.branches.forEach((branch, i) => branch.calculateCurrent(this.branchVoltage(i)));
    this.current = this.getPostCurrent(0);
  }
  override stampPhasor(sim: SimulationManager, omega: number): void {
    this.branches.forEach((branch, i) => branch.stampPhasor(sim, omega, ...this.branchNodes(i)));
  }
  override calculateCurrentPhasor(): void {
    this.branches.forEach((branch, i) => branch.calculateCurrentPhasor(this.branchVoltagePhasor(i)));
    this.currentPhasor = this.getPostCurrentPhasor(0);
  }
  override reset(): void {
    super.reset();
    for (const branch of this.branches) branch.reset();
  }
  protected override branchCurrent(i: number): number {
    return this.branches[i].current;
  }
  protected override branchCurrentPhasor(i: number): Complex {
    return this.branches[i].phasor;
  }

  protected override fields(): Field[] {
    return this.spec.fields();
  }
  override getDumpAttributes(): number[] {
    return [this.orientation, ...this.spec.dump()];
  }
  override applyDumpAttributes(a: number[]): void {
    this.orientation = ((Math.round(a[0] ?? 0) % 4) + 4) % 4;
    this.spec.load(a.slice(1));
  }
  protected override kind(): string {
    return "RLC";
  }
  protected override valueLabels(): string[] {
    return this.spec.labels();
  }
  protected override describe(): string[] {
    return [this.title + ", series RLC", ...this.spec.describe()];
  }
  protected override givenRows(): PhaseRow[] {
    return this.spec.phaseRows();
  }
}

registerElement({
  name: "WyeRLCElm",
  label: "3φ Wye Load (RLC)",
  group: "Passive",
  ctor: (x, y) => new ThreePhaseRLCLoadElm(x, y, true),
});
registerElement({
  name: "DeltaRLCElm",
  label: "3φ Delta Load (RLC)",
  group: "Passive",
  ctor: (x, y) => new ThreePhaseRLCLoadElm(x, y, false),
});
