import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import { SimElement } from "../src/elements/SimElement";
import { ControlledImpedanceElm } from "../src/elements/ControlledImpedanceElm";
import { ControlledSourceElm } from "../src/elements/ControlledSourceElm";
import { VoltageElm } from "../src/elements/VoltageElm";
import { ResistorElm } from "../src/elements/ResistorElm";
import { InductorElm } from "../src/elements/InductorElm";
import { SeriesRLDialog } from "../src/ui/SeriesRLDialog";
import { calculateSeriesRL, createSeriesRL, LENGTH_UNITS, SERIES_RL_BASES } from "../src/util/seriesRL";
import type { SeriesRLParameters } from "../src/util/seriesRL";
import { SimulationManager } from "../src/core/SimulationManager";
import { Complex } from "../src/core/Complex";
import { Serializer } from "../src/io/Serializer";
import powerNetwork from "./fixtures/power-network.txt";
import { ElementClipboard } from "../src/io/ElementClipboard";
import { MouseManager } from "../src/ui/MouseManager";
import { CommandManager } from "../src/ui/CommandManager";
import { UIManager } from "../src/ui/UIManager";
import { formatRectangular } from "../src/util/format";
import { DEFAULT_DISPLAY_SETTINGS, setDisplaySettings, getDisplaySettings, loadDisplaySettings,
  formatNumber, getUnitText, getShortUnitText, formatPolar, formatForEdit, parseUnit } from "../src/util/format";

function make(type: string, x = 0, y = 0, x2 = 96, y2 = 0): SimElement {
  const el = ElementRegistry.createByName(type, x, y)!;
  el.setPosition(x, y, x2, y2);
  return el;
}
function near(actual: number, expected: number, tolerance = 1e-8): void {
  assert.ok(Math.abs(actual - expected) <= tolerance * Math.max(1, Math.abs(expected)), actual + " != " + expected);
}
function solve(load: ControlledImpedanceElm): SimulationManager {
  const source = make("ACVoltageElm", 0, 0, 96, 0) as VoltageElm;
  source.voltage = 100;
  load.setPosition(96, 0, 0, 0);
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analyzeCircuit([source, load, make("GroundElm", 0, 0, 0, 32)]);
  engine.solvePhasor();
  assert.equal(engine.stopMessage, null);
  assert.equal(engine.powerFlowConverged, true);
  return engine;
}

test("user's power network imports all 27 elements with or without line breaks", () => {
  const expected = Serializer.dump(Serializer.load(powerNetwork));
  for (const text of [powerNetwork, powerNetwork.replace(/\n/g, "\r\n"), powerNetwork.replace(/\n/g, "\r"),
    powerNetwork.replace(/\n/g, ""), powerNetwork.replace(/\n/g, " "), "# Network\n" + powerNetwork,
    powerNetwork.replace(/ /g, "\n")]) {
    const elements = Serializer.load(text);
    assert.equal(elements.length, 27);
    assert.equal(Serializer.dump(elements), expected);
    assert.equal((elements[0] as VoltageElm).frequency, 100);
    assert.equal((elements[6] as ControlledImpedanceElm).inputMode, "p-pf");
    const engine = new SimulationManager();
    engine.analysisMode = "phasor";
    engine.analysisFrequency = 100;
    engine.analyzeCircuit(elements);
    engine.solvePhasor();
    assert.equal(engine.stopMessage, null);
    assert.equal(engine.powerFlowConverged, true);
    for (const el of elements) {
      for (const voltage of el.voltsPhasor) assert.ok(Number.isFinite(voltage.abs()));
    }
  }
});

test("import rejects invalid records and parameters rather than silently dropping components", () => {
  assert.deepEqual(Serializer.load(""), []);
  assert.deepEqual(Serializer.load("# Empty circuit"), []);
  for (const text of ["garbage", "UnknownElm 0 0 96 0 0", "ResistorElm 0 0",
    "ResistorElm 0 0 96 0 0 NaN", "ResistorElm 0 0 96 0 0 Infinity",
    "ResistorElm 0 0 96 0 0 1e999", "ResistorElm 0 0 96 0 0 12oops",
    "ResistorElm 0 0 96 0 0 1000\nUnknownElm 0 0 0 0 0",
    "ResistorElm 0 0 96 0 0 1000\nGroundElm 0 nope 0 32 0"]) {
    assert.throws(() => Serializer.load(text), Error, text);
  }
});

