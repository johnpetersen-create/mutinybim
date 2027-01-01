// SPDX-License-Identifier: Apache-2.0
import { recordsOfKinds, type BimElement, type ModelState } from "@permitzip/bim-kernel";
import { clip, emitNotChecked, resolveRuleConfig, type LinkedModelIndex, type RuleContext, type RuleDef } from "@permitzip/bim-lint";
import { BUILDING_CODE_CHECKS, CODE_EDITION, NO_SECTION, STAIR_BLOCKED_RULE, STAIR_LANDING_RULE, type BuildingCodeCheck, type CodeCheckItem, type CodeParams, type CodeStatus, type Once } from "./building-code";
import { lintScene, modelScene, type CodeScene } from "./building-code-geometry";
import { STAIR_KIND } from "./kinds";
import { MAX_NAMED_STAIRS, uncheckedLinkedStairs } from "./linked-stairs";

type Measured = { readonly items: readonly CodeCheckItem[] } | { readonly failed: unknown };

/** A body that can't be read may be the guard, floor or ceiling the check looks for, so the subject isn't measured without it. */
function measure(check: BuildingCodeCheck, scene: CodeScene, el: BimElement, params: CodeParams, once: Once): Measured {
  try {
    return { items: check.evaluate(scene, el, params, once) };
  } catch (err) {
    // not skipped: a lint run reports it under the check, and a review lists it as unverified
    console.error("[architecture] a building-code check failed", { check: check.id, elementId: el.id, err });
    return { failed: err };
  }
}

/** Both lint claims share one measurement per check and subject, even when the info rule runs first. */
function measurements(ctx: RuleContext, check: BuildingCodeCheck, el: BimElement, params: CodeParams): Measured {
  return ctx.once(`architecture.code.items:${check.id}:${el.id}`, () => {
    const scene = ctx.once("architecture.code.scene", () => lintScene(ctx.model, ctx.obstaclesNear, ctx.unreadBodies));
    return measure(check, scene, el, params, ctx.once);
  });
}

const reasonOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function notMeasured(el: BimElement, rule: string, section: string, words: string, err: unknown): CodeCheckItem {
  return { rule, section, status: "unverified", elementIds: [el.id], subject: "check failed", at: { level: "", x_ft: 0, y_ft: 0, z_ft: 0 }, message: clip(`${words}: ${reasonOf(err)}`) };
}

const measuredRule = (check: BuildingCodeCheck): RuleDef => ({
  id: check.id,
  title: check.title,
  version: 2,
  pack: "architecture",
  severity: check.severity,
  scope: "element",
  kinds: check.kinds as RuleDef["kinds"],
  // A level that moves changes every rise, drop and clear height.
  reads: ["level"],
  params: check.params,
  limits: check.section === NO_SECTION
    ? "Geometry only: it reads no code section. Walls and columns in linked models are not read."
    : `Parameters default to ${check.section}; a project sets its own with checks.configureRules.`,
  run(ctx, el) {
    const read = measurements(ctx, check, el, ctx.params);
    if ("failed" in read) return emitNotChecked(ctx, check.id, el.id, `${clip(ctx.name(el.id), 60)} not checked for ${check.section === NO_SECTION ? "walls and columns in the way" : check.section}`, read.failed);
    for (const item of read.items) {
      if (item.status !== "fail") continue;
      ctx.emit({
        rule: check.id,
        severity: check.severity,
        elementIds: item.elementIds,
        subject: item.subject,
        message: item.message,
        at: item.at,
        fix: { tool: "bim_run_script", hint: item.section === NO_SECTION
          ? "Move the wall, column or stair, or cut an opening where the stair passes through."
          : `Change the model to meet ${item.section}, or record a variance with checks.configureRules.` },
      });
    }
  },
});
const measured = BUILDING_CODE_CHECKS.map((check) => ({ check, rule: measuredRule(check) }));

