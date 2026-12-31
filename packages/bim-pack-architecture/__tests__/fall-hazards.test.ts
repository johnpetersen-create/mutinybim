// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { buildSheetSceneFor, DEFAULT_SETTINGS, executeCommand, sceneToSvg, withUpgradePolicy, type Command, type ModelState, type PartTypeDefinition, type Revision, type Vec2 } from "@permitzip/bim-kernel";
import { PackSet, withPackSet } from "@permitzip/bim-kernel/packs";
import { constructabilityReview, DEFAULT_LINT_CONFIG, LintEngine } from "@permitzip/bim-lint";
import { ARCHITECTURE_PACK, FALL_HAZARD_RULE, fallHazardPlanSheetCommands, fallHazards, type FallHazardSpec } from "../src";

const IN = 25.4;
const FT = 304.8;
const packs = PackSet.create([ARCHITECTURE_PACK]);
const rect = (x0: number, y0: number, x1: number, y1: number): Vec2[] => [
  { x: x0 * FT, y: y0 * FT }, { x: x1 * FT, y: y0 * FT }, { x: x1 * FT, y: y1 * FT }, { x: x0 * FT, y: y1 * FT },
];
const at = (x: number, y: number): Vec2 => ({ x: x * FT, y: y * FT });

function build(commands: readonly Command[]): ModelState {
  const initial: ModelState = { modelId: "falls", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withPackSet(packs, () => withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const result = executeCommand(model, command);
    if (!result.ok) throw new Error(`${command.type}: ${result.error.message}`);
    return result.model;
  }, initial)));
}

const level = (levelId: string, elevationFt: number): Command => ({ type: "create_level", levelId, name: levelId, elevationMm: elevationFt * FT });
const slab = (elementId: string, levelId: string, outline: Vec2[], thicknessIn: number, holes?: Vec2[][]): Command => ({
  type: "create_element", kind: "slab", elementId, levelId, size: { thicknessMm: thicknessIn * IN },
  placement: { kind: "area", outline, ...(holes ? { holes } : {}) },
});
const wall = (elementId: string, levelId: string, a: [number, number], b: [number, number], heightIn: number): Command => ({
  type: "create_element", kind: "wall", elementId, levelId, size: { heightMm: heightIn * IN, thicknessMm: 8 * IN },
  placement: { kind: "line", start: at(...a), end: at(...b) },
});
const railing = (elementId: string, levelId: string, a: [number, number], b: [number, number], heightIn: number): Command => ({
  type: "create_element", kind: "architecture.railing", elementId, levelId,
  placement: { kind: "line", start: at(...a), end: at(...b) }, size: { heightMm: heightIn * IN },
  values: { "architecture.railing_height_mm": heightIn * IN, "architecture.railing_style": "glass" },
});
const RTU: PartTypeDefinition = {
  familyName: "Test unit", typeName: "3 x 2 x 4 ft", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [], connectors: [], tagFields: ["mark"],
  geometry: [{ kind: "box", center: [0, 0, 2 * FT], size: [3 * FT, 2 * FT, 4 * FT] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [3 * FT, 2 * FT] }],
  source: { kind: "builtin", libraryVersion: "test" },
};
const unit = (partId: string, levelId: string, x: number, y: number): Command =>
  ({ type: "place_part", partId, typeId: "t-rtu", partType: RTU, levelId, position: at(x, y), offsetMm: 0, mark: partId.toUpperCase() }) as Command;

// A 20 x 12 ft upper floor 12 ft over a ground slab: a 42 in railing south, a 36 in parapet east,
// nothing north, a full-height wall west, and an unguarded 3 x 3 ft opening.
const floor = (more: readonly Command[] = []) => build([
  level("L1", 0), level("L2", 12),
  slab("ground", "L1", rect(-10, -10, 40, 30), 6),
  slab("upper", "L2", rect(0, 0, 20, 12), 8, [rect(14, 4, 17, 7)]),
  railing("rail-s", "L2", [0, 0.25], [20, 0.25], 42),
  wall("parapet-e", "L2", [20, 0], [20, 12], 36),
  wall("wall-w", "L2", [0, 0], [0, 12], 120),
  ...more,
]);

const read = (model: ModelState, spec: Partial<FallHazardSpec> = {}) =>
  withPackSet(packs, () => fallHazards(model, { guardHeightMm: 42 * IN, minDropMm: 30 * IN, ...spec }));

