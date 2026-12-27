import { lengthText, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { BOTTOM_RAIL_MM, MIN_PANE_MM, readGlazingDividers, STILE_MM } from "./glazing-dividers";
import { hasGlazedLeaf, isPocketDoor, resolveDoorOperation } from "./graphics";
import { FRAME_FACE_MM } from "./opening-dimensions";
import { BOTTOM_RAIL_KEY, GLAZING_DIVIDERS_KEY } from "./parameters";
import { valueOf } from "./values";

type Elements = Readonly<Record<string, BimElement>>;

const LEAST_MM = 20;

/** The glass left above a bottom rail in a door this tall, mm. */
const glassAbove = (railMm: number, doorHeightMm: number): number => doorHeightMm - FRAME_FACE_MM - STILE_MM - railMm;

/** Whether a door's leaves have a bottom rail under glass: a glazed swinging leaf, or a sliding door that isn't a pocket door. */
export function hasBottomRail(el: BimElement, elements: Elements): boolean {
  return hasGlazedLeaf(el, elements) || (resolveDoorOperation(el, elements).includes("SLIDING") && !isPocketDoor(el, elements));
}

/** Checked on read: a file, a type or a later resize can give a rail the door can't hold. That one draws at the usual height. */
export function bottomRailMm(value: unknown, doorHeightMm: number): number {
  const fits = typeof value === "number" && Number.isFinite(value) && value >= LEAST_MM && glassAbove(value, doorHeightMm) > MIN_PANE_MM;
  return fits ? value : BOTTOM_RAIL_MM;
}

/** The bottom rail a door is drawn with, mm: its own height, else its type's, else the usual one. */
export function doorBottomRailMm(el: BimElement, elements: Elements): number {
  return el.kind === "opening" ? bottomRailMm(valueOf(el, elements, BOTTOM_RAIL_KEY), el.height) : BOTTOM_RAIL_MM;
}

/** Why a bottom rail can't be this tall, in words, or null. Leave out the door's height for a door type. */
export function bottomRailProblem(railMm: number, doorHeightMm?: number, units?: UnitSystem): string | null {
  if (!Number.isFinite(railMm) || railMm < LEAST_MM) return `Make the bottom rail at least ${lengthText(LEAST_MM, units, { round: "up" })} high.`;
  if (doorHeightMm === undefined || glassAbove(railMm, doorHeightMm) > MIN_PANE_MM) return null;
  return `A bottom rail ${lengthText(railMm, units)} high leaves no room for glass in a door ${lengthText(doorHeightMm, units)} high. Make the rail lower.`;
}

/** Why this door can't take the rail, in words, or null: it has none, the rail is too tall, or its glazing dividers would no longer fit. */
export function doorBottomRailProblem(el: BimElement, elements: Elements, railMm: number, units?: UnitSystem): string | null {
  if (el.kind !== "opening" || el.openingType !== "door" || !hasBottomRail(el, elements)) return "Only a door with a glazed leaf, or a sliding door, has a bottom rail to set.";
  const problem = bottomRailProblem(railMm, el.height, units);
  if (problem) return problem;
  const dividers = valueOf(el, elements, GLAZING_DIVIDERS_KEY);
  const before = readGlazingDividers(dividers, el.width, el.height, doorBottomRailMm(el, elements));
  return before && !readGlazingDividers(dividers, el.width, el.height, railMm) ? "The door's glazing dividers don't fit above a bottom rail this high. Move the dividers first, or make the rail lower." : null;
}
