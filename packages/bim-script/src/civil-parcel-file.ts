// SPDX-License-Identifier: Apache-2.0
import {
  matchesContentDigest, parseContentDigest, readSiteGridPolygon, readSiteGridPolygons, SiteGridPolygonRefusal, utf8Bytes,
  type Command, type SiteGridParcelEntry, type SiteGridPolygon, type SiteGridPolygons,
} from "@permitzip/bim-kernel";
import type { Measure } from "@permitzip/bim-units";
import { knownOptionKeys } from "./option-keys";

/** `civil.reviewCadastralParcel`: one parcel boundary from a GeoJSON or WKT file, placed through the saved site frame. */

export interface CivilCadastralParcelSpec {
  /** The file's text: one GeoJSON Polygon (with a crs member) or one WKT POLYGON. One ring, no holes, at most 1 MiB and 1000 corners. */
  readonly text: string;
  /** The file's name. Its ending says the format: `.geojson`, `.json` or `.wkt`. */
  readonly fileName: string;
  /** The file's projected CRS as an EPSG code. It must be the saved site's CRS: nothing is reprojected. */
  readonly crsCode: string;
  /** An outlined zone (usually the parcel already drawn) to measure the file's outline against. */
  readonly compareZoneId?: string;
  /** How far apart the two outlines may be and still agree. Default 10 mm. */
  readonly tolerance?: Measure | number;
  /** Propose keeping the parcel as one `civil.parcel` zone on this level: a normal edit, saved only when the person applies the run. Left out: nothing is written. */
  readonly keepOnLevel?: string;
  /** The kept zone's id and name. Default: a new id, "Parcel from <fileName>". */
  readonly zoneId?: string;
  readonly zoneName?: string;
  /** Optional: the digest recorded when the file was received, `sha384:` or `sha512:` and lowercase hex. A changed file is refused. */
  readonly digest?: string;
}

export interface CivilCadastralParcel extends SiteGridPolygon {
  readonly fileName: string;
  /** Present when a digest was given and the text matched it. */
  readonly digest?: string;
  /** The zone the run proposes, or null when `keepOnLevel` was left out. Applied only when the person approves the run. */
  readonly proposedZone: Extract<Command, { type: "create_zone" }> | null;
  readonly note: string;
}

export const CADASTRAL_PARCEL_OPTIONS = knownOptionKeys<CivilCadastralParcelSpec>({
  text: true, fileName: true, crsCode: true, compareZoneId: true, tolerance: true, keepOnLevel: true, zoneId: true, zoneName: true, digest: true,
});

/** A refusal from the file reader or the digest check, as a message for the script's author. */
export class CadastralParcelRefusal extends Error {
  override readonly name = "CadastralParcelRefusal";
}

/** Refuse a text that doesn't match the digest recorded for it. Call only after the reader has bounded the text. */
async function checkDigest(text: string, digest: string | undefined): Promise<void> {
  if (digest === undefined) return;
  const pin = typeof digest === "string" ? parseContentDigest(digest) : null;
  if (!pin || (pin.alg !== "sha384" && pin.alg !== "sha512")) throw new CadastralParcelRefusal("Give the recorded digest as sha384: or sha512: and lowercase hex.");
  if (!(await matchesContentDigest(utf8Bytes(text), digest))) throw new CadastralParcelRefusal(`The file's text doesn't match the ${pin.alg} digest recorded for it.`);
}

/** Read the bounded file and verify any supplied digest before proposing it. Writes nothing. */
export async function reviewParcelFile(
  model: Parameters<typeof readSiteGridPolygon>[0],
  spec: CivilCadastralParcelSpec,
  resolved: { readonly toleranceMm?: number; readonly levelId?: string; readonly zoneId: string },
): Promise<CivilCadastralParcel> {
  // Snapshot the inputs before awaiting the digest. A script may retain and
  // edit its options while the file is being checked.
  const { text, fileName, crsCode, digest, zoneName, compareZoneId } = spec;
  let read: SiteGridPolygon;
  try {
    read = readSiteGridPolygon(model, text, {
      fileName, crsCode,
      ...(compareZoneId !== undefined ? { compareZoneId } : {}),
      ...(resolved.toleranceMm !== undefined ? { toleranceMm: resolved.toleranceMm } : {}),
    });
  } catch (error) {
    if (error instanceof SiteGridPolygonRefusal) throw new CadastralParcelRefusal(error.message);
    throw error;
  }
  // The reader has enforced the byte limit before we hash anything.
  await checkDigest(text, digest);
  const proposedZone: CivilCadastralParcel["proposedZone"] = resolved.levelId === undefined ? null : {
    type: "create_zone", zoneId: resolved.zoneId, name: zoneName ?? `Parcel from ${fileName}`, purpose: "civil.parcel",
    outline: { levelId: resolved.levelId, outline: read.model.map((p) => ({ x: p.x, y: p.y })) },
  };
  return {
    ...read,
    fileName,
    ...(digest !== undefined ? { digest } : {}),
    proposedZone,
    note: proposedZone
      ? "Proposed as one civil.parcel zone in this run. Nothing is saved until the person applies it. This is a reference, not a survey."
      : "Nothing was added to the model. This is a reference, not a survey.",
  };
}

/** `civil.reviewCadastralParcels`: every parcel in one GeoJSON or WKT file, for lot consolidation, each with its own status. */

