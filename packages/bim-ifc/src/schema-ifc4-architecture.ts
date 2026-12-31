import { angleBetween, connectorAccepts, cutWallReason, dist3, linksOf, portInfo, resolveConnectors, sameSize, wallCutsOf, type BimElement, type PartInstance, type PartTypeElement, type PortRef, type RunSize, distance, openingPosition, openingSillMm, wallLength, type ModelState } from "@permitzip/bim-kernel";
import { IFC_LABEL_MAX } from "./labels";
import type { StepEntity, StepGraph, StepHeader, StepValue } from "./step";

export const IFC4_ARCHITECTURE_SCHEMA = "IFC4" as const;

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
  // Placed air equipment and its type (#2333).
  IFCAIRTERMINAL: 9, IFCAIRTERMINALTYPE: 10, IFCUNITARYEQUIPMENT: 9, IFCUNITARYEQUIPMENTTYPE: 10,
  IFCARBITRARYCLOSEDPROFILEDEF: 3, IFCAXIS2PLACEMENT2D: 2, IFCAXIS2PLACEMENT3D: 3, IFCBUILDING: 12, IFCBUILDINGSTOREY: 10,
  // An open data tray and an enclosed busway envelope with their bends (#2333).
  IFCCABLECARRIERFITTING: 9, IFCCABLECARRIERSEGMENT: 9, IFCCABLEFITTING: 9, IFCCABLESEGMENT: 9,
  // A window's panes and frame carry their look.
  IFCCOLOURRGB: 4, IFCSTYLEDITEM: 3, IFCSURFACESTYLE: 3, IFCSURFACESTYLESHADING: 2,
  IFCCARTESIANPOINT: 1, IFCCARTESIANPOINTLIST3D: 1, IFCCIRCLEPROFILEDEF: 4, IFCDIRECTION: 1,
  // Classification codes a person stored (#2145).
  IFCCLASSIFICATION: 7, IFCCLASSIFICATIONREFERENCE: 6, IFCRELASSOCIATESCLASSIFICATION: 6,
  IFCDISTRIBUTIONPORT: 10, IFCDISTRIBUTIONSYSTEM: 7, IFCDOOR: 13, IFCDUCTFITTING: 9, IFCDUCTSEGMENT: 9, IFCEXTRUDEDAREASOLID: 4,
  IFCGEOGRAPHICELEMENT: 9,
  IFCGEOMETRICREPRESENTATIONCONTEXT: 6, IFCGEOMETRICREPRESENTATIONSUBCONTEXT: 10, IFCGROUP: 5,
  IFCLOCALPLACEMENT: 2, IFCMAPCONVERSION: 8, IFCMATERIAL: 3, IFCOPENINGELEMENT: 9, IFCPIPEFITTING: 9, IFCPIPESEGMENT: 9, IFCPOLYLINE: 1, IFCPRODUCTDEFINITIONSHAPE: 3,
  IFCPROJECT: 9, IFCPROJECTEDCRS: 7, IFCPROPERTYSET: 5, IFCPROPERTYSINGLEVALUE: 4, IFCRECTANGLEPROFILEDEF: 5,
  IFCRELAGGREGATES: 6, IFCRELASSIGNSTOGROUP: 7, IFCRELASSOCIATESMATERIAL: 6, IFCRELCONNECTSPORTS: 7, IFCRELCONTAINEDINSPATIALSTRUCTURE: 6,
  IFCRELDEFINESBYPROPERTIES: 6, IFCRELDEFINESBYTYPE: 6, IFCRELFILLSELEMENT: 6, IFCRELNESTS: 6, IFCRELVOIDSELEMENT: 6,
  IFCSIUNIT: 4, IFCSHAPEREPRESENTATION: 4, IFCSITE: 14, IFCTRIANGULATEDFACESET: 5, IFCUNITASSIGNMENT: 1,
  IFCWALL: 9, IFCWALLTYPE: 10, IFCWINDOW: 13,
};

