/**
 * @jest-environment node
 *
 * #2286 (later step 2, feeding #2291): inspection checklist rollup overall,
 * per level, per construction stage, and per level × stage, reading each
 * element's recorded `installStatus` (optionally as of `on`). Also tests
 * `kernel.checklist_rollup`, the live calculation block that stores only the
 * template (and optional `on` day).
 */
import {
  DEFAULT_SETTINGS,
  checklist,
  checklistRollup,
  checklistRollupOptionsProblem,
  type BimElement,
  type ChecklistTemplate,
  type PartTypeDefinition,
  type Revision,
} from "../src";
import {
  CHECKLIST_ROLLUP_SHEET,
  CHECKLIST_ROLLUP_SHEET_ID,
  calcSheetTemplate,
  checklistRollupInputFromOptions,
  checklistRollupSheetOptions,
  checklistRollupSheetSpec,
} from "../src/calc-sheets";

const typeOf = (familyName: string, typeName: string, category: PartTypeDefinition["category"]): PartTypeDefinition => ({
  familyName,
  typeName,
  category,
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, 150], size: [300, 300, 300] }],
  symbol: [],
  tagFields: [],
  source: { kind: "builtin", libraryVersion: "test" },
});

const el = (e: Record<string, unknown>) => ({ version: 0, authoredRev: {}, ...e }) as unknown as BimElement;
const part = (id: string, typeId: string, levelId: string, at: { x: number; y: number }, extra: Record<string, unknown> = {}) =>
  el({
    id, kind: "part", typeId, levelId, position: at, offsetMm: 0, rotationDeg: 0, mark: id.toUpperCase(), values: {},
    partition: { level: levelId === "L2" ? "Level 2" : "Level 1", zone: "Z1", discipline: "mechanical" },
    ...extra,
  });
const wall = (id: string, levelId: string, x0: number, x1: number, extra: Record<string, unknown> = {}) =>
  el({
    id, kind: "wall", levelId, start: { x: x0, y: 0 }, end: { x: x1, y: 0 }, thicknessMm: 200, heightMm: 3000, mark: id.toUpperCase(),
    partition: { level: levelId === "L2" ? "Level 2" : "Level 1", zone: "Z1", discipline: "architectural" },
    ...extra,
  });
const stage = (id: string, name: string, order: number) => el({ id, kind: "construction_stage", stage: { name, order } });
const grid = (id: string, label: string, start: { x: number; y: number }, end: { x: number; y: number }) => el({ id, kind: "grid", levelId: "L1", label, start, end });

function model(extra: BimElement[] = []): Record<string, BimElement> {
  const els: BimElement[] = [
    el({ id: "L2", kind: "level", name: "Level 2", elevationMm: 4000 }),
    el({ id: "L1", kind: "level", name: "Level 1", elevationMm: 0 }),
    el({ id: "t.fd", kind: "part_type", definition: typeOf("Fire damper", "12x12", "duct_accessory") }),
    grid("g1", "1", { x: 0, y: -2000 }, { x: 0, y: 8000 }),
    grid("g2", "2", { x: 6000, y: -2000 }, { x: 6000, y: 8000 }),
    grid("ga", "A", { x: -2000, y: 0 }, { x: 8000, y: 0 }),
    stage("st-shell", "Shell", 1),
    stage("st-mep", "MEP Rough-in", 2),
    // Level 1, MEP stage: 1 inspected, 1 installed only, 1 installed after 2026-12-20
    part("fd-1", "t.fd", "L1", { x: 400, y: 200 }, {
      constructionStageId: "st-mep",
      installStatus: { installed: { on: "2026-12-10", by: "Crew A" }, inspected: { on: "2026-12-15", by: "QC" } },
    }),
    part("fd-2", "t.fd", "L1", { x: 600, y: 300 }, {
      constructionStageId: "st-mep",
      installStatus: { installed: { on: "2026-12-12", by: "Crew A" }, inspected: { on: "2026-12-26", by: "QC" } },
    }),
    part("fd-3", "t.fd", "L1", { x: 5800, y: 200 }, {
      constructionStageId: "st-mep",
      installStatus: { installed: { on: "2026-12-28", by: "Crew A" } },
    }),
    // Level 2, MEP stage: not started
    part("fd-4", "t.fd", "L2", { x: 400, y: 200 }, { constructionStageId: "st-mep" }),
    // Level 2, no stage: installed
    part("fd-5", "t.fd", "L2", { x: 5800, y: 200 }, {
      installStatus: { installed: { on: "2026-12-14", by: "Crew B" } },
    }),
    // Not placed yet: excluded from rollup counts and listed in notPlaced
    part("fd-plan", "t.fd", "L1", { x: 0, y: 0 }, { planned: { by: "test" } }),
    // Second trade (architectural walls in Shell stage across L1 and L2)
    wall("w-1", "L1", 0, 4000, {
      constructionStageId: "st-shell",
      installStatus: { installed: { on: "2026-11-10" }, inspected: { on: "2026-11-20" } },
    }),
    wall("w-2", "L2", 0, 4000, { constructionStageId: "st-shell" }),
    ...extra,
  ];
  return Object.fromEntries(els.map((e) => [e.id, e]));
}

