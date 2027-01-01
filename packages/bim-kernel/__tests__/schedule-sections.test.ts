/**
 * @jest-environment node
 *
 * One live schedule split across columns and sheets. The whole schedule is laid out once and its rows are handed to
 * linked sections when the sheet is drawn, so every row prints once, in order, whatever the sections' sizes, and
 * adding or removing rows never edits a viewport.
 */
import {
  DEFAULT_SETTINGS, buildSheetSceneFor, commandSchema, documentIndex, exampleFloorDrain, executeCommand, flowScheduleRows, frameForViewport,
  layoutSheet, reviewSchedules, scheduleSectionPlan, scheduleSectionProblems, scheduleSectionSpot, scheduleSplitStart, scheduleViewportPaper, sceneToSvg, sheetDependsOn, sheetDrawingArea, sheetProof,
  sheetViewportOverhangs, sheetViewportOverlaps, sheetViewports, viewPlacement, withUpgradePolicy, SCHEDULE_SECTIONS_FEATURE,
  type ModelState, type Primitive, type ScheduleDefinitionV2, type ScheduleTable, type Sheet, type ViewElement, type Viewport,
} from "../src";
import { findDuplicateOrOverlappingViewport } from "../src/branches/merge";
import { findImpactedSheets } from "../src/drawing/sheet-impact";
import { wallRecord } from "./q7-fixtures";
import { scheduleV1ToV2 } from "../src/schedules/engine/v1";

type Raw = Record<string, unknown> & { type: string };
type TextPrim = Extract<Primitive, { kind: "text" }>;
const attempt = (model: ModelState, raw: Raw, reads: (feature: string) => boolean = () => true) => withUpgradePolicy(reads, () => executeCommand(model, commandSchema.parse(raw)));
function run(model: ModelState, ...commands: readonly Raw[]): ModelState {
  return commands.reduce<ModelState>((m, raw) => {
    const r = attempt(m, raw);
    if (!r.ok) throw new Error(`${raw.type} refused: ${r.error.message}`);
    return { ...r.model, revision: (m.revision + 1) as ModelState["revision"] };
  }, model);
}
function why(model: ModelState, raw: Raw, reads?: (feature: string) => boolean): string {
  const r = attempt(model, raw, reads);
  if (r.ok) throw new Error("it was allowed");
  return r.error.message;
}

const LONG = "Field verify the trap primer connection before the slab pour and record it";
const mark = (n: number) => `FD-${String(n).padStart(3, "0")}`;
const drainType = () => {
  const drain = exampleFloorDrain();
  return { ...drain, instanceParams: [...drain.instanceParams, { name: "area", label: "Area", kind: "text" }, { name: "remark", label: "Remark", kind: "text" }, { name: "flow", label: "Flow", kind: "number" }] };
};
/** Drain `n`: ten to an area, a flow of 1, and a remark that wraps on every seventh. */
const drain = (n: number, first = false): Raw => ({
  type: "place_part", partId: `d${n}`, typeId: "test.drain", ...(first ? { partType: drainType() } : {}), levelId: "L1", discipline: "plumbing",
  position: { x: n * 1000, y: 0 }, mark: mark(n), values: { area: `Area ${String(Math.floor((n - 1) / 10) + 1).padStart(2, "0")}`, flow: 1, remark: n % 7 === 0 ? LONG : "Typical" },
});
const listDef = (extra: Partial<ScheduleDefinitionV2> = {}): ScheduleDefinitionV2 => ({
  ...scheduleV1ToV2({ category: "plumbing_fixture", title: "Floor drains", columns: [{ field: "mark" }, { field: "area", heading: "AREA" }, { field: "remark", heading: "REMARK", widthMm: 40 }] }),
  ...extra,
});
const grouped = (): Partial<ScheduleDefinitionV2> => ({ groups: [{ path: "area", header: true, footer: true, totals: false }], sort: [{ path: "area", direction: "asc" }, { path: "mark", direction: "asc" }], footerNotes: ["Set drains flush with the finished floor."] });

