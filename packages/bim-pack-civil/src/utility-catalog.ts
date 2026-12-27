import { partTypeDefinitionSchema, type ElementKind, type PartTypeDefinition, type PipeMaterialRow } from "@permitzip/bim-kernel";
import type { PackClass, PackParameterSet, ServiceRow } from "@permitzip/bim-pack/runtime";
import { CIVIL_RCP, CIVIL_STORM_SERVICE } from "./ids";

/**
 * Site utilities catalog for the civil pack (Issue #317):
 * - Object classes for potable water, fire water, sanitary sewer, dry-utility
 *   conduits, utility systems, and 11 site appurtenance/structure types.
 * - Six civil utility service rows (`civil.water`, `civil.fire_water`,
 *   `civil.sanitary`, `civil.gas_site`, `civil.electric_site`, `civil.telecom`).
 * - Six site pipe material rows with valid kernel fallbacks plus Hazen-Williams C
 *   and Manning's n lookup tables.
 * - Pack parameter sets for pressure, flow, roughness, cover, separation, pipe
 *   class, joint restraint, soil bearing, and sanitary daily flow.
 * - Eleven schema-validated `PartTypeDefinition` templates for site appurtenances.
 */

export const UTILITY_CLASS = {
  waterPipe: "civil.water_pipe",
  fireWaterPipe: "civil.fire_water_pipe",
  sanitaryPipe: "civil.sanitary_pipe",
  dryUtilityConduit: "civil.dry_utility_conduit",
  waterSystem: "civil.water_system",
  fireWaterSystem: "civil.fire_water_system",
  sanitarySystem: "civil.sanitary_system",
  fireHydrant: "civil.fire_hydrant",
  gateValve: "civil.gate_valve",
  piv: "civil.piv",
  fdc: "civil.fdc",
  tappingSleeve: "civil.tapping_sleeve",
  waterMeterVault: "civil.water_meter_vault",
  sanitaryManhole: "civil.sanitary_manhole",
  sanitaryCleanout: "civil.sanitary_cleanout",
  greaseInterceptor: "civil.grease_interceptor",
  thrustBlock: "civil.thrust_block",
  roofLeaderTieIn: "civil.roof_leader_tie_in",
} as const;
export type UtilityClassId = (typeof UTILITY_CLASS)[keyof typeof UTILITY_CLASS];

/** Site utility structure and appurtenance classes (point-placed parts). */
export const UTILITY_STRUCTURE_CLASSES: readonly UtilityClassId[] = [
  UTILITY_CLASS.fireHydrant,
  UTILITY_CLASS.gateValve,
  UTILITY_CLASS.piv,
  UTILITY_CLASS.fdc,
  UTILITY_CLASS.tappingSleeve,
  UTILITY_CLASS.waterMeterVault,
  UTILITY_CLASS.sanitaryManhole,
  UTILITY_CLASS.sanitaryCleanout,
  UTILITY_CLASS.greaseInterceptor,
  UTILITY_CLASS.thrustBlock,
  UTILITY_CLASS.roofLeaderTieIn,
];

export const UTILITY_SERVICE = {
  water: "civil.water",
  fireWater: "civil.fire_water",
  sanitary: "civil.sanitary",
  gasSite: "civil.gas_site",
  electricSite: "civil.electric_site",
  telecom: "civil.telecom",
} as const;
export type UtilityServiceId = (typeof UTILITY_SERVICE)[keyof typeof UTILITY_SERVICE];

export const UTILITY_MATERIAL = {
  dip: "civil.dip",
  pvcC900: "civil.pvc_c900",
  pvcSdr26: "civil.pvc_sdr26",
  pvcSdr35: "civil.pvc_sdr35",
  hdpe: "civil.hdpe",
  pexA: "civil.pex_a",
} as const;
export type UtilityMaterialId = (typeof UTILITY_MATERIAL)[keyof typeof UTILITY_MATERIAL];

export const UTILITY_PARAM = {
  /** Static / residual water pressure, psi. */
  staticPressure: "civil.static_pressure",
  /** Pressurized utility design flow, gpm. */
  designFlowGpm: "civil.design_flow_gpm",
  /** Hazen-Williams roughness coefficient C, dimensionless. */
  hazenWilliamsC: "civil.hazen_williams_c",
  /** Minimum required earth cover above outer pipe crown, mm. */
  minCover: "civil.min_cover",
  /** Minimum horizontal wall-to-wall separation between utilities, mm. */
  minHorizSep: "civil.min_horizontal_separation",
  /** Minimum vertical wall-to-wall separation at crossings, mm. */
  minVertSep: "civil.min_vertical_separation",
  /** Pipe pressure/structural class designation (e.g. "Class 52", "DR 18", "SDR 35"). */
  pipeClass: "civil.pipe_class",
  /** Joint restraint specification (e.g. "Restrained mechanical joint", "Concrete thrust block"). */
  jointRestraint: "civil.joint_restraint",
  /** Allowable soil bearing pressure for thrust restraint design, psf. */
  soilBearing: "civil.soil_bearing",
  /** Average daily sanitary sewage flow, gpd. */
  sanitaryFlowGpd: "civil.sanitary_flow_gpd",
} as const;
export type UtilityParamKey = (typeof UTILITY_PARAM)[keyof typeof UTILITY_PARAM];

