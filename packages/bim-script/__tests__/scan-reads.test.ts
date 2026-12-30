/**
 * @jest-environment node
 *
 * #2272: a script reads a linked point cloud only through the run's slice. The host attaches the sample when the
 * script declares `reads.pointClouds`; the slice keeps it through its schema; without the read, the kit refuses.
 */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseScanCloud } from "@permitzip/bim-first-party/seed";
import { DEFAULT_SETTINGS, asRevision, executeCommand, withUpgradePolicy, type ModelState } from "@permitzip/bim-kernel";
import type { ScriptReads } from "@permitzip/bim-library";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, modelSliceSchema, runScript, sliceModel, units, type ScriptOutput } from "../src";

installFirstPartyAddOns();

const features = new Set<string>(SERVER_FEATURES);
const withFeatures = <T>(fn: () => T): T => withUpgradePolicy((f) => features.has(f), fn);
const cloud = showcaseScanCloud();

function model(): ModelState {
  const empty: ModelState = { modelId: "scan-reads", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  const made = withFeatures(() => executeCommand(empty, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 }));
  if (!made.ok) throw new Error(made.error.message);
  return made.model;
}

async function run(reads: ScriptReads, body: Parameters<typeof defineScript>[0]["run"]) {
  const script = defineScript({ kind: "layout", reads, parameters: {}, run: body });
  const slice = modelSliceSchema.parse(sliceModel(model(), script.manifest.reads, [], SERVER_FEATURES, {}, { pointClouds: [cloud] }));
  return { slice, output: (await withFeatures(() => runScript(script, { slice, values: {}, scriptHash: "sha256:scan-reads" }))) as ScriptOutput };
}

it("keeps the host's sample in the slice only when the script reads point clouds", async () => {
  const sliceFor = (reads: ScriptReads) => modelSliceSchema.parse(sliceModel(model(), reads, [], SERVER_FEATURES, {}, { pointClouds: [cloud] }));
  expect(sliceFor({ levels: true, pointClouds: true }).pointClouds?.[0]?.points).toHaveLength(cloud.points.length);
  expect(sliceFor({ levels: true }).pointClouds).toBeUndefined();
});

it("preserves newer cloud metadata through the runner schema without relaxing known limits", () => {
  const slice = sliceModel(model(), { levels: true, pointClouds: true }, [], SERVER_FEATURES, {}, { pointClouds: [cloud] });
  const enriched = {
    ...cloud, sourceVersion: 2,
    basis: { ...cloud.basis, sourceLabel: "survey" },
    crs: { ...cloud.crs, records: [{ where: "vlr", recordId: 2112, bytes: 10, note: "test" }], revision: 3 },
    headerBounds: { ...cloud.headerBounds, exact: false },
    boundsMm: { ...cloud.boundsMm, sampled: true },
  };
  expect(modelSliceSchema.parse({ ...slice, pointClouds: [enriched] }).pointClouds?.[0]).toEqual(enriched);
  expect(modelSliceSchema.safeParse({ ...slice, pointClouds: [{ ...enriched, points: [1, 2] }] }).success).toBe(false);
});

it("refuses a scan read the script didn't declare", async () => {
  await expect(run({ levels: true }, (ctx) => { building.scanLinks(ctx); })).rejects.toThrow(/Declare reads: \{ pointClouds: true \}/);
});

it("reads the link as stated, cuts it and fits the room's walls", async () => {
  const { output } = await run({ levels: true, pointClouds: ["showcase-scan"] }, (ctx) => {
    const [scan] = building.scanLinks(ctx);
    const cut = building.scanSlice(ctx, { link: "showcase-scan", level: "Level 1", at: units.m(1.2), thickness: units.mm(100) });
    const fits = building.fitWalls(ctx, cut);
    ctx.report("scan", { scan, count: cut.count, fits: fits.length, faces: fits.map((f) => f.faces) });
  });
  const report = (output as { report?: { label: string; value: unknown }[] }).report?.[0]?.value as Record<string, unknown>;
  expect(report.scan).toMatchObject({ link: "showcase-scan", units: "m", synthetic: true, basis: { kind: "stated" }, crs: { wkt: null, interpreted: false } });
  expect(report.count).toBeGreaterThan(500);
  expect(report.fits).toBe(6);
  expect(report.faces).toEqual([2, 2, 2, 2, 2, 2]);
});

