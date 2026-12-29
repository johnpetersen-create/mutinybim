// SPDX-License-Identifier: Apache-2.0
import { planCopyToLevels, type Command, type CopyToLevels, type CopyToLevelsPlan, type ModelState } from "@permitzip/bim-kernel";
import { WALL_COPY_GROUP } from "./showcase-wall-copy";

const FT = 304.8;
const IN = 25.4;
// Both studies show the same group. Leave room for A-1170's crop and the plan margins.
const X0 = 1_171_000;
const Y0 = 1_186_000;
const at = (dx: number, dy: number) => ({ x: Math.round(X0 + dx * FT), y: Math.round(Y0 + dy * FT) });

/** A-1170's group, which A-1170 creates: the building schedules leave it out, and their exclusion list is full. */
export const JOINED_WALL_COPY_GROUP = WALL_COPY_GROUP;
export const JOINED_WALL_COPY_SHEET = "sheet-a1171-joined-wall-copy";
/** North, east and south walls on Level 1, meeting at two corners; copied together. */
export const JOINED_WALL_COPY_WALLS = ["a1171-w-1j-north", "a1171-w-1j-east", "a1171-w-1j-south"] as const;
export const JOINED_WALL_COPY_DOOR = "a1171-d-1j-1";
export const JOINED_WALL_COPY_WINDOW = "a1171-n-1j-1";
/** A partition teeing into the south wall; left on Level 1 on purpose. */
export const JOINED_WALL_COPY_TEE = "a1171-w-1j-tee";
/** A core wall already on Level 2, where the north wall's copy starts. */
export const JOINED_WALL_COPY_CORE = "a1171-w-2j-core";
export const JOINED_WALL_COPY_VIEWS = { L1: "view-a1171-level-1", L2: "view-a1171-level-2" } as const;

/**
 * A-1171 (#2325): three walls on Level 1 meet at two corners, with a door in
 * the north wall, a window in the east wall and a partition teeing into the
 * south wall. One `copy_to_levels` copies the three walls and both openings to Level 2: the
 * corners join again there in the same style, the partition is reported as a
 * joined wall left behind, and the north wall's copy meets the core wall
 * already on Level 2, which the copy reports too.
 */
export function showcaseJoinedWallCopySource(): readonly Command[] {
  const wall = (elementId: string, levelId: string, label: string, from: [number, number], to: [number, number]): Command => ({
    type: "create_element", elementId, kind: "wall", levelId, label,
    placement: { kind: "line", start: at(...from), end: at(...to) }, size: { thicknessMm: Math.round(8 * IN), heightMm: Math.round(10 * FT) },
  });
  const [north, east, south] = JOINED_WALL_COPY_WALLS;
  return [
    wall(north, "L1", "1J-N", [0, 0], [20, 0]),
    wall(east, "L1", "1J-E", [20, 0], [20, 14]),
    wall(south, "L1", "1J-S", [20, 14], [0, 14]),
    wall(JOINED_WALL_COPY_TEE, "L1", "1J-T", [10, 14], [10, 6]),
    {
      type: "create_hosted", elementId: JOINED_WALL_COPY_DOOR, kind: "opening", openingType: "door", hostId: north, s: Math.round(6 * FT), side: 1, mark: "1J-D1",
      size: { widthMm: Math.round(36 * IN), heightMm: Math.round(84 * IN) },
    },
    {
      type: "create_hosted", elementId: JOINED_WALL_COPY_WINDOW, kind: "opening", openingType: "window", hostId: east, s: Math.round(7 * FT), side: 1, mark: "1J-W1",
      size: { widthMm: Math.round(48 * IN), heightMm: Math.round(48 * IN) }, values: { "opening.sill_mm": Math.round(3 * FT) },
    },
    wall(JOINED_WALL_COPY_CORE, "L2", "2J-C", [0, 0], [0, 8]),
  ];
}

