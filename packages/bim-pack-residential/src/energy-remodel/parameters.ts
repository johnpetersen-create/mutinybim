// SPDX-License-Identifier: Apache-2.0
import type { BimElement } from "@permitzip/bim-kernel";
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";
import { readStringValue, type Elements } from "../geometry";

export const ENERGY_REMODEL_PARAM_SET_ID = "residential.energy_and_remodel" as const;

export const ENERGY_ENVELOPE_VOCABULARY_ID = "residential.energy_envelope" as const;
export const ENERGY_SCREENING_PROVISION_SET_ID = "residential_energy_screening" as const;
export const ENERGY_SCREENING_NOTICE =
  "screening defaults; verify local energy code / ORSC for permit work";

export const OCCUPANCY_SCOPES = [
  "irc_dwelling",
  "accessory_garage",
  "commercial",
] as const;

export type OccupancyScope = (typeof OCCUPANCY_SCOPES)[number];

export const GARAGE_DOOR_MATERIALS = ["solid_wood", "solid_steel", "honeycomb_core_steel"] as const;
export const WALL_THERMAL_TYPES = ["wood_frame", "mass", "basement", "crawlspace"] as const;
export type WallThermalType = (typeof WALL_THERMAL_TYPES)[number];

export const ENERGY_REMODEL_PARAM = {
  climateZone: "residential.climate_zone",
  wallThermalType: "residential.wall_thermal_type",
  slabEdgeRValue: "residential.slab_edge_r_value",
  slabInsulationDepthFt: "residential.slab_insulation_depth_ft",
  slabFFactor: "residential.slab_f_factor",
  slabHeated: "residential.slab_heated",
  occupancyScope: "residential.occupancy_scope",

  sprinkleredDwelling: "residential.sprinklered_dwelling",
  guardLocation: "residential.guard_location",
  fireSeparationDistanceMm: "residential.fire_separation_distance_mm",
  eaveProjectionMm: "residential.eave_projection_mm",
  garageSeparationGypsumMm: "residential.garage_separation_gypsum_mm",
  garageCeilingTypeX: "residential.garage_ceiling_type_x",
  garageDoorMaterial: "residential.garage_door_material",
  garageDoorThicknessMm: "residential.garage_door_thickness_mm",
  doorSelfLatching: "residential.door_self_latching",
  doorSelfClosing: "residential.door_self_closing",
  stairHeadroomMm: "residential.stair_headroom_mm",

  shoringAndHeaderPlanned: "residential.shoring_and_header_planned",
  existingYearBuilt: "residential.existing_year_built",
} as const;

export const ENERGY_REMODEL_CALC_ID = "residential.energy_ua_tradeoff" as const;
export const ENERGY_REMODEL_READ_ID = "residential.remodel_scope" as const;
export const ENERGY_UA_AUDIT_READ_ID = "residential.energy_ua_audit" as const;

export const ENERGY_REMODEL_LINT = {
  envelopeThermalCheck: "residential.envelope_thermal_check",
  garageDwellingSeparation: "residential.garage_dwelling_separation",
  propertyLineSeparation: "residential.property_line_separation",
  ircStairAndGuard: "residential.irc_stair_and_guard",
  remodelBearingCutIn: "residential.remodel_bearing_cut_in",
} as const;

const ENVELOPE_CLASSES = ["arch.wall", "arch.window", "arch.door", "arch.slab", "arch.roof", "arch.ceiling"] as const;
const INSULATED_CLASSES = ["arch.wall", "arch.slab", "arch.roof", "arch.ceiling"] as const;
const SCOPE_CLASSES = ["arch.room", "arch.wall", "arch.stair", "arch.railing", "arch.slab", "arch.roof", "arch.ceiling"] as const;
const WALL_CLASSES = ["arch.wall"] as const;
const OPENING_DOOR_CLASSES = ["arch.door"] as const;
const SLAB_CLASSES = ["arch.slab"] as const;
const STAIR_CLASSES = ["arch.stair"] as const;
const REMODEL_YEAR_CLASSES = ["arch.room", "arch.wall", "arch.slab", "arch.roof", "arch.ceiling", "arch.window", "arch.door"] as const;
const SHORING_CLASSES = ["arch.wall", "arch.window", "arch.door", "arch.plain_opening"] as const;

