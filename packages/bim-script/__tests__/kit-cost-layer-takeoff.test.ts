/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** `cost.layerTakeoff` measures the working model, writes nothing, and refuses a script that read only part of it. */
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { PROTOCOL_FEATURES, serverProtocol } from "@permitzip/bim-sync";
import { building, cost, defineScript, runScript, sliceModel, units, type LayerTakeoff } from "../src";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "layers", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
/** A level and a door already in the model, so reading levels alone leaves something out. */
const model = { ...empty, elements: { L1: { id: "L1", kind: "level", version: 1, authoredRev: {}, name: "Level 1", elevationMm: 0 }, V: { id: "V", kind: "opening", version: 1, authoredRev: {}, openingType: "door", mark: "V", hostId: "none", offset: 0, width: 900, height: 2100, position: { x: 0, y: 0 } } } } as unknown as ModelState;

async function measure(reads: { all?: boolean; levels?: boolean }) {
  let got: LayerTakeoff | undefined;
  const script = defineScript({ kind: "layout", reads, parameters: {}, run(ctx) {
    const { mm } = units;
    const wall = building.wall(ctx, { level: "L1", from: { x: mm(0), y: mm(0) }, to: { x: mm(4000), y: mm(0) }, thickness: mm(268), height: mm(3000), values: { "material.layer_set": "architecture.ext_wall_cedar_rainscreen" } });
    building.door(ctx, { wall, along: mm(2000), width: mm(900), height: mm(2100), mark: "D-1" });
    got = cost.layerTakeoff(ctx, { functions: ["insulation"] });
    ctx.report("layers", got.lines);
  } });
  const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])]), values: {}, scriptHash: "sha256:layer-takeoff" });
  // The wall and its door are the only elements the script makes: the takeoff adds none.
  expect(output).toMatchObject({ kind: "edits", steps: 2 });
  return got;
}

it("measures a wall and door the script has just drawn", async () => {
  const got = await measure({ all: true });
  expect(got?.lines).toEqual([expect.objectContaining({ materialId: "architecture.batt_insulation", areaM2: expect.closeTo(12 - 1.89, 9), solidVolumeM3: expect.closeTo((12 - 1.89) * 0.14, 9) })]);
});

it("refuses a partial read, which could miss a wall's door", async () => {
  await expect(measure({ levels: true })).rejects.toThrow(/cost\.layerTakeoff needs a complete working model.*reads: \{ all: true \}/);
});

it("rejects a single string or mistyped function but accepts add-on functions", async () => {
  const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
    const read = (options: unknown) => cost.layerTakeoff(ctx, options as never);
    expect(() => read({ elementIds: "wall" })).toThrow(/elementIds must be a list/);
    expect(() => read({ functions: "insulation" })).toThrow(/functions must be a list/);
    expect(() => read({ functions: ["insulaton"] })).toThrow(/functions must be a list/);
    expect(() => read({ functions: Array(1) })).toThrow(/functions must be a list/);
    expect(() => read({ elementIds: Array(1) })).toThrow(/elementIds must be a list/);
    ctx.report("Custom layers", cost.layerTakeoff(ctx, { functions: ["custom.foil"] }).lines);
  } });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "sha256:layer-filters" });
  expect(out).toMatchObject({ report: [{ label: "Custom layers", value: [] }] });
});

it("agrees with the kernel on a wall whose layers are exactly on the tolerance limit", async () => {
  const set = (last: number) => ({ type: "material_layer_set" as const, id: "project.exact", name: "Exact", layers: [
    { materialId: "architecture.batt_insulation", thicknessMm: 11.3, function: "finish" as const },
    { materialId: "architecture.batt_insulation", thicknessMm: 128.3, function: "insulation" as const },
    { materialId: "architecture.batt_insulation", thicknessMm: last, function: "structure" as const },
  ] });
  const run = async (last: number) => {
    let got: LayerTakeoff | undefined;
    const script = defineScript({ kind: "layout", reads: { all: true }, parameters: {}, run(ctx) {
      const { mm } = units;
      ctx.edit({ type: "save_catalog_entry", entry: set(last) });
      building.wall(ctx, { level: "L1", from: { x: mm(0), y: mm(0) }, to: { x: mm(5000), y: mm(0) }, thickness: mm(200), height: mm(3000), values: { "material.layer_set": "project.exact" } });
      got = cost.layerTakeoff(ctx);
      ctx.report("layers", got.lines);
    } });
    await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], [...new Set([...Object.values(PROTOCOL_FEATURES), ...serverProtocol().features])]), values: {}, scriptHash: "sha256:layer-exact" });
    return got!;
  };
  const exact = await run(70.4);
  expect(exact.thicknessMismatch).toEqual([]);
  expect(exact.lines.every((l) => l.layersFit && l.nominalVolumeM3 !== null)).toBe(true);
  const past = await run(70.401);
  expect(past.thicknessMismatch).toHaveLength(1);
  expect(past.lines.every((l) => !l.layersFit && l.nominalVolumeM3 === null)).toBe(true);
});
