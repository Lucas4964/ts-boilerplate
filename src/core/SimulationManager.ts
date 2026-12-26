import type { SimElement, PowerControl } from "../elements/SimElement";
import { luFactor, luSolve } from "./matrix/Lu";
import { Complex } from "./Complex";
import { findBadConnections } from "./badConnections";
import { splitBySupply } from "./supply";
import type { Point } from "../geom/Point";
import { luFactorComplex, luSolveComplex } from "./matrix/LuComplex";

export type AnalysisMode = "transient" | "phasor";

// --- constant-power (PQ) load Newton driver, see solvePhasorNewton -----------
const NEWTON_TOL = 1e-10; // relative residual accepted as converged
const V_CONTROL_MIN = 1e-9; // a control voltage must stay strictly positive
const OPEN_CONTROL_V = 1e12; // "effectively open" seed -> open-circuit voltages

// The simulation engine — a focused port of CircuitJS's SimulationManager.
// It builds and solves the Modified Nodal Analysis (MNA) system:
//   analyzeCircuit() assigns nodes + voltage sources and sizes the matrix,
//   stampCircuit()   fills the constant matrix/right-side and factors it,
//   runCircuit()     steps time, updating companion sources and back-solving.
// See INTERNALS.md in the reference Java project for the underlying theory.
export class SimulationManager {
  elmList: SimElement[] = [];

  nodeCount = 0; // total nodes including the ground node (node 0)
  voltageSourceCount = 0;
  matrixSize = 0;

  private matrix: number[][] = []; // LU-factored (linear) circuit matrix
  private origMatrix: number[][] = []; // unfactored copy (for nonlinear re-solve)
  private rightSide: number[] = []; // working right-hand side (per step)
  private origRightSide: number[] = []; // constant part stamped once
  private ipvt: number[] = [];
  private circuitNonLinear = false;

  time = 0;
  /** Largest step the user allows (toolbar Δt). */
  maxTimeStep = SimulationManager.DEFAULT_TIME_STEP;
  /** Step actually used: maxTimeStep, shortened when a source oscillates too fast
   *  for it (see analyzeCircuit). Companion models must stamp with this one. */
  timeStep = SimulationManager.DEFAULT_TIME_STEP;
  /** Instant the solve in progress will produce — time-varying sources must be
   *  evaluated here. Not always time + timeStep: a restart uses half steps. */
  solveTime = 0;
  private restart = true; // next step must not trust the previous dv/dt, di/dt
  stepsPerFrame = 80; // simulation steps advanced per animation frame
  needsStamp = true;
  stopMessage: string | null = null;

  // Minimum conductance from every node to ground (SPICE's GMIN). Keeps floating
  // subcircuits (e.g. a transformer's isolated secondary) from making the matrix
  // singular, with a negligible leakage (~nA). It does NOT rescue a loop of
  // ideal voltage sources — that singularity is in the source rows, not to ground.
  static readonly GMIN = 1e-12;
  // Nodes with no galvanic path to ground depend on GMIN for their potential, so
  // they keep a value that survives round-off next to large conductances.
  static readonly GMIN_FLOATING = 1e-9;
  private gmin: number[] = []; // per node row

  static readonly DEFAULT_TIME_STEP = 5e-6;
  /** Minimum samples per period of the fastest source. */
  static readonly SAMPLES_PER_PERIOD = 64;

  // --- phasor (AC steady-state) analysis ------------------------------------
  analysisMode: AnalysisMode = "transient";
  analysisFrequency = 60; // Hz — global frequency for the phasor solve
  /** False when the constant-power Newton driver could not reach a consistent
   *  operating point (see solvePhasorNewton). Non-fatal — the elements report
   *  it, so a genuine physical limit ("saturated") stays distinguishable from a
   *  solver failure. */
  powerFlowConverged = true;
  /** Newton iterations allowed before declaring the load flow non-convergent. */
  static readonly MAX_NEWTON = 40;
  omega = 0; // 2π·analysisFrequency, set at the start of solvePhasor
  phasorDirty = true; // a re-solve is needed (topology, frequency or value changed)
  private matrixC: Complex[][] = []; // complex MNA matrix (phasor mode)
  private rightSideC: Complex[] = []; // complex right-hand side (phasor mode)

