// SPDX-License-Identifier: Apache-2.0
import {
  areaConvexPieces, ceilingHeightAtPoint, ceilingPlanPieces, ceilingsAlong, ceilingThicknessMm, clearanceBounds, clipPolygonToConvex,
  elementsOfKind, isAnalyticalStandIn, isOpenToStructure, lengthText, signedPolygonArea,
  mountedGeometry, partBaseMm, partClearances, placeClearance, resolveClearances, resolveElementMaterial, resolveGeometry, unitSystemOf,
  type BimElement, type Ceiling, type ClearanceFace, type PartInstance, type PlacedClearance, type Vec2,
} from "@permitzip/bim-kernel";
import { clip, feet, measurePair, prismConvex, type Aabb, type BodyRecord, type Convex, type RuleContext, type RuleDef } from "@permitzip/bim-lint";

/**
 * Mechanical equipment with no room to be serviced: an air handler woven
 * between roof trusses fits, and nobody can reach it.
 *
 *   equipment-service-space
 *     - equipment that states no service side: no space of the stated size
 *       (30 in. by 30 in. by default, the working space IMC 306.1 asks for in
 *       front of an appliance's control side) is clear beside it or under it.
 *       One clear side is enough: the model doesn't say which side is served.
 *       Beside it, that space is 30 in. high as well (our figure, the code
 *       gives none), level with the unit's underside or with its top. So a
 *       gap between a truss's webs counts only where a person fits.
 *     - equipment that states its service access: a ceiling that doesn't lift
 *       out cuts through that space. What else stands in a stated space is
 *       `clearance-intrusion`, in the shared clearance rules.
 *
 * A ceiling lifts out when it has a tile grid, its own or its material's, as
 * plans draw it. An opening in a ceiling inside the space counts as the way
 * through. The rule doesn't check the way to the equipment, whether it can be
 * taken out, or a unit above a closed ceiling with clear space beside it.
 *
 * Select: the equipment. Fix: move it or what is in the way, or state where it is serviced.
 */

export const EQUIPMENT_SERVICE_SPACE_RULE_ID = "equipment-service-space";

const MM_PER_IN = 25.4;
/** Zones that say where a person works on the equipment. */
const SERVICE_PURPOSES: ReadonlySet<string> = new Set(["service_access", "working_space"]);
/** The top is left out: a space over a unit is no use to someone who can't stand beside it or under it. */
const TRIED: ReadonlyArray<readonly [face: ClearanceFace, words: string]> = [["front", "front"], ["back", "back"], ["left", "left"], ["right", "right"], ["bottom", "below"]];
/** Steps a trial space slides along a face. */
const SLIDE_MM = 100;
const MAX_SLIDES = 40;

interface Space {
  readonly corners: PlacedClearance["corners"];
  readonly bottomMm: number;
  readonly topMm: number;
}

interface Obstacle {
  readonly name: string;
  readonly id: string | null;
}

/** The space pulled in by the tolerance on every side, so touching isn't being inside. */
function inset(space: Space, tolMm: number): Space | null {
  const [a, b, c, d] = space.corners;
  const along = Math.hypot(b.x - a.x, b.y - a.y), across = Math.hypot(d.x - a.x, d.y - a.y);
  if (along <= 2 * tolMm || across <= 2 * tolMm || space.topMm - space.bottomMm <= 2 * tolMm) return null;
  const u = { x: ((b.x - a.x) / along) * tolMm, y: ((b.y - a.y) / along) * tolMm };
  const v = { x: ((d.x - a.x) / across) * tolMm, y: ((d.y - a.y) / across) * tolMm };
  return {
    corners: [
      { x: a.x + u.x + v.x, y: a.y + u.y + v.y }, { x: b.x - u.x + v.x, y: b.y - u.y + v.y },
      { x: c.x - u.x - v.x, y: c.y - u.y - v.y }, { x: d.x + u.x - v.x, y: d.y + u.y - v.y },
    ],
    bottomMm: space.bottomMm + tolMm, topMm: space.topMm - tolMm,
  };
}

function boxOf(space: Space): Aabb {
  const xs = space.corners.map((p) => p.x), ys = space.corners.map((p) => p.y);
  return { min: { x: Math.min(...xs), y: Math.min(...ys), z: space.bottomMm }, max: { x: Math.max(...xs), y: Math.max(...ys), z: space.topMm } };
}

