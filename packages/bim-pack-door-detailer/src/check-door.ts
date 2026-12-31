/**
 * From a door to a verdict: the door's Openings hardware set, that set's detailing, the modelled opening's constants,
 * and the exploration of every reachable state. Read-only: nothing here writes the model.
 *
 * The verdict depends only on the opening and its constants, so it is computed once per distinct pair and reused.
 * STR-1, MOR-1, STA-1 and CLS-1 stay under a few thousand states even at their largest timers. MAG-1 is bigger:
 * 35,184 states as designed (about 0.3 s on a laptop) and at most 79,104 at the largest timers the mapping passes, so
 * its first verdict for a set of constants can take longer than one edit's lint budget; the kernel then skips that
 * lint block (never the save), and the cached verdict answers the next call. ELR-2 has 158 states as designed and at
 * most 22,696.
 *
 * The rules always explore with the power transfer intact (AllowEPTBreak FALSE; ELR-2's InitialEPTBroken FALSE). What
 * an open transfer conductor does is fixed by the hardware, not by a setting: MOR-1 and ELR-2 lose electrical entry
 * and STA-1's stair side unlocks, while egress survives. Those are cases TLC checked in formal/openings/ (ept-open on
 * all three, and MOR-1's egress-with-ept-fault), with their graphs committed; they are not per-door findings.
 */
import { catalogEntryOf, elementTypeValue, type BimElement } from "@permitzip/bim-kernel";
import { doorOf, doorOperation, HARDWARE_SET_TYPE, OPERATION_KEY, quoted, resolveSet, type HardwareSetEntry } from "bim-pack-openings";
import { DEFAULT_TIMERS, DETAILING_DEFAULTS, DETAILING_SCHEMA, ELR2_DEFAULT_TIMERS, MAG1_DEFAULT_TIMERS, TIMER_FIELDS, type DetailingEntry } from "./detailing";
import { explore, StateBudgetExceeded, type State, type Violation } from "./explore";
import { DETAILING_TYPE, type OpeningId } from "./ids";
import { OPENING_MODELS, type ModelConstants } from "./models";
import { ELR2_DESIGN } from "./models/elr2";
import type { Str1Constants } from "./models/str1";

type Elements = Readonly<Record<string, BimElement>>;

export interface ModelVerdict {
  readonly opening: OpeningId;
  readonly constants: ModelConstants;
  readonly generated: number;
  readonly distinct: number;
  /** Every broken property with a shortest counterexample, shortest first (ties in design.cfg's order). */
  readonly violations: readonly Violation<State>[];
}

export type DoorCheck =
  /** Not this add-on's door: no door, no readable hardware set (Openings reports that), or no detailing for the set. */
  | { readonly s: "not_detailed" }
  | { readonly s: "not_checked"; readonly setId: string; readonly reason: string }
  | { readonly s: "checked"; readonly setId: string; readonly detailing: DetailingEntry; readonly verdict: ModelVerdict };

type OptionalField = keyof typeof DETAILING_DEFAULTS | (typeof TIMER_FIELDS)[number];
const OPTIONAL_FIELDS: readonly OptionalField[] = [...(Object.keys(DETAILING_DEFAULTS) as (keyof typeof DETAILING_DEFAULTS)[]), ...TIMER_FIELDS];
const PANEL_TIMER_FIELDS = ["strikeTimeTicks", "entryWindowTicks", "exitUnlockTicks"] as const;

/** The optional detailing fields each opening reads (beyond the exit switch and the outside plate, which all have). */
const OPENING_FIELDS: Readonly<Record<OpeningId, readonly OptionalField[]>> = {
  "STR-1": [...PANEL_TIMER_FIELDS],
  "MOR-1": ["powerTransfer", ...PANEL_TIMER_FIELDS],
  "STA-1": ["powerTransfer", "fireRelayCuts", ...PANEL_TIMER_FIELDS],
  "CLS-1": ["powerTransfer", "cardDuringLockdown", "lockdownAfterRestart", ...PANEL_TIMER_FIELDS],
  "MAG-1": ["fireRelayCuts", "pushButtonCuts", "sensorRelayMode", "strikeTimeTicks", "sensorHoldTicks", "pushButtonHoldTicks"],
  "ELR-2": ["powerTransfer", "fireRelayCuts", "mechanicalDogging", "retractionTicks", ...PANEL_TIMER_FIELDS],
};

