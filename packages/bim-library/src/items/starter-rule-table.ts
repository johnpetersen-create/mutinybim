// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import {
  STARTER_RULE_TABLE_MAX_ENTRIES,
  starterRuleEntrySchema,
  type StarterRuleTable,
} from "@permitzip/bim-kernel/policy";
import { ITEM_ID_PATTERN, itemBase, text } from "../item-base";

/**
 * Reusable Firm Starter Rule Table (`starter_rule_table`):
 *
 * Lets a firm maintain its own reviewed, versioned table of starting parameter
 * values (with required plain-language source, basis classification, and optional
 * min/max bounds) across projects, just like `decision_template`. Scripts resolve
 * the table against project-specific overrides (`documents.resolveStarterRuleTable`)
 * and stamp a reviewed Storybook determination pinning `libraryTemplateRef`
 * (`documents.applyStarterRuleTable`).
 */

export const starterRuleTableItemSchema = z
  .object({
    ...itemBase,
    /** Stable rule table key (e.g. `firm:starter.warehouse_bay`). */
    key: z.string().regex(ITEM_ID_PATTERN, "a starter rule table key such as firm:starter.warehouse_bay"),
    /** Display name shown in the firm library picker. */
    name: text(160),
    /** Starter template identifier this rule table serves (e.g. `warehouse_bay`). */
    templateKey: text(120),
    /** Optional typology / category tag (e.g. `industrial`, `commercial`). */
    category: text(80).optional(),
    unitSystem: z.enum(["imperial", "metric"]).optional(),
    edition: text(80).optional(),
    tags: z.array(text(60)).max(20).optional(),
    entries: z.array(starterRuleEntrySchema).min(1).max(STARTER_RULE_TABLE_MAX_ENTRIES),
  })
  .strict();

export type StarterRuleTableItem = z.infer<typeof starterRuleTableItemSchema>;

/** Converts a library `StarterRuleTableItem` into the kernel `StarterRuleTable` shape. */
export function starterRuleTableFromItem(item: StarterRuleTableItem): StarterRuleTable {
  return {
    id: item.id,
    key: item.key,
    revision: item.revision,
    ...(item.contentHash ? { contentHash: item.contentHash } : {}),
    name: item.name,
    ...(item.description !== undefined ? { description: item.description } : {}),
    templateKey: item.templateKey,
    ...(item.category ? { category: item.category } : {}),
    ...(item.unitSystem ? { unitSystem: item.unitSystem } : {}),
    ...(item.edition ? { edition: item.edition } : {}),
    ...(item.tags ? { tags: [...item.tags] } : {}),
    entries: item.entries.map((entry) => ({ ...entry })),
  };
}

/** Builds a `StarterRuleTableItem` body ready for publishing to a firm or project library. */
export function starterRuleTableItemBody(
  table: Omit<StarterRuleTable, "id" | "revision"> & { readonly id?: string; readonly revision?: number },
): StarterRuleTableItem {
  const key = table.key.replace(/[^A-Za-z0-9._:-]/g, "_").slice(0, 200) || "firm:starter_rules";
  return {
    id: (table.id ?? `starter_rule_table:${key}`).slice(0, 200),
    key,
    revision: table.revision ?? 1,
    ...(table.contentHash ? { contentHash: table.contentHash } : {}),
    name: table.name,
    ...(table.description !== undefined ? { description: table.description } : {}),
    templateKey: table.templateKey,
    ...(table.category ? { category: table.category } : {}),
    ...(table.unitSystem ? { unitSystem: table.unitSystem } : {}),
    ...(table.edition ? { edition: table.edition } : {}),
    ...(table.tags && table.tags.length > 0 ? { tags: [...table.tags] } : {}),
    entries: table.entries.map((entry) => ({ ...entry })),
  };
}

/**
 * Sample firm starter rule tables illustrating the reviewed library item shape.
 * Demo values only — not any firm's standard and not a claim of code compliance.
 */
export const BUILTIN_FIRM_STARTER_RULE_TABLES: readonly StarterRuleTableItem[] = Object.freeze([
  {
    id: "starter_rule_table:firm:starter.warehouse_bay",
    key: "firm:starter.warehouse_bay",
    revision: 1,
    name: "Single-Storey Warehouse Bay Starter Defaults",
    description: "Illustrative firm starting defaults for single-storey warehouse bays. Demo values only; verify against project brief and local standards.",
    templateKey: "warehouse_bay",
    category: "industrial",
    unitSystem: "imperial",
    tags: ["warehouse", "starter", "bay"],
    entries: [
      {
        key: "bay.width",
        label: "Structural bay width",
        value: 40,
        unit: "ft",
        basis: "firm_standard",
        source: "Firm industrial planning guide (demo)",
        rationale: "Standard pallet-rack aisle pitch and dock spacing.",
        min: 20,
        max: 80,
        reviewRequired: false,
      },
      {
        key: "bay.depth",
        label: "Building depth",
        value: 120,
        unit: "ft",
        basis: "firm_standard",
        source: "Firm industrial planning guide (demo)",
        min: 40,
        max: 400,
        reviewRequired: false,
      },
      {
        key: "bay.clear_height",
        label: "Nominal wall and column height",
        value: 32,
        unit: "ft",
        basis: "rule_of_thumb",
        source: "Preliminary racking clearance assumption (demo)",
        min: 14,
        max: 60,
        reviewRequired: true,
      },
      {
        key: "wall.thickness",
        label: "Exterior panel thickness",
        value: 8,
        unit: "in",
        basis: "assumed",
        source: "Placeholder tilt-up thickness prior to structural sizing",
        min: 4,
        max: 24,
        reviewRequired: true,
      },
      {
        key: "dock.door_width",
        label: "Dock door width",
        value: 9,
        unit: "ft",
        basis: "rule_of_thumb",
        source: "Typical dock seal opening width (demo)",
        min: 8,
        max: 14,
        reviewRequired: true,
      },
      {
        key: "dock.door_height",
        label: "Dock door height",
        value: 10,
        unit: "ft",
        basis: "rule_of_thumb",
        source: "Typical dock seal opening height (demo)",
        min: 8,
        max: 16,
        reviewRequired: true,
      },
      {
        key: "office.use",
        label: "Corner office space use",
        value: "office_space",
        basis: "firm_standard",
        source: "Firm space-use mapping (demo)",
        reviewRequired: false,
      },
    ],
  },
]);
