/**
 * @jest-environment node
 *
 * A metric model shows metric where the kernel prints a length for a person
 * to read: sheet dimensions, view dimensions, the ceiling height tag, the v1
 * duct and pipe schedule cells, and a v2 schedule that names no display
 * profile (survey gaps 1-6, #659). The same model left in feet and inches
 * prints exactly as it did. Stored values, schedule headings and the v1
 * schedule profile do not change.
 */
import { PROFILE_METRIC_MM, PROFILE_US_FEET_INCHES } from "@permitzip/bim-units";
import {
  asElementId,
  buildSheetScene,
  buildSheetSceneFor,
  commandSchema,
  DEFAULT_SETTINGS,
  demoSheetDefinition,
  evaluateSchedule,
  executeCommand,
  exampleFloorDrain,
  pitchText,
  scheduleV2Paper,
  tagLines,
  withUpgradePolicy,
  type Dimension,
  type ModelState,
  type Primitive,
  type ScheduleDefinitionV2,
} from "../src";
import { scheduleProfile, scheduleV1ToV2 } from "../src/schedules/engine";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { threeStoreyStack } from "./fixtures/three-storey-stack";

const FT = 304.8;

function run(model: ModelState, command: Record<string, unknown> & { type: string }): ModelState {
  const r = executeCommand(model, commandSchema.parse(command));
  if (!r.ok) throw new Error(`${command.type} refused: ${r.error.message}`);
  return { ...r.model, revision: (model.revision + 1) as ModelState["revision"] };
}

const metric = (m: ModelState): ModelState => run(m, { type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });

const texts = (prims: readonly Primitive[]): string[] => prims.flatMap((p) => (p.kind === "text" ? [p.text] : []));

