import type { PlayValuesRow } from "@permitzip/bim-pack/runtime";
import { ANCHOR_KEYS } from "./anchorage";
import { FOOTING_BUTTS_KEY } from "./footing-butt";
import { FOOTING_OUTLINE_KEY, FOOTING_STEPS_KEY } from "./footing-outline";
import { FND_THICKNESS_KEY } from "./foundation-types";
import { STRUCT_KEYS } from "./frame";
import { sectionWithoutSource } from "./sections-stated";

/** What the members, footings and base plates drawn here read. Loads, limits and results stay behind. */
export const STRUCTURAL_PLAY_VALUES: PlayValuesRow = {
  id: "structural.bodies",
  read: (key, value) => (key === STRUCT_KEYS.sectionDefinition ? (typeof value === "string" ? sectionWithoutSource(value) : null) : value),
  keys: [
    STRUCT_KEYS.section, STRUCT_KEYS.sectionDefinition, STRUCT_KEYS.flangeWidth, STRUCT_KEYS.blockouts, STRUCT_KEYS.pedestalHeight, STRUCT_KEYS.pedestalShape,
    "struct.pile_length_mm", FOOTING_OUTLINE_KEY, FOOTING_STEPS_KEY, FOOTING_BUTTS_KEY, FND_THICKNESS_KEY,
    ANCHOR_KEYS.plateThickness, ANCHOR_KEYS.rodDiameter, ANCHOR_KEYS.rodLength, ANCHOR_KEYS.rodEmbedment, ANCHOR_KEYS.rods,
  ],
};
