// SPDX-License-Identifier: Apache-2.0
import {
  compareLocationDensity,
  elementsOfKind,
  isLiveElement,
  levelOf,
  planBoxOf,
  planUnionAreaMm2,
  pointInOutline,
  questionsWithStatus,
  roomOf,
  unitSystemOf,
  type BimElement,
  type Level,
  type ModelState,
  type Question,
  type UnitSystem,
  type Vec2,
} from "@permitzip/bim-kernel";
import { isNotChecked } from "./rules/not-checked";
import type { Finding } from "./types";

/**
 * Where findings cluster: every finding from the chosen sources put in one
 * bucket by where it is (a room or space, else its level), with counts and
 * densities side by side. There is no score: ranking is the reader's call.
 *
 * A finding counts once, in the place it is located:
 * 1. its own point (a lint finding's location, a question's pinned point), when
 *    that point is set and its level is known;
 * 2. else the first element it names that stands in a room, else the first
 *    element it names that is on a level;
 * 3. else the level it names;
 * 4. else it is unlocated.
 *
 * With `changes` (the elements that changed between two saved versions, or
 * any list), each changed element is put in a bucket the same way, by the
 * room or space it stands in, else its level, beside the findings there. A
 * bucket may hold changes and no findings.
 */

export const RISK_BUCKETS = ["room", "level"] as const;
export type RiskBucketKind = (typeof RISK_BUCKETS)[number];

/** A finding source: `"clashes"` (the coordination check), `"ruleset:<name>"` (one lint rule set) or `"questions:open"`. */
export type RiskSource = "clashes" | "questions:open" | `ruleset:${"default" | "coordination" | "documents" | "issue" | "constructability"}`;
export const RISK_SOURCES: readonly RiskSource[] = ["clashes", "questions:open", "ruleset:default", "ruleset:coordination", "ruleset:documents", "ruleset:issue", "ruleset:constructability"];

export type RiskLocatedBy = "point" | "element" | "level";

export interface RiskBucket {
  /** `room:<id>` or `level:<id>`. */
  readonly key: string;
  readonly levelId: string;
  readonly levelName: string;
  /** The room or space, in room buckets. A level bucket in a room report holds what is on the level but in no room. */
  readonly roomId?: string;
  readonly roomName?: string;
  /** Current plan bounds of a changed room or space, in model millimetres. */
  readonly changedBoundsMm?: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number };
  readonly roomNumber?: string;
  /** Floor area in the report's units (sf or m²): the room's outline, or the union of the selected rooms and spaces on the level. Null when there is none to measure. */
  readonly area: number | null;
  /** Findings per source. */
  readonly counts: Readonly<Record<string, number>>;
  /** Findings per category: the rule id, or `question` / `assumption` / `field_verify` for questions. */
  readonly categories: Readonly<Record<string, number>>;
  readonly total: number;
  /** Findings per 1,000 sf (imperial) or per 100 m² (metric), per source and in all. Null when the area is unknown or zero. */
  readonly density: Readonly<Record<string, number>> | null;
  /** The elements the findings name (at most 20; `elementCount` counts them all). */
  readonly elementIds: readonly string[];
  readonly elementCount: number;
  /** The findings' ids (at most 20; `total` counts them all). */
  readonly findingIds: readonly string[];
  /** With `changes`: how many of the changed elements stand here. A bucket may hold changes and no findings. */
  readonly changed?: number;
  /** With `changes`: the changed elements here (at most 20; `changed` counts them all). */
  readonly changedIds?: readonly string[];
}

/**
 * Elements that changed (between two saved versions, or any list), to see
 * where they landed beside the findings. Each is located like a finding's
 * element: the room or space it is in, else its level.
 */
export interface RiskChangeInput {
  /** What changed, in words: "Issue 1 to Issue 2". */
  readonly label: string;
  readonly elementIds: readonly string[];
  /** Number of edited records. Editing one type may change quantities on many instances. */
  readonly changedCount?: number;
  /**
   * The model read is the whole model (default true). When false, an id not in it is `notRead`
   * (a kind the script didn't read, or removed since), never `removed`.
   */
  readonly completeRead?: boolean;
}

