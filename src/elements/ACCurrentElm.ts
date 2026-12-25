import { CurrentElm } from "./CurrentElm";
import { SimElement } from "./SimElement";
import { registerElement } from "./ElementRegistry";

// AC current source: a sinusoid. Same (empty) matrix structure as DC, but the
// value is pushed to the right-hand side every timestep (see CurrentElm.doStep).
export class ACCurrentElm extends CurrentElm {
  constructor(x: number, y: number) {
    super(x, y);
    this.waveform = CurrentElm.WF_AC;
    this.currentValue = 1;
    // Born at the global frequency, so transient and phasor describe one circuit.
    this.frequency = SimElement.analysisFrequency;
  }

  override getType(): string {
    return "ACCurrentElm";
  }
}

registerElement({
  name: "ACCurrentElm",
  label: "AC Current",
  group: "Sources",
  dumpType: 205,
  ctor: (x, y) => new ACCurrentElm(x, y),
});
