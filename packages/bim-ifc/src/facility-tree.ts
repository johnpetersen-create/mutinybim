import type { ClassIndex, ImportStorey, Level, Registry } from "@permitzip/bim-kernel";
import { IFC_LABEL_MAX, str255 } from "./labels";
import type { Frame } from "./import/geometry";
import { apply } from "./import/geometry";
import type { ReadEntity, StepFile, StepToken } from "./read";
import { $, en, real, str, type StepGraph, type StepRef, type StepValue } from "./step";

/**
 * IFC 4.3 facility spatial hierarchy support (`IfcBridge`, `IfcBridgePart`,
 * `IfcRailway`, `IfcRoad`, `IfcMarineFacility`, `IfcFacility`). Tunnels are read-only.
 *
 * Isolated into its own module so upstream `read-products.ts` and `export.ts`
 * only need minimal hooks, keeping rebases against upstream clean and preserving
 * 100% byte-identical behavior for building models.
 */

export type IfcFacilityKind = "building" | "bridge" | "railway" | "road" | "tunnel" | "marine" | "facility";

export type IfcFacilityUsageType = "LONGITUDINAL" | "LATERAL" | "REGION" | "VERTICAL" | "USERDEFINED" | "NOTDEFINED";

export interface IfcFacilityPartSpec {
  readonly levelId: string;
  /** IFC4X3 PredefinedType (e.g., SUBSTRUCTURE, SUPERSTRUCTURE, ABUTMENT, PIER, DECK, FOUNDATION). */
  readonly predefinedType?: string;
  /** Required ObjectType for USERDEFINED classifications. */
  readonly objectType?: string;
  /** IFC4X3 IfcFacilityPart.UsageType (defaults to LATERAL for bridge parts). */
  readonly usageType?: IfcFacilityUsageType;
}

export interface IfcFacilityExportSpec {
  readonly kind: IfcFacilityKind;
  /** Optional facility PredefinedType (e.g., GIRDER, ARCHED, CANTILEVER, CULVERT). */
  readonly predefinedType?: string;
  /** Required ObjectType for USERDEFINED classifications. */
  readonly objectType?: string;
  /** Optional per-level mapping to IfcBridgePart / IfcFacilityPart predefined & usage types. */
  readonly parts?: readonly IfcFacilityPartSpec[];
}

/** Only occupied, facility-specific classes are evidence. Alignments, piles,
 * sensors and installed add-ons alone do not identify the model's facility.
 * Keep the building default for building projects with infrastructure objects. */
export function inferFacility(registry: Registry, index: ClassIndex): IfcFacilityExportSpec | undefined {
  let bridge = false;
  let railway = false;
  for (const cls of registry.listClasses()) {
    const hint = cls.ifc;
    if (!hint) continue;
    const { entity, predefinedType } = hint;
    const isBridge = (entity === "IfcColumn" && predefinedType === "PIERSTEM") ||
      (entity === "IfcBeam" && predefinedType === "GIRDER_SEGMENT");
    const isRailway = entity === "IfcRail" || entity === "IfcTrackElement" ||
      (entity === "IfcElementAssembly" && predefinedType === "TURNOUTPANEL");
    const isBuilding = entity === "IfcSpace" || entity === "IfcWall" || entity === "IfcWindow" ||
      entity === "IfcDoor" || entity === "IfcRoof" || entity === "IfcCurtainWall";
    if (!isBridge && !isRailway && !isBuilding) continue;
    if (!index.elementsOf(cls.id, { includeSubclasses: false }).length) continue;
    if (isBuilding) return undefined;
    bridge ||= isBridge;
    railway ||= isRailway;
  }
  if (bridge && railway) return { kind: "facility" };
  if (bridge) return { kind: "bridge" };
  if (railway) return { kind: "railway" };
  return undefined;
}

/** IFC 4.3 facility part entities that act like spatial containers / levels for infrastructure products. */
export const FACILITY_PART_STEP_TYPES = [
  "IFCBRIDGEPART",
  "IFCRAILWAYPART",
  "IFCROADPART",
  "IFCTUNNELPART",
  "IFCMARINEPART",
  "IFCFACILITYPARTCOMMON",
  "IFCFACILITYPART",
] as const;

/** IFC 4.3 top-level facility entities (peers of IfcBuilding under IfcSite). */
export const FACILITY_ROOT_STEP_TYPES = [
  "IFCBRIDGE",
  "IFCRAILWAY",
  "IFCROAD",
  "IFCTUNNEL",
  "IFCMARINEFACILITY",
  "IFCFACILITY",
] as const;

