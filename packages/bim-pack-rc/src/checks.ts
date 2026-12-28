import { closestSegmentPair3, sweepContact3, sweptDiskChords, type SweepChord, geometryAt, fineLengthText, unitSystemOf, type RunPoint } from "@permitzip/bim-kernel";
import { qty, to } from "@permitzip/bim-units";
import { sampleSweptDiskCenterline, sweptDiskArcs, sweptDiskBends, type BimElement, type RuleContext, type RuleDef, type SweptDiskPath } from "@permitzip/bim-pack/runtime";
import { nearestExterior, concreteGap, HOST_TOLERANCE_MM } from "./exterior";
import { concretePointCover, penetrationClearanceMm, regionSignedDepthMm, type ConcreteRegion, type RcPenetrationSpec, type ConcreteStructureSpec } from "./concrete";
import {
  constructionJointsForHost,
  decodeConcreteStructure,
  decodeRebarSet,
  penetrationsForHost,
  rebarPathsOf,
  rebarSetsInModel,
} from "./elements";
import { RC_KIND, RC_LINT, RC_PACK_ID } from "./ids";
import { DETAIL_EPS_MM, detailLengthText, meetsLapLength, requiredLapMm, straightLapMm, type LapRun } from "./lap";
import { expandRebarSetBars, minMandrelRadiusMm } from "./shapes";

/**
 * Six deterministic, incremental RC detailing lint rules (`LINT_RULE_POINT`):
 * 1. `rc.min_cover` — concrete cover to outer bar surface vs. required nominal cover (e.g. 55/65/70 mm)
 * 2. `rc.bar_outside_concrete` — rebar protruding outside its concrete host envelope
 * 3. `rc.penetration_clash` — rebar intersecting or violating cover around a hosted spigot/opening
 * 4. `rc.bar_clash_congestion` — spatial-hashed O(N) 3D segment-to-segment physical overlap check
 * 5. `rc.min_bend_radius` — BS 8666 / EN 1992-1-1 Table 8.1N minimum mandrel radius check
 * 6. `rc.lap_length` — starter bar lap projection across C.J. and explicit `lapWithMark` splice overlap
 */

type Elements = Readonly<Record<string, BimElement>>;

const ft = (mm: number): number => to(qty("length", mm, "mm"), "ft");

function emitAt(ctx: RuleContext, el: BimElement, rule: string, severity: "error" | "warning", elementIds: readonly string[], at: RunPoint, message: string): void {
  ctx.emit({
    rule,
    severity,
    elementIds,
    at: { level: ctx.levelNameOf(el), x_ft: ft(at.x), y_ft: ft(at.y), z_ft: ft(at.z) },
    message,
  });
}

/** Exact minimum Euclidean distance between two 3D line segments `[a0, a1]` and `[b0, b1]` in mm. */
export function segmentDistance3dMm(a0: RunPoint, a1: RunPoint, b0: RunPoint, b1: RunPoint): { readonly distMm: number; readonly midMm: RunPoint } {
  return measuredPair(closestSegmentPair3(a0, a1, b0, b1));
}

function measuredPair({ first: pa, second: pb, distanceSquared }: { first: RunPoint; second: RunPoint; distanceSquared: number }) {
  return {
    distMm: Math.sqrt(distanceSquared),
    midMm: { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2, z: (pa.z + pb.z) / 2 },
  };
}

interface BarSeg {
  readonly setId: string;
  readonly barMark: string;
  readonly radiusMm: number;
  readonly chord: SweepChord;
  /** Padded bounds used by both bucket insertion and candidate lookup. */
  readonly min: RunPoint;
  readonly max: RunPoint;
}

interface ClashIndex {
  readonly cellMm: number;
  readonly buckets: Map<string, BarSeg[]>;
  readonly overflow: BarSeg[];
  readonly segmentsBySet: Map<string, BarSeg[]>;
}

// Two chords per right angle cut more than 3 mm off a standard B16 bend.
// Host checks use the fine path. Bar pairs refine their true circular spans separately.
const detailPath = (path: SweptDiskPath) => sampleSweptDiskCenterline(path, 16);

const clashCache = new WeakMap<Elements, ClashIndex>();

