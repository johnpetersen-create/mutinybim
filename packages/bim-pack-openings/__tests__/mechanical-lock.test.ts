/** @jest-environment node */
// Batch 7: egress-side locks that aren't electrified. Made-up sets only; no product is named.
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { catalogEntryOf, commandSchema, evaluateFormSchedule, executeCommand, withUpgradePolicy, type BimElement, type FormScheduleDefinition, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { DEFAULT_LINT_CONFIG, LintEngine, lintEdit } from "@permitzip/bim-lint";
import { HARDWARE_SET_FORM, MECHANICAL_LOCKS, OCCUPANT_LOAD_KEY, RULE_IDS } from "../src";
import { saveExitTable } from "./fixtures/exit-table";
import { apply, door, emptyModel, level, openingsSet, recordIdOf, refusal, saveSet, type SetFields, setValues, wall, withElement } from "./helpers/model";

const set = openingsSet();
const base = apply(set, emptyModel("openings-mechanical-lock"), [level]);
const stored = (m: ReturnType<typeof apply>, id: string) => withPackSet(set, () => catalogEntryOf(m.elements, "openings.hardware_set", id));

describe("the mechanical-lock field on a hardware set", () => {
  it("says how the egress side opens once the lock is locked", () => {
    expect(MECHANICAL_LOCKS).toEqual(["none", "one_operation", "several_operations", "key_tool_or_knowledge"]);
  });

  it.each(MECHANICAL_LOCKS.map((v) => [v]))("saves %s", (v) => {
    expect(stored(apply(set, base, [saveSet("HW-1", { mechanicalLock: v })]), "HW-1")?.mechanicalLock).toBe(v);
  });

  it("a set saved without it still reads, as having no such lock", () => {
    // Batch 11 (Dot's b7-9 objection): a failed lookup also gives undefined, so pin the record before the field.
    const e = stored(apply(set, base, [saveSet("HW-1")]), "HW-1");
    expect([e?.id, e != null && Object.hasOwn(e, "mechanicalLock")]).toStrictEqual(["HW-1", false]);
  });

  it("sits beside an electrified lock without changing it", () => {
    const e = stored(apply(set, base, [saveSet("HW-1", { electrifiedLock: "fail_secure", egressSide: "free", mechanicalLock: "several_operations" })]), "HW-1");
    expect([e?.electrifiedLock, e?.egressSide, e?.mechanicalLock]).toEqual(["fail_secure", "free", "several_operations"]);
  });

  it("has no fail state: a fail state can be recorded only on an electrified lock (case c)", () => {
    for (const failState of ["fail_safe", "fail_secure"]) expect(refusal(set, base, saveSet("HW-1", { mechanicalLock: failState }))).not.toBeNull();
  });
});

describe("the hardware-set form", () => {
  it("shows the mechanical lock last, with 'none' for a set saved without it", () => {
    const m = apply(set, base, [saveSet("HW-1"), saveSet("HW-2", { mechanicalLock: "key_tool_or_knowledge" })]);
    const def: FormScheduleDefinition = { kind: HARDWARE_SET_FORM.kind, template: HARDWARE_SET_FORM.template! };
    const form = withPackSet(set, () => evaluateFormSchedule(m, def));
    expect(form.problem).toBeNull();
    expect(form.grid.rows.map((r) => r.slice(-1))).toEqual([["none"], ["key_tool_or_knowledge"]]);
  });
});

const R = RULE_IDS;

/** One unrated exit door D-1 that swings with egress, with set HW-1; only the lock fields vary. */
function exitDoor(lock: Omit<SetFields, "name"> = {}, o: { readonly load?: unknown; readonly assign?: boolean } = {}): ModelState {
  const values: Record<string, unknown> = { "architecture.door_operation": "SINGLE_SWING_LEFT", "openings.egress_direction": "INWARD" };
  if (o.load !== null) values[OCCUPANT_LOAD_KEY] = o.load ?? 60;
  return apply(set, emptyModel("openings-mechanical-rule"), [
    level,
    wall("W-1", 0),
    { ...door("D-1", "W-1", values, 900), side: 1 },
    saveSet("HW-1", lock),
    ...(o.assign === false ? [] : [setValues(["D-1"], { "openings.hardware_set": "HW-1" })]),
    saveExitTable(),
  ]);
}

const onDoor = (m: ModelState) => runPackLint(m, set).filter((f) => f.rule.startsWith("openings.") && f.elementIds.includes("D-1"));
const rules = (m: ModelState) => onDoor(m).map((f) => f.rule).sort();

// toStrictEqual throughout: toEqual ignores an undefined array item, so an id that doesn't exist yet would pass.
// Batch 13 (P5 F1): case (a), a key, a tool or special knowledge, is egress_lock_key now, split from egress_lock_operation
// (case b), and both findings name the set's record beside the door.
describe("egress_lock_operation and egress_lock_key", () => {
  it("a lock that needs a key, a tool or special knowledge on the egress side (case a)", () => {
    const out = onDoor(exitDoor({ mechanicalLock: "key_tool_or_knowledge" }));
    expect(out.map((f) => [f.rule, f.severity, f.elementIds])).toStrictEqual([[R.egressLockKey, "error", ["D-1", recordIdOf("openings.hardware_set", "HW-1")].sort()]]);
    expect(out[0]!.message).toBe("D-1: once locked, can't be exited without a key, a tool or special knowledge, with or without power (hardware set HW-1).");
  });

  it("a lock that takes more than one operation to get out, such as a bolt and a latch that aren't interconnected (case b)", () => {
    const out = onDoor(exitDoor({ mechanicalLock: "several_operations" }));
    expect(out.map((f) => f.rule)).toStrictEqual([R.egressLockOperation]);
    expect(out[0]!.message).toBe("D-1: once locked, takes more than one operation to exit, with or without power (hardware set HW-1).");
  });

  it.each([["one_operation"], ["none"], [undefined]])("a %s lock passes", (mechanicalLock) => {
    expect(rules(exitDoor({ mechanicalLock }))).toStrictEqual([]);
  });

  it("a door that isn't an exit door (no occupant load) isn't checked", () => {
    expect(rules(exitDoor({ mechanicalLock: "key_tool_or_knowledge" }, { load: null }))).toStrictEqual([]);
  });

  it("a door with no readable set is hardware_set_missing's claim, not this rule's", () => {
    expect(rules(exitDoor({ mechanicalLock: "key_tool_or_knowledge" }, { assign: false }))).toStrictEqual([R.hardwareSetMissing]);
  });

  it("beside an electrified lock that also holds the egress side, each rule makes its own claim", () => {
    const both = exitDoor({ electrifiedLock: "fail_secure", egressSide: "held_when_locked", mechanicalLock: "several_operations" });
    expect(rules(both)).toStrictEqual([R.egressBlocked, R.egressLockOperation].sort());
  });

  it("leaves the electrified four-state check as it was: a free egress side with a one-operation lock raises nothing", () => {
    expect(rules(exitDoor({ electrifiedLock: "fail_secure", egressSide: "free", mechanicalLock: "one_operation" }))).toStrictEqual([]);
    // Batch 10: the fail-safe case is now its own warning rule; the fail-secure case is still egress_blocked.
    expect(rules(exitDoor({ electrifiedLock: "fail_safe", egressSide: "held_when_locked", mechanicalLock: "one_operation" }))).toStrictEqual([R.egressHeldFailSafe]);
    expect(rules(exitDoor({ electrifiedLock: "fail_secure", egressSide: "held_when_locked", mechanicalLock: "one_operation" }))).toStrictEqual([R.egressBlocked]);
  });

  it("a long door mark and set id still leave the outcome in the message", () => {
    const longId = "Synthetic mechanical set for a test 0001";
    expect(longId).toHaveLength(40);
    const named = apply(set, exitDoor(), [saveSet(longId, { mechanicalLock: "key_tool_or_knowledge" }), setValues(["D-1"], { "openings.hardware_set": longId })]);
    const m = withElement(named, { ...named.elements["D-1"]!, mark: "Door 12-034A" } as BimElement);
    const msg = onDoor(m).find((f) => f.rule === R.egressLockKey)!.message;
    expect(msg.length).toBeLessThanOrEqual(160);
    expect(msg).toMatch(/^Door 12-034A: once locked, can't be exited without a key, a tool or special knowledge, with or without power /);
  });

  it("per edit: putting a key-needed lock on the set raises the finding", () => {
    const before = exitDoor({ mechanicalLock: "one_operation" });
    const block = withPackSet(set, () =>
      withUpgradePolicy(() => true, () => {
        const engine = new LintEngine();
        engine.build(before);
        const res = executeCommand(before, commandSchema.parse(saveSet("HW-1", { mechanicalLock: "key_tool_or_knowledge" }, "HW-1")));
        if (!res.ok) throw new Error(res.error.message);
        const after = { ...res.model, revision: (before.revision + 1) as Revision };
        return lintEdit(engine, { before, after, changedIds: [...res.changedIds, ...res.removedIds].map(String), options: { config: DEFAULT_LINT_CONFIG }, budgetMs: Number.POSITIVE_INFINITY });
      }),
    );
    expect(block.status).toBe("ok");
    expect(block.new.map((f) => f.rule)).toStrictEqual([R.egressLockKey]);
  });
});
