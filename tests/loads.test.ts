import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { Complex } from "../src/core/Complex";
import { SimulationManager } from "../src/core/SimulationManager";
import type { SimElement } from "../src/elements/SimElement";
import { Serializer } from "../src/io/Serializer";

type AnyElm = SimElement & Record<string, any>;
const near = (actual: number, expected: number, relative = 1e-9, label = ""): void =>
  assert.ok(Math.abs(actual - expected) <= relative * Math.max(1e-9, Math.abs(expected)), `${label}: ${actual} instead of ${expected}`);
const nearC = (actual: Complex, expected: Complex, scale: number, label = "", relative = 1e-8): void =>
  assert.ok(actual.sub(expected).abs() <= relative * scale, `${label}: ${actual.re},${actual.im} instead of ${expected.re},${expected.im}`);

function phasor(lines: string[], frequency = 60): { engine: SimulationManager; elements: AnyElm[] } {
  const elements = Serializer.load(lines.join("\n")) as AnyElm[], engine = new SimulationManager();
  engine.analysisMode = "phasor";
  engine.analysisFrequency = frequency;
  engine.analyzeCircuit(elements);
  engine.solvePhasor();
  return { engine, elements };
}
// Terminals of a block placed at (320, 0): A, B, C and N.
const POSTS = [[320, 0], [320, 48], [320, 96], [448, 48]];
/** Wye source of `line` volts behind an impedance per phase, ending on A, B and C. */
function feeder(line: number, r = 0.05, l = 1e-4, unbalance = 1): string[] {
  return [0, 1, 2].flatMap((i) => {
    const y = 48 * i, v = (line / Math.sqrt(3)) * (i === 1 ? unbalance : 1);
    return [`GroundElm 0 ${y} 0 ${y + 16} 0`, `ACVoltageElm 0 ${y} 96 ${y} 0 ${v} 60 ${(-2 * Math.PI * i) / 3}`,
      `ResistorElm 96 ${y} 208 ${y} 0 ${r}`, `InductorElm 208 ${y} 320 ${y} 0 ${l}`];
  });
}
/** What joins N to ground: a ground symbol, a resistor, or nothing. */
function neutral(kind: "solid" | "impedance" | "open"): string[] {
  return kind === "open" ? [] : kind === "solid" ? ["GroundElm 448 48 448 80 0"] : ["ResistorElm 448 48 448 208 0 0.4", "GroundElm 448 208 448 240 0"];
}
const ends = (wye: boolean, i: number): number[][] => [POSTS[i], wye ? POSTS[3] : POSTS[(i + 1) % 3]];

/** The block and the same three branches drawn one by one must agree on everything outside. */
function assertSameOutside(block: AnyElm, parts: AnyElm[], wye: boolean, label: string): void {
  const v = Math.max(...parts.flatMap((p) => p.voltsPhasor.map((x) => x.abs()))), current = Math.max(...parts.map((p) => p.currentPhasor.abs()));
  for (let i = 0; i < 3; i++) {
    nearC(block.voltsPhasor[i], parts[i].voltsPhasor[0], v, `${label}: voltage of ${"ABC"[i]}`);
    const line = wye ? parts[i].currentPhasor : parts[i].currentPhasor.sub(parts[(i + 2) % 3].currentPhasor);
    nearC(block.getPostCurrentPhasor(i), line, current, `${label}: current of ${"ABC"[i]}`);
  }
  if (wye) {
    nearC(block.voltsPhasor[3], parts[0].voltsPhasor[1], v, `${label}: voltage of N`);
    nearC(block.getPostCurrentPhasor(3), parts.reduce((s, p) => s.sub(p.currentPhasor), Complex.ZERO), current, `${label}: current of N`);
  }
}

