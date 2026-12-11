/**
 * STR-1 as a `Spec`: a literal port of formal/parts/STR1Opening.tla and the parts it instantiates (Supply, Panel,
 * Strike). Fail-secure frame strike, manual mechanical egress from inside, a door controller with an exit-request
 * (REX) input. A synthetic generic opening: hardware classes only.
 *
 * Each definition below names the TLA+ definition it ports. A mandatory test holds the port's complete reachable graph
 * byte-identical to the graph TLC dumped from the TLA+ source for each configuration in formal/openings/STR-1/ (the
 * design, the four faults and an unequal-timer case). That is the evidence, and it covers those constants only: the
 * rule accepts any timers from 1 to 20 ticks, and for other combinations the port is a literal transcription that
 * TLC has not checked. Change the TLA+ first, rerun TLC, then change this file until the graphs match again.
 */
import { enabled, type Action, type ActionProperty, type Invariant, type Spec } from "../explore";

/** The module's CONSTANTS. Timers count ticks of 0.5 s. */
export interface Str1Constants {
  readonly StrikeTime: number;
  readonly EntryWindow: number;
  readonly ExitUnlock: number;
  readonly StrikeFailSecure: boolean;
  readonly WrongRexInput: boolean;
  readonly OutsideToRex: boolean;
  readonly ElectrifiedInside: boolean;
}

export type Wire = "none" | "inside" | "outside";
export type Cause = "none" | "card" | "inside" | "outside";

/** The module's VARIABLES. */
export interface Str1State {
  readonly [k: string]: boolean | number | string;
  readonly power: boolean;
  readonly strikeLeft: number;
  readonly entryLeft: number;
  readonly exitReq: Wire;
  readonly cause: Cause;
  readonly doorOpen: boolean;
  readonly openedFrom: Wire;
  readonly forcedAlarm: boolean;
  readonly fire: boolean;
}

export const STR1_VARIABLES = ["power", "strikeLeft", "entryLeft", "exitReq", "cause", "doorOpen", "openedFrom", "forcedAlarm", "fire"] as const;

/** design.cfg's constants. */
export const STR1_DESIGN: Str1Constants = {
  StrikeTime: 4,
  EntryWindow: 2,
  ExitUnlock: 4,
  StrikeFailSecure: true,
  WrongRexInput: false,
  OutsideToRex: false,
  ElectrifiedInside: false,
};

/** design.cfg's checks, in its order (a test holds this list to the file). */
export const STR1_DESIGN_INVARIANTS = ["TypeOK", "FreeEgress", "SecureAtRest", "AuthorizedRelease", "NoFalseForcedDoorAlarm", "FailSecureOnPowerLoss", "FireEgress"] as const;
export const STR1_DESIGN_PROPERTIES = ["FireDoesNotUnlock"] as const;

export type Str1Property = (typeof STR1_DESIGN_INVARIANTS)[number] | (typeof STR1_DESIGN_PROPERTIES)[number];

/** ASSUME: the timers are positive whole numbers and the four switches are Booleans (TLC refuses anything else). */
export function checkStr1Constants(c: Str1Constants): void {
  for (const k of ["StrikeTime", "EntryWindow", "ExitUnlock"] as const) {
    if (!Number.isInteger(c[k]) || c[k] < 1) throw new Error(`STR-1 ASSUME fails: ${k} must be a whole number of ticks above 0`);
  }
  for (const k of ["StrikeFailSecure", "WrongRexInput", "OutsideToRex", "ElectrifiedInside"] as const) {
    if (typeof c[k] !== "boolean") throw new Error(`STR-1 ASSUME fails: ${k} must be Boolean`);
  }
}

export interface Str1Options {
  /** Which invariants and action properties to check, by name; default design.cfg's. */
  readonly invariants?: readonly string[];
  readonly properties?: readonly string[];
}

