import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import { ControlledImpedanceElm } from "../src/elements/ControlledImpedanceElm";
import { ControlledSourceElm } from "../src/elements/ControlledSourceElm";
import { CurrentProbeElm } from "../src/elements/CurrentProbeElm";
import { VoltageElm } from "../src/elements/VoltageElm";
import { ResistorElm } from "../src/elements/ResistorElm";
import { InductorElm } from "../src/elements/InductorElm";
import { CapacitorElm } from "../src/elements/CapacitorElm";
import { SimElement } from "../src/elements/SimElement";
import { SimulationManager } from "../src/core/SimulationManager";
import { Complex } from "../src/core/Complex";
import { Serializer } from "../src/io/Serializer";
import { ElementClipboard } from "../src/io/ElementClipboard";
import { readStudySession, saveStudySession, deliverStudy, studySessionKey } from "../src/io/StudySession";
import { createImpedanceStudy, equivalentParts, findSeriesMidpoint, assertEquivalent } from "../src/util/impedanceStudy";
import { setDisplaySettings } from "../src/util/format";
import { CommandManager } from "../src/ui/CommandManager";
import network from "./fixtures/power-network.txt";

function make(type: string, x = 0, y = 0, x2 = 96, y2 = 0): SimElement {
  const el = ElementRegistry.createByName(type, x, y)!;
  el.setPosition(x, y, x2, y2);
  return el;
}
function near(a: number, b: number, tol = 1e-7): void {
  assert.ok(Math.abs(a - b) <= tol * Math.max(1, Math.abs(b)), a + " != " + b);
}
function solve(elements: SimElement[], f = 60): SimulationManager {
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analysisFrequency = f;
  engine.analyzeCircuit(elements);
  engine.solvePhasor();
  assert.equal(engine.stopMessage, null);
  return engine;
}
function circuit(p = 1000, q = 750): SimElement[] {
  const source = make("ACVoltageElm", 0, 128, 0, 0) as VoltageElm;
  source.maxVoltage = 100;
  const load = make("ControlledImpedanceElm", 128, 0, 128, 128) as ControlledImpedanceElm;
  load.inputMode = "p-q";
  load.power = p;
  load.reactivePowerValue = q;
  return [source, make("WireElm", 0, 0, 128, 0), load,
    make("WireElm", 128, 128, 0, 128), make("GroundElm", 0, 128, 0, 160)];
}

test("captured loads become exact R-L/R-C, resistance, pure reactance or true open branches", () => {
  for (const [p, q, types] of [[1000, 750, ["ResistorElm", "InductorElm"]],
    [1000, -750, ["ResistorElm", "CapacitorElm"]], [1000, 0, ["ResistorElm"]],
    [0, 750, ["InductorElm"]], [0, -750, ["CapacitorElm"]], [0, 0, ["OpenCircuitElm"]]] as const) {
    const original = circuit(p, q);
    const study = createImpedanceStudy(original, 60);
    assert.deepEqual(study.elements.slice(2, 2 + types.length).map((el) => el.getType()), types);
    assert.equal(study.elements.some((el) => el instanceof ControlledImpedanceElm), false);
    const first = study.elements[2], last = study.elements[2 + types.length - 1];
    assert.deepEqual(first.getPost(0), original[2].getPost(0));
    assert.deepEqual(last.getPost(1), original[2].getPost(1));
    if (types.length === 2) {
      assert.deepEqual(first.getPost(1), last.getPost(0));
      near((first as ResistorElm).resistance, 6.4);
      if (q > 0) near((last as InductorElm).inductance, 4.8 / (2 * Math.PI * 60));
      else near((last as CapacitorElm).capacitance, 1 / (2 * Math.PI * 60 * 4.8));
    }
    if (p === 0 && q === 0) assert.equal(first.getCurrentPhasor().abs(), 0);
    const document = Serializer.dumpDocument(study.elements, { mode: "phasor", frequency: 60 });
    assert.equal(Serializer.dumpDocument(Serializer.loadDocument(document).elements, { mode: "phasor", frequency: 60 }), document);
  }
});

