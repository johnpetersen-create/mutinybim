// SPDX-License-Identifier: Apache-2.0
import { componentCatalogDigest, submittalLineReview, type Command, type ComponentCatalog, type ModelState, type SubmittalLineReview, type SubmittalLineReviewInput } from "@permitzip/bim-kernel";
import { DC_CDU_LIQUID, DC_CRAH_UNIT } from "./showcase-data-hall-parts";

export const SUBMITTAL_LINES_SHEET = "sheet-m156";
export const SUBMITTAL_LINES_NOTE = "note-m156-submittal-lines";

const source = { id: "showcase-crah-datasheet", revision: "01", digest: "sha384:" + "6".repeat(96) };
/** The CRAH design condition: cooling at a 35 °C return air temperature, indoors. */
export const SUBMITTAL_LINES_CONDITION = {
  mode: "cooling", ambient: { value: 35, unit: "degC" }, inletTemperature: null, pressure: null,
  installation: { environment: "interior", orientation: "vertical", mounting: "freestanding" },
} as const;

/**
 * A small synthetic rating catalog for the two CRAH variants SUB-26-01 could
 * be: the standard coil was tested at the design condition; the high-density
 * coil only between 24 and 32 °C return air. Generic names and illustrative
 * values, not a manufacturer's data.
 */
export const SUBMITTAL_LINES_CATALOG: ComponentCatalog = { format: "mutiny-component-catalog/v1", id: "showcase-crah-catalog", revision: "01", variants: [
  { id: "crah-150-cw", componentId: "showcase-crah", modelVariant: "standard coil", family: "air_treatment", ratings: [
    { id: "crah-150-cw-cooling", source: { ...source, sourceLine: "Table 1!3" }, metric: "cooling_output", basis: "test", conditions: SUBMITTAL_LINES_CONDITION,
      range: { unit: "kW", minimum: 152, typical: 156, maximum: 160 } },
  ] },
  { id: "crah-150-hd", componentId: "showcase-crah", modelVariant: "high-density coil", family: "air_treatment", ratings: [
    { id: "crah-150-hd-cooling", source: { ...source, sourceLine: "Table 2!3" }, metric: "cooling_output", basis: "test",
      conditions: { ...SUBMITTAL_LINES_CONDITION, ambient: { value: 30, unit: "degC" } }, range: { unit: "kW", minimum: 158, typical: 162, maximum: 166 },
      testedExtent: { ambient: { lower: { value: 24, unit: "degC" }, upper: { value: 32, unit: "degC" } } } },
  ] },
] };

const need = { metric: "cooling_output", atLeast: { value: 150, unit: "kW" } } as const;

/**
 * SUB-26-01's bill as the reviewer reads it (#2346): CRAH-1 as the standard
 * coil, CRAH-2 as the high-density coil, and two cooling distribution units
 * nobody offered this submittal for. The cover calls both CRAHs the standard
 * coil. The busway SUB-26-01 is also offered for has no bill line.
 */
export function submittalLinesInput(): SubmittalLineReviewInput {
  return {
    submittalId: "sub-campus-26-01",
    lines: [
      { id: "1", label: "CRAH-1", partIds: ["dc-crah-1"], typeId: DC_CRAH_UNIT.id, variantId: "crah-150-cw", quantity: 1, need },
      { id: "2", label: "CRAH-2", partIds: ["dc-crah-2"], typeId: DC_CRAH_UNIT.id, variantId: "crah-150-hd", quantity: 1, need },
      { id: "3", label: "Cooling distribution units", typeId: DC_CDU_LIQUID.id, variantId: "cdu-600-ll", quantity: 2 },
    ],
    cover: { summary: "Two 150 kW CRAH units with the standard coil, and two CDUs", lines: [{ lineId: "1", variantId: "crah-150-cw" }, { lineId: "2", variantId: "crah-150-cw" }] },
    catalog: { catalog: SUBMITTAL_LINES_CATALOG, digest: componentCatalogDigest(SUBMITTAL_LINES_CATALOG) },
    condition: SUBMITTAL_LINES_CONDITION,
  };
}

