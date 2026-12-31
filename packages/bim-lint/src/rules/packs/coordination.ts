import { assignedMaterialId, faceHoldsUp, forEachRingEdge, inspectPlanRings, isWallEndSide, planHostHoles, pointInOutline, portInfo, surfaceFaceRow, type PortRef, lineLikeOf, linkedCopyLine, wallRecessOf, pipeRow, tradeSizeEnvelope, wallBodyProfile, wallSpan, elementsOfKind, fineLengthText, hostVoidsOf, hostState, isAnalyticalStandIn, isOpeningAccessory, openingWrapOf, partFootprint, partIsSlab, partToWorld, organizationOf, phaseCoversOverlap, lengthText, sizeHeight, sizeWidth, unitSystemOf, SEATED_TOLERANCE_MM, type BimElement, type ElementId, type ModelState, type UnitSystem, type Vec2, type Wall, RECESS_MIN_WALL_MM, wallCutsOf } from "@permitzip/bim-kernel";
import { castInHost, inBoreOf, isCastInPair, pastHost, pastSeat, seatOf } from "../../cast-in";
import { facetDepthMm, growAabb, measurePair, pointsInBand, sharedCentre, type Aabb, type Convex, type ConvexCorners, type P3, type PairMeasure } from "../../geometry/convex";
import { linkedFaceCrossing } from "../../geometry/linked-faces";
import { extrusionFootprint, footprintArea, sharedFootprintArea, type Footprint } from "../../geometry/footprint-overlap";
import { slabOpeningPieces, standsInOpening } from "../../geometry/slab-overlap";
import { middleBase, voidBase, voidBox } from "../../geometry/wall-cuts";
import { heldToStructure, isMemberPart } from "../../body-pairs";
import { boxGap, depthText, enoughDepthMm, leastNeighborGapMm, measureNeighborPair, moveOutText } from "../../measure-bodies";
import { nearPlumb, type BodyRecord } from "../../index-state";
import { clashSize, boreEntries, componentMissingClassBody, convexHull2, isHollowBody, isHollowPart, measuredFinding, measuredOnOutline, partMaterialPieces, levelElevation, roofOpeningPieces, wallHeightsAt, elementShape, withoutClashSolid } from "../../shapes";
import { storedDuct } from "../../stored-mechanical";
import { linkedMountOf, type LinkedMount } from "../../linked-mount";
import { FIT_SLACK_MM, fitInStudSpace, squareToWall, studExitWords, studOverrunWords, type StudExit, withinWallHeights, type StudOverrun } from "../../stud-space";
import { pairAsItIs, RECESS_REASON } from "../../wall-as-it-is";
import { clip, feet } from "../format";
import { emitNotChecked } from "../not-checked";
import type { RuleContext, RuleDef } from "../registry";
import { finish, type Steps } from "../../turns";
import { linkedDrawingRules } from "./linked-drawings";
import { bearsOnThisWall } from "./footprint";
import { bearingContact } from "./bearing-contact";
import { CLASH_OUTLINE, framingThroughShell, crossesRoofFace } from "./shell-crossings";

/**
 * Clashes between solids: ours against ours, ours against linked models.
 * Deterministic geometry with tolerance classes (LINT-CLASH-ENGINE.md):
 *
 * - clash-hard: the solids overlap by more than the tolerance (0.5 in.).
 * - clash-self: the same, between two runs of one system (a duct crossing
 *   itself or its own branch, bug log #21).
 * - clash-soft: closer than the clearance (1 in. between services, 2 in. to
 *   structure and architecture), or overlapping within the tolerance.
 *
 * Elements that meet by design (a link, or both joined to the same fitting
 * or segment) are never a clash, nor are elements whose phases never overlap
 * (one demolished before the other is built: `phasesCoexist`). Placement checks how a unit sits.
 * A body can also intersect a linked roof or slab away from its base.
 * A part that comes up through one of our roofs (a connector, a sleeve, a
 * support) is clash-hard unless it fits an opening there. One that stands on
 * the roof is not, nor is one that lies along its slope
 * and stays above its underside, such as a valley flashing (`crossesRoofFace`).
 * An analytical stand-in (`analytical.stand_in`, the kernel's
 * `isAnalyticalStandIn`) repeats a linked model's element so loads can read
 * it: it is in no pair, on either side. The linked element is the solid.
 *
 * - penetration: a straight run passes through a wall inside an opening that
 *   nothing fills (a wall opening, not a door or window), or ends inside one
 *   (at a louver or a wall cap), or a riser passes through a floor slab.
 *   Listed, not a clash: someone has to sleeve and seal it (#847). A part
 *   seated in such an opening (a unit's wall plenum, a sleeve) meets no wall.
 *   A crossing outside such an opening stays clash-hard; one that clips its
 *   rim says the opening is too small or off-centre.
 *
 * Services and equipment start a clash (`INITIATORS`); architecture and
 * structure are what they are tested against. A part is a service or
 * equipment by its type's category, unless it is building structure (a frame
 * column, a base plate, a brace rod drawn as parts and classed as structure:
 * `partBodyRole`, the kernel's `elementViewCategory`). Such a part is an
 * obstacle like a native column or beam: a duct through it is clash-hard, it
 * is held to the structure clearance, and it starts no pair here, so
 * standing in a wall or bolting to the next frame piece is not a clash.
 * It starts one thing: running out through a roof or an exterior wall
 * (`framingThroughShell`), which is clash-hard too. So is a native beam that
 * runs into a roof.
 * A part brought in from IFC as a slab or a member (`partTypeIsFabric`) is
 * building fabric: an obstacle too, held to the same clearance. A rafter on
 * its beam or a mullion against its wall is no clash. It starts nothing of
 * ours. A linked duct or pipe can't start a pair, so a member starts that one;
 * a slab doesn't, as linked pipes pass through floors by design. Another
 * generic part (a panel in its mullions) keeps the clearance and tolerance
 * between parts there: near its member is where it belongs.
 * Structure against structure belongs to the structural add-on
 * (`struct.member_clash`), which reads members with an axis and ends.
 *
 * A part mounted on a face of its wall meets that wall by design: no soft
 * clash with it, only a hard one when its body passes into the wall
 * beyond a declared one-sided recess (`fitInPocket`). So
 * does a part placed free outside the footprint whose body bears on a
 * wall's outside face (an eave bracket row, a pergola's ledger), as the
 * placement rules read it (`bearsOnThisWall`). A
 * window or door cuts the same void through the wall as an opening nothing
 * fills, so an accessory seated in a window's or door's rough opening (a sill
 * pan, the frame's anchors: the opening's own install) meets no wall either.
 * Anything else there, a run or a part that only stands in the opening (a
 * sleeve across a doorway), goes through the glass or the leaf: still a
 * clash with the wall.
 *
 * A frame that says how it wraps its opening's edge (`openingWrapOf`) meets
 * that wall by design too: its hole must be there, the wall must fit its
 * throat, and its own solid must clear the wall (`matchWrap`).
 * An add-on's rule can read a pair closer than two solids can (a pipe in a
 * hole its joist's code allows). While that rule runs, the pair is its own to
 * report and none of these rules list it (`RuleDef.settles`).
 *
 * A part cast into another element (`castInId`: a reinforcing cage in its
 * pier) meets that one element by design, as far as it stands inside it.
 * What comes out is `cast-in-host`'s to report (`cast-in-host.ts`).
 * A sleeve cast into a wall or slab has to come out at both faces instead, and
 * what stands wholly in its bore there (a pipe, a damper) meets no wall
 * (`castInSleeve`). It still meets the sleeve, and anything it hits past it.
 *
 * What stands wholly in the studs of a wall that states its layers (a riser, a
 * device box) meets no wall either, nor does a pipe that comes square through
 * the boards on one face and ends there: `fitInStudSpace`. One that doesn't fit is
 * clash-hard, and says how far it stands into which layer.
 *
 * A linked wall states no layers and takes no recess of ours. A part mounted
 * on its face (`linked_wall_face`) meets no wall while its body stays between
 * the wall's faces, ends, base and top: `linkedMountOf`. One that leaves the
 * wall, or is off the face where the link has it now, is still a clash.
 */

const MM_PER_IN = 25.4;
const INITIATORS = new Set(["mep", "equipment"]);
const OUR_OBSTACLES = new Set(["mep", "equipment", "architecture", "structure"]);

interface PairResult {
  readonly other: BodyRecord;
  readonly measure: PairMeasure;
  readonly clearanceMm: number;
  /**
   * Set when `measure` clears the clearance but the real solids may not: round and oval sections are measured on
   * corners that sit on their curves (`Convex.facetMm`), so the real gap is between this and the measured one.
   */
  readonly leastMm?: number;
  readonly isStructure: boolean;
  /** Point on a measured linked face, null for a miss, absent when only bounds can be used. */
  readonly linkedFace?: P3 | null;
  readonly clipsHole?: boolean;
  /** It goes through this wall in the bore of a sleeve cast into it. */
  readonly sleeve?: ElementId;
  readonly missed?: MissedWallOpening;
  readonly crossing?: NonNullable<ReturnType<typeof openVoidCrossing>>;
  /** It stands in the wall's studs, but doesn't fit them. */
  readonly studs?: StudOverrun;
  /** It is between the wall's studs, but reaches into an opening or out of the wall's end. */
  readonly studExit?: StudExit;
  /** It misses the pocket its type declares in the wall it is mounted on. */
  readonly pocket?: PocketMiss;
  /** It wraps an opening's edge, and this wall doesn't fit its throat. */
  readonly throat?: ThroatMiss;
  /** It is mounted on this linked wall, but leaves the wall or isn't on its face. */
  readonly linkedMount?: Exclude<LinkedMount, "inside">;
}

/** Numerical contact epsilon (mm) so flush tangent faces never false-positive as service hard clashes. */
export const SERVICE_OVERLAP_EPS_MM = 0.1;

/** The same physical fit must not cross a positive tolerance just because
 * the model moved. Two projected world coordinates can lose a few ulps
 * when subtracted. Keep a requested zero tolerance strict. */
function exceedsTolerance(depthMm: number, toleranceMm: number, box: Aabb): boolean {
  if (depthMm <= toleranceMm || toleranceMm === 0) return depthMm > toleranceMm;
  const { min, max } = box;
  const scale = Math.max(1, Math.abs(min.x), Math.abs(min.y), Math.abs(min.z), Math.abs(max.x), Math.abs(max.y), Math.abs(max.z));
  return depthMm - toleranceMm > 8 * Number.EPSILON * scale;
}

function isHardOverlap(p: PairResult, tolMm: number): boolean {
  if (p.measure.kind !== "overlap") return false;
  // Two MEP services physically overlapping is always a hard/self clash;
  // tolerance_in applies only against architecture/structure.
  return p.isStructure && !p.clipsHole ? exceedsTolerance(p.measure.depthMm, tolMm, p.other.box) : p.measure.depthMm > SERVICE_OVERLAP_EPS_MM;
}

const cache = new WeakMap<RuleContext, Map<string, PairResult[]>>();

function isSurfaceKind(b: BodyRecord, ctx: RuleContext): boolean {
  if (b.linkedKind === "slab" || b.linkedKind === "roof") return true;
  if (b.elementId) return ctx.model.elements[b.elementId]?.kind === "slab";
  return false;
}

/** A linked floor or deck, including the slabs a linked roof is made of. An IfcRoof's own body is not one. */
function isLinkedDeck(b: BodyRecord): boolean {
  return b.linkedKind === "slab" || (b.linkedKind === "roof" && /^IFCSLAB/i.test(b.linked?.ifcClass ?? ""));
}

/** Supports and finishes can meet a body by design. Review overlap beyond
 * tolerance without inventing a separation at a bearing or mounting face. */
function linkedContact(el: BimElement, other: BodyRecord): boolean {
  return other.linkedKind === "covering" || ((el.kind === "component" || el.kind === "slab") && isLinkedDeck(other)) ||
    (el.kind === "part" && (other.linkedKind === "roof" || other.linkedKind === "slab"));
}