test("P/PF loads capture the actual stamped impedance without altering original results or parameters", () => {
  const original = circuit();
  const load = original[2] as ControlledImpedanceElm;
  load.inputMode = "p-pf";
  load.powerFactor = 0.8;
  const engine = solve(original);
  near(load.getEquivalentImpedance()!.re, 6.4);
  near(load.getEquivalentImpedance()!.im, 4.8);
  const state = Serializer.snapshot(original);
  const results = original.map((el) => [el.nodes.slice(), el.voltsPhasor.slice(), el.currentPhasor]);
  const clipboard = new ElementClipboard();
  clipboard.copy(original);
  const copied = Serializer.snapshot(clipboard.createCopies(original));
  for (const decimalPlaces of [0, 4, 12]) {
    setDisplaySettings({ decimalPlaces, engineeringPrefixes: false }, false);
    createImpedanceStudy(original, 60);
    assert.equal(Serializer.snapshot(original), state);
    assert.deepEqual(original.map((el) => [el.nodes.slice(), el.voltsPhasor.slice(), el.currentPhasor]), results);
    assert.equal(Serializer.snapshot(clipboard.createCopies(original)), copied);
    assert.equal(engine.phasorDirty, false);
  }
  engine.phasorDirty = true;
  load.power = 1500;
  const study = createImpedanceStudy(original, 60);
  near(study.elements[0].currentPhasor.re, 15, 1e-6);
  assert.equal(engine.phasorDirty, true);
});

test("network conversion meets tolerance, survives shorting and keeps physical L/C fixed as frequency or voltage changes", () => {
  const original = Serializer.load(network);
  const engine = solve(original);
  const study = createImpedanceStudy(original, 60);
  assertEquivalent(study.elements[0].getCurrentPhasor(), original[0].getCurrentPhasor(), "source");
  assert.equal(study.elements.filter((el) => el.getType() === "InductorElm").length, 12);
  const short = make("WireElm", 784, 336, 784, 432);
  const linear = solve([...study.elements, short]);
  assert.equal(linear.elmList.some((el) => el.powerControl() !== null), false);
  assert.ok(linear.elmList[0].getCurrentPhasor().abs() > 400);
  assert.equal(engine.powerFlowConverged, true);
  for (const q of [750, -750]) {
    const generated = createImpedanceStudy(circuit(1000, q), 60).elements;
    const physical = Serializer.snapshot(generated);
    solve(generated, 120);
    assert.equal(Serializer.snapshot(generated), physical);
    assert.ok(Math.abs(generated[0].currentPhasor.abs() - 12.5) > 1);
    solve(generated, 60);
    (generated[0] as VoltageElm).maxVoltage = 200;
    solve(generated, 60);
    near(generated[0].currentPhasor.abs(), 25, 1e-6);
  }
});

test("unsafe, collapsed, non-finite or overflowing studies fail without touching the source", () => {
  for (const f of [0, -1, NaN, Infinity, Number.MAX_VALUE]) assert.throws(() => createImpedanceStudy(circuit(), f));
  for (const z of [new Complex(0, 0), new Complex(-1, 1), new Complex(Infinity, 1), new Complex(1, Number.MIN_VALUE)]) {
    assert.throws(() => equivalentParts(z, 60));
  }
  assert.throws(() => equivalentParts(new Complex(0, -Number.MIN_VALUE), 60));
  const original = circuit();
  const supply = original[1];
  const resistor = make("ResistorElm", supply.x, supply.y, supply.x2, supply.y2) as ResistorElm;
  resistor.resistance = 100;
  original[1] = resistor;
  const text = Serializer.snapshot(original);
  assert.throws(() => createImpedanceStudy(original, 60), /converge|impedance/i);
  assert.equal(Serializer.snapshot(original), text);
  assert.throws(() => createImpedanceStudy([resistor], 60), /No constant/);
  const singular = circuit();
  singular.push(make("ACVoltageElm", 0, 128, 0, 0));
  assert.throws(() => createImpedanceStudy(singular, 60), /Solver/);
});

