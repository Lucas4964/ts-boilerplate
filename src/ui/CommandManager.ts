import type { Simulator } from "../core/Simulator";
import { Serializer } from "../io/Serializer";
import { ElementClipboard } from "../io/ElementClipboard";
import { CircuitTextDialog } from "./CircuitTextDialog";
import { SeriesRLDialog } from "./SeriesRLDialog";
import { ShortCircuitDialog } from "./ShortCircuitDialog";
import { isDialogOpen } from "./dialogs";
import { LastLoads } from "./LastLoads";
import { isToolAvailable } from "./toolAvailability";
import { ElementRegistry } from "../elements/ElementRegistry";
import { createSeriesRL } from "../util/seriesRL";
import type { SeriesRLSettings } from "../util/seriesRL";
import type { CircuitDocument, CircuitMetadata } from "../io/Serializer";
import { SimulationManager } from "../core/SimulationManager";
import { ControlledImpedanceElm } from "../elements/ControlledImpedanceElm";
import { createImpedanceStudy } from "../util/impedanceStudy";
import { reserveStudyTab, closeStudyTab, deliverStudy } from "../io/StudySession";

// Central command dispatch + keyboard shortcuts (mirrors CircuitJS's
// CommandManager.menuPerformed). The menu and key handlers funnel through
// perform(), keeping one place to add/rename actions. Also hosts a minimal
// snapshot-based undo (a stand-in for the full UndoManager).
export class CommandManager {
  private sim: Simulator;
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private clipboard = new ElementClipboard();
  private seriesRLSettings: SeriesRLSettings | null = null;
  readonly lastLoads = new LastLoads();
  private lastCommand: string | null = null; // what Enter and Space repeat

  get canPaste(): boolean { return this.clipboard.hasContent; }
  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  get canCopy(): boolean { return this.sim.elmList.some((el) => el.selected); }
  get canMatchFrequencies(): boolean {
    return this.sim.elmList.some((el) => el.getOscillationFrequency() > 0
      && el.getOscillationFrequency() !== this.sim.sim.analysisFrequency);
  }
  get canCreateImpedanceStudy(): boolean {
    return this.sim.sim.analysisMode === "phasor" && this.sim.elmList.some((el) => el instanceof ControlledImpedanceElm)
      && !isDialogOpen();
  }
  /** Phasor studies need a circuit and the phasor mode. */
  get canStudyPhasor(): boolean { return this.sim.sim.analysisMode === "phasor" && this.sim.elmList.length > 0; }

  constructor(sim: Simulator) {
    this.sim = sim;
  }

  init(): void {
    window.addEventListener("keydown", (e) => this.onKey(e));
    // A button clicked with the mouse would keep the focus and take the next Enter or Space.
    document.addEventListener("click", (e) => {
      if (e.detail > 0) (e.target as Element).closest("button")?.blur();
    }, true);
  }

  /**
   * Whether a command can run now and is worth repeating with Enter or Space. Those
   * that remove or restore things are left out: they should never happen by habit.
   */
  private isRepeatable(cmd: string): boolean {
    if (cmd.startsWith("mode:")) return cmd !== "mode:select" && isToolAvailable(cmd.slice(5), this.sim.sim.analysisMode);
    if (cmd.startsWith("rotate:")) return this.canCopy;
    if (cmd.startsWith("short-circuit:")) return this.canStudyPhasor;
    return cmd === "create:series-rl" || (cmd === "paste" && this.canPaste);
  }

  /** Name of the command that Enter and Space would repeat now, if any. */
  get repeatLabel(): string | null {
    const cmd = this.lastCommand;
    if (cmd === null || this.sim.mouse.isBusy || !this.isRepeatable(cmd)) return null;
    if (cmd.startsWith("mode:")) return ElementRegistry.getLabel(cmd.slice(5));
    return cmd.startsWith("rotate:") ? "Rotate" : cmd.startsWith("short-circuit:") ? "Short Circuit"
      : cmd === "paste" ? "Paste" : "Series R-L Section";
  }

  /** Enter and Space, as in AutoCAD: give up a half-drawn wire, or repeat the last command. */
  private enter(): void {
    const { mouse } = this.sim;
    if (mouse.isPlacingSecondEnd) {
      this.sim.setMouseMode("select");
      return;
    }
    if (mouse.isBusy || this.lastCommand === null || !this.isRepeatable(this.lastCommand)) return;
    const load = this.lastCommand.startsWith("mode:") ? this.lastLoads.copy(this.lastCommand.slice(5), this.sim.elmList) : null;
    // A load comes back as a copy at the pointer: same size and position, and values to edit.
    if (load) mouse.startPlacement([load], ([placed]) => mouse.editPlacedLoad(placed));
    else this.perform(this.lastCommand);
  }

