// SPDX-License-Identifier: Apache-2.0
import { distanceToOutline, pointInOutline } from "./geometry";
import { OutlineGrid } from "./outline-grid";
import { organizationOf, phaseCreatedOf, phaseStatusAt } from "./organization/model";
import { beamVerticalDepthMm } from "./elements/beam-depth";
import { beamPlanOutline, hasBeamEndCuts } from "./elements/beam-prism";
import { beamDimensions } from "./elements/read";
import { beamTopZ } from "./elements/member-section";
import { resolveGeometry } from "./parts";
import { mountedGeometry } from "./part-mount";
import { inspectPlanRings } from "./placement/plan-rings";
import { readSlabEdgeThickenings } from "./placement/slab-edge-thickening";
import { modelToShared, siteOf, SITE_ID, type SharedCoordinates } from "./site";
import { partBaseMm, slabTopElevationMm, storeyElevationMm } from "./spatial";
import { elementsOfKind, isLiveElement } from "./store";
import type { Beam, ModelState, PartInstance, Slab, Vec2 } from "./types";

/**
 * Where to drill for the hangers, trapezes and racks that carry runs: each
 * support's rods projected straight up to the underside of the slab or deck
 * above it, with what is near each hole. A read; it changes nothing.
 *
 * A support is a placed part that declares the run it carries
 * (`supportedRunId`, `set_run_support`), or any part named in `supportIds`.
 * Its rods are the vertical cylinders in its type's geometry no thicker than
 * `ROD_MAX_RADIUS_MM`; a type with none gives one point at its insertion.
 * The structure above is the lowest slab whose outline holds the point and
 * whose underside, counting any thickened edge over the point, is at or above
 * the support's insertion height; a beam (its square-ended footprint) under
 * that slab, between the support and the slab, takes the hole instead. A
 * slab or beam must stand in the support's installation phase. A
 * point with nothing above is listed in `unhosted`, never in `points`.
 * Layout data, not anchor design: capacity, embedment and tendons are not checked.
 */

/** Vertical cylinders up to this radius (a 1-1/2 in. rod) count as hanger rods. */
export const ROD_MAX_RADIUS_MM = 20;
/** Default distance from a slab edge, an opening or a beam face that flags a hole (6 in.). */
export const ANCHOR_EDGE_ZONE_MM = 150;

/** Why a hole needs a second look before drilling. */
export type AnchorFlag = "on_beam" | "near_beam" | "slab_edge" | "opening";

export interface AnchorPointOptions {
  /** Only these parts. Absent: every placed part that declares the run it carries. */
  readonly supportIds?: readonly string[];
  /** Only supports placed on these levels (level ids). */
  readonly levelIds?: readonly string[];
  /** A hole closer than this to a slab edge or an opening is flagged, mm. Default `ANCHOR_EDGE_ZONE_MM`. */
  readonly edgeZoneMm?: number;
  /** A hole closer than this to a beam face is flagged, mm. Default `ANCHOR_EDGE_ZONE_MM`. */
  readonly beamZoneMm?: number;
}

export interface AnchorPoint {
  /** `<support id>#<n>`, numbered from 1 in the support's own x then y order. */
  readonly id: string;
  /** The layout code for every point here. */
  readonly code: "anchor";
  readonly supportId: string;
  readonly mark: string;
  /** The run the support carries, when it declares one. */
  readonly runId: string | null;
  /** `rod`: a rod in the type's geometry; `insertion`: the type has no rods. */
  readonly source: "rod" | "insertion";
  /** The slab or deck above. */
  readonly hostSlabId: string;
  /** The beam the hole lands on, when one is in the way. */
  readonly beamId: string | null;
  /** The hole in model coordinates, mm: z is the drill elevation (slab underside or beam bottom). */
  readonly at: { readonly x: number; readonly y: number; readonly z: number };
  /** The same point in the site's shared coordinates, mm. */
  readonly site: SharedCoordinates;
  /** From the support's insertion up to the hole, mm. */
  readonly dropMm: number;
  /** Plan distance to the host slab's outer edge, mm. */
  readonly edgeDistanceMm: number;
  /** Plan distance to the nearest face of a beam under the host slab (0 on it); null with none. */
  readonly beamDistanceMm: number | null;
  /** Plan distance to the nearest opening in the host slab (0 inside one); null with none. */
  readonly openingDistanceMm: number | null;
  readonly flags: readonly AnchorFlag[];
}