test("series midpoint searches grid-aligned free nodes for short/diagonal loads and rejects fully obstructed geometry", () => {
  for (const [x2, y2] of [[16, 0], [80, 80], [0, 96]]) {
    const load = make("ControlledImpedanceElm", 0, 0, x2, y2);
    const mid = findSeriesMidpoint(load, [load], [], 16);
    assert.equal(mid.x % 16, 0);
    assert.equal(mid.y % 16, 0);
    assert.ok(Math.hypot(mid.x, mid.y) >= 32);
    assert.ok(Math.hypot(mid.x - x2, mid.y - y2) >= 32);
    const wire = make("WireElm", mid.x - 16, mid.y, mid.x + 16, mid.y);
    assert.notDeepEqual(findSeriesMidpoint(load, [load, wire], [], 16), mid);
    assert.notDeepEqual(findSeriesMidpoint(load, [load], [mid], 16), mid);
  }
  const load = make("ControlledImpedanceElm", 0, 0, 96, 0);
  const obstacles = Array.from({ length: 65 }, (_, n) => make("GroundElm", 48, (n - 32) * 16, 48, (n - 32) * 16 + 16));
  assert.throws(() => findSeriesMidpoint(load, [load, ...obstacles], [], 16), /No safe/);
});

test("voltage controls on split loads use a shared differential probe and preserved controls stay bound", () => {
  const original = circuit();
  const vcvs = make("VCVSElm", 256, 128, 256, 0) as ControlledSourceElm;
  vcvs.controlTarget = original[2];
  const vccs = make("VCCSElm", 384, 128, 384, 0) as ControlledSourceElm;
  vccs.controlTarget = original[2];
  vccs.gain = 0.01;
  const resistance = make("ResistorElm", 384, 0, 384, 128) as ResistorElm;
  resistance.resistance = 100;
  const currentSource = make("CCVSElm", 512, 128, 512, 0) as ControlledSourceElm;
  currentSource.controlTarget = resistance;
  original.push(vcvs, vccs, resistance, currentSource);
  const study = createImpedanceStudy(original, 60);
  const sources = study.elements.filter((el): el is ControlledSourceElm => el instanceof ControlledSourceElm);
  assert.equal(sources[0].controlTarget!.getType(), "DiffVoltageProbeElm");
  assert.equal(sources[0].controlTarget, sources[1].controlTarget);
  assert.notEqual(sources[2].controlTarget, resistance);
  assert.equal(sources[2].controlTarget!.getType(), "ResistorElm");
  const reloaded = Serializer.load(Serializer.dump(study.elements));
  solve(reloaded);
  const controls = reloaded.filter((el): el is ControlledSourceElm => el instanceof ControlledSourceElm);
  assert.equal(controls[0].controlTarget, controls[1].controlTarget);
  assert.equal(controls[2].controlTarget!.getType(), "ResistorElm");
});

test("current probes preserve both converted outer terminals, survive reload and unpin on move/paste/deletion", () => {
  for (const postIndex of [0, 1]) {
    const original = circuit();
    const load = original[2];
    const post = load.getPost(postIndex);
    const probe = make("CurrentProbeElm", post.x, post.y, post.x + 32, post.y - 32) as CurrentProbeElm;
    original.push(probe);
    const study = createImpedanceStudy(original, 60);
    const copy = study.elements.find((el): el is CurrentProbeElm => el instanceof CurrentProbeElm)!;
    assert.equal(copy.binding!.target.getType(), postIndex === 0 ? "ResistorElm" : "InductorElm");
    assert.equal(copy.binding!.postIndex, postIndex);
    const saved = Serializer.dump(study.elements);
    const loaded = Serializer.load(saved);
    solve(loaded);
    const restored = loaded.find((el): el is CurrentProbeElm => el instanceof CurrentProbeElm)!;
    assert.equal(restored.binding!.target.getType(), copy.binding!.target.getType());
    assert.deepEqual(restored.getPreferredAttributes(loaded), copy.getPreferredAttributes(study.elements));
    const clipboard = new ElementClipboard();
    clipboard.copy(study.elements);
    const pasted = clipboard.createCopies(study.elements);
    const pastedProbe = pasted.find((el): el is CurrentProbeElm => el instanceof CurrentProbeElm)!;
    assert.deepEqual(pastedProbe.getPreferredAttributes(pasted), []);
    restored.move(16, 0);
    assert.deepEqual(restored.getPreferredAttributes(loaded), []);
    copy.bindMeasurement(study.elements.filter((el) => el !== copy.binding!.target));
    assert.deepEqual(copy.getPreferredAttributes(study.elements), []);
  }
});

