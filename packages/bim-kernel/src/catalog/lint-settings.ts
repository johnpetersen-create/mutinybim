import type { BimElement, ElementId } from "../types";
import { asElementId } from "../types";
import { checkRuleOverrideSchema, type CheckRuleOverride, type LintSettingsLayer } from "./types";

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
