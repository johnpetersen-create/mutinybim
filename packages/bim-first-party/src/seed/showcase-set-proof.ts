// SPDX-License-Identifier: Apache-2.0
import { setProof, sheetIndexCheck, type Command, type ModelState, type SheetIndexEntry } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";

/**
 * G-036: set-mode Print Proof and the drawing index check (#2149). A plan on the sheet has three callouts: one to an
 * enlarged plan placed beside it, one to a stair plan on no sheet, and one to a view that was then removed. The
 * table's first rows are `setProof` read over this sheet at seed time: the two callouts that print an unresolved head.
 * The rest is `sheetIndexCheck` reading an issued index of G-035 and G-036 against those sheets. The `set-proof`
 * example draws and reads the same thing with `documents.proofSet` and `documents.indexCheck`.
 */
export const SET_PROOF = {
  sheetId: "sheet-g036-set-proof", number: "G-036", planId: "view-g036-set-proof-plan", enlargedId: "view-g036-enlarged", stairId: "view-g036-stair", removedId: "view-g036-old-detail", tableId: "note-g036-proof",
} as const;
const { sheetId, number, planId, enlargedId, stairId, removedId, tableId } = SET_PROOF;

/** The index as issued, before G-036 was renamed and numbered in the set's format. */
export const SET_PROOF_ISSUED_INDEX: readonly SheetIndexEntry[] = [
  { number: "G-035", title: "TAG AUDIT ACROSS THE SET" },
  { number: "G36", title: "SET PROOF", revision: "1" },
  { number: "G-037", title: "DRAWING INDEX CHECK" },
];

/** Applies commands to a model and returns the result, as the seed's own runner does. */
type SeedRunner = (model: ModelState, commands: readonly Command[]) => ModelState;

// An empty stretch of Level 1, clear of the building and of G-035's study.
const origin = { x: 60_000, y: 1_030_000 };
const at = (x: number, y: number) => ({ x: origin.x + x, y: origin.y + y });

function study(): readonly Command[] {
  const plan = (viewId: string, name: string, scale: number, from: { x: number; y: number }, to: { x: number; y: number }): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: at(from.x, from.y), max: at(to.x, to.y) }, props: { level: "Level 1", scale, discipline: "architecture" },
  });
  // The outer heads sit below their boxes, so the long labels beside the heads print clear of each other.
  const callout = (itemId: string, viewId: string, x: number, headY = 2000): Command => ({
    type: "add_drawing_item", itemId, ownerId: planId, shape: "callout", points: [at(x, -1000), at(x + 2400, 1000), at(x, headY)], callout: { viewId },
  });
  return [
    plan(planId, "Set proof plan", 96, { x: -600, y: -3200 }, { x: 12_600, y: 3000 }),
    plan(enlargedId, "Set proof enlarged toilets", 48, { x: 0, y: -1000 }, { x: 2400, y: 1000 }),
    plan(stairId, "Set proof stair plan", 48, { x: 4400, y: -1000 }, { x: 6800, y: 1000 }),
    plan(removedId, "Set proof old detail", 48, { x: 8800, y: -1000 }, { x: 11_200, y: 1000 }),
    callout("co-g036-enlarged", enlargedId, 0, -2200),
    callout("co-g036-stair", stairId, 4400),
    callout("co-g036-removed", removedId, 8800, -2200),
    // The view goes; its callout stays and prints "VIEW REMOVED".
    { type: "delete_view", viewId: removedId },
    { type: "create_sheet", sheetId, number, name: "SET PROOF & INDEX", discipline: "general", group: "Coordination", sortOrder: 821, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g036-plan", sheetId, viewId: planId, center: { x: 102, y: 62 }, scale: 96 },
    { type: "place_viewport", viewportId: "vp-g036-enlarged", sheetId, viewId: enlargedId, center: { x: 102, y: 170 }, scale: 48, northArrowOffsetMm: { x: -28, y: 10 } },
  ];
}

const names = (list: readonly string[]): string => (list.length > 0 ? list.join("; ") : "none");

export function showcaseSetProof(model: ModelState, run: SeedRunner): readonly Command[] {
  const built = study();
  const placed = run(model, built);
  const proof = setProof(placed, { sheetIds: [sheetId], projectName: "Showcase" });
  const callouts = proof.findings.filter((f) => f.kind === "callout_unresolved");
  const index = sheetIndexCheck(placed, { entries: SET_PROOF_ISSUED_INDEX, sheetIds: ["sheet-g035-tag-audit", sheetId] });
  const c = index.counts;
  if (callouts.length !== 2 || c.number_format !== 1 || c.title_differs !== 1 || c.revision_differs !== 1 || c.not_in_set !== 1 || c.not_in_index !== 0) {
    throw new Error(`Showcase ${number}: the set proof read ${callouts.length} unresolved callouts and the index check ${JSON.stringify(c)}.`);
  }
  const of = (kind: string) => index.findings.filter((f) => f.kind === kind);
  const prints = (id: string) => (callouts.some((f) => f.ids[0] === id) ? 1 : 0);
  return [
    ...built,
    {
      type: "create_text_note", itemId: "note-g036-set-proof", ownerId: sheetId, at: { x: 195, y: 30 }, width: 135, textSize: 3,
      paragraphs: [
        { runs: [{ text: "DOES EVERY CALLOUT LEAD SOMEWHERE, AND DOES THE INDEX MATCH THE SHEETS?", bold: true }] },
        { runs: [{ text: "The plan has three callouts. The first points at the enlarged plan below. The second points at a stair plan on no sheet. The third pointed at a view that was removed." }] },
        { runs: [{ text: "Set-mode Print Proof runs the sheet proof on every sheet and reports each callout whose head prints NOT ON A SHEET or VIEW REMOVED. The index check reads the index issued last time against the sheets and what their title blocks print. Both report and fix nothing." }] },
        { runs: [{ text: "Run the set-proof example, or documents.proofSet(ctx) and documents.indexCheck(ctx, { entries }) on your own set." }] },
      ],
    },
    showcaseTable(sheetId, tableId, 2.6, 195, 150, 135, "SET PROOF AND INDEX CHECK OF THIS SHEET", [
      "Check | Count | Where",
      `Callout prints NOT ON A SHEET | ${prints("co-g036-stair")} | SET PROOF STAIR PLAN`,
      `Callout prints VIEW REMOVED | ${prints("co-g036-removed")} | co-g036-removed`,
      `Index number in another format | ${c.number_format} | ${names(of("number_format").map((f) => `${f.index} for ${f.printed}`))}`,
      `Index title differs | ${c.title_differs} | ${names(of("title_differs").map((f) => `${f.indexNumber}: ${f.index} / ${f.printed}`))}`,
      `Index revision differs | ${c.revision_differs} | ${names(of("revision_differs").map((f) => `${f.indexNumber}: ${f.index} / ${f.printed || "none"}`))}`,
      `Index sheet not in the set | ${c.not_in_set} | ${names(of("not_in_set").map((f) => f.indexNumber ?? ""))}`,
      `Sheet not in the index | ${c.not_in_index} | ${names(of("not_in_index").map((f) => f.sheetNumber ?? ""))}`,
    ]),
  ];
}
