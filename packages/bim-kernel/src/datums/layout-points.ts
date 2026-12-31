// SPDX-License-Identifier: Apache-2.0
import { supportAnchorPoints } from "../anchor-points";
import { levelOf } from "../fields/providers/level-room";
import { openingBottomOffsetMm } from "../hosting/voids";
import { wallBaseAtMm } from "../placement/wall-span";
import { SITE_ID, modelToShared, sharedToModel, siteOf, type SiteFrame, type SiteLinearUnit, type SitePoint } from "../site";
import { isPlaced } from "../placement/types";
import { partBaseMm } from "../spatial";
import { DEFAULT_SETTINGS, type BimElement, type ModelState, type Revision, type Vec2 } from "../types";
import { gridArcMeetings, gridCurveOf } from "./grid-curve";
import { elementsOfKind } from "../store";

/**
 * Layout points: named points a field crew stakes out with a total station or
 * a robotic layout tool, written as a point file in the site's survey system.
 *
 * Any reader can make the points (grid intersections, wall corners, wall
 * sleeves and part insertion points here, and the ceiling anchor drill points
 * of `supportAnchorPoints`; other readers hand their own) as
 * `LayoutPoint`s in model millimetres. One writer turns them into site
 * coordinates with the model's saved survey basis, and refuses without one.
 * It never guesses coordinates.
 *
 * Site coordinates: the shared coordinates of `site.ts` (project base point,
 * its shared coordinates, true north), then the saved combined grid scale
 * factor applied to horizontal distances from the project base point, then the
 * saved CRS linear unit. Elevations are not scaled.
 */

/** One point to stake: a name the crew reads, a code (`grid`, `wall`, `sleeve`, `part`, `anchor`...) and its model position, mm. */
export interface LayoutPoint {
  readonly name: string;
  readonly code: string;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Optional anchor type recorded on a support (`code: "anchor"`), omitted when unstated. */
  readonly anchorType?: string;
  /** Optional stated embedment depth recorded on a support (`code: "anchor"`), model mm, omitted when unstated. */
  readonly embedmentMm?: number;
}

/** The codes the readers here give. Any short code is accepted from other readers. */
export const LAYOUT_POINT_CODES = ["grid", "wall", "sleeve", "part", "anchor"] as const;

