import { elementLevel, elementsOfKind, importedBodiesEpoch, isLiveElement, levelOf, registerRevisionCarry, unitSystemOf, type Level, type ModelState, type UnitSystem } from "@permitzip/bim-kernel";
import { activePackSet, withDefaultModelStatePacks, type PackSet } from "@permitzip/bim-kernel/packs";
import { findingOnLevel, LintEngine, RULE_UNAVAILABLE_SUBJECT } from "./engine";
import { createRiskSpatialIndex, riskAreaDisplay, riskDensity, riskUnitsMeta, type RiskLocatedBy, type RiskRoomInfo } from "./risk-report";
import { activeLintRules } from "./rules";
import { isNotChecked } from "./rules/not-checked";
import { ruleNotChecked, rulesFor, type RuleDef } from "./rules/registry";
import { effectiveLintConfig, rulesTurnedOff, type RuleTurnedOff } from "./settings";
import { CONSTRUCTABILITY_CATEGORIES, lintStageProblem, readLintConfig, type ConstructabilityCategory, type Finding, type LinkedModelIndex, type LintStage, type Severity } from "./types";

/**
 * The constructability review: the `constructability` rule set (the rules
 * that name a category, `RuleDef.constructability`) run over the whole model,
 * each finding counted once under its rule's category and its level, with an
 * area-weighted risk view (`areaRisk`) reusing `risk-report`'s room/level
 * floor-area attribution and density math (counts and densities side by side,
 * no composite score). Read only. Beside the counts it says what it could not
 * judge, so a zero is never read as a pass: rules the model has nothing for,
 * rules a stored setting turned off, elements a rule skipped, checks that
 * failed and solids that could not be read.
 */

/** The level row a finding with no level is counted in. */
export const NO_LEVEL = "(no level)";
/** Findings listed by default; `total` and the counts always cover every one. */
export const CONSTRUCTABILITY_DEFAULT_LIST = 200;
/** The most findings one review lists. */
export const CONSTRUCTABILITY_MAX_LIST = 1000;
const MAX_AREA_BUCKET_IDS = 20;

export interface ConstructabilityOptions {
  /** Only these levels (names or ids). Findings elsewhere are counted in `outside`. Absent: every level. Empty is refused. */
  readonly levels?: readonly string[];
  /** Only these rooms or spaces (ids). Findings elsewhere are counted in `outside`. Absent: every room and level. Empty is refused. */
  readonly rooms?: readonly string[];
  /** Only these categories. Absent: all. Empty is refused. */
  readonly categories?: readonly ConstructabilityCategory[];
  /** Leave out findings below this severity (default "info": keep all). */
  readonly minSeverity?: Severity;
  /** How many findings to list, 0 to 1000 (default 200). The counts cover every finding. */
  readonly maxFindings?: number;
  /** Display unit system for `areaRisk` (`"imperial"` for sf / per 1,000 sf, `"metric"` for m² / per 100 m²). Default: the model's units. */
  readonly units?: UnitSystem;
  /** Linked models to check against (a door in a linked IFC model). Absent: the model's own elements only. */
  readonly linked?: readonly LinkedModelIndex[];
  /** Optional check stage (`author`, `review`, `issue`) to apply per-stage severity floors (raise-only). */
  readonly stage?: LintStage;
}

export interface ConstructabilityFinding {
  /** The finding's stable id (what an acceptance names). */
  readonly id: string;
  readonly rule: string;
  readonly category: ConstructabilityCategory;
  readonly severity: Severity;
  /** The rule's shipped severity when a firm or project setting changed it. Absent when unchanged. */
  readonly severityFrom?: Severity;
  /** Which stored layers changed this finding's severity, lowest first. Present with `severityFrom`. */
  readonly setBy?: readonly ("firm" | "project" | "session")[];
  /** The elements it names: pass one to `documents.addQuestion` to raise an RFI on it. */
  readonly elementIds: readonly string[];
  /** Its level's name, or "(no level)". */
  readonly level: string;
  readonly message: string;
  /** Where it is, in feet, when the rule measured a point. */
  readonly at?: { readonly x_ft: number; readonly y_ft: number; readonly z_ft: number };
}

