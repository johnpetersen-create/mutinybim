// SPDX-License-Identifier: Apache-2.0
/**
 * The structural graphics profile (USGS): the one place its paper line widths are written. A new
 * structural detail view takes it unless it says `graphicsProfile: null`; how each value is applied is the kernel's
 * `drawing/graphics-profile.ts`. The profile styles what an author drew. It says nothing about the structure.
 *
 * The values may still change: they have not been checked on paper. Once a version is approved, a change that
 * moves existing drawings gets a new id.
 */
import type { GraphicsProfile } from "@permitzip/bim-kernel";

export const STRUCTURAL_GRAPHICS_PROFILE_ID = "struct.usgs-1";

/** The two widths a print test can overturn. If they break up on paper, use 0.18 and 0.13. */
const ANNOTATION_MM = 0.13;
const PATTERN_MM = 0.09;

const SECONDARY_MM = 0.25;
const OUTLINE_MM = 0.35;
const HEAVIEST_MM = 0.5;

export const STRUCTURAL_GRAPHICS_PROFILE: GraphicsProfile = {
  id: STRUCTURAL_GRAPHICS_PROFILE_ID,
  defaultForDisciplines: ["structure"],
  label: "Structural graphics (USGS)",
  penMm: { thin: SECONDARY_MM, medium: OUTLINE_MM, wide: HEAVIEST_MM, heavy: HEAVIEST_MM },
  roleMm: {
    reinforcement: HEAVIEST_MM,
    primary_member: HEAVIEST_MM,
    cut_outline: OUTLINE_MM,
    finished_grade: OUTLINE_MM,
    secondary: SECONDARY_MM,
    annotation: ANNOTATION_MM,
    material: PATTERN_MM,
  },
  annotationMm: ANNOTATION_MM,
  tickMm: OUTLINE_MM,
  patternMm: PATTERN_MM,
};
