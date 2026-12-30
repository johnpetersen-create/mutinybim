// SPDX-License-Identifier: Apache-2.0
/**
 * Service penetrations through walls and floor slabs (#847).
 *
 * Builds one room with a door and a Level 2 floor slab, routes three 1 in.
 * copper pipes (through the wall, through the door, and a riser through the
 * slab), reads the penetration schedule and coordination findings before cutting
 * openings, cuts coordinated openings for the wall and slab crossings with
 * `building.penetration`, and reports the findings after:
 *   - through-wall: clash-hard -> penetration (info) once opened;
 *   - through-door: stays clash-hard (a door is filled);
 *   - through-slab: penetration (info) -> clear once opened.
 *
 * Run it: `npm run example -- service-penetrations`.
 */
import { building, checks, defineScript, routes, units } from "@permitzip/bim-script";

const { ft, in: inch } = units;
const at = (xFt: number, yFt: number) => ({ x: ft(3800 + xFt), y: ft(1700 + yFt) });
const CW = { id: "sp-cw", kind: "domestic_cold_water", name: "Cold water (penetrations demo)" } as const;

export default defineScript({
  kind: "route",
  reads: { all: true },
  parameters: {},
  notes: { publicNote: "Coordinate wall and floor slab service penetrations and verify door crossings remain hard clashes." },
  run(ctx) {
    const l1 = building.level(ctx, { name: "Penetration Sample L1", elevation: ft(0) });
    const l2 = building.level(ctx, { name: "Penetration Sample L2", elevation: ft(12) });
    const outline = [at(0, 0), at(30, 0), at(30, 20), at(0, 20)];
    const walls = building.walls(ctx, { level: l1, points: outline, closed: true, thickness: inch(8), height: ft(12) });
    const southWall = walls.element(1);
    building.door(ctx, { wall: southWall, along: ft(20), width: inch(36) });
    const slab = building.floor(ctx, { level: l2, points: outline, thickness: inch(8) });

    const copper = routes.pipe(inch(1), "copper");
    const wallPipe = routes.along(ctx, { id: "sp-wall", level: l1, domain: "pipe", size: copper, system: CW, height: ft(3), points: [at(5, -3), at(5, 3)] }).segment(1);
    const doorPipe = routes.along(ctx, { id: "sp-door", level: l1, domain: "pipe", size: copper, system: CW, height: ft(3), points: [at(20, -3), at(20, 3)] }).segment(1);
    const slabRiser = routes.along(ctx, { id: "sp-slab", level: l1, domain: "pipe", size: copper, system: CW, height: ft(4), points: [at(25, 15), { ...at(25, 15), height: ft(16) }] }).segment(1);

    const runIds = [wallPipe, doorPipe, slabRiser];
    const check = () => checks.clashes(ctx, { ids: runIds, involving: true, types: ["hard", "penetrations"] })
      .map((f) => `${f.rule}/${f.severity}: ${f.elementIds.find((id) => runIds.includes(id)) ?? ""}`)
      .sort();

    const beforeSchedule = building.penetrations(ctx, { hostIds: [southWall, slab] });
    const beforeClashes = check();

    const wallCut = building.penetration(ctx, { run: wallPipe, host: southWall, clearance: inch(1), mark: "SL-1" });
    const slabCut = building.penetration(ctx, { run: slabRiser, host: slab, clearance: inch(1) });

    const afterSchedule = building.penetrations(ctx, { hostIds: [southWall, slab] });
    const afterClashes = check();

    ctx.report("Before", { byStatus: beforeSchedule.byStatus, clashes: beforeClashes });
    ctx.report("Placed openings", { wallCut, slabCut });
    ctx.report("After", { byStatus: afterSchedule.byStatus, clashes: afterClashes });
    ctx.label("Coordinate wall and floor service penetrations");
  },
});