describe("fall hazards: unguarded edges and openings", () => {
  it("passes a 42 in railing, reports a 36 in parapet as low and an open edge as unguarded", () => {
    const r = read(floor(), { ids: ["upper"] });
    expect(r.checked).toEqual(["upper"]);
    const outline = r.edges;
    // The railing's edge is not listed; the parapet's is low; the north edge has nothing.
    expect(outline.map((e) => e.guard).sort()).toEqual(["low", "none"]);
    const low = outline.find((e) => e.guard === "low")!;
    expect(low).toMatchObject({ surfaceId: "upper", guardIds: ["parapet-e"], dropMm: Math.round(12 * FT) });
    // The parapet stands on the level; the floor's top is at the level, so it stands 36 in above it.
    expect(low.guardMm).toBe(Math.round(36 * IN));
    expect(low.from.x).toBeCloseTo(20 * FT, 0);
    expect(low.lengthMm).toBe(Math.round(12 * FT));
    const open = outline.find((e) => e.guard === "none")!;
    expect(open.lengthMm).toBe(Math.round(20 * FT));
    expect(open.guardIds).toEqual([]);
    expect(r.surfaces).toEqual([expect.objectContaining({ id: "upper", guardIds: expect.arrayContaining(["rail-s", "wall-w"]) })]);
    expect(r.edges.map((e) => e.tag)).toEqual(r.edges.map((_, i) => `FH-${i + 1}`));
    expect(r.note).toContain("not a code compliance check");
  });

  it("reports an open floor opening with its size, drop and no guard", () => {
    const r = read(floor(), { ids: ["upper"] });
    expect(r.openings).toEqual([expect.objectContaining({
      tag: "FO-1", surfaceId: "upper", opening: 1, widthMm: Math.round(3 * FT), depthMm: Math.round(3 * FT),
      dropMm: Math.round(12 * FT), covered: false, guarded: "none", hazard: true,
    })]);
    // The opening is reported once, as an opening, not as edge runs.
    expect(r.edges).toHaveLength(2);
    expect(r.openings[0]!.unguardedMm).toBe(Math.round(12 * FT));
    expect(r.summary.openingHazards).toBe(1);
    // An opening smaller than the size given is counted, not listed.
    const small = read(floor(), { ids: ["upper"], minOpeningMm: 4 * FT });
    expect(small.openings).toEqual([]);
    expect(small.summary.smallOpenings).toBe(1);
    expect(small.edges).toHaveLength(2);
  });

  it("guards an opening with railings round it", () => {
    const r = read(floor([
      railing("rail-h1", "L2", [14, 4], [17, 4], 42), railing("rail-h2", "L2", [17, 4], [17, 7], 42),
      railing("rail-h3", "L2", [17, 7], [14, 7], 42), railing("rail-h4", "L2", [14, 7], [14, 4], 42),
    ]), { ids: ["upper"] });
    expect(r.openings[0]).toMatchObject({ guarded: "all", hazard: false, unguardedMm: 0 });
    expect(r.surfaces[0]!.guardIds).toEqual(expect.arrayContaining(["rail-h1", "rail-h2", "rail-h3", "rail-h4"]));
  });

  it("walks every side of an L-shaped opening, in the notch too, and measures its own area", () => {
    // 8 x 6 ft over all, with a 4 x 3 ft notch: 36 sq ft.
    const L: [number, number][] = [[4, 3], [12, 3], [12, 6], [8, 6], [8, 9], [4, 9]];
    const rails = L.map((a, i) => railing(`rail-${i}`, "L2", a, L[(i + 1) % L.length]!, 42));
    const opening = (more: readonly Command[], kind: "slab" | "roof" = "slab") => {
      const holes = [L.map(([x, y]) => at(x, y))];
      const upper: Command = kind === "slab" ? slab("upper", "L2", rect(0, 0, 20, 12), 8, holes)
        : { type: "create_element", kind: "architecture.roof", elementId: "upper", levelId: "L2", size: { thicknessMm: 8 * IN }, placement: { kind: "area", outline: rect(0, 0, 20, 12), holes } };
      const [only, ...rest] = read(build([level("L1", 0), level("L2", 12), slab("ground", "L1", rect(-10, -10, 40, 30), 6), upper, ...more]), { ids: ["upper"] }).openings;
      expect(rest).toEqual([]);
      return only!;
    };
    for (const kind of ["slab", "roof"] as const) {
      expect(opening([], kind)).toMatchObject({ widthMm: Math.round(8 * FT), depthMm: Math.round(6 * FT), hazard: true, guarded: "none", unguardedMm: Math.round(28 * FT) });
      expect(opening([], kind).areaM2).toBeCloseTo((36 * FT * FT) / 1e6, 2);
    }
    expect(opening(rails)).toMatchObject({ hazard: false, guarded: "all", unguardedMm: 0 });
    // Without the rails on the notch's two sides, it is open there.
    expect(opening(rails.filter((_, i) => i !== 2 && i !== 3))).toMatchObject({ hazard: true, guarded: "partly" });
  });

  it("lists a unit near an unguarded edge within the distance given, and not one further off", () => {
    const r = read(floor([unit("rtu-near", "L2", 10, 10), unit("rtu-far", "L2", 6, 3)]), { ids: ["upper"], nearMm: 5 * FT });
    const north = r.edges.find((e) => e.guard === "none")!;
    expect(north.nearby.map((n) => n.id)).toContain("rtu-near");
    expect(north.nearby.map((n) => n.id)).not.toContain("rtu-far");
    expect(north.nearby.find((n) => n.id === "rtu-near")).toMatchObject({ kind: "part" });
    expect(north.nearby.find((n) => n.id === "rtu-near")!.distanceMm).toBeLessThan(2 * FT);
    // Without a distance nothing nearby is listed.
    expect(read(floor([unit("rtu-near", "L2", 10, 10)]), { ids: ["upper"] }).edges.every((e) => e.nearby.length === 0)).toBe(true);
  });

  it("leaves out an edge whose drop is within the one supplied", () => {
    const r = read(floor(), { ids: ["upper"], minDropMm: 13 * FT });
    expect(r.edges).toEqual([]);
    expect(r.openings[0]).toMatchObject({ guarded: "not_needed", hazard: false });
  });

  it("keeps the exposed 40 m perimeter of a deck beneath a 2 m roof patch", () => {
    const m = 1000 / FT;
    const model = build([
      level("L1", 0), level("R", 3 * m),
      slab("ground", "L1", rect(-10, -10, 50, 50), 6),
      slab("deck", "R", rect(0, 0, 10 * m, 10 * m), 4),
      { type: "create_element", elementId: "patch", levelId: "R", kind: "architecture.roof",
        placement: { kind: "area", outline: rect(4 * m, 4 * m, 6 * m, 6 * m) }, size: { thicknessMm: 250 } } as Command,
    ]);
    const r = read(model, { levelIds: ["R"] });
    expect(r.checked).toEqual(["deck", "patch"]);
    expect(r.summary).toMatchObject({ runs: 4, unguardedMm: 40000 });
  });

  it("keeps the deck when matching roof bounds conceal a cutout over solid decking", () => {
    const model = build([
      level("R", 12),
      slab("deck", "R", rect(0, 0, 20, 20), 4),
      { type: "create_element", elementId: "roof", levelId: "R", kind: "architecture.roof",
        placement: { kind: "area", outline: rect(0, 0, 20, 20), holes: [rect(2, 2, 5, 5)] }, size: { thicknessMm: 250 } } as Command,
    ]);
    expect(read(model).checked).toEqual(["deck", "roof"]);
  });

  it("finds units at both ends of a sloping roof and rejects a unit at the wrong local height", () => {
    const offset = 250 / FT;
    const model = build([
      level("L1", 0), level("R", 12), level("low", 12 + 6 / 6 + offset),
      level("middle", 12 + 50 / 6 + offset), level("high", 12 + 94 / 6 + offset),
      slab("ground", "L1", rect(-10, -10, 120, 50), 6),
      { type: "create_element", elementId: "shed", levelId: "R", kind: "architecture.roof",
        placement: { kind: "area", outline: rect(0, 0, 100, 20) }, size: { thicknessMm: 250 },
        values: { "architecture.roof_form": "shed", "architecture.slope_direction_deg": 0, "architecture.slope_rise": 2 / 12 } } as Command,
      unit("rtu-low", "low", 6, 2), unit("rtu-high", "high", 94, 2), unit("rtu-below", "middle", 94, 2),
    ]);
    const r = read(model, { ids: ["shed"], nearMm: 10 * FT });
    const south = r.edges.find(e => e.from.y === 0 && e.to.y === 0);
    expect(south?.nearby.map(n => n.id).sort()).toEqual(["rtu-high", "rtu-low"]);
  });

  it("walks the roof laid on a deck and not the deck, and takes the roof's own top", () => {
    const model = build([
      level("L1", 0), level("R", 12),
      slab("ground", "L1", rect(-10, -10, 40, 30), 6),
      slab("deck", "R", rect(0, 0, 10, 10), 4),
      { type: "create_element", elementId: "roof", levelId: "R", kind: "architecture.roof", placement: { kind: "area", outline: rect(0, 0, 10, 10) }, size: { thicknessMm: 250 }, values: { "architecture.roof_form": "flat" } } as Command,
      // A 36 in parapet stands on the level, so it rises 36 in less the roof's 250 mm above the roof.
      wall("para-s", "R", [0, 0], [10, 0], 36),
    ]);
    const r = read(model, { levelIds: ["R"] });
    expect(r.checked).toEqual(["roof"]);
    expect(read(model, { ids: ["deck"] }).checked).toEqual(["deck"]);
    expect(r.skipped).toEqual([{ id: "deck", reason: expect.stringContaining("Roof roof is laid on it") }]);
    expect(r.edges).toHaveLength(4);
    const south = r.edges.find((e) => e.guardIds.includes("para-s"))!;
    expect(south).toMatchObject({ guard: "low", guardMm: Math.round(36 * IN - 250), elevationMm: Math.round(12 * FT + 250) });
    expect(r.edges.filter((e) => e.guard === "none")).toHaveLength(3);
  });

  it("names ids that are not slabs or roofs and refuses a missing guard height", () => {
    const r = read(floor(), { ids: ["upper", "wall-w", "nothing"] });
    expect(r.skipped).toEqual([
      { id: "nothing", reason: "No element has this id." },
      { id: "wall-w", reason: expect.stringContaining("only slabs and roofs") },
    ]);
    expect(() => read(floor(), { guardHeightMm: 0 })).toThrow("guard height");
    expect(() => read(floor(), { minDropMm: -1 })).toThrow("drop");
  });
});