/** A support can touch only its declared straight segment. The contact
 * band (1 mm) allows rounding of the seat. Never waive an overlap, a
 * neighbouring service, a missing product diameter or a clearance zone. */
function supportContact(ctx: RuleContext, el: BimElement, pair: PairResult): boolean {
  if (!pair.other.elementId || (pair.measure.kind === "gap"
    ? pair.measure.gapMm > 1
    : pair.measure.depthMm > SERVICE_OVERLAP_EPS_MM)) return false;
  const other = ctx.model.elements[pair.other.elementId];
  const part = el.kind === "part" ? el : other;
  const run = el.kind === "run_segment" ? el : other;
  if (part?.kind !== "part" || run?.kind !== "run_segment" || part.supportedRunId !== run.id ||
      part.planned || run.flex || part.levelId !== run.levelId) return false;
  const type = ctx.model.elements[part.typeId];
  if (type?.kind !== "part_type" || type.definition.connectors.length) return false;
  if ("tradeSizeMm" in run.size) return tradeSizeEnvelope(run.size)?.basis === "standard";
  return run.size.shape !== "pipe" || !!pipeRow(run.size);
}

/** A straight riser can end flush at the underside of the roof, on a
 * down-facing equipment port. A reducer with zero takeout at that port
 * is the same connection. Never excuse a gap, an open end or a crossing. */
function rooftopPortContact(ctx: RuleContext, run: BimElement, pair: PairResult): boolean {
  if (pair.other.kind !== "roof" || run.kind !== "run_segment" || run.flex ||
      pair.measure.kind !== "gap" || pair.measure.gapMm > SERVICE_OVERLAP_EPS_MM) return false;
  if (Math.hypot(run.start.x - run.end.x, run.start.y - run.end.y) > SERVICE_OVERLAP_EPS_MM) return false;
  const end = run.start.z > run.end.z ? "start" : "end";
  const link = run.links[end];
  if (!link) return false;
  const elements = ctx.model.elements;
  const point = run[end];
  const z = levelElevation(elements, run.levelId) + point.z;
  const next = elements[link.elementId];
  // An equipment base can be at this height even after someone moved or
  // rotated the unit away from the riser. Check the actual connected face.
  const atPort = (ref: PortRef, fromId: string, fromPort: string): boolean => {
    const part = elements[ref.elementId];
    if (part?.kind !== "part" || part.planned || ctx.body(part.id)?.kind !== "equipment" ||
        !ctx.coexists(run.id, part.id)) return false;
    const port = portInfo(elements, ref);
    return !!port && port.link?.elementId === fromId && port.link.port === fromPort &&
      port.direction.z < -0.999 && Math.hypot(port.position.x - point.x, port.position.y - point.y,
        levelElevation(elements, part.levelId) + port.position.z - z) <= SERVICE_OVERLAP_EPS_MM;
  };
  const connected = next?.kind === "run_fitting" && next.fittingType === "transition"
    ? next.ports.some(p => p.link && atPort(p.link, next.id, p.id) &&
        Math.hypot(p.position.x - point.x, p.position.y - point.y,
          levelElevation(elements, next.levelId) + p.position.z - z) <= SERVICE_OVERLAP_EPS_MM)
    : atPort(link, run.id, end);
  return connected && ctx.surfacesAt(point.x, point.y).some(s =>
    s.elementId === pair.other.elementId && Math.abs(s.bottom - z) <= SERVICE_OVERLAP_EPS_MM);
}

function linkedDeckRun(el: BimElement, other: BodyRecord): boolean {
  return el.kind === "run_segment" && !el.flex && (other.linkedKind === "roof" || other.linkedKind === "slab");
}

function systemOf(el: BimElement | undefined): string | null {
  return el && (el.kind === "run_segment" || el.kind === "run_fitting") ? (el.systemId as string) : null;
}

function measureNeighbor(ctx: RuleContext, body: BodyRecord, other: BodyRecord, far: number): PairMeasure {
  return measureNeighborPair(ctx.model, body, other, far, enoughDepthMm(ctx.config.tolerance_in));
}

/** Whether a body stands in an opening of the slab or roof it is near, whatever clearance the opening leaves it. */
function inHostOpening(ctx: RuleContext, body: BodyRecord, other: BodyRecord, host: BimElement): boolean {
  return standsInOpening(body.pieces(), other.pieces(), () => (host.kind === "slab" ? slabOpeningPieces(host, other.box) : roofOpeningPieces(ctx.model.elements, host)));
}

/** Whether a plumb body's axis runs through an opening of its host. */
function underOpening(ctx: RuleContext, body: BodyRecord, host: BimElement): boolean {
  const { min, max } = body.box;
  const axis = { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 };
  return planHostHoles(ctx.model.elements, host).some((hole) => pointInOutline(axis, hole));
}

/**
 * At a support or sleeve's center, apply the same seating test as placement.
 * This can establish that the part spans the roof, but cannot rule a crossing
 * out: on a slope a different leg may pierce both faces away from the center.
 */
function spansAtCenter(ctx: RuleContext, body: BodyRecord, roof: BimElement): boolean {
  const row = surfaceFaceRow(roof.kind);
  if (!row) return false;
  const { min, max } = body.box;
  const tolMm = ctx.config.tolerance_in * MM_PER_IN;
  const face = row.faceAt(roof, ctx.model.elements, { x: (min.x + max.x) / 2, y: (min.y + max.y) / 2 });
  return face !== null && !faceHoldsUp(row.role, face, min.z, tolMm) && max.z >= face.top - tolMm;
}

/**
 * A part's solids that don't stand on this roof. Solids that start at one height (a curb's four sides, a unit's legs)
 * stand together, read at the middle of them all as placement reads a unit: on a slope a flat curb seated in the roof
 * has its uphill side under the roof's underside, and is no crossing. A leg that starts at a height of its own is read
 * where it is.
 */
function offTheRoof(ctx: RuleContext, solids: readonly Convex[], roof: BimElement): Convex[] {
  const row = surfaceFaceRow(roof.kind);
  if (!row) return [...solids];
  const tolMm = ctx.config.tolerance_in * MM_PER_IN;
  const groups: { readonly base: number; readonly solids: Convex[] }[] = [];
  for (const { solid, base } of solids.map((solid) => ({ solid, base: Math.min(...solid.points.map((v) => v.z)) })).sort((a, b) => a.base - b.base)) {
    const last = groups[groups.length - 1];
    if (last && base - last.base <= tolMm) last.solids.push(solid);
    else groups.push({ base, solids: [solid] });
  }
  return groups.flatMap(({ base, solids }) => {
    const xs = solids.flatMap((s) => s.points.map((v) => v.x)), ys = solids.flatMap((s) => s.points.map((v) => v.y));
    const middle = { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 };
    const face = row.faceAt(roof, ctx.model.elements, middle);
    return face !== null && faceHoldsUp(row.role, face, base, tolMm) ? [] : solids;
  });
}

interface WallFootprint {
  /** Centre of the projected bounds and support relative to that centre. */
  readonly along: number;
  readonly z: number;
  support(x: number, y: number): number;
}

export type WallOpeningMatch = { readonly fit: OpenVoid } | { readonly missed: MissedWallOpening } | null;

/** Test the same projected footprint for a part or a swept run. Only a cut
 * present throughout the shared lifetime can clear the clash. A
 * filled opening also needs the accessory mounted at that opening. */
function matchOpening(model: ModelState, el: BimElement, wall: Extract<BimElement, { kind: "wall" }>, base: number, len: number, body: WallFootprint, voids = hostVoidsOf(model.elements, wall.id), accessoryStationMm?: number): WallOpeningMatch {
  let missed: MissedWallOpening | null = null;
  for (const v of voids) {
    if (v.profile.length < 3) continue;
    if (v.role !== "open") {
      if (accessoryStationMm === undefined) continue;
      if (!mountedAtVoid(v, accessoryStationMm)) continue;
    }
    const cut = model.elements[v.elementId];
    if (!cut || !phaseCoversOverlap(organizationOf(model), cut, el, wall)) continue;
    const up = body.z - voidBase(wall, base, len, v.profile);
    let area = 0;
    forEachRingEdge(v.profile, (a, b) => {
      area += a.x * b.y - b.x * a.y;
    });
    const turn = Math.sign(area);
    if (!turn) continue;
    const fits = (along: number, height: number) => v.profile.every((a, i) => {
      const b = v.profile[(i + 1) % v.profile.length];
      if (!b) throw new Error("A wall opening's outline is missing a corner.");
      const x = turn * (b.y - a.y), y = turn * (a.x - b.x);
      const edge = Math.hypot(x, y);
      if (edge < 1e-9) return true;
      return x * (along - a.x) + y * (height - a.y) + body.support(x, y) <= (OPENING_FIT_MM + 1e-9) * edge;
    });
    if (fits(body.along, up)) return { fit: v };
    if (missed) continue;
    const box = voidBox(v);
    const width = 2 * body.support(1, 0), height = 2 * body.support(0, 1);
    if (body.along + width / 2 <= box.x0 || body.along - width / 2 >= box.x1 || up + height / 2 <= box.y0 || up - height / 2 >= box.y1) continue;
    const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
    const tooSmall = box.x1 - box.x0 + 2 * OPENING_FIT_MM < width || box.y1 - box.y0 + 2 * OPENING_FIT_MM < height;
    // A square duct can clip a round opening even with both axes centred.
    const profileMismatch = !tooSmall && !fits(cx, cy);
    missed = { void: v, tooSmall, profileMismatch, needs: { width, height }, off: { along: body.along - cx, up: up - cy } };
  }
  return missed ? { missed } : null;
}

/** A part mounted on a long face of this wall (`equipment.place` with `onWall`). */
function wallMountStation(el: BimElement, wall: BimElement): number | undefined {
  return wall.kind === "wall" && el.kind === "part" && el.host?.kind === "wall_face" && !isWallEndSide(el.host.side) && el.host.elementId === wall.id
    ? el.host.stationMm : undefined;
}

/** Where along `wall` a declared opening accessory (`isOpeningAccessory`) seated on its face is mounted; undefined for anything else. */
function openingAccessoryStation(model: ModelState, part: BimElement, wall: BimElement): number | undefined {
  const station = wallMountStation(part, wall);
  if (part.kind !== "part" || station === undefined) return undefined;
  const type = model.elements[part.typeId];
  return type?.kind === "part_type" && isOpeningAccessory(type.definition) && hostState(model, part).status === "seated" ? station : undefined;
}

function mountedAtVoid(v: Pick<OpenVoid, "profile">, stationMm: number): boolean {
  const { x0, x1 } = voidBox(v);
  return stationMm >= x0 - OPENING_FIT_MM && stationMm <= x1 + OPENING_FIT_MM;
}

/**
 * Whether the model states that this part belongs to this door or window: its type is declared an opening accessory
 * and it is seated on a face of the opening's wall, at the opening. The hard clash check and the door clearance check
 * both take the answer from here. It says whose the part is, never that it fits: each check still tests the solid.
 */
export function isAccessoryOfOpening(model: ModelState, part: BimElement, opening: Extract<BimElement, { kind: "opening" }>): boolean {
  const wall = model.elements[opening.hostId];
  const station = wall && openingAccessoryStation(model, part, wall);
  return station !== undefined && hostVoidsOf(model.elements, opening.hostId).some((v) => v.elementId === opening.id && v.profile.length >= 3 && mountedAtVoid(v, station));
}

/** Copies for loads round the axis and thickness separately to whole mm.
 * Reproduce that rounding only for advice on a rectangular linked wall.
 * A skew wall's bounding box alone cannot identify its faces. */
