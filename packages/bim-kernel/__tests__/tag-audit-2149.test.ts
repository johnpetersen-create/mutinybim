/**
 * @jest-environment node
 *
 * #2149 slice 1: the tag audit reads a schedule's rows against the tags that print on placed plans. A row tagged
 * only in an unplaced plan, or by a tag the plan hides, counts as not found on a placed plan. A tag on an element of
 * the schedule's kind that the schedule filters out is reported apart. Two rows with one mark are duplicates; a type
 * schedule, whose rows each stand for several elements, reports none.
 */
import { DEFAULT_SETTINGS, buildSheetSceneFor, commandSchema, executeCommand, exampleFloorDrain, tagAudit, withUpgradePolicy, type ModelState, type ScheduleDefinition, type ScheduleDefinitionV2, type ViewElement } from "../src";

const FT = 304.8;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  // Every peer reads every feature, so walls and doors can be drawn.
  const r = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse(command)));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

function fixture(firstRating = "30", scale = 96): ModelState {
  let m: ModelState = { modelId: "tag-audit-2149", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  const drain = exampleFloorDrain();
  const rated = { ...drain, instanceParams: [...drain.instanceParams, { name: "rating", label: "Rating", kind: "text" }] };
  const part = (id: string, x: number, mark: string | undefined, rating = "30") =>
    run(m, { type: "place_part", partId: id, typeId: "test.rated", ...(id === "d1" ? { partType: rated } : {}), levelId: "L1", discipline: "plumbing", position: { x: x * FT, y: 10 * FT }, ...(mark ? { mark } : {}), values: { rating } });
  m = part("d1", 10, "D1", firstRating);
  m = part("d2", 20, "D2");
  m = part("d3", 30, "D1");
  m = part("d4", 40, "D4", "STUDY");
  m = part("d5", 50, undefined);
  const def: ScheduleDefinition = { category: "plumbing_fixture", columns: [{ field: "mark" }, { field: "rating", heading: "RATING" }], filters: [{ field: "rating", op: "not_equals", value: "STUDY" }] };
  m = run(m, { type: "create_view", viewId: "v-sched", name: "Drains", viewType: "schedule", props: { schedule: def } });
  const crop = { min: { x: 0, y: 0 }, max: { x: 60 * FT, y: 20 * FT } };
  m = run(m, { type: "create_view", viewId: "v-plan", name: "Plan", viewType: "floor_plan", crop, props: { level: "Level 1", scale: 96 } });
  m = run(m, { type: "create_view", viewId: "v-plan-unplaced", name: "Working plan", viewType: "floor_plan", crop, props: { level: "Level 1", scale: 96 } });
  const tag = (itemId: string, viewId: string, elementId: string, x: number) =>
    run(m, { type: "add_drawing_item", itemId, ownerId: viewId, shape: "tag", points: [{ x: x * FT, y: 12 * FT }], tag: { elementId, template: "auto", leader: false } });
  m = tag("t-d1", "v-plan", "d1", 10);
  m = tag("t-d4", "v-plan", "d4", 40);
  m = tag("t-d2-hidden", "v-plan", "d2", 20);
  m = tag("t-d2-unplaced", "v-plan-unplaced", "d2", 20);
  // The plan hides D2's tag by id (what Hide in view stores).
  const plan = m.elements["v-plan"] as ViewElement;
  m = { ...m, elements: { ...m.elements, "v-plan": { ...plan, props: { ...plan.props, hiddenElementIds: ["t-d2-hidden"], categoryOverrides: { part_marks: { visible: false } } } } } };
  m = run(m, { type: "create_sheet", sheetId: "s-plan", number: "P-101", name: "Plan" });
  m = run(m, { type: "place_viewport", viewportId: "vp-plan", sheetId: "s-plan", viewId: "v-plan", scale, center: { x: 300, y: 200 } });
  m = run(m, { type: "create_sheet", sheetId: "s-sched", number: "P-601", name: "Schedules" });
  m = run(m, { type: "place_viewport", viewportId: "vp-sched", sheetId: "s-sched", viewId: "v-sched", center: { x: 300, y: 200 } });
  return m;
}

describe("tag audit across the set (#2149)", () => {
  const m = fixture();
  const r = tagAudit(m, { scheduleIds: ["v-sched"] });

  it("lists each row with the placed plans that tag it", () => {
    expect(r.schedules).toEqual([{ scheduleId: "v-sched", name: "Drains", placedOn: ["P-601"], rows: 4, instanceRows: true }]);
    const d1 = r.rows.find((row) => row.elementId === "d1");
    expect(d1).toEqual({ elementId: "d1", mark: "D1", scheduleId: "v-sched", placements: [{ sheetId: "s-plan", sheetNumber: "P-101", viewId: "v-plan", tagId: "t-d1" }] });
  });

  it("counts a row tagged only in an unplaced plan, or by a hidden tag, as not found on a placed plan", () => {
    expect([...r.scheduledNotTagged].sort()).toEqual(["d2", "d3", "d5"]);
    expect(r.counts.tagged).toBe(1);
  });

  it("reports a printed tag on an element the schedule filters out", () => {
    expect(r.taggedNotScheduled).toEqual([{ elementId: "d4", mark: "D4", placements: [{ sheetId: "s-plan", sheetNumber: "P-101", viewId: "v-plan", tagId: "t-d4" }] }]);
  });

  it("reports one mark on two rows, and rows with no mark", () => {
    expect(r.duplicateMarks).toEqual([{ scheduleId: "v-sched", mark: "D1", elementIds: ["d1", "d3"] }]);
    expect(r.noMark).toEqual(["d5"]);
  });

  it("checks what the tag actually prints, including mixed fields and styles", () => {
    for (const fields of [["rating"], ["mark"], ["rating", "mark"]]) {
      const g = run(m, { type: "update_drawing_item", itemId: "t-d1", tag: { elementId: "d1", template: "fields", fields, leader: false } });
      const texts = buildSheetSceneFor(g, "s-plan", { projectName: "Test" }).primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
      expect(texts.includes("30")).toBe(fields.includes("rating"));
      expect(texts.includes("D1")).toBe(fields.includes("mark"));
      expect(tagAudit(g, { scheduleIds: ["v-sched"] }).counts.tagged).toBe(fields.includes("mark") ? 1 : 0);
    }
    // The text can match by coincidence. A rating equal to the mark is still not a mark.
    let g = run(fixture("D1"), { type: "create_tag_style", styleId: "tst-audit", name: "Rating", lines: ["{rating}", "[{mark} {cfm}]"] });
    g = run(g, { type: "update_drawing_item", itemId: "t-d1", tag: { elementId: "d1", template: "mark", styleId: "tst-audit", leader: false } });
    expect(tagAudit(g, { scheduleIds: ["v-sched"] }).counts.tagged).toBe(0);
    g = run(g, { type: "update_tag_style", styleId: "tst-audit", lines: ["Drain {mark}"] });
    expect(tagAudit(g, { scheduleIds: ["v-sched"] }).counts.tagged).toBe(1);
  });

  it("credits the mark only when visible on a column's first printed line", () => {
    for (const [column, rating, visible] of [
      ["{rating}\n{mark}", "30", false],
      ["{mark}\n{rating}", "30", true],
      ["{rating}[\n[{mark}]]", "30", false],
      ["[{rating} {cfm}\n]{mark}", "30", true],
      ["{rating} {mark}", "30\n60", false],
      ["\n[{mark}]\n{rating}", "30", true],
    ] as const) {
      let g = run(fixture(rating), { type: "create_tag_style", styleId: "tst-col", name: "Column", lines: ["{mark}"], columns: [column] });
      g = run(g, { type: "update_drawing_item", itemId: "t-d1", tag: { elementId: "d1", template: "mark", styleId: "tst-col", leader: false } });
      const texts = buildSheetSceneFor(g, "s-plan", { projectName: "Test" }).primitives.flatMap((p) => p.kind === "text" ? [p.text] : []);
      expect(texts.includes("D1")).toBe(visible);
      expect(tagAudit(g, { scheduleIds: ["v-sched"] }).counts.tagged).toBe(visible ? 1 : 0);
    }
  });

  it("keeps each schedule's rows and duplicate checks in either order when schedules overlap", () => {
    const def: ScheduleDefinition = { category: "plumbing_fixture", columns: [{ field: "mark" }], filters: [{ field: "rating", op: "equals", value: "60" }] };
    const g = run(fixture("60"), { type: "create_view", viewId: "v-one", name: "One drain", viewType: "schedule", props: { schedule: def } });
    for (const scheduleIds of [["v-sched", "v-one"], ["v-one", "v-sched"]]) {
      const audit = tagAudit(g, { scheduleIds: [...scheduleIds, "v-one"] });
      expect(audit.rows.filter((row) => row.elementId === "d1").map((row) => row.scheduleId)).toEqual(scheduleIds);
      expect(audit.duplicateMarks).toEqual([{ scheduleId: "v-sched", mark: "D1", elementIds: ["d1", "d3"] }]);
      expect(audit.counts).toMatchObject({ rows: 5, tagged: 2, scheduledNotTagged: 3, taggedNotScheduled: 1 });
    }
  });

  it("does not call a non-itemized schedule an instance list when each group currently has one item", () => {
    const grouped: ScheduleDefinition = { category: "plumbing_fixture", columns: [{ field: "mark" }, { field: "rating" }], itemize: false };
    const g = run(fixture("60"), { type: "create_view", viewId: "v-types", name: "Mark and rating", viewType: "schedule", props: { schedule: grouped } });
    const t = tagAudit(g, { scheduleIds: ["v-types"] });
    expect(t.schedules[0]).toMatchObject({ rows: 5, instanceRows: false });
    expect(t.duplicateMarks).toEqual([]);
  });

  it("checks the annotation crop at the printed scale of the viewport", () => {
    // The tag head is 700 mm past the crop. At 1:96 the 10 mm paper margin reaches it, at 1:48 it does not.
    for (const scale of [96, 48]) {
      const base = fixture("30", scale);
      const plan = base.elements["v-plan"] as ViewElement;
      const cropped = { ...plan, props: { ...plan.props, annotationCrop: true, annotationCropOffsetMm: 10 } };
      const g = run({ ...base, elements: { ...base.elements, "v-plan": cropped } }, {
        type: "add_drawing_item", itemId: "t-d2", ownerId: "v-plan", shape: "tag", points: [{ x: 20 * FT, y: 20 * FT + 700 }], tag: { elementId: "d2", template: "mark", leader: false },
      });
      const labels = buildSheetSceneFor(g, "s-plan", { projectName: "Test" }).primitives.filter((p) => p.kind === "text" && p.text === "D2");
      expect(labels).toHaveLength(scale === 96 ? 1 : 0);
      expect(tagAudit(g, { scheduleIds: ["v-sched"] }).rows.find((row) => row.elementId === "d2")?.placements).toHaveLength(labels.length);
    }
  });

  it("reports no duplicates for a schedule whose rows each stand for several elements", () => {
    const grouped: ScheduleDefinition = { category: "plumbing_fixture", columns: [{ field: "rating", heading: "RATING" }, { field: "count" }], itemize: false };
    const g = run(m, { type: "create_view", viewId: "v-types", name: "Drain types", viewType: "schedule", props: { schedule: grouped } });
    const t = tagAudit(g, { scheduleIds: ["v-types"] });
    expect(t.schedules[0]?.instanceRows).toBe(false);
    expect(t.schedules[0]?.placedOn).toEqual([]);
    expect(t.duplicateMarks).toEqual([]);
  });

  it("counts a door's own plan mark apart from a placed tag, and none where the plan hides those marks", () => {
    const doors: ScheduleDefinitionV2 = {
      name: "Doors", source: { kind: "classes", classes: ["arch.door"], includeSubclasses: true },
      columns: [{ id: "mark", kind: "field", path: "mark" }], filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
      presentation: { kind: "list" }, display: { textSizeMm: 2.5, emptyText: "NONE" },
    };
    let g = run(m, { type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 15 * FT }, end: { x: 40 * FT, y: 15 * FT } }, size: { heightMm: 2700, thicknessMm: 150 } });
    for (const [id, mark, s] of [["dr1", "DR1", 3000], ["dr2", "DR2", 6000]] as const) {
      g = run(g, { type: "create_hosted", elementId: id, kind: "opening", openingType: "door", hostId: "w1", s, side: 1, mark, size: { widthMm: 900, heightMm: 2100 } });
    }
    g = run(g, { type: "add_drawing_item", itemId: "t-dr1", ownerId: "v-plan", shape: "tag", points: [{ x: 3000, y: 17 * FT }], tag: { elementId: "dr1", template: "mark", leader: false } });
    g = run(g, { type: "create_view", viewId: "v-doors", name: "Doors", viewType: "schedule", props: { scheduleV2: doors } });
    const shown = tagAudit(g, { scheduleIds: ["v-doors"] });
    expect(shown.rows.map((r) => [r.mark, r.placements.map((p) => p.tagId)])).toEqual([["DR1", ["t-dr1"]], ["DR2", [null]]]);
    expect(shown.markedByPlanOnly).toEqual(["dr2"]);
    expect(shown.scheduledNotTagged).toEqual([]);
    expect(shown.counts).toMatchObject({ rows: 2, tagged: 1, markedByPlanOnly: 1, scheduledNotTagged: 0 });
    const widthOnly = run(g, { type: "update_drawing_item", itemId: "t-dr1", tag: { elementId: "dr1", template: "fields", fields: ["width"], leader: false } });
    expect(tagAudit(widthOnly, { scheduleIds: ["v-doors"] }).scheduledNotTagged).toEqual(["dr1"]);
    expect(buildSheetSceneFor(widthOnly, "s-plan", { projectName: "Test" }).primitives.some((p) => p.kind === "text" && p.text === "DR1")).toBe(false);
    const mixed = { ...doors, source: { kind: "classes", classes: ["arch.door", "arch.window"], includeSubclasses: true } };
    g = run(g, { type: "create_hosted", elementId: "win", kind: "opening", openingType: "window", hostId: "w1", s: 9000, side: 1, mark: "DR1", size: { widthMm: 900, heightMm: 900 } });
    g = run(g, { type: "create_view", viewId: "v-mixed", name: "Doors and windows", viewType: "schedule", props: { scheduleV2: mixed } });
    const both = tagAudit(g, { scheduleIds: ["v-mixed"] });
    expect(both.rows.filter((row) => row.mark === "DR1")).toHaveLength(2);
    expect(both.duplicateMarks).toEqual([]);
    const plan = g.elements["v-plan"] as ViewElement;
    const hidden = { ...g, elements: { ...g.elements, "v-plan": { ...plan, props: { ...plan.props, categoryOverrides: { opening_tags: { visible: false } } } } } } as ModelState;
    const off = tagAudit(hidden, { scheduleIds: ["v-doors"] });
    expect(off.scheduledNotTagged).toEqual(["dr2"]);
    expect(off.markedByPlanOnly).toEqual([]);
  });

  it("reads tags only on the sheets asked for", () => {
    const only = tagAudit(m, { scheduleIds: ["v-sched"], sheetIds: ["s-sched"] });
    expect([...only.scheduledNotTagged].sort()).toEqual(["d1", "d2", "d3", "d5"]);
    expect(only.taggedNotScheduled).toEqual([]);
  });

  it("refuses a view that is not a schedule", () => {
    expect(() => tagAudit(m, { scheduleIds: ["v-plan"] })).toThrow("not a schedule view");
  });

  it("audits by category using placed schedules when present, and directly when no schedule is placed", () => {
    // With placed schedule v-sched: behaves like auditing v-sched, reporting filtered-out d4 in taggedNotScheduled.
    const placed = tagAudit(m, { categories: ["plumbing_fixture"] });
    expect(placed.schedules).toEqual([{ scheduleId: "v-sched", name: "Drains", placedOn: ["P-601"], rows: 4, instanceRows: true }]);
    expect(placed.taggedNotScheduled.map((t) => t.elementId)).toEqual(["d4"]);
    expect(placed.duplicateMarks).toEqual([{ scheduleId: "v-sched", mark: "D1", elementIds: ["d1", "d3"] }]);
    expect([...placed.scheduledNotTagged].sort()).toEqual(["d2", "d3", "d5"]);
    expect(placed.noMark).toEqual(["d5"]);

    // Without any placed schedule of that category: audits all live elements of the category directly.
    const unplaced = run(m, { type: "remove_viewport", viewportId: "vp-sched" });
    const direct = tagAudit(unplaced, { categories: ["plumbing_fixtures"] });
    expect(direct.schedules).toEqual([{ scheduleId: "mep.plumbing_fixture", name: "Plumbing fixtures", placedOn: [], rows: 5, instanceRows: true }]);
    expect(direct.counts).toMatchObject({ rows: 5, tagged: 2, scheduledNotTagged: 3, taggedNotScheduled: 0, duplicateMarks: 1, noMark: 1 });
    expect(direct.duplicateMarks).toEqual([{ scheduleId: "mep.plumbing_fixture", mark: "D1", elementIds: ["d1", "d3"] }]);
    expect([...direct.scheduledNotTagged].sort()).toEqual(["d2", "d3", "d5"]);
  });

  it("supports multi-category audits without false duplicates or out-of-category tag noise", () => {
    let g = run(m, { type: "create_element", elementId: "w1", kind: "wall", levelId: "L1", placement: { kind: "line", start: { x: 0, y: 15 * FT }, end: { x: 40 * FT, y: 15 * FT } }, size: { heightMm: 2700, thicknessMm: 150 } });
    g = run(g, { type: "create_hosted", elementId: "dr1", kind: "opening", openingType: "door", hostId: "w1", s: 3000, side: 1, mark: "M-1", size: { widthMm: 900, heightMm: 2100 } });
    g = run(g, { type: "create_hosted", elementId: "dr2", kind: "opening", openingType: "door", hostId: "w1", s: 6000, side: 1, mark: "M-1", size: { widthMm: 900, heightMm: 2100 } });
    g = run(g, { type: "create_hosted", elementId: "win1", kind: "opening", openingType: "window", hostId: "w1", s: 9000, side: 1, mark: "M-1", size: { widthMm: 900, heightMm: 900 } });
    const plan = g.elements["v-plan"] as ViewElement;
    g = { ...g, elements: { ...g.elements, "v-plan": { ...plan, props: { ...plan.props, categoryOverrides: { opening_tags: { visible: false }, part_marks: { visible: false } } } } } } as ModelState;
    g = run(g, { type: "add_drawing_item", itemId: "t-dr1", ownerId: "v-plan", shape: "tag", points: [{ x: 3000, y: 17 * FT }], tag: { elementId: "dr1", template: "mark", leader: false } });
    g = run(g, { type: "add_drawing_item", itemId: "t-win1", ownerId: "v-plan", shape: "tag", points: [{ x: 9000, y: 17 * FT }], tag: { elementId: "win1", template: "mark", leader: false } });

    // Auditing only "doors" ignores the tagged window and plumbing fixtures.
    const doorsOnly = tagAudit(g, { categories: ["doors"] });
    expect(doorsOnly.schedules).toEqual([{ scheduleId: "arch.door", name: "Doors", placedOn: [], rows: 2, instanceRows: true }]);
    expect(doorsOnly.counts).toMatchObject({ rows: 2, tagged: 1, scheduledNotTagged: 1, taggedNotScheduled: 0, duplicateMarks: 1 });
    expect(doorsOnly.duplicateMarks).toEqual([{ scheduleId: "arch.door", mark: "M-1", elementIds: ["dr1", "dr2"] }]);

    // Auditing ["doors", "windows"] covers both; the window sharing "M-1" with the doors is not a duplicate of the doors.
    const both = tagAudit(g, { categories: ["doors", "windows"] });
    expect(both.schedules.map((s) => s.scheduleId)).toEqual(["arch.door", "arch.window"]);
    expect(both.counts).toMatchObject({ rows: 3, tagged: 2, scheduledNotTagged: 1, taggedNotScheduled: 0, duplicateMarks: 1 });
    expect(both.duplicateMarks).toEqual([{ scheduleId: "arch.door", mark: "M-1", elementIds: ["dr1", "dr2"] }]);

    // sheetIds filter limits which sheets' tags count.
    const onSchedSheet = tagAudit(g, { categories: ["doors"], sheetIds: ["s-sched"] });
    expect(onSchedSheet.counts).toMatchObject({ rows: 2, tagged: 0, scheduledNotTagged: 2 });
  });

  it("refuses missing, conflicting, or unknown categories", () => {
    expect(() => tagAudit(m, {})).toThrow("needs scheduleIds or categories");
    expect(() => tagAudit(m, { scheduleIds: ["v-sched"], categories: ["plumbing_fixture"] })).toThrow("not both");
    expect(() => tagAudit(m, { categories: ["nonexistent_category_xyz"] })).toThrow(/Unknown category/);
    expect(() => tagAudit(m, { categories: ["   "] })).toThrow(/non-empty/);
  });
});
