// SPDX-License-Identifier: Apache-2.0
import { stat } from "node:fs/promises";
import type { SavedModelFile } from "@permitzip/bim-mcp";
import { savedJsonSize } from "@permitzip/bim-mcp/saved-json";

/**
 * A model file is large from here. A save holds the whole file in memory, and
 * this is about a fifth of the largest file measured to open and save with 3 GB
 * of JavaScript memory (#2824). The hosted app has 4.5 GB, for all open models.
 */
export const LARGE_MODEL_FILE_BYTES = 512 * 1024 * 1024;

export interface LargeModelFile {
  readonly bytes: number;
  /** Everything but Main as it is now: its history, and the copies and theirs. */
  readonly historyBytes: number;
}

/** The last answer for each large file, and the save it is of: passing over a large head takes a moment. */
const measured = new Map<string, { readonly save: string; readonly large: LargeModelFile }>();

/** Null for a file that isn't large, or is gone. Costs one `stat` for all but the large ones. */
export async function largeModelFile({ file, inside }: SavedModelFile, from = LARGE_MODEL_FILE_BYTES): Promise<LargeModelFile | null> {
  const info = await stat(file, { bigint: true }).catch((err: unknown) => {
    if (typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT") return null;
    throw err;
  });
  const bytes = Number(info?.size ?? 0);
  if (!info || bytes < from) {
    measured.delete(file);
    return null;
  }
  const save = `${info.ino}:${info.size}:${info.mtimeNs}`;
  const known = measured.get(file);
  if (known?.save === save) return known.large;
  // A file without a head inside is a model nobody has changed yet: it is all design.
  const head = await savedJsonSize(file, inside);
  const large = { bytes, historyBytes: head === null ? 0 : Math.max(0, bytes - head) };
  measured.set(file, { save, large });
  return large;
}
