/**
 * @jest-environment node
 *
 * The door handover review (#2324, later step 2): the door schedule's RATING
 * cell, the door's ratings, the host wall's and its type's, and the recorded
 * building code, read together through the rating registry. It notes what to
 * look at and never works out a required rating.
 *
 * Fails before the change: there was no read joining the three sources.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { ModelState } from "@permitzip/bim-kernel";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { DOOR_HANDOVER_NOT_CHECKED, doorHandoverReview, doorHandoverSheetSpec, type DoorHandoverRead } from "../src/door-handover";
import { ARCHITECTURE_FIELD_PROVIDER } from "../src/fields";

beforeAll(() => installFirstPartyAddOns());

const IBC = {
  type: "record_determination", determinationId: "det-ibc", subject: { kind: "model" }, key: "code_of_record.building",
  value: "IBC 2021", edition: "2021", reasoning: "Test record.", decidedBy: "Test", confidence: "high",
} as const;

function partition(code = true) {
  const m = twoLevels();
  m.ok({ type: "create_element_type", typeId: "wt-1h", name: "Partition 1 h STC 50", forKinds: ["wall"], values: { "arch.fire_resistance": 1, "architecture.acoustic_rating": "STC 50" } });
  m.ok({ type: "create_element_type", typeId: "dt-45", name: "HM door 45 min STC 50", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 50" } });
  m.ok({ type: "create_element_type", typeId: "dt-60", name: "HM door 60 min STC 50", forKinds: ["opening"], values: { "arch.fire_rating": "60 min", "architecture.acoustic_rating": "STC 50" } });
  m.ok({ type: "create_element", elementId: "w", kind: "wall", levelId: "L1", typeId: "wt-1h", placement: { kind: "line", start: { x: 0, y: 0 }, end: { x: 12000, y: 0 } } });
  if (code) m.ok(IBC);
  return m;
}
const door = (m: ReturnType<typeof partition>, id: string, s: number, extra: Record<string, unknown>) =>
  m.ok({ type: "create_hosted", elementId: id, kind: "opening", openingType: "door", hostId: "w", s, side: 1, size: { widthMm: 900 }, mark: id.toUpperCase(), ...extra });

function read(model: ModelState, id: string): DoorHandoverRead {
  const r = doorHandoverReview(model, id);
  if ("refused" in r) throw new Error(r.refused);
  return r;
}

describe("door handover review", () => {
  it("reads the schedule cell, the door, the wall, its type and the code together for a 45-minute door in a 1-hour wall", () => {
    const m = partition();
    door(m, "d1", 1500, { typeId: "dt-45" });
    const r = read(m.head, "d1");
    expect(r.code).toEqual({ code: "IBC 2021", edition: "2021" });
    expect(r.scheduleRating).toBe("45-minute");
    // The same text the door schedule's RATING column prints.
    const field = ARCHITECTURE_FIELD_PROVIDER.fields?.find((f) => f.path === "fire_rating");
    expect(field?.read?.(m.head.elements["d1"]!, { elements: m.head.elements } as never)).toBe(r.scheduleRating);
    expect(r.ratings.find((x) => x.kind === "fire_resistance")?.text).toBe("45-minute");
    expect(r.wall).toMatchObject({ id: "w", typeId: "wt-1h", typeName: "Partition 1 h STC 50" });
    expect(r.wall!.typeRatings!.find((x) => x.kind === "fire_resistance")?.text).toBe("1-hour");
    expect(r.notes).toEqual(['Door D1 is 45-minute in a 1-hour wall "Partition 1 h STC 50": check the door rating IBC 2021 gives for that wall.']);
    expect(r.notChecked).toEqual(DOOR_HANDOVER_NOT_CHECKED);
  });

  it("has nothing to note for a door that matches its wall in every rating", () => {
    const m = partition();
    door(m, "d2", 4000, { typeId: "dt-60" });
    expect(read(m.head, "d2").notes).toEqual([]);
  });

  it("notes an unreadable schedule cell, a missing fire rating and a missing sound class", () => {
    const m = partition();
    door(m, "d3", 7000, { values: { "arch.fire_rating": "90" } });
    const r = read(m.head, "d3");
    expect(r.scheduleRating).toBe("90 (not read)");
    expect(r.notes).toEqual([
      'The door schedule prints "90" for D3, which does not read as a fire rating.',
      'Door D3 has no fire rating in a 1-hour wall "Partition 1 h STC 50".',
      "Sound transmission class: door D3 not rated, wall STC 50.",
    ]);
  });

  it("notes a wall that sets its own fire resistance against its type, and a missing code record", () => {
    const m = partition(false);
    m.ok({ type: "set_element_values", elementIds: ["w"], values: { "arch.fire_resistance": 2 } });
    door(m, "d4", 1500, { typeId: "dt-60" });
    const r = read(m.head, "d4");
    expect(r.code).toBeNull();
    expect(r.notes).toEqual([
      "No single building code is recorded for the model (code_of_record.building), so there is no edition to read the door rating against.",
      "Wall w sets its own fire resistance (2-hour); its type says 1-hour.",
      'Door D4 is 1-hour in a 2-hour wall "Partition 1 h STC 50": check the door rating the code gives for that wall.',
    ]);
  });

  it("refuses a window, a missing id and a door whose type is outside the read", () => {
    const m = partition();
    m.ok({ type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "w", s: 9000, side: 1, size: { widthMm: 900 } });
    door(m, "d5", 1500, { typeId: "dt-45" });
    expect(doorHandoverReview(m.head, "win")).toEqual({ refused: '"win" is a window, not a door.' });
    expect(doorHandoverReview(m.head, "nope")).toEqual({ refused: 'No door "nope" in the model.' });
    const { ["dt-45"]: _gone, ...partial } = m.head.elements;
    expect(doorHandoverReview({ elements: partial }, "d5")).toEqual({ refused: 'Door D5\'s type "dt-45" is not in the read, so its ratings can\'t be read.' });
  });

  it("prints the same rows as a live block that redraws when the code record changes", () => {
    const m = partition();
    door(m, "d1", 1500, { typeId: "dt-45" });
    const spec = doorHandoverSheetSpec(m.head, { subjectId: "d1" as never });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.title).toBe("Door D1 handover: 1 thing to look at");
    expect(spec.reads).toEqual(["d1", "dt-45", "w", "wt-1h"]);
    const rows = spec.sections!.flatMap((s) => s.rows.map((r) => r.join(" | ")));
    expect(rows).toContain("Door schedule RATING | 45-minute");
    expect(rows).toContain("Building code of record | IBC 2021");
    expect(rows).toContain("Fire resistance | 45-minute | 1-hour | 1-hour");
    expect(rows).toContain("Sound transmission class | STC 50 | STC 50 | STC 50");
    expect(doorHandoverSheetSpec(m.head, { subjectId: "d1" as never, options: { typeId: "x" } })).toEqual({ refused: "The door handover block takes no options; typeId is not one." });
  });
});
