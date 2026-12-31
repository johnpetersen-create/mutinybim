// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { isReadonlyArray } from "../is-readonly-array";
import { isoDateOf } from "../project-parameters";
import { signedArea } from "../propose/perimeter";
import { pointInside } from "../spaces/boundaries/face-walk";
import { levelOf } from "../fields/providers/level-room";
import { isBuildingStoryLevel, isRoofDatumLevel, nextStoryLevel } from "../routing/levels-across";
import { selfIntersects, spaceLabel, spaceOutlines } from "../spaces/space-geometry";
import type { Space, Zone } from "../spaces/types";
import { zoneBoundsOf } from "../spaces/zone-bounds";
import { elementsOfKind } from "../store";
import { constructionStages, isConstructionStage } from "../construction/members";
import { datesOf, isPlannedDate } from "../construction/stage-dates";
import { addCalendarDays } from "../construction/gantt-cpm";
import type { BimElement, Level, ModelState, Vec2 } from "../types";

/**
 * Site safety zones: the areas a site safety or worker tracking system keeps
 * people out of or gathers them in, read from the model so nobody draws them
 * again by hand. A zone, space or slab is marked with the `site_safety.zone`
 * value; this reader turns the marked elements into features with an outline,
 * a floor range (bottom and top elevation from their levels) and an optional
 * time window. `export/site-zones.ts` writes them as GeoJSON in the saved
 * survey system.
 *
 * Kinds: `restricted` (keep out: an energised room, a crane swing), `hazard`
 * (an excavation, a stockpile), `muster` (gather here in an alarm; written as a
 * point) and `level_boundary` (the floor outline of a storey, so a tracking
 * system can tell floors apart; every boundary element on one level makes one
 * feature).
 *
 * A zone's time window is either its own dates or a construction stage's
 * (`site_safety.stage`): the crane swing is in force while steel goes up, and
 * moves when the stage's planned dates move. `siteZoneSeries` steps through
 * the days the zones in force change, for a tracking system that loads one
 * file per period.
 *
 * Nothing marked is dropped quietly: an element whose outline, level or
 * window can't be read is named in `skipped` with the reason.
 */

/** The value that marks an element as a site safety zone. Text: one of `SITE_ZONE_KINDS`. */
export const SITE_ZONE_KEY = "site_safety.zone";
/** Optional start of the zone's time window: an ISO 8601 date or date-time. */
export const SITE_ZONE_FROM_KEY = "site_safety.from";
/** Optional end of the zone's time window: an ISO 8601 date or date-time, after the start. */
export const SITE_ZONE_TO_KEY = "site_safety.to";

/**
 * Optional construction stage id: the zone is in force from the stage's
 * planned start to its planned finish, read again each time, so it follows
 * the 4D schedule. Not together with `site_safety.from` / `site_safety.to`.
 */
export const SITE_ZONE_STAGE_KEY = "site_safety.stage";

export const SITE_ZONE_KINDS = ["restricted", "hazard", "muster", "level_boundary"] as const;
export type SiteZoneKind = (typeof SITE_ZONE_KINDS)[number];

/** The element kinds a zone can be marked on. */
export const SITE_ZONE_ELEMENT_KINDS = ["zone", "space", "slab"] as const;

/** At most this many features, and vertices per outline, in one read or file. */
export const MAX_SITE_ZONE_FEATURES = 2000;
export const MAX_SITE_ZONE_VERTICES = 2000;

export interface SiteZoneWindow {
  readonly from?: string;
  readonly to?: string;
}

/** The construction stage a zone's window follows. */
export interface SiteZoneStage {
  readonly id: string;
  readonly name: string;
}

