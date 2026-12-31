import { areaRingsProblem, clipConvexHalfPlane, isConvexRing, isLiveElement, segmentCovered3, signedPolygonArea, stockSizeText, type Vec2, type Zone } from "@permitzip/bim-kernel";
import { BASIS_NOT_RECORDED, basisInputOf, basisInputsOf, basisTable, basisWordsOf, rollupBasis, valueBasisProblem, valueBasisSchema, type BasisInput, type BasisRollup, type ValueBasis } from "@permitzip/bim-kernel/basis";
import type { ModelState, PackReadDef, PackReadScope } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";
import { containsOutline, findBuildable, formatter } from "./site-yield-shared";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";

/**
 * Zoning envelope (#2148, slices 1 & 2): the buildable footprint and 3D prism
 * a parcel's setbacks and height cap leave, derived from the parcel outline.
 * Each parcel edge gets a role (front, side or rear) and is moved inward by
 * that role's setback. Typed controls (setbacks, height cap with explicit
 * measurement basis/datum, max lot coverage, and max FAR) each carry their
 * value, source, and verified state. Nothing is assumed: an unset control
 * reports `not_set` (never a default), a missing required setback gives
 * `not_checked` with no footprint, and an unverified control keeps the result
 * `not_checked` (never `pass`).
 *
 * A convex parcel gets an exact footprint: the parcel cut by one line per
 * edge. A concave parcel gets each edge moved in and the corners mitred, and
 * the result says `approximate: true`: there is no general polygon offset yet.
 *
 * When a `heightCap` is supplied, the buildable footprint is extruded to a 3D
 * envelope prism (`envelope3d`) with `baseElevationMm`, `topElevationMm`,
 * `heightCapMm`, `maxEnvelopeVolumeM3`, and boundary rings/side faces.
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
export const ZONING_TOL_MM = 1;

const id = z.string().trim().min(1).max(200);
const source = z.string().trim().min(1).max(240);
const heightBasisSchema = z.string().trim().min(1).max(160);
const verified = z.boolean().optional();

export const setbackControlSchema = z.union([
  z.strictObject({ valueMm: z.number().finite().min(0).max(1e7), source, verified, valueBasis: valueBasisSchema.optional() }),
  z.strictObject({ fromParcel: z.literal(true), source: source.optional(), verified }),
]);

export const heightCapControlSchema = z.union([
  z.strictObject({ valueMm: z.number().finite().positive().max(1e7), basis: heightBasisSchema, source, verified, valueBasis: valueBasisSchema.optional() }),
  z.strictObject({ fromParcel: z.literal(true), basis: heightBasisSchema.optional(), source: source.optional(), verified }),
  z.strictObject({ none: z.literal(true), source, verified, valueBasis: valueBasisSchema.optional() }),
]);

export const maxFarControlSchema = z.union([
  z.strictObject({ value: z.number().finite().positive().max(1000), source, verified, valueBasis: valueBasisSchema.optional() }),
  z.strictObject({ fromParcel: z.literal(true), source: source.optional(), verified }),
  z.strictObject({ none: z.literal(true), source, verified, valueBasis: valueBasisSchema.optional() }),
]);

export const maxLotCoverageControlSchema = z.union([
  z.strictObject({ value: z.number().finite().gt(0).max(100), source, verified, valueBasis: valueBasisSchema.optional() }),
  z.strictObject({ fromParcel: z.literal(true), source: source.optional(), verified }),
  z.strictObject({ none: z.literal(true), source, verified, valueBasis: valueBasisSchema.optional() }),
]);

export const zoningEnvelopeInputSchema = z.strictObject({
  parcelId: id,
  display: z.enum(["imperial", "metric"]),
  /** One role per parcel edge, in outline order: edge 0 runs from the first point to the second. */
  edges: z.array(z.enum(EDGE_ROLES)).max(500).readonly().optional(),
  setbacks: z.strictObject({
    front: setbackControlSchema.optional(),
    side: setbackControlSchema.optional(),
    rear: setbackControlSchema.optional(),
  }).optional(),
  /** Optional height cap with explicit measurement basis/datum (e.g. "grade", "datum", or ordinance text). */
  heightCap: heightCapControlSchema.optional(),
  /** Optional base elevation in model coordinates (mm) for the 3D envelope. Defaults to the parcel's level elevation or 0. */
  baseElevationMm: z.number().finite().min(-1e6).max(1e7).optional(),
  /** Optional maximum Floor Area Ratio control. */
  maxFar: maxFarControlSchema.optional(),
  /** Optional maximum lot coverage percentage (0 < value ≤ 100). */
  maxLotCoverage: maxLotCoverageControlSchema.optional(),
  /** Optional deed/plat recorded lot area in mm²; if omitted, reads `civil.recorded_lot_area_mm2` from the parcel if stored. */
  recordedLotAreaMm2: z.number().finite().positive().max(1e15).optional(),
  /** Which lot area ratio checks use: "recorded" (default when recorded area exists) or "drawn". */
  lotAreaBasis: z.enum(["recorded", "drawn"]).optional(),
  /** The drawn setback zone to compare. Left out: the one `civil.setback` zone inside the parcel, if there is exactly one. */
  drawnZoneId: id.optional(),
});