test("concatenated scientific notation and controlled-source indices round-trip", () => {
  for (const value of ["1e3", "1E3", "1e+3", "1e-3"]) {
    const elements = Serializer.load("ResistorElm 0 0 96 0 0 " + value + "GroundElm 0 0 0 32 0");
    assert.equal(elements.length, 2);
    assert.equal((elements[0] as ResistorElm).resistance, Number(value));
  }
  const resistor = make("ResistorElm");
  const source = make("VCVSElm") as ControlledSourceElm;
  source.controlTarget = resistor;
  const text = Serializer.dump([resistor, source]);
  const restored = Serializer.load(text.replace(/\n/g, ""));
  restored.forEach((el) => el.bindMeasurement(restored));
  assert.equal((restored[1] as ControlledSourceElm).controlTarget, restored[0]);
});

test("display uses exact decimals, optional prefixes and unsigned displayed zero", () => {
  setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
  assert.equal(getUnitText(1500, "V"), "1.5000 kV");
  assert.equal(getShortUnitText(0.002, "A"), "2.0000mA");
  assert.equal(getUnitText(0, "V"), "0.0000 V");
  setDisplaySettings({ engineeringPrefixes: false }, false);
  assert.equal(getUnitText(1500, "V"), "1500.0000 V");
  assert.equal(getUnitText(0.0000001, "A"), "0.0000 A");
  assert.equal(formatNumber(-0.000001), "0.0000");
  assert.equal(formatPolar(new Complex(0, 2), "V"), "2.0000 V ∠ 90.0000°");
  setDisplaySettings({ decimalPlaces: 12 }, false);
  assert.equal(formatNumber(5), "5.000000000000");
  assert.equal(formatNumber(1e21), "1000000000000000000000.000000000000");
  setDisplaySettings({ decimalPlaces: 0 }, false);
  assert.equal(formatNumber(5.6), "6");
  setDisplaySettings({ decimalPlaces: 13 }, false);
  assert.equal(getDisplaySettings().decimalPlaces, 0);
});

test("display preferences persist and tolerate unavailable/corrupt storage", () => {
  const data = new Map<string, string>();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  } });
  try {
    setDisplaySettings({ engineeringPrefixes: false, decimalPlaces: 7 });
    setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
    loadDisplaySettings();
    assert.deepEqual(getDisplaySettings(), { engineeringPrefixes: false, decimalPlaces: 7 });
    data.set("circuit-display-settings", "{");
    assert.doesNotThrow(loadDisplaySettings);
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get() { throw new Error("blocked"); } });
    assert.doesNotThrow(() => setDisplaySettings(DEFAULT_DISPLAY_SETTINGS));
    assert.doesNotThrow(loadDisplaySettings);
  } finally {
    if (previous) Object.defineProperty(globalThis, "localStorage", previous);
    else Reflect.deleteProperty(globalThis, "localStorage");
  }
});

test("editable values round-trip without display rounding; suffix parsing is strict", () => {
  for (const v of [0.999999999999999, 1.234567890123456e-12, 1e25, -4.7e-8]) {
    assert.equal(parseUnit(formatForEdit(v)), v);
  }
  assert.equal(parseUnit("4.7k"), 4700);
  assert.equal(parseUnit("2.2M"), 2200000);
  assert.equal(parseUnit("-750"), -750);
  assert.equal(parseUnit("1e+3"), 1000);
  for (const invalid of ["", "1..2", "1foo", "Infinity", "1e999", "4kextra"]) assert.ok(Number.isNaN(parseUnit(invalid)));
});

