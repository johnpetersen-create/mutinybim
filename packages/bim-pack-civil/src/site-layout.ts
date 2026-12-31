import {
  partTypeDefinitionSchema,
  type ElementKind,
  type ExistingConditionsRow,
  type PartTypeDefinition,
  type ZonePurposeDef,
} from "@permitzip/bim-kernel";
import type { PackClass, PackParameterSet } from "@permitzip/bim-pack/runtime";
import { CIVIL_MATERIAL } from "./materials";

/**
 * Commercial site layout, parcels/setbacks/easements, phased E&SC, landscaping,
 * and vehicle swept-path catalog for the Civil add-on (Issue #318).
 *
 * Built strictly on the shared kernel contract (`ZONE_PURPOSE_POINT`,
 * `CLASS_POINT`, `PARAMETER_SET_POINT`, and `PartTypeDefinition`) with zero
 * kernel edits. Every IFC 4.3 hint uses `USERDEFINED` + a `SITE_*` `objectType`
 * so interior building MEP/architecture IFC imports are never shadowed.
 */

export const SITE_LAYOUT_CLASS = {
  // Parcels, setbacks & easements (outlined zones)
  parcel: "civil.parcel",
  setback: "civil.setback",
  easement: "civil.easement",

  // Site layout areas (outlined zones)
  parkingBay: "civil.parking_bay",
  pavementArea: "civil.pavement_area",
  sidewalk: "civil.sidewalk",
  openSpace: "civil.open_space",

  // Phased Erosion & Sediment Control (E&SC) areas (outlined zones)
  escLod: "civil.esc_lod",
  escStockpile: "civil.esc_stockpile",
  escSeedingZone: "civil.esc_seeding_zone",

  // Landscaping beds (outlined zones)
  landscapeBed: "civil.landscape_bed",
  irrigationZone: "civil.irrigation_zone",

  // Point-placed site layout, E&SC & landscaping elements (3D/2D parts)
  adaCurbRamp: "civil.ada_curb_ramp",
  dumpsterEnclosure: "civil.dumpster_enclosure",
  bollard: "civil.bollard",
  fireLaneSign: "civil.fire_lane_sign",
  escConstructionEntrance: "civil.esc_construction_entrance",
  escInletProtection: "civil.esc_inlet_protection",
  plant: "civil.plant",
} as const;

export type SiteLayoutClassId = (typeof SITE_LAYOUT_CLASS)[keyof typeof SITE_LAYOUT_CLASS];

/** Zone-backed site layout, zoning, E&SC, and landscape bed classes. */
export const SITE_LAYOUT_ZONE_CLASSES: readonly SiteLayoutClassId[] = [
  SITE_LAYOUT_CLASS.parcel,
  SITE_LAYOUT_CLASS.setback,
  SITE_LAYOUT_CLASS.easement,
  SITE_LAYOUT_CLASS.parkingBay,
  SITE_LAYOUT_CLASS.pavementArea,
  SITE_LAYOUT_CLASS.sidewalk,
  SITE_LAYOUT_CLASS.openSpace,
  SITE_LAYOUT_CLASS.escLod,
  SITE_LAYOUT_CLASS.escStockpile,
  SITE_LAYOUT_CLASS.escSeedingZone,
  SITE_LAYOUT_CLASS.landscapeBed,
  SITE_LAYOUT_CLASS.irrigationZone,
];

/** Part-backed site furnishings, E&SC BMP structures, and plantings. */
export const SITE_LAYOUT_PART_CLASSES: readonly SiteLayoutClassId[] = [
  SITE_LAYOUT_CLASS.adaCurbRamp,
  SITE_LAYOUT_CLASS.dumpsterEnclosure,
  SITE_LAYOUT_CLASS.bollard,
  SITE_LAYOUT_CLASS.fireLaneSign,
  SITE_LAYOUT_CLASS.escConstructionEntrance,
  SITE_LAYOUT_CLASS.escInletProtection,
  SITE_LAYOUT_CLASS.plant,
];