// buildingSMART IFC4X3_ADD2 facility enums. Use concrete parts only, even for a generic IfcFacility.
const FACILITY_ENTITIES = {
  bridge: ["IFCBRIDGE", "IFCBRIDGEPART"],
  railway: ["IFCRAILWAY", "IFCRAILWAYPART"],
  road: ["IFCROAD", "IFCROADPART"],
  marine: ["IFCMARINEFACILITY", "IFCMARINEPART"],
  facility: ["IFCFACILITY", "IFCFACILITYPARTCOMMON"],
} as const;
const FACILITY_USAGE = new Set("LATERAL LONGITUDINAL REGION VERTICAL USERDEFINED NOTDEFINED".split(" "));
const FACILITY_TYPES: Readonly<Record<string, ReadonlySet<string>>> = {
  IFCBRIDGE: new Set("ARCHED CABLE_STAYED CANTILEVER CULVERT FRAMEWORK GIRDER SUSPENSION TRUSS USERDEFINED NOTDEFINED".split(" ")),
  IFCRAILWAY: new Set("USERDEFINED NOTDEFINED".split(" ")),
  IFCROAD: new Set("USERDEFINED NOTDEFINED".split(" ")),
  IFCMARINEFACILITY: new Set("BARRIERBEACH BREAKWATER CANAL DRYDOCK FLOATINGDOCK HYDROLIFT JETTY LAUNCHRECOVERY MARINEDEFENCE NAVIGATIONALCHANNEL PORT QUAY REVETMENT SHIPLIFT SHIPLOCK SHIPYARD SLIPWAY WATERWAY WATERWAYSHIPLIFT USERDEFINED NOTDEFINED".split(" ")),
  IFCBRIDGEPART: new Set("ABUTMENT DECK DECK_SEGMENT FOUNDATION PIER PIER_SEGMENT PYLON SUBSTRUCTURE SUPERSTRUCTURE SURFACESTRUCTURE USERDEFINED NOTDEFINED".split(" ")),
  IFCRAILWAYPART: new Set("ABOVETRACK DILATIONTRACK LINESIDE LINESIDEPART PLAINTRACK SUBSTRUCTURE TRACK TRACKPART TURNOUTTRACK USERDEFINED NOTDEFINED".split(" ")),
  IFCROADPART: new Set("BICYCLECROSSING BUS_STOP CARRIAGEWAY CENTRALISLAND CENTRALRESERVE HARDSHOULDER INTERSECTION LAYBY PARKINGBAY PASSINGBAY PEDESTRIAN_CROSSING RAILWAYCROSSING REFUGEISLAND ROADSEGMENT ROADSIDE ROADSIDEPART ROADWAYPLATEAU ROUNDABOUT SHOULDER SIDEWALK SOFTSHOULDER TOLLPLAZA TRAFFICISLAND TRAFFICLANE USERDEFINED NOTDEFINED".split(" ")),
  IFCMARINEPART: new Set("ABOVEWATERLINE ANCHORAGE APPROACHCHANNEL BELOWWATERLINE BERTHINGSTRUCTURE CHAMBER CILL_LEVEL COPELEVEL CORE CREST GATEHEAD GUDINGSTRUCTURE HIGHWATERLINE LANDFIELD LEEWARDSIDE LOWWATERLINE MANUFACTURING NAVIGATIONALAREA PROTECTION SHIPTRANSFER STORAGEAREA VEHICLESERVICING WATERFIELD WEATHERSIDE USERDEFINED NOTDEFINED".split(" ")),
  IFCFACILITYPARTCOMMON: new Set("ABOVEGROUND BELOWGROUND JUNCTION LEVELCROSSING SEGMENT SUBSTRUCTURE SUPERSTRUCTURE TERMINAL USERDEFINED NOTDEFINED".split(" ")),
};

function entitiesFor(kind: Exclude<IfcFacilityKind, "building">) {
  if (kind === "tunnel") throw new Error("IFC4X3_ADD2 has no IfcTunnel or IfcTunnelPart. Choose a supported facility explicitly.");
  if (!Object.hasOwn(FACILITY_ENTITIES, kind)) throw new Error("Unknown IFC4X3_ADD2 facility kind: " + kind);
  return FACILITY_ENTITIES[kind];
}

function objectType(entity: string, label?: string): StepValue {
  if (label && label.length > IFC_LABEL_MAX) throw new Error(`${entity}.ObjectType exceeds the IFC label limit.`);
  return str255(label ?? "");
}