function matchesRoundedWall(wall: Extract<BimElement, { kind: "wall" }>, box: Aabb, points: readonly P3[]): boolean {
  const axis = wall.start.x === wall.end.x ? "x" : wall.start.y === wall.end.y ? "y" : null;
  if (!axis) return false;
  const { min, max } = box;
  const corners = [min, { x: max.x, y: min.y }, max, { x: min.x, y: max.y }];
  if (!corners.every(c => points.some(p => p.x === c.x && p.y === c.y))) return false;
  const shape = lineLikeOf(corners);
  if (!shape) return false;
  const copy = linkedCopyLine(shape);
  return copy.axis.start[axis] === wall.start[axis] && copy.axis.end[axis] === wall.end[axis] && copy.widthMm === wall.thickness;
}

/** Why a part doesn't fit the pocket its type declares, when that is only its depth or where it is mounted. */
type PocketMiss =
  /** How far its body stands past the pocket (at most 0 when the pocket is deep enough), the pocket's depth, and how far the part sits in from the wall's face, mm. */
  | { readonly pastMm: number; readonly pocketMm: number; readonly insetMm: number }
  /** How far along the wall it stands from its own mounting station, mm. */
  | { readonly movedMm: number };

/**
 * Whether a part fits the one-sided pocket its type declares
 * (`wallRecessOf`), cut from the face it is mounted on at its own station. The
 * pocket must lie between the wall's base and top and clear of openings.
 *
 * A wall's thickness and a part's position are saved rounded, so a part can sit
 * a hair in from the face (`FIT_SLACK_MM`): it is read as if on the face. That
 * allows for where it is placed only. A body deeper than its own type's
 * pocket is a wrong type, and doesn't fit.
 *
 * Null when the pocket says nothing of the overlap: the clash stays as it was.
 * Depth is checked before clipping, so a second solid beyond the back can't
 * disappear. A plate entirely proud of the face may overhang the pocket.
 */
function fitInPocket(ctx: RuleContext, pieces: readonly Convex[], wall: Extract<BimElement, { kind: "wall" }>, box: Aabb, part: BimElement, linkedWall?: BodyRecord): "fits" | PocketMiss | null {
  if (part.kind !== "part" || part.host?.kind !== "wall_face" || isWallEndSide(part.host.side) || part.host.elementId !== wall.id || (part.host.faceOffsetMm ?? 0) > FIT_SLACK_MM) return null;
  const { model } = ctx;
  const type = model.elements[part.typeId];
  const recess = type?.kind === "part_type" && wallRecessOf(type.definition);
  if (!recess || recess.depthMm >= wall.thickness) return null;
  const { side, stationMm } = part.host;
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (!len) return null;
  const half = wall.thickness / 2;
  const across = (p: Vec2) => side * ((p.x - wall.start.x) * -dy + (p.y - wall.start.y) * dx) / len;
  const along = (p: Vec2) => ((p.x - wall.start.x) * dx + (p.y - wall.start.y) * dy) / len;
  const movedMm = Math.abs(along(part.position) - Math.min(len, Math.max(0, stationMm)));
  if (movedMm > SEATED_TOLERANCE_MM) return { movedMm };
  const insetMm = Math.max(0, half - across(part.position));
  // What is further in than a seated part is still too deep by a known amount. What is further out isn't at this face.
  if (hostState(model, part).status !== "seated" && insetMm <= FIT_SLACK_MM) return null;
  const centre = levelElevation(model.elements, part.levelId) + part.offsetMm + recess.offsetMm;
  const x0 = stationMm - recess.widthMm / 2, x1 = stationMm + recess.widthMm / 2;
  const z0 = centre - recess.heightMm / 2, z1 = centre + recess.heightMm / 2;
  if (x0 < 0 || x1 > len) return null;
  if (!withinWallHeights(wall, box, len, [{ x: x0, y: z0 }, { x: x1, y: z0 }, { x: x1, y: z1 }, { x: x0, y: z1 }], 0)) return null;
  for (const v of hostVoidsOf(model.elements, wall.id)) {
    // Even a temporary cut matters, but only while wall and part stand together.
    if (!ctx.coexists(part.id, v.elementId) || !ctx.coexists(wall.id, v.elementId)) continue;
    const cut = voidBox(v);
    const base = voidBase(wall, middleBase(wall, box), len, v.profile);
    if (x1 > cut.x0 && x0 < cut.x1 && z1 > base + cut.y0 && z0 < base + cut.y1) return null;
  }
  // A pocket over a recess already in this face isn't the pocket's own space: the wall as it stands decides. One in the
  // other face has to leave wall between the two.
  if (wall.cuts) {
    const floor = box.min.z - wallSpan(wall).base;
    for (const r of wallCutsOf(model.elements, wall).recesses) {
      if (x1 <= r.a || x0 >= r.b || z1 <= floor + r.footMm + r.lo || z0 >= floor + r.footMm + r.hi) continue;
      // All of the pocket is open already.
      if (r.side === side && r.depthMm >= recess.depthMm && x0 >= r.a && x1 <= r.b && z0 >= floor + r.footMm + r.lo && z1 <= floor + r.footMm + r.hi) continue;
      if (r.side === side || recess.depthMm + r.depthMm > wall.thickness - RECESS_MIN_WALL_MM) return null;
    }
  }
  // Only qualify the advice on a linked hit. Matching projected bounds
  // cannot establish shared identity or prove that the link has a cut,
  // and one box can't show where a sloped or stepped wall ends.
  if (linkedWall) {
    if (wall.bodyProfile?.length || linkedWall.box.min.z > z0 || linkedWall.box.max.z < z1) return null;
    const bounds = linkedWall.pieces();
    if (bounds.length !== 1 || !bounds[0]) return null;
    const points = bounds[0].points;
    const normal = points.map(across);
    const stations = points.map(along);
    if (Math.min(...stations) > x0 || Math.max(...stations) < x1) return null;
    const aligned = Math.abs(Math.min(...normal) + half) <= SERVICE_OVERLAP_EPS_MM &&
      Math.abs(Math.max(...normal) - half) <= SERVICE_OVERLAP_EPS_MM;
    if (!aligned && !matchesRoundedWall(wall, linkedWall.box, points)) return null;
  }
  const seated = (p: P3) => across(p) + insetMm;
  let touchesFace = false, deepest = 0;
  for (const piece of pieces) {
    let min = Infinity, max = -Infinity;
    for (const p of piece.points) {
      const depth = half - seated(p);
      min = Math.min(min, depth);
      max = Math.max(max, depth);
    }
    if (max + insetMm >= wall.thickness) return null;
    deepest = Math.max(deepest, max);
    if (min <= SERVICE_OVERLAP_EPS_MM && max > SERVICE_OVERLAP_EPS_MM) touchesFace = true;
    for (const p of pointsInBand(piece, seated, half, SERVICE_OVERLAP_EPS_MM)) {
      const x = along(p);
      if (x < x0 - SERVICE_OVERLAP_EPS_MM || x > x1 + SERVICE_OVERLAP_EPS_MM ||
          p.z < z0 - SERVICE_OVERLAP_EPS_MM || p.z > z1 + SERVICE_OVERLAP_EPS_MM) return null;
    }
  }
  if (!touchesFace) return null;
  const { depthMm: pocketMm } = recess;
  return deepest <= pocketMm + SERVICE_OVERLAP_EPS_MM && insetMm <= FIT_SLACK_MM ? "fits" : { pastMm: deepest + insetMm - pocketMm, pocketMm, insetMm };
}

/** A wall that doesn't fit the throat of the frame that wraps it: how thick each is, and how far the wall's middle is from the throat's, mm. */
interface ThroatMiss { readonly wallMm: number; readonly throatMm: number; readonly offMm: number }

/**
 * A frame against the wall whose opening it wraps (`openingWrapOf`). The hole
 * and the throat its type states can only find fault: they say which of the two
 * is wrong. What clears it is its own solid, read with its throat open
 * (`partMaterialPieces`): the wall may meet none of it outside the hole.
 *
 * Null when the type states no wrap, it is turned across the wall, no opening
 * is where it stands, or its solid meets the wall or can't be read that
 * closely. The clash is then read as any other part's.
 */
function matchWrap(model: ModelState, wall: Extract<BimElement, { kind: "wall" }>, wallBox: Aabb, part: BimElement): Exclude<WallOpeningMatch, null> | { readonly throat: ThroatMiss } | null {
  if (part.kind !== "part" || part.mount) return null;
  const type = model.elements[part.typeId];
  const wrap = type?.kind === "part_type" ? openingWrapOf(type.definition) : null;
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (!wrap || !len) return null;
  const across = (p: Vec2) => ((p.x - wall.start.x) * -dy + (p.y - wall.start.y) * dx) / len;
  const { widthMm, heightMm, throatMm, offsetMm } = wrap;
  const middle = partToWorld(part, { x: 0, y: offsetMm });
  // Over a metre, so the turn it allows doesn't grow as the stated hole shrinks.
  if (Math.abs(across(partToWorld(part, { x: 1000, y: offsetMm })) - across(middle)) > OPENING_FIT_MM) return null;
  const match = matchOpening(model, part, wall, middleBase(wall, wallBox), len, {
    along: ((middle.x - wall.start.x) * dx + (middle.y - wall.start.y) * dy) / len,
    z: levelElevation(model.elements, part.levelId) + part.offsetMm + heightMm / 2,
    support: (x, y) => (Math.abs(x) * widthMm + Math.abs(y) * heightMm) / 2,
  });
  if (!match || "missed" in match) return match;
  const offMm = Math.abs(across(middle));
  if (offMm + wall.thickness / 2 > throatMm / 2 + OPENING_FIT_MM) return { throat: { wallMm: wall.thickness, throatMm, offMm } };
  const solid = partMaterialPieces(model.elements, part);
  const own = solid && solidInWallOpening(model, solid, wall, wallBox, part);
  return own && "fit" in own ? own : null;
}

/** What to say of a wall that doesn't fit the frame that wraps it, and what to do. */
function throatMissWords({ wallMm, throatMm, offMm }: ThroatMiss, name: string, wallName: string, units: UnitSystem): { readonly message: string; readonly hint: string } {
  const len = (mm: number) => fineLengthText(mm, units);
  return wallMm > throatMm
    ? { message: `${name} has a throat of ${len(throatMm)}, and ${wallName} is ${len(wallMm)} thick`, hint: `make the frame for a ${len(wallMm)} wall, or make the wall thinner` }
    : { message: `${name} has its throat ${len(offMm)} off the middle of ${wallName}, so the wall runs into its face`, hint: `move ${name} ${len(offMm)} across the wall, so its throat is on the middle` };
}

/** What to say of a part that misses its own pocket, and what to do. */
function pocketMissWords(miss: PocketMiss, name: string, wallName: string, units: UnitSystem): { readonly message: string; readonly hint: string } {
  const len = (mm: number) => (mm < MM_PER_IN ? fineLengthText(mm, units) : lengthText(mm, units));
  if ("movedMm" in miss) {
    return { message: `${name} stands ${len(miss.movedMm)} along ${wallName} from its saved mounting point, so its pocket isn't behind it`, hint: "mount it again where it stands (equipment.hostOnWall), then check again" };
  }
  const { pastMm, pocketMm, insetMm } = miss;
  const inset = insetMm > SERVICE_OVERLAP_EPS_MM;
  return {
    message: pastMm > SERVICE_OVERLAP_EPS_MM
      ? `${name} stands ${len(pastMm)} past its ${len(pocketMm)} deep pocket in ${wallName}`
      : `${name} sits ${len(insetMm)} in from the face of ${wallName}`,
    hint: inset ? `seat it on the wall's face (equipment.hostOnWall): it sits ${len(insetMm)} in${pastMm > SERVICE_OVERLAP_EPS_MM ? ". Or deepen its pocket (wall_recess_depth)" : ""}`
      : `deepen its pocket (wall_recess_depth) by ${len(pastMm)}, or use a shallower box`,
  };
}

