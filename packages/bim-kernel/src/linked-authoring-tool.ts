/**
 * Which program wrote a linked IFC file, and what to tell a person who finds
 * an element of it with no properties. The advice names that program ("Export
 * it again from Archicad"), never Revit by default: a file from any other
 * tool would send the person to a program they don't use. When the file
 * doesn't say, the advice is neutral ("from the program that made it").
 *
 * The evidence is what the file states: the full name of each IfcApplication
 * it names (the owning application of its objects) and, from its FILE_NAME
 * header, only the originating system. The header's other strings (the
 * file's own name, its author, organization, preprocessor and authorization)
 * don't say which program made the file, so they are never read.
 */

export interface IfcAuthoringEvidence {
  /** `ApplicationFullName` of each IfcApplication in the file. */
  readonly applications?: readonly (string | null | undefined)[];
  /** FILE_NAME's originating system. Read only for programs known by name. */
  readonly originatingSystem?: string | null;
}

/** A word on its own: no letter or digit, in any script, right before or after it. */
const word = (body: string) => new RegExp(`(?<![\\p{L}\\p{N}])(?:${body})(?![\\p{L}\\p{N}])`, "iu");

/** Programs known by name, with how their exports spell it. Revit's own IFC exporter signs the header "… Exporter 24.1.0.0 - Default UI". */
const KNOWN_TOOLS: readonly (readonly [string, RegExp])[] = [
  ["Revit", word(String.raw`revit|exporter\s+[\d.]+\s*-\s*(?:default|alternate)\s+ui`)],
  ["Archicad", word("archicad")],
  ["Tekla Structures", word("tekla")],
  ["Vectorworks", word("vectorworks")],
  ["Allplan", word("allplan")],
  ["Bonsai", word("bonsai|blenderbim")],
  ["MutinyBIM", word("mutinybim")],
];

/** The programs this module names the usual way; any other name is the file's own and is quoted. */
export const KNOWN_IFC_AUTHORING_TOOLS: readonly string[] = KNOWN_TOOLS.map(([name]) => name);

/** Names exporters write when they don't say: these count as not stated. */
const PLACEHOLDERS = new Set(["name", "unknown", "any", "none", "n/a", "na", "null", "undefined", "default", "application", "test", "test application", "app"]);

const MAX_NAME = 60;

function known(values: readonly string[]): string[] {
  return [...new Set(values.flatMap((v) => KNOWN_TOOLS.filter(([, re]) => re.test(v)).map(([name]) => name)))];
}

/** Control and format characters (right-to-left overrides, zero-width spaces…) removed, spaces collapsed; placeholders dropped. */
function cleanName(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim();
  if (!/\p{L}/u.test(text) || PLACEHOLDERS.has(text.toLowerCase())) return null;
  return text;
}

/**
 * The program that wrote the file, or null when the file doesn't say or names
 * more than one (a federated file). A known program gets its usual name; an
 * application the list doesn't know is named as the file names it (shown in
 * quotes by `linkedPropertiesAdvice`). The header counts only for a known
 * program.
 */
export function ifcAuthoringTool(evidence: IfcAuthoringEvidence): string | null {
  const apps = [...new Map((evidence.applications ?? []).map(cleanName).filter((a): a is string => a !== null).map((a) => [a.toLowerCase(), a])).values()];
  const fromApps = known(apps);
  if (fromApps.length === 1 && apps.every((a) => known([a]).length > 0)) return fromApps[0] ?? null;
  if (apps.length > 1) return null;
  if (apps.length === 1) return fromApps[0] ?? (apps[0] && apps[0].length <= MAX_NAME ? apps[0] : null);
  const system = cleanName(evidence.originatingSystem);
  const fromHeader = system === null ? [] : known([system]);
  return fromHeader.length === 1 ? fromHeader[0] ?? null : null;
}

/** A FILE_NAME time stamp: ISO 8601, date and time. */
const TIME_STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

/**
 * FILE_NAME's originating system from Fragments' `names` metadata. Fragments
 * flattens the header's lists and drops `$` fields, so the originating system
 * is only where it belongs (the 6th string) when the header has the shape real
 * exports write: seven strings (one author, one organization) with the time
 * stamp second. Any other shape gives none, so a file's own name, author or
 * organization can never stand in for its program. Only the originating
 * system is read: it is where exports name themselves, and a dropped
 * preprocessor would move the organization into the preprocessor's place.
 */
export function ifcHeaderProgram(names: readonly string[]): { originatingSystem: string | null } {
  if (names.length !== 7 || !TIME_STAMP.test(names[1] ?? "")) return { originatingSystem: null };
  return { originatingSystem: names[5] ?? null };
}

export interface LinkedPropertiesAdvice {
  readonly title: string;
  readonly body: string;
}

/** What the properties view says about a linked element with no properties, for the program that wrote its file (null: unknown). */
export function linkedPropertiesAdvice(tool: string | null): LinkedPropertiesAdvice {
  if (tool === "Revit") {
    return {
      title: "No Revit parameters on this element",
      body: "This linked model was exported without its Revit parameters. Export it again from Revit to see type and instance values here.",
    };
  }
  const name = tool === null ? null : cleanName(tool);
  const from =
    name === null ? "the program that made it"
    : KNOWN_IFC_AUTHORING_TOOLS.includes(name) ? name
    : `the program that made it (the file names it “${name.slice(0, MAX_NAME)}”)`;
  return {
    title: "No properties on this element",
    body: `This linked model was exported without its property sets. Export it again from ${from}, with property sets included, to see type and instance values here.`,
  };
}
