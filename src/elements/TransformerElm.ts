import { SimElement } from "./SimElement";
import { Graphics } from "../ui/Graphics";
import { Point } from "../geom/Point";
import { EditInfo } from "./EditInfo";
import { registerElement } from "./ElementRegistry";
import { getUnitText, formatPolar, formatNumber } from "../util/format";
import { Complex } from "../core/Complex";
import type { SimulationManager } from "../core/SimulationManager";
import { NAMEPLATE_FIELDS, dumpNameplate, loadNameplate, nameplateInfo, nameplateLabels, nameplateProblem, windingsFromNameplate }
  from "../util/transformerNameplate";
import type { CoupledWindings, Nameplate } from "../util/transformerNameplate";

const GRID = 16; // mirror Simulator.gridSize; keeps rotated posts grid-aligned
// Symbol of ATPDraw: two facing coils of fixed size in the middle of the box, joined
// to the terminals by leads. The coils use the humps of our inductor.
const COIL_BODY = 40; // length of a coil (four humps)
const COIL_GAP = 22; // distance between the axes of the two coils

// Transformer = two magnetically-coupled inductors, modelled exactly like SPICE
// (ngspice mut/ind): the *branch-current* (impedance) formulation. Each winding
// adds a current unknown (reusing the engine's voltage-source rows) and a branch
// equation:
//   transient:  V(p)−V(n) = (R + req)·I + reqM·I_other + veq   (trapezoidal companion)
//   phasor:     V(p)−V(n) = (R + jωL)·I + jωM·I_other
// with M = k·√(L1·L2). Unlike a Norton/admittance form, this never inverts [L],
// so it stays well-conditioned up to ideal coupling (k→1).
//
// Posts: 0 = primary top, 1 = primary bottom, 2 = secondary top, 3 = secondary bottom.
// L1 = inductance, L2 = inductance/ratio², so `ratio` is the turns ratio N1/N2 and
// R = 0; or everything comes from the nameplate data (see transformerNameplate.ts).
export class TransformerElm extends SimElement {
  inductance = 4; // primary inductance L1 (H)
  ratio = 1; // primary / secondary turns (N1:N2)
  couplingCoef = 0.999;
  byNameplate = false; // false: the three values above; true: the nameplate below
  nameplate: Nameplate = { power: 25e3, primaryVoltage: 13800, secondaryVoltage: 220, impedance: 2.5, xr: 1.5, noLoadCurrent: 2.5, frequency: 60 };
  orientation = 0; // 0..3 = 0/90/180/270° (see rotate); canonical box is horizontal

  // winding resistances and transient companion resistances (set in stamp) + history sources
  private r1 = 0;
  private r2 = 0;
  private req1 = 0;
  private req2 = 0;
  private reqM = 0;
  private veq1 = 0;
  private veq2 = 0;
  // (protected so IdealTransformerElm can reuse the geometry/drawing wholesale)
  protected currents: [number, number] = [0, 0]; // solved branch currents [I1, I2]
  protected curcount1 = 0;
  protected curcount2 = 0;

  // phasor-mode solved branch currents
  protected currentPhasor2 = Complex.ZERO; // secondary (currentPhasor holds primary)

  protected posts: Point[] = [new Point(), new Point(), new Point(), new Point()];
  // Canonical (unrotated, horizontal) posts — used by draw() inside the rotation
  // transform. `posts` above holds the rotated (world) posts read by the engine.
  protected cposts: Point[] = [new Point(), new Point(), new Point(), new Point()];

  override getType(): string {
    return "TransformerElm";
  }
  override getPostCount(): number {
    return 4;
  }
  override getPost(n: number): Point {
    return this.posts[n];
  }

  // Two branch currents (primary, secondary) as extra MNA unknowns.
  override getVoltageSourceCount(): number {
    return 2;
  }
  override setVoltageSource(n: number, vs: number): void {
    if (n === 0) this.voltSource = vs; // base id; secondary is voltSource+1
  }

  /** Each winding joins its own two terminals; primary and secondary are isolated. */
  override galvanicPairs(): [number, number][] {
    return [[this.nodes[0], this.nodes[1]], [this.nodes[2], this.nodes[3]]];
  }

