import { SimElement } from "./SimElement";
import type { EditInfo } from "./EditInfo";

/** One row of the edit dialog together with what it changes. */
export interface Field {
  info: EditInfo;
  problem?(value: number): string | null;
  set?(value: number): void;
  choiceProblem?(index: number): string | null;
  choose?(index: number): void;
}

/** Base of the loads: the edit dialog comes from a list of fields that depends on the choices made. */
export abstract class LoadElm extends SimElement {
  protected abstract fields(): Field[];

  override editOnPlacement(): boolean {
    return true;
  }
  override isPassive(): boolean {
    return true;
  }
  override getEditInfo(n: number): EditInfo | null {
    return this.fields()[n]?.info ?? null;
  }
  override validateEditValue(n: number, value: number): string | null {
    return Number.isFinite(value) ? this.fields()[n]?.problem?.(value) ?? null : "Enter a finite number.";
  }
  override setEditValue(n: number, value: number): void {
    if (!this.validateEditValue(n, value)) this.fields()[n]?.set?.(value);
  }
  override validateEditChoice(n: number, choice: number): string | null {
    return this.fields()[n]?.choiceProblem?.(choice) ?? null;
  }
  override setEditChoice(n: number, choice: number): void {
    if (!this.validateEditChoice(n, choice)) this.fields()[n]?.choose?.(choice);
  }
  // The saved attributes hold every value in use, so they are enough to cancel an edit.
  override captureEditState(): () => void {
    const attributes = this.getDumpAttributes();
    return () => this.applyDumpAttributes(attributes);
  }
}
