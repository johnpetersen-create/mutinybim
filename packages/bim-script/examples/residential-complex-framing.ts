// SPDX-License-Identifier: Apache-2.0
/**
 * Wood framing that isn't square, framed from what the engineer states:
 *
 * 1. A gambrel roof: two pitches a side, with purlin beams on posts at the breaks.
 * 2. A floor with a curved edge, its rim cut in straight pieces, and a stair opening with an angled edge.
 * 3. A sloped floor, framed as a plane of rafters that carry the floor's loads.
 * 4. A shed roof with a raked side wall under it, a dormer's face wall and cheek standing on its rafters, and a
 *    chimney's point load. Everything on the roof goes down the rafters to the two walls and their footings.
 *
 * Nothing is sized here. Every size, spacing and load is a synthetic value, not for construction.
 *
 * Run it: `npm run example -- residential-complex-framing`.
 */
import { building, defineScript, structural, units, type ScriptContext } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "component", "part", "architecture.roof", "determination"] },
  parameters: {},
  notes: { publicNote: "Frame a gambrel roof, a floor with a curved edge and an angled opening, a sloped floor and a raked wall; carry a dormer's and a chimney's sample loads down the rafters. Not for construction." },
  run(ctx: ScriptContext) {
    // Inches from a corner far from anything else, so it also runs on a model that already has a building.
    const at = (xIn: number, yIn: number) => ({ x: inch(14_600 + xIn), y: inch(-6_200 + yIn) });
    const l1 = building.level(ctx, { name: "CF Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "CF Level 2", elevation: ft(10) });
    const wall = (from: [number, number], to: [number, number], heightIn: number, thicknessIn = 5.5) =>
      building.wall(ctx, { level: l1, from: at(...from), to: at(...to), thickness: inch(thicknessIn), height: inch(heightIn) });
    const problems = (findings: readonly { readonly severity: string; readonly message: string }[]) => findings.filter((f) => f.severity !== "info").map((f) => `${f.severity}: ${f.message}`);
    const plumb = (depthIn: number, rise: number) => depthIn * Math.hypot(1, rise);

    // 1. A 40 ft x 24 ft gambrel: 20 in 12 for the first 6 ft, then 6 in 12. A 3 in. heel at the walls' outer faces.
    const LOWER = 20 / 12;
    const eaves = [wall([0, 2.75], [480, 2.75], 96), wall([0, 285.25], [480, 285.25], 96)];
    const gambrel = building.roof(ctx, {
      level: l1, points: [at(0, 0), at(480, 0), at(480, 288), at(0, 288)], thickness: inch(0.5), baseOffset: inch(96 + plumb(7.25, LOWER) - 3),
      shape: { form: "gambrel", directionDeg: 90, lowerRise: LOWER, upperRise: 0.5, breakIn: ft(6) },
    });
    const posts = [inch(2.75), ft(10), ft(20), ft(30), inch(477.25)];
    const barn = structural.roofFraming(ctx, structural.frameRoof(ctx, {
      roof: gambrel, rafterSize: "2x8", spacing: inch(16), supports: eaves,
      ridge: { kind: "beam", size: "3-2x12", posts: [inch(2.75), ft(20), inch(477.25)], postSize: "6x6", postBase: ft(0) },
      breaks: { size: "2-2x10", posts, postSize: "4x4", postBase: ft(0) },
    }));
    ctx.report("1. Gambrel roof", { complete: barn.complete, schedule: barn.schedule.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")}`), findings: problems(barn.findings) });

    // 2. A 16 ft x 12 ft floor whose east edge bows out 2 ft on a 10 ft radius, with a stair opening 1 in 3 off square.
    const Y = 480;
    const bearing = [wall([2.75, Y], [2.75, Y + 144], 110), wall([189.25, Y], [189.25, Y + 144], 110)] as const;
    const arc = Array.from({ length: 13 }, (_, i) => { const a = Math.asin(0.6) * (i / 6 - 1); return at(96 + 120 * Math.cos(a), Y + 72 + 120 * Math.sin(a)); });
    const floor = building.floor(ctx, {
      level: l2, thickness: inch(0.75), points: [at(0, Y), ...arc, at(0, Y + 144)],
      holes: [[at(48, Y + 36), at(108, Y + 36), at(108, Y + 108), at(72, Y + 108)]],
    });
    const joists = { floor, joistSize: "2x10", spacing: inch(16), direction: 0, supports: bearing, headerPlies: 2, trimmerPlies: 2, cantilevers: [{ over: bearing[1], backspan: ft(3) }] } as const;
    const set = structural.frameFloor(ctx, joists);
    const refused = structural.floorFraming(ctx, set);
    structural.frameFloor(ctx, { ...joists, curvedRim: "segments", openings: { hole1: { follow: true } } });
    const curved = structural.floorFraming(ctx, set);
    ctx.report("2. Curved edge and angled opening", {
      untilStated: problems(refused.findings), complete: curved.complete, schedule: curved.schedule.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")}`), findings: problems(curved.findings),
    });

    // 3. A floor rising 1 in 12 over 12 ft, framed as a sloped plane. Its underside is the walls' tops plus the joists' plumb depth.
    const RAMP = 1 / 12;
    const low = 40 + plumb(9.25, RAMP) - 0.25;
    const lowWall = wall([288, Y + 1.75], [480, Y + 1.75], 40, 3.5);
    const highWall = wall([288, Y + 142.25], [480, Y + 142.25], 40 + RAMP * 140.5, 3.5);
    const ramp = building.floor(ctx, { level: l1, thickness: inch(0.75), points: [at(288, Y), at(480, Y), at(480, Y + 144), at(288, Y + 144)], baseOffset: inch(low + 0.75), slope: { directionDeg: 90, pitch: RAMP } });
    const rampSet = structural.frameRoof(ctx, { roof: ramp, rafterSize: "2x10", spacing: inch(16), supports: [lowWall, highWall] });
    const rampPath = structural.gravityTransferOf(ctx, structural.gravityTransfer(ctx, { framing: [rampSet], floorLoads: { live: { psf: 40, source: "SAMPLE" } } }));
    ctx.report("3. Sloped floor", { complete: structural.roofFraming(ctx, rampSet).complete, floorLiveLb: Math.round(units.in_(rampPath.equilibrium.applied.floorLive, "lbf")) });

    // 4. A 16 ft x 13 ft shed roof at 3 in 12 on two walls and their footings.
    const Z = 720;
    const RISE = 0.25;
    const depth = plumb(9.25, RISE);
    const base = 96 + depth - 1.5 - RISE * 12;
    const under = (y: number) => base + RISE * (y + 12);
    const front = wall([0, Z + 1.75], [192, Z + 1.75], 96, 3.5);
    const back = wall([0, Z + 142.25], [192, Z + 142.25], under(140.5) - depth + 1.5, 3.5);
    for (const y of [1.75, 142.25]) building.footing(ctx, { level: l1, at: at(96, Z + y), width: inch(216), depth: inch(20), thickness: inch(10), baseOffset: inch(-10) });
    const roof = building.roof(ctx, { level: l1, points: [at(0, Z - 12), at(192, Z - 12), at(192, Z + 144), at(0, Z + 144)], form: "shed", slopeRise: RISE, slopeDirectionDeg: 90, thickness: inch(0.5), baseOffset: inch(base) });
    const rafters = structural.frameRoof(ctx, { roof, rafterSize: "2x10", spacing: inch(16), supports: [front, back] });
    // The side wall's top follows the rafters' underside: its plates slope and its studs are bevelled to them.
    const side = building.wall(ctx, { level: l1, from: at(1.75, Z + 3.5), to: at(1.75, Z + 140.5), thickness: inch(3.5), top: { to: "roof", elementId: roof, offset: inch(-depth) } });
    building.wallOpening(ctx, { wall: side, along: ft(8), sill: inch(36), width: ft(3), height: ft(4), mark: "W1" });
    structural.frameWall(ctx, { wall: side, studSize: "2x4", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing", headerSize: "2-2x6", jacksPerSide: 1 });
    const raked = structural.wallFraming(ctx, side);
    ctx.report("4. Raked wall", { complete: raked.complete, cutList: raked.cutList.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")}`), findings: problems(raked.findings) });

    // A dormer's face wall across the rafters, and a cheek up the slope from it.
    const face = building.wall(ctx, { level: l1, from: at(48.75, Z + 60), to: at(128.75, Z + 60), thickness: inch(3.5), height: ft(4), base: { offset: inch(under(60) + 0.5) } });
    const cheek = building.wall(ctx, { level: l1, from: at(48.75, Z + 62), to: at(48.75, Z + 110), thickness: inch(3.5), height: ft(3) });
    building.setWallBase(ctx, cheek, { offset: inch(under(62) + 0.5), endOffset: inch(under(110) + 0.5) });
    const path = structural.gravityTransferOf(ctx, structural.gravityTransfer(ctx, {
      framing: [rafters], roofLoads: { dead: { psf: 15, source: "SAMPLE" }, snow: { psf: 25, source: "SAMPLE" } },
      addedLoads: [
        { id: "dormer face", on: face, case: "dead", plf: 60, source: "SAMPLE" },
        { id: "dormer cheek", on: cheek, case: "dead", plf: 40, source: "SAMPLE" },
        { id: "chimney", on: rafters, case: "dead", lb: 600, point: at(160, Z + 100), source: "SAMPLE" },
      ],
    }));
    const lbs = (m: typeof path.equilibrium.applied.dead) => Math.round(units.in_(m, "lbf"));
    ctx.report("4. What stands on the roof, carried down", {
      complete: path.complete, deadLb: lbs(path.equilibrium.applied.dead), atFootingsLb: lbs(path.equilibrium.atFoundations.dead), residualLb: lbs(path.equilibrium.residual.dead), findings: problems(path.findings),
    });
    ctx.label("Gambrel roof, curved floor, sloped floor, raked wall and dormer loads. Sample values, not for construction.");
  },
});
