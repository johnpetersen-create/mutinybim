// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { compareBenchmarksWithTerrain, DEFAULT_SETTINGS, type BenchmarkTerrainSpec, type ModelState } from "@permitzip/bim-kernel";
import { withModelStatePacks } from "@permitzip/bim-kernel/packs";
import { bindModelPacks } from "@permitzip/bim-pack";
import { CIVIL_SET, commit } from "./fixtures/synthetic-site";

const M = 1000;
const mark = (id: string, e: number | null, n: number | null, z: number) => ({ id, name: id, elevationMm: z * M, ...(e === null || n === null ? {} : { eastingMm: e * M, northingMm: n * M }) });
const CRS = { crsCode: "LOCAL:SYNTHETIC", horizontalDatum: "NAD83", verticalDatum: "NAVD88", linearUnit: "m" };
/** Ground that rises 0.1 m for each metre east, 0 at the project's own zero. */
const ground = (id: string, up = 0) => ({
  type: "civil.build_grading_surface", id, name: id, role: "existing", linearUnit: "m", levelId: "lvl", featureLineIds: [],
  spotPoints: [[-100, -100], [100, -100], [100, 100], [-100, 100]].map(([x, y]) => ({ xMm: x! * M, yMm: y! * M, elevationMm: (x! * 0.1 + up) * M })),
});
function model(id: string, crs: object, ...steps: readonly object[]): ModelState {
  bindModelPacks(id, CIVIL_SET);
  let m: ModelState = { modelId: id, revision: 0 as ModelState["revision"], elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  for (const step of [{ type: "create_level", levelId: "lvl", name: "Site", elevationMm: 0 }, ground("dem"), { type: "set_site_crs", crs: { ...CRS, ...crs } }, ...steps]) m = commit(m, step);
  return m;
}
/** Project zero at E 1000, N 2000, 34.20 m. */
const tie = (trueNorthDeg = 0) => [
  { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 1000 * M, northSouth: 2000 * M, elevation: 34.2 * M } },
  ...(trueNorthDeg ? [{ type: "set_true_north", angleDeg: trueNorthDeg }] : []),
];
const check = (m: ModelState, spec: Partial<BenchmarkTerrainSpec> = {}) => withModelStatePacks(m, () => compareBenchmarksWithTerrain(m, { surfaceId: "dem", terrainDatum: "NAVD88", toleranceMm: 500, ...spec }));

it("reports a benchmark at 30.00 m under terrain at 34.20 m as 4.20 m apart", () => {
  const m = model("bt-1", { benchmarks: [mark("BM-1", 1000, 2000, 30), mark("BM-2", 1010, 2000, 35)] }, ...tie());
  const got = check(m);
  expect(got.rows).toEqual([
    { benchmarkId: "BM-1", name: "BM-1", status: "differs", benchmarkMm: 30_000, terrainMm: 34_200, differenceMm: 4200, reason: null },
    // 10 m east the ground is 1 m higher.
    { benchmarkId: "BM-2", name: "BM-2", status: "agrees", benchmarkMm: 35_000, terrainMm: 35_200, differenceMm: 200, reason: null },
  ]);
  expect(got.counts).toEqual({ agrees: 1, differs: 1, not_comparable: 0 });
  expect(got.note).toContain("trees and roofs");
});

it("compares nothing across two height datums, even when the numbers match", () => {
  const got = check(model("bt-2", { benchmarks: [mark("BM-1", 1000, 2000, 34.2)] }, ...tie()), { terrainDatum: "EGM2008" });
  expect(got.rows).toMatchObject([{ status: "not_comparable", terrainMm: null, differenceMm: null, reason: "The terrain is in EGM2008 and the benchmarks are in NAVD88. Heights in different datums aren't compared." }]);
  expect(check(model("bt-3", { verticalDatum: null, benchmarks: [mark("BM-1", 1000, 2000, 34.2)] }, ...tie())).rows[0]).toMatchObject({ status: "not_comparable", reason: expect.stringContaining("no saved height datum") });
});

it("finds the benchmark on the ground through true north and the grid scale factor", () => {
  const m = model("bt-4", { gridScaleFactor: 0.5, benchmarks: [mark("east", 1005, 2000, 0), mark("north", 1000, 2005, 0)] }, ...tie(90));
  const [east, north] = check(m).rows.map((r) => r.terrainMm);
  // Half scale: 5 m on the grid is 10 m on the ground. Turned a quarter, only one of the two is along the slope.
  expect([east, north].map((z) => Math.abs((z ?? 0) - 34_200)).map((d) => Math.round(d)).sort()).toEqual([0, 1000]);
  expect(Math.round(Math.abs((north ?? 0) - 34_200))).toBe(1000);
});