  perform(cmd: string): void {
    if (isDialogOpen()) return;
    if (this.isRepeatable(cmd)) this.lastCommand = cmd;
    if (cmd === "analysis:impedance-study") {
      if (this.canCreateImpedanceStudy) this.createStudy();
      return;
    }
    if (cmd === "copy") {
      this.clipboard.copy(this.sim.elmList.filter((el) => el.selected));
      return;
    }
    if (cmd === "paste") {
      if (this.canPaste) this.sim.mouse.startPaste(this.clipboard.createCopies(this.sim.elmList));
      return;
    }
    if (cmd !== "zoom-in" && cmd !== "zoom-out" && cmd !== "reset-view") {
      this.sim.mouse.cancelPaste();
      // A half-drawn wire is not part of the circuit yet: undoing gives up the wire itself.
      if (this.sim.mouse.isPlacingSecondEnd) {
        this.sim.setMouseMode("select");
        if (cmd === "undo") return;
      }
    }
    if (cmd === "create:series-rl") {
      SeriesRLDialog.open(this.seriesRLSettings, (params) => {
        const elements = createSeriesRL(params, (v) => this.sim.snap(v));
        this.sim.mouse.startPlacement(elements);
        const { length: _length, ...settings } = params;
        this.seriesRLSettings = settings;
      });
    } else if (cmd === "toggle-run") this.sim.setSimRunning(!this.sim.simRunning);
    else if (cmd === "reset") this.sim.resetSimulation();
    else if (cmd === "delete") {
      this.pushUndo();
      this.sim.deleteSelected();
    } else if (cmd === "clear") {
      this.pushUndo();
      this.sim.clearCircuit();
    } else if (cmd === "export") this.exportCircuit();
    else if (cmd === "import") this.importCircuit();
    else if (cmd === "undo") this.stepHistory(this.undoStack, this.redoStack);
    else if (cmd === "redo") this.stepHistory(this.redoStack, this.undoStack);
    else if (cmd === "zoom-in") this.zoomCenter(1.2);
    else if (cmd === "zoom-out") this.zoomCenter(1 / 1.2);
    else if (cmd === "reset-view") this.sim.resetView();
    else if (cmd === "analysis:transient" || cmd === "analysis:phasor") {
      this.sim.sim.setAnalysisMode(cmd.slice(9) as "transient" | "phasor");
      this.dropUnavailableTool();
      this.sim.menus.updateForAnalysisMode(this.sim.sim.analysisMode);
    } else if (cmd === "analysis:match-frequencies") {
      this.pushUndo();
      for (const el of this.sim.elmList) {
        if (el.getOscillationFrequency() > 0) el.setEditValue(1, this.sim.sim.analysisFrequency);
      }
      this.sim.needAnalyze();
    } else if (cmd === "analysis:report") {
      if (this.sim.report.isOpen || this.canStudyPhasor) this.sim.report.toggle();
    } else if (cmd.startsWith("short-circuit:")) {
      if (this.canStudyPhasor) this.pickFault(Number(cmd.slice(14)));
    } else if (cmd.startsWith("rotate:")) this.rotateSelection(cmd.slice(7));
    else if (cmd.startsWith("mode:")) this.sim.setMouseMode(cmd.slice(5));
  }

  /** Let the user click `count` points (3 = phases A, B, C), then show the fault currents. */
  private pickFault(count: number): void {
    this.sim.mouse.startPointPick(count, (points) => {
      // After this pointer event, whose default action would take the focus back.
      setTimeout(() => new ShortCircuitDialog(this.sim.elmList, this.sim.sim.analysisFrequency, points, () => this.pickFault(count)));
    });
  }

  /** Rotate the selected element(s) by 90° steps around their common centre.
   *  A single element rotates in place; a group orbits its bounding-box centre. */
  private rotateSelection(dir: string): void {
    const sel = this.sim.elmList.filter((e) => e.selected);
    if (sel.length === 0) return;
    this.pushUndo();
    const quarter = dir === "cw" ? 1 : dir === "ccw" ? -1 : 2;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const el of sel) {
      minX = Math.min(minX, el.x, el.x2);
      minY = Math.min(minY, el.y, el.y2);
      maxX = Math.max(maxX, el.x, el.x2);
      maxY = Math.max(maxY, el.y, el.y2);
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const snap = (v: number): number => this.sim.snap(v);
    for (const el of sel) el.rotate(quarter, cx, cy, snap);
    this.sim.needAnalyze();
  }

  /** Zoom around the centre of the canvas (used by toolbar buttons / keys). */
  private zoomCenter(factor: number): void {
    const r = this.sim.canvas.getBoundingClientRect();
    this.sim.zoomAt(r.width / 2, r.height / 2, factor);
  }

  /** Remember the circuit as it is now, right before changing it (or as it was, given its text). */
  pushUndo(before = this.documentText()): void {
    this.undoStack.push(before);
    if (this.undoStack.length > 50) this.undoStack.shift();
    this.redoStack = [];
  }

  /** Undo or redo: go to the last different state in `from`, keeping the current one in `to`. */
  private stepHistory(from: string[], to: string[]): void {
    const current = this.documentText();
    let text = from.pop();
    while (text === current) text = from.pop(); // e.g. an edit that was cancelled
    if (text === undefined) return;
    to.push(current);
    this.restoreDocument(Serializer.loadDocument(text));
  }

  private exportCircuit(): void {
    const text = this.documentText();
    CircuitTextDialog.open("export", text);
  }