test("P/PF and signed P/Q loads solve identically, including pure reactive and open loads", () => {
  for (const sign of [1, -1]) {
    const pf = make("ControlledImpedanceElm") as ControlledImpedanceElm;
    pf.powerFactor = 0.8;
    pf.lagging = sign > 0;
    const pq = make("ControlledImpedanceElm") as ControlledImpedanceElm;
    pq.setEditChoice(0, 1);
    pq.setEditValue(2, sign * 750);
    solve(pf); solve(pq);
    near(pf.currentPhasor.re, pq.currentPhasor.re);
    near(pf.currentPhasor.im, pq.currentPhasor.im);
    const power = pq.getVoltageDiffPhasor().mul(pq.currentPhasor.conj());
    near(power.re, 1000); near(power.im, sign * 750);
  }
  for (const q of [-750, 0, 750]) {
    const load = make("ControlledImpedanceElm") as ControlledImpedanceElm;
    load.setEditChoice(0, 1);
    load.setEditValue(1, 0);
    load.setEditValue(2, q);
    solve(load);
    const power = load.getVoltageDiffPhasor().mul(load.currentPhasor.conj());
    near(power.re, 0); near(power.im, q);
    assert.ok(load.validateEditChoice(0, 0));
    if (q === 0) {
      assert.equal(load.powerControls().length, 0); assert.equal(load.currentPhasor.abs(), 0);
      assert.ok(load.getInfoPhasor().includes("Z eq = open"));
    }
  }
  const resistive = make("ControlledImpedanceElm") as ControlledImpedanceElm;
  solve(resistive);
  near(resistive.currentPhasor.re, 10); near(resistive.currentPhasor.im, 0);
});

test("mode conversions, cancellation and legacy/new serialization preserve load state", () => {
  const load = make("ControlledImpedanceElm") as ControlledImpedanceElm;
  load.powerFactor = 0.8; load.lagging = false;
  const original = load.dump();
  const restore = load.captureEditState();
  load.setEditChoice(0, 1);
  near(load.reactivePowerValue, -750);
  load.setEditChoice(0, 0);
  near(load.powerFactor, 0.8); assert.equal(load.lagging, false);
  load.setEditChoice(0, 1); load.setEditValue(1, 0); load.setEditValue(2, 123.456789123456);
  const text = Serializer.dump([load]);
  assert.equal(Serializer.dump(Serializer.load(text)), text);
  restore();
  assert.equal(load.dump(), original);
  const legacy = Serializer.load("ControlledImpedanceElm 0 0 96 0 0 1000 0.8 0")[0] as ControlledImpedanceElm;
  assert.equal(legacy.inputMode, "p-pf"); near(legacy.reactivePower(), -750);
  for (const value of [-1, 0, NaN, Infinity]) assert.ok(legacy.validateEditValue(1, value));
  assert.ok(legacy.validateEditValue(2, 1.1));
});

test("P/Q Newton solve matches the high-voltage analytic branch behind a series resistor", () => {
  for (const [p, q] of [[1000, 0], [1000, 750], [1000, -750], [0, 750], [0, -750]]) {
    const source = make("ACVoltageElm", 0, 0, 96, 0) as VoltageElm;
    source.voltage = 100;
    const resistor = make("ResistorElm", 96, 0, 192, 0) as ResistorElm;
    resistor.resistance = 1;
    const load = make("ControlledImpedanceElm", 192, 0, 0, 0) as ControlledImpedanceElm;
    load.setEditChoice(0, 1); load.setEditValue(1, p); load.setEditValue(2, q);
    const engine = new SimulationManager();
    engine.analysisMode = "phasor";
    engine.analyzeCircuit([source, resistor, load, make("GroundElm", 0, 0, 0, 32)]);
    engine.solvePhasor();
    assert.equal(engine.stopMessage, null);
    assert.equal(engine.powerFlowConverged, true);
    const b = 10000 - 2 * p;
    const expectedVoltage = Math.sqrt((b + Math.sqrt(b * b - 4 * (p * p + q * q))) / 2);
    near(load.getVoltageDiffPhasor().abs(), expectedVoltage, 1e-7);
    const power = load.getVoltageDiffPhasor().mul(load.currentPhasor.conj());
    near(power.re, p, 1e-7); near(power.im, q, 1e-7);
  }
});

test("changing display settings never changes serialized parameters or electrical results", () => {
  const load = make("ControlledImpedanceElm") as ControlledImpedanceElm;
  load.powerFactor = 0.812345678912345;
  const engine = solve(load);
  const original = Serializer.dump(engine.elmList);
  const volts = load.voltsPhasor.map((v) => [v.re, v.im]);
  const current = [load.currentPhasor.re, load.currentPhasor.im];
  for (const decimals of [0, 4, 12]) {
    setDisplaySettings({ engineeringPrefixes: decimals === 4, decimalPlaces: decimals }, false);
    load.getInfoPhasor();
    assert.equal(Serializer.dump(engine.elmList), original);
    assert.deepEqual(load.voltsPhasor.map((v) => [v.re, v.im]), volts);
    engine.solvePhasor();
    assert.deepEqual([load.currentPhasor.re, load.currentPhasor.im], current);
  }
});

