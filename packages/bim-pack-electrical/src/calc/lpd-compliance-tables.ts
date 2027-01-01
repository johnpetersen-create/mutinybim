// SPDX-License-Identifier: Apache-2.0
import type { Citation } from "@permitzip/bim-calc";

/**
 * Published Interior Lighting Power Density (LPD) allowance tables for
 * ASHRAE/IES Standard 90.1-2022, ASHRAE/IES Standard 90.1-2019, and IECC 2021.
 *
 * All values are in W/ft². Jurisdictional amendments or custom allowances can
 * always be supplied explicitly with `{ value, source }` overrides.
 */

export const LPD_CODE_EDITIONS = ["ashrae_90_1_2022", "ashrae_90_1_2019", "iecc_2021"] as const;
export type LpdCodeEdition = (typeof LPD_CODE_EDITIONS)[number];

export interface LpdEditionMeta {
  readonly id: LpdCodeEdition;
  readonly label: string;
  readonly code: string;
  readonly edition: string;
  readonly buildingAreaTable: string;
  readonly spaceBySpaceTable: string;
  readonly tradeOffClause: string;
  readonly additionalAllowanceClause: string;
  readonly pafTable: string;
}

export const LPD_EDITION_META: Readonly<Record<LpdCodeEdition, LpdEditionMeta>> = {
  ashrae_90_1_2022: {
    id: "ashrae_90_1_2022",
    label: "ASHRAE 90.1-2022",
    code: "ASHRAE/IES 90.1",
    edition: "2022",
    buildingAreaTable: "Table 9.5.1",
    spaceBySpaceTable: "Table 9.5.2.1-1",
    tradeOffClause: "§9.5.2.2",
    additionalAllowanceClause: "§9.5.2.2",
    pafTable: "Table 9.6.3",
  },
  ashrae_90_1_2019: {
    id: "ashrae_90_1_2019",
    label: "ASHRAE 90.1-2019",
    code: "ASHRAE/IES 90.1",
    edition: "2019",
    buildingAreaTable: "Table 9.5.1",
    spaceBySpaceTable: "Table 9.6.1",
    tradeOffClause: "§9.6.2",
    additionalAllowanceClause: "§9.6.2",
    pafTable: "Table 9.6.3",
  },
  iecc_2021: {
    id: "iecc_2021",
    label: "IECC 2021",
    code: "IECC",
    edition: "2021",
    buildingAreaTable: "Table C405.3.2(1)",
    spaceBySpaceTable: "Table C405.3.2(2)",
    tradeOffClause: "§C405.3.2.2",
    additionalAllowanceClause: "§C405.3.2.2.1",
    pafTable: "Table C405.3.2.2.1",
  },
};

export interface LpdBuildingAreaRow {
  readonly label: string;
  readonly lpd: Readonly<Record<LpdCodeEdition, number>>;
}

/**
 * Building-Area Method LPD allowances (W/ft²):
 * - ASHRAE 90.1-2022 Table 9.5.1
 * - ASHRAE 90.1-2019 Table 9.5.1
 * - IECC 2021 Table C405.3.2(1)
 */