export interface ConstructabilityLevelRow {
  readonly level: string;
  readonly total: number;
  readonly byCategory: Readonly<Record<ConstructabilityCategory, number>>;
}

/** One room, space, or level bucket in the area-weighted constructability risk view (`areaRisk`). */
export interface ConstructabilityAreaBucket {
  /** `"room:<id>"` for a room or space, or `"level:<id>"` for a level row (or findings on a level in no room). */
  readonly key: string;
  readonly levelId: string;
  readonly levelName: string;
  /** Present on room/space buckets; absent on level-only buckets. */
  readonly roomId?: string;
  readonly roomName?: string;
  readonly roomNumber?: string;
  /** Measured floor area in square metres (`m²`), or null when unknown or zero. */
  readonly areaM2: number | null;
  /** Measured floor area in the report's display units (`sf` or `m²`), or null when unknown or zero. */
  readonly area: number | null;
  /** Total constructability findings in this bucket. */
  readonly total: number;
  /** Counts per constructability category (every category present, zero when none). */
  readonly byCategory: Readonly<Record<ConstructabilityCategory, number>>;
  /** Total findings per `1,000 sf` (imperial) or `100 m²` (metric). Null when floor area is unknown or zero. */
  readonly density: number | null;
  /** Per-category density per `1,000 sf` or `100 m²`. Null when floor area is unknown or zero. */
  readonly densityByCategory: Readonly<Record<ConstructabilityCategory, number>> | null;
  /** Distinct element IDs named by findings in this bucket (up to 20; `elementCount` counts all). */
  readonly elementIds: readonly string[];
  readonly elementCount: number;
  /** Finding IDs in this bucket (up to 20; `total` counts all). */
  readonly findingIds: readonly string[];
}

/** Constructability findings with no point, no located element, and no level. Never mixed into any room or level denominator. */
export interface ConstructabilityAreaUnlocated {
  readonly total: number;
  readonly byCategory: Readonly<Record<ConstructabilityCategory, number>>;
  /** Distinct element IDs named by unlocated findings (up to 20; `elementCount` counts all). */
  readonly elementIds: readonly string[];
  readonly elementCount: number;
  /** Finding IDs in this bucket (up to 20; `total` counts all). */
  readonly findingIds: readonly string[];
}

/**
 * Area-weighted constructability risk view (#2279 / #2282): counts and densities
 * side by side per 1,000 sf (imperial) or per 100 m² (metric), with unlocated
 * findings in an explicit `unlocated` bucket and zero composite risk score.
 */
export interface ConstructabilityAreaRisk {
  readonly units: UnitSystem;
  readonly areaUnit: "sf" | "m²";
  readonly densityPer: "1,000 sf" | "100 m²";
  readonly unitBasis: "per 1,000 sf" | "per 100 m²";
  /** Per-level counts, union room floor area, and density in elevation order. */
  readonly byLevel: readonly ConstructabilityAreaBucket[];
  /** Per-room/space counts, floor area, and density (plus `level:<id>` rows with null area/density for findings in no room), most findings first. */
  readonly byRoom: readonly ConstructabilityAreaBucket[];
  /** Findings with no point, no located element, and no level. */
  readonly unlocated: ConstructabilityAreaUnlocated;
  /** How located findings were placed (`point`, `element`, `level`). */
  readonly locatedBy: Readonly<Record<RiskLocatedBy, number>>;
}

/** One rule of the set and whether it ran here. */
export interface ConstructabilityRuleRow {
  readonly rule: string;
  readonly category: ConstructabilityCategory;
  readonly title: string;
  /** "ran"; "turned off" by a stored firm or project setting; "not run": the model has nothing it can check (see `why`). */
  readonly state: "ran" | "turned off" | "not run";
  readonly why?: string;
  readonly findings: number;
}

