// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- show-only-one-trade
 *
 * Show one discipline's work and leave every other out.
 *
 * `showOnly` on a view leaves out the objects of every discipline it doesn't
 * name, the model's own and those of linked IFC files, in the live view and
 * where it prints. Levels, grids, notes and dimensions stay, and so does an
 * object no discipline is known for, so nothing goes missing unnoticed;
 * `showUnidentified: false` leaves those out too.
 * `[]` shows everything again; a view template can hold the setting for many
 * views. Showcase sheet G-968 shows it on the campus.
 */
import { building, defineScript, documents, routes, units } from "@permitzip/bim-script";

const { ft } = units;
// Clear of the building in the Showcase demo.
const at = (x: number, y: number) => ({ x: ft(2000 + x), y: ft(1600 + y) });
const crop = { from: at(-4, -4), to: at(24, 16) };

export default defineScript({
  kind: "layout",
  notes: { publicNote: "Show a room's plumbing alone, in a plan and in 3D." },
  reads: { levels: true },
  parameters: {},
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    building.walls(ctx, { level, points: [at(0, 0), at(20, 0), at(20, 12), at(0, 12)], closed: true, thickness: units.in(6), height: ft(10) });
    routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(2), "copper"), height: ft(8),
      system: { id: "show-only-cold", kind: "domestic_cold_water", name: "Cold water" }, points: [at(2, 4), at(18, 4)],
    });
    routes.along(ctx, {
      level, domain: "pipe", size: routes.pipe(units.in(2), "copper"), height: ft(9),
      system: { id: "show-only-heating", kind: "hydronic_supply", name: "Heating water" }, points: [at(2, 8), at(18, 8)],
    });

    const everything = documents.planView(ctx, { level, name: "Level 1 - Everything", scale: 48, crop });
    const plumbing = documents.planView(ctx, { level, name: "Level 1 - Plumbing only", scale: 48, crop, showOnly: ["plumbing"] });
    // An existing view, here a 3D one, takes it through setView.
    const model = documents.view3d(ctx, { name: "Plumbing only", lookFrom: "south_west" });
    documents.setView(ctx, model, { showOnly: ["plumbing"], showUnidentified: false });

    const sheet = documents.sheet(ctx, { number: "P-901", name: "Plumbing only" });
    documents.place(ctx, sheet, everything, { x: units.mm(200), y: units.mm(200) });
    documents.place(ctx, sheet, plumbing, { x: units.mm(500), y: units.mm(200) });

    ctx.report("Shown only", [everything, plumbing, model].map((view) => {
      const { name, showOnly, showUnidentified } = documents.viewSettings(ctx, view);
      return { name, showOnly: showOnly ?? "everything", showUnidentified };
    }));
    ctx.label("One plan shows everything; the other, and the 3D view, only the plumbing");
  },
});