  // --- analysis -------------------------------------------------------------

  analyzeCircuit(elmList: SimElement[]): void {
    this.elmList = elmList;
    this.stopMessage = null;
    const fMax = elmList.reduce((f, ce) => Math.max(f, ce.getOscillationFrequency()), 0);
    this.timeStep = fMax > 0
      ? Math.min(this.maxTimeStep, 1 / (SimulationManager.SAMPLES_PER_PERIOD * fMax)) : this.maxTimeStep;
    this.hasGround = elmList.some((ce) => ce.isGround());
    if (elmList.length === 0) {
      this.nodeCount = 0;
      this.voltageSourceCount = 0;
      this.matrixSize = 0;
      this.needsStamp = false;
      this.badConnections = [];
      return;
    }

    // 1. Assign a circuit node to every post. Posts that share the same (x,y)
    //    grid point are the same node; wires additionally merge their two posts.
    //    This union-find is the boilerplate's stand-in for CircuitJS's
    //    calculateWireClosure() — connect elements by snapping endpoints or with
    //    a WireElm.
    const keyOf = (x: number, y: number): string => `${x},${y}`;
    const parent = new Map<string, string>();
    const ensure = (k: string): void => {
      if (!parent.has(k)) parent.set(k, k);
    };
    const find = (k: string): string => {
      let root = k;
      while (parent.get(root) !== root) root = parent.get(root)!;
      let cur = k;
      while (parent.get(cur) !== root) {
        const nxt = parent.get(cur)!;
        parent.set(cur, root);
        cur = nxt;
      }
      return root;
    };
    const union = (a: string, b: string): void => {
      ensure(a);
      ensure(b);
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };

    for (const ce of elmList) {
      for (let i = 0; i < ce.getPostCount(); i++) {
        const p = ce.getPost(i);
        ensure(keyOf(p.x, p.y));
      }
    }
    // merge wire endpoints
    for (const ce of elmList) {
      if (ce.isWire() && ce.getPostCount() >= 2) {
        union(keyOf(ce.getPost(0).x, ce.getPost(0).y), keyOf(ce.getPost(1).x, ce.getPost(1).y));
      }
    }
    // merge all ground posts into one group (-> node 0)
    let groundKey: string | null = null;
    for (const ce of elmList) {
      if (ce.isGround()) {
        for (let i = 0; i < ce.getPostCount(); i++) {
          const k = keyOf(ce.getPost(i).x, ce.getPost(i).y);
          if (groundKey === null) groundKey = k;
          else union(k, groundKey);
        }
      }
    }

    const rootToNode = new Map<string, number>();
    if (groundKey !== null) {
      rootToNode.set(find(groundKey), 0);
    } else {
      // No ground: pin the first real component's post as the 0 V reference. A
      // probe must not be picked — its point may touch no circuit node at all.
      const first = elmList.find((ce) => ce.getPostCount() > 0 && ce.currentMeasurable()) ?? elmList[0];
      const p = first.getPost(0);
      ensure(keyOf(p.x, p.y));
      rootToNode.set(find(keyOf(p.x, p.y)), 0);
    }

    let nextNode = 1;
    const nodeForKey = (k: string): number => {
      const r = find(k);
      let n = rootToNode.get(r);
      if (n === undefined) {
        n = nextNode++;
        rootToNode.set(r, n);
      }
      return n;
    };

    for (const ce of elmList) {
      ce.allocNodes();
      for (let i = 0; i < ce.getPostCount(); i++) {
        const p = ce.getPost(i);
        ce.setNode(i, nodeForKey(keyOf(p.x, p.y)));
      }
      for (let i = 0; i < ce.getInternalNodeCount(); i++) {
        ce.setNode(ce.getPostCount() + i, nextNode++);
      }
    }
    this.nodeCount = nextNode;

    // 2. Allocate voltage-source ids (each adds a row/col to the matrix).
    let vs = 0;
    for (const ce of elmList) {
      const n = ce.getVoltageSourceCount();
      for (let j = 0; j < n; j++) ce.setVoltageSource(j, vs++);
    }
    this.voltageSourceCount = vs;

    // 3. Size the system: drop the ground row/col, add one row per source.
    this.matrixSize = this.nodeCount - 1 + this.voltageSourceCount;
    this.circuitNonLinear = elmList.some((ce) => ce.nonLinear());
    this.assignGmin();
    this.needsStamp = true;
    this.phasorDirty = true;

    // 4. Let measurement elements (re)bind to what they measure now that posts
    //    and node assignments are settled (e.g. a current probe to a terminal).
    for (const ce of elmList) ce.bindMeasurement(elmList);
    this.badConnections = findBadConnections(elmList);
  }