/** Drains 2 up, as copies of the first: placing 200 one at a time takes longer than everything tested here. */
function withDrains(m: ModelState, from: number, to: number): ModelState {
  const first = m.elements.d1;
  if (first?.kind !== "part") throw new Error("no drain to copy");
  const copies = Array.from({ length: to - from + 1 }, (_, i) => {
    const { partId, mark: name, values, position } = drain(from + i) as unknown as { partId: string; mark: string; values: object; position: { x: number; y: number } };
    return [partId, { ...first, id: partId, mark: name, values: { ...first.values, ...values }, position: { ...first.position, ...position } }];
  });
  return { ...m, revision: (m.revision + 1) as ModelState["revision"], elements: { ...m.elements, ...Object.fromEntries(copies) } } as ModelState;
}
function base(count: number, props: Raw | object = { scheduleV2: listDef() }): ModelState {
  return withDrains(run(
    { modelId: "sections", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS },
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    drain(1, true),
    { type: "create_view", viewId: "v", name: "Floor drains", viewType: "schedule", props },
    { type: "create_sheet", sheetId: "s1", number: "P-601", name: "Schedules" },
    { type: "create_sheet", sheetId: "s2", number: "P-602", name: "Schedules" },
  ), 2, count);
}
const section = (id: string, sheet: string, x: number, more: object = {}, y = 20): Raw => ({ type: "add_schedule_section", viewportId: id, viewId: "v", sheetId: sheet, topLeft: { x, y }, ...more });
const viewOf = (m: ModelState) => m.elements.v as ViewElement;
const plan = (m: ModelState) => {
  const p = scheduleSectionPlan(m, viewOf(m));
  if (!p) throw new Error("not split");
  return p;
};
const table = (m: ModelState, viewportId: string): ScheduleTable => {
  const paper = scheduleViewportPaper(m, viewOf(m), viewportId);
  if (paper?.kind !== "list") throw new Error(`${viewportId} prints no list`);
  return paper.table;
};
/** The marks a sheet's drawing prints, in the order they are drawn. */
const marksOn = (m: ModelState, sheetId: string): string[] => texts(m, sheetId).filter((t) => /^FD-\d+$/.test(t.text)).map((t) => t.text);
const texts = (m: ModelState, sheetId: string): TextPrim[] => buildSheetSceneFor(m, sheetId, { projectName: "P" }).primitives.filter((p): p is TextPrim => p.kind === "text");
const marks = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => mark(from + i));
const bottomOf = (m: ModelState, id: string): number => {
  const f = frameForViewport(m, m.elements[id] as Viewport, viewOf(m));
  return f.center.y + f.size.y / 2;
};

describe("a schedule that fits", () => {
  it("prints exactly as before when it is not split", () => {
    const m = run(base(12), { type: "place_viewport", viewportId: "a", sheetId: "s1", viewId: "v", center: { x: 200, y: 150 } });
    expect(scheduleSectionPlan(m, viewOf(m))).toBeNull();
    expect(marksOn(m, "s1")).toEqual(marks(1, 12));
    expect(texts(m, "s1").some((t) => t.text.includes("CONTINUED") || t.text.includes("Continued"))).toBe(false);
  });

  it("prints whole in its first section when that has room, and nothing in the spare one", () => {
    const m = run(base(12), section("a", "s1", 20), section("b", "s1", 300));
    expect(marksOn(m, "s1")).toEqual(marks(1, 12));
    expect(texts(m, "s1").filter((t) => /floor drains/i.test(t.text)).map((t) => t.text)).toEqual(["FLOOR DRAINS"]);
    expect(plan(m).sections.map((s) => s.paper !== null)).toEqual([true, false]);
    expect(frameForViewport(m, m.elements.b as Viewport, viewOf(m)).size).toEqual({ x: 0, y: 0 });
    expect(scheduleSectionProblems(m, viewOf(m))).toEqual([]);
  });
});

