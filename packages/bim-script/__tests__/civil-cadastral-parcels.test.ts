/** @jest-environment node */
// civil.reviewCadastralParcels: every parcel in one file, each read or turned away, kept as zones only when all were read.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, commandSchema, contentDigestOfSync, DEFAULT_SETTINGS, executeCommand, planCommit, withUpgradePolicy, ZONE_BOUNDS_FEATURE, type Changeset, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, runScript, sliceModel, units } from "../src";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const BASE_E = 1_500_000;
const BASE_N = 2_000_000;
const lot = (west: number) => `((${BASE_E + west} ${BASE_N}, ${BASE_E + west + 50} ${BASE_N}, ${BASE_E + west + 50} ${BASE_N + 60}, ${BASE_E + west} ${BASE_N + 60}, ${BASE_E + west} ${BASE_N}))`;
const LOTS = `MULTIPOLYGON (${lot(0)}, ${lot(50)}, ${lot(100)})`;
/** The third lot has a hole: a parcel turned away. */
const WITH_HOLE = `MULTIPOLYGON (${lot(0)}, (${lot(100).slice(1, -1)}, (${BASE_E + 110} ${BASE_N + 10}, ${BASE_E + 110} ${BASE_N + 20}, ${BASE_E + 120} ${BASE_N + 20}, ${BASE_E + 110} ${BASE_N + 10})))`;

function build(extra: readonly Command[] = []): ModelState {
  installFirstPartyAddOns();
  const commands: Command[] = [
    { type: "create_level", levelId: "site-level", name: "Site", elevationMm: 0 },
    { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: BASE_E * FTUS, northSouth: BASE_N * FTUS, elevation: 0 } },
    { type: "set_site_crs", crs: { crsCode: "EPSG:2283", horizontalDatum: "NAD83", linearUnit: "ftUS" } },
    ...extra,
  ];
  return commands.reduce<ModelState>((current, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(current, command));
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: asRevision(current.revision + 1) };
  }, { modelId: "cadastral-lots", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

async function run(spec: Partial<Parameters<typeof civil.reviewCadastralParcels>[1]>, model = build()) {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    async run(ctx) {
      ctx.report("Lots", await civil.reviewCadastralParcels(ctx, { text: LOTS, fileName: "SYN-LOTS.wkt", crsCode: "EPSG:2283", ...spec }));
    },
  });
  const features = [...Object.values(PROTOCOL_FEATURES), ZONE_BOUNDS_FEATURE];
  return runScript(script, { slice: { ...sliceModel(model, script.manifest.reads), features }, values: {}, scriptHash: "sha256:cadastral-lots" });
}

type Review = Awaited<ReturnType<typeof civil.reviewCadastralParcels>>;
const zonesOf = (result: Awaited<ReturnType<typeof run>>) =>
  result.kind === "edits" ? result.batches.flatMap((b) => b.commands).filter((c) => c.type === "create_zone") : [];

it("reports each lot without writing anything", async () => {
  const result = await run({});
  if (result.kind !== "edits") throw new Error("expected an edit preview");
  expect(result.steps).toBe(0);
  const review = result.report?.[0]?.value as Review;
  expect(review).toMatchObject({ fileName: "SYN-LOTS.wkt", features: 3, read: 3, refused: 0 });
  expect(review.parcels.map((p) => p.proposedZone)).toEqual([null, null, null]);
  expect(review.totalAreaM2).toBeCloseTo(9000 * (FTUS / 1000) ** 2, 2);
  expect(review.note).toMatch(/Nothing was added to the model/);
});

it("with keepOnLevel proposes one civil.parcel zone per lot, saved only when the run is applied", async () => {
  const result = await run({ keepOnLevel: "Site" });
  const zones = zonesOf(result);
  expect(zones).toHaveLength(3);
  expect(zones.map((z) => z.type === "create_zone" && z.name)).toEqual(["Parcel 1 (from SYN-LOTS.wkt)", "Parcel 2 (from SYN-LOTS.wkt)", "Parcel 3 (from SYN-LOTS.wkt)"]);
  expect(zones.every((z) => z.type === "create_zone" && z.purpose === "civil.parcel" && z.outline?.levelId === "site-level")).toBe(true);
  expect(new Set(zones.map((z) => z.type === "create_zone" && z.zoneId)).size).toBe(3);
  expect(((result.kind === "edits" && result.report?.[0]?.value) as Review).note).toMatch(/Proposed as 3 civil.parcel zones/);
});

