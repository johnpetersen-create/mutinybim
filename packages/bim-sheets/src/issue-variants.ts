// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, isReadonlyArray, payloadDigest, readModelSnapshot, projectIssueVariant, type ModelState, type IssueVariantSelection } from "@permitzip/bim-kernel";
import { PDFDocument } from "pdf-lib";
import { nodeNoteFonts, type NoteFontSource } from "./pdf";
import { mergeSheetPdfs, type SetPage } from "./set-pdf";
import { renderDrawingSet } from "./set-issue";

export interface IssueVariantReceipt {
  readonly schema: "prepared-issue-variant/v1";
  readonly status: "prepared_not_issued";
  readonly id: string;
  readonly name: string;
  readonly snapshot: { readonly digest: string; readonly revision: number };
  readonly options: { readonly monochrome: boolean };
  readonly pages: readonly { readonly number: string; readonly title: string; readonly page: number; readonly appearanceDigest: string }[];
  readonly pdf: { readonly file: "review.pdf"; readonly bytes: number; readonly digest: string };
}

export interface PreparedIssueVariant {
  readonly receipt: IssueVariantReceipt;
  readonly receiptBytes: Uint8Array;
  readonly receiptDigest: string;
  readonly pdf: Uint8Array;
}

const RENDERER = "MutinyBIM variant preview";

/** The planned sheet a page was made from. A page without one must never reach a receipt. */
function plannedSheet<Sheet>(sheets: readonly Sheet[], page: number): Sheet {
  const sheet = sheets[page];
  if (!sheet) throw new Error(`Page ${page + 1} is missing from the variant's plan. Review both variants again.`);
  return sheet;
}

/**
 * Prepare both restricted previews from one immutable snapshot. No issue, signature,
 * download location, source model, or sibling variant is added to a public receipt.
 */
export async function prepareIssueVariants(
  source: ModelState,
  expectedSnapshot: string,
  variants: readonly IssueVariantSelection[],
  noteFonts: NoteFontSource = nodeNoteFonts(),
): Promise<readonly PreparedIssueVariant[]> {
  const snapshot = canonicalBytes(source);
  if (payloadDigest(snapshot) !== expectedSnapshot) throw new Error("The saved model no longer matches the retained snapshot. Review both variants again.");
  if (!isReadonlyArray(variants) || variants.length !== 2 ||
      variants.some((v) => !v || typeof v.id !== "string" || typeof v.name !== "string") ||
      new Set(variants.map((v) => v.id)).size !== 2 ||
      new Set(variants.map((v) => v.name.trim().toLowerCase())).size !== 2) {
    throw new Error("Prepare two variants with distinct public ids and names.");
  }
  const frozen = readModelSnapshot(new TextDecoder().decode(snapshot), "issue variant snapshot");
  const plans = variants.map((variant) => projectIssueVariant(frozen, variant));
  const result: PreparedIssueVariant[] = [];
  for (const { plan, projectLabel, pages } of plans) {
    const rendered: SetPage[] = [];
    for (const [i, { model, sheetId }] of pages.entries()) {
      const expected = plannedSheet(plan.sheets, i);
      const drawn = await renderDrawingSet(model, { sheets: [sheetId], projectName: projectLabel,
        title: plan.name, renderer: RENDERER, snapshotSha256: expectedSnapshot.slice(7), noteFonts, monochrome: plan.monochrome });
      const [sheetPdf] = drawn.sheetPdfs;
      if (!sheetPdf || drawn.references.length !== 0 || drawn.sheets.length !== 1 || drawn.sheets[0]?.number !== expected.number ||
          drawn.sheetPdfs.length !== 1 || drawn.printNotes.length !== 0) throw new Error(`The prepared page ${expected.number} differs from its clean preflight. Review its paper layout and dependencies.`);
      rendered.push({ number: expected.number, title: expected.title, bytes: sheetPdf.bytes });
    }
    const merged = await mergeSheetPdfs(rendered, { title: plan.name, renderer: RENDERER,
      modelRevision: frozen.revision, snapshotSha256: expectedSnapshot.slice(7) });
    const parsed = await PDFDocument.load(merged.bytes, { updateMetadata: false });
    if (parsed.getPageCount() !== pages.length || merged.pages.length !== pages.length) throw new Error("The prepared PDF does not contain the exact planned pages.");
    const receipt: IssueVariantReceipt = { schema: "prepared-issue-variant/v1", status: "prepared_not_issued", id: plan.id, name: plan.name,
      snapshot: { digest: expectedSnapshot, revision: frozen.revision }, options: { monochrome: plan.monochrome },
      pages: merged.pages.map((page, i) => ({ number: page.number, title: page.title, page: page.page, appearanceDigest: plannedSheet(plan.sheets, i).appearanceDigest })),
      pdf: { file: "review.pdf", bytes: merged.bytes.byteLength, digest: payloadDigest(merged.bytes) } };
    const receiptBytes = canonicalBytes(receipt);
    result.push({ receipt, receiptBytes, receiptDigest: payloadDigest(receiptBytes), pdf: merged.bytes });
  }
  return result;
}
