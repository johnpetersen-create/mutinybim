import { PROTOCOL_FEATURES, serverProtocol, type Protocol } from "@permitzip/bim-sync";

/**
 * What this server advertises before the hub adds the features it serves. Kept
 * out of server.ts, which starts a server when imported, so the test that
 * counts the full list reads this one.
 */
export function authorityProtocol(storage: { readonly changesetPatch: boolean }): Protocol {
  return serverProtocol([PROTOCOL_FEATURES.pagedBoot, PROTOCOL_FEATURES.branchesImport, ...(storage.changesetPatch ? [PROTOCOL_FEATURES.changesetPatch] : [])]);
}
