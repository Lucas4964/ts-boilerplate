import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import { SimElement } from "../src/elements/SimElement";
import { ControlledSourceElm, CCVSElm } from "../src/elements/ControlledSourceElm";
import { ThreePhaseTransformerElm } from "../src/elements/ThreePhaseTransformerElm";
import { SimulationManager } from "../src/core/SimulationManager";
import { conductorCurrents } from "../src/core/conductorCurrents";
import { Complex } from "../src/core/Complex";
import { Serializer } from "../src/io/Serializer";

// Regression tests for the numerical review: each one compares the simulator with
// a closed-form solution or an independent method, never with its own output.

// eslint-style note: elements are configured through their public fields.
type AnyElm = SimElement & Record<string, any>;
function make(type: string, x: number, y: number, x2: number, y2: number, fields: object = {}): AnyElm {
  const el = ElementRegistry.createByName(type, x, y)! as AnyElm;
  Object.assign(el, fields);
  el.setPosition(x, y, x2, y2);
  return el;
}
const ground = (x: number, y: number): AnyElm => make("GroundElm", x, y, x, y + 32);
function near(actual: number, expected: number, relative: number, label = ""): void {
  assert.ok(Math.abs(actual - expected) <= relative * Math.max(Math.abs(expected), 1e-12), `${label} ${actual} != ${expected}`);
}
function phasor(elements: SimElement[], frequency = 60): SimulationManager {
  const engine = new SimulationManager();
  engine.analysisMode = SimElement.analysisMode = "phasor";
  engine.analysisFrequency = SimElement.analysisFrequency = frequency;
  engine.analyzeCircuit(elements);
  engine.solvePhasor();
  SimElement.analysisMode = "transient";
  SimElement.analysisFrequency = 60;
  return engine;
}
function transient(elements: SimElement[], duration: number, each?: (engine: SimulationManager) => void): SimulationManager {
  const engine = new SimulationManager();
  engine.stepsPerFrame = 1;
  engine.analyzeCircuit(elements);
  engine.stampCircuit();
  const steps = Math.round(duration / engine.timeStep);
  for (let i = 0; i < steps && !engine.stopMessage; i++) {
    engine.runCircuit();
    each?.(engine);
  }
  return engine;
}

test("transient start is accurate even when the time constant is only a few steps long", () => {
  // Backward-Euler restart: the old code missed half a step of charge (-1.5% at 100 us).
  for (const [tau, tolerance] of [[1e-3, 1e-5], [1e-4, 5e-4], [2e-5, 1e-2]]) {
    const capacitor = make("CapacitorElm", 96, 0, 0, 0, { capacitance: tau / 1000 });
    const rc = transient([make("DCVoltageElm", 0, 0, 0, 96, { voltage: 10 }),
      make("ResistorElm", 0, 96, 96, 0, { resistance: 1000 }), capacitor, ground(0, 0)], tau);
    near(capacitor.getVoltageDiff(), 10 * (1 - Math.exp(-rc.time / tau)), tolerance, "RC " + tau);
    const inductor = make("InductorElm", 96, 0, 0, 0, { inductance: 10 * tau });
    const rl = transient([make("DCVoltageElm", 0, 0, 0, 96, { voltage: 10 }),
      make("ResistorElm", 0, 96, 96, 0, { resistance: 10 }), inductor, ground(0, 0)], tau);
    near(inductor.getCurrent(), 1 - Math.exp(-rl.time / tau), tolerance, "RL " + tau);
  }
});

test("ideal sources across reactive elements do not ring", () => {
  const omega = 2 * Math.PI * 60;
  // was 20 A instead of 18.8 mA
  const capacitor = make("CapacitorElm", 0, 96, 0, 0, { capacitance: 1e-5 });
  let peak = 0;
  transient([make("ACVoltageElm", 0, 0, 0, 96, { voltage: 5 / Math.SQRT2 }), capacitor, ground(0, 0)], 0.04,
    (e) => { if (e.time > 0.01) peak = Math.max(peak, Math.abs(capacitor.getCurrent())); });
  near(peak, omega * 1e-5 * 5, 2e-3, "capacitor current");
  // the dual: a current source into an inductor
  const inductor = make("InductorElm", 0, 96, 0, 0, { inductance: 0.01 });
  peak = 0;
  transient([make("ACCurrentElm", 0, 0, 0, 96, { currentValue: 1 / Math.SQRT2 }), inductor, ground(0, 0)], 0.04,
    (e) => { if (e.time > 0.01) peak = Math.max(peak, Math.abs(inductor.getVoltageDiff())); });
  near(peak, omega * 0.01, 1e-2, "inductor voltage");
});

