import type { ProjectLayerSetEntry, ProjectMaterialEntry } from "../materials/project";
import { z } from "zod";
import type { ModelElementBase } from "../types";
import { withConnectionFieldDefaults, type ConnectionTypeFields } from "./connection-field-point";
import { valueBasisSchema } from "../basis/types";
import { quantityBagSchema } from "../quantities";

export { ELECTRICAL_LOAD_CLASSES, type ElectricalLoadClass } from "./load-classes";

/**
 * The project's service catalog, for every trade: records engineers author
 * once and the model refers to by name.
 *
 * The kernel keeps the reader (`model.ts`) and two record types every trade
 * shares:
 * - **Connection type**: a symbol designator ("E.05", "P01", "K07") with what
 *   is connected there, one equipment-list row for every trade (a fryer's
 *   power, fuel input and waste on one record). Parts and load points name
 *   it, so editing the record updates everything using it.
 * - **Load allocation policy**: how estimates count once real loads exist.
 *
 * Every other record type is an add-on's row (`CATALOG_ENTRY_POINT`, contract
 * 1.10.0): its schema, how its name is read and what names it. Each record is
 * one model element of kind `service_catalog`, so it syncs, undoes and
 * conflicts like everything else. Ids come from the record's key
 * (`etype:<prefix>:<NAME>`), so finding one by name never scans the model.
 */

const text = (max: number) => z.string().trim().max(max);
const key = (max: number) => z.string().trim().min(1).max(max);

/** Which trade a connection type belongs to: where its pickers list it. One record may still carry another trade's values (a dishwasher: hot water, waste and 120 V). */
export const CATALOG_TRADES = ["electrical", "plumbing", "gas", "mechanical"] as const;
export type CatalogTrade = (typeof CATALOG_TRADES)[number];

/**
 * A connection type for any trade. Records written before trades existed have
 * no `trade` and no `quantities` and read as the first trade
 * (`connectionTypeTrade`). A trade's own fields (a rated load, its class) are
 * an add-on's rows (`CONNECTION_FIELD_POINT`): kept as stored, filled with the
 * row's default on save (`withConnectionFieldDefaults`), never named here.
 */
const connectionTypeCoreSchema = z.object({
  type: z.literal("connection_type"),
  /** The symbol designator drawn beside the device ("E.05", "P01", "K07"). */
  designator: key(20),
  /** Absent: the first trade (records saved before trades). */
  trade: z.enum(CATALOG_TRADES).optional(),
  /** What it serves: "Reach-in freezer", "Water closet, flush tank". */
  description: text(120).default(""),
  /** How it connects: "5-20R receptacle", "Hardwired via junction box". */
  connection: text(60).default(""),
  poles: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(1),
  continuous: z.boolean().default(false),
  /** For a motor load: horsepower, so its full-load current comes from the code tables when no VA is given. */
  motorHp: z.number().positive().max(1000).optional(),
  comments: text(200).default(""),
  /** Other quantities (quantities/): units, gph, input, flow, connection sizes, the engineer's own parameters. */
  quantities: quantityBagSchema.optional(),
});
/** The shared fields read strictly; every other field kept as sent (an add-on's, checked by its row on save). */
export const connectionTypeObjectSchema = connectionTypeCoreSchema.loose();

/** A stored connection type: the shared fields, plus the fields add-ons declare (`ConnectionTypeFields`), filled on save. */
export type ConnectionTypeEntry = z.output<typeof connectionTypeObjectSchema> & ConnectionTypeFields;

/**
 * Reads a connection type, filling each add-on field in force from its row.
 * A field whose add-on isn't in force stays absent, so a reader that can meet
 * such a record reads the field through `connectionFieldValue`.
 */
export const connectionTypeSchema = connectionTypeObjectSchema.transform((value) => withConnectionFieldDefaults(value) as ConnectionTypeEntry);
export type ConnectionTypeInput = z.input<typeof connectionTypeCoreSchema> & Partial<ConnectionTypeFields>;

