/** Shared shell of the analysis dialogs: overlay, focus trap, Escape and focus return. */
export abstract class ModalDialog {
  private static current: ModalDialog | null = null;
  static get isOpen(): boolean { return ModalDialog.current !== null; }

  protected overlay = document.createElement("div");
  protected box = document.createElement("div");
  private previousFocus = document.activeElement as HTMLElement | null;

  protected constructor(title: string, className: string) {
    ModalDialog.current?.close();
    ModalDialog.current = this;
    this.overlay.className = "dialog-overlay";
    this.overlay.setAttribute("role", "dialog");
    this.overlay.setAttribute("aria-modal", "true");
    this.overlay.setAttribute("aria-label", title);
    this.box.className = "dialog " + className;
    const heading = document.createElement("h2");
    heading.textContent = title;
    this.box.append(heading);
    this.overlay.append(this.box);
    this.overlay.addEventListener("pointerdown", (e) => { if (e.target === this.overlay) this.close(); });
    document.body.append(this.overlay);
    window.addEventListener("keydown", this.onKey, true);
  }

  protected button(text: string, action: () => void, primary = false): HTMLButtonElement {
    const button = document.createElement("button");
    button.textContent = text;
    if (primary) button.className = "active";
    button.addEventListener("click", action);
    return button;
  }

  /** A labelled control; returns the control. */
  protected field<T extends HTMLElement>(parent: HTMLElement, text: string, control: T): T {
    const row = document.createElement("label");
    row.className = "study-field";
    const caption = document.createElement("span");
    caption.textContent = text;
    row.append(caption, control);
    parent.append(row);
    return control;
  }
  protected textInput(value: string, onInput: () => void): HTMLInputElement {
    const input = document.createElement("input");
    input.type = "text";
    input.spellcheck = false;
    input.autocomplete = "off";
    input.value = value;
    input.addEventListener("input", onInput);
    return input;
  }
  protected select(options: [value: string, text: string][], value: string, onChange: () => void): HTMLSelectElement {
    const select = document.createElement("select");
    for (const [v, text] of options) select.add(new Option(text, v, false, v === value));
    select.addEventListener("change", onChange);
    return select;
  }

  /** A table with a header row; the first column holds row names. */
  protected table(headers: string[], rows: string[][]): HTMLTableElement {
    const table = document.createElement("table");
    table.className = "study-table";
    const head = table.createTHead().insertRow();
    for (const text of headers) {
      const th = document.createElement("th");
      th.scope = "col";
      th.textContent = text;
      head.append(th);
    }
    const body = table.createTBody();
    for (const row of rows) {
      const tr = body.insertRow();
      row.forEach((text) => { tr.insertCell().textContent = text; });
    }
    return table;
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      this.close();
      e.preventDefault();
    } else if (e.key === "Tab") {
      const controls = Array.from(this.overlay.querySelectorAll<HTMLElement>("input, select, button:not(:disabled), [tabindex='0']"));
      const first = controls[0], last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
      else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
    }
    e.stopPropagation(); // simulator shortcuts must not act behind the dialog
  };

  close(): void {
    window.removeEventListener("keydown", this.onKey, true);
    this.overlay.remove();
    if (ModalDialog.current === this) ModalDialog.current = null;
    this.previousFocus?.focus();
  }
}
