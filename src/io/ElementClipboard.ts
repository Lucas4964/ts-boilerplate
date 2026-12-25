import { SimElement } from "../elements/SimElement";
import { ElementRegistry } from "../elements/ElementRegistry";
import { ControlledSourceElm } from "../elements/ControlledSourceElm";
import { CurrentProbeElm } from "../elements/CurrentProbeElm";

interface ElementSnapshot {
  type: string;
  x: number;
  y: number;
  x2: number;
  y2: number;
  flags: number;
  attributes: number[];
  internalTarget: number;
  externalTarget: SimElement | null;
}

/** Parameter snapshots only: solved voltages, currents and integration history are not copied. */
export class ElementClipboard {
  private snapshots: ElementSnapshot[] = [];
  get hasContent(): boolean { return this.snapshots.length > 0; }

  copy(elements: SimElement[]): void {
    if (!elements.length) return;
    this.snapshots = elements.map((el) => {
      const attributes = el instanceof CurrentProbeElm ? [] : el.getDumpAttributes().slice();
      const target = el instanceof ControlledSourceElm ? el.controlTarget : null;
      // Serialized source indices belong to the original circuit; links are remapped below.
      if (el instanceof ControlledSourceElm) attributes[2] = -1;
      return {
        type: el.getType(), x: el.x, y: el.y, x2: el.x2, y2: el.y2, flags: el.flags,
        attributes, internalTarget: target ? elements.indexOf(target) : -1,
        externalTarget: target && !elements.includes(target) ? target : null,
      };
    });
  }

  createCopies(circuit: SimElement[]): SimElement[] {
    const copies = this.snapshots.map((s) => {
      const el = ElementRegistry.createByName(s.type, s.x, s.y)!;
      el.load(s.x, s.y, s.x2, s.y2, s.flags, s.attributes.slice());
      el.selected = true;
      return el;
    });
    copies.forEach((el, index) => {
      if (!(el instanceof ControlledSourceElm)) return;
      const snapshot = this.snapshots[index];
      el.controlTarget = snapshot.internalTarget >= 0 ? copies[snapshot.internalTarget]
        : snapshot.externalTarget && circuit.includes(snapshot.externalTarget) ? snapshot.externalTarget : null;
    });
    return copies;
  }
}
