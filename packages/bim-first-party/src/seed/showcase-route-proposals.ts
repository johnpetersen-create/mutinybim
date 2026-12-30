// SPDX-License-Identifier: Apache-2.0
import { measuredRuns, type Command, type ModelState } from "@permitzip/bim-kernel";
import { showcaseTable } from "./showcase-table";

/**
 * P-149 (#225): one drain past a column, drawn the way `routes.reviewProposals` ranks first of three. The sheet's test
 * asks for the review again in this model without the drain, and holds the table to it. Synthetic, in its own group and
 * shown only here. Mirrors the route-proposals example.
 */
const FT = 304.8;
const at = (x: number, y: number) => ({ x: 600_000 + x * FT, y: 260_000 + y * FT });
export const ROUTE_PROPOSALS = { sheetId: "sheet-p149", groupId: "group-p149", viewId: "view-p149-plan", tableId: "note-p149-ways", columnId: "p149-column", footingId: "p149-footing", runId: "p149-drain", systemId: "sys-p149-drain" } as const;
const { sheetId, groupId, viewId, tableId, columnId, runId, systemId } = ROUTE_PROPOSALS;

/** What was asked, for the sheet's test to ask again. Slope is inches per foot. */
export const ROUTE_PROPOSALS_ASK = {
  system: { id: systemId, kind: "sanitary" as const, name: "Route proposals (P-149)" }, sizeMm: 76.2, heightMm: 2 * FT, clearanceMm: 50.8, leastSlope: 0.25,
  ways: [
    { name: "Straight", slope: 0.25, points: [at(0, 0), at(24, 0)] },
    { name: "Round it, 1 in 48", slope: 0.25, points: [at(0, 0), at(6, 0), at(6, 4), at(24, 4)] },
    { name: "Round it, 1 in 96", slope: 0.125, points: [at(0, 0), at(6, 0), at(6, 4), at(24, 4)] },
  ],
} as const;
export const ROUTE_PROPOSALS_ROWS = [
  { name: "Round it, 1 in 48", status: "open", result: "Clear. Drawn here", open: "Cleanout, vent, supports" },
  { name: "Straight", status: "fails", result: "Runs into the column", open: "Vent, supports" },
  { name: "Round it, 1 in 96", status: "fails", result: "Falls less than the project asks", open: "Cleanout, vent, supports" },
] as const;

export function showcaseRouteProposals(): readonly Command[] {
  const { system, sizeMm, heightMm, ways: [, chosen] } = ROUTE_PROPOSALS_ASK;
  return [
    { type: "create_element", elementId: ROUTE_PROPOSALS.footingId, kind: "component", category: "footing", classId: "struct.footing_pad", levelId: "L1", placement: { kind: "point", position: at(12, 0) }, size: { widthMm: 5 * FT, depthMm: 5 * FT }, values: { "struct.footing_thickness_mm": 1.5 * FT } },
    { type: "create_element", elementId: columnId, kind: "column", levelId: "L1", placement: { kind: "point", position: at(12, 0) }, size: { widthMm: 2 * FT, depthMm: 2 * FT, heightMm: 12 * FT }, values: { "struct.section": "PC24X24" } },
    { type: "route_run", idPrefix: runId, levelId: "L1", domain: "pipe", system, size: { shape: "pipe", nominalMm: sizeMm, material: "pvc" }, elevationMm: heightMm, slopeInPerFt: chosen.slope, points: [...chosen.points] },
  ];
}

/** The group, plan, sheet and table. Run after `showcaseRouteProposals`. */
export function showcaseRouteProposalsSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((el) => el.id.startsWith("p149-")).map((el) => el.id);
  return [
    { type: "create_group", groupId, name: "P-149 Route proposals", description: "A drain taken round a column. Shown only on P-149.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId },
    { type: "create_view", viewId, name: "Drain round a column", viewType: "floor_plan", crop: { min: at(-1, -3.5), max: at(25, 6) }, props: { level: "Level 1", discipline: "plumbing", scale: 48, groupDisplay: { [groupId]: "show" } } },
    { type: "create_sheet", sheetId, number: "P-149", name: "DRAIN ROUTES COMPARED", discipline: "plumbing", group: "Plumbing", sortOrder: 149, titleBlock: "ansi_b_mutinybim" },
    { type: "place_viewport", viewportId: "vp-p149-plan", sheetId, viewId, center: { x: 184, y: 62 }, scale: 48 },
    showcaseTable(sheetId, tableId, 2.6, 22, 112, 320, "THREE WAYS PAST A COLUMN", ["Way | Result | Still open", ...ROUTE_PROPOSALS_ROWS.map((r) => `${r.name} | ${r.result} | ${r.open}`)]),
    {
      type: "create_text_note", itemId: `${tableId}-basis`, ownerId: sheetId, at: { x: 22, y: 160 }, width: 320, textSize: 2.6,
      paragraphs: [
        { runs: [{ text: "Each way was drawn on a copy, read by the model's checks, held to " }, ...measuredRuns`${ROUTE_PROPOSALS_ASK.clearanceMm} of clear space, and taken off again. The project asks for a fall of 1 in 48. Both figures are examples.`] },
        { runs: [{ text: "A clear way isn't a drain that works. Its venting and supports were not checked, and the model's checks still ask for a cleanout at the turn. Run the example route-proposals, or call routes.reviewProposals." }] },
      ],
    },
  ];
}
