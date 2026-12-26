// Engineering-notation formatting (port of CircuitElm.getUnitText) plus a
// permissive parser for the edit dialog.

import type { Complex } from "../core/Complex";

export interface DisplaySettings {
  engineeringPrefixes: boolean;
  decimalPlaces: number;
}

export const DEFAULT_DISPLAY_SETTINGS: Readonly<DisplaySettings> = {
  engineeringPrefixes: true,
  decimalPlaces: 4,
};
const SETTINGS_KEY = "circuit-display-settings";
let settings: DisplaySettings = { ...DEFAULT_DISPLAY_SETTINGS };

export function getDisplaySettings(): Readonly<DisplaySettings> {
  return { ...settings };
}

export function setDisplaySettings(value: Partial<DisplaySettings>, persist = true): void {
  if (typeof value.engineeringPrefixes === "boolean") settings.engineeringPrefixes = value.engineeringPrefixes;
  if (Number.isInteger(value.decimalPlaces) && value.decimalPlaces! >= 0 && value.decimalPlaces! <= 12) {
    settings.decimalPlaces = value.decimalPlaces!;
  }
  if (persist) {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* Storage is optional. */ }
  }
}

export function loadDisplaySettings(): void {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null");
    if (saved && typeof saved === "object") setDisplaySettings(saved as Partial<DisplaySettings>, false);
  } catch { /* Keep defaults when storage is unavailable or invalid. */ }
}

export function formatNumber(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  const text = Math.abs(v) >= 1e21
    ? v.toLocaleString("en-US", { useGrouping: false, minimumFractionDigits: settings.decimalPlaces, maximumFractionDigits: settings.decimalPlaces })
    : v.toFixed(settings.decimalPlaces);
  return Number(text) === 0 ? (0).toFixed(settings.decimalPlaces) : text;
}

function unitText(v: number, unit: string, sp: string): string {
  const va = Math.abs(v);
  if (!settings.engineeringPrefixes || va === 0 || !Number.isFinite(v)) return formatNumber(v) + sp + unit;
  if (va < 1e-9) return formatNumber(v * 1e12) + sp + "p" + unit;
  if (va < 1e-6) return formatNumber(v * 1e9) + sp + "n" + unit;
  if (va < 1e-3) return formatNumber(v * 1e6) + sp + "µ" + unit;
  if (va < 1) return formatNumber(v * 1e3) + sp + "m" + unit;
  if (va < 1e3) return formatNumber(v) + sp + unit;
  if (va < 1e6) return formatNumber(v * 1e-3) + sp + "k" + unit;
  if (va < 1e9) return formatNumber(v * 1e-6) + sp + "M" + unit;
  return formatNumber(v * 1e-9) + sp + "G" + unit;
}

/** Engineering notation with a space before the unit, e.g. "4.7 kΩ". */
export function getUnitText(v: number, unit: string): string {
  return unitText(v, unit, " ");
}

/** Compact engineering notation with no space, e.g. "4.7kΩ", "15µF", "1H".
 *  Used for on-canvas component labels (matches CircuitJS getShortUnitText). */
export function getShortUnitText(v: number, unit: string): string {
  return unitText(v, unit, "");
}

/** A given value as on a nameplate, "13.8kV": no more digits than it has, up to five. It
 *  fits in a block whatever the decimal places chosen for results. */
export function getRatingText(v: number, unit: string): string {
  const step = v === 0 ? 0 : Math.max(-4, Math.min(3, Math.floor(Math.log10(Math.abs(Number(v.toPrecision(5)))) / 3)));
  return Number((v / 10 ** (3 * step)).toPrecision(5)) + "pnµm kMG"[step + 4].trim() + unit;
}

/**
 * Format a complex quantity in polar form for the info panel:
 *   "<magnitude> <unit> ∠ <angle>°"
 * Reuses {@link getUnitText} for the magnitude (engineering notation) and shows
 * the phase in degrees. A (near-)zero phasor drops the angle.
 */
export function formatPolar(c: Complex, unit: string): string {
  const mag = c.abs();
  const magText = getUnitText(mag, unit);
  if (mag < 1e-14) return magText;
  const deg = (c.arg() * 180) / Math.PI;
  return `${magText} ∠ ${formatNumber(deg)}°`;
}

/** Compact polar "mag∠deg°" without unit, for rows with one value per phase. */
export function compactPolar(c: Complex): string {
  return getShortUnitText(c.abs(), "") + "∠" + formatNumber(c.abs() < 1e-14 ? 0 : (c.arg() * 180) / Math.PI) + "°";
}
/** A quantity with one value per phase, for the info panel. */
export interface PhaseRow { label: string; tags: string[]; values: string[] }
/** Between two phases in a row; the panel draws it as a vertical rule. */
export const PHASE_BAR = " │ ";
/** The rows "V  A <val> │ B <val> │ C <val>" of one table, each column as wide as its widest value. */
export function phaseTable(rows: PhaseRow[]): string[] {
  const widest = (texts: (string | undefined)[], least: number): number => Math.max(least, ...texts.map((t) => t?.length ?? 0));
  const label = widest(rows.map((r) => r.label), 0) + 2;
  return rows.map((row) => row.label.padEnd(label) + row.values.map((value, i) =>
    // Never narrower than an ordinary reading, or the columns would shake while a transient runs.
    row.tags[i].padEnd(widest(rows.map((r) => r.tags[i]), 0)) + " " + value.padEnd(widest(rows.map((r) => r.values[i]), 10))).join(PHASE_BAR));
}
/** Power factor of a complex power, with its kind: "0.9200 lag". */
export function powerFactorText(s: Complex, none: string): string {
  const size = s.abs();
  return size === 0 ? none : formatNumber(Math.abs(s.re) / size) + (s.im > 1e-9 * size ? " lag" : s.im < -1e-9 * size ? " lead" : "");
}

/** Rectangular form, preserving signed components but suppressing displayed negative zero. */
export function formatRectangular(c: Complex, unit: string): string {
  const imaginary = getUnitText(c.im, unit);
  const signedImaginary = imaginary.startsWith("-") ? "- j" + imaginary.slice(1) : "+ j" + imaginary;
  return `${getUnitText(c.re, unit)} ${signedImaginary}`;
}

/**
 * Editable values always retain their round-trip precision, independently of
 * display preferences. The parser still accepts engineering suffixes.
 */
export function formatForEdit(v: number): string {
  return String(v);
}

const SUFFIXES: Record<string, number> = {
  p: 1e-12,
  n: 1e-9,
  u: 1e-6,
  "µ": 1e-6,
  m: 1e-3,
  k: 1e3,
  M: 1e6,
  G: 1e9,
};

/** Parse "4.7k", "4,7k", "100n", "2.2M", "0.001" etc. Returns NaN if unparseable.
 *  A comma is a decimal separator, never a thousands one: "1,000" is 1 and
 *  "1,234.5" is refused. */
export function parseUnit(text: string): number {
  const m = text.trim().replace(/^([^.,]*),([^.,]*)$/, "$1.$2").match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)\s*([pnumµkMG]?)$/);
  if (!m) return NaN;
  const base = parseFloat(m[1]);
  if (!Number.isFinite(base)) return NaN;
  const suffix = m[2];
  const value = suffix && SUFFIXES[suffix] ? base * SUFFIXES[suffix] : base;
  return Number.isFinite(value) ? value : NaN;
}
