/**
 * @jest-environment node
 *
 * A swept path that crosses a modelled curb must not pass. The curb can be a
 * feature line or any solid standing above the pavement. Flush edges, the
 * pavement itself and things below grade or overhead are not in the way.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asElementId, asRevision, DEFAULT_SETTINGS, gatedRecordFeatures, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { PackSet, runPackCalc, runPackLint } from "@permitzip/bim-pack";
import { CIVIL_PACK, gradingSurfaceRecord } from "@permitzip/bim-pack-civil";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { qty, type Measure } from "@permitzip/bim-units";
import { building, civil, defineScript, runScript, sliceModel, units, type ScriptContext } from "../src";
import { Log } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();
const CIVIL = PackSet.create([CIVIL_PACK]);
const { ft, in: inch } = units;
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];
const car = { id: "car", name: "Passenger car", widthFt: 7, wheelbaseFt: 11, frontOverhangFt: 3, rearOverhangFt: 5, maxSteerAngleDeg: 31.6 };

const rect = (x0: number, x1: number, y0 = -20, y1 = 20) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => ({ x: ft(x!), y: ft(y!) }));
/** A 6 in wide band across the path at x = 30 ft. */
const band = (ctx: ScriptContext, id: string, base: Measure, height: Measure, x = 30) => building.sweep(ctx, {
  level: "L1", id, base, points: [{ x: ft(x), y: ft(-20) }, { x: ft(x), y: ft(20) }], material: "civil.concrete_sidewalk",
  section: [{ x: inch(0), y: inch(0) }, { x: inch(6), y: inch(0) }, { x: inch(6), y: height }, { x: inch(0), y: height }],
});
const paving = (ctx: ScriptContext, id: string, x0: number, x1: number, more: Partial<Parameters<typeof building.floor>[1]> = {}) =>
  building.floor(ctx, { level: "L1", id: `site-slab-${id}`, thickness: inch(6), points: rect(x0, x1), ...more });
const drive = (ctx: ScriptContext) => civil.featureLine(ctx, {
  id: "drive", name: "SU-30 drive", role: "swept_path", level: "L1", vertices: [0, 60].map((x) => ({ x: ft(x), y: ft(0), elevation: ft(0) })),
});

async function site(draw: (ctx: ScriptContext) => void): Promise<Log> {
  const log = new Log({ modelId: "swept-solids", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS } as ModelState);
  await script(log, { levels: true }, (ctx) => {
    building.level(ctx, { name: "L1", elevation: ft(0), id: "L1" });
    draw(ctx);
  });
  return log;
}

