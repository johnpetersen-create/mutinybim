// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- water-service-and-return
 * A 4 in. cold water service through a backflow preventer, and a hot water return with its balancing valve,
 * drawn first as part of the supply and then put on a system of its own. The plan prints CW, HW and HWR.
 */
import { building, defineScript, documents, drafting, equipment, plumbing, routes, units } from "@permitzip/bim-script";

const { ft, mm } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: { sheet: { type: "text", label: "Number of the new sheet", default: "P-947", maxLength: 20 } },
  run(ctx, params) {
    ctx.note({ publicNote: "Draw a 4 in. water service with an RPZ, a hot water main and its return, and print them on a sheet." });
    const level = building.level(ctx, { name: "Water service study", elevation: ft(420), buildingStory: false });
    const p = (x: number, y: number) => ({ x: ft(x), y: ft(y) });

    // The 4 in. assembly goes on a 4 in. pipe. A 2 in. one is refused there, never put in at another size.
    const cold = { id: "study-cw", kind: "domestic_cold_water", name: "Cold water (study)" } as const;
    const service = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(4), "copper"), system: cold, height: ft(3), points: [p(0, 0), p(40, 0)] });
    const rpz = plumbing.placeAccessory(ctx, { segment: service.segment(1), kind: "rpz", at: ft(12), mark: "BFP-S1" });

    // A booster made as mechanical equipment is grey on a plumbing plan until it is told which trade it belongs to.
    const booster = equipment.place(ctx, { level, type: "builtin:plumbing-booster-pump@1", at: p(32, 14), mark: "BP-S1", discipline: "mechanical" });
    equipment.setDiscipline(ctx, { parts: booster, discipline: "plumbing" });

    const hot = { id: "study-hw", kind: "domestic_hot_water", name: "Hot water (study)" } as const;
    const main = routes.along(ctx, { level, domain: "pipe", size: routes.pipe(inch(1.5), "copper"), system: hot, height: ft(9), points: [p(0, 4), p(40, 4)] });
    // Drawn on the supply's own system, this would print HW from end to end.
    const back = routes.branch(ctx, { trunk: main.segment(1), level, domain: "pipe", size: routes.pipe(inch(0.75), "copper"), system: hot, height: ft(9), points: [p(26, 4), p(26, 9), p(0, 9)] });
    const own = routes.setBranchSystem(ctx, { takeoff: back, system: { id: "study-hwr", kind: "domestic_hot_water_return", name: "Hot water return (study)" } });
    const valve = plumbing.placeAccessory(ctx, { segment: back.segment(2), kind: "balancing_valve", at: ft(20) });

    const plan = documents.planView(ctx, { level, name: "Water service study", scale: 48, discipline: "plumbing" });
    documents.setCrop(ctx, plan, { from: p(-4, -6), to: p(44, 20) });
    // The first CW code moves 6 mm along its pipe, on this plan only. documents.resetRunLabel puts it back.
    documents.moveRunLabel(ctx, { view: plan, run: service.segment(1), code: mm(6), which: 1 });
    drafting.note(ctx, { view: plan, at: p(1, 17), text: "RPZ: SET THE RELIEF OPENING OVER A DRAIN", width: mm(70) });
    const sheet = documents.sheet(ctx, { number: params.sheet, name: "WATER SERVICE STUDY" });
    documents.place(ctx, sheet, plan, { x: mm(220), y: mm(170) });

    ctx.report("Water service", { rpz: rpz.partTypeId, valve: valve.family, returnPieces: own.elementIds.length, plan });
    ctx.label("4 in. water service and hot water return");
  },
});
