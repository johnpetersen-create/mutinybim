import {
  CHECK_RULE_STAGES,
  MAX_CHECK_RULE_OVERRIDES,
  isReadonlyArray,
  lintSettingsElementId,
  lintSettingsEntrySchema,
  lintSettingsFloorProblem,
  storedCheckRuleOverrides,
  type BimElement,
  type CheckRuleStage,
  type CheckRuleStageFloors,
  type LintSettingsEntry,
  type LintSettingsLayer,
} from "@permitzip/bim-kernel";
import { basisInputOf, basisWordsOf, rollupBasis, valueBasisProblem, type BasisInput, type BasisRollup, type ValueBasis } from "@permitzip/bim-kernel/basis";
import { lintStageProblem, type LintConfig, type LintStage, type Severity } from "./types";
import { citesCodeClause, effectiveRuleParams, inspectLintRules, mergeRuleOverrides, raiseSeverity, ruleOverrideProblems, severityLowered, type RuleDef, type RuleOverride, type RuleOverrideMap, type RuleParamValue, type RuleSettingSource } from "./rules/registry";

/**
 * Per-rule settings in three layers, lowest first:
 *
 * 1. **Firm**: the model's `lint_settings` record named "Firm".
 * 2. **Project**: the model's `lint_settings` record named "Project".
 * 3. **Session**: `rule_overrides` in the settings the host keeps for a
 *    thread or a person.
 *
 * A higher layer wins rule by rule and part by part (a project that sets a
 * rule's severity keeps the firm's parameters for it). The first two travel
 * with the model, so every check of the same model, on the same branch,
 * starts from the same rules: the engine merges them itself
 * (`LintEngine.check`), never each caller.
 *
 * A stored layer turns a rule off, or back on after a lower layer turned it
 * off. It never adds a rule to a ruleset that doesn't include it: stored
 * `enabled: true` reads as "as the ruleset says". Only a session's own
 * `enabled: true` forces a rule to run.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** The firm's and the project's stored settings, as kept. Empty when the model has none. */
export function storedRuleOverrides(model: { readonly elements: Elements }): { readonly firm: RuleOverrideMap; readonly project: RuleOverrideMap } {
  return { firm: storedCheckRuleOverrides(model.elements, "Firm"), project: storedCheckRuleOverrides(model.elements, "Project") };
}

const isEmpty = (map: RuleOverrideMap | undefined): boolean => map === undefined || Object.keys(map).length === 0;

const hasFirmFloor = (firm: RuleOverride | undefined): boolean =>
  Boolean(
    firm &&
      (firm.requireAvailable === true ||
        (firm.stages !== undefined && CHECK_RULE_STAGES.some((s) => firm.stages?.[s] !== undefined))),
  );

/** Firm then project, with a stored "on" read as "as the ruleset says" and firm floors preserved as a lower bound. */
function storedLayer(firm: RuleOverrideMap, project: RuleOverrideMap): RuleOverrideMap {
  const merged = mergeRuleOverrides(firm, project);
  const out: Record<string, RuleOverride> = {};
  for (const [ruleId, raw] of Object.entries(merged)) {
    const f = firm[ruleId];
    const p = project[ruleId];
    let override = raw;
    // Defense in depth: even if a firm floor was raised after a project record existed, never weaken the firm floor at runtime.
    if (f) {
      let stages = override.stages;
      if (f.stages && p?.stages) {
        const clamped: Partial<Record<CheckRuleStage, Severity>> = { ...override.stages };
        for (const s of CHECK_RULE_STAGES) {
          const floor = f.stages[s];
          const proj = p.stages[s];
          if (floor !== undefined && proj !== undefined) clamped[s] = raiseSeverity(proj, floor);
        }
        stages = clamped;
      }
      const requireAvailable = f.requireAvailable === true ? true : override.requireAvailable;
      const enabled = hasFirmFloor(f) && override.enabled === false ? undefined : override.enabled;
      override = {
        ...override,
        ...(stages ? { stages } : {}),
        ...(requireAvailable !== undefined ? { requireAvailable } : {}),
      };
      if (enabled === undefined) {
        const { enabled: _ignored, ...rest } = override;
        override = rest;
      }
    }
    if (override.enabled === true) {
      const { enabled: _on, ...rest } = override;
      out[ruleId] = rest;
    } else {
      out[ruleId] = override;
    }
  }
  return out;
}

