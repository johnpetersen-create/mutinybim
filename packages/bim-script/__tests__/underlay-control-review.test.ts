/** @jest-environment node */
import { DEFAULT_SETTINGS, SITE_CRS_FEATURE, UNDERLAYS_CAD_3D_FEATURE, asRevision, planCommit, withUpgradePolicy, type Command, type ModelState } from "@permitzip/bim-kernel";
import { building, defineScript, documents, runScript, sliceModel, units, type ScriptContext } from "../src";
import type { UnderlayControlReview, UnderlayControlReviewSpec } from "../src/underlay-controls";

const EMPTY: ModelState = { modelId: "native-control-demo", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
const FEATURES = [SITE_CRS_FEATURE, UNDERLAYS_CAD_3D_FEATURE];
const READS = { levels: true, kinds: ["site", "drawing_underlay"] };
const DATUM = { crsCode: "LOCAL:1", horizontalDatum: "Sample grid", verticalDatum: "Sample datum" };
const ARCH = [{ benchmarkId: "CP-1", source: { x: 0, y: 0 } }, { benchmarkId: "CP-2", source: { x: 1000, y: 0 } }];
const STRUCT = [{ benchmarkId: "CP-1", source: { x: 0, y: 0 } }, { benchmarkId: "CP-2", source: { x: 0, y: -100 } }];

async function preview(model: ModelState, run: (ctx: ScriptContext) => void) {
  const script = defineScript({ kind: "layout", reads: READS, parameters: {}, run });
  return runScript(script, { slice: sliceModel(model, script.manifest.reads, [], FEATURES), values: {}, scriptHash: "sha256:native-control" });
}
function commit(model: ModelState, command: Command): ModelState {
  const result = withUpgradePolicy((feature) => FEATURES.includes(feature), () =>
    planCommit(model, [], { baseRevision: model.revision, idempotencyKey: `underlay-control-${model.revision}`, actor: { id: "sample", name: "Sample", kind: "human" }, command }, () => "2026-12-05T00:00:00.000Z"));
  if (!result.ok) throw new Error(result.error.message);
  return result.model;
}
async function review(model: ModelState, id: string, controls: UnderlayControlReviewSpec["controls"], extra?: Partial<UnderlayControlReviewSpec>) {
  const output = await preview(model, (ctx) => {
    ctx.report("Review", documents.reviewUnderlayControls(ctx, { underlayId: id, ...DATUM, tolerance: units.mm(2), controls, ...extra }));
  });
  if (output.kind === "edits") expect(output.batches).toHaveLength(0);
  const result = output.report?.find((row) => row.label === "Review")?.value;
  expect(result).toBeDefined();
  return result as UnderlayControlReview;
}

it("reconciles independent drawing units and rotation against one site and refuses stale or unchecked controls", async () => {
  const output = await preview(EMPTY, (ctx) => {
    ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 10000, northSouth: 20000, elevation: 3000 } });
    ctx.edit({ type: "set_true_north", angleDeg: 90 });
    ctx.edit({ type: "set_site_crs", ...DATUM, linearUnit: "m", benchmarks: [
      { id: "CP-1", name: "First control", eastingMm: 8000, northingMm: 21000, elevationMm: 3000 },
      { id: "CP-2", name: "Second control", eastingMm: 8000, northingMm: 22000, elevationMm: 3000 },
    ] });
    const level = building.level(ctx, { id: "L1", name: "Ground", elevation: units.mm(0) });
    const host = { kind: "level", level } as const;
    const modelAt = { x: units.mm(1000), y: units.mm(2000) };
    const layers = [{ name: "CONTROLS" }];
    documents.linkCad(ctx, { id: "architecture", name: "Architecture.dxf", format: "dxf", host, modelAt,
      vectors: { unit: "mm", layers, segments: [{ x1: 0, y1: 0, x2: 1000, y2: 0 }] } });
    documents.linkCad(ctx, { id: "structure", name: "Structure.dxf", format: "dxf", host, modelAt, rotationDeg: 90,
      vectors: { unit: "cm", layers, segments: [{ x1: 0, y1: 0, x2: 0, y2: -100 }] } });
  });
  if (output.kind !== "edits") throw new Error("expected editable preview");
  const saved = output.batches.reduce((model, batch) => commit(model, batch), EMPTY);
  const original = JSON.stringify(saved);
  const arch = await review(saved, "architecture", ARCH);
  const struct = await review(saved, "structure", STRUCT);
  expect(arch).toMatchObject({ status: "aligned", sourceUnit: "mm", sourceEvidence: "stored_underlay_vectors",
    controls: [{ actualSharedMm: { eastWest: 8000, northSouth: 21000, elevation: 3000 } }, { actualSharedMm: { eastWest: 8000, northSouth: 22000, elevation: 3000 } }] });
  expect(struct).toMatchObject({ status: "aligned", sourceUnit: "cm", controls: arch.controls });
  expect(struct.basisDigest).not.toEqual(arch.basisDigest);
  const anotherLevel = commit(saved, { type: "create_level", levelId: "L2", name: "Upper", elevationMm: 3000 });
  expect(await review(anotherLevel, "architecture", ARCH, { expectedBasisDigest: arch.basisDigest })).toMatchObject({ status: "aligned", basisDigest: arch.basisDigest });
  const shifted = commit(saved, { type: "edit_underlay", underlayId: "architecture", modelAt: { x: 1000, y: 1993 }, locked: false });
  expect(await review(shifted, "architecture", ARCH, { expectedBasisDigest: arch.basisDigest })).toMatchObject({ status: "stale_basis",
    controls: [{ residualMm: 7 }, { residualMm: 7 }] });
  expect(await review(shifted, "architecture", ARCH)).toMatchObject({ status: "mismatch" });
  expect(await review(saved, "architecture", [ARCH[0]!, { ...ARCH[1]!, source: { x: 999, y: 0 } }])).toMatchObject({ status: "insufficient_controls",
    controls: [{ status: "within_tolerance" }, { status: "missing_source_point" }] });
  await expect(review(saved, "architecture", ARCH, { verticalDatum: "Another datum" })).rejects.toThrow("exact CRS");
  expect(JSON.stringify(saved)).toBe(original);
});

