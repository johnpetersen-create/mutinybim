/**
 * Disciplines as a registry (contract 1.5.0, round 8 lane D).
 *
 * A discipline is a registered row, not a closed list: the kernel ships the
 * shared rows (architecture, structure, civil, general contracting,
 * documentation, general), each first-party add-on registers its own
 * trade rows (fire protection with fire alarm under it, and so on), a
 * pack registers `<ns>.<name>` (`vt.elevators`) and a firm `firm:<slug>`
 * through its library. Stored ids are frozen: a record keeps whatever id it
 * was written with, and a reader labels an id it doesn't know from its words.
 *
 * Who is responsible for a discipline is not a property of the row. The
 * optional `defaultResponsibleRole` only suggests whom to name and which
 * role approves what no one's scope covers; the many-to-many, scoped
 * responsibility record (NEXT-BATCH-8 §8.2) says who is responsible.
 *
 * Imports only the contract, so every layer may read it.
 */
import { defineExtensionPoint } from "../packs/contract";

/** Peers that read and store any registered discipline id beyond the ten class disciplines. Implies `partition:class_disciplines`. */
export const DISCIPLINES_REGISTRY_FEATURE = "disciplines:registry";

/** A display group several disciplines share for views and staffing ("MEP"); never an approval scope by itself. */
export interface DisciplineGroup {
  /** Registry id shape, lower case (`mep`). */
  readonly id: string;
  readonly label: string;
}

export interface DisciplineDisplay {
  /** `#rrggbb`: the colour pickers, filters and linked-model tints use for it. */
  readonly colour: string;
  /** An icon name the host's icon set knows; absent: the host's default. */
  readonly icon?: string;
}

/** The IFC hint for exports: the IfcDistributionSystem / discipline name the row maps to. */
export interface DisciplineIfcHint {
  readonly systemType?: string;
  readonly name?: string;
}

/** In `ImportedClass.only`: the object states no subtype. */
export const NO_SUBTYPE = "";

/**
 * An IFC class a discipline's drawings show as their own work. Several
 * disciplines may name one class: insulation is on the drawings of all who
 * wrap something in it. A subtype is the class's IFC predefined type; an object
 * that states none, `NOTDEFINED` or `USERDEFINED` has none. Upper and lower
 * case are the same.
 */
export interface ImportedClass {
  /** The class as IFC spells it (`IfcRailing`). */
  readonly entity: string;
  /** Only objects of these subtypes. */
  readonly only?: readonly string[];
  /** Every object of the class but these subtypes, which others settle. */
  readonly except?: readonly string[];
  /**
   * Only an object of a file in no system, or in one nobody here knows: for
   * pieces whose class is shared and whose system files often name badly.
   * Says nothing of how a view fades it.
   */
  readonly unknownSystem?: true;
}

export interface DisciplineDef {
  /** The stored id. Bare for built-in and first-party rows, `<ns>.<name>` for a pack, `firm:<slug>` for a firm. Frozen once stored. */
  readonly id: string;
  /** What people read ("Fire alarm"). Screens never show the raw id when a row exists. */
  readonly label: string;
  /**
   * The discipline it is a part of (`fire_alarm` under `fire_protection`).
   * A filter or responsibility on the parent covers its children unless the
   * child has its own.
   */
  readonly parent?: string;
  readonly group?: DisciplineGroup;
  readonly display: DisciplineDisplay;
  /** A role name a firm's setup suggests for this discipline ("Fire alarm engineer of record"). Only a default: never the discipline's owner. */
  readonly defaultResponsibleRole?: string;
  readonly ifc?: DisciplineIfcHint;
  /**
   * Letters at the start of a sheet number that suggest this discipline
   * (`A`, `AD`). The editor uses the longest match across the registry.
   * Absent: a sheet number does not suggest this discipline.
   */
  readonly sheetPrefixes?: readonly string[];
  /** Additional subject headings used on the discipline's drawings. */
  readonly drawingSubjects?: readonly string[];
  /**
   * The building every discipline draws on (the kernel's shared rows): a plan
   * drawn for another discipline shows it halftone behind its own work. A
   * plan for one discipline leaves out the runs of any registered discipline
   * that is neither covered by it nor an underlay. Absent: not an underlay.
   */
  readonly underlay?: true;
  /**
   * The IFC classes this discipline draws as its own when an import kept the
   * object as a generic model, whose stored discipline is only "general"
   * (`importedDisciplinesOf`). Read when a view is drawn; nothing is stored
   * from it. Absent: none.
   */
  readonly importedClasses?: readonly ImportedClass[];
  /**
   * Services of other disciplines, by id, whose systems this one also looks
   * for in a linked file, where a label is all there is to go by. A system of
   * the model itself is its own service's discipline's alone. One whose add-on
   * is off does nothing.
   */
  readonly linkedServices?: readonly string[];
}

