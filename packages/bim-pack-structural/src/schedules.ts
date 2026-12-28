import { MASONRY_LINTEL_SCHEDULE } from "./masonry/masonry-lintels";
import type { LibraryRow, ScheduleColumnDef, ScheduleDefinitionV2 } from "@permitzip/bim-kernel";
import { slabQuantitySchedule } from "./slab-types";
import { CONCRETE_QUANTITY_SUMMARY, CONTINUOUS_FOOTING_SCHEDULE, FOUNDATION_PEDESTAL_TYPE_SCHEDULE, PAD_FOOTING_SCHEDULE, PILE_CAP_SCHEDULE, PIER_SCHEDULE } from "./foundation-types";
import { CFS_TRUSS_CLASS, WOOD_TRUSS_CLASS } from "./wood-truss";

/**
 * Structural schedule templates (`kernel.library_rows`), contributed by the
 * Structural add-on: Column Schedule, Beam Framing Schedule, and Footing
 * Schedule. Each reads live geometry, AISC section metadata, and service-level
 * gravity load path totals (`struct.gravity_load`) directly from the model.
 */

const field = (path: string, heading: string): ScheduleColumnDef => ({ id: path, kind: "field", path, heading });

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
  display: { textSizeMm: 2.3, emptyText: "NONE" },
});

export const COLUMN_SCHEDULE = list(
  "STRUCTURAL COLUMN SCHEDULE",
  ["struct.column"],
  [
    field("mark", "MARK"),
    field("section", "SECTION"),
    field("grade", "GRADE"),
    field("level", "BASE LEVEL"),
    field("top_level", "TOP LEVEL"),
    field("height", "HEIGHT"),
    field("gravity_total", "GRAVITY LOAD"),
  ],
  "mark",
);

export const BEAM_SCHEDULE = list(
  "STRUCTURAL BEAM FRAMING SCHEDULE",
  ["struct.beam"],
  [
    field("mark", "MARK"),
    field("section", "SECTION"),
    field("grade", "GRADE"),
    field("level", "LEVEL"),
    field("length", "SPAN"),
    field("depth", "DEPTH"),
    field("max_moment", "MAX MOMENT"),
    field("end_reaction", "END REACTION"),
    { id: "max_live_deflection", kind: "field", path: "max_live_deflection", heading: "LIVE DEFL.", unit: "in", precision: { kind: "decimals", digits: 2 } },
    { id: "live_deflection_ratio", kind: "field", path: "live_deflection_ratio", heading: "LIVE L/Δ", widthMm: 27 },
    { id: "max_deflection", kind: "field", path: "max_deflection", heading: "TOTAL DEFL.", unit: "in", precision: { kind: "decimals", digits: 2 } },
    { id: "deflection_ratio", kind: "field", path: "deflection_ratio", heading: "TOTAL L/Δ", widthMm: 31 },
    { id: "deflection_input_status", kind: "field", path: "deflection_input_status", heading: "INPUT STATUS", widthMm: 30 },
  ],
  "mark",
);

/** Precast members with their catalogue designation and the takeoff's concrete volume and weight (true section area × plan length for plumb-ended beams). */
export const PRECAST_SCHEDULE = list(
  "PRECAST CONCRETE MEMBER SCHEDULE",
  ["struct.beam_precast", "struct.column_precast"],
  [
    field("mark", "MARK"),
    field("section", "SECTION"),
    field("level", "LEVEL"),
    field("depth", "DEPTH"),
    field("qto.length", "LENGTH"),
    field("qto.volume", "CONCRETE"),
    field("qto.mass", "WEIGHT"),
  ],
  "mark",
);

/** Detailed instance schedules keep existing sheets and scripts linked to their individual supports and loads.
 * New foundation drawings use the family type schedules below. */
