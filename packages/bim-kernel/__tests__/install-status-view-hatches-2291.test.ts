/**
 * @jest-environment node
 *
 * #2291: Printed hatches by installed status on drawings (plans, sections, 3D)
 * and saved view installed-status filters (`ViewProps.installStatusFilter`),
 * gated by `VIEW_INSTALL_STATUS_FILTER_FEATURE` and shared consistently
 * between 2D drawings (`buildViewScene`) and live display (`viewElementDisplay`).
 */
import {
  DEFAULT_SETTINGS,
  INSTALL_STATUS_FEATURE,
  INSTALL_STATUS_HATCHES,
  VIEW_INSTALL_STATUS_FILTER_FEATURE,
  asRevision,
  buildSheetSceneFor,
  buildViewScene,
  commandSchema,
  displayContextOf,
  executeCommand,
  sceneToSvg,
  sheetDependsOn,
  viewElementDisplay,
  visibleViewLevelElements,
  withUpgradePolicy,
  type BimElement,
  type ModelState,
  type ViewElement,
} from "../src";

const ALL_FEATURES = new Set([INSTALL_STATUS_FEATURE, VIEW_INSTALL_STATUS_FILTER_FEATURE]);

function run(model: ModelState, raw: Record<string, unknown>, features: (f: string) => boolean = () => true): ModelState {
  const res = withUpgradePolicy(features, () => executeCommand(model, commandSchema.parse(raw)));
  if (!res.ok) throw new Error(`Command ${String(raw.type)} failed: ${res.error.message}`);
  return res.model;
}

/**
 * Four 3 m tall walls on Level 1 (thick 300 mm so plan cuts have plenty of hatch room),
 * plus an unstaged context wall and a grid line:
 * - w-inspected: in stage-due (finished 2027-01-15), installed + inspected
 * - w-installed: in stage-due, installed
 * - w-late: in stage-due, not started (due done by 2027-01-20 -> late)
 * - w-not-started: in stage-future (2027-02-01..2027-02-28), not started
 * - w-unreadable: in stage-future, corrupt installStatus record
 * - w-other: not in any stage and no installStatus record
 */
function buildStatusModel(): ModelState {
  let m: ModelState = { modelId: "status-hatches", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "lvl-1", name: "Level 1", elevationMm: 0 });
  const wall = (id: string, x: number) => ({
    type: "create_element",
    elementId: id,
    kind: "wall",
    levelId: "lvl-1",
    placement: { kind: "line", start: { x, y: 0 }, end: { x, y: 4000 } },
    size: { thicknessMm: 300, heightMm: 3000 },
  });
  for (const [id, x] of [
    ["w-inspected", 0],
    ["w-installed", 2500],
    ["w-late", 5000],
    ["w-not-started", 7500],
    ["w-unreadable", 10000],
    ["w-other", 12500],
  ] as const) {
    m = run(m, wall(id, x));
  }
  m = run(m, { type: "create_element", elementId: "grid-a", kind: "grid", levelId: "lvl-1", placement: { kind: "line", start: { x: -1000, y: 2000 }, end: { x: 14000, y: 2000 } }, values: { label: "A" } });
  m = run(m, { type: "add_construction_stage", stageId: "stage-due", name: "Due stage", order: 1, plannedStart: "2027-01-01", plannedFinish: "2027-01-15" });
  m = run(m, { type: "add_construction_stage", stageId: "stage-future", name: "Future stage", order: 2, plannedStart: "2027-02-01", plannedFinish: "2027-02-28" });
  m = run(m, { type: "set_construction_stage", elementIds: ["w-inspected", "w-installed", "w-late"], stageId: "stage-due" });
  m = run(m, { type: "set_construction_stage", elementIds: ["w-not-started", "w-unreadable"], stageId: "stage-future" });
  m = run(m, { type: "set_install_status", elementIds: ["w-inspected", "w-installed"], status: "installed", on: "2027-01-10", by: "Crew A" });
  m = run(m, { type: "set_install_status", elementIds: ["w-inspected"], status: "inspected", on: "2027-01-12", by: "Inspector B" });
  // Inject one unreadable status record (as a corrupt legacy/peer write would leave).
  m = {
    ...m,
    elements: {
      ...m.elements,
      "w-unreadable": { ...m.elements["w-unreadable"]!, installStatus: { installed: { on: "not-a-date" } } } as unknown as BimElement,
    },
  };
  m = run(m, { type: "create_view", viewId: "plan-1", name: "Level 1 Status", viewType: "floor_plan", props: { level: "Level 1", scale: 50 } });
  m = run(m, { type: "set_view_crop", viewId: "plan-1", crop: { min: { x: -1500, y: -1500 }, max: { x: 14500, y: 5500 } }, cropView: true });
  m = run(m, {
    type: "create_view",
    viewId: "sec-1",
    name: "Section Status",
    viewType: "section",
    props: {
      scale: 50,
      section: { start: { x: -1000, y: 2000 }, end: { x: 14000, y: 2000 }, direction: 1, depthMm: 4000 },
    },
  });
  m = run(m, {
    type: "create_3d_view",
    viewId: "v3-1",
    name: "3D Status",
    cropBox: { center: { x: 6000, y: 2000, z: 1500 }, halfSize: { x: 9000, y: 5000, z: 2500 }, rotationDeg: 0 },
    lookFrom: "south_west",
    projection: "orthographic",
    showCropBox: false,
  });
  return m;
}

