import { qty, subtract, to, type Quantity } from "@permitzip/bim-units";
import type { GradingSurface, TinFace } from "./surfaces";

/**
 * Cut and fill between two TIN surfaces, over the ground both of them cover.
 *
 * Method (see `TIN_PRISMOIDAL_VOLUME`): build the plan overlay of the two
 * triangulations by clipping every triangle of one against every triangle of
 * the other. Each piece of that overlay lies in one triangle of each surface,
 * so both are planes there. The signed volume of a triangular prism with a
 * linearly varying height is the plan area times the mean of the three corner
 * height differences:
 *
 *   V = A · (Δz1 + Δz2 + Δz3) / 3
 *
 * Δz is proposed elevation minus existing elevation. Positive is fill (material
 * to place), negative is cut (material to dig). Where Δz changes sign inside
 * one triangle, the triangle is split on the zero contour and the two pieces
 * are totalled separately, so cut and fill are not netted inside one prism.
 *
 * On planar facets this is exact. A fine grid approaches the same number and
 * adds a cell-size error this overlay does not have. Only the plan overlap is
 * counted; ground only one surface covers is reported and adds nothing.
 * Vertical faces have no plan area and add nothing.
 *
 * This is an on-demand calculation, not an edit of the building model. It
 * compares every triangle pair, so it is for a site TIN (see `MAX_TIN_FACES`),
 * not a scan, and it does not walk the rest of the model.
 *
 * Lengths are converted to metres with bim-units before the geometry, and the
 * totals are returned as volume and area quantities.
 */

interface PlanPoint {
  readonly x: number;
  readonly y: number;
}

interface MeshPoint extends PlanPoint {
  readonly z: number;
}

interface Tri {
  readonly a: MeshPoint;
  readonly b: MeshPoint;
  readonly c: MeshPoint;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

interface Totals {
  cut: number;
  fill: number;
  overlap: number;
  facets: number;
}

export interface CutFillResult {
  /** Material to dig, where the existing ground is above the proposed. */
  readonly cut: Quantity<"volume">;
  /** Material to place, where the proposed ground is above the existing. */
  readonly fill: Quantity<"volume">;
  /** Fill minus cut. Positive is net fill (haul in); negative is net cut (haul off). */
  readonly net: Quantity<"volume">;
  /** Plan area both surfaces cover. */
  readonly overlapArea: Quantity<"area">;
  readonly existingArea: Quantity<"area">;
  readonly proposedArea: Quantity<"area">;
  /** Overlay triangles that contributed volume. */
  readonly facetCount: number;
  readonly issues: readonly string[];
}

const AREA_EPS_M2 = 1e-8;
const HEIGHT_EPS_M = 1e-9;

function meshOf(surface: GradingSurface): MeshPoint[] {
  return surface.points.map((p) => ({ x: to(p.easting, "m"), y: to(p.northing, "m"), z: to(p.elevation, "m") }));
}

function spanOf(points: readonly PlanPoint[]): number {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX)) return 1;
  return Math.max(maxX - minX, maxY - minY, 1);
}

function triArea(a: PlanPoint, b: PlanPoint, c: PlanPoint): number {
  return Math.abs((b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y)) * 0.5;
}

function makeTri(a: MeshPoint, b: MeshPoint, c: MeshPoint): Tri {
  const signed = (b.x - a.x) * (c.y - a.y) - (c.x - a.x) * (b.y - a.y);
  const p = signed < 0 ? c : b;
  const q = signed < 0 ? b : c;
  return {
    a,
    b: p,
    c: q,
    minX: Math.min(a.x, p.x, q.x),
    minY: Math.min(a.y, p.y, q.y),
    maxX: Math.max(a.x, p.x, q.x),
    maxY: Math.max(a.y, p.y, q.y),
  };
}

function elevationAt(p: PlanPoint, t: Tri): number {
  const { a, b, c } = t;
  const den = (b.y - c.y) * (a.x - c.x) + (c.x - b.x) * (a.y - c.y);
  if (den === 0) return a.z;
  const u = ((b.y - c.y) * (p.x - c.x) + (c.x - b.x) * (p.y - c.y)) / den;
  const v = ((c.y - a.y) * (p.x - c.x) + (a.x - c.x) * (p.y - c.y)) / den;
  const w = 1 - u - v;
  return u * a.z + v * b.z + w * c.z;
}

function leftOf(p: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}