/** What a rule could not judge: elements it skipped, or checks that failed on an element. */
export interface ConstructabilityNotChecked {
  readonly rule: string;
  readonly count: number;
  readonly message: string;
  /** Up to 20 of them. */
  readonly elementIds: readonly string[];
}

export interface ConstructabilityReview {
  readonly ruleset: "constructability";
  /** Every finding that passes the filters, listed or not. */
  readonly total: number;
  /** How many are listed in `findings`. */
  readonly shown: number;
  /** Counts by category, every category present (zero when none). */
  readonly byCategory: Readonly<Record<ConstructabilityCategory, number>>;
  /** Counts by level: the asked levels in elevation order (zero rows kept), else every level with a finding; "(no level)" last. */
  readonly byLevel: readonly ConstructabilityLevelRow[];
  /** Area-weighted risk breakdown by level and room (per 1,000 sf or per 100 m²) plus explicit `unlocated` bucket. */
  readonly areaRisk: ConstructabilityAreaRisk;
  /** By category order, then worst first, then level and id. */
  readonly findings: readonly ConstructabilityFinding[];
  readonly rules: readonly ConstructabilityRuleRow[];
  readonly turnedOff: readonly RuleTurnedOff[];
  readonly notChecked: readonly ConstructabilityNotChecked[];
  /** Solids that could not be read. No rule measured them, so a finding that needs one can be missing. Absent: none. */
  readonly unread?: { readonly count: number; readonly message: string; readonly elementIds: readonly string[] };
  /** With `levels` or `rooms`: findings outside the requested levels or rooms. Absent without `levels` or `rooms`. */
  readonly outside?: number;
}

const SEVERITY_RANK: Readonly<Record<Severity, number>> = { error: 0, warning: 1, info: 2 };
const CATEGORY_RANK: ReadonlyMap<string, number> = new Map(CONSTRUCTABILITY_CATEGORIES.map((c, i) => [c, i]));

const zeroCounts = (): Record<ConstructabilityCategory, number> =>
  Object.fromEntries(CONSTRUCTABILITY_CATEGORIES.map((c) => [c, 0])) as Record<ConstructabilityCategory, number>;

/** The rules the set holds under the pack set in force (built-in ones and add-ons' that name a category). */
export function constructabilityRules(): readonly (RuleDef & { readonly constructability: ConstructabilityCategory })[] {
  return activeLintRules().filter((r): r is RuleDef & { readonly constructability: ConstructabilityCategory } => r.constructability !== undefined);
}

/** Why these options can't be used, in words; null when they can. Shared by every caller, so they refuse alike. */
export function constructabilityOptionsProblem(model: Pick<ModelState, "elements">, options: ConstructabilityOptions): string | null {
  const { levels, rooms, categories, maxFindings, minSeverity, units } = options;
  if (levels !== undefined) {
    if (!Array.isArray(levels)) return "levels is a list of level names or ids.";
    if (levels.length === 0) return "levels is empty: name at least one level, or leave levels out to review every level.";
    const known = elementsOfKind(model.elements, "level");
    for (const given of levels) {
      if (typeof given !== "string" || given.trim() === "") return "levels holds level names or ids, as text.";
      if (!levelMatch(known, given)) {
        const names = known.map((l) => l.name).slice(0, 12);
        return `No level is named "${given}".${names.length > 0 ? ` Levels: ${names.join(", ")}.` : " The model has no levels."}`;
      }
    }
  }
  if (rooms !== undefined) {
    if (!Array.isArray(rooms)) return "rooms is a list of room or space ids.";
    if (rooms.length === 0) return "rooms is empty: name at least one room or space id, or leave rooms out to review every room.";
    const knownRooms = [...elementsOfKind(model.elements, "room"), ...elementsOfKind(model.elements, "space")];
    const knownIds = new Set<string>(knownRooms.map((r) => r.id));
    for (const given of rooms) {
      if (typeof given !== "string" || given.trim() === "") return "rooms holds room or space ids, as text.";
      if (!knownIds.has(given)) {
        const ids = knownRooms.map((r) => r.id).slice(0, 12);
        return `No room or space has id "${given}".${ids.length > 0 ? ` Rooms/spaces: ${ids.join(", ")}.` : " The model has no rooms or spaces."}`;
      }
    }
  }
  if (categories !== undefined) {
    if (!Array.isArray(categories)) return `categories is a list of ${CONSTRUCTABILITY_CATEGORIES.map((c) => `"${c}"`).join(", ")}.`;
    if (categories.length === 0) return "categories is empty: name at least one category, or leave categories out for all.";
    for (const bad of categories) if (typeof bad !== "string" || !CATEGORY_RANK.has(bad)) return `"${String(bad)}" is not a category. Use ${CONSTRUCTABILITY_CATEGORIES.map((c) => `"${c}"`).join(", ")}.`;
  }
  if (minSeverity !== undefined && (typeof minSeverity !== "string" || !Object.prototype.hasOwnProperty.call(SEVERITY_RANK, minSeverity))) return `minSeverity is "error", "warning" or "info"; "${String(minSeverity)}" was given.`;
  if (maxFindings !== undefined && (typeof maxFindings !== "number" || !Number.isInteger(maxFindings) || maxFindings < 0 || maxFindings > CONSTRUCTABILITY_MAX_LIST)) {
    return `maxFindings is a whole number from 0 to ${CONSTRUCTABILITY_MAX_LIST}.`;
  }
  if (units !== undefined && units !== "imperial" && units !== "metric") {
    return `units is "imperial" or "metric"; "${String(units)}" was given.`;
  }
  const stageProblem = lintStageProblem(options.stage);
  if (stageProblem) return stageProblem;
  return null;
}