// Keyed by the firm record's rules, then the project's, then the session's settings, then the active stage: an unchanged model and session give the same object back.
const mergedCache = new WeakMap<object, WeakMap<object, WeakMap<object, Map<string, LintConfig>>>>();

/**
 * `config` with the model's stored settings under its own: what a check of
 * this model runs. Returns `config` itself when the model keeps none and no
 * new stage was supplied.
 */
export function effectiveLintConfig(model: { readonly elements: Elements }, config: LintConfig, stage?: LintStage): LintConfig {
  const stageProblem = lintStageProblem(stage);
  if (stageProblem) throw new Error(stageProblem);
  const configStageProblem = lintStageProblem(config.stage);
  if (configStageProblem) throw new Error(configStageProblem);
  const activeStage = stage ?? config.stage;
  const { firm, project } = storedRuleOverrides(model);
  if (isEmpty(firm) && isEmpty(project)) {
    return activeStage === config.stage ? config : { ...config, ...(activeStage !== undefined ? { stage: activeStage } : {}) };
  }
  let byProject = mergedCache.get(firm);
  if (!byProject) mergedCache.set(firm, (byProject = new WeakMap()));
  let byConfig = byProject.get(project);
  if (!byConfig) byProject.set(project, (byConfig = new WeakMap()));
  let byStage = byConfig.get(config);
  if (!byStage) {
    byStage = new Map<string, LintConfig>();
    byConfig.set(config, byStage);
  }
  const stageKey = activeStage ?? "";
  const known = byStage.get(stageKey);
  if (known) return known;
  const merged: LintConfig = {
    ...config,
    ...(activeStage !== undefined ? { stage: activeStage } : {}),
    rule_overrides: mergeRuleOverrides(storedLayer(firm, project), config.rule_overrides),
  };
  byStage.set(stageKey, merged);
  return merged;
}

/** Which layers set something on each rule, lowest first: what a rules list shows beside a rule. */
export function ruleSettingSources(model: { readonly elements: Elements } | null, config: Pick<LintConfig, "rule_overrides" | "disabled_rules">): Readonly<Record<string, readonly RuleSettingSource[]>> {
  const out = Object.create(null) as Record<string, RuleSettingSource[]>;
  const add = (ruleId: string, source: RuleSettingSource) => {
    const list = (out[ruleId] ??= []);
    if (!list.includes(source)) list.push(source);
  };
  if (model) {
    const { firm, project } = storedRuleOverrides(model);
    for (const ruleId of Object.keys(firm)) add(ruleId, "firm");
    for (const ruleId of Object.keys(project)) add(ruleId, "project");
  }
  for (const ruleId of Object.keys(config.rule_overrides ?? {})) add(ruleId, "session");
  for (const ruleId of config.disabled_rules) add(ruleId, "session");
  return out;
}

/** Per-stage severity floors patch for one rule. Set a stage to `null` to clear this layer's floor for that stage. */
export interface RuleSettingStagePatch {
  readonly author?: Severity | null;
  readonly review?: Severity | null;
  readonly issue?: Severity | null;
}

/** What to change on one rule in a stored layer. A part left out keeps what the layer has; `null` removes the layer's value, so the layer below (or the rule's default) applies. */
export interface RuleSettingPatch {
  readonly enabled?: boolean | null;
  readonly severity?: Severity | null;
  /** Per-stage severity floors (`author`, `review`, `issue`); raises severity only, never lowers it. `null` clears all stage floors in this layer. */
  readonly stages?: RuleSettingStagePatch | null;
  /** When true, a check emits an error finding if this rule cannot run (is unavailable). `null` inherits from the layer below. */
  readonly requireAvailable?: boolean | null;
  readonly params?: Readonly<Record<string, RuleParamValue | null>>;
  /** Optional per-parameter `ValueBasis` (`null` clears this layer's basis for that parameter). */
  readonly paramBasis?: Readonly<Record<string, ValueBasis | null>>;
  /**
   * Why the rule departs from how it ships: the approval, variance or standard.
   * Required when a rule whose title cites a code clause is turned off or made
   * less serious. A patch that changes `enabled` or `severity` without a note
   * drops the earlier one, so a reason never outlives the setting it explained.
   */
  readonly note?: string | null;
}

