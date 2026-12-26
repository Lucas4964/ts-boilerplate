import type { SimElement } from "../elements/SimElement";
import { Serializer } from "../io/Serializer";

/** The last load placed of each type: the next one starts with its values. */
export class LastLoads {
  private elements = new Map<string, SimElement>();
  private texts = new Map<string, string>();

  remember(el: SimElement): void {
    this.elements.set(el.getType(), el);
    this.texts.set(el.getType(), Serializer.snapshot([el]));
  }

  /** A copy of the last load of this type, as it is now if still in the circuit. */
  copy(type: string, circuit: SimElement[]): SimElement | null {
    const el = this.elements.get(type);
    if (el && circuit.includes(el)) this.remember(el);
    const text = this.texts.get(type);
    return text === undefined ? null : Serializer.load(text)[0];
  }

  /** Give a new load the values of the last one, keeping its own place and an upright position. */
  applyTo(el: SimElement, circuit: SimElement[]): void {
    const last = this.copy(el.getType(), circuit);
    if (!last) return;
    el.load(el.x, el.y, el.x2, el.y2, last.flags, last.getDumpAttributes());
    el.resetOrientation();
  }
}
