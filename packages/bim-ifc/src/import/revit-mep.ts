import type { ImportGroup, ParamValue } from "@permitzip/bim-kernel";

/**
 * What Revit writes on each pipe, duct and fitting in its own property sets, read where the IFC objects for it are
 * missing. Revit's IFC2X3 export often writes no system (no IfcDistributionSystem, no IfcRelAssignsToGroup) and no
 * material association for a run, but every piece carries the system it is in and the pipe's material as plain
 * properties: "System Name" and "System Classification" (an older export: "System Type") in its "Mechanical" set
 * ("PSet_Revit_Mechanical"), and "Material" there or in its type's ("PSet_Revit_Type_Mechanical").
 */

type Property = { readonly set: string; readonly name: string; readonly value: ParamValue };
type Sets = Readonly<Record<string, Readonly<Record<string, ParamValue>>>>;

const MECHANICAL_SET = /^(?:PSet_Revit_)?(?:Type_)?Mechanical$/i;
/** Revit's word for a piece that is in no system. */
const NO_SYSTEM = /^(?:undefined|none|)$/i;
/** Revit names a system type after its kind: "Piping System: Sanitary 1", "Duct System: Supply Air". */
const SYSTEM_TYPE_PREFIX = /^(?:piping|duct)\s+system\s*:\s*/i;

/** The words a group made from these properties is said to come from, for the import report. */
export const REVIT_SYSTEM_WORDS = "the system name its pieces carry in their Revit property sets";

