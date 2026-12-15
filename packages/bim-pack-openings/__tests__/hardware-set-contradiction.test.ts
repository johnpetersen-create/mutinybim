/**
 * @jest-environment node
 *
 * Mike's idea #324: a hardware set that contradicts itself is refused when it is saved. Panic (or fire exit) hardware
 * opens the egress side with one push, so a made-up set that pairs it with a lock needing a key on that side never
 * reaches a door. Before this, the save went through and only the egress rule flagged the door that named it.
 */
import { runPackLint, withPackSet } from "@permitzip/bim-pack";
import { catalogEntryOf, type BimElement } from "@permitzip/bim-kernel";
import { HARDWARE_SET_KEY, HARDWARE_SET_SAVE_SCHEMA, HARDWARE_SET_SCHEMA, RULE_IDS, hardwareSetContradiction } from "../src";
import { apply, door, emptyModel, level, openingsSet, recordIdOf, refusal, saveSet, setValues, wall, withElement } from "./helpers/model";

const set = openingsSet();
const base = apply(set, emptyModel("openings-hw-contradiction"), [level, wall("W-1", 0), door("D-1", "W-1", { "openings.egress_door": "YES", "openings.occupant_load": 40 })]);

describe("a hardware set that contradicts itself", () => {
  it.each(["panic_hardware", "fire_exit_hardware"])("%s with a key-needed lock is refused when saved, in words", (latching) => {
    const msg = refusal(set, base, saveSet("HW-X", { latching, mechanicalLock: "key_tool_or_knowledge" }));
    expect(msg).toMatch(/opens the egress side with one push/);
    expect(msg).toMatch(/needs a key, a tool or special knowledge/);
    expect(msg).toMatch(/set mechanicalLock to none or one_operation/);
    withPackSet(set, () => expect(catalogEntryOf(base.elements, "openings.hardware_set", "HW-X")).toBeNull());
  });

  it("editing a saved panic set to need a key is refused too", () => {
    const saved = apply(set, base, [saveSet("HW-P", { latching: "panic_hardware" })]);
    expect(refusal(set, saved, saveSet("HW-P", { latching: "panic_hardware", mechanicalLock: "key_tool_or_knowledge" }, "HW-P"))).toMatch(/one push/);
  });

  it("controls: panic hardware with no lock or a one-operation lock, and a plain latch with a key lock, still save", () => {
    for (const f of [{ latching: "panic_hardware" }, { latching: "panic_hardware", mechanicalLock: "one_operation" }, { latching: "fire_exit_hardware", mechanicalLock: "none" }, { latching: "positive_latch", mechanicalLock: "key_tool_or_knowledge" }]) {
      expect([f, refusal(set, base, saveSet("HW-OK", f))]).toEqual([f, null]);
    }
  });

  it("a set stored before the check still reads, and the egress rule still flags the door that names it", () => {
    const entry = (saveSet("HW-OLD", { latching: "panic_hardware", mechanicalLock: "key_tool_or_knowledge" }).entry ?? {}) as Record<string, unknown>;
    expect(HARDWARE_SET_SCHEMA.safeParse(entry).success).toBe(true);
    expect(HARDWARE_SET_SAVE_SCHEMA.safeParse(entry).success).toBe(false);
    // Stored as a model saved before this release would hold it: a panic set saved, then its lock written by hand.
    const saved = apply(set, base, [saveSet("HW-OLD", { latching: "panic_hardware" }), setValues(["D-1"], { [HARDWARE_SET_KEY]: "HW-OLD" })]);
    const id = recordIdOf("openings.hardware_set", "HW-OLD");
    const record = saved.elements[id] as BimElement & { entry: object };
    const named = withElement(saved, { ...record, entry } as BimElement);
    const rules = runPackLint(named, set).map((f) => f.rule);
    expect(rules).toContain(RULE_IDS.egressLockKey);
    expect(rules).not.toContain(RULE_IDS.hardwareSetMissing);
  });

  it("names the contradiction, or null", () => {
    expect(hardwareSetContradiction({ latching: "panic_hardware", mechanicalLock: "key_tool_or_knowledge" })).toMatch(/^panic hardware/);
    expect(hardwareSetContradiction({ latching: "fire_exit_hardware", mechanicalLock: "key_tool_or_knowledge" })).toMatch(/^fire exit hardware/);
    expect(hardwareSetContradiction({ latching: "panic_hardware" })).toBeNull();
  });
});