test("clipboard snapshots parameters and remaps internal/external control links", () => {
  const resistor = make("ResistorElm") as ResistorElm;
  resistor.resistance = 1234.5678912345;
  const source = make("CCVSElm", 128, 0, 224, 0) as ControlledSourceElm;
  source.controlTarget = resistor;
  const circuit = [resistor, source];
  const clipboard = new ElementClipboard();
  const before = Serializer.dump(circuit);
  clipboard.copy(circuit);
  assert.equal(Serializer.dump(circuit), before);
  resistor.resistance = 999;
  const copies = clipboard.createCopies(circuit);
  assert.equal((copies[0] as ResistorElm).resistance, 1234.5678912345);
  assert.equal((copies[1] as ControlledSourceElm).controlTarget, copies[0]);
  assert.notEqual(copies[0], resistor);
  copies.forEach((el) => el.bindMeasurement([...circuit, ...copies]));
  assert.equal((copies[1] as ControlledSourceElm).controlTarget, copies[0]);
  clipboard.copy([source]);
  assert.equal((clipboard.createCopies(circuit)[0] as ControlledSourceElm).controlTarget, resistor);
  assert.equal((clipboard.createCopies([source])[0] as ControlledSourceElm).controlTarget, null);
  assert.notEqual(clipboard.createCopies(circuit)[0], clipboard.createCopies(circuit)[0]);
});

test("clipboard retains geometry, orientation and probe positioning for all registered elements", () => {
  for (const definition of ElementRegistry.list()) {
    const el = make(definition.name, 32, 48, 160, 144);
    el.rotate(1, 96, 96, (v) => Math.round(v / 16) * 16);
    const clipboard = new ElementClipboard();
    clipboard.copy([el]);
    const [copy] = clipboard.createCopies([el]);
    assert.equal(copy.dump(), el.dump(), definition.name);
    copy.move(256, 128);
    for (let post = 0; post < el.getPostCount(); post++) {
      assert.equal(copy.getPost(post).x, el.getPost(post).x + 256, definition.name);
      assert.equal(copy.getPost(post).y, el.getPost(post).y + 128, definition.name);
    }
  }
});

test("copied current probes bind to the copied terminal after placement", () => {
  setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
  const resistor = make("ResistorElm") as ResistorElm;
  const probe = make("CurrentProbeElm", 0, 0, 16, -16);
  const wire = make("WireElm", 96, 0, 192, 0);
  const clipboard = new ElementClipboard();
  clipboard.copy([resistor, probe, wire]);
  const copies = clipboard.createCopies([resistor, probe, wire]);
  copies.forEach((el) => el.move(320, 160));
  copies[0].current = 2;
  copies[1].bindMeasurement([resistor, probe, wire, ...copies]);
  assert.ok(copies[1].getInfo().some((line) => line.includes("2.0000 A")));
  assert.equal(copies[0].getPost(1).x, copies[2].getPost(0).x);
  assert.equal(copies[0].getPost(1).y, copies[2].getPost(0).y);
});

test("paste preview stays outside simulation, cancellation is inert and confirmation is undoable", () => {
  const resistor = make("ResistorElm");
  resistor.selected = true;
  const sim: any = {
    elmList: [resistor], gridSize: 16, scale: 2, originX: 32, originY: 64,
    canvas: { getBoundingClientRect: () => ({ width: 800, height: 600 }), setPointerCapture() {}, hasPointerCapture: () => false },
    snap: (v: number) => Math.round(v / 16) * 16,
    toWorldX(v: number) { return (v - this.originX) / this.scale; },
    toWorldY(v: number) { return (v - this.originY) / this.scale; },
    clearSelection() { this.elmList.forEach((el: SimElement) => el.selected = false); },
    needAnalyze() { this.analyzeFlag = true; },
    setMouseMode(mode: string) { this.mouse.cancelPaste(); this.mouse.cancelPending(); this.mouseMode = mode; },
  };
  sim.mouse = new MouseManager(sim);
  sim.commands = new CommandManager(sim);
  sim.commands.perform("copy");
  const original = Serializer.dump(sim.elmList);
  sim.commands.perform("paste");
  assert.equal(sim.elmList.length, 1);
  assert.equal(sim.mouse.pastePreview.length, 1);
  assert.equal(sim.mouse.pastePreview[0].x, 192);
  assert.equal(sim.mouse.pastePreview[0].y, 112);
  sim.mouse.cancelPaste();
  assert.equal(Serializer.dump(sim.elmList), original);
  sim.commands.perform("paste");
  sim.mouse.commitPaste();
  assert.equal(sim.elmList.length, 2);
  assert.equal(resistor.selected, false);
  assert.equal(sim.elmList[1].selected, true);
  sim.commands.perform("undo");
  assert.equal(Serializer.dump(sim.elmList), original);
});

