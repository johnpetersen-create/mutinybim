// SPDX-License-Identifier: Apache-2.0
import { registerBuiltinExportTarget, ExportTargetError, type ExportTargetDef, type ExportTargetInput, type ExportTargetOutput } from "./target-point";
import { describeLayoutBasis, layoutBasisOf, layoutCoordinateText, layoutPointToSite, type LayoutBasis } from "../datums/layout-points";
import { SITE_ZONE_KINDS, siteZoneFeatureSchema, siteZoneCentroid, siteZoneLine, siteZoneProblems, siteZoneRing, sortSiteZones, type SiteZoneFeature, type SiteZoneKind } from "../datums/site-zones";
import type { Vec2 } from "../types";
import { z } from "zod";
export * from "../datums/site-zones";

/** A GeoJSON position in the saved projected CRS: [easting, northing]. */
type Position = readonly [number, number];

export type SiteZoneGeometry =
  | { readonly type: "Point"; readonly coordinates: Position }
  | { readonly type: "MultiPoint"; readonly coordinates: readonly Position[] }
  | { readonly type: "LineString"; readonly coordinates: readonly Position[] }
  | { readonly type: "MultiLineString"; readonly coordinates: readonly (readonly Position[])[] }
  | { readonly type: "Polygon"; readonly coordinates: readonly (readonly Position[])[] }
  | { readonly type: "MultiPolygon"; readonly coordinates: readonly (readonly (readonly Position[])[])[] };

export interface SiteZoneFileFeature<ZoneKind extends string = SiteZoneKind> {
  readonly type: "Feature";
  readonly id: string;
  readonly geometry: SiteZoneGeometry;
  readonly properties: {
    readonly name: string;
    readonly kind: ZoneKind;
    readonly level: string;
    /** Elevations in the CRS unit, in the saved vertical datum. */
    readonly bottom: number;
    readonly top: number | null;
    readonly from?: string;
    readonly to?: string;
    /** The construction stage whose planned dates are the window, when it follows one. */
    readonly stage?: string;
    readonly stage_id?: string;
    readonly source_ids: readonly string[];
  };
}

export interface SiteZonesGeoJson {
  readonly text: string;
  readonly features: readonly SiteZoneFileFeature[];
}

const r4 = (v: number) => Number(layoutCoordinateText(v));

/** A model point (mm) as a GeoJSON position in the basis: [easting, northing]. */
function position(basis: LayoutBasis, p: Vec2): Position {
  const s = layoutPointToSite(basis, { x: p.x, y: p.y, z: 0 });
  return [r4(s.easting), r4(s.northing)];
}

function elevation(basis: LayoutBasis, zMm: number): number {
  return r4(layoutPointToSite(basis, { x: 0, y: 0, z: zMm }).elevation);
}

/** A closed GeoJSON ring, counter-clockwise (true north and a positive scale keep the model's turning). */
function ringPositions(basis: LayoutBasis, ring: readonly Vec2[]): Position[] {
  const pts = ring.map((p) => position(basis, p));
  return pts.length ? [...pts, pts[0] as Position] : pts;
}

/** An open GeoJSON polyline in the saved projected CRS. */
function linePositions(basis: LayoutBasis, line: readonly Vec2[]): Position[] {
  return line.map((p) => position(basis, p));
}

/** The feature's geometry: a muster zone is the point people gather at, linear zones are open polylines, and every other kind its outline. */
export function siteZoneGeometry(basis: LayoutBasis, f: Pick<SiteZoneFeature, "kind" | "polygons" | "lines">): SiteZoneGeometry {
  if (f.polygons.length === 0 && f.lines && f.lines.length > 0) {
    const paths = f.lines.map((l) => siteZoneLine(l)).filter((l): l is Vec2[] => l !== null).map((l) => linePositions(basis, l));
    const [only, ...more] = paths;
    return only && more.length === 0 ? { type: "LineString", coordinates: only } : { type: "MultiLineString", coordinates: paths };
  }
  const rings = f.polygons.map((r) => siteZoneRing(r)).filter((r): r is Vec2[] => r !== null);
  if (f.kind === "muster") {
    const pts = rings.map((r) => position(basis, siteZoneCentroid(r)));
    const [only, ...more] = pts;
    return only && more.length === 0 ? { type: "Point", coordinates: only } : { type: "MultiPoint", coordinates: pts };
  }
  const polys = rings.map((r) => [ringPositions(basis, r)]);
  const [one, ...rest] = polys;
  return one && rest.length === 0 ? { type: "Polygon", coordinates: one } : { type: "MultiPolygon", coordinates: polys };
}