// Selected subset of the target enumerations, not the 4.3 writer's enums.
const DOOR_OPERATIONS = new Set(["SINGLE_SWING_LEFT", "SINGLE_SWING_RIGHT", "DOUBLE_DOOR_SINGLE_SWING", "DOUBLE_SWING_LEFT", "DOUBLE_SWING_RIGHT", "DOUBLE_DOOR_DOUBLE_SWING",
  "SLIDING_TO_LEFT", "SLIDING_TO_RIGHT", "DOUBLE_DOOR_SLIDING", "FOLDING_TO_LEFT", "FOLDING_TO_RIGHT", "DOUBLE_DOOR_FOLDING", "REVOLVING", "ROLLINGUP", "SWING_FIXED_LEFT", "SWING_FIXED_RIGHT", "NOTDEFINED"]);
const WINDOW_PARTITIONS = new Set(["SINGLE_PANEL", "DOUBLE_PANEL_VERTICAL", "DOUBLE_PANEL_HORIZONTAL", "TRIPLE_PANEL_VERTICAL", "TRIPLE_PANEL_BOTTOM", "TRIPLE_PANEL_TOP", "TRIPLE_PANEL_LEFT", "TRIPLE_PANEL_RIGHT", "TRIPLE_PANEL_HORIZONTAL", "NOTDEFINED"]);
const DATA_TYPES = new Set(["IFCBOOLEAN", "IFCLABEL", "IFCREAL", "IFCLENGTHMEASURE", "IFCNONNEGATIVELENGTHMEASURE", "IFCPOSITIVELENGTHMEASURE", "IFCRATIOMEASURE"]);
const NON_PRODUCT = new Set(["determination", "organization", "sheet", "sheet_set", "view", "viewport", "drawing_item", "view_template", "ifc_import"]);
const COMMON_FIELDS = ["architecture.is_external", "mark"];
const OPENING_FIELDS = ["opening.sill_mm"];

const SERVICE_TYPES: ReadonlyMap<string, { readonly domain: string; readonly predefinedType: string }> = new Map([
  ["supply_air", { domain: "duct", predefinedType: "AIRCONDITIONING" }],
  ["heating_water_supply", { domain: "pipe", predefinedType: "HEATING" }],
  ["civil.storm", { domain: "pipe", predefinedType: "STORMWATER" }],
  ["electrical.data_tray", { domain: "profile", predefinedType: "DATA" }],
  ["electrical.busway_path", { domain: "profile", predefinedType: "ELECTRICAL" }],
]);
// Each profile path, as the electrical pack registers it: its straight and bend entities, its port kind and its bend family.
// The tray is an open section with a wall thickness. The busway is a closed coordination envelope, not a product.
const PROFILE_PATHS: ReadonlyMap<string, { readonly open: boolean; readonly segment: string; readonly segmentType: string; readonly bend: string; readonly bendType: string; readonly port: string; readonly family: string }> = new Map([
  ["electrical.data_tray", { open: true, segment: "IFCCABLECARRIERSEGMENT", segmentType: "CABLETRAYSEGMENT", bend: "IFCCABLECARRIERFITTING", bendType: "BEND", port: "CABLECARRIER", family: "profile.data_tray.bend" }],
  ["electrical.busway_path", { open: false, segment: "IFCCABLESEGMENT", segmentType: "BUSBARSEGMENT", bend: "IFCCABLEFITTING", bendType: "USERDEFINED", port: "CABLE", family: "profile.busway.bend" }],
]);
// Placed equipment: a plain box body, joined only to supply air ducts in this profile.
const EQUIPMENT_CLASSES: ReadonlyMap<string, { readonly entity: string; readonly predefined: ReadonlySet<string> }> = new Map([
  ["air_terminal", { entity: "IFCAIRTERMINAL", predefined: new Set(["DIFFUSER", "GRILLE", "LOUVRE", "REGISTER", "USERDEFINED", "NOTDEFINED"]) }],
  ["mechanical_equipment", { entity: "IFCUNITARYEQUIPMENT", predefined: new Set(["AIRHANDLER", "AIRCONDITIONINGUNIT", "DEHUMIDIFIER", "SPLITSYSTEM", "ROOFTOPUNIT", "USERDEFINED", "NOTDEFINED"]) }],
]);
const PORT_FLOW = new Set(["SOURCE", "SINK", "SOURCEANDSINK", "NOTDEFINED"]);
const PORT_TYPES = new Set(["DUCT", "PIPE", ...[...PROFILE_PATHS.values()].map(({ port }) => port)]);
const PORT_SYSTEMS = new Set([...SERVICE_TYPES.values()].map(({ predefinedType }) => predefinedType));
const finiteNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const positiveNumber = (v: unknown): v is number => finiteNumber(v) && v > 0;
const UNIT = (v: readonly number[]) => Math.hypot(...v);

