/**
 * @jest-environment node
 *
 * A roof's slope mark on a plan is its pitch and an arrow up the slope. It sits on the slope it describes, clear of the
 * roof's edges, ridge, hips, valleys and openings and of any higher roof over it, and the arrow never crosses the text.
 *
 * Fails before the change: a narrow shed's 1200 mm arrow ran past the roof's edge and its text crossed the other edge,
 * a level arrow at 1/8 in scale ran through its own text, and a gable or hip roof's pitch had no arrow.
 */
import { buildViewScene, commandSchema, DEFAULT_SETTINGS, executeCommand, paperTextWidth, segmentSpansInOutline, withUpgradePolicy, type Command, type ModelState, type Primitive, type Revision, type UnitSystem, type Vec2 } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { ARCHITECTURE_PACK } from "../src";
import { slopeMark, type SlopeMark } from "../src/roof-slope-mark";

const FT = 304.8;
const inPack = <T>(fn: () => T): T => withPackSet(PackSet.create([ARCHITECTURE_PACK]), () => withUpgradePolicy(() => true, fn));
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [{ x: x0 * FT, y: y0 * FT }, { x: x1 * FT, y: y0 * FT }, { x: x1 * FT, y: y1 * FT }, { x: x0 * FT, y: y1 * FT }];

interface Drawn { readonly id: string; readonly outline: readonly Vec2[]; readonly form: string; readonly up: number; readonly baseFt?: number; readonly holes?: readonly (readonly Vec2[])[] }

/** What a roof plan of these roofs prints. */
function printed(roofs: readonly Drawn[], scale: number, eastFt = 80, unitSystem: UnitSystem = "imperial", rise = 4 / 12): readonly Primitive[] {
  return inPack(() => {
    let model: ModelState = { modelId: "slope-mark", revision: 0 as Revision, elements: {}, connections: [], settings: { ...DEFAULT_SETTINGS, unitSystem } };
    const commands = [
      { type: "create_level", levelId: "R", name: "Roof", elevationMm: 0 },
      ...roofs.map((r) => ({
        type: "create_element", elementId: r.id, levelId: "R", kind: "architecture.roof", placement: { kind: "area", outline: r.outline, ...(r.holes ? { holes: r.holes } : {}) }, size: { thicknessMm: 250 },
        values: { "architecture.base_offset_mm": (r.baseFt ?? 0) * FT, "architecture.roof_form": r.form, "architecture.slope_rise": rise, "architecture.slope_direction_deg": r.up },
      })),
      { type: "create_view", viewId: "plan", name: "Plan", viewType: "floor_plan", crop: { min: { x: -30 * FT, y: -30 * FT }, max: { x: eastFt * FT, y: 80 * FT } }, props: { level: "Roof", scale, cutHeightMm: 40 * FT } },
    ];
    for (const command of commands) {
      const done = executeCommand(model, commandSchema.parse(command) as Command);
      if (!done.ok) throw new Error(done.error.message);
      model = { ...done.model, revision: (model.revision + 1) as Revision };
    }
    return buildViewScene(model, "plan").scene.primitives;
  });
}

const textBox = (t: Extract<Primitive, { kind: "text" }>): Vec2[] => {
  const half = paperTextWidth(t.text, t.size) / 2;
  return [{ x: t.at.x - half, y: t.at.y }, { x: t.at.x + half, y: t.at.y }, { x: t.at.x + half, y: t.at.y - t.size }, { x: t.at.x - half, y: t.at.y - t.size }];
};
/** Lines that run through a printed text. */
const throughText = (prims: readonly Primitive[]) =>
  prims.flatMap((t) => (t.kind === "text" ? prims.filter((l) => l.kind === "line" && segmentSpansInOutline(textBox(t), l.a, l.b).length > 0) : []));
