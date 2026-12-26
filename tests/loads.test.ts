import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { Complex } from "../src/core/Complex";
import { SimulationManager } from "../src/core/SimulationManager";
import type { SimElement } from "../src/elements/SimElement";
import { Serializer } from "../src/io/Serializer";
import { PHASE_BAR, getRatingText } from "../src/util/format";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import { createImpedanceStudy } from "../src/util/impedanceStudy";
import { buildReport, reportCSV } from "../src/util/report";
import { shortCircuit } from "../src/util/shortCircuit";
import { Point } from "../src/geom/Point";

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

test("every element has a name and a type number of its own", () => {
  const all = ElementRegistry.list(), numbers = all.flatMap((def) => def.dumpType ?? []);
  assert.equal(new Set(all.map((def) => def.name)).size, all.length);
  assert.equal(new Set(numbers).size, numbers.length);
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

// --- series R-L-C ---------------------------------------------------------------

function transient(lines: string[], step: number): { engine: SimulationManager; elements: AnyElm[] } {
  const elements = Serializer.load(lines.join("\n")) as AnyElm[], engine = new SimulationManager();
  engine.maxTimeStep = step;
  engine.stepsPerFrame = 1;
  engine.analyzeCircuit(elements);
  engine.stampCircuit();
  return { engine, elements };
}
/** R, L and C as separate elements in series between two points; the ones that are 0 are left out. */
function separate([a, b]: number[][], [r, l, c]: number[], x: number): string[] {
  const parts = [r > 0 && `ResistorElm|0 ${r}`, l > 0 && `InductorElm|0 ${l}`, c > 0 && `CapacitorElm|0 ${c}`].filter((p) => p) as string[];
  const at = (i: number): number[] => (i === 0 ? a : i === parts.length ? b : [x, 400 + 48 * i]);
  return parts.map((p, i) => p.replace("|", ` ${at(i).join(" ")} ${at(i + 1).join(" ")} `));
}
const BRANCHES: Record<string, number[][]> = {
  "R-L-C": [[8, 0.03, 4e-4], [8, 0.03, 4e-4], [8, 0.03, 4e-4]],
  "each phase different": [[5, 0, 0], [3, 0.02, 0], [2, 0, 3e-4]],
  "L-C, L alone and C alone": [[0, 0.03, 1e-4], [0, 0.05, 0], [0, 0, 5e-5]],
  "one phase open": [[0, 0, 0], [6, 0.01, 0], [6, 0.01, 2e-4]],
};

test("three-phase RLC loads equal separate R, L and C in both modes", () => {
  for (const wye of [true, false]) for (const [name, rlc] of Object.entries(BRANCHES)) for (const n of wye ? ["solid", "impedance", "open"] as const : ["open"] as const) {
    const label = `${wye ? "wye" : "delta"} ${name}, N ${n}`, network = [...feeder(380, 0.05, 1e-3, 0.9), ...neutral(n)];
    const block = `${wye ? "WyeRLCElm" : "DeltaRLCElm"} 320 0 0 0 0 0 0 1 0 ${rlc.flat().join(" ")}`;
    // An ammeter in each line reads what the parts draw together, whatever is inside.
    const meters = [0, 1, 2].map((i) => `AmmeterElm 320 ${48 * i} 640 ${48 * i} 0`);
    const parts = rlc.flatMap((values, i) => separate([[640, 48 * i], wye ? POSTS[3] : [640, 48 * ((i + 1) % 3)]], values, 720 + 48 * i));
    const compare = (whole: AnyElm[], split: AnyElm[], relative: number, volts: "volts" | "voltsPhasor"): void => {
      const load = whole.at(-1)!, at = network.length, phasorMode = volts === "voltsPhasor";
      for (let i = 0; i < 3; i++) {
        const [got, expected, scale] = phasorMode
          ? [load.getPostCurrentPhasor(i), split[at + i].currentPhasor, 100]
          : [new Complex(load.getPostCurrent(i)), new Complex(split[at + i].current), 100];
        nearC(got, expected, scale, `${label}, ${volts}: line ${i}`, relative);
        const v = (x: any): Complex => (phasorMode ? x : new Complex(x));
        nearC(v(load[volts][i]), v(split[at + i][volts][0]), 220, `${label}, ${volts}: voltage ${i}`, relative);
      }
    };
    compare(phasor([...network, block]).elements, phasor([...network, ...meters, ...parts]).elements, 1e-6, "voltsPhasor");
    // A coil opened by a floating star point has only GMIN across it: skip that numerical case in transient.
    if (n === "open" && wye) continue;
    const a = transient([...network, block], 2e-5), b = transient([...network, ...meters, ...parts], 2e-5);
    for (let k = 0; k < 1500; k++) {
      a.engine.runCircuit(); b.engine.runCircuit();
      if (k % 100 === 3) compare(a.elements, b.elements, 1e-5, "volts");
    }
    assert.equal(a.engine.stopMessage, null, label);
  }
});

test("series RLC: the step response follows the exact solution", () => {
  const V = 100, h = 2e-6;
  const cases: [string, number[], (t: number) => number][] = [
    ["R-L", [10, 0.01, 0], (t) => (V / 10) * (1 - Math.exp((-t * 10) / 0.01))],
    ["R-C", [10, 0, 1e-4], (t) => (V / 10) * Math.exp(-t / 1e-3)],
    ["R-L-C", [4, 0.01, 1e-4], (t) => { const s = 4 / 0.02, w = Math.sqrt(1 / (0.01 * 1e-4) - s * s); return (V / (w * 0.01)) * Math.exp(-s * t) * Math.sin(w * t); }],
    ["L-C", [0, 0.01, 1e-4], (t) => V * Math.sqrt(1e-4 / 0.01) * Math.sin(t / Math.sqrt(0.01 * 1e-4))],
    ["R", [10, 0, 0], () => V / 10],
  ];
  for (const [name, rlc, exact] of cases) {
    const { engine, elements } = transient([`DCVoltageElm 0 0 96 0 0 ${V}`, "GroundElm 0 0 0 32 0", "GroundElm 192 0 192 32 0", `SeriesRLCElm 96 0 192 0 0 0 0 0 ${rlc.join(" ")}`], h);
    for (let k = 0; k < 5000; k++) {
      engine.runCircuit();
      const error = Math.abs(elements[3].current - exact(engine.time));
      assert.ok(error < 0.012, `${name}: error ${error} A at ${engine.time}`); // 0.1% of the largest current
    }
  }
});

test("series RLC: the transient settles into the phasor solution", () => {
  for (const type of ["WyeRLCElm", "DeltaRLCElm"]) {
    const lines = [...feeder(380, 0.1, 1e-3, 0.95), ...neutral("impedance"), `${type} 320 0 0 0 0 0 0 1 0 8 0.03 4e-4 5 0.01 0 6 0.02 8e-4`];
    const steady = phasor(lines).elements.at(-1)!, { engine, elements } = transient(lines, 1e-5), w = 2 * Math.PI * 60;
    for (let k = 0; k < 25000; k++) {
      engine.runCircuit();
      if (k < 24000 || k % 37) continue;
      for (let i = 0; i < steady.getPostCount(); i++) {
        const I = steady.getPostCurrentPhasor(i), expected = Math.SQRT2 * (I.re * Math.cos(w * engine.time) - I.im * Math.sin(w * engine.time));
        assert.ok(Math.abs(elements.at(-1)!.getPostCurrent(i) - expected) < 0.01, `${type} terminal ${i}: ${elements.at(-1)!.getPostCurrent(i)} instead of ${expected}`);
      }
    }
  }
});

test("an RLC load given by its rated power takes it at the rated voltage, and in proportion to V² otherwise", () => {
  const source = (line: number): string[] => [0, 1, 2].flatMap((i) => [
    `ACVoltageElm 0 ${48 * i} 320 ${48 * i} 0 ${line / Math.sqrt(3)} 60 ${(-2 * Math.PI * i) / 3}`, `GroundElm 0 ${48 * i} 0 ${48 * i + 16} 0`]);
  // 45 kVA at PF 0.92; a 50 kvar capacitor bank; 30 kW + 10 kvar unevenly shared
  const forms: [string, Complex][] = [["0 2 1 45000 0.92", new Complex(41400, 45000 * Math.sqrt(1 - 0.92 ** 2))], ["0 1 1 0 -50000", new Complex(0, -50000)],
    ["1 1 1 20000 5000 10000 0 0 5000", new Complex(30000, 10000)]];
  for (const type of ["WyeRLCElm", "DeltaRLCElm"]) for (const [form, s] of forms) for (const level of [1, 0.5]) {
    const { elements } = phasor([...source(380 * level), ...neutral("solid"), `${type} 320 0 0 0 0 0 1 380 60 ${form}`]), load = elements.at(-1)!;
    const taken = [0, 1, 2].reduce((sum, i) => sum.add(load.branchVoltagePhasor(i).mul(load.branchCurrentPhasor(i).conj())), Complex.ZERO);
    nearC(taken, s.scale(level * level), 50000, `${type} ${form} at ${level}`);
  }
  // textbook: 50 kvar at 13.8 kV is 0.696 µF per phase in wye, a third of it in delta
  const bank = (type: string): number => (Serializer.load(`${type} 0 0 0 0 0 0 1 13800 60 0 1 1 0 -50000`)[0] as AnyElm).spec.branch(0).c;
  near(bank("WyeRLCElm"), 50000 / (2 * Math.PI * 60 * 13800 ** 2), 1e-9);
  near(bank("DeltaRLCElm"), bank("WyeRLCElm") / 3, 1e-9);
});

test("changing how an RLC load is typed keeps its impedance, and every form is saved and restored", () => {
  const w = 2 * Math.PI * 60;
  const impedance = (el: AnyElm, i: number): Complex => { const { r, l, c } = el.spec.branch(i); return new Complex(r, w * l - (c > 0 ? 1 / (w * c) : 0)); };
  for (const type of ["SeriesRLCElm", "WyeRLCElm", "DeltaRLCElm"]) {
    const turn = type === "SeriesRLCElm" ? "" : "0 ";
    for (const start of ["0 0 0 7 0.02 0", "0 0 1 7 0.02 3e-4", "0 0 0 7 0 0", ...(turn ? ["0 1 0 7 0.02 0 5 0 0 3 0.01 2e-3"] : [])]) {
      const el = Serializer.load(`${type} 0 0 96 0 0 ${turn}${start}`)[0] as AnyElm;
      const phases = turn ? [0, 1, 2] : [0], z = phases.map((i) => impedance(el, i));
      // every form in which nothing asks for the phases to be made equal, or leading to be lagging
      let forms = 0;
      for (const other of choices(el)) {
        const same = phases.every((i) => impedance(other, i).sub(z[i]).abs() < 1e-9 * z[i].abs() + 1e-12);
        if (same) forms++;
        const text = Serializer.dump([other]);
        assert.equal(Serializer.dump(Serializer.load(text)), text);
        const undo = other.captureEditState()!;
        for (let n = 0; other.getEditInfo(n); n++) if (!other.getEditInfo(n)!.choices) other.setEditValue(n, 0.5);
        other.setEditChoice(0, 1); other.setEditChoice(0, 0);
        undo();
        assert.equal(Serializer.dump([other]), text);
      }
      assert.ok(forms >= 4, `${type} ${start}: ${forms} forms keep the impedance`);
    }
  }
  // typed as reactances: what is typed is what is read back, and 0 takes the element away
  const el = Serializer.load("WyeRLCElm 0 0 0 0 0")[0] as AnyElm;
  el.setEditChoice(2, 1); el.setEditValue(3, 2); el.setEditValue(4, 5); el.setEditValue(5, 8);
  assert.deepEqual([3, 4, 5].map((n) => el.getEditInfo(n)!.value), [2, 5, 8]);
  nearC(impedance(el, 1), new Complex(2, -3), 5);
  el.setEditValue(5, 0);
  assert.equal(el.spec.branch(2).c, 0);
  assert.ok(el.validateEditValue(3, -1));
  assert.throws(() => Serializer.load("SeriesRLCElm 0 0 96 0 0 0 0 0 -5 0 0"));
});

test("an open RLC branch joins nothing, and lossless resonance is refused with a clear message", () => {
  const open = phasor(["ACVoltageElm 0 0 96 0 0 100 60 0", "GroundElm 0 0 0 32 0", "SeriesRLCElm 96 0 192 0 0 0 0 0 0 0 0", "ResistorElm 192 0 192 96 0 5", "GroundElm 192 96 192 128 0"]);
  assert.equal(open.elements[2].currentPhasor.abs(), 0);
  assert.ok(open.elements[3].voltsPhasor[0].abs() < 1e-9);
  const c = 1 / ((2 * Math.PI * 60) ** 2 * 0.01);
  const line = (r: number): string[] => ["ACVoltageElm 0 0 96 0 0 100 60 0", "GroundElm 0 0 0 32 0", `SeriesRLCElm 96 0 192 0 0 0 0 0 ${r} 0.01 ${c}`, "GroundElm 192 0 192 32 0"];
  assert.match(phasor(line(0)).engine.stopMessage!, /resonates exactly/);
  const damped = phasor(line(0.5));
  assert.equal(damped.engine.stopMessage, null);
  near(damped.elements[2].currentPhasor.abs(), 200, 1e-9);
});

test("values in a block read as on a nameplate, whatever the decimal places of the results", () => {
  const cases: [number, string, string][] = [[75000, "VA", "75kVA"], [13800, "V", "13.8kV"], [380, "V", "380V"], [-300000, "var", "-300kvar"], [0, "W", "0W"],
    [1.23456e-4, "F", "123.46µF"], [0.01, "H", "10mH"], [999999, "W", "1MW"], [1e12, "W", "1000GW"], [2.2e-15, "F", "0.0022pF"], [1, "Ω", "1Ω"], [1000, "Ω", "1kΩ"]];
  for (const [v, unit, expected] of cases) assert.equal(getRatingText(v, unit), expected);
  const labels = (line: string): string[] => (Serializer.load(line)[0] as AnyElm).valueLabels();
  assert.deepEqual(labels("WyeLoadElm 0 0 0 0 0 0 0 2 1 45000 0.92"), ["45kVA", "PF 0.92"]);
  assert.deepEqual(labels("DeltaLoadElm 0 0 0 0 0 0 1 1 1 1e4 1e3 1e4 1e3 1e4 1e3"), ["30kW", "3kvar", "per phase"]);
  assert.deepEqual(labels("DeltaRLCElm 0 0 0 0 0 0 1 13800 60 0 1 1 0 -50000"), ["-50kvar", "at 13.8kV"]);
  assert.deepEqual(labels("WyeRLCElm 0 0 0 0 0 0 0 0 0 8 0.03 0"), ["R 8Ω", "L 30mH"]);
});

// --- studies ----------------------------------------------------------------------

const ALL = ["WyeLoadElm 320 0 0 0 0 0 1 0 1 20000 0.9 8000 0.95 3000 1", "DeltaLoadElm 320 0 0 0 0 0 0 0 1 9000 0.92",
  "WyeRLCElm 320 0 0 0 0 0 0 1 0 8 0.03 0 12 0 0 20 0.01 8e-4", "DeltaRLCElm 320 0 0 0 0 0 1 380 60 0 1 1 0 -6000"];

test("report: one row per three-phase load, with line voltage, highest current and worst phase", () => {
  for (const kind of ["solid", "impedance"] as const) {
    const { elements } = phasor([...feeder(380, 0.05, 1e-4, 0.99), ...neutral(kind), ...ALL]), report = buildReport(elements, 60), blocks = elements.slice(-4);
    assert.ok(report.valid && report.imbalance < 1e-9, `balance ${report.imbalance}`);
    assert.deepEqual(report.loads.map((r) => r.id), ["LOAD1", "LOAD2", "LOAD3", "LOAD4"]);
    assert.deepEqual(report.unsupplied, []);
    const bus = (n: number): string => report.buses.find((b) => b.point.x === POSTS[n][0] && b.point.y === POSTS[n][1])!.id;
    const [a, b, c] = blocks[0].voltsPhasor, line = (a.sub(b).abs() + b.sub(c).abs() + c.sub(a).abs()) / 3;
    // Without load there is no drop: the reference of each phase is its source.
    const sources = [380, 380 * 0.99, 380].map((v) => v / Math.sqrt(3));
    blocks.forEach((el, i) => {
      const row = report.loads[i], wye = el.getType().startsWith("Wye"), phases = [bus(0), bus(1), bus(2)].join(", ");
      assert.equal(row.at, phases + (wye && kind === "impedance" ? " - " + bus(3) : ""));
      near(row.voltage, line, 1e-12);
      near(row.current, Math.max(...[0, 1, 2].map((p) => el.getPostCurrentPhasor(p).abs())), 1e-12);
      const s = [0, 1, 2].reduce((sum, k) => sum.add(el.branchVoltagePhasor(k).mul(el.branchCurrentPhasor(k).conj())), Complex.ZERO);
      nearC(row.power, s, 20000, row.id);
      assert.equal(row.canChangeRole, false);
      if (wye) {
        near(row.drop!, Math.max(...[0, 1, 2].map((k) => (1 - el.branchVoltagePhasor(k).abs() / sources[k]) * 100)), 1e-6, row.id);
        near(row.reference!, ((sources[0] + sources[1] + sources[2]) / 3) * Math.sqrt(3), 1e-9);
      } else assert.ok(Math.abs(row.reference! - 380) < 3 && row.drop! > 0);
    });
    near(report.consumed.re, 31000 + 9000 + report.loads[2].power.re, 1e-9);
    assert.equal(reportCSV(report).split("LOADS;")[1].trim().split("\r\n").length, 5);
  }
});

test("report: a floating star point uses the line voltages, and loads left out are named", () => {
  const { elements } = phasor([...feeder(380), "WyeRLCElm 320 0 0 0 0 0 0 0 0 8 0.03 0", "WyeLoadElm 800 0 0 0 0", "ControlledImpedanceElm 800 400 896 400 0 1000 1 1"]);
  const report = buildReport(elements, 60);
  near(report.loads[0].reference!, 380, 1e-9);
  near(report.loads[0].drop!, (1 - report.loads[0].voltage / 380) * 100, 1e-6);
  assert.ok(report.valid);
  assert.deepEqual(report.unsupplied, ["LOAD2", "LOAD3"]);
  assert.ok(report.imbalance < 1e-6);
});

test("report: a series RLC element counts as a line or as a load, by its voltage", () => {
  const { elements } = phasor(["ACVoltageElm 0 0 96 0 0 220 60 0", "GroundElm 0 0 0 32 0", "SeriesRLCElm 96 0 192 0 0 0 0 0 0.2 5e-4 0", "SeriesRLCElm 192 0 192 96 0 0 0 0 10 0.01 0", "GroundElm 192 96 192 128 0"]);
  const report = buildReport(elements, 60);
  assert.deepEqual([report.sections.map((r) => r.id), report.loads.map((r) => r.id)], [["RLC1"], ["RLC2"]]);
  assert.ok(report.loads[0].canChangeRole && report.sections[0].canChangeRole);
  assert.ok(report.imbalance < 1e-9);
});

test("short circuit: ignoring constant power leaves out every such load, and R, L, C always take part", () => {
  const at = [0, 1, 2].map((i) => new Point(POSTS[i][0], POSTS[i][1])), zf = Complex.ZERO, network = [...feeder(380), ...neutral("solid")];
  const run = (lines: string[], loads: "ignored" | "impedance") => shortCircuit(Serializer.load([...network, ...lines].join("\n")), 60, at, { faultImpedance: zf, voltageFactor: 1, loads });
  const same = (a: ReturnType<typeof run>, b: ReturnType<typeof run>): void => a.forEach((fault, i) => near(fault.current, b[i].current, 1e-8, fault.name));
  const single = "ControlledImpedanceElm 320 0 448 48 0 9200 0.92 1 2 0 10000"; // typed as S + PF
  same(run([ALL[0], ALL[1], single], "ignored"), run([], "ignored"));
  // In a bolted fault at its own bus an impedance does not change the current, E/Zs, but it is part of Zth.
  const rlc = run(["DeltaRLCElm 320 0 0 0 0 0 0 0 0 30 0 0"], "ignored")[0], bare = run([], "ignored")[0], zs = bare.impedance!;
  near(rlc.current, bare.current, 1e-8);
  nearC(rlc.impedance!, zs.scale(10).div(zs.add(new Complex(10))), zs.abs()); // 30 Ω in delta = 10 Ω per phase
  // as impedances: the block and its three single-phase parts give the same
  const parts = [[8000, 3000], [5000, 0], [2000, -1000]];
  for (const wye of [true, false]) {
    same(run([`${wye ? "WyeLoadElm" : "DeltaLoadElm"} 320 0 0 0 0 0 1 1 1 ${parts.flat().join(" ")}`], "impedance"),
      run(parts.map(([p, q], i) => `ControlledImpedanceElm ${ends(wye, i).flat().join(" ")} 0 ${p} 1 1 1 ${q}`), "impedance"));
  }
  // a load still to be wired does not get in the way
  same(run(["DeltaLoadElm 800 0 0 0 0"], "impedance"), run([], "impedance"));
});

test("impedance study: three-phase constant-power loads become R-L-C blocks with the same solution", () => {
  for (const orientation of [0, 1, 2, 3]) {
    const loads = [`WyeLoadElm 320 0 0 0 0 0 1 1 1 20000 5000 8000 -3000 0 0`, "DeltaLoadElm 320 0 0 0 0 0 0 2 1 9000 0.92", `DeltaLoadElm 1600 0 0 0 0 ${orientation} 0 0 1 3000 0.8`];
    const posts = (Serializer.load(loads[2])[0] as AnyElm).getPostCountPoints();
    const wires = posts.map((p, i) => `ResistorElm 320 ${48 * i} ${p.x} ${p.y} 0 0.1`);
    const { elements } = phasor([...feeder(380), ...neutral("impedance"), ...wires, ...loads]);
    const study = createImpedanceStudy(elements, 60), blocks = study.elements.slice(-3) as AnyElm[];
    assert.deepEqual(blocks.map((el) => el.getType()), ["WyeRLCElm", "DeltaRLCElm", "DeltaRLCElm"]);
    const solved = phasor([Serializer.dump(study.elements)]).elements.slice(-3);
    solved.forEach((el, k) => {
      const before = elements.at(k - 3)!;
      assert.deepEqual(el.getPostCountPoints(), before.getPostCountPoints());
      for (let p = 0; p < el.getPostCount(); p++) nearC(el.getPostCurrentPhasor(p), before.getPostCurrentPhasor(p), 100, `${el.getType()} terminal ${p}`, 1e-7);
    });
    assert.deepEqual(blocks[0].spec.branch(2), { r: 0, l: 0, c: 0 }); // the phase without power stays open
  }
  // On a balanced network a load given as a total stays given once for all phases, also
  // behind a transformer, whose floating windings leave the phases equal only to 1e-8.
  const transformer = [0, 1, 2].flatMap((i) => [`ACVoltageElm 0 ${48 * i} 96 ${48 * i} 0 7967.43 60 ${(-2 * Math.PI * i) / 3}`, `GroundElm 0 ${48 * i} 0 ${48 * i + 16} 0`,
    `WireElm 224 ${48 * i} 320 ${48 * i} 0`]).concat("ThreePhaseTransformerElm 96 0 224 96 0 1 4 0.999 2 1 1 0 1 75000 13800 380 3.5 1.5 2.7 60");
  for (const type of ["WyeLoadElm", "DeltaLoadElm"]) for (const supply of [feeder(380), transformer]) {
    const { elements } = phasor([...supply, ...neutral("solid"), type + " 320 0 0 0 0 0 0 2 1 9000 0.92"]);
    assert.match(createImpedanceStudy(elements, 60).elements.at(-1)!.getInfoPhasor().join("\n"), /in each phase/);
  }
  const loose = phasor([...feeder(380), ...neutral("solid"), ALL[0], "DeltaLoadElm 800 0 0 0 0"]).elements;
  assert.throws(() => createImpedanceStudy(loose, 60), /no source reaches it/);
});

test("the panel puts each phase in its own column, with the power factor of each one", () => {
  const rows = (el: AnyElm): Map<string, string[]> => new Map(el.getInfoPhasor().filter((line: string) => line.includes(PHASE_BAR)).map((line: string) => {
    const cells = line.split(PHASE_BAR), label = cells[0].split(" ")[0];
    return [label, [cells[0].slice(label.length), ...cells.slice(1)].map((c) => c.trim())];
  }));
  /** Every rule stands at the same place in all the rows of a panel. */
  const assertAligned = (lines: string[], label: string): void => {
    const bars = lines.filter((line) => line.includes(PHASE_BAR)).map((line) => line.split(PHASE_BAR).slice(0, 3).map((cell) => cell.length).slice(0, 2).join());
    assert.ok(bars.length > 1 && bars.every((b) => b === bars[0]), label + "\n" + lines.join("\n"));
  };
  // Three phases of the same power at PF 0.92, 0.85 and 0.77, then a capacitive and a purely reactive one.
  const wye = phasor([...feeder(220), ...neutral("solid"), "WyeLoadElm 320 0 0 0 0 0 1 0 1 3000 0.92 3000 0.85 3000 0.77"]).elements.at(-1)!;
  assert.deepEqual(rows(wye).get("PF"), ["A 0.9200 lag", "B 0.8500 lag", "C 0.7700 lag"]);
  assert.deepEqual(rows(wye).get("Target"), ["A 3.0000kW PF 0.9200", "B 3.0000kW PF 0.8500", "C 3.0000kW PF 0.7700"]);
  assert.equal(rows(wye).get("I")!.length, 4);
  const delta = phasor([...feeder(220), "DeltaLoadElm 320 0 0 0 0 0 1 1 1 3000 -4000 3000 0 0 0"]).elements.at(-1)!;
  assert.deepEqual(rows(delta).get("PF"), ["A-B 0.6000 lead", "B-C 1.0000", "C-A -"]);
  // A total is the same in every phase, so it stays in one line; so does the power factor of the whole load.
  const total = phasor([...feeder(220), "DeltaLoadElm 320 0 0 0 0 0 0 0 1 5000 0.92"]).elements.at(-1)!;
  assert.equal(rows(total).has("Target"), false);
  assert.match(total.getInfoPhasor().join("\n"), /^Target: 5\.0000 kW @ PF 0\.9200 inductive in total$/m);
  assert.match(total.getInfoPhasor().join("\n"), /^Total: .*PF = 0\.9200 lag$/m);
  // R, L and C in rows of their own when the phases differ: 30 + j40 Ω is PF 0.6.
  const rlc = phasor([...feeder(220), ...neutral("solid"), "WyeRLCElm 320 0 0 0 0 0 0 1 1 30 " + 40 / (120 * Math.PI) + " 0 10 0 0 0 0 0"]).elements.at(-1)!;
  assert.deepEqual(rows(rlc).get("R"), ["A 30.0000Ω", "B 10.0000Ω", "C open"]);
  assert.deepEqual(rows(rlc).get("XL"), ["A 40.0000Ω", "B -", "C open"]);
  assert.equal(rows(rlc).has("XC"), false);
  assert.deepEqual(rows(rlc).get("PF"), ["A 0.6000 lag", "B 1.0000", "C -"]);
  const bank = phasor([...feeder(220), "DeltaRLCElm 320 0 0 0 0 0 0 0 0 0 0 0.0001"]).elements.at(-1)!;
  assert.deepEqual(rows(bank).get("P"), ["A-B 0.0000W", "B-C 0.0000W", "C-A 0.0000W"]);
  assert.deepEqual(rows(bank).get("PF"), ["A-B 0.0000 lead", "B-C 0.0000 lead", "C-A 0.0000 lead"]);
  const transformer = phasor([...feeder(220), "ThreePhaseTransformerElm 320 0 448 96 0"]).elements.at(-1)!;
  for (const [name, el] of Object.entries({ wye, delta, total, rlc, transformer })) {
    assertAligned(el.getInfoPhasor(), name);
    if (name !== "wye" && name !== "delta" && name !== "total") assertAligned(el.getInfo(), name + ", transient");
  }
});