export interface RuleSettingsChange {
  /** "Firm" or "Project": which stored record. */
  readonly layer: LintSettingsLayer;
  /** By rule id; `null` removes everything the layer sets on that rule. */
  readonly rules: Readonly<Record<string, RuleSettingPatch | null>>;
  /** true: these become the layer's only settings. */
  readonly replace?: boolean;
  /** Why; kept on the record. Absent: the record's note stays. */
  readonly note?: string;
}

export type RuleSettingsPlan =
  | {
      readonly ok: true;
      /** The record to save with `save_catalog_entry`; null when the model already has exactly these settings. */
      readonly entry: LintSettingsEntry | null;
      /** Rule ids whose stored setting in this layer changes. */
      readonly changed: readonly string[];
    }
  | { readonly ok: false; readonly problem: string };

const isSettingsMap = (value: unknown): boolean => Object.prototype.toString.call(value) === "[object Object]";
// Both the layer note and the per-rule reason use the catalog's trimmed note limit.
const noteTooLong = (value: string | null | undefined): boolean =>
  typeof value === "string" && !lintSettingsEntrySchema.shape.note.safeParse(value).success;
const SEVERITIES: ReadonlySet<string> = new Set(["error", "warning", "info"]);
const STAGES: ReadonlySet<string> = new Set(CHECK_RULE_STAGES);
const PATCH_KEYS: ReadonlySet<string> = new Set(["enabled", "severity", "stages", "requireAvailable", "params", "paramBasis", "note"]);
const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function patched(prior: RuleOverride | undefined, patch: RuleSettingPatch): RuleOverride | undefined {
  const params: Record<string, RuleParamValue> = { ...(prior?.params ?? {}) };
  const paramBasis: Record<string, ValueBasis> = { ...(prior?.paramBasis ?? {}) };
  for (const [name, value] of Object.entries(patch.params ?? {})) {
    if (value === null) {
      delete params[name];
      if (!patch.paramBasis || !Object.hasOwn(patch.paramBasis, name)) delete paramBasis[name];
    } else {
      const valueChanged = !sameJson(prior?.params?.[name], value);
      params[name] = value;
      // A changed parameter value must not silently keep stale provenance from an earlier value.
      if (valueChanged && (!patch.paramBasis || !Object.hasOwn(patch.paramBasis, name))) {
        delete paramBasis[name];
      }
    }
  }
  for (const [name, basis] of Object.entries(patch.paramBasis ?? {})) {
    if (basis === null) delete paramBasis[name];
    else paramBasis[name] = basis;
  }
  let stages: CheckRuleStageFloors | undefined;
  if (patch.stages === null) {
    stages = undefined;
  } else {
    const nextStages: Partial<Record<CheckRuleStage, Severity>> = { ...(prior?.stages ?? {}) };
    if (patch.stages) {
      for (const name of CHECK_RULE_STAGES) {
        const value = patch.stages[name];
        if (value === null) delete nextStages[name];
        else if (value !== undefined) nextStages[name] = value;
      }
    }
    if (Object.keys(nextStages).length > 0) stages = nextStages;
  }
  const enabled = patch.enabled === null ? undefined : (patch.enabled ?? prior?.enabled);
  const severity = patch.severity === null ? undefined : (patch.severity ?? prior?.severity);
  const requireAvailable = patch.requireAvailable === null ? undefined : (patch.requireAvailable ?? prior?.requireAvailable);
  // A changed departure needs its own reason: the earlier note goes unless this patch gives one.
  const departureChanged = enabled !== prior?.enabled || severity !== prior?.severity;
  const given = typeof patch.note === "string" ? patch.note.trim() : undefined;
  const note = patch.note === null ? undefined : given ? given : departureChanged ? undefined : prior?.note;
  const next: RuleOverride = {
    ...(enabled !== undefined ? { enabled } : {}),
    ...(severity !== undefined ? { severity } : {}),
    ...(stages ? { stages } : {}),
    ...(requireAvailable !== undefined ? { requireAvailable } : {}),
    ...(Object.keys(params).length > 0 ? { params } : {}),
    ...(Object.keys(paramBasis).length > 0 ? { paramBasis } : {}),
  };
  // A note alone sets nothing.
  if (Object.keys(next).length > 0 && note) return { ...next, note };
  return Object.keys(next).length > 0 ? next : undefined;
}