describe("a schedule split into sections", () => {
  const long = () => run(base(200), section("a", "s1", 20), section("b", "s1", 260), section("c", "s2", 20));

  it("reviews only the rows printed on selected sheets, including multiple sections on one", () => {
    const m = long();
    for (const sheet of ["s1", "s2"]) {
      expect(reviewSchedules(m, { sheetIds: [sheet] }).map((r) => r.rows)).toEqual([marksOn(m, sheet).length]);
    }
    expect(reviewSchedules(m, { sheetIds: ["s2", "s1"] })).toEqual(reviewSchedules(m));
    const spare = run(base(12), section("a", "s1", 20), section("b", "s2", 20));
    expect(reviewSchedules(spare, { sheetIds: ["s2"] })).toEqual([]);
  });

  it("prints every row once, in order, across a sheet and on to the next", () => {
    const m = long();
    expect([...marksOn(m, "s1"), ...marksOn(m, "s2")]).toEqual(marks(1, 200));
    expect(plan(m).sections.every((s) => s.rows.to > s.rows.from)).toBe(true);
    for (const { viewport, rows } of plan(m).sections) {
      expect(table(m, viewport.id).before).toEqual({ itemRows: rows.from, stripedRows: rows.from });
    }
    // The sheet lists the view once, though two of its sections are there.
    expect((m.elements.s1 as Sheet).viewIds).toEqual(["v"]);
    expect((m.elements.s2 as Sheet).viewIds).toEqual(["v"]);
  });

  it("fills each section down to the drawing area's bottom, by the rows' printed heights", () => {
    const m = long();
    const area = sheetDrawingArea(m.elements.s1 as Sheet);
    const tallest = Math.max(...table(m, "a").rowHeights);
    expect(tallest).toBeGreaterThan(Math.min(...table(m, "a").rowHeights));
    for (const id of ["a", "b"]) {
      expect(bottomOf(m, id)).toBeLessThanOrEqual(area.max.y + 0.05);
      expect(bottomOf(m, id)).toBeGreaterThan(area.max.y - tallest - 0.05);
    }
    expect(sheetViewportOverhangs(m, "s1")).toEqual([]);
    expect(sheetViewportOverlaps(m, "s1")).toEqual([]);
  });

  it("shares one plan per snapshot without reusing it across read scopes", () => {
    const model = long();
    const original = plan(model);
    const limited: ModelState = { ...model, partialRead: true };
    expect(plan(model)).toBe(original);
    expect(plan(limited)).not.toBe(original);
    expect(plan(model)).toBe(original);
  });

  it("keeps to a set height", () => {
    const m = run(base(60), section("a", "s1", 20, { maxHeightMm: 120 }), section("b", "s1", 260, { maxHeightMm: 90 }), section("c", "s1", 500));
    expect(table(m, "a").size.y).toBeLessThanOrEqual(120.05);
    expect(table(m, "b").size.y).toBeLessThanOrEqual(90.05);
    expect(marksOn(m, "s1")).toEqual(marks(1, 60));
  });

  it("repeats the headings and says which part each one is, with the same columns", () => {
    const m = long();
    const [a, b, c] = ["a", "b", "c"].map((id) => table(m, id));
    expect([a, b, c].map((t) => t!.evaluated.title.toUpperCase())).toEqual(["FLOOR DRAINS", "FLOOR DRAINS (CONTINUED, 2 OF 3)", "FLOOR DRAINS (CONTINUED, 3 OF 3)"]);
    for (const t of [b, c]) {
      expect(t!.columnWidths).toEqual(a!.columnWidths);
      expect(t!.headingLines).toEqual(a!.headingLines);
      expect(t!.evaluated.headings).toEqual(a!.evaluated.headings);
    }
    expect(texts(m, "s1").filter((t) => t.text === "REMARK")).toHaveLength(2);
    expect(texts(m, "s2").filter((t) => t.text === "REMARK")).toHaveLength(1);
  });

  it("splits a first-generation schedule too", () => {
    const m = run(base(60, { schedule: { category: "plumbing_fixture", columns: [{ field: "mark" }, { field: "remark", widthMm: 40 }] } }), section("a", "s1", 20, { maxHeightMm: 150 }), section("b", "s1", 260));
    expect(marksOn(m, "s1")).toEqual(marks(1, 60));
    expect(table(m, "a").evaluated.rows.length).toBeLessThan(60);
  });

  it("continues a schedule placed before it was split, leaving where it stands alone", () => {
    const placed = run(base(200), { type: "place_viewport", viewportId: "a", sheetId: "s1", viewId: "v", center: { x: 200, y: 300 } });
    const vp = placed.elements.a as Viewport;
    const m = run(placed, section("b", "s2", 20), section("c", "s2", 300));
    expect(m.elements.a).toBe(vp);
    expect([...marksOn(m, "s1"), ...marksOn(m, "s2")]).toEqual(marks(1, 200));
    expect(viewPlacement(documentIndex(m), "v")?.id).toBe("a");
    // Given a height, its corner stays where it was.
    const cornerOf = (v: Viewport) => ({ x: v.center.x - v.size.x / 2, y: v.center.y - v.size.y / 2 });
    const shorter = run(run(base(20), { type: "place_viewport", viewportId: "a", sheetId: "s1", viewId: "v", center: { x: 200, y: 150 } }), { type: "set_schedule_section", viewportId: "a", maxHeightMm: 60 });
    const before = run(base(20), { type: "place_viewport", viewportId: "a", sheetId: "s1", viewId: "v", center: { x: 200, y: 150 } }).elements.a as Viewport;
    expect(cornerOf(shorter.elements.a as Viewport).x).toBeCloseTo(cornerOf(before).x, 1);
    expect(cornerOf(shorter.elements.a as Viewport).y).toBeCloseTo(cornerOf(before).y, 1);
  });

  it("draws the same rows in the SVG as in the scene the PDF is written from", () => {
    const m = long();
    const svg = sceneToSvg(buildSheetSceneFor(m, "s1", { projectName: "P" }));
    const last = plan(m).sections[1]!.rows.to;
    expect(svg).toContain(`>${mark(last)}<`);
    expect(svg).not.toContain(`>${mark(last + 1)}<`);
  });
});