/** One zone: closed outlines (`polygons`, counter-clockwise, not closed) or open polylines (`lines`) in model millimetres, and its vertical range as project elevations in mm. */
export interface SiteZoneFeature {
  /**
   * Unique in the read: the element id, `<zone>@<level>` for a zone of spaces
   * on more than one level, `level-boundary:<level>` for a boundary. A made-up
   * id that a marked element already uses gets `~2`, `~3` and so on, so a
   * zone named like a boundary never shares its id.
   */
  readonly id: string;
  readonly name: string;
  readonly kind: SiteZoneKind;
  readonly levelId: string;
  readonly levelName: string;
  readonly polygons: readonly (readonly Vec2[])[];
  /** Optional open polylines (at least 2 finite vertices each) for linear zone features; omit for polygonal zones. */
  readonly lines?: readonly (readonly Vec2[])[];
  readonly bottomMm: number;
  /** Null when nothing above closes the range (the top storey with no level over it). */
  readonly topMm: number | null;
  readonly window?: SiteZoneWindow;
  /** Set when the window is a construction stage's planned dates (`site_safety.stage`). */
  readonly stage?: SiteZoneStage;
  readonly sourceIds: readonly string[];
}

const zonePoint = z.looseObject({ x: z.number(), y: z.number() });
export const siteZoneFeatureSchema: z.ZodType<SiteZoneFeature> = z.looseObject({
  id: z.string(), name: z.string(), kind: z.enum(SITE_ZONE_KINDS), levelId: z.string().min(1), levelName: z.string(),
  polygons: z.array(z.array(zonePoint).max(MAX_SITE_ZONE_VERTICES + 1)),
  lines: z.array(z.array(zonePoint).max(MAX_SITE_ZONE_VERTICES)).optional(),
  bottomMm: z.number(), topMm: z.number().nullable(), sourceIds: z.array(z.string()),
  window: z.looseObject({ from: z.string().optional(), to: z.string().optional() }).optional(),
  stage: z.looseObject({ id: z.string().min(1), name: z.string() }).optional(),
});

export interface SiteZonesRead {
  readonly features: readonly SiteZoneFeature[];
  /** Marked elements that could not be read, each with the reason. */
  readonly skipped: readonly string[];
}

export interface SiteZoneSelection {
  /** Omitted: every kind. */
  readonly kinds?: readonly SiteZoneKind[];
  /** Omitted: every level. */
  readonly levelIds?: readonly string[];
}

export function isSiteZoneKind(v: unknown): v is SiteZoneKind {
  return typeof v === "string" && (SITE_ZONE_KINDS as readonly string[]).includes(v);
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/** Problems with a time window, in words; empty when it is usable. */
export function siteZoneWindowProblems(w: { readonly from?: unknown; readonly to?: unknown }): string[] {
  const out: string[] = [];
  const ok = (v: unknown) => typeof v === "string" && DATE_RE.test(v) && isoDateOf(v.slice(0, 10)) !== null && Number.isFinite(Date.parse(v));
  if (w.from !== undefined && !ok(w.from)) out.push(`its window start ${JSON.stringify(w.from)} isn't an ISO 8601 date (2027-03-01 or 2027-03-01T07:00Z)`);
  if (w.to !== undefined && !ok(w.to)) out.push(`its window end ${JSON.stringify(w.to)} isn't an ISO 8601 date (2027-03-01 or 2027-03-01T07:00Z)`);
  if (!out.length && typeof w.from === "string" && typeof w.to === "string") {
    // Both endpoints are inclusive for calendar days. Equal timestamps,
    // however, still describe an empty interval.
    const oneDay = w.from === w.to && isPlannedDate(w.from);
    if (!oneDay && Date.parse(w.to) <= Date.parse(w.from)) out.push(`its window ends (${w.to}) before it starts (${w.from})`);
  }
  return out;
}

/** The outline cleaned for a file: a closing repeat dropped, counter-clockwise. Null when it has no area or a coordinate isn't finite. */
export function siteZoneRing(outline: readonly Vec2[]): Vec2[] | null {
  if (!isReadonlyArray(outline)) return null;
  const pts = outline.map((p) => ({ x: p?.x, y: p?.y }));
  if (!pts.every((p) => typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y))) return null;
  const ring = pts;
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (ring.length > 1 && first && last && first.x === last.x && first.y === last.y) ring.pop();
  if (ring.length < 3 || ring.length > MAX_SITE_ZONE_VERTICES) return null;
  const a = signedArea(ring);
  if (!Number.isFinite(a) || Math.abs(a) <= 0.5 || selfIntersects(ring) || !pointInside(ring)) return null;
  return a < 0 ? ring.reverse() : ring;
}

