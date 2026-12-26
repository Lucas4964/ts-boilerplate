import { EditInfo } from "./EditInfo";
import type { Field } from "./LoadElm";
import { SimElement } from "./SimElement";
import { PowerSpec, ThreePhasePower } from "./PowerSpec";
import { isOpenBranch } from "../core/SeriesRLC";
import type { RLC } from "../core/SeriesRLC";
import { formatNumber, getRatingText, getShortUnitText, getUnitText } from "../util/format";
import type { PhaseRow } from "../util/format";

/** The single-phase counterpart of ThreePhasePower. */
class SinglePhasePower {
  private spec = [new PowerSpec()];
  constructor(power: number, powerFactor: number) {
    this.spec[0].power = power;
    this.spec[0].powerFactor = powerFactor;
  }
  phase(): { p: number; q: number } { return this.spec[0]; }
  assign([{ p, q }]: { p: number; q: number }[]): void { this.spec[0].assign(p, q); }
  fields(): Field[] {
    return [PowerSpec.modeField(this.spec), this.spec[0].amountField(), this.spec[0].secondField(), ...PowerSpec.kindFields(this.spec)];
  }
  labels(): string[] { return this.spec[0].ratingTexts(); }
  describe(): string { return this.spec[0].describe(); }
  phaseTexts(): string[] { return []; }
  dump(): number[] { return PowerSpec.dump(this.spec); }
  load(a: number[]): void { PowerSpec.load(this.spec, a); }
}

const absent = (value: number): string | null => (value < 0 ? "Enter zero (none) or a positive number." : null);
/** Hides the rounding of a conversion that comes and goes (Ω ↔ H, F). */
const tidy = (value: number): number => Number(value.toPrecision(13));

/**
 * Values of a series R-L-C load, typed directly (as in ATP, 0 = absent) or as the
 * power it takes at its rated voltage and frequency. `tags` names its branches:
 * three, or none for a single-phase load.
 */
export class RLCSpec {
  private byPower = false;
  private separate = false; // one set of values per phase
  private ohms = false; // L and C typed as reactances at the analysis frequency
  private typed: RLC[];
  private power: SinglePhasePower | ThreePhasePower;
  private voltage: number; // rated, V RMS; between phases in a three-phase load
  private frequency = 60; // rated, Hz

  /** `share`: voltage of a branch over the rated voltage (1/√3 in a wye). */
  constructor(private tags: string[], private share: number) {
    const three = tags.length > 0;
    this.typed = Array.from({ length: three ? 3 : 1 }, () => ({ r: 10, l: 0.01, c: 0 }));
    this.power = three ? new ThreePhasePower(10000, 0.92) : new SinglePhasePower(1000, 0.92);
    this.voltage = three ? 380 : 220;
  }

  /** Values of branch `i`. */
  branch(i: number): RLC {
    if (!this.byPower) return this.typed[this.separate ? i : 0];
    const { p, q } = this.power.phase(i), s2 = p * p + q * q, omega = 2 * Math.PI * this.frequency;
    if (s2 === 0) return { r: 0, l: 0, c: 0 };
    const k = (this.voltage * this.share) ** 2 / s2, x = k * q; // Z = V²/S*
    return { r: k * p, l: x > 0 ? x / omega : 0, c: x < 0 ? -1 / (omega * x) : 0 };
  }
  private get branches(): RLC[] {
    return this.typed.map((_, i) => this.branch(i));
  }
  /** Take the given values, one set per branch. */
  assign(values: RLC[]): void {
    const same = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-7 * Math.abs(b); // equal but for solver rounding
    this.byPower = false;
    this.separate = values.some((v) => !same(v.r, values[0].r) || !same(v.l, values[0].l) || !same(v.c, values[0].c));
    this.typed = values.map((v) => ({ ...v }));
  }

  /** Angular frequency at which reactances are typed and shown. */
  get omega(): number {
    return 2 * Math.PI * SimElement.analysisFrequency;
  }
  /** Change the way of typing. The impedance at the analysis frequency stays the same;
   *  as a power, L and C count only as the reactance they leave between them. */
  private setByPower(byPower: boolean): void {
    if (byPower === this.byPower) return;
    if (!byPower) {
      this.assign(this.branches);
      return;
    }
    this.frequency = SimElement.analysisFrequency;
    const omega = this.omega, v2 = (this.voltage * this.share) ** 2;
    this.power.assign(this.branches.map((b) => {
      const x = omega * b.l - (b.c > 0 ? 1 / (omega * b.c) : 0), z2 = b.r * b.r + x * x;
      return z2 === 0 ? { p: 0, q: 0 } : { p: (v2 * b.r) / z2, q: (v2 * x) / z2 };
    }));
    this.byPower = true;
  }

  // --- edit dialog ------------------------------------------------------------

