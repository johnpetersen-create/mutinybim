// SPDX-License-Identifier: Apache-2.0
import {
  ceilingHeightAtPoint, ceilingPlanPieces, ceilingsAlong, ceilingThicknessMm, clipPolygonToConvex, elementMarkText,
  elementsOfKind, elevationText, isAnalyticalStandIn, isOpenToStructure, lengthText, partHosting, signedPolygonArea, unitSystemOf,
  type BimElement, type Ceiling, type Vec2,
} from "@permitzip/bim-kernel";
import { aabbOfPoints, aabbOverlap, p3, pointsInBand, verticalSpan, type Convex } from "../../geometry/convex";
import type { BodyRecord } from "../../index-state";
import { convexHull2 } from "../../shapes";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef } from "../registry";

/**
 * Things that pass straight through a ceiling with no opening for them: a
 * roof ladder, a tall cabinet, a duct riser.
 *
 * A ceiling has no clash body, because devices sit in it by design, so the
 * pair rules (`clash-hard`) never meet one. This rule reads the ceiling's own
 * plane, thickness and holes against the body's real section at that height,
 * and sizes the opening from that section.
 *
 * Equipment that goes above the ceiling (`partHosting` says `ceiling_space`: a
 * VAV box, an inline fan) has no trim to show in the room, so any of it below
 * the ceiling is reported, and the fix is to raise it, not to cut a hole.
 * Anything else that hangs less than `BELOW_MM` below is read as trim. So a
 * shallow dip by equipment whose type states no mounting goes unreported: it
 * can't be told from a cassette unit.
 *
 * A part is a warning: it can't be built as drawn, but a ceiling is cut on
 * site. A pipe or duct riser is only listed (info, under its own rule id), as
 * `penetration` lists one through a floor. Left alone, because the ceiling is built round or for them:
 * - what sits in or hangs from the ceiling: a part `partHosting` puts on
 *   the ceiling, or an air terminal, light or electrical device it doesn't put
 *   on a wall or a floor;
 * - structure, walls, and whatever stands inside a wall that runs up past the
 *   ceiling (a pipe drop, a stud);
 * - hardware that holds up a run (`supportedRunId`);
 * - what an escutcheon or a plate covers (`cover_up_to_in`);
 * - anything in an opening that fits it, an exposed area ("open to
 *   structure"), and phases that never meet.
 *
 * Linked ceilings are clash bodies already (`linkedContact`).
 */

export const CEILING_NO_OPENING = "ceiling-no-opening";
export const CEILING_RISER_OPENING = "ceiling-riser-opening";

const MM_PER_IN = 25.4;
/** What hangs less than this below a ceiling is its trim, grille or lens, not something passing through. */
const BELOW_MM = 6 * MM_PER_IN;
/** Rounding between faces drawn flush. */
const CONTACT_MM = 0.1;
/** Shared area under this is arithmetic, not material. */
const AREA_EPS_MM2 = 1;
const CEILING_DEVICES: ReadonlySet<string> = new Set(["air_terminal", "lighting_fixture", "electrical_device"]);

/** Explicit hosting takes precedence over a category's usual ceiling trim. */
function crossingKind(ctx: RuleContext, el: BimElement, body: BodyRecord): "above" | "opening" | null {
  if (body.kind === "structure" || isAnalyticalStandIn(el)) return null;
  if (el.kind === "run_segment") return body.plumb ? "opening" : null;
  if (el.kind !== "part" || el.supportedRunId !== undefined) return null;
  const type = ctx.model.elements[el.typeId];
  if (type?.kind !== "part_type") return null;
  const mode = partHosting(type.id, type.definition, el.mount)?.mode;
  if (mode === "ceiling_space") return "above";
  if (mode === "ceiling" || (CEILING_DEVICES.has(type.definition.category) && mode !== "wall_face" && mode !== "floor")) return null;
  return "opening";
}

