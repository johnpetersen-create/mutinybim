// SPDX-License-Identifier: Apache-2.0
import { recordsOfKinds, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { resolveRuleConfig, type RuleContext, type RuleDef } from "@permitzip/bim-lint";
import { BUILDING_CODE_CHECKS, type BuildingCodeCheck, type CodeCheckItem, type CodeParams, type CodeStatus, type Once } from "./building-code";
import { lintScene, modelScene } from "./building-code-geometry";

/** Both lint claims share one measurement per check and subject, even when the info rule runs first. */
function measurements(ctx: RuleContext, check: BuildingCodeCheck, el: BimElement, params: CodeParams) {
  return ctx.once(`architecture.code.items:${check.id}:${el.id}`, () => {
    const scene = ctx.once("architecture.code.scene", () => lintScene(ctx.model, ctx.obstaclesNear));
    return check.evaluate(scene, el, params, ctx.once);
  });
}

const measured = BUILDING_CODE_CHECKS.map((check): RuleDef => ({
  id: check.id,
  title: check.title,
  version: 1,
  pack: "architecture",
  severity: check.severity,
  scope: "element",
  kinds: check.kinds as RuleDef["kinds"],
  // A level that moves changes every rise, drop and clear height.
  reads: ["level"],
  params: check.params,
  limits: `Parameters default to ${check.section}; a project sets its own with checks.configureRules.`,
  run(ctx, el) {
    for (const item of measurements(ctx, check, el, ctx.params)) {
      if (item.status !== "fail") continue;
      ctx.emit({
        rule: check.id,
        severity: check.severity,
        elementIds: item.elementIds,
        subject: item.subject,
        message: item.message,
        at: item.at,
        fix: { tool: "bim_run_script", hint: `Change the model to meet ${item.section}, or record a variance with checks.configureRules.` },
      });
    }
  },
}));

// Accepting missing evidence must never suppress a later measured violation.
// Several checks can lack evidence on the very same slab, so keep the check
// id in the subject. The originating check owns all limits and its off switch.
export const BUILDING_CODE_UNVERIFIED_RULE = "architecture.building_code_unverified";
const unverified: RuleDef = {
  id: BUILDING_CODE_UNVERIFIED_RULE,
  title: "Missing model evidence for stair, guard or parking garage checks",
  version: 1,
  pack: "architecture",
  severity: "info",
  scope: "element",
  kinds: [...new Set(measured.flatMap((rule) => rule.kinds ?? []))],
  reads: ["level"],
  limits: "Uses the enabled building-code checks and their configured limits. checks.buildingCode lists missing evidence alongside passes and failures.",
  run(ctx, el) {
    const enabled = ctx.once("architecture.code.enabled", () => measured.flatMap((rule, index) => {
      const { enabled, params } = resolveRuleConfig(rule, ctx.config);
      return enabled ? [{ check: BUILDING_CODE_CHECKS[index]!, params }] : [];
    }));
    for (const { check, params } of enabled) {
      if (!check.kinds.includes(el.kind)) continue;
      for (const item of measurements(ctx, check, el, params)) {
        if (item.status !== "unverified") continue;
        ctx.emit({
          rule: BUILDING_CODE_UNVERIFIED_RULE,
          severity: "info",
          elementIds: item.elementIds,
          subject: `${check.id} ${item.subject} unverified`,
          message: item.message,
          at: item.at,
          fix: { tool: "bim_run_script", hint: "Model what the check needs (guard, wall, railing or floor), then check again." },
        });
      }
    }
  },
};

export const BUILDING_CODE_RULES: readonly RuleDef[] = [...measured, unverified];

export interface BuildingCodeReviewOptions {
  /** The parameters in force for a rule id (declared defaults with stored settings over them). */
  readonly params: (ruleId: string) => CodeParams;
  /** Only these rules. Absent: every building-code rule. */
  readonly rules?: readonly string[];
  /** Only these stairs and slabs. Absent: every one. */
  readonly ids?: readonly string[];
}

/** Every item, passes included, for each stair and slab the checks read. One scan of the model, shared by every check. */
export function reviewBuildingCode(model: ModelState, options: BuildingCodeReviewOptions): readonly CodeCheckItem[] {
  const scene = modelScene(model);
  const memo = new Map<string, unknown>();
  const once: Once = <T>(key: string, compute: () => T): T => {
    if (memo.has(key)) return memo.get(key) as T;
    const value = compute();
    memo.set(key, value);
    return value;
  };
  const only = options.rules ? new Set(options.rules) : null;
  const ids = options.ids ? new Set(options.ids) : null;
  const subjectKinds = [...new Set(BUILDING_CODE_CHECKS.filter((c) => !only || only.has(c.id)).flatMap((c) => c.kinds))];
  const subjects = recordsOfKinds(model.elements, subjectKinds)
    .filter((el): el is BimElement => !ids || ids.has(el.id))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const out: CodeCheckItem[] = [];
  const seen = new Set<string>();
  for (const check of BUILDING_CODE_CHECKS) {
    if (only && !only.has(check.id)) continue;
    const params = options.params(check.id);
    for (const el of subjects) {
      if (!check.kinds.includes(String(el.kind))) continue;
      for (const item of check.evaluate(scene, el, params, once)) {
        const key = `${item.rule}|${item.subject}|${[...item.elementIds].sort().join(",")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    }
  }
  return out;
}

export type { CodeCheckItem, CodeStatus };
