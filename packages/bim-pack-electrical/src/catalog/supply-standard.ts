import { z } from "zod";
import { catalogElementId, catalogEntryOf, catalogEntryRow, type BimElement, type CatalogEntryTypeRow } from "@permitzip/bim-kernel";

/**
 * Project electrical supply voltage standard (#2727):
 * - `"north_american"` (default): 120/208Y, 277/480Y, 120/240 V, 347/600 V.
 *   Models without a saved record read as `"north_american"`, unchanged from before.
 * - `"iec_400_230"`: 400Y/230 V three-phase four-wire (380/220 and 415/240 V
 *   nameplates map onto the same 400/230 V nominal network; 230 V single-pole
 *   loads sit on one phase and neutral; 400 V three-pole loads sit on three phases).
 *
 * Stored as a singleton `service_catalog` record (`electrical_supply_standard`)
 * so it stays inside the electrical add-on, syncs/undoes like every other model
 * setting, and is readable in O(1) from `model.elements`.
 */

export const SUPPLY_STANDARDS = ["north_american", "iec_400_230"] as const;
export type SupplyStandard = (typeof SUPPLY_STANDARDS)[number];

export const DEFAULT_SUPPLY_STANDARD: SupplyStandard = "north_american";
export const SUPPLY_STANDARD_NAME = "Electrical supply standard";

export const SUPPLY_STANDARD_LABELS: Readonly<Record<SupplyStandard, string>> = {
  north_american: "North American (120/208, 277/480, 120/240 V)",
  iec_400_230: "400/230 V three-phase (IEC, 380/220–415/240 V)",
};

export const supplyStandardSchema = z.object({
  type: z.literal("electrical_supply_standard"),
  name: z.literal(SUPPLY_STANDARD_NAME),
  standard: z.enum(SUPPLY_STANDARDS),
});
export type SupplyStandardEntry = z.infer<typeof supplyStandardSchema>;

export const SUPPLY_STANDARD_ROW: CatalogEntryTypeRow = {
  type: "electrical_supply_standard",
  idPrefix: "esup",
  label: "Electrical supply voltage standard",
  schema: supplyStandardSchema,
  nameOf: (entry) => {
    const name = (entry as { readonly name?: unknown }).name;
    return typeof name === "string" ? name : "";
  },
  trade: () => "electrical",
};

/** The project record to carry in partial reads and track even when it is absent. */
export function supplyStandardRecordId() {
  return catalogEntryRow("electrical_supply_standard")
    ? catalogElementId("electrical_supply_standard", SUPPLY_STANDARD_NAME)
    : null;
}

/** The supply voltage standard in force for this model's elements; defaults to `"north_american"`. */
export function supplyStandardOf(elements: Readonly<Record<string, BimElement>>): SupplyStandard {
  const entry = catalogEntryOf(elements, "electrical_supply_standard", SUPPLY_STANDARD_NAME);
  return entry?.standard === "iec_400_230" ? "iec_400_230" : DEFAULT_SUPPLY_STANDARD;
}
