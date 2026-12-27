// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { savedAirflowBasis, savedAirflowIsOutOfDate, thermalLoadBag, THERMAL_WRITEBACK_CHANNELS } from "@permitzip/bim-pack-thermal";
import { asRevision, channelValueIn, DEFAULT_SETTINGS, type ModelState } from "@permitzip/bim-kernel";
import { SERVER_FEATURES } from "@permitzip/bim-sync";
import { building, defineScript, mechanical, runScript, sliceModel, units, type DesignDayLoadsSpec, type ScriptContext } from "../src";

beforeAll(() => installFirstPartyAddOns());

const SAVED = { energyplus: { basis: "calc", source: { kind: "calc", ref: "thermal:energyplus_native:1a2b" } }, typed: { source: { kind: "engineer", ref: "Owner's figure" } } } as const;
const SAVED_VALUES = thermalLoadBag({ coolingSensibleW: 9000, coolingLatentW: 1000, coolingTotalW: 10_000, heatingTotalW: 8000, supplyAirflowM3PerS: 0.9 });

async function calculate(scope: "empty" | "missing" | "room" | "none" | "wrongUnit", apply: boolean, supply: Pick<DesignDayLoadsSpec, "supplyDeltaTF" | "heatingSupplyDeltaTF" | "replaceSavedLoads"> = {}, saved?: keyof typeof SAVED, then?: (ctx: ScriptContext) => void) {
  const model: ModelState = { modelId: "load-scope", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS };
  let result: ReturnType<typeof mechanical.designDayLoads> | undefined;
  const script = defineScript({
    kind: "layout",
    reads: { all: true, calc: ["mech.thermal_design_day_loads"] },
    parameters: {},
    run(ctx) {
      if (scope !== "empty") {
        const level = building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
        building.space(ctx, {
          id: "room", level, number: "1", name: "Room",
          outline: ([[0, 0], [4000, 0], [4000, 3000], [0, 3000]] as const).map(([x, y]) => ({ x: units.mm(x), y: units.mm(y) })),
          ceilingHeight: units.mm(3000),
        });
      }
      if (saved) ctx.edit({ type: "create_load", loads: [{ id: "lp-saved", anchor: { kind: "space", id: "room" }, values: SAVED_VALUES, ...SAVED[saved] }] });
      result = mechanical.designDayLoads(ctx, { apply, ...supply, ...(scope === "missing" ? { spaceIds: ["unmatched"] } : scope === "none" ? { spaceIds: [] } : scope === "wrongUnit" ? { spaceIds: ["room"], unitId: "unknown" } : {}) });
      then?.(ctx);
      ctx.report("Load result", result.ok);
    },
  });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:scope" });
  if (!result) throw new Error("No design-day result");
  return { ...result, output };
}

it.each(["empty", "missing", "none", "wrongUnit"] as const)("rejects %s space scope even when the calculator ran", async (scope) => {
  const res = await calculate(scope, true);
  expect(res.raw.ok).toBe(true);
  expect(res.issues).toContainEqual(expect.objectContaining({ severity: "error", message: expect.stringContaining("No spaces matched") }));
  expect(res.appliedLoadPoints).toBe(0);
  expect(res.ok).toBe(false);
});

it.each([true, false])("keeps warnings non-blocking with apply=%s", async (apply) => {
  const res = await calculate("room", apply);
  expect(res.issues.some(i => i.severity === "warning")).toBe(true);
  expect(res.ok).toBe(true);
  expect(res.spaces).toHaveLength(1);
  expect(res.appliedLoadPoints).toBe(apply ? 1 : 0);
});

it("saves each room's airflow with the supply air difference it was sized with", async () => {
  const res = await calculate("room", true, { supplyDeltaTF: 15, heatingSupplyDeltaTF: 30 });
  expect(res).toMatchObject({ supplyDeltaTF: 15, heatingSupplyDeltaTF: 30 });
  const commands = res.output.kind === "edits" ? res.output.batches.flatMap((b) => b.commands) : [];
  const load = commands.flatMap((c) => (c.type === "create_load" ? c.loads : []))[0];
  if (!load?.values) throw new Error("no load was saved");
  const saved = { basis: load.basis, source: load.source, values: load.values };
  expect(savedAirflowBasis(saved)).toMatchObject({ coolingSupplyDeltaTC: 8.3333, heatingSupplyDeltaTC: 16.6667 });
  expect(savedAirflowIsOutOfDate(saved)).toBe(false);
  // The sheet reads this channel before cfm, so both carry the airflow.
  expect(channelValueIn(load.values, THERMAL_WRITEBACK_CHANNELS.supplyAirflow, "cfm")).toBeCloseTo(load.values.cfm ?? 0, 1);
  // Five degrees less difference moves a third more air for the same load.
  const usual = await calculate("room", false);
  expect(res.coolingTotalBtuh).toBe(usual.coolingTotalBtuh);
  expect(res.supplyCfm).toBeGreaterThan(usual.supplyCfm);
});


