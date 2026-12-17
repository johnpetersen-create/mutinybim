/** @jest-environment node */
// #302's first step (asked for on #815, piece C): one mapping test per field the add-on already stores that a door
// detailer's model reads. Each field gets a good value that its check reads, then bad and missing values. A bad or
// missing value must give "not checked": never a pass, and never a silent default. Tests only; no rule changes here.
//
// For a hardware-set field, "not checked" is hardware_set_missing's "can't read" warning, and it is the door's only
// finding: every check that reads the set stops. For the door's own handing and operation it is a finding that says
// the value can't be used. Where a value gives a pass or a default today, the test is held red with it.failing and a
// note, so whoever changes the rule sees it flip.
//
// Made-up doors, sets and tables only. #302 also names power transfer: no field stores it yet, so it has no test.
import { runPackLint } from "@permitzip/bim-pack";
import type { BimElement, ModelState } from "@permitzip/bim-kernel";
import { RULE_IDS } from "../src";
import { saveExitTable } from "./fixtures/exit-table";
import { saveTable } from "./fixtures/rating-table";
import { apply, door, emptyModel, level, openingsSet, recordIdOf, saveSet, setValues, wall, withElement, type SetFields } from "./helpers/model";

const set = openingsSet();
const R = RULE_IDS;
const RECORD = recordIdOf("openings.hardware_set", "HW-1");
const CANT_READ = [R.hardwareSetMissing, 'D-1: hardware set "HW-1" has fields this add-on can\'t read; save it again.'];

const LH_DOOR = { "architecture.door_operation": "SINGLE_SWING_LEFT", "architecture.door_handing": "LH" };
/** An exit door (occupant load 60, swinging with egress) that is also rated, so every set field has a check that reads it. */
const EXIT_RATED = { ...LH_DOOR, "openings.egress_direction": "INWARD", "openings.occupant_load": 60, "arch.fire_rating": "45 min" };

/** One door D-1 in wall W-1 naming set HW-1, with the made-up rating and exit tables saved. */
function oneDoor(fields: SetFields = {}, doorValues: Record<string, unknown> = EXIT_RATED): ModelState {
  return apply(set, emptyModel("openings-field-mapping"), [level, wall("W-1", 0), door("D-1", "W-1", doorValues), saveTable(), saveExitTable(), saveSet("HW-1", fields), setValues(["D-1"], { "openings.hardware_set": "HW-1" })]);
}

const MISSING = Symbol("missing");

/** The model with HW-1's stored record edited by hand, as a file edited outside MutinyBIM could hold it. */
function stored(m: ModelState, change: Record<string, unknown>): ModelState {
  const rec = m.elements[RECORD] as BimElement & { entry: Record<string, unknown> };
  const entry: Record<string, unknown> = { ...rec.entry };
  for (const [k, v] of Object.entries(change)) {
    if (v === MISSING) delete entry[k];
    else entry[k] = v;
  }
  return withElement(m, { ...rec, entry } as BimElement);
}

/** The door's own value edited by hand. */
function doorValue(m: ModelState, key: string, v: unknown): ModelState {
  const d = m.elements["D-1"] as BimElement & { values?: Record<string, unknown> };
  const values: Record<string, unknown> = { ...(d.values ?? {}) };
  if (v === MISSING) delete values[key];
  else values[key] = v;
  return withElement(m, { ...d, values } as BimElement);
}

const onDoor = (m: ModelState) =>
  runPackLint(m, set)
    .filter((f) => f.rule.startsWith("openings.") && f.elementIds.includes("D-1"))
    .map((f) => [f.rule, f.message])
    .sort();
const rulesOn = (m: ModelState) => onDoor(m).map(([rule]) => rule);

describe("the starting door", () => {
  it("has no finding with a good set, so any finding below comes from the field under test", () => {
    expect(onDoor(oneDoor())).toEqual([]);
  });
});

describe("electrifiedLock", () => {
  const held = { electrifiedLock: "fail_secure", egressSide: "held_when_locked" };

  it("is read: a fail-secure lock holding the egress side blocks egress, a fail-safe one warns", () => {
    expect(rulesOn(oneDoor(held))).toEqual([R.egressBlocked]);
    expect(rulesOn(oneDoor({ ...held, electrifiedLock: "fail_safe" }))).toEqual([R.egressHeldFailSafe]);
  });

  it.each([["FAIL_SECURE"], ["fail_secure "], ["fail_open"], ["yes"], [1], [true], [null], [{ state: "fail_secure" }]])("%p is not checked", (bad) => {
    expect(onDoor(stored(oneDoor(held), { electrifiedLock: bad }))).toEqual([CANT_READ]);
  });

  it("missing, while the set still says the egress side is held, is not checked", () => {
    expect(onDoor(stored(oneDoor(held), { electrifiedLock: MISSING }))).toEqual([CANT_READ]);
  });

  // Held red. The schema reads a set with no electrifiedLock (and no egressSide) as not electrified, so that sets saved
  // before OP-6 still read (src/hardware-sets.ts). A detailer's model then gets "no electrified lock" by default and the
  // exit door passes egress. #302 asks for "not checked" instead; changing it is a rule change, so it is left to the
  // add-on's owner.
  it.failing("missing altogether is not checked (today it reads as not electrified and egress passes)", () => {
    expect(onDoor(stored(oneDoor(held), { electrifiedLock: MISSING, egressSide: MISSING }))).not.toEqual([]);
  });
});