function classification(entity: string, spec: Pick<IfcFacilityExportSpec, "predefinedType" | "objectType"> | undefined, fallback = "NOTDEFINED") {
  const value = spec?.predefinedType?.toUpperCase() ?? fallback;
  if (!FACILITY_TYPES[entity]?.has(value)) throw new Error(`IFC4X3_ADD2 does not support ${entity}.PredefinedType ${value}.`);
  const label = spec?.objectType;
  if (value === "USERDEFINED" && !label?.trim()) throw new Error(`${entity} requires an ObjectType for USERDEFINED.`);
  return { type: en(value), object: objectType(entity, label) };
}

function inferBridgePartPredefinedType(levelName: string): string {
  const lower = levelName.toLowerCase();
  if (/abutment/.test(lower)) return "ABUTMENT";
  if (/pier\s*segment/.test(lower)) return "PIER_SEGMENT";
  if (/pier/.test(lower)) return "PIER";
  if (/foundation|pile|footing/.test(lower)) return "FOUNDATION";
  if (/substructure/.test(lower)) return "SUBSTRUCTURE";
  if (/deck\s*segment/.test(lower)) return "DECK_SEGMENT";
  if (/deck/.test(lower)) return "DECK";
  if (/superstructure|girder|span/.test(lower)) return "SUPERSTRUCTURE";
  if (/surface|wearing|pavement/.test(lower)) return "SURFACESTRUCTURE";
  return "NOTDEFINED";
}

function stepStr(t: StepToken | undefined): string | null {
  if (!t) return null;
  if (t.kind === "string") return t.value;
  if (t.kind === "typed") return stepStr(t.value);
  return null;
}

function stepEnum(t: StepToken | undefined): string | null {
  return t?.kind === "enum" ? t.value.toUpperCase() : null;
}

function stepGlobalId(e: ReadEntity): string | null {
  return stepStr(e.args[0]);
}

export interface CollectedSpatialLevels {
  /** Building storeys plus any IFC 4.3 facility/bridge parts (and site fallback when needed). */
  readonly storeys: ImportStorey[];
  /** STEP entity ids that are valid spatial level targets (building storeys first, then facility parts/roots). */
  readonly spatialLevelIds: ReadonlySet<number>;
}

/**
 * Collects spatial containers that act as MutinyBIM levels during IFC import.
 *
 * - Building models (`IFCBUILDINGSTOREY` present, no IFC 4.3 facility entities) return the exact
 *   same storeys as before.
 * - Infrastructure models (`IFCBRIDGE`, `IFCBRIDGEPART`, `IFCRAILWAY*`, `IFCROAD*`, `IFCTUNNEL*`,
 *   `IFCFACILITY*`, or site-contained infrastructure products with zero storeys) synthesize clean
 *   `ImportStorey` rows so products contained in facility hierarchies land natively instead of
 *   failing with "it isn't on a storey this model has a level for".
 */
export function collectSpatialLevels(
  file: StepFile,
  all: (type: string) => readonly ReadEntity[],
  world: (placement: StepToken | undefined) => Frame,
  containedContainerIds: ReadonlySet<number>,
  statedHeight?: (storey: ReadEntity) => ImportStorey["stated"],
): CollectedSpatialLevels {
  const storeys: ImportStorey[] = [];
  const spatialLevelIds = new Set<number>();
  const seenGuids = new Set<string>();

  const pushEntity = (e: ReadEntity, fallbackLabel: string): void => {
    const id = stepGlobalId(e);
    if (!id || seenGuids.has(id)) return;
    seenGuids.add(id);
    spatialLevelIds.add(e.id);
    const rawName = stepStr(e.args[2]) ?? stepStr(e.args[7]);
    const predefined =
      FACILITY_PART_STEP_TYPES.some((type) => e.type === type)
        ? stepEnum(e.args[10])
        : e.type === "IFCBRIDGE" || e.type === "IFCRAILWAY" || e.type === "IFCROAD" || e.type === "IFCTUNNEL"
          ? stepEnum(e.args[9])
          : null;
    const name =
      rawName && rawName.trim().length > 0
        ? rawName
        : predefined && predefined !== "NOTDEFINED"
          ? `${fallbackLabel} (${predefined})`
          : fallbackLabel;
    const stated = e.type === "IFCBUILDINGSTOREY" ? statedHeight?.(e) : undefined;
    storeys.push({
      ...(stated ? { stated } : {}),
      sourceId: id,
      name,
      elevationMm: apply(world(e.args[5]), { x: 0, y: 0, z: 0 }).z,
      ...(e.type !== "IFCBUILDINGSTOREY" && e.type !== "IFCBUILDING" ? { facilityKind: e.type } : {}),
    });
  };

  // 1. Standard building storeys (highest priority, unchanged for building models).
  for (const s of all("IFCBUILDINGSTOREY")) {
    pushEntity(s, "Storey");
  }

  // 2. IFC 4.3 facility parts (IfcBridgePart, IfcRailwayPart, etc.).
  for (const partType of FACILITY_PART_STEP_TYPES) {
    for (const part of all(partType)) {
      pushEntity(part, partType.slice(3).replace(/PART$/, " Part"));
    }
  }

  // 3. IFC 4.3 top-level facilities (IfcBridge, IfcRailway, etc.) that directly contain products
  //    or exist in models without finer facility parts.
  for (const rootType of FACILITY_ROOT_STEP_TYPES) {
    for (const root of all(rootType)) {
      if (containedContainerIds.has(root.id) || storeys.length === 0) {
        pushEntity(root, rootType.slice(3));
      }
    }
  }

  // 4. Site/Building fallback ONLY when products are directly contained in IfcSite (or IfcBuilding
  //    when no storeys exist) — common in IFC 4.3 alignment/geotech/culvert/bridge-tunnel files.
  for (const site of all("IFCSITE")) {
    if (containedContainerIds.has(site.id)) {
      pushEntity(site, "Site");
    }
  }
  if (storeys.length === 0) {
    for (const bldg of all("IFCBUILDING")) {
      if (containedContainerIds.has(bldg.id)) {
        pushEntity(bldg, "Building");
      }
    }
  }

  // Suppress unused warning on file (reserved for future IfcRelAggregates hierarchy metadata).
  void file;

  return { storeys, spatialLevelIds };
}

