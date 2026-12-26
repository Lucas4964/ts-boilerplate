import { EditInfo } from "./EditInfo";
import type { Field } from "./LoadElm";
import { formatNumber, getRatingText, getShortUnitText, getUnitText } from "../util/format";

export type PowerInputMode = "p-pf" | "p-q" | "s-pf";
const MODES: PowerInputMode[] = ["p-pf", "p-q", "s-pf"]; // saved by index
const MODE_LABELS = ["P + PF", "P + Q", "S + PF"];

/** Power of a load, typed as P and power factor, P and Q, or S and power factor. */
export class PowerSpec {
  inputMode: PowerInputMode = "p-pf";
  power = 1000; // P (W), typed unless in S + PF
  apparentPower = 1000; // S (VA), typed in S + PF
  powerFactor = 1; // |PF|, 0 < PF ≤ 1
  lagging = true; // true = inductive (current lags), false = capacitive
  reactivePowerValue = 0; // Q (var), typed in P + Q

  /** `zeroAllowed`: one phase of an unbalanced load may take no power at all. */
  constructor(private zeroAllowed = false) {}

  get p(): number {
    return this.inputMode === "s-pf" ? this.apparentPower * this.powerFactor : this.power;
  }
  /** Reactive power absorbed, signed: + inductive (lagging), − capacitive. */
  get q(): number {
    if (this.inputMode === "p-q") return this.reactivePowerValue;
    const pf = this.powerFactor, sin = Math.sqrt(1 - pf * pf);
    const q = this.inputMode === "s-pf" ? this.apparentPower * sin : this.power * (sin / pf);
    return this.lagging ? q : -q;
  }
  private get amount(): number {
    return this.inputMode === "s-pf" ? this.apparentPower : this.power;
  }
  private setAmount(value: number): void {
    if (this.inputMode === "s-pf") this.apparentPower = value;
    else this.power = value;
  }

  /** Take given powers, keeping the way of typing them when it can express them. */
  assign(p: number, q: number): void {
    const mode = this.inputMode;
    this.inputMode = "p-q";
    this.power = p;
    this.reactivePowerValue = q;
    if (!this.modeProblem(mode)) this.setMode(mode);
  }
  /** An independent copy taking `share` of this power. */
  share(share: number, zeroAllowed = true): PowerSpec {
    const copy = Object.assign(new PowerSpec(), this);
    copy.zeroAllowed = zeroAllowed;
    copy.power *= share;
    copy.apparentPower *= share;
    copy.reactivePowerValue *= share;
    return copy;
  }

  modeProblem(mode: PowerInputMode): string | null {
    if (mode === "p-q" || this.p > 0 || (this.zeroAllowed && this.q === 0)) return null;
    return "Set P greater than zero before choosing " + MODE_LABELS[MODES.indexOf(mode)] + ".";
  }
  /** Change how the power is typed; the power itself stays the same. */
  setMode(mode: PowerInputMode): void {
    if (mode === this.inputMode) return;
    const { p, q } = this;
    if (this.inputMode === "p-q") {
      if (p > 0) this.powerFactor = p / Math.hypot(p, q);
      this.lagging = q >= 0;
    }
    this.power = p;
    this.reactivePowerValue = q;
    this.apparentPower = p / this.powerFactor;
    this.inputMode = mode;
  }

  // --- edit dialog and labels -----------------------------------------------

