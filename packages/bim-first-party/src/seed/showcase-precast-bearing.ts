// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * S-601 (#1226): structure against structure on a precast bay. Two inverted-tee
 * girders (drawn as their 24 in. x 46 in. envelope) sit on four 34 x 34 in.
 * columns, two 12 ft double tees (12DT34 envelopes) sit 4 in. on the girders'
 * ledges, and a 3 in. topping is cast over them. `checks.clashReport({ types:
 * ["structure"] })` reports nothing here: every overlap is a joint and every
 * seat is longer than the larger of clear span / 180 and 3 in. The
 * precast-bearing-check example shows a 1 in. seat and a beam through a
 * column reported. A beam end on nothing is a warning under its own rule id
 * (`struct.beam_end_unsupported`): the S-202 ramp's spandrels show it.
 */

const FT = 304.8;
const IN = 25.4;

/** The precast bay's member ids (load-path and schedule tests leave them out: #1214). */
export const SHOWCASE_PRECAST_BAY_IDS = {
  columns: ["pc-col-1", "pc-col-2", "pc-col-3", "pc-col-4"],
  footings: ["pc-ftg-1", "pc-ftg-2", "pc-ftg-3", "pc-ftg-4"],
  girders: ["pc-it-1", "pc-it-2"],
  tees: ["pc-dt-1", "pc-dt-2"],
  topping: "pc-topping",
} as const;

/** How far each tee sits on its girder's ledge. */
export const SHOWCASE_PRECAST_SEAT_IN = 4;

