// SPDX-License-Identifier: Apache-2.0
/**
 * Plumbing fixtures in a washroom, laid out the way an assistant should: read the room's constraints first,
 * place round them, then check the result and report it in the preview, so the person sees "every fixture
 * keeps its clear floor and has a 36 in. route to the door" before approving.
 *
 * The setup builds a 6 m by 3.6 m washroom with an inswing door D-1 in the west wall, a high window and
 * a pipe riser column in the north-east corner. In a real model, skip the setup and pass the person's room
 * (`space: "WR-1"`, or the selected space) and the wall the fixtures go on.
 *
 * 1. `building.roomConstraints` gives the outline, the door with its leaf swing and a clear path in, the
 *    window, what stands on the floor and the keep-clear zones.
 * 2. Three wall-hung water closets, then two lavatories, go along the north (wet) wall from west to east.
 *    Each keeps 15 in. from its centre to a side wall or the next fixture (30 in. centres) and its clear
 *    floor in front: 24 in. for a water closet, 30 in. for a lavatory, as the starter parts carry them.
 *    A spot is skipped while that box meets an obstruction or a keep-clear zone (the door's swing here).
 *    The tests are on boxes round each outline, so they never let a fixture into a zone.
 * 3. `building.roomConstraints` again: no fixture in a door's keep-clear zone, and nothing standing in any
 *    fixture's own clear floor zone.
 * 4. `building.pathOfTravel` routes from the front of every fixture's clear floor to the door for a 36 in.
 *    body, 32 in. in the doorway. Then `checks.doorClearance`.
 *
 * A layout check, not a code determination. The fixtures are the built-in starter parts with no product data.
 * Run it: `npm run example -- assistant-washroom-layout`, or paste it to an assistant connected to MutinyBIM.
 */
import { building, checks, defineScript, equipment, units, type PlanPoint } from "@permitzip/bim-script";

const mm = units.mm;
const IN = 25.4;
// Clear of anything else in the model.
const X = 660_000;
const Y = 300_000;
const at = (x: number, y: number) => ({ x: mm(X + x), y: mm(Y + y) });
const rect = (x0: number, y0: number, x1: number, y1: number) => [at(x0, y0), at(x1, y0), at(x1, y1), at(x0, y1)];
/** A plan point back in the room's own millimetres. */
const local = (p: PlanPoint) => ({ x: units.in_(p.x, "mm") - X, y: units.in_(p.y, "mm") - Y });

type Box = { x0: number; y0: number; x1: number; y1: number };
const boxOf = (outline: readonly PlanPoint[], grow = 0): Box => {
  const pts = outline.map(local);
  return {
    x0: Math.min(...pts.map((p) => p.x)) - grow, y0: Math.min(...pts.map((p) => p.y)) - grow,
    x1: Math.max(...pts.map((p) => p.x)) + grow, y1: Math.max(...pts.map((p) => p.y)) + grow,
  };
};
const meets = (a: Box, b: Box) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

/** The built-in starter fixtures: their plan size and the clear floor each carries in front of it. */
const FIXTURES = {
  wc: { type: "builtin:plumbing-wc-flushometer@1", prefix: "WC", depth: 25 * IN, clearFloor: 24 * IN },
  lav: { type: "builtin:plumbing-lavatory@1", prefix: "L", depth: 18 * IN, clearFloor: 30 * IN },
} as const;
const PLAN: readonly (keyof typeof FIXTURES)[] = ["wc", "wc", "wc", "lav", "lav"];
/** From a fixture's centre to a side wall or the next fixture's side zone: 30 in. centres. */
const SIDE = 15 * IN;
const STEP = 50;
const OFF_OBSTRUCTIONS = 50;

