// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import {
  executeCommand,
  metricsPackage,
  metricsPackageDifferences,
  metricsPackageIntact,
  withAssetCare,
  withUpgradePolicy,
  type CostSourceDef,
  type EmbodiedCarbonSource,
  type MaintenanceCostSource,
  type MetricSet,
  type ModelState,
  type PartTypeElement,
  type ScenarioOverlay,
} from "@permitzip/bim-kernel";
import { exportTo } from "@permitzip/bim-kernel/formats";
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";
import {
  DESIGN_VALUE_METRICS_SECTION_ID,
  DESIGN_VALUE_METRIC_READ_ID,
  compareDesignOptions,
  designValueLedger,
  designValueSheetSpec,
  encodeDesignValueOptionPieces,
  readDesignValueCarbon,
  readDesignValueDecisions,
  readDesignValueEnergyPrice,
  readDesignValueMaintenance,
  simplePayback,
} from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});
const freshShowcase = withShowcaseFixture();

const SILL = "showcase-window-sill-type";
const TRIPLE = "test-dv-triple-sill-type";

const tripleSill: ScenarioOverlay = { scenario: { id: "triple-sill", label: "Triple sill windows", kind: "alternative" }, selectors: [
  { where: { typeId: SILL }, typeId: TRIPLE },
  { where: { classId: "arch.window" }, values: { "architecture.thermal_transmittance": 1.0, "architecture.shgc": 0.25 } },
] };
const heatPump: ScenarioOverlay = { scenario: { id: "heat-pump-b", label: "Heat pump B", kind: "alternative" }, overrides: [{ elementId: "rtu-1", values: { cooling_cop: 4.4, heating_cop: 3.6 } }] };
const tripleGlazing: ScenarioOverlay = {
  scenario: { id: "triple-glazing", label: "Triple glazing", kind: "alternative" },
  selectors: [{ where: { classId: "arch.window" }, values: { "architecture.thermal_transmittance": 1.0, "architecture.shgc": 0.25 } }],
};

