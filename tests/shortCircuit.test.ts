import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import type { SimElement } from "../src/elements/SimElement";
import { SimulationManager } from "../src/core/SimulationManager";
import { Complex } from "../src/core/Complex";
import { Point } from "../src/geom/Point";
import { Serializer } from "../src/io/Serializer";
import { createImpedanceStudy } from "../src/util/impedanceStudy";
import { peakCurrent, shortCircuit } from "../src/util/shortCircuit";
import type { FaultOptions } from "../src/util/shortCircuit";
import powerNetwork from "./fixtures/power-network.txt";

// Every calculated fault is compared with a closed form and/or with the same short
// circuit really drawn in the circuit and read by an ammeter.

type AnyElm = SimElement & Record<string, any>;
function make(type: string, x: number, y: number, x2: number, y2: number, fields: object = {}): AnyElm {
  const el = ElementRegistry.createByName(type, x, y)! as AnyElm;
  Object.assign(el, fields);
  el.setPosition(x, y, x2, y2);
  return el;
}
const ground = (x: number, y: number): AnyElm => make("GroundElm", x, y, x, y + 32);
const near = (actual: number, expected: number, relative: number, label = ""): void =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected), `${label} ${actual} != ${expected}`);
const bolted: FaultOptions = { faultImpedance: Complex.ZERO, voltageFactor: 1, loads: "ignored" };
function solve(elements: SimElement[]): void {
  const engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analyzeCircuit(elements);
  engine.solvePhasor();
  assert.equal(engine.stopMessage, null);
}

test("feeder faults equal the sum of line impedances and a real short read by an ammeter", () => {
  const omega = 2 * Math.PI * 60;
  const elements = Serializer.load(powerNetwork);
  solve(elements);
  const text = Serializer.dump(elements), before = elements[0].getCurrentPhasor();
  const buses: [Point, number, number][] = [
    [new Point(384, 192), 0.1676, 0.00032388030919200704],
    [new Point(544, 192), 0.1676 + 0.2073, 0.00032388030919200704 + 0.0004005399401146033],
    [new Point(672, 192), 0.1676 + 0.2073 + 0.3308, 0.00032388030919200704 + 0.0004005399401146033 + 0.0006392723547524464],
  ];
  for (const [point, r, l] of buses) {
    const [fault] = shortCircuit(elements, 60, [point], bolted);
    const z = new Complex(r, omega * l);
    near(fault.voltage.abs(), 2600, 1e-7); assert.ok(fault.impedance!.sub(z).abs() < 1e-7 * z.abs());
    near(fault.current, 2600 / z.abs(), 1e-7); near(fault.power, 2600 * 2600 / z.abs(), 1e-7);
    near(fault.peak, fault.current * Math.SQRT2 * (1.02 + 0.98 * Math.exp(-3 * r / (omega * l))), 1e-7);

    // Loads frozen as impedances, compared with the shorted equivalent network
    const [loaded] = shortCircuit(elements, 60, [point], { ...bolted, loads: "impedance", faultImpedance: new Complex(0.05, 0) });
    const study = createImpedanceStudy(elements, 60, 16).elements;
    const zf = make("ResistorElm", point.x, point.y, point.x + 7, point.y - 333, { resistance: 0.05 });
    solve([...study, zf, ground(point.x + 7, point.y - 333)]);
    near(zf.getCurrentPhasor().abs(), loaded.current, 1e-6, "with loads");
  }
  assert.equal(Serializer.dump(elements), text);
  assert.equal(elements[0].getCurrentPhasor(), before); // results on screen are untouched
});

/** Source behind (rs + jxs) per phase, transformer, and lines of different lengths. */
function substation(group: number, isolated: boolean, extra: object = {}): { elements: AnyElm[]; points: Point[] } {
  const block = make("ThreePhaseTransformerElm", 480, 0, 640, 192, { vectorGroupIndex: group, byNameplate: true, secNeutralGrounded: !isolated,
    nameplate: { power: 500e3, primaryVoltage: 13800, secondaryVoltage: 380, impedance: 5, xr: 4, noLoadCurrent: 0.5, frequency: 60 }, ...extra });
  const elements = [block], points: Point[] = [];
  for (let i = 0; i < 3; i++) {
    const p = block.getPost(i), s = block.getPost(3 + i);
    elements.push(make("ACVoltageElm", 0, p.y, 160, p.y, { voltage: 13800 / Math.sqrt(3), phaseShift: -i * 2 * Math.PI / 3 }), ground(0, p.y),
      make("ResistorElm", 160, p.y, 320, p.y, { resistance: 0.5 }), make("InductorElm", 320, p.y, 480, p.y, { inductance: 0.01 }),
      make("ResistorElm", s.x, s.y, s.x + 160, s.y, { resistance: 0.002 * (i + 1) }));
    points.push(new Point(s.x + 160, s.y));
  }
  return { elements, points };
}