  /** Terminals that touch another element without connecting to it (drawn in red). */
  badConnections: Point[] = [];

  /** False when no ground symbol exists (an arbitrary node is then the 0 V reference). */
  hasGround = true;

  /** Whether a galvanic path (R, L, C, winding, voltage source...) joins two nodes. */
  sameIsland(a: number, b: number): boolean { return this.island[a] === this.island[b]; }
  private island: number[] = [];

  /** Choose each node's GMIN by whether it has a galvanic path to ground. */
  private assignGmin(): void {
    const parent = Array.from({ length: this.nodeCount }, (_, i) => i);
    const find = (n: number): number => {
      while (parent[n] !== n) n = parent[n] = parent[parent[n]];
      return n;
    };
    for (const ce of this.elmList) for (const [a, b] of ce.galvanicPairs()) parent[find(a)] = find(b);
    const ground = find(0);
    this.island = parent.map((_, i) => find(i));
    this.gmin = Array.from({ length: this.nodeCount - 1 }, (_, i) =>
      find(i + 1) === ground ? SimulationManager.GMIN : SimulationManager.GMIN_FLOATING);
  }

  // --- stamping -------------------------------------------------------------

  stampCircuit(): void {
    const n = this.matrixSize;
    this.matrix = Array.from({ length: n }, () => new Array(n).fill(0));
    this.rightSide = new Array(n).fill(0);
    for (const ce of this.elmList) ce.stamp(this);
    // GMIN: a tiny conductance from each node row to ground (node rows are the
    // first nodeCount-1 indices; voltage-source rows are excluded).
    for (let i = 0; i < this.nodeCount - 1; i++) this.matrix[i][i] += this.gmin[i];

    this.origRightSide = this.rightSide.slice();
    this.origMatrix = this.matrix.map((row) => row.slice());

    if (!this.circuitNonLinear && n > 0) {
      this.ipvt = new Array(n).fill(0);
      if (!luFactor(this.matrix, n, this.ipvt)) {
        this.stop("Singular matrix — likely a loop of ideal voltage sources (add a series resistor) or a missing ground reference.");
        return;
      }
    }
    this.needsStamp = false;
    this.restart = true; // a new topology or value is a discontinuity
  }

  // --- stamp primitives (mirror CircuitJS) ----------------------------------

  stampMatrix(i: number, j: number, x: number): void {
    if (i > 0 && j > 0) this.matrix[i - 1][j - 1] += x;
  }

  stampRightSide(i: number, x: number): void {
    if (i > 0) this.rightSide[i - 1] += x;
  }

  stampConductance(n1: number, n2: number, g: number): void {
    this.stampMatrix(n1, n1, g);
    this.stampMatrix(n2, n2, g);
    this.stampMatrix(n1, n2, -g);
    this.stampMatrix(n2, n1, -g);
  }

  stampResistor(n1: number, n2: number, r: number): void {
    this.stampConductance(n1, n2, 1 / r);
  }

  stampCurrentSource(n1: number, n2: number, i: number): void {
    this.stampRightSide(n1, -i);
    this.stampRightSide(n2, i);
  }

  /** Voltage-controlled current source: i from cn1->cn2 = g * (V(vn1)-V(vn2)). */
  stampVCCurrentSource(cn1: number, cn2: number, vn1: number, vn2: number, g: number): void {
    this.stampMatrix(cn1, vn1, g);
    this.stampMatrix(cn2, vn2, g);
    this.stampMatrix(cn1, vn2, -g);
    this.stampMatrix(cn2, vn1, -g);
  }

