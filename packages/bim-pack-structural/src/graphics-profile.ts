// SPDX-License-Identifier: Apache-2.0
/**
 * The structural graphics profile (USGS): the one place its paper line widths are written. A new
 * structural detail view takes it unless it says `graphicsProfile: null`; how each value is applied is the kernel's
 * `drawing/graphics-profile.ts`. The profile styles what an author drew. It says nothing about the structure.
 *
 * The values may still change: they have not been checked on paper. Once a version is approved, a change that
 * moves existing drawings gets a new id.
 */
import type { GraphicStylePresetRow, GraphicsProfile } from "@permitzip/bim-kernel";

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
  // Sizes follow the note cap height h (2.38 mm): tick h, arrowhead 1.33h by a third, extension gap and overrun 0.5h.
  symbols: { tickLengthMm: 2.4, arrowLengthMm: 3.2, arrowWidthMm: 1.05, extensionGapMm: 1.2, extensionOverrunMm: 1.2, inchesUnderOneFoot: true },
  // Proportions from the owner's reference datum: a circle about twice the cap height, at the far end of its line.
  elevationMark: { diameterMm: 4.5, textMm: 2.4, textGapMm: 2.2, lineGapMm: 1.8, clearanceMm: 1.5 },
  viewTitle: { capMm: 3.2, scaleCapMm: 2, bold: false, ruleMm: 0.35, circleDiameterMm: 9.5 },
  // Earth band 1.35h deep; stipple and triangles as on the approved specimen.
  materials: {
    earth: { groupPitchMm: 4.6, strokeGapMm: 1, depthMm: 3.2 },
    concrete: { spacingMm: 3, dotRadiusMm: 0.13, triangleMm: 1.8, triangleEvery: 14 },
    // Sand and grout: a finer, closer stipple with no aggregate.
    sand: { spacingMm: 1.1, dotRadiusMm: 0.1 },
  },
};

/**
 * The built-in structural graphic styles: one for each line role, so a detail can say what an item is drawn as without
 * creating a style or giving a width. Each sets only its role, so it changes nothing on a view without the profile.
 */
export const STRUCTURAL_GRAPHIC_STYLES: readonly GraphicStylePresetRow[] = [
  { id: "struct.cut-outline", name: "Structural: cut outline", lineRole: "cut_outline" },
  { id: "struct.reinforcement", name: "Structural: reinforcement", lineRole: "reinforcement" },
  { id: "struct.primary-member", name: "Structural: primary member", lineRole: "primary_member" },
  { id: "struct.secondary", name: "Structural: secondary", lineRole: "secondary" },
  { id: "struct.finished-grade", name: "Structural: finished grade", lineRole: "finished_grade" },
  { id: "struct.annotation", name: "Structural: annotation", lineRole: "annotation" },
  { id: "struct.material", name: "Structural: material pattern", lineRole: "material" },
];
