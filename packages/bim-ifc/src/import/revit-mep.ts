import { inchesOfDn, nominalPipeInches, pipeMaterialWordKey, type ImportGroup, type ImportProduct, type ParamValue } from "@permitzip/bim-kernel";

/**
 * What Revit writes on each pipe, duct and fitting in its own property sets, read where the IFC objects for it are
 * missing. Revit's IFC2X3 export often writes no system (no IfcDistributionSystem, no IfcRelAssignsToGroup) and no
 * material association for a run, but every piece carries the system it is in and the pipe's material as plain
 * properties: "System Name" and "System Classification" (an older export: "System Type") in its "Mechanical" set
 * ("PSet_Revit_Mechanical"), and "Material" there or in its type's ("PSet_Revit_Type_Mechanical").
 */

type Property = { readonly set: string; readonly name: string; readonly value: ParamValue };

const MECHANICAL_SET = /^(?:PSet_Revit_)?(?:Type_)?Mechanical$/i;
/** Revit's word for a piece that is in no system. */
const NO_SYSTEM = /^(?:undefined|none|)$/i;
/** Revit names a system type after its kind: "Piping System: Sanitary 1", "Duct System: Supply Air". */
const SYSTEM_TYPE_PREFIX = /^(?:piping|duct)\s+system\s*:\s*/i;

/** The words a group made from these properties is said to come from, for the import report. */
export const REVIT_SYSTEM_WORDS = "the system name its pieces carry in their Revit property sets";

/** A repeated property may appear under several set names. Compare peers before flattening them. */
function systemWord(properties: readonly Property[], key: string): string | null | undefined {
  let found: string | undefined;
  for (const { set, name, value } of properties) {
    if (name !== key || !MECHANICAL_SET.test(set) || typeof value !== "string") continue;
    const word = (key === "System Type" ? value.replace(SYSTEM_TYPE_PREFIX, "") : value).trim();
    if (!word) continue;
    if (found !== undefined && found !== word) return null;
    found = word;
  }
  return found;
}

/**
 * Read a product's system before its type's. A contradiction is distinct from an absent system, and so is a system
 * named without its kind: `classification` is then null, and nothing here says what to make of it.
 */
export function revitSystemOf(own: readonly Property[], inherited: readonly Property[]): { readonly name: string; readonly classification: string } | { readonly name: string; readonly classification: null } | "conflict" | null {
  const read = (key: string) => {
    const value = systemWord(own, key);
    return value === undefined ? systemWord(inherited, key) : value;
  };
  const named = read("System Name");
  const stated = read("System Classification");
  // An older export has no classification: its "System Type" is the classification.
  const classification = stated === undefined ? read("System Type") : stated;
  // Revit also lists multiple systems in one property. Even a list with no classification is
  // positive evidence against assigning a single neighbour's system or a catch-all.
  if (named === null || classification === null || named?.includes(",") || classification?.includes(",")) return "conflict";
  const name = named && !NO_SYSTEM.test(named) ? named : null;
  if (classification === undefined || NO_SYSTEM.test(classification)) return name === null ? null : { name, classification: null };
  return { name: name ?? classification, classification };
}

/** A product's "System Type" as Revit writes it, its own before its type's; null when it has none, or two that disagree. */
export function revitSystemTypeOf(own: readonly Property[], inherited: readonly Property[]): string | null {
  const word = systemWord(own, "System Type");
  return (word === undefined ? systemWord(inherited, "System Type") : word) ?? null;
}

/** A product whose own Revit properties name its system and that system's kind, or a run or fitting in no system of known kind. */
export interface RevitSystemPiece {
  readonly sourceId: string;
  /** Null: a run or fitting the file puts in none of known kind. It comes in in the system of what it joins. */
  readonly system: { readonly name: string; readonly classification: string } | null;
  /** `revitSystemTypeOf` */
  readonly systemType: string | null;
  /** Whether it is a pipe or duct, rather than something on one. */
  readonly run: boolean;
}

/**
 * Revit can class a fitting or valve otherwise than the pipes of its own system: a "Domestic Cold Water" elbow in a
 * system whose pipes all say "Domestic Hot Water". The pipes or ducts decide. A piece moves to their system when its
 * system name and system type are both theirs and they all state one classification, unless it is joined to something
 * that stays in the system it would leave (`keepJoined`). Answers the classification each moved piece's system has, by
 * the piece's `sourceId`.
 */
