import { SimElement } from "./SimElement";
import { LoadElm } from "./LoadElm";
import { Graphics } from "../ui/Graphics";
import { Point, rotateAround } from "../geom/Point";
import { Complex } from "../core/Complex";
import { compactPolar, getShortUnitText, getUnitText, phaseTable, powerFactorText } from "../util/format";
import type { PhaseRow } from "../util/format";

const GRID = 16;
const LEAD = 22; // from a terminal to the body
const ROWS = 96; // between terminals A and C: the default of the three-phase transformer, so wires run straight
const LINE = 12; // height of a line of text

/**
 * Three-phase load as a single block: terminals A, B, C on one side and, in a wye,
 * the neutral N on the other. It holds three branches, one per phase to N (wye) or
 * between phases (delta: A-B, B-C, C-A); subclasses say what each branch is.
 */
export abstract class ThreePhaseLoadElm extends LoadElm {
  orientation = 0; // quarter turns clockwise; x..y2 keep the upright footprint
  private posts: Point[] = [];
  private upright: Point[] = []; // the posts before turning
  private pivot = new Point();
  private neutralIsOpen = false;
  private leadCounts = [0, 0, 0, 0];

  constructor(x: number, y: number, readonly wye: boolean) {
    super(x, y);
  }

  /** Short name of the kind of branch, drawn in the block. */
  protected abstract kind(): string;
  /** Up to three short lines with the values, drawn in the block. */
  protected abstract valueLabels(): string[];
  protected abstract describe(): string[];
  /** What was typed for each phase, when they differ; it heads the table of the info panel. */
  protected abstract givenRows(): PhaseRow[];
  /** Current of branch `i`, from its first end to its second. */
  protected abstract branchCurrent(i: number): number;
  protected abstract branchCurrentPhasor(i: number): Complex;

  // --- connection -------------------------------------------------------------

  override getPostCount(): number {
    return this.wye ? 4 : 3;
  }
  override getPost(n: number): Point {
    return this.posts[n];
  }
  /** Local terminals joined by branch `i`. */
  branchEnds(i: number): [number, number] {
    return this.wye ? [i, 3] : [i, (i + 1) % 3];
  }
  protected get tags(): string[] {
    return this.wye ? ["A", "B", "C"] : ["A-B", "B-C", "C-A"];
  }
  protected branchNodes(i: number): [number, number] {
    const [a, b] = this.branchEnds(i);
    return [this.nodes[a], this.nodes[b]];
  }
  protected branchVoltage(i: number): number {
    const [a, b] = this.branchEnds(i);
    return this.volts[a] - this.volts[b];
  }
  branchVoltagePhasor(i: number): Complex {
    const [a, b] = this.branchEnds(i);
    return this.voltsPhasor[a].sub(this.voltsPhasor[b]);
  }

  /** Current into terminal `n`: Kirchhoff's current law over the branches. */
  override getPostCurrent(n: number): number {
    return [0, 1, 2].reduce((sum, i) => {
      const [a, b] = this.branchEnds(i);
      return sum + (a === n ? this.branchCurrent(i) : b === n ? -this.branchCurrent(i) : 0);
    }, 0);
  }
  override getPostCurrentPhasor(n: number): Complex {
    return [0, 1, 2].reduce((sum, i) => {
      const [a, b] = this.branchEnds(i);
      return a === n ? sum.add(this.branchCurrentPhasor(i)) : b === n ? sum.sub(this.branchCurrentPhasor(i)) : sum;
    }, Complex.ZERO);
  }

  /** Whether nothing that carries current shares the neutral's node. */
  protected get isNeutralOpen(): boolean {
    return this.neutralIsOpen;
  }
  override bindMeasurement(elements: SimElement[]): void {
    const n = this.nodes[3];
    this.neutralIsOpen = this.wye && n !== 0 && !elements.some((el) => el !== this && !el.isWire() && el.currentMeasurable()
      && el.nodes.slice(0, el.getPostCount()).includes(n));
  }

  // --- geometry ---------------------------------------------------------------

