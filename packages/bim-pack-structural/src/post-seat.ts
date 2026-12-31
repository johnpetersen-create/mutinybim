import { activeClassRegistry, beamSizeComponents, classSolidsOf, clipPolygonToConvex, columnSectionPieces, convexHullCcw, elementsOfKind, hasBeamEndCuts, isAnalyticalStandIn, memberSectionOutline, signedPolygonArea, type ClassSolidPart } from "@permitzip/bim-kernel";
import type { BimElement, ModelState, Vec2 } from "@permitzip/bim-kernel/types";
import { activePackSet, elementShape, frameStations, loftConvex, memberFrame, type Convex, type MemberFrame } from "@permitzip/bim-pack/runtime";
import { to } from "@permitzip/bim-units";
import { STEEL_COLUMN_BODY } from "./bodies";
import { memberSectionOf, sectionNameOf, steelSectionOf, type FrameBeam, type FrameSupportColumn } from "./frame";
import { rectangularTube } from "./hss-designation";
import { isPrecastSection } from "./sections";
import { isSteelJoist } from "./steel-joist";
import { sameStructureAs, type StructureModel } from "./support-chain";

/** Overlap below this is contact, not engagement (numerical noise on touching faces). */
const EPS_MM = 0.05;
const MM_PER_IN = 25.4;

/** Default vertical tolerances for a post seated on a beam top (`struct.bearing_length` 1 in. seat gap, 1/2 in. clash tolerance). */
export const DEFAULT_POST_SEAT_GAP_MM = 1 * MM_PER_IN;
export const DEFAULT_POST_CLASH_TOL_MM = 0.5 * MM_PER_IN;

/** Plan slack for a beam seat or post centre, matching the gravity load path's 50 mm bearing slack. */
const POST_BEARING_SLACK_MM = 50;

export interface PostSeatTolerances {
  readonly seatGapMm: number;
  readonly tolMm: number;
}

export const DEFAULT_POST_SEAT_TOLERANCES: PostSeatTolerances = {
  seatGapMm: DEFAULT_POST_SEAT_GAP_MM,
  tolMm: DEFAULT_POST_CLASH_TOL_MM,
};

/**
 * Whether `beam` is an analytical structural beam eligible to carry a post in `model`:
 * excludes open-web steel joist envelopes, linked analytical stand-ins, demolished non-coexisting phases,
 * and members across another `struct.separation_group`. Shared by `beamsUnderPost` and `beamsUnderFrameColumn`.
 */
export function isEligiblePostCarrierBeam(
  model: StructureModel,
  postId: string,
  beam: BimElement | undefined,
): beam is Extract<BimElement, { kind: "beam" }> {
  return beam?.kind === "beam"
    && !isSteelJoist(beam.classId)
    && !isAnalyticalStandIn(beam)
    && sameStructureAs(model, postId, beam.id);
}

/**
 * Conservative cross-section radial reach (mm) around a beam's placement line under any lateral/vertical anchor or
 * roll angle, including custom `sectionOutline` coordinates that may be displaced far off the placement axis.
 */
