import { Complex } from "./Complex";
import type { SimulationManager } from "./SimulationManager";

/** Values of a series branch, as in ATP: 0 = that element is absent; all 0 = open. */
export interface RLC { r: number; l: number; c: number }

export const isOpenBranch = ({ r, l, c }: RLC): boolean => r === 0 && l === 0 && c === 0;

/**
 * R, L and C in series as one branch, without internal nodes. The transient model is
 * the trapezoidal one of Inductor and CapacitorElm: with kl = 2L/h and kc = h/2C,
 *     v = (R + kl + kc)·i + history,
 * where the history holds the previous current and capacitor voltage. In the half
 * steps of backward Euler after a discontinuity (see SimulationManager.runCircuit)
 * the matrix is the same and the history leaves out the unknown derivatives.
 */
export class SeriesRLC {
  current = 0;
  phasor: Complex = Complex.ZERO;
  private y: Complex = Complex.ZERO; // stamped last
  private capacitorVoltage = 0;
  private now: RLC = { r: 0, l: 0, c: 0 }; // values stamped last
  private kl = 0;
  private kc = 0;
  private g = 0;
  private history = 0; // i = g·v + history
  private previous = { current: 0, capacitorVoltage: 0, euler: true };

  constructor(private values: () => RLC) {}

  get isOpen(): boolean {
    return isOpenBranch(this.values());
  }
  /** Conductance stamped for a step `h`. */
  conductance(h: number): number {
    const { r, l, c } = this.values();
    return this.isOpen ? 0 : 1 / (r + (2 * l) / h + (c > 0 ? h / (2 * c) : 0));
  }
  get historyCurrent(): number {
    return this.history;
  }

  stamp(sim: SimulationManager, a: number, b: number): void {
    const h = sim.timeStep;
    this.now = this.values();
    this.kl = (2 * this.now.l) / h;
    this.kc = this.now.c > 0 ? h / (2 * this.now.c) : 0;
    this.g = this.conductance(h);
    // An edit may take away the capacitor, or the whole branch, while running.
    if (this.kc === 0) this.capacitorVoltage = 0;
    if (this.g === 0) this.current = this.history = 0;
    sim.stampConductance(a, b, this.g);
  }
  /** `v` is the branch voltage of the previous step. */
  startIteration(v: number, euler: boolean): void {
    const { current: i, capacitorVoltage: vc, kl, kc } = this;
    this.previous = { current: i, capacitorVoltage: vc, euler };
    const inductorVoltage = this.now.l > 0 && !euler ? v - this.now.r * i - vc : 0;
    this.history = this.g * (kl * i + inductorVoltage - vc - (euler ? 0 : kc * i));
  }
  doStep(sim: SimulationManager, a: number, b: number): void {
    sim.stampCurrentSource(a, b, this.history);
  }
  calculateCurrent(v: number): number {
    const { current, capacitorVoltage, euler } = this.previous;
    this.current = this.g * v + this.history;
    this.capacitorVoltage = capacitorVoltage + this.kc * (this.current + (euler ? 0 : current));
    return this.current;
  }

  /** 1/(R + jωL − j/ωC); zero when the branch is open or in lossless resonance. */
  admittance(omega: number): Complex {
    return this.isOpen || this.isShort(omega) ? Complex.ZERO : Complex.ONE.div(this.impedance(omega));
  }
  private impedance(omega: number): Complex {
    const { r, l, c } = this.values();
    return new Complex(r, omega * l - (c > 0 ? 1 / (omega * c) : 0));
  }
  // Two reactances that cancel leave only their rounding error as the impedance.
  private isShort(omega: number): boolean {
    const { l, c } = this.values();
    return c > 0 && this.impedance(omega).abs() <= 1e-9 * (omega * l + 1 / (omega * c));
  }
  stampPhasor(sim: SimulationManager, omega: number, a: number, b: number): void {
    if (this.isShort(omega)) {
      sim.stop("An RLC branch resonates exactly at the analysis frequency and has no resistance, so nothing limits its current. Give it a resistance.");
    }
    this.y = this.admittance(omega);
    sim.stampAdmittance(a, b, this.y);
  }
  calculateCurrentPhasor(v: Complex): Complex {
    return (this.phasor = v.mul(this.y));
  }

  reset(): void {
    this.current = this.history = this.capacitorVoltage = 0;
    this.phasor = Complex.ZERO;
    this.previous = { current: 0, capacitorVoltage: 0, euler: true };
  }
}
