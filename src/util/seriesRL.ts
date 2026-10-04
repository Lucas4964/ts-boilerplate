import { ElementRegistry } from "../elements/ElementRegistry";
import { ResistorElm } from "../elements/ResistorElm";
import { InductorElm } from "../elements/InductorElm";

export const LENGTH_UNITS = ["m", "km", "ft"] as const;
export const SERIES_RL_BASES = [...LENGTH_UNITS, "1000 ft"] as const;
export type LengthUnit = typeof LENGTH_UNITS[number];
export type SeriesRLBase = typeof SERIES_RL_BASES[number];

export interface SeriesRLSettings {
  resistancePerUnit: number;
  reactancePerUnit: number;
  referenceFrequency: number;
  base: SeriesRLBase;
  lengthUnit: LengthUnit;
}

export interface SeriesRLParameters extends SeriesRLSettings {
  length: number;
}

export interface SeriesRLTotals {
  resistance: number;
  reactance: number;
  inductance: number;
}

const METERS: Record<SeriesRLBase, number> = { m: 1, km: 1000, ft: 0.3048, "1000 ft": 304.8 };
const positive = (value: number): boolean => Number.isFinite(value) && value > 0;

export function calculateSeriesRL(params: SeriesRLParameters): SeriesRLTotals {
  if (!positive(params.resistancePerUnit)) throw new Error("Resistance must be finite and greater than zero.");
  if (!positive(params.reactancePerUnit)) throw new Error("Reactance must be finite and greater than zero.");
  if (!positive(params.referenceFrequency)) throw new Error("Catalog frequency must be finite and greater than zero.");
  if (!positive(params.length)) throw new Error("Length must be finite and greater than zero.");
  if (!SERIES_RL_BASES.includes(params.base) || !LENGTH_UNITS.includes(params.lengthUnit)) {
    throw new Error("Choose valid length units.");
  }
  const count = params.length * (METERS[params.lengthUnit] / METERS[params.base]);
  const resistance = params.resistancePerUnit * count;
  const reactance = params.reactancePerUnit * count;
  // The catalog frequency defines L; the simulation frequency does not change it.
  const inductance = reactance / params.referenceFrequency / (2 * Math.PI);
  if (!positive(resistance) || !positive(reactance) || !positive(inductance)) {
    throw new Error("Calculated totals must be finite and greater than zero. Adjust the values or units.");
  }
  return { resistance, reactance, inductance };
}

export function createSeriesRL(params: SeriesRLParameters, snap: (v: number) => number): [ResistorElm, InductorElm] {
  const totals = calculateSeriesRL(params);
  const resistor = ElementRegistry.createByName("ResistorElm", 0, 0);
  const inductor = ElementRegistry.createByName("InductorElm", 0, 0);
  if (!(resistor instanceof ResistorElm) || !(inductor instanceof InductorElm)) {
    throw new Error("Series R-L components are unavailable.");
  }
  // Adjacent value labels need more room than the minimum single-element size.
  const rSize = snap(resistor.getDefaultDragOffset().dx * 2);
  const lSize = snap(inductor.getDefaultDragOffset().dx * 2);
  resistor.resistance = totals.resistance;
  inductor.inductance = totals.inductance;
  resistor.setPosition(0, 0, rSize, 0);
  inductor.setPosition(rSize, 0, rSize + lSize, 0);
  return [resistor, inductor];
}
