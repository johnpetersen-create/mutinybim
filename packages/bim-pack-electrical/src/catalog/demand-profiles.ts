import { z } from "zod";
import { DEMAND_RULE_MAX_DEPTH, NEC_EDITIONS, derivedDemandProfileProblems, isDerivedDemandProfile, validateDemandProfile, type StoredDemandProfile } from "@permitzip/bim-calc";
import { hasRegisteredElectricalRules } from "../fields/rule-sets";
import { catalogEntryOf, catalogRecords, type BimElement, type CatalogEntryTypeRow, type ModelState } from "@permitzip/bim-kernel";

/**
 * A demand profile saved in the project (#1098): the rules that turn what is
 * connected below a panel into its calculated load, written as data, kept
 * with the model so a schedule can name it and every process that draws the
 * schedule resolves the same rules. Stored type `demand_profile`, ids
 * `etype:demand_profile:<NAME>`. The record's name is the profile's id, which
 * is what a schedule stores as its rules.
 *
 * The profile is either whole (schema 2) or derived from another profile, a
 * registered one or one saved in this project, with a reason on every line it
 * changes. A whole profile is checked when it is saved. A derived one is
 * checked against its base when it is used, because the base can change.
 */

const text = (max: number) => z.string().trim().max(max);
const key = (max: number) => z.string().trim().min(1).max(max);

/** What is wrong with a profile's record, in words; none when it can be saved. */
function profileProblems(profile: Readonly<Record<string, unknown>>): readonly string[] {
  if (typeof profile.id !== "string" || profile.id.trim() === "") return ["the profile needs an id"];
  return isDerivedDemandProfile(profile) ? derivedDemandProfileProblems(profile) : validateDemandProfile(profile);
}

// A plain record at run time (so the tool list can describe it), read as a stored profile once it has passed the checks below.
const storedProfile: z.ZodType<StoredDemandProfile> = z
  .record(z.string(), z.unknown())
  .superRefine((profile, ctx) => {
    for (const problem of profileProblems(profile)) ctx.addIssue({ code: "custom", message: problem });
  })
  // Only types what the check above passed: `when` keeps a refused profile from reaching it.
  .refine((_profile): _profile is Record<string, unknown> & StoredDemandProfile => true, { when: ({ issues }) => issues.length === 0 });

export const demandProfileEntrySchema = z
  .object({
    type: z.literal("demand_profile"),
    /** The profile's id: what a schedule stores as its rules. */
    name: key(80),
    description: text(200).default(""),
    /** The code edition whose conductor, ampacity and motor tables go with the profile. */
    edition: z.enum(NEC_EDITIONS),
    /** The profile: whole (schema 2), or derived (`base`, `overrides` with a reason each). */
    profile: storedProfile,
    /** Values for the facts the profile declares, each in its declared unit (`{ floor_area: 250 }`). */
    facts: z.record(key(60), z.number().finite().nonnegative("a demand fact can't be negative")).optional(),
    /** The firm library item this copy came from, and at which revision. Absent: written for this project. */
    library: z.object({ id: key(200), revision: z.number().int().positive(), contentHash: key(100).optional() }).optional(),
  })
  .refine((entry) => entry.profile.id === entry.name, { message: "the record's name must be the profile's id", path: ["name"] })
  // Checked when a record is saved, against the rule sets in force. A record
  // saved before this check still loads; it is never used (rules-registry).
  .refine((entry) => !hasRegisteredElectricalRules(entry.name), { message: "that name is a registered rule set (compared ignoring case and spacing). Give the saved profile a different name", path: ["name"] });

export interface DemandProfileEntry {
  readonly type: "demand_profile";
  readonly name: string;
  readonly description: string;
  readonly edition: (typeof NEC_EDITIONS)[number];
  readonly profile: StoredDemandProfile;
  readonly facts?: Readonly<Record<string, number>>;
  readonly library?: { readonly id: string; readonly revision: number; readonly contentHash?: string };
}

