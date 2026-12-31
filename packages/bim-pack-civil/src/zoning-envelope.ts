import { areaRingsProblem, clipConvexHalfPlane, isConvexRing, isLiveElement, segmentCovered3, signedPolygonArea, stockSizeText, type Vec2 } from "@permitzip/bim-kernel";
import type { ModelState, PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";
import { containsOutline, findBuildable, formatter } from "./site-yield-shared";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";

/**
 * Zoning envelope (#2148, first slice): the buildable footprint a parcel's
 * setbacks leave, derived from the parcel outline. Each parcel edge gets a
 * role (front, side or rear) and is moved inward by that role's setback. The
 * caller states each setback with its source, or takes the feet value stored
 * on the parcel. Nothing is assumed: a role with no setback stated gives
 * `not_checked` with no footprint, and a setback not marked verified gives
 * `not_checked` with the footprint shown.
 *
 * A convex parcel gets an exact footprint: the parcel cut by one line per
 * edge. A concave parcel gets each edge moved in and the corners mitred, and
 * the result says `approximate`: there is no general polygon offset yet.
 *
 * When the parcel has a drawn setback zone (`civil.setback`), the read says
 * whether that zone still fits inside the derived footprint, so a hand-drawn
 * envelope left behind by a changed lot or setback is caught. Writes nothing.
 */

export const ZONING_ENVELOPE_READ_ID = "civil.zoning_envelope";

export const EDGE_ROLES = ["front", "side", "rear"] as const;
export type EdgeRole = (typeof EDGE_ROLES)[number];

const MM_PER_FT = 304.8;
/** Corners and fits within a millimetre count as the same. */
const TOL_MM = 1;

const id = z.string().trim().min(1).max(200);
const source = z.string().trim().min(1).max(240);
const verified = z.boolean().optional();

const setbackSchema = z.union([
  z.strictObject({ valueMm: z.number().finite().min(0).max(1e7), source, verified }),
  z.strictObject({ fromParcel: z.literal(true), source: source.optional(), verified }),
]);

const inputSchema = z.strictObject({
  parcelId: id,
  display: z.enum(["imperial", "metric"]),
  /** One role per parcel edge, in outline order: edge 0 runs from the first point to the second. */
  edges: z.array(z.enum(EDGE_ROLES)).max(500).optional(),
  setbacks: z.strictObject({ front: setbackSchema.optional(), side: setbackSchema.optional(), rear: setbackSchema.optional() }).optional(),
  /** The drawn setback zone to compare. Left out: the one `civil.setback` zone inside the parcel, if there is exactly one. */
  drawnZoneId: id.optional(),
});

export type ZoningEnvelopeInput = z.input<typeof inputSchema>;
/** The same fields with nothing checked yet, as a sheet block stores them. */
export type UncheckedZoningEnvelopeInput = { readonly [K in keyof ZoningEnvelopeInput]: unknown };

export interface ZoningEnvelopeEdge {
  readonly index: number;
  readonly from: Vec2;
  readonly to: Vec2;
  readonly lengthMm: number;
  /** Null when no role was given for this edge. */
  readonly role: EdgeRole | null;
  /** Null when the role's setback is not stated. */
  readonly setbackMm: number | null;
  readonly source: string | null;
  readonly verified: boolean;
}

export interface ZoningEnvelopeDrawn {
  readonly zoneId: string;
  readonly zoneName: string | null;
  readonly areaMm2: number;
  /** matches: the drawn zone is the derived footprint. inside: it fits, with room to spare. outside: it reaches past a setback, so it is stale or wrong. */
  readonly fit: "matches" | "inside" | "outside";
  readonly message: string;
  /** Exact footprints only: each edge the drawn zone comes too close to, and by how much (mm). */
  readonly breaches: readonly { readonly edge: number; readonly role: EdgeRole; readonly overMm: number }[];
}

export interface ZoningEnvelopeResult {
  readonly schema: "civil-zoning-envelope/1";
  readonly parcelId: string;
  readonly parcelName: string | null;
  /** derived: every edge has a role and a verified setback. not_checked: a role or setback is missing (no footprint) or a setback is unverified (footprint shown). blocked: no parcel outline, or the offset can't be worked. */
  readonly state: "derived" | "not_checked" | "blocked";
  /** exact: a convex parcel. approximate: a concave parcel, corners mitred. Null with no footprint. */
  readonly geometry: "exact" | "approximate" | null;
  readonly reasons: readonly string[];
  readonly missing: readonly string[];
  readonly unverified: readonly string[];
  readonly display: "imperial" | "metric";
  readonly parcelAreaMm2: number | null;
  /** The buildable footprint, counter-clockwise, in model coordinates (mm). Empty when the setbacks leave nothing. Null when not worked. */
  readonly footprint: readonly Vec2[] | null;
  readonly footprintAreaMm2: number | null;
  readonly edges: readonly ZoningEnvelopeEdge[];
  readonly drawn: ZoningEnvelopeDrawn | null;
}

type Base = Pick<ZoningEnvelopeResult, "parcelId" | "parcelName" | "display">;

function empty(base: Base, state: ZoningEnvelopeResult["state"], reasons: readonly string[]): ZoningEnvelopeResult {
  return {
    schema: "civil-zoning-envelope/1", ...base, state, geometry: null, reasons, missing: [], unverified: [],
    parcelAreaMm2: null, footprint: null, footprintAreaMm2: null, edges: [], drawn: null,
  };
}

/** Compare the whole boundary both ways. A drawing can split one edge into several. */
function sameFootprint(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  const segments = (ring: readonly Vec2[]) => ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length] ?? p;
    return [[p.x, p.y, 0], [q.x, q.y, 0]] as const;
  });
  const first = segments(a), second = segments(b);
  return first.every(([p, q]) => segmentCovered3(p, q, second, TOL_MM))
    && second.every(([p, q]) => segmentCovered3(p, q, first, TOL_MM));
}

