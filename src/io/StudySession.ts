import { Serializer } from "./Serializer";

export interface StudyView { scale: number; originX: number; originY: number; gridSize: number }
export interface StudySessionData { version: 1; circuit: string; view: StudyView }
const PREFIX = "impedance-study:";

export function studySessionKey(hash: string): string | null {
  if (!hash.startsWith("#study=")) return null;
  const token = hash.slice(7);
  if (!/^[a-zA-Z0-9-]+$/.test(token)) throw new Error("Invalid impedance study identifier.");
  return PREFIX + token;
}

export function readStudySession(hash: string, storage: Pick<Storage, "getItem">): StudySessionData | null {
  const key = studySessionKey(hash);
  if (!key) return null;
  const text = storage.getItem(key);
  if (!text) throw new Error("This impedance study is not available in this tab.");
  return parseSession(text);
}

/** Validate a stored circuit + view (an impedance study or the autosaved draft). */
export function parseSession(text: string): StudySessionData {
  const data = JSON.parse(text) as StudySessionData;
  const view = data?.view;
  if (data?.version !== 1 || typeof data.circuit !== "string" || !view
    || ![view.scale, view.originX, view.originY, view.gridSize].every(Number.isFinite)
    || view.scale < 0.25 || view.scale > 4 || view.gridSize <= 0) {
    throw new Error("Invalid saved circuit.");
  }
  if (!Serializer.loadDocument(data.circuit).metadata) throw new Error("Missing circuit analysis metadata.");
  return { version: 1, circuit: data.circuit,
    view: { scale: view.scale, originX: view.originX, originY: view.originY, gridSize: view.gridSize } };
}

/** Reserve during the menu click, before performing any potentially expensive work. */
export function reserveStudyTab(): Window | null {
  try { return window.open("about:blank", "_blank"); } catch { return null; }
}

export function closeStudyTab(tab: Window | null): void {
  try { tab?.close(); } catch { /* A blocked/closed browser context needs no cleanup. */ }
}

export function deliverStudy(tab: Window | null, data: StudySessionData, appURL: string): boolean {
  if (!tab) return false;
  try {
    if (tab.closed) return false;
    const token = globalThis.crypto?.randomUUID?.() ?? Date.now().toString(36) + "-" + Math.random().toString(36).slice(2);
    const key = PREFIX + token;
    // Write into the child's storage, never the original tab's storage namespace.
    tab.sessionStorage.setItem(key, JSON.stringify(data));
    tab.opener = null;
    const url = new URL(appURL);
    url.hash = "study=" + token;
    tab.location.replace(url.href);
    return true;
  } catch {
    closeStudyTab(tab);
    return false;
  }
}

export function saveStudySession(hash: string, storage: Pick<Storage, "setItem">, data: StudySessionData): void {
  const key = studySessionKey(hash);
  if (key) storage.setItem(key, JSON.stringify(data));
}