/** O(N) 3D spatial hash index over all rebar segments in a model state (cached per immutable `elements` map). */
function clashIndexOf(elements: Elements): ClashIndex {
  const hit = clashCache.get(elements);
  if (hit) return hit;
  const cellMm = 200;
  const buckets = new Map<string, BarSeg[]>();
  const overflow: BarSeg[] = [];
  const segmentsBySet = new Map<string, BarSeg[]>();
  for (const rec of rebarSetsInModel(elements)) {
    const paths = rebarPathsOf(rec);
    const setSegs: BarSeg[] = [];
    for (const p of paths) {
      for (const chord of sweptDiskChords(p)) {
        const { a, b } = chord;
        const r = p.radiusMm + chord.sagittaMm;
        const min = { x: Math.min(a.x, b.x) - r, y: Math.min(a.y, b.y) - r, z: Math.min(a.z, b.z) - r };
        const max = { x: Math.max(a.x, b.x) + r, y: Math.max(a.y, b.y) + r, z: Math.max(a.z, b.z) + r };
        const seg: BarSeg = { setId: rec.id, barMark: rec.spec.barMark, radiusMm: p.radiusMm, chord, min, max };
        setSegs.push(seg);
        const x0 = Math.floor(min.x / cellMm), x1 = Math.floor(max.x / cellMm);
        const y0 = Math.floor(min.y / cellMm), y1 = Math.floor(max.y / cellMm);
        const z0 = Math.floor(min.z / cellMm), z1 = Math.floor(max.z / cellMm);
        // Guard against absurdly huge bounding boxes filling too many buckets.
        if ((x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4000) {
          overflow.push(seg);
          continue;
        }
        for (let cx = x0; cx <= x1; cx++) {
          for (let cy = y0; cy <= y1; cy++) {
            for (let cz = z0; cz <= z1; cz++) {
              const key = `${cx},${cy},${cz}`;
              let list = buckets.get(key);
              if (!list) {
                list = [];
                buckets.set(key, list);
              }
              list.push(seg);
            }
          }
        }
      }
    }
    segmentsBySet.set(rec.id, setSegs);
  }
  const built: ClashIndex = { cellMm, buckets, segmentsBySet, overflow };
  clashCache.set(elements, built);
  return built;
}

/** Depth inside one convex cell is the minimum of affine distances, so
 * endpoints certify a clear chord there. At a joint only the exposed portion
 * of each face matters. Check the complete chord against those pieces. */
function* coverCandidates(path: SweptDiskPath, host: ConcreteStructureSpec, pens: readonly RcPenetrationSpec[], required: number) {
  const points = detailPath(path);
  const single = host.regions.length === 1 ? host.regions[0] : undefined;
  for (let i = 1; i < points.length; i++) {
    const a = geometryAt(points, i - 1), b = geometryAt(points, i);
    if (single && regionSignedDepthMm(single, a) > required + HOST_TOLERANCE_MM
        && regionSignedDepthMm(single, b) > required + HOST_TOLERANCE_MM) continue;
    const hit = nearestExterior(host.regions, a, b, required);
    if (hit) yield { pt: hit.point, distance: hit.distance };
  }
  if (pens.length) {
    const hit = nearestOpening(points, pens, new Map(host.regions.map(r => [r.id, r])), required);
    if (hit) yield hit;
  }
}

export const RC_MIN_COVER_RULE: RuleDef = {
  id: RC_LINT.minCover,
  version: 2,
  pack: RC_PACK_ID,
  severity: "error",
  title: "Reinforcing bar violates required minimum concrete cover",
  scope: "element",
  kinds: [RC_KIND.rebarSet],
  reads: [RC_KIND.concreteStructure, RC_KIND.penetration],
  run(ctx, el) {
    const dec = decodeRebarSet(el);
    if (!dec?.spec.hostId) return;
    const host = decodeConcreteStructure(ctx.model.elements[dec.spec.hostId]);
    if (!host) return;
    const pens = penetrationsForHost(ctx.model.elements, host.id);
    const reqCover = Math.max(dec.spec.coverMm, 10);
    let worstCover = Infinity;
    let worstPt: RunPoint | null = null;
    for (const path of rebarPathsOf(dec)) {
      for (const { pt, distance } of coverCandidates(path, host, pens, reqCover + path.radiusMm)) {
        // Only evaluate cover when inside concrete (outside / penetration clash have dedicated error rules).
        if (!host.regions.some(r => regionSignedDepthMm(r, pt) >= -HOST_TOLERANCE_MM)) continue;
        if (pens.length && !concretePointCover(host, pens, pt).inside) continue;
        const clearCover = distance - path.radiusMm;
        if (clearCover < worstCover) {
          worstCover = clearCover;
          worstPt = pt;
        }
      }
    }
    if (worstPt && worstCover < reqCover - DETAIL_EPS_MM) {
      emitAt(
        ctx,
        el,
        RC_LINT.minCover,
        "error",
        [el.id, host.id],
        worstPt,
        `Bar mark ${dec.spec.barMark} has ${detailLengthText(worstCover, unitSystemOf(ctx.model))} clear concrete cover, below the required ${detailLengthText(reqCover, unitSystemOf(ctx.model))}.`,
      );
    }
  },
};

export const RC_BAR_OUTSIDE_CONCRETE_RULE: RuleDef = {
  id: RC_LINT.barOutsideConcrete,
  version: 2,
  pack: RC_PACK_ID,
  severity: "error",
  title: "Reinforcing bar extends outside its concrete host",
  scope: "element",
  kinds: [RC_KIND.rebarSet],
  reads: [RC_KIND.concreteStructure, RC_KIND.penetration],
  run(ctx, el) {
    const dec = decodeRebarSet(el);
    if (!dec?.spec.hostId) return;
    const host = decodeConcreteStructure(ctx.model.elements[dec.spec.hostId]);
    if (!host) return;
    const pens = penetrationsForHost(ctx.model.elements, host.id);
    for (const path of rebarPathsOf(dec)) {
      const points = detailPath(path);
      const single = host.regions.length === 1 ? host.regions[0] : undefined;
      // In one convex prism, checking vertices proves containment. In a union,
      // two contained endpoints can straddle a void of any width.
      if (single && points.every(pt => regionSignedDepthMm(single, pt) >= -HOST_TOLERANCE_MM)) continue;
      for (let i = 0; i < points.length; i++) {
        const end = geometryAt(points, i);
        const pt = i === 0 ? end : concreteGap(host.regions, geometryAt(points, i - 1), end);
        if (!pt) continue;
        const res = concretePointCover(host, pens, pt);
        if (!res.inside && !res.clashingPenetrationId) {
          emitAt(
            ctx,
            el,
            RC_LINT.barOutsideConcrete,
            "error",
            [el.id, host.id],
            pt,
            `Bar mark ${dec.spec.barMark} extends ${fineLengthText(Math.abs(res.coverToSurfaceMm), unitSystemOf(ctx.model))} outside concrete host "${host.name}".`,
          );
          return;
        }
      }
    }
  },
};

// The unsigned distance to a finite cylinder or box is convex along a
// straight chord. A fixed sample interval can jump over a small opening.
// Bound the search with the distance to the midpoint, then narrow the
// interval below a micrometre even on a 50 m leg.
function nearestOpening(points: readonly RunPoint[], pens: readonly RcPenetrationSpec[], regions: Map<string, ConcreteRegion>, limit: number) {
  let nearest: { id: string; pt: RunPoint; distance: number } | undefined;
  for (const pen of pens) {
    const region = regions.get(pen.regionId);
    if (!region) continue;
    for (let i = 1; i < points.length; i++) {
      const a = geometryAt(points, i - 1), b = geometryAt(points, i);
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z;
      const at = (t: number) => ({ x: a.x + t * dx, y: a.y + t * dy, z: a.z + t * dz });
      const distance = (t: number) => Math.max(0, penetrationClearanceMm(pen, region, at(t)));
      const span = Math.hypot(dx, dy, dz);
      if (distance(0.5) - span / 2 >= limit) continue;
      let left = 0, right = 1;
      for (let k = 0; k < 64 && (right - left) * span > 1e-7; k++) {
        const d = (right - left) / 3;
        if (distance(left + d) <= distance(right - d)) right -= d;
        else left += d;
      }
      for (const t of [0, (left + right) / 2, 1]) {
        const mm = distance(t);
        if (mm < limit) {
          nearest = { id: pen.id, pt: at(t), distance: mm };
          limit = mm;
        }
      }
    }
  }
  return nearest;
}

export const RC_PENETRATION_CLASH_RULE: RuleDef = {
  id: RC_LINT.penetrationClash,
  version: 1,
  pack: RC_PACK_ID,
  severity: "error",
  title: "Reinforcing bar clashes with or violates cover around concrete penetration",
  scope: "element",
  kinds: [RC_KIND.rebarSet],
  reads: [RC_KIND.concreteStructure, RC_KIND.penetration],
  run(ctx, el) {
    const dec = decodeRebarSet(el);
    if (!dec?.spec.hostId) return;
    const host = decodeConcreteStructure(ctx.model.elements[dec.spec.hostId]);
    if (!host) return;
    const pens = penetrationsForHost(ctx.model.elements, host.id);
    if (pens.length === 0) return;
    const reqCover = dec.spec.coverMm;
    const regions = new Map(host.regions.map(r => [r.id, r]));
    for (const path of rebarPathsOf(dec)) {
      const points = detailPath(path);
      const hit = nearestOpening(points, pens, regions, path.radiusMm + reqCover - DETAIL_EPS_MM);
      if (!hit) continue;
      const clearToPen = hit.distance - path.radiusMm;
      const verb = clearToPen < 0 ? `intersects penetration "${hit.id}"` : `clears penetration "${hit.id}" by only ${detailLengthText(clearToPen, unitSystemOf(ctx.model))} (< ${detailLengthText(reqCover, unitSystemOf(ctx.model))} cover)`;
      emitAt(ctx, el, RC_LINT.penetrationClash, "error", [el.id, hit.id], hit.pt, `Bar mark ${dec.spec.barMark} ${verb}.`);
      return;
    }
  },
};

export const RC_BAR_CLASH_CONGESTION_RULE: RuleDef = {
  id: RC_LINT.barClashCongestion,
  version: 2,
  pack: RC_PACK_ID,
  severity: "warning",
  title: "Reinforcing bars physically overlap between distinct bar sets",
  scope: "element",
  kinds: [RC_KIND.rebarSet],
  reads: [RC_KIND.rebarSet],
  run(ctx, el) {
    const dec = decodeRebarSet(el);
    if (!dec) return;
    const index = clashIndexOf(ctx.model.elements);
    const mySegs = index.segmentsBySet.get(el.id);
    if (!mySegs || mySegs.length === 0) return;
    const reportedPairs = new Set<string>();
    const cellMm = index.cellMm;
    for (const seg of mySegs) {
      const { min, max } = seg;
      const x0 = Math.floor(min.x / cellMm), x1 = Math.floor(max.x / cellMm);
      const y0 = Math.floor(min.y / cellMm), y1 = Math.floor(max.y / cellMm);
      const z0 = Math.floor(min.z / cellMm), z1 = Math.floor(max.z / cellMm);
      // Scan the index once for a long diagonal. Short queries must also
      // visit unbucketed segments, regardless of which id owns the pair.
      const large = (x1 - x0 + 1) * (y1 - y0 + 1) * (z1 - z0 + 1) > 4000;
      const candidates = new Set<BarSeg>();
      const collect = (list: readonly BarSeg[]) => {
        for (const other of list) {
          // Only the lower set id reports the pair. A bucket often contains
          // several parallel layers whose padded extents never meet.
          if (seg.setId >= other.setId || max.z < other.min.z || min.z > other.max.z ||
              max.y < other.min.y || min.y > other.max.y || max.x < other.min.x || min.x > other.max.x) continue;
          candidates.add(other);
        }
      };
      collect(index.overflow);
      if (large) {
        for (const list of index.segmentsBySet.values()) collect(list);
      } else {
        for (let cx = x0; cx <= x1; cx++) {
          for (let cy = y0; cy <= y1; cy++) {
            for (let cz = z0; cz <= z1; cz++) {
              const bucket = index.buckets.get(`${cx},${cy},${cz}`);
              if (bucket) collect(bucket);
            }
          }
        }
      }
      for (const other of candidates) {
        if (reportedPairs.has(other.setId)) continue;
        const minCenterDist = seg.radiusMm + other.radiusMm;
        const hit = sweepContact3(seg.chord, other.chord, minCenterDist - DETAIL_EPS_MM);
        if (hit) {
          const { distMm, midMm } = measuredPair(hit);
          reportedPairs.add(other.setId);
          emitAt(
            ctx,
            el,
            RC_LINT.barClashCongestion,
            "warning",
            [seg.setId, other.setId],
            midMm,
            `Bar marks ${seg.barMark} and ${other.barMark} overlap physically (centerline distance ${detailLengthText(distMm, unitSystemOf(ctx.model))} < ${detailLengthText(minCenterDist, unitSystemOf(ctx.model))}).`,
          );
        }
      }
    }
  },
};

export const RC_MIN_BEND_RADIUS_RULE: RuleDef = {
  id: RC_LINT.minBendRadius,
  version: 1,
  pack: RC_PACK_ID,
  severity: "error",
  title: "Reinforcing bar bend radius is tighter than BS 8666 / EN 1992-1-1 minimum mandrel",
  scope: "element",
  kinds: [RC_KIND.rebarSet],
  run(ctx, el) {
    const dec = decodeRebarSet(el);
    if (!dec) return;
    if (dec.spec.shapeCode === "00" && !dec.importedPaths?.length) return;
    // Short legs can limit even a default bend. Check the same centreline
    // used for cutting lengths and IFC, converting to the inside radius.
    for (const path of rebarPathsOf(dec)) {
      const diameter = path.radiusMm * 2;
      const minR = minMandrelRadiusMm(diameter);
      const check = (radius: number, at: RunPoint) => {
        const inside = radius - path.radiusMm;
        if (inside >= minR - DETAIL_EPS_MM) return false;
        emitAt(
          ctx,
          el,
          RC_LINT.minBendRadius,
          "error",
          [el.id],
          at,
          `Bar mark ${dec.spec.barMark} (B${diameter}) internal bend radius ${detailLengthText(inside, unitSystemOf(ctx.model))} is below the minimum mandrel radius ${detailLengthText(minR, unitSystemOf(ctx.model))} (BS 8666 / EN 1992-1-1 Table 8.1N).`,
        );
        return true;
      };
      const arcs = sweptDiskArcs(path);
      if (arcs.length) {
        for (const arc of arcs) if (check(arc.radiusMm, geometryAt(path.pointsMm, arc.start))) return;
        continue;
      }
      const bends = sweptDiskBends(path);
      if (!bends.filleted) continue;
      for (let i = 0; i < bends.verts.length; i++) {
        const bend = bends.filletAt(i);
        if (bend && check(bend.effRadius, bend.tIn)) return;
      }
    }
  },
};

/** Only continuous straight runs between bend tangents provide straight splice overlap. */
function lapRuns(path: SweptDiskPath) {
  const arcs = sweptDiskArcs(path);
  if (!arcs.length) return polygonalRuns(path);
  // Exclude the display chords of each verified arc. Join any straight
  // tail to the leading stations across a closed path's virtual seam.
  const parts: RunPoint[][] = [];
  let from = 0;
  for (const arc of arcs) {
    parts.push(path.pointsMm.slice(from, arc.start + 1));
    from = arc.end;
  }
  const tail = path.pointsMm.slice(from);
  if (path.closed) parts[0] = tail.concat(geometryAt(parts, 0));
  else parts.push(tail);
  return parts.flatMap(pointsMm => pointsMm.length < 2 ? [] : polygonalRuns({ pointsMm, radiusMm: path.radiusMm }));
}

function polygonalRuns(path: SweptDiskPath) {
  const { verts, closed, filletAt } = sweptDiskBends(path);
  const bends = verts.map((_, i) => filletAt(i));
  const runs: LapRun[] = [];
  const edges = closed ? verts.length : verts.length - 1;
  for (let i = 0; i < edges; i++) {
    const j = (i + 1) % verts.length;
    const start = bends[i]?.tOut ?? geometryAt(verts, i);
    const end = bends[j]?.tIn ?? geometryAt(verts, j);
    const dx = end.x - start.x, dy = end.y - start.y, dz = end.z - start.z;
    const lengthMm = Math.hypot(dx, dy, dz);
    if (lengthMm < 1) continue;
    runs.push({ start, end, lengthMm, unit: { x: dx / lengthMm, y: dy / lengthMm, z: dz / lengthMm } });
  }
  return runs;
}

export const RC_LAP_LENGTH_RULE: RuleDef = {
  id: RC_LINT.lapLength,
  version: 1,
  pack: RC_PACK_ID,
  severity: "error",
  title: "Screen starter-bar projection and splice overlap against the greater of 40 bar diameters and 300 mm",
  scope: "element",
  kinds: [RC_KIND.rebarSet],
  reads: [RC_KIND.constructionJoint, RC_KIND.rebarSet, RC_KIND.concreteStructure],
  run(ctx, el) {
    const dec = decodeRebarSet(el);
    if (!dec) return;
    const paths = rebarPathsOf(dec);
    if (paths.length === 0) return;
    const units = unitSystemOf(ctx.model);
    const reqLapMm = requiredLapMm(dec.spec.diameterMm);

    // 1. Check starter-bar lap projection above any hosted construction joint (C.J.) the bar crosses.
    if (dec.spec.hostId) {
      const joints = constructionJointsForHost(ctx.model.elements, dec.spec.hostId);
      for (const j of joints) {
        const selected = j.regionIds?.length
          ? decodeConcreteStructure(ctx.model.elements[dec.spec.hostId])?.regions.filter(r => j.regionIds?.includes(r.id))
          : undefined;
        let crossesJoint = false;
        let minProjectionAboveJoint = Infinity;
        let worstAt: RunPoint = dec.spec.frame.originMm;
        for (const p of paths) {
          const points = detailPath(p);
          let zMin = Infinity;
          let zMax = -Infinity;
          for (const pt of points) {
            if (pt.z < zMin) zMin = pt.z;
            if (pt.z > zMax) zMax = pt.z;
          }
          const proj = zMax - j.elevationMm;
          if (zMin >= j.elevationMm - DETAIL_EPS_MM || proj <= DETAIL_EPS_MM || proj >= minProjectionAboveJoint) continue;
          // A shared host can carry several walls. A bar in one wall cannot
          // cross a joint scoped to another, even at the same elevation.
          for (let i = 1; i < points.length; i++) {
            const a = geometryAt(points, i - 1), b = geometryAt(points, i);
            if (b.z === a.z) continue;
            const t = (j.elevationMm - a.z) / (b.z - a.z);
            if (t < 0 || t > 1) continue;
            const at = { x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y), z: j.elevationMm };
            if (selected && !selected.some(region => regionSignedDepthMm(region, at) >= -DETAIL_EPS_MM)) continue;
            crossesJoint = true;
            minProjectionAboveJoint = proj;
            worstAt = at;
            break;
          }
        }
        if (crossesJoint && !meetsLapLength(minProjectionAboveJoint, reqLapMm)) {
          emitAt(
            ctx,
            el,
            RC_LINT.lapLength,
            "error",
            [el.id, j.id],
            worstAt,
            `Starter bar ${dec.spec.barMark} projects only ${detailLengthText(minProjectionAboveJoint, units)} above ${j.label} (${fineLengthText(j.elevationMm, units)}), below the lap screening threshold of ${detailLengthText(reqLapMm, units)}. Verify the design lap.`,
          );
        }
      }
    }

    // 2. Check explicit `lapWithMark` overlap (e.g. NCR-1 BM11/BM12 lapping with BM04).
    if (dec.spec.lapWithMark) {
      const targetSets = rebarSetsInModel(ctx.model.elements, dec.spec.hostId).filter(
        (r) => r.id !== el.id && r.spec.barMark === dec.spec.lapWithMark,
      );
      const target = targetSets[0];
      if (!target) {
        emitAt(
          ctx,
          el,
          RC_LINT.lapLength,
          "error",
          [el.id],
          dec.spec.frame.originMm,
          `Bar mark ${dec.spec.barMark} declares lapWithMark="${dec.spec.lapWithMark}", but no bar set with mark ${dec.spec.lapWithMark} exists in host.`,
        );
        return;
      }
      // A set-level lap declaration applies to every bar, including extras.
      const receivers = targetSets.flatMap((target) => rebarPathsOf(target).flatMap(lapRuns));
      const bestFor = (path: SweptDiskPath) => {
        let bestOverlapMm = 0;
        for (const run of lapRuns(path)) {
          for (const receiver of receivers) {
            bestOverlapMm = Math.max(bestOverlapMm, straightLapMm(run, receiver));
          }
        }
        return bestOverlapMm;
      };
      const extraIds = new Set(dec.spec.lapExtraIds);
      const participants = extraIds.size
        ? expandRebarSetBars(dec.spec).filter((b) => b.slotId.startsWith("extra:") && extraIds.has(b.slotId.slice(6))).map((b) => b.path)
        : paths;
      const bestOverlapMm = participants.reduce((least, path) => Math.min(least, bestFor(path)), Infinity);
      if (!meetsLapLength(bestOverlapMm, reqLapMm)) {
        emitAt(
          ctx,
          el,
          RC_LINT.lapLength,
          "error",
          [el.id, target.id],
          dec.spec.frame.originMm,
          `Bar mark ${dec.spec.barMark} laps with ${dec.spec.lapWithMark} by only ${detailLengthText(bestOverlapMm, units)}, below the lap screening threshold of ${detailLengthText(reqLapMm, units)}. Verify the design lap.`,
        );
      }
    }
  },
};

export const RC_LINT_RULES: readonly RuleDef[] = [
  RC_MIN_COVER_RULE,
  RC_BAR_OUTSIDE_CONCRETE_RULE,
  RC_PENETRATION_CLASH_RULE,
  RC_BAR_CLASH_CONGESTION_RULE,
  RC_MIN_BEND_RADIUS_RULE,
  RC_LAP_LENGTH_RULE,
];
