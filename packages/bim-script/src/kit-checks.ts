import { asStair, checkStairArrival, STAIR_ARRIVAL_RULE, type StairArrivalResult } from "@permitzip/bim-pack-architecture";
import { arrivalReadIssue, previousArrivalReaders } from "./stair-reads";
import { ALL_RULES, findingOnLevel, LintEngine, activeLintRules, effectiveLintConfig, inspectLintRules, linkedIndexesFromSources, planRuleSettings, readLintConfig, ruleSettingSources, rulesFor, rulesTurnedOff, type RuleTurnedOff, type Finding, type LinkedRef, type RuleParamEntry, type RuleSettingPatch, type RuleSettingSource, type Ruleset, type Severity } from "@permitzip/bim-lint";
import {
  DEFAULT_SETTINGS,
  ROUTING_ZONE_KINDS,
  buildHistoryGraph,
  collapseHistoryRows,
  elementValues,
  elementsOfKind,
  evaluateRoutingZones,
  openEndsOf,
  recordsOfKinds,
  rebaseCommands as kernelRebaseCommands,
  resolveThreeWayMerge,
  routingZoneRuleProblems,
  threeWayMerge,
  threeWayMergeSettings,
  type BimElement,
  type BuildHistoryGraphInput,
  type CollapsedHistoryLayout,
  type Command,
  type DetectedRoutingZone,
  type ElementId,
  type HistoryGraph,
  type HistoryGraphEdge,
  type HistoryGraphNode,
  type LinkedSurfaceSource,
  type MergeResolution,
  type ModelSettings,
  type ModelState,
  type OpenEnd,
  type RebaseCommandsResult,
  type RoutingZoneAppliesTo,
  type RoutingZoneCitation,
  type RoutingZoneKind,
  type RoutingZoneLayer,
  type RoutingZoneReport,
  type RoutingZoneRule,
  type RoutingZoneSeverity,
  type RoutingZoneViolation,
  type RoutingZoneViolationCode,
  type SettingsMergeResult,
  type ThreeWayMerge,
} from "@permitzip/bim-kernel";
import { measureIn, type Measure } from "@permitzip/bim-units";
import type { ScriptContext } from "./context";
import { ScriptReadError, sliceHoldsAll, type ModelSlice } from "./slice";
import { ScriptBuildError, onCompleteWorking, onWorking, onWorkingWithTouched, sliceOf } from "./working";
import { orphanRuns, type OrphanRunsOptions, type OrphanRunsReport } from "./kit-reachability";
import { evaluateGroupedLint, type GroupedLintOptions, type GroupedLintReport } from "./grouped-lint";
export type { GroupedLintOptions, GroupedLintReport, LintFindingGroup, LintFindingSample, LintRuleCheck } from "./grouped-lint";

/**
 * `checks`: the coordination check (clashes, clearances, documents) on the
 * model as the script has it so far, the same engine and rules the
 * Coordination panel and bim_lint_check run. Read only: a script decides
 * what to move and sends it with `ctx.edit`. When linked reference models
 * are attached to the run, clashes and clearances against linked obstacles
 * are checked by default (`includeLinked: false` disables them).
 */

export const CLASH_TYPES = ["hard", "self", "soft", "clearance", "dedicated_space", "ceiling", "placement", "connectors", "junctions"] as const;
export type ClashType = (typeof CLASH_TYPES)[number];

/** An absent stair has no marker. */
export type StairArrivalCheck = Omit<StairArrivalResult, "point"> & { readonly point?: StairArrivalResult["point"] };

export const CLASH_DETAIL_LEVELS = ["summary", "compact", "full"] as const;
export type ClashDetailLevel = (typeof CLASH_DETAIL_LEVELS)[number];

export const CLASH_SCOPES = ["touched", "level", "all"] as const;
export type ClashScope = (typeof CLASH_SCOPES)[number];

const RULES_FOR_TYPE: Readonly<Record<ClashType, readonly string[]>> = {
  hard: ["clash-hard"],
  self: ["clash-self"],
  soft: ["clash-soft"],
  clearance: ["clearance-intrusion"],
  dedicated_space: ["dedicated-space-intrusion"],
  ceiling: ["duct-ceiling-clearance"],
  placement: ["outside-building", "floating-equipment", "buried-equipment", "no-host"],
  junctions: ["wall-junction-target", "wall-junction-coverage", "wall-junction-base-target", "wall-junction-clearance", "wall-floor-junction-clearance", "wall-top-slab-clearance", "wall-end-junction"],
  connectors: ["connector-touching-not-joined", "connector-shape-size-mismatch", "connector-end-type-mismatch", "connector-service-mismatch"],
};

const SEVERITY_RANK: Readonly<Record<Severity, number>> = { error: 0, warning: 1, info: 2 };

export interface ClashCheckSpec {
  /** "coordination" (default: hard and soft clashes, clearances), "default", "documents" or "issue". */
  readonly ruleset?: Ruleset;
  /** Filter findings to specific clash categories ("hard", "self", "soft", "clearance", "dedicated_space", "ceiling", "placement", "connectors", "junctions"). */
  readonly types?: readonly ClashType[];
  /** Minimum severity to include ("error", "warning", or "info"). */
  readonly minSeverity?: Severity;
  /** "touched" (edited elements and junctions that depend on them), "level", or "all" (default for checks.clashes). */
  readonly scope?: ClashScope;
  /** One level's findings only (its name). */
  readonly level?: string;
  /**
   * Only findings near these elements: within the scope radius (10 ft by default) of each one,
   * plus findings that depend on them. Scattered ids never widen the check to the span between them.
   */
  readonly ids?: readonly string[];
  /** Include clashes and clearances against linked IFC/reference models attached to the run (default true when linked models are present). */
  readonly includeLinked?: boolean;
  /** Distance threshold for hard clashes and junction findings (default 1/2"). */
  readonly tolerance?: Measure;
  /** Minimum clearance between MEP services (default 1"). */
  readonly softClearance?: Measure;
  /** Minimum clearance to architecture/structure (default 2"). */
  readonly structureClearance?: Measure;
  /** Maximum findings to return (default 20, max 100). */
  readonly maxFindings?: number;
  /** Rules to leave out. */
  readonly skipRules?: readonly string[];
  /**
   * Run these rules and no others (their ids, as `checks.rules` lists them). The check then costs
   * what those rules cost, so a code check on a large model fits inside a script run. With no
   * `ruleset` given, every rule set is searched ("issue"). A misspelt id is refused.
   */
  readonly onlyRules?: readonly string[];
}