export function beamCrossSectionReachMm(
  elements: ModelState["elements"] | undefined,
  beam: { readonly id: string; readonly widthMm?: number | null; readonly depthMm?: number | null; readonly verticalDepthMm?: number | null },
): number {
  const el = elements?.[beam.id];
  const raw = el?.kind === "beam" && elements ? beamSizeComponents(elements, el) : null;
  const sec = el?.kind === "beam" && elements && !memberSectionOutline(el) ? memberSectionOf(elements, el) : null;
  const secW = sec ? to(isPrecastSection(sec) ? sec.width : sec.flangeWidth, "mm") : 0;
  const secD = sec ? to(sec.depth, "mm") : 0;
  const w = Math.max(
    typeof beam.widthMm === "number" && Number.isFinite(beam.widthMm) ? Math.abs(beam.widthMm) : 0,
    typeof raw?.widthMm === "number" && Number.isFinite(raw.widthMm) ? Math.abs(raw.widthMm) : 0,
    secW,
  );
  const d = Math.max(
    typeof beam.verticalDepthMm === "number" && Number.isFinite(beam.verticalDepthMm)
      ? Math.abs(beam.verticalDepthMm)
      : typeof beam.depthMm === "number" && Number.isFinite(beam.depthMm) ? Math.abs(beam.depthMm) : 0,
    typeof raw?.depthMm === "number" && Number.isFinite(raw.depthMm) ? Math.abs(raw.depthMm) : 0,
    secD,
  );
  const mitreShift = el?.kind === "beam" && hasBeamEndCuts(el) ? (w / 2) * Math.sqrt(3) : 0;
  let reach = Math.hypot(w + mitreShift, d);
  const outline = el?.kind === "beam" ? memberSectionOutline(el) : null;
  if (outline) {
    for (const pt of outline) {
      const r = Math.hypot(Math.abs(pt.x) + w, Math.abs(pt.y) + d);
      if (r > reach) reach = r;
    }
  }
  return reach;
}

/**
 * Whether `beam` states real cross-section dimensions (an outline, a resolved steel/precast beam section on the beam or
 * its type, or explicit positive width and depth) rather than falling back to the kernel's 200 × 400 mm visual placeholder.
 */
export function hasResolvedBeamDimensions(
  elements: ModelState["elements"],
  beam: Extract<BimElement, { kind: "beam" }>,
): boolean {
  if (memberSectionOutline(beam)) return true;
  const sec = memberSectionOf(elements, beam);
  if (sec !== null && (!isPrecastSection(sec) || sec.member === "beam")) return true;
  if (beam.classId === "struct.beam_steel" || beam.classId === "struct.beam_precast") return false;
  const { widthMm, depthMm } = beamSizeComponents(elements, beam);
  return typeof widthMm === "number" && widthMm > 0 && typeof depthMm === "number" && depthMm > 0;
}

function pointToSegmentDistMm(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-12) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

function pointToConvexPolygonDistMm(p: Vec2, poly: readonly Vec2[]): number {
  let inside = true;
  let minEdgeDist = Infinity;
  for (const [i, a] of poly.entries()) {
    const b = poly[(i + 1) % poly.length];
    if (!b) return Infinity;
    if ((b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x) < 0) inside = false;
    const d = pointToSegmentDistMm(p, a, b);
    if (d < minEdgeDist) minEdgeDist = d;
  }
  return inside ? 0 : minEdgeDist;
}

/**
 * Only the beam's top face can carry a post standing on it. Keep each solid separate:
 * an inverted tee's ledges are wider than its web but far below the web top.
 * On a slope the gap varies linearly, so its extrema occur at corners of the
 * actual contact patch, never on an extension past a plumb beam end.
 */
export function clipPolygonByMaxLinear(poly: readonly Vec2[], valueAt: (p: Vec2) => number, maxVal: number): readonly Vec2[] {
  if (poly.length < 3) return [];
  const out: Vec2[] = [];
  let prev = poly[poly.length - 1];
  if (!prev) return [];
  let prevVal = valueAt(prev);
  let prevIn = prevVal <= maxVal;
  for (const curr of poly) {
    const currVal = valueAt(curr);
    const currIn = currVal <= maxVal;
    if (currIn !== prevIn) {
      const denom = currVal - prevVal;
      const t = Math.abs(denom) <= 1e-12 ? 0.5 : (maxVal - prevVal) / denom;
      out.push({ x: prev.x + (curr.x - prev.x) * t, y: prev.y + (curr.y - prev.y) * t });
    }
    if (currIn) out.push(curr);
    prev = curr;
    prevVal = currVal;
    prevIn = currIn;
  }
  return out;
}

