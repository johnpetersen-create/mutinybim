// SPDX-License-Identifier: Apache-2.0
/**
 * Run with npm run example -- detection-review
 * Compares the smoke and carbon monoxide devices in two rooms with what the script says each room needs.
 * The rooms, the limits and their source are made up. Take yours from the code your project has adopted and the
 * product's instructions. The kit holds no code rule, so it can't tell you whether a stated requirement is right.
 */
import { building, defineScript, equipment, fireAlarm, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.note({ publicNote: "Place sample detectors in two rooms and compare them with stated requirements." });
    const level = building.level(ctx, { name: "Detection study", elevation: ft(500), buildingStory: false });
    const room = (x0: number, number: string, name: string) => {
      const outline = [[x0, 0], [x0 + 12, 0], [x0 + 12, 10], [x0, 10]].map(([x = 0, y = 0]) => ({ x: ft(x), y: ft(y) }));
      const space = building.space(ctx, { level, number, name, outline });
      building.ceiling(ctx, { level, outline, height: ft(8) });
      return space;
    };
    const bedroom = room(0, "DS-1", "Bedroom");
    const hall = room(12, "DS-2", "Hall");

    const smoke = "builtin:fire-alarm-smoke-detector@1";
    const listing = { fire_alarm_listing: "Example listing, from the product's data sheet" };
    equipment.place(ctx, { level, type: smoke, at: { x: ft(6), y: ft(5) }, height: ft(7.9), mark: "DS-S1", values: listing });
    equipment.place(ctx, { level, type: smoke, at: { x: ft(12.2), y: ft(5) }, height: ft(7.9), mark: "DS-S2", values: listing });
    // This one states no listing, so whether it meets the requirement can't be told.
    equipment.place(ctx, { level, type: "builtin:fire-alarm-co-detector@1", at: { x: ft(18), y: ft(5) }, height: ft(7.9), mark: "DS-C1" });

    const mounted = { source: "Example owner standard, rev A", belowCeiling: { max: units.in(12) }, fromWall: units.in(4) };
    const review = fireAlarm.detection(ctx, { requirements: [{ space: bedroom, senses: ["smoke", "co"], ...mounted }, { space: hall, senses: ["smoke", "co"], ...mounted }] });
    ctx.report("Against the stated requirements", review.requirements.map((r) => ({ space: r.space, sense: r.sense, status: r.status, others: r.others.map((d) => `${d.mark}: ${d.problems.join(", ")}`) })));
    ctx.label("Smoke and CO devices compared");
  },
});
