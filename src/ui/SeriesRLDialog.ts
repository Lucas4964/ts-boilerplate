import { formatForEdit, getUnitText, parseUnit } from "../util/format";
import { calculateSeriesRL, LENGTH_UNITS, SERIES_RL_BASES } from "../util/seriesRL";
import type { LengthUnit, SeriesRLBase, SeriesRLParameters, SeriesRLSettings } from "../util/seriesRL";

export class SeriesRLDialog {
  private static current: SeriesRLDialog | null = null;
  static get isOpen(): boolean { return this.current !== null; }

  static open(settings: SeriesRLSettings | null, onCreate: (params: SeriesRLParameters) => void): void {
    this.current?.close();
    this.current = new SeriesRLDialog(settings, onCreate);
  }

  private overlay = document.createElement("div");
  private box = document.createElement("div");
  private error = document.createElement("div");
  private create = document.createElement("button");
  private previousFocus = document.activeElement as HTMLElement | null;
  private resistance = document.createElement("input");
  private reactance = document.createElement("input");
  private frequency = document.createElement("input");
  private length = document.createElement("input");
  private base = document.createElement("select");
  private lengthUnit = document.createElement("select");
  private resistanceLabel!: HTMLLabelElement;
  private reactanceLabel!: HTMLLabelElement;
  private totalResistance = document.createElement("output");
  private totalReactance = document.createElement("output");
  private totalInductance = document.createElement("output");

  private constructor(settings: SeriesRLSettings | null, private onCreate: (params: SeriesRLParameters) => void) {
    this.overlay.className = "dialog-overlay";
    this.overlay.setAttribute("role", "dialog");
    this.overlay.setAttribute("aria-modal", "true");
    this.overlay.setAttribute("aria-label", "Series R-L Section");
    this.box.className = "dialog series-rl-dialog";
    const title = document.createElement("h2");
    title.textContent = "Series R-L Section";
    this.box.append(title);
    for (const unit of SERIES_RL_BASES) this.base.add(new Option(unit, unit));
    for (const unit of LENGTH_UNITS) this.lengthUnit.add(new Option(unit, unit));
    this.base.value = settings?.base ?? "km";
    this.lengthUnit.value = settings?.lengthUnit ?? "m";
    this.addField("Parameter base", "series-rl-base", this.base);
    this.resistanceLabel = this.addField("Resistance", "series-rl-resistance", this.resistance);
    this.reactanceLabel = this.addField("Inductive reactance", "series-rl-reactance", this.reactance);
    this.addField("Catalog frequency (Hz)", "series-rl-frequency", this.frequency);
    this.frequency.value = formatForEdit(settings?.referenceFrequency ?? 60);
    this.addField("Length", "series-rl-length", this.length);
    this.addField("Length unit", "series-rl-length-unit", this.lengthUnit);
    if (settings) {
      this.resistance.value = formatForEdit(settings.resistancePerUnit);
      this.reactance.value = formatForEdit(settings.reactancePerUnit);
    }
    this.addField("Total resistance", "series-rl-total-resistance", this.totalResistance);
    this.addField("Total catalog reactance", "series-rl-total-reactance", this.totalReactance);
    this.addField("Total inductance", "series-rl-total-inductance", this.totalInductance);
    this.error.className = "field-error";
    this.error.id = "series-rl-error";
    this.error.setAttribute("role", "alert");
    for (const input of [this.resistance, this.reactance, this.frequency, this.length]) {
      input.type = "text";
      input.spellcheck = false;
      input.autocomplete = "off";
      input.setAttribute("aria-describedby", this.error.id);
      input.addEventListener("input", () => this.update());
    }
    this.base.addEventListener("change", () => this.update());
    this.lengthUnit.addEventListener("change", () => this.update());
    const buttons = document.createElement("div");
    buttons.className = "buttons";
    const cancel = document.createElement("button");
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => this.close());
    this.create.textContent = "Create";
    this.create.className = "active";
    this.create.addEventListener("click", () => this.submit());
    buttons.append(cancel, this.create);
    this.box.append(this.error, buttons);
    this.overlay.append(this.box);
    this.overlay.addEventListener("pointerdown", (e) => {
      if (e.target === this.overlay) this.close();
    });
    document.body.append(this.overlay);
    this.update(false);
    (settings ? this.length : this.resistance).focus();
    window.addEventListener("keydown", this.onKey, true);
  }

  private addField(text: string, id: string, control: HTMLElement): HTMLLabelElement {
    const field = document.createElement("div");
    field.className = "field";
    const label = document.createElement("label");
    label.textContent = text;
    label.htmlFor = id;
    control.id = id;
    field.append(label, control);
    this.box.append(field);
    return label;
  }

  private parameters(): SeriesRLParameters {
    return {
      resistancePerUnit: parseUnit(this.resistance.value),
      reactancePerUnit: parseUnit(this.reactance.value),
      referenceFrequency: parseUnit(this.frequency.value),
      length: parseUnit(this.length.value),
      base: this.base.value as SeriesRLBase,
      lengthUnit: this.lengthUnit.value as LengthUnit,
    };
  }

  private update(showErrors = true): boolean {
    this.resistanceLabel.textContent = `Resistance (\u03a9/${this.base.value})`;
    this.reactanceLabel.textContent = `Inductive reactance (\u03a9/${this.base.value})`;
    for (const input of [this.resistance, this.reactance, this.frequency, this.length]) {
      const value = parseUnit(input.value);
      input.setAttribute("aria-invalid", String(showErrors && (!Number.isFinite(value) || value <= 0)));
    }
    try {
      const totals = calculateSeriesRL(this.parameters());
      this.totalResistance.value = getUnitText(totals.resistance, "\u03a9");
      this.totalReactance.value = getUnitText(totals.reactance, "\u03a9");
      this.totalInductance.value = getUnitText(totals.inductance, "H");
      this.error.textContent = "";
      this.create.disabled = false;
      return true;
    } catch (error) {
      this.totalResistance.value = "-";
      this.totalReactance.value = "-";
      this.totalInductance.value = "-";
      this.error.textContent = showErrors ? (error as Error).message : "";
      this.create.disabled = true;
      return false;
    }
  }

  private submit(): void {
    if (!this.update()) {
      this.box.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
      return;
    }
    try {
      this.onCreate(this.parameters());
      this.close();
    } catch (error) {
      this.error.textContent = error instanceof Error ? error.message : "Could not create this section.";
    }
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      this.close();
      e.preventDefault();
    } else if (e.key === "Enter" && !(e.target instanceof HTMLButtonElement)) {
      this.submit();
      e.preventDefault();
    } else if (e.key === "Tab") {
      const controls = Array.from(this.overlay.querySelectorAll<HTMLElement>("input, select, button:not(:disabled)"));
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
      else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
    }
    e.stopPropagation();
  };

  private close(): void {
    window.removeEventListener("keydown", this.onKey, true);
    this.overlay.remove();
    if (SeriesRLDialog.current === this) SeriesRLDialog.current = null;
    this.previousFocus?.focus();
  }
}