  /** The first value: P, or S. `prefix` and `suffix` tell which load or phase it is of. */
  amountField(prefix = "", suffix = ""): Field {
    const s = this.inputMode === "s-pf";
    return {
      info: EditInfo.precise(prefix + (s ? "Apparent Power S" + suffix + " (VA)" : "Active Power P" + suffix + " (W)"), this.amount),
      problem: (v) => {
        const symbol = s ? "S" : "P";
        if (this.inputMode === "p-q" || this.zeroAllowed) return v < 0 ? symbol + " must be zero or positive." : null;
        return v <= 0 ? symbol + " must be greater than zero in " + MODE_LABELS[MODES.indexOf(this.inputMode)] + " mode." : null;
      },
      set: (v) => this.setAmount(v),
    };
  }
  /** The second value: Q, or the power factor. */
  secondField(prefix = "", suffix = ""): Field {
    if (this.inputMode === "p-q") return {
      info: EditInfo.precise(prefix + "Reactive Power Q" + suffix + " (var)", this.reactivePowerValue),
      set: (v) => { this.reactivePowerValue = v; },
    };
    return {
      info: EditInfo.precise("Power Factor" + suffix + " (0-1)", this.powerFactor),
      problem: (v) => (v <= 0 || v > 1 ? "PF must be greater than 0 and at most 1." : null),
      set: (v) => { this.powerFactor = v; },
    };
  }
  /** Why several specs edited together cannot be typed this way, or null. */
  static modeProblem(specs: PowerSpec[], mode: PowerInputMode): string | null {
    if (mode !== "p-q" && specs.some((spec) => spec.q > 0) && specs.some((spec) => spec.q < 0)) {
      return "Some phases are inductive and others capacitive: only P + Q can express that.";
    }
    return specs.map((spec) => spec.modeProblem(mode)).find((problem) => problem) ?? null;
  }
  static setMode(specs: PowerSpec[], mode: PowerInputMode): void {
    const lagging = !specs.some((spec) => spec.q < 0);
    for (const spec of specs) {
      const wasPQ = spec.inputMode === "p-q";
      spec.setMode(mode);
      if (wasPQ && mode !== "p-q") spec.lagging = lagging; // one type for all, also where Q = 0
    }
  }
  /** The row that chooses how the power is typed, for several specs edited together. */
  static modeField(specs: PowerSpec[]): Field {
    return {
      info: EditInfo.choice("Specify load by", MODE_LABELS, MODES.indexOf(specs[0].inputMode)),
      choiceProblem: (i) => PowerSpec.modeProblem(specs, MODES[i]),
      choose: (i) => PowerSpec.setMode(specs, MODES[i]),
    };
  }
  static kindFields(specs: PowerSpec[]): Field[] {
    if (specs[0].inputMode === "p-q") return [];
    return [{
      info: EditInfo.choice("Type", ["Inductive (lagging)", "Capacitive (leading)"], specs[0].lagging ? 0 : 1),
      choose: (i) => { for (const spec of specs) spec.lagging = i === 0; },
    }];
  }

  /** The first value typed, for the canvas. */
  amountText(): string {
    return getShortUnitText(this.amount, this.inputMode === "s-pf" ? "VA" : "W");
  }
  /** What was typed, as on a nameplate: "75kVA", "PF 0.92". */
  ratingTexts(): string[] {
    const amount = getRatingText(this.amount, this.inputMode === "s-pf" ? "VA" : "W");
    if (this.inputMode !== "p-q") return [amount, "PF " + Number(this.powerFactor.toPrecision(5)) + (this.lagging || this.powerFactor === 1 ? "" : " lead")];
    const second = getRatingText(this.reactivePowerValue, "var");
    return this.power === 0 && this.reactivePowerValue !== 0 ? [second] : [amount, second]; // a capacitor bank is just its kvar
  }
  /** The same in one column of the info panel: "10.0000kW PF 0.9200". */
  columnText(): string {
    const amount = this.amountText();
    return amount + (this.inputMode === "p-q" ? " " + getShortUnitText(this.reactivePowerValue, "var")
      : " PF " + formatNumber(this.powerFactor) + (this.lagging || this.powerFactor === 1 ? "" : " lead"));
  }
  describe(): string {
    const q = this.q, kind = q === 0 ? "resistive" : q > 0 ? "inductive" : "capacitive";
    return this.inputMode === "p-q"
      ? "P = " + getUnitText(this.power, "W") + ", Q = " + getUnitText(q, "var")
      : getUnitText(this.amount, this.inputMode === "s-pf" ? "VA" : "W") + " @ PF " + formatNumber(this.powerFactor) + " " + kind;
  }

  // --- saved form: the mode, the type and the two values in use ---------------

  static dump(specs: PowerSpec[]): number[] {
    const { inputMode, lagging } = specs[0];
    return [MODES.indexOf(inputMode), lagging ? 1 : 0,
      ...specs.flatMap((spec) => [spec.amount, inputMode === "p-q" ? spec.reactivePowerValue : spec.powerFactor])];
  }
  static load(specs: PowerSpec[], a: number[]): void {
    specs.forEach((spec, i) => {
      const amount = a[2 + 2 * i], second = a[3 + 2 * i];
      spec.inputMode = MODES[a[0]] ?? "p-pf";
      spec.lagging = a[1] !== 0;
      // Stored as given: import rejects invalid values instead of replacing them.
      if (amount !== undefined) spec.setAmount(amount);
      if (second === undefined) return;
      if (spec.inputMode === "p-q") spec.reactivePowerValue = second;
      else spec.powerFactor = second;
    });
  }
}