test("three-phase PQ loads equal three single-phase loads wired in wye or delta", () => {
  const powers: [string, number[][]][] = [["balanced", [[8000, 3000], [8000, 3000], [8000, 3000]]], ["unbalanced", [[12000, 5000], [3000, -1000], [0, 0]]]];
  for (const wye of [true, false]) for (const [name, pq] of powers) for (const n of wye ? ["solid", "impedance"] as const : ["open"] as const) {
    const label = `${wye ? "wye" : "delta"} ${name}, N ${n}`, network = [...feeder(380, 0.05, 1e-4, 0.97), ...neutral(n)];
    const whole = phasor([...network, `${wye ? "WyeLoadElm" : "DeltaLoadElm"} 320 0 0 0 0 0 1 1 1 ${pq.flat().join(" ")}`]);
    const split = phasor([...network, ...pq.map(([p, q], i) => `ControlledImpedanceElm ${ends(wye, i).flat().join(" ")} 0 ${p} 1 1 1 ${q}`)]);
    assert.ok(whole.engine.powerFlowConverged && split.engine.powerFlowConverged, label);
    const block = whole.elements.at(-1)!, parts = split.elements.slice(-3);
    assertSameOutside(block, parts, wye, label);
    pq.forEach(([p, q], i) => {
      const s = block.branchVoltagePhasor(i).mul(block.branchCurrentPhasor(i).conj());
      nearC(s, new Complex(p, q), 12000, `${label}: power of branch ${i}`);
    });
  }
});

test("a load typed as a three-phase total draws the textbook line current", () => {
  for (const type of ["WyeLoadElm", "DeltaLoadElm"]) for (const orientation of [0, 1, 2, 3]) {
    // 75 kVA at PF 0.92 on an ideal 380 V source: I = S / (√3 V) = 113.95 A, whatever the connection.
    const { elements } = phasor([`${type} 320 0 0 0 0 ${orientation} 0 2 1 75000 0.92`]);
    const wires = elements[0].getPostCountPoints().slice(0, 3).flatMap((p, i) =>
      [`ACVoltageElm ${1000 + 200 * i} 1000 ${p.x} ${p.y} 0 ${380 / Math.sqrt(3)} 60 ${(-2 * Math.PI * i) / 3}`, `GroundElm ${1000 + 200 * i} 1000 ${1000 + 200 * i} 1032 0`]);
    const load = phasor([`${type} 320 0 0 0 0 ${orientation} 0 2 1 75000 0.92`, ...wires]).elements[0];
    const label = `${type} at ${orientation * 90}`;
    for (let i = 0; i < 3; i++) near(load.getPostCurrentPhasor(i).abs(), 75000 / (Math.sqrt(3) * 380), 1e-8, label);
    if (type === "DeltaLoadElm") near(load.branchCurrentPhasor(0).abs(), 75000 / (3 * 380), 1e-8, label);
    else assert.ok(load.getPostCurrentPhasor(3).abs() < 1e-6, label);
    const s = [0, 1, 2].reduce((sum, i) => sum.add(load.branchVoltagePhasor(i).mul(load.branchCurrentPhasor(i).conj())), Complex.ZERO);
    nearC(s, new Complex(69000, 75000 * Math.sqrt(1 - 0.92 ** 2)), 75000, label);
  }
});

test("a wye load with N open says so, and never passes a collapsed result as valid", () => {
  const solve = (attributes: string, n: "solid" | "open") => phasor([...feeder(380), ...neutral(n), "WyeLoadElm 320 0 0 0 0 0 " + attributes]).elements.at(-1)!;
  const valid = (el: AnyElm): boolean => el.powerBranches.every((b: any) => b.isValid);
  const balanced = solve("0 0 1 9000 0.9", "open");
  assert.ok(valid(balanced));
  assert.match(balanced.getInfoPhasor().join("\n"), /N is not connected/);
  assert.doesNotMatch(solve("0 0 1 9000 0.9", "solid").getInfoPhasor().join("\n"), /N is not connected/);
  const unbalanced = solve("1 0 1 9000 0.9 3000 0.9 1000 0.9", "open");
  if (!valid(unbalanced)) assert.match(unbalanced.getInfoPhasor().join("\n"), /with N open/);
  else [9000, 3000, 1000].forEach((p, i) => near(unbalanced.branchVoltagePhasor(i).mul(unbalanced.branchCurrentPhasor(i).conj()).re, p, 1e-6));
});