  private importCircuit(): void {
    CircuitTextDialog.open("import", "", (text) => {
      const document = Serializer.loadDocument(text);
      if (!document.elements.length) throw new Error("Enter at least one circuit element.");
      this.pushUndo();
      this.restoreDocument(document);
    });
  }

  documentText(): string {
    const engine = this.sim.sim;
    if (!engine) return Serializer.dumpDocument(this.sim.elmList);
    const metadata: CircuitMetadata = { mode: engine.analysisMode, frequency: engine.analysisFrequency };
    if (engine.maxTimeStep !== SimulationManager.DEFAULT_TIME_STEP) metadata.timeStep = engine.maxTimeStep;
    return Serializer.dumpDocument(this.sim.elmList, metadata);
  }

  restoreDocument(document: CircuitDocument): void {
    this.sim.elmList = document.elements;
    if (document.metadata) {
      this.sim.sim.setAnalysisMode(document.metadata.mode);
      this.sim.sim.setAnalysisFrequency(document.metadata.frequency);
      this.sim.sim.setMaxTimeStep(document.metadata.timeStep ?? SimulationManager.DEFAULT_TIME_STEP);
      this.dropUnavailableTool();
      this.sim.menus.syncAnalysisSettings();
    }
    this.sim.clearSelection();
    this.sim.needAnalyze();
  }

  private dropUnavailableTool(): void {
    if (!isToolAvailable(this.sim.mouseMode, this.sim.sim.analysisMode)) this.sim.setMouseMode("select");
  }

  private createStudy(): void {
    const tab = reserveStudyTab();
    try {
      const study = createImpedanceStudy(this.sim.elmList, this.sim.sim.analysisFrequency, this.sim.gridSize);
      const circuit = Serializer.dumpDocument(study.elements, { mode: "phasor", frequency: study.frequency });
      const data = { version: 1 as const, circuit,
        view: { scale: this.sim.scale, originX: this.sim.originX, originY: this.sim.originY, gridSize: this.sim.gridSize } };
      if (!deliverStudy(tab, data, window.location.href)) {
        CircuitTextDialog.open("export", circuit, undefined,
          "The study tab or its storage is unavailable. The converted circuit is ready to export.");
      }
    } catch (error) {
      closeStudyTab(tab);
      CircuitTextDialog.open("error", error instanceof Error ? error.message : "Could not create this study.");
    }
  }

  // Single-key shortcuts that select an element-insertion tool (case-insensitive).
  private static readonly TOOL_KEYS: Record<string, string> = {
    w: "WireElm",
    r: "ResistorElm",
    l: "InductorElm",
    c: "CapacitorElm",
    t: "TransformerElm",
    g: "GroundElm",
    v: "DCVoltageElm",
    a: "AmmeterElm",
    q: "ControlledImpedanceElm",
    y: "WyeLoadElm",
    d: "DeltaLoadElm",
    z: "SeriesRLCElm",
  };

  private onKey(e: KeyboardEvent): void {
    // ignore keys while typing in an input (e.g. the speed slider has focus)
    const target = e.target as HTMLElement | null;
    if (isDialogOpen() || e.defaultPrevented) return;
    if (target && (target.closest("input, textarea, select") || target.isContentEditable)) return;

    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === "c" || e.key.toLowerCase() === "v")) {
      this.perform(e.key.toLowerCase() === "c" ? "copy" : "paste");
      e.preventDefault();
      return;
    }

    // Component-insertion shortcuts: a plain letter (no modifiers) picks the tool.
    if (!e.ctrlKey && !e.metaKey && !e.altKey && e.key.length === 1) {
      const tool = CommandManager.TOOL_KEYS[e.key.toLowerCase()];
      if (tool) {
        if (isToolAvailable(tool, this.sim.sim.analysisMode)) {
          this.perform("mode:" + tool);
          e.preventDefault();
        }
        return;
      }
      if (e.key.toLowerCase() === "p") {
        if (!e.repeat) this.perform("toggle-run");
        e.preventDefault();
        return;
      }
    }

    if (e.key === "Delete" || e.key === "Backspace") {
      this.perform("delete");
      e.preventDefault();
    } else if (e.key === "Enter" || e.key === " ") {
      if (target?.closest("button")) return; // reached with the keyboard: press it
      if (!e.repeat) this.enter(); // holding the key is one press
      e.preventDefault();
    } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "z" || e.key.toLowerCase() === "y")) {
      this.perform(e.key.toLowerCase() === "y" || e.shiftKey ? "redo" : "undo");
      e.preventDefault();
    } else if (e.key === "+" || e.key === "=") {
      this.perform("zoom-in");
      e.preventDefault();
    } else if (e.key === "-" || e.key === "_") {
      this.perform("zoom-out");
      e.preventDefault();
    } else if (e.key === "0" || e.key === "Home") {
      this.perform("reset-view");
      e.preventDefault();
    } else if (e.key === "Escape") {
      this.sim.mouse.cancelControlPick();
      this.sim.mouse.cancelPointPick();
      this.sim.setMouseMode("select");
    }
  }
}