export const LPD_BUILDING_AREA_TABLE = {
  office: { label: "Office", lpd: { ashrae_90_1_2022: 0.62, ashrae_90_1_2019: 0.64, iecc_2021: 0.64 } },
  retail: { label: "Retail", lpd: { ashrae_90_1_2022: 0.78, ashrae_90_1_2019: 0.84, iecc_2021: 0.84 } },
  school_university: { label: "School / University", lpd: { ashrae_90_1_2022: 0.70, ashrae_90_1_2019: 0.72, iecc_2021: 0.72 } },
  hospital: { label: "Hospital", lpd: { ashrae_90_1_2022: 0.92, ashrae_90_1_2019: 0.96, iecc_2021: 0.96 } },
  healthcare_clinic: { label: "Health Care Clinic", lpd: { ashrae_90_1_2022: 0.77, ashrae_90_1_2019: 0.81, iecc_2021: 0.81 } },
  warehouse: { label: "Warehouse", lpd: { ashrae_90_1_2022: 0.45, ashrae_90_1_2019: 0.45, iecc_2021: 0.45 } },
  manufacturing: { label: "Manufacturing Facility", lpd: { ashrae_90_1_2022: 0.82, ashrae_90_1_2019: 0.82, iecc_2021: 0.82 } },
  hotel_motel: { label: "Hotel / Motel", lpd: { ashrae_90_1_2022: 0.53, ashrae_90_1_2019: 0.56, iecc_2021: 0.56 } },
  dining_cafeteria: { label: "Dining: Cafeteria / Fast Food", lpd: { ashrae_90_1_2022: 0.70, ashrae_90_1_2019: 0.76, iecc_2021: 0.76 } },
  multifamily: { label: "Multifamily", lpd: { ashrae_90_1_2022: 0.45, ashrae_90_1_2019: 0.45, iecc_2021: 0.45 } },
  gymnasium: { label: "Gymnasium", lpd: { ashrae_90_1_2022: 0.75, ashrae_90_1_2019: 0.76, iecc_2021: 0.76 } },
  library: { label: "Library", lpd: { ashrae_90_1_2022: 0.83, ashrae_90_1_2019: 0.83, iecc_2021: 0.83 } },
  parking_garage: { label: "Parking Garage", lpd: { ashrae_90_1_2022: 0.17, ashrae_90_1_2019: 0.18, iecc_2021: 0.18 } },
  workshop: { label: "Workshop", lpd: { ashrae_90_1_2022: 0.86, ashrae_90_1_2019: 0.91, iecc_2021: 0.91 } },
  automotive_facility: { label: "Automotive Facility", lpd: { ashrae_90_1_2022: 0.73, ashrae_90_1_2019: 0.75, iecc_2021: 0.75 } },
  convention_center: { label: "Convention Center", lpd: { ashrae_90_1_2022: 0.64, ashrae_90_1_2019: 0.64, iecc_2021: 0.64 } },
  courthouse: { label: "Courthouse", lpd: { ashrae_90_1_2022: 0.75, ashrae_90_1_2019: 0.79, iecc_2021: 0.79 } },
  fire_station: { label: "Fire Station", lpd: { ashrae_90_1_2022: 0.56, ashrae_90_1_2019: 0.56, iecc_2021: 0.56 } },
  museum: { label: "Museum", lpd: { ashrae_90_1_2022: 0.56, ashrae_90_1_2019: 0.55, iecc_2021: 0.55 } },
  religious_building: { label: "Religious Building", lpd: { ashrae_90_1_2022: 0.66, ashrae_90_1_2019: 0.67, iecc_2021: 0.67 } },
} as const satisfies Readonly<Record<string, LpdBuildingAreaRow>>;

export type LpdBuildingType = keyof typeof LPD_BUILDING_AREA_TABLE;
export const LPD_BUILDING_TYPES = Object.keys(LPD_BUILDING_AREA_TABLE) as readonly LpdBuildingType[];

export interface LpdSpaceTypeRow {
  readonly label: string;
  /** Published Room Cavity Ratio (RCR) threshold; null when an RCR threshold does not apply. */
  readonly rcrThreshold: number | null;
  readonly lpd: Readonly<Record<LpdCodeEdition, number>>;
}

/**
 * Space-by-Space Method LPD allowances (W/ft²) and RCR thresholds:
 * - ASHRAE 90.1-2022 Table 9.5.2.1-1
 * - ASHRAE 90.1-2019 Table 9.6.1
 * - IECC 2021 Table C405.3.2(2)
 */