export function showcasePrecastBearing(): readonly Command[] {
  const groupId = "group-s601-precast-bay";
  const sheetId = "sheet-s601-precast-bearing";
  const planId = "view-s601-precast-plan";
  const sectionId = "view-s601-precast-section";
  // Isolated from the campus plans and schedules.
  const at = (x: number, y: number) => ({ x: Math.round(400_000 + x * FT), y: Math.round(400_000 + y * FT) });
  const ids = SHOWCASE_PRECAST_BAY_IDS;
  const seat = SHOWCASE_PRECAST_SEAT_IN / 12;
  // A stored note is literal text. Keep its nominal dimensions readable after a model unit change.
  const dual = (inches: number) => `${inches} [${(inches * IN).toFixed(1)}]`;
  const corners: readonly (readonly [number, number])[] = [[0, 0], [30, 0], [0, 40], [30, 40]];
  const columns: Command[] = corners.flatMap(([x, y], i) => [
    {
      type: "create_element", elementId: ids.footings[i]!, levelId: "L1", kind: "component", category: "footing", classId: "struct.footing_pad",
      placement: { kind: "point", position: at(x, y) }, baseOffsetMm: -Math.round(8 * IN),
      size: { widthMm: Math.round(7 * FT), depthMm: Math.round(7 * FT) }, values: { mark: `PF-${i + 1}` },
    },
    {
      type: "create_element", elementId: ids.columns[i]!, levelId: "L1", kind: "column", material: "concrete",
      placement: { kind: "point", position: at(x, y) }, size: { widthMm: Math.round(34 * IN), depthMm: Math.round(34 * IN) },
      topLevelId: "L2", values: { mark: `PC-${i + 1}` },
    },
  ]);
  const beam = (elementId: string, mark: string, from: readonly [number, number], to: readonly [number, number], widthIn: number, depthIn: number): Command => ({
    type: "create_element", elementId, levelId: "L2", kind: "beam", label: mark,
    placement: { kind: "line", start: at(from[0], from[1]), end: at(to[0], to[1]) },
    size: { widthMm: Math.round(widthIn * IN), depthMm: Math.round(depthIn * IN) }, values: { mark },
  });
  const members = [...ids.footings, ...ids.columns, ...ids.girders, ...ids.tees, ids.topping];
  return [
    { type: "create_group", groupId, name: "S-601 Precast Bay", defaultVisibility: "hide" },
    ...columns,
    beam(ids.girders[0], "IT-1", [0, 0], [30, 0], 24, 46),
    beam(ids.girders[1], "IT-2", [0, 40], [30, 40], 24, 46),
    // The girder's face is 12 in. off its line; each tee starts `seat` inside it.
    beam(ids.tees[0], "DT-1", [9, 1 - seat], [9, 39 + seat], 144, 34),
    beam(ids.tees[1], "DT-2", [21, 1 - seat], [21, 39 + seat], 144, 34),
    {
      type: "create_element", elementId: ids.topping, levelId: "L2", kind: "slab", label: "CIP topping",
      placement: { kind: "area", outline: [at(3, 0), at(27, 0), at(27, 40), at(3, 40)] },
      size: { thicknessMm: Math.round(3 * IN) }, values: { mark: "TOPPING" },
    },
    { type: "assign_elements_to_group", groupId, ids: members },
    {
      type: "create_view", viewId: planId, name: "Precast Bearing Bay Framing Plan", viewType: "floor_plan",
      crop: { min: at(-6, -6), max: at(36, 46) },
      props: { level: "Level 2", scale: 48, discipline: "structure", groupDisplay: { [groupId]: "show" } },
    },
    {
      type: "create_view", viewId: sectionId, name: "Section Through DT-1 at IT-1 and IT-2", viewType: "section",
      crop: { min: { x: -2 * FT, y: -3 * FT }, max: { x: 48 * FT, y: 18 * FT } },
      props: {
        scale: 48, discipline: "structure", groupDisplay: { [groupId]: "show" },
        section: { start: at(9, -3), end: at(9, 43), depthMm: Math.round(8 * FT), direction: 1 },
      },
    },
    {
      type: "create_sheet", sheetId, number: "S-601", name: "PRECAST BEARING & MEMBER COORDINATION", discipline: "structure",
      group: "Structural", sortOrder: 360,
    },
    { type: "place_viewport", viewportId: "vp-s601-plan", sheetId, viewId: planId, center: { x: 240, y: 290 } },
    { type: "place_viewport", viewportId: "vp-s601-section", sheetId, viewId: sectionId, center: { x: 600, y: 190 } },
    {
      type: "create_text_note", itemId: "note-s601-checks", ownerId: sheetId, at: { x: 470, y: 330 }, width: 260, textSize: 2.4,
      paragraphs: [
        { runs: [{ text: "STRUCTURE AGAINST STRUCTURE    NOMINAL DIMENSIONS IN INCHES [MM]", bold: true }] },
        { runs: [{ text: "1. MEMBER CLASH (struct.member_clash): BEAMS, COLUMNS AND WALLS OVERLAPPING AWAY FROM A JOINT, AND A BEAM ABOVE ITS SLAB. SEATS, FRAMED ENDS AND THE TOPPING OVER THE TEES ARE JOINTS." }] },
        { runs: [{ text: `2. BEARING (struct.bearing_length). DT-1 AND DT-2 SIT ${dual(SHOWCASE_PRECAST_SEAT_IN)} ON THE IT LEDGES. IT-1 AND IT-2 SIT ${dual(17)} ON THE COLUMNS.` }] },
        { runs: [{ text: `THIS EXAMPLE CHECKS THE GREATER OF CLEAR SPAN/180 AND ${dual(3)} (ACI 318-19 16.2.6.2). THE VIEW SHOWS ENVELOPES. VERIFY STEM AND PAD CONTACT, TOLERANCES AND CAPACITY SEPARATELY.` }] },
        { runs: [{ text: "3. FREE END (struct.beam_end_unsupported): A BEAM END WITH NO SEAT, NO MEMBER IT FRAMES INTO AND NO COLUMN UNDER IT IS A WARNING UNDER ITS OWN RULE, SINCE IT MAY BE A CANTILEVER. THE S-202 RAMP SPANDRELS SP-N AND SP-S SHOW IT." }] },
        { runs: [{ text: `4. RUN checks.clashReport(ctx, { types: ["structure"] }) TO CHECK THIS BAY. THE precast-bearing-check EXAMPLE SHOWS A ${dual(1)} SEAT AND A BEAM THROUGH A COLUMN.` }] },
      ],
    },
  ];
}