/** The copy, and the plan the sheet quotes (each copied wall end, and what stays behind). Run after `showcaseJoinedWallCopySource`. */
export function showcaseJoinedWallCopy(model: ModelState): { readonly commands: readonly Command[]; readonly plan: CopyToLevelsPlan } {
  const command: CopyToLevels = {
    type: "copy_to_levels", ids: [...JOINED_WALL_COPY_WALLS, JOINED_WALL_COPY_DOOR, JOINED_WALL_COPY_WINDOW], targets: [{ levelId: "L2", token: "2j" }], fromToken: "1j", marks: "renumber",
  };
  return { commands: [command], plan: planCopyToLevels(model, command) };
}

/** The walls into the wall copy group, a plan per level side by side, the sheet and its note. Run after `showcaseJoinedWallCopy` and A-1170. */
export function showcaseJoinedWallCopySheet(model: ModelState, plan: CopyToLevelsPlan): readonly Command[] {
  const groupId = JOINED_WALL_COPY_GROUP;
  const ids = Object.values(model.elements).filter((el) => (el.kind === "wall" || el.kind === "opening") && el.id.startsWith("a1171-")).map((el) => el.id);
  const crop = { min: at(-3, -3), max: at(23, 17) };
  const view = (viewId: string, name: string, level: string): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop,
    props: { level, discipline: "architecture", scale: 24, groupDisplay: { [groupId]: "show" } },
  });
  const ends = plan.copies[0]?.wallEnds ?? [];
  const corners = ends.filter((e) => e.rewired.length > 0).map((e) => `${e.copyId} ${e.end} meets ${e.rewired.join(", ")} (${e.style}, as on Level 1)`).join("; ") || "none";
  const met = ends.filter((e) => e.met.length > 0).map((e) => `${e.copyId} ${e.end} now meets ${e.met.join(", ")}`).join("; ") || "none";
  const behind = plan.leftBehind.map((l) => `${l.id}: ${l.reason}`).join("; ") || "nothing";
  return [
    { type: "assign_elements_to_group", ids, groupId },
    view(JOINED_WALL_COPY_VIEWS.L1, "Walls 1J — Level 1 (source)", "Level 1"),
    view(JOINED_WALL_COPY_VIEWS.L2, "Walls 2J — Level 2 (copied)", "Level 2"),
    { type: "create_sheet", sheetId: JOINED_WALL_COPY_SHEET, number: "A-1171", name: "JOINED WALL COPY", discipline: "architecture", group: "Architectural", sortOrder: 1171 },
    { type: "place_viewport", viewportId: "vp-a1171-level-1", sheetId: JOINED_WALL_COPY_SHEET, viewId: JOINED_WALL_COPY_VIEWS.L1, center: { x: 230, y: 340 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-a1171-level-2", sheetId: JOINED_WALL_COPY_SHEET, viewId: JOINED_WALL_COPY_VIEWS.L2, center: { x: 620, y: 340 }, scale: 24 },
    {
      type: "create_text_note", itemId: "note-a1171-joined-wall-copy", ownerId: JOINED_WALL_COPY_SHEET, at: { x: 45, y: 55 }, width: 620,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: JOINED WALL COPY (PLANS BELOW)", bold: true }] },
        { runs: [{ text: "Left, Level 1: walls 1J-N, 1J-E and 1J-S meet at two corners; door 1J-D1 is in 1J-N, window 1J-W1 in 1J-E, and partition 1J-T tees into 1J-S. Right, Level 2: the three walls, the door and the window, copied in one edit. Core wall 2J-C was already on Level 2." }] },
        { runs: [{ text: "Joins are worked out from the walls' plan lines, so the copies' corners join again on Level 2. The copy reports each copied wall end." }] },
        { runs: [{ text: `Corners rejoined, as the copy reports them: ${corners}.` }] },
        { runs: [{ text: `Walls already on Level 2 that a copied end now meets: ${met}.` }] },
        { runs: [{ text: `Left behind: ${behind}.` }] },
        { runs: [{ text: "Script: building.copyToLevels, as the copy-joined-walls-to-typical-floor example does." }] },
      ],
    },
  ];
}