export type ZoningEnvelopeInput = z.input<typeof zoningEnvelopeInputSchema>;
/** The same fields with nothing checked yet, as a sheet block stores them. */
export type UncheckedZoningEnvelopeInput = { readonly [K in keyof ZoningEnvelopeInput]: unknown };

export type ZoningControlStatus = "verified" | "unverified" | "not_set" | "none";

export interface ZoningControlSummary {
  readonly control: "setbacks" | "height" | "coverage" | "far";
  readonly label: string;
  readonly limit: string;
  /** Numeric limit when applicable (mm for height, % for coverage, ratio for FAR, null for setbacks/none/not_set). */
  readonly numericLimit: number | null;
  /** Height measurement basis/datum when control is "height", otherwise null. */
  readonly basis: string | null;
  readonly source: string | null;
  readonly verified: boolean;
  readonly status: ZoningControlStatus;
  /** Shared `ValueBasis` recorded for this control (or weakest across setback roles), null when not recorded. */
  readonly valueBasis: ValueBasis | null;
  /** Rung label ("Assumed", "Measured"), unknown rung id as stored, or "not recorded". */
  readonly valueBasisWords: string;
}

export interface ZoningLotAreaInfo {
  readonly drawnMm2: number | null;
  readonly recordedMm2: number | null;
  readonly usedMm2: number | null;
  readonly basis: "recorded" | "drawn";
  readonly basisNote: string;
}

export interface EnvelopePoint3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

export interface ZoningEnvelope3D {
  readonly baseElevationMm: number;
  readonly topElevationMm: number;
  readonly heightCapMm: number;
  readonly heightBasis: string;
  readonly baseElevationSource: string;
  readonly maxEnvelopeVolumeMm3: number;
  readonly maxEnvelopeVolumeM3: number;
  readonly approximate: boolean;
  /** Extruded 3D prism geometry in model coordinates (mm): bottom ring, top ring, and vertical side quads. */
  readonly prism: {
    readonly bottomRing: readonly EnvelopePoint3[];
    readonly topRing: readonly EnvelopePoint3[];
    readonly sideFaces: readonly (readonly [EnvelopePoint3, EnvelopePoint3, EnvelopePoint3, EnvelopePoint3])[];
  };
}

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
  /** Shared `ValueBasis` for this edge's setback control, null when not recorded. */
  readonly valueBasis: ValueBasis | null;
  readonly valueBasisWords: string;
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
  /** derived: every edge has a role and every supplied control is verified. not_checked: a required input is missing or a supplied control is unverified. blocked: no parcel outline, or the offset can't be worked. */
  readonly state: "derived" | "not_checked" | "blocked";
  /** exact: a convex parcel. approximate: a concave parcel, corners mitred. Null with no footprint. */
  readonly geometry: "exact" | "approximate" | null;
  /** True whenever the derived footprint/envelope is approximate (concave parcel). */
  readonly approximate: boolean;
  readonly reasons: readonly string[];
  readonly missing: readonly string[];
  readonly unverified: readonly string[];
  readonly display: "imperial" | "metric";
  readonly parcelAreaMm2: number | null;
  /** Drawn and recorded lot areas, plus which one ratio checks use. */
  readonly lotArea: ZoningLotAreaInfo;
  /** The buildable footprint, counter-clockwise, in model coordinates (mm). Empty when the setbacks leave nothing. Null when not worked. */
  readonly footprint: readonly Vec2[] | null;
  readonly footprintAreaMm2: number | null;
  /** 3D buildable envelope prism when a height cap is supplied and the footprint is non-empty; null otherwise. */
  readonly envelope3d: ZoningEnvelope3D | null;
  readonly edges: readonly ZoningEnvelopeEdge[];
  /** Typed control summaries for setbacks, height cap, lot coverage, and FAR (unset controls report status "not_set"). */
  readonly controls: readonly ZoningControlSummary[];
  /** Shared `ValueBasis` rollup across all resolved zoning controls used in this envelope. */
  readonly basisSummary: BasisRollup;
  readonly drawn: ZoningEnvelopeDrawn | null;
}

type Base = Pick<ZoningEnvelopeResult, "parcelId" | "parcelName" | "display">;