/**
 * A solid inside a wall opening that nothing fills: a packaged unit's
 * wall plenum in a louver opening, a hollow sleeve in a core-drilled bore,
 * a wall cap's sleeve, a girder or column through a beam pocket (the
 * Structural add-on's member clash reads it). `wallBox` is the wall's
 * indexed box. For an accessory mounted on this wall, a window's
 * or door's rough opening too: a sill pan and the frame's anchors are the
 * opening's install, and the window or door cuts the same void. Its solid
 * clipped to both wall faces and to the wall's height (what stands above the
 * wall's top or below its base never meets it: a column through a pocket in
 * a low wall), projected on the wall face, must fit one void's profile (give or take `OPENING_FIT_MM`); the void runs through the
 * whole wall, so such a part never meets the wall's material. Half-plane
 * tests are conservative for concave profiles. Any other part is never
 * cleared by a window or door: it hits the glass or the leaf. Otherwise,
 * the void its projection overlaps, if any, and whether that opening is too
 * small for it or off its centre.
 */
export function solidInWallOpening(model: ModelState, pieces: readonly ConvexCorners[], wall: Extract<BimElement, { kind: "wall" }>, wallBox: Aabb, part: BimElement): WallOpeningMatch {
  const dx = wall.end.x - wall.start.x, dy = wall.end.y - wall.start.y;
  const len = Math.hypot(dx, dy);
  if (!len) return null;
  const voids = hostVoidsOf(model.elements, wall.id);
  // Wall mounting alone does not authorize a penetration through glass
  // or a door leaf. Only the opening's own accessories can share the cut.
  if (voids.length === 0) return null;
  const accessoryStationMm = openingAccessoryStation(model, part, wall);
  if (accessoryStationMm === undefined && !voids.some((v) => v.role === "open")) return null;
  // Clip skewed pieces as well as ignoring flush flanges. A free end
  // outside the wall can extend beyond the jamb without touching it.
  const across = (p: P3) => ((p.x - wall.start.x) * -dy + (p.y - wall.start.y) * dx) / len;
  const projection = [];
  for (const piece of pieces) {
    for (const p of pointsInBand(piece, across, wall.thickness / 2, OPENING_FIT_MM)) {
      const x = p.x - wall.start.x, y = p.y - wall.start.y;
      projection.push({ x: (x * dx + y * dy) / len, y: p.z });
    }
  }
  const seen = convexHull2(projection);
  if (seen.length < 3) return null;
  // Where it crosses, the wall can stop lower than its highest point.
  const reach = voidBox({ profile: seen });
  const ends = [reach.x0, reach.x1].map((s) => wallHeightsAt(wall, { box: wallBox }, s));
  const floor = wallBox.min.z - wallSpan(wall).base;
  const between = (wallBodyProfile(wall) ?? []).filter((q) => q.atMm > reach.x0 && q.atMm < reach.x1);
  const hull = clipToHeight(seen, Math.min(...ends.map((h) => h.baseMm), ...between.map((q) => floor + q.baseMm)), Math.max(...ends.map((h) => h.topMm), ...between.map((q) => floor + q.topMm)));
  if (hull.length < 3) return null;
  const bounds = voidBox({ profile: hull });
  const along = (bounds.x0 + bounds.x1) / 2, z = (bounds.y0 + bounds.y1) / 2;
  return matchOpening(model, part, wall, middleBase(wall, wallBox), len, {
    along, z,
    support(x, y) {
      let far = -Infinity;
      for (const p of hull) far = Math.max(far, x * (p.x - along) + y * (p.y - z));
      return far;
    },
  }, voids, accessoryStationMm);
}

/** A convex outline on the wall face cut to the band `lo <= y <= hi` (Sutherland-Hodgman, one horizontal edge at a time). */
function clipToHeight(poly: readonly { x: number; y: number }[], lo: number, hi: number): { x: number; y: number }[] {
  const cut = (pts: readonly { x: number; y: number }[], keep: (y: number) => number) => {
    const out: { x: number; y: number }[] = [];
    for (const [i, a] of pts.entries()) {
      const b = pts[(i + 1) % pts.length];
      if (!b) return []; // An incomplete outline cannot establish a fit.
      const da = keep(a.y), db = keep(b.y);
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
      }
    }
    return out;
  };
  return cut(cut(poly, (y) => y - lo), (y) => hi - y);
}

/** Only after SAT proves a clear gap: a run threading the bore does not need
 * the normal between-services clearance. Nearby runs outside still do. */
function threadsShell(model: ModelState, run: BimElement | undefined, pieces: readonly Convex[]): boolean {
  if (run?.kind !== "run_segment" || !isHollowBody(pieces)) return false;
  // One corner of each end ring. Without both there is no bore to follow, so the finding stands.
  const corners = pieces[0]?.points ?? [];
  const a = corners[0], b = corners[corners.length / 2];
  if (!a || !b) return false;
  const axis = { x: b.x - a.x, y: b.y - a.y, z: b.z - a.z };
  const dot = (p: P3, q: P3) => p.x * q.x + p.y * q.y + p.z * q.z;
  const length2 = dot(axis, axis);
  const base = levelElevation(model.elements, run.levelId);
  const start = { ...run.start, z: run.start.z + base }, end = { ...run.end, z: run.end.z + base };
  const s = dot(start, axis) - dot(a, axis), t = dot(end, axis) - dot(a, axis);
  if (!length2 || s === t || Math.min(s, t) >= length2 || Math.max(s, t) <= 0) return false;
  // Routing splits a straight riser at the level datum, often inside the
  // sleeve. Only continue across a directly linked, collinear segment.
  const reaches = (port: "start" | "end", target: number): boolean => {
    const here = port === "start" ? s : t;
    if (target === 0 ? here <= 1e-6 : here >= length2 - 1e-6) return true;
    const link = run.links[port];
    const next = link && model.elements[link.elementId];
    if (!link || next?.kind !== "run_segment" || next.systemId !== run.systemId || next.flex) return false;
    const far = link.port === "start" ? next.end : next.start;
    const p = { ...far, z: far.z + levelElevation(model.elements, next.levelId) };
    const station = dot(p, axis) - dot(a, axis);
    if (target === 0 ? station > 1e-6 : station < length2 - 1e-6) return false;
    const u = (station - s) / (t - s);
    return Math.hypot(p.x - start.x - u * (end.x - start.x), p.y - start.y - u * (end.y - start.y), p.z - start.z - u * (end.z - start.z)) < 1e-5;
  };
  if (!reaches(s < t ? "start" : "end", 0) || !reaches(s < t ? "end" : "start", length2)) return false;
  // Project on the cap plane by dropping the largest axis component.
  const ax = Math.abs(axis.x), ay = Math.abs(axis.y), az = Math.abs(axis.z);
  const project = (p: P3) => ax >= ay && ax >= az ? { x: p.y, y: p.z } : ay >= az ? { x: p.x, y: p.z } : { x: p.x, y: p.y };
  const u = -s / (t - s);
  const point = project({ x: start.x + u * (end.x - start.x), y: start.y + u * (end.y - start.y), z: start.z + u * (end.z - start.z) });
  // Test the actual inner ring. A concave outside recess is not a bore.
  return boreEntries(pieces).some((ring) => {
    let inside = false;
    forEachRingEdge(ring, (from, to) => {
      const p = project(from), q = project(to);
      if ((p.y > point.y) !== (q.y > point.y) &&
          point.x < p.x + (q.x - p.x) * (point.y - p.y) / (q.y - p.y)) inside = !inside;
    });
    return inside;
  });
}

/**
 * The sleeve cast into this wall or slab that a body stands in where it passes
 * it, if there is one. The sleeve has to go right through the host, and all of
 * the body there has to be in its bore. In a wall with recesses, what is past
 * the sleeve has to be clear of the wall too, or in another sleeve.
 */
function castInSleeve(ctx: RuleContext, el: BimElement, body: BodyRecord, hostBody: BodyRecord, host: BimElement): ElementId | undefined {
  if (host.kind !== "wall" && host.kind !== "slab") return undefined;
  const tol = ctx.config.tolerance_in * MM_PER_IN;
  // Past its sleeve, a run can go into a wall again where a recess ends.
  const recessed = host.kind === "wall" && wallCutsOf(ctx.model.elements, host).recesses.length > 0;
  let first: ElementId | undefined;
  let left = body.pieces();
  for (const near of ctx.obstaclesNear(body.box)) {
    const sleeve = near.elementId ? ctx.model.elements[near.elementId] : undefined;
    if (!sleeve || near.key === body.key || castInHost(sleeve) !== host.id) continue;
    // A sleeve can clear only the phases it actually protects.
    if (!phaseCoversOverlap(organizationOf(ctx.model), sleeve, el, host)) continue;
    const seat = seatOf(near.pieces(), hostBody.pieces(), tol);
    if (!seat || "fault" in seat || !inBoreOf(body.pieces(), near.pieces(), seat)) continue;
    if (!recessed) return sleeve.id;
    first ??= sleeve.id;
    left = pastSeat(left, seat);
    const rest = measurePair(left, hostBody.pieces(), 0);
    if (rest.kind !== "overlap" || !exceedsTolerance(rest.depthMm, tol, hostBody.box)) return first;
  }
  return undefined;
}

/** Every body `el` comes within clearance of, measured once per element per run. */
export function pairsOf(ctx: RuleContext, el: BimElement): PairResult[] {
  return finish(pairSteps(ctx, el));
}

