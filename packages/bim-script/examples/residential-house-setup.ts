// SPDX-License-Identifier: Apache-2.0
/**
 * Frame a whole house from the lumber you state.
 *
 * A two-story house, 40 ft x 24 ft, with a wall along the middle of the lower
 * story, a closet wall that carries nothing, and a gable roof.
 * structural.proposeHouseFraming finds what the floor, the roof and the walls
 * can bear on, tries the arrangements and gives its reasons: which way the
 * joists run, which interior wall they need, where the ridge beam's posts go
 * and which walls are bearing. Nothing changes until applyHouseFraming stores
 * the items that are complete. Proposing again keeps what is framed.
 *
 * Sizes and spans are SAMPLE choices. Nothing is sized or checked for strength:
 * carry the loads next (residential-gravity-transfer), then design the members.
 *
 * Run it: `npm run example -- residential-house-setup`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building.
const X0 = 1500 * 12;
const Y0 = -420 * 12;
const L = 480;
const W = 288;
/** 2x10 joists under a 3/4 in. deck at 10 ft. */
const LOWER = 120 - 0.75 - 9.25;
const UPPER = 96;
const E = 2.75;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "architecture.roof", "beam", "column", "component"] },
  parameters: {},
  notes: { publicNote: "Build a two-story house and frame its floor, roof and walls from stated lumber sizes. SAMPLE sizes." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "HS Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "HS Level 2", elevation: ft(10) });
    const at = (x: number, y: number) => ({ x: inch(X0 + x), y: inch(Y0 + y) });
    const wall = (level: string, from: [number, number], to: [number, number], height: number, thickness = 5.5) =>
      building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(thickness), height: inch(height) });
    for (const [level, height] of [[l1, LOWER], [l2, UPPER]] as const) {
      wall(level, [E, E], [L - E, E], height);
      wall(level, [E, W - E], [L - E, W - E], height);
      wall(level, [E, E], [E, W - E], height);
      wall(level, [L - E, E], [L - E, W - E], height);
    }
    const middle = wall(l1, [E, W / 2], [L - E, W / 2], LOWER);
    const closet = wall(l1, [300, 220], [360, 220], LOWER, 3.5);
    const floor = building.floor(ctx, { level: l2, thickness: inch(0.75), points: [at(0, 0), at(L, 0), at(L, W), at(0, W)] });
    // 2x8 at 6/12: a 2 in. heel at the walls' outer face, 12 in. in from the eave edge.
    building.roof(ctx, { level: l2, form: "gable", slopeRise: 0.5, slopeDirectionDeg: 90, thickness: inch(1), baseOffset: inch(UPPER + 7.25 * Math.sqrt(1.25) - 2 - 6), points: [at(0, -12), at(L, -12), at(L, W + 12), at(0, W + 12)] });

    // The engineer's choices: stock, spacing, and the longest spans to accept.
    const spec = {
      floors: { joistSize: "2x10", spacing: inch(16), maxSpan: ft(13), headerPlies: 2, trimmerPlies: 2 },
      roofs: { rafterSize: "2x8", spacing: inch(16), ridge: { kind: "beam", size: "3-2x12", postSize: "6x6", maxPostSpacing: ft(14) } },
      walls: { studSize: "2x6", studSpacing: inch(16), topPlates: 2, headerSize: "2-2x10", jacksPerSide: 1, kingsPerSide: 1, others: "non_bearing" },
    } as const;
    const items = structural.proposeHouseFraming(ctx, spec);
    const words = (i: (typeof items)[number]) => ({ item: i.key, action: i.action, pieces: i.members, because: i.because, findings: i.findings.map((f) => `${f.severity}: ${f.message}`) });
    ctx.report("1. Proposed", items.filter((i) => i.kind !== "wall" || i.elementIds[0] === middle || i.elementIds[0] === closet).map(words));

    // The closet is 2x4: leave it out here and frame it on its own.
    const made = structural.applyHouseFraming(ctx, items, { skip: [`wall:${closet}`] });
    structural.frameWall(ctx, { wall: closet, studSize: "2x4", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing", headerSize: "2-2x6", jacksPerSide: 1, kingsPerSide: 1 });
    const floorId = made[`floor:${floor}`];
    ctx.report("2. Applied", { sets: Object.keys(made).length, floor: floorId ? structural.floorFraming(ctx, floorId).schedule.map((r) => `${r.count} ${r.role.replace(/_/g, " ")} ${r.size}`) : [] });

    // Again: everything is kept.
    ctx.report("3. Proposed again", structural.proposeHouseFraming(ctx, spec).map((i) => `${i.key}: ${i.action}`));
    ctx.label("House framing set up from stated lumber. SAMPLE sizes; not a design.");
  },
});