function equipmentType(model: ModelState, part: PartInstance): PartTypeElement {
  const type = model.elements[part.typeId];
  return type?.kind === "part_type" ? type : reject(`${part.id} has no saved equipment type.`);
}

function checkEquipmentType(el: PartTypeElement): void {
  const def = el.definition;
  checkLabel(`${el.id} type name`, def.typeName);
  checkLabel(`${el.id} family name`, def.familyName);
  if (!EQUIPMENT_CLASSES.has(def.category)) reject(`${el.id} is a ${def.category} type. This profile writes air terminals and mechanical equipment only.`);
  if (def.scheduleKey !== undefined || Object.keys(def.curves ?? {}).length) {
    reject(`${el.id} has performance curves or an operating schedule outside this IFC4 profile.`);
  }
  if ((def.hosting !== undefined && def.hosting !== "free") || def.materials?.length || def.schematic
    || def.datumFrames?.length || def.interactions?.length || def.behaviors?.length) {
    reject(`${el.id} needs a freely placed box without custom materials, schematic, datum frames or interactive behavior.`);
  }
  const [body] = def.geometry;
  if (def.model || def.visualAsset || def.geometry.length !== 1 || body?.kind !== "box" || def.typeParams.length || def.instanceParams.length
    || Object.keys(def.typeValues).length || def.positions?.length || def.clearances?.length || def.sections?.length || def.sectionLinks?.length) {
    reject(`${el.id} needs one plain box body and no parameters, positions, clearances or sections in this profile.`);
  }
  if (!def.connectors.length || new Set(def.connectors.map((c) => c.id)).size !== def.connectors.length) reject(`${el.id} needs distinct connectors.`);
  for (const c of def.connectors) {
    checkLabel(`${el.id} connector label`, c.label);
    const cross = c.widthAxis;
    const plain = finiteNumber(c.position[0]) && finiteNumber(c.position[1]) && finiteNumber(c.position[2]) && c.direction.every(Number.isFinite) && UNIT(c.direction) > 0;
    const sized = c.shape === "round" ? positiveNumber(c.diameter) && c.width === undefined && c.height === undefined && cross === undefined
      : c.shape === "rect" && positiveNumber(c.width) && positiveNumber(c.height) && c.diameter === undefined;
    const square = !cross || (UNIT(cross) > 0 && Math.abs(cross[0] * c.direction[0] + cross[1] * c.direction[1] + cross[2] * c.direction[2]) <= 1e-8 * UNIT(cross) * UNIT(c.direction));
    if (c.domain !== "duct" || c.systemKind !== "supply_air" || !plain || !sized || !square || (c.flow !== undefined && c.flow !== 0)
      || c.endType || c.intake || c.values || c.voltage !== undefined || c.poles !== undefined || c.loadClass || c.continuous !== undefined || c.motorHp !== undefined) {
      reject(`${el.id}/${c.id} is not a fixed supply air duct opening with its size in this profile.`);
    }
  }
}

function checkEquipment(model: ModelState, el: PartInstance, onStorey: (name: string | undefined) => string | false | undefined): void {
  checkLabel(`${el.id} mark`, el.mark);
  equipmentType(model, el);
  const levelOk = model.elements[el.levelId]?.kind === "level" && onStorey(el.partition?.level) === el.levelId;
  if (!levelOk || el.planned || el.host || el.planeId || el.mount || el.curbMm !== undefined || el.positionId || el.intakes || el.clearances
    || el.straightSlider || el.supportedRunId || el.castInId || el.connectorDispositions || Object.keys(el.values ?? {}).length
    || Object.keys(el.served ?? {}).length || el.feeds?.length || ![el.position.x, el.position.y, el.offsetMm, el.rotationDeg].every(Number.isFinite)) {
    reject(`${el.id} is not freely placed equipment on a named storey, without mounting, hosts, values or served links.`);
  }
  const joints = linksOf(el);
  if (!joints.length) reject(`${el.id} has no joint with a supply duct, so its system membership cannot be established.`);
  for (const [port, other] of joints) checkJoint(model, el, port, other);
}