const byClassId = (kind: ElementKind, id: UtilityClassId) => ({
  elementKinds: [kind],
  where: [{ path: "classId", op: "equals" as const, value: id }],
});

/**
 * Civil site utility classes with IFC 4.3 ADD2 entity and PredefinedType hints.
 * Utility pipes are recognized from `run_segment` by their system's `systemKind`;
 * utility systems and appurtenances carry their explicit `classId`.
 */
export const CIVIL_UTILITY_CLASSES: readonly PackClass[] = [
  {
    id: UTILITY_CLASS.waterPipe,
    label: "Site water pipe",
    discipline: "civil",
    parent: "mep.pipe",
    ifc: { entity: "IfcPipeSegment", predefinedType: "USERDEFINED", objectType: "SITE_WATER_PIPE" },
    recognize: {
      elementKinds: ["run_segment"],
      where: [
        { path: "domain", op: "equals", value: "pipe" },
        { path: "system.systemKind", op: "equals", value: UTILITY_SERVICE.water },
      ],
    },
    description: "Buried potable water main or building service pipe",
  },
  {
    id: UTILITY_CLASS.fireWaterPipe,
    label: "Site fire water pipe",
    discipline: "civil",
    parent: "mep.pipe",
    ifc: { entity: "IfcPipeSegment", predefinedType: "USERDEFINED", objectType: "SITE_FIRE_WATER_PIPE" },
    recognize: {
      elementKinds: ["run_segment"],
      where: [
        { path: "domain", op: "equals", value: "pipe" },
        { path: "system.systemKind", op: "equals", value: UTILITY_SERVICE.fireWater },
      ],
    },
    description: "Buried dedicated fire protection main, hydrant lead, or sprinkler supply",
  },
  {
    id: UTILITY_CLASS.sanitaryPipe,
    label: "Site sanitary sewer pipe",
    discipline: "civil",
    parent: "mep.pipe",
    ifc: { entity: "IfcPipeSegment", predefinedType: "USERDEFINED", objectType: "SITE_SANITARY_PIPE" },
    recognize: {
      elementKinds: ["run_segment"],
      where: [
        { path: "domain", op: "equals", value: "pipe" },
        { path: "system.systemKind", op: "equals", value: UTILITY_SERVICE.sanitary },
      ],
    },
    description: "Buried gravity sanitary sewer main or building lateral",
  },
  {
    id: UTILITY_CLASS.dryUtilityConduit,
    label: "Dry utility conduit",
    discipline: "civil",
    parent: "mep.conduit",
    ifc: { entity: "IfcCableCarrierSegment", predefinedType: "USERDEFINED", objectType: "SITE_DRY_UTILITY_CONDUIT" },
    recognize: {
      elementKinds: ["run_segment"],
      where: [
        { path: "domain", op: "in", value: ["conduit", "pipe"] },
        { path: "system.systemKind", op: "in", value: [UTILITY_SERVICE.gasSite, UTILITY_SERVICE.electricSite, UTILITY_SERVICE.telecom] },
      ],
    },
    description: "Buried site gas, electrical ductbank, or telecom conduit run",
  },
  {
    id: UTILITY_CLASS.waterSystem,
    label: "Site water system",
    discipline: "civil",
    ifc: { entity: "IfcDistributionSystem", predefinedType: "USERDEFINED", objectType: "SITE_WATER_SYSTEM" },
    recognize: byClassId("mep_system", UTILITY_CLASS.waterSystem),
    description: "Potable domestic site water distribution system",
  },
  {
    id: UTILITY_CLASS.fireWaterSystem,
    label: "Site fire water system",
    discipline: "civil",
    ifc: { entity: "IfcDistributionSystem", predefinedType: "USERDEFINED", objectType: "SITE_FIRE_WATER_SYSTEM" },
    recognize: byClassId("mep_system", UTILITY_CLASS.fireWaterSystem),
    description: "Site fire suppression water supply system",
  },
  {
    id: UTILITY_CLASS.sanitarySystem,
    label: "Site sanitary system",
    discipline: "civil",
    ifc: { entity: "IfcDistributionSystem", predefinedType: "USERDEFINED", objectType: "SITE_SANITARY_SYSTEM" },
    recognize: byClassId("mep_system", UTILITY_CLASS.sanitarySystem),
    description: "Site gravity sanitary sewer collection system",
  },
  {
    id: UTILITY_CLASS.fireHydrant,
    label: "Fire hydrant",
    discipline: "civil",
    ifc: { entity: "IfcFireSuppressionTerminal", predefinedType: "FIREHYDRANT" },
    recognize: byClassId("part", UTILITY_CLASS.fireHydrant),
    description: "Site dry-barrel or wet-barrel fire hydrant assembly",
  },
  {
    id: UTILITY_CLASS.gateValve,
    label: "Gate valve",
    discipline: "civil",
    ifc: { entity: "IfcValve", predefinedType: "USERDEFINED", objectType: "SITE_GATE_VALVE" },
    recognize: byClassId("part", UTILITY_CLASS.gateValve),
    description: "Buried resilient-wedge isolation gate valve with valve box",
  },
  {
    id: UTILITY_CLASS.piv,
    label: "Post indicator valve (PIV)",
    discipline: "civil",
    ifc: { entity: "IfcValve", predefinedType: "USERDEFINED", objectType: "POST_INDICATOR_VALVE" },
    recognize: byClassId("part", UTILITY_CLASS.piv),
    description: "Supervised fire-line isolation valve with above-grade target post",
  },
  {
    id: UTILITY_CLASS.fdc,
    label: "Fire department connection (FDC)",
    discipline: "civil",
    ifc: { entity: "IfcFireSuppressionTerminal", predefinedType: "BREECHINGINLET" },
    recognize: byClassId("part", UTILITY_CLASS.fdc),
    description: "Free-standing or wall-adjacent fire department connection inlet",
  },
  {
    id: UTILITY_CLASS.tappingSleeve,
    label: "Tapping sleeve and valve",
    discipline: "civil",
    ifc: { entity: "IfcPipeFitting", predefinedType: "USERDEFINED", objectType: "SITE_TAPPING_SLEEVE" },
    recognize: byClassId("part", UTILITY_CLASS.tappingSleeve),
    description: "Wet-tap sleeve and valve assembly for live water main tie-in",
  },
  {
    id: UTILITY_CLASS.waterMeterVault,
    label: "Water meter vault",
    discipline: "civil",
    ifc: { entity: "IfcDistributionChamberElement", predefinedType: "USERDEFINED", objectType: "SITE_WATER_METER_VAULT" },
    recognize: byClassId("part", UTILITY_CLASS.waterMeterVault),
    description: "Precast concrete underground domestic/fire water meter vault",
  },
  {
    id: UTILITY_CLASS.sanitaryManhole,
    label: "Sanitary manhole",
    discipline: "civil",
    ifc: { entity: "IfcDistributionChamberElement", predefinedType: "USERDEFINED", objectType: "SITE_SANITARY_MANHOLE" },
    recognize: byClassId("part", UTILITY_CLASS.sanitaryManhole),
    description: "Precast concrete sanitary sewer access manhole with bench and channel",
  },
  {
    id: UTILITY_CLASS.sanitaryCleanout,
    label: "Sanitary cleanout",
    discipline: "civil",
    ifc: { entity: "IfcPipeFitting", predefinedType: "USERDEFINED", objectType: "SITE_CLEANOUT" },
    recognize: byClassId("part", UTILITY_CLASS.sanitaryCleanout),
    description: "Exterior grade-level sanitary sewer cleanout riser and cap",
  },
  {
    id: UTILITY_CLASS.greaseInterceptor,
    label: "Grease interceptor",
    discipline: "civil",
    ifc: { entity: "IfcInterceptor", predefinedType: "USERDEFINED", objectType: "SITE_GREASE_INTERCEPTOR" },
    recognize: byClassId("part", UTILITY_CLASS.greaseInterceptor),
    description: "Below-grade concrete gravity grease interceptor vault",
  },
  {
    id: UTILITY_CLASS.thrustBlock,
    label: "Thrust block",
    discipline: "civil",
    ifc: { entity: "IfcCivilElement", predefinedType: "USERDEFINED", objectType: "THRUST_BLOCK" },
    recognize: byClassId("part", UTILITY_CLASS.thrustBlock),
    description: "Cast-in-place concrete reaction block resisting pressure-pipe thrust",
  },
  {
    id: UTILITY_CLASS.roofLeaderTieIn,
    label: "Roof leader tie-in",
    discipline: "civil",
    ifc: { entity: "IfcPipeFitting", predefinedType: "USERDEFINED", objectType: "SITE_ROOF_LEADER_TIE_IN" },
    recognize: byClassId("part", UTILITY_CLASS.roofLeaderTieIn),
    description: "Building downspout / roof-drain transition to site storm lateral",
  },
];