export const FOOTING_SCHEDULE = list(
  "FOOTING AND PILE CAP SCHEDULE",
  ["struct.footing"],
  [
    field("mark", "MARK"),
    field("footing_kind", "KIND"),
    field("footing_shape", "SHAPE"),
    field("width", "WIDTH"),
    field("depth", "LENGTH"),
    field("footprint_area", "FOOTPRINT"),
    field("thickness", "THICKNESS"),
    field("gravity_dead", "DEAD"),
    field("gravity_live", "LIVE"),
    field("gravity_equipment", "EQUIP."),
    field("gravity_total", "TOTAL LOAD"),
  ],
  "mark",
);

/** Foundation pedestals and piers, apart from the footings and the superstructure columns they carry. */
export const PEDESTAL_SCHEDULE = list(
  "FOUNDATION PEDESTAL SCHEDULE",
  ["struct.pedestal"],
  [
    field("mark", "MARK"),
    field("pedestal_shape", "SHAPE"),
    field("width", "WIDTH"),
    field("depth", "DEPTH"),
    field("pedestal_height", "HEIGHT"),
    field("bottom_elevation", "BOTTOM EL."),
    field("top_elevation", "TOP EL."),
    field("footing_below", "FOOTING"),
    field("supported_columns", "SUPPORTS"),
    field("qto.volume", "CONCRETE"),
    field("gravity_total", "TOTAL LOAD"),
  ],
  "mark",
);

/** What the check that laid each footing found (structural.layFoundation with a design). A footing without one is blank. */
export const FOOTING_CHECK_SCHEDULE = list(
  "FOOTING CHECK SCHEDULE",
  ["struct.footing"],
  [field("mark", "MARK"), field("struct.foundation_soil_psf", "SOIL PRESSURE"), field("struct.foundation_governs", "LEAST ROOM: DEMAND OVER CAPACITY"), field("struct.foundation_junction", "WORST JUNCTION")],
  "mark",
);

/** What the check of each stem wall as a wall found. A wall whose fill wasn't stated is blank. */
export const STEM_WALL_CHECK_SCHEDULE = list(
  "STEM WALL CHECK SCHEDULE",
  ["struct.stem_wall"],
  [field("struct.wall_mark", "MARK"), field("struct.foundation_governs", "LEAST ROOM: DEMAND OVER CAPACITY")],
  "struct.wall_mark",
);

/** Prefabricated wood trusses, one row per mark. Reactions, uplift and loads are the supplier's; blank means none was given.
 * No column fixes a unit: a schedule refuses one on a value no truss here has. */
export const WOOD_TRUSS_SCHEDULE: ScheduleDefinitionV2 = {
  ...list(
    "WOOD TRUSS SCHEDULE",
    [WOOD_TRUSS_CLASS],
    [
      field("type_mark", "MARK"),
      field("count", "QTY"),
      field("param.truss_configuration", "TYPE"),
      field("param.truss_span", "SPAN"),
      field("param.truss_pitch", "PITCH"),
      field("param.truss_heel", "HEEL"),
      field("param.truss_height", "HEIGHT"),
      { ...field("param.truss_plies", "PLIES"), precision: { kind: "decimals", digits: 0 } },
      field("param.truss_spacing", "SPACING"),
      field("param.truss_reaction_1", "REACTION 1"),
      field("param.truss_uplift_1", "UPLIFT 1"),
      field("param.truss_reaction_2", "REACTION 2"),
      field("param.truss_uplift_2", "UPLIFT 2"),
      field("param.truss_job", "JOB NO."),
    ],
    "type_mark",
  ),
  itemize: false,
};
/** The same columns for steel trusses. */
export const STEEL_TRUSS_SCHEDULE: ScheduleDefinitionV2 = { ...WOOD_TRUSS_SCHEDULE, name: "STEEL TRUSS SCHEDULE", source: { kind: "classes", classes: [CFS_TRUSS_CLASS], includeSubclasses: true } };

const template = (key: string, definition: ScheduleDefinitionV2, description: string, revision = 1, deprecated = false): LibraryRow => ({
  section: "scheduleTemplates",
  item: {
    id: `struct:schedule_template:${key}`,
    revision,
    key,
    name: definition.name,
    discipline: "structure",
    description,
    ...(deprecated ? { deprecated: true } : {}),
    definition: { ...definition },
  },
});

