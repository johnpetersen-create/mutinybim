// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { SITE_ID, applyScenarioOverlay, executeCommand, withAssetCare, withUpgradePolicy, type CostSourceDef, type ModelState, type PartTypeElement, type ScenarioOverlay } from "@permitzip/bim-kernel";
import { parseAnnualEnergyResults, recoveryEligibleWatts } from "../src/epjson/annual-and-scenarios";
import {
  BASELINE_OPTION_ID,
  compareDesignOptionModels,
  compareDesignOptions,
  compareScenarios,
  designOptionSheetSpec,
  readDesignOptionCarbonInput,
  readDesignOptionMaintenanceInput,
  readDesignOptionMetrics,
  readDesignOptions,
  type DesignOptionCarbonSource,
} from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});
const freshShowcase = withShowcaseFixture();

const SILL = "showcase-window-sill-type";
const TRIPLE = "test-triple-sill-type";
const UNRATED = "test-unrated-sill-type";

const tripleGlazing: ScenarioOverlay = {
  scenario: { id: "triple-glazing", label: "Triple glazing", kind: "alternative" },
  selectors: [{ where: { classId: "arch.window" }, values: { "architecture.thermal_transmittance": 1.0, "architecture.shgc": 0.25 } }],
};
const heatPump: ScenarioOverlay = {
  scenario: { id: "heat-pump-b", label: "Heat pump B", kind: "alternative" },
  overrides: [{ elementId: "rtu-1", values: { cooling_cop: 4.4, heating_cop: 3.6 } }],
};
const tripleSill: ScenarioOverlay = { scenario: { id: "triple-sill", label: "Triple sill windows", kind: "alternative" }, selectors: [{ where: { typeId: SILL }, typeId: TRIPLE }] };
const unratedSill: ScenarioOverlay = { scenario: { id: "unrated-sill", label: "Unrated sill windows", kind: "alternative" }, selectors: [{ where: { typeId: SILL }, typeId: UNRATED }] };