export interface UnhostedAnchor {
  readonly id: string;
  readonly supportId: string;
  readonly mark: string;
  readonly runId: string | null;
  /** Plan position, model mm. */
  readonly at: Vec2;
  readonly reason: string;
}

export interface AnchorPointSet {
  readonly points: readonly AnchorPoint[];
  readonly unhosted: readonly UnhostedAnchor[];
  /** Parts asked for that give no points: not a part, not placed, or on another level. */
  readonly skipped: readonly { readonly supportId: string; readonly reason: string }[];
  /** True when the model has a site element; otherwise shared coordinates equal model coordinates. */
  readonly siteDefined: boolean;
  readonly edgeZoneMm: number;
  readonly beamZoneMm: number;
}

interface BeamLine {
  readonly beam: Beam;
  readonly a: Vec2;
  readonly b: Vec2;
  readonly halfWidth: number;
  readonly depth: number;
  readonly top: { readonly start: number; readonly end: number };
  readonly outline?: readonly Vec2[];
}

const round = (v: number) => Math.round(v);

function beamLines(model: ModelState): BeamLine[] {
  return elementsOfKind(model.elements, "beam").filter(isLiveElement).map((beam) => {
    const line = beam.placement?.kind === "line" ? beam.placement : null;
    const { widthMm, depthMm } = beamDimensions(model.elements, beam);
    const floor = storeyElevationMm(model, line?.levelId, beam.partition?.level);
    const outline = hasBeamEndCuts(beam) ? (beamPlanOutline(beam, model.elements) ?? undefined) : undefined;
    return { beam, a: line?.start ?? beam.start, b: line?.end ?? beam.end, halfWidth: widthMm / 2, depth: beamVerticalDepthMm(beam, depthMm), top: beamTopZ(beam, floor, depthMm), ...(outline ? { outline } : {}) };
  });
}

/**
 * Signed plan distance from the point to the beam's footprint
 * (`rectangularBeamPrism`, including plan-mitred ends): negative inside, by how far to the nearest face;
 * positive outside, the distance to the footprint.
 */
function beamFootprintDistance(line: BeamLine, p: Vec2): number {
  if (line.outline) {
    const d = distanceToOutline(p, line.outline);
    return pointInOutline(p, line.outline) ? -d : d;
  }
  const dx = line.b.x - line.a.x;
  const dy = line.b.y - line.a.y;
  const len = Math.hypot(dx, dy);
  if (len === 0) return Math.hypot(p.x - line.a.x, p.y - line.a.y) - line.halfWidth;
  const along = ((p.x - line.a.x) * dx + (p.y - line.a.y) * dy) / len;
  const across = Math.abs(((p.x - line.a.x) * dy - (p.y - line.a.y) * dx) / len);
  const outAlong = Math.max(-along, along - len);
  const outAcross = across - line.halfWidth;
  if (outAlong <= 0 && outAcross <= 0) return Math.max(outAlong, outAcross);
  return Math.hypot(Math.max(0, outAlong), Math.max(0, outAcross));
}

/**
 * How far below the slab's underside its turned-down or thickened edges reach
 * at the point, mm (0 away from them). Inside a band's bottom width the full
 * depth; across a tapered band's sloping side, in proportion.
 */
function edgeThickeningDepthAt(slab: Slab, p: Vec2): number {
  let deepest = 0;
  for (const r of readSlabEdgeThickenings(slab).resolved) {
    const t = r.thickening;
    const bottomWidth = t.profile === "tapered" && t.bottomWidthMm !== undefined ? t.bottomWidthMm : t.widthMm;
    for (const s of r.segments) {
      if (!pointInOutline(p, [s.outerA, s.outerB, s.innerTopB, s.innerTopA])) continue;
      const ex = s.outerB.x - s.outerA.x;
      const ey = s.outerB.y - s.outerA.y;
      const len = Math.hypot(ex, ey);
      if (len === 0) continue;
      const inward = Math.abs(((p.x - s.outerA.x) * ey - (p.y - s.outerA.y) * ex) / len);
      const depth = inward <= bottomWidth || t.widthMm <= bottomWidth
        ? t.depthMm
        : t.depthMm * Math.max(0, (t.widthMm - inward) / (t.widthMm - bottomWidth));
      deepest = Math.max(deepest, depth);
    }
  }
  return deepest;
}