describe("egressSide", () => {
  it("is read: held when locked blocks egress, free doesn't", () => {
    expect(rulesOn(oneDoor({ electrifiedLock: "fail_secure", egressSide: "held_when_locked" }))).toEqual([R.egressBlocked]);
    expect(onDoor(oneDoor({ electrifiedLock: "fail_secure", egressSide: "free" }))).toEqual([]);
  });

  it.each([["HELD_WHEN_LOCKED"], ["held"], ["locked"], [0], [false], [null]])("%p is not checked", (bad) => {
    expect(onDoor(stored(oneDoor({ electrifiedLock: "fail_secure", egressSide: "free" }), { egressSide: bad }))).toEqual([CANT_READ]);
  });

  it.each(["fail_safe", "fail_secure"])("missing on a %s lock is not checked, never read as free", (lock) => {
    expect(onDoor(stored(oneDoor({ electrifiedLock: lock, egressSide: "held_when_locked" }), { egressSide: MISSING }))).toEqual([CANT_READ]);
  });
});

describe("mechanicalLock", () => {
  it("is read: several operations and a key each give their own error, one operation passes", () => {
    expect(rulesOn(oneDoor({ mechanicalLock: "several_operations" }))).toEqual([R.egressLockOperation]);
    expect(rulesOn(oneDoor({ mechanicalLock: "key_tool_or_knowledge" }))).toEqual([R.egressLockKey]);
    expect(onDoor(oneDoor({ mechanicalLock: "one_operation" }))).toEqual([]);
  });

  it.each([["two_operations"], ["KEY_TOOL_OR_KNOWLEDGE"], ["fail_secure"], [2], [null]])("%p is not checked", (bad) => {
    expect(onDoor(stored(oneDoor({ mechanicalLock: "key_tool_or_knowledge" }), { mechanicalLock: bad }))).toEqual([CANT_READ]);
  });

  // Held red. Absent means "no lock that isn't electrified" (src/hardware-sets.ts, batch 7), so a set that never said
  // passes the one-operation exit check by default. #302: every lock on a door must be composed into the exit
  // operation, or the check says not checked. Left to the add-on's owner.
  it.failing("missing is not checked (today it reads as no lock and egress passes)", () => {
    expect(onDoor(stored(oneDoor({ mechanicalLock: "key_tool_or_knowledge" }), { mechanicalLock: MISSING }))).not.toEqual([]);
  });
});

describe("latching", () => {
  it("is read: a rated door with no latching gives an error", () => {
    expect(rulesOn(oneDoor({ latching: "none" }))).toEqual([R.latching]);
  });

  it.each([["yes"], ["Positive_Latch"], ["panic"], [1], [null], [MISSING]])("%p is not checked", (bad) => {
    expect(onDoor(stored(oneDoor({ latching: "none" }), { latching: bad }))).toEqual([CANT_READ]);
  });
});

describe("holdOpen", () => {
  it("is read: a rated door held open mechanically gives an error, a released magnet doesn't", () => {
    expect(rulesOn(oneDoor({ holdOpen: "mechanical" }))).toEqual([R.holdOpen]);
    expect(onDoor(oneDoor({ holdOpen: "electromagnetic_released" }))).toEqual([]);
  });

  it.each([["magnetic"], ["MECHANICAL"], ["dogged"], [0], [null], [MISSING]])("%p is not checked", (bad) => {
    expect(onDoor(stored(oneDoor({ holdOpen: "mechanical" }), { holdOpen: bad }))).toEqual([CANT_READ]);
  });
});

describe("closingDevice", () => {
  it("is read: a rated door with no closer gives an error", () => {
    expect(rulesOn(oneDoor({ closingDevice: "none" }))).toEqual([R.closer]);
  });

  it.each([["door_closer"], ["Closer"], ["automatic"], [1], [null], [MISSING]])("%p is not checked", (bad) => {
    expect(onDoor(stored(oneDoor({ closingDevice: "none" }), { closingDevice: bad }))).toEqual([CANT_READ]);
  });
});