export interface ClashReportSpec extends ClashCheckSpec {
  /** Response verbosity: "summary" (counts only), "compact" (rule/severity/elements/level/message), or "full" (adds coordinates & fix hints). Default "compact". */
  readonly detail?: ClashDetailLevel;
}

export interface RawClashReportOptions {
  readonly scope?: ClashScope;
  readonly ruleset?: Ruleset;
  readonly types?: readonly ClashType[];
  readonly minSeverity?: Severity;
  readonly detail?: ClashDetailLevel;
  readonly level?: string;
  readonly ids?: readonly string[];
  readonly includeLinked?: boolean;
  readonly toleranceIn?: number;
  readonly softClearanceIn?: number;
  readonly structureClearanceIn?: number;
  readonly maxFindings?: number;
  readonly skipRules?: readonly string[];
  readonly onlyRules?: readonly string[];
}

/** One check rule as `checks.rules` lists it: what it is, what it ships with, and what is in force on this model. */
export interface CheckRuleInfo {
  /** What `onlyRules` and `skipRules` take, and what a finding's `rule` says. */
  readonly id: string;
  /** Plain words: what it flags, with its code clause when it has one. */
  readonly title: string;
  /** The severity in force: the rule's own, unless the firm or the project set another. */
  readonly severity: Severity;
  /** The severity the rule ships with. */
  readonly defaultSeverity: Severity;
  readonly version: number;
  /** The rule's group ("coordination", "systems", "documents", an add-on's own name, ...). */
  readonly pack: string;
  /** "kernel" for a built-in rule, "addon" for one an add-on contributes. */
  readonly source: "kernel" | "addon";
  /** What it runs on: each element, each pipe or duct system, each document, or an edit. */
  readonly scope: "element" | "system" | "document" | "edit";
  /** The rule sets that run it, as shipped. */
  readonly rulesets: readonly Ruleset[];
  /** Whether the rule set asked about (`ruleset`, default "default") includes it. */
  readonly inRuleset: boolean;
  /** Whether it runs in that rule set on this model, after the stored settings. */
  readonly enabled: boolean;
  /** The stored layers that set something on it, lowest first; empty when it runs as shipped. */
  readonly setBy: readonly RuleSettingSource[];
  /** Each declared parameter: type, default, unit, range, description, and the value in force. */
  readonly parameters: readonly RuleParamEntry[];
}

export interface CheckRulesSpec {
  /** Only rules whose id or title contains every word given ("vent", "trap arm", "IPC 912"). */
  readonly search?: string;
  /** Only rules this rule set runs; `enabled` is worked out for it. Absent: every rule, with `enabled` for "default". */
  readonly ruleset?: Ruleset;
  /** Only rules of this pack ("coordination", "systems", an add-on's namespace). */
  readonly pack?: string;
  /** Only these rule ids. */
  readonly ids?: readonly string[];
  /** Only rules the model's stored settings change. */
  readonly changedOnly?: boolean;
}

export interface CompactClashFinding {
  readonly rule: string;
  readonly severity: Severity;
  readonly elements: readonly string[];
  readonly linked?: readonly LinkedRef[];
  readonly level: string;
  readonly message: string;
  /** What the rule reviewed when that is not a model element (a library code, a saved table, a pricing baseline); part of the finding's id. */
  readonly subject?: string;
  /** The severity the rule itself gave it, when a firm, project or session setting changed it. */
  readonly severityFrom?: Severity;
  /** Who changed that severity, lowest layer first. */
  readonly setBy?: readonly ("firm" | "project" | "session")[];
}

export interface ClashReport {
  readonly warning?: string;
  readonly scope: ClashScope;
  readonly detail: ClashDetailLevel;
  readonly total: number;
  readonly shown: number;
  readonly include_linked?: boolean;
  readonly linked_models?: number;
  readonly by_severity: { readonly error: number; readonly warning: number; readonly info: number };
  readonly by_rule: Readonly<Record<string, number>>;
  /** Rules this check skipped because the firm's or the project's stored settings turned them off, with who and why. Absent: none. */
  readonly turned_off?: readonly RuleTurnedOff[];
  readonly findings?: readonly (CompactClashFinding | Finding)[];
}

const IN_PER_MM = 1 / 25.4;

function inches(m: Measure, what: string): number {
  if (m.kind !== "length") throw new Error(`${what} is a length; the value given is a ${m.kind}.`);
  return measureIn(m, "mm") * IN_PER_MM;
}

const ALL_RULESETS: readonly Ruleset[] = ["default", "coordination", "documents", "issue"];

/** The rule sets that run each rule. */
function rulesetsByRule(): ReadonlyMap<string, readonly Ruleset[]> {
  const out = new Map<string, Ruleset[]>();
  for (const ruleset of ALL_RULESETS) {
    for (const rule of rulesFor(activeLintRules(), readLintConfig({ ruleset }))) {
      const list = out.get(rule.id);
      if (list) list.push(ruleset);
      else out.set(rule.id, [ruleset]);
    }
  }
  return out;
}

/**
 * The check rules, with what each flags and what is in force on `model`: the
 * firm's and the project's stored settings applied over what ships. One list
 * for every use: reading rule ids to name in `onlyRules`, and reading or
 * changing a rule's severity and parameters.
 */
export function listCheckRules(model: Pick<ModelState, "elements">, spec: CheckRulesSpec = {}): readonly CheckRuleInfo[] {
  const words = (spec.search ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 0);
  const sets = rulesetsByRule();
  const session = readLintConfig({ ruleset: spec.ruleset ?? "default" });
  const builtin = new Set(ALL_RULES.map((r) => r.id));
  const sources = ruleSettingSources(model, session);
  const only = spec.ids && spec.ids.length > 0 ? new Set(spec.ids) : null;
  const out: CheckRuleInfo[] = [];
  for (const e of inspectLintRules(activeLintRules(), effectiveLintConfig(model, session), builtin, sources)) {
    const rulesets = sets.get(e.id) ?? [];
    if (spec.ruleset && !rulesets.includes(spec.ruleset)) continue;
    if (only && !only.has(e.id)) continue;
    if (spec.pack && e.pack !== spec.pack) continue;
    if (spec.changedOnly && (e.setBy?.length ?? 0) === 0) continue;
    const text = `${e.id} ${e.title}`.toLowerCase();
    if (!words.every((w) => text.includes(w))) continue;
    out.push({
      id: e.id,
      title: e.title,
      severity: e.severity,
      defaultSeverity: e.defaultSeverity,
      version: e.version,
      pack: e.pack,
      source: e.source,
      scope: e.scope,
      rulesets,
      inRuleset: e.inRuleset,
      enabled: e.enabled,
      setBy: e.setBy ?? [],
      parameters: e.parameters,
    });
  }
  return out;
}