function empty(base: Base, state: ZoningEnvelopeResult["state"], reasons: readonly string[]): ZoningEnvelopeResult {
  return {
    schema: "civil-zoning-envelope/1", ...base, state, geometry: null, approximate: false, reasons, missing: [], unverified: [],
    parcelAreaMm2: null,
    lotArea: { drawnMm2: null, recordedMm2: null, usedMm2: null, basis: "drawn", basisNote: "No parcel area available." },
    footprint: null, footprintAreaMm2: null, envelope3d: null, edges: [], controls: [], basisSummary: rollupBasis([]), drawn: null,
  };
}

/** Pick the weakest recorded `ValueBasis` among `bases` using the active basis table (null when none recorded). */
function weakestRecordedBasis(bases: readonly (ValueBasis | null)[]): ValueBasis | null {
  const table = basisTable();
  let best: { basis: ValueBasis; order: number } | null = null;
  let fallback: ValueBasis | null = null;
  for (const b of bases) {
    if (!b) continue;
    const row = table.row(b.maturity);
    if (!row) {
      if (!fallback) fallback = b;
      continue;
    }
    if (!best || row.order < best.order) best = { basis: b, order: row.order };
  }
  return best?.basis ?? fallback;
}

/** Resolve parcel-stored basis inputs for one parameter key and return both the raw inputs and weakest effective basis. */
function parcelControlBasis(parcel: Zone, paramKey: string): { readonly inputs: readonly BasisInput[]; readonly basis: ValueBasis | null; readonly words: string } {
  const inputs = basisInputsOf(parcel, paramKey);
  const basis = weakestRecordedBasis(inputs.map((i) => i.basis));
  return { inputs, basis, words: basisWordsOf(basis) };
}

/** Validate any inline `valueBasis` fields against the active pack set's registered rungs and known sources. */
function inlineValueBasisProblem(request: z.infer<typeof zoningEnvelopeInputSchema>): string | null {
  for (const role of EDGE_ROLES) {
    const s = request.setbacks?.[role];
    if (s && "valueBasis" in s && s.valueBasis !== undefined) {
      const problem = valueBasisProblem(s.valueBasis);
      if (problem) return `setbacks.${role}.valueBasis: ${problem}`;
    }
  }
  if (request.heightCap && "valueBasis" in request.heightCap && request.heightCap.valueBasis !== undefined) {
    const problem = valueBasisProblem(request.heightCap.valueBasis);
    if (problem) return `heightCap.valueBasis: ${problem}`;
  }
  if (request.maxLotCoverage && "valueBasis" in request.maxLotCoverage && request.maxLotCoverage.valueBasis !== undefined) {
    const problem = valueBasisProblem(request.maxLotCoverage.valueBasis);
    if (problem) return `maxLotCoverage.valueBasis: ${problem}`;
  }
  if (request.maxFar && "valueBasis" in request.maxFar && request.maxFar.valueBasis !== undefined) {
    const problem = valueBasisProblem(request.maxFar.valueBasis);
    if (problem) return `maxFar.valueBasis: ${problem}`;
  }
  return null;
}

/** Compare the whole boundary both ways. A drawing can split one edge into several. */
function sameFootprint(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  const segments = (ring: readonly Vec2[]) => ring.map((p, i) => {
    const q = ring[(i + 1) % ring.length] ?? p;
    return [[p.x, p.y, 0], [q.x, q.y, 0]] as const;
  });
  const first = segments(a), second = segments(b);
  return first.every(([p, q]) => segmentCovered3(p, q, second, ZONING_TOL_MM))
    && second.every(([p, q]) => segmentCovered3(p, q, first, ZONING_TOL_MM));
}

export interface OffsetLine { readonly a: Vec2; readonly u: Vec2; readonly n: Vec2; readonly d: number }

/** Signed distance of `p` inside the offset line: ≥ 0 keeps the setback. */
export const distanceInsideLine = (p: Vec2, l: OffsetLine) => (p.x - l.a.x) * l.n.x + (p.y - l.a.y) * l.n.y - l.d;

function dropRepeats(poly: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  for (const p of poly) {
    const last = out.at(-1);
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > ZONING_TOL_MM / 10) out.push(p);
  }
  const first = out[0];
  const last = out.at(-1);
  if (out.length > 1 && first && last && Math.hypot(first.x - last.x, first.y - last.y) <= ZONING_TOL_MM / 10) out.pop();
  return out;
}

const cross = (a: Vec2, b: Vec2) => a.x * b.y - a.y * b.x;

