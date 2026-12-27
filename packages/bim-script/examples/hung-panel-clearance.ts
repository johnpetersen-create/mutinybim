// SPDX-License-Identifier: Apache-2.0
/**
 * A ceiling panel that hangs on its own wires, with the space above it measured
 * from the panel and not from the top of the wires.
 *
 * A clearance zone starts at the part's body. A part that models its hanger
 * wires has a body that ends at the roof framing, so a zone on its top face
 * would start there. `support: true` on the wires leaves them out: the zone
 * starts at the housing. Supports still draw, and still clash.
 *
 * Here a panel hangs 10 ft under two purlins and keeps 6 in. clear above it for
 * wiring. The purlins are well clear of that. A duct 2 in. above the housing is
 * not, and moved up it is. Synthetic sizes, not a manufacturer's.
 *
 * Run it: `npm run example -- hung-panel-clearance`.
 */
import { building, checks, defineScript, documents, equipment, parts, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
/** Far from anything else in the model. */
const at = (xFt: number, yFt: number) => ({ x: ft(3400 + xFt), y: ft(1600 + yFt) });

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "beam", "run_segment", "run_fitting"] },
  parameters: {},
  notes: { publicNote: "Measure the space above a hung panel from the panel, not from the top of its wires." },
  run(ctx) {
    const level = building.level(ctx, { name: "Level 1", elevation: ft(0) });

    const panel = parts.part("Lay-in ceiling panel", { type: "24 x 48", category: "mechanical_equipment" });
    panel.instanceParam("wire", { label: "Wire height", kind: "length", default: ft(4) });
    panel.box({ length: inch(48), width: inch(24), height: inch(3) });
    for (const x of [-22, 22]) {
      for (const y of [-10, 10]) panel.cylinder({ diameter: inch(0.25), length: { param: "wire" } }, { x: inch(x), y: inch(y), base: inch(3), support: true });
    }
    panel.clearance({ id: "wiring", name: "Wiring space", purpose: "service_access", face: "top", depth: inch(6) });

    // The housing is 9 ft up and 3 in. deep, and the wires reach the purlins 10 ft over it.
    const { id } = equipment.place(ctx, { level, type: ctx.id("hung-panel"), definition: panel.build(), at: at(0, 0), height: ft(9), mark: "CP-1", values: { wire: units.in_(ft(10), "mm") } });
    for (const x of [-22, 22]) {
      building.beam(ctx, { level, from: at(x / 12, -4), to: at(x / 12, 4), width: inch(2.5), depth: inch(8), baseOffset: inch(9 * 12 + 3 + 120 + 8) });
    }
    const check = () => checks.clashReport(ctx, { ids: [id], involving: true, types: ["clearance"], detail: "full" });
    ctx.report("Under the purlins", check());

    // 12 x 10 in., its bottom 2 in. above the housing.
    const duct = routes.along(ctx, {
      level, domain: "duct", size: routes.rect(inch(12), inch(10)), height: inch(9 * 12 + 3 + 2 + 5),
      system: { id: "sample-hung-panel-sa", kind: "supply_air", name: "Supply" }, points: [at(-5, 0), at(5, 0)],
    }).segment(1);
    ctx.report("A duct 2 in. above the housing", check());

    routes.changeHeight(ctx, { ids: [duct], by: inch(6) });
    ctx.report("The duct moved up 6 in.", check());

    // The section draws the zone, dashed, at the housing.
    documents.sectionView(ctx, { name: "Hung panel", from: at(-6, 0), to: at(6, 0), direction: 1, depth: ft(3), scale: 48, discipline: "mechanical" });
    ctx.label("Measure a hung panel's clearance from its housing");
  },
});