/** Power of a three-phase load: one total shared equally, or one value per phase. */
export class ThreePhasePower {
  private total = new PowerSpec();
  private phases: PowerSpec[] = [];
  perPhase = false;

  constructor(power: number, powerFactor: number) {
    this.total.power = power;
    this.total.powerFactor = powerFactor;
  }

  private get used(): PowerSpec[] {
    return this.perPhase ? this.phases : [this.total];
  }
  /** Power of phase (or, in a delta, branch) `i`. */
  phase(i: number): { p: number; q: number } {
    return this.perPhase ? this.phases[i] : { p: this.total.p / 3, q: this.total.q / 3 };
  }
  get sum(): { p: number; q: number } {
    return this.used.reduce((s, { p, q }) => ({ p: s.p + p, q: s.q + q }), { p: 0, q: 0 });
  }
  /** Take the power of each phase, keeping the way of typing it when possible. */
  assign(values: { p: number; q: number }[]): void {
    const same = (key: "p" | "q"): boolean => values.every((v) => Math.abs(v[key] - values[0][key]) <= 1e-9 * Math.hypot(v.p, v.q));
    this.perPhase = !(same("p") && same("q"));
    if (this.perPhase) {
      const mode = this.total.inputMode;
      this.phases = values.map(({ p, q }) => {
        const spec = new PowerSpec(true);
        spec.inputMode = "p-q";
        spec.assign(p, q);
        return spec;
      });
      if (!PowerSpec.modeProblem(this.phases, mode)) PowerSpec.setMode(this.phases, mode);
    } else this.total.assign(3 * values[0].p, 3 * values[0].q);
  }

  private setPerPhase(perPhase: boolean): void {
    if (perPhase && !this.perPhase) this.phases = [0, 1, 2].map(() => this.total.share(1 / 3));
    if (!perPhase && this.perPhase) {
      const { p, q } = this.sum, first = this.phases[0];
      this.total = first.share(1, false);
      this.total.assign(p, q);
      // Equal power factors stay exactly as typed.
      if (first.inputMode !== "p-q" && this.phases.every((spec) => spec.powerFactor === first.powerFactor)) {
        this.total.powerFactor = first.powerFactor;
      }
    }
    this.perPhase = perPhase;
  }

  fields(tags: string[]): Field[] {
    const specs = this.used;
    const suffix = (i: number): string => (this.perPhase ? ", " + tags[i] : "");
    return [
      {
        info: EditInfo.choice("Power given as", ["Three-phase total", "Per phase (" + tags.join(", ") + ")"], this.perPhase ? 1 : 0),
        choose: (i) => this.setPerPhase(i === 1),
      },
      PowerSpec.modeField(specs),
      ...specs.map((spec, i) => spec.amountField(this.perPhase ? "" : "Total ", suffix(i))),
      ...specs.map((spec, i) => spec.secondField(this.perPhase ? "" : "Total ", suffix(i))),
      ...PowerSpec.kindFields(specs),
    ];
  }

  /** Two or three short lines for the canvas. */
  labels(): string[] {
    if (!this.perPhase) return this.total.ratingTexts();
    const { p, q } = this.sum;
    return [getRatingText(p, "W"), getRatingText(q, "var"), "per phase"];
  }
  /** The total; null when each phase has its own power (see phaseTexts). */
  describe(): string | null {
    return this.perPhase ? null : this.total.describe() + " in total";
  }
  phaseTexts(): string[] {
    return this.perPhase ? this.phases.map((spec) => spec.columnText()) : [];
  }

  dump(): number[] {
    return [this.perPhase ? 1 : 0, ...PowerSpec.dump(this.used)];
  }
  load(a: number[]): void {
    this.perPhase = a[0] === 1;
    if (this.perPhase) this.phases = [0, 1, 2].map(() => new PowerSpec(true));
    PowerSpec.load(this.used, a.slice(1));
  }
}
