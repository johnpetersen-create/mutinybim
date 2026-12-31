import { elementLevel, elementsOfKind, importedBodiesEpoch, registerRevisionCarry, type ModelState } from "@permitzip/bim-kernel";
import { activePackSet, withDefaultModelStatePacks, type PackSet } from "@permitzip/bim-kernel/packs";
import { findingOnLevel, LintEngine, RULE_UNAVAILABLE_SUBJECT } from "./engine";
import { activeLintRules } from "./rules";
import { isNotChecked } from "./rules/not-checked";
import { ruleNotChecked, rulesFor, type RuleDef } from "./rules/registry";
import { effectiveLintConfig, rulesTurnedOff, type RuleTurnedOff } from "./settings";
import { CONSTRUCTABILITY_CATEGORIES, lintStageProblem, readLintConfig, type ConstructabilityCategory, type Finding, type LinkedModelIndex, type LintStage, type Severity } from "./types";

/**
 * The constructability review: the `constructability` rule set (the rules
 * that name a category, `RuleDef.constructability`) run over the whole model,
 * each finding counted once under its rule's category and its level. Read
 * only. Beside the counts it says what it could not judge, so a zero is never
 * read as a pass: rules the model has nothing for, rules a stored setting
 * turned off, elements a rule skipped, checks that failed and solids that
 * could not be read.
 */

/** The level row a finding with no level is counted in. */
export const NO_LEVEL = "(no level)";
/** Findings listed by default; `total` and the counts always cover every one. */
export const CONSTRUCTABILITY_DEFAULT_LIST = 200;
/** The most findings one review lists. */
export const CONSTRUCTABILITY_MAX_LIST = 1000;

export interface ConstructabilityOptions {
  /** Only these levels (names or ids). Findings elsewhere are counted in `outside`. Absent: every level. Empty is refused. */
  readonly levels?: readonly string[];
  /** Only these categories. Absent: all. Empty is refused. */
  readonly categories?: readonly ConstructabilityCategory[];
  /** Leave out findings below this severity (default "info": keep all). */
  readonly minSeverity?: Severity;
  /** How many findings to list, 0 to 1000 (default 200). The counts cover every finding. */
  readonly maxFindings?: number;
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
  /** By category order, then worst first, then level and id. */
  readonly findings: readonly ConstructabilityFinding[];
  readonly rules: readonly ConstructabilityRuleRow[];
  readonly turnedOff: readonly RuleTurnedOff[];
  readonly notChecked: readonly ConstructabilityNotChecked[];
  /** Solids that could not be read. No rule measured them, so a finding that needs one can be missing. Absent: none. */
  readonly unread?: { readonly count: number; readonly message: string; readonly elementIds: readonly string[] };
  /** With `levels`: findings on other levels, or on none. Absent without `levels`. */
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
  const { levels, categories, maxFindings, minSeverity } = options;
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
  if (categories !== undefined) {
    if (!Array.isArray(categories)) return `categories is a list of ${CONSTRUCTABILITY_CATEGORIES.map((c) => `"${c}"`).join(", ")}.`;
    if (categories.length === 0) return "categories is empty: name at least one category, or leave categories out for all.";
    for (const bad of categories) if (typeof bad !== "string" || !CATEGORY_RANK.has(bad)) return `"${String(bad)}" is not a category. Use ${CONSTRUCTABILITY_CATEGORIES.map((c) => `"${c}"`).join(", ")}.`;
  }
  if (minSeverity !== undefined && (typeof minSeverity !== "string" || !Object.prototype.hasOwnProperty.call(SEVERITY_RANK, minSeverity))) return `minSeverity is "error", "warning" or "info"; "${String(minSeverity)}" was given.`;
  if (maxFindings !== undefined && (typeof maxFindings !== "number" || !Number.isInteger(maxFindings) || maxFindings < 0 || maxFindings > CONSTRUCTABILITY_MAX_LIST)) {
    return `maxFindings is a whole number from 0 to ${CONSTRUCTABILITY_MAX_LIST}.`;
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
  const key = options.linked && options.linked.length > 0 ? null : JSON.stringify([options.levels ?? null, options.categories ?? null, options.minSeverity ?? null, options.maxFindings ?? null, options.stage ?? null]);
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

  // Levels asked, by id and name; a finding is on one when its level or a level it reads matches.
  const allLevels = elementsOfKind(model.elements, "level").slice().sort((a, b) => a.elevationMm - b.elevationMm || a.name.localeCompare(b.name));
  const asked = options.levels?.map((given) => levelMatch(allLevels, given)).filter((l): l is NonNullable<typeof l> => l !== undefined);
  const askedUnique = asked ? allLevels.filter((l) => asked.some((a) => a.id === l.id)) : undefined;
  const wantCategory = options.categories ? new Set<string>(options.categories) : null;
  const minRank = SEVERITY_RANK[options.minSeverity ?? "info"];

  const kept: ConstructabilityFinding[] = [];
  const failed = new Map<string, { count: number; message: string; elementIds: string[] }>();
  let outside = 0;
  for (const f of raw) {
    // Only the set's rules count (a session can't add others here, but a finding never goes uncounted for want of a category).
    const category = categoryOf.get(f.rule);
    if (category === undefined) continue;
    const isRequiredUnavailable = f.subject === RULE_UNAVAILABLE_SUBJECT;
    const levelName = isRequiredUnavailable
      ? NO_LEVEL
      : askedUnique
        ? askedUnique.find((l) => findingOnLevel(f, model, l.id) || findingOnLevel(f, model, l.name))?.name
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
    kept.push(asReviewFinding(f, category, levelName));
  }
  kept.sort((a, b) => (CATEGORY_RANK.get(a.category) ?? 99) - (CATEGORY_RANK.get(b.category) ?? 99)
    || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || levelOrder(allLevels, a.level) - levelOrder(allLevels, b.level)
    || a.level.localeCompare(b.level) || a.id.localeCompare(b.id));

  const byCategory = zeroCounts();
  const levelRows = new Map<string, Record<ConstructabilityCategory, number>>();
  for (const l of askedUnique ?? []) levelRows.set(l.name, zeroCounts());
  const perRule = new Map<string, number>();
  for (const f of kept) {
    byCategory[f.category] += 1;
    const row = levelRows.get(f.level) ?? zeroCounts();
    row[f.category] += 1;
    levelRows.set(f.level, row);
    perRule.set(f.rule, (perRule.get(f.rule) ?? 0) + 1);
  }
  const byLevel = [...levelRows.entries()]
    .sort(([a], [b]) => levelOrder(allLevels, a) - levelOrder(allLevels, b) || a.localeCompare(b))
    .map(([level, counts]) => ({ level, total: Object.values(counts).reduce((s, n) => s + n, 0), byCategory: counts }));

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

  const askedIds = askedUnique ? new Set<string>(askedUnique.map((l) => l.id)) : null;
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
    ...(askedUnique ? { outside } : {}),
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
