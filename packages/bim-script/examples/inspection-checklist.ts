// SPDX-License-Identifier: Apache-2.0
/**
 * An inspection checklist read from the model.
 *
 * Before a ceiling closes, someone walks the floor checking each damper. The
 * script places two fire dampers and a volume damper on Level 1 (the volume
 * damper outside the corridor) and one damper on Level 2, draws a mechanical
 * plan of Level 1 on a sheet, then reads an "above-ceiling" checklist for
 * Level 1's dampers and makes a live schedule of it.
 *
 * A checklist template is data: a name, a filter (element classes, and
 * optionally families and levels) and the checks in plain words. The read
 * gives one row per damper per check, each with the damper's tag, level,
 * room and the sheet that locates it. Where the model has no room or sheet
 * the row says so; nothing is guessed. The schedule lists the same dampers
 * with a box per check to tick on paper or a tablet. Edit the model and both
 * follow: nothing but the schedule's definition is stored.
 *
 * The checks are illustrative wording, not copied from any standard.
 *
 * Run it: paste it to an assistant connected to the MutinyBIM tool server
 * ("run this script"), or `npm run example -- inspection-checklist`.
 */
import { building, defineScript, documents, equipment, parts, units } from "@permitzip/bim-script";

const at = (x: number, y: number) => ({ x: units.mm(x), y: units.mm(y) });

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Worked example: an above-ceiling damper checklist read from the model, and a live schedule of it." },
  run(ctx) {
    const l1 = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });
    const l2 = building.level(ctx, { name: "Level 2", elevation: units.mm(4000) });
    building.space(ctx, { level: l1, number: "110", name: "Corridor", outline: [at(0, 0), at(12000, 0), at(12000, 3000), at(0, 3000)] });

    const fire = parts.part("Fire damper", { category: "duct_accessory", type: "12x12, illustrative" });
    fire.box({ length: units.mm(350), width: units.mm(350), height: units.mm(300) });
    const volume = parts.part("Volume damper", { category: "duct_accessory", type: "8 in round, illustrative" });
    volume.box({ length: units.mm(250), width: units.mm(250), height: units.mm(200) });
    ctx.edit({ type: "save_part_types", types: [
      { typeId: "example.fire-damper", definition: fire.build() },
      { typeId: "example.volume-damper", definition: volume.build() },
    ] });

    equipment.place(ctx, { level: l1, type: "example.fire-damper", at: at(2000, 1500), mark: "FD-1" });
    equipment.place(ctx, { level: l1, type: "example.fire-damper", at: at(8000, 1500), mark: "FD-2" });
    // Outside the corridor: its row says it is in no room.
    equipment.place(ctx, { level: l1, type: "example.volume-damper", at: at(6000, 6000), mark: "VD-1" });
    // On Level 2: the Level 1 checklist leaves it out.
    equipment.place(ctx, { level: l2, type: "example.fire-damper", at: at(2000, 1500), mark: "FD-3" });

    // A mechanical plan of Level 1 on a sheet: the checklist names the sheet that shows each damper.
    const sheet = documents.sheet(ctx, { number: "M-101", name: "LEVEL 1 MECHANICAL PLAN", discipline: "mechanical" });
    const plan = documents.planView(ctx, { level: l1, name: "Level 1 mechanical", discipline: "mechanical" });
    documents.place(ctx, sheet, plan, at(200, 140));

    const template = {
      name: "Level 1 above-ceiling checklist",
      filter: { classes: ["mep.duct_accessory"], levels: ["Level 1"] },
      items: ["Installed as shown", "Access door within reach", "Blade moves freely"],
    };
    const list = documents.checklist(ctx, template);
    ctx.report("Checklist rows", list.rows.map((r) => ({ tag: r.tag, check: r.item, level: r.level, room: r.room ?? "NO ROOM", sheet: r.sheet ?? "NO SHEET" })));
    ctx.report("Summary", list.summary);
    ctx.report("Problems", list.problems);

    const view = documents.checklistSchedule(ctx, template);
    ctx.report("Schedule", view);
  },
});
