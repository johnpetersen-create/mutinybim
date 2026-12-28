// SPDX-License-Identifier: Apache-2.0
/**
 * A long-lead timeline against the 4D construction stages. Three switchboards
 * and a generic fan are placed. An early power stage starts on 4 January 2027
 * and a fit-out stage on 1 March 2027; one switchboard goes in the early
 * stage, two in fit-out, and the fan in none. A person enters the
 * switchboard's lead time with where the figure came from (a synthetic
 * quote). The read sets the switchboard against the stage that first needs
 * it, the early stage, and says it must be ordered 30 weeks before that
 * start. Checked against a status date the script gives, it reports the days
 * left. The fan has no lead time, so it is not long-lead and is not listed;
 * nothing is guessed and the clock is never read. A live schedule prints the
 * same dates.
 */
import { building, defineScript, documents, equipment, parts, schedule, units } from "@permitzip/bim-script";

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["part", "part_type", "submittal", "construction_stage"] },
  parameters: {},
  notes: { publicNote: "Worked example: a long-lead type set against the 4D stage that first needs it, with its order-by date." },
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { name: "Level 1", elevation: units.mm(0) });

    const board = parts.part("Switchboard", { category: "electrical_equipment", type: "800 A, synthetic" });
    board.box({ length: units.mm(1500), width: units.mm(600), height: units.mm(2200) });
    board.param("manufacturer", { label: "Manufacturer", value: "Example Electric" });
    board.param("model_number", { label: "Model / series", value: "SB-800" });
    const fan = parts.part("Exhaust fan", { category: "mechanical_equipment", type: "Generic, 500 cfm" });
    fan.box({ length: units.mm(600), width: units.mm(600), height: units.mm(400) });
    ctx.edit({ type: "save_part_types", types: [{ typeId: "example.switchboard", definition: board.build() }, { typeId: "example.exhaust-fan", definition: fan.build() }] });

    const sb1 = equipment.place(ctx, { level, type: "example.switchboard", at: { x: units.mm(0), y: units.mm(0) }, mark: "SB-1" });
    const sb2 = equipment.place(ctx, { level, type: "example.switchboard", at: { x: units.mm(3000), y: units.mm(0) }, mark: "SB-2" });
    const sb3 = equipment.place(ctx, { level, type: "example.switchboard", at: { x: units.mm(6000), y: units.mm(0) }, mark: "SB-3" });
    equipment.place(ctx, { level, type: "example.exhaust-fan", at: { x: units.mm(0), y: units.mm(4000) }, mark: "EF-1" });

    schedule.addStage(ctx, { name: "Example early power", plannedStart: "2027-01-04", plannedFinish: "2027-02-26", elementIds: [sb1.id] });
    schedule.addStage(ctx, { name: "Example fit-out", plannedStart: "2027-03-01", plannedFinish: "2027-06-30", elementIds: [sb2.id, sb3.id] });

    // Entered by a person, with its source. No source: refused.
    parts.setLeadTime(ctx, "example.switchboard", { weeks: 30, source: "Synthetic quote Q-200 (example)", basis: "selected" });

    // The status date comes from the script, never the clock.
    const timeline = schedule.longLeadTimeline(ctx, { longLeadOver: { weeks: 12 }, on: "2026-05-01" });
    ctx.report(
      "Long-lead timeline",
      timeline.rows.map((r) => ({ type: r.label, leadTimeWeeks: r.leadTime.weeks, stage: r.stage?.name ?? null, needBy: r.needBy, orderBy: r.orderBy, daysToOrder: r.daysToOrder, late: r.late, undated: r.undated })),
    );

    const view = documents.longLeadTimelineSchedule(ctx, { name: "Long-lead timeline", longLeadOver: { weeks: 12 } });
    ctx.report("Schedule", view);
  },
});
