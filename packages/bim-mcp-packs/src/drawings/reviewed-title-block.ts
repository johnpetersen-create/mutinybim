// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest, reviewedTitleProfileSchema, reviewTitleBlockFields, titleReviewFields, type TitleFieldObservation } from "@permitzip/bim-kernel/received-files";
import { z } from "zod";
import { loadPdfjs, type PdfTextItemLike } from "../support/cut-sheet/pdfjs";

const fraction = z.number().min(0).max(1);
const box = z.object({ left: fraction, top: fraction, right: fraction, bottom: fraction }).strict().refine(
  (b) => b.left < b.right && b.top < b.bottom, "Select a nonempty value cell.",
);
export const receivedTitleBlockReviewSchema = z.object({
  profile: reviewedTitleProfileSchema,
  discipline: z.string().regex(/^[a-z][a-z0-9_-]{0,62}$/),
  pdf: z.object({ id: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,59}$/), origin: z.enum(["received_pdf", "stamped_pdf"]),
    digest: z.string().regex(/^sha256:[a-f0-9]{64}$/), page: z.number().int().min(1).max(256) }).strict(),
  regions: z.array(z.object({ field: z.enum(titleReviewFields), region: box }).strict()).max(titleReviewFields.length),
}).strict().superRefine(({ regions }, ctx) => {
  for (const [i, a] of regions.entries()) for (const b of regions.slice(i + 1)) {
    if (a.field === b.field || (a.region.left < b.region.right && a.region.right > b.region.left &&
        a.region.top < b.region.bottom && a.region.bottom > b.region.top)) {
      ctx.addIssue({ code: "custom", message: "Give each field a distinct, non-overlapping value cell." });
    }
  }
});
export type ReceivedTitleBlockReview = z.infer<typeof receivedTitleBlockReviewSchema>;
export const MAX_TITLE_BLOCK_PDF_BYTES = 20 * 1024 * 1024;

/** Text whose position on the page (the last two numbers of its transform) can be read. */
type PlacedText = PdfTextItemLike & { readonly transform: { readonly 4: number; readonly 5: number } };

function isPlaced(item: unknown): item is PlacedText {
  if (typeof item !== "object" || item === null) return false;
  const transform: unknown = Reflect.get(item, "transform");
  return typeof Reflect.get(item, "str") === "string" && Array.isArray(transform) && Number.isFinite(transform[4]) && Number.isFinite(transform[5]);
}

/** Compare selectable value cells on exact original PDF bytes. Never renders, changes or authenticates this PDF. */
export async function inspectReceivedTitleBlock(input: ReceivedTitleBlockReview, original: Uint8Array) {
  const request = receivedTitleBlockReviewSchema.parse(input);
  if (!original.length || original.length > MAX_TITLE_BLOCK_PDF_BYTES || new TextDecoder().decode(original.subarray(0, 5)) !== "%PDF-") {
    throw new Error("Select the original readable PDF under 20 MB.");
  }
  if (payloadDigest(original) !== request.pdf.digest) throw new Error("The original PDF bytes no longer match their reviewed digest.");
  const { getDocument } = await loadPdfjs();
  const task = getDocument({ data: new Uint8Array(original), useSystemFonts: true, isEvalSupported: false });
  try {
    const pdf = await task.promise;
    if (request.pdf.page > pdf.numPages) throw new Error("The exact PDF doesn't contain the selected page.");
    const page = await pdf.getPage(request.pdf.page);
    const viewport = page.getViewport({ scale: 1 });
    const text = await page.getTextContent();
    if (text.items.length > 30_000) throw new Error("The selected page has too much text to review.");
    const placed = text.items.filter(isPlaced).flatMap((t) => {
      const [x, y] = viewport.convertToViewportPoint(t.transform[4], t.transform[5]);
      const value = t.str.trim();
      return value ? [{ text: value, x: x / viewport.width, y: y / viewport.height }] : [];
    });
    if (!placed.length) throw new Error("The selected page contains no selectable text. Review it manually without changing the original.");
    const observations: TitleFieldObservation[] = request.regions.map(({ field, region }) => ({
      field, text: placed.filter(({ x, y }) => x >= region.left && x < region.right && y >= region.top && y < region.bottom)
        .sort((a, b) => a.y - b.y || a.x - b.x).map(({ text }) => text).join(" "),
    }));
    const done = reviewTitleBlockFields(request.profile, request.discipline, observations);
    // The receipt pins the selected profile, local observations and value cells but needn't repeat names.
    const expectedDigest = payloadDigest(canonicalBytes(request.profile));
    const observationDigest = payloadDigest(canonicalBytes(observations));
    const result = { schema: "title-block-review/v1" as const, original: request.pdf, expectedDigest, observationDigest,
      regionSelection: request.regions, signatureEvidence: "text_only_not_verified" as const, ...done };
    return { ...result, digest: payloadDigest(canonicalBytes(result)) };
  } finally { await task.destroy?.().catch(() => undefined); }
}
