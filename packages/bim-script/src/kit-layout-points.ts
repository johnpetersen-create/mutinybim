// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, isReadonlyArray, layoutCoordinateText } from "@permitzip/bim-kernel";
import { describeLayoutBasis, layoutBasisOf, layoutPointToSite, readLayoutPoints, type LayoutPoint } from "@permitzip/bim-kernel/formats";
import { ScriptRunError, type ScriptContext } from "./context";
import { levelOf } from "./levels";
import { assertKnownOptions, knownOptionKeys } from "./option-keys";
import type { ScriptLayoutPoint } from "./output";
import { onWorking } from "./working";

/**
 * Layout points for field layout crews: named points (grid intersections, wall
 * corners, sleeves) with their site coordinates in the model's saved survey
 * system, ready for `documents.exportModel(ctx, { format: "layout-points-csv", points })`.
 * Any other reader can hand the same `{ name, code, local }` rows to the export.
 */

/** What to take from the level: every grid intersection, both ends of named walls, or every wall sleeve (plain wall opening). */
export type LayoutPointInclude = "grid_intersections" | "sleeves" | { readonly walls: readonly string[]; readonly at?: "corners" };

export interface LayoutPointsSpec {
  /** Level id or name. */
  readonly level: string;
  readonly include: readonly LayoutPointInclude[];
}
const LAYOUT_POINTS_OPTIONS = knownOptionKeys<LayoutPointsSpec>({ level: true, include: true });

/** One point: `local` in model millimetres, `site` in the saved CRS unit (null when the model has no survey basis). */
export interface LayoutPointRow {
  readonly name: string;
  readonly code: string;
  readonly local: { readonly x: number; readonly y: number; readonly z: number };
  readonly site: { readonly northing: number; readonly easting: number; readonly elevation: number } | null;
}

export interface LayoutPointSet {
  readonly points: readonly LayoutPointRow[];
  /** The saved survey basis in words, or null when there is none (`basisProblem` says what to set). */
  readonly basis: string | null;
  readonly unit: "m" | "ft" | "ftUS" | null;
  readonly basisProblem?: string;
  /** What was asked for and could not be taken. */
  readonly skipped: readonly string[];
}

const r4 = (v: number) => Number(layoutCoordinateText(v));

export function layoutPoints(ctx: ScriptContext, spec: LayoutPointsSpec): LayoutPointSet {
  if (spec) assertKnownOptions(spec, LAYOUT_POINTS_OPTIONS, "documents.layoutPoints");
  if (!spec || typeof spec.level !== "string" || !spec.level.trim()) throw new ScriptRunError('documents.layoutPoints needs a level: { level: "Level 1", include: ["grid_intersections"] }.');
  if (!isReadonlyArray(spec.include) || spec.include.length === 0) throw new ScriptRunError('documents.layoutPoints needs include: ["grid_intersections", "sleeves", { walls: [ids] }].');
  // With the levels read, a level that isn't there is refused with the levels
  // there are (or "none yet" and how to make one); only a script that didn't
  // read them falls through to the hint below.
  const resolved = levelOf(ctx, spec.level.trim(), "documents.layoutPoints: the level");
  return onWorking(ctx, "documents.layoutPoints", (model): LayoutPointSet => {
    const wanted = resolved;
    const direct = model.elements[wanted];
    const level = direct?.kind === "level" ? direct : elementsOfKind(model.elements, "level").find((el) => el.name.toLowerCase() === wanted.toLowerCase());
    if (!level || level.kind !== "level") throw new ScriptRunError(`Level "${spec.level}" isn't in what this script reads. Add levels: true to reads.`);
    let gridIntersections = false;
    let sleeves = false;
    const wallCorners: string[] = [];
    for (const item of spec.include) {
      if (item === "grid_intersections") gridIntersections = true;
      else if (item === "sleeves") sleeves = true;
      else if (item && typeof item === "object" && isReadonlyArray(item.walls) && item.walls.every(id => typeof id === "string" && id.trim()) && (item.at === undefined || item.at === "corners")) wallCorners.push(...item.walls);
      else throw new ScriptRunError(`documents.layoutPoints can't include ${JSON.stringify(item)}: use "grid_intersections", "sleeves" or { walls: [ids], at: "corners" }.`);
    }
    const read = readLayoutPoints(model, { levelId: level.id, gridIntersections, sleeves, wallCorners });
    const found = layoutBasisOf(model);
    const basis = "basis" in found ? found.basis : null;
    return {
      points: read.points.map((p) => {
        const site = basis ? layoutPointToSite(basis, p) : null;
        return {
          name: p.name,
          code: p.code,
          local: { x: p.x, y: p.y, z: p.z },
          site: site ? { northing: r4(site.northing), easting: r4(site.easting), elevation: r4(site.elevation) } : null,
        };
      }),
      basis: basis ? describeLayoutBasis(basis) : null,
      unit: basis?.linearUnit ?? null,
      ...("problem" in found ? { basisProblem: found.problem } : {}),
      skipped: read.skipped,
    };
  });
}

/** The rows of a point set as an export request carries them. */
export function layoutPointsForExport(points: LayoutPointSet | readonly LayoutPointRow[]): ScriptLayoutPoint[] {
  const rows = isReadonlyArray(points) ? points : points?.points;
  if (!isReadonlyArray(rows) || rows.length === 0) throw new ScriptRunError("documents.exportModel points: give the result of documents.layoutPoints, or a non-empty list of { name, code, local: { x, y, z } }.");
  return rows.map((r, i): LayoutPoint => {
    const local = r?.local;
    if (!r || typeof r.name !== "string" || typeof r.code !== "string" || !local || ![local.x, local.y, local.z].every((v) => typeof v === "number" && Number.isFinite(v))) {
      throw new ScriptRunError(`documents.exportModel points: point ${i + 1} needs a name, a code and local { x, y, z } in model millimetres.`);
    }
    return { name: r.name, code: r.code, x: local.x, y: local.y, z: local.z };
  });
}
