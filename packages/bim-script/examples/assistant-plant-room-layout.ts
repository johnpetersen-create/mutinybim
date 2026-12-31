// SPDX-License-Identifier: Apache-2.0
/**
 * Mechanical equipment in a plant room, laid out the way an assistant should: read the room's constraints
 * first, place equipment round door swings, clear paths and columns with room for service access, verify
 * plan fit and equipment removal with `documents.technicalRoomFit`, then run post-layout clash and
 * circulation checks so the person sees pass/fail evidence before approving.
 *
 * The setup builds a 6.4 m by 4.6 m plant room with an inward-swinging 1000 mm service door D-1 in the
 * south wall and a structural column C-1 in the north-east corner, plus a compact alternate region
 * PR-1-TIGHT for the plan-fit comparison. In a real model, skip the setup and pass the person's room
 * (`space: "PR-1"`, or the selected space) and equipment types.
 *
 * 1. `building.roomConstraints` reads the room outline, door swing and clear path, existing column
 *    obstruction and keep-clear zones.
 * 2. An air-handling unit (`AHU-1`, with duct inlet `in`, 900 mm front `service` clearance and 600 mm top
 *    `headroom` clearance) and a pump skid (`P-1`, with 750 mm front `service` clearance) are placed along
 *    the north wall facing south toward the service aisle, skipping any spot that meets an obstruction,
 *    a keep-clear zone or another unit's service zone.
 * 3. `documents.technicalRoomFit` checks `AHU-1` (footprint, `in` inlet, `service` and `headroom`
 *    clearances, and its removal path through door D-1) in the laid-out plant room `PR-1` against a tight
 *    comparison alcove `PR-1-TIGHT`.
 * 4. Post-layout checks: `building.roomConstraints` again (nothing in the door's keep-clear zones and
 *    nothing standing in any equipment's own clearance zone), `checks.clashes` on the level,
 *    `building.pathOfTravel` (36 in. route from the front of each unit's service zone to D-1), and
 *    `checks.doorClearance`.
 *
 * A layout check, not a code determination or rigging sign-off. The equipment types are synthetic samples.
 * Run it: `npm run example -- assistant-plant-room-layout`, or paste it to an assistant connected to MutinyBIM.
 */
import { building, checks, defineScript, documents, equipment, parts, units, type PlanPoint } from "@permitzip/bim-script";

const mm = units.mm;
// Clear of anything else in the model.
const X = 680_000;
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

const WALL_GAP = 150;
const SIDE_GAP = 400;
const OFF_OBSTRUCTIONS = 300;
const STEP = 100;

