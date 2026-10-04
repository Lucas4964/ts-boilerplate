import type { SimElement } from "../elements/SimElement";
import { ElementRegistry } from "../elements/ElementRegistry";

// Plain-text circuit serialization. Each element is one line:
//   Type x y x2 y2 flags [attr...]
// Loading also accepts records whose newlines were stripped by a single-line
// input. Element type markers delimit records; all remaining tokens are numeric.
export const Serializer = {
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
      out.push(el);
    }
    return out;
  },
};