  /** Winding parameters from the nameplate or from the editable (inductance, ratio, coupling). */
  private windings(): CoupledWindings {
    if (this.byNameplate) return windingsFromNameplate(this.nameplate);
    const l1 = this.inductance;
    const l2 = this.inductance / (this.ratio * this.ratio);
    const m = this.couplingCoef * Math.sqrt(l1 * l2);
    return { l1, l2, m, r1: 0, r2: 0 };
  }

  /** Dropped with a plain click: the coil body plus a short straight end, and
   *  leads long enough for the polarity marks and the winding labels. */
  override getDefaultDragOffset(): { dx: number; dy: number } {
    return { dx: 64, dy: 48 };
  }

  override setPoints(): void {
    super.setPoints();
    // Canonical axis-aligned box; primary = left edge, secondary = right edge.
    const xL = this.x;
    const xR = Math.abs(this.x2 - this.x) < 16 ? this.x + 32 : this.x2;
    const yT = this.y;
    const yB = Math.abs(this.y2 - this.y) < 16 ? this.y + 48 : this.y2;
    this.cposts = [
      new Point(xL, yT), // 0 primary top
      new Point(xL, yB), // 1 primary bottom
      new Point(xR, yT), // 2 secondary top
      new Point(xR, yB), // 3 secondary bottom
    ];
    // Rotate the canonical posts into world space by `orientation` about the
    // grid-snapped box centre, so the terminals stay on the grid.
    const ccx = Math.round((xL + xR) / 2 / GRID) * GRID;
    const ccy = Math.round((yT + yB) / 2 / GRID) * GRID;
    this.posts = this.cposts.map((p) => this.rotPost(p, ccx, ccy));
  }

  /** Rotate a canonical post about (ccx,ccy) by `orientation` quarter-turns,
   *  snapped to the grid. Quarter turns are clockwise in screen coords (y-down). */
  private rotPost(p: Point, ccx: number, ccy: number): Point {
    const dx = p.x - ccx;
    const dy = p.y - ccy;
    let nx: number, ny: number;
    switch (this.orientation) {
      case 1:
        nx = -dy;
        ny = dx;
        break; // 90° CW
      case 2:
        nx = -dx;
        ny = -dy;
        break; // 180°
      case 3:
        nx = dy;
        ny = -dx;
        break; // 270° CW
      default:
        nx = dx;
        ny = dy; // 0°
    }
    return new Point(Math.round((ccx + nx) / GRID) * GRID, Math.round((ccy + ny) / GRID) * GRID);
  }

  // Rotate in place (single element) or orbit the group pivot, advancing the
  // orientation state; the canonical (horizontal) footprint is preserved.
  override rotate(quarter: number, cx: number, cy: number, snap: (v: number) => number): void {
    this.rotateBox(quarter, cx, cy, snap, () => { this.orientation = (this.orientation + quarter + 4) % 4; });
  }

  // --- transient (branch-current companion) ---------------------------------

  override stamp(sim: SimulationManager): void {
    const { l1, l2, m, r1, r2 } = this.windings();
    const k = 2 / sim.timeStep; // trapezoidal: req = 2L/dt
    this.r1 = r1;
    this.r2 = r2;
    this.req1 = k * l1;
    this.req2 = k * l2;
    this.reqM = k * m;
    const vn1 = sim.nodeCount + this.voltSource;
    const vn2 = vn1 + 1;
    this.stampBranch(sim, this.nodes[0], this.nodes[1], vn1, vn2, r1 + this.req1, this.reqM);
    this.stampBranch(sim, this.nodes[2], this.nodes[3], vn2, vn1, r2 + this.req2, this.reqM);
  }

  /** Stamp one winding's KCL + branch equation (constant part) into row `vn`:
   *  KCL: I leaves `p`, enters `n`; branch eq: V(p)−V(n) − rSelf·I(vn) − rMut·I(vnOther). */
  private stampBranch(
    sim: SimulationManager,
    p: number,
    n: number,
    vn: number,
    vnOther: number,
    rSelf: number,
    rMut: number,
  ): void {
    sim.stampMatrix(p, vn, 1);
    sim.stampMatrix(n, vn, -1);
    sim.stampMatrix(vn, p, 1);
    sim.stampMatrix(vn, n, -1);
    sim.stampMatrix(vn, vn, -rSelf);
    sim.stampMatrix(vn, vnOther, -rMut);
  }