export default defineScript({
  kind: "layout",
  // The constraints and the routes read everything standing on the level.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Fixtures in a washroom, laid out round the room's constraints");
    ctx.note({ publicNote: "Read the washroom's constraints, place fixtures round them, and check each keeps its clear floor and reaches the door." });

    // --- Setup: a washroom to lay out. Skip this in a real model. ---
    const level = building.level(ctx, { name: "Washroom layout sample", elevation: mm(0) });
    // Walls on their centrelines, 150 mm thick: element 1 is the south wall, then east, north and west (north to south).
    const walls = building.walls(ctx, { level, points: rect(0, 0, 6000, 3600), closed: true, thickness: mm(150), height: mm(3000) });
    building.door(ctx, { wall: walls.element(4), along: mm(1000), width: units.in(36), height: units.in(84), mark: "D-1", swing: "inward" });
    building.window(ctx, { wall: walls.element(2), along: mm(1800), width: mm(1200), height: mm(600), sill: mm(1800), mark: "W-1" });
    building.column(ctx, { level, at: at(5625, 3225), width: mm(600), depth: mm(600), height: mm(3000), mark: "PR-1" });
    const space = building.space(ctx, { level, number: "WR-1", name: "Washroom", outline: rect(75, 75, 5925, 3525), use: "toilet_public" });

    // --- 1. Read what the layout must work round. ---
    const room = building.roomConstraints(ctx, { space });
    const blocked = [
      ...room.obstructions.flatMap((o) => o.outlines.map((outline) => boxOf(outline, OFF_OBSTRUCTIONS))),
      ...room.keepOut.map((k) => boxOf(k.outline)),
    ];
    const inside = boxOf(room.outline);
    // The wet wall: the room's north side. A fixture's back is its local +y, so it faces south at rotation 0.
    const wetWall = inside.y1;

    // --- 2. Place fixtures along the wet wall, west to east, skipping every blocked spot. ---
    const placed: { id: string; mark: string; kind: keyof typeof FIXTURES; front: PlanPoint }[] = [];
    const skipped: string[] = [];
    let next = inside.x0 + SIDE;
    for (const kind of PLAN) {
      const f = FIXTURES[kind];
      let cx = next;
      const spot = (x: number): Box => ({ x0: x - SIDE, y0: wetWall - f.depth - f.clearFloor, x1: x + SIDE, y1: wetWall });
      while (cx + SIDE <= inside.x1 && blocked.some((b) => meets(spot(cx), b))) cx += STEP;
      const mark = `${f.prefix}-${placed.filter((p) => p.kind === kind).length + 1}`;
      if (cx + SIDE > inside.x1) {
        skipped.push(mark);
        continue;
      }
      const part = equipment.place(ctx, { level, type: f.type, at: at(cx, wetWall - f.depth / 2), rotationDeg: 0, mark });
      // Where a person stands to reach the fixture: the outer edge of its clear floor.
      placed.push({ id: part.id, mark, kind, front: at(cx, wetWall - f.depth - f.clearFloor) });
      next = cx + 2 * SIDE;
    }

    // --- 3. Check: nothing in a door's zone, and every fixture's own clear floor empty. ---
    const after = building.roomConstraints(ctx, { space });
    const fixtureIds = new Set(placed.map((p) => p.id));
    const inDoorZones = after.keepOut
      .filter((k) => k.source !== "part_clearance" && k.standing.some((id) => fixtureIds.has(id)))
      .map((k) => k.label);
    const clearFloors = after.keepOut.filter((k) => k.source === "part_clearance" && fixtureIds.has(k.of));
    const blockedFloors = clearFloors.filter((k) => k.standing.length > 0).map((k) => ({ zone: k.label, standing: k.standing }));
    const everyFloorClear = after.complete && placed.length > 0 && inDoorZones.length === 0 &&
      new Set(clearFloors.map((k) => k.of)).size === placed.length && blockedFloors.length === 0;

    // --- 4. Check: a 36 in. route from in front of every fixture to the door. ---
    const routes = building.pathOfTravel(ctx, {
      level, from: placed.map((p) => ({ label: p.mark, at: p.front })), to: room.doors.map((d) => d.id),
      width: units.in(36), doorWidth: units.in(32),
    });
    const everyFixture = placed.length > 0 && routes.summary.reached === placed.length && routes.routes.every((r) => r.clear);
    const doorFindings = checks.doorClearance(ctx, { level });

    ctx.report("Room constraints read", {
      room: `${room.number} ${room.name}`,
      doors: room.doors.map((d) => `${d.mark}: ${d.swing}`),
      windows: room.windows.map((w) => w.mark),
      obstructions: room.obstructions.map((o) => `${o.label} (${o.kind})`),
      keepOut: room.keepOut.map((k) => k.label),
      complete: room.complete,
    });
    ctx.report("Fixtures placed", { placed: placed.map((p) => p.mark), skipped });
    ctx.report(`Every fixture keeps its clear floor: ${everyFloorClear ? "yes" : "no"}`, {
      zones: clearFloors.map((k) => k.label), blocked: blockedFloors, inDoorZones,
    });
    ctx.report(`Every fixture has a 36 in. route to the door: ${everyFixture ? "yes" : "no"}`, {
      fixtures: placed.length, reached: routes.summary.reached, longest: routes.summary.longest,
      noRoute: routes.routes.filter((r) => r.status !== "reached").map((r) => ({ fixture: r.from, status: r.status, why: r.message })),
    });
    ctx.report("Door clearance findings", doorFindings.map((f) => f.message));
  },
});