/** What `save_connection_type` takes: only the designator is required; the kernel fills a trade's unused fields with their defaults. */
export const connectionTypeSaveSchema = connectionTypeCoreSchema.omit({ type: true }).partial().required({ designator: true }).loose();

export function connectionTypeTrade(entry: { readonly trade?: CatalogTrade }): CatalogTrade {
  return entry.trade ?? CATALOG_TRADES[0];
}

/**
 * How estimates count once real loads exist inside them (requirements/types.ts
 * `AllocationPolicy`): one record per model, every trade. Absent: the firm
 * default (`max`: an estimate counts until the real loads inside it add up to more).
 */
export const loadPolicyEntrySchema = z.object({
  type: z.literal("load_policy"),
  name: key(40),
  policy: z.enum(["max", "actual_only", "allocation_only"]),
});
export type LoadPolicyEntry = z.infer<typeof loadPolicyEntrySchema>;

/** One item inside a reusable `load_template` profile (a connection type count and/or direct quantity values). */
export const loadTemplateItemSchema = z
  .object({
    /** Optional connection type designator ("WC-FT", "LAV", "E.05") whose quantities are multiplied by `count`. */
    connectionType: key(20).optional(),
    /** Whole-number multiplier for this item (default 1). */
    count: z.number().int().min(1).max(10_000).default(1),
    /** Optional load service this item contributes to (restricts projection when a linked load targets a service). */
    service: z.string().trim().min(1).max(60).optional(),
    /** Optional short label for schedules and reports ("Fixture A", "Range"). */
    label: text(80).optional(),
    /** Direct quantities or per-item overrides on top of `connectionType`. */
    values: quantityBagSchema.optional(),
  })
  .strict();
export type LoadTemplateItem = z.infer<typeof loadTemplateItemSchema>;

/**
 * Reusable unit/assembly load profile (`service_catalog` entry `etype:template:<KEY>`).
 * Linked `load_point` instances reference `key` via `templateKey` and resolve their
 * quantities live from `items` and/or a detailed `sourceGroupId` group, so editing the
 * template updates every linked instance across all levels without duplicating 3D geometry.
 */
export const loadTemplateEntrySchema = z
  .object({
    type: z.literal("load_template"),
    /** Short stable designator ("UNIT-1BR", "UNIT-2BR", "STUDIO"). */
    key: key(40),
    /** Human-readable name ("1-Bedroom Typical Unit"). */
    name: key(120),
    description: text(240).default(""),
    /** Explicit bill of connection types and/or inline quantity entries per instance. */
    items: z.array(loadTemplateItemSchema).max(100).default([]),
    /** Optional organization group id whose non-template `load_point` members feed this template live. */
    sourceGroupId: key(200).optional(),
  })
  .strict();
export type LoadTemplateEntry = z.infer<typeof loadTemplateEntrySchema>;

/** How serious a check rule's finding is. The same words every finding carries. */
export const CHECK_RULE_SEVERITIES = ["error", "warning", "info"] as const;
export type CheckRuleSeverity = (typeof CHECK_RULE_SEVERITIES)[number];

/** Check stages that can carry per-stage severity floors (`author`, `review`, `issue`). */
export const CHECK_RULE_STAGES = ["author", "review", "issue"] as const;
export type CheckRuleStage = (typeof CHECK_RULE_STAGES)[number];

/** Per-stage severity floors for one rule: each set stage raises severity to at least this level, never lowers it. */
export const checkRuleStageFloorsSchema = z
  .object({
    author: z.enum(CHECK_RULE_SEVERITIES).optional(),
    review: z.enum(CHECK_RULE_SEVERITIES).optional(),
    issue: z.enum(CHECK_RULE_SEVERITIES).optional(),
  })
  .strict();
export type CheckRuleStageFloors = z.infer<typeof checkRuleStageFloorsSchema>;

/** A rule parameter as stored: a number, a word, a switch or a short list of words. What each one means is the rule's own declaration. */
export const checkRuleParamValueSchema = z.union([z.number().finite(), z.string().max(200), z.boolean(), z.array(z.string().max(120)).max(50)]);