const distIfc = (predefinedType: string, objectType?: string) => ({
  system: "IfcDistributionSystem" as const,
  predefinedType,
  ...(objectType !== undefined ? { objectType } : {}),
});

/** Civil site utility service rows contributed to `SERVICE_POINT`. */
export const CIVIL_UTILITY_SERVICES: readonly ServiceRow[] = [
  {
    id: UTILITY_SERVICE.water,
    label: "Water (site)",
    discipline: "civil",
    medium: "liquid",
    regime: "pressure",
    connector: "pipe",
    arbitraryPipeHeadings: true,
    quantities: [],
    asSystem: true,
    asLoad: false,
    ifc: distIfc("USERDEFINED", "SITE_WATER"),
    graphics: { colour: "#1a64c8", pattern: "solid" },
    lineCode: "W",
    solver: "hazen_williams",
  },
  {
    id: UTILITY_SERVICE.fireWater,
    label: "Fire water (site)",
    discipline: "civil",
    medium: "liquid",
    regime: "pressure",
    connector: "pipe",
    arbitraryPipeHeadings: true,
    quantities: [],
    asSystem: true,
    asLoad: false,
    ifc: distIfc("USERDEFINED", "SITE_FIRE_WATER"),
    graphics: { colour: "#cc2929", pattern: "dash_dot" },
    lineCode: "FP",
    solver: "hazen_williams",
  },
  {
    id: UTILITY_SERVICE.sanitary,
    label: "Sanitary sewer (site)",
    discipline: "civil",
    medium: "liquid",
    regime: "gravity",
    connector: "pipe",
    arbitraryPipeHeadings: true,
    quantities: [],
    asSystem: true,
    asLoad: false,
    ifc: distIfc("USERDEFINED", "SITE_SANITARY"),
    graphics: { colour: "#2e7d32", pattern: "solid" },
    lineCode: "SS",
    solver: "manning",
  },
  {
    id: UTILITY_SERVICE.gasSite,
    label: "Gas (site)",
    discipline: "civil",
    medium: "gas",
    regime: "pressure",
    connector: "pipe",
    arbitraryPipeHeadings: true,
    quantities: [],
    asSystem: true,
    asLoad: false,
    ifc: distIfc("USERDEFINED", "SITE_GAS"),
    graphics: { colour: "#d49b00", pattern: "long_dash" },
    lineCode: "G",
  },
  {
    id: UTILITY_SERVICE.electricSite,
    label: "Electric (site)",
    discipline: "civil",
    medium: "electric",
    regime: "electric",
    connector: "electrical",
    quantities: [],
    asSystem: true,
    asLoad: false,
    ifc: distIfc("USERDEFINED", "SITE_ELECTRIC"),
    graphics: { colour: "#e65100", pattern: "dashed" },
    lineCode: "E",
  },
  {
    id: UTILITY_SERVICE.telecom,
    label: "Telecom (site)",
    discipline: "civil",
    medium: "data",
    regime: "signal",
    connector: "electrical",
    quantities: [],
    asSystem: true,
    asLoad: false,
    ifc: distIfc("USERDEFINED", "SITE_TELECOM"),
    graphics: { colour: "#7b1fa2", pattern: "dotted" },
    lineCode: "T",
  },
];