/** An open polyline cleaned for a file: consecutive duplicates collapsed, positive length, 2 to MAX_SITE_ZONE_VERTICES finite vertices. Null when degenerate or oversized. */
export function siteZoneLine(path: readonly Vec2[]): Vec2[] | null {
  if (!isReadonlyArray(path) || path.length < 2 || path.length > MAX_SITE_ZONE_VERTICES) return null;
  const cleaned: Vec2[] = [];
  let totalLength = 0;
  for (const p of path) {
    if (!p || typeof p.x !== "number" || typeof p.y !== "number" || !Number.isFinite(p.x) || !Number.isFinite(p.y)) return null;
    const prev = cleaned[cleaned.length - 1];
    if (prev && prev.x === p.x && prev.y === p.y) continue;
    if (prev) totalLength += Math.hypot(p.x - prev.x, p.y - prev.y);
    cleaned.push({ x: p.x, y: p.y });
  }
  if (cleaned.length < 2 || !Number.isFinite(totalLength) || totalLength <= 0.5) return null;
  return cleaned;
}

function polylineLength(path: readonly Vec2[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (a && b) total += Math.hypot(b.x - a.x, b.y - a.y);
  }
  return total;
}

function polylineMidpoint(path: readonly Vec2[]): Vec2 {
  const half = polylineLength(path) / 2;
  let walked = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    if (!a || !b) continue;
    const seg = Math.hypot(b.x - a.x, b.y - a.y);
    if (walked + seg >= half && seg > 0) {
      const t = (half - walked) / seg;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    walked += seg;
  }
  const first = path[0];
  if (!first) throw new Error("The zone has no verifiable representative point.");
  return first;
}

/** A representative point in the zone. A concave outline's area centroid can lie outside it. */
export function siteZoneCentroid(ring: readonly Vec2[]): Vec2 {
  const centre = pointInside(ring);
  if (!centre) throw new Error("The zone has no verifiable interior point.");
  return centre;
}

/** The same representative point for schedules and scripts: the largest outline's interior point, or the longest polyline's midpoint. */
export function siteZoneCentre(feature: Pick<SiteZoneFeature, "polygons" | "lines">): Vec2 {
  if (feature.polygons.length > 0) {
    let best: readonly Vec2[] = [];
    let area = -1;
    for (const ring of feature.polygons) {
      const size = Math.abs(signedArea(ring));
      if (size > area) { area = size; best = ring; }
    }
    return siteZoneCentroid(best);
  }
  let bestLine: Vec2[] | null = null;
  let bestLen = -1;
  for (const raw of feature.lines ?? []) {
    const line = siteZoneLine(raw);
    if (!line) continue;
    const len = polylineLength(line);
    if (len > bestLen) { bestLen = len; bestLine = line; }
  }
  if (!bestLine) throw new Error("The zone has no verifiable representative point.");
  return polylineMidpoint(bestLine);
}

/** A construction stage's planned dates as a zone window, or why they can't be one. */
export function siteZoneStageWindow(elements: ModelState["elements"], stageId: unknown): { readonly window: SiteZoneWindow; readonly stage: SiteZoneStage } | { readonly problem: string } {
  if (typeof stageId !== "string" || !stageId.trim()) return { problem: `its ${SITE_ZONE_STAGE_KEY} ${JSON.stringify(stageId)} isn't a construction stage id` };
  const el = elements[stageId];
  if (!isConstructionStage(el)) return { problem: `its construction stage ${stageId} is gone` };
  const dates = datesOf(el);
  if (!dates) return { problem: `its construction stage ${el.stage.name} has no planned start and finish` };
  return { window: { from: dates.start, to: dates.finish }, stage: { id: el.id, name: el.stage.name } };
}

