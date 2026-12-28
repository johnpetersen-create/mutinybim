// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

const pt = (x: number, y: number) => ({ x, y });
const FT = 304.8;
const IN = 25.4;
// Far outside the campus, north of the A-1111 storefront.
const X0 = 255_000;
const Y0 = 345_000;
const at = (xFt: number, yFt: number) => pt(Math.round(X0 + xFt * FT), Math.round(Y0 + yFt * FT));

export const WALL_TYPE_THICKNESS_GROUP = "group-a1108-wall-type-thickness";
export const WALL_TYPE_THICKNESS_SHEET = "sheet-a1108-wall-type-thickness";
export const WALL_TYPE_THICKNESS_VIEW = "view-a1108-wall-type-thickness";
/** The 6 in. partition type used at both tees. */
export const WALL_TYPE_THICKNESS_TYPE = "showcase.a1108.partition-6in";
/** The wall that takes its type's 6 in. thickness: no warning. */
export const WALL_TYPE_THICKNESS_MATCHES = "a1108-wall-matches";
/** The wall drawn 4 1/2 in. thick with the 6 in. type: the warning. */
export const WALL_TYPE_THICKNESS_DIFFERS = "a1108-wall-differs";
export const WALL_TYPE_THICKNESS_RETURN = "a1108-return";
export const BENT_TEE = ["a1108-bend-left", "a1108-bend-right", "a1108-bend-return"] as const;
export const WALL_TYPE_THICKNESS_RULE = "wall-thickness-differs-from-type";

/**
 * A-1108: a wall's thickness checked against its type's (`wall-thickness-differs-from-type`). Two walls of one 6 in.
 * partition type: one takes the type's thickness, the other was drawn 4 1/2 in. thick. Synthetic, far outside the
 * campus and hidden in every other view.
 */
export function showcaseWallTypeThickness(): readonly Command[] {
  const groupId = WALL_TYPE_THICKNESS_GROUP;
  const height = Math.round(9 * FT);
  return [
    { type: "create_group", groupId, name: "A-1108 Wall Type Thickness", description: "Compare wall thicknesses at a straight tee and a shallow bend on A-1108.", defaultVisibility: "hide" },
    {
      type: "create_element_type", typeId: WALL_TYPE_THICKNESS_TYPE, name: "Partition P6", forKinds: ["wall"],
      size: { thicknessMm: Math.round(6 * IN * 10) / 10 }, values: { "material.id": "architecture.gypsum_partition", "architecture.wall_function": "INTERIOR" },
    },
    // Takes the type's thickness.
    { type: "create_element", elementId: WALL_TYPE_THICKNESS_MATCHES, kind: "wall", levelId: "L1", typeId: WALL_TYPE_THICKNESS_TYPE,
      placement: { kind: "line", start: at(0, 6), end: at(6, 6) }, size: { heightMm: height } },
    // Drawn at its own 4 1/2 in., so the IFC export would write the 6 in. type beside a thinner body.
    { type: "create_element", elementId: WALL_TYPE_THICKNESS_DIFFERS, kind: "wall", levelId: "L1", typeId: WALL_TYPE_THICKNESS_TYPE,
      placement: { kind: "line", start: at(6, 6), end: at(12, 6) }, size: { heightMm: height, thicknessMm: Math.round(4.5 * IN * 10) / 10 } },
    { type: "create_element", elementId: WALL_TYPE_THICKNESS_RETURN, kind: "wall", levelId: "L1",
      placement: { kind: "line", start: at(6, 0), end: at(6, 6) }, size: { heightMm: height, thicknessMm: 4 * IN } },
    // At the bend all three walls use the type's full thickness.
    ...([[BENT_TEE[0], at(16, 6.5)], [BENT_TEE[1], at(28, 6.5)], [BENT_TEE[2], at(22, 0)]] as const).map(([elementId, start]): Command => ({
      type: "create_element", elementId, kind: "wall", levelId: "L1", typeId: WALL_TYPE_THICKNESS_TYPE,
      placement: { kind: "line", start, end: at(22, 6) }, size: { heightMm: height },
    })),
    { type: "assign_elements_to_group", ids: [WALL_TYPE_THICKNESS_MATCHES, WALL_TYPE_THICKNESS_DIFFERS, WALL_TYPE_THICKNESS_RETURN, ...BENT_TEE], groupId },
  ];
}