/** Site utility pipe materials with built-in kernel fallback materials. */
export const CIVIL_UTILITY_PIPE_MATERIALS: readonly PipeMaterialRow[] = [
  {
    id: UTILITY_MATERIAL.dip,
    label: "Ductile iron pipe (DIP)",
    fallback: "steel",
    description: "Cement-mortar lined ductile iron pipe, AWWA C151 / C104",
    // McWane TYTON, nominal sizes in the thickness-class table. Designations only.
    // https://www.mcwaneductile.com/api/documents/download?d=import-ductile-tyton-joint-pipe-3-36-thickness-class-submittal&a=en
    dnSizesIn: [3, 4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 30, 36],
  },
  {
    id: UTILITY_MATERIAL.pvcC900,
    label: "PVC C900 pressure pipe",
    fallback: "pvc",
    description: "PVC pressure water and fire main pipe, AWWA C900",
  },
  {
    id: UTILITY_MATERIAL.pvcSdr26,
    label: "PVC SDR-26 gravity sewer",
    fallback: "pvc",
    description: "Heavy-wall PVC gravity sanitary sewer pipe, ASTM D3034 SDR-26",
  },
  {
    id: UTILITY_MATERIAL.pvcSdr35,
    label: "PVC SDR-35 gravity sewer",
    fallback: "pvc",
    description: "Standard-wall PVC gravity sanitary sewer pipe, ASTM D3034 SDR-35",
  },
  {
    id: UTILITY_MATERIAL.hdpe,
    label: "HDPE pipe / conduit",
    fallback: "pe",
    description: "High-density polyethylene pressure pipe or conduit, AWWA C906 / ASTM D3035",
  },
  {
    id: UTILITY_MATERIAL.pexA,
    label: "PEX-a water service",
    fallback: "pex",
    description: "Cross-linked polyethylene municipal service tubing, AWWA C904 / ASTM F876",
  },
];