/** The class a row names to list the systems that are a discipline's work, by predefined type. They settle an object several disciplines share (`ifcObjectDisciplines`). */
export const IFC_SYSTEM = "IfcDistributionSystem";

/** Rows for classes a discipline draws whatever their subtype. */
export const importedClassesNamed = (...entities: readonly string[]): readonly ImportedClass[] => entities.map((entity) => ({ entity }));

const FRAMING_MEMBERS = ["BRACE", "CHORD", "COLLAR", "PURLIN", "RAFTER", "STRUT", "STUD", "POST", "TIEBAR"];
const STEEL_PLATES = ["BASE_PLATE", "COVER_PLATE", "FLANGE_PLATE", "GUSSET_PLATE", "SPLICE_PLATE", "STIFFENER_PLATE", "WEB_PLATE"];

/** Drawn by the architect and the structural engineer alike, whatever the subtype. */
const BUILDING_FABRIC: readonly ImportedClass[] = [{ entity: "IfcSlab" }, { entity: "IfcBuildingElementPart" }, { entity: "IfcDiscreteAccessory" }];

/** Assemblies that are frames by name. Any other assembly may be either's. */
const FRAME_ASSEMBLIES = ["BRACED_FRAME", "GIRDER", "REINFORCEMENT_UNIT", "RIGID_FRAME", "TRUSS"];
/** On a road or in a building: the class doesn't say. */
const SITE_OR_BUILDING = importedClassesNamed("IfcImpactProtectionDevice", "IfcSign", "IfcTransportationDevice", "IfcVehicle");

const ARCHITECTURE_CLASSES: readonly ImportedClass[] = [
  ...importedClassesNamed("IfcWall", "IfcCurtainWall", "IfcDoor", "IfcWindow", "IfcRoof", "IfcStair", "IfcRamp", "IfcSpace"),
  ...importedClassesNamed("IfcFurniture", "IfcFurnishingElement", "IfcSystemFurnitureElement", "IfcShadingDevice", "IfcChimney", "IfcTransportElement"),
  ...SITE_OR_BUILDING,
  { entity: "IfcElementAssembly", except: FRAME_ASSEMBLIES },
  { entity: "IfcRailing" },
  { entity: "IfcStairFlight" },
  { entity: "IfcRampFlight" },
  { entity: "IfcCovering" },
  ...BUILDING_FABRIC,
  { entity: "IfcMember", except: FRAMING_MEMBERS },
  { entity: "IfcPlate", except: STEEL_PLATES },
];

/** Two rare classes, a bolt's and a tendon sleeve's, have other trades' words in their names, which this package doesn't use (`trade-terms.test.ts`). Like any class no row names, they count as every discipline's. */
const STRUCTURE_CLASSES: readonly ImportedClass[] = [
  { entity: "IfcBeam" },
  ...importedClassesNamed("IfcColumn", "IfcFooting", "IfcPile", "IfcCaissonFoundation", "IfcDeepFoundation", "IfcBearing", "IfcVibrationDamper", "IfcVibrationIsolator"),
  ...importedClassesNamed("IfcReinforcingBar", "IfcReinforcingMesh", "IfcReinforcingElement", "IfcTendon", "IfcTendonAnchor", "IfcFastener", "IfcElementAssembly"),
  ...BUILDING_FABRIC,
  { entity: "IfcMember", except: ["MULLION"] },
  // Spelled out rather than "all but glazing": the plate subtypes are a closed list, and the one left out is a curtain wall's.
  { entity: "IfcPlate", only: [NO_SUBTYPE, "SHEET", ...STEEL_PLATES] },
];

