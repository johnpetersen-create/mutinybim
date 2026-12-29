// SPDX-License-Identifier: Apache-2.0
import { planCopyToLevels, type Command, type CopyLeftBehind, type CopyToLevels, type ModelState } from "@permitzip/bim-kernel";

const FT = 304.8;
const IN = 25.4;
// Far outside the campus and every other demo, on its own crop.
const X0 = 1_170_000;
const Y0 = 1_170_000;
const at = (dx: number, dy: number) => ({ x: Math.round(X0 + dx * FT), y: Math.round(Y0 + dy * FT) });

/** Shared by the wall copy studies on A-1170 and A-1171 (one entry in the schedules' exclusion list, which is full). */
export const WALL_COPY_GROUP = "group-a1170-wall-copy";
export const WALL_COPY_SHEET = "sheet-a1170-wall-copy";
export const WALL_COPY_WALL = "a1170-w-1c-north";
export const WALL_COPY_DOOR = "a1170-d-1c-1";
/** The first window is copied; the second stays on Level 1 on purpose. */
export const WALL_COPY_WINDOWS = ["a1170-win-1c-1", "a1170-win-1c-2"] as const;
export const WALL_COPY_VIEWS = { L1: "view-a1170-level-1", L2: "view-a1170-level-2" } as const;
const FROM_TOKEN = "1c";
const TARGET = { levelId: "L2", token: "2c" };

/**
 * A-1170 (#2325): a 24 ft wall on Level 1 with a door and two windows. One
 * `copy_to_levels` copies the wall, the door and the first window to Level 2:
 * same plan line, type and height above Level 2, each opening at its station
 * and sill, marks renumbered by the level token. The second window is left out
 * on purpose and the copy reports it as left behind.
 */
export function showcaseWallCopySource(): readonly Command[] {
  const opening = (elementId: string, openingType: "door" | "window", mark: string, alongFt: number, widthIn: number, heightIn: number, sillFt?: number): Command => ({
    type: "create_hosted", elementId, kind: "opening", openingType, hostId: WALL_COPY_WALL, s: Math.round(alongFt * FT), side: 1, mark,
    size: { widthMm: Math.round(widthIn * IN), heightMm: Math.round(heightIn * IN) },
    ...(sillFt !== undefined ? { values: { "opening.sill_mm": Math.round(sillFt * FT) } } : {}),
  });
  return [
    {
      type: "create_element", elementId: WALL_COPY_WALL, kind: "wall", levelId: "L1", label: "1C-N",
      placement: { kind: "line", start: at(0, 0), end: at(24, 0) }, size: { thicknessMm: Math.round(8 * IN), heightMm: Math.round(10 * FT) },
    },
    opening(WALL_COPY_DOOR, "door", "1C-D1", 4, 36, 84),
    opening(WALL_COPY_WINDOWS[0], "window", "1C-W1", 12, 48, 48, 3),
    opening(WALL_COPY_WINDOWS[1], "window", "1C-W2", 20, 36, 48, 3),
  ];
}

/** The copy, and what the kernel says stays behind (quoted on the sheet). Run after `showcaseWallCopySource`. */
export function showcaseWallCopy(model: ModelState): { readonly commands: readonly Command[]; readonly leftBehind: readonly CopyLeftBehind[] } {
  const command: CopyToLevels = { type: "copy_to_levels", ids: [WALL_COPY_WALL, WALL_COPY_DOOR, WALL_COPY_WINDOWS[0]], targets: [TARGET], fromToken: FROM_TOKEN, marks: "renumber" };
  return { commands: [command], leftBehind: planCopyToLevels(model, command).leftBehind };
}

/** The group, a plan per level side by side, the sheet and its note. Run after `showcaseWallCopy`. */
export function showcaseWallCopySheet(model: ModelState, leftBehind: readonly CopyLeftBehind[]): readonly Command[] {
  const groupId = WALL_COPY_GROUP;
  const ids = Object.values(model.elements).filter((el) => (el.kind === "wall" || el.kind === "opening") && el.id.startsWith("a1170-")).map((el) => el.id);
  const crop = { min: at(-2, -5), max: at(26, 5) };
  const view = (viewId: string, name: string, level: string): Command => ({
    type: "create_view", viewId, name, viewType: "floor_plan", crop,
    props: { level, discipline: "architecture", scale: 24, groupDisplay: { [groupId]: "show" } },
  });
  const behind = leftBehind.map((l) => `${l.id}: ${l.reason}`).join("; ") || "nothing";
  return [
    { type: "create_group", groupId, name: "Wall Copy Studies", description: "The wall copy studies: wall 1C-N and its copy 2C-N (A-1170), walls 1J-N, 1J-E and 1J-S and their copies (A-1171). Shown only on those sheets.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    view(WALL_COPY_VIEWS.L1, "Wall 1C-N — Level 1 (source)", "Level 1"),
    view(WALL_COPY_VIEWS.L2, "Wall 2C-N — Level 2 (copied)", "Level 2"),
    { type: "create_sheet", sheetId: WALL_COPY_SHEET, number: "A-1170", name: "WALL & OPENING COPY", discipline: "architecture", group: "Architectural", sortOrder: 1170 },
    { type: "place_viewport", viewportId: "vp-a1170-level-1", sheetId: WALL_COPY_SHEET, viewId: WALL_COPY_VIEWS.L1, center: { x: 212, y: 316 }, scale: 24 },
    { type: "place_viewport", viewportId: "vp-a1170-level-2", sheetId: WALL_COPY_SHEET, viewId: WALL_COPY_VIEWS.L2, center: { x: 598, y: 316 }, scale: 24 },
    {
      type: "create_text_note", itemId: "note-a1170-wall-copy", ownerId: WALL_COPY_SHEET, at: { x: 45, y: 55 }, width: 620,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: WALL & OPENING COPY (PLANS BELOW)", bold: true }] },
        { runs: [{ text: "Left, Level 1: wall 1C-N, 24'-0\" long, with door 1C-D1 and windows 1C-W1 and 1C-W2. Right, Level 2: the wall, the door and window 1C-W1, copied in one edit as 2C-N, 2C-D1 and 2C-W1." }] },
        { runs: [{ text: "The copy keeps the wall's plan line, type and height above its level. Each opening keeps its station along the wall and its sill. Ids and marks follow the level token (1c to 2c)." }] },
        { runs: [{ text: `Left behind, as the copy reports it: ${behind}.` }] },
        { runs: [{ text: "Refused in words: a wall that isn't straight or has an attached top, a phase or construction stage, a linked copy, a door or window without its wall, and a wall already on the same line upstairs." }] },
        { runs: [{ text: "Script: building.copyToLevels, as the copy-wall-to-typical-floor example does." }] },
      ],
    },
  ];
}
