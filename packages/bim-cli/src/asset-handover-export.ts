// SPDX-License-Identifier: Apache-2.0
import { assetHandoverWorkbook, assetRegister, assetRegisterOptionsProblem, type AssetHandoverWorkbook, type AssetRegisterOptions, type ModelState, type PartCategory } from "@permitzip/bim-kernel";
import { PlainError } from "./options";
import { staticWorkbook } from "./workbook";

export class AssetHandoverExportError extends PlainError {}

/** A comma list from the command line: words, trimmed, none empty. */
function list(name: string, raw: string | undefined): readonly string[] | undefined {
  if (raw === undefined) return undefined;
  const words = raw.split(",").map((w) => w.trim());
  if (words.some((w) => w === "")) throw new AssetHandoverExportError(`--${name} takes words separated by commas, with none empty.`);
  return words;
}

/** The register filter from `--categories`, `--families` and `--spaces`. */
export function assetHandoverOptions(named: ReadonlyMap<string, string>): AssetRegisterOptions {
  const categories = list("categories", named.get("categories"));
  const families = list("families", named.get("families"));
  const spaces = list("spaces", named.get("spaces"));
  const options: AssetRegisterOptions = {
    ...(categories ? { categories: categories as readonly PartCategory[] } : {}),
    ...(families ? { families } : {}),
    ...(spaces ? { spaces } : {}),
  };
  const problem = assetRegisterOptionsProblem(options);
  if (problem) throw new AssetHandoverExportError(`${problem}.`);
  return options;
}

/**
 * The asset register of one saved model as an .xlsx handover workbook (#2263):
 * the sheets `schedule.assetHandover` reads, one worksheet each, written by the
 * same workbook writer as the quantity package. Text cells stay text, formula-like
 * text included; numbers stay numbers.
 */
export function assetHandoverXlsx(model: ModelState, options: AssetRegisterOptions): { readonly bytes: Uint8Array; readonly workbook: AssetHandoverWorkbook } {
  const workbook = assetHandoverWorkbook(assetRegister(model.elements, options));
  const bytes = staticWorkbook(workbook.sheets.map((s) => ({ name: s.name, cells: [s.columns, ...s.rows] })));
  return { bytes, workbook };
}