  override startIteration(euler: boolean): void {
    // trapezoidal history: veq = −(req·i_prev + reqM·i_other_prev + vL_prev), where
    // vL = v − R·i is the inductive part alone; a backward-Euler restart step has no vL term
    const i1p = this.currents[0];
    const i2p = this.currents[1];
    const v1p = euler ? 0 : this.volts[0] - this.volts[1] - this.r1 * i1p;
    const v2p = euler ? 0 : this.volts[2] - this.volts[3] - this.r2 * i2p;
    this.veq1 = -(this.req1 * i1p + this.reqM * i2p + v1p);
    this.veq2 = -(this.reqM * i1p + this.req2 * i2p + v2p);
  }

  override doStep(sim: SimulationManager): void {
    const vn1 = sim.nodeCount + this.voltSource;
    sim.stampRightSide(vn1, this.veq1);
    sim.stampRightSide(vn1 + 1, this.veq2);
  }

  override setCurrent(vs: number, c: number): void {
    this.currents[vs - this.voltSource] = c; // solved branch current
  }
  override calculateCurrent(): void {
    this.current = this.currents[0]; // primary, for the dot animation
  }

  // Per-terminal current (into the element): primary winding I1 enters post 0 and
  // leaves post 1; secondary winding I2 enters post 2 and leaves post 3.
  override getPostCurrent(n: number): number {
    const i = n < 2 ? this.currents[0] : this.currents[1];
    return n % 2 === 0 ? i : -i;
  }
  override getPostCurrentPhasor(n: number): Complex {
    const i = n < 2 ? this.currentPhasor : this.currentPhasor2;
    return n % 2 === 0 ? i : i.neg();
  }

  // --- phasor (branch-current, complex impedance) ---------------------------

  override stampPhasor(sim: SimulationManager, omega: number): void {
    const { l1, l2, m, r1, r2 } = this.windings();
    const vn1 = sim.nodeCount + this.voltSource;
    const vn2 = vn1 + 1;
    // Z = R + jωL  ->  the branch entry is −Z (so V = Z·I).
    this.stampBranchC(sim, this.nodes[0], this.nodes[1], vn1, vn2, new Complex(r1, omega * l1), omega * m);
    this.stampBranchC(sim, this.nodes[2], this.nodes[3], vn2, vn1, new Complex(r2, omega * l2), omega * m);
  }

  private stampBranchC(
    sim: SimulationManager,
    p: number,
    n: number,
    vn: number,
    vnOther: number,
    zSelf: Complex,
    xMut: number,
  ): void {
    sim.stampMatrixC(p, vn, Complex.ONE);
    sim.stampMatrixC(n, vn, Complex.ONE.neg());
    sim.stampMatrixC(vn, p, Complex.ONE);
    sim.stampMatrixC(vn, n, Complex.ONE.neg());
    sim.stampMatrixC(vn, vn, zSelf.neg()); // −(R + jωL)
    sim.stampMatrixC(vn, vnOther, new Complex(0, -xMut)); // −jωM
  }

  override setCurrentPhasor(vs: number, c: Complex): void {
    if (vs - this.voltSource === 0) this.currentPhasor = c;
    else this.currentPhasor2 = c;
  }

  override reset(): void {
    super.reset();
    this.currents = [0, 0];
    this.veq1 = 0;
    this.veq2 = 0;
    this.currentPhasor2 = Complex.ZERO;
    this.curcount1 = 0;
    this.curcount2 = 0;
  }

  // --- drawing --------------------------------------------------------------

  /** Names of the two windings, shown while the transformer is selected (as in ATPDraw). */
  protected windingNames(): [string, string] { return ["1", "2"]; }
  /** The ideal transformer has no iron core to draw. */
  protected hasCore(): boolean { return true; }

