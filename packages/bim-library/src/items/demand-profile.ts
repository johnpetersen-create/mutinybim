// SPDX-License-Identifier: Apache-2.0

import { z } from "zod";
import type { StoredDemandProfile } from "@permitzip/bim-calc";
import { ITEM_ID_PATTERN, itemBase, text } from "../item-base";

/**
 * A firm's demand profile (`demand_profile`): how the firm turns the loads
 * below a node into a calculated load, kept once and reused across projects.
 * The profile is the trade-neutral one `@permitzip/bim-calc` evaluates: whole,
 * or derived from a registered profile with a reason on each line it changes.
 *
 * The library holds the profile; the add-on that owns the trade saves a copy
 * into a model (Electrical writes a `demand_profile` catalog record that
 * names the library item and revision it came from), so a model keeps
 * calculating the same way when the library moves on.
 */
export const demandProfileItemSchema = z
  .object({
    ...itemBase,
    /** The profile's id: what a schedule or a node names to use it (e.g. `firm.lab-benches`). */
    key: z.string().regex(ITEM_ID_PATTERN, "a profile id such as firm.lab-benches"),
    name: text(160),
    /** The trade whose loads the profile counts (`electrical`, `plumbing`). */
    trade: text(60),
    /** The code edition its tables go with, as the trade writes it (`2023` for NEC 2023). */
    edition: text(40).optional(),
    /** The profile, whole or derived. A whole profile is checked when the library loads. */
    profile: z.record(z.string(), z.unknown()),
    /** Values for the facts the profile declares, each in its declared unit. */
    facts: z.record(text(60), z.number().finite().nonnegative("a demand fact can't be negative")).optional(),
    source: text(200).optional(),
    tags: z.array(text(60)).max(20).optional(),
  })
  .strict();

export type DemandProfileItem = z.infer<typeof demandProfileItemSchema>;

/** The stored profile of a library item, as `@permitzip/bim-calc` reads it. Typed, not checked: `demandProfileItemIssues` checks it. */
export function demandProfileFromItem(item: DemandProfileItem): StoredDemandProfile {
  const stored: object = item.profile;
  return stored as StoredDemandProfile;
}

/**
 * Pure identity check on a `demand_profile` item (no `@permitzip/bim-calc`
 * runtime import). For full profile validation against the evaluator, use
 * `demandProfileItemIssues` or `bimDemandProfileCheck` from
 * `@permitzip/bim-library/bim-calc`.
 */
export function demandProfileItemKeyIssues(item: DemandProfileItem): string[] {
  const profile = item.profile as { id?: unknown };
  if (profile.id !== item.key) return [`its key is ${item.key}, but its profile's id is ${typeof profile.id === "string" ? profile.id : "missing"}. They must be the same.`];
  return [];
}
