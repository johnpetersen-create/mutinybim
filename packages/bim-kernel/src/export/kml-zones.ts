// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { isReadonlyArray } from "../is-readonly-array";
import { signedArea } from "../propose/perimeter";
import { SITE_ID, siteOf } from "../site";
import { localSiteMmToWgs84, siteOriginFromElement, type SiteGeoOrigin } from "../site-context-ingestion";
import {
  MAX_SITE_ZONE_VERTICES,
  SITE_ZONE_KINDS,
  siteZoneCentroid,
  siteZoneFeatureSchema,
  siteZoneProblems,
  siteZoneRing,
  sortSiteZones,
  type SiteZoneFeature,
  type SiteZoneKind,
} from "../datums/site-zones";
import type { BimElement, ModelState, Vec2 } from "../types";
import {
  ExportTargetError,
  registerBuiltinExportTarget,
  type ExportTargetDef,
  type ExportTargetInput,
  type ExportTargetOutput,
  type ExportTargetReportOutput,
} from "./target-point";

/**
 * Open OGC KML 2.2 writer and round-trip reader for site zone regions and
 * markers (`kml-zones`).
 *
 * Reuses the kernel's site-zone validation, orientation and centroid rules
 * (`datums/site-zones.ts`) together with the shared WGS84 geographic site
 * projection (`site-context-ingestion.ts`). Refuses any model without a saved
 * WGS84 geographic site anchor so raw local millimetres are never emitted as
 * latitude/longitude degrees.
 */

export const KML_ZONES_NAMESPACE = "http://www.opengis.net/kml/2.2";
export const KML_ZONES_MEDIA_TYPE = "application/vnd.google-earth.kml+xml";
export const KML_ZONES_SCHEMA = "OGC KML 2.2";

export const KML_GEO_ORIGIN_MISSING =
  "This model has no saved WGS84 geographic site anchor. Set the site latitude and longitude (set_site_location, building.setSiteLocation in a script) before exporting KML 2.2. Nothing was written.";

export type KmlZoneGroupBy = "level" | "kind";
export type KmlAltitudeMode = "absolute" | "clampToGround";

/** A site zone feature with optional per-polygon interior holes and plain-text notes for KML output. */
export interface KmlZoneFeature extends SiteZoneFeature {
  /** Optional interior hole rings (model mm) indexed parallel to `polygons`. */
  readonly holes?: readonly (readonly (readonly Vec2[])[])[];
  /** Optional plain-text notes recorded in `<ExtendedData>` and `<description>`. */
  readonly notes?: string;
}

/** Validated WGS84 geographic anchor derived from `SiteElement`. */
export interface KmlGeoAnchor {
  readonly origin: SiteGeoOrigin;
  readonly basePointZMm: number;
  /** True when `site.location.elevationMm` is explicitly saved (absolute MSL altitude is known). */
  readonly hasAbsoluteElevation: boolean;
  readonly label?: string;
  readonly crsCode?: string;
  readonly crsLabel?: string;
  readonly verticalDatum?: string;
}

/** One WGS84 coordinate tuple in OGC KML order: `[longitudeDeg, latitudeDeg, altitudeM]`. */
export type KmlCoordTuple = readonly [number, number, number];

export interface KmlPolygonData {
  readonly extrude: boolean;
  readonly altitudeMode: KmlAltitudeMode;
  readonly outerRing: readonly KmlCoordTuple[];
  readonly innerRings: readonly (readonly KmlCoordTuple[])[];
}

export interface KmlPointData {
  readonly altitudeMode: KmlAltitudeMode;
  readonly coordinate: KmlCoordTuple;
}

export interface KmlPlacemarkSummary {
  readonly id: string;
  readonly name: string;
  readonly kind: SiteZoneKind;
  readonly levelId: string;
  readonly levelName: string;
  readonly folderName: string;
  readonly styleId: string;
  readonly elevationM: number;
  readonly topElevationM: number | null;
  readonly areaM2: number;
  readonly altitudeMode: KmlAltitudeMode;
  readonly polygonCount: number;
  readonly holeCount: number;
  readonly pointCount: number;
}

export interface SiteZonesKml {
  readonly text: string;
  readonly folders: readonly string[];
  readonly placemarks: readonly KmlPlacemarkSummary[];
}

export interface ParsedKmlPlacemark {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly styleUrl: string;
  readonly timeSpan?: { readonly begin?: string; readonly end?: string };
  readonly extendedData: Readonly<Record<string, string>>;
  readonly points: readonly KmlPointData[];
  readonly polygons: readonly KmlPolygonData[];
}

export interface ParsedKmlFolder {
  readonly name: string;
  readonly description: string;
  readonly placemarks: readonly ParsedKmlPlacemark[];
}

export interface ParsedSiteZonesKml {
  readonly namespace: string;
  readonly name: string;
  readonly description: string;
  readonly extendedData: Readonly<Record<string, string>>;
  readonly styleIds: readonly string[];
  readonly folders: readonly ParsedKmlFolder[];
}

interface KmlStyleSpec {
  readonly id: string;
  readonly lineColor: string;
  readonly lineWidth: number;
  readonly polyColor: string;
  readonly iconColor?: string;
}

