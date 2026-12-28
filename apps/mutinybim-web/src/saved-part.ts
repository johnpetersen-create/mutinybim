// SPDX-License-Identifier: Apache-2.0
import type { FileHandle } from "node:fs/promises";
import { readSavedJson } from "@permitzip/bim-mcp/saved-json";
import { isModelFile, isModelState, RECORDS } from "./model-file-read";
import type { Summarized } from "./model-summary";

/** Use the full reader's format, record boundaries and end-of-file check. No history or copy stays in memory. */
export async function mainOf(handle: FileHandle, chunkBytes?: number): Promise<Summarized> {
  const file = await readSavedJson(handle, RECORDS, {
    ...(chunkBytes === undefined ? {} : { chunkBytes }),
    discard: (key, depth) => (depth === 2 && key === "history") || (depth === 1 && (key === "copies" || key === "registry")),
  });
  const head = isModelFile(file) ? file.host.main.head : isModelState(file) ? file : null;
  if (!head || !head.elements || !Array.isArray(head.connections)) throw new Error("This file holds no model.");
  return head;
}
