import { elementTypeSize, lengthText, type BimElement, type UnitSystem } from "@permitzip/bim-kernel";
import { glassIn, leafSizes, LEAST_LEAF_SIZE_MM, MIN_PANE_MM, readGlazingDividers, USUAL_LEAF, type LeafDoor, type LeafSizes } from "./glazing-dividers";
import { hasGlazedLeaf, isPocketDoor, resolveDoorOperation } from "./graphics";
import { BOTTOM_RAIL_KEY, GLAZING_DIVIDERS_KEY, STILE_KEY } from "./parameters";
import { valueOf } from "./values";

type Elements = Readonly<Record<string, BimElement>>;

/** The sizes a glazed leaf's solid parts can be given: the rail under the glass, and the stiles beside it, which the rail over it matches. */
export type LeafSize = keyof LeafSizes;
export const LEAF_SIZE_KEYS: Readonly<Record<LeafSize, string>> = { bottomRailMm: BOTTOM_RAIL_KEY, stileMm: STILE_KEY };

const WORDS: Readonly<Record<LeafSize, { readonly the: string; readonly across: string; readonly less: string }>> = {
  bottomRailMm: { the: "bottom rail", across: "high", less: "Make the rail lower." },
  stileMm: { the: "stiles", across: "wide", less: "Make the stiles narrower." },
};

/** Whether a door's leaves have stiles and rails around glass: a glazed swinging leaf, or a sliding door that isn't a pocket door. */
export function hasLeafSizes(el: BimElement, elements: Elements): boolean {
  return hasGlazedLeaf(el, elements) || (resolveDoorOperation(el, elements).includes("SLIDING") && !isPocketDoor(el, elements));
}

/** What a door's or a door type's leaves are sized from. A type can leave its width or height out. */
export function leafDoorOf(el: BimElement, elements: Elements): LeafDoor {
  if (el.kind === "opening") return { widthMm: el.width, heightMm: el.height, operation: resolveDoorOperation(el, elements) };
  return el.kind === "element_type" ? { ...elementTypeSize(el), operation: resolveDoorOperation(el, elements) } : {};
}

/** The bottom rail and stiles a door is drawn with, or a door type gives, mm: its own, else its type's, else the usual ones. `changed` stands in for a value it would be given. */
export function doorLeafSizes(el: BimElement, elements: Elements, changed: Partial<Record<LeafSize, unknown>> = {}): LeafSizes {
  return leafSizes({ bottomRailMm: valueOf(el, elements, BOTTOM_RAIL_KEY), stileMm: valueOf(el, elements, STILE_KEY), ...changed }, leafDoorOf(el, elements));
}

/** Why a bottom rail or stiles can't be this size with the leaf's other part as it is, in words, or null. A door type can leave its width or height out. */
export function leafSizeProblem(which: LeafSize, sizeMm: number, leaf: LeafSizes, door: LeafDoor, units?: UnitSystem): string | null {
  const { the, across, less } = WORDS[which];
  if (!Number.isFinite(sizeMm) || sizeMm < LEAST_LEAF_SIZE_MM) return `Make the ${the} at least ${lengthText(LEAST_LEAF_SIZE_MM, units, { round: "up" })} ${across}.`;
  const glass = glassIn(door, { ...leaf, [which]: sizeMm });
  const named = `${the.charAt(0).toUpperCase()}${the.slice(1)} ${lengthText(sizeMm, units)} ${across} ${which === "stileMm" ? "leave" : "leaves"} no room for glass in a door`;
  const start = which === "stileMm" ? named : `A ${named.charAt(0).toLowerCase()}${named.slice(1)}`;
  // Both take from the height, so when the other isn't its usual size either can be the one to change.
  const other = which === "stileMm" ? "bottomRailMm" : "stileMm";
  if (door.heightMm !== undefined && glass.highMm <= MIN_PANE_MM && leaf[other] !== USUAL_LEAF[other]) {
    const both = { ...leaf, [which]: sizeMm };
    return `Stiles ${lengthText(both.stileMm, units)} wide and a bottom rail ${lengthText(both.bottomRailMm, units)} high leave no room for glass in a door ${lengthText(door.heightMm, units)} high. Make one of them smaller.`;
  }
  if (door.heightMm !== undefined && glass.highMm <= MIN_PANE_MM) return `${start} ${lengthText(door.heightMm, units)} high. ${less}`;
  if (which === "stileMm" && door.widthMm !== undefined && glass.wideMm <= MIN_PANE_MM) return `${start} ${lengthText(door.widthMm, units)} wide. ${less}`;
  return null;
}

/** Why this door can't take the size, in words, or null: its leaves have no glass, the size is too big, or its glazing dividers would no longer fit. */
export function doorLeafSizeProblem(el: BimElement, elements: Elements, which: LeafSize, sizeMm: number, units?: UnitSystem): string | null {
  const { the } = WORDS[which];
  if (el.kind !== "opening" || el.openingType !== "door" || !hasLeafSizes(el, elements)) return `Only a door with a glazed leaf, or a sliding door, has ${which === "stileMm" ? "stiles" : `a ${the}`} to set.`;
  const before = doorLeafSizes(el, elements);
  const problem = leafSizeProblem(which, sizeMm, before, leafDoorOf(el, elements), units);
  if (problem) return problem;
  const dividers = valueOf(el, elements, GLAZING_DIVIDERS_KEY);
  if (!readGlazingDividers(dividers, el.width, el.height, before) || readGlazingDividers(dividers, el.width, el.height, doorLeafSizes(el, elements, { [which]: sizeMm }))) return null;
  return which === "stileMm"
    ? "The door's glazing dividers don't fit between stiles this wide. Move the dividers first, or make the stiles narrower."
    : "The door's glazing dividers don't fit above a bottom rail this high. Move the dividers first, or make the rail lower.";
}
