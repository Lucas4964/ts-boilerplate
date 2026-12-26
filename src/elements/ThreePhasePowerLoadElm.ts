import type { PowerControl } from "./SimElement";
import type { Field } from "./LoadElm";
import { ThreePhaseLoadElm } from "./ThreePhaseLoadElm";
import { PowerBranch } from "./PowerBranch";
import type { ConstantPowerLoad } from "./PowerBranch";
import { ThreePhasePower } from "./PowerSpec";
import { registerElement } from "./ElementRegistry";
import { phaseTable } from "../util/format";
import type { PhaseRow } from "../util/format";
import type { Complex } from "../core/Complex";
import type { SimulationManager } from "../core/SimulationManager";

/**
 * Three-phase load of constant power. Each branch is a ControlledImpedanceElm (see
 * there for the theory), so the block equals three of them wired in wye or delta.
 * Phasor mode only: open in transient.
 */
export class ThreePhasePowerLoadElm extends ThreePhaseLoadElm implements ConstantPowerLoad {
  private power = new ThreePhasePower(10000, 0.92);
  readonly powerBranches = [0, 1, 2].map((i) => new PowerBranch(() => this.power.phase(i)));

  override getType(): string {
    return this.wye ? "WyeLoadElm" : "DeltaLoadElm";
  }
  override galvanicPairs(): [number, number][] {
    return []; // open in transient and while the Newton driver seeds it
  }
  disconnect(): void {
    this.power.assign([0, 1, 2].map(() => ({ p: 0, q: 0 })));
  }

  override stampPhasor(sim: SimulationManager): void {
    this.powerBranches.forEach((branch, i) => branch.stamp(sim, ...this.branchNodes(i)));
  }
  override powerControls(): PowerControl[] {
    return this.powerBranches.flatMap((branch, i) => branch.controls(this.branchNodes(i), () => this.branchVoltagePhasor(i).abs()));
  }
  protected override branchCurrent(): number {
    return 0;
  }
  protected override branchCurrentPhasor(i: number): Complex {
    return this.branchVoltagePhasor(i).mul(this.powerBranches[i].admittance);
  }
  override calculateCurrentPhasor(): void {
    this.currentPhasor = this.getPostCurrentPhasor(0);
  }
  override reset(): void {
    super.reset();
    for (const branch of this.powerBranches) branch.reset();
  }

  protected override fields(): Field[] {
    return this.power.fields(this.tags);
  }
  override getDumpAttributes(): number[] {
    return [this.orientation, ...this.power.dump()];
  }
  override applyDumpAttributes(a: number[]): void {
    this.orientation = ((Math.round(a[0] ?? 0) % 4) + 4) % 4;
    if (a.length > 1) this.power.load(a.slice(1));
  }

  protected override kind(): string {
    return "PQ";
  }
  protected override valueLabels(): string[] {
    return this.power.labels();
  }
  protected override describe(): string[] {
    const total = this.power.describe();
    return [this.title + ", constant power", ...(total === null ? [] : ["Target: " + total])];
  }
  protected override givenRows(): PhaseRow[] {
    const values = this.power.phaseTexts();
    return values.length ? [{ label: "Target", tags: this.tags, values }] : [];
  }
  override getInfo(): string[] {
    return [...this.describe(), ...phaseTable(this.givenRows()), "Phasor mode only — open circuit in transient"];
  }
  override getInfoPhasor(): string[] {
    const problems = PowerBranch.warnings(this.powerBranches, this.tags);
    // The usual cause has a simple remedy, so it is named instead of guessed at.
    return [...super.getInfoPhasor(), ...(this.isNeutralOpen && this.powerBranches.some((b) => b.isSupplied && !b.isValid)
      ? ["⚠ No valid operating point: with N open, an unbalanced constant-power load has none.", "   Connect N (to ground, for example), or use a delta or RLC load."]
      : problems)];
  }
}

registerElement({
  name: "WyeLoadElm",
  label: "3φ Wye Load (PQ)",
  group: "Passive",
  ctor: (x, y) => new ThreePhasePowerLoadElm(x, y, true),
});
registerElement({
  name: "DeltaLoadElm",
  label: "3φ Delta Load (PQ)",
  group: "Passive",
  ctor: (x, y) => new ThreePhasePowerLoadElm(x, y, false),
});