it("checks independent held-out control points with separate tolerance and refuses unknown options or overlapping points", async () => {
  const output = await preview(EMPTY, (ctx) => {
    ctx.edit({ type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 10000, northSouth: 20000, elevation: 3000 } });
    ctx.edit({ type: "set_site_crs", ...DATUM, linearUnit: "m", benchmarks: [
      { id: "CP-1", name: "First control", eastingMm: 10000, northingMm: 20000, elevationMm: 3000 },
      { id: "CP-2", name: "Second control", eastingMm: 11000, northingMm: 20000, elevationMm: 3000 },
      { id: "HO-1", name: "Held-out check", eastingMm: 10500, northingMm: 20500, elevationMm: 3000 },
      { id: "HO-2", name: "Held-out drifted", eastingMm: 11004, northingMm: 21003, elevationMm: 3000 },
    ] });
    const level = building.level(ctx, { id: "L1", name: "Ground", elevation: units.mm(0) });
    documents.linkCad(ctx, {
      id: "site-cad", name: "Site.dxf", format: "dxf", host: { kind: "level", level }, modelAt: { x: units.mm(0), y: units.mm(0) },
      vectors: { unit: "mm", layers: [{ name: "CONTROLS" }], segments: [{ x1: 0, y1: 0, x2: 1000, y2: 0 }, { x1: 500, y1: 500, x2: 1000, y2: 1000 }] },
    });
  });
  if (output.kind !== "edits") throw new Error("expected editable preview");
  const saved = output.batches.reduce((model, batch) => commit(model, batch), EMPTY);

  // HO-1 has 0 mm error; HO-2 has dx=-4, dy=-3 -> radial 5 mm.
  const pass = await review(saved, "site-cad", ARCH, {
    heldOut: [{ benchmarkId: "HO-1", source: { x: 500, y: 500 } }],
    heldOutTolerance: units.mm(2),
  });
  expect(pass.status).toBe("aligned");
  expect(pass.heldOut).toMatchObject({ status: "passed", count: 1, rmsRadialMm: 0, maxRadialMm: 0 });

  const fail = await review(saved, "site-cad", ARCH, {
    heldOut: [
      { benchmarkId: "HO-1", source: { x: 500, y: 500 } },
      { benchmarkId: "HO-2", source: { x: 1000, y: 1000 } },
    ],
    heldOutTolerance: units.mm(3),
  });
  expect(fail.status).toBe("mismatch");
  expect(fail.heldOut).toMatchObject({ status: "failed", withinToleranceCount: 1, outsideToleranceCount: 1, maxRadialMm: 5 });
  expect(fail.heldOut?.rmsRadialMm).toBeCloseTo(Math.sqrt(12.5), 9);

  // Overlapping heldOut & controls is refused.
  await expect(review(saved, "site-cad", ARCH, {
    heldOut: [{ benchmarkId: "CP-1", source: { x: 500, y: 500 } }],
  })).rejects.toThrow(/already listed in controls/);

  // Unknown option key fails immediately.
  await expect(review(saved, "site-cad", ARCH, { heldout: [] } as never)).rejects.toThrow(/heldout/);
});
