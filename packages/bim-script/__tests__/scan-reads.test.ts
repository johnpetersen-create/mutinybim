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
