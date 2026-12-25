import { ModalDialog } from "./ModalDialog";
import { Complex } from "../core/Complex";
import type { SimElement } from "../elements/SimElement";
import type { Point } from "../geom/Point";
import { formatNumber, formatPolar, formatRectangular, getUnitText, parseUnit } from "../util/format";
import { shortCircuit } from "../util/shortCircuit";
import type { Fault, FaultOptions } from "../util/shortCircuit";

/** Short-circuit currents and Thevenin equivalent at the points picked on the canvas. */
export class ShortCircuitDialog extends ModalDialog {
  // Kept between openings: a study usually visits several points with the same settings.
  private static resistance = "0";
  private static reactance = "0";
  private static factor = "1";
  private static loads: FaultOptions["loads"] = "ignored";

  private results = document.createElement("div");
  private error = document.createElement("div");
  private r: HTMLInputElement;
  private x: HTMLInputElement;
  private c: HTMLInputElement;
  private loads: HTMLSelectElement;

  constructor(private elements: SimElement[], private frequency: number, private points: Point[], pickAgain: () => void) {
    super("Short Circuit / Thevenin", "study-dialog");
    const form = document.createElement("div");
    form.className = "study-form";
    const update = (): void => this.update();
    this.r = this.field(form, "Fault resistance (Ω)", this.textInput(ShortCircuitDialog.resistance, update));
    this.x = this.field(form, "Fault reactance (Ω)", this.textInput(ShortCircuitDialog.reactance, update));
    this.c = this.field(form, "Voltage factor c", this.textInput(ShortCircuitDialog.factor, update));
    this.loads = this.field(form, "Constant-power loads",
      this.select([["ignored", "Ignored"], ["impedance", "As constant impedances"]], ShortCircuitDialog.loads, update));
    this.error.className = "field-error";
    this.error.setAttribute("role", "alert");
    const notes = document.createElement("p");
    notes.className = "study-notes";
    notes.textContent = "Steady-state RMS currents at " + getUnitText(frequency, "Hz") + ", fed only by the sources drawn: motor contribution is not included. "
      + "Peak = κ√2·I with κ from IEC 60909-0. R, L and C elements always take part.";
    const buttons = document.createElement("div");
    buttons.className = "buttons";
    buttons.append(this.button("Pick Again", () => { this.close(); pickAgain(); }), this.button("Close", () => this.close(), true));
    this.box.append(form, this.error, this.results, notes, buttons);
    this.update();
    this.r.focus();
  }

  private options(): FaultOptions {
    const read = (input: HTMLInputElement, valid: (v: number) => boolean): number => {
      const value = parseUnit(input.value), ok = valid(value);
      input.setAttribute("aria-invalid", String(!ok));
      if (!ok) throw new Error("Enter a fault impedance of zero or more and a voltage factor greater than zero.");
      return value;
    };
    const options: FaultOptions = {
      faultImpedance: new Complex(read(this.r, (v) => v >= 0), read(this.x, (v) => v >= 0)),
      voltageFactor: read(this.c, (v) => v > 0),
      loads: this.loads.value as FaultOptions["loads"],
    };
    ShortCircuitDialog.resistance = this.r.value;
    ShortCircuitDialog.reactance = this.x.value;
    ShortCircuitDialog.factor = this.c.value;
    ShortCircuitDialog.loads = options.loads;
    return options;
  }

  private update(): void {
    try {
      const faults = shortCircuit(this.elements, this.frequency, this.points, this.options());
      this.results.replaceChildren(this.table(["Fault", "I (RMS)", "I peak", "S", "V before the fault", "Thevenin Z", "X/R"], faults.map(describe)));
      this.error.textContent = "";
    } catch (error) {
      this.results.replaceChildren();
      this.error.textContent = error instanceof Error ? error.message : "Could not calculate this fault.";
    }
  }
}

function describe(f: Fault): string[] {
  if (!f.impedance) return [f.name, "0 (no return path)", "-", "-", "-", "-", "-"];
  const unit = (v: number, u: string): string => (Number.isFinite(v) ? getUnitText(v, u) : "unlimited (ideal source)");
  const ratio = f.impedance.im / f.impedance.re;
  return [f.name, unit(f.current, "A"), Number.isFinite(f.peak) ? getUnitText(f.peak, "A") : "-", Number.isFinite(f.power) ? getUnitText(f.power, "VA") : "-",
    formatPolar(f.voltage, "V"), formatRectangular(f.impedance, "Ω"), Number.isFinite(ratio) ? formatNumber(ratio) : "-"];
}