function segmentIntersect(s: PlanPoint, e: PlanPoint, a: PlanPoint, b: PlanPoint): PlanPoint {
  const dx1 = e.x - s.x;
  const dy1 = e.y - s.y;
  const dx2 = b.x - a.x;
  const dy2 = b.y - a.y;
  const den = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(den) < 1e-18) return e;
  const t = ((a.x - s.x) * dy2 - (a.y - s.y) * dx2) / den;
  const u = Math.min(1, Math.max(0, t));
  return { x: s.x + u * dx1, y: s.y + u * dy1 };
}

/** Read a list at an index this file worked out itself. A miss is a fault here, and must not drop earth from a total. */
function at<T>(list: readonly T[], i: number): T {
  const item = list[i];
  if (item === undefined) throw new Error(`The cut and fill overlay has no item ${i} in a list of ${list.length}.`);
  return item;
}

/** The part of `poly` on the left of the line from `a` to `b`. */
function clipToEdge(poly: readonly PlanPoint[], a: PlanPoint, b: PlanPoint, sideEps: number): PlanPoint[] {
  const next: PlanPoint[] = [];
  const first = poly[0];
  if (!first) return next;
  let s = first;
  for (let j = 1; j <= poly.length; j++) {
    const e = j < poly.length ? at(poly, j) : first;
    const sIn = leftOf(s, a, b) >= -sideEps;
    const eIn = leftOf(e, a, b) >= -sideEps;
    if (eIn) {
      if (!sIn) next.push(segmentIntersect(s, e, a, b));
      next.push(e);
    } else if (sIn) next.push(segmentIntersect(s, e, a, b));
    s = e;
  }
  return next;
}

/** Sutherland–Hodgman: `subject` clipped to the CCW triangle `clip`. */
function clipTriangle(subject: Tri, clip: Tri, sideEps: number, lenEps: number): PlanPoint[] {
  let poly = clipToEdge([subject.a, subject.b, subject.c], clip.a, clip.b, sideEps);
  if (poly.length > 0) poly = clipToEdge(poly, clip.b, clip.c, sideEps);
  if (poly.length > 0) poly = clipToEdge(poly, clip.c, clip.a, sideEps);
  const cleaned: PlanPoint[] = [];
  for (const p of poly) {
    const prev = cleaned[cleaned.length - 1];
    if (prev && Math.hypot(prev.x - p.x, prev.y - p.y) <= lenEps) continue;
    cleaned.push(p);
  }
  const first = cleaned[0];
  const last = cleaned[cleaned.length - 1];
  if (first && last && cleaned.length > 1 && Math.hypot(first.x - last.x, first.y - last.y) <= lenEps) cleaned.pop();
  return cleaned;
}

function prism(a: PlanPoint, b: PlanPoint, c: PlanPoint, ha: number, hb: number, hc: number, totals: Totals): void {
  const area = triArea(a, b, c);
  if (area <= AREA_EPS_M2) return;
  const vol = (area * (ha + hb + hc)) / 3;
  if (vol > 0) totals.fill += vol;
  else totals.cut += -vol;
  totals.overlap += area;
  totals.facets += 1;
}

function lerpZero(p: PlanPoint, hp: number, q: PlanPoint, hq: number): PlanPoint {
  const t = hp / (hp - hq);
  return { x: p.x + t * (q.x - p.x), y: p.y + t * (q.y - p.y) };
}

/** Split at corner `i`, which is on the zero contour, when the other two are on opposite sides of it. */
function splitAtZeroCorner(i: PlanPoint, j: PlanPoint, k: PlanPoint, hj: number, hk: number, totals: Totals): void {
  const c = lerpZero(j, hj, k, hk);
  prism(i, j, c, 0, hj, 0, totals);
  prism(i, c, k, 0, 0, hk, totals);
}

/** Split corner `u` from the next two, `n` and `p`, which are both on the other side of the zero contour. */
function splitOffCorner(u: PlanPoint, n: PlanPoint, p: PlanPoint, hu: number, hn: number, hp: number, totals: Totals): void {
  const cN = lerpZero(u, hu, n, hn);
  const cP = lerpZero(u, hu, p, hp);
  prism(u, cN, cP, hu, 0, 0, totals);
  prism(cN, n, p, 0, hn, hp, totals);
  prism(cN, p, cP, 0, hp, 0, totals);
}

const onContour = (h: number): boolean => !(h > 0 || h < 0);

/** Total the cut and the fill of a triangle that has at least one corner in each. */
function splitSigned(a: PlanPoint, b: PlanPoint, c: PlanPoint, ha: number, hb: number, hc: number, totals: Totals): void {
  if (onContour(ha)) splitAtZeroCorner(a, b, c, hb, hc, totals);
  else if (onContour(hb)) splitAtZeroCorner(b, c, a, hc, ha, totals);
  else if (onContour(hc)) splitAtZeroCorner(c, a, b, ha, hb, totals);
  else if (ha > 0 !== hb > 0 && ha > 0 !== hc > 0) splitOffCorner(a, b, c, ha, hb, hc, totals);
  else if (hb > 0 !== ha > 0 && hb > 0 !== hc > 0) splitOffCorner(b, c, a, hb, hc, ha, totals);
  else splitOffCorner(c, a, b, hc, ha, hb, totals);
}

