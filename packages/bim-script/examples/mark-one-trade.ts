// SPDX-License-Identifier: Apache-2.0
/**
 * Mark only one trade's parts on a plan.
 *
 * A plan marks every part it draws. On a discipline plan the other trades'
 * parts are background, and their marks crowd the ones that matter.
 * `partMarkFilter` names the parts to mark:
 *
 * - `disciplines: ["plumbing"]` marks the plumbing parts;
 * - `categories: ["mep.plumbing_fixture"]` marks one category;
 * - both together mark only parts that match both.
 *
 * Everything else still draws, and a tag somebody placed stays. `null` marks
 * every part again. A view template that locks `annotations` can carry it.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- mark-one-trade`.
 */
import { building, defineScript, documents, equipment, units } from "@permitzip/bim-script";

const { ft } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(1700 + x), y: ft(1600 + y) });
const crop = { from: at(-6, -4), to: at(20, 16) };

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Mark only the plumbing parts on the plumbing plan." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.walls(ctx, { level, points: [at(0, 0), at(14, 0), at(14, 10), at(0, 10)], closed: true, thickness: units.in(6), height: ft(9) });
    equipment.place(ctx, { level, type: "builtin:plumbing-floor-drain@1", at: at(7, 4), mark: "FD-1" });
    equipment.place(ctx, { level, type: "builtin:plumbing-lavatory@1", at: at(3, 2), mark: "L-1" });
    equipment.place(ctx, { level, type: "builtin:panelboard-125-208-1ph@3", at: at(10, 9.5), onWall: "nearest", height: units.in(48), mark: "LP-1" });

    const plumbing = documents.planView(ctx, { level, name: "Level 1 - Plumbing", scale: 48, discipline: "plumbing", partMarkFilter: { disciplines: ["plumbing"] }, crop });
    const everything = documents.planView(ctx, { level, name: "Level 1 - Coordination", scale: 48, crop });

    const sheet = documents.sheet(ctx, { number: "P-901", name: "Marks by trade" });
    documents.place(ctx, sheet, plumbing, { x: units.mm(200), y: units.mm(200) });
    documents.place(ctx, sheet, everything, { x: units.mm(500), y: units.mm(200) });

    ctx.label("The plumbing plan marks FD-1 and L-1; the coordination plan marks LP-1 too");
  },
});