test("editing during a run does not disturb the waveform", () => {
  const build = (): AnyElm[] => [make("ACVoltageElm", 0, 0, 0, 96, { voltage: 100 }),
    make("ResistorElm", 0, 96, 96, 96, { resistance: 5 }), make("InductorElm", 96, 96, 96, 0, { inductance: 0.02 }),
    ground(0, 0), ground(96, 0)];
  const steady = build(), edited = build();
  transient(steady, 0.02);
  const engine = new SimulationManager();
  engine.stepsPerFrame = 1;
  for (let i = 0; i < Math.round(0.02 / engine.maxTimeStep); i++) {
    if (i % 500 === 0) { engine.analyzeCircuit(edited); engine.stampCircuit(); }
    engine.runCircuit();
  }
  near(edited[2].getCurrent(), steady[2].getCurrent(), 1e-4, "inductor current");
});

test("the step follows the fastest source instead of aliasing it", () => {
  const resistor = make("ResistorElm", 0, 96, 0, 0, { resistance: 10 });
  const samples: number[] = [];
  const engine = transient([make("ACVoltageElm", 0, 0, 0, 96, { voltage: 10, frequency: 200000 }), resistor, ground(0, 0)],
    1e-4, () => samples.push(resistor.getVoltageDiff()));
  assert.ok(engine.timeStep <= 1 / (64 * 200000));
  near(Math.max(...samples), 10 * Math.SQRT2, 1e-3); near(Math.min(...samples), -10 * Math.SQRT2, 1e-3);
  assert.equal(transient([make("ACVoltageElm", 0, 0, 0, 96), resistor, ground(0, 0)], 1e-4).timeStep, 5e-6);
});

test("AC values are RMS in both modes: phasor and mean transient power agree", () => {
  const build = (): AnyElm[] => [make("ACVoltageElm", 0, 0, 0, 96, { voltage: 220 }),
    make("ResistorElm", 0, 96, 0, 0, { resistance: 10 }), ground(0, 0)];
  const steady = build();
  phasor(steady);
  near(steady[1].getPowerPhasor().re, 4840, 1e-9);
  const running = build();
  let energy = 0, count = 0;
  transient(running, 1 / 60, () => { energy += running[1].getPower(); count++; });
  near(energy / count, 4840, 1e-3);
  assert.match(running[0].getEditInfo(0)!.name, /RMS/);
});

test("three-phase transformer: transient steady state equals the phasor solution", () => {
  const build = (): { elements: AnyElm[]; block: AnyElm } => {
    const block = make("ThreePhaseTransformerElm", 320, 0, 480, 192, { vectorGroupIndex: 1 });
    const elements = [block];
    for (let i = 0; i < 3; i++) {
      const p = block.getPost(i), s = block.getPost(3 + i);
      elements.push(make("ACVoltageElm", p.x - 160, p.y, p.x, p.y, { voltage: 220, phaseShift: -i * 2 * Math.PI / 3 }),
        ground(p.x - 160, p.y), make("ResistorElm", s.x, s.y, s.x + 160, s.y, { resistance: 10 }), ground(s.x + 160, s.y));
    }
    return { elements, block };
  };
  const steady = build(), running = build();
  phasor(steady.elements);
  let re = 0, im = 0, count = 0;
  transient(running.elements, 0.3, (e) => {
    if (e.time <= 0.2) return;
    re += running.block.volts[3] * Math.cos(2 * Math.PI * 60 * e.time);
    im -= running.block.volts[3] * Math.sin(2 * Math.PI * 60 * e.time);
    count++;
  });
  const measured = new Complex(re, im).scale(Math.SQRT2 / count);
  assert.ok(measured.sub(steady.block.voltsPhasor[3]).abs() < 1e-3 * measured.abs());
});

