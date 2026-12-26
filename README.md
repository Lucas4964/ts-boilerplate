# Canvas Simulator Boilerplate (TypeScript)

A reusable starting point for building **interactive canvas simulators** with a
**pluggable element model**. It is an architectural port of
[CircuitJS1](https://github.com/sharpie7/circuitjs1) (originally Java + GWT) to
modern **TypeScript + HTML + Canvas**, preserving the *patterns* — orchestrator,
managers, element base + registry, MNA engine, render loop — without the GWT
toolchain.

The included reference domain is a small **circuit simulator** with a dozen-plus
elements (wire, resistor, capacitor, inductor, single- and three-phase
transformers, single- and three-phase loads, DC/AC voltage sources, DC/AC current
sources, ground, a series ammeter, and voltage/differential/current probes). Swap the domain by replacing
the engine + elements behind the same seams.

## Quick start

Requires Node.js 18+.

```bash
npm install
npm run dev        # Vite dev server with HMR -> http://localhost:5173
npm run build      # type-check (tsc --noEmit) + production build to dist/
npm run preview    # serve the production build
npm run electron   # optional desktop wrapper (after build; needs `npm i -D electron`)
```

On load you get a demo RC circuit. Press **Run** to watch the capacitor charge.

### Run it without the terminal (Windows)

Double-click **`run-simulator.bat`**. On first launch it installs dependencies
and builds; then it starts a local server and opens the simulator in your
default browser at `http://localhost:4173`. It rebuilds on every launch, so it
always reflects the current code. **Node.js is the only prerequisite**
(https://nodejs.org). Closing the console window stops the server. (The static
`dist/` can't be opened straight from `file://` because browsers block ES-module
scripts over that protocol — hence the tiny local server.) On macOS/Linux use
`npm run dev` instead.

## What changed in the calculation review

The numerical review changed some results. Check these points before reusing older
circuits:

- **AC source values are RMS in both modes.** Phasor mode always read them as RMS;
  transient mode used the same number as the peak. Transient now drives
  `√2 · V · cos(ωt + φ)`, so **the transient waveforms of older saved circuits are
  √2 times larger**. Phasor results did not change. If you had typed a peak value,
  divide it by √2.
- **Time step.** The toolbar has a **Δt (s)** field (default `5u`, saved with the
  circuit). The step is shortened to 1/64 of the period of the fastest source, and
  the status bar says so. A circuit with a time constant close to Δt still needs a
  smaller Δt.
- **Start and edits.** The first step after a reset or an edit is taken as two
  backward-Euler half steps, which removes the numerical ringing of capacitors on
  ideal sources and the error at the start of short transients.
- **Wires and grounds show their real voltage and current**, by Kirchhoff's current
  law. In a closed loop of ideal wires the split is undefined, and is shown as such.
- **Source frequency.** Transient uses each source's own frequency, phasor the global
  one. The status bar warns when they differ, and **Analysis > Set All Sources to
  f (Hz)** makes them equal.
- **Invalid values are refused with a message** (R = 0, C < 0, k > 1...), in the edit
  dialog and on import, instead of being ignored or producing NaN.
- **A stopped transient keeps its last readings**, also while you edit. They belong to
  the last solved instant; run the simulation to update them.

## Protecting your work and your connections

- A **red circle** marks a terminal that lies on another element without being
  connected to it (for example a wire that passes over a terminal). Connections
  exist only where terminals share a grid point.
- The circuit is saved as a draft in this browser on every change, and comes back when
  you reopen the page. The draft is one per browser and address, so keep real projects
  as files: **Export > Download** and **Import > Open File...**.
- **Undo** (Ctrl/Cmd+Z) and **Redo** (Ctrl+Y or Ctrl/Cmd+Shift+Z) are also in the Edit
  menu.
- Fields accept a decimal comma (`4,7k`). A number with both separators is refused,
  because it is ambiguous.

## Short circuit and Thevenin

**Analysis > Short Circuit / Thevenin** (phasor mode) asks for one point, two points or
the three phases, picked by clicking terminals or wires. It shows, for each fault, the
steady RMS current, the peak, the short-circuit power, the voltage before the fault, the
Thevenin impedance and X/R. Three points give the three-phase, line-to-line and
phase-to-ground faults. Fault impedance and voltage factor can be typed in.

- Only the sources that are drawn feed the fault: **motor contribution is not included**,
  and neither is the change of a generator's reactance with time.
- The feeding network's own impedance must be drawn. At an ideal source the current is
  unlimited.
- The peak is `κ·√2·I`, with the κ of IEC 60909-0. The voltage factor is 1 by default;
  enter the one your standard asks for.
- Constant-power loads are ignored by default, or can count as constant impedances. R, L
  and C always take part.
- Phase-to-ground faults through a transformer follow the bank model described under
  *Three-phase transformer*.

## Report and voltage drop

**Analysis > Report** (phasor mode) opens beside the circuit and follows every change:
power balance, loads, buses, lines and transformers, and sources. The ids of the report
(`R1`, `LOAD1`, `N3`...) are drawn on the canvas while it is open, and clicking a row
selects its elements.

- **Drop** is measured from the **voltage without load**, calculated by solving the
  circuit without its loads, so it crosses transformers of any connection. Typing a
  **nominal voltage** for a level replaces it. For the buses of a grounded network that is
  the voltage to ground, not between phases.
- The drop of a section is the difference between its two ends, so drops add up along the
  way to a bus.
- R, L and C can be part of a line or of a load. The report decides by the voltage they
  take (more than half of the local voltage is a load). Change it with **Counts as**; the
  choice is saved with the circuit. An R and an L in series count as one line or load.
- **Highlight drops above (%)** is yours to fill in: no limit of a standard is built in.
- **Transformer loading** appears for transformers specified by nameplate data.
- **Download CSV** uses `;` and a decimal comma.

- A **three-phase load** is one row: its mean line voltage, its highest line current, its
  total power and the drop of its worst phase. Loads that no source reaches are named above
  the tables and left out of the figures.

## Loads

**Components > Loads** has six elements. A plain click places one, and its data dialog
opens at once with the values of the last load of that type, the first number selected.

| | Terminals | Constant power (PQ) | Series R-L-C |
|---|---|---|---|
| Single phase | 2 | **Q** | **Z** |
| Three phase, wye | A, B, C and neutral N | **Y** | menu |
| Three phase, delta | A, B, C | **D** | menu |

To enter several loads: press **Y**, click, type the power, **Enter**; then **Enter** again
(or Space) brings the next one to the cursor. Placing a load and filling it in is one undo
step; **Esc** in the dialog keeps the load with the inherited values.

**Constant power (PQ)**, phasor mode only (open circuit in transient):

- Typed as **P + PF**, **P + Q** or **S + PF**. Positive Q is inductive. P + Q accepts P = 0;
  P = Q = 0 is an open circuit. Negative active power is not supported.
- A three-phase load takes a **three-phase total**, shared equally, or one value **per phase**
  (A, B, C in a wye; A-B, B-C, C-A in a delta).
- With **N not connected**, an unbalanced constant-power wye has no stable operating point
  (see *Isolated star points* below). The panel says that N is open; connect it, or use a
  delta or an R-L-C load.

**Series R-L-C**, in both modes, follows ATP: **0 takes that element away**, and R = L = C = 0
opens the branch. The three-phase blocks have one branch per phase, all equal or each its own.

- L and C are typed in H and F, or as reactances in Ω at the analysis frequency. The stored
  values are always H and F.
- Or the load is given as the **power it takes at a rated voltage** (between phases, in a
  three-phase load) and frequency. At another voltage the power follows V². **P + Q with
  P = 0 and a negative Q is a capacitor bank**, given by its kvar.
- Changing between the two forms keeps the impedance at the analysis frequency. As a power,
  an L and a C together become the single reactance they leave.
- An L and a C that cancel exactly, without R, are refused in phasor mode with a message.

The panel of a three-phase load shows **one column per phase**, separated by vertical rules:
what was typed for each phase, V, I, P, Q and the **power factor** (`lag` or `lead`), so that an
unbalanced load can be checked phase by phase. The totals are in the line below.

A constant-power load that **no source reaches** (still to be wired, connected at one end only,
or on a dead part of the circuit) takes no power and does not disturb the solution of the
rest. The status bar counts these loads, and each one says so in its panel.

## Display and Copy/Paste

- **Display** controls automatic engineering prefixes and exactly **0 to 12
  decimal places** (including trailing zeros). The default is prefixes enabled
  and four places. Preferences are saved in this browser and can be reset with
  **Restore defaults**. They affect labels and results only, never the solver,
  stored parameters or exported circuit data.
- Property fields retain the full parameter precision and accept engineering
  suffixes such as `4.7k`, `100n` and `2.2M`. Opening and confirming a dialog
  without changing fields preserves the parameters.
- The values inside a transformer or load block are written as on a nameplate
  (`45kVA`, `13.8kV`), so that they fit.
- **Edit > Copy/Paste**, the context menu, or **Ctrl/Cmd+C / Ctrl/Cmd+V** copy
  the selected elements within the current tab. After Paste, move the preview
  and click to place it on the grid; Escape or right-click cancels. A pasted
  group is selected and can be undone in one step. Control links inside the
  copied group point to the new elements; links outside it keep their original
  target while it exists. Text fields keep their normal clipboard shortcuts.

Run `npm test` for focused numerical, formatting, serialization and clipboard
regression tests, and `npm run build` for type checking and production output.

Import and Export use multiline text dialogs to preserve one element per line.
Import also recovers records concatenated by older single-line dialogs, even
without spaces between records. Invalid text displays an error and leaves the
current circuit intact; successful imports can be undone. New exports include
optional analysis-mode and global-frequency metadata; import and undo restore
it when present. Older files keep the current toolbar settings.

## Independent Impedance Studies

In Phasor mode, **Analysis > Create Impedance Study...** captures a separately
solved copy of the current circuit. Constant-power loads become ordinary series
R-L or R-C elements at that operating point. Resistive and purely reactive loads
use one component; zero-power loads become true **Open Circuit** elements. A
three-phase load becomes a three-phase R-L-C block on the same terminals.
The original circuit, results, undo history and internal clipboard are unchanged.

The copy is solved again and its external voltages and preserved terminal
currents must agree within `1e-6 * max(1, abs(reference))`. Failed, limited or
non-finite flows, unsafe intermediate-node geometry and failed equivalence checks
reject the study. New series nodes use the grid, avoid existing terminals and
component/wire spans, and search up to 32 perpendicular grid steps.

Each execution opens a separate **Impedance Study** browser tab with its own
simulation, empty history and clipboard, and the original frequency and view.
Its physical R/L/C values remain fixed: changing voltage no longer holds power
constant, and changing frequency changes reactance normally. Apply a short only
with a suitable feeding impedance; ideal-source/ideal-wire loops can still be
singular. This is operating-point load conversion, not a Thevenin equivalent.

Voltage controls of split loads use a differential probe across the whole pair.
Current controls retain the original direction. Current probes preserve their
chosen terminal through save/load, including multi-terminal devices; moving,
rotating or pasting a probe resumes identification by position. These optional
probe associations and the existing R/L/C records survive export/import and undo.

Study documents are stored in the new tab's `sessionStorage`, without an opener
link to the original. Reload preserves the latest circuit, mode, frequency and
view, but starts with empty history. Closing the tab ends that session. If a popup
or storage is blocked, the converted document is offered in the export dialog.
An invalid/missing study session shows an error instead of loading the demo.
The solver's existing GMIN regularization also applies to new series nodes; if
its influence exceeds the equivalence tolerance, conversion is rejected.

## Using it

- **Toolbar:** Run/Stop, Reset, a **Select** tool, one button per element, Delete,
  Clear, Export/Import (plain text), **Zoom +/−/Reset View**, an **analysis mode
  toggle (Transient / Phasor)** with a frequency field, and a Speed slider.
- **Place an element:** click its toolbar button (or press its **shortcut key**,
  below), then drag on the canvas (a plain click drops a default-sized one). The
  tool reverts to Select after.
- **Draw a wire** by dragging from one end to the other, or by clicking one end and
  then the other. Each command draws one wire. **Esc** or a **right-click** gives
  up a wire that was started.
- **Repeat the last command** with **Enter** or **Space**, as in AutoCAD: another
  element, wire, R-L section, paste, rotation or short circuit. The status bar shows
  what will be repeated. A repeated load brings a copy of the last one. Commands that
  remove something are never repeated.
- **Connect elements** by overlapping their endpoints on the same grid point,
  or run a **Wire** between them (a wire merges its two endpoints into one node).
  Multiple **Ground** symbols also all share node 0.
- **Select/move:** Select tool — hovering highlights (cyan) the element the next
  click will act on, exactly like CircuitJS. Hit-testing is a faithful port of
  Falstad's `mouseSelect`: pure **world-coordinate bounding-box containment**
  (each element sets a tight box: post span ± the symbol's half-width), with
  ties broken by the distance to the element's axis and a wire opting out
  beyond 10 units (so a long wire crossing a part doesn't steal its clicks),
  plus a "near a post" fallback (√26 units) for tiny elements. Because there is
  **no screen-pixel tolerance**, selection behaves identically at any zoom
  level. Click to select, drag the body to move. Drag on **empty space** to
  rubber-band a **selection box** — every element it touches is selected (then
  **Delete** removes them all).
- **Expand/compress:** drag an element's **endpoint handle** to lengthen or
  shorten it (resize one terminal while the other stays put). Ground is a
  single-terminal symbol but still exposes both ends, so you can stretch and
  reorient it too.
- **Rotate:** **right-click a component** for a context menu with **Rotate 90°
  right / left / 180°** (grid-based, so terminals stay on the grid — no arbitrary
  angles). A single component spins around its own centre; a multi-selection
  rotates rigidly around the group centre (connections are preserved). Linear
  parts (R/L/C, sources, meters, wires, ground, probes) rotate by transforming
  their two endpoints; the **transformers** carry a persisted orientation and
  redraw via a canvas transform, so coils/terminals/hitbox all follow while the
  labels stay horizontal. Rotation never changes the electrical result (the
  solver depends only on terminal topology) and is undoable.
- **Zoom & pan:** the **mouse wheel** zooms toward the cursor; **middle- or
  right-drag empty space** pans the view (a right-click on a component opens the
  rotate menu instead). Zoom buttons / keys zoom around the canvas centre.
- **Info panel:** select an element to show its live electrical quantities
  (current, voltage drop, value, power, and the circuit operating frequency `fo`
  when an AC source is present) in a panel at the bottom-right — the analog of
  CircuitJS's info overlay.
- **Value labels:** R/L/C print their value next to the body (always drawn
  horizontally, so they stay legible at any orientation). Transient mode shows
  the physical value with its unit (`1H`, `15µF`, `10`); phasor mode shows the
  impedance in ohms, with a `j` prefix on inductors (`j377`) and `-j` on
  capacitors (`-j265`) to flag the complex reactance.
- **Symbol strokes:** every element is drawn at a **uniform 1.5 px stroke**
  (leads and body alike); selection/hover is shown by the cyan colour only, not
  a thicker line (as in Falstad). The **resistor** (US zigzag) and **inductor**
  (semicircle coil) are ported from CircuitJS1. A **remote controlled source**
  draws as a **diamond** on its lead: `+`/`−` (stacked, the `−` a dash across the
  wire) for a voltage output, or a filled arrow toward `out+` for a current
  output — in the app's own colours (outline only, no fill). The **AC voltage
  source** carries the IEC alternating-current sign `~`, always upright.
- **Voltage reference mark:** R/L/C draw a small white **`*`** beside one
  terminal — the *positive* reference node. It sits next to that terminal's lead,
  just outside the symbol, on the side opposite to the value. The panel shows
  `Vd = V(* terminal) − V(other)`, so a sign tells you the orientation
  relative to the mark. **Sources** also mark their `+` terminal (so an AC
  source's polarity is visible, not just the DC `+/−` glyphs), and a
  normally-biased source reads a positive voltage. The **transformer** marks
  each winding's reference terminal (primary and secondary), i.e. the classic
  **dot convention** (each mark is in the corner between the lead and the coil):
  `V1`/`V2` are measured `*`→un-`*`, so if a primary `*` is
  wired to a source's `−` terminal you'll read `V1 = −V_source` (`5 ∠ 180°`) —
  flip the connection (now visible) to read it in phase.
- **Transformer symbols** follow ATPDraw: two facing coils of fixed size, with the
  leads coming straight from the terminals. The transformer with an iron core has two
  lines between the coils; the ideal one has none and shows its ratio `n:1`. The names
  of the windings (`1`/`2`, or `P`/`S` in the ideal one) appear only while the
  transformer is selected. Ratio and nameplate data are written above the symbol, or at
  its right when the terminals are at the top and bottom.
- **Measurement probes** (no series insertion, no topology change):
  - **V Probe** (1 click): absolute node voltage, `V = V(point) − ground`.
  - **ΔV Probe** (two clicks, point A then B): differential `Vab = V(a) − V(b)`;
    the A—B span is drawn dashed because it is a *measurement*, not a wire.
  - **I Probe** (1 click): a clamp that reads the current of the **specific
    terminal** it sits on — so clamping terminal B of a 3φ transformer reads B's
    line current, not A's. It binds to the nearest current-carrying terminal
    (wires and ground are skipped: select them to read their current in the panel).
  All probes show the reading on canvas and in the info panel, in polar form in
  phasor mode.
  - **Ammeter** (series): unlike the clamp-on I Probe, this one wires **into**
    the branch. It is an **ideal 0 V source** whose branch current is solved as
    an extra unknown — zero inserted voltage drop, exact series current. Same
    model as Falstad's ammeter and SPICE's dummy-`V 0` trick. Works in both modes.
- **Controlled (dependent) sources:** `Sources → Controlled` offers the four
  linear dependent sources — **VCVS** (V→V, gain μ), **VCCS** (V→I,
  transconductance gm), **CCVS** (I→V, transresistance r) and **CCCS** (I→I,
  gain β) — modelled exactly on ngspice's `E/G/H/F` devices (same MNA stamps,
  linear, frequency-independent, valid in both transient and phasor modes).
  **New controlled sources default to REMOTE control**: a clean **2-terminal**
  element (leads + diamond; `+/−` for a voltage output, an arrow for a current
  output; `*` on `out+`) whose control is another component picked on the
  canvas — double-click → **Control → Pick control element…**, then click the
  target. A dashed `ctrl` link shows the binding, and the control equals
  **exactly the value that component's info panel shows** (its `Vd` with its
  own `*` polarity, or its `I` with its own direction). The control element can
  be **changed at any time** (the Pick… option is always offered), and
  switching the Control choice to **Wired terminals (c+/c−)** turns the element
  into the classic 4-terminal box: control pair on the left — parallel for
  voltage control; in series (internal 0 V ammeter) for current control —
  exactly SPICE's "control through a named V source" made self-contained (as
  Falstad's chips do). Positive output current exits the `out+` terminal. Voltage control binds to any 2-terminal element;
  current control binds to anything whose current is expressible during the
  solve — voltage sources and the ammeter (their branch current is already an
  MNA unknown), R (Ohm's law), L/C (their trapezoidal companion — still exact),
  and current sources; **wires can't be bound** (their current is not an unknown of the solve).
  The binding survives save/load and undo; deleting the target falls back to
  the wired pair. The bound coupling stays **inside the matrix** (simultaneous,
  no one-step lag), so results are identical to the wired equivalent.
  **Complex transresistance (CCVS):** the CCVS also takes a **Reactance x (Ω)**,
  making its gain `Z = r + jx` in **phasor mode** (in transient there is no `jX`
  operator, so only `r` applies). This enables the classic **mutually-coupled
  line** model in the phase domain: per phase, wire the self impedance as
  `R_s + L_s` in series, then one CCVS per mutual, bound to the *other* phase's
  ammeter, with `x = X_m` (and `r = R_m` if there is a Carson earth-return
  resistance). Because it implements the full phase-domain Z matrix
  (`V_a = Z_aa·I_a + Z_ab·I_b + …`), it is exact for **unbalanced** systems and
  **untransposed** lines (validated against a hand-solved 2×2 complex system to
  ~1e-8). Note this is the lumped series (short-line) model — no shunt C. A high-gain VCVS makes an ideal-op-amp macro (validated: an
  inverting amp with μ=1e5, R1=1k, Rf=10k reads −9.9989 V — the exact
  finite-gain value). Caveats: a loop of ideal V-outputs is singular (add a
  series resistor), and positive-feedback loops with gain ≥ 1 blow up — physics,
  not a bug.
- **Sources:** the **Sources** menu splits into **Voltage** (AC/DC voltage
  sources) and **Current** (AC/DC current sources). A **current source** is the
  dual of a voltage source: it stamps only the right-hand side (`stampCurrentSource`),
  drives a fixed current with the arrow marking its direction (post 0 → post 1),
  and its terminal voltage is set by the circuit. In **phasor** mode a *DC*
  current source is **open** (a dead current source, the dual of a dead voltage
  source's short), so — like the DC voltage source — it can't be inserted there.
  A current source into an **open** circuit is an ideal singularity; here the
  GMIN-to-ground keeps the matrix solvable, so you'll see a very large (not
  infinite) terminal voltage rather than a crash.
- **Analysis modes:** **Transient** (default) runs the time-domain solver
  described below. **Phasor** does a single AC steady-state solve at the global
  frequency in the toolbar: R/L/C become complex impedances (`Z_L = jωL`,
  `Z_C = 1/jωC`), sources are phasors (magnitude ∠ phase), and the info panel
  shows every quantity in **polar form** (`mag ∠ angle°`), including complex
  power `S = V·conj(I)`. Switching modes keeps the same circuit. All elements
  (including the transformer) work in both modes. Mode-specific behaviour:
  - **Cosine convention, RMS values:** the AC source is `v(t) = √2·V·cos(ωt+φ)` and
    its phasor is `V∠φ`, with V in RMS, so `S = V·conj(I)` is the true power.
    Textbooks that write phasors with peak values (Sadiku) need the magnitude divided
    by √2. Transient and phasor agree.
  - **Frequency field** (`f (Hz)`) is editable only in phasor mode; in transient
    it is disabled. All AC sources share this one global frequency, so an AC
    source's own frequency field shows it read-only while in phasor mode. New AC
    sources start with it.
  - **DC sources** can't be inserted in phasor mode (a DC source has no phasor);
    any existing one is treated as a short circuit (0 V) per superposition.
  - **Inductors/capacitors** can be edited by **impedance (Ω)** or physical value
    (H/F) via a unit combobox in the edit dialog (phasor mode only, default Ω).
    The stored value is always physical; the Ω view is derived from the global
    frequency. Transient mode shows the dialog exactly as before (no combobox).
- **Edit properties:** double-click an element to open the edit dialog. Changes
  preview live; **OK** commits, **Cancel**/**Esc** reverts. Fields accept unit
  strings like `4.7k`, `100n`, `2.2M`. The **coupling coefficient** is shown at
  **full precision** (no rounding) — it is sensitive enough that `0.9999999` must
  not collapse to `1`.
- **Number display:** the Display menu controls prefixes and fixed decimal
  places in the info panel, on-canvas labels, and polar readouts.
- **Keys:** Enter or Space = repeat the last command, **P** = run/stop, Delete = remove selected, Ctrl/Cmd+Z = undo, Ctrl+Y = redo,
  `+`/`−` = zoom, `0`/Home = reset view, Esc = Select tool. **Insertion shortcuts**
  (case-insensitive): **W** = Wire, **R** = Resistor, **L** = Inductor,
  **C** = Capacitor, **T** = Transformer, **G** = Ground, **V** = DC source,
  **A** = Ammeter, **Q** / **Y** / **D** = constant-power load, single-phase / wye /
  delta, **Z** = series R-L-C (DC sources are ignored in phasor mode, and all shortcuts are
  ignored while typing in a field).

## Architecture

| Concern | File | Notes |
|---|---|---|
| Bootstrap | `src/index.ts` | builds the `Simulator`, loads a demo |
| Orchestrator | `src/core/Simulator.ts` | owns the element list + managers (the `CirSim` analog); holds the pan/zoom view transform |
| MNA engine | `src/core/SimulationManager.ts` | transient: `analyzeCircuit` / `stampCircuit` / `runCircuit` + `stamp*`; phasor: `solvePhasor` + complex `stamp*C` |
| Linear solver | `src/core/matrix/Lu.ts`, `LuComplex.ts` | dense LU factor/solve — real (transient) and complex (phasor) |
| Complex numbers | `src/core/Complex.ts` | immutable complex type for the phasor mode |
| Render loop | `src/ui/UIManager.ts` | `requestAnimationFrame`: analyze → stamp → run → draw; applies the view transform + draws the info panel |
| Canvas wrapper | `src/ui/Graphics.ts` | thin layer over `CanvasRenderingContext2D` |
| Input | `src/ui/MouseManager.ts` | place / select / move / resize (endpoint drag) / pan / wheel-zoom / edit |
| Edit dialog | `src/ui/EditDialog.ts` | modal property editor (live preview) |
| Commands + keys | `src/ui/CommandManager.ts` | one dispatch point; minimal undo |
| Toolbar | `src/ui/Menus.ts` | builds toolbar from the registry |
| Element base | `src/elements/SimElement.ts` | the lifecycle contract |
| Element registry | `src/elements/ElementRegistry.ts` | runtime replacement for the GWT generator |
| Elements | `src/elements/*Elm.ts` | the starter elements (incl. an ideal Wire and measurement probes) |
| Loads | `src/elements/LoadElm.ts`, `ThreePhaseLoadElm.ts` | common edit dialog, and the three-phase block; `PowerSpec`/`PowerBranch` hold constant power, `RLCSpec`/`core/SeriesRLC` the R-L-C branch |
| Serialization | `src/io/Serializer.ts` | text dump/load round-trip |
| i18n | `src/i18n/Locale.ts` | string-catalog shim |

### The simulation loop

Each frame `UIManager` runs the CircuitJS-style cycle: if the topology changed,
`analyzeCircuit()` assigns nodes (posts sharing a grid point = one node) and
voltage-source rows, then `stampCircuit()` fills and LU-factors the constant
matrix. While running, `runCircuit()` advances time: per step it calls
`startIteration()` (refresh companion sources), rebuilds the right-hand side via
each element's `doStep()`, back-solves, and distributes node voltages.

In **phasor mode** the same `analyzeCircuit()` node assignment is reused, but
instead of time-stepping, `solvePhasor()` builds a **complex** MNA system
(`[Y]{V}={I}` via each element's `stampPhasor(ω)`), factors/solves it once with
the complex LU, and distributes complex node phasors. It re-solves only when the
circuit, the global frequency, or a value changes (`phasorDirty`).

### The element contract (how the engine talks to elements)

`SimElement` defines: `getPostCount()/getPost()`, `setPoints()` (geometry),
`stamp()` (constant matrix), `startIteration()` + `doStep()` (time-varying),
`calculateCurrent()`, `draw()`, `getEditInfo()/setEditValue()` (properties), and
`dump()/applyDumpAttributes()` (serialization).

## Adding a new element

1. Create `src/elements/MyElm.ts` extending `SimElement` (or `VoltageElm`).
2. Implement `getType()`, `getPostCount()`, `getPost()`, `draw()`, and the
   simulation hooks you need:
   - purely linear (like `ResistorElm`): just `stamp()` + `calculateCurrent()`.
   - reactive/stateful (like `CapacitorElm`): add `startIteration()` + `doStep()`.
3. Add editable properties via `getEditInfo()/setEditValue()` and persistence via
   `getDumpAttributes()/applyDumpAttributes()`.
4. Register it at the bottom of the file:
   ```ts
   registerElement({ name: "MyElm", label: "My Element", group: "Custom",
     ctor: (x, y) => new MyElm(x, y) });
   ```
5. Add `import "./MyElm";` to `src/elements/index.ts`.

It now appears in the toolbar, serializes, and participates in the simulation —
no central switch to edit (the registry is the runtime analog of CircuitJS's
compile-time `ElementFactoryGenerator`).

## Swapping the simulation domain

Keep the managers/registry/render loop; replace `SimulationManager` (and its
`stamp*` API) plus the elements with your domain (springs/masses, fluids, logic,
…). `SimElement`'s geometry/draw/edit/serialize parts are domain-agnostic.

## Scope / known simplifications

This is a boilerplate, not a full circuit simulator. Known simplifications and
good exercises to add: scopes/graphing, nonlinear elements (the engine
has a guarded re-factor branch but no convergence subloop), and matrix
simplification. See the reference project's `INTERNALS.md` for the deeper theory.

For numerical robustness the engine adds a small **GMIN** conductance from every
node to ground (as SPICE does): 1e-12 S where the node has a galvanic path to ground,
and 1e-9 S where it has none, so a floating subcircuit — e.g. a transformer's
galvanically-isolated secondary — stays solvable instead of producing a singular matrix. A loop of *ideal* voltage sources is still singular
(its indeterminacy is in the source rows, not to ground) and is reported as
such — add a series resistance, as you would in SPICE.

The transformer follows SPICE's model (ngspice's coupled mutual inductors): the
*branch-current* formulation — each winding is a current unknown with a branch
equation `V = jωL·I + jωM·I_other` (phasor) / trapezoidal companion (transient),
`M = k·√(L1·L2)`. Because it never inverts `[L]`, it stays well-conditioned up to
ideal coupling (`k = 1`).

### Transformers by nameplate data

The single- and three-phase transformers can be specified by **nameplate data**
(**Specify By** in the edit dialog): rated power, rated voltages (line voltages in the
three-phase unit), short-circuit impedance Z%, X/R, no-load current and rated frequency.
Simulated open- and short-circuit tests give back the I0%, Z% and X/R that were typed.
The panel then shows the loading in % of the rated current.

This is the recommended way for real projects. The older **L and k** form has a leakage
that depends on both numbers: the default three-phase unit (4 H, k = 0.999) drops from
220 V to 210 V with only 10 Ω per phase.

Core losses are not modelled: the no-load current is purely magnetizing. The transformer
does not saturate, so there is no inrush current.

### Ideal transformer

`Transformer (Ideal)` is the textbook two-port with a **single parameter, the
turns ratio N1:N2** — no inductance, no coupling coefficient to tune. It stamps
the two ideal constraints directly (`V1 = n·V2`, `I2 = −n·I1`) with **one** extra
current unknown, so voltage AND current ratios are exact at any frequency —
**including DC** (the ideal two-port transforms any waveform; a physical
transformer would short DC through its magnetizing inductance). With the
secondary open, `I1 = 0` exactly (no magnetizing current). A tiny internal
series resistance (default 1 µΩ, µV-level error) regularises the one genuinely
degenerate topology — a **Δ–Δ bank** of pure ideal constraints, whose delta
circulating current is physically indeterminate — so banks of any connection
(Y-Y, Y-Δ, Δ-Y, **Δ-Δ**) solve without singular matrices. That resistance is an
editable property (**Internal Series Resistance**), so you can push it lower
(e.g. `1e-9`) on topologies that don't need the regularisation, or keep the safe
default. Use the physical
`Transformer` when you want magnetizing/leakage effects; use the ideal one for
clean textbook ratios and effortless banks.

### Fidelity notes (validated against analytic solutions)

Two deliberate deviations from Falstad, both *toward* SPICE:
- **Time-varying sources are evaluated at the end of the step (`t+h`)**, the time
  point the solve actually produces — Falstad evaluates at `t`, which time-shifts
  every waveform by one step. With this, the transient AC steady state matches the
  phasor solve to ~1e-6 relative (measured), instead of lagging by `ωh`.
- **Capacitor `Initial Voltage`** (transient only, applied on Reset/load) — same
  parameter Falstad exposes.

The whole numeric path was audited against CircuitJS1's Java source (LU solvers,
MNA stamps, companion models, sign conventions) and validated end-to-end against
closed-form solutions: DC divider (exact to GMIN), RC/RL step and RC discharge
(&lt;0.05% at t=τ with the default 5 µs step and τ of 100 µs or more), series-RC phasor vs the complex
divider (~1e-7), transient-vs-phasor AC agreement (~1e-6), a loaded single-phase
transformer vs the coupled-inductor equations (~1e-10), the 3φ vector groups
(ratios 1, √3, 1/√3 and shifts 0°/±30° exact), and ammeter ≡ clamp probe ≡
analytic current.

### Three-phase transformer

`3φ Transformer` is a single **6-terminal** block (posts 0–2 = primary A/B/C on
the left, 3–5 = secondary a/b/c on the right). The winding topology is **not**
drawn — it is chosen in the edit dialog by a **vector-group** combobox (connection
+ clock number: `Yy0, Dy11, Dy1, Yd11, Dd0, Yd1`). Internally it is a *bank* of three
coupled single-phase units reusing the same branch-current model, so each phase is
**exactly** the single-phase transformer above (verified: the block is numerically
identical to three discrete single-phase transformers wired the same way). The
connection only decides how each winding's two ends map onto the line terminals /
neutral:

- **Y**: `line_i ↔ neutral` (neutral = ground when grounded, else an internal
  floating node kept solvable by GMIN);
- **Δ⁺**: `line_i ↔ line_(i+1)`, **Δ⁻**: `line_i ↔ line_(i+2)` — the two delta
  orientations are what produce the ±30° clock shift (Δ puts the *line-to-line*
  voltage across the winding).

- **Neutral grounding** is a separate per-Y-side toggle in the dialog
  (`Primary/Secondary neutral = Grounded | Isolated`, shown only for a Y side;
  **default Grounded**). The drawn name reflects it — `Yy0` with both neutrals
  grounded shows as **`YNyn0`**. An **isolated** Y neutral floats: with an
  *unbalanced* load it shifts (the classic Yy neutral instability), so the phase
  voltages go unbalanced even at 1:1 — that is correct physics, not a bug (the
  discrete-transformer bank does the same). Grounding the neutral makes each phase
  independent, so a grounded 1:1 holds the secondary at the primary.
- **Info panel:** every phase, grouped by side — `Vp/Vs` (line-to-ground) and
  `Ip/Is` (line currents) for A/B/C, in polar form in phasor mode.

The editable **ratio is the per-winding turns ratio `N1:N2`** — the *same*
quantity as the single-phase transformer, so each phase of the block is
numerically identical to a discrete single-phase unit (the SPICE / Falstad model,
which has no "nameplate line ratio" concept). The √3 between line and winding
voltage is **not** folded in; it falls out of the connection itself (a Y winding
is wired line-to-neutral and sees `V_line/√3`, a Δ winding sees the full
line-to-line). So a **`1:1` Y–Δ steps the line voltage by √3** (e.g. 220 V line in
→ 127 V line out), exactly like a bank of three single-phase units — the √3 is a
real connection effect, not hidden. `Y–Y` and `Δ–Δ` keep line = line.
Limitations: it is a *bank* model (no zero-sequence
magnetic coupling of a 3-limb core), so phase-to-ground faults and strong unbalance on a
Yy unit with a three-limb core differ from the real one; in the L and k form, leakage is tied to the coupling coefficient
(`L_sc = L·(1−k²)`), so with small loads a low `k` noticeably loads the secondary —
raise `k` toward 1 for a near-ideal 1:1. A **Δ–Δ at exactly `k = 1`** leaves the
delta circulating current indeterminate (singular) — use a realistic `k < 1`.

### Constant power load — phasor only

`Constant Power Load` (and each branch of the three-phase ones) is a load specified by **what it consumes** rather
than by an impedance value: you set the **active power P** and the **power
factor** (inductive/lagging or capacitive/leading), or enter **P and signed Q**
directly, or the **apparent power S** and the power factor. The impedance retunes
itself against whatever voltage it sees, so P and PF hold as the circuit voltage
changes. It is the **constant-PQ load** of power-flow programs — neither Falstad
nor PSpice ships an equivalent primitive.

The model is closed-form. With `S = P + jQ` absorbed, `φ = acos(PF)` and
`Q = ±P·tan(φ)`, from `S = V·conj(I)` and `I = Y·V`:

```
S = |V|²·conj(Y)   ⟹   Y = (P − jQ) / |V|²
```

so the parallel equivalent is `G = P/|V|²`, `B = −Q/|V|²`, and the series
equivalent is `Z = 1/Y = |V|²(P + jQ)/(P² + Q²)` — all reported live in the info
panel (V, I, P, Q, actual PF, `Z eq`, `Y eq`).

- **Phasor magnitudes are read as RMS**, so `V·conj(I)` *is* the true complex
  power — no ½ factor, and the number agrees with the app's own `S` display.
- **Solved by Newton, not by substitution.** `Y` depends on `|V|` which depends
  on `Y` — a fixed point. Because `Y = (P − jQ)/|V|²` fixes the *direction* of Y
  and only scales it, each load contributes exactly **one real unknown** (its
  assumed `|V|`), so `solvePhasor` drives them all with a small real **N×N
  Newton** (numeric Jacobian, backtracking line search, the complex network solve
  used as a black box). Elements expose this through `powerControls()`, one per branch;
  everything else returns none and keeps the ordinary single-solve path.
- **Why successive substitution is not enough.** Re-stamping `Y` from the last
  solve works for a single load (for a Thévenin source the map
  `V ← Voc·V²/(V² + RP)` has derivative `2RP/(Voc·V*) < 1`), but it **fails
  structurally when the star point floats**: there the balanced solution is a
  **double root** (`d/dVn Σ Sᵢ/(Vᵢ − Vn) = 0`), so the substitution map has gain
  exactly **1** in the neutral-shift mode. It never contracts, and the neutral
  collapses onto the heaviest phase. Relaxation cannot fix an eigenvalue of 1;
  Newton converges quadratically (measured: 6 iterations, residual
  `52 → 2 → 6e-3 → 2e-13`).
- **Beyond the physical limit** (`P > Voc²/4R`) no real solution exists. The
  control **saturates** at `|Z| = 1 µΩ` — a graceful collapse, flagged in the
  info panel — instead of stopping the simulation.
- **Seeded from open circuit, every solve.** A constant-power load has *two*
  solutions — the physical high-voltage/low-current branch and a
  low-voltage/high-current collapse — and the open-circuit point lies in the
  physical one's basin. The Newton driver deliberately does **not** warm-start
  from the previous solve: that made the answer depend on how you got there, and
  once a load had collapsed (say a power briefly set above the transferable
  maximum) the stale operating point pinned every later solve to the collapse
  branch, where the `Y` clamp flattens the Jacobian so Newton could never climb
  back out. Re-seeding costs one extra linear solve and makes the result a
  function of the circuit alone.
- **Loads that cannot be supplied are left out** (`src/core/supply.ts`). Current only
  circulates within the two-connected parts of the circuit's graph, so a load whose part
  has nothing but loads and R, L, C has no solution at any power. One of them used to
  keep the whole load flow from converging.
- It is **phasor-only** (P and PF are AC steady-state quantities): the menu item
  is disabled in transient mode, where the element is an open circuit.

**Isolated (ungrounded) star points — known limitation.** Because the balanced
solution is a double root, even a modest unbalance moves the neutral a lot: three
wye loads of 100/110/95 W on 220 V settle at `Vn = 43.6 V`, and 100/150/80 W at
`Vn = 87.4 V` with phase voltages of 147/241/297 V (verified against the
closed-form quadratic). That is real physics, not an artefact.

Such a configuration also has **two** valid solutions (for 100/150/80 W:
`Vn = 87.41` and `Vn = 104.79`, both exact to ~1e-14), and *neither* is the
"true" one: linearising the load-control dynamics `τ·dv/dt = F(v) − v` at each,
the two non-trivial eigenvalues **sum to exactly 2** — a structural identity,
`trace = 2.000000` across every power vector tested — so they can never both be
below 1, and both solutions turn out to share the *same* eigenvalue pair
(1.73, 0.27 for that case; the balanced case sits on the boundary at 1, 1). An
isolated star point feeding constant-power loads therefore has **no dynamically
stable operating point** — which is why real installations ground it, and why
the solver can only report *an* algebraic solution rather than *the* answer.
With a **strong** unbalance the true operating point is itself a near-collapse
and the solver may land on the clamped collapse instead; alternative starting
guesses were tested and do not help. When any load reports the collapse warning,
**ground the star point** — that pins `Vn = 0`, removes the degenerate mode
entirely, and each phase becomes an independent, well-conditioned problem.

Validated: `100 V` straight across a `1 kW, PF 1` load → exactly `P = 1 kW`,
`Q = 0`; with `R = 1 Ω` in series it converges to `V = 88.729833`, the closed-form
root of `V² − 100V + 1000 = 0`; `PF = 0.8` gives `Q = ±750 var` at `∓36.87°`; and
with the source swept `100 → 150 → 220 V` the load holds `P = 1500 W, PF = 0.9`
while its impedance and current adapt.

## Source input impedance

Selecting an AC voltage source in Phasor mode shows **Zin (V/I)** in rectangular
form and **Zin polar**. The ratio uses solved terminal voltage and supplied
current, including the feeder and loads at their current operating point.
For constant-power loads it changes as the operating voltage changes; it is
not a Thevenin impedance or a maximum-power estimate.

Zin is unavailable during pending/failed analyses, or when a PQ load has not converged,
has reached its numerical admittance limit or is not supplied. Exactly zero current
is reported as undefined. Very small finite currents can yield very large finite
impedances; the solver's existing GMIN regularization can influence near-open
circuit readings. Display settings affect only the text, never this calculation.

## Series R-L sections

**Components > Series R-L Section...** creates a resistor and an inductor in
series from catalog resistance and inductive reactance per unit length, defaulting
to `ohm/km`. Choose a shared parameter base (`m`, `km`, `ft`, or `1000 ft`) and
an independent length unit (`m`, `km`, or `ft`). Inputs accept engineering suffixes.
The editable catalog reference frequency defaults to `60 Hz`; it is independent
of the simulation frequency. The inductor receives `L = X_total / (2*pi*f_catalog)`.

For example, `0.441 ohm/km`, `0.3213 ohm/km`, and `380 m` at a catalog frequency
of `60 Hz` produce `0.16758 ohm`, `0.122094 ohm` of reactance, and approximately
`0.000323864 H` of inductance. Changing the simulation frequency later changes
the inductor's reactance, not its stored inductance. All inputs and totals must be finite
and greater than zero. Display rounding never changes the component values.

Create starts a grid-aligned cursor preview; left-click places both components,
while Esc or right-click cancels. Placement is one undo action and does not
replace the copy/paste clipboard. The components remain independently editable.
The physical length affects electrical values, not the drawing length.

The last confirmed conductor parameters, catalog frequency and units are remembered only for the
current page session. Reopening starts with a blank length; cancelling a dialog
preserves the previous settings, and reloading the page clears them.

## License

Derived from CircuitJS1 (GPL-2.0-or-later); this boilerplate inherits GPL.