async function script(log: Log, reads: ScriptReads, run: (ctx: ScriptContext) => void) {
  const def = defineScript({ kind: "layout", reads, run });
  const out = await runScript(def, { slice: sliceModel(log.head, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:swept" });
  if (out.kind === "edits") for (const batch of out.batches) log.ok(batch);
  return out;
}

async function sweep(log: Log, spec: Parameters<typeof civil.sweptPath>[1] = {}, reads: ScriptReads = { calc: ["civil.swept_path"] }) {
  let result: ReturnType<typeof civil.sweptPath> | undefined;
  await script(log, reads, (ctx) => {
    result = civil.sweptPath(ctx, { vehicle: car, centerlineFt: [{ xFt: 0, yFt: 0 }, { xFt: 60, yFt: 0 }], ...spec });
    ctx.report("checked", result.ok);
  });
  if (!result?.ok) throw new Error(result ? result.reason : "The check did not run.");
  const { run } = result;
  const value = (key: string) => run.values.find((v) => v.key === key)?.value;
  return {
    status: value("status"), value,
    text: run.steps.map((s) => s.detail).join("\n"),
    errors: run.issues.filter((i) => i.severity === "error"),
    warnings: run.issues.filter((i) => i.severity === "warning").map((i) => i.message),
  };
}

test("a curb drawn as a sweep across the path is a conflict, as a curb_top line is", async () => {
  const swept = await sweep(await site((ctx) => band(ctx, "curb", inch(0), inch(6))));
  expect(swept.status).toBe("CONFLICT");
  expect(swept.errors).toEqual([expect.objectContaining({ elementIds: ["curb"], message: `Passenger car swept envelope meets "curb", which stands 6" above the pavement.` })]);

  // Stations 100 ft apart still can't step over it.
  expect((await sweep(await site((ctx) => band(ctx, "curb", inch(0), inch(6))), { stepFt: 100 })).status).toBe("CONFLICT");

  const line = await sweep(await site((ctx) => civil.featureLine(ctx, {
    id: "top", name: "Curb top", role: "curb_top", level: "L1", vertices: [-20, 20].map((y) => ({ x: ft(30), y: ft(y), elevation: inch(6) })),
  })));
  expect(line.status).toBe("CONFLICT");
  expect(line.errors.map((e) => e.message)).toEqual([expect.stringContaining(`clips curb "Curb top"`)]);
  expect(line.value("checked_curb_lines")).toBe(1);
});

test("a clear path says what it was compared with, and never that curbs were clear when none were found", async () => {
  const clear = await sweep(await site((ctx) => paving(ctx, "pave", -20, 80)));
  expect(clear.status).toBe("PASS");
  expect(clear.text).toContain("0 curb lines, 0 planting beds, 0 parking bays, 0 building footprints");
  expect(clear.text).not.toMatch(/zero conflicts across curbs/i);
  expect(clear.warnings).toEqual([expect.stringContaining("No curb line was found near the path")]);
  expect(clear.value("checked_curb_lines")).toBe(0);

  const beside = await sweep(await site((ctx) => civil.featureLine(ctx, {
    id: "top", name: "Curb top", role: "curb_top", level: "L1", vertices: [0, 60].map((x) => ({ x: ft(x), y: ft(10), elevation: inch(6) })),
  })));
  expect(beside).toMatchObject({ status: "PASS", warnings: [] });
  expect(beside.text).toContain("1 curb line,");

  // A curb line across the site says nothing about the curbs here.
  const far = await sweep(await site((ctx) => civil.featureLine(ctx, {
    id: "far", name: "Far curb", role: "curb_top", level: "L1", vertices: [0, 60].map((x) => ({ x: ft(x), y: ft(300), elevation: inch(6) })),
  })));
  expect(far.value("checked_curb_lines")).toBe(0);
  expect(far.warnings).toEqual([expect.stringContaining("No curb line was found near the path")]);

  const off = runPackCalc(CIVIL, { calc: "civil.swept_path", inputs: { vehicle: car, centerlineFt: [{ xFt: 0, yFt: 0 }, { xFt: 60, yFt: 0 }], checkModelObstacles: false } });
  if (!off.ok) throw new Error(off.reason);
  expect(off.run.issues.map((i) => i.message)).toContainEqual(expect.stringContaining("Model obstacles were not checked"));
});

test.each<[string, (ctx: ScriptContext) => void]>([
  ["the paving it drives on", (ctx) => paving(ctx, "pave", -20, 80)],
  ["a band flush with the paving", (ctx) => { paving(ctx, "pave", -20, 80); band(ctx, "band", inch(-6), inch(6)); }],
  ["two pavings that meet level", (ctx) => { paving(ctx, "a", -20, 30); paving(ctx, "b", 30, 80); }],
  ["paving raised as a whole above the level", (ctx) => { paving(ctx, "pave", -20, 80, { baseOffset: ft(2) }); band(ctx, "band", ft(1.5), inch(6)); }],
  ["a ramp that leaves the paving level", (ctx) => { paving(ctx, "flat", -20, 20); paving(ctx, "ramp", 20, 80, { slope: { directionDeg: 0, pitch: 0.08 } }); }],
  ["a pipe trench cap below grade", (ctx) => { paving(ctx, "pave", -20, 80); band(ctx, "buried", ft(-4), ft(1)); }],
  ["a canopy edge overhead", (ctx) => { paving(ctx, "pave", -20, 80); band(ctx, "canopy", ft(14), ft(1)); }],
  ["a curb beside the path", (ctx) => { paving(ctx, "pave", -20, 80); band(ctx, "curb", inch(0), inch(6), 75); }],
])("%s is not a conflict", async (_name, draw) => {
  expect((await sweep(await site(draw))).errors).toEqual([]);
});

test("overhead solids are counted as not checked", async () => {
  const r = await sweep(await site((ctx) => band(ctx, "canopy", ft(14), ft(1))));
  expect(r.text).toContain("Not checked: 1 overhead");
});

test("a site wall, a raised walk and a curb on raised paving are each measured from the pavement", async () => {
  const wall = await sweep(await site((ctx) => { paving(ctx, "pave", -20, 80); building.wall(ctx, { level: "L1", id: "wall", from: { x: ft(30), y: ft(-20) }, to: { x: ft(30), y: ft(20) }, thickness: inch(8), height: ft(3) }); }));
  expect(wall.errors.map((e) => e.message)).toEqual([expect.stringContaining(`stands 36" above the pavement`)]);

  const walk = await sweep(await site((ctx) => { paving(ctx, "pave", -20, 30); paving(ctx, "walk", 30, 36, { baseOffset: inch(6) }); }));
  expect(walk.errors.map((e) => e.elementIds)).toEqual([["site-slab-walk"]]);

  const raised = await sweep(await site((ctx) => { paving(ctx, "pave", -20, 80, { baseOffset: ft(2) }); band(ctx, "curb", ft(2), inch(6)); }));
  expect(raised.errors.map((e) => e.message)).toEqual([expect.stringContaining(`stands 6" above the pavement`)]);
});

test("a truck over an opening stands on the paving below, including when another slab spans the route", async () => {
  const on = async (through: boolean) => sweep(await site((ctx) => {
    paving(ctx, "low", -20, 80, { baseOffset: inch(6) });
    paving(ctx, "high", -20, 80, { baseOffset: ft(2), holes: [through ? rect(-18, 78, -10, 10) : rect(-18, 78, 10, 16)] });
    band(ctx, "curb", inch(6), inch(6));
  }));
  expect((await on(true)).errors).toEqual([expect.objectContaining({ elementIds: ["curb"], message: expect.stringContaining(`stands 6" above the pavement`) })]);
  expect((await on(false)).status).toBe("PASS");
});

test("a 7 ft car meets the raised edges of a 4 ft opening but fits through a 10 ft opening", async () => {
  const through = async (widthFt: number) => sweep(await site((ctx) => {
    paving(ctx, "low", -20, 80, { baseOffset: inch(6) });
    paving(ctx, "high", -20, 80, { baseOffset: ft(2), holes: [rect(-18, 78, -widthFt / 2, widthFt / 2)] });
  }));
  expect((await through(4)).errors).toEqual([expect.objectContaining({ elementIds: ["site-slab-high"], message: expect.stringContaining(`stands 18" above the pavement`) })]);
  expect((await through(10)).status).toBe("PASS");
});

test("a removed pavement cannot hide a curb on a new path or at completion", async () => {
  const log = await site((ctx) => { paving(ctx, "old", -20, 80, { baseOffset: ft(2) }); band(ctx, "curb", inch(0), inch(6)); drive(ctx); });
  const route = { centerlineFt: undefined, featureLineId: "drive" };
  expect((await sweep(log, route)).status).toBe("PASS");
  await script(log, { all: true }, (ctx) => building.setPhases(ctx, ["site-slab-old"], { created: "Existing", demolished: "New construction" }));
  expect((await sweep(log, route)).errors.map((e) => e.elementIds)).toEqual([["curb"]]);
  expect((await sweep(log)).errors.map((e) => e.elementIds)).toEqual([["curb"]]);
  await script(log, { all: true }, (ctx) => building.setPhases(ctx, ["drive"], { created: "Existing" }));
  // The drive spans both phases. Only the new curb stands after demolition.
  expect((await sweep(log, route)).errors.map((e) => e.elementIds)).toEqual([["curb"]]);
  // Replacing the old pavement before the new curb opens restores support.
  await script(log, { all: true }, (ctx) => paving(ctx, "replacement", -20, 80, { baseOffset: ft(2) }));
  expect((await sweep(log, route)).status).toBe("PASS");
});

test.each([false, true])("a grading surface removed before the drive cannot hide its curb (selected %s)", async (selected) => {
  const log = await site((ctx) => { band(ctx, "curb", inch(0), inch(6)); drive(ctx); });
  const surface = gradingSurfaceRecord(asElementId("gs"), {
    id: "gs", name: "Temporary grade", role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm",
    points: [[-40, -40], [100, -40], [100, 40], [-40, 40]].map(([x, y], i) => ({ id: String(i), easting: qty("length", x! * 304.8, "mm"), northing: qty("length", y! * 304.8, "mm"), elevation: qty("length", 300, "mm") })),
    faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
  });
  const route = { centerlineFt: undefined, featureLineId: "drive", ...(selected ? { terrain: { surfaceId: "gs", maxGradePct: 5 } } : {}) };
  log.head = { ...log.head, elements: { ...log.head.elements, gs: surface } };
  expect((await sweep(log, route)).status).toBe("PASS");
  await script(log, { all: true }, (ctx) => building.setPhases(ctx, ["gs"], { created: "Existing", demolished: "New construction" }));
  expect((await sweep(log, route)).errors.map((e) => e.elementIds)).toContainEqual(["curb"]);
  await script(log, { all: true }, (ctx) => building.setPhases(ctx, ["drive"], { created: "Existing" }));
  expect((await sweep(log, route)).errors.map((e) => e.elementIds)).toContainEqual(["curb"]);
});

test("heights follow a sloped grading surface, not the level", async () => {
  const zMm = (xFt: number) => xFt * 304.8 * 0.05;
  const surface = gradingSurfaceRecord(asElementId("gs"), {
    id: "gs", name: "Proposed", role: "proposed", linearUnit: "mm", sourceLinearUnit: "mm",
    points: [[-20, -40], [80, -40], [80, 40], [-20, 40]].map(([x, y], i) => ({ id: String(i), easting: qty("length", x! * 304.8, "mm"), northing: qty("length", y! * 304.8, "mm"), elevation: qty("length", zMm(x!), "mm") })),
    faces: [{ a: 0, b: 1, c: 2 }, { a: 0, b: 2, c: 3 }],
  });
  const graded = async (draw: (ctx: ScriptContext) => void) => {
    const log = await site(draw);
    log.head = { ...log.head, elements: { ...log.head.elements, gs: surface } };
    return sweep(log);
  };
  // The surface is 18 in up at x = 30 ft. A band to that height is flush. One 6 in higher is a curb.
  const flush = await graded((ctx) => band(ctx, "band", ft(1), inch(6)));
  expect(flush.errors).toEqual([]);
  expect(flush.text).toContain("Heights are from a grading surface.");
  expect((await graded((ctx) => band(ctx, "curb", ft(1), inch(12)))).errors.map((e) => e.elementIds)).toEqual([["curb"]]);
});

test("a curb demolished before the path's phase is out of the way", async () => {
  const log = await site((ctx) => { band(ctx, "curb", inch(0), inch(6)); drive(ctx); });
  expect((await sweep(log, { centerlineFt: undefined, featureLineId: "drive" })).status).toBe("CONFLICT");
  await script(log, { all: true }, (ctx) => building.setPhases(ctx, ["curb"], { created: "Existing", demolished: "New construction" }));
  expect((await sweep(log, { centerlineFt: undefined, featureLineId: "drive" })).status).toBe("PASS");
});

test("a script that read part of the model is refused, not told that the path is clear", async () => {
  const log = await site((ctx) => { band(ctx, "curb", inch(0), inch(6)); drive(ctx); });
  await expect(sweep(log, {}, { kinds: ["civil.feature_line"] })).rejects.toThrow(/reads/);
});

test("the model check finds the same curb", async () => {
  const found = (log: Log) => runPackLint(log.head, CIVIL).filter((f) => f.rule === "civil.swept_path_conflict").map((f) => f.elementIds);
  expect(found(await site((ctx) => { band(ctx, "curb", inch(0), inch(6)); drive(ctx); }))).toEqual([["curb", "drive"]]);
  expect(found(await site((ctx) => { band(ctx, "band", inch(-6), inch(6)); drive(ctx); }))).toEqual([]);
});