/**
 * Design Hazen-Williams C roughness coefficients by pipe material id.
 * Values follow AWWA M31 / M41 and NFPA 13 design practice for new-to-aged mains.
 */
export const HAZEN_WILLIAMS_C_BY_MATERIAL: Readonly<Record<string, number>> = {
  [UTILITY_MATERIAL.dip]: 140,
  [UTILITY_MATERIAL.pvcC900]: 150,
  [UTILITY_MATERIAL.pvcSdr26]: 150,
  [UTILITY_MATERIAL.pvcSdr35]: 150,
  [UTILITY_MATERIAL.hdpe]: 150,
  [UTILITY_MATERIAL.pexA]: 150,
  [CIVIL_RCP]: 130,
  cast_iron: 130,
  pvc: 150,
  pe: 150,
  pex: 150,
  copper: 140,
  cpvc: 150,
  steel: 120,
  black_steel: 120,
  galvanized: 120,
};

/** Default Hazen-Williams C when a pipe material is unspecified (cement-lined DIP). */
export const DEFAULT_HAZEN_WILLIAMS_C = 140;

export function hazenWilliamsCFor(material: string | null | undefined): number {
  if (!material) return DEFAULT_HAZEN_WILLIAMS_C;
  return HAZEN_WILLIAMS_C_BY_MATERIAL[material] ?? DEFAULT_HAZEN_WILLIAMS_C;
}

/**
 * Design Manning's n roughness coefficients by site utility pipe material id.
 * Values follow Ten States Standards and FHWA HEC-22 / ASCE MOP 60 practice.
 */
export const MANNING_N_BY_UTILITY_MATERIAL: Readonly<Record<string, number>> = {
  [UTILITY_MATERIAL.pvcSdr35]: 0.011,
  [UTILITY_MATERIAL.pvcSdr26]: 0.011,
  [UTILITY_MATERIAL.pvcC900]: 0.011,
  [UTILITY_MATERIAL.hdpe]: 0.012,
  [UTILITY_MATERIAL.dip]: 0.013,
  [UTILITY_MATERIAL.pexA]: 0.01,
  [CIVIL_RCP]: 0.013,
  pvc: 0.011,
  pe: 0.012,
  cast_iron: 0.013,
  steel: 0.024,
  copper: 0.011,
  abs: 0.011,
};

/** Default sanitary/gravity Manning's n when material is unspecified (conservative Ten States 0.013). */
export const DEFAULT_UTILITY_MANNING_N = 0.013;

export function utilityManningNFor(material: string | null | undefined): number {
  if (!material) return DEFAULT_UTILITY_MANNING_N;
  return MANNING_N_BY_UTILITY_MATERIAL[material] ?? DEFAULT_UTILITY_MANNING_N;
}

const PRESSURE_PIPE_CLASSES: readonly UtilityClassId[] = [UTILITY_CLASS.waterPipe, UTILITY_CLASS.fireWaterPipe];
const PRESSURE_SYSTEM_CLASSES: readonly UtilityClassId[] = [UTILITY_CLASS.waterSystem, UTILITY_CLASS.fireWaterSystem];
const ALL_UTILITY_PIPE_CLASSES: readonly UtilityClassId[] = [
  UTILITY_CLASS.waterPipe,
  UTILITY_CLASS.fireWaterPipe,
  UTILITY_CLASS.sanitaryPipe,
  UTILITY_CLASS.dryUtilityConduit,
];
const ALL_UTILITY_SYSTEM_CLASSES: readonly UtilityClassId[] = [
  UTILITY_CLASS.waterSystem,
  UTILITY_CLASS.fireWaterSystem,
  UTILITY_CLASS.sanitarySystem,
];

