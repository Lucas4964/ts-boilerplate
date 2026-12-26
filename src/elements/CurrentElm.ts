import { SimElement, CurrentSense, CurrentSensePhasor } from "./SimElement";
import { Graphics } from "../ui/Graphics";
import { Point } from "../geom/Point";
import { EditInfo } from "./EditInfo";
import { getUnitText, formatPolar } from "../util/format";
import { Complex } from "../core/Complex";
import type { SimulationManager } from "../core/SimulationManager";

// Intermediate base for independent current sources (the dual of VoltageElm).
// Holds the waveform so DC/AC subclasses only differ in defaults + symbol.
// A current source is the simplest MNA element: it contributes ONLY to the
// right-hand side (no extra matrix row/column). stampCurrentSource(n0,n1,i)
// injects -i at node0 and +i at node1, so conventional current inside the
// source flows post0 -> post1 (the arrow direction).
export class CurrentElm extends SimElement {
  static readonly WF_DC = 0;
  static readonly WF_AC = 1;

  waveform = CurrentElm.WF_DC;
  currentValue = 0.01; // DC: amperes; AC: RMS amperes (see VoltageElm.voltage)
  frequency = 100;
  phaseShift = 0; // radians

  override getType(): string {
    return "CurrentElm";
  }
  override getPostCount(): number {
    return 2;
  }
  override getPost(n: number): Point {
    return n === 0 ? this.point1 : this.point2;
  }

  // The arrow points post0 -> post1; post1 is driven positive when feeding a
  // resistive load, so the (+) reference is post 1 (matches VoltageElm).
  override getReferenceNode(): number {
    return 1;
  }

  override setPoints(): void {
    super.setPoints();
    this.calcLeads(36);
  }

  // Its current ignores its voltage, so it cannot hold a node's potential.
  override galvanicPairs(): [number, number][] {
    return [];
  }

  getCurrentAt(time: number): number {
    if (this.waveform === CurrentElm.WF_AC) {
      // Cosine reference: i(t) = √2·Irms·cos(ωt+φ) ⟺ RMS phasor Irms∠φ,
      // matching the AC voltage source so transient and phasor modes agree.
      return Math.cos(2 * Math.PI * this.frequency * time + this.phaseShift) * this.currentValue * Math.SQRT2;
    }
    return this.currentValue;
  }

  // DC: inject into the constant RHS once (stamp runs at analyze). AC: nothing
  // constant — the value is pushed to the live RHS each step in doStep().
  override stamp(sim: SimulationManager): void {
    if (this.waveform === CurrentElm.WF_DC) {
      sim.stampCurrentSource(this.nodes[0], this.nodes[1], this.currentValue);
      this.current = this.currentValue;
    }
  }

  override doStep(sim: SimulationManager): void {
    if (this.waveform !== CurrentElm.WF_DC) {
      // Evaluate at the END of the step — the injected current must match the
      // time point the solve produces (SPICE convention; see VoltageElm).
      const i = this.getCurrentAt(sim.solveTime);
      sim.stampCurrentSource(this.nodes[0], this.nodes[1], i);
      this.current = i;
    }
  }

  /** The source phasor: magnitude (currentValue) ∠ phase (phaseShift). */
  getPhasor(): Complex {
    return Complex.fromPolar(this.currentValue, this.phaseShift);
  }

  // Phasor mode: an independent current source is its phasor. A DC current
  // source has no AC component, so it is killed — a dead current source is an
  // OPEN circuit (i = 0), the dual of a voltage source's short.
  override stampPhasor(sim: SimulationManager): void {
    const i = this.waveform === CurrentElm.WF_DC ? Complex.ZERO : this.getPhasor();
    sim.stampCurrentSourceC(this.nodes[0], this.nodes[1], i);
  }

  // The current of an ideal source is its own value (independent of the solved
  // node voltages), so we set it directly rather than derive it.
  override calculateCurrentPhasor(): void {
    this.currentPhasor = this.waveform === CurrentElm.WF_DC ? Complex.ZERO : this.getPhasor();
  }

  // The source's current is a KNOWN value (not solution-dependent): g = 0 and
  // the whole control is the per-step constant, evaluated at the end of the step like doStep.
  override currentSense(sim: SimulationManager): CurrentSense {
    const i = this.waveform === CurrentElm.WF_DC ? this.currentValue : this.getCurrentAt(sim.solveTime);
    return { kind: "linear", p: this.nodes[0], n: this.nodes[1], g: 0, iConst: i };
  }
  override currentSensePhasor(): CurrentSensePhasor {
    const i = this.waveform === CurrentElm.WF_DC ? Complex.ZERO : this.getPhasor();
    return { kind: "linear", p: this.nodes[0], n: this.nodes[1], y: Complex.ZERO, iConst: i };
  }

