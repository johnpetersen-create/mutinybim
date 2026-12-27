/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
import { PackSet, bindModelPacks, withPackSet } from "@permitzip/bim-pack";
import { CIVIL_PACK } from "@permitzip/bim-pack-civil";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { checkScriptOutput, civil, defineScript, runScript, searchReference, sliceModel, units } from "../src";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

const landXml = `<LandXML version="1.2"><Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="Pad"><Definition surfType="TIN">
<Pnts><P id="1">500 500 6</P><P id="2">520 500 6</P><P id="3">520 520 7</P><P id="4">500 520 7</P></Pnts>
<Faces><F>1 2 3</F><F>1 3 4</F></Faces></Definition></Surface></Surfaces></LandXML>`;
const haul = { swellLow: 1.1, swellHigh: 1.35, bankKgPerM3: 1600, payloadKg: 9000, bodyM3: 5 };
const wholeSite = ["civil.grading_surface", "run_segment", "run_fitting", "part"];

/** Three bites along y = 510 m, in a model with one buried pipe at x = `pipeX` metres. */
async function dig(modelId: string, reads: { levels: boolean; kinds: string[] }, { pipeX = 400, areaOnly = false, surfaceId = "gs-pad", extra = {} } = {}) {
  const set = PackSet.create([CIVIL_PACK]);
  const log = twoLevels(modelId);
  bindModelPacks(log.head.modelId, set);
  withPackSet(set, () => log.ok({
    type: "route_run", idPrefix: "storm", levelId: "L1", domain: "pipe", elevationMm: -3000, size: { shape: "pipe", nominalMm: 300, material: "pe", materialId: "civil.rcp" },
    system: { id: "sys-storm", kind: "civil.storm", name: "Storm 1" }, points: [{ x: pipeX * 1000, y: 400000 }, { x: pipeX * 1000, y: 600000 }],
  }));
  const base = log.head;
  const script = defineScript({
    kind: "layout", reads, parameters: {},
    run(ctx) {
      civil.importLandXml(ctx, { landXml, roles: { Pad: "proposed" } });
      const original = ctx.model.get("gs-pad");
      for (const x of [506, 507.5, 509]) {
        civil.bucketCut(ctx, { surfaceId, at: { x: units.m(x), y: units.m(510) }, width: units.m(2), length: units.m(3), depth: units.m(0.5), label: "North pad", haul, ...extra });
      }
      ctx.report("Haul", ctx.read("civil.grading_surfaces"));
      const mesh = civil.replayBucketCuts(ctx, original);
      ctx.report("Rebuilt", { id: mesh.surfaceId, unit: mesh.linearUnit, triangles: mesh.faces.length });
      ctx.label("Cut three bites");
    },
  });
  const features = Object.values(PROTOCOL_FEATURES);
  const slice = sliceModel(base, script.manifest.reads, [], features);
  const out = await runScript(script, { slice: areaOnly ? { ...slice, areaOnly: true } : slice, scriptHash: modelId, values: {}, packs: set });
  if (out.kind !== "edits") throw new Error("expected edits");
  const checked = withPackSet(set, () => checkScriptOutput(base, out, { features }));
  return { ok: checked.ok, read: out.report?.[0]?.value, rebuilt: out.report?.[1]?.value };
}

test("a script cuts several bites in one run and reads back what they hauled", async () => {
  const { ok, read, rebuilt } = await dig("script-bucket", { levels: true, kinds: wholeSite });
  expect(ok).toBe(true);
  expect(rebuilt).toMatchObject({ id: "gs-pad", unit: "m" });
  expect((rebuilt as { triangles: number }).triangles).toBeGreaterThan(2);
  expect(searchReference("rebuild saved bucket cuts", 3).map(hit => hit.name)).toContain("civil.replayBucketCuts");
  expect(read).toMatchObject({ surfaces: [{ id: "gs-pad", haul: [{ label: "North pad", bites: 3, massKg: 4800, loadsLow: 1, loadsHigh: 1 }] }] });
});

test("a pipe under the second bite stops the script", async () => {
  await expect(dig("script-bucket-pipe", { levels: true, kinds: wholeSite }, { pipeX: 508.7 })).rejects.toThrow(/pipe storm-s1/);
});

test("a script that doesn't read every pipe, or names no surface, is told so", async () => {
  await expect(dig("script-bucket-blind", { levels: true, kinds: ["civil.grading_surface", "part"] })).rejects.toThrow('Add "run_segment", "run_fitting" to reads.kinds');
  await expect(dig("script-bucket-typo", { levels: true, kinds: wholeSite }, { surfaceId: "gs-pda" })).rejects.toThrow("no grading surface gs-pda");
  await expect(dig("script-bucket-area", { levels: true, kinds: wholeSite }, { areaOnly: true })).rejects.toThrow("without a level or zone");
});

test.each(["excavate", "bucket cut", "truck loads haul", "dig a trench"])("the script reference finds it for '%s'", (query) => {
  expect(searchReference(query, 5).map((hit) => hit.name)).toContain("civil.bucketCut");
});

test.each(["excavate a pad", "cut dirt", "trips of soil"])("finds the bucket operation in the first three results for '%s'", (query) => {
  expect(searchReference(query, 3).map((hit) => hit.name)).toContain("civil.bucketCut");
});

test.each([
  [{ phaseID: "phase-old" }, /phaseID.*phaseId/],
  [{ haul: { ...haul, paylodKg: 100 } }, /paylodKg.*payloadKg/],
  [{ at: { x: units.m(506), y: units.m(510), z: units.m(1) } }, /civil.bucketCut at.*z/],
] as const)("refuses an ignored cut option before digging (%o)", async (extra, message) => {
  await expect(dig("script-bucket-options", { levels: true, kinds: wholeSite }, { extra })).rejects.toThrow(message);
});
