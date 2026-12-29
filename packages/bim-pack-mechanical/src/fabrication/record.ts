// SPDX-License-Identifier: Apache-2.0
import type { CatalogEntryTypeRow } from "@permitzip/bim-kernel";
import { z } from "zod";

/**
 * What a sheet metal shop works to for one group of ducts, and the
 * catalog record (`mechanical.duct_cut_list`) that keeps it in the model. The drawings,
 * the list and the view all read the one record, so they can't disagree.
 *
 * Nothing here has a default. The gauge and the allowances are the shop's own,
 * and a made-up one would be cut into metal.
 */

const words = (max: number) => z.string().trim().min(1).max(max);
const allowance = z.number().min(0).max(300);

const fields = {
  marks: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,11}$/, "Start piece marks with up to 12 letters, digits or dashes").describe("What every piece mark starts with."),
  elements: z.array(words(200)).min(1).max(500).refine((ids) => new Set(ids).size === ids.length, "Name each duct piece once").describe("Duct segments and fittings, in the order they are marked."),
  sheet: z.strictObject({
    gauge: words(40).describe("What the shop calls the sheet, such as 24 ga G90."),
    thicknessMm: z.number().gt(0).max(20),
    densityKgM3: z.number().gt(0).max(25_000).describe("For the weight."),
  }),
  jointLengthMm: z.number().min(50).max(20_000).describe("Finished length of a full joint of straight duct."),
  round: z.strictObject({
    seam: z.literal("longitudinal"),
    diameter: z.enum(["inside", "neutral", "outside"]),
    ends: z.literal("plain"),
    minimumJointLengthMm: z.number().min(1).max(20_000),
    maxBlankWidthMm: z.number().positive(),
  }).optional().describe("Opt in to straight, rolled round duct with a longitudinal seam and plain ends."),
  seam: z.strictObject({
    name: words(60),
    pocketMm: allowance.describe("Sheet added along the edge that holds the pocket half of the seam."),
    flangeMm: allowance.describe("Sheet added along the edge that goes into it."),
  }),
  connector: z.strictObject({
    name: words(60),
    allowanceMm: allowance.describe("Sheet added past each end of a piece for the joint connector."),
    cornerNotchMm: allowance.describe("Cut back from each corner of that sheet. 0 slits the corner."),
  }),
};

export const ductCutListSchema = z.strictObject(fields);
export type DuctCutListSpec = z.output<typeof ductCutListSchema>;

export const DUCT_CUT_LIST_TYPE = "mechanical.duct_cut_list";
const recordSchema = z.strictObject({ type: z.literal(DUCT_CUT_LIST_TYPE), name: words(40), ...fields });
export type DuctCutListEntry = z.output<typeof recordSchema>;

declare module "@permitzip/bim-kernel" {
  interface CatalogEntryTypes {
    [DUCT_CUT_LIST_TYPE]: DuctCutListEntry;
  }
}

const nameOf = (entry: object): string => {
  const name: unknown = Reflect.get(entry, "name");
  return typeof name === "string" ? name : "";
};

export const DUCT_CUT_LIST_CATALOG_ROW: CatalogEntryTypeRow = {
  type: DUCT_CUT_LIST_TYPE,
  idPrefix: "duct_cut_list",
  label: "Duct cut list",
  schema: recordSchema,
  nameOf,
  trade: () => "Mechanical",
};

export const issueWords = (error: z.ZodError): string => error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ");

/** A saved record, or the reason it can't be read. */
export function cutListOfRecord(entry: object): { readonly name: string; readonly spec: DuctCutListSpec } | string {
  const parsed = recordSchema.safeParse(entry);
  if (!parsed.success) return issueWords(parsed.error);
  const { type: _type, name, ...spec } = parsed.data;
  return { name, spec };
}