function levelMatch<L extends { readonly id: string; readonly name: string }>(levels: readonly L[], given: string): L | undefined {
  const q = given.trim().toLowerCase();
  return levels.find((l) => l.id.toLowerCase() === q) ?? levels.find((l) => l.name.trim().toLowerCase() === q);
}

// Move a warm index only along a known edit, never by matching a model id.
// A fork can consume the old index once. Reading the other fork rebuilds it.
interface Index {
  readonly engine: LintEngine;
  readonly model: ModelState;
  readonly packs: PackSet;
  readonly epoch: string;
  readonly changed: readonly string[];
}

const indexes = new WeakMap<ModelState["elements"], Index>();
registerRevisionCarry("lint.constructability", (from, to, changed) => {
  const current = indexes.get(from);
  if (!current || indexes.has(to)) return;
  indexes.delete(from);
  // Rebuild after a large edit burst instead of retaining all intermediate changes.
  if (current.changed.length + changed.length > 4096) return;
  indexes.set(to, { ...current, changed: [...current.changed, ...changed] });
});

type CachedReview = { readonly packs: PackSet; readonly epoch: string; readonly review: ConstructabilityReview };
const memo = new WeakMap<ModelState, Map<string, CachedReview>>();

/**
 * Run the constructability rule set over `model` and group its findings.
 * Throws an Error that says what is wrong with the options
 * (`constructabilityOptionsProblem`).
 */
export function constructabilityReview(model: ModelState, options: ConstructabilityOptions = {}): ConstructabilityReview {
  return withDefaultModelStatePacks(model, () => scopedReview(model, options));
}

