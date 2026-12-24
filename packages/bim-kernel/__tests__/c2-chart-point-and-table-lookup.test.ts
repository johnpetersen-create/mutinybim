/**
 * @jest-environment node
 *
 * Shared kernel foundations for add-on charts (`CHART_KIND_POINT`) and
 * 1D/2D piecewise-linear lookup tables (`lookupTable1D`, `lookupTable2D`).
 */
import {
  CHART_KIND_POINT,
  DEFAULT_SETTINGS,
  asRevision,
  buildSheetBaseScene,
  chartKind,
  chartKinds,
  chartPrimitives,
  commandSchema,
  evaluateFigure,
  executeCommand,
  figurePrimitives,
  installModelSetupHost,
  lookupTable1D,
  lookupTable2D,
  planCommit,
  withUpgradePolicy,
  type ChartKind,
  type Command,
  type ModelState,
} from "../src";
import { estimateTextWidthMm } from "../src/drawing/table-blocks";
import { PackSet, bindModelPacks, contribute, definePack, unbindModelPacks, withPackSet } from "../src/packs";

function emptyModel(): ModelState {
  return {
    modelId: "chart-point-test",
    revision: asRevision(0),
    settings: DEFAULT_SETTINGS,
    elements: {},
    connections: [],
  };
}

describe("CHART_KIND_POINT (kernel.chart_kind)", () => {
  it("refreshes a sheet chart when its source view changes without a viewport", () => {
    const kind: ChartKind = {
      id: "sample.energy",
      label: "Annual energy",
      evaluate(model) {
        const source = model.elements["months"];
        if (source?.kind !== "view") return { reason: "Missing source" };
        const axis = { label: "Units", min: 0, max: 1, step: 1 };
        return { title: source.name, x: axis, y: axis, series: [], markers: [] };
      },
    };
    const pack = definePack(
      { id: "sample", version: "1.0.0", kernel: "^1.0.0", name: "Sample" },
      [contribute(CHART_KIND_POINT, [kind])],
    );
    withPackSet(PackSet.create([pack]), () => {
      let model = emptyModel();
      function edit(command: Command) {
        const result = planCommit(model, [], {
          idempotencyKey: `chart-${model.revision}`, baseRevision: model.revision,
          actor: { id: "author", name: "Author", kind: "human" }, command,
        });
        if (!result.ok) throw new Error(result.error.message);
        model = result.model;
      }
      edit({ type: "create_view", viewId: "months", name: "First run", viewType: "schedule",
        props: { schedule: { category: "sheet_list", columns: [{ field: "number" }] } } });
      edit({ type: "create_sheet", sheetId: "analysis", name: "Study", number: "AN-01" });
      edit({ type: "create_sheet", sheetId: "other", name: "Other", number: "AN-02" });
      edit({ type: "add_drawing_item", itemId: "energy", ownerId: "analysis", shape: "figure",
        figure: { kind: "chart", chart: kind.id }, points: [{ x: 50, y: 50 }, { x: 250, y: 190 }] });
      const scene = (id: string) => buildSheetBaseScene(model, id, { projectName: "Example" });
      const labels = () => scene("analysis").primitives.flatMap(p => p.kind === "text" ? [p.text] : []);
      expect(labels()).toContain("First run");
      const other = scene("other");
      edit({ type: "rename_view", viewId: "months", name: "Second run" });
      expect(labels()).toContain("Second run");
      expect(labels()).not.toContain("First run");
      expect(scene("other")).toBe(other);
    });
  });

  it.each([90, 300])("fits wide glyphs inside a %d mm chart legend", (width) => {
    const label = "MM-001 × 1250.5 mm WIDE SAMPLE";
    const axis = { label: "Sample", min: 0, max: 1, step: 1 };
    const items = chartPrimitives({
      title: "Series", x: axis, y: axis, markers: [],
      series: [{ id: "a", label, points: [] }],
    }, { x: 0, y: 0 }, { x: width, y: 100 });
    const legend = items.find((p) => p.kind === "rect" && p.at.x > 0);
    const entry = items.find((p) => p.kind === "text" && p.text.startsWith("MM-"));
    if (legend?.kind !== "rect" || entry?.kind !== "text") throw new Error("Missing chart legend");
    expect(entry.at.x + estimateTextWidthMm(entry.text, entry.size)).toBeLessThanOrEqual(legend.at.x + legend.size.x - 1);
    if (width === 300) expect(entry.text).toBe(label);
    else expect(entry.text.endsWith("…")).toBe(true);
  });

  it("resolves live sheet charts contributed by an outside add-on with zero kernel edits", () => {
    const sampleChart: ChartKind = {
      id: "sample.response_curve",
      label: "Sample response curve",
      evaluate: () => ({
        title: "Sample curve",
        x: { label: "Input", min: 0, max: 10, step: 2 },
        y: { label: "Output", min: 0, max: 100, step: 20 },
        series: [{ id: "base", label: "Baseline", points: [{ x: 0, y: 0 }, { x: 10, y: 100 }], emphasis: true }],
        markers: [{ at: { x: 5, y: 50 }, label: "Design point" }],
      }),
    };
    const samplePack = definePack(
      { id: "sample", version: "1.0.0", kernel: "^1.0.0", name: "Sample" },
      [contribute(CHART_KIND_POINT, [sampleChart])],
    );
    const set = PackSet.create([samplePack]);

    expect(chartKind("sample.response_curve")).toBeNull();
    withPackSet(set, () => {
      expect(chartKind("sample.response_curve")?.label).toBe("Sample response curve");
      expect(chartKinds().map((c) => c.id)).toContain("sample.response_curve");
      const evaluated = evaluateFigure(emptyModel(), { kind: "chart", chart: "sample.response_curve" });
      expect("reason" in evaluated).toBe(false);
      if (!("reason" in evaluated)) {
        expect(evaluated.title).toBe("Sample curve");
        expect(evaluated.markers).toHaveLength(1);
      }
    });

    // A panel or a tool reads outside any scope: the model's own add-ons count there too.
    const model = emptyModel();
    bindModelPacks(model.modelId, set);
    try {
      expect(chartKind("sample.response_curve", model)?.label).toBe("Sample response curve");
      expect(chartKinds(model).map((c) => c.id)).toContain("sample.response_curve");
      expect(evaluateFigure(model, { kind: "chart", chart: "sample.response_curve" })).toMatchObject({ title: "Sample curve" });
      expect(chartKinds().map((c) => c.id)).not.toContain("sample.response_curve");
    } finally {
      unbindModelPacks(model.modelId);
    }
  });
});

