import {
  DEFAULT_SETTINGS,
  buildSheetSceneFor,
  buildViewScene,
  planCommit,
  withUpgradePolicy,
  type Command,
  type ModelState,
  type PartTypeDefinition,
} from "../src";
import { withoutHiddenLines } from "../src/drawing/proof-viewports";

let seq = 0;
function runAll(model: ModelState, cmds: readonly Command[]): ModelState {
  let cur = model;
  for (const cmd of cmds) {
    const res = withUpgradePolicy(
      () => true,
      () =>
        planCommit(
          cur,
          [],
          { idempotencyKey: `pr-${++seq}`, baseRevision: cur.revision, actor: { id: "tester", name: "Tester", kind: "human" }, command: cmd },
          () => "2026-11-22T00:00:00.000Z",
        ),
    );
    if (!res.ok) throw new Error(`${cmd.type}: ${res.error.code} — ${res.error.message}`);
    cur = res.model;
  }
  return cur;
}

const TEST_TERMINAL: PartTypeDefinition = {
  familyName: "Ceiling Diffuser",
  typeName: "Test 24x24 Ceiling Terminal",
  category: "air_terminal",
  typeParams: [],
  instanceParams: [],
  typeValues: {},
  connectors: [{ id: "neck", label: "Neck", domain: "duct", systemKind: "supply_air", shape: "round", position: [0, 0, 150], direction: [0, 0, 1], diameter: 200 }],
  geometry: [{ kind: "box", center: [0, 0, 75], size: [610, 610, 150] }],
  symbol: [
    { kind: "rect", center: [0, 0], size: [610, 610], fill: "mask", pen: "medium" },
    { kind: "line", from: [-305, -305], to: [305, 305], pen: "thin" },
    { kind: "line", from: [-305, 305], to: [305, -305], pen: "thin" },
  ],
  tagFields: ["mark"],
  source: { kind: "builtin", libraryVersion: "1.0.0" },
};

