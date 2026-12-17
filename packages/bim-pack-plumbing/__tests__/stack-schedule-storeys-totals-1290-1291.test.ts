/**
 * @jest-environment node
 *
 * Stack schedules on a construction set:
 * - #1290: `stack.floors` and `stack.level_range` count building stories only. A datum level a stack
 *   passes ("U.S. 2ND FLOOR BEAM") is not a floor, by the rule #1260 cuts risers with.
 * - #1291: a stack's DFU is carried by each of its pieces, so a combined (itemize: false) row and a
 *   grand total fold it once per stack, never once per piece; a total on a value whose field says it
 *   doesn't add (a stack's size) is refused, as the schedule builder refuses it.
 */
import { asElementId, evaluateScheduleV2, type RiserSegment, type ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { openScheduleWithFallback, ScheduleDefinitionError } from "@permitzip/bim-kernel/schedules";
import { resolveStackField, stackOwnerOf, stacksOf } from "../src";
import { STACK_RISER_TOTALS, STACK_SAN, stackRisers } from "../../bim-kernel/__tests__/fixtures/stack-risers";

const FT = 304.8;
const IN = 25.4;

function riserSeg(id: string, riserId: string, levelName: string): RiserSegment {
  return {
    id: asElementId(id),
    version: 1,
    authoredRev: {},
    kind: "riser_segment",
    partition: { level: levelName, zone: "main", discipline: "plumbing" },
    riserId,
    service: "condensate",
    position: { x: 60 * FT, y: 60 * FT },
    profile: { shape: "round", diameter: 1 * IN },
  };
}

/** The three-storey restroom stack, with a beam datum level between Levels 1 and 2 (added after routing, as a later import would). */
function withDatum() {
  const b = stackRisers();
  b.ok({ type: "create_level", levelId: "lvl-beam", name: "U.S. 2ND FLOOR BEAM", elevationMm: 5 * FT });
  return b;
}

function stackSchedule(total: "dfu" | "size"): ScheduleDefinitionV2 {
  return {
    name: "STACK SCHEDULE",
    source: { kind: "classes", classes: ["mep.pipe"], includeSubclasses: true },
    columns: [
      { id: "system", kind: "field", path: "system", heading: "SYSTEM" },
      { id: "range", kind: "field", path: "stack.level_range", heading: "LEVELS" },
      { id: "floors", kind: "field", path: "stack.floors", heading: "FLOORS" },
      { id: "size", kind: "field", path: "stack.size", heading: "SIZE", ...(total === "size" ? { total: true } : {}) },
      { id: "dfu", kind: "field", path: "stack.dfu", heading: "DFU", ...(total === "dfu" ? { total: true } : {}) },
    ],
    filters: [
      { path: "system", op: "equals", value: STACK_SAN.name },
      { path: "stack.level_range", op: "present" },
    ],
    sort: [],
    groups: [],
    grandTotals: true,
    itemize: false,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NONE" },
  };
}

describe("stack floors are building stories (#1290)", () => {
  it("a beam datum the stack passes is not a floor: 3 floors, Level 1 – Level 3", () => {
    const b = withDatum();
    const san = stacksOf(b.head.elements).stacks.find((s) => s.systemId === STACK_SAN.id);
    expect(san).toBeDefined();
    expect(san!.floors.map((f) => f.levelName)).toEqual(["Level 1", "Level 2", "Level 3"]);
    expect(resolveStackField(b.head.elements, san!.key, "stack.floors")).toEqual({ value: 3, text: "3" });
    expect(resolveStackField(b.head.elements, san!.key, "stack.level_range")?.value).toBe("Level 1 – Level 3");
    // The base still reads the whole stack's fixture units.
    expect(resolveStackField(b.head.elements, san!.key, "stack.dfu")?.value).toBe(STACK_RISER_TOTALS.dfuBase);
  });

  it("a plumbing riser with a segment on a datum level counts the stories it serves", () => {
    const b = withDatum();
    const elements = { ...b.head.elements };
    for (const seg of [riserSeg("cd-1", "CD-1", "Level 1"), riserSeg("cd-2", "CD-1", "U.S. 2ND FLOOR BEAM"), riserSeg("cd-3", "CD-1", "Level 2")]) elements[seg.id] = seg;
    expect(resolveStackField(elements, "cd-2", "stack.floors")?.value).toBe(2);
    expect(resolveStackField(elements, "cd-2", "stack.level_range")?.value).toBe("Level 1 – Level 2");
  });

  it("control: with no datum the stack still reads 3 floors", () => {
    const b = stackRisers();
    const san = stacksOf(b.head.elements).stacks.find((s) => s.systemId === STACK_SAN.id);
    expect(resolveStackField(b.head.elements, san!.key, "stack.floors")?.value).toBe(3);
  });
});

describe("a stack's DFU folds once per stack (#1291)", () => {
  it("a combined row and the grand total read the stack's 30 DFU, not 30 per piece", () => {
    const b = stackRisers();
    const model = b.head;
    const def = stackSchedule("dfu");
    const set = openScheduleWithFallback(model, def, { viewId: "sched-stacks", revision: model.revision }).rows();
    // The stack is several pieces: each carries the stack's 30 DFU.
    const ids = set.rowElementIds?.[0] ?? [];
    expect(ids.length).toBeGreaterThan(2);
    expect(new Set(ids.map((id) => stackOwnerOf(model.elements, id))).size).toBe(1);
    const printed = evaluateScheduleV2(set, def, "imperial");
    // One stack row, then the grand total: 30 DFU each, never 30 × the pieces it was drawn in.
    expect(printed.rows).toEqual([
      ["Sanitary", "Level 1 – Level 3", "3", "0'-4\"", "30.0 DFU", `${ids.length} ea`],
      ["GRAND TOTAL", "", "", "", "30.0 DFU", ""],
    ]);
    expect(set.totals?.get("dfu")?.value).toBe(STACK_RISER_TOTALS.dfuBase);
  });

  it("itemized pieces of one stack total the stack once", () => {
    const b = stackRisers();
    const def = { ...stackSchedule("dfu"), itemize: true };
    const set = openScheduleWithFallback(b.head, def, { viewId: "sched-stacks", revision: b.head.revision }).rows();
    expect(set.rowKeys.length).toBeGreaterThan(2);
    expect(set.totals?.get("dfu")?.value).toBe(STACK_RISER_TOTALS.dfuBase);
  });

  it("refuses a total on a stack's size: its field says sizes don't add", () => {
    const b = stackRisers();
    expect(() => openScheduleWithFallback(b.head, stackSchedule("size"), { viewId: "sched-stacks", revision: b.head.revision })).toThrow(ScheduleDefinitionError);
    try {
      openScheduleWithFallback(b.head, stackSchedule("size"), { viewId: "sched-stacks", revision: b.head.revision });
    } catch (err) {
      expect((err as ScheduleDefinitionError).problems).toEqual([expect.objectContaining({ code: "total_refused", columnId: "size" })]);
    }
  });
});