  /** Stamp an independent voltage source. Omit `v` for time-varying sources
   *  (stamp the matrix once, then push the value each step via updateVoltageSource). */
  stampVoltageSource(n1: number, n2: number, vs: number, v?: number): void {
    const vn = this.nodeCount + vs;
    this.stampMatrix(vn, n1, -1);
    this.stampMatrix(vn, n2, 1);
    this.stampMatrix(n1, vn, 1);
    this.stampMatrix(n2, vn, -1);
    if (v !== undefined) this.stampRightSide(vn, v);
  }

  updateVoltageSource(_n1: number, _n2: number, vs: number, v: number): void {
    const vn = this.nodeCount + vs;
    this.stampRightSide(vn, v);
  }

  // --- complex stamp primitives (phasor mode) -------------------------------
  // Twins of the real primitives above, operating on the complex matrix/RHS.
  // The ground node (0) is excluded the same way (i>0 && j>0).

  stampMatrixC(i: number, j: number, x: Complex): void {
    if (i > 0 && j > 0) this.matrixC[i - 1][j - 1] = this.matrixC[i - 1][j - 1].add(x);
  }

  stampRightSideC(i: number, x: Complex): void {
    if (i > 0) this.rightSideC[i - 1] = this.rightSideC[i - 1].add(x);
  }

  /** Stamp a complex admittance Y between two nodes (Y = 1/Z). */
  stampAdmittance(n1: number, n2: number, y: Complex): void {
    this.stampMatrixC(n1, n1, y);
    this.stampMatrixC(n2, n2, y);
    this.stampMatrixC(n1, n2, y.neg());
    this.stampMatrixC(n2, n1, y.neg());
  }

  stampCurrentSourceC(n1: number, n2: number, i: Complex): void {
    this.stampRightSideC(n1, i.neg());
    this.stampRightSideC(n2, i);
  }

  /** Complex twin of stampVCCurrentSource. The transconductance of a linear
   *  dependent source is frequency-independent, so `g` stays real — exactly how
   *  ngspice's AC load reuses the DC stamp for the E/G/F/H devices. */
  stampVCCurrentSourceC(cn1: number, cn2: number, vn1: number, vn2: number, g: number): void {
    const gc = new Complex(g, 0);
    this.stampMatrixC(cn1, vn1, gc);
    this.stampMatrixC(cn2, vn2, gc);
    this.stampMatrixC(cn1, vn2, gc.neg());
    this.stampMatrixC(cn2, vn1, gc.neg());
  }

  /** Stamp an independent voltage source with complex phasor `v` (V(n2)-V(n1)=v). */
  stampVoltageSourceC(n1: number, n2: number, vs: number, v: Complex): void {
    const vn = this.nodeCount + vs;
    this.stampMatrixC(vn, n1, Complex.ONE.neg());
    this.stampMatrixC(vn, n2, Complex.ONE);
    this.stampMatrixC(n1, vn, Complex.ONE);
    this.stampMatrixC(n2, vn, Complex.ONE.neg());
    this.stampRightSideC(vn, v);
  }

  // --- stepping -------------------------------------------------------------

  runCircuit(): void {
    const n = this.matrixSize;
    if (n === 0) {
      this.time += this.timeStep * this.stepsPerFrame;
      return;
    }

    for (let step = 0; step < this.stepsPerFrame; step++) {
      const h = this.timeStep;
      if (this.restart) {
        // The trapezoidal rule needs the previous dv/dt (capacitor current) and
        // di/dt (inductor voltage). After a reset or an edit those are unknown, and
        // a wrong value never dies out across an ideal source: it rings forever.
        // So restart with two backward-Euler half steps (EMTP's critical damping
        // adjustment). Their companion conductance C/(h/2) equals the trapezoidal
        // 2C/h, so the factored matrix is reused; only the history term differs.
        if (!this.solveStep(this.time + h / 2, true) || !this.solveStep(this.time + h, true)) return;
        this.restart = false;
      } else if (!this.solveStep(this.time + h, false)) return;
      this.time += h;
    }
  }