it("keeps each proposed zone's name within 80 characters, with the full label kept in the review", async () => {
  const ring = [[BASE_E, BASE_N], [BASE_E + 50, BASE_N], [BASE_E + 50, BASE_N + 60], [BASE_E, BASE_N + 60], [BASE_E, BASE_N]];
  const label = `Lot ${"A".repeat(116)}`;
  const text = JSON.stringify({
    type: "FeatureCollection", crs: { type: "name", properties: { name: "EPSG:2283" } },
    features: [{ type: "Feature", properties: { name: label }, geometry: { type: "Polygon", coordinates: [ring] } }],
  });
  const result = await run({ text, fileName: "lots.geojson", keepOnLevel: "Site" });
  const zones = zonesOf(result);
  expect(zones).toHaveLength(1);
  const name = zones[0]?.type === "create_zone" ? zones[0].name : "";
  expect(name.length).toBeLessThanOrEqual(80);
  expect(name).toMatch(/^Lot A+… \(from lots\.geojson\)$/);
  expect(((result.kind === "edits" && result.report?.[0]?.value) as Review).parcels[0]?.label).toBe(label);
});

it("names the lot turned away and proposes nothing, so a consolidation is never kept half drawn", async () => {
  const result = await run({ text: WITH_HOLE, keepOnLevel: "Site" });
  expect(zonesOf(result)).toHaveLength(0);
  const review = (result.kind === "edits" && result.report?.[0]?.value) as Review;
  expect(review.parcels.map((p) => p.status)).toEqual(["read", "refused"]);
  expect(review.parcels[1]?.reason).toMatch(/holes/);
  expect(review.note).toMatch(/1 of 2 parcels were turned away.*Nothing was proposed/);
});