interface Line { readonly a: Vec2; readonly u: Vec2; readonly n: Vec2; readonly d: number }

/** Signed distance of `p` inside the offset line: ≥ 0 keeps the setback. */
const inside = (p: Vec2, l: Line) => (p.x - l.a.x) * l.n.x + (p.y - l.a.y) * l.n.y - l.d;

function dropRepeats(poly: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of poly) {
    const last = out.at(-1);
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > TOL_MM / 10) out.push(p);
  }
  const first = out[0];
  const last = out.at(-1);
  if (out.length > 1 && first && last && Math.hypot(first.x - last.x, first.y - last.y) <= TOL_MM / 10) out.pop();
  return out;
}

const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x;

/** Each edge moved in, corners mitred. Null when the offset folds over itself or collinear edges disagree. */
function mitredOffset(lines: readonly Line[]): Vec2[] | null {
  const n = lines.length;
  const pts: Vec2[] = [];
  for (let k = 0; k < n; k++) {
    const prev = lines[(k - 1 + n) % n] as Line;
    const next = lines[k] as Line;
    const pa = { x: prev.a.x + prev.n.x * prev.d, y: prev.a.y + prev.n.y * prev.d };
    const na = { x: next.a.x + next.n.x * next.d, y: next.a.y + next.n.y * next.d };
    const denom = cross(prev.u, next.u);
    if (Math.abs(denom) < 1e-9) {
      // Collinear neighbours: the same offset line only if the setbacks agree.
      if (Math.abs(prev.d - next.d) > TOL_MM) return null;
      pts.push(na);
      continue;
    }
    const t = cross({ x: na.x - pa.x, y: na.y - pa.y }, next.u) / denom;
    pts.push({ x: pa.x + t * prev.u.x, y: pa.y + t * prev.u.y });
  }
  // Every edge keeps its direction, and no two edges cross.
  for (let k = 0; k < n; k++) {
    const a = pts[k] as Vec2;
    const b = pts[(k + 1) % n] as Vec2;
    const u = (lines[k] as Line).u;
    if ((b.x - a.x) * u.x + (b.y - a.y) * u.y <= 0) return null;
  }
  return areaRingsProblem(pts) ? null : pts;
}

/** Works the buildable footprint for a parcel. Pure: reads zones, writes nothing. */
export function evaluateZoningEnvelope(model: ModelState, input: ZoningEnvelopeInput, scope?: PackReadScope): ZoningEnvelopeResult | { readonly refused: string } {
  return evaluateUncheckedZoningEnvelope(model, input, scope);
}

