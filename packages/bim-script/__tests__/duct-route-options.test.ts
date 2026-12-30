/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { createShowcaseDemoModel } from "@permitzip/bim-first-party/seed";
import { defineScript, mechanical, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { twoLevels } from "../../bim-kernel/__tests__/a13a-fixtures";

installFirstPartyAddOns();

it("prices only clear detours, keeps the geometry rank and stages nothing", async () => {
  const model = createShowcaseDemoModel("duct-detours");
  const script = defineScript({
    kind: "route", reads: { all: true, linked: true }, parameters: {},
    run(ctx) {
      const spec = {
        search: { run: "s627-square-s1", clearance: units.in(1) },
        cfm: 60, equivalentLengthPerBend: units.ft(10),
        costs: { perFt: 22, perBend: 65, perHole: 30 }, rankBy: "cost" as const,
      };
      const report = mechanical.compareDuctRoutes(ctx, spec);
      expect(report.search.status).toBe("found");
      expect(report.options.length).toBeGreaterThan(0);
      let previous = 0;
      for (const o of report.options) {
        expect(o.route.rank).not.toBeNull();
        expect(o.route.reasons).toEqual([]);
        expect(o.estimatedCost).toBeGreaterThanOrEqual(previous);
        previous = o.estimatedCost;
        expect(o.estimatedCost).toBeCloseTo(o.lengthFt * 22 + o.route.bends * 65 + o.route.holes * 30);
        expect(o.estimatedLossInWc).toBeCloseTo(report.frictionInPer100Ft * (o.lengthFt + 10 * o.route.bends) / 100, 6);
      }
      expect(() => mechanical.compareDuctRoutes(ctx, { ...spec, cfm: -1 })).toThrow(/CFM/);
      expect(() => mechanical.compareDuctRoutes(ctx, { ...spec, search: { ...spec.search, run: "s627-low-s1" } })).toThrow(/duct segment/);
      ctx.report("Options", report.options.length);
    },
  });
  const result = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "duct-detours" });
  expect(result).toMatchObject({ kind: "edits", batches: [] });
}, 90000);

// No framing or obstacles. A local "not needed" still has to disclose what the host could not read.
async function onClearDuct(body: (ctx: ScriptContext) => void) {
  const m = twoLevels();
  m.ok({
    type: "route_run", idPrefix: "trial", levelId: "L1", domain: "duct",
    system: { id: "supply", name: "SA", kind: "supply_air" }, size: { shape: "rect", width: 101.6, height: 101.6 },
    elevationMm: 2100, points: [{ x: 0, y: 0 }, { x: 3000, y: 0 }],
  });
  const script = defineScript({ kind: "route", reads: { all: true, linked: true }, parameters: {}, run(ctx) {
    body(ctx);
    ctx.report("Checked", true);
  } });
  const slice = sliceModel(m.head, script.manifest.reads, [], SERVER_FEATURES, {}, {
    linkedIncomplete: true, linkedUnread: ["Unloaded shell"], linkedSources: [
      { modelId: "arch", linkId: "east", label: "East", elements: [
        { globalId: "C1", name: "Column", ifcClass: "IFCCOLUMN", kind: "column", box: [-9000, -300, 0, -8600, 100, 3600] },
      ] },
      { modelId: "arch", linkId: "west", label: "West", elements: [] },
    ],
  });
  const result = await runScript(script, { slice, values: {}, scriptHash: "clear-duct" });
  expect(result).toMatchObject({ kind: "edits", batches: [] });
}

const trial = {
  search: { run: "trial-s1", clearance: units.in(1) }, cfm: 60, equivalentLengthPerBend: units.ft(10),
  costs: { perFt: 22, perBend: 65, perHole: 30 }, rankBy: "pressure" as const,
};

it("discloses missing links and each unread placement on a locally clear duct", async () => {
  await onClearDuct((ctx) => {
    const report = mechanical.compareDuctRoutes(ctx, trial);
    expect(report.search.status).toBe("not_needed");
    expect(report.options).toEqual([]);
    const limits = report.search.notChecked.join(" ");
    expect(limits).toContain("Unloaded shell");
    expect(limits).toContain("West (west)");
    expect(limits).not.toContain("East");
  });
});

it("refuses unsupported pricing inputs even when there are no detours", async () => {
  await onClearDuct((ctx) => {
    const rates = { ...trial.costs, perDamper: 75 };
    const limit = { ...trial, maxLossInWc: 0.1 };
    expect(() => mechanical.compareDuctRoutes(ctx, { ...trial, costs: rates })).toThrow(/perDamper/);
    expect(() => mechanical.compareDuctRoutes(ctx, limit)).toThrow(/maxLossInWc/);
  });
});

it("refuses overflowing duct friction even when there are no detours", async () => {
  await onClearDuct((ctx) => {
    expect(() => mechanical.compareDuctRoutes(ctx, { ...trial, cfm: Number.MAX_VALUE })).toThrow(/friction/i);
  });
});

it("names a misspelt required airflow or rate before reading the duct", () => {
  const ctx = { edit: () => undefined, id: () => "x", report: () => undefined } as unknown as ScriptContext;
  const compare = (spec: unknown) => () => mechanical.compareDuctRoutes(ctx, spec as typeof trial);
  expect(compare({ cmf: 60 })).toThrow(/"cmf".*"cfm"/);
  expect(compare({ ...trial, costs: { perTf: 22, perBend: 65, perHole: 30 } })).toThrow(/"perTf".*"perFt"/);
  expect(compare(null)).toThrow(/positive design CFM/);
  expect(compare({ ...trial, costs: null })).toThrow(/non-negative costs/);
});