/** One joint, from either side: reciprocal, coincident, opposed, on one storey, and the same size and service. */
function checkJoint(model: ModelState, el: PartInstance | Extract<BimElement, { kind: "run_segment" | "run_fitting" }>, port: string, other: PortRef): void {
  const peer = model.elements[other.elementId];
  const a = portInfo(model.elements, { elementId: el.id, port });
  const b = portInfo(model.elements, other);
  const broken = () => reject(`${el.id}/${port} is not a reciprocal, coincident and opposed same-size joint on this service and storey.`);
  if ((peer?.kind !== "run_segment" && peer?.kind !== "run_fitting" && peer?.kind !== "part") || peer.id === el.id || peer.levelId !== el.levelId
    || !a || !b || b.link?.elementId !== el.id || b.link.port !== port
    || !(dist3(a.position, b.position) <= 0.01) || !(angleBetween(a.direction, b.direction) >= 179)) return broken();
  if (el.kind !== "part" && peer.kind !== "part") {
    if (peer.systemId !== el.systemId || !a.size || !b.size || !sameSize(a.size, b.size)) broken();
    return;
  }
  // Equipment joins a duct run here. Two parts joined to each other carry no service of their own.
  if (el.kind === "part" && peer.kind === "part") return reject(`${el.id}/${port} joins another part directly. This profile writes equipment joined to duct runs only.`);
  const part = el.kind === "part" ? el : peer.kind === "part" ? peer : broken();
  const run = el.kind === "part" ? peer : el;
  if (run.kind === "part") return broken();
  const connector = resolveConnectors(equipmentType(model, part).definition, part.values, el.kind === "part" ? port : other.port)[0];
  const runSize = el.kind === "part" ? b.size : a.size;
  const system = model.elements[run.systemId];
  if (!connector || !runSize || system?.kind !== "mep_system" || connector.domain !== run.domain || system.systemKind !== connector.systemKind || !connectorAccepts(connector, runSize)) broken();
}

const TERRAIN = "civil.grading_surface";
export const isIfc4Terrain = (kind: string) => kind === TERRAIN;
const terrainFaceCount = (row: BimElement): number => {
  const faces: unknown = Reflect.get(row, "faces");
  return Array.isArray(faces) ? faces.length : 0;
};
const TERRAIN_TYPE = new Set(["TERRAIN"]);
const BEND_TYPE = new Set(["BEND"]);
const PIPE_TYPES = new Set(["RIGIDSEGMENT", "CULVERT", "NOTDEFINED"]);
const OPENING_TYPES = new Set(["OPENING", "RECESS"]);
const bodyType = new Map([
  ["IFCWALL", "SweptSolid"], ["IFCDOOR", "SweptSolid"], ["IFCWINDOW", "SweptSolid"], ["IFCOPENINGELEMENT", "SweptSolid"],
  ["IFCDUCTSEGMENT", "SweptSolid"], ["IFCPIPESEGMENT", "SweptSolid"], ["IFCAIRTERMINAL", "SweptSolid"], ["IFCUNITARYEQUIPMENT", "SweptSolid"],
  ["IFCDUCTFITTING", "Tessellation"], ["IFCPIPEFITTING", "Tessellation"], ["IFCGEOGRAPHICELEMENT", "Tessellation"],
  ["IFCCABLECARRIERSEGMENT", "SweptSolid"], ["IFCCABLESEGMENT", "SweptSolid"], ["IFCCABLECARRIERFITTING", "Tessellation"], ["IFCCABLEFITTING", "Tessellation"],
]);
const validSize = (size: RunSize, domain: string, systemKind: string): boolean => {
  const positive = (v: number) => Number.isFinite(v) && v > 0;
  if (domain === "profile") {
    // An open tray keeps a wall thinner than its height and half its width. An enclosed envelope has no wall.
    const open = PROFILE_PATHS.get(systemKind)?.open;
    if (size.shape !== "rect" || !positive(size.width) || !positive(size.height) || open === undefined) return false;
    return open ? size.openWallMm !== undefined && positive(size.openWallMm) && size.openWallMm < size.height && 2 * size.openWallMm < size.width : size.openWallMm === undefined;
  }
  return domain === "duct"
    ? size.shape === "rect" ? size.openWallMm === undefined && positive(size.width) && positive(size.height) : size.shape === "round" && positive(size.diameter)
    : size.shape === "pipe" && positive(size.nominalMm);
};

