/**
 * @jest-environment node
 *
 * Showcase schedules that filter by a list of values (#1296): P-111 picks two
 * stacks by number with one `in`; the footing schedule (S-101) and the air
 * device schedule (M-101) leave the study groups out with one `not_in`, and
 * list just what a `not_equals` for each group would.
 */
import { commandSchema, type ModelState, type ScheduleDefinitionV2, type ScheduleFilter } from "@permitzip/bim-kernel";
import { openScheduleWithFallback } from "@permitzip/bim-kernel/schedules";
import { createShowcaseDemoModel } from "../src/seed";
import { WET_AREAS } from "../src/seed/showcase-wet-areas";
import { SHOWCASE_STUDY_GROUPS } from "../src/seed/showcase-takeoff";
import { TIMED_VEHICLE_PAIR_GROUP } from "../src/seed/showcase-timed-vehicle-pair";

describe("Showcase schedules that filter by a list of values", () => {
  let m: ModelState;
  beforeAll(() => {
    m = createShowcaseDemoModel();
  });

  const definitionOf = (viewId: string): ScheduleDefinitionV2 => {
    const view = m.elements[viewId];
    if (view?.kind !== "view" || !view.props?.scheduleV2) throw new Error(`no schedule ${viewId}`);
    return view.props.scheduleV2;
  };
  const rowsOf = (viewId: string, def: ScheduleDefinitionV2) => openScheduleWithFallback(m, def, { viewId, revision: m.revision }).rows();

  it("P-111 lists stacks 1 and 3, whose vents join stack 2's, and not stack 2", () => {
    const def = definitionOf("sched-p109-header-stacks");
    expect(def.filters).toContainEqual({ path: "stack.number", op: "in", value: ["1", "3"] });
    const set = rowsOf("sched-p109-header-stacks", def);
    const number = set.values.get("number");
    expect(number?.type === "text" ? [...number.values] : null).toEqual(["1", "3"]);
    expect(set.totals?.get("dfu")?.value).toBe(16);
  });

  it.each(["view-sched-walls", "view-sched-campus-takeoff", "view-quantity-handoff"])("%s keeps every isolated study out across bounded lists", (viewId) => {
    const groups = new Set(SHOWCASE_STUDY_GROUPS);
    const def = definitionOf(viewId);
    expect(commandSchema.safeParse({ type: "create_view", viewId, name: "Study exclusions", viewType: "schedule", props: { scheduleV2: def } }).success).toBe(true);
    const batches = def.filters.flatMap((f) => f.path === "group_id" && f.op === "not_in" ? [f.value] : []);
    expect(batches.length).toBeGreaterThan(1);
    for (const values of batches) expect(values.length).toBeLessThanOrEqual(100);
    expect(batches.flat()).toHaveLength(groups.size);
    expect(new Set(batches.flat())).toEqual(groups);
    expect(batches.flat()).toContain(TIMED_VEHICLE_PAIR_GROUP);
    expect(batches.flat()).toContain(WET_AREAS.groupId);
    const rows = rowsOf(viewId, def);
    expect(rows.rowCount).toBeGreaterThan(0);
    const ids = rows.elementIds.flat();
    expect(ids).not.toContain("showcase-clock-a");
    expect(ids).not.toContain("showcase-clock-b");
    const members = rows.rowElementIds?.flat() ?? ids;
    expect(members.filter((id) => id.startsWith("a1183-"))).toEqual([]);
  });

  it.each(["view-sched-air"])("%s leaves the same rows out as one not_equals per group", (viewId) => {
    const def = definitionOf(viewId);
    expect(def.filters.filter((f) => f.op === "not_in")).toHaveLength(1);
    const oneByOne = def.filters.flatMap((f): ScheduleFilter[] => (f.op === "not_in" ? f.value.map((value) => ({ path: f.path, op: "not_equals" as const, value })) : [f]));
    expect(oneByOne.length).toBeGreaterThan(def.filters.length);
    const now = rowsOf(viewId, def);
    expect(now.rowCount).toBeGreaterThan(0);
    expect(now.rowElementIds ?? now.elementIds).toEqual((({ rowElementIds, elementIds }) => rowElementIds ?? elementIds)(rowsOf(viewId, { ...def, filters: oneByOne })));
  });
});
