/**
 * Which program wrote a linked IFC file, and what to tell a person who finds
 * an element of it with no properties. The advice names that program ("Export
 * it again from Archicad"), never Revit by default: a file from any other
 * tool would send the person to a program they don't use. When the file
 * doesn't say, the advice is neutral ("from the program that made it").
 *
 * The evidence is what the file states: the full name of each IfcApplication
 * it names (the owning application of its objects) and the strings of its
 * FILE_NAME header (originating system and preprocessor among them).
 */

export interface IfcAuthoringEvidence {
  /** `ApplicationFullName` of each IfcApplication in the file. */
  readonly applications?: readonly (string | null | undefined)[];
  /** The FILE_NAME header's strings, in any order. Read only for programs known by name. */
  readonly header?: readonly (string | null | undefined)[];
}

/** Programs known by name, with how their exports spell it. Revit's own IFC exporter signs the header "… Exporter 24.1.0.0 - Default UI". */
const KNOWN_TOOLS: readonly (readonly [string, RegExp])[] = [
  ["Revit", /\brevit\b|\bexporter\s+[\d.]+\s*-\s*(?:default|alternate)\s+ui\b/i],
  ["Archicad", /\barchicad\b/i],
  ["Tekla Structures", /\btekla\b/i],
  ["Vectorworks", /\bvectorworks\b/i],
  ["Allplan", /\ballplan\b/i],
  ["Bonsai", /\bbonsai\b|\bblenderbim\b/i],
  ["MutinyBIM", /\bmutinybim\b/i],
];

const MAX_NAME = 60;

function known(values: readonly string[]): string[] {
  return [...new Set(values.flatMap((v) => KNOWN_TOOLS.filter(([, re]) => re.test(v)).map(([name]) => name)))];
}

function clean(values: readonly (string | null | undefined)[] | undefined): string[] {
  return (values ?? []).map((v) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "")).filter((v) => /\p{L}/u.test(v));
}

/**
 * The program that wrote the file, or null when the file doesn't say or names
 * more than one (a federated file). A known program gets its usual name; an
 * application the list doesn't know is named as the file names it. Header
 * strings alone count only for a known program, since they also carry the
 * file's own name, its author and the like.
 */
export function ifcAuthoringTool(evidence: IfcAuthoringEvidence): string | null {
  const apps = [...new Set(clean(evidence.applications))];
  const fromApps = known(apps);
  if (fromApps.length === 1 && apps.every((a) => known([a]).length > 0)) return fromApps[0] ?? null;
  if (apps.length > 1) return null;
  if (apps.length === 1) return fromApps[0] ?? (apps[0] && apps[0].length <= MAX_NAME ? apps[0] : null);
  const fromHeader = known(clean(evidence.header));
  return fromHeader.length === 1 ? fromHeader[0] ?? null : null;
}

export interface LinkedPropertiesAdvice {
  readonly title: string;
  readonly body: string;
}

/** What the properties panel says about a linked element with no properties to show, for the program that wrote its file (null: unknown). */
export function linkedPropertiesAdvice(tool: string | null): LinkedPropertiesAdvice {
  if (tool === "Revit") {
    return {
      title: "No Revit parameters on this element",
      body: "This linked model was exported without its Revit parameters. Export it again from Revit to see type and instance values here.",
    };
  }
  const from = tool ? tool : "the program that made it";
  return {
    title: "No properties on this element",
    body: `This linked model was exported without its property sets. Export it again from ${from}, with property sets included, to see type and instance values here.`,
  };
}
