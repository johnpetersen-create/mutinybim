/** @jest-environment node */
// civil.reviewCadastralParcel: one parcel file placed through the saved site frame, proposed as a zone only as a normal edit.
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { asRevision, contentDigestOfSync, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, ZONE_BOUNDS_FEATURE, type Command, type ModelState } from "@permitzip/bim-kernel";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { civil, defineScript, runScript, sliceModel, units } from "../src";

/** US survey feet in millimetres. */
const FTUS = 1_200_000 / 3937;
const BASE_E = 1_500_000;
const BASE_N = 2_000_000;
/** A 100 ft by 60 ft parcel in the site CRS, and its corners in the model (true north 0, scale 1). */
const RING = [[BASE_E + 10, BASE_N + 20], [BASE_E + 110, BASE_N + 20], [BASE_E + 110, BASE_N + 80], [BASE_E + 10, BASE_N + 80]] as const;
const TEXT = `POLYGON ((${[...RING, RING[0]].map(([e, n]) => `${e} ${n}`).join(", ")}))`;
const CORNERS = RING.map(([e, n]) => ({ x: (e - BASE_E) * FTUS, y: (n - BASE_N) * FTUS }));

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
  }, { modelId: "cadastral-sample", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS });
}

const drawn: Command = { type: "create_zone", zoneId: "drawn", name: "Drawn parcel", purpose: "civil.parcel", outline: { levelId: "site-level", outline: CORNERS.map((p) => ({ x: p.x + 4, y: p.y })) } };

async function run(model: ModelState, spec: Partial<Parameters<typeof civil.reviewCadastralParcel>[1]>) {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    async run(ctx) {
      ctx.report("Parcel", await civil.reviewCadastralParcel(ctx, { text: TEXT, fileName: "SYN-0001.wkt", crsCode: "EPSG:2283", ...spec }));
    },
  });
  const features = [...Object.values(PROTOCOL_FEATURES), ZONE_BOUNDS_FEATURE];
  return runScript(script, { slice: { ...sliceModel(model, script.manifest.reads), features }, values: {}, scriptHash: "sha256:cadastral" });
}

it("reviews the file without writing, and compares it with the parcel already drawn", async () => {
  const result = await run(build([drawn]), { compareZoneId: "drawn", tolerance: units.mm(5) });
  if (result.kind !== "edits") throw new Error("expected an edit preview");
  expect(result.steps).toBe(0);
  const review = result.report?.[0]?.value as { vertices: number; areaM2: number; perimeterM: number; comparison: unknown; proposedZone: unknown; model: { x: number; y: number }[] };
  expect(review.areaM2).toBeCloseTo(6000 * (FTUS / 1000) ** 2, 2);
  expect(review).toMatchObject({ vertices: 4, perimeterM: 97.536, comparison: { zoneId: "drawn", toleranceMm: 5, maxGapMm: 4, maxEdgeGapMm: 4, class: "within_tolerance" }, proposedZone: null });
  review.model.forEach((p, i) => expect(p.x).toBeCloseTo(CORNERS[i]!.x, 2));
});

it("with keepOnLevel proposes one civil.parcel zone, saved only when the run is applied", async () => {
  const result = await run(build(), { keepOnLevel: "Site", zoneName: "Parcel B-1 (survey)" });
  if (result.kind !== "edits") throw new Error("expected an edit preview");
  const zones = result.batches.flatMap((b) => b.commands).filter((c) => c.type === "create_zone");
  expect(zones).toHaveLength(1);
  expect(zones[0]).toMatchObject({ name: "Parcel B-1 (survey)", purpose: "civil.parcel", outline: { levelId: "site-level" } });
  expect((result.report?.[0]?.value as { note: string }).note).toMatch(/Nothing is saved until the person applies it/);
});

