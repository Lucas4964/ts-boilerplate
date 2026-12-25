import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import type { SimElement } from "../src/elements/SimElement";
import { SimulationManager } from "../src/core/SimulationManager";
import { Serializer } from "../src/io/Serializer";
import { buildReport, reportCSV, setReportRole } from "../src/util/report";
import powerNetwork from "./fixtures/power-network.txt";

type AnyElm = SimElement & Record<string, any>;
function make(type: string, x: number, y: number, x2: number, y2: number, fields: object = {}): AnyElm {
  const el = ElementRegistry.createByName(type, x, y)! as AnyElm;
  Object.assign(el, fields);
  el.setPosition(x, y, x2, y2);
  return el;
}
const ground = (x: number, y: number): AnyElm => make("GroundElm", x, y, x, y + 32);
const near = (actual: number, expected: number, relative: number, label = ""): void =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected) + 1e-12, `${label} ${actual} != ${expected}`);
function solve(elements: SimElement[]): SimElement[] {
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analyzeCircuit(elements);
  engine.solvePhasor();
  assert.equal(engine.stopMessage, null);
  return elements;
}

test("power network: balance closes, losses are R·I², and section drops add up to the bus drop", () => {
  const elements = solve(Serializer.load(powerNetwork)) as AnyElm[];
  const text = Serializer.dump(elements), report = buildReport(elements, 60);
  assert.equal(Serializer.dump(elements), text);
  assert.ok(report.valid); assert.ok(report.imbalance < 1e-8, String(report.imbalance));
  assert.deepEqual(report.levels, [2600]);
  assert.deepEqual(report.loads.map((l) => l.id), ["LOAD1", "LOAD2", "LOAD3", "LOAD4"]);
  near(report.consumed.re, 2 * 21678.3 + 2 * 27097.9, 1e-8);
  const copper = elements.filter((el) => el.getType() === "ResistorElm").reduce((p, el) => p + el.resistance * el.getCurrentPhasor().abs() ** 2, 0);
  near(report.losses.re, copper, 1e-8); near(report.generated.re, report.consumed.re + copper, 1e-8);
  // R and L of each line are one section; the point between them is not a bus.
  assert.equal(report.sections.length, 8); assert.equal(report.buses.length, 9);
  assert.equal(report.sections[0].id, "R1 + L1");
  const drop = new Map(report.buses.map((b) => [b.id, b.drop!]));
  for (const bus of report.buses) near(bus.drop!, (1 - bus.voltage.abs() / 2600) * 100, 1e-6, bus.id);
  const reached = new Map([[report.sections[0].from, 0]]); // walk from the source, adding section drops
  near(drop.get(report.sections[0].from)!, 0, 0);
  for (let pass = 0; pass < 8; pass++) for (const s of report.sections) if (reached.has(s.from)) reached.set(s.to, reached.get(s.from)! + s.drop!);
  assert.equal(reached.size, 9);
  for (const [id, sum] of reached) near(sum, drop.get(id)!, 1e-6, id);
  assert.ok(report.loads.every((l) => l.drop! > 0 && l.drop! < 10));

  // A nominal voltage different from the source's changes only the reference.
  const nominal = buildReport(elements, 60, new Map([[2600, 2400]]));
  near(nominal.buses[0].drop!, (1 - nominal.buses[0].voltage.abs() / 2400) * 100, 1e-6);
});

test("three-phase transformer: references cross it, drops use each side's own voltage, loading is shown", () => {
  const block = make("ThreePhaseTransformerElm", 320, 0, 480, 192, { vectorGroupIndex: 2, byNameplate: true,
    nameplate: { power: 75e3, primaryVoltage: 13800, secondaryVoltage: 380, impedance: 3.5, xr: 1.5, noLoadCurrent: 1, frequency: 60 } });
  const elements = [block], s = [3, 4, 5].map((i) => block.getPost(i));
  for (let i = 0; i < 3; i++) {
    const p = block.getPost(i);
    elements.push(make("ACVoltageElm", 0, p.y, 320, p.y, { voltage: 13800 / Math.sqrt(3), phaseShift: -i * 2 * Math.PI / 3 }), ground(0, p.y),
      make("ResistorElm", s[i].x, s[i].y, 800, s[i].y, { resistance: 0.05 }),
      make("ControlledImpedanceElm", 800, s[i].y, 960, s[i].y, { power: 20000, powerFactor: 0.8 }), ground(960, s[i].y));
  }
  elements.push(make("ResistorElm", 800, s[0].y, 800, s[1].y, { resistance: 50 })); // a load between phases
  const report = buildReport(solve(elements), 60);
  assert.ok(report.imbalance < 1e-8, String(report.imbalance));
  assert.deepEqual(report.levels.map(Math.round), [7967, 380, 219]);
  // A nominal voltage is used exactly as typed, although the level is a rounded no-load voltage.
  assert.equal(buildReport(elements, 60, new Map([[report.levels[2], 220]])).buses.filter((b) => b.reference === 220).length, 6);
  const t = report.sections.find((r) => r.id === "T1")!;
  assert.equal(t.from.split(", ").length, 3);
  // 75 kVA of load plus the resistor: about Z% of drop, weighted by the power factor.
  assert.ok(t.drop! > 3 && t.drop! < 4.2, String(t.drop)); assert.ok(t.loading! > 1 && t.loading! < 1.2);
  const between = report.loads.find((l) => l.id === "R4")!;
  near(between.reference!, 380, 1e-3); near(between.power.re, between.voltage ** 2 / 50, 1e-9);
  near(between.drop!, (1 - between.voltage / between.reference!) * 100, 1e-9);
});

