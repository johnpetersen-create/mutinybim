// SPDX-License-Identifier: Apache-2.0
import type { Command, ModelState } from "@permitzip/bim-kernel";

// FP-612 (#418): branches leaving opposite sides of a sprinkler main at one point, on a synthetic system away from the campus.
const FT = 304.8;
const X0 = 1_400_000;
const Y0 = 1_760_000;
const at = (x: number, y: number) => ({ x: X0 + x * FT, y: Y0 + y * FT });
export const OPPOSED_BRANCHES_SYSTEM = "sys-fp612";
const GROUP = "group-fp612";
const SHEET = "sheet-fp612";
const PLAN = "plan-fp612";
const pipe = (inches: number) => ({ shape: "pipe", nominalMm: inches * 25.4, material: "black_steel", spec: "sch40" }) as const;
const wet = { type: "route_run", levelId: "L1", domain: "pipe", elevationMm: 10 * FT, system: { id: OPPOSED_BRANCHES_SYSTEM, kind: "fire_protection_wet", name: "Opposed branches (FP-612)" } } as const;
const MAIN = "fp612-main-s1";

const ARMS = [
  { id: "a-north", x: 6, side: 1, inches: 2 },
  { id: "a-south", x: 6, side: -1, inches: 2 },
  // The other order, with a smaller branch opposite: south first.
  { id: "b-south", x: 16, side: -1, inches: 1.5 },
  { id: "b-north", x: 16, side: 1, inches: 2 },
] as const;

export function showcaseOpposedBranches(): readonly Command[] {
  return [
    { ...wet, idPrefix: "fp612-main", size: pipe(4), points: [at(0, 0), at(22, 0)] },
    ...ARMS.map((a): Command => ({ ...wet, idPrefix: `fp612-${a.id}`, size: pipe(a.inches), from: { kind: "run_branch", segmentId: MAIN }, points: [at(a.x, 0), at(a.x, a.side * 5)], capEnd: true })),
  ];
}

export function showcaseOpposedBranchesSheet(model: ModelState): readonly Command[] {
  const pieces = Object.values(model.elements).filter((e) => (e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === OPPOSED_BRANCHES_SYSTEM);
  if (pieces.filter((e) => e.kind === "run_fitting" && e.family === "pipe.cross").length !== 2) throw new Error("FP-612: each pair of branches should share one cross");
  const tag = (id: string, x: number, y: number): Command => ({
    type: "add_drawing_item", itemId: `tag-fp612-${id}`, ownerId: PLAN, shape: "tag", points: [at(x, y)],
    tag: { elementId: id === "main" ? MAIN : `fp612-${id}-s1`, template: "fields", fields: ["pipe.size"], leader: true, anchorT: id === "main" ? 0.5 : 0.6, mask: true },
  });
  return [
    { type: "create_group", groupId: GROUP, name: "FP-612 opposed branches", description: "Separate synthetic pipe; shown only on FP-612.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", groupId: GROUP, ids: pieces.map((e) => e.id) },
    { type: "create_view", viewId: PLAN, name: "Two crosses on one main", viewType: "floor_plan", crop: { min: at(-1, -7), max: at(23, 7) },
      props: { level: "Level 1", discipline: "fire_protection", scale: 32, viewTopMm: 12 * FT, showLineCodes: false, groupDisplay: { [GROUP]: "show" } } },
    ...ARMS.map((a) => tag(a.id, a.x + 3, a.side * 4)),
    tag("main", 11, 2),
    { type: "create_sheet", sheetId: SHEET, number: "FP-612", name: "SPRINKLER CROSSES", discipline: "fire_protection", group: "Fire protection", titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-fp612", sheetId: SHEET, viewId: PLAN, center: { x: 165, y: 95 }, scale: 32 },
    { type: "create_text_note", itemId: "note-fp612", ownerId: SHEET, at: { x: 28, y: 190 }, width: 285, textSize: 2.5,
      paragraphs: [
        { runs: [{ text: "TWO BRANCHES, OPPOSITE SIDES, ONE POINT, ONE CROSS", bold: true }] },
        { runs: [{ text: "The left pair starts with equal sizes. The right pair starts with a smaller south branch and was routed in reverse order. Each first branch placed a tee. Its opposite turned the tee into a cross. Tags show current pipe sizes." }] },
        { runs: [{ text: "Generic crosses on synthetic pipe. Check that the product is made in these sizes. Hydraulics are not checked here." }] },
      ] },
  ];
}