it("checks an optional sha384 or sha512 digest of the text and refuses a changed file", async () => {
  const sha512 = contentDigestOfSync(new TextEncoder().encode(TEXT), "sha512");
  const sha384 = contentDigestOfSync(new TextEncoder().encode(TEXT), "sha384");
  for (const digest of [sha512, sha384]) {
    const ok = await run(build(), { digest });
    expect(ok.kind === "edits" && (ok.report?.[0]?.value as { digest: string }).digest).toBe(digest);
  }
  await expect(run(build(), { digest: sha512, text: `${TEXT} ` })).rejects.toThrow(/doesn't match the sha512 digest/);
  await expect(run(build(), { digest: contentDigestOfSync(new TextEncoder().encode(TEXT), "sha256") })).rejects.toThrow(/sha384: or sha512:/);
});

it("passes the reader's refusals on as script errors, and refuses unknown options", async () => {
  await expect(run(build(), { crsCode: "EPSG:2284" })).rejects.toThrow(/civil.reviewCadastralParcel: The saved site's CRS is EPSG:2283, not EPSG:2284/);
  await expect(run(build(), { text: "POINT (1 2)" })).rejects.toThrow(/one WKT POLYGON/);
  // A misspelling can itself cause the required field to be missing.
  await expect(run(build(), { fileName: undefined, fileNmae: "parcel.wkt" } as never)).rejects.toThrow(/"fileNmae".*"fileName"/);
  await expect(run(build(), { keepOnLevle: "Site" } as never)).rejects.toThrow(/keepOnLevle/);
});

it("places the exact file that passed the digest check even if the caller changes its options while waiting", async () => {
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    async run(ctx) {
      const options = {
        text: TEXT, fileName: "original.wkt", crsCode: "EPSG:2283", keepOnLevel: "Site",
        digest: contentDigestOfSync(new TextEncoder().encode(TEXT), "sha512"),
      };
      const pending = civil.reviewCadastralParcel(ctx, options);
      options.text = TEXT.replace("1500110", "1500210");
      options.fileName = "replacement.wkt";
      const review = await pending;
      ctx.report("verified", [review.fileName, review.model[1]?.x, review.proposedZone?.name]);
    },
  });
  const features = [...Object.values(PROTOCOL_FEATURES), ZONE_BOUNDS_FEATURE];
  const out = await runScript(script, { slice: { ...sliceModel(build(), script.manifest.reads), features }, values: {}, scriptHash: "immutable" });
  expect(out).toMatchObject({ steps: 1, report: [{ value: ["original.wkt", expect.closeTo(CORNERS[1]!.x, 2), "Parcel from original.wkt"] }] });
});

it("catches mid-edge boundary divergence via maxEdgeGapMm even when every corner matches the existing zone", async () => {
  // Five shared corners in feet: survey polygon puts the V-notch on the north edge, drawn zone on the south edge.
  const ptsFt = [[0, 0], [100, 0], [100, 60], [50, 30], [0, 60]] as const;
  const topNotchWkt = `POLYGON ((${[...ptsFt, ptsFt[0]].map(([e, n]) => `${BASE_E + e} ${BASE_N + n}`).join(", ")}))`;
  const bottomNotchOutline = [ptsFt[0], ptsFt[3], ptsFt[1], ptsFt[2], ptsFt[4]].map(([e, n]) => ({ x: e * FTUS, y: n * FTUS }));
  const drawnNotch: Command = {
    type: "create_zone", zoneId: "drawn-notch", name: "Drawn notch", purpose: "civil.parcel",
    outline: { levelId: "site-level", outline: bottomNotchOutline },
  };
  const result = await run(build([drawnNotch]), { text: topNotchWkt, compareZoneId: "drawn-notch", tolerance: units.mm(10) });
  if (result.kind !== "edits") throw new Error("expected edits");
  const review = result.report?.[0]?.value as { comparison: { maxGapMm: number; maxEdgeGapMm: number; class: string } };
  const expectedMm = ((50 * FTUS) * (30 * FTUS)) / Math.hypot(50 * FTUS, 30 * FTUS);
  expect(review.comparison.maxGapMm).toBeCloseTo(0, 1);
  expect(review.comparison.maxEdgeGapMm).toBeCloseTo(expectedMm, 1);
  expect(review.comparison.class).toBe("outside_tolerance");
});
