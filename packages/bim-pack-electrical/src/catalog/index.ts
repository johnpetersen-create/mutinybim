import { z } from "zod";
import { connectionTypeObjectSchema, type CatalogEntryTypeRow } from "@permitzip/bim-kernel";
import { CIRCUIT_TEMPLATE_ROW, circuitTemplateSchema, type CircuitTemplateEntry } from "./circuit-templates";
import { DEFAULT_LOAD_CLASS, DEFAULT_LOAD_VA, DEFAULT_VOLTAGE, MAX_LOAD_VA, MAX_VOLTAGE } from "./connection-fields";
import { loadClassSchema } from "./load-classes";
import { FEEDER_TYPE_ROW, feederTypeSchema, type FeederTypeEntry } from "./feeder-types";
import { DEMAND_PROFILE_ROW, demandProfileEntrySchema, type DemandProfileEntry } from "./demand-profiles";
import { DRAFTING_STANDARD_ROW, draftingStandardSchema, type DraftingStandardEntry } from "./drafting-standard";
import { SUPPLY_STANDARD_ROW, supplyStandardSchema, type SupplyStandardEntry } from "./supply-standard";
import { PHOTOMETRIC_PROFILE_CATALOG_ROW, photometricProfileEntrySchema, type PhotometricProfileEntry } from "../photometrics/parameters";

export * from "./circuit-templates";
export * from "./connection-fields";
export * from "./load-classes";
export * from "./feeder-types";
export * from "./drafting-standard";
export * from "./supply-standard";
export * from "./demand-profiles";

/**
 * Electrical's catalog record types (`CATALOG_ENTRY_POINT`, round 12): feeder
 * types, room templates, drafting standards, and IES LM-63 photometric profiles.
 * Typed reads narrow through the kernel's `CatalogEntryTypes`, which this add-on extends.
 */
declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    feeder_type: FeederTypeEntry;
    circuit_template: CircuitTemplateEntry;
    electrical_drafting: DraftingStandardEntry;
    electrical_supply_standard: SupplyStandardEntry;
    photometric_profile: PhotometricProfileEntry;
    demand_profile: DemandProfileEntry;
  }
}

export const ELECTRICAL_CATALOG_ROWS: readonly CatalogEntryTypeRow[] = [FEEDER_TYPE_ROW, CIRCUIT_TEMPLATE_ROW, DRAFTING_STANDARD_ROW, SUPPLY_STANDARD_ROW, PHOTOMETRIC_PROFILE_CATALOG_ROW, DEMAND_PROFILE_ROW];

/** Poles a connection type's load takes (Electrical's reading of the shared record). */
export const CONNECTION_TYPE_POLES = [1, 2, 3] as const;

/** A connection type with Electrical's fields read strictly and filled with this add-on's defaults (the same values its rows give). */
const electricalConnectionTypeSchema = connectionTypeObjectSchema.extend({
  loadVa: z.number().min(0).max(MAX_LOAD_VA).default(DEFAULT_LOAD_VA),
  voltage: z.number().positive().max(MAX_VOLTAGE).default(DEFAULT_VOLTAGE),
  loadClass: loadClassSchema().default(DEFAULT_LOAD_CLASS),
});

/** The records the Electrical types dialog and the electrical agent tool edit. */
export const electricalCatalogEntrySchema = z.discriminatedUnion("type", [electricalConnectionTypeSchema, feederTypeSchema, circuitTemplateSchema, draftingStandardSchema, supplyStandardSchema, photometricProfileEntrySchema, demandProfileEntrySchema]);