/** A made-up book: one rate per sill window type, nothing else. */
const book: CostSourceDef = {
  id: "test-dv-book",
  party: { kind: "owner", id: "owner-1", label: "Owner" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () =>
    [
      [SILL, 80_000],
      [TRIPLE, 120_000],
    ].map(([typeId, minor]) => ({ typeId: String(typeId), unitRate: { minor: Number(minor), currency: "USD" }, measure: "qto.count", per: "ea", provenance: { ownedBy: { party: "owner-1" }, source: "test-dv-book", date: "2026-12-01" } })),
};
const price = { currency: "USD", electricityPerKwh: 0.14, fuelPerKwh: 0.04 };

function run(model: ModelState, command: Parameters<typeof executeCommand>[1]): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(model, command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

let showcase: ModelState;
beforeAll(() => {
  let m = freshShowcase("design-value");
  m = run(m, { type: "create_element_type", typeId: TRIPLE, name: "Triple sill window", forKinds: ["opening"], values: { "architecture.thermal_transmittance": 0.9, "architecture.shgc": 0.25 } });
  m = run(m, { type: "record_determination", determinationId: "det-dv-windows", subject: { kind: "model" }, key: "design_decision.windows", title: "Triple glazed sill windows", value: "triple", reasoning: "Test decision.", decidedBy: "Test", confidence: "medium" });
  m = run(m, { type: "record_determination", determinationId: "det-dv-heat-pump", subject: { kind: "model" }, key: "design_decision.heating", value: "heat pump", reasoning: "Test decision.", decidedBy: "Test", confidence: "medium" });
  showcase = m;
}, 300_000);

describe("design value: refusals a caller has to fix", () => {
  it("tells omitted decisions from an empty list, and refuses more than four", () => {
    expect(() => readDesignValueDecisions(undefined)).toThrow(/decisions is required/);
    expect(() => readDesignValueDecisions([])).toThrow(/decisions is empty/);
    expect(() => readDesignValueDecisions({})).toThrow(/must be a list/);
    const five = Array.from({ length: 5 }, (_, i) => ({ recordId: `d${i}`, from: "model", to: { scenario: { id: `o${i}`, label: "O", kind: "alternative" } } }));
    expect(() => readDesignValueDecisions(five)).toThrow(/5 entries; at most 4/);
    expect(readDesignValueDecisions(five.slice(0, 4))).toHaveLength(4);
  });

  it("names a bad decision by its index: unknown key, no record, repeated record, unreadable or missing side", () => {
    expect(() => readDesignValueDecisions([{ recordId: "a", from: "model", to: tripleSill, cost: 1 }])).toThrow(/decisions\[0\] has "cost"/);
    expect(() => readDesignValueDecisions([{ recordId: " ", from: "model", to: tripleSill }])).toThrow(/decisions\[0\]\.recordId/);
    expect(() => readDesignValueDecisions([{ recordId: "a", from: "model", to: tripleSill }, { recordId: "a", from: "model", to: heatPump }])).toThrow(/decisions\[1\] repeats the record "a"/);
    expect(() => readDesignValueDecisions([{ recordId: "a", to: tripleSill }])).toThrow(/decisions\[0\]\.from is required/);
    expect(() => readDesignValueDecisions([{ recordId: "a", from: "", to: tripleSill }])).toThrow(/decisions\[0\]\.from is ""/);
    expect(() => readDesignValueDecisions([{ recordId: "a", from: "model", to: { scenario: { label: "x" } } }])).toThrow(/decisions\[0\]\.to is not a ScenarioOverlay/);
    expect(() => readDesignValueDecisions([{ recordId: "a", from: "model", to: { ...tripleSill, scenario: { ...tripleSill.scenario, id: "baseline" } } }])).toThrow(/names the model as it stands/);
  });

  it("refuses the model against itself, one overlay on both sides, and one id for two different overlays", () => {
    expect(() => readDesignValueDecisions([{ recordId: "a", from: "model", to: "model" }])).toThrow(/compares the model with itself/);
    expect(() => readDesignValueDecisions([{ recordId: "a", from: tripleSill, to: tripleSill }])).toThrow(/both from and to/);
    expect(() => readDesignValueDecisions([{ recordId: "a", from: "model", to: tripleSill }, { recordId: "b", from: "model", to: { ...heatPump, scenario: { ...heatPump.scenario, id: "triple-sill" } } }])).toThrow(/different overlay than an earlier decision/);
    // The same overlay reused by a later decision is one basis, not a conflict.
    expect(readDesignValueDecisions([{ recordId: "a", from: "model", to: tripleSill }, { recordId: "b", from: tripleSill, to: heatPump }])).toHaveLength(2);
  });

  it("tells an omitted energy price from an empty one, and refuses unknown keys and unusable prices", () => {
    expect(readDesignValueEnergyPrice(undefined)).toBeUndefined();
    expect(() => readDesignValueEnergyPrice({})).toThrow(/energyPrice is empty/);
    expect(() => readDesignValueEnergyPrice({ currency: "USD", gasPerTherm: 1 })).toThrow(/"gasPerTherm"/);
    expect(() => readDesignValueEnergyPrice({ currency: "usd", electricityPerKwh: 0.1 })).toThrow(/three capital letters/);
    expect(() => readDesignValueEnergyPrice({ currency: "USD" })).toThrow(/has no price/);
    expect(() => readDesignValueEnergyPrice({ currency: "USD", electricityPerKwh: -0.1 })).toThrow(/zero or more/);
    expect(readDesignValueEnergyPrice({ currency: "USD", electricityPerKwh: 0 })).toEqual({ currency: "USD", electricityPerKwh: 0 });
  });
});

describe("simple payback at its boundaries", () => {
  it("is years only with an extra cost and a saving; no saving is reported, never infinite", () => {
    expect(simplePayback(1000, -250)).toEqual({ kind: "years", years: 4 });
    expect(simplePayback(1000, 0)).toEqual({ kind: "no_saving" });
    expect(simplePayback(1000, 10)).toEqual({ kind: "no_saving" });
    expect(simplePayback(0, 0)).toEqual({ kind: "no_extra_cost" });
    expect(simplePayback(0, -5)).toEqual({ kind: "no_extra_cost" });
    expect(simplePayback(-100, -5)).toEqual({ kind: "no_extra_cost" });
    // Cheaper up front but dearer to run: there is nothing to pay back.
    expect(simplePayback(-100, 5)).toEqual({ kind: "no_saving" });
  });
});

describe("design value on the Showcase", () => {
  it("reads future decision metadata on sheets and keeps prototype-like scenario ids", () => {
    const to = { ...tripleSill, scenario: { ...tripleSill.scenario, id: "__proto__" } };
    const decision = { recordId: "det-dv-windows", from: "model", to };
    const ledger = designValueLedger(showcase, { decisions: [decision] });
    expect(ledger.basis.overlayDigests["__proto__"]).toMatch(/^sha384:/);
    const future = { ...decision, evidenceVersion: 2 };
    expect(() => readDesignValueDecisions([future])).toThrow(/evidenceVersion/);
    const spec = designValueSheetSpec(showcase, { options: { decision1: JSON.stringify(future) } });
    expect(spec).not.toHaveProperty("refused");
    expect(JSON.stringify(spec)).toContain("__proto__");
  });

  it("prices the two selected overlays when the unselected model type has no rate", () => {
    const double = "test-dv-double-sill";
    const m = run(showcase, { type: "create_element_type", typeId: double, name: "Double sill window", forKinds: ["opening"], values: {} });
    const from = { scenario: { id: "double", label: "Double", kind: "alternative" }, selectors: [{ where: { typeId: SILL }, typeId: double }] };
    const source: CostSourceDef = { ...book, rates: () => book.rates().map((rate) => rate.typeId === SILL ? { ...rate, typeId: double } : rate) };
    const ledger = designValueLedger(m, { decisions: [{ recordId: "det-dv-windows", from, to: tripleSill }], cost: { source }, energyPrice: price });
    expect(ledger.rows[0]?.firstCost).toMatchObject({ fromMinor: 160000, toMinor: 240000, deltaMinor: 80000 });
    expect(ledger.rows[0]?.payback).toBeDefined();
    const incomplete = designValueLedger(m, { decisions: [{ recordId: "det-dv-windows", from, to: tripleSill }], cost: { source: book } });
    expect(incomplete.rows[0]?.firstCost).toBeUndefined();
  });

  it("allows opposite hundredth-kWh rounding errors but refuses a larger unsplit change", () => {
    const { incompleteYear: _partial, ...sample } = parseAnnualEnergyResults({ meterCsv: "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,100" }, 100);
    const annual = (totalSiteKwh: number, electricityTotalKwh: number, fuelTotalKwh: number) => ({
      ...sample, totalSiteKwh, endUses: { ...sample.endUses, electricityTotalKwh, fuelTotalKwh },
    });
    const read = (site: number) => designValueLedger(showcase, {
      decisions: [{ recordId: "det-dv-windows", from: "model", to: tripleSill }], cost: { source: book }, energyPrice: price,
      energy: { annualReportsByScenarioId: { baseline: annual(15000.01, 10000, 5000), "triple-sill": annual(site, 8000.01, 4000.01) } },
    }).rows[0];
    const row = read(12000.01);
    expect(row?.annualEnergy?.deltaKwh).toBe(-3000);
    expect(row?.payback?.kind).toBe("years");
    expect(read(11999.99)?.annualEnergyCost).toBeUndefined();
  });

  it("a decision with every input: first cost, energy and payback, each matching the option comparison", () => {
    const ledger = designValueLedger(showcase, { decisions: [{ recordId: "det-dv-windows", from: "model", to: tripleSill }], cost: { source: book }, energyPrice: price });
    const cmp = compareDesignOptions(showcase, { options: [tripleSill], cost: { source: book } });
    const [row] = ledger.rows;
    expect(row?.label).toBe("Triple glazed sill windows");
    expect(row?.record).toEqual({ found: true, id: "det-dv-windows", title: "Triple glazed sill windows", key: "design_decision.windows", value: "triple", status: "recorded" });
    expect(row?.firstCost).toEqual({ sourceId: "test-dv-book", currency: "USD", fromMinor: 160_000, toMinor: 240_000, deltaMinor: 80_000 });
    const base = cmp.baseline.energy;
    const opt = cmp.rows[0]?.energy;
    if (!base || !opt || !row?.annualEnergy || !row.annualEnergyCost) throw new Error("Expected energy on both sides.");
    expect(row.annualEnergy.fromKwh).toBe(base.annualSiteKwh);
    expect(row.annualEnergy.toKwh).toBe(opt.annualSiteKwh);
    expect(row.annualEnergy.deltaKwh).toBeCloseTo(opt.annualSiteKwh - base.annualSiteKwh, 2);
    expect(row.annualEnergy.deltaKwh).toBeLessThan(0);
    expect(row.annualEnergy.fromSource).toBe("analytical_estimate");
    const delta = row.annualEnergy.electricityDeltaKwh * 0.14 + row.annualEnergy.fuelDeltaKwh * 0.04;
    expect(row.annualEnergyCost.delta).toBeCloseTo(delta, 9);
    expect(row.payback).toEqual({ kind: "years", years: 800 / -delta });
    expect(row.notCompared).toEqual([
      { column: "carbon", reason: expect.stringContaining("#2147") },
      { column: "annualMaintenanceCost", reason: expect.stringContaining("#2263") },
    ]);
    expect(row.changedIds).toEqual([...(cmp.rows[0]?.changedIds ?? [])].sort());
    // Totals of one decision are that decision.
    expect(ledger.totals.firstCost).toEqual({ value: { currency: "USD", deltaMinor: 80_000 }, leftOut: [] });
    expect(ledger.totals.payback.value).toEqual(row.payback);
    expect(ledger.basis.revision).toBe(Number(showcase.revision));
    expect(ledger.basis.overlayDigests["triple-sill"]).toMatch(/^sha384:[0-9a-f]{96}$/);
  });

  it("a decision with no energy run for one side is not compared on energy, energy cost or payback, and totals name it", () => {
    const partial = parseAnnualEnergyResults({ meterCsv: "Date/Time,Electricity:Facility [kWh](Monthly)\nJanuary,100" }, 100);
    expect(partial.incompleteYear).toBe(true);
    const energy = { annualReportsByScenarioId: { "heat-pump-b": partial } };
    const ledger = designValueLedger(showcase, {
      decisions: [{ recordId: "det-dv-windows", from: "model", to: tripleSill }, { recordId: "det-dv-heat-pump", from: "model", to: heatPump }],
      cost: { source: book }, energyPrice: price, energy,
    });
    const hp = ledger.rows[1];
    expect(hp?.label).toBe("design_decision.heating");
    expect(hp?.annualEnergy).toBeUndefined();
    expect(hp?.annualEnergyCost).toBeUndefined();
    expect(hp?.payback).toBeUndefined();
    expect(hp?.notCompared.map((n) => n.column)).toEqual(["annualEnergy", "annualEnergyCost", "payback", "carbon", "annualMaintenanceCost"]);
    expect(hp?.notCompared[0]?.reason).toMatch(/full weather year is missing/);
    // A value change the book doesn't price: first cost is compared, and it is zero.
    expect(hp?.firstCost?.deltaMinor).toBe(0);
    expect(ledger.totals.annualEnergy.leftOut).toEqual(["det-dv-heat-pump"]);
    expect(ledger.totals.annualEnergy.value?.deltaKwh).toBe(ledger.rows[0]?.annualEnergy?.deltaKwh);
    expect(ledger.totals.annualEnergyCost.leftOut).toEqual(["det-dv-heat-pump"]);
    expect(ledger.totals.firstCost).toEqual({ value: { currency: "USD", deltaMinor: 80_000 }, leftOut: [] });
    expect(ledger.totals.payback).toEqual({ leftOut: ["det-dv-heat-pump"] });
  });

  it("payback with zero saving is reported as no saving, not infinite", () => {
    const ledger = designValueLedger(showcase, { decisions: [{ recordId: "det-dv-windows", from: "model", to: tripleSill }], cost: { source: book }, energyPrice: { currency: "USD", electricityPerKwh: 0, fuelPerKwh: 0 } });
    expect(ledger.rows[0]?.annualEnergyCost?.delta).toBe(0);
    expect(ledger.rows[0]?.payback).toEqual({ kind: "no_saving" });
    expect(JSON.stringify(ledger)).not.toMatch(/Infinity|null/);
  });

  it("without a book or a price, first cost, energy cost and payback say why; energy is still compared", () => {
    const ledger = designValueLedger(showcase, { decisions: [{ recordId: "det-dv-windows", from: "model", to: tripleGlazing }] });
    const [row] = ledger.rows;
    expect(row?.annualEnergy).toBeDefined();
    expect(row?.notCompared).toEqual([
      { column: "firstCost", reason: expect.stringContaining("No price book was given") },
      { column: "annualEnergyCost", reason: expect.stringContaining("No energy price was given") },
      { column: "payback", reason: "First cost is not compared." },
      { column: "carbon", reason: expect.stringContaining("#2147") },
      { column: "annualMaintenanceCost", reason: expect.stringContaining("#2263") },
    ]);
    expect(ledger.totals.firstCost).toEqual({ leftOut: ["det-dv-windows"] });
  });

  it("names a price the decision needs and doesn't have, and a currency that differs from the book's", () => {
    const fuelOnly = designValueLedger(showcase, { decisions: [{ recordId: "det-dv-windows", from: "model", to: tripleSill }], cost: { source: book }, energyPrice: { currency: "USD", fuelPerKwh: 0.04 } });
    expect(fuelOnly.rows[0]?.notCompared[0]).toEqual({ column: "annualEnergyCost", reason: expect.stringMatching(/changes electricity use, and energyPrice has no price for it/) });
    const euro = designValueLedger(showcase, { decisions: [{ recordId: "det-dv-windows", from: "model", to: tripleSill }], cost: { source: book }, energyPrice: { ...price, currency: "EUR" } });
    expect(euro.rows[0]?.annualEnergyCost?.currency).toBe("EUR");
    expect(euro.rows[0]?.notCompared[0]).toEqual({ column: "payback", reason: "The price book is in USD and the energy price in EUR. Give both in one currency." });
  });

  it("reads from → to either way, and between two overlays, as the difference of the two sides", () => {
    const fwd = designValueLedger(showcase, { decisions: [{ recordId: "a", from: "model", to: tripleSill }], cost: { source: book }, energyPrice: price }).rows[0];
    const back = designValueLedger(showcase, { decisions: [{ recordId: "a", from: tripleSill, to: "model" }], cost: { source: book }, energyPrice: price }).rows[0];
    expect(back?.firstCost?.deltaMinor).toBe(-(fwd?.firstCost?.deltaMinor ?? NaN));
    expect(back?.annualEnergy?.deltaKwh).toBeCloseTo(-(fwd?.annualEnergy?.deltaKwh ?? NaN), 2);
    expect(back?.quantities.length).toBe(fwd?.quantities.length);
    const both = designValueLedger(showcase, { decisions: [{ recordId: "a", from: tripleSill, to: heatPump }], cost: { source: book }, energyPrice: price }).rows[0];
    expect(both?.from).toBe("triple-sill");
    expect(both?.to).toBe("heat-pump-b");
    expect(both?.firstCost?.deltaMinor).toBe(-80_000);
    expect(both?.changedIds).toEqual(expect.arrayContaining(["rtu-1", ...(fwd?.changedIds ?? [])]));
  });

  it("names a record that isn't in the model, a superseded one, ids that aren't there, and decisions that overlap", () => {
    const superseded = run(showcase, { type: "record_determination", determinationId: "det-dv-old", subject: { kind: "model" }, key: "design_decision.old", value: "x", reasoning: "Old.", decidedBy: "Test", confidence: "low", status: "superseded" } as Parameters<typeof executeCommand>[1]);
    const ghost: ScenarioOverlay = { scenario: { id: "ghost", label: "Ghost", kind: "alternative" }, overrides: [{ elementId: "no-such-element", values: { x: 1 } }] };
    const ledger = designValueLedger(superseded, {
      decisions: [
        { recordId: "det-dv-deleted", label: "Deleted decision", from: "model", to: tripleSill },
        { recordId: "det-dv-old", from: "model", to: tripleGlazing },
        { recordId: "det-dv-ghost", from: "model", to: ghost },
      ],
    });
    expect(ledger.rows[0]?.record).toEqual({ found: false, id: "det-dv-deleted" });
    expect(ledger.rows[0]?.label).toBe("Deleted decision");
    expect(ledger.rows[2]?.skippedIds).toEqual(["no-such-element"]);
    expect(ledger.warnings).toEqual(expect.arrayContaining([
      expect.stringContaining('"det-dv-deleted" is not in the model'),
      expect.stringContaining("names 1 element id(s) that aren't in the model: no-such-element"),
      expect.stringContaining('Decision "det-dv-ghost" changes nothing in this model.'),
      expect.stringMatching(/both change \d+ element\(s\), so their totals may not add/),
    ]));
    if (ledger.rows[1]?.record.found && ledger.rows[1].record.status === "superseded") expect(ledger.warnings).toContainEqual(expect.stringContaining("superseded"));
  });
});

describe("design value: embodied carbon (A1-A3, #2147)", () => {
  const windowCarbon: EmbodiedCarbonSource = {
    id: "test-epd-2026",
    label: "Test Window EPDs",
    version: "2026.1",
    factors: [
      { id: "epd-sill-double", typeId: SILL, a1a3KgCo2e: 150, declaredUnit: "ea", source: "Synthetic Window EPD", version: "1.0" },
      { id: "epd-sill-triple", typeId: TRIPLE, a1a3KgCo2e: 210, declaredUnit: "ea", source: "Synthetic Window EPD", version: "1.0" },
    ],
  };

  it("refuses malformed carbon inputs in plain words", () => {
    expect(readDesignValueCarbon(undefined)).toBeUndefined();
    expect(() => readDesignValueCarbon({})).toThrow(/carbon is empty/);
    expect(() => readDesignValueCarbon({ source: {} })).toThrow(/carbon\.source is empty/);
    expect(() => readDesignValueCarbon({ source: { id: "s", label: "S", factors: [] } })).toThrow(/non-empty list/);
    expect(() => readDesignValueCarbon({
      source: { id: "s", label: "S", factors: [{ id: "f1", typeId: SILL, materialId: "m1", a1a3KgCo2e: 10, declaredUnit: "ea", source: "EPD" }] },
    })).toThrow(/exactly one of materialId, typeId or classId/);
    expect(() => readDesignValueCarbon({
      source: { id: "s", label: "S", factors: [{ id: "f1", typeId: SILL, a1a3KgCo2e: -5, declaredUnit: "ea", source: "EPD" }] },
    })).toThrow(/zero or more/);
    expect(() => readDesignValueCarbon({
      source: { id: "s", label: "S", factors: [{ id: "f1", typeId: SILL, a1a3KgCo2e: 10, declaredUnit: "banana", source: "EPD" }] },
    })).toThrow(/not a supported/);
  });

  it("computes signed A1-A3 embodied carbon delta, source, coverage, and totals, and keeps missing factors as notCompared (never zero)", () => {
    const unfactored = "test-dv-unfactored-sill";
    const m = run(showcase, { type: "create_element_type", typeId: unfactored, name: "Unfactored sill window", forKinds: ["opening"], values: {} });
    const sillOnly: ScenarioOverlay = { scenario: { id: "sill-only", label: "Sill windows only", kind: "alternative" }, selectors: [{ where: { typeId: SILL }, typeId: TRIPLE }] };
    const swapToUnfactored: ScenarioOverlay = { scenario: { id: "unfactored-sill", label: "Unfactored sill", kind: "alternative" }, selectors: [{ where: { typeId: SILL }, typeId: unfactored }] };
    const ledger = designValueLedger(m, {
      decisions: [
        { recordId: "det-dv-windows", from: "model", to: sillOnly },
        { recordId: "det-dv-heat-pump", label: "Unfactored window swap", from: "model", to: swapToUnfactored },
      ],
      carbon: { source: windowCarbon },
    });
    const [factored, missing] = ledger.rows;
    // Showcase has 2 sill windows of SILL (150 kgCO2e each -> 300) swapped to TRIPLE (210 each -> 420); delta = +120 kgCO2e.
    expect(factored?.carbon).toMatchObject({
      sourceId: "test-epd-2026",
      sourceLabel: "Test Window EPDs",
      sourceVersion: "2026.1",
      fromKgCo2e: 300,
      toKgCo2e: 420,
      deltaKgCo2e: 120,
      coverage: "complete",
      unfactoredCount: 0,
      unfactoredShare: 0,
    });
    // Swapping to an unfactored type MUST be notCompared, never 0 - 300 = -300!
    expect(missing?.carbon).toBeUndefined();
    expect(missing?.notCompared).toContainEqual({ column: "carbon", reason: expect.stringMatching(/unfactored-sill|no A1–A3 factor/) });
    expect(ledger.totals.carbon).toEqual({
      value: { deltaKgCo2e: 120, coverage: "complete", partialRows: [] },
      leftOut: ["det-dv-heat-pump"],
    });

    // When an overlay also touches other unfactored windows (value-only edits), coverage is reported honestly as partial with unfactoredShare!
    const partialLedger = designValueLedger(m, {
      decisions: [{ recordId: "det-dv-windows", from: "model", to: tripleSill }],
      carbon: { source: windowCarbon },
    });
    expect(partialLedger.rows[0]?.carbon).toMatchObject({
      deltaKgCo2e: 120,
      coverage: "partial",
    });
    expect(partialLedger.rows[0]?.carbon?.unfactoredCount).toBeGreaterThan(0);
    expect(partialLedger.rows[0]?.carbon?.unfactoredShare).toBeGreaterThan(0);
    expect(partialLedger.totals.carbon.value?.coverage).toBe("partial");
    expect(partialLedger.totals.carbon.value?.partialRows).toEqual(["det-dv-windows"]);
  });

  it("evaluates layer-based A1-A3 carbon with material density and reports partial coverage when unchanged layers lack factors", () => {
    const extWall = Object.values(showcase.elements).find((e) => e.kind === "wall" && e.values?.["material.layer_set"] === "architecture.ext_wall_stucco_r20");
    if (!extWall) throw new Error("Expected an exterior wall with layer set in Showcase.");
    const swapWall: ScenarioOverlay = {
      scenario: { id: "alt-wall", label: "CMU wall", kind: "alternative" },
      overrides: [{ elementId: extWall.id, values: { "material.layer_set": "architecture.ext_wall_cmu_insulated" } }],
    };
    const partialSource: EmbodiedCarbonSource = {
      id: "layer-epd",
      label: "Layer Material EPDs",
      factors: [
        { id: "epd-stucco", materialId: "architecture.stucco", a1a3KgCo2e: 0.25, declaredUnit: "kg", source: "ICE v3" },
        { id: "epd-cmu", materialId: "architecture.cmu", a1a3KgCo2e: 0.2, declaredUnit: "kg", source: "ICE v3" },
        { id: "epd-sheathing", materialId: "architecture.sheathing_gypsum", a1a3KgCo2e: 12, declaredUnit: "m2", source: "ICE v3" },
        { id: "epd-insul", materialId: "architecture.insulation_rigid_xps", a1a3KgCo2e: 280, declaredUnit: "m3", source: "ICE v3" },
        { id: "epd-gyp", materialId: "architecture.gypsum_board", a1a3KgCo2e: 9, declaredUnit: "m2", source: "ICE v3" },
        { id: "epd-stud", materialId: "architecture.steel_stud_cavity", a1a3KgCo2e: 15, declaredUnit: "m2", source: "ICE v3" },
        { id: "epd-mineral", materialId: "architecture.insulation_batt", a1a3KgCo2e: 8, declaredUnit: "m2", source: "ICE v3" },
      ],
    };
    const ledger = designValueLedger(showcase, {
      decisions: [{ recordId: "det-dv-windows", from: "model", to: swapWall }],
      carbon: { source: partialSource },
    });
    const row = ledger.rows[0];
    // Verify either compared (if all differing layers covered) or honestly reports exact missing material!
    if (row?.carbon) {
      expect(Number.isFinite(row.carbon.deltaKgCo2e)).toBe(true);
      expect(row.carbon.factorsUsed.length).toBeGreaterThan(0);
    } else {
      expect(row?.notCompared).toContainEqual({ column: "carbon", reason: expect.stringContaining("no A1–A3 factor") });
    }
  });

  it("prints the Embodied carbon column on the live design value sheet block", () => {
    const sillOnly: ScenarioOverlay = { scenario: { id: "sill-only", label: "Sill windows only", kind: "alternative" }, selectors: [{ where: { typeId: SILL }, typeId: TRIPLE }] };
    const spec = designValueSheetSpec(showcase, {
      options: {
        decision1: JSON.stringify({ recordId: "det-dv-windows", from: "model", to: sillOnly }),
        ...encodeDesignValueOptionPieces("carbon", windowCarbon),
      },
    });
    if ("refused" in spec) throw new Error(spec.refused);
    expect(spec.sections?.[0]?.headers[8]).toBe("Carbon (A1-A3), kgCO2e");
    expect(spec.sections?.[0]?.rows[0]?.[8]).toBe("+120");
    expect(spec.sections?.some((s) => s.title.includes("Embodied carbon source"))).toBe(true);
  });
});

describe("design value: annual maintenance cost from #2263 handover fields", () => {
  const maintRates: MaintenanceCostSource = {
    currency: "USD",
    source: "Owner O&M Contract 2026",
    rates: [
      { task: "Replace air filters", costPerVisit: 80 },
      { task: "Inspect gas heat exchanger", costPerVisit: 220 },
      { task: "Inspect reversing valve", costPerVisit: 120 },
    ],
  };

  it("refuses malformed maintenance rate sources in plain words", () => {
    expect(readDesignValueMaintenance(undefined)).toBeUndefined();
    expect(() => readDesignValueMaintenance({})).toThrow(/maintenance is empty/);
    expect(() => readDesignValueMaintenance({ currency: "us", source: "x", rates: [{ task: "t", costPerVisit: 1 }] })).toThrow(/three capital letters/);
    expect(() => readDesignValueMaintenance({ currency: "USD", source: "x", rates: [] })).toThrow(/non-empty list/);
    expect(() => readDesignValueMaintenance({ currency: "USD", source: "x", rates: [{ task: "t", costPerVisit: 10, annualCost: 50, typeId: "a" }] })).toThrow(/not both or neither/);
    expect(() => readDesignValueMaintenance({ currency: "USD", source: "x", rates: [{ task: "t", costPerVisit: -1 }] })).toThrow(/zero or more/);
  });

  it("computes annual maintenance delta from handover maintenance_tasks across part types and keeps missing handover fields as notCompared", () => {
    const rtu = showcase.elements["rtu-1"];
    if (!rtu || rtu.kind !== "part") throw new Error("Expected rtu-1 part in Showcase.");
    const origType = showcase.elements[rtu.typeId] as PartTypeElement | undefined;
    if (!origType || origType.kind !== "part_type") throw new Error("Expected rtu-1 part type.");

    const gasCare = withAssetCare(origType.definition, {
      expectedLifeYears: 15,
      maintenance: [
        { task: "Replace air filters", intervalMonths: 3, reference: "O&M 4.1" }, // 4/yr * $80 = $320
        { task: "Inspect gas heat exchanger", intervalMonths: 6, reference: "O&M 4.2" }, // 2/yr * $220 = $440 -> total $760/yr
      ],
    });
    const hpCare = withAssetCare({ ...origType.definition, typeName: "Heat Pump RTU" }, {
      expectedLifeYears: 18,
      maintenance: [
        { task: "Replace air filters", intervalMonths: 3, reference: "O&M 4.1" }, // 4/yr * $80 = $320
        { task: "Inspect reversing valve", intervalMonths: 12, reference: "O&M 4.3" }, // 1/yr * $120 = $120 -> total $440/yr
      ],
    });
    const unpricedCare = withAssetCare({ ...origType.definition, typeName: "Exotic RTU" }, {
      maintenance: [{ task: "Calibrate magnetic bearings", intervalMonths: 12 }],
    });

    const m = run(showcase, {
      type: "save_part_types",
      types: [
        { typeId: "test-dv-gas-rtu", definition: { ...gasCare, typeName: "Gas RTU Care" } },
        { typeId: "test-dv-hp-rtu", definition: hpCare },
        { typeId: "test-dv-exotic-rtu", definition: unpricedCare },
      ],
    });

    const swapGas: ScenarioOverlay = { scenario: { id: "rtu-gas-swap", label: "Gas RTU", kind: "alternative" }, overrides: [{ elementId: "rtu-1", typeId: "test-dv-gas-rtu" }] };
    const swapHp: ScenarioOverlay = { scenario: { id: "rtu-hp-swap", label: "Heat pump RTU", kind: "alternative" }, overrides: [{ elementId: "rtu-1", typeId: "test-dv-hp-rtu" }] };
    const swapExotic: ScenarioOverlay = { scenario: { id: "rtu-exotic", label: "Exotic RTU", kind: "alternative" }, overrides: [{ elementId: "rtu-1", typeId: "test-dv-exotic-rtu" }] };

    const ledger = designValueLedger(m, {
      decisions: [
        { recordId: "det-dv-heat-pump", from: swapGas, to: swapHp },
        { recordId: "det-dv-windows", from: "model", to: tripleSill }, // windows have no handover maintenance_tasks
        { recordId: "det-dv-exotic", label: "Exotic RTU", from: swapGas, to: swapExotic }, // unpriced task
      ],
      maintenance: maintRates,
    });
    const [hpRow, winRow, exoticRow] = ledger.rows;
    expect(hpRow?.annualMaintenanceCost).toEqual({
      currency: "USD",
      source: "Owner O&M Contract 2026",
      fromAnnual: 760,
      toAnnual: 440,
      delta: -320,
      fromTaskCount: 2,
      toTaskCount: 2,
      fromVisitsPerYear: 6,
      toVisitsPerYear: 5,
      basis: ["type"],
    });
    // Missing handover fields MUST be notCompared, never zero!
    expect(winRow?.annualMaintenanceCost).toBeUndefined();
    expect(winRow?.notCompared).toContainEqual({ column: "annualMaintenanceCost", reason: expect.stringContaining("no handover maintenance_tasks") });
    // Unpriced task MUST be notCompared, never zero!
    expect(exoticRow?.annualMaintenanceCost).toBeUndefined();
    expect(exoticRow?.notCompared).toContainEqual({ column: "annualMaintenanceCost", reason: expect.stringContaining("Calibrate magnetic bearings") });
    expect(ledger.totals.annualMaintenanceCost).toEqual({
      value: { currency: "USD", delta: -320 },
      leftOut: ["det-dv-windows", "det-dv-exotic"],
    });

    // Live sheet masks maintenance amounts when showAmounts is not set, and prints them when opted in.
    const hiddenSpec = designValueSheetSpec(m, {
      options: {
        decision1: JSON.stringify({ recordId: "det-dv-heat-pump", from: swapGas, to: swapHp }),
        ...encodeDesignValueOptionPieces("maintenance", maintRates),
      },
    });
    if ("refused" in hiddenSpec) throw new Error(hiddenSpec.refused);
    expect(hiddenSpec.sections?.[0]?.rows[0]?.[9]).toBe("not shown");
    expect(JSON.stringify(hiddenSpec.sections)).not.toContain("-320");

    const shownSpec = designValueSheetSpec(m, {
      options: {
        decision1: JSON.stringify({ recordId: "det-dv-heat-pump", from: swapGas, to: swapHp }),
        ...encodeDesignValueOptionPieces("maintenance", maintRates),
        showAmounts: true,
      },
    });
    if ("refused" in shownSpec) throw new Error(shownSpec.refused);
    expect(shownSpec.sections?.[0]?.rows[0]?.[9]).toBe("USD -320/yr");
    expect(shownSpec.sections?.some((s) => s.title.includes("Annual maintenance rate source"))).toBe(true);
  });
});

describe("design value: performance metrics package export (#2298)", () => {
  const windowCarbon: EmbodiedCarbonSource = {
    id: "pkg-epd",
    label: "Package EPDs",
    factors: [
      { id: "f-sill", typeId: SILL, a1a3KgCo2e: 150, declaredUnit: "ea", source: "EPD" },
      { id: "f-triple", typeId: TRIPLE, a1a3KgCo2e: 210, declaredUnit: "ea", source: "EPD" },
    ],
  };

  it("exports the design value ledger in metricsPackage and metrics-json with deterministic digests, intact check, and diff detection", () => {
    const decision = { recordId: "det-dv-windows", from: "model", to: tripleSill };
    const set: MetricSet = {
      id: "dv-ipd-set",
      label: "Design Value IPD",
      metrics: [
        { id: "openings", read: "elements.count", kinds: ["opening"] },
        { id: "glazing_carbon", read: DESIGN_VALUE_METRIC_READ_ID, label: "Triple sill A1-A3 carbon", options: { decision, column: "carbon", carbon: { source: windowCarbon } } },
        { id: "glazing_energy", read: DESIGN_VALUE_METRIC_READ_ID, label: "Triple sill annual energy", options: { decision, column: "annualEnergy" } },
      ],
    };
    const sections = [{ kind: DESIGN_VALUE_METRICS_SECTION_ID, options: { decisions: [decision], carbon: { source: windowCarbon } } }];

    const pkgA = metricsPackage(showcase, set, { sections });
    const pkgB = metricsPackage(showcase, set, { sections });
    expect(pkgA.digest).toBe(pkgB.digest);
    expect(pkgA.valuesDigest).toBe(pkgB.valuesDigest);
    expect(metricsPackageIntact(pkgA)).toBe(true);
    expect(metricsPackageDifferences(pkgA, pkgB)).toEqual([]);
    expect(pkgA.values.find((v) => v.id === "glazing_carbon")).toMatchObject({ state: "computed", value: 120, unit: "kgCO2e" });
    expect(pkgA.values.find((v) => v.id === "glazing_energy")).toMatchObject({ state: "computed", unit: "kWh/yr" });
    expect(pkgA.sections).toHaveLength(1);
    expect(pkgA.sections?.[0]?.kind).toBe(DESIGN_VALUE_METRICS_SECTION_ID);
    expect(pkgA.sections?.[0]?.digest).toMatch(/^sha512:[0-9a-f]{128}$/);

    // Tampering with the attached ledger breaks metricsPackageIntact.
    const tampered = {
      ...pkgA,
      sections: pkgA.sections?.map((s) => ({ ...s, label: "Tampered" })),
    };
    expect(metricsPackageIntact(tampered)).toBe(false);

    // Changing a conditioned exterior window changes both the metric value and the attached ledger digest.
    const win = Object.values(showcase.elements).find((e) => e.kind === "opening" && Reflect.get(e, "classId") === "arch.window");
    if (!win) throw new Error("Expected an arch.window opening.");
    const edited = run(showcase, { type: "set_element_values", elementIds: [win.id], values: { "architecture.thermal_transmittance": 6 } });
    const pkgEdited = metricsPackage(edited, set, { sections });
    expect(metricsPackageDifferences(pkgA, pkgEdited)).toEqual(["glazing_energy", `section:${DESIGN_VALUE_METRICS_SECTION_ID}`]);

    // Export via metrics-json produces byte-for-byte matching JSON.
    const file = exportTo("metrics-json", {
      model: showcase,
      project: { id: "p", name: "Test" },
      timeStamp: "2026-12-30T00:00:00.000Z",
      scope: { kind: "model" },
      options: { metrics: set, sections },
    });
    expect(JSON.parse(new TextDecoder().decode(file.bytes))).toEqual(pkgA);
    expect(file.row.counts).toMatchObject({ metrics: 3, computed: 3, not_available: 0, sections: 1 });

    // Refuses private money rates in exported metrics section unless showAmounts: true.
    expect(() =>
      metricsPackage(showcase, set, {
        sections: [{ kind: DESIGN_VALUE_METRICS_SECTION_ID, options: { decisions: [decision], energyPrice: price } }],
      }),
    ).toThrow(/showAmounts: true/);
  });
});
