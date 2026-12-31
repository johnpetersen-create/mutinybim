/**
 * The modelled openings this package ports, by id: each one's TLA+ module, design.cfg's constants and checks, and the
 * port, its timer limits and its state budget. The tests walk this table and formal/openings/ together, so an opening
 * listed here is held to its cases.json and, once TLC's graphs are committed, to TLC's graphs byte for byte.
 */
import type { Spec, State } from "../explore";
import { OPENING_IDS, type OpeningId } from "../ids";
import { checkCls1Constants, CLS1_DESIGN, CLS1_DESIGN_INVARIANTS, CLS1_DESIGN_PROPERTIES, CLS1_SWITCHES, CLS1_VARIABLES, cls1Spec, type Cls1Constants, type Cls1State } from "./cls1";
import type { ModelOptions } from "./common";
import { checkElr2Constants, ELR2_DESIGN, ELR2_DESIGN_INVARIANTS, ELR2_DESIGN_PROPERTIES, ELR2_SWITCHES, ELR2_VARIABLES, elr2Spec, type Elr2Constants, type Elr2State } from "./elr2";
import { checkMag1Constants, MAG1_DESIGN, MAG1_DESIGN_INVARIANTS, MAG1_DESIGN_PROPERTIES, MAG1_SWITCHES, MAG1_VARIABLES, mag1Spec, type Mag1Constants, type Mag1State } from "./mag1";
import { checkMor1Constants, MOR1_DESIGN, MOR1_DESIGN_INVARIANTS, MOR1_DESIGN_PROPERTIES, MOR1_SWITCHES, MOR1_VARIABLES, mor1Spec, type Mor1Constants, type Mor1State } from "./mor1";
import { checkSta1Constants, STA1_DESIGN, STA1_DESIGN_INVARIANTS, STA1_DESIGN_PROPERTIES, STA1_SWITCHES, STA1_VARIABLES, sta1Spec, type Sta1Constants, type Sta1State } from "./sta1";
import { checkStr1Constants, STR1_DESIGN, STR1_DESIGN_INVARIANTS, STR1_DESIGN_PROPERTIES, STR1_SWITCHES, STR1_VARIABLES, str1Spec, type Str1Constants, type Str1State } from "./str1";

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

/** One opening's port behind the shared signature: its own check says the constants are its own before they reach it. */
const erase = <C extends object, S extends State>(check: (c: object) => asserts c is C, spec: (c: C, options?: ModelOptions) => Spec<S>): OpeningModel["spec"] =>
  (c, options) => {
    check(c);
    return spec(c, options) as Spec<State>;
  };

export const OPENING_MODELS: Readonly<Record<ModelId, OpeningModel>> = {
  "STR-1": {
    id: "STR-1", module: "STR1Opening", variables: STR1_VARIABLES, design: { ...STR1_DESIGN },
    switches: STR1_SWITCHES,
    designInvariants: STR1_DESIGN_INVARIANTS, designProperties: STR1_DESIGN_PROPERTIES, spec: erase<Str1Constants, Str1State>(checkStr1Constants, str1Spec), timerLimits: PANEL_TIMERS, maxStates: 50_000,
  },
  "MOR-1": {
    id: "MOR-1", module: "MOR1Opening", variables: MOR1_VARIABLES, design: { ...MOR1_DESIGN }, switches: MOR1_SWITCHES,
    designInvariants: MOR1_DESIGN_INVARIANTS, designProperties: MOR1_DESIGN_PROPERTIES, spec: erase<Mor1Constants, Mor1State>(checkMor1Constants, mor1Spec), timerLimits: PANEL_TIMERS, maxStates: 50_000,
  },
  "STA-1": {
    id: "STA-1", module: "STA1Opening", variables: STA1_VARIABLES, design: { ...STA1_DESIGN }, switches: STA1_SWITCHES,
    designInvariants: STA1_DESIGN_INVARIANTS, designProperties: STA1_DESIGN_PROPERTIES, spec: erase<Sta1Constants, Sta1State>(checkSta1Constants, sta1Spec), timerLimits: PANEL_TIMERS, maxStates: 50_000,
  },
  "CLS-1": {
    id: "CLS-1", module: "CLS1Opening", variables: CLS1_VARIABLES, design: { ...CLS1_DESIGN }, switches: CLS1_SWITCHES,
    designInvariants: CLS1_DESIGN_INVARIANTS, designProperties: CLS1_DESIGN_PROPERTIES, spec: erase<Cls1Constants, Cls1State>(checkCls1Constants, cls1Spec), timerLimits: PANEL_TIMERS, maxStates: 50_000,
  },
  // design.cfg alone has 35,184 states (PushTicks 60 is a 30 s button hold). The rules pass at most 4 ticks for the
  // card grant and the sensor hold, and 60 for the button: at most 79,104 states.
  "MAG-1": {
    id: "MAG-1", module: "MAG1Opening", variables: MAG1_VARIABLES, design: { ...MAG1_DESIGN }, switches: MAG1_SWITCHES,
    designInvariants: MAG1_DESIGN_INVARIANTS, designProperties: MAG1_DESIGN_PROPERTIES, spec: erase<Mag1Constants, Mag1State>(checkMag1Constants, mag1Spec),
    timerLimits: { GrantTicks: 4, RexTicks: 4, PushTicks: 60 }, maxStates: 100_000,
  },
  // 158 states as designed, and at most 22,696 at the largest timers. ServiceBound is a requirement, always design.cfg's.
  "ELR-2": {
    id: "ELR-2", module: "ELR2Opening", variables: ELR2_VARIABLES, design: { ...ELR2_DESIGN }, switches: ELR2_SWITCHES,
    designInvariants: ELR2_DESIGN_INVARIANTS, designProperties: ELR2_DESIGN_PROPERTIES, spec: erase<Elr2Constants, Elr2State>(checkElr2Constants, elr2Spec),
    timerLimits: { ...PANEL_TIMERS, RetractionTicks: 4, ServiceBound: ELR2_DESIGN.ServiceBound }, maxStates: 50_000,
  },
};