function windowOf(elements: ModelState["elements"], el: BimElement): { readonly window?: SiteZoneWindow; readonly stage?: SiteZoneStage; readonly problem?: string } {
  const values = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  const from = values?.[SITE_ZONE_FROM_KEY];
  const to = values?.[SITE_ZONE_TO_KEY];
  const stageId = values?.[SITE_ZONE_STAGE_KEY];
  if (stageId !== undefined) {
    if (from !== undefined || to !== undefined) return { problem: `it has both its own window and ${SITE_ZONE_STAGE_KEY}; keep one` };
    return siteZoneStageWindow(elements, stageId);
  }
  if (from === undefined && to === undefined) return {};
  const problems = siteZoneWindowProblems({ from, to });
  if (problems.length) return { problem: problems.join("; ") };
  return { window: { ...(typeof from === "string" ? { from } : {}), ...(typeof to === "string" ? { to } : {}) } };
}

function nameOf(el: BimElement): string {
  if (el.kind === "space") return spaceLabel(el as Space);
  const n = "name" in el && typeof el.name === "string" ? el.name.trim() : "";
  return n || el.id;
}

/** The level a marked element names for itself, when it names one: a slab's, a space's, an outlined zone's. */
function ownLevelOf(elements: ModelState["elements"], el: BimElement): string | null {
  if (el.kind === "slab") return levelOf(elements, el)?.id ?? null;
  if (el.kind === "space") return (el as Space).levelId ?? null;
  if (el.kind === "zone") {
    const b = zoneBoundsOf(el as Zone);
    return b.kind === "outline" ? b.levelId : null;
  }
  return null;
}

/** The value marking an element, read as stored (any type), or undefined when it isn't marked. */
export function siteZoneMarkOf(el: BimElement): unknown {
  const values = "values" in el ? (el.values as Readonly<Record<string, unknown>> | undefined) : undefined;
  return values?.[SITE_ZONE_KEY];
}

/**
 * Every element marked with `site_safety.zone`, as features. Filters apply to
 * the features and to `skipped` alike: an element of a kind or on a level the
 * selection leaves out is neither listed nor skipped.
 */