const meets = (a: Aabb, b: Aabb): boolean =>
  a.min.x < b.max.x && b.min.x < a.max.x && a.min.y < b.max.y && b.min.y < a.max.y && a.min.z < b.max.z && b.min.z < a.max.z;

/** Tiles in a grid lift out; board, plaster and wood don't. A ceiling with no material reads as the one plans draw it in. */
function liftsOut(ctx: RuleContext, ceiling: Ceiling): boolean {
  return ceiling.grid !== undefined || (resolveElementMaterial(ctx.model, ceiling)?.surfaceHatch?.startsWith("grid_") ?? false);
}

/** A closed ceiling that passes through the space, unless it has an opening there. Lowest storey first. */
function ceilingThrough(ctx: RuleContext, part: PartInstance, space: Space): Obstacle | null {
  const levels = ctx.once(`${EQUIPMENT_SERVICE_SPACE_RULE_ID}.levels`, () => elementsOfKind(ctx.model.elements, "level").sort((a, b) => a.elevationMm - b.elevationMm || (a.id < b.id ? -1 : 1)));
  const { min, max } = boxOf(space);
  const middle = (min.y + max.y) / 2;
  for (const level of levels) {
    if (level.elevationMm > space.topMm) break;
    const nearby = ceilingsAlong(ctx.model.elements, level.id, { x: min.x, y: middle }, { x: max.x, y: middle }, (max.y - min.y) / 2);
    for (const ceiling of nearby.sort((p, q) => (p.id < q.id ? -1 : 1))) {
      if (!ctx.coexists(part.id, ceiling.id) || isAnalyticalStandIn(ceiling) || isOpenToStructure(ceiling) || liftsOut(ctx, ceiling)) continue;
      const thickness = ceilingThicknessMm(ceiling);
      // Use the same indexed ceiling pieces as penetration checks. Heights
      // on a sloping plane reach their extremes at the clipped corners.
      const crosses = (ring: readonly Vec2[]) => {
        const overlap = clipPolygonToConvex(ring, space.corners);
        if (overlap.length < 3 || Math.abs(signedPolygonArea(overlap)) < 1e-6) return false;
        const heights = overlap.map((p) => level.elevationMm + ceilingHeightAtPoint(ceiling, p));
        return Math.min(...heights) < space.topMm && Math.max(...heights) + thickness > space.bottomMm;
      };
      if (!ceilingPlanPieces(ceiling).some((piece) => crosses(piece.ring))) continue;
      // This is an opening check. Required hatch size depends on the equipment.
      if (ceiling.holes?.some((hole) => areaConvexPieces(hole).some(crosses))) continue;
      return { name: ctx.name(ceiling.id), id: ceiling.id };
    }
  }
  return null;
}

/** What can stand in a trial space. The unit's own ducts count: they take the room, though they join it. */
function solidsNear(ctx: RuleContext, part: PartInstance, own: Aabb, near: Aabb): BodyRecord[] {
  return ctx.obstaclesNear(near).filter((b) => {
    if (b.elementId === part.id) return false;
    if (b.linked) {
      if (b.linkedKind === "space" || b.linkedKind === "opening" || b.linkedKind === "covering" || b.linkedKind === "furniture") return false;
      // A deck is never a copy of the unit. Test its real intersection even
      // when the unit is recessed into it.
      if (b.linkedKind === "slab" || b.linkedKind === "roof") return true;
      // Only a box and a plan hull are known. One that takes in most of the unit is its copy, or something hollow round it.
      const over = (["x", "y", "z"] as const).map((k) => Math.max(0, Math.min(own.max[k], b.box.max[k]) - Math.max(own.min[k], b.box.min[k])) / Math.max(1, own.max[k] - own.min[k]));
      return over.reduce((share, s) => share * s, 1) < 0.5;
    }
    const el = b.elementId === null ? undefined : ctx.model.elements[b.elementId];
    return el !== undefined && el.kind !== "room" && el.kind !== "opening" && !isAnalyticalStandIn(el) && ctx.coexists(part.id, el.id);
  });
}