/** The `crs` member old readers look for, from an `EPSG:<n>` code; absent for any other name. */
function crsMember(basis: LayoutBasis): { readonly type: "name"; readonly properties: { readonly name: string } } | undefined {
  const m = /^EPSG:(\d+)$/i.exec(basis.crsCode ?? "");
  return m ? { type: "name", properties: { name: `urn:ogc:def:crs:EPSG::${m[1]}` } } : undefined;
}

/**
 * The zone file: a GeoJSON FeatureCollection in the saved projected CRS
 * ([easting, northing] in its unit), polygons for outlined zones and level
 * boundaries, polylines for linear zones, a point for each muster zone, and
 * per feature its name, kind, level, vertical range and time window (with the
 * construction stage it follows, if any). `mutinybim` records the basis and the
 * model revision.
 */
export function writeSiteZonesGeoJson(basis: LayoutBasis, features: readonly SiteZoneFeature[], meta: { readonly name: string; readonly revision?: number }): SiteZonesGeoJson {
  const problems = siteZoneProblems(features);
  if (problems.length) throw new ExportTargetError(`${problems.join(" ")} Nothing was written.`);
  const out: SiteZoneFileFeature[] = sortSiteZones(features).map((f) => ({
    type: "Feature",
    id: f.id,
    geometry: siteZoneGeometry(basis, f),
    properties: {
      name: f.name.trim(),
      kind: f.kind,
      level: f.levelName,
      bottom: elevation(basis, f.bottomMm),
      top: f.topMm === null ? null : elevation(basis, f.topMm),
      ...(f.window?.from ? { from: f.window.from } : {}),
      ...(f.window?.to ? { to: f.window.to } : {}),
      ...(f.stage ? { stage: f.stage.name, stage_id: f.stage.id } : {}),
      source_ids: [...f.sourceIds],
    },
  }));
  const crs = crsMember(basis);
  const doc = {
    type: "FeatureCollection",
    name: meta.name,
    ...(crs ? { crs } : {}),
    mutinybim: {
      kind: "site_safety_zones",
      ...(meta.revision !== undefined ? { model_revision: meta.revision } : {}),
      coordinate_system: basis.crsCode ?? basis.crsLabel ?? null,
      linear_unit: basis.linearUnit,
      vertical_datum: basis.verticalDatum ?? null,
      coordinate_order: "easting_northing",
      basis: describeLayoutBasis(basis),
    },
    features: out,
  };
  return { text: JSON.stringify(doc, null, 1) + "\n", features: out };
}

const positionSchema = z.tuple([z.number(), z.number()]);
interface ZoneFile {
  readonly type: "FeatureCollection";
  readonly crs?: { readonly properties: { readonly name: string } };
  readonly mutinybim?: { readonly model_revision: number };
  readonly features: readonly SiteZoneFileFeature<string>[];
}
const zoneFileSchema: z.ZodType<ZoneFile> = z.looseObject({
  type: z.literal("FeatureCollection"),
  crs: z.looseObject({ properties: z.looseObject({ name: z.string() }) }).optional(),
  mutinybim: z.looseObject({ model_revision: z.number() }).optional(),
  features: z.array(z.looseObject({
    type: z.literal("Feature"),
    id: z.string(),
    geometry: z.union([
      z.looseObject({ type: z.literal("Point"), coordinates: positionSchema }),
      z.looseObject({ type: z.literal("MultiPoint"), coordinates: z.array(positionSchema) }),
      z.looseObject({ type: z.literal("LineString"), coordinates: z.array(positionSchema).min(2) }),
      z.looseObject({ type: z.literal("MultiLineString"), coordinates: z.array(z.array(positionSchema).min(2)).min(1) }),
      z.looseObject({ type: z.literal("Polygon"), coordinates: z.array(z.array(positionSchema)) }),
      z.looseObject({ type: z.literal("MultiPolygon"), coordinates: z.array(z.array(z.array(positionSchema))) }),
    ]),
    properties: z.looseObject({
      name: z.string(), kind: z.string().min(1), level: z.string(), bottom: z.number(), top: z.number().nullable(),
      from: z.string().optional(), to: z.string().optional(), stage: z.string().optional(), stage_id: z.string().optional(), source_ids: z.array(z.string()),
    }),
  })),
});