it.each([0, 1000])("measures a 1.8 m break on a 120 m guard after shifting the break %d mm", shift => {
  const model = build([
    level("L1", 0), level("L2", 3000 / FT),
    slab("deck", "L2", rect(0, 0, 120000 / FT, 12), 6),
    railing("left", "L2", [0, 0], [(59100 + shift) / FT, 0], 1100 / IN),
    railing("right", "L2", [(60900 + shift) / FT, 0], [120000 / FT, 0], 1100 / IN),
  ]);
  const report = read(model, { guardHeightMm: 1067, minDropMm: 762 });
  expect(report.edges.filter(e => e.edge === 1)).toEqual([expect.objectContaining({
    lengthMm: 1800, guard: "none", from: { x: 59100 + shift, y: 0 }, to: { x: 60900 + shift, y: 0 },
  })]);
  expect(report.surfaces[0]?.guardedMm).toBe(118200);
});

it("requires the union of covers to fill the opening, including the area beyond its centre", () => {
  const check = (...parts: Command[]) => read(floor(parts), { ids: ["upper"] }).openings[0];
  const column: Command = {
    type: "create_element", elementId: "column", kind: "column", levelId: "L1",
    placement: { kind: "point", position: at(15.5, 5.5) }, size: { widthMm: 200, depthMm: 200, heightMm: 5000 },
  };
  expect(check(column)).toMatchObject({ hazard: true, covered: false, coverIds: [] });
  const spot = slab("small", "L2", rect(15.25, 5.25, 15.75, 5.75), 3);
  expect(check(spot)).toMatchObject({ hazard: true, covered: false, coverIds: [] });
  const left = slab("left", "L2", rect(14, 4, 15.5, 7), 3);
  expect(check(left, slab("right", "L2", rect(15.6, 4, 17, 7), 3))).toMatchObject({ covered: false });
  expect(check(left, slab("right", "L2", rect(15.5, 4, 17, 7), 3))).toMatchObject({ hazard: false, covered: true, coverIds: ["left", "right"] });
});