const ALL_DAMPERS: ChecklistTemplate = {
  name: "Damper checklist",
  filter: { classes: ["mep.duct_accessory"] },
  items: ["Installed as shown", "Access door within reach"],
};

describe("checklist installStatus on read (#2286)", () => {
  it("carries each element's recorded installStatus on elements and rows", () => {
    const list = checklist(model(), ALL_DAMPERS);
    const byId = new Map(list.elements.map((e) => [e.elementId, e.installStatus]));
    expect(byId.get("fd-1")).toBe("inspected");
    expect(byId.get("fd-2")).toBe("inspected");
    expect(byId.get("fd-3")).toBe("installed");
    expect(byId.get("fd-4")).toBe("not_started");
    expect(byId.get("fd-5")).toBe("installed");
    expect(list.rows.find((r) => r.elementId === "fd-1")?.installStatus).toBe("inspected");
    expect(list.rows.find((r) => r.elementId === "fd-4")?.installStatus).toBe("not_started");
  });
});

describe("checklistRollup per level and construction stage (#2286, #2291)", () => {
  it("rolls up elements, checks, and installed/inspected counts overall, by level, by stage, and by level × stage", () => {
    const r = checklistRollup(model(), ALL_DAMPERS);
    expect(r.on).toBeNull();
    // 5 placed dampers × 2 checks = 10 checks; 4 installed (fd-1, fd-2, fd-3, fd-5), 2 inspected (fd-1, fd-2), 1 not started (fd-4)
    expect(r.overall).toEqual({
      elements: 5,
      checks: 10,
      installed: 4,
      installedOnly: 2,
      inspected: 2,
      notStarted: 1,
      notInspected: 3,
      unreadable: 0,
      percentInstalled: 80,
      percentInspected: 40,
    });
    // Levels ordered by elevation (L1 at 0 mm before L2 at 4000 mm)
    expect(r.byLevel.map((l) => [l.levelId, l.elements, l.checks, l.installed, l.inspected, l.percentInspected])).toEqual([
      ["L1", 3, 6, 3, 2, 66.7],
      ["L2", 2, 4, 1, 0, 0],
    ]);
    // Stages ordered by stage order, with unstaged (null) last
    expect(r.byStage.map((s) => [s.stageId, s.elements, s.installed, s.inspected])).toEqual([
      ["st-mep", 4, 3, 2],
      [null, 1, 1, 0],
    ]);
    // Level × stage cells
    expect(r.byLevelAndStage.map((c) => [c.levelId, c.stageId, c.elements, c.installed, c.inspected])).toEqual([
      ["L1", "st-mep", 3, 3, 2],
      ["L2", "st-mep", 1, 0, 0],
      ["L2", null, 1, 1, 0],
    ]);
    expect(r.notPlaced).toEqual(["fd-plan"]);
    expect(r.recordedAfter).toEqual([]);
    expect(r.problems).toEqual([]);
    expect(r.summary[0]).toContain("5 elements × 2 checks = 10 checks");
    expect(r.summary[1]).toMatch(/pass\/fail outcomes are not recorded/i);
  });

  it("respects the optional `on` day cutoff and lists later status steps in recordedAfter", () => {
    const r = checklistRollup(model(), ALL_DAMPERS, { on: "2026-12-20" });
    expect(r.on).toBe("2026-12-20");
    // As of 2026-12-20:
    // - fd-1: installed 12-10, inspected 12-15 -> inspected
    // - fd-2: installed 12-12, inspected 12-26 (after!) -> installed only
    // - fd-3: installed 12-28 (after!) -> not started
    // - fd-4: none -> not started
    // - fd-5: installed 12-14 -> installed only
    expect(r.overall).toEqual({
      elements: 5,
      checks: 10,
      installed: 3,
      installedOnly: 2,
      inspected: 1,
      notStarted: 2,
      notInspected: 4,
      unreadable: 0,
      percentInstalled: 60,
      percentInspected: 20,
    });
    expect(r.recordedAfter).toEqual(["fd-2", "fd-3"]);
    expect(r.summary).toContain("2 elements have a status step dated after 2026-12-20 and not counted yet.");
  });

  it("works across multiple trades (architectural walls and MEP accessories) and filters by stage/grid", () => {
    const multi: ChecklistTemplate = {
      name: "Shell & MEP walk",
      filter: { classes: ["arch.wall", "mep.duct_accessory"] },
      items: ["Plumb and secure"],
    };
    const r = checklistRollup(model(), multi, { on: "2026-12-20" });
    expect(r.overall.elements).toBe(7);
    expect(r.byStage.map((s) => [s.stageId, s.elements, s.installed, s.inspected])).toEqual([
      ["st-shell", 2, 1, 1],
      ["st-mep", 4, 2, 1],
      [null, 1, 1, 0],
    ]);

    // Narrow to MEP stage at grid crossing 1/A (fd-1, fd-2, fd-4; fd-3 is at 2/A)
    const narrowed = checklistRollup(model(), {
      ...ALL_DAMPERS,
      filter: { classes: ["mep.duct_accessory"], stages: ["MEP Rough-in"], grids: ["1/A"] },
    }, { on: "2026-12-20" });
    expect(narrowed.overall.elements).toBe(3);
    expect(narrowed.overall.installed).toBe(2);
    expect(narrowed.overall.inspected).toBe(1);
    expect(narrowed.byLevel.map((l) => [l.levelId, l.elements])).toEqual([["L1", 2], ["L2", 1]]);
  });

  it("counts unreadable installStatus records as notStarted and surfaces them in problems, and places no-level last", () => {
    const els = model([
      part("fd-bad", "t.fd", "L1", { x: 400, y: 200 }, {
        constructionStageId: "st-mep",
        installStatus: { inspected: { on: "2026-12-10" } }, // inspected without installed
      }),
      part("fd-nolevel", "t.fd", "gone", { x: 400, y: 200 }, { partition: undefined }),
    ]);
    const r = checklistRollup(els, ALL_DAMPERS);
    expect(r.overall.unreadable).toBe(1);
    expect(r.problems).toEqual([{ elementId: "fd-bad", message: "FD-BAD: it is recorded inspected but not installed" }]);
    expect(r.byLevel[r.byLevel.length - 1]?.levelId).toBeNull();
    expect(r.summary).toContain("1 element has an unreadable installed status record (counted not started); see problems.");
  });

  it("returns null percentages when no element matches, and refuses invalid options", () => {
    const empty = checklistRollup(model(), { ...ALL_DAMPERS, filter: { classes: ["mep.duct_accessory"], levels: [] } });
    expect(empty.overall.elements).toBe(0);
    expect(empty.overall.checks).toBe(0);
    expect(empty.overall.percentInstalled).toBeNull();
    expect(empty.overall.percentInspected).toBeNull();
    expect(empty.byLevel).toEqual([]);
    expect(empty.byStage).toEqual([]);
    expect(empty.summary[0]).toBe("No element matches the checklist's filter.");

    expect(checklistRollupOptionsProblem({ on: "2026-12-20" })).toBeNull();
    expect(checklistRollupOptionsProblem({ on: "12/20/2026" })).toMatch(/is not a date/);
    expect(checklistRollupOptionsProblem({ unknown: true })).toMatch(/unknown isn't a checklist rollup option/);
    expect(() => checklistRollup(model(), ALL_DAMPERS, { on: "bad" })).toThrow(/is not a date/);
  });
});

describe("kernel.checklist_rollup live calculation block (#2286)", () => {
  it("registers in the kernel calc sheets, round-trips flat options, and builds a live spec", () => {
    expect(calcSheetTemplate(CHECKLIST_ROLLUP_SHEET_ID)).toBe(CHECKLIST_ROLLUP_SHEET);
    expect(CHECKLIST_ROLLUP_SHEET.readsWholeModel).toBe(true);
    const options = checklistRollupSheetOptions({ template: ALL_DAMPERS, on: "2026-12-20" });
    expect(options.on).toBe("2026-12-20");
    expect(checklistRollupInputFromOptions(options)).toEqual({ template: ALL_DAMPERS, on: "2026-12-20" });

    const spec = checklistRollupSheetSpec({ elements: model() }, { template: ALL_DAMPERS, on: "2026-12-20" });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.template).toBe(CHECKLIST_ROLLUP_SHEET_ID);
    expect(spec.title).toContain("1 of 5 inspected (10 checks)");
    expect(spec.sections?.map((s) => s.title)).toEqual(["By level", "By construction stage", "By level and stage", "Not counted"]);
    expect(spec.sections?.[0]?.rows).toEqual([
      ["Level 1", "3", "6", "2", "1", "2", "66.7%", "33.3%"],
      ["Level 2", "2", "4", "1", "0", "2", "50%", "0%"],
    ]);

    // Build through the CalcSheetTemplateRow entry point
    const built = CHECKLIST_ROLLUP_SHEET.build({ modelId: "m", revision: 1 as Revision, elements: model(), connections: [], settings: DEFAULT_SETTINGS }, { options });
    if ("refused" in built) throw new Error(built.refused);
    expect(built.title).toBe(spec.title);
  });

  it("refuses malformed or unknown block options", () => {
    expect(checklistRollupInputFromOptions({ extra: "1" })).toEqual({ refused: expect.stringMatching(/extra is not one of them/) });
    expect(checklistRollupInputFromOptions({})).toEqual({ refused: expect.stringMatching(/needs the template/) });
    expect(checklistRollupInputFromOptions({ t0: "{bad", on: "2026-12-20" })).toEqual({ refused: expect.stringMatching(/isn't readable/) });
    expect(checklistRollupInputFromOptions({ t0: JSON.stringify(ALL_DAMPERS), on: "not-a-date" })).toEqual({ refused: expect.stringMatching(/YYYY-MM-DD/) });
  });
});