/** `onlyRules` as the check takes it: every name a rule this rule set runs, or a refusal that says which name is wrong and what is close. */
function namedRules(model: ModelState, only: readonly string[] | undefined, ruleset: Ruleset, disabled: readonly string[]): readonly string[] | null {
  if (only === undefined) return null;
  if (only.length === 0) throw new ScriptBuildError("onlyRules is empty: name at least one rule (checks.rules(ctx) lists them), or leave onlyRules out to run the whole rule set.");
  const all = activeLintRules();
  const known = new Set(all.map((r) => r.id));
  const unknown = only.filter((id) => !known.has(id));
  if (unknown.length > 0) {
    const first = unknown[0] as string;
    const stem = first.toLowerCase().split(/[-_.\s]+/).filter((w) => w.length > 2);
    const near = all.filter((r) => stem.some((w) => r.id.toLowerCase().includes(w))).map((r) => r.id).slice(0, 6);
    throw new ScriptBuildError(`No check rule is named "${first}".${near.length > 0 ? ` Close: ${near.join(", ")}.` : ""} checks.rules(ctx, { search }) lists the rule ids.`);
  }
  const config = effectiveLintConfig(model, readLintConfig({ ruleset, disabled_rules: [...disabled] }));
  for (const id of only) {
    if (disabled.includes(id)) throw new ScriptBuildError(`"${id}" is in both onlyRules and skipRules.`);
    if (config.rule_overrides?.[id]?.enabled === false) {
      throw new ScriptBuildError(`"${id}" is disabled in the saved rule settings. Check its source with checks.rules(ctx) before requesting it.`);
    }
  }
  const running = new Set(rulesFor(all, config).map((r) => r.id));
  const off = only.filter((id) => !running.has(id));
  if (off.length > 0) {
    throw new ScriptBuildError(`The "${ruleset}" rule set doesn't run "${off[0]}". Leave ruleset out (onlyRules then searches every rule set) or use ruleset: "issue".`);
  }
  return [...new Set(only)];
}

/**
 * The rules a check with these options would run but skips because the firm's
 * or the project's stored settings turned them off. A check result lists them,
 * so a rule a setting removed never just disappears from the results.
 */
export function clashRulesTurnedOff(model: ModelState, options: RawClashReportOptions = {}): readonly RuleTurnedOff[] {
  const ruleset: Ruleset = options.ruleset ?? (options.onlyRules ? "issue" : "coordination");
  const config = readLintConfig({ ruleset, ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}) });
  const types = allowedRules(options.types);
  const only = options.onlyRules ? new Set(options.onlyRules) : null;
  return rulesTurnedOff(model, config, activeLintRules().filter((r) => (!types || types.has(r.id)) && (!only || only.has(r.id))));
}

function allowedRules(types: readonly ClashType[] | undefined): ReadonlySet<string> | null {
  if (!types || types.length === 0) return null;
  const out = new Set<string>();
  for (const t of types) {
    const list = RULES_FOR_TYPE[t];
    if (list) for (const r of list) out.add(r);
  }
  for (const rule of activeLintRules()) {
    if (rule.coordinationGroup && types.includes(rule.coordinationGroup)) out.add(rule.id);
  }
  return out;
}

/** Named inputs for a scoped host to look up under the model's installed add-ons. */
export function junctionInputRules() {
  return activeLintRules().flatMap(rule =>
    rule.coordinationGroup === "junctions" && rule.kinds && rule.dependencyIds
      ? [{ kinds: rule.kinds, dependencyIds: rule.dependencyIds, requiresArrivalSlab: rule.id === STAIR_ARRIVAL_RULE }]
      : []);
}