/** The diameter of a round outline, or null. A body draws a circle as a polygon inside it, whose flats are closer together than the real thing is wide. */
function roundSizeMm(ring: readonly Vec2[]): number | null {
  if (ring.length < 8) return null;
  const x = ring.reduce((sum, p) => sum + p.x, 0) / ring.length;
  const y = ring.reduce((sum, p) => sum + p.y, 0) / ring.length;
  const radii = ring.map((p) => Math.hypot(p.x - x, p.y - y));
  const radius = Math.max(...radii);
  return radius - Math.min(...radii) <= Math.max(CONTACT_MM, radius * 0.01) ? 2 * radius : null;
}

/** The smallest rectangle round a convex outline, long side first: a turned part needs a turned opening, not a bigger one. */
function smallestRectangle(ring: readonly Vec2[]): readonly [number, number] {
  const round = roundSizeMm(ring);
  if (round !== null) return [round, round];
  let best: [number, number] = [Infinity, Infinity];
  for (const [i, a] of ring.entries()) {
    const b = ring[(i + 1) % ring.length] ?? a;
    const run = Math.hypot(b.x - a.x, b.y - a.y);
    if (run < CONTACT_MM) continue;
    const along = ring.map((p) => ((b.x - a.x) * (p.x - a.x) + (b.y - a.y) * (p.y - a.y)) / run);
    const across = ring.map((p) => ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / run);
    const length = Math.max(...along) - Math.min(...along);
    const width = Math.max(...across) - Math.min(...across);
    if (length * width < best[0] * best[1]) best = length >= width ? [length, width] : [width, length];
  }
  return best;
}

/** One piece of a body where it passes the board. */
interface Section {
  readonly ring: Vec2[];
  /** How far the piece reaches below the ceiling's underside. */
  readonly belowMm: number;
}

/** The body's plan section where it passes the board, one convex outline per piece, or null when it doesn't reach from `leastBelowMm` under it to over it. */
function sectionAt(pieces: readonly Convex[], undersideAt: (p: Vec2) => number, thicknessMm: number, tolMm: number, leastBelowMm: number): Section[] | null {
  let above = -Infinity;
  const depths = pieces.map((piece) => {
    let below = -Infinity;
    for (const p of piece.points) {
      const d = p.z - undersideAt(p);
      below = Math.max(below, -d);
      above = Math.max(above, d - thicknessMm);
    }
    return below;
  });
  if (!depths.some((depth) => depth >= leastBelowMm) || above <= tolMm) return null;
  const half = thicknessMm / 2;
  return pieces.map((piece, i) => ({ ring: convexHull2(pointsInBand(piece, (p) => p.z - undersideAt(p) - half, half, CONTACT_MM)), belowMm: depths[i] ?? -Infinity }))
    .filter(({ ring }) => ring.length >= 3 && signedPolygonArea(ring) > AREA_EPS_MM2);
}

/** Whether a section stands in the ceiling's board by more than the tolerance (a bar thinner than that counts once a quarter of it does). */
function meetsBoard(ceiling: Ceiling, ring: readonly Vec2[], tolMm: number): boolean {
  const { min, max } = aabbOfPoints(ring.map((p) => p3(p.x, p.y, 0)));
  const inset = Math.min(tolMm, smallestRectangle(ring)[1] / 4);
  return ceilingPlanPieces(ceiling).some((board) => board.min.x < max.x && board.max.x > min.x && board.min.y < max.y && board.max.y > min.y &&
    Math.abs(signedPolygonArea(clipPolygonToConvex(board.ring, ring, inset))) > AREA_EPS_MM2);
}

