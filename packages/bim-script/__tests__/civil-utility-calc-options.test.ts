// SPDX-License-Identifier: Apache-2.0
/** @jest-environment node */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import type { RunResult } from "@permitzip/bim-calc";
import { DEFAULT_SETTINGS, withUpgradePolicy, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { building, civil, defineScript, runScript, sliceModel, units, type ScriptContext } from "@permitzip/bim-script";
import { kitTypes } from "../src/reference";

installFirstPartyAddOns();
const empty: ModelState = { modelId: "civil-utility-calc-options", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };

type Helper = "fireFlow" | "utilityDemand" | "pressureHydraulics";
type Options = Readonly<Record<string, unknown>>;

/** Runs one calculation the way a plain script does, with nothing checking the option names first. */
async function run(helper: Helper, spec: Options): Promise<{ readonly values: Readonly<Record<string, unknown>>; readonly detail: unknown }> {
  const calc: (ctx: ScriptContext, spec: never) => RunResult = civil[helper];
  let answer: RunResult | undefined;
  const script = defineScript({
    kind: "layout", reads: { all: true }, parameters: {},
    run(ctx) {
      const level = building.level(ctx, { name: "Ground", elevation: units.mm(0) });
      building.space(ctx, { name: "Q1", number: "1", level, outline: [[0, 0], [30, 0], [30, 20], [0, 20]].map(([x = 0, y = 0]) => ({ x: units.m(x), y: units.m(y) })) });
      answer = Reflect.apply(calc, civil, [ctx, spec]);
    },
  });
  const slice = sliceModel(empty, script.manifest.reads);
  await withUpgradePolicy(() => true, () => runScript(script, { slice, values: {}, scriptHash: "sha256:civil-utility-calc-options" }));
  if (!answer?.ok) throw new Error(answer?.reason ?? "The calculation never ran.");
  return { values: Object.fromEntries(answer.run.values.map((v) => [v.key, v.value])), detail: answer.run.detail };
}

/** The fields the reference tells a script author this type takes. */
function taught(type: string): string[] {
  const declaration = kitTypes().topic(type, Infinity)?.declaration ?? "";
  return [...declaration.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/readonly (\w+)\??:/g)].map((m) => m[1] ?? "").sort();
}

const office = { useType: "office", areaFt2: 10_000 };
const main = { length: 500, diameter: 8, flowGpm: 750, inletPressurePsi: 65 };
const bend = { ...main, fitting: "bend_90", testPressurePsi: 150 };

