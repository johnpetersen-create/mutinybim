// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import { canOpenPdf } from "../src/pdf-file";

const MAX_DRAWING_BYTES = 150 * 1024 ** 2;

const pageSchema = z.looseObject({
  more: z.boolean(),
  files: z.array(z.looseObject({
    id: z.string(),
    name: z.string(),
    category: z.string(),
    sizeBytes: z.number(),
    audience: z.enum(["all", "editors"]).optional(),
  })),
});

export interface ListedDrawingFile {
  readonly id: string;
  readonly name: string;
  readonly audience?: "all" | "editors";
}

/** The model's drawing files, from every page: an older upload is still a valid sheet source after the first 100 files. Plain-text briefs are never listed here. */
export async function listDrawingFiles(uploadsUrl: string, signal: AbortSignal): Promise<ListedDrawingFile[]> {
  const drawings = new Map<string, ListedDrawingFile>();
  for (let page = 0; ; page++) {
    const reply = await fetch(`${uploadsUrl}?page=${page}`, { signal });
    if (!reply.ok) throw new Error("Unable to list model drawings.");
    const read = pageSchema.safeParse(await reply.json());
    if (!read.success) {
      console.error("[mutinybim-web] the list of model files couldn't be read", read.error.issues.slice(0, 3));
      throw new Error("Unable to list model drawings. Reload the page and try again.");
    }
    for (const file of read.data.files) {
      if (file.category === "drawing" && file.sizeBytes <= MAX_DRAWING_BYTES) {
        drawings.set(file.id, { id: file.id, name: file.name, ...(file.audience ? { audience: file.audience } : {}) });
      }
    }
    if (!read.data.more) return [...drawings.values()];
  }
}

const pdfMetadata = z.object({
  id: z.uuid(), name: z.string(), category: z.string(), sizeBytes: z.number().int(),
  audience: z.enum(["all", "editors"]),
});

/** Check one upload with this viewer's current permissions without enumerating other model files. */
export async function lookupPdf(filesBase: string, id: string, signal: AbortSignal) {
  if (!z.uuid().safeParse(id).success) return null;
  const reply = await fetch(filesBase + id + "?metadata", { signal, cache: "no-store" });
  if (!reply.ok) return null;
  const result = pdfMetadata.safeParse(await reply.json());
  if (!result.success || result.data.id !== id) return null;
  const { name, category, sizeBytes, audience } = result.data;
  return canOpenPdf(category, name, sizeBytes) ? { name, audience } : null;
}
