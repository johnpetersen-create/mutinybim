// SPDX-License-Identifier: Apache-2.0
import { matchesContentDigest, parseContentDigest, readSiteGridPolygon, SiteGridPolygonRefusal, utf8Bytes, type Command, type SiteGridPolygon } from "@permitzip/bim-kernel";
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
  if (digest !== undefined) {
    const pin = typeof digest === "string" ? parseContentDigest(digest) : null;
    if (!pin || (pin.alg !== "sha384" && pin.alg !== "sha512")) throw new CadastralParcelRefusal("Give the recorded digest as sha384: or sha512: and lowercase hex.");
    if (!(await matchesContentDigest(utf8Bytes(text), digest))) throw new CadastralParcelRefusal(`The file's text doesn't match the ${pin.alg} digest recorded for it.`);
  }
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
