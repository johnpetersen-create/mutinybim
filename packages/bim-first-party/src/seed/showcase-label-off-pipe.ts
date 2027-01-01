// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

// P-165 (#415): four synthetic water pipes, away from the campus, printed twice: as a plan prints their codes, and with the codes moved off them.
const FT = 304.8;
const X0 = 1_400_000;
const Y0 = 1_640_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
const GROUP = "group-p165-labels";
export const LABEL_SHEET = "sheet-p165";
export const LABEL_PLAN = "view-p165-moved";
export const LABEL_USUAL_PLAN = "view-p165-usual";
const COLD = { id: "sys-p165-cold", kind: "domestic_cold_water", name: "Cold water (P-165)" } as const;
const HOT = { id: "sys-p165-hot", kind: "domestic_hot_water", name: "Hot water (P-165)" } as const;
const RETURN = { id: "sys-p165-return", kind: "domestic_hot_water_return", name: "Hot water return (P-165)" } as const;
/** Left out of the plumbing schedules, riser and legend: they are a drafting example. */
export const LABEL_SYSTEMS: readonly string[] = [COLD.id, HOT.id, RETURN.id];
const pipe = { type: "route_run", domain: "pipe", levelId: "L1", elevationMm: 9 * FT, size: { shape: "pipe", nominalMm: 25.4, material: "copper" } } as const;

export function showcaseLabelOffPipe(): readonly Command[] {
  const runs: readonly Command[] = [
    { ...pipe, idPrefix: "p165-cw", system: COLD, points: [at(0, 0), at(12, 0)] },
    { ...pipe, idPrefix: "p165-hw", system: HOT, points: [at(0, 0.35), at(12, 0.35)] },
    // 2 ft long: too short to print a code in its line.
    { ...pipe, idPrefix: "p165-hwr", system: RETURN, points: [at(3, 3), at(5, 3)] },
    { ...pipe, idPrefix: "p165-turned", system: COLD, points: [at(8, 2), at(13, 7)] },
  ];
  const view = (viewId: string, name: string): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop: { min: at(-2, -3), max: at(16, 9) },
    props: { level: "Level 1", discipline: "plumbing", scale: 32, showLineCodes: true, detailLevel: "coarse", hiddenCategories: ["run_labels"], groupDisplay: { [GROUP]: "show" } },
  });
  return [
    ...runs,
    { type: "create_group", groupId: GROUP, name: "P-165 Pipe codes off their pipes", description: "Separate synthetic pipes; shown only on P-165.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: ["p165-cw-s1", "p165-hw-s1", "p165-hwr-s1", "p165-turned-s1"], groupId: GROUP },
    view(LABEL_USUAL_PLAN, "Codes as a plan prints them"),
    view(LABEL_PLAN, "Codes moved off their pipes"),
    { type: "set_view_properties", viewId: LABEL_PLAN, props: { runLabelMoves: {
      "p165-cw-s1": { aside: { all: -5 } },
      "p165-hw-s1": { aside: { all: 5 }, code: { all: 6 } },
      "p165-hwr-s1": { aside: { all: 5 } },
      "p165-turned-s1": { aside: { all: 6 } },
    } } },
    { type: "create_sheet", sheetId: LABEL_SHEET, number: "P-165", name: "PIPE CODES OFF THEIR PIPES", discipline: "plumbing", group: "Plumbing", sortOrder: 665 },
    { type: "place_viewport", viewportId: "vp-p165-usual", sheetId: LABEL_SHEET, viewId: LABEL_USUAL_PLAN, center: { x: 210, y: 330 }, scale: 32 },
    { type: "place_viewport", viewportId: "vp-p165-moved", sheetId: LABEL_SHEET, viewId: LABEL_PLAN, center: { x: 570, y: 330 }, scale: 32 },
    { type: "create_text_note", itemId: "note-p165-labels", ownerId: LABEL_SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "THE SAME FOUR PIPES ON TWO PLANS", bold: true }] },
        { runs: [{ text: "At left a plan prints each code in its pipe's line. The short pipe has no room for one. At right the codes were moved off the pipes, on that plan only: the lines are whole, and the short pipe has a code beside it." }] },
        { runs: [{ text: "A code needs a visible pipe in the plan. Print Proof flags a moved code outside the crop. No pipe moved." }] },
        { runs: [{ text: "Run the pipe-label-off-line script to try it. These are synthetic pieces, not a complete water system." }] },
      ] },
  ];
}
