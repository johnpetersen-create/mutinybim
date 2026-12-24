/** @jest-environment node */
import { ARCHITECTURE_PACK, DOOR_SCHEDULE } from "@permitzip/bim-pack-architecture";
import { evaluateScheduleV2, tagFieldValue } from "../src";
import { PackSet, withPackSet } from "../src/packs";
import { openScheduleWithFallback } from "../src/schedules/engine";
import { element, twoLevels } from "./a13a-fixtures";

it("keeps the assigned type in sync on the door tag and schedule through a swap and undo", () => {
  withPackSet(PackSet.create([ARCHITECTURE_PACK]), () => {
    const m = twoLevels("door-tag-type");
    for (const [typeId, name] of [["door.single", "Single"], ["door.glazed", "Glazed"]] as const) {
      m.ok({ type: "create_element_type", typeId, name, forKinds: ["opening"], size: { widthMm: 914, heightMm: 2134 } });
    }
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, typeId: "architecture.type.interior_partition" });
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 2000, side: 1, typeId: "door.single" });
    function check(expected: string) {
      const rows = openScheduleWithFallback(m.head, DOOR_SCHEDULE, { viewId: "doors", revision: m.head.revision }).rows();
      const column = DOOR_SCHEDULE.columns.findIndex(c => c.id === "type");
      const schedule = evaluateScheduleV2(rows, DOOR_SCHEDULE).rows[0]?.[column];
      expect(schedule).toBe(expected);
      expect(tagFieldValue(m.head, element(m.head, "d"), "type")).toBe(schedule);
    }
    check("Single");
    const swap = m.ok({ type: "set_element_type", elementIds: ["d"], typeId: "door.glazed" });
    check("Glazed");
    m.ok({ type: "undo", revision: swap.revision });
    check("Single");
  });
});

it("reads the door tag's type without walking every element of a fresh revision", () => {
  withPackSet(PackSet.create([ARCHITECTURE_PACK]), () => {
    const m = twoLevels("door-tag-type-scan");
    m.ok({ type: "create_element_type", typeId: "door.single", name: "Single", forKinds: ["opening"], size: { widthMm: 914, heightMm: 2134 } });
    m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 6000, y: 0 } }, typeId: "architecture.type.interior_partition" });
    m.ok({ type: "create_hosted", elementId: "d", kind: "opening", openingType: "door", hostId: "w", s: 2000, side: 1, typeId: "door.single" });
    // A new elements record, as a live preview makes, carries no class index; count walks over it.
    let walks = 0;
    const elements = new Proxy({ ...m.head.elements }, { ownKeys(target) { walks += 1; return Reflect.ownKeys(target); } });
    const preview = { ...m.head, elements };
    expect(tagFieldValue(preview, element(preview, "d"), "type")).toBe("Single");
    expect(walks).toBe(0);
  });
});
