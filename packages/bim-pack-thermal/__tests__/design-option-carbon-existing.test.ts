// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { compareDesignOptionModels, compareDesignOptions, type DesignOptionCarbonFactor } from "../src";

beforeAll(() => {
  installFirstPartyAddOns();
});

function run(m: ModelState, c: Record<string, unknown>): ModelState {
  const r = withUpgradePolicy(() => true, () => executeCommand(m, c as unknown as Command));
  if (!r.ok) throw new Error(r.error.message);
  return r.model;
}

const rect = (x: number) => [{ x, y: 0 }, { x: x + 10_000, y: 0 }, { x: x + 10_000, y: 10_000 }, { x, y: 10_000 }];
const SLABS = ["new", "stays", "goes"];
const layer = (id: string, materialId: string) => ({ type: "material_layer_set", id, name: id, layers: [{ materialId, thicknessMm: 200, function: "structure" }] });

/** Three equal 100 m² slabs, 20 m³ and 7,200 kgCO2e each at 0.15 per kg. */
function threeSlabs(): ModelState {
  let m: ModelState = { modelId: "c", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  m = run(m, { type: "create_level", levelId: "L1", name: "Level 1", elevationMm: 0 });
  for (const [id, densityKgPerM3] of [["project.conc", 2400], ["project.light", 1200], ["project.unrated", 2400], ["project.no_density", undefined]] as const) {
    m = run(m, { type: "save_catalog_entry", entry: { type: "material", id, name: id, color: "#999999", ...(densityKgPerM3 ? { densityKgPerM3 } : {}) } });
    m = run(m, { type: "save_catalog_entry", entry: layer(`${id}_set`, id) });
  }
  SLABS.forEach((elementId, i) => {
    m = run(m, { type: "create_element", elementId, kind: "slab", levelId: "L1", placement: { kind: "area", outline: rect(i * 20_000) }, size: { thicknessMm: 200 }, values: { "material.layer_set": "project.conc_set" } });
  });
  return m;
}
const phase = (m: ModelState, ids: readonly string[], phases: Record<string, unknown>) => run(m, { type: "set_element_phases", ids, ...phases });
const existing = (m: ModelState, ...ids: string[]) => phase(m, ids, { phaseCreated: "phase-existing" });

const withSet = (m: ModelState, elementId: string, set: string) => run(m, { type: "set_element_values", elementIds: [elementId], values: { "material.layer_set": set } });

const layerFactors: DesignOptionCarbonFactor[] = ["project.conc", "project.light", "project.no_density"].map((materialId) => ({ materialId, per: "kg", kgCo2ePerUnit: 0.15, source: "Made up" }));
const countFactors: DesignOptionCarbonFactor[] = [{ classId: "arch.slab", measure: "qto.area", per: "m2", kgCo2ePerUnit: 10, source: "Made up" }];
const layers = { metrics: ["carbon" as const], carbon: { source: { id: "layers", factors: layerFactors } } };
const relayer = (elementId: string, set: string) => ({ scenario: { id: `${elementId}-relayered`, label: "Other slab", kind: "alternative" }, overrides: [{ elementId, values: { "material.layer_set": set } }] });
/** The model as a saved option, as an option copy or branch is compared. */
const asOption = (base: ModelState, model: ModelState, changedIds: readonly string[], input: Parameters<typeof compareDesignOptionModels>[2] = layers) =>
  compareDesignOptionModels(base, [{ id: "opt", label: "Option", model, changedIds: [...changedIds] as never }], input);

describe("design options: embodied carbon and what was there before the job", () => {
  it("counts only the slab the job builds, on every row, and says how many it leaves out", () => {
    const allNew = compareDesignOptions(threeSlabs(), { options: [relayer("new", "project.light_set")], ...layers });
    expect(allNew.baseline.carbon).toMatchObject({ totalKgCo2e: 21_600 });
    expect(allNew.baseline.carbon).not.toHaveProperty("existingElementCount");
    expect(allNew.warnings).toEqual([]);

    const m = existing(threeSlabs(), "stays", "goes");
    const cmp = compareDesignOptions(m, { options: [relayer("new", "project.light_set")], ...layers });
    expect(cmp.baseline.carbon).toMatchObject({ totalKgCo2e: 7_200, existingElementCount: 2, coverage: { status: "complete" } });
    expect(cmp.baseline.carbon?.lines.map((l) => l.elementCount)).toEqual([1]);
    expect(cmp.rows[0]?.carbon).toMatchObject({ totalKgCo2e: 3_600, deltaKgCo2e: -3_600, existingElementCount: 2 });
    expect(cmp.warnings).toEqual(["Embodied carbon leaves out 2 elements that were there before the job."]);
    // Taking an existing slab out makes nothing either.
    const demolished = phase(m, ["goes"], { phaseDemolished: "phase-new" });
    expect(compareDesignOptions(demolished, { options: [relayer("new", "project.light_set")], ...layers }).baseline.carbon).toEqual(cmp.baseline.carbon);
  });

  it("leaves existing elements out of takeoff factors too", () => {
    const base = threeSlabs();
    const input = { metrics: ["carbon" as const], carbon: { source: { id: "areas", factors: countFactors } } };
    const full = asOption(base, base, [], input).baseline.carbon;
    const part = existing(base, "stays", "goes");
    const cmp = asOption(part, part, [], input).baseline.carbon;
    expect(full?.totalKgCo2e).toBe(3_000);
    expect(cmp).toMatchObject({ totalKgCo2e: 1_000, existingElementCount: 2 });
  });

  it("does not ask for a factor for an existing slab, or report a change to one as carbon", () => {
    const m = existing(threeSlabs(), "stays", "goes");
    const cmp = compareDesignOptions(m, { options: [relayer("stays", "project.unrated_set"), relayer("goes", "project.light_set")], ...layers });
    for (const r of cmp.rows) expect(r.carbon).toMatchObject({ deltaKgCo2e: 0, missingCount: 0, coverage: { status: "complete" } });
    // Only elements the source has a factor for are counted as left out.
    expect(cmp.rows.map((r) => r.carbon?.existingElementCount)).toEqual([1, 2]);
  });

  it("compares an option that keeps a slab the baseline builds, and the reverse", () => {
    const base = threeSlabs();
    const keep = existing(base, "stays");
    const kept = asOption(base, keep, ["stays"]);
    expect(kept.rows[0]?.notCompared).toEqual([]);
    expect(kept.rows[0]?.carbon).toMatchObject({ totalKgCo2e: 14_400, deltaKgCo2e: -7_200, existingElementCount: 1 });
    expect(kept.rankedBy.carbon).toEqual(["opt", "baseline"]);
    expect(kept.warnings).toEqual(["Embodied carbon leaves out up to 1 element that was there before the job."]);
    expect(asOption(keep, base, ["stays"]).rows[0]?.carbon).toMatchObject({ totalKgCo2e: 21_600, deltaKgCo2e: 7_200 });
    // Keeping all of it is a known zero.
    expect(asOption(base, existing(base, ...SLABS), SLABS).rows[0]?.carbon).toMatchObject({ totalKgCo2e: 0, deltaKgCo2e: -21_600, coverage: { status: "complete" } });
  });

  it("compares rebuilding against keeping everything, in both directions", () => {
    const all = threeSlabs();
    const keep = existing(all, ...SLABS);
    const rebuild = asOption(keep, all, SLABS);
    expect(rebuild.baseline.carbon).toMatchObject({ totalKgCo2e: 0, existingElementCount: 3, coverage: { status: "complete" } });
    expect(rebuild.rows[0]?.carbon).toMatchObject({ totalKgCo2e: 21_600, deltaKgCo2e: 21_600 });
    expect(rebuild.rankedBy.carbon).toEqual(["baseline", "opt"]);

    const one = existing(all, "stays", "goes");
    const byArea = asOption(keep, one, ["new"], { metrics: ["carbon"], carbon: { source: { id: "areas", factors: countFactors } } });
    expect(byArea.baseline.carbon?.totalKgCo2e).toBe(0);
    expect(byArea.rows[0]?.carbon).toMatchObject({ totalKgCo2e: 1_000, deltaKgCo2e: 1_000 });
  });

  it("doesn't call unfactored work a zero baseline when the option rebuilds another slab", () => {
    const all = withSet(threeSlabs(), "new", "project.unrated_set");
    const keep = existing(all, "stays", "goes");
    const out = asOption(keep, all, ["stays", "goes"]);
    expect(out.baseline.carbon).toBeUndefined();
    expect(out.rows[0]?.carbon).toBeUndefined();
  });

  it("still catches a swap to unfactored work beside a kept slab", () => {
    const base = threeSlabs();
    const both = withSet(existing(base, "stays"), "goes", "project.unrated_set");
    const cmp = asOption(base, both, ["stays", "goes"]);
    expect(cmp.rows[0]?.carbon).toBeUndefined();
    expect(cmp.rows[0]?.notCompared).toEqual([{ metric: "carbon", reason: expect.stringMatching(/can't factor/) }]);
  });

  it("is not compared when the kept slab is one the source can't factor", () => {
    let base = threeSlabs();
    for (const elementId of ["stays", "goes"]) base = withSet(base, elementId, "project.no_density_set");
    const cmp = asOption(base, existing(base, "stays"), ["stays"]);
    expect(cmp.baseline.carbon).toMatchObject({ totalKgCo2e: 7_200 });
    expect(cmp.rows[0]?.carbon).toBeUndefined();
    expect(cmp.rows[0]?.notCompared).toEqual([{ metric: "carbon", reason: expect.stringMatching(/changes whether the job builds 1 element\(s\).*\(stays\)/) }]);
  });

  it("says so when the job builds nothing the source factors", () => {
    const m = existing(threeSlabs(), ...SLABS);
    const cmp = compareDesignOptions(m, { options: [relayer("new", "project.light_set")], ...layers });
    for (const r of [cmp.baseline, ...cmp.rows]) {
      expect(r.carbon).toBeUndefined();
      expect(r.notCompared).toEqual([{ metric: "carbon", reason: expect.stringMatching(/there before the job/) }]);
    }
  });
});
