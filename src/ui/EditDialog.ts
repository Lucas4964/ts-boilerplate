import type { Simulator } from "../core/Simulator";
import { SimElement } from "../elements/SimElement";
import { ControlledSourceElm } from "../elements/ControlledSourceElm";
import { ElementRegistry } from "../elements/ElementRegistry";
import { parseUnit, formatForEdit } from "../util/format";

export class EditDialog {
  private static current: EditDialog | null = null;

  /** `undoSaved`: an undo step already covers this edit (a load just placed). */
  static open(sim: Simulator, el: SimElement, options: { undoSaved?: boolean; onClose?: () => void } = {}): void {
    EditDialog.current?.cancel();
    sim.mouse.cancelPaste();
    SimElement.analysisMode = sim.sim.analysisMode;
    SimElement.analysisFrequency = sim.sim.analysisFrequency;
    el.beginEdit();
    if (el.getEditInfo(0) === null) return;
    EditDialog.current = new EditDialog(sim, el, options.undoSaved ?? false, options.onClose);
  }

  static get isOpen(): boolean { return EditDialog.current !== null; }

  private overlay = document.createElement("div");
  private fields = document.createElement("div");
  private error = document.createElement("div");
  private inputs: HTMLInputElement[] = [];
  private changed = new Set<number>();
  private original: { index: number; value: number; unit: number; choice: number; isChoice: boolean }[] = [];
  private restore: (() => void) | null;
  private openedAt = performance.now();

  private constructor(private sim: Simulator, private el: SimElement, private undoSaved: boolean, private onClose?: () => void) {
    this.restore = el.captureEditState();
    for (let index = 0; ; index++) {
      const info = el.getEditInfo(index);
      if (!info) break;
      this.original.push({ index, value: info.value, unit: info.unitChoiceIndex, choice: info.choiceIndex, isChoice: !!info.choices });
    }
    this.overlay.className = "dialog-overlay";
    this.overlay.setAttribute("role", "dialog");
    this.overlay.setAttribute("aria-modal", "true");
    this.overlay.setAttribute("aria-label", "Edit " + ElementRegistry.getLabel(el.getType()));
    const box = document.createElement("div");
    box.className = "dialog";
    const title = document.createElement("h2");
    title.textContent = "Edit " + ElementRegistry.getLabel(el.getType());
    this.error.className = "field-error";
    this.error.setAttribute("role", "alert");
    box.append(title, this.fields, this.error);
    this.renderFields();
    const buttons = document.createElement("div");
    buttons.className = "buttons";
    const cancel = document.createElement("button");
    cancel.textContent = "Cancel";
    cancel.addEventListener("click", () => this.cancel());
    const ok = document.createElement("button");
    ok.textContent = "OK";
    ok.className = "active";
    ok.addEventListener("click", () => this.commit());
    buttons.append(cancel, ok);
    box.appendChild(buttons);
    this.overlay.appendChild(box);
    this.overlay.addEventListener("pointerdown", (e) => {
      // The second press of a double click that opened this dialog must not close it.
      if (e.target === this.overlay && performance.now() - this.openedAt > 400) this.cancel();
    });
    document.body.appendChild(this.overlay);
    const first = this.inputs.find((input) => !input.disabled);
    first?.focus();
    first?.select(); // typing replaces the value
    window.addEventListener("keydown", this.onKey, true);
  }

  private saveUndo(index: number): void {
    if (!this.undoSaved) {
      this.sim.commands.pushUndo();
      this.undoSaved = true;
    }
    this.changed.add(index);
  }

  private renderFields(): void {
    this.fields.replaceChildren();
    this.inputs = [];
    for (let index = 0; ; index++) {
      const info = this.el.getEditInfo(index);
      if (!info) break;
      const row = document.createElement("div");
      row.className = "field";
      const label = document.createElement("label");
      label.textContent = info.name;
      const id = "edit-field-" + index;
      label.htmlFor = id;
      row.appendChild(label);
      if (info.choices) {
        const select = this.makeSelect(info.choices, info.choiceIndex);
        select.id = id;
        select.addEventListener("change", () => {
          const choice = Number(select.value);
          const problem = this.el.validateEditChoice(index, choice);
          if (!this.validInputs() || problem) {
            this.error.textContent = problem ?? "Correct the invalid field first.";
            select.value = String(this.el.getEditInfo(index)!.choiceIndex);
            return;
          }
          this.saveUndo(index);
          this.el.setEditChoice(index, choice);
          this.sim.needAnalyze();
          if (this.el instanceof ControlledSourceElm && this.el.consumePickRequest()) {
            this.close();
            this.sim.mouse.startControlPick(this.el);
            return;
          }
          this.error.textContent = "";
          this.renderFields();
          this.fields.querySelector<HTMLSelectElement>("#" + id)?.focus();
        });
        row.appendChild(select);
      } else {
        const input = document.createElement("input");
        input.id = id;
        input.type = "text";
        input.value = formatForEdit(info.value);
        input.disabled = info.disabled;
        this.inputs.push(input);
        input.addEventListener("input", () => {
          const value = parseUnit(input.value);
          const problem = this.el.validateEditValue(index, value);
          input.setCustomValidity(problem ?? "");
          input.setAttribute("aria-invalid", String(!!problem));
          this.error.textContent = problem ?? "";
          if (!problem) {
            this.saveUndo(index);
            this.el.setEditValue(index, value);
            this.sim.needAnalyze();
          }
        });
        row.appendChild(input);
        if (info.unitChoices) {
          const units = this.makeSelect(info.unitChoices, info.unitChoiceIndex);
          units.setAttribute("aria-label", info.name + " unit");
          units.addEventListener("change", () => {
            if (!input.checkValidity()) {
              units.value = String(this.el.getEditInfo(index)!.unitChoiceIndex);
              input.reportValidity();
              return;
            }
            this.saveUndo(index);
            this.el.setEditUnit(index, Number(units.value));
            input.value = formatForEdit(this.el.getEditInfo(index)!.value);
            this.sim.needAnalyze();
          });
          row.appendChild(units);
        }
      }
      this.fields.appendChild(row);
    }
  }

  private makeSelect(options: string[], selected: number): HTMLSelectElement {
    const select = document.createElement("select");
    options.forEach((text, index) => select.add(new Option(text, String(index), false, index === selected)));
    return select;
  }

  private validInputs(): boolean { return this.inputs.every((input) => input.checkValidity()); }

  private commit(): void {
    const invalid = this.inputs.find((input) => !input.checkValidity());
    if (invalid) { invalid.reportValidity(); return; }
    this.close();
  }

  private cancel(): void {
    if (this.changed.size) {
      if (this.restore) this.restore();
      else for (const original of this.original) {
        if (!this.changed.has(original.index)) continue;
        if (original.isChoice) this.el.setEditChoice(original.index, original.choice);
        else {
          this.el.setEditUnit(original.index, original.unit);
          this.el.setEditValue(original.index, original.value);
        }
      }
      this.sim.needAnalyze();
    }
    this.close();
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Enter" && (e.target as HTMLElement)?.tagName !== "SELECT") {
      this.commit(); e.preventDefault();
    } else if (e.key === "Escape") { this.cancel(); e.preventDefault(); }
    e.stopPropagation();
  };

  private close(): void {
    window.removeEventListener("keydown", this.onKey, true);
    this.overlay.remove();
    if (EditDialog.current === this) EditDialog.current = null;
    this.onClose?.();
  }
}