/** Parameter sets contributed to `PARAMETER_SET_POINT` for site utilities. */
export const CIVIL_UTILITY_PARAMETER_SETS: readonly PackParameterSet[] = [
  {
    id: "civil.utility_hydraulics",
    label: "Site utility hydraulics",
    parameters: [
      {
        key: UTILITY_PARAM.staticPressure,
        label: "Static pressure",
        classes: [...PRESSURE_PIPE_CLASSES, ...PRESSURE_SYSTEM_CLASSES, UTILITY_CLASS.fireHydrant, UTILITY_CLASS.fdc, UTILITY_CLASS.waterMeterVault],
        valueType: "quantity",
        kind: "pressure",
        unit: "psi",
        group: "Site Utilities",
        description: "Static or supply pressure at the main or appurtenance (psi)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "StaticPressure" },
      },
      {
        key: UTILITY_PARAM.designFlowGpm,
        label: "Design flow",
        classes: [...PRESSURE_PIPE_CLASSES, ...PRESSURE_SYSTEM_CLASSES, UTILITY_CLASS.fireHydrant, UTILITY_CLASS.fdc, UTILITY_CLASS.waterMeterVault],
        valueType: "quantity",
        kind: "flow_liquid",
        unit: "gpm",
        group: "Site Utilities",
        description: "Peak domestic or fire-flow demand carried by the pipe or structure (gpm)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "DesignFlowGpm" },
      },
      {
        key: UTILITY_PARAM.hazenWilliamsC,
        label: "Hazen-Williams C",
        classes: [...PRESSURE_PIPE_CLASSES, ...PRESSURE_SYSTEM_CLASSES],
        valueType: "quantity",
        kind: "dimensionless",
        unit: "1",
        group: "Site Utilities",
        description: "Hazen-Williams friction roughness coefficient C; overrides the pipe material default",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "HazenWilliamsC" },
      },
      {
        key: UTILITY_PARAM.sanitaryFlowGpd,
        label: "Sanitary daily flow",
        classes: [UTILITY_CLASS.sanitaryPipe, UTILITY_CLASS.sanitarySystem, UTILITY_CLASS.sanitaryManhole, UTILITY_CLASS.greaseInterceptor],
        valueType: "quantity",
        kind: "flow_liquid",
        unit: "gpd",
        group: "Site Utilities",
        description: "Average daily sanitary wastewater flow (gpd)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "SanitaryFlowGpd" },
      },
    ],
  },
  {
    id: "civil.utility_trench_and_restraint",
    label: "Site utility cover, separation, and restraint",
    parameters: [
      {
        key: UTILITY_PARAM.minCover,
        label: "Minimum cover",
        classes: [...ALL_UTILITY_PIPE_CLASSES, ...ALL_UTILITY_SYSTEM_CLASSES],
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Site Utilities",
        description: "Minimum required earth cover from finished grade to outer pipe crown (mm)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "MinimumCover" },
      },
      {
        key: UTILITY_PARAM.minHorizSep,
        label: "Minimum horizontal separation",
        classes: [...ALL_UTILITY_PIPE_CLASSES, ...ALL_UTILITY_SYSTEM_CLASSES],
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Site Utilities",
        description: "Minimum required horizontal edge-to-edge separation from adjacent utilities (mm)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "MinimumHorizontalSeparation" },
      },
      {
        key: UTILITY_PARAM.minVertSep,
        label: "Minimum vertical separation",
        classes: [...ALL_UTILITY_PIPE_CLASSES, ...ALL_UTILITY_SYSTEM_CLASSES],
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Site Utilities",
        description: "Minimum required vertical edge-to-edge clearance at utility crossings (mm)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "MinimumVerticalSeparation" },
      },
      {
        key: UTILITY_PARAM.pipeClass,
        label: "Pipe class / SDR",
        classes: [...ALL_UTILITY_PIPE_CLASSES],
        valueType: "text",
        group: "Site Utilities",
        description: "Pipe thickness class or dimension ratio (e.g. Class 52 DIP, DR 18 C900, SDR 35)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "PipeClass" },
      },
      {
        key: UTILITY_PARAM.jointRestraint,
        label: "Joint restraint",
        classes: [...PRESSURE_PIPE_CLASSES, UTILITY_CLASS.thrustBlock, UTILITY_CLASS.gateValve, UTILITY_CLASS.tappingSleeve],
        valueType: "text",
        group: "Site Utilities",
        description: "Thrust restraint method (restrained mechanical joints, megalug glands, or concrete thrust block)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "JointRestraint" },
      },
      {
        key: UTILITY_PARAM.soilBearing,
        label: "Allowable soil bearing",
        classes: [UTILITY_CLASS.thrustBlock],
        valueType: "quantity",
        kind: "area_load",
        unit: "psf",
        group: "Site Utilities",
        description: "Allowable horizontal passive soil bearing pressure for thrust block sizing (psf)",
        ifc: { pset: "MutinyBIM_SiteUtility", property: "SoilBearingCapacity" },
      },
    ],
  },
];

// ---------------------------------------------------------------------------
// Schema-validated PartTypeDefinition templates for utility appurtenances
// ---------------------------------------------------------------------------

const IN_MM = 25.4;
const PART_SOURCE = { kind: "builtin" as const, libraryVersion: "civil-0.2.0" };