it("reads only the surface asked for", () => {
  const m = model("bt-5", { benchmarks: [mark("BM-1", 1000, 2000, 34.2)] }, ...tie(), ground("roof", 9));
  expect(check(m).rows[0]).toMatchObject({ status: "agrees", terrainMm: 34_200 });
  expect(check(m, { surfaceId: "roof" }).rows[0]).toMatchObject({ status: "differs", terrainMm: 43_200 });
  expect(() => check(m, { surfaceId: "gone" })).toThrow("There is no surface gone in the model.");
});

it("says so when it's pointed at something that isn't terrain", () => {
  const m = model("bt-8", { benchmarks: [mark("BM-1", 1000, 2000, 30)] }, ...tie());
  expect(() => check(m, { surfaceId: "lvl" })).toThrow("lvl isn't a terrain surface (its kind is level). Give the id of the terrain to read.");
  const opening: ModelState = { ...m, elements: { ...m.elements, op: Object.assign({}, m.elements["lvl"], { id: "op", kind: "opening" }) } };
  expect(() => check(opening, { surfaceId: "op" })).toThrow("op isn't a terrain surface (its kind is opening). Give the id of the terrain to read.");
});

it("says a deleted surface isn't in the model, whether its record is gone or only marked deleted", () => {
  const m = model("bt-12", { benchmarks: [mark("BM-1", 1000, 2000, 34.2)] }, ...tie(), ground("roof", 9));
  const removed = commit(m, { type: "delete_elements", ids: ["dem"], policy: "cascade" });
  const marked: ModelState = { ...m, elements: { ...m.elements, dem: Object.assign({}, m.elements["dem"], { deleted: true }) } };
  for (const after of [removed, marked]) {
    expect(() => check(after)).toThrow("There is no surface dem in the model.");
    expect(check(after, { surfaceId: "roof" }).rows[0]).toMatchObject({ status: "differs", terrainMm: 43_200 });
  }
  expect(check(m).rows[0]).toMatchObject({ status: "agrees", terrainMm: 34_200 });
});

it("says where each height datum came from and what ties the terrain to it", () => {
  const tied = check(model("bt-9", { benchmarks: [mark("BM-1", 1000, 2000, 30)] }, ...tie()));
  expect(tied.projectZeroMm).toBe(34_200);
  expect(tied.basis).toBe("The site's saved height datum is NAVD88. The terrain's, NAVD88, was stated for this check: a surface doesn't store one. Terrain heights are read from project zero, which the site puts at 34.200 m.");
  // An untied site reads 0 too, so a zero has to say it proves nothing.
  const zero = check(model("bt-10", { benchmarks: [mark("BM-1", 0, 0, 0)] }));
  expect(zero.projectZeroMm).toBe(0);
  expect(zero.basis).toContain("which the site puts at 0.000 m. A site nobody tied to NAVD88 reads the same, so check that it was.");
  const none = check(model("bt-11", { verticalDatum: null, benchmarks: [mark("BM-1", 0, 0, 0)] }), { terrainDatum: "EGM2008" });
  expect(none.basis).toMatch(/^The site has no saved height datum\. The terrain's, EGM2008, was stated/);
});

it.each([[0.3, "0.000", true], [-0.3, "0.000", true], [0.6, "0.001", false], [-0.6, "-0.001", false]])("cautions about project zero at %d mm by the figure it prints", (elevation, printed, cautions) => {
  const got = check(model(`bt-zero-${elevation}`, { benchmarks: [mark("BM-1", 0, 0, 0)] }, { type: "set_project_origin", mode: "relocate_project", shared: { eastWest: 0, northSouth: 0, elevation } }));
  expect(got.projectZeroMm).toBe(elevation);
  expect(got.basis).toContain(`which the site puts at ${printed} m.`);
  expect(got.basis.includes("A site nobody tied to NAVD88 reads the same, so check that it was.")).toBe(cautions);
});

it("says why a benchmark has nothing to compare: no position, or off the terrain", () => {
  const got = check(model("bt-6", { benchmarks: [mark("BM-1", null, null, 30), mark("BM-2", 5000, 2000, 30)] }, ...tie()));
  expect(got.rows.map((r) => [r.status, r.reason])).toEqual([["not_comparable", "BM-1 has no saved easting and northing."], ["not_comparable", "BM-2 is outside the terrain."]]);
});

it("doesn't compare while the site has an elevation but project zero isn't tied to the datum", () => {
  const at = { type: "set_site_location", location: { latitudeDeg: 40, longitudeDeg: -75, elevationMm: 34_200 } };
  const m = model("bt-7", { benchmarks: [mark("BM-1", 0, 0, 34.2)] }, at);
  expect(check(m).rows[0]).toMatchObject({ status: "not_comparable", reason: expect.stringContaining("project zero isn't tied to NAVD88") });
});