test("GMIN no longer loads high-impedance circuits, and isolated secondaries still solve", () => {
  const lower = make("ResistorElm", 96, 96, 96, 0, { resistance: 1e7 });
  phasor([make("ACVoltageElm", 0, 0, 0, 96, { voltage: 10 }), make("ResistorElm", 0, 96, 96, 96, { resistance: 1e7 }),
    lower, ground(0, 0), ground(96, 0)]);
  near(lower.getVoltageDiffPhasor().abs(), 5, 1e-5);
  // Isolated secondary behind very low resistances: its potential rests on GMIN alone.
  const block = make("TransformerElm", 0, 0, 96, 96, { ratio: 2, couplingCoef: 0.99999 });
  const load = make("ResistorElm", 192, 0, 96, 96, { resistance: 10 });
  const engine = phasor([make("ACVoltageElm", 0, 96, 0, 0, { voltage: 220 }), block,
    make("ResistorElm", 96, 0, 192, 0, { resistance: 1e-5 }), load, ground(0, 96)]);
  assert.equal(engine.stopMessage, null);
  near(load.getVoltageDiffPhasor().abs(), 110, 1e-3);
});

test("random radial feeders match an independent backward/forward sweep", () => {
  let seed = 12345;
  const random = (): number => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
  for (let circuit = 0; circuit < 60; circuit++) {
    const n = 1 + Math.floor(random() * 8), v0 = [220, 380, 2600, 13800][Math.floor(random() * 4)], base = v0 * v0 / 50000;
    const elements = [make("ACVoltageElm", 0, 96, 0, 0, { voltage: v0 }), ground(0, 96)];
    const loads: AnyElm[] = [], line: Complex[] = [], power: Complex[] = [];
    for (let i = 0; i < n; i++) {
      const r = base * 0.03 * random() + 1e-4, x = base * 0.04 * random() + 1e-4;
      const load = make("ControlledImpedanceElm", (i + 1) * 192, 0, (i + 1) * 192, 96,
        { power: 50000 / n * (0.2 + 1.2 * random()), powerFactor: 0.7 + 0.3 * random(), lagging: random() > 0.2 });
      elements.push(make("ResistorElm", i * 192, 0, i * 192 + 96, 0, { resistance: r }),
        make("InductorElm", i * 192 + 96, 0, (i + 1) * 192, 0, { inductance: x / (2 * Math.PI * 60) }), load, ground((i + 1) * 192, 96));
      loads.push(load); line.push(new Complex(r, x)); power.push(new Complex(load.power, load.reactivePower()));
    }
    const v = power.map(() => new Complex(v0, 0));
    for (let k = 0; k < 300; k++) {
      const i = power.map((s, j) => s.div(v[j]).conj());
      let at = new Complex(v0, 0);
      for (let j = 0; j < n; j++) v[j] = at = at.sub(line[j].mul(i.slice(j).reduce((a, b) => a.add(b), Complex.ZERO)));
    }
    assert.equal(phasor(elements).powerFlowConverged, true);
    loads.forEach((load, j) => assert.ok(load.getVoltageDiffPhasor().sub(v[j]).abs() < 1e-7 * v0, `feeder ${circuit} bus ${j}`));
  }
});

