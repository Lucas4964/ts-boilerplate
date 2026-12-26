import type { Simulator } from "../core/Simulator";
import type { Complex } from "../core/Complex";
import type { SimElement } from "../elements/SimElement";
import { ThreePhaseLoadElm } from "../elements/ThreePhaseLoadElm";
import type { Point } from "../geom/Point";
import type { Graphics } from "./Graphics";
import { downloadText } from "../io/download";
import { formatForEdit, formatNumber, formatPolar, getUnitText, parseUnit } from "../util/format";
import { buildReport, powerFactor, reportCSV, setReportRole } from "../util/report";
import type { Report } from "../util/report";

interface Row { cells: string[]; elements?: SimElement[]; point?: Point; drop?: number | null; role?: "load" | "section" }

/**
 * Load-flow report beside the canvas. It is not modal: the circuit stays editable,
 * the tables follow every new solution, and clicking a row shows it on the canvas,
 * where the ids of the report are drawn while the panel is open.
 */
export class ReportPanel {
  private root: HTMLElement | null = null;
  private message = document.createElement("div");
  private tables = document.createElement("div");
  private levelFields = document.createElement("div");
  private download!: HTMLButtonElement;
  private report: Report | null = null;
  private references = new Map<number, number>(); // voltage level -> nominal voltage typed by the user
  private shownLevels = "";
  private limit = NaN;
  private state = "";
  private focus: Point | null = null;

  constructor(private sim: Simulator) {}

  get isOpen(): boolean { return this.root !== null; }

  toggle(): void {
    if (this.root) this.close();
    else this.open();
  }

  private open(): void {
    const root = document.createElement("aside");
    root.id = "report";
    root.setAttribute("aria-label", "Report");
    const header = document.createElement("div");
    header.className = "report-header";
    const title = document.createElement("h2");
    title.textContent = "Report";
    this.download = this.button("Download CSV", () => { if (this.report) downloadText("report.csv", reportCSV(this.report), "text/csv"); });
    header.append(title, this.download, this.button("Close", () => this.close()));
    const form = document.createElement("div");
    form.className = "study-form";
    const limit = this.input("Highlight drops above (%)", Number.isNaN(this.limit) ? "" : formatForEdit(this.limit), (text) => {
      this.limit = text.trim() === "" ? NaN : parseUnit(text);
      this.render();
      return text.trim() === "" || this.limit >= 0;
    });
    this.levelFields = document.createElement("div");
    this.levelFields.className = "study-form";
    form.append(limit, this.levelFields);
    this.message.className = "field-error";
    this.message.setAttribute("role", "status");
    root.append(header, form, this.message, this.tables);
    this.sim.canvas.parentElement!.append(root);
    this.sim.infopanelEl.parentElement!.classList.add("report-open");
    this.sim.ui.setCanvasSize();
    this.root = root;
    this.shownLevels = "";
    this.refresh();
  }

  close(): void {
    this.root?.remove();
    this.sim.infopanelEl.parentElement!.classList.remove("report-open");
    this.sim.ui.setCanvasSize();
    this.root = null;
    this.report = null;
    this.focus = null;
  }

  /** Called every frame; rebuilds only after a new solution or a change of state. */
  update(solved: boolean): void {
    if (!this.root) return;
    const engine = this.sim.sim, state = engine.analysisMode + engine.stopMessage + (this.sim.elmList.length === 0);
    if (solved || state !== this.state) this.refresh();
  }

  private refresh(): void {
    const engine = this.sim.sim;
    this.state = engine.analysisMode + engine.stopMessage + (this.sim.elmList.length === 0);
    this.focus = null;
    const problem = engine.analysisMode !== "phasor" ? "The report is a phasor analysis. Switch to Phasor to update it."
      : this.sim.elmList.length === 0 ? "The circuit is empty." : engine.stopMessage;
    this.report = problem ? null : buildReport(this.sim.elmList, engine.analysisFrequency, this.references);
    const left = this.report?.unsupplied ?? [];
    this.message.textContent = problem ?? (!this.report!.valid
      ? "A constant-power load has no valid operating point (more power than the network can deliver). These figures are not a solution."
      : left.length ? `Not supplied, so left out of these figures: ${left.join(", ")}. No source reaches ${left.length > 1 ? "them" : "it"}, in whole or in part.` : "");
    this.download.disabled = !this.report;
    this.render();
  }