export function readSiteZones(model: Pick<ModelState, "elements">, sel: SiteZoneSelection = {}): SiteZonesRead {
  const elements = model.elements;
  const kinds = new Set<string>(sel.kinds ?? SITE_ZONE_KINDS);
  const levelIds = sel.levelIds ? new Set(sel.levelIds) : null;
  // The routing lookup's fallback can be any datum. Only a roof may close
  // the top occupied floor here, never an intermediate ceiling or reference.
  const levels = elementsOfKind(elements, "level").filter(level => isBuildingStoryLevel(level) || isRoofDatumLevel(level));
  const tops = new Map<string, number | null>();
  const skipped: string[] = [];
  const features: SiteZoneFeature[] = [];
  const boundaries = new Map<string, { level: Level; polygons: Vec2[][]; sourceIds: string[]; windows: SiteZoneWindow[]; stages: (string | undefined)[]; stage?: SiteZoneStage }>();
  const topOf = (level: Level) => {
    if (!tops.has(level.id)) tops.set(level.id, nextStoryLevel(levels, level.elevationMm, 1)?.elevationMm ?? null);
    return tops.get(level.id) ?? null;
  };
  const onLevel = (level: Level | null) => level !== null && (!levelIds || levelIds.has(level.id));

  const candidates: BimElement[] = [];
  for (const kind of SITE_ZONE_ELEMENT_KINDS) for (const el of elementsOfKind(elements, kind)) if (siteZoneMarkOf(el) !== undefined) candidates.push(el);
  candidates.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // Element ids are unique, so only a made-up id can repeat one: an element
  // could be called `level-boundary:L1`, or `z@L1` beside a zone z on two levels.
  const usedIds = new Set<string>(candidates.map((el) => el.id));
  const madeUpId = (base: string) => {
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}~${n}`;
    usedIds.add(id);
    return id;
  };

  for (const el of candidates) {
    const mark = siteZoneMarkOf(el);
    const label = `${nameOf(el)} (${el.id})`;
    if (!isSiteZoneKind(mark)) {
      skipped.push(`${label}: ${SITE_ZONE_KEY} is ${JSON.stringify(mark)}, not one of ${SITE_ZONE_KINDS.join(", ")}.`);
      continue;
    }
    if (!kinds.has(mark)) continue;
    if (el.kind === "slab" && mark !== "level_boundary") {
      const own = ownLevelOf(elements, el);
      if (levelIds && own !== null && !levelIds.has(own)) continue;
      skipped.push(`${label}: a slab can only mark a level boundary, not a ${mark} zone. Mark a zone or a space instead.`);
      continue;
    }

    // Each element gives (level, outlines) parts.
    const parts: { level: Level; polygons: Vec2[][] }[] = [];
    const problems: string[] = [];
    const addPart = (level: Level, outline: readonly Vec2[], what: string) => {
      const ring = siteZoneRing(outline);
      if (!ring) { problems.push(`${what} has no readable outline (too few points, no area, crossing edges, invalid coordinates or no interior point)`); return; }
      const part = parts.find((p) => p.level.id === level.id);
      if (part) part.polygons.push(ring);
      else parts.push({ level, polygons: [ring] });
    };
    const addSpace = (space: Space, what: string) => {
      if (space.bounds.kind === "bounded" && space.bounds.open) {
        problems.push(`${what} has an open boundary. Its last closed outline is stale`);
        return;
      }
      const level = space.levelId ? elements[space.levelId] : undefined;
      const outlines = spaceOutlines(elements, space);
      if (level?.kind !== "level") problems.push(`${what} is on no level`);
      else if (!outlines.length) problems.push(`${what} isn't drawn yet`);
      else for (const outline of outlines) addPart(level, outline, what);
    };
    let bottomOffset = 0;
    let topOffset: number | undefined;
    if (el.kind === "slab") {
      const level = levelOf(elements, el);
      if (!level) problems.push("it is on no level");
      else addPart(level, (el as { outline: readonly Vec2[] }).outline, "its outline");
    } else if (el.kind === "space") {
      addSpace(el, "it");
    } else {
      const zone = el as Zone;
      const b = zoneBoundsOf(zone);
      if (b.kind === "outline") {
        const level = elements[b.levelId];
        if (level?.kind !== "level") problems.push(`its level ${b.levelId} is gone`);
        else addPart(level, b.outline, "its outline");
        bottomOffset = typeof b.bottom === "number" && Number.isFinite(b.bottom) ? b.bottom : 0;
        topOffset = typeof b.top === "number" && Number.isFinite(b.top) ? b.top : undefined;
      } else if (b.kind === "spaces") {
        if (b.spaceIds.length === 0) problems.push("it has no spaces");
        for (const id of b.spaceIds) {
          const s = elements[id];
          if (s?.kind !== "space") { problems.push(`its space ${id} is gone`); continue; }
          addSpace(s, `its space ${spaceLabel(s)}`);
        }
      } else if (b.kind === "derived") {
        problems.push("it is a code zone that follows its equipment; this version doesn't export its outline");
      } else {
        problems.push(`its bounds are of a kind this version can't read (${b.storedKind})`);
      }
    }

    const kept = parts.filter((p) => onLevel(p.level));
    // An element wholly on levels the selection leaves out is neither listed nor skipped.
    if (levelIds && kept.length === 0) {
      const own = parts.length > 0 ? parts.map((p) => p.level.id) : [ownLevelOf(elements, el)].filter((id): id is string => id !== null);
      if (own.length > 0 && own.every((id) => !levelIds.has(id))) continue;
    }
    if (kept.length === 0) {
      skipped.push(`${label}: ${problems.length ? problems.join("; ") : "it has nothing to export"}. Nothing was exported for it.`);
      continue;
    }
    const win = windowOf(elements, el);
    if (win.problem) {
      skipped.push(`${label}: ${win.problem}. Nothing was exported for it.`);
      continue;
    }
    // Part of the element could be read: export that part and name what was left out.
    if (problems.length) skipped.push(`${label}: ${problems.join("; ")}. The rest of it was exported.`);

    if (mark === "level_boundary") {
      for (const p of kept) {
        const entry = boundaries.get(p.level.id) ?? { level: p.level, polygons: [], sourceIds: [], windows: [], stages: [] };
        entry.polygons.push(...p.polygons);
        entry.sourceIds.push(el.id);
        if (win.window) entry.windows.push(win.window);
        entry.stages.push(win.stage?.id);
        if (win.stage) entry.stage = win.stage;
        boundaries.set(p.level.id, entry);
      }
      continue;
    }
    const split = parts.length > 1;
    for (const p of kept) {
      const levelTop = topOf(p.level);
      features.push({
        id: split ? madeUpId(`${el.id}@${p.level.id}`) : el.id,
        name: split ? `${nameOf(el)} (${p.level.name})` : nameOf(el),
        kind: mark,
        levelId: p.level.id,
        levelName: p.level.name,
        polygons: p.polygons,
        bottomMm: p.level.elevationMm + bottomOffset,
        topMm: topOffset !== undefined ? p.level.elevationMm + topOffset : levelTop,
        ...(win.window ? { window: win.window } : {}),
        ...(win.stage ? { stage: win.stage } : {}),
        sourceIds: [el.id],
      });
    }
  }

  const ordered = [...boundaries.values()].sort((a, b) => a.level.elevationMm - b.level.elevationMm || (a.level.id < b.level.id ? -1 : 1));
  for (const b of ordered) {
    const sameWindow = b.windows.length === b.sourceIds.length && b.windows.every((w) => w.from === b.windows[0]?.from && w.to === b.windows[0]?.to);
    if (b.windows.length > 0 && !sameWindow) skipped.push(`${b.level.name} boundary: its elements carry different time windows, so the boundary was exported with none.`);
    features.push({
      id: madeUpId(`level-boundary:${b.level.id}`),
      name: `${b.level.name} boundary`,
      kind: "level_boundary",
      levelId: b.level.id,
      levelName: b.level.name,
      polygons: b.polygons,
      bottomMm: b.level.elevationMm,
      topMm: topOf(b.level),
      ...(sameWindow && b.windows[0] ? { window: b.windows[0] } : {}),
      ...(sameWindow && b.stage && b.stages.every((id) => id === b.stage?.id) ? { stage: b.stage } : {}),
      sourceIds: b.sourceIds,
    });
  }
  return { features: sortSiteZones(features), skipped };
}