test("a load that no source reaches takes no power and leaves the others alone", () => {
  const network = [...feeder(380), ...neutral("solid"), "WyeLoadElm 320 0 0 0 0 0 0 0 1 30000 0.92"];
  const alone = phasor(network).elements.at(-1)!;
  const g = (x: number, y: number) => `GroundElm ${x} ${y} ${x} ${y + 32} 0`;
  // Not wired at all, wired at one end, on a dead island, across one node, or behind another loose load.
  const loose: Record<string, [string[], boolean[]]> = {
    "wye, not wired": [["WyeLoadElm 800 0 0 0 0"], [false, false, false]],
    "delta, not wired": [["DeltaLoadElm 800 0 0 0 0"], [false, false, false]],
    "single, not wired": [["ControlledImpedanceElm 800 0 896 0 0 1000 1 1"], [false]],
    "single, one end": [["ControlledImpedanceElm 320 0 320 -96 0 1000 1 1"], [false]],
    "wye, only N wired": [["WyeLoadElm 800 0 0 0 0", g(928, 48)], [false, false, false]],
    "wye, only A wired": [["WyeLoadElm 800 0 0 0 0", "WireElm 320 0 800 0 0"], [false, false, false]],
    "delta, only A wired": [["DeltaLoadElm 800 0 0 0 0", "WireElm 320 0 800 0 0"], [false, false, false]],
    "delta, A and B wired": [["DeltaLoadElm 800 0 0 0 0", "WireElm 320 0 800 0 0", "WireElm 320 48 800 48 0"], [true, true, true]],
    "wye, A and N wired": [["WyeLoadElm 800 0 0 0 0", "WireElm 320 0 800 0 0", g(928, 48)], [true, false, false]],
    "dead island": [["ResistorElm 800 0 896 0 0 5", "ControlledImpedanceElm 800 0 896 0 0 1000 1 1"], [false]],
    "both ends grounded": [["ControlledImpedanceElm 800 0 896 0 0 1000 1 1", g(800, 0), g(896, 0)], [false]],
    "both ends on phase A": [["ResistorElm 320 0 800 0 0 5", "ResistorElm 320 0 896 0 0 5", "ControlledImpedanceElm 800 0 896 0 0 1000 1 1"], [false]],
  };
  for (const [name, [lines, expected]] of Object.entries(loose)) {
    const { engine, elements } = phasor([...network, ...lines]);
    const load = elements.slice(network.length).find((el) => "powerBranches" in el)!;
    assert.deepEqual(load.powerBranches.map((b: any) => b.isSupplied), expected, name);
    assert.equal(engine.powerFlowConverged, true, name);
    expected.forEach((fed, i) => { if (!fed) assert.equal(load.powerBranches[i].admittance.abs(), 0, name); });
    assert.equal(/ot supplied/.test(load.getInfoPhasor().join("\n")), expected.includes(false), name);
    if (!expected.includes(true)) nearC(elements[network.length - 1].voltsPhasor[0], alone.voltsPhasor[0], 220, name);
  }
  // fed through a transformer whose secondary is not grounded, or by a current source: both are real supplies
  for (const lines of [
    ["ACVoltageElm 0 0 0 96 0 127 60 0", "GroundElm 0 0 0 -32 0", "IdealTransformerElm 0 0 64 96 0", "ControlledImpedanceElm 64 0 64 96 0 100 1 1"],
    ["ACCurrentElm 0 0 0 96 0 10 60 0", "GroundElm 0 0 0 -32 0", "ResistorElm 0 0 0 96 0 10", "ControlledImpedanceElm 0 0 0 96 0 100 1 1"],
  ]) {
    const { elements } = phasor(lines), load = elements.at(-1)!;
    assert.deepEqual(load.powerBranches.map((b: any) => [b.isSupplied, b.isValid]), [[true, true]]);
    near(load.voltsPhasor[0].sub(load.voltsPhasor[1]).mul(load.currentPhasor.conj()).re, 100, 1e-8);
  }
});

