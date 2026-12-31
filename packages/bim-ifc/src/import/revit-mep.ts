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
  const type = word === undefined ? systemWord(inherited, "System Type") : word;
  // The same placeholder or list on both products is no evidence they share one system type.
  return type && !NO_SYSTEM.test(type) && !type.includes(",") ? type : null;
}

/** Whether a product's "System Classification" is stated, its own or its type's. Without one, `revitSystemOf` goes by its "System Type". */
export function revitClassificationStated(own: readonly Property[], inherited: readonly Property[]): boolean {
  return typeof (systemWord(own, "System Classification") ?? systemWord(inherited, "System Classification")) === "string";
}

/** A product whose own Revit properties name its system and that system's kind. */
export interface RevitSystemPiece {
  readonly sourceId: string;
  readonly system: { readonly name: string; readonly classification: string };
  /** `revitSystemTypeOf` */
  readonly systemType: string | null;
  /** `revitClassificationStated` */
  readonly classificationStated: boolean;
  /** Whether it is a pipe or duct, rather than something on one. */
  readonly run: boolean;
}

/**
 * Revit can class a fitting or valve otherwise than the pipes of its own system: a "Domestic Cold Water" elbow in a
 * system whose pipes all say "Domestic Hot Water". The pipes or ducts decide. Such a piece could move to their system
 * when its system name and system type are both theirs, and those of them that state a classification state one.
 *
 * It does move when the file joins it to them: pieces joined to each other that would move to one system are taken
 * together, and go when one of them is on a pipe or duct of that system and nothing else beside them is outside it.
 * Whatever else they join (a pipe of another system or of none, a part whose system isn't said) may come in joined to
 * them as they are, so then all of them stay. Answers each moved product's new classification.
 */
function systemsOfRuns(pieces: readonly RevitSystemPiece[], products: readonly ImportProduct[]): ReadonlyMap<string, string> {
  const nameAndType = ({ system, systemType }: RevitSystemPiece) => systemType === null ? null : JSON.stringify([system.name, systemType]);
  /** What the runs of each name and type say they carry; null when they disagree. */
  const stated = new Map<string, string | null>();
  for (const piece of pieces) {
    const at = nameAndType(piece);
    if (!piece.run || !piece.classificationStated || at === null) continue;
    const said = stated.get(at);
    stated.set(at, said === undefined || said === piece.system.classification ? piece.system.classification : null);
  }
  const would = new Map<string, string>();
  for (const piece of pieces) {
    const at = nameAndType(piece);
    const to = at === null ? null : stated.get(at) ?? null;
    if (to !== null && !piece.run && to !== piece.system.classification) would.set(piece.sourceId, to);
  }
  const moves = new Map<string, string>();
  if (would.size === 0) return moves;

  // Which of two products with one id is meant can't be told, nor whose a point is that two of them have.
  const seen = new Set<string>(), twice = new Set<string>();
  const ownerOf = new Map<string, string | null>();
  for (const p of products) {
    if (seen.has(p.sourceId)) twice.add(p.sourceId);
    seen.add(p.sourceId);
    for (const port of p.ports) ownerOf.set(port.id, ownerOf.has(port.id) ? null : p.sourceId);
  }
  /** What each product is joined to; null for something that can't be told. */
  const joined = new Map<string, Set<string | null>>();
  const join = (a: string, b: string | null) => joined.set(a, (joined.get(a) ?? new Set()).add(b));
  for (const p of products) for (const port of p.ports) for (const far of port.connectedTo) {
    const other = ownerOf.get(far) ?? null;
    join(p.sourceId, other);
    // The file can state a join from either side.
    if (other !== null) join(other, p.sourceId);
  }

  const pieceOf = new Map(pieces.map((piece) => [piece.sourceId, piece]));
  const walked = new Set<string>();
  for (const [first, to] of would) {
    const start = pieceOf.get(first);
    if (!start || walked.has(first)) continue;
    const target = revitSystemKey({ name: start.system.name, classification: to });
    const targetOf = (id: string) => {
      const classification = would.get(id), own = pieceOf.get(id);
      return own && classification !== undefined ? revitSystemKey({ name: own.system.name, classification }) : null;
    };
    walked.add(first);
    const group = [first];
    let onRun = false, stays = false;
    // The group grows as it is walked.
    for (const id of group) {
      if (twice.has(id)) stays = true;
      for (const other of joined.get(id) ?? []) {
        const beside = other === null || twice.has(other) ? undefined : pieceOf.get(other);
        if (!beside) stays = true;
        else if (targetOf(beside.sourceId) === target) {
          if (walked.has(beside.sourceId)) continue;
          walked.add(beside.sourceId);
          group.push(beside.sourceId);
        } else if (would.has(beside.sourceId) || revitSystemKey(beside.system) !== target) stays = true;
        else if (beside.run) onRun = true;
      }
    }
    if (onRun && !stays) for (const id of group) moves.set(id, to);
  }
  return moves;
}