/** The check's message for the wall that differs, quoted on the sheet; the A-1108 test holds it to the check. */
export const WALL_TYPE_THICKNESS_FINDING =
  "wall Partition P6 is 4.5\" thick, but its type Partition P6 is 6\" (1.5\" thinner). Change the wall's thickness or give it the type that matches";

/** A-1108's plan, sheet and note. Run after `showcaseWallTypeThickness`. */
export function showcaseWallTypeThicknessSheet(): readonly Command[] {
  const finding = WALL_TYPE_THICKNESS_FINDING;
  const groupId = WALL_TYPE_THICKNESS_GROUP;
  const label = (key: string, x: number, y: number, text: string): Command => ({
    type: "add_drawing_item", itemId: `text-a1108-${key}`, ownerId: WALL_TYPE_THICKNESS_VIEW, shape: "text", points: [at(x, y)], text, textSize: 2.4,
  });
  return [
    {
      type: "create_view",
      viewId: WALL_TYPE_THICKNESS_VIEW,
      name: "Wall thickness against its type",
      viewType: "floor_plan",
      crop: { min: at(-3, -4), max: at(31, 12) },
      props: { level: "Level 1", discipline: "architecture", scale: 24, showLineCodes: false, groupDisplay: { [groupId]: "show" } },
    },
    label("matches", 0, 7.5, "6\" TYPE, 6\" WALL: MATCHES"),
    label("differs", 6.5, 7.5, "6\" TYPE, 4 1/2\" WALL: WARNING"),
    label("return", 6, -1.25, "4\" RETURN"),
    label("bend", 16, 7.5, '6" TYPE, THREE 6" WALLS AT A BEND'),
    label("bend-return", 22, -1.25, '6" RETURN'),
    { type: "create_sheet", sheetId: WALL_TYPE_THICKNESS_SHEET, number: "A-1108", name: "WALL THICKNESS AGAINST ITS TYPE", discipline: "architecture", group: "Architectural", sortOrder: 1108 },
    { type: "place_viewport", viewportId: "vp-a1108-wall-type-thickness", sheetId: WALL_TYPE_THICKNESS_SHEET, viewId: WALL_TYPE_THICKNESS_VIEW, center: { x: 300, y: 340 }, scale: 24, title: "none" },
    {
      type: "create_text_note",
      itemId: "note-a1108-wall-type-thickness",
      ownerId: WALL_TYPE_THICKNESS_SHEET,
      at: { x: 45, y: 55 },
      width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: A WALL WHOSE THICKNESS DIFFERS FROM ITS TYPE'S (PLAN BELOW)", bold: true }] },
        { runs: [{ text: "Both examples use one 6\" partition type, Partition P6. Picking a type sets the wall to the type's thickness, but a wall drawn at its own size keeps it. The IFC export then writes the type beside a body of another thickness." }] },
        { runs: [{ text: "At the straight tee, the 6 in. wall on the left runs across the 4 in. return. The thinner wall starts at that same face." }] },
        { runs: [{ text: "At the bend, the two 6 in. arms meet opposite faces of the return. Only the 4 1/2 in. wall at the straight tee triggers a warning." }] },
        { runs: [{ text: `"${finding}"`, italic: true }] },
        { runs: [{ text: "Run it: checks.clashes(ctx, { onlyRules: [\"wall-thickness-differs-from-type\"] }). The wall-type-thickness example reports the finding and lists the rule with checks.rules. The check changes nothing; walls with no type, or a type with no thickness, are not checked." }] },
      ],
    },
  ];
}
