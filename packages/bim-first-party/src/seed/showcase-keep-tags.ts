// SPDX-License-Identifier: Apache-2.0
import { planTagRetarget, type Command, type ModelState } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, clear of the other demonstration corners.
const X0 = 800_000;
const Y0 = 700_000;
/** B sits this far east of A. */
const EAST = 40 * FT;

export const KEEP_TAGS_SYSTEM = "sys-p155-condensate";
export const KEEP_TAGS_SHEET = "sheet-p155";
const GROUP = "group-p155-keep-tags";

const pipe = { type: "route_run" as const, levelId: "L1", domain: "pipe" as const, system: { id: KEEP_TAGS_SYSTEM, kind: "condensate" as const, name: "Condensate (P-155 demo)" }, elevationMm: 9 * FT };
const pvc = (nominalIn: number) => ({ shape: "pipe" as const, nominalMm: nominalIn * IN, material: "pvc" as const });
const straight = (id: string, sizeIn: number, east: number, south: number): Command => ({ ...pipe, idPrefix: `p155-${id}`, size: pvc(sizeIn), points: [pt(X0 + east, Y0 - south * FT), pt(X0 + east + 28 * FT, Y0 - south * FT)] });

/** P-155 (#378): two alike 3 in. collectors, each with the same tag, and the 4 in. pipe that replaces B's. Synthetic. */
export function showcaseKeepTagsRuns(): readonly Command[] {
  const view = (set: "a" | "b", name: string, east: number): Command => ({
    type: "create_view", viewId: `view-p155-${set}`, name, viewType: "floor_plan",
    crop: { min: pt(X0 + east - 2 * FT, Y0 - 6 * FT), max: pt(X0 + east + 30 * FT, Y0 + 8 * FT) },
    props: { level: "Level 1", discipline: "mechanical", scale: 48, groupDisplay: { [GROUP]: "show" } },
  });
  const tag = (set: "a" | "b", east: number): Command => ({
    type: "add_drawing_item", itemId: `tag-p155-${set}`, ownerId: `view-p155-${set}`, shape: "tag", points: [pt(X0 + east + 17 * FT, Y0 + 5 * FT)],
    tag: { elementId: `p155-${set}-old-s1`, template: "pipe_size", leader: true, elbow: pt(X0 + east + 11 * FT, Y0 + 5 * FT), anchorT: 0.25 },
  });
  return [
    straight("a-old", 3, 0, 0), straight("b-old", 3, EAST, 0), straight("b-new", 4, EAST, 3),
    { type: "create_group", groupId: GROUP, name: "P-155 Tags Kept On A Replacement", description: "Two condensate collectors, one replaced with its tag kept; shown only on P-155.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids: ["p155-a-old-s1", "p155-b-old-s1", "p155-b-new-s1"], groupId: GROUP },
    view("a", "A · As drawn", 0), view("b", "B · Collector replaced, tag kept", EAST), tag("a", 0), tag("b", EAST),
  ];
}

/** What `documents.retargetTags` and `routes.deleteRun` send for B, then the sheet. Run after `showcaseKeepTagsRuns`. */
export function showcaseKeepTagsSheet(model: ModelState): readonly Command[] {
  const plan = planTagRetarget(model, { from: ["p155-b-old-s1"], to: "p155-b-new-s1" });
  if ("refusal" in plan) throw new Error(`showcase: P-155 tags refused: ${plan.refusal}`);
  const [moved] = plan.tags;
  if (!moved || plan.tags.length !== 1) throw new Error("showcase: P-155 should move one tag");
  return [
    ...plan.tags.map((t): Command => ({ type: "update_drawing_item", itemId: t.id, tag: t.tag })),
    { type: "delete_elements", ids: ["p155-b-old-s1"], policy: "disconnect" },
    // Condensate is the mechanical set's, so its plans are too.
    { type: "create_sheet", sheetId: KEEP_TAGS_SHEET, number: "P-155", name: "TAGS KEPT ON A REPLACEMENT", discipline: "plumbing", group: "Plumbing", sortOrder: 655 },
    { type: "place_viewport", viewportId: "vp-p155-a", sheetId: KEEP_TAGS_SHEET, viewId: "view-p155-a", center: { x: 165, y: 330 }, scale: 48 },
    { type: "place_viewport", viewportId: "vp-p155-b", sheetId: KEEP_TAGS_SHEET, viewId: "view-p155-b", center: { x: 420, y: 330 }, scale: 48 },
    {
      type: "create_text_note", itemId: "note-p155-keep-tags", ownerId: KEEP_TAGS_SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: REPLACE A PIPE AND KEEP ITS TAG (PLANS BELOW)", bold: true }] },
        { runs: [{ text: "Two alike synthetic condensate collectors with the same tag. A stands as drawn. B's was replaced by a larger pipe 3 ft south, and then deleted." }] },
        { runs: [{ text: `Before the delete, documents.retargetTags pointed B's tag at the new pipe. It is the same tag, in the same place with the same bend in its leader. It printed ${moved.printed.join(" ")} and now prints ${moved.prints.join(" ")}.` }] },
        { runs: [{ text: "Without that step the tag goes with the deleted pipe. A replacement of another kind, or one the tag's view doesn't show, is refused and no tag moves." }] },
      ],
    },
  ];
}