/** `pairsOf`, a solid or a pair at a time: one element can have a hundred detailed neighbors. */
function* pairSteps(ctx: RuleContext, el: BimElement): Steps<PairResult[]> {
  let byEl = cache.get(ctx);
  if (!byEl) {
    byEl = new Map();
    cache.set(ctx, byEl);
  }
  const known = byEl.get(el.id);
  if (known) return known;
  const out: PairResult[] = [];
  byEl.set(el.id, out);
  if (ctx.pairsFrom !== null && !ctx.pairsFrom.has(el.id)) return out;
  // A stand-in repeats a linked model's element for analysis. The linked one is the solid that is built.
  if (isAnalyticalStandIn(el)) return out;
  // A structural component or floor can duplicate or cut into a linked
  // floor. Keep native bearing pairs out of this bounds-only review.
  const checkDeck = el.kind === "component" || el.kind === "slab";
  if (checkDeck && ctx.linked.length === 0) return out;
  const body = ctx.body(el.id);
  // A member speaks for the linked services through it.
  const isMember = body !== undefined && isMemberPart(ctx.model.elements, { el, role: body.kind });
  if (!body || (checkDeck ? body.kind !== "structure" : isMember ? ctx.linked.length === 0 : !INITIATORS.has(body.kind))) return out;
  const soft = ctx.config.soft_clearance_in * MM_PER_IN;
  const structure = ctx.config.structure_clearance_in * MM_PER_IN;
  const far = Math.max(soft, structure, 1);
  const isPart = el.kind === "part";
  for (const other of ctx.obstaclesNear(checkDeck ? body.box : growAabb(body.box, far))) {
    if (checkDeck && !isLinkedDeck(other)) continue;
    if (isMember && other.linkedKind !== "mep") continue;
    if (other.key === body.key) continue;
    // Two elements whose heights are both assumed from different level names can't be compared in height.
    if (body.layer !== null && other.layer !== null && body.layer !== other.layer) continue;
    if (other.elementId) {
      // Roof solids follow their actual slopes and openings. Test routed services against that material, and a
      // part (a curb, a connector, a support) that comes up through it, but not equipment or a curb seated on the roof.
      if (other.kind === "roof") {
        if (el.kind !== "run_segment" && el.kind !== "run_fitting" && !storedDuct(el) &&
          !(isPart && body.box.min.z < other.box.max.z && body.box.max.z >= other.box.min.z)) continue;
      } else if (!OUR_OBSTACLES.has(other.kind)) continue;
      if (isAnalyticalStandIn(ctx.model.elements[other.elementId])) continue;
      if (ctx.joined(el.id, other.elementId)) continue;
      // Demolished before the other is built (or built after it is gone): they never meet.
      if (!ctx.coexists(el.id, other.elementId)) continue;
    } else {
      if (other.kind !== "linked_obstacle" || !ctx.config.include_linked) continue;
    }
    const surface = isSurfaceKind(other, ctx);
    const obstacle = other.elementId ? ctx.model.elements[other.elementId] : undefined;
    // A solid part meets a slab by design (a finish, a layer, a fixing on or in it), whether the slab is native or
    // brought in from IFC as a part of its exact shape. A hollow part still clashes with it.
    if (el.kind === "part" && obstacle && (obstacle.kind === "slab" || partIsSlab(ctx.model.elements, obstacle)) && !isHollowPart(ctx.model.elements, el)) continue;
    const plumb = body.plumb || (surface && obstacle?.kind === "slab" && turnsThroughSlab(ctx, el, other));
    const floor = surface && plumb && other.elementId ? ctx.model.elements[other.elementId] : undefined;
    // The native penetration rule can only pick up a native slab. A linked
    // deck has no native void record. Never discard a riser just for being plumb.
    if (surface && plumb && other.elementId && (floor?.kind !== "slab" || floor.placement?.kind !== "area" || !floor.placement.holes?.length)) continue;
    const isStructure = (other.kind === "linked_obstacle" && other.linkedKind !== "mep") || heldToStructure(ctx.model.elements, { el, role: body.kind }, { el: obstacle, role: other.kind });
    const clearanceMm = isStructure ? structure : soft;
    // Boxes farther apart than the clearance can't hold solids closer than it (overlapping boxes have gap 0 and must still be tested when clearance is 0).
    const gap = boxGap(body.box, other.box);
    if (gap > 0 && (gap >= clearanceMm || linkedContact(el, other))) continue;
    yield;
    // Reinforcing in the pier it says it is cast into: only what comes out of the pier is a clash.
    const cast = obstacle && isCastInPair(el, obstacle) ? (castInHost(el) === obstacle.id ? { part: el, host: obstacle } : { part: obstacle, host: el }) : null;
    if (cast) {
      const [its, holds] = [(cast.part === el ? body : other).pieces(), (cast.part === el ? other : body).pieces()];
      const seat = seatOf(its, holds, ctx.config.tolerance_in * MM_PER_IN);
      if (seat ? !("fault" in seat) : !pastHost(its, holds, ctx.config.tolerance_in * MM_PER_IN)) continue;
    }
    const ownFacet = facetDepthMm(body.pieces());
    yield;
    // A round or oval section is measured on corners that sit on its curve, so the real solids can be nearer by
    // both facet depths. Measure that much past the clearance, and keep a pair whose least possible gap is inside it.
    const facetMm = ownFacet + facetDepthMm(other.pieces());
    yield;
    const reach = far + facetMm;
    const kept = ctx.measured(body.key, other.key, reach);
    // A bound proved for a smaller tolerance doesn't settle a larger one.
    const known = kept?.kind === "overlap" && kept.atLeast && kept.depthMm < enoughDepthMm(ctx.config.tolerance_in) ? undefined : kept;
    // The native slab must be the second body so its cutouts are respected.
    const measure = known ?? (checkDeck ? measureNeighbor(ctx, other, body, reach) : measureNeighbor(ctx, body, other, reach));
    if (!known) ctx.remember(body.key, other.key, reach, measure);
    // A surface can have zero thickness. Clip it against the inset run before
    // the solids-only depth and clearance tests discard a flat or thin deck.
    const linkedFace = gap === 0 && other.trianglesMm && linkedDeckRun(el, other)
      ? linkedFaceCrossing(body.pieces(), other.box, other.trianglesMm, ctx.config.tolerance_in * MM_PER_IN)
      : undefined;
    let leastMm: number | undefined;
    if (!linkedFace && measure.kind === "gap" && measure.gapMm >= clearanceMm) {
      leastMm = checkDeck ? leastNeighborGapMm(ctx.model, other, body, measure.gapMm, clearanceMm, facetMm) : leastNeighborGapMm(ctx.model, body, other, measure.gapMm, clearanceMm, facetMm);
      if (leastMm >= clearanceMm) continue;
    }
    // Keep what stands on the roof, and a flashing in the thickness, clear. An offset leg can still cross a sloped roof on its own.
    if (isPart && other.kind === "roof" && obstacle) {
      const spans = spansAtCenter(ctx, body, obstacle) || isHollowPart(ctx.model.elements, el);
      if (!crossesRoofFace(ctx, offTheRoof(ctx, body.pieces(), obstacle), obstacle, spans)) continue;
    }
    const shell = isPart && isHollowBody(body.pieces());
    // A part in a wall opening (a unit's wall plenum in its louver opening, a sleeve in its bore) never meets the wall.
    // Cache the opening result with the measured pair so hard, soft and
    // penetration rules do one sweep and agree on the same cut.
    const wrapped = obstacle?.kind === "wall" && isPart ? matchWrap(ctx.model, obstacle, other.box, el) : null;
    const throat = wrapped && "throat" in wrapped ? wrapped.throat : undefined;
    const inOpening = obstacle?.kind !== "wall" || throat ? null : wrapped && !("throat" in wrapped) ? wrapped : isPart
      ? solidInWallOpening(ctx.model, body.pieces(), obstacle, other.box, el)
      : matchRun(ctx.model, el, obstacle, middleBase(obstacle, other.box));
    if (inOpening && "fit" in inOpening) continue;
    // Mounted on a face of this wall: it meets the wall by design, so touching it or standing into it within the tolerance is no clash.
    if (obstacle && wallMountStation(el, obstacle) !== undefined && !(measure.kind === "overlap" && exceedsTolerance(measure.depthMm, ctx.config.tolerance_in * MM_PER_IN, other.box))) continue;
    // The same for the linked wall it is mounted on, and its body may stand anywhere in that wall that doesn't leave it.
    const linkedMount = isPart ? linkedMountOf(ctx.model, ctx.linked, el, body.pieces(), other) : null;
    if (linkedMount === "inside" || (linkedMount === "past" && !(measure.kind === "overlap" && exceedsTolerance(measure.depthMm, ctx.config.tolerance_in * MM_PER_IN, other.box)))) continue;
    const pocket = obstacle?.kind === "wall" && isPart ? fitInPocket(ctx, body.pieces(), obstacle, other.box, el) : null;
    if (pocket === "fits") continue;
    // Placed free outside the footprint and bearing on this wall's outside face (an eave bracket row, a pergola's ledger): the same,
    // unless it stands in one of the wall's openings and misses it (that is the opening's clash).
    if (isPart && !inOpening && bearsOnThisWall(ctx, el, other, measure)) continue;
    // Between the studs of a layered wall there is room for it. One in an opening it misses is that opening's clash.
    const studs = obstacle?.kind === "wall" && !inOpening && !throat && measure.kind === "overlap" && measure.depthMm > SERVICE_OVERLAP_EPS_MM
      ? fitInStudSpace(ctx.model, el, body.pieces(), obstacle, other.box, pocket !== null && "pastMm" in pocket) : null;
    if (studs && "fits" in studs) continue;
    const opened = other.kind === "roof" && obstacle !== undefined && inHostOpening(ctx, body, other, obstacle);
    if (other.kind === "roof" && (measure.kind === "gap" || measure.depthMm <= SERVICE_OVERLAP_EPS_MM)) {
      // As through a slab: what fits its roof opening clears the roof, however snug the opening is. A riser in
      // line with one can end at the roof's face (a joint, a capped stub) with no part of it in the opening.
      if (opened || (obstacle && body.plumb && underOpening(ctx, body, obstacle))) continue;
      // A solid part near a roof it goes past (a pole at the eave) is no clash. A curb still keeps its clearance.
      if (isPart && !shell) continue;
    }
    if (measure.kind === "gap") {
      if (obstacle && leadsIntoStuds(ctx, el, obstacle, other.box)) continue;
      if (shell && obstacle?.kind === "slab" && inHostOpening(ctx, body, other, obstacle)) continue;
      if (shell && threadsShell(ctx.model, obstacle, body.pieces())) continue;
      if (el.kind === "run_segment" && obstacle?.kind === "part" && threadsShell(ctx.model, el, other.pieces())) continue;
    }
    const sleeve = measure.kind === "overlap" && obstacle ? castInSleeve(ctx, el, body, other, obstacle) : undefined;
    // A pipe through a sleeve is still a crossing to seal, so the penetration rule lists it.
    if (sleeve !== undefined && el.kind !== "run_segment") continue;
    // An ordinary uncut riser retains its penetration review. A riser
    // intersecting both void and solid is an undersized or misplaced cut.
    if (floor?.kind === "slab" && (measure.kind !== "overlap" || !inHostOpening(ctx, body, other, floor))) continue;
    // An add-on's rule that reads this pair closer than two solids (a pipe in a joist's hole) speaks for it.
    if (obstacle && ctx.settled(obstacle, el, measure)) continue;
    if (cast && ctx.settled(cast.part, cast.host, measure)) continue;
    out.push({
      other, measure, clearanceMm, isStructure,
      ...(leastMm !== undefined ? { leastMm } : {}),
      ...(sleeve !== undefined ? { sleeve } : {}),
      ...(linkedFace !== undefined ? { linkedFace } : {}),
      ...(studs ? ("over" in studs ? { studs: studs.over } : { studExit: studs.leaves }) : {}),
      ...(pocket ? { pocket } : {}),
      ...(throat ? { throat } : {}),
      ...(linkedMount ? { linkedMount } : {}),
      ...(inOpening ? ("missed" in inOpening ? inOpening : { crossing: inOpening }) : {}),
      // A part through a roof with no opening for it goes through, however thin its own walls are.
      clipsHole: floor?.kind === "slab" || (shell && (obstacle?.kind === "wall" || obstacle?.kind === "slab" || other.kind === "roof")) || (isPart && other.kind === "roof" && !opened),
    });
  }
  return out;
}

/** How `el` really stands to a wall with recesses, where that isn't what the check measured. */
function realToRecessed(ctx: RuleContext, el: BimElement, p: PairResult): PairMeasure | null | undefined {
  const wall = p.other.elementId ? ctx.model.elements[p.other.elementId] : undefined;
  if (wall?.kind !== "wall" || !wall.cuts) return undefined;
  const asItIs = elementShape(ctx.model.elements, wall, (name) => ctx.elevationOfLevel(name))?.asItIs;
  const body = ctx.body(el.id);
  return asItIs && body ? pairAsItIs(ctx.model.elements, body, { elementId: wall.id, box: p.other.box, pieces: () => p.other.pieces(), asItIs }, p.measure) : undefined;
}

function otherName(ctx: RuleContext, b: BodyRecord): string {
  if (b.linked) return `${b.linked.name || b.linked.ifcClass} (linked)`;
  return b.elementId ? ctx.name(b.elementId) : b.key;
}

/** Ours-against-ours findings are worded from the side the edit changed; only another initiator's run can report it. */
function otherSideSpeaks(ctx: RuleContext, el: BimElement, p: PairResult): boolean {
  return p.other.elementId !== null && INITIATORS.has(p.other.kind) && ctx.changed.has(p.other.elementId) && !ctx.changed.has(el.id);
}

/** runOuterSize falls back to nominal before adding any wrap when a
 * product row is missing. Report that uncertainty on either side of a pair. */
function usesNominalDiameter(el: BimElement | undefined): boolean {
  if (el?.kind === "run_segment") return el.size.shape === "pipe" && !pipeRow(el.size);
  return el?.kind === "run_fitting" && el.ports.some(({ size }) => size.shape === "pipe" && !pipeRow(size));
}

// Legacy findings use (0, 0) as an absent point. Disambiguate measured
// contacts there without increasing every other finding's payload.
function contactAt(level: string, point: P3) {
  const x_ft = feet(point.x), y_ft = feet(point.y);
  return { level, x_ft, y_ft, z_ft: feet(point.z), ...(x_ft === 0 && y_ft === 0 ? { hasPoint: true } : {}) };
}

