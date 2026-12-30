// SPDX-License-Identifier: Apache-2.0
import { basisInputsOf, summarizeBasis, type BasisInput } from "@permitzip/bim-kernel/basis";
import { storedField, type Command, type ModelState } from "@permitzip/bim-kernel";

/**
 * G-112 (#2315): where each value a result uses came from. Wall w-l1-s-west has a measured thickness and a height
 * scaled off an old section; stair-main is a placeholder until it is surveyed. The table lists each input of two
 * results (the wall's clear height above its base, the stair's modelled width) with its basis, read by the same
 * kernel read behind `building.valueBasisResult`. Nothing on the sheet is typed in: rows and the summary come
 * from the model at seed time.
 */
export const VALUE_BASIS_SHEET = "sheet-g112-value-basis";
export const VALUE_BASIS_WALL = "w-l1-s-west";
export const VALUE_BASIS_STAIR = "stair-main";
const TABLE = "view-g112-value-basis";

/** The bases the sheet shows, written as a script writes them (`building.setValueBasis`). */
export function showcaseValueBasisCommands(): Command[] {
  return [
    { type: "set_element_basis", elementId: VALUE_BASIS_WALL, key: "thickness", basis: { maturity: "measured", source: { kind: "survey", ref: "Site visit, 4 Nov 2026" }, confidence: "high" } },
    { type: "set_element_basis", elementId: VALUE_BASIS_WALL, key: "height", basis: { maturity: "rule_of_thumb", source: { kind: "old_drawings", ref: "1962 section A, scaled" }, confidence: "low" } },
    { type: "set_element_basis", elementId: VALUE_BASIS_STAIR, basis: { maturity: "assumed", source: { kind: "person", ref: "Placeholder until the stair is surveyed" } } },
    { type: "set_element_basis", elementId: VALUE_BASIS_STAIR, key: "widthMm", basis: { maturity: "measured", source: { kind: "survey", ref: "Opening measured, 4 Nov 2026" } } },
  ];
}

const FROM_WORDS: Readonly<Record<BasisInput["from"], string>> = { value: "this value", record: "the whole record", none: "—" };

function row(input: BasisInput, model: ModelState) {
  const el = model.elements[input.elementId];
  const value = el && input.key !== undefined ? storedField(el, input.key) : undefined;
  return {
    input: `${input.kind.split(".").pop()} ${input.elementId}${input.key !== undefined ? ` · ${input.key}` : ""}`,
    value: typeof value === "number" ? `${value} mm` : "(the record)",
    basis: input.words,
    source: input.basis?.source ? `${input.basis.source.kind}${input.basis.source.ref ? `: ${input.basis.source.ref}` : ""}` : "—",
    from: FROM_WORDS[input.from],
  };
}

/** Sheet G-112: each input of the two results, its basis, and what each result depends on. */
export function showcaseValueBasisSheet(model: ModelState): Command[] {
  const wall = model.elements[VALUE_BASIS_WALL];
  const stair = model.elements[VALUE_BASIS_STAIR];
  if (!wall || !stair) throw new Error("G-112 needs wall w-l1-s-west and stair-main");
  const wallInputs = [...basisInputsOf(wall, "height"), ...basisInputsOf(wall, "thickness")];
  const stairInputs = basisInputsOf(stair, "widthMm");
  const rows = [...wallInputs, ...stairInputs].map((input) => row(input, model));
  const columns = [
    { key: "input", label: "INPUT" },
    { key: "value", label: "VALUE" },
    { key: "basis", label: "BASIS" },
    { key: "source", label: "SOURCE" },
    { key: "from", label: "READ FROM" },
  ];
  const wallSummary = summarizeBasis(wallInputs).summary;
  const stairSummary = summarizeBasis(stairInputs).summary;
  return [
    {
      type: "create_view", viewId: TABLE, name: "Where each value came from", viewType: "schedule",
      props: {
        discipline: "general",
        scheduleV2: {
          name: "Where each value came from",
          source: { kind: "static", columns: columns.map((c) => ({ ...c })), rows },
          columns: columns.map((c) => ({ id: c.key, kind: "field" as const, path: c.key, heading: c.label })),
          filters: [], sort: [], groups: [], grandTotals: false, itemize: true,
          presentation: { kind: "list" },
          display: { textSizeMm: 2.2, emptyText: "—" },
          footerNotes: [`Wall height and thickness: ${wallSummary}`, `Stair width: ${stairSummary}`],
        },
      },
    },
    { type: "create_sheet", sheetId: VALUE_BASIS_SHEET, number: "G-112", name: "VALUE SOURCES", discipline: "general", group: "General", sortOrder: 112, titleBlock: "ansi_b_mutinybim" },
    {
      type: "create_text_note", itemId: "note-g112-value-basis", ownerId: VALUE_BASIS_SHEET, at: { x: 19, y: 21 }, width: 320, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "WHERE EACH VALUE A RESULT USES CAME FROM, AND WHAT IT DEPENDS ON.", bold: true }] },
        { runs: [{ text: `A script records a basis with building.setValueBasis(ctx, { elementId: "${VALUE_BASIS_WALL}", key: "height", basis }) and reads it back with building.valueBasisResult. See the value-basis example.` }] },
        { runs: [{ text: "The stair's width was measured, but the stair itself is a placeholder, so a result using its width still says it depends on a placeholder." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-g112-value-basis", sheetId: VALUE_BASIS_SHEET, viewId: TABLE, center: { x: 160, y: 130 }, title: "none" },
  ];
}