/** Each edge moved in, corners mitred. Null when the offset folds over itself or collinear edges disagree. */
function mitredOffset(lines: readonly OffsetLine[]): Vec2[] | null {
  const n = lines.length;
  const pts: Vec2[] = [];
  for (let k = 0; k < n; k++) {
    const prev = lines[(k - 1 + n) % n] as OffsetLine;
    const next = lines[k] as OffsetLine;
    const pa = { x: prev.a.x + prev.n.x * prev.d, y: prev.a.y + prev.n.y * prev.d };
    const na = { x: next.a.x + next.n.x * next.d, y: next.a.y + next.n.y * next.d };
    const denom = cross(prev.u, next.u);
    if (Math.abs(denom) < 1e-9) {
      // Collinear neighbours: the same offset line only if the setbacks agree.
      if (Math.abs(prev.d - next.d) > ZONING_TOL_MM) return null;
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
    const u = (lines[k] as OffsetLine).u;
    if ((b.x - a.x) * u.x + (b.y - a.y) * u.y <= 0) return null;
  }
  return areaRingsProblem(pts) ? null : pts;
}

/** Reads a stored setback from a parcel: prefers exact unit-neutral mm, falls back to legacy ft. */
function readParcelSetbackMm(parcel: Zone, role: EdgeRole): { readonly mm: number; readonly paramKey: string } | null {
  const mmKey: Record<EdgeRole, string> = {
    front: SITE_LAYOUT_PARAM.frontSetbackMm,
    side: SITE_LAYOUT_PARAM.sideSetbackMm,
    rear: SITE_LAYOUT_PARAM.rearSetbackMm,
  };
  const ftKey: Record<EdgeRole, string> = {
    front: SITE_LAYOUT_PARAM.frontSetbackFt,
    side: SITE_LAYOUT_PARAM.sideSetbackFt,
    rear: SITE_LAYOUT_PARAM.rearSetbackFt,
  };
  const mm = parcel.values?.[mmKey[role]];
  if (typeof mm === "number" && Number.isFinite(mm) && mm >= 0) {
    return { mm, paramKey: mmKey[role] };
  }
  const ft = parcel.values?.[ftKey[role]];
  if (typeof ft === "number" && Number.isFinite(ft * MM_PER_FT) && ft >= 0) {
    return { mm: ft * MM_PER_FT, paramKey: ftKey[role] };
  }
  return null;
}

function parcelBaseElevation(model: ModelState, parcel: Zone, explicitBaseMm: number | undefined): { readonly mm: number; readonly source: string } {
  if (explicitBaseMm !== undefined) return { mm: explicitBaseMm, source: "Supplied base elevation" };
  const levelId = parcel.bounds && "levelId" in parcel.bounds ? parcel.bounds.levelId : undefined;
  const level = levelId ? model.elements[levelId] : undefined;
  if (level?.kind === "level" && isLiveElement(level) && Number.isFinite(level.elevationMm)) {
    return { mm: level.elevationMm, source: `Parcel level "${level.name || level.id}" elevation` };
  }
  return { mm: 0, source: "Project zero (parcel has no level elevation)" };
}

function buildPrism(footprint: readonly Vec2[], baseZ: number, topZ: number): ZoningEnvelope3D["prism"] {
  const bottomRing: EnvelopePoint3[] = footprint.map((p) => ({ x: p.x, y: p.y, z: baseZ }));
  const topRing: EnvelopePoint3[] = footprint.map((p) => ({ x: p.x, y: p.y, z: topZ }));
  const n = footprint.length;
  const sideFaces: (readonly [EnvelopePoint3, EnvelopePoint3, EnvelopePoint3, EnvelopePoint3])[] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    sideFaces.push([bottomRing[i] as EnvelopePoint3, bottomRing[j] as EnvelopePoint3, topRing[j] as EnvelopePoint3, topRing[i] as EnvelopePoint3]);
  }
  return { bottomRing, topRing, sideFaces };
}

/** Works the buildable footprint and optional 3D envelope for a parcel. Pure: reads zones & levels, writes nothing. */
export function evaluateZoningEnvelope(model: ModelState, input: ZoningEnvelopeInput, scope?: PackReadScope): ZoningEnvelopeResult | { readonly refused: string } {
  return evaluateUncheckedZoningEnvelope(model, input, scope);
}

