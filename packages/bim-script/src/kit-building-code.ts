// SPDX-License-Identifier: Apache-2.0
import { BUILDING_CODE_CHECKS, CODE_EDITION, reviewBuildingCode, type CodeCheckItem, type CodeStatus } from "@permitzip/bim-pack-architecture";
import type { LinkedSurfaceSource, ModelState } from "@permitzip/bim-kernel";
import { linkedIndexesFromSources, type RuleParamValue } from "@permitzip/bim-lint";
import type { CheckRuleInfo } from "./kit-checks";
import { ScriptBuildError } from "./working";

/** The building-code rule ids `checks.buildingCode` runs, in report order. */
export const BUILDING_CODE_RULE_IDS: readonly string[] = BUILDING_CODE_CHECKS.map((c) => c.id);

export interface BuildingCodeSpec {
  /** Only these rules (ids from `checks.rules(ctx, { search: "IBC" })`). Absent: every building-code rule. */
  readonly rules?: readonly string[];
  /** Only these stairs and slabs (a linked stair by its GlobalId). Absent: every one in the model and its linked models. */
  readonly ids?: readonly string[];
  /** Only items with these results. Absent: all of them, passes included. */
  readonly status?: readonly CodeStatus[];
  /** Most items to return (default 200, at most 1000). The summary always counts all of them. */
  readonly maxItems?: number;
}

export interface BuildingCodeRuleState {
  readonly id: string;
  readonly section: string;
  /** False when the firm's or the project's stored settings turned it off; it is then not run. */
  readonly enabled: boolean;
  readonly severity: "error" | "warning" | "info";
  /** Each limit in force, with its unit, and whether a setting replaced the code's default. */
  readonly parameters: readonly { readonly name: string; readonly value: RuleParamValue; readonly default: RuleParamValue; readonly unit?: string; readonly overridden: boolean }[];
}

export interface BuildingCodeReport {
  readonly code: typeof CODE_EDITION;
  readonly summary: Readonly<Record<CodeStatus, number>>;
  readonly by_rule: Readonly<Record<string, Readonly<Record<CodeStatus, number>>>>;
  readonly rules: readonly BuildingCodeRuleState[];
  readonly shown: number;
  readonly items: readonly CodeCheckItem[];
  readonly note: string;
}

const NOTE = "Geometry checks against the limits in force. Not a code review: check limits and methods against the adopted code. Only what is modelled is measured.";

/**
 * Run the building-code checks on a whole model with the parameters its
 * stored settings put in force. `rulesInForce` lists the rules as
 * `checks.rules` does (`listCheckRules`), so both agree on every limit.
 */
export function evaluateBuildingCode(model: ModelState, spec: BuildingCodeSpec, rulesInForce: (ids: readonly string[]) => readonly CheckRuleInfo[], linked: readonly LinkedSurfaceSource[] = []): BuildingCodeReport {
  const unknown = (spec.rules ?? []).filter((id) => !BUILDING_CODE_RULE_IDS.includes(id));
  if (unknown.length > 0) {
    throw new ScriptBuildError(`checks.buildingCode: no building-code rule is named "${unknown[0]}". The rules are ${BUILDING_CODE_RULE_IDS.join(", ")}.`);
  }
  const wanted = spec.rules && spec.rules.length > 0 ? spec.rules : BUILDING_CODE_RULE_IDS;
  const infos = rulesInForce(wanted);
  const rules: BuildingCodeRuleState[] = BUILDING_CODE_CHECKS.filter((c) => wanted.includes(c.id)).map((c) => {
    const info = infos.find((r) => r.id === c.id);
    return {
      id: c.id,
      section: c.section,
      enabled: info?.enabled ?? true,
      severity: info?.severity ?? c.severity,
      parameters: (info?.parameters ?? []).map((p) => ({ name: p.name, value: p.value, default: p.default, ...(p.unit ? { unit: p.unit } : {}), overridden: p.overridden })),
    };
  });
  const params = new Map(rules.map((r) => [r.id, Object.fromEntries(r.parameters.map((p) => [p.name, p.value]))]));
  const all = reviewBuildingCode(model, {
    params: (id) => params.get(id) ?? {},
    rules: rules.filter((r) => r.enabled).map((r) => r.id),
    linked: linkedIndexesFromSources(linked),
    ...(spec.ids ? { ids: spec.ids } : {}),
  });
  const zero = (): Record<CodeStatus, number> => ({ fail: 0, pass: 0, unverified: 0 });
  const summary = zero();
  const byRule: Record<string, Record<CodeStatus, number>> = {};
  for (const item of all) {
    summary[item.status] += 1;
    (byRule[item.rule] ??= zero())[item.status] += 1;
  }
  const order: Readonly<Record<CodeStatus, number>> = { fail: 0, unverified: 1, pass: 2 };
  const { status } = spec;
  const kept = (status ? all.filter((i) => status.includes(i.status)) : all).slice().sort((a, b) => order[a.status] - order[b.status]);
  const max = Math.max(1, Math.min(1000, Math.round(spec.maxItems ?? 200)));
  const items = kept.slice(0, max);
  return { code: CODE_EDITION, summary, by_rule: byRule, rules, shown: items.length, items, note: NOTE };
}
