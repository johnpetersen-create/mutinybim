import type { PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { asStair, STAIR_TREAD_KEY } from "./kinds";
import { INSULATION_THICKNESS } from "./rafter-insulation";
import { RAILING_BALUSTER_SPACING_KEY, RAILING_HANDRAIL_KEY, RAILING_HEIGHT_KEY, RAILING_PATH_KEY, RAILING_POST_SPACING_KEY, RAILING_STYLE_KEY } from "./railing";
import { SWEEP_PATH_KEY, SWEEP_SECTION_KEY } from "./sweep";

/** What the bodies, doors and windows drawn here read. Ratings, costs, finishes' names and every other value stay behind. */
export const ARCHITECTURE_PLAY_VALUES: PlayValuesRow = {
  id: "architecture.bodies",
  // Send only the resolved geometry. Stair parameters override the original
  // placement fields after a property edit, and a measured tread lives here.
  forClass: {
    classId: "arch.stair",
    keys: [STAIR_TREAD_KEY, "architecture.risers", "architecture.flight1_risers", "architecture.landing_depth_mm", "architecture.well_gap_mm", "architecture.stair_form", "architecture.stair_turn"],
    read(el): Record<string, string | number> {
      const s = asStair(el);
      if (!s) return {};
      const values: Record<string, string | number> = {};
      if (s.treadMm !== undefined) values[STAIR_TREAD_KEY] = s.treadMm;
      if (s.risers !== undefined) values["architecture.risers"] = s.risers;
      if (s.flight1Risers !== undefined) values["architecture.flight1_risers"] = s.flight1Risers;
      if (s.landingDepthMm !== undefined) values["architecture.landing_depth_mm"] = s.landingDepthMm;
      if (s.wellGapMm !== undefined) values["architecture.well_gap_mm"] = s.wellGapMm;
      if (s.form) values["architecture.stair_form"] = s.form;
      if (s.turn) values["architecture.stair_turn"] = s.turn;
      return values;
    },
  },
  keys: [
    ...["wall_function", "total_thickness", "mullion_material", "frame_depth", "door_operation", "glazed_leaf", "door_bottom_rail_mm", "door_stile_mm", "glazing_dividers", "mullion_spacing", "mullion_width", "mullion_positions", "transom_heights", "door_swing", "door_handing", "door_pocket", "window_partitioning", "sectional_section_count", "sectional_track_standoff_mm", "sectional_lift_type", "sectional_track_size_mm", "sectional_high_lift_mm", "sectional_track_radius_mm", "keep_out_headroom_mm", "keep_out_backroom_mm", "roof_id", "facet_index", "rafter_a", "rafter_b"].map((key) => `architecture.${key}`),
    INSULATION_THICKNESS, RAILING_STYLE_KEY, RAILING_HEIGHT_KEY, RAILING_POST_SPACING_KEY, RAILING_BALUSTER_SPACING_KEY, RAILING_HANDRAIL_KEY, RAILING_PATH_KEY, SWEEP_PATH_KEY, SWEEP_SECTION_KEY,
  ],
};