/** Writes the top-level facility node under `IfcSite` (`IfcBuilding` by default, or `IfcBridge` / `IfcRailway` / etc.). */
export function writeFacilityRoot(
  g: StepGraph,
  spec: IfcFacilityExportSpec | undefined,
  guid: string,
  name: StepValue,
  placement: StepRef,
): StepRef {
  const kind = spec?.kind ?? "building";
  if (kind === "building") {
    if (spec?.predefinedType !== undefined) throw new Error("IfcBuilding has no PredefinedType.");
    return g.add("IFCBUILDING", [str(guid), $, name, $, objectType("IFCBUILDING", spec?.objectType), placement, $, $, en("ELEMENT"), $, $, $]);
  }
  const [entity] = entitiesFor(kind);
  if (entity === "IFCFACILITY") {
    if (spec?.predefinedType !== undefined) throw new Error("IFC4X3_ADD2 IfcFacility has no PredefinedType.");
    return g.add(entity, [str(guid), $, name, $, objectType(entity, spec?.objectType), placement, $, $, en("ELEMENT")]);
  }
  const { type, object } = classification(entity, spec);
  return g.add(entity, [str(guid), $, name, $, object, placement, $, $, en("ELEMENT"), type]);
}

/** Validate explicit classifications before per-record error recovery. An
 * unsupported export option must not silently remove a storey and reparent
 * its products. Index the overrides once for linear-time level export. */
export function facilityLevelWriter(g: StepGraph, spec: IfcFacilityExportSpec | undefined, levels: readonly Level[]) {
  const kind = spec?.kind ?? "building";
  if (kind === "building") {
    if (spec?.parts?.length) throw new Error("IfcBuilding uses storeys, not facility part overrides.");
    return (level: Level, guid: string, name: StepValue, placement: StepRef) =>
      g.add("IFCBUILDINGSTOREY", [str(guid), $, name, $, $, placement, $, $, en("ELEMENT"), real(level.elevationMm)]);
  }

  const [, entity] = entitiesFor(kind);
  const overrides = new Map<string, IfcFacilityPartSpec>();
  const ids = new Set<string>(levels.map((level) => level.id));
  for (const part of spec?.parts ?? []) {
    if (!ids.has(part.levelId)) throw new Error(`Unknown facility level: ${part.levelId}.`);
    if (overrides.has(part.levelId)) throw new Error(`Duplicate facility part for level ${part.levelId}.`);
    overrides.set(part.levelId, part);
  }
  const parts = new Map(levels.map((level) => {
    const part = overrides.get(level.id);
    const usage = part?.usageType ?? "LATERAL";
    if (!FACILITY_USAGE.has(usage)) throw new Error(`IFC4X3_ADD2 does not support ${entity}.UsageType ${usage}.`);
    const fallback = kind === "bridge" && typeof level.name === "string" ? inferBridgePartPredefinedType(level.name) : undefined;
    return [level.id, { usage, ...classification(entity, part, fallback) }] as const;
  }));
  return (level: Level, guid: string, name: StepValue, placement: StepRef) => {
    const part = parts.get(level.id);
    if (!part) throw new Error(`Unknown facility level ${level.id}`);
    const { type, object, usage } = part;
    return g.add(entity, [str(guid), $, name, $, object, placement, $, $, en("ELEMENT"), en(usage), type]);
  };
}