it("says which links there are when a script names one that isn't linked", async () => {
  await expect(run({ levels: true, pointClouds: true }, (ctx) => {
    building.scanSlice(ctx, { link: "nope", at: units.m(1) });
  })).rejects.toThrow(/No linked point cloud "nope". This run has showcase-scan/);
});

it("says which part of a wall the scan didn't measure, and refuses a gap finer than the sample", async () => {
  const spec = { link: "showcase-scan", tolerance: units.mm(10) };
  const { output } = await run({ levels: true, pointClouds: true }, (ctx) => {
    // The south wall, carried 2 m past the scanned room's corner.
    const wall = building.wall(ctx, { id: "long", level: "Level 1", from: { x: units.m(-60), y: units.m(92) }, to: { x: units.m(-52), y: units.m(92) }, thickness: units.mm(200), height: units.m(2.7) });
    ctx.report("deviation", building.scanDeviation(ctx, { ...spec, walls: [wall] }));
  });
  const report = (output as { report?: { value: unknown }[] }).report?.[0]?.value as { partlyMeasured: number; gapMm: number; walls: { unmeasured: { fromMm: number; toMm: number }[]; measuredMm: number }[] };
  expect(report).toMatchObject({ partlyMeasured: 1, gapMm: 250 });
  expect(report.walls[0]?.unmeasured).toHaveLength(1);
  expect(report.walls[0]?.unmeasured[0]?.toMm).toBe(8000);
  expect(report.walls[0]?.unmeasured[0]?.fromMm).toBeGreaterThan(5800);
  expect(report.walls[0]?.unmeasured[0]?.fromMm).toBeLessThan(6150);
  await expect(run({ levels: true, pointClouds: true }, (ctx) => {
    const wall = building.wall(ctx, { id: "w", level: "Level 1", from: { x: units.m(-60), y: units.m(92) }, to: { x: units.m(-54), y: units.m(92) }, thickness: units.mm(200), height: units.m(2.7) });
    building.scanDeviation(ctx, { ...spec, walls: [wall], gap: units.mm(1) });
  })).rejects.toThrow(/Gap is at least \S.* for this scan: its sample has a point about every/);
});

it("does not treat points on the chord as coverage of an arched wall", async () => {
  const { output } = await run({ levels: true, pointClouds: true }, (ctx) => {
    const wall = building.wall(ctx, { id: "arc", level: "Level 1", from: { x: units.m(-60), y: units.m(92) }, to: { x: units.m(-54), y: units.m(92) }, thickness: units.mm(200), height: units.m(2.7) });
    ctx.edit({ type: "set_element_placement", elementId: wall, placement: { kind: "path", levelId: "L1", start: { x: -60000, y: 92000 }, segments: [{ kind: "arc", to: { x: -54000, y: 92000 }, bulge: 1 }], offsetMm: 0, lateral: "center" } });
    ctx.report("arc", building.scanDeviation(ctx, { link: "showcase-scan", tolerance: units.mm(10), walls: [wall] }));
  });
  const report = output.report?.[0]?.value as { walls: { measuredMm: number; unmeasured: { fromMm: number; toMm: number }[] }[] };
  // The sample is along a straight wall. The semicircle between the same endpoints
  // extends three metres outside the scanned room, so its middle is unseen.
  expect(report.walls[0]?.measuredMm).toBeLessThan(1000);
  expect(report.walls[0]?.unmeasured.some((u) => u.toMm - u.fromMm > 8000)).toBe(true);
});