export function str1Spec(c: Str1Constants, options: Str1Options = {}): Spec<Str1State> {
  checkStr1Constants(c);
  const set = (s: Str1State, changes: Partial<Str1State>): Str1State => ({ ...s, ...changes }) as Str1State;

  // Panel (P == INSTANCE Panel WITH powered <- power, DropRequests <- FALSE)
  const strikeRelay = (s: Str1State) => s.power && s.strikeLeft > 0; // P!StrikeRelay
  const pending = (s: Str1State) => s.exitReq !== "none"; // P!Pending
  // Strike (K == INSTANCE Strike WITH FailSecure <- StrikeFailSecure, coil <- P!StrikeRelay)
  const released = (s: Str1State) => (c.StrikeFailSecure ? strikeRelay(s) : !strikeRelay(s)); // K!Released
  const holds = (s: Str1State) => !released(s); // K!Holds
  const insideFree = (s: Str1State) => (c.ElectrifiedInside ? released(s) : true); // InsideFree

  const when = (guard: boolean, next: () => Str1State): readonly Str1State[] => (guard ? [next()] : []);

  const card: Action<Str1State> = {
    name: "Card", // P!Grant /\ UNCHANGED <<power, doorOpen, openedFrom, forcedAlarm, fire>>
    next: (s) => when(s.power, () => set(s, { strikeLeft: c.StrikeTime, entryLeft: c.EntryWindow, cause: "card" })),
  };
  const insideOpen: Action<Str1State> = {
    name: "InsideOpen",
    next: (s) =>
      when(!s.doorOpen && insideFree(s), () =>
        set(s, {
          doorOpen: true,
          openedFrom: "inside",
          forcedAlarm: s.power && !strikeRelay(s) && c.WrongRexInput,
          // IF WrongRexInput THEN UNCHANGED panelVars ELSE P!Request("inside")
          ...(c.WrongRexInput ? {} : { exitReq: "inside" as const }),
        }),
      ),
  };
  const outsideOpen: Action<Str1State> = {
    name: "OutsideOpen",
    next: (s) => when(!s.doorOpen && released(s), () => set(s, { doorOpen: true, openedFrom: "outside" })),
  };
  const outsidePress: Action<Str1State> = {
    name: "OutsidePress", // OutsideToRex /\ P!Request("outside")
    next: (s) => when(c.OutsideToRex, () => set(s, { exitReq: "outside" })),
  };
  const close: Action<Str1State> = {
    name: "Close",
    next: (s) => when(s.doorOpen, () => set(s, { doorOpen: false, openedFrom: "none", forcedAlarm: false })),
  };
  const honourExit: Action<Str1State> = {
    name: "HonourExit", // P!Honour
    next: (s) =>
      when(s.power && pending(s), () =>
        set(s, { strikeLeft: s.strikeLeft > c.ExitUnlock ? s.strikeLeft : c.ExitUnlock, exitReq: "none", cause: s.exitReq }),
      ),
  };
  const dropExit: Action<Str1State> = {
    name: "DropExit", // P!Drop with DropRequests <- FALSE
    next: (s) => when(pending(s) && !s.power, () => set(s, { exitReq: "none" })),
  };
  const powerLoss: Action<Str1State> = {
    name: "PowerLoss", // S!Lose /\ P!PowerLost /\ UNCHANGED worldVars
    next: (s) => when(s.power, () => set(s, { power: false, strikeLeft: 0, entryLeft: 0, exitReq: "none" })),
  };
  const powerReturn: Action<Str1State> = {
    name: "PowerReturn", // S!Restore /\ UNCHANGED panelVars /\ UNCHANGED worldVars
    next: (s) => when(!s.power, () => set(s, { power: true })),
  };
  const fireOn: Action<Str1State> = { name: "FireOn", next: (s) => when(!s.fire, () => set(s, { fire: true })) };
  const fireOff: Action<Str1State> = { name: "FireOff", next: (s) => when(s.fire, () => set(s, { fire: false })) };
  const tick: Action<Str1State> = {
    name: "Tick", // P!Tick
    next: (s) =>
      when(!(pending(s) && s.power), () =>
        set(s, { strikeLeft: s.strikeLeft > 0 ? s.strikeLeft - 1 : 0, entryLeft: s.entryLeft > 0 ? s.entryLeft - 1 : 0 }),
      ),
  };

  const freeEgress = (s: Str1State) => s.doorOpen || enabled(insideOpen, s); // FreeEgress
  const strikeMax = c.StrikeTime >= c.ExitUnlock ? c.StrikeTime : c.ExitUnlock;
  const isInt = (v: number, hi: number) => Number.isInteger(v) && v >= 0 && v <= hi;
  const allInvariants: Record<string, (s: Str1State) => boolean> = {
    TypeOK: (s) =>
      typeof s.power === "boolean" && typeof s.fire === "boolean" && typeof s.doorOpen === "boolean" && typeof s.forcedAlarm === "boolean" &&
      isInt(s.strikeLeft, strikeMax) && isInt(s.entryLeft, c.EntryWindow) &&
      ["none", "inside", "outside"].includes(s.exitReq) && ["none", "card", "inside", "outside"].includes(s.cause) &&
      ["none", "inside", "outside"].includes(s.openedFrom),
    FreeEgress: freeEgress,
    SecureAtRest: (s) => !(!s.doorOpen && !strikeRelay(s)) || holds(s),
    AuthorizedRelease: (s) => !released(s) || s.cause === "card" || s.cause === "inside",
    NoFalseForcedDoorAlarm: (s) => !s.forcedAlarm,
    FailSecureOnPowerLoss: (s) => s.power || holds(s),
    FireEgress: (s) => !s.fire || freeEgress(s),
  };
  const allProperties: Record<string, (a: Str1State, b: Str1State) => boolean> = {
    // [][(~fire /\ fire') => (K!Released' = K!Released)]_vars
    FireDoesNotUnlock: (a, b) => !(!a.fire && b.fire) || released(b) === released(a),
  };

  const pick = <T>(table: Record<string, T>, names: readonly string[], what: string) =>
    names.map((name) => {
      const f = table[name];
      if (!f) throw new Error(`STR-1 has no ${what} named ${name}`);
      return { name, f };
    });
  const invariants: Invariant<Str1State>[] = pick(allInvariants, options.invariants ?? STR1_DESIGN_INVARIANTS, "invariant").map(({ name, f }) => ({ name, holds: f }));
  const actionProperties: ActionProperty<Str1State>[] = pick(allProperties, options.properties ?? STR1_DESIGN_PROPERTIES, "action property").map(({ name, f }) => ({ name, holds: f }));

  return {
    variables: STR1_VARIABLES,
    // Init == S!Init /\ P!Init /\ doorOpen = FALSE /\ openedFrom = "none" /\ forcedAlarm = FALSE /\ fire = FALSE
    init: [{ power: true, strikeLeft: 0, entryLeft: 0, exitReq: "none", cause: "none", doorOpen: false, openedFrom: "none", forcedAlarm: false, fire: false }],
    actions: [card, insideOpen, outsideOpen, outsidePress, close, honourExit, dropExit, powerLoss, powerReturn, fireOn, fireOff, tick],
    invariants,
    actionProperties,
  };
}