  private render(): void {
    const r = this.report;
    this.tables.replaceChildren();
    if (!r) return;
    this.renderLevels(r.levels);
    const power = (s: Complex): string[] => [getUnitText(s.re, "W"), getUnitText(s.im, "var"), getUnitText(s.abs(), "VA"), powerFactor(s) || "-"];
    const percent = (v: number | null): string => (v === null ? "-" : formatNumber(v) + " %");
    const volts = (v: number | null): string => (v === null ? "-" : getUnitText(v, "V"));
    const losses = r.generated.re > 0 ? ` (${formatNumber((r.losses.re / r.generated.re) * 100)} % of the generated power)` : "";
    this.section("Power balance", ["", "P", "Q", "S", "PF"], [
      { cells: ["Generated", ...power(r.generated)] }, { cells: ["Loads", ...power(r.consumed)] }, { cells: ["Losses", ...power(r.losses)] },
      ...(r.controlled.abs() > 0 ? [{ cells: ["Controlled sources", ...power(r.controlled)] }] : []),
    ], `Active losses: ${getUnitText(r.losses.re, "W")}${losses}. Balance closes within ${(r.imbalance * 100).toExponential(1)} %.`);
    this.section("Loads", ["Load", "Bus", "V", "Drop", "I", "P", "Q", "S", "PF"], r.loads.map((l) => ({
      cells: [l.id, l.at, volts(l.voltage), percent(l.drop), getUnitText(l.current, "A"), ...power(l.power)],
      elements: l.elements, drop: l.drop, role: l.canChangeRole ? "load" : undefined })));
    this.section("Buses", ["Bus", "V to ground", "Reference", "Drop"], r.buses.map((b) => ({
      cells: [b.id, formatPolar(b.voltage, "V"), volts(b.reference), percent(b.drop)], point: b.point, drop: b.drop })));
    const loading = r.sections.some((s) => s.loading !== null); // only transformers with nameplate data have one
    this.section("Lines and transformers", ["Section", "From", "To", "I", "Voltage across", "Drop", "Loss P", "Loss Q", ...(loading ? ["Loading"] : [])], r.sections.map((s) => ({
      cells: [s.id, s.from, s.to, getUnitText(s.current, "A"), volts(s.voltage), percent(s.drop), getUnitText(s.loss.re, "W"), getUnitText(s.loss.im, "var"),
        ...(loading ? [percent(s.loading === null ? null : s.loading * 100)] : [])],
      elements: s.elements, role: s.canChangeRole ? "section" : undefined })));
    this.section("Sources", ["Source", "Bus", "V", "I", "P", "Q", "S", "PF"], r.sources.map((s) => ({
      cells: [s.id, s.at, volts(s.voltage), getUnitText(s.current, "A"), ...power(s.power)], elements: s.elements })));
    const note = document.createElement("p");
    note.className = "study-notes";
    note.textContent = "Drop = reference minus voltage, over the reference. The reference is the voltage without load, carried from the sources through the transformers, "
      + "unless you type a nominal voltage above (to ground, not between phases, for the buses of a grounded network). A section's drop is the difference between its ends, so drops add up along the way to a bus. "
      + "A three-phase load shows its mean line voltage, its highest line current and the drop of its worst phase.";
    this.tables.append(note);
  }

  /** One nominal-voltage field per level; rebuilt only when the levels change, to keep the focus. */
  private renderLevels(levels: number[]): void {
    if (levels.join() === this.shownLevels) return;
    this.shownLevels = levels.join();
    this.levelFields.replaceChildren(...levels.map((level) => this.input(`Nominal voltage, ${getUnitText(level, "V")} level (V)`,
      formatForEdit(this.references.get(level) ?? level), (text) => {
        const value = parseUnit(text), valid = value > 0;
        if (valid) {
          this.references.set(level, value);
          this.refresh();
        }
        return valid;
      })));
  }

