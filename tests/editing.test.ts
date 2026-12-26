import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import type { SimElement } from "../src/elements/SimElement";
import { SimulationManager } from "../src/core/SimulationManager";
import { Serializer } from "../src/io/Serializer";
import { DraftSaver, rawDraft, readDraft } from "../src/io/Draft";
import { CommandManager } from "../src/ui/CommandManager";
import { MouseManager } from "../src/ui/MouseManager";
import { UIManager } from "../src/ui/UIManager";
import { parseUnit } from "../src/util/format";
import powerNetwork from "./fixtures/power-network.txt";

type AnyElm = SimElement & Record<string, any>;
function make(type: string, x: number, y: number, x2: number, y2: number): AnyElm {
  const el = ElementRegistry.createByName(type, x, y)! as AnyElm;
  el.setPosition(x, y, x2, y2);
  return el;
}
/** The parts of Simulator that editing needs, without a DOM. */
function editor(elements: SimElement[]): any {
  const sim: any = {
    elmList: elements, sim: new SimulationManager(), gridSize: 16, scale: 1, originX: 0, originY: 0, mouseMode: "select",
    canvas: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }), style: {}, setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false },
    menus: { syncAnalysisSettings() {}, updateForAnalysisMode() {} },
    snap: (v: number) => Math.round(v / 16) * 16, toWorldX: (v: number) => v, toWorldY: (v: number) => v,
    clearSelection() { this.elmList.forEach((el: SimElement) => el.selected = false); },
    needAnalyze() {}, setMouseMode(mode: string) { this.mouse.cancelPaste(); this.mouse.cancelPending(); this.mouseMode = mode; },
    addElement(el: SimElement) { this.elmList.push(el); },
    deleteSelected() { this.elmList = this.elmList.filter((el: SimElement) => !el.selected); },
  };
  sim.mouse = new MouseManager(sim);
  sim.commands = new CommandManager(sim);
  sim.pointer = (kind: "onDown" | "onMove" | "onUp", x: number, y: number) =>
    sim.mouse[kind]({ button: 0, pointerId: 1, clientX: x, clientY: y, preventDefault() {} });
  return sim;
}

test("rotating a group keeps every terminal of box-shaped parts on its wire", () => {
  for (const type of ["TransformerElm", "IdealTransformerElm", "ThreePhaseTransformerElm", "VCVSElm", "WyeLoadElm", "DeltaLoadElm", "WyeRLCElm", "DeltaRLCElm"]) {
    for (let w = 2; w <= 10; w++) for (let h = 2; h <= 10; h++) for (const direction of ["cw", "ccw", "180"]) {
      const block = make(type, 320, 160, 320 + w * 16, 160 + h * 16);
      if (type === "VCVSElm") { block.setRemote(false); block.setPoints(); }
      const wires = Array.from({ length: block.getPostCount() }, (_, i) => {
        const p = block.getPost(i);
        return make("WireElm", p.x, p.y, p.x + (i % 2 ? 80 : -112), p.y + 16 * i);
      });
      const sim = editor([block, ...wires]);
      for (const el of sim.elmList) el.selected = true;
      for (let turn = 0; turn < 4; turn++) {
        sim.commands.perform("rotate:" + direction);
        wires.forEach((wire, i) => {
          const p = block.getPost(i);
          assert.deepEqual([wire.x, wire.y], [p.x, p.y], `${type} ${w}x${h} ${direction} turn ${turn} post ${i}`);
        });
      }
    }
  }
});

test("terminals that only touch another element are reported, real connections are not", () => {
  const engine = new SimulationManager();
  const report = (elements: SimElement[]): number[][] => {
    engine.analyzeCircuit(elements);
    return engine.badConnections.map((p) => [p.x, p.y]);
  };
  const wire = make("WireElm", 0, 0, 192, 0);
  assert.deepEqual(report([wire, make("ResistorElm", 96, 0, 96, 96)]), [[96, 0]]); // ends in the middle of a wire
  assert.deepEqual(report([wire, make("WireElm", 96, -96, 96, 96)]), []); // a plain crossing
  assert.deepEqual(report([wire, make("ResistorElm", 192, 0, 192, 96)]), []);
  assert.deepEqual(report([wire, make("ResistorElm", 96, 0, 96, 96), make("WireElm", 96, 0, 192, 0)]), []); // same net anyway
  // A junction drawn over a foreign wire, and a wire through a transformer
  assert.deepEqual(report([wire, make("ResistorElm", 96, 0, 96, 96), make("ResistorElm", 96, 0, 96, -96)]), [[96, 0]]);
  const block = make("ThreePhaseTransformerElm", 320, 0, 432, 96);
  assert.deepEqual(report([block, make("WireElm", 256, 16, 336, 16)]), [[336, 16]]);
  assert.deepEqual(report([block, make("WireElm", 256, 0, 320, 0)]), []);
  assert.deepEqual(report([wire, make("VoltageProbeElm", 32, 0, 32, -40)]), [[32, 0]]);
  assert.deepEqual(report(Serializer.load(powerNetwork)), []);
  assert.deepEqual(report([]), []);
});