/** OGC KML 2.2 styles per zone category using KML `aabbggrr` color notation. */
const KML_STYLES: Readonly<Record<SiteZoneKind, KmlStyleSpec>> = {
  restricted: { id: "zone-restricted", lineColor: "ff2020d8", lineWidth: 2, polyColor: "662020d8" },
  hazard: { id: "zone-hazard", lineColor: "ff0088f0", lineWidth: 2, polyColor: "660088f0" },
  muster: { id: "zone-muster", lineColor: "ff30a020", lineWidth: 2, polyColor: "6630a020", iconColor: "ff30a020" },
  level_boundary: { id: "zone-level_boundary", lineColor: "ffb86820", lineWidth: 1.5, polyColor: "26b86820" },
};

const KIND_LABELS: Readonly<Record<SiteZoneKind, string>> = {
  restricted: "Restricted zones",
  hazard: "Hazard zones",
  muster: "Muster zones",
  level_boundary: "Level boundaries",
};

/** Escape XML 1.0 text and attribute values and strip disallowed control characters. */
export function escapeKmlXml(value: string): string {
  // Remove XML 1.0 forbidden control characters (preserve TAB, LF, CR).
  const safe = value.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, "");
  return safe
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function unescapeKmlXml(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (_m, ent: string) => {
    switch (ent) {
      case "amp": return "&";
      case "lt": return "<";
      case "gt": return ">";
      case "quot": return "\"";
      case "apos": return "'";
      default: {
        const code = ent.startsWith("#x") ? Number.parseInt(ent.slice(2), 16) : Number.parseInt(ent.slice(1), 10);
        return Number.isFinite(code) ? String.fromCodePoint(code) : "";
      }
    }
  });
}

function formatFixed(v: number, decimals: number): string {
  if (!Number.isFinite(v)) throw new ExportTargetError("Non-finite coordinate value encountered during KML export. Nothing was written.");
  const fixed = v.toFixed(decimals);
  const trimmed = fixed.includes(".") ? fixed.replace(/\.?0+$/, "") : fixed;
  return trimmed === "-0" || trimmed === "" ? "0" : trimmed;
}

const fmtDeg = (deg: number): string => formatFixed(deg, 9);
const fmtAlt = (m: number): string => formatFixed(m, 3);
const fmtArea = (m2: number): string => formatFixed(m2, 2);

/** Extract and validate the WGS84 geographic site anchor from a model. Fails closed if absent or invalid. */
export function kmlGeoAnchorOf(model: Pick<ModelState, "elements">): { readonly anchor: KmlGeoAnchor } | { readonly problem: string } {
  const el: BimElement | undefined = model.elements[SITE_ID];
  if (!el || el.kind !== "site") return { problem: KML_GEO_ORIGIN_MISSING };
  const site = siteOf(model);
  if (!site.location) return { problem: KML_GEO_ORIGIN_MISSING };
  const { latitudeDeg, longitudeDeg, elevationMm, label } = site.location;
  if (!Number.isFinite(latitudeDeg) || !Number.isFinite(longitudeDeg)) return { problem: KML_GEO_ORIGIN_MISSING };
  if (latitudeDeg < -90 || latitudeDeg > 90 || longitudeDeg < -180 || longitudeDeg > 180) {
    return { problem: `The saved WGS84 site coordinates (${latitudeDeg}, ${longitudeDeg}) are outside valid latitude/longitude bounds. Nothing was written.` };
  }
  if (elevationMm !== undefined && !Number.isFinite(elevationMm)) {
    return { problem: "The saved site elevation is not finite. Nothing was written." };
  }
  if (
    !Number.isFinite(site.basePoint.x) ||
    !Number.isFinite(site.basePoint.y) ||
    !Number.isFinite(site.basePoint.z) ||
    !Number.isFinite(site.trueNorthDeg)
  ) {
    return { problem: "The saved site base point or true north angle is not finite. Nothing was written." };
  }
  const origin = siteOriginFromElement(site);
  if (!origin) return { problem: KML_GEO_ORIGIN_MISSING };
  return {
    anchor: {
      origin,
      basePointZMm: site.basePoint.z,
      hasAbsoluteElevation: elevationMm !== undefined,
      ...(label?.trim() ? { label: label.trim() } : {}),
      ...(site.crs?.crsCode?.trim() ? { crsCode: site.crs.crsCode.trim() } : {}),
      ...(site.crs?.crsLabel?.trim() ? { crsLabel: site.crs.crsLabel.trim() } : {}),
      ...(site.crs?.verticalDatum?.trim() ? { verticalDatum: site.crs.verticalDatum.trim() } : {}),
    },
  };
}

function elevationMetres(anchor: KmlGeoAnchor, zMm: number): number {
  const originElevMm = anchor.hasAbsoluteElevation ? (anchor.origin.elevationMm ?? 0) : 0;
  return (originElevMm + (zMm - anchor.basePointZMm)) / 1000;
}

function projectPoint(anchor: KmlGeoAnchor, p: Vec2, altM: number): KmlCoordTuple {
  if (!Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isFinite(altM)) {
    throw new ExportTargetError("A zone contains non-finite coordinates. Nothing was written.");
  }
  const wgs = localSiteMmToWgs84(p.x, p.y, anchor.origin);
  if (
    !Number.isFinite(wgs.longitudeDeg) ||
    !Number.isFinite(wgs.latitudeDeg) ||
    wgs.latitudeDeg < -90 ||
    wgs.latitudeDeg > 90 ||
    wgs.longitudeDeg < -180 ||
    wgs.longitudeDeg > 180
  ) {
    throw new ExportTargetError("Projected WGS84 coordinates are outside valid bounds. Nothing was written.");
  }
  return [Number(fmtDeg(wgs.longitudeDeg)), Number(fmtDeg(wgs.latitudeDeg)), Number(fmtAlt(altM))];
}

