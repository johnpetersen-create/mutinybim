/**
 * SPDX-License-Identifier: Apache-2.0
 *
 * `mechanical.indoorAirQuality` and `mechanical.saveIndoorAirQualityDesign`
 * from a script: the spec the add-on reads, a saved design run again, and what
 * comes back when it can't run. The balance is tested in the Mechanical add-on.
 */
import { MECHANICAL_PACK, type IaqDesignInput } from "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { bindModelPacks, PackSet } from "@permitzip/bim-pack";
import { PROTOCOL_FEATURES } from "@permitzip/bim-sync";
import { defineScript, documents, mechanical, runScript, sliceModel, type IndoorAirQualitySpec, type ScriptContext } from "../src";

const packs = PackSet.create([MECHANICAL_PACK]);

async function inScript<T>(body: (ctx: ScriptContext) => T): Promise<T> {
  const model = createDemoModel();
  bindModelPacks(model.modelId, packs);
  let value: { readonly v: T } | undefined;
  const script = defineScript({
    kind: "layout",
    reads: { all: true, calc: ["mech.indoor_air_quality"] },
    parameters: {},
    run(ctx) {
      value = { v: body(ctx) };
      ctx.report("done", true);
    },
  });
  await runScript(script, { slice: sliceModel(model, script.manifest.reads, [], Object.values(PROTOCOL_FEATURES)), values: {}, scriptHash: "indoor-air", packs });
  if (!value) throw new Error("The script gave nothing back");
  return value.v;
}

const source = "Made up for this test";
const SPEC: IndoorAirQualitySpec = {
  system: "RTU-X",
  zones: [{ id: "a", name: "Room A", people: 20, areaFt2: 1000, supplyCfm: 1000 }],
  codeOutdoorAirCfm: 400,
  outdoorAirCfm: 200,
  contaminants: [{ id: "formaldehyde", outdoor: { value: 4, source }, perArea: { value: 60, unit: "ug/h/m2", source } }],
  cleaners: [{ id: "bed", name: "Bed", position: "supply", removal: [{ contaminant: "formaldehyde", fraction: 0.5, test: { method: "ASHRAE 145.2", conditions: "Full airflow", source } }], ozone: { mgPerHour: 0, source } }],
};

it("takes the design the add-on takes", () => {
  const design: IaqDesignInput = SPEC as Parameters<typeof mechanical.saveIndoorAirQualityDesign>[2] extends infer S ? S & IaqDesignInput : never;
  expect(design).toBe(SPEC);
});

it("gives both tests apart, with tables a sheet can print", async () => {
  const { report, size } = await inScript((ctx) => {
    const r = mechanical.indoorAirQuality(ctx, { ...SPEC, iaqProcedure: { edition: "ashrae_62_1_2025" } });
    if (!r.tables?.iaqProcedure) throw new Error("no tables");
    const views = [r.tables.system, r.tables.contaminants, r.tables.cleaners, r.tables.balance, r.tables.equivalence, r.tables.iaqProcedure].map((t) => documents.staticTable(ctx, t));
    return { report: r, size: views.map((v) => documents.printedSize(ctx, v)) };
  });
  expect(report).toMatchObject({ ok: true, equivalence: { outcome: "passes" }, iaqProcedure: { outcome: "cannot_show" } });
  expect(report.notes[0]).toMatch(/^The code official has to accept/);
  for (const s of size) expect(s.widthMm).toBeLessThan(330);
});

it("saves a design and runs it again by name", async () => {
  const { stated, saved } = await inScript((ctx) => {
    const name = mechanical.saveIndoorAirQualityDesign(ctx, " Classroom unit ", SPEC);
    return { stated: mechanical.indoorAirQuality(ctx, SPEC), saved: mechanical.indoorAirQuality(ctx, { saved: name }) };
  });
  expect(saved.ok).toBe(true);
  expect(saved).toEqual(stated);
});

it("says why it can't run instead of giving a result", async () => {
  const r = await inScript((ctx) => ({
    absent: mechanical.indoorAirQuality(ctx, { saved: "Nowhere" }),
    wrong: mechanical.indoorAirQuality(ctx, { ...SPEC, unitId: "rtu" }),
  }));
  expect(r.absent).toMatchObject({ ok: false, equivalence: null, tables: null });
  expect(r.absent.issues[0]?.message).toContain('No indoor air quality design named "Nowhere"');
  expect(r.wrong.ok).toBe(false);
  expect(r.wrong.issues[0]?.message).toContain("not both");
});

it("refuses to save a design that can't be read", async () => {
  await expect(inScript((ctx) => mechanical.saveIndoorAirQualityDesign(ctx, "Bad", { ...SPEC, contaminants: [{ id: "mystery" }] }))).rejects.toThrow(/Give it a name and a unit/);
});