test("clicking does not create undo steps, dragging creates one, and redo restores it", () => {
  const resistor = make("ResistorElm", 160, 160, 256, 160);
  resistor.setBbox(160, 150, 256, 170);
  const sim = editor([resistor]);
  const original = sim.commands.documentText();
  sim.pointer("onDown", 208, 160); sim.pointer("onMove", 210, 161); sim.pointer("onUp", 210, 161);
  sim.pointer("onDown", 262, 164); sim.pointer("onMove", 263, 165); sim.pointer("onUp", 263, 165); // beside an end
  assert.equal(sim.commands.canUndo, false);
  assert.equal(sim.commands.documentText(), original);

  sim.pointer("onDown", 208, 160); sim.pointer("onMove", 240, 160); sim.pointer("onMove", 272, 192); sim.pointer("onUp", 272, 192);
  const moved = sim.commands.documentText();
  assert.notEqual(moved, original);
  assert.equal(sim.commands.undoStack.length, 1);
  sim.commands.perform("undo");
  assert.equal(sim.commands.documentText(), original);
  sim.commands.perform("redo");
  assert.equal(sim.commands.documentText(), moved);
  sim.commands.perform("undo");
  sim.commands.pushUndo(); // an edit that ends up changing nothing (cancelled dialog)
  assert.equal(sim.commands.canRedo, false);
  sim.commands.perform("undo");
  assert.equal(sim.commands.documentText(), original);
});

test("the wire tool draws one wire, by dragging or with two clicks, and loose clicks draw nothing", () => {
  const sim = editor([]);
  const click = (x: number, y: number, tremor = 0) => {
    sim.pointer("onDown", x, y); sim.pointer("onMove", x + tremor, y); sim.pointer("onUp", x + tremor, y);
  };
  const wires = () => sim.elmList.map((el: SimElement) => [el.x, el.y, el.x2, el.y2]);

  // dragged
  sim.commands.perform("mode:WireElm");
  sim.pointer("onDown", 32, 32); sim.pointer("onMove", 80, 32); sim.pointer("onMove", 128, 32); sim.pointer("onUp", 128, 32);
  assert.deepEqual(wires(), [[32, 32, 128, 32]]);
  assert.equal(sim.mouseMode, "select");
  for (const [x, y] of [[300, 300], [400, 80], [500, 500]]) click(x, y);
  assert.equal(sim.elmList.length, 1);
  assert.equal(sim.commands.undoStack.length, 1);

  // two clicks; a tremor across a grid boundary is still a click
  sim.commands.perform("mode:WireElm");
  click(199, 64, 2);
  assert.ok(sim.mouse.isPlacingSecondEnd);
  sim.pointer("onMove", 256, 96); sim.pointer("onMove", 320, 160);
  click(320, 160);
  assert.deepEqual(wires()[1], [192, 64, 320, 160]);
  assert.equal(sim.mouseMode, "select");
  for (const [x, y] of [[300, 300], [400, 80], [500, 500]]) click(x, y);
  assert.equal(sim.elmList.length, 2);
  assert.equal(sim.commands.undoStack.length, 2);
  sim.commands.perform("undo");
  assert.deepEqual(wires(), [[32, 32, 128, 32]]);
  sim.commands.perform("redo");
  assert.equal(sim.elmList.length, 2);
});

test("a wire that is given up leaves nothing behind, not even an undo step", () => {
  const cancel: Record<string, (sim: any) => void> = {
    "Esc": (sim) => sim.setMouseMode("select"),
    "right click": (sim) => sim.mouse.onDown({ button: 2, clientX: 200, clientY: 200, preventDefault() {} }),
    "clicking the same point": (sim) => { sim.pointer("onDown", 160, 160); sim.pointer("onUp", 160, 160); },
    "undo": (sim) => sim.commands.perform("undo"),
    "another tool": (sim) => { sim.commands.perform("mode:ResistorElm"); sim.setMouseMode("select"); },
  };
  for (const [name, action] of Object.entries(cancel)) for (const tool of ["WireElm", "DiffVoltageProbeElm"]) {
    if (tool !== "WireElm" && name === "clicking the same point") continue;
    const sim = editor([make("ResistorElm", 32, 32, 96, 32)]);
    sim.commands.pushUndo("ResistorElm 0 0 96 0 0 5"); sim.commands.perform("undo"); // leaves something to redo
    const before = sim.commands.documentText();
    sim.commands.perform("mode:" + tool);
    sim.pointer("onDown", 160, 160); sim.pointer("onUp", 160, 160); sim.pointer("onMove", 240, 160);
    assert.equal(sim.elmList.length, 2);
    action(sim);
    assert.equal(sim.commands.documentText(), before, name);
    assert.equal(sim.mouseMode, "select", name);
    assert.equal(sim.commands.undoStack.length, 0, name);
    assert.equal(sim.commands.canRedo, true, name);
  }
});