/** What stops the space on one face, or null when it is clear somewhere along it. */
function blockedBy(ctx: RuleContext, part: PartInstance, at: (offsetMm: number) => Space | null, reachMm: number, solids: readonly BodyRecord[]): Obstacle | null {
  const steps = Math.min(MAX_SLIDES, Math.ceil(reachMm / SLIDE_MM));
  const offsets = [0, ...Array.from({ length: steps }, (_, i) => ((i + 1) * reachMm) / steps).flatMap((o) => [o, -o])];
  let first: Obstacle | null = null;
  for (const offset of offsets) {
    const space = at(offset);
    if (!space) return first;
    const box = boxOf(space);
    let solid: Convex | null = null;
    let hit: Obstacle | null = null;
    let deepest = 0;
    for (const body of solids) {
      if (!meets(box, body.box)) continue;
      solid ??= prismConvex(space.corners, space.bottomMm, space.topMm);
      const met = measurePair([solid], body.pieces(), 0);
      if (met.kind !== "overlap" || (hit && met.depthMm <= deepest)) continue;
      // The one furthest into the space is what a person would name.
      deepest = met.depthMm;
      hit = { name: body.linked ? `${body.linked.name} (linked)` : ctx.name(body.elementId ?? ""), id: body.elementId };
      if (first) break;
    }
    hit ??= ceilingThrough(ctx, part, space);
    if (!hit) return null;
    first ??= hit;
  }
  return first;
}

function checkUnstated(ctx: RuleContext, part: PartInstance, unitBox: Aabb): void {
  const type = ctx.model.elements[part.typeId];
  if (type?.kind !== "part_type") return;
  const tol = ctx.config.tolerance_in * MM_PER_IN;
  const depth = Number(ctx.params.depth_in) * MM_PER_IN, width = Number(ctx.params.width_in) * MM_PER_IN, height = Number(ctx.params.height_in) * MM_PER_IN;
  // The housing, as clearance zones measure it: hanger wires and rods are left out.
  const local = clearanceBounds(mountedGeometry(resolveGeometry(type.definition, part.values), part.mount));
  const [lx, ly, lz] = [0, 1, 2].map((k) => (local.max[k] ?? 0) - (local.min[k] ?? 0)) as [number, number, number];
  if (!(lx > 0 && ly > 0 && lz > 0)) return;
  const base = partBaseMm(ctx.model, part);
  const bottom = base + local.min[2];
  const near: Aabb = {
    min: { x: unitBox.min.x - depth - width, y: unitBox.min.y - depth - width, z: bottom - Math.max(depth, height) },
    max: { x: unitBox.max.x + depth + width, y: unitBox.max.y + depth + width, z: bottom + Math.max(lz, height) },
  };
  const solids = solidsNear(ctx, part, unitBox, near);
  // A supporting surface stops at the bottom of the trial space and so
  // fails its strict overlap test. Keep overhead slabs and roofs in the
  // same geometric test as every other obstruction, on every side.
  const level = ctx.model.elements[part.levelId];
  const blocked: Array<{ readonly where: string; readonly by: Obstacle }> = [];
  /** Whether a space from this elevation up would start under the floor of the unit's own level, drawn or not. */
  const underFloor = (fromMm: number) => level?.kind === "level" && bottom >= level.elevationMm - 1 && fromMm < level.elevationMm;
  for (const [face, where] of TRIED) {
    const under = face === "bottom";
    const long = !under && (face === "front" || face === "back") ? ly : lx;
    // Slid along the face as far as the space still covers the face, or the face still backs all of it.
    const reach = Math.abs(long - width) / 2;
    const at = (riseMm: number) => (offset: number): Space | null => {
      const [zone] = resolveClearances([{ id: "service", name: "Service space", purpose: "service_access", face, depth, width, height: under ? width : height, offset }], undefined, local, Number);
      return zone ? inset(placeClearance(zone, part, base + riseMm, base), tol) : null;
    };
    if (!at(0)(0)) return; // Too small for the tolerance: not judged.
    if (under) {
      const by = underFloor(bottom - depth) ? { name: "the floor", id: null } : blockedBy(ctx, part, at(0), reach, solids);
      if (!by) return;
      blocked.push({ where, by });
      continue;
    }
    const by = blockedBy(ctx, part, at(0), reach, solids);
    if (!by) return;
    // Level with the unit's top instead: a unit high on a wall is worked on from lower down.
    const rise = lz - height;
    if (!(rise < 0 && underFloor(bottom + rise)) && !blockedBy(ctx, part, at(rise), reach, solids)) return;
    blocked.push({ where, by });
  }
  const units = unitSystemOf(ctx.model);
  // Name each thing once, with the sides it stops.
  const sides = new Map<string, string[]>();
  for (const { where, by } of blocked) {
    sides.set(by.name, [...(sides.get(by.name) ?? []), where]);
  }
  const inWay = [...sides].map(([name, where]) => `${clip(name, 40)} (${where.join(", ")})`).join(", ");
  const ids = [...new Set(blocked.flatMap(({ by }) => (by.id ? [by.id] : [])))].sort();
  ctx.emit({
    rule: EQUIPMENT_SERVICE_SPACE_RULE_ID,
    severity: "warning",
    elementIds: [part.id],
    ...(ids.length ? { dependencyIds: ids } : {}),
    at: { level: ctx.levelNameOf(part), x_ft: feet(part.position.x), y_ft: feet(part.position.y), z_ft: feet(bottom) },
    message: clip(`${ctx.name(part.id)} has no clear ${lengthText(depth, units)} x ${lengthText(width, units)} service space beside or below it: ${inWay}`),
    fix: { tool: "bim_move_elements", hint: clip(`move ${ctx.name(part.id)} or what is in the way, or give it a service_access clearance where it is serviced`, 120) },
  });
}

