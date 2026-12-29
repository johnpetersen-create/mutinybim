/**
 * The model check for a door or window rated below the wall it sits in
 * (architecture.opening_rating_below_wall). An STC 50 smoke partition hosts
 * three openings: a door whose type has STC 30 and no smoke barrier value,
 * a door that matches the wall, and a window at STC 35. The check flags the
 * first door (both kinds) and the window (sound only: a window takes no smoke
 * barrier value) and passes the second door. Fire is left to the rating table
 * the Openings add-on reads, since a code lets a door be rated lower than its
 * wall. Each rating is read like building.ratings reads it.
 *
 * Run locally with `npm run example -- opening-rating-check`.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "element_type"] },
  parameters: {},
  run(ctx) {
    const level = ctx.model.levels()[0]?.id ?? building.level(ctx, { id: "L1", name: "Level 1", elevation: ft(0) });

    // 1. Rated types: one smoke partition at STC 50, a lower door type and a matching one.
    ctx.edit({ type: "create_element_type", typeId: "check-wall-stc50", name: "Smoke partition STC 50", forKinds: ["wall"],
      values: { "architecture.acoustic_rating": "STC 50", "architecture.smoke_barrier": true } });
    ctx.edit({ type: "create_element_type", typeId: "check-door-stc30", name: "Door STC 30", forKinds: ["opening"], values: { "architecture.acoustic_rating": "STC 30" } });
    ctx.edit({ type: "create_element_type", typeId: "check-door-stc50-smoke", name: "Door STC 50, smoke", forKinds: ["opening"],
      values: { "architecture.acoustic_rating": "STC 50", "architecture.smoke_barrier": true } });

    // 2. The wall, two doors and a window in it.
    const wall = building.wall(ctx, { id: "check-wall", level, from: { x: ft(0), y: ft(-60) }, to: { x: ft(30), y: ft(-60) }, typeId: "check-wall-stc50" });
    const low = building.door(ctx, { id: "check-door-low", wall, along: ft(5), width: units.in(36), height: units.in(84), mark: "C1", typeId: "check-door-stc30" });
    const ok = building.door(ctx, { id: "check-door-ok", wall, along: ft(13), width: units.in(36), height: units.in(84), mark: "C2", typeId: "check-door-stc50-smoke" });
    const win = building.window(ctx, { id: "check-window", wall, along: ft(23), width: units.in(48), height: units.in(48), sill: units.in(36), mark: "W1",
      values: { "architecture.acoustic_rating": "STC 35" } });

    // 3. Run only this check on the new openings.
    const findings = checks.clashes(ctx, { ids: [low, ok, win], onlyRules: ["architecture.opening_rating_below_wall"] });
    ctx.label("Doors and windows rated below their wall");
    ctx.note({ publicNote: "Check each door and window against the sound class and smoke barrier of the wall it sits in." });
    ctx.report("Openings rated below their wall", findings.map((f) => ({ openings: f.elementIds, message: f.message })));
  },
});