const sectionParams: SeriesRLParameters = {
  resistancePerUnit: 0.441, reactancePerUnit: 0.3213, referenceFrequency: 60,
  base: "1000 ft", length: 380, lengthUnit: "ft",
};

test("series R-L calculates all length units without display rounding", () => {
  const factors = { m: 1, km: 1000, ft: 0.3048, "1000 ft": 304.8 };
  for (const base of SERIES_RL_BASES) {
    for (const lengthUnit of LENGTH_UNITS) {
      const totals = calculateSeriesRL({ ...sectionParams, base, lengthUnit });
      near(totals.resistance, 0.441 * 380 * factors[lengthUnit] / factors[base]);
      near(totals.reactance, 0.3213 * 380 * factors[lengthUnit] / factors[base]);
      near(totals.inductance, totals.reactance / (2 * Math.PI * 60));
    }
  }
  const params = { ...sectionParams, reactancePerUnit: parseUnit("321.3m"), length: parseUnit("3.8e2") };
  const expected = calculateSeriesRL(params);
  near(expected.resistance, 0.16758);
  near(expected.reactance, 0.122094);
  near(expected.inductance, 0.122094 / (2 * Math.PI * 60));
  setDisplaySettings({ decimalPlaces: 0, engineeringPrefixes: false }, false);
  assert.deepEqual(calculateSeriesRL(params), expected);
  setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
});

test("series R-L rejects invalid inputs, units and unrepresentable totals", () => {
  for (const key of ["resistancePerUnit", "reactancePerUnit", "referenceFrequency", "length"]) {
    for (const value of [0, -1, NaN, Infinity, -Infinity, parseUnit("")]) {
      assert.throws(() => calculateSeriesRL({ ...sectionParams, [key]: value }));
    }
  }
  for (const patch of [
    { base: "bad" }, { base: "toString" }, { lengthUnit: "1000 ft" },
    { resistancePerUnit: 1e308, length: 1e308 },
    { reactancePerUnit: 1e-300, length: 1e-300 },
    { referenceFrequency: Number.MIN_VALUE },
    { reactancePerUnit: 1e-300, referenceFrequency: 1e300 },
  ]) assert.throws(() => calculateSeriesRL({ ...sectionParams, ...patch } as SeriesRLParameters));
});

test("series R-L uses ordinary independent components, shared posts and existing serialization", () => {
  const snap = (v: number) => Math.round(v / 16) * 16;
  const [r, l] = createSeriesRL(sectionParams, snap);
  assert.ok(r instanceof ResistorElm);
  assert.ok(l instanceof InductorElm);
  near(r.resistance, 0.16758);
  near(l.inductance, 0.122094 / (2 * Math.PI * 60));
  assert.deepEqual(r.getPost(1), l.getPost(0));
  assert.equal(r.x2, 128);
  assert.equal(l.x2, 256);
  const other = createSeriesRL({ ...sectionParams, length: 760 }, snap);
  assert.notEqual(other[0], r);
  assert.notEqual(other[1], l);
  assert.equal(other[1].x2, l.x2);
  near(other[0].resistance, r.resistance * 2);
  const dumped = Serializer.dump([r, l]);
  assert.equal(Serializer.dump(Serializer.load(dumped)), dumped);
  const source = make("ACVoltageElm", 256, 0, 0, 0) as VoltageElm;
  source.voltage = 100;
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analysisFrequency = 60;
  engine.analyzeCircuit([source, r, l, make("GroundElm", 256, 0, 256, 32)]);
  engine.solvePhasor();
  assert.equal(engine.stopMessage, null);
  assert.equal(r.nodes[1], l.nodes[0]);
  const expected = new Complex(100).div(new Complex(r.resistance, 2 * Math.PI * 60 * l.inductance));
  near(r.currentPhasor.re, expected.re);
  near(r.currentPhasor.im, expected.im);
  const manualR = make("ResistorElm", 0, 0, 128, 0) as ResistorElm;
  const manualL = make("InductorElm", 128, 0, 256, 0) as InductorElm;
  manualR.resistance = r.resistance;
  manualL.inductance = l.inductance;
  engine.analyzeCircuit([source, manualR, manualL, make("GroundElm", 256, 0, 256, 32)]);
  engine.solvePhasor();
  near(manualR.currentPhasor.re, r.currentPhasor.re);
  near(manualL.currentPhasor.im, l.currentPhasor.im);
});