test("a double click with a placement tool does not open the editor of what is below", () => {
  const sim = editor([]);
  sim.commands.perform("mode:WireElm");
  for (let i = 0; i < 2; i++) { sim.pointer("onDown", 160, 160); sim.pointer("onUp", 160, 160); }
  let looked = false;
  sim.mouse.findElementAt = () => { looked = true; return null; };
  sim.mouse.onDoubleClick({ clientX: 160, clientY: 160 });
  assert.equal(looked, false);
  sim.pointer("onDown", 160, 160); sim.pointer("onUp", 160, 160); looked = false;
  sim.mouse.onDoubleClick({ clientX: 160, clientY: 160 });
  assert.equal(looked, true);
});

/** Press a key on the page itself; true if the app took it. */
function press(sim: any, key: string, more: object = {}): boolean {
  let taken = false;
  sim.commands.onKey({ key, target: { closest: () => null }, preventDefault() { taken = true; }, ...more });
  return taken;
}

test("Enter and Space repeat the last command, but never one that removes something", () => {
  for (const key of ["Enter", " "]) {
    const sim = editor([make("ResistorElm", 32, 32, 96, 32)]);
    sim.canStudy = true;
    assert.equal(sim.commands.repeatLabel, null);
    assert.ok(press(sim, key));
    assert.equal(sim.mouseMode, "select"); // nothing to repeat yet

    press(sim, "w");
    assert.equal(sim.mouseMode, "WireElm");
    assert.equal(sim.commands.repeatLabel, null);
    press(sim, key); // the tool is already waiting: nothing changes
    assert.equal(sim.mouseMode, "WireElm");
    sim.pointer("onDown", 160, 160); sim.pointer("onUp", 160, 160);
    press(sim, key); // gives up the wire, without starting another
    assert.equal(sim.mouseMode, "select"); assert.equal(sim.elmList.length, 1);
    assert.equal(sim.commands.repeatLabel, "Wire");
    press(sim, key, { repeat: true });
    assert.equal(sim.mouseMode, "select");
    press(sim, key);
    assert.equal(sim.mouseMode, "WireElm");
    sim.setMouseMode("select");

    for (const command of ["delete", "undo", "redo", "zoom-in", "mode:select", "toggle-run", "analysis:phasor"]) {
      try { sim.commands.perform(command); } catch { /* needs parts of the app that are not here */ }
      assert.equal(sim.commands.lastCommand, "mode:WireElm", command);
    }
    // a DC source cannot be repeated once the analysis is phasor
    sim.sim.analysisMode = "transient"; sim.commands.perform("mode:DCVoltageElm"); sim.setMouseMode("select");
    sim.sim.analysisMode = "phasor"; press(sim, key);
    assert.equal(sim.mouseMode, "select");
    // rotating: again on what is selected now
    sim.elmList = [make("ResistorElm", 32, 32, 96, 32)]; sim.elmList[0].selected = true;
    sim.commands.perform("rotate:cw"); press(sim, key);
    assert.deepEqual([sim.elmList[0].x, sim.elmList[0].x2], [96, 32]);
    sim.elmList[0].selected = false; const still = sim.commands.documentText(); press(sim, key);
    assert.equal(sim.commands.documentText(), still);
    // a button reached with the keyboard keeps its own Enter and Space
    assert.equal(press(sim, key, { target: { closest: (s: string) => (s === "button" ? {} : null) } }), false);
  }
});

test("P runs and pauses, and holding it is one press", () => {
  const sim = editor([]);
  sim.simRunning = true; sim.setSimRunning = (r: boolean) => { sim.simRunning = r; };
  press(sim, "p"); press(sim, "p", { repeat: true });
  assert.equal(sim.simRunning, false);
  press(sim, "P");
  assert.equal(sim.simRunning, true);
});

