// SPDX-License-Identifier: Apache-2.0
import {
  elementIsEmbedded, organizationOf, phaseCoversOverlap, phaseStatusAt,
  areaConvexPieces, asCeiling, ceilingHeightAtPoint, clipPolygonToConvex, elementMarkText, isAnalyticalStandIn, isOpenToStructure,
  lengthText, slabCutKinds, storedCeilingThicknessMm, surfaceFaceKinds, surfaceFaceRow, unitSystemOf,
  type BimElement, type Vec2, type Wall,
} from "@permitzip/bim-kernel";
import { activePackSet } from "@permitzip/bim-kernel/packs";
import { aabbOfPoints, aabbOverlap, loftConvex, p3, penetration, pointsInBand, type Aabb, type Convex, type P3 } from "../../geometry/convex";
import type { BodyRecord, Surface } from "../../index-state";
import { convexHull2, measuredFinding, measuredOnOutline, roofRegions, wallHeightsAt } from "../../shapes";
import { clip, feet } from "../format";
import type { LintElementKind, RuleContext, RuleDef } from "../registry";
import type { solidInWallOpening } from "./coordination";
import { isSiteSlabName, standsOn } from "./footprint";

/**
 * Building pieces that pass out through the building's own shell: a ceiling
 * through or above a roof, a beam into or through a roof, and structural
 * framing drawn as parts (a truss, a rafter) through a roof or an exterior
 * wall. All of it reads the real faces:
 * a roof's sloped facets less its openings, a ceiling's plane, a wall's top
 * at the station.
 *
 * Meeting by design is never reported:
 * - a ceiling that ends at the roof's slope, or laps into it by less than
 *   `EDGE_LAP_MM` in plan (the wall under the eave hides that strip);
 * - framing that touches or bears on a roof or wall, stands on a roof, or
 *   lies wholly inside the roof's own thickness (a rafter in its roof);
 * - a post, stud, plate or clip in its wall, and an end pocketed in a wall:
 *   only a piece that leaves both faces, one of them by `RUN_PAST_MM`, runs
 *   through;
 * - framing seated up to `SEAT_MM` into a wall's top (a birdsmouth);
 * - anything through an opening made for it, and phases that never meet;
 * - a part of a class set inside other bodies (`ObjectClass.embedded`), as the bars drawn natively aren't.
 */

export const CEILING_THROUGH_ROOF = "ceiling-through-roof";
/** What `clash-hard` says of a part measured on its outline box, under an id of its own. */
export const CLASH_OUTLINE = "clash-outline";

const MM_PER_IN = 25.4;
/** Rounding between faces that are drawn flush. */
const CONTACT_MM = 0.1;
/** A ceiling may sit this far into the roof over it before it is said to (the kernel's own warning when a ceiling is drawn allows the same). */
const CEILING_FIT_MM = 25;
/** A strip of ceiling this narrow inside a roof, and not out of its top, is the ceiling meeting the slope over a wall. */
const EDGE_LAP_MM = 6 * MM_PER_IN;
/** A roof that leaves less than this over a storey's floor is under that storey (its terrace), not over it. */
const ROOFED_STOREY_MM = 3 * 12 * MM_PER_IN;
/** Framing let into a wall's top by up to this much bears on it. */
const SEAT_MM = 4 * MM_PER_IN;
/** Framing runs through a wall when it carries on this far past one face; a post or plate thicker than its wall does not. */
const RUN_PAST_MM = 12 * MM_PER_IN;
/** How far past a wall's face to look for a floor. */
const PAST_WALL_MM = 12 * MM_PER_IN;
/** Far enough past a roof's face to hold whatever stands beyond it. */
const BEYOND_MM = 100_000;

const toleranceMm = (ctx: RuleContext): number => ctx.config.tolerance_in * MM_PER_IN;
const standIn = (ctx: RuleContext, id: string): boolean => isAnalyticalStandIn(ctx.model.elements[id]);