function systemsOfRuns(pieces: readonly RevitSystemPiece[], products: readonly ImportProduct[]): ReadonlyMap<string, string> {
  const nameAndType = ({ system, systemType }: RevitSystemPiece) => system === null || systemType === null ? null : JSON.stringify([system.name, systemType]);
  /** What the runs of each name and type say they carry; null when they disagree. */
  const stated = new Map<string, string | null>();
  for (const piece of pieces) {
    const at = nameAndType(piece);
    if (!piece.run || piece.system === null || at === null) continue;
    const said = stated.get(at);
    stated.set(at, said === undefined || said === piece.system.classification ? piece.system.classification : null);
  }
  const moves = new Map<string, string>();
  for (const piece of pieces) {
    const at = nameAndType(piece);
    const to = at === null ? null : stated.get(at) ?? null;
    if (to !== null && !piece.run && to !== piece.system?.classification) moves.set(piece.sourceId, to);
  }
  if (moves.size > 0) keepJoined(moves, pieces, products);
  return moves;
}

/**
 * Takes out of `moves` what would part pieces that come in joined without the move. Pieces that would leave one system
 * are taken with all they join: others that would leave it too, and runs and fittings in no system, which take theirs
 * from what they join. Such a group moves only when it all goes to one system and nothing it joins stays in the one it
 * leaves. Each group is walked once, so the order of the file doesn't count.
 */
function keepJoined(moves: Map<string, string>, pieces: readonly RevitSystemPiece[], products: readonly ImportProduct[]): void {
  const ownerOf = new Map(products.flatMap((p) => p.ports.map((port) => [port.id, p.sourceId] as const)));
  const joined = new Map<string, Set<string>>();
  const join = (a: string, b: string) => joined.set(a, (joined.get(a) ?? new Set()).add(b));
  for (const p of products) for (const port of p.ports) for (const far of port.connectedTo) {
    const other = ownerOf.get(far);
    if (other === undefined) continue;
    // The file can state a join from either side.
    join(p.sourceId, other);
    join(other, p.sourceId);
  }
  /** The system each piece's own words make; null for one in none. */
  const systemOf = new Map(pieces.map((piece) => [piece.sourceId, piece.system && revitSystemKey(piece.system)]));
  const target = new Map(moves);
  /** What each system's groups have taken in: a piece in no system can be in a group of more than one. */
  const walked = new Map<string, Set<string>>();
  for (const [first] of target) {
    const system = systemOf.get(first);
    if (!system) continue;
    const seen = walked.get(system) ?? new Set();
    walked.set(system, seen);
    if (seen.has(first)) continue;
    seen.add(first);
    const group = [first];
    const targets = new Set<string>();
    let held = false;
    // The group grows as it is walked.
    for (const id of group) {
      const to = target.get(id);
      if (to !== undefined) targets.add(to);
      for (const other of joined.get(id) ?? []) {
        const theirs = systemOf.get(other);
        if (theirs === system && !target.has(other)) held = true;
        else if ((theirs === system || theirs === null) && !seen.has(other)) {
          seen.add(other);
          group.push(other);
        }
      }
    }
    if (held || targets.size > 1) for (const id of group) moves.delete(id);
  }
}

/** The made-up group's id: not an IFC GlobalId (a space can't be in one), so it never stands for one on export. */
export function revitSystemKey(system: { readonly name: string; readonly classification: string }): string {
  return `revit system: ${system.classification} / ${system.name}`;
}

/** A group for a system the file has no object for, made from what its members' Revit properties name. */
export function revitSystemGroup(system: { readonly name: string; readonly classification: string }, memberIds: readonly string[]): ImportGroup {
  return { sourceId: revitSystemKey(system), entity: "IfcDistributionSystem", name: system.name, predefinedType: null, objectType: system.classification, memberIds, madeFrom: REVIT_SYSTEM_WORDS };
}

