import { DemandProfileError } from "./errors";
import { demandUnitOf, overrideDemandProfile, validateDemandProfile, type DemandProfile, type DemandProfileChange } from "./profile";
import type { Kind } from "@permitzip/bim-units";

/**
 * Where demand profiles come from, for any trade.
 *
 * Three layers, nearest wins: a pack's built-in profiles, a firm's library,
 * the project. A project or a firm either writes a whole profile or derives
 * one from a profile it can see (`base` plus overrides, each with a reason),
 * so a firm standard stays linked to the code profile it departs from.
 * Nothing here names a trade: the electrical add-on, a plumbing add-on and
 * a gas add-on register into the same shape.
 */

export const DEMAND_PROFILE_LAYERS = ["builtin", "firm", "project"] as const;
export type DemandProfileLayer = (typeof DEMAND_PROFILE_LAYERS)[number];

/** A profile kept as its difference from another: the base's id and what changes. */
export interface DerivedDemandProfile extends DemandProfileChange {
  readonly base: string;
}

/** What a library or a model stores: a whole profile, or one derived from another. */
export type StoredDemandProfile = DemandProfile | DerivedDemandProfile;

/** Whether a stored profile derives from another. Of a record not checked yet it says only that it names a base. */
export function isDerivedDemandProfile(stored: StoredDemandProfile): stored is DerivedDemandProfile;
export function isDerivedDemandProfile(stored: object): stored is { readonly base: string };
export function isDerivedDemandProfile(stored: object): boolean {
  return typeof (stored as { readonly base?: unknown }).base === "string";
}

export interface DemandProfileEntry {
  readonly id: string;
  readonly layer: DemandProfileLayer;
  /** Who contributed it: an add-on id, a firm library id, a model id. */
  readonly owner: string;
  readonly stored: StoredDemandProfile;
  /** The id of the entry of a layer below that this one hides, if any. */
  readonly shadows: DemandProfileLayer | null;
}

export interface DemandProfileRegistry {
  /** Add or replace an entry of one layer. The profile is checked when it is first resolved, so a base may be added after what derives from it. */
  add(layer: DemandProfileLayer, owner: string, stored: StoredDemandProfile): void;
  remove(layer: DemandProfileLayer, id: string): boolean;
  /** The profile a schedule's stored id means here, overrides applied; refused in plain words when it can't be used. */
  resolve(id: string): DemandProfile;
  /** The same, or null when no layer has the id. A profile that exists but can't be used is still refused. */
  find(id: string): DemandProfile | null;
  entry(id: string): DemandProfileEntry | null;
  /** Every visible entry, built-in first, each layer in the order added. `kind` keeps the profiles whose loads are that kind of quantity. */
  list(filter?: { readonly layer?: DemandProfileLayer; readonly kind?: Kind }): readonly DemandProfileEntry[];
  /** Every entry that can't be used, with why: for a library or project health check. */
  problems(): readonly { readonly id: string; readonly layer: DemandProfileLayer; readonly problem: string }[];
}

export function createDemandProfileRegistry(): DemandProfileRegistry {
  const layers = new Map<DemandProfileLayer, Map<string, { owner: string; stored: StoredDemandProfile }>>(DEMAND_PROFILE_LAYERS.map((l) => [l, new Map()]));
  const entriesOf = (layer: DemandProfileLayer) => {
    const entries = layers.get(layer);
    if (!entries) throw new DemandProfileError(`There is no demand profile layer ${JSON.stringify(layer)}. The layers are ${DEMAND_PROFILE_LAYERS.join(", ")}.`);
    return entries;
  };
  let resolved = new Map<string, DemandProfile>();

  type Hit = { readonly layer: DemandProfileLayer; readonly owner: string; readonly stored: StoredDemandProfile; readonly shadows: DemandProfileLayer | null };
  const visible = (id: string): Hit | null =>
    DEMAND_PROFILE_LAYERS.reduce<Hit | null>((found, layer) => {
      const hit = entriesOf(layer).get(id);
      return hit ? { layer, ...hit, shadows: found?.layer ?? null } : found;
    }, null);

  const resolveFrom = (id: string, path: readonly string[]): DemandProfile => {
    const cached = resolved.get(id);
    if (cached) return cached;
    const hit = visible(id);
    if (!hit) {
      const known = [...new Set(DEMAND_PROFILE_LAYERS.flatMap((l) => [...entriesOf(l).keys()]))].sort();
      throw new DemandProfileError(`There is no demand profile ${id}${path.length ? ` (the base of ${path[path.length - 1]})` : ""}. ${known.length ? `Known profiles: ${known.join(", ")}.` : "No profiles are registered."}`);
    }
    let profile: DemandProfile;
    if (isDerivedDemandProfile(hit.stored)) {
      if (path.includes(id)) throw new DemandProfileError(`The demand profiles ${[...path, id].join(" → ")} are each based on the next, in a circle. Base one of them on a whole profile.`);
      const { base, ...change } = hit.stored;
      profile = overrideDemandProfile(resolveFrom(base, [...path, id]), change);
    } else {
      const problems = validateDemandProfile(hit.stored);
      if (problems.length > 0) throw new DemandProfileError(`The demand profile ${id} can't be used: ${problems.join("; ")}.`);
      profile = hit.stored;
    }
    resolved.set(id, profile);
    return profile;
  };

  const entryOf = (id: string): DemandProfileEntry | null => {
    const hit = visible(id);
    return hit ? { id, layer: hit.layer, owner: hit.owner, stored: hit.stored, shadows: hit.shadows } : null;
  };

  const registry: DemandProfileRegistry = {
    add(layer, owner, stored) {
      if (typeof stored?.id !== "string" || !stored.id.trim()) throw new DemandProfileError("A demand profile needs an id before it can be registered.");
      entriesOf(layer).set(stored.id, { owner, stored });
      resolved = new Map();
    },
    remove(layer, id) {
      const removed = entriesOf(layer).delete(id);
      if (removed) resolved = new Map();
      return removed;
    },
    resolve: (id) => resolveFrom(id, []),
    find: (id) => (visible(id) ? resolveFrom(id, []) : null),
    entry: entryOf,
    list(filter = {}) {
      const out: DemandProfileEntry[] = [];
      for (const layer of DEMAND_PROFILE_LAYERS) {
        if (filter.layer && filter.layer !== layer) continue;
        for (const id of entriesOf(layer).keys()) {
          const e = entryOf(id);
          if (!e || e.layer !== layer) continue;
          if (filter.kind) {
            try {
              if (resolveFrom(id, []).loadUnit.kind !== filter.kind) continue;
            } catch {
              continue;
            }
          }
          out.push(e);
        }
      }
      return out;
    },
    problems() {
      const out: { id: string; layer: DemandProfileLayer; problem: string }[] = [];
      for (const e of registry.list()) {
        try {
          resolveFrom(e.id, []);
        } catch (error) {
          out.push({ id: e.id, layer: e.layer, problem: error instanceof Error ? error.message : String(error) });
        }
      }
      return out;
    },
  };
  return registry;
}

/** "VA in, VA out" or "WSFU in, gpm out": one line for a picker. */
export function demandProfileMeasures(profile: DemandProfile): string {
  const out = demandUnitOf(profile);
  return `${profile.loadUnit.unit} in, ${out.unit} out`;
}