function contactPatchesOnBeamTop(
  post: readonly Convex[],
  z: number,
  beam: readonly Convex[],
  f: MemberFrame,
  at: Vec2,
  slack: number,
  settings: PostSeatTolerances,
): readonly (readonly Vec2[])[] {
  const axisZ = (f.stationAxes ?? f.axes)[2].z;
  if (Math.abs(axisZ) <= 1e-9) return [];
  const top = f.ranges[2][1];
  const gapAt = ({ x, y }: Vec2) => (frameStations(f, { x, y, z })[2] - top) / axisZ;
  const patches: (readonly Vec2[])[] = [];
  for (const piece of beam) {
    const points = piece.points.filter((q) => top - frameStations(f, q)[2] <= EPS_MM);
    if (points.length < 3) continue;
    const face = convexHullCcw(points);
    if (face.length < 3) continue;
    let insideSlack = true;
    for (const [i, a] of face.entries()) {
      const b = face[(i + 1) % face.length];
      if (!b) {
        insideSlack = false;
        break;
      }
      const dx = b.x - a.x, dy = b.y - a.y;
      if (dx * (at.y - a.y) - dy * (at.x - a.x) < -slack * Math.hypot(dx, dy)) {
        insideSlack = false;
        break;
      }
    }
    if (!insideSlack) continue;
    // Cap acute-corner half-plane spikes at `slack * SQRT2` so mitred corners match the broad-phase reach in both lint and gravity.
    if (pointToConvexPolygonDistMm(at, face) > slack * Math.SQRT2 + EPS_MM) continue;
    for (const part of post) {
      const patch = clipPolygonToConvex(convexHullCcw(part.points), face);
      if (patch.length < 3 || signedPolygonArea(patch) <= EPS_MM * EPS_MM) continue;
      const underSeatGap = clipPolygonByMaxLinear(patch, gapAt, settings.seatGapMm + EPS_MM);
      const verticalPatch = clipPolygonByMaxLinear(underSeatGap, (q) => -gapAt(q), settings.tolMm + EPS_MM);
      if (verticalPatch.length >= 3 && signedPolygonArea(verticalPatch) > EPS_MM * EPS_MM) {
        patches.push(verticalPatch);
      }
    }
  }
  return patches;
}

export function meetsBeamTop(
  post: readonly Convex[],
  z: number,
  beam: readonly Convex[],
  f: MemberFrame,
  at: Vec2,
  slack: number,
  settings: PostSeatTolerances,
): boolean {
  return contactPatchesOnBeamTop(post, z, beam, f, at, slack, settings).length > 0;
}

/**
 * Whether a post's contact patch with `beam` touches the simple-beam supported span `[0, L]` (with the post's
 * centreline station within `[-POST_BEARING_SLACK_MM, L + POST_BEARING_SLACK_MM]`). False when the post sits on a
 * projecting mitre overhang beyond the supported centreline span, where clamping to `0` or `L` would omit cantilever moment.
 */
export function seatTouchesSimpleSpan(
  post: readonly Convex[],
  z: number,
  beam: readonly Convex[],
  f: MemberFrame,
  beamStart: Vec2,
  beamEnd: Vec2,
  at: Vec2,
  slack: number,
  settings: PostSeatTolerances,
): boolean {
  const patches = contactPatchesOnBeamTop(post, z, beam, f, at, slack, settings);
  if (patches.length === 0) return false;
  const dx = beamEnd.x - beamStart.x;
  const dy = beamEnd.y - beamStart.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 0)) return false;
  const ux = dx / len;
  const uy = dy / len;
  const stationOf = (p: Vec2) => (p.x - beamStart.x) * ux + (p.y - beamStart.y) * uy;
  const centreStation = stationOf(at);
  if (centreStation < -POST_BEARING_SLACK_MM - EPS_MM || centreStation > len + POST_BEARING_SLACK_MM + EPS_MM) return false;
  return patches.some((patch) => {
    let minS = Infinity;
    let maxS = -Infinity;
    for (const q of patch) {
      const s = stationOf(q);
      if (s < minS) minS = s;
      if (s > maxS) maxS = s;
    }
    return minS <= len + EPS_MM && maxS >= -EPS_MM;
  });
}

export interface BeamTopShape {
  readonly pieces: readonly Convex[];
  readonly frame: MemberFrame;
  readonly layer: string | null;
  readonly minZ: number;
  readonly maxZ: number;
}

