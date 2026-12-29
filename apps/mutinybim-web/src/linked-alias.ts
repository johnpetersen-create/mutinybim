import { parseBranchModelId } from "@permitzip/bim-kernel";

/** Local ids of linked models: they look like this app's own ids, so the tools' schemas are unchanged. */
export const LINKED_ALIAS_PREFIX = "lk-";

export function isLinkedAlias(modelId: string): boolean {
  return (parseBranchModelId(modelId)?.baseModelId ?? modelId).startsWith(LINKED_ALIAS_PREFIX);
}