/** Runs `@permitzip/bim-lint` on `model` with configurable clash types, severity, scope, tolerances and cap. */
export function evaluateClashes(
  model: ModelState,
  options: RawClashReportOptions = {},
  touchedIds: readonly string[] = [],
  input?: ModelSlice | ModelState,
  linkedSources?: readonly LinkedSurfaceSource[],
): readonly Finding[] {
  const scope: ClashScope = options.scope ?? "all";
  const ids =
    options.ids && options.ids.length > 0
      ? options.ids
      : scope === "touched"
        ? touchedIds
        : undefined;
  // Named rules are looked for in every rule set unless the script names one.
  const ruleset: Ruleset = options.ruleset ?? (options.onlyRules ? "issue" : "coordination");
  const only = namedRules(model, options.onlyRules, ruleset, options.skipRules ?? []);
  if (scope === "touched" && (!ids || ids.length === 0)) return [];

  const slice = input && "format" in input ? input : undefined;
  const resolvedLinked = linkedSources ?? slice?.linkedSources ?? [];
  const effectiveIncludeLinked = options.includeLinked !== false && resolvedLinked.length > 0;
  const linkedIndexes = effectiveIncludeLinked ? linkedIndexesFromSources(resolvedLinked) : [];

  const config = readLintConfig({
    ruleset,
    include_linked: effectiveIncludeLinked,
    ...(options.toleranceIn !== undefined ? { tolerance_in: options.toleranceIn } : {}),
    ...(options.softClearanceIn !== undefined ? { soft_clearance_in: options.softClearanceIn } : {}),
    ...(options.structureClearanceIn !== undefined ? { structure_clearance_in: options.structureClearanceIn } : {}),
    ...(options.skipRules ? { disabled_rules: [...options.skipRules] } : {}),
  });
  const rules = allowedRules(options.types);
  const idSet = ids?.length ? new Set(ids) : null;
  const touched = scope === "touched" ? idSet : null;
  const affected = new Map<string, Set<string>>();
  const partial = slice && !slice.complete && !slice.reads.all
    ? { holdsAll: (kind: string) => sliceHoldsAll(slice, kind) } : null;
  if (partial || touched) {
    for (const rule of rulesFor(activeLintRules(), effectiveLintConfig(model, config))) {
      if ((rules && !rules.has(rule.id)) || (only && !only.includes(rule.id))) continue;
      if (partial && only) {
        const issue = rule.partialModelReadIssue?.(model, partial);
        if (issue) throw new ScriptReadError(issue);
      }
      if (!rule.coordinationGroup || !rule.kinds) continue;
      let subjects = recordsOfKinds(model.elements, rule.kinds);
      if (touched && rule.dependencyIds) {
        // The engine rechecks all readers of a changed kind. Keep only the ones
        // using this particular record, including when validating partial reads.
        const inputs = rule.dependencyIds;
        subjects = subjects.filter(el => touched.has(el.id) || inputs(model, el).some(id => touched.has(id)));
        affected.set(rule.id, new Set(subjects.map(el => el.id)));
      }
      if (!partial) continue;
      if (rule.partialReadIssue) {
        for (const subject of subjects) {
          const issue = rule.partialReadIssue(model, subject, partial);
          if (issue) throw new ScriptReadError(issue);
        }
        continue;
      }
      const missing = rule.reads?.filter(kind => !partial.holdsAll(kind));
      if (missing?.length && subjects.length) {
        throw new ScriptReadError(`To run ${rule.id}, include ${missing.join(", ")} in reads.kinds or set reads.all to true.`);
      }
    }
  }
  const engine = new LintEngine();
  if (effectiveIncludeLinked && linkedIndexes.length > 0) {
    engine.build(model, linkedIndexes);
  } else {
    engine.build(model);
  }
  const raw = engine.check({
    config,
    ...(slice ? { readIssue: (el: BimElement) => arrivalReadIssue(slice, model, el) } : {}),
    ...(ids && ids.length > 0 ? { ids } : {}),
    ...(only ? { onlyRules: only } : {}),
  });

  const minRank = options.minSeverity ? SEVERITY_RANK[options.minSeverity] : 2;
  const previous = touched && input && (!rules || rules.has(STAIR_ARRIVAL_RULE))
    ? previousArrivalReaders(model, input.elements, touched) : undefined;
  let wantedLevel: string | null = null;
  if (options.level) {
    const q = options.level.trim().toLowerCase();
    const matched = elementValues(model.elements).find(
      (el) => el.kind === "level" && (el.id.toLowerCase() === q || el.name.toLowerCase() === q),
    );
    wantedLevel = matched?.kind === "level" ? matched.name.toLowerCase() : q;
  }
  return raw.filter((f) => {
    if (rules && !rules.has(f.rule)) return false;
    if (SEVERITY_RANK[f.severity] > minRank) return false;
    if (wantedLevel !== null && !findingOnLevel(f, model, wantedLevel)) return false;
    if (touched && !f.elementIds.some(id => touched.has(id) || affected.get(f.rule)?.has(id))) {
      return f.rule === STAIR_ARRIVAL_RULE && !!previous && f.elementIds.some(id => previous.has(id));
    }
    // A changed slab reruns readers beyond the local search box. An explicit
    // filter on an unrelated slab should not return these distant arrivals.
    if (!touched && idSet && f.rule === STAIR_ARRIVAL_RULE
        && !f.elementIds.some(id => idSet.has(id)) && !f.dependencyIds?.some(id => idSet.has(id))) return false;
    return true;
  });
}

/** A finding as the compact report lists it. */
export function compactClashFinding(f: Finding): CompactClashFinding {
  return {
    rule: f.rule,
    severity: f.severity,
    elements: f.elementIds,
    ...(f.linked && f.linked.length > 0 ? { linked: f.linked } : {}),
    level: f.at.level,
    message: f.message,
    ...(f.subject ? { subject: f.subject } : {}),
    ...(f.severityFrom ? { severityFrom: f.severityFrom, setBy: f.setBy ?? [] } : {}),
  };
}

const PARTIAL_CLASH_WARNING = "Clashes with omitted elements can be missed. To check the whole model, use reads: { all: true } without a level or zone filter.";
const warnedContexts = new WeakSet<ScriptContext>();
// A later check can cover other rules or a setting changed earlier in this script.
const offReported = new WeakMap<ScriptContext, Set<string>>();

/** Formats clash findings into a summary, compact, or full report for scripts and `bim_run_script`. */
export function evaluateClashReport(
  model: ModelState,
  options: RawClashReportOptions = {},
  touchedIds: readonly string[] = [],
  input?: ModelSlice | ModelState,
  linkedSources?: readonly LinkedSurfaceSource[],
): ClashReport {
  const scope: ClashScope = options.scope ?? "all";
  const detail: ClashDetailLevel = options.detail ?? "compact";
  const maxFindings = Math.max(1, Math.min(100, Math.round(options.maxFindings ?? 20)));
  const slice = input && "format" in input ? input : undefined;
  const resolvedLinked = linkedSources ?? slice?.linkedSources ?? [];
  const effectiveIncludeLinked = options.includeLinked !== false && resolvedLinked.length > 0;
  const linkedModels = effectiveIncludeLinked ? resolvedLinked.length : 0;
  const all = evaluateClashes(model, options, touchedIds, input, linkedSources);
  const bySeverity = { error: 0, warning: 0, info: 0 };
  const byRule: Record<string, number> = {};
  for (const f of all) {
    bySeverity[f.severity] += 1;
    byRule[f.rule] = (byRule[f.rule] ?? 0) + 1;
  }
  // The host checks its own model, independently of the script's reads. A
  // level filter (optionally narrowed to a zone) still limits an "all" report.
  const warning = slice && !slice.complete
    ? PARTIAL_CLASH_WARNING
    : scope === "all" && options.level
      ? "This report is limited to a level or zone. Remove the level and zone filters to check the whole model."
      : undefined;
  const turnedOff = clashRulesTurnedOff(model, options);
  const report = {
    ...(turnedOff.length > 0 ? { turned_off: turnedOff } : {}),
    scope, detail, total: all.length,
    include_linked: effectiveIncludeLinked, linked_models: linkedModels,
    by_severity: bySeverity, by_rule: byRule,
    ...(warning ? { warning } : {}),
  };
  if (detail === "summary") return { ...report, shown: 0 };
  const sliced = all.slice(0, maxFindings);
  const findings = detail === "full" ? sliced : sliced.map(compactClashFinding);
  return { ...report, shown: findings.length, findings };
}