/** The groups for the systems the pieces' own properties name. A piece `systemsOfRuns` moves is put in its new group in `products`. */
export function settleRevitSystems(pieces: readonly RevitSystemPiece[], products: ImportProduct[]): ImportGroup[] {
  const moves = systemsOfRuns(pieces, products);
  const made = new Map<string, { readonly system: NonNullable<RevitSystemPiece["system"]>; readonly members: string[] }>();
  const rekeyed = new Map<string, { readonly from: string; readonly to: string }>();
  for (const { sourceId, system: own } of pieces) {
    if (own === null) continue;
    const classification = moves.get(sourceId);
    const system = classification === undefined ? own : { name: own.name, classification };
    const key = revitSystemKey(system);
    if (system !== own) rekeyed.set(sourceId, { from: revitSystemKey(own), to: key });
    const group = made.get(key) ?? { system, members: [] };
    group.members.push(sourceId);
    made.set(key, group);
  }
  for (const [i, p] of products.entries()) {
    const change = rekeyed.get(p.sourceId);
    if (change) products[i] = { ...p, groupIds: p.groupIds.map((id) => id === change.from ? change.to : id) };
  }
  return [...made.values()].map(({ system, members }) => revitSystemGroup(system, members));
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
    const key = pipeMaterialWordKey(words);
    const material = Object.hasOwn(PIPE_MATERIALS, key) ? PIPE_MATERIALS[key] ?? null : null;
    const current = material ?? key;
    if (identity !== undefined && current !== identity) return null;
    identity = current;
    first ??= { material, words };
  }
  return first;
}

/** Revit's IFC2X3 exporter repeats the occurrence length in several peer property sets. */
const RUN_LENGTH_SETS = [
  /^Qto_(?:Pipe|Duct)SegmentBaseQuantities$/,
  /^Pset_(?:FlowSegment(?:Pipe|Duct)Segment|(?:Pipe|Duct)SegmentTypeCommon)$/i,
  /^(?:PSet_Revit_)?Dimensions$/i,
];

/**
 * Compare peers before flattening sets. A standard base quantity outranks a Dimensions label,
 * and an occurrence overrides its type within the same source. Null means conflicting evidence,
 * not an absent length: the drawn extrusion axis is unsafe as a fallback in that case.
 */
export function statedRunLengthMm<T extends Pick<Property, "set" | "name">>(
  own: readonly T[], inherited: readonly T[], lengthMetres: (value: T) => number | undefined,
): number | null | undefined {
  for (const set of RUN_LENGTH_SETS) {
    for (const values of [own, inherited]) {
      let length: number | undefined;
      for (const value of values) {
        if (value.name !== "Length" || !set.test(value.set)) continue;
        const metres = lengthMetres(value);
        if (metres === undefined || metres <= 0) continue;
        const mm = Number((metres * 1000).toPrecision(12));
        if (length !== undefined && mm !== length) return null;
        length = mm;
      }
      if (length !== undefined) return length;
    }
  }
  return undefined;
}

const SIZE_SET = /^(?:PSet_Revit_)?Dimensions$/i;
/** Revit appends a diameter mark, sometimes escaped in the STEP file. */
const DIAMETER_SUFFIX = /(?:[øØ⌀]|\\X\\F8|\\X\\D8|\\X2\\(?:00F8|00D8|2300)\\X0\\)$/i;

/**
 * Compare every recognized label before property sets with identical names are collapsed.
 * Undefined means no readable size. Null means the labels disagree, so OD cannot settle the size.
 */
export function revitNominalMm(values: readonly Property[]): number | null | undefined {
  let nominal: number | undefined;
  for (const { set, name, value: label } of values) {
    if (name !== "Size" || !SIZE_SET.test(set)) continue;
    if (typeof label !== "string") continue;
    const size = label.trim().replace(DIAMETER_SUFFIX, "").trim();
    // Revit's Dimensions.Size also uses "15 mm" for DN15.
    const metric = /^(\d+(?:\.\d+)?)\s*mm$/i.exec(size);
    const inches = metric ? inchesOfDn(Number(metric[1])) : nominalPipeInches(size);
    if (inches === null) continue;
    const mm = Number((inches * 25.4).toPrecision(15));
    if (nominal !== undefined && nominal !== mm) return null;
    nominal = mm;
  }
  return nominal;
}