/**
 * Residential energy, IRC separation, stair/guard scoping, and remodel/addition
 * parameters contributed on `PARAMETER_SET_POINT`.
 */
export const ENERGY_REMODEL_PARAMETER_SETS: readonly PackParameterSet[] = [
  {
    id: ENERGY_REMODEL_PARAM_SET_ID,
    label: "Residential energy, separation & remodel",
    parameters: [
      {
        key: ENERGY_REMODEL_PARAM.climateZone,
        label: "IECC climate zone",
        classes: [...ENVELOPE_CLASSES, "arch.room"],
        valueType: "text",
        maxLength: 32,
        group: "Residential energy",
        description: "Project climate zone identifier (for example 4C or 5B) for screening notes.",
      },
      {
        key: ENERGY_REMODEL_PARAM.wallThermalType,
        label: "Wall thermal assembly category",
        classes: WALL_CLASSES,
        valueType: "choice",
        choices: [...WALL_THERMAL_TYPES],
        group: "Residential energy",
        description: "Thermal wall category (above-grade wood frame, mass wall, below-grade basement wall, or conditioned crawlspace wall).",
      },
      {
        key: ENERGY_REMODEL_PARAM.slabEdgeRValue,
        label: "Slab-edge insulation R-value",
        classes: SLAB_CLASSES,
        valueType: "quantity",
        kind: "thermal_resistance_area",
        unit: "h.ft2.degF/Btu",
        group: "Residential energy",
        description: "Stated slab-on-grade perimeter insulation R-value for screening checks.",
      },
      {
        key: ENERGY_REMODEL_PARAM.slabInsulationDepthFt,
        label: "Slab-edge insulation depth",
        classes: SLAB_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "ft",
        group: "Residential energy",
        description: "Slab-on-grade perimeter insulation depth/extent (ft) for IECC R402 screening.",
      },
      {
        key: ENERGY_REMODEL_PARAM.slabFFactor,
        label: "Slab perimeter heat-loss F-factor",
        classes: SLAB_CLASSES,
        valueType: "quantity",
        kind: "thermal_conductivity",
        unit: "Btu/h.ft.degF",
        group: "Residential energy",
        description: "Stated slab-on-grade perimeter F-factor (Btu/h·ft·°F) for Total UA tradeoff screening.",
      },
      {
        key: ENERGY_REMODEL_PARAM.slabHeated,
        label: "Heated slab",
        classes: SLAB_CLASSES,
        valueType: "boolean",
        group: "Residential energy",
        description: "Marks a radiant-heated slab requiring higher slab-edge insulation screening defaults.",
      },
      {
        key: ENERGY_REMODEL_PARAM.occupancyScope,
        label: "Occupancy code scope",
        classes: SCOPE_CLASSES,
        valueType: "choice",
        choices: [...OCCUPANCY_SCOPES],
        group: "Residential code",
        description: "Opt-in scope separating IRC dwelling checks from accessory garages and IBC commercial elements.",
      },
      {
        key: ENERGY_REMODEL_PARAM.sprinkleredDwelling,
        label: "Dwelling sprinklered throughout",
        classes: WALL_CLASSES,
        valueType: "boolean",
        group: "Fire separation",
        description: "Use Table R302.1(2) only for a dwelling protected throughout by a qualifying automatic sprinkler system. Applies to this wall.",
      },
      {
        key: ENERGY_REMODEL_PARAM.guardLocation,
        label: "Guard location",
        classes: ["arch.railing"],
        valueType: "choice",
        choices: ["level", "open_stair", "open_stair_handrail"],
        group: "Residential code",
        description: "Open stair is the side of a flight measured vertically from its nosings. Use level for landings. Select open_stair_handrail when the guard top is the handrail.",
      },
      {
        key: ENERGY_REMODEL_PARAM.fireSeparationDistanceMm,
        label: "Fire separation distance to lot line",
        classes: WALL_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Fire separation",
        description: "Perpendicular distance from exterior wall face to property line (IRC R302.1 screening).",
      },
      {
        key: ENERGY_REMODEL_PARAM.eaveProjectionMm,
        label: "Eave / cornice projection",
        classes: ["arch.wall", "arch.roof"],
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Fire separation",
        description: "Horizontal projection extending from the exterior wall toward the property line.",
      },
      {
        key: ENERGY_REMODEL_PARAM.garageSeparationGypsumMm,
        label: "Garage separation gypsum thickness",
        classes: [...INSULATED_CLASSES, "arch.room"],
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Fire separation",
        description: "Gypsum board thickness on the garage side (12.7 mm [1/2 in.] wall, 15.875 mm [5/8 in.] Type X below habitable room).",
      },
      {
        key: ENERGY_REMODEL_PARAM.garageCeilingTypeX,
        label: "Type X gypsum at garage ceiling",
        classes: ["arch.room"],
        valueType: "boolean",
        group: "Fire separation",
        description: "Type X protection beneath habitable rooms. State the ceiling thickness on the garage room.",
      },
      {
        key: ENERGY_REMODEL_PARAM.garageDoorMaterial,
        label: "Garage separation door construction",
        classes: OPENING_DOOR_CLASSES,
        valueType: "choice",
        choices: [...GARAGE_DOOR_MATERIALS],
        group: "Fire separation",
        description: "Prescriptive door construction alternative to a 20-minute rating under IRC R302.5.1.",
      },
      {
        key: ENERGY_REMODEL_PARAM.garageDoorThicknessMm,
        label: "Garage separation door leaf thickness",
        classes: OPENING_DOOR_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Fire separation",
        description: "Leaf thickness for the solid wood or steel construction alternative.",
      },
      {
        key: ENERGY_REMODEL_PARAM.doorSelfLatching,
        label: "Self-latching door",
        classes: OPENING_DOOR_CLASSES,
        valueType: "boolean",
        group: "Fire separation",
        description: "Whether the garage-to-dwelling door self-latches (IRC R302.5.1).",
      },
      {
        key: ENERGY_REMODEL_PARAM.doorSelfClosing,
        label: "Self-closing or automatic-closing door device",
        classes: OPENING_DOOR_CLASSES,
        valueType: "boolean",
        group: "Fire separation",
        description: "Whether the garage-to-dwelling door is equipped with a self-closing or automatic-closing device (IRC R302.5.1).",
      },
      {
        key: ENERGY_REMODEL_PARAM.stairHeadroomMm,
        label: "Stair headroom clearance",
        classes: STAIR_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Residential code",
        description: "Minimum vertical headroom clearance above the stair nosing line (IRC R311.7.2 screening).",
      },
      {
        key: ENERGY_REMODEL_PARAM.shoringAndHeaderPlanned,
        label: "Shoring and header planned",
        classes: SHORING_CLASSES,
        valueType: "boolean",
        group: "Remodel & phasing",
        description: "Confirms temporary shoring and replacement header design are planned for a cut-in opening.",
      },
      {
        key: ENERGY_REMODEL_PARAM.existingYearBuilt,
        label: "Existing structure year built",
        classes: REMODEL_YEAR_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Remodel & phasing",
        description: "Construction year used for EPA Lead RRP (<1978) and asbestos survey (<1990) screening notices.",
      },
    ],
  },
];

export function readOccupancyScope(elements: Elements, el: BimElement): OccupancyScope | undefined {
  const raw = readStringValue(elements, el, ENERGY_REMODEL_PARAM.occupancyScope);
  if (raw === "irc_dwelling" || raw === "accessory_garage" || raw === "commercial") return raw;
  return undefined;
}

export function readRawNum(el: BimElement, key: string): number | undefined {
  const rec: Readonly<Record<string, unknown>> = { ...el };
  const val = rec[key];
  return typeof val === "number" && Number.isFinite(val) ? val : undefined;
}