const SELECTION_WORDS = { matches_selection: "MATCHES SELECTION", not_in_selection: "NOT IN SELECTION" } as const;
const RATING_WORDS = { meets: "MEETS", does_not_meet: "DOES NOT MEET", outside_tested_range: "OUTSIDE TESTED RANGE", no_rating: "NO RATING", not_checked: "NOT CHECKED" } as const;

/** The note's text, one line per row, from the read a script gets (documents.submittalLineReview). */
export function submittalLineReviewLines(r: SubmittalLineReview): { readonly totals: string; readonly rows: readonly string[]; readonly open: readonly string[] } {
  const t = r.totals;
  const rows = r.lines.map((l) => {
    const head = `Line ${l.id}, ${l.label}${l.quantity !== null ? ` ×${l.quantity}` : ""}, variant ${l.variantId ?? "not stated"}`;
    const why = l.notes.filter((n) => !n.startsWith("Cover says"));
    return `${head}: ${SELECTION_WORDS[l.selection]}${why.length > 0 ? ` (${why.join("; ")})` : ""} · ${RATING_WORDS[l.rating.status]} (${l.rating.words})`;
  });
  const notInBill = r.selectionNotInBill.map((s) => s.label);
  const open = [
    ...(notInBill.length > 0 ? [`Selected, no bill line: ${notInBill.join(", ")}`] : []),
    ...r.coverDisagrees.map((d) => `Cover and bill disagree on line ${d.lineId} ${d.field === "variantId" ? "variant" : d.field}: cover ${d.cover}, bill ${d.bill}`),
  ];
  return {
    totals: `${t.lines} lines · ${t.matchesSelection} match the selection · ${t.notInSelection} not in the selection · ${t.selectionNotInBill} selected, not billed · ${t.meets} meet · ${t.outsideTestedRange} outside tested range · ${t.coverDisagrees} cover disagreement${t.coverDisagrees === 1 ? "" : "s"}`,
    rows,
    open,
  };
}

/** M-156: SUB-26-01's bill lines against the selection and the catalog ratings, as a note. Run after the data hall records. */
export function showcaseSubmittalLinesSheet(model: ModelState): readonly Command[] {
  const review = submittalLineReview(model.elements, submittalLinesInput());
  const t = review.totals;
  if (t.matchesSelection !== 2 || t.notInSelection !== 1 || t.meets !== 1 || t.outsideTestedRange !== 1 || t.coverDisagrees !== 1 || t.selectionNotInBill === 0) {
    throw new Error(`showcase: M-156 expects two matching lines (one meets, one outside its tested range), one line not selected, a cover disagreement and selected busway with no line; read ${JSON.stringify(t)}`);
  }
  const lines = submittalLineReviewLines(review);
  return [
    { type: "create_sheet", sheetId: SUBMITTAL_LINES_SHEET, number: "M-156", name: "BLDG B SUBMITTAL LINES", discipline: "mechanical", group: "Mechanical", sortOrder: 456 },
    {
      type: "create_text_note",
      itemId: SUBMITTAL_LINES_NOTE,
      ownerId: SUBMITTAL_LINES_SHEET,
      at: { x: 41, y: 58 },
      width: 640,
      paragraphs: [
        { runs: [{ text: "SUB-26-01 — BILL LINES AGAINST THE SELECTION AND THE CATALOG RATINGS", bold: true }] },
        { runs: [{ text: "The selection is what SUB-26-01 is offered for. Each line's catalog variant is as the reviewer reads it off the bill, never guessed. Design need: at least 150 kW cooling at 35 °C return air. Meets means the catalog's lowest tested value at that exact condition clears the need. Nothing here approves the submittal or picks equipment." }] },
        { runs: [{ text: lines.totals, bold: true }] },
        ...lines.rows.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "FOR THE REVIEWER", bold: true }] },
        ...lines.open.map((text) => ({ runs: [{ text }] })),
        { runs: [{ text: "Catalog, variants and ratings are illustrative. Run the example supplier-submittal, or call documents.submittalLineReview(ctx, { submittalId, lines, cover, catalog, condition })." }] },
      ],
    },
  ] as readonly Command[];
}
