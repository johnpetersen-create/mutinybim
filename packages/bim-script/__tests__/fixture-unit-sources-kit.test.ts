// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { defineScript, equipment, building, plumbing, runScript, sliceModel, units, type FixtureUnitsSpec, type ScriptDefinition, type ScriptOutput } from "@permitzip/bim-script";
import { serverProtocol } from "@permitzip/bim-sync";
import { searchReference } from "../src/reference";
import example from "../examples/fixture-unit-sources";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "fixture-units-kit", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function run(script: ScriptDefinition): Promise<ScriptOutput> {
  const slice = sliceModel(empty, script.manifest.reads, [], serverProtocol().features);
  return withUpgradePolicy(() => true, () => runScript(script, { slice, values: { sheet: "P-148" }, scriptHash: "sha256:fixture-units-kit" }));
}
const SOURCE = { document: "Example fixture list", edition: "Rev A", method: "public use", table: "Sheet 2" };

describe("plumbing.setFixtureUnits and plumbing.fixtureUnitSources", () => {
  it.each(["fixture unit source", "where do the WSFU values come from"])("is found by %s", (query) => {
    expect(searchReference(query, 6).map((h) => h.name).join(" ")).toContain("plumbing.fixtureUnitSources");
  });

  it("runs its example: stated, set on one fixture, and not stated", async () => {
    const [counts, drains] = ((await run(example)).report ?? []).map((r) => r.value);
    expect(counts).toEqual({ stated: 11, override: 1, stale: 0, not_stated: 3 });
    expect(drains).toMatchObject([{ mark: "L-S1", dfu: 1, status: "stated" }, { mark: "L-S2", status: "stated" }, { mark: "L-S3", dfu: 2, status: "override", source: "Set on this fixture (engineer: Example: serves a hair wash)" }, { mark: "WC-S1", status: "not_stated", source: "Not stated" }]);
  });

  it("keeps a value it wasn't given, without claiming the source for it", async () => {
    const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      const level = building.level(ctx, { name: "L", elevation: units.ft(0) });
      const lav = equipment.place(ctx, { level, type: "builtin:plumbing-lavatory@1", at: { x: units.ft(0), y: units.ft(0) }, mark: "L-1" });
      plumbing.setFixtureUnits(ctx, { connectionType: "LAV", supply: { total: 3, source: SOURCE } });
      ctx.report("values", plumbing.fixtureUnitSources(ctx, [lav]).rows[0]?.values);
    } });
    const [values] = ((await run(script)).report ?? []).map((r) => r.value);
    expect(values).toMatchObject({ wsfu_total: { value: 3, status: "stated" }, wsfu_cold: { value: 1.5, status: "not_stated" }, dfu: { value: 1, status: "not_stated" } });
  });

  it("refuses in plain words", async () => {
    const asking = (spec: unknown) => defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      const level = building.level(ctx, { name: "L", elevation: units.ft(0) });
      equipment.place(ctx, { level, type: "builtin:plumbing-lavatory@1", at: { x: units.ft(0), y: units.ft(0) }, mark: "L-1" });
      plumbing.setFixtureUnits(ctx, spec as FixtureUnitsSpec);
    } });
    await expect(run(asking({ connectionType: "LAV" }))).rejects.toThrow(/supply, drainage or both/);
    await expect(run(asking({ connectionType: "LAV", drainage: { dfu: 1 } }))).rejects.toThrow(/say where the drainage/);
    await expect(run(asking({ connectionType: "LAV", supply: { source: SOURCE } }))).rejects.toThrow(/at least one water supply/);
    await expect(run(asking({ connectionType: "LAV", drainage: { dfu: 1, source: { ...SOURCE, page: "4" } } }))).rejects.toThrow(/page/);
    await expect(run(asking({ connectionType: "LAV", drainage: { dfu: 1, source: { ...SOURCE, table: "A | B" } } }))).rejects.toThrow(/Drainage fixture unit source/);
    await expect(run(asking({ connectionType: "ZZ", drainage: { dfu: 1, source: SOURCE } }))).rejects.toThrow(/no connection type "ZZ"/);
  });
});
