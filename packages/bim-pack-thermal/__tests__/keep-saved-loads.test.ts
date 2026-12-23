// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * A quick estimate never replaces an EnergyPlus or typed room load unless the
 * person asks for it. EnergyPlus may still replace an estimate.
 */
import { asElementId, asRevision, DEFAULT_SETTINGS, executeCommand, withUpgradePolicy, type Command, type LoadPointElement, type ModelState } from "@permitzip/bim-kernel";
import { AnalyticalDesignDaySolver, planThermalLoadWriteback, thermalLoadBag, type ThermalSolveResult, type ThermalWritebackOptions } from "../src";

const ROOMS = ["a", "b", "c"].map(asElementId);

function apply(model: ModelState, commands: readonly Command[]): ModelState {
  return commands.reduce((m, command) => {
    const result = withUpgradePolicy(() => true, () => executeCommand(m, command));
    if (!result.ok) throw new Error(result.error.message);
    return result.model;
  }, model);
}

function threeRooms(): ModelState {
  const levelId = asElementId("L1");
  return apply({ modelId: "keep-loads", revision: asRevision(0), elements: {}, connections: [], settings: DEFAULT_SETTINGS }, [
    { type: "create_level", levelId, name: "Level 1", elevationMm: 0 },
    {
      type: "create_space",
      spaces: ROOMS.map((spaceId, i) => ({
        spaceId, levelId, number: `10${i + 1}`, name: "Office", ceilingHeightMm: 3000,
        outline: [{ x: i * 5000, y: 0 }, { x: i * 5000 + 4000, y: 0 }, { x: i * 5000 + 4000, y: 4000 }, { x: i * 5000, y: 4000 }],
      })),
    },
  ]);
}

const VALUES = thermalLoadBag({ coolingSensibleW: 9000, coolingLatentW: 1000, coolingTotalW: 10_000, heatingTotalW: 8000, supplyAirflowM3PerS: 0.9 });

function saveLoad(model: ModelState, spaceId: string, over: Partial<Extract<Command, { type: "create_load" }>["loads"][number]>, id = `lp-${spaceId}`): ModelState {
  return apply(model, [{ type: "create_load", loads: [{ id, anchor: { kind: "space", id: spaceId }, values: VALUES, ...over }] }]);
}

const calc = (ref: string) => ({ basis: "calc" as const, source: { kind: "calc" as const, ref } });
const NATIVE = calc("thermal:energyplus_native:1a2b");
const load = (model: ModelState, id: string) => model.elements[id] as LoadPointElement;

async function plan(model: ModelState, opts?: ThermalWritebackOptions, over: Partial<ThermalSolveResult> = {}) {
  return planThermalLoadWriteback(model, { ...(await new AnalyticalDesignDaySolver().solve({ model })), ...over }, opts);
}

describe("a quick estimate and the loads already saved", () => {
  it("keeps an EnergyPlus load and a typed load, saves the other room and says why", async () => {
    const model = saveLoad(saveLoad(threeRooms(), "a", NATIVE), "b", { source: { kind: "engineer", ref: "Owner's figure" } });
    const { commands, skipped } = await plan(model);
    expect(commands).toHaveLength(1);
    expect(commands[0]).toMatchObject({ type: "create_load", loads: [{ anchor: { id: "c" } }] });
    expect(skipped).toEqual([
      { spaceId: "a", keptLoad: "energyplus", reason: "101 Office keeps its EnergyPlus load." },
      { spaceId: "b", keptLoad: "typed", reason: "102 Office keeps its typed load." },
    ]);
    const after = apply(model, commands);
    expect(load(after, "lp-a")).toEqual(load(model, "lp-a"));
    expect(load(after, "lp-b")).toEqual(load(model, "lp-b"));
  });

  it("replaces both in place when asked, so no room holds two loads", async () => {
    const model = saveLoad(saveLoad(threeRooms(), "a", NATIVE), "b", {});
    const { commands, skipped } = await plan(model, { replaceSavedLoads: true });
    expect(skipped).toEqual([]);
    const after = apply(model, commands);
    const loads = Object.values(after.elements).filter((e): e is LoadPointElement => e.kind === "load_point");
    expect(loads).toHaveLength(3);
    for (const l of loads) expect(l).toMatchObject({ basis: "calc", source: { ref: expect.stringMatching(/^thermal:ashrae_design_day_reference:/) } });
  });

  it("keeps a calculated load a person typed over", async () => {
    const first = await plan(threeRooms());
    const saved = apply(threeRooms(), first.commands);
    const id = Object.values(saved.elements).find((e) => e.kind === "load_point" && e.anchor?.kind === "space" && e.anchor.id === "a")?.id ?? "";
    // What the Spaces panel sends when a person changes a load by hand.
    const typed = apply(saved, [{ type: "edit_load_point", loadId: id, basis: "lump", values: { cfm: 500 } }]);
    const again = await plan(typed);
    expect(again.skipped).toEqual([{ spaceId: "a", keptLoad: "typed", reason: "101 Office keeps its typed load." }]);
    expect(again.commands).not.toContainEqual(expect.objectContaining({ loadId: id }));
    expect(load(apply(typed, again.commands), id)).toEqual(load(typed, id));
  });

  it("still updates its own earlier estimate beside a gain a person or another calculation added", async () => {
    let model = saveLoad(threeRooms(), "a", calc("thermal-loads:summer"));
    model = saveLoad(model, "a", {}, "lp-typed");
    model = saveLoad(model, "b", calc("equipment:test"));
    const { commands, skipped } = await plan(model);
    expect(skipped).toEqual([]);
    expect(commands).toContainEqual(expect.objectContaining({ type: "edit_load_point", loadId: "lp-a" }));
    expect(load(apply(model, commands), "lp-typed")).toEqual(load(model, "lp-typed"));
  });

  it("does not choose between two typed loads", async () => {
    const model = saveLoad(saveLoad(threeRooms(), "a", {}), "a", {}, "lp-second");
    expect((await plan(model, { replaceSavedLoads: true })).skipped).toEqual([
      { spaceId: "a", keptLoad: "typed", reason: "101 Office keeps its 2 typed loads. Combine them or remove them before you replace them with an estimate." },
    ]);
  });

  it("does not stop EnergyPlus from replacing an estimate or an earlier EnergyPlus load", async () => {
    const model = saveLoad(saveLoad(threeRooms(), "a", calc("thermal-loads:summer")), "b", NATIVE);
    const { commands, skipped } = await plan(model, {}, { engine: "energyplus_native", inputFingerprint: "9f9f" });
    expect(skipped).toEqual([]);
    expect(commands).toEqual(expect.arrayContaining(["lp-a", "lp-b"].map((loadId) => expect.objectContaining({ type: "edit_load_point", loadId }))));
    expect(load(apply(model, commands), "lp-a").source?.ref).toBe("thermal:energyplus_native:9f9f");
  });
});
