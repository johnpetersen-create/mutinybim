// SPDX-License-Identifier: Apache-2.0
import { supportAnchorPoints } from "../anchor-points";
import { levelOf } from "../fields/providers/level-room";
import { tiltedZ } from "../geometry";
import { hostVoidsOf, openingBottomOffsetMm } from "../hosting/voids";
import { polygonAreaAndCentroid } from "../placement/geometric-math";
import { inspectPlanRings } from "../placement/plan-rings";
import { slabTop } from "../placement/slab-top";
import { columnVerticalSpan } from "../placement/top-tie";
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
export const LAYOUT_POINT_CODES = ["grid", "wall", "sleeve", "floor_sleeve", "column_center", "part", "anchor"] as const;

/** Instance value key for an explicit stable point name stored on an element (`set_element_values`). */
export const LAYOUT_POINT_NAME_KEY = "layout.point_name";
/** Legacy/unprefixed alias also honoured on read when `layout.point_name` is absent. */
export const LAYOUT_POINT_NAME_ALIAS_KEY = "layout_point_name";

/** At most this many points in one file. */
export const MAX_LAYOUT_POINTS = 5000;
const NAME_RE = /^[^\r\n,"]{1,40}$/;
const CODE_RE = /^[A-Za-z0-9_-]{1,16}$/;

/** Why a `layout.point_name` value can't be saved via `set_element_values`, or null when valid (or clearing). */
export function layoutPointNameValueRefusal(value: unknown): string | null {
  if (value === null) return null;
  if (typeof value !== "string") return "Layout point name must be text.";
  if (!NAME_RE.test(value.trim())) return "Layout point name must be 1 to 40 characters without commas, quotes or line breaks.";
  return null;
}

/** Explicit stable layout point name stored on an element, or null when unstated. */
export function storedLayoutPointName(el: BimElement | undefined): string | null {
  if (!el || !("values" in el) || !el.values) return null;
  const vals = el.values as Readonly<Record<string, unknown>>;
  const raw = vals[LAYOUT_POINT_NAME_KEY] ?? vals[LAYOUT_POINT_NAME_ALIAS_KEY];
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function elementMarkOf(el: BimElement): string | null {
  if ("mark" in el && typeof el.mark === "string" && el.mark.trim()) return el.mark.trim();
  if ("values" in el && el.values) {
    const mark = (el.values as Readonly<Record<string, unknown>>).mark;
    if (typeof mark === "string" && mark.trim()) return mark.trim();
  }
  return null;
}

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
    if (!p || typeof p.code !== "string" || !CODE_RE.test(p.code)) out.push(`${at} needs a code of 1 to 16 letters, digits, - or _ (grid, wall, sleeve, floor_sleeve, column_center, part, anchor).`);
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
  /** Both ends of each named wall's axis at its base, named `<wall>-S` and `<wall>-E` (or `<layout.point_name>-S` / `-E`). */
  readonly wallCorners?: readonly string[];
  /** The centre of every plain opening (a sleeve or cored hole) in a wall on the level, named by its stored `layout.point_name`, mark or id. */
  readonly sleeves?: boolean;
  /**
   * Floor sleeves and slab openings on the level: native slab holes (`placement.holes`),
   * hosted slab voids, and placed parts cast into a slab on the level (`castInId`).
   */
  readonly floorSleeves?: boolean;
  /**
   * Column centreline plan coordinates at column base elevation: `true` for every
   * column on the level, or the column ids to take. Named by stored `layout.point_name`, mark or id.
   */
  readonly columnCenters?: true | readonly string[];
  /** The insertion point of each named placed part on the level (its position at the level plus its offset), named by its stored `layout.point_name`, mark or id. */
  readonly parts?: readonly string[];
  /**
   * Ceiling anchor drill points (`supportAnchorPoints`): `true` for every
   * support on the level that declares the run it carries, or the support ids
   * to take. Each hole is named `<stored layout.point_name, mark or id>-A<n>`, numbered per
   * support as sheet E-105 rings them, at the drill elevation. A rod with
   * nothing above it, or a hole inside a slab opening, is listed in `skipped`
   * and never written.
   */
  readonly anchors?: true | readonly string[];
  /** Optional plan bounding box (model mm); when set, only points whose `(x, y)` falls inside `[min, max]` are kept. */
  readonly bounds?: { readonly min: Vec2; readonly max: Vec2 };
}

/** A duplicate point name shared by two or more points in one read. */
export interface LayoutPointDuplicate {
  readonly name: string;
  readonly sourceIds: readonly (readonly string[])[];
  readonly message: string;
}

/** The model elements defining a point, for live schedule selection. */
export interface ModelLayoutPoint extends LayoutPoint {
  readonly sourceIds: readonly string[];
}

export interface LayoutPointsRead {
  readonly points: readonly ModelLayoutPoint[];
  /** What was asked for and could not be taken, in words. */
  readonly skipped: readonly string[];
  /** Present only when two or more points share the same name (never silently colliding). */
  readonly duplicates?: readonly LayoutPointDuplicate[];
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
    const baseName = storedLayoutPointName(wall) ?? id;
    points.push({ sourceIds: [id], name: `${baseName}-S`, code: "wall", x: r3(wall.start.x), y: r3(wall.start.y), z: r3(elevation + wallBaseAtMm(wall, 0)) });
    points.push({ sourceIds: [id], name: `${baseName}-E`, code: "wall", x: r3(wall.end.x), y: r3(wall.end.y), z: r3(elevation + wallBaseAtMm(wall, len)) });
  }

  if (sel.sleeves) {
    const sleeves = elementsOfKind(elements, "opening")
      .filter(el => live(el) && el.openingType === "opening")
      .filter((o) => {
        const host = elements[o.hostId];
        return live(host) && host.kind === "wall" && onLevel(host);
      })
      .map((o) => ({ o, name: storedLayoutPointName(o) ?? (o.mark?.trim() || o.id) }))
      .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.o.id.localeCompare(b.o.id));
    for (const { o, name } of sleeves) {
      const bottom = openingBottomOffsetMm(o, elements);
      points.push({ sourceIds: [o.id], name, code: "sleeve", x: r3(o.position.x), y: r3(o.position.y), z: r3(elevation + bottom + o.height / 2) });
    }
    if (sleeves.length === 0) skipped.push(`No wall on ${level.name} has a plain opening (sleeve).`);
  }

  if (sel.floorSleeves) {
    const slabs = elementsOfKind(elements, "slab")
      .filter((el) => live(el) && onLevel(el))
      .sort((a, b) => a.id.localeCompare(b.id));
    const slabIds = new Set<string>(slabs.map((s) => s.id));
    const floorPts: ModelLayoutPoint[] = [];
    let slabProblemCount = 0;

    for (const slab of slabs) {
      const top = slabTop(slab);
      const topZAt = (pt: Vec2) => r3(elevation + (top.tilt ? tiltedZ(top.topMm, top.tilt, pt) : top.topMm));
      const rings = inspectPlanRings(slab);
      if (rings?.problem) {
        slabProblemCount++;
        skipped.push(`Slab ${slab.id} has unreadable openings (${rings.problem}), so its floor sleeves were skipped.`);
      } else {
        const holes = rings?.holes ?? [];
        const stored = storedLayoutPointName(slab);
        const slabLabel = elementMarkOf(slab) ?? slab.id;
        for (const [i, hole] of holes.entries()) {
          const { centroid } = polygonAreaAndCentroid(hole, []);
          if (!centroid) {
            slabProblemCount++;
            skipped.push(`Opening ${i + 1} in slab ${slab.id} has zero area, so it was skipped.`);
            continue;
          }
          const idx = i + 1;
          const name = stored ? (holes.length === 1 ? stored : `${stored}-${idx}`) : `${slabLabel}-FS${idx}`;
          floorPts.push({ sourceIds: [slab.id], name, code: "floor_sleeve", x: r3(centroid.x), y: r3(centroid.y), z: topZAt(centroid) });
        }
      }
      for (const v of hostVoidsOf(elements, slab.id)) {
        const el = elements[v.elementId];
        if (!live(el) || el.id === slab.id) continue;
        const { centroid } = polygonAreaAndCentroid(v.profile, []);
        if (!centroid) continue;
        const name = storedLayoutPointName(el) ?? elementMarkOf(el) ?? el.id;
        floorPts.push({ sourceIds: [el.id, slab.id], name, code: "floor_sleeve", x: r3(centroid.x), y: r3(centroid.y), z: topZAt(centroid) });
      }
    }

    for (const part of elementsOfKind(elements, "part")) {
      if (!live(part) || !isPlaced(part) || !part.castInId || !slabIds.has(part.castInId)) continue;
      const name = storedLayoutPointName(part) ?? (part.mark?.trim() || part.id);
      floorPts.push({
        sourceIds: [part.id, part.castInId],
        name,
        code: "floor_sleeve",
        x: r3(part.position.x),
        y: r3(part.position.y),
        z: r3(partBaseMm(model, part)),
      });
    }

    floorPts.sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || (a.sourceIds[0] ?? "").localeCompare(b.sourceIds[0] ?? ""));
    for (const pt of floorPts) points.push(pt);
    if (floorPts.length === 0 && slabProblemCount === 0) skipped.push(`No floor sleeve or slab opening is on ${level.name}.`);
  }

  if (sel.columnCenters) {
    if (sel.columnCenters === true) {
      const cols = elementsOfKind(elements, "column")
        .filter((el) => live(el) && onLevel(el))
        .map((col) => ({ col, name: storedLayoutPointName(col) ?? elementMarkOf(col) ?? col.id }))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { numeric: true }) || a.col.id.localeCompare(b.col.id));
      for (const { col, name } of cols) {
        const z = columnVerticalSpan(elements, col, elevation).baseZMm;
        points.push({ sourceIds: [col.id], name, code: "column_center", x: r3(col.position.x), y: r3(col.position.y), z: r3(z) });
      }
      if (cols.length === 0) skipped.push(`No column is placed on ${level.name}.`);
    } else {
      const seenCol = new Set<string>();
      for (const id of sel.columnCenters) {
        if (seenCol.has(id)) continue;
        seenCol.add(id);
        const col = elements[id];
        if (!live(col) || col.kind !== "column") {
          skipped.push(`${id} is not a column.`);
          continue;
        }
        if (!onLevel(col)) {
          skipped.push(`Column ${elementMarkOf(col) ?? id} is not on ${level.name}.`);
          continue;
        }
        const name = storedLayoutPointName(col) ?? elementMarkOf(col) ?? col.id;
        const z = columnVerticalSpan(elements, col, elevation).baseZMm;
        points.push({ sourceIds: [col.id], name, code: "column_center", x: r3(col.position.x), y: r3(col.position.y), z: r3(z) });
      }
    }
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
    points.push({ sourceIds: [id], name: storedLayoutPointName(part) ?? (part.mark?.trim() || id), code: "part", x: r3(part.position.x), y: r3(part.position.y), z: r3(partBaseMm(model, part)) });
  }

  if (sel.anchors) {
    const asked = sel.anchors === true ? undefined : sel.anchors;
    const set = supportAnchorPoints(anchorModelOf(model), { levelIds: [sel.levelId], ...(asked ? { supportIds: asked } : {}) });
    const perSupport = new Map<string, number>();
    for (const p of set.points) {
      const n = (perSupport.get(p.supportId) ?? 0) + 1;
      perSupport.set(p.supportId, n);
      const support = elements[p.supportId];
      const baseName = storedLayoutPointName(support) ?? (p.mark.trim() || p.supportId);
      const name = `${baseName}-A${n}`;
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

  const bounds = sel.bounds;
  const kept = bounds
    ? points.filter(
        (pt) =>
          pt.x >= bounds.min.x - 1e-6 &&
          pt.x <= bounds.max.x + 1e-6 &&
          pt.y >= bounds.min.y - 1e-6 &&
          pt.y <= bounds.max.y + 1e-6,
      )
    : points;

  const byName = new Map<string, ModelLayoutPoint[]>();
  for (const pt of kept) {
    const key = pt.name.trim();
    const list = byName.get(key);
    if (list) list.push(pt);
    else byName.set(key, [pt]);
  }
  const duplicates: LayoutPointDuplicate[] = [];
  for (const [name, list] of byName) {
    if (list.length < 2) continue;
    const owners = list.map((pt) => pt.sourceIds[0] ?? "?").join(", ");
    duplicates.push({
      name,
      sourceIds: list.map((pt) => pt.sourceIds),
      message: `Layout point name "${name}" is used by ${list.length} points (${owners}). Set a unique layout.point_name on each element.`,
    });
  }
  return duplicates.length > 0 ? { points: kept, skipped, duplicates } : { points: kept, skipped };
}

/** Identical precision and zero handling for the printed table and point file. */
export function layoutCoordinateText(value: number): string {
  const text = value.toFixed(4);
  return text === "-0.0000" ? "0.0000" : text;
}
