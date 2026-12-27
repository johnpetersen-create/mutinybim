import type { PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { INSULATION_THICKNESS } from "./rafter-insulation";
import { RAILING_BALUSTER_SPACING_KEY, RAILING_HANDRAIL_KEY, RAILING_HEIGHT_KEY, RAILING_PATH_KEY, RAILING_POST_SPACING_KEY, RAILING_STYLE_KEY } from "./railing";
import { SWEEP_PATH_KEY, SWEEP_SECTION_KEY } from "./sweep";

/** What the bodies, doors and windows drawn here read. Ratings, costs, finishes' names and every other value stay behind. */
export const ARCHITECTURE_PLAY_VALUES: PlayValuesRow = {
  id: "architecture.bodies",
  keys: [
    ...["wall_function", "total_thickness", "mullion_material", "frame_depth", "door_operation", "glazed_leaf", "door_bottom_rail_mm", "door_stile_mm", "glazing_dividers", "mullion_spacing", "mullion_width", "mullion_positions", "transom_heights", "door_swing", "door_handing", "door_pocket", "window_partitioning", "sectional_section_count", "sectional_lift_type", "sectional_high_lift_mm", "sectional_track_radius_mm", "keep_out_headroom_mm", "keep_out_backroom_mm", "roof_id", "facet_index", "rafter_a", "rafter_b"].map((key) => `architecture.${key}`),
    INSULATION_THICKNESS, RAILING_STYLE_KEY, RAILING_HEIGHT_KEY, RAILING_POST_SPACING_KEY, RAILING_BALUSTER_SPACING_KEY, RAILING_HANDRAIL_KEY, RAILING_PATH_KEY, SWEEP_PATH_KEY, SWEEP_SECTION_KEY,
  ],
};