it("saves the actual default differences before display rounding", async () => {
  const result = await calculate("room", true);
  const loads = result.output.kind === "edits" ? result.output.batches.flatMap(b => b.commands).flatMap(c => c.type === "create_load" ? c.loads : []) : [];
  const saved = loads[0];
  if (!saved?.values) throw new Error("missing design-day result");
  expect(savedAirflowBasis({ basis: saved.basis, source: saved.source, values: saved.values })).toMatchObject({ coolingSupplyDeltaTC: 11.1, heatingSupplyDeltaTC: 18.9 });
});

const edits = (output: Awaited<ReturnType<typeof calculate>>["output"]) => {
  if (output.kind !== "edits") throw new Error(JSON.stringify(output));
  return output.batches.flatMap((b) => b.commands).filter((c) => c.type === "edit_load_point" || (c.type === "create_load" && c.loads[0]?.id !== "lp-saved"));
};

it.each([["energyplus", "EnergyPlus"], ["typed", "typed"]] as const)("keeps an %s room load, and replaces it only when asked", async (saved, word) => {
  const kept = await calculate("room", true, {}, saved);
  expect(kept).toMatchObject({ ok: true, appliedLoadPoints: 0, keptLoads: [{ spaceId: "room", keptLoad: saved, reason: `1 Room keeps its ${word} load.` }] });
  expect(edits(kept.output)).toEqual([]);
  // The person sees it in the preview even when the script ignores the result.
  expect(JSON.stringify(kept.output)).toContain("Rooms that kept a saved load (1)");

  const replaced = await calculate("room", true, { replaceSavedLoads: true }, saved);
  expect(replaced).toMatchObject({ appliedLoadPoints: 1, keptLoads: [] });
  expect(edits(replaced.output)).toMatchObject([{ type: "edit_load_point", loadId: "lp-saved", basis: "calc", replaceSavedLoads: true }]);
  expect(replaced.coolingTotalBtuh).toBe(kept.coolingTotalBtuh);
});

const ESTIMATE = { basis: "calc", source: { kind: "calc", ref: "thermal:ashrae_design_day_reference:mine" }, values: SAVED_VALUES } as const;

it.each(["energyplus", "typed"] as const)("refuses a script's own command that writes an estimate over an %s room load", async (saved) => {
  await expect(calculate("room", false, {}, saved, (ctx) => ctx.edit({ type: "edit_load_point", loadId: "lp-saved", ...ESTIMATE }))).rejects.toThrow("To replace it on purpose, send replaceSavedLoads: true.");
  // Nor beside it: the room would then hold two loads.
  await expect(calculate("room", false, {}, saved, (ctx) => ctx.edit({ type: "create_load", loads: [{ id: "lp-new", anchor: { kind: "space", id: "room" }, ...ESTIMATE }] }))).rejects.toThrow("A quick estimate doesn't replace it.");
  const asked = await calculate("room", false, {}, saved, (ctx) => ctx.edit({ type: "edit_load_point", loadId: "lp-saved", ...ESTIMATE, replaceSavedLoads: true }));
  expect(edits(asked.output)).toHaveLength(1);
});

it("protects the typed load even when the room also holds a quick estimate", async () => {
  const edit = (loadId: string, replaceSavedLoads = false) => calculate("room", true, {}, undefined, (ctx) => {
    ctx.edit({ type: "create_load", loads: [{ id: "lp-typed", anchor: { kind: "space", id: "room" }, values: SAVED_VALUES, ...SAVED.typed }] });
    ctx.edit({ type: "edit_load_point", loadId, ...ESTIMATE, replaceSavedLoads });
  });

  await expect(edit("lp-typed")).rejects.toThrow("1 Room keeps its typed load.");
  await expect(edit("lp:thermal:room")).resolves.toMatchObject({ ok: true });
  await expect(edit("lp-typed", true)).resolves.toMatchObject({ ok: true });
});

it("lets EnergyPlus replace an estimate, and a person change an EnergyPlus load", async () => {
  const native = await calculate("room", true, {}, undefined, (ctx) => ctx.edit({ type: "edit_load_point", loadId: "lp:thermal:room", ...SAVED.energyplus, values: SAVED_VALUES }));
  expect(edits(native.output)).toHaveLength(2);
  const typed = await calculate("room", false, {}, "energyplus", (ctx) => ctx.edit({ type: "edit_load_point", loadId: "lp-saved", basis: "lump", values: { cfm: 100 } }));
  expect(edits(typed.output)).toHaveLength(1);
});

it("saves the same estimate twice in one script without a refused edit", async () => {
  const again = await calculate("room", true, {}, undefined, (ctx) => {
    expect(mechanical.designDayLoads(ctx, { apply: true })).toMatchObject({ ok: true, appliedLoadPoints: 0, keptLoads: [] });
  });
  expect(edits(again.output)).toHaveLength(1);
});