/** Where the changed elements landed (`RiskReport.changes`). */
export interface RiskChanges {
  readonly label: string;
  /** Distinct contributors to measured quantities, or the supplied element IDs. */
  readonly given: number;
  /** Total edited records supplied by the caller, independent of the contributor count. */
  readonly changedCount?: number;
  /** Put in a bucket. */
  readonly located: number;
  /** In the model, but in no room and on no level (a sheet, a view). */
  readonly unlocated: number;
  /** Not in the model now: removed since, or never in it. Only told on a complete read. */
  readonly removed: number;
  /** Not in what the script read: a kind it didn't read, or removed since. Read the whole model (`reads.all`) to tell them apart. */
  readonly notRead: number;
  /** Left out by the `levels` or `rooms` filter. */
  readonly outside: number;
  /** At most 20 each. */
  readonly unlocatedIds: readonly string[];
  readonly removedIds: readonly string[];
  readonly notReadIds: readonly string[];
}

export interface RiskReport {
  readonly orderBy?: "count" | "density";
  readonly bucket: RiskBucketKind;
  readonly units: UnitSystem;
  readonly areaUnit: "sf" | "m²";
  readonly densityPer: "1,000 sf" | "100 m²";
  readonly sources: readonly RiskSource[];
  /** Findings per source, located or not, inside the filter. */
  readonly totals: Readonly<Record<string, number>>;
  /** Most findings first by default. Density sorts measurable locations first. */
  readonly buckets: readonly RiskBucket[];
  /** All locations with changes, including those below the ranked summary cutoff. Level-only changes have no room box. */
  readonly changeLocations?: readonly Pick<RiskBucket, "key" | "levelId" | "levelName" | "roomId" | "roomNumber" | "changedBoundsMm">[];
  readonly omittedBuckets: number;
  /** Findings with no point, no located element and no level. */
  readonly unlocated: { readonly total: number; readonly counts: Readonly<Record<string, number>>; readonly findingIds: readonly string[] };
  /** How the located findings were placed. */
  readonly locatedBy: Readonly<Record<RiskLocatedBy, number>>;
  /** Findings left out by the `levels` or `rooms` filter. */
  readonly outside: number;
  /** Findings the same id reached from an earlier source; each counts once, under its first source. */
  readonly repeated: number;
  /** Lint findings that say a rule could not check something: not problems, so not counted. */
  readonly notChecked: number;
  /** With `changes`: where the changed elements landed. Each bucket then has `changed` and `changedIds`. */
  readonly changes?: RiskChanges;
}

export interface RiskFindingInput {
  readonly source: RiskSource;
  readonly findings: readonly Finding[];
}

export interface RiskReportOptions {
  /** Rank all locations before applying maxBuckets. Defaults to count. */
  readonly orderBy?: "count" | "density";
  readonly bucket?: RiskBucketKind;
  /** Level ids or names: only findings located on these levels. */
  readonly levels?: readonly string[];
  /** Room or space ids: only findings located in these. */
  readonly rooms?: readonly string[];
  readonly units?: UnitSystem;
  /** At most this many buckets (default 20, at most 200). */
  readonly maxBuckets?: number;
  /** Elements that changed: each bucket counts the ones that stand in it, beside its findings. */
  readonly changes?: RiskChangeInput;
}

/** Spatial metadata for a model snapshot, used by `evaluateRiskTrend` to distinguish cleared rooms from deleted rooms and to keep level areas consistent. */
export interface RiskSpatialSnapshot {
  /** Existing `room:<id>` and `level:<id>` keys present in the model (inside any active filter). */
  readonly existingKeys: readonly string[];
  /** Floor area in report units (`sf` or `m²`) per `room:<id>` key, when measurable. */
  readonly roomAreas: Readonly<Record<string, number>>;
  /** Union floor area in report units (`sf` or `m²`) per level id, when measurable. */
  readonly levelAreas: Readonly<Record<string, number>>;
}