function emitPair(ctx: RuleContext, rule: string, severity: "error" | "warning" | "info", el: BimElement, p: PairResult, message: string, fixHint: string, fixTool: string, contact?: P3): void {
  const body = ctx.body(el.id);
  if (!body) return;
  const c = contact ?? sharedCentre(body.box, p.other.box);
  const other = p.other.elementId ? ctx.model.elements[p.other.elementId] : undefined;
  const parts = [...(el.kind === "part" ? [body.pieces()] : []), ...(other?.kind === "part" ? [p.other.pieces()] : [])];
  const basis = [
    usesNominalDiameter(el) || usesNominalDiameter(other) ? "nominal pipe diameter" : undefined,
    body.assumed,
    p.other.assumed,
  ].filter((x): x is string => Boolean(x));
  const nominal = basis.length > 0 ? [...new Set(basis)].join("; ") : undefined;
  const found = measuredFinding(severity, message, parts, nominal);
  ctx.emit({
    rule,
    severity: found.severity,
    elementIds: p.other.elementId ? [el.id, p.other.elementId] : [el.id],
    ...(p.other.linked ? { linked: [p.other.linked] } : {}),
    at: contactAt(ctx.levelNameOf(el), c),
    message: clip(found.message),
    fix: { tool: fixTool, hint: clip(fixHint, 120) },
  });
}

function moveTool(el: BimElement): string {
  if (el.kind === "part") return "bim_move_elements";
  if (el.kind === "run_segment" || el.kind === "run_fitting") return "bim_offset_run";
  return "bim_move_elements";
}

/** A single piece's projected overlap cannot tell us how far to move past a whole section. */
function compoundSectionHint(p: PairResult): string | null {
  return p.other.kind === "structure" && p.other.pieces().length > 1
    ? "check the full section, move or reroute clear of every piece, then run the clash check again"
    : null;
}

/** Whether either part of a pair was measured on its outline box. Runs only cross runs of their own system, so a part is never in clash-self. */
function onOutline(ctx: RuleContext, el: BimElement, p: PairResult): boolean {
  return measuredOnOutline(ctx.body(el.id)?.pieces() ?? []) || measuredOnOutline(p.other.pieces());
}

/** An opening as something reaches into it: "the opening of door D1", or a plain opening by its own name. */
function openingWords(ctx: RuleContext, id: string | undefined): string | null {
  if (id === undefined) return null;
  const el = ctx.model.elements[id];
  return el?.kind === "opening" && (el.openingType === "door" || el.openingType === "window") ? `the opening of ${ctx.name(id)}` : ctx.name(id);
}

function hardOrSelf(ctx: RuleContext, el: BimElement, rule: "clash-hard" | "clash-self" | typeof CLASH_OUTLINE): void {
  const wantSelf = rule === "clash-self";
  const tol = ctx.config.tolerance_in * MM_PER_IN;
  const mySystem = systemOf(el);
  const units = unitSystemOf(ctx.model);
  for (const p of pairsOf(ctx, el)) {
    if (p.linkedFace !== undefined) {
      if (p.linkedFace && rule === "clash-hard") {
        emitPair(ctx, rule, "error", el, p, `${ctx.name(el.id)} crosses a mesh face of ${otherName(ctx, p.other)}`,
          "Check the opening and sleeve in section before cutting or moving the run", "bim_run_script", p.linkedFace);
      }
      continue;
    }
    if (p.measure.kind !== "overlap" || !isHardOverlap(p, tol) || otherSideSpeaks(ctx, el, p)) continue;
    const same = mySystem !== null && p.other.elementId !== null && systemOf(ctx.model.elements[p.other.elementId]) === mySystem;
    if (same !== wantSelf || onOutline(ctx, el, p) !== (rule === CLASH_OUTLINE)) continue;
    if (!wantSelf && (p.crossing || p.sleeve !== undefined)) continue;
    const depth = depthText(p.measure, units, p.measure.depthMm < MM_PER_IN ? fineLengthText : lengthText);
    const a = ctx.name(el.id);
    const b = otherName(ctx, p.other);
    if (p.other.linkedKind === "wall" && el.kind === "part" && el.host?.kind === "wall_face") {
      const host = ctx.model.elements[el.host.elementId];
      const wall = ctx.body(el.host.elementId), part = ctx.body(el.id);
      if (host?.kind === "wall" && wall && part && ctx.coexists(el.id, host.id) &&
          fitInPocket(ctx, part.pieces(), host, wall.box, el, p.other) === "fits") {
        emitPair(ctx, rule, "error", el, p, `${a} fits its native recess. The bounds of ${b} may match the host wall and overlap the part by ${depth}`,
          "Check whether both walls represent the same partition and verify the recess in section before moving the part", "bim_run_script");
        continue;
      }
    }
    if (linkedDeckRun(el, p.other)) {
      emitPair(ctx, rule, "error", el, p, `Check linked bounds where ${a} overlaps ${b} by ${depth}`,
        "Check the opening and sleeve in section before cutting or moving the run", "bim_run_script");
      continue;
    }
    if (linkedContact(el, p.other)) {
      // The link index has no cuts or detailed mesh. A curb or a recessed
      // terminal can have an intentional penetration, so do not prescribe a move.
      emitPair(ctx, rule, "error", el, p, `Check linked bounds where ${a} overlaps ${b} by ${depth}`,
        "Verify the actual surface, openings and intended mounting in section before moving the element", "bim_run_script");
      continue;
    }
    const by = moveOutText(p.measure, tol, units);
    // A straight run into a wall may be meant to pass: say how to mark that (#847), first, so the clip keeps it.
    const wall = !wantSelf && (el.kind === "run_segment" || el.kind === "part") && p.other.elementId !== null ? ctx.model.elements[p.other.elementId] : undefined;
    const missed = wantSelf ? undefined : p.missed;
    if (missed) {
      // There is an opening there, but part of the run stands in the wall beside it: say which, and how to fix it.
      const opening = ctx.name(missed.void.elementId);
      const len = (mm: number) => lengthText(mm, units, { round: "up" });
      if (missed.profileMismatch) {
        const message = `${a} passes ${depth} into ${b}: ${opening} does not clear its profile even when centred`;
        const hint = `check the shape of ${opening} against ${a} and enlarge or reshape it to clear the entire profile`;
        emitPair(ctx, rule, "error", el, p, message, hint, moveTool(el));
        continue;
      }
      const offset = Math.hypot(missed.off.along, missed.off.up);
      const offBy = offset < MM_PER_IN ? fineLengthText(offset, units) : lengthText(offset, units);
      const message = missed.tooSmall
        ? `${a} passes ${depth} into ${b}: ${opening} is too small for it (needs ${len(missed.needs.width)} x ${len(missed.needs.height)} clear)`
        : `${a} passes ${depth} into ${b}: ${opening} is off-centre, ${offBy} from its axis`;
      const hint = missed.tooSmall
        ? `enlarge ${opening} to at least ${len(missed.needs.width)} x ${len(missed.needs.height)}, centred on ${a}`
        : `re-centre ${opening} on ${a} (${offBy} off), or move ${a} into it`;
      emitPair(ctx, rule, "error", el, p, message, hint, moveTool(el));
      continue;
    }
    if (p.studs) {
      const { message, hint } = studOverrunWords(p.studs, a, b, units);
      emitPair(ctx, rule, "error", el, p, message, hint, moveTool(el));
      continue;
    }
    if (p.studExit) {
      const { message, hint } = studExitWords(p.studExit, a, b, openingWords(ctx, p.studExit.openingId), units);
      emitPair(ctx, rule, "error", el, p, message, hint, moveTool(el));
      continue;
    }
    if (p.throat) {
      const { message, hint } = throatMissWords(p.throat, a, b, units);
      emitPair(ctx, rule, "error", el, p, message, hint, moveTool(el));
      continue;
    }
    if (p.pocket) {
      const { message, hint } = pocketMissWords(p.pocket, a, b, units);
      emitPair(ctx, rule, "error", el, p, message, hint, "bim_run_script");
      continue;
    }
    if (p.linkedMount) {
      emitPair(ctx, rule, "error", el, p, p.linkedMount === "past"
        ? `${a} passes ${depth} into ${b}, the wall it is mounted on, and comes out of it`
        : `${a} passes ${depth} into ${b}, and isn't on the face it was mounted on`,
      p.linkedMount === "past"
        ? "use a shallower or smaller body, move it along the wall, or get an opening for it in the linked model"
        : "mount it again where the link has the wall now (equipment.hostOnLinkedWall), then check again", "bim_run_script");
      continue;
    }
    const sectionHint = compoundSectionHint(p);
    if (sectionHint) {
      emitPair(ctx, rule, "error", el, p, `${a} intersects the section of ${b}`, sectionHint, moveTool(el));
      continue;
    }
    const message = wantSelf ? `${a} crosses its own system's ${b}, ${depth} deep` : `${a} passes ${depth} into ${b}`;
    // Moving a mounted part off its own wall can break its installation.
    // Keep the error until the body and any declared pocket actually fit.
    if (wall && wallMountStation(el, wall) !== undefined) {
      emitPair(ctx, rule, "error", el, p, message,
        "Check the host face, saved part geometry and wall recess in section before changing the mounting", "bim_run_script");
      continue;
    }
    const hint = p.other.kind === "roof" ? `if it is meant to pass, cut a roof opening there (building.roofOpening or building.penetration); else move it ${by}` : wall?.kind === "wall" && el.kind === "run_segment" ? `if it is meant to pass, add a wall opening there (building.wallOpening or building.penetration); else move it ${by}` : `move or reroute ${a} by ${by}`;
    emitPair(ctx, rule, "error", el, p, message, hint, moveTool(el));
  }
}

/** Review pairs exceeding this fraction of the smaller footprint. Containment alone does not establish a duplicate. */
const DUPLICATE_SHARE = 0.9;

/** What a duplicate is compared by. Null: not checked. */
function duplicateGroup(ctx: RuleContext, el: BimElement | undefined): string | null {
  if (isAnalyticalStandIn(el)) return null;
  if (el?.kind === "slab") return "slab";
  if (el?.kind === "wall") {
    // A path's chord or an attached wall's bounding box need not be occupied.
    const p = el.placement;
    if (el.bodyProfile || el.endAttachments || el.cuts?.length ||
        (p && (p.kind !== "line" || p.topLevelId || p.topSurface || p.baseSurface || p.startOffsetMm ||
          p.endOffsetMm || p.rollDeg || p.lateral !== "center" || p.vertical !== "bottom"))) return null;
    return "wall";
  }
  if (el?.kind !== "part" || el.planned !== undefined) return null;
  const type = ctx.model.elements[el.typeId];
  if (type?.kind !== "part_type") return null;
  // Generic is a fallback, not a common purpose. A column and its plate
  // can share an insertion and overlap in plan without being two columns.
  const { category, familyName } = type.definition;
  return category === "generic" ? `generic:${familyName}` : `part:${category}`;
}

/** Equal thickness on a common axis makes the footprint share the length share.
 * Project from the same wall on full and scoped checks, including reversed runs. */
function duplicateWallShare(ctx: RuleContext, a: Wall, b: Wall): number {
  if (a.placement?.levelId !== b.placement?.levelId || a.partition?.level !== b.partition?.level ||
      a.height !== b.height || a.thickness !== b.thickness || a.wallType !== b.wallType || a.typeId !== b.typeId ||
      a.constructionStageId !== b.constructionStageId || a.classId !== b.classId) return 0;
  const dx = a.end.x - a.start.x;
  const dy = a.end.y - a.start.y;
  const length = Math.hypot(dx, dy);
  if (!(length > 0)) return 0;
  const onLine = (p: Vec2) => Math.abs(dx * (p.y - a.start.y) - dy * (p.x - a.start.x)) <= 1e-6 * length;
  if (!onLine(b.start) || !onLine(b.end)) return 0;
  const along = (p: Vec2) => (dx * (p.x - a.start.x) + dy * (p.y - a.start.y)) / length;
  const start = along(b.start);
  const end = along(b.end);
  const overlap = Math.min(length, Math.max(start, end)) - Math.max(0, Math.min(start, end));
  if (!(overlap > 0)) return 0;
  const share = overlap / Math.min(length, Math.abs(end - start));
  if (share <= DUPLICATE_SHARE) return 0;
  // A second wall may fill an opening. Consult the host index only for plausible pairs.
  const { elements } = ctx.model;
  if (assignedMaterialId(elements, a) !== assignedMaterialId(elements, b) ||
      hostVoidsOf(elements, a.id).length || hostVoidsOf(elements, b.id).length) return 0;
  return share;
}

