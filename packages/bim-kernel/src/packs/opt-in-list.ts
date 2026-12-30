/**
 * The opt-in add-on list every host reads (#447): package names in
 * `MUTINYBIM_OPT_IN_ADDONS`, separated by commas, each exporting its add-on
 * as `addOnPack`. The script runner reads it when it is bundled, the model
 * server (`services/bim-authority`) when it starts. One reader and one check
 * here, so the hosts agree on what the list says and what makes it wrong.
 *
 * A listed add-on is available, not on: a model gets it only by pinning it.
 * Pure (no `process`, no imports of add-ons): a host passes its environment
 * and what it loaded.
 */

export const OPT_IN_ADDONS_ENV = "MUTINYBIM_OPT_IN_ADDONS";

/** The runner build's inventory of the opt-in add-ons it carries, beside its two bundle files. */
export const OPT_IN_INVENTORY_FILE = "opt-in-addons.json";

const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;

/** One opt-in add-on a host carries: the package it came from, and its add-on's id and version. */
export interface OptInAddOn {
  readonly package: string;
  readonly id: string;
  readonly version: string;
}

/** The package names the list holds, in order, without repeats; throws naming any entry that isn't a package name. */
export function optInAddOnNames(env: Readonly<Record<string, string | undefined>>): readonly string[] {
  const names = [
    ...new Set(
      (env[OPT_IN_ADDONS_ENV] ?? "")
        .split(",")
        .map((n) => n.trim())
        .filter((n) => n.length > 0),
    ),
  ];
  const bad = names.filter((n) => !PACKAGE_NAME.test(n));
  if (bad.length > 0) throw new Error(`${OPT_IN_ADDONS_ENV} lists add-on packages by name, separated by commas. Not a package name: ${bad.join(", ")}.`);
  return names;
}

/** What a host found when it loaded one listed module. */
export interface OptInProbeEntry {
  readonly package: string;
  /** The module threw while loading. */
  readonly loadError?: string;
  readonly hasPack?: boolean;
  readonly id?: unknown;
  readonly version?: unknown;
  readonly firstParty?: boolean;
}

/** The first-party add-on ids, and what each listed module held. */
export interface OptInProbe {
  readonly firstPartyIds: readonly string[];
  readonly entries: readonly OptInProbeEntry[];
}

/** The probe entry for one loaded module's exports (`addOnPack` read and shape-checked). */
export function optInProbeEntry(name: string, exports: unknown): OptInProbeEntry {
  const pack = (exports as { addOnPack?: { manifest?: { id?: unknown; version?: unknown; firstParty?: unknown }; contributions?: unknown } } | null | undefined)?.addOnPack;
  const manifest = pack?.manifest;
  const hasPack = typeof manifest === "object" && manifest !== null && Array.isArray(pack?.contributions);
  return hasPack ? { package: name, hasPack, id: manifest.id, version: manifest.version, firstParty: manifest.firstParty === true } : { package: name, hasPack };
}

/**
 * The carried add-ons in list order, and every problem: a module that won't
 * load, has no add-on, is first-party, uses a first-party id or repeats an id.
 * A host turns the problems into its own refusal.
 */
export function checkOptInList(probe: OptInProbe): { readonly carried: readonly OptInAddOn[]; readonly problems: readonly string[] } {
  const problems: string[] = [];
  const firstParty = new Set(probe.firstPartyIds);
  const seen = new Map<string, string>();
  const carried: OptInAddOn[] = [];
  for (const entry of probe.entries) {
    const name = entry.package;
    if (entry.loadError !== undefined) problems.push(`${name} threw while loading (${entry.loadError})`);
    else if (!entry.hasPack) problems.push(`${name} has no add-on (its package needs an addOnPack export)`);
    else if (typeof entry.id !== "string" || typeof entry.version !== "string") problems.push(`${name}'s addOnPack has no id or version`);
    else if (entry.firstParty) problems.push(`${name}'s add-on ${entry.id} is first-party, and every host already carries it`);
    else if (firstParty.has(entry.id)) problems.push(`${name}'s add-on uses the id ${entry.id}, which a first-party add-on has`);
    else if (seen.has(entry.id)) problems.push(`${name}'s add-on uses the id ${entry.id}, as ${seen.get(entry.id)} does`);
    else {
      seen.set(entry.id, name);
      carried.push({ package: name, id: entry.id, version: entry.version });
    }
  }
  return { carried, problems };
}

