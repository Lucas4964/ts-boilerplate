import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import { SimElement } from "../src/elements/SimElement";
import { SimulationManager } from "../src/core/SimulationManager";
import { Complex } from "../src/core/Complex";
import { Serializer } from "../src/io/Serializer";
import type { Nameplate } from "../src/util/transformerNameplate";

// The standard transformer tests, run in the simulator: whatever is typed from the
// nameplate must come back from an open-circuit and a short-circuit test.

type AnyElm = SimElement & Record<string, any>;
function make(type: string, x: number, y: number, x2: number, y2: number, fields: object = {}): AnyElm {
  const el = ElementRegistry.createByName(type, x, y)! as AnyElm;
  Object.assign(el, fields);
  el.setPosition(x, y, x2, y2);
  return el;
}
const ground = (x: number, y: number): AnyElm => make("GroundElm", x, y, x, y + 32);
const near = (actual: number, expected: number, relative: number, label: string): void =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.abs(expected), `${label}: ${actual} != ${expected}`);

/** Solve and return a reader of complex RMS terminal quantities, in either mode. */
function run(elements: SimElement[], mode: "phasor" | "transient", frequency: number): (read: (transient: boolean) => number | Complex) => Complex {
  const engine = new SimulationManager();
  if (mode === "phasor") {
    engine.analysisMode = "phasor";
    engine.analysisFrequency = frequency;
    engine.analyzeCircuit(elements);
    engine.solvePhasor();
    assert.equal(engine.stopMessage, null);
    return (read) => read(false) as Complex;
  }
  // Fourier component over whole periods, after the short-circuit transient has died out.
  engine.stepsPerFrame = 1;
  engine.setMaxTimeStep(1 / (frequency * 2000));
  engine.analyzeCircuit(elements);
  engine.stampCircuit();
  for (let i = 0; i < 2000 * 4; i++) engine.runCircuit();
  return (read) => {
    let re = 0, im = 0;
    for (let i = 0; i < 2000; i++) {
      engine.runCircuit();
      const v = read(true) as number, angle = 2 * Math.PI * frequency * engine.time;
      re += v * Math.cos(angle); im -= v * Math.sin(angle);
    }
    assert.equal(engine.stopMessage, null);
    return new Complex(re, im).scale(Math.SQRT2 / 2000);
  };
}

const plates: Nameplate[] = [
  { power: 25e3, primaryVoltage: 13800, secondaryVoltage: 220, impedance: 2.5, xr: 1.5, noLoadCurrent: 2.5, frequency: 60 },
  { power: 1e6, primaryVoltage: 34500, secondaryVoltage: 380, impedance: 6, xr: 8, noLoadCurrent: 0.4, frequency: 50 },
  { power: 500, primaryVoltage: 127, secondaryVoltage: 440, impedance: 12, xr: 0.2, noLoadCurrent: 20, frequency: 60 },
];

test("single-phase nameplate comes back from open- and short-circuit tests in both modes", () => {
  for (const nameplate of plates) for (const mode of ["phasor", "transient"] as const) {
    const { power, primaryVoltage: v1, secondaryVoltage: v2, frequency } = nameplate;
    const rated = power / v1, base = v1 / rated;
    const build = (short: boolean): { block: AnyElm; elements: AnyElm[] } => {
      const block = make("TransformerElm", 96, 0, 160, 96, { byNameplate: true, nameplate: { ...nameplate } });
      const elements = [block, make("ACVoltageElm", 0, 96, 0, 0, { voltage: v1, frequency }), make("WireElm", 0, 0, 96, 0),
        make("WireElm", 0, 96, 96, 96), ground(0, 96), ground(160, 96)];
      if (short) elements.push(make("WireElm", 160, 0, 160, 96));
      return { block, elements };
    };
    const open = build(false), readOpen = run(open.elements, mode, frequency);
    near(readOpen((t) => t ? open.block.currents[0] : open.block.currentPhasor).abs() / rated * 100, nameplate.noLoadCurrent, 1e-3, mode + " I0");
    near(readOpen((t) => t ? open.block.volts[2] - open.block.volts[3] : open.block.voltsPhasor[2].sub(open.block.voltsPhasor[3])).abs(), v2, 1e-3, mode + " V2");
    const shorted = build(true), readShort = run(shorted.elements, mode, frequency);
    const current = readShort((t) => t ? shorted.block.currents[0] : shorted.block.currentPhasor);
    const z = Complex.fromPolar(v1, 0).div(current);
    near(z.abs() / base * 100, nameplate.impedance, 1e-3, mode + " Z");
    near(z.im / z.re, nameplate.xr, 1e-3, mode + " X/R");
  }
});