function signedAreaLonLat(ring: readonly KmlCoordTuple[]): number {
  let area = 0;
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % ring.length];
    if (!a || !b) continue;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function buildClosedRing(
  anchor: KmlGeoAnchor,
  ring: readonly Vec2[],
  altM: number,
  orientation: "ccw" | "cw",
): readonly KmlCoordTuple[] {
  const projected = ring.map((p) => projectPoint(anchor, p, altM));
  const area = signedAreaLonLat(projected);
  const oriented = (orientation === "ccw" ? area < 0 : area > 0) ? [...projected].reverse() : projected;
  const first = oriented[0];
  return first ? [...oriented, first] : oriented;
}

function coordTupleText(c: KmlCoordTuple): string {
  return `${fmtDeg(c[0])},${fmtDeg(c[1])},${fmtAlt(c[2])}`;
}

const kmlZonePointSchema = z.looseObject({ x: z.number().finite(), y: z.number().finite() });
const kmlZoneFeatureSchema: z.ZodType<KmlZoneFeature> = siteZoneFeatureSchema.and(
  z.looseObject({
    holes: z.array(z.array(z.array(kmlZonePointSchema).max(MAX_SITE_ZONE_VERTICES + 1))).optional(),
    notes: z.string().max(1000).optional(),
  }),
);

interface ValidatedZoneEntry {
  readonly feature: KmlZoneFeature;
  readonly outerRings: readonly Vec2[][];
  readonly holeRings: readonly (readonly Vec2[][])[];
  readonly areaM2: number;
  readonly bottomM: number;
  readonly topM: number | null;
  readonly altitudeMode: KmlAltitudeMode;
  readonly extrude: boolean;
  readonly folderKey: string;
  readonly folderName: string;
  readonly folderOrder: number;
}

interface KmlFolderGroup {
  readonly key: string;
  readonly name: string;
  readonly order: number;
  readonly entries: ValidatedZoneEntry[];
}

interface PreparedKmlPlan {
  readonly anchor: KmlGeoAnchor;
  readonly docName: string;
  readonly fileName: string;
  readonly groupBy: KmlZoneGroupBy;
  readonly folders: readonly KmlFolderGroup[];
  readonly entries: readonly ValidatedZoneEntry[];
  readonly counts: Readonly<Record<string, number>>;
  readonly byEntity: Readonly<Record<string, number>>;
  readonly warnings: readonly string[];
  readonly summary: string;
  readonly elementIdentities: Readonly<Record<string, string>>;
}

function validateHoles(feature: KmlZoneFeature, outerCount: number): readonly (readonly Vec2[][])[] {
  const holeLists = feature.holes;
  if (holeLists === undefined) return Array.from({ length: outerCount }, () => []);
  if (!isReadonlyArray(holeLists) || holeLists.length > outerCount) {
    throw new ExportTargetError(`Zone "${feature.name}" has invalid polygon hole arrays. Nothing was written.`);
  }
  const out: Vec2[][][] = [];
  for (let i = 0; i < outerCount; i++) {
    const rawHoles = holeLists[i];
    if (rawHoles === undefined) {
      out.push([]);
      continue;
    }
    if (!isReadonlyArray(rawHoles)) {
      throw new ExportTargetError(`Zone "${feature.name}" hole list ${i + 1} is invalid. Nothing was written.`);
    }
    const cleaned: Vec2[][] = [];
    for (const h of rawHoles) {
      const ring = siteZoneRing(h);
      if (!ring) {
        throw new ExportTargetError(`Zone "${feature.name}" has an invalid polygon hole (needs 3 to ${MAX_SITE_ZONE_VERTICES} finite non-crossing vertices with positive area). Nothing was written.`);
      }
      cleaned.push(ring);
    }
    out.push(cleaned);
  }
  return out;
}

function parseGroupBy(raw: unknown): KmlZoneGroupBy {
  if (raw === undefined) return "level";
  if (raw === "level" || raw === "kind") return raw;
  throw new ExportTargetError('KML export option groupBy must be "level" or "kind". Nothing was written.');
}

function parseZonesOption(raw: unknown): readonly KmlZoneFeature[] {
  if (!Array.isArray(raw)) {
    throw new ExportTargetError('A KML zone file needs its zones: documents.exportModel(ctx, { format: "kml-zones", zones }) with zones from civil.safetyZones. Nothing was written.');
  }
  const result = z.array(kmlZoneFeatureSchema).safeParse(raw);
  if (!result.success) {
    throw new ExportTargetError(`Invalid zone data at ${result.error.issues[0]?.path.join(".")}: ${result.error.issues[0]?.message}. Nothing was written.`);
  }
  return result.data;
}

function fileNameOf(input: ExportTargetInput): string {
  const raw = input.fileName?.trim();
  if (raw) return /\.kml$/i.test(raw) ? raw : `${raw}.kml`;
  const stem = (input.project.number ?? input.project.name).replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 80) || "site";
  return `${stem}-site-zones.kml`;
}