/** Every option of each type, with a spec to start from and the value that should change its answer. */
const CASES: readonly (readonly [type: string, helper: Helper, changes: Readonly<Record<string, readonly [from: Options, to: Options]>>])[] = [
  ["CivilFireFlowSpec", "fireFlow", {
    areaFt2: [{ areaFt2: 40_000, constructionType: "IIB" }, { areaFt2: 80_000, constructionType: "IIB" }],
    constructionType: [{ areaFt2: 40_000, constructionType: "IIB" }, { areaFt2: 40_000, constructionType: "VB" }],
    constructionFactor: [{ areaFt2: 40_000, constructionType: "IIB" }, { areaFt2: 40_000, constructionType: "IIB", constructionFactor: 1.2 }],
    sprinklerReductionPct: [{ areaFt2: 40_000, constructionType: "IIB" }, { areaFt2: 40_000, constructionType: "IIB", sprinklerReductionPct: 50 }],
    minFireFlowGpm: [{ areaFt2: 2_000, constructionType: "IIB" }, { areaFt2: 2_000, constructionType: "IIB", minFireFlowGpm: 2_000 }],
  }],
  ["CivilUtilityDemandSpec", "utilityDemand", {
    uses: [{ uses: [office] }, { uses: [office, office] }],
    readModelSpaces: [{ uses: [office] }, { uses: [office], readModelSpaces: true }],
    defaultModelUseType: [{ uses: [office], readModelSpaces: true }, { uses: [office], readModelSpaces: true, defaultModelUseType: "restaurant" }],
    waterPeakDayFactor: [{ uses: [office] }, { uses: [office], waterPeakDayFactor: 3 }],
    waterPeakHourFactor: [{ uses: [office] }, { uses: [office], waterPeakHourFactor: 5 }],
    sanitaryPeakingFactor: [{ uses: [office] }, { uses: [office], sanitaryPeakingFactor: 2 }],
  }],
  ["CivilUtilityDemandUseSpec", "utilityDemand", {
    label: [{ uses: [office] }, { uses: [{ ...office, label: "Tower" }] }],
    useType: [{ uses: [office] }, { uses: [{ ...office, useType: "industrial_flex" }] }],
    areaFt2: [{ uses: [office] }, { uses: [{ ...office, areaFt2: 20_000 }] }],
    occupancyCount: [{ uses: [office] }, { uses: [{ ...office, occupancyCount: 200 }] }],
    rateGpdPerUnit: [{ uses: [office] }, { uses: [{ ...office, rateGpdPerUnit: 250 }] }],
    sanitaryReturnFraction: [{ uses: [office] }, { uses: [{ ...office, sanitaryReturnFraction: 0.5 }] }],
  }],
  ["CivilPressureHydraulicsSpec", "pressureHydraulics", {
    length: [main, { ...main, length: units.ft(900) }],
    diameter: [main, { ...main, diameter: units.in(6) }],
    flowGpm: [main, { ...main, flowGpm: 900 }],
    hazenWilliamsC: [main, { ...main, hazenWilliamsC: 100 }],
    material: [main, { ...main, material: "civil.pvc_c900" }],
    inletPressurePsi: [main, { ...main, inletPressurePsi: 80 }],
    elevationChange: [main, { ...main, elevationChange: units.ft(40) }],
    fitting: [bend, { ...bend, fitting: "tee" }],
    testPressurePsi: [bend, { ...bend, testPressurePsi: 200 }],
    soilBearingPsf: [bend, { ...bend, soilBearingPsf: 3_000 }],
    safetyFactor: [bend, { ...bend, safetyFactor: 2 }],
    coverDepth: [bend, { ...bend, coverDepth: units.ft(6) }],
    soilUnitWeightPcf: [bend, { ...bend, soilUnitWeightPcf: 125 }],
    soilFrictionAngleDeg: [bend, { ...bend, soilFrictionAngleDeg: 25 }],
  }],
];

describe.each(CASES)("%s", (type, helper, changes) => {
  it("teaches exactly the options tested here", () => {
    expect(taught(type)).toEqual(Object.keys(changes).sort());
  });

  it.each(Object.entries(changes))("%s changes the answer", async (option, [from, to]) => {
    const [before, after] = [await run(helper, from), await run(helper, to)];
    // A label is only words, so it shows in the breakdown and changes no number.
    if (option === "label") expect(after.detail).not.toEqual(before.detail);
    else expect(after.values).not.toEqual(before.values);
  });
});

it("takes 40 ft of climb off the residual pressure", async () => {
  const level = await run("pressureHydraulics", main);
  const uphill = await run("pressureHydraulics", { ...main, elevationChange: units.ft(40) });
  // 40 ft of water at 0.433 psi per foot.
  expect(Number(level.values.residual_pressure_psi) - Number(uphill.values.residual_pressure_psi)).toBeCloseTo(17.32, 2);
});

/** Names the reference used to teach. Each one was dropped, and the answer came back without it. */
it.each<[Helper, string, Options]>([
  ["pressureHydraulics", "elevationGain", { ...main, elevationGain: units.ft(40) }],
  ["fireFlow", "minimumFloorGpm", { areaFt2: 2_000, constructionType: "IIB", minimumFloorGpm: 2_000 }],
  ["fireFlow", "occupancyFactor", { areaFt2: 40_000, constructionType: "IIB", occupancyFactor: 1.25 }],
  ["fireFlow", "isSprinklered", { areaFt2: 40_000, constructionType: "IIB", isSprinklered: true }],
  ["fireFlow", "buildingType", { areaFt2: 40_000, constructionType: "IIB", buildingType: "school" }],
  ["fireFlow", "area", { areaFt2: 40_000, constructionType: "IIB", area: 80_000 }],
  ["utilityDemand", "sanitaryReturnFraction", { uses: [office], sanitaryReturnFraction: 0.5 }],
  ["utilityDemand", "count", { uses: [{ ...office, count: 200 }] }],
  ["utilityDemand", "customGpd", { uses: [{ ...office, customGpd: 5_000 }] }],
])("civil.%s refuses %s by name", async (helper, option, spec) => {
  await expect(run(helper, spec)).rejects.toThrow(new RegExp(`Unknown civil\\.${helper}.* option "${option}"`));
});
