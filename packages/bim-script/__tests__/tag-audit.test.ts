/** @jest-environment node */
import { asRevision, DEFAULT_SETTINGS, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import { serverProtocol } from "@permitzip/bim-sync";
import { building, defineScript, documents, runScript, sliceModel, units } from "../src";

const emptyModel = (id: string): ModelState => ({
  modelId: id, revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS,
});

it("refuses malformed references, missing sources, unknown categories, and bad limits", async () => {
  const empty = emptyModel("tag-audit-options");
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const schedule = "Doors";
      expect(() => documents.tagAudit(ctx, {})).toThrow(/needs schedule or category/);
      expect(() => documents.tagAudit(ctx, { schedule, category: "doors" })).toThrow(/not both/);
      expect(() => documents.tagAudit(ctx, { schedule: [schedule, " "] })).toThrow(/needs schedule/);
      expect(() => documents.tagAudit(ctx, { category: "" })).toThrow(/category must/);
      expect(() => documents.tagAudit(ctx, { category: ["doors", " "] })).toThrow(/category must/);
      expect(() => documents.tagAudit(ctx, { category: [] })).toThrow(/category must/);
      expect(() => documents.tagAudit(ctx, { category: "not_a_real_category_xyz" })).toThrow(/Unknown category/);
      expect(() => documents.tagAudit(ctx, { schedule, sheets: [""] })).toThrow(/sheets must/);
      expect(() => documents.tagAudit(ctx, { schedule, maxRows: NaN })).toThrow(/maxRows must/);
      expect(() => documents.tagAudit(ctx, { category: "doors", extra: 1 } as never)).toThrow(/extra/);
      ctx.report("checked", true);
    },
  });
  const result = await runScript(script, { slice: sliceModel(empty, script.manifest.reads), values: {}, scriptHash: "sha256:tag-audit" });
  if (result.kind === "edits") expect(result.batches).toHaveLength(0);
  expect(result.report).toEqual([{ label: "checked", value: true }]);
});

it("audits marks and tags by category directly (no schedule needed), multi-category, with schedules, sheets filter, and maxRows", async () => {
  const empty = emptyModel("tag-audit-category");
  const pt = (x: number, y: number) => ({ x: units.ft(x), y: units.ft(y) });
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: units.ft(0) });
      const wall = building.walls(ctx, { level, points: [pt(0, 0), pt(50, 0)], thickness: units.in(6), height: units.ft(9) });
      const d1 = building.door(ctx, { wall: wall.element(1), along: units.ft(6), width: units.in(36), mark: "D-1" });
      const d2 = building.door(ctx, { wall: wall.element(1), along: units.ft(14), width: units.in(36), mark: "D-2" });
      building.door(ctx, { wall: wall.element(1), along: units.ft(22), width: units.in(36), mark: "D-2" });
      const d9 = building.door(ctx, { wall: wall.element(1), along: units.ft(30), width: units.in(36), mark: "D-9" });
      const w1 = building.window(ctx, { wall: wall.element(1), along: units.ft(40), width: units.in(36), height: units.in(48), sill: units.in(36), mark: "D-2" });

      const plan = documents.planView(ctx, { level, name: "Plan", scale: 48, crop: { from: pt(-2, -6), to: pt(52, 8) }, categoryOverrides: { opening_tags: { visible: false } } });
      documents.tag(ctx, { view: plan, element: d1, template: "mark", at: pt(6, 4), leader: true });
      documents.tag(ctx, { view: plan, element: d2, template: "mark", at: pt(14, 4), leader: true });
      documents.tag(ctx, { view: plan, element: d9, template: "mark", at: pt(30, 4), leader: true });
      documents.tag(ctx, { view: plan, element: w1, template: "mark", at: pt(40, 4), leader: true });
      const sheetPlan = documents.sheet(ctx, { number: "A-101", name: "PLAN", discipline: "architecture" });
      documents.place(ctx, sheetPlan, plan, { x: units.mm(200), y: units.mm(150) });
      const sheetOther = documents.sheet(ctx, { number: "A-102", name: "OTHER", discipline: "architecture" });

      // 1. Direct category audit WITHOUT any door schedule view:
      const directDoors = documents.tagAudit(ctx, { category: "doors" });
      expect(directDoors.schedules).toEqual([{ scheduleId: "arch.door", name: "Doors", placedOn: [], rows: 4, instanceRows: true }]);
      expect(directDoors.counts).toEqual({ rows: 4, tagged: 3, scheduledNotTagged: 1, markedByPlanOnly: 0, taggedNotScheduled: 0, duplicateMarks: 1, noMark: 0 });
      expect(directDoors.duplicateMarks.map((d) => [d.mark, d.elementIds.length])).toEqual([["D-2", 2]]);

      // 2. Multi-category audit (doors + windows): window marked D-2 is not a duplicate of the doors.
      const multi = documents.tagAudit(ctx, { category: ["doors", "windows"], maxRows: 2 });
      expect(multi.schedules.map((s) => s.scheduleId)).toEqual(["arch.door", "arch.window"]);
      expect(multi.counts).toEqual({ rows: 5, tagged: 4, scheduledNotTagged: 1, markedByPlanOnly: 0, taggedNotScheduled: 0, duplicateMarks: 1, noMark: 0 });
      expect(multi.rows).toHaveLength(2);
      expect(multi.rowsTruncated).toBe(true);

      // 3. Sheets filter: A-102 has no plan, so none of the doors are tagged there.
      const filteredSheets = documents.tagAudit(ctx, { category: "arch.door", sheets: [sheetOther] });
      expect(filteredSheets.counts).toMatchObject({ rows: 4, tagged: 0, scheduledNotTagged: 4 });

      // 4. Add a placed Door Schedule that filters out D-9: category: "doors" now finds it and reports D-9 as taggedNotScheduled.
      const sched = documents.schedule(ctx, {
        name: "Door Schedule", classes: ["arch.door"], columns: ["mark"],
        filters: [{ path: "mark", op: "not_equals", value: "D-9" }], sort: ["mark"],
      });
      documents.place(ctx, sheetOther, sched, { x: units.mm(200), y: units.mm(150) });
      const withSchedule = documents.tagAudit(ctx, { category: "doors" });
      expect(withSchedule.schedules).toEqual([{ scheduleId: sched, name: "Door Schedule", placedOn: ["A-102"], rows: 3, instanceRows: true }]);
      expect(withSchedule.counts).toEqual({ rows: 3, tagged: 2, scheduledNotTagged: 1, markedByPlanOnly: 0, taggedNotScheduled: 1, duplicateMarks: 1, noMark: 0 });
      expect(withSchedule.taggedNotScheduled.map((t) => t.mark)).toEqual(["D-9"]);

      // 5. Backward compatibility for schedule option:
      const bySchedule = documents.tagAudit(ctx, { schedule: "Door Schedule", sheets: [sheetPlan] });
      expect(bySchedule.counts).toEqual(withSchedule.counts);
      ctx.report("ok", true);
    },
  });
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  const result = await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:tag-audit-cat" }));
  expect(result.report).toEqual([{ label: "ok", value: true }]);
});
