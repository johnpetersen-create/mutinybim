// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";

/** What every product catalog says of its document and of its records, wood members and connectors alike. */

export const catalogWords = (max: number) => z.string().trim().min(3).max(max);
const words = catalogWords;
export const catalogSourceSchema = z.strictObject({
  /** The manufacturer, or who publishes the table. */
  maker: words(60),
  /** The evaluation report, table or catalog, and its number. */
  document: words(100),
  revision: z.string().trim().min(1).max(40),
  /** Where the document says it stops being valid. Printed, never compared with today. */
  validUntil: z.string().trim().min(4).max(40).optional(),
  /** Where the values came from, and on what terms the project may hold them. */
  obtained: z.strictObject({ how: z.enum(["typed_from_document", "file_from_maker", "licensed_dataset"]), statement: words(200) }),
  /** The document that takes this one's place, once there is one. */
  supersededBy: words(100).optional(),
});
export type CatalogSource = z.infer<typeof catalogSourceSchema>;

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "is a date as 2026-01-31").refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; }, { message: "is not a day in the calendar" });
/** Whether the typed values were compared with the document, and when. Says nothing about the product. */
export const catalogVerificationSchema = z.discriminatedUnion("status", [
  z.strictObject({ status: z.literal("not_compared") }),
  z.strictObject({ status: z.literal("compared_with_document"), on: day, note: words(160).optional() }),
]);
export type CatalogVerification = z.infer<typeof catalogVerificationSchema>;
export const comparedOn = (v: CatalogVerification | undefined): string | null => (v?.status === "compared_with_document" ? v.on : null);