/** A slab's drawn outline and openings; a part's footprint turned with it, so a part turned 45° doesn't claim its whole plan box. */
function footprintOf(ctx: RuleContext, el: BimElement, box: BodyRecord["box"]): Footprint {
  if (el.kind === "slab") return inspectPlanRings(el) ?? { outline: [] };
  const type = el.kind === "part" ? ctx.model.elements[el.typeId] : undefined;
  if (el.kind === "part" && type?.kind === "part_type") return extrusionFootprint(type, el) ?? { outline: partFootprint(type, el) };
  return { outline: [{ x: box.min.x, y: box.min.y }, { x: box.max.x, y: box.min.y }, { x: box.max.x, y: box.max.y }, { x: box.min.x, y: box.max.y }] };
}

function duplicateFootprints(ctx: RuleContext, el: BimElement): void {
  // Either member can report the pair. Keep standing errors in the edit's open_errors count.
  if (ctx.pairsFrom !== null && !ctx.pairsFrom.has(el.id) && ctx.config.rule_overrides?.["duplicate-footprint"]?.severity !== "error") return;
  const group = duplicateGroup(ctx, el);
  const body = ctx.body(el.id);
  if (group === null || !body) return;
  const mine = el.kind === "wall" ? null : footprintOf(ctx, el, body.box);
  const myArea = mine && footprintArea(mine);
  if (myArea !== null && myArea <= 0) return;
  for (const other of ctx.bodiesNear(body.box)) {
    if (other.elementId === null || other.elementId === el.id) continue;
    const them = ctx.model.elements[other.elementId];
    if (!them || body.layer !== other.layer || duplicateGroup(ctx, them) !== group) continue;
    if (!ctx.coexists(el.id, them.id)) continue;
    // Stacked, not coincident: a pad on a floor slab, a unit on another's top.
    if (Math.min(body.box.max.z, other.box.max.z) - Math.max(body.box.min.z, other.box.min.z) <= 0) continue;
    // A scoped edit may visit only the second member. Use the same clipping
    // order and reference level as a full scan, which visits ids in order.
    const mineFirst = el.id < them.id;
    const first = mineFirst ? el : them;
    const second = mineFirst ? them : el;
    let share: number;
    if (first.kind === "wall" && second.kind === "wall") {
      share = duplicateWallShare(ctx, first, second);
    } else {
      if (!mine || !myArea) continue;
      const theirs = footprintOf(ctx, them, other.box);
      const smaller = Math.min(myArea, footprintArea(theirs));
      if (smaller <= 0) continue;
      share = (mineFirst ? sharedFootprintArea(mine, theirs) : sharedFootprintArea(theirs, mine)) / smaller;
    }
    // Ignore only floating-point noise from conversion, clipping and area
    // division at the exact threshold. The share is unitless and at most 1.
    if (share - DUPLICATE_SHARE <= 8 * Number.EPSILON) continue;
    const c = sharedCentre(body.box, other.box);
    ctx.emit({
      rule: "duplicate-footprint",
      severity: "warning",
      elementIds: [first.id, second.id],
      at: contactAt(ctx.levelNameOf(first), c),
      message: clip(`${ctx.name(first.id)} ${first.id} and ${ctx.name(second.id)} ${second.id} share ${Math.min(100, Math.floor(share * 100))}% of the smaller footprint. Check for double counting.`),
      fix: { tool: "bim_move_elements", hint: "Review both elements and their hosts before adjusting the layout" },
    });
  }
}

type OpenVoid = ReturnType<typeof hostVoidsOf>[number];

/** An open void an element crosses a wall through but does not fit. */
export interface MissedWallOpening {
  readonly void: OpenVoid;
  readonly tooSmall: boolean;
  readonly profileMismatch: boolean;
  /** The clear width and height it needs, mm. */
  readonly needs: { readonly width: number; readonly height: number };
  /** Opening centre to its centre, along the wall and up, mm. */
  readonly off: { readonly along: number; readonly up: number };
}

/** How far a run's section may stand into an opening's rim and still pass (numerical slack: route ends are whole mm), mm. */
const OPENING_FIT_MM = 0.5;

/**
 * The part of a straight run inside a wall's thickness, in the wall's frame:
 * where its axis is at the middle of that part, how it drifts per unit of
 * depth into the wall, and the support of its swept outer section.
 */
interface WallCrossing {
  /** World point of the axis at the middle of the part inside the wall. */
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  /** Distance along the wall from its start, mm. */
  readonly along: number;
  /** Along-wall and vertical drift per mm of depth into the wall. */
  readonly du: number;
  readonly dz: number;
  /** Half the depth of wall the run occupies, mm: half the wall's thickness when it crosses both faces. */
  readonly depth: number;
  readonly len: number;
  /** The section's projected support on the wall face along the edge normal (x, y) (not unit). */
  support(x: number, y: number): number;
}

export function wallCrossing(model: ModelState, run: Extract<BimElement, { kind: "run_segment" }>, wall: Extract<BimElement, { kind: "wall" }>): WallCrossing | null {
  const lx = wall.end.x - wall.start.x;
  const ly = wall.end.y - wall.start.y;
  const len = Math.hypot(lx, ly);
  if (len < 1e-6) return null;
  const u = { x: lx / len, y: ly / len };
  const n = { x: -u.y, y: u.x };
  const z0 = levelElevation(model.elements, run.levelId);
  const a = { x: run.start.x, y: run.start.y, z: run.start.z + z0 };
  const b = { x: run.end.x, y: run.end.y, z: run.end.z + z0 };
  const da = (a.x - wall.start.x) * n.x + (a.y - wall.start.y) * n.y;
  const db = (b.x - wall.start.x) * n.x + (b.y - wall.start.y) * n.y;
  if (da === db) return null;
  const size = clashSize(run.size, run.insulation);
  const hw = sizeWidth(size) / 2;
  const hh = sizeHeight(size) / 2;
  // A run may cross both faces, or end inside the wall (at a louver or a
  // wall cap). Keep only the depth of wall it occupies. An end cap inside the
  // wall is square to the run, so an oblique end reaches past its centre.
  const axis = Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  const cos = Math.abs(db - da) / axis;
  const cap = Math.hypot(hw, hh) * Math.sqrt(Math.max(0, 1 - cos * cos));
  const half = wall.thickness / 2;
  const lo = Math.max(-half, Math.min(da, db) - cap);
  const hi = Math.min(half, Math.max(da, db) + cap);
  if (hi <= lo) return null;
  const mid = (lo + hi) / 2;
  const t = (mid - da) / (db - da);
  const at = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: a.z + t * (b.z - a.z) };
  const along = (at.x - wall.start.x) * u.x + (at.y - wall.start.y) * u.y;
  const du = ((b.x - a.x) * u.x + (b.y - a.y) * u.y) / (db - da);
  const dz = (b.z - a.z) / (db - da);
  const horizontal = Math.hypot(1, du);
  // Project the section along the run onto the wall face. For round
  // pipe the projected support is exact, even at grazing angles.
  const support = (x: number, y: number): number => {
    const width = hw * Math.abs(x * horizontal + y * du * dz / horizontal);
    const height = hh * Math.abs(y) * Math.hypot(horizontal, dz) / horizontal;
    return size.shape === "rect" ? width + height : Math.hypot(width, height);
  };
  return { at, along, du, dz, depth: (hi - lo) / 2, len, support };
}

function matchRun(model: ModelState, run: BimElement, wall: BimElement, wallBaseZ: number) {
  if (run.kind !== "run_segment" || wall.kind !== "wall") return null;
  const c = wallCrossing(model, run, wall);
  if (!c) return null;
  const match = matchOpening(model, run, wall, wallBaseZ, c.len, {
    along: c.along, z: c.at.z,
    support: (x, y) => c.support(x, y) + c.depth * Math.abs(x * c.du + y * c.dz),
  });
  return match && "fit" in match ? { void: match.fit, at: c.at } : match;
}

/** Where a straight run crosses a wall, or ends in it, and the open void in that wall its whole section passes through, if any. */
export function openVoidCrossing(model: ModelState, run: BimElement, wall: BimElement, wallBaseZ: number): { readonly void: OpenVoid; readonly at: { x: number; y: number; z: number } } | null {
  const match = matchRun(model, run, wall, wallBaseZ);
  return match && "void" in match ? match : null;
}

/**
 * Whether a fitting only turns up (or down) through this slab: a closet bend, a coupling on a riser. It has a port that
 * looks straight up or down, and at its other ports the pipe is clear of the slab, over or under it. It is then read as
 * the riser it belongs to. A bend whose level pipe lies in the slab is not one.
 */
function turnsThroughSlab(ctx: RuleContext, el: BimElement, slab: BodyRecord): boolean {
  if (el.kind !== "run_fitting" || !el.ports.some((p) => nearPlumb(p.direction))) return false;
  const base = levelElevation(ctx.model.elements, el.levelId), slack = ctx.config.tolerance_in * MM_PER_IN;
  return el.ports.every((p) => {
    if (nearPlumb(p.direction)) return true;
    const z = base + p.position.z, half = sizeHeight(clashSize(p.size, el.insulation)) / 2;
    return z + half <= slab.box.min.z + slack || z - half >= slab.box.max.z - slack;
  });
}

/** Whether a riser joined to this fitting passes through the same slab, and so lists it. */
function riserListsFloor(ctx: RuleContext, fitting: Extract<BimElement, { kind: "run_fitting" }>, slab: BodyRecord): boolean {
  const floor = slab.elementId && ctx.model.elements[slab.elementId];
  if (!floor) return false;
  return fitting.ports.some((p) => {
    const segment = p.link && ctx.model.elements[p.link.elementId];
    // A former or future riser cannot account for the full life of the bend in this floor.
    if (!segment || !phaseCoversOverlap(organizationOf(ctx.model), segment, fitting, floor)) return false;
    const run = ctx.body(segment.id);
    return !!run?.plumb && (ctx.measured(run.key, slab.key, 1) ?? measureNeighbor(ctx, run, slab, 1)).kind === "overlap";
  });
}

/** Whether a pipe that stops short of a stud wall is joined there to a fitting that carries it into the studs. */
function leadsIntoStuds(ctx: RuleContext, run: BimElement, wall: BimElement, wallBox: Aabb): boolean {
  if (run.kind !== "run_segment" || run.flex || wall.kind !== "wall") return false;
  return [run.links.start, run.links.end].some((link) => {
    const fitting = link && ctx.model.elements[link.elementId];
    if (fitting?.kind !== "run_fitting" || !phaseCoversOverlap(organizationOf(ctx.model), fitting, run, wall)) return false;
    const body = ctx.body(fitting.id);
    const fit = body && boxGap(body.box, wallBox) === 0 ? fitInStudSpace(ctx.model, fitting, body.pieces(), wall, wallBox) : null;
    return fit !== null && "fits" in fit && squareToWall(run, wall);
  });
}

const plannedCounts = new WeakMap<object, number>();

/** Planned parts in the model, counted once per model state from the per-kind index. */
function plannedCount(model: ModelState): number {
  let n = plannedCounts.get(model.elements);
  if (n === undefined) {
    n = 0;
    for (const part of elementsOfKind(model.elements, "part")) if (part.planned !== undefined) n += 1;
    plannedCounts.set(model.elements, n);
  }
  return n;
}

