/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** Which zoning limits were set, which are built-in stand-ins, and that a stand-in never reads as compliance. */
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { PackSet, runPackCalc, runPackLint } from "@permitzip/bim-pack";
import { CIVIL_PACK, CIVIL_SITE_STATISTICS_TEMPLATE, evaluateCivilSiteStatisticsForm, evaluateSiteStatistics, SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM, type SiteStatisticsOptions } from "../src";

const FT = 304.8;
const pt = (x: number, y: number) => ({ x: Math.round(x * FT), y: Math.round(y * FT) });
const SET = PackSet.create([CIVIL_PACK]);

/** A 200 x 150 ft lot with a 4,800 SF building and 20 stalls (1 van ADA), which passes every built-in value. */
function site(values: Readonly<Record<string, string | number>> | null, { width = 80, depth = 60, stalls = 20, accessible = 2 } = {}): ModelState {
  const commands: Command[] = [
    { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 },
    { type: "create_element", elementId: "slab", levelId: "L1", kind: "slab", placement: { kind: "area", outline: [pt(60, 50), pt(60 + width, 50), pt(60 + width, 50 + depth), pt(60, 50 + depth)] }, size: { thicknessMm: 150 } },
    { type: "create_zone", zoneId: "park", name: "Parking", purpose: SITE_LAYOUT_CLASS.parkingBay, outline: { levelId: "L1", outline: [pt(40, 5), pt(160, 5), pt(160, 40), pt(40, 40)] } },
    { type: "set_element_values", elementIds: ["park"], values: { [SITE_LAYOUT_PARAM.stallCount]: stalls, [SITE_LAYOUT_PARAM.adaStallCount]: accessible, [SITE_LAYOUT_PARAM.adaVanStallCount]: 1 } },
    ...(values ? [{ type: "create_zone" as const, zoneId: "lot", name: "Lot", purpose: SITE_LAYOUT_CLASS.parcel, outline: { levelId: "L1", outline: [pt(0, 0), pt(200, 0), pt(200, 150), pt(0, 150)] } }] : []),
    ...(values && Object.keys(values).length > 0 ? [{ type: "set_element_values" as const, elementIds: ["lot"], values }] : []),
  ];
  const empty: ModelState = { modelId: "zoning-limits", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  return withUpgradePolicy(() => true, () => commands.reduce((model, command) => {
    const done = executeCommand(model, command);
    if (!done.ok) throw new Error(`${command.type}: ${done.error.message}`);
    return done.model;
  }, empty));
}

const ALL = {
  [SITE_LAYOUT_PARAM.maxFar]: 0.4,
  [SITE_LAYOUT_PARAM.maxImperviousPct]: 70,
  [SITE_LAYOUT_PARAM.minOpenSpacePct]: 25,
  [SITE_LAYOUT_PARAM.parkingRatioPer1000Sf]: 2,
  [SITE_LAYOUT_PARAM.requiredLoadingSpaces]: 0,
};
const sources = (model: ModelState, options: SiteStatisticsOptions = {}) => evaluateSiteStatistics(model, options).limits.map((l) => [l.key, l.value, l.source]);

function calc(model: ModelState, inputs: Readonly<Record<string, unknown>> = {}) {
  const done = runPackCalc(SET, { calc: "civil.site_statistics", inputs, model });
  if (!done.ok) throw new Error("the calculation did not run");
  const { values, issues } = done.run;
  return { status: values.find((v) => v.key === "status")?.value, unset: issues.filter((i) => i.message.startsWith("Zoning limits not set")), other: issues.filter((i) => i.severity !== "info" && !i.message.startsWith("Zoning limits not set")).map((i) => i.message) };
}
const formRows = (model: ModelState) => evaluateCivilSiteStatisticsForm(model, { kind: "civil_site_statistics", template: CIVIL_SITE_STATISTICS_TEMPLATE });

it("says every limit is built-in when the parcel names none, and keeps the figures it always used", () => {
  const model = site({});
  expect(sources(model)).toEqual([
    ["maxFar", 0.5, "built_in"], ["maxImperviousPct", 75, "built_in"], ["minOpenSpacePct", 20, "built_in"],
    ["parkingRatioPer1000Sf", 3, "built_in"], ["requiredLoadingSpaces", 0, "built_in"],
  ]);
  const stats = evaluateSiteStatistics(model);
  expect(stats).toMatchObject({ maxFar: 0.5, passFar: true, allLimitsSet: false, overallPass: false, imperviousBreakdown: { maxImperviousPct: 75 }, openSpace: { minOpenSpacePct: 20 }, parking: { ratioPer1000Sf: 3, requiredTotal: 15, requiredLoading: 0 } });
  const run = calc(model);
  // It passes every stand-in, and still isn't reported as a pass.
  expect(run.status).toBe("CHECK");
  expect(run.unset).toHaveLength(1);
  expect(run.unset[0]).toMatchObject({ severity: "warning" });
  for (const words of ["maximum FAR 0.5", "maximum impervious coverage 75%", "minimum open space 20%", "parking ratio 3 stalls per 1,000 SF", "required loading spaces 0", "don't show compliance"]) expect(run.unset[0]!.message).toContain(words);
});

it("does the same with no parcel at all", () => {
  const model = site(null);
  expect(sources(model).every(([, , source]) => source === "built_in")).toBe(true);
  expect(calc(model)).toMatchObject({ status: "CHECK", unset: [expect.anything()] });
});

it("warns only about the limits the parcel leaves out", () => {
  const model = site({ [SITE_LAYOUT_PARAM.maxFar]: 0.4, [SITE_LAYOUT_PARAM.minOpenSpacePct]: 25 });
  expect(sources(model).map(([key, , source]) => [key, source])).toEqual([
    ["maxFar", "parcel"], ["maxImperviousPct", "built_in"], ["minOpenSpacePct", "parcel"], ["parkingRatioPer1000Sf", "built_in"], ["requiredLoadingSpaces", "built_in"],
  ]);
  const { status, unset } = calc(model);
  expect(status).toBe("CHECK");
  expect(unset[0]!.message).not.toMatch(/FAR|open space/);
});

it("passes without a warning once every limit is set, a zero included", () => {
  const model = site(ALL);
  expect(evaluateSiteStatistics(model).allLimitsSet).toBe(true);
  expect(calc(model)).toEqual({ status: "PASS", unset: [], other: [] });
});

it("counts a set value equal to the built-in one as set", () => {
  const model = site({ [SITE_LAYOUT_PARAM.maxFar]: 0.5 });
  expect(sources(model)[0]).toEqual(["maxFar", 0.5, "parcel"]);
  expect(sources(site({}), { maxFar: 0.5 })[0]).toEqual(["maxFar", 0.5, "option"]);
});

it("takes an option over the parcel, and the parcel over the built-in value", () => {
  expect(sources(site({ ...ALL }), { maxFar: 0.1, requiredLoadingSpaces: 2 })).toEqual([
    ["maxFar", 0.1, "option"], ["maxImperviousPct", 70, "parcel"], ["minOpenSpacePct", 25, "parcel"], ["parkingRatioPer1000Sf", 2, "parcel"], ["requiredLoadingSpaces", 2, "option"],
  ]);
  const all = { maxFar: 0.5, maxImperviousPct: 75, minOpenSpacePct: 20, parkingRatioPer1000Sf: 3, requiredLoadingSpaces: 0 };
  expect(calc(site({}), all)).toEqual({ status: "PASS", unset: [], other: [] });
});

it("never passes a site whose parcel has no area, whatever limits are given", () => {
  // Limits a site measured as all zeros meets.
  const met = { maxFar: 0.5, maxImperviousPct: 75, minOpenSpacePct: 0, parkingRatioPer1000Sf: 3, requiredLoadingSpaces: 0 };
  const flat = (): ModelState => {
    const model = site(ALL);
    const lot = model.elements.lot;
    if (lot?.kind !== "zone" || lot.bounds?.kind !== "outline") throw new Error("no lot");
    return { ...model, elements: { ...model.elements, lot: { ...lot, bounds: { ...lot.bounds, outline: [pt(0, 0), pt(200, 0), pt(100, 0)] } } } };
  };
  for (const [model, why] of [[site(null), "No civil.parcel zone"], [flat(), "\"Lot\" has no area"]] as const) {
    const stats = evaluateSiteStatistics(model, met);
    expect(stats).toMatchObject({ parcelMeasured: false, allLimitsSet: true, overallPass: false });
    const run = calc(model, met);
    expect(run.status).toBe("CHECK");
    expect(run.other).toEqual([expect.stringContaining(why)]);
    // The sheet's schedule: no result for a share of a parcel it can't measure.
    const printed = JSON.stringify(formRows(model));
    expect(printed.match(/NO PARCEL AREA/g)).toHaveLength(3);
  }
  expect(JSON.stringify(formRows(site(ALL)))).not.toContain("NO PARCEL AREA");
});

it("says whether a failure is against a limit set for the site or a built-in one", () => {
  const tight = { [SITE_LAYOUT_PARAM.maxFar]: 0.01 };
  const { other } = calc(site(tight), { parkingRatioPer1000Sf: 100 });
  expect(other).toEqual([expect.stringMatching(/^Provided FAR .* exceeds maximum 0\.01\.$/), expect.stringMatching(/^Provided parking .* required \(480\)\.$/)]);
  // The same site with nothing set, and no stalls: 15 are asked for by the built-in ratio.
  const bare = site({});
  const { park: _gone, ...elements } = bare.elements;
  expect(calc({ ...bare, elements }).other).toContain("Provided parking (0) is less than required (15). That limit is a built-in value, not one set for this site.");
});

it("does not substitute the first parcel for a missing or unrelated parcel ID", () => {
  const model = site(ALL);
  expect(calc(model).status).toBe("PASS");
  const second = withUpgradePolicy(() => true, () => executeCommand(model, {
    type: "create_zone", zoneId: "second", name: "Second lot", purpose: SITE_LAYOUT_CLASS.parcel,
    outline: { levelId: "L1", outline: [pt(210, 0), pt(410, 0), pt(410, 150), pt(210, 150)] },
  }));
  if (!second.ok) throw new Error(second.error.message);
  expect(evaluateSiteStatistics(second.model, { parcelId: "second" })).toMatchObject({ parcelId: "second", parcelMeasured: true, allLimitsSet: false });
  expect(calc(second.model, { parcelId: "second" }).status).toBe("CHECK");
  const all = { maxFar: 0.5, maxImperviousPct: 75, minOpenSpacePct: 20, parkingRatioPer1000Sf: 3, requiredLoadingSpaces: 0 };
  expect(calc(second.model, { parcelId: "second", ...all })).toMatchObject({ status: "CHECK", unset: [], other: [expect.stringContaining("model totals")] });
  const { lot: _lot, ...elements } = second.model.elements;
  const offsite = { ...second.model, elements };
  const rows = formRows(offsite).grid.rows;
  expect(rows.find(([label]) => label?.startsWith("Floor Area Ratio"))?.[3]).toBe("CHECK SCOPE");
  expect(rows.find(([label]) => label?.startsWith("Accessible /"))?.[3]).toBe("CHECK SCOPE");
  for (const parcelId of ["missing", "park"]) {
    const result = evaluateSiteStatistics(model, { parcelId });
    expect(result).toMatchObject({ parcelId: null, parcelMeasured: false, overallPass: false });
    expect(calc(model, { parcelId })).toMatchObject({ status: "CHECK", other: [expect.stringContaining("requested parcel")] });
  }
});

it("keeps the model-wide parking deficit out of an unrelated parcel's lint", () => {
  const model = site({ ...ALL, [SITE_LAYOUT_PARAM.parkingRatioPer1000Sf]: 20 }, { stalls: 26, accessible: 1 });
  const lot = model.elements.lot;
  if (lot?.kind !== "zone" || lot.bounds?.kind !== "outline") throw new Error("no lot");
  const away = { ...model, elements: { ...model.elements, lot: { ...lot, bounds: { ...lot.bounds, outline: [pt(210, 0), pt(410, 0), pt(410, 150), pt(210, 150)] } } } };
  const warning = (m: ModelState) => runPackLint(m, SET).find((f) => f.rule === "civil.parking_ada_compliance");
  expect(warning(model)?.message).toContain("ADA 1/2");
  expect(warning(away)).toBeUndefined();
  expect(calc(away)).toMatchObject({ status: "CHECK", other: [expect.stringContaining("model totals")] });
});

it("explains a shortfall in stated loading spaces", () => {
  expect(calc(site(ALL), { requiredLoadingSpaces: 1 })).toMatchObject({ status: "CHECK", other: [expect.stringContaining("loading spaces (0)")] });
});

it("keeps a built-in parking estimate out of the ADA stall count", () => {
  // 10,000 SF x 3/1,000 estimates 30 stalls. Table 208.2 calls for one accessible space for the 20 provided.
  const lot = { width: 100, depth: 100, accessible: 1 };
  const model = site({}, lot);
  expect(evaluateSiteStatistics(model).parking).toMatchObject({ providedTotal: 20, requiredTotal: 30, passParking: false, requiredAda: 1, requiredAdaVan: 1, passAda: true });
  expect(calc(model)).toMatchObject({ status: "CHECK", other: [expect.stringContaining("built-in")] });
  const adaRow = (m: ModelState) => formRows(m).grid.rows.find(([label]) => label?.startsWith("Accessible /"));
  expect(adaRow(model)?.slice(2)).toEqual([">= 1 ADA (1 Van)", "PASS"]);
  const lint = (m: ModelState) => runPackLint(m, SET).find((f) => f.rule === "civil.parking_ada_compliance");
  expect(lint(model)).toBeUndefined();

  // Crossing 25 actual stalls still raises the requirement, even without a zoning ratio.
  const short = site({}, { ...lot, stalls: 26 });
  expect(adaRow(short)?.slice(2)).toEqual([">= 2 ADA (1 Van)", "FAIL"]);
  expect(lint(short)?.message).toContain("ADA 1/2");
  // An explicit ratio, even the same number, still applies to the planned supply.
  expect(evaluateSiteStatistics(model, { parkingRatioPer1000Sf: 3 }).parking).toMatchObject({ requiredAda: 1, passAda: true, adaAtParkingTarget: { ada: 2, van: 1 } });
  expect(adaRow(site({ [SITE_LAYOUT_PARAM.parkingRatioPer1000Sf]: 3 }, lot))?.slice(2)).toEqual([">= 1 ADA (1 Van)", "PASS"]);
});

it("prints no PASS or FAIL against a limit nobody set, on the sheet form", () => {
  const text = (model: ModelState) => JSON.stringify(formRows(model));
  const bare = text(site({}));
  expect(evaluateSiteStatistics(site({}))).toMatchObject({ zoningDistrict: "", parcelNumber: "", deedRef: "" });
  expect(bare).not.toMatch(/C-2|LOT-1|Commercial/);
  expect(bare.match(/LIMIT NOT SET/g)).toHaveLength(4);
  expect(bare).toContain("<= 0.50 (built-in)");
  const complete = text(site(ALL));
  expect(complete).not.toMatch(/LIMIT NOT SET|built-in/);
  expect(complete).toContain("PASS");
});
