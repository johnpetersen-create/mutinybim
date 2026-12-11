/**
 * MOR-1 as a `Spec`: a literal port of formal/parts/MOR1Opening.tla and the parts it instantiates (Supply, Panel,
 * PowerTransfer, ElectrifiedMortise). An EU (fail-secure) mortise whose outside lever the controller unlocks, lock
 * power through a power transfer (EPT), the inside lever free, and its inside exit switch (RX) on the
 * controller's exit-request input. A synthetic generic opening: hardware classes only.
 *
 * Each definition below names the TLA+ definition it ports. A mandatory test holds the port's complete graph
 * byte-identical to TLC's for every config in formal/openings/MOR-1/ (the step 2 run: TLC 2.19, Colab CPU, 4 Dec 2026).
 * That covers those constants only; for other timer settings the port stays a literal transcription TLC hasn't
 * checked.
 */
import { enabled, type Action, type Spec } from "../explore";
import { checkConstants, drop, grant, honour, mortise, panelTypeOK, pickChecks, POWER_LOST, request, strikeRelay, tick, LEVERS, type Lever, type ModelOptions, type PanelTimers } from "./common";
import type { Cause, Wire } from "./str1";

/** The module's CONSTANTS. Timers count ticks of 0.5 s. */
export interface Mor1Constants extends PanelTimers {
  readonly WrongRexInput: boolean;
  readonly BothLevers: boolean;
  readonly AllowEPTBreak: boolean;
}

/** The module's VARIABLES. */
export interface Mor1State {
  readonly [k: string]: boolean | number | string;
  readonly power: boolean;
  readonly strikeLeft: number;
  readonly entryLeft: number;
  readonly exitReq: Wire;
  readonly cause: Cause;
  readonly broken: boolean;
  readonly lever: Lever;
  readonly doorOpen: boolean;
  readonly forcedAlarm: boolean;
  readonly fire: boolean;
}

export const MOR1_VARIABLES = ["power", "strikeLeft", "entryLeft", "exitReq", "cause", "broken", "lever", "doorOpen", "forcedAlarm", "fire"] as const;

/** design.cfg's constants. */
export const MOR1_DESIGN: Mor1Constants = { StrikeTime: 4, EntryWindow: 2, ExitUnlock: 4, WrongRexInput: false, BothLevers: false, AllowEPTBreak: false };

/** design.cfg's checks, in its order (a test holds this list to the file). */
export const MOR1_DESIGN_INVARIANTS = ["TypeOK", "FreeEgress", "SecureAtRest", "EntryCommandDelivered", "NoFalseForcedDoorAlarm", "FailSecureOnPowerLoss", "FireEgress"] as const;
export const MOR1_DESIGN_PROPERTIES = ["FireDoesNotUnlock"] as const;

export const MOR1_SWITCHES = ["WrongRexInput", "BothLevers", "AllowEPTBreak"] as const;

export function checkMor1Constants(c: Mor1Constants): void {
  checkConstants("MOR-1", c as unknown as Mor1Constants & Readonly<Record<string, unknown>>, MOR1_SWITCHES);
}

