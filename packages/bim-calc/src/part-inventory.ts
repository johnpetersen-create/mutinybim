// SPDX-License-Identifier: Apache-2.0
import { elementsOfKind, organizationOf, phaseStatusAt, resolveConnectors, type ModelState } from "@permitzip/bim-kernel";
import { z } from "zod";

export interface PartInventorySpec {
  /** Restrict the comparison to an exact part category when trades share a mark. */
  readonly category?: string;
  readonly by: "mark" | "typeId";
  /** One row per exact key. List one system kind per required connector, repeating it for multiple ports. */
  readonly rows: readonly { readonly key: string; readonly quantity: number; readonly services: readonly string[] }[];
}

export interface PartInventoryReport {
  readonly category?: string;
  readonly phaseId: string;
  readonly by: "mark" | "typeId";
  readonly matches: boolean;
  readonly rows: readonly {
    readonly key: string;
    readonly expected: number;
    readonly placed: number;
    readonly matches: boolean;
    /** Number of placed parts missing at least one requested port. */
    readonly deficient: number;
    /** First five affected parts in this group, with the exact missing system kinds. */
    readonly missing: readonly { readonly partId: string; readonly services: readonly string[] }[];
  }[];
}

const name = z.string().regex(/\S/, "Give a nonblank identifier.");
const inventorySchema: z.ZodType<PartInventorySpec> = z.strictObject({
  category: name.optional(),
  by: z.enum(["mark", "typeId"]),
  rows: z.array(z.strictObject({ key: name, quantity: z.int().nonnegative(), services: z.array(name).max(64) })).min(1).max(500),
});

/** Compare only the scheduled groups. A missing service on one part cannot be supplied by another part. */
export function partInventoryOf(model: ModelState, input: PartInventorySpec): PartInventoryReport {
  const parsed = inventorySchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new RangeError(`checks.partInventory: check ${issue?.path.join(".") || "the schedule"}. ${issue?.message ?? "Give a valid schedule."}`);
  }
  const { by, rows, category } = parsed.data;
  const org = organizationOf(model);
  const phaseId = org.activePhaseId;
  const at = org.phaseIndex.get(phaseId);
  if (at === undefined) throw new RangeError("checks.partInventory needs a valid active phase.");
  const groups = new Map<string, {
    expected: number; services: readonly string[]; placed: number; deficient: number;
    missing: { partId: string; services: string[] }[];
  }>();
  for (const { key, quantity, services } of rows) {
    if (groups.has(key)) throw new RangeError(`checks.partInventory: give one row for ${by} "${key}" and put its total in quantity.`);
    groups.set(key, { expected: quantity, services, placed: 0, deficient: 0, missing: [] });
  }

  for (const part of elementsOfKind(model.elements, "part")) {
    const group = groups.get(part[by]);
    if (!group || part.planned !== undefined) continue;
    const status = phaseStatusAt(org, part, at);
    if (status !== "new" && status !== "existing") continue;
    const type = model.elements[part.typeId];
    if (type?.kind !== "part_type") throw new RangeError(`checks.partInventory: cannot check ${part.id} without its part type ${part.typeId}.`);
    if (category !== undefined && type.definition.category !== category) continue;
    group.placed++;
    if (!group.services.length) continue;
    const available = new Map<string, number>();
    for (const { systemKind } of resolveConnectors(type.definition, part.values)) {
      available.set(systemKind, (available.get(systemKind) ?? 0) + 1);
    }
    const missing = group.services.filter(service => {
      const n = available.get(service) ?? 0;
      if (!n) return true;
      available.set(service, n - 1);
      return false;
    });
    if (missing.length) {
      group.deficient++;
      if (group.missing.length < 5) group.missing.push({ partId: part.id, services: missing });
    }
  }
  const results = Array.from(groups, ([key, { expected, placed, deficient, missing }]) =>
    ({ key, expected, placed, deficient, missing, matches: placed === expected && deficient === 0 }));
  return { phaseId, by, ...(category !== undefined ? { category } : {}), matches: results.every(row => row.matches), rows: results };
}
