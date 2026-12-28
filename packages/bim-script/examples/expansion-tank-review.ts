// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- expansion-tank-review
 * Checks an expansion tank against its water heater, before and after its air charge is set, then prints it on a sheet.
 * The temperatures and pressures are examples. Use your heater's setting, the pressure at the tank and your relief valve.
 */
import { building, defineScript, documents, equipment, plumbing, routes, units, type ExpansionTankSpec } from "@permitzip/bim-script";

const { ft, inch, mm } = { ft: units.ft, inch: units.in, mm: units.mm };
const at = (x: number, y: number) => ({ x: ft(x), y: ft(y) });
const round = (v: number | null) => (v === null ? null : Math.round(v * 10) / 10);

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "P-138", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Place a sample water heater, backflow preventer and expansion tank, check the tank's volume, and print it on a new sheet." });
    const level = building.level(ctx, { name: "Expansion tank study", elevation: ft(330), buildingStory: false });
    const system = { id: "study-cold", kind: "domestic_cold_water", name: "Study cold water" } as const;
    const size = routes.pipe(inch(2), "copper");

    const rpz = equipment.place(ctx, { level, type: "builtin:plumbing-rpz@1", at: at(5, 6), height: ft(3), mark: "RPZ-S1" });
    const heater = equipment.place(ctx, { level, type: "builtin:plumbing-water-heater-tank@1", at: at(32, 0), mark: "WH-S1" });
    const tank = equipment.place(ctx, { level, type: "builtin:plumbing-expansion-tank@1", at: at(14, 10), mark: "ET-S1" });
    const main = routes.along(ctx, { level, domain: "pipe", size, system, from: rpz.connector("out"), height: ft(3), points: [at(8, 6), at(40, 6)] });
    // The tank and the heater both tee into the main, with no valve between them.
    routes.connectInto(ctx, { from: [{ elementId: tank.id, port: "cw" }], into: main.segment(1) });
    routes.connectInto(ctx, { from: [{ elementId: heater.id, port: "cw" }], into: main.segment(1) });
    plumbing.setSystemDesign(ctx, system.id, { supplyPressurePsi: 65, waterTempF: 50 });

    const spec: ExpansionTankSpec = { tank: tank.id, hotF: 140, maxPressurePsi: 125 };
    const tell = (title: string, more: Partial<ExpansionTankSpec>) => {
      const r = plumbing.reviewExpansionTank(ctx, { ...spec, ...more });
      ctx.report(title, {
        heatedGal: round(r.heatedGal), growsGal: round(r.expansionGal), tankGal: r.tankGal, chargedToPsi: r.prechargePsi,
        needsGal: round(r.requiredAsChargedGal), status: r.status, problems: r.problems.map((p) => p.problem),
      });
    };
    tell("At the factory air charge", {});
    tell("Charged to the water pressure", { prechargePsi: 65 });

    const sheet = documents.sheet(ctx, { number: params.sheet, name: "EXPANSION TANK" });
    documents.placeCalcBlock(ctx, sheet, "plumbing.expansion_tank", { x: mm(20), y: mm(20) }, {
      subjectId: tank.id, title: "EXPANSION TANK", options: { hotF: 140, maxPressurePsi: 125, prechargePsi: 65 },
    });
    ctx.label("Expansion tank checked against its water heater");
  },
});
