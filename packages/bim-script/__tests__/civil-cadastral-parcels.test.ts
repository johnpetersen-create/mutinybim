/** @jest-environment node */
// civil.reviewCadastralParcels: every parcel in one file, each read or turned away, kept as zones only when all were read.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, contentDigestOfSync, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, ZONE_BOUNDS_FEATURE, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, runScript, sliceModel } from "../src";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const BASE_E = 1_500_000;
const BASE_N = 2_000_000;
const lot = (west: number) => `((${BASE_E + west} ${BASE_N}, ${BASE_E + west + 50} ${BASE_N}, ${BASE_E + west + 50} ${BASE_N + 60}, ${BASE_E + west} ${BASE_N + 60}, ${BASE_E + west} ${BASE_N}))`;
const LOTS = `MULTIPOLYGON (${lot(0)}, ${lot(50)}, ${lot(100)})`;
/** The third lot has a hole: a parcel turned away. */
const WITH_HOLE = `MULTIPOLYGON (${lot(0)}, (${lot(100).slice(1, -1)}, (${BASE_E + 110} ${BASE_N + 10}, ${BASE_E + 110} ${BASE_N + 20}, ${BASE_E + 120} ${BASE_N + 20}, ${BASE_E + 110} ${BASE_N + 10})))`;

function build(): ModelState {
  installFirstPartyAddOns();
  const commands: Command[] = [
    { type: "create_level", levelId: "site-level", name: "Site", elevationMm: 0 },
    { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: BASE_E * FTUS, northSouth: BASE_N * FTUS, elevation: 0 } },
    { type: "set_site_crs", crs: { crsCode: "EPSG:2283", horizontalDatum: "NAD83", linearUnit: "ftUS" } },
  ];
  return commands.reduce<ModelState>((current, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(current, command));
    if (!result.ok) throw new Error(result.error.message);
    return { ...result.model, revision: asRevision(current.revision + 1) };
  }, { modelId: "cadastral-lots", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

async function run(spec: Partial<Parameters<typeof civil.reviewCadastralParcels>[1]>) {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    async run(ctx) {
      ctx.report("Lots", await civil.reviewCadastralParcels(ctx, { text: LOTS, fileName: "SYN-LOTS.wkt", crsCode: "EPSG:2283", ...spec }));
    },
  });
  const features = [...Object.values(PROTOCOL_FEATURES), ZONE_BOUNDS_FEATURE];
  return runScript(script, { slice: { ...sliceModel(build(), script.manifest.reads), features }, values: {}, scriptHash: "sha256:cadastral-lots" });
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
});