  /**
   * Everything is placed from the engine-facing WORLD posts, in a frame with `along`
   * from the top to the bottom terminal and `across` from the primary to the
   * secondary. So leads stay glued to the terminals, and coils face each other, for
   * any rotation, size and direction in which the box was dragged.
   */
  override draw(g: Graphics): void {
    const p = this.posts;
    const span = Math.hypot(p[1].x - p[0].x, p[1].y - p[0].y), width = Math.hypot(p[2].x - p[0].x, p[2].y - p[0].y);
    const u = { x: (p[1].x - p[0].x) / span, y: (p[1].y - p[0].y) / span };
    const v = { x: (p[2].x - p[0].x) / width, y: (p[2].y - p[0].y) / width };
    const at = (along: number, across: number): Point =>
      new Point(p[0].x + u.x * along + v.x * across, p[0].y + u.y * along + v.y * across);
    const gap = Math.min(COIL_GAP, width), lead = (width - gap) / 2; // lead: from a terminal to its coil
    const body = Math.min(COIL_BODY, span), start = (span - body) / 2;
    const humps = Math.ceil(body / 11), r = body / (2 * humps);

    this.setBbox(p[0].x, p[0].y, p[3].x, p[3].y, 10);
    this.curcount1 = this.updateDotCount(this.currents[0], this.curcount1);
    this.curcount2 = this.updateDotCount(this.currents[1], this.curcount2);
    const names = this.windingNames();
    [0, 1].forEach((winding) => {
      const inward = winding === 0 ? 1 : -1; // toward the other coil
      const x = winding === 0 ? lead : width - lead;
      const [top, bottom] = [p[2 * winding], p[2 * winding + 1]];
      const path = [top, at(0, x), at(span, x), bottom];
      this.color(g);
      g.save();
      g.setLineCap("round");
      g.drawLineP(top, path[1]);
      g.drawLineP(path[1], at(start, x));
      g.drawLineP(at(span - start, x), path[2]);
      g.drawLineP(path[2], bottom);
      const o = at(start, x);
      g.transform(u.x, u.y, -v.x * inward, -v.y * inward, o.x, o.y); // humps go to −y: inward
      for (let i = 0; i < humps; i++) g.drawArc((2 * i + 1) * r, 0, r, Math.PI, 2 * Math.PI);
      g.restore();
      this.drawDotsAlong(g, path, winding === 0 ? this.curcount1 : this.curcount2);

      // Dot convention: V1 and V2 are measured from "*" to the other end. The mark sits
      // in the corner between the lead and the coil, on the outer side.
      const mark = at(Math.max(SimElement.MARK_OFFSET, start + 3), x - inward * SimElement.MARK_OFFSET);
      this.drawRefStar(g, mark.x, mark.y);
      if (this.selected) {
        const label = at(span / 2, x - inward * Math.max(span < 40 ? 18 : 11, Math.min(16, lead / 2)));
        this.color(g);
        g.setFontSize(12);
        g.drawString(names[winding], label.x - g.measureWidth(names[winding]) / 2, label.y + 4);
      }
    });
    if (this.hasCore()) {
      this.color(g);
      const half = (gap / 2 - r) * 0.42, end = Math.max(0, start - 4);
      for (const x of [width / 2 - half, width / 2 + half]) g.drawLineP(at(end, x), at(span - end, x));
    }
    this.drawPosts(g);
    if (this.byNameplate) this.drawLabel(g, nameplateLabels(this.nameplate));
  }

  /** Horizontal text where no wire leaves the box: above it, or to its right when the
   *  terminals are at the top and bottom. */
  protected drawLabel(g: Graphics, lines: string[]): void {
    const xs = this.posts.map((p) => p.x), ys = this.posts.map((p) => p.y), step = SimElement.valueFontSize + 1;
    const right = Math.max(...xs), top = Math.min(...ys), beside = this.posts[0].y === this.posts[1].y;
    g.setColor(SimElement.valueColor);
    g.setFontSize(SimElement.valueFontSize);
    lines.forEach((line, i) => {
      if (beside) g.drawString(line, right + 8, (top + Math.max(...ys)) / 2 + 4 + (i - (lines.length - 1) / 2) * step);
      else g.drawString(line, (Math.min(...xs) + right) / 2 - g.measureWidth(line) / 2, top - 5 - (lines.length - 1 - i) * step);
    });
  }

  // --- editing / info -------------------------------------------------------

