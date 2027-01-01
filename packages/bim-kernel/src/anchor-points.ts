// SPDX-License-Identifier: Apache-2.0
import { lengthText, unitSystemOf } from "./display-units";
import { distanceToOutline, pointInOutline } from "./geometry";
import { OutlineGrid } from "./outline-grid";
import { organizationOf, phaseCreatedOf, phaseStatusAt } from "./organization/model";
import { beamVerticalDepthMm } from "./elements/beam-depth";
import { beamPlanOutline, hasBeamEndCuts } from "./elements/beam-prism";
import { beamDimensions } from "./elements/read";
import { beamTopZ } from "./elements/member-section";
import { paramValue, resolveGeometry } from "./parts";
import { mountedGeometry } from "./part-mount";
import { inspectPlanRings } from "./placement/plan-rings";
import { readSlabEdgeThickenings } from "./placement/slab-edge-thickening";
import { modelToShared, siteOf, SITE_ID, type SharedCoordinates } from "./site";
import { partBaseMm, slabTopElevationMm, storeyElevationMm } from "./spatial";
import { elementsOfKind, isLiveElement } from "./store";
import type { Beam, ModelState, ParamValue, PartInstance, Slab, Vec2 } from "./types";

/**
 * Where to drill for the hangers, trapezes and racks that carry runs: each
 * support's rods projected straight up to the underside of the slab or deck
 * above it, with what is near each hole, any anchor type and embedment depth
 * recorded on the support or its type, and the support spacing along each
 * carried straight run. A read; it changes nothing.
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
 *
 * Optional anchor metadata (`anchor_type`, `anchor_embedment`) is read from
 * the support's values or type values and stays omitted when unstated. When a
 * stated embedment reaches or exceeds the host slab's modeled thickness (or
 * leaves less than a caller-supplied `minSlabCoverMm`), `"over_embedment"` is
 * flagged as a geometric slab-thickness check only. Layout and geometric
 * checks only, not anchor capacity design; post-tensioned tendons and code
 * spacing tables are not checked or defaulted.
 */

/** Vertical cylinders up to this radius (a 1-1/2 in. rod) count as hanger rods. */
export const ROD_MAX_RADIUS_MM = 20;
/** Default distance from a slab edge, an opening or a beam face that flags a hole (6 in.). */
export const ANCHOR_EDGE_ZONE_MM = 150;
/** Canonical support / support-type parameter name for anchor type (omitted when unstated). */
export const ANCHOR_TYPE_PARAM = "anchor_type";
/** Canonical support / support-type parameter name for anchor embedment depth, mm (omitted when unstated). */
export const ANCHOR_EMBEDMENT_PARAM = "anchor_embedment";

const ANCHOR_TYPE_KEYS = [ANCHOR_TYPE_PARAM, "anchorType"] as const;
const ANCHOR_EMBEDMENT_KEYS = [ANCHOR_EMBEDMENT_PARAM, "anchor_embedment_mm", "embedment_mm", "embedment"] as const;
const SPACING_TOL_MM = 0.5;
/** How many unchecked runs `runsNotChecked` names; the count covers them all. */
const RUNS_NOT_CHECKED_NAMED = 10;

/** Why a hole needs a second look before drilling. */
export type AnchorFlag = "on_beam" | "near_beam" | "slab_edge" | "opening" | "over_embedment";