/** Read a zone file `writeSiteZonesGeoJson` wrote back into its features. */
export function readSiteZonesGeoJson(text: string): { readonly crs: string | null; readonly revision: number | null; readonly features: readonly SiteZoneFileFeature<string>[] } {
  const raw: unknown = JSON.parse(text);
  const parsed = zoneFileSchema.safeParse(raw);
  if (!parsed.success) throw new ExportTargetError(`Not a site zone file: ${parsed.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`).join("; ")}.`);
  const doc = parsed.data;
  return { crs: doc.crs?.properties.name ?? null, revision: doc.mutinybim?.model_revision ?? null, features: doc.features };
}


// ---- The export target ----

function zonesOption(raw: unknown): readonly SiteZoneFeature[] {
  if (!Array.isArray(raw)) throw new ExportTargetError("A zone file needs its zones: documents.exportModel(ctx, { format: \"site-zones-geojson\", zones }) with zones from civil.safetyZones. Nothing was written.");
  const result = z.array(siteZoneFeatureSchema).safeParse(raw);
  if (!result.success) throw new ExportTargetError(`Invalid zone data at ${result.error.issues[0]?.path.join(".")}: ${result.error.issues[0]?.message}. Nothing was written.`);
  return result.data;
}

function fileNameOf(input: ExportTargetInput): string {
  const raw = input.fileName?.trim();
  if (raw) return /\.(geo)?json$/i.test(raw) ? raw : `${raw}.geojson`;
  const stem = (input.project.number ?? input.project.name).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "site";
  return `${stem}-site-zones.geojson`;
}

/**
 * `site-zones-geojson`: site safety zones for a worker or equipment tracking
 * system, as GeoJSON in the saved projected CRS. Option: `zones`
 * (`SiteZoneFeature[]`, model mm, from `readSiteZones`). Refuses a model with no
 * saved survey basis, saying what to set; never reprojects to WGS 84.
 */
export const SITE_ZONES_GEOJSON_TARGET: ExportTargetDef = {
  id: "site-zones-geojson",
  label: "Site safety zones (GeoJSON)",
  extension: ".geojson",
  mediaType: "application/geo+json",
  scopes: ["model"],
  write(input): ExportTargetOutput {
    const found = layoutBasisOf(input.model);
    if ("problem" in found) throw new ExportTargetError(found.problem);
    const zones = zonesOption(input.options?.zones);
    const fileName = fileNameOf(input);
    const { text, features } = writeSiteZonesGeoJson(found.basis, zones, { name: fileName.replace(/\.(geo)?json$/i, ""), revision: input.model.revision });
    const byKind = new Map<string, number>();
    for (const f of features) byKind.set(f.properties.kind, (byKind.get(f.properties.kind) ?? 0) + 1);
    const counts = Object.fromEntries([["zones", features.length] as const, ...SITE_ZONE_KINDS.map((k) => [k, byKind.get(k) ?? 0] as const)]);
    const kindWords = SITE_ZONE_KINDS.filter((k) => byKind.get(k)).map((k) => `${byKind.get(k)} ${k.replace("_", " ")}`).join(", ");
    const crs = found.basis.crsCode ?? found.basis.crsLabel ?? "the saved coordinate system";
    const warnings = [`Coordinates are ${crs} easting and northing in ${found.basis.linearUnit}, not WGS 84 longitude and latitude: set the tracking system to read ${crs}.`];
    if (!found.basis.crsCode) warnings.push("The saved coordinate system has a name but no authority code (EPSG:...), so the file has no crs member. Check it with the surveyor.");
    if (!found.basis.verticalDatum) warnings.push("No vertical datum is saved; floor elevations are from the project base point's saved elevation.");
    return {
      bytes: new TextEncoder().encode(text),
      fileName,
      summary: `${features.length} site safety zones (${kindWords}) as GeoJSON, model revision ${input.model.revision}. Basis: ${describeLayoutBasis(found.basis)}.`,
      warnings,
      counts,
    };
  },
};

registerBuiltinExportTarget(SITE_ZONES_GEOJSON_TARGET);
