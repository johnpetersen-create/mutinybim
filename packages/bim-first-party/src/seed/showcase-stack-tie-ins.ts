// SPDX-License-Identifier: Apache-2.0
import { nominalDnText, pipeDims, type Command, type ModelState } from "@permitzip/bim-kernel";

const FT = 304.8;
const STACK = 4, BRANCH = 2;
const label = (size: number) => `NPS ${size} (${nominalDnText(size * 25.4)})`;
const X0 = 940_000;
const Y0 = 700_000;
const pt = (xMm: number, yFt = 0) => ({ x: X0 + xMm, y: Y0 + yFt * FT });
const SHEET = "sheet-p159";
const GROUP = "group-p159-stack-tie-ins";
export const STACK_TIE_INS_SYSTEM = "sys-p159-sanitary";

/** P-159 (#405): one stack below Level 2, and three branches measured from its centreline, its face and a pipe drawn to its centre. */
export function showcaseStackTieInRuns(): readonly Command[] {
  const run = (nominalIn: number) => ({ type: "route_run" as const, levelId: "L1", domain: "pipe" as const, system: { id: STACK_TIE_INS_SYSTEM, kind: "sanitary" as const, name: "Sanitary (P-159 demo)" }, size: { shape: "pipe" as const, nominalMm: nominalIn * 25.4, material: "pvc" as const } });
  const stack = run(STACK);
  const face = pipeDims(stack.size).odMm / 2;
  const from = { kind: "run_branch" as const, segmentId: "p159-stack-s1" };
  return [
    { ...stack, idPrefix: "p159-stack", elevationMm: 12 * FT, points: [pt(0), { ...pt(0), elevationMm: 1 * FT }] },
    { ...run(BRANCH), idPrefix: "p159-centre", elevationMm: 3 * FT, from, points: [pt(0), pt(10 * FT)] },
    { ...run(BRANCH), idPrefix: "p159-face", elevationMm: 6 * FT, from, points: [pt(face), pt(10 * FT)] },
    { ...run(BRANCH), idPrefix: "p159-drawn", elevationMm: 9 * FT, points: [pt(10 * FT), pt(0)] },
    { type: "connect_into", idPrefix: "p159-join", into: "p159-stack-s1", from: [{ elementId: "p159-drawn-s1", port: "end" }] },
  ];
}

export function showcaseStackTieInSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === STACK_TIE_INS_SYSTEM).map((e) => e.id);
  return [
    { type: "create_group", groupId: GROUP, name: "P-159 Stack Tie-ins", description: "Synthetic stack; shown only on P-159.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    {
      type: "create_view", viewId: "view-p159-section", name: "Three branches into one stack", viewType: "section",
      crop: { min: { x: 0, y: 0 }, max: { x: 14 * FT, y: 13 * FT } },
      props: { discipline: "plumbing", scale: 12, groupDisplay: { [GROUP]: "show" }, section: { start: pt(-2 * FT, -3), end: pt(12 * FT, -3), depthMm: 6 * FT, direction: 1 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "P-159", name: "BRANCHES INTO A STACK", discipline: "plumbing", group: "Plumbing", sortOrder: 659 },
    { type: "place_viewport", viewportId: "vp-p159-section", sheetId: SHEET, viewId: "view-p159-section", center: { x: 386, y: 320 }, scale: 12 },
    {
      type: "create_text_note", itemId: "note-p159-stack-tie-ins", ownerId: SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: TIE A BRANCH INTO A VERTICAL STACK (SECTION BELOW)", bold: true }] },
        { runs: [{ text: `One ${label(STACK)} sanitary stack and three ${label(BRANCH)} branches. From the bottom: drawn from the stack's centreline; drawn from its face; and a pipe that already ran up to the centreline, joined with Connect into.` }] },
        { runs: [{ text: "All three get the same fitting. The top one had its own end cut back to make room for it; the stack didn't move." }] },
        { runs: [{ text: "A branch too close to another fitting is refused, with both heights and the spacing it needs. Synthetic pipe, not a design." }] },
      ],
    },
  ];
}