export interface AnchorPointOptions {
  /** Only these parts. Absent: every placed part that declares the run it carries. */
  readonly supportIds?: readonly string[];
  /** Only supports placed on these levels (level ids). */
  readonly levelIds?: readonly string[];
  /** A hole closer than this to a slab edge or an opening is flagged, mm. Default `ANCHOR_EDGE_ZONE_MM`. */
  readonly edgeZoneMm?: number;
  /** A hole closer than this to a beam face is flagged, mm. Default `ANCHOR_EDGE_ZONE_MM`. */
  readonly beamZoneMm?: number;
  /**
   * Minimum modeled slab thickness to leave above a stated embedment, mm (geometric slab-thickness check only,
   * not anchor capacity design). Default `0` (flags when stated embedment reaches or exceeds the modeled thickness).
   */
  readonly minSlabCoverMm?: number;
  /**
   * Optional caller-supplied maximum spacing between consecutive supports along a run, mm.
   * Absent: spacing is measured without flagging against a limit (never defaulted).
   */
  readonly maxSpacingMm?: number;
  /**
   * Optional per-run-segment maximum spacing overrides (segment id -> mm), taking precedence over `maxSpacingMm`.
   */
  readonly maxSpacingByRunMm?: Readonly<Record<string, number>>;
  /**
   * Optional caller-supplied maximum distance from a segment end to its nearest support, mm.
   * Absent: uses the segment's effective `maxSpacingMm` when one is supplied.
   */
  readonly maxEndDistanceMm?: number;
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
  /** Modeled thickness of the host slab at this hole (including any thickened edge), mm. */
  readonly hostSlabThicknessMm: number;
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
  /** Optional anchor type read from the support or its type (`anchor_type`), omitted when unstated. */
  readonly anchorType?: string;
  /** Optional stated embedment depth read from the support or its type (`anchor_embedment`), mm, omitted when unstated. */
  readonly embedmentMm?: number;
  /** Present when `"over_embedment"` is flagged: geometric slab-thickness check warning, not anchor capacity design. */
  readonly embedmentWarning?: string;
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

export interface RunSupportStation {
  readonly supportId: string;
  readonly mark: string;
  /** Projected distance along the segment from its start, mm. */
  readonly stationMm: number;
}

export interface RunSupportGap {
  readonly fromSupportId: string;
  readonly toSupportId: string;
  readonly fromStationMm: number;
  readonly toStationMm: number;
  /** Distance along the segment between consecutive supports, mm. */
  readonly distanceMm: number;
}

export type RunSpacingFindingKind = "between_supports" | "from_start" | "from_end" | "no_supports";

export interface RunSpacingFinding {
  readonly kind: RunSpacingFindingKind;
  readonly supportIds: readonly string[];
  readonly distanceMm: number;
  readonly limitMm: number;
  readonly message: string;
}

export interface RunSupportSpacing {
  readonly segmentId: string;
  readonly segmentLengthMm: number;
  /** All placed supports on this named run were outside the filter. Its spacing could not be checked. */
  readonly supportsFilteredOut?: true;
  readonly supportCount: number;
  /** Supports projected along the segment, ordered from start to end. */
  readonly supports: readonly RunSupportStation[];
  /** Consecutive gaps between supports along the segment. */
  readonly gaps: readonly RunSupportGap[];
  /** Largest consecutive gap between supports, mm; null with fewer than two supports. */
  readonly maxGapMm: number | null;
  /** Distances from segment start to first support and last support to segment end, mm; null with zero supports. */
  readonly endGaps: { readonly startMm: number; readonly endMm: number } | null;
  /** Effective caller-supplied max spacing applied to this segment, mm; omitted when none supplied. */
  readonly maxSpacingMm?: number;
  /** Effective caller-supplied max end distance applied to this segment, mm; omitted when none supplied. */
  readonly maxEndDistanceMm?: number;
  /** Consecutive gaps or end distances exceeding caller-supplied limits. */
  readonly overMaxSpacing: readonly RunSpacingFinding[];
}

/** Straight runs a spacing or end-distance limit couldn't be tested on, because no placed part declares that it carries them. */
export interface RunsNotChecked {
  readonly count: number;
  /** Up to ten of their segment ids, longest run first. */
  readonly runIds: readonly string[];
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
  readonly minSlabCoverMm: number;
  /** Support spacing summary along each carried straight `run_segment`. */
  readonly runSpacing: readonly RunSupportSpacing[];
  /**
   * With `maxSpacingMm` or `maxEndDistanceMm` set: the runs on the levels read that have no support anywhere in the
   * model and aren't named in `maxSpacingByRunMm`. Not checked, so neither passed nor failed. Absent with no such limit.
   */
  readonly runsNotChecked?: RunsNotChecked;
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
const r3 = (v: number) => Math.round(v * 1000) / 1000;

function readSupportParam(model: ModelState, part: PartInstance, name: string): ParamValue | undefined {
  const type = model.elements[part.typeId];
  if (type?.kind === "part_type") {
    try {
      return paramValue(type.definition, part.values, name);
    } catch {
      return part.values[name] ?? type.definition.typeValues[name];
    }
  }
  return part.values[name];
}

/** Optional anchor type and embedment depth recorded on the support or its type. Never guessed or defaulted. */
function readAnchorMetadata(model: ModelState, part: PartInstance): { readonly anchorType?: string; readonly embedmentMm?: number } {
  let anchorType: string | undefined;
  for (const key of ANCHOR_TYPE_KEYS) {
    const raw = readSupportParam(model, part, key);
    if (typeof raw === "string" && raw.trim().length > 0) {
      anchorType = raw.trim();
      break;
    }
  }
  let embedmentMm: number | undefined;
  for (const key of ANCHOR_EMBEDMENT_KEYS) {
    const raw = readSupportParam(model, part, key);
    if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
      embedmentMm = r3(raw);
      break;
    }
  }
  return {
    ...(anchorType !== undefined ? { anchorType } : {}),
    ...(embedmentMm !== undefined ? { embedmentMm } : {}),
  };
}

function validateNonNegative(value: number, name: string): number {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be a finite length of zero or more.`);
  return value;
}

function requirePositive(value: number, name: string): number {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${name} must be a finite length greater than zero.`);
  return value;
}

