/**
 * The modelled openings this package ports, by id: each one's TLA+ module, design.cfg's constants and checks, and the
 * port, its timer limits and its state budget. The tests walk this table and formal/openings/ together, so an opening
 * listed here is held to its cases.json and, once TLC's graphs are committed, to TLC's graphs byte for byte.
 */
import type { Spec, State } from "../explore";
import { OPENING_IDS, type OpeningId } from "../ids";
import { CLS1_DESIGN, CLS1_DESIGN_INVARIANTS, CLS1_DESIGN_PROPERTIES, CLS1_SWITCHES, CLS1_VARIABLES, cls1Spec } from "./cls1";
import type { ModelOptions } from "./common";
import { MAG1_DESIGN, MAG1_DESIGN_INVARIANTS, MAG1_DESIGN_PROPERTIES, MAG1_SWITCHES, MAG1_VARIABLES, mag1Spec } from "./mag1";
import { MOR1_DESIGN, MOR1_DESIGN_INVARIANTS, MOR1_DESIGN_PROPERTIES, MOR1_SWITCHES, MOR1_VARIABLES, mor1Spec } from "./mor1";
import { STA1_DESIGN, STA1_DESIGN_INVARIANTS, STA1_DESIGN_PROPERTIES, STA1_SWITCHES, STA1_VARIABLES, sta1Spec } from "./sta1";
import { STR1_DESIGN, STR1_DESIGN_INVARIANTS, STR1_DESIGN_PROPERTIES, STR1_VARIABLES, str1Spec } from "./str1";

/** Every modelled opening the rules can check: ids.ts' list, so the two can't drift. */
export const MODEL_IDS = OPENING_IDS;
export type ModelId = OpeningId;

export type ModelConstants = Readonly<Record<string, boolean | number>>;

export interface OpeningModel {
  readonly id: ModelId;
  /** The TLA+ module in formal/parts/ that the port transcribes. */
  readonly module: string;
  readonly variables: readonly string[];
  /** design.cfg's constants, and the switches among them (each Boolean). */
  readonly design: ModelConstants;
  readonly switches: readonly string[];
  /** design.cfg's checks, in its order. */
  readonly designInvariants: readonly string[];
  readonly designProperties: readonly string[];
  readonly spec: (c: ModelConstants, options?: ModelOptions) => Spec<State>;
  /** Each timer constant and the largest value the rules pass for it (the budget tests explore at these). */
  readonly timerLimits: Readonly<Record<string, number>>;
  /** The most distinct states the rules let the explorer reach for this opening before it gives up (model_not_checked). */
  readonly maxStates: number;
}

/** The controller timers STR-1, MOR-1, STA-1 and CLS-1 share, each 1 to 20 ticks in the detailing. */
const PANEL_TIMERS = { StrikeTime: 20, EntryWindow: 20, ExitUnlock: 20 } as const;

const erase = <C, S extends State>(spec: (c: C, options?: ModelOptions) => Spec<S>) => spec as unknown as OpeningModel["spec"];
const constants = (c: object) => c as ModelConstants;

export const OPENING_MODELS: Readonly<Record<ModelId, OpeningModel>> = {
  "STR-1": {
    id: "STR-1", module: "STR1Opening", variables: STR1_VARIABLES, design: constants(STR1_DESIGN),
    switches: ["StrikeFailSecure", "WrongRexInput", "OutsideToRex", "ElectrifiedInside"],
    designInvariants: STR1_DESIGN_INVARIANTS, designProperties: STR1_DESIGN_PROPERTIES, spec: erase(str1Spec), timerLimits: PANEL_TIMERS, maxStates: 50_000,
  },
  "MOR-1": {
    id: "MOR-1", module: "MOR1Opening", variables: MOR1_VARIABLES, design: constants(MOR1_DESIGN), switches: MOR1_SWITCHES,
    designInvariants: MOR1_DESIGN_INVARIANTS, designProperties: MOR1_DESIGN_PROPERTIES, spec: erase(mor1Spec), timerLimits: PANEL_TIMERS, maxStates: 50_000,
  },
  "STA-1": {
    id: "STA-1", module: "STA1Opening", variables: STA1_VARIABLES, design: constants(STA1_DESIGN), switches: STA1_SWITCHES,
    designInvariants: STA1_DESIGN_INVARIANTS, designProperties: STA1_DESIGN_PROPERTIES, spec: erase(sta1Spec), timerLimits: PANEL_TIMERS, maxStates: 50_000,
  },
  "CLS-1": {
    id: "CLS-1", module: "CLS1Opening", variables: CLS1_VARIABLES, design: constants(CLS1_DESIGN), switches: CLS1_SWITCHES,
    designInvariants: CLS1_DESIGN_INVARIANTS, designProperties: CLS1_DESIGN_PROPERTIES, spec: erase(cls1Spec), timerLimits: PANEL_TIMERS, maxStates: 50_000,
  },
  // design.cfg alone has 35,184 states (PushTicks 60 is a 30 s button hold). The rules pass at most 4 ticks for the
  // card grant and the sensor hold, and 60 for the button: at most 79,104 states.
  "MAG-1": {
    id: "MAG-1", module: "MAG1Opening", variables: MAG1_VARIABLES, design: constants(MAG1_DESIGN), switches: MAG1_SWITCHES,
    designInvariants: MAG1_DESIGN_INVARIANTS, designProperties: MAG1_DESIGN_PROPERTIES, spec: erase(mag1Spec),
    timerLimits: { GrantTicks: 4, RexTicks: 4, PushTicks: 60 }, maxStates: 100_000,
  },
};