describe("groups, totals and notes across a break", () => {
  const m = run(base(95, { scheduleV2: listDef(grouped()) }), section("a", "s1", 20, { maxHeightMm: 260 }), section("b", "s1", 260, { maxHeightMm: 260 }), section("c", "s2", 20));
  const tables = ["a", "b", "c"].map((id) => table(m, id));

  it("names a group again where it carries on, and never leaves its heading alone at the foot", () => {
    const labels = tables.map((t) => t.evaluated.rows.filter((_, r) => t.evaluated.rowStyles?.[r] === "group").map((r) => r[0]));
    for (const [i, t] of tables.entries()) {
      expect(t.evaluated.rowStyles?.at(-1)).not.toBe("group");
      const continues = labels[i]![0]!.includes("CONTINUED");
      if (i === 0) expect(continues).toBe(false);
      else if (continues) expect(labels[i - 1]!.at(-1)!.replace(" (CONTINUED)", "")).toBe(labels[i]![0]!.replace(" (CONTINUED)", ""));
      expect(labels[i]!.slice(1).join()).not.toContain("CONTINUED");
    }
    expect(labels.flat().some((l) => l!.includes("CONTINUED"))).toBe(true);
  });

  it("prints each group's count once and the notes once, at the end", () => {
    const footers = tables.flatMap((t) => t.evaluated.rows.filter((_, r) => t.evaluated.rowStyles?.[r] === "footer").map((r) => r.join("")));
    expect(footers).toEqual([...Array<string>(9).fill("10 ITEMS"), "5 ITEMS"]);
    expect(tables.map((t) => Boolean(t.footerNoteLines))).toEqual([false, false, true]);
    expect([...marksOn(m, "s1"), ...marksOn(m, "s2")]).toEqual(marks(1, 95));
  });
});

describe("a grand total", () => {
  it("prints once, after the last row, and adds up every section's rows", () => {
    const def: ScheduleDefinitionV2 = {
      name: "Walls", source: { kind: "classes", classes: ["arch.wall"], includeSubclasses: true }, columns: [{ id: "id", kind: "field", path: "mark" }, { id: "len", kind: "field", path: "length", total: true }],
      filters: [], sort: [], groups: [], grandTotals: true, itemize: true, presentation: { kind: "list" }, display: { textSizeMm: 2.5, emptyText: "NONE" },
    };
    let m = run(base(1, { scheduleV2: def }));
    m = { ...m, elements: { ...m.elements, ...Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`w${i}`, wallRecord(`w${i}`, { x: 0, y: i * 2000 }, { x: 3048, y: i * 2000 }, { mark: `W${i}` })])) } };
    const whole = scheduleViewportPaper(m, viewOf(m), "none");
    m = run(m, section("a", "s1", 20, { maxHeightMm: 100 }), section("b", "s1", 260));
    const totals = ["a", "b"].map((id) => table(m, id).evaluated.rows.filter((_, r) => table(m, id).evaluated.rowStyles?.[r] === "total"));
    expect(totals[0]).toEqual([]);
    expect(totals[1]).toHaveLength(1);
    expect(whole?.kind === "list" && whole.table.evaluated.rows.at(-1)).toEqual(totals[1]![0]);
    expect(totals[1]![0]!.join(" ")).toMatch(/GRAND TOTAL.*400|400.*GRAND TOTAL/);
  });
});

