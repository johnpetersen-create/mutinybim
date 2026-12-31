// SPDX-License-Identifier: Apache-2.0
import { OPENING_SILL_KEY, type Command } from "@permitzip/bim-kernel";
import { SHOWCASE_CEILING_LEVEL } from "./branch-merge-into-showcase";

/** A-1162: two windows on a wall that starts 600 mm below its level: one sill given from the level, one from the wall's base. */
export function showcaseSillFromLevel(): readonly Command[] {
  const wallId = "showcase-low-wall";
  const viewId = "view-a1162-sill-from-level";
  const sheetId = "sheet-a1162-sill-from-level";
  const groupId = "group-a1162-sill-from-level";
  // Isolate the witness from campus plans and schedules.
  const placed = (x: number, y: number) => ({ x: 250_000 + x, y: 310_000 + y });
  const window = (elementId: string, mark: string, s: number, sillMm: number): Command => ({
    type: "create_hosted", elementId, kind: "opening", openingType: "window", hostId: wallId,
    s, side: 1, mark, size: { widthMm: 900, heightMm: 1200 }, values: { [OPENING_SILL_KEY]: sillMm },
  });
  return [
    { type: "create_group", groupId, name: "A-1162 Sill From Level", defaultVisibility: "hide" },
    {
      type: "create_element", elementId: wallId, kind: "wall", levelId: "L1",
      placement: { kind: "line", start: placed(0, 0), end: placed(6000, 0) },
      baseOffsetMm: -600,
      size: { heightMm: 3600, thicknessMm: 200 },
    },
    // 900 mm above the level (`sillFrom: "level"`), kept as 1500 mm above the base; and 900 mm above the base.
    window("showcase-low-from-level", "W-LVL", 1500, 1500),
    window("showcase-low-from-base", "W-BASE", 4500, 900),
    { type: "assign_elements_to_group", groupId, ids: [wallId, "showcase-low-from-level", "showcase-low-from-base"] },
    {
      type: "create_view", viewId, name: "Sills on a wall below its level", viewType: "elevation",
      crop: { min: { x: 0, y: -1000 }, max: { x: 7000, y: 3500 } },
      props: {
        scale: 25, discipline: "architecture", groupDisplay: { [groupId]: "show" },
        // Its long level name would print across the title block of A-1162.
        hiddenElementIds: [SHOWCASE_CEILING_LEVEL],
        section: { start: placed(-500, -1000), end: placed(6500, -1000), depthMm: 2000, direction: 1 },
      },
    },
    {
      type: "create_sheet", sheetId, number: "A-1162", name: "SILL ABOVE THE LEVEL", discipline: "architecture",
      group: "Architectural", sortOrder: 1162, titleBlock: "ansi_b_mutinybim",
    },
    {
      type: "create_text_note", itemId: "note-a1162-sill-from-level", ownerId: sheetId, at: { x: 22, y: 20 },
      width: 310, textSize: 3.4,
      paragraphs: [
        { runs: [{ text: "THIS WALL STARTS 600 MM BELOW ITS LEVEL", bold: true }] },
        { runs: [{ text: "Left: a 900 mm sill measured from the level. Its window's bottom is 900 mm above Level 1, and the model keeps it as 1500 mm above the wall's base." }] },
        { runs: [{ text: "Right: a 900 mm sill measured from the wall's base, as before. Its window's bottom is 300 mm above Level 1." }] },
        { runs: [{ text: "In a script, give sillFrom: \"level\". In Properties, choose what the sill height is measured from." }] },
      ],
    },
    { type: "place_viewport", viewportId: "vp-a1162-sill-from-level", sheetId, viewId, center: { x: 178, y: 162 }, scale: 25, title: "none" },
  ];
}