function validateAndGroup(
  anchor: KmlGeoAnchor,
  features: readonly KmlZoneFeature[],
  groupBy: KmlZoneGroupBy,
): { readonly entries: readonly ValidatedZoneEntry[]; readonly folders: readonly KmlFolderGroup[] } {
  const problems = siteZoneProblems(features);
  if (problems.length) throw new ExportTargetError(`${problems.join(" ")} Nothing was written.`);

  const sorted = sortSiteZones(features);
  const entries: ValidatedZoneEntry[] = [];
  const levelMinBottom = new Map<string, number>();

  for (const f of sorted) {
    const prev = levelMinBottom.get(f.levelId);
    if (prev === undefined || f.bottomMm < prev) levelMinBottom.set(f.levelId, f.bottomMm);
  }

  for (const f of sorted) {
    const outerRings: Vec2[][] = [];
    for (const rawRing of f.polygons) {
      const cleaned = siteZoneRing(rawRing);
      if (!cleaned) {
        throw new ExportTargetError(`Zone "${f.name}" has an invalid outline ring. Nothing was written.`);
      }
      outerRings.push(cleaned);
    }
    const holeRings = validateHoles(f, outerRings.length);

    let areaMm2 = 0;
    for (let i = 0; i < outerRings.length; i++) {
      const outer = outerRings[i];
      if (!outer) continue;
      let polyArea = Math.abs(signedArea(outer));
      for (const hole of holeRings[i] ?? []) {
        polyArea -= Math.abs(signedArea(hole));
      }
      if (!(polyArea > 0.5)) {
        throw new ExportTargetError(`Zone "${f.name}" holes exceed its outer boundary area. Nothing was written.`);
      }
      areaMm2 += polyArea;
    }

    const bottomM = elevationMetres(anchor, f.bottomMm);
    const topM = f.topMm === null ? null : elevationMetres(anchor, f.topMm);
    const altitudeMode: KmlAltitudeMode = anchor.hasAbsoluteElevation ? "absolute" : "clampToGround";
    const extrude = anchor.hasAbsoluteElevation;
    const folderKey = groupBy === "level" ? f.levelId : f.kind;
    const folderName = groupBy === "level" ? (f.levelName.trim() || f.levelId) : KIND_LABELS[f.kind];
    const folderOrder = groupBy === "level"
      ? (levelMinBottom.get(f.levelId) ?? f.bottomMm)
      : SITE_ZONE_KINDS.indexOf(f.kind);

    entries.push({
      feature: f,
      outerRings,
      holeRings,
      areaM2: Number(fmtArea(areaMm2 / 1_000_000)),
      bottomM: Number(fmtAlt(bottomM)),
      topM: topM === null ? null : Number(fmtAlt(topM)),
      altitudeMode,
      extrude,
      folderKey,
      folderName,
      folderOrder,
    });
  }

  const folderMap = new Map<string, KmlFolderGroup>();
  for (const entry of entries) {
    const group = folderMap.get(entry.folderKey);
    if (group) {
      group.entries.push(entry);
    } else {
      folderMap.set(entry.folderKey, {
        key: entry.folderKey,
        name: entry.folderName,
        order: entry.folderOrder,
        entries: [entry],
      });
    }
  }
  const folders = [...folderMap.values()].sort(
    (a, b) => a.order - b.order || a.name.localeCompare(b.name) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );

  return { entries, folders };
}

function buildPlan(input: ExportTargetInput): PreparedKmlPlan {
  const found = kmlGeoAnchorOf(input.model);
  if ("problem" in found) throw new ExportTargetError(found.problem);
  const zones = parseZonesOption(input.options?.zones);
  const groupBy = parseGroupBy(input.options?.groupBy);
  const fileName = fileNameOf(input);
  const docName = fileName.replace(/\.kml$/i, "");

  const { entries, folders } = validateAndGroup(found.anchor, zones, groupBy);

  const byKind = new Map<SiteZoneKind, number>();
  let polygonCount = 0;
  let pointCount = 0;
  let linearRingCount = 0;
  for (const e of entries) {
    byKind.set(e.feature.kind, (byKind.get(e.feature.kind) ?? 0) + 1);
    if (e.feature.kind === "muster") {
      pointCount += e.outerRings.length;
    } else {
      polygonCount += e.outerRings.length;
      linearRingCount += e.outerRings.length;
      for (const holes of e.holeRings) linearRingCount += holes.length;
    }
  }

  const counts = Object.fromEntries([
    ["zones", entries.length] as const,
    ["folders", folders.length] as const,
    ...SITE_ZONE_KINDS.map((k) => [k, byKind.get(k) ?? 0] as const),
  ]);
  const byEntity: Record<string, number> = {
    Folder: folders.length,
    Placemark: entries.length,
    ...(polygonCount > 0 ? { Polygon: polygonCount, LinearRing: linearRingCount } : {}),
    ...(pointCount > 0 ? { Point: pointCount } : {}),
  };

  const warnings: string[] = [];
  if (!found.anchor.hasAbsoluteElevation) {
    warnings.push("Site location has no saved elevation above sea level (location.elevationMm); KML geometry uses clampToGround while ExtendedData records project-relative elevations in metres.");
  }
  if (!found.anchor.crsCode && !found.anchor.crsLabel) {
    warnings.push("Coordinates are WGS84 (EPSG:4326) projected from the saved site location tangent plane; no projected survey CRS is saved on this model.");
  }

  const kindWords = SITE_ZONE_KINDS
    .filter((k) => byKind.get(k))
    .map((k) => `${byKind.get(k)} ${k.replace("_", " ")}`)
    .join(", ");
  const anchorDesc = `${fmtDeg(found.anchor.origin.latitudeDeg)}, ${fmtDeg(found.anchor.origin.longitudeDeg)}`;
  const summary = `${entries.length} site safety zones (${kindWords}) in ${folders.length} folder${folders.length === 1 ? "" : "s"} as OGC KML 2.2 (WGS84), model revision ${input.model.revision}. Origin: ${anchorDesc}.`;
  const elementIdentities = Object.fromEntries(entries.map((e) => [e.feature.id, e.feature.id] as const));

  return {
    anchor: found.anchor,
    docName,
    fileName,
    groupBy,
    folders,
    entries,
    counts,
    byEntity,
    warnings,
    summary,
    elementIdentities,
  };
}

