/**
 * @jest-environment node
 *
 * #2328: routes.measureEnds measures between two run ends from a script, and
 * drafting.dimension draws an angular dimension.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, dimensionLabels, type DrawingItem, type ModelState, type Revision, type ViewElement } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, checkScriptOutput, defineScript, documents, drafting, routes, runScript, sliceModel, units, type RunEndMeasure, type ScriptDefinition } from "../src";
import type { ScriptReads } from "@permitzip/bim-library";

installFirstPartyAddOns();

const ft = units.ft;
const empty: ModelState = { modelId: "run-end-measure", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const execute = (model: ModelState, script: ScriptDefinition) => runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sample" });

/** Two levels; a run on each: low on Level 1 at 9 ft, east 6 ft; high on Level 2 (10 ft) at 1 ft, starting 3 ft east and 4 ft north of the low run's end. */
async function twoRuns(): Promise<ModelState> {
  const seed = defineScript({
    kind: "route",
    reads: { levels: true },
    parameters: {},
    run(ctx) {
      const one = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const two = building.level(ctx, { name: "Level 2", elevation: ft(10) });
      const system = { id: "cw", kind: "domestic_cold_water", name: "Cold water" } as const;
      const size = routes.pipe(units.in(1), "copper");
      routes.along(ctx, { level: one, domain: "pipe", size, system, height: ft(9), id: "low", points: [{ x: ft(0), y: ft(0) }, { x: ft(6), y: ft(0) }] });
      routes.along(ctx, { level: two, domain: "pipe", size, system, height: ft(1), id: "high", points: [{ x: ft(9), y: ft(4) }, { x: ft(15), y: ft(4) }] });
    },
  });
  let snapshot: ModelState | undefined;
  const checked = checkScriptOutput(empty, await execute(empty, seed), { features: SERVER_FEATURES, pictures: false, onAfterEdits: (model) => { snapshot = model; } });
  if (!checked.ok || !snapshot) throw new Error("The run fixture didn't build.");
  return snapshot;
}

const LOW_END = { segment: "low-s1", end: "end" } as const;
const HIGH_START = { segment: "high-s1", end: "start" } as const;

async function measure(model: ModelState, spec: Parameters<typeof routes.measureEnds>[1], reads: ScriptReads = { all: true }, editFirst = false): Promise<RunEndMeasure> {
  const output = await execute(model, defineScript({
    kind: "route", reads, parameters: {},
    run(ctx) {
      if (editFirst) building.level(ctx, { name: "Level 9", elevation: ft(90), id: "level-9-staged" });
      ctx.report("m", routes.measureEnds(ctx, spec));
    },
  }));
  return output.report?.find((r) => r.label === "m")?.value as RunEndMeasure;
}

describe("routes.measureEnds", () => {
  let model: ModelState;
  beforeAll(async () => { model = await twoRuns(); });

  it("gives the 3D distance, plan length and height between two run ends on different levels, and the angle into the runs", async () => {
    const m = await measure(model, { from: LOW_END, to: HIGH_START });
    if (m.status !== "measured") throw new Error(m.message);
    // 3 ft east, 4 ft north: 5 ft in plan. 9 ft up against 11 ft up: 2 ft.
    expect(m.planLength.value).toBeCloseTo(5 * 0.3048, 9);
    expect(m.heightDifference.value).toBeCloseTo(2 * 0.3048, 9);
    expect(m.distance.value).toBeCloseTo(Math.sqrt(29) * 0.3048, 9);
    // Into the low run is west, into the high run is east: opposite.
    expect(m.angle?.kind).toBe("angle");
    expect(m.angle!.value).toBeCloseTo(Math.PI, 9);
    expect(m.noAngle).toBeUndefined();
  });

  it("reads only what it needs: the two runs, which bring their levels", async () => {
    const m = await measure(model, { from: LOW_END, to: HIGH_START }, { ids: ["low-s1", "high-s1"] });
    expect(m.status).toBe("measured");
    await expect(measure(model, { from: LOW_END, to: HIGH_START }, { ids: ["low-s1"] })).rejects.toThrow(/high-s1/);
  });

  it("says not measured, with a reason, instead of a guessed number", async () => {
    expect(await measure(model, { from: LOW_END, to: LOW_END })).toMatchObject({ status: "not_measured", reason: "same_anchor" });
    expect(await measure(model, { from: LOW_END, to: { segment: "nothing-here", end: "start" } })).toMatchObject({ status: "not_measured", reason: "missing_run" });
    const level = Object.values(model.elements).find((e) => e.kind === "level")!;
    expect(await measure(model, { from: LOW_END, to: { segment: level.id, end: "start" } })).toMatchObject({ status: "not_measured", reason: "not_run" });
    const staged = await measure(model, { from: LOW_END, to: HIGH_START }, { all: true }, true);
    expect(staged).toMatchObject({ status: "not_measured", reason: "script_has_edits", message: expect.stringContaining("staged edits") });
  });

  it("refuses a malformed pick in words", async () => {
    await expect(measure(model, { from: { segment: "low-s1", end: "middle" as "end" }, to: HIGH_START })).rejects.toThrow(/"start" or "end"/);
    await expect(measure(model, { from: LOW_END, to: HIGH_START, extra: 1 } as unknown as Parameters<typeof routes.measureEnds>[1])).rejects.toThrow(/extra/);
  });
});

describe("drafting.dimension with kind angular", () => {
  const draw = (spec: Partial<Parameters<typeof drafting.dimension>[1]>) => execute(empty, defineScript({
    kind: "layout", reads: { levels: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
      const view = documents.planView(ctx, { level, name: "Angles", scale: 24 });
      drafting.dimension(ctx, { view, kind: "angular", id: "angle", ...spec });
    },
  }));
  const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

  it("stores the vertex and a point on each arm, and prints the angle between the arms", async () => {
    const output = await draw({ points: [at(0, 0), at(3, 0), at(2, 2)], offset: units.in(0.5) });
    if (output.kind !== "edits") throw new Error(output.kind);
    let snapshot: ModelState | undefined;
    const checked = checkScriptOutput(empty, output, { features: SERVER_FEATURES, pictures: false, onAfterEdits: (m) => { snapshot = m; } });
    if (!checked.ok || !snapshot) throw new Error("The dimension didn't save.");
    const item = snapshot.elements.angle as DrawingItem;
    expect(item.dim).toMatchObject({ kind: "angular", offsetMm: 12.7 });
    expect(item.dim?.chain).toBeUndefined();
    expect(item.points).toHaveLength(3);
    const view = snapshot.elements[item.ownerId] as ViewElement;
    expect(dimensionLabels(snapshot, view, item)).toEqual(["45°"]);
  });

  it("refuses anything that isn't one vertex and two different arms", async () => {
    await expect(draw({ from: at(0, 0), to: at(3, 0) })).rejects.toThrow(/points: \[vertex, onFirstArm, onSecondArm\]/);
    await expect(draw({ points: [at(0, 0), at(3, 0), at(2, 2), at(1, 1)] })).rejects.toThrow(/vertex, onFirstArm, onSecondArm/);
    await expect(draw({ points: [at(0, 0), at(0, 0), at(2, 2)] })).rejects.toThrow(/away from the vertex/);
    await expect(draw({ points: [at(0, 0), at(3, 0), at(6, 0)] })).rejects.toThrow(/point the same way/);
    await expect(draw({ points: [at(0, 0), at(3, 0), at(2, 2)], chain: "continuous" })).rejects.toThrow(/no `chain` or `direction`/);
  });
});
