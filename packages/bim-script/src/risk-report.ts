import { isNotChecked, type Finding } from "@permitzip/bim-lint";
import {
  elementsOfKind,
  levelOf,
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
}

export interface RiskReport {
  readonly bucket: RiskBucketKind;
  readonly units: UnitSystem;
  readonly areaUnit: "sf" | "m²";
  readonly densityPer: "1,000 sf" | "100 m²";
  readonly sources: readonly RiskSource[];
  /** Findings per source, located or not, inside the filter. */
  readonly totals: Readonly<Record<string, number>>;
  /** Most findings first; ties by level then room name. A sort, not a score. */
  readonly buckets: readonly RiskBucket[];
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
}

export interface RiskFindingInput {
  readonly source: RiskSource;
  readonly findings: readonly Finding[];
}

export interface RiskReportOptions {
  readonly bucket?: RiskBucketKind;
  /** Level ids or names: only findings located on these levels. */
  readonly levels?: readonly string[];
  /** Room or space ids: only findings located in these. */
  readonly rooms?: readonly string[];
  readonly units?: UnitSystem;
  /** At most this many buckets (default 20, at most 200). */
  readonly maxBuckets?: number;
}

const MAX_IDS = 20;
const DEFAULT_BUCKETS = 20;
const MAX_BUCKETS = 200;
const MM2_PER_SF = 304.8 * 304.8;
const MM2_PER_M2 = 1_000_000;
const MM_PER_FT = 304.8;

interface Located {
  readonly level: Level | null;
  readonly room?: RoomLike;
  readonly by?: RiskLocatedBy;
}