test("resistors act as line or load by their voltage; the user's choice is kept in the file", () => {
  const elements = [make("ACVoltageElm", 0, 96, 0, 0, { voltage: 220 }), ground(0, 96),
    make("ResistorElm", 0, 0, 96, 0, { resistance: 0.3 }), make("InductorElm", 96, 0, 192, 0, { inductance: 0.0002 }),
    make("ResistorElm", 192, 0, 192, 96, { resistance: 8 }), make("InductorElm", 192, 96, 192, 192, { inductance: 0.016 }), ground(192, 192)];
  let report = buildReport(solve(elements), 60);
  assert.deepEqual(report.sections.map((r) => r.id), ["R1 + L1"]); assert.deepEqual(report.loads.map((r) => r.id), ["R2 + L2"]);
  assert.equal(report.buses.length, 2);
  near(report.loads[0].drop!, report.sections[0].drop!, 1e-9);
  near(report.losses.re, 0.3 * report.sections[0].current ** 2, 1e-9);
  setReportRole(report.sections[0].elements, "load");
  const reloaded = solve(Serializer.load(Serializer.dump(elements)));
  report = buildReport(reloaded, 60);
  assert.equal(report.sections.length, 0); assert.ok(report.imbalance < 1e-9);
});

test("two-wire circuit: the load's own voltage counts, not the voltage to ground", () => {
  const report = buildReport(solve([make("ACVoltageElm", 0, 96, 0, 0, { voltage: 127 }), ground(0, 96),
    make("ResistorElm", 0, 0, 160, 0, { resistance: 0.1 }), make("ResistorElm", 0, 96, 160, 96, { resistance: 0.1 }),
    make("ControlledImpedanceElm", 160, 0, 160, 96, { power: 1270 })]), 60);
  const [load] = report.loads;
  near(load.reference!, 127, 1e-9); near(load.voltage, (127 + Math.sqrt(127 ** 2 - 4 * 0.2 * 1270)) / 2, 1e-7);
  near(load.drop!, (1 - load.voltage / 127) * 100, 1e-9);
  assert.equal(report.buses.find((b) => b.voltage.abs() < 2)!.drop, null); // the neutral has no reference
});

test("loads fed through mutual coupling and empty or invalid circuits do not break the report", () => {
  const meter = make("AmmeterElm", 96, 0, 192, 0), mutual = make("CCVSElm", 288, 0, 192, 0, { gain: 0 });
  mutual.setEditValue(1, 0.1); mutual.controlTarget = meter;
  const report = buildReport(solve([make("ACVoltageElm", 96, 96, 96, 0, { voltage: 220 }), ground(96, 96), meter, mutual,
    make("ResistorElm", 288, 0, 288, 96, { resistance: 10 }), ground(288, 96)]), 60);
  assert.ok(report.imbalance < 1e-9); assert.ok(Math.abs(report.controlled.im) > 1);
  const empty = buildReport([], 60);
  assert.equal(empty.imbalance, 0); assert.equal(empty.buses.length, 0);
  const collapsed = buildReport(solve([make("ACVoltageElm", 0, 96, 0, 0, { voltage: 10 }), ground(0, 96),
    make("ResistorElm", 0, 0, 96, 0, { resistance: 10 }), make("ControlledImpedanceElm", 96, 0, 96, 96, { power: 1e6 }), ground(96, 96)]), 60);
  assert.equal(collapsed.valid, false);
});

test("CSV opens in Excel with decimal commas and one table per block", () => {
  const csv = reportCSV(buildReport(solve(Serializer.load(powerNetwork)), 60));
  assert.ok(csv.startsWith("\uFEFFSUMMARY;P (W);"));
  assert.match(csv, /\r\nLOAD1;N\d;\d+,\d+;2600;\d+,\d+;/);
  assert.doesNotMatch(csv, /\d\.\d/);
  for (const block of ["SOURCES", "BUSES", "SECTIONS", "LOADS"]) assert.ok(csv.includes("\r\n" + block + ";"));
});