/**
 * Resolves the physical 3D top-seat pieces and member frame for `el`, mapping plain `struct.beam` / uncladded beams
 * that explicitly name a catalogue `struct.section` onto their true steel/precast section geometry locally for post-seat
 * checks without altering global `CLASS_SOLIDS_POINT` registrations on `struct.beam`.
 */
export function beamSeatShapeOf(
  elements: ModelState["elements"],
  el: Extract<BimElement, { kind: "beam" }>,
  levelByName: (name: string) => number | null = () => null,
): BeamTopShape | null {
  if (isAnalyticalStandIn(el)) return null;
  const rawSec = (!el.classId || el.classId === "struct.beam") && !memberSectionOutline(el) && !hasBeamEndCuts(el)
    ? memberSectionOf(elements, el)
    : null;
  const plainNamedSec = rawSec && (!isPrecastSection(rawSec) || rawSec.member === "beam") ? rawSec : null;
  const effectiveEl = plainNamedSec
    ? { ...el, classId: isPrecastSection(plainNamedSec) ? "struct.beam_precast" : "struct.beam_steel" }
    : el;
  const shape = elementShape(elements, effectiveEl, levelByName);
  if (!shape) return null;
  const pieces = shape.pieces();
  if (pieces.length === 0) return null;
  const p = el.placement?.kind === "line" ? el.placement : null;
  const rise = p ? p.endOffsetMm - p.startOffsetMm : 0;
  const frame = memberFrame(pieces, { x: el.end.x - el.start.x, y: el.end.y - el.start.y, z: rise }, undefined, (p?.rollDeg ?? 0) % 360 !== 0 ? "rolled" : "plumb");
  if (!frame) return null;
  return {
    pieces,
    frame,
    layer: shape.layer ?? null,
    minZ: shape.box.min.z,
    maxZ: shape.box.max.z,
  };
}

interface PostBodyCache {
  readonly levelByName: (name: string) => number | null;
  readonly beams: Map<string, BeamTopShape | null>;
  readonly posts: Map<string, { readonly pieces: readonly Convex[]; readonly layer: string | null } | null>;
}

const bodyCaches = new WeakMap<ModelState["elements"], WeakMap<object, PostBodyCache>>();

function cacheFor(elements: ModelState["elements"], packSet: object = activePackSet()): PostBodyCache {
  let bySet = bodyCaches.get(elements);
  if (!bySet) {
    bySet = new WeakMap();
    bodyCaches.set(elements, bySet);
  }
  let cached = bySet.get(packSet);
  if (cached) return cached;
  const byName = new Map<string, number>();
  for (const el of elementsOfKind(elements, "level")) {
    if (!byName.has(el.name)) byName.set(el.name, el.elevationMm);
  }
  cached = {
    levelByName: (name: string) => byName.get(name) ?? null,
    beams: new Map(),
    posts: new Map(),
  };
  bySet.set(packSet, cached);
  return cached;
}

function beamShapeOf(elements: ModelState["elements"], cache: PostBodyCache, id: string): BeamTopShape | null {
  const known = cache.beams.get(id);
  if (known !== undefined) return known;
  const el = elements[id];
  const built = el?.kind === "beam" ? beamSeatShapeOf(elements, el, cache.levelByName) : null;
  cache.beams.set(id, built);
  return built;
}

function resolvedColumnClassParts(
  elements: ModelState["elements"],
  el: Extract<BimElement, { kind: "column" }>,
): readonly ClassSolidPart[] | null {
  const fromRegistry = classSolidsOf(el, { elements, floorMm: 0 }, activeClassRegistry(), "check");
  if (fromRegistry) return fromRegistry;
  if ((!el.classId || el.classId === "struct.column") && (rectangularTube(sectionNameOf(elements, el)) || steelSectionOf(elements, el))) {
    return STEEL_COLUMN_BODY.solids(el, { elements, floorMm: 0 });
  }
  return null;
}