it("checks an optional digest, and passes file refusals and unknown options on as script errors", async () => {
  const sha384 = contentDigestOfSync(new TextEncoder().encode(LOTS), "sha384");
  const ok = await run({ digest: sha384 });
  expect(ok.kind === "edits" && (ok.report?.[0]?.value as Review).digest).toBe(sha384);
  await expect(run({ digest: sha384, text: `${LOTS} ` })).rejects.toThrow(/doesn't match the sha384 digest/);
  await expect(run({ crsCode: "EPSG:2284" })).rejects.toThrow(/civil.reviewCadastralParcels: The saved site's CRS is EPSG:2283, not EPSG:2284/);
  await expect(run({ text: "POINT (1 2)" })).rejects.toThrow(/MULTIPOLYGON, or one WKT POLYGON per line/);
  await expect(run({ compareZoneId: "drawn" } as never)).rejects.toThrow(/compareZoneId/);
  await expect(run({ compareZoneIds: ["a"], compareExistingParcels: true })).rejects.toThrow(/not both/);
  await expect(run({ compareExistingParcels: "yes" as never })).rejects.toThrow(/true or false/);
  await expect(run({ compareZoneIds: "a" as never })).rejects.toThrow(/list of zone IDs/);
});

it("reports overlapping parcel pairs in m² and ft² and flags them in the note without subtracting from totalAreaM2", async () => {
  const overlapping = `GEOMETRYCOLLECTION (POLYGON ${lot(0)}, POLYGON ${lot(40)})`;
  const result = await run({ text: overlapping, fileName: "overlap.wkt" });
  const review = (result.kind === "edits" && result.report?.[0]?.value) as Review;
  expect(review.features).toBe(2);
  expect(review.read).toBe(2);
  expect(review.overlaps).toHaveLength(1);
  expect(review.overlaps[0]).toMatchObject({ firstIndex: 1, firstLabel: null, secondIndex: 2, secondLabel: null });
  expect(review.overlaps[0]?.areaM2).toBeCloseTo(10 * 60 * (FTUS / 1000) ** 2, 3);
  expect(review.overlaps[0]?.areaFt2).toBeCloseTo((10 * 60 * (FTUS / 1000) ** 2) / (0.3048 ** 2), 2);
  expect(review.totalAreaM2).toBeCloseTo(2 * 50 * 60 * (FTUS / 1000) ** 2, 2);
  expect(review.note).toMatch(/Found 1 overlapping parcel pair; parcel areas and totalAreaM2 do not subtract overlaps/);
});

it("compares against existing civil.parcel zones and proposes new zones on keepOnLevel without overwriting existing zones (with undo round-trip)", async () => {
  const w = 50 * FTUS;
  const h = 60 * FTUS;
  const baseModel = build([
    {
      type: "create_zone",
      zoneId: "existing-parcel-1",
      name: "APN-001",
      purpose: "civil.parcel",
      outline: { levelId: "site-level", outline: [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }] },
    },
  ]);
  const ring1 = [[BASE_E, BASE_N], [BASE_E + 50, BASE_N], [BASE_E + 50, BASE_N + 60], [BASE_E, BASE_N + 60], [BASE_E, BASE_N]];
  const ring2 = [[BASE_E + 50, BASE_N], [BASE_E + 100, BASE_N], [BASE_E + 100, BASE_N + 60], [BASE_E + 50, BASE_N + 60], [BASE_E + 50, BASE_N]];
  const geojson = JSON.stringify({
    type: "FeatureCollection",
    crs: { type: "name", properties: { name: "EPSG:2283" } },
    features: [
      { type: "Feature", properties: { apn: "APN-001" }, geometry: { type: "Polygon", coordinates: [ring1] } },
      { type: "Feature", properties: { parcelId: "PID-002" }, geometry: { type: "Polygon", coordinates: [ring2] } },
    ],
  });

  const result = await run({ text: geojson, fileName: "lots.geojson", compareExistingParcels: true, tolerance: units.mm(15), keepOnLevel: "Site" }, baseModel);
  if (result.kind !== "edits") throw new Error("expected edits");
  const review = result.report?.[0]?.value as Review;
  expect(review.comparisons).toEqual({
    existingZones: 1, matched: 1, withinTolerance: 1, outsideTolerance: 0, unmatchedZoneIds: [],
  });
  expect(review.parcels[0]?.label).toBe("APN-001");
  expect(review.parcels[0]?.comparison).toMatchObject({ zoneId: "existing-parcel-1", matchedBy: "name", maxGapMm: 0, maxEdgeGapMm: 0, areaDeltaM2: 0, class: "within_tolerance" });
  expect(review.parcels[1]?.label).toBe("PID-002");
  expect(review.parcels[1]?.comparison).toBeUndefined();
  expect(review.note).toMatch(/existing zones are left untouched/);

  // Apply proposed commands and verify existing-parcel-1 is untouched, 2 new civil.parcel zones exist, and undo restores the original model.
  const commands = result.batches.flatMap((b) => b.commands);
  expect(commands.every((c) => c.type === "create_zone" && c.zoneId !== "existing-parcel-1")).toBe(true);
  const actor = { id: "agent:test", name: "Test", kind: "agent" as const };
  let appliedModel = baseModel;
  const changesets: Changeset[] = [];
  for (let i = 0; i < commands.length; i++) {
    const step = withUpgradePolicy(() => true, () => planCommit(appliedModel, [], {
      actor, idempotencyKey: `apply-parcel-${i}`, baseRevision: appliedModel.revision,
      command: commands[i]!,
    }));
    if (!step.ok) throw new Error(step.error.message);
    appliedModel = step.model;
    changesets.push(step.changeset);
  }
  const activeZones = Object.values(appliedModel.elements).filter((el) => el.kind === "zone" && !("deleted" in el && el.deleted));
  expect(activeZones).toHaveLength(3);
  expect(appliedModel.elements["existing-parcel-1"]).toEqual(baseModel.elements["existing-parcel-1"]);

  // Undo round-trip restores active zone count to 1 (only existing-parcel-1).
  let undoneModel = appliedModel;
  for (let i = changesets.length - 1; i >= 0; i--) {
    const step = withUpgradePolicy(() => true, () => planCommit(undoneModel, [], {
      actor, idempotencyKey: `undo-parcel-${i}`, baseRevision: undoneModel.revision,
      command: commandSchema.parse({ type: "undo", revision: changesets[i]!.revision }),
    }, undefined, changesets));
    if (!step.ok) throw new Error(step.error.message);
    undoneModel = step.model;
  }
  const afterUndoZones = Object.values(undoneModel.elements).filter((el) => el.kind === "zone" && !("deleted" in el && el.deleted));
  expect(afterUndoZones.map((z) => z.id)).toEqual(["existing-parcel-1"]);
});

it("flags mid-edge deviation on one parcel while an adjoining parcel passes tolerance in a multi-parcel FeatureCollection", async () => {
  // Parcel 1: 100 ft x 60 ft with V-notch on north edge vs existing zone with V-notch on south edge -> corner gap 0, edge gap ~7841 mm.
  // Parcel 2: adjoining 50 ft x 60 ft lot shifted 4 mm -> within 10 mm tolerance.
  const ptsFt = [[0, 0], [100, 0], [100, 60], [50, 30], [0, 60]] as const;
  const lot2Ft = [[100, 0], [150, 0], [150, 60], [100, 60]] as const;
  const bottomNotchOutline = [ptsFt[0], ptsFt[3], ptsFt[1], ptsFt[2], ptsFt[4]].map(([e, n]) => ({ x: e * FTUS, y: n * FTUS }));
  const lot2Outline = lot2Ft.map(([e, n]) => ({ x: e * FTUS + 4, y: n * FTUS }));
  const baseModel = build([
    { type: "create_zone", zoneId: "p-notch", name: "Lot Notch", purpose: "civil.parcel", outline: { levelId: "site-level", outline: bottomNotchOutline } },
    { type: "create_zone", zoneId: "p-adj", name: "Lot Adj", purpose: "civil.parcel", outline: { levelId: "site-level", outline: lot2Outline } },
  ]);
  const ring1 = [...ptsFt, ptsFt[0]].map(([e, n]) => [BASE_E + e, BASE_N + n]);
  const ring2 = [...lot2Ft, lot2Ft[0]].map(([e, n]) => [BASE_E + e, BASE_N + n]);
  const geojson = JSON.stringify({
    type: "FeatureCollection",
    crs: { type: "name", properties: { name: "EPSG:2283" } },
    features: [
      { type: "Feature", properties: { name: "Lot Notch" }, geometry: { type: "Polygon", coordinates: [ring1] } },
      { type: "Feature", properties: { name: "Lot Adj" }, geometry: { type: "Polygon", coordinates: [ring2] } },
    ],
  });
  const result = await run({ text: geojson, fileName: "mixed-gap.geojson", compareExistingParcels: true, tolerance: units.mm(10) }, baseModel);
  if (result.kind !== "edits") throw new Error("expected edits");
  const review = result.report?.[0]?.value as Review;
  const expectedMm = ((50 * FTUS) * (30 * FTUS)) / Math.hypot(50 * FTUS, 30 * FTUS);
  expect(review.comparisons).toEqual({
    existingZones: 2, matched: 2, withinTolerance: 1, outsideTolerance: 1, unmatchedZoneIds: [],
  });
  expect(review.parcels[0]?.comparison).toMatchObject({ zoneId: "p-notch", class: "outside_tolerance" });
  expect(review.parcels[0]?.comparison?.maxGapMm).toBeCloseTo(0, 1);
  expect(review.parcels[0]?.comparison?.maxEdgeGapMm).toBeCloseTo(expectedMm, 1);
  expect(review.parcels[1]?.comparison).toMatchObject({ zoneId: "p-adj", maxGapMm: 4, maxEdgeGapMm: 4, class: "within_tolerance" });
});
