import {
  canonicalBytes, clipSegmentToPolygon, constructionStageIdOf, modelToShared, outlineGeometry, pipeDims, sha256HexOf, SITE_ID, type Vec2,
} from "@permitzip/bim-kernel";
import { END_INVERT_KEY, evaluateRunCoverDepth, OUTER_DIAMETER_KEY, querySurfaceElevation, siteOf, START_INVERT_KEY, type ModelState, type PackReadDef } from "@permitzip/bim-pack/runtime";
import { z } from "zod";
import { decodeFeatureLineRecord, resolveFeatureLinePoints, type FeatureLineRole } from "./feature-lines";
import { SITE_LAYOUT_CLASS } from "./site-layout";
import { isZoneOfCivilClass, zoneOutlineOf } from "./site-zoning";
import { GRADING_SURFACE_KIND } from "./surfaces";
import { ALL_SITE_UTILITY_SYSTEM_KINDS } from "./utility-checks";

const label = z.string().trim().min(1).max(240);
const pin = z.strictObject({ id: label, sha256: z.string().regex(/^[0-9a-f]{64}$/) });
const mm = z.number();
const slope = z.number().nonnegative();
const common = { id: label, basis: label };
const rule = z.discriminatedUnion("kind", [
  z.strictObject({ ...common, kind: z.literal("elevation"), surface: pin, xMm: mm, yMm: mm, minMm: mm, maxMm: mm }),
  z.strictObject({ ...common, kind: z.literal("parcel_footprint"), parcel: pin, footprint: pin }),
  z.strictObject({ ...common, kind: z.literal("phase_footprint"), parcel: pin, footprint: pin, limit: pin, stage: pin }),
  z.strictObject({ ...common, kind: z.literal("access_grade"), line: pin, maxGradePct: slope, maxCrossSlopePct: slope }),
  z.strictObject({ ...common, kind: z.literal("drainage_grade"), line: pin, minFallPct: slope }),
  z.strictObject({ ...common, kind: z.literal("sampled_utility_cover"), surface: pin, segment: pin, level: pin, system: pin,
    minimumMm: mm.nonnegative(), stepMm: mm.positive() }),
  z.strictObject({ ...common, kind: z.literal("external_evidence"), role: z.enum(["foundation_ground_and_reactions", "roof_loads_and_clearance", "utility_owner_approval"]), reference: label }),
]);
const check = z.strictObject({ site: pin, datum: label, rules: z.array(rule).min(1).max(100) }).superRefine((request, ctx) => {
  const ids = new Set<string>();
  for (const [index, condition] of request.rules.entries()) {
    if (ids.has(condition.id)) ctx.addIssue({ code: "custom", path: ["rules", index, "id"], message: "Rule ids must be unique." });
    ids.add(condition.id);
    if (condition.kind === "elevation" && condition.minMm > condition.maxMm) {
      ctx.addIssue({ code: "custom", path: ["rules", index], message: "Elevation minimum exceeds maximum." });
    }
  }
});

type Pin = z.infer<typeof pin>;
type Rule = z.infer<typeof rule>;
type SiteCheck = {
  status: "meets" | "does_not_meet" | "unresolved";
  message: string;
  measurements?: Readonly<Record<string, number>>;
};

function recordDigest(record: unknown): string {
  return sha256HexOf(canonicalBytes(record));
}

function measurePin(model: ModelState, id: string): Pin | null {
  const record = Object.hasOwn(model.elements, id) ? model.elements[id] : undefined;
  return record ? { id, sha256: recordDigest(record) } : null;
}

function readPin(model: ModelState, expected: Pin) {
  return measurePin(model, expected.id)?.sha256 === expected.sha256 ? model.elements[expected.id] : undefined;
}

function unresolved(message: string): SiteCheck {
  return { status: "unresolved", message };
}

function compared(ok: boolean, message: string, measurements?: SiteCheck["measurements"]): SiteCheck {
  return { status: ok ? "meets" : "does_not_meet", message, ...(measurements === undefined ? {} : { measurements }) };
}

function surfaceAt(model: ModelState, surface: Pin) {
  if (String(readPin(model, surface)?.kind) !== GRADING_SURFACE_KIND) return null;
  return (x: number, y: number) => querySurfaceElevation(model.elements, x, y, {
    kinds: [GRADING_SURFACE_KIND], filter: (el) => el.id === surface.id, includeSlope: false,
  })?.elevationMm ?? null;
}

