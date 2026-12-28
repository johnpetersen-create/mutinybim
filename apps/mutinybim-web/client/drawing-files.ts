// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

const MAX_DRAWING_BYTES = 150 * 1024 ** 2;

const pageSchema = z.looseObject({
  more: z.boolean(),
  files: z.array(z.looseObject({ id: z.string(), name: z.string(), category: z.string(), sizeBytes: z.number() })),
});

/** The model's drawing files, from every page: an older upload is still a valid sheet source after the first 100 files. */
export async function listDrawingFiles(uploadsUrl: string, signal: AbortSignal): Promise<{ id: string; name: string }[]> {
  const drawings = new Map<string, { id: string; name: string }>();
  for (let page = 0; ; page++) {
    const reply = await fetch(`${uploadsUrl}?page=${page}`, { signal });
    if (!reply.ok) throw new Error("Unable to list model drawings.");
    const read = pageSchema.safeParse(await reply.json());
    if (!read.success) {
      console.error("[mutinybim-web] the list of model files couldn't be read", read.error.issues.slice(0, 3));
      throw new Error("Unable to list model drawings. Reload the page and try again.");
    }
    for (const file of read.data.files) if (file.category === "drawing" && file.sizeBytes <= MAX_DRAWING_BYTES) drawings.set(file.id, file);
    if (!read.data.more) return [...drawings.values()];
  }
}
