import { SimElement, CurrentSense, CurrentSensePhasor } from "./SimElement";
import { Point } from "../geom/Point";
import { Graphics } from "../ui/Graphics";
import { Complex } from "../core/Complex";
import { registerElement } from "./ElementRegistry";

/** A true open branch: preserves both terminals without stamping an admittance. */
export class OpenCircuitElm extends SimElement {
  override getType(): string { return "OpenCircuitElm"; }
  override getPostCount(): number { return 2; }
  override getPost(n: number): Point { return n === 0 ? this.point1 : this.point2; }
  override setPoints(): void { super.setPoints(); this.calcLeads(16); }
  override galvanicPairs(): [number, number][] { return []; }
  override currentPaths(): [number, number][] { return []; }
  override isPassive(): boolean { return true; }
  override calculateCurrent(): void { this.current = 0; }
  override calculateCurrentPhasor(): void { this.currentPhasor = Complex.ZERO; }
  override currentSense(): CurrentSense {
    return { kind: "linear", p: this.nodes[0], n: this.nodes[1], g: 0, iConst: 0 };
  }
  override currentSensePhasor(): CurrentSensePhasor {
    return { kind: "linear", p: this.nodes[0], n: this.nodes[1], y: Complex.ZERO, iConst: Complex.ZERO };
  }
  override draw(g: Graphics): void {
    this.setBboxP(this.point1, this.point2, 6);
    this.color(g);
    g.drawLineP(this.point1, this.lead1);
    g.drawLineP(this.point2, this.lead2);
    g.drawCircle(this.lead1.x, this.lead1.y, 3);
    g.drawCircle(this.lead2.x, this.lead2.y, 3);
    this.drawReferenceMark(g, 8);
    this.drawPosts(g);
  }
  override getInfo(): string[] { return ["Open Circuit", this.voltageDiffInfo(), this.currentInfo()]; }
  override getInfoPhasor(): string[] { return ["Open Circuit", this.voltageDiffInfoPhasor(), this.currentInfoPhasor()]; }
}

registerElement({ name: "OpenCircuitElm", label: "Open Circuit", group: "Passive", ctor: (x, y) => new OpenCircuitElm(x, y) });