/**
 * The one way a stored layer's settings change, for the rules panel and a
 * script alike: the layer's record as it would be saved, or the reason it
 * can't be, in words. A strict writer: the rule must be one `rules` holds,
 * and each parameter one the rule declares, of its type and within its range.
 */
export function planRuleSettings(model: { readonly elements: Elements }, rules: readonly RuleDef[], change: RuleSettingsChange): RuleSettingsPlan {
  // Scripts can supply untyped input. Reject malformed replacements before starting from an empty layer.
  if (change.replace !== undefined && typeof change.replace !== "boolean") return { ok: false, problem: "replace must be true or false" };
  if (!isSettingsMap(change.rules)) return { ok: false, problem: "rules must be an object keyed by rule id" };
  if (change.note !== undefined && typeof change.note !== "string") return { ok: false, problem: "note must be text" };
  if (noteTooLong(change.note)) return { ok: false, problem: "The settings note can have at most 240 characters" };
  const known = new Map(rules.map((r) => [r.id, r] as const));
  const record = model.elements[lintSettingsElementId(change.layer)];
  // A tolerant read may omit a newer setting. Saving that partial view would erase it.
  if (!change.replace && record?.kind === "service_catalog" && !lintSettingsEntrySchema.safeParse(record.entry).success) {
    return { ok: false, problem: `This version cannot read all of the ${change.layer} settings. Open the model in a version that supports them before editing.` };
  }
  const stored = storedCheckRuleOverrides(model.elements, change.layer);
  const next: Record<string, RuleOverride> = change.replace ? {} : { ...stored };
  for (const [ruleId, patch] of Object.entries(change.rules)) {
    const rule = known.get(ruleId);
    if (!rule) {
      const near = [...known.keys()].filter((id) => id.includes(ruleId) || ruleId.includes(id)).slice(0, 3);
      return { ok: false, problem: `this model runs no rule "${ruleId}"${near.length > 0 ? ` (did you mean ${near.join(", ")}?)` : ""}` };
    }
    if (patch === null) {
      delete next[ruleId];
      continue;
    }
    if (!isSettingsMap(patch)) return { ok: false, problem: `${ruleId} takes { enabled?, severity?, stages?, requireAvailable?, params?, paramBasis?, note? } or null` };
    const unknown = Object.keys(patch).find((key) => !PATCH_KEYS.has(key));
    if (unknown !== undefined) return { ok: false, problem: `${ruleId} has no setting "${unknown}" (use enabled, severity, stages, requireAvailable, params, paramBasis or note)` };
    if (patch.note !== undefined && patch.note !== null && typeof patch.note !== "string") return { ok: false, problem: `${ruleId} note must be text` };
    if (noteTooLong(patch.note)) return { ok: false, problem: `${ruleId} note can have at most 240 characters` };
    if (patch.params !== undefined && !isSettingsMap(patch.params)) return { ok: false, problem: `${ruleId} params must be an object keyed by parameter name` };
    if (patch.paramBasis !== undefined) {
      if (!isSettingsMap(patch.paramBasis)) return { ok: false, problem: `${ruleId} paramBasis must be an object keyed by parameter name` };
      for (const [name, basis] of Object.entries(patch.paramBasis)) {
        if (basis === null) continue;
        const problem = valueBasisProblem(basis);
        if (problem) return { ok: false, problem: `${ruleId} paramBasis.${name}: ${problem}` };
      }
    }
    if (patch.severity !== undefined && patch.severity !== null && !SEVERITIES.has(patch.severity)) return { ok: false, problem: `${ruleId} severity is "error", "warning" or "info"; "${String(patch.severity)}" was given` };
    if (patch.enabled !== undefined && patch.enabled !== null && typeof patch.enabled !== "boolean") return { ok: false, problem: `${ruleId} enabled is true or false` };
    if (patch.requireAvailable !== undefined && patch.requireAvailable !== null && typeof patch.requireAvailable !== "boolean") {
      return { ok: false, problem: `${ruleId} requireAvailable is true, false or null` };
    }
    if (patch.stages !== undefined && patch.stages !== null) {
      if (!isSettingsMap(patch.stages)) return { ok: false, problem: `${ruleId} stages must be an object with author, review or issue keys, or null` };
      for (const [stageKey, stageVal] of Object.entries(patch.stages as Readonly<Record<string, unknown>>)) {
        if (!STAGES.has(stageKey)) {
          return { ok: false, problem: `${ruleId} stages has no stage "${stageKey}" (use "author", "review" or "issue")` };
        }
        if (stageVal !== undefined && stageVal !== null && (typeof stageVal !== "string" || !SEVERITIES.has(stageVal))) {
          return { ok: false, problem: `${ruleId} stages.${stageKey} is "error", "warning", "info" or null; "${String(stageVal)}" was given` };
        }
      }
    }
    // Validate the supplied values, leaving untouched parameters from newer add-ons intact.
    const supplied = patched(undefined, patch);
    const problem = supplied && ruleOverrideProblems(rule, supplied)[0];
    if (problem) return { ok: false, problem };
    const merged = change.replace ? supplied : patched(stored[ruleId], patch);
    if (!merged) {
      delete next[ruleId];
      continue;
    }
    const departs = merged.enabled === false || severityLowered(rule.severity, merged.severity);
    if (departs && !merged.note && citesCodeClause(rule.title)) {
      return {
        ok: false,
        problem: `${ruleId} checks a code clause ("${rule.title}"); turning it off or making it less serious needs a note saying why (the approval, variance or standard that allows it)`,
      };
    }
    next[ruleId] = merged;
  }
  if (Object.keys(next).length > MAX_CHECK_RULE_OVERRIDES) return { ok: false, problem: `at most ${MAX_CHECK_RULE_OVERRIDES} rules can carry settings in one layer` };
  if (change.layer === "Project") {
    const floorProblem = lintSettingsFloorProblem(storedCheckRuleOverrides(model.elements, "Firm"), next);
    if (floorProblem) return { ok: false, problem: floorProblem };
  }
  const changed = [...new Set([...Object.keys(stored), ...Object.keys(next)])].filter((id) => !sameJson(stored[id], next[id])).sort();
  const priorNote = record?.kind === "service_catalog" && "note" in record.entry && typeof record.entry.note === "string" ? record.entry.note : undefined;
  const note = change.note?.trim() || priorNote;
  if (changed.length === 0 && note === priorNote) return { ok: true, entry: null, changed };
  // Stored values are plain JSON: a parameter list is copied so the record never shares a caller's array.
  const rulesOut: LintSettingsEntry["rules"] = {};
  for (const [ruleId, override] of Object.entries(next)) {
    rulesOut[ruleId] = {
      ...(override.enabled !== undefined ? { enabled: override.enabled } : {}),
      ...(override.severity !== undefined ? { severity: override.severity } : {}),
      ...(override.stages && Object.keys(override.stages).length > 0 ? { stages: { ...override.stages } } : {}),
      ...(override.requireAvailable !== undefined ? { requireAvailable: override.requireAvailable } : {}),
      ...(override.params ? { params: Object.fromEntries(Object.entries(override.params).map(([k, v]) => [k, isReadonlyArray(v) ? [...v] : v])) } : {}),
      ...(override.paramBasis
        ? {
            paramBasis: Object.fromEntries(
              Object.entries(override.paramBasis).map(([k, v]) => [
                k,
                {
                  maturity: v.maturity,
                  ...(v.source ? { source: { kind: v.source.kind, ...(v.source.ref !== undefined ? { ref: v.source.ref } : {}) } } : {}),
                  ...(v.confidence !== undefined ? { confidence: v.confidence as "high" | "medium" | "low" } : {}),
                  ...(v.at !== undefined ? { at: v.at } : {}),
                },
              ]),
            ),
          }
        : {}),
      ...(override.note ? { note: override.note } : {}),
    };
  }
  return { ok: true, entry: { type: "lint_settings", name: change.layer, rules: rulesOut, ...(note ? { note } : {}) }, changed };
}