function called(label: string, el: BimElement): string {
  return `${label.toLowerCase()} ${elementMarkText(el).trim() || el.id}`;
}

const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function roofCalled(roof: BimElement): string {
  return called(surfaceFaceRow(roof.kind)?.label ?? "Roof", roof);
}

// ------------------------------------------------------------------ ceiling and roof

interface CeilingHit {
  readonly at: Vec2;
  /** The ceiling's top there, over the roof's underside and over its top. */
  readonly pastUndersideMm: number;
  readonly pastTopMm: number;
}

/** The narrowest width of a convex outline. */
function narrowest(poly: readonly Vec2[]): number {
  let least = Infinity;
  for (const [i, a] of poly.entries()) {
    const b = poly[(i + 1) % poly.length];
    if (!b) continue;
    const run = Math.hypot(b.x - a.x, b.y - a.y);
    if (run < 1e-6) continue;
    let far = 0;
    for (const p of poly) far = Math.max(far, Math.abs((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x)) / run);
    least = Math.min(least, far);
  }
  return Number.isFinite(least) ? least : 0;
}

/** A corner of the area a ceiling and a roof patch share, and how far the ceiling's top is past the roof's faces there. */
interface SharedCorner extends Vec2 {
  readonly pastUnderside: number;
  readonly pastTop: number;
}

/** The part of a convex outline where the ceiling's top stays more than `limit` past the underside: both are planes, so it is convex too. */
function deeperThan(corners: readonly SharedCorner[], limit: number): Vec2[] {
  const out: Vec2[] = [];
  let a = corners.at(-1);
  for (const b of corners) {
    const da = a ? a.pastUnderside - limit : 0;
    const db = b.pastUnderside - limit;
    if (a && (da > 0) !== (db > 0)) out.push({ x: a.x + ((b.x - a.x) * da) / (da - db), y: a.y + ((b.y - a.y) * da) / (da - db) });
    if (db > 0) out.push(b);
    a = b;
  }
  return out;
}

const centreOf = (poly: readonly Vec2[]): Vec2 => ({
  x: poly.reduce((sum, p) => sum + p.x, 0) / poly.length,
  y: poly.reduce((sum, p) => sum + p.y, 0) / poly.length,
});

