// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { MECHANICAL_PACK } from "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { defineScript, mechanical, runScript, sliceModel, units, type DwellingVentilationSpec } from "../src";

const packs = PackSet.create([MECHANICAL_PACK]);
async function values(spec: DwellingVentilationSpec): Promise<Record<string, unknown>> {
  const model = createDemoModel();
  bindModelPacks(model.modelId, packs);
  const script = defineScript({
    kind: "layout", reads: { calc: ["mech.dwelling_ventilation"] }, parameters: {},
    run(ctx) {
      const answer = mechanical.dwellingVentilation(ctx, spec);
      ctx.report("airflow", answer.ok ? Object.fromEntries(answer.run.values.map((v) => [v.key, v.value])) : { reason: answer.reason });
    },
  });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "dwelling", packs });
  return out.report?.[0]?.value as Record<string, unknown>;
}
const base = { edition: "2022", unitSystem: "ip", bedrooms: 2 } as const;

describe("mechanical.dwellingVentilation", () => {
  it("takes the floor area in either unit and answers in the unit system asked for", async () => {
    expect(await values({ ...base, floorArea: units.of("area", 1000, "ft2") })).toMatchObject({ result: "Calculated", standard: "ASHRAE 62.2-2022", airflow: 52.5 });
    expect((await values({ ...base, floorArea: units.of("area", 92.90304, "m2") })).airflow).toBeCloseTo(52.5, 3);
    // 0.15 × 100 + 3.5 × 3
    expect(await values({ ...base, unitSystem: "si", floorArea: units.of("area", 100, "m2") })).toMatchObject({ airflow: 25.5 });
  });

  it("gives no airflow without a bedroom count or with a credit", async () => {
    const { bedrooms: _, ...unsaid } = base;
    expect(await values({ ...unsaid, floorArea: units.of("area", 1000, "ft2") })).toMatchObject({ result: "Not calculated: inputs missing", airflow: null });
    expect(await values({ ...base, floorArea: units.of("area", 1000, "ft2"), adjustments: ["filtration_credit"] })).toMatchObject({ result: "Not calculated: not supported", airflow: null });
  });

  it("refuses misspelled settings even when spread into a valid spec", async () => {
    const typo = { ...base, bedroms: 4, floorArea: units.of("area", 100, "m2") };
    await expect(values(typo)).rejects.toThrow(/bedroms.*bedrooms/);
  });

  it("refuses a measure that isn't an area", async () => {
    await expect(values({ ...base, floorArea: units.ft(1000) })).rejects.toThrow(/floorArea must be an area/);
  });
});
