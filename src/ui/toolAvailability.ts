import type { AnalysisMode } from "../core/SimulationManager";

// DC-only sources have no phasor, and constant power (P, PF) only exists in AC
// steady state, so each kind can only be inserted in its own analysis mode.
const DC_ONLY = new Set(["DCVoltageElm", "DCCurrentElm"]);
const PHASOR_ONLY = new Set(["ControlledImpedanceElm", "WyeLoadElm", "DeltaLoadElm"]);
export const RESTRICTED_TOOLS = [...DC_ONLY, ...PHASOR_ONLY];

export function isToolAvailable(tool: string, mode: AnalysisMode): boolean {
  return !(mode === "phasor" ? DC_ONLY : PHASOR_ONLY).has(tool);
}