/** A beam's top where it passes nearest the point. */
function beamTopAt(line: BeamLine, p: Vec2): number {
  const dx = line.b.x - line.a.x;
  const dy = line.b.y - line.a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(1, Math.max(0, ((p.x - line.a.x) * dx + (p.y - line.a.y) * dy) / len2));
  return line.top.start + (line.top.end - line.top.start) * t;
}

/** Rod positions in the part's own plan frame, before rotation. */
function rodOffsets(model: ModelState, part: PartInstance): { readonly offsets: readonly Vec2[]; readonly source: "rod" | "insertion" } {
  const type = model.elements[part.typeId];
  if (type?.kind !== "part_type") return { offsets: [{ x: 0, y: 0 }], source: "insertion" };
  const seen = new Map<string, Vec2>();
  for (const p of mountedGeometry(resolveGeometry(type.definition, part.values), part.mount)) {
    if (p.kind !== "cylinder" || p.axis !== "z" || !(p.radius > 0) || p.radius > ROD_MAX_RADIUS_MM) continue;
    const at = { x: round(p.center[0]), y: round(p.center[1]) };
    seen.set(`${at.x},${at.y}`, at);
  }
  const offsets = [...seen.values()].sort((a, b) => a.x - b.x || a.y - b.y);
  return offsets.length ? { offsets, source: "rod" } : { offsets: [{ x: 0, y: 0 }], source: "insertion" };
}

