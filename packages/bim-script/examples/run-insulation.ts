// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- run-insulation
 * Measures the insulation on a lined trunk and a wrapped round duct, with a waste you choose, and lists the bare branch.
 * The 10% waste is an example. No price, lap, tape or jacket is included.
 */
import { building, cost, defineScript, units } from "@permitzip/bim-script";

type Size = { shape: "rect"; width: number; height: number } | { shape: "round"; diameter: number };
type Insulation = { kind: "liner" | "wrap"; thicknessMm: number; material: string };

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const { mm } = units;
    ctx.note({ publicNote: "Route sample ducts and report the insulation they carry." });
    const levelId = building.level(ctx, { name: "Insulation study", elevation: mm(0) });
    const system = { id: "insulation-study-supply", name: "Study supply", kind: "supply_air" };
    const duct = (idPrefix: string, points: readonly { readonly x: number; readonly y: number }[], size: Size, insulation: Insulation | null) =>
      ctx.edit({ type: "route_run", idPrefix, levelId, domain: "duct", size, elevationMm: 3000, insulation, system, points: [...points] });
    duct("trunk", [{ x: 0, y: 0 }, { x: 10_000, y: 0 }], { shape: "rect", width: 600, height: 300 }, { kind: "liner", thicknessMm: 25, material: "fiberglass liner" });
    // An elbow in the middle: its insulation is listed, not measured.
    duct("round", [{ x: 0, y: 3000 }, { x: 5000, y: 3000 }, { x: 5000, y: 5000 }], { shape: "round", diameter: 250 }, { kind: "wrap", thicknessMm: 50, material: "fiberglass blanket" });
    duct("branch", [{ x: 0, y: 6000 }, { x: 4000, y: 6000 }], { shape: "rect", width: 250, height: 200 }, null);

    const take = cost.runInsulation(ctx, { waste: units.of("ratio", 10, "%") });
    ctx.report("Insulation", take.lines.map(({ kind, material, thicknessMm, size, lengthM, centrelineM, onMetalM2, exposedM2, withWaste }) => ({ kind, material, thicknessMm, size, lengthM, centrelineM, onMetalM2, exposedM2, orderM2: withWaste?.onMetalM2 ?? null })));
    ctx.report("Left out", { bare: take.bare.map((b) => ({ system: b.system, lengthM: b.lengthM })), fittings: take.fittingsNotMeasured.map((f) => ({ type: f.fittingType, count: f.count })) });
    ctx.label("Measure duct insulation");
  },
});