export const STRUCTURAL_SCHEDULE_TEMPLATES: readonly LibraryRow[] = [
  template("column_schedule", COLUMN_SCHEDULE, "Every structural column with its mark, AISC section, grade, base/top levels, height, and live gravity load."),
  template("beam_schedule", BEAM_SCHEDULE, "Every structural beam with its mark, AISC section, grade, level, span, depth, maximum moment, end reaction, live-load and total-load elastic deflection, their calculated L/Δ ratios, and whether the deflection inputs are complete.", 2),
  template("precast_schedule", PRECAST_SCHEDULE, "Every precast concrete beam, tee, spandrel and column with its mark, catalogue section, level, depth, length, concrete volume and weight from the true section."),
  template("footing_check_schedule", FOOTING_CHECK_SCHEDULE, "Every footing with the greatest soil pressure the check with the least room and its worst junction, as found when structural.layFoundation laid it. Not a review.", 2),
  template("stem_wall_check_schedule", STEM_WALL_CHECK_SCHEDULE, "Every concrete stem wall with the check that has the least room, as found when structural.layFoundation laid it with its fill, support and bars stated. Not a review."),
  template("pile_cap_schedule", PILE_CAP_SCHEDULE, "One row per pile cap type: mark, L × B, thickness, top and bottom reinforcement and notes. A type is shared by every pile cap that names it."),
  template("pad_footing_schedule", PAD_FOOTING_SCHEDULE, "One row per pad footing type: mark, L × B, thickness, top and bottom reinforcement. A type is shared by every footing that names it."),
  template("continuous_footing_schedule", CONTINUOUS_FOOTING_SCHEDULE, "One row per continuous (strip) footing type: mark, width, depth, top and bottom reinforcement. Run length comes from the model."),
  template("foundation_pedestal_schedule", FOUNDATION_PEDESTAL_TYPE_SCHEDULE, "One row per pedestal type: mark, L × B, height, vertical reinforcement, ties and notes."),
  template("pier_schedule", PIER_SCHEDULE, "One row per pier or pile type: mark, diameter, length or penetration, vertical reinforcement and hoop ties. Piers and piles are one family. Numbered notes go below the table."),
  template("slab_quantity_schedule", slabQuantitySchedule(), "Solid concrete slabs by type mark, including a NO TYPE row for unmarked slabs. Total volume includes the edge concrete shown separately."),
  template("wood_truss_schedule", WOOD_TRUSS_SCHEDULE, "One row per prefabricated wood truss mark: how many are placed, configuration, span, pitch, heel, height, plies and spacing, and the first two bearings' reactions and uplift as the truss supplier states them."),
  template("steel_truss_schedule", STEEL_TRUSS_SCHEDULE, "One row per prefabricated cold-formed steel truss mark, with the same columns as the wood truss schedule. Reactions and uplift are the supplier's."),
  template("concrete_quantity_summary", CONCRETE_QUANTITY_SUMMARY, "Concrete volume by type: footprint area and gross volume summed over every placed pad footing, continuous footing, pile cap, pedestal, pier, pile and flagged slab on grade. A separate table from the type schedules, which carry dimensions, reinforcement and notes. No deductions."),
  MASONRY_LINTEL_SCHEDULE,
  // Preserve the published IDs and definitions for explicit requests and saved library references.
  template("footing_schedule", FOOTING_SCHEDULE, "Legacy: use the Pad and Continuous Footing Schedules. Every footing, including pile caps, with its mark, kind, plan dimensions, thickness, and service-level dead, live, equipment, and total gravity loads. A polygonal footing shows its shape, with width and length as its bounding box and its exact footprint area.", 4, true),
  template("pedestal_schedule", PEDESTAL_SCHEDULE, "Legacy: use the Pedestal and Pier Schedules. Every foundation pedestal or pier with its mark, shape, plan size, height, bottom and top elevation, the footing under it, the columns it carries, concrete volume and total gravity load. Pedestals are kept out of the footing and column schedules.", 2, true),
];