function addVolume(a: PlanPoint, b: PlanPoint, c: PlanPoint, ha: number, hb: number, hc: number, totals: Totals): void {
  if (triArea(a, b, c) <= AREA_EPS_M2) return;
  const h: [number, number, number] = [Math.abs(ha) <= HEIGHT_EPS_M ? 0 : ha, Math.abs(hb) <= HEIGHT_EPS_M ? 0 : hb, Math.abs(hc) <= HEIGHT_EPS_M ? 0 : hc];
  const pos = h.filter((v) => v > 0).length;
  const neg = h.filter((v) => v < 0).length;
  if (pos === 0 && neg === 0) {
    const area = triArea(a, b, c);
    totals.overlap += area;
    totals.facets += 1;
    return;
  }
  if (neg === 0 || pos === 0) {
    prism(a, b, c, h[0], h[1], h[2], totals);
    return;
  }
  splitSigned(a, b, c, h[0], h[1], h[2], totals);
}

function trianglesOf(points: readonly MeshPoint[], faces: readonly TinFace[], name: string, issues: string[]): { tris: Tri[]; area: number } {
  const tris: Tri[] = [];
  let area = 0;
  let skipped = 0;
  let bad = 0;
  for (const face of faces) {
    const a = points[face.a];
    const b = points[face.b];
    const c = points[face.c];
    if (!a || !b || !c) {
      bad += 1;
      continue;
    }
    const areaM2 = triArea(a, b, c);
    if (areaM2 <= AREA_EPS_M2) {
      skipped += 1;
      continue;
    }
    area += areaM2;
    tris.push(makeTri(a, b, c));
  }
  if (bad > 0) issues.push(`${name} has ${bad} ${bad === 1 ? "triangle that names" : "triangles that name"} a missing point. ${bad === 1 ? "It was" : "They were"} left out.`);
  if (skipped > 0) issues.push(`${name} has ${skipped} ${skipped === 1 ? "triangle" : "triangles"} with no plan area (vertical, or a repeated corner). ${skipped === 1 ? "It adds" : "They add"} no volume.`);
  return { tris, area };
}

function volume(m3: number): Quantity<"volume"> {
  return qty("volume", m3, "m3");
}

function area(m2: number): Quantity<"area"> {
  return qty("area", m2, "m2");
}

/** 2D uniform grid over the overlap bounding box so `cutFillBetween` skips non-overlapping triangle pairs in O(1). */
function buildTriGrid(tris: readonly Tri[], minX: number, minY: number, maxX: number, maxY: number, lenEps: number): {
  readonly cols: number;
  readonly rows: number;
  readonly invW: number;
  readonly invH: number;
  readonly originX: number;
  readonly originY: number;
  readonly buckets: readonly (readonly number[])[];
} {
  const width = Math.max(maxX - minX, 1e-6);
  const height = Math.max(maxY - minY, 1e-6);
  const target = Math.min(64, Math.max(1, Math.round(Math.sqrt(tris.length))));
  const aspect = Math.sqrt(width / height);
  const cols = Math.min(64, Math.max(1, Math.round(target * aspect)));
  const rows = Math.min(64, Math.max(1, Math.round(target / aspect)));
  const invW = cols / width;
  const invH = rows / height;
  const buckets: number[][] = Array.from({ length: cols * rows }, () => []);
  const clampCol = (x: number) => Math.max(0, Math.min(cols - 1, Math.floor((x - minX) * invW)));
  const clampRow = (y: number) => Math.max(0, Math.min(rows - 1, Math.floor((y - minY) * invH)));
  for (let idx = 0; idx < tris.length; idx++) {
    const t = at(tris, idx);
    if (t.maxX < minX - lenEps || t.minX > maxX + lenEps || t.maxY < minY - lenEps || t.minY > maxY + lenEps) continue;
    const c0 = clampCol(t.minX - lenEps);
    const c1 = clampCol(t.maxX + lenEps);
    const r0 = clampRow(t.minY - lenEps);
    const r1 = clampRow(t.maxY + lenEps);
    for (let r = r0; r <= r1; r++) {
      const rowOff = r * cols;
      for (let c = c0; c <= c1; c++) at(buckets, rowOff + c).push(idx);
    }
  }
  return { cols, rows, invW, invH, originX: minX, originY: minY, buckets };
}

