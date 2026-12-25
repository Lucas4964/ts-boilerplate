import { getShortUnitText } from "./format";

/** Transformer data as printed on its nameplate / test report. */
export interface Nameplate {
  power: number; // rated apparent power (VA); of the three phases in a 3φ unit
  primaryVoltage: number; // rated voltages (V RMS); line voltages in a 3φ unit
  secondaryVoltage: number;
  impedance: number; // short-circuit impedance (%)
  xr: number; // X/R of the short-circuit impedance
  noLoadCurrent: number; // no-load (magnetizing) current (% of rated current)
  frequency: number; // rated frequency (Hz): turns the reactances into inductances
}

/** Two coupled windings with series resistance: V = R·I + L·dI/dt + M·dI'/dt. */
export interface CoupledWindings { l1: number; l2: number; m: number; r1: number; r2: number }

export const NAMEPLATE_FIELDS: { key: keyof Nameplate; label: string }[] = [
  { key: "power", label: "Rated Power (VA)" },
  { key: "primaryVoltage", label: "Rated Primary Voltage (V RMS)" },
  { key: "secondaryVoltage", label: "Rated Secondary Voltage (V RMS)" },
  { key: "impedance", label: "Short-Circuit Impedance Z (%)" },
  { key: "xr", label: "X/R Ratio" },
  { key: "noLoadCurrent", label: "No-Load Current I0 (%)" },
  { key: "frequency", label: "Rated Frequency (Hz)" },
];

export function nameplateProblem(key: keyof Nameplate, value: number): string | null {
  if (!Number.isFinite(value) || value <= 0) return "Enter a number greater than zero.";
  if ((key === "impedance" || key === "noLoadCurrent") && value > 50) return "Enter a percentage up to 50.";
  return null;
}

/**
 * Windings that reproduce the nameplate EXACTLY in the standard tests, instead of
 * the usual approximations (k² ≈ 1 − Lcc/L1, R split in two):
 *  - open secondary: |R1 + jX1| = Zbase/I0, and the secondary shows its rated voltage;
 *  - shorted secondary: R1 + jX1 + (kX1)²/(R2' + jX1) = R + jX, the given Z% and X/R.
 * R1 is half of R; R2' (referred to the primary), k and the turns follow. Core
 * losses are not represented: the no-load current is purely magnetizing.
 */
export function windingsFromNameplate(p: Nameplate): CoupledWindings {
  const base = p.primaryVoltage ** 2 / p.power;
  const z = (p.impedance / 100) * base;
  const r = z / Math.hypot(1, p.xr);
  const x = r * p.xr;
  const r1 = r / 2;
  const open = base / (p.noLoadCurrent / 100);
  const x1 = Math.sqrt(open ** 2 - r1 ** 2);
  const r2 = (x1 * r1) / (x1 - x); // referred to the primary
  const k = Math.min(1, Math.sqrt(r1 * r2 + (x1 - x) * x1) / x1);
  const n = ((p.primaryVoltage / p.secondaryVoltage) * k * x1) / open;
  const l1 = x1 / (2 * Math.PI * p.frequency);
  return { l1, l2: l1 / n ** 2, m: (k * l1) / n, r1, r2: r2 / n ** 2 };
}

/** "13.8000kV" → "13.8kV": nameplate values are exact, trailing zeros say nothing. */
function short(value: number, unit: string): string {
  return getShortUnitText(value, unit).replace(/\.(\d*?)0+(?=\D*$)/, (_, digits: string) => (digits ? "." + digits : ""));
}
export function nameplateLabels(p: Nameplate): [power: string, voltages: string] {
  return [short(p.power, "VA"), short(p.primaryVoltage, "V") + "/" + short(p.secondaryVoltage, "V")];
}
export function nameplateInfo(p: Nameplate): string {
  return `Z = ${short(p.impedance, "")}%   X/R = ${short(p.xr, "")}   I0 = ${short(p.noLoadCurrent, "")}%`;
}

export function dumpNameplate(p: Nameplate): number[] {
  return [1, ...NAMEPLATE_FIELDS.map(({ key }) => p[key])];
}
/** Inverse of dumpNameplate; null when the record has none (every older file). */
export function loadNameplate(a: number[]): Nameplate | null {
  if (a[0] !== 1) return null;
  return Object.fromEntries(NAMEPLATE_FIELDS.map(({ key }, i) => [key, a[i + 1]])) as unknown as Nameplate;
}