interface HatchStats {
  readonly pos45: number;
  readonly neg45: number;
  readonly dashed: number;
  readonly totalThin: number;
  readonly tones: ReadonlySet<string>;
}

/** Classify thin hatch strokes emitted for `elementId` in a view scene. */
function hatchStatsOf(model: ModelState, viewId: string, elementId: string): HatchStats {
  let pos45 = 0;
  let neg45 = 0;
  let dashed = 0;
  let totalThin = 0;
  const tones = new Set<string>();
  for (const prim of buildViewScene(model, viewId, [], { traceSources: true }).scene.primitives) {
    if (prim.kind !== "line" || prim.source?.elementId !== elementId || prim.pen !== "thin") continue;
    totalThin += 1;
    tones.add(prim.tone ?? "ink");
    if (prim.dash && prim.dash.length > 0) dashed += 1;
    const dx = prim.b.x - prim.a.x;
    const dy = prim.b.y - prim.a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    if (Math.abs(Math.abs(dx) - Math.abs(dy)) <= 1e-3 * len) {
      // Paper y runs down, so model +45° has opposite-sign paper dy; track both diagonals distinctly.
      if (dx * dy < 0) pos45 += 1;
      else neg45 += 1;
    }
  }
  return { pos45, neg45, dashed, totalThin, tones };
}

