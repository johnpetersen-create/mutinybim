// SPDX-License-Identifier: Apache-2.0
import type { PackParameterSet } from "@permitzip/bim-pack/runtime";

export const INTERIOR_PARAM_SET_ID = "residential.interiors" as const;
export const INTERIOR_READ_ID = "residential.interior_takeoff" as const;
export const INTERIOR_CALC_ID = "residential.drywall_and_paint_order" as const;

export const INTERIOR_LINT = {
  bathFixtureClearance: "residential.bath_fixture_clearance",
  kitchenWorkAisle: "residential.kitchen_work_aisle",
} as const;

export const CABINET_KINDS = [
  "base",
  "sink_base",
  "drawer_base",
  "corner_base",
  "wall_upper",
  "tall_pantry",
  "island_base",
  "bath_vanity",
  "tub_shower",
  "appliance_floor",
] as const;

export type CabinetKind = (typeof CABINET_KINDS)[number];

export const FIXTURE_KINDS = [
  "toilet",
  "lavatory",
  "tub",
  "shower",
  "range",
  "refrigerator",
  "dishwasher",
] as const;

export type FixtureKind = (typeof FIXTURE_KINDS)[number];

export const FLOORING_KINDS = [
  "lvp",
  "hardwood",
  "carpet",
  "sheet_vinyl",
  "tile",
  "polished_concrete",
] as const;

export type FlooringKind = (typeof FLOORING_KINDS)[number];

export const CEILING_FINISHES = [
  "drywall",
  "tongue_and_groove",
  "open",
] as const;

export type CeilingFinish = (typeof CEILING_FINISHES)[number];

export const INTERIOR_PARAM = {
  cabinetKind: "residential.cabinet_kind",
  deductFromFlooring: "residential.deduct_from_flooring",
  doorCount: "residential.door_count",
  drawerCount: "residential.drawer_count",
  fixtureKind: "residential.fixture_kind",

  flooringKind: "residential.flooring_kind",
  flooringCartonAreaFt2: "residential.flooring_carton_area_ft2",
  flooringWastePct: "residential.flooring_waste_pct",
  drywallSheetLengthMm: "residential.drywall_sheet_length_mm",
  ceilingFinish: "residential.ceiling_finish",
  ceilingSlopeFactor: "residential.ceiling_slope_factor",
  paintCoatsPrimer: "residential.paint_coats_primer",
  paintCoatsFinish: "residential.paint_coats_finish",
  paintCoverageFt2PerGal: "residential.paint_coverage_ft2_per_gal",
  wetWallBackerHeightMm: "residential.wet_wall_backer_height_mm",
} as const;

/** Registered classes covering casework/furniture components and plumbing/generic parts. */
const FIXTURE_CLASSES = ["arch.component", "mep.plumbing_fixture", "gen.generic_model"] as const;
const ROOM_CLASSES = ["arch.room"] as const;
const WET_BACKER_CLASSES = ["arch.room", "arch.wall"] as const;

/**
 * Interior finish, casework footprint, hardware count, vaulted ceiling, and
 * wet-zone backer parameters. Complements kernel baseboard/crown (`roomTrimTakeoff`),
 * casework straight-run grouping (`caseworkRuns`), and material-recipe wall paint
 * (`wallPaintTakeoff`) without duplicating them.
 */
