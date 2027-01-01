// SPDX-License-Identifier: Apache-2.0
/**
 * A wood floor that isn't a plain rectangle, and the walls under it: a stair
 * opening, joists that cantilever past an exterior wall to an angled edge, and
 * a wall with its corner, tee, plate splice, backing and beam pocket stated.
 *
 * 1. Frame the floor (structural.frameFloor). The cantilever is stated: the
 *    support the joists run over, and how far they run back past it. The rim
 *    follows the angled edge and the joists are cut to it.
 * 2. Frame the walls (structural.frameWall) with their details.
 * 3. Carry the loads (structural.gravityTransfer) with an upper wall near the
 *    free end. What lifts at the back of the joists is reported, and so is what
 *    bears harder there with live load left off the overhang.
 * 4. Ask for what can't be framed, and read why: a backspan longer than the
 *    floor has, and a plate joint over the window.
 *
 * The loads are SAMPLE numbers. Nothing here is sized; design a joist under
 * what reaches it with structural.designPathMember.
 *
 * Run it: `npm run example -- residential-floor-openings`.
 */
import { building, defineScript, structural, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;

export default defineScript({
  kind: "layout",
  reads: { levels: true, kinds: ["wall", "opening", "slab", "beam", "component", "part", "architecture.roof", "determination"] },
  parameters: {},
  notes: { publicNote: "Frame a 19 ft x 12 ft wood floor with a stair opening, a cantilever and an angled edge, and the detailed 2x6 walls under it; carry sample loads and report what lifts. Not for construction." },
  run(ctx) {
    // Away from anything else, so it also runs on a model that already has a building (the Showcase).
    const at = (xIn: number, yFt: number) => ({ x: inch(13_200 + xIn), y: ft(-440 + yFt) });
    const l1 = building.level(ctx, { name: "FO Level 1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "FO Level 2", elevation: ft(10) });
    // The walls' tops are the joists' underside: 10 ft less the 3/4 in. deck and the 9-1/4 in. joists.
    const wall = (from: [number, number], to: [number, number], thicknessIn = 5.5) =>
      building.wall(ctx, { level: l1, from: at(...from), to: at(...to), thickness: inch(thicknessIn), height: inch(110) });
    const west = wall([2.75, 0], [2.75, 12]);
    const east = wall([192, 0], [192, 12]);
    const south = wall([2.75, 0], [192, 0]);
    const north = wall([192, 12], [2.75, 12]);
    const partition = wall([120, 9.5], [192, 9.5], 3.5);
    building.wallOpening(ctx, { wall: east, along: ft(2.5), sill: inch(36), width: ft(3), height: ft(4), mark: "W1" });
    const floor = building.floor(ctx, {
      level: l2, thickness: inch(0.75),
      points: [at(0, 0), at(228, 0), at(210, 12), at(0, 12)],
      holes: [[at(18, 4), at(18, 7), at(114, 7), at(114, 4)]],
    });
    const upper = building.wall(ctx, { level: l2, from: at(207, 0), to: at(207, 12), thickness: inch(5.5), height: ft(8) });

    // 1. The floor: the joists run over the east wall, and at least 6 ft back from it.
    const joists = { floor, joistSize: "2x10", spacing: inch(16), direction: 0, supports: [west, east], headerPlies: 2, trimmerPlies: 2, blockingAtSupports: true, bridgingRows: [ft(5)] } as const;
    const framing = structural.frameFloor(ctx, { ...joists, cantilevers: [{ over: east, backspan: ft(6) }] });
    const info = structural.floorFraming(ctx, framing);
    ctx.report("1. Floor framing", {
      complete: info.complete,
      schedule: info.schedule.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")}`),
      findings: info.findings.map((f) => `${f.severity}: ${f.message}`),
    });

    // 2. The walls. The east wall has a detail at each place another wall or a fixture meets it.
    const studs = { studSize: "2x6", studSpacing: inch(16), topPlates: 2, bearing: "bearing", headerSize: "2-2x10", jacksPerSide: 1 } as const;
    const details = {
      cornerDetail: "california", teeDetail: "flat_stud",
      // The partition's plate laps into this wall's at 9.5 ft: that joint counts too.
      plateSplices: { lap: ft(4), lower: [inch(64)] },
      backing: [{ id: "GRAB", from: ft(6), to: ft(8), height: inch(34), size: "2x8", side: "left" }],
    } as const;
    for (const w of [west, north]) structural.frameWall(ctx, { wall: w, ...studs });
    structural.frameWall(ctx, { wall: south, ...studs, beamPockets: [{ id: "B1", at: ft(8), beamWidth: inch(3.5), beamDepth: inch(9.25), bearing: inch(3.5), plies: 3 }] });
    structural.frameWall(ctx, { wall: partition, studSize: "2x4", studSpacing: inch(16), topPlates: 2, bearing: "non_bearing" });
    structural.frameWall(ctx, { wall: east, ...studs, ...details });
    for (const [name, w] of [["East", east], ["South", south], ["North", north], ["West", west], ["Partition", partition]] as const) {
      const f = structural.wallFraming(ctx, w);
      ctx.report(`2. ${name} wall`, { complete: f.complete, cutList: f.cutList.map((r) => `${r.count} x ${r.size} ${r.role.replace(/_/g, " ")}`), findings: f.findings.map((x) => `${x.severity}: ${x.message}`) });
    }

    // 3. SAMPLE loads: 10 and 40 psf on the floor, 200 plf where the upper wall stands.
    const path = structural.gravityTransfer(ctx, {
      framing: [framing],
      floorLoads: { dead: { psf: 10, source: "SAMPLE" }, live: { psf: 40, source: "SAMPLE" } },
      addedLoads: [{ id: "upper", on: upper, case: "dead", plf: 200, source: "SAMPLE: the upper wall and what it carries" }],
    });
    const loads = structural.gravityTransferOf(ctx, path);
    ctx.report("3. Gravity path", {
      lifts: loads.findings.filter((f) => f.code === "end-lifts").map((f) => f.message),
      residual: Math.round(units.in_(loads.equilibrium.residual.dead, "lbf")),
      // Live load on the floor but not on the overhang: what the back of the joists then carries.
      heaviest: loads.patterned.map((p) => `${p.label}: ${Math.round(units.in_(p.heaviest.floorLive, "lbf"))} lb live`),
      other: loads.findings.filter((f) => f.code !== "end-lifts").map((f) => `${f.severity}: ${f.message}`),
    });

    // 4. What can't be framed as stated, then put back.
    structural.frameFloor(ctx, { ...joists, cantilevers: [{ over: east, backspan: ft(8) }] });
    const short = structural.floorFraming(ctx, framing);
    structural.frameFloor(ctx, { ...joists, cantilevers: [{ over: east, backspan: ft(6) }] });
    structural.frameWall(ctx, { wall: east, plateSplices: { lap: ft(4), lower: [ft(2.5)] } });
    const spliced = structural.wallFraming(ctx, east);
    structural.frameWall(ctx, { wall: east, plateSplices: details.plateSplices });
    ctx.report("4. Refused, with the reason", {
      backspan: short.findings.filter((f) => f.severity !== "info").map((f) => f.message),
      splice: spliced.findings.filter((f) => f.severity !== "info").map((f) => f.message),
    });
    ctx.label("Floor with a stair opening, a cantilever and an angled edge. Sample loads, not for construction.");
  },
});
