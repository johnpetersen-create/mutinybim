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
  chartKind,
  chartKinds,
  chartPrimitives,
  evaluateFigure,
  lookupTable1D,
  lookupTable2D,
  type ChartKind,
  type ModelState,
} from "../src";
import { estimateTextWidthMm } from "../src/drawing/table-blocks";
import { PackSet, contribute, definePack, withPackSet } from "../src/packs";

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