function toRawOptions(spec: ClashCheckSpec & { readonly detail?: ClashDetailLevel }): RawClashReportOptions {
  return {
    ...(spec.scope ? { scope: spec.scope } : {}),
    ...(spec.ruleset ? { ruleset: spec.ruleset } : {}),
    ...(spec.types ? { types: spec.types } : {}),
    ...(spec.minSeverity ? { minSeverity: spec.minSeverity } : {}),
    ...(spec.detail ? { detail: spec.detail } : {}),
    ...(spec.level ? { level: spec.level } : {}),
    ...(spec.ids ? { ids: spec.ids } : {}),
    ...(spec.includeLinked !== undefined ? { includeLinked: spec.includeLinked } : {}),
    ...(spec.tolerance ? { toleranceIn: inches(spec.tolerance, "Tolerance") } : {}),
    ...(spec.softClearance ? { softClearanceIn: inches(spec.softClearance, "Soft clearance") } : {}),
    ...(spec.structureClearance ? { structureClearanceIn: inches(spec.structureClearance, "Structure clearance") } : {}),
    ...(spec.maxFindings !== undefined ? { maxFindings: spec.maxFindings } : {}),
    ...(spec.skipRules ? { skipRules: spec.skipRules } : {}),
    ...(spec.onlyRules ? { onlyRules: spec.onlyRules } : {}),
  };
}

export type ElementSnapshotMap = Readonly<Record<string, BimElement | null | undefined>>;

export interface MergeBranchesSpec {
  /** Common ancestor element map (or ModelState). */
  readonly base: ModelState | ElementSnapshotMap;
  /** Target side ("ours") element map; defaults to the live working model. */
  readonly ours?: ModelState | ElementSnapshotMap;
  /** Incoming branch ("theirs") element map (or ModelState). */
  readonly theirs: ModelState | ElementSnapshotMap;
  /** Optional explicit element IDs changed on `theirs` (inferred automatically when omitted). */
  readonly changedOnTheirs?: readonly string[];
  /** Optional explicit element IDs changed on `ours` (inferred automatically when omitted). */
  readonly changedOnOurs?: readonly string[];
  /** Optional per-element or per-field conflict resolutions supplied by the agent or reviewer. */
  readonly resolutions?: readonly MergeResolution[];
  /** Optional base `ModelSettings` for key-level three-way settings merge. */
  readonly baseSettings?: ModelSettings;
  /** Optional target (`ours`) `ModelSettings`; defaults to `ours.settings` or the live working model's `settings` when settings merge is requested. */
  readonly oursSettings?: ModelSettings;
  /** Optional incoming (`theirs`) `ModelSettings` for key-level three-way settings merge. */
  readonly theirsSettings?: ModelSettings;
}

export interface MergeBranchesReport extends ThreeWayMerge {
  readonly clean: boolean;
  /** Present when `baseSettings`, `oursSettings`, or `theirsSettings` is supplied. */
  readonly settings?: SettingsMergeResult;
}

export interface RebaseCommandsSpec {
  /** Base model snapshot the commands were originally authored against. */
  readonly base: ModelState;
  /** Optional explicit target head model snapshot; defaults to the live working model (requires a complete read). */
  readonly head?: ModelState;
  /** Ordered commands to replay onto the target head. */
  readonly commands: readonly Command[];
  /** Optional governing determination IDs explicitly acknowledged during rebase. */
  readonly overrideDeterminationIds?: readonly string[];
}

function assertNotPartialSlice(src: unknown, label: string, helper: string): void {
  if (
    src &&
    typeof src === "object" &&
    "reads" in src &&
    "elements" in src &&
    (src as { complete?: unknown }).complete !== true
  ) {
    throw new ScriptReadError(`${helper} cannot use an incomplete model slice for ${label}. Set reads: { all: true } or pass a complete snapshot.`);
  }
}

function asElementMap(src: ModelState | ElementSnapshotMap, label: string, helper: string): ElementSnapshotMap {
  assertNotPartialSlice(src, label, helper);
  return "elements" in src && typeof (src as ModelState).revision === "number"
    ? (src as ModelState).elements
    : (src as ElementSnapshotMap);
}

function settingsOfSnapshot(src: ModelState | ElementSnapshotMap | undefined): ModelSettings | undefined {
  return src && "settings" in src && typeof (src as ModelState).revision === "number"
    ? (src as ModelState).settings
    : undefined;
}

function mergeDocuments(target: ModelState | ElementSnapshotMap): BimElement[] {
  if ("elements" in target && typeof target.revision === "number") {
    return elementsOfKind((target as ModelState).elements, "view", "viewport", "drawing_item");
  }
  // A caller-supplied element map can contain null tombstones, which are
  // invalid in an indexed ModelState. Only inspect the supplied snapshot.
  const map = target as ElementSnapshotMap;
  const docs: BimElement[] = [];
  for (const id of Object.keys(map)) {
    const el = map[id];
    if (el?.kind === "view" || el?.kind === "viewport" || el?.kind === "drawing_item") docs.push(el);
  }
  return docs;
}

function inferChangedIds(base: ElementSnapshotMap, side: ElementSnapshotMap): ElementId[] {
  const keys = new Set<string>([...Object.keys(base), ...Object.keys(side)]);
  const changed: ElementId[] = [];
  for (const id of keys) {
    const a = base[id] ?? null;
    const b = side[id] ?? null;
    if (a === b) continue;
    if (JSON.stringify(a) !== JSON.stringify(b)) changed.push(id as ElementId);
  }
  return changed;
}

export interface OpenEndsSpec {
  /** "touched" (only elements this script created or edited), "level", or "all" (default). */
  readonly scope?: ClashScope;
  /** One level's open ends only (its id or name). */
  readonly level?: string;
  /** Restrict to specific element IDs. */
  readonly ids?: readonly string[];
  /** Restrict to connector/run domains (`"duct"`, `"pipe"`, `"electrical"`). */
  readonly domains?: readonly ("duct" | "pipe" | "electrical")[];
  /** Include ports marked `open_as_designed` / `capped` / `future` or hooded intakes (default false). */
  readonly includeIntentional?: boolean;
}

export interface OpenEndsReport {
  readonly scope: ClashScope;
  readonly total: number;
  readonly runEnds: readonly OpenEnd[];
  readonly partConnectors: readonly OpenEnd[];
  readonly intentionalCount: number;
  readonly byDomain: Readonly<Record<string, number>>;
  readonly summary: string;
}

