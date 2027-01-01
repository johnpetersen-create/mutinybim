// SPDX-License-Identifier: Apache-2.0
/**
 * Check a small open parking garage and its stair tower against the building code
 * (IBC 2021 1011 stairs, 1015 guards, 406 parking garages): every result is a fail,
 * a pass with its measurement, or unverified when the model lacks what the check needs.
 * A column left standing in the first flight is named too: that check is plain geometry, with no code section.
 * Then the project raises the garage clear height to 8'-2" for a van-accessible route
 * (ADA 2010 502.5) with checks.configureRules, and the same check reads the new limit.
 * Run locally with `npm run example -- building-code-review`.
 */
import { building, checks, defineScript, units } from "@permitzip/bim-script";

const { ft } = units;
const inch = units.in;
// Plan in feet, clear of anything else in the model.
const at = (x: number, y: number) => ({ x: ft(1000 + x), y: ft(1000 + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
type Xy = readonly [number, number];

export default defineScript({
  kind: "layout",
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Check a parking garage and its stairs against IBC 2021 1011, 1015 and 406");
    ctx.note({ publicNote: "Add a sample garage and stairs to compare measured geometry with IBC 2021 limits. Set the project garage clearance to 98 in for the example van route." });
    const p1 = building.level(ctx, { name: "Level 1", elevation: ft(0) });
    const p2 = building.level(ctx, { name: "Garage P2", elevation: ft(10) });
    const p3 = building.level(ctx, { name: "Garage P3", elevation: ft(20) });
    const ids: string[] = [];
    const keep = (id: string) => (ids.push(id), id);

    // Three 60 ft x 40 ft decks. "parking" in the mark and use makes each a vehicle area.
    const deck = (level: string, mark: string) => keep(building.floor(ctx, { level, points: rect(0, 0, 60, 40), thickness: inch(10), mark, occupancy: "parking_garage" }));
    deck(p1, "PARKING DECK P1");
    deck(p2, "PARKING DECK P2");
    deck(p3, "PARKING ROOF P3");
    // Inverted tees under P2: 28 in deep leaves 7'-8"; 40 in deep leaves 6'-8".
    building.beam(ctx, { level: p2, from: at(20, 0), to: at(20, 40), width: inch(24), depth: inch(28), mark: "IT-1" });
    building.beam(ctx, { level: p2, from: at(40, 0), to: at(40, 40), width: inch(24), depth: inch(40), mark: "IT-2" });

    const wall = (level: string, from: Xy, to: Xy, height: number) =>
      building.wall(ctx, { level, from: at(from[0], from[1]), to: at(to[0], to[1]), thickness: inch(8), height: inch(height) });
    // Tier P1 is half below grade: full-height retaining walls east and west, 6'-4" walls north and south.
    wall(p1, [0, 0], [0, 40], 110);
    wall(p1, [60, 0], [60, 40], 110);
    wall(p1, [0, 0], [60, 0], 76);
    wall(p1, [0, 40], [60, 40], 76);
    // Tier P2: 42 in spandrels all round.
    const ring: readonly (readonly [Xy, Xy])[] = [[[0, 0], [60, 0]], [[60, 0], [60, 40]], [[60, 40], [0, 40]], [[0, 40], [0, 0]]];
    for (const [a, b] of ring) wall(p2, a, b, 42);
    // Roof P3: 42 in east and west, a 2'-0" parapet north, nothing modelled south.
    wall(p3, [0, 0], [0, 40], 42);
    wall(p3, [60, 0], [60, 40], 42);
    wall(p3, [0, 40], [60, 40], 24);

    // Stair tower against the east side: floors with an opening over the flights, and walls round it up to its roof.
    // The floors stop at the walls' outer faces (8 in walls on lines 1 ft, 13 ft and 77.5 ft).
    const tower = rect(60, 0.67, 77.83, 13.33);
    keep(building.floor(ctx, { level: p1, points: tower, thickness: inch(8), mark: "STAIR 1 FLOOR" }));
    for (const level of [p2, p3]) {
      keep(building.floor(ctx, { level, points: tower, holes: [rect(64, 1.5, 77, 12)], thickness: inch(8), mark: "STAIR 1 FLOOR" }));
    }
    const towerWalls: readonly (readonly [Xy, Xy])[] = [[[60, 1], [77.83, 1]], [[77.5, 1], [77.5, 13]], [[77.83, 13], [60, 13]]];
    for (const [a, b] of towerWalls) {
      building.wall(ctx, { level: p1, from: at(a[0], a[1]), to: at(b[0], b[1]), thickness: inch(8), topLevel: p3, topOffset: ft(8) });
    }
    // U stairs, 5 ft wide with 11 in treads. P1 to P2: 18 risers of 6.67 in. P2 to P3: 16 risers of 7.5 in.
    const stair = (level: string, topLevel: string, risers: number) => keep(building.stair(ctx, {
      level, topLevel, risers, flight1Risers: risers / 2, form: "u_shape", turn: "left", width: ft(5),
      from: at(64, 4), to: at(64 + ((risers / 2 - 1) * 11) / 12, 4),
    }));
    stair(p1, p2, 18);
    stair(p2, p3, 16);
    // A column left standing in the first flight.
    building.column(ctx, { level: p1, topLevel: p2, at: at(68, 5), section: "W8X31", width: inch(8), depth: inch(8) });

    const review = () => checks.buildingCode(ctx, { ids, status: ["fail", "unverified"] });
    const brief = (r: ReturnType<typeof review>) => ({
      summary: r.summary,
      items: r.items.map((i) => `${i.status.toUpperCase()} ${i.section} ${i.subject}: ${i.message}`),
    });
    const before = review();
    ctx.report("Building code, as the IBC 2021 limits stand", brief(before));
    ctx.report("Walls and columns standing in the stairs", checks.buildingCode(ctx, { ids, rules: ["architecture.stair_blocked"], status: ["fail"] }).items.map((i) => i.message));
    ctx.report("Openness of each garage tier", checks.buildingCode(ctx, { ids, rules: ["architecture.garage_openness"] }).items
      .map((i) => ({ tier: i.subject, status: i.status, ...i.values })));

    // The project's van-accessible route needs 98 in (8'-2"): a project setting, kept with the model.
    checks.configureRules(ctx, {
      rules: { "architecture.garage_clear_height": { params: { min_clear_height_in: 98 } } },
      note: "Van-accessible parking route: 98 in vertical clearance (ADA 2010 502.5)",
    });
    const after = checks.buildingCode(ctx, { ids, rules: ["architecture.garage_clear_height"] });
    ctx.report("Garage clear height with the project's 98 in limit", after.items.map((i) => ({ deck: i.elementIds[0], status: i.status, measured_in: i.measured, required_in: i.required })));
  },
});