const KIND_ORDER: Readonly<Record<SiteZoneKind, number>> = { restricted: 0, hazard: 1, muster: 2, level_boundary: 3 };

/** Features in the order a person reads them: restricted, hazard, muster, then level boundaries low to high; by name within a kind. */
export function sortSiteZones<T extends Pick<SiteZoneFeature, "kind" | "name" | "bottomMm" | "id">>(features: readonly T[]): T[] {
  return [...features].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.kind === "level_boundary" ? a.bottomMm - b.bottomMm : 0) || a.name.localeCompare(b.name) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** Problems with a feature list before it is written, in words; empty when it can be written. */
export function siteZoneProblems(features: readonly SiteZoneFeature[]): string[] {
  const out: string[] = [];
  if (!isReadonlyArray(features) || features.length === 0) return ["There are no zones to write."];
  if (features.length > MAX_SITE_ZONE_FEATURES) out.push(`A zone file holds at most ${MAX_SITE_ZONE_FEATURES} zones, not ${features.length}.`);
  const seen = new Set<string>();
  for (const [i, f] of features.entries()) {
    const at = `Zone ${i + 1}${typeof f?.name === "string" ? ` (${JSON.stringify(f.name)})` : ""}`;
    if (!f || typeof f.id !== "string" || !f.id.trim() || f.id.length > 200) out.push(`${at} needs an id of 1 to 200 characters.`);
    else if (seen.has(f.id)) out.push(`${at} repeats the id ${JSON.stringify(f.id)}; each zone needs its own.`);
    else seen.add(f.id);
    if (!f || typeof f.name !== "string" || !f.name.trim() || f.name.length > 120) out.push(`${at} needs a name of 1 to 120 characters.`);
    if (!f || !isSiteZoneKind(f.kind)) out.push(`${at} needs a kind: ${SITE_ZONE_KINDS.join(", ")}.`);
    const hasPolygons = isReadonlyArray(f?.polygons) && f.polygons.length > 0;
    const hasLines = f?.lines !== undefined && isReadonlyArray(f.lines) && f.lines.length > 0;
    if (!f || !isReadonlyArray(f.polygons) || (f.lines !== undefined && !isReadonlyArray(f.lines))) {
      out.push(`${at} needs at least one outline of 3 to ${MAX_SITE_ZONE_VERTICES} finite points with an area, or at least one polyline of 2 to ${MAX_SITE_ZONE_VERTICES} finite points.`);
    } else if (!hasPolygons && !hasLines) {
      out.push(`${at} needs at least one outline of 3 to ${MAX_SITE_ZONE_VERTICES} finite points with an area, or at least one polyline of 2 to ${MAX_SITE_ZONE_VERTICES} finite points.`);
    } else if (hasPolygons && hasLines) {
      out.push(`${at} carries both outlines and polylines; keep one geometry kind per zone.`);
    } else if (hasPolygons && f.polygons.some((r: readonly Vec2[]) => siteZoneRing(r) === null)) {
      out.push(`${at} needs at least one outline of 3 to ${MAX_SITE_ZONE_VERTICES} finite points with an area.`);
    } else if (hasLines) {
      if (f.kind === "muster") out.push(`${at} is a muster zone and needs an outline, not polylines.`);
      if ((f.lines ?? []).some((l: readonly Vec2[]) => siteZoneLine(l) === null)) {
        out.push(`${at} needs polylines of 2 to ${MAX_SITE_ZONE_VERTICES} finite points with positive length.`);
      }
    }
    if (!f || typeof f.bottomMm !== "number" || !Number.isFinite(f.bottomMm)) out.push(`${at} needs a finite bottom elevation.`);
    if (f && f.topMm !== null && (typeof f.topMm !== "number" || !Number.isFinite(f.topMm) || f.topMm <= f.bottomMm)) out.push(`${at} needs a top above its bottom, or none.`);
    if (f?.window !== undefined) {
      const w = f.window as unknown;
      const problems = w && typeof w === "object" ? siteZoneWindowProblems(w as SiteZoneWindow) : ["its window isn't { from, to }"];
      if (problems.length) out.push(`${at}: ${problems.join("; ")}.`);
    }
  }
  return out;
}