export function evaluateOpenEnds(model: ModelState, spec: OpenEndsSpec = {}, touchedIds: readonly string[] = []): OpenEndsReport {
  const scope: ClashScope = spec.scope ?? "all";
  const ids =
    spec.ids && spec.ids.length > 0
      ? spec.ids
      : scope === "touched"
        ? touchedIds
        : undefined;
  if (scope === "touched" && (!ids || ids.length === 0)) {
    return { scope, total: 0, runEnds: [], partConnectors: [], intentionalCount: 0, byDomain: {}, summary: "No open run ends or unconnected part connectors" };
  }
  let wantedLevelId: string | null = null;
  if (spec.level) {
    const q = spec.level.trim().toLowerCase();
    const matched = elementValues(model.elements).find(
      (el) => el.kind === "level" && (el.id.toLowerCase() === q || el.name.toLowerCase() === q),
    );
    wantedLevelId = matched?.kind === "level" ? matched.id : spec.level;
  }
  const all = openEndsOf(model.elements, {
    ...(ids && ids.length > 0 ? { ids: ids as readonly ElementId[] } : {}),
    ...(spec.domains && spec.domains.length > 0 ? { domains: spec.domains } : {}),
    includeIntentional: true,
  }).filter((e) => wantedLevelId === null || e.levelId === wantedLevelId);
  const intentionalCount = all.filter((e) => e.disposition !== null).length;
  const visible = spec.includeIntentional ? all : all.filter((e) => e.disposition === null);
  const runEnds = visible.filter((e) => e.kind === "run_end");
  const partConnectors = visible.filter((e) => e.kind === "part_connector");
  const byDomain: Record<string, number> = {};
  for (const e of visible) byDomain[e.domain] = (byDomain[e.domain] ?? 0) + 1;
  const summary =
    visible.length === 0
      ? `No open run ends or unconnected part connectors${intentionalCount > 0 ? ` (${intentionalCount} intentionally open)` : ""}`
      : `${visible.length} open end${visible.length === 1 ? "" : "s"} (${runEnds.length} run end${runEnds.length === 1 ? "" : "s"}, ${partConnectors.length} part connector${partConnectors.length === 1 ? "" : "s"})${intentionalCount > 0 && !spec.includeIntentional ? `, ${intentionalCount} intentionally open` : ""}`;
  return { scope, total: visible.length, runEnds, partConnectors, intentionalCount, byDomain, summary };
}

export {
  ROUTING_ZONE_KINDS,
  type DetectedRoutingZone,
  type RoutingZoneAppliesTo,
  type RoutingZoneCitation,
  type RoutingZoneKind,
  type RoutingZoneLayer,
  type RoutingZoneReport,
  type RoutingZoneRule,
  type RoutingZoneSeverity,
  type RoutingZoneViolation,
  type RoutingZoneViolationCode,
};

export interface RoutingZonesSpec {
  /** Optional ad-hoc rules evaluated alongside (and overriding by id) active project, firm, and add-on rules. */
  readonly rules?: readonly RoutingZoneRule[];
  /** Optional firm-layer rules to include in layered resolution. */
  readonly firmRules?: readonly RoutingZoneRule[];
  /** Restrict evaluation to specific run domains (e.g. `["pipe"]`, `["duct", "conduit"]`). */
  readonly domains?: readonly string[];
  /** Restrict evaluation to specific rule IDs. */
  readonly onlyRuleIds?: readonly string[];
  /** Optional uniform 2D spatial grid cell size in mm (default 2000). */
  readonly cellSizeMm?: number;
}

export interface SetRoutingZoneRulesResult {
  readonly ruleCount: number;
  readonly ruleIds: readonly string[];
}

/** Which stored layer `checks.configureRules` writes: the project's own (default) or the firm's standard kept in this model. */
export const RULE_SETTING_LAYERS = ["project", "firm"] as const;
export type RuleSettingLayer = (typeof RULE_SETTING_LAYERS)[number];

/** What to set on one rule. A part left out keeps what the layer already has; `null` removes this layer's value, so the layer below (or the rule's default) applies. */
export type RuleSettingSpec = RuleSettingPatch;

export interface ConfigureRulesSpec {
  /** "project" (default) or "firm". The project's settings win over the firm's. */
  readonly layer?: RuleSettingLayer;
  /** Settings by rule id; `null` removes everything this layer sets on that rule. */
  readonly rules: Readonly<Record<string, RuleSettingSpec | null>>;
  /** true: these become the layer's only settings (rules not named lose theirs). */
  readonly replace?: boolean;
  /** Why: the standard, the reviewer, the date. Kept on the record. */
  readonly note?: string;
}

export interface ConfigureRulesResult {
  readonly layer: RuleSettingLayer;
  /** Rule ids whose stored setting in this layer changed; empty when the model already had these settings (no edit is staged). */
  readonly changed: readonly string[];
  /** The rules named, as they apply after this change. */
  readonly rules: readonly CheckRuleInfo[];
}

const LAYER_NAME: Readonly<Record<RuleSettingLayer, "Project" | "Firm">> = { project: "Project", firm: "Firm" };