/** The made-up group's id: not an IFC GlobalId (a space can't be in one), so it never stands for one on export. */
export function revitSystemKey(system: { readonly name: string; readonly classification: string }): string {
  return `revit system: ${system.classification} / ${system.name}`;
}

/** A group for a system the file has no object for, made from what its members' Revit properties name. */
function revitSystemGroup(system: { readonly name: string; readonly classification: string }, memberIds: readonly string[]): ImportGroup {
  return { sourceId: revitSystemKey(system), entity: "IfcDistributionSystem", name: system.name, predefinedType: null, objectType: system.classification, memberIds, madeFrom: REVIT_SYSTEM_WORDS };
}

/** The groups for the systems the pieces' own properties name. A piece `systemsOfRuns` moves is put in its new group in `products`. */
export function settleRevitSystems(pieces: readonly RevitSystemPiece[], products: ImportProduct[]): ImportGroup[] {
  const moves = systemsOfRuns(pieces, products);
  const made = new Map<string, { readonly system: RevitSystemPiece["system"]; readonly members: string[] }>();
  const rekeyed = new Map<string, { readonly from: string; readonly to: string }>();
  for (const { sourceId, system: own } of pieces) {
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
  own: readonly T[], inherited: readonly T[], lengthMetres: (value: T) => number | undefined, property: "Length" | "Diameter" = "Length",
): number | null | undefined {
  for (const set of RUN_LENGTH_SETS) {
    for (const values of [own, inherited]) {
      let length: number | undefined;
      for (const value of values) {
        if (value.name !== property || !set.test(value.set)) continue;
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

/** "Flex" or "flexible" as a word of its own, also written together with "duct": not a maker's name that starts with it. */
const FLEXIBLE_WORD = /(?<![\p{L}\p{N}])flex(?:ible)?(?:ducts?)?(?![\p{L}\p{N}])/iu;
/** Words that say the type is something else: a rigid or half-rigid duct, a fitting, or the short sleeve at a machine. */
const NOT_FLEXIBLE_RUN = /(?<!\p{L})(?:rigid|hard|stiff|semi\p{L}*|free|coated|conn(?:ectors?|ections?)?|couplings?|joints?|sleeves?|collars?|boots?|adapt[eo]rs?|transitions?|elbows?)(?!\p{L})/iu;
/** "Not flexible", "no flex", "non-flexible", "without flex". */
const DENIED = /(?<!\p{L})(?:non|not|no|without)[\s_-]*flex/iu;

/** Whether the name of a duct's type calls it flexible. Revit's IFC2X3 export says it nowhere else. */
export function namedFlexible(typeName: string | null): boolean {
  return typeName !== null && FLEXIBLE_WORD.test(typeName) && !NOT_FLEXIBLE_RUN.test(typeName) && !DENIED.test(typeName);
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

const DIAMETER_MARKS = new RegExp(DIAMETER_SUFFIX.source.slice(0, -1), "gi");

/**
 * The sizes written on a run or a fitting, mm as written: its `Size` label, which on a fitting has a part for each opening (`15 mmø-15 mmø`), and
 * a nominal diameter written as a length (`metres` reads one). What can't be read as a size is left out.
 */
export function writtenSizesMm<T extends Property>(values: readonly T[], metres: (value: T) => number | undefined): number[] {
  const out: number[] = [];
  for (const v of values) {
    if (!SIZE_SET.test(v.set)) continue;
    if (v.name === "Nominal Diameter") {
      const m = metres(v);
      if (m !== undefined && m > 0) out.push(m * 1000);
    }
    if (v.name !== "Size" || typeof v.value !== "string") continue;
    // A dash parts two sizes only after a whole one: the dash in 1-1/2" doesn't.
    for (const part of v.value.replace(DIAMETER_MARKS, "ø").split(/(?<=ø|mm|["″]|in\.?|DN\s*\d+)\s*-\s*/i)) {
      const size = part.replace(/ø/g, "").trim();
      const mm = /^(?:DN\s*(\d+)|(\d+(?:\.\d+)?)\s*mm)$/i.exec(size);
      const inches = mm ? null : nominalPipeInches(size);
      if (mm) out.push(Number(mm[1] ?? mm[2]));
      else if (inches !== null) out.push(inches * 25.4);
    }
  }
  return out;
}
