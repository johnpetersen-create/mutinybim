// SPDX-License-Identifier: Apache-2.0
/**
 * The gravity load path of a small two-story wood house, from the roof down
 * to its footings, under loads an engineer states.
 *
 * A 24 ft x 24 ft house: 2x6 walls on continuous footings, a door in the
 * south wall. The second floor is 2x10 joists at 16 in. spanning north to
 * south onto the two long walls and a 3-2x10 girder at mid-depth, carried on
 * three 4x4 posts, the middle one on its own pad footing; a stair hole is
 * framed with headers and trimmers. The upper walls stand on the lower ones,
 * a window in the south wall. The 6/12 gable roof is 2x8 rafters at 16 in. on
 * the two long walls and a 3-2x12 ridge beam on three 6x6 posts that stand on
 * the second floor.
 *
 * 1. Frame the second floor and the roof (structural.frameFloor,
 *    structural.frameRoof).
 * 2. Carry them down (structural.gravityTransfer), stating each area load
 *    with its source. Nothing comes from the project's load criteria.
 * 3. Read the path (structural.gravityTransferOf): reactions by case, what
 *    each wall, header and post carries, the foundation reactions, the
 *    equilibrium check, the findings and the framing the path needs. Two
 *    are real here: the ridge posts at the gables put point loads on the
 *    lower gable walls, and the window jambs put point loads on the lower
 *    south wall: each needs a post or full-height studs below, which an
 *    engineer adds. The script changes nothing to fix them.
 * 4. Record a SAMPLE review, then change a load: the review goes stale.
 *
 * The loads are SAMPLE numbers. Bearing is geometric until an
 * engineer's current review verifies it; nothing is sized.
 *
 * Run it: `npm run example -- residential-gravity-transfer`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
// Away from anything else, so it also runs on a model that already has a building (the Showcase).
const X0 = 1100 * 12;
const Y0 = -420 * 12;
const at = (xIn: number, yIn: number) => ({ x: inch(X0 + xIn), y: inch(Y0 + yIn) });
const W = 288;
// The lower walls' tops are the joists' underside: 12 ft less the 3/4 in. deck and the 9-1/4 in. 2x10.
const L1_WALL = 144 - 10;
const L2_WALL = 96;
// 2x8 at 6/12: the roof's underside at the eave edge puts the rafter's bottom 2 in. below the walls' top at their outer face, 12 in. in from the edge.
const ROOF_BASE = L2_WALL + 7.25 * Math.sqrt(1.25) - 2 - 6;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "architecture.roof", "beam", "column", "component", "part"] },
  parameters: {},
  notes: { publicNote: "Build a two-story 24 ft x 24 ft wood house with its floor and roof framed, carry its gravity loads to the footings under SAMPLE stated loads, read the reactions and findings, and record a SAMPLE review." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "GT Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "GT Level 2", elevation: ft(12) });
    const wall = (level: string, from: [number, number], to: [number, number], heightIn: number) =>
      building.wall(ctx, { level, from: at(...from), to: at(...to), thickness: inch(5.5), height: inch(heightIn) });
    // Long walls run east-west and carry the joists and rafters; the gable walls run between them.
    const s1 = wall(l1, [0, 2.75], [W, 2.75], L1_WALL);
    const n1 = wall(l1, [0, W - 2.75], [W, W - 2.75], L1_WALL);
    wall(l1, [2.75, 5.5], [2.75, W - 5.5], L1_WALL);
    wall(l1, [W - 2.75, 5.5], [W - 2.75, W - 5.5], L1_WALL);
    building.door(ctx, { wall: s1, along: ft(4), width: inch(36), height: inch(80) });
    const s2 = wall(l2, [0, 2.75], [W, 2.75], L2_WALL);
    const n2 = wall(l2, [0, W - 2.75], [W, W - 2.75], L2_WALL);
    wall(l2, [2.75, 5.5], [2.75, W - 5.5], L2_WALL);
    wall(l2, [W - 2.75, 5.5], [W - 2.75, W - 5.5], L2_WALL);
    building.window(ctx, { wall: s2, along: ft(14), width: inch(48), height: inch(48), sill: inch(36) });

    // Footings: a 24 in. strip under each lower wall, its top at the level, and a pad under the girder's middle post.
    const strip = (cx: number, cy: number, wIn: number, dIn: number, mark: string) => building.footing(ctx, { level: l1, at: at(cx, cy), width: inch(wIn), depth: inch(dIn), thickness: inch(10), mark });
    strip(W / 2, 2.75, W + 24, 24, "F1");
    strip(W / 2, W - 2.75, W + 24, 24, "F2");
    strip(2.75, W / 2, 24, W - 24, "F3");
    strip(W - 2.75, W / 2, 24, W - 24, "F4");
    building.footing(ctx, { level: l1, at: at(W / 2, W / 2), width: inch(30), thickness: inch(12), mark: "P1" });

    // 1. The engineer's framing.
    const floor = building.floor(ctx, {
      level: l2, thickness: inch(0.75),
      points: [at(0, 0), at(W, 0), at(W, W), at(0, W)],
      holes: [[at(192, 36), at(240, 36), at(240, 120), at(192, 120)]],
    });
    const floorFraming = structural.frameFloor(ctx, {
      floor, joistSize: "2x10", spacing: inch(16), direction: 90, supports: [s1, n1],
      girders: [{ id: "G1", through: at(W / 2, W / 2), size: "3-2x10", posts: [ft(0), ft(12), ft(24)], postSize: "4x4", postBaseBelowJoists: inch(143.25) }],
      headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true,
    });
    const roof = building.roof(ctx, { level: l2, points: [at(0, -12), at(W, -12), at(W, W + 12), at(0, W + 12)], form: "gable", slopeDirectionDeg: 90, slopeRise: 0.5, thickness: inch(1), baseOffset: inch(ROOF_BASE) });
    const roofFraming = structural.frameRoof(ctx, {
      roof, rafterSize: "2x8", spacing: inch(16), supports: [s2, n2],
      ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(12), inch(W - 2.75)], postSize: "6x6", postBase: ft(12) },
    });
    ctx.report("1. Framing", {
      floor: structural.floorFraming(ctx, floorFraming).findings.map((f) => `${f.severity}: ${f.message}`),
      roof: structural.roofFraming(ctx, roofFraming).findings.map((f) => `${f.severity}: ${f.message}`),
    });

    // 2. The engineer's stated loads, each with its source (SAMPLE).
    const transfer = structural.gravityTransfer(ctx, {
      framing: [floorFraming, roofFraming],
      floorLoads: { dead: { psf: 10, source: "SAMPLE dead load takeoff: 3/4 in. deck, 2x10 joists, finishes" }, live: { psf: 40, source: "SAMPLE: residential live load, ASCE 7-22 Table 4.3-1" } },
      roofLoads: { dead: { psf: 15, source: "SAMPLE dead load takeoff: shingles, sheathing, rafters" }, roofLive: { psf: 20, source: "SAMPLE: ASCE 7-22 Table 4.3-1" }, snow: { psf: 25, source: "SAMPLE: ground snow from the project's snow report" } },
    });

    // 3. The path.
    const path = structural.gravityTransferOf(ctx, transfer);
    const kip = (m: { readonly value: number }) => Math.round((m.value / 4448.2216) * 100) / 100;
    const cases = (f: { dead: { value: number }; floorLive: { value: number }; roofLive: { value: number }; snow: { value: number } }) => `D ${kip(f.dead)}  L ${kip(f.floorLive)}  Lr ${kip(f.roofLive)}  S ${kip(f.snow)} kip`;
    ctx.report("3. Load path", {
      complete: path.complete,
      loads: path.loads.map((l) => `${l.id}: ${l.psf} psf (${l.source})`),
      foundations: path.foundations.map((f) => `${f.id}: ${cases(f.reaction)}`),
      posts: path.posts.map((p) => `${p.label}: ${cases(p.carries)}`),
      headers: path.walls.flatMap((w) => w.headers.map((h) => `${w.id} over ${h.openingId}: jambs ${cases(h.jambs[0])} / ${cases(h.jambs[1])}`)),
      equilibrium: { applied: cases(path.equilibrium.applied), atFoundations: cases(path.equilibrium.atFoundations), residual: cases(path.equilibrium.residual) },
      missing: path.missing.map((m) => `${m.from}: ${m.why}`),
      proposals: path.proposals.map((p) => `${p.kind} in ${p.in}: ${p.reason}`),
      findings: path.findings.map((f) => `${f.severity}: ${f.message}`),
    });

    // 4. A SAMPLE review of the path as it is, then a changed load: the review goes stale.
    if (path.complete) {
      structural.reviewGravityTransfer(ctx, transfer, { by: "SAMPLE Engineer, PE", date: "2026-12-23", source: "SAMPLE calculation package GT-1", verified: path.foundations.map((f) => f.id) });
      const reviewed = structural.gravityTransferOf(ctx, transfer);
      structural.gravityTransfer(ctx, { id: transfer, framing: [floorFraming, roofFraming], floorLoads: { dead: { psf: 12, source: "SAMPLE revised dead load takeoff" }, live: { psf: 40, source: "SAMPLE: ASCE 7-22 Table 4.3-1" } }, roofLoads: { dead: { psf: 15, source: "SAMPLE dead load takeoff" }, roofLive: { psf: 20, source: "SAMPLE: ASCE 7-22 Table 4.3-1" }, snow: { psf: 25, source: "SAMPLE snow report" } } });
      const changed = structural.gravityTransferOf(ctx, transfer);
      ctx.report("4. Review", { reviewed: reviewed.review.state, verified: reviewed.bearings.filter((b) => b.basis === "verified").length, afterTheLoadChanged: changed.review.state, changed: changed.review.changed });
    }
    ctx.label(`Gravity load path: ${path.foundations.length} foundations reached, ${path.missing.length} loads reaching no support. SAMPLE loads, not for construction.`);
  },
});