/**
 * Validate a full catalog write with the same rules as the settings planner.
 * A replacement cannot borrow an omitted reason from the previous record.
 * Leave unchanged rows and parameters alone, including ones from newer add-ons.
 * The caller saves the original record, never this validation subset.
 */
export function ruleSettingsEntryProblem(model: { readonly elements: Elements }, rules: readonly RuleDef[], entry: LintSettingsEntry): string | null {
  if (entry.name === "Project") {
    const floorProblem = lintSettingsFloorProblem(storedCheckRuleOverrides(model.elements, "Firm"), entry.rules);
    if (floorProblem) return floorProblem;
  }
  const stored = storedCheckRuleOverrides(model.elements, entry.name);
  const changed = new Map<string, RuleSettingPatch>();
  for (const [id, setting] of Object.entries(entry.rules)) {
    const before = stored[id];
    if (sameJson(before, setting)) continue;
    const params = Object.fromEntries(Object.entries(setting.params ?? {}).filter(([key, value]) => !sameJson(before?.params?.[key], value)));
    const paramBasis = Object.fromEntries(Object.entries(setting.paramBasis ?? {}).filter(([key, value]) => !sameJson(before?.paramBasis?.[key], value)));
    changed.set(id, { ...setting, params, ...(Object.keys(paramBasis).length > 0 ? { paramBasis } : {}) });
  }
  const plan = planRuleSettings(model, rules, { layer: entry.name, replace: true, rules: Object.fromEntries(changed) });
  return plan.ok ? null : plan.problem;
}