function validatePositive(value: number | undefined, name: string): number | undefined {
  return value === undefined ? undefined : requirePositive(value, name);
}

/** Runs a placed support carries, also one outside a read's levels or supportIds: its run does have a hanger. */
function carriedRunIds(model: ModelState): ReadonlySet<string> {
  const carried = new Set<string>();
  for (const part of elementsOfKind(model.elements, "part")) {
    if (isLiveElement(part) && part.planned === undefined && part.supportedRunId !== undefined) carried.add(part.supportedRunId);
  }
  return carried;
}

/** The straight runs in scope that nothing hangs, apart from those the caller named, which get findings of their own. */
function findRunsNotChecked(model: ModelState, levels: ReadonlySet<string> | null, carried: ReadonlySet<string>, named: ReadonlySet<string>): RunsNotChecked {
  // Keep the count exact without copying and sorting every unsupported
  // segment on large projects. The report only names the longest ten.
  let count = 0;
  const bare: { readonly id: string; readonly len: number }[] = [];
  for (const seg of elementsOfKind(model.elements, "run_segment")) {
    if (!isLiveElement(seg) || carried.has(seg.id) || named.has(seg.id) || (levels && !levels.has(seg.levelId))) continue;
    const len = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y, seg.end.z - seg.start.z);
    if (!(len > 1e-6)) continue;
    count++;
    const i = bare.findIndex((x) => len > x.len || (len === x.len && seg.id < x.id));
    if (i < 0 && bare.length === RUNS_NOT_CHECKED_NAMED) continue;
    bare.splice(i < 0 ? bare.length : i, 0, { id: seg.id, len });
    if (bare.length > RUNS_NOT_CHECKED_NAMED) bare.pop();
  }
  return { count, runIds: bare.map((r) => r.id) };
}

