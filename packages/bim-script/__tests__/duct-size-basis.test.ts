/** @jest-environment node */
// SPDX-License-Identifier: Apache-2.0
/** #226: a duct size says which inputs were chosen for the project, which are general values, and what it leaves out. */
import { installFirstPartyAddOns } from "@permitzip/bim-first-party";
import { DEFAULT_SETTINGS, type ModelState, type Revision } from "@permitzip/bim-kernel";
import { planSizeAirSystems, sizeDuctsLines } from "@permitzip/bim-pack-mechanical";
import { building, defineScript, mechanical, routes, runScript, sliceModel, units, type ScriptContext, type SizeDuctsSpec, type SizeDuctsResult } from "@permitzip/bim-script";
import { SERVER_FEATURES } from "@permitzip/bim-sync";

installFirstPartyAddOns();
const { ft } = units;
const empty: ModelState = { modelId: "duct-basis", revision: 0 as Revision, elements: {}, connections: [], settings: DEFAULT_SETTINGS };
async function size(spec: SizeDuctsSpec, before: (ctx: ScriptContext) => void = () => undefined): Promise<SizeDuctsResult> {
  let result: SizeDuctsResult | undefined;
  const script = defineScript({
    kind: "route", reads: { levels: true, kinds: ["run_segment", "run_fitting", "mep_system", "part", "part_type"] }, parameters: {},
    run(ctx) {
      building.level(ctx, { name: "L1", elevation: ft(0) });
      before(ctx);
      result = mechanical.sizeDucts(ctx, spec);
    },
  });
  await runScript(script, { slice: sliceModel(empty, script.manifest.reads, [], SERVER_FEATURES), values: {}, scriptHash: "sha256:duct-basis" });
  if (!result) throw new Error("no result");
  return result;
}
const duct = (ctx: ScriptContext) => routes.along(ctx, { id: "A", level: "L1", domain: "duct", size: routes.rect(units.in(20), units.in(12)), system: { id: "sa", kind: "supply_air", name: "Supply A" }, height: ft(10), points: [{ x: ft(0), y: ft(0) }, { x: ft(30), y: ft(0) }] });

describe("what a duct size rests on", () => {
  it("says every criterion is a general value when nobody set one", async () => {
    const r = await size({ cfm: 1600, shape: "round" });
    expect(r.segments[0]).toMatchObject({
      criteria: { frictionInPer100Ft: 0.08, maxVelocityFpm: 2000, maxAspectRatio: 4 },
      basis: { method: "equal_friction_with_velocity_limit", criteria: { frictionInPer100Ft: "typical", maxVelocityFpm: "typical", maxAspectRatio: "typical" }, airflow: "given", material: "typical", temperature: "typical", altitude: "typical" },
    });
    expect(r.notCovered.join(" ")).toMatch(/isn't ACCA Manual D.*Fittings.*isn't checked against a heating or cooling load/);
  });

  it("tells this call's criteria from the system's and from general values, and the size is the same as before", async () => {
    const r = await size({ system: "sa", cfm: 1600, frictionInPer100Ft: 0.1 }, (ctx) => { duct(ctx); mechanical.setSystemDesign(ctx, "sa", { temperatureF: 55, sizing: { maxVelocityFpm: 1200 } }); });
    expect(r.segments[0]).toMatchObject({
      criteria: { frictionInPer100Ft: 0.1, maxVelocityFpm: 1200, maxAspectRatio: 4 },
      basis: { criteria: { frictionInPer100Ft: "given", maxVelocityFpm: "system", maxAspectRatio: "typical" }, temperature: "system", material: "typical", altitude: "typical" },
    });
    const plain = await size({ cfm: 1600, shape: "rect", holdHeight: units.in(12), frictionInPer100Ft: 0.08 });
    expect(plain.segments[0]?.suggested).toMatchObject({ shape: "rect", height: 304.8 });
  });

  it("says when a lookup took its criteria from another system of the same kind", async () => {
    const r = await size({ cfm: 1600, systemKind: "supply_air" }, (ctx) => { duct(ctx); mechanical.setSystemDesign(ctx, "sa", { sizing: { maxVelocityFpm: 1200 } }); });
    expect(r.segments[0]?.basis.criteria).toEqual({ frictionInPer100Ft: "typical", maxVelocityFpm: "same_kind_system", maxAspectRatio: "typical" });
  });

  it("distinguishes the selected system from the source of inherited criteria", async () => {
    let read: unknown;
    await size({ system: "sa", cfm: 1600 }, (ctx) => {
      duct(ctx);
      routes.along(ctx, { id: "B", level: "L1", domain: "duct", size: routes.rect(units.in(20), units.in(12)), system: { id: "sb", kind: "supply_air", name: "Supply B" }, height: ft(10), points: [{ x: ft(0), y: ft(8) }, { x: ft(30), y: ft(8) }] });
      mechanical.setSystemDesign(ctx, "sb", { sizing: { maxVelocityFpm: 1300 } });
      read = ctx.read("mechanical.duct_size", { system_id: "sa", system_kind: "supply_air", cfm: 1600 });
      expect(() => ctx.read("mechanical.duct_size", { system_id: "sa", system_kind: "return_air", cfm: 1600 })).toThrow(/sa is supply_air/);
    });
    expect(read).toMatchObject({ criteria: { maxVelocityFpm: 1300 }, basis: { criteria: { maxVelocityFpm: "same_kind_system" } } });
  });

  it("agrees with Darcy-Weisbach and Colebrook worked out here", async () => {
    const [p] = (await size({ cfm: 1600, shape: "round", frictionInPer100Ft: 0.08 })).segments;
    if (p?.suggested.shape !== "round" || p.frictionInPer100Ft === null || p.velocityFpm === null) throw new Error("no round size");
    // Standard air at 20 °C: 1.204 kg/m³ and 1.81e-5 Pa·s. Galvanized duct: 0.09 mm rough.
    const friction = (diameterMm: number) => {
      const d = diameterMm / 1000, v = (1600 * 0.000471947) / ((Math.PI * d * d) / 4), re = (1.204 * v * d) / 1.81e-5;
      let f = 0.02;
      for (let i = 0; i < 50; i++) f = (-2 * Math.log10(0.09 / 1000 / (3.7 * d) + 2.51 / (re * Math.sqrt(f)))) ** -2;
      return ((f / d) * 0.5 * 1.204 * v * v * 30.48) / 249.089;
    };
    expect(p.frictionInPer100Ft / friction(p.suggested.diameter)).toBeCloseTo(1, 1);
    // One inch smaller is over the limit, so the size is the smallest that meets it.
    expect(friction(p.suggested.diameter)).toBeLessThanOrEqual(0.08);
    expect(friction(p.suggested.diameter - 25.4)).toBeGreaterThan(0.08);
  });
});

describe("the Size ducts preview", () => {
  it("names the criteria the system leaves to general values, not all of them", () => {
    const line = (typical: readonly string[]) => sizeDuctsLines({
      systems: [{ systemId: "sa", name: "Supply A", criteria: { frictionInPer100Ft: 0.08, maxVelocityFpm: 1200, maxAspectRatio: 4 }, typical, runs: 2 }], changes: [], kept: [], refused: [], commands: [],
    } as unknown as ReturnType<typeof planSizeAirSystems>).rules[0];
    expect(line(["frictionInPer100Ft", "maxVelocityFpm", "maxAspectRatio"])).toContain("the system sets none of its own");
    expect(line(["frictionInPer100Ft", "maxAspectRatio"])).toContain("(typical friction and aspect ratio for its kind; the system sets the rest)");
    expect(line([])).not.toContain("typical");
  });
});