  private section(title: string, headers: string[], rows: Row[], summary = ""): void {
    if (!rows.length) return;
    const heading = document.createElement("h3");
    heading.textContent = title;
    const table = document.createElement("table");
    table.className = "study-table";
    const head = table.createTHead().insertRow();
    const roles = rows.some((row) => row.role);
    for (const text of roles ? [...headers, "Counts as"] : headers) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      head.append(th);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      for (const text of row.cells) tr.insertCell().textContent = text;
      if (roles) tr.insertCell().append(...(row.role ? [this.roleSelect(row.elements!, row.role)] : []));
      if (row.drop != null && row.drop > this.limit) tr.classList.add("over-limit");
      if (!row.elements && !row.point) continue;
      tr.classList.add("selectable");
      tr.tabIndex = 0;
      const show = (): void => this.show(row);
      tr.addEventListener("click", show);
      tr.addEventListener("keydown", (e) => { if (e.key === "Enter" && e.target === tr) show(); });
    }
    const scroll = document.createElement("div");
    scroll.className = "report-table";
    scroll.append(table);
    this.tables.append(heading, scroll);
    if (summary) {
      const p = document.createElement("p");
      p.className = "study-notes";
      p.textContent = summary;
      this.tables.append(p);
    }
  }

  private roleSelect(elements: SimElement[], role: "load" | "section"): HTMLSelectElement {
    const select = document.createElement("select");
    select.setAttribute("aria-label", "Counts as");
    for (const [value, text] of [["load", "Load"], ["section", "Line"]]) select.add(new Option(text, value, false, value === role));
    select.addEventListener("click", (e) => e.stopPropagation());
    select.addEventListener("change", () => {
      this.sim.commands.pushUndo();
      setReportRole(elements, select.value as "load" | "section");
      this.refresh();
    });
    return select;
  }

  /** Select a row's elements (or ring its bus), panning to them if they are out of view. */
  private show(row: Row): void {
    const s = this.sim;
    s.clearSelection();
    for (const el of row.elements ?? []) el.selected = true;
    this.focus = row.point ?? null;
    const at = row.point ?? { x: (row.elements![0].x + row.elements![0].x2) / 2, y: (row.elements![0].y + row.elements![0].y2) / 2 };
    const width = s.canvas.clientWidth, height = s.canvas.clientHeight, margin = 60;
    const x = at.x * s.scale + s.originX, y = at.y * s.scale + s.originY;
    if (x < margin || x > width - margin || y < margin || y > height - margin) s.pan(width / 2 - x, height / 2 - y);
  }

  /** Ids of the report, in world space, plus the ring around a bus chosen in the table. */
  draw(g: Graphics): void {
    if (!this.root || !this.report || this.sim.sim.phasorDirty) return;
    g.setFontSize(12);
    g.setColor("#7ee787");
    const isBlock = (el: SimElement): boolean => el.getType().includes("Transformer") || el instanceof ThreePhaseLoadElm;
    const blocks = this.sim.elmList.filter(isBlock);
    for (const { id, point } of this.report.buses) {
      // At the right of the terminal, unless a block is there: a transformer, with its polarity mark, or a load.
      const left = blocks.some((el) => el.boundingBox.x + el.boundingBox.width / 2 > point.x
        && el.getPostCountPoints().some((p) => p.x === point.x && p.y === point.y));
      g.drawString(id, left ? point.x - 5 - g.measureWidth(id) : point.x + 5, point.y + 15);
    }
    for (const [el, id] of this.report.labels) {
      // On the side opposite to the element's own value: below, or to the left if upright.
      const x = (el.x + el.x2) / 2, y = (el.y + el.y2) / 2, width = g.measureWidth(id);
      if (isBlock(el)) { // where the block has neither text nor terminals
        const box = el.boundingBox, upright = el.getPost(0).x === el.getPost(1).x;
        const gap = el instanceof ThreePhaseLoadElm ? 6 : 0; // the box of a load is its outline; a transformer's has a margin
        if (upright) g.drawString(id, box.x + (box.width - width) / 2, box.y + box.height + 6 + 1.5 * gap);
        else g.drawString(id, box.x - width - gap, box.y + box.height / 2 + 4);
      } else if (el.getPostCount() > 2) g.drawString(id, x - width / 2, Math.min(el.y, el.y2) - 16);
      else if (Math.abs(el.y2 - el.y) > Math.abs(el.x2 - el.x)) g.drawString(id, x - width - 20, y + 4);
      else g.drawString(id, x - width / 2, el.boundingBox.y + el.boundingBox.height + 14);
    }
    if (this.focus) {
      g.setColor("#00ffff");
      g.setLineWidth(2);
      g.drawCircle(this.focus.x, this.focus.y, 9);
    }
  }

  private button(text: string, action: () => void): HTMLButtonElement {
    const button = document.createElement("button");
    button.textContent = text;
    button.addEventListener("click", action);
    return button;
  }
  /** `apply` receives the text and returns whether it is valid. */
  private input(text: string, value: string, apply: (text: string) => boolean): HTMLElement {
    const field = document.createElement("label");
    field.className = "study-field";
    const caption = document.createElement("span");
    caption.textContent = text;
    const input = document.createElement("input");
    input.type = "text";
    input.value = value;
    input.addEventListener("input", () => input.setAttribute("aria-invalid", String(!apply(input.value))));
    field.append(caption, input);
    return field;
  }
}