/** A made-up book: one rate per sill window type, nothing else. */
const book: CostSourceDef = {
  id: "test-book",
  party: { kind: "owner", id: "owner-1", label: "Owner" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () =>
    [
      [SILL, 80_000],
      [TRIPLE, 120_000],
    ].map(([typeId, minor]) => ({ typeId: String(typeId), unitRate: { minor: Number(minor), currency: "USD" }, measure: "qto.count", per: "ea", provenance: { ownedBy: { party: "owner-1" }, source: "test-book", date: "2026-12-01" } })),
};

function withTypes(model: ModelState): ModelState {
  let m = model;
  for (const [typeId, name] of [[TRIPLE, "Triple sill window"], [UNRATED, "Unrated sill window"], ["test-special", "Another unrated sill window"]]) {
    const r = withUpgradePolicy(() => true, () => executeCommand(m, { type: "create_element_type", typeId: String(typeId), name: String(name), forKinds: ["opening"], values: { "architecture.thermal_transmittance": 0.9 } }));
    if (!r.ok) throw new Error(r.error.message);
    m = r.model;
  }
  return m;
}

let showcase: ModelState;
beforeAll(() => {
  showcase = withTypes(freshShowcase("design-options"));
}, 300_000);

describe("design options: refusals a caller has to fix", () => {
  it("tells omitted options from an empty list, and refuses more than four", () => {
    expect(() => readDesignOptions(undefined)).toThrow(/options is required/);
    expect(() => readDesignOptions([])).toThrow(/options is empty/);
    expect(() => readDesignOptions("x")).toThrow(/must be a list/);
    const five = Array.from({ length: 5 }, (_, i) => ({ scenario: { id: `o${i}`, label: `O${i}`, kind: "alternative" } }));
    expect(() => readDesignOptions(five)).toThrow(/5 entries; at most 4/);
    expect(readDesignOptions(five.slice(0, 4))).toHaveLength(4);
  });

  it("names an unreadable, repeated or reserved option by its index", () => {
    expect(() => readDesignOptions([tripleGlazing, { scenario: { label: "no id" } }])).toThrow(/options\[1\] is not a ScenarioOverlay/);
    expect(() => readDesignOptions([tripleGlazing, tripleGlazing])).toThrow(/options\[1\] repeats the id "triple-glazing"/);
    expect(() => readDesignOptions([{ ...tripleGlazing, scenario: { ...tripleGlazing.scenario, id: BASELINE_OPTION_ID } }])).toThrow(/options\[0\] uses the id "baseline"/);
  });

  it("defaults omitted metrics, and refuses an empty, repeated or unknown one", () => {
    expect(readDesignOptionMetrics(undefined)).toEqual(["energy", "quantities", "cost"]);
    expect(() => readDesignOptionMetrics([])).toThrow(/metrics is empty/);
    expect(() => readDesignOptionMetrics(["energy", "energy"])).toThrow(/twice/);
    expect(() => readDesignOptionMetrics(["carbn"])).toThrow(/"carbn" is not a metric/);
  });
});

describe("design options on the Showcase", () => {
  it("the energy column is compareScenarios, value for value, and ranks lowest first", () => {
    const cmp = compareDesignOptions(showcase, { options: [tripleGlazing, heatPump] });
    const report = compareScenarios(showcase, [tripleGlazing, heatPump]);
    const rows = [cmp.baseline, ...cmp.rows];
    expect(rows.map((r) => r.option)).toEqual(["baseline", "triple-glazing", "heat-pump-b"]);
    [report.baseline, ...report.scenarios].forEach((e, i) => {
      expect(rows[i]?.energy).toEqual({
        siteEuiKbtuPerFt2Yr: e.annualEnergy.siteEuiKbtuPerFt2Yr,
        siteEuiKwhPerM2Yr: e.annualEnergy.siteEuiKwhPerM2Yr,
        annualSiteKwh: e.annualEnergy.totalSiteKwh,
        electricityKwh: e.annualEnergy.endUses.electricityTotalKwh,
        fuelKwh: e.annualEnergy.endUses.fuelTotalKwh,
        annualEnergyCostUsd: e.annualEnergy.estimatedAnnualEnergyCostUsd,
        peakCoolingW: e.peakCoolingW,
        peakHeatingW: e.peakHeatingW,
        envelopeUaWPerK: e.envelopeUaWPerK,
        conditionedAreaM2: e.conditionedAreaM2,
        source: e.annualEnergy.source,
      });
      expect(rows[i]?.changedIds).toEqual(i === 0 ? [] : report.scenarios[i - 1]?.changedElementIds);
    });
    expect(cmp.rankedBy.energy).toEqual(report.rankedByEui);
    // Values only: no quantity changes, and no blended score anywhere.
    expect(cmp.rows.map((r) => r.quantities)).toEqual([[], []]);
    expect(Object.keys(cmp.rankedBy).sort()).toEqual(["cost", "energy"]);
    // One basis: the revision read, and a sha384 per option over its canonical overlay.
    expect(cmp.basis.revision).toBe(Number(showcase.revision));
    expect(Object.keys(cmp.basis.overlayDigests)).toEqual(["triple-glazing", "heat-pump-b"]);
    for (const d of Object.values(cmp.basis.overlayDigests)) expect(d).toMatch(/^sha384:[0-9a-f]{96}$/);
  });

  it("without a price book, cost is not compared for every row, never zero", () => {
    const cmp = compareDesignOptions(showcase, { options: [tripleGlazing] });
    for (const r of [cmp.baseline, ...cmp.rows]) {
      expect(r.cost).toBeUndefined();
      expect(r.notCompared).toContainEqual({ metric: "cost", reason: expect.stringContaining("No price book was given") });
    }
    expect(cmp.rankedBy.cost).toEqual([]);
  });

  it("prices each option on its forked model; one with a line the book can't price is not compared, and says which", () => {
    const cmp = compareDesignOptions(showcase, { options: [tripleSill, unratedSill], cost: { source: book } });
    const [triple, unrated] = cmp.rows;
    expect(cmp.baseline.cost).toMatchObject({ currency: "USD", totalMinor: 2 * 80_000, deltaMinor: 0 });
    expect(triple?.cost).toMatchObject({ totalMinor: 2 * 120_000, deltaMinor: 2 * 40_000 });
    expect(triple?.changedIds).toHaveLength(2);
    // The baseline's own unpriced lines (the rest of the campus) are the same on the option, so the delta stands.
    expect(triple?.cost?.unpriced).toEqual(cmp.baseline.cost?.unpriced);
    expect(unrated?.cost).toBeUndefined();
    // A book priced by type has no "no rate" line for a type it doesn't know: the windows would drop out of the total silently.
    expect(unrated?.notCompared).toEqual([{ metric: "cost", reason: "The option moves elements in or out of what the price book prices (qto.count: 2 element(s) priced on the baseline, 0 on this option). Give the book a rate for the option's types." }]);
    expect(cmp.rankedBy.cost).toEqual(["baseline", "triple-sill"]);
  });

  it("compares identical contributor scope, not just equal numbers of priced windows", () => {
    const [a, b] = applyScenarioOverlay(showcase, tripleSill).changedIds;
    if (!a || !b) throw new Error("Expected two sample windows.");
    const base = applyScenarioOverlay(showcase, { ...unratedSill, selectors: [], overrides: [{ elementId: b, typeId: UNRATED }] }).after;
    const option = (id: string, overrides: ScenarioOverlay["overrides"]): ScenarioOverlay => ({
      scenario: { id, label: id, kind: "alternative" }, overrides,
    });
    const result = compareDesignOptions(base, { options: [
      option("swap", [{ elementId: a, typeId: UNRATED }, { elementId: b, typeId: TRIPLE }]),
      option("unknown", [{ elementId: b, typeId: "test-special" }]),
      option("rated", [{ elementId: a, typeId: TRIPLE }]),
    ], metrics: ["cost"], cost: { source: book } });
    expect(result.baseline.cost?.totalMinor).toBe(80_000);
    for (const row of result.rows.slice(0, 2)) {
      expect(row.cost).toBeUndefined();
      expect(row.notCompared).toContainEqual({ metric: "cost", reason: expect.stringMatching(/price|unpriced/) });
    }
    expect(result.rows[2]?.cost?.deltaMinor).toBe(40_000);
    expect(result.rankedBy.cost).toEqual(["baseline", "rated"]);
  });

  it("does not rank an option whose monthly summary includes negative site consumption", () => {
    const energy = {
      annualReportsByScenarioId: {
        baseline: parseAnnualEnergyResults({ totalSiteKwh: 1200 }, 100),
        "heat-pump-b": parseAnnualEnergyResults({ monthlyKwh: [-100, ...Array(11).fill(100)] }, 100),
      },
    };
    const report = compareScenarios(showcase, [heatPump], energy);
    expect(report.scenarios[0]?.annualEnergyCostSavingsUsd).toBeNull();
    expect(report.rankedByAnnualCost).toEqual(["baseline"]);
    expect(compareDesignOptions(showcase, { options: [heatPump], metrics: ["energy"], energy }).rankedBy.energy).toEqual(["baseline"]);
  });

  it("cannot replace missing monthly steam with a table of electricity alone", () => {
    const months = "January February March April May June July August September October November December".split(" ");
    const meterCsv = [
      "Date/Time,Electricity:Facility [kWh](Monthly),DistrictHeatingSteam:Facility [kWh](Monthly)",
      ...months.map((month) => month === "February" ? "February,100," : month + ",100,50"),
    ].join("\n");
    const tabularCsv = "Monthly Electricity\n,Month,Electricity [kWh]\n,February,100";
    const partial = parseAnnualEnergyResults({ meterCsv, tabularCsv }, 100);
    const energy = {
      annualReportsByScenarioId: { baseline: parseAnnualEnergyResults({ totalSiteKwh: 1800 }, 100), "heat-pump-b": partial },
      scenarioCapexUsd: { "heat-pump-b": 14 },
    };
    expect(partial.totalSiteKwh).toBe(1750);
    expect(partial.incompleteYear).toBe(true);
    expect(partial.endUses.electricityTotalKwh).toBe(1200);
    const report = compareScenarios(showcase, [heatPump], energy);
    expect(report.scenarios[0]).toMatchObject({ annualEnergyCostSavingsUsd: null, simplePaybackYears: null });
    expect(report.rankedByAnnualCost).toEqual(["baseline"]);
    expect(compareDesignOptions(showcase, { options: [heatPump], metrics: ["energy"], energy }).rankedBy.energy).toEqual(["baseline"]);
    const measured = parseAnnualEnergyResults({ meterCsv: meterCsv.replace("February,100,\n", "February,100,0\n"), tabularCsv }, 100);
    expect(measured.totalSiteKwh).toBe(1750);
    expect(measured.incompleteYear).toBeUndefined();
    const site = parseAnnualEnergyResults({ meterCsv, tabularCsv, summaryJson: { monthlyKwh: [150, 150] } }, 100);
    expect(site.totalSiteKwh).toBe(1800);
    expect(site.incompleteYear).toBeUndefined();
  });

  it("does not turn a missing fuel into savings when another meter covers all twelve months", () => {
    // One kW of district water heating and half a kW of steam, reported daily.
    const days = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    const rows = days.flatMap((count, month) => Array.from({ length: count }, (_, day) =>
      `${month + 1}/${day + 1},24,${month === 1 && day === 0 ? "" : 12}`,
    ));
    const meterCsv = ["Date/Time,DistrictHeatingWater:Facility [kWh](Daily),DistrictHeatingSteam:Facility [kWh](Daily)", ...rows].join("\n");
    const partial = parseAnnualEnergyResults({ meterCsv }, 100);
    const energy = {
      annualReportsByScenarioId: { baseline: parseAnnualEnergyResults({ totalSiteKwh: 13140 }, 100), "heat-pump-b": partial },
      scenarioCapexUsd: { "heat-pump-b": 1226.4 },
    };
    const report = compareScenarios(showcase, [heatPump], energy);
    expect(report.scenarios[0]).toMatchObject({
      annualEnergy: { totalSiteKwh: 8760, incompleteYear: true },
      annualEnergyCostSavingsUsd: null, simplePaybackYears: null,
    });
    expect(report.rankedByAnnualCost).toEqual(["baseline"]);
    expect(compareDesignOptions(showcase, { options: [heatPump], metrics: ["energy"], energy }).rankedBy.energy).toEqual(["baseline"]);
    const measured = parseAnnualEnergyResults(meterCsv.replace("2/1,24,\n", "2/1,24,0\n"), 100);
    expect(measured.totalSiteKwh).toBe(13128);
    expect(measured.incompleteYear).toBeUndefined();
  });

  it("keeps a demand-only report out of both comparisons without losing its measured peak", () => {
    const baseline = parseAnnualEnergyResults({ totalSiteKwh: 1200 }, 100);
    const demand = parseAnnualEnergyResults([
      "REPORT:,Demand End Use Components Summary",
      "FOR:,Entire Facility",
      "End Uses",
      ",,Electricity [kW]",
      ",Total End Uses,12.5",
    ].join("\n"), 100);
    const energy = { annualReportsByScenarioId: { baseline, "heat-pump-b": demand }, scenarioCapexUsd: { "heat-pump-b": 336 } };
    const report = compareScenarios(showcase, [heatPump], energy);
    // A peak in kW alone cannot establish $168/year in savings or pay back $336 in two years.
    expect(report.scenarios[0]).toMatchObject({
      annualEnergy: { peakDemandKw: 12.5, source: "energyplus_csv", incompleteYear: true },
      annualEnergyCostSavingsUsd: null, simplePaybackYears: null,
    });
    expect(report.rankedByAnnualCost).toEqual(["baseline"]);
    expect(report.rankedByEui).toEqual(["baseline"]);
    const options = compareDesignOptions(showcase, { options: [heatPump], metrics: ["energy"], energy });
    expect(options.rankedBy.energy).toEqual(["baseline"]);
    expect(options.rows[0]?.energy).toBeUndefined();
  });

  it("keeps a partial year visible without ranking it or treating missing months as savings", () => {
    const baseline = parseAnnualEnergyResults({ totalSiteKwh: 1200 }, 100);
    const january = parseAnnualEnergyResults({ meterCsv: "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,100" }, 100);
    const zero = parseAnnualEnergyResults({ monthlyKwh: Array(12).fill(0) }, 100);
    const result = compareScenarios(showcase, [heatPump, tripleGlazing], {
      annualReportsByScenarioId: { baseline, "heat-pump-b": january, "triple-glazing": zero },
      scenarioCapexUsd: { "heat-pump-b": 308, "triple-glazing": 336 },
    });
    const [partial, complete] = result.scenarios;
    // Pricing only January against a full year invents $154 in savings and a two-year payback.
    expect(partial).toMatchObject({
      annualEnergy: { totalSiteKwh: 100, source: "energyplus_csv", incompleteYear: true },
      incrementalCapexUsd: 308, annualSiteKwhDelta: null, siteEuiDeltaKbtuPerFt2Yr: null,
      annualEnergyCostSavingsUsd: null, simplePaybackYears: null,
    });
    expect(result.warnings).toContainEqual(expect.stringMatching(/heat-pump-b.*complete year/i));
    expect(result.rankedByEui).toEqual(["triple-glazing", "baseline"]);
    expect(result.rankedByAnnualCost).toEqual(result.rankedByEui);
    expect(complete).toMatchObject({ annualSiteKwhDelta: -1200, annualEnergyCostSavingsUsd: 168, simplePaybackYears: 2 });
  });

  it("ranks a full year independently when the baseline covers only January", () => {
    const baseline = parseAnnualEnergyResults({ monthlyKwh: [100] }, 100);
    const complete = parseAnnualEnergyResults({ totalSiteKwh: 1200, monthlyKwh: [100] }, 100);
    const result = compareScenarios(showcase, [heatPump], {
      annualReportsByScenarioId: new Map([["baseline", baseline], ["heat-pump-b", complete]]),
    });
    expect(result.rankedByEui).toEqual(["heat-pump-b"]);
    expect(result.rankedByAnnualCost).toEqual(result.rankedByEui);
    expect(result.warnings).toContainEqual(expect.stringMatching(/baseline.*complete year/i));
    expect(result.scenarios[0]).toMatchObject({
      annualSiteKwhDelta: null, siteEuiDeltaKbtuPerFt2Yr: null, annualEnergyCostSavingsUsd: null, simplePaybackYears: null,
    });
  });

  it("identifies the option with incomplete meter data and keeps a single month out of annual rankings", () => {
    const january = parseAnnualEnergyResults({ meterCsv: "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,100" }, 100);
    expect(january.totalSiteKwh).toBe(100);
    const result = compareDesignOptions(showcase, { options: [heatPump], metrics: ["energy"],
      energy: { annualReportsByScenarioId: { "heat-pump-b": january } } });
    expect(result.rows[0]?.energy).toBeUndefined();
    expect(result.rankedBy.energy).toEqual(["baseline"]);
    expect(result.warnings).toContainEqual(expect.stringMatching(/^heat-pump-b: Incomplete facility meter data/));
    expect(result.rows[0]?.notCompared[0]?.reason).toMatch(/weather year/);
  });

  it("with no climate zone and no weather station, energy is not compared rather than run on an assumed climate", () => {
    const site = showcase.elements[SITE_ID];
    if (!site || site.kind !== "site") throw new Error("The Showcase has no site.");
    const { climate: _c, location: _l, ...bare } = site as typeof site & { climate?: unknown; location?: unknown };
    const noWeather: ModelState = { ...showcase, elements: { ...showcase.elements, [SITE_ID]: bare as typeof site } };
    const cmp = compareDesignOptions(noWeather, { options: [heatPump], metrics: ["energy", "carbon"] });
    for (const r of [cmp.baseline, ...cmp.rows]) {
      expect(r.energy).toBeUndefined();
      expect(r.notCompared.map((n) => n.metric)).toEqual(["energy", "carbon"]);
      expect(r.notCompared[0]?.reason).toMatch(/no climate zone and no weather station/);
      // Metrics not asked for are absent, not empty.
      expect(r.quantities).toBeUndefined();
    }
    expect(cmp.rankedBy).toEqual({ energy: [], carbon: [] });
  });

  it("reports ids an option names that aren't in the model, and an option that changes nothing", () => {
    const ghost: ScenarioOverlay = { scenario: { id: "ghost", label: "Ghost", kind: "alternative" }, overrides: [{ elementId: "no-such-unit", values: { cooling_cop: 9 } }] };
    const cmp = compareDesignOptions(showcase, { options: [ghost], metrics: ["quantities"] });
    expect(cmp.rows[0]?.skippedIds).toEqual(["no-such-unit"]);
    expect(cmp.rows[0]?.changedIds).toEqual([]);
    expect(cmp.warnings.join("\n")).toMatch(/"ghost" names 1 element id\(s\) that aren't in the model: no-such-unit/);
    expect(cmp.warnings.join("\n")).toMatch(/"ghost" changes nothing/);
  });

  it("carbon and maintenance say why they aren't compared when no factor source, handover care or rates are provided", () => {
    const cmp = compareDesignOptions(showcase, { options: [heatPump], metrics: ["carbon", "maintenance"] });
    expect(cmp.rows[0]?.notCompared.map((n) => n.metric)).toEqual(["carbon", "maintenance"]);
    expect(cmp.rows[0]?.notCompared[0]?.reason).toMatch(/No embodied carbon factor source/);
    expect(cmp.rows[0]?.notCompared[1]?.reason).toMatch(/No maintenance data/);
    expect(cmp.rankedBy).toEqual({ carbon: [], maintenance: [] });
  });
});

describe("design options: embodied carbon column (#2262)", () => {
  const windowCarbon: DesignOptionCarbonSource = {
    id: "test-epd-windows",
    label: "Illustrative glazing EPDs",
    module: "A1-A3",
    factors: [
      { id: "epd-sill", typeId: SILL, measure: "qto.count", per: "ea", kgCo2ePerUnit: 150, source: "Synthetic EPD A", version: "2026.1" },
      { id: "epd-triple", typeId: TRIPLE, measure: "qto.count", per: "ea", kgCo2ePerUnit: 225, source: "Synthetic EPD B", version: "2026.1" },
    ],
  };

  it("refuses malformed carbon inputs in words before reading the model", () => {
    expect(() => readDesignOptionCarbonInput({ source: { id: "x", factors: [] }, extra: 1 })).toThrow(/"extra"/);
    expect(() => readDesignOptionCarbonInput({ source: { id: "", factors: [] } })).toThrow(/source\.id/);
    expect(() => readDesignOptionCarbonInput({ source: { id: "x", factors: [{ typeId: SILL, measure: "qto.count", per: "ea", kgCo2ePerUnit: 10 }] } })).toThrow(/\.source is required/);
    expect(() => readDesignOptionCarbonInput({ source: { id: "x", factors: [{ typeId: SILL, measure: "qto.count", per: "ea", kgCo2ePerUnit: -1, source: "S" }] } })).toThrow(/zero or more/);
    expect(() => readDesignOptionCarbonInput({ source: { id: "x", factors: [{ materialId: "m1", typeId: SILL, per: "m2", kgCo2ePerUnit: 5, source: "S" }] } })).toThrow(/cannot combine materialId/);
    expect(() => readDesignOptionCarbonInput({ source: { id: "x", factors: [{ typeId: SILL, per: "ea", kgCo2ePerUnit: 5, source: "S" }] } })).toThrow(/\.measure is required/);
  });

  it("computes total kgCO2e/tCO2e, deltas, coverage, attribution and ranking; unfactored option is not compared, never zero", () => {
    const cmp = compareDesignOptions(showcase, { options: [tripleSill, unratedSill], carbon: { source: windowCarbon } });
    // Passing `carbon` automatically includes "carbon" in default metrics.
    expect(cmp.metrics).toEqual(["energy", "quantities", "cost", "carbon"]);
    expect(cmp.baseline.carbon).toMatchObject({
      sourceId: "test-epd-windows",
      module: "A1-A3",
      totalKgCo2e: 300,
      totalTCo2e: 0.3,
      deltaKgCo2e: 0,
      deltaTCo2e: 0,
      coverage: { status: "partial", factoredCount: 1 },
    });
    expect(cmp.baseline.carbon?.lines[0]).toMatchObject({ basis: "takeoff", factorSource: "Synthetic EPD A", factorId: "epd-sill", factorVersion: "2026.1", kgCo2e: 300 });
    expect(cmp.baseline.carbon?.missingCount).toBe(cmp.baseline.carbon?.coverage.unfactoredCount);

    const [triple, unrated] = cmp.rows;
    expect(triple?.carbon).toMatchObject({ totalKgCo2e: 450, totalTCo2e: 0.45, deltaKgCo2e: 150, deltaTCo2e: 0.15 });
    expect(unrated?.carbon).toBeUndefined();
    expect(unrated?.notCompared).toContainEqual({ metric: "carbon", reason: expect.stringMatching(/carbon source/) });
    expect(cmp.rankedBy.carbon).toEqual(["baseline", "triple-sill"]);
  });

  it("catches equal-count swaps between factored and unfactored windows on carbon", () => {
    const [a, b] = applyScenarioOverlay(showcase, tripleSill).changedIds;
    if (!a || !b) throw new Error("Expected two sample windows.");
    const base = applyScenarioOverlay(showcase, { ...unratedSill, selectors: [], overrides: [{ elementId: b, typeId: UNRATED }] }).after;
    const swap: ScenarioOverlay = { scenario: { id: "swap", label: "Swap", kind: "alternative" }, overrides: [{ elementId: a, typeId: UNRATED }, { elementId: b, typeId: TRIPLE }] };
    const cmp = compareDesignOptions(base, { options: [swap], metrics: ["carbon"], carbon: { source: windowCarbon } });
    expect(cmp.rows[0]?.carbon).toBeUndefined();
    expect(cmp.rows[0]?.notCompared).toContainEqual({ metric: "carbon", reason: expect.stringMatching(/factored|unfactored/) });
    expect(cmp.rankedBy.carbon).toEqual(["baseline"]);
  });

  it("factors layered wall materials by area and mass (using densityKgPerM3) and refuses missing density or unreadable layer geometry", () => {
    let m = showcase;
    const exec = (cmd: Parameters<typeof executeCommand>[1]) => {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
      if (!r.ok) throw new Error(r.error.message);
      m = r.model;
    };
    const saveCat = (entry: Record<string, unknown>) =>
      exec({ type: "save_catalog_entry", entry } as never);
    saveCat({ type: "material", id: "project.dense_a", name: "Dense Panel A", color: "#b0b8c0", densityKgPerM3: 1000 });
    saveCat({ type: "material", id: "project.dense_b", name: "Dense Panel B", color: "#c0c8d0", densityKgPerM3: 500 });
    saveCat({ type: "material", id: "project.no_density", name: "Unknown Density Panel", color: "#d0d8e0" });
    saveCat({ type: "material_layer_set", id: "project.wall_a", name: "Wall A", layers: [{ materialId: "project.dense_a", thicknessMm: 200, function: "structure" }] });
    saveCat({ type: "material_layer_set", id: "project.wall_b", name: "Wall B", layers: [{ materialId: "project.dense_b", thicknessMm: 200, function: "structure" }] });
    saveCat({ type: "material_layer_set", id: "project.wall_nodens", name: "Wall No Density", layers: [{ materialId: "project.no_density", thicknessMm: 200, function: "structure" }] });
    saveCat({ type: "material_layer_set", id: "project.wall_badthick", name: "Wall Bad Thick", layers: [{ materialId: "project.dense_b", thicknessMm: 50, function: "structure" }] });
    const level = Object.values(m.elements).find((e) => e.kind === "level");
    if (!level) throw new Error("Expected a level.");
    exec({
      type: "create_element",
      elementId: "carbon-wall-1",
      kind: "wall",
      levelId: level.id,
      placement: { kind: "line", start: { x: 260000, y: 260000 }, end: { x: 270000, y: 260000 } },
      size: { thicknessMm: 200, heightMm: 3000 },
      values: { "material.layer_set": "project.wall_a" },
    } as never);

    const layerSource: DesignOptionCarbonSource = {
      id: "layer-epds",
      module: "A1-A3",
      factors: [
        { id: "f-a", materialId: "project.dense_a", per: "kg", kgCo2ePerUnit: 0.2, source: "Synthetic Material EPD A" },
        { id: "f-b", materialId: "project.dense_b", per: "kg", kgCo2ePerUnit: 0.2, source: "Synthetic Material EPD B" },
        { id: "f-nd", materialId: "project.no_density", per: "kg", kgCo2ePerUnit: 0.2, source: "Synthetic Material EPD C" },
      ],
    };
    const optB: ScenarioOverlay = { scenario: { id: "lighter-wall", label: "Lighter wall", kind: "alternative" }, overrides: [{ elementId: "carbon-wall-1", values: { "material.layer_set": "project.wall_b" } }] };
    const optNoDens: ScenarioOverlay = { scenario: { id: "no-density", label: "Missing density", kind: "alternative" }, overrides: [{ elementId: "carbon-wall-1", values: { "material.layer_set": "project.wall_nodens" } }] };
    const optBadGeom: ScenarioOverlay = { scenario: { id: "bad-thick", label: "Thickness mismatch", kind: "alternative" }, overrides: [{ elementId: "carbon-wall-1", values: { "material.layer_set": "project.wall_badthick" } }] };

    const cmp = compareDesignOptions(m, { options: [optB, optNoDens, optBadGeom], metrics: ["carbon"], carbon: { source: layerSource } });
    // 10m * 3m * 0.2m = 6 m³; at 1000 kg/m³ = 6000 kg * 0.2 = 1200 kgCO2e; at 500 kg/m³ = 3000 kg * 0.2 = 600 kgCO2e.
    expect(cmp.baseline.carbon).toMatchObject({ totalKgCo2e: 1200, totalTCo2e: 1.2, deltaKgCo2e: 0 });
    expect(cmp.rows[0]?.carbon).toMatchObject({ totalKgCo2e: 600, totalTCo2e: 0.6, deltaKgCo2e: -600, deltaTCo2e: -0.6 });
    expect(cmp.rows[1]?.carbon).toBeUndefined();
    expect(cmp.rows[1]?.notCompared).toContainEqual({ metric: "carbon", reason: expect.stringMatching(/densityKgPerM3/) });
    expect(cmp.rows[2]?.carbon).toBeUndefined();
    expect(cmp.rows[2]?.notCompared).toContainEqual({ metric: "carbon", reason: expect.stringMatching(/unreadable layer geometry|thickness/) });
    expect(cmp.rankedBy.carbon).toEqual(["lighter-wall", "baseline"]);
  });
});

describe("design options: annual maintenance column (#2262)", () => {
  function withEquipmentOptions(baseModel: ModelState) {
    const rtu = baseModel.elements["rtu-1"];
    if (!rtu || rtu.kind !== "part") throw new Error("Expected rtu-1 in Showcase.");
    const rtuType = baseModel.elements[rtu.typeId] as PartTypeElement | undefined;
    if (!rtuType || rtuType.kind !== "part_type") throw new Error("Expected rtu-1's part type.");
    const baseTypeId = "test-ahu-belt";
    const defA = withAssetCare(
      { ...rtuType.definition, familyName: "Test AHU", typeName: "Belt Drive (Baseline)" },
      {
        expectedLifeYears: 15,
        maintenance: [
          { task: "Replace filters", intervalMonths: 3 },
          { task: "Inspect belts", intervalMonths: 6 },
        ],
      },
    );
    const defB = withAssetCare(
      { ...rtuType.definition, familyName: "Test AHU", typeName: "Direct Drive EC" },
      {
        expectedLifeYears: 20,
        maintenance: [{ task: "Replace filters", intervalMonths: 6 }],
      },
    );
    const defNoCare = { ...rtuType.definition, familyName: "Test AHU", typeName: "No Care Data" };
    const defNoLife = withAssetCare(
      { ...rtuType.definition, familyName: "Test AHU", typeName: "No Expected Life" },
      { maintenance: [{ task: "Replace filters", intervalMonths: 6 }] },
    );
    const defExtraTask = withAssetCare(
      { ...rtuType.definition, familyName: "Test AHU", typeName: "Extra Unrated Task" },
      {
        expectedLifeYears: 20,
        maintenance: [
          { task: "Replace filters", intervalMonths: 6 },
          { task: "Calibrate enthalpy wheel", intervalMonths: 12 },
        ],
      },
    );

    const exec = (m: ModelState, cmd: Parameters<typeof executeCommand>[1]): ModelState => {
      const r = withUpgradePolicy(() => true, () => executeCommand(m, cmd));
      if (!r.ok) throw new Error(r.error.message);
      return r.model;
    };
    let m = exec(baseModel, {
      type: "save_part_types",
      label: "AHU maintenance option test types",
      preserveInstanceParams: true,
      types: [
        { typeId: baseTypeId, definition: defA },
        { typeId: "test-rtu-ec", definition: defB },
        { typeId: "test-rtu-nocare", definition: defNoCare },
        { typeId: "test-rtu-nolife", definition: defNoLife },
        { typeId: "test-rtu-extratask", definition: defExtraTask },
      ],
    });
    const level = Object.values(m.elements).find((e) => e.kind === "level");
    if (!level) throw new Error("Expected a level.");
    m = exec(m, {
      type: "place_part",
      partId: "test-ahu-1",
      typeId: baseTypeId,
      levelId: level.id,
      mark: "AHU-TEST",
      position: { x: 265000, y: 265000, z: 0 },
    } as never);
    return { model: m, baseTypeId };
  }

  it("refuses malformed maintenance inputs in words", () => {
    expect(() => readDesignOptionMaintenanceInput({ currency: "USD" })).toThrow(/requires maintenance\.rates/);
    expect(() => readDesignOptionMaintenanceInput({ rates: [] })).toThrow(/requires maintenance\.currency/);
    expect(() => readDesignOptionMaintenanceInput({ currency: "US", rates: [] })).toThrow(/three capital letters/);
    expect(() => readDesignOptionMaintenanceInput({ currency: "USD", rates: [{ typeId: "t", annualCostMinor: 100 }] })).toThrow(/\.source is required/);
    expect(() => readDesignOptionMaintenanceInput({ currency: "USD", rates: [{ task: "Filter", annualCostMinor: 100, source: "FM" }] })).toThrow(/requires typeId/);
    expect(() => readDesignOptionMaintenanceInput({ currency: "USD", rates: [{ typeId: "t", task: "Filter", costPerOccurrenceMinor: 100, annualCostMinor: 500, source: "FM" }] })).toThrow(/cannot be combined/);
    expect(() => readDesignOptionMaintenanceInput({ badKey: 1 })).toThrow(/"badKey"/);
  });

  it("reads handover expectedLifeYears and maintenance tasks in schedule_only mode when no rates are given, and refuses uncared swaps", () => {
    const { model } = withEquipmentOptions(showcase);
    const optEc: ScenarioOverlay = { scenario: { id: "ec-fan", label: "Direct-drive EC AHU", kind: "alternative" }, overrides: [{ elementId: "test-ahu-1", typeId: "test-rtu-ec" }] };
    const optNoCare: ScenarioOverlay = { scenario: { id: "no-care", label: "AHU with no care", kind: "alternative" }, overrides: [{ elementId: "test-ahu-1", typeId: "test-rtu-nocare" }] };
    const cmp = compareDesignOptions(model, { options: [optEc, optNoCare], metrics: ["maintenance"], maintenance: { filter: { families: ["Test AHU"] } } });

    expect(cmp.baseline.maintenance).toMatchObject({
      mode: "schedule_only",
      taskCount: 2,
      annualTaskEvents: 6,
      deltaAnnualTaskEvents: 0,
      annualReplacementCycles: 0.0667,
      deltaAnnualReplacementCycles: 0,
    });
    expect(cmp.baseline.maintenance?.annualCost).toBeUndefined();
    expect(cmp.rows[0]?.maintenance).toMatchObject({
      mode: "schedule_only",
      taskCount: 1,
      annualTaskEvents: 2,
      deltaAnnualTaskEvents: -4,
      annualReplacementCycles: 0.05,
      deltaAnnualReplacementCycles: -0.0167,
    });
    expect(cmp.rows[1]?.maintenance).toBeUndefined();
    expect(cmp.rows[1]?.notCompared).toContainEqual({ metric: "maintenance", reason: expect.stringMatching(/no handover expected life or maintenance tasks/) });
    expect(cmp.rankedBy.maintenance).toEqual(["ec-fan", "baseline"]);
    expect(cmp.warnings.join("\n")).toMatch(/handover schedule only/);

    // Live comparison sheet formats the handover maintenance schedule directly when compared options carry asset care.
    const spec = designOptionSheetSpec(model, { options: { option1: JSON.stringify(optEc) } });
    if ("refused" in spec) throw new Error(spec.refused);
    const sideRow = spec.sections?.[0]?.rows.find((r) => r[0] === "Maintenance per year");
    expect(sideRow?.[1]).toContain("tasks/yr");
    expect(sideRow?.[2]).toContain("tasks/yr");
  });

  it("computes annual preventive + replacement maintenance cost from handover fields + caller rates, never guessing missing service life or missing task rates", () => {
    const { model, baseTypeId } = withEquipmentOptions(showcase);
    const optEc: ScenarioOverlay = { scenario: { id: "ec-fan", label: "Direct-drive EC AHU", kind: "alternative" }, overrides: [{ elementId: "test-ahu-1", typeId: "test-rtu-ec" }] };
    const optNoLife: ScenarioOverlay = { scenario: { id: "no-life", label: "AHU missing life", kind: "alternative" }, overrides: [{ elementId: "test-ahu-1", typeId: "test-rtu-nolife" }] };
    const optExtraTask: ScenarioOverlay = { scenario: { id: "extra-task", label: "AHU unrated task", kind: "alternative" }, overrides: [{ elementId: "test-ahu-1", typeId: "test-rtu-extratask" }] };

    const cmp = compareDesignOptions(model, {
      options: [optEc, optNoLife, optExtraTask],
      metrics: ["maintenance"],
      maintenance: {
        filter: { families: ["Test AHU"] },
        currency: "USD",
        sourceId: "fm-2026",
        rates: [
          { task: "Replace filters", costPerOccurrenceMinor: 25_000, source: "FM Contract 2026" },
          { task: "Inspect belts", costPerOccurrenceMinor: 40_000, source: "FM Contract 2026" },
          { typeId: baseTypeId, replacementCostMinor: 1_500_000, source: "FM Reserve Schedule" },
          { typeId: "test-rtu-ec", replacementCostMinor: 1_800_000, source: "FM Reserve Schedule" },
          { typeId: "test-rtu-nolife", replacementCostMinor: 1_800_000, source: "FM Reserve Schedule" },
          { typeId: "test-rtu-extratask", replacementCostMinor: 1_800_000, source: "FM Reserve Schedule" },
        ],
      },
    });

    // Baseline: 4*25000 + 2*40000 = 180000 preventive + 1500000/15 = 100000 replacement = 280000/yr
    expect(cmp.baseline.maintenance?.annualCost).toEqual({
      sourceId: "fm-2026",
      currency: "USD",
      preventiveMinorPerYr: 180_000,
      replacementMinorPerYr: 100_000,
      totalMinorPerYr: 280_000,
      deltaMinorPerYr: 0,
    });
    // EC fan: 2*25000 = 50000 preventive + 1800000/20 = 90000 replacement = 140000/yr (-140000/yr)
    expect(cmp.rows[0]?.maintenance?.annualCost).toEqual({
      sourceId: "fm-2026",
      currency: "USD",
      preventiveMinorPerYr: 50_000,
      replacementMinorPerYr: 90_000,
      totalMinorPerYr: 140_000,
      deltaMinorPerYr: -140_000,
    });
    // Missing expectedLifeYears -> never guesses service life!
    expect(cmp.rows[1]?.maintenance).toBeUndefined();
    expect(cmp.rows[1]?.notCompared).toContainEqual({ metric: "maintenance", reason: expect.stringMatching(/expectedLifeYears/) });
    // Unrated task -> never silent $0!
    expect(cmp.rows[2]?.maintenance).toBeUndefined();
    expect(cmp.rows[2]?.notCompared).toContainEqual({ metric: "maintenance", reason: expect.stringMatching(/Calibrate enthalpy wheel/) });
    expect(cmp.rankedBy.maintenance).toEqual(["ec-fan", "baseline"]);
  });

  it("evaluates A1-A3 embodied carbon and ranks per metric when carbon source is provided (#2262 / #2353)", () => {
    const carbonBook: DesignOptionCarbonSource = {
      id: "test-epd",
      label: "Illustrative window EPD",
      effectiveDate: "2026.1",
      factors: [
        { id: "f-sill", typeId: SILL, kgCo2ePerUnit: 180, per: "ea", measure: "qto.count", source: "Illustrative EPD" },
        { id: "f-triple", typeId: TRIPLE, kgCo2ePerUnit: 240, per: "ea", measure: "qto.count", source: "Illustrative EPD" },
      ],
    };
    const cmp = compareDesignOptions(showcase, {
      options: [tripleSill, unratedSill],
      cost: { source: book },
      carbon: { source: carbonBook },
    });
    expect(cmp.metrics).toEqual(["energy", "quantities", "cost", "carbon"]);
    expect(cmp.baseline.carbon?.deltaKgCo2e).toBe(0);
    const tripleRow = cmp.rows.find((r) => r.option === "triple-sill");
    const unratedRow = cmp.rows.find((r) => r.option === "unrated-sill");
    expect(tripleRow?.carbon?.deltaKgCo2e).toBeGreaterThan(0);
    expect(tripleRow?.carbon?.coverage).toMatchObject({ status: "partial", factoredCount: 1 });
    expect(unratedRow?.carbon).toBeUndefined();
    expect(unratedRow?.notCompared).toContainEqual({ metric: "carbon", reason: expect.stringMatching(/carbon source/) });
    expect(cmp.rankedBy.carbon).toEqual(["baseline", "triple-sill"]);

    // compareDesignOptionModels matches compareDesignOptions value for value on the same forked model state.
    const appliedTriple = applyScenarioOverlay(showcase, tripleSill);
    const direct = compareDesignOptionModels(
      showcase,
      [{ id: "triple-sill", label: "Triple sill windows", model: appliedTriple.after, changedIds: appliedTriple.changedIds }],
      { cost: { source: book }, carbon: { source: carbonBook }, allowElementAddRemove: true },
    );
    expect(direct.rows[0]?.energy).toEqual(tripleRow?.energy);
    expect(direct.rows[0]?.cost).toEqual(tripleRow?.cost);
    expect(direct.rows[0]?.carbon).toEqual(tripleRow?.carbon);
  });
});

describe("design options: a book priced by code", () => {
  it("a values-only option prices the same lines as the baseline, so the delta is a real zero and the book's gaps are listed", () => {
    // Rates by CSI code: the campus's 23 64 26 units have one, nothing else does.
    const byCode: CostSourceDef = {
      ...book,
      id: "code-book",
      rates: () => [{ classification: { system: "firm:csi_2018", code: "23 64 26" }, unitRate: { minor: 1_000_000, currency: "USD" }, measure: "qto.count", per: "ea", provenance: { ownedBy: { party: "owner-1" }, source: "code-book", date: "2026-12-01" } }],
    };
    const cmp = compareDesignOptions(showcase, { options: [heatPump], metrics: ["cost"], cost: { source: byCode } });
    // The book prices quantities, not COP: compared, and the delta is zero.
    expect(cmp.rows[0]?.cost?.deltaMinor).toBe(0);
    expect(cmp.baseline.cost?.unpriced.length).toBeGreaterThan(0);
  });
});

it("limits heat recovery to sensible outdoor-air loads on that side of the coil", () => {
  const atPeak = (cooling: number, heating: number) => recoveryEligibleWatts({
    coolingSensibleW: 5_000, heatingTotalW: 6_000,
    components: { ventilationSensibleW: cooling }, heatingComponents: { ventilationW: heating },
  });
  expect(atPeak(0, 0)).toEqual({ coolingW: 0, heatingW: 0 });
  expect(atPeak(800, 1_200)).toEqual({ coolingW: 800, heatingW: 1_200 });
  expect(atPeak(-1_000, 7_000)).toEqual({ coolingW: 0, heatingW: 6_000 });
});

it("distinguishes a partial monthly profile from a supplied annual total", () => {
  const summaryJson = { monthlyKwh: [100] };
  expect(parseAnnualEnergyResults({ summaryJson }, 100).incompleteYear).toBe(true);
  expect(parseAnnualEnergyResults({ summaryJson: { ...summaryJson, totalSiteKwh: 2500 } }, 100).incompleteYear).toBeUndefined();
});

it("distinguishes absent energy from a reported annual zero", () => {
  const site = "Site and Source Energy\n,Total Site Energy,";
  const uses = "End Uses\n,,Electricity [kWh],Natural Gas [kWh]\n,Total End Uses,";
  for (const input of [{}, { unmetHeatingHours: 0 }, { totalSiteKwh: null }, site + "N/A", uses + ","]) {
    expect(parseAnnualEnergyResults(input, 100).incompleteYear).toBe(true);
  }
  for (const input of [
    { totalSiteKwh: 0 }, { totalSiteKbtu: "0" }, { totalSiteEnergyGJ: 0 }, { monthlyKwh: Array(12).fill(0) },
    site + "0", uses + "0,0", uses + ",0",
  ]) {
    const report = parseAnnualEnergyResults(input, 100);
    expect(report.totalSiteKwh).toBe(0);
    expect(report.incompleteYear).toBeUndefined();
  }
});
