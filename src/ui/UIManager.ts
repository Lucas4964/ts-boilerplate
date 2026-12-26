import type { Simulator } from "../core/Simulator";
import { Graphics } from "./Graphics";
import { GridRenderer } from "./GridRenderer";
import { SimElement } from "../elements/SimElement";
import { VoltageElm } from "../elements/VoltageElm";
import { isAtOperatingPoint, isUnsupplied } from "../elements/PowerBranch";
import { PHASE_BAR, getUnitText, formatPolar, formatRectangular } from "../util/format";

// Owns the canvas and the animation loop. The loop mirrors CircuitJS's
// updateCircuit(): analyze (if dirty) -> stamp (if needed) -> run -> draw,
// driven by requestAnimationFrame instead of a GWT Timer.
export class UIManager {
  private sim: Simulator;
  private dpr = 1;
  private grid = new GridRenderer();
  private infoRows: { el: HTMLDivElement; text: string }[] = [];
  cssWidth = 0;
  cssHeight = 0;
  private canvasResized = false;

  constructor(sim: Simulator) {
    this.sim = sim;
  }

  init(): void {
    this.setCanvasSize();
    this.updateInfoPanelPosition();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(() => this.updateInfoPanelPosition());
      observer.observe(this.sim.infobarEl);
      // The canvas also changes when the status bar wraps to a second line. Drawn at its old
      // size it would be stretched, and clicks would miss. Resizing clears it, so the next
      // frame does it, right before drawing.
      new ResizeObserver(() => { this.canvasResized = true; }).observe(this.sim.canvas);
    }
    window.addEventListener("resize", () => {
      this.setCanvasSize();
      this.updateInfoPanelPosition();
    });
    requestAnimationFrame(this.loop);
  }

  setCanvasSize(): void {
    this.canvasResized = false;
    const canvas = this.sim.canvas;
    const rect = canvas.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;
    this.cssWidth = Math.max(1, Math.floor(rect.width));
    this.cssHeight = Math.max(1, Math.floor(rect.height));
    canvas.width = Math.floor(this.cssWidth * this.dpr);
    canvas.height = Math.floor(this.cssHeight * this.dpr);
    // Draw in CSS pixels so element coords and pointer coords line up.
    this.sim.ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
  }

  private loop = (): void => {
    // Schedule first: an error in one frame must not freeze the app for good.
    requestAnimationFrame(this.loop);
    try {
      if (this.canvasResized) this.setCanvasSize();
      this.updateCircuit();
      this.frameError = "";
    } catch (error) {
      const text = "⚠ Internal error: " + (error instanceof Error ? error.message : String(error)) + ". Undo (Ctrl+Z) the last change; Export still works.";
      if (text !== this.frameError) console.error(error); // once, not 60 times a second
      this.frameError = text;
      if (this.sim.infobarEl.textContent !== text) this.sim.infobarEl.textContent = text;
    }
  };
  private frameError = "";

  updateCircuit(): void {
    const s = this.sim;

    if (s.analyzeFlag) {
      s.sim.analyzeCircuit(s.elmList);
      s.analyzeFlag = false;
    }

    if (s.sim.analysisMode === "phasor") {
      // AC steady state: a single complex solve, recomputed only when the
      // circuit, frequency or a value changed. No time-stepping, no dot anim.
      const solve = s.sim.phasorDirty && s.sim.stopMessage == null;
      if (solve) s.sim.solvePhasor();
      s.report.update(solve);
      SimElement.currentMult = 0;
    } else {
      if (s.sim.needsStamp && s.simRunning && s.sim.stopMessage == null) {
        s.sim.stampCircuit();
      }
      if (s.simRunning && s.sim.stopMessage == null && s.sim.matrixSize >= 0) {
        s.sim.runCircuit();
      }
      // dot-animation speed: proportional to current; 0 when paused
      SimElement.currentMult = s.simRunning && s.sim.stopMessage == null ? 60 * s.speed : 0;
      s.report.update(false);
    }

    // Mirror the analysis state so each element's draw()/canvasValueText() can
    // label itself for the current mode (physical units vs jXL/-jXC in ohms).
    SimElement.analysisMode = s.sim.analysisMode;
    SimElement.analysisFrequency = s.sim.analysisFrequency;
    // Drop a stale hover highlight if its element was deleted/cleared.
    if (SimElement.hoverElm && !s.elmList.includes(SimElement.hoverElm)) {
      SimElement.hoverElm = null;
    }

    this.draw();
    this.updateInfobar();
  }

  private draw(): void {
    const s = this.sim;
    const ctx = s.ctx;
    const g = new Graphics(ctx);

    // 1) background painted in screen space (so it always covers the canvas)
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.setColor("#000000");
    g.fillRect(0, 0, this.cssWidth, this.cssHeight);

    // 2) grid + elements painted in world space (pan/zoom applied here)
    ctx.setTransform(
      this.dpr * s.scale,
      0,
      0,
      this.dpr * s.scale,
      this.dpr * s.originX,
      this.dpr * s.originY,
    );
    this.drawGrid();
    for (const e of s.elmList) e.draw(g);
    g.setColor("#ff4040");
    g.setLineWidth(2);
    for (const p of s.sim.badConnections) g.drawCircle(p.x, p.y, 6);
    s.report.draw(g);
    s.mouse.pointPick?.points.forEach((p, i) => {
      g.setColor("#ffaa44");
      g.drawCircle(p.x, p.y, 8);
      g.setFontSize(14);
      g.drawString("ABC"[i], p.x + 10, p.y - 8);
    });
    if (s.mouse.pastePreview.length) {
      ctx.save();
      ctx.globalAlpha = 0.55;
      for (const e of s.mouse.pastePreview) e.draw(g);
      ctx.restore();
    }

    // 3) rubber-band area-selection rectangle (dashed cyan), in world space
    const sel = s.mouse.selectionRect;
    if (sel) {
      g.setColor("#00ffff");
      g.setLineWidth(1 / s.scale);
      g.setLineDash(4 / s.scale, 4 / s.scale);
      g.drawRect(sel.x, sel.y, sel.width, sel.height);
      g.setLineDash(0, 0);
    }
  }

  private drawGrid(): void {
    const s = this.sim;
    this.grid.draw(s.ctx, {
      scale: s.scale, dpr: this.dpr, step: s.gridSize,
      left: s.toWorldX(0), top: s.toWorldY(0),
      width: this.cssWidth / s.scale, height: this.cssHeight / s.scale,
    });
  }

  private updateInfobar(): void {
    const s = this.sim;
    let text: string;
    if (s.mouse.pickingFor) {
      text =
        "⊕ Click an element to use as CONTROL for the " +
        s.mouse.pickingFor.getType().replace("Elm", "") +
        "  (Esc or right-click cancels)";
    } else if (s.mouse.pointPick) {
      const { points, count } = s.mouse.pointPick;
      const what = count === 3 ? "phase " + "ABC"[points.length] : count === 2 ? "point " + (points.length + 1) + " of 2" : "the fault point";
      text = "⊕ Click " + what + ": a terminal or a wire  (Esc or right-click cancels)";
    } else if (s.mouse.isPlacingSecondEnd) {
      text = "⊕ Click where the other end goes  (Esc or right-click cancels)";
    } else if (s.sim.stopMessage) {
      text = "⚠ " + s.sim.stopMessage;
    } else {
      const zoom = Math.round(s.scale * 100);
      const left =
        s.sim.analysisMode === "phasor"
          ? `phasor    f = ${getUnitText(s.sim.analysisFrequency, "Hz")}`
          : `t = ${getUnitText(s.sim.time, "s")}    ${s.simRunning ? "running" : "paused"}` +
            (s.sim.timeStep < s.sim.maxTimeStep ? `    Δt = ${getUnitText(s.sim.timeStep, "s")} (limited by source frequency)` : "");
      const repeat = s.commands.repeatLabel;
      text =
        `${left}    elements: ${s.elmList.length}    mode: ${s.mouseMode}    zoom: ${zoom}%`
        + (repeat ? `    Enter/Space: repeat ${repeat}` : "") + this.circuitNotices();
    }
    if (s.infobarEl.textContent !== text) s.infobarEl.textContent = text;
    this.updateInfoPanel();
  }

  /** Conditions that do not stop the analysis but change what its numbers mean. */
  private circuitNotices(): string {
    const s = this.sim;
    let notices = "";
    if (s.elmList.length > 0 && !s.sim.hasGround) notices += "    ⚠ no ground: voltages are relative to an arbitrary node";
    const loose = s.sim.badConnections.length;
    if (loose > 0) notices += `    ⚠ ${loose} terminal${loose > 1 ? "s touch" : " touches"} another element without connecting (red circle)`;
    const unsupplied = s.sim.analysisMode === "phasor" ? s.elmList.filter(isUnsupplied).length : 0;
    if (unsupplied > 0) notices += `    ⚠ ${unsupplied} load${unsupplied > 1 ? "s" : ""} not supplied: solved without ${unsupplied > 1 ? "them" : "it"}`;
    const other = s.elmList.map((el) => el.getOscillationFrequency()).find((f) => f > 0 && f !== s.sim.analysisFrequency);
    if (other !== undefined) {
      notices += `    ⚠ a source is set to ${getUnitText(other, "Hz")} (transient) but phasor uses ${getUnitText(s.sim.analysisFrequency, "Hz")}`;
    }
    return notices;
  }

  private updateInfoPanelPosition(): void {
    const bottom = (this.sim.infobarEl.offsetHeight + 12) + "px";
    if (this.sim.infopanelEl.style.bottom !== bottom) this.sim.infopanelEl.style.bottom = bottom;
  }

  private sourceImpedanceInfo(source: VoltageElm): string[] {
    const s = this.sim;
    if (s.sim.analysisMode !== "phasor" || source.waveform !== VoltageElm.WF_AC) return [];
    const invalidLoad = !s.sim.powerFlowConverged || s.elmList.some((el) => !isAtOperatingPoint(el));
    if (s.analyzeFlag || s.sim.phasorDirty || s.sim.stopMessage !== null || invalidLoad) {
      return ["Zin = unavailable (invalid operating point)"];
    }
    // The circuit is solved without that load, so its Zin would look normal and be misleading.
    if (s.elmList.some(isUnsupplied)) return ["Zin = unavailable (a constant-power load is not supplied)"];
    const current = source.getCurrentPhasor();
    if (current.re === 0 && current.im === 0) return ["Zin = undefined (zero current)"];
    const z = source.getInputImpedancePhasor();
    return z ? ["Zin (V/I) = " + formatRectangular(z, "\u03a9"), "Zin polar = " + formatPolar(z, "\u03a9")]
      : ["Zin = unavailable (non-finite result)"];
  }

  // Bottom-right panel showing the selected element's electrical quantities,
  // mirroring CircuitJS's info overlay (title, then I / Vd / value / P, plus the
  // circuit operating frequency fo when an oscillating source is present).
  private updateInfoPanel(): void {
    const s = this.sim;
    const panel = s.infopanelEl;
    const sel = s.getSelected();
    if (!sel) {
      if (panel.style.display !== "none") panel.style.display = "none";
      return;
    }
    const lines = (s.sim.analysisMode === "phasor" ? sel.getInfoPhasor() : sel.getInfo()).slice();
    if (s.sim.analysisMode === "phasor") {
      if (sel instanceof VoltageElm) lines.push(...this.sourceImpedanceInfo(sel));
      lines.push("fo = " + getUnitText(s.sim.analysisFrequency, "Hz"));
    } else {
      const fo = s.operatingFrequency();
      if (fo > 0) lines.push("fo = " + getUnitText(fo, "Hz"));
    }

    while (this.infoRows.length > lines.length) this.infoRows.pop()!.el.remove();
    for (let i = 0; i < lines.length; i++) {
      let row = this.infoRows[i];
      if (!row) {
        const el = document.createElement("div");
        el.className = i === 0 ? "ip-title" : "ip-row";
        this.infoRows.push(row = { el, text: "" });
        panel.appendChild(el);
      }
      if (row.text !== lines[i]) this.setInfoRow(row, lines[i]);
    }
    if (panel.style.display !== "block") panel.style.display = "block";
  }

  /** A row with one value per phase becomes cells of fixed width with a rule between them:
   *  in some fonts "∠" is wider than the other characters, which would bend the columns. */
  private setInfoRow(row: { el: HTMLDivElement; text: string }, text: string): void {
    const before = row.text === "" ? [] : row.text.split(PHASE_BAR), cells = text.split(PHASE_BAR);
    row.text = text;
    if (cells.length === 1) {
      if (before.length > 1) row.el.className = "ip-row";
      row.el.textContent = text;
      return;
    }
    if (before.length !== cells.length) {
      row.el.textContent = "";
      row.el.className = "ip-row ip-phases";
      for (const _ of cells) row.el.appendChild(document.createElement("span"));
    }
    cells.forEach((cell, i) => {
      const el = row.el.children[i] as HTMLElement;
      if (el.textContent !== cell) el.textContent = cell;
      if (cell.length !== before[i]?.length || before.length !== cells.length) el.style.width = cell.length + "ch";
    });
  }
}