function checkLabel(field: string, value: string | undefined): void {
  if (value !== undefined && value.length > IFC_LABEL_MAX) reject(`${field} exceeds the IFC label limit of ${IFC_LABEL_MAX} characters.`);
}

export function assertIfc4ArchitectureSource(model: ModelState, projectName: string, number: string | undefined, buildingName: string): void {
  checkLabel("Project name", projectName);
  checkLabel("Project number", number);
  checkLabel("Building name", buildingName);
  if (model.connections.length) reject("The native model carries non-architectural connections.");
  const rows = Object.values(model.elements);
  const routes = rows.filter((el) => el.kind === "run_segment" || el.kind === "run_fitting");
  const usedTypes = new Set(rows.flatMap((el) => el.kind === "part" ? [el.typeId] : []));
  const systemsInUse = new Set(routes.map((el) => el.systemId));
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
  if (!rows.some((el) => el.kind === "wall" || el.kind === "run_segment" || el.kind === "part" || isIfc4Terrain(el.kind))) reject("The bounded profile needs a wall on a named storey, a service run, equipment or terrain.");
  for (const el of rows) {
    if (el.kind === "site") {
      if (el.id !== "site" || el.location || el.climate || el.visualContext || el.designConditions?.length) reject(`${el.id} has site data beyond the local/shared transform and named metre CRS.`);
      const crs = el.crs;
      if (crs) {
        // IFC4 MapConversion scales all three axes. The site's grid factor only scales horizontal offsets.
        if (crs.gridScaleFactor !== undefined && crs.gridScaleFactor !== 1) {
          reject("IFC4 cannot represent a horizontal grid scale other than 1 without changing survey elevations. No survey coordinates were written.");
        }
        checkLabel("Coordinate reference system", crs.crsCode);
        checkLabel("Horizontal datum", crs.horizontalDatum);
        checkLabel("Vertical datum", crs.verticalDatum);
      }
      if (crs && (!crs.crsCode?.trim() || crs.linearUnit !== "m" || crs.benchmarks?.length)) {
        reject(`${el.id} needs a named metre CRS, a unit grid scale and no survey benchmark records for this IFC4 profile.`);
      }
      continue;
    }
    if (el.kind === "level" || NON_PRODUCT.has(el.kind)) continue;
    if (el.kind === "part_type") {
      if (!usedTypes.has(el.id)) reject(`${el.id} is an equipment type nothing in the model uses, so it would be lost from the file.`);
      checkEquipmentType(el);
      continue;
    }
    if (el.kind === "part") {
      checkEquipment(model, el, storey);
      continue;
    }
    if (el.kind === "mep_system") {
      checkLabel("Service name", el.name);
      if (!systemsInUse.has(el.id) || SERVICE_TYPES.get(el.systemKind)?.domain !== el.domain
        || el.design || el.fittingDefaults || el.coefficientTable || Object.keys(el.values ?? {}).length) reject(`${el.id} has an unsupported system kind, design settings or no in-scope run members.`);
      continue;
    }
    if (el.kind === "run_segment" || el.kind === "run_fitting") {
      const system = model.elements[el.systemId];
      if (system?.kind !== "mep_system" || system.domain !== el.domain || !SERVICE_TYPES.has(system.systemKind)
        || !byId.has(el.levelId) || storey(el.partition?.level) !== el.levelId || el.insulation) {
        reject(`${el.id} needs an in-scope service and storey, without insulation.`);
      }
      if (Object.keys(el.values ?? {}).length) reject(`${el.id} has custom service values outside this profile.`);
      const profile = PROFILE_PATHS.get(system?.kind === "mep_system" ? system.systemKind : "");
      const sized = (size: RunSize) => system?.kind === "mep_system" && validSize(size, el.domain, system.systemKind);
      if (el.kind === "run_segment") {
        if (profile && el.start.z !== el.end.z) reject(`${el.id} needs a level profile path. Tray and busway rises are outside this IFC4 profile.`);
        if (el.flex || el.branches.length || el.flow !== 0 || !sized(el.size)
          || !Number.isFinite(dist3(el.start, el.end)) || dist3(el.start, el.end) <= 0) {
          reject(`${el.id} is not a straight solid supported 2-port segment without branches, loads or custom values.`);
        }
      } else if (el.fittingType !== "elbow" || el.host || el.coefficientOverride || el.ports.length !== 2 ||
        new Set(el.ports.map((p) => p.id)).size !== 2 || !el.ports.every((p) => p.link && sized(p.size))) {
        reject(`${el.id} is not a supported two-port elbow joined at both ends.`);
      } else if (profile && (el.family !== profile.family || el.angleDeg !== 90)) {
        // Only the registered 90° plan bend has a body the writer knows how to draw for this path.
        reject(`${el.id} is not the registered 90° ${profile.open ? "tray" : "busway"} bend.`);
      }
      for (const [port, other] of linksOf(el)) checkJoint(model, el, port, other);
      continue;
    }
    if (isIfc4Terrain(el.kind)) {
      const levelId: unknown = Reflect.get(el, "levelId");
      if (typeof levelId !== "string" || storey(el.partition?.level) !== levelId || !byId.has(levelId) || Reflect.get(el, "classId") !== TERRAIN || terrainFaceCount(el) === 0) {
        reject(`${el.id} is not a supported native terrain surface on a named storey.`);
      }
      continue;
    }
    if (el.kind !== "wall" && el.kind !== "opening") {
      reject(`${el.id} (${el.kind}) is outside the wall, hosted door and hosted window profile and the supported service, equipment and terrain subsets.`);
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
      if (cut === "unread") reject(`${el.id} has a cut that can't be read, so the shape of the wall isn't known.`, "Remove that cut first, then export again.");
      for (const r of wallCutsOf(model.elements, el).recesses) checkLabel(`${el.id} recess`, r.id);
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
  const byHandle = new Map<number, StepEntity>();
  const products = new Map<string, number>();
  const systems = new Map<string, number>();
  const grouped = new Map<number, number[]>();
  const typed = new Map<number, StepEntity>();
  graph.each((entity, handle) => byHandle.set(handle, entity));
  const readRef = (val: StepValue | undefined) => val && "ref" in val ? val.ref : undefined;
  const deref = (val: StepValue | undefined) => byHandle.get(readRef(val) ?? 0);
  const readText = (val: StepValue | undefined) => val && "str" in val ? val.str : undefined;
  const readList = (val: StepValue | undefined) => val && "list" in val ? val.list : [];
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
  const requireEnum = (v: StepValue | undefined, choices: ReadonlySet<string>, name: string, optional = true) => {
    if (v === null && optional) return;
    if (!v || !("enum" in v) || !choices.has(v.enum)) reject(`${name} carries an enumeration not supported by the IFC4 profile.`);
  };
  graph.each(({ type, attrs }, handle) => {
    if (!Object.hasOwn(IFC4_ARITY, type) || attrs.length !== IFC4_ARITY[type]) reject(`${type} has no supported IFC4 attribute layout.`);
    counts.set(type, (counts.get(type) ?? 0) + 1);
    for (const v of attrs) checkValue(v, type);
    const body = bodyType.get(type);
    if (body) {
      const id = readText(attrs[0]) ?? reject(`${type} is missing its identity.`);
      if (!readRef(attrs[5])) reject(`${type} has no placement.`);
      const shape = deref(attrs[6]);
      const reps = readList(shape?.attrs[2]);
      if (shape?.type !== "IFCPRODUCTDEFINITIONSHAPE" || reps.length !== 1 || readText(deref(reps[0])?.attrs[2]) !== body) reject(`${type} has no supported ${body} body.`);
      products.set(id, handle);
    }
    if (type === "IFCDOOR") requireEnum(attrs[11], DOOR_OPERATIONS, type);
    if (type === "IFCWINDOW") requireEnum(attrs[11], WINDOW_PARTITIONS, type);
    if (type === "IFCOPENINGELEMENT") requireEnum(attrs[8], OPENING_TYPES, type);
    if (type === "IFCDISTRIBUTIONSYSTEM") systems.set(readText(attrs[0]) ?? "", handle);
    if (type === "IFCDISTRIBUTIONPORT") {
      if (!readRef(attrs[5])) reject("A service port has no placement.");
      requireEnum(attrs[7], PORT_FLOW, type);
      requireEnum(attrs[8], PORT_TYPES, type);
      requireEnum(attrs[9], PORT_SYSTEMS, type);
    }
    for (const cls of EQUIPMENT_CLASSES.values()) {
      if (type === cls.entity) requireEnum(attrs[8], cls.predefined, type);
      if (type === `${cls.entity}TYPE`) requireEnum(attrs[9], cls.predefined, type, false);
    }
    if (type === "IFCRELDEFINESBYTYPE") {
      const definition = deref(attrs[5]) ?? reject("An exported type relation names no type.");
      for (const product of readList(attrs[4])) {
        const target = readRef(product) ?? 0;
        if (typed.has(target)) reject("A product has more than one exported type.");
        typed.set(target, definition);
      }
    }
    if (type === "IFCGEOGRAPHICELEMENT") requireEnum(attrs[8], TERRAIN_TYPE, type, false);
    if (type === "IFCDUCTFITTING" || type === "IFCPIPEFITTING") requireEnum(attrs[8], BEND_TYPE, type, false);
    if (type === "IFCPIPESEGMENT") requireEnum(attrs[8], PIPE_TYPES, type);
    for (const path of PROFILE_PATHS.values()) {
      if (type === path.segment) requireEnum(attrs[8], new Set([path.segmentType]), type, false);
      if (type === path.bend) requireEnum(attrs[8], new Set([path.bendType]), type, false);
      // A user-defined bend says what it is in its object type.
      if (type === path.bend && path.bendType === "USERDEFINED" && !readText(attrs[4])?.trim()) reject(`${type} has no object type for its user-defined bend.`);
    }
    if (type === "IFCRELASSIGNSTOGROUP" && deref(attrs[6])?.type === "IFCDISTRIBUTIONSYSTEM") {
      const group = readRef(attrs[6]) ?? 0;
      if (grouped.has(group)) reject("A system has more than one exported membership record.");
      grouped.set(group, readList(attrs[4]).map((val) => readRef(val) ?? 0));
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
  const recesses = selected.reduce((sum, el) => sum + (el.kind === "wall" ? wallCutsOf(model.elements, el).recesses.length : 0), 0);
  total("IFCOPENINGELEMENT", openings + recesses);
  total("IFCRELVOIDSELEMENT", openings + recesses);
  total("IFCRELFILLSELEMENT", openings);
  const routes = selected.filter((el) => el.kind === "run_segment" || el.kind === "run_fitting");
  total("IFCDUCTSEGMENT", routes.filter((el) => el.kind === "run_segment" && el.domain === "duct").length);
  const kindOf = (el: BimElement & { readonly systemId: string }) => { const system = model.elements[el.systemId]; return system?.kind === "mep_system" ? system.systemKind : ""; };
  for (const [kind, path] of PROFILE_PATHS) {
    const members = routes.filter((el) => el.domain === "profile" && kindOf(el) === kind);
    total(path.segment, members.filter((el) => el.kind === "run_segment").length);
    total(path.bend, members.filter((el) => el.kind === "run_fitting").length);
  }
  total("IFCPIPESEGMENT", routes.filter((el) => el.kind === "run_segment" && el.domain === "pipe").length);
  total("IFCDUCTFITTING", routes.filter((el) => el.kind === "run_fitting" && el.domain === "duct").length);
  total("IFCPIPEFITTING", routes.filter((el) => el.kind === "run_fitting" && el.domain === "pipe").length);
  total("IFCGEOGRAPHICELEMENT", selected.filter((el) => isIfc4Terrain(el.kind)).length);
  total("IFCDISTRIBUTIONSYSTEM", selected.filter((el) => el.kind === "mep_system").length);
  const equipment = selected.filter((el) => el.kind === "part");
  const typeOf = (el: PartInstance) => equipmentType(model, el).definition;
  for (const [category, cls] of EQUIPMENT_CLASSES) {
    const placed = equipment.filter((el) => typeOf(el).category === category);
    total(cls.entity, placed.length);
    total(`${cls.entity}TYPE`, new Set(placed.map((el) => el.typeId)).size);
  }
  total("IFCDISTRIBUTIONPORT", routes.length * 2 + equipment.reduce((sum, el) => sum + typeOf(el).connectors.length, 0));
  total("IFCRELNESTS", routes.length + equipment.length);
  total("IFCRELCONNECTSPORTS", [...routes, ...equipment].reduce((sum, el) => sum + linksOf(el).length, 0) / 2);
  for (const [type, n] of expected) if ((counts.get(type) ?? 0) !== n) reject(`Expected ${n} ${type} records, found ${counts.get(type) ?? 0}.`);
  const nativeMembers = new Map<string, Set<number>>();
  const member = (systemId: string, ref: number) => {
    const members = nativeMembers.get(systemId);
    if (members) members.add(ref);
    else nativeMembers.set(systemId, new Set([ref]));
  };
  for (const el of routes) member(el.systemId, products.get(nativeIds[el.id] ?? "") ?? reject(`${el.id} is missing its exported product.`));
  for (const el of equipment) {
    const ref = products.get(nativeIds[el.id] ?? "") ?? reject(`${el.id} is missing its exported equipment.`);
    const definition = typeOf(el);
    const ifcType = typed.get(ref);
    if (ifcType?.type !== `${EQUIPMENT_CLASSES.get(definition.category)?.entity}TYPE` || readText(ifcType.attrs[2]) !== definition.typeName) reject(`${el.id} does not carry its own equipment type.`);
    // Equipment joined to a run is a member of that run's system.
    for (const [, other] of linksOf(el)) {
      const peer = model.elements[other.elementId];
      if (peer?.kind === "run_segment" || peer?.kind === "run_fitting") member(peer.systemId, ref);
    }
  }
  for (const el of selected) {
    if ((["wall", "opening", "level"].includes(el.kind) || isIfc4Terrain(el.kind)) && !Object.hasOwn(nativeIds, el.id)) reject(`${el.id} is missing from the exported IFC identity map.`);
    if (isIfc4Terrain(el.kind)) {
      const handle = products.get(nativeIds[el.id] ?? "") ?? 0;
      const entity = byHandle.get(handle);
      const reps = readList(deref(entity?.attrs[6])?.attrs[2]);
      const pieces = readList(deref(reps[0])?.attrs[3]);
      if (pieces.length !== terrainFaceCount(el) || pieces.some((ref) => {
        const faceSet = deref(ref);
        const closed = faceSet?.attrs[2];
        return faceSet?.type !== "IFCTRIANGULATEDFACESET" || !closed || !("bool" in closed) || !closed.bool;
      })) reject(`${el.id} does not carry one closed prism for each terrain triangle.`);
    }
    if (el.kind !== "mep_system") continue;
    const handle = systems.get(nativeIds[el.id] ?? "") ?? reject(`${el.id} is missing its exported system.`);
    const enumVal = byHandle.get(handle)?.attrs[6];
    if (!enumVal || !("enum" in enumVal) || enumVal.enum !== SERVICE_TYPES.get(el.systemKind)?.predefinedType) reject(`${el.id} has the wrong IFC4 service type.`);
    const actual = grouped.get(handle) ?? [];
    const wanted = nativeMembers.get(el.id) ?? new Set<number>();
    if (actual.length !== wanted.size || new Set(actual).size !== actual.length || actual.some((ref) => !wanted.has(ref))) {
      reject(`${el.id} does not carry its exact native run and equipment membership.`);
    }
  }
}
