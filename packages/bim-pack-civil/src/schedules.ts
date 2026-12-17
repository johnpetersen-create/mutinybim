import type { LibraryRow, ScheduleColumnDef, ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { CIVIL_CLASS, CIVIL_PARAM, STRUCTURE_CLASSES } from "./ids";
import { UTILITY_CLASS, UTILITY_STRUCTURE_CLASSES } from "./utility-catalog";
import { SITE_LAYOUT_CLASS, SITE_LAYOUT_PARAM } from "./site-layout";

/**
 * Civil schedule templates (`kernel.library_rows`), contributed by the Civil
 * add-on: Storm Structure Schedule, Storm Pipe Schedule, Storm Catchment
 * Schedule, and Grading Surface Schedule. Every column reads live civil
 * parameters or solved gravity/TIN fields from the model.
 */

type FieldColumn = Extract<ScheduleColumnDef, { readonly kind: "field" }>;

const field = (path: string, heading: string, extra?: Partial<Omit<FieldColumn, "id" | "kind" | "path" | "heading">>): FieldColumn => ({
  id: path,
  kind: "field",
  path,
  heading,
  ...extra,
});

const list = (name: string, classes: readonly string[], columns: readonly ScheduleColumnDef[], sortPath: string): ScheduleDefinitionV2 => ({
  name,
  source: { kind: "classes", classes, includeSubclasses: true },
  columns,
  filters: [],
  sort: [{ path: sortPath, direction: "asc" }],
  groups: [],
  grandTotals: false,
  itemize: true,
  presentation: { kind: "list" },
  display: { textSizeMm: 2.2, emptyText: "NONE" },
});

export const STORM_STRUCTURE_SCHEDULE = list(
  "STORM STRUCTURE SCHEDULE",
  STRUCTURE_CLASSES,
  [
    field("mark", "MARK"),
    field("civil.structure_type", "TYPE"),
    field(CIVIL_PARAM.rimElevation, "RIM ELEV.", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field(CIVIL_PARAM.invertElevation, "INV. ELEV.", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.structure_depth", "DEPTH", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field(CIVIL_PARAM.inletCapacity, "CAP. ({unit})", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
    field("civil.total_runoff", "FLOW ({unit})", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
    field("civil.downstream_structure", "DRAINS TO"),
  ],
  "mark",
);

export const STORM_PIPE_SCHEDULE = list(
  "STORM PIPE SCHEDULE",
  [CIVIL_CLASS.stormPipe],
  [
    field("civil.pipe_from", "FROM"),
    field("civil.pipe_to", "TO"),
    field("civil.pipe_diameter", "DIA.", { unit: "in", precision: { kind: "decimals", digits: 0 } }),
    field("civil.pipe_length", "LENGTH", { unit: "ft", precision: { kind: "decimals", digits: 1 } }),
    field("civil.pipe_slope", "SLOPE (%)", { unit: "%", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_flow", "FLOW ({unit})", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_capacity", "CAP. ({unit})", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_status", "STATUS"),
  ],
  "civil.pipe_from",
);

export const STORM_CATCHMENT_SCHEDULE = list(
  "STORM CATCHMENT SCHEDULE",
  [CIVIL_CLASS.catchment],
  [
    field("civil.catchment_name", "CATCHMENT"),
    field("civil.catchment_area", "AREA ({unit})", { unit: "ft2", precision: { kind: "decimals", digits: 0 } }),
    field(CIVIL_PARAM.surface, "SURFACE"),
    field("civil.effective_c", "C", { precision: { kind: "decimals", digits: 2 } }),
    field("civil.drains_to", "INLET"),
    field("civil.catchment_runoff", "PEAK Q ({unit})", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
  ],
  "civil.catchment_name",
);

export const GRADING_SURFACE_SCHEDULE = list(
  "GRADING SURFACE SCHEDULE",
  [CIVIL_CLASS.gradingSurface],
  [
    field("civil.surface_name", "SURFACE"),
    field("civil.surface_role", "ROLE"),
    field("civil.surface_vertices", "POINTS", { precision: { kind: "decimals", digits: 0 } }),
    field("civil.surface_faces", "FACES", { precision: { kind: "decimals", digits: 0 } }),
    field("civil.surface_area", "AREA ({unit})", { unit: "ft2", precision: { kind: "decimals", digits: 0 } }),
    field("civil.surface_min_elevation", "MIN ELEV.", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.surface_max_elevation", "MAX ELEV.", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
  ],
  "civil.surface_name",
);

export const STORM_PIPE_CAPACITY_SCHEDULE = list(
  "10-YR STORM PIPE CAPACITY COMPUTATIONS",
  [CIVIL_CLASS.stormPipe],
  [
    field("civil.pipe_from", "FROM"),
    field("civil.pipe_to", "TO"),
    field("civil.pipe_inc_acres", "INC. {unit}", { unit: "acre", precision: { kind: "decimals", digits: 3 } }),
    field("civil.pipe_total_acres", "TOTAL {unit}", { unit: "acre", precision: { kind: "decimals", digits: 3 } }),
    field("civil.pipe_c", "C", { precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_incr_ca", "INCR CA", { unit: "acre", precision: { kind: "decimals", digits: 3 } }),
    field("civil.pipe_accum_ca", "ACCUM CA", { unit: "acre", precision: { kind: "decimals", digits: 3 } }),
    field("civil.pipe_inlet_time", "INLET TIME", { unit: "min", precision: { kind: "decimals", digits: 1 } }),
    field("civil.pipe_intensity", "RAINFALL I", { unit: "in/h", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_incr_q", "INCR Q", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_accum_q", "ACCUM Q", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_inv_upper", "INV UPPER", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_inv_lower", "INV LOWER", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_length", "LENGTH", { unit: "ft", precision: { kind: "decimals", digits: 1 } }),
    field("civil.pipe_slope", "SLOPE", { unit: "%", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_diameter", "DIAM", { unit: "in", precision: { kind: "decimals", digits: 0 } }),
    field("civil.pipe_velocity", "VEL", { unit: "ft/s", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_capacity", "CAP", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_travel_time", "PIPE TIME", { unit: "min", precision: { kind: "decimals", digits: 2 } }),
  ],
  "civil.pipe_from",
);

export const STORM_HGL_SCHEDULE = list(
  "10-YR HEC-22 HGL / EGL COMPUTATIONS",
  [CIVIL_CLASS.stormPipe],
  [
    field("civil.pipe_from", "STRUCT ID"),
    field("civil.pipe_diameter", "D ({unit})", { unit: "in", precision: { kind: "decimals", digits: 0 } }),
    field("civil.pipe_accum_q", "Q ({unit})", { unit: "cfs", precision: { kind: "decimals", digits: 2 } }),
    field("civil.pipe_length", "L ({unit})", { unit: "ft", precision: { kind: "decimals", digits: 1 } }),
    field("civil.pipe_velocity", "V ({unit})", { unit: "ft/s", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_dc", "dc ({unit})", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_vel_head", "V²/2g", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_egl_out", "EGLo", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_out", "HGLo", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_sf", "Sf", { unit: "ft/ft", precision: { kind: "decimals", digits: 4 } }),
    field("civil.hgl_pipe_loss", "PIPE LOSS", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_egl_in", "EGLi", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_in", "HGLi", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_ea", "Ea", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_egl_adj", "EGLa", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_us_toc", "U/S TOC", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.hgl_surface_elev", "SURF ELEV", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
  ],
  "civil.pipe_from",
);

export const SITE_UTILITY_PIPE_SCHEDULE = list(
  "SITE UTILITY PIPE SCHEDULE",
  [UTILITY_CLASS.waterPipe, UTILITY_CLASS.fireWaterPipe, UTILITY_CLASS.sanitaryPipe, UTILITY_CLASS.dryUtilityConduit],
  [
    field("civil.utility_service", "SERVICE"),
    field("civil.utility_diameter", "DIA. ({unit})", { unit: "in", precision: { kind: "decimals", digits: 1 } }),
    field("civil.utility_material", "MATERIAL"),
    field("civil.utility_length", "LENGTH ({unit})", { unit: "ft", precision: { kind: "decimals", digits: 1 } }),
    field("civil.utility_slope", "SLOPE (%)", { unit: "%", precision: { kind: "decimals", digits: 2 } }),
    field("civil.utility_min_cover", "MIN COVER ({unit})", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.utility_cover_status", "STATUS"),
  ],
  "civil.utility_service",
);

export const SITE_UTILITY_STRUCTURE_SCHEDULE = list(
  "SITE UTILITY APPURTENANCE SCHEDULE",
  UTILITY_STRUCTURE_CLASSES,
  [
    field("mark", "MARK"),
    field("civil.utility_structure_type", "TYPE"),
    field(CIVIL_PARAM.rimElevation, "RIM / TOP", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field(CIVIL_PARAM.invertElevation, "INVERT / BURY", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
    field("civil.utility_surface_elev", "PROP. GRADE", { unit: "ft", precision: { kind: "decimals", digits: 2 } }),
  ],
  "mark",
);

export const SITE_EASEMENT_SCHEDULE = list(
  "SITE EASEMENT SCHEDULE",
  [SITE_LAYOUT_CLASS.easement],
  [
    field("civil.zone_name", "EASEMENT"),
    field(SITE_LAYOUT_PARAM.easementType, "TYPE"),
    field(SITE_LAYOUT_PARAM.easementGrantee, "GRANTEE"),
    field(SITE_LAYOUT_PARAM.easementWidthFt, "WIDTH ({unit})", { unit: "ft", precision: { kind: "decimals", digits: 1 } }),
    field(SITE_LAYOUT_PARAM.instrumentRef, "INSTRUMENT"),
    field("civil.easement_area", "AREA ({unit})", { unit: "ft2", precision: { kind: "decimals", digits: 0 } }),
    field("civil.easement_status", "STATUS"),
  ],
  "civil.zone_name",
);

export const SITE_PARKING_BAY_SCHEDULE = list(
  "PARKING BAY SUMMARY SCHEDULE",
  [SITE_LAYOUT_CLASS.parkingBay],
  [
    field("civil.zone_name", "PARKING BAY"),
    field(SITE_LAYOUT_PARAM.stallType, "TYPE"),
    field(SITE_LAYOUT_PARAM.stallCount, "TOTAL", { precision: { kind: "decimals", digits: 0 } }),
    field(SITE_LAYOUT_PARAM.adaStallCount, "ADA", { precision: { kind: "decimals", digits: 0 } }),
    field(SITE_LAYOUT_PARAM.adaVanStallCount, "VAN ADA", { precision: { kind: "decimals", digits: 0 } }),
    field(SITE_LAYOUT_PARAM.loadingSpaceCount, "LOADING", { precision: { kind: "decimals", digits: 0 } }),
    field("civil.parking_bay_area", "AREA ({unit})", { unit: "ft2", precision: { kind: "decimals", digits: 0 } }),
  ],
  "civil.zone_name",
);

export const SITE_PLANT_SCHEDULE = list(
  "PLANT SCHEDULE",
  [SITE_LAYOUT_CLASS.plant],
  [
    field("mark", "KEY"),
    field(SITE_LAYOUT_PARAM.botanicalName, "BOTANICAL NAME"),
    field(SITE_LAYOUT_PARAM.commonName, "COMMON NAME"),
    field(SITE_LAYOUT_PARAM.plantCategory, "CATEGORY"),
    field("civil.plant_size_label", "SIZE"),
    field(SITE_LAYOUT_PARAM.plantContainer, "ROOT / CONT."),
    field(SITE_LAYOUT_PARAM.plantQuantity, "QTY", { precision: { kind: "decimals", digits: 0 } }),
    field(SITE_LAYOUT_PARAM.landscapeRole, "ZONE"),
  ],
  "mark",
);

const template = (key: string, definition: ScheduleDefinitionV2, description: string): LibraryRow => ({
  section: "scheduleTemplates",
  item: {
    id: `civil:schedule_template:${key}`,
    revision: 1,
    key,
    name: definition.name,
    discipline: "civil",
    description,
    definition: { ...definition },
  },
});

export const CIVIL_SCHEDULE_TEMPLATES: readonly LibraryRow[] = [
  template("storm_structure_schedule", STORM_STRUCTURE_SCHEDULE, "Every storm inlet, manhole, and outfall with rim/invert elevations, structure depth, inlet capacity, accumulated runoff, and downstream connection."),
  template("storm_pipe_schedule", STORM_PIPE_SCHEDULE, "Every site storm pipe with upstream/downstream structures, diameter, length, slope, design flow, Manning full-flow capacity, and hydraulic status."),
  template("storm_catchment_schedule", STORM_CATCHMENT_SCHEDULE, "Every drainage catchment with plan area, surface type, runoff coefficient C, receiving inlet, and peak rational runoff."),
  template("grading_surface_schedule", GRADING_SURFACE_SCHEDULE, "Every imported LandXML or authored grading TIN with role (existing/proposed), point/face counts, plan area, and elevation range."),
  template("storm_pipe_capacity_schedule", STORM_PIPE_CAPACITY_SCHEDULE, "Permit-ready 19-column Rational/IDF storm pipe capacity computation schedule (incremental & accumulated CA, Tc, IDF intensity, Q, inverts, velocity, capacity, pipe travel time)."),
  template("storm_hgl_schedule", STORM_HGL_SCHEDULE, "Permit-ready 17-column FHWA HEC-22 HGL/EGL backwater computation schedule (critical depth, velocity head, friction slope, pipe loss, structure energy loss Ea, rim clearance)."),
  template("site_utility_pipe_schedule", SITE_UTILITY_PIPE_SCHEDULE, "Every buried site water, fire protection, sanitary sewer, and dry utility pipe with nominal diameter, material, linear length, slope, minimum earth cover, and frost-cover status."),
  template("site_utility_structure_schedule", SITE_UTILITY_STRUCTURE_SCHEDULE, "Every site utility appurtenance and structure (fire hydrants, gate valves, PIV, FDC, tapping sleeves, water meter vaults, sanitary manholes/cleanouts, grease interceptors, thrust blocks, roof-leader tie-ins)."),
  template("site_easement_schedule", SITE_EASEMENT_SCHEDULE, "Every drawn site easement (public utility, access, fire lane, stormwater, construction) with grantee, width, instrument reference, area, and building conflict status."),
  template("site_parking_bay_schedule", SITE_PARKING_BAY_SCHEDULE, "Every parametric parking bay with stall counts (total, ADA, van-accessible, loading) and paved area."),
  template("site_plant_schedule", SITE_PLANT_SCHEDULE, "Live landscape Plant Schedule with botanical/common name, plant category, install size/caliper, root stock, quantity, and compliance zone."),
];