  override setPoints(): void {
    // Never smaller than its text; a plain click gives this size.
    this.x2 = Math.max(this.x2, this.x + (this.wye ? 128 : 112));
    this.y2 = Math.max(this.y2, this.y + ROWS);
    super.setPoints();
    const middle = this.y + Math.round((this.y2 - this.y) / 2 / GRID) * GRID; // on the grid, to be connectable
    this.pivot = new Point(Math.round((this.x + this.x2) / 2 / GRID) * GRID, Math.round((this.y + this.y2) / 2 / GRID) * GRID);
    this.upright = [new Point(this.x, this.y), new Point(this.x, middle), new Point(this.x, this.y2)];
    if (this.wye) this.upright.push(new Point(this.x2, middle));
    this.posts = this.upright.map((p) => this.turned(p.x, p.y));
  }
  private turned(x: number, y: number): Point {
    const p = new Point(x, y), { orientation, pivot } = this;
    return orientation === 0 ? p : rotateAround(p, orientation === 3 ? -1 : orientation, pivot.x, pivot.y);
  }
  override rotate(quarter: number, cx: number, cy: number, snap: (v: number) => number): void {
    this.rotateBox(quarter, cx, cy, snap, () => { this.orientation = (this.orientation + quarter + 4) % 4; });
  }
  override resetOrientation(): void {
    this.orientation = 0;
    this.setPoints();
  }

  // --- drawing ----------------------------------------------------------------

  override draw(g: Graphics): void {
    const { x, y, x2, y2 } = this;
    const left = x + LEAD, right = this.wye ? x2 - LEAD : x2;
    const a = this.turned(left, y - 10), b = this.turned(right, y2 + 10);
    const box = { l: Math.min(a.x, b.x), r: Math.max(a.x, b.x), t: Math.min(a.y, b.y), b: Math.max(a.y, b.y) };
    this.setBbox(Math.min(box.l, ...this.posts.map((p) => p.x)), Math.min(box.t, ...this.posts.map((p) => p.y)),
      Math.max(box.r, ...this.posts.map((p) => p.x)), Math.max(box.b, ...this.posts.map((p) => p.y)));

    this.color(g);
    g.drawRect(box.l, box.t, box.r - box.l, box.b - box.t);
    const edge = this.upright.map((p, n) => this.turned(n === 3 ? right : left, p.y));
    this.posts.forEach((p, n) => g.drawLineP(p, edge[n]));
    this.posts.forEach((p, n) => {
      this.leadCounts[n] = this.updateDotCount(this.getPostCurrent(n), this.leadCounts[n]);
      this.drawDots(g, p, edge[n], this.leadCounts[n]);
    });
    this.drawPosts(g);

    // Everything below is upright at any orientation: each letter just inside the body...
    const centred = (text: string, cx: number, base: number): void => g.drawString(text, cx - g.measureWidth(text) / 2, base);
    g.setColor(SimElement.elementColor);
    g.setFontSize(11);
    this.upright.forEach((p, n) => {
      const at = this.turned(n === 3 ? right - 9 : left + 9, p.y);
      centred("ABCN"[n], at.x, at.y + 4);
    });
    // ...then the connection symbol and the values, between the rows of terminals. With
    // the terminals above or below, they go side by side, clear of the letters.
    const labels = this.valueLabels();
    let symbol: Point, values: Point;
    if (this.orientation % 2 === 0) {
      const rows = this.posts.slice(0, 3).map((p) => p.y).sort((p, q) => p - q), cx = (box.l + box.r) / 2;
      symbol = new Point(cx, (rows[0] + rows[1]) / 2);
      values = new Point(cx, (rows[1] + rows[2]) / 2);
    } else {
      const letters = 16, low = this.orientation === 1; // turned clockwise once: A, B, C above
      const top = box.t + (low ? letters : this.wye ? letters : 0), bottom = box.b - (low ? (this.wye ? letters : 0) : letters);
      const cy = (top + bottom) / 2;
      symbol = new Point(box.l + 24, cy);
      values = new Point((box.l + 44 + box.r) / 2, cy);
    }
    this.drawConnection(g, symbol, this.orientation % 2 === 1);
    g.setColor(SimElement.valueColor);
    g.setFontSize(10);
    labels.forEach((text, i) => centred(text, values.x, values.y + 3.5 + (i - (labels.length - 1) / 2) * LINE));
  }

