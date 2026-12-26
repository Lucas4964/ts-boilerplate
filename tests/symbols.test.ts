import test from "node:test";
import assert from "node:assert/strict";
import "../src/elements/index";
import { ElementRegistry } from "../src/elements/ElementRegistry";
import type { SimElement } from "../src/elements/SimElement";

// The symbols are drawn on a recorder that keeps, in canvas coordinates, points along
// every stroke, the box of every text and the centre of every polarity mark.

type AnyElm = SimElement & Record<string, any>;
type P = [number, number];
interface Drawing { strokes: P[]; texts: { text: string; x: number; y: number; w: number; h: number }[]; marks: P[] }
const MARK = 3.2 + 0.6; // radius of the mark plus half its stroke
const distance = (a: P, b: P): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

function record(el: AnyElm): Drawing {
  const out: Drawing = { strokes: [], texts: [], marks: [] };
  let m = [1, 0, 0, 1, 0, 0], pen: P = [0, 0], start: P = [0, 0];
  const saved: number[][] = [];
  const world = ([x, y]: P): P => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  const line = (a: P, b: P): void => { for (let i = 0; i <= 50; i++) out.strokes.push(world([a[0] + ((b[0] - a[0]) * i) / 50, a[1] + ((b[1] - a[1]) * i) / 50])); };
  const arc = (x: number, y: number, r: number, from: number, to: number): void => {
    for (let i = 0; i <= 50; i++) { const t = from + ((to - from) * i) / 50; out.strokes.push(world([x + r * Math.cos(t), y + r * Math.sin(t)])); }
  };
  const transform = (a: number, b: number, c: number, d: number, e: number, f: number): void => {
    m = [m[0] * a + m[2] * b, m[1] * a + m[3] * b, m[0] * c + m[2] * d, m[1] * c + m[3] * d, m[0] * e + m[2] * f + m[4], m[1] * e + m[3] * f + m[5]];
  };
  const ctx = {
    beginPath() {}, stroke() {}, moveTo(x: number, y: number) { pen = start = [x, y]; }, lineTo(x: number, y: number) { line(pen, [x, y]); pen = [x, y]; },
    closePath() { line(pen, start); }, arc, strokeRect(x: number, y: number, w: number, h: number) { g.drawRect(x, y, w, h); },
  };
  const g: any = {
    ctx, transform, setColor() {}, setLineWidth() {}, setLineDash() {}, setLineCap() {}, setFontSize() {}, fillRect() {}, fillPolygon() {},
    save() { saved.push(m); }, restore() { m = saved.pop()!; }, translate(x: number, y: number) { transform(1, 0, 0, 1, x, y); },
    rotate(t: number) { transform(Math.cos(t), Math.sin(t), -Math.sin(t), Math.cos(t), 0, 0); },
    drawLine(x: number, y: number, x2: number, y2: number) { line([x, y], [x2, y2]); }, drawLineP(a: any, b: any) { line([a.x, a.y], [b.x, b.y]); },
    drawRect(x: number, y: number, w: number, h: number) { const c: P[] = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]]; c.forEach((p, i) => line(p, c[(i + 1) % 4])); },
    drawPolyline(xs: number[], ys: number[]) { for (let i = 1; i < xs.length; i++) line([xs[i - 1], ys[i - 1]], [xs[i], ys[i]]); },
    drawArc: arc, drawCircle(x: number, y: number, r: number) { arc(x, y, r, 0, 2 * Math.PI); }, fillCircle(x: number, y: number, r: number) { arc(x, y, r, 0, 2 * Math.PI); },
    measureWidth: (s: string) => 6.2 * s.length,
    drawString(text: string, x: number, y: number) { out.texts.push({ text, x, y: y - 9, w: 6.2 * text.length, h: 9 }); },
  };
  el.drawRefStar = (_: unknown, x: number, y: number) => { out.marks.push([x, y]); };
  el.draw(g);
  return out;
}
function make(type: string, x2: number, y2: number, fields: object = {}): AnyElm {
  const el = ElementRegistry.createByName(type, 0, 0)! as AnyElm;
  Object.assign(el, fields);
  el.setPosition(0, 0, x2, y2);
  return el;
}
function assertClear(mark: P, d: Drawing, label: string): void {
  const near = Math.min(...d.strokes.map((s) => distance(s, mark)));
  assert.ok(near > MARK, `${label}: mark ${near.toFixed(2)} from a stroke`);
  assert.ok(near < 9, `${label}: mark lost ${near.toFixed(2)} away`);
  for (const t of d.texts) {
    const dx = Math.max(t.x - mark[0], 0, mark[0] - t.x - t.w), dy = Math.max(t.y - mark[1], 0, mark[1] - t.y - t.h);
    assert.ok(Math.hypot(dx, dy) > 3, `${label}: mark touches "${t.text}"`);
  }
}

