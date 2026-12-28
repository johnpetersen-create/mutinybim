// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * S-536: note leaders that follow what they point at. Three small structural details (millimetres, view
 * coordinates). In each a note's arrow is tied to a named point of a drawn line, not to a coordinate:
 * the slab edge was split in two and the arrow follows the end it was drawn to, now on the second piece; the
 * footing top keeps its arrow when the line is moved; the last note was detached on purpose and follows nothing.
 * Nothing here is a design; every dimension is an illustrative drawing input.
 */
export const LEADER_FOLLOWS_SHEET = "sheet-s536";
export const LEADER_FOLLOWS_ITEMS = {
  splitSecond: "it-s536-edge-b",
  splitNote: "note-s536-split",
  movedLine: "it-s536-footing-top",
  movedNote: "note-s536-moved",
  detachedLine: "it-s536-sill",
  detachedNote: "note-s536-detached",
} as const;

const P = (x: number, y: number) => ({ x, y });
const view = (viewId: string, name: string): Command => ({ type: "create_view", viewId, name, viewType: "detail", props: { scale: 24, discipline: "structure" } });
const line = (itemId: string, ownerId: string, a: [number, number], b: [number, number]): Command => ({
  type: "add_drawing_item", itemId, ownerId, shape: "line", points: [P(...a), P(...b)], lineStyle: { weight: "wide" },
});
const note = (itemId: string, ownerId: string, at: [number, number], text: string, leader: { to: [number, number]; ref?: { elementId: string; anchor: string } }): Command => ({
  type: "create_text_note", itemId, ownerId, at: P(...at), width: 48, textSize: 2.381, mask: true,
  paragraphs: [{ runs: [{ text }] }],
  leaders: [{ to: P(...leader.to), arrow: "filled_arrow", ...(leader.ref ? { ref: leader.ref } : {}) }],
});

/** Earth under each line, so the details read as slab, footing and sill on grade rather than a bare line. */
const earth = (itemId: string, ownerId: string, x0: number, x1: number): Command => ({
  type: "add_drawing_item", itemId, ownerId, shape: "region", styleRef: "gs-s536-earth",
  points: [P(x0 - 300, -900), P(x1 + 300, -900), P(x1 + 300, -30), P(x0 - 300, -30)],
});

/** The line's overall length, so each detail also carries a dimension. */
const length = (itemId: string, ownerId: string, x0: number, x1: number, y: number): Command => ({
  type: "add_drawing_item", itemId, ownerId, shape: "dimension", points: [P(x0, y), P(x1, y)], dim: { kind: "aligned", offsetMm: -12 },
});

export function showcaseLeaderFollows(): readonly Command[] {
  const I = LEADER_FOLLOWS_ITEMS;
  return [
    { type: "create_graphic_style", styleId: "gs-s536-earth", name: "Earth", fill: "hatch", hatch: "earth", tone: "halftone", cutPen: "medium" },
    view("view-s536-split", "SLAB EDGE SPLIT AT A JOINT"),
    line("it-s536-edge-a", "view-s536-split", [-1200, 0], [0, 0]),
    line(I.splitSecond, "view-s536-split", [0, 0], [1200, 0]),
    // The arrow was drawn to the slab's east end, which now belongs to the second piece.
    length("it-s536-len-split", "view-s536-split", -1200, 1200, 0),
    earth("it-s536-earth-split", "view-s536-split", -1200, 1200),
    note(I.splitNote, "view-s536-split", [1500, 500], "SLAB EDGE, EAST END", { to: [1200, 0], ref: { elementId: I.splitSecond, anchor: "end" } }),
    view("view-s536-moved", "FOOTING TOP, RAISED 150 MM"),
    line(I.movedLine, "view-s536-moved", [-900, 0], [900, 0]),
    length("it-s536-len-moved", "view-s536-moved", -900, 900, 0),
    earth("it-s536-earth-moved", "view-s536-moved", -900, 900),
    note(I.movedNote, "view-s536-moved", [1300, 650], "T.O. FOOTING", { to: [900, 0], ref: { elementId: I.movedLine, anchor: "end" } }),
    view("view-s536-detached", "SILL, NOTE DETACHED ON PURPOSE"),
    line(I.detachedLine, "view-s536-detached", [-600, 0], [600, 0]),
    // The line is raised after the note was drawn; the stored arrow point still says y = 0, the arrow is drawn at the line.
    { type: "update_drawing_item", itemId: I.movedLine, points: [P(-900, 150), P(900, 150)] },
    length("it-s536-len-detached", "view-s536-detached", -600, 600, 0),
    earth("it-s536-earth-detached", "view-s536-detached", -600, 600),
    note(I.detachedNote, "view-s536-detached", [1000, 500], "SILL, AS DRAWN", { to: [600, 0], ref: { elementId: I.detachedLine, anchor: "end" } }),
    { type: "detach_drawing_item_references", itemIds: [I.detachedNote] },
    { type: "set_view_crop", viewId: "view-s536-split", crop: { min: P(-1700, -1100), max: P(3000, 1400) } },
    { type: "set_view_crop", viewId: "view-s536-moved", crop: { min: P(-1500, -1100), max: P(2800, 1400) } },
    { type: "set_view_crop", viewId: "view-s536-detached", crop: { min: P(-1200, -1100), max: P(2500, 1300) } },
    { type: "create_sheet", sheetId: LEADER_FOLLOWS_SHEET, number: "S-536", name: "NOTE LEADERS THAT FOLLOW", discipline: "structure", group: "Structural", sortOrder: 378 },
    { type: "place_viewport", viewportId: "vp-s536-split", sheetId: LEADER_FOLLOWS_SHEET, viewId: "view-s536-split", center: P(140, 250) },
    { type: "place_viewport", viewportId: "vp-s536-moved", sheetId: LEADER_FOLLOWS_SHEET, viewId: "view-s536-moved", center: P(390, 250) },
    { type: "place_viewport", viewportId: "vp-s536-detached", sheetId: LEADER_FOLLOWS_SHEET, viewId: "view-s536-detached", center: P(620, 250) },
  ];
}