/** Two drains 12'-6" (3 810 mm) apart on Level 1. */
function twoDrains(): ModelState {
  let m: ModelState = { modelId: "metric-display", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  m = run(m, { type: "place_part", partId: "fd-1", typeId: "test.drain", partType: exampleFloorDrain(), levelId: "L1", discipline: "plumbing", position: { x: 0, y: 0 }, mark: "FD-1" });
  m = run(m, { type: "place_part", partId: "fd-2", typeId: "test.drain", levelId: "L1", discipline: "plumbing", position: { x: 12.5 * FT, y: 0 }, mark: "FD-2" });
  return m;
}

/** One 12'-6" (3 810 mm) supply duct. */
function duct(): ModelState {
  let m: ModelState = { modelId: "metric-duct", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  return run(m, {
    type: "route_run", idPrefix: "trunk", levelId: "lvl-1", domain: "duct", size: { shape: "rect", width: 14 * 25.4, height: 10 * 25.4 }, elevationMm: 10 * FT,
    system: { id: "sys-sa", kind: "supply_air", name: "Supply Air 1" }, points: [{ x: 0, y: 0 }, { x: 12.5 * FT, y: 0 }],
  });
}

describe("gap 1: a sheet dimension (buildSheetScene)", () => {
  const def = { ...demoSheetDefinition(), dimensions: [{ id: "d-1", from: { elementId: "fd-1", ref: "insertion" as const }, to: { elementId: "fd-2", ref: "insertion" as const }, axis: "x" as const, offsetMm: -14 }] };

  it("prints millimetres on a metric model", () => {
    const scene = buildSheetScene(metric(twoDrains()), def);
    expect(scene.dimensions[0]).toMatchObject({ id: "d-1", text: "3 810 mm", orphaned: false });
    expect(scene.dimensions[0]!.valueMm).toBeCloseTo(3810);
    expect(texts(scene.primitives)).toContain("3 810 mm");
  });

  it("still prints feet and inches to 1/2\" on an imperial model", () => {
    const scene = buildSheetScene(twoDrains(), def);
    expect(scene.dimensions[0]!.text).toBe(`12'-6"`);
  });
});

describe("gap 2: a view dimension (drawLinearDimension)", () => {
  /** The drains on a plan placed on a sheet, with a model dimension between them and a drafted one beside it. */
  function planWithDimensions(): ModelState {
    let m = twoDrains();
    m = run(m, { type: "create_view", viewId: "v-plan", name: "Level 1", viewType: "floor_plan", props: { level: "Level 1", scale: 48 }, crop: { min: { x: -5 * FT, y: -10 * FT }, max: { x: 30 * FT, y: 15 * FT } } });
    m = run(m, { type: "create_sheet", sheetId: "s-1", number: "A-101", name: "Plan" });
    m = run(m, { type: "place_viewport", viewportId: "vp-1", sheetId: "s-1", viewId: "v-plan", center: { x: 300, y: 250 } });
    // A drafted dimension with no dimension spec: 20'-0" (6 096 mm) between two points in the view.
    m = run(m, { type: "add_drawing_item", itemId: "dd-1", ownerId: "v-plan", shape: "dimension", points: [{ x: 0, y: 8 * FT }, { x: 20 * FT, y: 8 * FT }] });
    const fd1 = m.elements["fd-1"]!;
    const dim: Dimension = { id: asElementId("dim-1"), kind: "dimension", version: 1, authoredRev: {}, partition: fd1.partition, aId: asElementId("fd-1"), bId: asElementId("fd-2"), offset: -600, valueMm: 12.5 * FT };
    return { ...m, elements: { ...m.elements, "dim-1": dim } };
  }

  const sheetTexts = (m: ModelState) => texts(buildSheetSceneFor(m, "s-1", { projectName: "Metric display" }).primitives);

  it("prints millimetres on a metric model, for a model dimension and a drafted one", () => {
    const printed = sheetTexts(metric(planWithDimensions()));
    expect(printed).toContain("3 810 mm");
    expect(printed).toContain("6 096 mm");
    expect(printed).not.toContain(`12'-6"`);
    expect(printed).not.toContain(`20'-0"`);
  });

  it("still prints feet and inches on an imperial model", () => {
    const printed = sheetTexts(planWithDimensions());
    expect(printed).toContain(`12'-6"`);
    expect(printed).toContain(`20'-0"`);
    expect(printed).not.toContain("3 810 mm");
  });
});

describe("gap 3: a ceiling height tag", () => {
  function ceiling(): ModelState {
    // Ceilings need a model server that stores them: this one does.
    return withUpgradePolicy(
      () => true,
      () => {
        let m: ModelState = { modelId: "metric-ceiling", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
        m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
        return run(m, { type: "create_ceiling", ceilings: [{ ceilingId: "clg-1", levelId: "L1", outline: [{ x: 0, y: 0 }, { x: 4000, y: 0 }, { x: 4000, y: 3000 }, { x: 0, y: 3000 }], heightMm: 9 * FT }] });
      },
    );
  }
  const spec = { elementId: "clg-1", template: "mark", leader: false } as const;

  it("prints millimetres on a metric model", () => {
    expect(tagLines(metric(ceiling()), spec)).toEqual(["2 743 mm"]);
  });

  it(`still prints feet and inches on an imperial model (9'-0")`, () => {
    expect(tagLines(ceiling(), spec)).toEqual([`9'-0"`]);
  });
});

describe("gaps 4 and 5: the v1 duct and pipe schedule cells", () => {
  const ductDef = { category: "duct", columns: [{ field: "length" }] } as const;
  const pipeDef = { category: "pipe", columns: [{ field: "size" }, { field: "outside_size" }, { field: "length" }] } as const;

  function withStack(): ModelState {
    let m = createDemoModel();
    for (const c of threeStoreyStack().setup) m = run(m, c as Record<string, unknown> & { type: string });
    return m;
  }

  it("prints a duct's length in millimetres on a metric model; the heading stays LENGTH", () => {
    const imperial = evaluateSchedule(duct(), ductDef);
    const shown = evaluateSchedule(metric(duct()), ductDef);
    expect(shown.headings).toEqual(["LENGTH"]);
    expect(shown.headings).toEqual(imperial.headings);
    expect(shown.rows).toEqual([["3 810 mm"]]);
  });

  it("prints a pipe's length and outside size in millimetres and its nominal size as DN on a metric model", () => {
    const imperial = evaluateSchedule(withStack(), pipeDef);
    const shown = evaluateSchedule(metric(withStack()), pipeDef);
    expect(shown.headings).toEqual(imperial.headings);
    expect(shown.rows.length).toBeGreaterThan(0);
    shown.rows.forEach(([size, od, length], i) => {
      // The same pipe, named in DN (ISO 6708): 3" PVC is DN80 PVC.
      expect(imperial.rows[i]![0]).toMatch(/^\S+" /);
      expect(size).toMatch(/^DN\d+ /);
      expect(size!.replace(/^DN\d+/, "")).toBe(imperial.rows[i]![0]!.replace(/^\S+"/, ""));
      expect(od).toMatch(/^\d+ mm$/);
      expect(length).toMatch(/^\d{1,3}( \d{3})* mm$/);
    });
  });

  it("still prints feet and inches and decimal inches on an imperial model", () => {
    expect(evaluateSchedule(duct(), ductDef).rows).toEqual([[`12'-6"`]]);
    for (const [, od, length] of evaluateSchedule(withStack(), pipeDef).rows) {
      expect(od).toMatch(/^\d+(\.\d+)?"$/);
      expect(length).toMatch(/^\d+'-\d+"$/);
    }
  });
});

describe("gap 6: a v2 schedule that names no display profile", () => {
  const def: ScheduleDefinitionV2 = {
    name: "Run lengths",
    source: { kind: "classes", classes: ["mep.duct"], includeSubclasses: true },
    columns: [{ id: "length", kind: "field", path: "length" }],
    filters: [],
    sort: [],
    groups: [],
    grandTotals: false,
    itemize: true,
    presentation: { kind: "list" },
    display: { textSizeMm: 2.5, emptyText: "NONE" },
  };

  it("falls back to the model's units; a profile the schedule names still wins, and a v1 schedule keeps the v1 profile", () => {
    expect(scheduleProfile(def)).toBe(PROFILE_US_FEET_INCHES);
    expect(scheduleProfile(def, "imperial")).toBe(PROFILE_US_FEET_INCHES);
    expect(scheduleProfile(def, "metric")).toBe(PROFILE_METRIC_MM);
    expect(scheduleProfile({ ...def, display: { ...def.display, profile: PROFILE_US_FEET_INCHES.id } }, "metric")).toBe(PROFILE_US_FEET_INCHES);
    const v1 = scheduleV1ToV2({ category: "duct", columns: [{ field: "length" }] });
    expect(scheduleProfile(v1, "metric")).toBe(scheduleProfile(v1, "imperial"));
  });

  const printed = (m: ModelState) => {
    const paper = scheduleV2Paper(m, def);
    if (paper.kind !== "list") throw new Error("expected a list schedule");
    return { headings: paper.table.evaluated.headings, rows: paper.table.evaluated.rows };
  };

  it("prints the stored flex path in both versions of a duct schedule", () => {
    const m = metric(duct());
    const segment = m.elements["trunk-s1"];
    if (segment?.kind !== "run_segment") throw new Error("missing duct");
    // Two 500 mm legs measured in 3D, with the midpoint 300 mm below the ends.
    const flex = {
      ...segment, size: { shape: "round" as const, diameter: 200 },
      end: { ...segment.start, x: 800 },
      flex: { path: [{ ...segment.start, x: 400, z: segment.start.z - 300 }] },
    };
    const model = { ...m, elements: { ...m.elements, [segment.id]: flex } };
    expect(evaluateSchedule(model, { category: "duct", columns: [{ field: "length" }] }).rows).toEqual([["1 000 mm"]]);
    expect(printed(model).rows).toEqual([["1 000 mm"]]);
  });

  it("prints millimetres on a metric model", () => {
    expect(printed(metric(duct()))).toEqual({ headings: ["LENGTH"], rows: [["3 810 mm"]] });
  });

  it("still prints feet and inches on an imperial model", () => {
    expect(printed(duct())).toEqual({ headings: ["LENGTH"], rows: [[`12'-6"`]] });
  });
});

describe("how steep a roof or ceiling is", () => {
  it.each([
    [6 / 12, "6 in 12", "26.6°"],
    [Math.tan(Math.PI / 6), "6.9 in 12", "30°"],
    [2 / 12, "2 in 12", "9.5°"],
    // Under 2 in 12 a slope is a fall, printed as a sloped floor, a drain or a roof that falls to drains prints it.
    [1.9 / 12, "1.9 in 12", "15.83%"],
    [0.1666, "2 in 12", "16.66%"],
    // Choose percent or degrees from the actual rise before rounding for display.
    [0.16666, "2 in 12", "16.67%"],
    [0.25 / 12, "0.25 in 12", "2.08%"],
    [0.375 / 12, "0.375 in 12", "3.13%"],
    [0.0625 / 12, "0.0625 in 12", "0.52%"],
    [0.02, "0.2 in 12", "2%"],
    [0, "0 in 12", "0%"],
  ])("prints a rise of %d as %s, and as %s in a metric model", (rise, imperial, metricText) => {
    expect(pitchText(rise)).toBe(imperial);
    expect(pitchText(rise, "metric")).toBe(metricText);
  });
});
