/**
 * ELR-2 as a `Spec`: a literal port of formal/parts/ELR2Opening.tla and the parts it instantiates (Supply, Panel,
 * PowerTransfer, ExitDeviceELR). An exit device with electric latch retraction (ELR), fed through a power transfer: a
 * card retracts the latch for the grant, a dogging schedule holds it retracted, a fire alarm cuts the retraction feed,
 * and the push bar opens the door in every state. No operator. A synthetic generic opening: hardware classes only.
 *
 * Each definition below names the TLA+ definition it ports. The exit device's `age` counts its retraction stroke, and
 * its next value depends on the next state's coil (`Coil'`). So an action first works out every other variable, then
 * `age` from the coil before and after.
 *
 * TLC's own ELR-2 graphs (the step 4 run, TLC 2.19, Colab CPU, 6 Dec 2026, 7 configurations) are committed in
 * formal/openings/ELR-2/graph/, and the graph gate holds this port to them.
 */
import { enabled, type Action, type Spec } from "../explore";
import { checkConstants, drop, grant, honour, pickChecks, POWER_LOST, request, strikeRelay, tick as panelTick, type ModelOptions } from "./common";
import type { Cause, Wire } from "./str1";

/** The module's CONSTANTS. Timers count ticks of 0.5 s. */
export interface Elr2Constants {
  readonly StrikeTime: number;
  readonly EntryWindow: number;
  readonly ExitUnlock: number;
  /** The exit device's retraction stroke. */
  readonly RetractionTicks: number;
  /** The requirement: a card retracts the latch within this many ticks. */
  readonly ServiceBound: number;
  /** Fault: the power transfer's conductor is open from the start. */
  readonly InitialEPTBroken: boolean;
  /** Fault: the fire contact misses the retraction feed. */
  readonly FireBypass: boolean;
  /** Fault: the device can be dogged by key, which no alarm undoes. */
  readonly MechanicalDogAllowed: boolean;
  /** Fault: an outside contact reaches the controller's exit-request input. */
  readonly WrongRexInput: boolean;
  /** Fault: an added lock defeats the push bar. */
  readonly ExtraDeadbolt: boolean;
}

/** The module's VARIABLES. */
export interface Elr2State {
  readonly [k: string]: boolean | number | string;
  readonly power: boolean;
  readonly fire: boolean;
  readonly broken: boolean;
  readonly manual: boolean;
  readonly scheduled: boolean;
  readonly strikeLeft: number;
  readonly entryLeft: number;
  readonly exitReq: Wire;
  readonly cause: Cause;
  readonly age: number;
  readonly dogged: boolean;
  readonly awaiting: boolean;
  readonly elapsed: number;
}

export const ELR2_VARIABLES = ["power", "fire", "broken", "manual", "scheduled", "strikeLeft", "entryLeft", "exitReq", "cause", "age", "dogged", "awaiting", "elapsed"] as const;

/** design.cfg's constants. */
export const ELR2_DESIGN: Elr2Constants = {
  StrikeTime: 8, EntryWindow: 4, ExitUnlock: 8, RetractionTicks: 2, ServiceBound: 4,
  InitialEPTBroken: false, FireBypass: false, MechanicalDogAllowed: false, WrongRexInput: false, ExtraDeadbolt: false,
};

/** design.cfg's checks, in its order (a test holds these lists to the file). */
export const ELR2_DESIGN_INVARIANTS = ["TypeOK", "FreeEgress", "FireRelatches", "NoUnauthorizedRetraction", "SecureAtRest", "PowerLossRelatches", "RequestServedByBound"] as const;
export const ELR2_DESIGN_PROPERTIES = ["NewStrokeStartsAtZero"] as const;

export const ELR2_SWITCHES = ["InitialEPTBroken", "FireBypass", "MechanicalDogAllowed", "WrongRexInput", "ExtraDeadbolt"] as const;
export const ELR2_TIMERS = ["StrikeTime", "EntryWindow", "ExitUnlock", "RetractionTicks", "ServiceBound"] as const;

