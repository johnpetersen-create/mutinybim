// SPDX-License-Identifier: Apache-2.0
import type { ImportRuleContext } from "./rule-point";
import type { ImportGroup, ImportProduct } from "./types";

/** The group entities that are systems, in lower case (a reader may not spell them in IFC's case); a plain group, a Revit model group, holds no system. */
const SYSTEM_GROUPS = new Set(["ifcsystem", "ifcdistributionsystem", "ifcdistributioncircuit", "ifcbuildingsystem"]);

/** A plain group is not evidence of system membership. */
export function systemGroup(ctx: ImportRuleContext, id: string): ImportGroup | null {
  const group = ctx.group(id);
  return group && SYSTEM_GROUPS.has(group.entity.toLowerCase()) ? group : null;
}

/** A native run or fitting has one system. Repeated membership is harmless, but file order cannot choose between systems. */
export function groupOf(ctx: ImportRuleContext, p: ImportProduct): { readonly id: string; readonly group: ImportGroup } | string | null {
  let held: { id: string; group: ImportGroup } | null = null;
  for (const id of p.groupIds) {
    const group = systemGroup(ctx, id);
    if (!group) continue;
    if (held && held.id !== id) return "the file assigns it to more than one system";
    held = { id, group };
  }
  return held;
}