function toWorld(part: PartInstance, local: Vec2): Vec2 {
  const a = (part.rotationDeg * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return { x: part.position.x + local.x * c - local.y * s, y: part.position.y + local.x * s + local.y * c };
}

/** Every support's anchor points on the structure above it. */
export function supportAnchorPoints(model: ModelState, options: AnchorPointOptions = {}): AnchorPointSet {
  const edgeZoneMm = options.edgeZoneMm ?? ANCHOR_EDGE_ZONE_MM;
  const beamZoneMm = options.beamZoneMm ?? ANCHOR_EDGE_ZONE_MM;
  const levels = options.levelIds ? new Set(options.levelIds) : null;
  const skipped: { supportId: string; reason: string }[] = [];
  const supports: PartInstance[] = [];
  if (options.supportIds) {
    for (const id of new Set(options.supportIds)) {
      const el = model.elements[id];
      if (!isLiveElement(el)) skipped.push({ supportId: id, reason: `${id} is not in the model.` });
      else if (el.kind !== "part") skipped.push({ supportId: id, reason: `${id} is a ${el.kind}, not a placed part.` });
      else supports.push(el);
    }
  } else {
    for (const part of elementsOfKind(model.elements, "part")) {
      if (isLiveElement(part) && part.supportedRunId !== undefined) supports.push(part);
    }
    supports.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  const org = organizationOf(model);
  const slabs = new OutlineGrid<Slab>(5000, (outline, at) => pointInOutline(at, outline));
  const openings = new Map<Slab, readonly (readonly Vec2[])[]>();
  for (const slab of elementsOfKind(model.elements, "slab")) {
    if (!isLiveElement(slab)) continue;
    const rings = inspectPlanRings(slab);
    if (!rings) continue;
    // An unreadable opening still blocks a more distant slab. Keep the nearest body in the index.
    const body = rings.outline === slab.outline ? slab : { ...slab, outline: rings.outline };
    slabs.add(body);
    if (!rings.problem) openings.set(body, rings.holes);
  }
  const beams = beamLines(model);
  const site = siteOf(model);
  const points: AnchorPoint[] = [];
  const unhosted: UnhostedAnchor[] = [];
  for (const part of supports) {
    if (part.planned !== undefined) {
      skipped.push({ supportId: part.id, reason: `${part.mark || part.id} is not placed yet.` });
      continue;
    }
    if (levels && !levels.has(part.levelId)) {
      if (options.supportIds) skipped.push({ supportId: part.id, reason: `${part.mark || part.id} is on another level.` });
      continue;
    }
    const installed = org.phaseIndex.get(phaseCreatedOf(org, part)) ?? 0;
    const stands = (element: Beam | Slab) => {
      const status = phaseStatusAt(org, element, installed);
      return status === "new" || status === "existing" || status === "temporary";
    };
    const base = partBaseMm(model, part);
    const runId = part.supportedRunId ?? null;
    const { offsets, source } = rodOffsets(model, part);
    offsets.forEach((local, i) => {
      const id = `${part.id}#${i + 1}`;
      const p = toWorld(part, local);
      let host: { slab: Slab; top: number; under: number } | null = null;
      for (const slab of slabs.inOrderAt(p)) {
        if (!stands(slab)) continue;
        const top = slabTopElevationMm(model, slab, p);
        // The local underside: a turned-down or thickened edge over the point is concrete to drill too.
        const under = top - slab.thickness - edgeThickeningDepthAt(slab, p);
        if (under < base - 1) continue;
        if (!host || under < host.under) host = { slab, top, under };
      }
      if (!host) {
        unhosted.push({ id, supportId: part.id, mark: part.mark, runId, at: { x: round(p.x), y: round(p.y) }, reason: "No slab or deck above this point." });
        return;
      }
      const holes = openings.get(host.slab);
      if (!holes) {
        unhosted.push({ id, supportId: part.id, mark: part.mark, runId, at: { x: round(p.x), y: round(p.y) }, reason: `The openings in ${host.slab.id} cannot be checked.` });
        return;
      }
      const flags: AnchorFlag[] = [];
      let z = host.under;
      let beamId: string | null = null;
      let beamDistanceMm: number | null = null;
      for (const line of beams) {
        if (!stands(line.beam)) continue;
        const beamTop = beamTopAt(line, p);
        if (beamTop > host.top + 1 || beamTop < base) continue;
        const d = beamFootprintDistance(line, p);
        const bottom = beamTop - line.depth;
        if (d <= 0 && bottom < host.under - 1 && bottom >= base - 1) {
          if (beamId === null || bottom < z) {
            z = bottom;
            beamId = line.beam.id;
          }
        }
        if (beamTop >= host.under - 1) beamDistanceMm = Math.min(beamDistanceMm ?? Infinity, Math.max(0, d));
      }
      if (beamId !== null) {
        flags.push("on_beam");
        beamDistanceMm = 0;
      } else if (beamDistanceMm !== null && beamDistanceMm < beamZoneMm) flags.push("near_beam");
      const edgeDistanceMm = distanceToOutline(p, host.slab.outline);
      if (edgeDistanceMm < edgeZoneMm) flags.push("slab_edge");
      let openingDistanceMm: number | null = null;
      for (const hole of holes) {
        const distance = pointInOutline(p, hole) ? 0 : distanceToOutline(p, hole);
        openingDistanceMm = Math.min(openingDistanceMm ?? Infinity, distance);
        if (openingDistanceMm === 0) break;
      }
      // A zero warning zone still flags a point in the opening itself.
      if (openingDistanceMm !== null && (openingDistanceMm === 0 || openingDistanceMm < edgeZoneMm)) flags.push("opening");
      const at = { x: round(p.x), y: round(p.y), z: round(z) };
      const shared = modelToShared(site, at);
      points.push({
        id, code: "anchor", supportId: part.id, mark: part.mark, runId, source,
        hostSlabId: host.slab.id, beamId, at,
        site: { eastWest: round(shared.eastWest), northSouth: round(shared.northSouth), elevation: round(shared.elevation) },
        dropMm: round(z - base),
        edgeDistanceMm: round(edgeDistanceMm),
        beamDistanceMm: beamDistanceMm === null ? null : round(beamDistanceMm),
        openingDistanceMm: openingDistanceMm === null ? null : round(openingDistanceMm),
        flags,
      });
    });
  }
  return { points, unhosted, skipped, siteDefined: model.elements[SITE_ID]?.kind === "site", edgeZoneMm, beamZoneMm };
}