  override getEditInfo(n: number): EditInfo | null {
    if (n === 0) return EditInfo.choice("Specify By", ["Inductance and coupling", "Nameplate data"], this.byNameplate ? 1 : 0);
    if (this.byNameplate) {
      const field = NAMEPLATE_FIELDS[n - 1];
      return field ? EditInfo.precise(field.label, this.nameplate[field.key]) : null;
    }
    if (n === 1) return new EditInfo("Primary Inductance (H)", this.inductance);
    if (n === 2) return EditInfo.precise("Turns Ratio (N1:N2)", this.ratio);
    if (n === 3) return EditInfo.precise("Coupling Coefficient", this.couplingCoef);
    return null;
  }
  override validateEditValue(n: number, value: number): string | null {
    if (this.byNameplate) return NAMEPLATE_FIELDS[n - 1] ? nameplateProblem(NAMEPLATE_FIELDS[n - 1].key, value) : null;
    // Coupling up to 1 is allowed — the branch-current form handles ideal
    // coupling (no det = L1L2−M² in a denominator).
    if (n === 3 && value > 1) return "Coupling must be greater than 0 and at most 1.";
    return SimElement.positiveProblem(value);
  }
  override setEditValue(n: number, value: number): void {
    if (this.validateEditValue(n, value)) return;
    if (this.byNameplate) {
      if (NAMEPLATE_FIELDS[n - 1]) this.nameplate[NAMEPLATE_FIELDS[n - 1].key] = value;
    } else if (n === 1) this.inductance = value;
    else if (n === 2) this.ratio = value;
    else if (n === 3) this.couplingCoef = value;
  }
  override setEditChoice(n: number, choiceIndex: number): void {
    if (n === 0) this.byNameplate = choiceIndex === 1;
  }
  override captureEditState(): () => void {
    const attributes = this.getDumpAttributes();
    const nameplate = { ...this.nameplate };
    return () => {
      this.applyDumpAttributes(attributes);
      this.nameplate = nameplate;
    };
  }

  override getDumpAttributes(): number[] {
    return [this.inductance, this.ratio, this.couplingCoef, this.orientation, ...(this.byNameplate ? dumpNameplate(this.nameplate) : [])];
  }
  override applyDumpAttributes(a: number[]): void {
    if (a.length > 0) this.inductance = a[0];
    if (a.length > 1) this.ratio = a[1];
    if (a.length > 2) this.couplingCoef = a[2];
    if (a.length > 3) this.orientation = ((a[3] % 4) + 4) % 4;
    const nameplate = loadNameplate(a.slice(4));
    this.byNameplate = nameplate !== null;
    if (nameplate) this.nameplate = nameplate;
  }

  /** Title and defining data, whichever way the transformer is specified. */
  private describe(): string[] {
    if (this.byNameplate) return ["Transformer " + nameplateLabels(this.nameplate).join(" "), nameplateInfo(this.nameplate)];
    return ["Transformer", "L1 = " + getUnitText(this.inductance, "H") + "   n = " + formatNumber(this.ratio)];
  }

  /** Largest winding current over its rated value, or null without nameplate data. */
  getLoading(): number | null {
    if (!this.byNameplate) return null;
    const p = this.nameplate;
    return Math.max(this.currentPhasor.abs() * p.primaryVoltage, this.currentPhasor2.abs() * p.secondaryVoltage) / p.power;
  }

  override getInfo(): string[] {
    return [
      ...this.describe(),
      "I1 = " + getUnitText(this.currents[0], "A"),
      "I2 = " + getUnitText(this.currents[1], "A"),
    ];
  }

  override getInfoPhasor(): string[] {
    const loading = this.getLoading();
    return [
      ...this.describe(),
      "I1 = " + formatPolar(this.currentPhasor, "A"),
      "I2 = " + formatPolar(this.currentPhasor2, "A"),
      "V1 = " + formatPolar(this.voltsPhasor[0].sub(this.voltsPhasor[1]), "V"),
      "V2 = " + formatPolar(this.voltsPhasor[2].sub(this.voltsPhasor[3]), "V"),
      ...(loading === null ? [] : ["Loading = " + formatNumber(loading * 100) + " % of rated current"]),
    ];
  }
}

registerElement({
  name: "TransformerElm",
  label: "Transformer",
  group: "Passive",
  dumpType: 121,
  ctor: (x, y) => new TransformerElm(x, y),
});