// The edit receipt matches failed checks by rule. An unread solid prevents both
// overlap and clearance checks, even when the user enabled only one of them.
const unreadClash = (rule: "clash-hard" | "clash-soft"): NonNullable<RuleDef["onUnreadBody"]> =>
  (ctx, el, err) => emitNotChecked(ctx, rule, el.id, `${clip(ctx.name(el.id), 60)} not checked for clashes`, err);

export const coordinationRules: readonly RuleDef[] = [
  {
    // Planned parts have no location, so the clash rules never see them; this says so instead of staying silent.
    id: "planned-not-checked",
    version: 1,
    pack: "coordination",
    severity: "info",
    title: "A part that isn't placed yet, so nothing checks it for clashes",
    scope: "element",
    kinds: ["part"],
    run: (ctx, el) => {
      if (el.kind !== "part" || el.planned === undefined) return;
      const n = plannedCount(ctx.model);
      const hint = el.planned.levelHint ? ctx.model.elements[el.planned.levelHint] : undefined;
      ctx.emit({
        rule: "planned-not-checked",
        severity: "info",
        elementIds: [el.id],
        at: { level: hint?.kind === "level" ? hint.name : (el.partition?.level ?? ""), x_ft: 0, y_ft: 0, z_ft: 0 },
        message: clip(`${ctx.name(el.id)} isn't placed yet: ${n} planned element${n === 1 ? "" : "s"} not checked for clashes`),
        fix: { tool: "bim_place_part", hint: "place it: Not placed yet › Place, a place_planned_part edit, or bim_place_part with part_id" },
      });
    },
  },
  {
    id: "clash-hard",
    version: 15,
    pack: "coordination",
    pairsOnly: true,
    severity: "error",
    title: "Solids overlap by more than the tolerance (ours against ours, or a linked model)",
    scope: "element",
    kinds: ["run_segment", "run_fitting", "part", "duct_segment", "equipment", "slab", "component", "beam"],
    pairObstacles: { kinds: ["slab", "component", "beam"] },
    notChecked: {
      skips: (model, el) => componentMissingClassBody(model.elements, el) !== null,
      words: (n) => `not checked: ${n} structural component${n === 1 ? " has" : "s have"} no clash solid because a required dimension (such as footing thickness) is not stated`,
    },
    noSolid: { kinds: ["architecture.stair", "component"], noun: (model, el) => withoutClashSolid(model.elements, el) },
    prepare: pairSteps,
    onUnreadBody: unreadClash("clash-hard"),
    run: (ctx, el) => {
      hardOrSelf(ctx, el, "clash-hard");
      framingThroughShell(ctx, el, solidInWallOpening, "clash-hard");
    },
  },
  {
    // Without the solid engine, a part whose shape can't be split exactly is read as boxes round its features. An
    // overlap with those may be with a hole. It is a place to look, with an id of its own: accepted here, the same
    // pair still comes up under clash-hard once its real shape is measured.
    id: CLASH_OUTLINE,
    version: 6,
    pack: "coordination",
    hardClash: true,
    softens: "clash-hard",
    pairsOnly: true,
    severity: "warning",
    title: "Something overlaps the outline box of a part whose real shape couldn't be measured",
    scope: "element",
    kinds: ["run_segment", "run_fitting", "part", "duct_segment", "equipment"],
    prepare: pairSteps,
    run: (ctx, el) => {
      hardOrSelf(ctx, el, CLASH_OUTLINE);
      framingThroughShell(ctx, el, solidInWallOpening, CLASH_OUTLINE);
    },
  },
  {
    id: "penetration",
    version: 3,
    pack: "coordination",
    severity: "info",
    title: "A run passes through a wall opening or a floor slab: it needs a sleeve and a seal",
    scope: "element",
    kinds: ["run_segment", "run_fitting"],
    prepare: pairSteps,
    run: (ctx, el) => {
      if (el.kind !== "run_segment" && el.kind !== "run_fitting") return;
      const a = ctx.name(el.id);
      for (const p of pairsOf(ctx, el)) {
        if (p.measure.kind !== "overlap" || otherSideSpeaks(ctx, el, p)) continue;
        const through = p.crossing?.void.elementId ?? p.sleeve;
        if (through === undefined) continue;
        const opening = ctx.name(through);
        emitPair(ctx, "penetration", "info", el, p, `${a} passes through ${otherName(ctx, p.other)} at ${opening}`, p.crossing ? `sleeve and seal ${a} where it passes ${opening}` : `seal ${a} in ${opening}`, "bim_run_script");
      }
      // Risers: the clash pairs leave plumb runs and slabs alone, so every floor they pass is listed here.
      const body = ctx.body(el.id);
      if (!body || (!body.plumb && el.kind !== "run_fitting")) return;
      for (const other of ctx.obstaclesNear(body.box)) {
        const floorEl = other.elementId ? ctx.model.elements[other.elementId] : undefined;
        if (!other.elementId || floorEl?.kind !== "slab" || isAnalyticalStandIn(floorEl)) continue;
        if (body.layer !== null && other.layer !== null && body.layer !== other.layer) continue;
        if (!ctx.coexists(el.id, other.elementId)) continue;
        // A bend that turns up through the floor is the riser's own passage: said once, by the riser when it is in the floor too.
        if (el.kind === "run_fitting" && (!turnsThroughSlab(ctx, el, other) || riserListsFloor(ctx, el, other))) continue;
        if (pairsOf(ctx, el).some((pair) => pair.clipsHole && pair.other.key === other.key)) continue;
        if ((ctx.measured(body.key, other.key, 1) ?? measureNeighbor(ctx, body, other, 1)).kind !== "overlap") continue;
        const sleeve = el.kind === "run_segment" ? castInSleeve(ctx, el, body, other, floorEl) : undefined;
        const p: PairResult = { other, measure: { kind: "gap", gapMm: 0 }, clearanceMm: 0, isStructure: true, ...(sleeve !== undefined ? { sleeve } : {}) };
        if (sleeve !== undefined) {
          const sleeveName = ctx.name(sleeve);
          emitPair(ctx, "penetration", "info", el, p, `${a} passes through floor ${otherName(ctx, other)} at ${sleeveName}`, `seal ${a} in ${sleeveName}`, "bim_run_script");
        } else {
          emitPair(ctx, "penetration", "info", el, p, `${a} passes through floor ${otherName(ctx, other)}`, `cut a floor opening (building.penetration or building.floorOpening), cast a sleeve, or model a shaft`, "bim_run_script");
        }
      }
    },
  },
  {
    id: "clash-self",
    version: 3,
    pack: "coordination",
    pairsOnly: true,
    severity: "error",
    title: "A run crosses another run of the same system",
    scope: "element",
    kinds: ["run_segment", "run_fitting"],
    prepare: pairSteps,
    run: (ctx, el) => hardOrSelf(ctx, el, "clash-self"),
  },
  {
    id: "clash-soft",
    version: 15,
    pack: "coordination",
    pairsOnly: true,
    severity: "warning",
    title: "Closer than the clearance distance",
    scope: "element",
    kinds: ["run_segment", "run_fitting", "part", "duct_segment", "equipment"],
    prepare: pairSteps,
    onUnreadBody: unreadClash("clash-soft"),
    run: (ctx, el) => {
      const tol = ctx.config.tolerance_in * MM_PER_IN;
      const units = unitSystemOf(ctx.model);
      for (const p of pairsOf(ctx, el)) {
        if (p.linkedFace || linkedContact(el, p.other) || isHardOverlap(p, tol) || otherSideSpeaks(ctx, el, p) || p.crossing || p.sleeve !== undefined) continue;
        if (rooftopPortContact(ctx, el, p) || supportContact(ctx, el, p) || bearingContact(ctx, el, p.other, p.measure, SERVICE_OVERLAP_EPS_MM)) continue;
        const a = ctx.name(el.id);
        const b = otherName(ctx, p.other);
        const clearance = lengthText(p.clearanceMm, units);
        const real = realToRecessed(ctx, el, p);
        if (real) {
          // The check's own figure still decides. The words give the real one, and the room the check asks for.
          const short = p.clearanceMm - (p.measure.kind === "gap" ? p.leastMm ?? p.measure.gapMm : -p.measure.depthMm);
          const how = real.kind === "overlap" ? `overlaps ${b} by ${fineLengthText(real.depthMm, units)}`
            : real.gapMm === 0 ? `touches ${b}`
              : real.gapMm < p.clearanceMm ? `is ${fineLengthText(real.gapMm, units)} from ${b}`
                : `may be too close to ${b}: ${fineLengthText(Math.max(0, p.clearanceMm - short), units)} to ${fineLengthText(real.gapMm, units)}`;
          emitPair(ctx, "clash-soft", "warning", el, p, `${a} ${how} (clearance ${clearance}; ${RECESS_REASON})`, `give ${a} ${lengthText(short, units, { round: "up" })} more room`, moveTool(el));
          continue;
        }
        if (p.measure.kind === "gap" && p.leastMm !== undefined) {
          // Clear on the sampled corners only: the real gap is somewhere between the two figures, and may be inside the clearance.
          const gap = p.measure.gapMm, least = p.leastMm;
          const message = `${a} may be too close to ${b}: ${fineLengthText(least, units)} to ${fineLengthText(gap, units)} (clearance ${clearance}; round sections measured as 12-sided)`;
          emitPair(ctx, "clash-soft", "warning", el, p, message, `check the real gap, or give ${a} up to ${lengthText(p.clearanceMm - least, units, { round: "up" })} more room`, moveTool(el));
          continue;
        }
        const sectionHint = compoundSectionHint(p);
        if (sectionHint) {
          const relation = p.measure.kind === "gap" ? `is ${fineLengthText(p.measure.gapMm, units)} from` : p.measure.depthMm > SERVICE_OVERLAP_EPS_MM ? "overlaps" : "touches";
          emitPair(ctx, "clash-soft", "warning", el, p, `${a} ${relation} the section of ${b} (clearance ${clearance})`, sectionHint, moveTool(el));
          continue;
        }
        if (p.measure.kind === "overlap") {
          if (p.measure.depthMm > SERVICE_OVERLAP_EPS_MM) {
            const depth = depthText(p.measure, units, fineLengthText);
            const message = `${a} overlaps ${b} by ${depth} (clearance ${clearance})`;
            const hint = `move or reroute ${a} by ${moveOutText(p.measure, p.clearanceMm, units)} (${depth} overlap + ${clearance} clearance)`;
            emitPair(ctx, "clash-soft", "warning", el, p, message, hint, moveTool(el));
          } else {
            const message = `${a} touches ${b} (clearance ${clearance})`;
            emitPair(ctx, "clash-soft", "warning", el, p, message, `give ${a} ${lengthText(p.clearanceMm, units, { round: "up" })} more room`, moveTool(el));
          }
          continue;
        }
        if (p.measure.kind !== "gap") continue;
        const gap = p.measure.gapMm;
        const message = `${a} is ${fineLengthText(gap, units)} from ${b} (clearance ${clearance})`;
        emitPair(ctx, "clash-soft", "warning", el, p, message, `give ${a} ${lengthText(p.clearanceMm - gap, units, { round: "up" })} more room`, moveTool(el));
      }
    },
  },
  {
    // When several agents build one model, one thing gets built twice: a device on its symbol and again on its label, two steps' bollards.
    id: "duplicate-footprint",
    version: 2,
    pack: "coordination",
    severity: "warning",
    title: "Two slabs, matching straight walls on one line or same-category parts overlap more than 90% of the smaller footprint (generic parts must share a family)",
    scope: "element",
    kinds: ["part", "slab", "wall"],
    run: (ctx, el) => duplicateFootprints(ctx, el),
  },
  // Against linked discipline drawings (DWG, DXF, vector PDF) rather than solids.
  ...linkedDrawingRules,
];