function bboxOf(tris: readonly Tri[]): { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const t of tris) {
    if (t.minX < minX) minX = t.minX;
    if (t.minY < minY) minY = t.minY;
    if (t.maxX > maxX) maxX = t.maxX;
    if (t.maxY > maxY) maxY = t.maxY;
  }
  return { minX, minY, maxX, maxY };
}

/**
 * Cut, fill and net between `existing` and `proposed`, on the plan ground
 * both cover. Net is fill minus cut.
 */
export function cutFillBetween(existing: GradingSurface, proposed: GradingSurface): CutFillResult {
  const issues: string[] = [];
  const exPts = meshOf(existing);
  const prPts = meshOf(proposed);
  const ex = trianglesOf(exPts, existing.faces, existing.name, issues);
  const pr = trianglesOf(prPts, proposed.faces, proposed.name, issues);
  const totals: Totals = { cut: 0, fill: 0, overlap: 0, facets: 0 };
  if (ex.tris.length === 0 || pr.tris.length === 0) {
    if (ex.tris.length === 0) issues.push(`${existing.name} has no plan area, so there is nothing to compare.`);
    if (pr.tris.length === 0) issues.push(`${proposed.name} has no plan area, so there is nothing to compare.`);
  } else {
    const span = spanOf([...exPts, ...prPts]);
    const lenEps = span * 1e-10;
    const sideEps = lenEps * span;
    const exBox = bboxOf(ex.tris);
    const prBox = bboxOf(pr.tris);
    const ovMinX = Math.max(exBox.minX, prBox.minX);
    const ovMinY = Math.max(exBox.minY, prBox.minY);
    const ovMaxX = Math.min(exBox.maxX, prBox.maxX);
    const ovMaxY = Math.min(exBox.maxY, prBox.maxY);
    if (ovMaxX >= ovMinX - lenEps && ovMaxY >= ovMinY - lenEps) {
      const grid = buildTriGrid(pr.tris, ovMinX, ovMinY, ovMaxX, ovMaxY, lenEps);
      const seen = new Uint32Array(pr.tris.length);
      let stamp = 0;
      const clampCol = (x: number) => Math.max(0, Math.min(grid.cols - 1, Math.floor((x - grid.originX) * grid.invW)));
      const clampRow = (y: number) => Math.max(0, Math.min(grid.rows - 1, Math.floor((y - grid.originY) * grid.invH)));
      for (const a of ex.tris) {
        if (a.maxX < ovMinX - lenEps || a.minX > ovMaxX + lenEps || a.maxY < ovMinY - lenEps || a.minY > ovMaxY + lenEps) continue;
        stamp += 1;
        if (stamp === 0) {
          seen.fill(0);
          stamp = 1;
        }
        const c0 = clampCol(a.minX - lenEps);
        const c1 = clampCol(a.maxX + lenEps);
        const r0 = clampRow(a.minY - lenEps);
        const r1 = clampRow(a.maxY + lenEps);
        for (let r = r0; r <= r1; r++) {
          const rowOff = r * grid.cols;
          for (let c = c0; c <= c1; c++) {
            for (const bIdx of at(grid.buckets, rowOff + c)) {
              if (seen[bIdx] === stamp) continue;
              seen[bIdx] = stamp;
              const b = at(pr.tris, bIdx);
              if (a.maxX < b.minX - lenEps || b.maxX < a.minX - lenEps || a.maxY < b.minY - lenEps || b.maxY < a.minY - lenEps) continue;
              const poly = clipTriangle(a, b, sideEps, lenEps);
              const p = poly[0];
              if (!p || poly.length < 3) continue;
              for (let i = 1; i < poly.length - 1; i++) {
                const q = at(poly, i);
                const rPt = at(poly, i + 1);
                const dz = (corner: PlanPoint): number => elevationAt(corner, b) - elevationAt(corner, a);
                addVolume(p, q, rPt, dz(p), dz(q), dz(rPt), totals);
              }
            }
          }
        }
      }
    }
    if (totals.overlap <= AREA_EPS_M2 && ex.area > AREA_EPS_M2 && pr.area > AREA_EPS_M2) {
      issues.push(`${existing.name} and ${proposed.name} don't overlap in plan, so the cut and fill are zero. Check that both TINs cover the same ground.`);
    }
  }
  const cut = volume(totals.cut);
  const fill = volume(totals.fill);
  return {
    cut,
    fill,
    net: subtract(fill, cut),
    overlapArea: area(totals.overlap),
    existingArea: area(ex.area),
    proposedArea: area(pr.area),
    facetCount: totals.facets,
    issues,
  };
}