function checkStated(ctx: RuleContext, part: PartInstance, zones: readonly PlacedClearance[]): void {
  const tol = ctx.config.tolerance_in * MM_PER_IN;
  const owner = ctx.name(part.id);
  for (const zone of zones) {
    const space = inset(zone, tol);
    const ceiling = space && ceilingThrough(ctx, part, space);
    if (!ceiling?.id) continue;
    ctx.emit({
      rule: EQUIPMENT_SERVICE_SPACE_RULE_ID,
      severity: "warning",
      subject: zone.id,
      elementIds: [part.id, ceiling.id],
      at: { level: ctx.levelNameOf(part), x_ft: feet((zone.corners[0].x + zone.corners[2].x) / 2), y_ft: feet((zone.corners[0].y + zone.corners[2].y) / 2), z_ft: feet(zone.bottomMm) },
      message: clip(`${clip(ceiling.name, 50)} cuts through ${clip(owner, 50)}'s ${clip(zone.name.toLowerCase(), 40)}, and it doesn't lift out`),
      fix: { tool: "bim_run_script", hint: clip(`leave an access opening in ${ceiling.name} there, use a lay-in tile ceiling, or move ${owner}`, 120) },
    });
  }
}

export const serviceSpaceRule: RuleDef = {
  id: EQUIPMENT_SERVICE_SPACE_RULE_ID,
  version: 1,
  pack: "clearance",
  severity: "warning",
  title: "Mechanical equipment with no clear space to service it, or a closed ceiling through its service access",
  scope: "element",
  kinds: ["part"],
  // A ceiling has no body, its type says whether it lifts out, and phases say what stands beside the unit.
  // An edit to a solid near the unit already puts the unit in the edit's own scope.
  reads: ["ceiling", "element_type", "organization"],
  params: {
    depth_in: { type: "number", default: 30, unit: "in", min: 12, max: 60, description: "How far out from the equipment the service space reaches, for equipment that states no service access of its own. IMC 306.1 asks for 30 in." },
    height_in: { type: "number", default: 30, unit: "in", min: 12, max: 80, description: "How high the space beside the equipment is. IMC 306.1 gives no height." },
    width_in: { type: "number", default: 30, unit: "in", min: 12, max: 60, description: "How wide that space is along the equipment. IMC 306.1 asks for 30 in." },
  },
  run(ctx, el: BimElement) {
    if (el.kind !== "part" || el.planned !== undefined) return;
    const type = ctx.model.elements[el.typeId];
    if (type?.kind !== "part_type" || type.definition.category !== "mechanical_equipment") return;
    const stated = partClearances(ctx.model, el).filter((z) => SERVICE_PURPOSES.has(z.purpose));
    if (stated.length > 0) return checkStated(ctx, el, stated);
    const body = ctx.body(el.id);
    if (body) checkUnstated(ctx, el, body.box);
  },
};