/** The arrowheads: two strokes that end on the tip of a longer line. */
const arrows = (prims: readonly Primitive[]) => {
  const lines = prims.filter((l): l is Extract<Primitive, { kind: "line" }> => l.kind === "line");
  const same = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y) < 1e-6;
  return lines.filter((shaft) => lines.filter((l) => l !== shaft && same(l.b, shaft.b) && Math.hypot(l.a.x - l.b.x, l.a.y - l.b.y) < Math.hypot(shaft.a.x - shaft.b.x, shaft.a.y - shaft.b.y)).length === 2);
};

describe("a roof's slope mark on a plan", () => {
  it.each(["shed", "gable", "hip"])("prints a %s roof's pitch in a metric model in degrees, and a slight fall in percent", (form) => {
    const pitches = (units: UnitSystem, rise: number) => printed([{ id: "r", outline: rect(0, 0, 40, 40), form, up: 0 }], 96, 80, units, rise).flatMap((p) => (p.kind === "text" && /in 12|°|%/.test(p.text) ? [p.text] : []));
    expect(pitches("metric", 4 / 12)).toEqual(["18.4°"]);
    expect(pitches("metric", 0.02)).toEqual(["2%"]);
    expect(pitches("imperial", 4 / 12)).toEqual(["4 in 12"]);
  });

  it.each([48, 96, 192].flatMap((scale) => [0, 90, 180, 270].map((up) => [scale, up] as const)))("keeps to a wide shed at 1:%i, rising toward %i degrees", (scale, up) => {
    const prims = printed([{ id: "shed", outline: rect(0, 0, 40, 40), form: "shed", up }], scale);
    expect(throughText(prims)).toEqual([]);
    expect(arrows(prims)).toHaveLength(1);
  });

  it.each([[0, rect(0, 0, 4.8, 20)], [180, rect(0, 0, 4.8, 20)], [90, rect(0, 0, 48, 5)], [270, rect(0, 0, 48, 5)]] as const)("keeps to a narrow shed rising toward %i degrees", (up, outline) => {
    const prims = printed([{ id: "shed", outline, form: "shed", up }], 96);
    expect(throughText(prims)).toEqual([]);
    const [arrow] = arrows(prims);
    const roofEdges = prims.filter((l) => l.kind === "line" && l.pen !== "thin").flatMap((l) => (l.kind === "line" ? [l.a, l.b] : []));
    const inside = (p: Vec2) => p.x > Math.min(...roofEdges.map((q) => q.x)) && p.x < Math.max(...roofEdges.map((q) => q.x)) && p.y > Math.min(...roofEdges.map((q) => q.y)) && p.y < Math.max(...roofEdges.map((q) => q.y));
    expect(arrow && inside(arrow.a) && inside(arrow.b)).toBe(true);
  });

  it.each(["gable", "hip"])("points an arrow up a %s roof's largest slope, beside a pitch that stays where it was", (form) => {
    const prims = printed([{ id: "main", outline: rect(0, 0, 40, 30), form, up: 90 }], 96);
    expect(throughText(prims)).toEqual([]);
    const [arrow] = arrows(prims);
    const [text] = prims.flatMap((p) => (p.kind === "text" ? [p] : []));
    // Up the south slope, toward the ridge: paper y runs down.
    expect(arrow?.b.x).toBeCloseTo(arrow?.a.x ?? NaN);
    expect(arrow?.b.y).toBeLessThan(arrow?.a.y ?? NaN);
    expect(text?.at.x).toBeCloseTo(arrow?.a.x ?? NaN);
  });

  it("keeps a lean-to's mark on the strip that shows beside the roof over it", () => {
    const main = { id: "main", outline: rect(0, 0, 40, 30), form: "gable", up: 90, baseFt: 6 };
    const prims = printed([main, { id: "lean", outline: rect(39, 5, 45, 25), form: "shed", up: 180 }], 96);
    expect(prims.filter((p) => p.kind === "text")).toHaveLength(2);
    expect(arrows(prims)).toHaveLength(2);
    expect(throughText(prims)).toEqual([]);
  });

  it.each([180, 90])("turns the pitch along a strip too narrow for it, rising toward %i degrees", (up) => {
    // 2.8 ft of the lean-to shows: the pitch is wider than that at this scale. The crop ends just past it, where the
    // turned pitch fits and a level one would not: it was measured as level, and left out.
    const main = { id: "main", outline: rect(0, 0, 40, 30), form: "gable", up: 90, baseFt: 6 };
    const prims = printed([main, { id: "lean", outline: rect(39.5, 5, 42.8, 25), form: "shed", up }], 96, 42.9);
    const turned = prims.flatMap((p) => (p.kind === "text" && p.rotate ? [p] : []));
    expect(turned).toHaveLength(1);
    expect(arrows(prims)).toHaveLength(2);
    // Nothing of the lean-to's mark reaches under the main roof, where its shaft used to show on its own.
    const eaves = prims.flatMap((l) => (l.kind === "line" && l.pen === "medium" && Math.abs(l.a.x - l.b.x) < 1e-6 ? [l.a.x] : [])).sort((a, b) => b - a);
    const mainEdge = eaves.find((x) => x < (eaves[0] ?? 0) - 1) ?? NaN;
    const [text] = turned;
    if (!text) throw new Error("no turned pitch");
    expect(text.at.x - text.size).toBeGreaterThan(mainEdge);
    const lean = arrows(prims).filter((a) => a.b.x > mainEdge);
    expect(lean).toHaveLength(1);
    expect(lean.every((a) => a.a.x > mainEdge)).toBe(true);
  });

  it("moves off an opening in the way of the arrow", () => {
    const prims = printed([{ id: "shed", outline: rect(0, 0, 30, 30), form: "shed", up: 90, holes: [rect(14, 16, 16, 18)] }], 96);
    expect(arrows(prims)).toHaveLength(1);
    const hole = prims.filter((l) => l.kind === "line" && l.pen === "thin");
    const [arrow] = arrows(prims);
    if (!arrow) throw new Error("no arrow");
    const others = hole.filter((l) => l.kind === "line" && Math.hypot(l.b.x - arrow.b.x, l.b.y - arrow.b.y) > 1e-6);
    const box = others.flatMap((l) => (l.kind === "line" ? [l.a, l.b] : []));
    const x = [Math.min(...box.map((p) => p.x)), Math.max(...box.map((p) => p.x))] as const, y = [Math.min(...box.map((p) => p.y)), Math.max(...box.map((p) => p.y))] as const;
    expect(segmentSpansInOutline([{ x: x[0], y: y[0] }, { x: x[1], y: y[0] }, { x: x[1], y: y[1] }, { x: x[0], y: y[1] }], arrow.a, arrow.b)).toEqual([]);
  });
});

describe("slopeMark", () => {
  const mark = (extra: Partial<SlopeMark> = {}): SlopeMark => ({ text: "4 in 12", heightMm: 2.2, at: { x: 20 * FT, y: 15 * FT }, directionDeg: 90, cramped: "as asked", ...extra });

  it("leaves a mark that is clear exactly where it was asked for", () => {
    const [shaft, , , text] = slopeMark(mark(), rect(0, 0, 40, 40), [], 48);
    expect(shaft).toMatchObject({ a: { x: 20 * FT, y: 15 * FT + 380 }, b: { x: 20 * FT, y: 15 * FT + 1580 } });
    expect(text).toMatchObject({ form: "text", at: { x: 20 * FT, y: 15 * FT } });
  });

  it("never loses the pitch on a roof too small for any mark", () => {
    const tiny = rect(19.5, 14.5, 20.5, 15.5);
    expect(slopeMark(mark(), tiny, [], 96).map((g) => g.form)).toEqual(["line", "line", "line", "text"]);
    expect(slopeMark(mark({ cramped: "text only" }), tiny, [], 96)).toEqual([expect.objectContaining({ form: "text", at: { x: 20 * FT, y: 15 * FT } })]);
  });
});