describe("saved view installed-status filter & printed monochrome hatches (#2291)", () => {
  it("gates saving and duplicating installStatusFilter behind VIEW_INSTALL_STATUS_FILTER_FEATURE, validates inputs, and clears on null", () => {
    const model = buildStatusModel();
    expect(() =>
      run(model, { type: "set_view_properties", viewId: "plan-1", props: { installStatusFilter: { on: "2027-01-20" } } }, (f) => f !== VIEW_INSTALL_STATUS_FILTER_FEATURE),
    ).toThrow(/older version/);

    // Rejects invalid date and unsupported view types.
    expect(() =>
      run(model, { type: "set_view_properties", viewId: "plan-1", props: { installStatusFilter: { on: "2027-99-99" } } }),
    ).toThrow();
    const withDetail = run(model, { type: "create_view", viewId: "det-1", name: "Detail", viewType: "detail", props: { scale: 20 } });
    expect(() =>
      run(withDetail, { type: "set_view_properties", viewId: "det-1", props: { installStatusFilter: { on: "2027-01-20" } } }),
    ).toThrow(/only be saved on a plan/);

    // Saves normalized form (default "show" entries stripped).
    const saved = run(
      model,
      {
        type: "set_view_properties",
        viewId: "plan-1",
        props: {
          installStatusFilter: {
            on: "2027-01-20",
            display: { inspected: "show", installed: "halftone", not_started: "hide" },
            other: "show",
            hatch: true,
          },
        },
      },
      (f) => ALL_FEATURES.has(f),
    );
    const props = (saved.elements["plan-1"] as ViewElement).props;
    expect(props?.installStatusFilter).toEqual({
      on: "2027-01-20",
      display: { installed: "halftone", not_started: "hide" },
      hatch: true,
    });

    // Duplicate refused without feature, allowed with it.
    expect(() =>
      run(saved, { type: "duplicate_view", viewId: "plan-1", newViewId: "plan-copy" }, (f) => f !== VIEW_INSTALL_STATUS_FILTER_FEATURE),
    ).toThrow(/older version/);
    const duped = run(saved, { type: "duplicate_view", viewId: "plan-1", newViewId: "plan-copy" });
    expect((duped.elements["plan-copy"] as ViewElement).props?.installStatusFilter).toEqual(props?.installStatusFilter);

    // Null clears it cleanly.
    const cleared = run(saved, { type: "set_view_properties", viewId: "plan-1", props: { installStatusFilter: null } });
    expect((cleared.elements["plan-1"] as ViewElement).props).not.toHaveProperty("installStatusFilter");
  });

  it("renders distinct monochrome hatch patterns per status class in floor plans, sections, and 3D views", () => {
    let model = buildStatusModel();
    const filter = { on: "2027-01-20", hatch: true };
    model = run(model, { type: "set_view_properties", viewId: "plan-1", props: { installStatusFilter: filter } });
    model = run(model, { type: "set_view_properties", viewId: "sec-1", props: { installStatusFilter: filter } });
    model = run(model, { type: "set_view_properties", viewId: "v3-1", props: { installStatusFilter: filter } });

    // Check plan view: each status class has its distinct monochrome hatch; unclassed wall has none.
    const planInspected = hatchStatsOf(model, "plan-1", "w-inspected");
    const planInstalled = hatchStatsOf(model, "plan-1", "w-installed");
    const planLate = hatchStatsOf(model, "plan-1", "w-late");
    const planNotStarted = hatchStatsOf(model, "plan-1", "w-not-started");
    const planUnreadable = hatchStatsOf(model, "plan-1", "w-unreadable");
    const planOther = hatchStatsOf(model, "plan-1", "w-other");

    // Inspected: crosshatch (both +45° and -45°, solid).
    expect(planInspected.pos45).toBeGreaterThan(5);
    expect(planInspected.neg45).toBeGreaterThan(5);
    expect(planInspected.dashed).toBe(0);

    // Installed: single +45° diagonal (solid).
    expect(planInstalled.pos45).toBeGreaterThan(5);
    expect(planInstalled.neg45).toBe(0);
    expect(planInstalled.dashed).toBe(0);

    // Late: tight -45° reverse diagonal (solid).
    expect(planLate.neg45).toBeGreaterThan(5);
    expect(planLate.pos45).toBe(0);
    expect(planLate.dashed).toBe(0);

    // Not started: dots (dashed stipple, no diagonals).
    expect(planNotStarted.dashed).toBeGreaterThan(5);
    expect(planNotStarted.pos45).toBe(0);
    expect(planNotStarted.neg45).toBe(0);

    // Unreadable: acoustic (dashed crosshatch: both diagonals + dashed).
    expect(planUnreadable.pos45).toBeGreaterThan(5);
    expect(planUnreadable.neg45).toBeGreaterThan(5);
    expect(planUnreadable.dashed).toBeGreaterThan(10);

    // Unclassed element gets no status hatch strokes.
    expect(planOther.pos45).toBe(0);
    expect(planOther.neg45).toBe(0);
    expect(planOther.dashed).toBe(0);

    // Section view cuts every wall: verify distinct monochrome hatches appear in section too!
    const secInspected = hatchStatsOf(model, "sec-1", "w-inspected");
    const secInstalled = hatchStatsOf(model, "sec-1", "w-installed");
    const secLate = hatchStatsOf(model, "sec-1", "w-late");
    expect(secInspected.pos45).toBeGreaterThan(3);
    expect(secInspected.neg45).toBeGreaterThan(3);
    expect(secInstalled.pos45).toBeGreaterThan(3);
    expect(secInstalled.neg45).toBe(0);
    expect(secLate.neg45).toBeGreaterThan(3);
    expect(secLate.pos45).toBe(0);

    // 3D view also hatches seen faces by status class (no isometric box edge runs at ±45°)!
    const v3Inspected = hatchStatsOf(model, "v3-1", "w-inspected");
    const v3Other = hatchStatsOf(model, "v3-1", "w-other");
    expect(v3Inspected.pos45).toBeGreaterThan(5);
    expect(v3Inspected.neg45).toBeGreaterThan(5);
    expect(v3Other.pos45).toBe(0);
    expect(v3Other.neg45).toBe(0);

    // SVG stays monochrome (no theme status colours on paper).
    const svg = sceneToSvg(buildViewScene(model, "plan-1").scene);
    expect(svg).toContain("<line");
    expect(svg).not.toMatch(/#(?:15803d|1d4ed8|b91c1c|64748b|a16207)/i);

    // Disabling hatch (`hatch: false`) suppresses status hatches completely.
    const noHatch = run(model, { type: "set_view_properties", viewId: "plan-1", props: { installStatusFilter: { on: "2027-01-20", hatch: false } } });
    expect(hatchStatsOf(noHatch, "plan-1", "w-inspected").pos45).toBe(0);
    expect(hatchStatsOf(noHatch, "plan-1", "w-late").neg45).toBe(0);

    // Every status class has a defined label in INSTALL_STATUS_HATCHES.
    expect(Object.keys(INSTALL_STATUS_HATCHES).sort()).toEqual(["inspected", "installed", "late", "not_started", "unreadable"]);
  });

  it("applies saved status hide/halftone filters consistently across live display and 2D drawings while keeping grids", () => {
    let model = buildStatusModel();
    model = run(model, {
      type: "set_view_properties",
      viewId: "plan-1",
      props: {
        installStatusFilter: {
          on: "2027-01-20",
          display: { inspected: "halftone", not_started: "hide" },
          other: "hide",
          hatch: true,
        },
      },
    });
    const view = model.elements["plan-1"] as ViewElement;

    // 1. Live display resolver (shared by 3D viewer via liveDisplayOf and visibleViewLevelElements).
    const live = viewElementDisplay(model, displayContextOf(view), view);
    expect(live(model.elements["w-inspected"]!)).toEqual({ visible: true, halftone: true, dashed: false });
    expect(live(model.elements["w-late"]!)).toEqual({ visible: true, halftone: false, dashed: false });
    expect(live(model.elements["w-not-started"]!)).toEqual({ visible: false, halftone: false, dashed: false });
    expect(live(model.elements["w-other"]!)).toEqual({ visible: false, halftone: false, dashed: false });
    // Context datums (grids) remain visible even when `other: "hide"`.
    expect(live(model.elements["grid-a"]!).visible).toBe(true);

    const visibleIds = new Set<string>(visibleViewLevelElements(model, view).map((e) => String(e.id)));
    expect(visibleIds.has("w-inspected")).toBe(true);
    expect(visibleIds.has("w-late")).toBe(true);
    expect(visibleIds.has("w-not-started")).toBe(false);
    expect(visibleIds.has("w-other")).toBe(false);
    expect(visibleIds.has("grid-a")).toBe(true);

    // 2. 2D printed drawing matches live display identically.
    const drawn = buildViewScene(model, "plan-1", [], { traceSources: true }).scene.primitives;
    const drawnOwners = new Set(drawn.map((p) => p.source?.elementId).filter(Boolean));
    expect(drawnOwners.has("w-inspected")).toBe(true);
    expect(drawnOwners.has("w-late")).toBe(true);
    expect(drawnOwners.has("w-not-started")).toBe(false);
    expect(drawnOwners.has("w-other")).toBe(false);
    // Inspected hatch strokes are drawn in halftone tone.
    expect([...hatchStatsOf(model, "plan-1", "w-inspected").tones]).toEqual(["halftone"]);
    expect([...hatchStatsOf(model, "plan-1", "w-late").tones]).toEqual(["ink"]);
  });

  it("invalidates a sheet holding a status-filtered view when a stage or install status changes", () => {
    let model = buildStatusModel();
    model = run(model, { type: "set_view_properties", viewId: "plan-1", props: { installStatusFilter: { on: "2027-01-20", hatch: true } } });
    model = run(model, { type: "create_sheet", sheetId: "sh-1", number: "A-101", name: "STATUS PLAN", titleBlock: "ansi_b_mutinybim" });
    model = run(model, { type: "place_viewport", viewportId: "vp-1", sheetId: "sh-1", viewId: "plan-1", center: { x: 180, y: 140 }, scale: 100 });

    const depends = sheetDependsOn(model, "sh-1");
    expect(depends("stage-due", model.elements["stage-due"])).toBe(true);
    expect(depends("w-late", model.elements["w-late"])).toBe(true);

    const before = sceneToSvg(buildSheetSceneFor(model, "sh-1", { projectName: "Status Test" }));
    const afterModel = run(model, { type: "set_install_status", elementIds: ["w-late"], status: "installed", on: "2027-01-18", by: "Crew A" });
    const after = sceneToSvg(buildSheetSceneFor(afterModel, "sh-1", { projectName: "Status Test" }));
    expect(after).not.toBe(before);
  });
});
