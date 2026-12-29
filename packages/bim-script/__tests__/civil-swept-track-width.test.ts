/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { showcaseSweptTerrain } from "../../bim-first-party/src/seed/showcase-swept-terrain";
import { CIVIL_MATERIAL } from "@permitzip/bim-pack-civil";
import { buildSheetSceneFor, gatedRecordFeatures, sceneToSvg, sheetProof } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";
import { civil, defineScript, runScript, sliceModel, type CivilDesignVehicleSpec } from "../src";
import example from "../examples/civil-swept-terrain";

installFirstPartyAddOns();
const FEATURES = [...new Set([...Object.values(PROTOCOL_FEATURES), ...gatedRecordFeatures()])];

function trialRoute(metric = false) {
  const log = twoLevels("track-width");
  log.ok({ type: "create_element_type", typeId: "type-slab-civil-concrete", name: "Site concrete", forKinds: ["slab"], values: { "material.id": CIVIL_MATERIAL.concreteSidewalk } });
  for (const command of showcaseSweptTerrain()) log.ok(command);
  if (metric) log.ok({ type: "set_model_unit_system", unitSystem: "metric", expected: "imperial" });
  return log.head;
}

test("actual C-107/C-108 seed and runnable script expose measured spacing, not just its label", async () => {
  const model = trialRoute();
  const slice = sliceModel(model, example.manifest.reads, [], FEATURES);
  const result = await runScript(example, { slice, values: {}, scriptHash: "sha256:c108" });
  if (result.kind !== "edits") throw new Error("Expected read-only terrain report");
  expect(result.steps).toBe(0);
  expect(result.report).toEqual(expect.arrayContaining([
    expect.objectContaining({ label: "C-107 route B · custom yard truck", value: expect.objectContaining({ trackWidthFt: 6.5, status: "CONFLICT", peakGradePct: expect.closeTo(12, 6) }) }),
    expect.objectContaining({ label: "C-108 shoulder · measured wheel spacing", value: { assumed: { status: "CONFLICT", firstConflictMm: 0 }, measured: { status: "PASS", firstConflictMm: null } } }),
    expect.objectContaining({ label: "fl-c108-mild-gap", value: expect.objectContaining({ status: "NOT_EVALUATED" }) }),
    expect.objectContaining({ label: "C-108 sampled seam · same face geometry in reversed order", value: expect.objectContaining({
      lowFirst: expect.objectContaining({status:"CONFLICT",findings:expect.arrayContaining([expect.stringContaining("cross_slope_exceeded")])}),
      highFirst: expect.objectContaining({status:"CONFLICT",findings:expect.arrayContaining([expect.stringContaining("cross_slope_exceeded")])}),
      exactStep: expect.objectContaining({status:"NOT_EVALUATED",findings:expect.arrayContaining([expect.stringContaining("disagreeing elevations")])}),
      equalHeight: expect.objectContaining({status:"PASS"}),
    }) }),
  ]));
  const svg = sceneToSvg(buildSheetSceneFor(model, "sheet-c108", { projectName: "Showcase" })).replace(/\u00a0/g, " ");
  expect(svg).toContain("1800 mm MEASURED SPACING BOTH WHEELS STAY LEVEL");
  expect(svg).toContain("CROSS SLOPE EXCEEDED");
  expect(svg).toContain("FACE-ORDER SEAM STUDY");
  expect(svg).toContain("SU-30  /  LOW FIRST  /  TERRAIN CONFLICT");
  expect(svg).toContain("SU-30  /  HIGH FIRST  /  TERRAIN CONFLICT");
  expect(svg).toContain("SU-30  /  EXACT STEP  /  TERRAIN NOT EVALUATED");
  expect(svg).toContain("SU-30  /  EQUAL HEIGHTS  /  TERRAIN PASS");
  for (const project of [model, trialRoute(true)]) {
    for (const id of ["sheet-c107", "sheet-c108"]) expect(sheetProof(project, id).findings).toEqual([]);
  }

  // Same script-kit boundary used by the real example, not only direct calc calls.
  const bad: readonly unknown[] = ["7", null, true, -1, 0, 0.01, Infinity, NaN, 9];
  const def = defineScript({ kind: "layout", reads: { calc: ["civil.swept_path"] }, run(ctx) {
    const base = { id: "x", name: "Synthetic", widthFt: 8, wheelbaseFt: 20, frontOverhangFt: 4, rearOverhangFt: 6, maxSteerAngleDeg: 31.5 };
    const trailer = { widthFt: 8, wheelbaseFt: 20, frontOverhangFt: 0, rearOverhangFt: 6, kingpinOffsetFt: 0 };
    for (const trackWidthFt of bad) {
      for (const vehicle of [{ ...base, trackWidthFt }, { ...base, trailer: { ...trailer, trackWidthFt } }]) {
        const r = civil.sweptPath(ctx, { vehicle: vehicle as CivilDesignVehicleSpec, featureLineId: "fl-c108-cross" });
        ctx.report("invalid", r.ok);
      }
    }
  } });
  const refused = await runScript(def, { slice: sliceModel(model, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:reject-track" });
  if (refused.kind !== "edits") throw new Error("Expected read-only invalid-input report");
  expect(refused.steps).toBe(0);
  expect(refused.report?.map(row => row.value)).toEqual(Array(18).fill(false));
});

test("a misplaced trackWidthFt cannot silently pass on assumed wheel spacing", async () => {
  const model = trialRoute();
  const def = defineScript({ kind: "layout", reads: { levels: true, kinds: ["civil.feature_line", "civil.grading_surface"], calc: ["civil.swept_path"] }, run(ctx) {
    // The 1810.512 mm default stays on the flat. A 2050 mm spacing reaches the drop.
    const vehicle = { id: "narrow", name: "Narrow", widthFt: 6.75, wheelbaseFt: 20, frontOverhangFt: 4, rearOverhangFt: 6, maxSteerAngleDeg: 31.5 };
    const route = { featureLineId: "fl-c108-cross", terrain: { surfaceId: "gs-c108-cross", maxCrossSlopePct: 3 } };
    const trackWidthFt = 2050 / 304.8;
    for (const spec of [{ ...route, vehicle }, { ...route, vehicle: { ...vehicle, trackWidthFt } }, { ...route, vehicle, trackWidthFt }]) {
      try {
        const result = civil.sweptPath(ctx, spec);
        ctx.report("status", result.ok ? result.run.values.find(row => row.key === "status")?.value : result.reason);
      } catch (error) {
        ctx.report("status", String(error));
      }
    }
  } });
  const result = await runScript(def, { slice: sliceModel(model, def.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:misplaced-track" });
  if (result.kind !== "edits") throw new Error("Expected a read-only spacing report");
  expect(result.steps).toBe(0);
  expect(result.report?.map(row => row.value)).toEqual(["PASS", "CONFLICT", expect.stringContaining("Unknown civil.sweptPath option \"trackWidthFt\"")]);
});