test("the polarity mark is beside the positive terminal and clear of symbol and text, at any size and angle", () => {
  const types = ["ResistorElm", "InductorElm", "CapacitorElm", "ControlledImpedanceElm", "OpenCircuitElm", "ACVoltageElm", "DCVoltageElm",
    "ACCurrentElm", "DCCurrentElm", "VCVSElm", "CCCSElm",
    ...["10 0.01 1e-4", "10 0.01 0", "0 0.01 1e-4", "10 0 1e-4", "10 0 0", "0 0.01 0", "0 0 1e-4", "0 0 0"].map((v) => "SeriesRLCElm 0 0 0 " + v)];
  for (const name of types) for (const length of [32, 48, 64, 96, 160]) {
    const [type, ...attributes] = name.split(" ");
    for (const [ux, uy] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]]) {
      const el = make(type, ux * length, uy * length), label = `${name} ${ux * length},${uy * length}`;
      if (attributes.length) el.applyDumpAttributes(attributes.map(Number));
      const d = record(el);
      assert.equal(d.marks.length, 1, label);
      assertClear(d.marks[0], d, label);
      const [plus, minus] = [el.getReferenceNode(), 1 - el.getReferenceNode()].map((n) => el.getPost(n));
      assert.ok(distance(d.marks[0], [plus.x, plus.y]) < distance(d.marks[0], [minus.x, minus.y]), label + ": wrong terminal");
    }
  }
});

test("transformers: marks on the dotted ends, coils joined to the terminals, winding names only when selected", () => {
  const sizes = [[64, 48], [32, 48], [16, 48], [96, 96], [160, 64], [-64, 48], [64, -48], [-96, -96], [64, 32]];
  for (const [type, names] of [["TransformerElm", ["1", "2"]], ["IdealTransformerElm", ["P", "S"]]] as [string, string[]][]) {
    for (const [w, h] of sizes) for (const orientation of [0, 1, 2, 3]) {
      const el = make(type, w, h, { orientation }), label = `${type} ${w}x${h} at ${orientation * 90}`;
      const posts = [0, 1, 2, 3].map((n): P => [el.getPost(n).x, el.getPost(n).y]);
      for (const selected of [false, true]) {
        el.selected = selected;
        const d = record(el);
        assert.equal(d.marks.length, 2, label);
        d.marks.forEach((mark, k) => {
          assertClear(mark, d, label);
          const own = distance(mark, posts[2 * k]);
          for (const n of [0, 1, 2, 3]) if (n !== 2 * k) assert.ok(own < distance(mark, posts[n]), `${label}: mark ${k} is not at terminal ${2 * k}`);
        });
        for (const post of posts) assert.ok(d.strokes.some((s) => distance(s, post) < 1e-9), label + ": loose terminal");
        assert.deepEqual(d.texts.map((t) => t.text).filter((t) => names.includes(t)), selected ? names : [], label);
        if (selected) names.forEach((name, k) => { // each name on the side of its own winding
          const t = d.texts.find((x) => x.text === name)!, at: P = [t.x + t.w / 2, t.y + t.h / 2];
          const side = (n: number): number => distance(at, posts[n]) + distance(at, posts[n + 1]);
          assert.ok(side(2 * k) < side(2 - 2 * k), `${label}: ${name} is beside the other winding`);
        });
      }
    }
  }
  // Ratio and nameplate data stay off the wires: above, or at the right when the terminals are above and below.
  for (const orientation of [0, 1, 2, 3]) for (const el of [make("IdealTransformerElm", 64, 48, { orientation }), make("TransformerElm", 64, 48, { orientation, byNameplate: true })]) {
    const posts = [0, 1, 2, 3].map((n) => el.getPost(n)), texts = record(el).texts;
    assert.equal(texts.length, el.byNameplate ? 2 : 1);
    for (const t of texts) assert.ok(orientation % 2 === 0 ? t.y + t.h < Math.min(...posts.map((p) => p.y)) : t.x > Math.max(...posts.map((p) => p.x)), t.text);
  }
  assert.ok(record(make("IdealTransformerElm", 64, 48, { ratio: 13800 / 220 })).texts.some((t) => t.text === "62.727:1"));
});