function extendedDataXml(pairs: readonly (readonly [string, string])[], indent: string): string {
  const lines = [`${indent}<ExtendedData>`];
  for (const [key, value] of pairs) {
    lines.push(`${indent}  <Data name="${escapeKmlXml(key)}"><value>${escapeKmlXml(value)}</value></Data>`);
  }
  lines.push(`${indent}</ExtendedData>`);
  return lines.join("\n");
}

function styleXml(style: KmlStyleSpec): string {
  const lines = [
    `    <Style id="${escapeKmlXml(style.id)}">`,
    ...(style.iconColor
      ? [
          `      <IconStyle>`,
          `        <color>${style.iconColor}</color>`,
          `        <scale>1.1</scale>`,
          `      </IconStyle>`,
        ]
      : []),
    `      <LineStyle>`,
    `        <color>${style.lineColor}</color>`,
    `        <width>${style.lineWidth}</width>`,
    `      </LineStyle>`,
    `      <PolyStyle>`,
    `        <color>${style.polyColor}</color>`,
    `        <fill>1</fill>`,
    `        <outline>1</outline>`,
    `      </PolyStyle>`,
    `    </Style>`,
  ];
  return lines.join("\n");
}

function placemarkDescription(e: ValidatedZoneEntry): string {
  const f = e.feature;
  const elev = e.topM !== null
    ? `${fmtAlt(e.bottomM)} m to ${fmtAlt(e.topM)} m`
    : `${fmtAlt(e.bottomM)} m`;
  const parts = [
    `Kind: ${f.kind}`,
    `Level: ${f.levelName}`,
    `Elevation: ${elev}`,
    `Area: ${fmtArea(e.areaM2)} m2`,
  ];
  if (f.window?.from || f.window?.to) {
    parts.push(`Window: ${f.window.from ?? ".."} to ${f.window.to ?? ".."}`);
  }
  if (f.stage) parts.push(`Stage: ${f.stage.name}`);
  if (f.notes?.trim()) parts.push(`Notes: ${f.notes.trim()}`);
  return parts.join("; ");
}

function renderGeometryXml(anchor: KmlGeoAnchor, entry: ValidatedZoneEntry, indent: string): string {
  const f = entry.feature;
  const mode = entry.altitudeMode;
  if (f.kind === "muster") {
    const altM = anchor.hasAbsoluteElevation ? entry.bottomM : 0;
    const renderPoint = (ring: readonly Vec2[], pIndent: string): string => {
      const c = projectPoint(anchor, siteZoneCentroid(ring), altM);
      return [
        `${pIndent}<Point>`,
        `${pIndent}  <altitudeMode>${mode}</altitudeMode>`,
        `${pIndent}  <coordinates>${coordTupleText(c)}</coordinates>`,
        `${pIndent}</Point>`,
      ].join("\n");
    };
    const firstRing = entry.outerRings[0];
    if (entry.outerRings.length === 1 && firstRing) return renderPoint(firstRing, indent);
    return [
      `${indent}<MultiGeometry>`,
      ...entry.outerRings.map((r) => renderPoint(r, `${indent}  `)),
      `${indent}</MultiGeometry>`,
    ].join("\n");
  }

  const polyAltM = anchor.hasAbsoluteElevation ? (entry.topM ?? entry.bottomM) : 0;
  const extrudeVal = entry.extrude ? "1" : "0";
  const renderPolygon = (outer: readonly Vec2[], holes: readonly Vec2[][], pIndent: string): string => {
    const outerClosed = buildClosedRing(anchor, outer, polyAltM, "ccw");
    const lines = [
      `${pIndent}<Polygon>`,
      `${pIndent}  <extrude>${extrudeVal}</extrude>`,
      `${pIndent}  <altitudeMode>${mode}</altitudeMode>`,
      `${pIndent}  <outerBoundaryIs>`,
      `${pIndent}    <LinearRing>`,
      `${pIndent}      <coordinates>${outerClosed.map(coordTupleText).join(" ")}</coordinates>`,
      `${pIndent}    </LinearRing>`,
      `${pIndent}  </outerBoundaryIs>`,
    ];
    for (const hole of holes) {
      const innerClosed = buildClosedRing(anchor, hole, polyAltM, "cw");
      lines.push(
        `${pIndent}  <innerBoundaryIs>`,
        `${pIndent}    <LinearRing>`,
        `${pIndent}      <coordinates>${innerClosed.map(coordTupleText).join(" ")}</coordinates>`,
        `${pIndent}    </LinearRing>`,
        `${pIndent}  </innerBoundaryIs>`,
      );
    }
    lines.push(`${pIndent}</Polygon>`);
    return lines.join("\n");
  };

  const singleOuter = entry.outerRings[0];
  if (entry.outerRings.length === 1 && singleOuter) {
    return renderPolygon(singleOuter, entry.holeRings[0] ?? [], indent);
  }
  return [
    `${indent}<MultiGeometry>`,
    ...entry.outerRings.map((outer, idx) => renderPolygon(outer, entry.holeRings[idx] ?? [], `${indent}  `)),
    `${indent}</MultiGeometry>`,
  ].join("\n");
}