test("current-controlled sources retain load-current direction regardless of stamping order", () => {
  for (const type of ["CCVSElm", "CCCSElm"]) {
    for (const first of [false, true]) {
      const original = circuit();
      const load = original[2] as ControlledImpedanceElm;
      const source = make(type, 256, 128, 256, 0) as ControlledSourceElm;
      source.controlTarget = load;
      source.gain = type === "CCVSElm" ? 2 : 0.1;
      const resistor = make("ResistorElm", 256, 0, 256, 128) as ResistorElm;
      resistor.resistance = 100;
      original.push(resistor);
      if (first) original.unshift(source);
      else original.push(source);
      const engine = solve(original);
      assert.equal(source.acceptsTarget(load, engine), true);
      near(source.getVoltageDiffPhasor().re, type === "CCVSElm" ? 20 : 100, 1e-6);
      near(source.getVoltageDiffPhasor().im, type === "CCVSElm" ? -15 : -75, 1e-6);
      const study = createImpedanceStudy(original, 60);
      const convertedSource = study.elements.find((el): el is ControlledSourceElm => el.getType() === type)!;
      assert.equal(convertedSource.controlTarget!.getType(), "ResistorElm");
      assertEquivalent(convertedSource.getVoltageDiffPhasor(), source.getVoltageDiffPhasor(), type);
    }
  }
});

test("transformer terminal currents and pinned probes survive conversion, serialization and copying", () => {
  for (const type of ["TransformerElm", "IdealTransformerElm"]) {
    const transformer = make(type, 160, 0, 224, 128);
    const [p0, p1, p2, p3] = transformer.getPostCountPoints();
    const source = make("ACVoltageElm", p1.x, p1.y, p0.x, p0.y) as VoltageElm;
    source.maxVoltage = 100;
    const load = make("ControlledImpedanceElm", p2.x, p2.y, p3.x, p3.y) as ControlledImpedanceElm;
    load.power = 100;
    load.powerFactor = 0.8;
    const probe = make("CurrentProbeElm", p3.x, p3.y, p3.x + 48, p3.y + 48) as CurrentProbeElm;
    probe.setPreferredBinding(transformer, 3);
    const original = [source, transformer, load, probe,
      make("GroundElm", p1.x, p1.y, p1.x, p1.y + 32), make("GroundElm", p3.x, p3.y, p3.x, p3.y + 32)];
    const study = createImpedanceStudy(original, 60);
    const convertedProbe = study.elements.find((el): el is CurrentProbeElm => el instanceof CurrentProbeElm)!;
    assert.equal(convertedProbe.binding!.target.getType(), type);
    assert.equal(convertedProbe.binding!.postIndex, 3);
    const restored = Serializer.load(Serializer.dump(study.elements));
    solve(restored);
    const restoredProbe = restored.find((el): el is CurrentProbeElm => el instanceof CurrentProbeElm)!;
    assert.equal(restoredProbe.binding!.postIndex, 3);
    const clipboard = new ElementClipboard();
    clipboard.copy(study.elements);
    const copies = clipboard.createCopies(study.elements);
    copies.forEach((el) => el.move(512, 0));
    solve(copies);
    assert.equal(copies.find((el) => el.getType() === type)!.getPostCount(), 4);
  }
});

test("undo restores metadata while legacy documents retain the current analysis settings", () => {
  const sim: any = {
    elmList: circuit(), sim: new SimulationManager(),
    menus: { syncAnalysisSettings() {} }, mouse: { cancelPaste() {} },
    clearSelection() {}, needAnalyze() {},
  };
  sim.sim.setAnalysisMode("phasor");
  sim.sim.setAnalysisFrequency(50);
  const commands = new CommandManager(sim);
  commands.pushUndo();
  commands.restoreDocument(Serializer.loadDocument(Serializer.dumpDocument(circuit(), { mode: "transient", frequency: 120 })));
  assert.equal(sim.sim.analysisMode, "transient");
  assert.equal(sim.sim.analysisFrequency, 120);
  commands.perform("undo");
  assert.equal(sim.sim.analysisMode, "phasor");
  assert.equal(sim.sim.analysisFrequency, 50);
  commands.restoreDocument(Serializer.loadDocument(network));
  assert.equal(sim.sim.analysisMode, "phasor");
  assert.equal(sim.sim.analysisFrequency, 50);
});