function ceilingThroughRoof(ctx: RuleContext, el: BimElement): void {
  const ceiling = asCeiling(el);
  const level = ceiling ? ctx.model.elements[ceiling.levelId] : undefined;
  // An open area is a note on the ceiling plan: there is no board to stick out.
  if (!ceiling || level?.kind !== "level" || ceiling.outline.length < 3 || isOpenToStructure(ceiling) || isAnalyticalStandIn(el)) return;
  const floor = level.elevationMm;
  const own = storedCeilingThicknessMm(ceiling) ?? 0;
  const underAt = (p: Vec2) => floor + ceilingHeightAtPoint(ceiling, p);
  const extent = aabbOfPoints(ceiling.outline.map((p) => p3(p.x, p.y, underAt(p))));
  const near = ctx.surfacesNear({ min: { ...extent.min, z: Math.min(floor, extent.min.z) }, max: { ...extent.max, z: extent.max.z + own } });
  const fit = Math.max(CEILING_FIT_MM, toleranceMm(ctx));
  let board: ReturnType<typeof areaConvexPieces> | null = null;
  for (const surface of near) {
    const roofId = surface.elementId;
    const roof = roofId ? ctx.model.elements[roofId] : undefined;
    if (surface.kind !== "roof" || !roofId || !roof || standIn(ctx, roofId) || !ctx.coexists(ceiling.id, roofId)) continue;
    const row = surfaceFaceRow(roof.kind);
    if (!row) continue;
    board ??= areaConvexPieces(ceiling.outline, (ceiling.holes ?? []).filter((h) => h.length >= 3));
    let hit: CeilingHit | null = null;
    // Clear above the roof everywhere, or does some of the ceiling lie under or inside it?
    let clearAbove = true;
    let headroom = -Infinity;
    for (const region of ctx.once(`${CEILING_THROUGH_ROOF}.regions.${roofId}`, () => roofRegions(ctx.model.elements, roof)) ?? []) {
      for (const piece of board) {
        const shared = convexHull2(clipPolygonToConvex(piece, region.plan));
        if (shared.length < 3 || narrowest(shared) < 1) continue;
        const corners: SharedCorner[] = [];
        for (const p of shared) {
          const face = row.faceAt(roof, ctx.model.elements, p);
          if (!face) break;
          const top = underAt(p) + own;
          corners.push({ ...p, pastUnderside: top - face.underside, pastTop: top - face.top });
          headroom = Math.max(headroom, face.underside - floor);
          if (top - own < face.top - CONTACT_MM) clearAbove = false;
        }
        if (corners.length < shared.length) continue;
        const inRoof = deeperThan(corners, fit);
        if (inRoof.length < 3) continue;
        const outMm = Math.max(...corners.map((c) => c.pastTop));
        if (outMm <= fit && narrowest(inRoof) <= EDGE_LAP_MM) continue;
        const inMm = Math.max(...corners.map((c) => c.pastUnderside));
        if (hit && inMm <= hit.pastUndersideMm) continue;
        // Pin the strip that is highest, not a corner of the room.
        const worst = deeperThan(corners, inMm - Math.max(1, (inMm - fit) / 10));
        hit = { at: centreOf(worst.length ? worst : inRoof), pastUndersideMm: inMm, pastTopMm: outMm };
      }
    }
    if (!hit) continue;
    // Wholly above this roof: a storey standing on it, or a room with its own roof over it, is where it belongs.
    if (clearAbove && headroom < ROOFED_STOREY_MM) continue;
    const exposure = clearAbove ? missingCover(ctx, el, roof, hit.at, underAt(hit.at)) : null;
    if (clearAbove && exposure === null) continue;
    const units = unitSystemOf(ctx.model);
    const len = (mm: number) => lengthText(mm, units);
    const name = capital(called("Ceiling", ceiling));
    const over = roofCalled(roof);
    const by = lengthText(hit.pastUndersideMm, units, { round: "up" });
    ctx.emit({
      rule: CEILING_THROUGH_ROOF, severity: "error", elementIds: [ceiling.id, roofId],
      message: clip(exposure !== null
        ? `${name} is above ${over}, ${len(hit.pastTopMm - own)} over its top, ${exposure}`
        : hit.pastTopMm > fit
          ? `${name} comes out through ${over}: it reaches ${len(hit.pastTopMm)} above the roof's top`
          : `${name} runs ${len(hit.pastUndersideMm)} into the underside of ${over}`),
      at: { level: ctx.levelNameOf(ceiling), x_ft: feet(hit.at.x), y_ft: feet(hit.at.y), z_ft: feet(underAt(hit.at)) },
      fix: { tool: "bim_run_script", hint: clip(`lower the ceiling by at least ${by}, slope it with the roof, or end it where it meets the roof`, 120) },
    });
  }
}

/** Why the ceiling is exposed, or null if another roof or floor covers it throughout the overlap. */
function missingCover(ctx: RuleContext, ceiling: BimElement, roof: BimElement, at: Vec2, z: number): string | null {
  const org = organizationOf(ctx.model);
  const partial: BimElement[] = [];
  for (const s of ctx.surfacesAt(at.x, at.y)) {
    if ((s.kind !== "roof" && s.kind !== "slab") || s.bottom < z - CEILING_FIT_MM) continue;
    if (s.elementId === null) return null; // Linked surfaces have no local phases.
    const cover = ctx.model.elements[s.elementId];
    if (!cover || isAnalyticalStandIn(cover)) continue;
    if (phaseCoversOverlap(org, cover, ceiling, roof)) return null;
    partial.push(cover);
  }
  const reason = "with no roof or floor over it";
  if (!partial.length) return reason;
  // An old roof can give way to a new one without leaving an uncovered phase.
  const stands = (el: BimElement, index: number) => {
    const status = phaseStatusAt(org, el, index);
    return status === "existing" || status === "new" || status === "temporary";
  };
  const gap = org.phases.find((_, i) => stands(ceiling, i) && stands(roof, i) && !partial.some((cover) => stands(cover, i)));
  return gap ? `${reason} in phase ${gap.entry.name}` : null;
}