describe("reflow", () => {
  const start = run(base(90), section("a", "s1", 20, { maxHeightMm: 200 }), section("b", "s1", 260, { maxHeightMm: 200 }), section("c", "s2", 20));
  const viewports = (m: ModelState) => ["a", "b", "c"].map((id) => m.elements[id]);

  it("moves rows along when some are added, removed or grow, and edits no viewport", () => {
    const more = run(start, drain(91), drain(92), drain(93));
    expect([...marksOn(more, "s1"), ...marksOn(more, "s2")]).toEqual(marks(1, 93));
    expect(viewports(more)).toEqual(viewports(start));

    const fewer = run(start, { type: "delete_elements", ids: Array.from({ length: 70 }, (_, i) => `d${i + 1}`), policy: "cascade" });
    expect([...marksOn(fewer, "s1"), ...marksOn(fewer, "s2")]).toEqual(marks(71, 90));
    // The sections with no rows keep their places and print nothing. The one that is left counts itself out of one.
    expect(viewports(fewer)).toEqual(viewports(start));
    expect(plan(fewer).sections.map((s) => s.paper !== null)).toEqual([true, false, false]);
    expect(texts(fewer, "s2").some((t) => /floor drains/i.test(t.text))).toBe(false);

    const taller = run(start, ...["d1", "d2", "d3"].map((id): Raw => ({ type: "set_parameters", id, scope: "instance", values: { remark: LONG } })));
    expect(plan(taller).sections[0]!.rows.to).toBeLessThan(plan(start).sections[0]!.rows.to);
    expect([...marksOn(taller, "s1"), ...marksOn(taller, "s2")]).toEqual(marks(1, 90));
  });

  it("redraws a sheet when a section on another sheet changes", () => {
    const onS2 = sheetDependsOn(start, "s2");
    const next = run(start, { type: "set_schedule_section", viewportId: "a", maxHeightMm: 120 });
    expect(onS2("a", next.elements.a)).toBe(true);
    expect(onS2("s1", next.elements.s1)).toBe(true);
    // The drawing is kept between revisions, so it must notice.
    const before = marksOn(start, "s2");
    expect(marksOn(next, "s2").length).toBeGreaterThan(before.length);
    const added = run(next, section("z", "s1", 500, { order: 0.5, maxHeightMm: 120 }));
    expect(marksOn(added, "s2").length).toBeLessThan(marksOn(next, "s2").length);
    expect([...marksOn(added, "s1"), ...marksOn(added, "s2")].sort()).toEqual(marks(1, 90));
  });

  it("finds the sheets a row's change reaches", () => {
    const after = run(start, { type: "set_parameters", id: "d90", scope: "instance", values: { remark: "Changed" } });
    const hit = findImpactedSheets(start, after).map((s) => s.sheetId);
    expect(hit).toEqual(["s2"]);
  });
});

