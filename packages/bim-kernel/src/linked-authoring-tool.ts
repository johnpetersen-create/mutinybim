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

/** Match a product and its optional version/locale, never a filename or the target of an export utility. */
const product = (body: string) => new RegExp(`^(?:${body})®?(?:[ -]v?\\d+(?:\\.\\d+)*)?(?: \\([a-z]{2,4}\\))?$`, "iu");
const KNOWN_TOOLS: readonly (readonly [string, RegExp])[] = [
  ["Revit", product(String.raw`(?:autodesk®? )?revit(?: (?:architecture|structure|mep|lt))?`)],
  ["Archicad", product("(?:graphisoft )?archicad")],
  ["Tekla Structures", product("(?:trimble )?tekla structures")],
  ["Vectorworks", product("vectorworks(?: architect| landmark| spotlight| designer)?")],
  ["Allplan", product("(?:nemetschek )?allplan")],
  ["Bonsai", product("bonsai|blenderbim(?: add-on)?")],
  ["MutinyBIM", product("mutinybim")],
];

// Only in FILE_NAME's originating system. An application called "Exporter" is not evidence of Revit.
const REVIT_EXPORTER = /^\d+(?:\.\d+){3} - Exporter \d+(?:\.\d+){3} - (?:Default|Alternate) UI(?: \d+(?:\.\d+){3})?$/i;

/** The programs this module names the usual way; any other name is the file's own and is quoted. */
export const KNOWN_IFC_AUTHORING_TOOLS: readonly string[] = KNOWN_TOOLS.map(([name]) => name);

/** Names exporters write when they don't say: these count as not stated. */
const PLACEHOLDERS = new Set(["name", "unknown", "any", "none", "n/a", "na", "null", "undefined", "default", "application", "test", "test application", "app"]);

const MAX_NAME = 60;

function known(name: string): string | null {
  return KNOWN_TOOLS.find(([, re]) => re.test(name))?.[0] ?? null;
}

/** Control and format characters (right-to-left overrides, zero-width spaces…) removed, spaces collapsed; placeholders dropped. */
function cleanName(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\p{C}/gu, "").replace(/\s+/g, " ").trim();
  if (!/\p{L}/u.test(text) || PLACEHOLDERS.has(text.toLowerCase())) return null;
  return text;
}

/** A quoted name must fit in full and cannot close its quotation or reveal a path. */
function displayName(name: string): boolean {
  return name.length <= MAX_NAME && !/[“”"<>/\\]|\.ifc(?:zip|xml)?$/iu.test(name);
}

/**
 * The program that wrote the file, or null when the file doesn't say or names
 * more than one (a federated file). A known program gets its usual name; an
 * application the list doesn't know is named as the file names it (shown in
 * quotes by `linkedPropertiesAdvice`). The header counts only for a known
 * program.
 */
export function ifcAuthoringTool(evidence: IfcAuthoringEvidence): string | null {
  let application: string | null = null;
  for (const raw of evidence.applications ?? []) {
    // Bound work on untrusted metadata before Unicode normalization. Don't
    // silently discard an unreadable row and name a different program instead.
    if (raw && raw.length > 255) return null;
    const name = cleanName(raw);
    if (!name) continue;
    const tool = known(name) ?? name;
    if (!displayName(tool) || (application && application.toLowerCase() !== tool.toLowerCase())) return null;
    application = tool;
  }
  if (application) return application;
  const raw = evidence.originatingSystem;
  if (!raw || raw.length > 255) return null;
  const system = cleanName(raw);
  if (!system) return null;
  return REVIT_EXPORTER.test(system) ? "Revit" : known(system);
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
      body: "Export it again from Revit to see type and instance values here.",
    };
  }
  const name = tool && tool.length <= 255 ? cleanName(tool) : null;
  const from =
    name === null || !displayName(name) ? "the program that made it"
    : KNOWN_IFC_AUTHORING_TOOLS.includes(name) ? name
    : `the program that made it (the file names it “${name}”)`;
  return {
    title: "No properties on this element",
    body: `Export it again from ${from}, with property sets included, to see type and instance values here.`,
  };
}
