/**
 * The door handover review: three doors in a 1-hour STC 50 partition, each
 * read with `building.doorHandover`. The review puts the door schedule's
 * RATING cell, the door's ratings, the wall's and its type's, and the
 * building code the model records side by side, and lists what to look at.
 * H1 is a 45-minute door in the 1-hour wall, H2 a 60-minute STC 50 door,
 * and H3 carries "90" with no unit, which the schedule can't read as a
 * rating, and no sound class. It works out no required rating and approves
 * nothing.
 *
 * Run locally with `npm run example -- door-handover`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });

    // 1. A rated wall type and two door types.
    ctx.edit({ type: "create_element_type", typeId: "handover-wall-1h-stc50", name: "Partition 1 h STC 50", forKinds: ["wall"], values: { "arch.fire_resistance": 1, "architecture.acoustic_rating": "STC 50" } });
    ctx.edit({ type: "create_element_type", typeId: "handover-door-45-stc50", name: "HM door 45 min STC 50", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 50" } });
    ctx.edit({ type: "create_element_type", typeId: "handover-door-60-stc50", name: "HM door 60 min STC 50", forKinds: ["opening"], values: { "arch.fire_rating": "60 min", "architecture.acoustic_rating": "STC 50" } });

    // 2. The wall and three doors: two typed, one with its own rating text.
    const wall = building.wall(ctx, { id: "handover-wall", level, from: { x: ft(0), y: ft(-60) }, to: { x: ft(30), y: ft(-60) }, typeId: "handover-wall-1h-stc50" });
    const h1 = building.door(ctx, { id: "handover-door-1", wall, along: ft(5), width: units.in(36), height: units.in(84), mark: "H1", typeId: "handover-door-45-stc50" });
    const h2 = building.door(ctx, { id: "handover-door-2", wall, along: ft(14), width: units.in(36), height: units.in(84), mark: "H2", typeId: "handover-door-60-stc50" });
    const h3 = building.door(ctx, { id: "handover-door-3", wall, along: ft(23), width: units.in(36), height: units.in(84), mark: "H3", fireRating: "90" });

    // 3. Read all three together and report what each needs looked at.
    const review = building.doorHandover(ctx, [h1, h2, h3]);
    ctx.label("Door handover review of three doors");
    ctx.note({ publicNote: "Read each door's schedule rating, its wall's ratings and the recorded building code side by side before the handover." });
    ctx.report("Door handover", {
      code: review[0]?.code ? `${review[0].code.code}` : "none recorded",
      doors: review.map((d) => ({
        door: d.mark,
        schedule: d.scheduleRating ?? "(blank)",
        wall: d.wall?.typeName ?? null,
        notes: d.notes.filter((n) => !n.startsWith("No single building code")),
      })),
      notChecked: review[0]?.notChecked ?? [],
    });
  },
});