test("three-phase nameplate comes back for every vector group, with line voltages and clock number", () => {
  const clocks = [0, 11, 1, 11, 0, 1];
  const nameplate: Nameplate = { power: 75e3, primaryVoltage: 13800, secondaryVoltage: 220, impedance: 3.5, xr: 1.5, noLoadCurrent: 2.7, frequency: 60 };
  const rated = nameplate.power / (Math.sqrt(3) * nameplate.primaryVoltage), base = nameplate.primaryVoltage ** 2 / nameplate.power;
  clocks.forEach((clock, group) => {
    for (const mode of (group === 2 || group === 3 ? ["phasor", "transient"] : ["phasor"]) as ("phasor" | "transient")[]) {
      const build = (short: boolean): { block: AnyElm; elements: AnyElm[] } => {
        const block = make("ThreePhaseTransformerElm", 320, 0, 480, 192, { vectorGroupIndex: group, byNameplate: true, nameplate: { ...nameplate } });
        const elements = [block];
        for (let i = 0; i < 3; i++) {
          const p = block.getPost(i), s = block.getPost(3 + i);
          elements.push(make("ACVoltageElm", p.x - 160, p.y, p.x, p.y, { voltage: nameplate.primaryVoltage / Math.sqrt(3), phaseShift: -i * 2 * Math.PI / 3 }), ground(p.x - 160, p.y));
          if (short) elements.push(ground(s.x, s.y));
        }
        return { block, elements };
      };
      const label = `group ${group} ${mode}`;
      const open = build(false), readOpen = run(open.elements, mode, 60);
      near(readOpen((t) => t ? open.block.getPostCurrent(1) : open.block.getPostCurrentPhasor(1)).abs() / rated * 100, nameplate.noLoadCurrent, 1e-3, label + " I0");
      const line = (a: number, b: number) => readOpen((t) => t ? open.block.volts[a] - open.block.volts[b] : open.block.voltsPhasor[a].sub(open.block.voltsPhasor[b]));
      const ratio = line(3, 4).div(line(0, 1));
      near(ratio.abs(), 220 / 13800, 1e-3, label + " ratio");
      assert.ok(Math.abs(ratio.div(Complex.fromPolar(1, -clock * Math.PI / 6)).arg()) < 1e-3, label + " clock");
      const shorted = build(true), readShort = run(shorted.elements, mode, 60);
      const z = Complex.fromPolar(nameplate.primaryVoltage / Math.sqrt(3), 0).div(readShort((t) => t ? shorted.block.getPostCurrent(0) : shorted.block.getPostCurrentPhasor(0)));
      near(z.abs() / base * 100, nameplate.impedance, 1e-3, label + " Z");
      near(z.im / z.re, nameplate.xr, 1e-3, label + " X/R");
      if (mode === "phasor") near(shorted.block.getLoading(), 100 / nameplate.impedance, 0.03, label + " loading");
    }
  });
});

test("full load: voltage regulation follows the short-circuit impedance", () => {
  const p = plates[0];
  const block = make("TransformerElm", 96, 0, 160, 96, { byNameplate: true, nameplate: { ...p } });
  const load = make("ControlledImpedanceElm", 160, 0, 160, 96, { power: 20000, powerFactor: 0.8, lagging: true }); // 25 kVA
  run([block, make("ACVoltageElm", 0, 96, 0, 0, { voltage: p.primaryVoltage }), make("WireElm", 0, 0, 96, 0),
    make("WireElm", 0, 96, 96, 96), ground(0, 96), ground(160, 96), load], "phasor", 60);
  // Textbook equivalent circuit referred to the secondary: V2 = E - Z·(S/V2)*, solved here by iteration.
  const base = p.secondaryVoltage ** 2 / p.power, r = p.impedance / 100 * base / Math.hypot(1, p.xr);
  let v = new Complex(p.secondaryVoltage, 0);
  for (let i = 0; i < 100; i++) v = new Complex(p.secondaryVoltage, 0).sub(new Complex(r, r * p.xr).mul(new Complex(20000, 15000).div(v).conj()));
  near(load.getVoltageDiffPhasor().abs(), v.abs(), 1e-3, "V2 at full load");
  near(block.getLoading()!, p.secondaryVoltage / v.abs(), 0.03, "loading");
  assert.match(block.getInfoPhasor().join("\n"), /25kVA 13\.8kV\/220V[\s\S]*Z = 2\.5% {3}X\/R = 1\.5[\s\S]*Loading = 10/);
});

test("nameplate data is saved, older records are untouched, and cancelling an edit restores everything", () => {
  const old = "TransformerElm 0 0 96 96 0 4 1 0.999 0\nThreePhaseTransformerElm 200 0 360 192 0 1 4 0.999 1 1 0 2";
  assert.equal(Serializer.dump(Serializer.load(old)), old);
  for (const type of ["TransformerElm", "ThreePhaseTransformerElm"]) {
    const el = make(type, 0, 0, 160, 192);
    const spec = type === "TransformerElm" ? 0 : 1;
    const before = el.dump(), plate = { ...el.nameplate };
    const restore = el.captureEditState()!;
    el.setEditChoice(spec, 1);
    if (spec) el.setEditChoice(0, 3);
    el.setEditValue(spec + 1, 112500);
    el.setEditValue(spec + 4, 4);
    assert.equal(el.nameplate.power, 112500); assert.equal(el.nameplate.impedance, 4);
    const text = el.dump();
    assert.equal(Serializer.dump(Serializer.load(text)), text);
    assert.ok(el.validateEditValue(spec + 4, 80)); assert.ok(el.validateEditValue(spec + 6, 0));
    assert.throws(() => Serializer.load(text.replace(" 112500 ", " -5 ")), /Rated Power/);
    restore();
    assert.equal(el.dump(), before); assert.deepEqual(el.nameplate, plate);
  }
});
