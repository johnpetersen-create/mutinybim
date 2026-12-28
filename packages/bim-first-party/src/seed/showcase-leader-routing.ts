// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * S-537: note leaders routed automatically (`route: "auto"`). Three small details in three trades (millimetres, view
 * coordinates), each note's arrow tied to a named point of a drawn line (5B-2) with its path chosen when the view draws:
 * - Architectural window jamb: a clear straight route, a route that bends around another note, and that other note's
 *   leader placed by hand (the manual override, drawn exactly as stored).
 * - Mechanical duct and pipe: the duct was raised after its note was drawn; its leader follows the duct and is routed
 *   again, and the pipe's leader keeps clear of it.
 * - Structural footing: a note set outside a height dimension, so every path to the footing crosses the dimension. The
 *   route is reported unresolved on purpose, drawn as the least bad path, and the sheet still prints.
 * Nothing here is a design; every dimension is an illustrative drawing input.
 */
export const LEADER_ROUTING_SHEET = "sheet-s537";
export const LEADER_ROUTING_ITEMS = {
  head: "it-s537-head",
  sill: "it-s537-sill",
  straightNote: "note-s537-straight",
  aroundNote: "note-s537-around",
  manualNote: "note-s537-manual",
  duct: "it-s537-duct",
  pipe: "it-s537-pipe",
  ductNote: "note-s537-duct",
  pipeNote: "note-s537-pipe",
  footing: "it-s537-footing",
  heightDim: "it-s537-height",
  unresolvedNote: "note-s537-unresolved",
} as const;
export const LEADER_ROUTING_VIEWS = { architectural: "view-s537-arch", mechanical: "view-s537-mech", structural: "view-s537-struct" } as const;

const P = (x: number, y: number) => ({ x, y });
const view = (viewId: string, name: string, discipline: string): Command => ({ type: "create_view", viewId, name, viewType: "detail", props: { scale: 24, discipline } });
const line = (itemId: string, ownerId: string, a: [number, number], b: [number, number], weight: "wide" | "medium" = "wide"): Command => ({
  type: "add_drawing_item", itemId, ownerId, shape: "line", points: [P(...a), P(...b)], lineStyle: { weight },
});
type Leader = { to: [number, number]; ref?: { elementId: string; anchor: string }; route?: "auto"; elbow?: [number, number] };
const note = (itemId: string, ownerId: string, at: [number, number], text: string, leaders: readonly Leader[], width = 40): Command => ({
  type: "create_text_note", itemId, ownerId, at: P(...at), width, textSize: 2.381, mask: true,
  paragraphs: [{ runs: [{ text }] }],
  leaders: leaders.map((l) => ({ to: P(...l.to), arrow: "filled_arrow" as const, ...(l.ref ? { ref: l.ref } : {}), ...(l.route ? { route: l.route } : {}), ...(l.elbow ? { elbow: P(...l.elbow) } : {}) })),
});

export function showcaseLeaderRouting(): readonly Command[] {
  const I = LEADER_ROUTING_ITEMS;
  const V = LEADER_ROUTING_VIEWS;
  return [
    { type: "create_graphic_style", styleId: "gs-s537-earth", name: "Earth", fill: "hatch", hatch: "earth", tone: "halftone", cutPen: "medium" },

    // Architectural: a window jamb, head and sill.
    view(V.architectural, "WINDOW JAMB: STRAIGHT, AROUND, PLACED", "architecture"),
    line("it-s537-jamb", V.architectural, [0, -300], [0, 1500]),
    line(I.head, V.architectural, [0, 1200], [300, 1200]),
    line(I.sill, V.architectural, [0, 0], [300, 0]),
    // Placed by hand, with its own elbow: drawn exactly as stored.
    note(I.manualNote, V.architectural, [500, 300], "SEALANT AND BACKER ROD", [{ to: [0, 600], elbow: [380, 270] }], 36),
    // Clear: a straight route.
    note(I.straightNote, V.architectural, [700, 1650], "HEAD FLASHING", [{ to: [300, 1200], ref: { elementId: I.head, anchor: "end" }, route: "auto" }], 30),
    // The straight line to the sill end runs through the sealant note; the route bends around it.
    note(I.aroundNote, V.architectural, [1300, 300], "SILL PAN FLASHING", [{ to: [300, 0], ref: { elementId: I.sill, anchor: "end" }, route: "auto" }], 32),

    // Mechanical: a supply duct over a hot water pipe; the duct is raised after its note is drawn.
    view(V.mechanical, "DUCT RAISED: LEADER FOLLOWS AND REROUTES", "mechanical"),
    line(I.duct, V.mechanical, [0, 0], [1200, 0]),
    line("it-s537-duct-bottom", V.mechanical, [0, -250], [1200, -250]),
    line(I.pipe, V.mechanical, [0, -700], [1200, -700], "medium"),
    note(I.ductNote, V.mechanical, [1500, 600], "SUPPLY DUCT", [{ to: [1200, 0], ref: { elementId: I.duct, anchor: "end" }, route: "auto" }], 28),
    note(I.pipeNote, V.mechanical, [1500, -250], "HW PIPE", [{ to: [600, -700], ref: { elementId: I.pipe, anchor: "mid" }, route: "auto" }], 22),
    { type: "update_drawing_item", itemId: I.duct, points: [P(0, 300), P(1200, 300)] },
    { type: "update_drawing_item", itemId: "it-s537-duct-bottom", points: [P(0, 50), P(1200, 50)] },

    // Structural: a footing with a height dimension between the note and its target.
    view(V.structural, "FOOTING: ROUTE UNRESOLVED ON PURPOSE", "structure"),
    line(I.footing, V.structural, [-900, 0], [900, 0]),
    line("it-s537-footing-bottom", V.structural, [-900, -450], [900, -450]),
    { type: "add_drawing_item", itemId: "it-s537-earth", ownerId: V.structural, shape: "region", styleRef: "gs-s537-earth", points: [P(-1200, -1100), P(1200, -1100), P(1200, -480), P(-1200, -480)] },
    { type: "add_drawing_item", itemId: I.heightDim, ownerId: V.structural, shape: "dimension", points: [P(1150, -1600), P(1150, 1600)], dim: { kind: "aligned", offsetMm: 0 } },
    note(I.unresolvedNote, V.structural, [1500, 500], "T.O. FOOTING", [{ to: [900, 0], ref: { elementId: I.footing, anchor: "end" }, route: "auto" }], 26),

    { type: "set_view_crop", viewId: V.architectural, crop: { min: P(-400, -600), max: P(2300, 1900) } },
    { type: "set_view_crop", viewId: V.mechanical, crop: { min: P(-300, -1000), max: P(2300, 900) } },
    { type: "set_view_crop", viewId: V.structural, crop: { min: P(-1300, -1700), max: P(2400, 1700) } },
    { type: "create_sheet", sheetId: LEADER_ROUTING_SHEET, number: "S-537", name: "NOTE LEADERS ROUTED AUTOMATICALLY", discipline: "structure", group: "Structural", sortOrder: 379 },
    { type: "place_viewport", viewportId: "vp-s537-arch", sheetId: LEADER_ROUTING_SHEET, viewId: V.architectural, center: P(140, 250) },
    { type: "place_viewport", viewportId: "vp-s537-mech", sheetId: LEADER_ROUTING_SHEET, viewId: V.mechanical, center: P(390, 250) },
    { type: "place_viewport", viewportId: "vp-s537-struct", sheetId: LEADER_ROUTING_SHEET, viewId: V.structural, center: P(620, 250) },
  ];
}