export const INTERIOR_PARAMETER_SETS: readonly PackParameterSet[] = [
  {
    id: INTERIOR_PARAM_SET_ID,
    label: "Kitchen, bath, casework & interior finishes",
    parameters: [
      {
        key: INTERIOR_PARAM.cabinetKind,
        label: "Casework / cabinet kind",
        classes: FIXTURE_CLASSES,
        valueType: "choice",
        choices: [...CABINET_KINDS],
        group: "Interior casework",
        description: "Classifies casework boxes for linear-foot rollups, flooring deductions, and aisle screening.",
      },
      {
        key: INTERIOR_PARAM.deductFromFlooring,
        label: "Deduct footprint from flooring",
        classes: FIXTURE_CLASSES,
        valueType: "boolean",
        group: "Interior casework",
        description: "Overrides default net flooring deduction (default deducts floor-mounted cabinets, islands, vanities, tubs, and showers; excludes uppers and freestanding appliances).",
      },
      {
        key: INTERIOR_PARAM.doorCount,
        label: "Cabinet door count",
        classes: FIXTURE_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Interior casework",
        description: "Number of hinged cabinet doors on this unit (used for pulls/knobs and hinge totals).",
      },
      {
        key: INTERIOR_PARAM.drawerCount,
        label: "Cabinet drawer count",
        classes: FIXTURE_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Interior casework",
        description: "Number of drawers on this unit (used for pulls/knobs and drawer-slide totals).",
      },
      {
        key: INTERIOR_PARAM.fixtureKind,
        label: "Residential fixture kind",
        classes: FIXTURE_CLASSES,
        valueType: "choice",
        choices: [...FIXTURE_KINDS],
        group: "Interior fixtures",
        description: "Tags bath and kitchen fixtures for wet-wall backer detection, flooring deductions, and clearance screening.",
      },
      {
        key: INTERIOR_PARAM.flooringKind,
        label: "Flooring finish kind",
        classes: ROOM_CLASSES,
        valueType: "choice",
        choices: [...FLOORING_KINDS],
        group: "Interior finishes",
        description: "Finished floor material for net area and carton takeoff.",
      },
      {
        key: INTERIOR_PARAM.flooringCartonAreaFt2,
        label: "Flooring carton coverage (ft²)",
        classes: ROOM_CLASSES,
        valueType: "quantity",
        kind: "area",
        unit: "ft2",
        group: "Interior finishes",
        description: "Manufacturer-stated finished area per carton or box.",
      },
      {
        key: INTERIOR_PARAM.flooringWastePct,
        label: "Flooring waste allowance",
        classes: ROOM_CLASSES,
        valueType: "quantity",
        kind: "dimensionless",
        unit: "%",
        group: "Interior finishes",
        description: "Extra percentage added to net finished floor area before rounding up to full cartons.",
      },
      {
        key: INTERIOR_PARAM.drywallSheetLengthMm,
        label: "Drywall sheet length",
        classes: ROOM_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Interior finishes",
        description: "Sheet length for 4 ft wide drywall (2438.4 mm = 4x8, 3048 mm = 4x10, 3657.6 mm = 4x12).",
      },
      {
        key: INTERIOR_PARAM.ceilingFinish,
        label: "Ceiling finish",
        classes: ROOM_CLASSES,
        valueType: "choice",
        choices: [...CEILING_FINISHES],
        group: "Interior finishes",
        description: "Controls whether ceiling area feeds drywall sheets and ceiling paint, tongue-and-groove boards, or open framing.",
      },
      {
        key: INTERIOR_PARAM.ceilingSlopeFactor,
        label: "Ceiling slope factor",
        classes: ROOM_CLASSES,
        valueType: "quantity",
        kind: "dimensionless",
        unit: "1",
        group: "Interior finishes",
        description: "Multiplier from flat room plan area to sloped ceiling surface area (1.0 flat; sqrt(1 + (rise/12)^2), e.g. 13/12 for 5:12 pitch).",
      },
      {
        key: INTERIOR_PARAM.paintCoatsPrimer,
        label: "Primer coats",
        classes: ROOM_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Interior finishes",
        description: "Number of primer coats applied to drywall walls (and drywall ceilings when painted).",
      },
      {
        key: INTERIOR_PARAM.paintCoatsFinish,
        label: "Finish paint coats",
        classes: ROOM_CLASSES,
        valueType: "quantity",
        kind: "count",
        unit: "ea",
        group: "Interior finishes",
        description: "Number of finish paint coats applied to drywall walls and drywall ceilings.",
      },
      {
        key: INTERIOR_PARAM.paintCoverageFt2PerGal,
        label: "Paint coverage (ft²/gal)",
        classes: ROOM_CLASSES,
        valueType: "quantity",
        kind: "dimensionless",
        unit: "1",
        group: "Interior finishes",
        description: "Stated single-coat coverage rate in square feet per US gallon from the coating data sheet.",
      },
      {
        key: INTERIOR_PARAM.wetWallBackerHeightMm,
        label: "Wet-wall backer height",
        classes: WET_BACKER_CLASSES,
        valueType: "quantity",
        kind: "length",
        unit: "mm",
        group: "Interior finishes",
        description: "Height above floor for cement backer board / waterproofing membrane behind tubs and showers (default 1828.8 mm / 72 in.).",
      },
    ],
  },
];