export default defineScript({
  kind: "layout",
  // Room constraints, technicalRoomFit aisle checks, clashes and routes read every element on the level.
  reads: { all: true },
  parameters: {},
  run(ctx) {
    ctx.label("Plant room equipment laid out round room constraints and checked for fit and removal");
    ctx.note({
      publicNote: "Read the plant room's constraints, place mechanical equipment round door swings and obstructions, check plan fit and removal with documents.technicalRoomFit, and run clash and path-of-travel checks.",
    });

    // --- Setup: a plant room and synthetic equipment types. Skip this in a real model. ---
    const level = building.level(ctx, { name: "Plant room layout sample", elevation: mm(0) });
    // Walls on their centrelines, 200 mm thick: south (1), east (2), north (3), west (4).
    const walls = building.walls(ctx, { level, points: rect(0, 0, 6400, 4600), closed: true, thickness: mm(200), height: mm(3400) });
    // 1000 mm inward-swinging service door in the south wall, west jamb hinged ("start"), swings left (into the room).
    const doorId = building.door(ctx, {
      wall: walls.element(1), along: mm(1600), width: mm(1000), height: mm(2100), mark: "D-1", swing: "inward",
    });
    building.column(ctx, { level, at: at(5850, 4050), width: mm(500), depth: mm(500), height: mm(3400), mark: "C-1" });
    const space = building.space(ctx, { level, number: "PR-1", name: "Plant room", outline: rect(100, 100, 6300, 4500), use: "storage" });
    // A shallower alternate region to prove technicalRoomFit catches a pinched service clearance and removal path.
    const tightRegion = building.space(ctx, {
      level, number: "PR-1-TIGHT", name: "Tight plant alcove", outline: rect(100, 2900, 6300, 4500), use: "storage",
    });

    const ahuDef = parts.part("Sample air handler", { type: "Plant room sample", category: "mechanical_equipment" });
    // Local +x is front: at rotationDeg -90, front faces south (-y) toward the service aisle and door.
    ahuDef.box({ length: mm(800), width: mm(1200), height: mm(1100) });
    ahuDef.connector("front", { id: "in", label: "Return inlet", shape: "rect", width: mm(400), height: mm(250), domain: "duct", systemKind: "return_air" });
    ahuDef.clearance({ id: "service", name: "AHU service access", purpose: "service_access", face: "front", depth: mm(900) });
    ahuDef.clearance({ id: "headroom", name: "AHU top headroom", purpose: "service_access", face: "top", depth: mm(600) });

    const pumpDef = parts.part("Sample pump skid", { type: "Plant room sample", category: "mechanical_equipment" });
    pumpDef.box({ length: mm(500), width: mm(900), height: mm(700) });
    pumpDef.connector("front", { id: "in", label: "Suction inlet", shape: "round", diameter: mm(100), domain: "pipe", systemKind: "chilled_water_supply" });
    pumpDef.clearance({ id: "service", name: "Pump service access", purpose: "service_access", face: "front", depth: mm(750) });

    const ahuTypeId = ctx.id("plant-ahu");
    const pumpTypeId = ctx.id("plant-pump");
    ctx.edit({
      type: "save_part_types",
      label: "Sample plant room equipment types",
      types: [
        { typeId: ahuTypeId, definition: ahuDef.build() },
        { typeId: pumpTypeId, definition: pumpDef.build() },
      ],
    });

    // --- 1. Read the plant room's constraints before placing anything. ---
    const room = building.roomConstraints(ctx, { space });
    const blocked: Box[] = [
      ...room.obstructions.flatMap((o) => o.outlines.map((outline) => boxOf(outline, OFF_OBSTRUCTIONS))),
      ...room.keepOut.map((k) => boxOf(k.outline)),
    ];
    const inside = boxOf(room.outline);
    const northWall = inside.y1;

    // --- 2. Place equipment along the north wall facing south (-90 deg), keeping footprint + service clear. ---
    const plan = [
      { mark: "AHU-1", typeId: ahuTypeId, depth: 800, width: 1200, service: 900 },
      { mark: "P-1", typeId: pumpTypeId, depth: 500, width: 900, service: 750 },
    ] as const;

    const placed: {
      readonly id: string;
      readonly mark: string;
      readonly center: PlanPoint;
      readonly serviceFront: PlanPoint;
    }[] = [];
    let nextX = inside.x0 + SIDE_GAP;
    for (const item of plan) {
      let x0 = nextX;
      const yTop = northWall - WALL_GAP;
      const candidate = (x: number): Box => ({
        x0: x,
        y0: yTop - item.depth - item.service,
        x1: x + item.width,
        y1: yTop,
      });
      while (x0 + item.width <= inside.x1 - SIDE_GAP && blocked.some((b) => meets(candidate(x0), b))) {
        x0 += STEP;
      }
      if (x0 + item.width > inside.x1 - SIDE_GAP) {
        throw new Error(`No clear spot along the north wall for ${item.mark}`);
      }
      const cx = x0 + item.width / 2;
      const cy = yTop - item.depth / 2;
      const part = equipment.place(ctx, {
        level, type: item.typeId, at: at(cx, cy), height: mm(0), rotationDeg: -90, mark: item.mark,
      });
      const reserve = candidate(x0);
      blocked.push({ x0: reserve.x0 - SIDE_GAP, y0: reserve.y0, x1: reserve.x1 + SIDE_GAP, y1: reserve.y1 });
      placed.push({
        id: part.id,
        mark: item.mark,
        center: at(cx, cy),
        // Where a technician stands to reach the unit: the outer edge of its front service clearance.
        serviceFront: at(cx, yTop - item.depth - item.service - 100),
      });
      nextX = x0 + item.width + SIDE_GAP;
    }

    const ahu = placed[0]!;
    const ahuLocal = local(ahu.center);
    // --- 3. Check plan fit and removal path for AHU-1 via documents.technicalRoomFit. ---
    const basisSheet = documents.sheet(ctx, { number: "M-299", name: "Plant room layout fit basis", titleBlock: "ansi_b_mutinybim" });
    const leaf = { doorId, hinge: "start" as const, swingsTo: "left" as const };
    // Pull south from AHU-1 into the open service aisle, align with D-1 (x = 1600), and exit to the door's inside face (y = 100).
    const removalPath = [at(ahuLocal.x, ahuLocal.y), at(ahuLocal.x, 1900), at(1600, 1900), at(1600, 100)];
    const fit = documents.technicalRoomFit(ctx, {
      equipmentId: ahu.id,
      drawingBasisIds: [basisSheet],
      inletIds: ["in"],
      clearanceIds: ["service", "headroom"],
      variants: [
        { name: "Laid-out plant room (PR-1)", regionId: space, removal: { ...leaf, path: removalPath } },
        { name: "Tight comparison alcove (PR-1-TIGHT)", regionId: tightRegion, removal: { ...leaf, path: [at(ahuLocal.x, ahuLocal.y), at(1600, 100)] } },
      ],
    });
    const laidOutFit = fit.variants[0]!;
    const plantRoomFitPasses = laidOutFit.footprint.status === "inside_plan"
      && laidOutFit.inlets.every((i) => i.status === "inside_plan")
      && laidOutFit.clearances.every((c) => c.status === "inside_plan")
      && laidOutFit.removal?.status === "clear";

    // --- 4. Post-layout checks: roomConstraints, clashes, pathOfTravel, doorClearance. ---
    const after = building.roomConstraints(ctx, { space });
    const placedIds = new Set(placed.map((p) => p.id));
    const inDoorZones = after.keepOut
      .filter((k) => k.source !== "part_clearance" && k.standing.some((id) => placedIds.has(id)))
      .map((k) => k.label);
    const serviceZones = after.keepOut.filter((k) => k.source === "part_clearance" && placedIds.has(k.of));
    const blockedService = serviceZones
      .filter((k) => k.standing.length > 0)
      .map((k) => ({ zone: k.label, standing: k.standing }));
    const clearancesClear = after.complete && inDoorZones.length === 0
      && new Set(serviceZones.map((k) => k.of)).size === placed.length
      && blockedService.length === 0;

    const clashFindings = checks.clashes(ctx, { level });
    const clashErrors = clashFindings.filter((f) => f.severity === "error");

    const routes = building.pathOfTravel(ctx, {
      level,
      from: placed.map((p) => ({ label: p.mark, at: p.serviceFront })),
      to: room.doors.map((d) => d.id),
      width: units.in(36),
      doorWidth: units.in(32),
    });
    const everyRouteClear = routes.summary.reached === placed.length && routes.routes.every((r) => r.clear);
    const doorFindings = checks.doorClearance(ctx, { level });

    ctx.report("Room constraints read", {
      room: `${room.number} ${room.name}`,
      doors: room.doors.map((d) => `${d.mark}: ${d.swing}`),
      obstructions: room.obstructions.map((o) => `${o.label} (${o.kind})`),
      keepOut: room.keepOut.map((k) => k.label),
      complete: room.complete,
    });
    ctx.report("Equipment placed", placed.map((p) => ({ mark: p.mark, id: p.id })));
    ctx.report(`Technical room fit passes for PR-1: ${plantRoomFitPasses ? "yes" : "no"}`, {
      variants: fit.variants.map((v) => ({
        option: v.name,
        footprint: v.footprint.status,
        inlets: v.inlets.map((i) => ({ id: i.id, status: i.status })),
        clearances: v.clearances.map((c) => ({ id: c.id, status: c.status })),
        removal: v.removal ? { status: v.removal.status, doorWideEnough: v.removal.doorWideEnough, blockedBy: v.removal.blockedBy, reasons: v.removal.reasons } : null,
      })),
      notChecked: fit.notChecked,
    });
    ctx.report(`Every equipment clearance stays empty: ${clearancesClear ? "yes" : "no"}`, {
      zones: serviceZones.map((k) => k.label),
      blockedService,
      inDoorZones,
    });
    ctx.report(`Every equipment service front has a 36 in. route to D-1: ${everyRouteClear ? "yes" : "no"}`, {
      equipment: placed.length,
      reached: routes.summary.reached,
      longest: routes.summary.longest,
      noRoute: routes.routes.filter((r) => r.status !== "reached").map((r) => ({ equipment: r.from, status: r.status, why: r.message })),
    });
    ctx.report(`Level clash check clean: ${clashErrors.length === 0 ? "yes" : "no"}`, {
      totalFindings: clashFindings.length,
      errors: clashErrors.map((f) => f.message),
      doorClearanceFindings: doorFindings.map((f) => f.message),
    });
  },
});