  protected radius(): number {
    return Math.hypot(this.lead2.x - this.lead1.x, this.lead2.y - this.lead1.y) / 2;
  }

  /** Directional arrow along the lead axis (tail at post0 side, head toward post1). */
  protected drawArrow(g: Graphics): void {
    const tail = this.interpPoint(this.lead1, this.lead2, 0.28);
    const tip = this.interpPoint(this.lead1, this.lead2, 0.72);
    g.drawLine(tail.x, tail.y, tip.x, tip.y);
    // arrowhead: two short strokes from the tip, angled back along the axis
    const dx = tip.x - tail.x;
    const dy = tip.y - tail.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = dx / len;
    const uy = dy / len;
    const h = 6; // head length
    const w = 4; // head half-width
    // perpendicular unit vector
    const px = -uy;
    const py = ux;
    g.drawLine(tip.x, tip.y, tip.x - ux * h + px * w, tip.y - uy * h + py * w);
    g.drawLine(tip.x, tip.y, tip.x - ux * h - px * w, tip.y - uy * h - py * w);
  }

  override draw(g: Graphics): void {
    // Tight Falstad-style bbox: post span widened by the circle radius.
    this.setBboxP(this.point1, this.point2, this.radius());
    this.draw2Leads(g);
    const center = this.interpPoint(this.lead1, this.lead2, 0.5);
    this.color(g);
    g.drawCircle(center.x, center.y, this.radius());
    this.drawArrow(g);
    this.doDots(g);
    this.drawReferenceMark(g, this.radius()); // "*" on the (+) terminal (post 1)
    this.drawPosts(g);
  }

  override getEditInfo(n: number): EditInfo | null {
    if (this.waveform === CurrentElm.WF_DC) {
      return n === 0 ? new EditInfo("Current (A)", this.currentValue) : null;
    }
    const phasor = SimElement.analysisMode === "phasor";
    if (n === 0) return new EditInfo("Current (A RMS)", this.currentValue);
    if (n === 1) {
      if (phasor) {
        // Locked to the global analysis frequency in phasor mode (read-only).
        const ei = new EditInfo("Frequency (Hz)", SimElement.analysisFrequency);
        ei.disabled = true;
        return ei;
      }
      return new EditInfo("Frequency (Hz)", this.frequency);
    }
    if (n === 2) return new EditInfo("Phase (deg)", (this.phaseShift * 180) / Math.PI);
    return null;
  }
  override validateEditValue(n: number, value: number): string | null {
    return n === 1 ? SimElement.positiveProblem(value) : super.validateEditValue(n, value);
  }
  override setEditValue(n: number, value: number): void {
    if (this.validateEditValue(n, value)) return;
    if (this.waveform === CurrentElm.WF_DC) {
      if (n === 0) this.currentValue = value;
      return;
    }
    if (n === 0) this.currentValue = value;
    else if (n === 1) this.frequency = value;
    else if (n === 2) this.phaseShift = (value * Math.PI) / 180;
  }

  override getDumpAttributes(): number[] {
    return [this.currentValue, this.frequency, this.phaseShift];
  }
  override applyDumpAttributes(a: number[]): void {
    if (a.length > 0) this.currentValue = a[0];
    if (a.length > 1) this.frequency = a[1];
    if (a.length > 2) this.phaseShift = a[2];
  }

  override getOscillationFrequency(): number {
    return this.waveform === CurrentElm.WF_AC ? this.frequency : 0;
  }

  override getInfo(): string[] {
    const info = [
      this.waveform === CurrentElm.WF_AC ? "AC Current Source" : "DC Current Source",
      this.currentInfo(),
      this.voltageDiffInfo(),
      this.powerInfo(),
    ];
    if (this.waveform === CurrentElm.WF_AC) {
      info.push("Irms = " + getUnitText(this.currentValue, "A") + "   Ipeak = " + getUnitText(this.currentValue * Math.SQRT2, "A"));
      info.push("f = " + getUnitText(this.frequency, "Hz"));
    }
    return info;
  }

  override getInfoPhasor(): string[] {
    return [
      this.waveform === CurrentElm.WF_AC ? "AC Current Source" : "DC Current Source",
      this.waveform === CurrentElm.WF_AC ? "I = " + formatPolar(this.getPhasor(), "A") + " (RMS)"
        : "I = 0 — a DC current source is open in phasor mode",
      this.voltageDiffInfoPhasor(),
      this.powerInfoPhasor(),
    ];
  }
}