/** At most this many points in one file. */
export const MAX_LAYOUT_POINTS = 5000;
const NAME_RE = /^[^\r\n,"]{1,40}$/;
const CODE_RE = /^[A-Za-z0-9_-]{1,16}$/;

/** The survey basis a point file is written in, as saved on the model. */
export interface LayoutBasis {
  readonly crsCode?: string;
  readonly crsLabel?: string;
  readonly horizontalDatum?: string;
  readonly verticalDatum?: string;
  readonly linearUnit: SiteLinearUnit;
  /** Combined grid scale factor applied to horizontal distances from the project base point (1 when not saved). */
  readonly gridScaleFactor: number;
  /** Project base point, model mm. */
  readonly basePoint: SitePoint;
  /** Its saved shared coordinates, mm. */
  readonly basePointShared: { readonly eastWest: number; readonly northSouth: number; readonly elevation: number };
  /** Survey point, model mm. */
  readonly surveyPoint: SitePoint;
  readonly trueNorthDeg: number;
}

/** Where a point is on the site, in the CRS linear unit. */
export interface LayoutSiteCoordinates {
  readonly northing: number;
  readonly easting: number;
  readonly elevation: number;
}

/** Column order of the coordinates in a point file. Regions differ; the default is northing first. */
export type LayoutColumnOrder = "northing_easting" | "easting_northing";

const MM_PER_UNIT: Readonly<Record<SiteLinearUnit, number>> = { m: 1000, ft: 304.8, ftUS: 1_200_000 / 3937 };
const UNIT_WORDS: Readonly<Record<SiteLinearUnit, string>> = { m: "metres", ft: "international feet", ftUS: "US survey feet" };

/** What to set before a point file can be written. */
export const LAYOUT_BASIS_MISSING =
  "This model has no saved survey basis. Set the project base point and true north (Manage > Survey point, or set_project_origin and set_true_north) and a projected coordinate system with its code and linear unit (set_site_crs, building.setSiteCrs in a script). Nothing was written.";

/** The model's saved survey basis, or a sentence saying what is missing. */
export function layoutBasisOf(model: Pick<ModelState, "elements">): { readonly basis: LayoutBasis } | { readonly problem: string } {
  const el: BimElement | undefined = model.elements[SITE_ID];
  if (!el || el.kind !== "site") return { problem: LAYOUT_BASIS_MISSING };
  const site = siteOf(model);
  const crs = site.crs;
  if (!crs?.linearUnit || !(crs.crsCode?.trim() || crs.crsLabel?.trim())) return { problem: LAYOUT_BASIS_MISSING };
  const k = crs.gridScaleFactor ?? 1;
  if (!(Number.isFinite(k) && k > 0)) return { problem: `The saved grid scale factor (${String(k)}) can't be used. Nothing was written.` };
  return {
    basis: {
      ...(crs.crsCode?.trim() ? { crsCode: crs.crsCode.trim() } : {}),
      ...(crs.crsLabel?.trim() ? { crsLabel: crs.crsLabel.trim() } : {}),
      ...(crs.horizontalDatum ? { horizontalDatum: crs.horizontalDatum } : {}),
      ...(crs.verticalDatum ? { verticalDatum: crs.verticalDatum } : {}),
      linearUnit: crs.linearUnit,
      gridScaleFactor: k,
      basePoint: site.basePoint,
      basePointShared: site.basePointShared,
      surveyPoint: site.surveyPoint,
      trueNorthDeg: site.trueNorthDeg,
    },
  };
}

function frameOf(b: LayoutBasis): SiteFrame {
  return { basePoint: b.basePoint, basePointShared: b.basePointShared, trueNorthDeg: b.trueNorthDeg, surveyPoint: b.surveyPoint };
}

/** A model point (mm) on the site, in the basis's linear unit. */
export function layoutPointToSite(basis: LayoutBasis, p: SitePoint): LayoutSiteCoordinates {
  const s = modelToShared(frameOf(basis), p);
  const k = basis.gridScaleFactor;
  const o = basis.basePointShared;
  const u = MM_PER_UNIT[basis.linearUnit];
  return {
    easting: (o.eastWest + k * (s.eastWest - o.eastWest)) / u,
    northing: (o.northSouth + k * (s.northSouth - o.northSouth)) / u,
    elevation: s.elevation / u,
  };
}

/** The model point (mm) at site coordinates in the basis's linear unit: the inverse of `layoutPointToSite`. */
export function layoutPointFromSite(basis: LayoutBasis, c: LayoutSiteCoordinates): SitePoint {
  const k = basis.gridScaleFactor;
  const o = basis.basePointShared;
  const u = MM_PER_UNIT[basis.linearUnit];
  return sharedToModel(frameOf(basis), {
    eastWest: o.eastWest + (c.easting * u - o.eastWest) / k,
    northSouth: o.northSouth + (c.northing * u - o.northSouth) / k,
    elevation: c.elevation * u,
  });
}

/** The basis in one line, as the file's manifest records it. */
export function describeLayoutBasis(b: LayoutBasis): string {
  const crs = [b.crsCode, b.crsLabel && b.crsLabel !== b.crsCode ? b.crsLabel : undefined].filter(Boolean).join(" ");
  const u = MM_PER_UNIT[b.linearUnit];
  const f = (mm: number) => (mm / u).toFixed(3);
  return `${crs} in ${UNIT_WORDS[b.linearUnit]}${b.verticalDatum ? `, elevations ${b.verticalDatum}` : ""}; project base point E ${f(b.basePointShared.eastWest)} N ${f(b.basePointShared.northSouth)} elev ${f(b.basePointShared.elevation)}; true north ${b.trueNorthDeg}°; grid scale factor ${b.gridScaleFactor}`;
}

/** Problems with a point list, in words; empty when it can be written. */
export function layoutPointProblems(points: readonly LayoutPoint[]): string[] {
  const out: string[] = [];
  if (points.length === 0) out.push("There are no points to write.");
  if (points.length > MAX_LAYOUT_POINTS) out.push(`A point file holds at most ${MAX_LAYOUT_POINTS} points, not ${points.length}. Split it by level or area.`);
  const seen = new Set<string>();
  for (const [i, p] of points.entries()) {
    const at = `Point ${i + 1}${typeof p?.name === "string" ? ` (${JSON.stringify(p.name)})` : ""}`;
    if (!p || typeof p.name !== "string" || !NAME_RE.test(p.name.trim())) out.push(`${at} needs a name of 1 to 40 characters without commas, quotes or line breaks.`);
    if (!p || typeof p.code !== "string" || !CODE_RE.test(p.code)) out.push(`${at} needs a code of 1 to 16 letters, digits, - or _ (grid, wall, sleeve, part, anchor).`);
    if (!p || ![p.x, p.y, p.z].every((v) => typeof v === "number" && Number.isFinite(v))) out.push(`${at} needs a finite x, y and z in model millimetres.`);
    if (p && p.anchorType !== undefined && (typeof p.anchorType !== "string" || !p.anchorType.trim() || p.anchorType.trim().length > 80 || /[\r\n]/.test(p.anchorType))) {
      out.push(`${at} anchorType must be 1 to 80 characters without line breaks.`);
    }
    if (p && p.embedmentMm !== undefined && (typeof p.embedmentMm !== "number" || !Number.isFinite(p.embedmentMm) || p.embedmentMm <= 0)) {
      out.push(`${at} embedmentMm must be a finite length greater than zero.`);
    }
    const key = typeof p?.name === "string" ? p.name.trim() : "";
    if (key && seen.has(key)) out.push(`${at}: the name is used twice. A crew stakes a point by its name, so each must be unique.`);
    seen.add(key);
    if (out.length >= 8) break;
  }
  return out;
}

/** Which points to take from one level. */
export interface LayoutPointSelection {
  readonly levelId: string;
  /** Every crossing of the shared grid lines at the level elevation, named `<letter grid>-<number grid>` (A-3). */
  readonly gridIntersections?: boolean;
  /** Both ends of each named wall's axis at its base, named `<wall>-S` and `<wall>-E`. */
  readonly wallCorners?: readonly string[];
  /** The centre of every plain opening (a sleeve or cored hole) in a wall on the level, named by its mark or id. */
  readonly sleeves?: boolean;
  /** The insertion point of each named placed part on the level (its position at the level plus its offset), named by its mark or id. */
  readonly parts?: readonly string[];
  /**
   * Ceiling anchor drill points (`supportAnchorPoints`): `true` for every
   * support on the level that declares the run it carries, or the support ids
   * to take. Each hole is named `<support mark or id>-A<n>`, numbered per
   * support as sheet E-105 rings them, at the drill elevation. A rod with
   * nothing above it, or a hole inside a slab opening, is listed in `skipped`
   * and never written.
   */
  readonly anchors?: true | readonly string[];
}

/** The model elements defining a point, for live schedule selection. */
export interface ModelLayoutPoint extends LayoutPoint {
  readonly sourceIds: readonly string[];
}

export interface LayoutPointsRead {
  readonly points: readonly ModelLayoutPoint[];
  /** What was asked for and could not be taken, in words. */
  readonly skipped: readonly string[];
}

const live = (el: BimElement | undefined): el is BimElement => !!el && !(el as { deleted?: boolean }).deleted;

function crossing(a0: Vec2, a1: Vec2, b0: Vec2, b1: Vec2): Vec2 | null {
  const r = { x: a1.x - a0.x, y: a1.y - a0.y };
  const s = { x: b1.x - b0.x, y: b1.y - b0.y };
  const den = r.x * s.y - r.y * s.x;
  const lr = Math.hypot(r.x, r.y);
  const ls = Math.hypot(s.x, s.y);
  if (lr < 1e-6 || ls < 1e-6 || Math.abs(den) < 1e-9 * lr * ls) return null;
  const t = ((b0.x - a0.x) * s.y - (b0.y - a0.y) * s.x) / den;
  const u = ((b0.x - a0.x) * r.y - (b0.y - a0.y) * r.x) / den;
  const tol = 1; // mm past either end still counts as touching
  if (t * lr < -tol || (t - 1) * lr > tol || u * ls < -tol || (u - 1) * ls > tol) return null;
  return { x: a0.x + t * r.x, y: a0.y + t * r.y };
}

const isNumberLabel = (s: string) => /^\d/.test(s);
/** `A-3`: the lettered grid first, then the numbered one; two of a kind in label order. */
function gridPairName(a: string, b: string): string {
  if (isNumberLabel(a) !== isNumberLabel(b)) return isNumberLabel(a) ? `${b}-${a}` : `${a}-${b}`;
  return a.localeCompare(b, "en", { numeric: true }) <= 0 ? `${a}-${b}` : `${b}-${a}`;
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** The model the anchor read takes, from the elements (it looks at nothing else, as on sheet E-105). */
function anchorModelOf(model: Pick<ModelState, "elements">): ModelState {
  return { modelId: "layout-points", revision: 0 as Revision, elements: model.elements, connections: [], settings: DEFAULT_SETTINGS };
}

/** The layout points a selection names, in a stable order: grid intersections, wall corners, sleeves, parts, then anchors. */
export function readLayoutPoints(model: Pick<ModelState, "elements">, sel: LayoutPointSelection): LayoutPointsRead {
  const elements = model.elements;
  const level = elements[sel.levelId];
  if (!live(level) || level.kind !== "level") return { points: [], skipped: [`${sel.levelId} is not a level.`] };
  const elevation = level.elevationMm;
  const points: ModelLayoutPoint[] = [];
  const skipped: string[] = [];
  const onLevel = (el: BimElement) => levelOf(elements, el)?.id === sel.levelId;

  if (sel.gridIntersections) {
    const grids = elementsOfKind(elements, "grid").filter(live)
      .sort((a, b) => a.label.localeCompare(b.label, "en", { numeric: true }) || a.id.localeCompare(b.id));
    const curves = grids.map(gridCurveOf);
    const named: ModelLayoutPoint[] = [];
    grids.forEach((a, i) => {
      for (let j = i + 1; j < grids.length; j++) {
        const b = grids[j];
        const first = curves[i], second = curves[j];
        if (!b || !first || !second) continue;
        const hits = first.kind === "arc" || second.kind === "arc"
          ? gridArcMeetings(first, second)
          : [crossing(a.start, a.end, b.start, b.end)];
        hits.forEach((at, index) => {
          if (!at) return;
          const pair = gridPairName(a.label.trim() || a.id, b.label.trim() || b.id);
          const name = hits.length > 1 ? `${pair}-${index + 1}` : pair;
          named.push({ sourceIds: [a.id, b.id], name, code: "grid", x: r3(at.x), y: r3(at.y), z: elevation });
        });
      }
    });
    if (grids.length < 2) skipped.push(`Fewer than two grid lines are drawn, so there are no grid intersections.`);
    for (const point of named.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }))) points.push(point);
  }

  for (const id of sel.wallCorners ?? []) {
    const wall = elements[id];
    if (!live(wall) || wall.kind !== "wall") {
      skipped.push(`${id} is not a wall.`);
      continue;
    }
    if (!onLevel(wall)) {
      skipped.push(`Wall ${id} is not on ${level.name}.`);
      continue;
    }
    const len = Math.hypot(wall.end.x - wall.start.x, wall.end.y - wall.start.y);
    points.push({ sourceIds: [id], name: `${id}-S`, code: "wall", x: r3(wall.start.x), y: r3(wall.start.y), z: r3(elevation + wallBaseAtMm(wall, 0)) });
    points.push({ sourceIds: [id], name: `${id}-E`, code: "wall", x: r3(wall.end.x), y: r3(wall.end.y), z: r3(elevation + wallBaseAtMm(wall, len)) });
  }

  if (sel.sleeves) {
    const sleeves = elementsOfKind(elements, "opening")
      .filter(el => live(el) && el.openingType === "opening")
      .filter((o) => {
        const host = elements[o.hostId];
        return live(host) && host.kind === "wall" && onLevel(host);
      })
      .sort((a, b) => (a.mark || a.id).localeCompare(b.mark || b.id, "en", { numeric: true }) || a.id.localeCompare(b.id));
    for (const o of sleeves) {
      const bottom = openingBottomOffsetMm(o, elements);
      points.push({ sourceIds: [o.id], name: o.mark?.trim() || o.id, code: "sleeve", x: r3(o.position.x), y: r3(o.position.y), z: r3(elevation + bottom + o.height / 2) });
    }
    if (sleeves.length === 0) skipped.push(`No wall on ${level.name} has a plain opening (sleeve).`);
  }

  for (const id of sel.parts ?? []) {
    const part = elements[id];
    if (!live(part) || part.kind !== "part") {
      skipped.push(`${id} is not a part.`);
      continue;
    }
    if (!isPlaced(part)) {
      skipped.push(`Part ${part.mark || id} is not placed yet.`);
      continue;
    }
    if (part.levelId !== sel.levelId) {
      skipped.push(`Part ${part.mark || id} is not on ${level.name}.`);
      continue;
    }
    points.push({ sourceIds: [id], name: part.mark?.trim() || id, code: "part", x: r3(part.position.x), y: r3(part.position.y), z: r3(partBaseMm(model, part)) });
  }

  if (sel.anchors) {
    const asked = sel.anchors === true ? undefined : sel.anchors;
    const set = supportAnchorPoints(anchorModelOf(model), { levelIds: [sel.levelId], ...(asked ? { supportIds: asked } : {}) });
    const perSupport = new Map<string, number>();
    for (const p of set.points) {
      const n = (perSupport.get(p.supportId) ?? 0) + 1;
      perSupport.set(p.supportId, n);
      const name = `${p.mark.trim() || p.supportId}-A${n}`;
      if (p.openingDistanceMm === 0 && p.beamId === null) {
        skipped.push(`Anchor ${name} is inside an opening in ${p.hostSlabId}: nothing to drill into, so it is not in the file.`);
        continue;
      }
      points.push({
        sourceIds: [p.supportId, ...(p.beamId ? [p.beamId] : [p.hostSlabId])],
        name,
        code: "anchor",
        x: p.at.x,
        y: p.at.y,
        z: p.at.z,
        ...(p.anchorType !== undefined ? { anchorType: p.anchorType } : {}),
        ...(p.embedmentMm !== undefined ? { embedmentMm: p.embedmentMm } : {}),
      });
    }
    for (const u of set.unhosted) skipped.push(`Anchor ${u.id} of ${u.mark || u.supportId}: ${u.reason} It is not in the file.`);
    for (const s of set.skipped) skipped.push(s.reason);
    if (asked === undefined && set.points.length === 0 && set.unhosted.length === 0) skipped.push(`No support on ${level.name} declares the run it carries, so there are no anchor points.`);
  }
  return { points, skipped };
}

/** Identical precision and zero handling for the printed table and point file. */
export function layoutCoordinateText(value: number): string {
  const text = value.toFixed(4);
  return text === "-0.0000" ? "0.0000" : text;
}