function computeRunSpacing(
  model: ModelState,
  placedSupports: readonly PartInstance[],
  levels: ReadonlySet<string> | null,
  maxSpacingMm: number | undefined,
  maxSpacingByRunMm: Readonly<Record<string, number>> | undefined,
  maxEndDistanceMm: number | undefined,
  carried: ReadonlySet<string>,
): RunSupportSpacing[] {
  const bySegment = new Map<string, PartInstance[]>();
  for (const part of placedSupports) {
    if (part.supportedRunId === undefined) continue;
    const list = bySegment.get(part.supportedRunId);
    if (list) list.push(part);
    else bySegment.set(part.supportedRunId, [part]);
  }
  if (maxSpacingByRunMm) {
    for (const segId of Object.keys(maxSpacingByRunMm)) {
      if (bySegment.has(segId)) continue;
      const el = model.elements[segId];
      if (!isLiveElement(el) || el.kind !== "run_segment") continue;
      if (levels && !levels.has(el.levelId)) continue;
      bySegment.set(segId, []);
    }
  }
  const units = unitSystemOf(model);
  const out: RunSupportSpacing[] = [];
  for (const segmentId of [...bySegment.keys()].sort()) {
    const seg = model.elements[segmentId];
    if (!isLiveElement(seg) || seg.kind !== "run_segment") continue;
    const segFloor = storeyElevationMm(model, seg.levelId, seg.partition?.level);
    const ax = seg.start.x;
    const ay = seg.start.y;
    const az = segFloor + seg.start.z;
    const dx = seg.end.x - seg.start.x;
    const dy = seg.end.y - seg.start.y;
    const dz = seg.end.z - seg.start.z;
    const len = Math.hypot(dx, dy, dz);
    if (!(len > 1e-6)) continue;
    const segmentLengthMm = r3(len);
    const segSupports = bySegment.get(segmentId) ?? [];
    const stations: RunSupportStation[] = segSupports
      .map((part) => {
        const base = partBaseMm(model, part);
        const raw = ((part.position.x - ax) * dx + (part.position.y - ay) * dy + (base - az) * dz) / len;
        return { supportId: part.id, mark: part.mark, stationMm: r3(Math.min(len, Math.max(0, raw))) };
      })
      .sort((a, b) => a.stationMm - b.stationMm || (a.supportId < b.supportId ? -1 : a.supportId > b.supportId ? 1 : 0));
    const gaps: RunSupportGap[] = [];
    for (let i = 0; i < stations.length - 1; i++) {
      const from = stations[i];
      const to = stations[i + 1];
      if (!from || !to) continue;
      gaps.push({
        fromSupportId: from.supportId,
        toSupportId: to.supportId,
        fromStationMm: from.stationMm,
        toStationMm: to.stationMm,
        distanceMm: r3(to.stationMm - from.stationMm),
      });
    }
    const maxGapMm = gaps.length > 0 ? Math.max(...gaps.map((g) => g.distanceMm)) : null;
    const first = stations[0];
    const last = stations[stations.length - 1];
    const endGaps = first && last
      ? { startMm: first.stationMm, endMm: r3(Math.max(0, len - last.stationMm)) }
      : null;
    const effMaxSpacing = maxSpacingByRunMm?.[segmentId] ?? maxSpacingMm;
    const effMaxEnd = maxEndDistanceMm ?? effMaxSpacing;
    const overMaxSpacing: RunSpacingFinding[] = [];
    if (!first || !last) {
      if (!carried.has(segmentId) && effMaxSpacing !== undefined && len > effMaxSpacing + SPACING_TOL_MM) {
        overMaxSpacing.push({
          kind: "no_supports",
          supportIds: [],
          distanceMm: segmentLengthMm,
          limitMm: effMaxSpacing,
          message: `${segmentId} (${lengthText(segmentLengthMm, units)}) has no declared supports, exceeding max spacing ${lengthText(effMaxSpacing, units)}.`,
        });
      }
      // Without its own limit the end distance is the spacing limit, which the finding above already covers.
      // A run whose supports this read left out can't be judged on where they are.
      if (maxEndDistanceMm !== undefined && !carried.has(segmentId) && len > maxEndDistanceMm + SPACING_TOL_MM) {
        overMaxSpacing.push({
          kind: "no_supports",
          supportIds: [],
          distanceMm: segmentLengthMm,
          limitMm: maxEndDistanceMm,
          message: `${segmentId} (${lengthText(segmentLengthMm, units)}) has no declared supports, so none is within the max end distance ${lengthText(maxEndDistanceMm, units)} of its ends.`,
        });
      }
    } else {
      if (effMaxEnd !== undefined && endGaps && endGaps.startMm > effMaxEnd + SPACING_TOL_MM) {
        overMaxSpacing.push({
          kind: "from_start",
          supportIds: [first.supportId],
          distanceMm: endGaps.startMm,
          limitMm: effMaxEnd,
          message: `${segmentId} start to ${first.mark || first.supportId} is ${lengthText(endGaps.startMm, units)}, exceeding ${lengthText(effMaxEnd, units)}.`,
        });
      }
      if (effMaxSpacing !== undefined) {
        for (const g of gaps) {
          if (g.distanceMm > effMaxSpacing + SPACING_TOL_MM) {
            const fromLabel = stations.find((s) => s.supportId === g.fromSupportId)?.mark || g.fromSupportId;
            const toLabel = stations.find((s) => s.supportId === g.toSupportId)?.mark || g.toSupportId;
            overMaxSpacing.push({
              kind: "between_supports",
              supportIds: [g.fromSupportId, g.toSupportId],
              distanceMm: g.distanceMm,
              limitMm: effMaxSpacing,
              message: `${segmentId} spacing between ${fromLabel} and ${toLabel} is ${lengthText(g.distanceMm, units)}, exceeding ${lengthText(effMaxSpacing, units)}.`,
            });
          }
        }
      }
      if (effMaxEnd !== undefined && endGaps && endGaps.endMm > effMaxEnd + SPACING_TOL_MM) {
        overMaxSpacing.push({
          kind: "from_end",
          supportIds: [last.supportId],
          distanceMm: endGaps.endMm,
          limitMm: effMaxEnd,
          message: `${segmentId} ${last.mark || last.supportId} to end is ${lengthText(endGaps.endMm, units)}, exceeding ${lengthText(effMaxEnd, units)}.`,
        });
      }
    }
    out.push({
      segmentId,
      segmentLengthMm,
      supportCount: stations.length,
      ...(stations.length === 0 && carried.has(segmentId) ? { supportsFilteredOut: true } : {}),
      supports: stations,
      gaps,
      maxGapMm,
      endGaps,
      ...(effMaxSpacing !== undefined ? { maxSpacingMm: effMaxSpacing } : {}),
      ...(effMaxEnd !== undefined ? { maxEndDistanceMm: effMaxEnd } : {}),
      overMaxSpacing,
    });
  }
  return out;
}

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