  /** Solve one step ending at `t`. Returns false (and stops) if it has no finite solution. */
  private solveStep(t: number, euler: boolean): boolean {
    const n = this.matrixSize;
    this.solveTime = t;
    for (const ce of this.elmList) ce.startIteration(euler);

    // right side = constant part + time-varying contributions
    for (let i = 0; i < n; i++) this.rightSide[i] = this.origRightSide[i];

    if (this.circuitNonLinear) {
      // Linear-only starter set; this branch keeps the engine honest for
      // future nonlinear elements (a real port adds a convergence subloop).
      this.matrix = this.origMatrix.map((row) => row.slice());
      for (const ce of this.elmList) ce.doStep(this);
      this.ipvt = new Array(n).fill(0);
      if (!luFactor(this.matrix, n, this.ipvt)) {
        this.stop("Singular matrix during step.");
        return false;
      }
      luSolve(this.matrix, n, this.ipvt, this.rightSide);
    } else {
      for (const ce of this.elmList) ce.doStep(this);
      luSolve(this.matrix, n, this.ipvt, this.rightSide);
    }

    if (!this.rightSide.every(Number.isFinite)) {
      this.stop(SimulationManager.NOT_FINITE);
      return false;
    }
    this.applySolution();
    return true;
  }

  private static readonly NOT_FINITE = "The circuit has no finite solution — check for zero or extreme component values.";

  // --- phasor solve ---------------------------------------------------------

  /**
   * Solve the circuit once in AC steady state at the global analysis frequency.
   * Reuses the node assignment from analyzeCircuit(); builds a complex MNA
   * system [Y]{V}={I}, factors and solves it, then distributes the node
   * phasors. No time-stepping — phasor results are a single linear solve.
   */
  solvePhasor(): void {
    this.phasorDirty = false;
    this.omega = 2 * Math.PI * this.analysisFrequency;
    const n = this.matrixSize;
    if (n <= 0) return;

    // Constant-power loads make the solution a fixed point (their admittance
    // depends on their own voltage). Collect them and, if any, drive them to
    // self-consistency with Newton; otherwise a single linear solve as before.
    const { supplied: loads, loose } = splitBySupply(this.elmList);
    for (const load of loads) load.setSupplied(true);
    for (const load of loose) load.setSupplied(false);
    this.powerFlowConverged = true;
    if (loads.length === 0) {
      this.stampAndSolvePhasor(n);
      return;
    }
    this.solvePhasorNewton(n, loads);
  }

  private ipvtC: number[] = []; // pivots of the factored matrixC

  /**
   * Thevenin equivalent seen from pairs of nodes, after solvePhasor(): the voltage
   * at each port as solved, and Z[i][j] = voltage at port i per ampere through port
   * j with every independent source switched off. Sources only exist on the right
   * side, so the factored matrix is reused. Current is driven between the two nodes
   * of a port (never to ground and back), which keeps isolated networks accurate.
   */
  thevenin(ports: [number, number][]): { voltage: Complex[]; impedance: Complex[][] } {
    const n = this.matrixSize;
    const node = (x: Complex[], i: number): Complex => (i > 0 ? x[i - 1] : Complex.ZERO);
    const across = (x: Complex[]): Complex[] => ports.map(([p, q]) => node(x, p).sub(node(x, q)));
    const columns = ports.map(([p, q]) => {
      const b = new Array<Complex>(n).fill(Complex.ZERO);
      if (p > 0) b[p - 1] = Complex.ONE;
      if (q > 0) b[q - 1] = Complex.ONE.neg();
      luSolveComplex(this.matrixC, n, this.ipvtC, b);
      return across(b);
    });
    return { voltage: across(this.rightSideC), impedance: ports.map((_, i) => columns.map((column) => column[i])) };
  }