function serializeKml(
  anchor: KmlGeoAnchor,
  folders: readonly KmlFolderGroup[],
  meta: {
    readonly name: string;
    readonly modelId?: string;
    readonly revision?: number;
    readonly timeStamp?: string;
    readonly groupBy: KmlZoneGroupBy;
  },
): SiteZonesKml {
  const totalZones = folders.reduce((sum, g) => sum + g.entries.length, 0);
  const altitudeMode: KmlAltitudeMode = anchor.hasAbsoluteElevation ? "absolute" : "clampToGround";
  const docData: [string, string][] = [
    ...(meta.modelId !== undefined ? [["model_id", meta.modelId] as [string, string]] : []),
    ...(meta.revision !== undefined ? [["model_revision", String(meta.revision)] as [string, string]] : []),
    ["crs", "WGS84 (EPSG:4326)"],
    ["origin_latitude_deg", fmtDeg(anchor.origin.latitudeDeg)],
    ["origin_longitude_deg", fmtDeg(anchor.origin.longitudeDeg)],
    ...(anchor.hasAbsoluteElevation ? [["origin_elevation_m", fmtAlt((anchor.origin.elevationMm ?? 0) / 1000)] as [string, string]] : []),
    ["true_north_deg", formatFixed(anchor.origin.trueNorthDeg ?? 0, 6)],
    ["altitude_mode", altitudeMode],
    ["vertical_datum", anchor.verticalDatum ?? (anchor.hasAbsoluteElevation ? "MSL" : "project_relative")],
    ...(anchor.crsCode || anchor.crsLabel ? [["site_crs", anchor.crsCode ?? anchor.crsLabel ?? ""] as [string, string]] : []),
    ["group_by", meta.groupBy],
    ...(meta.timeStamp !== undefined ? [["timestamp", meta.timeStamp] as [string, string]] : []),
  ];

  const docDesc = [
    `${totalZones} site safety zone${totalZones === 1 ? "" : "s"} in WGS84 (EPSG:4326)`,
    ...(anchor.label ? [`Site: ${anchor.label}`] : []),
    ...(meta.revision !== undefined ? [`Model revision: ${meta.revision}`] : []),
  ].join(" | ");

  const lines: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<kml xmlns="${KML_ZONES_NAMESPACE}">`,
    `  <Document>`,
    `    <name>${escapeKmlXml(meta.name)}</name>`,
    `    <description>${escapeKmlXml(docDesc)}</description>`,
    extendedDataXml(docData, "    "),
    ...SITE_ZONE_KINDS.map((k) => styleXml(KML_STYLES[k])),
  ];

  const placemarks: KmlPlacemarkSummary[] = [];

  for (const folder of folders) {
    lines.push(
      `    <Folder>`,
      `      <name>${escapeKmlXml(folder.name)}</name>`,
      `      <description>${escapeKmlXml(`${folder.entries.length} zone${folder.entries.length === 1 ? "" : "s"}`)}</description>`,
    );
    for (const entry of folder.entries) {
      const f = entry.feature;
      const style = KML_STYLES[f.kind];
      const data: [string, string][] = [
        ["id", f.id],
        ["kind", f.kind],
        ["level", f.levelName],
        ["level_id", f.levelId],
        ["elevation_m", fmtAlt(entry.bottomM)],
        ...(entry.topM !== null ? [["top_elevation_m", fmtAlt(entry.topM)] as [string, string]] : []),
        ["area_m2", fmtArea(entry.areaM2)],
        ...(f.window?.from ? [["from", f.window.from] as [string, string]] : []),
        ...(f.window?.to ? [["to", f.window.to] as [string, string]] : []),
        ...(f.stage ? [["stage", f.stage.name] as [string, string], ["stage_id", f.stage.id] as [string, string]] : []),
        ...(f.notes?.trim() ? [["notes", f.notes.trim()] as [string, string]] : []),
        ["source_ids", f.sourceIds.join(",")],
      ];

      lines.push(
        `      <Placemark id="${escapeKmlXml(f.id)}">`,
        `        <name>${escapeKmlXml(f.name.trim())}</name>`,
        `        <description>${escapeKmlXml(placemarkDescription(entry))}</description>`,
        `        <styleUrl>#${escapeKmlXml(style.id)}</styleUrl>`,
      );
      if (f.window?.from || f.window?.to) {
        lines.push(`        <TimeSpan>`);
        if (f.window.from) lines.push(`          <begin>${escapeKmlXml(f.window.from)}</begin>`);
        if (f.window.to) lines.push(`          <end>${escapeKmlXml(f.window.to)}</end>`);
        lines.push(`        </TimeSpan>`);
      }
      lines.push(
        extendedDataXml(data, "        "),
        renderGeometryXml(anchor, entry, "        "),
        `      </Placemark>`,
      );

      placemarks.push({
        id: f.id,
        name: f.name.trim(),
        kind: f.kind,
        levelId: f.levelId,
        levelName: f.levelName,
        folderName: folder.name,
        styleId: style.id,
        elevationM: entry.bottomM,
        topElevationM: entry.topM,
        areaM2: entry.areaM2,
        altitudeMode: entry.altitudeMode,
        polygonCount: f.kind === "muster" ? 0 : entry.outerRings.length,
        holeCount: f.kind === "muster" ? 0 : entry.holeRings.reduce((n, h) => n + h.length, 0),
        pointCount: f.kind === "muster" ? entry.outerRings.length : 0,
      });
    }
    lines.push(`    </Folder>`);
  }

  lines.push(`  </Document>`, `</kml>`);
  return {
    text: `${lines.join("\n")}\n`,
    folders: folders.map((f) => f.name),
    placemarks,
  };
}

