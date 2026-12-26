import test from "node:test";
import assert from "node:assert/strict";
import { GridRenderer } from "../src/ui/GridRenderer";
import type { GridViewport } from "../src/ui/GridRenderer";
import { UIManager } from "../src/ui/UIManager";
import { DEFAULT_DISPLAY_SETTINGS, phaseTable, setDisplaySettings } from "../src/util/format";
import { ACVoltageElm } from "../src/elements/ACVoltageElm";

function withGlobals(values: Record<string, unknown>, action: () => void): void {
  const previous = Object.fromEntries(Object.keys(values).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  try { action(); } finally {
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
}

function gridHarness(patternAvailable = true) {
  const tiles: any[] = [];
  const patterns: any[] = [];
  const fills: number[][] = [];
  const dots: number[][] = [];
  const stack: unknown[] = [];
  let attempts = 0;
  const ctx: any = {
    fillStyle: "original",
    save() { stack.push(this.fillStyle); },
    restore() { this.fillStyle = stack.pop(); },
    fillRect: (...args: number[]) => fills.push(args),
    createPattern(tile: any, repeat: string) {
      attempts++;
      assert.equal(repeat, "repeat");
      if (!patternAvailable) return null;
      const pattern: any = { size: tile.width, setTransform(matrix: any) { this.matrix = matrix; } };
      patterns.push(pattern);
      return pattern;
    },
  };
  const document = { createElement(name: string) {
    assert.equal(name, "canvas");
    const tile = { width: 0, height: 0, getContext: () => ({ fillRect: (...args: number[]) => dots.push(args) }) };
    tiles.push(tile);
    return tile;
  } };
  return { ctx, document, patterns, tiles, fills, dots, get attempts() { return attempts; } };
}

const view: GridViewport = { scale: 0.4, dpr: 2, step: 16, left: -37.5, top: -12.5, width: 1200, height: 800 };

test("grid caches one pattern across pan and resize, invalidating zoom, DPR and spacing", () => {
  const h = gridHarness();
  withGlobals({ document: h.document }, () => {
    const grid = new GridRenderer();
    grid.draw(h.ctx, view);
    assert.equal(h.attempts, 1);
    assert.equal(h.fills.length, 1);
    assert.deepEqual(h.fills[0], [view.left, view.top, view.width, view.height]);
    assert.equal(h.ctx.fillStyle, "original");
    for (let i = 0; i < 100; i++) {
      grid.draw(h.ctx, { ...view, left: -37.5 - i, top: i - 12.5, width: 800 + i });
    }
    assert.equal(h.attempts, 1);
    for (const patch of [{ scale: 1.1 }, { dpr: 1 }, { step: 32 }, {}]) {
      grid.draw(h.ctx, { ...view, ...patch });
    }
    assert.equal(h.attempts, 5);
    assert.equal(h.tiles.length, 1);
    const before = h.fills.length;
    grid.draw(h.ctx, { ...view, scale: 0.25 });
    assert.equal(h.fills.length, before);
    assert.equal(h.attempts, 5);
  });
});

test("grid pattern keeps exact world spacing and one CSS-pixel dots at fractional zoom and DPR", () => {
  const h = gridHarness();
  withGlobals({ document: h.document }, () => {
    const grid = new GridRenderer();
    for (const scale of [0.375, 0.4, 1 / 1.1, 1, 1.1, 4]) {
      for (const dpr of [1, 1.25, 2, 3]) {
        for (const step of [16, 32]) {
          grid.draw(h.ctx, { ...view, scale, dpr, step });
          const { matrix, size } = h.patterns.at(-1);
          const dot = h.dots.at(-1)!;
          assert.ok(Math.abs(size * matrix.a - step) < 1e-12);
          assert.ok(Math.abs(dot[2] * matrix.a * scale - 1) < 1e-12);
          assert.ok(Math.abs(dot[3] * matrix.d * scale - 1) < 1e-12);
          assert.deepEqual([matrix.b, matrix.c, matrix.e, matrix.f], [0, 0, 0, 0]);
          assert.equal(size, Math.ceil(step * scale * dpr));
        }
      }
    }
  });
});

test("grid falls back to visible dots when pattern creation fails without retrying every frame", () => {
  const h = gridHarness(false);
  withGlobals({ document: h.document }, () => {
    const grid = new GridRenderer();
    const small = { ...view, left: -19, top: -3, width: 32, height: 16 };
    grid.draw(h.ctx, small);
    assert.deepEqual(h.fills, [
      [-32, -16, 2.5, 2.5], [-32, 0, 2.5, 2.5],
      [-16, -16, 2.5, 2.5], [-16, 0, 2.5, 2.5],
      [0, -16, 2.5, 2.5], [0, 0, 2.5, 2.5],
    ]);
    assert.equal(h.ctx.fillStyle, "original");
    grid.draw(h.ctx, small);
    assert.equal(h.attempts, 1);
  });
});

function panelHarness() {
  let mutations = 0;
  let heightReads = 0;
  let height = 24;
  class Node {
    private text = "";
    className = "";
    children: Node[] = [];
    parent: Node | null = null;
    style = new Proxy({ display: "", bottom: "", width: "" }, {
      set(target, key: "display" | "bottom" | "width", value) { mutations++; target[key] = value; return true; },
    });
    get textContent() { return this.text; }
    set textContent(value) { mutations++; this.text = value; this.children = []; }
    get offsetHeight() { heightReads++; return height; }
    appendChild(row: Node) { mutations++; this.children.push(row); row.parent = this; }
    remove() { mutations++; this.parent!.children = this.parent!.children.filter(row => row !== this); this.parent = null; }
  }
  let lines = ["Resistor", "R = 1.0000 kOhm"];
  let selected: any = { getInfoPhasor: () => lines, getInfo: () => ["Resistor", "I = 1 A"] };
  const sim: any = {
    infobarEl: new Node(), infopanelEl: new Node(),
    sim: { analysisMode: "phasor", analysisFrequency: 60, stopMessage: null, time: 0, badConnections: [] },
    mouse: {}, commands: { repeatLabel: null }, scale: 1, elmList: [], mouseMode: "select", simRunning: false,
    getSelected: () => selected, operatingFrequency: () => 0,
  };
  return {
    sim, document: { createElement: () => new Node() },
    setLines: (value: string[]) => lines = value,
    deselect: () => selected = null,
    select: () => selected = { getInfoPhasor: () => lines, getInfo: () => ["Resistor", "I = 1 A"] },
    setHeight: (value: number) => height = value,
    resetMutations: () => mutations = 0,
    get mutations() { return mutations; }, get heightReads() { return heightReads; },
  };
}

test("info panel reuses rows and makes no DOM writes or layout reads for unchanged information", () => {
  const h = panelHarness();
  withGlobals({ document: h.document }, () => {
    setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
    const ui: any = new UIManager(h.sim);
    ui.updateInfobar();
    const originalRows = [...h.sim.infopanelEl.children];
    h.resetMutations();
    for (let i = 0; i < 100; i++) ui.updateInfobar();
    assert.equal(h.mutations, 0);
    assert.equal(h.heightReads, 0);
    h.setLines(["Resistor", "R = 2.0000 kOhm"]);
    ui.updateInfobar();
    assert.equal(h.mutations, 1);
    assert.deepEqual(h.sim.infopanelEl.children, originalRows);
    h.setLines(["AC Source", "V = 100 V", "I = 10 A", "Zin = unavailable (invalid operating point)"]);
    ui.updateInfobar();
    assert.equal(h.sim.infopanelEl.children.length, 5);
    assert.equal(h.sim.infopanelEl.children[0], originalRows[0]);
    assert.equal(originalRows[0].className, "ip-title");
    assert.ok(h.sim.infopanelEl.children.slice(1).every((row: any) => row.className === "ip-row"));
    h.sim.sim.analysisFrequency = 50;
    ui.updateInfobar();
    assert.match(h.sim.infobarEl.textContent, /50\.0000 Hz/);
    assert.equal(h.sim.infopanelEl.children[4].textContent, "fo = 50.0000 Hz");
    setDisplaySettings({ decimalPlaces: 2 }, false);
    ui.updateInfobar();
    assert.equal(h.sim.infopanelEl.children[4].textContent, "fo = 50.00 Hz");
    h.sim.sim.stopMessage = "Solver failed";
    ui.updateInfobar();
    assert.match(h.sim.infobarEl.textContent, /Solver failed/);
    h.sim.sim.stopMessage = null;
    h.sim.sim.analysisMode = "transient";
    ui.updateInfobar();
    assert.equal(h.sim.infopanelEl.children.length, 2);
    assert.equal(h.sim.infopanelEl.children[1].textContent, "I = 1 A");
    h.sim.sim.time = 0.2;
    ui.updateInfobar();
    assert.match(h.sim.infobarEl.textContent, /200\.00 ms/);
    h.deselect();
    ui.updateInfobar();
    assert.equal(h.sim.infopanelEl.style.display, "none");
    h.resetMutations();
    ui.updateInfobar();
    assert.equal(h.mutations, 0);
    h.select();
    ui.updateInfobar();
    assert.equal(h.sim.infopanelEl.style.display, "block");
    assert.equal(h.sim.infopanelEl.children[0], originalRows[0]);
    setDisplaySettings(DEFAULT_DISPLAY_SETTINGS, false);
  });
});

test("a row with one value per phase becomes cells, and only what changes is written", () => {
  const h = panelHarness();
  withGlobals({ document: h.document }, () => {
    const ui: any = new UIManager(h.sim), tags = ["A", "B", "C"];
    const show = (...values: string[]): any => {
      h.setLines(["3φ Wye Load", ...phaseTable([{ label: "V", tags, values }])]);
      h.resetMutations();
      ui.updateInfobar();
      return h.sim.infopanelEl.children[1];
    };
    const row = show("127.0000∠0.0000°", "127.0000∠-120.0000°", "9.0000");
    assert.equal(row.className, "ip-row ip-phases");
    assert.deepEqual(row.children.map((c: any) => c.textContent), ["V  A 127.0000∠0.0000°", "B 127.0000∠-120.0000°", "C 9.0000    "]);
    assert.deepEqual(row.children.map((c: any) => c.style.width), ["21ch", "21ch", "12ch"]);
    const cells = [...row.children];
    show("127.0000∠0.0000°", "127.0000∠-120.0000°", "9.0000");
    assert.equal(h.mutations, 0);
    show("127.0000∠0.0000°", "126.0000∠-120.0000°", "9.0000");
    assert.equal(h.mutations, 1);
    assert.deepEqual(row.children, cells);
    // The same row then holds plain text, and cells again.
    h.setLines(["Resistor", "R = 1 Ω"]);
    ui.updateInfobar();
    assert.deepEqual([row.className, row.textContent, row.children.length], ["ip-row", "R = 1 Ω", 0]);
    assert.equal(show("1", "2", "3").children.length, 3);
  });
});

test("the AC sign is one upright period, centred in the circle, whatever the source's orientation", () => {
  for (const [x2, y2] of [[160, 0], [-160, 0], [0, 160], [0, -160], [160, 160]]) {
    const source = new ACVoltageElm(0, 0);
    source.setPosition(0, 0, x2, y2);
    let circle: number[] = [], xs: number[] = [], ys: number[] = [];
    const g: any = new Proxy({
      drawCircle: (...args: number[]) => { circle = args; },
      drawPolyline: (px: number[], py: number[]) => { xs = px; ys = py; },
      measureWidth: () => 0,
    }, { get: (target: any, key) => target[key] ?? (() => undefined) });
    source.draw(g);
    const [cx, cy, r] = circle, n = xs.length - 1;
    assert.ok(xs.every((x, i) => i === 0 || x > xs[i - 1]), "drawn left to right");
    assert.ok(Math.abs((xs[0] + xs[n]) / 2 - cx) < 1e-9);
    for (const i of [0, n / 2, n]) assert.ok(Math.abs(ys[i] - cy) < 1e-9, "zero crossings on the axis");
    assert.ok(ys[n / 4] < cy && ys[(3 * n) / 4] > cy, "positive half first"); // y grows downwards
    for (let i = 0; i <= n; i++) {
      assert.ok(Math.abs(ys[i] + ys[n - i] - 2 * cy) < 1e-9, "both halves equal");
      assert.ok(Math.hypot(xs[i] - cx, ys[i] - cy) < 0.7 * r, "inside the circle");
    }
  }
});

test("panel position follows infobar resize notifications, not the render loop", () => {
  const h = panelHarness();
  let resize!: () => void, frame!: () => void;
  const observers = new Map<unknown, () => void>();
  withGlobals({
    document: h.document,
    requestAnimationFrame: (callback: () => void) => { frame = callback; return 0; },
    window: { addEventListener(event: string, callback: () => void) { assert.equal(event, "resize"); resize = callback; } },
    ResizeObserver: class {
      constructor(private callback: () => void) {}
      observe(node: unknown) { observers.set(node, this.callback); }
    },
  }, () => {
    const ui: any = new UIManager(h.sim);
    h.sim.canvas = {};
    let sized = 0;
    ui.setCanvasSize = () => { sized++; ui.canvasResized = false; };
    ui.updateCircuit = () => {};
    ui.init();
    const notify = observers.get(h.sim.infobarEl)!;
    // a status bar of two lines takes height from the canvas, which follows in the next frame, once
    frame();
    assert.equal(sized, 1);
    observers.get(h.sim.canvas)!();
    assert.equal(sized, 1);
    frame(); frame();
    assert.equal(sized, 2);
    assert.equal(h.sim.infopanelEl.style.bottom, "36px");
    for (let i = 0; i < 10; i++) ui.updateInfobar();
    assert.equal(h.heightReads, 1);
    h.setHeight(56);
    notify();
    assert.equal(h.sim.infopanelEl.style.bottom, "68px");
    h.resetMutations();
    notify();
    assert.equal(h.mutations, 0);
    h.setHeight(24);
    resize();
    assert.equal(h.sim.infopanelEl.style.bottom, "36px");
  });
});