describe("a chart whose add-on isn't on for the model", () => {
  const axis = { label: "A", min: 0, max: 1, step: 1 };
  const chart: ChartKind = { id: "sample.response_curve", label: "Sample response curve", evaluate: () => ({ title: "Sample curve", x: axis, y: axis, series: [], markers: [] }) };
  const pack = definePack({ id: "sample", version: "1.0.0", kernel: "^1.0.0", name: "Sample curves" }, [contribute(CHART_KIND_POINT, [chart])]);
  const drawn = (model: ModelState, id = chart.id, width = 120) => figurePrimitives(model, { kind: "chart", chart: id }, { x: 0, y: 0 }, { x: width, y: 80 });
  const words = (prims: ReturnType<typeof drawn>) => prims.flatMap((p) => (p.kind === "text" ? [p.text] : [])).join(" ");
  const turn = (model: ModelState, on: boolean): ModelState => {
    const res = withUpgradePolicy(() => true, () => executeCommand(model, commandSchema.parse({ type: "set_model_addon", packId: "sample", version: "1.0.0", on })));
    if (!res.ok) throw new Error(res.error.message);
    return res.model;
  };
  let undo: () => void;
  beforeAll(() => { undo = installModelSetupHost(() => [pack]); });
  afterAll(() => undo());

  it("names the add-on to turn on, inside the frame, and draws once it is on", () => {
    const on = turn(emptyModel(), true);
    expect(words(drawn(on))).toContain("Sample curve");
    const off = turn(on, false);
    const prims = drawn(off);
    expect(words(prims)).toBe("This chart comes from Sample curves, which is off for this model. Turn it on in Manage › Model settings › Add-ons");
    for (const p of prims) if (p.kind === "text") {
      expect(estimateTextWidthMm(p.text, p.size)).toBeLessThanOrEqual(120);
      expect(p.at.y).toBeGreaterThan(0);
      expect(p.at.y).toBeLessThan(80);
    }
    expect(words(drawn(turn(off, true)))).toContain("Sample curve");
  });

  it("says when the add-on isn't installed, or has no such chart", () => {
    expect(words(drawn(emptyModel(), "other.curve"))).toBe('No add-on installed here has the "other.curve" chart');
    expect(words(drawn(turn(emptyModel(), true), "sample.old_curve"))).toBe('Sample curves has no "sample.old_curve" chart in this version');
  });
});

describe("lookupTable1D & lookupTable2D", () => {
  const curve = [
    { x: 5, y: 6.2 },
    { x: 10, y: 5.0 },
    { x: 30, y: 3.0 },
    { x: 60, y: 2.0 },
  ];

  it("interpolates unsorted 1D curves, clamps by default, and supports extrapolate/null modes", () => {
    const mid = lookupTable1D([...curve].reverse(), 20);
    expect(mid).toEqual({ value: 4.0, clamped: false, extrapolated: false });

    const clampedLow = lookupTable1D(curve, 2);
    expect(clampedLow).toEqual({ value: 6.2, clamped: true, extrapolated: false });

    const extrapHigh = lookupTable1D(curve, 75, { outOfRange: "extrapolate" });
    expect(extrapHigh?.extrapolated).toBe(true);
    expect(extrapHigh?.value).toBeCloseTo(1.5, 6);

    expect(lookupTable1D(curve, 75, { outOfRange: "null" })).toBeNull();
    expect(lookupTable1D([], 10)).toBeNull();
  });

  it("performs bilinear 2D lookup across keyed curve families", () => {
    const family = [
      { key: 2, points: [{ x: 10, y: 4.0 }, { x: 30, y: 2.0 }] },
      { key: 10, points: [{ x: 10, y: 6.0 }, { x: 30, y: 3.0 }] },
      { key: 100, points: [{ x: 10, y: 8.0 }, { x: 30, y: 4.0 }] },
    ];
    // At key = 6 (halfway between 2 and 10), x = 20 (halfway between 10 and 30):
    // key=2 -> 3.0, key=10 -> 4.5, average = 3.75
    const hit = lookupTable2D(family, 6, 20);
    expect(hit?.clamped).toBe(false);
    expect(hit?.value).toBeCloseTo(3.75, 6);

    const clamped = lookupTable2D(family, 200, 20);
    expect(clamped?.clamped).toBe(true);
    expect(clamped?.value).toBeCloseTo(6.0, 6);
  });
});