/** `evaluateZoningEnvelope` for input nothing has checked yet, from a script or a sheet. Refuses a wrong field by name. */
export function evaluateUncheckedZoningEnvelope(model: ModelState, input: unknown, scope?: PackReadScope): ZoningEnvelopeResult | { readonly refused: string } {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { refused: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "Supply a parcel id, a display system, edge roles and setbacks." };
  }
  const request = parsed.data;
  const fmt = formatter(request.display);
  const record = Object.hasOwn(model.elements, request.parcelId) ? model.elements[request.parcelId] : undefined;
  const parcel = isLiveElement(record) ? record : undefined;
  const base: Base = { parcelId: request.parcelId, parcelName: parcel?.kind === "zone" ? (parcel.name || null) : null, display: request.display };
  if (parcel?.kind !== "zone") return empty(base, "blocked", [`No zone "${request.parcelId}" in the script's reads. Add its id to reads.ids or "zone" to reads.kinds.`]);
  if (!isZoneOfCivilClass(parcel, SITE_LAYOUT_CLASS.parcel)) return empty(base, "blocked", [`Zone "${request.parcelId}" is not a parcel (civil.parcel).`]);
  const outline = zoneOutlineOf(parcel);
  if (!outline) return empty(base, "blocked", [`Parcel "${request.parcelId}" has no outline.`]);
  const problem = areaRingsProblem(outline);
  if (problem) return empty(base, "blocked", [`Parcel "${request.parcelId}": ${problem}.`]);
  const area = signedPolygonArea(outline);
  const parcelAreaMm2 = Math.abs(area);
  const n = outline.length;
  const short = outline.findIndex((p, i) => {
    const q = outline[(i + 1) % n] as Vec2;
    return Math.hypot(q.x - p.x, q.y - p.y) < TOL_MM;
  });
  if (Math.abs(area) < TOL_MM * TOL_MM || short >= 0) {
    return { ...empty(base, "blocked", [short >= 0 ? `Parcel "${request.parcelId}" has a zero-length edge (edge ${short}). Clean its outline first.` : `Parcel "${request.parcelId}" has no area.`]), parcelAreaMm2 };
  }
  // The parcel's interior is left of each edge when the outline runs counter-clockwise.
  const turn = area > 0 ? 1 : -1;

  const missing: string[] = [];
  const unverified: string[] = [];
  const roles = request.edges;
  if (roles === undefined) missing.push(`edges (a role for each of the parcel's ${n} edges: front, side or rear)`);
  else if (roles.length !== n) {
    return { ...empty(base, "blocked", [`Parcel "${request.parcelId}" has ${n} edges but ${roles.length} roles were given. Give one role per edge, in outline order, starting with the edge from the first point.`]), parcelAreaMm2 };
  }

  // Each role's setback, with where it came from. A stored parcel value is in feet.
  const stated = new Map<EdgeRole, { readonly mm: number; readonly source: string; readonly verified: boolean }>();
  const used = new Set(roles ?? []);
  const storedKey: Record<EdgeRole, string> = { front: SITE_LAYOUT_PARAM.frontSetbackFt, side: SITE_LAYOUT_PARAM.sideSetbackFt, rear: SITE_LAYOUT_PARAM.rearSetbackFt };
  for (const role of EDGE_ROLES) {
    if (!used.has(role)) continue;
    const s = request.setbacks?.[role];
    if (!s) {
      missing.push(`setbacks.${role} (the ${role} setback, with its source)`);
      continue;
    }
    if ("fromParcel" in s) {
      const ft = parcel.values?.[storedKey[role]];
      if (typeof ft !== "number" || !Number.isFinite(ft * MM_PER_FT) || ft < 0) {
        missing.push(`setbacks.${role} (parcel "${parcel.id}" stores no ${role} setback; set it with civil.setZoningRequirements or state it here)`);
        continue;
      }
      stated.set(role, { mm: ft * MM_PER_FT, source: s.source ?? `Stored on the parcel as ${storedKey[role]} (${parcel.name || parcel.id})`, verified: s.verified === true });
    } else {
      stated.set(role, { mm: s.valueMm, source: s.source, verified: s.verified === true });
    }
    if (s.verified !== true) unverified.push(`${role} setback`);
  }

  const edges: ZoningEnvelopeEdge[] = outline.map((from, index) => {
    const to = outline[(index + 1) % n] as Vec2;
    const role = roles?.[index] ?? null;
    const s = role ? stated.get(role) : undefined;
    return { index, from, to, lengthMm: Math.hypot(to.x - from.x, to.y - from.y), role, setbackMm: s?.mm ?? null, source: s?.source ?? null, verified: s?.verified ?? false };
  });
  const withParcel = { ...base, parcelAreaMm2, edges };
  if (missing.length > 0) {
    return {
      ...empty(base, "not_checked", missing.map((m) => `Missing input: ${m}. Nothing is assumed in its place.`)),
      ...withParcel, missing, unverified,
    };
  }

  const lines: Line[] = edges.map((e) => {
    const u = { x: (e.to.x - e.from.x) / e.lengthMm, y: (e.to.y - e.from.y) / e.lengthMm };
    return { a: e.from, u, n: { x: -u.y * turn, y: u.x * turn }, d: e.setbackMm ?? 0 };
  });
  const convex = isConvexRing(outline);

  let footprint: Vec2[];
  const reasons: string[] = [];
  if (convex) {
    footprint = lines.reduce<Vec2[]>((poly, l) => (poly.length < 3 ? poly : dropRepeats(clipConvexHalfPlane(poly, (p) => inside(p, l)))), [...outline]);
    if (footprint.length < 3 || Math.abs(signedPolygonArea(footprint)) < 1e-9) footprint = [];
  } else {
    const mitred = mitredOffset(lines);
    if (!mitred) {
      return {
        ...empty(base, "blocked", ["This parcel is concave and its setbacks fold the offset over itself, or two edges in a line have different setbacks. The general polygon offset this needs is not built yet."]),
        ...withParcel, missing, unverified,
      };
    }
    footprint = mitred;
    reasons.push("Approximate: the parcel is concave, so each edge is moved in and the corners mitred. Check the footprint near the inside corners.");
  }
  if (turn < 0) footprint.reverse();
  const footprintAreaMm2 = footprint.length >= 3 ? Math.abs(signedPolygonArea(footprint)) : 0;
  if (footprint.length === 0) reasons.push("The setbacks leave no buildable footprint on this parcel.");

  // The drawn setback zone, if any: does it still fit what the setbacks allow?
  let drawn: ZoningEnvelopeDrawn | null = null;
  const named = request.drawnZoneId !== undefined;
  const found = named || scope?.holdsAll("zone") ? findBuildable(model, outline, { buildableZoneId: request.drawnZoneId }, scope) : null;
  if (found && "error" in found) {
    if (named) return { ...empty(base, "blocked", [found.error as string]), ...withParcel, missing, unverified };
  } else if (found) {
    const drawnArea = Math.abs(signedPolygonArea(found.outline));
    const zoneName = found.zone.name || null;
    const label = zoneName ?? found.zone.id;
    if (convex) {
      // A drawn outline sits inside a convex footprint when each of its corners keeps every setback.
      const breaches = lines.flatMap((l, edge) => {
        const worst = found.outline.reduce((min, p) => Math.min(min, inside(p, l)), Infinity);
        const role = edges[edge]?.role;
        return worst < -TOL_MM && role ? [{ edge, role, overMm: -worst }] : [];
      });
      // A narrow notch may remove very little area but still miss a whole piece of the boundary.
      const matches = !breaches.length && footprint.length >= 3 && sameFootprint(footprint, found.outline);
      const fit = breaches.length > 0 ? "outside" : matches ? "matches" : "inside";
      const message = fit === "matches"
        ? `The drawn setback zone ${label} matches the derived footprint.`
        : fit === "inside"
          ? `The drawn setback zone ${label} fits inside the derived footprint, ${fmt.area(footprintAreaMm2 - drawnArea)} smaller.`
          : `The drawn setback zone ${label} reaches past ${breaches.map((b) => `the ${b.role} setback on edge ${b.edge} by ${b.overMm < (request.display === "metric" ? 5 : MM_PER_FT / 20) ? stockSizeText(b.overMm, request.display) : fmt.length(b.overMm)}`).join(", ")}. It is stale or drawn wrong.`;
      drawn = { zoneId: found.zone.id, zoneName, areaMm2: drawnArea, fit, message, breaches };
    } else {
      const fits = footprint.length >= 3 && containsOutline(footprint, found.outline);
      const fit = sameFootprint(footprint, found.outline) ? "matches" : fits ? "inside" : "outside";
      const message = fit === "matches"
        ? `The drawn setback zone ${label} matches the approximate footprint.`
        : fit === "inside"
          ? `The drawn setback zone ${label} fits inside the approximate footprint.`
          : `The drawn setback zone ${label} reaches outside the approximate footprint. Check it near the inside corners.`;
      drawn = { zoneId: found.zone.id, zoneName, areaMm2: drawnArea, fit, message, breaches: [] };
    }
  }

  if (unverified.length > 0) reasons.unshift(`Unverified: ${unverified.join(", ")}. The footprint follows from the stated setbacks; confirm them against the zoning code before relying on it.`);
  return {
    schema: "civil-zoning-envelope/1", ...withParcel,
    state: unverified.length > 0 ? "not_checked" : "derived",
    geometry: convex ? "exact" : "approximate",
    reasons, missing, unverified, footprint, footprintAreaMm2, drawn,
  };
}

export const CIVIL_ZONING_ENVELOPE_READ = {
  id: ZONING_ENVELOPE_READ_ID,
  label: "Derive a parcel's buildable footprint from a setback per edge, and check a drawn setback zone against it",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateUncheckedZoningEnvelope(model, input, scope);
  },
} satisfies PackReadDef;