interface Item {
  readonly id: string;
  readonly source: RiskSource;
  readonly category: string;
  readonly elementIds: readonly string[];
  readonly where: Located;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

interface RoomLike {
  readonly id: string;
  readonly name: string;
  readonly number: string;
  readonly footprints: readonly { readonly outline: readonly Vec2[] }[];
}

/** Keep explicit spatial anchors even when a space has not yet been drawn.
 * A space made from rooms uses their geometry only for its own bucket. */
function roomsByLevel(elements: ModelState["elements"]) {
  const map = new Map<string, RoomLike[]>();
  const byId = new Map<string, RoomLike>();
  const add = (el: BimElement, row: RoomLike) => {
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

export function evaluateRiskReport(
  model: ModelState,
  inputs: readonly RiskFindingInput[],
  questions: readonly Question[] | null,
  options: RiskReportOptions = {},
): RiskReport {
  const elements = model.elements;
  const bucketKind: RiskBucketKind = options.bucket ?? "room";
  const units: UnitSystem = options.units ?? unitSystemOf(model);
  const mm2PerUnit = units === "metric" ? MM2_PER_M2 : MM2_PER_SF;
  const densityBase = units === "metric" ? 100 : 1000;
  const { rooms, byId } = roomsByLevel(elements);

  const roomAtPoint = (level: Level, p: Vec2) => rooms.get(level.id)?.find((r) => r.footprints.some(f => pointInOutline(p, f.outline)));
  const at = (level: Level | null, p: Vec2 | null, by: RiskLocatedBy): Located => {
    if (!level) return { level: null };
    const room = p ? roomAtPoint(level, p) : undefined;
    return { level, ...(room ? { room } : {}), by };
  };
  const byElements = (ids: readonly string[]): Located | null => {
    let onLevel: Level | null = null;
    for (const id of ids) {
      const el = elements[id];
      if (!el) continue;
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

  const items: Item[] = [];
  const seen = new Set<string>();
  let repeated = 0, notChecked = 0;
  for (const { source, findings } of inputs) {
    for (const f of findings) {
      if (isNotChecked(f)) { notChecked++; continue; }
      if (seen.has(f.id)) { repeated++; continue; }
      seen.add(f.id);
      const named = f.at.level ? levelNamed(elements, f.at.level) : null;
      const hasPoint = Number.isFinite(f.at.x_ft) && Number.isFinite(f.at.y_ft)
        && (f.at.hasPoint ?? (f.at.x_ft !== 0 || f.at.y_ft !== 0));
      const where = (named && hasPoint ? at(named, { x: f.at.x_ft * MM_PER_FT, y: f.at.y_ft * MM_PER_FT }, "point") : null)
        ?? byElements(f.elementIds)
        ?? (named ? { level: named, by: "level" as const } : { level: null });
      items.push({ id: f.id, source, category: f.rule, elementIds: f.elementIds, where });
    }
  }
  if (questions) {
    for (const q of questions) {
      const pin = q.anchor.point;
      const pinLevel = pin ? elements[pin.levelId] : undefined;
      const where = (pin && pinLevel?.kind === "level" ? at(pinLevel, pin.position, "point") : null)
        ?? byElements(q.anchor.elementIds)
        ?? { level: null };
      items.push({ id: q.id, source: "questions:open", category: q.type, elementIds: q.anchor.elementIds, where });
    }
  }

  const levelFilter = options.levels?.length
    ? new Set(options.levels.flatMap((name) => levelsNamed(elements, name).map((l) => l.id)))
    : null;
  const roomFilter = options.rooms?.length ? new Set(options.rooms) : null;

  const sources = inputs.map((i) => i.source).concat(questions ? ["questions:open" as const] : []);
  const zero = () => Object.fromEntries(sources.map((s) => [s, 0])) as Record<string, number>;
  const totals = zero();
  const unlocated = { total: 0, counts: zero(), findingIds: [] as string[] };
  const locatedBy: Record<RiskLocatedBy, number> = { point: 0, element: 0, level: 0 };
  let outside = 0;

  interface Acc { key: string; level: Level; room?: RoomLike; counts: Record<string, number>; categories: Record<string, number>; total: number; elements: Set<string>; findingIds: string[] }
  const accs = new Map<string, Acc>();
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
    if ((levelFilter && !levelFilter.has(level.id)) || (roomFilter && !(room && roomFilter.has(room.id)))) { outside++; continue; }
    totals[item.source] = (totals[item.source] ?? 0) + 1;
    if (by) locatedBy[by]++;
    const inRoom = bucketKind === "room" && room;
    const key = inRoom ? `room:${room.id}` : `level:${level.id}`;
    let acc = accs.get(key);
    if (!acc) {
      acc = { key, level, ...(inRoom ? { room } : {}), counts: zero(), categories: {}, total: 0, elements: new Set(), findingIds: [] };
      accs.set(key, acc);
    }
    acc.counts[item.source] = (acc.counts[item.source] ?? 0) + 1;
    acc.categories[item.category] = (acc.categories[item.category] ?? 0) + 1;
    acc.total++;
    for (const id of item.elementIds) acc.elements.add(id);
    if (acc.findingIds.length < MAX_IDS) acc.findingIds.push(item.id);
  }

  // Filter the denominator independently of the findings. Selected rooms
  // with zero findings still contribute area, including grouped spaces
  // that are indexed by id but do not participate in point location.
  const selected = new Map<string, RoomLike[]>();
  if (roomFilter && bucketKind === "level") {
    for (const id of roomFilter) {
      const row = byId.get(id);
      const el = elements[id];
      const level = row && el && levelOf(elements, el);
      if (!row || !level) continue;
      const list = selected.get(level.id) ?? [];
      list.push(row);
      selected.set(level.id, list);
    }
  }
  const areaOf = (acc: Acc): number | null => {
    const footprints = acc.room?.footprints ?? (bucketKind === "level"
      ? (roomFilter ? selected : rooms).get(acc.level.id)?.flatMap(r => r.footprints) : undefined);
    if (!footprints?.length) return null;
    const mm2 = planUnionAreaMm2(footprints);
    return typeof mm2 === "number" && mm2 > 0 ? mm2 / mm2PerUnit : null;
  };
  const all: RiskBucket[] = [...accs.values()].map((acc) => {
    const area = areaOf(acc);
    const density = area && area > 0
      ? Object.fromEntries([...Object.entries(acc.counts), ["total", acc.total] as const].map(([s, n]) => [s, round2((n * densityBase) / area)]))
      : null;
    const ids = [...acc.elements].sort();
    return {
      key: acc.key, levelId: acc.level.id, levelName: acc.level.name,
      ...(acc.room ? { roomId: acc.room.id, roomName: acc.room.name, roomNumber: acc.room.number } : {}),
      area: area === null ? null : round2(area), counts: acc.counts, categories: acc.categories, total: acc.total, density,
      elementIds: ids.slice(0, MAX_IDS), elementCount: ids.length, findingIds: acc.findingIds,
    };
  });
  all.sort((a, b) => b.total - a.total || a.levelName.localeCompare(b.levelName) || (a.roomName ?? "").localeCompare(b.roomName ?? "") || a.key.localeCompare(b.key));
  const cap = Math.max(1, Math.min(MAX_BUCKETS, Math.floor(options.maxBuckets ?? DEFAULT_BUCKETS)));
  return {
    bucket: bucketKind, units, areaUnit: units === "metric" ? "m²" : "sf", densityPer: units === "metric" ? "100 m²" : "1,000 sf",
    sources, totals, buckets: all.slice(0, cap), omittedBuckets: Math.max(0, all.length - cap),
    unlocated, locatedBy, outside, repeated, notChecked,
  };
}

/** The open questions, for the `questions:open` source. */
export function openQuestionsOf(model: ModelState): readonly Question[] {
  return questionsWithStatus(model.elements, "open");
}
