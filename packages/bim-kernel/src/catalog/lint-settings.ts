import type { BimElement, ElementId } from "../types";
import { asElementId } from "../types";
import {
  CHECK_RULE_STAGES,
  checkRuleOverrideSchema,
  type CheckRuleOverride,
  type CheckRuleSeverity,
  type CheckRuleStage,
  type LintSettingsLayer,
} from "./types";

/**
 * Reading the check rule settings kept in the model (`lint_settings` catalog
 * records). Two records at most, each found by its id, so a check never scans
 * the model for them. Readers are tolerant: a rule's setting this build can't
 * read is skipped and the rest still apply.
 */

/** The firm's record. Frozen with the row's id prefix. */
export const LINT_SETTINGS_FIRM_ID: ElementId = asElementId("etype:lint:FIRM");
/** The project's record. Frozen with the row's id prefix. */
export const LINT_SETTINGS_PROJECT_ID: ElementId = asElementId("etype:lint:PROJECT");

export function lintSettingsElementId(layer: LintSettingsLayer): ElementId {
  return layer === "Firm" ? LINT_SETTINGS_FIRM_ID : LINT_SETTINGS_PROJECT_ID;
}

const CHECK_SEVERITY_LEVEL: Readonly<Record<CheckRuleSeverity, number>> = { info: 0, warning: 1, error: 2 };

type FloorRuleView = Pick<CheckRuleOverride, "enabled" | "severity" | "stages" | "requireAvailable">;

/**
 * Validates that a project layer's rule settings do not weaken any firm floor:
 * - cannot lower a stage severity floor below the firm's floor for that stage,
 * - cannot disable a rule where the firm set stage floors or `requireAvailable: true`, and
 * - cannot set `requireAvailable: false` when the firm set `requireAvailable: true`.
 * Returns a plain-language refusal reason when violated, or null when valid.
 */
export function lintSettingsFloorProblem(
  firmRules: Readonly<Record<string, FloorRuleView>>,
  projectRules: Readonly<Record<string, FloorRuleView>>,
): string | null {
  for (const [ruleId, project] of Object.entries(projectRules)) {
    const firm = firmRules[ruleId];
    if (!firm) continue;
    const firmStages = firm.stages;
    const stagedKeys: CheckRuleStage[] = firmStages
      ? CHECK_RULE_STAGES.filter((s) => firmStages[s] !== undefined)
      : [];
    const firmRequiresAvailable = firm.requireAvailable === true;

    if (project.enabled === false && (stagedKeys.length > 0 || firmRequiresAvailable)) {
      if (stagedKeys.length > 0 && firmRequiresAvailable) {
        const list = stagedKeys.map((s) => `${s}: "${firmStages?.[s]}"`).join(", ");
        return `Project setting for "${ruleId}" cannot disable a rule with firm stage floors (${list}) and requireAvailable: true`;
      }
      if (stagedKeys.length > 0) {
        const list = stagedKeys.map((s) => `${s}: "${firmStages?.[s]}"`).join(", ");
        return `Project setting for "${ruleId}" cannot disable a rule with a firm stage floor (${list})`;
      }
      return `Project setting for "${ruleId}" cannot disable a rule where the firm set requireAvailable: true`;
    }

    if (firmRequiresAvailable && project.requireAvailable === false) {
      return `Project setting for "${ruleId}" cannot set requireAvailable to false below the firm's requireAvailable: true`;
    }

    if (firmStages && project.stages) {
      for (const stage of CHECK_RULE_STAGES) {
        const firmFloor = firmStages[stage];
        const projectFloor = project.stages[stage];
        if (
          firmFloor !== undefined &&
          projectFloor !== undefined &&
          CHECK_SEVERITY_LEVEL[projectFloor] < CHECK_SEVERITY_LEVEL[firmFloor]
        ) {
          return `Project setting for "${ruleId}" cannot lower the "${stage}" stage floor to "${projectFloor}" below the firm's floor of "${firmFloor}"`;
        }
      }
    }
  }
  return null;
}

const EMPTY: Readonly<Record<string, CheckRuleOverride>> = Object.freeze({});
const readCache = new WeakMap<object, Readonly<Record<string, CheckRuleOverride>>>();

/** One layer's stored settings by rule id; empty when the model keeps none. The same record gives the same object, so callers can compare by identity. */
export function storedCheckRuleOverrides(elements: Readonly<Record<string, BimElement>>, layer: LintSettingsLayer): Readonly<Record<string, CheckRuleOverride>> {
  const el = elements[lintSettingsElementId(layer)];
  if (el?.kind !== "service_catalog") return EMPTY;
  const entry: object = el.entry;
  if (!("type" in entry) || entry.type !== "lint_settings" || !("rules" in entry)) return EMPTY;
  const rules = entry.rules;
  if (typeof rules !== "object" || rules === null) return EMPTY;
  const known = readCache.get(rules);
  if (known) return known;
  const out: Record<string, CheckRuleOverride> = {};
  for (const [ruleId, raw] of Object.entries(rules)) {
    const parsed = checkRuleOverrideSchema.safeParse(raw);
    if (parsed.success) out[ruleId] = parsed.data;
  }
  const frozen = Object.freeze(out);
  readCache.set(rules, frozen);
  return frozen;
}

/** True when the model keeps settings in either layer. */
export function hasStoredCheckRuleOverrides(elements: Readonly<Record<string, BimElement>>): boolean {
  return elements[LINT_SETTINGS_FIRM_ID] !== undefined || elements[LINT_SETTINGS_PROJECT_ID] !== undefined;
}