const CIVIL_CLASSES: readonly ImportedClass[] = [
  { entity: "IfcCourse" },
  { entity: "IfcTrackElement" },
  ...importedClassesNamed("IfcSite", "IfcCivilElement", "IfcGeographicElement", "IfcKerb", "IfcPavement", "IfcEarthworksCut", "IfcEarthworksElement", "IfcEarthworksFill"),
  ...importedClassesNamed("IfcReinforcedSoil", "IfcBorehole", "IfcGeomodel", "IfcGeoslice", "IfcGeotechnicalAssembly", "IfcGeotechnicalElement", "IfcGeotechnicalStratum"),
  ...importedClassesNamed("IfcRail", "IfcNavigationElement", "IfcMooringDevice", "IfcAlignment", "IfcLinearElement", "IfcSignal"),
  ...SITE_OR_BUILDING,
  { entity: "IfcSlab", only: ["PAVING", "SIDEWALK"] },
  // One rail subtype is left out: its name has a trade's word (`trade-terms.test.ts`). It stays the building's.
  { entity: "IfcDiscreteAccessory", only: ["RAILBRACE", "RAILPAD", "RAIL_LUBRICATION", "SLIDINGCHAIR", "POINTMACHINEMOUNTINGDEVICE", "POINT_MACHINE_LOCKING_DEVICE"] },
  { entity: "IfcDistributionChamberElement", except: ["SUMP"] },
  // The systems of a file that are its work.
  { entity: IFC_SYSTEM, only: ["SEWAGE", "STORMWATER"] },
  { entity: "IfcPipeSegment", only: ["CULVERT"] },
  { entity: "IfcFireSuppressionTerminal", only: ["BREECHINGINLET", "FIREHYDRANT"] },
];

/** The kernel's shared rows. Trade rows come from the add-ons that own them. */
const SHARED_DISCIPLINES: readonly DisciplineDef[] = Object.freeze([
  { id: "architecture", underlay: true, label: "Architecture", display: { colour: "#6b7280" }, defaultResponsibleRole: "Architect of record", sheetPrefixes: ["A", "AD"], importedClasses: ARCHITECTURE_CLASSES },
  { id: "structure", underlay: true, label: "Structure", display: { colour: "#b45309" }, defaultResponsibleRole: "Structural engineer of record", sheetPrefixes: ["S"], importedClasses: STRUCTURE_CLASSES },
  { id: "civil", underlay: true, label: "Civil", display: { colour: "#4d7c0f" }, defaultResponsibleRole: "Civil engineer of record", sheetPrefixes: ["C"], drawingSubjects: ["Site"], importedClasses: CIVIL_CLASSES },
  { id: "general_contracting", underlay: true, label: "General contracting", display: { colour: "#334155" }, defaultResponsibleRole: "General contractor" },
  { id: "documentation", underlay: true, label: "Documentation", display: { colour: "#475569" } },
  { id: "general", underlay: true, label: "General", display: { colour: "#64748b" }, sheetPrefixes: ["G"] },
]);

/**
 * Disciplines (v1), by stored id. Built-ins are the kernel's shared rows; the
 * first-party add-ons, packs and firm libraries add the rest.
 */
export const DISCIPLINE_POINT = defineExtensionPoint<DisciplineDef>({
  id: "kernel.discipline",
  version: 1,
  label: "Disciplines",
  idOf: (d) => d.id,
  builtins: () => SHARED_DISCIPLINES,
});