/**
 * The door operations each opening models. Every model is one swinging leaf that closes against a stop and is held
 * there by a strike, a mortise, an electromagnetic lock or an exit device. A sliding, folding or double-acting leaf has
 * no such stop, so it is not checked (#877 review). A door with no operation draws as a single swing (Openings'
 * convention) and is read as one. SWING_FIXED_* is a swinging leaf beside a fixed panel.
 */
const SWING_LEAF: ReadonlySet<string> = new Set(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT", "SWING_FIXED_LEFT", "SWING_FIXED_RIGHT"]);
const OPENING_OPERATIONS: Readonly<Record<OpeningId, ReadonlySet<string>>> = {
  "STR-1": SWING_LEAF,
  "MOR-1": SWING_LEAF,
  "STA-1": SWING_LEAF,
  "CLS-1": SWING_LEAF,
  "MAG-1": SWING_LEAF,
  "ELR-2": SWING_LEAF,
};

const timersOf = (d: DetailingEntry, absent: Readonly<Record<(typeof PANEL_TIMER_FIELDS)[number], number>> = DEFAULT_TIMERS) => ({
  StrikeTime: d.strikeTimeTicks ?? absent.strikeTimeTicks,
  EntryWindow: d.entryWindowTicks ?? absent.entryWindowTicks,
  ExitUnlock: d.exitUnlockTicks ?? absent.exitUnlockTicks,
});

/** A restraint released separately (a surface bolt, a second lock) is one more exit operation no model has (#877). */
const separateRestraint = (set: HardwareSetEntry): string | undefined => (set.egressRestraints ?? []).find((r) => r.release === "separate")?.label;

/** STR-1's constants for a hardware set and its detailing, or why the set can't be read as STR-1. */
export function str1ConstantsFor(set: HardwareSetEntry, detailing: DetailingEntry): Str1Constants | string {
  if (set.electrifiedLock === undefined || set.electrifiedLock === "none") return "the set has no electrified lock for the strike";
  if (set.latching === "none") return "the set has no latch for the strike to hold";
  if (set.closingDevice === "operator") return "a powered operator isn't part of STR-1";
  if (set.mechanicalLock === "several_operations" || set.mechanicalLock === "key_tool_or_knowledge") return "STR-1 assumes a free inside lever; the set's lock isn't";
  const sepStr = separateRestraint(set);
  if (sepStr !== undefined) return `STR-1 doesn't model the set's separately released restraint "${sepStr}"`;
  // STR-1 drives its strike energize-to-release and the detailing has no field for the relay output's mode, so a set
  // specified fail-safe is a choice the model can't follow, not a fail-safe strike on fail-secure wiring (#877 review).
  if (set.electrifiedLock !== "fail_secure") return "STR-1 models a fail-secure strike; the set's lock is fail-safe";
  return {
    ...timersOf(detailing),
    StrikeFailSecure: true,
    WrongRexInput: detailing.exitSwitchInput === "other_input",
    OutsideToRex: detailing.outsidePlate === "exit_request_input",
    ElectrifiedInside: set.egressSide === "held_when_locked",
  };
}

/** A mortise opening's constants (MOR-1, STA-1, CLS-1), or why the set and detailing can't be read as it. */
function mortiseConstantsFor(id: Exclude<OpeningId, "STR-1" | "MAG-1" | "ELR-2">, set: HardwareSetEntry, d: DetailingEntry): ModelConstants | string {
  if (set.electrifiedLock === undefined || set.electrifiedLock === "none") return "the set has no electrified lock for the mortise";
  if (set.latching === "none") return "the set has no latch for the mortise to hold";
  if (set.closingDevice === "operator") return `a powered operator isn't part of ${id}`;
  if (set.mechanicalLock === "several_operations" || set.mechanicalLock === "key_tool_or_knowledge") return `${id} assumes a free inside lever; the set's lock isn't`;
  const sepMor = separateRestraint(set);
  if (sepMor !== undefined) return `${id} doesn't model the set's separately released restraint "${sepMor}"`;
  if (d.outsidePlate !== "none") return `${id} has no outside plate`;
  if ((d.powerTransfer ?? DETAILING_DEFAULTS.powerTransfer) === "none") return "a mortise in the leaf needs a power transfer, and the detailing has none";
  // An electrified function that controls the inside lever too: the egress side is held when locked.
  const BothLevers = set.egressSide === "held_when_locked";
  switch (id) {
    case "MOR-1":
      if (set.electrifiedLock !== "fail_secure") return "MOR-1 models an EU (fail-secure) mortise; the set's lock is fail-safe";
      return { ...timersOf(d), WrongRexInput: d.exitSwitchInput === "other_input", BothLevers, AllowEPTBreak: false };
    case "STA-1": {
      if (d.exitSwitchInput !== "exit_request_input") return "STA-1 models the inside switch on the exit-request input only";
      const fire = d.fireRelayCuts ?? DETAILING_DEFAULTS.fireRelayCuts;
      if (fire === "main_supply_only") return "STA-1 models one final DC bus, so its fire relay can't cut the main supply only";
      return {
        ...timersOf(d),
        FireWrongSide: fire === "controller_input",
        WrongFailSecure: set.electrifiedLock === "fail_secure",
        BothLevers,
        AllowEPTBreak: false,
      };
    }
    case "CLS-1":
      if (set.electrifiedLock !== "fail_secure") return "CLS-1 models an EU (fail-secure) mortise; the set's lock is fail-safe";
      return {
        ...timersOf(d),
        BothLevers,
        RexUnlocks: d.exitSwitchInput === "exit_request_input",
        IgnoreLockdown: (d.cardDuringLockdown ?? DETAILING_DEFAULTS.cardDuringLockdown) === "granted",
        RestartClearsLockdown: (d.lockdownAfterRestart ?? DETAILING_DEFAULTS.lockdownAfterRestart) === "cleared",
      };
  }
}

/**
 * MAG-1's constants, or why the set and detailing can't be read as it. A fail-safe mag lock on the frame holds the
 * leaf on both sides, so the set must say its fail-safe lock holds the egress side; the release paths (the exit
 * sensor, the exit button, the fire relay, loss of power) come from the detailing.
 */
function mag1ConstantsFor(set: HardwareSetEntry, d: DetailingEntry): ModelConstants | string {
  if (set.electrifiedLock === undefined || set.electrifiedLock === "none") return "the set has no electrified lock for the mag lock";
  if (set.electrifiedLock !== "fail_safe") return "MAG-1 models a fail-safe mag lock; the set's lock is fail-secure";
  if (set.egressSide !== "held_when_locked") return "the mag lock holds the leaf on both sides; the set says its egress side is free";
  if (set.closingDevice === "operator") return "a powered operator isn't part of MAG-1";
  if (set.mechanicalLock === "several_operations" || set.mechanicalLock === "key_tool_or_knowledge") return "MAG-1 assumes no other lock holds the egress side; the set's lock does";
  if (set.mechanicalLock === "one_operation") return "MAG-1 doesn't model the set's separate mechanical lock";
  const sepMag = separateRestraint(set);
  if (sepMag !== undefined) return `MAG-1 doesn't model the set's separately released restraint "${sepMag}"`;
  if (d.outsidePlate !== "none") return "MAG-1 has no outside plate";
  if (d.exitSwitchInput === "exit_request_input") return "MAG-1 models the exit sensor in lock power or on an indication input only";
  const fire = d.fireRelayCuts ?? DETAILING_DEFAULTS.fireRelayCuts;
  if (fire === "controller_input") return "MAG-1 models the fire relay cutting lock power or the main supply only";
  const grant = d.strikeTimeTicks ?? MAG1_DEFAULT_TIMERS.strikeTimeTicks;
  const maxGrant = OPENING_MODELS["MAG-1"].timerLimits.GrantTicks;
  if (maxGrant === undefined) throw new Error("MAG-1 states no limit for its card grant timer.");
  if (grant > maxGrant) return `MAG-1 checks a card grant of at most ${maxGrant} ticks; the detailing's strikeTimeTicks is ${grant}`;
  return {
    GrantTicks: grant,
    RexTicks: d.sensorHoldTicks ?? MAG1_DEFAULT_TIMERS.sensorHoldTicks,
    PushTicks: d.pushButtonHoldTicks ?? MAG1_DEFAULT_TIMERS.pushButtonHoldTicks,
    RexWrongInput: d.exitSwitchInput === "other_input",
    ButtonBypassed: (d.pushButtonCuts ?? DETAILING_DEFAULTS.pushButtonCuts) === "controller_input",
    FireWrongSide: fire === "main_supply_only",
    RexFailSafe: (d.sensorRelayMode ?? DETAILING_DEFAULTS.sensorRelayMode) === "fail_safe",
  };
}

/**
 * ELR-2's constants, or why the set and detailing can't be read as it: an exit device whose fail-secure electrified
 * lock is its latch retraction, fed through a power transfer. The push bar is the exit, so the device's own switch only
 * monitors. A lock that takes several operations beside the bar is ELR-2's ExtraDeadbolt.
 */
function elr2ConstantsFor(set: HardwareSetEntry, d: DetailingEntry): ModelConstants | string {
  if (set.electrifiedLock === undefined || set.electrifiedLock === "none") return "the set has no electrified lock for the exit device's latch retraction";
  if (set.electrifiedLock !== "fail_secure") return "ELR-2 models latch retraction that relatches with power off (fail-secure); the set's lock is fail-safe";
  if (set.latching !== "panic_hardware" && set.latching !== "fire_exit_hardware") return "ELR-2 models an exit device; the set's latching isn't panic or fire exit hardware";
  if (set.egressSide === "held_when_locked") return "ELR-2's push bar always retracts the latch; the set says its egress side is held";
  if (set.closingDevice === "operator") return "a powered operator isn't part of ELR-2";
  if (set.mechanicalLock === "one_operation") return "ELR-2 doesn't model the set's separate mechanical lock";
  const sepElr = separateRestraint(set);
  if (sepElr !== undefined) return `ELR-2 doesn't model the set's separately released restraint "${sepElr}"`;
  if (d.exitSwitchInput !== "other_input") return "ELR-2 models the exit device's own switch on a monitoring input only";
  if ((d.powerTransfer ?? DETAILING_DEFAULTS.powerTransfer) === "none") return "an exit device in the leaf needs a power transfer, and the detailing has none";
  const fire = d.fireRelayCuts ?? DETAILING_DEFAULTS.fireRelayCuts;
  if (fire === "main_supply_only") return "ELR-2 models one supply, so its fire relay can't cut the main supply only";
  return {
    ...timersOf(d, ELR2_DEFAULT_TIMERS),
    RetractionTicks: d.retractionTicks ?? ELR2_DEFAULT_TIMERS.retractionTicks,
    ServiceBound: ELR2_DESIGN.ServiceBound,
    InitialEPTBroken: false,
    FireBypass: fire === "controller_input",
    MechanicalDogAllowed: (d.mechanicalDogging ?? DETAILING_DEFAULTS.mechanicalDogging) === "key_dogging",
    WrongRexInput: d.outsidePlate === "exit_request_input",
    ExtraDeadbolt: set.mechanicalLock === "several_operations" || set.mechanicalLock === "key_tool_or_knowledge",
  };
}

/** The detailing's opening and its constants for a hardware set, or why the pair can't be read as that opening. */
export function constantsFor(set: HardwareSetEntry, detailing: DetailingEntry): { readonly opening: OpeningId; readonly constants: ModelConstants } | string {
  const id = detailing.opening;
  for (const f of OPTIONAL_FIELDS) {
    if (detailing[f] !== undefined && !OPENING_FIELDS[id].includes(f)) return `the detailing's ${f} doesn't apply to ${id}`;
  }
  if (id !== "MAG-1" && detailing.exitSwitchInput === "lock_power") return `${id} models the inside switch on a controller input, not in the lock's power`;
  const c =
    id === "STR-1" ? str1ConstantsFor(set, detailing)
    : id === "MAG-1" ? mag1ConstantsFor(set, detailing)
    : id === "ELR-2" ? elr2ConstantsFor(set, detailing)
    : mortiseConstantsFor(id, set, detailing);
  return typeof c === "string" ? c : { opening: id, constants: { ...c } };
}

const CACHE_LIMIT = 64;
const cache = new Map<string, ModelVerdict>();

/** The opening explored under `c`, every design.cfg check made. */
export function modelVerdict(opening: OpeningId, c: ModelConstants): ModelVerdict {
  const key = `${opening} ${JSON.stringify(c)}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const model = OPENING_MODELS[opening];
  const order: readonly string[] = [...model.designInvariants, ...model.designProperties];
  const x = explore(model.spec(c), { maxStates: model.maxStates });
  const violations = [...x.violations].sort((a, b) => a.trace.length - b.trace.length || order.indexOf(a.property) - order.indexOf(b.property));
  const verdict: ModelVerdict = { opening, constants: c, generated: x.generated, distinct: x.distinct, violations };
  const oldest = cache.keys().next();
  if (cache.size >= CACHE_LIMIT && !oldest.done) cache.delete(oldest.value);
  cache.set(key, verdict);
  return verdict;
}

/** STR-1 explored under `c`, every design.cfg property checked. */
export function str1Verdict(c: Str1Constants): ModelVerdict {
  return modelVerdict("STR-1", { ...c });
}

/** A detailing filed under the set's key but spelled another way ("hw-1" for set "HW-1"): present, never attached. */
export interface SpellingConflict {
  readonly s: "spelling_conflict";
  readonly storedId: string;
}

/**
 * The detailing saved for a set id, as stored; "unreadable" when a record is there but doesn't parse. The kernel files
 * "hw-1" and "HW-1" under one key; a detailing applies only to the set whose id it spells exactly, and one spelled
 * another way is a conflict to report, not silence and not a match.
 */
export function detailingOf(elements: Elements, setId: string): DetailingEntry | SpellingConflict | "none" | "unreadable" {
  const stored = catalogEntryOf(elements, DETAILING_TYPE, setId);
  if (!stored) return "none";
  const storedId = Reflect.get(stored, "id");
  if (typeof storedId === "string" && storedId !== setId) return { s: "spelling_conflict", storedId };
  const parsed = DETAILING_SCHEMA.safeParse(stored);
  return parsed.success ? parsed.data : "unreadable";
}

/**
 * A detailing whose id names no saved hardware set. The kernel renames a set by moving its record and the doors that
 * name it; the detailing is a record of this add-on that nothing renames, so after a rename (or a delete) it is
 * orphaned and its doors read as not detailed. Null when a set is saved under the detailing's key.
 */
export function orphanedDetailingId(elements: Elements, el: BimElement): string | null {
  if (el.kind !== "service_catalog") return null;
  const entry = Reflect.get(el, "entry");
  if (typeof entry !== "object" || entry === null || Reflect.get(entry, "type") !== DETAILING_TYPE) return null;
  const id: unknown = Reflect.get(entry, "id");
  if (typeof id !== "string") return null;
  return catalogEntryOf(elements, HARDWARE_SET_TYPE, id) ? null : id;
}

export function checkDoor(elements: Elements, el: BimElement): DoorCheck {
  const door = doorOf(el);
  if (!door) return { s: "not_detailed" };
  const set = resolveSet(elements, door);
  if (set.s !== "ok") return { s: "not_detailed" };
  const detailing = detailingOf(elements, set.id);
  if (detailing === "none") return { s: "not_detailed" };
  if (detailing === "unreadable") return { s: "not_checked", setId: set.id, reason: "its detailing record can't be read" };
  if ("s" in detailing) return { s: "not_checked", setId: set.id, reason: `its detailing is saved as ${quoted(detailing.storedId, 24)}, not the set's id ${quoted(set.id, 24)}` };
  const id = detailing.opening;
  // A stored operation that isn't text is unreadable, not the absent operation's single swing.
  const op = elementTypeValue(elements, door, OPERATION_KEY);
  if (op !== undefined && op !== null && typeof op !== "string") return { s: "not_checked", setId: set.id, reason: "the door's stored operation can't be read" };
  const operation = doorOperation(elements, door);
  if (operation.leaves === "pair") return { s: "not_checked", setId: set.id, reason: `the door is a pair; ${id} models one leaf` };
  if (operation.leaves !== "single" || (operation.op !== null && !OPENING_OPERATIONS[id].has(operation.op))) return { s: "not_checked", setId: set.id, reason: `the door's operation isn't one ${id} models` };
  const read = constantsFor(set.entry, detailing);
  if (typeof read === "string") return { s: "not_checked", setId: set.id, reason: read };
  try {
    return { s: "checked", setId: set.id, detailing, verdict: modelVerdict(read.opening, read.constants) };
  } catch (e) {
    if (e instanceof StateBudgetExceeded) return { s: "not_checked", setId: set.id, reason: "the model is larger than the lint budget" };
    throw e;
  }
}