test("series R-L session memory, preview and undo preserve circuit and clipboard", () => {
  const resistor = make("ResistorElm");
  resistor.selected = true;
  const sim: any = {
    elmList: [resistor],
    canvas: { getBoundingClientRect: () => ({ width: 800, height: 600, left: 0, top: 0 }) },
    snap: (v: number) => Math.round(v / 16) * 16,
    toWorldX: (v: number) => v / 2,
    toWorldY: (v: number) => v / 2,
    clearSelection() { this.elmList.forEach((el: SimElement) => el.selected = false); },
    needAnalyze() {},
    setMouseMode(mode: string) { this.mouse.cancelPaste(); this.mouse.cancelPending(); this.mouseMode = mode; },
  };
  sim.mouse = new MouseManager(sim);
  sim.commands = new CommandManager(sim);
  const originalOpen = SeriesRLDialog.open;
  let remembered: any;
  let create!: (params: SeriesRLParameters) => void;
  SeriesRLDialog.open = (settings, callback) => { remembered = settings; create = callback; };
  try {
    const original = Serializer.dump(sim.elmList);
    sim.commands.perform("copy");
    sim.commands.perform("create:series-rl");
    assert.equal(remembered, null);
    create(sectionParams);
    assert.equal(sim.mouse.pastePreview.length, 2);
    assert.equal(Serializer.dump(sim.elmList), original);
    assert.equal(sim.commands.undoStack.length, 0);
    sim.mouse.cancelPaste();
    sim.commands.perform("create:series-rl");
    assert.deepEqual(remembered, { resistancePerUnit: 0.441, reactancePerUnit: 0.3213,
      referenceFrequency: 60, base: "1000 ft", lengthUnit: "ft" });
    assert.throws(() => create({ ...sectionParams, length: -1 }));
    // Reopening without submitting models Cancel: saved settings stay unchanged.
    sim.commands.perform("create:series-rl");
    assert.equal(remembered.resistancePerUnit, 0.441);
    create({ ...sectionParams, length: 760 });
    assert.equal(sim.mouse.pastePreview[0].x, 208);
    assert.equal(sim.mouse.pastePreview[0].y, 144);
    sim.mouse.commitPaste();
    assert.equal(sim.elmList.length, 3);
    assert.equal(sim.commands.undoStack.length, 1);
    assert.equal(sim.elmList[0].selected, false);
    assert.equal(sim.elmList[1].selected, true);
    assert.equal(sim.elmList[2].selected, true);
    sim.commands.perform("undo");
    assert.equal(Serializer.dump(sim.elmList), original);
    sim.commands.perform("paste");
    assert.equal(sim.mouse.pastePreview.length, 1);
    assert.equal(sim.mouse.pastePreview[0].resistance, 1000);
    sim.mouse.cancelPaste();
    sim.commands.perform("create:series-rl");
    assert.equal(remembered.reactancePerUnit, 0.3213);
    assert.equal(remembered.referenceFrequency, 60);
    new CommandManager(sim).perform("create:series-rl");
    assert.equal(remembered, null);
  } finally {
    SeriesRLDialog.open = originalOpen;
  }
});