/** `evaluateZoningEnvelope` for input nothing has checked yet, from a script or a sheet. Refuses a wrong field by name. */
export function evaluateUncheckedZoningEnvelope(model: ModelState, input: unknown, scope?: PackReadScope): ZoningEnvelopeResult | { readonly refused: string } {
  const parsed = zoningEnvelopeInputSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { refused: issue ? `${issue.path.join(".") || "input"}: ${issue.message}` : "Supply a parcel id, a display system, edge roles and setbacks." };
  }
  const request = parsed.data;
  const basisIssue = inlineValueBasisProblem(request);
  if (basisIssue) return { refused: basisIssue };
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
    return Math.hypot(q.x - p.x, q.y - p.y) < ZONING_TOL_MM;
  });
  if (Math.abs(area) < ZONING_TOL_MM * ZONING_TOL_MM || short >= 0) {
    return { ...empty(base, "blocked", [short >= 0 ? `Parcel "${request.parcelId}" has a zero-length edge (edge ${short}). Clean its outline first.` : `Parcel "${request.parcelId}" has no area.`]), parcelAreaMm2 };
  }
  // The parcel's interior is left of each edge when the outline runs counter-clockwise.
  const turn = area > 0 ? 1 : -1;

  // Lot area basis: recorded (deed/plat) vs drawn outline. Never silently conflate them.
  const storedRecorded = parcel.values?.[SITE_LAYOUT_PARAM.recordedLotAreaMm2];
  const recordedMm2 = request.recordedLotAreaMm2 ?? (typeof storedRecorded === "number" && Number.isFinite(storedRecorded) && storedRecorded > 0 ? storedRecorded : null);
  if (request.lotAreaBasis === "recorded" && recordedMm2 === null) {
    return {
      ...empty(base, "blocked", [`lotAreaBasis is "recorded", but no recorded lot area was supplied or stored on parcel "${parcel.id}" (${SITE_LAYOUT_PARAM.recordedLotAreaMm2}).`]),
      parcelAreaMm2,
      lotArea: { drawnMm2: parcelAreaMm2, recordedMm2: null, usedMm2: null, basis: "recorded", basisNote: "Recorded lot area requested, but none is stored or supplied." },
    };
  }
  const lotAreaBasis: "recorded" | "drawn" = request.lotAreaBasis ?? (recordedMm2 !== null ? "recorded" : "drawn");
  const usedLotAreaMm2 = lotAreaBasis === "recorded" && recordedMm2 !== null ? recordedMm2 : parcelAreaMm2;
  const lotArea: ZoningLotAreaInfo = {
    drawnMm2: parcelAreaMm2,
    recordedMm2,
    usedMm2: usedLotAreaMm2,
    basis: lotAreaBasis,
    basisNote: lotAreaBasis === "recorded"
      ? `Ratios use recorded lot area (${fmt.area(usedLotAreaMm2)}; drawn outline is ${fmt.area(parcelAreaMm2)}).`
      : recordedMm2 !== null
        ? `Ratios use drawn lot area (${fmt.area(parcelAreaMm2)}; recorded lot area is ${fmt.area(recordedMm2)}).`
        : `Ratios use drawn lot area (${fmt.area(parcelAreaMm2)}; no recorded lot area supplied).`,
  };

  const missing: string[] = [];
  const unverified: string[] = [];
  const roles = request.edges;
  if (roles === undefined) missing.push(`edges (a role for each of the parcel's ${n} edges: front, side or rear)`);
  else if (roles.length !== n) {
    return { ...empty(base, "blocked", [`Parcel "${request.parcelId}" has ${n} edges but ${roles.length} roles were given. Give one role per edge, in outline order, starting with the edge from the first point.`]), parcelAreaMm2, lotArea };
  }

  const basisInputMap = new Map<string, BasisInput>();
  const recordBasisInputs = (rows: readonly BasisInput[]) => {
    for (const row of rows) {
      const k = JSON.stringify([row.elementId, row.key ?? null, row.from === "value"]);
      if (!basisInputMap.has(k)) basisInputMap.set(k, row);
    }
  };

  // 1. Setbacks per role (prefer exact mm stored on parcel, fall back to legacy ft).
  const stated = new Map<EdgeRole, { readonly mm: number; readonly source: string; readonly verified: boolean; readonly valueBasis: ValueBasis | null; readonly valueBasisWords: string }>();
  const used = new Set(roles ?? []);
  for (const role of EDGE_ROLES) {
    if (!used.has(role)) continue;
    const s = request.setbacks?.[role];
    if (!s) {
      missing.push(`setbacks.${role} (the ${role} setback, with its source)`);
      continue;
    }
    if ("fromParcel" in s) {
      const stored = readParcelSetbackMm(parcel, role);
      if (!stored) {
        missing.push(`setbacks.${role} (parcel "${parcel.id}" stores no ${role} setback; set it with civil.setZoningRequirements or state it here)`);
        continue;
      }
      const b = parcelControlBasis(parcel, stored.paramKey);
      recordBasisInputs(b.inputs);
      stated.set(role, { mm: stored.mm, source: s.source ?? `Stored on the parcel as ${stored.paramKey} (${parcel.name || parcel.id})`, verified: s.verified === true, valueBasis: b.basis, valueBasisWords: b.words });
    } else {
      const vb = s.valueBasis ?? null;
      const input = basisInputOf({ elementId: parcel.id, key: `setbacks.${role}`, kind: "zone" }, vb);
      recordBasisInputs([input]);
      stated.set(role, { mm: s.valueMm, source: s.source, verified: s.verified === true, valueBasis: vb, valueBasisWords: input.words });
    }
    if (s.verified !== true) unverified.push(`${role} setback`);
  }

  const edges: ZoningEnvelopeEdge[] = outline.map((from, index) => {
    const to = outline[(index + 1) % n] as Vec2;
    const role = roles?.[index] ?? null;
    const s = role ? stated.get(role) : undefined;
    return {
      index, from, to, lengthMm: Math.hypot(to.x - from.x, to.y - from.y), role,
      setbackMm: s?.mm ?? null, source: s?.source ?? null, verified: s?.verified ?? false,
      valueBasis: s?.valueBasis ?? null, valueBasisWords: s?.valueBasisWords ?? BASIS_NOT_RECORDED,
    };
  });

  // 2. Typed bulk controls: heightCap, maxLotCoverage, maxFar (never silently defaulted).
  const controls: ZoningControlSummary[] = [];
  const setbacksMissing = missing.length > 0;
  const setbacksUnverified = [...stated.values()].some((s) => !s.verified);
  const setbackRolesText = [...stated.entries()].map(([role, s]) => `${role} ${fmt.length(s.mm)}`).join(", ");
  const setbackSources = [...new Set([...stated.values()].map((s) => s.source))];
  const setbackBasis = setbacksMissing ? null : weakestRecordedBasis([...stated.values()].map((s) => s.valueBasis));
  controls.push({
    control: "setbacks",
    label: "Setbacks",
    limit: setbacksMissing ? "not set" : setbackRolesText,
    numericLimit: null,
    basis: null,
    source: setbacksMissing ? null : setbackSources.join("; "),
    verified: !setbacksMissing && !setbacksUnverified,
    status: setbacksMissing ? "not_set" : setbacksUnverified ? "unverified" : "verified",
    valueBasis: setbackBasis,
    valueBasisWords: basisWordsOf(setbackBasis),
  });

  let heightCapMm: number | null = null;
  let heightBasis: string | null = null;
  const hc = request.heightCap;
  if (!hc) {
    controls.push({ control: "height", label: "Height cap", limit: "not set", numericLimit: null, basis: null, source: null, verified: false, status: "not_set", valueBasis: null, valueBasisWords: BASIS_NOT_RECORDED });
  } else if ("none" in hc) {
    const isVerified = hc.verified === true;
    if (!isVerified) unverified.push("height cap");
    const vb = hc.valueBasis ?? null;
    const input = basisInputOf({ elementId: parcel.id, key: "heightCap", kind: "zone" }, vb);
    recordBasisInputs([input]);
    controls.push({ control: "height", label: "Height cap", limit: "none applies", numericLimit: null, basis: null, source: hc.source, verified: isVerified, status: isVerified ? "none" : "unverified", valueBasis: vb, valueBasisWords: input.words });
  } else if ("fromParcel" in hc) {
    const storedMm = parcel.values?.[SITE_LAYOUT_PARAM.heightCapMm];
    const storedBasis = parcel.values?.[SITE_LAYOUT_PARAM.heightCapBasis];
    const resolvedBasis = hc.basis ?? (typeof storedBasis === "string" && storedBasis.trim() !== "" ? storedBasis.trim() : null);
    if (typeof storedMm !== "number" || !Number.isFinite(storedMm) || storedMm <= 0) {
      missing.push(`heightCap (parcel "${parcel.id}" stores no height cap; set it with civil.setZoningRequirements or state it here)`);
      controls.push({ control: "height", label: "Height cap", limit: "not set", numericLimit: null, basis: resolvedBasis, source: null, verified: false, status: "not_set", valueBasis: null, valueBasisWords: BASIS_NOT_RECORDED });
    } else if (!resolvedBasis) {
      missing.push(`heightCap.basis (parcel "${parcel.id}" stores no height measurement basis; state "grade", "datum", or the ordinance basis)`);
      controls.push({ control: "height", label: "Height cap", limit: "not set", numericLimit: null, basis: null, source: null, verified: false, status: "not_set", valueBasis: null, valueBasisWords: BASIS_NOT_RECORDED });
    } else {
      heightCapMm = storedMm;
      heightBasis = resolvedBasis;
      const isVerified = hc.verified === true;
      if (!isVerified) unverified.push("height cap");
      const b = parcelControlBasis(parcel, SITE_LAYOUT_PARAM.heightCapMm);
      recordBasisInputs(b.inputs);
      const src = hc.source ?? `Stored on the parcel as ${SITE_LAYOUT_PARAM.heightCapMm} (${parcel.name || parcel.id})`;
      controls.push({ control: "height", label: "Height cap", limit: `${fmt.length(storedMm)} (${resolvedBasis})`, numericLimit: storedMm, basis: resolvedBasis, source: src, verified: isVerified, status: isVerified ? "verified" : "unverified", valueBasis: b.basis, valueBasisWords: b.words });
    }
  } else {
    heightCapMm = hc.valueMm;
    heightBasis = hc.basis;
    const isVerified = hc.verified === true;
    if (!isVerified) unverified.push("height cap");
    const vb = hc.valueBasis ?? null;
    const input = basisInputOf({ elementId: parcel.id, key: "heightCap", kind: "zone" }, vb);
    recordBasisInputs([input]);
    controls.push({ control: "height", label: "Height cap", limit: `${fmt.length(hc.valueMm)} (${hc.basis})`, numericLimit: hc.valueMm, basis: hc.basis, source: hc.source, verified: isVerified, status: isVerified ? "verified" : "unverified", valueBasis: vb, valueBasisWords: input.words });
  }

  const cov = request.maxLotCoverage;
  if (!cov) {
    controls.push({ control: "coverage", label: "Lot coverage", limit: "not set", numericLimit: null, basis: null, source: null, verified: false, status: "not_set", valueBasis: null, valueBasisWords: BASIS_NOT_RECORDED });
  } else if ("none" in cov) {
    const isVerified = cov.verified === true;
    if (!isVerified) unverified.push("lot coverage limit");
    const vb = cov.valueBasis ?? null;
    const input = basisInputOf({ elementId: parcel.id, key: "maxLotCoverage", kind: "zone" }, vb);
    recordBasisInputs([input]);
    controls.push({ control: "coverage", label: "Lot coverage", limit: "none applies", numericLimit: null, basis: null, source: cov.source, verified: isVerified, status: isVerified ? "none" : "unverified", valueBasis: vb, valueBasisWords: input.words });
  } else if ("fromParcel" in cov) {
    const storedPct = parcel.values?.[SITE_LAYOUT_PARAM.maxLotCoveragePct];
    if (typeof storedPct !== "number" || !Number.isFinite(storedPct) || storedPct <= 0 || storedPct > 100) {
      missing.push(`maxLotCoverage (parcel "${parcel.id}" stores no lot coverage limit; set it with civil.setZoningRequirements or state it here)`);
      controls.push({ control: "coverage", label: "Lot coverage", limit: "not set", numericLimit: null, basis: null, source: null, verified: false, status: "not_set", valueBasis: null, valueBasisWords: BASIS_NOT_RECORDED });
    } else {
      const isVerified = cov.verified === true;
      if (!isVerified) unverified.push("lot coverage limit");
      const b = parcelControlBasis(parcel, SITE_LAYOUT_PARAM.maxLotCoveragePct);
      recordBasisInputs(b.inputs);
      const src = cov.source ?? `Stored on the parcel as ${SITE_LAYOUT_PARAM.maxLotCoveragePct} (${parcel.name || parcel.id})`;
      controls.push({ control: "coverage", label: "Lot coverage", limit: `${fmt.ratio(storedPct)}%`, numericLimit: storedPct, basis: null, source: src, verified: isVerified, status: isVerified ? "verified" : "unverified", valueBasis: b.basis, valueBasisWords: b.words });
    }
  } else {
    const isVerified = cov.verified === true;
    if (!isVerified) unverified.push("lot coverage limit");
    const vb = cov.valueBasis ?? null;
    const input = basisInputOf({ elementId: parcel.id, key: "maxLotCoverage", kind: "zone" }, vb);
    recordBasisInputs([input]);
    controls.push({ control: "coverage", label: "Lot coverage", limit: `${fmt.ratio(cov.value)}%`, numericLimit: cov.value, basis: null, source: cov.source, verified: isVerified, status: isVerified ? "verified" : "unverified", valueBasis: vb, valueBasisWords: input.words });
  }

  const far = request.maxFar;
  if (!far) {
    controls.push({ control: "far", label: "FAR", limit: "not set", numericLimit: null, basis: null, source: null, verified: false, status: "not_set", valueBasis: null, valueBasisWords: BASIS_NOT_RECORDED });
  } else if ("none" in far) {
    const isVerified = far.verified === true;
    if (!isVerified) unverified.push("FAR limit");
    const vb = far.valueBasis ?? null;
    const input = basisInputOf({ elementId: parcel.id, key: "maxFar", kind: "zone" }, vb);
    recordBasisInputs([input]);
    controls.push({ control: "far", label: "FAR", limit: "none applies", numericLimit: null, basis: null, source: far.source, verified: isVerified, status: isVerified ? "none" : "unverified", valueBasis: vb, valueBasisWords: input.words });
  } else if ("fromParcel" in far) {
    const storedFar = parcel.values?.[SITE_LAYOUT_PARAM.maxFar];
    if (typeof storedFar !== "number" || !Number.isFinite(storedFar) || storedFar <= 0) {
      missing.push(`maxFar (parcel "${parcel.id}" stores no FAR; set it with civil.setZoningRequirements or state it here)`);
      controls.push({ control: "far", label: "FAR", limit: "not set", numericLimit: null, basis: null, source: null, verified: false, status: "not_set", valueBasis: null, valueBasisWords: BASIS_NOT_RECORDED });
    } else {
      const isVerified = far.verified === true;
      if (!isVerified) unverified.push("FAR limit");
      const b = parcelControlBasis(parcel, SITE_LAYOUT_PARAM.maxFar);
      recordBasisInputs(b.inputs);
      const src = far.source ?? `Stored on the parcel as ${SITE_LAYOUT_PARAM.maxFar} (${parcel.name || parcel.id})`;
      controls.push({ control: "far", label: "FAR", limit: fmt.ratio(storedFar), numericLimit: storedFar, basis: null, source: src, verified: isVerified, status: isVerified ? "verified" : "unverified", valueBasis: b.basis, valueBasisWords: b.words });
    }
  } else {
    const isVerified = far.verified === true;
    if (!isVerified) unverified.push("FAR limit");
    const vb = far.valueBasis ?? null;
    const input = basisInputOf({ elementId: parcel.id, key: "maxFar", kind: "zone" }, vb);
    recordBasisInputs([input]);
    controls.push({ control: "far", label: "FAR", limit: fmt.ratio(far.value), numericLimit: far.value, basis: null, source: far.source, verified: isVerified, status: isVerified ? "verified" : "unverified", valueBasis: vb, valueBasisWords: input.words });
  }

  const basisSummary = rollupBasis([...basisInputMap.values()]);
  const withParcel = { ...base, parcelAreaMm2, lotArea, edges, controls, basisSummary };
  if (setbacksMissing) {
    return {
      ...empty(base, "not_checked", missing.map((m) => `Missing input: ${m}. Nothing is assumed in its place.`)),
      ...withParcel, missing, unverified,
    };
  }

  const lines: OffsetLine[] = edges.map((e) => {
    const u = { x: (e.to.x - e.from.x) / e.lengthMm, y: (e.to.y - e.from.y) / e.lengthMm };
    return { a: e.from, u, n: { x: -u.y * turn, y: u.x * turn }, d: e.setbackMm ?? 0 };
  });
  const convex = isConvexRing(outline);

  let footprint: Vec2[];
  const reasons: string[] = [];
  if (convex) {
    footprint = lines.reduce<Vec2[]>((poly, l) => (poly.length < 3 ? poly : dropRepeats(clipConvexHalfPlane(poly, (p) => distanceInsideLine(p, l)))), [...outline]);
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

  // 3. Derived 3D buildable envelope prism when a height cap is supplied and footprint is non-empty.
  let envelope3d: ZoningEnvelope3D | null = null;
  if (heightCapMm !== null && heightBasis !== null && footprint.length >= 3) {
    const baseElev = parcelBaseElevation(model, parcel, request.baseElevationMm);
    const topElevationMm = baseElev.mm + heightCapMm;
    const maxEnvelopeVolumeMm3 = footprintAreaMm2 * heightCapMm;
    envelope3d = {
      baseElevationMm: baseElev.mm,
      topElevationMm,
      heightCapMm,
      heightBasis,
      baseElevationSource: baseElev.source,
      maxEnvelopeVolumeMm3,
      maxEnvelopeVolumeM3: maxEnvelopeVolumeMm3 / 1e9,
      approximate: !convex,
      prism: buildPrism(footprint, baseElev.mm, topElevationMm),
    };
  }

  // 4. The drawn setback zone, if any: does it still fit what the setbacks allow?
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
        const worst = found.outline.reduce((min, p) => Math.min(min, distanceInsideLine(p, l)), Infinity);
        const role = edges[edge]?.role;
        return worst < -ZONING_TOL_MM && role ? [{ edge, role, overMm: -worst }] : [];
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

  if (missing.length > 0) reasons.unshift(...missing.map((m) => `Missing input: ${m}. Nothing is assumed in its place.`));
  if (unverified.length > 0) reasons.unshift(`Unverified: ${unverified.join(", ")}. Confirm them against the zoning code before relying on the envelope.`);
  const notChecked = missing.length > 0 || unverified.length > 0;
  return {
    schema: "civil-zoning-envelope/1", ...withParcel,
    state: notChecked ? "not_checked" : "derived",
    geometry: convex ? "exact" : "approximate",
    approximate: !convex,
    reasons, missing, unverified, footprint, footprintAreaMm2, envelope3d, drawn,
  };
}

export const CIVIL_ZONING_ENVELOPE_READ = {
  id: ZONING_ENVELOPE_READ_ID,
  label: "Derive a parcel's buildable footprint and 3D envelope from per-edge setbacks and typed zoning controls",
  run(model: ModelState, input: unknown, scope?: PackReadScope) {
    return evaluateUncheckedZoningEnvelope(model, input, scope);
  },
} satisfies PackReadDef;
