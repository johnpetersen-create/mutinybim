/**
 * CLS-1 as a `Spec`: a literal port of formal/parts/CLS1Opening.tla and the parts it instantiates (Supply, Panel,
 * PowerTransfer with its conductor never open, ElectrifiedMortise). A classroom lockdown door: an EU (fail-secure)
 * mortise, an inside lockdown button that holds the outside lever locked until an authorised reset, the inside lever
 * free, and an inside exit switch (RX) that only monitors. A synthetic generic opening: hardware classes only.
 *
 * Each definition below names the TLA+ definition it ports. A mandatory test holds the port's complete graph
 * byte-identical to TLC's for every config in formal/openings/CLS-1/ (the step 2 run: TLC 2.19, Colab CPU, 4 Dec 2026).
 * That covers those constants only; for other timer settings the port stays a literal transcription TLC hasn't
 * checked.
 */
import { enabled, type Action, type Spec } from "../explore";
import { checkConstants, drop, grant, honour, mortise, panelTypeOK, pickChecks, POWER_LOST, request, strikeRelay, tick, LEVERS, type Lever, type ModelOptions, type PanelTimers } from "./common";
import type { Cause, Wire } from "./str1";

/** The module's CONSTANTS. Timers count ticks of 0.5 s. */
export interface Cls1Constants extends PanelTimers {
  readonly BothLevers: boolean;
  /** Fault: the inside lever's RX requests an unlock instead of only monitoring. */
  readonly RexUnlocks: boolean;
  /** Fault: an ordinary card grant overrides an active lockdown. */
  readonly IgnoreLockdown: boolean;
  /** Fault: the controller forgets the lockdown when its power returns. */
  readonly RestartClearsLockdown: boolean;
}

/** The module's VARIABLES. */
export interface Cls1State {
  readonly [k: string]: boolean | number | string;
  readonly power: boolean;
  readonly strikeLeft: number;
  readonly entryLeft: number;
  readonly exitReq: Wire;
  readonly cause: Cause;
  readonly lever: Lever;
  readonly doorOpen: boolean;
  readonly fire: boolean;
  readonly lockdown: boolean;
  readonly commandOutstanding: boolean;
  readonly exitObserved: boolean;
}

export const CLS1_VARIABLES = ["power", "strikeLeft", "entryLeft", "exitReq", "cause", "lever", "doorOpen", "fire", "lockdown", "commandOutstanding", "exitObserved"] as const;

/** design.cfg's constants. */
export const CLS1_DESIGN: Cls1Constants = { StrikeTime: 4, EntryWindow: 2, ExitUnlock: 4, BothLevers: false, RexUnlocks: false, IgnoreLockdown: false, RestartClearsLockdown: false };

/** design.cfg's checks, in its order (a test holds this list to the file). */
export const CLS1_DESIGN_INVARIANTS = ["TypeOK", "FreeEgress", "LockdownBlocksElectricalEntry", "LockCommandRetained", "SecureAtRest", "PowerLossSecure", "FireEgress"] as const;
export const CLS1_DESIGN_PROPERTIES = ["FireDoesNotUnlock"] as const;

export const CLS1_SWITCHES = ["BothLevers", "RexUnlocks", "IgnoreLockdown", "RestartClearsLockdown"] as const;

export function checkCls1Constants(c: Cls1Constants): void {
  checkConstants("CLS-1", c as unknown as Cls1Constants & Readonly<Record<string, unknown>>, CLS1_SWITCHES);
}