/** A ceiling has no clash body, so a change to its roof, its level or a floor over it reaches the rule through these kinds. */
function ceilingReads(): readonly LintElementKind[] {
  const set = activePackSet();
  return set.memo(`lint.${CEILING_THROUGH_ROOF}.reads`, () => {
    const faced = surfaceFaceKinds(set).filter((kind) => surfaceFaceRow(kind, set)?.role !== "ceiling");
    return [...new Set(["level", "organization", ...faced, ...slabCutKinds()])] as LintElementKind[];
  });
}

/** A ceiling that crosses a roof, or lies above it. A ceiling is no obstacle to the clash rules: devices sit in it by design. */
export const ceilingThroughRoofRule: RuleDef = {
  id: CEILING_THROUGH_ROOF,
  title: "A ceiling comes out through a roof, or lies above it",
  version: 2,
  pack: "coordination",
  constructability: "through the shell",
  hardClash: true,
  severity: "error",
  scope: "element",
  kinds: ["ceiling"],
  get reads() {
    return ceilingReads();
  },
  run: ceilingThroughRoof,
};

// ------------------------------------------------------------------ framing parts and the shell

interface RoofSolid {
  readonly solid: Convex;
  /** Everything past the underside, past the top, and short of the underside. */
  readonly pastUnderside: Convex;
  readonly pastTop: Convex;
  readonly under: Convex;
  /** The patch's plan, at every height. */
  readonly column: Convex;
  readonly underside: readonly P3[];
  readonly top: readonly P3[];
  readonly box: Aabb;
}

const raised = (face: readonly P3[], by: number): P3[] => face.map((q) => p3(q.x, q.y, q.z + by));

function roofSolids(ctx: RuleContext, roof: BimElement): readonly RoofSolid[] {
  return ctx.once(`clash-hard.roof-solids.${roof.id}`, () => (roofRegions(ctx.model.elements, roof) ?? []).map(({ underside, top }) => {
    const solid = loftConvex(underside, top);
    return {
      solid, underside, top, column: loftConvex(raised(underside, -BEYOND_MM), raised(underside, BEYOND_MM)), box: aabbOfPoints(solid.points),
      pastUnderside: loftConvex(underside, raised(underside, BEYOND_MM)),
      pastTop: loftConvex(top, raised(top, BEYOND_MM)),
      under: loftConvex(raised(underside, -BEYOND_MM), underside),
    };
  }));
}

/**
 * A part must go below the underside where the part actually lies. This rules
 * out a flashing within the roof and a leg outside the eave. Count openings:
 * a collar may meet the roof beside its throat. When the part as a whole
 * doesn't span the roof, a single solid can still cross both faces of a facet.
 * A hanger stopping within the thickness doesn't cross the top.
 */
export function crossesRoofFace(ctx: RuleContext, solids: readonly Convex[], roof: BimElement, spans: boolean): boolean {
  const faces = ctx.once(`clash-hard.part-roof.${roof.id}`, () => {
    const material = roofRegions(ctx.model.elements, roof);
    if (!material?.length) return null;
    const tol = toleranceMm(ctx) + CONTACT_MM;
    return [...material, ...(roofRegions(ctx.model.elements, roof, "openings") ?? [])]
      .map(({ underside, top }) => ({
        under: loftConvex(raised(underside, -BEYOND_MM), raised(underside, -tol)),
        over: loftConvex(raised(top, -tol), raised(top, BEYOND_MM)),
      }));
  });
  if (!faces) return true;
  return solids.some((solid) => faces.some(({ under, over }) =>
    penetration(solid, under) > 0 && (spans || penetration(solid, over) > 0)));
}