export function mor1Spec(c: Mor1Constants, options: ModelOptions = {}): Spec<Mor1State> {
  checkMor1Constants(c);
  const set = (s: Mor1State, ...changes: Partial<Mor1State>[]): Mor1State => Object.assign({}, s, ...changes) as Mor1State;
  const when = (guard: boolean, next: () => Mor1State): readonly Mor1State[] => (guard ? [next()] : []);
  const step = (changes: Partial<Mor1State> | null, next: (changes: Partial<Mor1State>) => Mor1State): readonly Mor1State[] => (changes ? [next(changes)] : []);

  // EPT == INSTANCE PowerTransfer WITH feed <- P!StrikeRelay;
  // K == INSTANCE ElectrifiedMortise WITH FailSecure <- TRUE, BothSidesControlled <- BothLevers, RexFitted <- TRUE, coil <- EPT!Available
  const lock = (s: Mor1State) => mortise(true, c.BothLevers, strikeRelay(s) && !s.broken);

  const card: Action<Mor1State> = { name: "Card", next: (s) => step(grant(s, c), (g) => set(s, g)) };
  const insideOpen: Action<Mor1State> = {
    name: "InsideOpen",
    next: (s) =>
      when(!s.doorOpen && lock(s).insideUnlocked, () => {
        // K!PressInside sets lever' = "inside", so K!Rex' (RexFitted <- TRUE) is TRUE in the next state.
        const rexNext = true;
        const announced = rexNext && !c.WrongRexInput;
        return set(s, { lever: "inside", doorOpen: true, forcedAlarm: s.power && !strikeRelay(s) && !announced }, announced ? request("inside") : {});
      }),
  };
  const outsideOpen: Action<Mor1State> = {
    name: "OutsideOpen",
    next: (s) => when(!s.doorOpen && lock(s).outsideUnlocked, () => set(s, { lever: "outside", doorOpen: true })),
  };
  const close: Action<Mor1State> = {
    name: "Close", // doorOpen /\ K!Release /\ doorOpen' = FALSE /\ forcedAlarm' = FALSE
    next: (s) => when(s.doorOpen, () => set(s, { lever: "none", doorOpen: false, forcedAlarm: false })),
  };
  const honourExit: Action<Mor1State> = { name: "HonourExit", next: (s) => step(honour(s, c), (h) => set(s, h)) };
  const dropExit: Action<Mor1State> = { name: "DropExit", next: (s) => step(drop(s), (d) => set(s, d)) };
  const powerLoss: Action<Mor1State> = { name: "PowerLoss", next: (s) => when(s.power, () => set(s, { power: false }, POWER_LOST)) };
  const powerReturn: Action<Mor1State> = { name: "PowerReturn", next: (s) => when(!s.power, () => set(s, { power: true })) };
  const eptBreak: Action<Mor1State> = { name: "EPTBreak", next: (s) => when(c.AllowEPTBreak && !s.broken, () => set(s, { broken: true })) };
  const eptRepair: Action<Mor1State> = { name: "EPTRepair", next: (s) => when(s.broken, () => set(s, { broken: false })) };
  const fireOn: Action<Mor1State> = { name: "FireOn", next: (s) => when(!s.fire, () => set(s, { fire: true })) };
  const fireOff: Action<Mor1State> = { name: "FireOff", next: (s) => when(s.fire, () => set(s, { fire: false })) };
  const tickAction: Action<Mor1State> = { name: "Tick", next: (s) => step(tick(s), (t) => set(s, t)) };

  const freeEgress = (s: Mor1State) => s.doorOpen || enabled(insideOpen, s); // FreeEgress
  const invariants: Record<string, (s: Mor1State) => boolean> = {
    TypeOK: (s) => panelTypeOK(s, c) && typeof s.fire === "boolean" && typeof s.doorOpen === "boolean" && typeof s.broken === "boolean" && typeof s.forcedAlarm === "boolean" && LEVERS.includes(s.lever),
    FreeEgress: freeEgress,
    SecureAtRest: (s) => !(!s.doorOpen && !strikeRelay(s)) || !lock(s).outsideUnlocked,
    EntryCommandDelivered: (s) => !strikeRelay(s) || lock(s).outsideUnlocked,
    NoFalseForcedDoorAlarm: (s) => !s.forcedAlarm,
    FailSecureOnPowerLoss: (s) => s.power || !lock(s).outsideUnlocked,
    FireEgress: (s) => !s.fire || freeEgress(s),
  };
  const properties: Record<string, (a: Mor1State, b: Mor1State) => boolean> = {
    // [][(~fire /\ fire') => (K!OutsideUnlocked' = K!OutsideUnlocked)]_vars
    FireDoesNotUnlock: (a, b) => !(!a.fire && b.fire) || lock(b).outsideUnlocked === lock(a).outsideUnlocked,
  };

  return {
    variables: MOR1_VARIABLES,
    // Init == S!Init /\ P!Init /\ K!Init /\ broken = FALSE /\ doorOpen = FALSE /\ forcedAlarm = FALSE /\ fire = FALSE
    init: [{ power: true, strikeLeft: 0, entryLeft: 0, exitReq: "none", cause: "none", broken: false, lever: "none", doorOpen: false, forcedAlarm: false, fire: false }],
    actions: [card, insideOpen, outsideOpen, close, honourExit, dropExit, powerLoss, powerReturn, eptBreak, eptRepair, fireOn, fireOff, tickAction],
    ...pickChecks("MOR-1", invariants, properties, options.invariants ?? MOR1_DESIGN_INVARIANTS, options.properties ?? MOR1_DESIGN_PROPERTIES),
  };
}
