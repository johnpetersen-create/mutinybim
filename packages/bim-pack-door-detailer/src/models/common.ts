/**
 * Pieces every mortise-family opening port shares: the controller (formal/parts/Panel.tla, instantiated with
 * `powered <- power, DropRequests <- FALSE` in every opening here), the electrified mortise's lock algebra
 * (formal/parts/ElectrifiedMortise.tla), the ASSUME checks, and picking a cfg's checks by name.
 *
 * Each helper names the TLA+ definition it ports. A helper returns an action's changes, or null when its guard is
 * false; the opening adds its own changes and leaves every other variable as it was (TLA+'s UNCHANGED).
 */
import type { ActionProperty, Invariant } from "../explore";
import type { Cause, Wire } from "./str1";

/** The controller's variables, plus the supply it is wired to. */
export interface PanelState {
  readonly power: boolean;
  readonly strikeLeft: number;
  readonly entryLeft: number;
  readonly exitReq: Wire;
  readonly cause: Cause;
}

/** The controller's timers, in ticks of 0.5 s. */
export interface PanelTimers {
  readonly StrikeTime: number;
  readonly EntryWindow: number;
  readonly ExitUnlock: number;
}

export const WIRES: readonly Wire[] = ["none", "inside", "outside"];
export const CAUSES: readonly Cause[] = ["none", "card", "inside", "outside"];
export const LEVERS = ["none", "inside", "outside"] as const;
export type Lever = (typeof LEVERS)[number];

/** P!StrikeRelay: the strike relay is operated (and the controller powered). */
export const strikeRelay = (s: PanelState): boolean => s.power && s.strikeLeft > 0;
/** P!Pending */
export const pending = (s: PanelState): boolean => s.exitReq !== "none";

/** P!Grant: a card is accepted. */
export const grant = (s: PanelState, c: PanelTimers): Partial<PanelState> | null =>
  s.power ? { strikeLeft: c.StrikeTime, entryLeft: c.EntryWindow, cause: "card" } : null;

/** P!Request(wire): a contact closes on the exit-request input (registered even unpowered). */
export const request = (wire: Wire): Partial<PanelState> => ({ exitReq: wire });

/** P!Honour: a powered controller honours a pending request; a longer strike timer already running is kept. */
export const honour = (s: PanelState, c: PanelTimers): Partial<PanelState> | null =>
  s.power && pending(s) ? { strikeLeft: s.strikeLeft > c.ExitUnlock ? s.strikeLeft : c.ExitUnlock, exitReq: "none", cause: s.exitReq } : null;

/** P!Drop with DropRequests <- FALSE: only an unpowered controller loses a pending request. */
export const drop = (s: PanelState): Partial<PanelState> | null => (pending(s) && !s.power ? { exitReq: "none" } : null);

/** P!PowerLost: both relays drop and a pending request is lost (no guard). */
export const POWER_LOST: Partial<PanelState> = { strikeLeft: 0, entryLeft: 0, exitReq: "none" };

/** P!Tick: time passes, except while a powered controller holds a request (assumption A1, as urgency). */
export const tick = (s: PanelState): Partial<PanelState> | null =>
  !(pending(s) && s.power) ? { strikeLeft: s.strikeLeft > 0 ? s.strikeLeft - 1 : 0, entryLeft: s.entryLeft > 0 ? s.entryLeft - 1 : 0 } : null;

/** ElectrifiedMortise with its `coil` already worked out by the opening. */
export function mortise(failSecure: boolean, bothSidesControlled: boolean, coil: boolean) {
  const outsideUnlocked = failSecure ? coil : !coil; // K!OutsideUnlocked
  const insideUnlocked = bothSidesControlled ? outsideUnlocked : true; // K!InsideUnlocked
  /** K!LatchRetracted for a lever held on one side, or none. */
  const latchRetracted = (lever: Lever): boolean => (lever === "inside" ? insideUnlocked : lever === "outside" ? outsideUnlocked : false);
  return { outsideUnlocked, insideUnlocked, latchRetracted };
}

/** TypeOK's shared part: the controller's variables in range. */
export function panelTypeOK(s: PanelState, c: PanelTimers): boolean {
  const strikeMax = c.StrikeTime >= c.ExitUnlock ? c.StrikeTime : c.ExitUnlock;
  const isInt = (v: number, hi: number) => Number.isInteger(v) && v >= 0 && v <= hi;
  return typeof s.power === "boolean" && isInt(s.strikeLeft, strikeMax) && isInt(s.entryLeft, c.EntryWindow) && WIRES.includes(s.exitReq) && CAUSES.includes(s.cause);
}

/** The modules' ASSUME: three positive whole-number timers and the named switches Boolean (TLC refuses anything else). */
export function checkConstants(opening: string, c: object, switches: readonly string[], timers: readonly string[] = ["StrikeTime", "EntryWindow", "ExitUnlock"]): void {
  const given = (name: string): unknown => Reflect.get(c, name);
  for (const k of timers) {
    const ticks = given(k);
    if (typeof ticks !== "number" || !Number.isInteger(ticks) || ticks < 1) throw new Error(`${opening} ASSUME fails: ${k} must be a whole number of ticks above 0`);
  }
  for (const k of switches) if (typeof given(k) !== "boolean") throw new Error(`${opening} ASSUME fails: ${k} must be Boolean`);
}

/** Which invariants and action properties to check, by name; each opening defaults to its design.cfg's. */
export interface ModelOptions {
  readonly invariants?: readonly string[];
  readonly properties?: readonly string[];
}

/** A cfg's checks, by name, from an opening's table; an unknown name is an error, as it is for TLC. */
export function pickChecks<S extends Readonly<Record<string, boolean | number | string>>>(
  opening: string,
  invariantTable: Readonly<Record<string, (s: S) => boolean>>,
  propertyTable: Readonly<Record<string, (a: S, b: S) => boolean>>,
  invariantNames: readonly string[],
  propertyNames: readonly string[],
): { invariants: Invariant<S>[]; actionProperties: ActionProperty<S>[] } {
  const pick = <T>(table: Readonly<Record<string, T>>, names: readonly string[], what: string) =>
    names.map((name) => {
      const f = table[name];
      if (!f) throw new Error(`${opening} has no ${what} named ${name}`);
      return { name, holds: f };
    });
  return { invariants: pick(invariantTable, invariantNames, "invariant"), actionProperties: pick(propertyTable, propertyNames, "action property") };
}
