// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, reviewHosts, type Command, type HostReviewRow, type ModelState, type PartTypeDefinition } from "@permitzip/bim-kernel";
import { WALL_COPY_GROUP } from "./showcase-wall-copy";

/** A-1175 (#232): panels on a wall and a cabinet on a pad, after a door, a shorter wall and a smaller pad. Off the campus and hidden in every other view. */
export const HOST_REVIEW_SHEET = "sheet-a1175";
export const HOST_REVIEW_PARTS = ["a1175-e1", "a1175-e2", "a1175-e3", "a1175-c1"] as const;
// Like A-1173, this isolated wall study stays out of the building schedules.
const GROUP = WALL_COPY_GROUP, PLAN = "view-a1175-plan", WALL = "a1175-wall", PAD = "a1175-pad";
const X0 = 520_000, Y0 = 300_000;
const at = (x: number, y: number) => ({ x: X0 + x, y: Y0 + y });
const box = (typeName: string, size: readonly [number, number, number], onWall: boolean): PartTypeDefinition => ({
  familyName: "Host review sample", typeName, category: "generic", ...(onWall ? { hosting: "wall_face" as const } : {}),
  typeParams: [], typeValues: {}, instanceParams: [], tagFields: ["mark"], connectors: [],
  geometry: [{ kind: "box", center: [0, onWall ? size[1] / 2 : 0, size[2] / 2], size: [...size] }],
  symbol: [{ kind: "rect", center: [0, onWall ? size[1] / 2 : 0], size: [size[0], size[1]], fill: "mask", pen: "medium" }],
  source: { kind: "builtin", libraryVersion: "showcase" },
});
const wallLine = (end: number) => ({ kind: "line" as const, levelId: "L1", start: at(0, 0), end: at(end, 0), startOffsetMm: 0, endOffsetMm: 0, lateral: "center" as const, vertical: "bottom" as const });
const pad = (east: number) => ({ kind: "area" as const, levelId: "L1", outline: [at(0, 1500), at(east, 1500), at(east, 4000), at(0, 4000)], offsetMm: 0, vertical: "top" as const });

export function showcaseHostReview(): readonly Command[] {
  const hang = (partId: string, mark: string, stationMm: number): Command => ({
    type: "place_part", partId, typeId: "showcase:host-review-panel@1", partType: box("Panel", [600, 150, 600], true), levelId: "L1", position: at(stationMm, 75), offsetMm: 1200, mark,
    host: { kind: "wall_face", elementId: WALL, stationMm, side: 1 },
  });
  return [
    { type: "create_element", elementId: WALL, kind: "wall", levelId: "L1", placement: { kind: "line", start: at(0, 0), end: at(8000, 0) }, size: { thicknessMm: 150, heightMm: 3000 } },
    { type: "create_element", elementId: PAD, kind: "slab", levelId: "L1", placement: { kind: "area", outline: pad(8000).outline }, size: { thicknessMm: 150 } },
    hang(HOST_REVIEW_PARTS[0], "E-1", 1000), hang(HOST_REVIEW_PARTS[1], "E-2", 3500), hang(HOST_REVIEW_PARTS[2], "E-3", 7500),
    { type: "place_part", partId: HOST_REVIEW_PARTS[3], typeId: "showcase:host-review-cabinet@1", partType: box("Cabinet", [900, 600, 1500], false), levelId: "L1", position: at(7000, 2800), offsetMm: 0, mark: "C-1", host: { kind: "slab", elementId: PAD } },
    // The edits. None of them says anything about what was mounted there.
    { type: "create_hosted", elementId: "a1175-door", kind: "opening", openingType: "door", mark: "A1175-D1", hostId: WALL, s: 3500, side: 1, size: { widthMm: 914, heightMm: 2134 } },
    { type: "set_element_placement", elementId: WALL, placement: wallLine(6000) },
    { type: "set_element_placement", elementId: PAD, placement: pad(5000) },
  ];
}

function words(r: HostReviewRow): { readonly text: string }[] {
  switch (r.reason) {
    case null: return [{ text: "still on the wall. Nothing to fix." }];
    case "past_wall_end": return [{ text: "the wall now stops " }, ...measuredRuns`${r.byMm ?? 0}`, { text: " short of where it was mounted." }];
    case "in_wall_opening": return [{ text: "a door was cut where it hangs." }];
    case "off_slab": return [{ text: "the pad was cut back from under it." }];
    default: throw new Error(`Showcase: ${r.partId} reads ${r.reason}`);
  }
}

/** Run after `showcaseHostReview`. */
export function showcaseHostReviewSheet(model: ModelState): readonly Command[] {
  const rows = reviewHosts(model, HOST_REVIEW_PARTS);
  return [
    { type: "assign_elements_to_group", ids: [WALL, PAD, "a1175-door", ...HOST_REVIEW_PARTS], groupId: GROUP },
    {
      type: "create_view", viewId: PLAN, name: "Mounts after an edit", viewType: "floor_plan", crop: { min: at(-600, -900), max: at(8600, 4600) },
      props: { level: "Level 1", discipline: "architecture", scale: 24, groupDisplay: { [GROUP]: "show" } },
    },
    { type: "create_sheet", sheetId: HOST_REVIEW_SHEET, number: "A-1175", name: "MOUNTS AFTER AN EDIT", discipline: "architecture", group: "Architectural", sortOrder: 1175 },
    { type: "place_viewport", viewportId: "vp-a1175-plan", sheetId: HOST_REVIEW_SHEET, viewId: PLAN, center: { x: 390, y: 350 } },
    {
      type: "create_text_note", itemId: "note-a1175", ownerId: HOST_REVIEW_SHEET, at: { x: 110, y: 185 }, width: 560, textSize: 3.8,
      paragraphs: [
        { runs: [{ text: "WHAT A DOOR, A SHORTER WALL AND A SMALLER PAD LEFT BEHIND", bold: true }] },
        ...rows.map((r) => ({ runs: [{ text: `${r.mark}: `, bold: true }, ...words(r)] })),
        { runs: [{ text: "building.hostReview finds these when it runs. It moves nothing, and a sound mount isn't a designed fixing." }] },
      ],
    },
  ];
}
