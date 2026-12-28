/**
 * Checks what a door type swap does to every rating before making it.
 * A 1-hour STC 50 partition hosts a 45-minute STC 46 door. The proposed
 * replacement type keeps the fire rating but has no sound class:
 * `building.ratings` with `typeId` reports the STC the swap would lose, so the
 * script keeps the door as it is and says why. A second door, whose type
 * swap keeps both ratings, is retyped. The run is one undo step.
 *
 * Run locally with `npm run example -- door-type-ratings`.
 */
import { building, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });

    // 1. Rated types: one wall, three doors (fire and sound in the same schema).
    ctx.edit({ type: "create_element_type", typeId: "rated-wall-1h-stc50", name: "Partition 1 h STC 50", forKinds: ["wall"], values: { "arch.fire_resistance": 1, "architecture.acoustic_rating": "STC 50" } });
    ctx.edit({ type: "create_element_type", typeId: "rated-door-45-stc46", name: "HM door 45 min STC 46", forKinds: ["opening"], values: { "arch.fire_rating": "45 min", "architecture.acoustic_rating": "STC 46" } });
    ctx.edit({ type: "create_element_type", typeId: "rated-door-45", name: "HM door 45 min", forKinds: ["opening"], values: { "arch.fire_rating": "45 min" } });
    ctx.edit({ type: "create_element_type", typeId: "rated-door-60-stc46", name: "HM door 60 min STC 46", forKinds: ["opening"], values: { "arch.fire_rating": "60 min", "architecture.acoustic_rating": "STC 46" } });

    // 2. The wall and two doors of the same type.
    const wall = building.wall(ctx, { id: "rated-wall", level, from: { x: ft(0), y: ft(-44) }, to: { x: ft(24), y: ft(-44) }, typeId: "rated-wall-1h-stc50" });
    const kept = building.door(ctx, { id: "rated-door-a", wall, along: ft(6), width: units.in(36), height: units.in(84), mark: "R1", typeId: "rated-door-45-stc46" });
    const swapped = building.door(ctx, { id: "rated-door-b", wall, along: ft(16), width: units.in(36), height: units.in(84), mark: "R2", typeId: "rated-door-45-stc46" });

    // 3. A fire-only swap would drop the STC: report it and keep the door.
    const fireOnly = building.ratings(ctx, kept, { typeId: "rated-door-45" });
    // 4. This swap keeps both ratings (and raises the fire rating): make it.
    const upgrade = building.ratings(ctx, swapped, { typeId: "rated-door-60-stc46" });
    if (upgrade.losses.length === 0) building.setType(ctx, swapped, "rated-door-60-stc46");

    const words = (r: ReturnType<typeof building.ratings>) => r.ratings.filter((x) => x.text !== null).map((x) => `${x.label}: ${x.text}`);
    ctx.label("Door type swap, checked against every rating");
    ctx.note({ publicNote: "Compare a door type swap against fire, smoke and sound ratings before retyping: a fire-only swap that drops the STC is kept back." });
    ctx.report("Door type ratings", {
      wall: words(building.ratings(ctx, wall)),
      keptBack: { door: "R1", wouldLose: fireOnly.losses },
      retyped: { door: "R2", losses: upgrade.losses, now: words(building.ratings(ctx, swapped)) },
    });
  },
});