// ---- Series: the zones in force period by period ----

/** At most this many periods in one series. */
export const MAX_SITE_ZONE_PERIODS = 400;

/** A stretch of days over which the same zones are in force and the same construction stages are planned on site. */
export interface SiteZonePeriod {
  /** First day, YYYY-MM-DD; null for the opening period, before anything planned starts or stops. */
  readonly from: string | null;
  /** Last day, YYYY-MM-DD; null for the closing period, which runs on. */
  readonly until: string | null;
  /** Construction stages (not milestones) planned on site on every day of the period (planned start to planned finish), in schedule order. */
  readonly stages: readonly SiteZoneStage[];
  /** The ids of the features in force on every day of the period, in the read's order. */
  readonly featureIds: readonly string[];
}

export interface SiteZoneSeriesRange {
  /** First day to cover, YYYY-MM-DD. Omitted: from the start, with an opening period. */
  readonly from?: string;
  /** Last day to cover, YYYY-MM-DD. Omitted: the closing period runs on. */
  readonly to?: string;
}

const dayOf = (v: string | undefined) => (v === undefined ? undefined : v.slice(0, 10));

/** True when the feature's window covers the day (YYYY-MM-DD). A window of date-times covers each day it touches. */
export function siteZoneInForce(f: Pick<SiteZoneFeature, "window">, day: string): boolean {
  const from = dayOf(f.window?.from);
  const to = dayOf(f.window?.to);
  return (from === undefined || from <= day) && (to === undefined || day <= to);
}