describe("Floor plan vs RCP hidden-line depth ordering (looking down vs looking up)", () => {
  function crossing(visualStyle: "hidden_line" | "shaded_edges" = "hidden_line"): ModelState {
    const m: ModelState = { modelId: "m-depth", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    return runAll(m, [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
      { type: "save_part_types", types: [{ typeId: "pt-term", definition: TEST_TERMINAL }] },
      // Ceiling terminal at 9'-6" (2896 mm, top 3046 mm) right at (3000, 3000)
      { type: "place_part", partId: "term-1", typeId: "pt-term", levelId: "L1", position: { x: 3000, y: 3000 }, offsetMm: 2896, mark: "SD-1" },
      // Overhead 16"x10" duct passing directly ABOVE the terminal at 10'-8" (3251 mm, 3124..3378 mm)
      {
        type: "route_run",
        idPrefix: "sa-over",
        levelId: "L1",
        domain: "duct",
        size: { shape: "rect", width: 406, height: 254 },
        elevationMm: 3251,
        system: { id: "sys-sa", kind: "supply_air", name: "Supply Air" },
        points: [
          { x: 1000, y: 3000 },
          { x: 5000, y: 3000 },
        ],
      },
      {
        type: "create_view",
        viewId: "v-floor",
        name: "L1 Floor Plan",
        viewType: "floor_plan",
        crop: { min: { x: 0, y: 0 }, max: { x: 6000, y: 6000 } },
        props: { level: "Level 1", scale: 48, visualStyle },
      },
      {
        type: "create_view",
        viewId: "v-rcp",
        name: "L1 RCP",
        viewType: "ceiling_plan",
        crop: { min: { x: 0, y: 0 }, max: { x: 6000, y: 6000 } },
        props: { level: "Level 1", scale: 48, visualStyle },
      },
    ]);
  }

  test.each(["v-floor", "v-rcp"])("%s retains the duct solid for shaded fills only", (viewId) => {
    // Count actual solids kept by owner, independent of GC timing and machine size.
    function keepsDuct(model: ModelState): boolean {
      const set = jest.spyOn(Map.prototype, "set");
      try {
        buildViewScene(model, viewId);
        return set.mock.calls.some(([id, body]) => id === "sa-over-s1" && body?.owner === id && Array.isArray(body.pieces));
      } finally {
        set.mockRestore();
      }
    }
    expect(keepsDuct(crossing("shaded_edges"))).toBe(true);
    expect(keepsDuct(crossing())).toBe(false);
  });

  test("overhead run occludes lower ceiling terminal in floor_plan, while ceiling terminal occludes overhead run in ceiling_plan", () => {
    const m = crossing();
    const floorScene = buildViewScene(m, "v-floor");
    const rcpScene = buildViewScene(m, "v-rcp");
    expect(floorScene).not.toBeNull();
    expect(rcpScene).not.toBeNull();

    // In floor_plan (looking down), the terminal's white mask fill draws BEFORE the overhead duct lines
    // so the higher duct is never erased by the lower terminal.
    const floorPrims = floorScene!.scene.primitives;
    const floorMaskIdx = floorPrims.findIndex((p) => p.kind === "fill" && p.grey === 1);
    const floorLastLineIdx = floorPrims.reduce((acc, p, i) => (p.kind === "line" ? i : acc), -1);
    expect(floorMaskIdx).toBeGreaterThanOrEqual(0);
    expect(floorLastLineIdx).toBeGreaterThan(floorMaskIdx);

    // In ceiling_plan (looking up), the lower ceiling terminal is closer to the eye than the plenum duct,
    // so the terminal's white mask fill draws AFTER the overhead duct lines (occluding the plenum duct).
    const rcpPrims = rcpScene!.scene.primitives;
    const rcpFirstLineIdx = rcpPrims.findIndex((p) => p.kind === "line");
    const rcpMaskIdx = rcpPrims.reduce((acc, p, i) => (p.kind === "fill" && p.grey === 1 ? i : acc), -1);
    expect(rcpFirstLineIdx).toBeGreaterThanOrEqual(0);
    expect(rcpMaskIdx).toBeGreaterThan(rcpFirstLineIdx);
  });
});

describe("double-line rise symbols in hidden-line floor plans", () => {
  function plan(shape: "round" | "rect" | "roundTap", crossing: boolean | "half" = false) {
    const m: ModelState = { modelId: "rise", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
    const duct = { type: "route_run", levelId: "L1", domain: "duct", system: { id: "ea", kind: "exhaust_air", name: "Exhaust air" } } as const;
    const commands: Command[] = [
      { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    ];
    if (shape === "roundTap") {
      // A same-size top branch gets a smaller neck and a transition before
      // the full-size riser. Leave its top open, with no elbow covering it.
      const size = { shape: "round", diameter: 200 } as const;
      commands.push(
        { ...duct, idPrefix: "trunk", elevationMm: 1200, size, points: [{ x: 500, y: 3000 }, { x: 5500, y: 3000 }] },
        { ...duct, idPrefix: "rise", elevationMm: 2400, size, riseStyle: "vertical",
          from: { kind: "run_branch", segmentId: "trunk-s1", face: "top" },
          points: [{ x: 3000, y: 3000 }, { x: 3000, y: 5300 }] },
      );
    } else {
      commands.push({
        ...duct, idPrefix: "rise", elevationMm: 1200, riseStyle: "vertical",
        size: shape === "round" ? { shape, diameter: 200 } : { shape, width: 200, height: 200 },
        points: [{ x: 500, y: 3000 }, { x: 3000, y: 3000 }, { x: 3000, y: 3000, elevationMm: 2400 }],
      });
    }
    if (crossing) {
      const x = crossing === "half" ? 3250 : 3000;
      commands.push({
        ...duct, idPrefix: "over", elevationMm: 3000, size: { shape: "rect", width: 500, height: 200 },
        points: [{ x, y: 500 }, { x, y: 5500 }],
      });
    }
    commands.push({
      type: "create_view", viewId: "floor", name: "Plan", viewType: "floor_plan",
      crop: { min: { x: 0, y: 0 }, max: { x: 6000, y: 6000 } },
      props: { level: "Level 1", scale: 48, visualStyle: "hidden_line" },
    });
    let model = runAll(m, commands);
    if (shape === "roundTap") {
      const pieces = Object.values(model.elements).filter(el => el.id.startsWith("rise-"));
      expect(pieces.some(el => el.kind === "run_fitting" && el.fittingType === "transition")).toBe(true);
      const turn = pieces.filter(el => el.kind === "run_fitting" ? el.fittingType === "elbow" : el.kind === "run_segment" && el.start.z === el.end.z);
      model = runAll(model, [{ type: "delete_elements", ids: turn.map(el => el.id), policy: "disconnect" }]);
    }
    // Print Proof skips occluded linework, but must keep the same exposed
    // vector rims as the full drawing. Draw the proof first to avoid cache reuse.
    const sheet = runAll(model, [
      { type: "create_sheet", sheetId: "sheet", number: "M-201", name: "Rises" },
      { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "floor", center: { x: 300, y: 250 } },
    ]);
    const proof = buildSheetSceneFor(sheet, "sheet", { projectName: "Rises", [withoutHiddenLines]: true });
    const full = buildSheetSceneFor(sheet, "sheet", { projectName: "Rises" });
    expect(proof.primitives.filter(p => p.kind !== "line")).toEqual(full.primitives.filter(p => p.kind !== "line"));
    const { primitives: prims, paper } = buildViewScene(model, "floor")!.scene;
    const mask = prims.reduce((last, p, i) => p.kind === "fill" && p.grey === 1 ? i : last, -1);
    expect(mask).toBeGreaterThanOrEqual(0);
    // The rise is at the centre of the crop. Count just its interior strokes on top of the masks.
    const inside = (v: { x: number; y: number }) => Math.max(Math.abs(v.x - paper.x / 2), Math.abs(v.y - paper.y / 2)) <= 100 / 48 + 1e-6;
    const ink = prims.slice(mask + 1);
    return {
      rim: ink.filter(p => p.kind === "circle" && inside(p.at)),
      strokes: ink.filter(p => p.kind === "line" && p.pen === "thin" && inside(p.a) && inside(p.b) && !p.dash),
    };
  }

  it("prints the round rim and both arcs of the S above the connected leg", () => {
    const { rim, strokes } = plan("round");
    expect(rim).toHaveLength(1);
    expect(strokes).toHaveLength(20);
  });

  it("sees past a top tap's own transition and still respects a higher crossing", () => {
    const { rim, strokes } = plan("roundTap");
    expect(rim).toHaveLength(1);
    expect(strokes).toHaveLength(20);
    expect(plan("roundTap", true)).toEqual({ rim: [], strokes: [] });
    // Only half of the S remains to the left of the crossing's edge.
    const half = plan("roundTap", "half");
    expect(half.rim).toHaveLength(0);
    expect(half.strokes).toHaveLength(10);
  });

  it("prints the diagonal and three hatch lines of a rectangular rise", () => {
    expect(plan("rect").strokes).toHaveLength(4);
  });

  it("still hides the rise under an unrelated higher duct", () => {
    expect(plan("round", true)).toEqual({ rim: [], strokes: [] });
  });
});

describe("an opaque fixture below a service", () => {
  function draw(detail: "coarse" | "fine", visualStyle: "wireframe" | "hidden_line", elevationMm = 2700, y = 3000, mixed = false) {
    const fixture: PartTypeDefinition = {
      ...TEST_TERMINAL, familyName: "Basin", typeName: "Basin", category: "plumbing_fixture", connectors: [],
    };
    let m = runAll({ modelId: "overhead", revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
      { type: "create_level", levelId: "L1", name: "Ground", elevationMm: 0 },
      { type: "save_part_types", types: [{ typeId: "basin", definition: fixture }] },
      { type: "place_part", partId: "low", typeId: "basin", levelId: "L1", position: { x: 3000, y: 3000 }, offsetMm: 700 },
      { type: "route_run", idPrefix: "run", levelId: "L1", domain: "pipe",
        size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
        elevationMm, system: { id: "water", kind: "domestic_cold_water", name: "Water" },
        points: [{ x: 1000, y }, { x: 5000, y }] },
      { type: "create_view", viewId: "plan", name: "Ground", viewType: "floor_plan",
        crop: { min: { x: 0, y: 0 }, max: { x: 6000, y: 6000 } },
        props: { level: "Ground", scale: 48, detailLevel: detail, visualStyle, showLineCodes: false, hiddenCategories: ["part_marks", "run_labels"] } },
      { type: "create_sheet", sheetId: "sheet", number: "P-101", name: "Water" },
      { type: "place_viewport", viewportId: "vp", sheetId: "sheet", viewId: "plan", center: { x: 300, y: 250 } },
    ]);
    if (mixed) m = runAll(m, [{
      type: "route_run", idPrefix: "lower", levelId: "L1", domain: "pipe",
      size: { shape: "pipe", nominalMm: 25.4, material: "copper" },
      elevationMm: 300, system: { id: "other", kind: "domestic_hot_water", name: "Other" },
      points: [{ x: 1000, y: 3200 }, { x: 5000, y: 3200 }],
    }]);
    const view = buildViewScene(m, "plan", [], { traceSources: true }).scene.primitives;
    const sheet = buildSheetSceneFor(m, "sheet", { projectName: "Test" }).primitives;
    return [view, sheet].map(prims => {
      const mask = prims.findIndex(p => p.kind === "fill" && p.grey === 1 && Math.abs(Math.max(...p.points.map(q => q.x)) - Math.min(...p.points.map(q => q.x)) - 610 / 48) < 0.01);
      expect(mask).toBeGreaterThanOrEqual(0);
      if (prims === view) expect(prims[mask]?.source?.elementId).toBe("low");
      const edges = prims.filter(p => p.kind === "line" && Math.abs(Math.abs(p.a.x - p.b.x) - 4000 / 48) < 0.01);
      const above = edges.filter(e => prims.indexOf(e) > mask);
      if (mixed && prims === view) expect(above.map(e => e.source?.elementId)).toEqual(["run-s1"]);
      return { total: edges.length, afterMask: above.length };
    });
  }

  describe.each(["hidden_line", "wireframe"] as const)("%s floor plan", style => {
    it.each(["coarse", "fine"] as const)("keeps the %s pipe visible above the mask on screen and paper", detail => {
      const count = detail === "coarse" ? 1 : 2;
      for (const scene of draw(detail, style)) expect(scene).toEqual({ total: count, afterMask: count });
    });

    it("keeps the mask above a lower pipe", () => {
      for (const scene of draw("coarse", style, 300)) expect(scene.afterMask).toBe(0);
    });

    it("shows only the upper pipe across a mask that also covers a lower pipe", () => {
      for (const scene of draw("coarse", style, 2700, 3000, true)) {
        expect(scene.afterMask).toBe(1);
        if (style === "wireframe") expect(scene.total).toBe(2);
      }
    });

    it("leaves an unrelated mask in its original position", () => {
      for (const scene of draw("coarse", style, 2700, 3600)) expect(scene).toEqual({ total: 1, afterMask: 0 });
    });
  });
});