test("three-phase transformer keeps all six terminal currents and probe associations", () => {
  const transformer = make("ThreePhaseTransformerElm", 256, 64, 384, 256);
  const original = [transformer];
  for (let n = 0; n < 3; n++) {
    const a = transformer.getPost(n), b = transformer.getPost(n + 3);
    const source = make("ACVoltageElm", a.x - 128, a.y, a.x, a.y) as VoltageElm;
    source.maxVoltage = 100;
    source.phaseShift = -n * 2 * Math.PI / 3;
    const load = make("ControlledImpedanceElm", b.x, b.y, b.x + 128, b.y) as ControlledImpedanceElm;
    load.power = 100 + n * 10;
    load.powerFactor = 0.8;
    const probe = make("CurrentProbeElm", b.x, b.y, b.x + 32, b.y - 32) as CurrentProbeElm;
    probe.setPreferredBinding(transformer, n + 3);
    original.push(source, load, probe, make("GroundElm", source.x, source.y, source.x, source.y + 32),
      make("GroundElm", load.x2, load.y2, load.x2, load.y2 + 32));
  }
  const study = createImpedanceStudy(original, 60);
  const restored = Serializer.load(Serializer.dump(study.elements));
  solve(restored);
  const copy = restored.find((el) => el.getType() === "ThreePhaseTransformerElm")!;
  for (let n = 0; n < 6; n++) assertEquivalent(copy.getPostCurrentPhasor(n), study.elements[0].getPostCurrentPhasor(n), "transformer " + n);
  assert.deepEqual(restored.filter((el): el is CurrentProbeElm => el instanceof CurrentProbeElm).map((el) => el.binding!.postIndex), [3, 4, 5]);
});

test("optional analysis metadata remains backwards compatible and rejects malformed headers", () => {
  assert.equal(Serializer.loadDocument(network).metadata, undefined);
  const text = Serializer.dumpDocument(circuit(), { mode: "phasor", frequency: 50 });
  const doc = Serializer.loadDocument(text);
  assert.deepEqual(doc.metadata, { mode: "phasor", frequency: 50 });
  assert.equal(Serializer.load(text).length, circuit().length);
  for (const metadata of [{ version: 2 }, { version: 1, mode: "bad", frequency: 60 },
    { version: 1, mode: "phasor", frequency: 0 }]) {
    assert.throws(() => Serializer.loadDocument("# circuit-metadata " + JSON.stringify(metadata) + "\n" + network));
  }
  assert.throws(() => Serializer.loadDocument(text + "\n" + text));
  assert.throws(() => assertEquivalent(new Complex(1.00001, 0), Complex.ONE, "test"));
  assertEquivalent(new Complex(0.0000009, 0), Complex.ZERO, "absolute floor");
});

test("study session transfer is child-only, detaches opener and handles unavailable storage/popups", () => {
  const data = { version: 1 as const, circuit: Serializer.dumpDocument(circuit(), { mode: "phasor" as const, frequency: 60 }),
    view: { scale: 0.75, originX: -100, originY: 50, gridSize: 16 } };
  const entries = new Map<string, string>();
  const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem: (key: string, value: string) => entries.set(key, value) };
  let destination = "", closed = false;
  const child: any = { sessionStorage: storage, opener: {}, location: { replace: (url: string) => { destination = url; } }, close: () => { closed = true; } };
  assert.equal(deliverStudy(child, data, "http://localhost:5176/path?x=1"), true);
  assert.equal(child.opener, null);
  assert.equal(closed, false);
  const hash = new URL(destination).hash;
  assert.deepEqual(readStudySession(hash, storage), data);
  assert.equal(entries.size, 1);
  saveStudySession(hash, storage, { ...data, view: { ...data.view, scale: 2 } });
  assert.equal(readStudySession(hash, storage)!.view.scale, 2);
  assert.equal(studySessionKey(""), null);
  assert.equal(readStudySession("", storage), null);
  assert.throws(() => readStudySession("#study=missing", storage));
  assert.throws(() => studySessionKey("#study=bad/key"));
  assert.equal(deliverStudy(null, data, "http://localhost/"), false);
  child.sessionStorage = { setItem: () => { throw new Error("Unavailable"); } };
  assert.equal(deliverStudy(child, data, "http://localhost/"), false);
  assert.equal(closed, true);
  storage.setItem("impedance-study:broken", JSON.stringify({ ...data, view: { ...data.view, scale: 0 } }));
  assert.throws(() => readStudySession("#study=broken", storage));
  storage.setItem("impedance-study:extra", JSON.stringify({ ...data, view: { ...data.view, sim: "unexpected" } }));
  assert.deepEqual(readStudySession("#study=extra", storage), data);
});