function scopedReview(model: ModelState, options: ConstructabilityOptions): ConstructabilityReview {
  const epoch = importedBodiesEpoch();
  const problem = constructabilityOptionsProblem(model, options);
  if (problem) throw new Error(problem);
  const packs = activePackSet();
  const key = options.linked && options.linked.length > 0
    ? null
    : JSON.stringify([options.levels ?? null, options.rooms ?? null, options.categories ?? null, options.minSeverity ?? null, options.maxFindings ?? null, options.units ?? null, options.stage ?? null]);
  if (key !== null) {
    const hit = memo.get(model)?.get(key);
    if (hit && hit.packs === packs && hit.epoch === epoch) return hit.review;
  }
  const prior = key !== null ? indexes.get(model.elements) : undefined;
  const engine = prior?.engine ?? new LintEngine();
  if (prior) indexes.delete(model.elements);
  if (prior && prior.packs === packs && prior.epoch === epoch && prior.model.settings === model.settings &&
      prior.model.connections === model.connections && prior.model.modelId === model.modelId) {
    const ids = engine.withTypedInstances(prior.changed, prior.model, model);
    engine.advance(model, ids);
  } else {
    engine.build(model, options.linked ?? []);
  }
  const review = reviewOf(model, options, engine);
  if (key !== null) {
    let byKey = memo.get(model);
    if (!byKey) {
      byKey = new Map<string, CachedReview>();
      memo.set(model, byKey);
    }
    const oldest = byKey.size >= 8 ? byKey.keys().next().value : undefined;
    if (oldest !== undefined) byKey.delete(oldest);
    byKey.set(key, { packs, epoch, review });
    indexes.set(model.elements, { engine, packs, epoch, model, changed: [] });
  }
  return review;
}

interface AreaBucketAcc {
  readonly key: string;
  readonly level: Level;
  readonly room?: RiskRoomInfo;
  readonly byCategory: Record<ConstructabilityCategory, number>;
  total: number;
  readonly elements: Set<string>;
  readonly findingIds: string[];
}

function finalizeAreaBucket(acc: AreaBucketAcc, areaMm2: number | null, units: UnitSystem): ConstructabilityAreaBucket {
  const { areaM2, area } = riskAreaDisplay(areaMm2, units);
  const density = riskDensity(acc.total, areaMm2, units);
  const densityByCategory = areaMm2 !== null && areaMm2 > 0
    ? Object.fromEntries(CONSTRUCTABILITY_CATEGORIES.map((c) => [c, riskDensity(acc.byCategory[c], areaMm2, units) ?? 0])) as Record<ConstructabilityCategory, number>
    : null;
  const ids = [...acc.elements].sort();
  return {
    key: acc.key,
    levelId: acc.level.id,
    levelName: acc.level.name,
    ...(acc.room ? { roomId: acc.room.id, roomName: acc.room.name, roomNumber: acc.room.number } : {}),
    areaM2,
    area,
    total: acc.total,
    byCategory: acc.byCategory,
    density,
    densityByCategory,
    elementIds: ids.slice(0, MAX_AREA_BUCKET_IDS),
    elementCount: ids.length,
    findingIds: acc.findingIds,
  };
}