test("catalog reactance converts using its own frequency, independent of simulation frequency", () => {
  const params = { ...sectionParams, base: "km" as const, lengthUnit: "m" as const,
    length: 1000, reactancePerUnit: 4.87 };
  const at60 = calculateSeriesRL(params);
  near(at60.resistance, 0.441);
  near(at60.reactance, 4.87);
  near(at60.inductance, 4.87 / (2 * Math.PI * 60));
  const at50 = calculateSeriesRL({ ...params, referenceFrequency: 50 });
  near(at50.resistance, at60.resistance);
  near(at50.reactance, at60.reactance);
  near(at50.inductance, at60.inductance * 60 / 50);
  const [r, l] = createSeriesRL(params, v => Math.round(v / 16) * 16);
  const source = make("ACVoltageElm", 256, 0, 0, 0) as VoltageElm;
  source.voltage = 100;
  const elements = [source, r, l, make("GroundElm", 256, 0, 256, 32)];
  const original = Serializer.dump(elements);
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  for (const f of [50, 60, 100]) {
    engine.analysisFrequency = f;
    engine.analyzeCircuit(elements);
    engine.solvePhasor();
    assert.equal(engine.stopMessage, null);
    near(l.inductance, at60.inductance);
    const z = l.getVoltageDiffPhasor().div(l.currentPhasor);
    near(z.im, 4.87 * f / 60);
    assert.equal(Serializer.dump(elements), original);
  }
});

test("source input impedance matches resistive, inductive and capacitive networks", () => {
  for (const type of ["WireElm", "InductorElm", "CapacitorElm"]) {
    const source = make("ACVoltageElm", 256, 0, 0, 0) as VoltageElm;
    source.voltage = 100;
    source.phaseShift = 0.73;
    const resistor = make("ResistorElm", 0, 0, 128, 0) as ResistorElm;
    resistor.resistance = 10;
    const reactive: any = make(type, 128, 0, 256, 0);
    if (type === "InductorElm") reactive.inductance = 5 / (2 * Math.PI * 60);
    if (type === "CapacitorElm") reactive.capacitance = 1 / (5 * 2 * Math.PI * 60);
    const engine = new SimulationManager();
    engine.analysisMode = "phasor";
    engine.analyzeCircuit([source, resistor, reactive, make("GroundElm", 256, 0, 256, 32)]);
    engine.solvePhasor();
    assert.equal(engine.stopMessage, null);
    const z = source.getInputImpedancePhasor()!;
    near(z.re, 10, 1e-7);
    near(z.im, type === "WireElm" ? 0 : type === "InductorElm" ? 5 : -5, 1e-7);
  }
});

test("source input impedance tracks PQ operating voltage without mutating results or parameters", () => {
  for (const sign of [1, -1]) {
    const source = make("ACVoltageElm", 96, 0, 0, 0) as VoltageElm;
    const load = make("ControlledImpedanceElm", 0, 0, 96, 0) as ControlledImpedanceElm;
    load.powerFactor = 0.8;
    load.lagging = sign > 0;
    const elements = [source, load, make("GroundElm", 96, 0, 96, 32)];
    const engine = new SimulationManager();
    engine.analysisMode = "phasor";
    for (const voltage of [100, 200]) {
      source.voltage = voltage;
      engine.analyzeCircuit(elements);
      engine.solvePhasor();
      assert.ok(load.hasValidPhasorOperatingPoint);
      const dump = Serializer.dump(elements);
      const solved = JSON.stringify(elements.map(e => [e.voltsPhasor, e.currentPhasor]));
      const z = source.getInputImpedancePhasor()!;
      near(z.re, 6.4 * (voltage / 100) ** 2, 1e-7);
      near(z.im, sign * 4.8 * (voltage / 100) ** 2, 1e-7);
      setDisplaySettings({ engineeringPrefixes: false, decimalPlaces: 0 }, false);
      formatRectangular(z, "\u03a9");
      assert.deepEqual(source.getInputImpedancePhasor(), z);
      assert.equal(Serializer.dump(elements), dump);
      assert.equal(JSON.stringify(elements.map(e => [e.voltsPhasor, e.currentPhasor])), solved);
    }
  }
  setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
});

