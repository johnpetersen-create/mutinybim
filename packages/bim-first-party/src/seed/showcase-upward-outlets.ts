// SPDX-License-Identifier: Apache-2.0
import { type PartTypeDefinition, type Command, type ModelState } from "@permitzip/bim-kernel";

const FT = 304.8;
const X0 = 960_000;
const Y0 = 700_000;
const pt = (xFt: number, yFt = 0) => ({ x: X0 + xFt * FT, y: Y0 + yFt * FT });
const SHEET = "sheet-p160";
const GROUP = "group-p160-upward-outlets";
const TYPE = "p160:outlet-up@1";
export const UPWARD_OUTLETS_SYSTEM = "sys-p160-chw";

/** A plain box with one outlet on top. Not any maker's pump. */
const box: PartTypeDefinition = {
  familyName: "Synthetic pump", typeName: "2 in. outlet up", category: "mechanical_equipment", typeParams: [], typeValues: {}, instanceParams: [],
  connectors: [{ id: "out", label: "Outlet", domain: "pipe", systemKind: "chilled_water_supply", position: [0, 0, 600], direction: [0, 0, 1], shape: "round", diameter: 50.8, flowDirection: "out" }],
  geometry: [{ kind: "box", center: [0, 0, 300], size: [400, 400, 600] }],
  symbol: [{ kind: "rect", center: [0, 0], size: [400, 400] }], tagFields: ["mark"], source: { kind: "builtin", libraryVersion: "demo" },
};

/** P-160 (#406): three alike outlets that face up. A has its own riser; B joins the riser beside it; C joins a header. Both ask for the nearest run. */
export function showcaseUpwardOutletRuns(): readonly Command[] {
  const run = { type: "route_run" as const, levelId: "L1", domain: "pipe" as const, system: { id: UPWARD_OUTLETS_SYSTEM, kind: "chilled_water_supply" as const, name: "Chilled water supply (P-160 demo)" }, size: { shape: "pipe" as const, nominalMm: 50.8, material: "steel" as const } };
  const place = (mark: string, x: number): Command => ({ type: "place_part", partId: `p160-${mark}`, typeId: TYPE, partType: box, levelId: "L1", position: pt(x), offsetMm: 0, rotationDeg: 0, mark: `P-160${mark.toUpperCase()}` });
  const nearest = (mark: string): Command => ({ type: "connect_into", idPrefix: `p160-${mark}-join`, into: "nearest", from: [{ elementId: `p160-${mark}`, port: "out" }] });
  return [
    place("a", 0), place("b", 4), place("c", 12),
    { ...run, idPrefix: "p160-a-riser", elevationMm: 11 * FT, from: { kind: "part", partId: "p160-a", connectorId: "out" }, points: [pt(0)] },
    { ...run, idPrefix: "p160-b-riser", elevationMm: 6 * FT, points: [{ ...pt(8), elevationMm: 6 * FT }, { ...pt(8), elevationMm: 11 * FT }] },
    nearest("b"),
    { ...run, idPrefix: "p160-header", elevationMm: 8 * FT, points: [pt(15, -2), pt(15, 2)] },
    nearest("c"),
  ];
}

export function showcaseUpwardOutletSheet(model: ModelState): readonly Command[] {
  const ids = Object.values(model.elements).filter((e) => ((e.kind === "run_segment" || e.kind === "run_fitting") && e.systemId === UPWARD_OUTLETS_SYSTEM) || (e.kind === "part" && e.typeId === TYPE)).map((e) => e.id);
  return [
    { type: "create_group", groupId: GROUP, name: "P-160 Upward Outlets", description: "Synthetic equipment; shown only on P-160.", defaultVisibility: "hide" },
    { type: "assign_elements_to_group", ids, groupId: GROUP },
    {
      type: "create_view", viewId: "view-p160-section", name: "Three outlets that face up", viewType: "section",
      crop: { min: { x: 0, y: 0 }, max: { x: 20 * FT, y: 13 * FT } },
      props: { discipline: "plumbing", scale: 12, groupDisplay: { [GROUP]: "show" }, section: { start: pt(-2, -3), end: pt(18, -3), depthMm: 6 * FT, direction: 1 } },
    },
    { type: "create_sheet", sheetId: SHEET, number: "P-160", name: "OUTLETS THAT FACE UP", discipline: "plumbing", group: "Plumbing", sortOrder: 660 },
    { type: "place_viewport", viewportId: "vp-p160-section", sheetId: SHEET, viewId: "view-p160-section", center: { x: 390, y: 325 }, scale: 12 },
    {
      type: "create_text_note", itemId: "note-p160-upward-outlets", ownerId: SHEET, at: { x: 45, y: 55 }, width: 520,
      paragraphs: [
        { runs: [{ text: "SHOWCASE: AN OUTLET THAT FACES UP, TO ITS OWN RISER OR HEADER (SECTION BELOW)", bold: true }] },
        { runs: [{ text: "Three alike synthetic boxes, A, B and C from the left. A has its own riser." }] },
        { runs: [{ text: "B and C asked for the nearest run. B went up, over and into the open foot of the riser on its right, although A's is as near. C went up and over into the side of a header." }] },
        { runs: [{ text: "Nearest doesn't join one outlet into another's riser. Naming that riser does. Synthetic pipe and equipment, not a design." }] },
      ],
    },
  ];
}