test("each load opens its editor when placed and starts from the last one, as one undo step", () => {
  const sim = editor([]);
  sim.sim.analysisMode = "phasor";
  const edited: any[] = [];
  sim.mouse.editPlacedLoad = (el: any) => { sim.commands.lastLoads.remember(el); edited.push(el); };
  press(sim, "r"); sim.pointer("onDown", 400, 400); sim.pointer("onUp", 400, 400);
  assert.equal(edited.length, 0); // only loads
  press(sim, "q");
  sim.pointer("onDown", 160, 160); sim.pointer("onMove", 160, 256); sim.pointer("onUp", 160, 256);
  assert.equal(edited.length, 1);
  edited[0].setEditValue(1, 7500); edited[0].setEditValue(2, 0.8);

  press(sim, "Enter"); // the next load, at the pointer
  const steps = sim.commands.undoStack.length;
  sim.pointer("onMove", 320, 160);
  assert.equal(sim.elmList.length, 2);
  sim.pointer("onDown", 336, 176); sim.pointer("onUp", 336, 176);
  assert.equal(sim.elmList.length, 3);
  const second = sim.elmList[2];
  assert.equal(edited[1], second);
  assert.deepEqual([second.x, second.y, second.x2, second.y2], [336, 176, 336, 272]);
  assert.deepEqual([second.power, second.powerFactor], [7500, 0.8]);
  assert.equal(sim.commands.undoStack.length, steps + 1);

  second.setEditValue(1, 9000); sim.commands.lastLoads.remember(second);
  sim.commands.perform("undo"); // placing and filling in
  assert.equal(sim.elmList.length, 2);
  press(sim, "Enter"); sim.pointer("onDown", 480, 176); // still knows the last values
  assert.equal(sim.elmList[2].power, 9000);
  press(sim, "q"); sim.pointer("onDown", 640, 176); sim.pointer("onUp", 640, 176); // from the menu: default size
  assert.deepEqual([sim.elmList[3].power, sim.elmList[3].x2 - sim.elmList[3].x, sim.elmList[3].y2 - sim.elmList[3].y], [9000, 64, 0]);
});

test("a decimal comma is accepted; anything ambiguous is refused", () => {
  assert.equal(parseUnit("4,7k"), 4700);
  assert.equal(parseUnit("0,92"), 0.92);
  assert.equal(parseUnit("-1,5e3"), -1500);
  for (const invalid of ["1,234.5", "1.234,5", "1,2,3", ","]) assert.ok(Number.isNaN(parseUnit(invalid)), invalid);
});

test("the draft is saved on change, restored exactly, and never lost when unreadable", () => {
  const data = new Map<string, string>();
  let writes = 0;
  const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => { writes++; data.set(k, v); } };
  assert.equal(readDraft(storage), null);
  const sim = editor(Serializer.load(powerNetwork));
  const session = () => ({ version: 1 as const, circuit: sim.commands.documentText(), view: { scale: 0.5, originX: 10, originY: -20, gridSize: 16 } });
  const saver = new DraftSaver(storage, session);
  assert.equal(saver.save(), true); saver.save();
  assert.equal(writes, 1);
  sim.elmList.pop();
  saver.save();
  assert.equal(writes, 2);
  assert.deepEqual(readDraft(storage), session());
  sim.elmList = []; // an emptied circuit is a valid draft, not a reason to bring the demo back
  saver.save();
  assert.equal(Serializer.loadDocument(readDraft(storage)!.circuit).elements.length, 0);

  data.set("circuit-draft", JSON.stringify({ ...session(), circuit: "ResistorElm 0 0 96 0 0 -5" }));
  assert.throws(() => readDraft(storage));
  assert.equal(rawDraft(storage), "ResistorElm 0 0 96 0 0 -5");
  data.set("circuit-draft", "{broken");
  assert.throws(() => readDraft(storage));
  assert.equal(rawDraft(storage), "{broken");
  assert.equal(new DraftSaver({ setItem() { throw new Error("full"); } }, session).save(), false);
});

test("an error in one frame is reported and the render loop goes on", () => {
  const sim: any = { infobarEl: { textContent: "" }, canvas: {} };
  const ui: any = new UIManager(sim);
  let frames = 0;
  const previous = [globalThis.requestAnimationFrame, console.error] as const;
  let logged = 0;
  globalThis.requestAnimationFrame = () => ++frames;
  console.error = () => { logged++; };
  try {
    ui.updateCircuit = () => { throw new Error("boom"); };
    ui.loop(); ui.loop();
    assert.equal(frames, 2); assert.equal(logged, 1);
    assert.match(sim.infobarEl.textContent, /boom/);
  } finally { [globalThis.requestAnimationFrame, console.error] = previous; }
});