/** A rule the model's stored settings turned off, though the ruleset runs it. */
export interface RuleTurnedOff {
  readonly rule: string;
  readonly title: string;
  /** The stored layer whose setting turned it off. */
  readonly setBy: "firm" | "project";
  /** Why, as the setting says. */
  readonly note?: string;
}

/**
 * The rules a check of `model` with `config` skips because the firm's or the
 * project's stored settings turned them off: a departure from the shipped rule
 * set that a check result has to show, never a rule that silently vanished.
 * Rules the session itself skips (`disabled_rules`, its own `rule_overrides`)
 * are the caller's own choice and are not listed.
 */
export function rulesTurnedOff(model: { readonly elements: Elements }, config: LintConfig, rules: readonly RuleDef[]): readonly RuleTurnedOff[] {
  const { firm, project } = storedRuleOverrides(model);
  if (isEmpty(firm) && isEmpty(project)) return [];
  const off = new Set(config.disabled_rules);
  const out: RuleTurnedOff[] = [];
  for (const rule of rules) {
    if (off.has(rule.id) || config.rule_overrides?.[rule.id]?.enabled !== undefined) continue;
    const p = project[rule.id];
    const f = firm[rule.id];
    // A rule with a firm stage floor or requireAvailable cannot be turned off by the project.
    const projectDisabled = p?.enabled === false && !hasFirmFloor(f);
    // The project's "on" undoes the firm's "off"; the project's own "off" wins when no firm floor holds.
    const layer = projectDisabled ? "project" : p?.enabled === undefined && f?.enabled === false ? "firm" : null;
    if (!layer) continue;
    if (!inspectLintRules([rule], { ruleset: config.ruleset, disabled_rules: [] })[0]?.inRuleset) continue;
    const note = (layer === "project" ? p : f)?.note;
    out.push({ rule: rule.id, title: rule.title, setBy: layer, ...(note ? { note } : {}) });
  }
  return out;
}

