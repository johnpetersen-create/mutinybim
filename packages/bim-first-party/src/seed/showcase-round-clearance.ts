// SPDX-License-Identifier: Apache-2.0
import type { Command } from "@permitzip/bim-kernel";

/**
 * G-465: two round return-air ducts the clash check now reads as a range
 * (#2316). A round section is measured on 12 corners that sit on its curve,
 * so a gap measured on them is only the most the real gap can be. RA-1 runs
 * under the corner of a beam and RA-2 beside the corner of a supply duct,
 * each set off at 45 degrees, where the corners' flat sides fall furthest
 * short of the curve: the corners clear the clearance and the real surface
 * doesn't. The check reports both as "may be too close", with the least and
 * the measured gap, instead of passing them.
 *
 * The sheet prints each duct's nearest clearance reading as a live field
 * block (`clearance.nearest`), read from the model each time it is drawn,
 * and under it why that reading passes or fails (`clearance.evidence`, the
 * read `checks.clearanceEvidence` gives a script): how each body was
 * measured, the least and the measured gap, and the clearance.
 * Synthetic, far outside the campus and hidden in every other view.
 */
const FT = 304.8;
const IN = 25.4;
const X0 = 1_140_000;
const Y0 = -900_000;
const at = (xFt: number, yMm: number) => ({ x: X0 + Math.round(xFt * FT), y: Y0 + Math.round(yMm * 1000) / 1000 });

export const ROUND_CLEARANCE_SHEET = "sheet-g464-round-clearance";
export const ROUND_CLEARANCE_PLAN = "view-g464-plan";
export const ROUND_CLEARANCE_GROUP = "group-g464-round-clearance";
export const ROUND_CLEARANCE_BEAM = "g464-beam-b1";
/** The two round return-air ducts' straight pieces (`route_run` names them `<idPrefix>-s1`). */
export const ROUND_CLEARANCE_DUCTS = { underBeam: "g464-ra1-s1", besideSupply: "g464-ra2-s1" } as const;
export const ROUND_CLEARANCE_SUPPLY = "g464-sa1-s1";
/** G-465's two systems, kept off the system schematics. */
export const ROUND_CLEARANCE_SYSTEMS = ["sys-g464-return", "sys-g464-supply"] as const;
export const ROUND_CLEARANCE_BLOCKS = { underBeam: "blk-g464-ra1", besideSupply: "blk-g464-ra2" } as const;

/** The beam: 8 x 18 in., its underside 9 ft above Level 1. */
const BEAM = { widthMm: 8 * IN, depthMm: 18 * IN, undersideMm: 9 * FT } as const;
/** RA-1: 16 in. round, its real surface 45 mm from the beam's bottom edge, set off at 45 degrees (2 in. clearance to structure). */
export const ROUND_CLEARANCE_UNDER_BEAM = { diameterMm: 16 * IN, realGapMm: 45 } as const;
/** The supply duct: 20 x 12 in., its centre 8 ft above Level 1. */
const SUPPLY = { widthMm: 20 * IN, heightMm: 12 * IN, centreMm: 8 * FT, yMm: 3000 } as const;
/** RA-2: 12 in. round, its real surface 22 mm from the supply duct's corner, set off at 45 degrees (1 in. between services). */
export const ROUND_CLEARANCE_BESIDE_SUPPLY = { diameterMm: 12 * IN, realGapMm: 22 } as const;

/** How far the centre of a round duct of `diameterMm` stands off a corner, across and down, for a real gap of `gapMm` at 45 degrees. */
const offCorner = (diameterMm: number, gapMm: number) => (gapMm + diameterMm / 2) / Math.SQRT2;

