import "./styles.css";
import { loadDisplaySettings } from "./util/format";
import { Simulator } from "./core/Simulator";
import { ElementRegistry } from "./elements/ElementRegistry";
import type { SimElement } from "./elements/SimElement";
import { readStudySession, saveStudySession, studySessionKey } from "./io/StudySession";
import { Serializer } from "./io/Serializer";
import { CircuitTextDialog } from "./ui/CircuitTextDialog";

// App bootstrap — the analog of circuitjs1.java's onModuleLoad(): grab the DOM
// shell, build the Simulator, load a demo circuit, and start.
const canvas = document.getElementById("canvas") as HTMLCanvasElement;
const toolbar = document.getElementById("toolbar") as HTMLElement;
const infobar = document.getElementById("infobar") as HTMLElement;
const infopanel = document.getElementById("infopanel") as HTMLElement;

loadDisplaySettings();
const sim = new Simulator({ canvas, toolbar, infobar, infopanel });
let studyError: string | null = null;
try {
  if (studySessionKey(window.location.hash)) {
    const study = readStudySession(window.location.hash, window.sessionStorage)!;
    sim.commands.restoreDocument(Serializer.loadDocument(study.circuit));
    Object.assign(sim, study.view);
    document.title = "Impedance Study";
    window.addEventListener("pagehide", () => {
      try {
        saveStudySession(window.location.hash, window.sessionStorage, { version: 1, circuit: sim.commands.documentText(),
          view: { scale: sim.scale, originX: sim.originX, originY: sim.originY, gridSize: sim.gridSize } });
      } catch (error) { console.warn("Could not preserve impedance study on reload.", error); }
    });
  } else loadDemoCircuit(sim);
} catch (error) {
  studyError = error instanceof Error ? error.message : "Could not restore this study.";
  document.title = "Impedance Study";
}
sim.init();
if (studyError) CircuitTextDialog.open("error", studyError);

// Dev-only: expose the simulator for debugging in the browser console.
if (import.meta.env.DEV) {
  (window as unknown as { sim: Simulator }).sim = sim;
}

// A small RC charging circuit so the app does something on first load.
// Two ground symbols share node 0, which closes the loop without a wire element
// (connections are made by overlapping posts — see README).
function loadDemoCircuit(s: Simulator): void {
  const make = (type: string, x: number, y: number, x2: number, y2: number): SimElement => {
    const e = ElementRegistry.createByName(type, x, y)!;
    e.setPosition(x, y, x2, y2);
    return e;
  };

  const src = make("DCVoltageElm", 192, 352, 192, 160); // 5 V, bottom=gnd, top=A
  const res = make("ResistorElm", 192, 160, 384, 160); // A -> B
  const cap = make("CapacitorElm", 384, 160, 384, 352); // B -> gnd
  const g1 = make("GroundElm", 192, 352, 192, 392);
  const g2 = make("GroundElm", 384, 352, 384, 392);

  s.elmList = [src, res, cap, g1, g2];
  s.needAnalyze();
}