  fields(): Field[] {
    const how: Field = {
      info: EditInfo.choice("Load given as", ["R, L and C (0 = none)", "Power at rated voltage"], this.byPower ? 1 : 0),
      choose: (i) => this.setByPower(i === 1),
    };
    return [how, ...(this.byPower ? this.powerFields() : this.valueFields())];
  }
  private powerFields(): Field[] {
    const problem = (v: number): string | null => (v > 0 ? null : "Enter a number greater than zero.");
    return [
      ...this.power.fields(this.tags),
      { info: EditInfo.precise(this.tags.length ? "Rated Line Voltage (V RMS)" : "Rated Voltage (V RMS)", this.voltage), problem, set: (v) => { this.voltage = v; } },
      { info: EditInfo.precise("Rated Frequency (Hz)", this.frequency), problem, set: (v) => { this.frequency = v; } },
    ];
  }
  private valueFields(): Field[] {
    const three = this.tags.length > 0, omega = this.omega;
    const sets = this.separate ? this.typed : [this.typed[0]];
    const row = (name: string, unit: string, get: (b: RLC) => number, set: (b: RLC, v: number) => void): Field[] => sets.map((b, i) => ({
      info: EditInfo.precise(name + (this.separate ? ", " + this.tags[i] : "") + " (" + unit + ")", get(b)), problem: absent, set: (v) => set(b, v),
    }));
    return [
      ...(three ? [{
        info: EditInfo.choice("Phases", ["All equal", "Each its own (" + this.tags.join(", ") + ")"], this.separate ? 1 : 0),
        choose: (i: number) => {
          if (i === 1 && !this.separate) this.typed = this.typed.map(() => ({ ...this.typed[0] }));
          this.separate = i === 1;
        },
      }] : []),
      {
        info: EditInfo.choice("L and C given in", ["H and F", "Ω at " + formatNumber(SimElement.analysisFrequency) + " Hz"], this.ohms ? 1 : 0),
        choose: (i) => { this.ohms = i === 1; },
      },
      ...row("Resistance R", "Ω", (b) => b.r, (b, v) => { b.r = v; }),
      ...(this.ohms ? [
        ...row("Reactance of L", "Ω", (b) => tidy(omega * b.l), (b, v) => { b.l = v / omega; }),
        ...row("Reactance of C", "Ω", (b) => (b.c > 0 ? tidy(1 / (omega * b.c)) : 0), (b, v) => { b.c = v > 0 ? 1 / (omega * v) : 0; }),
      ] : [
        ...row("Inductance L", "H", (b) => b.l, (b, v) => { b.l = v; }),
        ...row("Capacitance C", "F", (b) => b.c, (b, v) => { b.c = v; }),
      ]),
    ];
  }

  // --- texts --------------------------------------------------------------------

  /** R, L and C of a branch with the name and the unit they are shown in; 0 = absent. */
  private parts(b: RLC): { name: string; value: number; unit: string }[] {
    const omega = this.omega;
    return [
      { name: "R", value: b.r, unit: "Ω" },
      this.ohms ? { name: "XL", value: omega * b.l, unit: "Ω" } : { name: "L", value: b.l, unit: "H" },
      this.ohms ? { name: "XC", value: b.c > 0 ? 1 / (omega * b.c) : 0, unit: "Ω" } : { name: "C", value: b.c, unit: "F" },
    ];
  }
  private valueTexts(b: RLC, text: (v: number, unit: string) => string): string[] {
    return isOpenBranch(b) ? ["open"] : this.parts(b).filter((p) => p.value > 0).map((p) => p.name + " " + text(p.value, p.unit));
  }
  /** Up to three short lines for the canvas. */
  labels(): string[] {
    if (!this.byPower) return this.separate ? ["values", "per phase"] : this.valueTexts(this.typed[0], getRatingText);
    const power = this.power.labels();
    return power.length > 2 ? power : [...power, "at " + getRatingText(this.voltage, "V")];
  }
  /** Values shared by all branches, or null when they differ. */
  private sharedValues(): string | null {
    const values = this.branches.map((b) => this.valueTexts(b, getShortUnitText).join(" "));
    return values.every((v) => v === values[0]) ? values[0] : null;
  }
  /** What holds for the whole load; what each phase has of its own is in phaseRows. */
  describe(): string[] {
    const shared = this.sharedValues();
    return [
      ...(this.byPower ? ["Rated " + (this.power.describe() ?? "per phase") + " at " + getUnitText(this.voltage, "V") + ", " + getUnitText(this.frequency, "Hz")] : []),
      ...(shared === null ? [] : [shared + (this.tags.length ? " in each phase" : "")]),
    ];
  }
  phaseRows(): PhaseRow[] {
    const { tags, branches } = this, rated = this.byPower ? this.power.phaseTexts() : [];
    return [
      ...(rated.length ? [{ label: "Rated", tags, values: rated }] : []),
      ...(this.sharedValues() !== null ? [] : [0, 1, 2].filter((k) => branches.some((b) => this.parts(b)[k].value > 0)).map((k) => ({
        label: this.parts(branches[0])[k].name, tags,
        values: branches.map((b) => {
          const { value, unit } = this.parts(b)[k];
          return isOpenBranch(b) ? "open" : value > 0 ? getShortUnitText(value, unit) : "-";
        }),
      }))),
    ];
  }

  // --- saved form: only the values in use -----------------------------------------

  dump(): number[] {
    return this.byPower ? [1, this.voltage, this.frequency, ...this.power.dump()]
      : [0, this.separate ? 1 : 0, this.ohms ? 1 : 0, ...(this.separate ? this.typed : [this.typed[0]]).flatMap((b) => [b.r, b.l, b.c])];
  }
  load(a: number[]): void {
    if (!a.length) return;
    this.byPower = a[0] === 1;
    if (this.byPower) {
      this.voltage = a[1] ?? this.voltage;
      this.frequency = a[2] ?? this.frequency;
      this.power.load(a.slice(3));
      return;
    }
    this.separate = a[1] === 1 && this.tags.length > 0;
    this.ohms = a[2] === 1;
    // Stored as given: import rejects invalid values instead of replacing them.
    this.typed = this.typed.map((_, i) => {
      const at = 3 + (this.separate ? 3 * i : 0);
      return { r: a[at] ?? 0, l: a[at + 1] ?? 0, c: a[at + 2] ?? 0 };
    });
  }
}