export function cls1Spec(c: Cls1Constants, options: ModelOptions = {}): Spec<Cls1State> {
  checkCls1Constants(c);
  const set = (s: Cls1State, ...changes: Partial<Cls1State>[]): Cls1State => Object.assign({}, s, ...changes) as Cls1State;
  const when = (guard: boolean, next: () => Cls1State): readonly Cls1State[] => (guard ? [next()] : []);
  const step = (changes: Partial<Cls1State> | null, next: (changes: Partial<Cls1State>) => Cls1State): readonly Cls1State[] => (changes ? [next(changes)] : []);

  // EPT == INSTANCE PowerTransfer WITH feed <- P!StrikeRelay, broken <- FALSE;
  // K == INSTANCE ElectrifiedMortise WITH FailSecure <- TRUE, BothSidesControlled <- BothLevers, RexFitted <- TRUE, coil <- EPT!Available
  const lock = (s: Cls1State) => mortise(true, c.BothLevers, strikeRelay(s)); // coil <- EPT!Available, with broken <- FALSE

  const card: Action<Cls1State> = {
    name: "Card", // (IF IgnoreLockdown THEN TRUE ELSE ~lockdown) /\ P!Grant
    next: (s) => step(c.IgnoreLockdown || !s.lockdown ? grant(s, c) : null, (g) => set(s, g)),
  };
  const insideLock: Action<Cls1State> = {
    name: "InsideLock", // ~lockdown /\ lockdown' = TRUE /\ commandOutstanding' = TRUE /\ P!PowerLost
    next: (s) => when(!s.lockdown, () => set(s, { lockdown: true, commandOutstanding: true }, POWER_LOST)),
  };
  const authReset: Action<Cls1State> = {
    name: "AuthReset",
    next: (s) => when(s.lockdown, () => set(s, { lockdown: false, commandOutstanding: false })),
  };
  const insideOpen: Action<Cls1State> = {
    name: "InsideOpen", // ... /\ exitObserved' = power /\ IF RexUnlocks THEN P!Request("inside") ELSE UNCHANGED panelVars
    next: (s) => when(!s.doorOpen && lock(s).insideUnlocked, () => set(s, { lever: "inside", doorOpen: true, exitObserved: s.power }, c.RexUnlocks ? request("inside") : {})),
  };
  const outsideOpen: Action<Cls1State> = {
    name: "OutsideOpen",
    next: (s) => when(!s.doorOpen && lock(s).outsideUnlocked, () => set(s, { lever: "outside", doorOpen: true })),
  };
  const close: Action<Cls1State> = { name: "Close", next: (s) => when(s.doorOpen, () => set(s, { lever: "none", doorOpen: false, exitObserved: false })) };
  const honourExit: Action<Cls1State> = { name: "HonourExit", next: (s) => step(honour(s, c), (h) => set(s, h)) };
  const dropExit: Action<Cls1State> = { name: "DropExit", next: (s) => step(drop(s), (d) => set(s, d)) };
  const powerLoss: Action<Cls1State> = { name: "PowerLoss", next: (s) => when(s.power, () => set(s, { power: false }, POWER_LOST)) };
  const powerReturn: Action<Cls1State> = {
    name: "PowerReturn", // S!Restore /\ lockdown' = (IF RestartClearsLockdown THEN FALSE ELSE lockdown)
    next: (s) => when(!s.power, () => set(s, { power: true, lockdown: c.RestartClearsLockdown ? false : s.lockdown })),
  };
  const fireOn: Action<Cls1State> = { name: "FireOn", next: (s) => when(!s.fire, () => set(s, { fire: true })) };
  const fireOff: Action<Cls1State> = { name: "FireOff", next: (s) => when(s.fire, () => set(s, { fire: false })) };
  const tickAction: Action<Cls1State> = { name: "Tick", next: (s) => step(tick(s), (t) => set(s, t)) };

  const freeEgress = (s: Cls1State) => s.doorOpen || enabled(insideOpen, s); // FreeEgress
  const invariants: Record<string, (s: Cls1State) => boolean> = {
    TypeOK: (s) =>
      panelTypeOK(s, c) && typeof s.fire === "boolean" && typeof s.doorOpen === "boolean" && typeof s.lockdown === "boolean" &&
      typeof s.commandOutstanding === "boolean" && typeof s.exitObserved === "boolean" && LEVERS.includes(s.lever),
    FreeEgress: freeEgress,
    LockdownBlocksElectricalEntry: (s) => !s.lockdown || !lock(s).outsideUnlocked,
    LockCommandRetained: (s) => !s.commandOutstanding || s.lockdown,
    SecureAtRest: (s) => !(!s.doorOpen && !strikeRelay(s)) || !lock(s).outsideUnlocked,
    PowerLossSecure: (s) => s.power || !lock(s).outsideUnlocked,
    FireEgress: (s) => !s.fire || freeEgress(s),
  };
  const properties: Record<string, (a: Cls1State, b: Cls1State) => boolean> = {
    // [][(~fire /\ fire') => (K!OutsideUnlocked' = K!OutsideUnlocked)]_vars
    FireDoesNotUnlock: (a, b) => !(!a.fire && b.fire) || lock(b).outsideUnlocked === lock(a).outsideUnlocked,
  };

  return {
    variables: CLS1_VARIABLES,
    // Init == S!Init /\ P!Init /\ K!Init /\ doorOpen = FALSE /\ fire = FALSE /\ lockdown = FALSE /\ commandOutstanding = FALSE /\ exitObserved = FALSE
    init: [{ power: true, strikeLeft: 0, entryLeft: 0, exitReq: "none", cause: "none", lever: "none", doorOpen: false, fire: false, lockdown: false, commandOutstanding: false, exitObserved: false }],
    actions: [card, insideLock, authReset, insideOpen, outsideOpen, close, honourExit, dropExit, powerLoss, powerReturn, fireOn, fireOff, tickAction],
    ...pickChecks("CLS-1", invariants, properties, options.invariants ?? CLS1_DESIGN_INVARIANTS, options.properties ?? CLS1_DESIGN_PROPERTIES),
  };
}