function reviewOf(model: ModelState, options: ConstructabilityOptions, engine: LintEngine): ConstructabilityReview {
  const linked = options.linked ?? [];
  const config = readLintConfig({
    ruleset: "constructability",
    include_linked: linked.length > 0,
    ...(options.stage !== undefined ? { stage: options.stage } : {}),
  });
  const effective = effectiveLintConfig(model, config);
  const set = constructabilityRules();
  const categoryOf = new Map<string, ConstructabilityCategory>(set.map((r) => [r.id, r.constructability]));
  const raw = engine.check({ config });
  const availability = new Map(engine.availability(config).map((a) => [a.rule, a]));
  const running = new Set(rulesFor(set, effective).map((r) => r.id));
  const spatial = createRiskSpatialIndex(model);

  // Levels asked, by id and name; a finding is on one when its level or a level it reads matches.
  const allLevels = elementsOfKind(model.elements, "level").slice().sort((a, b) => a.elevationMm - b.elevationMm || a.name.localeCompare(b.name));
  const asked = options.levels?.map((given) => levelMatch(allLevels, given)).filter((l): l is NonNullable<typeof l> => l !== undefined);
  const askedUnique = asked ? allLevels.filter((l) => asked.some((a) => a.id === l.id)) : undefined;
  const askedIds = askedUnique ? new Set<string>(askedUnique.map((l) => l.id)) : null;
  const roomFilter = options.rooms ? new Set<string>(options.rooms) : null;
  const wantCategory = options.categories ? new Set<string>(options.categories) : null;
  const minRank = SEVERITY_RANK[options.minSeverity ?? "info"];

  interface KeptItem {
    readonly finding: ConstructabilityFinding;
    readonly locatedLevel: Level | null;
    readonly locatedRoom?: RiskRoomInfo;
    readonly locatedBy?: RiskLocatedBy;
  }
  const keptItems: KeptItem[] = [];
  const failed = new Map<string, { count: number; message: string; elementIds: string[] }>();
  let outside = 0;
  for (const f of raw) {
    // Only the set's rules count (a session can't add others here, but a finding never goes uncounted for want of a category).
    const category = categoryOf.get(f.rule);
    if (category === undefined) continue;
    const isRequiredUnavailable = f.subject === RULE_UNAVAILABLE_SUBJECT;
    const matchedLevel = isRequiredUnavailable
      ? undefined
      : askedUnique?.find((l) => findingOnLevel(f, model, l.id) || findingOnLevel(f, model, l.name));
    const levelName = isRequiredUnavailable
      ? NO_LEVEL
      : askedUnique
        ? matchedLevel?.name
        : (f.at.level || NO_LEVEL);
    // A check that failed on an element is what it could not judge, never a detail to fix. One with no level can't be ruled out of the levels asked.
    if (isNotChecked(f)) {
      if (levelName === undefined && f.at.level !== "") continue;
      const entry = failed.get(f.rule) ?? { count: 0, message: f.message, elementIds: [] };
      entry.count += 1;
      if (entry.elementIds.length < 20) entry.elementIds.push(...f.elementIds.slice(0, 20 - entry.elementIds.length));
      failed.set(f.rule, entry);
      continue;
    }
    if (wantCategory && !wantCategory.has(category)) continue;
    if (SEVERITY_RANK[f.severity] > minRank) continue;
    if (levelName === undefined) {
      outside += 1;
      continue;
    }
    const located = isRequiredUnavailable ? { level: null } : spatial.locateFinding(f);
    if (roomFilter && !isRequiredUnavailable) {
      if (!located.room || !roomFilter.has(located.room.id)) {
        outside += 1;
        continue;
      }
    }
    const effectiveLocated = located.level && (!askedIds || askedIds.has(located.level.id))
      ? located
      : matchedLevel
        ? { level: matchedLevel, by: "level" as const }
        : { level: null };
    keptItems.push({
      finding: asReviewFinding(f, category, levelName),
      locatedLevel: effectiveLocated.level,
      ...(effectiveLocated.room ? { locatedRoom: effectiveLocated.room } : {}),
      ...(effectiveLocated.by ? { locatedBy: effectiveLocated.by } : {}),
    });
  }
  keptItems.sort((a, b) => (CATEGORY_RANK.get(a.finding.category) ?? 99) - (CATEGORY_RANK.get(b.finding.category) ?? 99)
    || SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity]
    || levelOrder(allLevels, a.finding.level) - levelOrder(allLevels, b.finding.level)
    || a.finding.level.localeCompare(b.finding.level)
    || a.finding.id.localeCompare(b.finding.id));
  const kept = keptItems.map((k) => k.finding);

  const byCategory = zeroCounts();
  const levelRows = new Map<string, Record<ConstructabilityCategory, number>>();
  for (const l of askedUnique ?? []) levelRows.set(l.name, zeroCounts());
  const perRule = new Map<string, number>();

  // Area-weighted risk accumulators (reusing risk-report's spatial index and density math).
  const units: UnitSystem = options.units ?? unitSystemOf(model);
  const unitMeta = riskUnitsMeta(units);
  const areaLevelAccs = new Map<string, AreaBucketAcc>();
  const areaRoomAccs = new Map<string, AreaBucketAcc>();
  const ensureLevelAcc = (level: Level): AreaBucketAcc => {
    const key = `level:${level.id}`;
    let acc = areaLevelAccs.get(key);
    if (!acc) {
      acc = { key, level, byCategory: zeroCounts(), total: 0, elements: new Set(), findingIds: [] };
      areaLevelAccs.set(key, acc);
    }
    return acc;
  };
  const ensureRoomAcc = (level: Level, room: RiskRoomInfo | undefined): AreaBucketAcc => {
    const key = room ? `room:${room.id}` : `level:${level.id}`;
    let acc = areaRoomAccs.get(key);
    if (!acc) {
      acc = { key, level, ...(room ? { room } : {}), byCategory: zeroCounts(), total: 0, elements: new Set(), findingIds: [] };
      areaRoomAccs.set(key, acc);
    }
    return acc;
  };
  for (const l of askedUnique ?? []) ensureLevelAcc(l);
  if (roomFilter) {
    for (const id of roomFilter) {
      const el = model.elements[id];
      const level = el && isLiveElement(el) ? levelOf(model.elements, el) : null;
      const room = spatial.roomById.get(id);
      if (!level || !room) continue;
      if (askedIds && !askedIds.has(level.id)) continue;
      ensureLevelAcc(level);
      ensureRoomAcc(level, room);
    }
  }
  const unlocatedByCategory = zeroCounts();
  let unlocatedTotal = 0;
  const unlocatedElements = new Set<string>();
  const unlocatedFindingIds: string[] = [];
  const locatedBy: Record<RiskLocatedBy, number> = { point: 0, element: 0, level: 0 };

  for (const item of keptItems) {
    const f = item.finding;
    byCategory[f.category] += 1;
    const row = levelRows.get(f.level) ?? zeroCounts();
    row[f.category] += 1;
    levelRows.set(f.level, row);
    perRule.set(f.rule, (perRule.get(f.rule) ?? 0) + 1);

    if (!item.locatedLevel) {
      unlocatedTotal += 1;
      unlocatedByCategory[f.category] += 1;
      for (const id of f.elementIds) unlocatedElements.add(id);
      if (unlocatedFindingIds.length < MAX_AREA_BUCKET_IDS) unlocatedFindingIds.push(f.id);
      continue;
    }
    if (item.locatedBy) locatedBy[item.locatedBy] += 1;
    const levelAcc = ensureLevelAcc(item.locatedLevel);
    levelAcc.total += 1;
    levelAcc.byCategory[f.category] += 1;
    for (const id of f.elementIds) levelAcc.elements.add(id);
    if (levelAcc.findingIds.length < MAX_AREA_BUCKET_IDS) levelAcc.findingIds.push(f.id);

    const roomAcc = ensureRoomAcc(item.locatedLevel, item.locatedRoom);
    roomAcc.total += 1;
    roomAcc.byCategory[f.category] += 1;
    for (const id of f.elementIds) roomAcc.elements.add(id);
    if (roomAcc.findingIds.length < MAX_AREA_BUCKET_IDS) roomAcc.findingIds.push(f.id);
  }
  const byLevel = [...levelRows.entries()]
    .sort(([a], [b]) => levelOrder(allLevels, a) - levelOrder(allLevels, b) || a.localeCompare(b))
    .map(([level, counts]) => ({ level, total: Object.values(counts).reduce((s, n) => s + n, 0), byCategory: counts }));

  const areaByLevel = [...areaLevelAccs.values()]
    .map((acc) => finalizeAreaBucket(acc, spatial.levelAreaMm2(acc.level.id, roomFilter), units))
    .sort((a, b) => levelOrder(allLevels, a.levelName) - levelOrder(allLevels, b.levelName) || a.levelName.localeCompare(b.levelName) || a.key.localeCompare(b.key));
  const areaByRoom = [...areaRoomAccs.values()]
    .map((acc) => finalizeAreaBucket(acc, acc.room ? spatial.roomAreaMm2(acc.room.id) : null, units))
    .sort((a, b) => b.total - a.total || a.levelName.localeCompare(b.levelName) || (a.roomName ?? "").localeCompare(b.roomName ?? "") || a.key.localeCompare(b.key));
  const unlocatedIdsSorted = [...unlocatedElements].sort();
  const areaRisk: ConstructabilityAreaRisk = {
    units: unitMeta.units,
    areaUnit: unitMeta.areaUnit,
    densityPer: unitMeta.densityPer,
    unitBasis: unitMeta.unitBasis,
    byLevel: areaByLevel,
    byRoom: areaByRoom,
    unlocated: {
      total: unlocatedTotal,
      byCategory: unlocatedByCategory,
      elementIds: unlocatedIdsSorted.slice(0, MAX_AREA_BUCKET_IDS),
      elementCount: unlocatedIdsSorted.length,
      findingIds: unlocatedFindingIds,
    },
    locatedBy,
  };

  const turnedOff = rulesTurnedOff(model, config, set);
  const turnedOffByRule = new Map(turnedOff.map((t) => [t.rule, t] as const));
  const rules: ConstructabilityRuleRow[] = set.map((r) => {
    const a = availability.get(r.id);
    const offRow = turnedOffByRule.get(r.id);
    const state: ConstructabilityRuleRow["state"] = offRow || !running.has(r.id) ? "turned off" : a && !a.available ? "not run" : "ran";
    const why = state === "not run"
      ? a?.reason ?? undefined
      : state === "turned off" && offRow
        ? `Turned off by ${offRow.setBy} setting${offRow.note ? `: ${offRow.note}` : ""}`
        : undefined;
    return { rule: r.id, category: r.constructability, title: r.title, state, ...(why ? { why } : {}), findings: perRule.get(r.id) ?? 0 };
  });

  const within = askedIds ? (el: Parameters<typeof elementLevel>[1]) => { const id = elementLevel(model.elements, el)?.id; return id !== undefined && askedIds.has(id); } : undefined;
  const notChecked: ConstructabilityNotChecked[] = [];
  for (const r of set) {
    if (!running.has(r.id) || availability.get(r.id)?.available === false) continue;
    const skipped = ruleNotChecked(r, model, within);
    if (skipped) notChecked.push({ rule: skipped.rule, count: skipped.count, message: skipped.message, elementIds: skipped.elementIds });
    const crashed = failed.get(r.id);
    if (crashed) notChecked.push({ rule: r.id, count: crashed.count, message: `${crashed.count} not checked: ${crashed.message}`, elementIds: crashed.elementIds });
  }

  const unreadIds = [...engine.unreadBodies().keys()].filter((id) => {
    const el = model.elements[id];
    return !!el && (!within || within(el));
  }).sort();
  const max = options.maxFindings ?? CONSTRUCTABILITY_DEFAULT_LIST;
  const findings = kept.slice(0, max);
  return {
    ruleset: "constructability",
    total: kept.length,
    shown: findings.length,
    byCategory,
    byLevel,
    areaRisk,
    findings,
    rules,
    turnedOff,
    notChecked,
    ...(unreadIds.length > 0 ? {
      unread: {
        count: unreadIds.length,
        message: `${unreadIds.length} element${unreadIds.length === 1 ? "'s" : "s'"} solid could not be read, so no rule measured ${unreadIds.length === 1 ? "it" : "them"}: a gap, clearance or support finding that needs ${unreadIds.length === 1 ? "it" : "one"} can be missing.`,
        elementIds: unreadIds.slice(0, 20),
      },
    } : {}),
    ...(askedUnique || roomFilter ? { outside } : {}),
  };
}

function levelOrder(levels: readonly { readonly name: string }[], name: string): number {
  if (name === NO_LEVEL) return Number.MAX_SAFE_INTEGER;
  const i = levels.findIndex((l) => l.name === name);
  return i < 0 ? levels.length : i;
}

function asReviewFinding(f: Finding, category: ConstructabilityCategory, level: string): ConstructabilityFinding {
  const point = f.at.hasPoint !== false && (f.at.x_ft !== 0 || f.at.y_ft !== 0 || f.at.z_ft !== 0);
  return {
    id: f.id,
    rule: f.rule,
    category,
    severity: f.severity,
    ...(f.severityFrom ? { severityFrom: f.severityFrom, setBy: f.setBy ?? [] } : {}),
    elementIds: f.elementIds,
    level,
    message: f.message,
    ...(point ? { at: { x_ft: f.at.x_ft, y_ft: f.at.y_ft, z_ft: f.at.z_ft } } : {}),
  };
}