// Accepting missing evidence must never suppress a later measured violation.
// Several checks can lack evidence on the very same slab, so keep the check
// id in the subject. The originating check owns all limits and its off switch.
export const BUILDING_CODE_UNVERIFIED_RULE = "architecture.building_code_unverified";
const enabledChecks = (ctx: RuleContext) => ctx.once("architecture.code.enabled", () => measured.flatMap(({ check, rule }) => {
  const { enabled, params } = resolveRuleConfig(rule, ctx.config);
  return enabled ? [{ check, params }] : [];
}));
const unverified: RuleDef = {
  id: BUILDING_CODE_UNVERIFIED_RULE,
  title: "Missing model evidence for stair, guard or parking garage checks, or linked stairs they can't check",
  version: 2,
  pack: "architecture",
  severity: "info",
  scope: "element",
  kinds: [...new Set(measured.flatMap(({ rule }) => rule.kinds ?? []))],
  reads: ["level"],
  limits: "Uses the enabled building-code checks and their configured limits. checks.buildingCode lists missing evidence alongside passes and failures.",
  // A linked stair is no element of ours to run on.
  runOnModel(ctx) {
    if (!enabledChecks(ctx).some(({ check }) => check.kinds.includes(STAIR_KIND))) return;
    for (const found of uncheckedLinkedStairs(ctx.model, ctx.linked)) ctx.emit({ rule: BUILDING_CODE_UNVERIFIED_RULE, severity: "info", elementIds: [], ...found });
  },
  run(ctx, el) {
    for (const { check, params } of enabledChecks(ctx)) {
      if (!check.kinds.includes(el.kind)) continue;
      const read = measurements(ctx, check, el, params);
      // Reported here too: a run of this rule alone has no other word of it.
      if ("failed" in read) {
        emitNotChecked(ctx, BUILDING_CODE_UNVERIFIED_RULE, el.id, `${clip(ctx.name(el.id), 60)}'s missing evidence not listed`, read.failed);
        continue;
      }
      for (const item of read.items) {
        if (item.status !== "unverified") continue;
        ctx.emit({
          rule: BUILDING_CODE_UNVERIFIED_RULE,
          severity: "info",
          elementIds: item.elementIds,
          subject: `${check.id} ${item.subject} unverified`,
          message: item.message,
          at: item.at,
          fix: {
            tool: "bim_run_script",
            hint: check.id === STAIR_LANDING_RULE
              ? "Confirm the stair levels and measured tread and landing depths, then check again."
              : check.id === STAIR_BLOCKED_RULE ? "Look at the stair and what is named beside it, or load its shape and check again."
              : "Model what the check needs (guard, wall, railing or floor), then check again.",
          },
        });
      }
    }
  },
};

export const BUILDING_CODE_RULES: readonly RuleDef[] = [...measured.map(({ rule }) => rule), unverified];

export interface BuildingCodeReviewOptions {
  /** The parameters in force for a rule id (declared defaults with stored settings over them). */
  readonly params: (ruleId: string) => CodeParams;
  /** Only these rules. Absent: every building-code rule. */
  readonly rules?: readonly string[];
  /** Only these stairs and slabs. Absent: every one. */
  readonly ids?: readonly string[];
  /** Linked models the caller can read. The stairs left in each are one unverified item. */
  readonly linked?: readonly LinkedModelIndex[];
}

/** Every item, passes included, for each stair and slab the checks read, then the linked stairs they can't. One scan of the model, shared by every check. */
export function reviewBuildingCode(model: ModelState, options: BuildingCodeReviewOptions): readonly CodeCheckItem[] {
  const { scene, unread } = modelScene(model);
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
      const read = measure(check, scene, el, params, once);
      for (const item of "failed" in read ? [notMeasured(el, check.id, check.section, `${el.id} not checked`, read.failed)] : read.items) {
        const key = `${item.rule}|${item.subject}|${[...item.elementIds].sort().join(",")}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
    }
  }
  for (const { el, err } of unread) out.push(notMeasured(el, BUILDING_CODE_UNVERIFIED_RULE, CODE_EDITION, `${el.id}'s body couldn't be read, so nothing near it was checked against it`, err));
  // One item for each linked model, however many stair checks were asked for. `ids` can name a linked stair by GlobalId.
  if (BUILDING_CODE_CHECKS.some((c) => c.kinds.includes(STAIR_KIND) && (!only || only.has(c.id)))) {
    for (const { linked, subject, at, message } of uncheckedLinkedStairs(model, options.linked ?? [], ids ?? undefined)) {
      out.push({ rule: BUILDING_CODE_UNVERIFIED_RULE, section: `${CODE_EDITION} 1011, 1015`, status: "unverified", elementIds: [], linked: linked.slice(0, MAX_NAMED_STAIRS), subject, at, message });
    }
  }
  return out;
}

export type { CodeCheckItem, CodeStatus };