describe("handed (the set's handing)", () => {
  it("is read: a right-hand set on a left-hand door warns", () => {
    expect(rulesOn(oneDoor({ handed: "RH" }))).toEqual([R.handingMismatch]);
  });

  it.each([["rh"], ["right"], ["RH "], ["R"], [1], [null], [MISSING]])("%p is not checked", (bad) => {
    expect(onDoor(stored(oneDoor({ handed: "RH" }), { handed: bad }))).toEqual([CANT_READ]);
  });
});

describe("the door's handing (read from Architecture)", () => {
  const leftSet = { handed: "LH" };

  it("is read: a left-hand door with a left-hand set passes, a right-hand door warns", () => {
    expect(onDoor(oneDoor(leftSet))).toEqual([]);
    expect(rulesOn(doorValue(oneDoor(leftSet), "architecture.door_handing", "RH"))).toEqual([R.handingMismatch]);
  });

  it("missing, on a door whose operation gives no handing, says so", () => {
    const m = doorValue(doorValue(oneDoor(leftSet), "architecture.door_handing", MISSING), "architecture.door_operation", "SLIDING_TO_LEFT");
    // A sliding exit door also gets exit_not_checked (its swing can't be checked); only the handing finding is ours.
    expect(onDoor(m).filter(([rule]) => rule === R.handingMismatch)).toEqual([[R.handingMismatch, "D-1: no handing on the door; hardware set HW-1 is LH."]]);
  });

  it.each([["XYZ"], ["left"]])("text that is no handing, %p, is never a pass", (bad) => {
    expect(onDoor(doorValue(oneDoor(leftSet), "architecture.door_handing", bad))).toEqual([[R.handingMismatch, `D-1: handing not checked; the stored handing "${bad.toUpperCase()}" can't be read. Set it to LH, RH, LHR or RHR; hardware set HW-1 is LH.`]]);
  });

  // Was held red: the finding called a value that is no handing at all a mismatch, a claim about the door.
  it("text that is no handing says it can't be read, not that it doesn't match", () => {
    expect(onDoor(doorValue(oneDoor(leftSet), "architecture.door_handing", "XYZ"))[0]![1]).toMatch(/can't be read|not checked/);
  });

  // Was held red: Architecture's handing field (resolveDoorHanding) skipped a stored handing that isn't text and worked
  // the handing out from the operation instead, so a left swing read as LH and the left-hand set passed.
  it.each([[7], [true], [{ hand: "RH" }]])("%p, which isn't text, is not checked (the operation's handing isn't used instead)", (bad) => {
    const raw = typeof bad === "object" ? JSON.stringify(bad) : String(bad);
    expect(onDoor(doorValue(oneDoor(leftSet), "architecture.door_handing", bad))).toEqual([[R.handingMismatch, `D-1: handing not checked; the stored handing "${raw}" can't be read. Set it to LH, RH, LHR or RHR; hardware set HW-1 is LH.`]]);
  });
});

describe("the door's operation (read from Architecture)", () => {
  const pairSet = { pairHardware: "coordinator" };

  it("is read: pair hardware on a single swing warns, on a pair it passes", () => {
    expect(rulesOn(oneDoor(pairSet))).toEqual([R.pairHardwareOnSingle]);
    expect(onDoor(doorValue(oneDoor(pairSet), "architecture.door_operation", "DOUBLE_DOOR_SINGLE_SWING"))).toEqual([]);
  });

  it.each([["DOUBLE"], ["DOUBLE_DOOR_TRIPLE_SWING"], ["swing"]])("text that says no leaf count, %p, is not checked", (bad) => {
    const out = onDoor(doorValue(oneDoor(pairSet), "architecture.door_operation", bad));
    expect(out.map(([rule]) => rule)).not.toContain(R.pairHardwareOnSingle);
    expect(out).toContainEqual([R.operationNotChecked, `D-1: pair hardware and leaf closing not checked; operation "${bad.toUpperCase()}" doesn't say how many leaves the door has.`]);
  });

  it.each([[2], [true], [{ leaves: 2 }]])("%p, which isn't text, is not checked", (bad) => {
    const out = onDoor(doorValue(oneDoor(pairSet), "architecture.door_operation", bad));
    expect(out.map(([rule]) => rule)).not.toContain(R.pairHardwareOnSingle);
    expect(out.map(([rule]) => rule)).toContain(R.operationNotChecked);
  });

  // Held red. A door with no operation is read as a single leaf on purpose, since it draws as a single swing
  // (src/door-facts.ts doorOperation; pinned in hardware-rules.test.ts). For #302 that is a default the detailer's model
  // would take as fact. Whether a missing operation should say "not checked" is the add-on owner's call.
  it.failing("missing is not checked (today it reads as a single leaf)", () => {
    const out = onDoor(doorValue(oneDoor(pairSet), "architecture.door_operation", MISSING));
    expect(out.map(([rule]) => rule)).not.toContain(R.pairHardwareOnSingle);
  });
});