  /** The Y or Δ with the kind of load, beside it or (stacked) below it. */
  private drawConnection(g: Graphics, at: Point, stacked: boolean): void {
    const r = 8;
    g.setColor(SimElement.valueColor);
    g.setFontSize(12);
    const text = this.kind(), width = g.measureWidth(text);
    const cx = stacked ? at.x : at.x - (width + 6) / 2, cy = stacked ? at.y - 7 : at.y;
    this.color(g);
    if (this.wye) {
      for (const angle of [-150, -30, 90]) {
        const t = (angle * Math.PI) / 180;
        g.drawLine(cx, cy, cx + r * Math.cos(t), cy + r * Math.sin(t));
      }
    } else {
      const corner = [-90, 30, 150].map((angle) => (angle * Math.PI) / 180);
      corner.forEach((t, i) => {
        const u = corner[(i + 1) % 3];
        g.drawLine(cx + r * Math.cos(t), cy + 2 + r * Math.sin(t), cx + r * Math.cos(u), cy + 2 + r * Math.sin(u));
      });
    }
    g.setColor(SimElement.valueColor);
    if (stacked) g.drawString(text, at.x - width / 2, at.y + 15);
    else g.drawString(text, cx + r + 6, at.y + 4);
  }

  // --- info panel ---------------------------------------------------------------

  protected get title(): string {
    return "3φ " + (this.wye ? "Wye" : "Delta") + " Load";
  }
  private get lineTags(): string[] {
    return this.wye ? ["A", "B", "C", "N"] : ["A", "B", "C"];
  }
  override getInfo(): string[] {
    const show = (v: number): string => getShortUnitText(v, "");
    return [
      ...this.describe(),
      ...phaseTable([
        ...this.givenRows(),
        { label: "V", tags: this.tags, values: this.tags.map((_, i) => show(this.branchVoltage(i))) },
        { label: "I", tags: this.lineTags, values: this.lineTags.map((_, n) => show(this.getPostCurrent(n))) },
      ]),
      "P = " + getUnitText(this.tags.reduce((p, _, i) => p + this.branchVoltage(i) * this.branchCurrent(i), 0), "W"),
      ...this.neutralNote(),
    ];
  }
  override getInfoPhasor(): string[] {
    const s = this.tags.map((_, i) => this.branchVoltagePhasor(i).mul(this.branchCurrentPhasor(i).conj()));
    const total = s.reduce((a, b) => a.add(b), Complex.ZERO);
    // A pure L or C leaves a P of 1e-16 of its Q, which is rounding and not a reading in pW.
    const clean = (part: number, whole: Complex): number => (Math.abs(part) < 1e-12 * whole.abs() ? 0 : part);
    return [
      ...this.describe(),
      ...phaseTable([
        ...this.givenRows(),
        { label: "V", tags: this.tags, values: this.tags.map((_, i) => compactPolar(this.branchVoltagePhasor(i))) },
        { label: "I", tags: this.lineTags, values: this.lineTags.map((_, n) => compactPolar(this.getPostCurrentPhasor(n))) },
        { label: "P", tags: this.tags, values: s.map((v) => getShortUnitText(clean(v.re, v), "W")) },
        { label: "Q", tags: this.tags, values: s.map((v) => getShortUnitText(clean(v.im, v), "var")) },
        { label: "PF", tags: this.tags, values: s.map((v) => powerFactorText(v, "-")) },
      ]),
      "Total: P = " + getUnitText(clean(total.re, total), "W") + "   Q = " + getUnitText(clean(total.im, total), "var") + "   S = " + getUnitText(total.abs(), "VA")
        + "   PF = " + powerFactorText(total, "undefined"),
      ...this.neutralNote(),
    ];
  }
  protected neutralNote(): string[] {
    return this.neutralIsOpen ? ["⚠ Neutral N is not connected: the star point floats."] : [];
  }
}