it("credits an inset rail's continuous return at a corner but not separated ends", () => {
  const run = (...guards: Command[]) => read(build([
    level("ground", 0), level("L2", 12), slab("deck", "L2", rect(0, 0, 20, 12), 6), ...guards,
  ]), { ids: ["deck"] }).edges.filter(e => e.edge === 1);
  const x = 127 / FT, y = 61 / FT;
  const right = railing("front", "L2", [x, y], [20, y], 42);
  const left = railing("side", "L2", [x, 4], [x, y + 0.25], 42);
  expect(run(right, left)).toEqual([expect.objectContaining({ lengthMm: 127, guard: "none" })]);
  const bend = {
    ...railing("corner", "L2", [x, 12], [20, y], 42),
    values: { "architecture.railing_height_mm": 42 * IN, "architecture.railing_style": "glass", "architecture.railing_path": "127,3658;127,61;6096,61" },
  } as Command;
  expect(run(bend)).toEqual([]);
});

describe("fall hazards: permanent or only during construction", () => {
  const stage = (stageId: string, order: number): Command => ({ type: "add_construction_stage", stageId, name: `Stage ${stageId}`, order });
  const inStage = (stageId: string, ...elementIds: string[]): Command => ({ type: "set_construction_stage", elementIds, stageId });
  const staged = (...more: Command[]) => floor([stage("frame", 1), stage("finish", 2), ...more]);

  it("flags an edge whose only guard goes up in a later stage as open during construction", () => {
    const r = read(staged(inStage("frame", "upper", "parapet-e", "wall-w"), inStage("finish", "rail-s")), { ids: ["upper"] });
    expect(r.basis.stages).toBe(true);
    expect(r.unstaged).toEqual([]);
    const during = r.edges.filter((e) => e.timing === "construction_only");
    expect(during).toEqual([expect.objectContaining({
      surfaceId: "upper", edge: 1, guard: "none", guardIds: [], lengthMm: Math.round(20 * FT), dropMm: Math.round(12 * FT),
      openWhile: { from: { id: "frame", name: "Stage frame" }, until: { id: "finish", name: "Stage finish" }, laterIds: ["rail-s"] },
    })]);
    // The open north edge and the low parapet are open in the finished model too.
    expect(r.edges.filter((e) => e.timing === "permanent").map((e) => e.guard).sort()).toEqual(["low", "none"]);
    expect(r.summary).toMatchObject({ runs: 3, constructionOnlyRuns: 1, constructionOnlyMm: Math.round(20 * FT) });
    // The finished model's totals don't change.
    expect(r.summary.unguardedMm).toBe(read(floor(), { ids: ["upper"] }).summary.unguardedMm);
    expect(r.surfaces[0]).toMatchObject({ constructionOnlyMm: Math.round(20 * FT), guardIds: expect.arrayContaining(["rail-s"]) });
    expect(r.edges.map((e) => e.tag)).toEqual(["FH-1", "FH-2", "FH-3"]);
  });

  it("keeps a guard built with the slab, or before it, out of the list", () => {
    for (const railStage of ["frame", "early"]) {
      const r = read(staged(stage("early", 0), inStage("frame", "upper"), inStage(railStage, "rail-s")), { ids: ["upper"] });
      expect(r.summary.constructionOnlyRuns).toBe(0);
      expect(r.edges.every((e) => e.timing === "permanent")).toBe(true);
    }
  });

  it("names a surface in no stage, and reads no stages when asked not to", () => {
    const loose = read(staged(inStage("finish", "rail-s")), { ids: ["upper"] });
    expect(loose.unstaged).toEqual(["upper"]);
    expect(loose.summary.constructionOnlyRuns).toBe(0);
    const off = read(staged(inStage("frame", "upper"), inStage("finish", "rail-s")), { ids: ["upper"], stages: false });
    expect(off.basis.stages).toBe(false);
    expect(off.unstaged).toEqual([]);
    expect(off.summary.constructionOnlyRuns).toBe(0);
    // No stages in the model: every run is permanent and nothing is unstaged.
    const none = read(floor(), { ids: ["upper"] });
    expect(none.basis.stages).toBe(false);
    expect(none.edges.every((e) => e.timing === "permanent")).toBe(true);
  });

  it("flags an opening guarded all round only by a later stage's railings", () => {
    const rails = [
      railing("rail-h1", "L2", [14, 4], [17, 4], 42), railing("rail-h2", "L2", [17, 4], [17, 7], 42),
      railing("rail-h3", "L2", [17, 7], [14, 7], 42), railing("rail-h4", "L2", [14, 7], [14, 4], 42),
    ];
    const r = read(staged(...rails, inStage("frame", "upper"), inStage("finish", "rail-h1", "rail-h2", "rail-h3", "rail-h4")), { ids: ["upper"] });
    expect(r.openings[0]).toMatchObject({
      guarded: "all", hazard: false, timing: "construction_only",
      openWhile: { from: { id: "frame" }, until: { id: "finish" }, laterIds: ["rail-h1", "rail-h2", "rail-h3", "rail-h4"] },
    });
    expect(r.summary).toMatchObject({ openingHazards: 0, constructionOnlyOpenings: 1 });
    // Built with the slab, the railings guard it from the start.
    const same = read(staged(...rails, inStage("frame", "upper", "rail-h1", "rail-h2", "rail-h3", "rail-h4")), { ids: ["upper"] });
    expect(same.openings[0]).toMatchObject({ hazard: false });
    expect(same.openings[0]?.timing).toBeUndefined();
    // An open opening is a hazard in the finished model.
    expect(read(staged(inStage("frame", "upper")), { ids: ["upper"] }).openings[0]).toMatchObject({ hazard: true, timing: "permanent" });
  });

  it("flags an opening covered only by a later stage's plate", () => {
    const plate = slab("plate", "L2", rect(14, 4, 17, 7), 3);
    const r = read(staged(plate, inStage("frame", "upper"), inStage("finish", "plate")), { ids: ["upper"] });
    expect(r.openings[0]).toMatchObject({ covered: true, hazard: false, timing: "construction_only", openWhile: { laterIds: ["plate"] } });
  });

  it("flags an edge that a later stage's floor carries on from", () => {
    // An infill bay north of the floor, level with it, poured in the later stage.
    const infill = slab("infill", "L2", rect(0, 12, 20, 20), 8);
    const r = read(staged(infill, inStage("frame", "upper"), inStage("finish", "infill")), { ids: ["upper"] });
    expect(r.edges.filter((e) => e.timing === "construction_only")).toEqual([expect.objectContaining({
      edge: 3, guard: "none", lengthMm: Math.round(20 * FT), openWhile: expect.objectContaining({ laterIds: ["infill"] }),
    })]);
    // Poured with the floor, the bay is no edge at all.
    expect(read(staged(infill, inStage("frame", "upper", "infill")), { ids: ["upper"] }).summary.constructionOnlyRuns).toBe(0);
  });
  it("records a later lower landing that reduces the fall below the limit", () => {
    const model = staged(level("landing-level", 12 - 500 / FT),
      slab("landing", "landing-level", rect(0, 12, 20, 20), 6),
      inStage("frame", "upper"), inStage("finish", "landing"));
    const report = read(model, { ids: ["upper"] });
    expect(report.edges.find(e => e.edge === 3)).toMatchObject({
      timing: "construction_only", dropMm: Math.round(12 * FT),
      openWhile: { until: { id: "finish" }, laterIds: ["landing"] },
    });
    expect(read(model, { ids: ["upper"], stages: false }).edges.some(e => e.edge === 3)).toBe(false);
  });

  it("walks an earlier deck before a matching roof and counts finished drops only once", () => {
    const model = build([
      level("L1", 0), level("R", 12), slab("ground", "L1", rect(-10, -10, 40, 30), 6),
      slab("deck", "R", rect(0, 0, 10, 10), 4),
      { type: "create_element", elementId: "roof", levelId: "R", kind: "architecture.roof",
        placement: { kind: "area", outline: rect(0, 0, 10, 10) }, size: { thicknessMm: 200 }, values: { "architecture.roof_form": "flat" } } as Command,
      wall("guard", "R", [0, 0], [10, 0], 60),
      stage("frame", 1), stage("guarded", 2), stage("finish", 3),
      inStage("frame", "deck"), inStage("guarded", "guard"), inStage("finish", "roof"),
    ]);
    const r = read(model, { levelIds: ["R"] });
    expect(r.edges.filter(e => e.timing === "construction_only")).toEqual([expect.objectContaining({
      surfaceId: "deck", edge: 1, openWhile: expect.objectContaining({ until: { id: "guarded", name: "Stage guarded" }, laterIds: ["guard"] }),
    })]);
    const final = read(model, { levelIds: ["R"], stages: false });
    expect(final.checked).toEqual(["roof"]);
    expect(r.summary.unguardedMm).toBe(final.summary.unguardedMm);
  });

  it("ends exposure with the first adequate guard, including a rail later hidden behind a taller wall", () => {
    const model = staged(stage("cladding", 3), wall("curtain", "L2", [0, 0], [20, 0], 120),
      inStage("frame", "upper"), inStage("finish", "rail-s"), inStage("cladding", "curtain"));
    expect(read(model, { ids: ["upper"] }).edges.find(e => e.edge === 1)?.openWhile).toMatchObject({
      until: { id: "finish" }, laterIds: ["rail-s"],
    });
    expect(read(model, { ids: ["upper"], guardHeightMm: 48 * IN }).edges.find(e => e.edge === 1)?.openWhile).toMatchObject({
      until: { id: "cladding" }, laterIds: ["curtain"],
    });
  });


  it("stops an opening's exposure at the first complete cover", () => {
    const model = staged(stage("last", 3), slab("plate", "L2", rect(14, 4, 17, 7), 3),
      slab("extra", "L2", rect(14, 4, 16, 7), 2),
      inStage("frame", "upper"), inStage("finish", "plate"), inStage("last", "extra"));
    expect(read(model, { ids: ["upper"] }).openings[0]?.openWhile).toMatchObject({
      until: { id: "finish" }, laterIds: ["plate"],
    });
  });

  it("splits adjacent guards when they close different lengths in different stages", () => {
    const model = staged(stage("last", 3),
      railing("rail-first", "L2", [0, 12], [10, 12], 42), railing("rail-last", "L2", [10, 12], [20, 12], 42),
      inStage("frame", "upper"), inStage("finish", "rail-first"), inStage("last", "rail-last"));
    const north = read(model, { ids: ["upper"] }).edges.filter(e => e.edge === 3);
    expect(north.map(e => [e.lengthMm, e.openWhile?.until.id])).toEqual([[10 * FT, "last"], [10 * FT, "finish"]]);
  });

  it("evaluates edges and openings open at each 4D stage in turn (byStage and atStage)", () => {
    const model = staged(
      unit("rtu-late", "L2", 10, 10),
      inStage("frame", "upper", "parapet-e", "wall-w"),
      inStage("finish", "rail-s", "rtu-late"),
    );
    const r = read(model, { ids: ["upper"], nearMm: 5 * FT, byStage: true });
    expect(r.stages).toHaveLength(2);
    const [s1, s2] = r.stages!;
    // Stage 1 ("frame"): south edge has no rail yet, north edge open, east parapet low -> 52 ft open; RTU is not installed yet.
    expect(s1!.stage).toMatchObject({ id: "frame", name: "Stage frame", order: 1 });
    expect(s1!.checked).toEqual(["upper"]);
    expect(s1!.summary).toMatchObject({
      runs: 3,
      unguardedMm: Math.round(52 * FT),
      noGuardMm: Math.round(40 * FT),
      lowGuardMm: Math.round(12 * FT),
      constructionOnlyRuns: 1,
      constructionOnlyMm: Math.round(20 * FT),
      openingHazards: 1,
    });
    expect(s1!.edges.find((e) => e.edge === 1)).toMatchObject({
      guard: "none",
      timing: "construction_only",
      openWhile: { from: { id: "frame" }, until: { id: "finish" }, laterIds: ["rail-s"] },
    });
    expect(s1!.edges.find((e) => e.edge === 3)?.nearby.filter((n) => n.kind === "part")).toEqual([]);

    // Stage 2 ("finish"): south railing is now up -> only north (20 ft) and east parapet (12 ft) remain open, and RTU is now nearby.
    expect(s2!.stage).toMatchObject({ id: "finish", name: "Stage finish", order: 2 });
    expect(s2!.summary).toMatchObject({
      runs: 2,
      unguardedMm: Math.round(32 * FT),
      noGuardMm: Math.round(20 * FT),
      lowGuardMm: Math.round(12 * FT),
      constructionOnlyRuns: 0,
      constructionOnlyMm: 0,
      openingHazards: 1,
    });
    expect(s2!.edges.some((e) => e.edge === 1)).toBe(false);
    expect(s2!.edges.find((e) => e.edge === 3)?.nearby.map((n) => n.id)).toContain("rtu-late");

    // atStage returns the exact snapshot for a single stage.
    const atFrame = read(model, { ids: ["upper"], nearMm: 5 * FT, atStage: "frame" });
    expect(atFrame.basis.atStage).toMatchObject({ id: "frame", name: "Stage frame", order: 1 });
    expect(atFrame.summary).toEqual(s1!.summary);
    expect(atFrame.edges).toEqual(s1!.edges);

    const atFinish = read(model, { ids: ["upper"], nearMm: 5 * FT, atStage: "finish" });
    expect(atFinish.basis.atStage).toMatchObject({ id: "finish", name: "Stage finish", order: 2 });
    expect(atFinish.summary).toEqual(s2!.summary);
    expect(atFinish.edges).toEqual(s2!.edges);

    // Refusals: unknown stage, conflicting options.
    expect(() => read(model, { atStage: "missing-stage" })).toThrow(/No construction stage/);
    expect(() => read(model, { byStage: true, atStage: "frame" })).toThrow(/not both/);
    expect(() => read(model, { stages: false, byStage: true })).toThrow(/stages: false/);
  });

  it("omits a slab in stages before it is poured and keeps a deck until its later roof is laid", () => {
    const model = build([
      level("L1", 0), level("R", 12), slab("ground", "L1", rect(-10, -10, 40, 30), 6),
      slab("deck", "R", rect(0, 0, 10, 10), 4),
      { type: "create_element", elementId: "roof", levelId: "R", kind: "architecture.roof",
        placement: { kind: "area", outline: rect(0, 0, 10, 10) }, size: { thicknessMm: 200 }, values: { "architecture.roof_form": "flat" } } as Command,
      stage("site", 1), stage("deck-pour", 2), stage("roofing", 3),
      inStage("site", "ground"), inStage("deck-pour", "deck"), inStage("roofing", "roof"),
    ]);
    const r = read(model, { levelIds: ["R"], byStage: true });
    expect(r.stages!.map((s) => [s.stage.id, s.checked, s.summary.runs])).toEqual([
      ["site", [], 0],
      ["deck-pour", ["deck"], 4],
      ["roofing", ["roof"], 4],
    ]);
  });
});

