// SPDX-License-Identifier: Apache-2.0
import { canonicalBytes, payloadDigest } from "@permitzip/bim-kernel/audience";
import { assessExternalPlot, externalPlotExpectationSchema,
  type ExternalPlotEvidence, type PlotPointMm } from "@permitzip/bim-kernel/external-plot";
import { pdfPointsToMm, receivedMediaBox } from "@permitzip/bim-sheets/external-plot-page";
import { loadPdfjs, type PdfTextItemLike } from "../support/cut-sheet/pdfjs";

export const MAX_EXTERNAL_PLOT_BYTES = 25 * 1024 * 1024;
const MAX_PAGE_TEXT_ITEMS = 30_000;

/** Text whose position on the page (the last two numbers of its transform) can be read. */
type PlacedText = PdfTextItemLike & { readonly transform: { readonly 4: number; readonly 5: number } };

function isPlacedText(item: unknown): item is PlacedText {
  if (typeof item !== "object" || item === null) return false;
  const transform: unknown = Reflect.get(item, "transform");
  return typeof Reflect.get(item, "str") === "string" && Array.isArray(transform) && Number.isFinite(transform[4]) && Number.isFinite(transform[5]);
}

const norm = (text: string): string => text.normalize("NFKC").replace(/\s+/gu, " ").trim();

function hasText(match: string, lines: readonly string[]): boolean {
  const clean = norm(match);
  // Whole phrases only: e.g. A-101 doesn't match A-1010; a revision can be stated as "REV R2".
  return lines.some((line) => ` ${line} `.includes(` ${clean} `));
}

type TextAt = PlotPointMm & { readonly text: string };

function wordsInBlock(items: readonly TextAt[]): string[] {
  const ordered = [...items].sort((a, b) => a.yMm - b.yMm || a.xMm - b.xMm);
  const rows: TextAt[][] = [];
  for (const text of ordered) {
    const row = rows.at(-1), first = row?.[0];
    if (row && first && Math.abs(first.yMm - text.yMm) <= 1) row.push(text);
    else rows.push([text]);
  }
  return [...items.map((item) => item.text), ...rows.map((row) => row.sort((a, b) => a.xMm - b.xMm).map((text) => text.text).join(" "))];
}

/**
 * Parses the original, selected author PDF only. Does not render a native model or change an issued set.
 * PDF text anchors attest a measured interval only; they don't establish scale for other regions or visibility of raster text.
 */
export async function inspectReceivedPlot(original: Uint8Array, input: unknown) {
  const expected = externalPlotExpectationSchema.parse(input);
  if (!original.length || original.length > MAX_EXTERNAL_PLOT_BYTES) throw new Error("Select an author PDF smaller than 25 MB.");
  if (norm(new TextDecoder().decode(original.subarray(0, 5))) !== "%PDF-") throw new Error("Choose the original author PDF, not an image or another document.");
  const source = { sha256: payloadDigest(original).slice(7), bytes: original.byteLength };
  const { getDocument } = await loadPdfjs();
  const task = getDocument({ data: new Uint8Array(original), useSystemFonts: true, isEvalSupported: false });
  try {
    const doc = await task.promise;
    if (expected.page > doc.numPages) throw new Error("The selected author PDF does not have that page.");
    const page = await doc.getPage(expected.page);
    const viewport = page.getViewport({ scale: 1 });
    const mediaPaper = await receivedMediaBox(original, expected.page, page.userUnit, page.rotate);
    const visiblePaper = { widthMm: pdfPointsToMm(viewport.width), heightMm: pdfPointsToMm(viewport.height) };
    const content = await page.getTextContent();
    if (content.items.length > MAX_PAGE_TEXT_ITEMS) throw new Error("This PDF page has too much selectable text for one plot receipt.");
    const text = content.items.filter(isPlacedText).flatMap((t): TextAt[] => {
      const content = norm(t.str);
      if (!content) return [];
      const [x, y] = viewport.convertToViewportPoint(t.transform[4], t.transform[5]);
      const xMm = pdfPointsToMm(x), yMm = pdfPointsToMm(y);
      return xMm >= 0 && xMm <= visiblePaper.widthMm && yMm >= 0 && yMm <= visiblePaper.heightMm ? [{ xMm, yMm, text: content }] : [];
    });
    const box = expected.titleBlock.region;
    const block = wordsInBlock(text.filter(({ xMm, yMm }) => xMm >= box.left * visiblePaper.widthMm && xMm <= box.right * visiblePaper.widthMm &&
      yMm >= box.top * visiblePaper.heightMm && yMm <= box.bottom * visiblePaper.heightMm));
    // A label found twice doesn't say which end of the interval it marks.
    const onlyAnchor = (label: string): TextAt | undefined => {
      const [found, ...others] = text.filter((t) => t.text === norm(label));
      return others.length ? undefined : found;
    };
    const a = onlyAnchor(expected.scale.firstLabel), b = onlyAnchor(expected.scale.secondLabel);
    const evidence: ExternalPlotEvidence = {
      page: expected.page, visiblePaper, mediaPaper,
      titleBlock: { number: hasText(expected.titleBlock.numberText, block), title: hasText(expected.titleBlock.titleText, block),
        revision: hasText(expected.titleBlock.revisionText, block) },
      scaleAnchors: a && b ? [{ xMm: a.xMm, yMm: a.yMm }, { xMm: b.xMm, yMm: b.yMm }] : null,
    };
    const receipt = {
      schema: "external-plot-receipt/v1" as const, renderOrigin: "external_author_pdf" as const, number: expected.sheetNumber,
      source, sourcePages: doc.numPages, expectation: expected, evidence, assessment: assessExternalPlot(expected, evidence),
    };
    return { ...receipt, digest: payloadDigest(canonicalBytes(receipt)) };
  } finally {
    await task.destroy?.().catch(() => undefined);
  }
}