/** Whether a wall that runs up past the board holds the whole section: a pipe drop in its partition. */
function insideWall(ctx: RuleContext, el: BimElement, outline: readonly Vec2[], undersideAt: (p: Vec2) => number, thickness: number): boolean {
  // Clip against the same sloping faces used to section the crossing. A flat
  // partition can clear the center while leaving a corner exposed.
  const edges = outline.map(({ x, y }) => {
    const under = undersideAt({ x, y });
    return { x, y, under, top: under + thickness };
  });
  const near = aabbOfPoints(edges.flatMap(({ x, y, under, top }) => [p3(x, y, under), p3(x, y, top)]));
  return ctx.obstaclesNear(near).some((b) => {
    const wall = b.elementId === null ? undefined : ctx.model.elements[b.elementId];
    if (b.linkedKind !== "wall" && wall?.kind !== "wall") return false;
    if (wall && !ctx.coexists(el.id, wall.id)) return false;
    return b.pieces().some((piece) => edges.every(({ x, y, under, top }) => {
      const span = verticalSpan(piece, x, y, 1);
      return span !== null && span.lo <= under && span.hi >= top - CONTACT_MM;
    }));
  });
}

function crossings(ctx: RuleContext, el: BimElement): void {
  const body = ctx.body(el.id);
  if (!body) return;
  const kind = crossingKind(ctx, el, body);
  if (!kind) return;
  const { min, max } = body.box;
  const middle = (min.y + max.y) / 2;
  const tol = ctx.config.tolerance_in * MM_PER_IN;
  const goesAbove = kind === "above";
  const leastBelow = goesAbove ? tol + CONTACT_MM : BELOW_MM;
  if (max.z - min.z < leastBelow) return;
  const cover = typeof ctx.params.cover_up_to_in === "number" ? ctx.params.cover_up_to_in * MM_PER_IN : 0;
  for (const level of elementsOfKind(ctx.model.elements, "level")) {
    // A ceiling hangs over its own floor, so a level at or above the body's top has none in its way.
    if (level.elevationMm >= max.z) continue;
    for (const ceiling of ceilingsAlong(ctx.model.elements, level.id, { x: min.x, y: middle }, { x: max.x, y: middle }, (max.y - min.y) / 2)) {
      if (isOpenToStructure(ceiling) || isAnalyticalStandIn(ceiling) || !ctx.coexists(el.id, ceiling.id)) continue;
      const undersideAt = (p: Vec2) => level.elevationMm + ceilingHeightAtPoint(ceiling, p);
      const thickness = ceilingThicknessMm(ceiling);
      const board = aabbOfPoints(ceiling.outline.map((p) => p3(p.x, p.y, undersideAt(p))));
      if (!aabbOverlap(body.box, { min: board.min, max: p3(board.max.x, board.max.y, board.max.z + thickness) })) continue;
      const section = sectionAt(body.pieces(), undersideAt, thickness, tol, leastBelow);
      const met = section?.filter(({ ring }) => meetsBoard(ceiling, ring, tol)) ?? [];
      if (!section || met.length === 0) continue;
      // A unit may rest on the ceiling and drop a collar through its own opening: only what is in the board and shows below it counts.
      const belowMm = met.reduce((depth, s) => Math.max(depth, s.belowMm), -Infinity);
      if (goesAbove && belowMm < leastBelow) continue;
      const outline = convexHull2(section.flatMap(({ ring }) => ring));
      const [length, width] = smallestRectangle(outline);
      if (length <= cover + CONTACT_MM) continue;
      const at = { x: (Math.min(...outline.map((p) => p.x)) + Math.max(...outline.map((p) => p.x))) / 2, y: (Math.min(...outline.map((p) => p.y)) + Math.max(...outline.map((p) => p.y))) / 2 };
      const under = undersideAt(at);
      if (insideWall(ctx, el, outline, undersideAt, thickness)) continue;
      const place = { ...at, z: under };
      if (goesAbove) reportTooLow(ctx, el, ceiling, belowMm, thickness, place, under - level.elevationMm);
      else report(ctx, el, ceiling, outline, [length, width], place, under - level.elevationMm);
    }
  }
}