/**
 * The zones in force period by period: a new period starts every day a zone's
 * window opens or a day after it closes, and every day a construction stage is
 * planned to start or a day after it is planned to finish. Each period lists
 * the stages planned on site and the features in force throughout, so a
 * tracking system can load one zone file per period. Back-to-back periods with
 * the same zones and stages are joined. Planned dates only: it never says what
 * was built.
 */
export function siteZoneSeries(model: Pick<ModelState, "elements">, features: readonly SiteZoneFeature[], range: SiteZoneSeriesRange = {}): SiteZonePeriod[] {
  for (const [k, v] of [["from", range.from], ["to", range.to]] as const) {
    if (v !== undefined && (typeof v !== "string" || !isPlannedDate(v))) throw new Error(`The series ${k} date ${JSON.stringify(v)} isn't a date. Write it as YYYY-MM-DD, for example 2027-03-15.`);
  }
  if (range.from !== undefined && range.to !== undefined && range.to < range.from) throw new Error(`The series ends (${range.to}) before it starts (${range.from}).`);
  // A milestone is a date, not work on site: it starts no period of its own.
  const stages = constructionStages(model.elements).flatMap((s) => {
    if (s.stage.kind === "milestone") return [];
    const d = datesOf(s);
    return d ? [{ id: s.id, name: s.stage.name, start: d.start, finish: d.finish }] : [];
  });
  const points = new Set<string>();
  const add = (day: string | undefined, after = false) => {
    if (day === undefined || !isPlannedDate(day)) return;
    points.add(after ? addCalendarDays(day, 1) : day);
  };
  for (const f of features) {
    add(dayOf(f.window?.from));
    add(dayOf(f.window?.to), true);
  }
  for (const s of stages) {
    add(s.start);
    add(s.finish, true);
  }
  const starts = [...points].filter((d) => (range.from === undefined || d > range.from) && (range.to === undefined || d <= range.to)).sort();
  const opening = range.from ?? null;
  if (opening === null && starts.length === 0 && range.to === undefined) return [];
  const periodStarts: (string | null)[] = [opening, ...starts];
  const out: SiteZonePeriod[] = [];
  for (const [i, from] of periodStarts.entries()) {
    const next = periodStarts[i + 1];
    const until = next ? addCalendarDays(next, -1) : (range.to ?? null);
    const day = from ?? until;
    if (day === null) continue;
    const onSite = stages.filter((s) => s.start <= day && day <= s.finish).map((s) => ({ id: s.id, name: s.name }));
    const featureIds = features.filter((f) => siteZoneInForce(f, day)).map((f) => f.id);
    const last = out[out.length - 1];
    if (last && same(last.featureIds, featureIds) && same(last.stages.map((s) => s.id), onSite.map((s) => s.id))) {
      out[out.length - 1] = { ...last, until };
      continue;
    }
    out.push({ from, until, stages: onSite, featureIds });
  }
  return out;
}

function same(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
