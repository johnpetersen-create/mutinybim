// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { SITE_ID, applyScenarioOverlay, executeCommand, withUpgradePolicy, type CostSourceDef, type ModelState, type ScenarioOverlay } from "@permitzip/bim-kernel";
import { parseAnnualEnergyResults, recoveryEligibleWatts } from "../src/epjson/annual-and-scenarios";
import { BASELINE_OPTION_ID, compareDesignOptions, compareScenarios, readDesignOptionMetrics, readDesignOptions } from "../src";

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
    expect(cmp.rankedBy).toEqual({ energy: [] });
  });

  it("reports ids an option names that aren't in the model, and an option that changes nothing", () => {
    const ghost: ScenarioOverlay = { scenario: { id: "ghost", label: "Ghost", kind: "alternative" }, overrides: [{ elementId: "no-such-unit", values: { cooling_cop: 9 } }] };
    const cmp = compareDesignOptions(showcase, { options: [ghost], metrics: ["quantities"] });
    expect(cmp.rows[0]?.skippedIds).toEqual(["no-such-unit"]);
    expect(cmp.rows[0]?.changedIds).toEqual([]);
    expect(cmp.warnings.join("\n")).toMatch(/"ghost" names 1 element id\(s\) that aren't in the model: no-such-unit/);
    expect(cmp.warnings.join("\n")).toMatch(/"ghost" changes nothing/);
  });

  it("carbon and maintenance always say why they aren't compared", () => {
    const cmp = compareDesignOptions(showcase, { options: [heatPump], metrics: ["carbon", "maintenance"] });
    expect(cmp.rows[0]?.notCompared.map((n) => n.metric)).toEqual(["carbon", "maintenance"]);
    expect(cmp.rankedBy).toEqual({});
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
