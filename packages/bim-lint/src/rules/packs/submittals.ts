// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, submittalCoverage, type BimElement, type SubmittalCoverageEntry, type SubmittalCoverageScope } from "@permitzip/bim-kernel";
import { clip, feet } from "../format";
import type { RuleContext, RuleDef, RuleParamDef } from "../registry";

/**
 * Opt-in submittal completeness check (#2303): flags any in-scope product or
 * element type with no current submittal or approved substitution, and
 * highlights long-lead urgency when a sourced lead time is stored on the type.
 *
 * Strictly off by default (`offByDefault: true`): teams enable it per project
 * or firm (`rule_overrides["submittal-missing"].enabled = true`) or run it on
 * demand via `onlyRules: ["submittal-missing"]`. Uses `submittalCoverage` once
 * per check run so coverage logic and BOM lead times are never duplicated.
 */

export const SUBMITTAL_MISSING_RULE = "submittal-missing";

const SUBMITTAL_MISSING_PARAMS = {
  categories: {
    type: "string_list",
    default: [],
    description: "Part categories whose placed types require a submittal (e.g. mechanical_equipment, electrical_equipment). Leave all scope lists empty to check every placed part type.",
  },
  typeIds: {
    type: "string_list",
    default: [],
    description: "Specific product or element type ids that require a submittal.",
  },
  classes: {
    type: "string_list",
    default: [],
    description: "Object class ids (and subclasses) whose placed types require a submittal.",
  },
  longLeadOverWeeks: {
    type: "number",
    default: 0,
    unit: "weeks",
    min: 0,
    max: 520,
    description: "Highlight long-lead urgency when a type's stored, sourced lead time exceeds this many weeks (0 disables the threshold).",
  },
} as const satisfies Readonly<Record<string, RuleParamDef>>;

function stringList(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim()) : [];
}

function buildScope(ctx: RuleContext): SubmittalCoverageScope | null {
  const categories = stringList(ctx.params.categories);
  const typeIds = stringList(ctx.params.typeIds);
  const classes = stringList(ctx.params.classes);
  if (categories.length > 0 || typeIds.length > 0 || classes.length > 0) {
    return {
      ...(categories.length > 0 ? { categories } : {}),
      ...(typeIds.length > 0 ? { typeIds } : {}),
      ...(classes.length > 0 ? { classes } : {}),
    };
  }
  // Default scope when enabled with no explicit filters: every placed part type in the model.
  const placedTypes = new Set<string>();
  for (const part of elementsOfKind(ctx.model.elements, "part")) {
    if (part.planned !== undefined) continue;
    if (ctx.model.elements[part.typeId]?.kind === "part_type") placedTypes.add(part.typeId);
  }
  return placedTypes.size > 0 ? { typeIds: [...placedTypes] } : null;
}

function missingByType(ctx: RuleContext): ReadonlyMap<string, SubmittalCoverageEntry> {
  const rawOver = ctx.params.longLeadOverWeeks;
  const over = typeof rawOver === "number" && Number.isFinite(rawOver) && rawOver > 0 ? rawOver : undefined;
  const key = `submittal-missing:${JSON.stringify({
    categories: stringList(ctx.params.categories),
    typeIds: stringList(ctx.params.typeIds),
    classes: stringList(ctx.params.classes),
    over,
  })}`;
  return ctx.once(key, () => {
    const scope = buildScope(ctx);
    const out = new Map<string, SubmittalCoverageEntry>();
    if (!scope) return out;
    const cov = submittalCoverage(ctx.model.elements, scope, over !== undefined ? { longLeadOverWeeks: over } : {});
    for (const entry of cov.notSubmitted) {
      if ("typeId" in entry.ref) out.set(entry.ref.typeId, entry);
    }
    return out;
  });
}

function atForEntry(ctx: RuleContext, entry: SubmittalCoverageEntry) {
  for (const id of entry.elementIds) {
    const el = ctx.model.elements[id];
    const body = el ? ctx.body(el.id) : undefined;
    if (el && body) {
      return {
        level: ctx.levelNameOf(el),
        x_ft: feet((body.box.min.x + body.box.max.x) / 2),
        y_ft: feet((body.box.min.y + body.box.max.y) / 2),
        z_ft: feet(body.box.min.z),
      };
    }
  }
  return { level: "", x_ft: 0, y_ft: 0, z_ft: 0 };
}

function messageFor(entry: SubmittalCoverageEntry, overWeeks: number): string {
  const count = entry.elementIds.length;
  const placed = count > 0 ? ` (${count} placed)` : "";
  if (entry.longLead && entry.leadTime) {
    return clip(`LONG LEAD (${entry.leadTime.weeks} wk > ${overWeeks} wk, ${entry.leadTime.source}): ${entry.label}${placed} has no submittal.`);
  }
  if (entry.leadTime) {
    return clip(`${entry.label}${placed} has no submittal (lead time: ${entry.leadTime.weeks} wk, ${entry.leadTime.source}).`);
  }
  return clip(`${entry.label}${placed} has no submittal.`);
}

export const submittalRules: readonly RuleDef[] = [
  {
    id: SUBMITTAL_MISSING_RULE,
    version: 1,
    pack: "process",
    offByDefault: true,
    severity: "warning",
    title: "An in-scope product or element type with no submittal (off by default)",
    scope: "element",
    kinds: ["part_type", "element_type"],
    reads: ["part", "submittal", "divergence"],
    params: SUBMITTAL_MISSING_PARAMS,
    run(ctx, el: BimElement) {
      const entry = missingByType(ctx).get(el.id);
      if (!entry) return;
      const rawOver = ctx.params.longLeadOverWeeks;
      const overWeeks = typeof rawOver === "number" && Number.isFinite(rawOver) && rawOver > 0 ? rawOver : 0;
      ctx.emit({
        rule: SUBMITTAL_MISSING_RULE,
        severity: "warning",
        elementIds: [el.id],
        at: atForEntry(ctx, entry),
        message: messageFor(entry, overWeeks),
        fix: { tool: "bim_run_script", hint: "add a submittal covering this type with documents.addSubmittal or record an approved substitution" },
      });
    },
  },
];
