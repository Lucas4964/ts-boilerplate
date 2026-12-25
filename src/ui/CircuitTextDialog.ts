import { downloadText } from "../io/download";

type TextMode = "import" | "export" | "error";

/** A multiline transport for circuit records, independent of the system clipboard. */
export class CircuitTextDialog {
  private static current: CircuitTextDialog | null = null;

  static get isOpen(): boolean { return this.current !== null; }

  static open(mode: TextMode, text: string, onImport?: (text: string) => void, notice = ""): void {
    this.current?.close();
    this.current = new CircuitTextDialog(mode, text, onImport, notice);
  }

  private overlay = document.createElement("div");
  private textarea = document.createElement("textarea");
  private error = document.createElement("div");
  private previousFocus = document.activeElement as HTMLElement | null;

  private constructor(private mode: TextMode, text: string, private onImport?: (text: string) => void, notice = "") {
    const titleText = mode === "import" ? "Import circuit" : mode === "export" ? "Export circuit" : "Something went wrong";
    this.overlay.className = "dialog-overlay";
    this.overlay.setAttribute("role", "dialog");
    this.overlay.setAttribute("aria-modal", "true");
    this.overlay.setAttribute("aria-label", titleText);
    const box = document.createElement("div");
    box.className = "dialog circuit-text-dialog" + (mode === "error" ? " study-error-dialog" : "");
    const title = document.createElement("h2");
    title.textContent = titleText;
    this.textarea.value = text;
    this.textarea.hidden = mode === "error";
    this.textarea.readOnly = mode === "export";
    this.textarea.spellcheck = false;
    this.textarea.wrap = "off";
    this.textarea.setAttribute("aria-label", "Circuit text");
    this.textarea.addEventListener("input", () => {
      this.error.textContent = "";
      this.textarea.removeAttribute("aria-invalid");
    });
    this.error.className = "field-error";
    this.error.setAttribute("role", "alert");
    this.error.textContent = mode === "error" ? text : notice;
    const buttons = document.createElement("div");
    buttons.className = "buttons";
    const close = document.createElement("button");
    close.textContent = mode === "import" ? "Cancel" : "Close";
    close.addEventListener("click", () => this.close());
    const action = document.createElement("button");
    action.className = "active";
    action.textContent = mode === "import" ? "Import" : "Copy";
    action.addEventListener("click", () => {
      if (mode === "import") this.submit();
      else void this.copy(action);
    });
    buttons.append(close);
    if (mode !== "error") buttons.append(this.fileButton(), action);
    box.append(title, this.textarea, this.error, buttons);
    this.overlay.appendChild(box);
    this.overlay.addEventListener("pointerdown", (e) => {
      if (e.target === this.overlay) this.close();
    });
    document.body.appendChild(this.overlay);
    if (mode === "error") close.focus();
    else this.textarea.focus();
    if (mode === "export") this.textarea.select();
    window.addEventListener("keydown", this.onKey, true);
  }

  /** Import: read a file into the text box, to be checked before importing. Export: download it. */
  private fileButton(): HTMLButtonElement {
    const button = document.createElement("button");
    if (this.mode === "export") {
      button.textContent = "Download";
      button.addEventListener("click", () => downloadText("circuit.txt", this.textarea.value, "text/plain"));
      return button;
    }
    button.textContent = "Open File...";
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".txt,text/plain";
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      file.text().then((text) => {
        this.textarea.value = text;
        this.error.textContent = "";
        this.textarea.removeAttribute("aria-invalid");
      }, () => { this.error.textContent = "Could not read this file."; });
      input.value = "";
    });
    button.addEventListener("click", () => input.click());
    return button;
  }

  private submit(): void {
    try {
      this.onImport?.(this.textarea.value);
      this.close();
    } catch (error) {
      this.error.textContent = error instanceof Error ? error.message : "Could not import this circuit.";
      this.textarea.setAttribute("aria-invalid", "true");
      this.textarea.focus();
    }
  }

  private async copy(button: HTMLButtonElement): Promise<void> {
    this.textarea.focus();
    this.textarea.select();
    try {
      await navigator.clipboard.writeText(this.textarea.value);
      button.textContent = "Copied";
      this.error.textContent = "";
    } catch {
      this.error.textContent = "Clipboard access unavailable. Use Ctrl+C or Cmd+C to copy the selected text.";
    }
  }

  private onKey = (e: KeyboardEvent): void => {
    if (e.key === "Escape") {
      this.close();
      e.preventDefault();
    } else if (this.mode === "import" && e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      this.submit();
      e.preventDefault();
    } else if (e.key === "Tab") {
      const controls = Array.from(this.overlay.querySelectorAll<HTMLElement>("textarea, button")).filter((control) => !control.hidden);
      const first = controls[0];
      const last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) { last.focus(); e.preventDefault(); }
      else if (!e.shiftKey && document.activeElement === last) { first.focus(); e.preventDefault(); }
    }
    // Keep native text editing, while isolating all simulator shortcuts.
    e.stopPropagation();
  };

  private close(): void {
    window.removeEventListener("keydown", this.onKey, true);
    this.overlay.remove();
    if (CircuitTextDialog.current === this) CircuitTextDialog.current = null;
    this.previousFocus?.focus();
  }
}