/** A firm library's demand profile item, as far as Electrical reads it (`DemandProfileItem` in `@permitzip/bim-library`). */
export interface LibraryDemandProfile {
  readonly id: string;
  readonly revision: number;
  readonly contentHash?: string;
  readonly key: string;
  readonly name: string;
  readonly description?: string;
  readonly trade: string;
  readonly edition?: string;
  readonly profile: Readonly<Record<string, unknown>>;
  readonly facts?: Readonly<Record<string, number>>;
}

/**
 * The catalog record that keeps a copy of a firm library's demand profile in
 * a model, naming the item and revision it came from. Refused in words when
 * the item is another trade's or names no NEC edition this add-on has.
 */
export function demandProfileEntryFromLibrary(item: LibraryDemandProfile, options: { readonly edition?: string } = {}): DemandProfileEntry | string {
  if (item.trade.trim().toLowerCase() !== "electrical") return `${item.name} is a ${item.trade} demand profile. Electrical saves electrical profiles only.`;
  const edition = options.edition ?? item.edition;
  if (!edition) return `${item.name} names no code edition. Give the edition (${NEC_EDITIONS.join(" or ")}).`;
  if (!(NEC_EDITIONS as readonly string[]).includes(edition)) return `${item.name} is for edition ${edition}. This add-on has NEC ${NEC_EDITIONS.join(" and ")}.`;
  const entry = { type: "demand_profile", name: item.key, description: (item.description ?? item.name).slice(0, 200), edition, profile: item.profile, ...(item.facts ? { facts: item.facts } : {}), library: { id: item.id, revision: item.revision, ...(item.contentHash ? { contentHash: item.contentHash } : {}) } };
  const parsed = demandProfileEntrySchema.safeParse(entry);
  if (!parsed.success) return `${item.name} can't be saved: ${parsed.error.issues[0]?.message ?? "it is not a demand profile"}.`;
  return parsed.data as DemandProfileEntry;
}

export function demandProfileEntryOf(elements: Readonly<Record<string, BimElement>>, name: string): DemandProfileEntry | null {
  return catalogEntryOf(elements, "demand_profile", name);
}

export const demandProfileEntries = (model: Pick<ModelState, "elements">) => catalogRecords(model, "demand_profile");

/** The profile's label as a person reads it in a picker. */
export function demandProfileEntryLabel(entry: DemandProfileEntry): string {
  const label = (entry.profile as { label?: unknown }).label;
  return typeof label === "string" && label.trim() !== "" ? label : entry.name;
}

export const DEMAND_PROFILE_ROW: CatalogEntryTypeRow = {
  type: "demand_profile",
  idPrefix: "demand_profile",
  label: "Demand profile",
  schema: demandProfileEntrySchema,
  nameOf: (entry) => {
    const name = (entry as { readonly name?: unknown }).name;
    return typeof name === "string" ? name : "";
  },
  summary: (entry) => {
    const e = entry as DemandProfileEntry;
    return `${demandProfileEntryLabel(e)}${isDerivedDemandProfile(e.profile) ? ` (from ${e.profile.base})` : ""}, NEC ${e.edition}${e.library ? `, firm library ${e.library.id} rev ${e.library.revision}` : ""}`;
  },
  trade: () => "electrical",
};

/** The record and every project record it derives from, nearest first. */
export function demandProfileChain(model: Pick<ModelState, "elements">, entry: DemandProfileEntry, track?: (name: string) => void): DemandProfileEntry[] {
  const chain = [entry];
  for (let at = entry; isDerivedDemandProfile(at.profile) && chain.length <= DEMAND_RULE_MAX_DEPTH + 8; ) {
    if (hasRegisteredElectricalRules(at.profile.base)) break;
    track?.(at.profile.base);
    const base = demandProfileEntryOf(model.elements, at.profile.base);
    if (!base || hasRegisteredElectricalRules(base.name) || chain.includes(base)) break;
    chain.push(base);
    at = base;
  }
  return chain;
}