const isOptInAddOn = (e: unknown): e is OptInAddOn =>
  typeof e === "object" && e !== null && "package" in e && typeof e.package === "string" && "id" in e && typeof e.id === "string" && "version" in e && typeof e.version === "string";

/** Reads an `opt-in-addons.json` the runner build wrote; throws, in words, when it isn't one. */
export function readOptInInventory(text: string): readonly OptInAddOn[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${OPT_IN_INVENTORY_FILE} isn't JSON`);
  }
  if (!Array.isArray(parsed) || !parsed.every(isOptInAddOn)) throw new Error(`${OPT_IN_INVENTORY_FILE} isn't a list of { package, id, version }`);
  return parsed.map((e) => ({ package: e.package, id: e.id, version: e.version }));
}

const words = (a: OptInAddOn): string => `${a.id} ${a.version} (${a.package})`;

/**
 * How two hosts' opt-in lists differ, by add-on id: one carries an add-on the
 * other doesn't, or both carry it at different versions or from different
 * packages. Empty when they agree (order doesn't count).
 */
export function optInListDrift(mine: readonly OptInAddOn[], theirs: readonly OptInAddOn[], names: { readonly mine: string; readonly theirs: string }): readonly string[] {
  const problems: string[] = [];
  for (const a of mine) {
    const b = theirs.find((t) => t.id === a.id);
    if (!b) problems.push(`${names.mine} carries ${words(a)} and ${names.theirs} doesn't`);
    else if (b.version !== a.version || b.package !== a.package) problems.push(`${names.mine} carries ${words(a)} and ${names.theirs} carries ${words(b)}`);
  }
  for (const b of theirs) if (!mine.some((a) => a.id === b.id)) problems.push(`${names.theirs} carries ${words(b)} and ${names.mine} doesn't`);
  return problems;
}

/**
 * How a model server responds when a model uses an add-on the server doesn't have (#2728):
 * - `"open"` (default): log and open without the missing add-ons.
 * - `"refuse"`: refuse to open the model and tell the person which add-ons are missing.
 */
export const MISSING_ADDONS_ENV = "MUTINYBIM_MISSING_ADDONS";
export type MissingAddOnsPolicy = "open" | "refuse";
export const MISSING_ADDONS_PREFIX = "This model uses add-ons this server doesn't have:";

/** Reads `MUTINYBIM_MISSING_ADDONS` from an environment map (`"open"` default, or `"refuse"`). Throws on any other value. */
export function missingAddOnsPolicy(env: Readonly<Record<string, string | undefined>>): MissingAddOnsPolicy {
  const raw = env[MISSING_ADDONS_ENV]?.trim();
  if (!raw || raw === "open") return "open";
  if (raw === "refuse") return "refuse";
  throw new Error(`${MISSING_ADDONS_ENV} must be "open" or "refuse" (got ${JSON.stringify(raw)}).`);
}

/** The person-facing refusal sentence naming every add-on pin the server lacks. */
export function missingAddOnsMessage(missing: readonly { readonly id: string; readonly version: string }[]): string {
  const list = missing.map((p) => `${p.id} ${p.version}`).join(", ");
  return `${MISSING_ADDONS_PREFIX} ${list}. Ask whoever runs the server to add them.`;
}

/** Thrown when a server with `MUTINYBIM_MISSING_ADDONS=refuse` is asked to open a model whose add-ons it lacks. */
export class MissingAddOnsError extends Error {
  readonly missing: readonly { readonly id: string; readonly version: string }[];
  constructor(missing: readonly { readonly id: string; readonly version: string }[]) {
    super(missingAddOnsMessage(missing));
    this.name = "MissingAddOnsError";
    this.missing = missing;
  }
}
