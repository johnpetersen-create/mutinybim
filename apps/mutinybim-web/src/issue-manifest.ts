// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { ModelFile } from "./model-files";

export const SHEETS_SHOWN = 500;

/** Only the exact stored main-model manifest may support a reissue claim. */
export const issueManifestSchema = z.object({
  kind: z.literal("drawing_set"), issueId: z.string().min(1), modelId: z.string().min(1),
  modelRevision: z.number().int().nonnegative(), pdfFile: z.string().min(1), pdfSha256: z.string().regex(/^[a-f0-9]{64}$/),
  capturedAt: z.string().refine(value => Number.isFinite(Date.parse(value))),
  sheets: z.array(z.object({ number: z.string().trim().min(1).max(60) })).min(1).max(SHEETS_SHOWN)
    .refine(rows => new Set(rows.map(row => row.number)).size === rows.length),
});

/** The Files page and recipient grants must agree on the issue and its capture. */
export function matchesIssuedFile(manifest: z.infer<typeof issueManifestSchema>, file: ModelFile, issueId: string): boolean {
  return manifest.issueId === issueId && manifest.modelId === file.model_id && manifest.modelRevision === file.revision
    && manifest.pdfFile === file.storage_key.slice(file.storage_key.lastIndexOf("/") + 1) && manifest.pdfSha256 === file.sha256
    && Date.parse(manifest.capturedAt) === Date.parse(file.created_at);
}
