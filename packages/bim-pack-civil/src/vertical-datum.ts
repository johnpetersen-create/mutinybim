import { INTERNAL_ORIGIN, modelToShared, siteOf, type BimElement } from "@permitzip/bim-kernel";

/**
 * Which elevations civil drawings print: the site's vertical datum (NAVD88,
 * NGVD29…) or project elevations (model z, project zero = 0).
 *
 * The datum reading of a model point is its shared elevation
 * (`modelToShared`): the project base point's datum elevation plus the
 * point's height above the base point. That is the same transform survey
 * benchmarks and underlay controls are checked against, so a contour, a spot
 * grade and a benchmark on one sheet agree. Legacy views keep their
 * project elevations. A datum name or benchmark alone cannot establish a
 * vertical tie. A zero shift is indistinguishable from an unset tie in
 * existing site records, so it remains in project elevations.
 */
export const CIVIL_ELEVATION_REFERENCES = ["datum", "project"] as const;
export type CivilElevationReference = (typeof CIVIL_ELEVATION_REFERENCES)[number];

export interface CivilElevationFrame {
  /** Add to a model z (mm) to get the printed elevation (mm). 0 for project elevations. */
  readonly offsetMm: number;
  /** The vertical datum printed elevations are in ("NAVD88"); null when they are project elevations. */
  readonly datum: string | null;
  /** The site's vertical datum, set or not, and project zero's reading in it (for a "PROJECT ZERO =" note). */
  readonly site: { readonly datum: string; readonly projectZeroMm: number } | null;
}

/** The elevations a civil drawing prints for `reference` (default: project elevations). */
export function civilElevationFrame(
  elements: Readonly<Record<string, BimElement>>,
  reference: CivilElevationReference = "project",
): CivilElevationFrame {
  const site = siteOf({ elements });
  const name = site.crs?.verticalDatum;
  const datum = typeof name === "string" ? name.trim() : "";
  const project: CivilElevationFrame = { offsetMm: 0, datum: null, site: null };
  if (!datum || datum.length > 120 || /[\r\n]/.test(datum) || !Number.isFinite(site.basePoint?.z) || !Number.isFinite(site.basePointShared?.elevation)) return project;
  const projectZeroMm = modelToShared(site, INTERNAL_ORIGIN).elevation;
  if (!Number.isFinite(projectZeroMm) || projectZeroMm === 0) return project;
  const siteDatum = { datum, projectZeroMm };
  return reference !== "datum" ? { offsetMm: 0, datum: null, site: siteDatum } : { offsetMm: projectZeroMm, datum, site: siteDatum };
}

/** A stored view setting read as a reference; anything else is the default. */
export function civilElevationReferenceOf(value: unknown): CivilElevationReference {
  return value === "datum" ? "datum" : "project";
}

/** Only active site and grading overlays label the elevation reference.
 * Turning one off restores the original plan's project elevations. */
export function civilViewElevationFrame(elements: Readonly<Record<string, BimElement>>, hints: unknown): CivilElevationFrame {
  const settings = hints as { mode?: unknown; elevations?: unknown } | undefined;
  return civilElevationFrame(elements, settings?.mode === "grading" || settings?.mode === "site_plan" ? civilElevationReferenceOf(settings.elevations) : "project");
}