test("source input impedance handles zero, non-finite and extreme currents without arbitrary cutoffs", () => {
  const source = make("ACVoltageElm") as VoltageElm;
  source.voltsPhasor = [Complex.ZERO, new Complex(100)];
  source.currentPhasor = Complex.ZERO;
  assert.equal(source.getInputImpedancePhasor(), null);
  for (const current of [new Complex(NaN), new Complex(Infinity), new Complex(0, Infinity)]) {
    source.currentPhasor = current;
    assert.equal(source.getInputImpedancePhasor(), null);
  }
  for (const current of [1e-200, 1e200]) {
    source.currentPhasor = new Complex(current);
    const z = source.getInputImpedancePhasor()!;
    assert.ok(Number.isFinite(z.re));
    near(z.re / (100 / current), 1);
    assert.equal(z.im, 0);
  }
  source.currentPhasor = new Complex(-10);
  assert.equal(source.getInputImpedancePhasor()!.re, -10);
  source.voltsPhasor[1] = new Complex(NaN);
  assert.equal(source.getInputImpedancePhasor(), null);
  assert.equal((make("DCVoltageElm") as VoltageElm).getInputImpedancePhasor(), null);
});

test("rectangular impedance formatting keeps signs and suppresses rounded negative zero", () => {
  setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
  assert.equal(formatRectangular(new Complex(6400, -4800), "\u03a9"), "6.4000 k\u03a9 - j4.8000 k\u03a9");
  setDisplaySettings({ engineeringPrefixes: false }, false);
  assert.equal(formatRectangular(new Complex(-6.4, 4.8), "\u03a9"), "-6.4000 \u03a9 + j4.8000 \u03a9");
  assert.equal(formatRectangular(new Complex(-1e-8, -1e-8), "\u03a9"), "0.0000 \u03a9 + j0.0000 \u03a9");
  setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
});

test("source panel rejects pending/failed/limited solves and recovers without stale PQ flags", () => {
  const elements = Serializer.load(powerNetwork);
  const source = elements[0] as VoltageElm;
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  const context: any = { sim: engine, elmList: elements, analyzeFlag: false };
  const ui: any = new UIManager(context);
  const lines = (): string[] => ui.sourceImpedanceInfo(source);
  const invalid = ["Zin = unavailable (invalid operating point)"];
  const solveNetwork = () => { engine.analyzeCircuit(context.elmList); engine.solvePhasor(); };
  solveNetwork();
  assert.equal(lines().length, 2);
  context.analyzeFlag = true;
  assert.deepEqual(lines(), invalid);
  context.analyzeFlag = false;
  engine.phasorDirty = true;
  assert.deepEqual(lines(), invalid);
  engine.phasorDirty = false;
  engine.stopMessage = "test failure";
  assert.deepEqual(lines(), invalid);
  engine.stopMessage = null;
  engine.powerFlowConverged = false;
  assert.deepEqual(lines(), invalid);
  // A real disconnected load network must not yield a normal Zin reading.
  elements[20].setPosition(384, 192, 480, 192);
  solveNetwork();
  assert.equal(engine.powerFlowConverged, true); // of what is left connected
  assert.deepEqual(lines(), ["Zin = unavailable (a constant-power load is not supplied)"]);
  assert.match(ui.circuitNotices.call({ sim: { ...context, sim: engine } }), /3 loads not supplied/);
  elements[20].setPosition(384, 192, 464, 192);
  solveNetwork();
  assert.equal(lines().length, 2);
  // Numerical convergence at the admittance limit is not a valid PQ solution.
  (elements[2] as ResistorElm).resistance = 6.25;
  (elements[3] as InductorElm).inductance = 0.06459038107146087;
  solveNetwork();
  assert.ok(elements.some(e => e instanceof ControlledImpedanceElm && !e.hasValidPhasorOperatingPoint));
  assert.deepEqual(lines(), invalid);
  (elements[2] as ResistorElm).resistance = 0.1676;
  (elements[3] as InductorElm).inductance = 0.00032388030919200704;
  solveNetwork();
  assert.equal(lines().length, 2);
  context.elmList = elements.filter(e => !(e instanceof ControlledImpedanceElm));
  engine.powerFlowConverged = false;
  solveNetwork();
  assert.equal(lines().length, 2);
  source.currentPhasor = Complex.ZERO;
  assert.deepEqual(lines(), ["Zin = undefined (zero current)"]);
  source.currentPhasor = new Complex(NaN);
  assert.deepEqual(lines(), ["Zin = unavailable (non-finite result)"]);
  engine.analysisMode = "transient";
  assert.deepEqual(lines(), []);
  engine.analysisMode = "phasor";
  assert.deepEqual(ui.sourceImpedanceInfo(make("DCVoltageElm")), []);
});
