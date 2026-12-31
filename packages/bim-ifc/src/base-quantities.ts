import { measureElement, wallBodyProfile, wallProfileHasCrossSlope, type BimElement, type IfcKeptSet, type Wall } from "@permitzip/bim-kernel";
import type { PropertyBag } from "./properties";

/**
 * The standard base quantity set of a wall, slab, beam, column or footing (`Qto_WallBaseQuantities`, …), with the values the
 * takeoff gives for the same element (`measureElement`), so a file's quantities and the model's schedules agree.
 *
 * Only what is known is written: a measure the element's rule didn't take has no quantity. A wall's thickness and height
 * and a slab's thickness are the element's own, as no rule reports them.
 */

type Elements = Readonly<Record<string, BimElement>>;

/** A precast beam's blockouts: its section isn't the same along its length, so it has no one section area. */
const BLOCKOUTS_KEY = "struct.blockouts";

/** The set of each IFC entity, and the only record kind it is written for. */
const BASE_SETS: ReadonlyMap<string, { readonly kind: BimElement["kind"]; readonly set: string }> = new Map([
  ["IfcWall", { kind: "wall", set: "Qto_WallBaseQuantities" }],
  ["IfcSlab", { kind: "slab", set: "Qto_SlabBaseQuantities" }],
  ["IfcBeam", { kind: "beam", set: "Qto_BeamBaseQuantities" }],
  ["IfcColumn", { kind: "column", set: "Qto_ColumnBaseQuantities" }],
  ["IfcFooting", { kind: "component", set: "Qto_FootingBaseQuantities" }],
]);

/** A wall's one height, or undefined when its base or top steps or slopes: no single number is its height then. */
function constantHeightMm(wall: Wall): number | undefined {
  const profile = wallBodyProfile(wall);
  const first = profile?.[0];
  if (!profile || !first) return wall.height;
  if (wallProfileHasCrossSlope(profile)) return undefined;
  const height = first.topMm - first.baseMm;
  return profile.every((p) => p.baseMm === first.baseMm && p.topMm === first.topMm) ? height : undefined;
}

/**
 * Put an element's base quantities in `bag`. `kept` is the sets its own file gave it that still describe it: when this
 * set is among them it stays whole, as the file had it, since a mix of two sources' measures wouldn't agree.
 */
export function baseQuantities(bag: PropertyBag, elements: Elements, el: BimElement, entity: string, kept: readonly IfcKeptSet[], warn: (message: string) => void): void {
  const base = BASE_SETS.get(entity);
  if (!base || el.kind !== base.kind || kept.some((s) => s.name === base.set)) return;
  const measure = measureElement(elements, el);
  const values = measure?.values ?? {};
  const put = (name: string, value: number | undefined, unit: "mm" | "m" | "m2" | "m3", key?: string): void => {
    if (value === undefined || !Number.isFinite(value) || value <= 0) return;
    const description = key ? measure?.assumed?.[key] : undefined;
    bag.quantity(base.set, { kind: "number", name, value, unit, ...(description ? { description } : {}) });
  };
  const length = values["qto.length"];
  const volume = values["qto.volume"];
  if (el.kind === "wall") {
    put("Length", length, "m", "qto.length");
    // An explicit occurrence parameter maps to Width before geometry fills in the remaining quantities.
    const width = bag.qtos.get(base.set)?.get("Width");
    if (!width) put("Width", el.thickness, "mm");
    else if (width.value !== el.thickness) {
      warn(`${el.id}: mapped Width (${width.value} mm) differs from the wall body (${el.thickness} mm). NetVolume uses the body thickness.`);
    }
    put("Height", constantHeightMm(el), "mm");
    put("GrossSideArea", values["qto.area_gross"], "m2", "qto.area_gross");
    put("NetSideArea", values["qto.area_net"], "m2", "qto.area_net");
  } else if (el.kind === "slab") {
    put("Depth", el.thickness, "mm");
    put("NetArea", values["qto.area"], "m2", "qto.area");
  } else if (el.kind === "beam" || el.kind === "column") {
    put("Length", length, "m", "qto.length");
    // Volume over length is the area square to the member, for a sloped one with plumb ends too.
    const blockouts = el.values?.[BLOCKOUTS_KEY];
    const uniform = typeof blockouts !== "string" || blockouts.trim() === "";
    if (uniform && volume !== undefined && length !== undefined && length > 0) put("CrossSectionArea", volume / length, "m2");
  }
  put("NetVolume", volume, "m3", "qto.volume");
}