export const LPD_SPACE_TYPE_TABLE = {
  office_enclosed: { label: "Office - Enclosed", rcrThreshold: 8, lpd: { ashrae_90_1_2022: 0.74, ashrae_90_1_2019: 0.74, iecc_2021: 0.74 } },
  office_open_plan: { label: "Office - Open Plan", rcrThreshold: 4, lpd: { ashrae_90_1_2022: 0.61, ashrae_90_1_2019: 0.61, iecc_2021: 0.61 } },
  conference_meeting: { label: "Conference / Meeting / Multipurpose", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.88, ashrae_90_1_2019: 0.97, iecc_2021: 0.97 } },
  corridor: { label: "Corridor", rcrThreshold: null, lpd: { ashrae_90_1_2022: 0.41, ashrae_90_1_2019: 0.41, iecc_2021: 0.41 } },
  lobby: { label: "Lobby", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.84, ashrae_90_1_2019: 0.84, iecc_2021: 0.84 } },
  restroom: { label: "Restroom", rcrThreshold: 8, lpd: { ashrae_90_1_2022: 0.63, ashrae_90_1_2019: 0.63, iecc_2021: 0.63 } },
  mechanical_electrical_room: { label: "Electrical / Mechanical Room", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.43, ashrae_90_1_2019: 0.43, iecc_2021: 0.43 } },
  stairway: { label: "Stairway", rcrThreshold: 10, lpd: { ashrae_90_1_2022: 0.49, ashrae_90_1_2019: 0.49, iecc_2021: 0.49 } },
  classroom_lecture: { label: "Classroom / Lecture Hall / Training", rcrThreshold: 4, lpd: { ashrae_90_1_2022: 0.71, ashrae_90_1_2019: 0.71, iecc_2021: 0.71 } },
  dining_cafeteria: { label: "Dining - Cafeteria / Fast Food", rcrThreshold: 4, lpd: { ashrae_90_1_2022: 0.40, ashrae_90_1_2019: 0.40, iecc_2021: 0.40 } },
  kitchen_food_prep: { label: "Food Preparation Area", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.92, ashrae_90_1_2019: 1.09, iecc_2021: 1.09 } },
  storage_active: { label: "Storage - Active", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.43, ashrae_90_1_2019: 0.43, iecc_2021: 0.43 } },
  storage_inactive: { label: "Storage - Inactive", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.28, ashrae_90_1_2019: 0.28, iecc_2021: 0.28 } },
  retail_sales_area: { label: "Retail - Sales Area", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.84, ashrae_90_1_2019: 1.05, iecc_2021: 0.84 } },
  exam_treatment_room: { label: "Health Care - Exam / Treatment Room", rcrThreshold: 8, lpd: { ashrae_90_1_2022: 1.16, ashrae_90_1_2019: 1.40, iecc_2021: 1.40 } },
  patient_room: { label: "Health Care - Patient Room", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.68, ashrae_90_1_2019: 0.68, iecc_2021: 0.68 } },
  laboratory: { label: "Laboratory (Classrooms / Research)", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 1.11, ashrae_90_1_2019: 1.11, iecc_2021: 1.11 } },
  workshop: { label: "Workshop", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 1.26, ashrae_90_1_2019: 1.26, iecc_2021: 1.26 } },
  warehouse_fine_material: { label: "Warehouse - Fine Material Storage", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.58, ashrae_90_1_2019: 0.58, iecc_2021: 0.58 } },
  warehouse_medium_bulky: { label: "Warehouse - Medium to Bulky Palletized", rcrThreshold: 4, lpd: { ashrae_90_1_2022: 0.33, ashrae_90_1_2019: 0.33, iecc_2021: 0.33 } },
  loading_dock_interior: { label: "Loading Dock - Interior", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.51, ashrae_90_1_2019: 0.51, iecc_2021: 0.51 } },
  lounge_breakroom: { label: "Lounge / Breakroom", rcrThreshold: 4, lpd: { ashrae_90_1_2022: 0.59, ashrae_90_1_2019: 0.59, iecc_2021: 0.59 } },
  copy_print_room: { label: "Copy / Print Room", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.31, ashrae_90_1_2019: 0.31, iecc_2021: 0.31 } },
  server_room_data: { label: "Computer / Server Room", rcrThreshold: 6, lpd: { ashrae_90_1_2022: 0.94, ashrae_90_1_2019: 0.94, iecc_2021: 0.94 } },
  gymnasium_playing: { label: "Gymnasium / Fitness - Playing Area", rcrThreshold: 4, lpd: { ashrae_90_1_2022: 0.85, ashrae_90_1_2019: 0.85, iecc_2021: 0.85 } },
  parking_garage_area: { label: "Parking Garage - Garage Area", rcrThreshold: null, lpd: { ashrae_90_1_2022: 0.13, ashrae_90_1_2019: 0.13, iecc_2021: 0.13 } },
} as const satisfies Readonly<Record<string, LpdSpaceTypeRow>>;

export type LpdSpaceType = keyof typeof LPD_SPACE_TYPE_TABLE;
export const LPD_SPACE_TYPES = Object.keys(LPD_SPACE_TYPE_TABLE) as readonly LpdSpaceType[];

/** Conservative cap on Control Power Adjustment Factor (PAF) per ASHRAE 90.1 Table 9.6.3. */
export const MAX_PAF_FACTOR = 0.30;

export function isLpdBuildingType(value: string): value is LpdBuildingType {
  return Object.prototype.hasOwnProperty.call(LPD_BUILDING_AREA_TABLE, value);
}

export function isLpdSpaceType(value: string): value is LpdSpaceType {
  return Object.prototype.hasOwnProperty.call(LPD_SPACE_TYPE_TABLE, value);
}

export function lpdCodeCite(edition: LpdCodeEdition, clause: string, detail?: string): Citation {
  const meta = LPD_EDITION_META[edition];
  return {
    source: "code",
    code: meta.code,
    edition: meta.edition,
    clause,
    ...(detail ? { detail } : {}),
    text: `${meta.label} ${clause}${detail ? `, ${detail}` : ""}`,
  };
}

export function lpdOverrideCite(label: string, source: string): Citation {
  return {
    source: "design_criteria",
    code: "Caller-supplied allowance",
    edition: null,
    clause: label,
    detail: source,
    text: `${label}: ${source}`,
  };
}
