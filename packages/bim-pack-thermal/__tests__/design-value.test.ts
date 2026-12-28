// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { withShowcaseFixture } from "../../bim-first-party/testing/showcase";
import { executeCommand, withUpgradePolicy, type CostSourceDef, type ModelState, type ScenarioOverlay } from "@permitzip/bim-kernel";
import { parseAnnualEnergyResults } from "../src/epjson/annual-and-scenarios";
import { compareDesignOptions, designValueLedger, designValueSheetSpec, readDesignValueDecisions, readDesignValueEnergyPrice, simplePayback } from "../src";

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
    expect(row.notCompared).toEqual([{ column: "carbon", reason: expect.stringContaining("#2147") }]);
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
    expect(hp?.notCompared.map((n) => n.column)).toEqual(["annualEnergy", "annualEnergyCost", "payback", "carbon"]);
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