/**
 * Serialize validated site zone features into an OGC KML 2.2 document anchored
 * to the model's WGS84 site location.
 */
export function writeSiteZonesKml(
  anchor: KmlGeoAnchor,
  features: readonly KmlZoneFeature[],
  meta: {
    readonly name: string;
    readonly modelId?: string;
    readonly revision?: number;
    readonly timeStamp?: string;
    readonly groupBy?: KmlZoneGroupBy;
  },
): SiteZonesKml {
  const groupBy = parseGroupBy(meta.groupBy);
  const { folders } = validateAndGroup(anchor, features, groupBy);
  return serializeKml(anchor, folders, {
    name: meta.name,
    ...(meta.modelId !== undefined ? { modelId: meta.modelId } : {}),
    ...(meta.revision !== undefined ? { revision: meta.revision } : {}),
    ...(meta.timeStamp !== undefined ? { timeStamp: meta.timeStamp } : {}),
    groupBy,
  });
}

// ---- Deterministic OGC KML 2.2 round-trip parser ----

function parseCoordList(raw: string): KmlCoordTuple[] {
  const tokens = raw.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) throw new ExportTargetError("KML <coordinates> is empty.");
  return tokens.map((tok) => {
    const parts = tok.split(",");
    if (parts.length < 2 || parts.length > 3) throw new ExportTargetError(`Invalid KML coordinate tuple "${tok}".`);
    const lon = Number(parts[0]);
    const lat = Number(parts[1]);
    const alt = parts.length === 3 ? Number(parts[2]) : 0;
    if (!Number.isFinite(lon) || !Number.isFinite(lat) || !Number.isFinite(alt)) {
      throw new ExportTargetError(`Non-finite KML coordinate tuple "${tok}".`);
    }
    return [lon, lat, alt] as const;
  });
}

function firstTagText(xml: string, tag: string): string | undefined {
  const m = new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m?.[1] !== undefined ? unescapeKmlXml(m[1]) : undefined;
}