function text(sets: Sets, key: string): string | null {
  for (const [set, values] of Object.entries(sets)) {
    if (!MECHANICAL_SET.test(set)) continue;
    const v = values[key];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return null;
}

/** The system a piece's Revit properties put it in: its name and its classification. Null when they put it in none, or in more than one. */
export function revitSystemOf(sets: Sets): { readonly name: string; readonly classification: string } | null {
  const named = text(sets, "System Name");
  const typeWords = text(sets, "System Type")?.replace(SYSTEM_TYPE_PREFIX, "") ?? null;
  // An older export has no classification: its "System Type" is the classification.
  const classification = text(sets, "System Classification") ?? typeWords;
  if (classification === null || NO_SYSTEM.test(classification)) return null;
  const name = named && !NO_SYSTEM.test(named) ? named : classification;
  // Equipment in several systems lists them all, joined by commas: no one system to put it in.
  if (name.includes(",") || classification.includes(",")) return null;
  return { name, classification };
}

/** The made-up group's id: not an IFC GlobalId (a space can't be in one), so it never stands for one on export. */
export function revitSystemKey(system: { readonly name: string; readonly classification: string }): string {
  return `revit system: ${system.classification} / ${system.name}`;
}

/** A group for a system the file has no object for, made from what its members' Revit properties name. */
export function revitSystemGroup(system: { readonly name: string; readonly classification: string }, memberIds: readonly string[]): ImportGroup {
  return { sourceId: revitSystemKey(system), entity: "IfcDistributionSystem", name: system.name, predefinedType: null, objectType: system.classification, memberIds, madeFrom: REVIT_SYSTEM_WORDS };
}

/**
 * Specific material words only. "Plastic" alone does not identify a polymer, even with a schedule.
 * Keep unrecognized names for the active catalog to resolve or report as unmatched.
 */
const PIPE_MATERIALS: Readonly<Record<string, string>> = {
  pvc: "pvc",
  cpvc: "cpvc",
  abs: "abs",
  pex: "pex",
  copper: "copper",
  "carbon steel": "steel",
  steel: "steel",
  "black steel": "black_steel",
  galvanized: "galvanized",
  "galvanized steel": "galvanized",
  "cast iron": "cast_iron",
};

/** Compare all material observations before property sets are flattened. As for sizes,
 * undefined means absent and null means a conflict. A generic plastic label cannot identify a polymer. */
export function revitPipeMaterialOf(values: readonly Property[]): { readonly material: string | null; readonly words: string } | null | undefined {
  let first: { material: string | null; words: string } | undefined;
  let identity: string | undefined;
  for (const { set, name, value } of values) {
    if (name !== "Material" || !MECHANICAL_SET.test(set) || typeof value !== "string") continue;
    const words = value.trim();
    if (!words || /^(?:material|n\/a|<by category>)$/i.test(words)) continue;
    const key = words.toLowerCase().replace(/\s+/g, " ");
    const material = Object.hasOwn(PIPE_MATERIALS, key) ? PIPE_MATERIALS[key] ?? null : null;
    const current = material ?? key;
    if (identity !== undefined && current !== identity) return null;
    identity = current;
    first ??= { material, words };
  }
  return first;
}

/** Where a straight run piece's length is stated: the standard base quantities, then Revit's own dimensions. */
const RUN_LENGTH_SETS = [/^Qto_(?:Pipe|Duct)SegmentBaseQuantities$/, /^(?:PSet_Revit_)?Dimensions$/i];

/**
 * The length the file states for a straight run piece, mm, from its lengths whose unit the reader settled (metres,
 * by set and property): a standard base quantity's "Length", else Revit's "Length" in its "Dimensions" set. Absent:
 * neither says.
 */
export function statedRunLengthMm(lengths: Readonly<Record<string, Readonly<Record<string, number>>>> | undefined): number | undefined {
  if (!lengths) return undefined;
  for (const set of RUN_LENGTH_SETS) {
    for (const [name, values] of Object.entries(lengths)) {
      const m = set.test(name) ? values.Length : undefined;
      if (typeof m === "number" && Number.isFinite(m) && m > 0) return Number((m * 1000).toPrecision(12));
    }
  }
  return undefined;
}

const SIZE_SET = /^(?:PSet_Revit_)?Dimensions$/i;
/** Revit's DN or inch label. Decimal and fractional inches must agree before a body is matched by OD. */
const SIZE_LABEL = /^\s*(?:(\d+(?:\.\d+)?)\s*mm|(?:(\d*\.\d+|\d+)|(?:(\d+)\s+)?(\d+)\/(\d+))\s*["″])\s*(?:[øØ⌀]|\\X\\F8|\\X\\D8|\\X2\\(?:00F8|00D8|2300)\\X0\\)?\s*$/;
/** The nominal pipe size, inches, of each metric DN a Revit metric project names it by. */
const DN_INCHES: Readonly<Record<string, number>> = {
  6: 1 / 8, 8: 1 / 4, 10: 3 / 8, 15: 1 / 2, 20: 3 / 4, 25: 1, 32: 1.25, 40: 1.5, 50: 2, 65: 2.5, 80: 3, 90: 3.5,
  100: 4, 125: 5, 150: 6, 200: 8, 250: 10, 300: 12, 350: 14, 400: 16,
};

/**
 * Compare every recognized label before property sets with identical names are collapsed.
 * Undefined means no readable size. Null means the labels disagree, so OD cannot settle the size.
 */
export function revitNominalMm(values: readonly Property[]): number | null | undefined {
  let nominal: number | undefined;
  for (const { set, name, value: label } of values) {
    if (name !== "Size" || !SIZE_SET.test(set)) continue;
    const m = typeof label === "string" ? SIZE_LABEL.exec(label) : null;
    if (!m) continue;
    const inches = m[1] !== undefined ? DN_INCHES[Number(m[1])]
      : m[2] !== undefined ? Number(m[2])
      : Number(m[3] ?? 0) + Number(m[4]) / Number(m[5]);
    if (inches === undefined || inches <= 0 || !Number.isFinite(inches * 25.4)) continue;
    const mm = Number((inches * 25.4).toPrecision(15));
    if (nominal !== undefined && nominal !== mm) return null;
    nominal = mm;
  }
  return nominal;
}