/** The modules' ASSUMEs, with every timer held to a whole number above 0 as for the other openings. */
export function checkElr2Constants(c: object): asserts c is Elr2Constants {
  checkConstants("ELR-2", c, ELR2_SWITCHES, ELR2_TIMERS);
}

export function elr2Spec(c: Elr2Constants, options: ModelOptions = {}): Spec<Elr2State> {
  checkElr2Constants(c);
  const set = (s: Elr2State, ...changes: Partial<Elr2State>[]): Elr2State => Object.assign({}, s, ...changes) as Elr2State;
  const when = (guard: boolean, next: () => Elr2State): readonly Elr2State[] => (guard ? [next()] : []);

  // Command == (Pnl!StrikeRelay \/ scheduled) /\ (IF FireBypass THEN TRUE ELSE ~fire)
  const command = (s: Elr2State) => (strikeRelay(s) || s.scheduled) && (c.FireBypass || !s.fire);
  // Elr == INSTANCE ExitDeviceELR WITH powered <- EPT!Available, retract <- Command, bar <- manual, earlyMonitor <- FALSE
  const coil = (s: Elr2State) => s.power && !s.broken && command(s); // Elr!Coil; EPT!Available == feed /\ ~broken
  const electricallyRetracted = (s: Elr2State) => coil(s) && s.age === c.RetractionTicks; // Elr!ElectricallyRetracted
  const released = (s: Elr2State) => s.manual || s.dogged || electricallyRetracted(s); // Elr!Released
  const latchHolds = (s: Elr2State) => !released(s); // Elr!Holds
  /** Elr!InputChanged, given the next state with every other variable assigned: a coil edge restarts the stroke at 0. */
  const inputChanged = (s: Elr2State, t: Elr2State): Elr2State => set(t, { age: coil(s) && coil(t) ? s.age : 0 });

  const card: Action<Elr2State> = {
    name: "Card", // ~fire /\ Pnl!Grant /\ awaiting' = TRUE /\ elapsed' = 0 /\ Elr!InputChanged
    next: (s) => {
      const g = s.fire ? null : grant(s, c);
      return g ? [inputChanged(s, set(s, g, { awaiting: true, elapsed: 0 }))] : [];
    },
  };
  const startSchedule: Action<Elr2State> = { name: "StartSchedule", next: (s) => when(s.power && !s.fire, () => inputChanged(s, set(s, { scheduled: true }))) };
  const endSchedule: Action<Elr2State> = { name: "EndSchedule", next: (s) => when(s.scheduled, () => inputChanged(s, set(s, { scheduled: false }))) };
  const egress: Action<Elr2State> = { name: "Egress", next: (s) => when(!c.ExtraDeadbolt, () => set(s, { manual: true, awaiting: false, elapsed: 0 })) };
  const releaseBar: Action<Elr2State> = { name: "ReleaseBar", next: (s) => when(s.manual, () => set(s, { manual: false })) };
  const outsideRequest: Action<Elr2State> = { name: "OutsideRequest", next: (s) => when(c.WrongRexInput, () => set(s, request("outside"))) };
  const honourRequest: Action<Elr2State> = {
    name: "Honour", // Pnl!Honour /\ Elr!InputChanged
    next: (s) => {
      const h = honour(s, c);
      return h ? [inputChanged(s, set(s, h))] : [];
    },
  };
  const dropRequest: Action<Elr2State> = {
    name: "Drop", // Pnl!Drop
    next: (s) => {
      const d = drop(s);
      return d ? [set(s, d)] : [];
    },
  };
  const dog: Action<Elr2State> = { name: "Dog", next: (s) => when(c.MechanicalDogAllowed, () => set(s, { dogged: true })) }; // Elr!Dog
  const undog: Action<Elr2State> = { name: "Undog", next: (s) => [set(s, { dogged: false })] }; // Elr!Undog (no guard)
  const powerLoss: Action<Elr2State> = {
    name: "PowerLoss", // Src!Lose /\ Pnl!PowerLost /\ Elr!PowerLost /\ awaiting' = FALSE /\ elapsed' = 0 /\ scheduled' = FALSE
    next: (s) => when(s.power, () => set(s, POWER_LOST, { power: false, age: 0, awaiting: false, elapsed: 0, scheduled: false })),
  };
  const powerReturn: Action<Elr2State> = { name: "PowerReturn", next: (s) => when(!s.power, () => inputChanged(s, set(s, { power: true }))) };
  const fireOn: Action<Elr2State> = {
    name: "FireOn", // IF FireBypass THEN UNCHANGED <<scheduled,elrVars>> ELSE scheduled' = FALSE /\ Elr!PowerLost
    next: (s) => when(!s.fire, () => set(s, { fire: true, awaiting: false, elapsed: 0 }, c.FireBypass ? {} : { scheduled: false, age: 0 })),
  };
  const fireOff: Action<Elr2State> = { name: "FireOff", next: (s) => when(s.fire, () => inputChanged(s, set(s, { fire: false }))) };
  const tick: Action<Elr2State> = {
    name: "Tick", // Pnl!Tick /\ Elr!Tick /\ the service timer, which reads this state's Elr!Released
    next: (s) => {
      const p = panelTick(s);
      if (!p) return [];
      const waiting = s.awaiting && !released(s);
      const t = set(s, p, { awaiting: waiting, elapsed: waiting ? Math.min(s.elapsed + 1, c.ServiceBound) : 0 });
      return [set(t, { age: coil(s) && coil(t) ? Math.min(s.age + 1, c.RetractionTicks) : 0 })];
    },
  };

  const isInt = (v: number, hi: number) => Number.isInteger(v) && v >= 0 && v <= hi;
  const invariants: Record<string, (s: Elr2State) => boolean> = {
    TypeOK: (s) =>
      ["power", "fire", "broken", "manual", "scheduled", "dogged", "awaiting"].every((k) => typeof s[k] === "boolean") && isInt(s.age, c.RetractionTicks) && isInt(s.elapsed, c.ServiceBound),
    FreeEgress: (s) => enabled(egress, s),
    FireRelatches: (s) => !(s.fire && !s.manual) || latchHolds(s),
    NoUnauthorizedRetraction: (s) => !(electricallyRetracted(s) && !s.scheduled) || s.cause === "card",
    SecureAtRest: (s) => !(!s.scheduled && !strikeRelay(s) && !s.manual) || latchHolds(s),
    PowerLossRelatches: (s) => !(!s.power && !s.manual) || latchHolds(s),
    RequestServedByBound: (s) => !(s.awaiting && s.elapsed === c.ServiceBound && s.power && !s.fire) || released(s),
  };
  const properties: Record<string, (a: Elr2State, b: Elr2State) => boolean> = {
    // NewStrokeStartsAtZero == [][(~Elr!Coil /\ Elr!Coil') => age' = 0]_vars
    NewStrokeStartsAtZero: (a, b) => !(!coil(a) && coil(b)) || b.age === 0,
  };

  return {
    variables: ELR2_VARIABLES,
    // Init == Src!Init /\ Pnl!Init /\ Elr!Init /\ broken = InitialEPTBroken, and every other variable FALSE or 0
    init: [{ power: true, fire: false, broken: c.InitialEPTBroken, manual: false, scheduled: false, strikeLeft: 0, entryLeft: 0, exitReq: "none", cause: "none", age: 0, dogged: false, awaiting: false, elapsed: 0 }],
    actions: [card, startSchedule, endSchedule, egress, releaseBar, outsideRequest, honourRequest, dropRequest, dog, undog, powerLoss, powerReturn, fireOn, fireOff, tick],
    ...pickChecks("ELR-2", invariants, properties, options.invariants ?? ELR2_DESIGN_INVARIANTS, options.properties ?? ELR2_DESIGN_PROPERTIES),
  };
}