function allTagBlocks(xml: string, tag: string): readonly { readonly attrs: string; readonly body: string }[] {
  const re = new RegExp(`<${tag}(\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, "g");
  const out: { readonly attrs: string; readonly body: string }[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    out.push({ attrs: m[1] ?? "", body: m[2] ?? "" });
  }
  return out;
}

function attrValue(attrs: string, name: string): string | undefined {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return m?.[1] !== undefined ? unescapeKmlXml(m[1]) : undefined;
}

function parseExtendedDataBlock(block: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const data of allTagBlocks(block, "Data")) {
    const key = attrValue(data.attrs, "name");
    const val = firstTagText(data.body, "value");
    if (key !== undefined && val !== undefined) out[key] = val;
  }
  return out;
}

function parseAltitudeMode(raw: string | undefined): KmlAltitudeMode {
  return raw === "absolute" ? "absolute" : "clampToGround";
}

function parsePolygonBlock(body: string): KmlPolygonData {
  const extrude = firstTagText(body, "extrude")?.trim() === "1";
  const altitudeMode = parseAltitudeMode(firstTagText(body, "altitudeMode")?.trim());
  const outer = allTagBlocks(body, "outerBoundaryIs")[0];
  if (!outer) throw new ExportTargetError("KML <Polygon> is missing <outerBoundaryIs>.");
  const outerCoords = firstTagText(outer.body, "coordinates");
  if (!outerCoords) throw new ExportTargetError("KML <outerBoundaryIs> is missing <coordinates>.");
  const outerRing = parseCoordList(outerCoords);
  const innerRings = allTagBlocks(body, "innerBoundaryIs").map((inner) => {
    const c = firstTagText(inner.body, "coordinates");
    if (!c) throw new ExportTargetError("KML <innerBoundaryIs> is missing <coordinates>.");
    return parseCoordList(c);
  });
  return { extrude, altitudeMode, outerRing, innerRings };
}

function parsePointBlock(body: string): KmlPointData {
  const altitudeMode = parseAltitudeMode(firstTagText(body, "altitudeMode")?.trim());
  const coords = firstTagText(body, "coordinates");
  if (!coords) throw new ExportTargetError("KML <Point> is missing <coordinates>.");
  const list = parseCoordList(coords);
  const point = list[0];
  if (list.length !== 1 || !point) throw new ExportTargetError("KML <Point> must contain exactly one coordinate tuple.");
  return { altitudeMode, coordinate: point };
}

/** Parse and verify a KML 2.2 document written by `writeSiteZonesKml`. */
export function readSiteZonesKml(text: string): ParsedSiteZonesKml {
  const kmlMatch = /<kml\s+xmlns="([^"]+)">([\s\S]*)<\/kml>/.exec(text);
  const rawNs = kmlMatch?.[1];
  const kmlBody = kmlMatch?.[2];
  if (rawNs === undefined || kmlBody === undefined) throw new ExportTargetError("Not a valid OGC KML 2.2 document: missing <kml xmlns=...> root.");
  const namespace = unescapeKmlXml(rawNs);
  if (namespace !== KML_ZONES_NAMESPACE) {
    throw new ExportTargetError(`Unexpected KML namespace "${namespace}"; expected "${KML_ZONES_NAMESPACE}".`);
  }
  const docBlock = allTagBlocks(kmlBody, "Document")[0];
  if (!docBlock) throw new ExportTargetError("Not a valid KML 2.2 document: missing <Document>.");

  // Isolate document header before the first <Style> or <Folder> to avoid matching child tags.
  const firstChildIdx = docBlock.body.search(/<(?:Style|Folder)\b/);
  const headerXml = firstChildIdx >= 0 ? docBlock.body.slice(0, firstChildIdx) : docBlock.body;
  const name = firstTagText(headerXml, "name") ?? "";
  const description = firstTagText(headerXml, "description") ?? "";
  const docExtBlock = allTagBlocks(headerXml, "ExtendedData")[0];
  const extendedData = docExtBlock ? parseExtendedDataBlock(docExtBlock.body) : {};
  const styleIds = allTagBlocks(docBlock.body, "Style")
    .map((s) => attrValue(s.attrs, "id"))
    .filter((id): id is string => id !== undefined);

  const folders: ParsedKmlFolder[] = allTagBlocks(docBlock.body, "Folder").map((folder) => {
    const firstPm = folder.body.indexOf("<Placemark");
    const fHeader = firstPm >= 0 ? folder.body.slice(0, firstPm) : folder.body;
    const placemarks: ParsedKmlPlacemark[] = allTagBlocks(folder.body, "Placemark").map((pm) => {
      const id = attrValue(pm.attrs, "id") ?? "";
      const pmExt = allTagBlocks(pm.body, "ExtendedData")[0];
      const ts = allTagBlocks(pm.body, "TimeSpan")[0];
      const begin = ts ? firstTagText(ts.body, "begin") : undefined;
      const end = ts ? firstTagText(ts.body, "end") : undefined;
      return {
        id,
        name: firstTagText(pm.body, "name") ?? "",
        description: firstTagText(pm.body, "description") ?? "",
        styleUrl: firstTagText(pm.body, "styleUrl") ?? "",
        ...(begin !== undefined || end !== undefined
          ? { timeSpan: { ...(begin !== undefined ? { begin } : {}), ...(end !== undefined ? { end } : {}) } }
          : {}),
        extendedData: pmExt ? parseExtendedDataBlock(pmExt.body) : {},
        points: allTagBlocks(pm.body, "Point").map((pt) => parsePointBlock(pt.body)),
        polygons: allTagBlocks(pm.body, "Polygon").map((pg) => parsePolygonBlock(pg.body)),
      };
    });
    return {
      name: firstTagText(fHeader, "name") ?? "",
      description: firstTagText(fHeader, "description") ?? "",
      placemarks,
    };
  });

  return { namespace, name, description, extendedData, styleIds, folders };
}

// ---- ExportTargetDef registration ----

/**
 * `kml-zones`: site safety zones as an open OGC KML 2.2 document in WGS84
 * (`lon,lat,alt`). Option: `zones` (`SiteZoneFeature[]`, model mm, from
 * `readSiteZones`), optional `groupBy` (`"level"` default or `"kind"`).
 * Fails closed when the model has no saved WGS84 geographic site anchor.
 */
export const KML_ZONES_EXPORT_TARGET: ExportTargetDef = {
  id: "kml-zones",
  label: "Site safety zones (KML 2.2)",
  extension: ".kml",
  mediaType: KML_ZONES_MEDIA_TYPE,
  scopes: ["model"],
  report(input): ExportTargetReportOutput {
    const plan = buildPlan(input);
    return {
      elementIdentities: plan.elementIdentities,
      summary: plan.summary,
      warnings: plan.warnings,
      counts: plan.counts,
      byEntity: plan.byEntity,
      schema: KML_ZONES_SCHEMA,
    };
  },
  write(input): ExportTargetOutput {
    const plan = buildPlan(input);
    const { text } = serializeKml(plan.anchor, plan.folders, {
      name: plan.docName,
      modelId: input.model.modelId,
      revision: input.model.revision,
      timeStamp: input.timeStamp,
      groupBy: plan.groupBy,
    });
    return {
      bytes: new TextEncoder().encode(text),
      fileName: plan.fileName,
      summary: plan.summary,
      warnings: plan.warnings,
      counts: plan.counts,
      byEntity: plan.byEntity,
      schema: KML_ZONES_SCHEMA,
    };
  },
};

registerBuiltinExportTarget(KML_ZONES_EXPORT_TARGET);