function zone(model: ModelState, evidence: Pin, classId?: string) {
  const record = readPin(model, evidence);
  if (record?.kind !== "zone" || (classId && !isZoneOfCivilClass(record, classId))) return null;
  const outline = zoneOutlineOf(record);
  return outline && outline.every((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    && Math.abs(outlineGeometry.signedArea(outline)) > 1e-6 ? { record, outline } : null;
}

/** Use the native polygon clipper, including notches between otherwise-inside vertices. */
function containsOutline(boundary: readonly Vec2[], footprint: readonly Vec2[]): boolean {
  return footprint.every((point, i) => {
    const next = footprint[(i + 1) % footprint.length]!;
    const length = Math.hypot(next.x - point.x, next.y - point.y);
    const pieces = clipSegmentToPolygon(point, next, boundary);
    return pieces.length > 0 && length - pieces.reduce((sum, [a, b]) => sum + Math.hypot(b.x - a.x, b.y - a.y), 0) <= 0.001;
  });
}

function linePoints(model: ModelState, evidence: Pin, roles: readonly FeatureLineRole[]) {
  const record = readPin(model, evidence);
  if (!record || String(record.kind) !== "civil.feature_line") return null;
  const decoded = decodeFeatureLineRecord(record);
  if (!decoded.ok || decoded.featureLine.closed || !roles.includes(decoded.featureLine.role)) return null;
  const line = decoded.featureLine;
  // A relative vertex could require another source. Only direct authored elevations
  // and grades over those elevations are in this pinned evidence contract.
  if (line.vertices.some((v) => v.relativeToSurfaceId !== undefined)) return null;
  const points = resolveFeatureLinePoints(line, model.elements);
  if (points.length < 2 || points.some((p, i) => p.source === "fallback" || p.source === "interpolated"
    || !Number.isFinite(p.elevationMm) || (i > 0 && p.stationMm - points[i - 1]!.stationMm <= 1e-6))) return null;
  const gradesPct = points.slice(1).map((p) => p.gradePctFromPrev!);
  return { line, gradesPct };
}

function evaluate(model: ModelState, site: ReturnType<typeof siteOf>, criterion: Rule): SiteCheck {
  switch (criterion.kind) {
    case "elevation": {
      const elevate = surfaceAt(model, criterion.surface);
      const z = elevate?.(criterion.xMm, criterion.yMm);
      if (z === undefined || z === null) return unresolved("Pinned terrain is missing, changed, or does not cover this point.");
      const { elevation } = modelToShared(site, { x: criterion.xMm, y: criterion.yMm, z });
      if (!Number.isFinite(elevation)) return unresolved("The pinned vertical site transform is not available.");
      return compared(elevation >= criterion.minMm && elevation <= criterion.maxMm, "Shared site elevation compared to the authored interval.", { elevationMm: elevation });
    }
    case "parcel_footprint":
    case "phase_footprint": {
      const parcel = zone(model, criterion.parcel, SITE_LAYOUT_CLASS.parcel);
      const footprint = zone(model, criterion.footprint);
      if (!parcel || !footprint || parcel.record.id === footprint.record.id) return unresolved("Distinct pinned parcel and footprint outlines are required.");
      const insideParcel = containsOutline(parcel.outline, footprint.outline);
      if (criterion.kind === "parcel_footprint") return compared(insideParcel, insideParcel ? "Every footprint edge is within the parcel." : "A footprint edge leaves the parcel.");
      const limit = zone(model, criterion.limit, SITE_LAYOUT_CLASS.escLod);
      const stage = readPin(model, criterion.stage);
      if (!limit || limit.record.id === footprint.record.id || stage?.kind !== "construction_stage"
        || constructionStageIdOf(footprint.record) !== stage.id || constructionStageIdOf(limit.record) !== stage.id) {
        return unresolved("The distinct footprint and limit of disturbance must both name the pinned construction stage.");
      }
      const insideLimit = containsOutline(limit.outline, footprint.outline);
      return compared(insideParcel && insideLimit, !insideParcel ? "A phase footprint edge leaves the parcel." :
        insideLimit ? "Every phase footprint edge is within the parcel and limit of disturbance." : "A phase footprint edge leaves the limit of disturbance.");
    }
    case "access_grade": {
      const evidence = linePoints(model, criterion.line, ["ada_route", "ada_ramp", "sidewalk", "fire_lane"]);
      const crossSlopePct = evidence?.line.crossSlopePct;
      if (!evidence || crossSlopePct === undefined || !Number.isFinite(crossSlopePct)) {
        return unresolved("A pinned access line with resolved elevations and an authored cross-slope is required.");
      }
      const longitudinalPct = Math.max(...evidence.gradesPct.map((g) => Math.abs(g)));
      const crossPct = Math.abs(crossSlopePct);
      return compared(longitudinalPct <= criterion.maxGradePct && crossPct <= criterion.maxCrossSlopePct,
        "Access centerline grades and authored cross-slope compared to the supplied limits.", { longitudinalPct, crossSlopePct: crossPct });
    }
    case "drainage_grade": {
      const evidence = linePoints(model, criterion.line, ["gutter", "swale"]);
      if (!evidence) return unresolved("A pinned open swale or gutter, ordered downstream with resolved elevations, is required.");
      const minimumFallPct = Math.min(...evidence.gradesPct.map((g) => -g));
      return compared(minimumFallPct >= criterion.minFallPct, "Least downstream fall of the authored segments compared to the supplied minimum.", { minimumFallPct });
    }
    case "sampled_utility_cover": {
      const segment = readPin(model, criterion.segment);
      const level = readPin(model, criterion.level);
      const system = readPin(model, criterion.system);
      const elevate = surfaceAt(model, criterion.surface);
      if (!elevate || segment?.kind !== "run_segment" || segment.size.shape !== "pipe" || level?.kind !== "level"
        || segment.levelId !== level.id || system?.kind !== "mep_system" || segment.systemId !== system.id
        || !ALL_SITE_UTILITY_SYSTEM_KINDS.includes(system.systemKind)) {
        return unresolved("The pinned terrain, site utility pipe, host level, and matching site utility system are required.");
      }
      const span = Math.hypot(segment.end.x - segment.start.x, segment.end.y - segment.start.y);
      if (!Number.isFinite(span) || span <= 1e-6 || span / criterion.stepMm > 5_000) {
        return unresolved("A non-vertical pipe and no more than 5,000 sampling intervals are required.");
      }
      const envelope = segment.values?.[OUTER_DIAMETER_KEY];
      const dims = pipeDims(segment.size);
      const outerDiameterMm = envelope ?? (dims.listed ? dims.odMm : null);
      if (typeof outerDiameterMm !== "number" || !Number.isFinite(outerDiameterMm) || outerDiameterMm <= 0) {
        return unresolved("The selected pipe has no known outside diameter.");
      }
      const startInvert = segment.values?.[START_INVERT_KEY];
      const endInvert = segment.values?.[END_INVERT_KEY];
      const validInvert = (n: unknown) => typeof n === "number" && Number.isFinite(n);
      if ((startInvert !== undefined || endInvert !== undefined) && (!validInvert(startInvert) || !validInvert(endInvert))) {
        return unresolved("Both pipe inverts are needed when one has been specified.");
      }
      const cover = evaluateRunCoverDepth(segment, elevate, {
        outerDiameterMm, minCoverMm: criterion.minimumMm, sampleStepMm: criterion.stepMm, levelElevationMm: level.elevationMm,
      });
      if (cover.minCoverMm === null || cover.samples.some((s) => s.coverMm === null || !Number.isFinite(s.coverMm))) {
        return unresolved("Terrain or pipe evidence is missing at one or more requested samples.");
      }
      return compared(cover.meetsMinCover === true, "The least sampled cover above the pipe crown compared to the supplied minimum.",
        { minimumCoverMm: cover.minCoverMm, outerDiameterMm, checkedSamples: cover.samples.length });
    }
    case "external_evidence":
      return unresolved("This model check does not verify external professional or utility-owner evidence.");
  }
}

export const CIVIL_SITE_EVIDENCE_PINS_READ = {
  id: "civil.site_evidence_pins",
  label: "Capture exact native records for a site constraint review",
  run(model: ModelState, input: unknown) {
    const parsed = z.array(label).min(1).max(300).safeParse(input);
    if (!parsed.success) return { refused: "Provide between 1 and 300 native element ids." };
    return parsed.data.map((id) => measurePin(model, id));
  },
} satisfies PackReadDef;

export const CIVIL_SITE_CONSTRAINTS_READ = {
  id: "civil.site_constraints",
  label: "Compare exact site evidence to authored criteria without approving a design",
  run(model: ModelState, input: unknown) {
    const parsed = check.safeParse(input);
    if (!parsed.success) return { refused: parsed.error.issues[0]?.message ?? "Supply labelled site rules and their exact evidence pins." };
    const request = parsed.data;
    const site = siteOf(model);
    const siteReady = request.site.id === SITE_ID && readPin(model, request.site)?.kind === "site"
      && site.crs?.verticalDatum === request.datum;
    const rows = request.rules.map((criterion) => ({
      criterion,
      ...(!siteReady && criterion.kind !== "external_evidence"
        ? unresolved("The exact site frame and requested vertical datum are missing or changed.")
        : evaluate(model, site, criterion)),
    }));
    const counts = {
      meets: rows.filter((row) => row.status === "meets").length,
      doesNotMeet: rows.filter((row) => row.status === "does_not_meet").length,
      unresolved: rows.filter((row) => row.status === "unresolved").length,
    };
    const receipt = {
      schema: "civil-site-constraints/1", modelId: model.modelId, revision: model.revision,
      site: request.site, datum: request.datum, counts, rows,
    };
    return { ...receipt, sha256: recordDigest(receipt) };
  },
} satisfies PackReadDef;
