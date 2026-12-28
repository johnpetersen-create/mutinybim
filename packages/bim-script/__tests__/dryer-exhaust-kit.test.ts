// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { MECHANICAL_PACK } from "@permitzip/bim-pack-mechanical";
import { createDemoModel } from "@permitzip/bim-pack-mechanical/seed";
import { PackSet, bindModelPacks } from "@permitzip/bim-pack";
import { defineScript, mechanical, runScript, sliceModel, units, type DryerExhaustSpec } from "../src";

const packs = PackSet.create([MECHANICAL_PACK]);
const { ft } = units;
async function check(spec: DryerExhaustSpec) {
  const model = createDemoModel();
  bindModelPacks(model.modelId, packs);
  const script = defineScript({ kind: "layout", reads: { calc: ["mech.dryer_exhaust_length"] }, parameters: {}, run(ctx) { ctx.report("length", mechanical.dryerExhaustLength(ctx, spec)); } });
  const out = await runScript(script, { slice: sliceModel(model, script.manifest.reads), values: {}, scriptHash: "dryer", packs });
  return out.report?.[0]?.value;
}

const inFeet: DryerExhaustSpec = {
  basis: { kind: "dryer_manufacturer", source: "test", maxLength: ft(20), ductDiameter: units.in(4), fittingSource: "test", fittings: [{ angleDeg: 45, construction: "smooth", allowance: ft(2) }] },
  pieces: [{ kind: "straight", label: "Duct", length: ft(18) }, { kind: "elbow", label: "Turn", angleDeg: 45, construction: "smooth" }],
  piecesDiameter: units.in(4), transitionDuct: ft(0),
};

describe("mechanical.dryerExhaustLength", () => {
  it("lands on the same limit in feet and in millimeters", async () => {
    const metric: DryerExhaustSpec = {
      ...inFeet, piecesDiameter: units.mm(101.6),
      basis: { ...inFeet.basis, maxLength: units.mm(6096), ductDiameter: units.mm(101.6), fittings: [{ angleDeg: 45, construction: "smooth", allowance: units.mm(609.6) }] },
      pieces: [{ kind: "straight", label: "Duct", length: units.mm(5486.4) }, { kind: "elbow", label: "Turn", angleDeg: 45, construction: "smooth" }],
    };
    for (const spec of [inFeet, metric]) expect(JSON.stringify(await check(spec))).toContain("Within the limit");
  });

  it("says over just past it, and not verified when something is left unsaid", async () => {
    expect(JSON.stringify(await check({ ...inFeet, basis: { ...inFeet.basis, maxLength: ft(19.999) } }))).toContain("Over the limit");
    const { transitionDuct: _, ...unsaid } = inFeet;
    expect(JSON.stringify(await check(unsaid))).toContain("Not verified");
  });

  it("refuses a measure that isn't a length", async () => {
    await expect(check({ ...inFeet, transitionDuct: units.of("volume", 1, "in3") })).rejects.toThrow(/transitionDuct must be a length/);
  });
});

it("rejects misspelled allowances and unknown route options before calculating", async () => {
  const basis = { ...inFeet.basis, maxLenght: ft(30) };
  await expect(check({ ...inFeet, basis })).rejects.toThrow(/maxLenght/);
  const route = { start: "dryer", terminal: "cap", terminalDuck: ft(1) };
  await expect(check({ ...inFeet, route })).rejects.toThrow(/terminalDuck/);
});