  /** One complex stamp + factor + solve + distribute. Returns false if singular. */
  private stampAndSolvePhasor(n: number): boolean {
    this.matrixC = Array.from({ length: n }, () => new Array<Complex>(n).fill(Complex.ZERO));
    this.rightSideC = new Array<Complex>(n).fill(Complex.ZERO);
    for (const ce of this.elmList) ce.stampPhasor(this, this.omega);
    // GMIN to ground on each node row (see stampCircuit) — keeps floating
    // subcircuits (e.g. a transformer secondary) solvable in phasor mode too.
    for (let i = 0; i < this.nodeCount - 1; i++) {
      this.matrixC[i][i] = this.matrixC[i][i].add(new Complex(this.gmin[i], 0));
    }

    this.ipvtC = new Array(n).fill(0);
    if (!luFactorComplex(this.matrixC, n, this.ipvtC)) {
      this.stop("Singular matrix (phasor) — likely a loop of ideal voltage sources (add a series resistor) or a missing ground reference.");
      return false;
    }
    luSolveComplex(this.matrixC, n, this.ipvtC, this.rightSideC);
    if (!this.rightSideC.every((x) => Number.isFinite(x.re) && Number.isFinite(x.im))) {
      this.stop(SimulationManager.NOT_FINITE);
      return false;
    }
    this.applyPhasorSolution();
    return true;
  }

  /**
   * Damped Newton over the constant-power loads' assumed voltages.
   *
   * Each load contributes ONE real unknown v_i = |V_i| (the direction of
   * Y = (P−jQ)/|V|² is fixed), so the Newton system is a small real N×N solved
   * with the ordinary LU. The residual is R_i = solvedV_i(v) − v_i, with the
   * complex network solve used as a black box; the Jacobian is built by finite
   * differences (N extra solves per iteration — N is tiny).
   *
   * This replaces successive substitution, which cannot work in general: with a
   * floating (ungrounded) neutral the balanced solution is a DOUBLE root, so the
   * substitution map has gain exactly 1 in the neutral-shift mode — no
   * contraction, and it collapses onto the heaviest phase. Relaxation cannot fix
   * an eigenvalue of 1; Newton can, and converges quadratically.
   */
  private solvePhasorNewton(n: number, loads: PowerControl[]): void {
    const N = loads.length;
    const setV = (v: number[]): void => loads.forEach((l, i) => l.setControlV(v[i]));
    /** Solve at `v` and return the residual, or null if the matrix went singular. */
    const residualAt = (v: number[]): number[] | null => {
      setV(v);
      if (!this.stampAndSolvePhasor(n)) return null;
      return loads.map((l, i) => l.solvedV() - v[i]);
    };
    const norm = (r: number[]): number => Math.sqrt(r.reduce((s, x) => s + x * x, 0));

    // ALWAYS seed from the open-circuit operating point — one solve with every
    // control "open". A constant-power load has TWO solutions (the physical
    // high-voltage/low-current branch and a low-voltage/high-current collapse),
    // and open circuit is in the physical branch's basin.
    //
    // Deliberately NOT a warm start from the previous solve: that made the
    // answer depend on how the user got there. Once a load collapsed for any
    // reason (e.g. a power briefly set above the transferable maximum), the
    // stale operating point pinned every later solve to the collapse branch —
    // where the Y_MAX clamp flattens the Jacobian, so Newton could never climb
    // back out. Seeding fresh each time makes the result a function of the
    // circuit alone, at the cost of one extra linear solve.
    setV(loads.map(() => OPEN_CONTROL_V));
    if (!this.stampAndSolvePhasor(n)) return;
    // No voltage at all, even unloaded (a de-energised part, both ends on one phase):
    // no current can carry the power, so these loads are left out too.
    const highest = this.rightSideC.slice(0, this.nodeCount - 1).reduce((max, x) => Math.max(max, x.abs()), 0);
    const live = loads.filter((l) => l.solvedV() > 1e-9 * highest);
    if (live.length < loads.length) {
      for (const load of loads) load.setSupplied(live.includes(load));
      if (live.length) this.solvePhasorNewton(n, live);
      else this.stampAndSolvePhasor(n);
      return;
    }
    let v = loads.map((l) => Math.max(l.solvedV(), V_CONTROL_MIN));

    let R = residualAt(v);
    if (R === null) return;
    let converged = norm(R) <= NEWTON_TOL * Math.max(1, norm(v));

    for (let it = 0; !converged && it < SimulationManager.MAX_NEWTON; it++) {
      const nR = norm(R);
      // Numeric Jacobian: J[i][j] = dR_i/dv_j.
      const J: number[][] = Array.from({ length: N }, () => new Array(N).fill(0));
      let singular = false;
      for (let j = 0; j < N && !singular; j++) {
        const h = Math.max(1e-6, Math.abs(v[j]) * 1e-6);
        const vp = v.slice();
        vp[j] += h;
        const Rp = residualAt(vp);
        if (Rp === null) return;
        for (let i = 0; i < N; i++) J[i][j] = (Rp[i] - R[i]) / h;
      }
      const rhs = R.map((x) => -x);
      const ipvt = new Array(N).fill(0);
      if (!luFactor(J, N, ipvt)) break; // singular Jacobian: give up, report below
      luSolve(J, N, ipvt, rhs);

      // Backtracking line search: keep every |V| positive and ||R|| decreasing.
      let stepped = false;
      let t = 1;
      for (let b = 0; b < 40; b++, t /= 2) {
        const vt = v.map((x, i) => x + t * rhs[i]);
        if (vt.some((x) => !(x > V_CONTROL_MIN))) continue;
        const Rt = residualAt(vt);
        if (Rt === null) return;
        if (norm(Rt) < nR) {
          v = vt;
          R = Rt;
          stepped = true;
          break;
        }
      }
      if (!stepped) break;
      converged = norm(R) <= NEWTON_TOL * Math.max(1, norm(v));
    }

    // Non-fatal: the simulation keeps running and the elements surface it.
    // Set before the final stamp so the elements pick it up as they stamp.
    this.powerFlowConverged = converged;
    // Leave the reported state consistent with the accepted operating point.
    setV(v);
    this.stampAndSolvePhasor(n);
  }