export const checks = {
  /**
   * Stage a change to the check rule settings kept in the model: turn a rule
   * off or on, set its severity, set its parameters, for the project (default)
   * or the firm. One edit, saved only when the person approves the preview
   * like any other; it is one undo, and a branch keeps its own until it merges.
   * Refuses a rule this model doesn't run and a parameter the rule doesn't
   * declare, in words.
   */
  configureRules(ctx: ScriptContext, spec: ConfigureRulesSpec): ConfigureRulesResult {
    if (!spec || typeof spec !== "object" || typeof spec.rules !== "object" || spec.rules === null) {
      throw new ScriptBuildError('checks.configureRules needs the rules to set, e.g. { rules: { "clash-soft": { severity: "error" } } }. List them with checks.rules(ctx).');
    }
    const layer: RuleSettingLayer = spec.layer ?? "project";
    if (!RULE_SETTING_LAYERS.includes(layer)) throw new ScriptBuildError(`checks.configureRules: layer is "project" or "firm"; "${String(spec.layer)}" was given.`);
    const plan = onWorking(ctx, "checks.configureRules", (model) => planRuleSettings(model, activeLintRules(), {
      layer: LAYER_NAME[layer],
      rules: spec.rules,
      ...(spec.replace !== undefined ? { replace: spec.replace } : {}),
      ...(spec.note !== undefined ? { note: spec.note } : {}),
    }));
    if (!plan.ok) throw new ScriptBuildError(`checks.configureRules: ${plan.problem}. checks.rules(ctx) lists every rule and its parameters.`);
    if (plan.entry) ctx.edit({ type: "save_catalog_entry", entry: plan.entry });
    const named = Object.keys(spec.rules);
    const rules = named.length === 0 ? [] : onWorking(ctx, "checks.configureRules", (model) => listCheckRules(model, { ids: named }));
    return { layer, changed: plan.changed, rules };
  },
  /**
   * Segments and fittings that reach no equipment: by default no part joined
   * to a run of `system`, directly (`run_segment.links`) or through a fitting
   * port (`run_fitting.ports[].link`). Check this before deleting "orphan"
   * runs. Reads: `part`, `run_segment`, `run_fitting` (and `mep_system` to name
   * a system).
   */
  orphanRuns(ctx: ScriptContext, options: OrphanRunsOptions = {}): OrphanRunsReport {
    return onWorking(ctx, "checks.orphanRuns", (model) => orphanRuns(model, options));
  },
  /** Check one upper stair connection, including unbound and unmeasurable cases that a finding count cannot distinguish. */
  stairArrival(ctx: ScriptContext, stairId: string, spec: { readonly tolerance?: Measure } = {}): StairArrivalCheck {
    return onWorking(ctx, "checks.stairArrival", model => {
      const el = model.elements[stairId];
      const stair = el && asStair(el);
      const toleranceMm = readLintConfig(spec.tolerance ? { tolerance_in: inches(spec.tolerance, "Tolerance") } : {}).tolerance_in * 25.4;
      if (!el || !stair) return { status: "unknown", stairId, toleranceMm, reason: "Read a native stair by id or include architecture.stair in reads.kinds." };
      return checkStairArrival(model.elements, stair, toleranceMm, arrivalReadIssue(sliceOf(ctx), model, el));
    });
  },
  /**
   * The check rules this model runs: each rule's id, what it flags (with its code clause), pack, version
   * and the rule sets that run it; its shipped severity and the one in force; whether it runs here; the
   * stored layers that changed it (firm, project); and each declared parameter with its default and the
   * value in force. Read the ids here, then run a named few with `checks.clashes(ctx, { onlyRules })`,
   * or change a rule for the project with `checks.configureRules`. Read only.
   */
  rules(ctx: ScriptContext, spec: CheckRulesSpec = {}): readonly CheckRuleInfo[] {
    return onWorking(ctx, "checks.rules", (model) => listCheckRules(model, spec));
  },
  /** Every matching finding (worst first): rule, elements, location and fix hint. Supports filtering by `types`, `minSeverity`, `scope`, tolerances, `maxFindings`, and `onlyRules` (run the named rules and no others). */
  clashes(ctx: ScriptContext, spec: ClashCheckSpec = {}): readonly Finding[] {
    const raw = toRawOptions(spec);
    return onWorkingWithTouched(ctx, "checks.clashes", (model, touchedIds) => {
      const slice = sliceOf(ctx);
      const all = evaluateClashes(model, raw, touchedIds, slice);
      if (slice && !slice.complete && !warnedContexts.has(ctx)) {
        ctx.report("Clash check scope", PARTIAL_CLASH_WARNING);
        warnedContexts.add(ctx);
      }
      const turnedOff = clashRulesTurnedOff(model, raw);
      if (turnedOff.length > 0) {
        const seen = offReported.get(ctx) ?? new Set<string>();
        const added = turnedOff.filter((entry) => !seen.has(JSON.stringify(entry)));
        if (added.length > 0) {
          ctx.report("Rules the stored settings turned off", added);
          for (const entry of added) seen.add(JSON.stringify(entry));
          offReported.set(ctx, seen);
        }
      }
      return spec.maxFindings !== undefined ? all.slice(0, Math.max(1, Math.min(100, Math.round(spec.maxFindings)))) : all;
    });
  },
  /** Configurable clash & clearance report (`detail: "summary" | "compact" | "full"`) with counts by severity and rule. */
  clashReport(ctx: ScriptContext, spec: ClashReportSpec = {}): ClashReport {
    const raw = toRawOptions(spec);
    return onWorkingWithTouched(ctx, "checks.clashReport", (model, touchedIds) => evaluateClashReport(model, raw, touchedIds, sliceOf(ctx)));
  },
  /** Unified inventory of open duct/pipe run ends and unconnected placed-part connectors (duct, pipe, electrical), respecting intentional dispositions (`connectorDispositions`, `openAsDesigned`, weather hoods). */
  openEnds(ctx: ScriptContext, spec: OpenEndsSpec = {}): OpenEndsReport {
    return onWorkingWithTouched(ctx, "checks.openEnds", (model, touchedIds) => evaluateOpenEnds(model, spec, touchedIds));
  },
  /**
   * Evaluate configurable spatial containment & routing-zone policy rules (layered
   * `addon -> firm -> project` plus any ad-hoc `rules` passed here) across matching
   * run segments using an O(N) 2D spatial grid over walls, ceilings, slabs and spaces.
   */
  routingZones(ctx: ScriptContext, options: RoutingZonesSpec = {}): RoutingZoneReport {
    return onWorking(ctx, "checks.routingZones", (model) =>
      evaluateRoutingZones(model, {
        ...(options.rules ? { rules: options.rules } : {}),
        ...(options.firmRules ? { firmRules: options.firmRules } : {}),
        ...(options.domains ? { domains: options.domains } : {}),
        ...(options.onlyRuleIds ? { onlyRuleIds: options.onlyRuleIds } : {}),
        ...(options.cellSizeMm !== undefined ? { cellSizeMm: options.cellSizeMm } : {}),
      }),
    );
  },
  /**
   * Declaratively configure project-level spatial containment & routing-zone policy
   * rules in one edit (`set_routing_zone_rules`), persisted on `organizationOf(model)`
   * so rules round-trip across undo/redo/sync and automatically feed `FINDING_SOURCE_POINT`.
   */
  setRoutingZoneRules(ctx: ScriptContext, rules: readonly RoutingZoneRule[]): SetRoutingZoneRulesResult {
    const problems = routingZoneRuleProblems(rules);
    if (problems.length > 0) {
      throw new ScriptBuildError(`checks.setRoutingZoneRules: ${problems[0]}`);
    }
    ctx.edit({
      type: "set_routing_zone_rules",
      rules: [...rules],
    });
    return {
      ruleCount: rules.length,
      ruleIds: rules.map((r) => r.id),
    };
  },
  /** Field-level 3-way branch merge & conflict inspection/resolution: auto-merges disjoint field edits (and optional `ModelSettings` via `threeWayMergeSettings`) and returns structured per-field conflicts (`base / ours / theirs`) for agents or reviewers to resolve. */
  mergeBranches(ctx: ScriptContext, spec: MergeBranchesSpec): MergeBranchesReport {
    const runMerge = (model: ModelState): MergeBranchesReport => {
      const baseMap = asElementMap(spec.base, "base", "checks.mergeBranches");
      const oursMap = spec.ours !== undefined ? asElementMap(spec.ours, "ours", "checks.mergeBranches") : model.elements;
      const theirsMap = asElementMap(spec.theirs, "theirs", "checks.mergeBranches");
      const at = (m: ElementSnapshotMap) => (id: ElementId): BimElement | null => m[id] ?? null;
      const onTheirs = (spec.changedOnTheirs ?? inferChangedIds(baseMap, theirsMap)) as ElementId[];
      const onOurs = (spec.changedOnOurs ?? inferChangedIds(baseMap, oursMap)) as ElementId[];
      const docs = onTheirs.some((id) => {
        const el = theirsMap[id];
        return el?.kind === "view" || el?.kind === "viewport" || el?.kind === "drawing_item";
      }) ? mergeDocuments(spec.ours ?? model) : undefined;
      const merged =
        spec.resolutions && spec.resolutions.length > 0
          ? resolveThreeWayMerge(at(baseMap), at(oursMap), at(theirsMap), onTheirs, onOurs, spec.resolutions, undefined, docs)
          : threeWayMerge(at(baseMap), at(oursMap), at(theirsMap), onTheirs, onOurs, undefined, docs);
      const mergeSettings =
        spec.baseSettings !== undefined || spec.oursSettings !== undefined || spec.theirsSettings !== undefined;
      const settings: SettingsMergeResult | undefined = mergeSettings
        ? threeWayMergeSettings(
            spec.baseSettings ?? settingsOfSnapshot(spec.base) ?? DEFAULT_SETTINGS,
            spec.oursSettings ?? (spec.ours !== undefined ? settingsOfSnapshot(spec.ours) : model.settings) ?? DEFAULT_SETTINGS,
            spec.theirsSettings ?? settingsOfSnapshot(spec.theirs) ?? DEFAULT_SETTINGS,
            spec.resolutions ?? [],
          )
        : undefined;
      const conflicts = settings?.conflict ? [...merged.conflicts, settings.conflict] : merged.conflicts;
      return {
        ...merged,
        conflicts,
        ...(settings ? { settings } : {}),
        clean: conflicts.length === 0,
      };
    };
    // A partial read can omit an existing record; that is not a deletion.
    return spec.ours === undefined
      ? onCompleteWorking(
          ctx,
          "checks.mergeBranches",
          runMerge,
          "checks.mergeBranches needs a complete working model when ours is omitted. Set reads: { all: true } or supply the full ours snapshot.",
        )
      : onWorkingWithTouched(ctx, "checks.mergeBranches", runMerge);
  },
  /** Rebase a command batch authored against an earlier `base` model onto the live working head (or an explicit `head` snapshot); preserves `originalDiff` even on conflict and surfaces structured `conflicts` + `blockingDeterminationIds`. */
  rebaseCommands(ctx: ScriptContext, spec: RebaseCommandsSpec): RebaseCommandsResult {
    assertNotPartialSlice(spec.base, "base", "checks.rebaseCommands");
    if (spec.head !== undefined) assertNotPartialSlice(spec.head, "head", "checks.rebaseCommands");
    const runRebase = (model: ModelState): RebaseCommandsResult =>
      kernelRebaseCommands(spec.base, spec.head ?? model, spec.commands, {
        ...(spec.overrideDeterminationIds ? { overrideDeterminationIds: spec.overrideDeterminationIds } : {}),
      });
    // A partial read can hide existing records or active governing determinations on head.
    return spec.head === undefined
      ? onCompleteWorking(
          ctx,
          "checks.rebaseCommands",
          runRebase,
          "checks.rebaseCommands needs a complete working model when head is omitted. Set reads: { all: true } or supply the full head snapshot.",
        )
      : onWorkingWithTouched(ctx, "checks.rebaseCommands", runRebase);
  },
  /** Build a deterministic Git-style branch, commit & version DAG (`lanes`, `nodes`, `edges` incl. fork & merge curves, ahead/behind counts) from Main + branch history. */
  historyGraph(_ctx: ScriptContext, spec: BuildHistoryGraphInput): HistoryGraph {
    return buildHistoryGraph(spec);
  },
  /** Bounded findings grouped by rule and level, with actual rule coverage on the native model the script read. */
  groupedClashReport(ctx: ScriptContext, spec: GroupedLintOptions = {}): GroupedLintReport {
    return onWorking(ctx, "checks.groupedClashReport", (model) => evaluateGroupedLint(model, spec, sliceOf(ctx)?.complete === true));
  },
  /** Collapse consecutive repetitive micro-commits on the same lane & actor into expandable groups while preserving tips, tags, fork points, and merge endpoints. */
  collapseHistoryRows(
    _ctx: ScriptContext,
    spec: {
      readonly nodes: readonly HistoryGraphNode[];
      readonly edges: readonly HistoryGraphEdge[];
      readonly minRunLength?: number;
      readonly expandedGroupIds?: readonly string[];
    },
  ): { readonly rows: CollapsedHistoryLayout["rows"]; readonly rowIndexByNodeId: Readonly<Record<string, number>> } {
    const out = collapseHistoryRows(spec.nodes, spec.edges, {
      ...(spec.minRunLength !== undefined ? { minRunLength: spec.minRunLength } : {}),
      ...(spec.expandedGroupIds ? { expandedGroupIds: new Set(spec.expandedGroupIds) } : {}),
    });
    return { rows: out.rows, rowIndexByNodeId: Object.fromEntries(out.rowIndexByNodeId.entries()) };
  },
};
