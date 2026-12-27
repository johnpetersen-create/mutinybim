// SPDX-License-Identifier: Apache-2.0
import { readFile, stat } from "node:fs/promises";
import * as drawings from "@permitzip/bim-mcp-packs/drawings/reviewed-title-block";

export async function runTitleBlockReview(originalPath: string, selectionPath: string) {
  const selected = drawings.receivedTitleBlockReviewSchema.parse(JSON.parse(await readFile(selectionPath, "utf8")));
  const source = await stat(originalPath);
  if (!source.isFile() || source.size > drawings.MAX_TITLE_BLOCK_PDF_BYTES) throw new Error("Select a readable original PDF under 20 MB.");
  return drawings.inspectReceivedTitleBlock(selected, await readFile(originalPath));
}
