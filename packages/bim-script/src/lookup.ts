/**
 * `@permitzip/bim-script/lookup`: what answers a script-reference lookup, for
 * a small process that loads none of the kit's functions. The runner's build
 * bundles it with a catalog (`lookup-catalog.ts`).
 */
export { DISCOVERY_LIMIT, discoveryTopic, searchHits } from "./discovery";
export { KIT_EXAMPLES } from "./examples";
export { buildLookupCatalog, catalogAddOns, type LookupCatalog } from "./lookup-catalog";
export { KIT_ENTRIES, allKitRecipes, kitDeclarationBlocks, kitFunctionIndex, prepareDiscoveryCatalog, searchReference } from "./reference";
export { PREBUILT_LOOKUP_CATALOG, REFERENCE_SOURCE } from "./reference-source";
export { scriptAddOnsSchema } from "./script-add-ons";
