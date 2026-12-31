import { catalogSource, type LookupCatalog, type StoredReferenceSource } from "./lookup-catalog";

/** Stands in for `reference-source.ts` in a lookup's program. The runner's build defines the catalog once. */
declare const LOOKUP_CATALOG: LookupCatalog;

export const PREBUILT_LOOKUP_CATALOG: LookupCatalog | null = LOOKUP_CATALOG;
export const REFERENCE_SOURCE: StoredReferenceSource = catalogSource(LOOKUP_CATALOG);
