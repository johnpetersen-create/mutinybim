/**
 * @jest-environment node
 *
 * A unit can be planned for a room before anyone draws it. When that room goes, the unit stays, still planned, and
 * stops naming it; when sub-rooms are merged back into their room, the unit is planned for that room, as its loads are.
 *
 * Fails on the previous code: every one of these left the unit planned for a room that doesn't exist.
 */
import { canonicalJson, executeCommand, validateModel, type PartInstance } from "../src";
import { bindModelPacks, PackSet, unbindModelPacks } from "../src/packs";
import { Log } from "./a13a-fixtures";
import { box, modelWith } from "./a13b-fixtures";
import { LINE } from "./a13b-split-fixtures";
import { TYPES } from "./fixtures/electrical-building";

const ID = "planned-room";
beforeAll(() => bindModelPacks(ID, PackSet.create([])));
afterAll(() => unbindModelPacks(ID));

/** Office 101, with a panel planned for it and one planned for no room. */
function office(): Log {
  const m = new Log(modelWith(box("W", 0, 0, 6000, 4000), ID));
  m.ok({ type: "place_space_in_walls", spaceId: "s-101", levelId: "L1", seed: { x: 2500, y: 2000 }, number: "101", name: "Office" });
  plan(m, "in-room", "s-101");
  m.ok({ type: "plan_part", partId: "anywhere", typeId: "type-panel208", mark: "P2", levelHint: "L1" });
  return m;
}

function plan(m: Log, partId: string, spaceHint: string): void {
  m.ok({ type: "plan_part", partId, typeId: "type-panel208", partType: TYPES.panel208, mark: "P1", levelHint: "L1", spaceHint, note: "By the door" });
}

function planned(m: Log, id: string): PartInstance["planned"] {
  const el = m.head.elements[id];
  if (el?.kind !== "part") throw new Error(`no part ${id}`);
  return el.planned;
}

const dangling = (m: Log) => validateModel(m.head).filter((i) => /planned for space/.test(i.message));

it("deleting the room keeps the unit, its level and its note, and says so; undo puts the room back on it", () => {
  const m = office();
  const before = canonicalJson(m.head.elements["in-room"]?.kind === "part" ? m.head.elements["in-room"].planned : null);
  const remove = { type: "delete_spaces", spaceIds: ["s-101"] } as const;
  expect(executeCommand(m.head, remove)).toMatchObject({ ok: true, summary: ["Deleted space 101 Office", "1 planned part no longer names a room"] });
  const cs = m.ok(remove);
  expect(planned(m, "in-room")).toEqual({ levelHint: "L1", note: "By the door" });
  expect(planned(m, "anywhere")).toEqual({ levelHint: "L1" });
  expect(dangling(m)).toEqual([]);
  m.ok({ type: "undo", revision: cs.revision });
  expect(canonicalJson(planned(m, "in-room"))).toBe(before);
});

it("merging sub-rooms back plans their units for the room", () => {
  const m = office();
  m.ok({ type: "split_space", spaceId: "s-101", line: LINE });
  plan(m, "in-west", "s-101-A");
  m.ok({ type: "merge_space_children", spaceId: "s-101" });
  expect(planned(m, "in-west")).toEqual({ levelHint: "L1", spaceHint: "s-101", note: "By the door" });
  expect(dangling(m)).toEqual([]);
});

it("delete_elements refuses while a unit is planned for the room, or lets the unit go on without it", () => {
  const m = office();
  const refusal = m.refused({ type: "delete_elements", ids: ["s-101"], policy: "refuse" });
  expect(refusal).toMatch(/1 planned part that names it \(P1\)/);
  expect(refusal).toContain("Use disconnect to keep the planned parts and clear their room assignment");
  for (const policy of ["disconnect", "cascade"] as const) {
    const each = office();
    each.ok({ type: "delete_elements", ids: ["s-101"], policy });
    expect(planned(each, "in-room")).toEqual({ levelHint: "L1", note: "By the door" });
    expect(dangling(each)).toEqual([]);
  }
  // Both at once: nothing is left to rewrite.
  m.ok({ type: "delete_elements", ids: ["s-101", "in-room"], policy: "refuse" });
  expect(m.head.elements["in-room"]).toBeUndefined();
});

it("counts each planned unit just once when deleting both the room and the unit type", () => {
  const m = office();
  const result = executeCommand(m.head, { type: "delete_elements", ids: ["s-101", "type-panel208"], policy: "refuse" });
  if (result.ok) throw new Error("the type still has units");
  expect(result.error.elementIds.filter((id) => id === "in-room")).toHaveLength(1);
  expect(result.error.message).not.toContain("1 planned part that names it");
  expect(planned(m, "in-room")?.spaceHint).toBe("s-101");
});
