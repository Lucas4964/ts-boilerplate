import { parseSession } from "./StudySession";
import type { StudySessionData } from "./StudySession";

// The working circuit survives a reload, a closed tab or a crash. Exporting is
// still how a circuit is kept: a browser may discard its local storage.
const KEY = "circuit-draft";

/** The saved draft, or null if there is none. Throws if it cannot be used. */
export function readDraft(storage: Pick<Storage, "getItem">): StudySessionData | null {
  const text = storage.getItem(KEY);
  return text ? parseSession(text) : null;
}

/** The raw text of a draft that readDraft() refused, so that it is never lost. */
export function rawDraft(storage: Pick<Storage, "getItem">): string {
  const text = storage.getItem(KEY) ?? "";
  try { return String((JSON.parse(text) as StudySessionData).circuit ?? text); } catch { return text; }
}

export class DraftSaver {
  private last = "";
  constructor(private storage: Pick<Storage, "setItem">, private current: () => StudySessionData) {}

  /** Write only when something changed. Returns false if the storage refused it. */
  save(): boolean {
    const text = JSON.stringify(this.current());
    if (text === this.last) return true;
    try { this.storage.setItem(KEY, text); } catch { return false; }
    this.last = text;
    return true;
  }
}