function pipeConnector(
  id: string,
  label: string,
  systemKind: string,
  x: number,
  y: number,
  z: number,
  dx: number,
  dy: number,
  flowDirection: "in" | "out" | "bidirectional",
  diameterIn: number,
  dz = 0,
) {
  return {
    id,
    label,
    domain: "pipe",
    systemKind,
    position: [x, y, z] as [number, number, number],
    direction: [dx, dy, dz] as [number, number, number],
    shape: "round" as const,
    diameter: diameterIn * IN_MM,
    flowDirection,
  };
}

/** Dry-barrel fire hydrant assembly with 6 in. fire-water supply boot. */
export const FIRE_HYDRANT_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Fire hydrant",
  typeName: "6 in. dry barrel",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [pipeConnector("in", "Hydrant lead", UTILITY_SERVICE.fireWater, -250, 0, -1067, -1, 0, "in", 6)],
  geometry: [
    { kind: "cylinder", center: [0, 0, -1067], radius: 130, height: 1900, axis: "z" },
    { kind: "cylinder", center: [0, 0, 500], radius: 170, height: 120, axis: "z" },
  ],
  symbol: [
    { kind: "circle", center: [0, 0], radius: 220 },
    { kind: "line", from: [-300, 0], to: [300, 0] },
    { kind: "line", from: [0, -300], to: [0, 300] },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Buried resilient-wedge gate valve with 8 in. water ports and valve box. */
export const GATE_VALVE_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Gate valve",
  typeName: "8 in. resilient wedge",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    pipeConnector("in", "Inlet", UTILITY_SERVICE.water, -200, 0, 0, -1, 0, "bidirectional", 8),
    pipeConnector("out", "Outlet", UTILITY_SERVICE.water, 200, 0, 0, 1, 0, "bidirectional", 8),
  ],
  geometry: [
    { kind: "box", center: [0, 0, 0], size: [400, 300, 450] },
    { kind: "cylinder", center: [0, 0, 225], radius: 90, height: 1000, axis: "z" },
  ],
  symbol: [
    { kind: "polyline", points: [[-200, -140], [200, 140], [200, -140], [-200, 140]], closed: true },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Post indicator valve (PIV) for supervised fire-main isolation (8 in.). */
export const PIV_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Post indicator valve",
  typeName: "8 in. supervised PIV",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    pipeConnector("in", "Supply inlet", UTILITY_SERVICE.fireWater, -220, 0, -1067, -1, 0, "in", 8),
    pipeConnector("out", "Building outlet", UTILITY_SERVICE.fireWater, 220, 0, -1067, 1, 0, "out", 8),
  ],
  geometry: [
    { kind: "box", center: [0, 0, -1067], size: [440, 320, 460] },
    { kind: "cylinder", center: [0, 0, -837], radius: 95, height: 1850, axis: "z" },
  ],
  symbol: [
    { kind: "rect", center: [0, 0], size: [360, 360] },
    { kind: "circle", center: [0, 0], radius: 140 },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Free-standing Fire Department Connection (FDC) with 4 in. fire-water outlet. */
export const FDC_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Fire department connection",
  typeName: "4 in. free-standing Siamese",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [pipeConnector("out", "Fire supply", UTILITY_SERVICE.fireWater, 0, 200, -1067, 0, 1, "in", 4)],
  geometry: [
    { kind: "cylinder", center: [0, 0, -1067], radius: 80, height: 1850, axis: "z" },
    { kind: "box", center: [0, 0, 720], size: [320, 180, 220] },
  ],
  symbol: [
    { kind: "circle", center: [0, 0], radius: 200 },
    { kind: "text", at: [0, 0], text: "FDC", heightMm: 140, anchor: "middle" },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Wet-tap tapping sleeve and valve (8 in. main with 6 in. branch). */
export const TAPPING_SLEEVE_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Tapping sleeve and valve",
  typeName: "8 in. x 6 in.",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    pipeConnector("main_w", "Main west", UTILITY_SERVICE.water, -300, 0, 0, -1, 0, "bidirectional", 8),
    pipeConnector("main_e", "Main east", UTILITY_SERVICE.water, 300, 0, 0, 1, 0, "bidirectional", 8),
    pipeConnector("branch", "Tap branch", UTILITY_SERVICE.water, 0, 350, 0, 0, 1, "out", 6),
  ],
  geometry: [
    { kind: "cylinder", center: [0, 0, 0], radius: 165, height: 600, axis: "x" },
    { kind: "box", center: [0, 220, 0], size: [260, 260, 320] },
  ],
  symbol: [
    { kind: "rect", center: [0, 0], size: [500, 220] },
    { kind: "line", from: [0, 110], to: [0, 350] },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Precast concrete water meter vault with 4 in. domestic supply in/out. */
export const WATER_METER_VAULT_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Water meter vault",
  typeName: "4 ft x 6 ft precast",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    pipeConnector("in", "Street side", UTILITY_SERVICE.water, -914, 0, -900, -1, 0, "in", 4),
    pipeConnector("out", "Building side", UTILITY_SERVICE.water, 914, 0, -900, 1, 0, "out", 4),
  ],
  geometry: [{ kind: "box", center: [0, 0, -760], size: [1828, 1219, 1524] }],
  symbol: [
    { kind: "rect", center: [0, 0], size: [1828, 1219] },
    { kind: "circle", center: [0, 0], radius: 300 },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Precast 48 in. diameter sanitary sewer manhole with 8 in. inlets and outlet. */
export const SANITARY_MANHOLE_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Sanitary manhole",
  typeName: "48 in.",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    pipeConnector("in_e", "Inlet east", UTILITY_SERVICE.sanitary, 610, 0, 300, 1, 0, "in", 8),
    pipeConnector("in_n", "Inlet north (lateral)", UTILITY_SERVICE.sanitary, 0, 610, 300, 0, 1, "in", 6),
    pipeConnector("out", "Outlet west", UTILITY_SERVICE.sanitary, -610, 0, 300, -1, 0, "out", 8),
  ],
  geometry: [{ kind: "cylinder", center: [0, 0, 0], radius: 610, height: 2438, axis: "z" }],
  symbol: [
    { kind: "circle", center: [0, 0], radius: 610 },
    { kind: "circle", center: [0, 0], radius: 305 },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Exterior sanitary sewer cleanout riser (6 in.) at building lateral or grade change. */
export const SANITARY_CLEANOUT_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Sanitary cleanout",
  typeName: "6 in. grade-level",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    pipeConnector("in", "Upstream lateral", UTILITY_SERVICE.sanitary, -200, 0, -900, -1, 0, "in", 6),
    pipeConnector("out", "Downstream lateral", UTILITY_SERVICE.sanitary, 200, 0, -900, 1, 0, "out", 6),
  ],
  geometry: [{ kind: "cylinder", center: [0, 0, -900], radius: 100, height: 950, axis: "z" }],
  symbol: [
    { kind: "circle", center: [0, 0], radius: 160 },
    { kind: "text", at: [0, 0], text: "CO", heightMm: 120, anchor: "middle" },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Below-grade precast concrete gravity grease interceptor (1,500 gal nominal, 6 in. ports). */
export const GREASE_INTERCEPTOR_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Grease interceptor",
  typeName: "1500 gal precast concrete",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    pipeConnector("in", "Kitchen waste inlet", UTILITY_SERVICE.sanitary, -1219, 0, -900, -1, 0, "in", 6),
    pipeConnector("out", "Effluent outlet", UTILITY_SERVICE.sanitary, 1219, 0, -900, 1, 0, "out", 6),
  ],
  geometry: [{ kind: "box", center: [0, 0, -1067], size: [2438, 1524, 1828] }],
  symbol: [
    { kind: "rect", center: [0, 0], size: [2438, 1524] },
    { kind: "line", from: [0, -762], to: [0, 762] },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Cast-in-place concrete thrust block resisting horizontal fitting thrust. */
export const THRUST_BLOCK_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Thrust block",
  typeName: "Concrete reaction block",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [],
  geometry: [{ kind: "box", center: [0, 0, -1067], size: [914, 914, 610] }],
  symbol: [
    { kind: "polyline", points: [[-300, -300], [300, -300], [450, 300], [-450, 300]], closed: true },
  ],
  tagFields: [],
  source: PART_SOURCE,
});

/** Building roof leader / downspout tie-in transitioning to site storm lateral (6 in.). */
export const ROOF_LEADER_TIE_IN_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Roof leader tie-in",
  typeName: "6 in. storm transition",
  category: "pipe_accessory",
  typeParams: [],
  typeValues: {},
  instanceParams: [],
  connectors: [
    pipeConnector("in", "Building leader", CIVIL_STORM_SERVICE, 0, 0, 300, 0, 0, "in", 6, 1),
    pipeConnector("out", "Site storm lateral", CIVIL_STORM_SERVICE, 250, 0, -610, 1, 0, "out", 6),
  ],
  geometry: [{ kind: "cylinder", center: [0, 0, -610], radius: 130, height: 1000, axis: "z" }],
  symbol: [
    { kind: "circle", center: [0, 0], radius: 180 },
    { kind: "text", at: [0, 0], text: "RL", heightMm: 120, anchor: "middle" },
  ],
  tagFields: [],
  source: PART_SOURCE,
});
