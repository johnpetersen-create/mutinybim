/**
 * STA-1 as a `Spec`: a literal port of formal/parts/STA1Opening.tla and the parts it instantiates (Supply, Panel,
 * PowerTransfer, ElectrifiedMortise). A stair door: an EL (fail-safe) mortise locks the stair-side lever while its
 * final DC feed is live; a card, an honoured exit, a fire alarm (cutting that feed) or loss of power unlocks it for
 * re-entry. The inside lever stays free. A synthetic generic opening: hardware classes only.
 *
 * Each definition below names the TLA+ definition it ports. A mandatory test holds the port's complete graph
 * byte-identical to TLC's for every config in formal/openings/STA-1/ (the step 2 run: TLC 2.19, Colab CPU, 4 Dec 2026).
 * That covers those constants only; for other timer settings the port stays a literal transcription TLC hasn't
 * checked.
 */
import { enabled, type Action, type Spec } from "../explore";
import { checkConstants, drop, grant, honour, mortise, panelTypeOK, pickChecks, POWER_LOST, request, strikeRelay, tick, LEVERS, type Lever, type ModelOptions, type PanelTimers } from "./common";
import type { Cause, Wire } from "./str1";

/** The module's CONSTANTS. Timers count ticks of 0.5 s. */
export interface Sta1Constants extends PanelTimers {
  /** Fault: the fire relay interrupts upstream control and leaves the lock's final DC feed live. */
  readonly FireWrongSide: boolean;
  /** Fault: an EU (fail-secure) mortise where the design needs EL (fail-safe). */
  readonly WrongFailSecure: boolean;
  readonly BothLevers: boolean;
  readonly AllowEPTBreak: boolean;
}

/** The module's VARIABLES. */
export interface Sta1State {
  readonly [k: string]: boolean | number | string;
  readonly power: boolean;
  readonly strikeLeft: number;
  readonly entryLeft: number;
  readonly exitReq: Wire;
  readonly cause: Cause;
  readonly broken: boolean;
  readonly lever: Lever;
  readonly doorOpen: boolean;
  readonly fire: boolean;
}

export const STA1_VARIABLES = ["power", "strikeLeft", "entryLeft", "exitReq", "cause", "broken", "lever", "doorOpen", "fire"] as const;

/** design.cfg's constants. */
export const STA1_DESIGN: Sta1Constants = { StrikeTime: 4, EntryWindow: 2, ExitUnlock: 4, FireWrongSide: false, WrongFailSecure: false, BothLevers: false, AllowEPTBreak: false };

/** design.cfg's checks, in its order (a test holds this list to the file). STA-1's design.cfg has no action property. */
export const STA1_DESIGN_INVARIANTS = ["TypeOK", "FreeEgress", "FireReentry", "PowerLossReentry", "SecureAtRest", "NoFireLatchRetraction"] as const;
export const STA1_DESIGN_PROPERTIES = [] as const;

export const STA1_SWITCHES = ["FireWrongSide", "WrongFailSecure", "BothLevers", "AllowEPTBreak"] as const;

export function checkSta1Constants(c: Sta1Constants): void {
  checkConstants("STA-1", c as unknown as Sta1Constants & Readonly<Record<string, unknown>>, STA1_SWITCHES);
}