describe("not enough room", () => {
  it("prints the rows left over anyway, and says so", () => {
    const m = run(base(70), section("a", "s1", 20, { maxHeightMm: 100 }), section("b", "s1", 260, { maxHeightMm: 100 }));
    expect(marksOn(m, "s1")).toEqual(marks(1, 70));
    const [problem, ...rest] = scheduleSectionProblems(m, viewOf(m));
    expect(rest).toEqual([]);
    expect(problem).toMatchObject({ viewportId: "b", sheetId: "s1" });
    expect(problem!.message).toMatch(/There isn't enough room for schedule "Floor drains": section 2 on sheet P-601 holds all the rows left and runs .* past its .* height\. Add another section, or make a section taller\./);
    expect(sheetProof(m, "s1").findings.filter((f) => f.kind === "schedule_overflow")).toHaveLength(1);
    // A third section clears it.
    const fixed = run(m, section("c", "s2", 20));
    expect(sheetProof(fixed, "s1").counts.schedule_overflow).toBe(0);
    expect(sheetProof(fixed, "s2").counts.schedule_overflow).toBe(0);
  });

  it("checks each section's own frame for overlaps and for running off the sheet", () => {
    const m = run(base(90), section("a", "s1", 20, { maxHeightMm: 200 }), section("b", "s1", 40, { maxHeightMm: 200 }), section("c", "s2", 20));
    expect(sheetViewportOverlaps(m, "s1").map((o) => o.viewportIds)).toEqual([["a", "b"]]);
    const clear = run(m, { type: "set_schedule_section", viewportId: "b", topLeft: { x: 300, y: 20 } });
    expect(sheetViewportOverlaps(clear, "s1")).toEqual([]);
    const off = run(clear, { type: "set_schedule_section", viewportId: "b", topLeft: { x: 750, y: 20 } });
    expect(sheetViewportOverhangs(off, "s1").map((o) => o.viewportId)).toEqual(["b"]);
  });

  it("says when a section is too short for one row", () => {
    const m = run(base(70), section("a", "s1", 20, { maxHeightMm: 100 }), section("b", "s1", 260, { maxHeightMm: 100 }), section("c", "s2", 20));
    const low = { ...m, elements: { ...m.elements, b: { ...(m.elements.b as Viewport), center: { x: 300, y: 630 } } } } as ModelState;
    expect(scheduleSectionProblems(low, viewOf(low)).map((p) => [p.viewportId, /too short for the headings and one row/.test(p.message)])).toEqual([["b", true]]);
    expect([...marksOn(low, "s1"), ...marksOn(low, "s2")]).toEqual(marks(1, 70));
  });

  it("reads every printed cell back against its own row", () => {
    const m = run(base(95, { scheduleV2: listDef(grouped()) }), section("a", "s1", 20, { maxHeightMm: 260 }), section("b", "s1", 260));
    expect(sheetProof(m, "s1").findings.filter((f) => f.kind === "value_mismatch")).toEqual([]);
  });
});

describe("the edits", () => {
  const split = () => run(base(90), section("a", "s1", 20, { maxHeightMm: 200 }), section("b", "s1", 260), section("c", "s2", 20));

  it("joins the sections back into one", () => {
    const m = run(split(), { type: "join_schedule", viewportId: "a" });
    expect(documentIndex(m).placementsByView.get("v")?.map((vp) => vp.id)).toEqual(["a"]);
    expect((m.elements.a as Viewport).scheduleSection).toBeUndefined();
    expect((m.elements.s2 as Sheet).viewIds).toEqual([]);
    expect(marksOn(m, "s1")).toEqual(marks(1, 90));
    expect(why(m, { type: "join_schedule", viewportId: "a" })).toMatch(/isn't split/);
  });

  it("passes a removed section's rows on, and keeps the sheet's listing while another section is there", () => {
    const m = run(split(), { type: "remove_viewport", viewportId: "a" });
    expect((m.elements.s1 as Sheet).viewIds).toEqual(["v"]);
    expect([...marksOn(m, "s1"), ...marksOn(m, "s2")]).toEqual(marks(1, 90));
    expect(table(m, "b").evaluated.title.toUpperCase()).toBe("FLOOR DRAINS");
  });

  it("refuses what it can't split, and says what to do", () => {
    const m = split();
    expect(why(m, { type: "place_viewport", viewportId: "x", sheetId: "s2", viewId: "v", center: { x: 200, y: 200 } })).toMatch(/already on sheets P-601 and P-602\. To carry on its rows .* add a section/);
    expect(why(m, section("x", "s1", 20, {}, 595))).toMatch(/no room below that corner on sheet P-601/);
    expect(why(m, section("x", "s1", 20), (f) => f !== SCHEDULE_SECTIONS_FEATURE)).toMatch(/can't be split yet: .*older version/);
    const plain = run(m, { type: "create_view", viewId: "d", name: "Curb", viewType: "detail", crop: { min: { x: 0, y: 0 }, max: { x: 100, y: 100 } } });
    expect(why(plain, { ...section("x", "s1", 20), viewId: "d" })).toMatch(/isn't a schedule/);
  });

  it("doesn't take a split schedule's sections for duplicates when branches merge", () => {
    const m = split();
    const find = (candidate: Viewport) => findDuplicateOrOverlappingViewport(candidate, viewOf(m), [m.elements.a as Viewport], () => viewOf(m));
    expect(find(m.elements.b as Viewport)).toBeNull();
    const { scheduleSection: _a, ...a } = m.elements.a as Viewport;
    const { scheduleSection: _b, ...b } = m.elements.b as Viewport;
    expect(findDuplicateOrOverlappingViewport(b, viewOf(m), [a], () => viewOf(m))?.reason).toBe("same_view");
  });

  it("arranges a sheet without running a section into its neighbour", () => {
    const m = split();
    const { moves, unplaced } = layoutSheet(m, "s1", { mode: "pack" });
    expect(unplaced).toEqual([]);
    const done = run(m, ...moves.map((move): Raw => ({ type: "move_viewport", viewportId: move.viewportId, center: move.center })));
    expect(sheetViewportOverlaps(done, "s1")).toEqual([]);
    expect(sheetViewportOverhangs(done, "s1")).toEqual([]);
  });

  it("finds the next free column, clear of other views and of the room its sections keep", () => {
    const m = run(base(90), section("a", "s1", 20));
    const spot = scheduleSectionSpot(m, viewOf(m), "s1", "a");
    expect(spot?.topLeft.y).toBe(20);
    expect(spot?.maxHeightMm).toBeUndefined();
    const two = run(m, { type: "add_schedule_section", viewportId: "b", viewId: "v", sheetId: "s1", topLeft: spot!.topLeft });
    expect(sheetViewportOverlaps(two, "s1")).toEqual([]);
    // Something lower down the next column: the section stops above it.
    const detail = run(m, { type: "create_view", viewId: "d", name: "Curb", viewType: "detail", crop: { min: { x: 0, y: 0 }, max: { x: 100, y: 100 } } }, { type: "place_viewport", viewportId: "vd", sheetId: "s1", viewId: "d", center: { x: spot!.topLeft.x + 60, y: 400 }, scale: 1 });
    const above = scheduleSectionSpot(detail, viewOf(detail), "s1", "a")!;
    expect(above.topLeft).toEqual(spot!.topLeft);
    const clear = run(detail, { type: "add_schedule_section", viewportId: "b", viewId: "v", sheetId: "s1", ...above });
    expect(sheetViewportOverlaps(clear, "s1")).toEqual([]);
    expect(above.maxHeightMm).toBeLessThan(330);
    // An empty sheet starts at its top left; a full one has no room.
    expect(scheduleSectionSpot(m, viewOf(m), "s2")?.topLeft).toEqual(sheetDrawingArea(m.elements.s2 as Sheet).min);
    let full = m;
    for (let i = 0; i < 40; i++) {
      const next = scheduleSectionSpot(full, viewOf(full), "s1", "a");
      if (!next) break;
      full = run(full, { type: "add_schedule_section", viewportId: `x${i}`, viewId: "v", sheetId: "s1", ...next });
    }
    expect(scheduleSectionSpot(full, viewOf(full), "s1")).toBeNull();
    expect(sheetViewportOverlaps(full, "s1")).toEqual([]);
    expect(sheetViewportOverhangs(full, "s1")).toEqual([]);
  });

  it("fills the sheet from its top margin to its bottom margin before the next column takes a row", () => {
    // Placed in the middle of the sheet, as dropping it there does.
    const placed = (y: number) => run(base(120), { type: "place_viewport", viewportId: "a", sheetId: "s1", viewId: "v", center: { x: 120, y } });
    const area = sheetDrawingArea(placed(300).elements.s1 as Sheet);
    for (const y of [300, 590]) {
      const m = placed(y);
      const start = scheduleSplitStart(m, viewOf(m))!;
      expect(start).toMatchObject({ viewportId: "a", topLeft: { y: area.min.y } });
      const next = scheduleSectionSpot(m, viewOf(m), "s1", "a")!;
      expect(next.topLeft.y).toBe(area.min.y);
      const done = run(m, { type: "set_schedule_section", ...start }, { type: "add_schedule_section", viewportId: "b", viewId: "v", sheetId: "s1", ...next });
      const [first, second] = plan(done).sections;
      // Less than one wrapped row is left blank, and the second column holds only what is over.
      const blank = area.max.y - (area.min.y + first!.paper!.table.size.y);
      expect(blank).toBeGreaterThanOrEqual(0);
      expect(blank).toBeLessThan(25);
      expect(first!.rows.to).toBeGreaterThan(60);
      expect(second!.rows).toMatchObject({ from: first!.rows.to, to: 120 });
      expect(sheetViewportOverlaps(done, "s1")).toEqual([]);
      expect(sheetViewportOverhangs(done, "s1")).toEqual([]);
    }
    // One that fits stays where it was put.
    const short = run(base(5), { type: "place_viewport", viewportId: "a", sheetId: "s1", viewId: "v", center: { x: 120, y: 300 } });
    expect(scheduleSplitStart(short, viewOf(short))).toBeNull();
  });

  it("starts under a note and stops above a view in its column", () => {
    const m = run(base(120),
      { type: "place_viewport", viewportId: "a", sheetId: "s1", viewId: "v", center: { x: 120, y: 590 } },
      { type: "create_text_note", itemId: "n", ownerId: "s1", at: { x: 100, y: 30 }, width: 100, paragraphs: [{ runs: [{ text: "SEE P-101" }] }] },
      { type: "create_view", viewId: "d", name: "Curb", viewType: "detail", crop: { min: { x: 0, y: 0 }, max: { x: 100, y: 50 } } },
      { type: "place_viewport", viewportId: "vd", sheetId: "s1", viewId: "d", center: { x: 120, y: 520 }, scale: 1 });
    const start = scheduleSplitStart(m, viewOf(m))!;
    expect(start.topLeft.y).toBeGreaterThan(40);
    expect(start.topLeft.y).toBeLessThan(60);
    const done = run(m, { type: "set_schedule_section", ...start }, section("b", "s2", 20));
    expect(sheetViewportOverlaps(done, "s1")).toEqual([]);
    expect(done.elements.vd).toEqual(m.elements.vd);
  });

  it("numbers the other views on the sheet as if the schedule were one", () => {
    const m = run(split(), { type: "create_view", viewId: "d", name: "Curb", viewType: "detail", crop: { min: { x: 0, y: 0 }, max: { x: 100, y: 100 } } }, { type: "place_viewport", viewportId: "vd", sheetId: "s1", viewId: "d", center: { x: 600, y: 200 }, scale: 2 });
    expect(sheetViewports(m, m.elements.s1 as Sheet).map(({ viewport, number }) => [viewport.id, number])).toEqual([["a", 1], ["b", 1], ["vd", 2]]);
  });
});

describe("handing out rows", () => {
  /** A bare laid-out table: 5 mm rows under 10 mm of title and headings. */
  const bare = (heights: readonly number[], rowStyles?: readonly string[], notesMm = 0) => ({
    rowHeights: heights, rowHeight: 5, titleHeight: 5, headingHeight: 5, textSize: 2.5, columnWidths: [100],
    evaluated: { title: "T", headings: ["A"], rows: heights.map(() => ["x"]), elementIds: heights.map(() => []), ...(rowStyles ? { rowStyles } : {}) },
    ...(notesMm ? { footerNotesHeight: notesMm } : {}), size: { x: 100, y: 0 },
  }) as unknown as ScheduleTable;
  const spans = (t: ScheduleTable, heights: readonly number[]) => flowScheduleRows(t, heights).map((s) => (s.prints ? [s.from, s.to] : null));

  it("covers every row exactly once at any sizes", () => {
    let seed = 7;
    const next = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    for (let trial = 0; trial < 300; trial++) {
      const styles = Array.from({ length: next(60) }, () => (["item", "item", "item", "child", "group", "footer", "total"] as const)[next(7)]!);
      const t = bare(styles.map(() => 4 + next(20)), styles, next(3) * 6);
      const sizes = Array.from({ length: 1 + next(6) }, () => 10 + next(120));
      const flow = flowScheduleRows(t, sizes);
      let at = 0;
      for (const [i, s] of flow.entries()) {
        expect(s.from).toBe(at);
        at = s.to;
        const mm = 10 + t.rowHeights.slice(s.from, s.to).reduce((a, b) => a + b, 0) + (s.notes ? (t.footerNotesHeight ?? 0) : 0);
        if (s.prints && styles.length > 0 && i < flow.length - 1) expect(mm).toBeLessThanOrEqual(sizes[i]! + 0.05);
      }
      expect(at).toBe(styles.length);
      expect(flow.filter((s) => s.notes)).toHaveLength(1);
    }
  });

  it("moves a row down rather than print the notes without one, or cut them off", () => {
    expect(spans(bare([5, 5, 5, 5], undefined, 8), [30, 60])).toEqual([[0, 3], [3, 4]]);
    expect(spans(bare([5, 5, 5, 5], undefined, 8), [38, 60])).toEqual([[0, 4], null]);
  });

  it("breaks above a group's heading, and lets a long group break where it must", () => {
    expect(spans(bare([5, 5, 5, 5, 5, 5], ["item", "item", "item", "group", "item", "item"]), [30, 60])).toEqual([[0, 3], [3, 6]]);
    // Its total would start the next section, so one row goes with it.
    expect(spans(bare([5, 5, 5, 5, 5], ["item", "item", "item", "item", "footer"]), [30, 60])).toEqual([[0, 3], [3, 5]]);
    // One row whose sub-rows outrun the section: nothing better, so it fills the section.
    expect(spans(bare(Array<number>(10).fill(5), ["item", ...Array<string>(9).fill("child")]), [30, 60])).toEqual([[0, 4], [4, 10]]);
  });

  it("skips a section too short for a row", () => {
    expect(spans(bare([20, 5]), [25.4, 60])).toEqual([null, [0, 2]]);
  });
});