/** True when `source` sets a severity or active stage floor on `ruleId` (a layer that only sets parameters didn't change a finding's severity). */
export function severitySetBy(
  source: RuleSettingSource,
  ruleId: string,
  model: { readonly elements: Elements },
  config: Pick<LintConfig, "rule_overrides" | "stage">,
  stage: LintStage | undefined = config.stage,
): boolean {
  const override = source === "session" ? config.rule_overrides?.[ruleId] : storedRuleOverrides(model)[source][ruleId];
  if (!override) return false;
  if (override.severity !== undefined) return true;
  return stage !== undefined && override.stages?.[stage] !== undefined;
}

/** One rule parameter override evaluated in a check, with its `ValueBasis` provenance (#2315). */
export interface RuleParamBasisEntry {
  readonly rule: string;
  readonly parameter: string;
  readonly value: RuleParamValue;
  /** The highest layer that supplied this parameter value (or its basis). */
  readonly setBy: RuleSettingSource;
  /** Null when no `ValueBasis` was recorded for this parameter override. */
  readonly basis: ValueBasis | null;
  /** Rung label ("Assumed", "Measured"), unknown rung id as stored, or "not recorded". */
  readonly words: string;
}

/** Parameter provenance rolled up across the rules evaluated in a lint check. */
export interface LintRuleBasisReport {
  readonly parameters: readonly RuleParamBasisEntry[];
  readonly summary: BasisRollup;
}

/**
 * Roll up `ValueBasis` provenance across parameter overrides on `rules`.
 * Returns null when no evaluated rule carries any `paramBasis` so default
 * checks stay unchanged; once any parameter carries a basis, every overridden
 * parameter on the evaluated rules is listed honestly (unstated ones stay
 * `basis: null` / `"not recorded"`).
 */
export function evaluateRuleParamBasis(
  model: { readonly elements: Elements },
  config: LintConfig,
  rules: readonly RuleDef[],
): LintRuleBasisReport | null {
  const { project } = storedRuleOverrides(model);
  const session = config.rule_overrides ?? {};
  const effective = effectiveLintConfig(model, config);
  const overrides = effective.rule_overrides ?? {};
  const entries: RuleParamBasisEntry[] = [];
  const inputs: BasisInput[] = [];
  let hasAnyBasis = false;

  for (const rule of rules) {
    const override = overrides[rule.id];
    if (!override) continue;
    const paramNames = new Set<string>([
      ...Object.keys(override.params ?? {}),
      ...Object.keys(override.paramBasis ?? {}),
    ]);
    if (paramNames.size === 0) continue;
    const resolved = effectiveRuleParams(rule, override.params);
    const p = project[rule.id];
    const s = session[rule.id];
    for (const name of [...paramNames].sort()) {
      if (!Object.hasOwn(resolved, name)) continue;
      const value = resolved[name] as RuleParamValue;
      const basis = override.paramBasis?.[name] ?? null;
      if (basis !== null) hasAnyBasis = true;
      const setBy: RuleSettingSource =
        (s?.params && Object.hasOwn(s.params, name)) || (s?.paramBasis && Object.hasOwn(s.paramBasis, name))
          ? "session"
          : (p?.params && Object.hasOwn(p.params, name)) || (p?.paramBasis && Object.hasOwn(p.paramBasis, name))
            ? "project"
            : "firm";
      const words = basisWordsOf(basis);
      entries.push({ rule: rule.id, parameter: name, value, setBy, basis, words });
      inputs.push(basisInputOf({ elementId: rule.id, key: name, kind: "lint_rule_param" }, basis));
    }
  }

  if (!hasAnyBasis) return null;
  return { parameters: entries, summary: rollupBasis(inputs) };
}
