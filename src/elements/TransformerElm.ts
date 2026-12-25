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
// Coil body length, mirroring InductorElm's calcLeads(32): the windings are drawn
// with the SAME symbol as an inductor (tangent semicircles + straight leads), so
// the body is a fixed length centred on the winding and the leads take the rest.
const COIL_BODY = 32;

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

  /** Dropped with a plain click, the box should be a compact upright transformer:
   *  32 x 48, i.e. the COIL_BODY plus one grid of lead at each end. The
   *  2-terminal default ({dx:64, dy:0}) is a horizontal stroke, which here
   *  produced a 64x64 box — the windings ended up as far apart as they are tall. */
  override getDefaultDragOffset(): { dx: number; dy: number } {
    return { dx: 32, dy: 48 };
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

  /** The two central iron-core lines, drawn in WORLD space between the two
   *  windings and parallel to the winding axis. Overridable so the ideal
   *  transformer, which has no physical core, can skip them. */
  protected drawCore(g: Graphics, posts: Point[]): void {
    // Midpoint between the two windings, and the winding-axis unit + perpendicular.
    const pMid = { x: (posts[0].x + posts[1].x) / 2, y: (posts[0].y + posts[1].y) / 2 };
    const sMid = { x: (posts[2].x + posts[3].x) / 2, y: (posts[2].y + posts[3].y) / 2 };
    const cx = (pMid.x + sMid.x) / 2;
    const cy = (pMid.y + sMid.y) / 2;
    const ax = posts[1].x - posts[0].x;
    const ay = posts[1].y - posts[0].y;
    const len = Math.hypot(ax, ay);
    if (len === 0) return;
    const ux = ax / len;
    const uy = ay / len;
    const px = uy; // perpendicular (uy, -ux): the "toward-secondary" side
    const py = -ux;
    const h = Math.min(COIL_BODY, len) / 2; // match the coil body, not the full span
    for (const s of [-3, 3]) {
      g.drawLine(
        Math.round(cx + px * s - ux * h),
        Math.round(cy + py * s - uy * h),
        Math.round(cx + px * s + ux * h),
        Math.round(cy + py * s + uy * h),
      );
    }
  }

  /** One winding, drawn between its two WORLD posts with the SAME symbol as an
   *  inductor: straight leads into a fixed-length body of tangent semicircles
   *  (Falstad's drawCoil, as ported in InductorElm.draw). The leads run all the
   *  way to the posts, so the terminals stay glued at any orientation. `dir`
   *  (+1 primary, −1 secondary) mirrors the humps toward the other winding. */
  private drawCoil(g: Graphics, top: Point, bottom: Point, dir: number): void {
    const dx = bottom.x - top.x;
    const dy = bottom.y - top.y;
    const span = Math.hypot(dx, dy);
    if (span === 0) return;
    const ux = dx / span;
    const uy = dy / span;
    // Carve the body out of the middle, exactly as calcLeads(32) does for R/L/C.
    const body = Math.min(COIL_BODY, span);
    const off = (span - body) / 2;
    const ax = Math.round(top.x + ux * off);
    const ay = Math.round(top.y + uy * off);
    const bx = Math.round(top.x + ux * (off + body));
    const by = Math.round(top.y + uy * (off + body));
    g.drawLine(top.x, top.y, ax, ay); // leads
    g.drawLine(bx, by, bottom.x, bottom.y);

    g.save();
    g.setLineCap("round");
    // Local frame along the winding axis. The `dir` factor flips the local y
    // axis (determinant = dir), which mirrors the humps toward the core.
    g.transform(ux, uy, -uy * dir, ux * dir, ax, ay);
    const ctx = g.ctx;
    const loopCt = Math.ceil(body / 11);
    for (let loop = 0; loop < loopCt; loop++) {
      ctx.beginPath();
      ctx.moveTo((body * loop) / loopCt, 0);
      ctx.arc((body * (loop + 0.5)) / loopCt, 0, body / (2 * loopCt), Math.PI, Math.PI * 2);
      ctx.lineTo((body * (loop + 1)) / loopCt, 0);
      ctx.stroke();
    }
    g.restore();
  }

  override draw(g: Graphics): void {
    // Draw the symbol directly between the engine-facing WORLD posts, in a frame
    // aligned to each winding's real axis (same idiom as InductorElm.draw). This
    // keeps coil ends glued to the terminals at every orientation and box size,
    // instead of reconstructing geometry in a canonical frame and rotating it.
    const p = this.posts;
    this.setBbox(p[0].x, p[0].y, p[3].x, p[3].y, 10);
    this.color(g);
    this.drawCoil(g, p[0], p[1], +1); // primary, humps toward center
    this.drawCoil(g, p[2], p[3], -1); // secondary
    this.drawCore(g, p);
    // current animation on each winding
    this.curcount1 = this.updateDotCount(this.currents[0], this.curcount1);
    this.curcount2 = this.updateDotCount(this.currents[1], this.curcount2);
    this.drawDots(g, p[0], p[1], this.curcount1);
    this.drawDots(g, p[2], p[3], this.curcount2);
    // Dot-convention markers ("*") on the (+) reference terminals: primary post 0
    // and secondary post 2, nudged along the winding axis and inward toward the
    // core so they sit beside the coil rather than on the post. V1/V2 are measured
    // dot→undotted, so these show why the reported sign comes out as it does.
    // Kept upright (drawn in world space) so they stay legible at any orientation.
    const ax = p[1].x - p[0].x;
    const ay = p[1].y - p[0].y;
    const alen = Math.hypot(ax, ay) || 1;
    const ux = ax / alen;
    const uy = ay / alen;
    const px = uy; // perpendicular toward secondary
    const py = -ux;
    this.drawRefStar(g, Math.round(p[0].x + ux * 8 + px * 7), Math.round(p[0].y + uy * 8 + py * 7));
    this.drawRefStar(g, Math.round(p[2].x + ux * 8 - px * 7), Math.round(p[2].y + uy * 8 - py * 7));
    this.drawPosts(g); // real (rotated) post markers, in world space
    if (this.byNameplate) this.drawLabel(g, nameplateLabels(this.nameplate).join(" "));
  }

  /** Label always horizontal and BELOW the symbol (never over the coils), centred
   *  on the bounding box regardless of orientation. */
  protected drawLabel(g: Graphics, label: string): void {
    const bb = this.boundingBox;
    g.setColor(SimElement.valueColor);
    g.setFontSize(SimElement.valueFontSize);
    g.drawString(label, bb.x + bb.width / 2 - g.measureWidth(label) / 2, bb.y + bb.height + SimElement.valueFontSize);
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
