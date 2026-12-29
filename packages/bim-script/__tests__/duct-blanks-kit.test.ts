// SPDX-License-Identifier: Apache-2.0
/**
 * @jest-environment node
 *
 * `mechanical.ductCutList`, `saveDuctCutList` and `exportDuctBlanks` from a
 * script: the same list in either unit, refusals in words, and finding them by
 * what a person asks for. The layout is tested in the Mechanical add-on.
 */
import { MECHANICAL_PACK } from "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { building, defineScript, mechanical, routes, runScript, searchReference, sliceModel, units, type DuctCutListSettings, type ScriptContext } from "../src";

const packs = PackSet.create([MECHANICAL_PACK]);

async function inScript<T>(body: (ctx: ScriptContext, duct: string) => T, kinds = ["mep_system", "run_segment", "run_fitting", "service_catalog"], circular = false) {
  const model = createDemoModel();
  bindModelPacks(model.modelId, packs);
  let value: T | undefined;
  const script = defineScript({
    kind: "layout",
    reads: { levels: true, kinds },
    parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Shop level", elevation: units.ft(0) });
      const run = routes.along(ctx, { level, id: "flat", domain: "duct", system: { id: "flat-sa", kind: "supply_air" }, insulation: null, size: circular ? routes.round(units.mm(300)) : routes.rect(units.in(24), units.in(12)), height: units.ft(10), points: [{ x: units.ft(900), y: units.ft(0) }, { x: units.ft(910), y: units.ft(0) }] });
      value = body(ctx, run.segment(1));
      ctx.report("done", true);
    },
  });
  try {
    const output = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "duct-blanks", packs });
    return { value, output };
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) };
  }
}

const shop = (duct: string): DuctCutListSettings => ({
  elements: [duct, duct], marks: "K",
  sheet: { gauge: "24 ga", thickness: units.in(0.0276), density: units.of("density", 490, "lb/ft3") },
  jointLength: units.in(60),
  seam: { name: "Lock", pocket: units.in(1), flange: units.in(0.25) },
  connector: { name: "Flange", allowance: units.in(1.5), cornerNotch: units.in(0.5) },
});

describe("duct cut lists from a script", () => {
  it("gives the same rows from settings, from the saved list and in metric, and queues one file", async () => {
    const r = await inScript((ctx, duct) => {
      const list = shop(duct);
      const metric: DuctCutListSettings = { ...list, sheet: { ...list.sheet, thickness: units.mm(0.70104) }, jointLength: units.mm(1524), connector: { ...list.connector, allowance: units.mm(38.1), cornerNotch: units.mm(12.7) } };
      const { name, report } = mechanical.saveDuctCutList(ctx, "Kit list", list);
      return { report, saved: mechanical.ductCutList(ctx, { saved: name }), metric: mechanical.ductCutList(ctx, metric), file: mechanical.exportDuctBlanks(ctx, { saved: name, unit: "mm", fileName: "for the shop.zip" }) };
    });
    expect(r.error).toBeUndefined();
    const { report, saved, metric, file } = r.value ?? {};
    expect(report?.rows).toHaveLength(1);
    expect(report?.rows[0]).toMatchObject({ mark: "K-S1", qty: 2, length: units.mm(1524), gauge: "24 ga" });
    expect(saved).toEqual(report);
    expect(metric?.rows[0]?.weight.value).toBeCloseTo(report?.rows[0]?.weight.value ?? 0, 9);
    expect(file).toMatchObject({ target: "mechanical.duct_blanks", unit: "mm", fileName: "for-the-shop.zip" });
    expect(r.output).toMatchObject({ exports: [file] });
  });

  it("saves a round list with explicit diameter basis, reads it back and queues the patterns", async () => {
    const result = await inScript((ctx, duct) => {
      const list: DuctCutListSettings = {
        ...shop(duct), round: { seam: "longitudinal", ends: "plain", diameter: "outside", minimumJointLength: units.in(6), maxBlankWidth: units.in(48) },
        connector: { name: "Sleeve", allowance: units.mm(0), cornerNotch: units.mm(0) },
      };
      const saved = mechanical.saveDuctCutList(ctx, "Round", list);
      mechanical.exportDuctBlanks(ctx, { saved: saved.name, unit: "mm" });
      return { direct: saved.report, reread: mechanical.ductCutList(ctx, { saved: saved.name }) };
    }, undefined, true);
    expect(result.error).toBeUndefined();
    expect(result.value?.reread).toEqual(result.value?.direct);
    expect(result.value?.direct.rows).toMatchObject([{ piece: "Round joint", mark: "K-R1", qty: 2, length: units.mm(1524) }]);
    const neutral = result.value?.direct.rows[0]?.neutralDiameter;
    expect(neutral && units.in_(neutral, "mm")).toBeCloseTo(300 - 0.70104, 7);
    expect(result.output).toMatchObject({ exports: [{ target: "mechanical.duct_blanks" }] });
  });

  it("refuses a missing size, a wrong measure, an empty list and too few reads", async () => {
    const missing = await inScript((ctx, duct) => { const { seam: _seam, ...rest } = shop(duct); return mechanical.ductCutList(ctx, rest as never); });
    expect(missing.error).toMatch(/needs sheet, seam and connector.*none is assumed/);
    const typo = await inScript((ctx, duct) => mechanical.saveDuctCutList(ctx, "Typo", { ...shop(duct), seam: { ...shop(duct).seam, pockett: units.in(1) } } as never));
    expect(typo.error).toMatch(/"pockett" \(did you mean "pocket"\?\)/);
    const mixed = await inScript((ctx, duct) => mechanical.ductCutList(ctx, { ...shop(duct), saved: "Do not drop the shop settings" }));
    expect(mixed.error).toMatch(/Unknown mechanical.ductCutList options.*jointLength.*Use saved/);
    const number = await inScript((ctx, duct) => mechanical.ductCutList(ctx, { ...shop(duct), jointLength: 60 as never }));
    expect(number.error).toMatch(/jointLength is a measure of length/);
    const nothing = await inScript((ctx, duct) => mechanical.saveDuctCutList(ctx, "Empty", { ...shop(duct), elements: ["nope"] }));
    expect(nothing.error).toMatch(/nothing on "Empty" can be laid flat.*isn't in the model/);
    const partial = await inScript((ctx, duct) => mechanical.ductCutList(ctx, shop(duct)), ["mep_system", "run_segment"]);
    expect(partial.error).toMatch(/Add "run_fitting" to reads.kinds/);
  });

  it.each([
    ["round duct flat pattern", "mechanical.ductCutList"],
    ["duct fabrication cut list", "mechanical.ductCutList"],
    ["export duct for plasma cutter", "mechanical.exportDuctBlanks"],
  ])("is found by %s", (words, name) => {
    expect(searchReference(words).slice(0, 5).map((e) => e.name)).toContain(name);
  });
});