export function sta1Spec(c: Sta1Constants, options: ModelOptions = {}): Spec<Sta1State> {
  checkSta1Constants(c);
  const set = (s: Sta1State, ...changes: Partial<Sta1State>[]): Sta1State => Object.assign({}, s, ...changes) as Sta1State;
  const when = (guard: boolean, next: () => Sta1State): readonly Sta1State[] => (guard ? [next()] : []);
  const step = (changes: Partial<Sta1State> | null, next: (changes: Partial<Sta1State>) => Sta1State): readonly Sta1State[] => (changes ? [next(changes)] : []);

  // LockFeed == power /\ ~P!StrikeRelay /\ (IF FireWrongSide THEN TRUE ELSE ~fire)
  const lockFeed = (s: Sta1State) => s.power && !strikeRelay(s) && (c.FireWrongSide ? true : !s.fire);
  // EPT == INSTANCE PowerTransfer WITH feed <- LockFeed;
  // K == INSTANCE ElectrifiedMortise WITH FailSecure <- WrongFailSecure, BothSidesControlled <- BothLevers, RexFitted <- TRUE, coil <- EPT!Available
  const lock = (s: Sta1State) => mortise(c.WrongFailSecure, c.BothLevers, lockFeed(s) && !s.broken);

  const card: Action<Sta1State> = { name: "Card", next: (s) => step(grant(s, c), (g) => set(s, g)) };
  const insideOpen: Action<Sta1State> = {
    name: "InsideOpen", // ~doorOpen /\ K!InsideUnlocked /\ K!PressInside /\ P!Request("inside") /\ doorOpen' = TRUE
    next: (s) => when(!s.doorOpen && lock(s).insideUnlocked, () => set(s, { lever: "inside", doorOpen: true }, request("inside"))),
  };
  const stairSideOpen: Action<Sta1State> = {
    name: "StairSideOpen",
    next: (s) => when(!s.doorOpen && lock(s).outsideUnlocked, () => set(s, { lever: "outside", doorOpen: true })),
  };
  const close: Action<Sta1State> = { name: "Close", next: (s) => when(s.doorOpen, () => set(s, { lever: "none", doorOpen: false })) };
  const honourExit: Action<Sta1State> = { name: "HonourExit", next: (s) => step(honour(s, c), (h) => set(s, h)) };
  const dropExit: Action<Sta1State> = { name: "DropExit", next: (s) => step(drop(s), (d) => set(s, d)) };
  const powerLoss: Action<Sta1State> = { name: "PowerLoss", next: (s) => when(s.power, () => set(s, { power: false }, POWER_LOST)) };
  const powerReturn: Action<Sta1State> = { name: "PowerReturn", next: (s) => when(!s.power, () => set(s, { power: true })) };
  const eptBreak: Action<Sta1State> = { name: "EPTBreak", next: (s) => when(c.AllowEPTBreak && !s.broken, () => set(s, { broken: true })) };
  const eptRepair: Action<Sta1State> = { name: "EPTRepair", next: (s) => when(s.broken, () => set(s, { broken: false })) };
  const fireOn: Action<Sta1State> = { name: "FireOn", next: (s) => when(!s.fire, () => set(s, { fire: true })) };
  const fireOff: Action<Sta1State> = { name: "FireOff", next: (s) => when(s.fire, () => set(s, { fire: false })) };
  const tickAction: Action<Sta1State> = { name: "Tick", next: (s) => step(tick(s), (t) => set(s, t)) };

  const invariants: Record<string, (s: Sta1State) => boolean> = {
    TypeOK: (s) => panelTypeOK(s, c) && typeof s.fire === "boolean" && typeof s.doorOpen === "boolean" && typeof s.broken === "boolean" && LEVERS.includes(s.lever),
    FreeEgress: (s) => s.doorOpen || enabled(insideOpen, s),
    FireReentry: (s) => !s.fire || lock(s).outsideUnlocked,
    PowerLossReentry: (s) => s.power || lock(s).outsideUnlocked,
    SecureAtRest: (s) => !(!s.doorOpen && s.power && !s.fire && !strikeRelay(s)) || !lock(s).outsideUnlocked,
    // (fire /\ lever = "none") => K!Holds, with K!Holds == ~K!LatchRetracted
    NoFireLatchRetraction: (s) => !(s.fire && s.lever === "none") || !lock(s).latchRetracted(s.lever),
  };

  return {
    variables: STA1_VARIABLES,
    // Init == S!Init /\ P!Init /\ K!Init /\ broken = FALSE /\ doorOpen = FALSE /\ fire = FALSE
    init: [{ power: true, strikeLeft: 0, entryLeft: 0, exitReq: "none", cause: "none", broken: false, lever: "none", doorOpen: false, fire: false }],
    actions: [card, insideOpen, stairSideOpen, close, honourExit, dropExit, powerLoss, powerReturn, eptBreak, eptRepair, fireOn, fireOff, tickAction],
    ...pickChecks("STA-1", invariants, {}, options.invariants ?? STA1_DESIGN_INVARIANTS, options.properties ?? STA1_DESIGN_PROPERTIES),
  };
}
