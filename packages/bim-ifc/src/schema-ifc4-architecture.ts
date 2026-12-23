import { cutWallReason, distance, openingPosition, openingSillMm, wallLength, type ModelState } from "@permitzip/bim-kernel";
import type { StepGraph, StepHeader, StepValue } from "./step";

export const IFC4_ARCHITECTURE_SCHEMA = "IFC4" as const;
/** The shared IFC writer limits labels and identifiers to this length. */
export const IFC_LABEL_MAX = 255;

export class Ifc4ArchitectureRefusal extends Error {
  constructor(reason: string, readonly next = "Use IFC4X3_ADD2 for a full model.") {
    super(`IFC4 architecture export stopped: ${reason} No IFC4 file was written. ${next}`);
    this.name = "Ifc4ArchitectureRefusal";
  }
}

const reject = (reason: string, next?: string): never => { throw new Ifc4ArchitectureRefusal(reason, next); };

// The bounded product graph supported by this target. Counts are the entity
// slots, including inherited attributes, as checked on the IFC4 target schema.
// Unknown entities are refused even if the 4.3 writer could serialize them.
const IFC4_ARITY: Readonly<Record<string, number>> = {
  IFCAXIS2PLACEMENT2D: 2, IFCAXIS2PLACEMENT3D: 3, IFCBUILDING: 12, IFCBUILDINGSTOREY: 10,
  IFCCARTESIANPOINT: 1, IFCDIRECTION: 1, IFCDOOR: 13, IFCEXTRUDEDAREASOLID: 4,
  IFCGEOMETRICREPRESENTATIONCONTEXT: 6, IFCGEOMETRICREPRESENTATIONSUBCONTEXT: 10, IFCGROUP: 5,
  IFCLOCALPLACEMENT: 2, IFCMAPCONVERSION: 8, IFCOPENINGELEMENT: 9, IFCPRODUCTDEFINITIONSHAPE: 3,
  IFCPROJECT: 9, IFCPROJECTEDCRS: 7, IFCPROPERTYSET: 5, IFCPROPERTYSINGLEVALUE: 4, IFCRECTANGLEPROFILEDEF: 5,
  IFCRELAGGREGATES: 6, IFCRELASSIGNSTOGROUP: 7, IFCRELCONTAINEDINSPATIALSTRUCTURE: 6,
  IFCRELDEFINESBYPROPERTIES: 6, IFCRELDEFINESBYTYPE: 6, IFCRELFILLSELEMENT: 6, IFCRELVOIDSELEMENT: 6,
  IFCSIUNIT: 4, IFCSHAPEREPRESENTATION: 4, IFCSITE: 14, IFCUNITASSIGNMENT: 1,
  IFCWALL: 9, IFCWALLTYPE: 10, IFCWINDOW: 13,
};

// Selected subset of the target enumerations, not the 4.3 writer's enums.
const DOOR_OPERATIONS = new Set(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT", "DOUBLE_DOOR_SINGLE_SWING", "DOUBLE_SWING_LEFT", "DOUBLE_SWING_RIGHT", "DOUBLE_DOOR_DOUBLE_SWING",
  "SLIDING_TO_LEFT", "SLIDING_TO_RIGHT", "DOUBLE_DOOR_SLIDING", "FOLDING_TO_LEFT", "FOLDING_TO_RIGHT", "DOUBLE_DOOR_FOLDING", "REVOLVING", "ROLLINGUP", "SWING_FIXED_LEFT", "SWING_FIXED_RIGHT", "NOTDEFINED"]);
const WINDOW_PARTITIONS = new Set(["SINGLE_PANEL", "DOUBLE_PANEL_VERTICAL", "DOUBLE_PANEL_HORIZONTAL", "TRIPLE_PANEL_VERTICAL", "TRIPLE_PANEL_BOTTOM", "TRIPLE_PANEL_TOP", "TRIPLE_PANEL_LEFT", "TRIPLE_PANEL_RIGHT", "TRIPLE_PANEL_HORIZONTAL", "NOTDEFINED"]);
const DATA_TYPES = new Set(["IFCBOOLEAN", "IFCLABEL", "IFCREAL"]);
const NON_PRODUCT = new Set(["determination", "organization", "sheet", "view", "viewport", "drawing_item", "view_template"]);
const COMMON_FIELDS = ["architecture.is_external", "mark"];
const OPENING_FIELDS = ["opening.sill_mm"];

function checkLabel(field: string, value: string | undefined): void {
  if (value !== undefined && value.length > IFC_LABEL_MAX) reject(`${field} exceeds the IFC label limit of ${IFC_LABEL_MAX} characters.`);
}

