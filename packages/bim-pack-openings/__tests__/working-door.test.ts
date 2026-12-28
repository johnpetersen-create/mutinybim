/** @jest-environment node */
// 0.10.1: OP-6's hardware set says a deadbolt draws with the latch. The Showcase's sheet G-455 has a door with that
// hardware whose parts really move. Here the record and the moving door have to say the same thing. Made-up hardware.
import { runPackLint } from "@permitzip/bim-pack";
import type { ModelState } from "@permitzip/bim-kernel";
import { doorAnswers, DOOR_HAND, DOOR_HARDWARE_LIST } from "@permitzip/bim-first-party/seed";
import { HARDWARE_SET_SCHEMA, openingsShowcaseCommands, RULE_IDS } from "../src";
import { apply, emptyModel, level, openingsSet } from "./helpers/model";

const set = openingsSet();
const base = apply(set, emptyModel("working-door"), [level]);
const commands = openingsShowcaseCommands({ levelId: "L1", elements: base.elements });
const saved = commands.map((c) => c.entry as Record<string, unknown> | undefined).find((entry) => entry?.id === "op-hw-working");
const showcase = (change: Record<string, unknown> = {}): ModelState => apply(set, base, commands.map((c) => (c.entry === saved ? { ...c, entry: { ...saved, ...change } } : c)));
const found = (m: ModelState) => runPackLint(m, set).filter((f) => f.rule.startsWith("openings.") && f.elementIds.includes("op-door-6")).map((f) => f.rule);

describe("OP-6 has the working door's hardware", () => {
  it("lists what is on the door: a closer, a latch, and one deadbolt", () => {
    const record = HARDWARE_SET_SCHEMA.parse(saved);
    const items = DOOR_HARDWARE_LIST.map(({ item }) => item);
    expect(record).toMatchObject({ closingDevice: "closer", latching: "positive_latch", holdOpen: "none", pairHardware: "none" });
    expect(items).toEqual(expect.arrayContaining(["Surface closer, parallel arm", "Mortise lock"]));
    expect(record.egressRestraints?.map(({ label }) => label)).toEqual(["deadbolt"]);
  });

  it("says one operation, and one turn of the working door's inside lever does draw both", () => {
    const record = HARDWARE_SET_SCHEMA.parse(saved);
    const inside = doorAnswers().find(({ control, bolted }) => control === "Inside lever" && bolted);
    expect(inside).toMatchObject({ latchMm: expect.closeTo(0, 6), boltMm: expect.closeTo(0, 6), leafDeg: 90 });
    expect(record).toMatchObject({ mechanicalLock: "one_operation", egressRestraints: [{ release: "with_latch" }] });
  });

  it("has the working door's hand, and the add-on finds a set or a door of the other hand", () => {
    expect(HARDWARE_SET_SCHEMA.parse(saved).handed).toBe(DOOR_HAND.code);
    expect(showcase().elements["op-door-6"]).toMatchObject({ values: { "architecture.door_handing": DOOR_HAND.code, "architecture.door_operation": "SINGLE_SWING_LEFT", "host.side": -1 } });
    expect(found(showcase())).not.toContain(RULE_IDS.handingMismatch);
    for (const handed of ["LH", "RH", "RHR"]) expect(found(showcase({ handed }))).toEqual([RULE_IDS.handingMismatch]);
  });

  it("raises nothing, and raises the one-motion finding if its deadbolt is written as released separately", () => {
    expect(found(showcase())).toEqual([]);
    expect(found(showcase({ egressRestraints: [{ label: "deadbolt", release: "separate" }] }))).toEqual([RULE_IDS.egressSingleMotion]);
  });
});
