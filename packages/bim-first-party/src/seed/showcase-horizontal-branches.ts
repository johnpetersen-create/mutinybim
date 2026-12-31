// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";

const FT = 304.8;
const X0 = 900_000;
const Y0 = 700_000;
const pt = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
const SHEET = "sheet-p158";
const GROUP = "group-p158-horizontal-branches";
const MAIN_FT = 10;
/** Each branch: where it meets the main, how far off its end stops, and its height off the main's. */
const BRANCHES = [
  { x: 4, gap: 0.5, offset: 0 },
  { x: 12, gap: 4, offset: -4 / 12 },
  { x: 20, gap: 4, offset: -2 },
  { x: 28, gap: 4, offset: 2 },
] as const;

/** P-158 (#404): four horizontal branches joined to one chilled water main, from its height, below it and above it. */
export function showcaseHorizontalBranchRuns(): readonly Command[] {
  const run = { type: "route_run" as const, levelId: "L1", domain: "pipe" as const, system: { id: "sys-p158-chw", kind: "chilled_water_supply" as const, name: "Chilled water (P-158 demo)" }, size: { shape: "pipe" as const, nominalMm: 50.8, material: "steel" as const } };
  return [
    { ...run, idPrefix: "p158-main", elevationMm: MAIN_FT * FT, points: [pt(0, 0), pt(32, 0)] },
    ...BRANCHES.map((b, i): Command => ({ ...run, idPrefix: `p158-branch-${i + 1}`, elevationMm: (MAIN_FT + b.offset) * FT, points: [pt(b.x, 10), pt(b.x, b.gap)] })),
    { type: "connect_into", idPrefix: "p158-join", into: "p158-main-s1", from: BRANCHES.map((_, i) => ({ elementId: `p158-branch-${i + 1}-s1`, port: "end" as const })) },
  ];
}

export function showcaseHorizontalBranchSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && e.id.startsWith("p158-")).map((e) => e.id);
  const props = { discipline: "mechanical" as const, scale: 16, groupDisplay: { [GROUP]: "show" as const } };
  return [
    { type: "create_group", groupId: GROUP, name: "P-158 Horizontal Branches", description: "Synthetic pipe; shown only on P-158.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    { type: "create_view", viewId: "view-p158-plan", name: "Branches · plan", viewType: "floor_plan", crop: { min: pt(-2, -2), max: pt(34, 12) }, props: { ...props, level: "Level 1" } },
    { type: "create_sheet", sheetId: SHEET, number: "P-158", name: "HORIZONTAL BRANCHES INTO A MAIN", discipline: "plumbing", group: "Plumbing", sortOrder: 658 },
    { type: "place_viewport", viewportId: "vp-p158-plan", sheetId: SHEET, viewId: "view-p158-plan", center: { x: 398, y: 320 }, scale: 16 },
    {
      type: "create_text_note", itemId: "note-p158-horizontal-branches", ownerId: SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: HORIZONTAL BRANCHES INTO A LEVEL MAIN (PLAN BELOW)", bold: true }] },
        { runs: [{ text: "Four 2 in. chilled water branches joined to one main in a single edit. From the left: at the main's height, 6 in. short of it; 4 in. below it; 2 ft below; 2 ft above." }] },
        { runs: [{ text: "The first goes straight into the side. The second has no room for square elbows, so it rises at 45°. The last two turn square. All four meet the main in a tee on its side." }] },
        { runs: [{ text: "A gravity drain keeps its own rule: a branch lower than the drain is refused, because it would run uphill. Synthetic pipe, not a design." }] },
      ],
    },
  ];
}
