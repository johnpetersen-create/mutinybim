// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import {
  DEFAULT_SETTINGS,
  executeCommand,
  metricsPackage,
  withUpgradePolicy,
  type Command,
  type CostSourceDef,
  type EmbodiedCarbonSource,
  type MetricSet,
  type ModelState,
  type Revision,
  type ScenarioOverlay,
} from "@permitzip/bim-kernel";
import { DESIGN_VALUE_METRIC_READ_ID, designValueLedger, designValueSheetSpec, encodeDesignValueOptionPieces, type DesignValueRow } from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});

function run(m: ModelState, c: Record<string, unknown>): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

const SLABS = ["new", "stays", "goes"];

/** Three equal 100 m² slabs, 200 mm thick: 20 m³ each, 7,200 kgCO2e in concrete at 0.15 per kg. */
function threeSlabs(): ModelState {
  let m: ModelState = { modelId: "design-value-existing", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  for (const [id, densityKgPerM3] of [["project.conc", 2400], ["project.light", 1200], ["project.unrated", 2400]] as const) {
    m = run(m, { type: "save_catalog_entry", entry: { type: "material", id, name: id, color: "#999999", densityKgPerM3 } });
    m = run(m, { type: "save_catalog_entry", entry: { type: "material_layer_set", id: `${id}_set`, name: id, layers: [{ materialId: id, thicknessMm: 200, function: "structure" }] } });
  }
  SLABS.forEach((elementId, i) => {
    const x = i * 20_000;
    const outline = [{ x, y: 0 }, { x: x + 10_000, y: 0 }, { x: x + 10_000, y: 10_000 }, { x, y: 10_000 }];
    m = run(m, { type: "create_element", elementId, kind: "slab", levelId: "L1", placement: { kind: "area", outline }, size: { thicknessMm: 200 }, values: { "material.layer_set": "project.conc_set" } });
  });
  return m;
}

/** One slab the job builds, one that stays from before it, one it demolishes. */
function renovation(): ModelState {
  const m = run(threeSlabs(), { type: "set_element_phases", ids: ["stays", "goes"], phaseCreated: "phase-existing" });
  return run(m, { type: "set_element_phases", ids: ["goes"], phaseDemolished: "phase-new" });
}

const source: EmbodiedCarbonSource = {
  id: "made-up",
  label: "Made up",
  factors: ["project.conc", "project.light"].map((materialId) => ({ id: materialId, materialId, a1a3KgCo2e: 0.15, declaredUnit: "kg", source: "Made up" })),
};
const book: CostSourceDef = {
  id: "made-up-book",
  party: { kind: "owner", id: "owner-1", label: "Owner" },
  basis: "estimate",
  currency: "USD",
  effectiveDate: "2026-12-01",
  visibility: { kind: "party_only" },
  rates: () => [{ classId: "arch.slab", unitRate: { minor: 100, currency: "USD" }, measure: "qto.area", per: "m2", provenance: { ownedBy: { party: "owner-1" }, source: "made-up-book", date: "2026-12-01" } }],
};

const relayer = (id: string, slabs: readonly string[], set = "project.light_set"): ScenarioOverlay => ({ scenario: { id, label: id, kind: "alternative" }, overrides: slabs.map((elementId) => ({ elementId, values: { "material.layer_set": set } })) });
const decide = (id: string, slabs: readonly string[], set?: string) => ({ recordId: id, label: id, from: "model", to: relayer(id, slabs, set) });
const ledgerOf = (m: ModelState, ...decisions: ReturnType<typeof decide>[]) => designValueLedger(m, { decisions, carbon: { source }, cost: { source: book } });
const carbonWarnings = (l: ReturnType<typeof designValueLedger>) => l.warnings.filter((w) => w.includes("embodied carbon"));
const figures = (r: DesignValueRow | undefined) => [r?.carbon?.fromKgCo2e, r?.carbon?.toKgCo2e, r?.carbon?.deltaKgCo2e, r?.carbon?.existingElementCount];

describe("design value: embodied carbon and what was there before the job", () => {
  it("counts only the slab the job builds, as first cost does, and says how many it leaves out", () => {
    const ledger = ledgerOf(renovation(), decide("all", SLABS));
    expect(figures(ledger.rows[0])).toEqual([7_200, 3_600, -3_600, 2]);
    expect(ledger.rows[0]?.carbon).toMatchObject({ coverage: "complete", factoredCount: 1, unfactoredCount: 0 });
    // One 100 m² slab at 1.00 per m².
    expect(ledger.rows[0]?.firstCost?.fromMinor).toBe(10_000);
    expect(ledger.totals.carbon.value?.deltaKgCo2e).toBe(-3_600);
    expect(carbonWarnings(ledger)).toEqual(['Decision "all" embodied carbon leaves out 2 changed elements that were there before the job.']);
  });

  it("changes nothing for a job with no existing work", () => {
    const ledger = ledgerOf(threeSlabs(), decide("all", SLABS));
    expect(figures(ledger.rows[0])).toEqual([21_600, 10_800, -10_800, undefined]);
    expect(ledger.rows[0]?.carbon).not.toHaveProperty("existingElementCount");
    expect(carbonWarnings(ledger)).toEqual([]);
  });

  it("reads no carbon change for a decision only about what was already there", () => {
    const ledger = ledgerOf(renovation(), decide("old", ["stays"]), decide("new", ["new"]));
    expect(ledger.rows.map(figures)).toEqual([[0, 0, 0, 1], [7_200, 3_600, -3_600, undefined]]);
    expect(ledger.totals.carbon).toEqual({ value: { deltaKgCo2e: -3_600, coverage: "complete", partialRows: [] }, leftOut: [] });
    expect(carbonWarnings(ledger)).toEqual(['Decision "old" embodied carbon leaves out 1 changed element that was there before the job.']);
  });

  it("asks for no factor for an existing slab, and still asks for one for a new slab", () => {
    const ledger = ledgerOf(renovation(), decide("old", ["stays"], "project.unrated_set"), decide("new", ["new", "goes"], "project.unrated_set"));
    expect(ledger.rows[0]?.carbon).toMatchObject({ deltaKgCo2e: 0, coverage: "complete", unfactored: [] });
    expect(ledger.rows[1]?.carbon).toBeUndefined();
    const reason = ledger.rows[1]?.notCompared.find((n) => n.column === "carbon")?.reason;
    expect(reason).toContain('no A1–A3 factor for material "project.unrated"');
  });

  it("compares two alternatives over the same slabs by the new one alone", () => {
    const ledger = designValueLedger(renovation(), { decisions: [{ recordId: "d", from: relayer("light", SLABS), to: relayer("heavy", SLABS, "project.conc_set") }], carbon: { source } });
    expect(figures(ledger.rows[0])).toEqual([3_600, 7_200, 3_600, 2]);
  });

  it("still counts a slab the job builds and then takes out", () => {
    const m = run(renovation(), { type: "set_element_phases", ids: ["new"], phaseDemolished: "phase-new" });
    expect(figures(ledgerOf(m, decide("all", SLABS)).rows[0])).toEqual([7_200, 3_600, -3_600, 2]);
  });

  it("says so on the sheet and in the metrics package", () => {
    const options = { decision1: JSON.stringify(decide("all", SLABS)), decision2: JSON.stringify(decide("old", ["stays"])), ...encodeDesignValueOptionPieces("carbon", source) };
    const spec = designValueSheetSpec(renovation(), { options } as never);
    if ("refused" in spec) throw new Error(spec.refused);
    const sections = spec.sections ?? [];
    expect(sections[0]?.rows.map((r) => r[8])).toEqual(["-3,600", "0", "-3,600"]);
    expect(sections.find((s) => s.title.startsWith("Embodied carbon source"))?.rows.map((r) => r[2])).toEqual(["100% factored, 2 existing left out", "nothing new to factor (1 existing left out)"]);
    const set: MetricSet = { id: "s", metrics: [{ id: "c", read: DESIGN_VALUE_METRIC_READ_ID, options: { decision: decide("all", SLABS), column: "carbon", carbon: { source } } }] } as never;
    expect(metricsPackage(renovation(), set).values[0]).toMatchObject({ state: "computed", value: -3_600, source: expect.stringContaining("(complete, 2 existing left out)") });
  });
});