test("wire, ground and dead DC source panels show the solved values", () => {
  const wire = make("WireElm", 0, 96, 96, 96), tail = make("WireElm", 96, 96, 192, 96);
  const g = ground(96, 0), g2 = ground(0, 0);
  const elements = [make("ACVoltageElm", 0, 0, 0, 96, { voltage: 220 }), wire, tail,
    make("ResistorElm", 96, 96, 96, 0, { resistance: 10 }), make("ResistorElm", 192, 96, 192, 0, { resistance: 20 }),
    g, ground(192, 0), g2];
  phasor(elements);
  assert.match(wire.getInfoPhasor().join(), /V = 220\.0000 V.*I = 33\.0000 A/);
  assert.match(tail.getInfoPhasor().join(), /I = 11\.0000 A/);
  assert.match(g.getInfoPhasor().join(), /I = 22\.0000 A/);
  near(conductorCurrents(elements, true).get(g2)!.re, -33, 1e-6); // the return current leaves through the source's ground
  elements.push(make("WireElm", 0, 96, 96, 96)); // parallel ideal wires have no defined split
  phasor(elements);
  assert.equal(conductorCurrents(elements, true).get(wire), null);
  near(conductorCurrents(elements, true).get(tail)!.re, 11, 1e-6);
  transient(elements, 1e-4);
  assert.match(wire.getInfo().join(), /undefined/);
  const dc = make("DCVoltageElm", 0, 0, 0, 96, { voltage: 12 });
  phasor([dc, make("ResistorElm", 0, 96, 0, 0), ground(0, 0)]);
  assert.doesNotMatch(dc.getInfoPhasor().join(), /12\.0/);
});

test("invalid values are refused with a message, and zero gain is accepted", () => {
  const cases: [string, number, number][] = [["ResistorElm", 0, 0], ["ResistorElm", 0, -5], ["InductorElm", 0, 0],
    ["CapacitorElm", 0, -1], ["TransformerElm", 3, 1.5], ["TransformerElm", 2, 0], ["IdealTransformerElm", 1, 0],
    ["ThreePhaseTransformerElm", 2, 0], ["ACVoltageElm", 1, 0], ["ACCurrentElm", 1, -60]];
  for (const [type, field, value] of cases) {
    const el = make(type, 0, 0, 96, 96);
    const before = el.dump();
    assert.ok(el.validateEditValue(field, value), type + " must explain the refusal");
    el.setEditValue(field, value);
    assert.equal(el.dump(), before);
  }
  for (const type of ["VCVSElm", "VCCSElm", "CCVSElm", "CCCSElm"]) {
    const el = make(type, 0, 0, 96, 0);
    assert.equal(el.validateEditValue(0, 0), null);
    el.setEditValue(0, 0);
    assert.equal(el.gain, 0);
  }
  for (const line of ["ResistorElm 0 0 96 0 0 0", "InductorElm 0 0 96 0 0 0", "CapacitorElm 0 0 96 0 0 -0.00001",
    "TransformerElm 0 0 96 96 0 4 1 1.5", "ControlledImpedanceElm 0 0 96 0 0 -5 0.9 1", "ACVoltageElm 0 0 96 0 0 220 0 0 0"]) {
    assert.throws(() => Serializer.load(line), /Element 1/, line);
  }
});

test("purely reactive mutual coupling (r = 0) matches the coupled-line equations", () => {
  const xm = 0.4, r = 0.2, x = 0.8;
  const phase = (y: number, angle: number, load: number): { meter: AnyElm; mutual: CCVSElm; elements: AnyElm[] } => {
    const meter = make("AmmeterElm", 0, y, 96, y), mutual = make("CCVSElm", 384, y, 288, y) as unknown as CCVSElm;
    mutual.setEditValue(0, 0); mutual.setEditValue(1, xm);
    return { meter, mutual, elements: [make("ACVoltageElm", 0, y + 96, 0, y, { voltage: 220, phaseShift: angle }), ground(0, y + 96), meter,
      make("ResistorElm", 96, y, 192, y, { resistance: r }), make("InductorElm", 192, y, 288, y, { inductance: x / (2 * Math.PI * 60) }),
      mutual as unknown as AnyElm, make("ResistorElm", 384, y, 384, y + 96, { resistance: load }), ground(384, y + 96)] };
  };
  const a = phase(0, 0, 10), b = phase(320, -2 * Math.PI / 3, 25);
  a.mutual.controlTarget = b.meter; b.mutual.controlTarget = a.meter;
  phasor([...a.elements, ...b.elements]);
  // [Va; Vb] = [[Zs+Ra, jXm], [jXm, Zs+Rb]]·[Ia; Ib]
  const za = new Complex(r + 10, x), zb = new Complex(r + 25, x), zm = new Complex(0, xm);
  const va = Complex.fromPolar(220, 0), vb = Complex.fromPolar(220, -2 * Math.PI / 3), det = za.mul(zb).sub(zm.mul(zm));
  assert.ok(a.meter.getCurrentPhasor().sub(va.mul(zb).sub(vb.mul(zm)).div(det)).abs() < 1e-7);
  assert.ok(b.meter.getCurrentPhasor().sub(vb.mul(za).sub(va.mul(zm)).div(det)).abs() < 1e-7);
  assert.match(a.mutual.getInfo().join(), /ignored in transient/);
});