export function assertIfc4ArchitectureSource(model: ModelState, projectName: string, number: string | undefined, buildingName: string): void {
  checkLabel("Project name", projectName);
  checkLabel("Project number", number);
  checkLabel("Building name", buildingName);
  if (model.connections.length) reject("The native model carries non-architectural connections.");
  const rows = Object.values(model.elements);
  const walls = rows.filter((el) => el.kind === "wall");
  const levels = rows.filter((el) => el.kind === "level");
  const byName = new Map(levels.map((el) => [el.name, el.id]));
  const byId = new Set<string>(levels.map((el) => el.id));
  if (byName.size !== levels.length || levels.some((level) => typeof level.name !== "string" || !level.name.trim() || !Number.isFinite(level.elevationMm))) {
    reject("Storeys must have unique nonempty names and finite elevations.");
  }
  for (const level of levels) {
    if (level.name.length > IFC_LABEL_MAX) {
      reject(`Storey ${level.id} cannot be written without truncating its name (maximum ${IFC_LABEL_MAX} characters).`);
    }
  }
  const storey = (name: string | undefined) => name && (byId.has(name) ? name : byName.get(name));
  if (walls.length === 0) reject("The bounded profile needs a wall on a named storey.");
  for (const el of rows) {
    if (el.kind === "site") {
      if (el.id !== "site" || el.crs || el.location || el.climate || el.visualContext || el.designConditions?.length) reject(`${el.id} has site data beyond the local/shared transform in this profile.`);
      continue;
    }
    if (el.kind === "level" || NON_PRODUCT.has(el.kind)) continue;
    if (el.kind !== "wall" && el.kind !== "opening") {
      reject(`${el.id} (${el.kind}) is outside the wall, hosted door and hosted window profile.`);
      continue;
    }
    const kind = el.kind === "wall" ? "wall" : el.openingType;
    if (kind !== "wall" && kind !== "door" && kind !== "window") reject(`${el.id} has opening kind ${kind}, which this profile does not support.`);
    if (el.typeId || (el.classId && el.classId !== `arch.${kind}`)) reject(`${el.id} uses a custom class or named type not supported by this profile.`);
    const levelId = storey(el.partition?.level);
    if (!levelId) reject(`${el.id} does not name an existing storey.`);
    // The writer prefers a direct levelId over the partition for placement and containment.
    if ("levelId" in el && el.levelId !== levelId) reject(`${el.id} names conflicting storeys. Check its level and partition.`);
    if (el.kind === "wall") {
      checkLabel(`${el.id} wall type`, el.wallType);
      const p = el.placement;
      if (el.bodyProfile?.length || (p && (p.kind !== "line" || p.startOffsetMm !== 0 || p.endOffsetMm !== 0 || p.lateral !== "center" || p.vertical !== "bottom"))) {
        reject(`${el.id} is not a straight, constant-height wall based at its storey.`);
      }
      const cut = cutWallReason(model.elements, el);
      // No IFC version holds a recess yet, so another one would write the wall whole without saying so.
      if (cut === "recess") reject(`${el.id} has a recess, and an IFC file would show the wall without it.`, "Remove the recess first, then export again.");
      if (cut === "unread") reject(`${el.id} has a cut that can't be read, so the shape of the wall isn't known.`, "Remove that cut first, then export again.");
      if (p?.kind === "line" && p.levelId !== levelId) reject(`${el.id} names different placement and containment storeys.`);
      // The STEP writer uses the wall endpoints. A conflicting saved placement would silently disappear.
      if (p?.kind === "line" && (!p.start || !p.end || !(distance(p.start, el.start) <= 0.1 && distance(p.end, el.end) <= 0.1))) {
        reject(`${el.id} has conflicting wall and placement endpoints.`);
      }
      if (![el.start.x, el.start.y, el.end.x, el.end.y, el.height, el.thickness].every(Number.isFinite)
        || el.height <= 0 || el.thickness <= 0 || (el.start.x === el.end.x && el.start.y === el.end.y)) reject(`${el.id} has no finite wall body.`);
    } else {
      checkLabel(`${el.id} opening mark`, el.mark);
      const host = model.elements[el.hostId];
      if (el.placement || host?.kind !== "wall" || storey(host.partition?.level) !== levelId) return reject(`${el.id} needs an ordinary wall host on its own storey.`);
      if (![el.position.x, el.position.y, el.offset, el.width, el.height].every(Number.isFinite) || el.width <= 0 || el.height <= 0) reject(`${el.id} has no finite opening body.`);
      // The writer places the fill at its saved centre but cuts the wall at its offset.
      // Imported plan coordinates can be rounded to 0.1 mm per axis.
      if (distance(el.position, openingPosition(host, el.offset)) > 0.1) reject(`${el.id} does not match its offset on the host line.`);
      if (el.offset < el.width / 2 || el.offset + el.width / 2 > wallLength(host) ||
          openingSillMm(el, model.elements) + el.height > host.height) reject(`${el.id} extends beyond the wall bounds.`);
    }
    const keys = new Set([...COMMON_FIELDS, ...(el.kind === "opening" ? OPENING_FIELDS : []),
      ...(kind === "door" ? ["architecture.door_operation"] : kind === "window" ? ["architecture.window_partitioning"] : [])]);
    const values = el.values ?? {};
    for (const key of Object.keys(values)) if (!keys.has(key)) reject(`${el.id} carries the unsupported field "${key}".`);
    const external = values["architecture.is_external"];
    const mark = values.mark;
    if ((external !== undefined && typeof external !== "boolean") || (mark !== undefined && typeof mark !== "string")) reject(`${el.id} has an unreadable external flag or mark.`);
    for (const key of OPENING_FIELDS) {
      const val = values[key];
      if (val !== undefined && (typeof val !== "number" || !Number.isFinite(val) || val < 0)) reject(`${el.id} has an unreadable ${key}.`);
    }
    const operation = values["architecture.door_operation"];
    if (operation !== undefined && (typeof operation !== "string" || !DOOR_OPERATIONS.has(operation))) reject(`${el.id} has door operation "${operation}" outside the IFC4 profile.`);
    const partition = values["architecture.window_partitioning"];
    if (partition !== undefined && (typeof partition !== "string" || !WINDOW_PARTITIONS.has(partition))) reject(`${el.id} has window partitioning "${partition}" outside the IFC4 profile.`);
  }
}

