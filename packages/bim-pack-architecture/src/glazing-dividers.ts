import { FRAME_FACE_MM, LEAF_GAP_MM } from "./opening-dimensions";
import { isReadonlyArray, lengthText, type UnitSystem } from "@permitzip/bim-kernel";

/** Centres within the clear glazing, measured up from the bottom and along the wall from its start. */
export interface GlazingDividers {
  readonly horizontal?: readonly number[];
  readonly vertical?: readonly number[];
}

/** The solid parts around a leaf's glass, mm: the rail under it, and the stiles beside it, which the rail over it matches. */
export interface LeafSizes {
  readonly bottomRailMm: number;
  readonly stileMm: number;
}
/** The sizes unless the door or its type gives others (`doorLeafSizes`). */
export const USUAL_LEAF: LeafSizes = { bottomRailMm: 120, stileMm: 60 };
export const LEAST_LEAF_SIZE_MM = 20;
export const DIVIDER_MM = 30;
export const MIN_PANE_MM = 20;

/** The door a leaf is in. A door type can leave its width or height out. */
export interface LeafDoor {
  readonly widthMm?: number;
  readonly heightMm?: number;
  readonly operation?: string;
}

/** How wide each glazed leaf of a door is, as its solids are drawn. */
function leafWidthMm(doorWidthMm: number, operation = ""): number {
  const clear = doorWidthMm - 2 * FRAME_FACE_MM;
  if (operation.includes("SLIDING")) return clear / 2 + 20;
  if (operation.startsWith("SWING_FIXED")) return clear * 0.6 - 20;
  return operation.startsWith("DOUBLE_DOOR") ? (clear - LEAF_GAP_MM) / 2 : clear;
}

/** The glass these sizes leave in each leaf, mm. */
export function glassIn(door: LeafDoor, leaf: LeafSizes): { readonly wideMm: number; readonly highMm: number } {
  return {
    wideMm: door.widthMm === undefined ? Infinity : leafWidthMm(door.widthMm, door.operation) - 2 * leaf.stileMm,
    highMm: door.heightMm === undefined ? Infinity : door.heightMm - FRAME_FACE_MM - leaf.stileMm - leaf.bottomRailMm,
  };
}

/**
 * Checked on read: a file, a type or a later resize can give sizes the door can't hold. The two share the leaf's height,
 * so they are tried together first, then the stiles and then the rail beside the other's usual size.
 */
export function leafSizes(values: Readonly<Record<keyof LeafSizes, unknown>>, door: LeafDoor): LeafSizes {
  const given = (value: unknown, usual: number): number => (typeof value === "number" && Number.isFinite(value) && value >= LEAST_LEAF_SIZE_MM ? value : usual);
  const bottomRailMm = given(values.bottomRailMm, USUAL_LEAF.bottomRailMm);
  const stileMm = given(values.stileMm, USUAL_LEAF.stileMm);
  const fits = (leaf: LeafSizes): boolean => {
    const glass = glassIn(door, leaf);
    // The usual stiles never give way: a leaf too narrow for them is drawn solid, whatever its rail.
    return glass.highMm > MIN_PANE_MM && (leaf.stileMm === USUAL_LEAF.stileMm || glass.wideMm > MIN_PANE_MM);
  };
  return [{ bottomRailMm, stileMm }, { ...USUAL_LEAF, stileMm }, { ...USUAL_LEAF, bottomRailMm }].find(fits) ?? USUAL_LEAF;
}
const MAX_PER_AXIS = 5; // Bound the grid to at most 36 panes per leaf.

function positions(axis: string, input: unknown, span: number, units?: UnitSystem): readonly number[] {
  if (input === undefined) return [];
  if (!isReadonlyArray(input) || input.length > MAX_PER_AXIS) {
    throw new Error(`Use a list of up to ${MAX_PER_AXIS} ${axis} divider positions.`);
  }
  // Multiplying fractions by a span can round a pane just below the exact limit.
  const minimum = MIN_PANE_MM - 1e-6;
  const fractions: number[] = [];
  let start = 0;
  for (const fraction of input) {
    if (typeof fraction !== "number" || !Number.isFinite(fraction) || fraction <= 0 || fraction >= 1) {
      throw new Error(`Enter ${axis} divider positions as fractions between 0 and 1, such as 0.5.`);
    }
    const centre = span * fraction;
    if (centre - DIVIDER_MM / 2 - start < minimum || span - centre - DIVIDER_MM / 2 < minimum) {
      throw new Error(`Order the ${axis} dividers from low to high and leave at least ${lengthText(MIN_PANE_MM, units, { round: "up" })} of glass beside each ${lengthText(DIVIDER_MM, units)} divider.`);
    }
    start = centre + DIVIDER_MM / 2;
    fractions.push(fraction);
  }
  return fractions;
}

function checked(layout: unknown, widthMm: number, heightMm: number, units: UnitSystem | undefined, leaf: LeafSizes): GlazingDividers {
  if (!layout || typeof layout !== "object" || Array.isArray(layout)
    || Object.keys(layout).some(key => key !== "horizontal" && key !== "vertical")) {
    throw new Error("Use horizontal or vertical lists of glazing divider positions.");
  }
  // Only a single swing leaf has dividers.
  const { wideMm: width, highMm: height } = glassIn({ widthMm, heightMm }, leaf);
  const horizontal = positions("horizontal", "horizontal" in layout ? layout.horizontal : undefined, height, units);
  const vertical = positions("vertical", "vertical" in layout ? layout.vertical : undefined, width, units);
  if ((horizontal.length || vertical.length)
    && (!Number.isFinite(width) || !Number.isFinite(height) || Math.min(width, height) < MIN_PANE_MM)) {
    throw new Error("Enlarge the door to fit a divided glass pane inside its frame.");
  }
  return { ...(horizontal.length ? { horizontal } : {}), ...(vertical.length ? { vertical } : {}) };
}

/** The registered text parameter and its native IFC property carry the same compact JSON. */
export function encodeGlazingDividers(layout: GlazingDividers, widthMm: number, heightMm: number, units?: UnitSystem, leaf: LeafSizes = USUAL_LEAF): string {
  return JSON.stringify(checked(layout, widthMm, heightMm, units, leaf));
}

/** Recheck on read. Imported data and a later resize must never produce overlapping or inverted solids. */
export function readGlazingDividers(value: unknown, widthMm: number, heightMm: number, leaf: LeafSizes = USUAL_LEAF): GlazingDividers | null {
  if (typeof value !== "string" || value.length > 400) return null;
  try {
    return checked(JSON.parse(value), widthMm, heightMm, undefined, leaf);
  } catch {
    return null;
  }
}
