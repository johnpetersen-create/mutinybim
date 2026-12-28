import type { BimElement } from "@permitzip/bim-kernel";

/** Whether a number is blank anywhere in stored data. JSON turns NaN into null, and arithmetic reads null as 0. */
export function missesNumber(value: unknown): boolean {
  if (value === null) return true;
  if (typeof value === "number") return !Number.isFinite(value);
  return typeof value === "object" && Object.values(value).some(missesNumber);
}

/** The numbers a placement always has. Readers take one that was left out as 0. */
const PLACED_BY = new Map([["point", ["offsetMm", "rotationDeg"]], ["line", ["startOffsetMm", "endOffsetMm"]], ["area", ["offsetMm"]]]);

/** Whether a stored record is missing a number. What an imported file kept (`provenance`) may be blank: it is never drawn. */
export function recordMissesNumber(e: BimElement): boolean {
  const placement = "placement" in e ? e.placement : undefined;
  return Object.entries(e).some(([key, value]) => {
    // The source describes where a part came from. An IFC type can have a
    // class with no occurrence. Its geometry and parameter values still count.
    if (e.kind === "part_type" && key === "definition" && value !== null) {
      return Object.entries(e.definition).some(([field, data]) => field !== "source" && missesNumber(data));
    }
    return key !== "provenance" && missesNumber(value);
  }) ||
    placement !== undefined && (PLACED_BY.get(placement.kind) ?? []).some(key => !(key in placement) || Reflect.get(placement, key) === undefined);
}