test("three-phase loads: terminals joined, letters by them and texts inside the body, clear of each other", () => {
  // the longest texts of each kind: a total, per phase, R L C, reactances, and a rated power
  const forms = { PQ: ["0 0 1 123456 0.9234", "1 1 1 1e5 -1e5 1e5 -1e5 1e5 -1e5"],
    RLC: ["0 0 0 123.456 0.123456 1.23456e-4", "0 0 1 123.456 0.123456 1.23456e-4", "0 1 0 1 0 0 0 0 0 0 0 1", "0 0 0 0 0 0", "1 13800 60 0 1 1 123456 -123456"] };
  for (const type of ["WyeLoadElm", "DeltaLoadElm", "WyeRLCElm", "DeltaRLCElm"]) for (const [w, h] of [[0, 0], [16, 16], [160, 96], [128, 160], [240, 240], [-64, -64]]) {
    for (const orientation of [0, 1, 2, 3]) for (const form of forms[type.endsWith("LoadElm") ? "PQ" : "RLC"]) {
      const el = make(type, w, h), label = `${type} ${w}x${h} at ${orientation * 90} (${form})`;
      el.applyDumpAttributes([orientation, ...form.split(" ").map(Number)]);
      el.setPoints();
      const d = record(el), wye = type.startsWith("Wye");
      const posts: P[] = el.getPostCountPoints().map((p) => [p.x, p.y]);
      assert.equal(posts.length, wye ? 4 : 3);
      for (const p of posts) {
        assert.ok(p[0] % 16 === 0 && p[1] % 16 === 0, `${label}: off the grid`);
        assert.ok(d.strokes.some((s) => distance(s, p) < 1e-6), `${label}: loose terminal`);
      }
      const center = (t: Drawing["texts"][0]): P => [t.x + t.w / 2, t.y + t.h / 2];
      [..."ABCN"].slice(0, posts.length).forEach((letter, n) => {
        const t = d.texts.find((x) => x.text === letter)!;
        assert.ok(distance(center(t), posts[n]) < 36, `${label}: ${letter} away from its terminal`);
      });
      assert.equal(d.texts.length, posts.length + 1 + el.valueLabels().length);
      // Strokes only leave clear every text: neither the box, nor the leads, nor the Y or Δ cross one.
      for (const t of d.texts) {
        assert.ok(!d.strokes.some(([x, y]) => x > t.x - 1 && x < t.x + t.w + 1 && y > t.y - 1 && y < t.y + t.h + 1), `${label}: "${t.text}" crossed`);
        const box = el.boundingBox;
        assert.ok(t.x > box.x && t.x + t.w < box.x + box.width && t.y > box.y && t.y + t.h < box.y + box.height, `${label}: "${t.text}" outside`);
        for (const u of d.texts) if (u !== t) {
          assert.ok(t.x + t.w <= u.x || u.x + u.w <= t.x || t.y + t.h <= u.y || u.y + u.h <= t.y, `${label}: "${t.text}" over "${u.text}"`);
        }
      }
    }
  }
});

test("three-phase transformer: marks on phase A, letters inside the body at any rotation", () => {
  for (const [w, h] of [[160, 160], [112, 96], [128, 112], [176, 80], [-160, 96]]) for (const orientation of [0, 1, 2, 3]) {
    const el = make("ThreePhaseTransformerElm", w, h, { orientation }), d = record(el), label = `3φ ${w}x${h} at ${orientation * 90}`;
    for (let n = 0; n < 6; n++) assert.ok(d.strokes.some((s) => distance(s, [el.getPost(n).x, el.getPost(n).y]) < 1e-6), `${label}: loose terminal ${n}`);
    d.marks.forEach((mark, k) => {
      assertClear(mark, d, label);
      const posts = [0, 1, 2, 3, 4, 5].map((n): P => [el.getPost(n).x, el.getPost(n).y]);
      assert.equal(posts.map((p) => distance(p, mark)).reduce((best, v, i, all) => (v < all[best] ? i : best), 0), 3 * k, label);
    });
    for (const [n, letter] of [..."ABCabc"].entries()) {
      const t = d.texts.find((x) => x.text === letter)!, at: P = [t.x + t.w / 2, t.y + t.h / 2], post = el.getPost(n);
      assert.ok(Math.min(...d.strokes.map((s) => distance(s, at))) > 4, `${label}: ${letter} on a line`);
      assert.ok(distance(at, [post.x, post.y]) < 36, `${label}: ${letter} away from its terminal`);
    }
  }
});
