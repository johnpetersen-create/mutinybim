import { elementTypeValue, OPENING_SILL_KEY, starterElementType, type BimElement } from "@permitzip/bim-kernel";

/** Nominal dimensions in mm for both the drawn and solid leaves. */
export const FRAME_FACE_MM = 50;
export const LEAF_MM = 45;
export const LEAF_GAP_MM = 3;

/** Both the solid tracks and their dashed plan centre lines stand just outside the door. */
export const SECTIONAL_TRACK_WIDTH_MM = 50;

/** Generic planning dimensions shared by the fixed tracks and the optional
 * motion study. The roller runs through the centre of the vertical track. */
const trackDepthMm = 75;
const rollerInsetMm = trackDepthMm / 2;
export const SECTIONAL_TRACK = Object.freeze({
  depthMm: trackDepthMm,
  rollerInsetMm,
  panelGapMm: 8,
  // Generic vertical-lift planning allowances, matching the overhead-door add-on.
  verticalWidthMm: 76.2,
  verticalRiseMm: (heightMm: number) => heightMm + 305,
  verticalHeadroomMm: (heightMm: number) => heightMm + 457,
  verticalBackroomMm: 600,
  /** Distance from the inside wall face to the last roller after the turn. */
  minimumReturnMm: (heightMm: number, radiusMm: number) => rollerInsetMm + radiusMm + heightMm,
});

/** A straight track carries the leaf on the inside face, clear of the wall above the opening. */
export function verticalSectionalTrack(el: BimElement, elements: Readonly<Record<string, BimElement>>) {
  if (el.kind !== "opening" || el.classId !== "arch.sectional_door" ||
      elementTypeValue(elements, el, "architecture.sectional_lift_type") !== "vertical_lift") return null;
  const size = elementTypeValue(elements, el, "architecture.sectional_track_size_mm");
  const width = typeof size === "number" && Number.isFinite(size) && size > 0 ? size : SECTIONAL_TRACK.verticalWidthMm;
  const depth = Math.max(SECTIONAL_TRACK.depthMm, width * 1.25);
  return { width, depth, near: (depth - 51) / 2, far: (depth + 51) / 2 };
}

export function sectionalBackroomMm(el: BimElement, elements: Readonly<Record<string, BimElement>>): number {
  const depth = elementTypeValue(elements, el, "architecture.keep_out_backroom_mm");
  return typeof depth === "number" && Number.isFinite(depth) && depth > 0 ? depth : 2200;
}

/** Author a floor-level passage only when the type supplies no sill.
 * Existing records keep the kernel's original sill and replay semantics. */
export function newCasedOpeningValues(elements: Readonly<Record<string, BimElement>>, typeId?: string): Record<string, number> | undefined {
  if (typeId) {
    const type = elements[typeId];
    const values = type?.kind === "element_type" ? type.values : starterElementType(typeId)?.values;
    if (values?.[OPENING_SILL_KEY] !== undefined) return undefined;
  }
  return { [OPENING_SILL_KEY]: 0 };
}
