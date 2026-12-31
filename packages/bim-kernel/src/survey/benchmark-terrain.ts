// SPDX-License-Identifier: Apache-2.0
import { layoutBasisOf, layoutPointFromSite } from "../datums/layout-points";
import { querySurfaceElevation, terrainRecords } from "../placement/terrain-query";
import { modelToShared, siteElevationMm, siteOf } from "../site";
import { isLiveElement } from "../store";
import type { ModelState } from "../types";
import { surveyUnitMm } from "./control-list";

/**
 * One terrain surface read at each saved site benchmark.
 *
 * Downloaded terrain often follows treetops and roofs, and its grid is coarse,
 * so a difference is something to look into and not proof that either is
 * wrong. Heights in two datums are never compared or converted: the caller
 * says which datum the terrain is in, since a surface doesn't store one.
 */
export interface BenchmarkTerrainSpec {
  readonly surfaceId: string;
  /** The height datum the terrain's source states, such as "EGM2008". */
  readonly terrainDatum: string;
  readonly toleranceMm: number;
}

export interface BenchmarkTerrainRow {
  readonly benchmarkId: string;
  readonly name: string;
  readonly status: "agrees" | "differs" | "not_comparable";
  /** Both above the site's height datum. */
  readonly benchmarkMm: number;
  readonly terrainMm: number | null;
  /** Terrain minus benchmark. */
  readonly differenceMm: number | null;
  readonly reason: string | null;
}

export interface BenchmarkTerrainReport {
  readonly surfaceId: string;
  readonly siteDatum: string | null;
  readonly terrainDatum: string;
  readonly toleranceMm: number;
  /** Height of project zero above the site's datum, which every terrain height was read from. */
  readonly projectZeroMm: number;
  /** Where each datum came from and what ties the terrain to it, to print beside the rows. */
  readonly basis: string;
  readonly rows: readonly BenchmarkTerrainRow[];
  readonly counts: Readonly<Record<BenchmarkTerrainRow["status"], number>>;
  /** What a difference can and can't mean. */
  readonly note: string;
}

export const BENCHMARK_TERRAIN_NOTE = "Terrain can include trees and roofs, and its grid is coarse, so a difference isn't proof of an error.";
const tenth = (mm: number) => Math.round(mm * 10) / 10 + 0;
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

export function compareBenchmarksWithTerrain(model: Pick<ModelState, "elements">, spec: BenchmarkTerrainSpec): BenchmarkTerrainReport {
  const terrainDatum = spec.terrainDatum.trim();
  if (!terrainDatum) throw new Error("Say which height datum the terrain is in, as its source states it.");
  if (!(Number.isFinite(spec.toleranceMm) && spec.toleranceMm >= 0)) throw new Error("Give the tolerance as a length of 0 or more.");
  const surface = model.elements[spec.surfaceId];
  if (!isLiveElement(surface)) throw new Error(`There is no surface ${spec.surfaceId} in the model.`);
  if (!terrainRecords(model.elements).some((el) => el.id === surface.id)) throw new Error(`${spec.surfaceId} isn't a terrain surface (its kind is ${surface.kind.replaceAll("_", " ")}). Give the id of the terrain to read.`);
  const site = siteOf(model);
  const siteDatum = site.crs?.verticalDatum?.trim() || null;
  const read = layoutBasisOf(model);
  const projectZeroMm = modelToShared(site, { x: 0, y: 0, z: 0 }).elevation;
  // To the millimetre, as printed, so the caution below goes by the figure a person reads. `+ 0` drops a minus on zero.
  const printedZeroMm = Math.round(projectZeroMm) + 0;
  const basis = [
    siteDatum ? `The site's saved height datum is ${siteDatum}.` : "The site has no saved height datum.",
    `The terrain's, ${terrainDatum}, was stated for this check: a surface doesn't store one.`,
    `Terrain heights are read from project zero, which the site puts at ${(printedZeroMm / 1000).toFixed(3)} m.`,
    ...(printedZeroMm === 0 ? [`A site nobody tied to ${siteDatum ?? "a datum"} reads the same, so check that it was.`] : []),
  ].join(" ");
  // A reason that holds for every benchmark, so nothing is compared.
  const whole = !siteDatum ? "The site has no saved height datum. Save it first (building.setSiteCrs)."
    : !same(siteDatum, terrainDatum) ? `The terrain is in ${terrainDatum} and the benchmarks are in ${siteDatum}. Heights in different datums aren't compared.`
    : "problem" in read ? "The site has no saved coordinate system and unit, so its benchmarks can't be placed on the terrain. Save them first (building.setSiteCrs)."
    // Imported terrain is stored relative to the site's own elevation. Untied, every height would be off by it.
    : projectZeroMm === 0 && siteElevationMm(site) !== 0 ? `The site's elevation is set but project zero isn't tied to ${siteDatum}. Set its elevation there first (projectBaseElevation in building.setSiteCrs).`
    : null;
  const rows = (site.crs?.benchmarks ?? []).map((b): BenchmarkTerrainRow => {
    const base = { benchmarkId: b.id, name: b.name, benchmarkMm: b.elevationMm };
    const not = (reason: string): BenchmarkTerrainRow => ({ ...base, status: "not_comparable", terrainMm: null, differenceMm: null, reason });
    if (whole !== null || "problem" in read) return not(whole ?? "");
    if (b.eastingMm === undefined || b.northingMm === undefined) return not(`${b.name} has no saved easting and northing.`);
    const unit = surveyUnitMm(read.basis.linearUnit);
    const at = layoutPointFromSite(read.basis, { easting: b.eastingMm / unit, northing: b.northingMm / unit, elevation: b.elevationMm / unit });
    const ground = querySurfaceElevation(model.elements, at.x, at.y, { filter: (el) => el.id === spec.surfaceId, includeSlope: false });
    if (!ground) return not(`${b.name} is outside the terrain.`);
    const terrainMm = modelToShared(site, { x: at.x, y: at.y, z: ground.elevationMm }).elevation;
    const difference = terrainMm - b.elevationMm;
    return { ...base, status: Math.abs(difference) <= spec.toleranceMm + 1e-6 ? "agrees" : "differs", terrainMm: tenth(terrainMm), differenceMm: tenth(difference), reason: null };
  });
  const counts = { agrees: 0, differs: 0, not_comparable: 0 };
  for (const row of rows) counts[row.status]++;
  return { surfaceId: spec.surfaceId, siteDatum, terrainDatum, toleranceMm: spec.toleranceMm, projectZeroMm: tenth(projectZeroMm), basis, rows, counts, note: BENCHMARK_TERRAIN_NOTE };
}