export interface CivilCadastralParcelsSpec {
  /** The file's text: a GeoJSON FeatureCollection (with a crs member), a WKT GEOMETRYCOLLECTION, a WKT MULTIPOLYGON, or one WKT POLYGON per line. At most 1 MiB, 200 parcels and 10,000 corners in all. */
  readonly text: string;
  /** The file's name. Its ending says the format: `.geojson`, `.json` or `.wkt`. */
  readonly fileName: string;
  /** The file's projected CRS as an EPSG code. It must be the saved site's CRS: nothing is reprojected. */
  readonly crsCode: string;
  /** Specific outlined zone IDs to compare the read parcels against (without modifying or overwriting those zones). */
  readonly compareZoneIds?: readonly string[];
  /** When true (and `compareZoneIds` is omitted), compare the read parcels against every existing `civil.parcel` zone in the model without overwriting them. */
  readonly compareExistingParcels?: boolean;
  /** How far apart a parcel and an existing zone outline may be and still agree. Default 10 mm. */
  readonly tolerance?: Measure | number;
  /** Propose keeping each parcel as one `civil.parcel` zone on this level, saved only when the person applies the run. Nothing is proposed if any parcel was turned away. Existing `civil.parcel` zones are left untouched. */
  readonly keepOnLevel?: string;
  /** Optional: the digest recorded when the file was received, `sha384:` or `sha512:` and lowercase hex. A changed file is refused. */
  readonly digest?: string;
}

export interface CivilCadastralParcels extends Omit<SiteGridPolygons, "parcels"> {
  readonly fileName: string;
  readonly digest?: string;
  /** Each parcel in the file's order, read or turned away, with the zone the run proposes for it (null when nothing is kept). */
  readonly parcels: readonly (SiteGridParcelEntry & { readonly proposedZone: Extract<Command, { type: "create_zone" }> | null })[];
  readonly note: string;
}

export const CADASTRAL_PARCELS_OPTIONS = knownOptionKeys<CivilCadastralParcelsSpec>({
  text: true, fileName: true, crsCode: true, compareZoneIds: true, compareExistingParcels: true, tolerance: true, keepOnLevel: true, digest: true,
});

/** A zone name holds at most 80 characters: shorten the label first, keeping the file it came from. The review keeps the full label. */
const ZONE_NAME_MAX = 80;
function parcelZoneName(label: string, fileName: string): string {
  const suffix = ` (from ${fileName})`;
  if (label.length + suffix.length <= ZONE_NAME_MAX) return `${label}${suffix}`;
  if (suffix.length <= ZONE_NAME_MAX / 2) return `${label.slice(0, ZONE_NAME_MAX - suffix.length - 1).trimEnd()}…${suffix}`;
  return `${`${label}${suffix}`.slice(0, ZONE_NAME_MAX - 1).trimEnd()}…`;
}

/** Read every parcel in the bounded file and verify any supplied digest. Proposes zones only when all parcels were read. Writes nothing. */
export async function reviewParcelsFile(
  model: Parameters<typeof readSiteGridPolygons>[0],
  spec: CivilCadastralParcelsSpec,
  resolved: { readonly toleranceMm?: number; readonly levelId?: string; readonly newZoneId: () => string },
): Promise<CivilCadastralParcels> {
  const { text, fileName, crsCode, digest, compareZoneIds, compareExistingParcels } = spec;
  if (compareZoneIds !== undefined && compareExistingParcels === true) {
    throw new CadastralParcelRefusal("Give either compareZoneIds or compareExistingParcels, not both.");
  }
  let read: SiteGridPolygons;
  try {
    read = readSiteGridPolygons(model, text, {
      fileName,
      crsCode,
      ...(compareZoneIds !== undefined ? { compareZoneIds } : {}),
      ...(compareExistingParcels === true ? { compareZonePurpose: "civil.parcel" } : {}),
      ...(resolved.toleranceMm !== undefined ? { toleranceMm: resolved.toleranceMm } : {}),
    });
  } catch (error) {
    if (error instanceof SiteGridPolygonRefusal) throw new CadastralParcelRefusal(error.message);
    throw error;
  }
  await checkDigest(text, digest);
  // Keeping only some of the lots would leave a consolidation half drawn: keep all or none.
  const keep = resolved.levelId !== undefined && read.refused === 0;
  const levelId = resolved.levelId ?? "";
  const parcels = read.parcels.map((entry) => ({
    ...entry,
    proposedZone: keep && entry.parcel ? {
      type: "create_zone" as const, zoneId: resolved.newZoneId(), name: parcelZoneName(entry.label ?? `Parcel ${entry.index}`, fileName), purpose: "civil.parcel",
      outline: { levelId, outline: entry.parcel.model.map((p) => ({ x: p.x, y: p.y })) },
    } : null,
  }));
  const refusedNote = `${read.refused} of ${read.features} parcels were turned away; see each one's reason.`;
  const overlapNote = read.overlaps.length > 0
    ? ` Found ${read.overlaps.length} overlapping parcel ${read.overlaps.length === 1 ? "pair" : "pairs"}; parcel areas and totalAreaM2 do not subtract overlaps.`
    : "";
  const comparisonNote = read.comparisons
    ? ` Compared against ${read.comparisons.existingZones} existing ${read.comparisons.existingZones === 1 ? "zone" : "zones"} (${read.comparisons.matched} matched, ${read.comparisons.withinTolerance} within tolerance, ${read.comparisons.outsideTolerance} outside tolerance); existing zones are left untouched.`
    : "";
  return {
    ...read,
    fileName,
    ...(digest !== undefined ? { digest } : {}),
    parcels,
    note: keep
      ? `Proposed as ${read.read} civil.parcel zones in this run. Nothing is saved until the person applies it.${overlapNote}${comparisonNote} This is a reference, not a survey.`
      : resolved.levelId !== undefined
        ? `${refusedNote} Nothing was proposed: fix the file and read it again.${overlapNote}${comparisonNote} This is a reference, not a survey.`
        : `${read.refused > 0 ? `${refusedNote} ` : ""}Nothing was added to the model.${overlapNote}${comparisonNote} This is a reference, not a survey.`,
  };
}