test("three-phase, line-to-line and ground faults equal real shorts read by ammeters", () => {
  for (const [group, isolated] of [[2, false], [0, false], [1, true], [4, false], [3, false]] as [number, boolean][]) {
    const zf = new Complex(0.003, 0);
    const { elements, points } = substation(group, isolated);
    const faults = shortCircuit(elements, 60, points, { ...bolted, faultImpedance: zf });
    const grounded = !isolated && group !== 4 && group !== 3;
    assert.equal(faults.length, 7);
    const real = (connect: (p: Point[]) => AnyElm[], meters: number): number[] => {
      const fault = connect(points);
      solve([...Serializer.load(Serializer.dump(elements)), ...fault]);
      return fault.slice(0, meters).map((el) => el.getCurrentPhasor().abs());
    };
    const star = real((p) => p.map((q) => make("ResistorElm", q.x, q.y, 2000, 2000, { resistance: zf.re })), 3);
    near(faults[0].current, Math.max(...star), 1e-6, `group ${group} 3-phase`);
    [[0, 1], [1, 2], [2, 0]].forEach(([i, j], k) => near(faults[1 + k].current,
      real((p) => [make("ResistorElm", p[i].x, p[i].y, p[j].x, p[j].y, { resistance: zf.re })], 1)[0], 1e-6, `group ${group} line ${k}`));
    for (let i = 0; i < 3; i++) {
      const current = real((p) => [make("ResistorElm", p[i].x, p[i].y, 2000, 2000, { resistance: zf.re }), ground(2000, 2000)], 1)[0];
      if (grounded) near(faults[4 + i].current, current, 1e-6, `group ${group} ground ${i}`);
      else { assert.equal(faults[4 + i].impedance, null); assert.equal(faults[4 + i].current, 0); assert.ok(current < 1e-3); }
    }
  }
});

test("bolted fault at the transformer terminals is In/Z% for a Dyn unit on an infinite bus", () => {
  const block = make("ThreePhaseTransformerElm", 480, 0, 640, 192, { vectorGroupIndex: 2, byNameplate: true,
    nameplate: { power: 500e3, primaryVoltage: 13800, secondaryVoltage: 380, impedance: 5, xr: 4, noLoadCurrent: 0.5, frequency: 60 } });
  const elements = [block];
  for (let i = 0; i < 3; i++) {
    const p = block.getPost(i);
    elements.push(make("ACVoltageElm", 0, p.y, 480, p.y, { voltage: 13800 / Math.sqrt(3), phaseShift: -i * 2 * Math.PI / 3 }), ground(0, p.y));
  }
  const rated = 500e3 / (Math.sqrt(3) * 380), secondary = [3, 4, 5].map((i) => block.getPost(i));
  const [three, ab, , , a] = shortCircuit(elements, 60, secondary, bolted);
  near(three.current, rated / 0.05, 1e-3); near(three.power, 500e3 / 0.05, 1e-3);
  near(three.impedance!.im / three.impedance!.re, 4, 2e-3);
  near(ab.current, three.current * Math.sqrt(3) / 2, 1e-6); near(a.current, three.current, 1e-6);
  near(three.peak / three.current, Math.SQRT2 * (1.02 + 0.98 * Math.exp(-3 / 4)), 1e-2);
  near(shortCircuit(elements, 60, secondary, { ...bolted, voltageFactor: 1.05 })[0].current, three.current * 1.05, 1e-9);
  // On the primary the ideal source feeds the fault directly.
  assert.equal(shortCircuit(elements, 60, [0, 1, 2].map((i) => block.getPost(i)), bolted)[0].current, Infinity);
  assert.equal(shortCircuit(elements, 60, [block.getPost(0)], bolted)[0].current, Infinity);
});

test("without voltage the currents are zero and the impedances are still the real ones", () => {
  const { elements, points } = substation(2, false);
  for (const el of elements) if (el.getType() === "ResistorElm" && el.resistance < 0.1) el.resistance = 0.004; // equal phases
  const [normal] = shortCircuit(elements, 60, points, bolted);
  for (const shift of [0, 1.234]) { // exactly zero, and zero but for rounding: a delta sees no voltage
    for (const el of elements) if (el.getType() === "ACVoltageElm") el.phaseShift = shift;
    const [three, ab] = shortCircuit(elements, 60, points, bolted);
    assert.ok(three.current < 1e-6 && ab.current < 1e-6);
    near(three.impedance!.re, normal.impedance!.re, 1e-6); near(three.impedance!.im, normal.impedance!.im, 1e-6);
  }
});

test("two-point faults include the return conductor; impossible requests are explained", () => {
  const elements = [make("ACVoltageElm", 0, 96, 0, 0, { voltage: 220 }), ground(0, 96), make("ResistorElm", 0, 0, 160, 0, { resistance: 0.3 }),
    make("ResistorElm", 0, 96, 160, 96, { resistance: 0.2 }), make("ResistorElm", 160, 0, 160, 96, { resistance: 10 })];
  const at = [new Point(160, 0), new Point(160, 96)];
  const [fault] = shortCircuit(elements, 60, at, bolted);
  near(fault.voltage.abs(), 220 * 10 / 10.5, 1e-9); near(fault.impedance!.re, 0.5 * 10 / 10.5, 1e-9); near(fault.current, 440, 1e-9);
  assert.throws(() => shortCircuit(elements, 60, [at[0], at[0]], bolted), /already connected/);
  assert.throws(() => shortCircuit(elements, 60, [new Point(0, 96)], bolted), /ground itself/);
  assert.throws(() => shortCircuit(elements, 60, [new Point(1, 1)], bolted), /no longer/);
  near(peakCurrent(1, new Complex(0, 1)), 2 * Math.SQRT2, 1e-12); near(peakCurrent(1, new Complex(1, 0)), 1.02 * Math.SQRT2, 1e-12);
});