/** Validate the graph before the IFC4 serializer can see it. This is a writer profile, not an external schema validator. */
export function assertIfc4ArchitectureGraph(model: ModelState, graph: StepGraph, warnings: readonly string[], nativeIds: Readonly<Record<string, string>>, header: StepHeader): void {
  if (warnings.length) reject(warnings[0] ?? "The writer reported a lost record.");
  if (graph.missingReferences().length) reject("The graph has dangling references.");
  const counts = new Map<string, number>();
  const checkText = (text: string, name: string) => {
    // In Unicode mode a surrogate pair is one code point. Only unpaired units match.
    if (/[\uD800-\uDFFF]/u.test(text)) reject(`${name} contains an unpaired surrogate. Use valid Unicode text.`);
  };
  for (const text of [header.fileName, header.timeStamp, ...header.author, ...header.organization]) checkText(text, "FILE_NAME");
  const checkValue = (v: StepValue, name: string) => {
    if (v !== null && "str" in v) checkText(v.str, name);
    if (v !== null && "typed" in v) {
      if (!DATA_TYPES.has(v.typed)) reject(`${name} uses the unsupported IFC4 value type ${v.typed}.`);
      checkValue(v.value, name);
    }
    if (v !== null && "list" in v) v.list.forEach((part) => checkValue(part, name));
  };
  const requireEnum = (v: StepValue | undefined, choices: ReadonlySet<string>, name: string) => {
    if (v !== null && (v === undefined || !("enum" in v) || !choices.has(v.enum))) reject(`${name} carries an enumeration not supported by the IFC4 profile.`);
  };
  graph.each(({ type, attrs }) => {
    if (!Object.hasOwn(IFC4_ARITY, type) || attrs.length !== IFC4_ARITY[type]) reject(`${type} has no supported IFC4 attribute layout.`);
    counts.set(type, (counts.get(type) ?? 0) + 1);
    for (const v of attrs) checkValue(v, type);
    if (["IFCWALL", "IFCDOOR", "IFCWINDOW", "IFCOPENINGELEMENT"].includes(type) && (attrs[5] === null || attrs[6] === null)) reject(`${type} has no placement or solid body.`);
    if (type === "IFCDOOR") requireEnum(attrs[11], DOOR_OPERATIONS, type);
    if (type === "IFCWINDOW") requireEnum(attrs[11], WINDOW_PARTITIONS, type);
    if (type === "IFCSHAPEREPRESENTATION") {
      const representation = attrs[2];
      if (representation === undefined || representation === null || !("str" in representation) || representation.str !== "SweptSolid") reject("The IFC4 arrangement requires a swept solid for every body.");
    }
  });
  const selected = Object.values(model.elements);
  const expected = new Map<string, number>();
  const total = (type: string, n: number) => expected.set(type, n);
  total("IFCWALL", selected.filter((el) => el.kind === "wall").length);
  total("IFCDOOR", selected.filter((el) => el.kind === "opening" && el.openingType === "door").length);
  total("IFCWINDOW", selected.filter((el) => el.kind === "opening" && el.openingType === "window").length);
  total("IFCBUILDINGSTOREY", selected.filter((el) => el.kind === "level").length);
  const openings = (expected.get("IFCDOOR") ?? 0) + (expected.get("IFCWINDOW") ?? 0);
  for (const type of ["IFCOPENINGELEMENT", "IFCRELVOIDSELEMENT", "IFCRELFILLSELEMENT"]) total(type, openings);
  for (const [type, n] of expected) if ((counts.get(type) ?? 0) !== n) reject(`Expected ${n} ${type} records, found ${counts.get(type) ?? 0}.`);
  for (const el of selected) if (["wall", "opening", "level"].includes(el.kind) && !Object.hasOwn(nativeIds, el.id)) reject(`${el.id} is missing from the exported IFC identity map.`);
}