interface Piece {
  readonly solid: Convex;
  readonly box: Aabb;
}

function emitFraming(ctx: RuleContext, el: BimElement, body: BodyRecord, otherId: string, at: P3, message: string, hint: string): void {
  const found = measuredFinding("error", message, [body.pieces()]);
  ctx.emit({
    rule: measuredOnOutline(body.pieces()) ? CLASH_OUTLINE : "clash-hard", severity: found.severity, elementIds: [el.id, otherId],
    at: { level: ctx.levelNameOf(el), x_ft: feet(at.x), y_ft: feet(at.y), z_ft: feet(at.z) },
    message: clip(found.message),
    fix: { tool: "bim_move_elements", hint: clip(hint, 120) },
  });
}

const middle = (a: Aabb, b: Aabb): P3 => {
  const mid = (axis: "x" | "y" | "z") => (Math.max(a.min[axis], b.min[axis]) + Math.min(a.max[axis], b.max[axis])) / 2;
  return p3(mid("x"), mid("y"), mid("z"));
};

/** A plan point in a convex patch, or on its edge. */
function overPatch(face: readonly P3[], q: P3): boolean {
  let left = false, right = false;
  let a = face.at(-1);
  for (const b of face) {
    if (a) {
      const off = ((b.x - a.x) * (q.y - a.y) - (b.y - a.y) * (q.x - a.x)) / Math.max(Math.hypot(b.x - a.x, b.y - a.y), 1e-9);
      if (off > CONTACT_MM) left = true;
      if (off < -CONTACT_MM) right = true;
    }
    a = b;
  }
  return !(left && right);
}

/**
 * How far a piece rises straight up past a roof face, or `atLeast` when that
 * is more: what lowering it must make up. On a slope this is more than the
 * depth square to the face. The face is one plane over its patch, so the
 * piece's highest corner over that plane answers it. Only a piece whose
 * highest corner lies outside the patch needs the search.
 */
function riseOver(piece: Piece, face: readonly P3[], atLeast: number): number {
  const [o, p, q] = face;
  if (!o || !p || !q) return atLeast;
  const n = {
    x: (p.y - o.y) * (q.z - o.z) - (p.z - o.z) * (q.y - o.y),
    y: (p.z - o.z) * (q.x - o.x) - (p.x - o.x) * (q.z - o.z),
    z: (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x),
  };
  if (Math.abs(n.z) < 1e-6) return atLeast;
  let clear = atLeast;
  let highest: P3 | null = null;
  for (const c of piece.solid.points) {
    const over = c.z - o.z + (n.x * (c.x - o.x) + n.y * (c.y - o.y)) / n.z;
    if (over <= clear) continue;
    clear = over;
    highest = c;
  }
  if (!highest || overPatch(face, highest)) return clear;
  let meets = atLeast;
  while (clear - meets > CONTACT_MM) {
    const mid = (clear + meets) / 2;
    if (penetration(piece.solid, loftConvex(raised(face, mid), raised(face, mid + BEYOND_MM))) > 0) meets = mid;
    else clear = mid;
  }
  return meets;
}