describe("architecture.fall_hazard lint rule and constructability integration", () => {
  const configured = {
    ...DEFAULT_LINT_CONFIG,
    rule_overrides: {
      [FALL_HAZARD_RULE]: { params: { guard_height_in: 42, min_drop_in: 30, near_equipment_ft: 10, min_opening_in: 12 } },
    },
  };

  it("stays unavailable without supplied heights (no height assumed) and fires once configured", () => {
    const model = floor([unit("rtu-1", "L2", 10, 10)]);
    withPackSet(packs, () => {
      // Unconfigured: rule reports unavailable, emits nothing (no height assumed).
      const engine = new LintEngine();
      engine.build(model);
      const unconfiguredAvail = engine.availability(DEFAULT_LINT_CONFIG).find((a) => a.rule === FALL_HAZARD_RULE);
      expect(unconfiguredAvail).toMatchObject({ available: false, reason: expect.stringContaining("guard_height_in") });
      expect(engine.check({ config: DEFAULT_LINT_CONFIG, onlyRules: [FALL_HAZARD_RULE] })).toEqual([]);

      // Configured: emits open north edge (with nearby unit), low east parapet, and open floor opening.
      const avail = engine.availability(configured).find((a) => a.rule === FALL_HAZARD_RULE);
      expect(avail).toMatchObject({ available: true, reason: null });
      const findings = engine.check({ config: configured, onlyRules: [FALL_HAZARD_RULE] });
      expect(findings).toHaveLength(3);
      expect(findings.every((f) => f.rule === FALL_HAZARD_RULE && f.severity === "warning")).toBe(true);
      expect(findings.some((f) => f.subject === "opening 1" && f.elementIds.includes("upper"))).toBe(true);
      expect(findings.some((f) => f.elementIds.includes("parapet-e") && f.message.includes("guard"))).toBe(true);
      expect(findings.some((f) => f.message.includes("no guard") && f.message.includes("rtu-1"))).toBe(true);
    });
  });

  it("passes cleanly when every edge is guarded and openings are covered", () => {
    const safe = build([
      level("L1", 0), level("L2", 12),
      slab("ground", "L1", rect(-10, -10, 40, 30), 6),
      slab("upper", "L2", rect(0, 0, 20, 12), 8, [rect(14, 4, 17, 7)]),
      railing("rail-s", "L2", [0, 0.25], [20, 0.25], 42),
      railing("rail-n", "L2", [0, 11.75], [20, 11.75], 42),
      wall("wall-e", "L2", [20, 0], [20, 12], 48),
      wall("wall-w", "L2", [0, 0], [0, 12], 120),
      slab("cover", "L2", rect(14, 4, 17, 7), 3),
    ]);
    withPackSet(packs, () => {
      const engine = new LintEngine();
      engine.build(safe);
      expect(engine.check({ config: configured, onlyRules: [FALL_HAZARD_RULE] })).toEqual([]);
    });
  });

  it("joins constructabilityReview under 'fall hazard' when project lint_settings supply heights", () => {
    const model = floor([
      {
        type: "save_catalog_entry",
        entry: {
          type: "lint_settings",
          name: "Project",
          rules: { [FALL_HAZARD_RULE]: { params: { guard_height_in: 42, min_drop_in: 30 } } },
        },
      } as Command,
    ]);
    withPackSet(packs, () => {
      const review = constructabilityReview(model, { categories: ["fall hazard"] });
      expect(review.byCategory["fall hazard"]).toBe(3);
      expect(review.rules.find((r) => r.rule === FALL_HAZARD_RULE)).toMatchObject({ state: "ran", category: "fall hazard", findings: 3 });
      expect(review.findings.every((f) => f.rule === FALL_HAZARD_RULE && f.category === "fall hazard")).toBe(true);
    });
  });

  it("builds a tagged per-level fall-hazard plan sheet with 4D stage exposure that renders to SVG", () => {
    const model = floor([
      { type: "add_construction_stage", stageId: "frame", name: "Frame", order: 1 },
      { type: "add_construction_stage", stageId: "guards", name: "Guards", order: 2 },
      { type: "set_construction_stage", elementIds: ["upper", "parapet-e", "wall-w"], stageId: "frame" },
      { type: "set_construction_stage", elementIds: ["rail-s"], stageId: "guards" },
    ]);
    withPackSet(packs, () => {
      const built = fallHazardPlanSheetCommands(model, {
        sheetId: "sheet-fh-l2",
        viewId: "view-fh-l2",
        viewportId: "vp-fh-l2",
        noteId: "note-fh-l2",
        markPrefix: "fh-l2",
        number: "FH-2",
        name: "FALL HAZARD PLAN — L2",
        levelId: "L2",
        levelName: "L2",
        spec: { guardHeightMm: 42 * IN, minDropMm: 30 * IN, nearMm: 10 * FT, minOpeningMm: 12 * IN },
        byStage: true,
      });
      const withSheet = built.commands.reduce((m, cmd) => {
        const res = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
        if (!res.ok) throw new Error(res.error.message);
        return res.model;
      }, model);
      const svg = sceneToSvg(buildSheetSceneFor(withSheet, "sheet-fh-l2", { projectName: "Test" })).replace(/\u00a0/g, " ");
      expect(svg).toContain("FH-1");
      expect(svg).toContain("FO-1");
      expect(svg).toContain("4D STAGE EXPOSURE");
      expect(svg).toContain("FRAME");
      expect(svg).toContain("GUARDS");
    });
  });
});
