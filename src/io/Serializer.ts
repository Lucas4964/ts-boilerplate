import type { SimElement } from "../elements/SimElement";
import { ElementRegistry } from "../elements/ElementRegistry";
import { ControlledSourceElm } from "../elements/ControlledSourceElm";
import { CurrentProbeElm } from "../elements/CurrentProbeElm";
import type { AnalysisMode } from "../core/SimulationManager";

/** timeStep is the user's largest transient step; absent = the default. */
export interface CircuitMetadata { mode: AnalysisMode; frequency: number; timeStep?: number }
export interface CircuitDocument { elements: SimElement[]; metadata?: CircuitMetadata }
const METADATA_PREFIX = "# circuit-metadata ";

export function validateMetadata(value: unknown): CircuitMetadata {
  const data = value as Partial<CircuitMetadata> | null;
  if (!data || (data.mode !== "phasor" && data.mode !== "transient")
    || typeof data.frequency !== "number" || !Number.isFinite(data.frequency) || data.frequency <= 0) {
    throw new Error("Invalid circuit analysis metadata.");
  }
  if (data.timeStep === undefined) return { mode: data.mode, frequency: data.frequency };
  if (typeof data.timeStep !== "number" || !Number.isFinite(data.timeStep) || data.timeStep <= 0) {
    throw new Error("Invalid circuit time step.");
  }
  return { mode: data.mode, frequency: data.frequency, timeStep: data.timeStep };
}

// Plain-text circuit serialization. Each element is one line:
//   Type x y x2 y2 flags [attr...]
// Loading also accepts records whose newlines were stripped by a single-line
// input. Element type markers delimit records; all remaining tokens are numeric.
export const Serializer = {
  /** Parameter-only snapshot, including links, without writing into the source elements. */
  snapshot(elms: SimElement[]): string {
    return elms.map((el) => {
      let attrs = el.getDumpAttributes().slice();
      if (el instanceof ControlledSourceElm && el.controlTarget) attrs[2] = elms.indexOf(el.controlTarget);
      if (el instanceof CurrentProbeElm) attrs = el.getPreferredAttributes(elms);
      return [el.getType(), el.x, el.y, el.x2, el.y2, el.flags, ...attrs].join(" ");
    }).join("\n");
  },

  dumpDocument(elms: SimElement[], metadata?: CircuitMetadata): string {
    const header = metadata ? METADATA_PREFIX + JSON.stringify({ version: 1, ...validateMetadata(metadata) }) + "\n" : "";
    return header + this.snapshot(elms);
  },

  loadDocument(text: string): CircuitDocument {
    const headers = text.replace(/\r\n?/g, "\n").split("\n").filter((line) => line.startsWith(METADATA_PREFIX));
    if (headers.length > 1) throw new Error("Duplicate circuit analysis metadata.");
    let metadata: CircuitMetadata | undefined;
    if (headers.length) {
      const data = JSON.parse(headers[0].slice(METADATA_PREFIX.length));
      if (data?.version !== 1) throw new Error("Unsupported circuit metadata version.");
      metadata = validateMetadata(data);
    }
    return { elements: this.load(text), metadata };
  },

  dump(elms: SimElement[]): string {
    // Let elements persist cross-references (e.g. a controlled source's bound
    // control target) as indices into this list before serializing.
    for (const e of elms) e.beforeDump(elms);
    return elms.map((e) => e.dump()).join("\n");
  },

  load(text: string): SimElement[] {
    const out: SimElement[] = [];
    const source = text.replace(/\r\n?/g, "\n").split("\n")
      .filter((line) => !line.trimStart().startsWith("#")).join("\n").trim();
    if (!source) return out;
    // No leading word boundary: old prompt exports contain tokens like 0GroundElm.
    const names = ElementRegistry.list().map(({ name }) => name).sort((a, b) => b.length - a.length);
    const records = Array.from(source.matchAll(new RegExp("(?:" + names.join("|") + ")(?=\\s|$)", "g")));
    if (!records.length || source.slice(0, records[0].index).trim()) {
      throw new Error("Invalid circuit text: expected an element type such as ResistorElm.");
    }
    for (let index = 0; index < records.length; index++) {
      const record = records[index];
      const line = source.slice(record.index, records[index + 1]?.index ?? source.length).trim();
      const tok = line.split(/\s+/);
      const type = tok[0];
      const nums = tok.slice(1).map(Number);
      const label = "Element " + (index + 1) + " (" + type + ")";
      if (nums.length < 5) {
        throw new Error(label + ": missing coordinates or flags.");
      }
      if (nums.some((value) => !Number.isFinite(value))) {
        throw new Error(label + ": coordinates and parameters must be finite numbers.");
      }
      const [x, y, x2, y2, flags] = nums;
      const attrs = nums.slice(5);
      const el = ElementRegistry.createByName(type, x, y);
      if (!el) {
        throw new Error(label + ": unknown element type.");
      }
      el.load(x, y, x2, y2, flags, attrs);
      const problem = el.validateParameters();
      if (problem) throw new Error(label + ": " + problem);
      out.push(el);
    }
    return out;
  },
};