/** The framing hangs below the roof and carries on up past its underside, into or out of the roof's material. */
function framingThroughRoof(ctx: RuleContext, el: BimElement, body: BodyRecord, pieces: readonly Piece[], roof: BimElement): void {
  const tol = toleranceMm(ctx) + CONTACT_MM;
  const regions = roofSolids(ctx, roof);
  let at: P3 | null = null;
  let deepest = tol;
  for (const region of regions) {
    for (const piece of pieces) {
      if (!aabbOverlap(piece.box, region.box) || penetration(piece.solid, region.solid) <= CONTACT_MM) continue;
      const depth = penetration(piece.solid, region.pastUnderside, "separation");
      if (depth <= deepest) continue;
      deepest = depth;
      at = middle(piece.box, region.box);
    }
  }
  if (!at) return;
  // A web can cross the roof while the chord it carries lies clear above it, so measure the whole part.
  const reach = (of: "pastUnderside" | "pastTop" | "under" | "column") =>
    Math.max(0, ...regions.flatMap((region) => pieces.map((piece) => penetration(piece.solid, region[of], "separation"))));
  // Framing with nothing below the roof stands on it, or lies inside its thickness.
  if (reach("under") <= tol) return;
  const edge = reach("column");
  const rise = (face: "underside" | "top") => regions.reduce((most, region) => pieces.reduce((sofar, piece) => riseOver(piece, region[face], sofar), most), 0);
  const past = rise("underside");
  const out = rise("top");
  const units = unitSystemOf(ctx.model);
  const name = elementMarkText(el).trim() || ctx.name(el.id);
  const over = roofCalled(roof);
  if (edge < past) {
    // It is beside the roof, not under it: the short way out is sideways.
    emitFraming(ctx, el, body, roof.id, at, `${name} runs ${lengthText(edge, units)} into the edge of ${over}`,
      `move ${name} ${lengthText(edge, units, { round: "up" })} clear of the roof's edge, or lower it by at least ${lengthText(past, units, { round: "up" })}`);
    return;
  }
  emitFraming(ctx, el, body, roof.id, at,
    out > tol ? `${name} comes out through ${over}, ${lengthText(out, units)} past its top` : `${name} runs ${lengthText(past, units)} into the underside of ${over}`,
    `lower ${name} by at least ${lengthText(past, units, { round: "up" })} or raise ${over}`);
}

/** Outdoors at this height: past the building's floors and rooms, or over a lower roof. A roof overhead is only an overhang. */
function outdoors(ctx: RuleContext, id: string, at: P3): boolean {
  let under: Surface | null = null;
  for (const s of ctx.surfacesAt(at.x, at.y)) {
    if (standsOn(s) > at.z || (s.kind === "slab" && isSiteSlabName(s.name)) || (s.elementId !== null && !ctx.coexists(id, s.elementId))) continue;
    if (!under || standsOn(s) > standsOn(under)) under = s;
  }
  return !under || under.kind === "roof";
}

