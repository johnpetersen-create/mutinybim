// SPDX-License-Identifier: Apache-2.0
/**
 * Desks in an open office, laid out the way an assistant should: read the room's constraints first, place
 * round them, then check the result and report it in the preview, so the person sees "every desk has a 36 in.
 * route to an exit" before approving.
 *
 * The setup builds a 12 m by 9 m office with an inswing door D-1, an outswing door D-2, a window and a
 * column. In a real model, skip the setup and pass the person's room (`space: "OF-1"`, or the selected space).
 *
 * 1. `building.roomConstraints` gives the outline, the doors with their leaf swings and a clear path in
 *    from each, the windows, what stands on the floor and the keep-clear zones.
 * 2. Stations (a 1500 x 750 mm desk with a 750 mm chair zone behind it) go on a grid with 1100 mm aisles,
 *    950 mm from the walls, skipping any spot that meets an obstruction (kept 450 mm off) or a keep-clear zone.
 *    The tests are on boxes round each outline, so they never let a desk into a zone: they can only skip
 *    a spot that would have fitted.
 * 3. `building.pathOfTravel` routes every seat to the nearest door for a 36 in. body, 32 in. in a doorway.
 * 4. `building.roomConstraints` again: no new desk may stand in a keep-clear zone. Then `checks.doorClearance`.
 *
 * A layout check, not a code determination. The desks are generic boxes with no product data.
 * Run it: `npm run example -- assistant-desk-layout`, or paste it to an assistant connected to MutinyBIM.
 */
import { building, checks, defineScript, units, type PlanPoint } from "@permitzip/bim-script";

const mm = units.mm;
// Clear of anything else in the model.
const X = 640_000;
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

const DESK = { width: 1500, depth: 750 };
const CHAIR_ZONE = 750;
const AISLE = 1100;
const FROM_WALL = 950;
const OFF_OBSTRUCTIONS = 450;

export default defineScript({
  kind: "layout",
  // The constraints and the routes read everything standing on the level.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Desks in an open office, laid out round the room's constraints");
    ctx.note({ publicNote: "Read the office's constraints, place desks round them, and check every desk reaches an exit." });

    // --- Setup: an office to lay out. Skip this in a real model. ---
    const level = building.level(ctx, { name: "Desk layout sample", elevation: mm(0) });
    // Walls on their centrelines, 150 mm thick: the south wall first, then east, north and west.
    const walls = building.walls(ctx, { level, points: rect(0, 0, 12000, 9000), closed: true, thickness: mm(150), height: mm(3000) });
    building.door(ctx, { wall: walls.element(1), along: mm(3000), width: units.in(36), height: units.in(84), mark: "D-1", swing: "inward" });
    building.door(ctx, { wall: walls.element(2), along: mm(6000), width: units.in(36), height: units.in(84), mark: "D-2", swing: "outward" });
    building.window(ctx, { wall: walls.element(3), along: mm(6000), width: mm(2400), height: mm(1500), sill: mm(900), mark: "W-1" });
    building.column(ctx, { level, at: at(6000, 4500), width: mm(400), depth: mm(400), height: mm(3000), mark: "C-1" });
    building.space(ctx, { level, number: "OF-1", name: "Open office", outline: rect(75, 75, 11925, 8925), use: "office_space" });

    // --- 1. Read what the layout must work round. ---
    const room = building.roomConstraints(ctx, { space: "OF-1" });
    const blocked = [
      ...room.obstructions.flatMap((o) => o.outlines.map((outline) => boxOf(outline, OFF_OBSTRUCTIONS))),
      ...room.keepOut.map((k) => boxOf(k.outline)),
    ];
    const inside = boxOf(room.outline, -FROM_WALL);

    // --- 2. Place stations on a grid, skipping every blocked spot. ---
    const station = DESK.depth + CHAIR_ZONE;
    const seats: { label: string; at: PlanPoint }[] = [];
    for (let y0 = inside.y0; y0 + station <= inside.y1; y0 += station + AISLE) {
      for (let x0 = inside.x0; x0 + DESK.width <= inside.x1; x0 += DESK.width + 100) {
        const spot = { x0, y0, x1: x0 + DESK.width, y1: y0 + station };
        if (blocked.some((b) => meets(spot, b))) continue;
        const label = `Desk ${seats.length + 1}`;
        building.furniture(ctx, { level, at: at(x0 + DESK.width / 2, y0 + CHAIR_ZONE + DESK.depth / 2), width: mm(DESK.width), depth: mm(DESK.depth), height: mm(740), label });
        // Where the person sits, in the chair zone south of the desk.
        seats.push({ label, at: at(x0 + DESK.width / 2, y0 + CHAIR_ZONE / 2) });
      }
    }

    // --- 3. Check: a 36 in. route from every seat to a door. ---
    const routes = building.pathOfTravel(ctx, {
      level, from: seats, to: room.doors.map((d) => d.mark || d.id), width: units.in(36), doorWidth: units.in(32),
    });
    const everyDesk = routes.summary.reached === seats.length && routes.routes.every((r) => r.clear);

    // --- 4. Check: nothing new in a keep-clear zone, and the doors' own clear floor. ---
    const after = building.roomConstraints(ctx, { space: "OF-1" });
    const desks = new Set(after.obstructions.filter((o) => o.label.startsWith("Desk ")).map((o) => o.id));
    const inZones = after.keepOut.filter((k) => k.standing.some((id) => desks.has(id))).map((k) => k.label);
    const doorFindings = checks.doorClearance(ctx, { level });

    ctx.report("Room constraints read", {
      room: `${room.number} ${room.name}`,
      doors: room.doors.map((d) => `${d.mark}: ${d.swing}`),
      windows: room.windows.map((w) => w.mark),
      obstructions: room.obstructions.map((o) => `${o.label} (${o.kind})`),
      keepOut: room.keepOut.map((k) => k.label),
      complete: room.complete,
    });
    ctx.report(`Every desk has a 36 in. route to an exit: ${everyDesk ? "yes" : "no"}`, {
      desks: seats.length, reached: routes.summary.reached, longest: routes.summary.longest,
      noRoute: routes.routes.filter((r) => r.status !== "reached").map((r) => ({ desk: r.from, status: r.status, why: r.message })),
    });
    ctx.report("Keep-clear zones with a new desk in them", inZones);
    ctx.report("Door clearance findings", doorFindings.map((f) => f.message));
  },
});