/** One rule's stored setting: off or on, how serious, per-stage severity floors, availability requirement, and its parameters. Every part optional: an absent part leaves the rule as it ships. */
export const checkRuleOverrideSchema = z
  .object({
    enabled: z.boolean().optional(),
    severity: z.enum(CHECK_RULE_SEVERITIES).optional(),
    /** Per-stage severity floors (`author`, `review`, `issue`). Floors raise severity only; they never lower a finding. */
    stages: checkRuleStageFloorsSchema.optional(),
    /** When true, a check emits an error finding if this rule cannot run (is unavailable) instead of passing silently. */
    requireAvailable: z.boolean().optional(),
    params: z.record(z.string().min(1).max(60), checkRuleParamValueSchema).optional(),
    /** Optional per-parameter value basis (shared `ValueBasis` schema, #2315). */
    paramBasis: z.record(z.string().min(1).max(60), valueBasisSchema).optional(),
    /** Why this rule departs from how it ships: the approval, variance or standard that allows it. Required when a rule that cites a code clause is turned off or made less serious. */
    note: z.string().trim().min(1).max(240).optional(),
  })
  .strict();
export type CheckRuleOverride = z.infer<typeof checkRuleOverrideSchema>;

/** At most this many rules in one settings record (and in one session's settings). */
export const MAX_CHECK_RULE_OVERRIDES = 400;

/** Settings by rule id. Rule ids stay open strings: a rule this build doesn't know is kept as stored and ignored by the check. */
export const checkRuleOverridesSchema = z
  .record(z.string().min(1).max(60), checkRuleOverrideSchema)
  .refine((rules) => Object.keys(rules).length <= MAX_CHECK_RULE_OVERRIDES, { message: `At most ${MAX_CHECK_RULE_OVERRIDES} rules can carry settings` });
export type CheckRuleOverrides = z.infer<typeof checkRuleOverridesSchema>;

/** The two layers kept in the model: the firm's standard, then this project's. The project's wins rule by rule, part by part. */
export const LINT_SETTINGS_LAYERS = ["Firm", "Project"] as const;
export type LintSettingsLayer = (typeof LINT_SETTINGS_LAYERS)[number];

/**
 * Check rule settings kept in the model (`etype:lint:FIRM`, `etype:lint:PROJECT`):
 * which rules are off, how serious each is, and each rule's parameters. One
 * record per layer, every trade. They travel with the model: a branch has its
 * own, an edit to them is one undo, and everyone who opens the model checks
 * with the same settings. Absent: every rule as it ships.
 */
export const lintSettingsEntrySchema = z
  .object({
    type: z.literal("lint_settings"),
    name: z.enum(LINT_SETTINGS_LAYERS),
    rules: checkRuleOverridesSchema.default({}),
    /** Why these settings: the standard, the reviewer, the date. */
    note: text(240).optional(),
  })
  .strict();
export type LintSettingsEntry = z.infer<typeof lintSettingsEntrySchema>;

/**
 * Stored record types by id. The kernel's own are here; an add-on that
 * registers a record type adds its entry type with a module augmentation
 * (`declare module "@permitzip/bim-kernel" { interface CatalogEntryTypes { … } }`),
 * so typed reads (`catalogRecords(model, "<type>")`) narrow without the
 * kernel naming the add-on.
 */
export interface CatalogEntryTypes {
  connection_type: ConnectionTypeEntry;
  load_policy: LoadPolicyEntry;
  load_template: LoadTemplateEntry;
  lint_settings: LintSettingsEntry;
  material: ProjectMaterialEntry;
  material_layer_set: ProjectLayerSetEntry;
}

export type CatalogEntryType = keyof CatalogEntryTypes & string;
export type CatalogEntry = CatalogEntryTypes[CatalogEntryType];
export type CatalogEntryOf<T extends CatalogEntryType> = CatalogEntryTypes[T];

export interface ServiceCatalogElement extends ModelElementBase {
  readonly kind: "service_catalog";
  /** The record's trade as stored: a connection type's own, else what its row says. */
  readonly trade: string;
  readonly entry: CatalogEntry;
}