/** Above-ceiling equipment that shows in the room. A hole wouldn't help: it has to go up, or the ceiling down. */
function reportTooLow(ctx: RuleContext, el: BimElement, ceiling: Ceiling, belowMm: number, thicknessMm: number, at: Vec2 & { readonly z: number }, heightMm: number): void {
  const units = unitSystemOf(ctx.model);
  const board = `ceiling ${clip(elementMarkText(ceiling).trim() || ceiling.id, 32)}`;
  ctx.emit({
    rule: CEILING_NO_OPENING,
    severity: "warning",
    elementIds: [el.id, ceiling.id],
    at: { level: ctx.levelNameOf(ceiling), x_ft: feet(at.x), y_ft: feet(at.y), z_ft: feet(at.z) },
    message: clip(`${clip(ctx.name(el.id), 48)} goes above the ceiling, but hangs ${lengthText(belowMm, units)} below ${board} at ${elevationText(heightMm, units)}`),
    fix: { tool: "bim_run_script", hint: clip(`raise it at least ${lengthText(belowMm + thicknessMm, units, { round: "up" })}, or lower the ceiling there. If it is made to show, set its type's hosting to "ceiling"`, 140) },
  });
}

function report(ctx: RuleContext, el: BimElement, ceiling: Ceiling, outline: readonly Vec2[], size: readonly [number, number], at: Vec2 & { readonly z: number }, heightMm: number): void {
  const units = unitSystemOf(ctx.model);
  const [length, width] = size.map((mm) => lengthText(mm, units, { round: "up" }));
  const opening = `${length} x ${width}`;
  const name = clip(ctx.name(el.id), 48);
  const board = `ceiling ${clip(elementMarkText(ceiling).trim() || ceiling.id, 32)}`;
  const height = elevationText(heightMm, units);
  const missed = (ceiling.holes ?? []).some((hole) => hole.length >= 3 && Math.abs(signedPolygonArea(clipPolygonToConvex(hole, outline))) > AREA_EPS_MM2);
  ctx.emit({
    ...(el.kind === "part" ? { rule: CEILING_NO_OPENING, severity: "warning" } : { rule: CEILING_RISER_OPENING, severity: "info" }),
    elementIds: [el.id, ceiling.id],
    at: { level: ctx.levelNameOf(ceiling), x_ft: feet(at.x), y_ft: feet(at.y), z_ft: feet(at.z) },
    message: clip(missed
      ? `${name} doesn't fit the opening in ${board} at ${height}: it needs one at least ${opening}`
      : `${name} passes through ${board} at ${height} with no opening: it needs one at least ${opening}`),
    fix: { tool: "bim_run_script", hint: clip(missed ? `enlarge or move the opening to at least ${opening}, centred on it` : `cut an opening at least ${opening} there (edit_ceiling holes), or stop it below the ceiling`, 120) },
  });
}

/** One rule per claim: a finding is accepted by its rule and elements, so a warning and an info never share an id. */
function crossingRule(rule: Pick<RuleDef, "id" | "version" | "severity" | "title" | "kinds">): RuleDef {
  return {
    ...rule,
    pack: "coordination",
    hardClash: true,
    scope: "element",
    // A ceiling has no body, so an edit to it, to its level or to the phases reaches what passes through it only this way.
    reads: ["ceiling", "level", "organization"],
    params: {
      cover_up_to_in: {
        type: "number", default: 6, unit: "in", min: 0, max: 48,
        description: "What is up to this wide each way at the ceiling (a pipe, a rod, a post) is finished with an escutcheon or a plate and is not reported.",
      },
    },
    run: crossings,
  };
}

export const ceilingCrossingRules: readonly RuleDef[] = [
  crossingRule({ id: CEILING_NO_OPENING, version: 3, severity: "warning", kinds: ["part"], title: "A part passes through a ceiling with no opening that fits it, or equipment that goes above the ceiling hangs below it" }),
  crossingRule({ id: CEILING_RISER_OPENING, version: 2, severity: "info", kinds: ["run_segment"], title: "A pipe or duct riser passes through a ceiling with no opening that fits it" }),
];