export function showcaseRoundClearance(): readonly Command[] {
  const ra1 = offCorner(ROUND_CLEARANCE_UNDER_BEAM.diameterMm, ROUND_CLEARANCE_UNDER_BEAM.realGapMm);
  const ra2 = offCorner(ROUND_CLEARANCE_BESIDE_SUPPLY.diameterMm, ROUND_CLEARANCE_BESIDE_SUPPLY.realGapMm);
  const returnAir = { id: ROUND_CLEARANCE_SYSTEMS[0], kind: "return_air", name: "G-465 return" } as const;
  return [
    { type: "create_group", groupId: ROUND_CLEARANCE_GROUP, name: "G-465 Round sections near the clearance", description: "Two round return-air ducts near a beam and a supply duct; shown only on G-465.", defaultVisibility: "hide" },
    {
      type: "create_element", elementId: ROUND_CLEARANCE_BEAM, levelId: "L1", kind: "beam", classId: "struct.beam", material: "steel",
      placement: { kind: "line", start: at(0, 0), end: at(20, 0) }, size: { widthMm: BEAM.widthMm, depthMm: BEAM.depthMm },
      baseOffsetMm: BEAM.undersideMm + BEAM.depthMm, values: { mark: "B-1" },
    },
    {
      type: "route_run", idPrefix: "g464-ra1", levelId: "L1", domain: "duct", size: { shape: "round", diameter: ROUND_CLEARANCE_UNDER_BEAM.diameterMm },
      system: returnAir, elevationMm: Math.round((BEAM.undersideMm - ra1) * 1000) / 1000,
      points: [at(2, BEAM.widthMm / 2 + ra1), at(18, BEAM.widthMm / 2 + ra1)],
    },
    {
      type: "route_run", idPrefix: "g464-sa1", levelId: "L1", domain: "duct", size: { shape: "rect", width: SUPPLY.widthMm, height: SUPPLY.heightMm },
      system: { id: ROUND_CLEARANCE_SYSTEMS[1], kind: "supply_air", name: "G-465 supply" }, elevationMm: SUPPLY.centreMm,
      points: [at(0, SUPPLY.yMm), at(20, SUPPLY.yMm)],
    },
    {
      type: "route_run", idPrefix: "g464-ra2", levelId: "L1", domain: "duct", size: { shape: "round", diameter: ROUND_CLEARANCE_BESIDE_SUPPLY.diameterMm },
      system: returnAir, elevationMm: Math.round((SUPPLY.centreMm - SUPPLY.heightMm / 2 - ra2) * 1000) / 1000,
      points: [at(2, SUPPLY.yMm + SUPPLY.widthMm / 2 + ra2), at(18, SUPPLY.yMm + SUPPLY.widthMm / 2 + ra2)],
    },
  ];
}

const block = (itemId: string, subjectId: string, title: string, y: number): Command => ({
  type: "add_field_block", itemId, sheetId: ROUND_CLEARANCE_SHEET, at: { x: 175, y }, textSize: 2.5,
  block: { title, subjectId, template: ["{size} round return air", "{clearance.nearest}", "{clearance.evidence}"].join("\n"), graphics: { maxWidthMm: 150 } },
});

/** G-465's group, plan, sheet, the two live readings and the note. Run after `showcaseRoundClearance`. */
export function showcaseRoundClearanceSheet(ids: string[]): readonly Command[] {
  return [
    { type: "assign_elements_to_group", ids, groupId: ROUND_CLEARANCE_GROUP },
    {
      type: "create_view", viewId: ROUND_CLEARANCE_PLAN, name: "Round return air near a beam and a supply duct", viewType: "floor_plan",
      crop: { min: at(-1, -1000), max: at(21, 4500) },
      props: { level: "Level 1", discipline: "mechanical", scale: 48, showLineCodes: false, groupDisplay: { [ROUND_CLEARANCE_GROUP]: "show" }, showReferenceDisciplines: ["all"] },
    },
    { type: "create_sheet", sheetId: ROUND_CLEARANCE_SHEET, number: "G-465", name: "ROUND DUCT CLEARANCE", discipline: "general", group: "Coordination", sortOrder: 8464, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-g464-plan", sheetId: ROUND_CLEARANCE_SHEET, viewId: ROUND_CLEARANCE_PLAN, center: { x: 97, y: 140 } },
    block(ROUND_CLEARANCE_BLOCKS.underBeam, ROUND_CLEARANCE_DUCTS.underBeam, "RA-1 UNDER BEAM B-1", 50),
    block(ROUND_CLEARANCE_BLOCKS.besideSupply, ROUND_CLEARANCE_DUCTS.besideSupply, "RA-2 BESIDE THE SUPPLY DUCT", 95),
    {
      type: "create_text_note", itemId: "note-g464-round-clearance", ownerId: ROUND_CLEARANCE_SHEET, at: { x: 175, y: 150 }, width: 150, textSize: 2.2,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: ROUND SECTIONS NEAR THE CLEARANCE", bold: true }] },
        { runs: [{ text: "The clash check measures a round duct or pipe on 12 corners that sit on its curve. Between the corners its flat sides fall short of the curve, so a gap measured on them is the most the real gap can be." }] },
        { runs: [{ text: "Where the corners clear the clearance and the real surface may not, the check says \"may be too close\" and gives the least and the measured gap. It no longer passes the pair. The two readings above are drawn from the model each time: move a duct and they change." }] },
        { runs: [{ text: "Run it: checks.clashes(ctx, { ids: [duct], types: [\"soft\"] }) reports the range. routes.suggestConduit and structural.suggestServiceRoutes hold a route to the least gap too. The round-clearance-range example runs the check." }] },
        { runs: [{ text: "The last line of each reading says why: how each body was measured (exact, or on 12 corners and how far its curve stands outside them), the least and the measured gap, and the clearance. A script reads the same with checks.clearanceEvidence(ctx, { first, second }); the clearance-evidence example runs it." }] },
      ],
    },
  ];
}