/** Unit labels and conversion divisors for area-weighted risk density. */
export interface RiskUnitsMeta {
  readonly units: UnitSystem;
  readonly areaUnit: "sf" | "m²";
  readonly densityPer: "1,000 sf" | "100 m²";
  readonly unitBasis: "per 1,000 sf" | "per 100 m²";
  readonly mm2PerUnit: number;
  readonly densityBase: number;
}

/** Measured floor area in both square metres and the report's display units. */
export interface RiskAreaDisplay {
  readonly areaM2: number | null;
  readonly area: number | null;
}

/** Indexed room or space metadata returned by `createRiskSpatialIndex`. */
export interface RiskRoomInfo {
  readonly id: string;
  readonly name: string;
  readonly number: string;
  readonly footprints: readonly { readonly outline: readonly Vec2[] }[];
}

/** Where a finding or element was located by the shared spatial index. */
export interface RiskFindingLocation {
  readonly level: Level | null;
  readonly room?: RiskRoomInfo;
  readonly by?: RiskLocatedBy;
}

/**
 * Shared spatial locator and floor-area index owned by `risk-report.ts` so
 * `evaluateRiskReport`, `riskSpatialSnapshotOf`, and `constructabilityReview`
 * attribute every finding and compute every room/level floor area identically.
 */
export interface RiskSpatialIndex {
  readonly roomsByLevelMap: ReadonlyMap<string, readonly RiskRoomInfo[]>;
  readonly roomById: ReadonlyMap<string, RiskRoomInfo>;
  locatePoint(level: Level | null, point: Vec2 | null, by: RiskLocatedBy): RiskFindingLocation;
  locateElements(ids: readonly string[]): RiskFindingLocation | null;
  locateFinding(finding: Finding): RiskFindingLocation;
  roomAreaMm2(roomId: string): number | null;
  levelAreaMm2(levelId: string, roomFilter?: ReadonlySet<string> | null): number | null;
  levelsMatching(namesOrIds: readonly string[]): ReadonlySet<string>;
}

const MAX_IDS = 20;
const DEFAULT_BUCKETS = 20;
const MAX_BUCKETS = 200;
const MM2_PER_SF = 304.8 * 304.8;
const MM2_PER_M2 = 1_000_000;
const MM_PER_FT = 304.8;