/** Custom civil zone purposes registered on `ZONE_PURPOSE_POINT`. */
export const CIVIL_SITE_ZONE_PURPOSES: readonly ZonePurposeDef[] = [
  { id: SITE_LAYOUT_CLASS.parcel, label: "Parcel boundary", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_PARCEL" } },
  { id: SITE_LAYOUT_CLASS.setback, label: "Building setback", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_SETBACK" } },
  { id: SITE_LAYOUT_CLASS.easement, label: "Site easement", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_EASEMENT" } },
  { id: SITE_LAYOUT_CLASS.parkingBay, label: "Parking bay", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_PARKING_BAY" } },
  { id: SITE_LAYOUT_CLASS.pavementArea, label: "Pavement / drive area", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_PAVEMENT" } },
  { id: SITE_LAYOUT_CLASS.sidewalk, label: "Sidewalk / walkway", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_SIDEWALK" } },
  { id: SITE_LAYOUT_CLASS.openSpace, label: "Open space", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_OPEN_SPACE" } },
  { id: SITE_LAYOUT_CLASS.escLod, label: "Limit of disturbance (LOD)", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_ESC_LOD" } },
  { id: SITE_LAYOUT_CLASS.escStockpile, label: "Topsoil stockpile", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_ESC_STOCKPILE" } },
  { id: SITE_LAYOUT_CLASS.escSeedingZone, label: "E&SC seeding / mulch zone", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_ESC_SEEDING" } },
  { id: SITE_LAYOUT_CLASS.irrigationZone, label: "Irrigation zone", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_IRRIGATION_ZONE" } },
  { id: SITE_LAYOUT_CLASS.landscapeBed, label: "Landscape bed", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_LANDSCAPE_BED" } },
];

/**
 * Site context that exists before construction, on `EXISTING_CONDITIONS_POINT`:
 * a parcel, setback or easement zone and an existing-ground surface are
 * created in the model's first phase (Existing), so a plan of any later phase
 * still draws the property line and the existing contours (#5).
 */
export const CIVIL_EXISTING_CONDITIONS: readonly ExistingConditionsRow[] = [
  { id: "civil.parcel_lines", label: "Parcels, setbacks and easements", kind: "zone", field: "purpose", values: [SITE_LAYOUT_CLASS.parcel, SITE_LAYOUT_CLASS.setback, SITE_LAYOUT_CLASS.easement] },
  { id: "civil.existing_ground", label: "Existing ground surfaces", kind: "civil.grading_surface", field: "role", values: ["existing"] },
];

export const SITE_LAYOUT_PARAM = {
  // Parcel & zoning
  /** Explicit reference to the conceptual lot of an alternative study, also stored on that lot. */
  massingStudy: "civil.massing_study",
  parcelNumber: "civil.parcel_number",
  zoningDistrict: "civil.zoning_district",
  deedRef: "civil.deed_ref",
  maxFar: "civil.max_far",
  maxImperviousPct: "civil.max_impervious_pct",
  minOpenSpacePct: "civil.min_open_space_pct",
  iteLandUseCode: "civil.ite_land_use_code",
  parkingRatioPer1000Sf: "civil.parking_ratio_per_1000sf",
  requiredLoadingSpaces: "civil.required_loading_spaces",
  frontSetbackFt: "civil.front_setback_ft",
  sideSetbackFt: "civil.side_setback_ft",
  rearSetbackFt: "civil.rear_setback_ft",
  frontSetbackMm: "civil.front_setback_mm",
  sideSetbackMm: "civil.side_setback_mm",
  rearSetbackMm: "civil.rear_setback_mm",
  heightCapMm: "civil.height_cap_mm",
  heightCapBasis: "civil.height_cap_basis",
  maxLotCoveragePct: "civil.max_lot_coverage_pct",
  recordedLotAreaMm2: "civil.recorded_lot_area_mm2",
  siteParcelRecordId: "civil.site_parcel_record_id",

  // Easement
  easementType: "civil.easement_type",
  easementGrantee: "civil.easement_grantee",
  easementWidthFt: "civil.easement_width_ft",
  instrumentRef: "civil.instrument_ref",

  // Parking & pavement
  stallType: "civil.stall_type",
  stallCount: "civil.stall_count",
  adaStallCount: "civil.ada_stall_count",
  adaVanStallCount: "civil.ada_van_stall_count",
  loadingSpaceCount: "civil.loading_space_count",
  pavementRole: "civil.pavement_role",
  pavementSection: "civil.pavement_section",
  openSpaceType: "civil.open_space_type",

  // E&SC
  escMeasureCode: "civil.esc_measure_code",
  escPhaseLabel: "civil.esc_phase_label",
  soilSeries: "civil.soil_series",
  soilHsg: "civil.soil_hsg",
  soilKFactor: "civil.soil_k_factor",
  waterTableDepthFt: "civil.water_table_depth_ft",
  stockpileHeightFt: "civil.stockpile_height_ft",
  seedingType: "civil.seeding_type",

  // Landscaping
  landscapeRole: "civil.landscape_role",
  botanicalName: "civil.botanical_name",
  commonName: "civil.common_name",
  plantCategory: "civil.plant_category",
  plantCaliperIn: "civil.plant_caliper_in",
  plantHeightFt: "civil.plant_height_ft",
  plantSpreadFt: "civil.plant_spread_ft",
  plantQuantity: "civil.plant_quantity",
  plantContainer: "civil.plant_container",

  // Swept-path
  designVehicle: "civil.design_vehicle",
  sweptClearanceFt: "civil.swept_clearance_ft",
} as const;

// Note: kernel recognition automatically adds explicit `el.classId` (recognition.ts),
// so matching `purpose` here recognizes zones created via EITHER `purpose` OR `classId`!
const byClassOrPurpose = (id: SiteLayoutClassId) => ({
  elementKinds: ["zone" as ElementKind],
  where: [{ path: "purpose", op: "equals" as const, value: id }],
});

const byPartClass = (id: SiteLayoutClassId) => ({
  elementKinds: ["part" as ElementKind],
  where: [{ path: "classId", op: "equals" as const, value: id }],
});

export const CIVIL_SITE_LAYOUT_CLASSES: readonly PackClass[] = [
  { id: SITE_LAYOUT_CLASS.parcel, label: "Parcel boundary", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_PARCEL" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.parcel), description: "Drawn property parcel polygon with zoning rules and metes-and-bounds geometry" },
  { id: SITE_LAYOUT_CLASS.setback, label: "Building setback", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_SETBACK" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.setback), description: "Buildable envelope inside required front, side, and rear zoning setbacks" },
  { id: SITE_LAYOUT_CLASS.easement, label: "Site easement", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_EASEMENT" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.easement), description: "Drawn utility, access, fire-lane, stormwater, or construction easement polygon" },
  { id: SITE_LAYOUT_CLASS.parkingBay, label: "Parking bay", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_PARKING_BAY" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.parkingBay), description: "Parametric parking bay with standard, compact, ADA, van-accessible, or loading stalls" },
  { id: SITE_LAYOUT_CLASS.pavementArea, label: "Pavement area", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_PAVEMENT" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.pavementArea), description: "Paved drive aisle, fire lane, loading apron, dumpster pad, or parking lot surface" },
  { id: SITE_LAYOUT_CLASS.sidewalk, label: "Sidewalk", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_SIDEWALK" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.sidewalk), description: "Concrete or paved pedestrian walkway / accessible route" },
  { id: SITE_LAYOUT_CLASS.openSpace, label: "Open space", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_OPEN_SPACE" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.openSpace), description: "Pervious or qualifying open-space area tracked for zoning open-space compliance" },
  { id: SITE_LAYOUT_CLASS.escLod, label: "Limit of disturbance (LOD)", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_ESC_LOD" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.escLod), description: "E&SC Limit of Disturbance boundary defining total disturbed acreage" },
  { id: SITE_LAYOUT_CLASS.escStockpile, label: "Topsoil stockpile", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_ESC_STOCKPILE" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.escStockpile), description: "Temporary topsoil stockpile area (TS) during construction clearing and grading" },
  { id: SITE_LAYOUT_CLASS.escSeedingZone, label: "E&SC seeding / mulch zone", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_ESC_SEEDING" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.escSeedingZone), description: "Temporary or permanent seeding and mulching stabilization zone (TS/PS/MU)" },
  { id: SITE_LAYOUT_CLASS.irrigationZone, label: "Irrigation zone", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_IRRIGATION_ZONE" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.irrigationZone), description: "Area served by irrigation devices, independent of zoning open-space calculations" },
  { id: SITE_LAYOUT_CLASS.landscapeBed, label: "Landscape bed", discipline: "civil", ifc: { entity: "IfcSpatialZone", predefinedType: "USERDEFINED", objectType: "SITE_LANDSCAPE_BED" }, recognize: byClassOrPurpose(SITE_LAYOUT_CLASS.landscapeBed), description: "Interior parking, peripheral parking, street buffer, or foundation landscape bed" },
  { id: SITE_LAYOUT_CLASS.adaCurbRamp, label: "ADA curb ramp", discipline: "civil", ifc: { entity: "IfcGeographicElement", predefinedType: "USERDEFINED", objectType: "SITE_ADA_CURB_RAMP" }, recognize: byPartClass(SITE_LAYOUT_CLASS.adaCurbRamp), description: "Accessible curb ramp with detectable warning surface" },
  { id: SITE_LAYOUT_CLASS.dumpsterEnclosure, label: "Dumpster enclosure", discipline: "civil", ifc: { entity: "IfcGeographicElement", predefinedType: "USERDEFINED", objectType: "SITE_DUMPSTER_ENCLOSURE" }, recognize: byPartClass(SITE_LAYOUT_CLASS.dumpsterEnclosure), description: "Screened refuse dumpster pad and masonry/steel enclosure" },
  { id: SITE_LAYOUT_CLASS.bollard, label: "Site bollard", discipline: "civil", ifc: { entity: "IfcGeographicElement", predefinedType: "USERDEFINED", objectType: "SITE_BOLLARD" }, recognize: byPartClass(SITE_LAYOUT_CLASS.bollard), description: "Concrete-filled steel safety bollard" },
  { id: SITE_LAYOUT_CLASS.fireLaneSign, label: "Fire lane sign", discipline: "civil", ifc: { entity: "IfcSign", predefinedType: "USERDEFINED", objectType: "SITE_FIRE_LANE_SIGN" }, recognize: byPartClass(SITE_LAYOUT_CLASS.fireLaneSign), description: "No Parking — Fire Lane sign post" },
  { id: SITE_LAYOUT_CLASS.escConstructionEntrance, label: "Construction entrance (CE)", discipline: "civil", ifc: { entity: "IfcGeographicElement", predefinedType: "USERDEFINED", objectType: "SITE_ESC_CE" }, recognize: byPartClass(SITE_LAYOUT_CLASS.escConstructionEntrance), description: "Temporary stabilized stone construction entrance pad (AASHTO #1 stone)" },
  { id: SITE_LAYOUT_CLASS.escInletProtection, label: "Inlet protection (IP)", discipline: "civil", ifc: { entity: "IfcGeographicElement", predefinedType: "USERDEFINED", objectType: "SITE_ESC_IP" }, recognize: byPartClass(SITE_LAYOUT_CLASS.escInletProtection), description: "Storm drain inlet sediment protection (silt sack or block-and-gravel filter)" },
  { id: SITE_LAYOUT_CLASS.plant, label: "Site plant / tree", discipline: "civil", ifc: { entity: "IfcGeographicElement", predefinedType: "USERDEFINED", objectType: "SITE_PLANT" }, recognize: byPartClass(SITE_LAYOUT_CLASS.plant), description: "Deciduous shade tree, ornamental tree, evergreen buffer tree, or shrub planting" },
];

export const CIVIL_SITE_LAYOUT_PARAMETER_SETS: readonly PackParameterSet[] = [
  {
    id: "civil.parcel_zoning",
    label: "Parcel & zoning controls",
    parameters: [
      { key: SITE_LAYOUT_PARAM.parcelNumber, label: "Parcel number", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "text", group: "Zoning", description: "Assessor parcel number (APN) or synthetic lot identifier" },
      { key: SITE_LAYOUT_PARAM.zoningDistrict, label: "Zoning district", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "text", group: "Zoning", description: "Zoning classification code (e.g. C-2, M-1, O-1)" },
      { key: SITE_LAYOUT_PARAM.deedRef, label: "Deed / plat reference", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "text", group: "Zoning", description: "Deed book/page or recorded plat reference" },
      { key: SITE_LAYOUT_PARAM.maxFar, label: "Max FAR", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Zoning", description: "Maximum permitted Floor Area Ratio" },
      { key: SITE_LAYOUT_PARAM.maxImperviousPct, label: "Max impervious (%)", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Zoning", description: "Maximum permitted impervious coverage percentage (0–100)" },
      { key: SITE_LAYOUT_PARAM.minOpenSpacePct, label: "Min open space (%)", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Zoning", description: "Minimum required open-space percentage (0–100)" },
      { key: SITE_LAYOUT_PARAM.iteLandUseCode, label: "ITE land use code", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "text", group: "Zoning", description: "ITE Trip Generation 11th Ed. land use code (e.g. 710, 820, 110, 150, 932)" },
      { key: SITE_LAYOUT_PARAM.parkingRatioPer1000Sf, label: "Parking ratio (/1,000 SF)", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Zoning", description: "Required parking stalls per 1,000 SF of gross floor area" },
      { key: SITE_LAYOUT_PARAM.requiredLoadingSpaces, label: "Required loading spaces", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Zoning", description: "Minimum off-street loading spaces required by zoning" },
      { key: SITE_LAYOUT_PARAM.frontSetbackFt, label: "Front setback (ft)", classes: [SITE_LAYOUT_CLASS.parcel, SITE_LAYOUT_CLASS.setback], valueType: "quantity", kind: "length", unit: "ft", group: "Zoning", description: "Required front yard building setback in feet (legacy)" },
      { key: SITE_LAYOUT_PARAM.sideSetbackFt, label: "Side setback (ft)", classes: [SITE_LAYOUT_CLASS.parcel, SITE_LAYOUT_CLASS.setback], valueType: "quantity", kind: "length", unit: "ft", group: "Zoning", description: "Required side yard building setback in feet (legacy)" },
      { key: SITE_LAYOUT_PARAM.rearSetbackFt, label: "Rear setback (ft)", classes: [SITE_LAYOUT_CLASS.parcel, SITE_LAYOUT_CLASS.setback], valueType: "quantity", kind: "length", unit: "ft", group: "Zoning", description: "Required rear yard building setback in feet (legacy)" },
      { key: SITE_LAYOUT_PARAM.frontSetbackMm, label: "Front setback", classes: [SITE_LAYOUT_CLASS.parcel, SITE_LAYOUT_CLASS.setback], valueType: "quantity", kind: "length", unit: "mm", group: "Zoning", description: "Required front yard building setback (unit-neutral length stored in mm)" },
      { key: SITE_LAYOUT_PARAM.sideSetbackMm, label: "Side setback", classes: [SITE_LAYOUT_CLASS.parcel, SITE_LAYOUT_CLASS.setback], valueType: "quantity", kind: "length", unit: "mm", group: "Zoning", description: "Required side yard building setback (unit-neutral length stored in mm)" },
      { key: SITE_LAYOUT_PARAM.rearSetbackMm, label: "Rear setback", classes: [SITE_LAYOUT_CLASS.parcel, SITE_LAYOUT_CLASS.setback], valueType: "quantity", kind: "length", unit: "mm", group: "Zoning", description: "Required rear yard building setback (unit-neutral length stored in mm)" },
      { key: SITE_LAYOUT_PARAM.heightCapMm, label: "Height cap", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "length", unit: "mm", group: "Zoning", description: "Maximum permitted building height (unit-neutral length stored in mm)" },
      { key: SITE_LAYOUT_PARAM.heightCapBasis, label: "Height measurement basis", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "text", group: "Zoning", description: "Datum or basis from which the height cap is measured (e.g. grade, datum, or ordinance definition)" },
      { key: SITE_LAYOUT_PARAM.maxLotCoveragePct, label: "Max lot coverage (%)", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Zoning", description: "Maximum permitted building lot coverage percentage (0–100)" },
      { key: SITE_LAYOUT_PARAM.recordedLotAreaMm2, label: "Recorded lot area", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "area", unit: "mm2", group: "Zoning", description: "Deed or plat recorded lot area (unit-neutral area stored in mm²)" },
      { key: SITE_LAYOUT_PARAM.siteParcelRecordId, label: "Intent parcel record", classes: [SITE_LAYOUT_CLASS.parcel], valueType: "text", group: "Zoning", description: "Optional id of a pre-design site.parcel intent record" },
    ],
  },
  {
    id: "civil.easement_data",
    label: "Site easement metadata",
    parameters: [
      { key: SITE_LAYOUT_PARAM.easementType, label: "Easement type", classes: [SITE_LAYOUT_CLASS.easement], valueType: "choice", choices: ["public_utility", "access", "private_fire", "stormwater_drainage", "temporary_construction"], group: "Site Layout", description: "Legal purpose of the site easement" },
      { key: SITE_LAYOUT_PARAM.easementGrantee, label: "Grantee", classes: [SITE_LAYOUT_CLASS.easement], valueType: "text", group: "Site Layout", description: "Beneficiary or municipality holding the easement" },
      { key: SITE_LAYOUT_PARAM.easementWidthFt, label: "Width (ft)", classes: [SITE_LAYOUT_CLASS.easement], valueType: "quantity", kind: "length", unit: "ft", group: "Site Layout", description: "Nominal easement width in feet" },
      { key: SITE_LAYOUT_PARAM.instrumentRef, label: "Instrument ref.", classes: [SITE_LAYOUT_CLASS.easement], valueType: "text", group: "Site Layout", description: "Deed book/page or plat instrument reference" },
    ],
  },
  {
    id: "civil.site_layout_data",
    label: "Site layout & parking",
    parameters: [
      { key: SITE_LAYOUT_PARAM.stallType, label: "Stall type", classes: [SITE_LAYOUT_CLASS.parkingBay], valueType: "choice", choices: ["standard", "compact", "ada", "ada_van", "loading", "mixed"], group: "Site Layout", description: "Primary stall category in this parking bay" },
      { key: SITE_LAYOUT_PARAM.stallCount, label: "Total stalls", classes: [SITE_LAYOUT_CLASS.parkingBay], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Site Layout", description: "Total parking stalls in this bay (including ADA)" },
      { key: SITE_LAYOUT_PARAM.adaStallCount, label: "ADA stalls", classes: [SITE_LAYOUT_CLASS.parkingBay], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Site Layout", description: "Total accessible stalls in this bay (including van-accessible)" },
      { key: SITE_LAYOUT_PARAM.adaVanStallCount, label: "ADA van stalls", classes: [SITE_LAYOUT_CLASS.parkingBay], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Site Layout", description: "Van-accessible ADA stalls in this bay" },
      { key: SITE_LAYOUT_PARAM.loadingSpaceCount, label: "Loading spaces", classes: [SITE_LAYOUT_CLASS.parkingBay, SITE_LAYOUT_CLASS.pavementArea], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Site Layout", description: "Dedicated off-street loading spaces" },
      { key: SITE_LAYOUT_PARAM.pavementRole, label: "Pavement role", classes: [SITE_LAYOUT_CLASS.pavementArea], valueType: "choice", choices: ["drive_aisle", "fire_lane", "dumpster_pad", "loading_apron", "parking_lot", "patio"], group: "Site Layout", description: "Functional role of the paved surface" },
      { key: SITE_LAYOUT_PARAM.pavementSection, label: "Pavement section", classes: [SITE_LAYOUT_CLASS.pavementArea, SITE_LAYOUT_CLASS.sidewalk, SITE_LAYOUT_CLASS.parkingBay], valueType: "text", group: "Site Layout", description: "Pavement assembly (e.g. 2\" SM-9.5A / 3\" BM-25A / 8\" 21A Stone)" },
      { key: SITE_LAYOUT_PARAM.openSpaceType, label: "Open space type", classes: [SITE_LAYOUT_CLASS.openSpace], valueType: "choice", choices: ["turf_lawn", "landscape_buffer", "detention_basin", "plaza_pervious", "natural_preserve"], group: "Site Layout", description: "Qualifying open-space category" },
    ],
  },
  {
    id: "civil.esc_data",
    label: "Erosion & sediment control",
    parameters: [
      { key: SITE_LAYOUT_PARAM.escMeasureCode, label: "BMP code", classes: [SITE_LAYOUT_CLASS.escLod, SITE_LAYOUT_CLASS.escStockpile, SITE_LAYOUT_CLASS.escSeedingZone, SITE_LAYOUT_CLASS.escConstructionEntrance, SITE_LAYOUT_CLASS.escInletProtection], valueType: "text", group: "E&SC", description: "Standard E&SC practice code (LOD, SF, SSF, CE, IP, DD, TS, PS, MU)" },
      { key: SITE_LAYOUT_PARAM.escPhaseLabel, label: "E&SC phase", classes: [SITE_LAYOUT_CLASS.escLod, SITE_LAYOUT_CLASS.escStockpile, SITE_LAYOUT_CLASS.escSeedingZone, SITE_LAYOUT_CLASS.escConstructionEntrance, SITE_LAYOUT_CLASS.escInletProtection], valueType: "text", group: "E&SC", description: "Fallback E&SC construction stage label when constructionStageId is omitted" },
      { key: SITE_LAYOUT_PARAM.soilSeries, label: "USDA soil series", classes: [SITE_LAYOUT_CLASS.escLod, SITE_LAYOUT_CLASS.parcel], valueType: "text", group: "E&SC", description: "Predominant USDA soil series name" },
      { key: SITE_LAYOUT_PARAM.soilHsg, label: "Hydrologic soil group", classes: [SITE_LAYOUT_CLASS.escLod, SITE_LAYOUT_CLASS.parcel], valueType: "choice", choices: ["A", "B", "C", "D", "A/D", "B/D", "C/D"], group: "E&SC", description: "NRCS Hydrologic Soil Group (A, B, C, or D)" },
      { key: SITE_LAYOUT_PARAM.soilKFactor, label: "Soil K-factor", classes: [SITE_LAYOUT_CLASS.escLod, SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "dimensionless", unit: "1", group: "E&SC", description: "RUSLE soil erodibility factor K (0.02–0.69)" },
      { key: SITE_LAYOUT_PARAM.waterTableDepthFt, label: "Water table depth (ft)", classes: [SITE_LAYOUT_CLASS.escLod, SITE_LAYOUT_CLASS.parcel], valueType: "quantity", kind: "length", unit: "ft", group: "E&SC", description: "Depth to seasonal high water table in feet" },
      { key: SITE_LAYOUT_PARAM.stockpileHeightFt, label: "Stockpile height (ft)", classes: [SITE_LAYOUT_CLASS.escStockpile], valueType: "quantity", kind: "length", unit: "ft", group: "E&SC", description: "Average topsoil stockpile height in feet for CY estimation" },
      { key: SITE_LAYOUT_PARAM.seedingType, label: "Seeding / mulch type", classes: [SITE_LAYOUT_CLASS.escSeedingZone], valueType: "choice", choices: ["temporary_seeding", "permanent_seeding", "mulching", "erosion_matting"], group: "E&SC", description: "Stabilization cover type" },
    ],
  },
  {
    id: "civil.landscaping_data",
    label: "Landscaping & plantings",
    parameters: [
      { key: SITE_LAYOUT_PARAM.landscapeRole, label: "Landscape zone role", classes: [SITE_LAYOUT_CLASS.landscapeBed, SITE_LAYOUT_CLASS.plant], valueType: "choice", choices: ["interior_parking", "peripheral_parking", "street_buffer", "foundation", "general"], group: "Landscaping", description: "Compliance classification for parking interior vs. peripheral/buffer rules" },
      { key: SITE_LAYOUT_PARAM.botanicalName, label: "Botanical name", classes: [SITE_LAYOUT_CLASS.plant], valueType: "text", group: "Landscaping", description: "Scientific botanical species name (e.g. Acer rubrum)" },
      { key: SITE_LAYOUT_PARAM.commonName, label: "Common name", classes: [SITE_LAYOUT_CLASS.plant], valueType: "text", group: "Landscaping", description: "Common nursery name (e.g. Red Maple)" },
      { key: SITE_LAYOUT_PARAM.plantCategory, label: "Plant category", classes: [SITE_LAYOUT_CLASS.plant], valueType: "choice", choices: ["shade_tree", "ornamental_tree", "evergreen_tree", "shrub", "groundcover"], group: "Landscaping", description: "Nursery plant type classification" },
      { key: SITE_LAYOUT_PARAM.plantCaliperIn, label: "Caliper (in)", classes: [SITE_LAYOUT_CLASS.plant], valueType: "quantity", kind: "length", unit: "in", group: "Landscaping", description: "Trunk caliper at installation in inches (trees)" },
      { key: SITE_LAYOUT_PARAM.plantHeightFt, label: "Install height (ft)", classes: [SITE_LAYOUT_CLASS.plant], valueType: "quantity", kind: "length", unit: "ft", group: "Landscaping", description: "Installed plant height in feet" },
      { key: SITE_LAYOUT_PARAM.plantSpreadFt, label: "Mature spread (ft)", classes: [SITE_LAYOUT_CLASS.plant], valueType: "quantity", kind: "length", unit: "ft", group: "Landscaping", description: "Mature canopy spread in feet" },
      { key: SITE_LAYOUT_PARAM.plantQuantity, label: "Quantity", classes: [SITE_LAYOUT_CLASS.plant], valueType: "quantity", kind: "dimensionless", unit: "1", group: "Landscaping", description: "Number of plants represented by this element (default 1; >1 for shrub masses)" },
      { key: SITE_LAYOUT_PARAM.plantContainer, label: "Root / container", classes: [SITE_LAYOUT_CLASS.plant], valueType: "text", group: "Landscaping", description: "Root stock specification (e.g. B&B, #3 Cont., #5 Cont.)" },
    ],
  },
];

// ── Schema-validated 3D/2D PartTypeDefinitions for Site Furnishings, E&SC & Plants ──

const SITE_PART_SOURCE = { kind: "builtin" as const, libraryVersion: "civil-0.3.0" };

const materialTypeParams = (materialId: string) => ({
  typeParams: [{ name: "material_id", label: "Material", kind: "text" as const }],
  typeValues: { material_id: materialId },
});

/** Scalloped multi-lobe deciduous canopy outline (12 lobes) for realistic architectural/civil landscape plans. */
function scallopedCanopyPoints(radiusMm: number, lobes = 12, depth = 0.14): [number, number][] {
  const pts: [number, number][] = [];
  const steps = lobes * 4;
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const wave = 1 - depth * 0.5 + depth * 0.5 * Math.cos(lobes * a);
    pts.push([Math.round(Math.cos(a) * radiusMm * wave), Math.round(Math.sin(a) * radiusMm * wave)]);
  }
  return pts;
}

/** Spiky conifer star canopy outline for realistic evergreen landscape plans. */
function coniferStarPoints(radiusMm: number, points = 12, innerRatio = 0.72): [number, number][] {
  const pts: [number, number][] = [];
  for (let i = 0; i < points * 2; i++) {
    const a = (i / (points * 2)) * Math.PI * 2;
    const r = i % 2 === 0 ? radiusMm : radiusMm * innerRatio;
    pts.push([Math.round(Math.cos(a) * r), Math.round(Math.sin(a) * r)]);
  }
  return pts;
}

export const DUMPSTER_ENCLOSURE_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Civil Site Furnishing",
  typeName: "Dumpster Enclosure 12'x12' (CMU + Gate)",
  category: "generic",
  hosting: "floor",
  ...materialTypeParams(CIVIL_MATERIAL.cmuMasonry),
  instanceParams: [],
  connectors: [],
  geometry: [
    // Concrete pad (6" thick)
    { kind: "box", center: [0, 0, 75], size: [3660, 3660, 150] },
    // Back & side 6'-0" split-face CMU masonry screen walls
    { kind: "box", center: [0, 1730, 1050], size: [3660, 200, 1800] },
    { kind: "box", center: [-1730, 0, 1050], size: [200, 3460, 1800] },
    { kind: "box", center: [1730, 0, 1050], size: [200, 3460, 1800] },
    // Steel gate frame leaves at front (-Y)
    { kind: "box", center: [-860, -1750, 980], size: [1580, 60, 1680] },
    { kind: "box", center: [860, -1750, 980], size: [1580, 60, 1680] },
  ],
  symbol: [
    { kind: "polyline", points: [[-1830, -1830], [1830, -1830], [1830, 1830], [-1830, 1830]], closed: true },
    { kind: "polyline", points: [[-1400, -900], [1400, -900], [1400, 1200], [-1400, 1200]], closed: true },
    { kind: "line", from: [-1400, -900], to: [1400, 1200] },
    { kind: "line", from: [1400, -900], to: [-1400, 1200] },
  ],
  tagFields: ["mark"],
  source: SITE_PART_SOURCE,
});

export const ADA_CURB_RAMP_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Civil Site Furnishing",
  typeName: "ADA Curb Ramp w/ Detectable Warning (5'x6')",
  category: "generic",
  hosting: "floor",
  ...materialTypeParams(CIVIL_MATERIAL.adaTactileYellow),
  instanceParams: [],
  connectors: [],
  geometry: [
    { kind: "box", center: [0, 0, 40], size: [1524, 1829, 80] },
    { kind: "box", center: [0, -610, 85], size: [1219, 610, 14] },
  ],
  symbol: [
    { kind: "polyline", points: [[-762, -914], [762, -914], [762, 914], [-762, 914]], closed: true },
    { kind: "polyline", points: [[-610, -914], [610, -914], [610, -305], [-610, -305]], closed: true },
    { kind: "line", from: [0, 760], to: [0, -150] },
  ],
  tagFields: ["mark"],
  source: SITE_PART_SOURCE,
});

export const SITE_BOLLARD_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Civil Site Furnishing",
  typeName: 'Safety Bollard 6" Steel Pipe (42" H)',
  category: "generic",
  hosting: "floor",
  ...materialTypeParams(CIVIL_MATERIAL.safetyYellowSteel),
  instanceParams: [],
  connectors: [],
  geometry: [
    { kind: "cylinder", center: [0, 0, 500], axis: "z", radius: 85, height: 1000 },
    { kind: "cylinder", center: [0, 0, 1025], axis: "z", radius: 78, height: 50 },
  ],
  symbol: [
    { kind: "circle", center: [0, 0], radius: 130 },
  ],
  tagFields: ["mark"],
  source: SITE_PART_SOURCE,
});

export const CONSTRUCTION_ENTRANCE_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Civil E&SC BMP",
  typeName: "Stabilized Construction Entrance (CE 50'x20')",
  category: "generic",
  hosting: "floor",
  ...materialTypeParams(CIVIL_MATERIAL.crushedStone),
  instanceParams: [],
  connectors: [],
  geometry: [
    { kind: "box", center: [0, 0, 90], size: [6096, 15240, 180] },
  ],
  symbol: [
    { kind: "polyline", points: [[-3048, -7620], [3048, -7620], [3048, 7620], [-3048, 7620]], closed: true },
    { kind: "line", from: [-3048, -7620], to: [3048, 7620] },
    { kind: "line", from: [3048, -7620], to: [-3048, 7620] },
    { kind: "line", from: [-3048, -2540], to: [3048, -2540] },
    { kind: "line", from: [-3048, 2540], to: [3048, 2540] },
  ],
  tagFields: ["mark"],
  source: SITE_PART_SOURCE,
});

export const INLET_PROTECTION_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Civil E&SC BMP",
  typeName: "Storm Inlet Protection (IP — Silt Sack)",
  category: "generic",
  hosting: "floor",
  ...materialTypeParams(CIVIL_MATERIAL.crushedStone),
  instanceParams: [],
  connectors: [],
  geometry: [
    { kind: "box", center: [0, 0, 75], size: [1400, 1400, 150] },
  ],
  symbol: [
    { kind: "polyline", points: [[-750, -750], [750, -750], [750, 750], [-750, 750]], closed: true },
    { kind: "circle", center: [0, 0], radius: 550 },
    { kind: "line", from: [-750, -750], to: [750, 750] },
    { kind: "line", from: [750, -750], to: [-750, 750] },
  ],
  tagFields: ["mark"],
  source: SITE_PART_SOURCE,
});

/**
 * The ids the standard planting part types are saved in a model under: what
 * the Civil tab's Shade tree and Shrub tools place, and what the plant
 * schedule and the landscape plan recognise on a part with no plant class of
 * its own. A stored id is never renamed.
 */
export const SITE_PLANT_TYPE_ID = {
  deciduousTree: "civil-tree-deciduous",
  evergreenTree: "civil-tree-evergreen",
  shrub: "civil-shrub-mass",
} as const;

/** The plant category a standard planting part type stands for, or null for any other part type. */
export function standardPlantCategory(typeId: string): "shade_tree" | "evergreen_tree" | "shrub" | null {
  if (typeId === SITE_PLANT_TYPE_ID.deciduousTree) return "shade_tree";
  if (typeId === SITE_PLANT_TYPE_ID.evergreenTree) return "evergreen_tree";
  // "civil-shrub" is the id the counts looked for before they matched the shrub type's own; a model that saved a type under it still reads.
  if (typeId === SITE_PLANT_TYPE_ID.shrub || typeId === "civil-shrub") return "shrub";
  return null;
}

export const DECIDUOUS_TREE_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Civil Landscaping",
  typeName: "Deciduous Shade Tree (2.5\" caliper, 20' Spread)",
  category: "generic",
  hosting: "floor",
  ...materialTypeParams(CIVIL_MATERIAL.foliageDeciduous),
  instanceParams: [],
  connectors: [],
  geometry: [
    // Slender tapered trunk
    { kind: "cylinder", center: [0, 0, 1100], axis: "z", radius: 130, height: 2200 },
    // Rounded, organic multi-lobe deciduous foliage crown (not flat cylinders)
    { kind: "cylinder", center: [0, 0, 2350], axis: "z", radius: 1250, height: 500 },
    { kind: "cylinder", center: [0, 0, 2900], axis: "z", radius: 1950, height: 650 },
    { kind: "cylinder", center: [0, 0, 3550], axis: "z", radius: 2200, height: 700 },
    { kind: "cylinder", center: [580, 420, 3650], axis: "z", radius: 1450, height: 900 },
    { kind: "cylinder", center: [-620, 340, 3550], axis: "z", radius: 1400, height: 850 },
    { kind: "cylinder", center: [120, -640, 3450], axis: "z", radius: 1380, height: 850 },
    { kind: "cylinder", center: [0, 0, 4250], axis: "z", radius: 1700, height: 700 },
    { kind: "cylinder", center: [0, 0, 4900], axis: "z", radius: 1150, height: 600 },
    { kind: "cylinder", center: [0, 0, 5400], axis: "z", radius: 580, height: 420 },
  ],
  symbol: [
    { kind: "polyline", points: scallopedCanopyPoints(2200, 12, 0.14), closed: true },
    { kind: "circle", center: [0, 0], radius: 200 },
    { kind: "line", from: [-420, 0], to: [420, 0] },
    { kind: "line", from: [0, -420], to: [0, 420] },
  ],
  tagFields: ["mark"],
  source: SITE_PART_SOURCE,
});

export const EVERGREEN_TREE_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Civil Landscaping",
  typeName: "Evergreen Buffer Tree (8' Ht., 10' Spread)",
  category: "generic",
  hosting: "floor",
  ...materialTypeParams(CIVIL_MATERIAL.foliageEvergreen),
  instanceParams: [],
  connectors: [],
  geometry: [
    // Trunk stub
    { kind: "cylinder", center: [0, 0, 450], axis: "z", radius: 95, height: 900 },
    // Smooth 7-tier tapered conifer spire
    { kind: "cylinder", center: [0, 0, 1100], axis: "z", radius: 1380, height: 600 },
    { kind: "cylinder", center: [0, 0, 1700], axis: "z", radius: 1180, height: 620 },
    { kind: "cylinder", center: [0, 0, 2300], axis: "z", radius: 960, height: 620 },
    { kind: "cylinder", center: [0, 0, 2900], axis: "z", radius: 740, height: 600 },
    { kind: "cylinder", center: [0, 0, 3480], axis: "z", radius: 520, height: 580 },
    { kind: "cylinder", center: [0, 0, 4020], axis: "z", radius: 320, height: 520 },
    { kind: "cylinder", center: [0, 0, 4480], axis: "z", radius: 140, height: 420 },
  ],
  symbol: [
    { kind: "polyline", points: coniferStarPoints(1450, 12, 0.72), closed: true },
    { kind: "circle", center: [0, 0], radius: 160 },
    { kind: "line", from: [-750, -750], to: [750, 750] },
    { kind: "line", from: [750, -750], to: [-750, 750] },
  ],
  tagFields: ["mark"],
  source: SITE_PART_SOURCE,
});

export const SHRUB_MASS_TYPE: PartTypeDefinition = partTypeDefinitionSchema.parse({
  familyName: "Civil Landscaping",
  typeName: "Foundation / Parking Shrub (#3 Cont., 3' Spread)",
  category: "generic",
  hosting: "floor",
  ...materialTypeParams(CIVIL_MATERIAL.foliageShrub),
  instanceParams: [],
  connectors: [],
  geometry: [
    // Rounded multi-lobe shrub cluster
    { kind: "cylinder", center: [0, 0, 220], axis: "z", radius: 520, height: 340 },
    { kind: "cylinder", center: [0, 0, 480], axis: "z", radius: 440, height: 280 },
    { kind: "cylinder", center: [240, 140, 340], axis: "z", radius: 320, height: 320 },
    { kind: "cylinder", center: [-220, -120, 340], axis: "z", radius: 300, height: 300 },
    { kind: "cylinder", center: [0, 0, 680], axis: "z", radius: 240, height: 180 },
  ],
  symbol: [
    { kind: "polyline", points: scallopedCanopyPoints(540, 8, 0.16), closed: true },
    { kind: "circle", center: [0, 0], radius: 100 },
  ],
  tagFields: ["mark"],
  source: SITE_PART_SOURCE,
});

export const SITE_LAYOUT_PART_TYPES = {
  dumpsterEnclosure: DUMPSTER_ENCLOSURE_TYPE,
  adaCurbRamp: ADA_CURB_RAMP_TYPE,
  bollard: SITE_BOLLARD_TYPE,
  constructionEntrance: CONSTRUCTION_ENTRANCE_TYPE,
  inletProtection: INLET_PROTECTION_TYPE,
  deciduousTree: DECIDUOUS_TREE_TYPE,
  evergreenTree: EVERGREEN_TREE_TYPE,
  shrubMass: SHRUB_MASS_TYPE,
} as const;