/** Every support's anchor points on the structure above it, plus per-run support spacing. */
export function supportAnchorPoints(model: ModelState, options: AnchorPointOptions = {}): AnchorPointSet {
  const edgeZoneMm = validateNonNegative(options.edgeZoneMm ?? ANCHOR_EDGE_ZONE_MM, "edgeZoneMm");
  const beamZoneMm = validateNonNegative(options.beamZoneMm ?? ANCHOR_EDGE_ZONE_MM, "beamZoneMm");
  const minSlabCoverMm = validateNonNegative(options.minSlabCoverMm ?? 0, "minSlabCoverMm");
  const maxSpacingMm = validatePositive(options.maxSpacingMm, "maxSpacingMm");
  const maxEndDistanceMm = validatePositive(options.maxEndDistanceMm, "maxEndDistanceMm");
  let maxSpacingByRunMm: Record<string, number> | undefined;
  if (options.maxSpacingByRunMm !== undefined) {
    maxSpacingByRunMm = {};
    for (const [segId, value] of Object.entries(options.maxSpacingByRunMm)) {
      maxSpacingByRunMm[segId] = requirePositive(value, `maxSpacingByRunMm["${segId}"]`);
    }
  }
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
  const units = unitSystemOf(model);
  const points: AnchorPoint[] = [];
  const unhosted: UnhostedAnchor[] = [];
  const placedSupports: PartInstance[] = [];
  for (const part of supports) {
    if (part.planned !== undefined) {
      skipped.push({ supportId: part.id, reason: `${part.mark || part.id} is not placed yet.` });
      continue;
    }
    if (levels && !levels.has(part.levelId)) {
      if (options.supportIds) skipped.push({ supportId: part.id, reason: `${part.mark || part.id} is on another level.` });
      continue;
    }
    placedSupports.push(part);
    const installed = org.phaseIndex.get(phaseCreatedOf(org, part)) ?? 0;
    const stands = (element: Beam | Slab) => {
      const status = phaseStatusAt(org, element, installed);
      return status === "new" || status === "existing" || status === "temporary";
    };
    const base = partBaseMm(model, part);
    const runId = part.supportedRunId ?? null;
    const meta = readAnchorMetadata(model, part);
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
      const hostSlabThicknessMm = r3(host.top - host.under);
      let embedmentWarning: string | undefined;
      if (meta.embedmentMm !== undefined && beamId === null) {
        const remaining = hostSlabThicknessMm - meta.embedmentMm;
        if (meta.embedmentMm >= hostSlabThicknessMm) {
          flags.push("over_embedment");
          embedmentWarning = `Stated embedment (${lengthText(meta.embedmentMm, units)}) reaches or exceeds the modeled thickness of ${host.slab.id} (${lengthText(hostSlabThicknessMm, units)}). Geometric slab-thickness check only, not anchor capacity design.`;
        } else if (minSlabCoverMm > 0 && remaining < minSlabCoverMm) {
          flags.push("over_embedment");
          embedmentWarning = `Stated embedment (${lengthText(meta.embedmentMm, units)}) leaves ${lengthText(remaining, units)} of modeled slab thickness in ${host.slab.id} (${lengthText(hostSlabThicknessMm, units)}), less than the ${lengthText(minSlabCoverMm, units)} cover check. Geometric slab-thickness check only, not anchor capacity design.`;
        }
      }
      const at = { x: round(p.x), y: round(p.y), z: round(z) };
      const shared = modelToShared(site, at);
      points.push({
        id, code: "anchor", supportId: part.id, mark: part.mark, runId, source,
        hostSlabId: host.slab.id, hostSlabThicknessMm, beamId, at,
        site: { eastWest: round(shared.eastWest), northSouth: round(shared.northSouth), elevation: round(shared.elevation) },
        dropMm: round(z - base),
        edgeDistanceMm: round(edgeDistanceMm),
        beamDistanceMm: beamDistanceMm === null ? null : round(beamDistanceMm),
        openingDistanceMm: openingDistanceMm === null ? null : round(openingDistanceMm),
        ...(meta.anchorType !== undefined ? { anchorType: meta.anchorType } : {}),
        ...(meta.embedmentMm !== undefined ? { embedmentMm: meta.embedmentMm } : {}),
        ...(embedmentWarning !== undefined ? { embedmentWarning } : {}),
        flags,
      });
    });
  }
  const limited = maxSpacingMm !== undefined || maxEndDistanceMm !== undefined;
  const carried = limited || (maxSpacingByRunMm && (levels || options.supportIds)) ? carriedRunIds(model) : new Set<string>();
  const runSpacing = computeRunSpacing(model, placedSupports, levels, maxSpacingMm, maxSpacingByRunMm, maxEndDistanceMm, carried);
  const runsNotChecked = limited
    ? findRunsNotChecked(model, levels, carried, new Set(Object.keys(maxSpacingByRunMm ?? {})))
    : undefined;
  return {
    points, unhosted, skipped, siteDefined: model.elements[SITE_ID]?.kind === "site", edgeZoneMm, beamZoneMm, minSlabCoverMm, runSpacing,
    ...(runsNotChecked ? { runsNotChecked } : {}),
  };
}