/**
 * Actual 2D convex plan polygons (CCW) of a column's cross section in world mm:
 * custom `sectionOutline` pieces, resolved wide-flange/HSS class solids, or its rotated `sizeMm` rectangle.
 */
export function columnPlanPolygonsOf(
  elements: ModelState["elements"] | undefined,
  col: Pick<FrameSupportColumn, "id" | "position" | "sizeMm" | "rotationDeg">,
): readonly (readonly Vec2[])[] {
  const el = elements?.[col.id];
  if (el?.kind === "column" && elements) {
    if (memberSectionOutline(el)) {
      const pieces = columnSectionPieces(el, 0, 1);
      if (pieces && pieces.length > 0) {
        const polys = pieces.map((p) => convexHullCcw(p.r0)).filter((r) => r.length >= 3);
        if (polys.length > 0) return polys;
      }
    } else {
      const classParts = resolvedColumnClassParts(elements, el);
      if (classParts && classParts.length > 0 && classParts.every((p) => p.resolvedSection)) {
        const polys: (readonly Vec2[])[] = [];
        for (const part of classParts) {
          const s = part.shape;
          if (s.form === "prism" && s.outline.length >= 3) polys.push(convexHullCcw(s.outline));
          else if (s.form === "prisms") {
            for (const b of s.blocks) {
              if (b.outline.length >= 3) polys.push(convexHullCcw(b.outline));
            }
          }
        }
        if (polys.length > 0) return polys;
      }
    }
  }
  const hx = col.sizeMm.x / 2;
  const hy = col.sizeMm.y / 2;
  if (!(hx > 0) || !(hy > 0)) return [];
  const rad = (col.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const rot = (dx: number, dy: number): Vec2 => ({ x: col.position.x + dx * cos - dy * sin, y: col.position.y + dx * sin + dy * cos });
  return [convexHullCcw([rot(-hx, -hy), rot(hx, -hy), rot(hx, hy), rot(-hx, hy)])];
}

/**
 * Contact pieces for a post base: resolves registered class solids (such as a wide-flange steel column's
 * flanges and web or an HSS tube's walls) when the column carries no custom `sectionOutline`, so empty
 * space between flanges never counts as a bearing contact patch.
 */
export function postContactPiecesOf(
  elements: ModelState["elements"],
  el: Extract<BimElement, { kind: "column" }>,
  fallbackPieces: readonly Convex[],
): readonly Convex[] {
  if (memberSectionOutline(el)) return fallbackPieces;
  const classParts = resolvedColumnClassParts(elements, el);
  if (classParts?.length === 0) return [];
  if (!classParts || !classParts.every((p) => p.resolvedSection)) return fallbackPieces;
  const out: Convex[] = [];
  for (const part of classParts) {
    const s = part.shape;
    if (s.form === "prism" && s.outline.length >= 3) {
      out.push(loftConvex(s.outline.map((q) => ({ ...q, z: s.z0 })), s.outline.map((q) => ({ ...q, z: s.z1 }))));
    } else if (s.form === "prisms") {
      for (const b of s.blocks) {
        if (b.outline.length >= 3) {
          out.push(loftConvex(b.outline.map((q) => ({ ...q, z: b.z0 })), b.outline.map((q) => ({ ...q, z: b.z1 }))));
        }
      }
    }
  }
  return out.length > 0 ? out : fallbackPieces;
}

function postShapeOf(elements: ModelState["elements"], cache: PostBodyCache, el: Extract<BimElement, { kind: "column" }>): { readonly pieces: readonly Convex[]; readonly layer: string | null } | null {
  const known = cache.posts.get(el.id);
  if (known !== undefined) return known;
  if (isAnalyticalStandIn(el)) {
    cache.posts.set(el.id, null);
    return null;
  }
  const shape = elementShape(elements, el, cache.levelByName);
  const rawPieces = shape?.pieces() ?? [];
  const pieces = rawPieces.length > 0 ? postContactPiecesOf(elements, el, rawPieces) : [];
  const built = shape && pieces.length > 0 ? { pieces, layer: shape.layer ?? null } : null;
  cache.posts.set(el.id, built);
  return built;
}

export interface PostBeamMatches {
  /** Eligible beams with resolved cross-section dimensions whose supported simple span carries `post`. */
  readonly matched: readonly FrameBeam[];
  /** Beams with no resolved cross-section dimensions whose placeholder envelope would otherwise touch `post`. */
  readonly unmeasured: readonly FrameBeam[];
  /** Measured beams whose projecting mitre overhang physically carries `post` beyond the simple-beam supported span. */
  readonly overhanging: readonly FrameBeam[];
}

/**
 * The candidate frame beams that `post` physically stands on, sorted by beam id.
 * Uses the exact same 2D top-face contact patch and vertical seat/clash tolerances
 * as `beamsUnderPost` in `member-checks.ts`, requires resolved beam dimensions
 * (never crediting the 200 × 400 mm visual placeholder), and accounts for full
 * rolled cross-section reach before building solids.
 */
export function beamsUnderFrameColumn(
  model: StructureModel,
  post: FrameSupportColumn,
  nearbyBeams: readonly FrameBeam[],
  settings: PostSeatTolerances = DEFAULT_POST_SEAT_TOLERANCES,
  packSet: object = activePackSet(),
): PostBeamMatches {
  if (nearbyBeams.length === 0) return { matched: [], unmeasured: [], overhanging: [] };
  const el = model.elements[post.id];
  if (el?.kind !== "column") return { matched: [], unmeasured: [], overhanging: [] };
  const slack = Math.min(POST_BEARING_SLACK_MM, el.size.x / 2, el.size.y / 2);
  const z = post.baseZMm;
  // Rotation-safe vertical pre-filter for uncut beams; mitred beams project beyond their centreline endpoints on a slope and use `bShape.minZ..maxZ` below.
  const plausible = nearbyBeams.filter((b) => {
    const beamEl = model.elements[b.id];
    if (!isEligiblePostCarrierBeam(model, post.id, beamEl)) return false;
    if (!hasBeamEndCuts(beamEl)) {
      const reachZ = beamCrossSectionReachMm(model.elements, b);
      if (reachZ > 0) {
        const hi = Math.max(b.startZMm, b.endZMm) + reachZ;
        const lo = Math.min(b.startZMm, b.endZMm) - reachZ;
        if (z > hi + settings.seatGapMm + EPS_MM || z < lo - settings.tolMm - EPS_MM) return false;
      }
    }
    return true;
  });
  if (plausible.length === 0) return { matched: [], unmeasured: [], overhanging: [] };
  const cache = cacheFor(model.elements, packSet);
  const postShape = postShapeOf(model.elements, cache, el);
  if (!postShape) return { matched: [], unmeasured: [], overhanging: [] };
  const matched: FrameBeam[] = [];
  const unmeasured: FrameBeam[] = [];
  const overhanging: FrameBeam[] = [];
  for (const beam of plausible) {
    const beamEl = model.elements[beam.id];
    if (beamEl?.kind !== "beam") continue;
    const bShape = beamShapeOf(model.elements, cache, beam.id);
    if (!bShape) continue;
    if (postShape.layer !== null && bShape.layer !== null && postShape.layer !== bShape.layer) continue;
    if (z > bShape.maxZ + settings.seatGapMm + EPS_MM || z < bShape.minZ - settings.tolMm - EPS_MM) continue;
    if (meetsBeamTop(postShape.pieces, z, bShape.pieces, bShape.frame, post.position, slack, settings)) {
      if (!hasResolvedBeamDimensions(model.elements, beamEl)) {
        unmeasured.push(beam);
      } else if (seatTouchesSimpleSpan(postShape.pieces, z, bShape.pieces, bShape.frame, beam.start, beam.end, post.position, slack, settings)) {
        matched.push(beam);
      } else {
        overhanging.push(beam);
      }
    }
  }
  const byId = (a: FrameBeam, b: FrameBeam) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  matched.sort(byId);
  unmeasured.sort(byId);
  overhanging.sort(byId);
  return { matched, unmeasured, overhanging };
}