  private applyPhasorSolution(): void {
    const firstVsRow = this.nodeCount - 1;
    for (const ce of this.elmList) {
      for (let i = 0; i < ce.getNodeCount(); i++) {
        const gnode = ce.nodes[i];
        ce.voltsPhasor[i] = gnode <= 0 ? Complex.ZERO : this.rightSideC[gnode - 1];
      }
      // voltage-source / branch currents are solved as extra unknowns
      const vsc = ce.getVoltageSourceCount();
      for (let j = 0; j < vsc; j++) {
        ce.setCurrentPhasor(ce.voltSource + j, this.rightSideC[firstVsRow + ce.voltSource + j]);
      }
    }
    for (const ce of this.elmList) ce.calculateCurrentPhasor();
  }

  private applySolution(): void {
    const firstVsRow = this.nodeCount - 1;
    for (const ce of this.elmList) {
      // node voltages
      for (let i = 0; i < ce.getNodeCount(); i++) {
        const gnode = ce.nodes[i];
        ce.volts[i] = gnode <= 0 ? 0 : this.rightSide[gnode - 1];
      }
      // voltage-source currents (solved as extra unknowns)
      const vsc = ce.getVoltageSourceCount();
      for (let j = 0; j < vsc; j++) {
        ce.setCurrent(ce.voltSource + j, this.rightSide[firstVsRow + ce.voltSource + j]);
      }
    }
    for (const ce of this.elmList) ce.calculateCurrent();
  }

  reset(): void {
    this.time = 0;
    for (const ce of this.elmList) ce.reset();
    this.needsStamp = true;
    this.phasorDirty = true;
  }

  setAnalysisMode(m: AnalysisMode): void {
    if (m === this.analysisMode) return;
    this.analysisMode = m;
    this.phasorDirty = true;
    this.stopMessage = null;
  }

  /** Set the largest allowed step; takes effect on the next analyze. */
  setMaxTimeStep(h: number): void {
    if (Number.isFinite(h) && h > 0) this.maxTimeStep = h;
  }

  setAnalysisFrequency(f: number): void {
    if (f > 0 && f !== this.analysisFrequency) {
      this.analysisFrequency = f;
      this.phasorDirty = true;
    }
  }

  stop(message: string): void {
    this.stopMessage = message;
    console.warn("Simulation stopped:", message);
  }
}
