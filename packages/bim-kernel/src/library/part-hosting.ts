import type { PartInstance } from "../types";
import { canonicalJson } from "../canonical";
import { isHungHosting, knownHostingMode, type PartCategory, type PartHostingMode, type PartTypeDefinition } from "../parts";
import { mountPoint, type PartMount } from "../part-mount";
import { builtinPartType, isLibraryCopy } from "./builtin";

/** Whether the part, or its type, says it belongs outdoors: `site` true (or "yes"), or `location` "site". */
export function partBelongsOnSite(part: Pick<PartInstance, "values">, definition: Pick<PartTypeDefinition, "typeValues">): boolean {
  const flag = (v: unknown) => v === true || (typeof v === "string" && /^(site|true|yes)$/i.test(v));
  const defaults = definition.typeValues;
  const location = part.values.location ?? defaults.location;
  return flag(part.values.site) || flag(defaults.site) || (typeof location === "string" && location.toLowerCase() === "site");
}

/** What a part mounts on, and which source said so. */
export interface PartHosting {
  readonly mode: PartHostingMode;
  /** "type": the saved type says so. "library": the saved copy is blank, and the library says so today. "category": what its category usually does. */
  readonly from: "type" | "library" | "category";
}

/** Whether a known installation supports the part away from the floor.
 * Free or missing hosting makes no claim about support. */
export function isNonStandingHosting(mode: PartHostingMode | undefined): boolean {
  return mode === "wall_face" || mode === "ceiling" || isHungHosting(mode);
}

/** What a category mounts on when neither the type nor the library says. Only where nearly every such part does. */
const CATEGORY_HOSTING: Partial<Record<PartCategory, PartHostingMode>> = { air_terminal: "ceiling" };

/** What the library says today about a built-in type. Blank for a type a person, a firm or a script made, even under a library id, and for one that reuses that id for another category. */
function libraryHosting(typeId: string, definition: PartTypeDefinition): PartHostingMode | undefined {
  const library = isLibraryCopy(definition) ? builtinPartType(typeId) : undefined;
  return library?.definition.category === definition.category ? library.definition.hosting ?? library.hosting : undefined;
}

/** Whether its one connector faces within 30 degrees of level, as mounted. With several or none, nothing is said. */
function facesSideways({ connectors: [only, ...others] }: PartTypeDefinition, mount: PartMount | undefined): boolean {
  if (!only || others.length > 0) return false;
  const [x, y, z] = mountPoint(mount, only.direction);
  const length = Math.hypot(x, y, z);
  // A directionless connector cannot establish a sidewall installation.
  return length > 1e-9 && Math.abs(z) <= length / 2;
}

/**
 * What a part of this type mounts on: the saved type's own value first, then the library's value for that built-in, then
 * its category's usual one, unless its connector faces sideways: a ceiling part is fed from above, a wall one from behind.
 * Undefined means nothing says, so a reader should say it doesn't know rather than guess. Give a placed part's `mount`,
 * which can turn it on its side.
 *
 * A model keeps the copy of a type it was first placed with, so a copy saved before the library said "ceiling" is blank.
 * Reading the library here means that model needs no rewrite. For a pendant or a VAV box the library's answer is beside
 * the definition (`LibraryEntry.hosting`), so no model saves it and an older server still takes the type. A value a newer version wrote reads as blank here and stays
 * saved as it is.
 *
 * Drawing and shaping the model still use the saved copy. During a move, the library can rule out an inferred
 * wall host, but it cannot attach a previously free part by itself.
 */
export function partHosting(typeId: string, definition: PartTypeDefinition, mount?: PartMount): PartHosting | undefined {
  const stated = knownHostingMode(definition.hosting);
  if (stated) return { mode: stated, from: "type" };
  const library = libraryHosting(typeId, definition);
  if (library) return { mode: library, from: "library" };
  const usual = CATEGORY_HOSTING[definition.category];
  return usual && !facesSideways(definition, mount) ? { mode: usual, from: "category" } : undefined;
}

/** Whether a sent definition is the model's saved library copy plus the hosting the library has since stated for it, and nothing else but which library version it came from. */
export function onlyAddsLibraryHosting(typeId: string, saved: PartTypeDefinition, sent: PartTypeDefinition): boolean {
  if (saved.hosting !== undefined || sent.hosting === undefined || !isLibraryCopy(sent) || sent.hosting !== libraryHosting(typeId, saved)) return false;
  return canonicalJson(sent) === canonicalJson({ ...saved, hosting: sent.hosting, source: sent.source });
}