/** The part carries on through an exterior wall: out of both faces, deeper than a seat in the wall's top. */
function framingThroughWall(ctx: RuleContext, el: BimElement, body: BodyRecord, pieces: readonly Piece[], wall: Wall, wallBody: BodyRecord, inOpening: typeof solidInWallOpening): void {
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0) || !(wall.thickness > 0)) return;
  const half = wall.thickness / 2;
  const tol = toleranceMm(ctx) + CONTACT_MM;
  const across = (p: P3) => ((p.x - wall.start.x) * -dy + (p.y - wall.start.y) * dx) / length;
  const through: Convex[] = [];
  let at: { readonly station: number; readonly z: number } | null = null;
  const past = { left: 0, right: 0 };
  for (const { solid } of pieces) {
    let lo = Infinity, hi = -Infinity;
    for (const p of solid.points) {
      const d = across(p);
      lo = Math.min(lo, d);
      hi = Math.max(hi, d);
    }
    if (-lo - half <= tol || hi - half <= tol || Math.max(-lo, hi) - half < RUN_PAST_MM) continue;
    const seen = convexHull2(pointsInBand(solid, across, half, CONTACT_MM).map((p) => ({ x: ((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / length, y: p.z })));
    const x0 = Math.max(0, Math.min(...seen.map((p) => p.x))), x1 = Math.min(length, Math.max(...seen.map((p) => p.x)));
    if (seen.length < 3 || x1 - x0 <= CONTACT_MM) continue;
    const h0 = wallHeightsAt(wall, wallBody, x0), h1 = wallHeightsAt(wall, wallBody, x1);
    const met = clipPolygonToConvex(seen, [{ x: x0, y: h0.baseMm }, { x: x1, y: h1.baseMm }, { x: x1, y: h1.topMm }, { x: x0, y: h0.topMm }]);
    if (met.length < 3) continue;
    const u = (p: Vec2) => (p.x - x0) / (x1 - x0);
    const belowTop = Math.max(...met.map((p) => h0.topMm + (h1.topMm - h0.topMm) * u(p) - p.y));
    const aboveBase = Math.max(...met.map((p) => p.y - h0.baseMm - (h1.baseMm - h0.baseMm) * u(p)));
    if (belowTop <= SEAT_MM + CONTACT_MM || aboveBase <= tol) continue;
    through.push(solid);
    past.left = Math.max(past.left, hi - half);
    past.right = Math.max(past.right, -lo - half);
    const c = centreOf(met);
    at ??= { station: c.x, z: c.y };
  }
  if (!at) return;
  const opening = inOpening(ctx.model, through, wall, wallBody.box, el);
  if (opening && "fit" in opening) return;
  const point = (off: number): P3 => p3(wall.start.x + (dx * at.station - dy * off) / length, wall.start.y + (dy * at.station + dx * off) / length, at.z);
  const left = outdoors(ctx, el.id, point(half + PAST_WALL_MM)), right = outdoors(ctx, el.id, point(-half - PAST_WALL_MM));
  // A floor or room on both sides: a partition, where framing over the rooms commonly passes.
  if (!left && !right) return;
  const units = unitSystemOf(ctx.model);
  const name = ctx.name(el.id);
  const which = called("Wall", wall);
  emitFraming(ctx, el, body, wall.id, point(0),
    left !== right ? `${name} runs through exterior ${which}, ${lengthText(left ? past.left : past.right, units)} past its outside face` : `${name} runs through ${which}`,
    opening
      ? `resize or re-centre ${ctx.name(opening.missed.void.elementId)} so ${name} passes clear, or end ${name} at ${which}`
      : `end ${name} at ${which}, stop the wall under it, or cut an opening for it`);
}

/**
 * `clash-hard` (or `clash-outline`) for a beam or a part in the structure role. It starts no clash
 * with services, other framing or partitions: only with the shell. A beam is
 * checked against roofs only: `struct.member_clash` reads it against walls
 * and slabs. `inOpening` is the clash rules' own test for a part in a wall
 * opening.
 */
export function framingThroughShell(ctx: RuleContext, el: BimElement, inOpening: typeof solidInWallOpening, rule: "clash-hard" | typeof CLASH_OUTLINE): void {
  if ((el.kind !== "part" && el.kind !== "beam") || (ctx.pairsFrom !== null && !ctx.pairsFrom.has(el.id)) || isAnalyticalStandIn(el)) return;
  const body = ctx.body(el.id);
  // What is set inside other bodies (a dowel, an embedded plate) is meant to stand out of them.
  if (body?.kind !== "structure" || elementIsEmbedded(ctx.model.elements, el)) return;
  let pieces: Piece[] | null = null;
  for (const other of ctx.obstaclesNear(body.box)) {
    const met = other.elementId ? ctx.model.elements[other.elementId] : undefined;
    if (!met || (other.kind !== "roof" && (met.kind !== "wall" || el.kind === "beam")) || isAnalyticalStandIn(met) || !ctx.coexists(el.id, met.id)) continue;
    if (body.layer !== null && other.layer !== null && body.layer !== other.layer) continue;
    if (measuredOnOutline(body.pieces()) !== (rule === CLASH_OUTLINE)) return;
    pieces ??= body.pieces().map((solid) => ({ solid, box: aabbOfPoints(solid.points) }));
    if (met.kind === "wall") framingThroughWall(ctx, el, body, pieces, met, other, inOpening);
    else framingThroughRoof(ctx, el, body, pieces, met);
  }
}