interface Item {
  readonly id: string;
  readonly source: RiskSource;
  readonly category: string;
  readonly elementIds: readonly string[];
  readonly where: RiskFindingLocation;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Unit metadata (`sf` / `1,000 sf` for imperial, `m²` / `100 m²` for metric). */
export function riskUnitsMeta(units: UnitSystem): RiskUnitsMeta {
  return units === "metric"
    ? { units: "metric", areaUnit: "m²", densityPer: "100 m²", unitBasis: "per 100 m²", mm2PerUnit: MM2_PER_M2, densityBase: 100 }
    : { units: "imperial", areaUnit: "sf", densityPer: "1,000 sf", unitBasis: "per 1,000 sf", mm2PerUnit: MM2_PER_SF, densityBase: 1000 };
}

/** Convert a raw floor area in mm² to rounded m² and display units (`sf` or `m²`); non-positive or missing returns nulls. */
export function riskAreaDisplay(areaMm2: number | null, units: UnitSystem): RiskAreaDisplay {
  if (areaMm2 === null || !Number.isFinite(areaMm2) || areaMm2 <= 0) return { areaM2: null, area: null };
  const { mm2PerUnit } = riskUnitsMeta(units);
  return { areaM2: round2(areaMm2 / MM2_PER_M2), area: round2(areaMm2 / mm2PerUnit) };
}

/** Findings per 1,000 sf (imperial) or per 100 m² (metric) from raw mm² floor area; null when area is unknown or zero. */
export function riskDensity(count: number, areaMm2: number | null, units: UnitSystem): number | null {
  if (areaMm2 === null || !Number.isFinite(areaMm2) || areaMm2 <= 0) return null;
  const { mm2PerUnit, densityBase } = riskUnitsMeta(units);
  const area = areaMm2 / mm2PerUnit;
  return area > 0 ? round2((count * densityBase) / area) : null;
}

function positiveUnionAreaMm2(footprints: readonly { readonly outline: readonly Vec2[] }[] | undefined): number | null {
  if (!footprints?.length) return null;
  const mm2 = planUnionAreaMm2(footprints);
  return typeof mm2 === "number" && Number.isFinite(mm2) && mm2 > 0 ? mm2 : null;
}

/** Keep explicit spatial anchors even when a space has not yet been drawn.
 * A space made from rooms uses their geometry only for its own bucket. */
function roomsByLevel(elements: ModelState["elements"]) {
  const map = new Map<string, RiskRoomInfo[]>();
  const byId = new Map<string, RiskRoomInfo>();
  const add = (el: BimElement, row: RiskRoomInfo) => {
    const level = levelOf(elements, el);
    if (!level) return;
    byId.set(row.id, row);
    if (el.kind === "space" && el.bounds.kind === "rooms") return;
    const list = map.get(level.id) ?? [];
    list.push(row);
    map.set(level.id, list);
  };
  for (const r of elementsOfKind(elements, "room")) add(r, { id: r.id, name: r.name, number: r.number, footprints: [{ outline: r.outline }] });
  for (const s of elementsOfKind(elements, "space")) {
    const bounds = s.bounds;
    const footprints = bounds.kind === "outline" || bounds.kind === "bounded" ? [{ outline: bounds.outline }]
      : bounds.kind === "rooms" ? bounds.roomIds.flatMap(id => byId.get(id)?.footprints ?? []) : [];
    add(s, { id: s.id, name: s.name ?? "", number: s.number ?? "", footprints });
  }
  return { rooms: map, byId };
}

/** Levels whose id or name is this, case aside. */
function levelsNamed(elements: ModelState["elements"], name: string): readonly Level[] {
  const exact = elements[name];
  if (exact?.kind === "level") return [exact];
  const q = name.trim().toLowerCase();
  return q ? elementsOfKind(elements, "level").filter((l) => l.id.toLowerCase() === q || l.name.trim().toLowerCase() === q) : [];
}

function levelNamed(elements: ModelState["elements"], name: string): Level | null {
  const found = levelsNamed(elements, name);
  return found.length === 1 ? (found[0] ?? null) : null;
}

/**
 * Build the shared spatial locator and floor-area index for `model`.
 * Reused by `evaluateRiskReport`, `riskSpatialSnapshotOf`, and `constructabilityReview`
 * so room/level placement and floor-area denominators never diverge.
 */
export function createRiskSpatialIndex(model: Pick<ModelState, "elements">): RiskSpatialIndex {
  const elements = model.elements;
  const { rooms, byId } = roomsByLevel(elements);
  const roomAtPoint = (level: Level, p: Vec2) => rooms.get(level.id)?.find((r) => r.footprints.some((f) => pointInOutline(p, f.outline)));

  const locatePoint = (level: Level | null, point: Vec2 | null, by: RiskLocatedBy): RiskFindingLocation => {
    if (!level) return { level: null };
    const room = point ? roomAtPoint(level, point) : undefined;
    return { level, ...(room ? { room } : {}), by };
  };

  const locateElements = (ids: readonly string[]): RiskFindingLocation | null => {
    let onLevel: Level | null = null;
    for (const id of ids) {
      const el = elements[id];
      if (!isLiveElement(el)) continue;
      const room = el.kind === "room" || el.kind === "space" ? el : roomOf(elements, el);
      const level = el.kind === "level" ? el : levelOf(elements, el);
      if (room && level) {
        const indexed = byId.get(room.id);
        if (indexed) return { level, room: indexed, by: "element" };
      }
      if (!onLevel && level) onLevel = level;
    }
    return onLevel ? { level: onLevel, by: "element" } : null;
  };

  const locateFinding = (f: Finding): RiskFindingLocation => {
    const named = f.at.level ? levelNamed(elements, f.at.level) : null;
    const hasPoint = Number.isFinite(f.at.x_ft) && Number.isFinite(f.at.y_ft)
      && (f.at.hasPoint ?? (f.at.x_ft !== 0 || f.at.y_ft !== 0));
    return (named && hasPoint ? locatePoint(named, { x: f.at.x_ft * MM_PER_FT, y: f.at.y_ft * MM_PER_FT }, "point") : null)
      ?? locateElements(f.elementIds)
      ?? (named ? { level: named, by: "level" as const } : { level: null });
  };

  const roomAreaMm2 = (roomId: string): number | null => positiveUnionAreaMm2(byId.get(roomId)?.footprints);

  // Filter the denominator independently of the findings: selected rooms
  // with zero findings still contribute area, including grouped spaces
  // that are indexed by id but do not participate in point location.
  const levelAreaMm2 = (levelId: string, roomFilter?: ReadonlySet<string> | null): number | null => {
    if (roomFilter) {
      const selected: { readonly outline: readonly Vec2[] }[] = [];
      for (const id of roomFilter) {
        const row = byId.get(id);
        const el = elements[id];
        const level = row && el && levelOf(elements, el);
        if (!row || !level || level.id !== levelId) continue;
        selected.push(...row.footprints);
      }
      return positiveUnionAreaMm2(selected);
    }
    return positiveUnionAreaMm2(rooms.get(levelId)?.flatMap((r) => r.footprints));
  };

  const levelsMatching = (namesOrIds: readonly string[]): ReadonlySet<string> =>
    new Set(namesOrIds.flatMap((name) => levelsNamed(elements, name).map((l) => l.id)));

  return {
    roomsByLevelMap: rooms,
    roomById: byId,
    locatePoint,
    locateElements,
    locateFinding,
    roomAreaMm2,
    levelAreaMm2,
    levelsMatching,
  };
}

/**
 * Snapshot existing room/level keys and floor areas in the report's units using
 * the exact same room/level resolution and union area logic as `evaluateRiskReport`.
 */
export function riskSpatialSnapshotOf(
  model: ModelState,
  options: Pick<RiskReportOptions, "levels" | "rooms" | "units"> = {},
): RiskSpatialSnapshot {
  const elements = model.elements;
  const units: UnitSystem = options.units ?? unitSystemOf(model);
  const spatial = createRiskSpatialIndex(model);
  const levelFilter = options.levels?.length ? spatial.levelsMatching(options.levels) : null;
  const roomFilter = options.rooms?.length ? new Set(options.rooms) : null;

  const existingKeys = new Set<string>();
  const roomAreas: Record<string, number> = {};
  const levelAreas: Record<string, number> = {};

  for (const level of elementsOfKind(elements, "level")) {
    if (levelFilter !== null && !levelFilter.has(level.id)) continue;
    existingKeys.add(`level:${level.id}`);
  }
  for (const id of spatial.roomById.keys()) {
    const el = elements[id];
    const level = el ? levelOf(elements, el) : null;
    if (!level) continue;
    if (levelFilter !== null && !levelFilter.has(level.id)) continue;
    if (roomFilter !== null && !roomFilter.has(id)) continue;
    const key = `room:${id}`;
    existingKeys.add(key);
    const { area } = riskAreaDisplay(spatial.roomAreaMm2(id), units);
    if (area !== null) roomAreas[key] = area;
  }
  for (const level of elementsOfKind(elements, "level")) {
    if (levelFilter !== null && !levelFilter.has(level.id)) continue;
    const { area } = riskAreaDisplay(spatial.levelAreaMm2(level.id, roomFilter), units);
    if (area !== null) levelAreas[level.id] = area;
  }
  return { existingKeys: [...existingKeys].sort(), roomAreas, levelAreas };
}

export function evaluateRiskReport(
  model: ModelState,
  inputs: readonly RiskFindingInput[],
  questions: readonly Question[] | null,
  options: RiskReportOptions = {},
): RiskReport {
  const elements = model.elements;
  const bucketKind: RiskBucketKind = options.bucket ?? "room";
  const units: UnitSystem = options.units ?? unitSystemOf(model);
  const unitMeta = riskUnitsMeta(units);
  const spatial = createRiskSpatialIndex(model);

  const items: Item[] = [];
  const seen = new Set<string>();
  let repeated = 0, notChecked = 0;
  for (const { source, findings } of inputs) {
    for (const f of findings) {
      if (isNotChecked(f)) { notChecked++; continue; }
      if (seen.has(f.id)) { repeated++; continue; }
      seen.add(f.id);
      items.push({ id: f.id, source, category: f.rule, elementIds: f.elementIds, where: spatial.locateFinding(f) });
    }
  }
  if (questions) {
    for (const q of questions) {
      const pin = q.anchor.point;
      const pinLevel = pin ? elements[pin.levelId] : undefined;
      const where = (pin && pinLevel?.kind === "level" ? spatial.locatePoint(pinLevel, pin.position, "point") : null)
        ?? spatial.locateElements(q.anchor.elementIds)
        ?? { level: null };
      items.push({ id: q.id, source: "questions:open", category: q.type, elementIds: q.anchor.elementIds, where });
    }
  }

  const levelFilter = options.levels?.length ? spatial.levelsMatching(options.levels) : null;
  const roomFilter = options.rooms?.length ? new Set(options.rooms) : null;

  const sources = inputs.map((i) => i.source).concat(questions ? ["questions:open" as const] : []);
  const zero = () => Object.fromEntries(sources.map((s) => [s, 0])) as Record<string, number>;
  const totals = zero();
  const unlocated = { total: 0, counts: zero(), findingIds: [] as string[] };
  const locatedBy: Record<RiskLocatedBy, number> = { point: 0, element: 0, level: 0 };
  let outside = 0;

  interface Acc { key: string; level: Level; room?: RiskRoomInfo; counts: Record<string, number>; categories: Record<string, number>; total: number; elements: Set<string>; findingIds: string[]; changed: string[] }
  const accs = new Map<string, Acc>();
  const isOutside = (level: Level, room: RiskRoomInfo | undefined) => (levelFilter !== null && !levelFilter.has(level.id)) || (roomFilter !== null && !(room && roomFilter.has(room.id)));
  const accOf = (level: Level, room: RiskRoomInfo | undefined): Acc => {
    const inRoom = bucketKind === "room" && room;
    const key = inRoom ? `room:${room.id}` : `level:${level.id}`;
    let acc = accs.get(key);
    if (!acc) {
      acc = { key, level, ...(inRoom ? { room } : {}), counts: zero(), categories: {}, total: 0, elements: new Set(), findingIds: [], changed: [] };
      accs.set(key, acc);
    }
    return acc;
  };
  for (const item of items) {
    const { level, room, by } = item.where;
    if (!level) {
      if (levelFilter || roomFilter) { outside++; continue; }
      totals[item.source] = (totals[item.source] ?? 0) + 1;
      unlocated.total++;
      unlocated.counts[item.source] = (unlocated.counts[item.source] ?? 0) + 1;
      if (unlocated.findingIds.length < MAX_IDS) unlocated.findingIds.push(item.id);
      continue;
    }
    if (isOutside(level, room)) { outside++; continue; }
    totals[item.source] = (totals[item.source] ?? 0) + 1;
    if (by) locatedBy[by]++;
    const acc = accOf(level, room);
    acc.counts[item.source] = (acc.counts[item.source] ?? 0) + 1;
    acc.categories[item.category] = (acc.categories[item.category] ?? 0) + 1;
    acc.total++;
    for (const id of item.elementIds) acc.elements.add(id);
    if (acc.findingIds.length < MAX_IDS) acc.findingIds.push(item.id);
  }

  // Changed elements, located like a finding's element: its room, else its level.
  let changes: RiskChanges | undefined;
  if (options.changes) {
    const c = { located: 0, unlocated: 0, removed: 0, notRead: 0, outside: 0, unlocatedIds: [] as string[], removedIds: [] as string[], notReadIds: [] as string[] };
    const complete = options.changes.completeRead !== false;
    const ids = [...new Set(options.changes.elementIds)];
    for (const id of ids) {
      if (!Object.hasOwn(elements, id) || !isLiveElement(elements[id])) {
        if (complete) {
          c.removed++;
          if (c.removedIds.length < MAX_IDS) c.removedIds.push(id);
        } else {
          c.notRead++;
          if (c.notReadIds.length < MAX_IDS) c.notReadIds.push(id);
        }
        continue;
      }
      const where = spatial.locateElements([id]);
      if (!where?.level) {
        if (levelFilter || roomFilter) { c.outside++; continue; }
        c.unlocated++;
        if (c.unlocatedIds.length < MAX_IDS) c.unlocatedIds.push(id);
        continue;
      }
      if (isOutside(where.level, where.room)) { c.outside++; continue; }
      c.located++;
      accOf(where.level, where.room).changed.push(id);
    }
    const counted = options.changes.changedCount;
    changes = {
      label: options.changes.label, given: ids.length,
      ...(counted !== undefined ? { changedCount: counted } : {}),
      ...c,
    };
  }

  const areaMm2Of = (acc: Acc): number | null =>
    acc.room ? spatial.roomAreaMm2(acc.room.id)
      : bucketKind === "level" ? spatial.levelAreaMm2(acc.level.id, roomFilter)
      : null;

  const all: RiskBucket[] = [...accs.values()].map((acc) => {
    const areaMm2 = areaMm2Of(acc);
    const { area } = riskAreaDisplay(areaMm2, units);
    const bounds = acc.changed.length && acc.room ? planBoxOf(acc.room.footprints.flatMap(f => f.outline)) : undefined;
    const density = areaMm2 !== null && areaMm2 > 0
      ? Object.fromEntries([...Object.entries(acc.counts), ["total", acc.total] as const].map(([s, n]) => [s, riskDensity(n, areaMm2, units) ?? 0]))
      : null;
    const ids = [...acc.elements].sort();
    return {
      ...(bounds && bounds.maxX > bounds.minX && bounds.maxY > bounds.minY && Object.values(bounds).every(Number.isFinite)
        ? { changedBoundsMm: bounds } : {}),
      key: acc.key, levelId: acc.level.id, levelName: acc.level.name,
      ...(acc.room ? { roomId: acc.room.id, roomName: acc.room.name, roomNumber: acc.room.number } : {}),
      area, counts: acc.counts, categories: acc.categories, total: acc.total, density,
      elementIds: ids.slice(0, MAX_IDS), elementCount: ids.length, findingIds: acc.findingIds,
      ...(changes ? { changed: acc.changed.length, changedIds: [...acc.changed].sort().slice(0, MAX_IDS) } : {}),
    };
  });
  all.sort(options.orderBy === "density" ? compareLocationDensity : (a, b) => b.total - a.total || (b.changed ?? 0) - (a.changed ?? 0) || a.levelName.localeCompare(b.levelName) || (a.roomName ?? "").localeCompare(b.roomName ?? "") || a.key.localeCompare(b.key));
  const cap = Math.max(1, Math.min(MAX_BUCKETS, Math.floor(options.maxBuckets ?? DEFAULT_BUCKETS)));
  return {
    bucket: bucketKind, units: unitMeta.units, areaUnit: unitMeta.areaUnit, densityPer: unitMeta.densityPer,
    ...(options.orderBy === "density" ? { orderBy: options.orderBy } : {}),
    sources, totals, buckets: all.slice(0, cap), omittedBuckets: Math.max(0, all.length - cap),
    unlocated, locatedBy, outside, repeated, notChecked,
    ...(changes ? {
      changes,
      changeLocations: all.flatMap(b => (b.changed ?? 0) > 0 ? [{
        key: b.key, levelId: b.levelId, levelName: b.levelName,
        ...(b.roomId ? { roomId: b.roomId, roomNumber: b.roomNumber } : {}),
        ...(b.changedBoundsMm ? { changedBoundsMm: b.changedBoundsMm } : {}),
      }] : []),
    } : {}),
  };
}

/** The open questions, for the `questions:open` source. */
export function openQuestionsOf(model: ModelState): readonly Question[] {
  return questionsWithStatus(model.elements, "open");
}