/** Every combination of choices offered by the dialog, each reached through the dialog. */
function* choices(el: AnyElm, tried: number[] = []): Generator<AnyElm> {
  const n = tried.length, info = el.getEditInfo(n);
  if (!info) { yield el; return; }
  if (!info.choices) { yield* choices(el, [...tried, -1]); return; }
  for (let c = 0; c < info.choices.length; c++) {
    if (el.validateEditChoice(n, c)) continue;
    const copy = Serializer.load(Serializer.dump([el]))[0] as AnyElm;
    copy.setEditChoice(n, c);
    yield* choices(copy, [...tried, c]);
  }
}
const totalOf = (el: AnyElm): { p: number; q: number } => (el.power.sum ? el.power.sum : { p: el.power, q: el.reactivePower() });

test("changing how a PQ load is typed keeps its power, and every form is saved and restored", () => {
  for (const type of ["ControlledImpedanceElm", "WyeLoadElm", "DeltaLoadElm"]) {
    const el = Serializer.load(`${type} 0 0 0 96 0`)[0] as AnyElm, three = type !== "ControlledImpedanceElm";
    const before = totalOf(el);
    let forms = 0;
    for (const other of choices(el)) {
      forms++;
      // the last choice, inductive or capacitive, is the only one that may change the power
      const now = totalOf(other);
      near(now.p, before.p, 1e-9, type); near(Math.abs(now.q), Math.abs(before.q), 1e-9, type);
      const text = Serializer.dump([other]);
      assert.equal(Serializer.dump(Serializer.load(text)), text);
      const undo = other.captureEditState()!;
      for (let n = 0; other.getEditInfo(n); n++) if (!other.getEditInfo(n)!.choices) other.setEditValue(n, 0.5);
      if (three) other.setEditChoice(0, 1);
      undo();
      assert.equal(Serializer.dump([other]), text); // a cancelled edit leaves no trace
    }
    assert.equal(forms, three ? 10 : 5); // (P+PF, S+PF: 2 types; P+Q) × (total, per phase)
  }
});

test("S + PF keeps the typed kVA; one phase may be empty; mixed phases stay in P + Q", () => {
  const single = Serializer.load("ControlledImpedanceElm 0 0 96 0 0 1000 1 1")[0] as AnyElm;
  single.setEditChoice(0, 2); single.setEditValue(1, 75000); single.setEditValue(2, 0.92);
  assert.equal(single.getEditInfo(1)!.value, 75000);
  near(single.power, 69000); assert.match(single.canvasValueText(), /75\.0*kVA/);
  assert.ok(single.validateEditValue(1, 0));

  const load = Serializer.load("WyeLoadElm 0 0 0 0 0")[0] as AnyElm;
  load.setEditChoice(0, 1); load.setEditChoice(1, 1); // per phase, P + Q: P, P, P, Q, Q, Q
  [[2, 5000], [3, 0], [4, 4000], [5, 1000], [6, 0], [7, -2000]].forEach(([n, v]) => load.setEditValue(n, v));
  assert.match(load.validateEditChoice(1, 0)!, /only P \+ Q/);
  load.setEditValue(7, 2000);
  assert.equal(load.validateEditChoice(1, 0), null);
  load.setEditChoice(1, 0);
  assert.deepEqual([0, 1, 2].map((i) => Math.round(load.power.phase(i).p)), [5000, 0, 4000]);
  near(load.power.phase(2).q, 2000);
  assert.equal(load.validateParameters(), null);
});