test("cancelling an edit keeps a controlled source bound to its control element", () => {
  const meter = make("AmmeterElm", 0, 0, 96, 0);
  const source = make("CCCSElm", 0, 96, 96, 96) as unknown as ControlledSourceElm;
  source.controlTarget = meter;
  const restore = source.captureEditState();
  source.setEditValue(0, 7);
  source.setEditChoice(1, 0); // wired terminals: drops the binding
  assert.equal(source.controlTarget, null);
  restore();
  assert.equal(source.controlTarget, meter); assert.equal(source.isRemote(), true); assert.equal(source.gain, 2);
});

test("a paused circuit keeps its readings when it is re-analyzed", () => {
  const resistor = make("ResistorElm", 0, 96, 0, 0, { resistance: 10 });
  const elements = [make("DCVoltageElm", 0, 0, 0, 96, { voltage: 12 }), resistor, ground(0, 0)];
  const engine = transient(elements, 1e-4);
  const before = resistor.getInfo();
  engine.analyzeCircuit(elements);
  assert.deepEqual(resistor.getInfo(), before);
});

test("without a ground, a probe is never chosen as the voltage reference", () => {
  const probe = make("VoltageProbeElm", 0, 96, 0, 56);
  const engine = phasor([make("CurrentProbeElm", 500, 500, 522, 478), make("ACVoltageElm", 0, 0, 0, 96, { voltage: 10 }),
    make("ResistorElm", 0, 96, 0, 0, { resistance: 10 }), probe]);
  assert.equal(engine.hasGround, false);
  near(probe.voltsPhasor[0].abs(), 10, 1e-6);
});

test("all vector groups keep ratio, clock number and power balance under unbalanced load", () => {
  const expected: [number, number][] = [[1, 0], [Math.sqrt(3), 30], [Math.sqrt(3), -30], [1 / Math.sqrt(3), 30], [1, 0], [1 / Math.sqrt(3), -30]];
  expected.forEach(([ratio, degrees], group) => {
    const block = make("ThreePhaseTransformerElm", 320, 0, 480, 192, { vectorGroupIndex: group, couplingCoef: 0.9999999 }) as unknown as ThreePhaseTransformerElm;
    const sources: AnyElm[] = [], loads: AnyElm[] = [], elements: SimElement[] = [block];
    for (let i = 0; i < 3; i++) {
      const p = block.getPost(i), s = block.getPost(3 + i);
      sources.push(make("ACVoltageElm", p.x - 160, p.y, p.x, p.y, { voltage: 220, phaseShift: -i * 2 * Math.PI / 3 }));
      loads.push(make("ResistorElm", s.x, s.y, s.x + 160, s.y, { resistance: [1000, 2000, 4000][i] }));
      elements.push(sources[i], ground(p.x - 160, p.y), loads[i], ground(s.x + 160, s.y));
    }
    assert.equal(phasor(elements).stopMessage, null);
    // Line voltage: also defined on a Δ side, whose phase voltages the loads decide.
    const v = block.voltsPhasor[3].sub(block.voltsPhasor[4]).div(sources[0].getVoltageDiffPhasor().sub(sources[1].getVoltageDiffPhasor()));
    near(v.abs(), ratio, 1e-3); assert.ok(Math.abs(v.arg() * 180 / Math.PI - degrees) < 0.05, "clock " + group);
    const delivered = sources.reduce((s, e) => s + e.getPowerPhasor().re, 0), used = loads.reduce((s, e) => s + e.getPowerPhasor().re, 0);
    near(delivered, used, 1e-5, "power balance " + group);
  });
});
